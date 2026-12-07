/**
 * Copia a orbit_media.person_photo las fotos que ya tiene Organigrama
 * (organigrama.person_profile_state: Google y subidas), para que no se pierdan
 * si el enlace de origen deja de funcionar. Desde ahora el login de Orbit
 * mantiene la copia al día (src/lib/personPhotoStore.ts); este script es para
 * lo que ya existía.
 *
 * Mismas reglas que la API: una foto guardada nunca se borra; una subida a
 * mano no la reemplaza una de Google; si la imagen no cambió no se reescribe.
 *
 * Uso (desde orbit-api):
 *   node scripts/backfill-person-photos.mjs            # dry-run (solo descarga y reporta)
 *   node scripts/backfill-person-photos.mjs --apply    # guarda
 */
import { createHash } from "node:crypto";
import { createPool } from "./audit-docentes-vs-base-consolidada.mjs";

const APPLY = process.argv.includes("--apply");
const ORIGIN = (process.env.ORGANIGRAMA_PUBLIC_ORIGIN || "https://organigrama-backend-550902908078.us-central1.run.app").replace(/\/+$/, "");
const CONCURRENCY = 6;

const resolveUrl = (raw, source) => {
  let url = (raw || "").trim();
  if (!url) return null;
  if (url.startsWith("/")) url = ORIGIN + url;
  if (!/^https:\/\//i.test(url)) return null;
  if (source === "google" && /googleusercontent\.com\//.test(url)) url = url.replace(/=s\d+(-c)?$/, "") + "=s256-c";
  return url;
};

async function download(url) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 10_000);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    if (!res.ok) return { error: `HTTP ${res.status}` };
    const type = (res.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
    if (!/^image\/(jpeg|png|webp|gif)$/.test(type)) return { error: `tipo ${type || "?"}` };
    const bytes = Buffer.from(await res.arrayBuffer());
    if (!bytes.length || bytes.length > 3 * 1024 * 1024) return { error: `tamaño ${bytes.length}` };
    return { bytes, type };
  } catch (e) {
    return { error: e.name === "AbortError" ? "timeout" : String(e.message || e) };
  } finally {
    clearTimeout(t);
  }
}

async function main() {
  const pool = createPool({ readOnly: !APPLY });
  const client = await pool.connect();
  try {
    if (APPLY) {
      await client.query(`CREATE SCHEMA IF NOT EXISTS orbit_media;
        CREATE TABLE IF NOT EXISTS orbit_media.person_photo (
          person_id bigint PRIMARY KEY, content_type text NOT NULL, bytes bytea NOT NULL,
          sha256 text NOT NULL, source text NOT NULL, source_url text,
          created_at timestamptz NOT NULL DEFAULT NOW(), updated_at timestamptz NOT NULL DEFAULT NOW())`);
    }
    const { rows } = await client.query(`
      SELECT pps.person_id, COALESCE(pps.profile_photo_source, 'google') AS source, pps.profile_photo_url AS url, p.full_name
        FROM organigrama.person_profile_state pps
        JOIN core.person p ON p.id = pps.person_id
       WHERE NULLIF(TRIM(pps.profile_photo_url), '') IS NOT NULL
       ORDER BY pps.person_id`);
    console.log(`Fotos en Organigrama: ${rows.length}`);

    const result = { saved: 0, unchanged: 0, keptUpload: 0, failed: [] };
    let next = 0;
    const work = async () => {
      while (next < rows.length) {
        const r = rows[next++];
        const source = r.source === "upload" ? "upload" : "google";
        const url = resolveUrl(r.url, source);
        if (!url) { result.failed.push({ id: r.person_id, nombre: r.full_name, motivo: "URL no válida" }); continue; }
        const img = await download(url);
        if (img.error) { result.failed.push({ id: r.person_id, nombre: r.full_name, motivo: img.error }); continue; }
        if (!APPLY) { result.saved++; continue; }
        const sha = createHash("sha256").update(img.bytes).digest("hex");
        const up = await pool.query(
          `INSERT INTO orbit_media.person_photo (person_id, content_type, bytes, sha256, source, source_url)
           VALUES ($1, $2, $3, $4, $5, $6)
           ON CONFLICT (person_id) DO UPDATE
             SET content_type = EXCLUDED.content_type, bytes = EXCLUDED.bytes, sha256 = EXCLUDED.sha256,
                 source = EXCLUDED.source, source_url = EXCLUDED.source_url, updated_at = NOW()
           WHERE orbit_media.person_photo.sha256 IS DISTINCT FROM EXCLUDED.sha256
             AND NOT (orbit_media.person_photo.source = 'upload' AND EXCLUDED.source = 'google')
           RETURNING person_id`,
          [r.person_id, img.type, img.bytes, sha, source, url]
        );
        if (up.rowCount) result.saved++;
        else result.unchanged++;
      }
    };
    await Promise.all(Array.from({ length: CONCURRENCY }, work));

    console.log(APPLY ? `Guardadas: ${result.saved} · sin cambios: ${result.unchanged}` : `Descargables (se guardarían): ${result.saved}`);
    if (result.failed.length) {
      console.log(`No se pudieron descargar: ${result.failed.length}`);
      console.table(result.failed);
    }
    if (!APPLY) console.log("\nDry-run: no se escribió nada. Usa --apply para guardar.");
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
