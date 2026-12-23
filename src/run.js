// eyes_run: the input pipeline (files, masking, filters, chunks, request bodies), model
// resolution, the model calls and the result.
import fsp from 'node:fs/promises';
import path from 'node:path';
import { pageRanges } from 'doclines';
import { budgetAction, noKeyText, rootsAction } from './actions.js';
import { BudgetError, ledgerFor } from './budget.js';
import { DEFAULT_EXTRACT_CHUNK_BYTES } from './config.js';
import { InputError } from './errors.js';
import { expandFiles } from './input/files.js';
import { compileCheck, GrepStream } from './input/grep.js';
import { openSource, openUrlSource } from './input/extract.js';
import { arraySource, JobBudget, jobTooLarge, scanSource } from './input/scan.js';
import { writeAround, writeSources } from './sources.js';
import { assignNames, chunkBlocks, estimateTokens, fileHeader, fileItems, splitChunk } from './input/render.js';
import { resolveTimeOptions } from './input/timefilter.js';
import { Masker } from './mask.js';
import { capMaxTokens, fitsCap, loadAccount, maxPriceOf, noUsableModel, promptCost, screenIds, summarizeZdr, worstCaseCost } from './models.js';
import { ApiError, OpenRouter } from './openrouter.js';
import { autoConfig, capFor, capText, noCapLine, peekAuto, PICK_HINT, pickCandidates, pickModels, readPin, resolveAuto, setAsidePin, underPickLock, usesAuto } from './pick.js';
import { placeOf } from './place.js';
import { chatSignInAllowed, keyFor, refusedKeyText, signInText } from './signin.js';
import { PROBE_FILE, PROBE_MAX_TOKENS, PROBE_TASK, PROBE_TEXT, PROBE_TIMEOUT_MS, probeVerdict } from './probe.js';
import { systemPrompt, userMessage } from './prompts.js';
import { badItems, checkJob, chunkView, describeItem, summaryLine } from './checks.js';
import { checkSchemaJob, parseSchema, SCHEMA_PROBLEMS, schemaSummaryLine, schemaTask } from './schema.js';
import { planExport, writeExport } from './export.js';
import { FRAME_CLOSE, FRAME_OPEN, neutralize, SOURCE_CLOSE, SOURCE_OPEN } from './frame.js';
import { allocateResult, running, writeCheck, writeResult, writeResultText } from './results.js';
import { addBilling, appendUsage } from './usage.js';

// Output cap per chunk when the caller gives none (still capped per model id).
export const DEFAULT_MAX_TOKENS = { extract: 16000, schema: 8000, draft: 4096, edits: 4096 };
// A chunk cut by finish_reason "length" is split in two and retried in these modes.
const RESPLIT_MODES = new Set(['extract', 'edits', 'schema']);
export const CONTEXT_SHARE = 0.4;
const HEADER_MAX = 4096;
const MIN_BUDGET = 256;
const RETRIES = 2;
const PREVIEW_LINES = 20;
const PREVIEW_WIDTH = 200;
export { FRAME_CLOSE, FRAME_OPEN, neutralize };

// alias (or raw id when allowed) → { alias, label, ids, params }
export function resolveModelChoice(model, mode, config) {
  // schema falls back to the extract default.
  const name = model ?? config.defaults[mode] ?? (mode === 'schema' ? config.defaults.extract : undefined);
  if (name === undefined) throw new InputError(`no model: pass "model" or set defaults.${mode} in the config`);
  if (Object.hasOwn(config.models, name)) {
    const m = config.models[name];
    return { alias: name, label: `alias ${name}`, ids: m.ids, params: m.params };
  }
  if (config.allow_raw_model_ids && name.includes('/')) return { alias: null, label: name, ids: [name], params: {} };
  throw new InputError(`unknown model alias: ${name}${config.allow_raw_model_ids ? '' : ' (raw OpenRouter ids are off: allow_raw_model_ids)'}`);
}

// The exact request body. Server-owned fields are set last so config params can never replace them.
// `maxPrice`: { prompt, completion } in USD per 1M tokens (maxPriceOf), or null for no cap;
// OpenRouter then routes only to endpoints within it and fails the request when none fits.
export function buildRequestBody({ modelId, params, system, user, maxTokens, maxPrice = null, providerSort = 'price' }) {
  return {
    ...params,
    model: modelId,
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: user },
    ],
    provider: { zdr: true, data_collection: 'deny', ...(providerSort === 'none' ? {} : { sort: 'price' }), ...(maxPrice ? { max_price: { prompt: maxPrice.prompt, completion: maxPrice.completion } } : {}) },
    plugins: [{ id: 'context-compression', enabled: false }],
    max_completion_tokens: maxTokens,
  };
}

function countsText(counts) {
  const e = Object.entries(counts);
  return e.length ? e.map(([k, v]) => `${k} ${v}`).join(', ') : 'none';
}

function clip(text, max = HEADER_MAX) {
  const b = Buffer.from(text, 'utf8');
  if (b.length <= max) return text;
  return b.subarray(0, max - 40).toString('utf8').replace(/�$/, '') + '\n… (header clipped)';
}

// ---- steps 1–4: independent of the model ----

// A source copy is kept with the result for extracted formats and URLs always, for
// plain local text only in schema mode (see sources.js).
function keepsSource(f, read, mode) {
  return Boolean(f.url) || read.format !== 'text' || mode === 'schema';
}

// `rootsHint`: the action for a path outside the read roots (actions.js rootsAction).
// Lines in folded runs, first lines included.
function foldedLines(folds) {
  let n = 0;
  for (const f of folds.values()) n += f.to - f.from + 2;
  return n;
}

