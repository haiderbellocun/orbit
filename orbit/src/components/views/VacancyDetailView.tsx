import React, { useEffect, useState } from 'react';
import { motion } from 'motion/react';
import {
  ChevronLeftIcon,
  BriefcaseIcon,
  RectangleGroupIcon,
  ClockIcon,
  DocumentTextIcon,
} from '@heroicons/react/24/solid';
import type { Vacancy, VacancyDetail, View } from '@/src/types';
import { cn } from '@/src/lib/utils';
import { getVacancy } from '@/src/lib/api';
import { STATUS_LABEL as STATUS_LABEL_ES } from '@/src/lib/vacancyFormHelpers';
import {
  computeVacancyActiveDaysFromSent,
  formatVacancyActiveDaysLabel,
  formatVacancyDateOnly,
  vacancyActiveDaysTooltip,
} from '@/src/lib/vacancyActiveDays';
import { canOpenVacancyManage } from '@/src/lib/vacancyFormHelpers';
import { canVacancyAdmin } from '@/src/lib/permissions';
import { deleteVacancy, getStoredCapabilities } from '@/src/lib/api';
import { ConfirmTextModal } from '@/src/components/common/ConfirmTextModal';
import { VacancyManageModal } from '@/src/components/views/VacancyManageModal';

const STATUS_LABEL: Record<Vacancy['operationStatus'], string> = {
  open: 'Abierta',
  selected: 'Seleccionado',
  requisition_sent: 'Requisición Enviada',
  internal_movement: 'Movimiento interno',
  hired: 'Contratado',
  closed: 'Cerrada',
  cancelled: 'Cancelada',
  cancelled_by_capital: 'Cancelada por capital',
};

function statusLabelEs(status: string | null | undefined): string {
  if (status == null || status === '') return '(inicial)';
  const map = STATUS_LABEL_ES as unknown as Record<string, string>;
  return map[status] ?? status;
}

function formatTs(iso: string | null | undefined): string {
  if (iso == null || iso === '') return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso).slice(0, 19);
  return d.toLocaleString('es-CO', { dateStyle: 'medium', timeStyle: 'short' });
}

function tri(v: boolean | null | undefined): string {
  if (v === true) return 'Sí cumplió';
  if (v === false) return 'No cumplió';
  return 'Pendiente';
}

interface VacancyDetailViewProps {
  summary: Vacancy;
  setView: (v: View) => void;
  onVacancyDeleted?: () => void;
  onVacancySaved?: (v: Vacancy) => void;
}

