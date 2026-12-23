// All secrets below are fake, built for the tests. scan-secrets:allow-file
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { scanSource } from '../src/input/scan.js';
import { LineReader } from '../src/input/stream.js';
import { isSecretKey, keySegments, Masker } from '../src/mask.js';

// Provider-shaped fakes (sk-, ghp_, github_pat_, JWT, Telegram) are joined at run time,
// so no literal in this file has the shape of a real token for a source scanner.
const j = (...parts) => parts.join('');

function mask(text, extra) {
  const m = new Masker(extra);
  return { out: m.maskText(text), counts: m.counts };
}

const CASES = [
  ['uuid', 'id 123e4567-e89b-12d3-a456-426614174000 x', 'id [uuid] x'],
  ['base64_43', 'peer yAnz5TF+lXXJte14tji3zlMNq+hd2rYUIgJBgB3fBmk= end', 'peer [key] end'],
  // Standard base64 starts with "/" about once in 64 keys.
  ['base64_43', 'peer /Anz5TF+lXXJte14tji3zlMNq+hd2rYUIgJBgB3fBmk= end', 'peer [key] end'],
  ['base64_43', 'PublicKey=/Anz5TF+lXXJte14tji3zlMNq+hd2rYUIgJBgB3fBmk=', 'PublicKey=[key]'],
  ['kv_secret', 'PrivateKey = yAnz5TF+lXXJte14tji3zlMNq+hd2rYUIgJBgB3fBmk=', 'PrivateKey = [token]'],
  ['base64_43', 'pbk kYHfIV2MRt2Q1CrBjCqDMS8d0rPJFqd7kFb5x3fx0A0 end', 'pbk [key] end'],
  ['hex32', 'hash d41d8cd98f00b204e9800998ecf8427e end', 'hash [id] end'],
  ['mixed_alnum', 'tok AbCdEfGhIjKlMnOpQrStUvWxYz0123 end', 'tok [token] end'],
  ['sk_key', 'key ' + j('sk-', 'or-v1-0123456789abcdef0123456789abcdef'), 'key [key]'],
  ['sk_key', 'key ' + j('sk-', 'FAKEfake0123456789'), 'key [key]'],
  ['github_token', j('ghp_', 'FAKEfakeFAKEfake0123456789abcd'), '[token]'],
  ['github_token', j('github_pat_', 'FAKE0123456789_fakeFAKEfake'), '[token]'],
  ['jwt', 'jwt ' + j('eyJhbGciOiJIUzI1NiJ9', '.', 'eyJzdWIiOiIxMjM0In0', '.', 'abcdefghijk'), 'jwt [token]'],
  ['telegram_bot_token', 'bot ' + j('123456789', ':', 'AAEhBP0av18dW3HfzX7xY0123456789abcd') + ' done', 'bot [token] done'],
  ['bearer', 'Bearer abcdefgh12345', 'Bearer [token]'],
  ['auth_header', 'Authorization: Basic dXNlcjpwYXNz', 'Authorization: [token]'],
  ['auth_header', 'curl -H "Authorization: Bearer abc.def.ghi"', 'curl -H "Authorization: [token]"'],
  ['kv_secret', '"db_password": "hunter2", "user": "bob"', '"db_password": "[token]", "user": "bob"'],
  ['kv_secret', "api_key: 'xyz' # c", "api_key: '[token]' # c"],
  ['kv_secret', 'export GITHUB_TOKEN=abc123', 'export GITHUB_TOKEN=[token]'],
  ['kv_secret', 'password = my pass phrase # comment', 'password = [token] # comment'],
  ['kv_secret', 'Client_Secret: s3cr3t', 'Client_Secret: [token]'],
  ['kv_secret', '  mqtt_passwd: hello', '  mqtt_passwd: [token]'],
  ['kv_secret', 'PRIVATE_KEY="abc"', 'PRIVATE_KEY="[token]"'],
  ['kv_secret', "'api-key': 'v'", "'api-key': '[token]'"],
  ['kv_secret', 'bot_token: abc', 'bot_token: [token]'],
  ['kv_secret', '{"accessToken":"abc"}', '{"accessToken":"[token]"}'],
  ['kv_secret', 'apiKey = "abc"', 'apiKey = "[token]"'],
  ['kv_secret', 'APIKey: abc', 'APIKey: [token]'],
  ['kv_secret', 'x-api-key: abc', 'x-api-key: [token]'],
  ['kv_secret', 'client_secret=abc', 'client_secret=[token]'],
  ['kv_secret', 'private_key: abc', 'private_key: [token]'],
  ['kv_secret', 'apikey: abc', 'apikey: [token]'],
  ['kv_secret', 'db_password2: abc', 'db_password2: [token]'],
  ['kv_secret', 'pwd: abc', 'pwd: [token]'],
  ['url_userinfo', 'https://user:pa55@example.com/x', 'https://[token]@example.com/x'],
  ['url_userinfo', 'git clone https://tok3n@example.com/r.git', 'git clone https://[token]@example.com/r.git'],
  ['url_userinfo', 'ss://YWVzLTI1Ni1nY206cGFzcw==@198.51.100.7:8388#tag', 'ss://[token]@198.51.100.7:8388#tag'],
  ['url_userinfo', 'http://<USER>:pa55@proxy.example.com:3128', 'http://[token]@proxy.example.com:3128'],
  ['url_userinfo', 'http://*:pa55@proxy.example.com:3128', 'http://[token]@proxy.example.com:3128'],
  ['url_query', 'vless://x@example.com:443?security=reality&sid=6ba85179&pbk=abcXYZ&fp=chrome', 'vless://[token]@example.com:443?security=reality&sid=[id]&pbk=[key]&fp=chrome'],
];

