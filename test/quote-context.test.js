import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, test } from 'node:test';
import { Ledger } from '../src/budget.js';
import { parseConfig } from '../src/config.js';
import { clearCatalogCache } from '../src/openrouter.js';
import { eyesResult, MAX_BYTES, MAX_LINES } from '../src/result-tool.js';
import { pruneResults, readCheck, running, writeResult } from '../src/results.js';
import { eyesRun } from '../src/run.js';
import { eyesResultInput } from '../src/tools.js';
import { tmpDir } from './helpers.js';

const endpoint = {
  model_id: 'v/a', provider_name: 'Listed', context_length: 64000,
  pricing: { prompt: '0.0000002', completion: '0.0000004' },
};
const chat = (content) => Response.json({
  choices: [{ finish_reason: 'stop', message: { content } }],
  usage: { prompt_tokens: 80, completion_tokens: 20, cost: 0.01 },
});
const unavailable = () => Response.json({ error: { code: 404, message: 'unavailable' } }, { status: 404 });

function setup({ config = {}, answer = () => chat('NOT IN INPUT') } = {}) {
  const root = tmpDir();
  const stateDir = path.join(root, 'state');
  const resultsDir = path.join(stateDir, 'results');
  const ctx = { stateDir, resultsDir, config: parseConfig({
    read_roots: [root], models: { fast: { ids: ['v/a'] } }, defaults: { extract: 'fast' },
    confirm_over_usd: null, concurrency: 1, ...config,
  }) };
  const fetch = async (url, init) => {
    const route = new URL(url).pathname;
    if (route.endsWith('/endpoints/zdr')) return Response.json({ data: [endpoint] });
    if (route.endsWith('/models/user')) return Response.json({ data: [{ id: endpoint.model_id }] });
    if (route.endsWith('/chat/completions')) return answer(JSON.parse(init.body), init);
    assert.fail(route);
  };
  const deps = { key: 'test-key', ledger: new Ledger(stateDir), fetch };
  const file = (name, body) => {
    const target = path.join(root, name);
    fs.writeFileSync(target, body);
    return target;
  };
  const run = (files, more = {}, overrides = {}) => eyesRun({ files, mode: 'extract', task: 'Find the answer', ...more }, ctx, { ...deps, ...overrides });
  const result = (id, args) => eyesResult({ id, ...args }, ctx);
  return { stateDir, resultsDir, deps, file, run, result };
}

beforeEach(() => clearCatalogCache());

test('around validates bounds, joins touching windows, marks endpoints, and survives source removal', async () => {
  assert.ok(eyesResultInput.safeParse({ id: '2026-01-01_000000-extract-123abc', around: 20 }).success);
  assert.ok(!eyesResultInput.safeParse({ id: '2026-01-01_000000-extract-123abc', around: 21 }).success);
  const s = setup({ answer: () => chat('L1| alpha\nmade up\nL4| omega') });
  const secret = 'fixture-value';
  const f = s.file('a.log', `alpha\npassword=${secret}\nmiddle\nomega\n`);
  const job = await s.run([f]);
  fs.unlinkSync(f);
  const out = await s.result(job.id, { around: 1 });
  assert.match(out, /source text \(masked\)/);
  assert.match(out, /^> L1\| alpha$/m);
  assert.match(out, /^> L4\| omega$/m);
  assert.match(out, /result line 2.*not a quoted input line/);
  assert.doesNotMatch(out, new RegExp(secret));
  assert.equal(out.split('\n').filter((line) => line.includes('a.log')).length, 1);
  assert.match(await s.result(job.id, { around: 1, grep: 'omega', limit: 1 }), /> L4\| omega/);
  assert.match(await s.result(job.id, { source: 'a.log' }), /excerpts/);
});

