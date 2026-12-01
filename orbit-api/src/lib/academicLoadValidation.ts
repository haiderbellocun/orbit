import {
  DEFAULT_CLASS_PREPARATION_HOURS,
  SPECIALIZATION_ENCOUNTER_MINUTES,
  countsInWeeklyLoad,
  defaultPreparationHours,
  weeklyContractHoursFromLabels,
} from "./substantiveHours";

export { DEFAULT_CLASS_PREPARATION_HOURS, weeklyContractHoursFromLabels };

export type ImportValidationCode =
  | "over_capacity"
  | "schedule_conflict"
  | "hours_overload"
  | "missing_contract_hours"
  | "missing_subject_hours"
  // Especializaciones (solo si el ACA trae día / hora)
  | "monday_schedule"
  | "encounter_duration";

export interface ImportValidationIssue {
  code: ImportValidationCode;
  severity: "warning" | "error";
  personId?: number;
  document?: string | null;
  personName?: string | null;
  periodCode?: string | null;
  subjectCode?: string | null;
  groupCode?: string | null;
  message: string;
  detail?: Record<string, unknown>;
}

export interface NormalizedAssignmentForValidation {
  index: number;
  personId: number;
  document: string;
  personName?: string | null;
  periodCode: string;
  subjectCode: string;
  groupCode: string;
  /** Horas de cátedra de la materia (JSON subject.hours_quantity). */
  subjectHours: number;
  /**
   * Horas de carga académica de la asignación: presencial = créditos,
   * virtual = estudiantes ÷ 50 × 2. Si no viene, se usa `subjectHours`.
   */
  loadHours?: number;
  enrolledQuantity: number | null;
  capacity: number | null;
  startDate: string | null;
  endDate: string | null;
  /** Minutos desde medianoche; null si no parseable. */
  startMinutes: number | null;
  endMinutes: number | null;
  block: string | null;
  /** Asignación de Especializaciones (periodo 'AAE…' o programa 'especializ'). */
  isSpecialization?: boolean;
  /** Créditos nominales de la asignatura. */
  credits?: number | null;
  /** Día del encuentro tal como viene del ACA (LUNES, Martes…); null si no viene. */
  dayOfWeek?: string | null;
}

export interface PersonHoursContext {
  personId: number;
  document?: string | null;
  fullName?: string | null;
  workSchedule?: string | null;
  contractName?: string | null;
  preparationHours: number;
  /**
   * false = no hay class_preparation registrada: la preparación se calcula con
   * la regla por defecto (2 h; en Especializaciones 2 h × ACA).
   */
  preparationRegistered?: boolean;
  substantiveAssigned: number;
}

/** Parsea "HH:MM", "H:MM", "HH:MM:SS" o "H:MM AM/PM" → minutos desde 00:00. */
export function parseTimeToMinutes(value: unknown): number | null {
  if (value == null || value === "") return null;
  const s = String(value).trim();
  const ampm = s.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)$/i);
  if (ampm) {
    let h = Number.parseInt(ampm[1], 10);
    const m = Number.parseInt(ampm[2], 10);
    const ap = ampm[4].toUpperCase();
    if (h === 12) h = 0;
    if (ap === "PM") h += 12;
    if (h > 23 || m > 59) return null;
    return h * 60 + m;
  }
  const m24 = s.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (m24) {
    const h = Number.parseInt(m24[1], 10);
    const m = Number.parseInt(m24[2], 10);
    if (h > 23 || m > 59) return null;
    return h * 60 + m;
  }
  return null;
}

export function dateRangesOverlap(
  aStart: string | null,
  aEnd: string | null,
  bStart: string | null,
  bEnd: string | null
): boolean {
  // Sin fechas: asumir posible solape (misma ventana académica).
  if (!aStart && !aEnd && !bStart && !bEnd) return true;
  const as = aStart ?? "0001-01-01";
  const ae = aEnd ?? "9999-12-31";
  const bs = bStart ?? "0001-01-01";
  const be = bEnd ?? "9999-12-31";
  return as <= be && bs <= ae;
}

export function timesOverlap(
  aStart: number | null,
  aEnd: number | null,
  bStart: number | null,
  bEnd: number | null
): boolean {
  if (aStart == null || aEnd == null || bStart == null || bEnd == null) {
    return false;
  }
  // Intervalo [start, end) — si end <= start (cruza medianoche), no modelamos.
  if (aEnd <= aStart || bEnd <= bStart) return false;
  return aStart < bEnd && bStart < aEnd;
}

function sameBlock(a: string | null, b: string | null): boolean {
  const na = (a ?? "").trim().toLowerCase();
  const nb = (b ?? "").trim().toLowerCase();
  if (!na || !nb) return true; // sin bloque: no filtrar
  return na === nb;
}

