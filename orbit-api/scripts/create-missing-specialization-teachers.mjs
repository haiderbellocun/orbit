/**
 * Crea en core.person a los docentes de Especializaciones que aparecen en el
 * Excel de la Escuela (hoja "Carga Academica Actual") y no existen en ORBIT.
 * Sin ellos, el import de ACA descarta sus asignaciones.
 *
 * Datos: hoja "Base Docentes Especializaciones" (ficha completa cuando existe);
 * si la ficha viene incompleta, nombre y correo salen de la hoja de carga.
 * Mismo patrón que el antiguo load-planta-oct.mjs (eliminado): contract_type se busca por
 * (name, fechas, jornada, modalidad) y solo se crea si no existe.
 * Nunca modifica personas existentes (ON CONFLICT (document) DO NOTHING).
 *
 * Uso:
 *   node scripts/create-missing-specialization-teachers.mjs            # dry-run
 *   node scripts/create-missing-specialization-teachers.mjs --apply    # escribe
 */
import crypto from "crypto";
import path from "path";
import { fileURLToPath } from "url";
import dotenv from "dotenv";
import pg from "pg";
import XLSX from "xlsx";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, "../.env"), override: true });

const APPLY = process.argv.includes("--apply");
const excelArg = process.argv.indexOf("--excel");
const EXCEL = path.resolve(
  excelArg >= 0 ? process.argv[excelArg + 1] : path.resolve(__dirname, "../../Data Especializaciones.xlsx")
);

const AREA_ESPECIALIZACIONES = 9;
const SCHOOL_ESPECIALIZACIONES = 7;
const ROLE_DOCENTE = 2;
const HIERARCHY_DOCENTE = 5;

/** Centro de costo / dependencia → core.program (escuela 7). null = no existe en catálogo. */
const PROGRAM_BY_KEY = [
  [/GOBERNANZA/, null],
  [/CONTRATACI[OÓ]N ESTATAL/, 10],
  [/GERENCIA DE PROYECTOS/, 16],
  [/GERENCIA FINANCIERA/, 18],
  [/SEGURIDAD Y SALUD/, 39],
  [/DERECHOS HUMANOS/, 168],
  [/(ESPECIALIZACION EN IA|INTELIGENCIA ARTIFICIAL)/, 49],
];

/** Ciudad (Nombre Nivel 3 / sede) → city_id, region_id, campus_id como los docentes existentes. */
const CITY_BY_NAME = {
  "BOGOTA CENTRO": { city_id: 3, region_id: 1, campus_id: 1 },
  MANIZALES: { city_id: 16, region_id: 19, campus_id: 1 },
  // PITALITO no existe en core.city: se deja sin ciudad.
};

/** LITE (NOMBRE LITE) → person.id del LITE en ORBIT. */
const LITE_BY_NAME = {
  "ANGIE TATIANA ROJAS VELEZ": 1098,
  "ALIRIO VILLAMIZAR PARRA": 1099,
  "JENNY VANESSA SEGURA PEÑA": 1100,
  "EDWAR SANTIAGO LOZANO": 1126,
  // Hay dos registros con este nombre; 1782 (CC 1098696692) es el que ya es
  // responsable de otros docentes y coincide con la CC LITE del Excel.
  "MARIA FERNANDA DE LA HOZ ESCORCIA": 1782,
};

function resolveSsl() {
  const explicit = (process.env.DB_SSL ?? "").trim().toLowerCase();
  if (explicit === "false" || explicit === "0") return undefined;
  const host = String(process.env.DB_HOST ?? "").trim().toLowerCase();
  if (host === "localhost" || host === "127.0.0.1" || host === "::1" || host.startsWith("/cloudsql/")) {
    return explicit === "true" || explicit === "1" ? { rejectUnauthorized: false } : undefined;
  }
  return { rejectUnauthorized: false };
}

const pool = new pg.Pool({
  host: process.env.DB_HOST,
  port: Number.parseInt(process.env.DB_PORT ?? "5432", 10),
  user: process.env.DB_USERNAME ?? process.env.DB_USER,
  password: process.env.DB_PASSWORD ?? "",
  database: process.env.DB_NAME,
  ssl: resolveSsl(),
});

