import { observeCaught } from './observability.js';
/**
 * Cron minimal 5 champs + fuseau IANA (planification Dots-V4, esprit Nod).
 *
 * Formats supportés par champ : `*`, `*\/n`, `v/n`, `a-b`, `a-b/n`, listes
 * `a,b,..`, valeurs numériques ; noms courts mois (jan..dec) et jours
 * (sun..sat, 7 = dimanche).
 * Sémantique standard : jour vérifié si dom OU dow correspond (quand les deux
 * sont restreints), sinon le champ restreint décide.
 * Limite assumée : une heure murale inexistante (saut DST printanier) est
 * approchée au plus proche au lieu d'être sautée.
 */

const MONTH_NAMES: Record<string, number> = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  oct: 10,
  nov: 11,
  dec: 12,
};
const DOW_NAMES: Record<string, number> = {
  sun: 0,
  mon: 1,
  tue: 2,
  wed: 3,
  thu: 4,
  fri: 5,
  sat: 6,
};

export interface CronParts {
  minute: Set<number>;
  hour: Set<number>;
  dom: Set<number>;
  month: Set<number>;
  dow: Set<number>;
  domRestricted: boolean;
  dowRestricted: boolean;
}

function parseField(
  raw: string,
  min: number,
  max: number,
  names?: Record<string, number>,
  /** Jour-semaine : le 7 vaut dimanche (0), comme en cron standard. */
  sundaySeven?: boolean,
): Set<number> {
  const out = new Set<number>();
  const chunks = raw.split(',');
  if (!chunks.length) throw new Error('champ vide');
  for (const chunk of chunks) {
    const [range, stepRaw] = chunk.split('/');
    const step = stepRaw === undefined ? 1 : Number(stepRaw);
    if (!Number.isInteger(step) || step < 1)
      throw new Error(`pas invalide dans « ${chunk} »`);
    let from: number;
    let to: number;
    if (range === '*') {
      from = min;
      to = max;
    } else if (range.includes('-')) {
      const [a, b] = range.split('-');
      from = toNumber(a, min, max, names, sundaySeven);
      to = toNumber(b, min, max, names, sundaySeven);
      if (from > to) {
        // Repli dimanche (5-7 = ven, sam, dim) : enroule sur 0.
        if (!sundaySeven || to !== 0)
          throw new Error(`plage inversée dans « ${chunk} »`);
        for (let value = from; value <= max; value += step) out.add(value);
        out.add(0);
        continue;
      }
    } else {
      from = toNumber(range, min, max, names, sundaySeven);
      // Valeur simple + pas (5/15) = de 5 au max par pas de 15 (standard).
      to = stepRaw === undefined ? from : max;
    }
    for (let value = from; value <= to; value += step) out.add(value);
  }
  if (!out.size) throw new Error('champ vide');
  return out;
}

function toNumber(
  token: string,
  min: number,
  max: number,
  names?: Record<string, number>,
  sundaySeven?: boolean,
): number {
  const lower = token.toLowerCase();
  if (names && lower in names) return names[lower];
  // Dimanche = 0 ou 7 en cron : le 7 est replié sur 0 avant le contrôle.
  if (sundaySeven && lower === '7') return 0;
  const value = Number(token);
  if (!Number.isInteger(value) || value < min || value > max)
    throw new Error(`valeur « ${token} » hors limites (${min}-${max})`);
  return value;
}

export function parseCron(expr: string): CronParts {
  const fields = expr.trim().split(/\s+/);
  if (fields.length !== 5)
    throw new Error(
      'un cron compte exactement 5 champs (minute heure jour mois jour-semaine)',
    );
  const [minute, hour, dom, month, dow] = fields;
  return {
    minute: parseField(minute, 0, 59),
    hour: parseField(hour, 0, 23),
    dom: parseField(dom, 1, 31),
    month: parseField(month, 1, 12, MONTH_NAMES),
    dow: parseField(dow, 0, 6, DOW_NAMES, true),
    domRestricted: dom !== '*',
    dowRestricted: dow !== '*',
  };
}

/** Rend `null` si valide, sinon le message d'erreur en français. */
export function validateCron(expr: string): string | null {
  try {
    parseCron(expr);
    return null;
  } catch (cause) {
    observeCaught('cron', 'validateCron', cause);
    return cause instanceof Error ? cause.message : 'cron invalide';
  }
}

export function isValidTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone });
    return true;
  } catch (error) {
    observeCaught('cron', 'isValidTimeZone', error);
    return false;
  }
}

const wallFormatterCache = new Map<string, Intl.DateTimeFormat>();
function wallFormatter(timeZone: string): Intl.DateTimeFormat {
  const cached = wallFormatterCache.get(timeZone);
  if (cached) return cached;
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    weekday: 'short',
  });
  wallFormatterCache.set(timeZone, formatter);
  return formatter;
}

