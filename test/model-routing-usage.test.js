import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, test } from 'node:test';
import { Ledger } from '../src/budget.js';
import { parseConfig } from '../src/config.js';
import { clearCatalogCache } from '../src/openrouter.js';
import { writePin } from '../src/pick.js';
import { eyesResult } from '../src/result-tool.js';
import { readCheck, running } from '../src/results.js';
import { eyesRun } from '../src/run.js';
import { eyesStats } from '../src/stats.js';
import { aggregate, appendUsage } from '../src/usage.js';
import { tmpDir } from './helpers.js';

const endpoint = (model_id, extra = {}) => ({
  model_id, provider_name: 'Listed', context_length: 64000, max_completion_tokens: 4096,
  pricing: { prompt: '0.0000002', completion: '0.0000004' }, ...extra,
});
const json = (body, status = 200) => Response.json(body, { status });
const chat = (content, extra = {}) => json({
  choices: [{ finish_reason: 'stop', message: { content } }],
  usage: { prompt_tokens: 80, completion_tokens: 20, cost: 0.01 }, ...extra,
});
const unavailable = () => json({ error: { code: 404, message: 'unavailable' } }, 404);
const failure = () => json({ error: { code: 503, message: 'unavailable' } }, 503);

function setup({ config = {}, zdr = [endpoint('v/a')], account = zdr.map((e) => e.model_id), answer = () => chat('NOT IN INPUT') } = {}) {
  const root = tmpDir();
  const stateDir = path.join(root, 'state');
  const resultsDir = path.join(stateDir, 'results');
  const ctx = { stateDir, resultsDir, config: parseConfig({
    read_roots: [root], models: { fast: { ids: ['v/a'] } }, defaults: { extract: 'fast' },
    confirm_over_usd: null, concurrency: 1, ...config,
  }) };
  const seen = [];
  const deps = { key: 'test-key', ledger: new Ledger(stateDir), sleep: async () => {}, fetch: async (url, init) => {
    const route = new URL(url).pathname;
    seen.push(route);
    if (route.endsWith('/endpoints/zdr')) return json({ data: zdr });
    if (route.endsWith('/models/user')) return account === null ? unavailable() : json({ data: account.map((id) => ({ id })) });
    if (route.endsWith('/key')) return json({ data: { limit: 5 } });
    if (route.endsWith('/chat/completions')) return answer(JSON.parse(init.body), init);
    assert.fail(route);
  } };
  const file = (name, body) => {
    const target = path.join(root, name);
    fs.writeFileSync(target, body);
    return target;
  };
  const run = (files, more = {}) => eyesRun({ files, mode: 'extract', task: 'Find the answer', ...more }, ctx, deps);
  const result = (id, args) => eyesResult({ id, ...args }, ctx);
  return { stateDir, resultsDir, ctx, deps, seen, file, run, result };
}

beforeEach(() => clearCatalogCache());

test('excluded alias IDs are kept in live and dry headers and stored status', async () => {
  const s = setup({
    config: { models: { fast: { ids: ['v/gone', 'v/blocked', 'v/price', 'v/a', 'v/tiny', 'v/fallback'] } }, max_price_usd_per_mtok: { in: 1, out: 1 } },
    zdr: [endpoint('v/blocked'), endpoint('v/price', { pricing: { prompt: '0.1', completion: '0.1' } }),
      endpoint('v/tiny', { context_length: 20 }), endpoint('v/a'), endpoint('v/fallback', { max_prompt_tokens: 650 })],
    account: ['v/price', 'v/tiny', 'v/a', 'v/fallback'],
  });
  const f = s.file('a.log', Array.from({ length: 60 }, (_, i) => `row ${i} ${'x'.repeat(90)}`).join('\n'));
  const dry = await s.run([f], { dry_run: true });
  assert.match(dry.header, /v\/gone.*no ZDR endpoint/);
  assert.match(dry.header, /v\/price.*over price cap/);
  assert.match(dry.header, /v\/tiny.*context too small/);
  assert.match(dry.header, /v\/fallback.*1\/1 planned chunks/);
  assert.ok(!s.seen.some((route) => route.endsWith('/models/user')));
  const job = await s.run([f], { async: true });
  assert.match(job.header, /v\/blocked.*blocked by account/);
  await running.get(job.id).promise;
  const stored = await readCheck(s.resultsDir, job.id);
  assert.equal(stored.unusable_ids.length, 5);
  assert.match(await s.result(job.id), /v\/fallback.*1\/1 planned chunks/);
  const status = await eyesStats({}, s.ctx, s.deps);
  assert.match(status, /alias fast.*v\/gone.*no ZDR endpoint.*v\/blocked.*blocked by account.*uses v\/a/);
  assert.equal(s.seen.filter((route) => route.endsWith('/models/user')).length, 1);
});

test('an unavailable account list preserves the public alias checks', async () => {
  const s = setup({
    config: { models: { fast: { ids: ['v/gone', 'v/price', 'v/a'] } }, max_price_usd_per_mtok: { in: 1, out: 1 } },
    zdr: [endpoint('v/price', { pricing: { prompt: '0.1', completion: '0.1' } }), endpoint('v/a')],
    account: null,
  });
  const out = await eyesStats({}, s.ctx, s.deps);
  assert.match(out, /all time: jobs 0/);
  assert.match(out, /alias fast.*v\/gone.*no ZDR endpoint.*v\/price.*over price cap.*v\/a/);
  assert.match(out, /account blocks not checked/);
  assert.doesNotMatch(out, /uses v\/a/);
  clearCatalogCache();
  const offline = await eyesStats({}, s.ctx, { ...s.deps, fetch: async () => unavailable() });
  assert.match(offline, /all time: jobs 0/);
  assert.match(offline, /alias availability: not checked \(ZDR model list unavailable\)/);
});

