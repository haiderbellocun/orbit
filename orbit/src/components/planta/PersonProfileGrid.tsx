import React from 'react';
import {
  BuildingOffice2Icon,
  EnvelopeIcon,
  IdentificationIcon,
  UserGroupIcon,
} from '@heroicons/react/24/outline';
import type { PlantaPerson } from '@/src/types';
import { cn } from '@/src/lib/utils';
import { displayCase } from '@/src/lib/displayText';

type Field = {
  label: string;
  value?: React.ReactNode;
  /** Texto si falta el dato; sin él, el campo vacío no se muestra. */
  missing?: string;
  href?: string;
};

type Section = {
  title: string;
  icon: React.ComponentType<React.SVGProps<SVGSVGElement>>;
  fields: Field[];
};

function hasValue(v: React.ReactNode) {
  return typeof v === 'string' ? v.trim() !== '' : v != null && v !== false;
}

function SectionBlock({ section }: { section: Section }) {
  const Icon = section.icon;
  const fields = section.fields.filter((f) => hasValue(f.value) || f.missing);
  return (
    <section className="min-w-0 bg-orbit-surface px-4 py-3.5">
      <header className="mb-3 flex items-center gap-2">
        <span className="flex h-6 w-6 items-center justify-center rounded-md bg-orbit-primary/10 text-orbit-primary">
          <Icon className="h-3.5 w-3.5" aria-hidden />
        </span>
        <h5 className="text-[10px] font-bold uppercase tracking-widest text-orbit-text-secondary">
          {section.title}
        </h5>
      </header>
      <dl className="space-y-2.5">
        {fields.map((f) => {
          const present = hasValue(f.value);
          const text = typeof f.value === 'string' ? f.value.trim() : undefined;
          return (
            <div key={f.label} className="min-w-0">
              <dt className="text-[11px] text-orbit-muted">{f.label}</dt>
              <dd className="mt-0.5 truncate text-[13px] font-medium text-orbit-text" title={text}>
                {!present ? (
                  <span className="inline-flex rounded bg-orbit-danger/10 px-1.5 py-px text-[11px] font-semibold text-orbit-danger">
                    {f.missing}
                  </span>
                ) : f.href ? (
                  <a
                    href={f.href}
                    className="text-orbit-text decoration-orbit-primary/40 underline-offset-2 hover:text-orbit-primary hover:underline"
                  >
                    {f.value}
                  </a>
                ) : (
                  f.value
                )}
              </dd>
            </div>
          );
        })}
      </dl>
    </section>
  );
}

/**
 * Ficha completa de una persona para cuando queda sola en pantalla (búsqueda
 * con pocos resultados, o una persona sin equipo a cargo). Los datos personales
 * (teléfono, correo personal, dirección, emergencia) solo se muestran a quien
 * puede gestionarla, igual que en el panel de edición.
 */
export function PersonProfileGrid({
  person,
  className,
}: {
  person: PlantaPerson;
  className?: string;
}) {
  const canSeePrivate = person.can_edit === true;
  const active = person.status === 'active';
  const eduEmail = person.edu_email?.trim();
  const email = person.email?.trim();
  const phone = person.phone?.trim();
  const emergencyPhone = person.emergency_contact_phone?.trim();
  const tel = (p?: string) => (p ? `tel:${p.replace(/[^\d+]/g, '')}` : undefined);

  const sections: Section[] = [
    {
      title: 'Identificación',
      icon: IdentificationIcon,
      fields: [
        {
          label: person.type_document ? `Documento · ${person.type_document}` : 'Documento',
          value: person.document,
          missing: 'Sin identificación',
        },
        { label: 'Cargo', value: displayCase(person.role_name), missing: 'Sin cargo' },
        {
          label: 'Estado',
          value: (
            <span
              className={cn(
                'inline-flex items-center gap-1.5 rounded-full px-2 py-px text-[11px] font-semibold',
                active ? 'bg-orbit-success/10 text-orbit-success' : 'bg-orbit-interactive text-orbit-muted'
              )}
            >
              <span
                className={cn('h-1.5 w-1.5 rounded-full', active ? 'bg-orbit-success' : 'bg-orbit-muted')}
              />
              {active ? 'Activo' : 'Inactivo'}
            </span>
          ),
        },
      ],
    },
    {
      title: 'Ubicación',
      icon: BuildingOffice2Icon,
      fields: [
        { label: 'Área', value: displayCase(person.area), missing: 'Sin área' },
        { label: 'Escuela', value: displayCase(person.school) },
        { label: 'Programa', value: displayCase(person.program) },
      ],
    },
    {
      title: 'Contacto',
      icon: EnvelopeIcon,
      fields: [
        {
          label: 'Correo CUN',
          value: eduEmail,
          href: eduEmail ? `mailto:${eduEmail}` : undefined,
          missing: 'Sin correo CUN',
        },
        ...(canSeePrivate
          ? [
              { label: 'Correo personal', value: email, href: email ? `mailto:${email}` : undefined },
              { label: 'Teléfono', value: phone, href: tel(phone) },
              { label: 'Dirección', value: person.address },
            ]
          : []),
      ],
    },
    {
      title: 'Responsable',
      icon: UserGroupIcon,
      fields: [
        {
          label: person.manager_role_name ? displayCase(person.manager_role_name) : 'Reporta a',
          value: displayCase(person.manager_name ?? ''),
          missing: 'Sin responsable',
        },
        ...(canSeePrivate
          ? [
              {
                label: person.emergency_contact_relationship
                  ? `Emergencia · ${displayCase(person.emergency_contact_relationship)}`
                  : 'Contacto de emergencia',
                value: displayCase(person.emergency_contact_name ?? ''),
              },
              { label: 'Teléfono de emergencia', value: emergencyPhone, href: tel(emergencyPhone) },
            ]
          : []),
      ],
    },
  ];

  return (
    <div
      className={cn(
        // gap-px sobre fondo de borde: líneas finas entre secciones en cualquier columna.
        'grid gap-px overflow-hidden rounded-xl border border-orbit-border bg-orbit-border sm:grid-cols-2 xl:grid-cols-4',
        className
      )}
    >
      {sections.map((s) => (
        <SectionBlock key={s.title} section={s} />
      ))}
    </div>
  );
}
