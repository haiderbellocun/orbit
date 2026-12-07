import React from 'react';
import { DocumentTextIcon } from '@heroicons/react/24/solid';
import { cn } from '@/src/lib/utils';

/**
 * Botón "Ver hoja de vida" para las tarjetas de Planta Activa. Abre el enlace
 * (Drive) en otra pestaña; si la persona no tiene cv_url no se dibuja nada.
 * Detiene el clic para no activar la tarjeta (entrar al equipo, ver en la rueda).
 */
export function CvButton({
  cvUrl,
  className,
}: {
  cvUrl?: string | null;
  className?: string;
}) {
  const href = cvUrl?.trim();
  if (!href || !/^https?:\/\//i.test(href)) return null;
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.stopPropagation()}
      title="Abrir la hoja de vida en otra pestaña"
      className={cn(
        'inline-flex w-fit items-center gap-1 rounded-md border border-orbit-primary/30 bg-orbit-primary/5 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-orbit-primary transition-colors hover:bg-orbit-primary/15 hover:text-orbit-primary-hover',
        className
      )}
    >
      <DocumentTextIcon className="h-3 w-3" />
      Ver hoja de vida
    </a>
  );
}