test('auto dry run includes skipped pinned IDs before and after the selected one once', async () => {
  const s = setup({ config: { models: {}, defaults: {} }, zdr: [endpoint('v/a')] });
  writePin(s.stateDir, { picked_at: '2026-01-01T00:00:00Z', ids: ['v/gone', 'v/a', 'v/fallback'], probe: [] });
  const dry = await s.run([s.file('a.log', 'alpha\n')], { dry_run: true });
  for (const id of ['v/gone', 'v/fallback']) {
    assert.equal(dry.header.split('\n').filter((line) => line.includes(id) && line.includes('no ZDR endpoint')).length, 1);
  }
});

test('billed calls include the discarded first answer, both models, and an unnamed provider', async () => {
  let first = true;
  const s = setup({
    config: { models: { fast: { ids: ['v/a', 'v/b'] } } },
    zdr: [endpoint('v/a'), endpoint('v/b')],
    answer: ({ model, messages }) => {
      if (first) {
        first = false;
        return chat('L1| alpha', { provider: 'First', choices: [{ finish_reason: 'length', message: { content: 'L1| alpha' } }] });
      }
      if (messages[1].content.includes('L2|') && model === 'v/a') return unavailable();
      return chat(messages[1].content.match(/^L\d+\| .*$/m)[0], model === 'v/a' ? { provider: 'First' } : {});
    },
  });
  const job = await s.run([s.file('a.log', 'alpha\nbeta\n')]);
  assert.equal(job.rec.resplit, 1);
  assert.deepEqual(job.rec.billing.map(({ model, provider, calls }) => [model, provider, calls]), [['v/a', 'First', 2], ['v/b', null, 1]]);
  assert.equal(job.rec.cost, 0.03);
});

test('paid table sums old, split, torn and failed estimates exactly once', async () => {
  const s = setup({ answer: () => failure() });
  await assert.rejects(() => s.run([s.file('a.log', 'alpha\n')]), /saved as failed/);
  const base = { tool: 'eyes_run', mode: 'extract', alias: 'fast', tokens_in: 80, tokens_out: 20 };
  const row = { model: 'v/a', provider: 'First', type: 'measured', calls: 1, tokens_in: 80, tokens_out: 20, cost: 0.01 };
  const records = [
    { ...base, models_used: ['v/a'], cost: 0.02 },
    { ...base, models_used: ['v/a', 'v/b'], cost: 0.03 },
    { ...base, models_used: ['v/a', 'v/b'], cost: 0.04, billing: [row] },
    { ...base, models_used: ['v/a', 'v/b'], cost: 0.07, tokens_in: 160, tokens_out: 40,
      billing: [row, { ...row, model: 'v/b', provider: null, cost: 0.06 }] },
    { ...base, models_used: ['v/c'], cost: 0.008, cost_estimated: true,
      billing: [{ ...row, model: 'v/c', type: 'estimated', cost: 0.008 }] },
  ];
  for (const record of records) await appendUsage(s.stateDir, record);
  const { all } = aggregate(records, 'none');
  assert.equal(all.by_model['v/a'].cost, 0.03);
  assert.equal(all.by_model['v/b'].cost, 0.06);
  const total = await eyesStats({ models: true }, s.ctx, s.deps);
  assert.match(total, /legacy, model split unknown/);
  assert.match(total, /failed attempt estimate/);
  assert.match(total, /blended USD\/1M tokens/);
  assert.match(total, /First.*\$100\.000/);
  assert.match(total, /\| v\/c \| First \| estimated \| 1 \| 80 \| 20 \| \$0\.008000 \| - \|/);
  const rows = total.split('\n').filter((line) => line.startsWith('| ') && /\| \$\d/.test(line));
  const sum = rows.reduce((acc, line) => acc + Number(line.match(/\| \$(\d+(?:\.\d+)?)/)[1]), 0);
  assert.ok(Math.abs(sum - (0.168 + s.deps.ledger.spent)) <= rows.length * 0.0000005);
  assert.ok(rows.every((line) => /^[\x20-\x7e]*$/.test(line)));
});

test('paid charges use separate display precision for cost and rate, including tiny charges', async () => {
  const s = setup();
  for (const [model, cost] of [['v/a', 0.127873986735], ['v/b', 1e-10], ['v/c', 0]]) {
    const row = { model, provider: null, type: 'measured', calls: 1, tokens_in: 80, tokens_out: 20, cost };
    await appendUsage(s.stateDir, { ...row, tool: 'eyes_run', models_used: [model], billing: [row] });
  }
  const out = await eyesStats({ models: true }, s.ctx, s.deps);
  assert.match(out, /v\/a.*\| \$0\.127874 \| \$1278\.740 \|/);
  assert.match(out, /v\/b.*\| <\$0\.000001 \| <\$0\.001 \|/);
  assert.match(out, /v\/c.*\| \$0\.000000 \| \$0\.000 \|/);
});
