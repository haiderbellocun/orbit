import { Router, type Request, type Response } from "express";
import { pool } from "../db/connection";
import { canViewPlantaHistory } from "../lib/retiredAreas";
import { parseSemesterCode } from "../lib/semesters";

/**
 * Planta Activa por semestre (2020-1 … actual), desde `person_contract_history`.
 *
 * Devuelve las filas con la misma forma que `GET /planta-activa`, para que el
 * front arme la misma rueda de áreas y equipos. Una persona cuenta en un
 * semestre si alguno de sus contratos se cruza con la ventana; si varios se
 * cruzan, vale el de mayor `start_date`. La escuela sale del programa y el
 * área del catálogo actual (las áreas no cambian); si la fila no trae ids se
 * usa el texto guardado.
 *
 * Solo devs y la allowlist de `canViewPlantaHistory` (Iron, Raúl, analistas).
 * Montar antes del router de Planta Activa: `/planta-activa/:id` capturaría
 * `/planta-activa/historico`.
 */
const router = Router();

let historyTable: Promise<string | null> | null = null;

/** Tabla calificada (core o public), o `null` si no se ha corrido la migración. */
function resolveHistoryTable(): Promise<string | null> {
  historyTable ??= pool
    .query<{ core: string | null; pub: string | null }>(
      `SELECT to_regclass('core.person_contract_history')::text AS core,
              to_regclass('public.person_contract_history')::text AS pub`
    )
    .then((r) => {
      const row = r.rows[0];
      const found = row?.core ? "core" : row?.pub ? "public" : null;
      // Sin tabla no se cachea: aparece en cuanto se corra la migración.
      if (!found) historyTable = null;
      return found ? `${found}.person_contract_history` : null;
    })
    .catch((e) => {
      historyTable = null;
      throw e;
    });
  return historyTable;
}

/** GET /planta-activa/historico?semestre=2023-2 */
router.get("/planta-activa/historico", async (req: Request, res: Response) => {
  if (!canViewPlantaHistory(req.orbitUser?.email)) {
    res.status(403).json({ error: "No tienes acceso al histórico de planta" });
    return;
  }
  try {
    const semester = parseSemesterCode(req.query.semestre ?? req.query.semester);
    if (!semester) {
      res.status(400).json({
        error: "Semestre inválido: usa AAAA-1 o AAAA-2, desde 2020-1 hasta el actual",
      });
      return;
    }
    const table = await resolveHistoryTable();
    if (!table) {
      res.json({ available: false, semester, data: [] });
      return;
    }
    const px = `${table.split(".")[0]}.`;

    const { rows } = await pool.query(
      `WITH hit AS (
         SELECT DISTINCT ON (h.document) h.*
         FROM ${table} h
         WHERE h.start_date <= $2::date
           AND COALESCE(h.end_date, 'infinity'::date) >= $1::date
         ORDER BY h.document, h.start_date DESC, h.id DESC
       )
       SELECT
         'h-' || hit.id AS id,
         hit.person_id,
         hit.document,
         hit.full_name AS name,
         COALESCE(hit.area_id, s.area_id) AS area_id,
         COALESCE(a.name, hit.area_name, '') AS area,
         s.id AS school_id,
         COALESCE(s.name, '') AS school,
         hit.program_id,
         COALESCE(pr.name, hit.program_name, '') AS program,
         hit.role_id,
         COALESCE(r.name, hit.role_name, '') AS role_name,
         COALESCE(r.code, '') AS role_code,
         'active' AS status,
         hit.id AS contract_type_id,
         NULLIF(TRIM(hit.contract_type), '') AS contract_type,
         NULLIF(TRIM(hit.work_schedule), '') AS contract_work_schedule,
         NULLIF(TRIM(hit.modality), '') AS contract_modality,
         to_char(hit.start_date, 'YYYY-MM-DD') AS contract_start_date,
         to_char(hit.end_date, 'YYYY-MM-DD') AS contract_end_date,
         CASE
           WHEN hit.work_schedule ~* 'medio|media|1/2' THEN 'half_time'
           WHEN hit.work_schedule ~* 'completo|full' THEN 'full_time'
         END AS contract_schedule
       FROM hit
       LEFT JOIN ${px}program pr ON pr.id = hit.program_id
       LEFT JOIN ${px}school s ON s.id = pr.school_id
       LEFT JOIN ${px}area a ON a.id = COALESCE(hit.area_id, s.area_id)
       LEFT JOIN ${px}role r ON r.id = hit.role_id
       ORDER BY hit.full_name ASC`,
      [semester.start, semester.end]
    );

    res.json({ available: true, semester, data: rows });
  } catch (e) {
    console.error("GET /planta-activa/historico failed:", e);
    res.status(500).json({ error: "Internal server error" });
  }
});

export default router;
