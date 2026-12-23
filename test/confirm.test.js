// The cost estimate before a job and confirm_over_usd. No network: OpenRouter is mocked.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, test } from 'node:test';
import { Ledger } from '../src/budget.js';
import { confirmFromEnv, loadConfig, parseConfig } from '../src/config.js';
import { summarizeZdr } from '../src/models.js';
import { clearCatalogCache } from '../src/openrouter.js';
import { readCheck } from '../src/results.js';
import { estimateJob, eyesRun, planJob, prepareInput } from '../src/run.js';
import { SETTABLE } from '../src/set.js';
import { CLI_ARGS, isolatedEnv, tmpDir, writeJson } from './helpers.js';

beforeEach(() => clearCatalogCache());

// v/pricey: $10 / $30 per 1M on one endpoint, $2 / $6 on another.
const ZDR = [
  { model_id: 'v/pricey', provider_name: 'P1', context_length: 64000, max_completion_tokens: 16000, pricing: { prompt: '0.00001', completion: '0.00003', request: '0' } },
  { model_id: 'v/pricey', provider_name: 'P2', context_length: 64000, max_completion_tokens: 16000, pricing: { prompt: '0.000002', completion: '0.000006', request: '0' } },
];

function setup(extra = {}) {
  const d = tmpDir();
  const root = path.join(d, 'notes');
  fs.mkdirSync(root, { recursive: true });
  const file = path.join(root, 'notes.md');
  fs.writeFileSync(file, Array.from({ length: 300 }, (_, i) => `line ${i + 1} of the notes, nothing more`).join('\n') + '\n');
  const config = parseConfig({ read_roots: [root], models: { p: { ids: ['v/pricey'] } }, defaults: { extract: 'p', draft: 'p', edits: 'p' }, ...extra });
  const stateDir = path.join(d, 'state');
  const calls = [];
  const json = (b) => new Response(JSON.stringify(b), { status: 200, headers: { 'content-type': 'application/json' } });
  const fetch = async (url) => {
    const u = String(url);
    calls.push(u);
    if (u.endsWith('/endpoints/zdr')) return json({ data: ZDR });
    if (u.endsWith('/models/user')) return json({ data: [{ id: 'v/pricey' }] });
    if (u.endsWith('/chat/completions')) {
      return json({ id: 'g', model: 'v/pricey', choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'L1| line 1 of the notes, nothing more' } }], usage: { prompt_tokens: 50, completion_tokens: 10, cost: 0.0001 } });
    }
    throw new Error(`unexpected ${u}`);
  };
  return {
    file,
    calls,
    ctx: { config, stateDir: { path: stateDir }, resultsDir: path.join(stateDir, 'results') },
    deps: { key: 'FAKE-key', fetch, ledger: new Ledger(stateDir), sleep: async () => {} },
  };
}

const chats = (calls) => calls.filter((u) => u.endsWith('/chat/completions')).length;

test('estimate: input tokens, chunks and the cost range from the ZDR prices; with a cap, within it', async () => {
  const s = setup();
  const input = await prepareInput({ mode: 'extract', task: 'find', files: [s.file] }, { config: s.ctx.config });
  const zdr = summarizeZdr(ZDR);
  const choice = { alias: 'p', label: 'p', ids: ['v/pricey'], params: {} };
  const plan = planJob(input, choice, { zdr, config: s.ctx.config, requested: 1000 });
  const e = estimateJob(input, plan, { cap: null });
  const tokens = plan.chunks.reduce((n, c) => n + c.promptTokens, 0);
  assert.equal(e.input_tokens, tokens);
  assert.equal(e.kept_bytes, input.jobBytes);
  assert.equal(e.chunks, plan.chunks.length);
  assert.equal(e.model, 'v/pricey');
  assert.equal(e.low, (tokens * 2) / 1e6);
  assert.equal(e.high, (tokens * 10 + plan.chunks.length * 1000 * 30) / 1e6);
  // Expected: the mean of both endpoints, in $6 / out $18.
  const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-12, `${a} vs ${b}`);
  near(e.expected, (tokens * 6 + plan.chunks.length * 1000 * 18) / 1e6);
  assert.ok(e.low < e.expected && e.expected < e.high);
  // A cap of in $5 / out $8: only P2 fits; the high end is bounded by the cap and the
  // mean is P2's own price.
  const cap = { in: 5, out: 8 };
  const capped = parseConfig({ read_roots: [path.dirname(s.file)], max_price_usd_per_mtok: cap });
  const p2 = planJob(input, choice, { zdr, config: capped, requested: 1000 });
  const c = estimateJob(input, p2, { cap });
  assert.equal(c.low, (tokens * 2) / 1e6);
  near(c.expected, (tokens * 2 + p2.chunks.length * 1000 * 6) / 1e6);
  assert.equal(c.high, (tokens * 5 + p2.chunks.length * 1000 * 8) / 1e6);
  assert.equal(c.within_cap, true);
});