for (const [name, input, expected] of CASES) {
  test(`mask ${name}: ${input.slice(0, 40)}`, () => {
    const { out, counts } = mask(input);
    assert.equal(out, expected);
    assert.ok(counts[name] >= 1, `counted under ${name}: ${JSON.stringify(counts)}`);
  });
}

test('PEM block body is masked, BEGIN/END kept, one count per block', () => {
  const text = 'a\n-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAA\nAAAA\n-----END OPENSSH PRIVATE KEY-----\nz';
  const { out, counts } = mask(text);
  assert.equal(out, 'a\n-----BEGIN OPENSSH PRIVATE KEY-----\n[key]\n[key]\n-----END OPENSSH PRIVATE KEY-----\nz');
  assert.equal(counts.pem, 1);
});

test('PEM body lines are masked even when only part of the block is selected', () => {
  const lines = ['-----BEGIN RSA PRIVATE KEY-----', 'MIIEow', 'AAAA', '-----END RSA PRIVATE KEY-----'];
  const m = new Masker();
  const out = m.maskLines(lines, [2]);
  assert.equal(out.get(2), '[key]');
  assert.equal(m.counts.pem, 1);
});

test('existing masks stay as they are and are not counted', () => {
  for (const s of ['password: [token]', 'client_secret: <SECRET>', 'Authorization: [token]', 'https://[token]@example.com', 'password: !secret db_password', 'token: null', 'http://<USER>:<PASS>@proxy.example.com:3128', 'http://***:***@proxy.example.com:3128', 'http://<TOKEN>@example.com']) {
    const { out, counts } = mask(s);
    assert.equal(out, s);
    assert.deepEqual(counts, {});
  }
});

test('a token inside a key-value pair is masked once', () => {
  const { out, counts } = mask('api_key: ' + j('sk-', 'or-v1-0123456789abcdef0123456789abcdef'));
  assert.equal(out, 'api_key: [key]');
  assert.deepEqual(counts, { sk_key: 1 });
});

test('key names are compared by segments, not substrings', () => {
  for (const s of ['max_tokens: 4096', 'tokenizer: bpe', 'PWD=/home/example', 'OLDPWD=/tmp', 'passwords_count: 3', 'secretary: Ann', 'keyword: api', 'api_version: 2', 'monkey: 1']) {
    assert.equal(mask(s).out, s, s);
  }
  assert.deepEqual(keySegments('myAPIKey'), ['my', 'api', 'key']);
  assert.deepEqual(keySegments('db.password-2'), ['db', 'password', '2']);
});

test('a "key" segment is secret with api|access|private|secret|client|auth anywhere in the name', () => {
  for (const k of ['api_access_key', 'access_key', 'auth_key', 'AccessKey', 'accesskey', 'key_api', 'client_key', 'secret_key_id']) {
    assert.equal(isSecretKey(k), true, k);
  }
  for (const k of ['cache_key', 'sort_key', 'primary_key', 'keyboard', 'monkey', 'key', 'api_version', 'access_log']) {
    assert.equal(isSecretKey(k), false, k);
  }
  assert.equal(mask('aws_access_key: AKIAFAKE').out, 'aws_access_key: [token]');
  assert.equal(mask('sort_key: name').out, 'sort_key: name');
});

test('YAML block scalar under a secret key: indented body masked, key line kept', () => {
  const text = [
    'service:',
    '  private_key: |',
    '    MIIEvQIBADANBgkqhkiG9w0BAQEFAASC',
    '',
    '    second line of the secret',
    '  user: bob',
    '  password: >-',
    '    folded secret',
    'next: 1',
    '  description: |',
    '    not a secret',
  ].join('\n');
  const { out, counts } = mask(text);
  assert.equal(
    out,
    [
      'service:',
      '  private_key: |',
      '    [token]',
      '',
      '    [token]',
      '  user: bob',
      '  password: >-',
      '    [token]',
      'next: 1',
      '  description: |',
      '    not a secret',
    ].join('\n'),
  );
  assert.equal(counts.kv_secret, 2);
});

test('YAML block in a list item: body indent is measured from the key', () => {
  const { out } = mask('- token: |\n    abc\n- name: x');
  assert.equal(out, '- token: |\n    [token]\n- name: x');
});

test('extra patterns from config', () => {
  const { out, counts } = mask('customer ACME-000123 here', ['ACME-\\d{6}']);
  assert.equal(out, 'customer [token] here');
  assert.equal(counts.extra_1, 1);
});

test('false positives survive', () => {
  const keep = [
    'commit 356a192 fixed it',
    'sha 356a192b7913b04c54574d18c28d46e6395428ab',
    'mac aa:bb:cc:dd:ee:ff and AA-BB-CC-DD-EE-FF',
    'ip 192.0.2.10 and 2001:db8::1 port 198.51.100.7:8123',
    'version 2026.9.1 and v1.2.3-beta',
    'date 2026-09-26 12:00:00.123 and 26.09.2026',
    'path /usr/lib/python3.13/site-packages/homeassistant/components/x.py',
    'C:\\Users\\example\\AppData\\Local\\cheap-eyes\\results',
    'entity sensor.living_room_temperature_humidity_combined',
    'plain words and numbers 1234567890',
    'HomeAssistantConfigFlowHandlerForTheIntegration',
  ];
  for (const s of keep) assert.equal(mask(s).out, s, s);
});

test('masking never changes the number of lines', () => {
  const text = 'a\npassword: x\n-----BEGIN X-----\nq\n-----END X-----\n';
  assert.equal(mask(text).out.split('\n').length, text.split('\n').length);
});

for (const prefix of ['AKIA', 'ASIA']) {
  for (const [label, wrap] of [
    ['alone', (s) => s], ['sentence', (s) => 'found ' + s + ' here'],
    ['comma', (s) => s + ','], ['pair', (s) => 'key = ' + s],
  ]) {
    test('mask 0.4.2 aws_key_id: ' + prefix + ' ' + label, () => {
      const { out, counts } = mask(wrap(j(prefix, 'FAKE', '012345678901')));
      assert.ok(out === wrap('[token]'), 'AWS key id is masked');
      assert.deepEqual(counts, { aws_key_id: 1 });
    });
  }
}

