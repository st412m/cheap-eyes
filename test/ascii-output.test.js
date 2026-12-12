// What the CLI, the install scripts and the server print to a console or stderr is ASCII:
// Windows PowerShell 5.1 reads a child's output in the OEM code page, so a UTF-8 "—"
// arrives as "тАФ". The check: every string and template literal in src/ and in
// tools/ci-install.mjs (comments and regular expressions aside), with \u and \x escapes
// counted as the characters they make; the install scripts are ASCII throughout. Text
// that never reaches a console (the model's prompt and input, MCP tool results, the
// browser page of the sign-in, parse patterns) may keep its characters: ALLOWED names
// them per file, each with the reason.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

const ROOT = path.join(import.meta.dirname, '..');

// file -> [characters allowed in its literals, why]. A file listed with null may keep any.
const ALLOWED = {
  'src/prompts.js': [null, 'the prompt sent to the model'],
  'src/bench.js': ['абвгдеёжзийклмнопрстуфхцчшщъыьэюя', 'Russian month names, matched in answers'],
  'src/schema.js': ['«»“”’−—–…', 'quotes, minus and dashes matched in values; the clip mark of the schema result (MCP)'],
  'src/checks.js': ['–—…', 'a dash in refs (parsed); the check summary and clips of the eyes_run header (MCP)'],
  'src/run.js': ['…→±–', 'the eyes_run header and the model input (MCP)'],
  'src/result-tool.js': ['…–', 'eyes_result pages (MCP)'],
  'src/input/render.js': ['…–', 'skip marks in the model input'],
  'src/input/scan.js': ['…–', 'the collapse mark in the model input'],
  'src/input/url.js': ['…', 'the cut mark of a long URL name in results (MCP)'],
  'src/pkce.js': ['—', 'the sign-in page in the browser, served as UTF-8'],
};

function walk(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(p));
    else if (/\.m?js$/.test(e.name)) out.push(p);
  }
  return out;
}

const KEYWORDS_BEFORE_EXPR = new Set(['return', 'typeof', 'case', 'do', 'else', 'in', 'of', 'new', 'delete', 'void', 'throw', 'instanceof', 'yield', 'await']);

/**
 * The string literals and template chunks of a JS source: [{ line, raw }]. A small lexer:
 * comments are skipped, regular expressions told apart from division by what precedes
 * them, `${...}` inside templates scanned as code.
 */
