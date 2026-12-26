import React, { useEffect, useState } from 'react';
import { CalendarClock, CalendarOff, Play, Power, Save } from 'lucide-react';
import { useLanguage } from '../../../context/LanguageContext';
import { WorkflowScheduleSettings } from './workflow/WorkflowExecutionSettings';
import { executionConfig, scheduleListError } from '../../../utils/workflowExecution';

export function PhysicalMapWorkflowRunControls({
  workflow,
  robotId = '',
  issue,
  needsSave,
  busy,
  feedback,
  awaitingRoutes,
  screenOnly = false,
  scheduleCoverage = null,
  initialTab = 'now',
  onActivate,
  onStart,
  onSaveSchedule,
  onClearSchedule,
}) {
  const { language } = useLanguage();
  const vi = language === 'VI';
  const [tab, setTab] = useState(() => (initialTab === 'schedule' ? 'schedule' : 'now'));
  const [localError, setLocalError] = useState('');
  const config = executionConfig(workflow.execution_config);
  const serverScheduleKey = JSON.stringify(config.schedules);
  const [draftSchedules, setDraftSchedules] = useState(config.schedules);

  useEffect(() => {
    setDraftSchedules(executionConfig(workflow.execution_config).schedules);
    setLocalError('');
  }, [workflow.id, serverScheduleKey]);

  const enabled = screenOnly
    ? Boolean(workflow.is_active)
    : Boolean(workflow.is_active && workflow.execution_config?.execution_mode === 'ROBOT');
  const targetRobotId = robotId || config.robot_id || 'RC-001';
  const isScheduled = workflow.trigger_type === 'SCHEDULE';
  const enabledSavedCount = config.schedules.filter((item) => item.enabled).length;
  const hasSavedSchedule = isScheduled && enabledSavedCount > 0;
  const hasEnabledDraft = draftSchedules.some((item) => item.enabled);
  const scheduleDirty = JSON.stringify(draftSchedules) !== serverScheduleKey;
  const robotChanged = Boolean(!screenOnly && (config.robot_id || 'RC-001') !== targetRobotId);
  const needsScheduleSave = hasEnabledDraft && (scheduleDirty || !isScheduled || !enabled || robotChanged);
  const showClearSchedule = isScheduled || draftSchedules.length > 0 || config.schedules.length > 0;

  const draftWorkflow = {
    ...workflow,
    trigger_type: 'SCHEDULE',
    execution_config: {
      ...config,
      execution_mode: screenOnly ? (config.execution_mode || 'SCREEN') : 'ROBOT',
      robot_id: targetRobotId,
      schedules: draftSchedules,
    },
  };

  const selectTab = (next) => {
    setTab(next);
    setLocalError('');
  };

  const handleSaveSchedule = async () => {
    const err = scheduleListError(draftSchedules, { requireEnabled: true });
    if (err) {
      setLocalError(err);
      return;
    }
    setLocalError('');
    await onSaveSchedule?.(draftSchedules);
  };

  const handleClearSchedule = async () => {
    setLocalError('');
    if (!isScheduled && config.schedules.length === 0) {
      setDraftSchedules([]);
      return;
    }
    await onClearSchedule?.();
  };

  return <section className="space-y-2.5 rounded-xl border border-[#c6dbd3] bg-[#f0f8f4] p-3">
    <h4 className="flex items-center gap-1.5 font-bold text-[#14574f]"><Power size={15} />{vi ? 'Chạy workflow' : 'Run workflow'}</h4>
    <div role="tablist" aria-label={vi ? 'Chế độ chạy workflow' : 'Workflow run mode'}
      className="grid grid-cols-2 gap-1 rounded-lg border border-[#c6dbd3] bg-white p-1">
      <button type="button" role="tab" aria-selected={tab === 'now'} onClick={() => selectTab('now')}
        className={`flex items-center justify-center gap-1.5 rounded-md px-2 py-1.5 text-xs font-bold transition-colors ${tab === 'now'
          ? 'bg-[#155f55] text-white' : 'text-stone-700 hover:bg-[#edf5f2]'}`}>
        <Play size={13} />
        <span>{vi ? 'Chạy ngay lập tức' : 'Run now'}</span>
      </button>
      <button type="button" role="tab" aria-selected={tab === 'schedule'} onClick={() => selectTab('schedule')}
        className={`flex items-center justify-center gap-1.5 rounded-md px-2 py-1.5 text-xs font-bold transition-colors ${tab === 'schedule'
          ? 'bg-[#155f55] text-white' : 'text-stone-700 hover:bg-[#edf5f2]'}`}>
        <CalendarClock size={13} />
        <span>{vi ? 'Lên lịch chạy' : 'Schedule'}</span>
        {hasSavedSchedule && <span className={`rounded-full px-1.5 py-0.5 text-[10px] leading-none ${tab === 'schedule'
          ? 'bg-white/20 text-white' : 'bg-[#dff0ea] text-[#155f55]'}`}>{enabledSavedCount}</span>}
      </button>
    </div>
    {feedback && <p role="status" className="rounded-lg border border-[#ccdbd6] bg-white p-2 text-xs leading-relaxed text-stone-800">{feedback}</p>}
    {tab === 'now' ? <div role="tabpanel" className="space-y-2.5">
      <p className="text-xs text-stone-700">{enabled
        ? (screenOnly
          ? (vi ? 'Đang bật cho màn hình robot.' : 'Enabled for robot screen.')
          : awaitingRoutes
            ? (vi ? 'Đang bật · Chờ gán tuyến.' : 'Enabled · Waiting for routes.')
            : (vi ? 'Đang bật trên xe thật.' : 'Enabled on physical robot.'))
        : (screenOnly
          ? (vi ? 'Workflow chưa bật cho màn hình robot.' : 'Workflow is not enabled for robot screen.')
          : (vi ? 'Workflow chưa bật trên xe thật.' : 'Workflow is not enabled on physical robot.'))}</p>
      {needsSave && !issue && <p className="text-xs leading-relaxed text-amber-900">{vi ? 'Lưu tuyến & gán vào bước trước khi chạy.' : 'Save and assign the route before starting.'}</p>}
      {issue && <p className="text-xs leading-relaxed text-amber-900">{issue}</p>}
      {!enabled && <>
        {isScheduled && <p className="text-xs leading-relaxed text-amber-900">{screenOnly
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
    </div> : <div role="tabpanel" className="space-y-3">
      <p className="text-xs leading-relaxed text-stone-700">{isScheduled
        ? (vi
          ? `Đang đặt lịch chạy tự động (${enabledSavedCount} lịch bật).${!enabled ? ' Bấm Lưu lịch chạy để kích hoạt.' : awaitingRoutes ? ' Gán đủ tuyến để lịch tự chạy.' : ''}`
          : `Auto-schedule is on (${enabledSavedCount} enabled).${!enabled ? ' Save schedule to activate.' : awaitingRoutes ? ' Assign remaining routes for scheduled runs.' : ''}`)
        : config.schedules.length > 0
          ? (vi
            ? `Đang chạy thủ công (đang giữ ${config.schedules.length} khung giờ đã lưu). Bấm Lưu lịch chạy để bật lại hoặc Không đặt lịch nữa để xóa.`
            : `Currently manual (${config.schedules.length} saved schedule slots). Save schedule to enable or stop scheduling to clear.`)
          : (vi
            ? 'Chưa đặt lịch chạy tự động. Thêm giờ rồi bấm Lưu lịch chạy.'
            : 'No automatic schedule yet. Add a time and save the schedule.')}</p>
      <div className="rounded-lg border border-[#dfd7c9] bg-white p-2.5">
        <WorkflowScheduleSettings
          workflow={draftWorkflow}
          onChange={(_, nextConfig) => {
            setLocalError('');
            setDraftSchedules(nextConfig.schedules || []);
          }}
          scheduleCoverage={scheduleCoverage}
          readOnly={!onSaveSchedule}
        />
      </div>
      {!screenOnly && !awaitingRoutes && needsSave && (
        <p className="text-xs leading-relaxed text-amber-900">{vi ? 'Lưu tuyến & gán vào bước ở trên trước khi lưu lịch chạy.' : 'Save and assign the route above before saving the schedule.'}</p>
      )}
      {localError && <p role="alert" className="rounded-lg bg-rose-50 p-2 text-xs text-rose-800">{localError}</p>}
      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={busy || !onSaveSchedule || !needsScheduleSave || (!awaitingRoutes && needsSave)} onClick={handleSaveSchedule}
          className="pm-cta flex flex-1 items-center justify-center gap-1.5 rounded-lg px-3 py-2 font-bold">
          <Save size={14} />{vi ? 'Lưu lịch chạy' : 'Save schedule'}
        </button>
        {showClearSchedule && (
          <button type="button" disabled={busy || (!onClearSchedule && (isScheduled || config.schedules.length > 0))} onClick={handleClearSchedule}
            className="flex items-center justify-center gap-1.5 rounded-lg border border-[#E7C2BE] bg-[#FBEAE8] px-3 py-2 text-xs font-bold text-[#9B3B34] hover:bg-[#F5D6D2] disabled:opacity-50">
            <CalendarOff size={14} />{vi ? 'Không đặt lịch nữa' : 'Stop scheduling'}
          </button>
        )}
      </div>
    </div>}
  </section>;
}
