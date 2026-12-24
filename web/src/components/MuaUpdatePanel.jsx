import { useEffect, useState } from 'react';
import { Loader2, CheckCircle2, AlertCircle } from 'lucide-react';
import { api } from '../lib/api.js';
import { useAuth } from '../store/auth.jsx';

export default function MuaUpdatePanel() {
  const { user } = useAuth();
  const [info, setInfo] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState(null);
  const admin = user?.role === 'admin';
  useEffect(() => {
    let active = true;
    const refresh = async () => {
      try { const data = await api.muaUpdate(); if (active) setInfo(data); }
      catch (e) { if (active) setError(e.message); }
    };
    refresh();
    const timer = setInterval(refresh, 3000);
    return () => { active = false; clearInterval(timer); };
  }, []);
  async function action(fn, kind) {
    setBusy(kind); setError(''); setFeedback(null);
    try {
      const result = await fn();
      setInfo(result);
      if (kind === 'check') {
        setFeedback(result.error
          ? { error: true, text: '检查失败：' + result.error }
          : { text: result.available ? '检查完成，发现新版本。' : '检查完成，当前已是最新版本。' });
      } else if (kind === 'install') setFeedback({ text: '更新请求已提交。' });
      else setFeedback({ text: result.auto ? '已开启自动安装。' : '已关闭自动安装。' });
    } catch (e) { setError(e.message); }
    finally { setBusy(false); }
  }
  return (
    <div className="space-y-3 text-[13px] text-mist-300">
      <p>当前版本 {info?.version || '读取中'}　最新版本 {info?.latest || '尚未获取'}</p>
      {info?.available && <p className="font-semibold text-brand-400">发现新版本</p>}
      {info?.notes && <pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded-xl border border-ink-600 p-3">{info.notes}</pre>}
      {admin && <>
        <div className="flex flex-wrap gap-2">
          <button disabled={busy} aria-busy={busy} onClick={() => action(api.checkMuaUpdate, 'check')}
            className="flex items-center gap-2 rounded-xl border border-brand-500/50 px-4 py-2 cursor-pointer transition hover:bg-brand-500/10 active:scale-95 active:bg-brand-500/20 focus-visible:outline-2 focus-visible:outline-brand-500 disabled:cursor-wait disabled:opacity-60">
            {busy === 'check' && <Loader2 size={15} className="animate-spin" />}
            {busy === 'check' ? '正在检查' : '检查 Mua 更新'}
          </button>
          {info?.available && <button disabled={busy || ['waiting','downloading','installing'].includes(info.state?.status)}
            onClick={() => action(api.installMuaUpdate, 'install')} className="rounded-xl brand-gradient px-4 py-2 text-white transition active:scale-95 disabled:opacity-50">安装更新</button>}
        </div>
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={!!info?.auto} disabled={busy || !info}
            onChange={e => action(() => api.setMuaAutoUpdate(e.target.checked), 'auto')} />
          空闲时自动安装正式版本
        </label>
      </>}
      <div role="status" aria-live="polite">
        {busy && <p className="flex items-center gap-2"><Loader2 size={14} className="animate-spin" /> 请求处理中，请稍候。</p>}
        {!busy && feedback && <p className={feedback.error ? 'flex items-center gap-2 text-rose-500' : 'flex items-center gap-2 text-emerald-600'}>
          {feedback.error ? <AlertCircle size={15} /> : <CheckCircle2 size={15} />}{feedback.text}
        </p>}
      </div>
      {info?.state?.status === 'waiting' && <p>等待生成任务完成后安装。</p>}
      {info?.state?.status === 'downloading' && <p>正在下载并验证签名。</p>}
      {info?.state?.status === 'installing' && <p>正在安装和重启，页面可能暂时断开。</p>}
      {info?.state?.message && <p>{info.state.message}</p>}
      {(error || info?.error) && <p className="text-rose-500">{error || info.error}</p>}
    </div>
  );
}
