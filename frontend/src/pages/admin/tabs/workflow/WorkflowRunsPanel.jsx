import React, { useEffect, useState } from 'react';
import { fetchCurrentWorkflows, fetchWorkflowRunHistory, fetchWorkflowRuns, cancelWorkflowRun, stopWorkflow } from '../../../../services/workflowApi';
import { currentWorkflowRunLog } from '../../../../utils/workflowRunLog';
import { conversationActivityLabel, workflowDeviceLabel } from '../../../../utils/workflowLiveStatus';
import { getTimezoneOption, parseUtcDate } from '../../../../utils/systemTimezone';
import { useLanguage } from '../../../../context/LanguageContext';
import { useRobotControlText } from '../../../../context/RobotControlLanguage';
import { useSystemSettings } from '../../../../context/SystemSettingsContext';

const labels = { PENDING: 'Run pending', RUNNING: 'Running', CANCELLING: 'Stopping',
  CANCELLED: 'Stopped', COMPLETED: 'Completed', FAILED: 'Failed', SKIPPED: 'Skipped because the robot was busy' };

const SCREEN_SOURCES = ['kiosk'];
const SCHEDULE_END_MESSAGE = 'Đã đến giờ kết thúc theo lịch.';

function localizeRunMessage(text, vi) {
  if (!text || vi) return text;
  return String(text)
    .replace(/Admin đã dừng lượt chạy\.?/i, 'Stopped by admin.')
    .replace(/Đã hủy lượt chạy\.?/i, 'Run cancelled.')
    .replace(/Đường về vẫn bị chặn sau (\d+) giây\. Dọn đường rồi chạy lại\./i,
      'The return route is still blocked after $1 seconds. Clear the route and try again.')
    .replace(/Robot đang bận lượt chạy khác\.?/i, 'Robot is busy with another run.')
    .replace('Robot đang bận tại giờ chạy.', 'The robot was busy at the scheduled start time.')
    .replace(SCHEDULE_END_MESSAGE, 'The scheduled end time was reached.')
    .replace('Dừng tuyến do pin yếu.', 'Stopped the route due to low battery.')
    .replace(/Pin (\d+)% dưới (\d+)%: bỏ dở tuyến\./i, 'Battery level $1% was below the $2% threshold.')
    .replace(/Không thể bắt đầu lượt chạy\.?/i, 'Could not start the run.');
}

