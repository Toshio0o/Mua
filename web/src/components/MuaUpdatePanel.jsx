import { useEffect, useState } from 'react';
import { api } from '../lib/api.js';
import { useAuth } from '../store/auth.jsx';

export default function MuaUpdatePanel() {
  const { user } = useAuth();
  const [info, setInfo] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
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
  async function action(fn) {
    setBusy(true); setError('');
    try { setInfo(await fn()); } catch (e) { setError(e.message); }
    finally { setBusy(false); }
  }
  return (
    <div className="space-y-3 text-[13px] text-mist-300">
      <p>当前版本 {info?.version || '读取中'}　最新版本 {info?.latest || '尚未获取'}</p>
      {info?.available && <p className="font-semibold text-brand-400">发现新版本</p>}
      {info?.notes && <pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded-xl border border-ink-600 p-3">{info.notes}</pre>}
      {admin && <>
        <div className="flex flex-wrap gap-2">
          <button disabled={busy} onClick={() => action(api.checkMuaUpdate)} className="rounded-xl border px-4 py-2">检查 Mua 更新</button>
          {info?.available && <button disabled={busy || ['waiting','downloading','installing'].includes(info.state?.status)}
            onClick={() => action(api.installMuaUpdate)} className="rounded-xl brand-gradient px-4 py-2 text-white disabled:opacity-50">安装更新</button>}
        </div>
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={!!info?.auto} disabled={busy || !info}
            onChange={e => action(() => api.setMuaAutoUpdate(e.target.checked))} />
          空闲时自动安装正式版本
        </label>
      </>}
      {info?.state?.status === 'waiting' && <p>等待生成任务完成后安装。</p>}
      {info?.state?.status === 'downloading' && <p>正在下载并验证签名。</p>}
      {info?.state?.status === 'installing' && <p>正在安装和重启，页面可能暂时断开。</p>}
      {info?.state?.message && <p>{info.state.message}</p>}
      {(error || info?.error) && <p className="text-rose-500">{error || info.error}</p>}
    </div>
  );
}
