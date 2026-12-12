import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import {
  BACKUP_SUFFIX,
  carryOver,
  desktopDataDirs,
  isOurs,
  main,
  parseJsonConfig,
  purgeState,
  register,
  removeMcpServer,
  serverEntry,
  shownPath,
  tomlEntry,
  tomlRemoveEntry,
  tomlSetEntry,
  unregister,
  writeLauncher,
} from '../src/clients.js';
import { isolatedEnv, tmpDir, writeJson } from './helpers.js';

const CLIENTS_JS = path.join(import.meta.dirname, '..', 'src', 'clients.js');

// What the fake CLIs do with `mcp add` / `mcp remove` when they emulate the real ones:
// edit ~/.claude.json or ~/.codex/config.toml, and refuse to add a name that is there.
function emulate(home, command, args) {
  const add = args[1] === 'add';
  const cut = args.indexOf('--');
  const name = add ? (command === 'codex' ? args[2] : args[cut - 1]) : args[args.length - 1];
  const env = Object.fromEntries(args.slice(0, add ? cut : args.length).flatMap((a, k) => (args[k - 1] === '--env' ? [a.split('=')] : [])));
  if (command === 'claude') {
    const file = path.join(home, '.claude.json');
    const data = fs.existsSync(file) ? JSON.parse(read(file)) : {};
    const servers = data.mcpServers ?? {};
    if (add && servers[name]) return 1;
    if (!add && !servers[name]) return 1;
    if (add) servers[name] = { type: 'stdio', command: args[cut + 1], args: args.slice(cut + 2), env };
    else delete servers[name];
    writeJson(file, { ...data, mcpServers: servers });
    return 0;
  }
  const file = path.join(home, '.codex', 'config.toml');
  const text = fs.existsSync(file) ? read(file) : '';
  const there = tomlEntry(text, name).kind !== 'none';
  if (add === there) return 1;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, add ? tomlSetEntry(text, args[cut + 1], args.slice(cut + 2), name) : tomlRemoveEntry(text, name));
  return 0;
}

// A sandbox: a home folder, an install folder with a package in it, fake client CLIs
// (with `emulated`, they edit their config files as the real ones do).
function sandbox({ claude = false, codex = false, emulated = false } = {}) {
  const home = tmpDir();
  const dir = path.join(home, 'install');
  const entry = serverEntry(dir);
  fs.mkdirSync(path.dirname(entry), { recursive: true });
  fs.writeFileSync(entry, '');
  writeJson(path.join(dir, 'node_modules', 'cheap-eyes', 'package.json'), { name: 'cheap-eyes', version: '9.9.9' });
  const node = path.join(home, 'node', process.platform === 'win32' ? 'node.exe' : 'node');
  const calls = [];
  const exits = {};
  const sys = {
    platform: process.platform,
    env: isolatedEnv(home, { XDG_CONFIG_HOME: path.join(home, '.config') }),
    homedir: home,
    cwd: home,
    find: (name) => ((name === 'claude' && claude) || (name === 'codex' && codex) ? { kind: 'exe', file: name, command: name, prefix: [] } : null),
    run: (found, args) => {
      calls.push([found.command, ...args]);
      if (exits[args[1]]) return { code: exits[args[1]], out: '' };
      return { code: emulated ? emulate(home, found.command, args) : 0, out: '' };
    },
  };
  return { home, dir, entry, node, sys, calls, exits };
}

const read = (f) => fs.readFileSync(f, 'utf8');
const desktopDir = (sys) => desktopDataDirs(sys)[process.platform === 'win32' ? 3 : 0];

test('carryOver: the environment and the folders of an earlier entry', () => {
  assert.deepEqual(carryOver({ command: 'npx', args: ['-y', 'cheap-eyes', '/notes', '/logs'], env: { A: '1', N: 2 } }), { env: { A: '1' }, extra: ['/notes', '/logs'] });
  assert.deepEqual(carryOver({ command: 'npx', args: ['-y', 'cheap-eyes@0.3.0'] }), { env: {}, extra: [] });
  assert.deepEqual(carryOver({ command: '/x/node', args: ['/i/node_modules/cheap-eyes/src/cli.js', '/notes'] }), { env: {}, extra: ['/notes'] });
  assert.deepEqual(carryOver({ command: 'C:\\npm\\cheap-eyes.cmd', args: ['C:\\notes'] }), { env: {}, extra: ['C:\\notes'] });
  assert.deepEqual(carryOver({ command: 'other', args: ['x'] }), { env: {}, extra: [] });
  assert.deepEqual(carryOver(null), { env: {}, extra: [] });
});

