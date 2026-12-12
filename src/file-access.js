// Owner-only access for the files that hold a secret: the key stored by the sign-in and
// the HTTP token. POSIX: mode 0600 when the file is created. Windows ignores the mode: a
// new file inherits the access list (ACL) of its folder, and %LOCALAPPDATA% may grant
// others read access (Codex adds CodexSandboxUsers there). So on Windows the file gets
// its inheritance turned off and full control for the current user and SYSTEM only:
//   icacls <file> /inheritance:r /grant:r *<user SID>:F *S-1-5-18:F
// Both are named by SID, as names are localized ("NT AUTHORITY\SYSTEM" is
// "NT AUTHORITY\СИСТЕМА" on a Russian Windows). The user's SID comes from
// `whoami /user`. That call keeps entries the file was given explicitly: a process with
// an elevated administrator's token, in a folder that passes nothing down, creates files
// with entries for Administrators and SYSTEM (seen on GitHub's Windows runners). So the
// list is read back (icacls /save) and any other account is removed (/remove:g). When
// something fails the file is kept, and check-config says so.
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const SYSTEM_SID = 'S-1-5-18';

// Well-known SDDL aliases that may show up in a file's access list, for check-config.
// icacls takes them too: *BA names Administrators.
const ALIASES = { SY: 'SYSTEM', BA: 'Administrators', BU: 'Users', WD: 'Everyone', AU: 'Authenticated Users', CO: 'CREATOR OWNER', OW: 'OWNER RIGHTS', IU: 'Interactive' };

// How the user may appear in SDDL: the SID, or the alias SDDL prints instead of it. The
// built-in Administrator account (RID 500: runneradmin on GitHub's runners) is LA, the
// Guest account (RID 501) LG. (A domain's own RID 500 account is printed by SID, so an
// LA entry is then the local Administrator, taken for the user here: it is an
// administrator either way.)
function userIds(sid) {
  if (!sid) return [];
  if (/-500$/.test(sid)) return [sid, 'LA'];
  if (/-501$/.test(sid)) return [sid, 'LG'];
  return [sid];
}

function system32(env) {
  return path.win32.join(env.SystemRoot || env.windir || 'C:\\Windows', 'System32');
}

function runTool(file, args) {
  const r = spawnSync(file, args, { encoding: 'utf8', windowsHide: true, timeout: 15_000, stdio: ['ignore', 'pipe', 'pipe'] });
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '', error: r.error };
}

// A tool's message as it may be printed: one line, ASCII (icacls answers in the OEM
// code page of a localized Windows).
function oneLine(r) {
  const text = `${r.stderr || ''} ${r.stdout || ''}`.replace(/\s+/g, ' ').trim();
  const why = r.error ? (r.error.code ?? r.error.message) : `exit code ${r.status}`;
  return `${why}${text ? `: ${text.replace(/[^\x20-\x7e]+/g, '?').slice(0, 200)}` : ''}`;
}

let sidMemo = null;

/** The SID of the user this process runs as (`whoami /user`), or null. */
export function currentUserSid({ env = process.env, run = runTool } = {}) {
  if (run === runTool && sidMemo) return sidMemo;
  const r = run(path.win32.join(system32(env), 'whoami.exe'), ['/user', '/fo', 'csv', '/nh']);
  const m = /"(S-1-[0-9]+(?:-[0-9]+)+)"/.exec(r.stdout ?? '');
  if (!m) return null;
  if (run === runTool) sidMemo = m[1];
  return m[1];
}

/** The icacls call that leaves `file` to `userSid` and SYSTEM only: { file, args }. */
export function icaclsCommand(file, userSid, env = process.env) {
  return { file: path.win32.join(system32(env), 'icacls.exe'), args: [file, '/inheritance:r', '/grant:r', `*${userSid}:F`, `*${SYSTEM_SID}:F`] };
}

// The same, as a person types it in PowerShell or cmd; `remove`: the other accounts the
// file names explicitly (SIDs or SDDL aliases), which /inheritance:r does not take away.
export function icaclsCommandLine(file, userSid, remove = []) {
  const rm = remove.length ? ` /remove:g ${remove.map((s) => `"*${s}"`).join(' ')}` : '';
  return `icacls "${file}" /inheritance:r${rm} /grant:r "*${userSid}:F" "*${SYSTEM_SID}:F"`;
}

/**
 * Restricts an existing file to the current user (and SYSTEM on Windows). Returns
 * { ok: true } or { ok: false, error }. POSIX: chmod 600.
 */
export function restrictToOwner(file, { platform = process.platform, env = process.env, run = runTool } = {}) {
  if (platform !== 'win32') {
    try {
      fs.chmodSync(file, 0o600);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: `chmod 600 failed: ${e.code ?? e.message}` };
    }
  }
  const sid = currentUserSid({ env, run });
  if (!sid) return { ok: false, error: 'the current user\'s SID is unknown (whoami /user gave none)' };
  const cmd = icaclsCommand(file, sid, env);
  const r = run(cmd.file, cmd.args);
  if (r.status !== 0) return { ok: false, error: `icacls failed (${oneLine(r)})` };
  // Read back: entries the file had explicitly are still there.
  let state = readAccess(file, sid, { env, run });
  if (state.error) return { ok: false, error: `its access list could not be read back (${state.error})` };
  if (state.explicitOthers.length) {
    const rm = run(cmd.file, [file, '/remove:g', ...state.explicitOthers.map((s) => `*${s}`)]);
    if (rm.status !== 0) return { ok: false, error: `icacls /remove:g failed (${oneLine(rm)})` };
    state = readAccess(file, sid, { env, run });
    if (state.error) return { ok: false, error: `its access list could not be read back (${state.error})` };
  }
  return state.ok ? { ok: true } : { ok: false, error: state.problem };
}