export function findOverCapacityIssues(
  rows: NormalizedAssignmentForValidation[]
): ImportValidationIssue[] {
  const issues: ImportValidationIssue[] = [];
  for (const r of rows) {
    if (r.enrolledQuantity == null || r.capacity == null) continue;
    if (r.capacity < 0) continue;
    if (r.enrolledQuantity > r.capacity) {
      issues.push({
        code: "over_capacity",
        severity: "warning",
        personId: r.personId,
        document: r.document,
        personName: r.personName ?? null,
        periodCode: r.periodCode,
        subjectCode: r.subjectCode,
        groupCode: r.groupCode,
        message: `Matriculados (${r.enrolledQuantity}) superan cupo (${r.capacity})`,
        detail: {
          enrolled: r.enrolledQuantity,
          capacity: r.capacity,
          index: r.index,
        },
      });
    }
  }
  return issues;
}

export function findScheduleConflictIssues(
  rows: NormalizedAssignmentForValidation[]
): ImportValidationIssue[] {
  const byPersonPeriod = new Map<string, NormalizedAssignmentForValidation[]>();
  for (const r of rows) {
    const key = `${r.personId}::${r.periodCode}`;
    const list = byPersonPeriod.get(key) ?? [];
    list.push(r);
    byPersonPeriod.set(key, list);
  }

  const issues: ImportValidationIssue[] = [];
  for (const group of byPersonPeriod.values()) {
    for (let i = 0; i < group.length; i++) {
      for (let j = i + 1; j < group.length; j++) {
        const a = group[i];
        const b = group[j];
        if (
          a.subjectCode === b.subjectCode &&
          a.groupCode === b.groupCode
        ) {
          continue;
        }
        if (!sameBlock(a.block, b.block)) continue;
        if (
          !dateRangesOverlap(a.startDate, a.endDate, b.startDate, b.endDate)
        ) {
          continue;
        }
        if (
          !timesOverlap(
            a.startMinutes,
            a.endMinutes,
            b.startMinutes,
            b.endMinutes
          )
        ) {
          continue;
        }
        issues.push({
          code: "schedule_conflict",
          severity: "warning",
          personId: a.personId,
          document: a.document,
          personName: a.personName ?? null,
          periodCode: a.periodCode,
          message: `Cruce de horario: ${a.subjectCode}/${a.groupCode} ↔ ${b.subjectCode}/${b.groupCode}`,
          detail: {
            a: {
              subject: a.subjectCode,
              group: a.groupCode,
              start: a.startMinutes,
              end: a.endMinutes,
              block: a.block,
            },
            b: {
              subject: b.subjectCode,
              group: b.groupCode,
              start: b.startMinutes,
              end: b.endMinutes,
              block: b.block,
            },
          },
        });
      }
    }
  }
  return issues;
}

export function findHoursBalanceIssues(
  rows: NormalizedAssignmentForValidation[],
  contexts: Map<number, PersonHoursContext>
): ImportValidationIssue[] {
  const byPerson = new Map<number, NormalizedAssignmentForValidation[]>();
  for (const r of rows) {
    // Especializaciones: solo los bloques que se dictan hoy cuentan en la carga semanal.
    if (!countsInWeeklyLoad(r)) continue;
    const list = byPerson.get(r.personId) ?? [];
    list.push(r);
    byPerson.set(r.personId, list);
  }

  const issues: ImportValidationIssue[] = [];
  for (const [personId, personRows] of byPerson) {
    const ctx = contexts.get(personId);
    const sample = personRows[0];
    const catedraHours = personRows.reduce(
      (sum, r) => {
        const h = r.loadHours ?? r.subjectHours;
        return sum + (Number.isFinite(h) ? h : 0);
      },
      0
    );
    const missingHours = personRows.filter(
      (r) => {
        const h = r.loadHours ?? r.subjectHours;
        return !Number.isFinite(h) || h <= 0;
      }
    );
    if (missingHours.length > 0) {
      issues.push({
        code: "missing_subject_hours",
        severity: "warning",
        personId,
        document: sample?.document,
        personName: sample?.personName ?? ctx?.fullName ?? null,
        message: `${missingHours.length} asignación(es) sin horas de carga (presencial sin créditos o virtual sin estudiantes)`,
        detail: {
          count: missingHours.length,
          samples: missingHours.slice(0, 5).map((r) => ({
            subject: r.subjectCode,
            group: r.groupCode,
            period: r.periodCode,
          })),
        },
      });
    }

    const contractHours = weeklyContractHoursFromLabels(
      ctx?.workSchedule,
      ctx?.contractName
    );
    if (contractHours == null) {
      issues.push({
        code: "missing_contract_hours",
        severity: "warning",
        personId,
        document: sample?.document ?? ctx?.document,
        personName: sample?.personName ?? ctx?.fullName ?? null,
        message:
          "No se pudo inferir jornada contractual (42/21); no se valida tope de horas",
        detail: {
          workSchedule: ctx?.workSchedule ?? null,
          contractName: ctx?.contractName ?? null,
        },
      });
      continue;
    }

    const preparationHours =
      ctx?.preparationRegistered === false
        ? defaultPreparationHours({
            specializationAcaCount: personRows.filter((r) => r.isSpecialization).length,
            hasUndergradAca: personRows.some((r) => !r.isSpecialization),
          })
        : ctx?.preparationHours ?? DEFAULT_CLASS_PREPARATION_HOURS;
    const substantiveAssigned = ctx?.substantiveAssigned ?? 0;
    const used = catedraHours + preparationHours + substantiveAssigned;
    const remaining = contractHours - used;

    if (remaining < 0) {
      issues.push({
        code: "hours_overload",
        severity: "warning",
        personId,
        document: sample?.document ?? ctx?.document,
        personName: sample?.personName ?? ctx?.fullName ?? null,
        message: `Sobrecarga horaria: usado ${used} > contrato ${contractHours} (restante ${remaining})`,
        detail: {
          contractHours,
          catedraHours,
          preparationHours,
          substantiveAssigned,
          used,
          remaining,
          assignments: personRows.length,
        },
      });
    }
  }
  return issues;
}