// `remote`: the server is reached over HTTP (see expandFiles).
export async function prepareInput(args, { config, platform = process.platform, now = Date.now(), urlDeps, rootsHint, remote = false }) {
  const { mode } = args;
  if (args.grep) compileCheck(args.grep.pattern, args.grep.ignore_case);
  // Refused before any file is read.
  const schema = mode === 'schema' ? parseSchema(args.schema) : null;
  const timeOpts = args.time ? resolveTimeOptions(args.time, config.time.default_tz) : null;

  // 1. expand and guard
  const { files, skipped } = await expandFiles(args.files, { config, platform, rootsHint, remote });

  // 2. read, each source line by line (scan.js): range → time, then 3. mask every
  // candidate line, then grep over the masked text only (grep on raw text would let a
  // caller probe secrets char by char). Plain text is streamed; only kept lines stay.
  const masker = new Masker(config.mask.extra_patterns);
  const grep = args.grep ? new GrepStream({ pattern: args.grep.pattern, ignoreCase: args.grep.ignore_case }) : null;
  const budget = new JobBudget(config.max_job_bytes);
  const blocks = [];
  try {
    for (const f of files) {
      let opened;
      try {
        opened = f.url ? await openUrlSource(f.url, { name: f.given, config, deps: urlDeps, now }) : await openSource(f.real, { name: f.given, config });
      } catch (e) {
        if (e instanceof InputError && !f.literal) {
          skipped.push({ path: f.given, reason: e.reason ?? e.message.replace(/: .*$/, '') });
          continue;
        }
        throw e;
      }
      const { reader } = opened;
      const read = opened.read ?? { format: 'text', encoding: reader.encoding, encodingNote: reader.encodingNote, markers: [], sections: [], pageStarts: null, pagesWithoutText: [], warnings: [], meta: opened.meta };
      // A source copy of a document or page holds every line masked; the copy of a
      // streamed file holds the kept lines. The counts cover only sent lines.
      const keep = keepsSource(f, read, mode);
      let s;
      try {
        s = await scanSource(reader ?? arraySource(read.lines), {
          name: f.given,
          range: f.range,
          time: timeOpts ? { ...timeOpts, now } : null,
          masker,
          grep,
          context: args.grep?.context ?? 3,
          keepAll: keep && !reader,
          budget,
          collapse: Boolean(args.collapse),
          breaks: read.markers.length ? new Set(read.markers.map((m) => m.at + 1)) : null,
        });
        // The source copy's sha256 covers the whole file.
        if (reader && keep && !reader.complete) await reader.drain();
      } finally {
        await reader?.close();
      }
      if (reader) Object.assign(read, { bytes: reader.complete ? reader.bytes : reader.size, sha256: reader.sha256 });
      blocks.push({ file: f, nums: s.nums, masked: s.masked, folds: s.folds, all: s.all, total: s.total, matches: s.matches, encoding: read.encoding, encodingNote: read.encodingNote ?? null, bytes: read.bytes, read, keep });
    }
  } finally {
    grep?.close();
  }
  if (blocks.length === 0) throw new InputError('no readable files: all matches were skipped');
  const filtered = Boolean(timeOpts || args.grep || files.some((f) => f.range));
  const taskMasker = new Masker(config.mask.extra_patterns);
  const task = taskMasker.maskText(schema ? schemaTask(schema, args.task) : (args.task ?? ''));

  // 4. names and numbering
  const names = assignNames(blocks.map((b) => b.file), platform);
  const multi = blocks.length > 1;
  const kept = [];
  const empty = [];
  const sources = new Map(); // name → Map(0-based line → masked text), what the checks compare against
  const pages = new Map(); // name → first line of each page (PDF), for the `page` field
  const places = new Map(); // name → doclines sections, for refs shown as L12 (slide 3)
  const folds = new Map(); // name → [{ first, from, to }] of collapsed repeats, for the checks
  const warnings = [];
  blocks.forEach((b, i) => {
    b.name = names[i];
    sources.set(b.name, b.masked);
    if (b.read.pageStarts) pages.set(b.name, b.read.pageStarts);
    if (b.read.sections.length) places.set(b.name, b.read.sections);
    if (b.folds.size) folds.set(b.name, [...b.folds].map(([first, f]) => ({ first, ...f })));
    if (b.read.pagesWithoutText.length) warnings.push(`${b.name}: pages without text layer: ${pageRanges(b.read.pagesWithoutText)}`);
    if (b.nums.length === 0) empty.push(b.name);
    else kept.push({ name: b.name, items: fileItems({ nums: b.nums, masked: b.masked, total: b.total, filtered, markers: b.read.markers, sections: b.read.sections, folds: b.folds }) });
  });
  if (kept.length === 0) throw new InputError('nothing left after filters (range/time/grep)');

  // 5a. size limit
  let jobBytes = 0;
  for (const k of kept) {
    if (multi) jobBytes += Buffer.byteLength(fileHeader(k.name) + '\n');
    for (const it of k.items) jobBytes += Buffer.byteLength(it.text + '\n');
  }
  if (jobBytes > config.max_job_bytes) throw jobTooLarge(jobBytes, config.max_job_bytes);

  return {
    mode,
    task,
    system: mode === 'grep' ? '' : systemPrompt(mode, { markers: kept.some((k) => k.items.some((it) => it.kind === 'marker')) }),
    schema,
    multi,
    kept,
    sources,
    pages,
    places,
    folds,
    warnings,
    jobBytes,
    masks: masker.counts,
    taskMasks: taskMasker.counts,
    skipped,
    empty,
    sourceCopies: blocks
      .filter((b) => b.keep)
      .map((b) => ({
        name: b.name,
        kind: b.file.url ? 'url' : 'file',
        path: b.file.real,
        meta: b.read.meta,
        format: b.read.format,
        encoding: b.encoding,
        ...(b.encodingNote ? { encodingNote: b.encodingNote } : {}),
        bytes: b.bytes,
        sha256: b.read.sha256,
        ...(b.all ? { lines: b.all } : { numbered: b.nums.map((n) => [n, b.masked.get(n - 1)]), linesTotal: b.total }),
        markers: b.read.markers,
        pageStarts: b.read.pageStarts,
        sections: b.read.sections,
      })),
    files: blocks.map((b) => ({
      name: b.name,
      ...(b.file.url ? { url: b.read.meta.url, final_url: b.read.meta.final_url, host: new URL(b.file.url).host } : { path: b.file.real }),
      bytes: b.bytes,
      format: b.read.format,
      encoding: b.encoding,
      ...(b.encodingNote ? { encoding_note: b.encodingNote } : {}),
      lines_total: b.total,
      lines_sent: b.nums.length,
      ...(b.folds.size ? { lines_folded: foldedLines(b.folds), runs_folded: b.folds.size } : {}),
      ...(b.matches !== undefined ? { matches: b.matches } : {}),
      ...(b.read.pageStarts ? { pages: b.read.pageStarts.length, page_starts: b.read.pageStarts } : {}),
    })),
    filters: {
      range: files.length === 1 && files[0].range ? files[0].range : null,
      time: timeOpts ? { since: args.time.since ?? null, until: args.time.until ?? null, tz: timeOpts.tz } : null,
      grep: args.grep ? { pattern: args.grep.pattern, context: args.grep.context ?? 3, ignore_case: Boolean(args.grep.ignore_case) } : null,
      collapse: args.collapse ? { lines: blocks.reduce((s, b) => s + foldedLines(b.folds), 0), runs: blocks.reduce((s, b) => s + b.folds.size, 0) } : null,
    },
  };
}

// 5b. chunks for a given context and, when the endpoints set one, max prompt size.
// Throws InputError when the context is too small.
export function chunkInput(input, contextTokens, maxPrompt = null, maxExtractChunkBytes = DEFAULT_EXTRACT_CHUNK_BYTES) {
  const fixed = estimateTokens(input.system) + estimateTokens(userMessage('', input.task));
  const share = Math.floor(contextTokens * CONTEXT_SHARE);
  const limit = maxPrompt ? Math.min(share, maxPrompt) : share;
  const budget = limit - fixed;
  if (budget < MIN_BUDGET) {
    const what = maxPrompt && maxPrompt < share ? `max_prompt_tokens ${maxPrompt}` : `40% of ${contextTokens} tokens`;
    throw new InputError(`context too small: ${what} leaves ~${budget} for input after the prompt and task`);
  }
  const maxBytes = input.mode === 'extract' ? maxExtractChunkBytes : undefined;
  const chunks = chunkBlocks(input.kept, { budget, multi: input.multi, maxBytes }).map((c) => ({
    ...c,
    user: userMessage(c.text, input.task),
  }));
  for (const c of chunks) c.promptTokens = estimateTokens(input.system) + estimateTokens(c.user);
  return { chunks, budget, maxBytes };
}

/**
 * Pick the first id of the choice that is not blocked by the account, has a ZDR
 * endpoint, is within the price cap and fits the chunks; the rest of the usable ids
 * are runtime fallbacks. Blocked ids are skipped without a model call. `account`: Set
 * of allowed ids, or null when unknown.
 */
export function planJob(input, choice, { zdr, config, requested, account = null, hint = choice.hint }) {
  const screened = screenIds(choice.ids, zdr, config, account);
  const extra = [];
  const unusable = new Map(screened.filter((s) => !s.ok).map(({ id, reason }) => [id, reason]));
  const usable = [];
  for (const s of screened.filter((x) => x.ok)) {
    let chunked;
    try {
      chunked = chunkInput(input, s.context, s.facts.maxPrompt, config.max_extract_chunk_bytes);
    } catch (e) {
      if (!(e instanceof InputError)) throw e;
      unusable.set(s.id, `context too small (${s.context} tokens: ${e.message})`);
      extra.push(`${s.id}: ${unusable.get(s.id)}`);
      continue;
    }
    const promptMax = chunked.chunks.reduce((max, chunk) => Math.max(max, chunk.promptTokens), 0);
    const maxTokens = capMaxTokens(requested, s.facts, s.context, promptMax);
    if (maxTokens < 1) {
      unusable.set(s.id, `context too small (${s.context} tokens, prompt ~${promptMax})`);
      extra.push(`${s.id}: ${unusable.get(s.id)}`);
      continue;
    }
    usable.push({ ...s, ...chunked, maxTokens });
  }
  if (usable.length === 0) throw noUsableModel(choice.label, screened, extra, hint);
  const [primary, ...fallbacks] = usable;
  for (const cand of fallbacks) {
    const skipped = primary.chunks.filter((chunk) => !chunkOutputLimit(cand, chunk, requested)).length;
    if (skipped) unusable.set(cand.id, `context or prompt limit too small for ${skipped}/${primary.chunks.length} planned chunks`);
  }
  const unusableIds = choice.ids.filter((id) => unusable.has(id)).map((id) => ({ id, reason: unusable.get(id) }));
  return { primary, fallbacks, chunks: primary.chunks, budget: primary.budget, maxBytes: primary.maxBytes, unusableIds };
}

function chunkOutputLimit(cand, chunk, requested, fixed) {
  const maxTokens = fixed ?? capMaxTokens(requested, cand.facts, cand.context, chunk.promptTokens);
  if (maxTokens < 1 || chunk.promptTokens + maxTokens > cand.context) return 0;
  if (cand.facts.maxPrompt && chunk.promptTokens > cand.facts.maxPrompt) return 0;
  return maxTokens;
}

function unavailableLines(plan) {
  return (plan.unusableIds ?? []).map(({ id, reason }) => `model skipped: ${id}: ${reason}`);
}

function plannedPrimaryLine(choice, plan) {
  if (!plan.primary || choice.ids[0] === plan.primary.id) return [];
  return [`planned primary: ${plan.primary.id}`];
}

// ---- cost estimate ----

