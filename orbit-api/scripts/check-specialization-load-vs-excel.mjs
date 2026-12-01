/**
 * Cuadre de solo lectura: carga de Especializaciones en ORBIT vs el Excel de
 * referencia de la Escuela (hoja "Carga Academica Actual").
 *
 * Reglas (informe técnico de parametrización, nov-2026):
 *   créditos reales = créditos × ceil(Num_inscritos / 50)
 *
 * Reporta:
 *   1. Filas del Excel sin docente asignado.
 *   2. Docentes del Excel que no existen en ORBIT (el import los descarta).
 *   3. Docentes con contrato distinto (TC/MT) entre el Excel y ORBIT.
 *   4. Por docente: créditos reales del Excel vs los calculados en ORBIT
 *      (solo si la BD ya tiene ACA de especialización).
 *
 * Uso:
 *   node scripts/check-specialization-load-vs-excel.mjs
 *   node scripts/check-specialization-load-vs-excel.mjs --excel "../Data Especializaciones.xlsx" --out reporte.json
 *
 * No escribe en la base de datos (sesión en modo read-only).
 */
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import dotenv from "dotenv";
import pg from "pg";
import XLSX from "xlsx";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, "../.env"), override: true });

const SHEET = "Carga Academica Actual";
const STEP = 50;

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const excelPath = path.resolve(arg("excel", path.resolve(__dirname, "../../Data Especializaciones.xlsx")));
const outPath = arg("out", null);
/**
 * El Excel "Carga Academica Actual" solo trae los grupos activos del corte;
 * ORBIT guarda el periodo completo (bloques terminados y futuros). Por defecto
 * se comparan solo los grupos vigentes hoy; --all compara todo el periodo.
 */
const ACTIVE_ONLY = !process.argv.includes("--all");

function resolveSsl() {
  const explicit = (process.env.DB_SSL ?? "").trim().toLowerCase();
  if (explicit === "false" || explicit === "0") return undefined;
  const host = String(process.env.DB_HOST ?? "").trim().toLowerCase();
  if (host === "localhost" || host === "127.0.0.1" || host === "::1" || host.startsWith("/cloudsql/")) {
    return explicit === "true" || explicit === "1" ? { rejectUnauthorized: false } : undefined;
  }
  return { rejectUnauthorized: false };
}

const schema = (process.env.DB_SCHEMA ?? "public").trim();
const pool = new pg.Pool({
  host: process.env.DB_HOST,
  port: Number.parseInt(process.env.DB_PORT ?? "5432", 10),
  user: process.env.DB_USERNAME ?? process.env.DB_USER,
  password: process.env.DB_PASSWORD ?? "",
  database: process.env.DB_NAME,
  ssl: resolveSsl(),
  options: `-c search_path=${schema},public -c default_transaction_read_only=on`,
});

const digits = (v) => String(v ?? "").replace(/\D/g, "");
const realCredits = (credits, enrolled) =>
  (Number(credits) || 0) * Math.ceil(Math.max(0, Number(enrolled) || 0) / STEP);
const ticoFromLabel = (label) => {
  const v = String(label ?? "").toUpperCase();
  if (v.includes("MEDIO")) return "MT";
  if (v.includes("COMPLETO")) return "TC";
  return "";
};

/** Mismo criterio que sqlIsSpecialization (src/lib/substantiveHours.ts). */
const SQL_IS_SPEC = `(COALESCE(al.period_code, '') ~* '^[0-9]{2}E' OR COALESCE(al.program_name, '') ILIKE '%especializ%')`;

