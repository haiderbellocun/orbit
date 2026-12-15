import type { Request, Response, NextFunction } from "express";
import jwt from "jsonwebtoken";
import {
  ensureVacancyAdminCapabilities,
  ensureInformationManagementCapabilities,
  hasCapability,
  isEmailAuthorizedForOrbit,
  isEmailOnOrbitAllowlist,
  isEmailVacancyAdmin,
  isInformationManagementUser,
  LITE_CAPABILITIES,
  ORBIT_CAPABILITY,
  resolvePlantaActivaGrantAccess,
  SUPER_ADMIN_CAPABILITIES,
  VACANCIES_ADMIN_CAPABILITIES,
  type OrbitAccess,
  type OrbitCapability,
} from "../lib/orbitCapabilities";
import {
  academicCoordinatorPlantaGrant,
  getPlantaActivaGrant,
} from "../lib/plantaActivaAccess";
import { isAcademicCoordinatorRoleId } from "../lib/liteScope";
export {
  schoolScopeFromRequest,
  vacancyAllowedForSchoolScope,
  personAllowedForSchoolScope,
} from "../lib/schoolScope";

export type OrbitJwtUser = {
  userId: number;
  personId: number;
  email: string;
  name: string;
  picture?: string;
  sub: string;
  role: string | null;
  roleId: number | null;
  orbitAccess: OrbitAccess;
  capabilities: OrbitCapability[];
  schoolId: number | null;
  areaId: number | null;
  programIds: number[];
  /** `null` = sin recorte de vista (admin o ver todas). */
  plantaViewAreaIds: number[] | null;
  /** `null` = puede editar cualquier área (admin). */
  plantaEditAreaIds: number[] | null;
  /** Áreas que además consulta solo en Planta Activa. */
  plantaOnlyViewAreaIds?: readonly number[];
  /**
   * Coordinador académico: ve toda el área (grant nivel Leidy) pero solo
   * edita su equipo (`teamPersonIds`).
   */
  editTeamOnly?: boolean;
  /** LITE / coordinador: personas de su equipo (lo llena orbitTeamScopeMiddleware). */
  teamPersonIds?: number[];
};

declare global {
  namespace Express {
    // eslint-disable-next-line @typescript-eslint/consistent-type-definitions
    interface Request {
      orbitUser?: OrbitJwtUser;
    }
  }
}

function asNum(v: unknown, fallback = 0): number {
  const n = typeof v === "number" ? v : Number.parseInt(String(v), 10);
  return Number.isFinite(n) ? n : fallback;
}

function extractBearerToken(req: Request): string | null {
  const auth = req.headers.authorization;
  const prefix = "Bearer ";
  if (auth?.startsWith(prefix)) {
    const t = auth.slice(prefix.length).trim();
    if (t) return t;
  }
  const rawCookie = req.headers.cookie;
  if (rawCookie) {
    for (const part of rawCookie.split(";")) {
      const [name, ...valueParts] = part.trim().split("=");
      if (name !== "orbit_session") continue;
      const value = valueParts.join("=").trim();
      if (value) return decodeURIComponent(value);
    }
  }
  /** EventSource no puede enviar cabeceras; el cliente envía el JWT en query. */
  if (req.method === "GET") {
    const q = req.query.access_token;
    if (typeof q === "string" && q.trim() !== "") return q.trim();
  }
  return null;
}

