// Whole-file references for the tests: a guarded file or a fetched URL read whole
// through doclines, and grep context over a whole candidate list, as 0.3 did. The
// streamed path is compared against them.
import fs from 'node:fs/promises';
import { InputError } from '../src/errors.js';
import { readWhole, urlMeta } from '../src/input/extract.js';
import { fetchUrl } from '../src/input/url.js';

export async function readSource(file, { name = file, config }) {
  const st = await fs.stat(file);
  if (!st.isFile()) throw new InputError(`not a regular file: ${name}`);
  return readWhole(file, {}, { name, config });
}

export async function readUrlSource(url, { name, config, deps = {}, now = Date.now() }) {
  const r = await fetchUrl(url, { config, deps });
  const { ext, meta } = urlMeta(url, r, now);
  return { ...(await readWhole(r.buf, { ext, contentType: r.contentType }, { name, config })), meta };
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
