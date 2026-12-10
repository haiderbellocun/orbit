/**
 * Carga el histórico de contratos (Excel/CSV) en person_contract_history,
 * base del POV semestral de Planta Activa (2020-1 … actual).
 *
 * Uso (desde orbit-api, después de `npm run migrate:contract-history`):
 *   node scripts/import-contract-history.mjs --file "../Historico contratos.xlsx"
 *   node scripts/import-contract-history.mjs --file "../Historico contratos.xlsx" --apply
 *   (opcional) --sheet "Hoja1"
 *
 * Sin --apply es dry-run: todo corre en una transacción que se revierte, así
 * los conteos (nuevas / actualizadas) son exactos sin tocar la base.
 *
 * - Cruza por documento con person para llenar person_id; quien ya no está
 *   queda con person_id NULL (no se crea en person).
 * - Área, programa, cargo y sede se cruzan por nombre con el catálogo; si no
 *   hay coincidencia se guarda solo el texto.
 * - Upsert sobre (documento, fecha inicio, tipo, jornada): re-ejecutable.
 * - Deja un reporte JSON en ../reports y, con --apply, una fila en
 *   logs.logs_orbit_docentes.
 *
 * Encabezados reconocidos (sin importar tildes ni mayúsculas): ver COLUMNS.
 */
import fs from "fs";
import path from "path";
import { randomUUID } from "crypto";
import { fileURLToPath } from "url";
import dotenv from "dotenv";
import pg from "pg";
import XLSX from "xlsx";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, "../.env"), override: true });

