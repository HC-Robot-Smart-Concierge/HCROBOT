import React, { useEffect, useState } from 'react';
import { BatteryLow } from 'lucide-react';
import { fetchBatterySimulation, setBatterySimulation } from '../../../services/workflowApi';
import { useLanguage } from '../../../context/LanguageContext';
import { DEFAULT_BATTERY_THRESHOLD, eventBranch } from '../../../utils/workflowGraph';

/** Pretend the battery is at some percent, to try the low-battery branch of a running workflow. */
export function PhysicalMapBatterySimulator({ workflow = null }) {
  const { language } = useLanguage();
  const vi = language === 'VI';
  const [state, setState] = useState(null);
  const [percent, setPercent] = useState(15);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const batteryBranch = eventBranch(workflow, 'LOW_BATTERY');
  const hasBatteryBranch = Boolean(batteryBranch);
  const threshold = hasBatteryBranch
    ? (batteryBranch.threshold_percent ?? DEFAULT_BATTERY_THRESHOLD)
    : null;
  const simulated = state?.simulated_percent;
  const active = simulated != null;
  const visible = hasBatteryBranch || active;

  useEffect(() => {
    let current = true;
    const load = () => fetchBatterySimulation().then((data) => { if (current) { setState(data); setError(''); } })
      .catch((err) => { if (current) setError(err.message); });
    load();
    if (!visible) return () => { current = false; };
    const timer = setInterval(load, 10000);
    return () => { current = false; clearInterval(timer); };
  }, [visible]);

  if (!visible) return null;

  const apply = async (value) => {
    setBusy(true); setError('');
    try { setState(await setBatterySimulation(value)); }
    catch (err) { setError(err.message); }
    finally { setBusy(false); }
  };

  const real = state?.real_percent == null ? (vi ? 'không đọc được' : 'unavailable') : `${Math.round(state.real_percent)}%`;
  return <details open={active} className="space-y-2 rounded-xl border border-[#ddd4c3] bg-[#faf7ef] p-3">
    <summary className="cursor-pointer font-semibold text-stone-700">
      <BatteryLow className="mx-1 inline h-4 w-4" />{vi ? 'Giả lập pin' : 'Battery simulation'}
      {active && <strong className="ml-2 text-amber-800">{Math.round(simulated)}%</strong>}
    </summary>
    <p className="text-[11px] text-[#4E4A42]">
      {vi ? 'Pin trên Pi:' : 'Pi battery:'} <b className="text-[#252823]">{state ? real : '…'}</b>. {vi ? 'Workflow đang dùng:' : 'Workflow uses:'}{' '}
      <b className="text-[#252823]">{active ? `${Math.round(simulated)}% (${vi ? 'giả lập' : 'simulated'})` : (vi ? 'pin trên Pi' : 'Pi battery')}</b>
    </p>
    <label className="flex items-center gap-2">
      <input type="range" min="0" max="100" step="1" value={percent} aria-label={vi ? 'Phần trăm pin giả lập' : 'Simulated battery percentage'}
        onChange={(e) => setPercent(Number(e.target.value))} className="min-w-0 flex-1 accent-[#252823]" />
      <b className="w-10 text-right font-mono text-[#252823]">{percent}%</b>
    </label>
    {threshold != null
      ? <p className="text-[11px] text-[#4E4A42]">{vi
        ? <>Nhánh pin yếu chạy khi dưới {threshold}%. Mức đang chọn {percent < threshold ? <b className="text-[#252823]">sẽ kích hoạt</b> : 'không kích hoạt'}.</>
        : <>Low-battery branch triggers below {threshold}%. Selected level {percent < threshold ? <b className="text-[#252823]">will trigger</b> : 'will not trigger'}.</>}</p>
      : <p className="text-[11px] text-[#4E4A42]">{workflow
        ? (vi ? 'Workflow chưa có nhánh pin yếu.' : 'This workflow has no low-battery branch.')
        : (vi ? 'Chỉ tác dụng với workflow có nhánh pin yếu.' : 'Applies only to workflows with a low-battery branch.')}</p>}
    <div className="flex gap-2">
      <button type="button" disabled={busy} onClick={() => apply(percent)}
        className="flex-1 rounded-lg bg-[#9E8055] hover:bg-[#86693F] px-3 py-2 font-bold text-[#FAF6EB] disabled:opacity-40 cursor-pointer">{active ? (vi ? 'Đổi mức giả lập' : 'Update simulation') : (vi ? 'Bật giả lập' : 'Enable simulation')}</button>
      <button type="button" disabled={busy || !active} onClick={() => apply(null)}
        className="rounded-lg border border-[#D3BF9C] bg-white text-[#252823] hover:bg-[#FAF6EB] px-3 py-2 disabled:opacity-40 cursor-pointer">{vi ? 'Tắt' : 'Off'}</button>
    </div>
    <p className="text-[11px] text-[#4E4A42]">{vi ? 'Tự tắt sau 15 phút; xe đang chạy sẽ về sạc nếu dưới ngưỡng.' : 'Auto-disables after 15 minutes; a running robot will return to charge if below threshold.'}</p>
    {error && <p role="alert" className="text-[11px] text-rose-600">{error}</p>}
  </details>;
}
