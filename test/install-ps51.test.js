// install.ps1 under Windows PowerShell 5.1 started from PowerShell 7. powershell.exe then
// inherits PowerShell 7's PSModulePath, and 5.1 cannot autoload its own modules: 0.4.0
// stopped there in CI at Get-FileHash, a script function of 5.1's
// Microsoft.PowerShell.Utility module ("The term 'Get-FileHash' is not recognized").
// Compiled cmdlets (Invoke-WebRequest, ConvertFrom-Json, ...) still load there: 5.1 falls
// back to its own binary module, without the script functions of its .psm1 (Get-FileHash,
// New-Guid, New-TemporaryFile, Format-Hex, ...). So the script calls only its own
// functions and compiled cmdlets. Windows only.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { ps7ModuleEnv, tmpDir } from './helpers.js';

const WIN = process.platform === 'win32';
const SCRIPT = path.join(import.meta.dirname, '..', 'install', 'install.ps1');
const canPs = WIN && spawnSync('powershell', ['-NoProfile', '-Command', 'exit 0'], { encoding: 'utf8', windowsHide: true }).status === 0;
const skip = !canPs && 'needs Windows PowerShell (powershell.exe)';

// Runs PowerShell code from a file in `box` under powershell.exe: { status, out }.
function ps(box, code, args = [], env = process.env) {
  const file = path.join(box, `run-${crypto.randomBytes(4).toString('hex')}.ps1`);
  fs.writeFileSync(file, code);
  const r = spawnSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', file, ...args], { env, encoding: 'utf8', timeout: 60e3, windowsHide: true });
  return { status: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}`.replace(/\r\n/g, '\n').trim() };
}

test('install.ps1: every command it calls is its own function or a compiled cmdlet of Windows PowerShell 5.1 (Get-FileHash, a module script function, is not), with PowerShell 7\'s module folder first', { skip, timeout: 120e3 }, () => {
  const box = tmpDir('cheap-eyes-ps51-');
  const r = ps(
    box,
    `param([string]$Path)
$ErrorActionPreference = 'Stop'
$ast = [System.Management.Automation.Language.Parser]::ParseFile($Path, [ref]$null, [ref]$null)
$own = @($ast.FindAll({ param($a) $a -is [System.Management.Automation.Language.FunctionDefinitionAst] }, $true) | ForEach-Object { $_.Name })
$used = @($ast.FindAll({ param($a) $a -is [System.Management.Automation.Language.CommandAst] }, $true) | ForEach-Object { $_.GetCommandName() } | Where-Object { $_ } | Sort-Object -Unique)
$missing = @($used | Where-Object { $own -notcontains $_ -and -not (Get-Command $_ -CommandType Cmdlet -ErrorAction SilentlyContinue) })
'used: ' + $used.Count
'missing: ' + ($missing -join ',')
'control: ' + [bool](Get-Command Get-FileHash -CommandType Cmdlet -ErrorAction SilentlyContinue)
`,
    [SCRIPT],
    ps7ModuleEnv(box, process.env),
  );
  assert.equal(r.status, 0, r.out);
  assert.ok(Number(/^used: (\d+)$/m.exec(r.out)?.[1]) > 10, r.out);
  assert.match(r.out, /^missing: $/m);
  // The check would have caught 0.4.0: Get-FileHash is no compiled cmdlet in 5.1.
  assert.match(r.out, /^control: False$/m);
});

test("install.ps1 Get-Sha256: the file's SHA-256 under Windows PowerShell 5.1 with PowerShell 7's module folder first, where Get-FileHash fails as in CI", { skip, timeout: 120e3 }, () => {
  const box = tmpDir('cheap-eyes-ps51-');
  const data = path.join(box, 'node-vX-win-x64.zip');
  fs.writeFileSync(data, crypto.randomBytes(300_000));
  const want = crypto.createHash('sha256').update(fs.readFileSync(data)).digest('hex');
  const env = ps7ModuleEnv(box, process.env);
  // The function as install.ps1 has it, defined on its own.
  const r = ps(
    box,
    `param([string]$Script, [string]$File)
$ast = [System.Management.Automation.Language.Parser]::ParseFile($Script, [ref]$null, [ref]$null)
$fn = $ast.FindAll({ param($a) $a -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $a.Name -eq 'Get-Sha256' }, $true) | Select-Object -First 1
if (-not $fn) { 'no Get-Sha256 in install.ps1'; exit 3 }
. ([scriptblock]::Create($fn.Extent.Text))
'sha256: ' + (Get-Sha256 $File)
try { Get-FileHash -Algorithm SHA256 -Path $File | Out-Null; 'Get-FileHash: works' } catch { 'Get-FileHash: ' + $_.Exception.GetType().Name }
`,
    [SCRIPT, data],
    env,
  );
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, new RegExp(`^sha256: ${want}$`, 'm'));
  // "The term 'Get-FileHash' is not recognized ..." (localized on a localized Windows).
  assert.match(r.out, /^Get-FileHash: CommandNotFoundException$/m);
});
