// One source through the filters, line by line, in the order of 0.3: #L range → time
// window → masking → grep (with context) over the masked text. Only kept lines (and
// the few lines grep context may still need) are held; refs are the source's own line
// numbers. The multi-line secret state (mask.js) sees every line that is read. With
// `collapse`, a run of consecutive kept lines that are equal after repeatKey() keeps
// its first line; the rest are folded (not held, not sent).
import { InputError } from '../errors.js';
import { MultilineTracker } from '../mask.js';
import { TimeWindow } from './timefilter.js';

const BATCH_LINES = 10000;
const BATCH_BYTES = 4 * 1024 * 1024;
const NARROW = 'narrow it with grep, time, a #L range or collapse: true (repeated lines), or raise max_job_bytes';

const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const STAMP = /\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:[.,]\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?|\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) +\d{1,2} \d{2}:\d{2}:\d{2}\b/g;
// Hex runs of 6 or more with at least one digit, so plain words ("facade") stay.
const HEX = /\b(?:0x)?(?=[0-9a-f]*\d)[0-9a-f]{6,}\b/gi;

/** A line with UUIDs, timestamps, hex runs and digits normalised: equal keys fold. */
export function repeatKey(text) {
  return text.replace(UUID, '<uuid>').replace(STAMP, '<time>').replace(HEX, '<hex>').replace(/\d+/g, '0');
}

/** The marker sent after the first line of a folded run. */
export function repeatText(from, to) {
  const n = to - from + 1;
  return `… repeated ${n} more time${n === 1 ? '' : 's'} (${from === to ? `line ${from}` : `lines ${from}–${to}`})`;
}

export function jobTooLarge(bytes, max) {
  return new InputError(`kept text after filters over max_job_bytes: ${bytes} bytes > max_job_bytes ${max}; ${NARROW}`, { reason: 'kept text over max_job_bytes' });
}

/** The job's byte budget over every source: add() throws once the kept lines exceed it. */
export class JobBudget {
  constructor(max) {
    this.max = max;
    this.used = 0;
  }

  add(bytes, where) {
    this.used += bytes;
    if (this.used > this.max) {
      throw new InputError(`kept text after filters over max_job_bytes: more than ${this.max} bytes by ${where} (stopped reading); ${NARROW}`, { reason: 'kept text over max_job_bytes' });
    }
  }
}

/** A lines array as a source for scanSource. */
export function arraySource(lines) {
  let i = 0;
  return {
    total: lines.length,
    next: async () => (i < lines.length ? lines[i++] : null),
    hasMore: async () => i < lines.length,
  };
}

/**
 * `src`: { next(), hasMore(), total? } (arraySource or a LineReader). Options: `range`
 * { start, end } or null; `time`: TimeWindow options or null; `masker` (counts are
 * tallied for the kept lines); `grep`: a GrepStream or null, with `context`; `keepAll`:
 * also return every line masked (`all`); `budget`: a JobBudget; `collapse`: fold
 * repeats among the kept lines, never into a line of `breaks` (a Set of line numbers
 * that open a page or section).
 * Returns { nums, masked: Map(0-based → text), total (null when reading stopped at the
 * end of the range with lines left), more, matches, all, folds: Map(first line n →
 * { from, to }) }; `nums` and `masked` hold no folded line.
 */
export async function scanSource(src, { name, range = null, time = null, masker, grep = null, context = 3, keepAll = false, budget = null, collapse = false, breaks = null }) {
  const tracker = new MultilineTracker();
  const window = time ? new TimeWindow({ ...time, name }) : null;
  const nums = [];
  const masked = new Map();
  const keptEntries = [];
  const all = keepAll ? [] : null;
  let matches = grep ? 0 : undefined;
  let ring = []; // candidates not kept yet that a later match may still pull in
  let after = -Infinity; // candidates up to this number follow a match
  let batch = [];
  let batchBytes = 0;
  const folds = new Map();
  let run = null; // { n, key, to }: the current run of equal kept lines

  const keep = (c) => {
    if (collapse) {
      const key = repeatKey(c.entry.text);
      if (run && c.n === run.to + 1 && key === run.key && !breaks?.has(c.n)) {
        if (run.to === run.n) budget?.add(Buffer.byteLength(`${repeatText(c.n, c.n)}\n`), `line ${c.n} of ${name}`);
        run.to = c.n;
        folds.set(run.n, { from: run.n + 1, to: c.n });
        return;
      }
      run = { n: c.n, key, to: c.n };
    }
    nums.push(c.n);
    masked.set(c.n - 1, c.entry.text);
    keptEntries.push(c.entry);
    budget?.add(Buffer.byteLength(`L${c.n}| ${c.entry.text}\n`), `line ${c.n} of ${name}`);
  };
  const place = (c, hit) => {
    if (hit) {
      matches++;
      for (const r of ring) if (r.n >= c.n - context) keep(r);
      ring = [];
      keep(c);
      after = c.n + context;
    } else if (c.n <= after) keep(c);
    else {
      ring.push(c);
      while (ring.length && ring[0].n < c.n + 1 - context) ring.shift();
    }
  };
  const flush = async () => {
    if (!batch.length) return;
    const hits = new Set(await grep.match(batch.map((c) => c.entry.text)));
    batch.forEach((c, i) => place(c, hits.has(i)));
    batch = [];
    batchBytes = 0;
  };

  let n = 0;
  let more = false;
  let stopped = false;
  for (let line = await src.next(); line !== null; line = await src.next()) {
    n++;
    const hit = tracker.next(line);
    const entry = keepAll ? masker.entry(line, hit) : null;
    if (keepAll) all.push(entry.text);
    if (range && n < range.start) continue;
    if (!window || window.keeps(line)) {
      const c = { n, entry: entry ?? masker.entry(line, hit) };
      if (!grep) keep(c);
      else {
        batch.push(c);
        batchBytes += c.entry.text.length;
        if (batch.length >= BATCH_LINES || batchBytes >= BATCH_BYTES) await flush();
      }
    }
    if (range && n === range.end) {
      more = await src.hasMore();
      stopped = true;
      break;
    }
  }
  // A source copy needs the lines after the range too.
  if (stopped && keepAll) {
    for (let line = await src.next(); line !== null; line = await src.next()) all.push(masker.entry(line, tracker.next(line)).text);
  }
  if (grep) await flush();
  const total = stopped ? (src.total ?? (more ? null : n)) : n;
  if (range && range.start > n) throw new InputError(`range starts after the end of ${name} (${n} lines)`);
  window?.finish();
  masker.tally(keptEntries);
  return { nums, masked, total, more, matches, all, folds };
}
