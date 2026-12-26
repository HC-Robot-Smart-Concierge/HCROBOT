import React, { useEffect, useRef, useState } from 'react';
import { ArrowUp, ArrowDown, Plus, Save, Trash2, MousePointer2, Bot, Map as MapIcon } from 'lucide-react';
import { fetchWorkflows, saveWorkflow, deleteWorkflow, bindWorkflowRoute, activatePhysicalWorkflow, executeWorkflow, saveWorkflowSchedule, setWorkflowActive } from '../../../services/workflowApi';
import { newMapRoute, routePoint, routeWorkflow, moveRoutePoint, physicalWorkflowLibrary, workflowUsesRoutes, workflowUsesVehicle, routeStepOnMap, routeBindingForMap, routeIsClosed, closeRoutePoints, routePointRole, physicalWorkflowForMap, unconfiguredRouteSteps } from '../../../utils/physicalMapRoute';
import { executionConfig, executionError, robotScheduleCoverage } from '../../../utils/workflowExecution';
import { PhysicalMapWorkflowRunControls } from './PhysicalMapWorkflowRunControls';
import { PhysicalMapBatterySimulator } from './PhysicalMapBatterySimulator';
import { PhysicalMapRunDetail } from './PhysicalMapRunDetail';
import { PhysicalWorkflowPicker } from './PhysicalWorkflowPicker';
import { useLanguage } from '../../../context/LanguageContext';
import { useAppDialog } from '../../../context/AppDialogContext';

