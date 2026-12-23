// max_scan_bytes, max_file_bytes, max_doc_bytes and max_job_bytes through
// prepareInput: what each limits and how each refusal reads. No network.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { loadConfig, parseConfig, scanBytesFromEnv } from '../src/config.js';
import { SETTABLE } from '../src/set.js';
import { eyesStats } from '../src/stats.js';
import { prepareInput } from '../src/run.js';
import { readSourceLines, readSourcesIndex, writeSources } from '../src/sources.js';
import { CLI_ARGS, docxBytes, isolatedEnv, tmpDir, writeJson } from './helpers.js';

const KB = 1024;
const root = tmpDir();
const config = (extra = {}) => parseConfig({ read_roots: [root], ...extra });
const put = (name, data) => {
  const f = path.join(root, name);
  fs.writeFileSync(f, data);
  return f;
};

async function refused(promise, re, reason) {
  await assert.rejects(promise, (e) => {
    assert.equal(e.name, 'InputError', e.stack);
    assert.match(e.message, re);
    if (reason) assert.equal(e.reason, reason);
    return true;
  });
}

// ~260 KB of log, one stamped line a minute from 00:00 UTC.
const LOG_LINES = Array.from({ length: 4000 }, (_, i) => {
  const t = new Date(Date.UTC(2026, 8, 26) + i * 60000).toISOString().replace('T', ' ').slice(0, 19);
  return `${t} ${i === 2500 ? 'ERROR disk full' : 'INFO all good here, nothing to report'} #${i + 1}`;
});
const log = put('big.log', LOG_LINES.join('\n') + '\n');

test('a plain text file over max_job_bytes, under max_scan_bytes: passes with grep, time or #L; refused without a filter', async () => {
  const c = config({ max_job_bytes: 20 * KB });
  assert.ok(fs.statSync(log).size > 10 * 20 * KB);
  const g = await prepareInput({ mode: 'extract', task: 't', files: [log], grep: { pattern: 'ERROR', context: 1 } }, { config: c });
  assert.deepEqual(
    g.kept[0].items.filter((it) => it.kind === 'line').map((it) => it.n),
    [2500, 2501, 2502],
  );
  assert.equal(g.files[0].lines_total, 4000);
  assert.equal(g.files[0].matches, 1);
  const t = await prepareInput({ mode: 'extract', task: 't', files: [log], time: { since: '2026-09-26T10:00:00Z', until: '2026-09-26T10:05:00Z' } }, { config: c, now: Date.UTC(2026, 9, 1) });
  assert.deepEqual(
    t.kept[0].items.filter((it) => it.kind === 'line').map((it) => it.n),
    [601, 602, 603, 604, 605, 606],
  );
  const r = await prepareInput({ mode: 'extract', task: 't', files: [`${log}#L100-L102`] }, { config: c });
  assert.deepEqual(
    r.kept[0].items.map((it) => it.text),
    ['… (lines 1–99 skipped)', `L100| ${LOG_LINES[99]}`, `L101| ${LOG_LINES[100]}`, `L102| ${LOG_LINES[101]}`, '… (lines from 103 on skipped)'],
  );
  assert.equal(r.files[0].lines_total, null, 'reading stopped after the range');
  assert.equal(r.files[0].bytes, fs.statSync(log).size);
  await refused(
    prepareInput({ mode: 'extract', task: 't', files: [log] }, { config: c }),
    /^kept text after filters over max_job_bytes: more than 20480 bytes by line \d+ of .*big\.log \(stopped reading\); narrow it with grep, time, a #L range or collapse: true \(repeated lines\), or raise max_job_bytes$/,
    'kept text over max_job_bytes',
  );
});

test('a plain text file over max_scan_bytes is refused; max_file_bytes does not limit it', async () => {
  await refused(
    prepareInput({ mode: 'extract', task: 't', files: [log], grep: { pattern: 'ERROR' } }, { config: config({ max_scan_bytes: 100 * KB }) }),
    new RegExp(`^file over max_scan_bytes: .*big\\.log \\(${fs.statSync(log).size} bytes > max_scan_bytes 102400\\); to read it, raise max_scan_bytes \\(grep, time and #L then narrow what goes to the model\\)$`),
  );
  const ok = await prepareInput({ mode: 'extract', task: 't', files: [log], grep: { pattern: 'ERROR', context: 0 } }, { config: config({ max_file_bytes: 1 * KB }) });
  assert.equal(ok.files[0].lines_sent, 1);
});

