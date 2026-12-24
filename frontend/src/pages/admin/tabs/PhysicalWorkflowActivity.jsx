import React, { memo, useEffect, useState } from 'react';
import { AlertTriangle, Square } from 'lucide-react';
import { fetchWorkflowRuns } from '../../../services/workflowApi';
import { currentWorkflowRunLog } from '../../../utils/workflowRunLog';
import { formatSystemTime } from '../../../utils/systemTimezone';
import { friendlyDriveBlock } from './robotIssueText';

// Use the authenticated run history. The public current-workflow response
// contains the active step, but no retry, recovery or stuck events.
function useRunLog(runId, workflowId) {
  const [log, setLog] = useState({ events: [], error: false });
  useEffect(() => {
    if (!runId) return undefined;
    const controller = new AbortController();
    let timer;
    let loading = false;
    const refresh = async () => {
      if (document.hidden || loading) return;
      loading = true;
      try {
        const runs = await fetchWorkflowRuns(controller.signal, workflowId);
        const [run] = currentWorkflowRunLog(runs, workflowId, runId);
        if (!controller.signal.aborted) setLog({ events: run?.events || [], error: !run });
      } catch {
        if (!controller.signal.aborted) setLog(previous => ({ ...previous, error: true }));
      } finally {
        loading = false;
        if (!controller.signal.aborted) timer = setTimeout(refresh, 3000);
      }
    };
    const onVisible = () => {
      if (!document.hidden) {
        clearTimeout(timer);
        refresh();
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    refresh();
    return () => {
      controller.abort();
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [runId, workflowId]);
  return log;
}

function eventTime(event) {
  return Number.isFinite(event?.at) ? formatSystemTime(event.at * 1000, { second: '2-digit', hourCycle: 'h23' }) : '';
}

const eventLabels = {
  STARTED: ['Bắt đầu', 'Started'], STEP_STARTED: ['Bắt đầu bước', 'Step started'],
  STEP_COMPLETED: ['Hoàn thành bước', 'Step completed'], STEP_RETRY: ['Thử lại', 'Retry'],
  ROBOT_STUCK: ['Xe bị kẹt', 'Robot stuck'], ROUTE_TRACKING: ['Bám tuyến', 'Following route'],
  ROUTE_APPROACH: ['Tới điểm đầu', 'Approaching route'],
};

const EventLog = memo(function EventLog({ events, error, vi }) {
  const [expanded, setExpanded] = useState(false);
  return (
    <details className="min-w-0" onToggle={event => setExpanded(event.currentTarget.open)}>
      <summary className="cursor-pointer py-1 font-semibold underline underline-offset-2">
        {vi ? 'Nhật ký' : 'Run log'} ({events.length})
        {error && <span className="ml-2 text-rose-800">{vi ? 'Không cập nhật được nhật ký' : 'Log unavailable'}</span>}
      </summary>
      <ol className="max-h-32 divide-y divide-black/10 overflow-y-auto overscroll-contain rounded-lg bg-white/80 px-2 text-stone-800">
        {expanded && events.slice().reverse().map((event, index) => (
          <li key={`${event.at}-${event.type}-${events.length - index}`} className="py-1.5 leading-relaxed">
            <time className="mr-2 font-mono">{eventTime(event)}</time>
            <strong>{eventLabels[event.type]?.[vi ? 0 : 1] || event.type}</strong>
            {Number.isInteger(event.step_index) && ` · ${vi ? 'Bước' : 'Step'} ${event.step_index + 1}`}
            {event.message && <span> · {event.message}</span>}
          </li>
        ))}
      </ol>
    </details>
  );
});

export function workflowPause({ now, speedAt, stillSince, block, events, stepIndex, vi }) {
  const fresh = speedAt && now - speedAt <= 2000;
  const seconds = fresh && stillSince ? Math.floor((now - stillSince) / 1000) : 0;
  const label = !fresh ? (vi ? 'Thiếu dữ liệu vận tốc' : 'No recent speed data')
    : seconds >= 2 ? (vi ? `Đứng yên ${seconds} giây` : `Stationary for ${seconds}s`) : '';
  // Show a live interlock immediately, including during encoder faults.
  if (block && now - block.at < 3000) {
    const { title, detail } = friendlyDriveBlock(block);
    return { label: label || (vi ? 'Xe bị chặn' : 'Motion blocked'), reason: [title, detail].filter(Boolean).join(' · ') };
  }
  if (!label) return null;
  const last = events.at(-1);
  if (last?.step_index !== stepIndex || !['STEP_RETRY', 'ROBOT_STUCK'].includes(last?.type)
      || !last.message) return { label };
  return { label, reason: last.message, at: eventTime(last) };
}

export function PhysicalWorkflowActivity({ run, vi, mapId, stopping, onStop, onOpen,
  speedAt, stillSince, block, children }) {
  const { events, error } = useRunLog(run.run_id, run.workflow_id);
  const [mountedAt] = useState(Date.now);
  const route = run.route;
  const pending = run.status === 'PENDING';
  const cancelling = stopping || run.status === 'CANCELLING';
  const pause = route && !pending && !cancelling && workflowPause({
    now: Date.now(), speedAt, stillSince: stillSince && Math.max(stillSince, mountedAt),
    block, events, stepIndex: run.step_index, vi,
  });
  const status = cancelling ? (vi ? 'Đang dừng' : 'Stopping')
    : pending ? (vi ? 'Chờ chạy' : 'Pending') : pause?.label || (vi ? 'Đang chạy' : 'Running');
  return (
    <section aria-label="Workflow xe thật hiện tại"
      className={`mb-2 flex w-full shrink-0 items-start gap-3 rounded-xl border p-2 text-xs ${pause
        ? 'border-amber-300 bg-amber-50 text-amber-950' : 'border-[#b2d6c9] bg-[#edf7f2] text-[#174f45]'}`}>
      <button type="button" onClick={onStop} disabled={!run.run_id || cancelling}
        className="flex shrink-0 items-center gap-1.5 rounded-lg bg-[#ad3535] px-3 py-2.5 font-semibold text-white hover:bg-[#942b2b] disabled:opacity-50">
        <Square className="h-3 w-3 fill-current" />{vi ? 'Dừng workflow' : 'Stop workflow'}
      </button>
      <div className="min-w-0 flex-1 break-words">
        <p><button type="button" className="font-bold hover:underline" onClick={onOpen}>
          {run.workflow_name || run.workflow_id}
        </button>{' · '}<strong>{status}</strong></p>
        {route ? <p className="mt-0.5 truncate">{vi ? 'Tuyến' : 'Route'} {route.name || run.step_title?.split(' · vòng ')[0] || (vi ? 'đang chạy' : 'in progress')}
          {Number.isInteger(route.point_index) && route.points?.[route.point_index]
            && ` · ${vi ? 'Điểm' : 'Point'} ${route.point_index + 1}/${route.points.length}`}
          {route.map_id && route.map_id !== mapId && ` · ${vi ? 'Bản đồ' : 'Map'} ${route.map_id}`}
        </p> : run.step_title && <p className="mt-0.5 truncate">{run.step_title}</p>}
        {children}
        {pause?.reason && <p role="status" className="mt-1 flex items-start gap-1.5 leading-relaxed">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{pause.at && <>{vi ? 'Gần nhất' : 'Last event'} <time className="font-mono">{pause.at}</time> · </>}{pause.reason}</span>
        </p>}
        <EventLog events={events} error={error} vi={vi} />
      </div>
    </section>
  );
}