/** true si el día corresponde a lunes (LUNES, Lunes, LUN, Monday…). */
export function isMonday(day: unknown): boolean {
  const v = String(day ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .trim()
    .toLowerCase();
  return v.startsWith("lun") || v.startsWith("mon");
}

/**
 * Especializaciones — oferta de valor:
 *  - sin encuentros sincrónicos los lunes (martes a viernes);
 *  - duración del encuentro: 2 créditos = 90 min, 3 créditos = 135 min.
 * Solo evalúa filas que traen día / hora; sin datos no hay alerta.
 */
export function findSpecializationScheduleIssues(
  rows: NormalizedAssignmentForValidation[]
): ImportValidationIssue[] {
  const issues: ImportValidationIssue[] = [];
  for (const r of rows) {
    if (!r.isSpecialization) continue;
    const base = {
      severity: "warning" as const,
      personId: r.personId,
      document: r.document,
      personName: r.personName ?? null,
      periodCode: r.periodCode,
      subjectCode: r.subjectCode,
      groupCode: r.groupCode,
    };
    if (r.dayOfWeek && isMonday(r.dayOfWeek)) {
      issues.push({
        ...base,
        code: "monday_schedule",
        message: `Encuentro programado en lunes (${r.subjectCode}/${r.groupCode}); Especializaciones programa de martes a viernes`,
        detail: { day: r.dayOfWeek, index: r.index },
      });
    }
    const expected = r.credits != null ? SPECIALIZATION_ENCOUNTER_MINUTES[Number(r.credits)] : undefined;
    if (
      expected != null &&
      r.startMinutes != null &&
      r.endMinutes != null &&
      r.endMinutes > r.startMinutes &&
      r.endMinutes - r.startMinutes !== expected
    ) {
      issues.push({
        ...base,
        code: "encounter_duration",
        message: `Encuentro de ${r.endMinutes - r.startMinutes} min; para ${r.credits} créditos corresponde ${expected} min`,
        detail: { credits: r.credits, minutes: r.endMinutes - r.startMinutes, expected, index: r.index },
      });
    }
  }
  return issues;
}

export function summarizeValidationIssues(issues: ImportValidationIssue[]): {
  total: number;
  by_code: Record<string, number>;
  warnings: number;
  errors: number;
} {
  const by_code: Record<string, number> = {};
  let warnings = 0;
  let errors = 0;
  for (const issue of issues) {
    by_code[issue.code] = (by_code[issue.code] ?? 0) + 1;
    if (issue.severity === "error") errors += 1;
    else warnings += 1;
  }
  return { total: issues.length, by_code, warnings, errors };
}

export function runImportValidations(
  rows: NormalizedAssignmentForValidation[],
  contexts: Map<number, PersonHoursContext>
): ImportValidationIssue[] {
  return [
    ...findOverCapacityIssues(rows),
    ...findScheduleConflictIssues(rows),
    ...findHoursBalanceIssues(rows, contexts),
    ...findSpecializationScheduleIssues(rows),
  ];
}
