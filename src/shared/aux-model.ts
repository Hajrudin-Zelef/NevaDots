/**
 * Appels annexes (résumé des notes de session, résumés de compaction) :
 * contrat partagé client ↔ serveur du réglage par Dot.
 *
 * - `null` : réglage du serveur (env `AGENT_AUX_*`) ; sans env = modèle du
 *   tour, comportement historique.
 * - `'off'` : modèle du tour pour ce Dot, même si l'env définit un modèle.
 * - `{ provider, model, reasoningEffort }` : modèle dédié, prioritaire sur
 *   l'env.
 */
export const AUX_REASONING_EFFORTS = [
  'none',
  'minimal',
  'low',
  'medium',
  'high',
] as const;
export type AuxReasoningEffort = (typeof AUX_REASONING_EFFORTS)[number];

export interface DotAuxModelChoice {
  provider: string;
  model: string;
  /** `null` = champ `reasoning_effort` non envoyé. */
  reasoningEffort: AuxReasoningEffort | null;
}

export type DotAuxModel = DotAuxModelChoice | 'off' | null;

/** `GET /aux-model` : réglage serveur (env), affiché dans les paramètres. */
export interface AuxModelServerView {
  model: string | null;
  provider: string | null;
  reasoningEffort: AuxReasoningEffort | null;
}

export function isAuxReasoningEffort(
  value: unknown,
): value is AuxReasoningEffort {
  return (
    typeof value === 'string' &&
    (AUX_REASONING_EFFORTS as readonly string[]).includes(value)
  );
}

const MAX_PROVIDER = 40;
const MAX_MODEL = 160;

function cleanId(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed && trimmed.length <= max ? trimmed : null;
}

/** Valide une valeur reçue (route, colonne SQLite) ; invalide = `undefined`. */
export function normalizeDotAuxModel(value: unknown): DotAuxModel | undefined {
  if (value === null || value === 'off') return value;
  if (!value || typeof value !== 'object' || Array.isArray(value))
    return undefined;
  const raw = value as Record<string, unknown>;
  const provider = cleanId(raw.provider, MAX_PROVIDER);
  const model = cleanId(raw.model, MAX_MODEL);
  const effort = raw.reasoningEffort ?? null;
  if (!provider || !model) return undefined;
  if (effort !== null && !isAuxReasoningEffort(effort)) return undefined;
  return { provider, model, reasoningEffort: effort };
}

/** Colonne `dots.auxModel` : NULL, `'off'` ou JSON du choix. */
export function serializeDotAuxModel(value: DotAuxModel): string | null {
  if (value === null || value === 'off') return value;
  return JSON.stringify(value);
}

/** Lecture tolérante de la colonne : valeur corrompue = réglage du serveur. */
export function parseDotAuxModel(raw: unknown): DotAuxModel {
  if (raw == null || raw === 'off') return raw === 'off' ? 'off' : null;
  if (typeof raw !== 'string') return null;
  try {
    return normalizeDotAuxModel(JSON.parse(raw)) ?? null;
  } catch {
    return null;
  }
}
