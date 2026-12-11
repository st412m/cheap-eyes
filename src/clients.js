// The MCP clients of this computer, for the install scripts in install/: adds, checks
// and removes the cheap-eyes stdio entry in each client found. Only a client that is
// present is touched, only its cheap-eyes entry is changed, and a file is copied to
// <file>.cheap-eyes.bak before each change. The scripts run it with the Node they set up:
//
//   node <dir>/node_modules/cheap-eyes/src/clients.js register --dir <dir> --node <node> [--node-source downloaded|system]
//   node <dir>/node_modules/cheap-eyes/src/clients.js unregister --dir <dir> [--purge]
//
// An entry is this install's when its first argument lies inside <dir>; uninstall removes
// only such entries. The server command is absolute (<node> <dir>/.../src/cli.js): GUI
// clients do not see the PATH of a shell.
//
// Claude Desktop: an installed cheap-eyes extension (.mcpb) runs its own copy, so no
// config entry is added then. Installed extensions are folders in
// <data dir>/Claude Extensions/<id> and entries of <data dir>/extensions-installations.json;
// the id of a .mcpb is local.mcpb.<author>.<name> (st412m.cheap-eyes from a directory).
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { displayArg, displayCommand, findCommand } from './claude-cli.js';
import { findSettingsFile, readSettingsFile, resolveStateDir } from './config.js';
import { KEY_FILE, KEYS_PAGE } from './signin.js';

export const NAME = 'cheap-eyes';
export const BACKUP_SUFFIX = '.cheap-eyes.bak';
export const RECORD_FILE = 'install.json';
const EXTENSION_ID_RE = /(^|\.)st412m\.cheap-eyes$/i;
const RELEASES = 'https://github.com/st412m/cheap-eyes/releases/latest';
// What the server keeps in a state folder (src/config.js, run.js, usage.js, export.js,
// pick.js, token.js, signin.js).
const STATE_ENTRIES = ['results', 'probe', 'usage.jsonl', 'exports.jsonl', 'models.json', 'token', KEY_FILE];

const apiOf = (platform) => (platform === 'win32' ? path.win32 : path.posix);

export function serverEntry(dir, platform = process.platform) {
  return apiOf(platform).join(dir, 'node_modules', NAME, 'src', 'cli.js');
}

export function launcherPath(dir, platform = process.platform) {
  return apiOf(platform).join(dir, platform === 'win32' ? `${NAME}.cmd` : NAME);
}

function inside(p, dir, platform) {
  if (typeof p !== 'string' || !p) return false;
  const api = apiOf(platform);
  if (!api.isAbsolute(p)) return false;
  const rel = api.relative(dir, p);
  return rel !== '' && !rel.startsWith('..') && !api.isAbsolute(rel);
}

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

export function isOurs(entry, dir, platform = process.platform) {
  return isObject(entry) && Array.isArray(entry.args) && inside(entry.args[0], dir, platform);
}

export function isRemote(entry) {
  return isObject(entry) && (typeof entry.url === 'string' || typeof entry.serverUrl === 'string' || /^(http|sse|streamable)/i.test(entry.type ?? ''));
}

const isPackageArg = (a) => /^cheap-eyes(@\S*)?$/.test(a) || /[\\/]cheap-eyes[\\/]src[\\/]cli\.js$/i.test(a);

// What an earlier cheap-eyes entry passes on: its environment (a key, a proxy) and the
// folders after the package name or the entry script.
export function carryOver(entry) {
  if (!isObject(entry)) return { env: {}, extra: [] };
  const env = isObject(entry.env) ? Object.fromEntries(Object.entries(entry.env).filter(([, v]) => typeof v === 'string')) : {};
  const args = Array.isArray(entry.args) ? entry.args.filter((a) => typeof a === 'string') : [];
  if (typeof entry.command === 'string' && /^cheap-eyes(\.cmd)?$/i.test(path.basename(entry.command.replace(/\\/g, '/')))) return { env, extra: args };
  const at = args.findIndex(isPackageArg);
  return { env, extra: at === -1 ? [] : args.slice(at + 1) };
}

function wantedJsonEntry(existing, node, entry) {
  const keep = isObject(existing) ? existing : {};
  return { ...keep, command: node, args: [entry, ...carryOver(existing).extra] };
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// ---- files ----

function readText(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw e;
  }
}