export function PhysicalMapRoutePlanner({ active = true, mapId, robotId = '', endpoints, draft, onDraftChange, onPickPoints, validatePoint, validateLeg, routeIssue = '',
  selectedPointId, onSelectPoint, onDeletePoint, onPointKeyDown, binding, onBindingChange, unsavedEndpoints = false,
  editingLocked = false, lockMessage, onRunStarted, currentRunStatus, initialWorkflows = [],
  onPiRoute, onPiStop, piEndpointOnly = false, piLock = '', piStatus = '' }) {
  const { language } = useLanguage();
  const vi = language === 'VI';
  const askDialog = useAppDialog();
  const [changing, setChanging] = useState(false);
  const [loading, setLoading] = useState(!initialWorkflows.length);
  const [loadError, setLoadError] = useState('');
  const [retry, setRetry] = useState(0);
  const [allRoutes, setAllRoutes] = useState(() => initialWorkflows.filter((wf) => wf.execution_config?.route));
  const routes = allRoutes.filter((item) => item.execution_config.route.map_id === mapId);
  const [workflows, setWorkflows] = useState(() => physicalWorkflowLibrary(initialWorkflows));
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [runMessage, setRunMessage] = useState('');
  const [selectedEndpoint, setSelectedEndpoint] = useState('');
  const [editedRepeatCount, setEditedRepeatCount] = useState(null);
  const [editedForever, setEditedForever] = useState(null);
  const [piLaps, setPiLaps] = useState(1);
  useEffect(() => { setPiLaps(1); }, [draft?.id, mapId, robotId]);
  const robotRun = currentRunStatus?.data?.robot;
  const screenRun = currentRunStatus?.data?.kiosk;
  const runningWorkflow = robotRun?.workflow_id ? robotRun : screenRun?.workflow_id ? screenRun : null;
  const runningWorkflowId = runningWorkflow?.workflow_id;
  const locked = editingLocked || Boolean(runningWorkflowId) || loading || Boolean(loadError);
  const activeMap = useRef(null);
  const editingLockedRef = useRef(locked);
  useEffect(() => { editingLockedRef.current = locked; }, [locked]);
  const points = draft?.execution_config?.route?.points || [];
  const closed = routeIsClosed(points);
  const editablePoints = closed ? points.slice(0, -1) : points;
  const selectedWorkflowId = runningWorkflowId || binding?.workflowId;
  const workflow = workflows.find((wf) => wf.id === selectedWorkflowId);
  const detailWorkflow = workflow || (runningWorkflow && {
    id: runningWorkflowId, name: runningWorkflow.workflow_name || runningWorkflowId,
  });
  const workflowHasRouteSteps = workflowUsesRoutes(workflow);
  const isScreenWorkflow = Boolean(workflow && !workflowUsesVehicle(workflow));
  const detailScreenOnly = runningWorkflowId ? !robotRun?.workflow_id : isScreenWorkflow;
  const showRouteSetup = !runningWorkflowId && (workflow ? workflowHasRouteSteps : Boolean(draft || onPiRoute));
  const awaitingRoutes = Boolean(workflow && unconfiguredRouteSteps(workflow, allRoutes, mapId).length);
  const routeSteps = (workflow?.steps || []).filter((step) => step.type === 'FOLLOW_ROUTE');
  const selectedStep = workflowHasRouteSteps ? routeSteps.find((step) => step.step_id === binding?.stepId) : null;
  const savedBinding = routeBindingForMap(selectedStep, allRoutes, mapId);
  const savedRepeatCount = savedBinding.repeat_count ?? 1;
  const repeatCount = editedRepeatCount ?? savedRepeatCount;
  const savedForever = savedBinding.repeat_forever === true;
  const forever = editedForever ?? savedForever;
  const savedDraft = routes.find((route) => route.id === draft?.id);
  const changedRoute = Boolean(draft && (draft.id
    ? !savedDraft || savedDraft.name !== draft.name || JSON.stringify(savedDraft.execution_config.route) !== JSON.stringify(draft.execution_config.route)
    : points.length > 0));
  const changedLaps = repeatCount !== savedRepeatCount || forever !== savedForever;
  const changedBinding = Boolean(selectedStep && draft?.id && draft.id !== savedBinding.route_id);
  const hasChanges = changedRoute || changedLaps || changedBinding;
  const needsSave = showRouteSetup && (!draft?.id || hasChanges);
  const distance = points.reduce((sum, point, i) => i
    ? sum + Math.hypot(point.x - points[i - 1].x, point.y - points[i - 1].y) : sum, 0);
  let runIssue = '';
  if (workflow && !runningWorkflowId) {
    if (isScreenWorkflow) {
      if (!(workflow.steps || []).length) runIssue = 'Workflow chưa có bước nào để chạy trên màn hình.';
      else {
        const err = executionError(workflow);
        if (err) runIssue = err;
      }
    } else {
      try { physicalWorkflowForMap(workflow, allRoutes, mapId); }
      catch (err) { runIssue = err.message; }
    }
  }
  if (showRouteSetup && routeIssue) runIssue = routeIssue;

  if (!isScreenWorkflow && unsavedEndpoints) runIssue = 'Điểm mốc trên map (trạm sạc, điểm đỗ) chưa lưu xong. Đợi một giây hoặc bấm Lưu rồi chạy lại.';

  const runAction = async (activate) => {
    if (busy || editingLockedRef.current || (!activate && (runIssue || awaitingRoutes))
      || (needsSave && !(activate && awaitingRoutes))) return;
    setBusy(true); setRunMessage('');
    try {
      // Use the latest saved workflow, including route bindings edited elsewhere.
      const list = await fetchWorkflows();
      setWorkflows(physicalWorkflowLibrary(list));
      const latestRoutes = list.filter((item) => item.execution_config?.route);
      setAllRoutes(latestRoutes);
      const latest = list.find((item) => item.id === workflow.id);
      if (!latest) throw new Error('Workflow không còn tồn tại.');
      if (editingLockedRef.current) return;
      if (activeMap.current !== mapId) return;
      const targetRobotId = robotId || latest.execution_config?.robot_id || 'RC-001';
      const latestScreenOnly = !workflowUsesVehicle(latest);
      if (latestScreenOnly) {
        if (activate) {
          const updated = await setWorkflowActive(latest.id, true);
          setWorkflows((previous) => previous.map((item) => item.id === updated.id ? updated : item));
          setRunMessage('Đã bật workflow trên màn hình robot. Bấm “Bắt đầu workflow” khi sẵn sàng.');
        } else {
          if (!latest.is_active) throw new Error('Bật workflow trước khi bắt đầu.');
          const result = await executeWorkflow(latest.id, { robot_id: targetRobotId, map_id: mapId });
          onRunStarted?.();
          setRunMessage(result.message || 'Đã gửi workflow lên màn hình robot.');
        }
        return;
      }
      const candidate = physicalWorkflowForMap(latest, latestRoutes, mapId,
        { allowPendingRoutes: activate });
      const candidateForRobot = {
        ...candidate,
        execution_config: { ...candidate.execution_config, robot_id: targetRobotId },
      };
      if (activate) {
        if (needsSave && !unconfiguredRouteSteps(latest, latestRoutes, mapId).length) throw new Error('Lưu gán tuyến đang chỉnh trước khi bật workflow.');
        const needsConfigUpdate = latest.execution_config?.execution_mode !== 'ROBOT'
          || (latest.execution_config?.robot_id || 'RC-001') !== targetRobotId;
        const updated = needsConfigUpdate
          ? await activatePhysicalWorkflow(candidateForRobot)
          : await setWorkflowActive(latest.id, true);
        setWorkflows((previous) => previous.map((item) => item.id === updated.id ? updated : item));
        setRunMessage(unconfiguredRouteSteps(updated, latestRoutes, mapId).length
          ? 'Đã bật workflow. Gán các tuyến còn thiếu trước khi chạy.'
          : `Đã bật workflow trên xe thật (${targetRobotId}). Bấm “Bắt đầu workflow” khi sẵn sàng.`);
      } else {
        if (!latest.is_active || latest.execution_config?.execution_mode !== 'ROBOT') throw new Error('Kích hoạt workflow trên xe thật trước khi bắt đầu.');
        if ((latest.execution_config?.robot_id || 'RC-001') !== targetRobotId) {
          const synced = await activatePhysicalWorkflow(candidateForRobot);
          setWorkflows((previous) => previous.map((item) => item.id === synced.id ? synced : item));
        }
        if (editingLockedRef.current || activeMap.current !== mapId) return;
        const result = await executeWorkflow(latest.id, { robot_id: targetRobotId, map_id: mapId });
        onRunStarted?.();
        setRunMessage(result.message || `Đã tạo lượt chạy workflow cho ${targetRobotId}.`);
      }
    } catch (err) { setRunMessage(err.message); }
    finally { setBusy(false); }
  };

  const updateScheduleConfig = async (applyUpdate) => {
    if (busy || editingLockedRef.current || !workflow) return;
    setBusy(true); setRunMessage('');
    try {
      const list = await fetchWorkflows();
      setWorkflows(physicalWorkflowLibrary(list));
      const latestRoutes = list.filter((item) => item.execution_config?.route);
      setAllRoutes(latestRoutes);
      const latest = list.find((item) => item.id === workflow.id);
      if (!latest) throw new Error('Workflow không còn tồn tại.');
      if (editingLockedRef.current || activeMap.current !== mapId) return;
      const targetRobotId = robotId || latest.execution_config?.robot_id || 'RC-001';
      const latestScreenOnly = !workflowUsesVehicle(latest);
      const { payload, message: doneMessage } = applyUpdate(latest, latestRoutes, targetRobotId, latestScreenOnly);
      const updated = await saveWorkflowSchedule(latest.id, payload);
      setWorkflows((previous) => previous.map((item) => item.id === updated.id ? updated : item));
      setRunMessage(doneMessage(updated));
    } catch (err) { setRunMessage(err.message); }
    finally { setBusy(false); }
  };

  const saveSchedule = (schedules) => updateScheduleConfig((latest, latestRoutes, targetRobotId, latestScreenOnly) => {
    if (!latestScreenOnly && needsSave && !unconfiguredRouteSteps(latest, latestRoutes, mapId).length) {
      throw new Error('Lưu gán tuyến đang chỉnh trước khi lưu lịch chạy.');
    }
    const nextConfig = {
      ...executionConfig(latest.execution_config),
      execution_mode: latestScreenOnly ? (latest.execution_config?.execution_mode || 'SCREEN') : 'ROBOT',
      robot_id: targetRobotId,
      schedules,
    };
    const validation = executionError({ ...latest, trigger_type: 'SCHEDULE', execution_config: nextConfig }, { forSave: true });
    if (validation) throw new Error(validation);
    return {
      payload: { trigger_type: 'SCHEDULE', is_active: true, execution_config: nextConfig },
      message: (updated) => {
        if (latestScreenOnly) return 'Đã lưu lịch chạy trên màn hình robot.';
        return unconfiguredRouteSteps(updated, latestRoutes, mapId).length
          ? 'Đã lưu lịch chạy và bật workflow. Gán các tuyến còn thiếu để lịch tự chạy.'
          : `Đã lưu lịch chạy cho ${targetRobotId}.`;
      },
    };
  });

  const clearSchedule = () => updateScheduleConfig((latest) => ({
    payload: {
      trigger_type: 'MANUAL',
      is_active: latest.is_active,
      execution_config: { ...executionConfig(latest.execution_config), schedules: [] },
    },
    message: () => 'Đã bỏ lịch chạy tự động. Workflow chuyển sang chạy thủ công.',
  }));

  useEffect(() => {
    activeMap.current = mapId;
    setEditedRepeatCount(null); setEditedForever(null);
    return () => { activeMap.current = null; };
  }, [mapId]);

  useEffect(() => {
    if (!active) return;
    let current = true;
    setLoading(true);
    setLoadError('');
    fetchWorkflows().then((list) => {
      if (current) {
        setAllRoutes(list.filter((wf) => wf.execution_config?.route));
        setWorkflows(physicalWorkflowLibrary(list));
      }
    }).catch((err) => { if (current) setLoadError(err.message); })
      .finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, [mapId, runningWorkflowId, active, retry]);

  const selectStep = async (wf, stepId) => {
    if (editingLockedRef.current) return false;
    if (hasChanges && !(await askDialog(vi ? 'Bỏ các thay đổi chưa lưu của tuyến hiện tại?' : 'Discard unsaved changes to this route?', { tone: 'warning' }))) return false;
    if (editingLockedRef.current) return false;
    onSelectPoint?.(null);
    setSelectedEndpoint('');
    setEditedRepeatCount(null); setEditedForever(null);
    if (!wf) {
      onBindingChange?.({ workflowId: '', stepId: '', expectedRouteId: null });
      onDraftChange?.(null);
      setMessage(''); setRunMessage(''); return;
    }
    if (!workflowUsesRoutes(wf) || !stepId) {
      onBindingChange?.({ workflowId: wf.id, stepId: '', expectedRouteId: null });
      onDraftChange?.(null);
      setMessage(''); setRunMessage(''); return;
    }
    const target = routeStepOnMap(wf, stepId, allRoutes, mapId);
    onBindingChange?.({ workflowId: wf.id, stepId, expectedRouteId: target.binding.route_id || null });
    if (target.route) onDraftChange(JSON.parse(JSON.stringify(target.route)));
    else {
      const next = newMapRoute(mapId);
      next.name = `${wf.name} · ${target.step.title || 'Đi theo tuyến'} · ${mapId}`.slice(0, 150);
      onDraftChange(next);
    }
    setMessage(''); setRunMessage('');
  };

  const update = (key, value) => onDraftChange((previous) => ({ ...previous, [key]: value }));
  const updatePoints = (next) => {
    onDraftChange((previous) => ({
      ...previous,
      execution_config: {
        ...previous.execution_config, route: {
          ...previous.execution_config.route,
          points: closed ? closeRoutePoints(next) : next
        }
      },
    }));
    setMessage('');
  };
  const toggleClosed = () => {
    try {
      const next = closed ? points.slice(0, -1) : closeRoutePoints(points);
      onDraftChange((previous) => ({
        ...previous, execution_config: {
          ...previous.execution_config,
          route: { ...previous.execution_config.route, points: next }
        }
      }));
      setMessage(routeIsClosed(next) ? 'Đã khép kín tuyến, chặng cuối quay về điểm đầu.' : 'Tuyến mở: chọn thêm điểm hoặc lưu với điểm cuối hiện tại.');
    } catch (err) { setMessage(err.message); }
  };
  const addEndpoint = () => {
    const ep = endpoints.find((item) => item.id === selectedEndpoint);
    if (!ep) return;
    const issue = validatePoint(ep);
    if (issue) { setMessage(issue); return; }
    updatePoints([...points, routePoint(ep.x, ep.y, ep)]);
  };
  const save = async () => {
    if (editingLockedRef.current) return;
    setBusy(true); setMessage(''); setRunMessage('');
    let savedRoute = null;
    try {
      const payload = routeWorkflow({ ...draft, trigger_type: 'MANUAL' });
      if (payload.execution_config.route.map_id !== mapId) throw new Error('Tuyến đang sửa thuộc map khác. Tạo hoặc chọn tuyến trên map hiện tại.');
      if (binding?.workflowId && (!workflow || !selectedStep)) throw new Error('Chọn lại workflow và bước cần cấu hình.');
      if (selectedStep && !forever && (!Number.isInteger(repeatCount) || repeatCount < 1 || repeatCount > 100)) {
        throw new Error('Số vòng của tuyến phải từ 1 đến 100.');
      }
      const invalid = routeIssue || points.map((point) => validatePoint(point)).find(Boolean)
        || points.slice(1).map((point, index) => validateLeg?.(points[index], point)).find(Boolean);
      if (invalid) throw new Error(`Chưa lưu được tuyến. ${invalid}`);
      if (selectedStep && (forever || repeatCount > 1) && !closed) {
        const error = validateLeg?.(points.at(-1), points[0]);
        if (error) throw new Error(`Chặng quay về điểm đầu khi lặp · ${error}`);
      }
      const saved = await saveWorkflow(payload);
      savedRoute = saved;
      if (activeMap.current === mapId) onDraftChange(saved);
      setAllRoutes((list) => [...list.filter((wf) => wf.id !== saved.id), saved]);
      if (workflow && selectedStep) {
        const expectedRouteId = Object.prototype.hasOwnProperty.call(binding || {}, 'expectedRouteId')
          ? binding.expectedRouteId : savedBinding.route_id;
        const updated = await bindWorkflowRoute(workflow.id, selectedStep.step_id, saved, expectedRouteId,
          forever || repeatCount === savedRepeatCount ? undefined : repeatCount,
          forever === savedForever ? undefined : forever);
        setWorkflows((list) => list.map((wf) => wf.id === updated.id ? updated : wf));
        setEditedRepeatCount(null); setEditedForever(null);
        if (activeMap.current === mapId) onBindingChange?.({ ...binding, expectedRouteId: saved.id });
        const next = onPiRoute ? 'Có thể chạy riêng tuyến này trên Pi.'
          : unconfiguredRouteSteps(updated, [...allRoutes, saved], mapId).length
          ? 'Gán các tuyến còn thiếu trước khi chạy.'
          : updated.is_active && updated.execution_config?.execution_mode === 'ROBOT'
            ? 'Bấm “Bắt đầu workflow” bên dưới để chạy.'
            : 'Bật workflow trên xe thật để chạy.';
        setMessage(`Đã lưu và gán tuyến cho “${updated.name}” → “${selectedStep.title}”. ${next}`);
      } else setMessage(onPiRoute ? 'Đã lưu tuyến. Chọn số vòng để chạy trên Pi.' : 'Đã lưu tuyến. Chọn workflow và bước ở trên để gán tuyến.');
    } catch (err) { setMessage(savedRoute ? `Đã lưu tuyến nhưng chưa gán vào workflow: ${err.message}` : err.message); }
    finally { setBusy(false); }
  };
  const remove = async () => {
    if (editingLockedRef.current || !draft?.id || !(await askDialog(vi ? `Xóa tuyến “${draft.name}” khỏi thư viện?` : `Delete route "${draft.name}" from the library?`, { tone: 'delete' }))) return;
    if (editingLockedRef.current) return;
    setBusy(true);
    try {
      await deleteWorkflow(draft.id);
      setAllRoutes((list) => list.filter((wf) => wf.id !== draft.id));
      if (activeMap.current === mapId) onDraftChange(null);
      setMessage('Đã xóa tuyến.');
    } catch (err) { setMessage(err.message); }
    finally { setBusy(false); }
  };

  const showRunControls = Boolean(!runningWorkflowId && workflow && (!workflowHasRouteSteps || selectedStep)
    && ((!piEndpointOnly && !onPiRoute) || isScreenWorkflow));
  const piIssue = piLock || routeIssue || (unsavedEndpoints ? 'Đợi lưu xong các điểm mốc.' : '')
    || (!draft?.id || !savedDraft || JSON.stringify(savedDraft.execution_config.route) !== JSON.stringify(draft.execution_config.route)
      ? 'Chọn tuyến đã lưu hoặc vẽ và lưu tuyến mới.' : '')
    || (!Number.isInteger(piLaps) || piLaps < 1 || piLaps > 100 ? 'Chọn từ 1 đến 100 vòng.' : '')
    || (!closed && piLaps > 1 ? 'Khép kín tuyến và lưu lại trước khi chạy nhiều vòng.' : '');

  const runPiRoute = async () => {
    if (!onPiRoute || busy || editingLockedRef.current || piIssue) return;
    setBusy(true);
    setMessage('');
    try {
      await onPiRoute(savedDraft, piLaps);
    } catch (err) {
      setMessage(err.message);
    } finally {
      setBusy(false);
    }
  };

  const activeRobotLabel = robotId || workflow?.execution_config?.robot_id || 'RC-001';

  if (!active) return null;
  const choosing = changing && !runningWorkflowId;
  return <div className="space-y-4 text-xs">
    <div className="flex items-center gap-2 rounded-lg bg-[#f5f0e6] px-3 py-2 text-xs text-stone-700">
      <MapIcon size={14} className="shrink-0" /><strong className="min-w-0 flex-1 truncate" title={mapId}>{mapId}</strong>
      <Bot size={15} className="shrink-0" /><strong className="max-w-[40%] truncate">{activeRobotLabel}</strong>
    </div>
    {loadError && <div role="alert" className="rounded-lg bg-rose-50 p-3 text-rose-800">
      {loadError} <button type="button" onClick={() => setRetry((n) => n + 1)} className="font-semibold underline">{vi ? 'Thử lại' : 'Retry'}</button>
    </div>}
    {editingLocked && !runningWorkflowId && <p role="status" className="rounded-lg bg-amber-50 p-2 text-amber-900">{lockMessage || (vi ? 'Dừng workflow trước khi chỉnh tuyến.' : 'Stop the workflow before editing the route.')}</p>}
    <PhysicalWorkflowPicker vi={vi} workflows={workflows} selected={detailWorkflow}
      running={Boolean(runningWorkflowId)} locked={busy || locked} loading={loading} routes={allRoutes}
      mapId={mapId} stepId={selectedStep?.step_id} onSelect={selectStep} changing={choosing} setChanging={setChanging} />
    {piEndpointOnly && <p role="status" className="rounded-lg bg-[#f5f0e6] p-3 text-stone-700">
      {vi ? 'Pi chỉ nhận điểm đến. Chọn điểm trên bản đồ rồi bấm Tới Đích.'
        : 'This Pi accepts single destinations only. Select a waypoint on the map and send the goal.'}
    </p>}
    {onPiRoute && <div className="space-y-2 rounded-xl border border-[#D3BF9C] bg-white p-3 text-[#252823]">
      <div className="flex items-center justify-between gap-2">
        <strong>{vi ? 'Tự hành trên Pi' : 'Onboard navigation'}</strong>
        <button type="button" onClick={onPiStop} className="rounded-lg bg-rose-700 px-3 py-1.5 font-bold text-white">
          {vi ? 'Dừng xe' : 'Stop robot'}
        </button>
      </div>
      <p role="status">{piStatus}</p>
      {workflow && !runningWorkflowId && !isScreenWorkflow && !showRouteSetup && <p className="text-[#4E4A42]">
        {vi ? 'Chế độ Pi hỗ trợ tuyến riêng. Bỏ chọn workflow để mở danh sách tuyến.' :
          'Clear the workflow selection to open standalone routes on the Pi.'}
      </p>}
      {showRouteSetup && <p className="text-[#4E4A42]">{vi
        ? 'Pi chỉ chạy tuyến đã chọn. Các bước khác trong workflow sẽ không chạy.'
        : 'Only the selected route runs on the Pi. Other workflow steps are skipped.'}</p>}
      {showRouteSetup && !choosing && draft && <div className="flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-1">{vi ? 'Số vòng trên Pi' : 'Pi laps'}
          <input type="number" min="1" max="100" step="1" value={piLaps} disabled={busy || locked}
            onChange={(e) => setPiLaps(e.target.value === '' ? '' : Number(e.target.value))}
            className="w-16 rounded border border-[#D3BF9C] px-2 py-1.5" />
        </label>
        <button type="button" onClick={runPiRoute} disabled={busy || locked || Boolean(piIssue)}
          className="flex-1 rounded-lg bg-[#286342] px-3 py-2 font-bold text-white disabled:opacity-40">
          {vi ? 'Chạy tuyến trên Pi' : 'Run route on Pi'}
        </button>
      </div>}
      {showRouteSetup && !locked && piIssue && <p className="text-amber-800">{piIssue}</p>}
    </div>}
    {!choosing && <>
    {showRouteSetup && <details key={selectedStep?.step_id} className="rounded-xl border border-[#dfd7c9] bg-[#faf7ef] p-3"
      open={needsSave || Boolean(routeIssue)}>
      <summary className="cursor-pointer text-[13px] font-bold">
        {vi ? 'Thiết lập tuyến' : 'Route setup'}
        <span className="ml-2 text-xs font-medium text-stone-600">{editablePoints.length} {vi ? 'điểm' : 'points'} · {distance.toFixed(2)} m</span>
        {hasChanges && <span className="mt-1 block text-[11px] text-amber-800">{vi ? 'Có thay đổi chưa lưu' : 'Unsaved changes'}</span>}
        {!needsSave && draft?.name && <span className="mt-1 block truncate text-xs font-medium text-[#155f55]">{draft.name}</span>}
      </summary>
      <div className="mt-3 space-y-3">
      <div className="flex gap-2">
        <select aria-label={vi ? 'Tuyến đã lưu' : 'Saved routes'} value={draft?.id || ''} disabled={busy || locked} onChange={async (e) => {
          const nextId = e.target.value;
          if (editingLockedRef.current) return;
          if (changedRoute && !(await askDialog(vi ? 'Mở tuyến khác? Thay đổi chưa lưu của tuyến hiện tại sẽ bị bỏ.' : 'Open another route? Unsaved changes will be discarded.', { tone: 'warning' }))) return;
          if (editingLockedRef.current) return;
          onSelectPoint?.(null);
          onDraftChange(nextId ? JSON.parse(JSON.stringify(routes.find((wf) => wf.id === nextId))) : null);
          setMessage('');
        }} className="min-w-0 flex-1 rounded-lg border border-[#D3BF9C] bg-white p-2 text-[#252823]">
          <option value="">{vi ? `Chọn tuyến đã lưu (${routes.length})` : `Select saved route (${routes.length})`}</option>
          {routes.map((wf) => <option value={wf.id} key={wf.id}>{wf.name}</option>)}
        </select>
        <button type="button" disabled={busy || locked} onClick={async () => {
          if (editingLockedRef.current) return;
          if (changedRoute && !(await askDialog(vi ? 'Tạo tuyến mới? Thay đổi chưa lưu của tuyến hiện tại sẽ bị bỏ.' : 'Create a new route? Unsaved changes will be discarded.', { tone: 'warning' }))) return;
          if (editingLockedRef.current) return;
          onSelectPoint?.(null);
          onDraftChange(newMapRoute(mapId)); setMessage('');
        }} className="flex items-center gap-1 px-3 py-2 rounded-lg border border-[#cbbfa9] bg-white text-[#155f55] hover:bg-[#f4eee3] font-bold cursor-pointer"><Plus className="w-3 h-3" />{vi ? 'Tạo tuyến' : 'New route'}</button>
      </div>
      {draft && <fieldset disabled={busy || locked} className="min-w-0 space-y-3">
      <label className="block space-y-1"><span className="font-bold">{vi ? 'Tên tuyến' : 'Route name'}</span><input value={draft.name} maxLength={150} onChange={(e) => update('name', e.target.value)} className="w-full rounded-lg border border-[#D3BF9C] bg-white px-3 py-2 text-[#252823]" /></label>
      <button type="button" onClick={() => onPickPoints()} className="pm-cta w-full flex items-center justify-center gap-2 rounded-lg py-2.5 font-bold"><MousePointer2 className="w-4 h-4" />{vi ? 'Vẽ và chỉnh tuyến trên map' : 'Draw & edit route on map'}</button>
      {points.length < 2 && <p className="text-xs font-medium text-stone-600">{vi ? 'Chọn ít nhất 2 điểm để lưu tuyến.' : 'Select at least 2 points to save.'}</p>}
      {routeIssue && <p role="alert" className="rounded-lg bg-rose-50 p-2 text-rose-800">{routeIssue}</p>}
      {message && <p role="status" className="rounded-lg border border-[#D3BF9C] bg-white p-2 text-[#252823]">{message}</p>}
      <div className="flex gap-2"><button type="button" disabled={busy || points.length < 2 || Boolean(routeIssue)} onClick={save} className="pm-cta flex-1 flex items-center justify-center gap-2 py-2.5 rounded-lg font-bold"><Save className="w-4 h-4" />{busy ? (vi ? 'Đang xử lý…' : 'Saving…') : selectedStep ? (vi ? 'Lưu tuyến & gán vào bước' : 'Save route & assign to step') : (vi ? 'Lưu tuyến' : 'Save route')}</button>{draft.id && <button type="button" disabled={busy} onClick={remove} aria-label={vi ? 'Xóa tuyến' : 'Delete route'} className="px-3 rounded-lg border border-[#E7C2BE] bg-[#FBEAE8] text-[#9B3B34] hover:bg-[#F5D6D2]"><Trash2 className="w-4 h-4" /></button>}</div>
      <p className="text-[#4E4A42] text-[11px]">{vi ? 'Bấm cạnh để chèn điểm, kéo điểm để dời, nhấn Delete để xóa, hoặc bấm lại điểm đầu để khép kín.' : 'Click an edge to insert a point, drag to move, press Delete to remove, or click the start point to close the loop.'}</p>
      <div className="flex items-center justify-between gap-2 rounded-lg border border-[#D3BF9C] bg-white p-2">
        <span className={closed ? 'text-[#252823] font-bold' : 'text-[#4E4A42]'}>{closed ? (vi ? 'Tuyến khép kín · quay về điểm đầu' : 'Closed loop · returns to start') : (vi ? 'Tuyến mở' : 'Open route')}</span>
        <button type="button" disabled={!closed && (points.length < 2 || points.length >= 200)} onClick={toggleClosed} className="rounded border border-[#9E8055] px-2 py-1 text-[#252823] hover:bg-[#F2ECE1] disabled:opacity-40">{closed ? (vi ? 'Mở tuyến' : 'Open route') : (vi ? 'Khép kín tuyến' : 'Close loop')}</button>
      </div>
      {selectedStep && <label className="flex items-center justify-between gap-2 rounded-lg border border-[#D3BF9C] bg-white p-2 text-[#252823]">
        <span className="font-bold">{vi ? 'Số vòng của bước này' : 'Laps for this step'}</span>
        <input type="number" min="1" max="100" step="1" value={repeatCount} disabled={forever}
          onChange={(e) => setEditedRepeatCount(e.target.value === '' ? '' : Number(e.target.value))}
          className="w-20 rounded border border-[#D3BF9C] bg-[#FAF6EB] px-2 py-1 text-[#252823] disabled:opacity-40" />
      </label>}
      {selectedStep && <label className="flex items-center justify-between gap-2 rounded-lg border border-[#D3BF9C] bg-white p-2 text-[#252823] cursor-pointer">
        <span><span className="block font-bold">{vi ? 'Lặp vô hạn' : 'Loop forever'}</span><span className="block text-[#4E4A42] text-[11px]">{vi ? 'Lặp đến khi dừng workflow hoặc đến giờ kết thúc đã đặt.' : 'Loops until the run is stopped or reaches its scheduled end time.'}</span></span>
        <input type="checkbox" role="switch" aria-label={vi ? 'Lặp vô hạn tuyến này' : 'Loop this route forever'} checked={forever}
          onChange={(e) => setEditedForever(e.target.checked)} className="w-5 h-5 accent-[#252823]" />
      </label>}
      <div className="flex gap-2"><select disabled={closed} aria-label={vi ? 'Thêm điểm mốc vào tuyến' : 'Add waypoint to route'} value={selectedEndpoint} onChange={(e) => setSelectedEndpoint(e.target.value)} className="min-w-0 flex-1 p-2 rounded-lg bg-white border border-[#D3BF9C] text-[#252823]"><option value="">{vi ? 'Chọn điểm mốc…' : 'Select waypoint…'}</option>{endpoints.map((ep) => <option key={ep.id} value={ep.id}>{ep.name}</option>)}</select><button type="button" disabled={closed || !selectedEndpoint || points.length >= 200} onClick={addEndpoint} className="px-3 rounded-lg border border-[#D3BF9C] bg-white text-[#252823] hover:bg-[#F2ECE1] disabled:opacity-40 font-semibold cursor-pointer">{vi ? 'Thêm' : 'Add'}</button></div>
      <ol className="pm-waypoints space-y-1.5 max-h-60 overflow-y-auto" onKeyDown={onPointKeyDown}>
        {points.map((point, index) => <li key={point.id} aria-current={selectedPointId === point.id} className="flex items-center gap-1 rounded-lg border border-[#ded7cb] p-1.5 bg-white">
          {closed && index === points.length - 1
            ? <span className="bg-[#155f55] text-white rounded-full w-5 h-5 flex items-center justify-center shrink-0 font-bold">1</span>
            : <button type="button" aria-label={`Chọn điểm ${index + 1}`} aria-pressed={selectedPointId === point.id}
              onClick={() => onSelectPoint?.(point.id)} onFocus={() => onSelectPoint?.(point.id)}
              className="bg-[#155f55] text-white rounded-full w-5 h-5 flex items-center justify-center shrink-0 font-bold aria-pressed:ring-2 aria-pressed:ring-[#6F675B]">{index + 1}</button>}
          <div className="min-w-0 flex-1"><p className={`text-[10px] font-bold ${index === 0 ? 'text-[#2B6B46]' : index === points.length - 1 ? 'text-[#9B3B34]' : 'text-[#355280]'}`}>{routePointRole(points, index, language)}</p><p className="truncate font-bold text-[#252823]">{(point.name === 'Điểm trung gian' || point.name === 'Waypoint') ? `${vi ? 'Vị trí' : 'Position'} ${closed && index === points.length - 1 ? 1 : index + 1}` : point.name}</p><p className="text-[10px] text-[#4E4A42] font-mono">({point.x.toFixed(2)}, {point.y.toFixed(2)}) m</p></div>
          {index > 0 && <button type="button" disabled={points.length >= 200} onClick={() => onPickPoints(index)}
            aria-label={`Chèn điểm giữa ${index} và ${closed && index === points.length - 1 ? 1 : index + 1}`}
            title={`Chèn điểm trên chặng ${index}–${closed && index === points.length - 1 ? 1 : index + 1}`}
            className="rounded p-1 text-[#355280] hover:bg-[#EAEFF8] disabled:opacity-40"><Plus className="h-3.5 w-3.5" /></button>}
          {!(closed && index === points.length - 1) && <>
            <button type="button" aria-label={`Đưa điểm ${index + 1} lên`} disabled={!index} onClick={() => updatePoints(moveRoutePoint(editablePoints, index, -1))} className="text-[#252823] disabled:opacity-20"><ArrowUp className="w-3.5 h-3.5" /></button>
            <button type="button" aria-label={`Đưa điểm ${index + 1} xuống`} disabled={index === editablePoints.length - 1} onClick={() => updatePoints(moveRoutePoint(editablePoints, index, 1))} className="text-[#252823] disabled:opacity-20"><ArrowDown className="w-3.5 h-3.5" /></button>
            <button type="button" aria-label={`Xóa điểm ${index + 1}`} onClick={() => { onDeletePoint?.(point.id); setMessage(''); }}><Trash2 className="w-3.5 h-3.5 text-[#9B3B34]" /></button>
          </>}
        </li>)}
      </ol>
      </fieldset>}
      {!draft && message && <p role="status" className="rounded-lg border border-[#D3BF9C] bg-white p-2 text-[#252823]">{message}</p>}
      </div>
    </details>}
    {!showRouteSetup && message && <p role="status" className="rounded-lg border border-[#D3BF9C] bg-white p-2 text-[#252823]">{message}</p>}
    {showRunControls && <PhysicalMapWorkflowRunControls workflow={workflow} robotId={activeRobotLabel}
      issue={runIssue} needsSave={needsSave} busy={busy || locked} feedback={runMessage}
      awaitingRoutes={awaitingRoutes} screenOnly={isScreenWorkflow}
      scheduleCoverage={isScreenWorkflow ? null : robotScheduleCoverage(workflows, workflow.id, activeRobotLabel)}
      onActivate={() => runAction(true)} onStart={() => runAction(false)}
      onSaveSchedule={saveSchedule} onClearSchedule={clearSchedule} />}
    {detailWorkflow && <PhysicalMapRunDetail key={`${detailWorkflow.id}:${detailScreenOnly}`} workflow={detailWorkflow}
      current={currentRunStatus} screenOnly={detailScreenOnly} routes={allRoutes} waypoints={endpoints} />}
    <PhysicalMapBatterySimulator workflow={workflow} />
    </>}
  </div>;
}
