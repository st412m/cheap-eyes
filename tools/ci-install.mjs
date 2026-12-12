// End-to-end check of the install scripts (install/) in a sandbox home folder: the CI
// job "install" runs it on Linux, macOS and Windows.
//
//   node tools/ci-install.mjs <cheap-eyes-x.y.z.tgz | folder with one> [--download-node] [--from-pwsh]
//
// HOME / USERPROFILE / LOCALAPPDATA / APPDATA point into a temporary folder; fake
// `claude` and `codex` commands on PATH record their arguments and keep their entry the
// way the real ones do. Claude Desktop, Cursor and Codex have config files with
// unrelated content before the run; Claude Code has a remote cheap-eyes entry, so the
// install goes next to it as cheap-eyes-local. Claude Desktop is never registered (it
// gets the .mcpb extension); its config holds an entry an earlier installer wrote, which
// goes, the rest of that file byte for byte. The first run passes a proxy, which lands
// in https_proxy of the settings file. Checked: entries with absolute paths,
// unrelated content and the remote entry kept, backups, a second run that changes
// nothing, the registered command answering MCP initialize and tools/list over stdio,
// and an uninstall that leaves every file as it was. The first run is install.ps1 under Windows PowerShell (powershell.exe,
// 5.1) or install.sh; the second run and the uninstall go through install.cmd or
// install.command.
//
// --download-node: no Node on PATH for the scripts, so they download it from nodejs.org
// (the musl build on Alpine) and check it against SHASUMS256.txt; the `codex` command is left out, so the Codex
// config file is edited directly.
//
// --from-pwsh (Windows): the first run starts powershell.exe from PowerShell 7 (pwsh), as a
// person at a pwsh prompt does. powershell.exe then inherits PowerShell 7's PSModulePath
// (printed first), where 0.4.0 failed at Get-FileHash (test/install-ps51.test.js).
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = path.join(import.meta.dirname, '..');
const WIN = process.platform === 'win32';
const args = process.argv.slice(2);
const download = args.includes('--download-node');
const fromPwsh = args.includes('--from-pwsh');
const given = args.find((a) => !a.startsWith('--'));
const packed = (dir) => fs.readdirSync(dir).filter((n) => /^cheap-eyes-.*\.tgz$/.test(n)).map((n) => path.join(dir, n));
const tgz = given && fs.existsSync(given) && fs.statSync(given).isDirectory() ? packed(given)[0] : given;
if (!tgz || !fs.existsSync(tgz)) {
  console.error('usage: node tools/ci-install.mjs <cheap-eyes-x.y.z.tgz | folder with one> [--download-node] [--from-pwsh]');
  process.exit(2);
}
if (fromPwsh && !WIN) {
  console.error('--from-pwsh is for Windows');
  process.exit(2);
}

const box = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'ce-install-')));
const home = path.join(box, 'home');
const shims = path.join(box, 'shims');
const shimLog = path.join(box, 'shim-calls.jsonl');
fs.mkdirSync(home);
fs.mkdirSync(shims);

const local = path.join(home, 'AppData', 'Local');
const roaming = path.join(home, 'AppData', 'Roaming');
const installDir = WIN ? path.join(local, 'Programs', 'cheap-eyes') : path.join(home, '.local', 'share', 'cheap-eyes');
const desktopData = WIN ? path.join(roaming, 'Claude') : process.platform === 'darwin' ? path.join(home, 'Library', 'Application Support', 'Claude') : path.join(home, '.config', 'Claude');
const stateDir = WIN ? path.join(local, 'cheap-eyes') : path.join(home, '.local', 'state', 'cheap-eyes');
const settingsFile = WIN ? path.join(roaming, 'cheap-eyes', 'config.json') : path.join(home, '.config', 'cheap-eyes', 'config.json');
const PROXY = 'http://FAKE-login:FAKE-pass@proxy.test:3128'; // fake, scan-secrets:allow

// ---- the fake client commands ----

// The fake commands run on this Node by absolute path: the scripts may see no Node on PATH.
// Without /proc, process.execPath can be a bare "node".
const nodeBin = path.isAbsolute(process.execPath)
  ? process.execPath
  : (process.env.PATH ?? '').split(path.delimiter).map((d) => path.join(d, process.execPath)).find((p) => fs.existsSync(p)) ?? process.execPath;