/**
 * The cost estimate of a planned job on its primary model, before any call. Input
 * tokens: UTF-8 bytes / 3 of the system prompt, the task and each chunk
 * (estimateTokens). Prices: the model's ZDR endpoints within the price cap.
 * low: the input at the cheapest prompt price, no output.
 * expected: mean input, completion and request prices. Extract estimates completion
 * from the kept bytes before chunking; other modes use max_completion_tokens.
 * high: what the daily budget reserves for every chunk: the input at the highest prompt
 * price and max_completion_tokens at the highest completion price (both within the
 * cap), plus the per-request price. Re-split chunks and fallback models are not in it.
 * `plan`: planJob's answer, or chunkInput's when no model is known (`cap` then bounds
 * `high`; low and expected stay unknown, and without a cap so does high).
 */
export function estimateJob(input, plan, { cap = null, maxTokens } = {}) {
  const tokens = plan.chunks.reduce((s, c) => s + c.promptTokens, 0);
  const base = { kept_bytes: input.jobBytes, input_tokens: tokens, chunks: plan.chunks.length, model: null, low: null, expected: null, high: null, max_completion_tokens: maxTokens ?? null };
  const p = plan.primary;
  if (!p) {
    if (!cap || !maxTokens) return base;
    const high = plan.chunks.reduce((s, c) => s + (c.promptTokens * cap.in + maxTokens * cap.out) / 1e6, 0);
    return { ...base, high, within_cap: true };
  }
  const usable = cap ? p.facts.prices.filter((x) => fitsCap({ prices: [x] }, cap)) : p.facts.prices;
  const mean = (f) => usable.reduce((s, x) => s + f(x), 0) / usable.length;
  const lowIn = Math.min(...usable.map((x) => x.in));
  const meanIn = mean((x) => x.in);
  const meanOut = mean((x) => x.out);
  const meanReq = mean((x) => x.req ?? 0);
  const low = (tokens * lowIn) / 1e6;
  const completionLimit = plan.chunks.length * p.maxTokens;
  const extract = input.mode === 'extract';
  const expectedOutput = extract
    ? Math.min(completionLimit, Math.max(Math.ceil(input.jobBytes / 50), Math.min(Math.ceil(input.jobBytes / 3), 2000)))
    : completionLimit;
  const expected = (tokens * meanIn + expectedOutput * meanOut) / 1e6 + plan.chunks.length * meanReq;
  const high = plan.chunks.reduce((s, c) => s + worstCaseCost(p.pricing, c.promptTokens, p.maxTokens), 0);
  return {
    ...base, model: p.id, low, expected, high, max_completion_tokens: p.maxTokens,
    ...(extract ? { expected_completion_tokens: expectedOutput } : {}),
    ...(cap ? { within_cap: true } : {}),
  };
}

export const ESTIMATE_METHOD =
  'input tokens = UTF-8 bytes / 3 of system prompt, task and chunk; prices of the ZDR endpoints within the price cap; low = input at the cheapest prompt price, no output; expected = mean prompt, completion and per-request prices. For extract, output is 6% of the kept tokens before chunking, with a floor of the smaller of the kept tokens and 2000, capped at max_completion_tokens times chunks. Other modes use max_completion_tokens per chunk. High uses the highest prices and the full output allowance for the primary plan; confirm_over_usd is compared with expected (with high when expected is unknown)';

export function usd(v) {
  if (v === null || v === undefined) return '?';
  if (v > 0 && v < 0.0001) return '<$0.0001';
  return `$${v < 1 ? v.toFixed(4) : v.toFixed(2)}`;
}

/** "est. cost low $0.0012 / expected $0.0100 / high $0.0400 on vendor/m; 3 chunks, …" or why it is unknown. */
export function estimateText(e) {
  const what = `${e.chunks} chunk${e.chunks === 1 ? '' : 's'}, ~${e.input_tokens} input tokens, ${e.kept_bytes} kept bytes`;
  if (e.high === null) return `est. cost: unknown (no prices for the model); ${what}`;
  const on = e.model ? ` on ${e.model}` : ' (no model picked yet; within the price cap)';
  if (e.low === null || e.expected === null || e.expected === undefined) return `est. cost up to ${usd(e.high)}${on}; ${what}`;
  const extract = e.expected_completion_tokens === undefined ? '' : '; expected assumes output of about 6% of kept text (small-input floor up to 2000 tokens); asking for most lines can cost up to high';
  return `est. cost low ${usd(e.low)} / expected ${usd(e.expected)} / high ${usd(e.high)}${on}; ${what}${extract}`;
}

// The figure compared with confirm_over_usd: the expected cost, or the upper estimate
// when no expected cost is known. { value, name } or null.
function confirmBasis(e) {
  if (e.expected !== null && e.expected !== undefined) return { value: e.expected, name: 'expected cost' };
  if (e.high !== null && e.high !== undefined) return { value: e.high, name: 'upper estimate' };
  return null;
}

// The basis that is over `limit`, or null.
function overConfirm(estimate, limit) {
  if (limit === null || limit === undefined) return null;
  const b = confirmBasis(estimate);
  return b && b.value > limit ? b : null;
}

/**
 * A job whose expected cost is over confirm_over_usd, without confirm: true, is refused
 * before any model call with the estimate and the retry.
 */
function confirmOrRefuse(args, estimate, config) {
  const limit = config.confirm_over_usd;
  const over = args.confirm ? null : overConfirm(estimate, limit);
  if (!over) return;
  throw new InputError(
    `confirm needed: ${estimateText(estimate)}; the ${over.name} is over confirm_over_usd ${usd(limit)}. To run it, call eyes_run again with the same arguments plus "confirm": true; to make it cheaper, narrow the input with grep, time, a #L range or collapse: true`,
    { reason: 'confirm needed' },
  );
}

// ---- model calls ----

function clientTimedOut(e) {
  return e?.status === 0 && e.errorType === 'timeout';
}

function isRetryable(e) {
  return e.status === 0 || e.status === 408 || e.status === 429 || e.status >= 500;
}

function tryNextId(e) {
  return isRetryable(e) || e.status === 404 || (e.status === 400 && e.errorType === 'context_length_exceeded');
}

function backoffMs(attempt, retryAfter) {
  if (retryAfter !== null && retryAfter !== undefined) return Math.min(retryAfter, 30) * 1000;
  return 1000 * 3 ** attempt; // 1 s, 3 s
}

function contentText(message) {
  const c = message?.content;
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) return c.map((p) => (typeof p === 'string' ? p : (p?.text ?? ''))).join('');
  return '';
}

// Real cost from usage.cost; when it is missing, an estimate from the token counts.
function actualCost(res, facts) {
  const c = res?.usage?.cost;
  if (typeof c === 'number' && Number.isFinite(c) && c >= 0) return { cost: c, estimated: false };
  const pin = res?.usage?.prompt_tokens ?? 0;
  const pout = res?.usage?.completion_tokens ?? 0;
  return { cost: (pin * facts.priceIn + pout * facts.priceOut) / 1e6 + (facts.priceRequest ?? 0), estimated: true };
}

// The daily budget refusal names where daily_budget_usd is set and how to change it;
// other budget refusals (the bench's --max-usd) pass as they are.
function reserveOrExplain(ledger, amount, budget, hint) {
  try {
    return ledger.reserve(amount, budget);
  } catch (e) {
    if (e instanceof BudgetError && e.daily && hint) throw new BudgetError(`${e.message}; ${hint}`, { daily: true });
    throw e;
  }
}

// A failed attempt may have reached the provider (network error, timeout, cancel in
// flight, 5xx) and may be billed for the prompt; a 4xx was refused before inference.
function mayHaveReachedProvider(e) {
  return e.status === 0 || e.status >= 500;
}

/**
 * One chunk: the primary id with retries, then each fallback id that fits.
 * The response `reasoning` field is ignored — never stored or checked.
 */