function isFile(p) {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

function isDir(p) {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

// Writes `text` to `file` through a temporary file; the previous content, when there was
// any, goes to <file>.cheap-eyes.bak first.
function writeWithBackup(file, text) {
  let backup = null;
  if (fs.existsSync(file)) {
    backup = file + BACKUP_SUFFIX;
    fs.copyFileSync(file, backup);
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, text, 'utf8');
  try {
    fs.renameSync(tmp, file);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
  return backup;
}

// A JSON settings file read for editing; the indent and line ends are kept on write.
export function parseJsonConfig(text) {
  const body = (text ?? '').replace(/^\uFEFF/, '');
  if (!body.trim()) return { data: {}, indent: '  ', eol: '\n' };
  let data;
  try {
    data = JSON.parse(body);
  } catch {
    return { error: 'not plain JSON (comments or a syntax error)' };
  }
  if (!isObject(data)) return { error: 'its top level is not a JSON object' };
  if (data.mcpServers !== undefined && !isObject(data.mcpServers)) return { error: '"mcpServers" in it is not an object' };
  const indent = /^([ \t]+)\S/m.exec(body)?.[1] ?? '  ';
  return { data, indent, eol: body.includes('\r\n') ? '\r\n' : '\n' };
}

export function formatJsonConfig({ data, indent, eol }) {
  return JSON.stringify(data, null, indent).replace(/\n/g, eol) + eol;
}

// ---- TOML (Codex): only the [mcp_servers.cheap-eyes] table, line by line ----

function keyPath(s) {
  const parts = [];
  let i = 0;
  while (i < s.length) {
    while (s[i] === ' ' || s[i] === '\t') i++;
    let part;
    if (s[i] === '"') {
      const m = /^"((?:[^"\\]|\\.)*)"/.exec(s.slice(i));
      if (!m) return null;
      try {
        part = JSON.parse(`"${m[1]}"`);
      } catch {
        return null;
      }
      i += m[0].length;
    } else if (s[i] === "'") {
      const end = s.indexOf("'", i + 1);
      if (end === -1) return null;
      part = s.slice(i + 1, end);
      i = end + 1;
    } else {
      const m = /^[A-Za-z0-9_-]+/.exec(s.slice(i));
      if (!m) return null;
      part = m[0];
      i += m[0].length;
    }
    parts.push(part);
    while (s[i] === ' ' || s[i] === '\t') i++;
    if (i < s.length) {
      if (s[i] !== '.') return null;
      i++;
    }
  }
  return parts;
}

function count(line, q) {
  return line.split(q).length - 1;
}

// Table headers outside multi-line strings: [{ line, path, array }].
function tomlHeaders(lines) {
  const out = [];
  let inString = null;
  lines.forEach((line, i) => {
    if (inString) {
      if (count(line, inString) % 2 === 1) inString = null;
      return;
    }
    const m = /^\s*(\[\[?)\s*([^[\]]+?)\s*\]\]?\s*(#.*)?$/.exec(line);
    if (m) {
      out.push({ line: i, path: keyPath(m[2]), array: m[1] === '[[' });
      return;
    }
    for (const q of ['"""', "'''"]) {
      if (count(line, q) % 2 === 1) {
        inString = q;
        break;
      }
    }
  });
  return out;
}

const isOurPath = (p, n) => Array.isArray(p) && p.length >= n && p[0] === 'mcp_servers' && p[1] === NAME;

// One TOML value from `s` at `i`: strings, arrays and inline tables of them. Returns
// { value, end } or null.
function tomlValue(s, i) {
  const ws = () => {
    for (;;) {
      while (i < s.length && /\s/.test(s[i])) i++;
      if (s[i] === '#') {
        while (i < s.length && s[i] !== '\n') i++;
      } else return;
    }
  };
  ws();
  if (s.startsWith('"""', i) || s.startsWith("'''", i)) return null;
  if (s[i] === '"') {
    const m = /^"((?:[^"\\\n]|\\.)*)"/.exec(s.slice(i));
    if (!m) return null;
    try {
      return { value: JSON.parse(`"${m[1]}"`), end: i + m[0].length };
    } catch {
      return null;
    }
  }
  if (s[i] === "'") {
    const end = s.indexOf("'", i + 1);
    if (end === -1 || s.slice(i, end).includes('\n')) return null;
    return { value: s.slice(i + 1, end), end: end + 1 };
  }
  if (s[i] === '[') {
    i++;
    const arr = [];
    for (;;) {
      ws();
      if (s[i] === ']') return { value: arr, end: i + 1 };
      const v = tomlValue(s, i);
      if (!v) return null;
      arr.push(v.value);
      i = v.end;
      ws();
      if (s[i] === ',') i++;
      else if (s[i] !== ']') return null;
    }
  }
  if (s[i] === '{') {
    i++;
    const obj = {};
    for (;;) {
      while (s[i] === ' ' || s[i] === '\t') i++;
      if (s[i] === '}') return { value: obj, end: i + 1 };
      const eq = s.indexOf('=', i);
      if (eq === -1) return null;
      const key = keyPath(s.slice(i, eq).trim());
      if (!key || key.length !== 1) return null;
      const v = tomlValue(s, eq + 1);
      if (!v) return null;
      obj[key[0]] = v.value;
      i = v.end;
      while (s[i] === ' ' || s[i] === '\t') i++;
      if (s[i] === ',') i++;
      else if (s[i] !== '}') return null;
    }
  }
  const m = /^[^\s,\]}#]+/.exec(s.slice(i));
  if (!m) return null;
  return { value: { raw: m[0] }, end: i + m[0].length };
}

// The key = value statements of a table body: [{ key, value, from, to }] with line
// indexes relative to the body (to is exclusive); null when a line cannot be read.
function tomlStatements(bodyLines) {
  const text = bodyLines.join('\n');
  const starts = [0];
  for (let k = 0; k < text.length; k++) if (text[k] === '\n') starts.push(k + 1);
  const lineAt = (pos) => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= pos) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };
  const out = [];
  let i = 0;
  while (i < text.length) {
    const lineEnd = text.indexOf('\n', i) === -1 ? text.length : text.indexOf('\n', i);
    const line = text.slice(i, lineEnd);
    if (!line.trim() || line.trim().startsWith('#')) {
      i = lineEnd + 1;
      continue;
    }
    const eq = line.indexOf('=');
    if (eq === -1) return null;
    const key = keyPath(line.slice(0, eq).trim());
    if (!key) return null;
    const v = tomlValue(text, i + eq + 1);
    if (!v) return null;
    let end = v.end;
    while (end < text.length && (text[end] === ' ' || text[end] === '\t')) end++;
    if (text[end] === '#') while (end < text.length && text[end] !== '\n') end++;
    if (end < text.length && text[end] !== '\n') return null;
    out.push({ key, value: v.value, from: lineAt(i), to: lineAt(end) + 1 });
    i = end + 1;
  }
  return out;
}

