import { Router, type Request, type Response } from "express";
import { pool } from "../db/connection";
import { ensurePersonPhotoTable, verifyPhotoSignature } from "../lib/personPhotoStore";

/**
 * Sirve la copia guardada de la foto de una persona. Va antes del middleware
 * de sesión porque una <img> no manda el token: la URL trae su propia firma
 * (`s`), que solo emite la API al listar Planta Activa. `v` cambia cuando la
 * foto cambia, así que la respuesta se puede cachear sin miedo.
 */
const router = Router();

router.get("/person-photos/:id", async (req: Request, res: Response) => {
  const id = Number(req.params.id);
  const sig = typeof req.query.s === "string" ? req.query.s : "";
  if (!Number.isSafeInteger(id) || id <= 0 || !verifyPhotoSignature(id, sig)) {
    res.status(404).end();
    return;
  }
  try {
    await ensurePersonPhotoTable();
    const { rows } = await pool.query(
      `SELECT content_type, bytes, sha256 FROM orbit_media.person_photo WHERE person_id = $1`,
      [id]
    );
    const photo = rows[0] as { content_type: string; bytes: Buffer; sha256: string } | undefined;
    if (!photo) {
      res.status(404).end();
      return;
    }
    const etag = `"${photo.sha256.slice(0, 32)}"`;
    res.setHeader("ETag", etag);
    res.setHeader("Cache-Control", "private, max-age=604800, immutable");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
    if (req.headers["if-none-match"] === etag) {
      res.status(304).end();
      return;
    }
    res.setHeader("Content-Type", photo.content_type);
    res.end(photo.bytes);
  } catch (e) {
    console.error("GET /person-photos/:id failed:", e);
    res.status(500).end();
  }
});

export default router;
