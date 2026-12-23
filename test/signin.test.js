// The OpenRouter sign-in from the chat, the stored key, `cheap-eyes login` / `logout`.
// No browser is opened and nothing leaves the machine: OpenRouter is a stub and the
// browser's answer is a local request to the loopback listener. Fake keys only. scan-secrets:allow-file
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { checkConfig } from '../src/check-config.js';
import { capFromEnv, loadConfig, parseConfig } from '../src/config.js';
import { createHttpHandler } from '../src/http.js';
import { Ledger } from '../src/budget.js';
import { clearCatalogCache } from '../src/openrouter.js';
import { capAction } from '../src/actions.js';
import { answerPage as pageOf, keySettingsUrl, listenForCode } from '../src/pkce.js';
import { eyesRun } from '../src/run.js';
import { createServer } from '../src/server.js';
import { keyPath, login, logout, NO_LIMIT_LINE, readStoredKey, resetSignIns, resolveKey, signInNoticeFor, startSignIn, storeKey } from '../src/signin.js';
import { eyesStats } from '../src/stats.js';
import { CLI_ARGS, isolatedEnv, tmpDir } from './helpers.js';
import { openRouterStub, STUB_KEY } from './openrouter-stub.js';

const ENV_KEY = 'sk-or-v1-FAKE-ENV-KEY-1111111111111111111111111111111111111111';
const OTHER_KEY = 'sk-or-v1-FAKE-OLD-KEY-2222222222222222222222222222222222222222';

let savedKey;
beforeEach(() => {
  clearCatalogCache();
  resetSignIns();
  // The developer's own key must not reach these tests.
  savedKey = process.env.CHEAP_EYES_OPENROUTER_KEY;
  delete process.env.CHEAP_EYES_OPENROUTER_KEY;
});
afterEach(() => {
  if (savedKey !== undefined) process.env.CHEAP_EYES_OPENROUTER_KEY = savedKey;
});

function get(url) {
  return new Promise((resolve, reject) => {
    http
      .get(url, (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode));
      })
      .on('error', reject);
  });
}

// A page of the loopback listener: { status, body }.
function getPage(url) {
  return new Promise((resolve, reject) => {
    http
      .get(url, (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (d) => (body += d));
        res.on('end', () => resolve({ status: res.statusCode, body }));
      })
      .on('error', reject);
  });
}

function callbackUrl(link, code) {
  const u = new URL(link);
  const cb = new URL(u.searchParams.get('callback_url'));
  cb.hostname = '127.0.0.1';
  return `${cb}?code=${code}&state=${u.searchParams.get('state')}`;
}

// The browser's answer to a sign-in link: the callback with `code` and the link's state.
function answer(link, code = 'code-ok') {
  return get(callbackUrl(link, code));
}

// The same, with the page the browser shows.
const answerWithPage = (link, code = 'code-ok') => getPage(callbackUrl(link, code));

// OpenRouter refusing this network, as seen from a refused region (2026-12-12).
const DENIED_BODY = '{ "success": false, "error": "Access denied by security policy." }';
const denied = () => new Response(DENIED_BODY, { status: 403, headers: { 'content-type': 'application/json' } });

// The chat sign-in's listener and timer are unref'd (a stdio server is kept alive by its
// stdin). A test that waits for a sign-in to end keeps the event loop alive itself until
// it settles; otherwise the loop may run out first (seen on Linux).
async function held(p) {
  const keep = setInterval(() => {}, 1000);
  try {
    return await p;
  } finally {
    clearInterval(keep);
  }
}

const LINK_RE = /^https:\/\/openrouter\.ai\/auth\?callback_url=http%3A%2F%2Flocalhost%3A\d+%2Fcallback&code_challenge=[\w-]+&code_challenge_method=S256&key_label=cheap-eyes&state=[0-9a-f]{32}$/m;
const linkOf = (text) => LINK_RE.exec(text)?.[0];

// A local server's ctx (chatSignIn, as cli.js sets it for stdio) and a stubbed OpenRouter.
// `fail`: { path: status } answers for /models/user or /chat/completions.
// `raw`: { path: () => Response } answers that replace the stub's (counted in calls too).
function setup({ fail = {}, raw = {}, chatSignIn = true, remote = false } = {}) {
  const d = tmpDir();
  const root = path.join(d, 'notes');
  fs.mkdirSync(root);
  const file = path.join(root, 'a.log');
  fs.writeFileSync(file, 'line one\nERROR two\nline three\n');
  const config = parseConfig({ read_roots: [root], models: { m: { ids: ['vendor/small-a'] } }, defaults: { extract: 'm', draft: 'm', edits: 'm' } });
  const stateDir = path.join(d, 'state');
  const stub = openRouterStub({ limit: null });
  const fetch = async (url, init = {}) => {
    const p = new URL(String(url)).pathname.replace('/api/v1', '');
    if (raw[p]) {
      const r = raw[p](init);
      if (r) {
        stub.calls.push({ url: String(url), auth: init.headers?.authorization ?? null, body: init.body ? JSON.parse(init.body) : null });
        return r;
      }
    }
    if (fail[p]) {
      stub.calls.push({ url: String(url), auth: init.headers?.authorization ?? null });
      return new Response(JSON.stringify({ error: { code: fail[p], message: 'User not found.' } }), { status: fail[p], headers: { 'content-type': 'application/json' } });
    }
    return stub.fetch(url, init);
  };
  const logs = [];
  return {
    d,
    file,
    stateDir,
    calls: stub.calls,
    logs,
    ctx: { config, stateDir: { path: stateDir }, resultsDir: path.join(stateDir, 'results'), ...(chatSignIn ? { chatSignIn: true } : {}), ...(remote ? { remote: true } : {}) },
    deps: { fetch, env: {}, ledger: new Ledger(stateDir), sleep: async () => {}, log: (m) => logs.push(m) },
  };
}

