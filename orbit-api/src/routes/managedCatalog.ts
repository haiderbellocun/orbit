import { Router } from "express";
import { pool } from "../db/connection";
import { qualifiedCoreTable, resolveCoreSchemaMode } from "../lib/coreSchema";

/**
 * Administración del catálogo institucional (vista "Gestión"): áreas y
 * programas. Los roles viven en routes/roles.ts con el mismo contrato.
 * Un registro con personas activas asignadas no se puede inhabilitar.
 */
const router = Router();

async function tables() {
  const mode = await resolveCoreSchemaMode();
  if (!mode) return null;
  const t = (name: string) => qualifiedCoreTable(mode, name);
  const ppa = t("person_program_assignments");
  const { rows } = await pool.query(`SELECT to_regclass($1) IS NOT NULL AS ok`, [ppa]);
  return {
    area: t("area"),
    school: t("school"),
    program: t("program"),
    person: t("person"),
    ppa: rows[0]?.ok ? ppa : null,
  };
}
type Tables = NonNullable<Awaited<ReturnType<typeof tables>>>;

const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");
const parseId = (value: unknown) => {
  const id = Number.parseInt(String(value ?? ""), 10);
  return id > 0 ? id : null;
};
const isUniqueViolation = (error: unknown) => (error as { code?: string }).code === "23505";
const unavailable = (res: import("express").Response) =>
  res.status(503).json({ error: "El catálogo no está disponible" });

/* ─────────────────────────────── Áreas ─────────────────────────────── */

const areaAssigned = (t: Tables, areaRef: string) => `(
  SELECT COUNT(*)::int FROM ${t.person} p
  LEFT JOIN ${t.school} s ON s.id = p.school_id
  WHERE COALESCE(p.is_active, true) AND COALESCE(p.area_id, s.area_id) = ${areaRef}
)`;

const areaSelect = (t: Tables) => `
  SELECT a.id::int AS id, a.code, a.name, COALESCE(a.is_active, true) AS is_active,
    (SELECT COUNT(*)::int FROM ${t.school} s WHERE s.area_id = a.id AND COALESCE(s.is_active, true)) AS school_count,
    ${areaAssigned(t, "a.id")} AS assigned_count
  FROM ${t.area} a`;

async function areaById(t: Tables, id: number) {
  const { rows } = await pool.query(`${areaSelect(t)} WHERE a.id = $1`, [id]);
  return rows[0] ?? null;
}

async function areaNameTaken(t: Tables, name: string, exceptId: number | null) {
  const { rows } = await pool.query(
    `SELECT 1 FROM ${t.area} WHERE LOWER(TRIM(name)) = LOWER($1) AND ($2::bigint IS NULL OR id <> $2) LIMIT 1`,
    [name, exceptId]
  );
  return rows.length > 0;
}

router.get("/managed-catalog/areas", async (_req, res) => {
  try {
    const t = await tables();
    if (!t) return void res.json([]);
    const { rows } = await pool.query(`${areaSelect(t)} ORDER BY a.name, a.id`);
    res.json(rows);
  } catch (error) {
    console.error("GET /managed-catalog/areas failed:", error);
    res.status(500).json({ error: "No se pudieron cargar las áreas" });
  }
});

router.post("/managed-catalog/areas", async (req, res) => {
  const name = text(req.body?.name), code = text(req.body?.code);
  if (!name) return void res.status(400).json({ error: "El nombre del área es obligatorio" });
  try {
    const t = await tables();
    if (!t) return void unavailable(res);
    if (await areaNameTaken(t, name, null)) return void res.status(409).json({ error: "Ya existe un área con ese nombre" });
    const { rows } = await pool.query(
      `INSERT INTO ${t.area} (name, code, is_active) VALUES ($1, NULLIF($2, ''), true) RETURNING id::int AS id`,
      [name, code]
    );
    res.status(201).json(await areaById(t, rows[0].id));
  } catch (error) {
    if (isUniqueViolation(error)) return void res.status(409).json({ error: "Ya existe un área con ese código" });
    console.error("POST /managed-catalog/areas failed:", error);
    res.status(500).json({ error: "No se pudo crear el área" });
  }
});

