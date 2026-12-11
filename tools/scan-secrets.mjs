#!/usr/bin/env node
// Repository hygiene: fail on anything the masker would mask and on private LAN
// addresses (10/8, 172.16/12, 192.168/16). Scans the files git knows about (tracked
// plus untracked, not ignored), or every file of the tree but node_modules and .git
// where git cannot list them; with --no-git, every file of the tree but node_modules,
// .git and what the root .gitignore excludes, without calling git. test/fixtures/ is
// skipped. Reports file:line and the
// rule, never the matched text, so the CI log does not repeat a leaked secret.
//
// The masker is built to over-mask, so code and tests that talk about tokens trip it:
// - in code files the key-value and Authorization rules are not counted (there they
//   match identifiers like `token = opts.token`); every token-shape rule still is;
// - a line carrying the marker scan-secrets:allow is skipped by the masker check;
// - the marker scan-secrets:allow-file in the first 3 lines skips the masker check for
//   the whole file (tests full of fake keys) — only under test/, ignored elsewhere;
// - package-lock.json gets the LAN check only: sha512 integrity strings look like
//   mixed-case tokens.
// The LAN check has no opt-out.
//
//   node tools/scan-secrets.mjs [--no-git] [file ...]
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Masker } from '../src/mask.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const SKIP = [/^test\/fixtures\//];
const LAN_ONLY = new Set(['package-lock.json']);
const ALLOW = 'scan-secrets:allow';
const ALLOW_FILE = 'scan-secrets:allow-file';
const CODE = /\.(?:[cm]?js|sh)$/;
const CONTEXT_RULES = new Set(['kv_secret', 'auth_header']);
const PROBE = 8192;

const OCTET = String.raw`(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)`;
const PRIVATE_V4 = new RegExp(
  String.raw`(?<![\d.])(?:10\.${OCTET}\.${OCTET}\.${OCTET}|172\.(?:1[6-9]|2\d|3[01])\.${OCTET}\.${OCTET}|192\.168\.${OCTET}\.${OCTET})(?!\d|\.\d)`,
);

// git's own error text is kept out of the output: the reason is reported in one line.
function gitFiles(root) {
  const out = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  return out.split('\0').filter(Boolean);
}

const WALK_SKIP = new Set(['node_modules', '.git']);

// Every file under root, repo-relative POSIX paths, without node_modules and .git.
// `ignored(rel, isDir)`: true for a path to leave out with everything under it.
function walkFiles(root, dir = '', ignored = () => false) {
  const out = [];
  for (const e of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
    const rel = dir ? `${dir}/${e.name}` : e.name;
    if (e.isDirectory()) {
      if (!WALK_SKIP.has(e.name) && !ignored(rel, true)) out.push(...walkFiles(root, rel, ignored));
    } else if (e.isFile() && !ignored(rel, false)) out.push(rel);
  }
  return out.sort();
}

/**
 * --no-git: the tree without node_modules, .git and the paths the root .gitignore
 * excludes (gitignore syntax, through the 'ignore' package). Nested .gitignore files and
 * git's global excludes are not read. No git process is started.
 */
export async function walkWithoutGit(root) {
  const { default: ignore } = await import('ignore');
  const ig = ignore();
  const file = path.join(root, '.gitignore');
  if (fs.existsSync(file)) ig.add(fs.readFileSync(file, 'utf8'));
  return walkFiles(root, '', (rel, isDir) => ig.ignores(isDir ? `${rel}/` : rel));
}

/**
 * The files to scan: those git knows about, or, where git cannot list them (git is
 * missing, or the tree is not a repository, such as a downloaded ZIP), every file of
 * the tree but node_modules and .git. `note`: why git was not used, or null.
 */
export function listFiles(root, { git = gitFiles } = {}) {
  try {
    return { files: git(root), note: null };
  } catch (e) {
    const why = e.code === 'ENOENT' ? 'git not found' : `git ls-files failed: ${String(e.stderr ?? e.message).trim().split('\n')[0]}`;
    return { files: walkFiles(root), note: `git is not available here (${why}); scanning every file of the tree but node_modules and .git` };
  }
}

function readText(file) {
  const buf = fs.readFileSync(file);
  if (buf.subarray(0, PROBE).includes(0)) return null; // binary
  const text = buf.toString('utf8');
  return (text.charCodeAt(0) === 0xfeff ? text.slice(1) : text).replace(/\r/g, '');
}

