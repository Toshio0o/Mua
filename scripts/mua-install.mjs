import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash, verify } from 'node:crypto';
const [root, stage, pidText] = process.argv.slice(2);
const data = path.dirname(stage);
const state = path.join(data, 'state.json');
const backup = path.join(stage, 'backup');
const unpack = path.join(stage, 'unpacked');
const quote = s => "'" + s.replaceAll("'", "''") + "'";
function ps(code) {
  execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-EncodedCommand',
    Buffer.from("$ErrorActionPreference='Stop'; " + code, 'utf16le').toString('base64')], { windowsHide: true, timeout: 180000 });
}
function status(status, message) {
  const tmp = state + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify({ status, message, finishedAt: Date.now() }));
  fs.renameSync(tmp, state);
}
function allowed(f) {
  return /^(server\/src\/|server\/keys\/|server\/package(?:-lock)?\.json$|web\/(?:src\/|public\/|dist\/|package(?:-lock)?\.json$|index\.html$|vite\.config\.)|scripts\/|start\.ps1$|stop\.ps1$|upstream\/muse2api\/)/.test(f)
    && !/(^|\/)(?:\.git|\.venv|data|node_modules|\.env)(\/|$)/.test(f);
}
const copied = [];
let stopped = false, modulesSwapped = false;
const modules = path.join(root, 'server/node_modules');
const oldModules = path.join(stage, 'old-node-modules');
const pointer = path.join(root, 'server/data/mua-python-path.txt');
let oldPointer = null, pointerChanged = false;
function stopUpstream() {
  ps(`$line = netstat -ano | Select-String '127\\.0\\.0\\.1:18610\\s+.*LISTENING' | Select-Object -First 1
if ($line) {
  $listener = [int](($line.ToString().Trim() -split '\\s+')[-1])
  if ((Get-Process -Id $listener).ProcessName -notmatch '^python') { throw '上游进程异常' }
  $spec = Invoke-RestMethod http://127.0.0.1:18610/openapi.json
  if ($spec.info.title -ne 'muse2api') { throw '上游服务异常' }
  Stop-Process -Id $listener -Force
}`);
}
function start() { ps('& ' + quote(path.join(root, 'start.ps1'))); }
try {
  const m = JSON.parse(fs.readFileSync(path.join(stage, 'manifest.json')));
  const key = fs.readFileSync(path.join(root, 'server/keys/mua-release-public.pem'));
  const zip = path.join(stage, 'update.zip');
  if (!/^\d+\.\d+\.\d+$/.test(m.version) || m.filename !== 'mua-' + m.version + '.zip' ||
      !verify(null, Buffer.from(m.version + '\n' + m.sha256 + '\n' + m.filename), key, Buffer.from(m.signature, 'base64')) ||
      createHash('sha256').update(fs.readFileSync(zip)).digest('hex') !== m.sha256) throw new Error('签名或校验值无效');
  fs.rmSync(unpack, { recursive: true, force: true });
  ps('Expand-Archive -LiteralPath ' + quote(zip) + ' -DestinationPath ' + quote(unpack));
  const files = JSON.parse(fs.readFileSync(path.join(unpack, 'mua-files.json')));
  const selected = files.filter(allowed);
  for (const f of selected) {
    if (f.includes('..') || path.isAbsolute(f) || !fs.statSync(path.join(unpack, f)).isFile()) throw new Error('更新文件路径无效');
  }
  const changed = f => !fs.existsSync(path.join(root, f)) ||
    !fs.readFileSync(path.join(root, f)).equals(fs.readFileSync(path.join(unpack, f)));
  // Prepare dependencies before stopping services.
  const nodeChanged = changed('server/package-lock.json') || changed('server/package.json');
  if (nodeChanged) execFileSync('cmd.exe', ['/d', '/c', 'npm ci --omit=dev --no-audit --no-fund'], {
    cwd: path.join(unpack, 'server'), windowsHide: true, timeout: 900000 });
  let python = null;
  if (changed('upstream/muse2api/requirements.txt')) {
    const env = path.join(root, 'server/data/mua-runtimes', m.version, 'venv');
    const base = path.join(root, 'upstream/muse2api/.venv/Scripts/python.exe');
    execFileSync(base, ['-m', 'venv', env], { windowsHide: true, timeout: 300000 });
    python = path.join(env, 'Scripts/python.exe');
    execFileSync(python, ['-m', 'pip', 'install', '-r', path.join(unpack, 'upstream/muse2api/requirements.txt')], { windowsHide: true, timeout: 900000 });
  }
  fs.mkdirSync(backup, { recursive: true });
  const pid = Number(pidText);
  if (!Number.isInteger(pid) || pid <= 1 || pid === process.pid) throw new Error('服务进程无效');
  ps('if ((Get-Process -Id ' + pid + ').ProcessName -ne "node") { throw "服务进程异常" }; Stop-Process -Id ' + pid + ' -Force');
  stopped = true;
  stopUpstream();
  for (const f of selected) {
    const dest = path.join(root, f), save = path.join(backup, f);
    const exists = fs.existsSync(dest);
    if (exists) { fs.mkdirSync(path.dirname(save), { recursive: true }); fs.copyFileSync(dest, save); }
    copied.push({ dest, save, exists });
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(path.join(unpack, f), dest);
  }
  if (nodeChanged) {
    fs.renameSync(modules, oldModules);
    modulesSwapped = true;
    fs.renameSync(path.join(unpack, 'server/node_modules'), modules);
  }
  if (python) {
    oldPointer = fs.existsSync(pointer) ? fs.readFileSync(pointer) : null;
    fs.writeFileSync(pointer, python); pointerChanged = true;
  }
  start();
  const health = JSON.parse(execFileSync('powershell.exe', ['-NoProfile', '-Command',
    'Invoke-RestMethod http://127.0.0.1:8787/api/health | ConvertTo-Json -Compress'], { encoding: 'utf8', windowsHide: true }));
  if (health.version !== m.version) throw new Error('新版本健康检查失败');
  const hashes = {};
  for (const f of selected) hashes[f] = createHash('sha256').update(fs.readFileSync(path.join(root, f))).digest('hex');
  fs.writeFileSync(path.join(data, 'installed-files.json'), JSON.stringify(hashes));
  status('success', 'Mua 已更新至 ' + m.version);
} catch (e) {
  if (stopped) {
    try {
      // Stop a partially started new instance before restoring files.
      ps(`$line = netstat -ano | Select-String '127\\.0\\.0\\.1:8787\\s+.*LISTENING' | Select-Object -First 1
if ($line) { $n = [int](($line.ToString().Trim() -split '\\s+')[-1]); if ((Get-Process -Id $n).ProcessName -eq 'node') { Stop-Process -Id $n -Force } }`);
      stopUpstream();
      for (const f of copied.reverse()) {
        if (f.exists) fs.copyFileSync(f.save, f.dest);
        else if (fs.existsSync(f.dest)) fs.unlinkSync(f.dest);
      }
      if (modulesSwapped) {
        if (fs.existsSync(modules)) fs.rmSync(modules, { recursive: true, force: true });
        fs.renameSync(oldModules, modules);
      }
      if (pointerChanged) {
        if (oldPointer) fs.writeFileSync(pointer, oldPointer);
        else fs.unlinkSync(pointer);
      }
      status('failed', '更新失败，正在恢复原版本：' + e.message);
      start();
    } catch (rollback) { status('failed', '恢复失败，请查看备份：' + backup + '；' + rollback.message); }
  } else status('failed', '更新准备失败：' + e.message);
}
