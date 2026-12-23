// Hostile inputs for the masker. scan-secrets:allow-file
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { isMainThread, parentPort, Worker } from 'node:worker_threads';
import { Masker } from '../src/mask.js';

const SIZE = 2 * 1024 * 1024;
const WATCHDOG_MS = 60_000;
let worker;

async function runWithWatchdog(name, task, timeoutMs = WATCHDOG_MS) {
  const active = worker ??= new Worker(new URL(import.meta.url));
  const result = Promise.withResolvers();
  const deadline = (ms) => setTimeout(() => result.reject(new Error(`${name} exceeded ${ms} ms`)), ms);
  let timer = deadline(WATCHDOG_MS);
  const onMessage = (message) => {
    if (message === 'starting quadratic regex') {
      clearTimeout(timer);
      timer = deadline(timeoutMs);
    } else {
      result.resolve();
    }
  };
  const onExit = (code) => result.reject(new Error(`${name}: worker exited with code ${code}`));
  active.on('message', onMessage);
  active.once('error', result.reject);
  active.once('exit', onExit);
  try {
    active.postMessage(task);
    await result.promise;
  } catch (error) {
    worker = undefined;
    await active.terminate();
    throw error;
  } finally {
    clearTimeout(timer);
    active.off('message', onMessage);
    active.off('error', result.reject);
    active.off('exit', onExit);
  }
}

function repeated(unit) {
  return unit.repeat(Math.floor(SIZE / Buffer.byteLength(unit)));
}

const HOSTILE_PREFIXES = [
  'a', 'aB3_-', 'a.', 'Ab3/+x9Z', 'token_count=1 ', 'user=bob ', 'password:"', 'AKIA', 'xoxb-', 'a = ',
  "password: '", 'a:', 'password: x ', 'user="a ', 'a="b" ', "a='", 'a="x=\'', 'msg="token: " ',
  'curl -u ', 'mysql ', 'sshpass -p ', '--token ', '<password>', '<a b ',
  '\\', String.raw`\"a\":\"`, String.raw`\\\"password\\\":\\\"`,
  'Cookie:', '_gitlab_session=', 'пароль a ', 'password=${', 'password=${A:-${B:-', '?sig=', 'AccountKey=',
  'https://hooks.slack.com/services/', 'https://discord.com/api/v10/webhooks/',
  'glpat-', 'pypi-', 'npm_', 'hf_model ', 'dckr_pat_', 'dop_v1_', 'sk_live_', 'whsec_',
  'xapp-', 'xoxc-', 'xoxd-', 'AIza', 'SG.a', 't1.a', 'sntrys_', 'sntryu_',
  'hvs.', 'hvb.', 'glsa_', 'tskey-auth-', 'AGE-SECRET-KEY-1', 'ATATT3', 'ntn_', 'figd_',
  'PMAK-', 'shpat_', 'dapi', 'pul-', '.atlasv1.', 'ops_', 'gsk_', 'xai-',
  '$2b$12$', '$5$rounds=', '$y$', '$apr1$', '$argon2id$v=',
  '| password ', '| password \\|', '**password**', '"Cookie":"', '"Set-Cookie": ["',
  String.raw`\"Cookie\":\"`, '<a name="', '&lt;password&gt;', 'MQTT_PASS=', 'pass: ',
  'curl -', 'curl -sSu ', 'docker --context docker ', 'redis-cli -a ', 'hf_',
];

if (isMainThread) {
  after(() => worker?.terminate());
  test('the watchdog stops a quadratic regex on 2 MiB', async () => {
    const name = 'quadratic regex on 2 MiB of a';
    const limit = 250;
    await assert.rejects(runWithWatchdog(name, { quadratic: true }, limit), { message: `${name} exceeded ${limit} ms` });
  });

  test('masking finishes on a long run of spaces between a key and colon', (t) => runWithWatchdog(t.name, {}));
  for (const unit of HOSTILE_PREFIXES) {
    test(`masking finishes on repeated ${JSON.stringify(unit)}`, (t) => runWithWatchdog(t.name, { unit }));
  }
} else {
  parentPort.on('message', ({ unit, quadratic }) => {
    if (quadratic) {
      const input = repeated('a');
      parentPort.postMessage('starting quadratic regex');
      input.match(/a+z/g);
    } else {
      const input = unit === undefined ? 'a' + ' '.repeat(SIZE - 2) + ':' : repeated(unit);
      new Masker().maskText(input);
    }
    parentPort.postMessage('done');
  });
}