for (const kind of ['a', 'b', 'p', 'r', 's']) {
  for (const [label, wrap] of [
    ['alone', (s) => s], ['sentence', (s) => 'found ' + s + ' here'],
    ['comma', (s) => s + ','], ['pair', (s) => 'key = ' + s],
  ]) {
    test('mask 0.4.2 slack_token: ' + kind + ' ' + label, () => {
      const { out, counts } = mask(wrap(j('xox', kind, '-', 'Fake-0123456789')));
      assert.ok(out === wrap('[token]'), 'Slack token is masked');
      assert.deepEqual(counts, { slack_token: 1 });
    });
  }
}

const kvRegressions = [
  ['user=bob password=', j('hun', 'ter2')],
  ['level=info msg=ok token=', j('abc', '123')],
  ['time: 12:00 password: ', j('hun', 'ter2')],
  ['psql host=db user=bob password=', j('hun', 'ter2')],
  ['max_tokens=5 api_key=', j('abc', 'def')],
  ['token_count=1842 password=', j('hun', 'ter2')],
  ['password: ', j('123', '456')],
  ['password=', j('80', '00')],
  ['token: ', j('483', '920')],
  ['otp_token: ', j('483', '920')],
  ['auth_token: ', j('12345678', '90123456')],
  ['api_key: ', j('1234', '5678')],
  ['client_secret = ', '"' + j('902', '10') + '"', '"[token]"'],
  ['token_count: ', j('a', 'bc')],
  ['password: ', j('123 ', '456 ', 'abc')],
  ['password=', '"' + j('abc ', 'token_count=5 ', 'def') + '"', '"[token]"'],
  ['secret_token_count: ', j('', '5')],
  ['auth_key_token_count: ', j('', '5')],
];
for (const [i, [head, value, replacement = '[token]']] of kvRegressions.entries()) {
  test('mask 0.4.2 kv_secret: case ' + i, () => {
    const { out, counts } = mask(head + value);
    assert.ok(out === head + replacement, 'secret value is masked and preceding pairs stay');
    assert.deepEqual(counts, { kv_secret: 1 });
  });
}

const counterRegressions = [
  'token_count: 1842', 'prompt_token_budget = 8000', '"token_count": 1842,',
  '"token_count": "1842"', 'tokenCount: 7', 'token_ratio: 0.75', 'token_delta=-12',
  'token_limit: 1,842', 'token_limit: 1_842', 'token_count: 1842 of 8000',
  'token_price: 1e-6', 'token_count=1842 status=ok dur=3s',
  "token_budget: '+1_234.50e-2'", 'token_delta: -1_000.25E+2',
];
for (const [i, input] of counterRegressions.entries()) {
  test('mask 0.4.2 counter retained: case ' + i, () => {
    const { out, counts } = mask(input);
    assert.equal(out, input);
    assert.deepEqual(counts, {});
  });
}

for (const [i, input] of [
  j('AKIA', ' short'), j('xox', 'b-short'), j('M', 'AKIA', 'FAKE', '012345678901'),
  j('AKIA', 'FAKE', '012345678901', 'X'), j('AKIA', 'FAKE', '012345678901', '7'),
  j('1', 'ASIA', 'FAKE', '012345678901'), j('a', 'xox', 'b-', 'Fake-0123456789'),
  'max_tokens: 16000', 'user=bob host=db port=5432',
].entries()) {
  test('mask 0.4.2 untouched: case ' + i, () => {
    const { out, counts } = mask(input);
    assert.ok(out === input, 'non-secret neighbour is unchanged');
    assert.deepEqual(counts, {});
  });
}

test('mask 0.4.2 counts one hit per value across rules and pairs', () => {
  const { out, counts } = mask(j('AKIA', 'FAKE', '012345678901') + ' ' + j('xox', 'b-', 'Fake-0123456789') + '\nuser=bob password="' + j('a', 'bc') + '" token="' + j('d', 'ef') + '"');
  assert.ok(out === '[token] [token]\nuser=bob password="[token]" token="[token]"');
  assert.deepEqual(counts, { aws_key_id: 1, slack_token: 1, kv_secret: 2 });
});

const quotedRegressions = [
  ['JSON label prompt', '{"label":"Enter password: ","password":"' + j('hun', 'ter2') + '"}', '{"label":"Enter password: ","password":"[token]"}'],
  ['double-quoted log prompt', 'msg="token: " password="' + j('hun', 'ter2') + '"', 'msg="token: " password="[token]"'],
  ['single-quoted log prompt', "a='token: ' api_key='" + j('abc', 'def') + "'", "a='token: ' api_key='[token]'"],
  ['secret inside quoted message', '{"message":"login user=bob password=' + j('hun', 'ter2') + '","ok":true}', '{"message":"login user=bob password=[token]","ok":true}'],
  ['apostrophe in double quotes', '{"a":"it\'s","password":"' + j('hun', 'ter2') + '"}', '{"a":"it\'s","password":"[token]"}'],
  ['quoted counter before password', 'token_count="5" password="' + j('hun', 'ter2') + '"', 'token_count="5" password="[token]"'],
];
for (const [label, input, expected] of quotedRegressions) {
  test('mask 3b regression: ' + label, () => {
    const { out, counts } = mask(input);
    assert.equal(out, expected);
    assert.deepEqual(counts, { kv_secret: 1 });
  });
}