test('a Word document with a big image and little text: max_file_bytes limits the text, max_doc_bytes the raw file', async () => {
  const image = crypto.randomBytes(1024 * KB);
  const small = put('small.docx', docxBytes(['Contract no. 7', 'Price: 100'], { image }));
  assert.ok(fs.statSync(small).size > 1024 * KB);
  const c = config({ max_file_bytes: 64 * KB });
  const r = await prepareInput({ mode: 'extract', task: 't', files: [small] }, { config: c });
  assert.equal(r.files[0].format, 'docx');
  assert.deepEqual(
    r.kept[0].items.map((it) => it.text),
    ['L1| Contract no. 7', 'L2| Price: 100'],
  );

  const wordy = put('wordy.docx', docxBytes(Array.from({ length: 1000 }, (_, i) => `paragraph ${i} ${'x'.repeat(80)}`), { image }));
  await refused(
    prepareInput({ mode: 'extract', task: 't', files: [wordy] }, { config: c }),
    /^text extracted from the document over max_file_bytes: .*wordy\.docx \(over max_file_bytes 65536\); to read it, raise max_file_bytes$/,
    'text extracted from the document over max_file_bytes',
  );
  await refused(
    prepareInput({ mode: 'extract', task: 't', files: [small] }, { config: config({ max_file_bytes: 64 * KB, max_doc_bytes: 512 * KB }) }),
    new RegExp(`^document over max_doc_bytes \\(raw size, images included\\): .*small\\.docx \\(${fs.statSync(small).size} bytes > max_doc_bytes 524288\\); to read it, raise max_doc_bytes$`),
    'document over max_doc_bytes',
  );
});

test('schema mode: the source copy of a streamed file holds the lines sent, with their numbers', async () => {
  const input = await prepareInput(
    { mode: 'schema', schema: JSON.stringify({ error: 'string' }), task: 't', files: [log], grep: { pattern: 'ERROR', context: 1 } },
    { config: config() },
  );
  const results = path.join(tmpDir(), 'results');
  const id = '2026-09-26_000000-schema-abcdef';
  await writeSources(results, id, input.sourceCopies);
  const index = await readSourcesIndex(results, id);
  assert.equal(index[0].lines, 4000);
  assert.equal(index[0].lines_kept, 3);
  assert.equal(index[0].bytes, fs.statSync(log).size);
  assert.equal(index[0].sha256, crypto.createHash('sha256').update(fs.readFileSync(log)).digest('hex'));
  assert.deepEqual(await readSourceLines(results, id, 1), [`L2500| ${LOG_LINES[2499]}`, `L2501| ${LOG_LINES[2500]}`, `L2502| ${LOG_LINES[2501]}`]);

  // A #L range stops the reading; the sha256 still covers the whole file.
  const ranged = await prepareInput({ mode: 'schema', schema: JSON.stringify({ error: 'string' }), task: 't', files: [`${log}#L1-L2`] }, { config: config() });
  assert.equal(ranged.sourceCopies[0].sha256, index[0].sha256);
  assert.equal(ranged.sourceCopies[0].linesTotal, null);
});

// ---- the setting, its sources and the max_file_bytes migration note ----

