// One source → lines. Plain text other than UTF-16 (a local file, or a URL served as a
// text type) is read as a stream (stream.js), capped by max_scan_bytes; its charset is
// UTF-8, the Content-Type charset of a URL, or text_charset_fallback when the head is
// not valid UTF-8. UTF-16 text, pages and every other format go through doclines:
// plain text decoded on the calling thread, other formats extracted in a worker thread
// with a timeout; max_doc_bytes caps the raw document, max_file_bytes the extracted
// text (for UTF-16 text and pages: the text read whole). Refusals become InputError in
// cheap-eyes wording, with cheap-eyes config keys. doclines warnings go to stderr only
// (stdout is the stdio MCP channel), never into the job.
import fs from 'node:fs/promises';
import path from 'node:path';
import { DoclinesError, FORMATS, detect, extract } from 'doclines';
import { InputError } from '../errors.js';
import { isUtf16Head, LineReader } from './stream.js';
import { fetchUrl, maskedUrl } from './url.js';

export const READS = 'cheap-eyes reads text, HTML, PDF, Word, RTF, PowerPoint, OpenDocument text and presentations, EPUB, FB2, EML, MSG';
// Exact lookups in tables are grep or code work: spreadsheets are refused.
export const SPREADSHEETS = new Set(['xlsx', 'xls', 'ods']);
export const ALLOWED = Object.freeze(FORMATS.map((f) => f.id).filter((id) => !SPREADSHEETS.has(id)));

// Warnings about the host or the installed pdfjs, not about one file.
const PROCESS_WARNING = /^heap cap of |^pdfjs \S+ not patched for soft hyphens/;
const printed = new Set();

/** doclines warnings to stderr: per file with its name, process-wide ones once per process. */
export function printWarnings(warnings, name) {
  for (const w of warnings) {
    if (!PROCESS_WARNING.test(w)) console.error(`cheap-eyes: ${name}: ${w}`);
    else if (!printed.has(w)) {
      printed.add(w);
      console.error(`cheap-eyes: ${w}`);
    }
  }
}

function unsupported(label, name) {
  return new InputError(`unsupported format: ${label} — ${READS} (${name})`, { reason: `unsupported format: ${label}` });
}

/** A DoclinesError as the InputError the caller sees; anything else is returned as is. */
export function toInputError(e, { name, config }) {
  if (!(e instanceof DoclinesError)) return e;
  const keys = (s) => s.replaceAll('maxDocBytes', 'max_doc_bytes').replaceAll('maxTextBytes', 'max_file_bytes');
  switch (e.code) {
    case 'unsupported':
      // A charset or code page this Node build cannot decode carries no label.
      return e.label ? unsupported(e.label, name) : new InputError(e.message, { reason: e.reason ?? undefined });
    case 'not_allowed':
      if (SPREADSHEETS.has(e.format)) {
        return new InputError(`unsupported format: ${e.label} — spreadsheets are not read: tables need exact lookups, use grep or code (${name})`, { reason: `unsupported format: ${e.label}` });
      }
      return unsupported(e.label, name);
    case 'encrypted':
      return new InputError(`encrypted document — cheap-eyes cannot read password-protected files (${name})`, { reason: 'encrypted document' });
    case 'damaged':
      if (e.detail) console.error(`cheap-eyes: extraction failed: ${name}: ${e.detail}`);
      // "damaged OLE compound file" and the like are refused as formats, as in 0.2.
      if (e.label && e.message.startsWith('unsupported format: ')) return unsupported(e.label, name);
      return new InputError(e.message, { reason: e.reason ?? undefined });
    case 'too_large': {
      // The raw file over maxDocBytes; other caps (ZIP entries) keep the doclines wording.
      const m = /^document too large: (.*\(\d+ bytes > maxDocBytes \d+\))$/s.exec(e.message);
      if (!m) return new InputError(keys(e.message), { reason: 'document too large' });
      return new InputError(`document over max_doc_bytes (raw size, images included): ${keys(m[1])}; to read it, raise max_doc_bytes`, { reason: 'document over max_doc_bytes' });
    }
    case 'text_too_large': {
      if (e.format === 'text') {
        const m = /^file too large: (.*)$/s.exec(e.message);
        return new InputError(`file over max_file_bytes: ${keys(m ? m[1] : e.message)}; UTF-16 text and pages are read whole; to read it, raise max_file_bytes`, {
          reason: 'file over max_file_bytes',
        });
      }
      // doclines stops at the limit, so the full size is not known.
      return new InputError(`text extracted from the document over max_file_bytes: ${name} (over max_file_bytes ${config.max_file_bytes}); to read it, raise max_file_bytes`, {
        reason: 'text extracted from the document over max_file_bytes',
      });
    }
    case 'timeout':
      return new InputError(`extraction timed out after ${config.extract_timeout_s} s (extract_timeout_s): ${name}`, { reason: 'extraction timed out' });
    case 'binary':
      return new InputError(`binary file refused: ${name}`);
    case 'not_a_file':
      return new InputError(e.message);
    default:
      // no_text_layer, out_of_memory: the doclines wording is the 0.2 wording.
      return new InputError(e.message, { reason: e.reason ?? undefined });
  }
}

