// Plain text read as a stream, with the rules doclines 0.1 applies to a whole file
// (read.js decode and splitLines): UTF-8, one leading BOM (EF BB BF) dropped, then
// TextDecoder('utf-8') (invalid bytes → U+FFFD, a second BOM dropped); a NUL in the
// first 8192 bytes after the BOM refuses the file as binary; every \r removed; lines
// split at \n, numbered from 1; a trailing newline adds no line; an empty text has no
// lines. UTF-16 (FF FE / FE FF) is not read here: doclines reads it whole.
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import { InputError } from '../errors.js';

const CHUNK = 1024 * 1024;
const BINARY_PROBE = 8192;
const BOM = [0xef, 0xbb, 0xbf];

export function isUtf16Head(head) {
  return head.length >= 2 && ((head[0] === 0xff && head[1] === 0xfe) || (head[0] === 0xfe && head[1] === 0xff));
}

/**
 * const r = new LineReader(file, { name }); await r.open();
 * await r.next() → the next line (string) or null at the end; await r.hasMore() → true
 * when another line follows; await r.close(). `bytes` and `sha256` cover the bytes
 * read; reading past `maxBytes` throws tooLarge(bytes). `complete` is true once the
 * whole file was read (sha256 is set then).
 */
export class LineReader {
  constructor(file, { name = file, chunkBytes = CHUNK, maxBytes = Infinity, tooLarge = null } = {}) {
    Object.assign(this, { file, name, chunkBytes, maxBytes, tooLarge });
    this.encoding = 'utf-8';
    this.fh = null;
    this.size = null;
    this.hash = createHash('sha256');
    this.bytes = 0;
    this.sha256 = null;
    this.complete = false;
    this.decoder = new TextDecoder('utf-8');
    this.finished = false; // end of file reached and the last line settled
    this.anyText = false; // the decoded text is not empty
    this.emitted = 0;
    this.pending = []; // complete lines not yet returned, from pos on
    this.pos = 0;
    this.partial = ''; // the text after the last \n
  }

  async open() {
    this.fh = await fs.open(this.file, 'r');
    try {
      this.size = (await this.fh.stat()).size;
      // The head: enough for the BOM and the binary probe after it.
      const parts = [];
      let have = 0;
      while (have < BINARY_PROBE + BOM.length) {
        const b = await this.readRaw();
        if (!b) break;
        parts.push(b);
        have += b.length;
      }
      const head = Buffer.concat(parts);
      const bom = head.length >= 3 && BOM.every((v, i) => head[i] === v);
      const body = bom ? head.subarray(3) : head;
      if (body.subarray(0, BINARY_PROBE).includes(0)) throw new InputError(`binary file refused: ${this.name}`);
      this.feed(this.decoder.decode(body, { stream: true }));
      if (this.complete) this.settle();
    } catch (e) {
      await this.close();
      throw e;
    }
  }

  async readRaw() {
    if (this.complete) return null;
    const buf = Buffer.allocUnsafe(this.chunkBytes);
    const { bytesRead } = await this.fh.read(buf, 0, this.chunkBytes, null);
    if (bytesRead === 0) {
      this.complete = true;
      this.sha256 = this.hash.digest('hex');
      return null;
    }
    const b = buf.subarray(0, bytesRead);
    this.hash.update(b);
    this.bytes += bytesRead;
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

  // End of file: the decoder flushed; the text after the last \n is a line unless it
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

  // The rest of the file for bytes and sha256 only, not decoded.
  async drain() {
    while (await this.readRaw());
  }

  async close() {
    const fh = this.fh;
    this.fh = null;
    if (fh) await fh.close();
  }
}