const run = (s, extra = {}) => eyesRun({ task: 'quote ERROR lines', mode: 'extract', files: [s.file], ...extra }, s.ctx, s.deps);
const message = async (p) => {
  try {
    await p;
  } catch (e) {
    return e.message;
  }
  assert.fail('expected a refusal');
};

test('no key on a local server: the sign-in link at once, without blocking; no model call', async () => {
  const s = setup();
  const t0 = Date.now();
  const text = await message(run(s));
  assert.ok(Date.now() - t0 < 5000, 'answers without waiting for the browser');
  assert.match(text, /^OpenRouter sign-in needed: no OpenRouter key on this computer yet\. Show the user this link and the two sentences after it:\n/);
  assert.ok(linkOf(text), text);
  assert.match(text, /Signing in there makes OpenRouter create a key labelled "cheap-eyes" for this computer, which cheap-eyes keeps in its state folder\. After signing in, ask again \(the link works for 10 more minutes\)\.$/);
  // Only the check that OpenRouter answers this network: the public ZDR list, no key.
  assert.deepEqual(s.calls.map((c) => [new URL(c.url).pathname, c.auth]), [['/api/v1/endpoints/zdr', null]], 'nothing else sent to OpenRouter');
  // A call while it waits gets the same link; eyes_stats too.
  assert.equal(linkOf(await message(run(s))), linkOf(text));
  const stats = await eyesStats({}, s.ctx, s.deps);
  assert.equal(linkOf(stats), linkOf(text));
  assert.match(stats, /^missing: OpenRouter sign-in needed/m);
  assert.match(stats, /^key source: none$/m);
  // dry_run and grep need no key and start nothing new.
  const dry = await run(s, { dry_run: true });
  assert.match(dry.header, /DRY RUN/);
});

test('the browser answer: the key is stored owner-only, the next call uses it, and the key is in no output or log', async () => {
  const s = setup();
  const first = await message(run(s));
  const link = linkOf(first);
  const waiting = await startSignIn({ stateDir: s.stateDir, fetch: s.deps.fetch, env: {} });
  assert.equal(waiting.reused, true);
  assert.equal(waiting.url, link);
  // The page comes once the key is stored, and says so.
  const page = await answerWithPage(link);
  assert.equal(page.status, 200);
  assert.match(page.body, /<h1>Signed in \u2014 key stored<\/h1><p>You can close this tab and go back to the chat\. Note: this key has no spending limit: set one at openrouter\.ai -&gt; Keys -&gt; cheap-eyes \(it is the real ceiling\)\.<\/p>/);
  const done = await held(waiting.finished);
  assert.deepEqual(done, { ok: true, file: keyPath(s.stateDir) });
  assert.equal(readStoredKey(s.stateDir), STUB_KEY);
  const exchange = s.calls.find((c) => c.url.endsWith('/auth/keys'));
  assert.equal(exchange.body.code, 'code-ok');
  assert.equal(exchange.body.code_challenge_method, 'S256');
  assert.equal(exchange.auth, null, 'the exchange carries no key');
  if (process.platform !== 'win32') assert.equal(fs.statSync(keyPath(s.stateDir)).mode & 0o777, 0o600);
  assert.equal(fs.readdirSync(s.stateDir).filter((n) => n.includes('.tmp-')).length, 0, 'no temporary file left');

  // The next calls use the stored key.
  const r = await run(s);
  assert.equal(r.status, 'done');
  const chat = s.calls.find((c) => c.url.endsWith('/chat/completions'));
  assert.equal(chat.auth, `Bearer ${STUB_KEY}`);
  const stats = await eyesStats({}, s.ctx, s.deps);
  assert.match(stats, new RegExp(`^key source: stored file ${keyPath(s.stateDir).replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')} \\(from the sign-in\\)$`, 'm'));
  assert.match(stats, /^key: limit none/m);
  // The first answer after the sign-in says it is done and that the key has no limit, once.
  assert.match(stats, /^eyes_stats\nOpenRouter sign-in done: the key is stored in .*openrouter-key\.\nTell the user: this key has no spending limit: set one at openrouter\.ai -> Keys -> cheap-eyes \(it is the real ceiling\)\.\n/);
  assert.equal(stats.split(NO_LIMIT_LINE).length, 2, 'the no-limit line once');
  const again = await eyesStats({}, s.ctx, s.deps);
  assert.doesNotMatch(again, /sign-in done/);
  assert.match(again, /^key: limit none.*\nthis key has no spending limit: set one at openrouter\.ai -> Keys -> cheap-eyes \(it is the real ceiling\)$/m);
  const cfg = await checkConfig({ env: isolatedEnv(s.d, { CHEAP_EYES_STATE_DIR: s.stateDir }), cwd: s.d, homedir: s.d });
  assert.match(cfg.text, /^openrouter key: set \(stored file .* \(from the sign-in\)\)$/m);
  // Who can open the key file: on Windows the real access list (src/file-access.js).
  assert.match(cfg.text, process.platform === 'win32' ? /^key file: {7}this user and SYSTEM only \(inheritance off\)$/m : /^key file: {7}this user only \(mode 600\)$/m);

  const files = fs.readdirSync(s.ctx.resultsDir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile()).map((entry) => fs.readFileSync(path.join(entry.parentPath, entry.name), 'utf8'));
  const outputs = [first, stats, again, r.header, cfg.text, ...s.logs, ...files];
  for (const o of outputs) assert.ok(!o.includes(STUB_KEY), `key found in: ${o.slice(0, 200)}`);
  assert.ok(!fs.readFileSync(path.join(s.stateDir, 'usage.jsonl'), 'utf8').includes(STUB_KEY));
  assert.deepEqual(s.logs, [`cheap-eyes: OpenRouter sign-in done; key stored in ${keyPath(s.stateDir)}`]);
});