/**
 * Writes `text` into `file` (atomically, through a temporary file next to it) so that
 * only the current user can read it: the empty file is restricted first, then filled.
 * Returns { file, access: { ok, error } }; a failed restriction keeps the file.
 */
export function writeSecretFile(file, text, { platform = process.platform, env = process.env, run = runTool, restrict = restrictToOwner } = {}) {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `.${path.basename(file)}.tmp-${process.pid}-${Date.now()}`);
  fs.writeFileSync(tmp, '', { mode: 0o600, flag: 'wx' });
  try {
    const access = restrict(tmp, { platform, env, run });
    fs.writeFileSync(tmp, text, { mode: 0o600 });
    // A rename on the same volume keeps the access list of the renamed file.
    fs.renameSync(tmp, file);
    return { file, access };
  } catch (e) {
    try {
      fs.unlinkSync(tmp);
    } catch {
      // Already gone.
    }
    throw e;
  }
}

// The DACL of a Windows file as SDDL ("D:PAI(A;;FA;;;SY)..."): icacls /save writes it,
// with the SIDs as numbers or aliases, whatever the language of Windows.
function readSddl(file, { env, run }) {
  const out = path.join(os.tmpdir(), `cheap-eyes-acl-${process.pid}-${crypto.randomBytes(4).toString('hex')}.txt`);
  try {
    const r = run(path.win32.join(system32(env), 'icacls.exe'), [file, '/save', out]);
    if (r.status !== 0) return { error: `icacls failed (${oneLine(r)})` };
    const raw = fs.readFileSync(out);
    const text = raw[0] === 0xff && raw[1] === 0xfe ? raw.subarray(2).toString('utf16le') : raw.toString('utf16le');
    const sddl = text.split(/\r?\n/).find((l) => l.startsWith('D:'));
    return sddl ? { sddl } : { error: 'icacls /save gave no access list' };
  } catch (e) {
    return { error: e.code ?? e.message };
  } finally {
    fs.rmSync(out, { force: true });
  }
}

/** The parts of an SDDL DACL that matter here: { protected, aces: [{ type, flags, sid }] }. */
export function parseDacl(sddl) {
  const m = /^D:([A-Z]*)((?:\([^)]*\))*)/.exec(sddl.trim());
  if (!m) return null;
  const aces = [...m[2].matchAll(/\(([^)]*)\)/g)].map(([, ace]) => {
    const f = ace.split(';');
    return { type: f[0], flags: f[1], sid: f[5] };
  });
  return { protected: m[1].includes('P'), aces };
}

const named = (sid) => (ALIASES[sid] ? `${ALIASES[sid]} (${sid})` : sid);

// A file's access list against "the user and SYSTEM only": { ok, problem, explicitOthers }
// or { error }. explicitOthers: other accounts with an entry of their own (not inherited).
function readAccess(file, sid, { env, run }) {
  const r = readSddl(file, { env, run });
  if (r.error) return { error: r.error };
  const dacl = parseDacl(r.sddl);
  if (!dacl) return { error: 'the access list could not be read' };
  const self = userIds(sid);
  const isOther = (s) => s !== 'SY' && s !== SYSTEM_SID && !self.includes(s);
  const allowed = dacl.aces.filter((a) => a.type === 'A');
  const others = [...new Set(allowed.map((a) => a.sid).filter(isOther))];
  const explicitOthers = [...new Set(allowed.filter((a) => !/ID/.test(a.flags)).map((a) => a.sid).filter(isOther))];
  const inherited = allowed.some((a) => /ID/.test(a.flags));
  if (dacl.protected && !inherited && !others.length && sid && allowed.some((a) => self.includes(a.sid))) return { ok: true, problem: null, explicitOthers };
  const why = [];
  if (!dacl.protected || inherited) why.push("it inherits its folder's access list");
  if (others.length) why.push(`also open to ${others.map(named).join(', ')}`);
  if (!sid) why.push("the current user's SID is unknown");
  return { ok: false, problem: `NOT protected: ${why.join('; ') || 'the current user has no entry'}`, explicitOthers };
}

/**
 * Who can open a secret file, for check-config: { ok, text, fix }. `ok` is true when
 * only the current user (and SYSTEM, on Windows) has access.
 */
export function fileAccess(file, { platform = process.platform, env = process.env, run = runTool } = {}) {
  if (platform !== 'win32') {
    let st;
    try {
      st = fs.statSync(file);
    } catch (e) {
      return { ok: false, text: `cannot read its mode (${e.code ?? e.message})`, fix: null };
    }
    const mode = (st.mode & 0o777).toString(8).padStart(3, '0');
    if ((st.mode & 0o077) === 0) return { ok: true, text: `this user only (mode ${mode})`, fix: null };
    return { ok: false, text: `NOT protected: mode ${mode} lets other users read it`, fix: `chmod 600 '${file}'` };
  }
  const sid = currentUserSid({ env, run });
  const a = readAccess(file, sid, { env, run });
  if (a.error) return { ok: false, text: `unknown: ${a.error}`, fix: sid ? icaclsCommandLine(file, sid) : null };
  if (a.ok) return { ok: true, text: 'this user and SYSTEM only (inheritance off)', fix: null };
  return { ok: false, text: a.problem, fix: sid ? icaclsCommandLine(file, sid, a.explicitOthers) : null };
}

// One line for check-config: who can open the file and, when that is wrong, the fix.
export function fileAccessLine(file, opts) {
  const a = fileAccess(file, opts);
  return a.ok || !a.fix ? a.text : `${a.text}; to fix: ${a.fix}`;
}
