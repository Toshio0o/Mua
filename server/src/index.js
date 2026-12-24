import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import express from 'express';
import path from 'node:path';
import fs from 'node:fs';
import { CFG, MEDIA_DIR, ROOT } from './config.js';
import { db, getSettings } from './db.js';
import { requireAuth, requireAdmin, createUser, findUserByEmail } from './auth.js';
import { startWorker } from './worker.js';
import authRoutes from './routes/auth.js';
import accountRoutes from './routes/accounts.js';
import genRoutes from './routes/generate.js';
import adminRoutes from './routes/admin.js';
import billingRoutes from './routes/billing.js';
import forumRoutes from './routes/forum.js';
import apiKeyRoutes from './routes/apikeys.js';
import v1Routes from './routes/v1.js';
import queueRoutes from './routes/queue.js';
import teamRoutes from './routes/team.js';
import chatRoutes from './routes/chat.js';
import projectRoutes from './routes/projects.js';
import { setupMuaUpdates } from './mua-updates.js';

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '80mb' }));
setupMuaUpdates(app);

// 简易 CORS：开发期前端跑在 5173；绑定接口允许任意来源（用一次性 code 认证）
app.use((req, res, next) => {
  const origin = req.headers.origin;
  const isBind = req.path === '/api/accounts/bind' || req.path.startsWith('/api/accounts/bind/');
  if (origin && (isBind || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin))) {
    res.setHeader('Access-Control-Allow-Origin', isBind ? '*' : origin);
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PATCH,DELETE,OPTIONS');
  }
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

/* ------------------------------ 静态资源 ------------------------------ */
app.use('/media', express.static(MEDIA_DIR, { maxAge: '7d', fallthrough: true }));
app.use('/uploads', express.static(path.join(CFG.dataDir, 'uploads'), { maxAge: '1d', fallthrough: true }));
app.get('/download/museapi-video-extension.zip', (_req, res) => res.redirect(301, '/download/mua-account-binding.zip'));
// 浏览器扩展打包下载（scripts/build-extension.ps1 生成）
app.use('/download', express.static(path.join(ROOT, 'public'), { fallthrough: true }));

/* ------------------------------- 接口 ------------------------------- */
app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    time: Date.now(),
    version: CFG.appVersion,
    upstream: CFG.museBase,
    site: getSettings().siteName,
  });
});

const runGit = promisify(execFile);
const updateScript = fileURLToPath(new URL('../../scripts/sync-upstream.ps1', import.meta.url));
const updateState = fileURLToPath(new URL('../data/upstream-sync-state.json', import.meta.url));
fs.mkdirSync(path.dirname(updateState), { recursive: true });
function readSyncState() {
  try { return JSON.parse(fs.readFileSync(updateState, 'utf8').replace(/^\uFEFF/, '')); } catch { return null; }
}
app.get('/api/upstream-sync', requireAuth, (_req, res) => res.json(readSyncState() || { status: 'idle' }));
app.post('/api/upstream-sync', requireAuth, requireAdmin, (_req, res) => {
  if (readSyncState()?.status === 'running') return res.status(409).json({ error: '更新正在执行' });
  try {
    fs.writeFileSync(updateState, JSON.stringify({ status: 'running', startedAt: Date.now() }));
    const child = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', updateScript, '-StateFile', updateState], { detached: true, windowsHide: true, stdio: 'ignore' });
    child.on('error', () => fs.writeFileSync(updateState, JSON.stringify({ status: 'failed', message: '无法启动更新程序' })));
    child.on('exit', () => {
      if (readSyncState()?.status === 'running') {
        fs.writeFileSync(updateState, JSON.stringify({ status: 'failed', message: '更新程序提前退出，请重新检查更新', finishedAt: Date.now() }));
      }
    });
    child.unref();
    res.status(202).json({ status: 'running' });
  } catch { res.status(500).json({ error: '无法启动更新程序' }); }
});
const upstreamDir = fileURLToPath(new URL('../../upstream/muse2api/', import.meta.url));
app.get('/api/upstream-update', requireAuth, async (_req, res) => {
  try {
    const opts = { cwd: upstreamDir, timeout: 20000, windowsHide: true };
    const local = (await runGit('git', ['rev-parse', 'HEAD'], opts)).stdout.trim();
    const remote = (await runGit('git', ['ls-remote', 'origin', 'refs/heads/main'], opts)).stdout.trim().split(/\s+/)[0];
    if (!/^[a-f0-9]{40}$/.test(remote)) throw new Error('版本读取失败');
    res.json({ local, remote, updateAvailable: local !== remote, checkedAt: Date.now() });
  } catch { res.status(502).json({ error: '无法检查上游版本，请检查网络和 Git 环境' }); }
});

app.use('/api/auth', authRoutes);
app.use('/api/accounts', accountRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api', apiKeyRoutes);   // /api/keys
app.use('/api', billingRoutes);
app.use('/api', forumRoutes);
app.use('/api', queueRoutes);
app.use('/api', teamRoutes);
app.use('/api', chatRoutes);
app.use('/api/projects', projectRoutes);
app.use('/api', genRoutes);

// OpenAI 兼容对外接口（用 sk- 密钥鉴权，转发到上游）
app.use('/v1', v1Routes);

app.use('/api', (_req, res) => res.status(404).json({ error: '接口不存在' }));

/* --------------------------- 前端产物（生产） --------------------------- */
const webDist = path.join(ROOT, '..', 'web', 'dist');
// 注意：必须按路径段判断，否则 /api-platform 会被当成 API 前缀拦掉
const under = (p, base) => p === base || p.startsWith(base + '/');
if (fs.existsSync(webDist)) {
  app.use(express.static(webDist, { index: false }));
  app.get('*', (req, res, next) => {
    if (under(req.path, '/api') || under(req.path, '/media') || under(req.path, '/uploads') || under(req.path, '/v1') || under(req.path, '/download')) {
      return next();
    }
    res.sendFile(path.join(webDist, 'index.html'));
  });
  console.log('[server] 已挂载前端产物', webDist);
}

/* ------------------------------ 错误兜底 ------------------------------ */
app.use((err, _req, res, _next) => {
  console.error('[server] 未捕获异常:', err.message);
  if (res.headersSent) return;
  res.status(err.status || 500).json({ error: err.message || '服务器内部错误' });
});

/* ------------------------------ 引导数据 ------------------------------ */
function bootstrap() {
  if (CFG.jwtSecret.length < 32) {
    throw new Error('JWT_SECRET 必须在 server/.env 中配置为至少 32 个字符的随机密钥');
  }
  const email = (process.env.ADMIN_EMAIL || 'admin@muse.local').toLowerCase();
  const existing = findUserByEmail(email);
  if (!existing) {
    const password = process.env.ADMIN_PASSWORD || '';
    if (password.length < 12) {
      throw new Error('首次启动时必须在 server/.env 中设置至少 12 个字符的 ADMIN_PASSWORD');
    }
    createUser({ email, password, name: '管理员', role: 'admin', credits: 10000 });
    console.log(`[server] 已创建管理员：${email}`);
  }
  const n = db.prepare('SELECT COUNT(*) n FROM users').get().n;
  console.log(`[server] 用户总数 ${n}，媒体目录 ${MEDIA_DIR}`);
}

bootstrap();
startWorker();

app.listen(CFG.port, CFG.host, () => {
  console.log(`[server] 平台后端已启动 http://${CFG.host}:${CFG.port}`);
  console.log(`[server] 上游 muse2api ${CFG.museBase}`);
});
