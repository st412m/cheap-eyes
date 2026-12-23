import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { tmpDir } from './helpers.js';

const stubs = String.raw`
set -euo pipefail
mode=$1
printf '%s' old > backend
printf '%s' old > cache

bashio::app.option() {
    [ "$1" = http_token ] && [ "$2" = next ] || exit 2
    if [ "$mode" = mismatch ]; then return 0; fi
    printf '%s' "$2" > backend
    if [ "$mode" = lost ]; then exit 1; fi
    printf '%s' "$2" > cache
}

bashio::cache.flush_all() {
    printf '%s' flushed > flushed
    rm -f -- cache
}

bashio::app.options() {
    local value
    if [ -f cache ]; then value=$(cat cache); else value=$(cat backend); fi
    printf '{"http_token":"%s"}\n' "$value"
}
`;

test('Home Assistant saves the token after a lost response and checks the value read back', {
  skip: process.platform === 'win32' && 'requires Bash and jq on a Unix host',
}, async t => {
  const env = { ...process.env, BASH_ENV: '', ENV: '' };
  const tools = spawnSync('bash', ['-c', 'command -v jq >/dev/null'], { env, encoding: 'utf8' });
  if (tools.error?.code === 'ENOENT' || tools.status === 1) {
    if (!(process.platform === 'linux' && (process.env.GITHUB_ACTIONS === 'true' || process.env.CI === 'true'))) {
      return t.skip('requires Bash and jq');
    }
    assert.fail('Bash and jq are required on the Ubuntu CI runner');
  }
  assert.ifError(tools.error);
  assert.equal(tools.status, 0, tools.stderr);

  const source = fs.readFileSync(new URL('../ha-addon/cheap_eyes/run.sh', import.meta.url), 'utf8');
  const helper = /^save_token_option\(\) \{\r?\n[\s\S]*?^\}\r?$/m.exec(source)?.[0];
  assert.ok(helper, 'run.sh must define save_token_option');
  const script = stubs + helper.replace(/\r/g, '') + '\nsave_token_option next\n';
  for (const [mode, code, flush, stored] of [
    ['lost', 0, true, 'next'],
    ['mismatch', 1, false, 'old'],
    ['success', 0, false, 'next'],
  ]) {
    await t.test(mode, () => {
      const cwd = tmpDir('cheap-eyes-token-test-');
      const result = spawnSync('bash', ['-s', '--', mode], { cwd, env, input: script, encoding: 'utf8' });
      assert.ifError(result.error);
      assert.equal(result.status, code, result.stderr);
      assert.equal(fs.existsSync(path.join(cwd, 'flushed')), flush);
      assert.equal(fs.readFileSync(path.join(cwd, 'backend'), 'utf8'), stored);
    });
  }
});
