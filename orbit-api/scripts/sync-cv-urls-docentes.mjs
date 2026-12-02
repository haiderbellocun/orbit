/**
 * Llena core.person.cv_url con el enlace (Drive) a la hoja de vida de cada docente.
 *
 * Regla (Operaciones, dic-2026): solo se muestra la hoja de vida de los docentes
 * ACTIVOS según "Base Consolidada Entrega FC.xlsx" (base de Viviana y Tania).
 *
 *   1. Lee "Docentes_activos_2026 (1).xlsx" (Nombre completo + Hoja de vida).
 *      Ese archivo no trae cédula: se cruza por nombre (sin tildes, palabras en
 *      cualquier orden) contra la Base Consolidada.
 *   2. Solo cuentan los docentes activos de la Base Consolidada (mismo criterio
 *      que audit-docentes-vs-base-consolidada.mjs).
 *   3. Con la cédula se ubica la persona en core.person y se escribe cv_url
 *      SOLO si está vacío. Un enlace ya cargado (p. ej. editado a mano en
 *      Planta Activa) nunca se sobrescribe ni se borra; las diferencias se
 *      reportan para revisarlas.
 *
 * Uso (desde orbit-api):
 *   node scripts/sync-cv-urls-docentes.mjs            # dry-run (solo reporta)
 *   node scripts/sync-cv-urls-docentes.mjs --apply    # escribe (1 transacción)
 *   node scripts/sync-cv-urls-docentes.mjs --links "../otro.xlsx"
 */
import path from "path";
import { fileURLToPath } from "url";
import XLSX from "xlsx";
import { createPool, readExcel, norm, str } from "./audit-docentes-vs-base-consolidada.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APPLY = process.argv.includes("--apply");
const linksArg = process.argv.indexOf("--links");
const LINKS_XLSX = path.resolve(
  linksArg >= 0 && process.argv[linksArg + 1]
    ? process.argv[linksArg + 1]
    : path.resolve(__dirname, "../../Docentes_activos_2026 (1).xlsx")
);

/** Nombre comparable: sin tildes ni signos, palabras ordenadas. */
const nameKey = (v) => norm(v).replace(/[^A-Z ]/g, " ").split(" ").filter(Boolean).sort().join(" ");

function readLinks() {
  const wb = XLSX.readFile(LINKS_XLSX);
  const rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { defval: "" });
  return rows
    .map((r, i) => ({ fila: i + 2, nombre: str(r["Nombre completo"]), url: str(r["Hoja de vida"]) }))
    .filter((r) => r.nombre || r.url);
}

async function main() {
  const { byDoc } = readExcel();
  const activeByName = new Map();
  for (const x of byDoc.values()) {
    if (!x.activo) continue;
    const k = nameKey(x.nombre);
    activeByName.set(k, [...(activeByName.get(k) ?? []), x]);
  }

  const report = { enlaces: 0, sinUrl: [], noActivo: [], ambiguo: [], noEnDb: [] };
  const wanted = new Map(); // cédula -> url
  for (const r of readLinks()) {
    report.enlaces += 1;
    if (!/^https?:\/\//i.test(r.url)) {
      report.sinUrl.push(r);
      continue;
    }
    const hits = activeByName.get(nameKey(r.nombre)) ?? [];
    if (hits.length === 0) report.noActivo.push(r);
    else if (hits.length > 1) report.ambiguo.push({ ...r, cedulas: hits.map((h) => h.cedula).join(", ") });
    else wanted.set(hits[0].cedula, r.url);
  }

  const pool = createPool({ readOnly: !APPLY });
  const client = await pool.connect();
  try {
    const { rows: hasCol } = await client.query(
      `SELECT 1 FROM information_schema.columns WHERE table_schema='core' AND table_name='person' AND column_name='cv_url'`
    );
    const { rows: persons } = await client.query(
      `SELECT id, regexp_replace(COALESCE(document,''),'\\D','','g') AS doc, full_name, is_active
              ${hasCol.length ? ", cv_url" : ", NULL::text AS cv_url"}
         FROM core.person`
    );
    const byDocDb = new Map();
    for (const p of persons) if (p.doc && !byDocDb.has(p.doc)) byDocDb.set(p.doc, p);

    const sets = [];
    const keptManual = [];
    for (const [doc, url] of wanted) {
      const p = byDocDb.get(doc);
      if (!p) report.noEnDb.push({ cedula: doc, url });
      else if (!p.cv_url) sets.push({ id: p.id, url, name: p.full_name, active: p.is_active });
      else if (p.cv_url !== url) keptManual.push({ cedula: doc, nombre: p.full_name, actual: p.cv_url, excel: url });
    }

    console.log(`Enlaces leídos: ${report.enlaces}`);
    console.log(`Cruzan con docente activo (Base Consolidada): ${wanted.size}`);
    console.log(`  · sin URL válida: ${report.sinUrl.length}`);
    console.log(`  · no activos / no encontrados en la base: ${report.noActivo.length}`);
    console.log(`  · nombre ambiguo: ${report.ambiguo.length}`);
    console.log(`  · cédula no existe en core.person: ${report.noEnDb.length}`);
    console.log(`Cambios: ${sets.length} cv_url vacíos a llenar`);
    console.log(`Se conservan ${keptManual.length} enlaces ya cargados que difieren del Excel`);
    const inactiveInDb = sets.filter((s) => !s.active);
    if (inactiveInDb.length) console.log(`  (ojo: ${inactiveInDb.length} figuran inactivos en core.person)`);
    for (const [label, list] of [
      ["Sin URL", report.sinUrl],
      ["No activos", report.noActivo],
      ["Ambiguos", report.ambiguo],
      ["No en DB", report.noEnDb],
      ["Enlace actual distinto al Excel (se conserva el actual)", keptManual],
    ]) {
      if (list.length) console.log(`\n${label}:`, list.slice(0, 20));
    }

    if (!APPLY) {
      console.log("\nDry-run: no se escribió nada. Usa --apply para aplicar.");
      return;
    }
    await client.query("BEGIN");
    await client.query("ALTER TABLE core.person ADD COLUMN IF NOT EXISTS cv_url text");
    for (const s of sets) {
      await client.query(
        "UPDATE core.person SET cv_url = $2 WHERE id = $1 AND NULLIF(TRIM(cv_url), '') IS NULL",
        [s.id, s.url]
      );
    }
    await client.query("COMMIT");
    console.log(`\nAplicado: ${sets.length} enlaces llenados.`);
  } catch (e) {
    if (APPLY) await client.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
