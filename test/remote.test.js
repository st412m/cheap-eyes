// A remote (HTTP) server given a path it does not have: the refusal says the file is
// probably on the client's machine and points to the local install. Stdio keeps its wording.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, test } from 'node:test';
import { parseConfig } from '../src/config.js';
import { createHttpHandler } from '../src/http.js';
import { expandFiles, LOCAL_INSTALL_URL } from '../src/input/files.js';
import { tmpDir } from './helpers.js';

const root = tmpDir();
fs.writeFileSync(path.join(root, 'a.md'), 'hello\n');
const config = parseConfig({ read_roots: [root] });
const HINT = `the file is probably on your machine: a remote cheap-eyes server reads only files on its own machine; to read files on your computer, install cheap-eyes locally next to your client: ${LOCAL_INSTALL_URL}`;

async function message(promise) {
  try {
    await promise;
  } catch (e) {
    assert.equal(e.name, 'InputError', e.stack);
    return e;
  }
  assert.fail('not refused');
}

test('the README anchor of the local install', () => {
  assert.equal(LOCAL_INSTALL_URL, 'https://github.com/st412m/cheap-eyes#local-install');
});

test('a path that does not exist on the server: remote points to the local install; stdio keeps the old text', async () => {
  const missing = path.join(root, 'notes', 'from-the-client.md');
  const remote = await message(expandFiles([missing], { config, remote: true }));
  assert.equal(remote.message, `file not found on this server: ${missing} - ${HINT}`);
  assert.equal(remote.reason, 'not on this server');
  const local = await message(expandFiles([missing], { config }));
  assert.equal(local.message, `file not found: ${missing}`);
  // A glob whose folder is missing.
  const glob = path.join(root, 'nope', '*.md');
  assert.match((await message(expandFiles([glob], { config, remote: true }))).message, new RegExp(`^glob base not found on this server: .*nope \\(ENOENT\\) - the file is probably on your machine: .*#local-install$`));
  assert.match((await message(expandFiles([glob], { config }))).message, /^glob base not found: .*nope \(ENOENT\)$/);
});

test('a path outside the read roots: remote adds the local install as a possibility', async () => {
  const outside = path.join(path.dirname(root), 'elsewhere', 'x.md');
  const remote = await message(expandFiles([outside], { config, remote: true }));
  assert.match(remote.message, /^outside read roots: /);
  assert.ok(remote.message.endsWith(`. If the file is on your computer, not on this server: a remote cheap-eyes server reads only files on its own machine; to read files on your computer, install cheap-eyes locally next to your client: ${LOCAL_INSTALL_URL}`), remote.message);
  const local = await message(expandFiles([outside], { config }));
  assert.doesNotMatch(local.message, /local-install/);
  const none = await message(expandFiles([outside], { config: parseConfig({}), remote: true }));
  assert.match(none.message, /^no read roots: .*If the file is on your computer, not on this server: .*#local-install$/);
});

test('a Windows path on a server that is not Windows', async () => {
  const cfg = parseConfig({ read_roots: ['/srv/notes'] }, { platform: 'linux' });
  const remote = await message(expandFiles(['C:\\Users\\me\\notes.md'], { config: cfg, platform: 'linux', remote: true }));
  assert.equal(remote.message, `Windows path refused: C:\\Users\\me\\notes.md is a Windows path, but this server runs on linux - ${HINT}`);
  const local = await message(expandFiles(['C:\\Users\\me\\notes.md'], { config: cfg, platform: 'linux' }));
  assert.match(local.message, /^Windows path refused: C:\\Users\\me\\notes\.md is a Windows path \(drive letter\), but this server runs on another machine \(linux\) and cannot open it; give the path as the server sees it/);
});

test('over HTTP the tools run as a remote server', async () => {
  const TOKEN = 'FAKE-test-token-0123456789abcdefghijklmnop';
  const d = tmpDir();
  const stateDir = path.join(d, 'state');
  const ctx = { config, stateDir: { path: stateDir }, resultsDir: path.join(stateDir, 'results') };
  const server = http.createServer(createHttpHandler(ctx, { token: TOKEN, host: '127.0.0.1' }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  after(() => new Promise((r) => server.close(r)));
  const missing = path.join(root, 'client-only.log');
  const res = await fetch(`http://127.0.0.1:${server.address().port}/private_${TOKEN}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-06-18', connection: 'close' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'eyes_run', arguments: { mode: 'grep', files: [missing], grep: { pattern: 'x' } } } }),
  });
  const text = await res.text();
  const data = /^data: (.*)$/m.exec(text);
  const json = JSON.parse(data ? data[1] : text);
  assert.equal(json.result.isError, true);
  assert.match(json.result.content[0].text, /file not found on this server: .*client-only\.log - the file is probably on your machine: .*#local-install/);
  assert.equal(ctx.remote, undefined, 'the shared ctx is not changed');
});
