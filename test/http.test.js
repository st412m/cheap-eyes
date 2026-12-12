// Fake keys and tokens only. scan-secrets:allow-file
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { parseConfig } from '../src/config.js';
import { authorize, createHttpHandler, isLocalBind, MAX_REQUEST_BODY_BYTES, sameSecret, validateToken } from '../src/http.js';
import { MAX_TOOL_INPUT_ELEMENTS, serverInstructions } from '../src/server.js';
import { CLI_ARGS, isolatedEnv, tmpDir, writeJson } from './helpers.js';

const TOKEN = 'FAKE-test-token-0123456789abcdefghijklmnop';
const logs = [];
let base;
let server;
let d;
let ctx;

before(async () => {
  d = tmpDir();
  const root = path.join(d, 'notes');
  fs.mkdirSync(root);
  fs.writeFileSync(path.join(root, 'a.md'), 'hello\n');
  const config = parseConfig({ read_roots: [root] });
  const stateDir = path.join(d, 'state');
  ctx = { config, stateDir: { path: stateDir }, resultsDir: path.join(stateDir, 'results') };
  // A localhost bind: the Host/Origin guards are armed.
  server = http.createServer(createHttpHandler(ctx, { token: TOKEN, host: '127.0.0.1', log: (m) => logs.push(m) }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => new Promise((r) => server.close(r)));

const INIT = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } } };

// A 2026-07-28 request: the _meta envelope in the body (protocolVersion and
// clientCapabilities are required) mirrored into MCP-Protocol-Version / Mcp-Method /
// Mcp-Name headers, per the spec's Streamable HTTP binding.
const MODERN_META = {
  'io.modelcontextprotocol/protocolVersion': '2026-07-28',
  'io.modelcontextprotocol/clientCapabilities': {},
  'io.modelcontextprotocol/clientInfo': { name: 't', version: '0' },
};
function modern(id, method, params = {}) {
  const headers = { 'mcp-protocol-version': '2026-07-28', 'mcp-method': method };
  if (method === 'tools/call') headers['mcp-name'] = params.name;
  return { body: { jsonrpc: '2.0', id, method, params: { ...params, _meta: MODERN_META } }, headers };
}

// Raw request, so Host and Origin can be set.
function raw(port, p, { host, origin, body = INIT } = {}) {
  return new Promise((resolve, reject) => {
    const headers = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
    if (host) headers.host = host;
    if (origin) headers.origin = origin;
    const req = http.request({ host: '127.0.0.1', port, path: p, method: 'POST', headers }, (res) => {
      let text = '';
      res.on('data', (c) => (text += c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text }));
    });
    req.on('error', reject);
    req.end(JSON.stringify(body));
  });
}

