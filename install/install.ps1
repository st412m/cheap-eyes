# cheap-eyes installer for Windows (Windows PowerShell 5.1 or PowerShell 7). Node: the
# one on PATH when it is 22.21 or newer, else the current LTS from nodejs.org, checked
# against the release's SHASUMS256.txt, in the install folder. Then cheap-eyes from npm
# into the same folder, and the server registered in the MCP clients found
# (src/clients.js of the package). No admin rights, no PATH change, nothing outside
# %LOCALAPPDATA%\Programs\cheap-eyes but the client entries.
#
#   irm https://raw.githubusercontent.com/st412m/cheap-eyes/main/install/install.ps1 | iex
#   install.cmd [uninstall [purge]]
#   powershell -NoProfile -ExecutionPolicy Bypass -File install.ps1 [-Uninstall [-Purge]]
#
# -Uninstall removes the client entries of this install and the install folder; -Purge
# also deletes the state folder (results, the stored OpenRouter key).
# CHEAP_EYES_INSTALL_SPEC: what npm installs (default cheap-eyes@latest; a .tgz works).
param(
  [switch]$Uninstall,
  [switch]$Purge,
  [Parameter(ValueFromRemainingArguments = $true)][string[]]$Rest
)

function Invoke-CheapEyesSetup {
  param([bool]$Remove, [bool]$PurgeState)
  $ErrorActionPreference = 'Stop'
  $NodeMin = [version]'22.21.0'
  $Dist = 'https://nodejs.org/dist'
  $ScriptUrl = 'https://raw.githubusercontent.com/st412m/cheap-eyes/main/install/install.ps1'

  # A native program with its output shown; returns the exit code. Windows PowerShell
  # turns lines on stderr into error records, which must not stop the script.
  function Invoke-Tool {
    param([string]$File, [string[]]$Arguments)
    $saved = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
      & $File @Arguments 2>&1 | ForEach-Object { Write-Host ([string]$_) }
      return $LASTEXITCODE
    } finally {
      $ErrorActionPreference = $saved
    }
  }

  # A native program's output as one trimmed string, or $null when it fails.
  function Get-ToolOutput {
    param([string]$File, [string[]]$Arguments)
    $saved = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
      $out = & $File @Arguments 2>$null
      if ($LASTEXITCODE -ne 0) { return $null }
      return (($out | Out-String).Trim())
    } catch {
      return $null
    } finally {
      $ErrorActionPreference = $saved
    }
  }

  function Get-NodeVersion {
    param([string]$Exe)
    $v = Get-ToolOutput $Exe @('-p', 'process.versions.node')
    if (-not $v) { return $null }
    try { return [version]$v } catch { return $null }
  }

  function Get-Text {
    param([string]$Url)
    $c = (Invoke-WebRequest -Uri $Url -UseBasicParsing).Content
    if ($c -is [byte[]]) { $c = [Text.Encoding]::UTF8.GetString($c) }
    return $c
  }

  # The current Node LTS in <install dir>\node; returns the path of node.exe.
  function Install-Node {
    param([string]$Dir, [string]$Arch)
    $key = "win-$Arch-zip"
    $index = Get-Text "$Dist/index.json" | ConvertFrom-Json
    $rel = $index | Where-Object { $_.lts -and ($_.files -contains $key) } | Select-Object -First 1
    if (-not $rel) { throw "no LTS release of Node for $key in $Dist/index.json" }
    $ver = $rel.version
    $name = "node-$ver-win-$Arch"
    $target = Join-Path $Dir 'node'
    $exe = Join-Path $target 'node.exe'
    if ((Test-Path $exe) -and ((Get-ToolOutput $exe @('-p', 'process.version')) -eq $ver)) {
      Write-Host "Node $ver (the current LTS) is already in $target"
      return $exe
    }
    $tmp = Join-Path ([IO.Path]::GetTempPath()) ('cheap-eyes-' + [guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $tmp | Out-Null
    $unpack = Join-Path $Dir 'node.unpack'
    try {
      $zip = Join-Path $tmp "$name.zip"
      Write-Host "Downloading Node $ver ($name.zip) from nodejs.org"
      Invoke-WebRequest -Uri "$Dist/$ver/$name.zip" -OutFile $zip -UseBasicParsing
      $sums = Get-Text "$Dist/$ver/SHASUMS256.txt"
      $want = $null
      foreach ($line in ($sums -split "`n")) {
        $p = $line.Trim() -split '\s+'
        if ($p.Count -eq 2 -and $p[1] -eq "$name.zip") { $want = $p[0].ToLowerInvariant() }
      }
      if (-not $want) { throw "SHASUMS256.txt of $ver lists no $name.zip" }
      $got = (Get-FileHash -Algorithm SHA256 -Path $zip).Hash.ToLowerInvariant()
      if ($got -ne $want) { throw "checksum mismatch for $name.zip (SHASUMS256.txt: $want, download: $got); nothing was installed" }
      Write-Host "Checksum OK (SHA-256 from $Dist/$ver/SHASUMS256.txt)"
      # Unpacked next to the target: a temporary folder may be on another drive.
      if (Test-Path $unpack) { Remove-Item -Recurse -Force $unpack }
      Add-Type -AssemblyName System.IO.Compression.FileSystem
      [IO.Compression.ZipFile]::ExtractToDirectory($zip, $unpack)
      $new = Join-Path $unpack $name
      if (-not (Test-Path (Join-Path $new 'node.exe'))) { throw "$name.zip has no node.exe" }
      $old = Join-Path $Dir 'node.old'
      if (Test-Path $old) { Remove-Item -Recurse -Force $old -ErrorAction SilentlyContinue }
      if (Test-Path $target) {
        try {
          Rename-Item -Path $target -NewName 'node.old'
        } catch {
          Write-Host "Node in $target is in use (a client is running cheap-eyes), so it keeps its version; close the clients and run the installer again to update it."
          return $exe
        }
      }
      Move-Item -Path $new -Destination $target
      if (Test-Path $old) { Remove-Item -Recurse -Force $old -ErrorAction SilentlyContinue }
      return $exe
    } finally {
      Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue
      if (Test-Path $unpack) { Remove-Item -Recurse -Force $unpack -ErrorAction SilentlyContinue }
    }
  }

  # A usable Node on PATH: the path of node.exe and its version, or $null.
  function Find-SystemNode {
    $cmd = Get-Command node -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $cmd) { return $null }
    $v = Get-NodeVersion $cmd.Source
    if (-not $v) { return $null }
    $exe = $cmd.Source
    if (-not $exe.ToLowerInvariant().EndsWith('.exe')) { $exe = Get-ToolOutput $exe @('-p', 'process.execPath') }
    return @{ Exe = $exe; Version = $v; Source = $cmd.Source }
  }

  if (-not $env:LOCALAPPDATA) { throw 'LOCALAPPDATA is not set' }
  $Dir = Join-Path $env:LOCALAPPDATA 'Programs\cheap-eyes'
  $clients = Join-Path $Dir 'node_modules\cheap-eyes\src\clients.js'

  if ($Remove) {
    if (-not (Test-Path $Dir)) {
      Write-Host "cheap-eyes is not installed in $Dir"
      return 0
    }
    $node = Join-Path $Dir 'node\node.exe'
    if (-not (Test-Path $node)) {
      $sys = Find-SystemNode
      $node = $null
      if ($sys -and $sys.Version -ge $NodeMin) { $node = $sys.Exe }
    }
    if (-not $node -or -not (Test-Path $clients)) {
      throw "cannot remove the client entries (no Node 22.21 or newer, or no $clients). Remove the cheap-eyes entries from your clients by hand, then delete $Dir"
    }
    $a = @($clients, 'unregister', '--dir', $Dir)
    if ($PurgeState) { $a += '--purge' }
    $code = Invoke-Tool $node $a
    if ($code -ne 0) {
      Write-Host "Some client entries were not removed (see above); $Dir is kept so that this can run again."
      return $code
    }
    try {
      Remove-Item -Recurse -Force $Dir
    } catch {
      Write-Host "Could not delete $Dir ($($_.Exception.Message)). A client may still be running cheap-eyes: close the clients, then run this again or delete the folder."
      return 1
    }
    Write-Host "Removed $Dir"
    return 0
  }

  $arch = $env:PROCESSOR_ARCHITEW6432
  if (-not $arch) { $arch = $env:PROCESSOR_ARCHITECTURE }
  switch ($arch) {
    'AMD64' { $nodeArch = 'x64' }
    'ARM64' { $nodeArch = 'arm64' }
    default { throw "unsupported processor $arch (Node for Windows is built for x64 and arm64)" }
  }
  New-Item -ItemType Directory -Force -Path $Dir | Out-Null

  $node = $null
  $source = 'downloaded'
  $sys = Find-SystemNode
  if ($sys -and $sys.Version -ge $NodeMin) {
    $node = $sys.Exe
    $source = 'system'
    Write-Host "Node $($sys.Version) found: $node"
    $own = Join-Path $Dir 'node'
    if (Test-Path $own) { Remove-Item -Recurse -Force $own -ErrorAction SilentlyContinue }
  } else {
    if ($sys) { Write-Host "Node $($sys.Version) on PATH ($($sys.Source)) is older than 22.21: a separate Node goes into $Dir\node" }
    $node = Install-Node -Dir $Dir -Arch $nodeArch
  }

  $nodeDir = Split-Path -Parent $node
  $npmCli = Join-Path $nodeDir 'node_modules\npm\bin\npm-cli.js'
  $spec = $env:CHEAP_EYES_INSTALL_SPEC
  if (-not $spec) { $spec = 'cheap-eyes@latest' }
  $npmArgs = @('install', '--prefix', $Dir, '--omit=optional', '--no-audit', '--no-fund', '--update-notifier=false', '--loglevel=error', $spec)
  Write-Host "Installing $spec into $Dir"
  $savedPath = $env:Path
  try {
    $env:Path = "$nodeDir;$env:Path"
    if (Test-Path $npmCli) {
      $code = Invoke-Tool $node (@($npmCli) + $npmArgs)
    } else {
      $npm = Get-Command npm.cmd -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
      if (-not $npm) { throw "no npm next to $node and none on PATH" }
      $code = Invoke-Tool $npm.Source $npmArgs
    }
  } finally {
    $env:Path = $savedPath
  }
  if ($code -ne 0) { throw "npm install failed (exit $code)" }
  if (-not (Test-Path $clients)) { throw "the installed cheap-eyes has no client registration ($clients); it needs cheap-eyes 0.4.0 or newer" }

  $code = Invoke-Tool $node @($clients, 'register', '--dir', $Dir, '--node', $node, '--node-source', $source)
  Write-Host "Update: run the installer again. Remove: install.cmd uninstall, or & ([scriptblock]::Create((irm $ScriptUrl))) -Uninstall (purge / -Purge also deletes the state folder and the stored key)."
  return $code
}

