/**
 * Liens sûrs pour le rendu : le contenu Markdown vient du modèle, il ne
 * doit jamais produire un lien exécutable ou trompeur. Seuls passent :
 * - les liens internes vers les Spaces (`/#/spaces/...`, gérés par
 *   l'application, jamais un nouvel onglet) ;
 * - les téléchargements same-origin `/api/attachments/<uuid>/content`
 *   (option `?download=1`) produits par `generate_file` /
 *   `computer_files_send` — sinon les liens de fichiers du Dot sont
 *   rendus en texte brut (feedback F1) ;
 * - les schémas `http:`, `https:` et `mailto:`.
 * Tout le reste (javascript:, data:, vbscript:, malformé, relatif, …)
 * est neutralisé : le texte reste affiché, sans lien cliquable.
 * La CSP bloque déjà `javascript:` en pratique ; ceci est la défense
 * en profondeur côté rendu (et couvre `data:text/html`, que la CSP
 * ne bloque pas).
 *
 * Sont aussi neutralisés les hôtes du viewer corpus interne
 * (`INTERNAL_VIEWER_HOSTS`) : ses liens signés (`/c/<token>`) serviraient
 * le brut des chunks sans auth. Le modèle ne reçoit déjà aucune URL
 * corpus, mais si un tel lien apparaissait dans une réponse, il serait
 * rendu en texte brut (fail-closed 2026-12-06).
 */

const ALLOWED_PROTOCOLS = new Set(['http:', 'https:', 'mailto:']);

/**
 * Hôtes du viewer corpus interne : leurs liens signés exposeraient le brut
 * des chunks sans auth — jamais cliquables dans le rendu.
 */
const INTERNAL_VIEWER_HOSTS = new Set(['nws.neva-ci.pro']);

/** Téléchargement same-origin : `/api/attachments/<uuid>/content[?download=1]`. */
const ATTACHMENT_HREF_RE =
  /^\/api\/attachments\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/content(?:\?download=1)?$/i;

/** Href nettoyé, ou null si le lien doit être neutralisé. */
export function safeHref(href: string | undefined): string | null {
  if (!href) return null;
  const trimmed = href.trim();
  if (trimmed.startsWith('/#/spaces/')) return trimmed;
  // Le modèle omet parfois le slash initial (`api/attachments/...`) : on
  // normalise vers la forme absolue avant la validation stricte, sans
  // jamais autoriser de traversée de répertoire. Sans ça le lien de
  // fichier est neutralisé et rendu en texte brut (F1bis).
  if (!trimmed.includes('..')) {
    const candidate = trimmed.startsWith('/')
      ? trimmed
      : `/${trimmed.replace(/^\.\//, '')}`;
    if (ATTACHMENT_HREF_RE.test(candidate)) return candidate;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (!ALLOWED_PROTOCOLS.has(parsed.protocol)) return null;
  // Viewer corpus interne : neutralisé même en http(s) (fail-closed).
  const host = parsed.hostname.toLowerCase().replace(/\.$/, '');
  if (INTERNAL_VIEWER_HOSTS.has(host)) return null;
  return trimmed;
}

/** Hostname d'une URL, ou null si malformée (ne jette jamais). */
export function safeHostname(url: string | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).hostname;
  } catch {
    return null;
  }
}

/** Hôte d'une URL (avec port), ou null si malformée (ne jette jamais). */
export function safeHost(url: string | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).host;
  } catch {
    return null;
  }
}
