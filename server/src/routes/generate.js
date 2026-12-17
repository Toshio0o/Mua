import fs from 'node:fs';
import path from 'node:path';
import { Router } from 'express';
import multer from 'multer';
import { requireAuth } from '../auth.js';
import { CFG, MEDIA_DIR } from '../config.js';
import {
  db, uid, now, createJob, getJob, updateJob, listJobs, addCredits, priceOf, getSettings,
} from '../db.js';
import * as muse from '../muse.js';

const r = Router();

function resolveWorkspace(req) {
  const projectId = typeof req.body?.projectId === 'string' ? req.body.projectId : null;
  const canvasId = typeof req.body?.canvasId === 'string' ? req.body.canvasId : null;
  if (canvasId) {
    const canvas = db.prepare('SELECT id,project_id FROM canvases WHERE id = ? AND user_id = ?').get(canvasId, req.user.id);
    if (!canvas || (projectId && projectId !== canvas.project_id)) return { error: '画布不存在或无权使用' };
    return { projectId: canvas.project_id, canvasId: canvas.id };
  }
  if (projectId && !db.prepare('SELECT id FROM projects WHERE id = ? AND user_id = ?').get(projectId, req.user.id)) {
    return { error: '项目不存在或无权使用' };
  }
  return { projectId, canvasId: null };
}

const UPLOAD_DIR = path.join(CFG.dataDir, 'uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const upload = multer({
  storage: multer.diskStorage({
    destination: UPLOAD_DIR,
    filename: (_req, file, cb) => {
      const ext = path.extname(file.originalname || '').toLowerCase() || '.png';
      cb(null, `${uid('up_')}${ext}`);
    },
  }),
  limits: { fileSize: 40 * 1024 * 1024, files: 10 },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    const document = ['.pdf', '.doc', '.docx'].includes(ext) && [
      'application/pdf',
      'application/msword',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'application/octet-stream',
    ].includes(file.mimetype);
    const media = /^(image|video|audio)\//.test(file.mimetype);
    const ok = media || document;
    cb(ok ? null : new Error('支持图片、视频、音频、PDF 和 Word 文档'), ok);
  },
});

const MIME = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
  '.gif': 'image/gif', '.heic': 'image/heic', '.avif': 'image/avif',
  '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.m4a': 'audio/mp4',
  '.pdf': 'application/pdf', '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
};

/** 把平台本地上传的参考素材转成 data URL，上游无需公网访问权限 */
function toDataUrl(localUrl) {
  const raw = String(localUrl || '');
  const name = path.basename(raw);
  if (!name || name === '.' || name === '..' || /[\\/]/.test(name)) return null;
  const dir = raw.startsWith('/media/') ? MEDIA_DIR : raw.startsWith('/uploads/') ? UPLOAD_DIR : null;
  if (!dir) return null;
  const file = path.join(dir, name);
  if (!fs.existsSync(file)) return null;
  const ext = path.extname(file).toLowerCase();
  const mime = MIME[ext] || 'application/octet-stream';
  const b64 = fs.readFileSync(file).toString('base64');
  return `data:${mime};base64,${b64}`;
}

function normalizeRefs(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const item of list) {
    if (!item) continue;
    if (typeof item === 'string') {
      if (item.startsWith('/uploads/') || item.startsWith('/media/')) {
        const d = toDataUrl(item);
        if (d) out.push({ url: d });
      } else if (/^(https?:|data:)/i.test(item)) {
        out.push({ url: item });
      }
    } else if (item.url) {
      out.push(item);
    }
  }
  return out;
}

/* ------------------------------ 上传 ------------------------------ */
r.post('/upload', requireAuth, upload.array('files', 10), (req, res) => {
  const files = (req.files || []).map((f) => {
    const mime = MIME[path.extname(f.originalname || '').toLowerCase()] || f.mimetype;
    db.prepare('INSERT INTO uploads(id, user_id, filename, mime, bytes, created_at) VALUES(?,?,?,?,?,?)')
      .run(uid('u_'), req.user.id, f.filename, mime, f.size, now());
    return { url: `/uploads/${f.filename}`, name: f.originalname, bytes: f.size, mime };
  });
  if (!files.length) return res.status(400).json({ error: '没有收到文件' });
  res.json({ files });
});