async function rpc(p, body, headers = {}) {
  const res = await fetch(base + p, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  const data = /^data: (.*)$/m.exec(text);
  try {
    json = JSON.parse(data ? data[1] : text);
  } catch {
    json = null;
  }
  return { status: res.status, headers: res.headers, text, json };
}

test('token: required, at least 32 chars, URL-safe; errors never echo it', () => {
  assert.throws(() => validateToken(undefined), /HTTP token is empty/);
  assert.throws(() => validateToken(''), /HTTP token is empty/);
  assert.throws(() => validateToken('short-FAKE'), /too short: 10 chars/);
  assert.throws(() => validateToken('FAKE/with/slashes/0123456789abcdefghijkl'), /may contain only/);
  for (const bad of ['short-FAKE', 'FAKE/with/slashes/0123456789abcdefghijkl']) {
    try {
      validateToken(bad);
    } catch (e) {
      assert.ok(!e.message.includes(bad));
    }
  }
  assert.equal(validateToken(TOKEN), TOKEN);
  assert.equal(sameSecret(TOKEN, TOKEN), true);
  assert.equal(sameSecret('x', TOKEN), false, 'different lengths compare safely');
});

test('authorize: secret path, bearer on /mcp, everything else', () => {
  const req = (url, authorization) => ({ url, headers: authorization === undefined ? {} : { authorization } });
  assert.equal(authorize(req(`/private_${TOKEN}/mcp`), TOKEN), 'ok');
  assert.equal(authorize(req(`/private_${TOKEN}/mcp?x=1`), TOKEN), 'ok');
  assert.equal(authorize(req(`/private_${TOKEN}x/mcp`), TOKEN), 'not_found');
  assert.equal(authorize(req('/mcp', `Bearer ${TOKEN}`), TOKEN), 'ok');
  assert.equal(authorize(req('/mcp', `bearer ${TOKEN}`), TOKEN), 'ok');
  assert.equal(authorize(req('/mcp', 'Bearer wrong'), TOKEN), 'unauthorized');
  assert.equal(authorize(req('/mcp', `Basic ${TOKEN}`), TOKEN), 'unauthorized');
  assert.equal(authorize(req('/mcp'), TOKEN), 'not_found', 'no header on /mcp: not found, not 401');
  assert.equal(authorize(req('/'), TOKEN), 'not_found');
  assert.equal(authorize(req(`/private_${TOKEN}/other`), TOKEN), 'not_found');
});

test('wrong path → bare 404 without WWW-Authenticate', async () => {
  for (const p of ['/', '/mcp', '/private_nope/mcp', `/private_${TOKEN}/`, '/sse']) {
    const r = await rpc(p, INIT);
    assert.equal(r.status, 404, p);
    assert.equal(r.text, '', p);
    assert.equal(r.headers.get('www-authenticate'), null, p);
  }
});

test('/.well-known/oauth-* → 404, so clients never start OAuth', async () => {
  for (const p of ['/.well-known/oauth-authorization-server', '/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp', '/.well-known/openid-configuration']) {
    const res = await fetch(base + p);
    assert.equal(res.status, 404, p);
    assert.equal(res.headers.get('www-authenticate'), null, p);
  }
});

test('wrong bearer → 401 (only when a header was sent), no WWW-Authenticate', async () => {
  const r = await rpc('/mcp', INIT, { authorization: 'Bearer FAKE-wrong-token-0123456789abcdefghijk' });
  assert.equal(r.status, 401);
  assert.equal(r.headers.get('www-authenticate'), null);
});

test('secret path and bearer both reach MCP; each request is a fresh stateless server', async () => {
  const viaPath = await rpc(`/private_${TOKEN}/mcp`, INIT);
  assert.equal(viaPath.status, 200, viaPath.text);
  assert.equal(viaPath.json.result.serverInfo.name, 'cheap-eyes');
  // HTTP: the agent is told the files are on the server, not on its machine; no host name.
  assert.match(viaPath.json.result.instructions, /^cheap-eyes over HTTP: reads files on the server only, not on the client's machine\./);
  assert.equal(viaPath.json.result.instructions, serverInstructions({ remote: true }));
  assert.equal(viaPath.headers.get('mcp-session-id'), null, 'stateless: no session id');
  const viaBearer = await rpc('/mcp', INIT, { authorization: `Bearer ${TOKEN}` });
  assert.equal(viaBearer.status, 200);
  const list = await rpc(`/private_${TOKEN}/mcp`, { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }, { 'mcp-protocol-version': '2025-06-18' });
  assert.equal(list.status, 200, list.text);
  assert.deepEqual(list.json.result.tools.map((t) => t.name).sort(), ['eyes_result', 'eyes_run', 'eyes_stats']);
  const stats = await rpc(`/private_${TOKEN}/mcp`, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'eyes_stats', arguments: {} } }, { 'mcp-protocol-version': '2025-06-18' });
  assert.match(stats.json.result.content[0].text, /^eyes_stats\n/);
});