test('estimate: the expected cost adds the mean per-request price per chunk', async () => {
  const s = setup();
  const input = await prepareInput({ mode: 'extract', task: 'find', files: [s.file] }, { config: s.ctx.config });
  const zdr = summarizeZdr([
    { ...ZDR[0], pricing: { ...ZDR[0].pricing, request: '0.002' } },
    { ...ZDR[1], pricing: { ...ZDR[1].pricing, request: '0' } },
  ]);
  const plan = planJob(input, { alias: 'p', label: 'p', ids: ['v/pricey'], params: {} }, { zdr, config: s.ctx.config, requested: 4000 });
  const e = estimateJob(input, plan, { cap: null });
  const tokens = plan.chunks.reduce((n, c) => n + c.promptTokens, 0);
  assert.ok(Math.abs(e.expected - ((tokens * 6 + 2000 * 18) / 1e6 + plan.chunks.length * 0.001)) < 1e-12);
  assert.ok(Math.abs(e.high - ((tokens * 10 + plan.chunks.length * 4000 * 30) / 1e6 + plan.chunks.length * 0.002)) < 1e-12);
});

test('extract expected output has a small-input floor, a ceiling and no per-chunk charge for imagined output', () => {
  const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-12, `${a} vs ${b}`);
  const primary = { id: 'v/a', maxTokens: 16000, facts: { prices: [{ in: 1, out: 4 }] }, pricing: { priceIn: 1, priceOut: 4 } };
  const estimate = (jobBytes, count, maxTokens = 16000, mode = 'extract') => estimateJob(
    { mode, jobBytes }, { primary: { ...primary, maxTokens }, chunks: Array.from({ length: count }, () => ({ promptTokens: 1000 / count })) },
  );
  near(estimate(1200, 1).expected, (1000 + 400 * 4) / 1e6);
  near(estimate(1200, 1, 200).expected, (1000 + 200 * 4) / 1e6);
  near(estimate(60_000, 2).expected, (1000 + 2000 * 4) / 1e6);
  const one = estimate(887_000, 1, 32_000);
  const five = estimate(887_000, 5, 32_000);
  near(one.expected, (1000 + 17_740 * 4) / 1e6);
  near(one.expected, five.expected);
  near(five.high, (1000 + 160_000 * 4) / 1e6);
  near(estimate(1200, 2, 200, 'draft').expected, (1000 + 400 * 4) / 1e6);
});

test('confirm_over_usd is compared with the expected cost: a job whose upper estimate alone is over it runs', async () => {
  const s = setup();
  // max_tokens 10000: high ~$0.34 (over $0.25), expected ~$0.20 (under it).
  const dry = await eyesRun({ task: 'find', mode: 'extract', files: [s.file], dry_run: true, max_tokens: 10000 }, s.ctx, s.deps);
  assert.ok(dry.estimate.high > 0.25 && dry.estimate.expected < 0.25, JSON.stringify(dry.estimate));
  assert.doesNotMatch(dry.header, /confirm_over_usd/);
  const r = await eyesRun({ task: 'find', mode: 'extract', files: [s.file], max_tokens: 10000 }, s.ctx, s.deps);
  assert.equal(r.status, 'done');
  assert.equal(chats(s.calls), 1);
});

