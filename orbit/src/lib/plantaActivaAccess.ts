/**
 * Acceso acotado a Planta Activa (espejo del API).
 * Fuente de verdad en login: `orbit_user.plantaActivaAccess`.
 * Este mapa cubre UI antes de re-login / fallback.
 */

export type PlantaActivaAccess = {
  /** `null` = ver todas las áreas. */
  viewAreaIds: number[] | null;
  /** `null` = editar cualquier área (admin). Array = solo esas áreas. */
  editAreaIds: number[] | null;
  excludeLiteAndDocenteRoles?: boolean;
  /** Áreas de solo consulta en Planta Activa (no aplican a Novedades). */
  plantaOnlyViewAreaIds?: number[];
};

const SARA_LEVEL_ACCESS: PlantaActivaAccess = {
  viewAreaIds: null,
  editAreaIds: null,
};

const CINDY_LEVEL_ACCESS: PlantaActivaAccess = {
  viewAreaIds: null,
  editAreaIds: [2, 3, 4, 5, 6, 7, 8],
};

const GRANTS: Readonly<Record<string, PlantaActivaAccess>> = {
  "sara_murillofo@cun.edu.co": SARA_LEVEL_ACCESS,
  "lorena_gomez@cun.edu.co": SARA_LEVEL_ACCESS,
  "maria_ballen@cun.edu.co": SARA_LEVEL_ACCESS,
  "cindy_russi@cun.edu.co": CINDY_LEVEL_ACCESS,
  "leidy_bernal@cun.edu.co": {
    viewAreaIds: [1],
    editAreaIds: [1],
  },
  "tania_rocha@cun.edu.co": {
    viewAreaIds: [9],
    editAreaIds: [9],
    plantaOnlyViewAreaIds: [1, 9],
  },
};

function normEmail(email: string | null | undefined): string {
  return (email ?? "").trim().toLowerCase();
}

function normalizeRoleLabel(s: string | null | undefined): string {
  return (s ?? "")
    .trim()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .replace(/\s+/g, " ");
}

export function isDocenteRoleName(roleName: string | undefined): boolean {
  const normalized = normalizeRoleLabel(roleName);
  return (
    normalized === "DOCENTE" ||
    normalized === "DOCENTES" ||
    normalized.startsWith("DOCENTES ")
  );
}

export function isLiteOrDocenteRoleName(roleName: string | undefined): boolean {
  const normalized = normalizeRoleLabel(roleName);
  if (normalized === "LITE" || normalized === "LIDER") return true;
  return isDocenteRoleName(roleName);
}

export function shouldExcludeLiteAndDocenteFromPlantaView(
  access: PlantaActivaAccess | null | undefined
): boolean {
  return access?.excludeLiteAndDocenteRoles === true;
}

export function getPlantaActivaGrantByEmail(
  email: string | null | undefined
): PlantaActivaAccess | null {
  const e = normEmail(email);
  if (!e) return null;
  return GRANTS[e] ?? null;
}

export function canEditPlantaPersonArea(
  access: PlantaActivaAccess | null | undefined,
  areaId: number | null | undefined,
  roleName?: string | null
): boolean {
  if (access == null || access.editAreaIds == null) return true;
  if (areaId == null || !Number.isFinite(areaId)) return false;
  if (!access.editAreaIds.includes(areaId)) return false;
  return !(
    shouldExcludeLiteAndDocenteFromPlantaView(access) &&
    isLiteOrDocenteRoleName(roleName ?? undefined)
  );
}
