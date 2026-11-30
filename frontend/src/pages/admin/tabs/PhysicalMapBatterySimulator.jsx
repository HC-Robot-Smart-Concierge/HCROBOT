import React, { useEffect, useState } from 'react';
import { BatteryLow } from 'lucide-react';
import { fetchBatterySimulation, setBatterySimulation } from '../../../services/workflowApi';

/** Pretend the battery is at some percent, to try the low-battery branch of a running workflow. */
export function PhysicalMapBatterySimulator({ workflow = null }) {
  const [state, setState] = useState(null);
  const [percent, setPercent] = useState(15);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const threshold = (workflow?.execution_config?.event_branches || [])
    .find((branch) => branch.event === 'LOW_BATTERY')?.threshold_percent;

  useEffect(() => {
    let current = true;
    const load = () => fetchBatterySimulation().then((data) => { if (current) { setState(data); setError(''); } })
      .catch((err) => { if (current) setError(err.message); });
    load();
    const timer = setInterval(load, 10000);
    return () => { current = false; clearInterval(timer); };
  }, []);

  const apply = async (value) => {
    setBusy(true); setError('');
    try { setState(await setBatterySimulation(value)); }
    catch (err) { setError(err.message); }
    finally { setBusy(false); }
  };

  const simulated = state?.simulated_percent;
  const active = simulated != null;
  const real = state?.real_percent == null ? 'không đọc được' : `${Math.round(state.real_percent)}%`;
  return <section aria-label="Giả lập pin" className="space-y-2 rounded-lg border border-amber-800 bg-amber-950/20 p-3">
    <h4 className="flex items-center gap-1.5 font-bold text-amber-200"><BatteryLow className="w-4 h-4" />Giả lập pin</h4>
    <p className="text-[11px] text-slate-300">Pin trên Pi: <b>{state ? real : '…'}</b>. Workflow đang dùng: <b className={active ? 'text-amber-300' : ''}>{active ? `${Math.round(simulated)}% (giả lập)` : 'pin trên Pi'}</b></p>
    <label className="flex items-center gap-2">
      <input type="range" min="0" max="100" step="1" value={percent} aria-label="Phần trăm pin giả lập"
        onChange={(e) => setPercent(Number(e.target.value))} className="min-w-0 flex-1 accent-amber-500" />
      <b className="w-10 text-right font-mono">{percent}%</b>
    </label>
    {threshold != null
      ? <p className="text-[11px] text-slate-400">Nhánh pin yếu của workflow này chạy khi dưới {threshold}%. Mức đang chọn {percent < threshold ? <b className="text-amber-300">sẽ kích hoạt</b> : 'không kích hoạt'}.</p>
      : <p className="text-[11px] text-slate-400">{workflow ? 'Workflow này chưa có nhánh pin yếu, nên giả lập không có tác dụng.' : 'Chỉ tác dụng với workflow có nhánh pin yếu.'}</p>}
    <div className="flex gap-2">
      <button type="button" disabled={busy} onClick={() => apply(percent)}
        className="flex-1 rounded-lg bg-amber-700 px-3 py-2 font-bold text-white disabled:opacity-40">{active ? 'Đổi mức giả lập' : 'Bật giả lập'}</button>
      <button type="button" disabled={busy || !active} onClick={() => apply(null)}
        className="rounded-lg border border-slate-600 px-3 py-2 disabled:opacity-40">Tắt</button>
    </div>
    <p className="text-[11px] text-amber-300">Xe đang chạy sẽ thật sự bỏ tuyến và đi về trạm sạc khi mức giả lập dưới ngưỡng. Tự tắt sau 15 phút.</p>
    {error && <p role="alert" className="text-[11px] text-rose-300">{error}</p>}
  </section>;
}
