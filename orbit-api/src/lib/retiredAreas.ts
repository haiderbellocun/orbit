/**
 * Áreas retiradas de ORBIT.
 *
 * Un área retirada deja de verse en Planta Activa (lista, rueda, ficha,
 * catálogo de áreas y conteo del Command Center). El equipo de desarrollo
 * también ve la vista actual por defecto, pero puede pasar a la vista
 * histórica (`include_retired=1`) que incluye las áreas retiradas.
 *
 * Override por entorno:
 * - ORBIT_RETIRED_AREA_IDS=6,7   (vacío → valor por defecto; "none" → ninguna)
 * - ORBIT_DEV_EMAILS=a@cun.edu.co,b@cun.edu.co
 */

/** 6 = PROYECCION SOCIAL, 7 = PRACTICAS (Desarrollo Profesional). */
const DEFAULT_RETIRED_AREA_IDS: readonly number[] = [6, 7];

const DEFAULT_DEV_EMAILS = [
  "camilo_quintero@cun.edu.co",
  "johan_dazasar@cun.edu.co",
  "zuany_acuna@cun.edu.co",
  "jose_camachoc@cun.edu.co",
] as const;

export function getRetiredAreaIds(): number[] {
  const raw = (process.env.ORBIT_RETIRED_AREA_IDS ?? "").trim();
  if (!raw) return [...DEFAULT_RETIRED_AREA_IDS];
  if (raw.toLowerCase() === "none") return [];
  const ids = raw
    .split(/[,;\s]+/)
    .map((s) => Number.parseInt(s, 10))
    .filter((n) => Number.isFinite(n) && n > 0);
  return [...new Set(ids)];
}

export function getOrbitDevEmails(): string[] {
  const raw = (process.env.ORBIT_DEV_EMAILS ?? "").trim();
  if (!raw) return [...DEFAULT_DEV_EMAILS];
  const emails = raw
    .split(/[,;\s]+/)
    .map((s) => s.trim().toLowerCase())
    .filter((s) => s.length > 0);
  return emails.length > 0 ? [...new Set(emails)] : [...DEFAULT_DEV_EMAILS];
}

export function isOrbitDev(email: string | null | undefined): boolean {
  const norm = (email ?? "").trim().toLowerCase();
  return norm.length > 0 && getOrbitDevEmails().includes(norm);
}

/**
 * Además del equipo de desarrollo, quienes ven las vistas históricas de Planta
 * Activa (áreas retiradas y planta por semestre).
 * Override: ORBIT_PLANTA_HISTORY_EMAILS=a@cun.edu.co,b@cun.edu.co
 */
const DEFAULT_PLANTA_HISTORY_EMAILS = [
  "iron_fuentes@cun.edu.co",
  "raul_valencia@cun.edu.co",
  // Analistas de planta (grant nivel Sara)
  "sara_murillofo@cun.edu.co",
  "lorena_gomez@cun.edu.co",
  "maria_ballen@cun.edu.co",
  "cindy_russi@cun.edu.co",
] as const;

export function getPlantaHistoryEmails(): string[] {
  const raw = (process.env.ORBIT_PLANTA_HISTORY_EMAILS ?? "").trim();
  if (!raw) return [...DEFAULT_PLANTA_HISTORY_EMAILS];
  return [
    ...new Set(
      raw
        .split(/[,;\s]+/)
        .map((s) => s.trim().toLowerCase())
        .filter((s) => s.length > 0)
    ),
  ];
}

/** Devs + allowlist: ven las vistas históricas de Planta Activa. */
export function canViewPlantaHistory(email: string | null | undefined): boolean {
  if (isOrbitDev(email)) return true;
  const norm = (email ?? "").trim().toLowerCase();
  return norm.length > 0 && getPlantaHistoryEmails().includes(norm);
}

/**
 * Áreas a ocultar en un listado. Por defecto se ocultan a todos (vista
 * actual); solo quien puede ver el histórico y lo pide (`includeRetired`) las ve.
 */
export function hiddenAreaIdsFor(
  email: string | null | undefined,
  opts?: { includeRetired?: boolean }
): number[] {
  if (opts?.includeRetired === true && canViewPlantaHistory(email)) return [];
  return getRetiredAreaIds();
}

/** Lee `include_retired=1|true` de la query. */
export function wantsRetiredAreas(value: unknown): boolean {
  const v = String(Array.isArray(value) ? value[0] : value ?? "")
    .trim()
    .toLowerCase();
  return v === "1" || v === "true" || v === "yes";
}

/**
 * Acceso a la ficha / edición de una persona de un área retirada.
 * Devs y allowlist histórica siempre pueden (la abren desde la vista histórica).
 */
export function isAreaHiddenFor(
  email: string | null | undefined,
  areaId: number | null | undefined
): boolean {
  if (areaId == null || !Number.isFinite(areaId)) return false;
  if (canViewPlantaHistory(email)) return false;
  return getRetiredAreaIds().includes(Number(areaId));
}

/**
 * Condición SQL que excluye las áreas ocultas. `areaExpr` es la expresión del
 * área efectiva (p. ej. `COALESCE(p.area_id, s.area_id)`). Personas sin área
 * siguen visibles.
 */
export function sqlExcludeHiddenAreas(
  areaExpr: string,
  paramIndex: number
): string {
  return `(${areaExpr} IS NULL OR NOT (${areaExpr} = ANY($${paramIndex}::int[])))`;
}
