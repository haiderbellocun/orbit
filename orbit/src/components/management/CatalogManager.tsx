import React, { useEffect, useMemo, useState } from "react";
import {
  ArrowPathIcon, CheckCircleIcon, ExclamationTriangleIcon, LockClosedIcon, MagnifyingGlassIcon,
  PencilSquareIcon, PlusIcon, PowerIcon, UsersIcon, XMarkIcon,
} from "@heroicons/react/24/outline";

/** Registro mínimo que administra la vista Gestión (roles, áreas, programas). */
export type CatalogEntity = {
  id: number;
  code: string | null;
  name: string;
  is_active: boolean;
  assigned_count: number;
};

export type CatalogDraft = { name: string; code: string; parentId: number | null };

export type CatalogManagerConfig<T extends CatalogEntity> = {
  /** Sustantivo en singular/plural, en minúscula ("rol", "área"...). */
  singular: string;
  plural: string;
  /** Género gramatical para "creado/creada", "Activos/Activas", etc. */
  feminine?: boolean;
  icon: React.ComponentType<React.SVGProps<SVGSVGElement>>;
  /** Tercera métrica del encabezado (además de Total e Inactivos). */
  stat?: { label: string; value: (items: T[]) => number; icon: React.ComponentType<React.SVGProps<SVGSVGElement>> };
  /** Texto secundario de la tarjeta (categoría, escuela, n.º de escuelas...). */
  meta?: (item: T) => string | null;
  /** Selector obligatorio de un padre (p. ej. la escuela de un programa). */
  parent?: {
    label: string;
    placeholder: string;
    options: { id: number; name: string }[];
    value: (item: T) => number | null;
    /** Valor preseleccionado al crear. */
    defaultValue?: number | null;
  };
  /** Debe ser estable (no recrearse en cada render): se usa como dependencia. */
  load: () => Promise<T[]>;
  /** Si tras guardar el registro deja de pertenecer a esta lista, se retira. */
  belongs?: (item: T) => boolean;
  create: (draft: CatalogDraft) => Promise<T>;
  update: (id: number, draft: CatalogDraft) => Promise<T>;
  setStatus: (id: number, isActive: boolean) => Promise<T>;
};

const initials = (name: string) =>
  name.split(/\s+/).filter((w) => w.length > 2).slice(0, 2).map((w) => w[0]).join("").toUpperCase() || name.slice(0, 2).toUpperCase();