test('a denied sign-in or an expired link: the next call gets a new link', async () => {
  const s = setup();
  const first = linkOf(await message(run(s)));
  const cb = new URL(new URL(first).searchParams.get('callback_url'));
  cb.hostname = '127.0.0.1';
  const waiting = await startSignIn({ stateDir: s.stateDir, env: {} });
  assert.equal(waiting.reused, true);
  assert.equal(await get(`${cb}`), 200, 'denied: no code');
  assert.deepEqual(await held(waiting.finished), { ok: false, reason: 'access was not granted (OpenRouter returned no code)' });
  const second = linkOf(await message(run(s)));
  assert.ok(second && second !== first, 'a new link after the denied one');
  assert.match(s.logs.join('\n'), /sign-in not finished: access was not granted/);
  // Past its time the waiting link is not handed out again.
  let clock = Date.now();
  const later = { ...s.deps, now: () => clock };
  resetSignIns();
  const a = linkOf(await message(eyesRun({ task: 't', mode: 'extract', files: [s.file] }, s.ctx, later)));
  assert.equal(linkOf(await message(eyesRun({ task: 't', mode: 'extract', files: [s.file] }, s.ctx, later))), a);
  clock += 11 * 60e3;
  const b = linkOf(await message(eyesRun({ task: 't', mode: 'extract', files: [s.file] }, s.ctx, later)));
  assert.ok(b && b !== a, 'a new link after expiry');
});

test('the listener times out on its own and the next call starts again', async () => {
  const s = setup();
  s.deps.signInTimeoutMs = 100;
  const first = linkOf(await message(run(s)));
  const w = await startSignIn({ stateDir: s.stateDir, env: {} });
  assert.deepEqual(await held(w.finished), { ok: false, reason: 'no answer from the browser within 0 s' });
  const second = linkOf(await message(run(s)));
  assert.ok(second && second !== first);
  assert.equal(readStoredKey(s.stateDir), null);
});

test('precedence: env CHEAP_EYES_OPENROUTER_KEY over the stored key', async () => {
  const s = setup();
  storeKey(s.stateDir, OTHER_KEY);
  assert.deepEqual(resolveKey({ env: { CHEAP_EYES_OPENROUTER_KEY: ENV_KEY }, stateDir: s.stateDir }), { key: ENV_KEY, source: 'env', file: keyPath(s.stateDir) });
  assert.deepEqual(resolveKey({ env: {}, stateDir: s.stateDir }), { key: OTHER_KEY, source: 'file', file: keyPath(s.stateDir) });
  // An empty value or an unfilled extension placeholder is no key: the stored one counts.
  assert.equal(resolveKey({ env: { CHEAP_EYES_OPENROUTER_KEY: '${user_config.openrouter_key}' }, stateDir: s.stateDir }).source, 'file');
  assert.equal(resolveKey({ env: { CHEAP_EYES_OPENROUTER_KEY: '' }, stateDir: s.stateDir }).source, 'file');
  const r = await eyesRun({ task: 't', mode: 'extract', files: [s.file] }, s.ctx, { ...s.deps, env: { CHEAP_EYES_OPENROUTER_KEY: ENV_KEY } });
  assert.equal(r.status, 'done');
  assert.equal(s.calls.find((c) => c.url.endsWith('/chat/completions')).auth, `Bearer ${ENV_KEY}`);
  const stats = await eyesStats({}, s.ctx, { ...s.deps, env: { CHEAP_EYES_OPENROUTER_KEY: ENV_KEY } });
  assert.match(stats, /^key source: env CHEAP_EYES_OPENROUTER_KEY$/m);
  assert.ok(!stats.includes(ENV_KEY) && !stats.includes(OTHER_KEY));
  const cfg = await checkConfig({ env: isolatedEnv(s.d, { CHEAP_EYES_STATE_DIR: s.stateDir, CHEAP_EYES_OPENROUTER_KEY: ENV_KEY }), cwd: s.d, homedir: s.d });
  assert.match(cfg.text, /^openrouter key: set \(env CHEAP_EYES_OPENROUTER_KEY\)$/m);
  const none = await checkConfig({ env: isolatedEnv(s.d, { CHEAP_EYES_STATE_DIR: path.join(s.d, 'empty') }), cwd: s.d, homedir: s.d });
  assert.match(none.text, /^openrouter key: NOT set \(env CHEAP_EYES_OPENROUTER_KEY, or sign in: `cheap-eyes login`, or from the chat on a local server\)$/m);
});

