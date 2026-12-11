// Fake keys and tokens only. scan-secrets:allow-file
// The streamed plain text path against 0.3 (doclines readSource, then maskEach,
// timeWindow, grepMatches and withContext over the whole file): the same lines,
// numbers, charset, masked text and mask counts; routing by doclines detect().
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { openSource, readSource } from '../src/input/extract.js';
import { GrepStream, grepMatches, withContext } from '../src/input/grep.js';
import { arraySource, scanSource } from '../src/input/scan.js';
import { LineReader } from '../src/input/stream.js';
import { timeWindow } from '../src/input/timefilter.js';
import { Masker, multilineSecrets, MultilineTracker } from '../src/mask.js';
import { tmpDir } from './helpers.js';

const WHOLE = { max_file_bytes: 64 * 1024 * 1024, max_doc_bytes: 5e7, max_scan_bytes: 1024 * 1024 * 1024, extract_timeout_s: 60 };

const dir = tmpDir();
let seq = 0;
function file(data, name = `f${++seq}.txt`) {
  const f = path.join(dir, name);
  fs.writeFileSync(f, data);
  return f;
}

// windows-1251 bytes for ASCII and Russian letters.
function cp1251(s) {
  return Buffer.from(
    [...s].map((ch) => {
      const c = ch.codePointAt(0);
      if (c < 0x80) return c;
      if (c >= 0x410 && c <= 0x44f) return c - 0x410 + 0xc0;
      if (c === 0x401) return 0xa8;
      if (c === 0x451) return 0xb8;
      if (c === 0x2014) return 0x97;
      throw new Error(`not in the test table: ${ch}`);
    }),
  );
}

const bom = (b) => Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(b)]);
const PEM = '-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAA\nAAAA\n-----END OPENSSH PRIVATE KEY-----';

// Every plain text case of read.test.js, the masking and filter inputs of
// mask.test.js and filters.test.js, and the edge cases of line splitting and decoding.
const CASES = {
  'utf-8 with BOM': '﻿привет\n',
  plain: 'plain',
  'crlf and lone cr': 'a\r\nb\rc\n',
  'empty line inside': 'a\n\nb',
  empty: '',
  'only a newline': '\n',
  'only a cr': '\r',
  'crlf only': '\r\n',
  'cr-only file': 'one\rtwo\rthree\r',
  'crlf file': 'one\r\ntwo\r\nthree\r\n',
  'no trailing newline': 'one\ntwo\nthree',
  'two trailing newlines': 'one\n\n',
  'newline then cr': 'a\n\r',
  'newline then cr then text': 'a\n\rb',
  'bom only': bom(''),
  'bom then newline': bom('\n'),
  'two boms': bom(bom('x\n')),
  'bom crlf': bom('a\r\nб\r\n'),
  'truncated bom': Buffer.from([0xef, 0xbb]),
  'cp1251 (single byte)': cp1251('Привет, мир\r\nстрока 2 — ёЁ\r\nend'),
  'invalid utf-8': Buffer.from([0x61, 0xff, 0xfe, 0x0a, 0xc3, 0x28, 0x0a, 0xe2, 0x82]),
  'nul after the probe': Buffer.concat([Buffer.alloc(9000, 0x41), Buffer.from([0])]),
  'nul at body byte 8192 after a bom': bom(Buffer.concat([Buffer.alloc(8192, 0x41), Buffer.from([0, 0x0a])])),
  'very long line': `${'ж'.repeat(1_500_000)}x\nshort\n${'a'.repeat(3 * 1024 * 1024)}`,
  'mask: pem block': `a\n${PEM}\nz`,
  'mask: unterminated pem': 'x\n-----BEGIN RSA PRIVATE KEY-----\nMIIEow\nAAAA\n',
  'mask: yaml block under a secret key': 'db:\n  password: |\n    line one\n\n    line two\n  user: bob\napi_key: >-\n  abc\nother: 1\n',
  'mask: mixed': 'a\npassword: x\n-----BEGIN X-----\nq\n-----END X-----\n',
  'mask: begin and end on one line': '-----BEGIN A----- x -----END A-----\nsecret line\n-----END A-----\ntoken: abcdefgh12345678\n',
  'mask: single-line secrets': 'Authorization: Bearer abcdefghijklmnop\nurl https://user:pw@example.com/x\nkey sk-abcdefghijklmnopqrstuv\n',
  'filters log': [
    'preamble without stamp',
    '2026-09-26 09:00:00 INFO early',
    '2026-09-26 10:00:00 ERROR boom',
    'Traceback (most recent call last):',
    '  File "x.py", line 3',
    'ValueError: bad',
    '2026-09-26 11:30:00 INFO late',
    'continuation of late',
  ].join('\n'),
};

