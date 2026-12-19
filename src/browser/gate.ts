/**
 * Limite le nombre de Chromium lancés en même temps par le service navigateur,
 * avec une file d'attente bornée : une requête en trop attend son tour au lieu
 * d'être refusée tout de suite (ancien comportement : 1 seule, 429 immédiat).
 */
export type Release = () => void;

export class BrowserGate {
  private active = 0;
  private readonly waiters: Array<() => void> = [];

  constructor(
    readonly concurrency: number,
    readonly queueMax: number,
    readonly waitMs: number,
  ) {
    if (!Number.isInteger(concurrency) || concurrency < 1)
      throw new Error('BrowserGate concurrency must be an integer >= 1.');
  }

  get running(): number {
    return this.active;
  }

  get queued(): number {
    return this.waiters.length;
  }

  /** Release à appeler une fois, ou null si file pleine, attente expirée ou
   * requête annulée (le créneau n'est alors jamais pris). */
  acquire(signal?: AbortSignal): Promise<Release | null> {
    if (signal?.aborted) return Promise.resolve(null);
    if (this.active < this.concurrency) {
      this.active++;
      return Promise.resolve(this.releaser());
    }
    if (this.waiters.length >= this.queueMax || this.waitMs <= 0)
      return Promise.resolve(null);
    return new Promise((resolve) => {
      const waiters = this.waiters;
      const drop = () => {
        const index = waiters.indexOf(grant);
        if (index >= 0) waiters.splice(index, 1);
        clearTimeout(timer);
        resolve(null);
      };
      const grant = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', drop);
        resolve(this.releaser());
      };
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', drop);
        drop();
      }, this.waitMs);
      signal?.addEventListener('abort', drop, { once: true });
      waiters.push(grant);
    });
  }

  private releaser(): Release {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      // Le créneau passe directement au suivant : `active` ne bouge pas.
      const next = this.waiters.shift();
      if (next) next();
      else this.active--;
    };
  }
}

/** Entier d'environnement borné ; valeur absente ou invalide → défaut. */
export function envInt(
  value: string | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  if (value === undefined || value.trim() === '') return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}