async function runChunk(chunk, plan, run) {
  const { or, ledger, config, choice, input, requested, sleep, signal } = run;
  const retries = run.limits?.retries ?? RETRIES;
  const timeoutMs = run.limits?.timeoutMs ?? config.timeout_s * 1000;
  const candidates = [plan.primary, ...plan.fallbacks];
  let lastErr = null;
  let failedCost = 0;
  const tried = [];
  const failures = new Map(); // id → the last error OpenRouter answered for it
  for (const cand of candidates) {
    if (clientTimedOut(failures.get(cand.id))) continue;
    const maxTokens = chunkOutputLimit(cand, chunk, requested, cand === plan.primary ? plan.primary.maxTokens : undefined);
    if (!maxTokens) continue;
    tried.push(cand.id);
    const body = buildRequestBody({ modelId: cand.id, params: choice.params, system: input.system, user: chunk.user, maxTokens, maxPrice: maxPriceOf(config.max_price_usd_per_mtok), providerSort: run.providerSort });
    for (let attempt = 0; attempt <= retries; attempt++) {
      if (signal?.aborted) throw new ApiError('cancelled', { status: 0, errorType: 'cancelled' });
      const handle = reserveOrExplain(ledger, worstCaseCost(cand.pricing, chunk.promptTokens, maxTokens), config.daily_budget_usd, run.budgetHint);
      const t0 = Date.now();
      let res;
      try {
        res = await or.chat(body, { signal, timeoutMs });
      } catch (e) {
        const est = e instanceof ApiError && mayHaveReachedProvider(e) ? promptCost(cand.pricing, chunk.promptTokens) : 0;
        ledger.settle(handle, est);
        if (est > 0) {
          failedCost += est;
          run.extra.cost += est;
          run.extra.attempts++;
          addBilling(run.failedBilling, { model: cand.id, provider: null, type: 'failed attempt estimate', cost: est });
        }
        if (!(e instanceof ApiError) || e.errorType === 'cancelled') throw e;
        lastErr = e;
        failures.set(cand.id, e);
        if (clientTimedOut(e)) break;
        if (isRetryable(e) && attempt < retries) {
          await sleep(backoffMs(attempt, e.retryAfter));
          continue;
        }
        if (tryNextId(e)) break;
        throw e;
      }
      const { cost, estimated } = actualCost(res, cand.pricing);
      ledger.settle(handle, cost);
      if (estimated) run.extra.estimated = true;
      const choice0 = res.choices?.[0] ?? {};
      return {
        requested_id: cand.id,
        model: typeof res.model === 'string' ? res.model : cand.id,
        // The upstream provider OpenRouter routed to, when the response names it.
        provider: typeof res.provider === 'string' && res.provider.trim() ? res.provider : null,
        text: contentText(choice0.message),
        finish_reason: choice0.finish_reason ?? null,
        truncated: choice0.finish_reason === 'length',
        tokens_in: res.usage?.prompt_tokens ?? 0,
        tokens_out: res.usage?.completion_tokens ?? 0,
        cost,
        cost_estimated: estimated,
        failed_cost: failedCost,
        ms: Date.now() - t0,
        attempts: attempt + 1,
      };
    }
  }
  if (lastErr) {
    const each = [...failures].map(([id, e]) => `${id}: ${chatFailureText(e, config.max_price_usd_per_mtok)}`).join('; ');
    const timeoutHint = [...failures.values()].some(clientTimedOut)
      ? ' - Reduce max_extract_chunk_bytes for extract, narrow the input with grep or time, or increase timeout_s.'
      : '';
    throw new ApiError(`all ids failed (${tried.join(', ')}): ${each}${timeoutHint}${choice.hint ? ` - ${choice.hint}` : ''}`, { status: lastErr.status, errorType: lastErr.errorType });
  }
  throw new InputError(`no id of ${choice.label} fits chunk ${chunk.index}`);
}

// OpenRouter answers 404 "No endpoints found that satisfy the max price" when no
// endpoint is within provider.max_price at call time. Prices can rise after the ZDR
// list was read (it is cached for hours), so the screening passed and the call did not.
export const MAX_PRICE_REFUSAL_RE = /satisfy the max price/i;

export function chatFailureText(e, cap) {
  if (cap && e.status === 404 && MAX_PRICE_REFUSAL_RE.test(e.message)) {
    return `no ZDR endpoint within the price cap ${capText(cap)} at call time (OpenRouter: ${e.message})`;
  }
  return e.message;
}