async function streamed(f, chunkBytes) {
  const r = new LineReader(f, { chunkBytes });
  await r.open();
  const lines = [];
  try {
    for (let l = await r.next(); l !== null; l = await r.next()) lines.push(l);
  } finally {
    await r.close();
  }
  return { lines, encoding: r.encoding, bytes: r.bytes, sha256: r.sha256 };
}

for (const [label, data] of Object.entries(CASES)) {
  test(`stream = doclines: ${label}`, async () => {
    const f = file(data);
    const want = await readSource(f, { config: WHOLE });
    const big = fs.statSync(f).size > 100000;
    for (const chunk of big ? [4093, 1024 * 1024] : [1, 2, 3, 5, 8192, 1024 * 1024]) {
      const got = await streamed(f, chunk);
      assert.deepEqual(got.lines, want.lines, `lines, chunk ${chunk}`);
      assert.equal(got.encoding, want.encoding);
      assert.equal(got.bytes, want.bytes);
      assert.equal(got.sha256, want.sha256);
    }
    // Masking: the per-line tracker over the stream gives what maskEach gives on the whole file.
    assert.deepEqual([...new MultilineTrackerMap(want.lines)], [...multilineSecrets(want.lines)]);
    const ref = new Masker();
    const refEntries = ref.maskEach(want.lines);
    ref.tally(refEntries.values());
    const reader = new LineReader(f, { chunkBytes: big ? 65536 : 7 });
    await reader.open();
    const m = new Masker();
    const s = await scanSource(reader, { name: 'f', masker: m });
    await reader.close();
    assert.deepEqual([...s.masked], [...refEntries].map(([i, e]) => [i, e.text]));
    assert.deepEqual(m.counts, ref.counts);
    assert.equal(s.total, want.lines.length);
  });
}

// The tracker's answers collected into the map multilineSecrets returns.
class MultilineTrackerMap extends Map {
  constructor(lines) {
    super();
    const t = new MultilineTracker();
    lines.forEach((l, i) => {
      const hit = t.next(l);
      if (hit) this.set(i, hit);
    });
  }
}

test('binary: a NUL in the first 8192 bytes after the BOM is refused, as doclines does', async () => {
  for (const data of [Buffer.from([0x41, 0x00, 0x42]), bom(Buffer.concat([Buffer.alloc(8191, 0x41), Buffer.from([0])])), Buffer.concat([Buffer.alloc(8191, 0x41), Buffer.from([0])])]) {
    const f = file(data);
    await assert.rejects(readSource(f, { config: WHOLE }), /^InputError: binary file refused/);
    await assert.rejects(streamed(f, 3), (e) => e.name === 'InputError' && e.message === `binary file refused: ${f}`);
    await assert.rejects(openSource(f, { config: WHOLE }), (e) => e.name === 'InputError' && e.message === `binary file refused: ${f}`);
  }
});

// ---- filters over the stream against the 0.3 pipeline ----

