// The OpenRouter key: where it comes from, the stored key of the sign-in, and the
// sign-in a local server starts from the chat.
//
// Order: env CHEAP_EYES_OPENROUTER_KEY, then <state_dir>/openrouter-key. The file is
// written only by a finished sign-in (from the chat or `cheap-eyes login`), through a
// temporary file and a rename, readable by this user only (src/file-access.js: mode 0600
// on POSIX; on Windows no inherited access, full control for this user and SYSTEM).
//
// The chat sign-in runs only in a server whose ctx has chatSignIn (stdio) and that is
// not remote: an HTTP server uses the key of whoever runs it. One sign-in per state
// folder at a time: a call while it waits gets the same link. A sign-in that did not
// finish leaves its reason for the next call, which says it first (once). Before a link is
// handed out, one public request checks that OpenRouter answers this network at all: a
// refused network (HTTP 403) gets the proxy advice instead of a link that cannot work.
// No text of this module carries the key, the code or the verifier.
import fs from 'node:fs';
import path from 'node:path';
import { noKeyText, regionBlockedText } from './actions.js';
import { envValue } from './config.js';
import { writeSecretFile } from './file-access.js';
import { ApiError, OpenRouter } from './openrouter.js';
import { askPastedCode, authUrl, challengeOf, exchangeCode, KEY_LABEL, keySettingsUrl, listenForCode, newState, newVerifier, NO_LIMIT_LINE } from './pkce.js';

export { NO_LIMIT_LINE };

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
  // Readable by this user only (src/file-access.js); a failed restriction keeps the
  // file, logs it, and check-config shows it.
  const { file, access } = writeSecretFile(keyPath(stateDir), key.trim() + '\n');
  if (!access.ok) console.error(`cheap-eyes: ${file} is stored, but its access could not be limited to this user: ${access.error} (see cheap-eyes check-config)`);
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
const failures = new Map(); // state dir → the reason the last sign-in did not finish
const notices = new Map(); // state dir → the key file of a sign-in finished since the last call

// A reason as it may be shown: the code and the verifier never appear in it.
function scrub(text, ...secrets) {
  let t = String(text ?? '');
  for (const s of secrets) if (typeof s === 'string' && s.length >= 8) t = t.split(s).join('[redacted]');
  return t;
}

/**
 * The line about the last sign-in for `stateDir` that did not finish, or null; it is
 * said once, so this forgets it.
 */
export function takeSignInFailure(stateDir) {
  const reason = failures.get(stateDir);
  if (reason === undefined) return null;
  failures.delete(stateDir);
  return `The last OpenRouter sign-in did not finish: ${reason}`;
}

/**
 * The lines about a sign-in from the chat that finished since the last call, or null;
 * said once (the next eyes_run or eyes_stats answer starts with them).
 */
export function takeSignInNotice(stateDir) {
  const file = notices.get(stateDir);
  if (file === undefined) return null;
  notices.delete(stateDir);
  return `OpenRouter sign-in done: the key is stored in ${file}.\nTell the user: ${NO_LIMIT_LINE}.`;
}

