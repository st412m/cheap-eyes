// The https_proxy setting of a local install: written by `cheap-eyes set`, validated
// without echoing it, switched on like CHEAP_EYES_HTTPS_PROXY, behind the proxies of the
// environment; shown everywhere with its login masked. No network. Fake proxies only. scan-secrets:allow-file
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { cliCommand, envProxySource, maskProxyUrl, proxyDescription, proxyFailText, regionBlockedText } from '../src/actions.js';
import { checkConfig } from '../src/check-config.js';
import { loadConfig, parseConfig } from '../src/config.js';
import { applySetting, SETTABLE, writeSetting } from '../src/set.js';
import { eyesStats } from '../src/stats.js';
import { launcherProxyPlan, settingsProxyOf, switchOnInProcess } from '../src/stdio-proxy.js';
import { CLI_ARGS, isolatedEnv, tmpDir, writeJson } from './helpers.js';

const FAKE_PROXY = 'http://FAKE-login:FAKE-pass@proxy.test:3128'; // fake, scan-secrets:allow
const MASKED = 'http://***:***@proxy.test:3128';
const L = { platform: 'linux', cwd: '/work' };

test('maskProxyUrl: scheme, host and port; a login becomes ***:***; a non-URL is never echoed', () => {
  assert.equal(maskProxyUrl(FAKE_PROXY), MASKED);
  assert.equal(maskProxyUrl('http://proxy.test:3128'), 'http://proxy.test:3128');
  assert.equal(maskProxyUrl('https://only-user@proxy.test/'), 'https://***:***@proxy.test');
  assert.equal(maskProxyUrl('not a url FAKE-pass'), '(not a URL)');
});

test('the setting: an http(s) URL or empty; anything else refused without echoing the value', () => {
  assert.equal(parseConfig({ https_proxy: FAKE_PROXY }).https_proxy, FAKE_PROXY);
  assert.equal(parseConfig({ https_proxy: '' }).https_proxy, '');
  assert.equal(parseConfig({}).https_proxy, undefined);
  for (const bad of ['proxy.test:3128 FAKE-pass', 'socks5://FAKE-login:FAKE-pass@proxy.test:1080', 'http://']) {
    assert.throws(
      () => parseConfig({ https_proxy: bad }),
      (e) => /field "https_proxy": must be an http:\/\/ or https:\/\/ URL/.test(e.message) && !e.message.includes('FAKE-pass') && !e.message.includes('proxy.test'),
      bad,
    );
  }
});

test('set https_proxy: the URL, "" or nothing removes it, a bad value refused without echo', () => {
  assert.ok(SETTABLE.includes('https_proxy'));
  assert.deepEqual(applySetting({ max_files: 5 }, 'https_proxy', [FAKE_PROXY], L).next, { max_files: 5, https_proxy: FAKE_PROXY });
  assert.deepEqual(applySetting({ https_proxy: FAKE_PROXY, max_files: 5 }, 'https_proxy', [''], L).next, { max_files: 5 });
  assert.deepEqual(applySetting({ https_proxy: FAKE_PROXY }, 'https_proxy', [], L).next, {});
  for (const words of [['ftp://FAKE-login:FAKE-pass@proxy.test'], ['http://a.test', 'http://b.test']]) {
    assert.throws(
      () => applySetting({}, 'https_proxy', words, L),
      (e) => e.name === 'ConfigError' && /https_proxy takes one value that must be an http:\/\/ or https:\/\/ URL .*; `set https_proxy ""` removes it/.test(e.message) && !e.message.includes('FAKE-pass'),
    );
  }
  const d = tmpDir();
  const file = path.join(d, 'cfg', 'config.json');
  writeSetting(file, 'https_proxy', [FAKE_PROXY], { env: {}, stateDir: path.join(d, 'state') });
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).https_proxy, FAKE_PROXY);
  const r = writeSetting(file, 'https_proxy', [''], { env: {}, stateDir: path.join(d, 'state') });
  assert.equal(r.removed, true);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), {});
});

function cliEnv(d, extra = {}) {
  return { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ...isolatedEnv(path.join(d, 'home'), { HOME: path.join(d, 'home'), USERPROFILE: path.join(d, 'home'), CHEAP_EYES_STATE_DIR: path.join(d, 'state'), CHEAP_EYES_CONFIG: path.join(d, 'config.json'), ...extra }) };
}

