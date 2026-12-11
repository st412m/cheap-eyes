// Fake ids only. scan-secrets:allow-file
// collapse: runs of repeated lines sent once with a count; refs, checks, filters.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { Ledger } from '../src/budget.js';
import { chunkView, checkJob } from '../src/checks.js';
import { parseConfig } from '../src/config.js';
import { arraySource, repeatKey, scanSource } from '../src/input/scan.js';
import { Masker } from '../src/mask.js';
import { clearCatalogCache } from '../src/openrouter.js';
import { readCheck } from '../src/results.js';
import { eyesRun, prepareInput } from '../src/run.js';
import { tmpDir } from './helpers.js';

const root = tmpDir();
const config = (extra = {}) => parseConfig({ read_roots: [root], ...extra });
const put = (name, lines) => {
  const f = path.join(root, name);
  fs.writeFileSync(f, lines.join('\n') + '\n');
  return f;
};

// 1: start; 2–6: one message five times with other numbers, ids and stamps; 7: other;
// 8–10: a second run; 11: end.
const LOG = [
  '2026-09-26 10:00:00 INFO start',
  '2026-09-26 10:00:01 WARN retry 1 for job 6f1c2a9e-0b7d-4c1e-9a55-2f8d3c4b5a61 at 0x7ffe12ab',
  '2026-09-26 10:00:02 WARN retry 2 for job 0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d at 0x7ffe99cd',
  '2026-09-26 10:00:03 WARN retry 3 for job 11111111-2222-4333-8444-555555555555 at 0x00ab34ef',
  '2026-09-26 10:00:04 WARN retry 4 for job 99999999-8888-4777-8666-555555555555 at 0x10ab34ef',
  '2026-09-26 10:00:05 WARN retry 5 for job 12345678-1234-4123-8123-123456789abc at 0x20ab34ef',
  '2026-09-26 10:00:06 ERROR gave up',
  'Sep 26 10:00:07 host sshd[311]: session d41d8cd98f00 closed',
  'Sep 26 10:00:09 host sshd[4870]: session 9e107d9d372b closed',
  'Sep 26 10:01:10 host sshd[12]: session e4d909c29d0b closed',
  '2026-09-26 10:02:00 INFO end',
];
const log = put('app.log', LOG);
// As masked: UUIDs become [uuid].
const M = LOG.map((l) => l.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, '[uuid]'));

test('repeatKey: digits, hex runs of 6+, UUIDs and timestamps are normalised; words are not', () => {
  assert.equal(repeatKey(LOG[1]), repeatKey(LOG[2]));
  assert.equal(repeatKey(LOG[7]), repeatKey(LOG[9]));
  assert.notEqual(repeatKey(LOG[1]), repeatKey(LOG[6]));
  assert.equal(repeatKey('id 6f1c2a9e-0b7d-4c1e-9a55-2f8d3c4b5a61'), 'id <uuid>');
  assert.equal(repeatKey('at 2026-09-26T10:00:00.123+03:00 and Sep  6 01:02:03'), 'at <time> and <time>');
  assert.equal(repeatKey('sha deadbeef1234 facade'), 'sha <hex> facade');
  assert.notEqual(repeatKey('a facade'), repeatKey('a decade'));
});

test('collapse: runs sent once with a marker; refs keep the original numbers; header counts', async () => {
  const r = await prepareInput({ mode: 'extract', task: 't', files: [log], collapse: true }, { config: config() });
  assert.deepEqual(
    r.kept[0].items.map((it) => it.text),
    [`L1| ${M[0]}`, `L2| ${M[1]}`, '… repeated 4 more times (lines 3–6)', `L7| ${M[6]}`, `L8| ${M[7]}`, '… repeated 2 more times (lines 9–10)', `L11| ${M[10]}`],
  );
  assert.equal(r.files[0].lines_total, 11);
  assert.equal(r.files[0].lines_sent, 5);
  assert.equal(r.files[0].lines_folded, 8);
  assert.equal(r.files[0].runs_folded, 2);
  assert.deepEqual(r.filters.collapse, { lines: 8, runs: 2 });
  assert.deepEqual(r.folds.get(r.files[0].name), [
    { first: 2, from: 3, to: 6 },
    { first: 8, from: 9, to: 10 },
  ]);
  // Off: every line, nothing folded.
  const off = await prepareInput({ mode: 'extract', task: 't', files: [log] }, { config: config() });
  assert.equal(off.files[0].lines_sent, 11);
  assert.equal(off.filters.collapse, null);
  assert.equal('lines_folded' in off.files[0], false);
});

test('collapse with grep context and a #L range: only consecutive kept lines fold, never across a gap', async () => {
  const g = await prepareInput({ mode: 'extract', task: 't', files: [log], grep: { pattern: 'gave up|session 9e10', context: 2 }, collapse: true }, { config: config() });
  assert.deepEqual(
    g.kept[0].items.map((it) => it.text),
    ['… (lines 1–4 skipped)', `L5| ${M[4]}`, '… repeated 1 more time (line 6)', `L7| ${M[6]}`, `L8| ${M[7]}`, '… repeated 2 more times (lines 9–10)', `L11| ${M[10]}`],
  );
  assert.equal(g.files[0].matches, 2);
  const ranged = await prepareInput({ mode: 'extract', task: 't', files: [`${log}#L4-L9`], collapse: true }, { config: config() });
  assert.deepEqual(
    ranged.kept[0].items.map((it) => it.text),
    ['… (lines 1–3 skipped)', `L4| ${M[3]}`, '… repeated 2 more times (lines 5–6)', `L7| ${M[6]}`, `L8| ${M[7]}`, '… repeated 1 more time (line 9)', '… (lines from 10 on skipped)'],
  );
  // Grep hits apart from each other: no fold across the skipped lines.
  const apart = await prepareInput({ mode: 'extract', task: 't', files: [log], grep: { pattern: 'retry [13]', context: 0 }, collapse: true }, { config: config() });
  assert.deepEqual(
    apart.kept[0].items.map((it) => it.text),
    ['… (line 1 skipped)', `L2| ${M[1]}`, '… (line 3 skipped)', `L4| ${M[3]}`, '… (lines 5–11 skipped)'],
  );
});