// scanText options for a repo-relative POSIX path.
export function fileOptions(rel) {
  return { lanOnly: LAN_ONLY.has(rel), code: CODE.test(rel), allowFile: rel.startsWith('test/') };
}

// [{ line, rules[] }] for one text; lanOnly skips the masker check, code drops the
// context rules, allowFile honours the allow-file marker.
export function scanText(text, { lanOnly = false, code = false, allowFile = false } = {}) {
  const lines = text.split('\n');
  const skipMask = lanOnly || (allowFile && lines.slice(0, 3).some((l) => l.includes(ALLOW_FILE)));
  const masked = skipMask ? new Map() : new Masker().maskEach(lines);
  const found = [];
  for (const [i, line] of lines.entries()) {
    const rules = [];
    const e = masked.get(i);
    if (e && e.text !== line && !line.includes(ALLOW)) {
      const hits = e.block ? [e.block.startsWith('pem:') ? 'pem' : 'kv_secret'] : Object.keys(e.hits);
      rules.push(...hits.filter((r) => !(code && CONTEXT_RULES.has(r))));
    }
    if (PRIVATE_V4.test(line)) rules.push('private_ipv4');
    if (rules.length) found.push({ line: i + 1, rules: [...new Set(rules)] });
  }
  return found;
}

const toPosix = (p) => p.split(path.sep).join('/');

function realNative(p) {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return p;
  }
}

// A file named on the command line → { abs, rel, name }. Root and file are both
// resolved with the native realpath, so 8.3 short names (C:\Users\RUNNER~1) and long
// names compare equal. `rel` is the repo-relative POSIX path, or null for a file
// outside the repo (another drive included: path.relative then returns an absolute
// path); such a file is reported by the path as given and never counts as under test/.
function argTarget(arg, rootReal) {
  const abs = realNative(path.resolve(arg));
  const r = path.relative(rootReal, abs);
  const inside = r !== '' && !r.startsWith('..') && !path.isAbsolute(r);
  return { abs, rel: inside ? toPosix(r) : null, name: inside ? toPosix(r) : arg };
}

async function main(argv) {
  const noGit = argv.includes('--no-git');
  const args = argv.filter((a) => a !== '--no-git');
  const rootReal = realNative(ROOT);
  let targets;
  if (args.length) targets = args.map((a) => argTarget(a, rootReal));
  else {
    const { files, note } = noGit
      ? { files: await walkWithoutGit(ROOT), note: '--no-git: scanning every file of the tree but node_modules, .git and what .gitignore excludes' }
      : listFiles(ROOT);
    if (note) console.log(`scan-secrets: ${note}`);
    targets = files.map((r) => ({ abs: path.join(ROOT, r), rel: toPosix(r), name: toPosix(r) }));
  }
  let findings = 0;
  let scanned = 0;
  const flagged = new Set();
  for (const { abs, rel, name } of targets) {
    if (rel !== null && SKIP.some((re) => re.test(rel))) continue;
    let text;
    try {
      if (!fs.statSync(abs).isFile()) continue;
      text = readText(abs);
    } catch (e) {
      // A tracked file deleted in the working tree: nothing is left to scan.
      if (e.code === 'ENOENT' && rel !== null) continue;
      // An unreadable file is a finding of that file, reported like any other.
      scanned++;
      console.log(`${name}: cannot read (${e.code ?? e.message})`);
      findings++;
      flagged.add(name);
      continue;
    }
    if (text === null) continue;
    scanned++;
    const opts = rel === null ? { lanOnly: false, code: CODE.test(abs), allowFile: false } : fileOptions(rel);
    for (const f of scanText(text, opts)) {
      console.log(`${name}:${f.line}: ${f.rules.join(', ')}`);
      findings++;
      flagged.add(name);
    }
  }
  console.log(
    findings
      ? `scan-secrets: ${findings} finding(s) in ${flagged.size} of ${scanned} file(s)`
      : `scan-secrets: ${scanned} file(s) clean`,
  );
  return findings ? 1 : 0;
}

function isMain() {
  try {
    return import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href;
  } catch {
    return false;
  }
}

// Run only as a script, not when imported by tests.
if (isMain()) process.exitCode = await main(process.argv.slice(2));
