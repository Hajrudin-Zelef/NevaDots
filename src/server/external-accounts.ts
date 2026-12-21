import { observeCaught } from './observability.js';
import { Hono } from 'hono';
import type { Context } from 'hono';
import type { AppVariables } from './request-context.js';
import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import { connect as tcpConnect } from 'node:net';
import {
  decryptSecret,
  encryptSecret,
  type SecretConfigStore,
} from './secrets.js';

/**
 * External service accounts (GitHub, GitLab, Slack…) that the agent may use.
 * Follows the provider-key pattern: credentials are encrypted at rest and
 * never sent to the frontend; only the public login is exposed.
 * Storage: `external:<id>` → JSON `{fieldsCipher, login, customName?}`.
 */
const STORE_PREFIX = 'external:';

export interface ConnectorField {
  key: string;
  label: string;
  placeholder: string;
  /** Rendered as a visible text input when 'text', masked when 'password'. */
  type: 'text' | 'password';
}

export interface ConnectorAuth {
  headers: Record<string, string>;
  query?: Record<string, string>;
}

/**
 * OAuth managé (esprit Nod/Claude) : au lieu d'un token collé qui expire en
 * ~1 h, le compte est relié via une danse OAuth (bouton Connecter) et le
 * serveur renouvelle le token avec le `refresh_token` stocké chiffré.
 * Sans `clientIdEnv`/`clientSecretEnv` renseignés, le connecteur reste en
 * mode manuel (comportement historique, inchangé).
 */
export interface ConnectorOAuth {
  authorizeUrl: string;
  tokenUrl: string;
  scopes: string[];
  clientIdEnv: string;
  clientSecretEnv: string;
  /** Paramètres supplémentaires (ex. access_type=offline pour Google). */
  extraAuthorizeParams?: Record<string, string>;
}

export interface ConnectorDef {
  id: string;
  name: string;
  desc: string;
  fields: ConnectorField[];
  /** Live validation; resolves with the display name on success. */
  validate(values: Record<string, string>): Promise<string>;
  /** Base URL for agent-side API calls. Empty when the service exposes no
   * plain HTTP API (MEGA, SFTP) — those cannot be used by the generic tool. */
  apiBase: string;
  /** Builds the auth material from stored credential fields. */
  auth(values: Record<string, string>): ConnectorAuth;
  /** OAuth managé optionnel (refresh auto). Absent = token manuel seul. */
  oauth?: ConnectorOAuth;
}

type FetchOpts = {
  url: string;
  headers: Record<string, string>;
  body?: string;
};

/** Safely reads a nested string from an unknown JSON value. */
function str(obj: unknown, ...path: string[]): string {
  let cur: unknown = obj;
  for (const key of path) {
    if (typeof cur !== 'object' || cur === null) return '';
    cur = (cur as Record<string, unknown>)[key];
  }
  return typeof cur === 'string' ? cur : '';
}

async function check(
  opts: FetchOpts,
  extract: (json: unknown) => string,
): Promise<string> {
  const response = await fetch(opts.url, {
    method: opts.body ? 'POST' : 'GET',
    headers: opts.headers,
    body: opts.body,
    signal: AbortSignal.timeout(12000),
  });
  if (response.status === 401 || response.status === 403)
    throw new Error('Non autorisé (vérifiez le token).');
  if (!response.ok) throw new Error(`Le service a répondu ${response.status}.`);
  const json = await response.json().catch(() => null);
  const login = extract(json);
  if (!login) throw new Error('Réponse inattendue du service.');
  return login;
}

const bearer = (token: string) => ({ Authorization: `Bearer ${token.trim()}` });

/** TCP reachability check (used for SFTP host/port validation). */
function tcpReachable(host: string, port: number): Promise<void> {
  if (!host) return Promise.reject(new Error('Un hôte est requis.'));
  const target = Number.isFinite(port) && port > 0 ? port : 22;
  return new Promise((resolve, reject) => {
    const socket = tcpConnect({ host, port: target });
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error('Hôte injoignable (timeout).'));
    }, 8000);
    socket.on('connect', () => {
      clearTimeout(timer);
      socket.end();
      resolve();
    });
    socket.on('error', (err) => {
      clearTimeout(timer);
      reject(new Error(`Connexion impossible : ${err.message}`));
    });
  });
}

