/**
 * Auditoría de SOLO LECTURA: docentes de "Base Consolidada Entrega FC.xlsx"
 * (hojas "Base Docente" + "Origen") vs core.person.
 *
 * Estado: columna Q "Revision Datos" ("Ok" = activo) cuando la hoja la trae;
 * si no, FECHA RETIRO / ESTADO CONTRATACIÓN. Jornada: "Horas Contrato"
 * (42 = tiempo completo, 21 = medio tiempo), que es la que usa Balance carga.
 *
 * Cruza por cédula (solo dígitos) y compara campo a campo:
 *   nombre, correo (email / edu_email), tipo de contrato, fechas de contrato,
 *   jornada, modalidad, estado (activo), LITE (manager), escuela, sede
 *   (campus), regional y ciudad.
 *
 * Genera un Excel con:
 *   Resumen · Faltan en DB · Diferencias · Activos DB no en Excel ·
 *   Problemas Excel (duplicados / filas incompletas)
 *
 * Uso (desde orbit-api):
 *   node scripts/audit-docentes-vs-base-consolidada.mjs
 *   node scripts/audit-docentes-vs-base-consolidada.mjs --excel "../otro.xlsx" --out-dir ../outputs/x
 *
 * No escribe en la base de datos (default_transaction_read_only=on).
 */
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import dotenv from "dotenv";
import pg from "pg";
import XLSX from "xlsx";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, "../.env"), override: true });

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

export const DEFAULT_EXCEL = path.resolve(arg("excel", path.resolve(__dirname, "../../Base Consolidada Entrega FC.xlsx")));
const today = new Date().toISOString().slice(0, 10);
const OUT_DIR = path.resolve(arg("out-dir", path.resolve(__dirname, `../../outputs/docentes-vs-base-consolidada-${today}`)));

function resolveSsl() {
  const explicit = (process.env.DB_SSL ?? "").trim().toLowerCase();
  if (explicit === "false" || explicit === "0") return undefined;
  const host = String(process.env.DB_HOST ?? "").trim().toLowerCase();
  if (host === "localhost" || host === "127.0.0.1" || host === "::1" || host.startsWith("/cloudsql/")) {
    return explicit === "true" || explicit === "1" ? { rejectUnauthorized: false } : undefined;
  }
  return { rejectUnauthorized: false };
}

export function createPool({ readOnly = true } = {}) {
  return new pg.Pool({
    host: process.env.DB_HOST,
    port: Number.parseInt(process.env.DB_PORT ?? "5432", 10),
    user: process.env.DB_USERNAME ?? process.env.DB_USER,
    password: process.env.DB_PASSWORD ?? "",
    database: process.env.DB_NAME,
    ssl: resolveSsl(),
    connectionTimeoutMillis: 15000,
    ...(readOnly ? { options: "-c default_transaction_read_only=on" } : {}),
  });
}
let pool;

export const digits = (v) => String(v ?? "").replace(/\D/g, "");
export const str = (v) => String(v ?? "").trim();
/** Mayúsculas, sin tildes, espacios colapsados. */
export const norm = (v) =>
  str(v)
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/\s+/g, " ")
    .toUpperCase();
/** Como norm pero sin espacios: "VALLE DELCAUCA" == "VALLE DEL CAUCA". */
export const normKey = (v) => norm(v).replace(/ /g, "");
export const email = (v) => str(v).toLowerCase();
/** Serial de Excel o texto → YYYY-MM-DD ("" si no hay fecha). */
export function excelDate(v) {
  if (v === "" || v == null) return "";
  if (typeof v === "number") return new Date(Math.round((v - 25569) * 864e5)).toISOString().slice(0, 10);
  const s = str(v);
  return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : s;
}

/** Jornada desde "Horas Contrato" (42 / 21); vacío si no aplica. */
export function jornadaFromHours(horas) {
  if (horas === 42) return "DOCENTES TIEMPO COMPLETO";
  if (horas === 21) return "DOCENTES MEDIO TIEMPO";
  return "";
}

/** Estado en "Revision Datos" (columna Q de Base Docente): "Ok" = activo. */
const isRevisionOk = (r) => norm(r["Revision Datos"]) === "OK";

