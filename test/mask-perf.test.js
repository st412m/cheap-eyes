// Hostile inputs for the masker. scan-secrets:allow-file
// Every rule must stay linear: a 2 MB single-line file must not stall the event loop.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Masker } from '../src/mask.js';

const N = 2 * 1024 * 1024;
const rep = (s) => s.repeat(Math.ceil(N / s.length)).slice(0, N);
const INPUTS = {
  'a×N': rep('a'),
  'aB3_-×N': rep('aB3_-'),
  'a.×N': rep('a.'),
  'base64 with /': rep('Ab3/+x9Z'),
};
const LIMIT_MS = 1000;

function timed(fn) {
  const t = performance.now();
  fn();
  return performance.now() - t;
}

test('each rule on the 2 MB inputs: under 1 s in total', () => {
  const rules = new Masker().rules;
  for (const [name, re] of rules) {
    let total = 0;
    for (const s of Object.values(INPUTS)) {
      total += timed(() => {
        re.lastIndex = 0;
        s.replace(re, (m) => m);
      });
    }
    assert.ok(total < LIMIT_MS, `rule ${name}: ${total.toFixed(0)} ms`);
  }
});

test('the whole Masker on the 2 MB inputs: under 1 s in total', () => {
  let total = 0;
  const per = {};
  for (const [name, s] of Object.entries(INPUTS)) {
    const dt = timed(() => new Masker().maskText(s));
    per[name] = Math.round(dt);
    total += dt;
  }
  assert.ok(total < LIMIT_MS, `Masker: ${total.toFixed(0)} ms ${JSON.stringify(per)}`);
});

test('key–value rule on hostile shapes stays linear', () => {
  const hostile = [rep('password:"'), rep("password: '"), rep('a:'), 'a' + ' '.repeat(N) + ':', rep('password: x ')];
  let total = 0;
  for (const s of hostile) total += timed(() => new Masker().maskText(s));
  assert.ok(total < 2 * LIMIT_MS, `${total.toFixed(0)} ms`);
});

for (const [i, unit] of ['token_count=1 ', 'user=bob ', 'password:"', 'AKIA', 'xoxb-', 'a = '].entries()) {
  test('mask 0.4.2 perf: hostile input ' + i + ' under 1 s', () => {
    const input = rep(unit);
    for (const [name, re] of new Masker().rules) {
      const ms = timed(() => {
        re.lastIndex = 0;
        input.replace(re, (m) => m);
      });
      assert.ok(ms < LIMIT_MS, name + ': ' + ms.toFixed(0) + ' ms');
    }
    const ms = timed(() => new Masker().maskText(input));
    assert.ok(ms < LIMIT_MS, 'Masker: ' + ms.toFixed(0) + ' ms');
  });
}

for (const [i, unit] of ['user="a ', 'a="b" ', "a='", 'a="x=\'', 'msg="token: " '].entries()) {
  test('mask 3b perf: quoted hostile input ' + i + ' under 2 s', (t) => {
    const ms = timed(() => new Masker().maskText(rep(unit)));
    t.diagnostic('input ' + i + ': ' + ms.toFixed(2) + ' ms');
    assert.ok(ms < 2000, 'Masker: ' + ms.toFixed(2) + ' ms');
  });
}

const PASS2_INPUTS = [
  'curl -u ', 'mysql ', 'sshpass -p ', '--token ', '<password>', '<a b ',
  '\\', String.raw`\"a\":\"`, String.raw`\\\"password\\\":\\\"`,
  'Cookie:', '_gitlab_session=', 'пароль a ', 'password=${', 'password=${A:-${B:-', '?sig=', 'AccountKey=',
  'https://hooks.slack.com/services/', 'https://discord.com/api/v10/webhooks/',
  'glpat-', 'pypi-', 'npm_', 'hf_model ', 'dckr_pat_', 'dop_v1_', 'sk_live_', 'whsec_',
  'xapp-', 'xoxc-', 'xoxd-', 'AIza', 'SG.a', 't1.a', 'sntrys_', 'sntryu_',
  'hvs.', 'hvb.', 'glsa_', 'tskey-auth-', 'AGE-SECRET-KEY-1', 'ATATT3', 'ntn_', 'figd_',
  'PMAK-', 'shpat_', 'dapi', 'pul-', '.atlasv1.', 'ops_', 'gsk_', 'xai-',
  '$2b$12$', '$5$rounds=', '$y$', '$apr1$', '$argon2id$v=',
];

for (const [i, unit] of PASS2_INPUTS.entries()) {
  test('pass 2 perf: input ' + i + ' under 2 s', (t) => {
    const bytes = Buffer.byteLength(unit);
    const input = unit.repeat(Math.floor(N / bytes)) + ' '.repeat(N % bytes);
    const ms = timed(() => new Masker().maskText(input));
    t.diagnostic(JSON.stringify(unit) + ': ' + ms.toFixed(2) + ' ms');
    assert.ok(ms < 2000, 'Masker: ' + ms.toFixed(2) + ' ms');
  });
}

const PASS2B_INPUTS = [
  '| password ', '| password \\|', '**password**', '"Cookie":"', '"Set-Cookie": ["',
  String.raw`\"Cookie\":\"`, '<a name="', '&lt;password&gt;', 'MQTT_PASS=', 'pass: ',
  'curl -', 'curl -sSu ', 'docker --context docker ', 'redis-cli -a ',
  'npm_', 'hf_', 'gsk_', 'xai-', 'ntn_', 'AIza', 'SG.a',
];

for (const [i, unit] of PASS2B_INPUTS.entries()) {
  test('pass 2b perf: input ' + i + ' under 2 s', (t) => {
    const ms = timed(() => new Masker().maskText(rep(unit)));
    t.diagnostic('pass 2b ' + JSON.stringify(unit) + ': ' + ms.toFixed(2) + ' ms');
    assert.ok(ms < 2000, 'Masker: ' + ms.toFixed(2) + ' ms');
  });
}