test('confirm_over_usd: a job over it is refused before any model call, with the estimate and the retry', async () => {
  const s = setup({ confirm_over_usd: 0.05 });
  await assert.rejects(eyesRun({ task: 'find', mode: 'extract', files: [s.file] }, s.ctx, s.deps), (e) => {
    assert.equal(e.name, 'InputError');
    assert.equal(e.reason, 'confirm needed');
    assert.match(e.message, /^confirm needed: est\. cost .* on v\/pricey; 1 chunk, ~\d+ input tokens, \d+ kept bytes; .*6%.*up to high/);
    assert.match(e.message, /the expected cost is over confirm_over_usd \$0\.0500\. To run it, call eyes_run again with the same arguments plus "confirm": true/);
    return true;
  });
  assert.equal(chats(s.calls), 0);
  assert.equal(fs.existsSync(s.ctx.resultsDir) ? fs.readdirSync(s.ctx.resultsDir).length : 0, 0, 'no result is created');
  // async is refused the same way, before the job starts.
  await assert.rejects(eyesRun({ task: 'find', mode: 'extract', files: [s.file], async: true }, s.ctx, s.deps), /^InputError: confirm needed/);
  const ok = await eyesRun({ task: 'find', mode: 'extract', files: [s.file], confirm: true }, s.ctx, s.deps);
  assert.equal(ok.status, 'done');
  assert.equal(chats(s.calls), 1);
  // Under the threshold: no confirm needed.
  const small = await eyesRun({ task: 'find', mode: 'extract', files: [s.file], max_tokens: 500 }, s.ctx, s.deps);
  assert.equal(small.status, 'done');
});

test('confirm_over_usd null switches it off; grep never needs it', async () => {
  const s = setup({ confirm_over_usd: null });
  const r = await eyesRun({ task: 'find', mode: 'extract', files: [s.file] }, s.ctx, s.deps);
  assert.equal(r.status, 'done');
  const g = setup();
  const grep = await eyesRun({ mode: 'grep', files: [g.file], grep: { pattern: 'line 7 ' } }, g.ctx, g.deps);
  assert.equal(grep.status, 'done');
});

test('confirm: true does not lift daily_budget_usd: the budget refusal still applies', async () => {
  const s = setup({ daily_budget_usd: 0.1 });
  await assert.rejects(eyesRun({ task: 'find', mode: 'extract', files: [s.file], confirm: true }, s.ctx, s.deps), (e) => {
    assert.match(e.message, /daily budget/);
    assert.doesNotMatch(e.message, /confirm needed/);
    return true;
  });
  assert.equal(chats(s.calls), 0);
});

test('dry_run: the estimate in the header and check.json; it says when the real run needs confirm', async () => {
  const s = setup({ confirm_over_usd: 0.05 });
  const r = await eyesRun({ task: 'find', mode: 'extract', files: [s.file], dry_run: true }, s.ctx, s.deps);
  const line = r.header.split('\n').find((l) => l.startsWith('est. cost'));
  assert.match(line, /^est\. cost low \$0\.\d{4} \/ expected \$0\.\d{4} \/ high \$0\.\d{4} on v\/pricey; 1 chunk, ~\d+ input tokens, \d+ kept bytes; .*6%.*up to high; expected cost over confirm_over_usd \$0\.0500: the real run needs "confirm": true$/);
  const check = await readCheck(s.ctx.resultsDir, r.id);
  assert.equal(check.estimate.model, 'v/pricey');
  assert.equal(check.estimate.chunks, 1);
  assert.equal(check.estimate.input_tokens, r.job.chunks[0].promptTokens);
  assert.equal(check.estimate.kept_bytes, r.job.jobBytes);
  assert.equal(check.estimate.expected_completion_tokens, 2000);
  assert.equal(check.estimate.confirm_over_usd, 0.05);
  assert.ok(check.estimate.low < check.estimate.expected && check.estimate.expected < check.estimate.high);
  assert.match(check.estimate.method, /UTF-8 bytes \/ 3/);
  assert.match(check.estimate.method, /compared with expected/);
  assert.equal(chats(s.calls), 0);
  const under = await eyesRun({ task: 'find', mode: 'extract', files: [s.file], dry_run: true, max_tokens: 500 }, s.ctx, s.deps);
  assert.doesNotMatch(under.header, /confirm_over_usd/);
});

