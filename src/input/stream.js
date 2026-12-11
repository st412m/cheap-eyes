// Plain text read as a stream, with the rules doclines 0.1 applies to a whole file
// (read.js decode and splitLines): UTF-8, one leading BOM (EF BB BF) dropped, then
// TextDecoder('utf-8') (invalid bytes → U+FFFD, a second BOM dropped); a NUL in the
// first 8192 bytes after the BOM refuses the file as binary; every \r removed; lines
// split at \n, numbered from 1; a trailing newline adds no line; an empty text has no
// lines. UTF-16 (FF FE / FE FF) is not read here: doclines reads it whole.
//
// Charset, beyond doclines: a charset given by the caller (a URL's Content-Type) wins
// as in doclines extract.js decodeText, unless the text starts with a BOM. Otherwise,
// without a UTF-8 BOM, a head (the first 64 KiB) that is not valid UTF-8 makes the whole
// text decoded with `fallback` (config text_charset_fallback). Invalid bytes after a
// valid head stay U+FFFD.
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import { InputError } from '../errors.js';

const CHUNK = 1024 * 1024;
const BINARY_PROBE = 8192;
export const CHARSET_HEAD = 64 * 1024;
const BOM = [0xef, 0xbb, 0xbf];

export function isUtf16Head(head) {
  return head.length >= 2 && ((head[0] === 0xff && head[1] === 0xfe) || (head[0] === 0xfe && head[1] === 0xff));
}

// The first bytes are valid UTF-8; a sequence cut at the end of `head` is not an error
// unless `whole` (the head is the whole text).
export function validUtf8Head(head, whole = false) {
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(head, { stream: !whole });
    return true;
  } catch {
    return false;
  }
}

function decoderOf(label) {
  try {
    return new TextDecoder(label.trim());
  } catch {
    return null;
  }
}

/** A file as a byte source for LineReader: open(), read() → Buffer or null, close(). */
export class FileBytes {
  constructor(file, chunkBytes = CHUNK) {
    Object.assign(this, { file, chunkBytes, fh: null, size: null });
  }

  async open() {
    this.fh = await fs.open(this.file, 'r');
    this.size = (await this.fh.stat()).size;
  }

  async read() {
    const buf = Buffer.allocUnsafe(this.chunkBytes);
    const { bytesRead } = await this.fh.read(buf, 0, this.chunkBytes, null);
    return bytesRead === 0 ? null : buf.subarray(0, bytesRead);
  }

  async close() {
    const fh = this.fh;
    this.fh = null;
    if (fh) await fh.close();
  }
}

/**
 * const r = new LineReader(fileOrSource, { name }); await r.open();
 * await r.next() → the next line (string) or null at the end; await r.hasMore() → true
 * when another line follows; await r.close(). A source is { open(), read(), close(),
 * size }. `bytes` and `sha256` cover the bytes read; reading past `maxBytes` throws
 * tooLarge(bytes). `complete` is true once everything was read (sha256 is set then).
 * `encoding` is the charset used, `encodingNote` why it is not UTF-8 (or null).
 * Options: `charset` (a label given with the text), `fallback` (a charset name or null).
 */
export class LineReader {
  constructor(src, { name, chunkBytes = CHUNK, maxBytes = Infinity, tooLarge = null, charset = null, fallback = null } = {}) {
    this.source = typeof src === 'string' ? new FileBytes(src, chunkBytes) : src;
    this.name = name ?? (typeof src === 'string' ? src : 'input');
    Object.assign(this, { maxBytes, tooLarge, charset, fallback });
    this.encoding = 'utf-8';
    this.encodingNote = null;
    this.size = null;
    this.hash = createHash('sha256');
    this.bytes = 0;
    this.sha256 = null;
    this.complete = false;
    this.decoder = null;
    this.finished = false; // end of input reached and the last line settled
    this.anyText = false; // the decoded text is not empty
    this.emitted = 0;
    this.pending = []; // complete lines not yet returned, from pos on
    this.pos = 0;
    this.partial = ''; // the text after the last \n
  }