test('cheap-eyes set https_proxy (the CLI): the login masked in the output, a note on plain text, the env proxy named when it wins', () => {
  const d = tmpDir();
  fs.writeFileSync(path.join(d, 'config.json'), '{}');
  const env = cliEnv(d);
  const r = spawnSync(process.execPath, [...CLI_ARGS, 'set', 'https_proxy', FAKE_PROXY], { env, cwd: d, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, new RegExp(`^https_proxy = http://\\*\\*\\*:\\*\\*\\*@proxy\\.test:3128 written to .*config\\.json$`, 'm'));
  assert.match(r.stdout, /^note: the login in the proxy URL is stored in plain text in .*config\.json/m);
  assert.ok(!r.stdout.includes('FAKE-pass') && !r.stderr.includes('FAKE-pass'));
  assert.equal(JSON.parse(fs.readFileSync(path.join(d, 'config.json'), 'utf8')).https_proxy, FAKE_PROXY);

  const over = spawnSync(process.execPath, [...CLI_ARGS, 'set', 'https_proxy', 'http://proxy.test:8080'], { env: { ...env, HTTPS_PROXY: 'http://other.test:1', NODE_USE_ENV_PROXY: '1' }, cwd: d, encoding: 'utf8' });
  assert.equal(over.status, 0, over.stderr);
  assert.match(over.stdout, /^warning: env HTTPS_PROXY is set here and takes precedence over https_proxy of the settings file$/m);

  const bad = spawnSync(process.execPath, [...CLI_ARGS, 'set', 'https_proxy', 'FAKE-pass@nowhere'], { env, cwd: d, encoding: 'utf8' });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /nothing was written/);
  assert.ok(!bad.stderr.includes('FAKE-pass'));

  const clear = spawnSync(process.execPath, [...CLI_ARGS, 'set', 'https_proxy', ''], { env, cwd: d, encoding: 'utf8' });
  assert.equal(clear.status, 0, clear.stderr);
  assert.match(clear.stdout, /^https_proxy removed from /m);
  assert.equal(JSON.parse(fs.readFileSync(path.join(d, 'config.json'), 'utf8')).https_proxy, undefined);
});

test('precedence: env CHEAP_EYES_HTTPS_PROXY > an HTTPS_PROXY Node uses > the https_proxy setting; an ignored HTTPS_PROXY does not block it', () => {
  const settings = { url: FAKE_PROXY, file: '/cfg/config.json' };
  const setGlobal = () => {};
  const own = launcherProxyPlan({}, { settings, setGlobal });
  assert.equal(own.mode, 'in-process');
  assert.equal(own.fromSettings, true);
  assert.deepEqual(own.vars, { HTTPS_PROXY: FAKE_PROXY, https_proxy: FAKE_PROXY, NODE_USE_ENV_PROXY: '1', CHEAP_EYES_PROXY_VIA: 'in-process', CHEAP_EYES_PROXY_SOURCE: 'https_proxy in /cfg/config.json' });

  const launcher = launcherProxyPlan({ CHEAP_EYES_HTTPS_PROXY: 'http://launcher.test:1' }, { settings, setGlobal });
  assert.equal(launcher.vars.HTTPS_PROXY, 'http://launcher.test:1');
  assert.equal(launcher.fromSettings, false);

  const inUse = { HTTPS_PROXY: 'http://env.test:2', NODE_USE_ENV_PROXY: '1' };
  assert.equal(launcherProxyPlan(inUse, { settings, setGlobal, execArgv: [], nodeVersion: '24.22.1' }), null);
  assert.equal(envProxySource(inUse, [], '24.22.1'), 'env HTTPS_PROXY');

  // A desktop app's system proxy without NODE_USE_ENV_PROXY: Node ignores it, the setting goes on (and replaces it).
  const ignored = launcherProxyPlan({ HTTPS_PROXY: 'http://192.0.2.7:8080' }, { settings, setGlobal, execArgv: [], nodeVersion: '24.22.1' });
  assert.equal(ignored.mode, 'in-process');
  assert.equal(ignored.vars.HTTPS_PROXY, FAKE_PROXY);

  const restart = launcherProxyPlan({ X: '1' }, { settings, setGlobal: null, nodeVersion: '22.22.0' });
  assert.equal(restart.mode, 'restart');
  assert.equal(restart.env.CHEAP_EYES_PROXY_SOURCE, 'https_proxy in /cfg/config.json');
  assert.equal(launcherProxyPlan(restart.env, { settings, setGlobal: null, nodeVersion: '22.22.0' }), null, 'the restarted child does not restart again');
  const old = launcherProxyPlan({}, { settings, setGlobal: null, nodeVersion: '22.17.0' });
  assert.match(old.error, /^the https_proxy setting is set, but Node 22\.17\.0 cannot use a proxy/);
  assert.ok(!old.error.includes('FAKE-pass'));
  assert.equal(launcherProxyPlan({}, { settings: null, setGlobal }), null);
  assert.equal(settingsProxyOf({ config: { https_proxy: ' ' }, file: 'x' }), null);
  assert.match(proxyFailText('x', {}, { fromSettings: true }), /^the proxy in the https_proxy setting could not be switched on: x\.\nto fix: remove it \(`cheap-eyes set https_proxy ""`\) to connect directly, and restart the server$/);
});