test('2026-07-28 clients are served natively, through the secret path and through Bearer', async () => {
  for (const [p, auth] of [
    [`/private_${TOKEN}/mcp`, {}],
    ['/mcp', { authorization: `Bearer ${TOKEN}` }],
  ]) {
    const disc = modern(10, 'server/discover');
    const r = await rpc(p, disc.body, { ...disc.headers, ...auth });
    assert.equal(r.status, 200, r.text);
    assert.ok(r.json.result, r.text);
    assert.match(JSON.stringify(r.json.result), /2026-07-28/, 'the discover result names the modern revision');

    const list = modern(11, 'tools/list');
    const l = await rpc(p, list.body, { ...list.headers, ...auth });
    assert.equal(l.status, 200, l.text);
    assert.deepEqual(l.json.result.tools.map((t) => t.name).sort(), ['eyes_result', 'eyes_run', 'eyes_stats']);

    const call = modern(12, 'tools/call', { name: 'eyes_stats', arguments: {} });
    const c = await rpc(p, call.body, { ...call.headers, ...auth });
    assert.equal(c.status, 200, c.text);
    assert.match(c.json.result.content[0].text, /^eyes_stats\n/);
  }
});

test('2025 clients keep working without sessions (legacy: stateless)', async () => {
  const r = await rpc('/mcp', INIT, { authorization: `Bearer ${TOKEN}` });
  assert.equal(r.status, 200);
  assert.equal(r.json.result.protocolVersion, '2025-06-18');
  assert.equal(r.headers.get('mcp-session-id'), null);
});

test('a wrong path or token is refused before MCP, whatever the era', async () => {
  const disc = modern(20, 'server/discover');
  assert.equal((await rpc('/private_nope/mcp', disc.body, disc.headers)).status, 404);
  assert.equal((await rpc('/mcp', disc.body, disc.headers)).status, 404);
  assert.equal((await rpc('/mcp', disc.body, { ...disc.headers, authorization: 'Bearer FAKE-wrong-token-0123456789abcdefghijk' })).status, 401);
});

test('a request body over 1 MiB → 413 before MCP, in both eras', async () => {
  const big = 'x'.repeat(MAX_REQUEST_BODY_BYTES + 1);
  const legacy = await rpc('/mcp', { ...INIT, params: { ...INIT.params, pad: big } }, { authorization: `Bearer ${TOKEN}` });
  assert.equal(legacy.status, 413);
  assert.equal(legacy.json.error.code, -32000);
  assert.match(legacy.json.error.message, /must not exceed 1048576 bytes/);
  const call = modern(20, 'tools/call', { name: 'eyes_stats', arguments: {} });
  const r = await rpc(`/private_${TOKEN}/mcp`, { ...call.body, params: { ...call.body.params, pad: big } }, call.headers);
  assert.equal(r.status, 413);
  const port = server.address().port;
  const viaRaw = await raw(port, `/private_${TOKEN}/mcp`, { body: { ...INIT, params: { ...INIT.params, pad: big } } });
  assert.equal(viaRaw.status, 413);
  assert.equal(viaRaw.headers.connection, 'close');
});

