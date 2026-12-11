// The OpenRouter key: where it comes from, the stored key of the sign-in, and the
// sign-in a local server starts from the chat.
//
// Order: env CHEAP_EYES_OPENROUTER_KEY, then <state_dir>/openrouter-key. The file is
// written only by a finished sign-in (from the chat or `cheap-eyes login`), with mode
// 0600 through a temporary file and a rename, as the HTTP token (src/token.js). On
// Windows the mode has no effect; the file is protected by the access rights of the
// user profile that holds the state folder.
//
// The chat sign-in runs only in a server whose ctx has chatSignIn (stdio) and that is
// not remote: an HTTP server uses the key of whoever runs it. One sign-in per state
// folder at a time: a call while it waits gets the same link. No text of this module
// carries the key.
import fs from 'node:fs';
import path from 'node:path';
import { noKeyText } from './actions.js';
import { envValue } from './config.js';
import { OpenRouter } from './openrouter.js';
import { askPastedCode, authUrl, challengeOf, exchangeCode, KEY_LABEL, keySettingsUrl, listenForCode, newState, newVerifier } from './pkce.js';

export const KEY_ENV = 'CHEAP_EYES_OPENROUTER_KEY';
export const KEY_FILE = 'openrouter-key';
export const SIGNIN_TIMEOUT_MS = 10 * 60e3;
export const KEYS_PAGE = 'https://openrouter.ai/settings/keys';

export function keyPath(stateDir) {
  return path.join(stateDir, KEY_FILE);
}