test('a stored key refused with 401: said so, with the sign-in link again (eyes_run, eyes_stats, a failed job)', async () => {
  const s = setup({ fail: { '/models/user': 401, '/key': 401 } });
  storeKey(s.stateDir, OTHER_KEY);
  const text = await message(run(s));
  assert.match(text, new RegExp(`^OpenRouter sign-in needed: the OpenRouter key stored in .*openrouter-key was refused by OpenRouter \\(HTTP 401; revoked or deleted\\?\\)\\. Show the user this link`));
  assert.ok(linkOf(text));
  assert.equal(s.calls.filter((c) => c.url.endsWith('/chat/completions')).length, 0);
  const stats = await eyesStats({}, s.ctx, s.deps);
  assert.match(stats, /^key: OpenRouter sign-in needed: the OpenRouter key stored in /m);
  assert.equal(linkOf(stats), linkOf(text));
  for (const o of [text, stats]) assert.ok(!o.includes(OTHER_KEY));

  // The account list was answered before (cached), the chat call is refused.
  const j = setup({ fail: { '/chat/completions': 401 } });
  storeKey(j.stateDir, OTHER_KEY);
  const failed = await message(run(j));
  assert.match(failed, /HTTP 401/);
  assert.match(failed, /\n\nOpenRouter sign-in needed: the OpenRouter key stored in /);
  assert.ok(linkOf(failed));

  // An env key refused the same way keeps the old answer: no sign-in.
  const e = setup({ fail: { '/models/user': 401, '/chat/completions': 401 } });
  const envFailed = await message(eyesRun({ task: 't', mode: 'extract', files: [e.file] }, e.ctx, { ...e.deps, env: { CHEAP_EYES_OPENROUTER_KEY: ENV_KEY } }));
  assert.doesNotMatch(envFailed, /sign-in/);
});

test('a server that is not local never starts the sign-in: remote ctx, no chatSignIn, and over HTTP', async () => {
  let listened = 0;
  const listen = async () => {
    listened++;
    throw new Error('must not listen');
  };
  for (const opts of [{ remote: true }, { chatSignIn: false }]) {
    const s = setup(opts);
    s.deps.listen = listen;
    const text = await message(run(s));
    assert.match(text, /^OpenRouter key is not set: set the environment variable CHEAP_EYES_OPENROUTER_KEY/);
    const stats = await eyesStats({}, s.ctx, s.deps);
    assert.match(stats, /^missing: OpenRouter key is not set/m);
    assert.doesNotMatch(stats, /openrouter\.ai\/auth/);
  }
  assert.equal(listened, 0);
  // Over HTTP the handler marks every server remote, even from a ctx that has chatSignIn.
  const s = setup();
  const server = http.createServer(createHttpHandler(s.ctx, { token: 'FAKE-test-token-0123456789abcdefghijklmnop', host: '127.0.0.1' }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: 'Bearer FAKE-test-token-0123456789abcdefghijklmnop', 'mcp-protocol-version': '2025-06-18' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'eyes_run', arguments: { task: 't', mode: 'extract', files: [s.file] } } }),
    });
    const body = await res.text();
    assert.match(body, /OpenRouter key is not set/);
    assert.doesNotMatch(body, /sign-in|openrouter\.ai\/auth/);
  } finally {
    await new Promise((r) => server.close(r));
  }
  // The stdio server of the CLI is the one place that sets it.
  const cli = fs.readFileSync(path.join(import.meta.dirname, '..', 'src', 'cli.js'), 'utf8');
  assert.equal(cli.match(/chatSignIn: true/g)?.length, 1);
  assert.ok(createServer);
});

