/** Default de preparación de clase cuando no hay fila en class_preparation. */
export const DEFAULT_CLASS_PREPARATION_HOURS = 2;

/**
 * Carga virtual: cada bloque de 50 estudiantes equivale a 2 créditos (horas).
 * 50 est. = 2 h, 100 est. = 4 h, 25 est. = 1 h.
 */
export const VIRTUAL_STUDENTS_PER_BLOCK = 50;
export const VIRTUAL_HOURS_PER_BLOCK = 2;

/** Tope de referencia de estudiantes virtuales por jornada contractual. */
export function maxVirtualStudents(contractHours: number | null): number | null {
  if (contractHours === 42) return 520;
  if (contractHours === 21) return 250;
  return null;
}

/* ------------------------------------------------------------------ */
/* Especializaciones (Informe técnico de parametrización, nov-2026)    */
/* ------------------------------------------------------------------ */

/** Tramo de matrícula: cada bloque de hasta 50 inscritos suma un factor. */
export const SPECIALIZATION_STUDENTS_PER_STEP = 50;
/** Máximo operativo de créditos semanales de encuentros (créditos nominales). */
export const SPECIALIZATION_ENCOUNTER_CREDITS_MAX = 20;
/** Preparación/tutoría: horas por cada ACA de especialización (bolsa total). */
export const SPECIALIZATION_PREPARATION_HOURS_PER_ACA = 2;
/**
 * Alerta de umbral: el grupo acaba de pasar un tramo (51–52, 101–102…), así que
 * 1–2 retiros bajan el factor. Los grupos en 100 exactos (cupo típico) no alertan.
 */
export const SPECIALIZATION_THRESHOLD_MARGIN = 2;
/** Duración del encuentro sincrónico (minutos) según créditos de la asignatura. */
export const SPECIALIZATION_ENCOUNTER_MINUTES: Readonly<Record<number, number>> = { 2: 90, 3: 135 };

/** Periodos de especializaciones: 26ES5, 26ES6, 26ET3… (año + E). */
const SPECIALIZATION_PERIOD_RE = /^\d{2}E/i;

/**
 * true si la asignación pertenece a Especializaciones.
 * Criterio único: periodo 'AAE…' o programa con 'especializ'
 * (incluye ELECTIVAS / OPCIONES DE GRADO ESPECIALIZACIONES).
 */
