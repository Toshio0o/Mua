import { execFileSync } from 'node:child_process';
import { createHash, sign } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const version = process.argv[2];
if (!/^\d+\.\d+\.\d+$/.test(version || '')) throw new Error('请提供版本号');
const key = process.env.MUA_RELEASE_SIGNING_KEY;
if (!key) throw new Error('缺少 MUA_RELEASE_SIGNING_KEY');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'web/package.json')));
if (pkg.version !== version) throw new Error('版本号与 web/package.json 不一致');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mua-release-'));
const psQuote = s => "'" + s.replaceAll("'", "''") + "'";
const ps = code => execFileSync('powershell.exe', ['-NoProfile', '-EncodedCommand', Buffer.from(code, 'utf16le').toString('base64')]);
const out = path.join(root, 'release-output');
fs.mkdirSync(out, { recursive: true });
try {
  const archive = path.join(tmp, 'source.zip');
  execFileSync('git', ['archive', '--format=zip', '-o', archive, 'HEAD'], { cwd: root });
  const stage = path.join(tmp, 'stage');
  ps('Expand-Archive -LiteralPath ' + psQuote(archive) + ' -DestinationPath ' + psQuote(stage));
  fs.cpSync(path.join(root, 'web/dist'), path.join(stage, 'web/dist'), { recursive: true });
  // An explicit inventory lets the installer restore overwritten files on failure.
  const files = [];
  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else files.push(path.relative(stage, full).split(path.sep).join('/'));
    }
  }
  walk(stage);
  fs.writeFileSync(path.join(stage, 'mua-files.json'), JSON.stringify(files));
  const filename = 'mua-' + version + '.zip';
  const zip = path.join(out, filename);
  ps('Compress-Archive -Path (Join-Path ' + psQuote(stage) + " '*') -DestinationPath " + psQuote(zip) + ' -Force');
  const sha256 = createHash('sha256').update(fs.readFileSync(zip)).digest('hex');
  const signature = sign(null, Buffer.from(version + '\n' + sha256 + '\n' + filename), key).toString('base64');
  fs.writeFileSync(path.join(out, 'mua-update.json'), JSON.stringify({ version, filename, sha256, signature }, null, 2));
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