/** Décalage (ms) tel que utcMs + offset = heure murale dans le fuseau. */
function tzOffsetMs(timeZone: string, utcMs: number): number {
  const formatter = wallFormatter(timeZone);
  const parts = formatter.formatToParts(new Date(utcMs));
  const get = (type: string): number => {
    const found = parts.find((p) => p.type === type);
    return found ? Number(found.value) : 0;
  };
  const asUtc = Date.UTC(
    get('year'),
    get('month') - 1,
    get('day'),
    get('hour') % 24,
    get('minute'),
  );
  // Tronque à la minute : les secondes murales ne comptent pas.
  return asUtc - Math.floor(utcMs / 60000) * 60000;
}

/**
 * Prochaine échéance (epoch ms) STRICTEMENT après `fromMs`, dans le fuseau.
 * Avance par sauts (mois → jour → heure → minute) sur le temps mural, avec
 * point fixe sur le décalage DST à chaque palier. Plafond : 370 jours
 * (cron du 29 février inclus).
 */
export function nextCronRun(
  expr: string,
  timeZone: string,
  fromMs: number,
): number {
  if (!isValidTimeZone(timeZone))
    throw new Error(`fuseau horaire inconnu : « ${timeZone} ».`);
  const cron = parseCron(expr);
  // Départ : minute murale suivante (tronque secondes/ms).
  const offset = tzOffsetMs(timeZone, fromMs);
  let wall = Math.floor((fromMs + offset) / 60000) * 60000 + 60000;
  for (let jump = 0; jump < 370; jump += 1) {
    const d = new Date(wall);
    const month = d.getUTCMonth() + 1;
    if (!cron.month.has(month)) {
      // 1er du mois suivant, 00:00 mural.
      wall = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
      continue;
    }
    const dom = d.getUTCDate();
    const dow = d.getUTCDay();
    if (!dayMatches(cron, dom, dow)) {
      // Lendemain 00:00 mural.
      wall = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
      continue;
    }
    const hour = d.getUTCHours();
    const nextHour = [...cron.hour]
      .filter((h) => h >= hour)
      .sort((a, b) => a - b)[0];
    if (
      nextHour === undefined ||
      (nextHour === hour && !minuteAvailable(cron, d))
    ) {
      // Plus d'heure candidate aujourd'hui : lendemain 00:00 mural.
      wall = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
      continue;
    }
    if (nextHour !== hour) {
      wall = Date.UTC(
        d.getUTCFullYear(),
        d.getUTCMonth(),
        d.getUTCDate(),
        nextHour,
      );
      continue;
    }
    const minute = d.getUTCMinutes();
    const nextMinute = [...cron.minute]
      .filter((m) => m >= minute)
      .sort((a, b) => a - b)[0];
    if (nextMinute === undefined) {
      // Heure suivante candidate (ou lendemain, géré à l'itération).
      wall = Date.UTC(
        d.getUTCFullYear(),
        d.getUTCMonth(),
        d.getUTCDate(),
        hour + 1,
      );
      continue;
    }
    wall = nextMinute === minute ? wall : wall + (nextMinute - minute) * 60000;
    // Point fixe DST : convertit le mur candidat en UTC réel.
    const utc = wallToUtc(timeZone, wall);
    if (utc > fromMs) return utc;
    wall += 60000;
  }
  throw new Error('aucune échéance trouvée (plafond de recherche dépassé)');
}

/** Une minute du cron est-elle encore disponible dans cette heure murale ? */
function minuteAvailable(cron: CronParts, d: Date): boolean {
  const minute = d.getUTCMinutes();
  return [...cron.minute].some((m) => m >= minute);
}

/**
 * Mur (ms « comme si UTC ») → UTC réel, par point fixe sur le décalage
 * (les transitions DST convergent en 1-2 passes ; heures inexistantes ou
 * ambiguës résolues au plus proche).
 */
function wallToUtc(timeZone: string, wall: number): number {
  let offset = tzOffsetMs(timeZone, wall - 12 * 3600_000);
  for (let i = 0; i < 3; i += 1) {
    const utc = wall - offset;
    const next = tzOffsetMs(timeZone, utc);
    if (next === offset) return utc;
    offset = next;
  }
  return wall - offset;
}

function dayMatches(cron: CronParts, dom: number, dow: number): boolean {
  const domOk = cron.dom.has(dom);
  const dowOk = cron.dow.has(dow);
  if (cron.domRestricted && cron.dowRestricted) return domOk || dowOk;
  if (cron.domRestricted) return domOk;
  if (cron.dowRestricted) return dowOk;
  return true;
}
