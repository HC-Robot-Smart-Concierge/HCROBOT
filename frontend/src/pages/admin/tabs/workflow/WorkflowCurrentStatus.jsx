import React, { useEffect, useState } from 'react';
import { Activity, Eye, Square } from 'lucide-react';
import { cancelWorkflowRun, fetchCurrentWorkflows, stopWorkflow } from '../../../../services/workflowApi';
import { conversationActivityLabel, workflowDeviceLabel } from '../../../../utils/workflowLiveStatus';
import { useLanguage } from '../../../../context/LanguageContext';
import { displayStepTitle } from './workflowConstants';

const DEVICES = [
  ['robot', 'No runs yet', 'Chưa có lượt chạy'],
  ['kiosk', 'No signal received', 'Chưa nhận được tín hiệu'],
];

const STATUS_LABELS = {
  VI: { PENDING: 'Chờ khởi chạy', RUNNING: 'Đang chạy', CANCELLING: 'Đang dừng' },
  EN: { PENDING: 'Pending', RUNNING: 'Running', CANCELLING: 'Stopping' },
};

export function useCurrentWorkflows({ enabled = true, includeRoute = false, robotId = null } = {}) {
  const [current, setCurrent] = useState({ data: null, error: '' });
  const [refreshCount, setRefreshCount] = useState(0);

  useEffect(() => {
    if (!enabled) return undefined;
    const controller = new AbortController();
    let timer;
    const scheduleNext = (delayMs) => {
      clearTimeout(timer);
      if (!controller.signal.aborted) {
        timer = setTimeout(refresh, delayMs);
      }
    };
    const refresh = async () => {
      if (typeof document !== 'undefined' && document.hidden) {
        return;
      }
      let nextDelay = 15000;
      try {
        const data = await fetchCurrentWorkflows(controller.signal, { includeRoute, robotId });
        if (!controller.signal.aborted) {
          setCurrent({ data, error: '' });
          const isActive = Boolean(data?.robot?.workflow_id || data?.kiosk?.workflow_id || data?.active_workflow_ids?.length);
          nextDelay = isActive ? 3000 : 15000;
        }
      } catch (error) {
        if (!controller.signal.aborted) setCurrent((previous) => ({ ...previous, error: error.message }));
      } finally {
        scheduleNext(nextDelay);
      }
    };
    const handleVisibility = () => {
      if (!document.hidden && !controller.signal.aborted) {
        clearTimeout(timer);
        refresh();
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);
    refresh();
    return () => {
      controller.abort();
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [enabled, includeRoute, robotId, refreshCount]);

  return { ...current, refresh: () => setRefreshCount((count) => count + 1) };
}

export function workflowIsRunning(data, workflowId) {
  if (!workflowId) return false;
  return data?.active_workflow_ids?.includes(workflowId)
    || DEVICES.some(([key]) => data?.[key]?.workflow_id === workflowId);
}

function WorkflowStopButton({ device, refresh, vi, currentRunOnly = false }) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const stop = async () => {
    setError('');
    setPending(true);
    try {
      if (currentRunOnly && device.run_id) await cancelWorkflowRun(device.run_id);
      else await stopWorkflow(device.workflow_id);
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
      <Square className="h-3 w-3" aria-hidden="true" />{stopping ? (vi ? 'Đang dừng…' : 'Stopping…') : (vi ? 'Dừng workflow' : 'Stop workflow')}
    </button>
    {error && <p role="alert" className="mt-1 text-xs text-rose-800">{error}</p>}
  </div>;
}

function GuestScreenNotice({ data, vi, workflowId }) {
  const robot = data?.robot;
  if (robot?.status !== 'RUNNING' || !robot.has_guest_lane ||
      (workflowId && robot.workflow_id !== workflowId) || data.kiosk?.run_id === robot.run_id) return null;
  return <p role="status" className="mt-2 w-full rounded-lg border border-amber-200 bg-amber-50 p-2 text-xs text-amber-950">
    {vi ? 'Màn hình robot chưa nhận lượt chạy này. Trên thiết bị phát tiếng, đăng nhập bằng tài khoản robot rồi mở '
        : 'The robot screen has not joined this run. On the playback device, sign in with the robot account and open '}
    <code className="select-all break-all font-semibold">/robot?robot_id={encodeURIComponent(robot.robot_id)}</code>
  </p>;
}

export function WorkflowDeviceCards({ current, workflow, deviceKeys, onViewWorkflow }) {
  const { language } = useLanguage();
  const vi = language === 'VI';
  const statusLabels = vi ? STATUS_LABELS.VI : STATUS_LABELS.EN;
  const { data, error, refresh } = current || {};
  const devices = deviceKeys ? DEVICES.filter(([key]) => deviceKeys.includes(key)) : DEVICES;

  return <>
    <GuestScreenNotice data={data} vi={vi} workflowId={workflow?.id} />
    {error && <p role="status" className="mt-2 text-xs text-amber-800">{vi ? 'Chưa cập nhật được trạng thái.' : 'Could not refresh status.'} {error}</p>}
    {!data ? !error && <p className="mt-2 text-xs text-stone-600">{vi ? 'Đang tải trạng thái workflow…' : 'Loading workflow status…'}</p> :
      <dl className={`mt-3 grid gap-2 ${deviceKeys ? '' : 'sm:grid-cols-3'}`}>
        {devices.map(([key, emptyEn, emptyVi]) => {
          const report = data[key];
          const device = !workflow || report?.workflow_id === workflow.id ? report : null;
          const activityText = conversationActivityLabel(device?.conversation_activity, language);
          // Route execution can expand one FOLLOW_ROUTE into several worker steps.
          const nodeIndex = workflow && device?.step_id
            ? (workflow.steps || []).findIndex((step) => step.step_id === device.step_id) : -1;
          const node = nodeIndex < 0 ? null : workflow.steps[nodeIndex];
          const title = node ? displayStepTitle(node, language) : device?.step_title || device?.step_id;
          return <div key={key} className="min-w-0 rounded-lg border border-[#E0D0B4] bg-stone-50 p-3 text-xs">
            <dt className="font-semibold text-stone-600">
              {workflowDeviceLabel(key, language, device?.robot_id)}
            </dt>
            {device?.workflow_id ? <dd className="mt-1 space-y-1">
              <p className="break-words font-bold text-stone-900">{device.workflow_name || device.workflow_id}</p>
              <p className="break-words text-emerald-800">
                {statusLabels[device.status]}
                {!workflow && !device.has_looping_route && Number.isInteger(device.step_index) && ` · ${vi ? 'Bước' : 'Step'} ${device.step_index + 1}`}
                {device.looping_route_active ? (vi ? ' · Tuyến lặp vô hạn' : ' · Continuous route') : !workflow && device.step_title && ` · ${device.step_title}`}
              </p>
              {workflow && title && device.status !== 'PENDING' && (
                <p className="break-words font-semibold text-stone-900" role="status">
                  {nodeIndex >= 0 ? `${vi ? 'Bước' : 'Step'} ${nodeIndex + 1}` : (vi ? 'Node hiện tại' : 'Current node')} · {title}
                </p>
              )}
              {activityText && <p className="text-stone-700">{activityText}</p>}
              <div className="flex flex-wrap items-start gap-2 pt-1">
                {onViewWorkflow && (device.status === 'RUNNING' || device.status === 'CANCELLING') &&
                  <button type="button" onClick={() => onViewWorkflow(device.workflow_id)}
                  className="inline-flex items-center gap-1 rounded-md border border-[#D3BF9C] bg-white px-2 py-1 text-xs font-semibold text-stone-900">
                  <Eye className="h-3 w-3" aria-hidden="true" />{vi ? 'Xem workflow đang chạy' : 'View running workflow'}
                </button>}
                <WorkflowStopButton key={device.run_id || device.workflow_id} device={device} refresh={refresh} vi={vi}
                  currentRunOnly={Boolean(workflow && key === 'robot')} />
              </div>
            </dd> : <dd className="mt-1 text-stone-600">
              {workflow ? (vi ? 'Workflow này chưa chạy trên thiết bị.' : 'This workflow is not running on this device.')
                : device ? (vi ? 'Đang chờ workflow' : 'Waiting for workflow') : (vi ? emptyVi : emptyEn)}
            </dd>}
          </div>;
        })}
      </dl>}
  </>;
}

export function WorkflowCurrentStatus({ current, compact = false, workflowId, onViewWorkflow }) {
  const { language } = useLanguage();
  const vi = language === 'VI';
  const statusLabels = vi ? STATUS_LABELS.VI : STATUS_LABELS.EN;
  if (!current) return null;
  const { data, error, refresh } = current;

  if (compact) {
    const active = DEVICES.filter(([key]) => {
      const id = data?.[key]?.workflow_id;
      return id && (!workflowId || id === workflowId);
    });
    return <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-xs text-stone-700" aria-label={vi ? 'Trạng thái workflow' : 'Workflow status'}>
      {active.map(([key]) => {
        const device = data[key];
        return <div className="flex flex-wrap items-center gap-2" key={key}>
          <span>
            {workflowDeviceLabel(key, language, device?.robot_id)} · <strong>{device.workflow_name || device.workflow_id}</strong> · {statusLabels[device.status]}
            {device.looping_route_active ? (vi ? ' · Tuyến lặp vô hạn' : ' · Continuous route') : device.step_title && ` · ${device.step_title}`}
          </span>
          <WorkflowStopButton key={device.run_id || device.workflow_id} device={device} refresh={refresh} vi={vi} />
        </div>;
      })}
      <GuestScreenNotice data={data} vi={vi} workflowId={workflowId} />
      {error && <span role="status">{vi ? 'Chưa cập nhật được trạng thái.' : 'Could not refresh status.'} {error}</span>}
      {!error && active.length === 0 && <span>{data ? (vi ? 'Chưa có workflow đang chạy' : 'No workflow currently running') : (vi ? 'Đang tải trạng thái workflow…' : 'Loading workflow status…')}</span>}
    </div>;
  }

  return <section className="rounded-xl border border-[#D3BF9C] bg-white p-4" aria-labelledby="workflow-current-heading">
    <h3 id="workflow-current-heading" className="flex items-center gap-2 text-sm font-bold text-stone-900">
      <Activity className="h-4 w-4" />{vi ? 'Workflow hiện tại' : 'Current workflow'}
    </h3>
    {data && !error && !DEVICES.some(([key]) => data[key]?.workflow_id) &&
      <p className="mt-2 text-xs text-stone-600">{vi ? 'Chưa có workflow đang chạy.' : 'No workflow currently running.'}</p>}
    <WorkflowDeviceCards current={current} onViewWorkflow={onViewWorkflow} />
  </section>;
}
