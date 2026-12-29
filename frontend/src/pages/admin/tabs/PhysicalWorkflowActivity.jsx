import React, { forwardRef, memo, useEffect, useState } from 'react';
import { Activity, AlertTriangle, Square } from 'lucide-react';
import { fetchWorkflowRuns } from '../../../services/workflowApi';
import { currentWorkflowRunLog } from '../../../utils/workflowRunLog';
import { formatSystemTime } from '../../../utils/systemTimezone';
import { friendlyDriveBlock } from './robotIssueText';

const LOG_REFRESH_INTERVAL_MS = 3000;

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
      if ((typeof document !== 'undefined' && document.hidden) || loading) return;
      loading = true;
      try {
        const runs = await fetchWorkflowRuns(controller.signal, workflowId);
        const [run] = currentWorkflowRunLog(runs, workflowId, runId);
        if (!controller.signal.aborted) {
          setLog({ events: run?.events || [], error: !run });
        }
      } catch (err) {
        if (!controller.signal.aborted && err?.name !== 'AbortError') {
          setLog((previous) => ({ ...previous, error: true }));
        }
      } finally {
        loading = false;
        if (!controller.signal.aborted) {
          timer = setTimeout(refresh, LOG_REFRESH_INTERVAL_MS);
        }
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
  return Number.isFinite(event?.at)
    ? formatSystemTime(event.at * 1000, { second: '2-digit', hourCycle: 'h23' })
    : '';
}

const EVENT_LABELS = {
  STARTED: ['Bắt đầu', 'Started'],
  STEP_STARTED: ['Bắt đầu bước', 'Step started'],
  STEP_COMPLETED: ['Hoàn thành bước', 'Step completed'],
  STEP_RETRY: ['Thử lại', 'Retry'],
  ROBOT_STUCK: ['Xe bị kẹt', 'Robot stuck'],
  ROUTE_TRACKING: ['Bám tuyến', 'Following route'],
  ROUTE_APPROACH: ['Tới điểm đầu', 'Approaching route'],
};