async function reference(lines, { range, time, grep, context = 3, keepAll = false }) {
  const masker = new Masker();
  const total = lines.length;
  let nums = lines.map((_, i) => i + 1);
  if (range) {
    if (range.start > total) throw new Error(`range starts after the end of f (${total} lines)`);
    nums = nums.slice(range.start - 1, Math.min(range.end, total));
  }
  if (time) nums = timeWindow(lines, nums, { ...time, name: 'f' });
  const entries = masker.maskEach(lines, keepAll ? undefined : nums.map((n) => n - 1));
  let matches;
  if (grep) {
    const [hits] = await grepMatches([nums.map((n) => entries.get(n - 1).text)], { pattern: grep });
    matches = hits.length;
    nums = withContext(nums, hits, context);
  }
  masker.tally(nums.map((n) => entries.get(n - 1)));
  return { nums, masked: [...nums.map((n) => [n - 1, entries.get(n - 1).text])], counts: masker.counts, matches, all: keepAll ? lines.map((_, i) => entries.get(i).text) : null };
}

const LOG = [];
for (let i = 0; i < 400; i++) {
  const t = new Date(Date.UTC(2026, 8, 26, 8) + i * 60000).toISOString().replace('T', ' ').slice(0, 19);
  if (i % 37 === 5) LOG.push('-----BEGIN RSA PRIVATE KEY-----', 'MIIEowIBAAKCAQEA', '-----END RSA PRIVATE KEY-----');
  if (i % 53 === 7) LOG.push('config:', '  password: |', '    hunter2', '  next: 1');
  LOG.push(`${t} ${i % 11 === 0 ? 'ERROR' : 'INFO'} job ${i} token=ghp_abcdefghijklmnopqrstuvwxyz0123 done`);
  if (i % 11 === 0) LOG.push('Traceback (most recent call last):', `  File "x.py", line ${i}`);
}

test('range, time and grep (with context) over the stream = the 0.3 pipeline over the whole file', async () => {
  const f = file(LOG.join('\r\n') + '\r\n');
  const lines = (await readSource(f, { config: WHOLE })).lines;
  const combos = [];
  for (const range of [null, { start: 1, end: 5 }, { start: 30, end: 250 }, { start: 500, end: 9999 }])
    for (const time of [null, { since: Date.UTC(2026, 8, 26, 9), until: Date.UTC(2026, 8, 26, 10), tz: 'UTC', now: Date.UTC(2026, 9, 1) }])
      for (const [grep, context] of [[null], ['ERROR', 0], ['ERROR', 3], ['File|\\[key\\]', 2], ['no such text', 1], ['token', 5]]) combos.push({ range, time, grep, context });
  for (const o of combos) {
    const label = JSON.stringify(o);
    const want = await reference(lines, o);
    for (const kind of ['stream', 'array']) {
      const m = new Masker();
      const grep = o.grep ? new GrepStream({ pattern: o.grep }) : null;
      let src = arraySource(lines);
      if (kind === 'stream') {
        src = new LineReader(f, { chunkBytes: 4096 });
        await src.open();
      }
      try {
        const s = await scanSource(src, { name: 'f', masker: m, range: o.range, time: o.time, grep, context: o.context });
        assert.deepEqual(s.nums, want.nums, `${kind} ${label}`);
        assert.deepEqual([...s.masked], want.masked, `${kind} ${label}`);
        assert.deepEqual(m.counts, want.counts, `${kind} ${label}`);
        assert.equal(s.matches, want.matches, `${kind} ${label}`);
      } finally {
        grep?.close();
        if (kind === 'stream') await src.close();
      }
    }
    // A source copy of a document: every line masked, as maskEach over the whole file.
    const keep = await reference(lines, { ...o, keepAll: true });
    const m = new Masker();
    const grep = o.grep ? new GrepStream({ pattern: o.grep }) : null;
    try {
      const s = await scanSource(arraySource(lines), { name: 'f', masker: m, range: o.range, time: o.time, grep, context: o.context, keepAll: true });
      assert.deepEqual(s.all, keep.all, label);
      assert.deepEqual(m.counts, keep.counts, label);
    } finally {
      grep?.close();
    }
  }
});