const errorText = (e: unknown, fallback: string) => (e instanceof Error ? e.message : fallback);
const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export function CatalogManager<T extends CatalogEntity>({ config }: { config: CatalogManagerConfig<T> }) {
  const { singular, plural, feminine, icon: EntityIcon, parent } = config;
  const g = (m: string, f: string) => (feminine ? f : m);
  const Singular = capitalize(singular);

  const [items, setItems] = useState<T[]>([]);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(true);
  const [editing, setEditing] = useState<T | "new" | null>(null);
  const [confirming, setConfirming] = useState<T | null>(null);
  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  const [parentId, setParentId] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = () => {
    setLoading(true); setError(null);
    void config.load().then(setItems)
      .catch((e: unknown) => setError(errorText(e, `No se pudieron cargar ${g("los", "las")} ${plural}`)))
      .finally(() => setLoading(false));
  };
  useEffect(load, [config.load]);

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
    active: items.filter((r) => r.is_active).length,
    inactive: items.filter((r) => !r.is_active).length,
  }), [items]);

  const visible = useMemo(() => {
    const text = query.trim().toLowerCase();
    return items.filter((item) => item.is_active === active).filter((item) =>
      !text || [item.name, item.code, config.meta?.(item), String(item.id)].some((value) =>
        String(value ?? "").toLowerCase().includes(text)
      )
    );
  }, [active, query, items, config]);

  const open = (item: T | "new") => {
    setEditing(item);
    setName(item === "new" ? "" : item.name);
    setCode(item === "new" ? "" : item.code ?? "");
    setParentId(!parent ? null : item === "new" ? parent.defaultValue ?? null : parent.value(item));
    setError(null);
  };

  const canSave = name.trim() !== "" && (!parent || parentId != null);

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!canSave || !editing) return;
    setSaving(true); setError(null);
    const draft: CatalogDraft = { name: name.trim(), code: code.trim(), parentId };
    try {
      const saved = editing === "new" ? await config.create(draft) : await config.update(editing.id, draft);
      setItems((current) => (editing === "new"
        ? [...current, saved]
        : current.map((item) => item.id === saved.id ? saved : item)
      ).filter((item) => !config.belongs || config.belongs(item))
        .sort((a, b) => a.name.localeCompare(b.name)));
      setNotice(`${Singular} ${editing === "new" ? g("creado", "creada") : g("actualizado", "actualizada")}`);
      setEditing(null);
    } catch (e) {
      setError(errorText(e, `No se pudo guardar ${g("el", "la")} ${singular}`));
    } finally { setSaving(false); }
  };

  const toggle = async (item: T) => {
    setSaving(true); setError(null);
    try {
      const saved = await config.setStatus(item.id, !item.is_active);
      setItems((current) => current.map((x) => x.id === saved.id ? saved : x));
      setNotice(`${Singular} ${saved.is_active ? g("habilitado", "habilitada") : g("inhabilitado", "inhabilitada")}`);
      setConfirming(null);
    } catch (e) {
      setError(errorText(e, "No se pudo actualizar el estado"));
      setConfirming(null);
    } finally { setSaving(false); }
  };

  const stats = [
    { label: "Total", value: items.length, icon: EntityIcon, tone: "text-orbit-primary" },
    ...(config.stat ? [{ label: config.stat.label, value: config.stat.value(items), icon: config.stat.icon, tone: "text-sky-500" }] : []),
    { label: g("Inactivos", "Inactivas"), value: counts.inactive, icon: PowerIcon, tone: "text-orbit-muted" },
  ];

  return <div className="space-y-5">
    <div className="flex flex-col gap-3 md:flex-row md:items-center">
      <div className="inline-flex w-fit shrink-0 rounded-xl bg-orbit-bg-secondary p-1" role="tablist">
        {[true, false].map((value) => {
          const selected = active === value;
          return <button key={String(value)} type="button" role="tab" aria-selected={selected} onClick={() => setActive(value)}
            className={`inline-flex items-center gap-2 rounded-lg px-4 py-1.5 text-sm font-semibold transition-all duration-150 active:scale-95 ${selected ? "bg-orbit-elevated text-orbit-text shadow-sm" : "text-orbit-muted hover:text-orbit-text"}`}>
            {value ? g("Activos", "Activas") : g("Inactivos", "Inactivas")}
            <span className={`rounded-md px-1.5 py-0.5 text-[11px] ${selected ? "bg-orbit-primary/15 text-orbit-primary" : "bg-orbit-border/60"}`}>{value ? counts.active : counts.inactive}</span>
          </button>;
        })}
      </div>
      <div className="relative flex-1">
        <MagnifyingGlassIcon className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-orbit-muted" />
        <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={`Buscar ${plural} por nombre, código o ID`}
          className="glass-input py-2! pl-9! pr-9! focus:border-orbit-primary" />
        {query && <button type="button" onClick={() => setQuery("")} aria-label="Limpiar búsqueda"
          className="absolute right-2 top-1/2 -translate-y-1/2 rounded-md p-1 text-orbit-muted transition-colors hover:bg-orbit-bg-secondary hover:text-orbit-text"><XMarkIcon className="h-4 w-4" /></button>}
      </div>
      <div className="hidden shrink-0 gap-2 xl:flex">
        {stats.map(({ label, value, icon: Icon, tone }) => (
          <div key={label} title={label} className="flex items-center gap-2 rounded-xl border border-orbit-border bg-orbit-elevated px-3 py-1.5">
            <Icon className={`h-4 w-4 ${tone}`} />
            <span className="text-sm font-semibold text-orbit-text">{loading ? "—" : value}</span>
            <span className="text-[11px] text-orbit-muted">{label}</span>
          </div>
        ))}
      </div>
      <button type="button" onClick={() => open("new")} className="glass-button-primary shrink-0 px-4 py-2 text-sm"><PlusIcon className="h-4 w-4" />Crear {singular}</button>
    </div>

    {error && !editing && <div className="flex items-start gap-2 rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-500">
      <ExclamationTriangleIcon className="mt-0.5 h-4 w-4 shrink-0" /><span className="flex-1">{error}</span>
      <button type="button" onClick={() => setError(null)} aria-label="Cerrar"><XMarkIcon className="h-4 w-4" /></button>
    </div>}

    {loading ? (
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
        {Array.from({ length: 12 }).map((_, i) => <div key={i} className="h-33 animate-pulse rounded-xl border border-orbit-border bg-orbit-bg-secondary" />)}
      </div>
    ) : visible.length === 0 ? (
      <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed border-orbit-border py-14 text-center">
        <EntityIcon className="h-8 w-8 text-orbit-muted" />
        <p className="text-sm text-orbit-muted">{query ? `Sin resultados para “${query}”.` : `No hay ${plural} en esta sección.`}</p>
        {items.length === 0 && <button type="button" onClick={load} className="glass-button-secondary px-3 py-1.5 text-xs"><ArrowPathIcon className="h-4 w-4" />Reintentar</button>}
      </div>
    ) : (
      <>
        <p className="text-xs text-orbit-muted">{visible.length} {visible.length === 1 ? singular : plural}{query ? ` ${g("encontrados", "encontradas")}` : ""}</p>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {visible.map((item) => {
            const locked = item.is_active && item.assigned_count > 0;
            const meta = config.meta?.(item);
            return <article key={item.id} role="button" tabIndex={0} onClick={() => open(item)}
              onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(item); } }}
              className={`glass-card group flex cursor-pointer flex-col p-3.5 transition-all duration-150 hover:-translate-y-0.5 active:translate-y-0 active:scale-[0.99] focus-visible:outline-2 focus-visible:outline-orbit-primary ${item.is_active ? "" : "opacity-75"}`}>
              <div className="flex items-start gap-3">
                <div className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-xs font-bold transition-colors ${item.is_active ? "bg-orbit-primary/12 text-orbit-primary group-hover:bg-orbit-primary group-hover:text-white" : "bg-orbit-bg-secondary text-orbit-muted"}`}>{initials(item.name)}</div>
                <div className="min-w-0 flex-1">
                  <h3 className="line-clamp-2 text-sm font-semibold leading-snug text-orbit-text" title={item.name}>{item.name}</h3>
                  <p className="mt-0.5 truncate text-[11px] text-orbit-muted" title={meta ?? undefined}>
                    {item.code ? <span className="font-mono text-orbit-text">{item.code}</span> : "Sin código"} · ID {item.id}{meta ? ` · ${meta}` : ""}
                  </p>
                </div>
                <PencilSquareIcon className="h-4 w-4 shrink-0 text-orbit-muted opacity-0 transition-opacity group-hover:opacity-100" />
              </div>

              <div className="mt-auto flex items-center justify-between gap-2 pt-3">
                {item.assigned_count > 0
                  ? <span className="inline-flex items-center gap-1 rounded-md bg-sky-500/10 px-2 py-1 text-[11px] font-medium text-sky-600 dark:text-sky-400"><UsersIcon className="h-3.5 w-3.5" />{item.assigned_count} {item.assigned_count === 1 ? "persona" : "personas"}</span>
                  : <span className="inline-flex items-center gap-1 rounded-md bg-orbit-bg-secondary px-2 py-1 text-[11px] text-orbit-muted">Sin asignar</span>}
                {locked ? (
                  <span title={`Tiene personas activas asignadas: reasígnalas antes de inhabilitar ${g("el", "la")} ${singular}`} className="inline-flex items-center gap-1 text-[11px] text-orbit-muted"><LockClosedIcon className="h-3.5 w-3.5" />En uso</span>
                ) : (
                  <button type="button" disabled={saving}
                    onClick={(e) => { e.stopPropagation(); if (item.is_active) setConfirming(item); else void toggle(item); }}
                    className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium transition-all duration-150 active:scale-95 disabled:opacity-40 ${item.is_active
                      ? "border-orbit-border text-orbit-muted hover:border-red-500/40 hover:bg-red-500/10 hover:text-red-500"
                      : "border-emerald-500/30 text-emerald-600 hover:bg-emerald-500/10 dark:text-emerald-400"}`}>
                    <PowerIcon className="h-3.5 w-3.5" />{item.is_active ? "Inhabilitar" : "Habilitar"}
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
        <h2 className="mt-3 font-display text-lg font-semibold text-orbit-text">¿Inhabilitar {singular}?</h2>
        <p className="mt-1 text-sm text-orbit-muted"><span className="font-medium text-orbit-text">{confirming.name}</span> dejará de estar disponible. Puedes volver a {g("habilitarlo", "habilitarla")} desde la pestaña {g("Inactivos", "Inactivas")}.</p>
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
            <h2 className="font-display text-xl font-semibold text-orbit-text">{editing === "new" ? `Crear ${singular}` : `Editar ${singular}`}</h2>
            {editing !== "new" && <p className="mt-0.5 text-xs text-orbit-muted">ID {editing.id} · {editing.assigned_count} {editing.assigned_count === 1 ? "persona activa asignada" : "personas activas asignadas"}</p>}
          </div>
          <button type="button" onClick={() => setEditing(null)} aria-label="Cerrar" className="rounded-lg p-1 text-orbit-muted transition-colors hover:bg-orbit-bg hover:text-orbit-text"><XMarkIcon className="h-5 w-5" /></button>
        </div>
        <form onSubmit={save} className="mt-5 space-y-4">
          <label className="block text-sm font-medium text-orbit-text">Nombre {g("del", "de la")} {singular}
            <input autoFocus value={name} onChange={(e) => setName(e.target.value)} maxLength={150} className="glass-input mt-1.5 font-normal focus:border-orbit-primary" />
          </label>
          {parent && <label className="block text-sm font-medium text-orbit-text">{parent.label}
            <select value={parentId ?? ""} onChange={(e) => setParentId(e.target.value ? Number(e.target.value) : null)}
              className="glass-input mt-1.5 font-normal focus:border-orbit-primary">
              <option value="">{parent.placeholder}</option>
              {parent.options.map((option) => <option key={option.id} value={option.id}>{option.name}</option>)}
            </select>
          </label>}
          <label className="block text-sm font-medium text-orbit-text">Código <span className="font-normal text-orbit-muted">(opcional)</span>
            <input value={code} onChange={(e) => setCode(e.target.value)} maxLength={50} className="glass-input mt-1.5 font-mono font-normal focus:border-orbit-primary" />
          </label>
          {error && <p className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-500">{error}</p>}
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setEditing(null)} className="glass-button-secondary px-4 py-2.5 text-sm">Cancelar</button>
            <button type="submit" disabled={saving || !canSave} className="glass-button-primary px-4 py-2.5 text-sm disabled:opacity-50">{saving ? "Guardando..." : "Guardar"}</button>
          </div>
        </form>
      </div>
    </div>}
  </div>;
}