export function readExcel(EXCEL = DEFAULT_EXCEL) {
  if (!fs.existsSync(EXCEL)) throw new Error(`No existe el Excel: ${EXCEL}`);
  const wb = XLSX.readFile(EXCEL);
  const base = XLSX.utils.sheet_to_json(wb.Sheets["Base Docente"], { defval: "" });
  const origen = XLSX.utils.sheet_to_json(wb.Sheets["Origen"], { defval: "" });
  const origenByDoc = new Map();
  for (const r of origen) {
    const d = digits(r["Identificación"]);
    if (d && !origenByDoc.has(d)) origenByDoc.set(d, r);
  }

  // Columna Q ("Revision Datos") manda sobre FECHA RETIRO / ESTADO CONTRATACIÓN
  // cuando la hoja la trae (base dic-2026 en adelante).
  const hasRevision = base.length > 0 && "Revision Datos" in base[0];
  // Si una cédula se repite, vale la fila "Ok" (activa) sobre las inactivas.
  const okRowByDoc = new Map();
  if (hasRevision) {
    base.forEach((r, i) => {
      const d = digits(r["Identificación"]);
      if (d && isRevisionOk(r) && !okRowByDoc.has(d)) okRowByDoc.set(d, i);
    });
  }

  const problems = [];
  const byDoc = new Map();
  base.forEach((r, i) => {
    const row = i + 2;
    const doc = digits(r["Identificación"]);
    if (!doc) {
      if (str(r.Nombres) || str(r["CORREO DOCENTE"])) problems.push({ fila: row, cedula: "", problema: "Fila sin cédula", detalle: `${str(r.Nombres)} ${str(r.Apellidos)}` });
      return;
    }
    if (okRowByDoc.has(doc) && okRowByDoc.get(doc) !== i) {
      problems.push({ fila: row, cedula: doc, problema: "Cédula duplicada en Excel", detalle: `se usa la fila Ok (${okRowByDoc.get(doc) + 2})` });
      return;
    }
    if (byDoc.has(doc)) {
      problems.push({ fila: row, cedula: doc, problema: "Cédula duplicada en Excel", detalle: `también en fila ${byDoc.get(doc).fila}` });
      return;
    }
    const o = origenByDoc.get(doc) ?? {};
    const retiro = r["FECHA RETIRO"];
    const estado = str(r["ESTADO CONTRATACIÓN"]) || str(r["Revision Datos"]);
    const horasRaw = Number.parseInt(str(r["Horas Contrato"]), 10);
    const horas = Number.isFinite(horasRaw) ? horasRaw : null;
    const nomina = str(r["Descripción Clase Nómina"]);
    const activo = hasRevision
      ? isRevisionOk(r)
      : norm(retiro) === "ACTIVO" && !/INACTIVO|RENUNCIA|DESISTE/.test(norm(estado));
    const rec = {
      fila: row,
      cedula: doc,
      nombre: `${str(r.Nombres)} ${str(r.Apellidos)}`.replace(/\s+/g, " ").trim(),
      correo: email(r["CORREO DOCENTE"]),
      tipo_contrato: str(r["Tipo Contrato"]),
      fecha_inicio: excelDate(r["Fecha Inicio"]),
      fecha_fin: excelDate(r["Fecha Vencimiento"]),
      fecha_retiro: norm(retiro) === "ACTIVO" ? "" : excelDate(retiro),
      // Las horas de contrato mandan; la clase de nómina solo si no hay horas.
      jornada: jornadaFromHours(horas) || (/DOCENTES/i.test(nomina) ? nomina : ""),
      horas_contrato: horas,
      modalidad: str(r.Modalidad),
      sede: str(r["Nombre Área"]),
      centro_costo: str(r["Nombre Centro Costo"]),
      lite_cc: digits(r.CEDU),
      lite_nombre: str(r["NOMBRE LITE"]),
      escuela: str(r.ESCUELA),
      regional: str(o["Nombre Nivel 2"]),
      ciudad: str(o["Nombre Nivel 3"]),
      estado_contratacion: estado,
      activo,
    };
    byDoc.set(doc, rec);
    if (!rec.correo) problems.push({ fila: row, cedula: doc, problema: "Sin correo docente", detalle: rec.nombre });
    else if (!/@cun\.edu\.co$/.test(rec.correo)) problems.push({ fila: row, cedula: doc, problema: "Correo no institucional", detalle: rec.correo });
    if (!rec.lite_cc && rec.activo) problems.push({ fila: row, cedula: doc, problema: "Activo sin LITE (CEDU)", detalle: rec.nombre });
    if (hasRevision && activo !== (norm(retiro) === "ACTIVO")) problems.push({ fila: row, cedula: doc, problema: "Columna Q y FECHA RETIRO no coinciden (manda Q)", detalle: `${rec.nombre}: Q="${str(r["Revision Datos"])}", retiro="${str(retiro)}"` });
    if (horas != null && nomina && jornadaFromHours(horas) && norm(nomina) !== norm(jornadaFromHours(horas))) problems.push({ fila: row, cedula: doc, problema: "Horas Contrato y clase de nómina no coinciden (mandan las horas)", detalle: `${rec.nombre}: ${horas} h vs "${nomina}"` });
    if (!hasRevision && norm(retiro) === "ACTIVO" && /FINALIZACION/.test(norm(estado))) problems.push({ fila: row, cedula: doc, problema: "Marcado activo con estado 'Finalización Contrato'", detalle: rec.nombre });
    if (!rec.tipo_contrato || !rec.jornada) problems.push({ fila: row, cedula: doc, problema: "Sin tipo de contrato / jornada", detalle: rec.nombre });
  });
  return { byDoc, problems };
}

