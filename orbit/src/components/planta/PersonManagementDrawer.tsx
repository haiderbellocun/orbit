import React, { useEffect, useMemo, useRef, useState } from 'react';
import { XMarkIcon, PlusIcon } from '@heroicons/react/24/solid';
import { motion, useReducedMotion } from 'motion/react';
import { cn } from '@/src/lib/utils';
import type {
  ContractSchedule,
  OrgChartGraphPayload,
  PlantaContract,
  PlantaPerson,
} from '@/src/types';
import type {
  CatalogArea,
  CatalogProgram,
  CatalogRole,
  CatalogSchool,
} from '@/src/lib/api';
import { isDocenteRoleName } from '@/src/lib/plantaActivaAccess';
import { PLANTA_SELECT_CLASS, roleSkipsAutoVacancy } from '@/src/lib/plantaMappers';
import {
  canHaveDirectReports,
  personInitials,
} from '@/src/lib/roleHierarchy';
import { findCoordinatorAndLeader, directReportsOf } from '@/src/lib/organizationTree';

export type PlantaEditForm = {
  second_in_command_scopes: string[];
  full_name: string;
  document: string;
  email: string;
  edu_email: string;
  phone: string;
  address: string;
  cv_url: string;
  area_id: string;
  school_id: string;
  program_id: string;
  role_id: string;
  is_active: boolean;
  create_vacancy: boolean;
  /** '' = sin contrato (al crear, los docentes deben elegir uno). */
  contract_schedule: '' | ContractSchedule;
  contract_type: string;
  contract_modality: string;
  contract_start: string;
  contract_end: string;
  /** Solo se envía el contrato si el usuario lo tocó. */
  contract_dirty: boolean;
};

export const EMPTY_CONTRACT_FIELDS = {
  contract_schedule: '',
  contract_type: '',
  contract_modality: '',
  contract_start: '',
  contract_end: '',
  contract_dirty: false,
} as const satisfies Partial<PlantaEditForm>;

export function contractFormFields(contract: PlantaContract | null | undefined) {
  if (!contract) return { ...EMPTY_CONTRACT_FIELDS };
  return {
    contract_schedule: contract.schedule ?? ('' as const),
    contract_type: contract.type ?? '',
    contract_modality: contract.modality ?? '',
    contract_start: contract.start_date ?? '',
    contract_end: contract.end_date ?? '',
    contract_dirty: false,
  };
}

type PersonManagementDrawerProps = {
  mode: 'create' | 'edit';
  person: PlantaPerson | null;
  people: PlantaPerson[];
  form: PlantaEditForm;
  setForm: React.Dispatch<React.SetStateAction<PlantaEditForm>>;
  areas: CatalogArea[];
  schools: CatalogSchool[];
  programs: CatalogProgram[];
  roles: CatalogRole[];
  areaRequired: boolean;
  showEmptyAreaOption: boolean;
  saving: boolean;
  formError: string | null;
  onClose: () => void;
  onSave: (e: React.FormEvent) => void;
  onAssign: () => void;
  onChangeManager: () => void;
  onManageReport: (personId: string) => void;
  onRemoveReport: (person: PlantaPerson) => void;
  canEditPerson: boolean;
  graph: OrgChartGraphPayload | null;
  canMutateOrg: boolean;
  /** LITE: no puede mover a su equipo de área, escuela ni rol. */
  lockStructure?: boolean;
};

