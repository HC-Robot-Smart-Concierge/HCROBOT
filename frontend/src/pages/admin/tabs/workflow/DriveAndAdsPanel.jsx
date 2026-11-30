import React from 'react';
import { Settings2 } from 'lucide-react';
import { disableParallel, enableParallel, eventBranch, setBatteryBranch, setBatteryThreshold, setGuestBranch } from '../../../../utils/workflowGraph';
import { endlessRouteError, parallelError, parallelOf, runsForever } from '../../../../utils/workflowLanes';
import { executionConfig } from '../../../../utils/workflowExecution';
import { createChargerStep, createStep } from './canvas/NodePalette';

function Switch({ label, hint, checked, disabled, onChange }) {
  return <label className={`flex items-start justify-between gap-3 ${disabled ? 'opacity-50' : 'cursor-pointer'}`}>
    <span><b className="block text-stone-900">{label}</b><span className="text-stone-600">{hint}</span></span>
    <input type="checkbox" role="switch" aria-label={label} checked={checked} disabled={disabled}
      onChange={(e) => onChange(e.target.checked)} className="mt-0.5 h-5 w-5 shrink-0 accent-blue-700" />
  </label>;
}

/** Every way a workflow can run, set from one always-visible place. */
export function DriveAndAdsPanel({ workflow, onWorkflowChange, onSelect = () => {} }) {
  const steps = workflow.steps || [];
  const parallel = parallelOf(workflow);
  const config = executionConfig(workflow.execution_config);
  const routeSteps = steps.filter((step) => step.type === 'FOLLOW_ROUTE');
  const mode = <label className="block space-y-1"><b className="block text-stone-900">Chạy trên</b>
    <select aria-label="Workflow chạy trên" value={config.execution_mode} className="w-full rounded-lg border border-blue-300 bg-white px-2 py-1.5"
      onChange={(e) => onWorkflowChange({ ...workflow, execution_config: { ...config, execution_mode: e.target.value } })}>
      <option value="ROBOT">Xe thật (kèm màn hình)</option>
      <option value="SCREEN">Chỉ màn hình robot</option>
    </select></label>;
  if (config.execution_mode !== 'ROBOT') {
    return <section aria-label="Thiết lập nhanh" className="rounded-xl border border-blue-300 bg-blue-50 p-4 space-y-3 text-xs">
      <h4 className="flex items-center gap-1.5 text-sm font-bold text-blue-900"><Settings2 className="w-4 h-4" />Thiết lập nhanh</h4>
      {mode}
      <p className="text-blue-900">Chạy song song, chạy hoài và nhánh pin yếu dùng cho Xe thật.</p>
    </section>;
  }

  const setForever = (stepId, value) => onWorkflowChange({ ...workflow, steps: steps.map((step) => (
    step.step_id === stepId ? { ...step, params: { ...step.params, repeat_forever: value, open_end: undefined } } : step)) });
  const setCount = (stepId, value) => onWorkflowChange({ ...workflow, steps: steps.map((step) => (
    step.step_id === stepId ? { ...step, params: { ...step.params, repeat_count: value === '' ? '' : Number(value) } } : step)) });
  const toggleAds = (on) => {
    if (!on && !window.confirm('Tắt quảng cáo sẽ xóa các bước của Làn Màn hình và Nhánh gặp khách. Tiếp tục?')) return;
    onWorkflowChange(on ? enableParallel(workflow, createStep, { guest: false }) : disableParallel(workflow));
    onSelect(null);
  };
  const toggleGuest = (on) => {
    if (!on && !window.confirm('Tắt nói chuyện sẽ xóa các bước của Nhánh gặp khách. Tiếp tục?')) return;
    onWorkflowChange(setGuestBranch(workflow, on, createStep));
    onSelect(null);
  };
  const battery = eventBranch(workflow, 'LOW_BATTERY');
  const toggleBattery = (on) => {
    if (!on && !window.confirm('Tắt sẽ xóa các bước của Nhánh pin yếu. Tiếp tục?')) return;
    onWorkflowChange(setBatteryBranch(workflow, on, createChargerStep()));
    onSelect(null);
  };
  const problem = parallel ? parallelError(workflow) : endlessRouteError(workflow);

  return <section aria-label="Thiết lập nhanh" className="rounded-xl border border-blue-300 bg-blue-50 p-4 space-y-3 text-xs">
    <h4 className="flex items-center gap-1.5 text-sm font-bold text-blue-900"><Settings2 className="w-4 h-4" />Thiết lập nhanh</h4>
    {mode}
    <Switch label="Phát quảng cáo khi xe chạy" checked={Boolean(parallel)} disabled={!routeSteps.length} onChange={toggleAds}
      hint={routeSteps.length ? 'Màn hình robot phát quảng cáo đang bật, lặp đến khi xe xong.' : 'Thêm bước Đi theo tuyến trước.'} />
    <Switch label="Gặp khách thì dừng nói chuyện" checked={Boolean(parallel?.guest_step_id)} disabled={!parallel} onChange={toggleGuest}
      hint="Dùng camera nhận diện khuôn mặt. Tắt: người trên tuyến là vật cản." />
    <Switch label="Pin yếu thì về trạm sạc" checked={Boolean(battery)} disabled={!routeSteps.length} onChange={toggleBattery}
      hint="Pin (ước tính trên Pi) dưới ngưỡng: bỏ dở tuyến và chạy nhánh pin yếu." />
    {battery && <label className="flex items-center justify-between gap-3"><span className="font-semibold">Ngưỡng pin (5–90%)</span>
      <input type="number" min="5" max="90" step="1" key={battery.threshold_percent} defaultValue={battery.threshold_percent} aria-label="Ngưỡng pin yếu"
        onBlur={(e) => onWorkflowChange(setBatteryThreshold(workflow, e.target.value))} className="w-20 rounded-lg border border-blue-300 bg-white px-2 py-1.5" /></label>}
    {routeSteps.map((step) => <div key={step.step_id} className="space-y-2 border-t border-blue-200 pt-3">
      <Switch label={`Lặp vô hạn · ${step.title || 'Đi theo tuyến'}`} checked={step.params?.repeat_forever === true}
        onChange={(on) => setForever(step.step_id, on)} hint="Bật: chạy đến khi bấm Dừng. Tắt: chạy theo số vòng." />
      {step.params?.repeat_forever !== true && <label className="flex items-center justify-between gap-3">
        <span className="font-semibold">Số vòng (1–100)</span>
        <input type="number" min="1" max="100" step="1" aria-label={`Số vòng của ${step.title || 'tuyến'}`} value={step.params?.repeat_count ?? 1}
          onChange={(e) => setCount(step.step_id, e.target.value)} className="w-20 rounded-lg border border-blue-300 bg-white px-2 py-1.5" />
      </label>}
    </div>)}
    <p className="border-t border-blue-200 pt-3 text-blue-900">Mọi nhánh bắt đầu từ <b>Trigger</b>: kéo dây từ Trigger tới bước quảng cáo để tạo nhánh song song. Nối quảng cáo tới bước chào hoặc nói chuyện thành dây <b>Có khách</b>; nối bước cuối về quảng cáo để lặp lại. Chọn dây tới <b>Kết thúc</b> rồi bấm Delete thì chạy hoài.</p>
    {runsForever(workflow) && <p role="status" className="font-bold text-amber-800">Chưa nối tới Kết thúc: chạy hoài đến khi bấm Dừng.</p>}
    {problem && <p role="alert" className="font-semibold text-rose-800">{problem}</p>}
  </section>;
}