test('range: reading stops after its end; the total is known only when nothing follows', async () => {
  const lines = Array.from({ length: 5000 }, (_, i) => `line ${i + 1}`);
  const f = file(lines.join('\n') + '\n');
  const open = async () => {
    const r = new LineReader(f, { chunkBytes: 1024 });
    await r.open();
    return r;
  };
  let r = await open();
  let s = await scanSource(r, { name: 'f', masker: new Masker(), range: { start: 2, end: 3 } });
  assert.deepEqual(s.nums, [2, 3]);
  assert.equal(s.total, null);
  assert.equal(s.more, true);
  assert.equal(r.complete, false);
  assert.ok(r.bytes < 20000, `read ${r.bytes} bytes`);
  await r.close();

  for (const [data, more] of [
    ['a\nb\n', false],
    ['a\nb\n\r', false],
    ['a\nb\n\rc', true],
    ['a\nb\nc', true],
  ]) {
    r = new LineReader(file(data), { chunkBytes: 1 });
    await r.open();
    s = await scanSource(r, { name: 'f', masker: new Masker(), range: { start: 1, end: 2 } });
    await r.close();
    assert.equal(s.more, more, JSON.stringify(data));
    assert.equal(s.total, more ? null : 2, JSON.stringify(data));
  }
  r = await open();
  await assert.rejects(scanSource(r, { name: 'f', masker: new Masker(), range: { start: 6000, end: 6001 } }), /^InputError: range starts after the end of f \(5000 lines\)$/);
  await r.close();
});

// ---- routing ----

test('routing by doclines detect(): UTF-8 and single-byte text streamed; UTF-16, HTML and documents read whole', async () => {
  const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('a\r\nb\r\n', 'utf16le')]);
  const cases = [
    ['a.txt', 'a\nb\n', 'reader'],
    ['a.log', cp1251('строка\n'), 'reader'],
    ['a.md', '# t\n', 'reader'],
    ['a.csv', 'x,y\n1,2\n', 'reader'],
    ['a.json', '{"a": 1}\n', 'reader'],
    ['noext', 'just text\n', 'reader'],
    ['u16.txt', utf16, 'read'],
    ['p.html', '<html><body><p>x</p></body></html>', 'read'],
    ['p.txt', '<!doctype html><p>x</p>', 'read'],
    ['d.rtf', '{\\rtf1 hello}', 'read'],
  ];
  for (const [name, data, want] of cases) {
    const o = await openSource(file(data, name), { name, config: WHOLE });
    assert.ok(o[want], `${name}: ${Object.keys(o)}`);
    await o.reader?.close();
  }
});

test('max_scan_bytes: a larger plain text file is refused by its size, before it is read', async (t) => {
  const f = file('y'.repeat(2000) + '\n', 'big.log');
  const opened = t.mock.method(LineReader.prototype, 'open');
  await assert.rejects(openSource(f, { name: 'big.log', config: { ...WHOLE, max_scan_bytes: 1000 } }), (e) => {
    assert.equal(e.name, 'InputError');
    assert.equal(e.message, 'file over max_scan_bytes: big.log (2001 bytes > max_scan_bytes 1000); to read it, raise max_scan_bytes (grep, time and #L then narrow what goes to the model)');
    assert.equal(e.reason, 'file over max_scan_bytes');
    return true;
  });
  assert.equal(opened.mock.callCount(), 0);
  // max_file_bytes no longer applies to it.
  const o = await openSource(f, { name: 'big.log', config: { ...WHOLE, max_file_bytes: 10 } });
  assert.ok(o.reader);
  await o.reader.close();
  assert.equal(opened.mock.callCount(), 1);
});

test('a file that grows past max_scan_bytes while it is read is refused', async () => {
  const f = file('z'.repeat(5000));
  const r = new LineReader(f, { chunkBytes: 1024, maxBytes: 3000, tooLarge: (b) => new Error(`over: ${b}`) });
  await assert.rejects(r.open(), /^Error: over: \d+$/);
  await r.close();
});