const digits = (v) => String(v ?? "").replace(/\D/g, "");
const clean = (v) => {
  const s = String(v ?? "").trim();
  return s && s !== "." && s !== "0" ? s : null;
};
const excelDate = (v) => {
  if (typeof v !== "number") return null;
  const d = XLSX.SSF.parse_date_code(v);
  return d ? `${d.y}-${String(d.m).padStart(2, "0")}-${String(d.d).padStart(2, "0")}` : null;
};
const fold = (s) => String(s ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toUpperCase();
/** "APELLIDO1 APELLIDO2 NOMBRE1 NOMBRE2" (Nom_largo del ACA) → "NOMBRES APELLIDOS". */
const reorderAcaName = (s) => {
  const parts = String(s ?? "").trim().split(/\s+/);
  return parts.length >= 3 ? [...parts.slice(2), ...parts.slice(0, 2)].join(" ") : parts.join(" ");
};

function buildCandidates() {
  const wb = XLSX.readFile(EXCEL);
  const aca = XLSX.utils.sheet_to_json(wb.Sheets["Carga Academica Actual"], { defval: null }).filter((r) => r.Cod_periodo);
  const baseRows = XLSX.utils.sheet_to_json(wb.Sheets["Base Docentes Especializaciones"], { header: 1, defval: null });
  const header = baseRows[0];
  const col = (name) => header.indexOf(name);
  const baseByDoc = new Map();
  for (const r of baseRows.slice(1)) {
    const d = digits(r[col("Identificación")]);
    if (d && !baseByDoc.has(d)) baseByDoc.set(d, r);
  }
  const acaByDoc = new Map();
  for (const r of aca) {
    const d = digits(r.Num_identificacion);
    if (d && !acaByDoc.has(d)) acaByDoc.set(d, r);
  }

  return [...acaByDoc.entries()].map(([doc, a]) => {
    const b = baseByDoc.get(doc);
    const get = (name) => (b ? b[col(name)] : null);
    const nombres = clean(get("Nombres"));
    const apellidos = clean(get("Apellidos"));
    const fullName = nombres && apellidos ? `${nombres} ${apellidos}` : reorderAcaName(a.Nom_largo);
    const email = clean(get("CORREO DOCENTE")) ?? clean(a["Correo Institucional"]);
    const costCenter = fold(clean(get("Nombre Centro Costo")) ?? a.Dependencia);
    const programEntry = PROGRAM_BY_KEY.find(([re]) => re.test(costCenter));
    const workSchedule = clean(get("Descripción Clase Nómina")) ?? (a.TICO === "MT" ? "DOCENTES MEDIO TIEMPO" : "DOCENTES TIEMPO COMPLETO");
    const city = CITY_BY_NAME[fold(clean(get("Nombre Nivel 3")) ?? a.Nom_sede)] ?? { city_id: null, region_id: null, campus_id: null };
    return {
      document: doc,
      full_name: fullName.toUpperCase(),
      email,
      program_id: programEntry ? programEntry[1] : null,
      program_note: programEntry && programEntry[1] == null ? `sin programa en catálogo (${costCenter})` : null,
      manager_id: LITE_BY_NAME[fold(get("NOMBRE LITE"))] ?? LITE_BY_NAME[clean(get("NOMBRE LITE"))] ?? null,
      lite_name: clean(get("NOMBRE LITE")),
      contract: {
        name: clean(get("Tipo Contrato")) ?? "F",
        start_date: excelDate(get("Fecha Inicio")),
        end_date: excelDate(get("Fecha Vencimiento")),
        work_schedule: workSchedule,
        modality: clean(get("Modalidad")) ?? "VIRTUAL",
      },
      ...city,
      complete_record: Boolean(nombres && apellidos),
    };
  });
}

async function main() {
  const candidates = buildCandidates();
  const client = await pool.connect();
  try {
    const existing = await client.query(
      `SELECT regexp_replace(COALESCE(document, ''), '\\D', '', 'g') AS doc FROM core.person
       WHERE regexp_replace(COALESCE(document, ''), '\\D', '', 'g') = ANY($1::text[])`,
      [candidates.map((c) => c.document)]
    );
    const exists = new Set(existing.rows.map((r) => r.doc));
    const missing = candidates.filter((c) => !exists.has(c.document));

    console.log(`Docentes en la carga del Excel: ${candidates.length}; faltan en ORBIT: ${missing.length}\n`);
    for (const m of missing) {
      console.log(
        `${m.document.padEnd(11)} ${m.full_name.padEnd(36)} ${m.contract.work_schedule.replace("DOCENTES ", "").padEnd(16)} ` +
          `programa=${m.program_id ?? "—"} LITE=${m.lite_name ?? "—"}(${m.manager_id ?? "?"}) ciudad=${m.city_id ?? "—"} ` +
          `contrato=${m.contract.start_date ?? "?"}→${m.contract.end_date ?? "?"} ${m.email ?? "(sin correo)"}` +
          `${m.complete_record ? "" : "  [ficha incompleta: datos de la hoja de carga]"}${m.program_note ? `  [${m.program_note}]` : ""}`
      );
    }
    if (!APPLY) {
      console.log("\nDry-run: no se escribió nada. Ejecute con --apply para crear.");
      return;
    }

    await client.query("BEGIN");
    const created = [];
    for (const m of missing) {
      const c = m.contract;
      const vals = [c.name, c.start_date, c.end_date, c.work_schedule, c.modality];
      const found = await client.query(
        `SELECT id FROM core.contract_type
         WHERE name = $1 AND start_date IS NOT DISTINCT FROM $2::date AND end_date IS NOT DISTINCT FROM $3::date
           AND work_schedule = $4 AND modality = $5
         ORDER BY id LIMIT 1`,
        vals
      );
      const contractTypeId = found.rowCount
        ? found.rows[0].id
        : (
            await client.query(
              `INSERT INTO core.contract_type (code, name, start_date, end_date, work_schedule, modality, is_active)
               VALUES ($1, $2, $3, $4, $5, $6, true) RETURNING id`,
              [`CT-${crypto.randomUUID()}`, ...vals]
            )
          ).rows[0].id;

      const ins = await client.query(
        `INSERT INTO core.person (
           document, type_document, full_name, email, edu_email, role_id, role_eval,
           area_id, school_id, program_id, city_id, region_id, campus_id, hierarchy_id,
           contract_type_id, manager_id, is_active
         ) VALUES ($1, 'CC', $2, $3, $3, $4, 'DOCENTE', $5, $6, $7, $8, $9, $10, $11, $12, $13, true)
         ON CONFLICT (document) DO NOTHING
         RETURNING id`,
        [
          m.document, m.full_name, m.email, ROLE_DOCENTE, AREA_ESPECIALIZACIONES, SCHOOL_ESPECIALIZACIONES,
          m.program_id, m.city_id, m.region_id, m.campus_id, HIERARCHY_DOCENTE, contractTypeId, m.manager_id,
        ]
      );
      if (ins.rowCount) created.push({ id: ins.rows[0].id, document: m.document, contract_type_id: contractTypeId });
    }
    await client.query("COMMIT");
    console.log(`\nCreados: ${created.length}`);
    for (const c of created) console.log(`  person.id=${c.id}  ${c.document}  contract_type_id=${c.contract_type_id}`);
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