export const PersonManagementDrawer: React.FC<PersonManagementDrawerProps> = ({
  mode,
  person,
  people,
  form,
  setForm,
  areas,
  schools,
  programs,
  roles,
  areaRequired,
  showEmptyAreaOption,
  saving,
  formError,
  onClose,
  onSave,
  onAssign,
  onChangeManager,
  onManageReport,
  onRemoveReport,
  canEditPerson,
  graph,
  canMutateOrg,
  lockStructure = false,
}) => {
  const reducedMotion = useReducedMotion();
  const asideRef = useRef<HTMLElement>(null);
  const [scopeInput, setScopeInput] = useState('');
  const [scopeMenuOpen, setScopeMenuOpen] = useState(false);
  // Se guardan en may\u00fasculas y sin tildes: las opciones usan el mismo formato
  // para no listar duplicados como \u00abDesarrollo\u00bb y \u00abDESARROLLO\u00bb.
  const normalizeScope = (value: string) =>
    value
      .trim()
      .replace(/\s+/g, ' ')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toUpperCase();
  const scopeOptions = useMemo(
    () =>
      [
        ...new Set(
          [
            ...areas.map((a) => a.name),
            ...schools.map((s) => s.name),
            ...people.flatMap((p) => p.second_in_command_scopes ?? []),
          ]
            .map(normalizeScope)
            .filter(Boolean)
        ),
      ].sort(),
    [areas, schools, people]
  );
  const filteredScopeOptions = useMemo(() => {
    const query = normalizeScope(scopeInput);
    return scopeOptions.filter((scope) => !query || scope.includes(query));
  }, [scopeInput, scopeOptions]);
  const addScope = () => {
    const scope = normalizeScope(scopeInput);
    if (!scope || scope.length > 200) return;
    setForm((f) => ({
      ...f,
      second_in_command_scopes: [...new Set([...f.second_in_command_scopes, scope])],
    }));
    setScopeInput('');
  };
  const selectedRoleName = roles.find((r) => String(r.id) === form.role_id)?.name;
  const creating = mode === 'create';
  // Hay áreas administrativas sin escuelas: ahí la escuela no se exige.
  const schoolRequired = creating && Boolean(form.area_id) && schools.length > 0;
  const inactivating =
    mode === 'edit' && person?.status === 'active' && !form.is_active;
  const skipsAutoVacancy = roleSkipsAutoVacancy(selectedRoleName);
  const teamCapable = canHaveDirectReports({
    roleName: selectedRoleName || person?.role_name,
    roleCode: person?.role_code,
  });
  const reports = person
    ? directReportsOf(person.id, people, graph)
    : [];
  const hierarchy = person
    ? findCoordinatorAndLeader(people, person, graph)
    : { coordinator: null, leader: null };
  const leaderCount = reports.filter((p) =>
    canHaveDirectReports({ roleName: p.role_name, roleCode: p.role_code })
  ).length;

  useEffect(() => {
    asideRef.current?.focus();
  }, []);

  const fade = reducedMotion
    ? { duration: 0 }
    : { duration: 0.28, ease: 'easeInOut' as const };
  const slide = reducedMotion
    ? { duration: 0 }
    : { duration: 0.32, ease: [0.4, 0, 0.2, 1] as const };

  return (
    <motion.div
      className="fixed inset-0 z-[200] flex items-center justify-center p-3 sm:p-6"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={fade}
    >
      <button
        type="button"
        className="absolute inset-0 bg-black/55 backdrop-blur-sm"
        aria-label="Cerrar"
        onClick={onClose}
      />
      <motion.aside
        ref={asideRef}
        tabIndex={-1}
        initial={{ opacity: 0, scale: 0.96, y: 12 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.96, y: 12 }}
        transition={slide}
        className="relative flex h-[92vh] w-[94vw] max-w-[1400px] flex-col overflow-hidden rounded-3xl border border-orbit-border bg-orbit-surface shadow-2xl outline-none"
        role="dialog"
        aria-modal="true"
        aria-labelledby="planta-person-drawer-title"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(event) => {
          if (event.key !== 'Escape' || scopeMenuOpen) return;
          event.preventDefault();
          onClose();
        }}
      >
        <div className="flex items-start justify-between gap-3 border-b border-orbit-border px-6 py-5 lg:px-10">
          <div>
            <h3
              id="planta-person-drawer-title"
              className="text-lg font-display font-bold text-orbit-text"
            >
              {mode === 'create' ? 'Nueva persona' : 'Gestionar persona'}
            </h3>
            <p className="text-sm text-orbit-muted mt-0.5">
              {mode === 'create'
                ? 'Registra una persona en planta activa'
                : person?.name}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-xl hover:bg-orbit-interactive text-orbit-muted"
            aria-label="Cerrar"
          >
            <XMarkIcon className="h-5 w-5" />
          </button>
        </div>

        <form onSubmit={onSave} className="flex min-h-0 flex-1 flex-col">
          <div className="flex-1 overflow-y-auto px-6 py-6 lg:px-10 lg:py-8">
            <div className="grid gap-8 lg:grid-cols-2 lg:gap-10">
              <div className="min-w-0 space-y-6">
                <section className="space-y-3">
                  <h4 className="text-[10px] font-bold uppercase tracking-widest text-orbit-muted">
                    Información personal
                  </h4>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <label className="space-y-1.5 sm:col-span-2">
                      <span className="text-[10px] font-bold uppercase tracking-widest text-orbit-muted">
                        Nombre completo
                        {creating && <RequiredMark />}
                      </span>
                      <input
                        value={form.full_name}
                        onChange={(e) =>
                          setForm((f) => ({ ...f, full_name: e.target.value }))
                        }
                        className={PLANTA_SELECT_CLASS}
                        required
                        disabled={!canEditPerson}
                      />
                    </label>
                    <label className="space-y-1.5">
                      <span className="text-[10px] font-bold uppercase tracking-widest text-orbit-muted">
                        Identificación
                        {creating && <RequiredMark />}
                      </span>
                      <input
                        value={form.document}
                        onChange={(e) =>
                          setForm((f) => ({ ...f, document: e.target.value }))
                        }
                        className={PLANTA_SELECT_CLASS}
                        required={mode === 'create'}
                        disabled={
                          !canEditPerson ||
                          (mode === 'edit' && Boolean(person?.document?.trim()))
                        }
                      />
                    </label>
                    <label className="space-y-1.5">
                      <span className="text-[10px] font-bold uppercase tracking-widest text-orbit-muted">
                        Teléfono
                      </span>
                      <input
                        value={form.phone}
                        onChange={(e) =>
                          setForm((f) => ({ ...f, phone: e.target.value }))
                        }
                        className={PLANTA_SELECT_CLASS}
                        disabled={!canEditPerson}
                      />
                    </label>
                    <label className="space-y-1.5">
                      <span className="text-[10px] font-bold uppercase tracking-widest text-orbit-muted">
                        Correo personal
                      </span>
                      <input
                        type="email"
                        value={form.email}
                        onChange={(e) =>
                          setForm((f) => ({ ...f, email: e.target.value }))
                        }
                        className={PLANTA_SELECT_CLASS}
                        disabled={!canEditPerson}
                      />
                    </label>
                    <label className="space-y-1.5">
                      <span className="text-[10px] font-bold uppercase tracking-widest text-orbit-muted">
                        Correo institucional
                        {creating && <RequiredMark />}
                      </span>
                      <input
                        type="email"
                        value={form.edu_email}
                        onChange={(e) =>
                          setForm((f) => ({ ...f, edu_email: e.target.value }))
                        }
                        className={PLANTA_SELECT_CLASS}
                        required={creating}
                        disabled={!canEditPerson}
                      />
                    </label>
                    <label className="space-y-1.5 sm:col-span-2">
                      <span className="text-[10px] font-bold uppercase tracking-widest text-orbit-muted">
                        Dirección
                      </span>
                      <input
                        value={form.address}
                        onChange={(e) =>
                          setForm((f) => ({ ...f, address: e.target.value }))
                        }
                        className={PLANTA_SELECT_CLASS}
                        disabled={!canEditPerson}
                      />
                    </label>
                    <label className="space-y-1.5 sm:col-span-2">
                      <span className="flex items-center justify-between gap-2 text-[10px] font-bold uppercase tracking-widest text-orbit-muted">
                        Enlace hoja de vida
                        {/^https?:\/\//i.test(form.cv_url.trim()) && (
                          <a
                            href={form.cv_url.trim()}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="normal-case tracking-normal text-orbit-primary hover:underline"
                          >
                            Abrir
                          </a>
                        )}
                      </span>
                      <input
                        type="url"
                        inputMode="url"
                        placeholder="https://drive.google.com/..."
                        value={form.cv_url}
                        onChange={(e) =>
                          setForm((f) => ({ ...f, cv_url: e.target.value }))
                        }
                        className={PLANTA_SELECT_CLASS}
                        disabled={!canEditPerson}
                      />
                    </label>
                    <label className="inline-flex items-start gap-2 text-sm text-orbit-text-secondary sm:col-span-2 pt-1">
                      <input
                        type="checkbox"
                        checked={form.is_active}
                        onChange={(e) =>
                          setForm((f) => ({
                            ...f,
                            is_active: e.target.checked,
                            create_vacancy: e.target.checked
                              ? f.create_vacancy
                              : true,
                          }))
                        }
                        disabled={!canEditPerson}
                        className="mt-0.5 rounded border-orbit-border text-orbit-primary focus:ring-violet-400"
                      />
                      <span>
                        <span className="font-semibold">Persona activa</span>
                        <span className="block text-xs text-orbit-muted mt-0.5">
                          {mode === 'edit'
                            ? 'Al desactivar se mueve a Inactivos.'
                            : 'Por defecto queda en la pestaña de Activos.'}
                        </span>
                      </span>
                    </label>
                    {inactivating && skipsAutoVacancy && (
                      <p className="text-xs text-orbit-muted sm:col-span-2">
                        Para roles DOCENTE, LIDER o LITE no se crea vacante
                        automática.
                      </p>
                    )}
                    {inactivating && !skipsAutoVacancy && (
                      <label className="inline-flex items-start gap-2 text-sm text-orbit-text-secondary sm:col-span-2">
                        <input
                          type="checkbox"
                          checked={form.create_vacancy}
                          onChange={(e) =>
                            setForm((f) => ({
                              ...f,
                              create_vacancy: e.target.checked,
                            }))
                          }
                          className="mt-0.5 rounded border-orbit-border text-orbit-primary focus:ring-violet-400"
                        />
                        <span>
                          <span className="font-semibold">
                            Crear vacante automáticamente
                          </span>
                          <span className="block text-xs text-orbit-muted mt-0.5">
                            Activo por defecto. Desmárcalo si solo quieres inactivar
                            sin abrir vacante.
                          </span>
                        </span>
                      </label>
                    )}
                  </div>
                </section>
              </div>
              <div className="min-w-0 space-y-6 lg:border-l lg:border-orbit-border lg:pl-10">
                <section className="space-y-3">
                  <h4 className="text-[10px] font-bold uppercase tracking-widest text-orbit-muted">
                    Estructura organizacional
                  </h4>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <label className="space-y-1.5">
                      <span className="text-[10px] font-bold uppercase tracking-widest text-orbit-muted">
                        Área
                        {creating && <RequiredMark />}
                      </span>
                      <select
                        value={form.area_id}
                        onChange={(e) =>
                          setForm((f) => ({
                            ...f,
                            area_id: e.target.value,
                            school_id: '',
                            program_id: '',
                          }))
                        }
                        className={PLANTA_SELECT_CLASS}
                        required={areaRequired || creating}
                        disabled={!canEditPerson || lockStructure}
                      >
                        {showEmptyAreaOption && !creating && <option value="">Sin área</option>}
                        {(!showEmptyAreaOption || creating) && (
                          <option value="" disabled>
                            Seleccione área
                          </option>
                        )}
                        {areas.map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="space-y-1.5">
                      <span className="text-[10px] font-bold uppercase tracking-widest text-orbit-muted">
                        Escuela
                        {schoolRequired && <RequiredMark />}
                      </span>
                      <select
                        value={form.school_id}
                        onChange={(e) =>
                          setForm((f) => ({
                            ...f,
                            school_id: e.target.value,
                            program_id: '',
                          }))
                        }
                        className={PLANTA_SELECT_CLASS}
                        required={schoolRequired}
                        disabled={!canEditPerson || lockStructure}
                      >
                        {schoolRequired ? (
                          <option value="" disabled>
                            Seleccione escuela
                          </option>
                        ) : (
                          <option value="">Sin escuela</option>
                        )}
                        {schools.map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="space-y-1.5">
                      <span className="text-[10px] font-bold uppercase tracking-widest text-orbit-muted">
                        Programa
                      </span>
                      <select
                        value={form.program_id}
                        onChange={(e) =>
                          setForm((f) => ({
                            ...f,
                            program_id: e.target.value,
                          }))
                        }
                        className={PLANTA_SELECT_CLASS}
                        disabled={!canEditPerson}
                      >
                        <option value="">Sin programa</option>
                        {programs.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="space-y-1.5">
                      <span className="text-[10px] font-bold uppercase tracking-widest text-orbit-muted">
                        Rol
                      </span>
                      <select
                        value={form.role_id}
                        onChange={(e) =>
                          setForm((f) => ({ ...f, role_id: e.target.value }))
                        }
                        className={PLANTA_SELECT_CLASS}
                        disabled={!canEditPerson || lockStructure}
                      >
                        <option value="">Sin rol</option>
                        {roles.map((r) => (
                          <option key={r.id} value={r.id}>
                            {r.name}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>
                </section>
                <ContractSection
                  required={
                    mode === 'create' &&
                    isDocenteRoleName(roles.find((r) => String(r.id) === form.role_id)?.name)
                  }
                  form={form}
                  setForm={setForm}
                  savedContract={person?.contract}
                  disabled={!canEditPerson}
                />
                {mode === 'edit' && (
                  <section className="space-y-3">
                    <h4 className="text-sm font-semibold text-orbit-text">Segundo al mando</h4>
                    <p className="text-xs text-orbit-muted">
                      Asigna las áreas o escuelas que representa. Cada área puede tener
                      varias personas. Quita una asignación para dejar de ser segundo al
                      mando de esa área.
                    </p>
                    <div className="flex flex-wrap gap-2">
                      {form.second_in_command_scopes.map((scope) => (
                        <span
                          key={scope}
                          className="flex items-center gap-2 rounded-lg border border-amber-400/40 px-2 py-1 text-xs text-orbit-text"
                        >
                          {scope}
                          <button
                            type="button"
                            disabled={!canEditPerson || saving}
                            onClick={() =>
                              setForm((f) => ({
                                ...f,
                                second_in_command_scopes: f.second_in_command_scopes.filter(
                                  (s) => s !== scope
                                ),
                              }))
                            }
                            aria-label={`Quitar segundo al mando de ${scope}`}
                          >
                            <XMarkIcon className="h-4 w-4" />
                          </button>
                        </span>
                      ))}
                    </div>
                    {!form.second_in_command_scopes.length && (
                      <p className="text-xs text-orbit-muted">Sin asignaciones</p>
                    )}
                    <div className="flex gap-2">
                      <div className="relative min-w-0 flex-1">
                        <input
                          aria-label="Área de segundo al mando"
                          value={scopeInput}
                          maxLength={200}
                          placeholder="Selecciona o escribe un área"
                          disabled={!canEditPerson || saving}
                          onFocus={() => setScopeMenuOpen(true)}
                          onBlur={() => setScopeMenuOpen(false)}
                          onChange={(e) => {
                            setScopeInput(e.target.value);
                            setScopeMenuOpen(true);
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              addScope();
                              setScopeMenuOpen(false);
                            }
                            if (e.key === 'Escape' && scopeMenuOpen) {
                              e.preventDefault();
                              e.stopPropagation();
                              setScopeMenuOpen(false);
                            }
                          }}
                          className={cn(PLANTA_SELECT_CLASS, 'w-full')}
                        />
                        {scopeMenuOpen && filteredScopeOptions.length > 0 && (
                          <div className="absolute left-0 right-0 top-full z-[230] mt-1 max-h-56 overflow-y-auto rounded-xl border border-orbit-border bg-orbit-surface p-1 shadow-2xl dark:bg-orbit-elevated">
                            {filteredScopeOptions.map((scope) => (
                              <button
                                key={scope}
                                type="button"
                                className="block w-full rounded-lg px-3 py-2 text-left text-xs font-medium text-orbit-text transition-colors hover:bg-orbit-interactive"
                                onMouseDown={(event) => event.preventDefault()}
                                onClick={() => {
                                  setScopeInput(scope);
                                  setScopeMenuOpen(false);
                                }}
                              >
                                {scope}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={addScope}
                        disabled={!canEditPerson || saving || !scopeInput.trim()}
                        className="rounded-xl bg-orbit-primary px-3 text-sm text-white disabled:opacity-50"
                      >
                        Añadir
                      </button>
                    </div>
                    <p className="text-xs text-orbit-muted">
                      Los cambios se aplican al guardar. Las asignaciones de personas
                      inactivas se conservan y vuelven a mostrarse al reactivarlas.
                    </p>
                  </section>
                )}

                {mode === 'edit' && person && (
                  <section className="space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <h4 className="text-[10px] font-bold uppercase tracking-widest text-orbit-muted">
                        Jerarquía
                      </h4>
                      {canEditPerson && canMutateOrg && (
                        <button
                          type="button"
                          onClick={onChangeManager}
                          className="text-xs font-bold text-orbit-primary hover:text-orbit-primary-hover"
                        >
                          Cambiar responsable
                        </button>
                      )}
                    </div>
                    <dl className="rounded-xl border border-orbit-border divide-y divide-orbit-border text-sm">
                      <div className="flex justify-between gap-3 px-3 py-2.5">
                        <dt className="text-orbit-muted">Responsable directo</dt>
                        <dd className="text-right font-semibold text-orbit-text">
                          {person.manager_name || 'Sin asignar'}
                        </dd>
                      </div>
                      <div className="flex justify-between gap-3 px-3 py-2.5">
                        <dt className="text-orbit-muted">Coordinador</dt>
                        <dd className="text-right text-orbit-text">
                          {hierarchy.coordinator?.name || '—'}
                        </dd>
                      </div>
                      <div className="flex justify-between gap-3 px-3 py-2.5">
                        <dt className="text-orbit-muted">Líder / LITE</dt>
                        <dd className="text-right text-orbit-text">
                          {hierarchy.leader?.name || '—'}
                        </dd>
                      </div>
                    </dl>
                  </section>
                )}

                {mode === 'edit' && teamCapable && person && (
                  <section className="space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <h4 className="text-[10px] font-bold uppercase tracking-widest text-orbit-muted">
                        Equipo a cargo
                      </h4>
                      {canEditPerson && canMutateOrg && (
                        <button
                          type="button"
                          onClick={onAssign}
                          className="inline-flex items-center gap-1 text-xs font-bold text-orbit-primary hover:text-orbit-primary-hover"
                        >
                          <PlusIcon className="h-3.5 w-3.5" />
                          Asignar colaborador
                        </button>
                      )}
                    </div>
                    {reports.length > 0 && (
                      <p className="text-sm text-orbit-text-secondary">
                        {leaderCount} líder{leaderCount === 1 ? '' : 'es'} ·{' '}
                        {reports.length - leaderCount} colaborador
                        {reports.length - leaderCount === 1 ? '' : 'es'}
                        <span className="text-orbit-muted"> directos</span>
                      </p>
                    )}
                    {reports.length === 0 ? (
                      <p className="text-sm text-orbit-muted">
                        Aún no hay personas asignadas a este responsable.
                      </p>
                    ) : (
                      <ul className="divide-y divide-orbit-border rounded-xl border border-orbit-border">
                        {reports.map((report) => (
                          <li
                            key={report.id}
                            className="flex items-center gap-3 px-3 py-2.5"
                          >
                            <span className="h-8 w-8 shrink-0 rounded-lg bg-orbit-interactive text-orbit-text-secondary flex items-center justify-center text-[11px] font-bold">
                              {personInitials(report.name)}
                            </span>
                            <span className="min-w-0 flex-1">
                              <span className="block truncate text-sm font-semibold text-orbit-text">
                                {report.name}
                              </span>
                              <span className="block truncate text-xs text-orbit-muted">
                                {report.role_name || 'Sin rol'}
                              </span>
                            </span>
                            {canEditPerson && canMutateOrg && (
                              <div className="flex shrink-0 gap-2">
                                <button
                                  type="button"
                                  onClick={() => onManageReport(report.id)}
                                  className="text-xs font-bold text-orbit-primary"
                                >
                                  Gestionar
                                </button>
                                <button
                                  type="button"
                                  onClick={() => onRemoveReport(report)}
                                  className="text-xs font-bold text-orbit-danger"
                                >
                                  Quitar
                                </button>
                              </div>
                            )}
                          </li>
                        ))}
                      </ul>
                    )}
                  </section>
                )}
              </div>
            </div>
          </div>

          {formError && (
            <p className="px-6 pt-3 text-sm text-orbit-danger font-medium lg:px-10">{formError}</p>
          )}

          <div className="flex justify-end gap-3 border-t border-orbit-border px-6 py-4 lg:px-10">
            <button
              type="button"
              onClick={onClose}
              className="glass-button-secondary px-5 py-2.5 text-sm font-bold"
            >
              Cancelar
            </button>
            {canEditPerson && (
              <button
                type="submit"
                disabled={saving}
                className={cn(
                  'glass-button-primary px-5 py-2.5 text-sm font-bold disabled:opacity-50'
                )}
              >
                {saving
                  ? mode === 'create'
                    ? 'Creando…'
                    : 'Guardando…'
                  : mode === 'create'
                    ? 'Crear'
                    : 'Guardar'}
              </button>
            )}
          </div>
        </form>
      </motion.aside>
    </motion.div>
  );
};

const CONTRACT_TYPE_LABELS: Record<string, string> = {
  F: 'Término fijo',
  I: 'Indefinido',
  L: 'Obra o labor',
};

const SCHEDULE_OPTIONS: Array<{ value: ContractSchedule; title: string; hint: string }> = [
  { value: 'full_time', title: 'Tiempo completo', hint: '42 h semanales' },
  { value: 'half_time', title: 'Medio tiempo', hint: '21 h semanales' },
];

function RequiredMark() {
  return (
    <span className="ml-1 text-orbit-danger" aria-hidden="true">
      *
    </span>
  );
}

/**
 * Contrato de la persona. La jornada define sola las horas semanales (42/21)
 * que usan Carga Académica y Balance carga. Es obligatoria al crear docentes.
 */
function ContractSection({
  required,
  form,
  setForm,
  savedContract,
  disabled,
}: {
  required: boolean;
  form: PlantaEditForm;
  setForm: React.Dispatch<React.SetStateAction<PlantaEditForm>>;
  savedContract: PlantaContract | null | undefined;
  disabled: boolean;
}) {
  const set = (patch: Partial<PlantaEditForm>) =>
    setForm((f) => ({ ...f, ...patch, contract_dirty: true }));
  const noContract = form.contract_schedule === '';
  const detailsDisabled = disabled || noContract;
  // Contrato guardado con una jornada que no se reconoce (p. ej. "0").
  const unrecognized =
    !form.contract_dirty && savedContract != null && savedContract.schedule == null;
  const typeOptions = Object.keys(CONTRACT_TYPE_LABELS);
  if (form.contract_type && !typeOptions.includes(form.contract_type)) {
    typeOptions.push(form.contract_type);
  }
  const labelClass = 'text-[10px] font-bold uppercase tracking-widest text-orbit-muted';

  return (
    <section className="space-y-3">
      <div>
        <h4 className={labelClass}>Contrato</h4>
        <p className="mt-0.5 text-xs text-orbit-muted">
          La jornada fija sola las horas de contrato en Carga Académica y Balance carga.
        </p>
      </div>

      <label className="block space-y-1.5">
        <span className={labelClass}>
          Tipo de contrato
          {required && <RequiredMark />}
        </span>
        <select
          value={form.contract_schedule}
          onChange={(e) =>
            set({ contract_schedule: e.target.value as PlantaEditForm['contract_schedule'] })
          }
          className={PLANTA_SELECT_CLASS}
          required={required}
          disabled={disabled}
        >
          {required ? (
            <option value="" disabled>
              Seleccione tipo de contrato
            </option>
          ) : (
            <option value="">Sin contrato</option>
          )}
          {SCHEDULE_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.title} · {o.hint}
            </option>
          ))}
        </select>
      </label>

      {unrecognized && (
        <p className="rounded-lg bg-orbit-warning/10 px-3 py-2 text-xs text-orbit-text-secondary">
          El contrato guardado dice «{savedContract?.work_schedule || 'sin jornada'}», que no es
          tiempo completo ni medio tiempo. Elige la jornada correcta y guarda.
        </p>
      )}

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <label className="space-y-1.5">
          <span className={labelClass}>Término del contrato</span>
          <select
            value={form.contract_type}
            onChange={(e) => set({ contract_type: e.target.value })}
            className={PLANTA_SELECT_CLASS}
            disabled={detailsDisabled}
          >
            <option value="">Sin indicar</option>
            {typeOptions.map((t) => (
              <option key={t} value={t}>
                {CONTRACT_TYPE_LABELS[t] ?? t}
              </option>
            ))}
          </select>
        </label>
        <label className="space-y-1.5">
          <span className={labelClass}>Modalidad</span>
          <select
            value={form.contract_modality}
            onChange={(e) => set({ contract_modality: e.target.value })}
            className={PLANTA_SELECT_CLASS}
            disabled={detailsDisabled}
          >
            <option value="">Sin indicar</option>
            <option value="PRESENCIAL">Presencial</option>
            <option value="VIRTUAL">Virtual</option>
          </select>
        </label>
        <label className="space-y-1.5">
          <span className={labelClass}>
            Fecha de inicio <span className="normal-case tracking-normal">(opcional)</span>
          </span>
          <input
            type="date"
            value={form.contract_start}
            max={form.contract_end || undefined}
            onChange={(e) => set({ contract_start: e.target.value })}
            className={PLANTA_SELECT_CLASS}
            disabled={detailsDisabled}
          />
        </label>
        <label className="space-y-1.5">
          <span className={labelClass}>
            Fecha de fin <span className="normal-case tracking-normal">(opcional)</span>
          </span>
          <input
            type="date"
            value={form.contract_end}
            min={form.contract_start || undefined}
            onChange={(e) => set({ contract_end: e.target.value })}
            className={PLANTA_SELECT_CLASS}
            disabled={detailsDisabled}
          />
        </label>
      </div>
    </section>
  );
}
