// Owner-only access for the stored key and the HTTP token (src/file-access.js): the
// icacls call on Windows (the user and SYSTEM named by SID), the order of writing, the
// state check-config shows. The calls are checked with a fake runner everywhere; the real
// access list only on Windows, the real mode only on POSIX.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { checkConfig } from '../src/check-config.js';
import { fileAccess, fileAccessLine, icaclsCommand, icaclsCommandLine, parseDacl, restrictToOwner, SYSTEM_SID, writeSecretFile } from '../src/file-access.js';
import { keyPath, storeKey } from '../src/signin.js';
import { tokenPath } from '../src/token.js';
import { isolatedEnv, tmpDir } from './helpers.js';

const SID = 'S-1-5-21-1111111111-2222222222-3333333333-1001';
const ENV = { SystemRoot: 'C:\\Windows' };
const WHOAMI = `"homedesk\\someone","${SID}"\r\n`;

// A fake runner: whoami answers the SID; icacls /save writes `sddl` as icacls does
// (UTF-16LE with a BOM); any other icacls call answers `status`.
function fakeRun({ sddl = `D:PAI(A;;FA;;;SY)(A;;FA;;;${SID})`, status = 0, whoami = WHOAMI } = {}) {
  const calls = [];
  const run = (file, args) => {
    calls.push({ file, args });
    if (file.endsWith('whoami.exe')) return { status: 0, stdout: whoami, stderr: '' };
    if (args[1] === '/save') {
      fs.writeFileSync(args[2], Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(`${path.basename(args[0])}\r\n${sddl}\r\n`, 'utf16le')]));
      return { status: 0, stdout: '', stderr: '' };
    }
    return { status, stdout: status ? '' : 'processed file', stderr: status ? 'C:\\x: \u041e\u0442\u043a\u0430\u0437\u0430\u043d\u043e \u0432 \u0434\u043e\u0441\u0442\u0443\u043f\u0435.' : '' };
  };
  return { run, calls };
}

test('icacls call: inheritance off, full control for the user and SYSTEM, both by SID (localized names do not matter)', () => {
  assert.equal(SYSTEM_SID, 'S-1-5-18');
  assert.deepEqual(icaclsCommand('C:\\Users\\me\\AppData\\Local\\cheap-eyes\\openrouter-key', SID, ENV), {
    file: 'C:\\Windows\\System32\\icacls.exe',
    args: ['C:\\Users\\me\\AppData\\Local\\cheap-eyes\\openrouter-key', '/inheritance:r', '/grant:r', `*${SID}:F`, '*S-1-5-18:F'],
  });
  assert.equal(icaclsCommandLine('C:\\a b\\key', SID), `icacls "C:\\a b\\key" /inheritance:r /grant:r "*${SID}:F" "*S-1-5-18:F"`);
  const { run, calls } = fakeRun();
  assert.deepEqual(restrictToOwner('C:\\s\\key', { platform: 'win32', env: ENV, run }), { ok: true });
  assert.deepEqual(calls, [
    { file: 'C:\\Windows\\System32\\whoami.exe', args: ['/user', '/fo', 'csv', '/nh'] },
    { file: 'C:\\Windows\\System32\\icacls.exe', args: ['C:\\s\\key', '/inheritance:r', '/grant:r', `*${SID}:F`, '*S-1-5-18:F'] },
  ]);
});

test('icacls or whoami failing: not ok, with an ASCII reason; nothing is run off Windows', () => {
  const failed = restrictToOwner('C:\\s\\key', { platform: 'win32', env: ENV, run: fakeRun({ status: 5 }).run });
  assert.equal(failed.ok, false);
  assert.match(failed.error, /^icacls failed \(exit code 5: C:\\x: \?+ \? \?+\.\)$/);
  assert.match(failed.error, /^[\x20-\x7e]+$/);
  const noSid = restrictToOwner('C:\\s\\key', { platform: 'win32', env: ENV, run: fakeRun({ whoami: 'ERROR' }).run });
  assert.deepEqual(noSid, { ok: false, error: "the current user's SID is unknown (whoami /user gave none)" });
  const d = tmpDir();
  const f = path.join(d, 'k');
  fs.writeFileSync(f, 'x', { mode: 0o644 });
  const posix = restrictToOwner(f, { platform: 'linux', run: () => assert.fail('no tool off Windows') });
  assert.equal(posix.ok, true);
});