test('around keeps a filtered gap and fold in one file and a page marker in another', async () => {
  const s = setup({ answer: ({ messages }) => chat(messages[1].content.split('\n').flatMap((line) => {
    if (line.startsWith('=== file:')) return [];
    if (/^L1\| keep/.test(line)) return [`a.log:${line}`];
    if (/^L2\| Page/.test(line)) return [`b.txt:${line}`];
    return [];
  }).join('\n')) });
  const a = s.file('a.log', 'keep 1\nkeep 2\nkeep 3\nhidden detail\nkeep different\n');
  const b = s.file('b.txt', 'hidden second file\nPage keep\n');
  const job = await s.run([a, b], { grep: { pattern: 'keep', context: 0 }, collapse: true });
  const out = await s.result(job.id, { around: 4 });
  assert.match(out, /a\.log[\s\S]*repeated 2 more times \(lines 2–3\)/);
  assert.match(out, /L4.*omitted/i);
  assert.match(out, /b\.txt[\s\S]*> L2\| Page keep/);
  assert.doesNotMatch(out, /hidden/);
  const pdf = s.file('text.pdf', fs.readFileSync(path.join(import.meta.dirname, 'fixtures', 'formats', 'text.pdf')));
  const doc = await s.run([pdf], { grep: { pattern: 'Fixture: cheap-eyes formats', context: 0 } }, { fetch: async (url, init) => {
    if (!String(url).endsWith('/chat/completions')) return s.deps.fetch(url, init);
    const quote = JSON.parse(init.body).messages[1].content.match(/^L1\| Fixture: cheap-eyes formats$/m)?.[0];
    assert.ok(quote);
    return chat(quote);
  } });
  const page = await s.result(doc.id, { around: 2 });
  assert.match(page, /--- page 1 ---\n> L1\| Fixture: cheap-eyes formats/);
  assert.match(page, /L2-L3 omitted/);
});

test('around stays within both limits, advances through rejected quotes, and saves the quoted line first', async () => {
  const lines = Array.from({ length: 260 }, (_, i) => `row ${i + 1} ${'x'.repeat(8)}`);
  lines[0] = 'x'.repeat(30000);
  lines[2] = 'x'.repeat(30000);
  const s = setup({ answer: () => chat(['L2| row 2 xxxxxxxx', 'invented', ...lines.slice(3).map((line, i) => `L${i + 4}| ${line}`)].join('\n')) });
  const job = await s.run([s.file('a.log', lines.join('\n'))]);
  const first = await s.result(job.id, { around: 1, full: true });
  assert.match(first, /next offset 2/);
  assert.match(first, /> L2\| row 2 xxxxxxxx/);
  assert.match(first, /clipped/);
  const second = await s.result(job.id, { around: 1, offset: 2 });
  assert.match(second, /result line 2.*not a quoted input line/);
  assert.match(second, /next offset \d+/);
  for (const page of [first, second]) {
    assert.ok(Buffer.byteLength(page) <= MAX_BYTES);
    assert.ok(page.split('\n').length <= MAX_LINES);
  }
});

test('around says when old and non-extract results lack the requested view', async () => {
  const s = setup();
  for (const mode of ['extract', 'draft']) {
    const id = await writeResult(s.resultsDir, mode, { md: 'L1| alpha\n', check: { kind: 'run', mode, status: 'done' } });
    assert.match(await s.result(id, { around: 1 }), mode === 'extract' ? /no saved quote context/i : /extract.*source/i);
  }
  const interrupted = await writeResult(s.resultsDir, 'extract', {
    md: 'L1| alpha\n',
    check: { kind: 'run', mode: 'extract', status: 'running', files: [{ name: 'a.log', format: 'text' }] },
  });
  const dir = path.join(s.resultsDir, `${interrupted}.sources`);
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'around.json'), '{');
  assert.match(await s.result(interrupted, { source: 'a.log' }), /no saved quote context/);
});

test('around labels removed copies of a bad quote as repeats', async () => {
  const s = setup({ answer: () => chat(Array(20).fill('made up').join('\n')) });
  const job = await s.run([s.file('a.log', 'alpha\n')]);
  assert.match(job.header, /19 repeats/);
  assert.match(await s.result(job.id, { around: 3 }), /result line 1: not a quoted input line \(19 repeats\)/);
});