test('cheap-eyes login: the link, the browser answer, the key stored; the key is not printed', async () => {
  const s = setup();
  storeKey(s.stateDir, OTHER_KEY);
  const lines = [];
  let opened = null;
  const code = await held(login(s.stateDir, {
    out: (l) => lines.push(l),
    env: {},
    fetch: s.deps.fetch,
    openBrowser: (url) => {
      opened = url;
      setImmediate(() => answer(url));
    },
  }));
  assert.equal(code, 0, lines.join('\n'));
  assert.match(opened, LINK_RE);
  assert.ok(lines.includes(opened), 'the link is printed');
  assert.equal(readStoredKey(s.stateDir), STUB_KEY);
  const text = lines.join('\n');
  assert.match(text, /Signed in: key stored in .*openrouter-key\./);
  assert.match(text, /The key stored before is no longer used, but it still exists in your OpenRouter account/);
  assert.ok(text.includes(`WARNING: this key has no spending limit: set one at openrouter.ai -> Keys -> cheap-eyes (it is the real ceiling). The key's page: ${keySettingsUrl(STUB_KEY)}`));
  assert.ok(!text.includes(STUB_KEY) && !text.includes(OTHER_KEY));
});

test('cheap-eyes login --no-browser: the headless link and the pasted code, as init; no listener, no browser', async () => {
  const s = setup();
  const lines = [];
  const asked = [];
  let listened = 0;
  const io = (answer) => ({
    out: (l) => lines.push(l),
    env: {},
    fetch: s.deps.fetch,
    noBrowser: true,
    isTTY: true,
    ask: async (q) => (asked.push(q), answer),
    listen: async () => (listened++, assert.fail('no listener')),
    openBrowser: () => assert.fail('no browser'),
  });
  assert.equal(await login(s.stateDir, io('code-ok')), 0, lines.join('\n'));
  const link = new URL(lines.find((l) => l.startsWith('https://openrouter.ai/auth')));
  assert.equal(link.searchParams.get('callback_url'), null);
  assert.equal(link.searchParams.get('state'), null);
  assert.equal(link.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(link.searchParams.get('key_label'), 'cheap-eyes');
  assert.deepEqual(asked, ['Code from the page: ']);
  assert.ok(lines.includes('Open this link, sign in and approve; the page then shows a code:'));
  assert.equal(readStoredKey(s.stateDir), STUB_KEY);
  const exchange = s.calls.find((c) => c.url.endsWith('/auth/keys'));
  assert.equal(exchange.body.code, 'code-ok');
  assert.equal(link.searchParams.get('code_challenge'), createHash('sha256').update(exchange.body.code_verifier).digest('base64url'));
  assert.match(lines.join('\n'), /Signed in: key stored in /);
  assert.ok(!lines.join('\n').includes(STUB_KEY));
  assert.equal(listened, 0);

  // A wrong code, no code, no terminal: nothing stored.
  const t = setup();
  lines.length = 0;
  assert.equal(await login(t.stateDir, { ...io('wrong-code'), fetch: t.deps.fetch }), 1);
  assert.match(lines.join('\n'), /sign-in not finished: OpenRouter did not give a key for that code: POST \/auth\/keys: HTTP 403/);
  assert.equal(await login(t.stateDir, { ...io(''), fetch: t.deps.fetch }), 1);
  assert.match(lines.join('\n'), /sign-in not finished: no code was pasted/);
  assert.equal(await login(t.stateDir, { ...io('code-ok'), fetch: t.deps.fetch, isTTY: false }), 2);
  assert.match(lines.join('\n'), /login --no-browser needs the code pasted on a terminal/);
  assert.equal(readStoredKey(t.stateDir), null);
  // The CLI takes only --no-browser after login.
  const help = spawnSync(process.execPath, [...CLI_ARGS, 'login', '--browser'], { env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ...isolatedEnv(t.d, { CHEAP_EYES_STATE_DIR: t.stateDir }) }, cwd: t.d, encoding: 'utf8' });
  assert.equal(help.status, 2);
  assert.match(help.stderr, /login takes only --no-browser/);
});

test('cheap-eyes logout: deletes the stored key, says it lives on in the account and where to revoke it', async () => {
  const s = setup();
  storeKey(s.stateDir, OTHER_KEY);
  const lines = [];
  assert.equal(logout(s.stateDir, { out: (l) => lines.push(l), env: {} }), 0);
  assert.equal(fs.existsSync(keyPath(s.stateDir)), false);
  const text = lines.join('\n');
  assert.match(text, /^Deleted .*openrouter-key\.$/m);
  assert.ok(text.includes(`The key still exists in your OpenRouter account and works for anyone who has it: revoke it at ${keySettingsUrl(OTHER_KEY)}`));
  assert.ok(!text.includes(OTHER_KEY));
  const again = [];
  logout(s.stateDir, { out: (l) => again.push(l), env: {} });
  assert.match(again.join('\n'), /^No stored key in .*: nothing to delete\.$/);

  // The CLI command, with the state folder from the environment.
  storeKey(s.stateDir, OTHER_KEY);
  const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ...isolatedEnv(s.d, { HOME: s.d, USERPROFILE: s.d, CHEAP_EYES_STATE_DIR: s.stateDir }) };
  const r = spawnSync(process.execPath, [...CLI_ARGS, 'logout'], { env, cwd: s.d, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^Deleted /);
  assert.equal(fs.existsSync(keyPath(s.stateDir)), false);
  assert.ok(!r.stdout.includes(OTHER_KEY) && !r.stderr.includes(OTHER_KEY));
  const help = spawnSync(process.execPath, [...CLI_ARGS, '--help'], { env, cwd: s.d, encoding: 'utf8' });
  assert.match(help.stdout, /cheap-eyes login /);
  assert.match(help.stdout, /cheap-eyes logout /);
});