function argValue(name) {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const APPLY = process.argv.includes("--apply");
const FILE = argValue("--file");
const SHEET = argValue("--sheet");
const OUT_DIR = path.resolve(__dirname, "../../reports");

/** Campo → encabezados aceptados (normalizados con normHeader). */
const COLUMNS = {
  document: [
    "documento", "numero documento", "numero de documento", "no documento",
    "no. documento", "cedula", "identificacion", "numero identificacion",
    "numero de identificacion", "nro documento",
  ],
  full_name: [
    "nombre", "nombre completo", "nombres y apellidos", "nombres apellidos",
    "empleado", "colaborador", "docente",
  ],
  contract_type: ["tipo contrato", "tipo de contrato", "contrato", "clase contrato"],
  work_schedule: [
    "jornada", "dedicacion", "clase nomina", "descripcion clase nomina",
    "tiempo", "tipo jornada",
  ],
  modality: ["modalidad"],
  start_date: [
    "fecha inicio", "fecha de inicio", "fecha inicio contrato", "inicio contrato",
    "fecha ingreso", "fecha de ingreso", "inicio",
  ],
  end_date: [
    "fecha fin", "fecha de fin", "fecha fin contrato", "fin contrato",
    "fecha retiro", "fecha de retiro", "fecha terminacion", "fecha de terminacion", "fin",
  ],
  area: ["area", "vicerrectoria", "unidad"],
  program: ["programa", "programa academico"],
  role: ["cargo", "rol", "nombre cargo"],
  campus: ["sede", "campus", "regional"],
};

const REQUIRED = ["document", "full_name", "start_date"];

function resolveSsl() {
  const explicit = String(process.env.DB_SSL ?? "").trim().toLowerCase();
  if (explicit === "false" || explicit === "0") return undefined;
  if (explicit === "true" || explicit === "1") {
    return {
      rejectUnauthorized:
        String(process.env.DB_SSL_REJECT_UNAUTHORIZED ?? "false").trim().toLowerCase() === "true",
    };
  }
  const host = String(process.env.DB_HOST ?? "").trim().toLowerCase();
  if (host && host !== "localhost" && host !== "127.0.0.1") {
    return { rejectUnauthorized: false };
  }
  return undefined;
}

function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function normHeader(h) {
  return String(h ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[_\s]+/g, " ")
    .trim();
}

/** Clave de cruce de catálogos: sin tildes, mayúsculas, espacios simples. */
function normName(v) {
  return String(v ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toUpperCase()
    .replace(/\s+/g, " ")
    .trim();
}

/** Documento: solo letras y dígitos, en mayúscula (C.C. 1.234.567 → 1234567). */
function normDoc(v) {
  return String(v ?? "").toUpperCase().replace(/[^0-9A-Z]/g, "");
}

function text(v, max) {
  const s = String(v ?? "").replace(/\s+/g, " ").trim();
  if (!s) return null;
  return [...s].slice(0, max).join("");
}

function parseDate(value) {
  if (value == null || value === "") return null;
  let ymd = null;
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    ymd = value.toISOString().slice(0, 10);
  } else if (typeof value === "number" && Number.isFinite(value)) {
    ymd = new Date(Date.UTC(1899, 11, 30) + value * 86400000).toISOString().slice(0, 10);
  } else {
    const s = String(value).trim();
    let m = s.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
    if (m) ymd = `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`;
    else if ((m = s.match(/^(\d{4})[/-](\d{1,2})[/-](\d{1,2})/)))
      ymd = `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}`;
  }
  if (!ymd) return null;
  const d = new Date(`${ymd}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== ymd) return null;
  const y = d.getUTCFullYear();
  return y >= 1990 && y <= 2100 ? ymd : null;
}

function mapHeaders(headers) {
  const byNorm = new Map(headers.map((h) => [normHeader(h), h]));
  const map = {};
  for (const [field, aliases] of Object.entries(COLUMNS)) {
    const hit = aliases.find((a) => byNorm.has(a));
    if (hit) map[field] = byNorm.get(hit);
  }
  return map;
}

async function resolveSchema(client) {
  const { rows } = await client.query(
    `SELECT to_regclass('core.person_contract_history')::text AS core,
            to_regclass('public.person_contract_history')::text AS pub`
  );
  if (rows[0]?.core) return "core";
  if (rows[0]?.pub) return "public";
  return null;
}

async function loadCatalog(client, table) {
  const map = new Map();
  try {
    const { rows } = await client.query(`SELECT id, name FROM ${table}`);
    for (const r of rows) {
      const k = normName(r.name);
      if (k && !map.has(k)) map.set(k, Number(r.id));
    }
  } catch {
    // catálogo ausente en este ambiente: se guarda solo el texto
  }
  return map;
}

async function main() {
  if (!FILE) {
    console.error('Falta --file "<ruta al Excel o CSV>"');
    process.exit(1);
  }
  const filePath = path.resolve(process.cwd(), FILE);
  if (!fs.existsSync(filePath)) {
    console.error(`No existe el archivo: ${filePath}`);
    process.exit(1);
  }

  const wb = XLSX.readFile(filePath, { cellDates: true });
  const sheetName = SHEET ?? wb.SheetNames[0];
  const sheet = wb.Sheets[sheetName];
  if (!sheet) {
    console.error(`No existe la hoja "${sheetName}". Hojas: ${wb.SheetNames.join(", ")}`);
    process.exit(1);
  }
  const raw = XLSX.utils.sheet_to_json(sheet, { defval: null, raw: true });
  if (raw.length === 0) {
    console.error("La hoja está vacía.");
    process.exit(1);
  }

  const headers = Object.keys(raw[0]);
  const colMap = mapHeaders(headers);
  const missing = REQUIRED.filter((f) => !colMap[f]);
  console.log(`Archivo: ${path.basename(filePath)} · hoja "${sheetName}" · ${raw.length} filas`);
  console.log("Columnas reconocidas:", colMap);
  if (missing.length) {
    console.error(
      `Faltan columnas obligatorias: ${missing.join(", ")}.\nEncabezados del archivo: ${headers.join(" | ")}\nAgrega el alias en COLUMNS.`
    );
    process.exit(1);
  }

  const client = new pg.Client({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT ?? 5432),
    database: process.env.DB_NAME,
    user: process.env.DB_USERNAME,
    password: process.env.DB_PASSWORD,
    ssl: resolveSsl(),
  });
  await client.connect();
  const started = Date.now();

  const schema = await resolveSchema(client);
  if (!schema) {
    console.error("No existe person_contract_history. Corre antes: npm run migrate:contract-history");
    await client.end();
    process.exit(1);
  }
  const t = `${schema}.person_contract_history`;
  const px = `${schema}.`;

  const [areas, programs, roles, campuses] = await Promise.all([
    loadCatalog(client, `${px}area`),
    loadCatalog(client, `${px}program`),
    loadCatalog(client, `${px}role`),
    loadCatalog(client, `${px}campus`),
  ]);
  const persons = new Map();
  {
    const { rows } = await client.query(
      `SELECT id, regexp_replace(UPPER(COALESCE(document, '')), '[^0-9A-Z]', '', 'g') AS doc
       FROM ${px}person`
    );
    for (const r of rows) if (r.doc && !persons.has(r.doc)) persons.set(r.doc, Number(r.id));
  }

  const report = {
    file: path.basename(filePath),
    sheet: sheetName,
    applied: APPLY,
    total_rows: raw.length,
    inserted: 0,
    updated: 0,
    duplicated_in_file: 0,
    invalid: [],
    without_person: 0,
    unmatched_catalog: { area: {}, program: {}, role: {}, campus: {} },
  };

  // Validar y deduplicar dentro del archivo (gana la última fila).
  const byKey = new Map();
  raw.forEach((row, idx) => {
    const line = idx + 2; // fila 1 = encabezados
    const get = (f) => (colMap[f] ? row[colMap[f]] : null);
    const document = normDoc(get("document"));
    const full_name = text(get("full_name"), 255);
    const start_date = parseDate(get("start_date"));
    const endRaw = get("end_date");
    const end_date = parseDate(endRaw);
    const problems = [];
    if (!document) problems.push("sin documento");
    else if (document.length > 50) problems.push("documento demasiado largo");
    if (!full_name) problems.push("sin nombre");
    if (!start_date) problems.push(`fecha inicio inválida (${get("start_date") ?? "vacía"})`);
    if (endRaw != null && String(endRaw).trim() !== "" && !end_date)
      problems.push(`fecha fin inválida (${endRaw})`);
    if (start_date && end_date && end_date < start_date) problems.push("fecha fin antes de inicio");
    if (problems.length) {
      report.invalid.push({ line, document, full_name, problems });
      return;
    }

    const catalog = (field, map) => {
      const name = text(get(field), 255);
      if (!name) return { id: null, name: null };
      const id = map.get(normName(name)) ?? null;
      if (id == null) {
        const bucket = report.unmatched_catalog[field];
        bucket[name] = (bucket[name] ?? 0) + 1;
      }
      return { id, name };
    };
    const area = catalog("area", areas);
    const program = catalog("program", programs);
    const role = catalog("role", roles);
    const campus = catalog("campus", campuses);

    const rec = {
      line,
      person_id: persons.get(document) ?? null,
      document,
      full_name,
      contract_type: text(get("contract_type"), 150),
      work_schedule: text(get("work_schedule"), 50),
      modality: text(get("modality"), 50),
      start_date,
      end_date,
      area_id: area.id, area_name: area.name,
      program_id: program.id, program_name: program.name,
      role_id: role.id, role_name: role.name,
      campus_id: campus.id, campus_name: campus.name,
    };
    const key = [document, start_date, rec.contract_type ?? "", rec.work_schedule ?? ""].join("|");
    if (byKey.has(key)) report.duplicated_in_file++;
    byKey.set(key, rec);
  });

  const records = [...byKey.values()];
  report.without_person = records.filter((r) => r.person_id == null).length;

  await client.query("BEGIN");
  try {
    for (const r of records) {
      const { rows } = await client.query(
        `INSERT INTO ${t} (
           person_id, document, full_name, contract_type, work_schedule, modality,
           start_date, end_date, area_id, area_name, program_id, program_name,
           role_id, role_name, campus_id, campus_name, source, source_file
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,'import',$17)
         ON CONFLICT (document, start_date, (COALESCE(contract_type, '')), (COALESCE(work_schedule, '')))
         DO UPDATE SET
           person_id = EXCLUDED.person_id,
           full_name = EXCLUDED.full_name,
           modality = EXCLUDED.modality,
           end_date = EXCLUDED.end_date,
           area_id = EXCLUDED.area_id, area_name = EXCLUDED.area_name,
           program_id = EXCLUDED.program_id, program_name = EXCLUDED.program_name,
           role_id = EXCLUDED.role_id, role_name = EXCLUDED.role_name,
           campus_id = EXCLUDED.campus_id, campus_name = EXCLUDED.campus_name,
           source_file = EXCLUDED.source_file,
           updated_at = now()
         RETURNING (xmax = 0) AS inserted`,
        [
          r.person_id, r.document, r.full_name, r.contract_type, r.work_schedule, r.modality,
          r.start_date, r.end_date, r.area_id, r.area_name, r.program_id, r.program_name,
          r.role_id, r.role_name, r.campus_id, r.campus_name, report.file,
        ]
      );
      if (rows[0]?.inserted) report.inserted++;
      else report.updated++;
    }

    if (APPLY) {
      const hasLog = await client.query(
        `SELECT to_regclass('logs.logs_orbit_docentes') IS NOT NULL AS ok`
      );
      if (hasLog.rows[0]?.ok) {
        await client.query(
          `INSERT INTO logs.logs_orbit_docentes (
             import_id, source_file, total_rows, success_count, error_count, skipped_count,
             created_summary, updated_summary, error_details, duration_ms
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
          [
            randomUUID(),
            `contract-history: ${report.file}`,
            report.total_rows,
            report.inserted + report.updated,
            report.invalid.length,
            report.duplicated_in_file,
            JSON.stringify({ inserted: report.inserted, without_person: report.without_person }),
            JSON.stringify({ updated: report.updated }),
            JSON.stringify(report.invalid.slice(0, 500)),
            Date.now() - started,
          ]
        );
      }
      await client.query("COMMIT");
    } else {
      await client.query("ROLLBACK");
    }
  } catch (e) {
    await client.query("ROLLBACK");
    throw e;
  } finally {
    await client.end();
  }

  fs.mkdirSync(OUT_DIR, { recursive: true });
  const out = path.join(OUT_DIR, `contract_history_import_${stamp()}.json`);
  fs.writeFileSync(out, JSON.stringify(report, null, 2));

  console.log(`\n${APPLY ? "APLICADO" : "DRY-RUN (sin cambios)"}`);
  console.log(`  Filas archivo:        ${report.total_rows}`);
  console.log(`  Nuevas:               ${report.inserted}`);
  console.log(`  Actualizadas:         ${report.updated}`);
  console.log(`  Duplicadas en archivo:${report.duplicated_in_file}`);
  console.log(`  Inválidas:            ${report.invalid.length}`);
  console.log(`  Sin persona en Orbit: ${report.without_person} (gente antigua o documento distinto)`);
  for (const [k, v] of Object.entries(report.unmatched_catalog)) {
    const n = Object.keys(v).length;
    if (n) console.log(`  ${k} sin cruce:        ${n} nombres distintos`);
  }
  console.log(`  Reporte: ${out}`);
  if (!APPLY) console.log("\nPara guardar: repite con --apply");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
