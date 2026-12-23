// Source copies kept with a result: <results>/<id>.sources/
//   <n>.txt    the extracted, normalised, masked text exactly as numbered for the
//              model: "L12| text" lines with the marker lines ("--- page 3 ---");
//              for a streamed plain text file only the lines sent, with their numbers
//   <n>.json   { markers, page_starts, sections }
//   index.json [{ n, name, kind: file|url, path | url, final_url, content_type, format,
//                 encoding, encoding_note?, bytes, sha256, fetched_at, pages, lines, lines_kept? }]; lines is
//              null when a #L range stopped the reading, lines_kept is set when
//              only some lines were kept; encoding (text only) is the charset read,
//              encoding_note why it is not UTF-8
// Quote checks, page maps and later verification (eyes_result source) work from
// these without the original file or page.
import fs from 'node:fs/promises';
import path from 'node:path';
import { OK_STATUSES } from './checks.js';
import { RESULT_ID_RE } from './tools.js';

export const MAX_AROUND = 20;

export function sourcesDir(resultsDir, id) {
  if (!RESULT_ID_RE.test(id)) throw new Error(`not a result id: ${id}`);
  return path.join(resultsDir, `${id}.sources`);
}

export function renderSource(lines, markers = []) {
  const out = [];
  let mi = 0;
  lines.forEach((text, i) => {
    for (; mi < markers.length && markers[mi].at <= i; mi++) out.push(markers[mi].text);
    out.push(`L${i + 1}| ${text}`);
  });
  for (; mi < markers.length; mi++) out.push(markers[mi].text);
  return out;
}

/**
 * `copies`: [{ name, kind, path?, meta?, format, encoding?, encodingNote?, bytes, sha256, lines | numbered,
 * linesTotal?, markers, pageStarts, sections }]; `numbered`: [[n, text]] for a copy of
 * the kept lines only.
 */
export async function writeSources(resultsDir, id, copies) {
  if (!copies.length) return;
  const dir = sourcesDir(resultsDir, id);
  await fs.mkdir(dir, { recursive: true });
  const index = [];
  for (const [i, c] of copies.entries()) {
    const n = i + 1;
    const text = c.numbered ? c.numbered.map(([k, t]) => `L${k}| ${t}`) : renderSource(c.lines, c.markers);
    await fs.writeFile(path.join(dir, `${n}.txt`), text.join('\n') + '\n');
    await fs.writeFile(path.join(dir, `${n}.json`), JSON.stringify({ markers: c.markers, page_starts: c.pageStarts, sections: c.sections ?? [] }) + '\n');
    index.push({
      n,
      name: c.name,
      kind: c.kind,
      ...(c.kind === 'url' ? { url: c.meta.url, final_url: c.meta.final_url, content_type: c.meta.content_type, fetched_at: c.meta.fetched_at } : { path: c.path }),
      format: c.format,
      ...(c.encoding ? { encoding: c.encoding } : {}),
      ...(c.encodingNote ? { encoding_note: c.encodingNote } : {}),
      bytes: c.bytes,
      sha256: c.sha256,
      pages: c.pageStarts ? c.pageStarts.length : null,
      lines: c.numbered ? c.linesTotal : c.lines.length,
      ...(c.numbered && c.numbered.length !== c.linesTotal ? { lines_kept: c.numbered.length } : {}),
    });
  }
  await fs.writeFile(path.join(dir, 'index.json'), JSON.stringify(index, null, 2) + '\n');
}

export async function readSourcesIndex(resultsDir, id) {
  try {
    return JSON.parse(await fs.readFile(path.join(sourcesDir(resultsDir, id), 'index.json'), 'utf8'));
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw e;
  }
}

// Rendered lines of source n (an integer from index.json, never a path).
export async function readSourceLines(resultsDir, id, n) {
  if (!Number.isInteger(n) || n < 1) throw new Error(`bad source number: ${n}`);
  const text = await fs.readFile(path.join(sourcesDir(resultsDir, id), `${n}.txt`), 'utf8');
  return text.replace(/\n$/, '').split('\n');
}

export async function readSourceMeta(resultsDir, id, n) {
  if (!Number.isInteger(n) || n < 1) throw new Error(`bad source number: ${n}`);
  return JSON.parse(await fs.readFile(path.join(sourcesDir(resultsDir, id), `${n}.json`), 'utf8'));
}