// Run chunks with at most `limit` in flight. After the first failure or a cancel no new
// chunk starts; calls already in flight finish (they may be billed) and are accounted.
async function pool(items, limit, fn, { signal, onDone } = {}) {
  const results = new Array(items.length).fill(null);
  let next = 0;
  let failure = null;
  async function lane() {
    while (failure === null && !signal?.aborted && next < items.length) {
      const i = next++;
      try {
        results[i] = await fn(items[i], i);
        onDone?.();
      } catch (e) {
        failure ??= e;
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, lane));
  return { results, failure };
}

export function spanText(span) {
  const { from, to } = span;
  return from.name === to.name ? `${from.name}:L${from.n}–L${to.n}` : `${from.name}:L${from.n}–${to.name}:L${to.n}`;
}

export function previewLines(text) {
  const lines = text.replace(/\n$/, '').split('\n');
  const shown = lines.slice(0, PREVIEW_LINES).map((l) => neutralize(l.length > PREVIEW_WIDTH ? `${l.slice(0, PREVIEW_WIDTH)}…` : l));
  return { total: text === '' ? 0 : lines.length, shown };
}

function commonLines(input) {
  const lines = [];
  if (input.empty.length) lines.push(`no lines after filters: ${input.empty.slice(0, 10).join(', ')}${input.empty.length > 10 ? ` (+${input.empty.length - 10})` : ''}`);
  if (input.skipped.length) {
    lines.push(`skipped: ${input.skipped.length}`);
    for (const s of input.skipped.slice(0, 10)) lines.push(`  ${s.path} (${s.reason})`);
    if (input.skipped.length > 10) lines.push(`  … +${input.skipped.length - 10} more (see check.json)`);
  }
  for (const w of input.warnings.slice(0, 10)) lines.push(w);
  if (input.warnings.length > 10) lines.push(`… +${input.warnings.length - 10} more warnings (see check.json)`);
  // Text not read as UTF-8 by default: the charset used and why.
  for (const f of input.files.filter((x) => x.encoding_note)) lines.push(`charset: ${input.multi ? `${f.name}: ` : ''}${f.encoding} (${f.encoding_note})`);
  lines.push(`masks: ${countsText(input.masks)}; in task: ${countsText(input.taskMasks)}`);
  const f = input.filters;
  if (f.range) lines.push(`range: L${f.range.start}-L${f.range.end}`);
  if (f.time) lines.push(`time: ${f.time.since ?? '…'} → ${f.time.until ?? '…'} (${f.time.tz})`);
  if (f.grep) lines.push(`grep: /${f.grep.pattern}/${f.grep.ignore_case ? 'i' : ''} ±${f.grep.context}`);
  if (f.collapse) lines.push(`collapse: ${f.collapse.lines} lines folded into ${f.collapse.runs}`);
  return lines;
}

function dryRunHeader(id, input, plan, choice, modelId, contextNote, maxTokens, modelLine, capLine, estimate, confirmOver) {
  const lines = [];
  lines.push('eyes_run DRY RUN: nothing was sent to a model');
  lines.push(`result: ${id} (exact request bodies; read with eyes_result)`);
  lines.push(modelLine ?? `model: ${choice.label} -> ${modelId}`);
  lines.push(...(modelLine ? plannedPrimaryLine(choice, plan) : []), ...(choice.notes ?? []), ...unavailableLines(plan));
  if (capLine) lines.push(capLine);
  lines.push(`mode: ${input.mode}`);
  lines.push(`files: ${input.files.length}, lines sent: ${input.files.reduce((s, f) => s + f.lines_sent, 0)}, input bytes: ${input.jobBytes}`);
  const est = plan.chunks.reduce((s, c) => s + c.promptTokens, 0);
  const bytes = plan.maxBytes === undefined ? '' : `, extract target ${plan.maxBytes} B each`;
  lines.push(`chunks: ${plan.chunks.length}, input budget ~${plan.budget} tokens each (${contextNote})${bytes}, est. prompt ~${est} tokens`);
  lines.push(`max_completion_tokens: ${maxTokens} per chunk`);
  const over = overConfirm(estimate, confirmOver);
  // Without an expected cost the real run is compared once the model is known.
  const needs = over?.name === 'expected cost' ? 'needs' : 'may need';
  lines.push(`${estimateText(estimate)}${over ? `; ${over.name} over confirm_over_usd ${usd(confirmOver)}: the real run ${needs} "confirm": true` : ''}`);
  lines.push(...commonLines(input));
  return clip(lines.join('\n'));
}

export function emptyOutputHint(chunkIndex) {
  return `chunk ${chunkIndex}: empty output, max_completion_tokens spent on reasoning - set params.reasoning.effort "none" for this alias or raise max_tokens`;
}

export function costNote(rec) {
  if (!rec.cost_estimated) return '';
  const parts = [];
  if (rec.failed_attempts) parts.push(`${rec.failed_attempts} failed attempt(s) at prompt cost`);
  if (rec.usage_cost_missing) parts.push('usage.cost missing');
  return ` (estimated: ${parts.join(', ') || 'partly'})`;
}

function runHeader(id, { input, choice, rec, outs, checks, text, status, error, hints, resplit = 0, exported, exportError, aroundUnavailable, plan, capLine = null }) {
  const done = outs.filter(Boolean);
  const lines = [];
  lines.push(`eyes_run result: ${id}${status === 'done' ? '' : ` - ${status.toUpperCase()}`}`);
  if (error) lines.push(`error: ${error}`);
  if (aroundUnavailable) lines.push('warning: lines around quotes were not saved');
  if (exported?.length) lines.push(`export: ${exported.join(', ')}`);
  if (exportError) lines.push(`export failed: ${exportError}`);
  const used = [...new Set(done.map((o) => o.model))];
  if (choice.modelLine) {
    // The picked models: the line as it was decided (pinned, picked, re-picked); the
    // ids used follow on their own line when they are not just the first one.
    lines.push(choice.modelLine);
    lines.push(...plannedPrimaryLine(choice, plan));
    if (used.length && (used.length > 1 || used[0] !== rec.primary)) lines.push(`used: ${used.join(', ')}`);
    for (const n of choice.notes ?? []) lines.push(n);
  } else {
    lines.push(`model: ${choice.label} -> ${rec.primary}${used.length ? ` (used: ${used.join(', ')})` : ''}`);
  }
  lines.push(...unavailableLines(plan));
  if (plan.accountNote) lines.push(plan.accountNote);
  if (capLine) lines.push(capLine);
  lines.push(`mode: ${input.mode}; files: ${input.files.length}; chunks: ${done.length}/${outs.length}`);
  lines.push(`tokens in ${rec.tokens_in} / out ${rec.tokens_out}; cost $${rec.cost.toFixed(6)}${costNote(rec)}; ${rec.ms} ms`);
  const truncated = outs.map((o, i) => (o?.truncated ? i + 1 : null)).filter(Boolean);
  if (resplit) lines.push(`re-split after truncation: ${resplit} chunk(s)`);
  if (truncated.length) lines.push(`TRUNCATED chunks (finish_reason length): ${truncated.join(', ')}`);
  const other = outs.map((o, i) => (o?.finish_reason && !['stop', 'length'].includes(o.finish_reason) ? `${i + 1}:${o.finish_reason}` : null)).filter(Boolean);
  if (other.length) lines.push(`finish_reason: ${other.join(', ')}`);
  for (const h of hints) if (h) lines.push(h);
  if (checks) {
    const schema = checks.mode === 'schema';
    lines.push(schema ? schemaSummaryLine(checks.summary) : summaryLine(checks));
    if (checks.summary.chunks_no_match) lines.push(`chunks with no match: ${checks.summary.chunks_no_match}`);
    if (checks.repeatedChunks?.length) lines.push(`chunks repeated themselves: ${checks.repeatedChunks.join(', ')}; lines may be missing`);
    const bad = schema ? checks.items.filter((it) => SCHEMA_PROBLEMS.has(it.status)) : badItems(checks);
    for (const it of bad.slice(0, 10)) lines.push(`  ${describeItem(it)}`);
    if (bad.length > 10) lines.push(`  … +${bad.length - 10} more (eyes_result check: true)`);
  }
  lines.push(...commonLines(input));
  const { total, shown } = previewLines(text);
  lines.push(`result lines: ${total}${total > shown.length ? ` (first ${shown.length} below; more via eyes_result)` : ''}`);
  const head = clip(lines.join('\n'), HEADER_MAX - 600);
  let preview = `${FRAME_OPEN}\n${shown.join('\n')}\n${FRAME_CLOSE}`;
  const room = HEADER_MAX - Buffer.byteLength(head) - 1;
  if (Buffer.byteLength(preview) > room) {
    const inner = Buffer.from(shown.join('\n'))
      .subarray(0, Math.max(0, room - FRAME_OPEN.length - FRAME_CLOSE.length - 20))
      .toString('utf8')
      .replace(/�$/, '');
    preview = `${FRAME_OPEN}\n${inner}\n…\n${FRAME_CLOSE}`;
  }
  return `${head}\n${preview}`;
}

function stateDirOf(ctx) {
  return ctx.stateDir?.path ?? ctx.stateDir ?? path.dirname(ctx.resultsDir);
}

function failureText(e) {
  if (e instanceof BudgetError || e instanceof ApiError || e instanceof InputError) return e.message;
  return `internal error: ${e?.message ?? e}`;
}

// Per-mode requirements the input schema cannot express.
function checkModeArgs(args) {
  if (args.mode === 'grep') {
    if (!args.grep) throw new InputError('mode grep needs "grep": {"pattern": "…"}');
    if (args.dry_run) throw new InputError('dry_run is not used with mode grep (it calls no model)');
    if (args.schema !== undefined) throw new InputError('"schema" is used only with mode schema');
    return;
  }
  if (args.mode === 'schema') {
    if (args.schema === undefined) throw new InputError('mode schema needs "schema": {"field": "description", …}');
    return;
  }
  if (args.schema !== undefined) throw new InputError('"schema" is used only with mode schema');
  if (args.task === undefined) throw new InputError(`mode ${args.mode} needs "task"`);
}

// Probe id for lexical export checks before the real id exists.
const PROBE_ID = '2000-01-01_000000-extract-000000';

// ---- eyes_run ----

export async function eyesRun(args, ctx, deps = {}) {
  const { config } = ctx;
  const platform = deps.platform ?? process.platform;
  const nowFn = deps.now ?? (() => Date.now());
  checkModeArgs(args);
  // grep: no model, no OpenRouter call, no key, no budget.
  if (args.mode === 'grep') return grepRun(args, ctx, { ...deps, platform, nowFn });
  const keyInfo = keyFor(ctx, deps);
  const key = keyInfo.key;
  if (args.dry_run && args.export_to !== undefined) throw new InputError('export_to is not used with dry_run (the request bodies stay in the results store)');
  if (args.dry_run && args.async) throw new InputError('async is not used with dry_run');
  if (args.export_to !== undefined) await planExport({ config, exportTo: args.export_to, id: PROBE_ID, platform });
  if (!args.dry_run && !key) throw new InputError(chatSignInAllowed(ctx) ? await signInText(ctx, deps) : noKeyText());

  const auto = usesAuto(args.model, args.mode, config);
  const named = auto ? null : resolveModelChoice(args.model, args.mode, config);
  const requested = args.max_tokens ?? DEFAULT_MAX_TOKENS[args.mode];
  const or = new OpenRouter({ key, fetch: deps.fetch ?? globalThis.fetch, now: nowFn });
  const input = await prepareInput(args, { config, platform, now: nowFn(), urlDeps: deps.url, rootsHint: (dir) => rootsAction(ctx, undefined, dir), remote: Boolean(ctx.remote) });

  // Live facts: the public ZDR list and, for a real run, the models the account allows
  // (guardrails, privacy settings). In dry_run the ZDR list is the only network call.
  let zdr = null;
  let zdrError = null;
  const [, account] = await Promise.all([
    or.zdrEndpoints().then(
      (list) => {
        zdr = summarizeZdr(list);
      },
      (e) => {
        if (!(e instanceof ApiError)) throw e;
        zdrError = e.message;
      },
    ),
    args.dry_run ? null : loadAccount(or),
  ]);

  if (args.dry_run) {
    if (!auto) return dryRun(args, ctx, { input, choice: named, requested, zdr, zdrError });
    // Never probes, never picks, never touches the pin.
    const peek = peekAuto({ stateDir: stateDirOf(ctx), config, zdr });
    return dryRun(args, { ...ctx, config: peek.config }, { input, choice: peek.choice, requested, zdr, zdrError, modelLine: peek.modelLine, pinNotes: peek.notes, pinSkipped: peek.skipped });
  }
  if (account?.status === 401 && keyInfo.source === 'file') throw new InputError(await refusedKeyText(ctx, deps, account.error));
  if (!zdr) throw new InputError(`cannot resolve a model: the ZDR endpoint list is unavailable (${zdrError})`);

  const ledger = deps.ledger ?? ledgerFor(stateDirOf(ctx));
  await ledger.ensure();
  let choice = named;
  let jobCtx = ctx;
  if (auto) {
    const stateDir = stateDirOf(ctx);
    const probeDeps = { ...deps, or, zdr, account, ledger, nowFn, platform };
    let a;
    try {
      a = await resolveAuto({
        stateDir,
        config,
        zdr,
        accountIds: account.ids,
        now: nowFn,
        pick: (seen) =>
          underPickLock(
            stateDir,
            seen,
            async () =>
              pickModels({
                zdr,
                // Without the account list the public text models stand in for it.
                allowed: account.list ?? (await or.textModels()),
                accountKnown: Boolean(account.ids),
                cap: capFor(config),
                now: nowFn,
                runProbe: (id) => runProbe(id, ctx, probeDeps),
              }),
            { sleep: deps.lockSleep, now: nowFn },
          ),
      });
    } catch (e) {
      if (e instanceof ApiError) throw new InputError(`cannot pick a model: ${e.message}`);
      throw e;
    }
    choice = { ...a.choice, modelLine: a.modelLine, notes: a.notes, pinSkipped: a.skipped, hint: PICK_HINT };
    jobCtx = { ...ctx, config: a.config };
  }

  const res = await runPrepared({ args, ctx: jobCtx, input, choice, zdr, account, ledger, or, deps, nowFn, platform, requested, tool: 'eyes_run' });
  if (res.async) return res;
  if (res.status !== 'done') {
    const spent = res.rec.cost > 0 ? `; spent $${res.rec.cost.toFixed(6)}${costNote(res.rec)}` : '';
    const again = res.rec.error === 'http_401' && keyInfo.source === 'file' ? `\n\n${await refusedKeyText(ctx, deps)}` : '';
    throw new InputError(
      `${res.error} - result ${res.id} saved as ${res.status} with ${res.outs.length}/${res.rec.chunks} chunk(s)${spent}; read it with eyes_result${again}`,
      { jobCost: res.rec.cost },
    );
  }
  return res;
}

/**
 * Plan, start and (unless async) finish one model job on prepared input. Returns the
 * finished job (done or not) or, for async, the started-job answer. `tool` goes into
 * the usage log: "eyes_run", or "probe" for the probe of the model pick.
 */
async function runPrepared({ args, ctx, input, choice, zdr, account, ledger, or, deps, nowFn, platform, requested, tool, limits = null }) {
  const { config, resultsDir } = ctx;
  const plan = planJob(input, choice, { zdr, config, requested, account: account.ids });
  if (tool === 'eyes_run') confirmOrRefuse(args, estimateJob(input, plan, { cap: config.max_price_usd_per_mtok }), config);
  plan.accountNote = account.error ? `account availability: unknown (${account.error})` : null;
  const chunks = plan.chunks.map((c, i) => ({ ...c, index: i + 1 }));
  const modelLine = choice.modelLine ?? `model: ${choice.label} -> ${plan.primary.id}`;
  const unusable_ids = [...(choice.pinSkipped ?? []), ...plan.unusableIds];
  const modelNotes = [...(choice.modelLine ? plannedPrimaryLine(choice, plan) : []), ...(choice.notes ?? []), ...unavailableLines(plan)];

  const created = new Date(nowFn()).toISOString();
  const id = await allocateResult(
    resultsDir,
    args.mode,
    (rid) => ({
      id: rid,
      status: 'running',
      kind: 'run',
      mode: args.mode,
      created,
      alias: choice.alias,
      primary: plan.primary.id,
      async: Boolean(args.async),
      unusable_ids,
      header: [`eyes_run running: ${rid}`, modelLine, ...modelNotes, `mode: ${args.mode}; files: ${input.files.length}; chunks: ${chunks.length}`].join('\n'),
    }),
    new Date(nowFn()),
  );
  await writeSources(resultsDir, id, input.sourceCopies);

  const controller = new AbortController();
  if (deps.signal) {
    if (deps.signal.aborted) controller.abort();
    else deps.signal.addEventListener('abort', () => controller.abort(), { once: true });
  }
  const job = { controller, progress: { done: 0, total: chunks.length } };
  const run = {
    extra: { cost: 0, attempts: 0, estimated: false },
    failedBilling: new Map(),
    providerSort: deps.providerSort,
    or,
    ledger,
    config,
    choice,
    input,
    requested,
    sleep: deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))),
    budgetHint: budgetAction(ctx),
    limits,
    signal: controller.signal,
  };
  job.promise = execute({ id, args, ctx, input, choice, plan, run, chunks, job, created, nowFn, platform, tool }).finally(() => running.delete(id));
  running.set(id, job);

  if (args.async) {
    job.promise.catch((e) => console.error(`cheap-eyes: async job ${id}: ${e?.stack ?? e}`));
    return {
      id,
      async: true,
      header: [
        `eyes_run started (async): ${id}`,
        `${modelLine}; mode: ${args.mode}; files: ${input.files.length}; chunks: ${chunks.length}`,
        ...modelNotes,
        ...(noCapLine(config) ? [noCapLine(config)] : []),
        `poll: eyes_result {"id": "${id}"}; cancel: eyes_result {"id": "${id}", "cancel": true}`,
      ].join('\n'),
    };
  }
  return job.promise;
}

