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
import { RESULT_ID_RE } from './tools.js';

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