export function WorkflowRunList({ runs, busy, onStop, history = false }) {
  const rc = useRobotControlText();
  const { language } = useLanguage();
  const { timezone } = useSystemSettings();
  const vi = language === 'VI';
  const dateFormat = new Intl.DateTimeFormat(vi ? 'vi-VN' : 'en-GB', {
    dateStyle: 'medium', timeStyle: 'medium', hourCycle: 'h23', timeZone: timezone,
  });

  return <ol className={history ? 'space-y-2' : 'space-y-2 max-h-80 overflow-y-auto'}>
    {runs.map((run) => {
      const scheduleEnded = run.status === 'CANCELLED' && run.error?.includes(SCHEDULE_END_MESSAGE);
      const statusLabel = scheduleEnded
        ? 'End schedule'
        : rc(run.status === 'COMPLETED' && run.stopped_for_low_battery
          ? 'Stopped due to low battery' : labels[run.status] || run.status);
      const detail = scheduleEnded ? run.error.replace(SCHEDULE_END_MESSAGE, '').trim() : run.error;
      const createdAt = history ? parseUtcDate(run.created_at) : null;
      const completedAt = history ? parseUtcDate(run.completed_at) : null;

      return <li key={run.id} className="rounded-lg border border-[#E0D0B4] p-3 text-xs space-y-1">
        <div className="flex items-center justify-between gap-3">
          <strong>{run.name} · {run.robot_id}</strong>
          <span className={run.status === 'FAILED' ? 'text-rose-700' : 'text-stone-600'}>{statusLabel}</span>
        </div>
        <p className="text-stone-500">{run.id} · {run.execution_mode === 'SCREEN'
          ? (vi ? 'Màn hình · Theo lịch' : 'Screen · Scheduled')
          : run.has_looping_route
          ? (vi ? 'Tuyến lặp vô hạn' : 'Continuous route')
          : vi
          ? `${run.completed_steps} bước hoàn tất · ${run.round_index} vòng hoàn tất`
          : `${run.completed_steps} steps completed · ${run.round_index} rounds completed`}</p>
        {createdAt && <p className="text-stone-600">
          {vi ? 'Tạo lúc' : 'Created'} <time dateTime={createdAt.toISOString()}>{dateFormat.format(createdAt)}</time>
        </p>}
        {completedAt && <p className="text-stone-600">
          {vi ? 'Kết thúc lúc' : 'Ended'} <time dateTime={completedAt.toISOString()}>{dateFormat.format(completedAt)}</time>
        </p>}
        {run.status === 'RUNNING' && run.execution_mode !== 'SCREEN' && !run.has_looping_route && <p>{vi ? 'Đang xử lý bước' : 'Running step'} {run.current_step_index + 1}/{run.total_steps}</p>}
        {detail && <p className="text-rose-700">{localizeRunMessage(detail, vi)}</p>}
        {onStop && ['PENDING', 'RUNNING', 'CANCELLING'].includes(run.status) && <button type="button" disabled={busy === run.id || run.status === 'CANCELLING'} onClick={() => onStop(run.id)} className="rounded-lg border border-rose-300 px-3 py-1.5 text-rose-800 disabled:opacity-50">{rc(run.status === 'CANCELLING' ? 'Waiting for the robot to stop…' : 'Stop run')}</button>}
        {run.events?.length > 0 && <details>
          <summary className="cursor-pointer text-stone-500">{rc('Step log')}</summary>
          <ol className="mt-2 space-y-1">{run.events.map((event, i) => <li key={i}>
            {event.type} · {vi ? 'Vòng' : 'Round'} {event.round_index + 1} · {rc('Step')} {event.step_index + 1}{event.message ? ` · ${localizeRunMessage(event.message, vi)}` : ''}
          </li>)}</ol>
        </details>}
      </li>;
    })}
  </ol>;
}

