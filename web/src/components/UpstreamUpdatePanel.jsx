import { useEffect, useState } from 'react';
import { Loader2, CheckCircle2 } from 'lucide-react';
import { api } from '../lib/api.js';
import { useAuth } from '../store/auth.jsx';

export default function UpstreamUpdatePanel() {
  const { user } = useAuth();
  const [info, setInfo] = useState(null);
  const [sync, setSync] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [checked, setChecked] = useState(false);
  async function check() {
    setBusy(true); setError(''); setChecked(false);
    try { setInfo(await api.checkUpstreamUpdate()); setChecked(true); }
    catch (e) { setError(e.message); }
    finally { setBusy(false); }
  }
  useEffect(() => {
    let active = true;
    async function refresh() {
      try {
        const state = await api.upstreamSyncStatus();
        if (!active) return;
        setSync(state);
        if (state.status === 'success') {
          const result = await api.checkUpstreamUpdate();
          if (active) setInfo(result);
        }
      } catch (e) { if (active) setError(e.message); }
    }
    refresh();
    return () => { active = false; };
  }, []);
  useEffect(() => {
    if (sync?.status !== 'running') return;
    const timer = setInterval(async () => {
      try {
        const state = await api.upstreamSyncStatus();
        setSync(state);
        if (state.status === 'success') {
          setInfo(await api.checkUpstreamUpdate());
        }
      } catch (e) { setError(e.message); }
    }, 2000);
    return () => clearInterval(timer);
  }, [sync?.status]);
  async function start() {
    setError('');
    try { setSync(await api.syncUpstream()); }
    catch (e) { setError(e.message); }
  }
  const running = sync?.status === 'running';
  return (
    <div className="space-y-3 text-[13px]">
      <div className="flex gap-2">
        <button disabled={busy || running} aria-busy={busy} onClick={check} className="flex items-center gap-2 rounded-xl border border-brand-500/50 px-4 py-2 cursor-pointer transition hover:bg-brand-500/10 active:scale-95 focus-visible:outline-2 disabled:cursor-wait disabled:opacity-60">
          {busy && <Loader2 size={15} className="animate-spin" />}
          {busy ? '正在检查' : '检查更新'}
        </button>
        {info?.updateAvailable && user?.role === 'admin' && (
          <button disabled={running} onClick={start} className="rounded-xl brand-gradient px-4 py-2 text-white disabled:opacity-50">
            {running ? '正在同步' : '同步更新'}
          </button>
        )}
      </div>
      {checked && <p role="status" className="flex items-center gap-2 text-emerald-600"><CheckCircle2 size={15} /> 检查完成</p>}
      {info && <div>{info.updateAvailable ? '发现上游更新' : '本地已是最新版本'}
        <p className="mt-2 font-mono">本地 {info.local.slice(0, 7)} / 上游 {info.remote.slice(0, 7)}</p>
      </div>}
      {running && <p>正在同步代码并重启上游，请稍候。</p>}
      {sync?.message && <p className={sync.status === 'failed' ? 'text-rose-500' : 'text-emerald-600'}>{sync.message}</p>}
      {error && <p className="text-rose-500">{error}</p>}
    </div>
  );
}
