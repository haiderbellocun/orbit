/** Alertas por docente (mismas del backend `lib/teacherAlerts.ts` y del Excel). */

export const TEACHER_ALERT_KEYS = [
  'overload',
  'no_schedule',
  'no_responsible',
  'no_edu_email',
  'virtual_students_over',
  // Especializaciones
  'encounter_credits_over',
  'enrollment_threshold',
  'interschool_loan',
  'mt_substantive',
  // Informativa: LITE que dicta clase (sin contrato docente, no lleva balance).
  'lite_teaching',
] as const;

/** Alertas que solo aplican a docentes con carga en Especializaciones. */
export const SPECIALIZATION_ALERT_KEYS: ReadonlySet<string> = new Set([
  'encounter_credits_over',
  'enrollment_threshold',
  'interschool_loan',
  'mt_substantive',
]);

/** Máximo operativo de créditos semanales de encuentros en Especializaciones. */
export const SPECIALIZATION_ENCOUNTER_CREDITS_MAX = 20;

export type TeacherAlertKey = (typeof TEACHER_ALERT_KEYS)[number];

export type TeacherAlertInfo = {
  contract_hours: number | null;
  catedra_hours: number;
  preparation_hours: number;
  preparation_registered: boolean;
  substantive_hours: number;
  /** Estudiantes en grupos virtuales vigentes. */
  virtual_students?: number;
  /** Tope según jornada: 520 (42 h) / 250 (21 h). */
  virtual_students_max?: number | null;
  /** ACA vigentes de Especializaciones. */
  specialization_aca?: number;
  /** Créditos nominales de encuentros en Especializaciones (tope 20). */
  encounter_credits?: number;
  difference: number | null;
  alerts: TeacherAlertKey[];
};

export type AlertsSummary = Record<TeacherAlertKey, number>;

type AlertMeta = {
  label: string;
  /** Explicación corta para el title. */
  description: string;
  /** Clases del chip (fondo, borde, texto). */
  chip: string;
  /** Clases del chip activo en el panel. */
  active: string;
};

export const TEACHER_ALERTS: Record<TeacherAlertKey, AlertMeta> = {
  overload: {
    label: 'Sobrecarga',
    description: 'Contrato − cátedra − preparación − sustantivas da negativo.',
    chip: 'border-rose-300 bg-rose-50 text-rose-700',
    active: 'border-rose-600 bg-rose-600 text-white',
  },
  no_schedule: {
    label: 'Sin contrato',
    description: 'Sin contrato (tiempo completo 42 h o medio tiempo 21 h): no se puede calcular el balance.',
    chip: 'border-amber-300 bg-amber-50 text-amber-800',
    active: 'border-amber-500 bg-amber-500 text-white',
  },
  no_responsible: {
    label: 'Sin responsable',
    description: 'No está ubicado en el organigrama de Planta Activa.',
    chip: 'border-red-300 bg-red-50 text-red-700',
    active: 'border-red-600 bg-red-600 text-white',
  },
  no_edu_email: {
    label: 'Sin correo CUN',
    description: 'No tiene correo institucional registrado.',
    chip: 'border-sky-300 bg-sky-50 text-sky-800',
    active: 'border-sky-600 bg-sky-600 text-white',
  },
  virtual_students_over: {
    label: 'Tope virtual',
    description: 'Supera el máximo de estudiantes virtuales: 520 (tiempo completo) / 250 (medio tiempo).',
    chip: 'border-violet-300 bg-violet-50 text-violet-800',
    active: 'border-violet-600 bg-violet-600 text-white',
  },
  encounter_credits_over: {
    label: 'Tope encuentros',
    description: `Especializaciones: supera ${SPECIALIZATION_ENCOUNTER_CREDITS_MAX} créditos semanales de encuentros (créditos nominales).`,
    chip: 'border-orange-300 bg-orange-50 text-orange-800',
    active: 'border-orange-600 bg-orange-600 text-white',
  },
  enrollment_threshold: {
    label: 'Umbral matrícula',
    description: 'Especializaciones: un grupo está a ±2 inscritos de un salto de tramo (50, 100, 150…); un estudiante más o menos cambia los créditos reales.',
    chip: 'border-yellow-300 bg-yellow-50 text-yellow-800',
    active: 'border-yellow-500 bg-yellow-500 text-white',
  },
  interschool_loan: {
    label: 'Préstamo',
    description: 'Dicta en Especializaciones siendo de otra área, o tiene carga en pregrado y especializaciones. El balance consolida ambas.',
    chip: 'border-teal-300 bg-teal-50 text-teal-800',
    active: 'border-teal-600 bg-teal-600 text-white',
  },
  lite_teaching: {
    label: 'LITE',
    description: 'Dicta clase, pero es LITE: no tiene contrato docente y no se le calcula balance.',
    chip: 'border-indigo-300 bg-indigo-50 text-indigo-800',
    active: 'border-indigo-600 bg-indigo-600 text-white',
  },
  mt_substantive: {
    label: 'MT con sustantivas',
    description: 'Medio tiempo con carga en Especializaciones tiene horas sustantivas: según la regla, MT no lleva función sustantiva.',
    chip: 'border-fuchsia-300 bg-fuchsia-50 text-fuchsia-800',
    active: 'border-fuchsia-600 bg-fuchsia-600 text-white',
  },
};

/** Texto del chip: la sobrecarga lleva cuántas horas se pasa. */
export function alertChipLabel(key: TeacherAlertKey, info?: TeacherAlertInfo | null): string {
  if (key === 'overload' && info?.difference != null) {
    return `Sobrecarga ${Math.abs(info.difference)} h`;
  }
  if (key === 'virtual_students_over' && info?.virtual_students != null) {
    return `Tope virtual ${info.virtual_students}/${info.virtual_students_max ?? '—'}`;
  }
  if (key === 'encounter_credits_over' && info?.encounter_credits != null) {
    return `Encuentros ${info.encounter_credits}/${SPECIALIZATION_ENCOUNTER_CREDITS_MAX} cr`;
  }
  return TEACHER_ALERTS[key].label;
}

/** Detalle del balance para el title del chip de sobrecarga. */
export function alertChipTitle(key: TeacherAlertKey, info?: TeacherAlertInfo | null): string {
  if (key === 'overload' && info && info.contract_hours != null) {
    return `Contrato ${info.contract_hours} h − cátedra ${info.catedra_hours} − preparación ${info.preparation_hours} − sustantivas ${info.substantive_hours} = ${info.difference} h`;
  }
  if (key === 'virtual_students_over' && info) {
    return `${info.virtual_students ?? 0} estudiantes virtuales; máximo ${info.virtual_students_max ?? '—'}.`;
  }
  return TEACHER_ALERTS[key].description;
}