/**
 * `cheap-eyes models --pick`: pick again now, whether or not a pin exists, under the
 * same lock as a job. Returns { pin, picked, cands, notes, account }; throws InputError
 * (with `probes` when any ran) when nothing passes.
 */
export async function pickAgain(ctx, deps = {}) {
  const { config } = ctx;
  const named = Object.keys(config.models);
  if (named.length) throw new InputError(`the settings name models (${named.join(', ')}): picked models are used only when the settings name none`);
  const { key } = keyFor(ctx, deps);
  if (!key) throw new InputError(noKeyText());
  const nowFn = deps.now ?? (() => Date.now());
  const platform = deps.platform ?? process.platform;
  const or = new OpenRouter({ key, fetch: deps.fetch ?? globalThis.fetch, now: nowFn });
  const [zdrList, account] = await Promise.all([or.zdrEndpoints(), loadAccount(or)]);
  const zdr = summarizeZdr(zdrList);
  const allowed = account.list ?? (await or.textModels());
  const cap = capFor(config);
  const stateDir = stateDirOf(ctx);
  const notes = [];
  const read = readPin(stateDir);
  if (read.error) {
    const aside = setAsidePin(stateDir, nowFn());
    notes.push(`the pin file could not be used (${read.error})${aside ? `; kept as ${aside}` : ''}`);
  }
  const ledger = deps.ledger ?? ledgerFor(stateDir);
  await ledger.ensure();
  const probeDeps = { ...deps, or, zdr, account, ledger, nowFn, platform };
  const got = await underPickLock(
    stateDir,
    read.pin?.picked_at ?? null,
    () => pickModels({ zdr, allowed, accountKnown: Boolean(account.ids), cap, now: nowFn, runProbe: (id) => runProbe(id, ctx, probeDeps) }),
    { sleep: deps.lockSleep, now: nowFn },
  );
  return { ...got, cands: pickCandidates(zdr, allowed, cap), notes, account };
}

/**
 * The probe of one candidate: the built-in log and task through the normal extract
 * pipeline (ZDR, reasoning effort "none", the cap for picked models, the daily budget,
 * the usage log with tool "probe"), but one call of at most 60 s without retries.
 * Returns { id, ok, reason, cost, ms } and passes it to `deps.onProbe` when given. A
 * daily budget refusal stops the pick instead of failing the next candidates the same way.
 */
export async function runProbe(id, ctx, deps) {
  const t0 = Date.now();
  const report = (r) => {
    const out = { ...r, ms: Date.now() - t0 };
    deps.onProbe?.(out);
    return out;
  };
  const { zdr, account, ledger, or, nowFn = () => Date.now(), platform = process.platform } = deps;
  const dir = path.join(stateDirOf(ctx), 'probe');
  await fsp.mkdir(dir, { recursive: true });
  const file = path.join(dir, PROBE_FILE);
  await fsp.writeFile(file, PROBE_TEXT);
  const config = {
    ...autoConfig(ctx.config),
    read_roots: [dir],
    write_roots: [],
    export_dir: undefined,
    models: {},
    defaults: {},
    allow_raw_model_ids: true,
    max_extract_chunk_bytes: DEFAULT_EXTRACT_CHUNK_BYTES,
  };
  const probeCtx = { ...ctx, config };
  const args = { mode: 'extract', task: PROBE_TASK, files: [file], max_tokens: PROBE_MAX_TOKENS };
  const choice = { alias: null, label: id, ids: [id], params: { reasoning: { effort: 'none' } } };
  let res;
  try {
    const input = await prepareInput(args, { config, platform, now: nowFn() });
    res = await runPrepared({ args, ctx: probeCtx, input, choice, zdr, account, ledger, or, deps, nowFn, platform, requested: PROBE_MAX_TOKENS, tool: 'probe', limits: { retries: 0, timeoutMs: deps.probeTimeoutMs ?? PROBE_TIMEOUT_MS, resplit: false } });
  } catch (e) {
    if (e instanceof InputError) return report({ id, ok: false, reason: e.message, cost: 0 });
    throw e;
  }
  if (res.rec.error === 'budget') throw new InputError(`picking stopped: ${res.error}`);
  const v = probeVerdict(res);
  return report({ id, ok: v.ok, reason: v.reason, cost: res.rec.cost });
}


