import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { pool } from "../db/connection";

/*
 * Copia propia de la foto de cada persona (bytes en la base de Orbit).
 *
 * Las fotos de Google son enlaces que dejan de funcionar cuando la persona
 * cambia su foto o se desactiva la cuenta; las subidas viven en el backend de
 * Organigrama. Guardando los bytes aquí, la foto se sigue viendo aunque el
 * origen desaparezca. Regla de oro: una foto guardada nunca se borra ni se
 * reemplaza por "nada"; solo se reemplaza por otra imagen válida.
 */

export type PhotoSource = "google" | "upload";

const MAX_BYTES = 3 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 10_000;

let tableReady: Promise<void> | null = null;

export function ensurePersonPhotoTable(): Promise<void> {
  tableReady ??= pool
    .query(
      `CREATE SCHEMA IF NOT EXISTS orbit_media;
       CREATE TABLE IF NOT EXISTS orbit_media.person_photo (
         person_id    bigint PRIMARY KEY,
         content_type text NOT NULL,
         bytes        bytea NOT NULL,
         sha256       text NOT NULL,
         source       text NOT NULL,
         source_url   text,
         created_at   timestamptz NOT NULL DEFAULT NOW(),
         updated_at   timestamptz NOT NULL DEFAULT NOW()
       );`
    )
    .then(() => undefined)
    .catch((e) => {
      tableReady = null; // reintentar en la próxima llamada
      throw e;
    });
  return tableReady;
}

/** Pide a Google la foto a 256 px en vez de la miniatura de 96 px del token. */
export function googlePhotoAtSize(url: string, size = 256): string {
  return /googleusercontent\.com\//.test(url)
    ? url.replace(/=s\d+(-c)?$/, "").concat(`=s${size}-c`)
    : url;
}

async function download(url: string): Promise<{ bytes: Buffer; contentType: string } | null> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, { signal: ctrl.signal, redirect: "follow" });
    if (!res.ok) return null;
    const contentType = (res.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
    // Solo mapas de bits: un SVG servido desde la API podría ejecutar script.
    if (!/^image\/(jpeg|png|webp|gif)$/.test(contentType)) return null;
    const bytes = Buffer.from(await res.arrayBuffer());
    if (bytes.length === 0 || bytes.length > MAX_BYTES) return null;
    return { bytes, contentType };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Descarga y guarda la foto. Una foto `upload` no la reemplaza una de Google.
 * Devuelve qué pasó; nunca lanza (la usa el login, que no debe fallar por esto).
 */
export async function storePersonPhotoFromUrl(
  personId: number,
  url: string,
  source: PhotoSource
): Promise<"saved" | "unchanged" | "kept-upload" | "download-failed" | "error"> {
  try {
    await ensurePersonPhotoTable();
    const img = await download(url);
    if (!img) return "download-failed";
    const sha = createHash("sha256").update(img.bytes).digest("hex");
    const { rows } = await pool.query(
      `INSERT INTO orbit_media.person_photo (person_id, content_type, bytes, sha256, source, source_url)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (person_id) DO UPDATE
         SET content_type = EXCLUDED.content_type,
             bytes        = EXCLUDED.bytes,
             sha256       = EXCLUDED.sha256,
             source       = EXCLUDED.source,
             source_url   = EXCLUDED.source_url,
             updated_at   = NOW()
       WHERE orbit_media.person_photo.sha256 IS DISTINCT FROM EXCLUDED.sha256
         AND NOT (orbit_media.person_photo.source = 'upload' AND EXCLUDED.source = 'google')
       RETURNING person_id`,
      [personId, img.contentType, img.bytes, sha, source, url]
    );
    if (rows.length > 0) return "saved";
    const cur = await pool.query(`SELECT source FROM orbit_media.person_photo WHERE person_id = $1`, [personId]);
    return cur.rows[0]?.source === "upload" && source === "google" ? "kept-upload" : "unchanged";
  } catch (e) {
    console.error(`[person-photo] personId=${personId} store failed:`, e);
    return "error";
  }
}

/**
 * Al iniciar sesión con Google: registra la foto en Organigrama (mismas reglas
 * que su ProfilePhotoSyncService) y guarda la copia propia. No bloquea ni
 * hace fallar el login.
 */
export async function syncGoogleLoginPhoto(personId: number, picture: string): Promise<void> {
  const url = picture.trim();
  if (!Number.isFinite(personId) || !/^https:\/\//i.test(url)) return;
  try {
    const t = await pool.query(`SELECT to_regclass('organigrama.person_profile_state') IS NOT NULL AS ok`);
    if (t.rows[0]?.ok === true) {
      // Completa si está vacía; actualiza si ya era de Google; una subida a mano no se toca.
      await pool.query(
        `INSERT INTO organigrama.person_profile_state
           (person_id, profile_photo_source, profile_photo_url, created_at, updated_at)
         VALUES ($1, 'google', $2, NOW(), NOW())
         ON CONFLICT (person_id) DO UPDATE
           SET profile_photo_source = 'google',
               profile_photo_url    = EXCLUDED.profile_photo_url,
               updated_at           = NOW()
         WHERE NULLIF(TRIM(organigrama.person_profile_state.profile_photo_url), '') IS NULL
            OR (organigrama.person_profile_state.profile_photo_source = 'google'
                AND organigrama.person_profile_state.profile_photo_url IS DISTINCT FROM EXCLUDED.profile_photo_url)`,
        [personId, url]
      );
    }
  } catch (e) {
    console.error(`[person-photo] personId=${personId} organigrama sync failed:`, e);
  }
  await storePersonPhotoFromUrl(personId, googlePhotoAtSize(url), "google");
}

/* --- URL firmada: una <img> no puede mandar el token, así que la URL lleva su propia firma. --- */

function signingKey(): string {
  const secret = (process.env.PERSON_PHOTO_SECRET ?? process.env.JWT_SECRET ?? "").trim();
  if (!secret) throw new Error("JWT_SECRET no configurado");
  return secret;
}

function sign(personId: number): string {
  return createHmac("sha256", signingKey())
    .update(`person-photo:${personId}`)
    .digest("base64url")
    .slice(0, 32);
}

export function verifyPhotoSignature(personId: number, sig: string): boolean {
  try {
    const a = Buffer.from(sign(personId));
    const b = Buffer.from(sig ?? "");
    return a.length === b.length && timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

/** Ruta relativa a la base de la API (el front le antepone su BASE_URL). */
export function personPhotoPath(personId: number, version: string): string {
  return `/person-photos/${personId}?v=${encodeURIComponent(version)}&s=${sign(personId)}`;
}

/**
 * Si la fila trae copia propia (`photo_backup_v`), su foto pasa a ser la
 * guardada en Orbit; si no, queda la de Organigrama (`photo_url`).
 */
export function attachStoredPhoto<T extends Record<string, unknown>>(row: T): T {
  const { photo_backup_v: v, ...rest } = row as Record<string, unknown>;
  if (v != null && rest.id != null) {
    try {
      rest.photo_url = personPhotoPath(Number(rest.id), String(v));
    } catch {
      /* sin secreto: se deja la URL de origen */
    }
  }
  return rest as T;
}
