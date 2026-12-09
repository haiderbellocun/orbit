import React, { useEffect, useMemo, useState } from "react";
import {
  BookOpenIcon, MapIcon, ShieldCheckIcon, UsersIcon,
} from "@heroicons/react/24/outline";
import {
  createManagedArea, createManagedProgram, createManagedRole, getCatalogSchools, getManagedAreas,
  getManagedPrograms, getManagedRoles, updateManagedArea, updateManagedAreaStatus, updateManagedProgram,
  updateManagedProgramStatus, updateManagedRole, updateManagedRoleStatus,
  type CatalogSchool, type ManagedArea, type ManagedProgram, type ManagedRole, type ProgramKind,
} from "@/src/lib/api";
import { CatalogManager, type CatalogManagerConfig } from "../management/CatalogManager";

type Section = "roles" | "areas" | "programs";

const inUse = (items: { is_active: boolean; assigned_count: number }[]) =>
  items.filter((item) => item.is_active && item.assigned_count > 0).length;

const inUseStat = { label: "En uso", value: inUse, icon: UsersIcon };

const ROLES: CatalogManagerConfig<ManagedRole> = {
  singular: "rol",
  plural: "roles",
  icon: ShieldCheckIcon,
  stat: inUseStat,
  meta: (role) => role.category,
  load: getManagedRoles,
  create: ({ name, code }) => createManagedRole(name, code),
  update: (id, { name, code }) => updateManagedRole(id, name, code),
  setStatus: updateManagedRoleStatus,
};

const AREAS: CatalogManagerConfig<ManagedArea> = {
  singular: "área",
  plural: "áreas",
  feminine: true,
  icon: MapIcon,
  stat: inUseStat,
  meta: (area) => `${area.school_count} ${area.school_count === 1 ? "escuela" : "escuelas"}`,
  load: getManagedAreas,
  create: ({ name, code }) => createManagedArea({ name, code }),
  update: (id, { name, code }) => updateManagedArea(id, { name, code }),
  setStatus: updateManagedAreaStatus,
};

const PROGRAM_KINDS: { id: ProgramKind; label: string }[] = [
  { id: "pregrado", label: "Pregrado" },
  { id: "especializacion", label: "Especialización" },
];

const isSpecializationSchool = (school: CatalogSchool) => /^ESPECIALIZ/i.test(school.name.trim());

// Estables a nivel de módulo: CatalogManager recarga cuando cambia `load`.
const loadProgramsByKind: Record<ProgramKind, () => Promise<ManagedProgram[]>> = {
  pregrado: () => getManagedPrograms().then((ps) => ps.filter((p) => p.kind === "pregrado")),
  especializacion: () => getManagedPrograms().then((ps) => ps.filter((p) => p.kind === "especializacion")),
};

const SECTIONS: { id: Section; label: string; icon: React.ComponentType<React.SVGProps<SVGSVGElement>>; description: string }[] = [
  { id: "roles", label: "Roles", icon: ShieldCheckIcon, description: "Nombres y códigos de los roles del catálogo institucional." },
  { id: "areas", label: "Áreas", icon: MapIcon, description: "Áreas a las que se asignan escuelas y personas." },
  { id: "programs", label: "Programas", icon: BookOpenIcon, description: "Programas de pregrado y especializaciones, con la escuela a la que pertenecen." },
];

export const ManagementView: React.FC = () => {
  const [section, setSection] = useState<Section>("roles");
  const [schools, setSchools] = useState<CatalogSchool[]>([]);
  const [programKind, setProgramKind] = useState<ProgramKind>("pregrado");

  useEffect(() => {
    if (section !== "programs" || schools.length > 0) return;
    void getCatalogSchools().then(setSchools).catch(() => setSchools([]));
  }, [section, schools.length]);

  const programs = useMemo<CatalogManagerConfig<ManagedProgram>>(() => {
    const specialization = programKind === "especializacion";
    const options = schools.filter((school) => isSpecializationSchool(school) === specialization);
    const noun = specialization ? "especialización" : "programa de pregrado";
    return {
      singular: noun,
      plural: specialization ? "especializaciones" : "programas de pregrado",
      feminine: specialization,
      icon: BookOpenIcon,
      stat: inUseStat,
      meta: (program) => program.school_name,
      parent: {
        label: "Escuela",
        placeholder: schools.length ? "Selecciona la escuela" : "Cargando escuelas...",
        options,
        value: (program) => program.school_id,
        defaultValue: options.length === 1 ? options[0].id : null,
      },
      load: loadProgramsByKind[programKind],
      belongs: (program) => program.kind === programKind,
      create: ({ name, code, parentId }) => createManagedProgram({ name, code, school_id: parentId ?? 0 }),
      update: (id, { name, code, parentId }) => updateManagedProgram(id, { name, code, school_id: parentId ?? 0 }),
      setStatus: updateManagedProgramStatus,
    };
  }, [schools, programKind]);

  const current = SECTIONS.find((s) => s.id === section) ?? SECTIONS[0];

  return <section className="space-y-5">
    <header className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
      <div>
        <p className="text-xs font-semibold uppercase tracking-[0.2em] text-orbit-primary">Administración</p>
        <h1 className="mt-2 font-display text-3xl font-semibold text-orbit-text">Gestión</h1>
        <p className="mt-1 text-sm text-orbit-muted">{current.description}</p>
      </div>
      <nav className="inline-flex w-fit rounded-xl border border-orbit-border bg-orbit-elevated p-1" role="tablist" aria-label="Catálogo">
        {SECTIONS.map(({ id, label, icon: Icon }) => {
          const selected = section === id;
          return <button key={id} type="button" role="tab" aria-selected={selected} onClick={() => setSection(id)}
            className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-semibold transition-all duration-150 active:scale-95 ${selected ? "bg-orbit-primary text-white shadow-sm" : "text-orbit-muted hover:bg-orbit-bg-secondary hover:text-orbit-text"}`}>
            <Icon className="h-4 w-4" />{label}
          </button>;
        })}
      </nav>
    </header>

    {section === "roles" && <CatalogManager key="roles" config={ROLES} />}
    {section === "areas" && <CatalogManager key="areas" config={AREAS} />}
    {section === "programs" && <>
      <div className="flex items-center gap-1 border-b border-orbit-border" role="tablist" aria-label="Nivel del programa">
        {PROGRAM_KINDS.map(({ id, label }) => {
          const selected = programKind === id;
          return <button key={id} type="button" role="tab" aria-selected={selected} onClick={() => setProgramKind(id)}
            className={`-mb-px border-b-2 px-4 py-2 text-sm font-semibold transition-colors ${selected ? "border-orbit-primary text-orbit-primary" : "border-transparent text-orbit-muted hover:text-orbit-text"}`}>
            {label}
          </button>;
        })}
      </div>
      <CatalogManager key={`programs-${programKind}`} config={programs} />
    </>}
  </section>;
};
