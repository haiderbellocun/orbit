import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowPathIcon,
  CheckCircleIcon,
  ExclamationTriangleIcon,
  LightBulbIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline';
import { cn } from '@/src/lib/utils';
import { displayCase } from '@/src/lib/displayText';
import { getTeacherAlertDetail, type TeacherAlertDetail } from '@/src/lib/api';
import {
  SPECIALIZATION_ENCOUNTER_CREDITS_MAX,
  TEACHER_ALERTS,
  TEACHER_ALERT_KEYS,
  alertChipLabel,
  type TeacherAlertKey,
} from '@/src/lib/teacherAlerts';

/* Reglas de cálculo (mismas del backend `lib/substantiveHours.ts`). */
const STUDENTS_PER_BLOCK = 50;
const THRESHOLD_MARGIN = 2;

type Assignment = TeacherAlertDetail['assignments'][number];

const nf = new Intl.NumberFormat('es-CO', { maximumFractionDigits: 2 });
const h = (n: number | null | undefined) => `${nf.format(Number(n) || 0)} h`;
const n0 = (n: number | null | undefined) => nf.format(Number(n) || 0);

function assignmentLabel(a: Assignment): string {
  return `${displayCase(a.subject_name) || a.subject_code || 'Asignatura'} · grupo ${a.group_code ?? '—'}`;
}

/** Cómo salen las horas de una asignación, en palabras. */
function assignmentFormula(a: Assignment): string {
  if (a.is_specialization) {
    const f = a.enrollment_factor ?? Math.ceil(Math.max(0, a.enrolled) / STUDENTS_PER_BLOCK);
    return `${n0(a.credits)} cr × ⌈${n0(a.enrolled)} ÷ 50⌉ = ${n0(a.credits)} × ${f}`;
  }
  if (a.is_virtual) return `${n0(a.enrolled)} est. ÷ 50 × 2`;
  return `${n0(a.credits)} créditos (presencial)`;
}

function levelLabel(a: Assignment) {
  return a.is_specialization ? 'Especialización' : 'Pregrado';
}

function contractLabel(hours: number | null | undefined) {
  if (hours === 42) return 'tiempo completo (42 h)';
  if (hours === 21) return 'medio tiempo (21 h)';
  return hours != null ? `${hours} h` : 'sin contrato';
}

type Explanation = {
  key: TeacherAlertKey;
  /** Qué pasa, con los números del docente. */
  what: React.ReactNode;
  /** La regla que lo vuelve alerta. */
  rule: string;
  /** Evidencia: de dónde salen los números. */
  evidence?: React.ReactNode;
  /** Qué se puede hacer. */
  actions: string[];
};