test('switched on from the setting: the source and the masked proxy in the state line, eyes_stats and the 403 text', async () => {
  const target = {};
  const calls = [];
  const plan = launcherProxyPlan(target, { settings: { url: FAKE_PROXY, file: '/cfg/config.json' }, setGlobal: (e) => calls.push(e.HTTPS_PROXY) });
  assert.equal(switchOnInProcess(plan, target), null);
  assert.deepEqual(calls, [FAKE_PROXY]);
  assert.equal(proxyDescription(target, [], '24.22.1'), `HTTPS_PROXY set (from https_proxy in /cfg/config.json, switched on in this process): ${MASKED}`);
  const d = tmpDir();
  const ctx = { config: parseConfig({ read_roots: [d] }), stateDir: { path: path.join(d, 'state') }, resultsDir: path.join(d, 'state', 'results') };
  const stats = await eyesStats({}, ctx, { key: null, env: target, versions: { node: '24.22.1' } });
  assert.match(stats, /^runtime: Node 24\.22\.1; proxy: HTTPS_PROXY set \(from https_proxy in \/cfg\/config\.json, switched on in this process\): http:\/\/\*\*\*:\*\*\*@proxy\.test:3128$/m);
  assert.ok(!stats.includes('FAKE-pass'));
  const refused = regionBlockedText(target, { command: 'cheap-eyes' });
  assert.match(refused, /A proxy is needed: the proxy in the https_proxy setting \(http:\/\/\*\*\*:\*\*\*@proxy\.test:3128\) is refused too: put a proxy in another region there with `cheap-eyes set https_proxy http:\/\/host:port` and restart the server/);
  assert.ok(!refused.includes('FAKE-pass'));
});

test('cliCommand: the launcher of an install made by the install scripts, quoted when needed; elsewhere cheap-eyes', () => {
  const has = (f) => f.endsWith('install.json');
  assert.equal(cliCommand({ cliFile: 'C:\\Users\\m\\AppData\\Local\\Programs\\cheap-eyes\\node_modules\\cheap-eyes\\src\\cli.js', platform: 'win32', exists: has }), 'C:\\Users\\m\\AppData\\Local\\Programs\\cheap-eyes\\cheap-eyes.cmd');
  assert.equal(cliCommand({ cliFile: 'C:\\Users\\M K\\AppData\\Local\\Programs\\cheap-eyes\\node_modules\\cheap-eyes\\src\\cli.js', platform: 'win32', exists: has }), '& "C:\\Users\\M K\\AppData\\Local\\Programs\\cheap-eyes\\cheap-eyes.cmd"');
  assert.equal(cliCommand({ cliFile: '/home/m/.local/share/cheap-eyes/node_modules/cheap-eyes/src/cli.js', platform: 'linux', exists: has }), '/home/m/.local/share/cheap-eyes/cheap-eyes');
  assert.equal(cliCommand({ cliFile: "/Users/o'k/.local/share/cheap-eyes/node_modules/cheap-eyes/src/cli.js", platform: 'darwin', exists: has }), `'/Users/o'\\''k/.local/share/cheap-eyes/cheap-eyes'`);
  assert.equal(cliCommand({ cliFile: '/home/m/.local/share/cheap-eyes/node_modules/cheap-eyes/src/cli.js', platform: 'linux', exists: () => false }), 'cheap-eyes', 'no install record: an npm or npx install');
  assert.equal(cliCommand({ cliFile: '/repo/cheap-eyes/src/cli.js', platform: 'linux', exists: has }), 'cheap-eyes');
});