const EventLog = memo(function EventLog({ events, error, vi }) {
  const [expanded, setExpanded] = useState(false);

  return (
    <details className="min-w-0" onToggle={(event) => setExpanded(event.currentTarget.open)}>
      <summary className="cursor-pointer py-1 font-semibold underline underline-offset-2">
        {vi ? 'Nhật ký' : 'Run log'} ({events.length})
        {error && (
          <span className="ml-2 text-rose-800">
            {vi ? 'Không cập nhật được nhật ký' : 'Log unavailable'}
          </span>
        )}
      </summary>
      <ol className="mt-1 max-h-44 divide-y divide-black/10 overflow-y-auto overscroll-contain rounded-lg bg-white/85 px-2.5 text-stone-800">
        {expanded
          && events
            .slice()
            .reverse()
            .map((event, index) => (
              <li
                key={`${event.at}-${event.type}-${events.length - index}`}
                className="py-1.5 leading-relaxed"
              >
                <time className="mr-2 font-mono">{eventTime(event)}</time>
                <strong>{EVENT_LABELS[event.type]?.[vi ? 0 : 1] || event.type}</strong>
                {Number.isInteger(event.step_index)
                  && ` · ${vi ? 'Bước' : 'Step'} ${event.step_index + 1}`}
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
  const label = !fresh
    ? vi
      ? 'Thiếu dữ liệu vận tốc'
      : 'No recent speed data'
    : seconds >= 2
      ? vi
        ? `Đứng yên ${seconds} giây`
        : `Stationary for ${seconds}s`
      : '';

  if (block && now - block.at < 3000) {
    const { title, detail } = friendlyDriveBlock(block);
    return {
      label: label || (vi ? 'Xe bị chặn' : 'Motion blocked'),
      reason: [title, detail].filter(Boolean).join(' · '),
    };
  }
  if (!label) return null;
  const last = events.at(-1);
  if (
    last?.step_index !== stepIndex
    || !['STEP_RETRY', 'ROBOT_STUCK'].includes(last?.type)
    || !last.message
  ) {
    return { label };
  }
  return { label, reason: last.message, at: eventTime(last) };
}

function resolveWorkflowStatus({ run, stopping, pause, vi }) {
  const cancelling = stopping || run.status === 'CANCELLING';
  if (cancelling) return vi ? 'Đang dừng' : 'Stopping';
  if (run.status === 'PENDING') return vi ? 'Chờ chạy' : 'Pending';
  return pause?.label || (vi ? 'Đang chạy' : 'Running');
}

function formatRouteSummary(run, mapId, vi) {
  const { route } = run;
  if (!route) return run.step_title || '';
  const routeName = route.name || run.step_title?.split(' · vòng ')[0] || (vi ? 'đang chạy' : 'in progress');
  const pointProgress = Number.isInteger(route.point_index) && route.points?.[route.point_index]
    ? ` · ${vi ? 'Điểm' : 'Point'} ${route.point_index + 1}/${route.points.length}`
    : '';
  const otherMap = route.map_id && route.map_id !== mapId
    ? ` · ${vi ? 'Bản đồ' : 'Map'} ${route.map_id}`
    : '';
  return `${vi ? 'Tuyến' : 'Route'} ${routeName}${pointProgress}${otherMap}`;
}

export const PhysicalWorkflowActivityBadge = forwardRef(function PhysicalWorkflowActivityBadge(
  {
    run,
    vi,
    stopping,
    speedAt,
    stillSince,
    observedAt,
    block,
    onOpenPopup,
    className = 'absolute top-3 left-3 z-20',
  },
  ref,
) {
  const cancelling = stopping || run.status === 'CANCELLING';
  const pending = run.status === 'PENDING';
  const effectiveStillSince = stillSince && (observedAt ? Math.max(stillSince, observedAt) : stillSince);
  const pause = run.route
    && !pending
    && !cancelling
    && workflowPause({
      now: Date.now(),
      speedAt,
      stillSince: effectiveStillSince,
      block,
      events: [],
      stepIndex: run.step_index,
      vi,
    });
  const status = resolveWorkflowStatus({ run, stopping, pause, vi });
  const pointLabel = Number.isInteger(run.route?.point_index) && run.route?.points?.[run.route.point_index]
    ? ` · ${vi ? 'Điểm' : 'Point'} ${run.route.point_index + 1}/${run.route.points.length}`
    : '';
  const isWarning = Boolean(pause);

  return (
    <button
      ref={ref}
      type="button"
      onClick={onOpenPopup}
      title={vi ? 'Mở popup trạng thái workflow' : 'Open workflow status popup'}
      aria-label={vi ? 'Mở popup trạng thái workflow' : 'Open workflow status popup'}
      aria-haspopup="dialog"
      className={`${className} pointer-events-auto flex max-w-[min(24rem,calc(100%-1.5rem))] cursor-pointer items-center gap-2 rounded-full border px-3.5 py-1.5 text-xs shadow-md transition-opacity hover:opacity-95 ${
        isWarning
          ? 'border-amber-300 bg-amber-50 text-amber-950'
          : 'border-[#b2d6c9] bg-[#edf7f2] text-[#174f45]'
      }`}
    >
      {isWarning ? (
        <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-700" aria-hidden="true" />
      ) : (
        <Activity className="h-3.5 w-3.5 shrink-0 text-[#155f55]" aria-hidden="true" />
      )}
      <span className="truncate font-bold">{run.workflow_name || run.workflow_id}</span>
      <span className="shrink-0 font-semibold opacity-90">
        · {status}
        {pointLabel}
      </span>
    </button>
  );
});

export function PhysicalWorkflowActivity({
  run,
  vi,
  mapId,
  stopping,
  onStop,
  onOpen,
  speedAt,
  stillSince,
  observedAt,
  block,
  children,
}) {
  const { events, error } = useRunLog(run.run_id, run.workflow_id);
  const [mountedAt] = useState(Date.now);
  const minStillAt = observedAt ?? mountedAt;
  const pending = run.status === 'PENDING';
  const cancelling = stopping || run.status === 'CANCELLING';
  const pause = run.route
    && !pending
    && !cancelling
    && workflowPause({
      now: Date.now(),
      speedAt,
      stillSince: stillSince && Math.max(stillSince, minStillAt),
      block,
      events,
      stepIndex: run.step_index,
      vi,
    });
  const status = resolveWorkflowStatus({ run, stopping, pause, vi });
  const routeSummary = formatRouteSummary(run, mapId, vi);

  return (
    <section
      aria-label="Workflow xe thật hiện tại"
      className={`flex w-full flex-col gap-2 rounded-xl border p-3 text-xs ${
        pause
          ? 'border-amber-300 bg-amber-50 text-amber-950'
          : 'border-[#b2d6c9] bg-[#edf7f2] text-[#174f45]'
      }`}
    >
      <div className="flex items-start justify-between gap-2.5">
        <div className="min-w-0 flex-1 break-words">
          <p className="leading-snug">
            <button type="button" className="text-left font-bold hover:underline" onClick={onOpen}>
              {run.workflow_name || run.workflow_id}
            </button>
            {' · '}
            <strong>{status}</strong>
          </p>
          {routeSummary && <p className="mt-0.5 break-words leading-snug">{routeSummary}</p>}
          {children}
        </div>
        <button
          type="button"
          onClick={onStop}
          disabled={!run.run_id || cancelling}
          className="flex shrink-0 items-center gap-1.5 rounded-lg bg-[#ad3535] px-3 py-2 font-semibold text-white transition-colors hover:bg-[#942b2b] disabled:opacity-50"
        >
          <Square className="h-3 w-3 fill-current" />
          {vi ? 'Dừng workflow' : 'Stop workflow'}
        </button>
      </div>

      {pause?.reason && (
        <p
          role="status"
          className="flex items-start gap-1.5 rounded-lg bg-amber-100/80 px-2.5 py-1.5 leading-relaxed"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>
            {pause.at && (
              <>
                {vi ? 'Gần nhất' : 'Last event'} <time className="font-mono">{pause.at}</time> ·{' '}
              </>
            )}
            {pause.reason}
          </span>
        </p>
      )}

      <EventLog events={events} error={error} vi={vi} />
    </section>
  );
}