test('50 oversized requests in a row: every one gets the 413, none a reset', async () => {
  const body = JSON.stringify({ ...INIT, params: { ...INIT.params, pad: 'x'.repeat(MAX_REQUEST_BODY_BYTES) } });
  const statuses = [];
  for (let i = 0; i < 50; i++) {
    const res = await fetch(`${base}/private_${TOKEN}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body,
    });
    await res.text();
    statuses.push(res.status);
  }
  assert.deepEqual(statuses, Array(50).fill(413));
});

// No body is sent at all: a server waiting for it would never answer (the test times out).
test('Content-Length far over the limit → 413 at once, the body is not waited for', { timeout: 30000 }, async () => {
  const port = server.address().port;
  const status = await new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path: `/private_${TOKEN}/mcp`,
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'content-length': String(64 * 1024 * 1024) },
      },
      (res) => {
        res.resume();
        resolve(res.statusCode);
      },
    );
    req.on('error', reject);
    req.flushHeaders();
  });
  assert.equal(status, 413);
});

test('invalid JSON → 400 JSON-RPC parse error; requests without a body still reach the SDK', async () => {
  const p = `${base}/private_${TOKEN}/mcp`;
  const accept = 'application/json, text/event-stream';
  const bad = await fetch(p, { method: 'POST', headers: { 'content-type': 'application/json', accept }, body: '{"jsonrpc":' });
  assert.equal(bad.status, 400);
  const json = await bad.json();
  assert.equal(json.error.code, -32700);
  assert.equal(json.id, null);
  const plain = await fetch(p, { method: 'POST', headers: { 'content-type': 'text/plain', accept }, body: '{}' });
  assert.equal(plain.status, 415, 'a non-JSON Content-Type is still the SDK 415');
  const del = await fetch(p, { method: 'DELETE', headers: { accept } });
  assert.equal(del.status, 405);
  const get = await fetch(p, { method: 'GET', headers: { accept } });
  assert.equal(get.status, 405);
});

// A refused request declares a body far over the limit but sends under 64 KiB of it:
// the server answers without reading, and the client is not left writing into a
// connection the kernel may reset (macOS).
test('a refused request (404 / 401) never has its body read', async () => {
  const touched = [];
  const handler = createHttpHandler(ctx, { token: TOKEN, host: '127.0.0.1' });
  const spy = http.createServer((req, res) => {
    let read = false;
    for (const name of ['on', 'once', 'addListener', 'prependListener']) {
      const orig = req[name];
      req[name] = function (ev, ...rest) {
        if (ev === 'data' || ev === 'readable') read = true;
        return orig.call(this, ev, ...rest);
      };
    }
    const origRead = req.read;
    req.read = function (...a) {
      read = true;
      return origRead.apply(this, a);
    };
    res.once('finish', () => touched.push(read));
    return handler(req, res);
  });
  await new Promise((r) => spy.listen(0, '127.0.0.1', r));
  try {
    const port = spy.address().port;
    const declared = String(64 * MAX_REQUEST_BODY_BYTES);
    const sent = 'x'.repeat(16 * 1024);
    // Resolves with the status; the request stays open (its body is incomplete) and is destroyed then.
    const refused = (p, headers = {}) =>
      new Promise((resolve, reject) => {
        const req = http.request(
          { host: '127.0.0.1', port, path: p, method: 'POST', agent: false, headers: { 'content-type': 'application/json', 'content-length': declared, ...headers } },
          (res) => {
            res.resume();
            resolve(res.statusCode);
            req.destroy();
          },
        );
        req.on('error', (e) => (e.code === 'ECONNRESET' ? undefined : reject(e)));
        req.write(sent);
      });
    assert.equal(await refused('/private_nope/mcp'), 404);
    assert.equal(await refused('/mcp'), 404);
    assert.equal(await refused('/mcp', { authorization: 'Bearer FAKE-wrong-token-0123456789abcdefghijk' }), 401);
    const ok = await raw(port, `/private_${TOKEN}/mcp`);
    assert.equal(ok.status, 200, 'an authorized request is read: the spy sees it');
    assert.deepEqual(touched, [false, false, false, true]);
  } finally {
    await new Promise((r) => spy.close(r));
  }
});

test('tool arguments over 2000 elements are refused before the handler, in both eras', async () => {
  const files = Array.from({ length: MAX_TOOL_INPUT_ELEMENTS + 1 }, (_, i) => `/x/${i}.md`);
  const args = { mode: 'grep', files, grep: { pattern: 'a' } };
  const legacy = await rpc(`/private_${TOKEN}/mcp`, { jsonrpc: '2.0', id: 21, method: 'tools/call', params: { name: 'eyes_run', arguments: args } }, { 'mcp-protocol-version': '2025-06-18' });
  assert.equal(legacy.status, 200, legacy.text);
  assert.equal(legacy.json.result.isError, true);
  assert.match(legacy.json.result.content[0].text, /more than the maximum of 2000 elements/);
  const call = modern(22, 'tools/call', { name: 'eyes_run', arguments: args });
  const r = await rpc(`/private_${TOKEN}/mcp`, call.body, call.headers);
  assert.match(JSON.stringify(r.json), /more than the maximum of 2000 elements/, r.text);
});

test('localhost bind: a foreign Host or Origin is refused with 403 by the SDK guards', async () => {
  const port = server.address().port;
  const p = `/private_${TOKEN}/mcp`;
  assert.equal((await raw(port, p)).status, 200, 'local Host passes');
  assert.equal((await raw(port, p, { host: 'evil.example.com' })).status, 403);
  assert.equal((await raw(port, p, { host: `localhost:${port}` })).status, 200);
  assert.equal((await raw(port, p, { origin: 'https://evil.example.com' })).status, 403);
  assert.equal((await raw(port, p, { origin: `http://localhost:${port}` })).status, 200);
  assert.equal((await raw(port, '/nope', { host: 'evil.example.com' })).status, 404, 'a wrong path is still a bare 404');
});

test('non-local bind: no Host/Origin checks, the token alone protects', async () => {
  const open = http.createServer(createHttpHandler(ctx, { token: TOKEN, host: '0.0.0.0' }));
  await new Promise((r) => open.listen(0, '127.0.0.1', r));
  try {
    const port = open.address().port;
    assert.equal((await raw(port, `/private_${TOKEN}/mcp`, { host: 'mcp.example.com', origin: 'https://claude.ai' })).status, 200);
    assert.equal((await raw(port, '/private_nope/mcp', { host: 'mcp.example.com' })).status, 404);
  } finally {
    await new Promise((r) => open.close(r));
  }
  assert.equal(isLocalBind('127.0.0.1'), true);
  assert.equal(isLocalBind('localhost'), true);
  assert.equal(isLocalBind('::1'), true);
  assert.equal(isLocalBind('0.0.0.0'), false);
  assert.equal(isLocalBind('192.0.2.10'), false);
});

// The lines logged while `send` runs. A line is written before its answer, so it is
// in place once the response has arrived.
async function linesOf(send) {
  const from = logs.length;
  await send();
  return logs.slice(from);
}

test('every answer >= 400 but 404 is logged once: method, status, reason, JSON-RPC method, MCP-Protocol-Version', async () => {
  const p = `/private_${TOKEN}/mcp`;
  const port = server.address().port;
  const sdk400 = await linesOf(async () => {
    const r = await rpc(p, { jsonrpc: '2.0', id: 30, method: 'tools/list', params: {} }, { 'mcp-protocol-version': '1999-01-01' });
    assert.equal(r.status, 400, r.text);
  });
  assert.equal(sdk400.length, 1, sdk400.join('\n'));
  assert.match(sdk400[0], /^cheap-eyes: http POST 400 \(.*[Uu]nsupported protocol version.*\) rpc tools\/list MCP-Protocol-Version 1999-01-01$/);

  const big = modern(31, 'tools/call', { name: 'eyes_stats', arguments: { pad: 'q'.repeat(MAX_REQUEST_BODY_BYTES + 1) } });
  assert.deepEqual(
    await linesOf(async () => assert.equal((await rpc(p, big.body, big.headers)).status, 413)),
    ['cheap-eyes: http POST 413 (request body over 1048576 bytes) MCP-Protocol-Version 2026-07-28'],
  );
  assert.deepEqual(await linesOf(() => rpc(p, '{not json')), ['cheap-eyes: http POST 400 (invalid JSON)']);
  for (const p404 of ['/private_nope/mcp', '/', '/.well-known/oauth-authorization-server']) {
    assert.deepEqual(await linesOf(async () => assert.equal((await rpc(p404, INIT)).status, 404)), [], `a 404 is not logged: ${p404}`);
  }
  assert.deepEqual(await linesOf(async () => assert.equal((await rpc('/mcp', INIT)).status, 404)), [], 'a 404 without credentials is not logged');
  assert.deepEqual(await linesOf(() => rpc('/mcp', INIT, { authorization: 'Bearer FAKE-wrong-token-0123456789abcdefghijk' })), ['cheap-eyes: http POST 401 (wrong bearer token)']);
  assert.deepEqual(await linesOf(() => raw(port, p, { host: 'evil.example.com' })), ['cheap-eyes: http POST 403 (Host not local)']);
  assert.deepEqual(await linesOf(() => raw(port, p, { origin: 'https://evil.example.com' })), ['cheap-eyes: http POST 403 (Origin not local)']);
  assert.deepEqual(await linesOf(async () => assert.equal((await rpc(p, INIT)).status, 200)), [], 'a 200 is not logged');
});

test('neither the token, the request path nor the body is ever logged', async () => {
  await rpc('/mcp', INIT, { authorization: 'Bearer FAKE-wrong-token-0123456789abcdefghijk' });
  await rpc(`/private_${TOKEN}/mcp`, INIT);
  const echoed = await linesOf(() =>
    rpc(`/private_${TOKEN}/mcp`, { jsonrpc: '2.0', id: 40, method: `x-${TOKEN}`, params: { secret: 'FAKE-body-secret' } }, { 'mcp-protocol-version': '1999-01-01' }),
  );
  assert.equal(echoed.length, 1);
  assert.match(echoed[0], / rpc x-\[token\] /, 'a token inside a logged value is replaced');
  for (const l of logs) {
    assert.ok(!l.includes(TOKEN), l);
    assert.ok(!l.includes('private_'), l);
    assert.ok(!l.includes('FAKE-wrong'), l);
    assert.ok(!l.includes('FAKE-body-secret'), l);
    assert.ok(!l.includes('qqqq'), l);
  }
});

// ---- CLI ----

function runCli(args, env) {
  const r = spawnSync(process.execPath, [...CLI_ARGS, ...args], {
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ...env },
    encoding: 'utf8',
    timeout: 20000,
  });
  return { code: r.status, out: r.stdout + r.stderr };
}

test('serve refuses a short token from env or --token-file, never printing it, and points to token --new', () => {
  const dir = tmpDir();
  const cfg = writeJson(path.join(dir, 'cfg.json'), { read_roots: [dir] });
  const env = isolatedEnv(path.join(dir, 'home'), { CHEAP_EYES_CONFIG: cfg, CHEAP_EYES_STATE_DIR: path.join(dir, 'state') });
  const short = runCli(['serve', '--http', '--port', '0'], { ...env, CHEAP_EYES_HTTP_TOKEN: 'FAKE-short-token' });
  assert.equal(short.code, 1);
  assert.match(short.out, /token from env CHEAP_EYES_HTTP_TOKEN: HTTP token too short: .*; run `cheap-eyes token --new` for a generated one/);
  assert.ok(!short.out.includes('FAKE-short-token'));
  const tf = path.join(dir, 'token.txt');
  fs.writeFileSync(tf, 'FAKE-short-2\n');
  const fromFile = runCli(['serve', '--http', '--port', '0', '--token-file', tf], env);
  assert.equal(fromFile.code, 1);
  assert.match(fromFile.out, /token from --token-file: HTTP token too short/);
  assert.ok(!fromFile.out.includes('FAKE-short-2'));
  const missing = runCli(['serve', '--http', '--port', '0', '--token-file', path.join(dir, 'nope.txt')], env);
  assert.equal(missing.code, 1);
  assert.match(missing.out, /cannot read --token-file \(ENOENT\)/);
  assert.equal(fs.existsSync(path.join(dir, 'state', 'token')), false, 'a refused token generates nothing');
  const noHttp = runCli(['serve'], env);
  assert.equal(noHttp.code, 2);
  assert.match(noHttp.out, /serve needs --http/);
});

test('serve --http still fails fast on a broken settings file, with the action', () => {
  const dir = tmpDir();
  const cfg = writeJson(path.join(dir, 'cfg.json'), { read_roots: [dir], max_filez: 1 });
  const env = isolatedEnv(path.join(dir, 'home'), { CHEAP_EYES_CONFIG: cfg, CHEAP_EYES_STATE_DIR: path.join(dir, 'state'), CHEAP_EYES_HTTP_TOKEN: TOKEN });
  const r = runCli(['serve', '--http', '--port', '0'], env);
  assert.equal(r.code, 1);
  assert.match(r.out, /unknown field "max_filez"/);
  assert.match(r.out, /to fix: fix the fields named above in /);
  assert.ok(!r.out.includes(TOKEN));
});

test('serve --http has no default read root', async () => {
  const { spawn } = await import('node:child_process');
  const dir = tmpDir();
  const proj = path.join(dir, 'proj');
  fs.mkdirSync(proj);
  const env = isolatedEnv(path.join(dir, 'home'), { HOME: path.join(dir, 'home'), USERPROFILE: path.join(dir, 'home'), CHEAP_EYES_STATE_DIR: path.join(dir, 'state'), CHEAP_EYES_HTTP_TOKEN: TOKEN, CLAUDE_PROJECT_DIR: proj });
  const child = spawn(process.execPath, [...CLI_ARGS, 'serve', '--http', '--port', '0'], { cwd: proj, env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ...env } });
  let stderr = '';
  child.stderr.on('data', (b) => (stderr += b));
  for (let i = 0; i < 300 && !/on http/.test(stderr); i++) await new Promise((r) => setTimeout(r, 50));
  child.kill();
  await new Promise((r) => child.once('exit', r));
  assert.match(stderr, /on http 127\.0\.0\.1:\d+ .*; settings file none; read roots: none; Node \S+; proxy: direct$/m);
});