test('check-config: the proxy from the setting with its source; the setting named as not used when the environment wins', async () => {
  const d = tmpDir();
  const cfg = writeJson(path.join(d, 'config.json'), { read_roots: [d], https_proxy: FAKE_PROXY });
  const base = isolatedEnv(d, { CHEAP_EYES_STATE_DIR: path.join(d, 'state'), CHEAP_EYES_CONFIG: cfg });
  const loaded = loadConfig({ env: base, cwd: d, homedir: d });
  const env = { ...base };
  const on = await checkConfig({ env, cwd: d, homedir: d, proxyPlan: launcherProxyPlan(env, { settings: settingsProxyOf(loaded), setGlobal: () => {} }) });
  assert.equal(on.code, 0, on.text);
  assert.ok(on.text.includes(`proxy:          HTTPS_PROXY set (from https_proxy in ${cfg}, switched on in this process): ${MASKED}`), on.text);
  const env2 = { ...base, HTTPS_PROXY: 'http://env.test:2', NODE_USE_ENV_PROXY: '1' };
  const over = await checkConfig({ env: env2, cwd: d, homedir: d });
  assert.match(over.text, /^proxy: {10}HTTPS_PROXY set \(from env HTTPS_PROXY\): http:\/\/env\.test:2; the https_proxy setting \(http:\/\/\*\*\*:\*\*\*@proxy\.test:3128\) is not used: env HTTPS_PROXY takes precedence$/m);
  const env3 = { ...base };
  const restart = await checkConfig({ env: env3, cwd: d, homedir: d, proxyPlan: launcherProxyPlan(env3, { settings: settingsProxyOf(loaded), setGlobal: null, nodeVersion: '22.22.0' }) });
  assert.match(restart.text, /^proxy: {10}direct in this process; the https_proxy setting \(http:\/\/\*\*\*:\*\*\*@proxy\.test:3128\) is set: the stdio server starts itself again through it/m);
  for (const r of [on, over, restart]) assert.ok(!r.text.includes('FAKE-pass'));
  // The CLI, as a person runs it: switched on in its own process, or a restart line on an older Node.
  const cli = spawnSync(process.execPath, [...CLI_ARGS, 'check-config'], { env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ...base }, cwd: d, encoding: 'utf8' });
  assert.match(cli.stdout, /^proxy: {10}(HTTPS_PROXY set \(from https_proxy in .*config\.json, switched on in this process\): http:\/\/\*\*\*:\*\*\*@proxy\.test:3128|direct in this process; the https_proxy setting .* is set: the stdio server starts itself again through it.*)$/m);
  assert.ok(!cli.stdout.includes('FAKE-pass') && !cli.stderr.includes('FAKE-pass'));
});

test('the stdio server switches the https_proxy setting on at start and shows it in eyes_stats', async () => {
  const d = tmpDir();
  const cfg = writeJson(path.join(d, 'config.json'), { read_roots: [d], https_proxy: FAKE_PROXY });
  const preload = pathToFileURL(path.join(import.meta.dirname, 'fixtures', 'proxy-runtime.mjs')).href;
  const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ...isolatedEnv(d, { HOME: d, USERPROFILE: d, CHEAP_EYES_STATE_DIR: path.join(d, 'state'), CHEAP_EYES_CONFIG: cfg, FIXTURE_PROXY_RUNTIME: 'fake-global-proxy' }) };
  const child = spawn(process.execPath, ['--import', preload, ...CLI_ARGS, d], { env, stdio: ['pipe', 'pipe', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', (c) => (stderr += c));
  const pending = new Map();
  createInterface({ input: child.stdout }).on('line', (l) => {
    const m = JSON.parse(l);
    pending.get(m.id)?.(m);
  });
  let id = 0;
  const request = (method, params) =>
    new Promise((resolve, reject) => {
      const n = ++id;
      const t = setTimeout(() => reject(new Error(`timeout; stderr: ${stderr}`)), 15000);
      pending.set(n, (m) => (clearTimeout(t), resolve(m)));
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: n, method, params }) + '\n');
    });
  try {
    await request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } });
    const r = await request('tools/call', { name: 'eyes_stats', arguments: {} });
    const text = r.result.content[0].text;
    assert.match(text, /^runtime: Node \S+; proxy: HTTPS_PROXY set \(from https_proxy in .*config\.json, switched on in this process\): http:\/\/\*\*\*:\*\*\*@proxy\.test:3128$/m);
    assert.match(stderr, /fixture: setGlobalProxyFromEnv called; NODE_USE_ENV_PROXY=1/);
    assert.ok(!text.includes('FAKE-pass') && !stderr.includes('FAKE-pass'));
  } finally {
    await new Promise((resolve) => {
      child.once('exit', resolve);
      child.stdin.end();
    });
  }
});