async function readDb() {
  const { rows } = await pool.query(`
    SELECT p.id, regexp_replace(COALESCE(p.document,''),'\\D','','g') AS doc, p.document, p.full_name,
           p.email, p.edu_email, p.is_active, p.role_id, r.name AS role, p.role_eval,
           ct.name AS ct_name, ct.start_date::text AS ct_start, ct.end_date::text AS ct_end,
           ct.work_schedule, ct.modality,
           s.name AS school, cp.name AS campus, rg.name AS region, c.name AS city,
           regexp_replace(COALESCE(m.document,''),'\\D','','g') AS manager_doc, m.full_name AS manager_name
      FROM core.person p
      LEFT JOIN core.role r ON r.id = p.role_id
      LEFT JOIN core.contract_type ct ON ct.id = p.contract_type_id
      LEFT JOIN core.school s ON s.id = p.school_id
      LEFT JOIN core.campus cp ON cp.id = p.campus_id
      LEFT JOIN core.region rg ON rg.id = p.region_id
      LEFT JOIN core.city c ON c.id = p.city_id
      LEFT JOIN core.person m ON m.id = p.manager_id`);
  const byDoc = new Map();
  const dbDups = [];
  for (const p of rows) {
    if (!p.doc) continue;
    if (byDoc.has(p.doc)) dbDups.push({ cedula: p.doc, ids: `${byDoc.get(p.doc).id}, ${p.id}` });
    else byDoc.set(p.doc, p);
  }
  return { rows, byDoc, dbDups };
}

function compare(x, p) {
  const diffs = [];
  const add = (campo, excel, db, tipo = "dato") => diffs.push({ campo, excel, db, tipo });
  if (norm(x.nombre) !== norm(p.full_name)) add("nombre", x.nombre, p.full_name);
  else if (x.nombre !== str(p.full_name)) add("nombre", x.nombre, p.full_name, "solo tildes/mayúsculas/espacios");
  if (x.correo) {
    if (x.correo !== email(p.email)) add("email", x.correo, p.email ?? "");
    if (x.correo !== email(p.edu_email)) add("edu_email", x.correo, p.edu_email ?? "");
  }
  if (p.is_active !== x.activo) add("activo", x.activo ? "activo" : `retirado ${x.fecha_retiro} (${x.estado_contratacion})`, p.is_active ? "activo" : "inactivo", "estado");
  if (x.tipo_contrato && x.tipo_contrato !== str(p.ct_name)) add("tipo_contrato", x.tipo_contrato, p.ct_name ?? "", "contrato");
  if (x.fecha_inicio && x.fecha_inicio !== str(p.ct_start)) add("fecha_inicio", x.fecha_inicio, p.ct_start ?? "", "contrato");
  if (x.fecha_fin !== str(p.ct_end) && (x.fecha_fin || x.tipo_contrato !== "I")) add("fecha_fin", x.fecha_fin, p.ct_end ?? "", "contrato");
  if (x.jornada && norm(x.jornada) !== norm(p.work_schedule)) add("jornada", x.jornada, p.work_schedule ?? "", "contrato");
  if (x.modalidad && norm(x.modalidad) !== norm(p.modality)) add("modalidad", x.modalidad, p.modality ?? "", "contrato");
  if (x.lite_cc && x.lite_cc !== p.manager_doc) add("lite", `${x.lite_cc} ${x.lite_nombre}`, p.manager_doc ? `${p.manager_doc} ${p.manager_name}` : "", "jerarquía");
  if (x.escuela && norm(x.escuela) !== norm(p.school)) add("escuela", x.escuela, p.school ?? "", "jerarquía");
  if (x.sede && norm(x.sede) !== norm(p.campus)) add("sede", x.sede, p.campus ?? "", "ubicación");
  if (x.regional && normKey(x.regional) !== normKey(p.region)) add("regional", x.regional, p.region ?? "", "ubicación");
  if (x.ciudad && norm(x.ciudad) !== norm(p.city)) add("ciudad", x.ciudad, p.city ?? "", "ubicación");
  if (!/DOCENTE/i.test(`${p.role ?? ""} ${p.role_eval ?? ""}`)) add("rol", "DOCENTE", `${p.role ?? ""} / ${p.role_eval ?? ""}`, "rol");
  return diffs;
}