export function WorkflowRunHistory() {
  const { language } = useLanguage();
  const { timezone } = useSystemSettings();
  const vi = language === 'VI';
  const [cursors, setCursors] = useState([null]);
  const [page, setPage] = useState(null);
  const [error, setError] = useState(false);
  const [refreshCount, setRefreshCount] = useState(0);
  const before = cursors.at(-1);

  useEffect(() => {
    const controller = new AbortController();
    let timer;
    const load = async () => {
      if (typeof document !== 'undefined' && document.hidden) return;
      try {
        const data = await fetchWorkflowRunHistory(before, controller.signal);
        if (!controller.signal.aborted) {
          setPage(data);
          setError(false);
        }
      } catch {
        if (!controller.signal.aborted) setError(true);
      } finally {
        if (!before && !controller.signal.aborted) timer = setTimeout(load, 20000);
      }
    };
    const handleVisibility = () => {
      if (!before && !document.hidden && !controller.signal.aborted) {
        clearTimeout(timer);
        load();
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);
    load();
    return () => {
      controller.abort();
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [before, refreshCount]);

  const goTo = (nextCursors) => {
    setPage(null);
    setError(false);
    setCursors(nextCursors);
  };
  const buttonClass = 'rounded-lg border border-[#D3BF9C] px-3 py-1.5 text-xs font-semibold disabled:opacity-50';

  return <section className="space-y-3 rounded-xl border border-[#D3BF9C] bg-white p-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div>
        <h3 className="text-sm font-bold text-stone-800">{vi ? 'Lịch sử chạy workflow trên robot' : 'Robot workflow run history'}</h3>
        <p title={timezone} className="text-xs text-stone-600">{getTimezoneOption(timezone).shortLabel}</p>
      </div>
      <button type="button" className={buttonClass} disabled={!page && !error}
        onClick={() => setRefreshCount((count) => count + 1)}>{vi ? 'Làm mới' : 'Refresh'}</button>
    </div>
    {error && <p role="alert" className="text-xs text-rose-700">{vi ? 'Không cập nhật được lịch sử chạy.' : 'Could not refresh run history.'}</p>}
    {!page ? (
      !error && <p role="status" className="text-xs text-stone-600">{vi ? 'Đang tải lịch sử chạy…' : 'Loading run history…'}</p>
    ) : page.runs.length ? (
      <WorkflowRunList runs={page.runs} history />
    ) : <p className="text-xs text-stone-600">{vi ? 'Chưa có lượt chạy.' : 'No runs yet.'}</p>}
    {(cursors.length > 1 || page?.next_before) && (
      <nav aria-label={vi ? 'Phân trang lịch sử chạy' : 'Run history pages'} className="flex flex-wrap items-center gap-2">
        <button type="button" className={buttonClass} disabled={cursors.length === 1}
          onClick={() => goTo(cursors.slice(0, -1))}>{vi ? 'Trang trước' : 'Previous'}</button>
        <span aria-live="polite" className="text-xs text-stone-600">{vi ? 'Trang' : 'Page'} {cursors.length}</span>
        <button type="button" className={buttonClass} disabled={!page?.next_before}
          onClick={() => goTo([...cursors, page.next_before])}>{vi ? 'Trang sau' : 'Next'}</button>
      </nav>
    )}
  </section>;
}

export function WorkflowRunsPanel({ workflowId, runId, defaultTab = 'workflow' } = {}) {
  const rc = useRobotControlText();
  const { language } = useLanguage();
  const vi = language === 'VI';
  const [activeTab, setActiveTab] = useState(defaultTab);
  const [runs, setRuns] = useState([]);
  const [screenState, setScreenState] = useState(null);
  const [error, setError] = useState('');
  const [screenError, setScreenError] = useState('');
  const [busy, setBusy] = useState(null);

  useEffect(() => {
    setActiveTab(defaultTab);
  }, [defaultTab]);

  useEffect(() => {
    const controller = new AbortController();
    setRuns([]); setError(''); setScreenError(''); setBusy(null);
    let timer;
    const poll = async () => {
      if (typeof document !== 'undefined' && document.hidden) return;
      let nextDelay = 20000;
      try {
        const [runsResult, currentResult] = await Promise.allSettled([
          fetchWorkflowRuns(controller.signal),
          fetchCurrentWorkflows(controller.signal),
        ]);
        if (controller.signal.aborted) return;
        let hasActive = false;
        if (runsResult.status === 'fulfilled') {
          const filtered = currentWorkflowRunLog(runsResult.value, workflowId, runId);
          setRuns(filtered);
          setError('');
          if (filtered.some((r) => ['PENDING', 'RUNNING', 'CANCELLING'].includes(r.status))) {
            hasActive = true;
          }
        } else {
          setError('Could not load robot runs.');
        }
        if (currentResult.status === 'fulfilled') {
          setScreenState(currentResult.value);
          setScreenError('');
          if (currentResult.value?.robot?.workflow_id || currentResult.value?.kiosk?.workflow_id) {
            hasActive = true;
          }
        } else {
          setScreenError(vi ? 'Không tải được trạng thái màn hình.' : 'Could not load screen status.');
        }
        nextDelay = hasActive ? 3000 : 20000;
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(poll, nextDelay);
      }
    };
    const handleVisibility = () => {
      if (!document.hidden && !controller.signal.aborted) {
        clearTimeout(timer);
        poll();
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);
    poll();
    return () => {
      controller.abort();
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [workflowId, runId, vi]);

  const stop = async (id) => {
    setBusy(id);
    try {
      const updated = await cancelWorkflowRun(id);
      setRuns((previous) => previous.map((run) => run.id === id ? updated : run));
      setError('');
    } catch { setError('Could not stop the run.'); }
    finally { setBusy(null); }
  };

  const stopScreen = async (targetWorkflowId) => {
    setBusy(`screen:${targetWorkflowId}`);
    try {
      await stopWorkflow(targetWorkflowId);
      setScreenError('');
    } catch {
      setScreenError(vi ? 'Không dừng được workflow màn hình.' : 'Could not stop screen workflow.');
    } finally {
      setBusy(null);
    }
  };

  const screenEntries = SCREEN_SOURCES
    .map((source) => ({ source, report: screenState?.[source] }))
    .filter(({ report }) => report?.workflow_id && (!workflowId || report.workflow_id === workflowId));

  return <section className="rounded-xl border border-[#D3BF9C] bg-white p-4 space-y-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="text-sm font-bold text-stone-800">{vi ? 'Log chạy' : 'Run log'}</h3>
      <div role="tablist" aria-label={vi ? 'Loại log chạy' : 'Run log tabs'} className="inline-flex rounded-lg border border-[#D3BF9C] bg-stone-100 p-0.5 text-xs font-semibold">
        {[
          ['screen', vi ? 'Màn hình' : 'Screen'],
          ['workflow', 'Workflow'],
        ].map(([key, label]) => {
          const isSelected = activeTab === key;
          return (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={isSelected}
              onClick={() => setActiveTab(key)}
              style={isSelected
                ? { backgroundColor: '#252823', color: '#FFFFFF' }
                : { backgroundColor: 'transparent', color: '#252823' }}
              className={`rounded-md px-2.5 py-1 font-semibold transition-colors cursor-pointer ${
                isSelected ? 'bg-[#9E8055] !text-white shadow-2xs' : 'text-[#252823] hover:bg-white'
              }`}
            >
              {label}
            </button>
          );
        })}
      </div>
    </div>

    {activeTab === 'screen' ? (
      <div role="tabpanel" className="space-y-2">
        {screenError && <p role="alert" className="text-xs text-rose-700">{screenError}</p>}
        {!screenEntries.length && !screenError && (
          <p className="text-xs text-stone-500">
            {vi
              ? (workflowId
                ? 'Màn hình robot chưa chạy workflow này. Bấm “Bắt đầu workflow” ở trên để chạy trên màn hình.'
                : 'Chưa có workflow nào đang chạy trên màn hình robot.')
              : (workflowId
                ? 'This workflow is not running on the robot screen yet. Click Start workflow above to run it on screen.'
                : 'No workflow is currently running on the robot screen.')}
          </p>
        )}
        <ol className="space-y-2 max-h-80 overflow-y-auto">
          {screenEntries.map(({ source, report }) => {
            const activity = conversationActivityLabel(report.conversation_activity, language);
            const stopping = busy === `screen:${report.workflow_id}` || report.status === 'CANCELLING';
            return (
              <li key={source} className="rounded-lg border border-[#E0D0B4] p-3 text-xs space-y-1">
                <div className="flex items-center justify-between gap-3">
                  <strong>{workflowDeviceLabel(source, language, report.robot_id)} · {report.workflow_name || report.workflow_id}</strong>
                  <span className="text-emerald-700 font-semibold">{rc(labels[report.status] || report.status)}</span>
                </div>
                <p className="text-stone-600">
                  {Number.isInteger(report.step_index) ? `${rc('Step')} ${report.step_index + 1}` : ''}
                  {report.step_title ? `${Number.isInteger(report.step_index) ? ' · ' : ''}${report.step_title}` : ''}
                </p>
                {activity && <p className="text-stone-700">{activity}</p>}
                {['PENDING', 'RUNNING', 'CANCELLING'].includes(report.status) && (
                  <button
                    type="button"
                    disabled={stopping}
                    onClick={() => stopScreen(report.workflow_id)}
                    className="rounded-lg border border-rose-300 px-3 py-1.5 text-rose-800 disabled:opacity-50"
                  >
                    {rc(stopping ? 'Waiting for the robot to stop…' : 'Stop run')}
                  </button>
                )}
              </li>
            );
          })}
        </ol>
      </div>
    ) : (
      <div role="tabpanel" className="space-y-2">
        {error && <p role="alert" className="text-xs text-rose-700">{rc(error)}</p>}
        {!runs.length && !error && <p className="text-xs text-stone-500">{rc(runId ? 'Loading the new run…' : workflowId
          ? 'No runs yet. Start the workflow after saving the route and enabling the workflow.'
          : 'No runs yet. Set the execution mode to Physical robot and save the workflow.')}</p>}
        <WorkflowRunList runs={runs} busy={busy} onStop={stop} />
      </div>
    )}
  </section>;
}
