// All secrets below are fake, built for the tests. scan-secrets:allow-file
import assert from 'node:assert/strict';
import { test } from 'node:test';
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
