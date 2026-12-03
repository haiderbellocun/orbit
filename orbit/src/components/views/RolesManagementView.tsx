import React, { useEffect, useMemo, useState } from "react";
import {
  ArrowPathIcon, CheckCircleIcon, ExclamationTriangleIcon, LockClosedIcon, MagnifyingGlassIcon,
  PencilSquareIcon, PlusIcon, PowerIcon, ShieldCheckIcon, UsersIcon, XMarkIcon,
} from "@heroicons/react/24/outline";
import {
  createManagedRole, getManagedRoles, updateManagedRole, updateManagedRoleStatus,
  type ManagedRole,
} from "@/src/lib/api";

const initials = (name: string) =>
  name.split(/\s+/).filter((w) => w.length > 2).slice(0, 2).map((w) => w[0]).join("").toUpperCase() || name.slice(0, 2).toUpperCase();

const errorText = (e: unknown, fallback: string) => (e instanceof Error ? e.message : fallback);

export const RolesManagementView: React.FC = () => {
  const [roles, setRoles] = useState<ManagedRole[]>([]);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(true);
  const [editing, setEditing] = useState<ManagedRole | "new" | null>(null);
  const [confirming, setConfirming] = useState<ManagedRole | null>(null);
  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = () => {
    setLoading(true); setError(null);
    void getManagedRoles().then(setRoles)
      .catch((e: unknown) => setError(errorText(e, "No se pudieron cargar los roles")))
      .finally(() => setLoading(false));
  };
  useEffect(load, []);

  useEffect(() => {
    if (!notice) return;
    const t = window.setTimeout(() => setNotice(null), 3000);
    return () => window.clearTimeout(t);
  }, [notice]);

  useEffect(() => {
    if (!editing && !confirming) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && !saving) { setEditing(null); setConfirming(null); } };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [editing, confirming, saving]);

  const counts = useMemo(() => ({
    active: roles.filter((r) => r.is_active).length,
    inactive: roles.filter((r) => !r.is_active).length,
    inUse: roles.filter((r) => r.is_active && r.assigned_count > 0).length,
  }), [roles]);

  const visible = useMemo(() => {
    const text = query.trim().toLowerCase();
    return roles.filter((role) => role.is_active === active).filter((role) =>
      !text || [role.name, role.code, role.category, String(role.id)].some((value) =>
        String(value ?? "").toLowerCase().includes(text)
      )
    );
  }, [active, query, roles]);

  const open = (role: ManagedRole | "new") => {
    setEditing(role);
    setName(role === "new" ? "" : role.name);
    setCode(role === "new" ? "" : role.code ?? "");
    setError(null);
  };

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!name.trim()) return;
    setSaving(true); setError(null);
    try {
      const saved = editing === "new"
        ? await createManagedRole(name.trim(), code.trim())
        : editing ? await updateManagedRole(editing.id, name.trim(), code.trim()) : null;
      if (!saved) return;
      setRoles((current) => (editing === "new"
        ? [...current, saved]
        : current.map((role) => role.id === saved.id ? saved : role)
      ).sort((a, b) => a.name.localeCompare(b.name)));
      setNotice(editing === "new" ? "Rol creado" : "Rol actualizado");
      setEditing(null);
    } catch (e) {
      setError(errorText(e, "No se pudo guardar el rol"));
    } finally { setSaving(false); }
  };

  const toggle = async (role: ManagedRole) => {
    setSaving(true); setError(null);
    try {
      const saved = await updateManagedRoleStatus(role.id, !role.is_active);
      setRoles((current) => current.map((item) => item.id === saved.id ? saved : item));
      setNotice(saved.is_active ? "Rol habilitado" : "Rol inhabilitado");
      setConfirming(null);
    } catch (e) {
      setError(errorText(e, "No se pudo actualizar el estado"));
      setConfirming(null);
    } finally { setSaving(false); }
  };

  return <section className="space-y-5">
    <header className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
      <div>
        <p className="text-xs font-semibold uppercase tracking-[0.2em] text-orbit-primary">Administración</p>
        <h1 className="mt-2 font-display text-3xl font-semibold text-orbit-text">Gestión de roles</h1>
        <p className="mt-1 text-sm text-orbit-muted">Administra los nombres y códigos del catálogo institucional.</p>
      </div>
      <div className="grid grid-cols-3 gap-2 sm:w-fit">
        {[
          { label: "Total", value: roles.length, icon: ShieldCheckIcon, tone: "text-orbit-primary" },
          { label: "En uso", value: counts.inUse, icon: UsersIcon, tone: "text-sky-500" },
          { label: "Inactivos", value: counts.inactive, icon: PowerIcon, tone: "text-orbit-muted" },
        ].map(({ label, value, icon: Icon, tone }) => (
          <div key={label} className="flex items-center gap-2.5 rounded-xl border border-orbit-border bg-orbit-elevated px-3.5 py-2.5">
            <Icon className={`h-5 w-5 ${tone}`} />
            <div className="leading-tight"><p className="text-base font-semibold text-orbit-text">{loading ? "—" : value}</p><p className="text-[11px] text-orbit-muted">{label}</p></div>
          </div>
        ))}
      </div>
    </header>

    <div className="flex flex-col gap-3 md:flex-row md:items-center">
      <div className="inline-flex w-fit shrink-0 rounded-xl bg-orbit-bg-secondary p-1" role="tablist">
        {[true, false].map((value) => {
          const selected = active === value;
          return <button key={String(value)} type="button" role="tab" aria-selected={selected} onClick={() => setActive(value)}
            className={`inline-flex items-center gap-2 rounded-lg px-4 py-1.5 text-sm font-semibold transition-all duration-150 active:scale-95 ${selected ? "bg-orbit-elevated text-orbit-text shadow-sm" : "text-orbit-muted hover:text-orbit-text"}`}>
            {value ? "Activos" : "Inactivos"}
            <span className={`rounded-md px-1.5 py-0.5 text-[11px] ${selected ? "bg-orbit-primary/15 text-orbit-primary" : "bg-orbit-border/60"}`}>{value ? counts.active : counts.inactive}</span>
          </button>;
        })}
      </div>
      <div className="relative flex-1">
        <MagnifyingGlassIcon className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-orbit-muted" />
        <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Buscar por nombre, código, categoría o ID"
          className="glass-input py-2! pl-9! pr-9! focus:border-orbit-primary" />
        {query && <button type="button" onClick={() => setQuery("")} aria-label="Limpiar búsqueda"
          className="absolute right-2 top-1/2 -translate-y-1/2 rounded-md p-1 text-orbit-muted transition-colors hover:bg-orbit-bg-secondary hover:text-orbit-text"><XMarkIcon className="h-4 w-4" /></button>}
      </div>
      <button type="button" onClick={() => open("new")} className="glass-button-primary shrink-0 px-4 py-2 text-sm"><PlusIcon className="h-4 w-4" />Crear rol</button>
    </div>

    {error && !editing && <div className="flex items-start gap-2 rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-500">
      <ExclamationTriangleIcon className="mt-0.5 h-4 w-4 shrink-0" /><span className="flex-1">{error}</span>
      <button type="button" onClick={() => setError(null)} aria-label="Cerrar"><XMarkIcon className="h-4 w-4" /></button>
    </div>}

    {loading ? (
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
        {Array.from({ length: 12 }).map((_, i) => <div key={i} className="h-[132px] animate-pulse rounded-xl border border-orbit-border bg-orbit-bg-secondary" />)}
      </div>
    ) : visible.length === 0 ? (
      <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed border-orbit-border py-14 text-center">
        <ShieldCheckIcon className="h-8 w-8 text-orbit-muted" />
        <p className="text-sm text-orbit-muted">{query ? `Sin resultados para “${query}”.` : "No hay roles en esta sección."}</p>
        {roles.length === 0 && <button type="button" onClick={load} className="glass-button-secondary px-3 py-1.5 text-xs"><ArrowPathIcon className="h-4 w-4" />Reintentar</button>}
      </div>
    ) : (
      <>
        <p className="text-xs text-orbit-muted">{visible.length} {visible.length === 1 ? "rol" : "roles"}{query ? " encontrados" : ""}</p>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {visible.map((role) => {
            const locked = role.is_active && role.assigned_count > 0;
            return <article key={role.id} role="button" tabIndex={0} onClick={() => open(role)}
              onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(role); } }}
              className={`glass-card group flex cursor-pointer flex-col p-3.5 transition-all duration-150 hover:-translate-y-0.5 active:translate-y-0 active:scale-[0.99] focus-visible:outline-2 focus-visible:outline-orbit-primary ${role.is_active ? "" : "opacity-75"}`}>
              <div className="flex items-start gap-3">
                <div className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-xs font-bold transition-colors ${role.is_active ? "bg-orbit-primary/12 text-orbit-primary group-hover:bg-orbit-primary group-hover:text-white" : "bg-orbit-bg-secondary text-orbit-muted"}`}>{initials(role.name)}</div>
                <div className="min-w-0 flex-1">
                  <h3 className="line-clamp-2 text-sm font-semibold leading-snug text-orbit-text" title={role.name}>{role.name}</h3>
                  <p className="mt-0.5 truncate text-[11px] text-orbit-muted">
                    {role.code ? <span className="font-mono text-orbit-text">{role.code}</span> : "Sin código"} · ID {role.id}{role.category ? ` · ${role.category}` : ""}
                  </p>
                </div>
                <PencilSquareIcon className="h-4 w-4 shrink-0 text-orbit-muted opacity-0 transition-opacity group-hover:opacity-100" />
              </div>

              <div className="mt-auto flex items-center justify-between gap-2 pt-3">
                {role.assigned_count > 0
                  ? <span className="inline-flex items-center gap-1 rounded-md bg-sky-500/10 px-2 py-1 text-[11px] font-medium text-sky-600 dark:text-sky-400"><UsersIcon className="h-3.5 w-3.5" />{role.assigned_count} {role.assigned_count === 1 ? "persona" : "personas"}</span>
                  : <span className="inline-flex items-center gap-1 rounded-md bg-orbit-bg-secondary px-2 py-1 text-[11px] text-orbit-muted">Sin asignar</span>}
                {locked ? (
                  <span title="Tiene personas activas asignadas: reasígnalas antes de inhabilitar el rol" className="inline-flex items-center gap-1 text-[11px] text-orbit-muted"><LockClosedIcon className="h-3.5 w-3.5" />En uso</span>
                ) : (
                  <button type="button" disabled={saving}
                    onClick={(e) => { e.stopPropagation(); if (role.is_active) setConfirming(role); else void toggle(role); }}
                    className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium transition-all duration-150 active:scale-95 disabled:opacity-40 ${role.is_active
                      ? "border-orbit-border text-orbit-muted hover:border-red-500/40 hover:bg-red-500/10 hover:text-red-500"
                      : "border-emerald-500/30 text-emerald-600 hover:bg-emerald-500/10 dark:text-emerald-400"}`}>
                    <PowerIcon className="h-3.5 w-3.5" />{role.is_active ? "Inhabilitar" : "Habilitar"}
                  </button>
                )}
              </div>
            </article>;
          })}
        </div>
      </>
    )}

    {notice && <div className="fixed bottom-6 right-6 z-130 flex items-center gap-2 rounded-xl border border-emerald-500/30 bg-orbit-elevated px-4 py-3 text-sm text-orbit-text shadow-lg">
      <CheckCircleIcon className="h-5 w-5 text-emerald-500" />{notice}
    </div>}

    {confirming && <div className="fixed inset-0 z-120 flex items-center justify-center bg-black/60 p-4" onMouseDown={(e) => { if (e.target === e.currentTarget && !saving) setConfirming(null); }}>
      <div role="alertdialog" aria-modal="true" className="w-full max-w-sm rounded-2xl border border-orbit-border bg-orbit-bg-secondary p-5 shadow-2xl">
        <div className="flex h-10 w-10 items-center justify-center rounded-full bg-red-500/10"><PowerIcon className="h-5 w-5 text-red-500" /></div>
        <h2 className="mt-3 font-display text-lg font-semibold text-orbit-text">¿Inhabilitar rol?</h2>
        <p className="mt-1 text-sm text-orbit-muted"><span className="font-medium text-orbit-text">{confirming.name}</span> dejará de estar disponible. Puedes volver a habilitarlo desde la pestaña Inactivos.</p>
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" onClick={() => setConfirming(null)} disabled={saving} className="glass-button-secondary px-4 py-2 text-sm">Cancelar</button>
          <button type="button" onClick={() => void toggle(confirming)} disabled={saving} className="inline-flex items-center gap-2 rounded-[10px] bg-red-500 px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-red-600 active:scale-[0.98] disabled:opacity-50">{saving ? "Inhabilitando..." : "Inhabilitar"}</button>
        </div>
      </div>
    </div>}

    {editing && <div className="fixed inset-0 z-120 flex items-center justify-center bg-black/60 p-4" onMouseDown={(e) => { if (e.target === e.currentTarget && !saving) setEditing(null); }}>
      <div role="dialog" aria-modal="true" className="w-full max-w-lg rounded-2xl border border-orbit-border bg-orbit-bg-secondary p-5 shadow-2xl">
        <div className="flex items-start justify-between">
          <div>
            <h2 className="font-display text-xl font-semibold text-orbit-text">{editing === "new" ? "Crear rol" : "Editar rol"}</h2>
            {editing !== "new" && <p className="mt-0.5 text-xs text-orbit-muted">ID {editing.id} · {editing.assigned_count} {editing.assigned_count === 1 ? "persona activa asignada" : "personas activas asignadas"}</p>}
          </div>
          <button type="button" onClick={() => setEditing(null)} aria-label="Cerrar" className="rounded-lg p-1 text-orbit-muted transition-colors hover:bg-orbit-bg hover:text-orbit-text"><XMarkIcon className="h-5 w-5" /></button>
        </div>
        <form onSubmit={save} className="mt-5 space-y-4">
          <label className="block text-sm font-medium text-orbit-text">Nombre del rol
            <input autoFocus value={name} onChange={(e) => setName(e.target.value)} maxLength={150} className="glass-input mt-1.5 font-normal focus:border-orbit-primary" />
          </label>
          <label className="block text-sm font-medium text-orbit-text">Código <span className="font-normal text-orbit-muted">(opcional)</span>
            <input value={code} onChange={(e) => setCode(e.target.value)} maxLength={50} className="glass-input mt-1.5 font-mono font-normal focus:border-orbit-primary" />
          </label>
          {error && <p className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-500">{error}</p>}
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setEditing(null)} className="glass-button-secondary px-4 py-2.5 text-sm">Cancelar</button>
            <button type="submit" disabled={saving || !name.trim()} className="glass-button-primary px-4 py-2.5 text-sm disabled:opacity-50">{saving ? "Guardando..." : "Guardar"}</button>
          </div>
        </form>
      </div>
    </div>}
  </section>;
};