// The stored key, or null when there is none (no file, or an empty one).
export function readStoredKey(stateDir) {
  let text;
  try {
    text = fs.readFileSync(keyPath(stateDir), 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw e;
  }
  const key = text.trim();
  return key === '' ? null : key;
}

export function storeKey(stateDir, key) {
  if (typeof key !== 'string' || key.trim() === '' || /\s/.test(key.trim())) throw new Error('not a key');
  fs.mkdirSync(stateDir, { recursive: true });
  const file = keyPath(stateDir);
  const tmp = path.join(stateDir, `.${KEY_FILE}.tmp-${process.pid}-${Date.now()}`);
  fs.writeFileSync(tmp, key.trim() + '\n', { mode: 0o600, flag: 'wx' });
  try {
    fs.renameSync(tmp, file);
  } catch (e) {
    try {
      fs.unlinkSync(tmp);
    } catch {
      // Already gone.
    }
    throw e;
  }
  return file;
}

// Deletes the stored key. Returns { file, removed, key }: `key` is the deleted key, for
// the link to its settings page (which carries only its SHA-256).
export function removeStoredKey(stateDir) {
  const file = keyPath(stateDir);
  const key = readStoredKey(stateDir);
  try {
    fs.unlinkSync(file);
  } catch (e) {
    if (e.code === 'ENOENT') return { file, removed: false, key: null };
    throw e;
  }
  return { file, removed: true, key };
}

/** The key in force: { key, source: 'env' | 'file' | null, file }. */
export function resolveKey({ env = process.env, stateDir }) {
  const file = stateDir ? keyPath(stateDir) : null;
  const fromEnv = envValue(env, KEY_ENV);
  if (fromEnv !== undefined) return { key: fromEnv, source: 'env', file };
  const stored = stateDir ? readStoredKey(stateDir) : null;
  if (stored !== null) return { key: stored, source: 'file', file };
  return { key: null, source: null, file };
}

// Where the key comes from, for eyes_stats and check-config. Never the key.
export function keySourceText(r) {
  if (r.source === 'env') return `env ${KEY_ENV}`;
  if (r.source === 'file') return `stored file ${r.file} (from the sign-in)`;
  if (r.source === 'deps') return 'given by the caller';
  return 'none';
}

// The key of an eyes_run / eyes_stats call: deps.key when given (tests, bench), else
// resolveKey for the state folder of ctx.
export function keyFor(ctx, deps = {}) {
  if (deps.key !== undefined) return { key: deps.key, source: deps.key ? 'deps' : null, file: null };
  return resolveKey({ env: deps.env ?? process.env, stateDir: stateDirOf(ctx) });
}

function stateDirOf(ctx) {
  return ctx.stateDir?.path ?? ctx.stateDir ?? path.dirname(ctx.resultsDir);
}

export function chatSignInAllowed(ctx) {
  return ctx?.chatSignIn === true && !ctx.remote;
}

// ---- the sign-in ----

const pending = new Map(); // state dir → { expiresAt, ready, finished }

/**
 * Start a sign-in for `stateDir`, or return the one waiting. Resolves
 * { url, expiresAt, reused, finished } once the loopback listener is up; `finished`
 * resolves to { ok: true, file } when the key is stored, or { ok: false, reason }.
 * Rejects when the listener cannot start.
 */
export async function startSignIn({
  stateDir,
  env = process.env,
  fetch = globalThis.fetch,
  now = () => Date.now(),
  listen = listenForCode,
  timeoutMs = SIGNIN_TIMEOUT_MS,
  backTo = 'the chat',
  // A server keeps running for its client, not for the listener.
  unref = true,
  log = (m) => console.error(m),
}) {
  const cur = pending.get(stateDir);
  if (cur && cur.expiresAt > now()) {
    const r = await cur.ready;
    return { ...r, reused: true };
  }
  const verifier = newVerifier();
  const state = newState();
  const entry = { expiresAt: now() + timeoutMs };
  entry.ready = (async () => {
    const l = await listen({ state, timeoutMs, backTo, unref });
    const url = authUrl({ challenge: challengeOf(verifier), callbackUrl: l.url, state });
    const finished = l.done
      .then(async (code) => {
        const key = await exchangeCode(new OpenRouter({ fetch, env }), { code, verifier });
        const file = storeKey(stateDir, key);
        log(`cheap-eyes: OpenRouter sign-in done; key stored in ${file}`);
        return { ok: true, file };
      })
      .catch((e) => {
        log(`cheap-eyes: OpenRouter sign-in not finished: ${e.message}`);
        return { ok: false, reason: e.message };
      })
      .finally(() => {
        if (pending.get(stateDir) === entry) pending.delete(stateDir);
      });
    return { url, expiresAt: entry.expiresAt, finished };
  })();
  pending.set(stateDir, entry);
  try {
    const r = await entry.ready;
    return { ...r, reused: false };
  } catch (e) {
    if (pending.get(stateDir) === entry) pending.delete(stateDir);
    throw e;
  }
}

/**
 * The stored key was refused by OpenRouter (HTTP 401): from the chat, the sign-in link
 * again; elsewhere, how to sign in again. `detail`: OpenRouter's answer, masked.
 */
export async function refusedKeyText(ctx, deps = {}, detail = null) {
  if (chatSignInAllowed(ctx)) return signInText(ctx, deps, { refused: true });
  return `the OpenRouter key stored by the sign-in in ${keyPath(stateDirOf(ctx))} was refused by OpenRouter (HTTP 401${detail ? `: ${detail}` : ''}): sign in again with \`cheap-eyes login\`, or set the environment variable ${KEY_ENV}`;
}

// ---- `cheap-eyes login` / `cheap-eyes logout` ----

// The loopback sign-in of login: { ok, file } or { ok: false, reason }; an exit code when
// it cannot start.
async function browserSignIn(stateDir, io, env, stores) {
  const out = io.out;
  const timeoutMs = io.timeoutMs ?? SIGNIN_TIMEOUT_MS;
  let s;
  try {
    s = await startSignIn({ stateDir, env, fetch: io.fetch, listen: io.listen, timeoutMs, backTo: 'the terminal', unref: false, log: () => {} });
  } catch (e) {
    out(`cheap-eyes: cannot listen for the browser's answer on this computer's loopback address (${e.code ?? e.message}). Run \`cheap-eyes login --no-browser\`, or set the key in the environment variable ${KEY_ENV}.`);
    return 1;
  }
  out('Sign in to OpenRouter in your browser. The link opens by itself; if it does not, open it yourself:');
  out(s.url);
  out(stores);
  out(`Waiting up to ${Math.round(timeoutMs / 60e3)} minutes for the browser...`);
  try {
    io.openBrowser?.(s.url);
  } catch {
    // The printed link is enough.
  }
  return s.finished;
}

// The headless sign-in of `login --no-browser`, as `init --no-browser`: the code that
// OpenRouter's page shows is pasted on the terminal.
async function pastedSignIn(stateDir, io, env, stores) {
  const out = io.out;
  if (!io.isTTY) {
    out(`cheap-eyes: login --no-browser needs the code pasted on a terminal; set the key in the environment variable ${KEY_ENV} instead.`);
    return 2;
  }
  const verifier = newVerifier();
  out(stores);
  const code = await askPastedCode({ challenge: challengeOf(verifier), out, ask: io.ask });
  if (!code) return { ok: false, reason: 'no code was pasted' };
  try {
    const key = await exchangeCode(new OpenRouter({ fetch: io.fetch, env }), { code, verifier });
    return { ok: true, file: storeKey(stateDir, key) };
  } catch (e) {
    return { ok: false, reason: `OpenRouter did not give a key for that code: ${e.message}` };
  }
}

/**
 * The sign-in on a terminal: prints the link, opens the browser, waits for the answer and
 * stores the key; with noBrowser, the headless link and the pasted code. Returns the exit
 * code. `io`: { out, env, fetch, listen, openBrowser, timeoutMs, noBrowser, ask, isTTY }.
 */
export async function login(stateDir, io) {
  const out = io.out;
  const env = io.env ?? process.env;
  const before = readStoredKey(stateDir);
  const stores = `OpenRouter then creates a key labelled "${KEY_LABEL}" for this computer; cheap-eyes stores it in ${keyPath(stateDir)} (readable by this user only).`;
  const r = io.noBrowser ? await pastedSignIn(stateDir, io, env, stores) : await browserSignIn(stateDir, io, env, stores);
  if (typeof r === 'number') return r;
  if (!r.ok) {
    out(`cheap-eyes: sign-in not finished: ${r.reason}`);
    return 1;
  }
  out(`Signed in: key stored in ${r.file}.`);
  if (before !== null) out(`The key stored before is no longer used, but it still exists in your OpenRouter account: revoke it at ${KEYS_PAGE} if you do not need it.`);
  const key = readStoredKey(stateDir);
  try {
    const k = await new OpenRouter({ key, fetch: io.fetch, env }).keyInfo();
    if (k.limit === null) out(`WARNING: this key has no spending limit. Set a limit on this key: it is the real spending ceiling: ${keySettingsUrl(key)}`);
  } catch {
    // The limit check is advice only.
  }
  if (envValue(env, KEY_ENV) !== undefined) out(`note: the environment variable ${KEY_ENV} is set here and takes precedence over the stored key.`);
  out('A local server without that variable uses the stored key on its next call; no restart is needed.');
  return 0;
}

/** Deletes the stored key and says where it can be revoked. Returns the exit code. */
export function logout(stateDir, io) {
  const out = io.out;
  const r = removeStoredKey(stateDir);
  if (!r.removed) out(`No stored key in ${r.file}: nothing to delete.`);
  else {
    out(`Deleted ${r.file}.`);
    out(`The key still exists in your OpenRouter account and works for anyone who has it: revoke it at ${r.key ? keySettingsUrl(r.key) : KEYS_PAGE} (or on ${KEYS_PAGE}, the key labelled "${KEY_LABEL}").`);
  }
  if (envValue(io.env ?? process.env, KEY_ENV) !== undefined) out(`note: the environment variable ${KEY_ENV} is set here; cheap-eyes keeps using that key.`);
  return 0;
}

// For tests: forget every waiting sign-in (their listeners close on their own timers).
export function resetSignIns() {
  pending.clear();
}

/**
 * The answer of a local server without a usable key: the sign-in link for the agent to
 * show, or, when the listener cannot start, how to get a key otherwise. `refused`: the
 * stored key was refused by OpenRouter (HTTP 401).
 */
export async function signInText(ctx, deps = {}, { refused = false } = {}) {
  const stateDir = stateDirOf(ctx);
  const now = deps.now ?? (() => Date.now());
  const why = refused
    ? `the OpenRouter key stored in ${keyPath(stateDir)} was refused by OpenRouter (HTTP 401; revoked or deleted?)`
    : 'no OpenRouter key on this computer yet';
  let s;
  try {
    s = await startSignIn({ stateDir, env: deps.env ?? process.env, fetch: deps.fetch ?? globalThis.fetch, now, listen: deps.listen, timeoutMs: deps.signInTimeoutMs, log: deps.log });
  } catch (e) {
    return `OpenRouter sign-in needed: ${why}, and the sign-in cannot start here (cannot listen on this computer's loopback address: ${e.code ?? e.message}). Run \`cheap-eyes login\` in a terminal, or: ${noKeyText(deps.env ?? process.env)}`;
  }
  const minutes = Math.max(1, Math.ceil((s.expiresAt - now()) / 60e3));
  // The link only, as data for the agent: the key is never part of this text.
  return [
    `OpenRouter sign-in needed: ${why}. Show the user this link and the two sentences after it:`,
    s.url,
    `Signing in there makes OpenRouter create a key labelled "${KEY_LABEL}" for this computer, which cheap-eyes keeps in its state folder. After signing in, ask again (the link works for ${minutes} more minute${minutes === 1 ? '' : 's'}).`,
  ].join('\n');
}