test('a failed excerpt write leaves the paid answer readable and ignores incomplete sidecars', async () => {
  for (const partial of [false, true]) {
    let dir;
    const s = setup({ answer: () => {
      const checkFile = fs.readdirSync(s.resultsDir).find((name) => name.endsWith('.check.json'));
      dir = path.join(s.resultsDir, checkFile.replace(/\.check\.json$/, '.sources'));
      if (partial) fs.mkdirSync(path.join(dir, 'around-2.txt'), { recursive: true });
      else fs.writeFileSync(dir, 'not a directory');
      return chat('a.log:L1| alpha\nb.log:L1| beta');
    } });
    const job = await s.run([s.file('a.log', 'alpha\n'), s.file('b.log', 'beta\n')]);
    assert.match(job.header, /lines around quotes were not saved/);
    assert.equal((await readCheck(s.resultsDir, job.id)).status, 'done');
    assert.match(await s.result(job.id), /^status: done\n[\s\S]*lines around quotes were not saved/);
    assert.match(await s.result(job.id, { offset: 1 }), /a\.log:L1\| alpha/);
    assert.match(await s.result(job.id, { around: 3 }), /no saved quote context/);
    assert.match(await s.result(job.id, { source: 'a.log' }), /no saved quote context/);
    assert.equal(fs.readFileSync(path.join(s.stateDir, 'usage.jsonl'), 'utf8').trim().split('\n').length, 1);
    assert.equal(s.deps.ledger.spent, 0.01);
    if (partial) {
      assert.ok(!fs.existsSync(path.join(dir, 'around-1.txt')));
      assert.ok(fs.statSync(path.join(dir, 'around-2.txt')).isDirectory());
      fs.writeFileSync(path.join(dir, 'around.json'), '{');
      assert.match(await s.result(job.id, { around: 3 }), /no saved quote context/);
      assert.match(await s.result(job.id, { source: 'a.log' }), /no saved quote context/);
    }
  }
});

test('dense excerpts and a very long neighbour fit the kept text budget and prune with the job', async () => {
  const lines = Array.from({ length: 101 }, (_, i) => i === 51 ? 'x'.repeat(60000) : `row ${i + 1}`);
  const s = setup({ answer: () => chat(lines.flatMap((line, i) => i % 10 === 0 ? [`L${i + 1}| ${line}`] : []).join('\n')) });
  const job = await s.run([s.file('a.log', lines.join('\n'))]);
  const dir = path.join(s.resultsDir, `${job.id}.sources`);
  assert.ok(fs.existsSync(path.join(dir, 'around.json')));
  const bytes = fs.readdirSync(dir).reduce((sum, name) => sum + fs.statSync(path.join(dir, name)).size, 0);
  assert.ok(bytes <= job.input.jobBytes, `${bytes} > ${job.input.jobBytes}`);
  const dropped = await pruneResults(s.resultsDir, { retentionDays: 14, maxMb: 0 });
  assert.deepEqual(dropped.deleted, [job.id]);
  assert.ok(!fs.existsSync(dir));

  const tiny = setup({ answer: () => chat('L1| x') });
  const small = await tiny.run([tiny.file('a.log', 'x\n')]);
  const smallDir = path.join(tiny.resultsDir, `${small.id}.sources`);
  assert.ok(fs.readdirSync(smallDir).reduce((sum, name) => sum + fs.statSync(path.join(smallDir, name)).size, 0) <= small.input.jobBytes);
  assert.match(await tiny.result(small.id, { around: 20 }), /> L1\| x/);
});

test('finished extract chunks keep their context on failure and cancellation', async () => {
  for (const cancel of [false, true]) {
    const controller = new AbortController();
    const s = setup({ config: { max_extract_chunk_bytes: 12 }, answer: ({ messages }) => {
      if (messages[1].content.includes('L1|')) return chat('L1| alpha');
      if (cancel) controller.abort();
      return unavailable();
    } });
    const job = await s.run([s.file('a.log', 'alpha\nbeta\n')], { async: true }, { signal: controller.signal });
    await running.get(job.id).promise;
    assert.equal((await readCheck(s.resultsDir, job.id)).status, cancel ? 'cancelled' : 'failed');
    assert.match(await s.result(job.id, { around: 1 }), /> L1\| alpha/);
  }
});
