/**
 * Job programado (lunes a viernes, 8:00 y 17:00 de Bogotá; el fin de semana la BD se apaga): deja docentes y LITEs de Orbit
 * iguales al Google Sheet "Base Consolidada Entrega FC".
 *
 * Las reglas viven en sync-lites-… y sync-docentes-from-base-consolidada.mjs;
 * aquí solo se descarga la hoja, se frena si algo se ve mal y se registra:
 *   1. Descarga el Sheet como .xlsx (Drive API, credenciales por defecto de GCP).
 *   2. Valida hojas, encabezados y celdas con error. El Sheet se alimenta con
 *      IMPORTRANGE: si ese enlace falla llega vacío, y como "no está en la base
 *      = inactivo", aplicarlo dejaría a todos inactivos.
 *   3. LITEs y luego docentes, en UNA transacción. Si hay más inactivaciones que
 *      el tope, no se aplica nada.
 *   4. Vuelve a comparar: si tras escribir aún quedan cambios, se revierte.
 *   5. Registra la corrida en core.base_consolidada_sync_run.
 *
 * Uso (desde orbit-api):
 *   node scripts/sync-base-consolidada-job.mjs                    # dry-run, solo lectura
 *   node scripts/sync-base-consolidada-job.mjs --apply
 *   (opcional) --excel "../copia.xlsx"    usa un archivo en vez de descargar
 *   (opcional) --allow-mass-deactivation  omite el tope, tras revisar el dry-run
 *
 * Sale con código 1 si se bloquea o falla.
 */
import fs from "fs";
import os from "os";
import path from "path";
import { GoogleAuth } from "google-auth-library";
import XLSX from "xlsx";
import { createPool, digits, norm } from "./audit-docentes-vs-base-consolidada.mjs";
import { applyDocentes, planDocentes } from "./sync-docentes-from-base-consolidada.mjs";
import { applyLites, planLites } from "./sync-lites-from-base-consolidada.mjs";

const APPLY = process.argv.includes("--apply");
const ALLOW_MASS = process.argv.includes("--allow-mass-deactivation");
const SHEET_ID = process.env.BASE_CONSOLIDADA_SHEET_ID || "1HUDIEKJacXUyc-4t5RJFLIXSEVp-3212kgYyFJg3S0w";
const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const LOCK_KEY = 726354;

/** Tope de inactivaciones por corrida: el mayor entre un mínimo y un % de los activos. */
const LIMITS = {
  docentes: { min: 25, pct: 0.05 },
  lites: { min: 5, pct: 0.1 },
};

const REQUIRED = {
  "Base Docente": [
    "Identificación", "Nombres", "Apellidos", "CORREO DOCENTE", "Tipo Contrato", "Fecha Inicio", "Fecha Vencimiento",
    "FECHA RETIRO", "Modalidad", "Nombre Centro Costo", "Nombre Área", "Descripción Clase Nómina", "Horas Contrato",
    "Revision Datos", "CEDU", "NOMBRE LITE", "ESCUELA",
  ],
  Origen: ["Identificación", "Nombre Nivel 2", "Nombre Nivel 3"],
};
/** "Base Lite" se lee por posición: el orden también debe coincidir. */
const LITE_HEADERS = [
  "ESCUELA", "CC COORDINADOR", "COORDINADOR", "DOCUMENTO", "NOMBRE COMPLETO", "CORREO CORPORATIVO",
  "PROGRAMA", "LINEA", "PROGRAMA 2", "LINEA", "PROGRAMA 3", "LINEA", "ACTIVO",
];
const BROKEN = /^(#(REF|ERROR|VALUE|NAME|N\/A|DIV|NULL|NUM)|LOADING|CARGANDO)/;

/** La hoja o el volumen de cambios no son confiables: no se aplica nada. */
class BlockedError extends Error {}

async function downloadSheet() {
  const auth = new GoogleAuth({ scopes: ["https://www.googleapis.com/auth/drive.readonly"] });
  const client = await auth.getClient();
  const res = await client.request({
    url: `https://www.googleapis.com/drive/v3/files/${SHEET_ID}/export`,
    params: { mimeType: XLSX_MIME },
    responseType: "arraybuffer",
    timeout: 120000,
    retry: true,
  }).catch((err) => {
    const status = err.status ?? err.response?.status;
    if (status !== 403 && status !== 404) throw err;
    throw new BlockedError(`Sin acceso al Sheet (${status}): compartirlo como lector con la cuenta de servicio del job`);
  });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "base-consolidada-"));
  const file = path.join(dir, "base.xlsx");
  fs.writeFileSync(file, Buffer.from(res.data));
  return { file, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

function validateWorkbook(file) {
  const wb = XLSX.readFile(file);
  const errors = [];
  const matrix = (name) => {
    if (!wb.Sheets[name]) {
      errors.push(`falta la hoja "${name}"`);
      return null;
    }
    return XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, defval: "" });
  };
  const checkKeys = (name, rows, cols) => {
    if (!rows.slice(1).some((r) => digits(r[cols[0]]))) errors.push(`"${name}" no tiene filas con cédula`);
    const bad = rows.slice(1).filter((r) => cols.some((c) => BROKEN.test(norm(r[c])))).length;
    if (bad) errors.push(`"${name}" tiene ${bad} filas con error en cédula, nombre o estado`);
  };

  for (const [name, headers] of Object.entries(REQUIRED)) {
    const rows = matrix(name);
    if (!rows) continue;
    const found = (rows[0] ?? []).map(String);
    const missing = headers.filter((h) => !found.includes(h));
    if (missing.length) errors.push(`"${name}" sin las columnas: ${missing.join(", ")}`);
    else if (name === "Base Docente") checkKeys(name, rows, ["Identificación", "Nombres", "Apellidos", "Revision Datos"].map((h) => found.indexOf(h)));
    else checkKeys(name, rows, [found.indexOf("Identificación")]);
  }
  const lite = matrix("Base Lite");
  if (lite) {
    const wrong = LITE_HEADERS.filter((h, i) => norm(lite[0]?.[i]) !== h);
    if (wrong.length) errors.push(`"Base Lite" cambió de columnas (no coinciden: ${wrong.join(", ")})`);
    else checkKeys("Base Lite", lite, [3, 4, 12]);
  }
  if (errors.length) throw new BlockedError(`El Sheet no es confiable: ${errors.join("; ")}`);
}