// Chunks whose answer stopped on finish_reason "length" are split in two by lines and
// both halves run once; a half cut again stays truncated. The cut answers are dropped
// (their cost and tokens still count). Returns { chunks, outs, failure, dropped, resplit }.
async function resplitTruncated({ chunks, outs, failure, input, plan, run, config, job }) {
  if (failure || run.signal.aborted || run.limits?.resplit === false || !RESPLIT_MODES.has(input.mode)) return { chunks, outs, failure, dropped: [], resplit: 0 };
  const splits = [];
  outs.forEach((o, i) => {
    if (!o?.truncated || chunks[i].resplit_of) return;
    const halves = splitChunk(chunks[i], { multi: input.multi });
    if (halves) splits.push({ i, halves });
  });
  if (splits.length === 0) return { chunks, outs, failure, dropped: [], resplit: 0 };
  const halves = splits.flatMap(({ i, halves: hs }) =>
    hs.map((h, k) => {
      const user = userMessage(h.text, input.task);
      return { ...h, user, promptTokens: estimateTokens(input.system) + estimateTokens(user), index: `${i + 1}${'ab'[k]}`, resplit_of: i + 1 };
    }),
  );
  job.progress.total += halves.length;
  let r;
  try {
    r = await pool(halves, config.concurrency, (c) => runChunk(c, plan, run), { signal: run.signal, onDone: () => job.progress.done++ });
  } catch (e) {
    r = { results: halves.map(() => null), failure: e };
  }
  const nextChunks = [];
  const nextOuts = [];
  const dropped = [];
  chunks.forEach((c, i) => {
    const k = splits.findIndex((x) => x.i === i);
    if (k < 0) {
      nextChunks.push(c);
      nextOuts.push(outs[i]);
      return;
    }
    dropped.push(outs[i]);
    nextChunks.push(halves[2 * k], halves[2 * k + 1]);
    nextOuts.push(r.results[2 * k], r.results[2 * k + 1]);
  });
  return { chunks: nextChunks.map((c, n) => ({ ...c, index: n + 1 })), outs: nextOuts, failure: r.failure, dropped, resplit: splits.length };
}

async function execute({ id, args, ctx, input, choice, plan, run, chunks: firstChunks, job, created, nowFn, platform, tool = 'eyes_run' }) {
  const { config, resultsDir } = ctx;
  const t0 = nowFn();
  let results;
  let failure;
  try {
    ({ results, failure } = await pool(firstChunks, config.concurrency, (c) => runChunk(c, plan, run), {
      signal: run.signal,
      onDone: () => job.progress.done++,
    }));
  } catch (e) {
    results = firstChunks.map(() => null);
    failure = e;
  }
  const re = await resplitTruncated({ chunks: firstChunks, outs: results, failure, input, plan, run, config, job });
  const { chunks, outs, dropped, resplit } = re;
  failure = re.failure;
  const done = outs.filter(Boolean);
  const billed = [...done, ...dropped];
  const billing = new Map();
  for (const out of billed) addBilling(billing, { ...out, type: out.cost_estimated ? 'estimated' : 'measured' });
  const cancelled = run.signal.aborted;
  const status = cancelled ? 'cancelled' : failure ? 'failed' : 'done';
  const error = status === 'done' ? null : cancelled ? 'cancelled' : failureText(failure);

  const singleName = input.multi ? null : input.kept[0].name;
  const checks =
    args.mode === 'schema'
      ? checkSchemaJob({ schema: input.schema, outs, views: chunks.map((c) => chunkView(c, input.sources, singleName, input.pages, input.places, input.folds)) })
      : checkJob({ mode: args.mode, chunks, outs, sources: input.sources, pages: input.pages, places: input.places, folds: input.folds, singleName, spanText });
  const text = checks.text;
  const hints = outs.map((o, i) => (o && o.text.trim() === '' && o.finish_reason === 'length' ? emptyOutputHint(i + 1) : null));

  const rec = {
    ts: created,
    tool,
    mode: args.mode,
    alias: choice.alias,
    primary: plan.primary.id,
    models_used: [...new Set(billed.map((o) => o.model))],
    billing: [...billing.values(), ...run.failedBilling.values()],
    // A URL is logged by host and size only, never its path or query.
    files: input.files.map((f) => (f.host ? { name: f.host, bytes: f.bytes, url: true } : { name: f.name, bytes: f.bytes })),
    chunks: chunks.length,
    chunks_done: done.length,
    tokens_in: billed.reduce((s, o) => s + o.tokens_in, 0),
    tokens_out: billed.reduce((s, o) => s + o.tokens_out, 0),
    cost: billed.reduce((s, o) => s + o.cost, 0) + run.extra.cost,
    ...(resplit ? { resplit } : {}),
    cost_estimated: run.extra.attempts > 0 || run.extra.estimated,
    failed_attempts: run.extra.attempts,
    usage_cost_missing: run.extra.estimated,
    ms: nowFn() - t0,
    truncated: done.filter((o) => o.truncated).length,
    status,
    check: { mode: args.mode, ...checks.summary },
    result_id: id,
  };
  if (status !== 'done') rec.error = failure instanceof BudgetError ? 'budget' : cancelled ? 'cancelled' : (failure?.errorType ?? `http_${failure?.status ?? 0}`);

  let around = null;
  let aroundUnavailable = false;
  const meta = (header, exported, excerptIndex = null) => ({
    id,
    status,
    error,
    kind: 'run',
    mode: args.mode,
    created,
    finished: new Date(nowFn()).toISOString(),
    alias: choice.alias,
    primary: plan.primary.id,
    unusable_ids: [...(choice.pinSkipped ?? []), ...plan.unusableIds],
    models_used: rec.models_used,
    tokens_in: rec.tokens_in,
    tokens_out: rec.tokens_out,
    cost: rec.cost,
    cost_estimated: rec.cost_estimated,
    ms: rec.ms,
    files: input.files,
    skipped: input.skipped,
    warnings: input.warnings,
    empty: input.empty,
    filters: input.filters,
    masks: input.masks,
    task_masks: input.taskMasks,
    chunks: chunks.map((c, i) => ({
      index: c.index,
      ...(c.resplit_of ? { resplit_of: c.resplit_of } : {}),
      span: c.span,
      lines: c.lines,
      est_prompt_tokens: c.promptTokens,
      status: outs[i] ? 'done' : 'not finished',
      ...(outs[i]
        ? {
            model: outs[i].model,
            provider: outs[i].provider,
            finish_reason: outs[i].finish_reason,
            truncated: outs[i].truncated,
            tokens_in: outs[i].tokens_in,
            tokens_out: outs[i].tokens_out,
            cost: outs[i].cost,
            cost_estimated: outs[i].cost_estimated,
            failed_cost: outs[i].failed_cost,
            ms: outs[i].ms,
            attempts: outs[i].attempts,
          }
        : {}),
      ...(hints[i] ? { hint: hints[i] } : {}),
    })),
    checks,
    ...(excerptIndex ? { around: excerptIndex } : {}),
    ...(aroundUnavailable ? { around_unavailable: true } : {}),
    export: exported ?? null,
    header,
  });

  try {
    await writeResultText(resultsDir, id, text);
    if (args.mode === 'extract' && tool === 'eyes_run') {
      try {
        around = await writeAround(resultsDir, id, input, checks);
      } catch {
        aroundUnavailable = true;
      }
    }

    // Optional export, only for a finished job.
    let exported = null;
    let exportError = null;
    if (status === 'done' && (args.export_to !== undefined || config.export_dir)) {
      try {
        const t = await planExport({ config, exportTo: args.export_to, id, platform });
        if (t) {
          const plainHeader = runHeader(id, { input, choice, rec, outs, checks, text, status, error, hints, resplit, aroundUnavailable, plan, capLine: noCapLine(config) });
          exported = await writeExport({
            config,
            stateDir: stateDirOf(ctx),
            files: [
              { path: t.md, text },
              { path: t.check, text: JSON.stringify(meta(plainHeader, null), null, 2) + '\n' },
            ],
            overwrite: Boolean(args.overwrite),
            resultId: id,
            platform,
            now: nowFn(),
          });
        }
      } catch (e) {
        exportError = e instanceof InputError ? e.message : `internal error: ${e?.message ?? e}`;
      }
    }

    const header = runHeader(id, { input, choice, rec, outs, checks, text, status, error, hints, resplit, exported, exportError, aroundUnavailable, plan, capLine: noCapLine(config) });
    await writeCheck(resultsDir, id, meta(header, exported, around));
    return { id, header, text, outs: done, plan, input, status, error, checks, exported, exportError, rec };
  } finally {
    await appendUsage(stateDirOf(ctx), rec);
  }
}