router.patch("/managed-catalog/areas/:id", async (req, res) => {
  const id = parseId(req.params.id), name = text(req.body?.name), code = text(req.body?.code);
  if (!id || !name) return void res.status(400).json({ error: "El id y el nombre del área son obligatorios" });
  try {
    const t = await tables();
    if (!t) return void unavailable(res);
    if (await areaNameTaken(t, name, id)) return void res.status(409).json({ error: "Ya existe un área con ese nombre" });
    const { rowCount } = await pool.query(
      `UPDATE ${t.area} SET name = $1, code = NULLIF($2, ''), updated_at = NOW() WHERE id = $3`,
      [name, code, id]
    );
    if (!rowCount) return void res.status(404).json({ error: "Área no encontrada" });
    res.json(await areaById(t, id));
  } catch (error) {
    if (isUniqueViolation(error)) return void res.status(409).json({ error: "Ya existe un área con ese código" });
    console.error("PATCH /managed-catalog/areas/:id failed:", error);
    res.status(500).json({ error: "No se pudo actualizar el área" });
  }
});

router.patch("/managed-catalog/areas/:id/status", async (req, res) => {
  const id = parseId(req.params.id), isActive = req.body?.is_active;
  if (!id || typeof isActive !== "boolean") return void res.status(400).json({ error: "El estado del área es inválido" });
  try {
    const t = await tables();
    if (!t) return void unavailable(res);
    const current = await areaById(t, id);
    if (!current) return void res.status(404).json({ error: "Área no encontrada" });
    if (!isActive && current.assigned_count > 0) {
      return void res.status(409).json({
        error: `Área asignada a ${current.assigned_count} persona(s) activa(s); no se puede inhabilitar`,
        assigned_count: current.assigned_count,
      });
    }
    await pool.query(`UPDATE ${t.area} SET is_active = $1, updated_at = NOW() WHERE id = $2`, [isActive, id]);
    res.json(await areaById(t, id));
  } catch (error) {
    console.error("PATCH /managed-catalog/areas/:id/status failed:", error);
    res.status(500).json({ error: "No se pudo actualizar el estado del área" });
  }
});

/* ───────────────────────────── Programas ───────────────────────────── */
// `kind`: pregrado / especializacion. program.level está vacío en la base, así
// que el nivel se deriva de la escuela (la escuela ESPECIALIZACIONES = posgrado).

const programAssigned = (t: Tables, programRef: string) => `(
  SELECT COUNT(*)::int FROM ${t.person} p
  WHERE COALESCE(p.is_active, true) AND (
    p.program_id = ${programRef}
    ${t.ppa ? `OR EXISTS (SELECT 1 FROM ${t.ppa} x WHERE x.person_id = p.id AND ${programRef} = ANY(x.programs_id))` : ""}
  )
)`;

const programSelect = (t: Tables) => `
  SELECT pr.id::int AS id, pr.code, pr.name, pr.school_id::int AS school_id, s.name AS school_name,
    COALESCE(pr.is_active, true) AS is_active,
    CASE WHEN UPPER(COALESCE(s.name, '')) LIKE 'ESPECIALIZ%' THEN 'especializacion' ELSE 'pregrado' END AS kind,
    ${programAssigned(t, "pr.id")} AS assigned_count
  FROM ${t.program} pr
  LEFT JOIN ${t.school} s ON s.id = pr.school_id`;

async function programById(t: Tables, id: number) {
  const { rows } = await pool.query(`${programSelect(t)} WHERE pr.id = $1`, [id]);
  return rows[0] ?? null;
}

async function programNameTaken(t: Tables, name: string, schoolId: number, exceptId: number | null) {
  const { rows } = await pool.query(
    `SELECT 1 FROM ${t.program}
     WHERE LOWER(TRIM(name)) = LOWER($1) AND school_id = $2 AND ($3::bigint IS NULL OR id <> $3) LIMIT 1`,
    [name, schoolId, exceptId]
  );
  return rows.length > 0;
}

async function schoolExists(t: Tables, schoolId: number) {
  const { rows } = await pool.query(`SELECT 1 FROM ${t.school} WHERE id = $1 LIMIT 1`, [schoolId]);
  return rows.length > 0;
}