function checkDeactivations(kind, plan) {
  const n = plan.updates.filter((u) => u.set.is_active === false).length;
  const { min, pct } = LIMITS[kind];
  const max = Math.max(min, Math.floor(plan.activos_db * pct));
  if (n > max && !ALLOW_MASS) {
    throw new BlockedError(`Se inactivarían ${n} ${kind} de ${plan.activos_db} activos (tope ${max})`);
  }
}

const pendingCount = (p) => p.updates.length + (p.creates?.length ?? 0);

async function ensureRunTable(client) {
  await client.query(`
    CREATE TABLE IF NOT EXISTS core.base_consolidada_sync_run (
      id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      started_at TIMESTAMPTZ NOT NULL,
      finished_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      status TEXT NOT NULL CHECK (status IN ('ok', 'blocked', 'error')),
      message TEXT,
      detail JSONB
    )`);
}

async function recordRun(client, startedAt, status, message, detail) {
  await client.query(
    `INSERT INTO core.base_consolidada_sync_run (started_at, finished_at, status, message, detail)
     VALUES ($1, clock_timestamp(), $2, $3, $4)`,
    [startedAt, status, message, detail ? JSON.stringify(detail) : null]
  );
}

async function syncInTransaction(client, file, startedAt) {
  await client.query("BEGIN");
  try {
    await client.query("SET LOCAL lock_timeout = '10s'");
    const lock = await client.query("SELECT pg_try_advisory_xact_lock($1) AS ok", [LOCK_KEY]);
    if (!lock.rows[0].ok) throw new BlockedError("Ya hay otra sincronización en curso");

    // LITEs primero: quien pasa de DOCENTE a LITE deja de contar como docente.
    const lites = await planLites(client, file);
    checkDeactivations("lites", lites);
    const liteResult = await applyLites(client, lites);
    const docentes = await planDocentes(client, file);
    checkDeactivations("docentes", docentes);
    const result = await applyDocentes(client, docentes);

    const after = { lites: await planLites(client, file), docentes: await planDocentes(client, file) };
    const left = pendingCount(after.lites) + pendingCount(after.docentes);
    if (left) {
      const sample = [...after.lites.updates, ...after.lites.creates, ...after.docentes.updates, ...after.docentes.creates].slice(0, 5);
      throw new Error(`Tras aplicar quedan ${left} diferencias sin resolver: ${sample.map((u) => `${u.cedula} ${(u.cambios ?? ["crear"]).join(", ")}`).join(" | ")}`);
    }
    await recordRun(client, startedAt, "ok", null, { lites, docentes, created_ids: [...liteResult.createdIds, ...result.createdIds] });
    await client.query("COMMIT");
    return { lites, docentes };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  }
}

function printSummary({ lites, docentes }) {
  console.log(JSON.stringify({ event: "base_consolidada_sync", modo: APPLY ? "apply" : "dry-run", lites: lites.resumen, docentes: docentes.resumen }));
  for (const x of docentes.inactivos_con_carga) {
    console.warn(`AVISO: ${x.cedula} ${x.nombre} queda inactivo con carga vigente (${x.asignaciones} asignaciones, ${x.periodos})`);
  }
}

async function main() {
  const startedAt = new Date();
  const i = process.argv.indexOf("--excel");
  if (i >= 0 && !process.argv[i + 1]) throw new Error("--excel necesita una ruta");
  const pool = createPool({ readOnly: !APPLY });
  const client = await pool.connect();
  let cleanup = () => {};
  try {
    if (APPLY) await ensureRunTable(client);
    let file;
    if (i >= 0) file = path.resolve(process.argv[i + 1]);
    else ({ file, cleanup } = await downloadSheet());
    validateWorkbook(file);

    if (APPLY) {
      printSummary(await syncInTransaction(client, file, startedAt));
      return;
    }
    const lites = await planLites(client, file);
    const docentes = await planDocentes(client, file);
    printSummary({ lites, docentes });
    checkDeactivations("lites", lites);
    checkDeactivations("docentes", docentes);
  } catch (err) {
    if (APPLY) {
      await recordRun(client, startedAt, err instanceof BlockedError ? "blocked" : "error", err.message, null)
        .catch((e) => console.error("No se pudo registrar la corrida:", e.message));
    }
    throw err;
  } finally {
    cleanup();
    client.release();
    await pool.end();
  }
}

main().catch((err) => {
  console.error(err instanceof BlockedError ? `BLOQUEADO, no se aplicó nada. ${err.message}` : err);
  process.exitCode = 1;
});
