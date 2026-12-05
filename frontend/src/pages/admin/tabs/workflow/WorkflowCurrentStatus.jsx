import React, { useEffect, useState } from 'react';
import { Activity, Eye, Square } from 'lucide-react';
import { fetchCurrentWorkflows, stopWorkflow } from '../../../../services/workflowApi';
import { CONVERSATION_ACTIVITY_LABELS, WORKFLOW_DEVICE_LABELS } from '../../../../utils/workflowLiveStatus';

const DEVICES = [
  ['robot', 'Chưa có lượt chạy'],
  ['kiosk', 'Chưa nhận được tín hiệu'],
  ['phone_test', 'Chưa nhận được tín hiệu'],
];

const STATUS_LABELS = { PENDING: 'Chờ khởi chạy', RUNNING: 'Đang chạy', CANCELLING: 'Đang dừng' };

export function useCurrentWorkflows({ enabled = true, includeRoute = false } = {}) {
  const [current, setCurrent] = useState({ data: null, error: '' });
  const [refreshCount, setRefreshCount] = useState(0);

  useEffect(() => {
    if (!enabled) return undefined;
    const controller = new AbortController();
    let timer;
    const refresh = async () => {
      try {
        const data = await fetchCurrentWorkflows(controller.signal, { includeRoute });
        if (!controller.signal.aborted) setCurrent({ data, error: '' });
      } catch (error) {
        if (!controller.signal.aborted) setCurrent((previous) => ({ ...previous, error: error.message }));
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(refresh, 3000);
      }
    };
    refresh();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [enabled, includeRoute, refreshCount]);

  return { ...current, refresh: () => setRefreshCount((count) => count + 1) };
}

export function workflowIsRunning(data, workflowId) {
  if (!workflowId) return false;
  return data?.active_workflow_ids?.includes(workflowId)
    || DEVICES.some(([key]) => data?.[key]?.workflow_id === workflowId);
}

function WorkflowStopButton({ device, refresh }) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const stop = async () => {
    setError('');
    setPending(true);
    try {
      await stopWorkflow(device.workflow_id);
      refresh?.();
    } catch (err) {
      setError(err.message);
    } finally {
      setPending(false);
    }
  };
  const stopping = pending || device.status === 'CANCELLING';
  return <div>
    <button type="button" onClick={stop} disabled={stopping}
      className="inline-flex items-center gap-1 rounded-md border border-rose-300 px-2 py-1 text-xs font-semibold text-rose-900 disabled:opacity-60">
      <Square className="h-3 w-3" aria-hidden="true" />{stopping ? 'Đang dừng…' : 'Dừng workflow'}
    </button>
    {error && <p role="alert" className="mt-1 text-xs text-rose-800">{error}</p>}
  </div>;
}

export function WorkflowCurrentStatus({ current, compact = false, workflowId, onViewWorkflow }) {
  if (!current) return null;
  const { data, error, refresh } = current;

  if (compact) {
    const active = DEVICES.filter(([key]) => {
      const id = data?.[key]?.workflow_id;
      return id && (!workflowId || id === workflowId);
    });
    return <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-xs text-stone-700" aria-label="Trạng thái workflow">
      {active.map(([key]) => {
        const device = data[key];
        return <div className="flex flex-wrap items-center gap-2" key={key}>
          <span>
            {WORKFLOW_DEVICE_LABELS[key]} · <strong>{device.workflow_name || device.workflow_id}</strong> · {STATUS_LABELS[device.status]}
            {device.looping_route_active ? ' · Tuyến lặp vô hạn' : device.step_title && ` · ${device.step_title}`}
          </span>
          <WorkflowStopButton key={device.run_id || device.workflow_id} device={device} refresh={refresh} />
        </div>;
      })}
      {error && <span role="status">Chưa cập nhật được trạng thái. {error}</span>}
      {!error && active.length === 0 && <span>{data ? 'Chưa có workflow đang chạy' : 'Đang tải trạng thái workflow…'}</span>}
    </div>;
  }

  return <section className="rounded-xl border border-stone-300 bg-white p-4" aria-labelledby="workflow-current-heading">
    <h3 id="workflow-current-heading" className="flex items-center gap-2 text-sm font-bold text-stone-900">
      <Activity className="h-4 w-4" />Workflow hiện tại
    </h3>
    {data && !error && !DEVICES.some(([key]) => data[key]?.workflow_id) &&
      <p className="mt-2 text-xs text-stone-600">Chưa có workflow đang chạy.</p>}
    {error && <p role="status" className="mt-2 text-xs text-amber-800">Chưa cập nhật được trạng thái. {error}</p>}
    {!data ? !error && <p className="mt-2 text-xs text-stone-600">Đang tải trạng thái workflow…</p> :
      <dl className="mt-3 grid gap-2 sm:grid-cols-3">
        {DEVICES.map(([key, empty]) => {
          const device = data[key];
          return <div key={key} className="min-w-0 rounded-lg border border-stone-200 bg-stone-50 p-3 text-xs">
            <dt className="font-semibold text-stone-600">{WORKFLOW_DEVICE_LABELS[key]}</dt>
            {device?.workflow_id ? <dd className="mt-1 space-y-1">
              <p className="break-words font-bold text-stone-900">{device.workflow_name || device.workflow_id}</p>
              <p className="break-words text-emerald-800">
                {STATUS_LABELS[device.status]}
                {!device.has_looping_route && Number.isInteger(device.step_index) && ` · Bước ${device.step_index + 1}`}
                {device.looping_route_active ? ' · Tuyến lặp vô hạn' : device.step_title && ` · ${device.step_title}`}
              </p>
              {CONVERSATION_ACTIVITY_LABELS[device.conversation_activity] && (
                <p className="text-stone-700">{CONVERSATION_ACTIVITY_LABELS[device.conversation_activity]}</p>
              )}
              <div className="flex flex-wrap items-start gap-2 pt-1">
                {onViewWorkflow && (device.status === 'RUNNING' || device.status === 'CANCELLING') &&
                  <button type="button" onClick={() => onViewWorkflow(device.workflow_id)}
                  className="inline-flex items-center gap-1 rounded-md border border-stone-300 bg-white px-2 py-1 text-xs font-semibold text-stone-900">
                  <Eye className="h-3 w-3" aria-hidden="true" />Xem workflow đang chạy
                </button>}
                <WorkflowStopButton key={device.run_id || device.workflow_id} device={device} refresh={refresh} />
              </div>
            </dd> : <dd className="mt-1 text-stone-600">{device ? 'Đang chờ workflow' : empty}</dd>}
          </div>;
        })}
      </dl>}
  </section>;
}