test('max_scan_bytes: 1 GiB by default; settings file, CHEAP_EYES_MAX_SCAN_BYTES and `cheap-eyes set`', () => {
  assert.equal(parseConfig({}).max_scan_bytes, 1024 * 1024 * 1024);
  assert.equal(scanBytesFromEnv({ CHEAP_EYES_MAX_SCAN_BYTES: ' 5000 ' }), 5000);
  assert.equal(scanBytesFromEnv({ CHEAP_EYES_MAX_SCAN_BYTES: '' }), undefined);
  for (const bad of ['0', '-1', '1e9', '1.5', 'big', '99999999999999999999']) {
    assert.throws(() => scanBytesFromEnv({ CHEAP_EYES_MAX_SCAN_BYTES: bad }), (e) => {
      assert.equal(e.name, 'ConfigError');
      assert.equal(e.envVar, 'CHEAP_EYES_MAX_SCAN_BYTES');
      assert.match(e.message, /^env CHEAP_EYES_MAX_SCAN_BYTES: must be a positive whole number of bytes, got /);
      return true;
    });
  }
  const d = tmpDir();
  const file = writeJson(path.join(d, 'cfg.json'), { max_scan_bytes: 7000 });
  const env = isolatedEnv(path.join(d, 'home'), { CHEAP_EYES_CONFIG: file });
  const fromFile = loadConfig({ env, cwd: d, homedir: path.join(d, 'home') });
  assert.equal(fromFile.config.max_scan_bytes, 7000);
  assert.equal(fromFile.sources.max_scan_bytes, 'file');
  const fromEnv = loadConfig({ env: { ...env, CHEAP_EYES_MAX_SCAN_BYTES: '9000' }, cwd: d, homedir: path.join(d, 'home') });
  assert.equal(fromEnv.config.max_scan_bytes, 9000);
  assert.equal(fromEnv.sources.max_scan_bytes, 'env CHEAP_EYES_MAX_SCAN_BYTES');
  assert.ok(SETTABLE.includes('max_scan_bytes'));
  const set = spawnSync(process.execPath, [...CLI_ARGS, 'set', 'max_scan_bytes', '123456'], { env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ...env }, cwd: d, encoding: 'utf8' });
  assert.equal(set.status, 0, set.stdout + set.stderr);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).max_scan_bytes, 123456);
});

test('max_file_bytes set in the settings file: check-config and eyes_stats say what it limits now; nothing when it is not set', async () => {
  const d = tmpDir();
  const home = path.join(d, 'home');
  const NOTE = 'max_file_bytes 4194304 (settings file) now limits only text extracted from documents (and UTF-16 text and pages, read whole); plain text files are read as a stream and limited by max_scan_bytes (1073741824)';
  const check = (cfg) => {
    const file = writeJson(path.join(d, `cfg-${Object.keys(cfg).length}.json`), { read_roots: [root], ...cfg });
    const env = isolatedEnv(home, { HOME: home, USERPROFILE: home, CHEAP_EYES_CONFIG: file, CHEAP_EYES_STATE_DIR: path.join(d, 'state') });
    const r = spawnSync(process.execPath, [...CLI_ARGS, 'check-config'], { env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ...env }, cwd: d, encoding: 'utf8' });
    return { out: r.stdout + r.stderr, loaded: loadConfig({ env, cwd: d, homedir: home }) };
  };
  const set = check({ max_file_bytes: 4 * 1024 * 1024 });
  assert.ok(set.out.includes(`note:           ${NOTE}`), set.out);
  assert.match(set.out, /limits: +plain text file 1073741824 B \(max_scan_bytes\), job 5242880 B/);
  assert.match(set.out, /documents: +raw 52428800 B \(max_doc_bytes\), extracted text 4194304 B \(max_file_bytes\)/);
  const unset = check({});
  assert.doesNotMatch(unset.out, /now limits only/);

  const offline = async () => {
    throw new TypeError('offline');
  };
  const stats = async (loaded) => (await eyesStats({}, { ...loaded, stateDir: { path: path.join(d, 'state') }, resultsDir: path.join(d, 'state', 'results') }, { key: null, fetch: offline })).split('\n');
  assert.ok((await stats(set.loaded)).includes(`note: ${NOTE}`));
  assert.ok(!(await stats(unset.loaded)).some((l) => l.includes('now limits only')));
});

// The app options → the settings file, with the jq program of run.sh.
const RUN_SH = fs.readFileSync(path.join(import.meta.dirname, '..', 'ha-addon', 'cheap_eyes', 'run.sh'), 'utf8');
const JQ = /\njq '\n([\s\S]*?)\n' "\$\{OPTIONS\}" > "\$\{CONFIG\}"/.exec(RUN_SH)?.[1];
const HAS_JQ = spawnSync('jq', ['--version']).status === 0;

