import React from 'react';
import { useLanguage } from '../../../context/LanguageContext';

export function PhysicalMapWorkflowRunControls({ workflow, issue, needsSave, busy, feedback, awaitingRoutes, screenOnly = false, onActivate, onStart }) {
  const { language } = useLanguage();
  const vi = language === 'VI';
  const enabled = screenOnly
    ? Boolean(workflow.is_active)
    : Boolean(workflow.is_active && workflow.execution_config?.execution_mode === 'ROBOT');
  return <section className="space-y-2 rounded-lg border border-emerald-800 bg-emerald-950/20 p-3">
    <h4 className="font-bold text-emerald-200">{vi ? 'Chạy workflow' : 'Run workflow'} · {workflow.name}</h4>
    <p className="text-[11px] text-slate-300">{enabled
      ? (screenOnly
        ? (vi ? 'Đang bật cho màn hình robot.' : 'Enabled for robot screen.')
        : awaitingRoutes
          ? (vi ? 'Đang bật · Chờ gán tuyến.' : 'Enabled · Waiting for routes.')
          : (vi ? 'Đang bật trên xe thật.' : 'Enabled on physical robot.'))
      : (screenOnly
        ? (vi ? 'Workflow chưa bật cho màn hình robot.' : 'Workflow is not enabled for robot screen.')
        : (vi ? 'Workflow chưa bật trên xe thật.' : 'Workflow is not enabled on physical robot.'))}</p>
    {feedback && <p role="status" className="rounded border border-cyan-800 bg-slate-900 p-2 text-[11px] text-cyan-200">{feedback}</p>}
    {needsSave && <p className="text-[11px] text-amber-300">{vi ? 'Lưu tuyến & gán vào bước trước khi chạy.' : 'Save and assign the route before starting.'}</p>}
    {issue && <p className="text-[11px] text-amber-300">{issue}</p>}
    {!enabled && <>
      {workflow.trigger_type === 'SCHEDULE' && <p className="text-[11px] text-amber-300">{screenOnly
        ? (vi ? 'Lịch chạy có hiệu lực khi workflow đã bật và màn hình robot đang mở.' : 'Schedule takes effect once enabled and the robot screen is open.')
        : (vi ? 'Lịch chạy có hiệu lực khi workflow đã bật và gán đủ tuyến.' : 'Schedule takes effect once enabled and all routes are assigned.')}</p>}
      <button type="button" disabled={busy || (!awaitingRoutes && (needsSave || Boolean(issue)))} onClick={onActivate} className="w-full rounded-lg border border-emerald-600 px-3 py-2 font-bold text-emerald-200 disabled:opacity-40">{screenOnly
        ? (vi ? 'Bật workflow trên màn hình' : 'Enable workflow on screen')
        : (vi ? 'Bật workflow trên xe thật' : 'Enable workflow on physical robot')}</button>
    </>}
    <button type="button" disabled={busy || needsSave || Boolean(issue) || !enabled} onClick={onStart} className="w-full rounded-lg bg-emerald-700 px-3 py-2.5 font-bold text-white disabled:opacity-40">{vi ? 'Bắt đầu workflow' : 'Start workflow'}</button>
    <p className="text-[11px] text-slate-400">{screenOnly
      ? (vi ? 'Chạy trực tiếp trên màn hình robot (không yêu cầu xe di chuyển).' : 'Runs directly on the robot screen (no vehicle movement required).')
      : (vi ? 'Chạy toàn bộ workflow theo thứ tự các bước. Robot chỉ chạy khi chế độ tự đi đã bật đúng khu vực, robot đã định vị và cảm biến bánh xe ổn định.' : 'Runs the workflow steps in order. The physical robot runs only when Navigation, localization, and encoders are ready.')}</p>
  </section>;
}