test('the stored key file: trimmed, empty means none, a non-key is refused', () => {
  const d = tmpDir();
  assert.equal(readStoredKey(d), null);
  fs.writeFileSync(keyPath(d), '\n');
  assert.equal(readStoredKey(d), null);
  assert.throws(() => storeKey(d, 'two words'), /not a key/);
  assert.throws(() => storeKey(d, ''), /not a key/);
  storeKey(d, `  ${OTHER_KEY}\n`);
  assert.equal(fs.readFileSync(keyPath(d), 'utf8'), `${OTHER_KEY}\n`);
});

// ---- the extension's price cap fields ----

test('the price cap from CHEAP_EYES_MAX_PRICE_IN / _OUT (the extension fields) reaches the config', () => {
  const d = tmpDir();
  const base = isolatedEnv(d, { CHEAP_EYES_STATE_DIR: path.join(d, 'state') });
  const loaded = loadConfig({ env: { ...base, CHEAP_EYES_MAX_PRICE_IN: '0.5', CHEAP_EYES_MAX_PRICE_OUT: '2' }, cwd: d, homedir: d });
  assert.deepEqual(loaded.config.max_price_usd_per_mtok, { in: 0.5, out: 2 });
  assert.equal(loaded.sources.max_price_usd_per_mtok, 'env CHEAP_EYES_MAX_PRICE_IN, CHEAP_EYES_MAX_PRICE_OUT');
  // Unfilled fields: the launcher's placeholders or empty values are no cap.
  const empty = loadConfig({ env: { ...base, CHEAP_EYES_MAX_PRICE_IN: '${user_config.max_price_in}', CHEAP_EYES_MAX_PRICE_OUT: '' }, cwd: d, homedir: d });
  assert.equal(empty.config.max_price_usd_per_mtok, undefined);
  assert.throws(() => capFromEnv({ CHEAP_EYES_MAX_PRICE_IN: '1' }), (e) => e.name === 'ConfigError' && e.envVar === 'CHEAP_EYES_MAX_PRICE_OUT' && /needs both/.test(e.message));
  assert.throws(() => capFromEnv({ CHEAP_EYES_MAX_PRICE_IN: '1', CHEAP_EYES_MAX_PRICE_OUT: '0' }), /CHEAP_EYES_MAX_PRICE_OUT: must be a positive number/);
  assert.throws(() => capFromEnv({ CHEAP_EYES_MAX_PRICE_IN: 'cheap', CHEAP_EYES_MAX_PRICE_OUT: '1' }), /CHEAP_EYES_MAX_PRICE_IN: must be a positive number/);
  // Without a cap the extension's action names its fields.
  assert.equal(capAction({ settingsUi: 'the extension settings in Claude Desktop' }), 'fill both Price cap fields (in and out, USD per 1M tokens) in the extension settings in Claude Desktop and restart the server');
});

test('the extension manifest: key optional, the cap fields passed as CHEAP_EYES_MAX_PRICE_IN / _OUT; check-config shows the cap from them', async () => {
  const m = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '..', 'manifest.json'), 'utf8'));
  assert.equal(m.user_config.openrouter_key.required, false);
  assert.match(m.user_config.openrouter_key.description, /^Leave empty to sign in from the chat/);
  for (const [field, env] of [['max_price_in', 'CHEAP_EYES_MAX_PRICE_IN'], ['max_price_out', 'CHEAP_EYES_MAX_PRICE_OUT']]) {
    assert.equal(m.user_config[field].type, 'number');
    assert.equal(m.user_config[field].required, false);
    assert.equal(m.user_config[field].default, undefined, 'no default: the cap stays the user\'s choice');
    assert.equal(m.server.mcp_config.env[env], `\${user_config.${field}}`);
  }
  const d = tmpDir();
  const cfg = await checkConfig({ env: isolatedEnv(d, { CHEAP_EYES_STATE_DIR: path.join(d, 'state'), CHEAP_EYES_MAX_PRICE_IN: '1', CHEAP_EYES_MAX_PRICE_OUT: '4', CHEAP_EYES_SETTINGS_UI: 'the extension settings in Claude Desktop' }), cwd: d, homedir: d });
  assert.match(cfg.text, /^price cap: +in \$1 \/ out \$4 per 1M tokens +\(env CHEAP_EYES_MAX_PRICE_IN, CHEAP_EYES_MAX_PRICE_OUT\)$/m);
});

// ---- a sign-in that does not finish, and a network OpenRouter refuses ----