const CONNECTOR_DEFS: ConnectorDef[] = [
  {
    id: 'github',
    name: 'GitHub',
    desc: 'Dépôts : clone, commit, push pour l’agent.',
    apiBase: 'https://api.github.com',
    auth: (v) => ({ headers: bearer(v.token) }),
    fields: [
      {
        key: 'token',
        label: 'Token personnel',
        placeholder: 'ghp_… (scope repo)',
        type: 'password',
      },
    ],
    validate: (v) =>
      check(
        {
          url: 'https://api.github.com/user',
          headers: {
            ...bearer(v.token),
            Accept: 'application/vnd.github+json',
            'User-Agent': 'NevaDots',
          },
        },
        (j) => str(j, 'login'),
      ),
  },
  {
    id: 'gitlab',
    name: 'GitLab',
    desc: 'Dépôts GitLab pour l’agent.',
    apiBase: 'https://gitlab.com/api/v4',
    auth: (v) => ({ headers: { 'PRIVATE-TOKEN': v.token.trim() } }),
    fields: [
      {
        key: 'token',
        label: 'Token d’accès personnel',
        placeholder: 'glpat-… (scope api)',
        type: 'password',
      },
    ],
    validate: (v) =>
      check(
        {
          url: 'https://gitlab.com/api/v4/user',
          headers: { 'PRIVATE-TOKEN': v.token.trim() },
        },
        (j) => str(j, 'username'),
      ),
  },
  {
    id: 'slack',
    name: 'Slack',
    desc: 'Lecture et envoi de messages.',
    apiBase: 'https://api.slack.com/api',
    auth: (v) => ({ headers: bearer(v.token) }),
    fields: [
      {
        key: 'token',
        label: 'Bot token',
        placeholder: 'xoxb-…',
        type: 'password',
      },
    ],
    validate: (v) =>
      check(
        {
          url: 'https://api.slack.com/api/auth.test',
          headers: bearer(v.token),
        },
        (j) =>
          typeof j === 'object' &&
          j !== null &&
          (j as Record<string, unknown>).ok === true
            ? str(j, 'user')
            : '',
      ),
  },
  {
    id: 'discord',
    name: 'Discord',
    desc: 'Lecture et envoi de messages.',
    apiBase: 'https://discord.com/api/v10',
    auth: (v) => ({ headers: bearer(v.token) }),
    fields: [
      {
        key: 'token',
        label: 'Bot token',
        placeholder: 'Token du bot',
        type: 'password',
      },
    ],
    validate: (v) =>
      check(
        { url: 'https://discord.com/api/users/@me', headers: bearer(v.token) },
        (j) => str(j, 'username'),
      ),
  },
  {
    id: 'notion',
    name: 'Notion',
    desc: 'Pages et bases de données.',
    apiBase: 'https://api.notion.com/v1',
    auth: (v) => ({
      headers: { ...bearer(v.token), 'Notion-Version': '2022-06-28' },
    }),
    fields: [
      {
        key: 'token',
        label: 'Clé d’intégration',
        placeholder: 'secret_…',
        type: 'password',
      },
    ],
    validate: (v) =>
      check(
        {
          url: 'https://api.notion.com/v1/users/me',
          headers: { ...bearer(v.token), 'Notion-Version': '2022-06-28' },
        },
        (j) => str(j, 'name'),
      ),
  },
  {
    id: 'linear',
    name: 'Linear',
    desc: 'Tickets et projets.',
    apiBase: 'https://api.linear.app/graphql',
    auth: (v) => ({ headers: bearer(v.token) }),
    fields: [
      {
        key: 'token',
        label: 'Clé API',
        placeholder: 'lin_api_…',
        type: 'password',
      },
    ],
    validate: (v) =>
      check(
        {
          url: 'https://api.linear.app/graphql',
          headers: { ...bearer(v.token), 'Content-Type': 'application/json' },
          body: JSON.stringify({ query: '{ viewer { displayName } }' }),
        },
        (j) => str(j, 'data', 'viewer', 'displayName'),
      ),
  },
  {
    id: 'stripe',
    name: 'Stripe',
    desc: 'Paiements et factures.',
    apiBase: 'https://api.stripe.com/v1',
    auth: (v) => ({ headers: bearer(v.token) }),
    fields: [
      {
        key: 'token',
        label: 'Clé secrète',
        placeholder: 'sk_…',
        type: 'password',
      },
    ],
    validate: (v) =>
      check(
        { url: 'https://api.stripe.com/v1/account', headers: bearer(v.token) },
        (j) => str(j, 'display_name') || str(j, 'id'),
      ),
  },
  {
    id: 'dropbox',
    name: 'Dropbox',
    desc: 'Fichiers dans le cloud.',
    apiBase: 'https://api.dropboxapi.com/2',
    auth: (v) => ({ headers: bearer(v.token) }),
    oauth: {
      authorizeUrl: 'https://www.dropbox.com/oauth2/authorize',
      tokenUrl: 'https://api.dropboxapi.com/oauth2/token',
      scopes: [],
      clientIdEnv: 'DROPBOX_CLIENT_ID',
      clientSecretEnv: 'DROPBOX_CLIENT_SECRET',
      extraAuthorizeParams: { token_access_type: 'offline' },
    },
    fields: [
      {
        key: 'token',
        label: 'Token d’accès',
        placeholder: 'sl.…',
        type: 'password',
      },
    ],
    validate: (v) =>
      check(
        {
          url: 'https://api.dropboxapi.com/2/users/get_current_account',
          headers: bearer(v.token),
          body: 'null',
        },
        (j) => str(j, 'name', 'display_name'),
      ),
  },
  {
    id: 'trello',
    name: 'Trello',
    desc: 'Tableaux et cartes.',
    apiBase: 'https://api.trello.com/1',
    auth: (v) => ({
      headers: {},
      query: { key: v.key.trim(), token: v.token.trim() },
    }),
    fields: [
      {
        key: 'key',
        label: 'Clé API',
        placeholder: 'Clé API Trello',
        type: 'password',
      },
      {
        key: 'token',
        label: 'Token',
        placeholder: 'Token Trello',
        type: 'password',
      },
    ],
    validate: (v) =>
      check(
        {
          url: `https://api.trello.com/1/members/me?key=${encodeURIComponent(v.key.trim())}&token=${encodeURIComponent(v.token.trim())}`,
          headers: {},
        },
        (j) => str(j, 'username'),
      ),
  },
  {
    id: 'huggingface',
    name: 'Hugging Face',
    desc: 'Modèles et datasets.',
    apiBase: 'https://huggingface.co/api',
    auth: (v) => ({ headers: bearer(v.token) }),
    fields: [
      { key: 'token', label: 'Token', placeholder: 'hf_…', type: 'password' },
    ],
    validate: (v) =>
      check(
        {
          url: 'https://huggingface.co/api/whoami-v2',
          headers: bearer(v.token),
        },
        (j) => str(j, 'name'),
      ),
  },
  {
    id: 'gmail',
    name: 'Gmail',
    desc: 'Lecture et envoi d’e-mails.',
    apiBase: 'https://gmail.googleapis.com/gmail/v1',
    auth: (v) => ({ headers: bearer(v.token) }),
    oauth: {
      authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
      tokenUrl: 'https://oauth2.googleapis.com/token',
      scopes: ['https://www.googleapis.com/auth/gmail.modify'],
      clientIdEnv: 'GOOGLE_CLIENT_ID',
      clientSecretEnv: 'GOOGLE_CLIENT_SECRET',
      extraAuthorizeParams: { access_type: 'offline', prompt: 'consent' },
    },
    fields: [
      {
        key: 'token',
        label: 'Token d’accès OAuth2',
        placeholder: 'ya29.…',
        type: 'password',
      },
    ],
    validate: (v) =>
      check(
        {
          url: 'https://gmail.googleapis.com/gmail/v1/users/me/profile',
          headers: bearer(v.token),
        },
        (j) => str(j, 'emailAddress'),
      ),
  },
  {
    id: 'drive',
    name: 'Google Drive',
    desc: 'Fichiers dans le cloud Google.',
    apiBase: 'https://www.googleapis.com/drive/v3',
    auth: (v) => ({ headers: bearer(v.token) }),
    oauth: {
      authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
      tokenUrl: 'https://oauth2.googleapis.com/token',
      scopes: ['https://www.googleapis.com/auth/drive.readonly'],
      clientIdEnv: 'GOOGLE_CLIENT_ID',
      clientSecretEnv: 'GOOGLE_CLIENT_SECRET',
      extraAuthorizeParams: { access_type: 'offline', prompt: 'consent' },
    },
    fields: [
      {
        key: 'token',
        label: 'Token d’accès OAuth2',
        placeholder: 'ya29.…',
        type: 'password',
      },
    ],
    validate: (v) =>
      check(
        {
          url: 'https://www.googleapis.com/drive/v3/about?fields=user',
          headers: bearer(v.token),
        },
        (j) => str(j, 'user', 'emailAddress'),
      ),
  },
  {
    id: 'onedrive',
    name: 'OneDrive',
    desc: 'Fichiers dans le cloud Microsoft.',
    apiBase: 'https://graph.microsoft.com/v1.0',
    auth: (v) => ({ headers: bearer(v.token) }),
    oauth: {
      authorizeUrl:
        'https://login.microsoftonline.com/common/oauth2/v2.0/authorize',
      tokenUrl: 'https://login.microsoftonline.com/common/oauth2/v2.0/token',
      scopes: ['https://graph.microsoft.com/Files.Read', 'offline_access'],
      clientIdEnv: 'MICROSOFT_CLIENT_ID',
      clientSecretEnv: 'MICROSOFT_CLIENT_SECRET',
    },
    fields: [
      {
        key: 'token',
        label: 'Token d’accès OAuth2',
        placeholder: 'Token Microsoft Graph…',
        type: 'password',
      },
    ],
    validate: (v) =>
      check(
        {
          url: 'https://graph.microsoft.com/v1.0/me',
          headers: bearer(v.token),
        },
        (j) => str(j, 'userPrincipalName') || str(j, 'displayName'),
      ),
  },
  {
    id: 'mega',
    name: 'MEGA',
    desc: 'Stockage chiffré. Identifiants stockés chiffrés (validation live non disponible pour MEGA).',
    apiBase: '',
    auth: () => {
      throw new Error('MEGA exposes no plain HTTP API.');
    },
    fields: [
      {
        key: 'email',
        label: 'E-mail',
        placeholder: 'vous@exemple.com',
        type: 'text',
      },
      {
        key: 'password',
        label: 'Mot de passe',
        placeholder: 'Mot de passe MEGA',
        type: 'password',
      },
    ],
    // MEGA's login requires a full cryptographic handshake (RSA/AES) that a
    // simple HTTP check cannot perform — credentials are stored encrypted
    // without live validation.
    validate: (v) => Promise.resolve(v.email.trim()),
  },
  {
    id: 'sftp',
    name: 'SFTP',
    desc: 'Serveur de fichiers distant. La connexion valide l’hôte et le port.',
    apiBase: '',
    auth: () => {
      throw new Error('SFTP is not an HTTP service.');
    },
    fields: [
      {
        key: 'host',
        label: 'Hôte',
        placeholder: 'sftp.exemple.com',
        type: 'text',
      },
      { key: 'port', label: 'Port', placeholder: '22', type: 'text' },
      {
        key: 'username',
        label: 'Utilisateur',
        placeholder: 'utilisateur',
        type: 'text',
      },
      {
        key: 'password',
        label: 'Mot de passe',
        placeholder: 'Mot de passe',
        type: 'password',
      },
    ],
    validate: (v) =>
      tcpReachable(v.host.trim(), Number(v.port.trim() || '22')).then(
        () => `${v.username.trim()}@${v.host.trim()}`,
      ),
  },
];

