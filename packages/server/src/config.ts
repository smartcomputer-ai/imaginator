import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export interface LightspeedConfig {
  /** Address of a Lightspeed Platform or runtime. */
  url: string;
  /** API key, best of a service user that may only use this universe. */
  token?: string;
  /** Handle or ID of the universe whose model providers are used. */
  universe: string;
}

export interface AuthConfig {
  /** Password for the web UI login (`POST /api/auth/login`). */
  password: string;
  /** Bearer token for API and MCP clients (`Authorization: Bearer <key>`). */
  apiKey: string;
  /** Session cookie lifetime in ms. */
  sessionTtlMs: number;
}

export interface ServerConfig {
  /** Absolute path of the data directory (db, assets, tmp). */
  dataDir: string;
  port: number;
  host: string;
  /** Images that are made at the same time. */
  concurrency: number;
  /** Serve MCP over Streamable HTTP only when explicitly enabled. */
  mcpEnabled: boolean;
  /** Where images come from. Absent: the mock models, which cost nothing. */
  lightspeed?: LightspeedConfig;
  /** Reconciler debounce in ms. */
  reconcileDebounceMs: number;
  /** How often a call is made that fails in a way that may pass. */
  maxAttempts: number;
  /** Base backoff between attempts, ms. */
  retryBackoffMs: number;
  /** How long queued work waits before it tries a backend again that cannot be reached, ms. */
  unreachableWaitMs: number;
  /** Grace period before unreferenced files in data/tmp are swept on boot. */
  tmpGraceMs: number;
  /**
   * Authenticated mode (AUTH_ENABLED=1). Off by default: the server is a
   * localhost tool. When set, every /api, /assets and /mcp request needs a
   * session cookie (web login) or the bearer API key (MCP, scripts).
   */
  auth?: AuthConfig;
  /** Log function; tests can silence it. */
  log: (message: string) => void;
}

export type ConfigOverrides = Partial<ServerConfig>;

const here = path.dirname(fileURLToPath(import.meta.url));
/** Repo root: packages/server/src → ../../.. */
export const REPO_ROOT = path.resolve(here, '..', '..', '..');

/** Minimal .env parser: KEY=VALUE lines, `#` comments, optional quotes. Does not override existing env. */
export function parseDotenv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 0) continue;
    const key = line.slice(0, eq).trim().replace(/^export\s+/, '');
    let value = line.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    } else {
      const hash = value.indexOf(' #');
      if (hash >= 0) value = value.slice(0, hash).trim();
    }
    out[key] = value;
  }
  return out;
}

export function loadDotenv(file = path.join(REPO_ROOT, '.env'), env: NodeJS.ProcessEnv = process.env): void {
  if (!fs.existsSync(file)) return;
  const parsed = parseDotenv(fs.readFileSync(file, 'utf8'));
  for (const [k, v] of Object.entries(parsed)) if (env[k] === undefined) env[k] = v;
}

function boolEnv(env: NodeJS.ProcessEnv, key: string): boolean {
  const raw = (env[key] ?? '').trim().toLowerCase();
  return raw === '1' || raw === 'true' || raw === 'yes' || raw === 'on';
}

/** AUTH_ENABLED → AuthConfig; throws when enabled without both secrets so a misconfiguration cannot silently lock the server open or closed. */
export function loadAuthConfig(env: NodeJS.ProcessEnv = process.env): AuthConfig | undefined {
  if (!boolEnv(env, 'AUTH_ENABLED')) return undefined;
  const password = env.AUTH_PASSWORD ?? '';
  const apiKey = env.AUTH_API_KEY ?? '';
  const missing = [...(password ? [] : ['AUTH_PASSWORD']), ...(apiKey ? [] : ['AUTH_API_KEY'])];
  if (missing.length) throw new Error(`AUTH_ENABLED is set but ${missing.join(' and ')} ${missing.length > 1 ? 'are' : 'is'} empty`);
  return { password, apiKey, sessionTtlMs: intEnv(env, 'AUTH_SESSION_DAYS', 30) * 24 * 60 * 60 * 1000 };
}

function intEnv(env: NodeJS.ProcessEnv, key: string, fallback: number): number {
  const raw = env[key];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  return Number.isFinite(n) ? n : fallback;
}

/** IMAGINATOR_LIGHTSPEED_URL → where images come from. IMAGINATOR_MOCK=1 leaves it unused. */
export function loadLightspeedConfig(env: NodeJS.ProcessEnv = process.env): LightspeedConfig | undefined {
  const url = env.IMAGINATOR_LIGHTSPEED_URL;
  if (!url || boolEnv(env, 'IMAGINATOR_MOCK')) return undefined;
  const universe = env.IMAGINATOR_LIGHTSPEED_UNIVERSE;
  if (!universe) throw new Error('IMAGINATOR_LIGHTSPEED_URL is set but IMAGINATOR_LIGHTSPEED_UNIVERSE is empty');
  return { url, universe, ...(env.IMAGINATOR_LIGHTSPEED_TOKEN ? { token: env.IMAGINATOR_LIGHTSPEED_TOKEN } : {}) };
}

export function loadConfig(overrides: ConfigOverrides = {}, env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const dataDirRaw = env.IMAGINATOR_DATA_DIR ?? './data';
  const auth = loadAuthConfig(env);
  const lightspeed = loadLightspeedConfig(env);
  const config: ServerConfig = {
    dataDir: path.resolve(REPO_ROOT, dataDirRaw),
    port: intEnv(env, 'IMAGINATOR_PORT', 4747),
    mcpEnabled: env.IMAGINATOR_MCP === '1',
    host: env.IMAGINATOR_HOST ?? '127.0.0.1',
    concurrency: intEnv(env, 'IMAGINATOR_CONCURRENCY', 8),
    ...(lightspeed ? { lightspeed } : {}),
    reconcileDebounceMs: 200,
    maxAttempts: 3,
    retryBackoffMs: 500,
    unreachableWaitMs: 10_000,
    tmpGraceMs: 60 * 60 * 1000,
    ...(auth ? { auth } : {}),
    log: (m) => console.log(m),
    ...overrides,
  };
  if (overrides.dataDir) config.dataDir = path.resolve(overrides.dataDir);
  return config;
}
