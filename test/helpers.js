import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { pathToFileURL } from 'node:url';
import { after } from 'node:test';

// A fresh temp dir per call, removed when the test file finishes. Resolved with the
// native realpath, which the server uses too: on Windows the JS realpath keeps 8.3
// short names (C:\Users\RUNNER~1), the native one expands them.
export function tmpDir(prefix = 'cheap-eyes-') {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

export function writeJson(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(obj, null, 2));
  return file;
}

// An env that cannot pick up the developer's real config or state dir.
export function isolatedEnv(home, extra = {}) {
  return {
    APPDATA: path.join(home, 'AppData', 'Roaming'),
    LOCALAPPDATA: path.join(home, 'AppData', 'Local'),
    ...extra,
  };
}

// Whether Node reads NODE_USE_ENV_PROXY at start: 22.x from 22.21, any major from 23.
export function nodeHasEnvProxy(version = process.versions.node) {
  const [major, minor] = version.split('.').map(Number);
  return major > 22 || (major === 22 && minor >= 21);
}

export const CLI = path.join(import.meta.dirname, '..', 'src', 'cli.js');

// Arguments for spawning the CLI with the network disabled (fetch throws).
const NO_NETWORK = pathToFileURL(path.join(import.meta.dirname, 'fixtures', 'no-network.mjs')).href;
export const CLI_ARGS = ['--import', NO_NETWORK, CLI];

export function watchStderr(child) {
  let text = '';
  child.stderr.on('data', (b) => (text += b));
  const closed = new Promise((resolve) => child.once('close', resolve));
  const waitFor = (pattern) => new Promise((resolve, reject) => {
    function cleanup() {
      clearTimeout(timer);
      child.stderr.off('data', check);
      child.off('close', failed);
    }
    function check() {
      const match = pattern.exec(text);
      if (!match) return;
      cleanup();
      resolve(match);
    }
    function failed() {
      cleanup();
      reject(new Error(`did not see ${pattern} on stderr: ${text}`));
    }
    const timer = setTimeout(failed, 30_000);
    child.stderr.on('data', check);
    child.once('close', failed);
    check();
    if (child.stderr.closed) failed();
  });
  return { stderr: () => text, waitFor, closed };
}

// A ZIP of stored (uncompressed) entries: local headers, central directory, end record.
export function storedZip(entries) {
  const locals = [];
  const centrals = [];
  let off = 0;
  for (const { name, data } of entries) {
    const n = Buffer.from(name, 'utf8');
    const crc = zlib.crc32(data);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0x0800, 6);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(data.length, 18);
    lh.writeUInt32LE(data.length, 22);
    lh.writeUInt16LE(n.length, 26);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(0x0800, 8);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(data.length, 20);
    ch.writeUInt32LE(data.length, 24);
    ch.writeUInt16LE(n.length, 28);
    ch.writeUInt32LE(off, 42);
    locals.push(lh, n, data);
    centrals.push(ch, n);
    off += 30 + n.length + data.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(off, 16);
  return Buffer.concat([...locals, cd, end]);
}

// A minimal Word document: one paragraph per item of `paragraphs`, plus `image`
// (bytes) as a media part.
export function docxBytes(paragraphs, { image = null } = {}) {
  const xml = (s) => Buffer.from(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n${s}`, 'utf8');
  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const entries = [
    {
      name: '[Content_Types].xml',
      data: xml(
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
      ),
    },
    {
      name: '_rels/.rels',
      data: xml(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`),
    },
    {
      name: 'word/_rels/document.xml.rels',
      data: xml(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${image ? `<Relationship Id="rId9" Type="${R}/image" Target="media/image1.png"/>` : ''}</Relationships>`),
    },
    {
      name: 'word/document.xml',
      data: xml(`<w:document xmlns:w="${W}"><w:body>${paragraphs.map((p) => `<w:p><w:r><w:t xml:space="preserve">${esc(p)}</w:t></w:r></w:p>`).join('')}</w:body></w:document>`),
    },
  ];
  if (image) entries.push({ name: 'word/media/image1.png', data: image });
  return storedZip(entries);
}

// `env` with a PSModulePath as Windows PowerShell 5.1 inherits it when started from
// PowerShell 7 (pwsh -> node -> powershell.exe in a GitHub Actions step, or a person at a
// pwsh prompt): first a folder with a Microsoft.PowerShell.Utility module that 5.1 cannot
// load, as PowerShell 7's is, so 5.1 fails to autoload its own. Returns a new object.
export function ps7ModuleEnv(box, env) {
  const dir = path.join(box, 'ps7-modules');
  const mod = path.join(dir, 'Microsoft.PowerShell.Utility');
  fs.mkdirSync(mod, { recursive: true });
  fs.writeFileSync(
    path.join(mod, 'Microsoft.PowerShell.Utility.psd1'),
    "@{ ModuleVersion = '7.0.0.0'; CompatiblePSEditions = @('Core'); PowerShellVersion = '3.0'; NestedModules = 'Microsoft.PowerShell.Commands.Utility.dll'; CmdletsToExport = @('Get-FileHash', 'Invoke-WebRequest', 'ConvertFrom-Json', 'Select-Object', 'Write-Host', 'Add-Type', 'Out-String'); FunctionsToExport = @() }\r\n",
  );
  const out = { ...env };
  const key = Object.keys(out).find((k) => k.toLowerCase() === 'psmodulepath') ?? 'PSModulePath';
  out[key] = [dir, out[key]].filter(Boolean).join(';');
  return out;
}