test('collapse lets a repetitive log under max_job_bytes; a page marker breaks a run', async () => {
  const lines = Array.from({ length: 5000 }, (_, i) => `2026-09-26 10:${String(Math.floor(i / 60) % 60).padStart(2, '0')}:${String(i % 60).padStart(2, '0')} WARN disk 9${i} % full`);
  const big = put('big.log', ['start', ...lines, 'end']);
  const c = config({ max_job_bytes: 2000 });
  await assert.rejects(prepareInput({ mode: 'extract', task: 't', files: [big] }, { config: c }), /collapse: true \(repeated lines\)/);
  const r = await prepareInput({ mode: 'extract', task: 't', files: [big], collapse: true }, { config: c });
  assert.deepEqual(
    r.kept[0].items.map((it) => it.text),
    ['L1| start', `L2| ${lines[0]}`, '… repeated 4999 more times (lines 3–5001)', 'L5002| end'],
  );
  // A line that opens a page or section starts a new run.
  const m = new Masker();
  const s = await scanSource(arraySource(['x 1', 'x 2', 'x 3', 'x 4']), { name: 'd', masker: m, collapse: true, breaks: new Set([3]) });
  assert.deepEqual(s.nums, [1, 3]);
  assert.deepEqual([...s.folds], [
    [1, { from: 2, to: 2 }],
    [3, { from: 4, to: 4 }],
  ]);
});

test('checks: a ref inside a folded run is carried and checked against the run\'s first line', async () => {
  const r = await prepareInput({ mode: 'extract', task: 't', files: [log], collapse: true }, { config: config() });
  const name = r.files[0].name;
  const chunk = { lines: { [name]: [[1, 2], [7, 8], [11, 11]] } };
  const view = chunkView(chunk, r.sources, name, r.pages, r.places, r.folds);
  assert.equal(view.has(name, 4), true);
  assert.equal(view.text(name, 4), M[1]);
  assert.equal(view.has(name, 12), false);
  // A run whose first line another chunk carries is not carried here.
  const other = chunkView({ lines: { [name]: [[7, 8]] } }, r.sources, name, r.pages, r.places, r.folds);
  assert.equal(other.has(name, 4), false);
  assert.equal(other.has(name, 9), true);
  const res = checkJob({
    mode: 'extract',
    chunks: [chunk],
    outs: [{ text: `L4| ${M[1]}\nL4| ${M[3]}\nL9| ${M[7]}` }],
    sources: r.sources,
    pages: r.pages,
    places: r.places,
    folds: r.folds,
    singleName: name,
    spanText: () => '',
  });
  assert.deepEqual(
    res.items.map((it) => [it.line, it.status]),
    [
      [4, 'ok'],
      [4, 'bad'],
      [9, 'ok'],
    ],
  );
});

test('end to end: check.json and the header carry the collapse counts; a quote of a folded line passes', async () => {
  clearCatalogCache();
  const d = tmpDir();
  const stateDir = path.join(d, 'state');
  const cfg = parseConfig({ read_roots: [root], models: { fast: { ids: ['v/a'] } }, defaults: { extract: 'fast', draft: 'fast', edits: 'fast' } });
  const ctx = { config: cfg, stateDir: { path: stateDir }, resultsDir: path.join(stateDir, 'results') };
  const ZDR = [{ model_id: 'v/a', provider_name: 'P', context_length: 32000, max_completion_tokens: 4096, pricing: { prompt: '0.0000002', completion: '0.0000004', request: '0' } }];
  const json = (b) => new Response(JSON.stringify(b), { status: 200, headers: { 'content-type': 'application/json' } });
  const fetch = async (url) => {
    const u = String(url);
    if (u.endsWith('/endpoints/zdr')) return json({ data: ZDR });
    if (u.endsWith('/chat/completions')) {
      return json({ id: 'g', model: 'v/a', choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: `L5| ${M[1]}\nL10| ${M[7]}` } }], usage: { prompt_tokens: 50, completion_tokens: 10, cost: 0.0001 } });
    }
    if (u.endsWith('/models/user')) return json({ data: [{ id: 'v/a' }] });
    throw new Error(`unexpected ${u}`);
  };
  const r = await eyesRun({ task: 't', mode: 'extract', files: [log], collapse: true }, ctx, { key: 'FAKE-key', fetch, ledger: new Ledger(stateDir), sleep: async () => {} });
  assert.ok(r.header.split('\n').includes('collapse: 8 lines folded into 2'), r.header);
  const check = await readCheck(ctx.resultsDir, r.id);
  assert.deepEqual(check.filters.collapse, { lines: 8, runs: 2 });
  assert.equal(check.files[0].lines_folded, 8);
  assert.deepEqual(
    check.checks.items.map((it) => [it.line, it.status]),
    [
      [5, 'ok'],
      [10, 'ok'],
    ],
  );
});