async function run(input, opts, { name, config }) {
  let r;
  try {
    r = await extract(input, {
      ...opts,
      name,
      formats: ALLOWED,
      maxDocBytes: config.max_doc_bytes,
      maxTextBytes: config.max_file_bytes,
      timeoutMs: config.extract_timeout_s * 1000,
    });
  } catch (e) {
    throw toInputError(e, { name, config });
  }
  printWarnings(r.warnings, name);
  return {
    lines: r.lines,
    markers: r.markers,
    sections: r.sections,
    pageStarts: r.pageStarts,
    pagesWithoutText: r.pagesWithoutText,
    format: r.format,
    encoding: r.charset,
    bytes: r.bytes,
    sha256: r.sha256,
    warnings: r.warnings,
  };
}

/**
 * Read one already guarded file. Returns { lines, markers, sections, pageStarts,
 * pagesWithoutText, format, encoding, bytes, sha256, warnings }; `markers`/`sections`
 * are empty and `pageStarts` null for plain text.
 */
export async function readSource(file, { name = file, config }) {
  const st = await fs.stat(file);
  if (!st.isFile()) throw new InputError(`not a regular file: ${name}`);
  return run(file, {}, { name, config });
}

export function scanTooLarge(name, size, limit) {
  return new InputError(`file over max_scan_bytes: ${name} (${size} bytes > max_scan_bytes ${limit}); to read it, raise max_scan_bytes (grep, time and #L then narrow what goes to the model)`, {
    reason: 'file over max_scan_bytes',
  });
}

async function headOf(file, n) {
  const fh = await fs.open(file, 'r');
  try {
    const b = Buffer.alloc(n);
    const { bytesRead } = await fh.read(b, 0, n, 0);
    return b.subarray(0, bytesRead);
  } finally {
    await fh.close();
  }
}

/**
 * Open one already guarded file: { reader } (an opened LineReader) for plain text in
 * UTF-8, refused over max_scan_bytes by its size before it is read; otherwise
 * { read } as readSource gives it. The format comes from doclines detect().
 */
export async function openSource(file, { name = file, config }) {
  const st = await fs.stat(file);
  if (!st.isFile()) throw new InputError(`not a regular file: ${name}`);
  const d = await detect(file, { name, formats: ALLOWED, maxDocBytes: config.max_doc_bytes });
  if (d.refusal?.code === 'binary') throw new InputError(`binary file refused: ${name}`);
  if (d.format === 'text' && d.extractable && !isUtf16Head(await headOf(file, 2))) {
    if (st.size > config.max_scan_bytes) throw scanTooLarge(name, st.size, config.max_scan_bytes);
    const limit = config.max_scan_bytes;
    const reader = new LineReader(file, { name, maxBytes: limit, tooLarge: (bytes) => scanTooLarge(name, bytes, limit), fallback: config.text_charset_fallback ?? null });
    await reader.open();
    return { reader };
  }
  return { read: await run(file, {}, { name, config }) };
}

/**
 * Fetch one URL (see url.js) and read it like a file: format by content, the
 * extension of the final URL path and the Content-Type breaking ties. Adds { meta }
 * for the sources index: masked URL and final URL, content type, fetch time.
 */
export async function readUrlSource(url, { name, config, deps = {}, now = Date.now() }) {
  const r = await fetchUrl(url, { config, deps });
  const { ext, meta } = urlMeta(url, r, now);
  return { ...(await run(r.buf, { ext, contentType: r.contentType }, { name, config })), meta };
}

function urlMeta(url, r, now) {
  const ext = path.posix.extname(new URL(r.finalUrl).pathname);
  return { ext, meta: { url: maskedUrl(url), final_url: maskedUrl(r.finalUrl), content_type: r.contentType, fetched_at: new Date(now).toISOString() } };
}

const SNIFF_HEAD = 8196;

/** The charset label of a Content-Type, as doclines reads it. */
export function charsetOf(contentType) {
  return /;\s*charset\s*=\s*"?([^";\s]+)/i.exec(contentType ?? '')?.[1] ?? null;
}

/**
 * Fetch one URL and open it like a file: { reader, meta } (an opened LineReader) when
 * the body is plain text of a STREAM_TYPES type, capped by max_scan_bytes; otherwise
 * { read } as readUrlSource gives it, capped by max_url_bytes.
 */
export async function openUrlSource(url, { name, config, deps = {}, now = Date.now() }) {
  const r = await fetchUrl(url, { config, deps, stream: true });
  const { ext, meta } = urlMeta(url, r, now);
  if (!r.body) return { read: { ...(await run(r.buf, { ext, contentType: r.contentType }, { name, config })), meta } };
  const body = r.body;
  let buf;
  try {
    const head = await body.peek(SNIFF_HEAD);
    const d = await detect(head, { name, ext, contentType: r.contentType, formats: ALLOWED, maxDocBytes: config.max_doc_bytes });
    if (d.refusal?.code === 'binary') throw new InputError(`binary file refused: ${name}`);
    if (d.format === 'text' && d.extractable && !isUtf16Head(head)) {
      body.limit('scan');
      const reader = new LineReader(body, { name, charset: charsetOf(r.contentType), fallback: config.text_charset_fallback ?? null });
      await reader.open();
      return { reader, meta };
    }
    body.limit('url');
    buf = await body.readAll();
  } catch (e) {
    await body.close();
    throw e;
  }
  await body.close();
  return { read: { ...(await run(buf, { ext, contentType: r.contentType }, { name, config })), meta } };
}
