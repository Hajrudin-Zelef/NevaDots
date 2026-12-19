/**
 * Heuristique déterministe du mode Défaut (auto) : choisit un niveau de
 * raisonnement d'après la requête, sans appel modèle supplémentaire.
 *
 * Règles (documentées, testées dans tests/reasoning-effort.test.ts) :
 * - vide ou salutation/merci isolé → `none` (pas de réflexion à facturer) ;
 * - code, > 1500 car., tâche lourde (refactor, architecture, audit,
 *   migration, preuve, récursion, concurrence) ou demande explicite de
 *   réflexion (« réfléchis bien », « en profondeur », « think hard ») → `high` ;
 * - mot-clé de diagnostic courant (bug, erreur, crash, debug, SQL, regex,
 *   plan d'action, perf, sécu…) → `high` seulement si le message fait
 *   au moins 300 car. ; plus court et sans code → `medium` (lot tokens 7 :
 *   « j'ai une erreur 500 » ne justifie pas le tarif high) ;
 * - très long (> 4000 car.) + code + architecture/audit/migration →
 *   `max` (seul cas où l'auto sort des niveaux courants) ;
 * - question courte (< 300 car., se termine par ?) ou < 120 car. → `low` ;
 * - sinon `medium`.
 *
 * L'auto n'est pas tenu au natif affiché dans le sélecteur : la valeur
 * part telle quelle en `reasoning_effort`, LiteLLM la transmet ou
 * l'ignore proprement selon le modèle.
 */
export type AutoEffort = 'none' | 'low' | 'medium' | 'high' | 'max';

const TRIVIAL_RE =
  /^(bonjour|salut|coucou|hello|hi|bonsoir|merci|thanks|ok|oui|non|ça va|au revoir|à bientôt)[?!.…\s]*$/i;
const HAS_CODE_RE =
  /```|diff --git|Traceback|Error:|at\s+[\w$.]+\s*\(|SELECT\s+.*FROM|function\s+\w+\s*\(|def\s+\w+\s*\(|class\s+\w+|<\/?[a-z][^>]*>/i;
/** Tâche lourde par nature : high même en une ligne. */
const HEAVY_RE =
  /refactor|architect|audit|migration|preuve|démontr|récursion|concurren|race condition/i;
/** Diagnostic courant : high seulement avec du code ou un message étoffé. */
const COMMON_RE =
  /bug|erreur|crash|plantage|plan d['’]action|debug|sql|regex|optimis|performance|sécurité|faille|vulnérabilité|dette technique/i;
const DEEP_ASK_RE =
  /réfléchis (bien|à fond|en profondeur)|en profondeur|approfondi|think (hard|deeply)/i;
const HUGE_REFACTOR_RE = /architect|audit|migration|refactor/i;
/** En dessous, un mot-clé courant seul ne vaut que `medium`. */
const SHORT_CHARS = 300;

export function pickAutoReasoningEffort(text: string): AutoEffort {
  const t = text.trim();
  if (!t) return 'none';
  if (t.length < 60 && TRIVIAL_RE.test(t)) return 'none';
  const hasCode = HAS_CODE_RE.test(t);
  if (t.length > 4000 && hasCode && HUGE_REFACTOR_RE.test(t)) return 'max';
  if (hasCode || t.length > 1500 || HEAVY_RE.test(t) || DEEP_ASK_RE.test(t))
    return 'high';
  if (COMMON_RE.test(t)) return t.length >= SHORT_CHARS ? 'high' : 'medium';
  if ((/\?\s*$/.test(t) && t.length < 300) || t.length < 120) return 'low';
  return 'medium';
}