const OLD_KV = /(?<![A-Za-z0-9_.-])(["']?)([A-Za-z0-9_.-]{1,64})\1([ \t]*[:=][ \t]*)(?:"((?:[^"\\]|\\.)*)"|'([^']*)'|([^\s"',;{}#][^\s,;{}]*(?:[ \t]+[^\s,;{}#][^\s,;{}]*)*))/g;
const OLD_SKIP = /^(?:|null|true|false|none|~|[|>][0-9+-]{0,2}|!secret(?:\s.*)?|\$\{.*\}|\{\{.*\}\})$/i;
const OLD_MASK = /^(?:\[[a-z_]+\]|<[A-Z][A-Z_]*>)$/;

function oldKvMask(text) {
  return text.replace(OLD_KV, (m, q, key, sep, dq, sq, bare) => {
    if (!isSecretKey(key)) return m;
    const value = dq ?? sq ?? bare ?? '';
    if (OLD_SKIP.test(value.trim()) || OLD_MASK.test(value.trim())) return m;
    const wrap = dq !== undefined ? '"' : sq !== undefined ? "'" : '';
    return q + key + q + sep + wrap + '[token]' + wrap;
  });
}

test('mask 3b differential: preserves secrets hidden by 0.4.1 on 20000 seeded strings', () => {
  let state = 0x4123b;
  const next = (n) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return Math.floor((state / 0x100000000) * n);
  };
  const choose = (items) => items[next(items.length)];
  const keys = ['password', 'api_key', 'client_secret', 'otp_token', 'label', 'msg', 'a', 'user', 'token_count', 'prompt_token_budget'];
  const separators = [', ', ',', '; ', ' '];
  let checked = 0;
  const losses = [];
  for (let i = 0; i < 20000; i++) {
    const markers = [];
    const pairs = [];
    for (let k = 0, count = 2 + next(5); k < count; k++) {
      const key = choose(keys);
      const quote = choose(['"', "'", '']);
      const marker = j('sentinel', String(i), 'v', String(k), 'z');
      let value;
      if (['password', 'api_key', 'client_secret', 'otp_token'].includes(key)) {
        value = marker;
        markers.push(marker);
      } else if (['token_count', 'prompt_token_budget'].includes(key)) {
        value = choose(['5', '-12', '1_842', '1e-6']);
      } else {
        value = quote ? choose(['Enter password: ', 'token: ', 'ok', quote === '"' ? "it's" : 'plain']) : 'bob';
      }
      const keyQuote = quote && next(2) ? quote : '';
      pairs.push(keyQuote + key + keyQuote + choose(['=', ':', ': ', ' = ']) + quote + value + quote);
    }
    const input = pairs.join(choose(separators));
    const old = oldKvMask(input);
    const current = mask(input).out;
    for (const marker of markers) {
      if (old.includes(marker)) continue;
      checked++;
      if (current.includes(marker)) losses.push({ sample: i, marker });
    }
  }
  assert.ok(checked > 10000, 'the corpus exercises old-rule masks');
  assert.equal(losses.length, 0, 'old-rule secret losses: ' + JSON.stringify(losses.slice(0, 5)));
});

const fake = j('fake', 'value');
const fakeStorageKey = Buffer.alloc(64, 1).toString('base64');
const fakeHex = (length) => j('a', 'b').repeat(length / 2);
const gitlabPrefixes = [
  'glpat-', 'gloas-', 'gldt-', 'glrt-', 'glrtr-', 'glcbt-', 'gljsrt-', 'glptt-',
  'glft-', 'glimt-', 'glagent-', 'glwt-', 'glsoat-', 'glffct-', 'glhcat-',
];
const tokenShapes = [
  ...gitlabPrefixes.map((prefix) => [prefix, j(prefix, 'a'.repeat(24))]),
  ['PyPI', j('pypi-', 'AgEIcHlwaS5vcmc', 'a_'.repeat(40))],
  ['npm', j('npm_', 'a'.repeat(36))],
  ['Hugging Face', j('hf_', 'a'.repeat(34))],
  ['Docker PAT', j('dckr_pat_', 'a_'.repeat(14))],
  ['Docker OAT', j('dckr_oat_', 'a_'.repeat(14))],
  ...['dop_v1_', 'doo_v1_', 'dor_v1_'].map((prefix) => [prefix, j(prefix, fakeHex(64))]),
  ...['sk_live_', 'rk_live_', 'sk_test_', 'rk_test_', 'whsec_'].map((prefix) => [prefix, j(prefix, 'a'.repeat(24))]),
  ['Slack app', j('xapp-', '1-A123456789-1234567890-', fakeHex(64))],
  ['Slack client', j('xoxc-', '1234567890-', fakeHex(28))],
  ['Slack cookie', j('xoxd-', 'a-'.repeat(15), 'a')],
  ['Google', j('AIza', 'a_'.repeat(17), 'a')],
  ['SendGrid', j('SG.', 'a_'.repeat(11), '.', 'a_'.repeat(21), 'a')],
  ['Yandex Cloud', j('t1.', 'a_'.repeat(101), '==.', 'b-'.repeat(43), '==')],
  ['Sentry organization', j('sntrys_', Buffer.from('{"org":"example","iat":1}').toString('base64'), '_', 'A'.repeat(43))],
  ['Sentry user', j('sntryu_', fakeHex(64))],
  ['Vault service', j('hvs.', 'a'.repeat(24))],
  ['Vault batch', j('hvb.', 'a_'.repeat(40))],
  ['Grafana', j('glsa_', 'a'.repeat(32), '_', fakeHex(8))],
  ['Tailscale', j('tskey-', 'auth-', 'a'.repeat(12), '-', 'b'.repeat(32))],
  ['age', j('AGE-SECRET-KEY-', '1', 'Q'.repeat(58))],
  ['Atlassian', j('ATATT3', 'a_'.repeat(60))],
  ['Notion', j('ntn_', 'a'.repeat(46))],
  ['Figma', j('figd_', 'a-'.repeat(22), 'a')],
  ['Postman', j('PMAK-', fakeHex(24), '-', fakeHex(34))],
  ['Shopify', j('shpat_', fakeHex(32))],
  ['Databricks', j('dapi', fakeHex(32))],
  ['Databricks workspace suffix', j('dapi', fakeHex(32), '-2')],
  ['Pulumi', j('pul-', fakeHex(40))],
  ['Terraform Cloud', j('a'.repeat(14), '.atlasv1.', 'b'.repeat(67))],
  ['1Password', j('ops_', 'a'.repeat(60))],
  ['Groq', j('gsk_', 'a'.repeat(48))],
  ['xAI', j('xai-', 'a'.repeat(80))],
  ...['2a', '2b', '2y'].map((variant) => ['bcrypt ' + variant, j('$', variant, '$12$', 'a'.repeat(53))]),
  ['md5crypt', j('$', '1$', 'salt$', 'a'.repeat(22))],
  ['sha256crypt', j('$', '5$', 'rounds=5000$salt$', 'a'.repeat(43))],
  ['sha512crypt', j('$', '6$', 'salt$', 'a'.repeat(86))],
  ['yescrypt', j('$', 'y$', 'j9T$salt$', 'a'.repeat(43))],
  ['apr1', j('$', 'apr1$', 'salt$', 'a'.repeat(22))],
  ['Argon2', j('$', 'argon2id$v=19$m=65536,t=3,p=4$', 'a'.repeat(22), '$', 'b'.repeat(43))],
];

for (const [label, value] of tokenShapes) {
  test('masks service token shape: ' + label, () => {
    for (const [before, after] of [['', ''], ['found ', ' here'], ['', ', ok'], ['key = ', ''], ['found ', '.']]) {
      const { out, counts } = mask(before + value + after);
      assert.equal(out, before + '[token]' + after);
      assert.equal(Object.values(counts).reduce((sum, n) => sum + n, 0), 1);
    }
  });
}

const slackHook = 'https://hooks.slack.com/services/';
const discordHook = 'https://discord.com/api/webhooks/';
const hookTail = j('a'.repeat(18), '/', 'b'.repeat(68));
const fakeGitHub = j('ghp_', 'A1'.repeat(18));
const overlappingProvider = j('pypi-', 'AgEIcHlwaS5vcmc', 'a'.repeat(22), '-', fakeGitHub, '-opaque-tail');
const escaped = (value, layers) => {
  for (let i = 0; i < layers; i++) value = JSON.stringify(value).slice(1, -1);
  return value;
};

const contextualCases = [
  ['provider token containing another token shape', `published ${overlappingProvider}, ready`, 'published [token], ready'],
  ['provider token inside an enclosing secret', `password="prefix ${overlappingProvider}"`, 'password="[token]"'],
  ['Slack webhook', `${slackHook}${j('T', 'A'.repeat(8), '/B', 'A'.repeat(8), '/', 'a'.repeat(24))}, done`, `${slackHook}[token], done`],
  ['Discord webhook', `GET ${discordHook}${hookTail.replace(/a/g, '1')}?wait=true`, `GET ${discordHook}[token]?wait=true`],
  ['legacy Discord versioned webhook', `https://discordapp.com/api/v10/webhooks/${hookTail.replace(/a/g, '1')}`, 'https://discordapp.com/api/v10/webhooks/[token]'],
  ['Cookie header', `Cookie: sid=${fakeGitHub}; option=${fake}`, 'Cookie: [token]'],
  ['Set-Cookie header', `Set-Cookie: sid=${fake}; Path=/; HttpOnly`, 'Set-Cookie: [token]'],
  ['GitLab session cookie pair', `_gitlab_session=${fake}; mode=dev`, '_gitlab_session=[token]; mode=dev'],
  ['quoted cookie header', `curl -H "cookie: s=${fakeGitHub}; mode=dev" -v`, 'curl -H "cookie: [token]" -v'],
  ['quoted cookie apostrophe', `curl -H "Cookie: user=O'Neil; s=${fake}" -v`, 'curl -H "Cookie: [token]" -v'],
  ['quoted cookie escaped quotes', `curl -H "Cookie: name=\\"${fake}\\"; other=egg" -v`, 'curl -H "Cookie: [token]" -v'],
  ['escaped cookie header', escaped(`"Cookie: sid=${fake}"`, 2), escaped('"Cookie: [token]"', 2)],
  ['long CLI flags', `cmd --password ${fake} --token "${fake} words" --api-key '${fake}' --verbose`, 'cmd --password [token] --token "[token]" --api-key \'[token]\' --verbose', 3],
  ['CLI boolean-shaped password', 'cmd --password false', 'cmd --password [token]'],
  ['curl short user', `curl -s -u user:${fake} https://example.test`, 'curl -s -u user:[token] https://example.test'],
  ['curl long user', `curl --user "user:${fake} words" https://example.test`, 'curl --user "user:[token]" https://example.test'],
  ...['mysql', 'mysqldump', 'mariadb'].map((cmd) => [cmd, `${cmd} -u root -p${fake} db`, `${cmd} -u root -p[token] db`]),
  ['mysql quoted attached password', `mysql -p"${fake} words" db`, 'mysql -p"[token]" db'],
  ['mysql password that starts with dashes', `mysql -p--${fake} db`, 'mysql -p[token] db'],
  ['sshpass', `sshpass -p '${fake}' ssh -p 2222 host`, "sshpass -p '[token]' ssh -p 2222 host"],
  ['password suffixes and keys', `PGPASSWORD=${fake}; dbpasswd=${fake}; passphrase=${fake}; psk=${fake}; presharedkey=${fake}`, 'PGPASSWORD=[token]; dbpasswd=[token]; passphrase=[token]; psk=[token]; presharedkey=[token]', 5],
  ['WireGuard key', `PresharedKey = ${fake}`, 'PresharedKey = [token]'],
  ['Russian keys', `ПАРОЛЬ от базы: ${fake}, Секрет = "${fake}", токен: ${fake}`, 'ПАРОЛЬ от базы: [token], Секрет = "[token]", токен: [token]', 3],
  ['XML element', `<password>${fake}</password>`, '<password>[token]</password>'],
  ['XML boolean-shaped password', '<password>true</password>', '<password>[token]</password>'],
  ['XML namespace and attributes', `<ns:password type="a > b"> ${fake} </ns:password>`, '<ns:password type="a > b"> [token] </ns:password>'],
  ['XML key/value attributes', `<add key="Password" value="${fake}"/>`, '<add key="Password" value="[token]"/>'],
  ['XML name/value reversed', `<add value='${fake}' name='Password'/>`, "<add value='[token]' name='Password'/>"],
  ['Azure connection string', `DefaultEndpointsProtocol=https;AccountName=example;AccountKey=${fakeStorageKey};EndpointSuffix=core.windows.net`, 'DefaultEndpointsProtocol=https;AccountName=example;AccountKey=[token];EndpointSuffix=core.windows.net'],
  ['provider token inside a password', 'password="prefix ' + j('npm_', 'a'.repeat(36)) + '"', 'password="[token]"'],
  ...['X-Amz-Signature', 'X-Goog-Signature', 'sig', 'signature'].map((name) =>
    [name, `https://example.test/?${name}=${fakeHex(32)}&view=1`, `https://example.test/?${name}=[token]&view=1`]),
  ['signature in HTML URL', `https://example.test/?view=1&amp;sig=${fake}`, 'https://example.test/?view=1&amp;sig=[token]'],
  ['signature in escaped JSON', escaped(`{"url":"https://example.test/?sig=${fake}"}`, 2), escaped('{"url":"https://example.test/?sig=[token]"}', 2)],
  ['unquoted placeholder default', 'password: ${VAR:-' + fake + '}', 'password: [token]'],
  ['nested unquoted placeholder default', 'password: ${VAR:-${ALT:-' + fake + '}}', 'password: [token]'],
  ...[':-', '-', ':=', '=', ':+', '+'].map((op) =>
    ['placeholder default ' + op, 'password: "${VAR' + op + fake + '}"', 'password: "[token]"']),
  ['concatenated shell placeholders', 'password: "${A}' + fake + '${B}"', 'password: "[token]"'],
  ['concatenated bare shell placeholders', 'password: ${A}' + fake + '${B}', 'password: [token]'],
  ['concatenated template placeholders', 'password: "{{ x }}' + fake + '{{ y }}"', 'password: "[token]"'],
  ['quoted template literal', `password: "{{ value | default('${fake}') }}"`, 'password: "[token]"'],
  ['literal next to asterisks', `token: ***${fake}`, 'token: [token]'],
  ['variable in plain assignment', 'password: $NAME', 'password: [token]'],
  ['legacy equals CLI file flag', '--token-file=PATH', '--token-file=[token]'],
  ['legacy file key', 'token_file: PATH', 'token_file: [token]'],
];

test('provider masking preserves an existing mask with the same rule name', () => {
  const { out, counts } = mask('[provider_token] ' + overlappingProvider);
  assert.equal(out, '[provider_token] [token]');
  assert.deepEqual(counts, { provider_token: 1 });
});

for (const [label, input, expected, count = 1] of contextualCases) {
  test('masks a secret in context: ' + label, () => {
    const { out, counts } = mask(input);
    assert.equal(out, expected);
    assert.equal(Object.values(counts).reduce((sum, n) => sum + n, 0), count);
  });
}

for (const layers of [1, 2]) {
  test('masks an escaped JSON secret with ' + layers + ' layers', () => {
    const before = `{"password":"${fake}", "nested":{"api_key":345,"token":null,"token_count":12},"ok":true}`;
    const after = '{"password":"[token]", "nested":{"api_key":[token],"token":null,"token_count":12},"ok":true}';
    const { out, counts } = mask(escaped(before, layers));
    assert.equal(out, escaped(after, layers));
    assert.equal(Object.values(counts).reduce((sum, n) => sum + n, 0), 2);
  });
}

test('masking preserves placeholders, lookalikes and non-secret options', () => {
  for (const line of [
    '--token-file PATH', '--password-file PATH', '--password <value>', '--token $TOKEN',
    '--password --other-flag', '--max-tokens 4096', '--token-count 12',
    '<password/>', '<password></password>', '<token_count>12</token_count>',
    't1.micro', 't1.example.com', 'SG.txt', 'hf_model', 'sk_live_', 'glpat-',
    'секретарь: Анна', 'токенизатор: bpe', 'паролей: 3',
    'ssh -p 2222 host', 'docker run -p 80:80', 'mkdir -p dir', 'mysql -P 3306',
    'docker run -u 1000:1000', 'mysql -p db', 'mysql -p -h host', 'curl --user user',
    'cookie: opts.cookie', 'Cookie: [token]', 'token: ***', 'password: ${VAR}',
    'password: "{{ value }}"', 'password: {{ value }}', 'password: "<SECRET>"',
    'password: !secret name', 'password: null', 'password: [token]', fakeHex(40),
    'curl --token "${NAME}"', 'curl --token \'!secret name\'',
    'pgpassword_file: PATH', 'psk_path: PATH', 'AccountKey=<account-key>',
  ]) {
    assert.deepEqual(mask(line), { out: line, counts: {} }, line);
  }
});

const cookieArray = `{"set-cookie":["sid=${fake}","opts","refresh=${fake}"]}`;
const maskedCookieArray = '{"set-cookie":["[token]","opts","[token]"]}';
const pass2bCases = [
  ['JSON Cookie', `{"Cookie": "session=${fake}; a=b"}`, '{"Cookie": "[token]"}'],
  ['dictionary Cookie', `{'Cookie': 'sid=${fake}'}`, "{'Cookie': '[token]'}"],
  ['nested Cookie', `"headers":{"cookie":"sid=${fake}"}`, '"headers":{"cookie":"[token]"}'],
  ['escaped Cookie', escaped(`{"Cookie":"sid=${fake}"}`, 1), escaped('{"Cookie":"[token]"}', 1)],
  ['escaped Set-Cookie', escaped(`{"Set-Cookie":"sid=${fake}"}`, 2), escaped('{"Set-Cookie":"[token]"}', 2)],
  ['cookie array', cookieArray, maskedCookieArray, 2],
  ['escaped cookie array', escaped(cookieArray, 2), escaped(maskedCookieArray, 2), 2],
  ['cookie array with a provider token', `{"cookie":["sid=${fakeGitHub}"]}`, '{"cookie":["[token]"]}'],
  ['bold key', `**password**: ${fake}`, '**password**: [token]'],
  ['underscored key', `__password__: ${fake}`, '__password__: [token]'],
  ['italic key', `*password*: ${fake}`, '*password*: [token]'],
  ['colon inside emphasis', `**password:** ${fake}`, '**password:** [token]'],
  ['code key and value', '\`password\`: \`' + fake + '\`', '\`password\`: \`[token]\`'],
  ['code key only', '\`password\`: ' + fake, '\`password\`: [token]'],
  ['table secret cell', `| password | ${fake} | label |`, '| password | [token] | label |'],
  ['table header treated as a line', '| password | description |', '| password | [token] |'],
  ['table escaped pipe', `| **password** | ${fake}\\|more | comment |`, '| **password** | [token] | comment |'],
  ['table Russian key', `| пароль от базы | ${fake} |`, '| пароль от базы | [token] |'],
  ['table two fields', `| password | ${fake} | api_key | ${fake} |`, '| password | [token] | api_key | [token] |', 2],
  ['compound pass', `MQTT_PASS=${fake}; db_pass: '${fake}'; smtpPass = ${fake}`, "MQTT_PASS=[token]; db_pass: '[token]'; smtpPass = [token]", 3],
  ['pass after status', `first_pass: ok db_pass: ${fake}`, 'first_pass: ok db_pass: [token]'],
  ['legacy password pass count', 'password_pass_count: 7', 'password_pass_count: [token]'],
  ['markup property attributes', `<property name="password" value="${fake}"/>`, '<property name="password" value="[token]"/>'],
  ['markup param reversed', `<param value='${fake}' key='apiKey'>`, "<param value='[token]' key='apiKey'>"],
  ['markup setting body', `<setting name="apiKey">${fake}</setting>`, '<setting name="apiKey">[token]</setting>'],
  ['markup entry body', `<entry key="password">${fake}</entry>`, '<entry key="password">[token]</entry>'],
  ['markup string body', `<string name="db_password">${fake}</string>`, '<string name="db_password">[token]</string>'],
  ['escaped markup', `&lt;password&gt;${fake}&lt;/password&gt;`, '&lt;password&gt;[token]&lt;/password&gt;'],
  ['curl attached user', `curl -uuser:${fake} https://example.test`, 'curl -uuser:[token] https://example.test'],
  ['curl user assignment', `curl --user=user:${fake} https://example.test`, 'curl --user=user:[token] https://example.test'],
  ['curl attached username beginning with dashes', `curl --user=--user:${fake} https://example.test`, 'curl --user=--user:[token] https://example.test'],
  ['curl short option cluster', `curl -sSu user:${fake} https://example.test`, 'curl -sSu user:[token] https://example.test'],
  ['sshpass attached password', `sshpass -p${fake} ssh -p 2222 host`, 'sshpass -p[token] ssh -p 2222 host'],
  ['docker login', `docker login registry.test -u user -p "${fake}"`, 'docker login registry.test -u user -p "[token]"'],
  ['command after a comma', `docker login -p ${fake},curl -u user:${fake}`, 'docker login -p [token],curl -u user:[token]', 2],
  ['docker global option', `docker --context local login registry.test -p ${fake}`, 'docker --context local login registry.test -p [token]'],
  ['podman login', `podman login -p ${fake} registry.test`, 'podman login -p [token] registry.test'],
  ['redis-cli auth', `redis-cli -h host -a ${fake}`, 'redis-cli -h host -a [token]'],
];

for (const [label, input, expected, count = 1] of pass2bCases) {
  test('masks a secret in markup, a header, or a command: ' + label, () => {
    const { out, counts } = mask(input);
    assert.equal(out, expected);
    assert.equal(Object.values(counts).reduce((sum, n) => sum + n, 0), count);
  });
}

for (const [prefix, length, floor = length] of [
  ['npm_', 36], ['hf_', 34, 30], ['gsk_', 48, 44],
  ['xai-', 80, 76], ['ntn_', 46, 42], ['AIza', 35],
]) {
  test('masks a longer token with prefix ' + prefix, () => {
    for (const size of new Set([floor, length, length + 1, length + 21])) {
      const { out, counts } = mask(j(prefix, 'a'.repeat(size)) + ', ready');
      assert.equal(out, '[token], ready');
      assert.deepEqual(counts, { provider_token: 1 });
    }
  });
}

test('masks longer SendGrid components', () => {
  for (const [first, second] of [[22, 43], [23, 43], [22, 44], [27, 55]]) {
    const { out, counts } = mask(j('SG.', 'a'.repeat(first), '.', 'b'.repeat(second)) + ', ready');
    assert.equal(out, '[token], ready');
    assert.deepEqual(counts, { provider_token: 1 });
  }
});

test('masking preserves status and unrelated syntax', () => {
  for (const line of [
    '{"cookie": "opts"}', '{"set-cookie": ["opts", "[token]"]}',
    'curl -du user:example', 'curl -ou user:example', 'curl -ooutputu user:example',
    'docker run --name login -u 1000:1000 -p 80:80', 'podman run -p 80:80',
    'redis-cli -h host', 'docker login --password-stdin', 'hf_model',
    'pass: 834', 'pass 12', 'pass: true', 'first_pass: ok', 'pass: 98%',
    'MQTT_PASS: -12', 'db_pass: "32.2 ms"', 'db_pass: 1m 30s', 'smtpPass: 00:01:07.3',
    'db_pass: .5', 'db_pass: "200 milliseconds"', 'smtpPass: 1 hour 2 minutes',
    'FilePass: 0x002f,', 'db_pass: 0b101', 'db_pass: 0o52',
    'db_pass: skipped', 'bypass: example', 'compass: example', 'pass_rate: example',
    'passed: example', '<property name="label" value="example"/>',
    '| `http_token` | empty | configuration reference |',
  ]) assert.deepEqual(mask(line), { out: line, counts: {} }, line);
  assert.equal(isSecretKey('MQTT_PASS'), false);
  assert.equal(isSecretKey('pass'), false);
});

test('bare pass stays readable', () => {
  const line = 'pass: ' + fake;
  assert.deepEqual(mask(line), { out: line, counts: {} });
});

test('contextual and YAML masks agree across maskText, entry and streaming', async (t) => {
  const blocks = [
    'dbpassword: |', '  ' + fake, '  ' + fake + ' again',
    'MQTT_PASS: |', '  ' + fake, '  ' + fake + ' again',
    'pass: |', '  ordinary body',
    'end',
  ];
  const lines = [
    ...contextualCases.map(([, input]) => input),
    ...pass2bCases.map(([, input]) => input),
    escaped(`{"password":"${fake}"}`, 2),
    ...blocks,
  ];
  const text = lines.join('\n');
  const whole = mask(text);
  const bytes = Buffer.from(text);
  let offset = 0;
  const source = new LineReader({
    async open() {},
    async read() {
      if (offset === bytes.length) return null;
      const chunk = bytes.subarray(offset, offset + 37);
      offset += chunk.length;
      return chunk;
    },
    async close() {},
  });
  await source.open();
  t.after(() => source.close());
  const streamed = new Masker();
  const result = await scanSource(source, { name: 'mask.txt', masker: streamed, keepAll: true });
  assert.equal(result.all.join('\n'), whole.out);
  assert.deepEqual(streamed.counts, whole.counts);
  const single = new Masker();
  for (const line of lines.slice(0, -blocks.length)) assert.equal(single.entry(line).text, mask(line).out);
  assert.deepEqual(result.all.slice(-blocks.length), [
    'dbpassword: |', '  [token]', '  [token]',
    'MQTT_PASS: |', '  [token]', '  [token]',
    'pass: |', '  ordinary body', 'end',
  ]);
  assert.deepEqual(mask(blocks.join('\n')).counts, { kv_secret: 2 });
});

test('masking preserves 0.4.2 masks on 20000 seeded lines', async (t) => {
  const fixture = readFileSync(new URL('./fixtures/mask-0.4.2.txt', import.meta.url));
  const { Masker: Baseline } = await import('data:text/javascript;base64,' + fixture.toString('base64'));
  const old = new Baseline();
  const current = new Masker();
  const seed = 0x502042;
  let state = seed;
  const next = (n) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return Math.floor((state / 0x100000000) * n);
  };
  const choose = (items) => items[next(items.length)];
  const render = [
    (x, q) => 'password=' + q + x + q,
    (x, q) => 'api_key: ' + q + x + q,
    (x, q) => 'PGPASSWORD=' + q + x + q,
    (x, q) => 'label=' + q + 'Enter password: ' + q,
    (x, q) => 'msg=' + q + 'user=bob password=' + x + q,
    () => 'token_count=12',
    (x) => j('ghp_', 'A'.repeat(20), x),
    (x) => j('xoxb-', '111-', x),
    (x) => j('glpat-', 'a'.repeat(20), x),
    (x) => 'https://example.test/?sig=' + x,
    (x, q) => 'command --token ' + q + x + q,
    (x, q) => 'curl -u ' + q + 'user:' + x + q,
    (x) => '<password>' + x + '</password>',
    (x) => escaped(`{"password":"${x}"}`, 1 + next(2)),
    (x) => 'Cookie: session=' + x,
    (x) => 'status=ok note=' + x,
    (x) => `{"Cookie":"sid=${x}"}`,
    (x) => escaped(`{"Set-Cookie":["sid=${x}"]}`, 2),
    (x) => `**password:** ${x}`,
    (x) => `| password | ${x} | label |`,
    (x, q) => 'db_pass=' + q + x + q,
    (x) => `<property name="password" value="${x}"/>`,
    (x) => `&lt;password&gt;${x}&lt;/password&gt;`,
    (x) => `curl -sSu user:${x}`,
    (x) => `docker login -p ${x}`,
    (x) => j('npm_', 'a'.repeat(36), x),
  ];
  const losses = [];
  let checked = 0;
  for (let i = 0; i < 20000; i++) {
    const markers = [];
    const parts = [];
    for (let k = 0, count = 2 + next(5); k < count; k++) {
      const marker = j('zzq', String(i), 'm', String(k), 'z');
      const part = choose(render)(marker, choose(['"', "'", '']));
      if (part.includes(marker)) markers.push(marker);
      parts.push(part);
    }
    const input = parts.join(choose([', ', ',', '; ', ' ']));
    const before = old.entry(input).text;
    const after = current.entry(input).text;
    for (const marker of markers) {
      if (before.includes(marker)) continue;
      checked++;
      if (after.includes(marker) && losses.length < 10) losses.push({ sample: i, marker, input, before, after });
    }
  }
  t.diagnostic(`seed 0x${seed.toString(16)}, 20000 lines, ${checked} markers hidden by 0.4.2`);
  assert.ok(checked > 10000);
  assert.deepEqual(losses, []);
});