test('TOML: the table is appended and removed again byte for byte; other tables stay', () => {
  for (const orig of ['model = "o3"\n\n[mcp_servers.other]\ncommand = "x"\nargs = ["a"]\n', 'model = "o3"\r\n[x]\r\ny = 1\r\n', '', 'a = 1']) {
    const added = tomlSetEntry(orig, 'C:\\n\\node.exe', ['C:\\d "q"\\cli.js']);
    const t = tomlEntry(added);
    assert.equal(t.kind, 'table');
    assert.equal(t.entry.command, 'C:\\n\\node.exe');
    assert.deepEqual(t.entry.args, ['C:\\d "q"\\cli.js']);
    assert.ok(added.startsWith(orig.replace(/[^\n]$/, (c) => c)));
    const back = tomlRemoveEntry(added);
    assert.equal(back, orig === 'a = 1' ? 'a = 1\n' : orig);
  }
});

test('TOML: command and args replaced in place; comments, other keys and the env sub-table kept', () => {
  const text = '[a]\nx = 1\n\n[mcp_servers.cheap-eyes]\ncommand = "npx" # old\nargs = [\n  "-y",\n  "cheap-eyes", # pkg\n  \'/notes\',\n]\nstartup_timeout_sec = 30\n\n[mcp_servers.cheap-eyes.env]\nCHEAP_EYES_OPENROUTER_KEY = "k"\n\n[b]\ny = 2\n';
  const t = tomlEntry(text);
  assert.equal(t.kind, 'table');
  assert.deepEqual(t.entry, { env: { CHEAP_EYES_OPENROUTER_KEY: 'k' }, command: 'npx', args: ['-y', 'cheap-eyes', '/notes'] });
  const set = tomlSetEntry(text, '/n/node', ['/d/cli.js', '/notes']);
  assert.equal(set, '[a]\nx = 1\n\n[mcp_servers.cheap-eyes]\ncommand = "/n/node"\nargs = ["/d/cli.js", "/notes"]\nstartup_timeout_sec = 30\n\n[mcp_servers.cheap-eyes.env]\nCHEAP_EYES_OPENROUTER_KEY = "k"\n\n[b]\ny = 2\n');
  assert.equal(tomlRemoveEntry(set), '[a]\nx = 1\n\n[b]\ny = 2\n');
  assert.equal(tomlEntry('[mcp_servers."cheap-eyes"]\ncommand = \'x\'\nenv = { A = "1", "B" = \'2\' }\n').entry.env.B, '2');
});

test('TOML: forms it does not edit are reported, never rewritten', () => {
  for (const text of [
    '[mcp_servers]\ncheap-eyes = { command = "x" }\n',
    '[mcp_servers]\ncheap-eyes.command = "x"\n',
    'mcp_servers.cheap-eyes.command = "x"\n',
    '[mcp_servers.cheap-eyes.env]\nA = "b"\n',
    '[mcp_servers.cheap-eyes]\ncommand = "a"\n[mcp_servers.cheap-eyes]\ncommand = "b"\n',
    '[mcp_servers.cheap-eyes]\ncommand = """\nx"""\n',
  ]) {
    assert.equal(tomlEntry(text).kind, 'other', text);
    assert.throws(() => tomlSetEntry(text, '/n', ['/c']));
    assert.equal(tomlRemoveEntry(text), text);
  }
  // A table header inside a multi-line string is not a header.
  assert.equal(tomlEntry('note = """\n[mcp_servers.cheap-eyes]\n"""\n').kind, 'none');
});

test('JSON config: indent and line ends found; what cannot be edited says why', () => {
  assert.deepEqual(parseJsonConfig('{\r\n    "a": 1\r\n}'), { data: { a: 1 }, indent: '    ', eol: '\r\n' });
  assert.deepEqual(parseJsonConfig(''), { data: {}, indent: '  ', eol: '\n' });
  assert.match(parseJsonConfig('{ // c\n}').error, /not plain JSON/);
  assert.match(parseJsonConfig('[]').error, /top level/);
  assert.match(parseJsonConfig('{"mcpServers": []}').error, /mcpServers/);
});

