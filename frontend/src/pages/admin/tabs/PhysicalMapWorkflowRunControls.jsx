import React from 'react';
import { Play, Power } from 'lucide-react';
import { useLanguage } from '../../../context/LanguageContext';

export function PhysicalMapWorkflowRunControls({ workflow, issue, needsSave, busy, feedback, awaitingRoutes, screenOnly = false, onActivate, onStart }) {
  const { language } = useLanguage();
  const vi = language === 'VI';
  const enabled = screenOnly
    ? Boolean(workflow.is_active)
    : Boolean(workflow.is_active && workflow.execution_config?.execution_mode === 'ROBOT');
  return <section className="space-y-2.5 rounded-xl border border-[#c6dbd3] bg-[#f0f8f4] p-3">
    <h4 className="flex items-center gap-1.5 font-bold text-[#14574f]"><Power size={15} />{vi ? 'Chạy workflow' : 'Run workflow'}</h4>
    <p className="text-xs text-stone-700">{enabled
      ? (screenOnly
        ? (vi ? 'Đang bật cho màn hình robot.' : 'Enabled for robot screen.')
        : awaitingRoutes
          ? (vi ? 'Đang bật · Chờ gán tuyến.' : 'Enabled · Waiting for routes.')
          : (vi ? 'Đang bật trên xe thật.' : 'Enabled on physical robot.'))
      : (screenOnly
        ? (vi ? 'Workflow chưa bật cho màn hình robot.' : 'Workflow is not enabled for robot screen.')
        : (vi ? 'Workflow chưa bật trên xe thật.' : 'Workflow is not enabled on physical robot.'))}</p>
    {feedback && <p role="status" className="rounded-lg border border-[#ccdbd6] bg-white p-2 text-xs leading-relaxed text-stone-800">{feedback}</p>}
    {needsSave && !issue && <p className="text-xs leading-relaxed text-amber-900">{vi ? 'Lưu tuyến & gán vào bước trước khi chạy.' : 'Save and assign the route before starting.'}</p>}
    {issue && <p className="text-xs leading-relaxed text-amber-900">{issue}</p>}
    {!enabled && <>
      {workflow.trigger_type === 'SCHEDULE' && <p className="text-xs leading-relaxed text-amber-900">{screenOnly
        ? (vi ? 'Lịch chạy có hiệu lực khi workflow đã bật và màn hình robot đang mở.' : 'Schedule takes effect once enabled and the robot screen is open.')
        : (vi ? 'Lịch chạy có hiệu lực khi workflow đã bật và gán đủ tuyến.' : 'Schedule takes effect once enabled and all routes are assigned.')}</p>}
      <button type="button" disabled={busy || (!awaitingRoutes && (needsSave || Boolean(issue)))} onClick={onActivate} className="w-full rounded-lg border border-[#6ca69a] bg-white px-3 py-2.5 font-bold text-[#155f55] hover:bg-[#e5f0ed] disabled:opacity-50">{screenOnly
        ? (vi ? 'Bật workflow trên màn hình' : 'Enable workflow on screen')
        : (vi ? 'Bật workflow trên xe thật' : 'Enable workflow on physical robot')}</button>
    </>}
    <button type="button" disabled={busy || needsSave || Boolean(issue) || awaitingRoutes || !enabled} onClick={onStart}
      className="pm-cta flex w-full items-center justify-center gap-2 rounded-lg px-3 py-2.5 font-bold">
      <Play size={15} fill="currentColor" />{vi ? 'Bắt đầu workflow' : 'Start workflow'}</button>
    <p className="text-[11px] leading-relaxed text-stone-600">{screenOnly
      ? (vi ? 'Chạy trực tiếp trên màn hình robot (không yêu cầu xe di chuyển).' : 'Runs directly on the robot screen (no vehicle movement required).')
      : (vi ? 'Chạy toàn bộ workflow theo thứ tự các bước. Robot chỉ chạy khi chế độ tự đi đã bật đúng khu vực, robot đã định vị và cảm biến bánh xe ổn định.' : 'Runs the workflow steps in order. The physical robot runs only when Navigation, localization, and encoders are ready.')}</p>
  </section>;
}
