import { describe, expect, it } from 'vitest';
import {
  isValidTimeZone,
  nextCronRun,
  parseCron,
  validateCron,
} from '../src/server/cron.js';

/** Mur d'un instant UTC dans un fuseau (contrôle indépendant). */
function wall(timeZone: string, utcMs: number): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(utcMs));
}

describe('cron 5 champs + fuseau (Dots-V4)', () => {
  it('parse les formes courantes', () => {
    const every = parseCron('* * * * *');
    expect(every.minute.size).toBe(60);
    const workdays = parseCron('30 7 * * mon-fri');
    expect(workdays.minute.has(30)).toBe(true);
    expect(workdays.hour.has(7)).toBe(true);
    expect(workdays.dow.has(0)).toBe(false);
    expect(workdays.dow.has(1)).toBe(true);
    expect(parseCron('*/15 9-18 * * *').minute.has(45)).toBe(true);
    expect(parseCron('0 0 29 2 *').dom.has(29)).toBe(true);
    expect(parseCron('0 12 * * 0').dow.has(0)).toBe(true);
    expect(parseCron('0 12 * * 7').dow.has(0)).toBe(true);
    expect(parseCron('0 8 * jan,mar *').month.has(3)).toBe(true);
  });

  it('valeur + pas (5/15) = de 5 au max', () => {
    const parts = parseCron('5/15 * * * *');
    expect([...parts.minute]).toEqual([5, 20, 35, 50]);
  });

  it('rejette en français les expressions invalides', () => {
    expect(validateCron('* * * *')).not.toBeNull();
    expect(validateCron('60 * * * *')).not.toBeNull();
    expect(validateCron('*/0 * * * *')).not.toBeNull();
    expect(validateCron('0 0 32 * *')).not.toBeNull();
    expect(validateCron('0-30 * * *')).not.toBeNull();
    expect(validateCron('* * * * *')).toBeNull();
    expect(validateCron('0 22 * * 1-5')).toBeNull();
  });

  it('valide les fuseaux IANA', () => {
    expect(isValidTimeZone('Europe/Paris')).toBe(true);
    expect(isValidTimeZone('America/New_York')).toBe(true);
    expect(isValidTimeZone('Mars/Olympus')).toBe(false);
    expect(() => nextCronRun('* * * * *', 'Mars/Olympus', Date.now())).toThrow(
      /fuseau/,
    );
  });

  it('quotidien 7h30 Europe/Paris (heure d’hiver)', () => {
    // 2026-11-28 06:00 UTC = 07:00 Paris (hiver, +1).
    const from = Date.UTC(2026, 10, 28, 6, 0);
    const next = nextCronRun('30 7 * * *', 'Europe/Paris', from);
    expect(wall('Europe/Paris', next)).toBe('2026-11-28, 07:30');
  });

  it('hebdomadaire lundi 9h : saute le week-end', () => {
    // Samedi 2026-11-28 10:00 UTC.
    const from = Date.UTC(2026, 10, 28, 10, 0);
    const next = nextCronRun('0 9 * * mon', 'Europe/Paris', from);
    const d = new Date(next);
    expect(d.getUTCDay()).toBe(1);
    expect(wall('Europe/Paris', next)).toBe('2026-11-30, 09:00');
  });

  it('strictement après fromMs (pas d’échéance dans le passé)', () => {
    const from = Date.UTC(2026, 10, 28, 6, 29);
    const next = nextCronRun('30 7 * * *', 'Europe/Paris', from);
    expect(next).toBeGreaterThan(from);
    expect(wall('Europe/Paris', next)).toBe('2026-11-28, 07:30');
  });

  it('traverse le changement d’heure (octobre, Paris)', () => {
    // Passage hiver : dimanche 2026-10-25 03:00 → 02:00.
    const from = Date.UTC(2026, 9, 24, 12, 0);
    const next = nextCronRun('0 9 * * *', 'Europe/Paris', from);
    expect(wall('Europe/Paris', next)).toBe('2026-10-25, 09:00');
    // Et le lendemain reste à 9h murales malgré le décalage changé.
    const next2 = nextCronRun('0 9 * * *', 'Europe/Paris', next);
    expect(wall('Europe/Paris', next2)).toBe('2026-10-26, 09:00');
  });

  it('29 février : prochaine année bissextile', () => {
    const from = Date.UTC(2026, 0, 1);
    const next = nextCronRun('0 0 29 2 *', 'UTC', from);
    const d = new Date(next);
    expect(d.getUTCFullYear()).toBe(2028);
    expect(d.getUTCMonth()).toBe(1);
    expect(d.getUTCDate()).toBe(29);
  });
});