test('register: Cursor and the Codex file get absolute entries with backups; unrelated content kept; a second run changes nothing', () => {
  const s = sandbox();
  const cursor = writeJson(path.join(s.home, '.cursor', 'mcp.json'), { mcpServers: { other: { command: 'x', args: ['y'] } }, keep: true });
  const codex = path.join(s.home, '.codex', 'config.toml');
  fs.mkdirSync(path.dirname(codex));
  fs.writeFileSync(codex, 'model = "o3"\n\n[mcp_servers.other]\ncommand = "x"\n');
  const cursorBefore = read(cursor);
  const codexBefore = read(codex);
  const r = register({ dir: s.dir, node: s.node, sys: s.sys });
  assert.equal(r.code, 0, r.lines.join('\n'));
  const text = r.lines.join('\n');
  assert.match(text, /cheap-eyes 9\.9\.9 is installed in /);
  assert.match(text, /Cursor: registered in .*mcp\.json/);
  assert.match(text, /Codex: registered in .*config\.toml/);
  assert.match(text, /Claude Code: skipped: not found \(no `claude` command on PATH\)/);
  assert.match(text, /Claude Desktop: skipped: install the cheap-eyes extension \(\.mcpb\) instead - https:\/\/github\.com\/st412m\/cheap-eyes\/releases\/download\/v9\.9\.9\/cheap-eyes-9\.9\.9\.mcpb/);
  assert.match(text, /Next: restart the client/);
  const c = JSON.parse(read(cursor));
  assert.deepEqual(c.mcpServers['cheap-eyes'], { command: s.node, args: [s.entry] });
  assert.ok(path.isAbsolute(c.mcpServers['cheap-eyes'].command) && path.isAbsolute(c.mcpServers['cheap-eyes'].args[0]));
  assert.deepEqual(c.mcpServers.other, { command: 'x', args: ['y'] });
  assert.equal(c.keep, true);
  assert.equal(read(cursor + BACKUP_SUFFIX), cursorBefore);
  assert.equal(read(codex + BACKUP_SUFFIX), codexBefore);
  assert.deepEqual(tomlEntry(read(codex)).entry.args, [s.entry]);
  assert.ok(read(codex).startsWith(codexBefore));
  assert.ok(fs.existsSync(path.join(s.dir, 'install.json')));

  const cursorAfter = read(cursor);
  const codexAfter = read(codex);
  fs.rmSync(cursor + BACKUP_SUFFIX);
  const again = register({ dir: s.dir, node: s.node, sys: s.sys });
  assert.match(again.lines.join('\n'), /Cursor: already registered, nothing changed/);
  assert.match(again.lines.join('\n'), /Codex: already registered, nothing changed/);
  assert.equal(read(cursor), cursorAfter);
  assert.equal(read(codex), codexAfter);
  assert.ok(!fs.existsSync(cursor + BACKUP_SUFFIX), 'no backup when nothing changes');

  const u = unregister({ dir: s.dir, sys: s.sys });
  assert.equal(u.code, 0, u.lines.join('\n'));
  assert.deepEqual(JSON.parse(read(cursor)), JSON.parse(cursorBefore));
  assert.equal(read(codex), codexBefore);
  assert.match(u.lines.join('\n'), /State folder kept: /);
});