async function main() {
  if (!fs.existsSync(excelPath)) throw new Error(`No existe el Excel: ${excelPath}`);
  const wb = XLSX.readFile(excelPath);
  const ws = wb.Sheets[SHEET];
  if (!ws) throw new Error(`El Excel no tiene la hoja "${SHEET}"`);
  // La hoja trae filas vacías con fórmulas: solo cuentan las que tienen periodo.
  const rows = XLSX.utils.sheet_to_json(ws, { defval: null }).filter((r) => r.Cod_periodo);

  const withoutTeacher = rows.filter((r) => !digits(r.Num_identificacion));
  const formulaMismatch = rows.filter(
    (r) => r["Creditos reales"] != null && Number(r["Creditos reales"]) !== realCredits(r.Creditos, r.Num_inscritos)
  );

  const byDoc = new Map();
  for (const r of rows) {
    const doc = digits(r.Num_identificacion);
    if (!doc) continue;
    const t = byDoc.get(doc) ?? { document: doc, name: r.Nom_largo, tico: r.TICO || "", aca: 0, nominal: 0, real: 0 };
    t.aca += 1;
    t.nominal += Number(r.Creditos) || 0;
    t.real += realCredits(r.Creditos, r.Num_inscritos);
    byDoc.set(doc, t);
  }
  const docs = [...byDoc.keys()];

  const peopleR = await pool.query(
    `SELECT p.id, regexp_replace(COALESCE(p.document, ''), '\\D', '', 'g') AS doc, p.full_name,
            ct.name AS contract_type, ct.work_schedule, a.name AS area
     FROM person p
     LEFT JOIN contract_type ct ON ct.id = p.contract_type_id
     LEFT JOIN area a ON a.id = p.area_id
     WHERE regexp_replace(COALESCE(p.document, ''), '\\D', '', 'g') = ANY($1::text[])`,
    [docs]
  );
  const personByDoc = new Map(peopleR.rows.map((r) => [r.doc, r]));

  const missing = docs.filter((d) => !personByDoc.has(d)).map((d) => byDoc.get(d));
  const contractMismatch = [];
  for (const d of docs) {
    const p = personByDoc.get(d);
    if (!p) continue;
    const orbitTico = ticoFromLabel(`${p.work_schedule ?? ""} ${p.contract_type ?? ""}`);
    const excelTico = byDoc.get(d).tico;
    if (excelTico && orbitTico !== excelTico) {
      contractMismatch.push({ ...byDoc.get(d), orbit: orbitTico || "(sin dato)", orbit_contract: p.contract_type ?? null });
    }
  }

  const loadR = await pool.query(
    `SELECT regexp_replace(COALESCE(p.document, ''), '\\D', '', 'g') AS doc,
            COUNT(*)::int AS aca,
            SUM(COALESCE(s.credits_quantity, 0))::numeric AS nominal,
            SUM(COALESCE(s.credits_quantity, 0)
                * CEIL(GREATEST(COALESCE(NULLIF(al.enrolled_quantity, 0), cg.enrolled_quantity, 0), 0)::numeric / ${STEP}))::numeric AS real
     FROM academic_workload.academic_load al
     JOIN person p ON p.id = al.person_id
     LEFT JOIN academic_workload.subject s ON s.subject_code = al.subject_code
     LEFT JOIN academic_workload.class_group cg
       ON cg.subject_code = al.subject_code AND cg.group_code = al.group_code
     WHERE ${SQL_IS_SPEC}${ACTIVE_ONLY ? " AND CURRENT_DATE BETWEEN cg.start_date AND cg.end_date" : ""}
     GROUP BY 1`
  );
  const orbitByDoc = new Map(loadR.rows.map((r) => [r.doc, r]));

  const comparison = [];
  if (orbitByDoc.size > 0) {
    for (const d of docs) {
      if (!personByDoc.has(d)) continue;
      const e = byDoc.get(d);
      const o = orbitByDoc.get(d);
      const orbitReal = o ? Number(o.real) : 0;
      if (orbitReal !== e.real || (o?.aca ?? 0) !== e.aca) {
        comparison.push({ document: d, name: e.name, excel_aca: e.aca, orbit_aca: o?.aca ?? 0, excel_real: e.real, orbit_real: orbitReal });
      }
    }
  }
  const matched = orbitByDoc.size > 0 ? docs.filter((d) => personByDoc.has(d)).length - comparison.length : 0;

  const report = {
    excel: excelPath,
    excel_rows: rows.length,
    excel_periods: [...new Set(rows.map((r) => r.Cod_periodo))].sort(),
    excel_teachers: docs.length,
    rows_without_teacher: withoutTeacher.length,
    rows_without_teacher_nominal_credits: withoutTeacher.reduce((a, r) => a + (Number(r.Creditos) || 0), 0),
    excel_formula_mismatches: formulaMismatch.length,
    missing_in_orbit: missing.map(({ document, name, aca, tico }) => ({ document, name, aca, tico })),
    contract_mismatch: contractMismatch.map(({ document, name, tico, orbit, orbit_contract }) => ({
      document, name, excel: tico, orbit, orbit_contract,
    })),
    orbit_specialization_rows: loadR.rows.reduce((a, r) => a + r.aca, 0),
    teachers_matching: matched,
    teachers_with_differences: comparison,
  };

  console.log(`Excel: ${report.excel_rows} ACA reales (${report.excel_periods.join(", ")}), ${report.excel_teachers} docentes`);
  console.log(`  Sin docente asignado: ${report.rows_without_teacher} filas (${report.rows_without_teacher_nominal_credits} créditos nominales)`);
  console.log(`  Fórmula de créditos reales distinta a la regla: ${report.excel_formula_mismatches} filas`);
  console.log(`\nDocentes del Excel que NO existen en ORBIT (${missing.length}) — el import los descarta:`);
  for (const m of report.missing_in_orbit) console.log(`  ${m.document}  ${m.name}  (${m.tico || "?"}, ${m.aca} ACA)`);
  console.log(`\nContrato distinto Excel vs ORBIT (${contractMismatch.length}):`);
  for (const m of report.contract_mismatch) console.log(`  ${m.document}  ${m.name}  Excel=${m.excel}  ORBIT=${m.orbit} (${m.orbit_contract ?? "—"})`);
  if (orbitByDoc.size === 0) {
    console.log("\nORBIT aún no tiene ACA de especialización (periodos 26E…). Importe el JSON con 26ES5/26ES6 y vuelva a ejecutar.");
  } else {
    console.log(
      `\nORBIT: ${report.orbit_specialization_rows} ACA de especialización ${ACTIVE_ONLY ? "con grupo vigente hoy (--all para todo el periodo)" : "(periodo completo)"}.`
    );
    console.log(`Docentes que cuadran: ${matched}; con diferencias: ${comparison.length}`);
    for (const c of comparison.slice(0, 50)) {
      console.log(`  ${c.document}  ${c.name}  ACA ${c.excel_aca}/${c.orbit_aca}  reales ${c.excel_real}/${c.orbit_real}`);
    }
  }
  if (outPath) {
    fs.writeFileSync(outPath, JSON.stringify(report, null, 2));
    console.log(`\nReporte: ${path.resolve(outPath)}`);
  }
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