export function literals(src) {
  const found = [];
  let i = 0;
  let line = 1;
  let prev = ''; // the last significant token: a punctuator character or a word
  const adv = (n = 1) => {
    for (let k = 0; k < n; k++) if (src[i++] === '\n') line++;
  };
  function readQuoted(q) {
    const start = line;
    let raw = '';
    adv();
    while (i < src.length && src[i] !== q) {
      if (src[i] === '\\') {
        raw += src[i] + src[i + 1];
        adv(2);
      } else {
        raw += src[i];
        adv();
      }
    }
    adv();
    found.push({ line: start, raw });
    prev = 'x';
  }
  function readTemplate() {
    adv();
    let start = line;
    let raw = '';
    while (i < src.length && src[i] !== '`') {
      if (src[i] === '\\') {
        raw += src[i] + src[i + 1];
        adv(2);
      } else if (src[i] === '$' && src[i + 1] === '{') {
        found.push({ line: start, raw });
        raw = '';
        adv(2);
        code(true);
        start = line;
      } else {
        raw += src[i];
        adv();
      }
    }
    adv();
    found.push({ line: start, raw });
    prev = 'x';
  }
  function readRegex() {
    adv();
    let cls = false;
    while (i < src.length) {
      const c = src[i];
      if (c === '\\') adv(2);
      else if (c === '[') {
        cls = true;
        adv();
      } else if (c === ']') {
        cls = false;
        adv();
      } else if (c === '/' && !cls) {
        adv();
        break;
      } else adv();
    }
    while (/[a-z]/i.test(src[i] ?? '')) adv();
    prev = 'x';
  }
  // Code until the end, or (inBrace) until the `}` that closes a `${`.
  function code(inBrace) {
    let depth = 0;
    while (i < src.length) {
      const c = src[i];
      const n = src[i + 1];
      if (c === '/' && n === '/') {
        while (i < src.length && src[i] !== '\n') adv();
      } else if (c === '/' && n === '*') {
        adv(2);
        while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) adv();
        adv(2);
      } else if (c === "'" || c === '"') readQuoted(c);
      else if (c === '`') readTemplate();
      else if (c === '/') {
        const exprStart = prev === '' || /^[(,=:[!&|?{};+\-*%<>~^]$/.test(prev) || KEYWORDS_BEFORE_EXPR.has(prev);
        if (exprStart) readRegex();
        else {
          prev = '/';
          adv();
        }
      } else if (/\s/.test(c)) adv();
      else if (/[A-Za-z_$0-9]/.test(c)) {
        let w = '';
        while (i < src.length && /[A-Za-z_$0-9]/.test(src[i])) {
          w += src[i];
          adv();
        }
        prev = w;
      } else {
        if (inBrace && c === '{') depth++;
        if (inBrace && c === '}') {
          if (depth === 0) {
            adv();
            prev = 'x';
            return;
          }
          depth--;
        }
        prev = c === ')' || c === ']' ? 'x' : c;
        adv();
      }
    }
  }
  code(false);
  return found;
}

// The characters a literal makes that are not ASCII: literal ones and escaped ones.
function nonAscii(raw) {
  const out = [];
  for (const ch of raw) if (ch.codePointAt(0) > 0x7f) out.push(ch);
  for (const m of raw.matchAll(/\\u\{([0-9a-fA-F]+)\}|\\u([0-9a-fA-F]{4})|\\x([0-9a-fA-F]{2})/g)) {
    // An escape inside a string that builds a RegExp (`\\u...`) is two characters: a
    // backslash and "u", not the character.
    const before = raw.slice(0, m.index).match(/\\*$/)[0].length;
    if (before % 2) continue;
    const cp = parseInt(m[1] ?? m[2] ?? m[3], 16);
    if (cp > 0x7f && cp !== 0xfeff) out.push(String.fromCodePoint(cp));
  }
  return out;
}

test('the lexer: strings, templates with code inside, regexes, comments', () => {
  const lits = literals("// — comment\nconst a = 'x—' + `t${ {b: '\\u2014'}.b }u` / 2; const r = /[—]/g; /* — */ const c = \"ok\";");
  assert.deepEqual(lits.map((l) => l.raw), ['x—', 't', '\\u2014', 'u', 'ok']);
  assert.deepEqual(nonAscii('a\\u2014b—\\\\u2014'), ['—', '—']);
});

test('console output is ASCII: string literals in src/ and tools/ci-install.mjs, the install scripts throughout', () => {
  const bad = [];
  const files = [...walk(path.join(ROOT, 'src')), path.join(ROOT, 'tools', 'ci-install.mjs')];
  for (const f of files) {
    const rel = path.relative(ROOT, f).split(path.sep).join('/');
    const [allowed] = ALLOWED[rel] ?? [''];
    if (allowed === null) continue;
    for (const { line, raw } of literals(fs.readFileSync(f, 'utf8'))) {
      const chars = nonAscii(raw).filter((ch) => !allowed.includes(ch));
      if (chars.length) bad.push(`${rel}:${line}: ${[...new Set(chars)].join(' ')} in ${JSON.stringify(raw.slice(0, 80))}`);
    }
  }
  for (const name of fs.readdirSync(path.join(ROOT, 'install'))) {
    const text = fs.readFileSync(path.join(ROOT, 'install', name), 'utf8');
    text.split('\n').forEach((l, k) => {
      if (/[^\x00-\x7f]/.test(l)) bad.push(`install/${name}:${k + 1}: not ASCII`);
    });
  }
  assert.deepEqual(bad, [], `non-ASCII in console text (use "-", "->", "..."):\n${bad.join('\n')}`);
});

test('the allowlist names only files that exist and still need it', () => {
  for (const [rel, [allowed, why]] of Object.entries(ALLOWED)) {
    assert.ok(fs.existsSync(path.join(ROOT, rel)), rel);
    assert.ok(why);
    if (allowed === null) continue;
    const used = literals(fs.readFileSync(path.join(ROOT, rel), 'utf8')).some(({ raw }) => nonAscii(raw).some((ch) => allowed.includes(ch)));
    assert.ok(used, `${rel} no longer needs its entry`);
  }
});