export function mergeWindows(numbers, radius, total) {
  const windows = [];
  for (const n of [...numbers].sort((a, b) => a - b)) {
    const from = Math.max(1, n - radius);
    const to = Math.min(total ?? Infinity, n + radius);
    const last = windows.at(-1);
    if (last && last[1] + 1 >= from) last[1] = Math.max(last[1], to);
    else windows.push([from, to]);
  }
  return windows;
}

function* lineNumbers(ranges) {
  for (const [from, to] of ranges) for (let n = from; n <= to; n++) yield n;
}

// Keep the index separate from the UTF-8 excerpt text.
export async function writeAround(resultsDir, id, input, checks) {
  const quotes = new Map();
  for (const { status, file, line } of checks.items) {
    if (!OK_STATUSES.has(status) && status !== 'partial') continue;
    if (!quotes.has(file)) quotes.set(file, []);
    quotes.get(file).push(line);
  }

  const dir = sourcesDir(resultsDir, id);
  await fs.mkdir(dir, { recursive: true });
  const created = [];
  const write = async (name, text) => {
    const target = path.join(dir, name);
    const handle = await fs.open(target, 'wx');
    created.push(target);
    try {
      await handle.writeFile(text);
    } finally {
      await handle.close();
    }
  };
  try {
    const copied = new Map(input.sourceCopies.map(({ name }, i) => [name, i + 1]));
    const index = [];
    let bytes = 0;
    for (const [file, { name, lines_total: total }] of input.files.entries()) {
      if (!quotes.has(name)) continue;
      const source = copied.get(name) ?? null;
      const windows = mergeWindows(quotes.get(name), MAX_AROUND, total);
      const kept = input.sources.get(name);
      const ranges = [];
      const lines = [];
      for (const n of lineNumbers(windows)) {
        if (!kept.has(n - 1)) continue;
        const last = ranges.at(-1);
        if (last?.[1] === n - 1) last[1] = n;
        else ranges.push([n, n]);
        if (!source) lines.push(kept.get(n - 1));
      }
      const folds = [];
      let w = 0;
      for (const { from, to } of input.folds.get(name) ?? []) {
        while (w < windows.length && windows[w][1] < from) w++;
        if (w < windows.length && windows[w][0] <= to) folds.push([from, to]);
      }
      if (!source && lines.length) {
        const text = lines.join('\n') + '\n';
        await write(`around-${file + 1}.txt`, text);
        bytes += Buffer.byteLength(text);
      }
      index.push({ file: file + 1, source, windows, ranges, ...(folds.length ? { folds } : {}) });
    }
    const json = JSON.stringify(index);
    // Keep the index in the result metadata for very small excerpts.
    if (bytes + Buffer.byteLength(json) > input.jobBytes) return index;
    await write('around.json', json);
    return null;
  } catch (e) {
    await Promise.allSettled(created.map((file) => fs.unlink(file)));
    throw e;
  }
}

export async function readAroundIndex(resultsDir, id) {
  try {
    return JSON.parse(await fs.readFile(path.join(sourcesDir(resultsDir, id), 'around.json'), 'utf8'));
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw e;
  }
}

export async function readAroundSource(resultsDir, id, entry) {
  const { file, source, ranges } = entry;
  if (!Number.isInteger(file) || file < 1) throw new Error(`bad excerpt number: ${file}`);
  const lines = new Map();
  let markers = [];
  let sections = [];
  if (source) {
    const raw = await readSourceLines(resultsDir, id, source);
    ({ markers, sections } = await readSourceMeta(resultsDir, id, source));
    const remaining = lineNumbers(ranges);
    let n = remaining.next().value;
    for (const line of raw) {
      if (n === undefined) break;
      const prefix = `L${n}| `;
      if (line.startsWith(prefix)) {
        lines.set(n, line.slice(prefix.length));
        n = remaining.next().value;
      }
    }
  } else if (ranges.length) {
    const raw = await fs.readFile(path.join(sourcesDir(resultsDir, id), `around-${file}.txt`), 'utf8');
    const text = raw.split('\n');
    let i = 0;
    for (const n of lineNumbers(ranges)) lines.set(n, text[i++]);
  }
  return { lines, markers, sections, folds: entry.folds ?? [] };
}