test('serve --http starts, answers on the secret path, and logs neither token nor path', async () => {
  const { spawn } = await import('node:child_process');
  const dir = tmpDir();
  const cfg = writeJson(path.join(dir, 'cfg.json'), { read_roots: [dir] });
  const env = isolatedEnv(path.join(dir, 'home'), { CHEAP_EYES_CONFIG: cfg, CHEAP_EYES_STATE_DIR: path.join(dir, 'state'), CHEAP_EYES_HTTP_TOKEN: TOKEN });
  const child = spawn(process.execPath, [...CLI_ARGS, 'serve', '--http', '--port', '0'], {
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ...env },
  });
  let stderr = '';
  child.stderr.on('data', (b) => (stderr += b));
  try {
    const port = await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`no start line: ${stderr}`)), 15000);
      child.stderr.on('data', () => {
        const m = /on http 127\.0\.0\.1:(\d+)/.exec(stderr);
        if (m) {
          clearTimeout(t);
          resolve(Number(m[1]));
        }
      });
    });
    const res = await fetch(`http://127.0.0.1:${port}/private_${TOKEN}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify(INIT),
    });
    assert.equal(res.status, 200);
    assert.match(await res.text(), /"serverInfo":\{"name":"cheap-eyes"/);
    await fetch(`http://127.0.0.1:${port}/mcp`, { method: 'POST', headers: { authorization: 'Bearer FAKE-wrong-token-0123456789abcdefghijk' }, body: '{}' });
  } finally {
    child.kill();
    await new Promise((r) => child.once('exit', r));
  }
  assert.ok(!stderr.includes(TOKEN), stderr);
  assert.ok(!stderr.includes('private_'), stderr);
  assert.match(stderr, /http POST 401/);
  assert.ok(/on http 127\.0\.0\.1:\d+ \(localhost Host\/Origin checks on\)/.test(stderr), `default bind is local, guards on: ${stderr}`);
});
