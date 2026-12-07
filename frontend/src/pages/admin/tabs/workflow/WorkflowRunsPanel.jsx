import React, { useEffect, useState } from 'react';
import { fetchCurrentWorkflows, fetchWorkflowRuns, cancelWorkflowRun, stopWorkflow } from '../../../../services/workflowApi';
import { currentWorkflowRunLog } from '../../../../utils/workflowRunLog';
import { conversationActivityLabel, workflowDeviceLabel } from '../../../../utils/workflowLiveStatus';
import { useLanguage } from '../../../../context/LanguageContext';
import { useRobotControlText } from '../../../../context/RobotControlLanguage';

const labels = { PENDING: 'Run pending', RUNNING: 'Running', CANCELLING: 'Stopping',
  CANCELLED: 'Stopped', COMPLETED: 'Completed', FAILED: 'Failed', SKIPPED: 'Skipped because the robot was busy' };

const SCREEN_SOURCES = ['kiosk', 'phone_test'];

function localizeRunMessage(text, vi) {
  if (!text || vi) return text;
  return String(text)
    .replace(/Admin đã dừng lượt chạy\.?/i, 'Stopped by admin.')
    .replace(/Đã hủy lượt chạy\.?/i, 'Run cancelled.')
    .replace(/Đường về vẫn bị chặn sau (\d+) giây\. Dọn đường rồi chạy lại\./i,
      'The return route is still blocked after $1 seconds. Clear the route and try again.')
    .replace(/Robot đang bận lượt chạy khác\.?/i, 'Robot is busy with another run.')
    .replace(/Không thể bắt đầu lượt chạy\.?/i, 'Could not start the run.');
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
      try {
        const [runsResult, currentResult] = await Promise.allSettled([
          fetchWorkflowRuns(controller.signal),
          fetchCurrentWorkflows(controller.signal),
        ]);
        if (controller.signal.aborted) return;
        if (runsResult.status === 'fulfilled') {
          setRuns(currentWorkflowRunLog(runsResult.value, workflowId, runId));
          setError('');
        } else {
          setError('Could not load robot runs.');
        }
        if (currentResult.status === 'fulfilled') {
          setScreenState(currentResult.value);
          setScreenError('');
        } else {
          setScreenError(vi ? 'Không tải được trạng thái màn hình.' : 'Could not load screen status.');
        }
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(poll, 3000);
      }
    };
    poll();
    return () => { controller.abort(); clearTimeout(timer); };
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

  return <section className="rounded-xl border border-stone-300 bg-white p-4 space-y-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="text-sm font-bold text-stone-800">{vi ? 'Log chạy' : 'Run log'}</h3>
      <div role="tablist" aria-label={vi ? 'Loại log chạy' : 'Run log tabs'} className="inline-flex rounded-lg border border-stone-300 bg-stone-100 p-0.5 text-xs font-semibold">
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
                ? { backgroundColor: '#262626', color: '#FFFFFF' }
                : { backgroundColor: 'transparent', color: '#262626' }}
              className={`rounded-md px-2.5 py-1 font-semibold transition-colors cursor-pointer ${
                isSelected ? 'bg-[#262626] !text-white shadow-2xs' : 'text-[#262626] hover:bg-white'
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
              <li key={source} className="rounded-lg border border-stone-200 p-3 text-xs space-y-1">
                <div className="flex items-center justify-between gap-3">
                  <strong>{workflowDeviceLabel(source, language)} · {report.workflow_name || report.workflow_id}</strong>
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
        <ol className="space-y-2 max-h-80 overflow-y-auto">
          {runs.map((run) => <li key={run.id} className="rounded-lg border border-stone-200 p-3 text-xs space-y-1">
            <div className="flex items-center justify-between gap-3">
              <strong>{run.name} · {run.robot_id}</strong>
              <span className={run.status === 'FAILED' ? 'text-rose-700' : 'text-stone-600'}>{rc(labels[run.status] || run.status)}</span>
            </div>
            <p className="text-stone-500">{run.id} · {run.has_looping_route
              ? (vi ? 'Tuyến lặp vô hạn' : 'Continuous route')
              : vi
              ? `${run.completed_steps} bước hoàn tất · ${run.round_index} vòng hoàn tất`
              : `${run.completed_steps} steps completed · ${run.round_index} rounds completed`}</p>
            {run.status === 'RUNNING' && !run.has_looping_route && <p>{vi ? 'Đang xử lý bước' : 'Running step'} {run.current_step_index + 1}/{run.total_steps}</p>}
            {run.error && <p className="text-rose-700">{localizeRunMessage(run.error, vi)}</p>}
            {['PENDING', 'RUNNING', 'CANCELLING'].includes(run.status) && <button type="button" disabled={busy === run.id || run.status === 'CANCELLING'} onClick={() => stop(run.id)} className="rounded-lg border border-rose-300 px-3 py-1.5 text-rose-800 disabled:opacity-50">{rc(run.status === 'CANCELLING' ? 'Waiting for the robot to stop…' : 'Stop run')}</button>}
            {run.events?.length > 0 && <details>
              <summary className="cursor-pointer text-stone-500">{rc('Step log')}</summary>
              <ol className="mt-2 space-y-1">{run.events.map((event, i) => <li key={i}>
                {event.type} · {vi ? 'Vòng' : 'Round'} {event.round_index + 1} · {rc('Step')} {event.step_index + 1}{event.message ? ` · ${localizeRunMessage(event.message, vi)}` : ''}
              </li>)}</ol>
            </details>}
          </li>)}
        </ol>
      </div>
    )}
  </section>;
}