/** Valida nombre + escuela; devuelve el mensaje de error o null. */
async function validateProgram(t: Tables, name: string, schoolId: number | null, exceptId: number | null) {
  if (!name) return { status: 400, error: "El nombre del programa es obligatorio" };
  if (!schoolId) return { status: 400, error: "La escuela del programa es obligatoria" };
  if (!(await schoolExists(t, schoolId))) return { status: 400, error: "La escuela seleccionada no existe" };
  if (await programNameTaken(t, name, schoolId, exceptId)) {
    return { status: 409, error: "Ya existe un programa con ese nombre en la escuela" };
  }
  return null;
}

router.get("/managed-catalog/programs", async (_req, res) => {
  try {
    const t = await tables();
    if (!t) return void res.json([]);
    const { rows } = await pool.query(`${programSelect(t)} ORDER BY pr.name, pr.id`);
    res.json(rows);
  } catch (error) {
    console.error("GET /managed-catalog/programs failed:", error);
    res.status(500).json({ error: "No se pudieron cargar los programas" });
  }
});

router.post("/managed-catalog/programs", async (req, res) => {
  const name = text(req.body?.name), code = text(req.body?.code), schoolId = parseId(req.body?.school_id);
  try {
    const t = await tables();
    if (!t) return void unavailable(res);
    const invalid = await validateProgram(t, name, schoolId, null);
    if (invalid) return void res.status(invalid.status).json({ error: invalid.error });
    const { rows } = await pool.query(
      `INSERT INTO ${t.program} (name, code, school_id, is_active) VALUES ($1, NULLIF($2, ''), $3, true) RETURNING id::int AS id`,
      [name, code, schoolId]
    );
    res.status(201).json(await programById(t, rows[0].id));
  } catch (error) {
    if (isUniqueViolation(error)) return void res.status(409).json({ error: "Ya existe un programa con ese código" });
    console.error("POST /managed-catalog/programs failed:", error);
    res.status(500).json({ error: "No se pudo crear el programa" });
  }
});

router.patch("/managed-catalog/programs/:id", async (req, res) => {
  const id = parseId(req.params.id);
  const name = text(req.body?.name), code = text(req.body?.code), schoolId = parseId(req.body?.school_id);
  if (!id) return void res.status(400).json({ error: "El id del programa es inválido" });
  try {
    const t = await tables();
    if (!t) return void unavailable(res);
    const invalid = await validateProgram(t, name, schoolId, id);
    if (invalid) return void res.status(invalid.status).json({ error: invalid.error });
    const { rowCount } = await pool.query(
      `UPDATE ${t.program} SET name = $1, code = NULLIF($2, ''), school_id = $3, updated_at = NOW() WHERE id = $4`,
      [name, code, schoolId, id]
    );
    if (!rowCount) return void res.status(404).json({ error: "Programa no encontrado" });
    res.json(await programById(t, id));
  } catch (error) {
    if (isUniqueViolation(error)) return void res.status(409).json({ error: "Ya existe un programa con ese código" });
    console.error("PATCH /managed-catalog/programs/:id failed:", error);
    res.status(500).json({ error: "No se pudo actualizar el programa" });
  }
});

router.patch("/managed-catalog/programs/:id/status", async (req, res) => {
  const id = parseId(req.params.id), isActive = req.body?.is_active;
  if (!id || typeof isActive !== "boolean") return void res.status(400).json({ error: "El estado del programa es inválido" });
  try {
    const t = await tables();
    if (!t) return void unavailable(res);
    const current = await programById(t, id);
    if (!current) return void res.status(404).json({ error: "Programa no encontrado" });
    if (!isActive && current.assigned_count > 0) {
      return void res.status(409).json({
        error: `Programa asignado a ${current.assigned_count} persona(s) activa(s); no se puede inhabilitar`,
        assigned_count: current.assigned_count,
      });
    }
    await pool.query(`UPDATE ${t.program} SET is_active = $1, updated_at = NOW() WHERE id = $2`, [isActive, id]);
    res.json(await programById(t, id));
  } catch (error) {
    console.error("PATCH /managed-catalog/programs/:id/status failed:", error);
    res.status(500).json({ error: "No se pudo actualizar el estado del programa" });
  }
});

export default router;