export function orbitAuthMiddleware(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  if (req.method === "OPTIONS") {
    next();
    return;
  }
  const token = extractBearerToken(req);
  if (!token) {
    res.status(401).json({ error: "Se requiere autenticación" });
    return;
  }
  const secret = (process.env.JWT_SECRET ?? "").trim();
  if (!secret) {
    res.status(500).json({ error: "JWT no configurado" });
    return;
  }
  try {
    const decoded = jwt.verify(token, secret) as jwt.JwtPayload & {
      userId?: unknown;
      personId?: unknown;
      email?: unknown;
      name?: unknown;
      picture?: unknown;
      sub?: unknown;
      role?: unknown;
      roleId?: unknown;
      orbitAccess?: unknown;
      capabilities?: unknown;
      schoolId?: unknown;
      programIds?: unknown;
    };

    if (
      decoded.orbitAccess !== "lite" &&
      decoded.orbitAccess !== "full" &&
      decoded.orbitAccess !== "school" &&
      decoded.orbitAccess !== "coordinator"
    ) {
      res.status(401).json({ error: "Token inválido o expirado" });
      return;
    }

    const email = String(decoded.email ?? "").trim().toLowerCase();
    // LITE / coordinador académico: el login verificó el rol; el token firmado es la autorización.
    const isLiteToken = decoded.orbitAccess === "lite";
    const roleIdRaw = decoded.roleId;
    const roleId =
      roleIdRaw != null && roleIdRaw !== ""
        ? asNum(roleIdRaw, NaN)
        : null;
    // Coordinador académico: rol firmado en el token → perfil nivel Leidy.
    const isAcademicCoordinator = isAcademicCoordinatorRoleId(roleId);
    if (
      !isEmailAuthorizedForOrbit(email) &&
      !isLiteToken &&
      !isAcademicCoordinator
    ) {
      res.status(401).json({
        error:
          "ORBIT está en reestructuración. Tu cuenta aún no tiene acceso autorizado.",
      });
      return;
    }

    let orbitAccess: OrbitAccess = "full";
    let capabilities: OrbitCapability[];
    let plantaViewAreaIds: number[] | null = null;
    let plantaEditAreaIds: number[] | null = null;
    let plantaOnlyViewAreaIds: readonly number[] | undefined;
    let editTeamOnly = false;

    if (isEmailOnOrbitAllowlist(email)) {
      // Allowlist admin = acceso total (ignora capabilities antiguas del JWT).
      capabilities = [...SUPER_ADMIN_CAPABILITIES];
    } else {
      const emailGrant = getPlantaActivaGrant(email);
      const grant =
        emailGrant ??
        (isAcademicCoordinator ? academicCoordinatorPlantaGrant(email) : null);
      editTeamOnly = emailGrant == null && isAcademicCoordinator;
      if (grant) {
        capabilities = resolvePlantaActivaGrantAccess(grant).capabilities;
        plantaViewAreaIds = grant.viewAreaIds;
        plantaOnlyViewAreaIds = grant.plantaOnlyViewAreaIds;
        plantaEditAreaIds = grant.editAreaIds == null ? null : [...grant.editAreaIds];
      } else if (isEmailVacancyAdmin(email)) {
        capabilities = [...VACANCIES_ADMIN_CAPABILITIES];
      } else if (isInformationManagementUser(email)) {
        capabilities = [];
      } else if (isLiteToken) {
        orbitAccess = "lite";
        capabilities = [...LITE_CAPABILITIES];
      } else {
        res.status(401).json({
          error:
            "ORBIT está en reestructuración. Tu cuenta aún no tiene acceso autorizado.",
        });
        return;
      }
    }

    capabilities = ensureVacancyAdminCapabilities(capabilities, email);
    capabilities = ensureInformationManagementCapabilities(capabilities, email);

    req.orbitUser = {
      userId: asNum(decoded.userId, 0),
      personId: asNum(decoded.personId, 0),
      email,
      name: String(decoded.name ?? ""),
      picture:
        decoded.picture != null ? String(decoded.picture) : undefined,
      sub: String(decoded.sub ?? ""),
      role: decoded.role != null ? String(decoded.role) : null,
      roleId: Number.isFinite(roleId) ? roleId : null,
      orbitAccess,
      capabilities,
      // Acceso total / planta grant: sin recorte por escuela ni programa.
      schoolId: null,
      areaId: (() => {
        const aid =
          typeof decoded.areaId === "number"
            ? decoded.areaId
            : Number.parseInt(String(decoded.areaId ?? ""), 10);
        return Number.isFinite(aid) && aid > 0 ? aid : null;
      })(),
      programIds: [],
      plantaViewAreaIds,
      plantaEditAreaIds,
      ...(plantaOnlyViewAreaIds ? { plantaOnlyViewAreaIds } : {}),
      ...(editTeamOnly ? { editTeamOnly: true } : {}),
    };
    next();
  } catch {
    res.status(401).json({ error: "Token inválido o expirado" });
  }
}

