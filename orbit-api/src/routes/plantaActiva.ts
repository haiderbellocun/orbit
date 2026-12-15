import { Router, type Request, type Response } from "express";
import { pool } from "../db/connection";
import {
  resolveCoreSchemaMode,
} from "../lib/coreSchema";
import {
  canEditPlantaArea,
  canEditPlantaPerson,
  canViewPlantaArea,
  getPlantaActivaGrant,
  plantaViewAreaIdsOf,
  shouldExcludeLiteAndDocenteFromPlantaView,
  type PlantaActivaGrant,
} from "../lib/plantaActivaAccess";
import {
  isDocenteRole,
  isLiteOrDocenteRole,
  shouldSkipVacancyOnInactivation,
  sqlExcludeLiteAndDocenteRoles,
} from "../lib/orbitRoles";
import { toUpperAscii } from "../lib/textNormalize";
import {
  hiddenAreaIdsFor,
  isAreaHiddenFor,
  sqlExcludeHiddenAreas,
  wantsRetiredAreas,
} from "../lib/retiredAreas";
import {
  deletePlantaOrgOverride,
  listPlantaOrgOverrides,
  loadOrgChartGraph,
  serializeTeamGraph,
  serializeOrgChartGraph,
  upsertPlantaOrgOverride,
} from "../lib/orgChartGraph";
import {
  applyPlantaOrgOverrides,
  assignmentCreatesOrgCycle,
  parentByChildFromRelations,
} from "../lib/orgChartTreeEngine";
import { validateDocument } from "../lib/dataValidators";
import {
  orbitPersonIdFromRequest,
  schoolScopeFromRequest,
} from "../middleware/orbitAuth";
import {
  editTeamPersonIds,
  isEditTeamScopedRequest,
  teamPersonIds,
  personInEditScope,
  loadTeamTree,
  teamTreeDepth,
} from "../lib/liteScope";
import { invalidateResponsibleIndex } from "../lib/orgResponsible";
import { notifyVacancyCreated } from "../services/vacancyNotifyService";
import {
  sqlPersonIsActive,
  sqlPersonIsInactive,
  sqlPersonStatusText,
} from "../sql/personActive";
import { normalizeSecondInCommandScopes } from "../lib/secondInCommand";
import { attachStoredPhoto, ensurePersonPhotoTable } from "../lib/personPhotoStore";
import { parseContractBody, resolveContractTypeId } from "../lib/personContract";

const router = Router();