async function main() {
  pool = createPool();
  const excel = readExcel();
  const db = await readDb();
  await pool.end();

  const missing = [];
  const diffs = [];
  for (const x of excel.byDoc.values()) {
    const p = db.byDoc.get(x.cedula);
    if (!p) {
      missing.push({ ...x, activo: x.activo ? "SI" : "NO" });
      continue;
    }
    for (const d of compare(x, p)) diffs.push({ cedula: x.cedula, nombre: x.nombre, person_id: p.id, fila_excel: x.fila, ...d });
  }

  const extraActive = db.rows
    .filter((p) => p.is_active && p.doc && !excel.byDoc.has(p.doc) && (String(p.role_id) === "2" || /DOCENTE/i.test(p.role_eval ?? "")))
    .map((p) => ({ person_id: p.id, cedula: p.doc, nombre: p.full_name, email: p.edu_email || p.email, rol: p.role, escuela: p.school, lite: p.manager_name, contrato: p.ct_name, fin_contrato: p.ct_end }));

  const byField = {};
  for (const d of diffs) byField[d.campo] = (byField[d.campo] || 0) + 1;
  const docsWithDiff = new Set(diffs.filter((d) => d.tipo !== "solo tildes/mayúsculas/espacios").map((d) => d.cedula));
  const resumen = [
    { item: "Docentes únicos en Excel", valor: excel.byDoc.size },
    { item: "  activos según Excel", valor: [...excel.byDoc.values()].filter((x) => x.activo).length },
    { item: "Encontrados en DB", valor: excel.byDoc.size - missing.length },
    { item: "Faltan en DB", valor: missing.length },
    { item: "  de ellos activos", valor: missing.filter((m) => m.activo === "SI").length },
    { item: "Docentes con alguna diferencia real", valor: docsWithDiff.size },
    { item: "Docentes 100% iguales", valor: excel.byDoc.size - missing.length - docsWithDiff.size },
    ...Object.entries(byField).sort((a, b) => b[1] - a[1]).map(([k, v]) => ({ item: `  diferencias en ${k}`, valor: v })),
    { item: "Docentes activos en DB que no están en el Excel", valor: extraActive.length },
    { item: "Problemas de calidad en el Excel", valor: excel.problems.length },
    { item: "Cédulas duplicadas en DB", valor: db.dbDups.length },
  ];

  fs.mkdirSync(OUT_DIR, { recursive: true });
  const wb = XLSX.utils.book_new();
  const sheet = (name, data) => XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(data.length ? data : [{ "(vacío)": "" }]), name);
  sheet("Resumen", resumen);
  sheet("Faltan en DB", missing);
  sheet("Diferencias", diffs);
  sheet("Activos DB no en Excel", extraActive);
  sheet("Problemas Excel", excel.problems);
  sheet("Duplicados DB", db.dbDups);
  const outFile = path.join(OUT_DIR, "auditoria-docentes.xlsx");
  XLSX.writeFile(wb, outFile);
  fs.writeFileSync(path.join(OUT_DIR, "auditoria-docentes.json"), JSON.stringify({ resumen, missing, diffs, extraActive, problems: excel.problems, dbDups: db.dbDups }, null, 2));

  console.table(resumen);
  console.log(`\nReporte: ${outFile}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(async (err) => {
    console.error(err);
    await pool?.end().catch(() => {});
    process.exitCode = 1;
  });
}