/** `person_id` del usuario autenticado, o null si no aplica. */
export function orbitPersonIdFromRequest(req: Request): number | null {
  const u = req.orbitUser;
  if (u == null || !Number.isFinite(u.personId) || u.personId <= 0) {
    return null;
  }
  return u.personId;
}

/** Alcance docentes para usuario LITE (misma escuela + intersección de programas). */
export function liteTeacherScopeFromRequest(
  req: Request
): { schoolId: number; programIds: number[] } | null {
  const u = req.orbitUser;
  if (!u || u.orbitAccess !== "lite") return null;
  if (u.schoolId == null || !Number.isFinite(u.schoolId) || u.programIds.length === 0) {
    return null;
  }
  return { schoolId: u.schoolId, programIds: u.programIds };
}

/**
 * Valida capability según el path de la petición (evita que middleware apilados en `/api`
 * exijan HOME en rutas de vacantes, catálogo, etc.).
 */
export function orbitCapabilityByPathMiddleware(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  if (req.method === "OPTIONS") {
    next();
    return;
  }

  const u = req.orbitUser;
  if (!u) {
    res.status(401).json({ error: "Se requiere autenticación" });
    return;
  }

  const path = req.path;

  if (path.startsWith("/catalog")) {
    next();
    return;
  }

  // Los catálogos de Gestión (roles, áreas, programas) se pueden leer,
  // pero un LITE no los modifica.
  if (
    (path.startsWith("/roles") || path.startsWith("/managed-catalog")) &&
    req.method !== "GET" &&
    u.orbitAccess === "lite"
  ) {
    res.status(403).json({ error: "No tienes permiso para este recurso" });
    return;
  }

  // Selector de personas en Novedades (GET /personal).
  if (path.startsWith("/personal")) {
    if (
      !hasCapability(u.capabilities, ORBIT_CAPABILITY.NEWS) &&
      !hasCapability(u.capabilities, ORBIT_CAPABILITY.HOME)
    ) {
      res.status(403).json({ error: "No tienes permiso para este recurso" });
      return;
    }
    next();
    return;
  }

  let required: OrbitCapability | null = null;
  if (path.startsWith("/dashboard")) required = ORBIT_CAPABILITY.HOME;
  else if (path.startsWith("/planta-activa"))
    required = ORBIT_CAPABILITY.PLANTA_ACTIVA;
  else if (path.startsWith("/vacancies")) required = ORBIT_CAPABILITY.VACANCIES;
  else if (path.startsWith("/reinstatements")) required = ORBIT_CAPABILITY.VACANCIES;
  else if (path.startsWith("/academic-load")) required = ORBIT_CAPABILITY.ACADEMIC_LOAD;
  else if (path.startsWith("/substantive-hours"))
    required = ORBIT_CAPABILITY.SUBSTANTIVE_HOURS;
  else if (path.startsWith("/workforce-events")) required = ORBIT_CAPABILITY.NEWS;
  else if (path.startsWith("/information-management"))
    required = ORBIT_CAPABILITY.INFORMATION_MANAGEMENT;

  if (required == null) {
    next();
    return;
  }

  if (!hasCapability(u.capabilities, required)) {
    res.status(403).json({ error: "No tienes permiso para este recurso" });
    return;
  }

  next();
}

export function requireCapability(capability: OrbitCapability) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (req.method === "OPTIONS") {
      next();
      return;
    }
    const u = req.orbitUser;
    if (!u) {
      res.status(401).json({ error: "Se requiere autenticación" });
      return;
    }
    if (!hasCapability(u.capabilities, capability)) {
      res.status(403).json({ error: "No tienes permiso para este recurso" });
      return;
    }
    next();
  };
}

/** Usuario con acceso completo (todas las capabilities operativas). */
export function requireFullOrbitAccess(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  if (req.method === "OPTIONS") {
    next();
    return;
  }
  const u = req.orbitUser;
  if (!u) {
    res.status(401).json({ error: "Se requiere autenticación" });
    return;
  }
  if (u.orbitAccess === "lite" || u.orbitAccess === "coordinator") {
    res.status(403).json({ error: "No tienes permiso para este recurso" });
    return;
  }
  next();
}
