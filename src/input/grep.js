// grep with context windows. Matching runs in a worker_thread with a timeout.
import { Worker } from 'node:worker_threads';
import { InputError } from '../errors.js';

export const GREP_TIMEOUT_MS = 5000;
const MAX_PATTERN = 1000;

export function compileCheck(pattern, ignoreCase) {
  if (pattern.length > MAX_PATTERN) throw new InputError(`grep pattern too long (> ${MAX_PATTERN} chars)`);
  try {
    new RegExp(pattern, ignoreCase ? 'i' : '');
  } catch (e) {
    throw new InputError(`grep: invalid regular expression: ${e.message}`);
  }
}

// `texts`: per file, the candidate lines' (already masked) text. Returns, per file,
// the indices into that array whose line matches.
export async function grepMatches(texts, { pattern, ignoreCase = false, timeoutMs = GREP_TIMEOUT_MS }) {
  compileCheck(pattern, ignoreCase);
  const payload = texts;
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./grep-worker.js', import.meta.url), {
      workerData: { pattern, flags: ignoreCase ? 'i' : '', files: payload },
      execArgv: [],
    });
    let done = false;
    const finish = (fn, v) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      fn(v);
    };
    const timer = setTimeout(() => {
      worker.terminate();
      finish(reject, new InputError(`grep: pattern timed out after ${timeoutMs} ms (catastrophic backtracking?): ${pattern}`));
    }, timeoutMs);
    worker.once('message', (hits) => {
      finish(resolve, hits);
      worker.terminate();
    });
    worker.once('error', (e) => finish(reject, new InputError(`grep failed: ${e.message}`)));
    worker.once('exit', (code) => finish(reject, new InputError(`grep worker exited with code ${code}`)));
  });
}

/**
 * grep over a stream of lines: one worker for the whole job, fed batches in order.
 * match(texts) resolves the indices of the matching texts; each batch has its own
 * timeout. close() ends the worker.
 */
export class GrepStream {
  constructor({ pattern, ignoreCase = false, timeoutMs = GREP_TIMEOUT_MS }) {
    compileCheck(pattern, ignoreCase);
    Object.assign(this, { pattern, ignoreCase, timeoutMs, worker: null, failed: null });
  }

  start() {
    const w = new Worker(new URL('./grep-worker.js', import.meta.url), {
      workerData: { pattern: this.pattern, flags: this.ignoreCase ? 'i' : '' },
      execArgv: [],
    });
    w.unref();
    w.on('error', (e) => (this.failed = new InputError(`grep failed: ${e.message}`)));
    return w;
  }

  match(texts) {
    if (this.failed) return Promise.reject(this.failed);
    this.worker ??= this.start();
    const w = this.worker;
    return new Promise((resolve, reject) => {
      const done = (fn, v) => {
        clearTimeout(timer);
        w.off('message', onMessage);
        w.off('error', onError);
        w.off('exit', onExit);
        fn(v);
      };
      const onMessage = (hits) => done(resolve, hits);
      const onError = (e) => done(reject, new InputError(`grep failed: ${e.message}`));
      const onExit = (code) => done(reject, this.failed ?? new InputError(`grep worker exited with code ${code}`));
      const timer = setTimeout(() => {
        this.failed = new InputError(`grep: pattern timed out after ${this.timeoutMs} ms (catastrophic backtracking?): ${this.pattern}`);
        done(reject, this.failed);
        this.close();
      }, this.timeoutMs);
      w.on('message', onMessage);
      w.once('error', onError);
      w.once('exit', onExit);
      w.postMessage(texts);
    });
  }

  close() {
    const w = this.worker;
    this.worker = null;
    this.failed ??= new InputError('grep: closed');
    if (w) w.terminate();
  }
}

// Keep candidate lines within `context` original line numbers of a match.
export function withContext(nums, hitIdx, context) {
  const keep = new Set();
  let lo = 0;
  for (const i of hitIdx) {
    const n = nums[i];
    while (lo < nums.length && nums[lo] < n - context) lo++;
    for (let j = lo; j < nums.length && nums[j] <= n + context; j++) keep.add(nums[j]);
  }
  return nums.filter((n) => keep.has(n));
}