function MiniTable({
  head,
  rows,
  foot,
}: {
  head: string[];
  rows: React.ReactNode[][];
  foot?: React.ReactNode[];
}) {
  return (
    <div className="overflow-x-auto rounded-lg border border-orbit-border">
      <table className="w-full text-left text-xs">
        <thead className="bg-orbit-interactive/50 text-[10px] uppercase tracking-wider text-orbit-muted">
          <tr>
            {head.map((c, i) => (
              <th key={c} className={cn('px-3 py-2 font-bold', i > 0 && 'text-right')}>
                {c}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-orbit-border/60">
          {rows.map((r, i) => (
            <tr key={i}>
              {r.map((c, j) => (
                <td key={j} className={cn('px-3 py-1.5 text-orbit-text', j > 0 && 'whitespace-nowrap text-right tabular-nums')}>
                  {c}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
        {foot && (
          <tfoot className="border-t border-orbit-border bg-orbit-interactive/30 font-bold">
            <tr>
              {foot.map((c, j) => (
                <td key={j} className={cn('px-3 py-2 text-orbit-text', j > 0 && 'whitespace-nowrap text-right tabular-nums')}>
                  {c}
                </td>
              ))}
            </tr>
          </tfoot>
        )}
      </table>
    </div>
  );
}

function buildExplanations(d: TeacherAlertDetail): Explanation[] {
  const info = d.info;
  if (!info) return [];
  const counted = d.assignments.filter((a) => a.counts_this_week);
  const spec = counted.filter((a) => a.is_specialization);
  const undergrad = counted.filter((a) => !a.is_specialization);
  const contract = info.contract_hours;
  const assigned = info.catedra_hours + info.preparation_hours + info.substantive_hours;
  const prepText = d.preparation.registered
    ? `${h(info.preparation_hours)} registradas en Balance carga`
    : info.specialization_aca > 0
      ? `${h(info.preparation_hours)} calculadas: 2 h × ${info.specialization_aca} ACA de especialización${undergrad.length > 0 ? ' + 2 h por tener pregrado' : ''} (no hay preparación registrada)`
      : `${h(info.preparation_hours)} por defecto (no hay preparación registrada)`;

  const out: Explanation[] = [];
  for (const key of info.alerts) {
    switch (key) {
      case 'overload': {
        const over = Math.abs(info.difference ?? 0);
        const top = [...counted].sort((a, b) => b.load_hours - a.load_hours);
        out.push({
          key,
          what: (
            <>
              Tiene <b>{h(assigned)}</b> asignadas por semana y su contrato es de{' '}
              <b>{contractLabel(contract)}</b>: se pasa <b className="text-rose-600">{h(over)}</b>.
            </>
          ),
          rule: 'Contrato − cátedra − preparación − horas sustantivas no puede dar negativo.',
          evidence: (
            <div className="space-y-2">
              <MiniTable
                head={['Concepto', 'Horas']}
                rows={[
                  ['Contrato', h(contract)],
                  [`− Cátedra (${counted.length} asignaci${counted.length === 1 ? 'ón' : 'ones'} que cuentan esta semana)`, h(info.catedra_hours)],
                  [`− Preparación: ${prepText}`, h(info.preparation_hours)],
                  [
                    `− Sustantivas${d.substantive.length ? `: ${d.substantive.map((s) => `${displayCase(s.category)} ${h(s.hours)}`).join(', ')}` : ' (ninguna)'}`,
                    h(info.substantive_hours),
                  ],
                ]}
                foot={['= Diferencia', <span className="text-rose-600">{h(info.difference)}</span>]}
              />
              {top.length > 0 && (
                <MiniTable
                  head={['Lo que más pesa en cátedra', 'Cálculo', 'Horas']}
                  rows={top.slice(0, 6).map((a) => [
                    <>
                      {assignmentLabel(a)}
                      <span className="block text-[10px] text-orbit-muted">{levelLabel(a)}{a.is_virtual ? ' · virtual' : ''}</span>
                    </>,
                    assignmentFormula(a),
                    h(a.load_hours),
                  ])}
                />
              )}
            </div>
          ),
          actions: [
            `Liberar al menos ${h(over)} por semana: reasignar uno o más grupos a otro docente.`,
            undergrad.some((a) => a.is_virtual)
              ? 'En virtual cada 50 estudiantes son 2 h: mover estudiantes entre grupos también baja la carga.'
              : 'Revisar si alguna asignación está duplicada o mal registrada.',
            info.substantive_hours > 0
              ? `Revisar las ${h(info.substantive_hours)} sustantivas en Balance carga.`
              : 'Confirmar la preparación registrada en Balance carga.',
          ],
        });
        break;
      }
      case 'no_schedule':
        out.push({
          key,
          what: (
            <>
              No tiene contrato registrado
              {d.person.work_schedule ? (
                <>
                  {' '}reconocible (dice <b>{d.person.work_schedule}</b>)
                </>
              ) : null}
              . Sin eso no se sabe si son 21 o 42 h, y no se puede calcular el balance ni el tope virtual.
            </>
          ),
          rule: 'Todo docente con carga necesita contrato: tiempo completo (42 h) o medio tiempo (21 h).',
          actions: ['Registrar el contrato en Planta Activa (Gestionar persona → Contrato).'],
        });
        break;
      case 'lite_teaching':
        out.push({
          key,
          what: (
            <>
              <b>Dicta clase, pero es LITE.</b> Los LITE no tienen contrato docente, así que no se calcula su balance
              (horas de contrato − cátedra − preparación − sustantivas).
            </>
          ),
          rule: 'La carga de un LITE se muestra para que se vea, pero no cuenta como docente sin contrato.',
          actions: ['Si debe dictar como docente, que Operaciones lo incluya en la Base Docente con su contrato.'],
        });
        break;
      case 'no_responsible':
        out.push({
          key,
          what: (
            <>
              No está ubicado en el organigrama de Planta Activa: <b>nadie lo tiene a cargo</b>, así que no aparece en el
              equipo de ningún líder ni coordinador.
            </>
          ),
          rule: 'Cada docente debe colgar de un responsable en el organigrama de Planta Activa.',
          actions: ['En Planta Activa, asignarle un responsable (Gestionar → Cambiar responsable).'],
        });
        break;
      case 'no_edu_email':
        out.push({
          key,
          what: <>No tiene correo institucional (@cun.edu.co) registrado.</>,
          rule: 'El correo CUN es el que usan los sistemas y las notificaciones.',
          actions: ['Registrar el correo CUN en Planta Activa.'],
        });
        break;
      case 'virtual_students_over': {
        const groups = undergrad.filter((a) => a.is_virtual).sort((a, b) => b.enrolled - a.enrolled);
        const max = info.virtual_students_max ?? 0;
        const extra = (info.virtual_students ?? 0) - max;
        out.push({
          key,
          what: (
            <>
              Tiene <b>{n0(info.virtual_students)} estudiantes</b> en grupos virtuales de pregrado. Para{' '}
              {contractLabel(contract)} el máximo es <b>{n0(max)}</b>: lo supera en{' '}
              <b className="text-violet-700">{n0(extra)} estudiantes</b>
              {max > 0 ? ` (${nf.format(Math.round(((info.virtual_students ?? 0) / max) * 100))} % del tope)` : ''}.
            </>
          ),
          rule: 'Tope de estudiantes virtuales: 520 en tiempo completo y 250 en medio tiempo.',
          evidence: (
            <MiniTable
              head={['Grupo virtual', 'Estudiantes', 'Horas']}
              rows={groups.map((a) => [assignmentLabel(a), n0(a.enrolled), h(a.load_hours)])}
              foot={['Total', `${n0(info.virtual_students)} / ${n0(max)}`, h(groups.reduce((s, a) => s + a.load_hours, 0))]}
            />
          ),
          actions: [
            `Mover grupos o estudiantes que sumen al menos ${n0(extra)} a otro docente.`,
            groups[0] ? `El grupo más grande (${assignmentLabel(groups[0])}) tiene ${n0(groups[0].enrolled)} estudiantes.` : '',
          ].filter(Boolean),
        });
        break;
      }
      case 'encounter_credits_over':
        out.push({
          key,
          what: (
            <>
              Suma <b>{n0(info.encounter_credits)} créditos</b> semanales de encuentros en Especializaciones; el máximo es{' '}
              <b>{SPECIALIZATION_ENCOUNTER_CREDITS_MAX}</b>. Se pasa en{' '}
              <b>{n0(info.encounter_credits - SPECIALIZATION_ENCOUNTER_CREDITS_MAX)} créditos</b>.
            </>
          ),
          rule: `En Especializaciones un docente no puede pasar de ${SPECIALIZATION_ENCOUNTER_CREDITS_MAX} créditos nominales de encuentros por semana.`,
          evidence: (
            <MiniTable
              head={['Asignatura (especialización)', 'Créditos']}
              rows={spec.map((a) => [assignmentLabel(a), n0(a.credits)])}
              foot={['Total', `${n0(info.encounter_credits)} / ${SPECIALIZATION_ENCOUNTER_CREDITS_MAX}`]}
            />
          ),
          actions: ['Reasignar encuentros hasta quedar en 20 créditos o menos.'],
        });
        break;
      case 'enrollment_threshold': {
        const near = spec.filter((a) => a.near_threshold);
        out.push({
          key,
          what: (
            <>
              {near.length === 1 ? 'Un grupo está' : `${near.length} grupos están`} justo encima de un salto de tramo de
              matrícula: con muy pocos estudiantes menos, sus horas reales bajan un escalón completo.
            </>
          ),
          rule: `En Especializaciones las horas son créditos × ⌈inscritos ÷ 50⌉. A ±${THRESHOLD_MARGIN} inscritos de 50, 100, 150… un retiro o una matrícula cambia la carga.`,
          evidence: (
            <MiniTable
              head={['Grupo', 'Inscritos', 'Hoy', 'Si bajan al tramo']}
              rows={near.map((a) => {
                const f = a.enrollment_factor ?? 0;
                const floor = Math.floor(a.enrolled / STUDENTS_PER_BLOCK) * STUDENTS_PER_BLOCK;
                const lower = (a.credits ?? 0) * Math.max(0, f - 1);
                return [
                  assignmentLabel(a),
                  n0(a.enrolled),
                  `${h(a.load_hours)} (× ${f})`,
                  `${floor} inscritos → ${h(lower)} (−${h(a.load_hours - lower)})`,
                ];
              })}
            />
          ),
          actions: [
            'Confirmar la matrícula definitiva antes de cerrar la carga.',
            'Si hay retiros, recalcular: la carga del docente baja sin que cambie su asignación.',
          ],
        });
        break;
      }
      case 'interschool_loan': {
        const ownArea = (d.person.area ?? '').toUpperCase().includes('ESPECIALIZ');
        const specHours = spec.reduce((s, a) => s + a.load_hours, 0);
        const undergradHours = undergrad.reduce((s, a) => s + a.load_hours, 0);
        out.push({
          key,
          what: (
            <>
              {!ownArea && (
                <>
                  Dicta en <b>Especializaciones</b> pero su área es <b>{displayCase(d.person.area) || 'sin área'}</b>
                  {d.person.school ? ` (${displayCase(d.person.school)})` : ''}.{' '}
                </>
              )}
              {undergrad.length > 0 && spec.length > 0 && (
                <>
                  Tiene carga en <b>los dos niveles</b>: {undergrad.length} asignaci{undergrad.length === 1 ? 'ón' : 'ones'} de
                  pregrado y {spec.length} de especialización.{' '}
                </>
              )}
              Su balance suma ambas cargas.
            </>
          ),
          rule: 'Es préstamo cuando un docente de otra área dicta en Especializaciones, o cuando tiene carga en pregrado y especializaciones a la vez.',
          evidence: (
            <MiniTable
              head={['Nivel', 'Asignaciones', 'Horas']}
              rows={[
                ['Pregrado', n0(undergrad.length), h(undergradHours)],
                ['Especialización', n0(spec.length), h(specHours)],
              ]}
              foot={['Total consolidado', n0(counted.length), h(specHours + undergradHours)]}
            />
          ),
          actions: [
            'Validar el préstamo con la coordinación de su área y la de Especializaciones.',
            'Revisar que la suma de ambos niveles no lo deje en sobrecarga.',
          ],
        });
        break;
      }
      case 'mt_substantive':
        out.push({
          key,
          what: (
            <>
              Es <b>medio tiempo</b> con carga en Especializaciones y tiene <b>{h(info.substantive_hours)}</b> de horas
              sustantivas{d.substantive.length ? `: ${d.substantive.map((s) => `${displayCase(s.category)} (${h(s.hours)})`).join(', ')}` : ''}.
            </>
          ),
          rule: 'En Especializaciones, el medio tiempo no lleva función sustantiva.',
          actions: ['Quitar o reasignar las horas sustantivas en Balance carga, o revisar la jornada.'],
        });
        break;
    }
  }
  return out;
}

export function TeacherAlertDetailModal({
  personId,
  personName,
  focus,
  period,
  onClose,
}: {
  personId: string | number;
  personName?: string;
  /** Alerta en la que se hizo clic: va primero y resaltada. */
  focus?: TeacherAlertKey | null;
  period?: string;
  onClose: () => void;
}) {
  const [detail, setDetail] = useState<TeacherAlertDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(true);
  const focusRef = useRef<HTMLElement | null>(null);
  const backdropPressRef = useRef(false);

  useEffect(() => {
    let alive = true;
    setDetail(null);
    setError(null);
    getTeacherAlertDetail(personId, period)
      .then((d) => alive && setDetail(d))
      .catch((e) => alive && setError(e instanceof Error ? e.message : 'No se pudo cargar el detalle.'));
    return () => {
      alive = false;
    };
  }, [personId, period]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    window.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = prev;
      window.removeEventListener('keydown', onKey);
    };
  }, [onClose]);

  const explanations = useMemo(() => {
    if (!detail) return [];
    const list = buildExplanations(detail);
    const order = (k: TeacherAlertKey) => (k === focus ? -1 : TEACHER_ALERT_KEYS.indexOf(k));
    return list.sort((a, b) => order(a.key) - order(b.key));
  }, [detail, focus]);

  useEffect(() => {
    if (detail) focusRef.current?.scrollIntoView({ block: 'nearest' });
  }, [detail]);

  const info = detail?.info;
  const p = detail?.person;
  const name = displayCase(p?.name ?? personName ?? '');

  return createPortal(
    <div
      className="fixed inset-0 z-80 flex items-center justify-center bg-black/40 p-2 backdrop-blur-[2px] sm:p-4"
      // El portal sigue burbujeando eventos React al árbol padre (la fila de la tabla):
      // se cortan aquí para que nada debajo de la isla reaccione mientras está abierta.
      onMouseDown={(e) => {
        e.stopPropagation();
        backdropPressRef.current = e.target === e.currentTarget;
      }}
      onClick={(e) => {
        e.stopPropagation();
        if (backdropPressRef.current && e.target === e.currentTarget) onClose();
        backdropPressRef.current = false;
      }}
      onPointerDown={(e) => e.stopPropagation()}
      onMouseUp={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.stopPropagation()}
      role="presentation"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`Alertas de ${name}`}
        className="flex h-[94vh] w-full max-w-[min(1440px,96vw)] flex-col overflow-hidden rounded-2xl border border-orbit-border bg-orbit-surface shadow-2xl"
      >
        {/* Encabezado */}
        <header className="flex items-start gap-3 border-b border-orbit-border px-6 py-4">
          <div className="min-w-0 flex-1">
            <p className="text-[10px] font-bold uppercase tracking-widest text-orbit-muted">
              Alertas del docente{info ? ` · ${info.alerts.length}` : ''}
            </p>
            <h2 className="truncate font-display text-lg font-semibold text-orbit-text">{name || 'Docente'}</h2>
            {p && (
              <p className="mt-0.5 text-xs text-orbit-muted">
                {[
                  p.document,
                  p.contract_type || p.work_schedule
                    ? `${displayCase(p.contract_type) || '—'} · ${contractLabel(info?.contract_hours)}`
                    : 'Sin contrato registrado',
                  [displayCase(p.area), displayCase(p.school)].filter(Boolean).join(' · ') || 'Sin área',
                  p.responsible ? `Responsable: ${displayCase(p.responsible.name)}` : 'Sin responsable',
                ]
                  .filter(Boolean)
                  .join('  ·  ')}
              </p>
            )}
            {info && info.alerts.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-1">
                {info.alerts.map((k) => (
                  <span
                    key={k}
                    className={cn(
                      'inline-flex rounded-full border px-2 py-0.5 text-[10px] font-bold',
                      TEACHER_ALERTS[k].chip,
                      k === focus && 'ring-2 ring-offset-1 ring-current'
                    )}
                  >
                    {alertChipLabel(k, info)}
                  </span>
                ))}
              </div>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-orbit-muted hover:bg-orbit-interactive hover:text-orbit-text"
            aria-label="Cerrar"
          >
            <XMarkIcon className="h-5 w-5" />
          </button>
        </header>

        <div className="flex-1 space-y-5 overflow-y-auto px-6 py-5">
          {error && <p className="rounded-lg bg-orbit-danger/10 px-3 py-2 text-sm text-orbit-danger">{error}</p>}
          {!detail && !error && (
            <p className="flex items-center gap-2 py-10 text-sm text-orbit-muted">
              <ArrowPathIcon className="h-4 w-4 animate-spin" /> Cargando el detalle…
            </p>
          )}

          {detail && info && (
            <>
              {/* Balance de la semana */}
              {info.contract_hours != null && (
                <section className="grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-orbit-border bg-orbit-border sm:grid-cols-5">
                  {[
                    ['Contrato', h(info.contract_hours), ''],
                    ['Cátedra', `− ${h(info.catedra_hours)}`, ''],
                    ['Preparación', `− ${h(info.preparation_hours)}`, d0(detail)],
                    ['Sustantivas', `− ${h(info.substantive_hours)}`, ''],
                    [
                      (info.difference ?? 0) < 0 ? 'Se pasa' : 'Disponible',
                      h(info.difference),
                      (info.difference ?? 0) < 0 ? 'neg' : 'pos',
                    ],
                  ].map(([label, value, tag]) => (
                    <div key={label} className="bg-orbit-surface px-3 py-2.5">
                      <p className="text-[10px] font-bold uppercase tracking-wider text-orbit-muted">{label}</p>
                      <p
                        className={cn(
                          'mt-0.5 text-base font-semibold tabular-nums text-orbit-text',
                          tag === 'neg' && 'text-rose-600',
                          tag === 'pos' && 'text-orbit-success'
                        )}
                      >
                        {value}
                      </p>
                      {tag && tag !== 'neg' && tag !== 'pos' && <p className="text-[10px] text-orbit-muted">{tag}</p>}
                    </div>
                  ))}
                </section>
              )}

              {explanations.length === 0 && (
                <p className="flex items-center gap-2 rounded-lg bg-orbit-success/10 px-3 py-2 text-sm text-orbit-success">
                  <CheckCircleIcon className="h-4 w-4" /> Este docente no tiene alertas en este momento.
                </p>
              )}

              {/* Una tarjeta por alerta: dos columnas cuando hay espacio y más de una. */}
              <div className={cn('grid items-start gap-4', explanations.length > 1 && 'xl:grid-cols-2')}>
              {explanations.map((x) => {
                const meta = TEACHER_ALERTS[x.key];
                const isFocus = x.key === focus;
                return (
                  <section
                    key={x.key}
                    ref={
                      isFocus
                        ? (el) => {
                            focusRef.current = el;
                          }
                        : undefined
                    }
                    className={cn(
                      'rounded-xl border border-orbit-border bg-orbit-surface p-4',
                      isFocus && 'shadow-md ring-2 ring-orbit-primary/40'
                    )}
                  >
                    <header className="mb-2 flex items-center gap-2">
                      <span className={cn('inline-flex rounded-full border px-2 py-0.5 text-[11px] font-bold', meta.chip)}>
                        {alertChipLabel(x.key, info)}
                      </span>
                      {isFocus && <span className="text-[10px] font-semibold text-orbit-muted">La que abriste</span>}
                    </header>
                    <p className="flex gap-2 text-sm leading-relaxed text-orbit-text">
                      <ExclamationTriangleIcon className="mt-0.5 h-4 w-4 shrink-0 text-orbit-muted" />
                      <span>{x.what}</span>
                    </p>
                    <p className="mt-1.5 pl-6 text-xs text-orbit-muted">
                      <span className="font-semibold text-orbit-text-secondary">Regla: </span>
                      {x.rule}
                    </p>
                    {x.evidence && <div className="mt-3 pl-6">{x.evidence}</div>}
                    {x.actions.length > 0 && (
                      <div className="mt-3 ml-6 rounded-lg bg-orbit-primary/5 px-3 py-2">
                        <p className="mb-1 flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-orbit-primary">
                          <LightBulbIcon className="h-3.5 w-3.5" /> Qué se puede hacer
                        </p>
                        <ul className="list-disc space-y-0.5 pl-4 text-xs text-orbit-text-secondary">
                          {x.actions.map((a) => (
                            <li key={a}>{a}</li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </section>
                );
              })}
              </div>

              {/* Todas las asignaciones, con su cálculo */}
              {detail.assignments.length > 0 && (
                <section>
                  <button
                    type="button"
                    onClick={() => setShowAll((v) => !v)}
                    className="text-xs font-bold text-orbit-primary hover:text-orbit-primary-hover"
                  >
                    {showAll ? 'Ocultar' : 'Ver'} todas las asignaciones ({detail.assignments.length})
                  </button>
                  {showAll && (
                    <div className="mt-2">
                      <MiniTable
                        head={['Asignación', 'Nivel', 'Inscritos', 'Cálculo', 'Horas']}
                        rows={detail.assignments.map((a) => [
                          <>
                            {assignmentLabel(a)}
                            <span className="block text-[10px] text-orbit-muted">
                              {[a.period, displayCase(a.program)].filter(Boolean).join(' · ')}
                              {!a.counts_this_week && ' · no cuenta esta semana (bloque fuera de fechas)'}
                            </span>
                          </>,
                          `${levelLabel(a)}${a.is_virtual ? ' · V' : ''}`,
                          n0(a.enrolled),
                          assignmentFormula(a),
                          a.counts_this_week ? h(a.load_hours) : <span className="text-orbit-muted">({h(a.load_hours)})</span>,
                        ])}
                        foot={['Cátedra de la semana', '', '', '', h(info.catedra_hours)]}
                      />
                    </div>
                  )}
                </section>
              )}
            </>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
}

/** Nota corta de la preparación para el balance. */
function d0(d: TeacherAlertDetail): string {
  return d.preparation.registered ? 'registrada' : 'calculada';
}