export interface ConnectorStatus {
  id: string;
  name: string;
  desc: string;
  fields: ConnectorField[];
  connected: boolean;
  login: string;
  manual: boolean;
  /** OAuth managé : mode du compte, réauth requise, OAuth configurable. */
  authMode: 'manual' | 'oauth' | null;
  needsReauth: boolean;
  oauthAvailable: boolean;
}

/** Compte stocké : JSON évolutif (les tokens manuels historiques restent lus). */
interface StoredAccount {
  fieldsCipher?: string;
  login?: string;
  customName?: string;
  /** OAuth managé : refresh chiffré, échéance epoch ms, mode, réauth. */
  refreshCipher?: string;
  expiresAt?: number;
  authMode?: 'manual' | 'oauth';
  needsReauth?: boolean;
}

/** Marge avant échéance pour rafraîchir (2 min, comme Nod). */
const OAUTH_REFRESH_MARGIN_MS = 120_000;
const OAUTH_TIMEOUT_MS = 10_000;

/** États OAuth en attente de callback (mono-processus, 10 min de vie). */
const oauthStates = new Map<
  string,
  { id: string; userId: string; createdAt: number }
>();
/** Cap anti-DoS : au-delà, les plus anciens sont balayés à l'insertion. */
const OAUTH_STATES_MAX = 1000;
/** Octrois échangés en attente de rattachement authentifié (`complete`). */
const oauthPending = new Map<
  string,
  {
    id: string;
    userId: string;
    fieldsCipher: string;
    refreshCipher?: string;
    expiresAt?: number;
    login: string;
    createdAt: number;
  }