// Context of a dry run of the picked models before anything is picked.
const UNPICKED_CONTEXT = 32000;

// `choice` null: picked models, nothing picked yet; the bodies carry model null and
// the chunks are sized with max_context or 32 000.
async function dryRun(args, ctx, { input, choice: given, requested, zdr, zdrError, modelLine = null, pinNotes, pinSkipped }) {
  const { config, resultsDir } = ctx;
  const choice = { ...(given ?? { alias: 'auto', label: 'auto', ids: [], params: { reasoning: { effort: 'none' } } }), notes: pinNotes };
  let plan;
  let modelId;
  let maxTokens;
  let contextNote;
  if (!given) {
    const context = config.max_context ?? UNPICKED_CONTEXT;
    plan = chunkInput(input, context, null, config.max_extract_chunk_bytes);
    modelId = null;
    maxTokens = requested;
    contextNote = `${config.max_context ? `max_context ${context}` : `${context} tokens`}; no model picked yet`;
  } else if (zdr) {
    plan = planJob(input, choice, { zdr, config, requested });
    modelId = plan.primary.id;
    maxTokens = plan.primary.maxTokens;
    contextNote = `context ${plan.primary.context} from the ZDR list${config.max_context ? `, max_context ${config.max_context}` : ''}; account availability not checked in dry_run`;
  } else {
    if (config.max_context === undefined) {
      throw new InputError(`dry_run needs a context size: the ZDR list is unavailable (${zdrError}) and max_context is not set in the config`);
    }
    plan = chunkInput(input, config.max_context, null, config.max_extract_chunk_bytes);
    modelId = choice.ids[0];
    maxTokens = requested;
    contextNote = `max_context ${config.max_context}; ZDR list unavailable, id not checked`;
  }
  const bodies = plan.chunks.map((c) =>
    buildRequestBody({ modelId, params: choice.params, system: input.system, user: c.user, maxTokens, maxPrice: maxPriceOf(config.max_price_usd_per_mtok) }),
  );
  const estimate = estimateJob(input, plan, { cap: config.max_price_usd_per_mtok, maxTokens });
  let header;
  const id = await writeResult(resultsDir, args.mode, {
    md: JSON.stringify(bodies, null, 2) + '\n',
    check: (rid) => {
      header = dryRunHeader(rid, input, plan, choice, modelId, contextNote, maxTokens, modelLine, noCapLine(config), estimate, config.confirm_over_usd);
      return {
        id: rid,
        status: 'done',
        kind: 'dry_run',
        mode: args.mode,
        created: new Date().toISOString(),
        alias: choice.alias,
        model_id: modelId,
        unusable_ids: [...(pinSkipped ?? []), ...(plan.unusableIds ?? [])],
        max_completion_tokens: maxTokens,
        context: contextNote,
        zdr_error: zdrError,
        files: input.files,
        skipped: input.skipped,
        warnings: input.warnings,
        empty: input.empty,
        filters: input.filters,
        masks: input.masks,
        task_masks: input.taskMasks,
        chunks: plan.chunks.map((c, i) => ({ index: i + 1, est_prompt_tokens: c.promptTokens, span: c.span, lines: c.lines })),
        estimate: { ...estimate, confirm_over_usd: config.confirm_over_usd ?? null, method: ESTIMATE_METHOD },
        header,
      };
    },
  });
  await writeSources(resultsDir, id, input.sourceCopies);
  return { id, header, bodies, estimate, job: { ...input, chunks: plan.chunks, budget: plan.budget } };
}

// ---- mode grep: no model ----

// The matched windows as a model would see them, with every file header and the place
// on lines inside a section ("L123 (p.12)| text", "L40 (slide 3)| text").
export function grepText(input) {
  const out = [];
  for (const k of input.kept) {
    const sections = input.places.get(k.name);
    out.push(fileHeader(k.name));
    for (const it of k.items) {
      const at = it.kind === 'line' ? placeOf(sections, it.n) : null;
      out.push(at === null ? it.text : it.text.replace(/^L(\d+)\|/, `L$1 (${at})|`));
    }
  }
  return out.length ? out.join('\n') + '\n' : '';
}

function framed(head, text, open, close) {
  const { total, shown } = previewLines(text);
  const top = clip(`${head}\nresult lines: ${total}${total > shown.length ? ` (first ${shown.length} below; more via eyes_result)` : ''}`, HEADER_MAX - 600);
  let body = shown.join('\n');
  const room = HEADER_MAX - Buffer.byteLength(top) - open.length - close.length - 20;
  if (Buffer.byteLength(body) > room) body = `${Buffer.from(body).subarray(0, Math.max(0, room)).toString('utf8').replace(/�$/, '')}\n…`;
  return `${top}\n${open}\n${body}\n${close}`;
}

function grepHeader(id, { input, counts, task, exported, exportError }) {
  const lines = [`eyes_run result: ${id}`];
  if (exported?.length) lines.push(`export: ${exported.join(', ')}`);
  if (exportError) lines.push(`export failed: ${exportError}`);
  lines.push(`mode: grep (no model call, cost $0); files: ${counts.files}; matches: ${counts.matches}; lines: ${counts.lines}`);
  if (task) lines.push(`task: ${task.length > 200 ? `${task.slice(0, 200)}…` : task}`);
  const per = input.files.map((f) => `${f.name} ${f.matches ?? 0}`);
  lines.push(`matches per file: ${per.slice(0, 10).join(', ')}${per.length > 10 ? ` (+${per.length - 10} files)` : ''}`);
  lines.push(...commonLines(input));
  return lines.join('\n');
}

async function grepRun(args, ctx, deps) {
  const { config, resultsDir } = ctx;
  const { platform, nowFn } = deps;
  if (args.export_to !== undefined) await planExport({ config, exportTo: args.export_to, id: PROBE_ID, platform });
  const t0 = nowFn();
  const input = await prepareInput(args, { config, platform, now: nowFn(), urlDeps: deps.url, rootsHint: (dir) => rootsAction(ctx, undefined, dir), remote: Boolean(ctx.remote) });
  const text = grepText(input);
  const counts = {
    files: input.files.length,
    matches: input.files.reduce((s, f) => s + (f.matches ?? 0), 0),
    lines: input.files.reduce((s, f) => s + f.lines_sent, 0),
  };
  const created = new Date(nowFn()).toISOString();
  const id = await allocateResult(resultsDir, 'grep', (rid) => ({ id: rid, status: 'running', kind: 'grep', mode: 'grep', created }), new Date(nowFn()));
  await writeSources(resultsDir, id, input.sourceCopies);
  const meta = (header, exported) => ({
    id,
    status: 'done',
    error: null,
    kind: 'grep',
    mode: 'grep',
    created,
    finished: new Date(nowFn()).toISOString(),
    cost: 0,
    files: input.files,
    skipped: input.skipped,
    warnings: input.warnings,
    empty: input.empty,
    filters: input.filters,
    masks: input.masks,
    task_masks: input.taskMasks,
    counts,
    export: exported ?? null,
    header,
  });
  const make = (extra) => framed(grepHeader(id, { input, counts, task: input.task, ...extra }), text, SOURCE_OPEN, SOURCE_CLOSE);
  let exported = null;
  let exportError = null;
  if (args.export_to !== undefined || config.export_dir) {
    try {
      const t = await planExport({ config, exportTo: args.export_to, id, platform });
      if (t) {
        exported = await writeExport({
          config,
          stateDir: stateDirOf(ctx),
          files: [
            { path: t.md, text },
            { path: t.check, text: JSON.stringify(meta(make({}), null), null, 2) + '\n' },
          ],
          overwrite: Boolean(args.overwrite),
          resultId: id,
          platform,
          now: nowFn(),
        });
      }
    } catch (e) {
      exportError = e instanceof InputError ? e.message : `internal error: ${e?.message ?? e}`;
    }
  }
  const header = make({ exported, exportError });
  await writeResultText(resultsDir, id, text);
  await writeCheck(resultsDir, id, meta(header, exported));
  const rec = {
    ts: created,
    tool: 'eyes_run',
    mode: 'grep',
    alias: null,
    primary: null,
    model: null,
    models_used: [],
    files: input.files.map((f) => (f.host ? { name: f.host, bytes: f.bytes, url: true } : { name: f.name, bytes: f.bytes })),
    chunks: 0,
    chunks_done: 0,
    tokens_in: 0,
    tokens_out: 0,
    cost: 0,
    cost_estimated: false,
    ms: nowFn() - t0,
    status: 'done',
    matches: counts.matches,
    result_id: id,
  };
  await appendUsage(stateDirOf(ctx), rec);
  return { id, header, text, status: 'done', error: null, input, counts, exported, exportError, rec, outs: [] };
}