test('the key exchange refused with HTTP 403 (a refused region): the page says so, the next call starts with the reason, then a new link', async () => {
  const s = setup({ raw: { '/auth/keys': denied } });
  const first = linkOf(await message(run(s)));
  const code = 'code-FAKE-long-exchange-0001';
  const w = await startSignIn({ stateDir: s.stateDir, env: {}, fetch: s.deps.fetch });
  assert.equal(w.reused, true);
  const page = await answerWithPage(first, code);
  assert.equal(page.status, 200);
  assert.match(page.body, /<h1>Sign-in failed<\/h1>/);
  assert.match(page.body, /<p>Sign-in failed: POST \/auth\/keys: HTTP 403 \(Access denied by security policy\.\): OpenRouter refuses requests from this network \(some regions are blocked\)\. A proxy is needed: set a proxy for this install with `cheap-eyes set https_proxy http:\/\/host:port`/);
  assert.match(page.body, /; go back to the chat\.<\/p><\/body>/);
  assert.doesNotMatch(page.body, /Signed in/);
  await held(w.finished);
  const exchange = s.calls.find((c) => c.url.endsWith('/auth/keys'));
  assert.equal(exchange.body.code, code);

  const text = await message(run(s));
  const lines = text.split('\n');
  assert.match(lines[0], /^The last OpenRouter sign-in did not finish: POST \/auth\/keys: HTTP 403 \(Access denied by security policy\.\): OpenRouter refuses requests from this network \(some regions are blocked\)\. A proxy is needed: set a proxy for this install with `cheap-eyes set https_proxy http:\/\/host:port`/);
  assert.match(lines[1], /^OpenRouter sign-in needed: no OpenRouter key on this computer yet\. Show the user the line above, this link and the two sentences after it:$/);
  const second = linkOf(text);
  assert.ok(second && second !== first, 'a new link');
  for (const t of [text, page.body, ...s.logs]) {
    assert.ok(!t.includes(code), 'the code is in no text');
    assert.ok(!t.includes(exchange.body.code_verifier), 'the verifier is in no text');
  }
  // Said once.
  assert.doesNotMatch(await message(run(s)), /did not finish/);
  assert.equal(readStoredKey(s.stateDir), null);
});

test('eyes_stats after a sign-in that did not finish starts with the reason', async () => {
  const s = setup();
  s.deps.signInTimeoutMs = 100;
  const first = linkOf((await eyesStats({}, s.ctx, s.deps)));
  assert.ok(first);
  const w = await startSignIn({ stateDir: s.stateDir, env: {} });
  await held(w.finished);
  const stats = await eyesStats({}, s.ctx, s.deps);
  const lines = stats.split('\n');
  assert.equal(lines[0], 'eyes_stats');
  assert.equal(lines[1], 'The last OpenRouter sign-in did not finish: no answer from the browser within 0 s');
  assert.match(lines[2], /^missing: OpenRouter sign-in needed: no OpenRouter key on this computer yet\. Show the user this link/);
  assert.ok(linkOf(stats) && linkOf(stats) !== first);
  assert.doesNotMatch(await eyesStats({}, s.ctx, s.deps), /did not finish/);
});

test('before a link, OpenRouter refusing this network (HTTP 403) gets the proxy advice instead of a link; no listener', async () => {
  const s = setup({ raw: { '/endpoints/zdr': denied } });
  s.deps.listen = async () => assert.fail('no listener for a link that cannot work');
  const text = await message(run(s));
  assert.equal(
    text,
    "OpenRouter sign-in needed: no OpenRouter key on this computer yet, but no sign-in link is given: OpenRouter refused this computer's request (GET /endpoints/zdr: HTTP 403 (Access denied by security policy.)), so it would refuse the key exchange after the sign-in too. OpenRouter refuses requests from this network (some regions are blocked). A proxy is needed: set a proxy for this install with `cheap-eyes set https_proxy http://host:port` (a proxy in a region OpenRouter serves; http://<USER>:<PASS>@host:port when it needs a login), then restart the server (over stdio: restart the client, such as Claude Code, Codex or Claude Desktop); or set HTTPS_PROXY=<proxy URL> and NODE_USE_ENV_PROXY=1 in the environment of the server and restart it\nTell the user this; once the proxy is set and the server restarted, ask again and the sign-in link comes.",
  );
  const stats = await eyesStats({}, s.ctx, s.deps);
  assert.match(stats, /^missing: OpenRouter sign-in needed: no OpenRouter key on this computer yet, but no sign-in link is given: /m);
  assert.doesNotMatch(stats, /openrouter\.ai\/auth/);
  assert.ok(s.calls.every((c) => c.auth === null), 'the check carries no key');
});

test('a sign-in refused at the exchange, then the network refused: the reason first, then the proxy advice, no link', async () => {
  let blocked = false;
  const s = setup({ raw: { '/auth/keys': denied, '/endpoints/zdr': () => (blocked ? denied() : null) } });
  const first = linkOf(await message(run(s)));
  const w = await startSignIn({ stateDir: s.stateDir, env: {}, fetch: s.deps.fetch });
  assert.equal((await answerWithPage(first)).status, 200);
  await held(w.finished);
  blocked = true;
  clearCatalogCache();
  const text = await message(run(s));
  assert.match(text, /^The last OpenRouter sign-in did not finish: POST \/auth\/keys: HTTP 403 \(Access denied by security policy\.\): OpenRouter refuses requests/);
  assert.match(text, /\nOpenRouter sign-in needed: no OpenRouter key on this computer yet, but no sign-in link is given: /);
  assert.equal(linkOf(text), undefined);
});