test('writeSecretFile: the empty file is restricted before the secret goes in; a failed restriction keeps the file', () => {
  const d = tmpDir();
  const file = path.join(d, 'state', 'openrouter-key');
  const seen = [];
  const r = writeSecretFile(file, 'FAKE-secret\n', {
    restrict: (tmp) => {
      seen.push({ name: path.basename(tmp), size: fs.statSync(tmp).size });
      return { ok: false, error: 'icacls failed (exit code 5)' };
    },
  });
  assert.equal(seen.length, 1);
  assert.match(seen[0].name, /^\.openrouter-key\.tmp-/);
  assert.equal(seen[0].size, 0, 'restricted while still empty');
  assert.deepEqual(r, { file, access: { ok: false, error: 'icacls failed (exit code 5)' } });
  assert.equal(fs.readFileSync(file, 'utf8'), 'FAKE-secret\n');
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['openrouter-key'], 'no temporary file left');
});

test('parseDacl: protected flag, entries, inherited flags', () => {
  assert.deepEqual(parseDacl(`D:PAI(A;;FA;;;SY)(A;;FA;;;${SID})`), {
    protected: true,
    aces: [
      { type: 'A', flags: '', sid: 'SY' },
      { type: 'A', flags: '', sid: SID },
    ],
  });
  assert.equal(parseDacl('D:AI(A;ID;0x1301bf;;;S-1-5-21-9-9-9-1003)(A;ID;FA;;;SY)').protected, false);
  assert.equal(parseDacl('O:BA'), null);
});

test('fileAccess on Windows: protected, inherited, or open to another account; the fix names the icacls call', () => {
  const ok = fileAccess('C:\\s\\key', { platform: 'win32', env: ENV, run: fakeRun().run });
  assert.deepEqual(ok, { ok: true, text: 'this user and SYSTEM only (inheritance off)', fix: null });
  const inherited = fileAccess('C:\\s\\key', { platform: 'win32', env: ENV, run: fakeRun({ sddl: `D:AI(A;ID;0x1200a9;;;S-1-5-21-9-9-9-1003)(A;ID;FA;;;SY)(A;ID;FA;;;BA)(A;ID;FA;;;${SID})` }).run });
  assert.equal(inherited.ok, false);
  assert.equal(inherited.text, "NOT protected: it inherits its folder's access list; also open to S-1-5-21-9-9-9-1003, Administrators (BA)");
  assert.equal(inherited.fix, `icacls "C:\\s\\key" /inheritance:r /grant:r "*${SID}:F" "*S-1-5-18:F"`);
  const other = fileAccessLine('C:\\s\\key', { platform: 'win32', env: ENV, run: fakeRun({ sddl: `D:PAI(A;;FA;;;SY)(A;;FA;;;${SID})(A;;FR;;;WD)` }).run });
  assert.equal(other, `NOT protected: also open to Everyone (WD); to fix: icacls "C:\\s\\key" /inheritance:r /grant:r "*${SID}:F" "*S-1-5-18:F"`);
});

test('real access list (Windows): the stored key and the token are this user and SYSTEM only; a file written plainly is reported with the fix', { skip: process.platform !== 'win32' && 'access lists are Windows only' }, async () => {
  const d = tmpDir();
  const stateDir = path.join(d, 'state');
  storeKey(stateDir, 'FAKE-or-key-0123456789');
  assert.deepEqual(fileAccess(keyPath(stateDir)), { ok: true, text: 'this user and SYSTEM only (inheritance off)', fix: null });
  // A plain file in the same folder inherits the folder's list.
  fs.writeFileSync(tokenPath(stateDir), 'FAKE-token\n');
  const plain = fileAccess(tokenPath(stateDir));
  assert.equal(plain.ok, false);
  assert.match(plain.text, /^NOT protected: it inherits its folder's access list/);
  assert.match(plain.fix, /^icacls ".*token" \/inheritance:r \/grant:r "\*S-1-5-21-[\d-]+:F" "\*S-1-5-18:F"$/);
  const cfg = await checkConfig({ env: isolatedEnv(d, { CHEAP_EYES_STATE_DIR: stateDir }), cwd: d, homedir: d });
  assert.match(cfg.text, /^key file: {7}this user and SYSTEM only \(inheritance off\)$/m);
  assert.match(cfg.text, /^token file: {5}NOT protected: it inherits its folder's access list.*; to fix: icacls ".*token" \/inheritance:r /m);
});

test('real mode (POSIX): 0600 is this user only; 0644 is reported with chmod', { skip: process.platform === 'win32' && 'file modes do not apply on Windows' }, () => {
  const d = tmpDir();
  const stateDir = path.join(d, 'state');
  storeKey(stateDir, 'FAKE-or-key-0123456789');
  assert.deepEqual(fileAccess(keyPath(stateDir)), { ok: true, text: 'this user only (mode 600)', fix: null });
  fs.chmodSync(keyPath(stateDir), 0o644);
  assert.deepEqual(fileAccess(keyPath(stateDir)), { ok: false, text: 'NOT protected: mode 644 lets other users read it', fix: `chmod 600 '${keyPath(stateDir)}'` });
});
