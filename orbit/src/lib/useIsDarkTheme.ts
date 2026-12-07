import { useSyncExternalStore } from 'react';

/*
 * Un solo MutationObserver para toda la app: muchas tarjetas leen el tema a la
 * vez y no conviene que cada una observe <html> por su cuenta.
 */
const listeners = new Set<() => void>();
let observer: MutationObserver | null = null;

function read(): boolean {
  return (
    typeof document !== 'undefined' &&
    document.documentElement.getAttribute('data-theme') === 'dark'
  );
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (!observer && typeof document !== 'undefined') {
    observer = new MutationObserver(() => listeners.forEach((l) => l()));
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    });
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      observer?.disconnect();
      observer = null;
    }
  };
}

/** true cuando Orbit está en tema oscuro (`data-theme="dark"` en <html>). */
export function useIsDarkTheme(): boolean {
  return useSyncExternalStore(subscribe, read, () => false);
}