test('cheap-eyes login: OpenRouter refusing the network gives no link; a refused exchange says why on the terminal and the page', async () => {
  const s = setup({ raw: { '/endpoints/zdr': denied } });
  const lines = [];
  const code = await login(s.stateDir, { out: (l) => lines.push(l), env: {}, fetch: s.deps.fetch, listen: async () => assert.fail('no listener'), openBrowser: () => assert.fail('no browser') });
  assert.equal(code, 1);
  assert.match(lines.join('\n'), /^cheap-eyes: no sign-in link: OpenRouter refused this computer's request \(GET \/endpoints\/zdr: HTTP 403 \(Access denied by security policy\.\)\)/);

  const t = setup({ raw: { '/auth/keys': denied } });
  const out = [];
  let page = null;
  const rc = await held(
    login(t.stateDir, {
      out: (l) => out.push(l),
      env: {},
      fetch: t.deps.fetch,
      openBrowser: (url) => setImmediate(async () => (page = await answerWithPage(url))),
    }),
  );
  assert.equal(rc, 1);
  assert.match(out.join('\n'), /cheap-eyes: sign-in not finished: POST \/auth\/keys: HTTP 403 \(Access denied by security policy\.\): OpenRouter refuses requests from this network/);
  for (let i = 0; i < 100 && !page; i++) await new Promise((r) => setTimeout(r, 20));
  assert.match(page.body, /Sign-in failed: POST \/auth\/keys: HTTP 403 .*; go back to the terminal\./);
  assert.equal(readStoredKey(t.stateDir), null);
});

test('the browser page: plain text escaped in HTML; "still finishing" when the exchange takes too long', async () => {
  const l = await listenForCode({ state: 's1', timeoutMs: 5000, backTo: 'the chat', pageWaitMs: 5000 });
  const p = getPage(`http://127.0.0.1:${l.port}/callback?code=c1&state=s1`);
  assert.equal(await l.done, 'c1');
  l.answer({ ok: false, reason: `<script>alert("x")</script> & 'y'` });
  const page = await p;
  assert.match(page.body, /<p>Sign-in failed: &lt;script&gt;alert\(&quot;x&quot;\)&lt;\/script&gt; &amp; &#39;y&#39;; go back to the chat\.<\/p>/);
  assert.doesNotMatch(page.body, /<script>/);
  // An OpenRouter answer with markup reaches the page escaped too.
  const s = setup({ raw: { '/auth/keys': () => new Response('{"error":"<img src=x onerror=alert(1)>"}', { status: 403 }) } });
  const link = linkOf(await message(run(s)));
  const e2e = await answerWithPage(link);
  assert.match(e2e.body, /HTTP 403 \(&lt;img src=x onerror=alert\(1\)&gt;\)/);
  assert.doesNotMatch(e2e.body, /<img/);

  const slow = await listenForCode({ state: 's2', timeoutMs: 5000, backTo: 'the chat', pageWaitMs: 50 });
  const late = await getPage(`http://127.0.0.1:${slow.port}/callback?code=c2&state=s2`);
  assert.match(late.body, /<h1>Still finishing<\/h1><p>cheap-eyes is still finishing the sign-in: check the chat\.<\/p>/);
  assert.equal(pageOf({ ok: true, what: 'key received' }, 'the terminal').includes('<h1>Signed in — key received</h1>'), true);
});

test('after a sign-in from the chat the next eyes_run answer starts with "done" and the no-limit line, once', async () => {
  const s = setup();
  const link = linkOf(await message(run(s)));
  const waiting = await startSignIn({ stateDir: s.stateDir, fetch: s.deps.fetch, env: {} });
  await answerWithPage(link);
  assert.equal((await held(waiting.finished)).ok, true);
  // server.js puts this before the eyes_run header; only where the chat signs in.
  assert.equal(signInNoticeFor({ ...s.ctx, chatSignIn: false }), null);
  assert.equal(signInNoticeFor(s.ctx), `OpenRouter sign-in done: the key is stored in ${keyPath(s.stateDir)}.\nTell the user: this key has no spending limit: set one at openrouter.ai -> Keys -> cheap-eyes (it is the real ceiling).`);
  assert.equal(signInNoticeFor(s.ctx), null, 'said once');
  // A key from the environment without a limit: the line without the label.
  const stats = await eyesStats({}, s.ctx, { ...s.deps, env: { CHEAP_EYES_OPENROUTER_KEY: ENV_KEY } });
  assert.match(stats, /^this key has no spending limit: set one at openrouter\.ai -> Keys \(it is the real ceiling\)$/m);
});
