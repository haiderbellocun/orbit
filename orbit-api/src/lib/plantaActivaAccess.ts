/**
 * Acceso acotado (reborn) para usuarios fuera del allowlist admin.
 * Base: capability `view:planta_activa` + límites de área.
 * Opcional: paneles extra (vacantes, etc.).
 *
 * - viewAreaIds `null` → puede ver toda la planta.
 * - editAreaIds → áreas cuyo personal puede gestionar (PATCH).
 * - excludeLiteAndDocenteRoles permite ocultar perfiles específicos cuando aplique.
 */

import { isLiteOrDocenteRole } from "./orbitRoles";

export type PlantaActivaGrant = {
  email: string;
  /** `null` = ver todas las áreas. */
  viewAreaIds: number[] | null;
  /** Áreas que puede editar. */
  editAreaIds: number[] | null;
  excludeLiteAndDocenteRoles?: boolean;
  /**
   * Áreas que además consulta SOLO en Planta Activa (no amplían Novedades,
   * Inicio ni la edición).
   */
  plantaOnlyViewAreaIds?: readonly number[];
  /**
   * Capabilities adicionales a `view:planta_activa`
   * (p. ej. `view:vacancies`, `vacancies:informative_panel`).
   */
  extraCapabilities?: readonly string[];
};

const SARA_LEVEL_EXTRAS = [
  "view:home",
  "view:vacancies",
  "vacancies:informative_panel",
  "vacancies:admin",
  "view:news",
] as const;

const CINDY_LEVEL_EDIT_AREA_IDS = [2, 3, 4, 5, 6, 7, 8];

/**
 * Nivel Leidy: toda el área académica (área 1) — docentes, LITE y
 * coordinadores — en Planta Activa, Carga Académica y Balance carga.
 */
const LEIDY_LEVEL_AREA_IDS = [1];
const LEIDY_LEVEL_EXTRAS = [
  "view:home",
  "view:academic_load",
  "view:substantive_hours",
  "view:news",
] as const;

/**
 * Áreas con docentes académicos: 1 = Operación Académica, 9 = Especializaciones.
 * Los coordinadores académicos las consultan todas en Planta Activa.
 */
const ACADEMIC_TEACHER_AREA_IDS = [1, 9] as const;

const GRANTS: readonly PlantaActivaGrant[] = [
  {
    email: "sara_murillofo@cun.edu.co",
    viewAreaIds: null,
    editAreaIds: null,
    extraCapabilities: SARA_LEVEL_EXTRAS,
  },
  {
    email: "lorena_gomez@cun.edu.co",
    viewAreaIds: null,
    editAreaIds: null,
    extraCapabilities: SARA_LEVEL_EXTRAS,
  },
  {
    email: "maria_ballen@cun.edu.co",
    viewAreaIds: null,
    editAreaIds: null,
    extraCapabilities: SARA_LEVEL_EXTRAS,
  },
  {
    email: "cindy_russi@cun.edu.co",
    viewAreaIds: null,
    editAreaIds: CINDY_LEVEL_EDIT_AREA_IDS,
    extraCapabilities: SARA_LEVEL_EXTRAS,
  },
  {
    email: "leidy_bernal@cun.edu.co",
    viewAreaIds: LEIDY_LEVEL_AREA_IDS,
    editAreaIds: LEIDY_LEVEL_AREA_IDS,
    extraCapabilities: LEIDY_LEVEL_EXTRAS,
  },
  {
    email: "tania_rocha@cun.edu.co",
    viewAreaIds: [9],
    editAreaIds: [9],
    plantaOnlyViewAreaIds: ACADEMIC_TEACHER_AREA_IDS,
    extraCapabilities: ["view:academic_load", "view:news"],
  },
];

/**
 * Coordinadores académicos (roles en ORBIT_ACADEMIC_COORDINATOR_ROLE_IDS):
 * mismo alcance que Leidy, no solo su subárbol, y en Planta Activa también
 * consultan Especializaciones. Se asigna por rol, no por correo.
 */
export function academicCoordinatorPlantaGrant(email: string): PlantaActivaGrant {
  return {
    email: normEmail(email),
    viewAreaIds: [...LEIDY_LEVEL_AREA_IDS],
    editAreaIds: [...LEIDY_LEVEL_AREA_IDS],
    plantaOnlyViewAreaIds: ACADEMIC_TEACHER_AREA_IDS,
    extraCapabilities: LEIDY_LEVEL_EXTRAS,
  };
}

function normEmail(email: string | null | undefined): string {
  return (email ?? "").trim().toLowerCase();
}

export function getPlantaActivaGrant(
  email: string | null | undefined
): PlantaActivaGrant | null {
  const e = normEmail(email);
  if (!e) return null;
  return GRANTS.find((g) => g.email === e) ?? null;
}

export function isEmailOnPlantaActivaGrant(
  email: string | null | undefined
): boolean {
  return getPlantaActivaGrant(email) != null;
}

/** Áreas visibles en Planta Activa: las del grant más las de solo consulta. */
export function plantaViewAreaIdsOf(
  grant: Pick<PlantaActivaGrant, "viewAreaIds" | "plantaOnlyViewAreaIds">
): number[] | null {
  if (grant.viewAreaIds == null) return null;
  return [...new Set([...grant.viewAreaIds, ...(grant.plantaOnlyViewAreaIds ?? [])])];
}

export function canViewPlantaArea(
  grant: PlantaActivaGrant | null | undefined,
  areaId: number | null
): boolean {
  if (grant == null) return true;
  const viewAreaIds = plantaViewAreaIdsOf(grant);
  if (viewAreaIds == null) return true;
  if (areaId == null || !Number.isFinite(areaId)) return false;
  return viewAreaIds.includes(areaId);
}

export function canEditPlantaArea(
  grant: PlantaActivaGrant | null | undefined,
  areaId: number | null
): boolean {
  if (grant == null) return true;
  if (grant.editAreaIds == null) return true;
  if (areaId == null || !Number.isFinite(areaId)) return false;
  return grant.editAreaIds.includes(areaId);
}

export function shouldExcludeLiteAndDocenteFromPlantaView(
  grant: PlantaActivaGrant | null | undefined
): boolean {
  return grant?.excludeLiteAndDocenteRoles === true;
}

export function canEditPlantaPerson(
  grant: PlantaActivaGrant | null | undefined,
  areaId: number | null,
  role?: {
    roleId?: number | null;
    roleCode?: string | null;
    roleName?: string | null;
  }
): boolean {
  if (!canEditPlantaArea(grant, areaId)) return false;
  return !(
    shouldExcludeLiteAndDocenteFromPlantaView(grant) &&
    role != null &&
    isLiteOrDocenteRole(role)
  );
}

/** Capabilities efectivas del grant (planta + extras). */
export function capabilitiesForPlantaActivaGrant(
  grant: PlantaActivaGrant
): string[] {
  return ["view:planta_activa", ...(grant.extraCapabilities ?? [])];
}

/** Lista fija de grants (útil en tests / docs). */
export function listPlantaActivaGrants(): readonly PlantaActivaGrant[] {
  return GRANTS;
}