const clientsUrl = pathToFileURL(path.join(ROOT, 'src', 'clients.js')).href;
const shimCode = {
  claude: `import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const args = process.argv.slice(2);
fs.appendFileSync(process.env.CE_SHIM_LOG, JSON.stringify({ name: 'claude', args }) + '\\n');
const file = path.join(os.homedir(), '.claude.json');
let j = {};
try { j = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
j.mcpServers ??= {};
if (args[1] === 'add') {
  const sep = args.indexOf('--');
  const name = args[sep - 1];
  if (j.mcpServers[name]) { console.error('MCP server ' + name + ' already exists in user config'); process.exit(1); }
  const env = {};
  for (let i = 2; i < sep; i++) if (args[i] === '--env') { const [k, ...v] = args[++i].split('='); env[k] = v.join('='); }
  j.mcpServers[name] = { type: 'stdio', command: args[sep + 1], args: args.slice(sep + 2), env };
} else if (args[1] === 'remove') {
  const name = args[args.length - 1];
  if (!j.mcpServers[name]) { console.error('No MCP server found with name: ' + name); process.exit(1); }
  delete j.mcpServers[name];
}
fs.writeFileSync(file, JSON.stringify(j, null, 2));
`,
  codex: `import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { tomlRemoveEntry, tomlSetEntry } from ${JSON.stringify(clientsUrl)};
const args = process.argv.slice(2);
fs.appendFileSync(process.env.CE_SHIM_LOG, JSON.stringify({ name: 'codex', args }) + '\\n');
const file = path.join(os.homedir(), '.codex', 'config.toml');
let text = '';
try { text = fs.readFileSync(file, 'utf8'); } catch {}
const name = args[1] === 'add' ? args[2] : args[args.length - 1];
if (args[1] === 'add') {
  const sep = args.indexOf('--');
  text = tomlSetEntry(tomlRemoveEntry(text, name), args[sep + 1], args.slice(sep + 2), name);
} else if (args[1] === 'remove') text = tomlRemoveEntry(text, name);
fs.mkdirSync(path.dirname(file), { recursive: true });
fs.writeFileSync(file, text);
`,
};
for (const name of download ? ['claude'] : ['claude', 'codex']) {
  fs.writeFileSync(path.join(shims, `rec-${name}.mjs`), shimCode[name]);
  // The same shapes as the real ones: an npm cmd shim on Windows, a script elsewhere.
  if (WIN) fs.writeFileSync(path.join(shims, `${name}.cmd`), `@ECHO off\r\nnode "%~dp0\\rec-${name}.mjs" %*\r\n`);
  else fs.writeFileSync(path.join(shims, name), `#!/bin/sh\nexec "${nodeBin}" "${path.join(shims, `rec-${name}.mjs`)}" "$@"\n`, { mode: 0o755 });
}
const calls = () => (fs.existsSync(shimLog) ? fs.readFileSync(shimLog, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

// ---- config files with unrelated content ----

const other = { command: 'other-server', args: ['--flag'] };
// Claude Code also has the remote server under the name cheap-eyes.
const remote = { type: 'http', url: 'https://example.com/private_x/mcp' };
const files = {
  cursor: path.join(home, '.cursor', 'mcp.json'),
  codex: path.join(home, '.codex', 'config.toml'),
  desktop: path.join(desktopData, 'claude_desktop_config.json'),
  claude: path.join(home, '.claude.json'),
};
const originals = {
  cursor: JSON.stringify({ mcpServers: { other }, 'editor.fontSize': 14 }, null, 2),
  codex: 'model = "o3"\n\n[mcp_servers.other]\ncommand = "other-server"\nargs = ["--flag"]\n',
  // The app's own settings in its formatting, and an entry of this install from an earlier installer.
  desktop: `{\n\t"preferences": { "sidebar": true },\n\t"mcpServers": {\n\t\t"other": ${JSON.stringify(other)},\n\t\t"cheap-eyes": ${JSON.stringify({ command: 'old-node', args: [path.join(installDir, 'node_modules', 'cheap-eyes', 'src', 'cli.js')] })}\n\t}\n}\n`,
  claude: JSON.stringify({ numStartups: 3, mcpServers: { other, 'cheap-eyes': remote } }, null, 2),
};
for (const [k, text] of Object.entries(originals)) {
  fs.mkdirSync(path.dirname(files[k]), { recursive: true });
  fs.writeFileSync(files[k], text);
}

// ---- the environment of the scripts ----

function scriptPath() {
  const dirs = (process.env.PATH ?? process.env.Path ?? '').split(path.delimiter).filter(Boolean);
  if (!download) return [shims, ...dirs].join(path.delimiter);
  const hasNode = (d) => fs.existsSync(path.join(d, WIN ? 'node.exe' : 'node'));
  const kept = dirs.filter((d) => !hasNode(d));
  for (const d of dirs.filter(hasNode)) {
    if (!WIN && ['/usr/bin', '/bin'].includes(path.resolve(d))) throw new Error(`node is in ${d}, which the scripts need for their own tools: cannot run without Node on PATH here`);
  }
  return [shims, ...kept].join(path.delimiter);
}

const env = {};
for (const [k, v] of Object.entries(process.env)) {
  if (/^(npm_|CHEAP_EYES_|CLAUDE_|CODEX_|XDG_)/i.test(k) || /^(path|home|userprofile|localappdata|appdata)$/i.test(k)) continue;
  env[k] = v;
}
Object.assign(env, {
  [WIN ? 'Path' : 'PATH']: scriptPath(),
  HOME: home,
  USERPROFILE: home,
  CHEAP_EYES_INSTALL_SPEC: path.resolve(tgz),
  CE_SHIM_LOG: shimLog,
});
if (WIN) Object.assign(env, { LOCALAPPDATA: local, APPDATA: roaming });

function run(label, command, argv, input = '') {
  console.log(`\n===== ${label}: ${[command, ...argv].join(' ')}`);
  const r = spawnSync(command, argv, { env, cwd: box, input, encoding: 'utf8', timeout: 15 * 60e3, windowsHide: true });
  const out = `${r.stdout ?? ''}${r.stderr ?? ''}`;
  console.log(out);
  if (r.error) throw r.error;
  assert.equal(r.status, 0, `${label} exited with ${r.status}`);
  return out;
}

// mode 'script': install.ps1 under Windows PowerShell, or install.sh; mode 'launcher':
// install.cmd or install.command, which wait for a key at the end (the input answers).
function runScript(label, mode, extra = []) {
  const dir = path.join(ROOT, 'install');
  if (mode === 'script') {
    if (WIN && fromPwsh) {
      const quote = (a) => `'${a.replaceAll("'", "''")}'`;
      run(`${label}: PSModulePath of powershell.exe started from pwsh`, 'pwsh', ['-NoProfile', '-Command', "powershell.exe -NoProfile -Command '$env:PSModulePath'"]);
      return run(label, 'pwsh', ['-NoProfile', '-Command', `& powershell.exe -NoProfile -ExecutionPolicy Bypass -File ${[path.join(dir, 'install.ps1'), ...extra].map(quote).join(' ')}; exit $LASTEXITCODE`]);
    }
    if (WIN) return run(label, 'powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(dir, 'install.ps1'), ...extra]);
    return run(label, 'sh', [path.join(dir, 'install.sh'), ...extra]);
  }
  if (WIN) return run(label, 'cmd.exe', ['/d', '/c', path.join(dir, 'install.cmd'), ...extra], '\r\n');
  return run(label, 'sh', [path.join(dir, 'install.command'), ...extra], '\n');
}

const read = (f) => fs.readFileSync(f, 'utf8');
const json = (f) => JSON.parse(read(f));

// ---- 1: install ----

const desktopCleaned = `{\n\t"preferences": { "sidebar": true },\n\t"mcpServers": {\n\t\t"other": ${JSON.stringify(other)}\n\t}\n}\n`;
const out1 = runScript('install', 'script', WIN ? ['-Proxy', PROXY] : ['--proxy', PROXY]);
const entry = path.join(installDir, 'node_modules', 'cheap-eyes', 'src', 'cli.js');
assert.ok(fs.existsSync(entry), `${entry} is missing`);
const node = json(files.cursor).mcpServers['cheap-eyes']?.command;
assert.ok(node, 'no cheap-eyes entry in the Cursor config');
assert.ok(path.isAbsolute(node) && fs.existsSync(node), `node is not an absolute existing path: ${node}`);
if (download) {
  assert.match(out1, /Checksum OK \(SHA-256 from https:\/\/nodejs\.org\/dist\/v[\d.]+\/SHASUMS256\.txt\)/);
  assert.match(out1, /downloaded from nodejs\.org/);
  // Alpine: the musl build, checked like the others.
  if (fs.existsSync('/etc/alpine-release')) assert.match(out1, /musl libc found: using the musl build of Node\nDownloading Node v[\d.]+ \(node-v[\d.]+-linux-x64-musl\.tar\.(xz|gz)\)/);
  assert.ok(node.startsWith(path.join(installDir, 'node')), `the downloaded Node is not in the install folder: ${node}`);
} else {
  assert.match(out1, /found on this computer/);
}
const want = { command: node, args: [entry] };
assert.deepEqual(json(files.cursor).mcpServers['cheap-eyes'], want);
assert.deepEqual(json(files.cursor).mcpServers.other, other);
assert.equal(json(files.cursor)['editor.fontSize'], 14);
assert.equal(read(files.cursor + '.cheap-eyes.bak'), originals.cursor);
// Claude Desktop: skipped for the extension; the old entry of this install gone, nothing else changed.
assert.equal(read(files.desktop), desktopCleaned);
assert.equal(read(files.desktop + '.cheap-eyes.bak'), originals.desktop);
assert.match(out1, /Claude Desktop: skipped: install the cheap-eyes extension \(\.mcpb\) instead - https:\/\/github\.com\/st412m\/cheap-eyes\/releases\/download\/v[\d.]+\/cheap-eyes-[\d.]+\.mcpb/);
assert.match(out1, /removed this install's cheap-eyes entry from .*claude_desktop_config\.json \(other entries and the app's settings kept; backup: /);
// The proxy flag: https_proxy in the settings file, the login never printed.
assert.equal(json(settingsFile).https_proxy, PROXY);
assert.match(out1, /https_proxy = http:\/\/\*\*\*:\*\*\*@proxy\.test:3128 written to /);
assert.ok(!out1.includes('FAKE-pass'), 'the proxy login was printed');
const codexText = read(files.codex);
assert.ok(codexText.startsWith(originals.codex), 'the Codex config lost its content');
assert.ok(codexText.includes(`[mcp_servers.cheap-eyes]\ncommand = ${JSON.stringify(node)}\nargs = [${JSON.stringify(entry)}]\n`), codexText);
if (download) assert.equal(read(files.codex + '.cheap-eyes.bak'), originals.codex);
const claudeAdd = calls().filter((c) => c.name === 'claude' && c.args[1] === 'add');
assert.deepEqual(claudeAdd.at(-1).args, ['mcp', 'add', '--scope', 'user', '--transport', 'stdio', 'cheap-eyes-local', '--', node, entry]);
assert.deepEqual(json(files.claude).mcpServers, { other, 'cheap-eyes': remote, 'cheap-eyes-local': { type: 'stdio', command: node, args: [entry], env: {} } });
assert.ok(!calls().some((c) => c.name === 'claude' && c.args[1] === 'remove'), 'the remote cheap-eyes was removed');
assert.match(out1, /Claude Code: registered as cheap-eyes-local in user scope, through `claude mcp add`\r?\n {4}the cheap-eyes entry is a remote server and stays as it is; files on this computer go through cheap-eyes-local/);
if (!download) assert.deepEqual(calls().filter((c) => c.name === 'codex').at(-1).args, ['mcp', 'add', 'cheap-eyes', '--', node, entry]);
for (const label of ['Claude Code', 'Codex', 'Cursor']) assert.match(out1, new RegExp(`${label}: registered`));
assert.match(out1, /Next: restart the client/);
const launcher = path.join(installDir, WIN ? 'cheap-eyes.cmd' : 'cheap-eyes');
const version = JSON.parse(read(path.join(installDir, 'node_modules', 'cheap-eyes', 'package.json'))).version;
const lv = WIN
  ? spawnSync('cmd.exe', ['/d', '/c', launcher, '--version'], { env: { ...env, CHEAP_EYES_STATE_DIR: path.join(box, 'state-run') }, encoding: 'utf8', windowsHide: true })
  : spawnSync(launcher, ['--version'], { env: { ...env, CHEAP_EYES_STATE_DIR: path.join(box, 'state-run') }, encoding: 'utf8' });
assert.equal(lv.status, 0, `${launcher} --version: ${lv.stderr}`);
assert.equal(lv.stdout.trim(), version);

// ---- 2: a second run changes nothing ----

const snapshot = () => Object.fromEntries(Object.entries(files).map(([k, f]) => [k, read(f)]));
const before = snapshot();
const callCount = calls().length;
const out2 = runScript('install again', 'launcher');
assert.deepEqual(snapshot(), before);
assert.equal(calls().length, callCount, 'the second run called a client CLI');
for (const label of ['Codex', 'Cursor']) assert.match(out2, new RegExp(`${label}: already registered, nothing changed`));
assert.match(out2, /Claude Desktop: skipped: install the cheap-eyes extension/);
assert.doesNotMatch(out2, /removed this install's/);
assert.match(out2, /Claude Code: already registered as cheap-eyes-local, nothing changed/);

// ---- 3: the registered command answers over stdio ----

await new Promise((resolve, reject) => {
  const project = path.join(box, 'project');
  fs.mkdirSync(project, { recursive: true });
  const child = spawn(node, [entry], { cwd: project, env: { ...env, CHEAP_EYES_STATE_DIR: path.join(box, 'state-run') }, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  const timer = setTimeout(() => {
    child.kill();
    reject(new Error(`no MCP answer in 60 s; stderr: ${err}`));
  }, 60e3);
  let buf = '';
  let err = '';
  child.stderr.on('data', (d) => (err += d));
  const send = (m) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
  child.stdout.on('data', (d) => {
    buf += d;
    let nl;
    while ((nl = buf.indexOf('\n')) !== -1) {
      const msg = JSON.parse(buf.slice(0, nl));
      buf = buf.slice(nl + 1);
      if (msg.id === 1) {
        assert.equal(msg.result?.serverInfo?.name, 'cheap-eyes', JSON.stringify(msg));
        assert.match(msg.result?.instructions ?? '', /^cheap-eyes over stdio: reads files on this computer/, JSON.stringify(msg));
        send({ method: 'notifications/initialized' });
        send({ id: 2, method: 'tools/list', params: {} });
      } else if (msg.id === 2) {
        const names = (msg.result?.tools ?? []).map((t) => t.name).sort();
        console.log(`\n===== MCP over stdio: initialize ok, tools/list: ${names.join(', ')}`);
        clearTimeout(timer);
        child.kill();
        try {
          assert.deepEqual(names, ['eyes_result', 'eyes_run', 'eyes_stats']);
          resolve();
        } catch (e) {
          reject(e);
        }
      }
    }
  });
  child.on('error', reject);
  send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'ci-install', version: '0' } } });
});

// ---- 4: uninstall leaves every file as it was and keeps the state folder ----

fs.mkdirSync(stateDir, { recursive: true });
fs.writeFileSync(path.join(stateDir, 'openrouter-key'), 'not-a-real-key');
const out3 = runScript('uninstall', 'launcher', ['uninstall']);
assert.ok(!fs.existsSync(installDir), `${installDir} is still there`);
assert.deepEqual(json(files.cursor), JSON.parse(originals.cursor));
assert.equal(read(files.desktop), desktopCleaned);
assert.deepEqual(json(files.claude).mcpServers, { other, 'cheap-eyes': remote });
assert.equal(read(files.codex), originals.codex);
assert.deepEqual(calls().filter((c) => c.name === 'claude' && c.args[1] === 'remove').map((c) => c.args), [['mcp', 'remove', '--scope', 'user', 'cheap-eyes-local']]);
assert.match(out3, /Claude Code: removed cheap-eyes-local through `claude mcp remove`\r?\n {4}kept: its cheap-eyes entry is a remote server/);
if (!download) assert.deepEqual(calls().filter((c) => c.name === 'codex').at(-1).args, ['mcp', 'remove', 'cheap-eyes']);
assert.ok(fs.existsSync(path.join(stateDir, 'openrouter-key')), 'the state folder went without purge');
assert.match(out3, /State folder kept: /);
assert.match(out3, /Removed /);

console.log(`\nci-install: all checks passed (${download ? 'Node downloaded' : 'Node from PATH'}, ${process.platform})`);
fs.rmSync(box, { recursive: true, force: true });
