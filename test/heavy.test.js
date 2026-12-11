// Memory stays bounded while a ~200 MB plain text file is grepped: the child runs with
// a 128 MB heap. Only with CHEAP_EYES_HEAVY_TESTS=1 (one CI job sets it).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { tmpDir } from './helpers.js';

const HEAVY = process.env.CHEAP_EYES_HEAVY_TESTS === '1';
const SRC = (f) => pathToFileURL(path.join(import.meta.dirname, '..', 'src', f)).href;
// The child: grep over the file through prepareInput; prints lines sent, matches, peak
// heap and max RSS as one JSON line. argv: <file> <read root>.
const CHILD = `
import { parseConfig } from '${SRC('config.js')}';
import { prepareInput } from '${SRC('run.js')}';
const [file, root] = process.argv.slice(1);
let peak = 0;
const sample = () => (peak = Math.max(peak, process.memoryUsage().heapUsed));
const timer = setInterval(sample, 20);
const input = await prepareInput({ mode: 'extract', task: 't', files: [file], grep: { pattern: 'NEEDLE', context: 1 } }, { config: parseConfig({ read_roots: [root] }) });
sample();
clearInterval(timer);
const f = input.files[0];
console.log(JSON.stringify({ lines_sent: f.lines_sent, matches: f.matches, lines_total: f.lines_total, bytes: f.bytes, peak_heap_mb: Math.round(peak / 1048576), max_rss_mb: Math.round(process.resourceUsage().maxRSS / 1024) }));
`;
const TARGET = 200 * 1024 * 1024;

test('a ~200 MB plain text file through grep with a 128 MB heap', { skip: !HEAVY && 'set CHEAP_EYES_HEAVY_TESTS=1 to run the ~200 MB memory test', timeout: 600000 }, () => {
  const root = tmpDir();
  const file = path.join(root, 'huge.log');
  const fd = fs.openSync(file, 'w');
  let lines = 0;
  let size = 0;
  try {
    while (size < TARGET) {
      const block = [];
      for (let i = 0; i < 50000; i++) {
        lines++;
        block.push(`2026-09-26 10:00:00 INFO worker ${lines % 97} processed item ${lines} in ${lines % 1000} ms${lines % 500000 === 0 ? ' NEEDLE' : ''}`);
      }
      const buf = Buffer.from(block.join('\n') + '\n');
      fs.writeSync(fd, buf);
      size += buf.length;
    }
  } finally {
    fs.closeSync(fd);
  }
  const started = Date.now();
  const r = spawnSync(process.execPath, ['--max-old-space-size=128', '--input-type=module', '--eval', CHILD, file, root], { encoding: 'utf8', timeout: 600000 });
  const seconds = (Date.now() - started) / 1000;
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout.trim().split('\n').at(-1));
  const needles = Math.floor(lines / 500000);
  assert.equal(out.matches, needles);
  assert.equal(out.lines_total, lines);
  assert.equal(out.bytes, size);
  assert.ok(out.lines_sent >= needles && out.lines_sent <= needles * 3, JSON.stringify(out));
  console.log(`heavy: ${(size / 1048576).toFixed(0)} MB, ${lines} lines, ${seconds.toFixed(1)} s, peak heap ${out.peak_heap_mb} MB, max RSS ${out.max_rss_mb} MB`);
});
