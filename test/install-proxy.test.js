// Fake proxy logins only. scan-secrets:allow-file
// The proxy flag of the install scripts: -Proxy (install.ps1) and --proxy (install.sh)
// write https_proxy through the installed command; a bad URL, or one with uninstall, is
// refused before anything is installed, without echoing it. -ReadRoots / --read-roots
// add folders with `set read_roots --add`, as absolute paths. Offline: the package the
// scripts install is a stand-in packed here (its clients.js writes the launcher, its
// cli.js notes its arguments), installed by the npm next to this Node from the local
// tarball; home folders point into a temporary folder. Fake proxies only.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { ps7ModuleEnv, tmpDir } from './helpers.js';

const WIN = process.platform === 'win32';
const SCRIPTS = path.join(import.meta.dirname, '..', 'install');
// & and % would be read by cmd.exe: the Windows script must not pass the URL through it.
const FAKE_PROXY = 'http://FAKE-login:p%40ss&x@proxy.test:3128'; // fake, scan-secrets:allow

function npmCli() {
  const dir = path.dirname(process.execPath);
  for (const p of [path.join(dir, 'node_modules', 'npm', 'bin', 'npm-cli.js'), path.join(dir, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js')]) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

function hasCommand(cmd) {
  const r = spawnSync(cmd, WIN ? ['-NoProfile', '-Command', 'exit 0'] : ['-c', 'exit 0'], { encoding: 'utf8' });
  return r.status === 0;
}

const canPs = WIN && hasCommand('powershell');
const canSh = !WIN && hasCommand('sh');

// The stand-in package: cheap-eyes with a clients.js that writes install.json and the
// launcher as the real one does, and a cli.js that appends its arguments and folder to
// calls.jsonl in the install folder.
function standInTarball(box) {
  const pkg = path.join(box, 'pkg');
  fs.mkdirSync(path.join(pkg, 'src'), { recursive: true });
  fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ name: 'cheap-eyes', version: '0.0.0-standin', type: 'module' }));
  fs.writeFileSync(
    path.join(pkg, 'src', 'clients.js'),
    `import fs from 'node:fs';
import path from 'node:path';
const a = process.argv.slice(2);
const opt = (n) => a[a.indexOf(n) + 1];
const dir = opt('--dir');
const node = opt('--node');
const entry = path.join(dir, 'node_modules', 'cheap-eyes', 'src', 'cli.js');
fs.writeFileSync(path.join(dir, 'install.json'), '{}');
if (process.platform === 'win32') fs.writeFileSync(path.join(dir, 'cheap-eyes.cmd'), '@"' + node + '" "' + entry + '" %*\\r\\n');
else fs.writeFileSync(path.join(dir, 'cheap-eyes'), "#!/bin/sh\\nexec '" + node + "' '" + entry + "' \\"$@\\"\\n", { mode: 0o755 });
console.log('stand-in: registered');
`,
  );
  fs.writeFileSync(
    path.join(pkg, 'src', 'cli.js'),
    `import fs from 'node:fs';
import path from 'node:path';
const dir = path.resolve(import.meta.dirname, '..', '..', '..');
fs.appendFileSync(path.join(dir, 'calls.jsonl'), JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd() }) + '\\n');
console.log('https_proxy = (masked) written to (stand-in)');
`,
  );
  const r = spawnSync(process.execPath, [npmCli(), 'pack', '--pack-destination', box, '--loglevel=error'], { cwd: pkg, encoding: 'utf8', env: scriptEnv(box) });
  assert.equal(r.status, 0, r.stderr);
  return path.join(box, 'cheap-eyes-0.0.0-standin.tgz');
}

// The scripts' environment: this Node first on PATH, every home folder in the box.
function scriptEnv(box, extra = {}) {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (/^(npm_|CHEAP_EYES_)/i.test(k) || /^(path|home|userprofile|localappdata|appdata)$/i.test(k)) continue;
    env[k] = v;
  }
  const home = path.join(box, 'home');
  fs.mkdirSync(home, { recursive: true });
  Object.assign(env, { [WIN ? 'Path' : 'PATH']: [path.dirname(process.execPath), process.env.PATH ?? process.env.Path].join(path.delimiter), HOME: home, USERPROFILE: home, ...extra });
  if (WIN) Object.assign(env, { LOCALAPPDATA: path.join(home, 'AppData', 'Local'), APPDATA: path.join(home, 'AppData', 'Roaming') });
  return env;
}

// wrap: changes the environment, e.g. ps7ModuleEnv.
function runScript(box, args, extra = {}, wrap = (env) => env) {
  const env = wrap(scriptEnv(box, extra));
  const r = WIN
    ? spawnSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(SCRIPTS, 'install.ps1'), ...args], { env, cwd: box, encoding: 'utf8', timeout: 180e3, windowsHide: true })
    : spawnSync('sh', [path.join(SCRIPTS, 'install.sh'), ...args], { env, cwd: box, encoding: 'utf8', timeout: 180e3 });
  return { status: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
}

const installDir = (box) => (WIN ? path.join(box, 'home', 'AppData', 'Local', 'Programs', 'cheap-eyes') : path.join(box, 'home', '.local', 'share', 'cheap-eyes'));
const skip = !(canPs || canSh) ? 'needs powershell (Windows) or sh' : !npmCli() ? 'no npm next to this Node' : false;