test('register: an earlier hand-made entry is replaced, its env and folders kept; next to a remote one it is cheap-eyes-local', () => {
  const s = sandbox();
  const cursor = writeJson(path.join(s.home, '.cursor', 'mcp.json'), { mcpServers: { 'cheap-eyes': { command: 'npx', args: ['-y', 'cheap-eyes', '/notes'], env: { HTTPS_PROXY: 'http://p:1' }, disabled: false } } });
  const r = register({ dir: s.dir, node: s.node, sys: s.sys });
  assert.match(r.lines.join('\n'), /replaced the earlier cheap-eyes entry \(npx ...\)/);
  assert.deepEqual(JSON.parse(read(cursor)).mcpServers['cheap-eyes'], { command: s.node, args: [s.entry, '/notes'], env: { HTTPS_PROXY: 'http://p:1' }, disabled: false });
  assert.doesNotMatch(r.lines.join('\n'), /http:\/\/p:1/);

  // A remote cheap-eyes: the local install goes next to it as cheap-eyes-local.
  const remote = { url: 'https://example.com/private_x/mcp' };
  writeJson(cursor, { mcpServers: { 'cheap-eyes': remote } });
  const r2 = register({ dir: s.dir, node: s.node, sys: s.sys });
  assert.match(r2.lines.join('\n'), /Cursor: registered as cheap-eyes-local in .*mcp\.json\n {4}the cheap-eyes entry is a remote server and stays as it is; files on this computer go through cheap-eyes-local/);
  assert.deepEqual(JSON.parse(read(cursor)).mcpServers, { 'cheap-eyes': remote, 'cheap-eyes-local': { command: s.node, args: [s.entry] } });

  // The remote entry gone: the next run takes the name cheap-eyes and drops cheap-eyes-local.
  writeJson(cursor, { mcpServers: { 'cheap-eyes-local': { command: s.node, args: [s.entry] } } });
  const r3 = register({ dir: s.dir, node: s.node, sys: s.sys });
  assert.match(r3.lines.join('\n'), /Cursor: registered in .*\n.*removed this install's cheap-eyes-local entry/);
  assert.deepEqual(JSON.parse(read(cursor)).mcpServers, { 'cheap-eyes': { command: s.node, args: [s.entry] } });

  // A cheap-eyes-local of someone else next to the remote one: both kept, nothing written.
  writeJson(cursor, { mcpServers: { 'cheap-eyes': remote, 'cheap-eyes-local': { command: 'npx', args: ['-y', 'cheap-eyes'] } } });
  const before = read(cursor);
  const r4 = register({ dir: s.dir, node: s.node, sys: s.sys });
  assert.match(r4.lines.join('\n'), /Cursor: skipped: .*its cheap-eyes entry is a remote server and its cheap-eyes-local entry is not this install's \(npx\); both kept/);
  assert.equal(read(cursor), before);
  assert.match(r4.lines.join('\n'), /No client was registered\. Add this to the MCP settings/);
  const u = unregister({ dir: s.dir, sys: s.sys });
  assert.equal(read(cursor), before);
  assert.match(u.lines.join('\n'), /Cursor: kept: .*its cheap-eyes entry is a remote server \(https:\/\/example\.com\/private_x\/mcp\); its cheap-eyes-local entry is not this install's \(npx\)/);
});

test('register: Claude Code and Codex through their CLIs; the env of an earlier entry is passed on, never shown', () => {
  const s = sandbox({ claude: true, codex: true });
  writeJson(path.join(s.home, '.claude.json'), { mcpServers: { 'cheap-eyes': { type: 'stdio', command: 'npx', args: ['-y', 'cheap-eyes'], env: { CHEAP_EYES_OPENROUTER_KEY: 'sk-or-v1-secret' } } } });
  const r = register({ dir: s.dir, node: s.node, sys: s.sys });
  assert.equal(r.code, 0, r.lines.join('\n'));
  assert.deepEqual(s.calls, [
    ['claude', 'mcp', 'remove', '--scope', 'user', 'cheap-eyes'],
    ['claude', 'mcp', 'add', '--scope', 'user', '--env', 'CHEAP_EYES_OPENROUTER_KEY=sk-or-v1-secret', '--transport', 'stdio', 'cheap-eyes', '--', s.node, s.entry],
    ['codex', 'mcp', 'add', 'cheap-eyes', '--', s.node, s.entry],
  ]);
  const text = r.lines.join('\n');
  assert.match(text, /Claude Code: registered in user scope, through `claude mcp add`/);
  assert.match(text, /its environment kept: CHEAP_EYES_OPENROUTER_KEY/);
  assert.doesNotMatch(text, /sk-or-v1-secret/);

  // Identical entry: no call. Without a config file the add runs; a failed add removes nothing.
  writeJson(path.join(s.home, '.claude.json'), { mcpServers: { 'cheap-eyes': { type: 'stdio', command: s.node, args: [s.entry], env: {} } } });
  s.calls.length = 0;
  fs.mkdirSync(path.join(s.home, '.codex'));
  fs.writeFileSync(path.join(s.home, '.codex', 'config.toml'), `[mcp_servers.cheap-eyes]\ncommand = ${JSON.stringify(s.node)}\nargs = [${JSON.stringify(s.entry)}]\n`);
  const r2 = register({ dir: s.dir, node: s.node, sys: s.sys });
  assert.deepEqual(s.calls, []);
  assert.match(r2.lines.join('\n'), /Claude Code: already registered/);
  assert.match(r2.lines.join('\n'), /Codex: already registered/);

  fs.rmSync(path.join(s.home, '.claude.json'));
  s.exits.add = 1;
  const r3 = register({ dir: s.dir, node: s.node, sys: s.sys });
  assert.deepEqual(s.calls.map((c) => c.slice(0, 3)), [['claude', 'mcp', 'add']]);
  assert.equal(r3.code, 1);
  assert.match(r3.lines.join('\n'), /Claude Code: FAILED: claude mcp add exited with 1: no output; if a cheap-eyes entry is there already, it was left alone: remove it with `claude mcp remove --scope user cheap-eyes` if it is an old local one/);
});

test('register: a foreign cheap-eyes-local next to a remote cheap-eyes in Claude Code is kept; a Windows shim that needs a shell is not run', () => {
  const s = sandbox({ claude: true });
  writeJson(path.join(s.home, '.claude.json'), { mcpServers: { 'cheap-eyes': { type: 'http', url: 'https://example.com/private_x/mcp' }, 'cheap-eyes-local': { type: 'stdio', command: '/elsewhere/node', args: ['/elsewhere/cli.js'] } } });
  const r = register({ dir: s.dir, node: s.node, sys: s.sys });
  assert.deepEqual(s.calls, []);
  assert.match(r.lines.join('\n'), /Claude Code: skipped: its cheap-eyes entry is a remote server and its cheap-eyes-local entry is not this install's \(\/elsewhere\/node\); both kept/);
  unregister({ dir: s.dir, sys: s.sys });
  assert.deepEqual(s.calls, []);

  fs.rmSync(path.join(s.home, '.claude.json'));
  s.sys.find = (name) => (name === 'claude' ? { kind: 'shim-unknown', file: 'C:\\x\\claude.cmd' } : null);
  const r2 = register({ dir: s.dir, node: s.node, sys: s.sys });
  assert.deepEqual(s.calls, []);
  assert.match(r2.lines.join('\n'), /Claude Code: skipped: C:\\x\\claude\.cmd cannot be run without a shell; run this yourself: claude mcp add/);
});

// Each kind of client with a remote cheap-eyes entry: how to set it up and read it back.
const SIDE_BY_SIDE_KINDS = {
  'Claude Code (CLI)': {
    label: 'Claude Code',
    opts: { claude: true },
    file: (s) => path.join(s.home, '.claude.json'),
    setup: (s, file) => writeJson(file, { mcpServers: { 'cheap-eyes': { type: 'http', url: 'https://example.com/private_x/mcp' }, other: { command: 'x' } } }),
    entries: (file) => JSON.parse(read(file)).mcpServers,
    local: (s) => ({ type: 'stdio', command: s.node, args: [s.entry], env: {} }),
  },
  'Codex (CLI)': {
    label: 'Codex',
    opts: { codex: true },
    file: (s) => path.join(s.home, '.codex', 'config.toml'),
    setup: (s, file) => {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, 'model = "o3"\n\n[mcp_servers.cheap-eyes]\nurl = "https://example.com/private_x/mcp"\n');
    },
    entries: (file) => Object.fromEntries(['cheap-eyes', 'cheap-eyes-local'].map((n) => [n, tomlEntry(read(file), n).entry]).filter(([, e]) => e)),
    local: (s) => ({ env: {}, command: s.node, args: [s.entry] }),
  },
  'Cursor (JSON)': {
    label: 'Cursor',
    file: (s) => path.join(s.home, '.cursor', 'mcp.json'),
    setup: (s, file) => writeJson(file, { mcpServers: { 'cheap-eyes': { url: 'https://example.com/private_x/mcp', headers: { A: 'b' } } } }),
    entries: (file) => JSON.parse(read(file)).mcpServers,
    local: (s) => ({ command: s.node, args: [s.entry] }),
  },
};
SIDE_BY_SIDE_KINDS['Codex (file)'] = { ...SIDE_BY_SIDE_KINDS['Codex (CLI)'], opts: {} };

for (const [kind, k] of Object.entries(SIDE_BY_SIDE_KINDS)) {
  test(`side by side, ${kind}: a remote cheap-eyes stays, the local install is added as cheap-eyes-local; a re-run changes nothing; uninstall leaves the remote`, () => {
    const s = sandbox({ ...k.opts, emulated: true });
    const file = k.file(s);
    k.setup(s, file);
    const original = read(file);
    const remote = k.entries(file)['cheap-eyes'];
    const r = register({ dir: s.dir, node: s.node, sys: s.sys });
    const text = r.lines.join('\n');
    assert.equal(r.code, 0, text);
    assert.match(text, new RegExp(`\\n  ${k.label}: registered as cheap-eyes-local\\b.*\\n {4}the cheap-eyes entry is a remote server and stays as it is; files on this computer go through cheap-eyes-local\\n`));
    const after = k.entries(file);
    assert.deepEqual(after['cheap-eyes'], remote, 'the remote entry is untouched');
    assert.deepEqual(after['cheap-eyes-local'], k.local(s));
    assert.ok(path.isAbsolute(after['cheap-eyes-local'].command) && path.isAbsolute(after['cheap-eyes-local'].args[0]));
    assert.ok(!s.calls.some((c) => c.includes('remove')), 'no remove through the CLI');

    const written = read(file);
    s.calls.length = 0;
    const again = register({ dir: s.dir, node: s.node, sys: s.sys });
    assert.match(again.lines.join('\n'), new RegExp(`\\n  ${k.label}: already registered as cheap-eyes-local, nothing changed\\n {4}the cheap-eyes entry is a remote server`));
    assert.equal(read(file), written);
    assert.deepEqual(s.calls, []);

    const u = unregister({ dir: s.dir, sys: s.sys });
    const utext = u.lines.join('\n');
    assert.equal(u.code, 0, utext);
    assert.match(utext, new RegExp(`\\n  ${k.label}: removed cheap-eyes-local \\S.*\\n {4}kept: its cheap-eyes entry is a remote server`));
    const left = k.entries(file);
    assert.deepEqual(left['cheap-eyes'], remote);
    assert.equal(left['cheap-eyes-local'], undefined);
    if (file.endsWith('.toml')) assert.equal(read(file), original, 'config.toml back byte for byte');
    else assert.deepEqual(JSON.parse(read(file)), JSON.parse(original));
  });
}

test('removeMcpServer: one member of the top-level mcpServers out, every other byte kept', () => {
  const t = '{\r\n    "prefs": {"a": "}{\\"x"},\r\n    "mcpServers": {\r\n        "other": {"command": "x"},\r\n        "cheap-eyes": {"command": "n", "args": ["]"]},\r\n        "last": {}\r\n    },\r\n    "z": 1\r\n}\r\n';
  assert.equal(removeMcpServer(t, 'cheap-eyes'), '{\r\n    "prefs": {"a": "}{\\"x"},\r\n    "mcpServers": {\r\n        "other": {"command": "x"},\r\n        "last": {}\r\n    },\r\n    "z": 1\r\n}\r\n');
  assert.equal(removeMcpServer(t, 'last'), '{\r\n    "prefs": {"a": "}{\\"x"},\r\n    "mcpServers": {\r\n        "other": {"command": "x"},\r\n        "cheap-eyes": {"command": "n", "args": ["]"]}\r\n    },\r\n    "z": 1\r\n}\r\n');
  assert.equal(removeMcpServer(t, 'other'), '{\r\n    "prefs": {"a": "}{\\"x"},\r\n    "mcpServers": {\r\n        "cheap-eyes": {"command": "n", "args": ["]"]},\r\n        "last": {}\r\n    },\r\n    "z": 1\r\n}\r\n');
  assert.equal(removeMcpServer('﻿{"mcpServers":{"cheap-eyes":{"a":[1,{"b":null}]}},"k":true}', 'cheap-eyes'), '﻿{"mcpServers":{},"k":true}');
  assert.equal(removeMcpServer('{"x": {"mcpServers": {"cheap-eyes": 1}}}', 'cheap-eyes'), '{"x": {"mcpServers": {"cheap-eyes": 1}}}', 'only the top-level mcpServers');
  assert.equal(removeMcpServer('{"a": 1}', 'cheap-eyes'), '{"a": 1}');
  for (const x of [t, '{"mcpServers":{"cheap-eyes":{}}}']) JSON.parse(removeMcpServer(x, 'cheap-eyes').replace(/^﻿/, ''));
});

test('Claude Desktop: never registered (the extension instead); an entry of this install from an earlier installer is taken out, the rest of the file byte for byte', () => {
  const s = sandbox();
  const skip = /Claude Desktop: skipped: install the cheap-eyes extension \(\.mcpb\) instead - https:\/\/github\.com\/st412m\/cheap-eyes\/releases\/download\/v9\.9\.9\/cheap-eyes-9\.9\.9\.mcpb \(any version: https:\/\/github\.com\/st412m\/cheap-eyes\/releases\/latest\)/;
  const data = desktopDir(s.sys);
  const config = path.join(data, 'claude_desktop_config.json');
  // No data folder: skipped, nothing created.
  const r0 = register({ dir: s.dir, node: s.node, sys: s.sys });
  assert.match(r0.lines.join('\n'), skip);
  assert.ok(!fs.existsSync(config));
  assert.match(r0.lines.join('\n'), /Claude Desktop: install the extension instead \(Settings -> Desktop app -> Extensions: drag the \.mcpb file into that window, or Advanced settings -> install from file\): https:\/\/github\.com\/st412m\/cheap-eyes\/releases\/download\/v/);

  // The app's preferences in its own formatting, someone else's entry, two of this install's.
  fs.mkdirSync(data, { recursive: true });
  const ours = JSON.stringify({ command: s.node, args: [s.entry] });
  const original = `{\r\n\t"preferences": { "sidebar": true, "zoom": 1.50 },\r\n\t"mcpServers": {\r\n\t\t"other": { "command": "x" },\r\n\t\t"cheap-eyes": ${ours},\r\n\t\t"cheap-eyes-local": ${ours}\r\n\t},\r\n\t"windowBounds": [1, 2]\r\n}\r\n`;
  fs.writeFileSync(config, original);
  const r = register({ dir: s.dir, node: s.node, sys: s.sys });
  const text = r.lines.join('\n');
  assert.match(text, skip);
  assert.match(text, /\n {4}removed this install's cheap-eyes and cheap-eyes-local entries from .*claude_desktop_config\.json \(other entries and the app's settings kept; backup: .*claude_desktop_config\.json\.cheap-eyes\.bak\)/);
  assert.equal(read(config), `{\r\n\t"preferences": { "sidebar": true, "zoom": 1.50 },\r\n\t"mcpServers": {\r\n\t\t"other": { "command": "x" }\r\n\t},\r\n\t"windowBounds": [1, 2]\r\n}\r\n`);
  assert.equal(read(config + BACKUP_SUFFIX), original);
  assert.equal(JSON.parse(read(path.join(s.dir, 'install.json'))).clients['claude-desktop'], undefined);

  // A re-run: nothing to take out, nothing written.
  const after = read(config);
  fs.rmSync(config + BACKUP_SUFFIX);
  const again = register({ dir: s.dir, node: s.node, sys: s.sys });
  assert.doesNotMatch(again.lines.join('\n'), /removed this install's/);
  assert.equal(read(config), after);
  assert.ok(!fs.existsSync(config + BACKUP_SUFFIX));

  // Someone else's cheap-eyes (npx, or the extension's name) stays, on install and uninstall.
  const foreign = `{"mcpServers": {"cheap-eyes": {"command": "npx", "args": ["-y", "cheap-eyes"]}}, "p": 1}`;
  fs.writeFileSync(config, foreign);
  register({ dir: s.dir, node: s.node, sys: s.sys });
  assert.equal(read(config), foreign);
  const u0 = unregister({ dir: s.dir, sys: s.sys });
  assert.equal(read(config), foreign);
  assert.doesNotMatch(u0.lines.join('\n'), /Claude Desktop/);

  // Uninstall takes this install's entry out the same way.
  fs.writeFileSync(config, `{"p": 1, "mcpServers": {"cheap-eyes": ${ours}, "other": {}}}`);
  const u = unregister({ dir: s.dir, sys: s.sys });
  assert.match(u.lines.join('\n'), /Claude Desktop: removed cheap-eyes from .*claude_desktop_config\.json\n {4}other entries and the app's settings kept; backup: /);
  assert.equal(read(config), '{"p": 1, "mcpServers": {"other": {}}}');

  // A file an earlier installer created, left with nothing else: deleted.
  fs.writeFileSync(config, `{\n  "mcpServers": {\n    "cheap-eyes": ${ours}\n  }\n}\n`);
  writeJson(path.join(s.dir, 'install.json'), { clients: { 'claude-desktop': { file: config, createdFile: true, createdKey: true } } });
  const r2 = register({ dir: s.dir, node: s.node, sys: s.sys });
  assert.match(r2.lines.join('\n'), /removed this install's cheap-eyes entry: deleted .*claude_desktop_config\.json \(the installer had created it\)/);
  assert.ok(!fs.existsSync(config));
  assert.equal(JSON.parse(read(path.join(s.dir, 'install.json'))).clients['claude-desktop'], undefined);

  // A file that is not plain JSON is left alone and named.
  fs.writeFileSync(config, '{ // comment\n}');
  assert.match(register({ dir: s.dir, node: s.node, sys: s.sys }).lines.join('\n'), /could not check .*claude_desktop_config\.json for an entry of this install: not plain JSON/);
  assert.equal(read(config), '{ // comment\n}');
});

test('Claude Desktop data folders: the Windows places in the order the app uses them', () => {
  const dirs = desktopDataDirs({ platform: 'win32', env: { LOCALAPPDATA: 'C:\\L', APPDATA: 'C:\\R' }, homedir: 'C:\\H' });
  assert.deepEqual(dirs.slice(0, 5), [
    'C:\\L\\Claude-Data\\claude_pzs8sxrjxfjjc',
    'C:\\L\\Claude-Data\\anthropicpbc.claude_fnn82j28hfe8t',
    'C:\\L\\Claude-Data',
    'C:\\R\\Claude',
    'C:\\L\\Packages\\Claude_pzs8sxrjxfjjc\\LocalCache\\Roaming\\Claude',
  ]);
  assert.deepEqual(desktopDataDirs({ platform: 'darwin', env: {}, homedir: '/Users/me' }), ['/Users/me/Library/Application Support/Claude']);
  assert.deepEqual(desktopDataDirs({ platform: 'linux', env: {}, homedir: '/home/me' }), ['/home/me/.config/Claude']);
});

test('unregister: only entries that point into the install folder; a file the installer created is deleted; CLIs from the record', () => {
  const s = sandbox({ claude: true });
  fs.mkdirSync(path.join(s.home, '.cursor'));
  const cursor = path.join(s.home, '.cursor', 'mcp.json');
  register({ dir: s.dir, node: s.node, sys: s.sys });
  assert.ok(fs.existsSync(cursor));
  assert.ok(!fs.existsSync(cursor + BACKUP_SUFFIX), 'nothing to back up for a new file');
  s.calls.length = 0;
  const u = unregister({ dir: s.dir, sys: s.sys });
  assert.equal(u.code, 0, u.lines.join('\n'));
  assert.ok(!fs.existsSync(cursor), 'the file the installer created is gone');
  // No ~/.claude.json: the record says it was added through the CLI.
  assert.deepEqual(s.calls, [['claude', 'mcp', 'remove', '--scope', 'user', 'cheap-eyes']]);

  // Someone else's entry stays.
  writeJson(cursor, { mcpServers: { 'cheap-eyes': { command: 'npx', args: ['-y', 'cheap-eyes'] } } });
  writeJson(path.join(s.home, '.claude.json'), { mcpServers: { 'cheap-eyes': { command: 'npx', args: ['-y', 'cheap-eyes'] } } });
  const before = read(cursor);
  s.calls.length = 0;
  const u2 = unregister({ dir: s.dir, sys: s.sys });
  assert.equal(read(cursor), before);
  assert.deepEqual(s.calls, []);
  assert.match(u2.lines.join('\n'), /Cursor: kept: .*not this install's \(npx\)/);
  assert.match(u2.lines.join('\n'), /Claude Code: kept: its cheap-eyes entry is not this install's \(npx\)/);
  assert.ok(isOurs({ args: [s.entry] }, s.dir) && !isOurs({ args: [s.dir] }, s.dir) && !isOurs({ args: ['cheap-eyes'] }, s.dir));
});

test('purge: the state folder with the stored key goes, and the key is said to live on at OpenRouter; risky folders are refused', () => {
  const s = sandbox();
  const state = process.platform === 'win32' ? path.join(s.sys.env.LOCALAPPDATA, 'cheap-eyes') : path.join(s.home, '.local', 'state', 'cheap-eyes');
  fs.mkdirSync(path.join(state, 'results'), { recursive: true });
  fs.writeFileSync(path.join(state, 'openrouter-key'), 'sk-or-v1-x');
  const lines = purgeState(s.sys, s.dir).join('\n');
  assert.ok(!fs.existsSync(state));
  assert.match(lines, /State folder deleted: .*the stored OpenRouter key/);
  assert.match(lines, /still exists in your OpenRouter account: revoke it at https:\/\/openrouter\.ai\/settings\/keys/);
  assert.doesNotMatch(lines, /sk-or-v1-x/);

  // A state_dir of another name: only the server's own entries go.
  const custom = path.join(s.home, 'mine');
  fs.mkdirSync(path.join(custom, 'results'), { recursive: true });
  fs.writeFileSync(path.join(custom, 'usage.jsonl'), '');
  fs.writeFileSync(path.join(custom, 'notes.txt'), 'keep');
  const sys = { ...s.sys, env: { ...s.sys.env, CHEAP_EYES_STATE_DIR: custom } };
  assert.match(purgeState(sys, s.dir).join('\n'), /has other files/);
  assert.deepEqual(fs.readdirSync(custom), ['notes.txt']);

  const home = { ...s.sys, env: { ...s.sys.env, CHEAP_EYES_STATE_DIR: s.home } };
  assert.match(purgeState(home, s.dir).join('\n'), /State folder NOT deleted/);
  assert.ok(fs.existsSync(path.join(s.home, 'mine', 'notes.txt')));
});

test('launcher and command line', () => {
  assert.equal(shownPath('C:\\Users\\me\\AppData\\Local\\Programs\\cheap-eyes\\cheap-eyes.cmd', 'win32'), 'C:\\Users\\me\\AppData\\Local\\Programs\\cheap-eyes\\cheap-eyes.cmd');
  assert.equal(shownPath('C:\\Users\\A B\\x.cmd', 'win32'), '& "C:\\Users\\A B\\x.cmd"');
  assert.equal(shownPath('/home/a b/x', 'linux'), "'/home/a b/x'");
  assert.equal(shownPath('/home/me/.local/share/cheap-eyes/cheap-eyes', 'linux'), '/home/me/.local/share/cheap-eyes/cheap-eyes');
  const s = sandbox();
  const file = writeLauncher(s.dir, s.node, s.entry);
  if (process.platform === 'win32') assert.equal(read(file), `@"${s.node}" "${s.entry}" %*\r\n`);
  else {
    assert.equal(read(file), `#!/bin/sh\nexec '${s.node}' '${s.entry}' "$@"\n`);
    assert.equal(fs.statSync(file).mode & 0o111, 0o111);
  }
  const errors = [];
  const orig = console.error;
  console.error = (m) => errors.push(m);
  try {
    assert.equal(main(['register', '--dir', s.dir], s.sys), 2);
    assert.equal(main(['frobnicate', '--dir', s.dir], s.sys), 2);
    assert.equal(main(['unregister', '--dir', s.dir, '--bogus'], s.sys), 2);
  } finally {
    console.error = orig;
  }
  assert.match(errors.join('\n'), /--node is required/);
  // Run as a script with no arguments: usage, exit 2.
  const r = spawnSync(process.execPath, [CLIENTS_JS], { encoding: 'utf8' });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /usage: clients\.js register/);
});