function splitLines(text) {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  const finalNewline = lines.length > 1 && lines[lines.length - 1] === '';
  if (finalNewline) lines.pop();
  if (lines.length === 1 && lines[0] === '') lines.pop();
  return { lines, eol, finalNewline };
}

function joinLines({ lines, eol }) {
  return lines.length ? lines.join(eol) + eol : '';
}

/**
 * The cheap-eyes entry of a Codex config.toml. Returns { kind: 'none' } when there is
 * none, { kind: 'other', why } when it is written in a form this module does not edit
 * (dotted keys, an inline table, a sub-table without its table), or
 * { kind: 'table', entry: { command, args, env, url }, range, subs }.
 */
export function tomlEntry(text) {
  const { lines } = splitLines(text);
  const headers = tomlHeaders(lines);
  const ends = headers.map((h, k) => (k + 1 < headers.length ? headers[k + 1].line : lines.length));
  const firstHeader = headers.length ? headers[0].line : lines.length;
  const mentions = (l) => /(^|[.\s"'{,])cheap-eyes(["']?\s*[.=])/.test(l);
  for (let k = 0; k < firstHeader; k++) {
    if (/^\s*["']?mcp_servers["']?\s*[.=]/.test(lines[k]) && lines[k].includes(NAME)) return { kind: 'other', why: 'it is set with dotted keys or an inline table at the top of the file' };
  }
  const main = [];
  const subs = [];
  headers.forEach((h, k) => {
    if (!h.path) return;
    if (h.path.length === 1 && h.path[0] === 'mcp_servers' && !h.array) {
      for (let j = h.line + 1; j < ends[k]; j++) if (mentions(lines[j]) && /^\s*["']?cheap-eyes/.test(lines[j])) main.push({ other: true });
    }
    if (isOurPath(h.path, 2)) (h.path.length === 2 && !h.array ? main : subs).push({ header: h.line, end: ends[k], path: h.path });
  });
  if (main.some((m) => m.other)) return { kind: 'other', why: 'it is set with dotted keys or an inline table under [mcp_servers]' };
  if (main.length > 1) return { kind: 'other', why: 'the table [mcp_servers.cheap-eyes] is there more than once' };
  if (!main.length) return subs.length ? { kind: 'other', why: 'it has sub-tables but no [mcp_servers.cheap-eyes] table' } : { kind: 'none' };
  const [m] = main;
  const statements = tomlStatements(lines.slice(m.header + 1, m.end));
  if (!statements) return { kind: 'other', why: 'a line of its table could not be read' };
  const entry = { env: {} };
  for (const st of statements) {
    if (st.key.length !== 1) {
      if (st.key[0] === 'env' && st.key.length === 2 && typeof st.value === 'string') entry.env[st.key[1]] = st.value;
      continue;
    }
    const k = st.key[0];
    if (k === 'command' || k === 'url') entry[k] = typeof st.value === 'string' ? st.value : undefined;
    else if (k === 'args') entry.args = Array.isArray(st.value) ? st.value.filter((a) => typeof a === 'string') : undefined;
    else if (k === 'env' && isObject(st.value)) for (const [ek, ev] of Object.entries(st.value)) if (typeof ev === 'string') entry.env[ek] = ev;
  }
  for (const s of subs) {
    if (s.path.length === 3 && s.path[2] === 'env') {
      for (const st of tomlStatements(lines.slice(s.header + 1, s.end)) ?? []) if (st.key.length === 1 && typeof st.value === 'string') entry.env[st.key[0]] = st.value;
    }
  }
  return { kind: 'table', entry, range: [m.header, m.end], statements, subs: subs.map((s) => [s.header, s.end]) };
}

export function tomlString(s) {
  return `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/[\u0000-\u001f\u007f]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)}"`;
}

// The text with [mcp_servers.cheap-eyes] set to `command` / `args`; other keys of the
// table and its sub-tables stay as they are.
export function tomlSetEntry(text, command, args) {
  const found = tomlEntry(text);
  if (found.kind === 'other') throw new Error(found.why);
  const doc = splitLines(text);
  const own = [`command = ${tomlString(command)}`, `args = [${args.map(tomlString).join(', ')}]`];
  if (found.kind === 'none') {
    const lines = [...doc.lines];
    if (lines.length && lines[lines.length - 1].trim() !== '') lines.push('');
    lines.push(`[mcp_servers.${NAME}]`, ...own);
    return joinLines({ lines, eol: doc.eol });
  }
  const [start, end] = found.range;
  const body = doc.lines.slice(start + 1, end);
  const drop = new Set();
  for (const st of found.statements) if (st.key.length === 1 && (st.key[0] === 'command' || st.key[0] === 'args')) for (let k = st.from; k < st.to; k++) drop.add(k);
  const rest = body.filter((_, k) => !drop.has(k));
  const lines = [...doc.lines.slice(0, start + 1), ...own, ...rest, ...doc.lines.slice(end)];
  return joinLines({ lines, eol: doc.eol });
}

// The text without [mcp_servers.cheap-eyes] and its sub-tables.
export function tomlRemoveEntry(text) {
  const found = tomlEntry(text);
  if (found.kind !== 'table') return text;
  const doc = splitLines(text);
  const cut = new Set();
  for (const [a, b] of [found.range, ...found.subs]) for (let k = a; k < b; k++) cut.add(k);
  const lines = doc.lines.filter((_, k) => !cut.has(k));
  // The blank line put before the table when it was added at the end.
  const firstCut = Math.min(...cut);
  if (firstCut === lines.length && lines.length && lines[lines.length - 1].trim() === '') lines.pop();
  return joinLines({ lines, eol: doc.eol });
}

// ---- Claude Desktop ----

// The data folders Claude Desktop uses, in the order it looks for them (Windows: the
// folder outside the app package first, then the older places).
export function desktopDataDirs({ platform = process.platform, env = process.env, homedir = os.homedir() } = {}) {
  const api = apiOf(platform);
  if (platform === 'win32') {
    const local = env.LOCALAPPDATA || api.join(homedir, 'AppData', 'Local');
    const roaming = env.APPDATA || api.join(homedir, 'AppData', 'Roaming');
    return [
      api.join(local, 'Claude-Data', 'claude_pzs8sxrjxfjjc'),
      api.join(local, 'Claude-Data', 'anthropicpbc.claude_fnn82j28hfe8t'),
      api.join(local, 'Claude-Data'),
      api.join(roaming, 'Claude'),
      api.join(local, 'Packages', 'Claude_pzs8sxrjxfjjc', 'LocalCache', 'Roaming', 'Claude'),
      api.join(local, 'Packages', 'AnthropicPBC.Claude_fnn82j28hfe8t', 'LocalCache', 'Roaming', 'Claude'),
    ];
  }
  if (platform === 'darwin') return [api.join(homedir, 'Library', 'Application Support', 'Claude')];
  return [api.join(env.XDG_CONFIG_HOME || api.join(homedir, '.config'), 'Claude')];
}

// The id of an installed cheap-eyes extension in a Claude Desktop data folder, or null.
export function desktopExtension(dir) {
  const ids = [];
  try {
    ids.push(...fs.readdirSync(path.join(dir, 'Claude Extensions')));
  } catch {
    // No extensions folder.
  }
  try {
    const list = JSON.parse(fs.readFileSync(path.join(dir, 'extensions-installations.json'), 'utf8'))?.extensions;
    const items = Array.isArray(list) ? list.map((v) => [v?.id, v]) : isObject(list) ? Object.entries(list) : [];
    for (const [id, v] of items) {
      if (typeof id === 'string') ids.push(id);
      if (typeof v?.id === 'string') ids.push(v.id);
      if (v?.manifest?.name === NAME && v?.manifest?.author?.name === 'st412m') ids.push(typeof v.id === 'string' ? v.id : 'st412m.cheap-eyes');
    }
  } catch {
    // No list, or not readable.
  }
  return ids.find((id) => EXTENSION_ID_RE.test(id)) ?? null;
}

// The data folder Claude Desktop runs with: the first one that holds Chromium's
// "Local State" file.
function desktopLiveDir(dirs) {
  return dirs.find((d) => isFile(path.join(d, 'Local State'))) ?? null;
}

// ---- clients ----

function realSys() {
  return {
    platform: process.platform,
    env: process.env,
    homedir: os.homedir(),
    cwd: process.cwd(),
    find: (name) => findCommand(name),
    run: (found, args) => {
      const r = spawnSync(found.command, [...found.prefix, ...args], { encoding: 'utf8', env: process.env, stdio: ['ignore', 'pipe', 'pipe'], timeout: 120e3, windowsHide: true, shell: false });
      return { code: r.status ?? 1, out: `${r.stdout ?? ''}${r.stderr ?? ''}${r.error ? r.error.message : ''}`.trim() };
    },
  };
}

const firstLine = (s) => (s ?? '').split(/\r?\n/).find((l) => l.trim())?.trim() ?? '';
const envNames = (env) => Object.keys(env).join(', ');
const envArgs = (env) => Object.entries(env).flatMap(([k, v]) => ['--env', `${k}=${v}`]);

function claudeConfigFile(sys) {
  return apiOf(sys.platform).join(sys.env.CLAUDE_CONFIG_DIR || sys.homedir, '.claude.json');
}

// The user-scope cheap-eyes entry of Claude Code: { known, entry }; known is false when
// its config file is missing or unreadable.
function claudeEntry(sys) {
  let text;
  try {
    text = readText(claudeConfigFile(sys));
  } catch {
    return { known: false, entry: null };
  }
  if (text === null) return { known: false, entry: null };
  const doc = parseJsonConfig(text);
  if (doc.error) return { known: false, entry: null };
  return { known: true, entry: doc.data.mcpServers?.[NAME] ?? null };
}

// The arguments as they may be shown: the values of --env hidden.
function shownArgs(args) {
  return args.map((a, k) => (args[k - 1] === '--env' ? `${a.split('=')[0]}=...` : a));
}

function codexHome(sys) {
  return sys.env.CODEX_HOME || apiOf(sys.platform).join(sys.homedir, '.codex');
}

function cursorDir(sys) {
  return apiOf(sys.platform).join(sys.homedir, '.cursor');
}

// Register through a client's own CLI: `add` with the old entry removed first.
function cliRegister(sys, { label, found, current, addArgs, removeArgs, command }) {
  if (current.entry && isRemote(current.entry)) return { label, status: 'skipped', why: `its cheap-eyes entry is a remote server; kept. To have both, give the remote one another name, then run the installer again` };
  if (found.kind === 'shim-unknown') return { label, status: 'skipped', why: `${found.file} cannot be run without a shell; run this yourself: ${displayCommand(command, shownArgs(addArgs), sys.platform)}` };
  const notes = [];
  if (current.entry) {
    sys.run(found, removeArgs);
    notes.push(`replaced the earlier cheap-eyes entry (${current.entry.command ?? '?'} ...)`);
  }
  let r = sys.run(found, addArgs);
  if (r.code !== 0 && !current.entry) {
    sys.run(found, removeArgs);
    r = sys.run(found, addArgs);
  }
  if (r.code !== 0) return { label, status: 'failed', why: `${command} ${addArgs.slice(0, 2).join(' ')} exited with ${r.code}: ${firstLine(r.out) || 'no output'}` };
  return { label, status: 'registered', notes };
}

function registerClaudeCode(sys, node, entry) {
  const label = 'Claude Code';
  const found = sys.find('claude');
  if (!found) return { label, status: 'skipped', why: 'not found (no `claude` command on PATH)' };
  const current = claudeEntry(sys);
  const { env, extra } = carryOver(current.entry);
  const args = [entry, ...extra];
  if (current.entry && !isRemote(current.entry) && current.entry.command === node && same(current.entry.args, args)) return { label, status: 'already', record: { via: 'cli' } };
  const addArgs = ['mcp', 'add', '--scope', 'user', ...envArgs(env), '--transport', 'stdio', NAME, '--', node, ...args];
  const r = cliRegister(sys, { label, found, current, addArgs, removeArgs: ['mcp', 'remove', '--scope', 'user', NAME], command: 'claude' });
  if (r.status === 'registered') {
    r.how = 'user scope, through `claude mcp add`';
    if (Object.keys(env).length) r.notes.push(`its environment kept: ${envNames(env)}`);
    r.record = { via: 'cli' };
  }
  return r;
}

function registerCodex(sys, node, entry) {
  const label = 'Codex';
  const file = apiOf(sys.platform).join(codexHome(sys), 'config.toml');
  const found = sys.find('codex');
  let text = null;
  try {
    text = readText(file);
  } catch (e) {
    return { label, status: 'failed', why: `${file}: ${e.code ?? e.message}` };
  }
  const cur = text === null ? { kind: 'none' } : tomlEntry(text);
  if (cur.kind === 'other' && !found) return { label, status: 'skipped', why: `${file}: the cheap-eyes entry is there, but ${cur.why}; edit it by hand` };
  const current = { entry: cur.kind === 'table' ? cur.entry : null };
  const { env, extra } = carryOver(current.entry);
  const args = [entry, ...extra];
  if (current.entry && !isRemote(current.entry) && current.entry.command === node && same(current.entry.args, args)) return { label, status: 'already', record: { via: found ? 'cli' : 'file', file } };
  if (found) {
    const addArgs = ['mcp', 'add', NAME, ...envArgs(env), '--', node, ...args];
    const r = cliRegister(sys, { label, found, current, addArgs, removeArgs: ['mcp', 'remove', NAME], command: 'codex' });
    if (r.status === 'registered') {
      r.how = 'through `codex mcp add`';
      if (Object.keys(env).length) r.notes.push(`its environment kept: ${envNames(env)}`);
      r.record = { via: 'cli', file };
    }
    return r;
  }
  if (text === null) return { label, status: 'skipped', why: `not found (no \`codex\` command on PATH and no ${file})` };
  if (current.entry && isRemote(current.entry)) return { label, status: 'skipped', why: `${file}: its cheap-eyes entry is a remote server; kept` };
  const backup = writeWithBackup(file, tomlSetEntry(text, node, args));
  return { label, status: 'registered', how: `in ${file}`, notes: [`backup: ${backup}`, ...(current.entry ? ['replaced the earlier cheap-eyes table'] : [])], record: { via: 'file', file } };
}

// Add or replace the entry in a JSON file with an "mcpServers" object.
function registerJson(label, file, node, entry, { create }) {
  let text;
  try {
    text = readText(file);
  } catch (e) {
    return { label, status: 'failed', why: `${file}: ${e.code ?? e.message}` };
  }
  if (text === null && !create) return { label, status: 'skipped', why: `not found (${file})` };
  const doc = parseJsonConfig(text ?? '');
  if (doc.error) return { label, status: 'skipped', why: `${file}: ${doc.error}; add the entry by hand (see the manual install in the README)` };
  const servers = doc.data.mcpServers ?? {};
  const old = servers[NAME];
  if (old && isRemote(old)) return { label, status: 'skipped', why: `${file}: its cheap-eyes entry is a remote server; kept` };
  const want = wantedJsonEntry(old, node, entry);
  if (old && same(old, want)) return { label, status: 'already', record: { file } };
  const createdKey = doc.data.mcpServers === undefined;
  doc.data.mcpServers = { ...servers, [NAME]: want };
  const backup = writeWithBackup(file, formatJsonConfig(doc));
  const notes = [];
  if (backup) notes.push(`backup: ${backup}`);
  if (old) notes.push(`replaced the earlier cheap-eyes entry (${old.command ?? '?'} ...)`);
  return { label, status: 'registered', how: `in ${file}`, notes, record: { file, createdFile: text === null, createdKey } };
}

function registerDesktop(sys, node, entry) {
  const label = 'Claude Desktop';
  const dirs = desktopDataDirs(sys);
  for (const d of dirs) {
    const id = desktopExtension(d);
    if (id) return { label, status: 'skipped', why: `the cheap-eyes extension is installed there (${id}); it runs its own copy, so no config entry is added` };
  }
  const live = desktopLiveDir(dirs);
  if (!live) return { label, status: 'skipped', why: `not found (no data folder of Claude Desktop). With Claude Desktop, the extension is the simpler way: ${RELEASES} (cheap-eyes-<version>.mcpb)` };
  const r = registerJson(label, path.join(live, 'claude_desktop_config.json'), node, entry, { create: true });
  if (r.status === 'registered') r.notes.push('Claude Desktop has no project folder: name the folders it may read (see below)');
  return r;
}

function registerCursor(sys, node, entry) {
  const label = 'Cursor';
  const dir = cursorDir(sys);
  if (!isDir(dir)) return { label, status: 'skipped', why: `not found (${dir} does not exist)` };
  return registerJson(label, path.join(dir, 'mcp.json'), node, entry, { create: true });
}

const CLIENTS = [
  ['claude-code', registerClaudeCode],
  ['codex', registerCodex],
  ['claude-desktop', registerDesktop],
  ['cursor', registerCursor],
];

function readRecord(dir) {
  try {
    const r = JSON.parse(fs.readFileSync(path.join(dir, RECORD_FILE), 'utf8'));
    return isObject(r) && isObject(r.clients) ? r : { clients: {} };
  } catch {
    return { clients: {} };
  }
}

// A path as a command to type: plain when no shell reads anything into it; else quoted
// for sh, or for PowerShell, which needs & to run a quoted path.
export function shownPath(p, platform = process.platform) {
  if (platform !== 'win32') return displayArg(p, platform);
  return /^[A-Za-z0-9_.:\\/-]+$/.test(p) ? p : `& "${p}"`;
}

export function writeLauncher(dir, node, entry, platform = process.platform) {
  const file = launcherPath(dir, platform);
  if (platform === 'win32') fs.writeFileSync(file, `@"${node}" "${entry}" %*\r\n`);
  else {
    const q = (s) => `'${s.replace(/'/g, `'\\''`)}'`;
    fs.writeFileSync(file, `#!/bin/sh\nexec ${q(node)} ${q(entry)} "$@"\n`, { mode: 0o755 });
  }
  return file;
}

/** Registers the server in every client found. Returns { code, lines, results }. */
export function register({ dir, node, nodeSource = 'system', nodeVersion = process.version, sys = realSys() }) {
  const api = apiOf(sys.platform);
  const entry = serverEntry(dir, sys.platform);
  if (!isFile(entry)) return { code: 1, lines: [`cheap-eyes: ${entry} is missing; the package did not install`], results: [] };
  if (!api.isAbsolute(node)) return { code: 1, lines: [`cheap-eyes: the Node path must be absolute: ${node}`], results: [] };
  const record = readRecord(dir);
  const results = [];
  for (const [id, fn] of CLIENTS) {
    let r;
    try {
      r = fn(sys, node, entry);
    } catch (e) {
      r = { label: id, status: 'failed', why: e.code ?? e.message };
    }
    if (r.record) record.clients[id] = { ...(record.clients[id] ?? {}), ...r.record };
    results.push(r);
  }
  record.node = node;
  record.entry = entry;
  fs.writeFileSync(path.join(dir, RECORD_FILE), JSON.stringify(record, null, 2) + '\n');
  const launcher = writeLauncher(dir, node, entry, sys.platform);
  let version = '?';
  try {
    version = JSON.parse(fs.readFileSync(api.join(dir, 'node_modules', NAME, 'package.json'), 'utf8')).version;
  } catch {
    // Reported as unknown.
  }
  const lines = [
    '',
    `cheap-eyes ${version} is installed in ${dir}`,
    `Node: ${node} (${nodeVersion}, ${nodeSource === 'downloaded' ? 'downloaded from nodejs.org into the install folder' : 'found on this computer'})`,
    `Server command: "${node}" "${entry}"`,
    'Clients:',
  ];
  for (const r of results) {
    const head = { registered: 'registered', already: 'already registered, nothing changed', skipped: 'skipped', failed: 'FAILED' }[r.status];
    lines.push(`  ${r.label}: ${head}${r.how ? ` ${r.how}` : ''}${r.why ? `: ${r.why}` : ''}`);
    for (const n of r.notes ?? []) lines.push(`    ${n}`);
  }
  const any = results.some((r) => r.status === 'registered' || r.status === 'already');
  if (!any) {
    lines.push('', 'No client was registered. Add this to the MCP settings of your client:');
    lines.push(JSON.stringify({ mcpServers: { [NAME]: { command: node, args: [entry] } } }, null, 2));
  }
  lines.push(
    '',
    'Next: restart the client (Claude Desktop: quit it from the tray or menu bar and start it again), then ask it to use cheap-eyes. With no OpenRouter key yet, the first call shows a sign-in link.',
    `Other cheap-eyes commands (login, set, check-config) run as: ${shownPath(launcher, sys.platform)} <command>`,
    `For example the folders a client without a project folder (Claude Desktop) may read: ${shownPath(launcher, sys.platform)} set read_roots <folder>`,
  );
  if (sys.platform === 'win32' && shownPath(launcher, sys.platform).startsWith('&')) lines.push('(That is the PowerShell form; in cmd leave out the "& ".)');
  return { code: results.some((r) => r.status === 'failed') ? 1 : 0, lines, results };
}

// ---- uninstall ----

function unregisterJson(label, file, dir, rec, platform) {
  let text;
  try {
    text = readText(file);
  } catch (e) {
    return { label, status: 'failed', why: `${file}: ${e.code ?? e.message}` };
  }
  if (text === null) return null;
  const doc = parseJsonConfig(text);
  if (doc.error) return { label, status: 'skipped', why: `${file}: ${doc.error}` };
  const old = doc.data.mcpServers?.[NAME];
  if (!old) return null;
  if (!isOurs(old, dir, platform)) return { label, status: 'kept', why: `${file}: its cheap-eyes entry is not this install's (${old.command ?? old.url ?? '?'})` };
  delete doc.data.mcpServers[NAME];
  if (rec?.createdKey && !Object.keys(doc.data.mcpServers).length) delete doc.data.mcpServers;
  if (rec?.createdFile && !Object.keys(doc.data).length) {
    fs.rmSync(file, { force: true });
    return { label, status: 'removed', how: `${file} (the installer had created it)` };
  }
  const backup = writeWithBackup(file, formatJsonConfig(doc));
  return { label, status: 'removed', how: `from ${file}`, notes: [`backup: ${backup}`] };
}

function unregisterCli(sys, { label, command, found, current, wasCli, removeArgs, dir }) {
  if (current.known && !current.entry) return null;
  if (current.known && !isOurs(current.entry, dir, sys.platform)) return { label, status: 'kept', why: `its cheap-eyes entry is not this install's (${current.entry.command ?? current.entry.url ?? '?'})` };
  if (!current.known && !wasCli) return null;
  if (!found) return { label, status: 'failed', why: `\`${command}\` is not on PATH; remove the entry with: ${command} ${removeArgs.join(' ')}` };
  if (found.kind === 'shim-unknown') return { label, status: 'failed', why: `${found.file} cannot be run without a shell; run: ${command} ${removeArgs.join(' ')}` };
  const r = sys.run(found, removeArgs);
  if (r.code !== 0) return { label, status: 'failed', why: `${command} ${removeArgs.slice(0, 2).join(' ')} exited with ${r.code}: ${firstLine(r.out) || 'no output'}` };
  return { label, status: 'removed', how: `through \`${command} ${removeArgs.slice(0, 2).join(' ')}\`` };
}

function unregisterCodex(sys, dir, rec) {
  const label = 'Codex';
  const file = apiOf(sys.platform).join(codexHome(sys), 'config.toml');
  const found = sys.find('codex');
  let text = null;
  try {
    text = readText(file);
  } catch (e) {
    return { label, status: 'failed', why: `${file}: ${e.code ?? e.message}` };
  }
  const cur = text === null ? null : tomlEntry(text);
  if (found) {
    const current = cur === null ? { known: false, entry: null } : cur.kind === 'other' ? { known: false, entry: null } : { known: true, entry: cur.kind === 'table' ? cur.entry : null };
    return unregisterCli(sys, { label, command: 'codex', found, current, wasCli: rec?.via === 'cli', removeArgs: ['mcp', 'remove', NAME], dir });
  }
  if (cur === null || cur.kind === 'none') return rec?.via === 'cli' ? { label, status: 'failed', why: '`codex` is not on PATH; remove the entry with: codex mcp remove cheap-eyes' } : null;
  if (cur.kind === 'other') return { label, status: 'skipped', why: `${file}: ${cur.why}; edit it by hand` };
  if (!isOurs(cur.entry, dir, sys.platform)) return { label, status: 'kept', why: `${file}: its cheap-eyes entry is not this install's (${cur.entry.command ?? cur.entry.url ?? '?'})` };
  const backup = writeWithBackup(file, tomlRemoveEntry(text));
  return { label, status: 'removed', how: `from ${file}`, notes: [`backup: ${backup}`] };
}

// The state folder of the server and what deleting it means.
export function purgeState(sys, dir) {
  const api = apiOf(sys.platform);
  let raw = {};
  let settings = null;
  try {
    const { hit } = findSettingsFile({ env: sys.env, cwd: sys.cwd, platform: sys.platform, homedir: sys.homedir });
    if (hit) {
      settings = hit.path;
      raw = readSettingsFile(hit.path);
    }
  } catch {
    raw = {};
  }
  const state = resolveStateDir({ state_dir: typeof raw.state_dir === 'string' ? raw.state_dir : undefined }, { env: sys.env, platform: sys.platform, homedir: sys.homedir, cwd: sys.cwd }).path;
  const lines = [];
  const home = api.resolve(sys.homedir);
  const rel = api.relative(state, home);
  const holdsHome = rel === '' || (!rel.startsWith('..') && !api.isAbsolute(rel));
  const risky = api.parse(state).root === api.resolve(state) || holdsHome || inside(dir, state, sys.platform) || api.relative(state, dir) === '';
  if (!isDir(state)) lines.push(`State folder: ${state} does not exist; nothing to delete.`);
  else if (risky) lines.push(`State folder NOT deleted: ${state} is the home folder, a root, or holds it or the install folder; delete what you want there by hand.`);
  else {
    const hadKey = isFile(api.join(state, KEY_FILE));
    if (api.basename(state).toLowerCase() === NAME) fs.rmSync(state, { recursive: true, force: true });
    else {
      for (const e of fs.readdirSync(state)) if (STATE_ENTRIES.includes(e) || STATE_ENTRIES.some((s) => e.startsWith(`.${s}.tmp-`))) fs.rmSync(api.join(state, e), { recursive: true, force: true });
      try {
        fs.rmdirSync(state);
      } catch {
        lines.push(`  (${state} has other files, so the folder itself stays)`);
      }
    }
    lines.unshift(`State folder deleted: ${state} (results, usage log, picked models${hadKey ? ', the stored OpenRouter key' : ''}).`);
    if (hadKey) lines.push(`The OpenRouter key the sign-in created still exists in your OpenRouter account: revoke it at ${KEYS_PAGE} (label "cheap-eyes").`);
  }
  if (settings) lines.push(`Settings file kept: ${settings}`);
  return lines;
}

function stateFolderLine(sys) {
  try {
    const { hit } = findSettingsFile({ env: sys.env, cwd: sys.cwd, platform: sys.platform, homedir: sys.homedir });
    const raw = hit ? readSettingsFile(hit.path) : {};
    const state = resolveStateDir({ state_dir: typeof raw.state_dir === 'string' ? raw.state_dir : undefined }, { env: sys.env, platform: sys.platform, homedir: sys.homedir, cwd: sys.cwd }).path;
    return `State folder kept: ${state} (results, usage log, the stored OpenRouter key if any); uninstall with purge deletes it.`;
  } catch {
    return 'State folder kept.';
  }
}

/** Removes this install's entries from every client. Returns { code, lines, results }. */
export function unregister({ dir, purge = false, sys = realSys() }) {
  const record = readRecord(dir);
  const rec = record.clients;
  const results = [];
  const run = (fn) => {
    try {
      const r = fn();
      if (r) results.push(r);
    } catch (e) {
      results.push({ label: '?', status: 'failed', why: e.code ?? e.message });
    }
  };
  run(() => unregisterCli(sys, { label: 'Claude Code', command: 'claude', found: sys.find('claude'), current: claudeEntry(sys), wasCli: rec['claude-code']?.via === 'cli', removeArgs: ['mcp', 'remove', '--scope', 'user', NAME], dir }));
  run(() => unregisterCodex(sys, dir, rec.codex));
  for (const d of desktopDataDirs(sys)) run(() => unregisterJson('Claude Desktop', path.join(d, 'claude_desktop_config.json'), dir, rec['claude-desktop']?.file && path.resolve(rec['claude-desktop'].file) === path.resolve(d, 'claude_desktop_config.json') ? rec['claude-desktop'] : null, sys.platform));
  run(() => unregisterJson('Cursor', path.join(cursorDir(sys), 'mcp.json'), dir, rec.cursor, sys.platform));
  const lines = ['', 'Clients:'];
  if (!results.length) lines.push('  no entry of this install was found');
  for (const r of results) {
    const head = { removed: 'removed', kept: 'kept', skipped: 'skipped', failed: 'NOT removed' }[r.status];
    lines.push(`  ${r.label}: ${head}${r.how ? ` ${r.how}` : ''}${r.why ? `: ${r.why}` : ''}`);
    for (const n of r.notes ?? []) lines.push(`    ${n}`);
  }
  lines.push('');
  lines.push(...(purge ? purgeState(sys, dir) : [stateFolderLine(sys)]));
  return { code: results.some((r) => r.status === 'failed') ? 1 : 0, lines, results };
}

// ---- command line ----

function parseArgs(argv) {
  const [cmd, ...rest] = argv;
  const opts = { cmd };
  for (let k = 0; k < rest.length; k++) {
    const a = rest[k];
    if (a === '--purge') opts.purge = true;
    else if (a === '--dir' || a === '--node' || a === '--node-source') {
      if (rest[k + 1] === undefined) throw new Error(`${a} needs a value`);
      opts[a.slice(2).replace('-s', 'S')] = rest[++k];
    } else throw new Error(`unknown argument ${a}`);
  }
  return opts;
}

export function main(argv, sys = realSys()) {
  let opts;
  try {
    opts = parseArgs(argv);
    if (!['register', 'unregister'].includes(opts.cmd)) throw new Error('register or unregister');
    if (!opts.dir) throw new Error('--dir is required');
    if (opts.cmd === 'register' && !opts.node) throw new Error('--node is required');
  } catch (e) {
    console.error(`clients.js: ${e.message}\nusage: clients.js register --dir <dir> --node <node> [--node-source downloaded|system]\n       clients.js unregister --dir <dir> [--purge]`);
    return 2;
  }
  const dir = apiOf(sys.platform).resolve(opts.dir);
  const r = opts.cmd === 'register' ? register({ dir, node: opts.node, nodeSource: opts.nodeSource, sys }) : unregister({ dir, purge: !!opts.purge, sys });
  for (const l of r.lines) console.log(l);
  return r.code;
}

function isMain() {
  try {
    return path.resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();
  } catch {
    return false;
  }
}

if (isMain()) process.exitCode = main(process.argv.slice(2));
