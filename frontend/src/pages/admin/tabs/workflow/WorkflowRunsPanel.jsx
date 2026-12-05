import React, { useEffect, useState } from 'react';
import { fetchWorkflowRuns, cancelWorkflowRun } from '../../../../services/workflowApi';
import { currentWorkflowRunLog } from '../../../../utils/workflowRunLog';
import { useLanguage } from '../../../../context/LanguageContext';
import { useRobotControlText } from '../../../../context/RobotControlLanguage';

const labels = { PENDING: 'Run pending', RUNNING: 'Running', CANCELLING: 'Stopping',
  CANCELLED: 'Stopped', COMPLETED: 'Completed', FAILED: 'Failed', SKIPPED: 'Skipped because the robot was busy' };

export function WorkflowRunsPanel({ workflowId, runId } = {}) {
  const rc = useRobotControlText();
  const { language } = useLanguage();
  const vi = language === 'VI';
  const [runs, setRuns] = useState([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(null);
  useEffect(() => {
    const controller = new AbortController();
    setRuns([]); setError(''); setBusy(null);
    let timer;
    const poll = async () => {
      try {
        const data = await fetchWorkflowRuns(controller.signal);
        if (!controller.signal.aborted) { setRuns(currentWorkflowRunLog(data, workflowId, runId)); setError(''); }
      } catch {
        if (!controller.signal.aborted) setError('Could not load robot runs.');
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(poll, 3000);
      }
    };
    poll();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [workflowId, runId]);
  const stop = async (id) => {
    setBusy(id);
    try {
      const updated = await cancelWorkflowRun(id);
      setRuns((previous) => previous.map((run) => run.id === id ? updated : run));
      setError('');
    } catch { setError('Could not stop the run.'); }
    finally { setBusy(null); }
  };
  return <section className="rounded-xl border border-stone-300 bg-white p-4 space-y-3">
    <h3 className="text-sm font-bold text-stone-800">{rc('Physical robot runs')}</h3>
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
          : vi ? `${run.completed_steps} bước hoàn tất · ${run.round_index} vòng hoàn tất`
            : `${run.completed_steps} steps completed · ${run.round_index} rounds completed`}</p>
        {run.status === 'RUNNING' && !run.has_looping_route && <p>
          {vi ? 'Đang xử lý bước thực thi' : 'Running execution step'} {run.current_step_index + 1}/{run.total_steps}
        </p>}
        {run.error && <p className="text-rose-700">{vi ? run.error : run.error.replace(
          /Đường về vẫn bị chặn sau (\d+) giây\. Dọn đường rồi chạy lại\./i,
          'The return route is still blocked after $1 seconds. Clear the route and try again.',
        )}</p>}
        {['PENDING', 'RUNNING', 'CANCELLING'].includes(run.status) && <button type="button" disabled={busy === run.id || run.status === 'CANCELLING'} onClick={() => stop(run.id)} className="rounded-lg border border-rose-300 px-3 py-1.5 text-rose-800 disabled:opacity-50">{rc(run.status === 'CANCELLING' ? 'Waiting for the robot to stop…' : 'Stop run')}</button>}
        {run.events?.length > 0 && <details>
          <summary className="cursor-pointer text-stone-500">{rc('Step log')}</summary>
          <ol className="mt-2 space-y-1">{run.events.map((event, i) => <li key={i}>
            {event.type} · {vi ? 'Vòng' : 'Round'} {event.round_index + 1} · {rc('Step')} {event.step_index + 1}{event.message ? ` · ${event.message}` : ''}
          </li>)}</ol>
        </details>}
      </li>)}
    </ol>
  </section>;
}