test('max_extract_chunk_bytes is a positive byte limit with a default, set and check-config', () => {
  assert.equal(parseConfig({}).max_extract_chunk_bytes, 180000);
  assert.throws(() => parseConfig({ max_extract_chunk_bytes: 0 }), /max_extract_chunk_bytes/);
  assert.throws(() => parseConfig({ max_extract_chunk_bytes: 1.5 }), /max_extract_chunk_bytes/);
  const d = tmpDir();
  const file = writeJson(path.join(d, 'cfg.json'), { read_roots: [d] });
  const env = isolatedEnv(path.join(d, 'home'), { CHEAP_EYES_CONFIG: file, CHEAP_EYES_STATE_DIR: path.join(d, 'state') });
  const cli = (...args) => spawnSync(process.execPath, [...CLI_ARGS, ...args], { env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ...env }, cwd: d, encoding: 'utf8' });
  assert.ok(SETTABLE.includes('max_extract_chunk_bytes'));
  const set = cli('set', 'max_extract_chunk_bytes', '123456');
  assert.equal(set.status, 0, set.stderr);
  const loaded = loadConfig({ env, cwd: d, homedir: path.join(d, 'home') });
  assert.equal(loaded.config.max_extract_chunk_bytes, 123456);
  assert.equal(loaded.sources.max_extract_chunk_bytes, 'file');
  assert.match(cli('check-config').stdout, /123456 B \(max_extract_chunk_bytes\)/);
});

test('set, check-config and server startup warn when the extract limit is below 10000 bytes', () => {
  const root = tmpDir();
  const file = writeJson(path.join(root, 'config.json'), { read_roots: [root] });
  const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ...isolatedEnv(root, { CHEAP_EYES_CONFIG: file, CHEAP_EYES_STATE_DIR: path.join(root, 'state') }) };
  const cli = (...args) => spawnSync(process.execPath, [...CLI_ARGS, ...args], { env, cwd: root, encoding: 'utf8' });
  for (const args of [['set', 'max_extract_chunk_bytes', '180'], ['check-config'], []]) {
    const out = cli(...args);
    assert.equal(out.status, 0, out.stderr);
    assert.match(out.stdout + out.stderr, /warning: max_extract_chunk_bytes.*180.*bytes/i);
  }
  assert.doesNotMatch(cli('set', 'max_extract_chunk_bytes', '10000').stdout, /warning: max_extract_chunk_bytes/);
});

test('Home Assistant app: optional extract chunk limit and matching default', () => {
  const yaml = fs.readFileSync(path.join(import.meta.dirname, '..', 'ha-addon', 'cheap_eyes', 'config.yaml'), 'utf8');
  assert.match(yaml, /\n {2}max_extract_chunk_bytes: 180000\n/);
  assert.match(yaml, /\n {2}max_extract_chunk_bytes: int\(1,\)\?\n/);
  const tr = fs.readFileSync(path.join(import.meta.dirname, '..', 'ha-addon', 'cheap_eyes', 'translations', 'en.yaml'), 'utf8');
  assert.match(tr, /\n {2}max_extract_chunk_bytes:\n {4}name: /);
});