  async open() {
    await this.source.open();
    try {
      this.size = this.source.size ?? null;
      // The head: enough for the BOM, the binary probe and the charset check.
      const parts = [];
      let have = 0;
      while (have < CHARSET_HEAD + BOM.length) {
        const b = await this.readRaw();
        if (!b) break;
        parts.push(b);
        have += b.length;
      }
      const head = Buffer.concat(parts);
      this.feed(this.pickDecoder(head));
      if (this.complete) this.settle();
    } catch (e) {
      await this.close();
      throw e;
    }
  }

  // Chooses the decoder from the head; returns the head's text.
  pickDecoder(head) {
    const binary = () => new InputError(`binary file refused: ${this.name}`);
    const anyBom = (head[0] === 0xef && head[1] === 0xbb) || isUtf16Head(head);
    const given = this.charset && !anyBom ? decoderOf(this.charset) : null;
    if (given && given.encoding !== 'utf-8') {
      if (head.subarray(0, BINARY_PROBE).includes(0)) throw binary();
      this.decoder = given;
      this.encoding = given.encoding;
      this.encodingNote = 'Content-Type';
      return this.decoder.decode(head, { stream: true });
    }
    const bom = head.length >= 3 && BOM.every((v, i) => head[i] === v);
    const body = bom ? head.subarray(3) : head;
    if (body.subarray(0, BINARY_PROBE).includes(0)) throw binary();
    const fallback = !bom && !given && this.fallback ? decoderOf(this.fallback) : null;
    if (fallback && !validUtf8Head(body.subarray(0, CHARSET_HEAD), this.complete && body.length <= CHARSET_HEAD)) {
      this.decoder = fallback;
      this.encoding = fallback.encoding;
      this.encodingNote = 'fallback: not valid UTF-8';
    } else this.decoder = new TextDecoder('utf-8');
    return this.decoder.decode(body, { stream: true });
  }

  async readRaw() {
    if (this.complete) return null;
    const b = await this.source.read();
    if (!b) {
      this.complete = true;
      this.sha256 = this.hash.digest('hex');
      return null;
    }
    this.hash.update(b);
    this.bytes += b.length;
    // A file that grew past the limit after its size was checked.
    if (this.bytes > this.maxBytes) throw this.tooLarge ? this.tooLarge(this.bytes) : new InputError(`file over ${this.maxBytes} bytes: ${this.name}`);
    return b;
  }

  feed(text) {
    if (text === '') return;
    this.anyText = true;
    const parts = text.replace(/\r/g, '').split('\n');
    if (parts.length === 1) {
      this.partial += parts[0];
      return;
    }
    this.pending.push(this.partial + parts[0]);
    for (let i = 1; i < parts.length - 1; i++) this.pending.push(parts[i]);
    this.partial = parts.at(-1);
  }

  // End of input: the decoder flushed; the text after the last \n is a line unless it
  // is empty, and an empty remainder is one empty line when no line came before but
  // the text was not empty (a lone \r).
  settle() {
    if (this.finished) return;
    this.feed(this.decoder.decode());
    if (this.partial !== '' || (this.emitted + this.queued() === 0 && this.anyText)) this.pending.push(this.partial);
    this.partial = '';
    this.finished = true;
  }

  queued() {
    return this.pending.length - this.pos;
  }

  async pull() {
    const b = await this.readRaw();
    if (b) this.feed(this.decoder.decode(b, { stream: true }));
    else this.settle();
  }

  async next() {
    while (this.queued() === 0 && !this.finished) await this.pull();
    if (this.queued() === 0) return null;
    const line = this.pending[this.pos];
    this.pending[this.pos++] = undefined;
    if (this.pos === this.pending.length) {
      this.pending = [];
      this.pos = 0;
    }
    this.emitted++;
    return line;
  }

  // A line follows once any character after the last \n is read (\r does not count).
  async hasMore() {
    while (this.queued() === 0 && this.partial === '' && !this.finished) await this.pull();
    return this.queued() > 0 || this.partial !== '';
  }

  // The rest of the input for bytes and sha256 only, not decoded.
  async drain() {
    while (await this.readRaw());
  }

  async close() {
    await this.source.close();
  }
}