/* ------------------------------ 视频 ------------------------------ */
r.post('/videos', requireAuth, async (req, res) => {
  const { prompt, duration = 5, size = '16:9', images = [], model = 'muse-video-2.0', video_mode = null, extra = null } = req.body || {};
  if (!prompt || String(prompt).trim().length < 2) {
    return res.status(400).json({ error: '请填写画面描述' });
  }
  const workspace = resolveWorkspace(req);
  if (workspace.error) return res.status(404).json({ error: workspace.error });
  const dur = CFG.videoDurations.includes(Number(duration)) ? Number(duration) : 5;
  const params = { duration: dur, size: CFG.videoSizes.includes(size) ? size : '16:9', images, extra };
  const cost = priceOf('video', params);

  const fresh = db.prepare('SELECT credits FROM users WHERE id = ?').get(req.user.id);
  if (fresh.credits < cost) {
    return res.status(402).json({ error: `积分不足，本次需要 ${cost}，当前 ${fresh.credits}` });
  }

  const job = createJob(req.user.id, 'video', String(prompt).trim(), params, cost);
  updateJob(job.id, { project_id: workspace.projectId, canvas_id: workspace.canvasId });
  addCredits(req.user.id, -cost, '创建视频任务', job.id);

  try {
    const refs = normalizeRefs(images);
    const payload = {
      prompt: String(prompt).trim(),
      model,
      duration: dur,
      size: params.size,
    };
    if (refs.length) payload.images = refs;
    if (video_mode === 'edit' || video_mode === 'extend') payload.video_mode = video_mode;
    if (extra) payload.extra = String(extra).slice(0, 500);

    const out = await muse.createVideo(payload);
    const upstreamId = out?.id || out?.task_id;
    if (!upstreamId) throw new Error('上游未返回任务 ID');
    updateJob(job.id, { upstream_id: upstreamId, status: 'processing', progress: 15 });
    res.json({ job: getJob(job.id) });
  } catch (e) {
    updateJob(job.id, { status: 'failed', error: e.message, finished_at: Date.now() });
    addCredits(req.user.id, cost, '任务创建失败退还', job.id);
    updateJob(job.id, { refunded: 1 });
    res.status(502).json({ error: `创建任务失败：${e.message}`, refunded: true });
  }
});

/* ------------------------------ 图片 ------------------------------ */
r.post('/images', requireAuth, async (req, res) => {
  const { prompt, size = '1:1', images = [] } = req.body || {};
  if (!prompt || String(prompt).trim().length < 2) {
    return res.status(400).json({ error: '请填写提示词' });
  }
  const workspace = resolveWorkspace(req);
  if (workspace.error) return res.status(404).json({ error: workspace.error });
  const params = { size: CFG.imageSizes.includes(size) ? size : '1:1', images };
  const cost = priceOf('image', params);

  const fresh = db.prepare('SELECT credits FROM users WHERE id = ?').get(req.user.id);
  if (fresh.credits < cost) {
    return res.status(402).json({ error: `积分不足，本次需要 ${cost}，当前 ${fresh.credits}` });
  }

  const job = createJob(req.user.id, 'image', String(prompt).trim(), params, cost);
  updateJob(job.id, { project_id: workspace.projectId, canvas_id: workspace.canvasId });
  addCredits(req.user.id, -cost, '创建图片任务', job.id);

  try {
    const refs = normalizeRefs(images);
    const payload = { prompt: String(prompt).trim(), model: 'muse-image-2.0', size: params.size };
    if (refs.length) payload.images = refs;

    const out = await muse.createImageTask(payload);
    const upstreamId = out?.id || out?.task_id;
    if (!upstreamId) throw new Error('上游未返回任务 ID');
    updateJob(job.id, { upstream_id: upstreamId, status: 'processing', progress: 10 });
    res.json({ job: getJob(job.id) });
  } catch (e) {
    updateJob(job.id, { status: 'failed', error: e.message, finished_at: Date.now() });
    addCredits(req.user.id, cost, '任务创建失败退还', job.id);
    updateJob(job.id, { refunded: 1 });
    res.status(502).json({ error: `创建任务失败：${e.message}`, refunded: true });
  }
});

/* ------------------------------ 任务 ------------------------------ */
r.get('/jobs', requireAuth, (req, res) => {
  const page = Math.max(1, Number(req.query.page) || 1);
  const pageSize = Math.min(60, Math.max(1, Number(req.query.pageSize) || 24));
  const out = listJobs({
    userId: req.user.role === 'admin' && req.query.all === '1' ? null : req.user.id,
    type: req.query.type || null,
    status: req.query.status || null,
    projectId: req.query.projectId || null,
    canvasId: req.query.canvasId || null,
    page,
    pageSize,
  });
  res.json(out);
});

r.get('/jobs/:id', requireAuth, (req, res) => {
  const job = getJob(req.params.id);
  if (!job) return res.status(404).json({ error: '任务不存在' });
  if (job.userId !== req.user.id && req.user.role !== 'admin') {
    return res.status(403).json({ error: '无权查看' });
  }
  res.json({ job });
});

r.delete('/jobs/:id', requireAuth, (req, res) => {
  const job = getJob(req.params.id);
  if (!job) return res.status(404).json({ error: '任务不存在' });
  if (job.userId !== req.user.id && req.user.role !== 'admin') {
    return res.status(403).json({ error: '无权删除' });
  }
  if (job.mediaFile) {
    try { fs.unlinkSync(path.join(CFG.dataDir, 'media', job.mediaFile)); } catch { /* ignore */ }
  }
  db.prepare('DELETE FROM jobs WHERE id = ?').run(job.id);
  res.json({ ok: true });
});

/* --------------------------- 元信息 / 定价 --------------------------- */
r.get('/meta', requireAuth, (_req, res) => {
  const s = getSettings();
  res.json({
    siteName: s.siteName,
    version: CFG.appVersion,
    notice: s.notice,
    durations: CFG.videoDurations,
    sizes: CFG.imageSizes,
    imageSizes: CFG.imageSizes,
    videoSizes: CFG.videoSizes,
    price: {
      videoBase: Number(s.priceVideoBase),
      videoPerSecond: Number(s.priceVideoPerSecond),
      image: Number(s.priceImage),
    },
  });
});

export default r;
