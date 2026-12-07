/**
 * Llena core.person.cv_url con la hoja de vida (Drive) del personal de planta.
 *
 * Fuente: organigrama.person_cv, que mantiene el sync de Organigrama
 * (`npm run sync:drive-cv` en Organigrama_Backend) a partir de la carpeta de
 * Drive de hojas de vida de planta. Solo se toman filas activas (is_active).
 * Este script NO consulta Drive: si falta un CV, primero hay que correr ese sync.
 *
 * Igual que sync-cv-urls-docentes.mjs, solo escribe cv_url cuando está vacío.
 * Un enlace ya cargado (docente, o editado a mano en Planta Activa) nunca se
 * sobrescribe; las diferencias se reportan para revisarlas.
 *
 * Uso (desde orbit-api):
 *   node scripts/sync-cv-urls-planta.mjs            # dry-run (solo reporta)
 *   node scripts/sync-cv-urls-planta.mjs --apply    # escribe (1 transacción)
 */
import { createPool } from "./audit-docentes-vs-base-consolidada.mjs";

const APPLY = process.argv.includes("--apply");

async function main() {
  const pool = createPool({ readOnly: !APPLY });
  const client = await pool.connect();
  try {
    const { rows } = await client.query(`
      SELECT p.id, p.full_name, p.is_active, p.document,
             NULLIF(TRIM(p.cv_url), '') AS cv_url,
             cv.drive_web_url AS drive_url, cv.drive_area_folder
        FROM organigrama.person_cv cv
        JOIN core.person p ON p.id = cv.person_id
       WHERE cv.is_active
         AND NULLIF(TRIM(cv.drive_web_url), '') IS NOT NULL`);

    const sets = rows.filter((r) => !r.cv_url);
    const same = rows.filter((r) => r.cv_url && r.cv_url === r.drive_url);
    const differs = rows.filter((r) => r.cv_url && r.cv_url !== r.drive_url);

    console.log(`CV activos en organigrama.person_cv: ${rows.length}`);
    console.log(`  · ya tienen el mismo enlace: ${same.length}`);
    console.log(`  · tienen otro enlace (se conserva): ${differs.length}`);
    console.log(`Cambios: ${sets.length} cv_url vacíos a llenar`);
    const inactive = sets.filter((s) => !s.is_active);
    if (inactive.length) console.log(`  (ojo: ${inactive.length} figuran inactivos en core.person)`);
    if (differs.length) {
      console.log("\nEnlace actual distinto al de Drive (se conserva el actual):");
      console.table(differs.slice(0, 30).map((d) => ({ cedula: d.document, nombre: d.full_name, actual: d.cv_url, drive: d.drive_url })));
    }

    if (!APPLY) {
      console.log("\nDry-run: no se escribió nada. Usa --apply para aplicar.");
      return;
    }
    await client.query("BEGIN");
    await client.query("ALTER TABLE core.person ADD COLUMN IF NOT EXISTS cv_url text");
    let n = 0;
    for (const s of sets) {
      const r = await client.query(
        "UPDATE core.person SET cv_url = $2 WHERE id = $1 AND NULLIF(TRIM(cv_url), '') IS NULL",
        [s.id, s.drive_url]
      );
      n += r.rowCount;
    }
    await client.query("COMMIT");
    console.log(`\nAplicado: ${n} enlaces llenados.`);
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
