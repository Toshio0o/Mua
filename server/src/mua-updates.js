import fs from 'node:fs';
import path from 'node:path';
import { createHash, verify } from 'node:crypto';
import { spawn } from 'node:child_process';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { CFG } from './config.js';
import { db } from './db.js';
import { requireAuth, requireAdmin } from './auth.js';
import { status as upstreamStatus } from './muse.js';

const root = fileURLToPath(new URL('../../', import.meta.url));
const dir = path.join(CFG.dataDir, 'mua-updates');
const stateFile = path.join(dir, 'state.json');
const prefsFile = path.join(dir, 'prefs.json');
const key = fs.readFileSync(path.join(root, 'server/keys/mua-release-public.pem'));
const version = JSON.parse(fs.readFileSync(path.join(root, 'web/package.json'))).version;
const repo = 'Toshio0o/Mua';
fs.mkdirSync(dir, { recursive: true });
function read(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}
function write(file, data) {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data));
  fs.renameSync(tmp, file);
}
const state = () => read(stateFile, { status: 'idle' });
let release = null, lastCheck = null, checkError = null, busy = false;
function newer(a, b) {
  const x = a.split('.').map(Number), y = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}
async function github(url, accept = 'application/vnd.github+json') {
  const headers = { Accept: accept, 'User-Agent': 'Mua-Updater' };
  if (process.env.MUA_RELEASE_TOKEN) headers.Authorization = 'Bearer ' + process.env.MUA_RELEASE_TOKEN;
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(60000) });
  if (!res.ok) throw new Error('GitHub 返回 HTTP ' + res.status);
  return res;
}
async function publicAsset(tag, name) {
  const url = 'https://github.com/' + repo + '/releases/' +
    (tag ? 'download/' + tag : 'latest/download') + '/' + name;
  const res = await fetch(url, { headers: { 'User-Agent': 'Mua-Updater' }, signal: AbortSignal.timeout(60000) });
  if (!res.ok) throw new Error('GitHub 更新文件返回 HTTP ' + res.status);
  return res;
}
function validate(m) {
  if (!/^\d+\.\d+\.\d+$/.test(m.version) || m.filename !== 'mua-' + m.version + '.zip' ||
      !/^[a-f0-9]{64}$/.test(m.sha256) ||
      !verify(null, Buffer.from(m.version + '\n' + m.sha256 + '\n' + m.filename), key, Buffer.from(m.signature, 'base64')))
    throw new Error('更新包签名无效');
}
async function check() {
  try {
    // Public release downloads do not consume the REST API's shared rate limit.
    if (!process.env.MUA_RELEASE_TOKEN) {
      const m = await (await publicAsset(null, 'mua-update.json')).json();
      validate(m);
      release = { manifest: m, notes: '', available: newer(m.version, version) };
      checkError = null;
      lastCheck = Date.now();
      return;
    }
    const r = await (await github('https://api.github.com/repos/' + repo + '/releases/latest')).json();
    const manifest = r.assets?.find(a => a.name === 'mua-update.json');
    if (!manifest || !/^v\d+\.\d+\.\d+$/.test(r.tag_name)) throw new Error('最新发布缺少签名更新包');
    const m = await (await github('https://api.github.com/repos/' + repo + '/releases/assets/' + manifest.id, 'application/octet-stream')).json();
    validate(m);
    if ('v' + m.version !== r.tag_name) throw new Error('发布版本与签名不一致');
    const asset = r.assets.find(a => a.name === m.filename);
    if (!asset) throw new Error('发布缺少更新包');
    release = { manifest: m, assetId: asset.id, notes: r.body || '', available: newer(m.version, version) };
    checkError = null;
  } catch (e) { release = null; checkError = e.message; }
  lastCheck = Date.now();
}
function activeJobs() {
  return db.prepare("SELECT count(*) AS n FROM jobs WHERE status IN ('queued','processing')").get().n;
}
async function install() {
  if (busy || state().status === 'installing') return;
  if (!release?.available) throw new Error('没有可安装的更新');
  if (fs.existsSync(path.join(root, '.git'))) {
    const changes = execFileSync('git', ['diff', 'HEAD', '--name-only', '-z'], { cwd: root, encoding: 'utf8', windowsHide: true }).split('\0').filter(Boolean);
    const managed = read(path.join(dir, 'installed-files.json'), {});
    if (changes.some(f => !managed[f] || !fs.existsSync(path.join(root, f)) ||
        createHash('sha256').update(fs.readFileSync(path.join(root, f))).digest('hex') !== managed[f]))
      throw new Error('检测到本地源码修改，请先备份并提交修改后再安装更新');
  }
  const upstream = await upstreamStatus();
  if (activeJobs() || upstream.tasks?.some(t => ['queued', 'processing'].includes(t.status))) {
    write(stateFile, { status: 'waiting', version: release.manifest.version }); return;
  }
  busy = true;
  const current = release;
  write(stateFile, { status: 'downloading', version: current.manifest.version });
  try {
    const res = current.assetId
      ? await github('https://api.github.com/repos/' + repo + '/releases/assets/' + current.assetId, 'application/octet-stream')
      : await publicAsset('v' + current.manifest.version, current.manifest.filename);
    const bytes = Buffer.from(await res.arrayBuffer());
    if (createHash('sha256').update(bytes).digest('hex') !== current.manifest.sha256) throw new Error('更新包校验失败');
    validate(current.manifest);
    const stage = path.join(dir, 'stage-' + current.manifest.version + '-' + Date.now());
    fs.mkdirSync(stage, { recursive: true });
    fs.writeFileSync(path.join(stage, 'update.zip'), bytes);
    write(path.join(stage, 'manifest.json'), current.manifest);
    fs.copyFileSync(path.join(root, 'scripts/mua-install.mjs'), path.join(stage, 'install.mjs'));
    // A task may have started during the download.
    const latestStatus = await upstreamStatus();
    if (activeJobs() || latestStatus.tasks?.some(t => ['queued', 'processing'].includes(t.status))) {
      write(stateFile, { status: 'waiting', version: current.manifest.version }); busy = false; return;
    }
    write(stateFile, { status: 'installing', version: current.manifest.version });
    const log = fs.openSync(path.join(stage, 'install.log'), 'a');
    const child = spawn(process.execPath, [path.join(stage, 'install.mjs'), root, stage, String(process.pid)], {
      detached: true, windowsHide: true, stdio: ['ignore', log, log],
    });
    fs.closeSync(log);
    child.on('error', e => { busy = false; write(stateFile, { status: 'failed', message: e.message }); });
    child.on('exit', () => {
      if (state().status === 'installing') {
        busy = false;
        write(stateFile, { status: 'failed', message: '更新程序提前退出，请查看安装日志' });
      }
    });
    child.unref();
  } catch (e) { busy = false; write(stateFile, { status: 'failed', message: e.message }); throw e; }
}
export function setupMuaUpdates(app) {
  // Block new writes only during the final installation.
  app.use('/api', (req, res, next) => {
    if (state().status === 'installing' && !['GET','HEAD','OPTIONS'].includes(req.method))
      return res.status(503).json({ error: 'Mua 正在更新，请稍后再试' });
    next();
  });
  const view = () => ({ version, latest: release?.manifest.version || null, available: !!release?.available,
    notes: release?.notes || '', lastCheck, error: checkError, auto: read(prefsFile, {}).auto === true, state: state() });
  app.get('/api/mua-update', requireAuth, (_req, res) => res.json(view()));
  app.post('/api/mua-update/check', requireAuth, requireAdmin, async (_req, res) => { await check(); res.json(view()); });
  app.patch('/api/mua-update', requireAuth, requireAdmin, (req, res) => {
    write(prefsFile, { auto: req.body?.auto === true }); res.json(view());
  });
  app.post('/api/mua-update/install', requireAuth, requireAdmin, async (_req, res) => {
    if (process.platform !== 'win32') return res.status(400).json({ error: '当前安装程序仅支持 Windows' });
    try { await install(); res.json(view()); } catch (e) { res.status(502).json({ error: e.message }); }
  });
  const tick = async () => {
    if (busy || state().status === 'installing') return;
    if (!lastCheck || Date.now() - lastCheck > 6 * 3600000) await check();
    if (process.platform === 'win32' && release?.available &&
        (read(prefsFile, {}).auto || state().status === 'waiting')) {
      try { await install(); } catch { /* state records failure */ }
    }
  };
  setTimeout(tick, 10000).unref();
  setInterval(tick, 30000).unref();
}