// The same for the state folder of a tool call's ctx, on a server that signs in from the chat.
export function signInNoticeFor(ctx) {
  return chatSignInAllowed(ctx) ? takeSignInNotice(stateDirOf(ctx)) : null;
}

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
        let file;
        try {
          const key = await exchangeCode(new OpenRouter({ fetch, env }), { code, verifier });
          file = storeKey(stateDir, key);
        } catch (e) {
          // The browser's page says why, then the next call does.
          const reason = scrub(e.message, code, verifier);
          l.answer?.({ ok: false, reason });
          throw new Error(reason);
        }
        l.answer?.({ ok: true });
        log(`cheap-eyes: OpenRouter sign-in done; key stored in ${file}`);
        failures.delete(stateDir);
        notices.set(stateDir, file);
        return { ok: true, file };
      })
      .catch((e) => {
        const reason = scrub(e.message, verifier);
        log(`cheap-eyes: OpenRouter sign-in not finished: ${reason}`);
        failures.set(stateDir, reason);
        return { ok: false, reason };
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
  const refused = await networkRefused({ env, fetch: io.fetch });
  if (refused) {
    out(`cheap-eyes: no sign-in link: ${refused}`);
    return 1;
  }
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
  const refused = await networkRefused({ env, fetch: io.fetch });
  if (refused) {
    out(`cheap-eyes: no sign-in link: ${refused}`);
    return 1;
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
  failures.delete(stateDir);
  const stores = `OpenRouter then creates a key labelled "${KEY_LABEL}" for this computer; cheap-eyes stores it in ${keyPath(stateDir)} (readable by this user only).`;
  const r = io.noBrowser ? await pastedSignIn(stateDir, io, env, stores) : await browserSignIn(stateDir, io, env, stores);
  if (typeof r === 'number') return r;
  if (!r.ok) {
    out(`cheap-eyes: sign-in not finished: ${r.reason}`);
    failures.delete(stateDir);
    return 1;
  }
  notices.delete(stateDir);
  out(`Signed in: key stored in ${r.file}.`);
  if (before !== null) out(`The key stored before is no longer used, but it still exists in your OpenRouter account: revoke it at ${KEYS_PAGE} if you do not need it.`);
  // A key from this sign-in never has a limit (see NO_LIMIT_LINE).
  out(`WARNING: ${NO_LIMIT_LINE}. The key's page: ${keySettingsUrl(readStoredKey(stateDir))}`);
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

// For tests: forget every waiting sign-in (their listeners close on their own timers)
// and every reason kept for the next call.
export function resetSignIns() {
  pending.clear();
  failures.clear();
  notices.clear();
}

/**
 * The check before a sign-in link: one unauthenticated request for the public ZDR list
 * (cached as every catalogue call). Returns the region text when OpenRouter refuses this
 * network (HTTP 403), else null: any other failure leaves the link to be tried.
 */
export async function networkRefused({ env = process.env, fetch = globalThis.fetch } = {}) {
  try {
    await new OpenRouter({ fetch, env }).zdrEndpoints();
    return null;
  } catch (e) {
    if (!(e instanceof ApiError)) throw e;
    if (e.status !== 403 || !e.region) return null;
    // The request and OpenRouter's words ("GET /endpoints/zdr: HTTP 403 (…)"), then what to do.
    const request = e.message.slice(0, Math.max(0, e.message.indexOf(': OpenRouter refuses'))) || 'HTTP 403';
    return `OpenRouter refused this computer's request (${request}), so it would refuse the key exchange after the sign-in too. ${regionBlockedText(env)}`;
  }
}

/**
 * The answer of a local server without a usable key: the sign-in link for the agent to
 * show, or, when the listener cannot start, how to get a key otherwise. `refused`: the
 * stored key was refused by OpenRouter (HTTP 401).
 */
export async function signInText(ctx, deps = {}, { refused = false, failure = undefined } = {}) {
  const stateDir = stateDirOf(ctx);
  const now = deps.now ?? (() => Date.now());
  const env = deps.env ?? process.env;
  const fetch = deps.fetch ?? globalThis.fetch;
  const why = refused
    ? `the OpenRouter key stored in ${keyPath(stateDir)} was refused by OpenRouter (HTTP 401; revoked or deleted?)`
    : 'no OpenRouter key on this computer yet';
  // `failure`: null when the caller said it already.
  const last = failure === undefined ? takeSignInFailure(stateDir) : failure;
  const head = last ? [last] : [];
  const blocked = await networkRefused({ env, fetch });
  if (blocked) {
    return [...head, `OpenRouter sign-in needed: ${why}, but no sign-in link is given: ${blocked}`, 'Tell the user this; once the proxy is set and the server restarted, ask again and the sign-in link comes.'].join('\n');
  }
  let s;
  try {
    s = await startSignIn({ stateDir, env, fetch, now, listen: deps.listen, timeoutMs: deps.signInTimeoutMs, log: deps.log });
  } catch (e) {
    return [...head, `OpenRouter sign-in needed: ${why}, and the sign-in cannot start here (cannot listen on this computer's loopback address: ${e.code ?? e.message}). Run \`cheap-eyes login\` in a terminal, or: ${noKeyText(env)}`].join('\n');
  }
  const minutes = Math.max(1, Math.ceil((s.expiresAt - now()) / 60e3));
  // The link only, as data for the agent: the key is never part of this text.
  return [
    ...head,
    `OpenRouter sign-in needed: ${why}. Show the user ${last ? 'the line above, ' : ''}this link and the two sentences after it:`,
    s.url,
    `Signing in there makes OpenRouter create a key labelled "${KEY_LABEL}" for this computer, which cheap-eyes keeps in its state folder. After signing in, ask again (the link works for ${minutes} more minute${minutes === 1 ? '' : 's'}).`,
  ].join('\n');
}