>();
/** Cap anti-DoS du pending (même politique que les états). */
const OAUTH_PENDING_MAX = 1000;
/** Stocke un octroi en attente (chiffré, usage unique, 10 min). */
export function storePendingOAuth(
  state: string,
  grant: {
    id: string;
    userId: string;
    fieldsCipher: string;
    refreshCipher?: string;
    expiresAt?: number;
    login: string;
  },
): void {
  oauthPending.set(state, { ...grant, createdAt: Date.now() });
  if (oauthPending.size > OAUTH_PENDING_MAX) {
    const entries = [...oauthPending.entries()].sort(
      (a, b) => a[1].createdAt - b[1].createdAt,
    );
    for (const [key] of entries.slice(0, oauthPending.size - OAUTH_PENDING_MAX))
      if (key !== state) oauthPending.delete(key);
  }
}
/** Couture de test : taille du pending. */
export function oauthPendingSize(): number {
  return oauthPending.size;
}

/** Single-flight de refresh partagé (les instances sont recréées par requête). */
const oauthRefreshInflight = new Map<string, Promise<boolean>>();

function randomState(): string {
  return [...crypto.getRandomValues(new Uint8Array(24))]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/**
 * URL de callback OAuth : origine publique figée par `OAUTH_PUBLIC_ORIGIN`,
 * repli sur l'origine de la requête (accès direct/dev). Derrière un proxy,
 * l'origine vue par le serveur (http interne) ne correspond JAMAIS à l'URL
 * déclarée chez le provider (https publique) → `redirect_uri_mismatch`.
 * Le callback doit être IDENTIQUE entre /authorize et /callback : toujours
 * passer par ici des deux côtés.
 */
export function oauthCallbackUrl(requestOrigin: string): string {
  const configured = process.env.OAUTH_PUBLIC_ORIGIN?.trim().replace(
    /\/+$/,
    '',
  );
  return `${configured || requestOrigin}/api/external-accounts/callback`;
}

/** Propriétaire d'un état OAuth (sans le consommer — pour la redirection). */
export function oauthStateOwner(state: string): string | undefined {
  return oauthStatePeek(state)?.id;
}

/** État OAuth + compte créateur (liaison anti-CSRF, vérifiée au callback). */
export function oauthStatePeek(
  state: string,
): { id: string; userId: string } | undefined {
  const pending = oauthStates.get(state);
  if (!pending || Date.now() - pending.createdAt > 10 * 60_000) {
    oauthStates.delete(state);
    return undefined;
  }
  return { id: pending.id, userId: pending.userId };
}

export class ExternalAccounts {
  constructor(
    private readonly store: SecretConfigStore,
    private readonly secret: string,
    private readonly legacySecret = '',
  ) {}
  /** Vue portée par un utilisateur : ses comptes externes (config à portée). */
  forUser(store: SecretConfigStore): ExternalAccounts {
    return new ExternalAccounts(store, this.secret, this.legacySecret);
  }

  private read(id: string): StoredAccount {
    try {
      return JSON.parse(
        this.store.configGet(`${STORE_PREFIX}${id}`) ?? '{}',
      ) as StoredAccount;
    } catch (error) {
      observeCaught('external-accounts', 'read', error);
      return {};
    }
  }

  private write(id: string, value: StoredAccount) {
    if (!value.fieldsCipher && !value.login)
      this.store.configDelete(`${STORE_PREFIX}${id}`);
    else this.store.configSet(`${STORE_PREFIX}${id}`, JSON.stringify(value));
  }

  defs(): ConnectorDef[] {
    return CONNECTOR_DEFS;
  }

  /** Manual (user-created) connectors. */
  manuals(): { id: string; name: string }[] {
    return this.store.configList(`${STORE_PREFIX}manual:`).map(({ key }) => {
      const id = key.slice(STORE_PREFIX.length);
      const stored = this.read(id);
      return { id, name: stored.customName || stored.login || id };
    });
  }

  /** Full status for the UI — credentials never leave the server. */
  list(): ConnectorStatus[] {
    const out: ConnectorStatus[] = CONNECTOR_DEFS.map((def) => {
      const stored = this.read(def.id);
      return {
        id: def.id,
        name: def.name,
        desc: def.desc,
        fields: def.fields,
        connected: !!stored.fieldsCipher && !!stored.login,
        login: stored.login ?? '',
        manual: false,
        authMode: stored.fieldsCipher ? (stored.authMode ?? 'manual') : null,
        needsReauth: !!stored.needsReauth,
        oauthAvailable: this.oauthAvailable(def.id),
      };
    });
    for (const { id, name } of this.manuals()) {
      const stored = this.read(id);
      out.push({
        id,
        name,
        desc: 'Connecteur manuel.',
        fields: [
          {
            key: 'secret',
            label: 'Secret',
            placeholder: 'Valeur secrète…',
            type: 'password',
          },
        ],
        connected: !!stored.fieldsCipher,
        login: stored.login ?? '',
        manual: true,
        authMode: null,
        needsReauth: false,
        oauthAvailable: false,
      });
    }
    return out;
  }

  /** Decrypted credential fields for server-side use. */
  credentials(id: string): Record<string, string> | undefined {
    const stored = this.read(id);
    if (!stored.fieldsCipher) return undefined;
    try {
      const raw = decryptSecret(
        stored.fieldsCipher,
        this.secret,
        this.legacySecret,
      );
      return JSON.parse(raw) as Record<string, string>;
    } catch (error) {
      observeCaught('external-accounts', 'credentials', error);
      return undefined;
    }
  }

  isConnected(id: string): boolean {
    const stored = this.read(id);
    return !!stored.fieldsCipher && !!stored.login;
  }

  def(id: string): ConnectorDef | undefined {
    return CONNECTOR_DEFS.find((d) => d.id === id);
  }

  /** Connectors that are both connected and callable over HTTP. */
  callableServices(): { id: string; name: string }[] {
    return CONNECTOR_DEFS.filter(
      (d) => d.apiBase && this.isConnected(d.id),
    ).map((d) => ({ id: d.id, name: d.name }));
  }

  async connect(id: string, values: Record<string, string>): Promise<string> {
    const def = CONNECTOR_DEFS.find((d) => d.id === id);
    if (!def) throw new Error('Connecteur inconnu.');
    const cleaned: Record<string, string> = {};
    for (const field of def.fields) {
      const value = (values[field.key] ?? '').trim();
      if (!value) throw new Error(`« ${field.label} » est requis.`);
      cleaned[field.key] = value;
    }
    let login: string;
    try {
      login = await def.validate(cleaned);
    } catch (cause) {
      if (cause instanceof Error) throw cause;
      throw new Error('Validation impossible.', { cause });
    }
    this.write(id, {
      fieldsCipher: encryptSecret(JSON.stringify(cleaned), this.secret),
      login,
      authMode: 'manual',
    });
    return login;
  }

  /** OAuth configuré (app cliente renseignée) pour ce connecteur ? */
  oauthAvailable(id: string): boolean {
    const def = this.def(id);
    const oauth = def?.oauth;
    if (!oauth) return false;
    return !!(
      process.env[oauth.clientIdEnv]?.trim() &&
      process.env[oauth.clientSecretEnv]?.trim()
    );
  }

  /** URL d'autorisation OAuth + état à usage unique (10 min, lié au compte). */
  authorizeUrl(
    id: string,
    redirectUri: string,
    userId: string,
  ): { url: string; state: string } {
    const def = this.def(id);
    const oauth = def?.oauth;
    if (!oauth) throw new Error('OAuth non pris en charge pour ce service.');
    const clientId = process.env[oauth.clientIdEnv]?.trim();
    if (!clientId)
      throw new Error(
        `OAuth non configuré (${oauth.clientIdEnv} manquant). Collez un token manuel en attendant.`,
      );
    const state = randomState();
    oauthStates.set(state, { id, userId, createdAt: Date.now() });
    // Cap anti-DoS (route authentifiée mais sans rate-limit dédié).
    if (oauthStates.size > OAUTH_STATES_MAX) {
      const entries = [...oauthStates.entries()].sort(
        (a, b) => a[1].createdAt - b[1].createdAt,
      );
      for (const [key] of entries.slice(0, oauthStates.size - OAUTH_STATES_MAX))
        if (key !== state) oauthStates.delete(key);
    }
    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      state,
      ...oauth.extraAuthorizeParams,
    });
    if (oauth.scopes.length) params.set('scope', oauth.scopes.join(' '));
    return { url: `${oauth.authorizeUrl}?${params}`, state };
  }

  /**
   * Échange le code d'autorisation SANS écrire (le callback GET est
   * anonyme : pas de session `Strict` sur une navigation cross-site, pas de
   * portée compte). Rend l'octroi chiffré ; l'écriture se fait dans
   * `completeOAuth`, authentifié, après vérification du propriétaire.
   */
  async exchangeOAuthCode(
    id: string,
    state: string,
    code: string,
    redirectUri: string,
  ): Promise<{
    fieldsCipher: string;
    refreshCipher?: string;
    expiresAt?: number;
    login: string;
  }> {
    const pending = oauthStates.get(state);
    oauthStates.delete(state);
    if (!pending || pending.id !== id)
      throw new Error('État OAuth invalide ou expiré. Recommencez.');
    if (Date.now() - pending.createdAt > 10 * 60_000)
      throw new Error('État OAuth expiré. Recommencez.');
    if (!code.trim()) throw new Error('Code d’autorisation manquant.');
    const def = this.def(id);
    const oauth = def?.oauth;
    if (!oauth) throw new Error('OAuth non pris en charge pour ce service.');
    const clientId = process.env[oauth.clientIdEnv]?.trim();
    const clientSecret = process.env[oauth.clientSecretEnv]?.trim();
    if (!clientId || !clientSecret)
      throw new Error(`OAuth non configuré (${oauth.clientIdEnv} manquant).`);
    let data: {
      access_token?: unknown;
      refresh_token?: unknown;
      expires_in?: unknown;
      error_description?: unknown;
    };
    try {
      const response = await fetch(oauth.tokenUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code: code.trim(),
          redirect_uri: redirectUri,
          client_id: clientId,
          client_secret: clientSecret,
        }).toString(),
        signal: AbortSignal.timeout(OAUTH_TIMEOUT_MS),
      });
      data = (await response.json().catch(() => null)) as typeof data;
      if (
        !response.ok ||
        typeof data?.access_token !== 'string' ||
        !data.access_token
      )
        throw new Error(
          typeof data?.error_description === 'string' && data.error_description
            ? data.error_description
            : `Échange du code refusé (HTTP ${response.status}).`,
        );
    } catch (cause) {
      if (cause instanceof Error && cause.message.startsWith('Échange'))
        throw cause;
      throw new Error('Échange du code impossible (réseau).', { cause });
    }
    const cleaned = { token: String(data.access_token) };
    let login: string;
    try {
      login = await def.validate(cleaned);
    } catch (cause) {
      if (cause instanceof Error) throw cause;
      throw new Error('Validation impossible.', { cause });
    }
    return {
      fieldsCipher: encryptSecret(JSON.stringify(cleaned), this.secret),
      refreshCipher:
        typeof data.refresh_token === 'string' && data.refresh_token
          ? encryptSecret(String(data.refresh_token), this.secret)
          : undefined,
      expiresAt:
        typeof data.expires_in === 'number' && Number.isFinite(data.expires_in)
          ? Date.now() + Math.max(60, data.expires_in) * 1000
          : Date.now() + 3600_000,
      login,
    };
  }

  /**
   * Rattache un octroi en attente au compte APPELANT (authentifié).
   * Vérifie que l'état a été créé par ce même compte : un état piégé
   * (fixation inter-comptes) est rejeté ici, jamais attaché ailleurs.
   */
  async completeOAuth(
    state: string,
    userId: string,
  ): Promise<{ id: string; login: string }> {
    const pending = oauthPending.get(state);
    oauthPending.delete(state);
    if (!pending || Date.now() - pending.createdAt > 10 * 60_000)
      throw new Error('État OAuth invalide ou expiré. Recommencez.');
    if (pending.userId !== userId)
      throw new Error('Cet état OAuth appartient à un autre compte.');
    this.write(pending.id, {
      fieldsCipher: pending.fieldsCipher,
      login: pending.login,
      refreshCipher: pending.refreshCipher,
      expiresAt: pending.expiresAt,
      authMode: 'oauth',
      needsReauth: false,
    });
    return { id: pending.id, login: pending.login };
  }

  /**
   * Champs du compte, refresh auto inclus : si le token OAuth arrive à
   * échéance (< 2 min) et qu'un refresh existe, il est renouvelé et persisté
   * (chiffré) avant usage. Échec de refresh → `needsReauth` + erreur FR.
   * Les tokens manuels passent inchangés (jamais de refresh).
   */
  async validCredentials(id: string): Promise<Record<string, string>> {
    const stored = this.read(id);
    const values = this.credentials(id);
    if (!values) throw new Error(`Aucun identifiant stocké pour « ${id} ».`);
    if (stored.authMode !== 'oauth' || !stored.refreshCipher) return values;
    if (
      typeof stored.expiresAt === 'number' &&
      stored.expiresAt - Date.now() > OAUTH_REFRESH_MARGIN_MS
    )
      return values;
    const ok = await this.refresh(id);
    if (!ok)
      throw new Error(
        `Le compte « ${id} » doit être reconnecté (autorisation expirée).`,
      );
    const rotated = this.credentials(id);
    if (!rotated) throw new Error(`Aucun identifiant stocké pour « ${id} ».`);
    return rotated;
  }

  /**
   * Renouvelle le token OAuth (single-flight global : les instances sont
   * recréées à chaque requête, une map d'instance serait inopérante).
   * Rend `true` si un token frais est stocké. `false` = autorisation à
   * refaire (`needsReauth`). Les pannes transitoires (réseau, 429, 5xx)
   * lèvent au lieu de marquer le compte — le token reste peut-être valide.
   */
  async refresh(id: string): Promise<boolean> {
    const ongoing = oauthRefreshInflight.get(id);
    if (ongoing) return ongoing;
    const run = this.doRefresh(id);
    oauthRefreshInflight.set(id, run);
    try {
      return await run;
    } finally {
      if (oauthRefreshInflight.get(id) === run) oauthRefreshInflight.delete(id);
    }
  }

  private async doRefresh(id: string): Promise<boolean> {
    const def = this.def(id);
    const oauth = def?.oauth;
    const stored = this.read(id);
    const clientId = oauth ? process.env[oauth.clientIdEnv]?.trim() : '';
    const clientSecret = oauth
      ? process.env[oauth.clientSecretEnv]?.trim()
      : '';
    if (!oauth || !clientId || !clientSecret || !stored.refreshCipher)
      return false;
    let refreshToken: string;
    try {
      refreshToken = decryptSecret(
        stored.refreshCipher,
        this.secret,
        this.legacySecret,
      );
    } catch (error) {
      observeCaught('external-accounts', 'doRefresh', error);
      return this.markReauth(id);
    }
    let response: Response;
    try {
      response = await fetch(oauth.tokenUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'refresh_token',
          refresh_token: refreshToken,
          client_id: clientId,
          client_secret: clientSecret,
        }).toString(),
        signal: AbortSignal.timeout(OAUTH_TIMEOUT_MS),
      });
    } catch (cause) {
      // Panne transitoire : on ne marque pas le compte, le token reste
      // peut-être valide — l'appelant réessaiera.
      throw new Error(
        'Renouvellement du token impossible (réseau). Réessayez.',
        { cause },
      );
    }
    const data = (await response.json().catch(() => null)) as {
      access_token?: unknown;
      refresh_token?: unknown;
      expires_in?: unknown;
    } | null;
    if (
      !response.ok ||
      typeof data?.access_token !== 'string' ||
      !data.access_token
    ) {
      // Autorisation révoquée (invalid_grant → 400) : à reconnecter.
      // 429/5xx : transitoire, on ne marque pas le compte.
      if (response.status === 400) return this.markReauth(id);
      throw new Error(
        `Renouvellement refusé (HTTP ${response.status}). Réessayez plus tard.`,
      );
    }
    const cleaned = { token: String(data.access_token) };
    this.write(id, {
      ...stored,
      fieldsCipher: encryptSecret(JSON.stringify(cleaned), this.secret),
      refreshCipher:
        typeof data.refresh_token === 'string' && data.refresh_token
          ? encryptSecret(String(data.refresh_token), this.secret)
          : stored.refreshCipher,
      expiresAt:
        typeof data.expires_in === 'number' && Number.isFinite(data.expires_in)
          ? Date.now() + Math.max(60, data.expires_in) * 1000
          : // Provider silencieux : défaut 1 h (le 401 reste le filet).
            Date.now() + 3600_000,
      authMode: 'oauth',
      needsReauth: false,
    });
    return true;
  }

  /** Marque le compte à reconnecter (best-effort, jamais de secret en clair). */
  private markReauth(id: string): boolean {
    try {
      const stored = this.read(id);
      if (stored.fieldsCipher || stored.login)
        this.write(id, { ...stored, needsReauth: true });
    } catch (error) {
      observeCaught('external-accounts', 'markReauth', error);
      /* ignore */
    }
    return false;
  }

  connectManual(name: string, secret: string): string {
    const trimmedName = name.trim().slice(0, 40);
    const trimmedSecret = secret.trim();
    if (!trimmedName) throw new Error('Un nom est requis.');
    if (!trimmedSecret) throw new Error('Un secret est requis.');
    const id = `manual:${randomUUID()}`;
    this.write(id, {
      fieldsCipher: encryptSecret(
        JSON.stringify({ secret: trimmedSecret }),
        this.secret,
      ),
      login: trimmedName,
      customName: trimmedName,
    });
    return id;
  }

  disconnect(id: string) {
    this.write(id, {});
  }
}

