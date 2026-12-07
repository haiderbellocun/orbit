import React, { useState } from 'react';
import { cn } from '@/src/lib/utils';
import { personInitials } from '@/src/lib/roleHierarchy';

type Tone = { accent: string; soft: string };

/**
 * Foto de la persona (la de Organigrama: Google o subida a mano). Si no tiene,
 * o la imagen no carga, muestra sus iniciales con el color de la tarjeta.
 * El tamaño y el redondeo los da `className`.
 */
export function PersonAvatar({
  person,
  tone,
  className,
}: {
  person: { name: string; photo_url?: string | null };
  tone?: Tone;
  className?: string;
}) {
  const url = person.photo_url?.trim() || '';
  const [failed, setFailed] = useState<string | null>(null);
  const showPhoto = url !== '' && failed !== url;

  return (
    <div
      className={cn(
        'flex shrink-0 select-none items-center justify-center overflow-hidden font-bold',
        !tone && !showPhoto && 'bg-orbit-interactive text-orbit-muted',
        className
      )}
      style={
        showPhoto
          ? { backgroundColor: 'var(--orbit-interactive)' }
          : tone
            ? { backgroundColor: tone.soft, color: tone.accent }
            : undefined
      }
    >
      {showPhoto ? (
        <img
          src={url}
          alt=""
          loading="lazy"
          decoding="async"
          // Las fotos de Google (lh3.googleusercontent.com) responden 403 si
          // llevan Referer de otro dominio.
          referrerPolicy="no-referrer"
          onError={() => setFailed(url)}
          className="h-full w-full object-cover"
        />
      ) : (
        <span aria-hidden>{personInitials(person.name)}</span>
      )}
    </div>
  );
}
