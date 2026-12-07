import React from 'react';
import { Settings2 } from 'lucide-react';
import { disableParallel, enableParallel, eventBranch, setBatteryBranch, setBatteryThreshold, setGuestBranch } from '../../../../utils/workflowGraph';
import { endlessRouteError, parallelError, parallelOf, runsForever } from '../../../../utils/workflowLanes';
import { executionConfig } from '../../../../utils/workflowExecution';
import { useLanguage } from '../../../../context/LanguageContext';
import { useAppDialog } from '../../../../context/AppDialogContext';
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
  const { language } = useLanguage();
  const vi = language === 'VI';
  const askDialog = useAppDialog();
  const steps = workflow.steps || [];
  const parallel = parallelOf(workflow);
  const config = executionConfig(workflow.execution_config);
  const routeSteps = steps.filter((step) => step.type === 'FOLLOW_ROUTE');
  if (config.execution_mode !== 'ROBOT') return null;

  const toggleAds = async (on) => {
    if (!on && !(await askDialog(vi
      ? 'Tắt quảng cáo sẽ xóa các bước của Làn Màn hình và Nhánh gặp khách. Tiếp tục?'
      : 'Turning off ads will remove steps in the Screen lane and Guest branch. Continue?', { tone: 'warning' }))) return;
    onWorkflowChange(on ? enableParallel(workflow, createStep, { guest: false }) : disableParallel(workflow));
    onSelect(null);
  };
  const toggleGuest = async (on) => {
    if (!on && !(await askDialog(vi
      ? 'Tắt nói chuyện sẽ xóa các bước của Nhánh gặp khách. Tiếp tục?'
      : 'Turning off guest conversation will remove steps in the Guest branch. Continue?', { tone: 'warning' }))) return;
    onWorkflowChange(setGuestBranch(workflow, on, createStep));
    onSelect(null);
  };
  const battery = eventBranch(workflow, 'LOW_BATTERY');
  const toggleBattery = async (on) => {
    if (!on && !(await askDialog(vi
      ? 'Tắt sẽ xóa các bước của Nhánh pin yếu. Tiếp tục?'
      : 'Turning this off will remove steps in the Low-battery branch. Continue?', { tone: 'warning' }))) return;
    onWorkflowChange(setBatteryBranch(workflow, on, createChargerStep()));
    onSelect(null);
  };
  const problem = parallel ? parallelError(workflow) : endlessRouteError(workflow);

  return <section aria-label={vi ? 'Thiết lập nhanh' : 'Quick setup'} className="rounded-xl border border-blue-300 bg-blue-50 p-4 space-y-3 text-xs">
    <h4 className="flex items-center gap-1.5 text-sm font-bold text-blue-900"><Settings2 className="w-4 h-4" />{vi ? 'Thiết lập nhanh' : 'Quick setup'}</h4>
    <Switch label={vi ? 'Phát quảng cáo khi xe chạy' : 'Play ads while moving'} checked={Boolean(parallel)} disabled={!routeSteps.length} onChange={toggleAds}
      hint={routeSteps.length
        ? (vi ? 'Màn hình robot phát quảng cáo đang bật, lặp đến khi xe xong.' : 'Robot screen plays enabled ads in a loop until the route finishes.')
        : (vi ? 'Thêm bước Đi theo tuyến trước.' : 'Add a Follow Route step first.')} />
    <Switch label={vi ? 'Gặp khách thì dừng nói chuyện' : 'Stop to talk when a guest is detected'} checked={Boolean(parallel?.guest_step_id)} disabled={!parallel} onChange={toggleGuest}
      hint={vi ? 'Dùng camera nhận diện khuôn mặt. Tắt: người trên tuyến là vật cản.' : 'Uses camera face detection. Off: people on the route are treated as obstacles.'} />
    <Switch label={vi ? 'Pin yếu thì về trạm sạc' : 'Return to charger on low battery'} checked={Boolean(battery)} disabled={!routeSteps.length} onChange={toggleBattery}
      hint={vi ? 'Pin (ước tính trên Pi) dưới ngưỡng: bỏ dở tuyến và chạy nhánh pin yếu.' : 'When Pi estimated battery drops below threshold, abort route and run low-battery branch.'} />
    {battery && <label className="flex items-center justify-between gap-3"><span className="font-semibold">{vi ? 'Ngưỡng pin (5–90%)' : 'Battery threshold (5-90%)'}</span>
      <input type="number" min="5" max="90" step="1" key={battery.threshold_percent} defaultValue={battery.threshold_percent} aria-label={vi ? 'Ngưỡng pin yếu' : 'Low battery threshold'}
        onBlur={(e) => onWorkflowChange(setBatteryThreshold(workflow, e.target.value))} className="w-20 rounded-lg border border-blue-300 bg-white px-2 py-1.5" /></label>}
    <p className="border-t border-blue-200 pt-3 text-blue-900">{vi
      ? <>Mọi nhánh bắt đầu từ <b>Trigger</b>: kéo dây từ Trigger tới bước quảng cáo để tạo nhánh song song. Nối quảng cáo tới bước chào hoặc nói chuyện thành dây <b>Có khách</b>; nối bước cuối về quảng cáo để lặp lại. Chọn dây tới <b>Kết thúc</b> rồi bấm Delete thì chạy hoài.</>
      : <>Every branch starts from <b>Trigger</b>: drag a wire from Trigger to an ad step for a parallel lane. Connect ads to a greet or communicate step for the <b>Guest detected</b> branch; connect the last step back to ads to loop. Delete the wire to <b>End</b> to run continuously.</>}</p>
    {runsForever(workflow) && <p role="status" className="font-bold text-amber-800">{vi ? 'Chưa nối tới Kết thúc: chạy hoài đến khi bấm Dừng.' : 'Not connected to End: runs continuously until stopped.'}</p>}
    {problem && <p role="alert" className="font-semibold text-rose-800">{problem}</p>}
  </section>;
}