export function isSpecializationAssignment(input: {
  periodCode?: string | null;
  programName?: string | null;
}): boolean {
  const period = String(input.periodCode ?? "").trim();
  if (SPECIALIZATION_PERIOD_RE.test(period)) return true;
  const program = String(input.programName ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase();
  return program.includes("especializ");
}

/** SQL: la asignación `al` es de especialización (mismo criterio que la versión TS). */
export function sqlIsSpecialization(al = "al"): string {
  return `(COALESCE(${al}.period_code, '') ~* '^[0-9]{2}E' OR COALESCE(${al}.program_name, '') ILIKE '%especializ%')`;
}

/**
 * SQL: la asignación cuenta en la carga SEMANAL del docente.
 * Especializaciones dicta por bloques consecutivos (~8 semanas) dentro del
 * mismo periodo: solo cuentan los grupos que se dictan hoy (sin fechas → cuenta).
 * Pregrado no cambia (siempre cuenta).
 */
export function sqlCountsInWeeklyLoad(al = "al", cg = "cg"): string {
  return `(NOT ${sqlIsSpecialization(al)} OR ${cg}.start_date IS NULL OR ${cg}.end_date IS NULL
      OR CURRENT_DATE BETWEEN ${cg}.start_date AND ${cg}.end_date)`;
}

/** Versión TS de `sqlCountsInWeeklyLoad` (fechas ISO 'YYYY-MM-DD'). */
export function countsInWeeklyLoad(
  input: { isSpecialization?: boolean; startDate?: string | null; endDate?: string | null },
  today: string = new Date().toISOString().slice(0, 10)
): boolean {
  if (!input.isSpecialization || !input.startDate || !input.endDate) return true;
  return input.startDate <= today && today <= input.endDate;
}

/** Factor de matrícula: ceil(inscritos / 50). 0 inscritos → 0. */
export function specializationEnrollmentFactor(enrolled: number | null | undefined): number {
  const students = Math.max(0, Number(enrolled) || 0);
  return Math.ceil(students / SPECIALIZATION_STUDENTS_PER_STEP);
}

/** Créditos reales = créditos nominales × factor de matrícula (1 crédito real = 1 h). */
export function specializationRealCredits(
  credits: number | null | undefined,
  enrolled: number | null | undefined
): number {
  return (Number(credits) || 0) * specializationEnrollmentFactor(enrolled);
}

/** true si la matrícula acaba de pasar un tramo: 51–52, 101–102, 151–152… */
export function isNearEnrollmentThreshold(enrolled: number | null | undefined): boolean {
  const n = Number(enrolled) || 0;
  if (n <= SPECIALIZATION_STUDENTS_PER_STEP) return false;
  const rest = n % SPECIALIZATION_STUDENTS_PER_STEP;
  return rest >= 1 && rest <= SPECIALIZATION_THRESHOLD_MARGIN;
}

/** SQL equivalente a `isNearEnrollmentThreshold` sobre una expresión de estudiantes. */
export function sqlIsNearEnrollmentThreshold(studentsExpr: string): string {
  const step = SPECIALIZATION_STUDENTS_PER_STEP;
  const m = SPECIALIZATION_THRESHOLD_MARGIN;
  return `((${studentsExpr}) > ${step} AND MOD((${studentsExpr})::int, ${step}) BETWEEN 1 AND ${m})`;
}

/**
 * Preparación por defecto (sin class_preparation registrada):
 *  - sin ACA de especialización: 2 h (regla de pregrado, sin cambios);
 *  - con ACA de especialización: 2 h × N ACA, + 2 h si además tiene ACA de pregrado.
 */
export function defaultPreparationHours(input: {
  specializationAcaCount: number;
  hasUndergradAca: boolean;
}): number {
  const n = Math.max(0, Math.trunc(Number(input.specializationAcaCount) || 0));
  if (n === 0) return DEFAULT_CLASS_PREPARATION_HOURS;
  return (
    n * SPECIALIZATION_PREPARATION_HOURS_PER_ACA +
    (input.hasUndergradAca ? DEFAULT_CLASS_PREPARATION_HOURS : 0)
  );
}

/** SQL equivalente a `defaultPreparationHours` a partir de dos conteos. */
export function sqlDefaultPreparationHours(specCountExpr: string, undergradCountExpr: string): string {
  return `(CASE WHEN COALESCE(${specCountExpr}, 0) > 0
      THEN COALESCE(${specCountExpr}, 0) * ${SPECIALIZATION_PREPARATION_HOURS_PER_ACA}
           + CASE WHEN COALESCE(${undergradCountExpr}, 0) > 0 THEN ${DEFAULT_CLASS_PREPARATION_HOURS} ELSE 0 END
      ELSE ${DEFAULT_CLASS_PREPARATION_HOURS} END)`;
}

/** Horas de carga de una asignación (mismo cálculo que el SQL). */
export function assignmentLoadHours(input: {
  /** Especialización: créditos × ceil(inscritos/50), sin importar la modalidad. */
  isSpecialization?: boolean;
  isVirtual: boolean;
  enrolled: number | null | undefined;
  credits: number | null | undefined;
  /** Respaldo para presencial cuando la materia no trae créditos. */
  fallbackHours?: number | null;
}): number {
  if (input.isSpecialization) {
    return specializationRealCredits(input.credits, input.enrolled);
  }
  if (input.isVirtual) {
    const students = Number(input.enrolled) || 0;
    return Math.round((students / VIRTUAL_STUDENTS_PER_BLOCK) * VIRTUAL_HOURS_PER_BLOCK * 100) / 100;
  }
  const credits = Number(input.credits) || 0;
  if (credits > 0) return credits;
  return Number(input.fallbackHours) || 0;
}

/** true si la modalidad cruda del grupo (V / Virtual…) es virtual. */
export function isVirtualModality(raw: unknown): boolean {
  const v = String(raw ?? "").trim().toLowerCase();
  return v === "v" || v.startsWith("vir");
}

/** SQL: la modalidad del grupo `cg` es virtual. */
export function sqlGroupIsVirtual(cg = "cg"): string {
  return `(UPPER(TRIM(COALESCE(${cg}.modality, ''))) = 'V' OR LOWER(TRIM(COALESCE(${cg}.modality, ''))) LIKE 'vir%')`;
}

/** SQL: estudiantes de la asignación (fila de carga; si viene en 0, el grupo). */
export function sqlAssignmentStudents(al = "al", cg = "cg"): string {
  return `COALESCE(NULLIF(${al}.enrolled_quantity, 0), ${cg}.enrolled_quantity, 0)`;
}

/**
 * SQL: horas de carga académica de una asignación.
 *  - Especialización: créditos × ceil(estudiantes / 50) = créditos reales (1 crédito real = 1 h).
 *  - Presencial: créditos de la asignatura (1 crédito = 1 h). Si la materia no
 *    trae créditos, se usan las horas importadas como respaldo.
 *  - Virtual: estudiantes ÷ 50 × 2.
 * Requiere `al` (academic_load), `subj` (subject) y `cg` (class_group) en el FROM.
 */
export function sqlAssignmentLoadHours(al = "al", subj = "subj", cg = "cg"): string {
  return `(CASE WHEN ${sqlIsSpecialization(al)}
      THEN COALESCE(${subj}.credits_quantity, 0) * ${sqlSpecializationFactor(al, cg)}
    WHEN ${sqlGroupIsVirtual(cg)}
      THEN ROUND(${sqlAssignmentStudents(al, cg)}::numeric / ${VIRTUAL_STUDENTS_PER_BLOCK} * ${VIRTUAL_HOURS_PER_BLOCK}, 2)
      ELSE COALESCE(NULLIF(${subj}.credits_quantity, 0), NULLIF(${subj}.hours_quantity, 0), NULLIF(${al}.substantive_hours_quantity, 0), 0)
    END)`;
}

/** SQL: factor de matrícula de especialización = CEIL(estudiantes / 50). */
export function sqlSpecializationFactor(al = "al", cg = "cg"): string {
  return `CEIL(GREATEST(${sqlAssignmentStudents(al, cg)}, 0)::numeric / ${SPECIALIZATION_STUDENTS_PER_STEP})`;
}

/** SQL: JOINs de materia y grupo que necesita `sqlAssignmentLoadHours`. */
export function sqlAssignmentLoadJoins(al = "al", subj = "subj", cg = "cg"): string {
  return `LEFT JOIN academic_workload.subject ${subj} ON ${subj}.subject_code = ${al}.subject_code
      LEFT JOIN academic_workload.class_group ${cg}
        ON ${cg}.subject_code = ${al}.subject_code AND ${cg}.group_code = ${al}.group_code`;
}

/** Placeholder hasta que definan el catálogo real de categorías. */
export const PLACEHOLDER_SUBSTANTIVE_CATEGORY =
  "PEDIR LISTA CATEGORIAS HORAS SUSTANTIVAS";

/**
 * Horas semanales de contrato por dedicación.
 * Tiempo completo = 42; medio tiempo = 21.
 */
export function weeklyContractHoursFromLabels(
  workSchedule: string | null | undefined,
  contractName: string | null | undefined
): number | null {
  const blob = `${workSchedule ?? ""} ${contractName ?? ""}`
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
  if (!blob.trim()) return null;
  if (
    /\bmedio\b/.test(blob) ||
    /\bmedia\b/.test(blob) ||
    /medio\s*tiempo/.test(blob) ||
    /\b1\/2\b/.test(blob) ||
    /\b21\b/.test(blob)
  ) {
    return 21;
  }
  if (
    /tiempo\s*completo/.test(blob) ||
    /\bcompleto\b/.test(blob) ||
    /\bfull\b/.test(blob) ||
    /\b42\b/.test(blob)
  ) {
    return 42;
  }
  return null;
}

export function parsePositiveIntHours(raw: unknown): number | null {
  if (typeof raw === "number" && Number.isInteger(raw) && raw >= 1) return raw;
  if (typeof raw === "string") {
    const t = raw.trim();
    if (!/^\d+$/.test(t)) return null;
    const n = Number.parseInt(t, 10);
    return Number.isFinite(n) && n >= 1 ? n : null;
  }
  return null;
}