function parsePositiveInt(raw: unknown): number | null {
  if (raw == null || raw === "") return null;
  const n = typeof raw === "number" ? raw : Number.parseInt(String(raw), 10);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function parseBoolFlag(raw: unknown): boolean {
  if (typeof raw === "boolean") return raw;
  const s = String(raw ?? "")
    .trim()
    .toLowerCase();
  return s === "1" || s === "true" || s === "yes";
}

/** `status=active|inactive` (default active). */
function parsePersonStatusFilter(raw: unknown): "active" | "inactive" {
  const s = String(raw ?? "")
    .trim()
    .toLowerCase();
  return s === "inactive" ? "inactive" : "active";
}

function parseManagerIdInput(
  raw: unknown
): { ok: true; value: number | null } | { ok: false } {
  if (raw == null || raw === "" || raw === "null") {
    return { ok: true, value: null };
  }
  const n = parsePositiveInt(raw);
  if (n == null) return { ok: false };
  return { ok: true, value: n };
}

/**
 * Enlace a la hoja de vida: vacío → null; debe ser http(s) y razonable.
 * Devuelve { ok:false } si el valor no es un enlace válido.
 */
function parseCvUrl(raw: unknown): { ok: true; value: string | null } | { ok: false } {
  if (raw == null) return { ok: true, value: null };
  if (typeof raw !== "string") return { ok: false };
  const v = raw.trim();
  if (v === "") return { ok: true, value: null };
  if (v.length > 2000 || !/^https?:\/\/\S+$/i.test(v)) return { ok: false };
  return { ok: true, value: v };
}

const CV_URL_ERROR = "El enlace de la hoja de vida debe ser una URL que empiece por http:// o https://";

const PLANTA_PERSON_SELECT = `
         p.id,
         p.document,
         p.type_document,
         p.second_in_command_scopes,
         p.full_name AS name,
         NULLIF(TRIM(p.email), '') AS email,
         NULLIF(TRIM(p.edu_email), '') AS edu_email,
         p.phone,
         p.address,
         NULLIF(TRIM(p.cv_url), '') AS cv_url,
         p.area_id,
         COALESCE(a.name, '') AS area,
         p.school_id,
         COALESCE(s.name, '') AS school,
         p.program_id,
         COALESCE(pr.name, '') AS program,
         r.id AS role_id,
         COALESCE(r.name, '') AS role_name,
         COALESCE(r.code, '') AS role_code,
         p.manager_id,
         mgr.full_name AS manager_name,
         COALESCE(mgr_r.name, '') AS manager_role_name,
         mgr.document AS manager_document,
         p.contract_type_id,
         NULLIF(TRIM(ct.name), '') AS contract_type,
         NULLIF(TRIM(ct.work_schedule), '') AS contract_work_schedule,
         NULLIF(TRIM(ct.modality), '') AS contract_modality,
         to_char(ct.start_date, 'YYYY-MM-DD') AS contract_start_date,
         to_char(ct.end_date, 'YYYY-MM-DD') AS contract_end_date,
         CASE
           WHEN ct.work_schedule ~* 'medio|media|1/2' THEN 'half_time'
           WHEN ct.work_schedule ~* 'completo|full' THEN 'full_time'
         END AS contract_schedule`;

/*
 * Foto de perfil: la mantiene Organigrama (Google al iniciar sesión, o subida
 * a mano) en organigrama.person_profile_state, con person_id = core.person.id.
 * Si ese esquema no existe en el ambiente, Planta sigue funcionando sin fotos.
 */
let profilePhotoTable: Promise<boolean> | null = null;

/**
 * Las fotos subidas en Organigrama quedan con ruta relativa a su backend
 * (/public/profile-photos/<id>.webp). Se completan con este origen.
 */
const ORGANIGRAMA_PUBLIC_ORIGIN = (() => {
  const raw = (process.env.ORGANIGRAMA_PUBLIC_ORIGIN ?? "").trim().replace(/\/+$/, "");
  return /^https?:\/\/[A-Za-z0-9.:-]+$/.test(raw)
    ? raw
    : "https://organigrama-backend-550902908078.us-central1.run.app";
})();

let storedPhotoTable: Promise<boolean> | null = null;

/**
 * Columnas `photo_url` (origen en Organigrama) y `photo_backup_v` (versión de
 * la copia guardada en Orbit). Pasar cada fila por `attachStoredPhoto`, que
 * prefiere la copia propia: así la foto no se pierde si el origen desaparece.
 */
async function profilePhotoSql(prefix: string): Promise<{ select: string; join: string }> {
  const selects: string[] = [];
  const joins: string[] = [];
  if (prefix === "core.") {
    profilePhotoTable ??= pool
      .query(`SELECT to_regclass('organigrama.person_profile_state') IS NOT NULL AS ok`)
      .then((r) => r.rows[0]?.ok === true)
      .catch(() => false);
    if (await profilePhotoTable) {
      selects.push(`CASE
         WHEN TRIM(pps.profile_photo_url) LIKE '/%'
           THEN '${ORGANIGRAMA_PUBLIC_ORIGIN}' || TRIM(pps.profile_photo_url)
         ELSE NULLIF(TRIM(pps.profile_photo_url), '')
       END AS photo_url`);
      joins.push("LEFT JOIN organigrama.person_profile_state pps ON pps.person_id = p.id");
    }
    storedPhotoTable ??= ensurePersonPhotoTable()
      .then(() => true)
      .catch((e) => {
        console.error("[person-photo] no se pudo preparar orbit_media.person_photo:", e);
        storedPhotoTable = null;
        return false;
      });
    if (await storedPhotoTable) {
      selects.push(`(EXTRACT(EPOCH FROM ph.updated_at)::bigint)::text AS photo_backup_v`);
      joins.push("LEFT JOIN orbit_media.person_photo ph ON ph.person_id = p.id");
    }
  }
  if (!selects.some((s) => s.endsWith("AS photo_url"))) selects.unshift("NULL::text AS photo_url");
  return { select: selects.join(",\n         "), join: joins.join("\n       ") };
}

function plantaPersonJoins(prefix: string): string {
  return `FROM ${prefix}person p
       LEFT JOIN ${prefix}role r ON r.id = p.role_id
       LEFT JOIN ${prefix}school s ON s.id = p.school_id
       LEFT JOIN ${prefix}program pr ON pr.id = p.program_id
       LEFT JOIN ${prefix}area a ON a.id = COALESCE(p.area_id, s.area_id)
       LEFT JOIN ${prefix}person mgr ON mgr.id = p.manager_id
       LEFT JOIN ${prefix}role mgr_r ON mgr_r.id = mgr.role_id
       LEFT JOIN ${prefix}contract_type ct ON ct.id = p.contract_type_id`;
}

async function loadDirectReports(
  prefix: string,
  managerId: number,
  plantaGrant: PlantaActivaGrant | null,
  /** Equipo editable (coordinador académico); `null` = sin recorte. */
  editTeam: number[] | null
): Promise<Record<string, unknown>[]> {
  const { rows } = await pool.query(
    `SELECT
       p.id,
       p.document,
       p.full_name AS name,
       NULLIF(TRIM(p.edu_email), '') AS edu_email,
       p.role_id,
       COALESCE(r.name, '') AS role_name,
       COALESCE(r.code, '') AS role_code,
       COALESCE(pr.name, '') AS program,
       ${sqlPersonStatusText("p")} AS status,
       ${effectiveAreaSql()} AS effective_area_id
     FROM ${prefix}person p
     LEFT JOIN ${prefix}role r ON r.id = p.role_id
     LEFT JOIN ${prefix}school s ON s.id = p.school_id
     LEFT JOIN ${prefix}program pr ON pr.id = p.program_id
     WHERE p.manager_id = $1
     ORDER BY p.full_name ASC NULLS LAST`,
    [managerId]
  );
  return rows.map((row: Record<string, unknown>) => {
    const { effective_area_id: ea, role_code: roleCode, ...rest } = row;
    const effectiveArea = ea != null ? Number(ea) : null;
    return {
      ...rest,
      role_code: roleCode,
      can_edit:
        (editTeam == null || editTeam.includes(Number(rest.id))) &&
        canEditPlantaPerson(plantaGrant, effectiveArea, {
          roleId: rest.role_id != null ? Number(rest.role_id) : null,
          roleName: String(rest.role_name ?? ""),
          roleCode: String(roleCode ?? ""),
        }),
    };
  });
}

async function loadAssignedPrograms(
  prefix: string,
  personId: number
): Promise<{ id: number; name: string }[]> {
  try {
    const { rows } = await pool.query<{ id: number; name: string }>(
      `SELECT pr.id, pr.name
       FROM ${prefix}person_program_assignments ppa
       CROSS JOIN LATERAL unnest(ppa.programs_id) AS pid
       INNER JOIN ${prefix}program pr ON pr.id = pid
       WHERE ppa.person_id = $1
       ORDER BY pr.name ASC`,
      [personId]
    );
    return rows.map((r) => ({ id: Number(r.id), name: String(r.name ?? "") }));
  } catch {
    return [];
  }
}

/** Grant de Planta Activa del usuario; `null` = admin sin recorte. */
function plantaGrantFromRequest(req: Request): PlantaActivaGrant | null {
  const u = req.orbitUser;
  if (!u) return null;
  // Admin allowlist: plantaEditAreaIds === null → sin grant / sin recorte.
  if (u.plantaEditAreaIds == null) return null;
  return (
    getPlantaActivaGrant(u.email) ?? {
      email: u.email,
      viewAreaIds: u.plantaViewAreaIds,
      editAreaIds: u.plantaEditAreaIds,
      plantaOnlyViewAreaIds: u.plantaOnlyViewAreaIds,
    }
  );
}

function effectiveAreaSql(aliasP = "p", aliasS = "s"): string {
  return `COALESCE(${aliasP}.area_id, ${aliasS}.area_id)`;
}

/** Bloquea asignación de rol LITE/DOCENTE para grants acotados (Sara/Cindy). */
async function rejectLiteOrDocenteRoleAssignment(
  plantaGrant: PlantaActivaGrant | null,
  prefix: string,
  roleId: number | null,
  res: Response
): Promise<boolean> {
  if (!shouldExcludeLiteAndDocenteFromPlantaView(plantaGrant) || roleId == null) {
    return true;
  }
  const roleRow = await pool.query<{ name: string; code: string }>(
    `SELECT name, code FROM ${prefix}role WHERE id = $1`,
    [roleId]
  );
  if (roleRow.rows.length === 0) return true;
  const role = roleRow.rows[0];
  if (
    isLiteOrDocenteRole({
      roleId,
      roleName: role.name,
      roleCode: role.code,
    })
  ) {
    res.status(403).json({
      error: "No puedes asignar roles LITE/LIDER o DOCENTE/DOCENTES",
    });
    return false;
  }
  return true;
}

/** GET /planta-activa — personas activas o inactivas según `status`. */
router.get("/planta-activa", async (req: Request, res: Response) => {
  try {
    const mode = await resolveCoreSchemaMode();
    if (mode == null) {
      res.json({
        data: [],
        pagination: { total: 0, page: 1, limit: 50, totalPages: 0 },
      });
      return;
    }

    const prefix = mode === "core" ? "core." : "";
    const statusFilter = parsePersonStatusFilter(req.query.status);
    const search =
      typeof req.query.search === "string" ? req.query.search.trim() : "";
    const areaId = parsePositiveInt(req.query.area_id ?? req.query.areaId);
    const schoolId = parsePositiveInt(req.query.school_id ?? req.query.schoolId);
    const programId = parsePositiveInt(
      req.query.program_id ?? req.query.programId
    );
    const roleId = parsePositiveInt(req.query.role_id ?? req.query.roleId);
    const withoutSchool = parseBoolFlag(req.query.without_school);
    const withoutProgram = parseBoolFlag(req.query.without_program);
    const withoutRole = parseBoolFlag(req.query.without_role);
    const withoutEduEmail = parseBoolFlag(req.query.without_edu_email);
    const withoutDocument = parseBoolFlag(
      req.query.without_document ?? req.query.withoutDocument
    );
    const includeOrg = parseBoolFlag(
      req.query.include_org ?? req.query.includeOrg
    );

    const pageNum = Math.max(
      1,
      Number.parseInt(String(req.query.page ?? "1"), 10) || 1
    );
    const limitNum = Math.min(
      5000,
      Math.max(1, Number.parseInt(String(req.query.limit ?? "50"), 10) || 50)
    );
    const offset = (pageNum - 1) * limitNum;

    const schoolScope = schoolScopeFromRequest(req);
    const plantaGrant = plantaGrantFromRequest(req);
    const conditions: string[] = [
      statusFilter === "inactive"
        ? sqlPersonIsInactive("p")
        : sqlPersonIsActive("p"),
      `UPPER(TRANSLATE(TRIM(COALESCE(a.name, '')), 'ÁÉÍÓÚÜÑ', 'AEIOUUN')) <> 'INVESTIGACION CUN'`,
      `UPPER(TRANSLATE(TRIM(COALESCE(s.name, '')), 'ÁÉÍÓÚÜÑ', 'AEIOUUN')) <> 'INVESTIGACION CUN'`,
    ];
    const values: unknown[] = [];
    let i = 1;

    // LITE: él mismo (raíz de su rueda) + su equipo directo.
    const liteTeam = await teamPersonIds(req);
    const editTeam = editTeamPersonIds(req);
    const litePersonId = liteTeam != null ? orbitPersonIdFromRequest(req) : null;
    if (liteTeam != null) {
      conditions.push(`p.id = ANY($${i}::bigint[])`);
      values.push(litePersonId != null ? [litePersonId, ...liteTeam] : liteTeam);
      i++;
    }

    if (schoolScope != null) {
      conditions.push(`p.school_id = $${i}`);
      values.push(schoolScope.schoolId);
      i++;
    } else if (schoolId != null) {
      conditions.push(`p.school_id = $${i}`);
      values.push(schoolId);
      i++;
    }

    // Recorte de vista por grant (si aplica).
    const grantViewAreaIds = plantaGrant ? plantaViewAreaIdsOf(plantaGrant) : null;
    if (grantViewAreaIds != null && grantViewAreaIds.length > 0) {
      if (areaId != null && !grantViewAreaIds.includes(areaId)) {
        res.json({
          data: [],
          pagination: { total: 0, page: pageNum, limit: limitNum, totalPages: 0 },
        });
        return;
      }
      conditions.push(`${effectiveAreaSql()} = ANY($${i}::int[])`);
      values.push(grantViewAreaIds);
      i++;
    }

    // Áreas retiradas: ocultas salvo vista histórica (solo devs).
    const hiddenAreaIds = hiddenAreaIdsFor(req.orbitUser?.email, {
      includeRetired: wantsRetiredAreas(
        req.query.include_retired ?? req.query.includeRetired
      ),
    });
    if (hiddenAreaIds.length > 0) {
      if (areaId != null && hiddenAreaIds.includes(areaId)) {
        res.json({
          data: [],
          pagination: { total: 0, page: pageNum, limit: limitNum, totalPages: 0 },
        });
        return;
      }
      conditions.push(sqlExcludeHiddenAreas(effectiveAreaSql(), i));
      values.push(hiddenAreaIds);
      i++;
    }

    if (areaId != null) {
      conditions.push(`${effectiveAreaSql()} = $${i}`);
      values.push(areaId);
      i++;
    }

    if (programId != null) {
      conditions.push(`p.program_id = $${i}`);
      values.push(programId);
      i++;
    }

    if (roleId != null) {
      conditions.push(`p.role_id = $${i}`);
      values.push(roleId);
      i++;
    }

    if (withoutSchool) {
      conditions.push(`p.school_id IS NULL`);
    }
    if (withoutProgram) {
      conditions.push(`p.program_id IS NULL`);
    }
    if (withoutRole) {
      conditions.push(`p.role_id IS NULL`);
    }
    if (withoutEduEmail) {
      conditions.push(
        `(p.edu_email IS NULL OR TRIM(p.edu_email) = '')`
      );
    }
    if (withoutDocument) {
      conditions.push(`(p.document IS NULL OR TRIM(p.document) = '')`);
    }

    if (search) {
      conditions.push(
        `(p.full_name ILIKE $${i}
          OR p.document ILIKE $${i}
          OR COALESCE(p.email, '') ILIKE $${i}
          OR COALESCE(p.edu_email, '') ILIKE $${i})`
      );
      values.push(`%${search}%`);
      i++;
    }

    if (shouldExcludeLiteAndDocenteFromPlantaView(plantaGrant)) {
      conditions.push(sqlExcludeLiteAndDocenteRoles("r"));
    }

    const where = `WHERE ${conditions.join(" AND ")}`;

    const photo = await profilePhotoSql(prefix);
    const result = await pool.query(
      `SELECT
         p.id,
         p.document,
         p.type_document,
         p.second_in_command_scopes,
         p.full_name AS name,
         NULLIF(TRIM(p.email), '') AS email,
         NULLIF(TRIM(p.edu_email), '') AS edu_email,
         p.phone,
         NULLIF(TRIM(p.address), '') AS address,
         NULLIF(TRIM(p.emergency_contact_name), '') AS emergency_contact_name,
         NULLIF(TRIM(p.emergency_contact_phone), '') AS emergency_contact_phone,
         NULLIF(TRIM(p.emergency_contact_relationship), '') AS emergency_contact_relationship,
         NULLIF(TRIM(p.cv_url), '') AS cv_url,
         ${photo.select},
         p.area_id,
         COALESCE(a.name, '') AS area,
         p.school_id,
         COALESCE(s.name, '') AS school,
         p.program_id,
         COALESCE(pr.name, '') AS program,
         r.id AS role_id,
         COALESCE(r.name, '') AS role_name,
         COALESCE(r.code, '') AS role_code,
         p.manager_id,
         mgr.full_name AS manager_name,
         mgr.document AS manager_document,
         COALESCE(mgr_r.name, '') AS manager_role_name,
         ${sqlPersonStatusText("p")} AS status,
         ${effectiveAreaSql()} AS effective_area_id,
         COUNT(*) OVER() AS total_count
       FROM ${prefix}person p
       LEFT JOIN ${prefix}role r ON r.id = p.role_id
       LEFT JOIN ${prefix}school s ON s.id = p.school_id
       LEFT JOIN ${prefix}program pr ON pr.id = p.program_id
       LEFT JOIN ${prefix}area a ON a.id = COALESCE(p.area_id, s.area_id)
       LEFT JOIN ${prefix}person mgr ON mgr.id = p.manager_id
       LEFT JOIN ${prefix}role mgr_r ON mgr_r.id = mgr.role_id
       ${photo.join}
       ${where}
       ORDER BY p.full_name ASC NULLS LAST
       LIMIT $${i} OFFSET $${i + 1}`,
      [...values, limitNum, offset]
    );

    const total =
      result.rows.length > 0 ? Number(result.rows[0].total_count) : 0;
    const data = result.rows.map((rawRow: Record<string, unknown>) => {
      const row = attachStoredPhoto(rawRow);
      const {
        total_count: _tc,
        effective_area_id: ea,
        ...rest
      } = row;
      const effectiveArea = ea != null ? Number(ea) : null;
      const roleId = rest.role_id != null ? Number(rest.role_id) : null;
      const roleName =
        typeof rest.role_name === "string" ? rest.role_name : null;
      const roleCode =
        typeof rest.role_code === "string" ? rest.role_code : null;
      return {
        ...rest,
        // LITE / coordinadores: solo su equipo es editable.
        can_edit:
          (editTeam == null || editTeam.includes(Number(rest.id))) &&
          canEditPlantaPerson(plantaGrant, effectiveArea, {
            roleId,
            roleName,
            roleCode,
          }),
      };
    });

    res.json({
      data,
      pagination: {
        total,
        page: pageNum,
        limit: limitNum,
        totalPages: Math.ceil(total / limitNum) || 0,
      },
      ...(includeOrg
        ? {
            org: await loadOrgChartGraph().then(async (g) => {
              if (!g) return null;
              if (liteTeam != null) {
                if (litePersonId == null) return null;
                const tree = await loadTeamTree(litePersonId, teamTreeDepth(req));
                return serializeTeamGraph(g, litePersonId, tree.edges);
              }
              return serializeOrgChartGraph(g);
            }),
          }
        : {}),
    });
  } catch (e) {
    console.error("GET /planta-activa failed:", e);
    res.status(500).json({ error: "Internal server error" });
  }
});

/** GET /planta-activa/:id */
router.get("/planta-activa/:id", async (req: Request, res: Response) => {
  try {
    const id = parsePositiveInt(req.params.id);
    if (id == null) {
      res.status(400).json({ error: "Invalid id" });
      return;
    }

    const mode = await resolveCoreSchemaMode();
    if (mode == null) {
      res.status(503).json({ error: "CORE catalog is not available" });
      return;
    }
    const prefix = mode === "core" ? "core." : "";
    const schoolScope = schoolScopeFromRequest(req);
    const plantaGrant = plantaGrantFromRequest(req);

    const photo = await profilePhotoSql(prefix);
    const { rows } = await pool.query(
      `SELECT
         ${PLANTA_PERSON_SELECT},
         ${photo.select},
         ${sqlPersonStatusText("p")} AS status,
         ${effectiveAreaSql()} AS effective_area_id
       ${plantaPersonJoins(prefix)}
       ${photo.join}
       WHERE p.id = $1`,
      [id]
    );

    if (rows.length === 0) {
      res.status(404).json({ error: "Not found" });
      return;
    }

    const row = attachStoredPhoto(rows[0] as Record<string, unknown>);
    if (
      schoolScope != null &&
      (row.school_id == null || Number(row.school_id) !== schoolScope.schoolId)
    ) {
      res.status(403).json({ error: "No tienes permiso para este recurso" });
      return;
    }

    const effectiveArea =
      row.effective_area_id != null ? Number(row.effective_area_id) : null;
    if (!canViewPlantaArea(plantaGrant, effectiveArea)) {
      res.status(403).json({ error: "No tienes permiso para este recurso" });
      return;
    }
    if (isAreaHiddenFor(req.orbitUser?.email, effectiveArea)) {
      res.status(404).json({ error: "Not found" });
      return;
    }

    // LITE: solo su ficha y la de su equipo; edita solo al equipo.
    const liteTeam = await teamPersonIds(req);
    const inLiteTeam = liteTeam?.includes(id) ?? false;
    const editTeam = editTeamPersonIds(req);
    if (
      liteTeam != null &&
      !inLiteTeam &&
      id !== orbitPersonIdFromRequest(req)
    ) {
      res.status(403).json({ error: "No tienes permiso para este recurso" });
      return;
    }

    const roleId = row.role_id != null ? Number(row.role_id) : null;
    const roleName = String(row.role_name ?? "");
    if (
      shouldExcludeLiteAndDocenteFromPlantaView(plantaGrant) &&
      isLiteOrDocenteRole({ roleId, roleName })
    ) {
      res.status(404).json({ error: "Not found" });
      return;
    }

    const { effective_area_id: _ea, role_code: roleCode, ...rest } = row;
    const [directReports, assignedPrograms] = await Promise.all([
      loadDirectReports(prefix, id, plantaGrant, editTeam),
      loadAssignedPrograms(prefix, id),
    ]);
    res.json({
      ...rest,
      role_code: roleCode,
      can_edit:
        (editTeam == null || editTeam.includes(id)) &&
        canEditPlantaPerson(plantaGrant, effectiveArea, {
          roleId,
          roleName,
          roleCode: String(roleCode ?? ""),
        }),
      // El equipo de un LITE ya está en su rueda; no se exponen otros.
      direct_reports: liteTeam != null ? [] : directReports,
      assigned_programs: assignedPrograms,
    });
  } catch (e) {
    console.error("GET /planta-activa/:id failed:", e);
    res.status(500).json({ error: "Internal server error" });
  }
});

async function loadPlantaPersonDetail(
  prefix: string,
  id: number
): Promise<Record<string, unknown> | null> {
  const photo = await profilePhotoSql(prefix);
  const detail = await pool.query(
    `SELECT
       ${PLANTA_PERSON_SELECT},
       ${photo.select},
       ${sqlPersonStatusText("p")} AS status,
       ${effectiveAreaSql()} AS effective_area_id
     ${plantaPersonJoins(prefix)}
     ${photo.join}
     WHERE p.id = $1`,
    [id]
  );
  const found = detail.rows[0] as Record<string, unknown> | undefined;
  return found ? attachStoredPhoto(found) : null;
}

/** POST /planta-activa — crear persona. */
router.post("/planta-activa", async (req: Request, res: Response) => {
  try {
    const mode = await resolveCoreSchemaMode();
    if (mode == null) {
      res.status(503).json({ error: "CORE catalog is not available" });
      return;
    }
    const prefix = mode === "core" ? "core." : "";
    if (isEditTeamScopedRequest(req)) {
      res.status(403).json({ error: "No puedes crear personal desde tu perfil" });
      return;
    }
    const schoolScope = schoolScopeFromRequest(req);
    const plantaGrant = plantaGrantFromRequest(req);
    const b = (req.body ?? {}) as Record<string, unknown>;

    const fullNameRaw =
      typeof b.full_name === "string"
        ? b.full_name
        : typeof b.fullName === "string"
          ? b.fullName
          : "";
    const fullName = fullNameRaw.trim();
    if (!fullName) {
      res.status(400).json({ error: "full_name es obligatorio" });
      return;
    }

    const document = validateDocument(b.document);
    if (document == null) {
      res.status(400).json({ error: "document es obligatorio" });
      return;
    }

    const typeDocument =
      typeof b.type_document === "string" && b.type_document.trim() !== ""
        ? b.type_document.trim()
        : typeof b.typeDocument === "string" && b.typeDocument.trim() !== ""
          ? b.typeDocument.trim()
          : null;

    const email =
      "email" in b || "personal_email" in b
        ? (() => {
            const raw = b.email ?? b.personal_email;
            return typeof raw === "string" && raw.trim() !== ""
              ? raw.trim().toLowerCase()
              : null;
          })()
        : null;

    const eduEmail =
      "edu_email" in b
        ? typeof b.edu_email === "string" && b.edu_email.trim() !== ""
          ? b.edu_email.trim().toLowerCase()
          : null
        : null;

    const phone =
      "phone" in b
        ? typeof b.phone === "string" && b.phone.trim() !== ""
          ? b.phone.trim()
          : null
        : null;

    const address =
      "address" in b
        ? typeof b.address === "string" && b.address.trim() !== ""
          ? b.address.trim()
          : null
        : null;

    const cvUrlParsed = parseCvUrl(b.cv_url);
    if (!cvUrlParsed.ok) {
      res.status(400).json({ error: CV_URL_ERROR });
      return;
    }
    const cvUrl = cvUrlParsed.value;

    // El contrato solo es obligatorio para docentes (se valida con el rol).
    const contractParsed = parseContractBody(b);
    if (!contractParsed.ok) {
      res.status(400).json({ error: contractParsed.error });
      return;
    }
    const contractInput = contractParsed.provided ? contractParsed.value : null;

    let areaId = parsePositiveInt(b.area_id ?? b.areaId);
    let schoolId = parsePositiveInt(b.school_id ?? b.schoolId);
    let programId = parsePositiveInt(b.program_id ?? b.programId);
    const roleId = parsePositiveInt(b.role_id ?? b.roleId);

    const isActive =
      "is_active" in b
        ? typeof b.is_active === "boolean"
          ? b.is_active
          : parseBoolFlag(b.is_active)
        : true;

    if (schoolScope != null) {
      schoolId = schoolScope.schoolId;
      const schoolCtx = await pool.query(
        `SELECT area_id FROM ${prefix}school WHERE id = $1`,
        [schoolId]
      );
      if (schoolCtx.rows.length === 0) {
        res.status(400).json({ error: "School not found" });
        return;
      }
      const schoolArea = schoolCtx.rows[0].area_id;
      if (schoolArea != null) areaId = Number(schoolArea);
    }

    // Grants con alcance: área obligatoria y editable.
    if (plantaGrant?.editAreaIds != null) {
      if (areaId == null) {
        if (plantaGrant.editAreaIds.length === 1) {
          areaId = plantaGrant.editAreaIds[0];
        } else {
          res.status(400).json({
            error: "area_id es obligatorio para crear personal en tu alcance",
          });
          return;
        }
      }
      if (!canEditPlantaArea(plantaGrant, areaId)) {
        res.status(403).json({
          error: "No puedes crear personal en un área fuera de tu alcance",
        });
        return;
      }
    }

    if (isAreaHiddenFor(req.orbitUser?.email, areaId)) {
      res.status(403).json({ error: "Esta área fue retirada de ORBIT" });
      return;
    }

    const dup = await pool.query(
      `SELECT id FROM ${prefix}person WHERE document = $1 LIMIT 1`,
      [document]
    );
    if (dup.rows.length > 0) {
      res.status(409).json({
        error: "Ya existe una persona con ese documento",
        id: Number(dup.rows[0].id),
      });
      return;
    }

    let newRoleIsDocente = false;
    if (roleId != null) {
      const roleOk = await pool.query(
        `SELECT id, name, code FROM ${prefix}role WHERE id = $1`,
        [roleId]
      );
      if (roleOk.rows.length === 0) {
        res.status(400).json({ error: "role_id no encontrado" });
        return;
      }
      newRoleIsDocente = isDocenteRole({
        roleName: roleOk.rows[0].name,
        roleCode: roleOk.rows[0].code,
      });
      if (
        !(await rejectLiteOrDocenteRoleAssignment(
          plantaGrant,
          prefix,
          roleId,
          res
        ))
      ) {
        return;
      }
    }

    if (schoolId != null) {
      const schoolOk = await pool.query(
        `SELECT id, area_id FROM ${prefix}school WHERE id = $1`,
        [schoolId]
      );
      if (schoolOk.rows.length === 0) {
        res.status(400).json({ error: "school_id no encontrado" });
        return;
      }
      const schoolArea =
        schoolOk.rows[0].area_id != null
          ? Number(schoolOk.rows[0].area_id)
          : null;
      if (
        areaId != null &&
        schoolArea != null &&
        areaId !== schoolArea
      ) {
        res.status(400).json({
          error: "La escuela no pertenece al área seleccionada",
        });
        return;
      }
      if (areaId == null && schoolArea != null) areaId = schoolArea;
    }

    if (programId != null) {
      const progOk = await pool.query(
        `SELECT id, school_id FROM ${prefix}program WHERE id = $1`,
        [programId]
      );
      if (progOk.rows.length === 0) {
        res.status(400).json({ error: "program_id no encontrado" });
        return;
      }
      const progSchool =
        progOk.rows[0].school_id != null
          ? Number(progOk.rows[0].school_id)
          : null;
      if (
        schoolId != null &&
        progSchool != null &&
        schoolId !== progSchool
      ) {
        res.status(400).json({
          error: "El programa no pertenece a la escuela seleccionada",
        });
        return;
      }
      if (schoolId == null && progSchool != null) schoolId = progSchool;
    }

    // Obligatorios al crear: correo institucional, área y escuela (esta solo
    // si el área tiene escuelas; hay áreas administrativas sin ninguna).
    if (!eduEmail) {
      res.status(400).json({ error: "El correo institucional es obligatorio" });
      return;
    }
    if (areaId == null) {
      res.status(400).json({ error: "El área es obligatoria" });
      return;
    }
    if (schoolId == null) {
      const areaSchools = await pool.query(
        `SELECT 1 FROM ${prefix}school WHERE area_id = $1 LIMIT 1`,
        [areaId]
      );
      if (areaSchools.rows.length > 0) {
        res.status(400).json({ error: "La escuela es obligatoria para esta área" });
        return;
      }
    }

    if (newRoleIsDocente && contractInput == null) {
      res.status(400).json({
        error:
          "El tipo de contrato es obligatorio para docentes: tiempo completo o medio tiempo",
      });
      return;
    }
    const contractTypeId =
      contractInput != null
        ? await resolveContractTypeId(
            pool,
            prefix,
            contractInput,
            newRoleIsDocente
          )
        : null;

    const inserted = await pool.query(
      `INSERT INTO ${prefix}person (
         full_name, document, type_document,
         email, edu_email, phone, address,
         area_id, school_id, program_id, role_id,
         is_active, cv_url, contract_type_id, created_at, updated_at
       ) VALUES (
         $1, $2, $3,
         $4, $5, $6, $7,
         $8, $9, $10, $11,
         $12, $13, $14, NOW(), NOW()
       )
       RETURNING id`,
      [
        fullName,
        document,
        typeDocument,
        email,
        eduEmail,
        phone,
        address,
        areaId,
        schoolId,
        programId,
        roleId,
        isActive,
        cvUrl,
        contractTypeId,
      ]
    );

    const newId = Number((inserted.rows[0] as { id: unknown }).id);
    const personRow = await loadPlantaPersonDetail(prefix, newId);
    if (personRow == null) {
      res.status(201).json({ id: newId });
      return;
    }

    const effectiveArea =
      personRow.effective_area_id != null
        ? Number(personRow.effective_area_id)
        : null;
    const { effective_area_id: _ea, role_code: roleCode, ...rest } = personRow;
    res.status(201).json({
      ...rest,
      can_edit: canEditPlantaPerson(plantaGrant, effectiveArea, {
        roleId: rest.role_id != null ? Number(rest.role_id) : null,
        roleName: String(rest.role_name ?? ""),
        roleCode: String(roleCode ?? ""),
      }),
    });
  } catch (e: unknown) {
    const err = e as { code?: string };
    if (err?.code === "23505") {
      res.status(409).json({
        error: "Ya existe una persona con ese documento o correo",
      });
      return;
    }
    console.error("POST /planta-activa failed:", e);
    res.status(500).json({ error: "Internal server error" });
  }
});

/**
 * PATCH /planta-activa/:id/org-parent — asigna/quita responsable en Planta Activa.
 * No escribe Organigrama. Overlay en `planta_org_override`.
 */
router.patch(
  "/planta-activa/:id/org-parent",
  async (req: Request, res: Response) => {
    try {
      const childId = parsePositiveInt(req.params.id);
      if (childId == null) {
        res.status(400).json({ error: "Invalid id" });
        return;
      }
      if (isEditTeamScopedRequest(req)) {
        res.status(403).json({
          error: "No puedes cambiar la jerarquía desde tu perfil",
        });
        return;
      }
      const graph = await loadOrgChartGraph();
      if (graph == null) {
        res.status(503).json({ error: "Organigrama no está disponible" });
        return;
      }

      const mode = await resolveCoreSchemaMode();
      if (mode == null) {
        res.status(503).json({ error: "CORE catalog is not available" });
        return;
      }
      const prefix = mode === "core" ? "core." : "";
      const plantaGrant = plantaGrantFromRequest(req);
      const schoolScope = schoolScopeFromRequest(req);

      const existing = await pool.query(
        `SELECT
           p.id,
           p.school_id,
           p.role_id,
           ${effectiveAreaSql()} AS effective_area_id,
           COALESCE(r.name, '') AS role_name,
           COALESCE(r.code, '') AS role_code
         FROM ${prefix}person p
         LEFT JOIN ${prefix}school s ON s.id = p.school_id
         LEFT JOIN ${prefix}role r ON r.id = p.role_id
         WHERE p.id = $1`,
        [childId]
      );
      if (existing.rows.length === 0) {
        res.status(404).json({ error: "Not found" });
        return;
      }
      const current = existing.rows[0] as {
        school_id: number | null;
        role_id: number | null;
        effective_area_id: number | null;
        role_name: string;
        role_code: string;
      };
      if (
        schoolScope != null &&
        (current.school_id == null ||
          Number(current.school_id) !== schoolScope.schoolId)
      ) {
        res.status(403).json({ error: "No tienes permiso para este recurso" });
        return;
      }
      const currentArea =
        current.effective_area_id != null
          ? Number(current.effective_area_id)
          : null;
      if (isAreaHiddenFor(req.orbitUser?.email, currentArea)) {
        res.status(404).json({ error: "Not found" });
        return;
      }
      if (
        !canEditPlantaPerson(plantaGrant, currentArea, {
          roleId: current.role_id,
          roleName: current.role_name,
          roleCode: current.role_code,
        })
      ) {
        res.status(403).json({
          error: "No tienes permiso para editar la jerarquía de esta persona",
        });
        return;
      }

      const b = (req.body ?? {}) as Record<string, unknown>;
      const followOrganigrama = parseBoolFlag(
        b.follow_organigrama ?? b.followOrganigrama
      );

      if (followOrganigrama) {
        await deletePlantaOrgOverride(childId);
        invalidateResponsibleIndex();
        res.json({
          ok: true,
          child_person_id: childId,
          parent_person_id: null,
          follow_organigrama: true,
        });
        return;
      }

      const parsed = parseManagerIdInput(b.parent_person_id ?? b.parentPersonId);
      if (!parsed.ok) {
        res.status(400).json({ error: "parent_person_id inválido" });
        return;
      }
      const parentId = parsed.value;
      if (parentId === childId) {
        res.status(400).json({
          error: "Una persona no puede ser responsable de sí misma",
        });
        return;
      }

      if (parentId != null) {
        const parentOk = await pool.query(
          `SELECT id FROM ${prefix}person WHERE id = $1`,
          [parentId]
        );
        if (parentOk.rows.length === 0) {
          res.status(400).json({ error: "El responsable indicado no existe" });
          return;
        }
        const nextOverrides = [
          ...graph.plantaOverrides.filter((o) => o.person_id !== childId),
          { person_id: childId, parent_person_id: parentId },
        ];
        const effective = applyPlantaOrgOverrides(
          graph.relations,
          graph.positionChildren,
          nextOverrides
        );
        const parentByChild = parentByChildFromRelations(effective.relations);
        if (assignmentCreatesOrgCycle(childId, parentId, parentByChild)) {
          res.status(400).json({
            error: "La asignación crearía una relación jerárquica circular",
          });
          return;
        }
      }

      await upsertPlantaOrgOverride(childId, parentId);
      invalidateResponsibleIndex();
      const overrides = await listPlantaOrgOverrides();
      res.json({
        ok: true,
        child_person_id: childId,
        parent_person_id: parentId,
        follow_organigrama: false,
        planta_overrides: overrides.filter((o) => o.person_id === childId),
      });
    } catch (e) {
      console.error("PATCH /planta-activa/:id/org-parent failed:", e);
      res.status(500).json({ error: "Internal server error" });
    }
  }
);

/** PATCH /planta-activa/:id — datos generales. */
router.patch("/planta-activa/:id", async (req: Request, res: Response) => {
  try {
    const id = parsePositiveInt(req.params.id);
    if (id == null) {
      res.status(400).json({ error: "Invalid id" });
      return;
    }

    const mode = await resolveCoreSchemaMode();
    if (mode == null) {
      res.status(503).json({ error: "CORE catalog is not available" });
      return;
    }
    const prefix = mode === "core" ? "core." : "";
    const schoolScope = schoolScopeFromRequest(req);
    const plantaGrant = plantaGrantFromRequest(req);

    const existing = await pool.query(
      `SELECT
         p.id,
         p.area_id,
         p.school_id,
         p.program_id,
         p.role_id,
         p.document,
         p.full_name,
         COALESCE(p.is_active, true) AS is_active,
         ${effectiveAreaSql()} AS effective_area_id,
         COALESCE(r.name, '') AS role_name,
         COALESCE(r.code, '') AS role_code
       FROM ${prefix}person p
       LEFT JOIN ${prefix}school s ON s.id = p.school_id
       LEFT JOIN ${prefix}role r ON r.id = p.role_id
       WHERE p.id = $1`,
      [id]
    );
    if (existing.rows.length === 0) {
      res.status(404).json({ error: "Not found" });
      return;
    }

    const current = existing.rows[0] as {
      area_id: number | null;
      school_id: number | null;
      program_id: number | null;
      role_id: number | null;
      document: string | null;
      full_name: string | null;
      is_active: boolean;
      effective_area_id: number | null;
      role_name: string;
      role_code: string;
    };
    if (
      schoolScope != null &&
      (current.school_id == null ||
        Number(current.school_id) !== schoolScope.schoolId)
    ) {
      res.status(403).json({ error: "No tienes permiso para este recurso" });
      return;
    }

    const currentArea =
      current.effective_area_id != null
        ? Number(current.effective_area_id)
        : null;
    if (isAreaHiddenFor(req.orbitUser?.email, currentArea)) {
      res.status(404).json({ error: "Not found" });
      return;
    }
    if (
      !canEditPlantaPerson(plantaGrant, currentArea, {
        roleId: current.role_id,
        roleName: current.role_name,
        roleCode: current.role_code,
      })
    ) {
      res.status(403).json({
        error: "No tienes permiso para editar personal de esta área",
      });
      return;
    }

    const b = (req.body ?? {}) as Record<string, unknown>;

    // LITE: solo su equipo directo, sin moverlo de área, escuela ni rol
    // (lo sacaría de su alcance). El formulario reenvía los valores actuales.
    if (isEditTeamScopedRequest(req)) {
      if (!(await personInEditScope(req, id))) {
        res.status(403).json({ error: "Esta persona no está a tu cargo" });
        return;
      }
      const sameAs = (keys: readonly string[], currentValue: number | null) => {
        const key = keys.find((k) => k in b);
        if (key == null) return true;
        const next = parsePositiveInt(b[key]);
        const cur = currentValue != null ? Number(currentValue) : null;
        return next === cur;
      };
      if (
        !sameAs(["area_id", "areaId"], current.area_id) ||
        !sameAs(["school_id", "schoolId"], current.school_id) ||
        !sameAs(["role_id", "roleId"], current.role_id)
      ) {
        res.status(403).json({
          error: "No puedes cambiar el área, la escuela ni el rol de tu equipo",
        });
        return;
      }
    }

    const sets: string[] = [];
    const values: unknown[] = [];
    let i = 1;

    if ("second_in_command_scopes" in b) {
      try {
        const scopes = normalizeSecondInCommandScopes(b.second_in_command_scopes);
        sets.push(`second_in_command_scopes = $${i}::text[]`);
        values.push(scopes);
        i++;
      } catch (error) {
        res.status(400).json({ error: (error as Error).message });
        return;
      }
    }

    const fullName =
      typeof b.full_name === "string"
        ? b.full_name.trim()
        : typeof b.fullName === "string"
          ? b.fullName.trim()
          : null;
    if (fullName != null) {
      if (!fullName) {
        res.status(400).json({ error: "full_name no puede estar vacío" });
        return;
      }
      sets.push(`full_name = $${i}`);
      values.push(fullName);
      i++;
    }

    if ("email" in b || "personal_email" in b) {
      const raw = b.email ?? b.personal_email;
      const email =
        typeof raw === "string" && raw.trim() !== ""
          ? raw.trim().toLowerCase()
          : null;
      sets.push(`email = $${i}`);
      values.push(email);
      i++;
    }

    if ("edu_email" in b) {
      const raw = b.edu_email;
      const edu =
        typeof raw === "string" && raw.trim() !== ""
          ? raw.trim().toLowerCase()
          : null;
      sets.push(`edu_email = $${i}`);
      values.push(edu);
      i++;
    }

    if ("phone" in b) {
      const phone =
        typeof b.phone === "string" && b.phone.trim() !== ""
          ? b.phone.trim()
          : null;
      sets.push(`phone = $${i}`);
      values.push(phone);
      i++;
    }

    if ("address" in b) {
      const address =
        typeof b.address === "string" && b.address.trim() !== ""
          ? b.address.trim()
          : null;
      sets.push(`address = $${i}`);
      values.push(address);
      i++;
    }

    if ("cv_url" in b) {
      const cv = parseCvUrl(b.cv_url);
      if (!cv.ok) {
        res.status(400).json({ error: CV_URL_ERROR });
        return;
      }
      sets.push(`cv_url = $${i}`);
      values.push(cv.value);
      i++;
    }

    const docIncoming =
      typeof b.document === "string" ? b.document.trim() : null;
    if (docIncoming != null && docIncoming !== "") {
      const currentDoc = String(current.document ?? "").trim();
      if (currentDoc === "") {
        sets.push(`document = $${i}`);
        values.push(docIncoming);
        i++;
      }
    }

    for (const [key, col] of [
      ["area_id", "area_id"],
      ["areaId", "area_id"],
      ["school_id", "school_id"],
      ["schoolId", "school_id"],
      ["program_id", "program_id"],
      ["programId", "program_id"],
      ["role_id", "role_id"],
      ["roleId", "role_id"],
    ] as const) {
      if (!(key in b)) continue;
      if (sets.some((s) => s.startsWith(`${col} =`))) continue;
      const n = parsePositiveInt(b[key]);
      if (col === "area_id" && isAreaHiddenFor(req.orbitUser?.email, n)) {
        res.status(403).json({ error: "Esta área fue retirada de ORBIT" });
        return;
      }
      if (col === "area_id" && plantaGrant != null) {
        // No permitir mover a un área fuera del alcance de edición.
        if (!canEditPlantaArea(plantaGrant, n)) {
          res.status(403).json({
            error: "No puedes asignar personal a un área fuera de tu alcance",
          });
          return;
        }
      }
      if (col === "role_id" && n != null) {
        if (
          !(await rejectLiteOrDocenteRoleAssignment(
            plantaGrant,
            prefix,
            n,
            res
          ))
        ) {
          return;
        }
      }
      sets.push(`${col} = $${i}`);
      values.push(n);
      i++;
    }

    let nextIsActive: boolean | null = null;
    if ("is_active" in b) {
      nextIsActive =
        typeof b.is_active === "boolean"
          ? b.is_active
          : parseBoolFlag(b.is_active);
      sets.push(`is_active = $${i}`);
      values.push(nextIsActive);
      i++;
    }

    // Contrato: null lo quita (Sin contrato); un objeto apunta a la plantilla
    // exacta (se crea si no existe). Nunca se edita una plantilla compartida.
    const contractParsed = parseContractBody(b);
    if (!contractParsed.ok) {
      res.status(400).json({ error: contractParsed.error });
      return;
    }
    if (contractParsed.provided) {
      let contractTypeId: number | null = null;
      if (contractParsed.value != null) {
        const roleKey = ["role_id", "roleId"].find((k) => k in b);
        const effectiveRoleId =
          roleKey != null ? parsePositiveInt(b[roleKey]) : current.role_id;
        let roleIsDocente = false;
        if (effectiveRoleId != null) {
          const roleRow = await pool.query(
            `SELECT name, code FROM ${prefix}role WHERE id = $1`,
            [effectiveRoleId]
          );
          roleIsDocente = isDocenteRole({
            roleName: roleRow.rows[0]?.name,
            roleCode: roleRow.rows[0]?.code,
          });
        }
        contractTypeId = await resolveContractTypeId(
          pool,
          prefix,
          contractParsed.value,
          roleIsDocente
        );
      }
      sets.push(`contract_type_id = $${i}`);
      values.push(contractTypeId);
      i++;
    }

    if (sets.length === 0) {
      res.status(400).json({ error: "No hay campos para actualizar" });
      return;
    }

    sets.push(`updated_at = NOW()`);
    values.push(id);

    await pool.query(
      `UPDATE ${prefix}person SET ${sets.join(", ")} WHERE id = $${i}`,
      values
    );

    const photo = await profilePhotoSql(prefix);
    const detail = await pool.query(
      `SELECT
         ${PLANTA_PERSON_SELECT},
         ${photo.select},
         ${sqlPersonStatusText("p")} AS status,
         ${effectiveAreaSql()} AS effective_area_id
       ${plantaPersonJoins(prefix)}
       ${photo.join}
       WHERE p.id = $1`,
      [id]
    );

    const personRow = attachStoredPhoto(detail.rows[0] as Record<string, unknown>);
    let createdVacancyId: string | null = null;

    const wasActive = Boolean(current.is_active);
    const becameInactive = nextIsActive === false && wasActive;
    const createVacancyRequested =
      "create_vacancy" in b
        ? typeof b.create_vacancy === "boolean"
          ? b.create_vacancy
          : parseBoolFlag(b.create_vacancy)
        : true;
    if (becameInactive && createVacancyRequested) {
      createdVacancyId = await createVacancyFromInactivatedPerson({
        personId: id,
        actorPersonId: orbitPersonIdFromRequest(req),
        areaId:
          personRow.effective_area_id != null
            ? Number(personRow.effective_area_id)
            : null,
        schoolId:
          personRow.school_id != null ? Number(personRow.school_id) : null,
        programId:
          personRow.program_id != null ? Number(personRow.program_id) : null,
        roleId: personRow.role_id != null ? Number(personRow.role_id) : null,
        roleName: String(personRow.role_name ?? ""),
        roleCode: String(personRow.role_code ?? ""),
        personName: String(personRow.name ?? current.full_name ?? ""),
        areaName: String(personRow.area ?? ""),
        schoolName: String(personRow.school ?? ""),
        programName: String(personRow.program ?? ""),
      });
    }

    const { effective_area_id: _ea, role_code: roleCode, ...rest } = personRow;
    res.json({
      ...rest,
      role_code: roleCode,
      created_vacancy_id: createdVacancyId,
    });
  } catch (e: unknown) {
    const err = e as { code?: string };
    if (err?.code === "23514") {
      res.status(400).json({
        error: "Una persona no puede ser responsable de sí misma",
      });
      return;
    }
    console.error("PATCH /planta-activa/:id failed:", e);
    res.status(500).json({ error: "Internal server error" });
  }
});

/**
 * Crea vacante abierta al inactivar personal (excepto DOCENTE / LIDER / LITE).
 * Best-effort: no revierte la inactivación si falla.
 */
async function createVacancyFromInactivatedPerson(input: {
  personId: number;
  actorPersonId: number | null;
  areaId: number | null;
  schoolId: number | null;
  programId: number | null;
  roleId: number | null;
  roleName: string;
  roleCode: string;
  personName: string;
  areaName: string;
  schoolName: string;
  programName: string;
}): Promise<string | null> {
  if (
    shouldSkipVacancyOnInactivation({
      roleId: input.roleId,
      roleName: input.roleName,
      roleCode: input.roleCode,
    })
  ) {
    return null;
  }

  if (input.areaId == null || !Number.isFinite(input.areaId)) {
    console.warn(
      `planta-activa: inactivación persona ${input.personId} sin área; vacante omitida`
    );
    return null;
  }

  const positionName = toUpperAscii(
    input.roleName.trim() || input.roleCode.trim() || ""
  );
  if (!positionName) {
    console.warn(
      `planta-activa: inactivación persona ${input.personId} sin rol; vacante omitida`
    );
    return null;
  }

  const note = toUpperAscii(
    `Vacante generada automáticamente por inactivación de ${input.personName || `persona #${input.personId}`}`
  );

  try {
    const { rows } = await pool.query(
      `INSERT INTO vacancies.vacancy (
        area_id, school_id, program_id,
        position_name, curricular_line, quantity,
        operation_status
      ) VALUES (
        $1, $2, $3,
        $4, NULL, 1,
        'open'
      ) RETURNING id`,
      [input.areaId, input.schoolId, input.programId, positionName]
    );
    if (rows.length === 0) return null;
    const vacancyId = String((rows[0] as { id: unknown }).id);

    await pool.query(
      `INSERT INTO vacancies.vacancy_operation_note
        (vacancy_id, body, created_by_person_id)
       VALUES ($1, $2, $3)`,
      [vacancyId, note, input.actorPersonId]
    );

    void notifyVacancyCreated({
      vacancyId,
      positionName,
      quantity: 1,
      areaName: input.areaName || "—",
      schoolName: input.schoolName || null,
      programName: input.programName || null,
      createdAt: new Date().toISOString(),
    }).catch((err) => {
      console.error(
        "planta-activa: notify vacante por inactivación falló:",
        err
      );
    });

    return vacancyId;
  } catch (e) {
    console.error(
      `planta-activa: no se pudo crear vacante al inactivar persona ${input.personId}:`,
      e
    );
    return null;
  }
}

export default router;