export const VacancyDetailView: React.FC<VacancyDetailViewProps> = ({
  summary,
  setView,
  onVacancyDeleted,
  onVacancySaved,
}) => {
  const [detail, setDetail] = useState<VacancyDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [editOpen, setEditOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteLoading, setDeleteLoading] = useState(false);
  const isVacancyAdmin = canVacancyAdmin(getStoredCapabilities());

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      setError(null);
      try {
        const d = await getVacancy(summary.id);
        if (!cancelled) setDetail(d);
      } catch (e) {
        if (!cancelled) {
          setDetail(null);
          setError(e instanceof Error ? e.message : 'No se pudo cargar el detalle');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [summary.id, summary.updatedAt]);

  const v = detail ?? {
    ...summary,
    requisition: summary.reqAssignedAt
      ? {
          id: '',
          reqNumber: summary.reqNumber ?? null,
          assignedAt: summary.reqAssignedAt ?? '',
          sentToCapitalAt: summary.sentToCapitalAt ?? null,
          capitalNotes: summary.capitalNotes ?? null,
          shortlistComplied: summary.shortlistComplied,
          pdaComplied: summary.pdaComplied,
          contractConditionsComplied: summary.contractConditionsComplied,
          preInterviewCvComplied: summary.preInterviewCvComplied,
        }
      : null,
    statusHistory: [] as VacancyDetail['statusHistory'],
  };

  return (
    <div className="space-y-8">
      <button
        type="button"
        onClick={() => setView('vacancies')}
        className="flex items-center gap-2 text-orbit-muted hover:text-orbit-primary transition-colors font-bold text-xs uppercase tracking-widest group"
      >
        <ChevronLeftIcon className="h-4 w-4 group-hover:-translate-x-1 transition-transform" />
        <span>Volver a Vacantes</span>
      </button>

      {error && (
        <div className="glass-panel p-4 text-sm text-orbit-danger bg-orbit-danger/10/90 border border-orbit-danger/30">
          {error}
          <span className="block text-xs text-orbit-text-secondary mt-1">
            Mostrando datos resumidos desde la tabla.
          </span>
        </div>
      )}

      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-6">
        <div className="flex items-center gap-4 sm:gap-6">
          <div className="w-12 h-12 sm:w-16 sm:h-16 rounded-2xl bg-gradient-to-br from-violet-500 to-fuchsia-500 flex items-center justify-center text-white shadow-xl  shrink-0">
            <BriefcaseIcon className="h-6 w-6 sm:h-8 sm:w-8" />
          </div>
          <div>
            <div className="flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-3 mb-1">
              <h1 className="text-xl sm:text-3xl font-display font-bold text-orbit-text tracking-tight">
                {v.positionName}
              </h1>
              <span
                className={cn(
                  'w-fit px-3 py-1 rounded-full text-[10px] font-bold uppercase tracking-widest border shadow-sm',
                  v.operationStatus === 'open' && 'bg-orbit-info/10 text-blue-600 border-blue-100',
                  v.operationStatus === 'selected' && 'bg-orbit-warning/10 text-orbit-warning border-orbit-warning/30',
                  v.operationStatus === 'requisition_sent' &&
                    'bg-orbit-primary/10 text-orbit-primary border-orbit-primary/25',
                  v.operationStatus === 'internal_movement' &&
                    'bg-orbit-info/10 text-orbit-info border-orbit-info/25',
                  v.operationStatus === 'hired' && 'bg-orbit-success/10 text-orbit-success border-orbit-success/25',
                  (v.operationStatus === 'closed' ||
                    v.operationStatus === 'cancelled' ||
                    v.operationStatus === 'cancelled_by_capital') &&
                    'bg-orbit-interactive text-orbit-text-secondary border-orbit-border'
                )}
              >
                {STATUS_LABEL[v.operationStatus]}
              </span>
              {(v.hiredQuantity ?? 0) > 0 && v.hiredQuantity < v.quantity && (
                <span className="w-fit rounded-full border border-orbit-success/25 bg-orbit-success/10 px-3 py-1 text-[10px] font-bold uppercase tracking-widest text-orbit-success">
                  {v.hiredQuantity} de {v.quantity} contratadas
                </span>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs sm:text-sm text-orbit-muted font-medium">
              <div className="flex items-center gap-1.5">
                <RectangleGroupIcon className="h-3.5 w-3.5 text-orbit-primary" />
                <span>
                  {v.schoolName ?? 'Escuela'} — {v.programName ?? 'Sin programa'}
                </span>
              </div>
              <span className="hidden sm:block w-1 h-1 rounded-full bg-orbit-muted" />
              <span className="text-orbit-muted font-mono text-[11px]">#{v.id}</span>
            </div>
          </div>
        </div>
        <div className="flex flex-wrap gap-2 items-center">
          {canOpenVacancyManage(v.operationStatus, isVacancyAdmin) && (
            <button
              type="button"
              onClick={() => setEditOpen(true)}
              className="glass-button-secondary py-2.5 px-4 text-xs font-bold uppercase tracking-widest"
            >
              Gestionar
            </button>
          )}
          {isVacancyAdmin && (
            <button
              type="button"
              onClick={() => setDeleteOpen(true)}
              className="py-2.5 px-4 text-xs font-bold uppercase tracking-widest rounded-xl border border-red-200 text-red-600 hover:bg-red-50"
            >
              Eliminar
            </button>
          )}
          {loading && (
            <p className="text-xs font-bold text-orbit-muted uppercase tracking-widest">
              Cargando detalle…
            </p>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
        <div className="lg:col-span-7 space-y-6">
          <motion.div
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            className="glass-panel p-6 space-y-6"
          >
            <h3 className="text-xs font-bold text-orbit-text uppercase tracking-widest border-b border-orbit-border pb-2">
              Datos generales
            </h3>
            <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-3 text-sm">
              <Row label="Área" value={v.areaName ?? '—'} />
              <Row label="Escuela" value={v.schoolName ?? '—'} />
              <Row label="Programa" value={v.programName ?? '—'} />
              <Row label="Línea curricular" value={v.curricularLine ?? '—'} />
              <Row
                label="Nombre jefe inmediato"
                value={v.directManagerIdentification?.trim() || '—'}
              />
              <Row label="Cantidad solicitada" value={String(v.quantity)} />
              <Row
                label="Cantidad contratada"
                value={String(v.hiredQuantity ?? 0)}
              />
              <Row
                label="Pendientes"
                value={String(Math.max(0, v.quantity - (v.hiredQuantity ?? 0)))}
              />
              <Row label="Creado" value={formatTs(v.createdAt)} />
              <Row
                label="Tiempo activo"
                value={
                  v.sentToCapitalAt
                    ? formatVacancyActiveDaysLabel(
                        computeVacancyActiveDaysFromSent(v.sentToCapitalAt)
                      )
                    : 'SIN FECHA DE ENVÍO'
                }
                title={
                  v.sentToCapitalAt
                    ? vacancyActiveDaysTooltip(v.sentToCapitalAt)
                    : undefined
                }
              />
              <Row label="Actualizado" value={formatTs(v.updatedAt)} />
              <Row label="Cierre" value={formatTs(v.closedAt)} />
            </dl>
          </motion.div>

          <motion.div
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: 0.1 }}
            className="glass-panel p-6 space-y-3"
          >
            <h3 className="text-xs font-bold text-orbit-text uppercase tracking-widest border-b border-orbit-border pb-2">
              Observaciones
            </h3>
            <div className="space-y-3 text-sm text-orbit-text-secondary">
              <div>
                <span className="text-[10px] font-bold uppercase text-orbit-muted block mb-1">
                  Operación
                </span>
                {(v.operationNotes ?? []).length === 0 ? (
                  '—'
                ) : (
                  <ul className="space-y-2 mt-1">
                    {(v.operationNotes ?? []).map((n) => (
                      <li key={n.id} className="border-l-2 border-orbit-primary/30 pl-2">
                        <span className="text-[10px] text-orbit-muted">
                          {formatTs(n.createdAt)}
                          {n.createdByName ? ` · ${n.createdByName}` : ''}
                        </span>
                        <span className="block text-orbit-text-secondary whitespace-pre-wrap">{n.text}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          </motion.div>
        </div>

        <div className="lg:col-span-5 space-y-6">
          <motion.div
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: 0.05 }}
            className="glass-panel p-6"
          >
            <h3 className="text-xs font-bold text-orbit-text uppercase tracking-widest mb-4 flex items-center gap-2">
              <DocumentTextIcon className="h-4 w-4 text-orbit-primary" />
              Requisición
            </h3>
            {v.requisition == null ? (
              <p className="text-sm text-orbit-muted">Sin requisición asociada.</p>
            ) : (
              <dl className="space-y-2 text-sm">
                <Row
                  label="REQ"
                  value={
                    v.requisition.reqNumber?.trim()
                      ? v.requisition.reqNumber
                      : 'Pendiente'
                  }
                  mono
                />
                <Row label="Asignado" value={formatTs(v.requisition.assignedAt)} />
                <Row
                  label="Enviado a capital (opcional)"
                  value={
                    v.requisition.sentToCapitalAt
                      ? formatVacancyDateOnly(v.requisition.sentToCapitalAt)
                      : 'SIN FECHA DE ENVÍO'
                  }
                />
                <div>
                  <dt className="text-[10px] font-bold uppercase text-orbit-muted mb-1">
                    Notas capital humano
                  </dt>
                  <dd className="text-orbit-text-secondary whitespace-pre-wrap">
                    {v.requisition.capitalNotes?.trim()
                      ? v.requisition.capitalNotes
                      : '—'}
                  </dd>
                </div>
                <Row label="Terna" value={tri(v.requisition.shortlistComplied)} />
                <Row label="PDA" value={tri(v.requisition.pdaComplied)} />
                <Row
                  label="Condiciones contractuales"
                  value={tri(v.requisition.contractConditionsComplied)}
                />
                <Row
                  label="HV pre-entrevista"
                  value={tri(v.requisition.preInterviewCvComplied)}
                />
              </dl>
            )}
          </motion.div>

          <motion.div
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: 0.1 }}
            className="glass-panel p-6"
          >
            <h3 className="text-xs font-bold text-orbit-text uppercase tracking-widest mb-4 flex items-center gap-2">
              <ClockIcon className="h-4 w-4 text-cyan-500" />
              Historial de estado
            </h3>
            {v.statusHistory.length ? (
              <ul className="space-y-4 text-sm">
                {v.statusHistory.map((h) => (
                  <li
                    key={h.id}
                    className="border-l-2 border-orbit-primary/30 pl-4 py-0.5"
                  >
                    <p className="font-bold text-orbit-text text-xs">
                      {statusLabelEs(h.previousOperationStatus)} → {statusLabelEs(h.newOperationStatus)}
                    </p>
                    <p className="text-[10px] text-orbit-muted mt-0.5">
                      {formatTs(h.changedAt)}
                    </p>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-orbit-muted">
                No hay cambios de estado registrados todavía.
              </p>
            )}
          </motion.div>
        </div>
      </div>

      {editOpen && (
        <VacancyManageModal
          mode="edit"
          vacancy={v}
          isVacancyAdmin={isVacancyAdmin}
          onClose={() => setEditOpen(false)}
          onSaved={(updated, msg) => {
            setEditOpen(false);
            onVacancySaved?.(updated);
            void getVacancy(updated.id).then(setDetail).catch(() => undefined);
            setError(null);
          }}
        />
      )}

      <ConfirmTextModal
        open={deleteOpen}
        title="Eliminar vacante y requisición"
        description="Se eliminará por completo la vacante y su requisición asociada."
        confirmLabel="Eliminar"
        loading={deleteLoading}
        onClose={() => {
          if (!deleteLoading) setDeleteOpen(false);
        }}
        onConfirm={async (confirmText) => {
          setDeleteLoading(true);
          try {
            await deleteVacancy(v.id, { confirmText });
            setDeleteOpen(false);
            onVacancyDeleted?.();
            setView('vacancies');
          } catch (e) {
            setError(e instanceof Error ? e.message : 'No se pudo eliminar');
          } finally {
            setDeleteLoading(false);
          }
        }}
      />
    </div>
  );
};

function Row({
  label,
  value,
  mono,
  title,
}: {
  label: string;
  value: string;
  mono?: boolean;
  title?: string;
}) {
  return (
    <div>
      <dt className="text-[10px] font-bold text-orbit-muted uppercase tracking-widest">
        {label}
      </dt>
      <dd
        title={title}
        className={cn('text-orbit-text font-medium', mono && 'font-mono text-xs')}
      >
        {value}
      </dd>
    </div>
  );
}