export function externalAccountRoutes(accounts: ExternalAccounts) {
  const app = new Hono<{ Variables: AppVariables }>();
  const scoped = (c: Context<{ Variables: AppVariables }>) =>
    accounts.forUser(c.get('workspace'));
  app.get('/external-accounts', (c) =>
    c.json({ connectors: scoped(c).list() }),
  );
  app.put('/external-accounts/:id', async (c) => {
    const id = c.req.param('id');
    const parsed = z
      .object({ values: z.record(z.string(), z.string()).default({}) })
      .strict()
      .safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'Requête invalide.' }, 400);
    try {
      const login = await scoped(c).connect(id, parsed.data.values);
      return c.json({ ok: true, login });
    } catch (cause) {
      observeCaught('external-accounts', 'externalAccountRoutes', cause);
      return c.json(
        {
          error:
            cause instanceof Error ? cause.message : 'Connexion impossible.',
        },
        400,
      );
    }
  });
  app.post('/external-accounts/manual', async (c) => {
    const parsed = z
      .object({
        name: z.string().trim().min(1).max(40),
        secret: z.string().trim().min(1).max(2000),
      })
      .strict()
      .safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'Requête invalide.' }, 400);
    try {
      const id = scoped(c).connectManual(parsed.data.name, parsed.data.secret);
      return c.json({ ok: true, id });
    } catch (cause) {
      observeCaught('external-accounts', 'externalAccountRoutes', cause);
      return c.json(
        {
          error:
            cause instanceof Error ? cause.message : 'Création impossible.',
        },
        400,
      );
    }
  });
  app.delete('/external-accounts/:id', (c) => {
    scoped(c).disconnect(c.req.param('id'));
    return c.json({ ok: true });
  });
  // OAuth managé (bouton Connecter) : l'URL est ouverte par le client, le
  // provider redirige vers /callback avec le code à échanger côté serveur.
  app.get('/external-accounts/:id/authorize', (c) => {
    const id = c.req.param('id');
    try {
      const { url } = scoped(c).authorizeUrl(
        id,
        oauthCallbackUrl(new URL(c.req.url).origin),
        c.get('userId'),
      );
      return c.json({ ok: true, url });
    } catch (cause) {
      observeCaught('external-accounts', 'externalAccountRoutes', cause);
      return c.json(
        {
          error: cause instanceof Error ? cause.message : 'OAuth indisponible.',
        },
        400,
      );
    }
  });
  // OAuth managé (bouton Connecter) : navigation complète vers le provider,
  // qui redirige ici en GET. Le callback est ANONYME par construction
  // (navigation cross-site : garde sec-fetch exemptée dans app.ts, cookie
  // `Strict` absent) : on échange le code SANS écrire, on stocke l'octroi
  // chiffré en attente, et le rattachement se fait dans `complete`,
  // authentifié, après vérification du propriétaire (anti-fixation).
  app.get('/external-accounts/callback', async (c) => {
    const redirectUri = oauthCallbackUrl(new URL(c.req.url).origin);
    const state = c.req.query('state') ?? '';
    const code = c.req.query('code') ?? '';
    const peeked = oauthStatePeek(state);
    if (!peeked || !code) return c.redirect('/?oauth_error=1');
    try {
      const grant = await accounts.exchangeOAuthCode(
        peeked.id,
        state,
        code,
        redirectUri,
      );
      storePendingOAuth(state, {
        id: peeked.id,
        userId: peeked.userId,
        ...grant,
      });
      return c.redirect(`/?oauth_pending=${encodeURIComponent(state)}`);
    } catch (error) {
      observeCaught('external-accounts', 'externalAccountRoutes', error);
      return c.redirect(`/?oauth_error=${encodeURIComponent(peeked.id)}`);
    }
  });
  // Rattachement authentifié d'un octroi en attente (même origine : session
  // présente, gardes intactes). Vérifie que l'état appartient au compte.
  app.post('/external-accounts/complete', async (c) => {
    const parsed = z
      .object({ state: z.string().trim().min(1).max(200) })
      .strict()
      .safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'Requête invalide.' }, 400);
    try {
      const { id, login } = await scoped(c).completeOAuth(
        parsed.data.state,
        c.get('userId'),
      );
      return c.json({ ok: true, id, login });
    } catch (cause) {
      observeCaught('external-accounts', 'externalAccountRoutes', cause);
      return c.json(
        {
          error:
            cause instanceof Error ? cause.message : 'Connexion impossible.',
        },
        400,
      );
    }
  });
  return app;
}