test('Home Assistant app: absent and null extract chunk limits use the server default', { skip: !HAS_JQ && 'jq is not installed' }, () => {
  const options = { read_roots: ['/share'], models: [], defaults: {}, max_price_usd_per_mtok: {}, daily_budget_usd: 1, results_retention_days: 14, export_retention_days: 0, time_default_tz: 'UTC', url_input: true, log_level: 'info' };
  for (const [extra, expected] of [[{}, 180000], [{ max_extract_chunk_bytes: null }, 180000], [{ max_extract_chunk_bytes: 5000 }, 5000]]) {
    const r = spawnSync('jq', [JQ], { input: JSON.stringify({ ...options, ...extra }), encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    const mapped = JSON.parse(r.stdout);
    assert.equal(mapped.max_extract_chunk_bytes, extra.max_extract_chunk_bytes ?? undefined);
    assert.equal(parseConfig(mapped, { platform: 'linux' }).max_extract_chunk_bytes, expected);
  }
});

test('Home Assistant app: max_scan_bytes option defaults to the server default', () => {
  assert.ok(JQ, 'the jq program of run.sh');
  const yaml = fs.readFileSync(path.join(import.meta.dirname, '..', 'ha-addon', 'cheap_eyes', 'config.yaml'), 'utf8');
  assert.equal(Number(/\n {2}max_scan_bytes: (\d+)\n/.exec(yaml)[1]), parseConfig({}).max_scan_bytes);
  assert.match(yaml, /\n {2}max_scan_bytes: int\(1,\)\?\n/);
  assert.doesNotMatch(yaml, /max_file_bytes/, 'the app has no max_file_bytes option: no value to migrate');
});

test('Home Assistant app: the options map to max_scan_bytes; max_file_bytes is never written', { skip: !HAS_JQ && 'jq is not installed' }, () => {
  const options = { read_roots: ['/share'], models: [], defaults: {}, max_price_usd_per_mtok: {}, daily_budget_usd: 1, results_retention_days: 14, export_retention_days: 0, time_default_tz: 'UTC', url_input: true, log_level: 'info' };
  const map = (o) => {
    const r = spawnSync('jq', [JQ], { input: JSON.stringify(o), encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout);
  };
  const withValue = map({ ...options, max_scan_bytes: 5000 });
  assert.equal(withValue.max_scan_bytes, 5000);
  assert.equal(parseConfig(withValue, { platform: 'linux' }).max_scan_bytes, 5000);
  const without = map(options);
  assert.equal('max_scan_bytes' in without, false);
  assert.equal(parseConfig(without, { platform: 'linux' }).max_scan_bytes, 1024 * 1024 * 1024);
  for (const out of [withValue, without]) assert.equal('max_file_bytes' in out, false);
});

test('Home Assistant app: text_charset_fallback option; empty is off, the default is left to the server', () => {
  const yaml = fs.readFileSync(path.join(import.meta.dirname, '..', 'ha-addon', 'cheap_eyes', 'config.yaml'), 'utf8');
  assert.match(yaml, /\n {2}text_charset_fallback: windows-1251\n/);
  assert.match(yaml, /\n {2}text_charset_fallback: str\?\n/);
  const tr = fs.readFileSync(path.join(import.meta.dirname, '..', 'ha-addon', 'cheap_eyes', 'translations', 'en.yaml'), 'utf8');
  assert.match(tr, /\n {2}text_charset_fallback:\n {4}name: /);
});

test('Home Assistant app: the options map to text_charset_fallback', { skip: !HAS_JQ && 'jq is not installed' }, () => {
  const options = { read_roots: ['/share'], models: [], defaults: {}, max_price_usd_per_mtok: {}, daily_budget_usd: 1, results_retention_days: 14, export_retention_days: 0, time_default_tz: 'UTC', url_input: true, log_level: 'info' };
  const map = (o) => {
    const r = spawnSync('jq', [JQ], { input: JSON.stringify(o), encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout);
  };
  for (const [given, written, resolved] of [
    ['windows-1251', undefined, 'windows-1251'],
    ['Windows-1251', undefined, 'windows-1251'],
    ['koi8-r', 'koi8-r', 'koi8-r'],
    ['', 'off', null],
    [undefined, 'off', null],
  ]) {
    const out = map(given === undefined ? options : { ...options, text_charset_fallback: given });
    assert.equal(out.text_charset_fallback, written, String(given));
    assert.equal(parseConfig(out, { platform: 'linux' }).text_charset_fallback, resolved, String(given));
  }
});

test('Home Assistant app: confirm_over_usd option defaults to the server default and may be empty', () => {
  const yaml = fs.readFileSync(path.join(import.meta.dirname, '..', 'ha-addon', 'cheap_eyes', 'config.yaml'), 'utf8');
  assert.equal(Number(/\n {2}confirm_over_usd: ([\d.]+)\n/.exec(yaml)[1]), parseConfig({}).confirm_over_usd);
  assert.match(yaml, /\n {2}confirm_over_usd: float\(0\.0001,\)\?\n/);
  const tr = fs.readFileSync(path.join(import.meta.dirname, '..', 'ha-addon', 'cheap_eyes', 'translations', 'en.yaml'), 'utf8');
  assert.match(tr, /\n {2}confirm_over_usd:\n {4}name: /);
});

test('Home Assistant app: the options map to confirm_over_usd; empty is null (off)', { skip: !HAS_JQ && 'jq is not installed' }, () => {
  const options = { read_roots: ['/share'], models: [], defaults: {}, max_price_usd_per_mtok: {}, daily_budget_usd: 1, results_retention_days: 14, export_retention_days: 0, time_default_tz: 'UTC', url_input: true, log_level: 'info' };
  const map = (o) => {
    const r = spawnSync('jq', [JQ], { input: JSON.stringify(o), encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout);
  };
  assert.equal(parseConfig(map({ ...options, confirm_over_usd: 0.5 }), { platform: 'linux' }).confirm_over_usd, 0.5);
  const cleared = map(options);
  assert.equal(cleared.confirm_over_usd, null);
  assert.equal(parseConfig(cleared, { platform: 'linux' }).confirm_over_usd, null);
});
