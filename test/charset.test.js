// text_charset_fallback: the setting, its sources and what a job shows. No network.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { charsetFromEnv, loadConfig, parseConfig } from '../src/config.js';
import { readSourcesIndex, writeSources } from '../src/sources.js';
import { prepareInput } from '../src/run.js';
import { SETTABLE } from '../src/set.js';
import { CLI_ARGS, isolatedEnv, tmpDir, writeJson } from './helpers.js';

const CP1251 = Buffer.from([0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2, 0x0d, 0x0a, 0xec, 0xe8, 0xf0, 0x0a]); // "Привет\r\nмир\n"

test('text_charset_fallback: windows-1251 by default; any WHATWG label; null, "" and "off" switch it off; an unknown label is refused', () => {
  assert.equal(parseConfig({}).text_charset_fallback, 'windows-1251');
  assert.equal(parseConfig({ text_charset_fallback: 'cp1251' }).text_charset_fallback, 'windows-1251');
  assert.equal(parseConfig({ text_charset_fallback: ' KOI8-R ' }).text_charset_fallback, 'koi8-r');
  assert.equal(parseConfig({ text_charset_fallback: 'latin1' }).text_charset_fallback, 'windows-1252');
  for (const off of [null, '', 'off', 'OFF']) assert.equal(parseConfig({ text_charset_fallback: off }).text_charset_fallback, null, String(off));
  assert.throws(
    () => parseConfig({ text_charset_fallback: 'no-such-charset' }),
    (e) => {
      assert.equal(e.name, 'ConfigError');
      assert.match(e.message, /text_charset_fallback.*not a charset this Node can decode/s);
      return true;
    },
  );
  assert.throws(() => parseConfig({ text_charset_fallback: 1251 }), /text_charset_fallback/);
});

test('text_charset_fallback: settings file, CHEAP_EYES_TEXT_CHARSET_FALLBACK and `cheap-eyes set`', () => {
  assert.equal(charsetFromEnv({}), undefined);
  assert.equal(charsetFromEnv({ CHEAP_EYES_TEXT_CHARSET_FALLBACK: 'koi8-r' }), 'koi8-r');
  assert.equal(charsetFromEnv({ CHEAP_EYES_TEXT_CHARSET_FALLBACK: 'off' }), null);
  assert.throws(() => charsetFromEnv({ CHEAP_EYES_TEXT_CHARSET_FALLBACK: 'nope' }), (e) => e.name === 'ConfigError' && e.envVar === 'CHEAP_EYES_TEXT_CHARSET_FALLBACK');
  const d = tmpDir();
  const file = writeJson(path.join(d, 'cfg.json'), { text_charset_fallback: 'iso-8859-5' });
  const env = isolatedEnv(path.join(d, 'home'), { CHEAP_EYES_CONFIG: file });
  const fromFile = loadConfig({ env, cwd: d, homedir: path.join(d, 'home') });
  assert.equal(fromFile.config.text_charset_fallback, 'iso-8859-5');
  assert.equal(fromFile.sources.text_charset_fallback, 'file');
  const fromEnv = loadConfig({ env: { ...env, CHEAP_EYES_TEXT_CHARSET_FALLBACK: 'off' }, cwd: d, homedir: path.join(d, 'home') });
  assert.equal(fromEnv.config.text_charset_fallback, null);
  assert.equal(fromEnv.sources.text_charset_fallback, 'env CHEAP_EYES_TEXT_CHARSET_FALLBACK');
  assert.ok(SETTABLE.includes('text_charset_fallback'));
  const cli = (...args) => spawnSync(process.execPath, [...CLI_ARGS, ...args], { env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ...env, CHEAP_EYES_STATE_DIR: path.join(d, 'state') }, cwd: d, encoding: 'utf8' });
  const set = cli('set', 'text_charset_fallback', 'koi8-r');
  assert.equal(set.status, 0, set.stdout + set.stderr);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).text_charset_fallback, 'koi8-r');
  const check = cli('check-config');
  assert.match(check.stdout + check.stderr, /\ncharset: +fallback koi8-r \(plain text whose first 64 KiB are not valid UTF-8\)\n/);
  const bad = cli('set', 'text_charset_fallback', 'no-such-charset');
  assert.notEqual(bad.status, 0);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).text_charset_fallback, 'koi8-r', 'a refused value is not written');
});

test('a job: files[], the source index and the header name the charset used and why', async () => {
  const root = tmpDir();
  const f = path.join(root, 'old.log');
  fs.writeFileSync(f, CP1251);
  fs.writeFileSync(path.join(root, 'new.log'), 'привет\n');
  const on = await prepareInput({ mode: 'schema', schema: JSON.stringify({ w: 'string' }), task: 't', files: [f, path.join(root, 'new.log')] }, { config: parseConfig({ read_roots: [root] }) });
  assert.deepEqual(
    on.files.map((x) => [x.encoding, x.encoding_note]),
    [
      ['windows-1251', 'fallback: not valid UTF-8'],
      ['utf-8', undefined],
    ],
  );
  assert.deepEqual(
    on.kept[0].items.map((it) => it.text),
    ['L1| Привет', 'L2| мир'],
  );
  const results = path.join(tmpDir(), 'results');
  const id = '2026-09-26_000000-schema-abcdef';
  await writeSources(results, id, on.sourceCopies);
  const index = await readSourcesIndex(results, id);
  assert.equal(index[0].encoding, 'windows-1251');
  assert.equal(index[0].encoding_note, 'fallback: not valid UTF-8');
  assert.equal(index[1].encoding, 'utf-8');
  assert.equal('encoding_note' in index[1], false);
  const off = await prepareInput({ mode: 'extract', task: 't', files: [f] }, { config: parseConfig({ read_roots: [root], text_charset_fallback: 'off' }) });
  assert.equal(off.files[0].encoding, 'utf-8');
  assert.ok(off.kept[0].items[0].text.includes('�'));
});
