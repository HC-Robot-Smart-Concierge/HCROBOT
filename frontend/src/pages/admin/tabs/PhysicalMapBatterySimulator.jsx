import React, { useEffect, useState } from 'react';
import { BatteryLow } from 'lucide-react';
import { fetchBatterySimulation, setBatterySimulation } from '../../../services/workflowApi';
import { useLanguage } from '../../../context/LanguageContext';

/** Pretend the battery is at some percent, to try the low-battery branch of a running workflow. */
export function PhysicalMapBatterySimulator({ workflow = null }) {
  const { language } = useLanguage();
  const vi = language === 'VI';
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
  const real = state?.real_percent == null ? (vi ? 'không đọc được' : 'unavailable') : `${Math.round(state.real_percent)}%`;
  return <section aria-label={vi ? 'Giả lập pin' : 'Battery simulation'} className="space-y-2 rounded-xl border border-[#BFBFBD] bg-[#E9E5DC] p-3">
    <h4 className="flex items-center gap-1.5 font-bold text-[#262626]"><BatteryLow className="w-4 h-4" />{vi ? 'Giả lập pin' : 'Battery simulation'}</h4>
    <p className="text-[11px] text-[#6B6862]">
      {vi ? 'Pin trên Pi:' : 'Pi battery:'} <b className="text-[#262626]">{state ? real : '…'}</b>. {vi ? 'Workflow đang dùng:' : 'Workflow uses:'}{' '}
      <b className="text-[#262626]">{active ? `${Math.round(simulated)}% (${vi ? 'giả lập' : 'simulated'})` : (vi ? 'pin trên Pi' : 'Pi battery')}</b>
    </p>
    <label className="flex items-center gap-2">
      <input type="range" min="0" max="100" step="1" value={percent} aria-label={vi ? 'Phần trăm pin giả lập' : 'Simulated battery percentage'}
        onChange={(e) => setPercent(Number(e.target.value))} className="min-w-0 flex-1 accent-[#262626]" />
      <b className="w-10 text-right font-mono text-[#262626]">{percent}%</b>
    </label>
    {threshold != null
      ? <p className="text-[11px] text-[#6B6862]">{vi
        ? <>Nhánh pin yếu chạy khi dưới {threshold}%. Mức đang chọn {percent < threshold ? <b className="text-[#262626]">sẽ kích hoạt</b> : 'không kích hoạt'}.</>
        : <>Low-battery branch triggers below {threshold}%. Selected level {percent < threshold ? <b className="text-[#262626]">will trigger</b> : 'will not trigger'}.</>}</p>
      : <p className="text-[11px] text-[#6B6862]">{workflow
        ? (vi ? 'Workflow chưa có nhánh pin yếu.' : 'This workflow has no low-battery branch.')
        : (vi ? 'Chỉ tác dụng với workflow có nhánh pin yếu.' : 'Applies only to workflows with a low-battery branch.')}</p>}
    <div className="flex gap-2">
      <button type="button" disabled={busy} onClick={() => apply(percent)}
        className="flex-1 rounded-lg bg-[#262626] hover:bg-[#333333] px-3 py-2 font-bold text-[#F2EFE9] disabled:opacity-40 cursor-pointer">{active ? (vi ? 'Đổi mức giả lập' : 'Update simulation') : (vi ? 'Bật giả lập' : 'Enable simulation')}</button>
      <button type="button" disabled={busy || !active} onClick={() => apply(null)}
        className="rounded-lg border border-[#BFBFBD] bg-white text-[#262626] hover:bg-[#F2EFE9] px-3 py-2 disabled:opacity-40 cursor-pointer">{vi ? 'Tắt' : 'Off'}</button>
    </div>
    <p className="text-[11px] text-[#6B6862]">{vi ? 'Tự tắt sau 15 phút; xe đang chạy sẽ về sạc nếu dưới ngưỡng.' : 'Auto-disables after 15 minutes; a running robot will return to charge if below threshold.'}</p>
    {error && <p role="alert" className="text-[11px] text-rose-600">{error}</p>}
  </section>;
}