test('dry_run of picked models before any pick: the upper estimate within the built-in cap', async () => {
  const s = setup();
  const config = parseConfig({ read_roots: s.ctx.config.read_roots });
  const r = await eyesRun({ task: 'find', mode: 'extract', files: [s.file], dry_run: true }, { ...s.ctx, config }, s.deps);
  assert.match(r.header, /^est\. cost up to \$0\.\d{4} \(no model picked yet; within the price cap\); 1 chunk/m);
  assert.equal(r.estimate.low, null);
  assert.equal(r.estimate.expected, null);
  assert.equal(r.estimate.high, (r.job.chunks[0].promptTokens * 1 + 16000 * 4) / 1e6);
});

test('dry_run before any pick, upper estimate over confirm_over_usd: the real run "may need" confirm', async () => {
  const s = setup();
  const config = parseConfig({ read_roots: s.ctx.config.read_roots, confirm_over_usd: 0.01 });
  const r = await eyesRun({ task: 'find', mode: 'extract', files: [s.file], dry_run: true }, { ...s.ctx, config }, s.deps);
  assert.match(r.header, /^est\. cost up to \$0\.\d{4} \(no model picked yet; within the price cap\); .*; upper estimate over confirm_over_usd \$0\.0100: the real run may need "confirm": true$/m);
});

test('confirm_over_usd: 0.25 by default; settings file, CHEAP_EYES_CONFIRM_OVER_USD, `cheap-eyes set`, check-config', () => {
  assert.equal(parseConfig({}).confirm_over_usd, 0.25);
  assert.equal(parseConfig({ confirm_over_usd: null }).confirm_over_usd, null);
  assert.throws(() => parseConfig({ confirm_over_usd: 0 }), /confirm_over_usd/);
  assert.throws(() => parseConfig({ confirm_over_usd: '1' }), /confirm_over_usd/);
  assert.equal(confirmFromEnv({ CHEAP_EYES_CONFIRM_OVER_USD: '2' }), 2);
  assert.equal(confirmFromEnv({ CHEAP_EYES_CONFIRM_OVER_USD: 'off' }), null);
  assert.equal(confirmFromEnv({}), undefined);
  assert.throws(() => confirmFromEnv({ CHEAP_EYES_CONFIRM_OVER_USD: '-1' }), (e) => e.name === 'ConfigError' && e.envVar === 'CHEAP_EYES_CONFIRM_OVER_USD');
  const d = tmpDir();
  const file = writeJson(path.join(d, 'cfg.json'), { confirm_over_usd: 1.5 });
  const env = isolatedEnv(path.join(d, 'home'), { CHEAP_EYES_CONFIG: file });
  assert.equal(loadConfig({ env, cwd: d, homedir: path.join(d, 'home') }).config.confirm_over_usd, 1.5);
  const fromEnv = loadConfig({ env: { ...env, CHEAP_EYES_CONFIRM_OVER_USD: 'off' }, cwd: d, homedir: path.join(d, 'home') });
  assert.equal(fromEnv.config.confirm_over_usd, null);
  assert.equal(fromEnv.sources.confirm_over_usd, 'env CHEAP_EYES_CONFIRM_OVER_USD');
  assert.ok(SETTABLE.includes('confirm_over_usd'));
  const cli = (...args) => spawnSync(process.execPath, [...CLI_ARGS, ...args], { env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ...env, CHEAP_EYES_STATE_DIR: path.join(d, 'state') }, cwd: d, encoding: 'utf8' });
  assert.equal(cli('set', 'confirm_over_usd', 'off').status, 0);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).confirm_over_usd, null);
  let out = cli('check-config');
  assert.match(out.stdout + out.stderr, /\nconfirm over: +off \(null\): no job needs confirm\n/);
  assert.equal(cli('set', 'confirm_over_usd', '0.5').status, 0);
  out = cli('check-config');
  assert.match(out.stdout + out.stderr, /\nconfirm over: +\$0\.5 \(a job whose expected cost is above it needs confirm: true\)\n/);
});