$ceRemove = $Uninstall.IsPresent
$cePurge = $Purge.IsPresent
$ceCode = $null
foreach ($ceArg in $Rest) {
  if ($ceArg -match '^-{0,2}uninstall$') { $ceRemove = $true }
  elseif ($ceArg -match '^-{0,2}purge$') { $cePurge = $true }
  else {
    Write-Host "cheap-eyes install: unknown argument $ceArg (usage: install.ps1 [-Uninstall [-Purge]])"
    $ceCode = 2
  }
}
if ($null -eq $ceCode -and $cePurge -and -not $ceRemove) {
  Write-Host 'cheap-eyes install: -Purge goes with -Uninstall'
  $ceCode = 2
}
if ($null -eq $ceCode) {
  $ceProgress = $ProgressPreference
  $ProgressPreference = 'SilentlyContinue'
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
  try {
    $ceCode = [int](Invoke-CheapEyesSetup -Remove $ceRemove -PurgeState $cePurge | Select-Object -Last 1)
  } catch {
    Write-Host "cheap-eyes install: $($_.Exception.Message)"
    $ceCode = 1
  } finally {
    $ProgressPreference = $ceProgress
  }
}
Remove-Item Function:\Invoke-CheapEyesSetup -ErrorAction SilentlyContinue
if ($MyInvocation.MyCommand.Path) { exit $ceCode }