test('install scripts: the proxy flag runs `set https_proxy <url>` with the installed command, in the install folder', { skip, timeout: 240e3 }, () => {
  const box = tmpDir('cheap-eyes-inst-');
  const tgz = standInTarball(box);
  const r = runScript(box, WIN ? ['-Proxy', FAKE_PROXY] : ['--proxy', FAKE_PROXY], { CHEAP_EYES_INSTALL_SPEC: tgz });
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /stand-in: registered/);
  assert.match(r.out, /Proxy for OpenRouter: .*cheap-eyes(\.cmd)? set https_proxy <the -{1,2}[Pp]roxy URL>/);
  assert.ok(!r.out.includes('p%40ss'), 'the script prints no part of the URL');
  const dir = installDir(box);
  const calls = fs.readFileSync(path.join(dir, 'calls.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(calls.map((c) => c.argv), [['set', 'https_proxy', FAKE_PROXY]]);
  assert.equal(fs.realpathSync.native(calls[0].cwd), fs.realpathSync.native(dir));

  // Without the flag, no set. On Windows this run has PowerShell 7's module folder first
  // on PSModulePath, as when powershell.exe is started from pwsh (test/install-ps51.test.js).
  fs.rmSync(path.join(dir, 'calls.jsonl'));
  const again = runScript(box, [], { CHEAP_EYES_INSTALL_SPEC: tgz }, WIN ? (env) => ps7ModuleEnv(box, env) : undefined);
  assert.equal(again.status, 0, again.out);
  assert.equal(fs.existsSync(path.join(dir, 'calls.jsonl')), false);
});

test('install scripts: a bad proxy URL, a flag without a URL, or a proxy with uninstall are refused before anything is installed', { skip: !(canPs || canSh) && 'needs powershell (Windows) or sh', timeout: 120e3 }, () => {
  const box = tmpDir('cheap-eyes-inst-');
  const cases = WIN
    ? [
        [['-Proxy', 'FAKE-pass@proxy.test:3128'], /-Proxy: an http:\/\/ or https:\/\/ URL is needed/],
        [['proxy'], /-Proxy needs a URL/],
        [['-Proxy', FAKE_PROXY, '-Uninstall'], /-Proxy goes with an install, not with -Uninstall/],
        [['--proxy=ftp://FAKE-pass@proxy.test'], /-Proxy: an http:\/\/ or https:\/\/ URL is needed/],
      ]
    : [
        [['--proxy', 'FAKE-pass@proxy.test:3128'], /--proxy: an http:\/\/ or https:\/\/ URL is needed/],
        [['--proxy'], /--proxy needs a URL/],
        [['--proxy', FAKE_PROXY, '--uninstall'], /--proxy goes with an install, not with --uninstall/],
        [['--proxy=ftp://FAKE-pass@proxy.test'], /--proxy: an http:\/\/ or https:\/\/ URL is needed/],
      ];
  for (const [args, re] of cases) {
    const r = runScript(box, args, { CHEAP_EYES_INSTALL_SPEC: path.join(box, 'none.tgz') });
    assert.notEqual(r.status, 0, `${args.join(' ')}: ${r.out}`);
    assert.match(r.out, re);
    assert.ok(!r.out.includes('FAKE-pass') && !r.out.includes('p%40ss'), r.out);
  }
  assert.equal(fs.existsSync(installDir(box)), false, 'nothing was installed');
});

test('install scripts: the read-roots flag runs `set read_roots --add <dir>...` with absolute folders, after the proxy', { skip, timeout: 240e3 }, () => {
  const box = tmpDir('cheap-eyes-inst-');
  const tgz = standInTarball(box);
  const spaced = path.join(box, 'my notes');
  const args = WIN ? ['-Proxy', FAKE_PROXY, '-ReadRoots', `logs,${spaced}`] : ['--proxy', FAKE_PROXY, '--read-roots', 'logs', '--read-roots', spaced];
  const r = runScript(box, args, { CHEAP_EYES_INSTALL_SPEC: tgz });
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /Folders to read: .*cheap-eyes(\.cmd)? set read_roots --add /);
  const dir = installDir(box);
  const calls = fs.readFileSync(path.join(dir, 'calls.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(calls.map((c) => c.argv), [
    ['set', 'https_proxy', FAKE_PROXY],
    ['set', 'read_roots', '--add', path.join(box, 'logs'), spaced],
  ]);
  assert.equal(fs.realpathSync.native(calls[1].cwd), fs.realpathSync.native(dir));
});

test('install scripts: -ReadRoots / --read-roots without a folder, or with uninstall, are refused before anything is installed', { skip: !(canPs || canSh) && 'needs powershell (Windows) or sh', timeout: 120e3 }, () => {
  const box = tmpDir('cheap-eyes-inst-');
  const cases = WIN
    ? [
        [['read-roots'], /-ReadRoots needs a folder/],
        [['-ReadRoots', ' , '], /-ReadRoots needs a folder/],
        [['-ReadRoots', 'C:\\x', '-Uninstall'], /-ReadRoots goes with an install, not with -Uninstall/],
      ]
    : [
        [['--read-roots'], /--read-roots needs a folder/],
        [['--read-roots='], /--read-roots needs a folder/],
        [['--read-roots', '/x', '--uninstall'], /--read-roots goes with an install, not with --uninstall/],
      ];
  for (const [args, re] of cases) {
    const r = runScript(box, args, { CHEAP_EYES_INSTALL_SPEC: path.join(box, 'none.tgz') });
    assert.notEqual(r.status, 0, `${args.join(' ')}: ${r.out}`);
    assert.match(r.out, re);
  }
  assert.equal(fs.existsSync(installDir(box)), false, 'nothing was installed');
});
