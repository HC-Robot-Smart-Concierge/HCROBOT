import React, { useEffect, useRef, useState } from 'react';
import {
  Activity, ArrowDown, ArrowUp, Bookmark, Infinity as InfinityIcon, Link2, MapPin,
  MousePointer2, Pencil, Play, Plus, Repeat, Route, Ruler, Save, Square, Trash2, Unlink2, Workflow,
} from 'lucide-react';
import { fetchWorkflows, saveWorkflow, deleteWorkflow, bindWorkflowRoute, activatePhysicalWorkflow, executeWorkflow, saveWorkflowSchedule, setWorkflowActive } from '../../../services/workflowApi';
import { newMapRoute, routePoint, routeWorkflow, moveRoutePoint, physicalWorkflowLibrary, workflowUsesRoutes, workflowUsesVehicle, routeStepOnMap, routeBindingForMap, routeIsClosed, closeRoutePoints, routePointRole, physicalWorkflowForMap, unconfiguredRouteSteps } from '../../../utils/physicalMapRoute';
import { executionConfig, executionError, robotScheduleCoverage } from '../../../utils/workflowExecution';
import { PhysicalMapWorkflowRunControls } from './PhysicalMapWorkflowRunControls';
import { PhysicalMapBatterySimulator } from './PhysicalMapBatterySimulator';
import { PhysicalMapRunDetail } from './PhysicalMapRunDetail';
import { PhysicalWorkflowPicker, routeStepLabel } from './PhysicalWorkflowPicker';
import { WorkflowConnection } from './RobotConnection';
import { WorkflowPreflight } from './WorkflowPreflight';
import { useLanguage } from '../../../context/LanguageContext';
import { useAppDialog } from '../../../context/AppDialogContext';
import './physical-workflow.css';

export function PhysicalMapRoutePlanner({ active = true, mapId, robotId = '', endpoints, draft, onDraftChange, onPickPoints, validatePoint, validateLeg, routeIssue = '',
  selectedPointId, onSelectPoint, onDeletePoint, onPointKeyDown, binding, onBindingChange, unsavedEndpoints = false,
  editingLocked = false, lockMessage, onRunStarted, currentRunStatus, initialWorkflows = [], connection,
  onPiRoute, onPiStop, piEndpointOnly = false, piLock = '', piStatus = '', interruptedPi, mapIssue = '' }) {
  const { language } = useLanguage();
  const vi = language === 'VI';
  const askDialog = useAppDialog();
  const [pane, setPane] = useState(null);
  const [changing, setChanging] = useState(false);
  const [loading, setLoading] = useState(!initialWorkflows.length);
  const [loadError, setLoadError] = useState('');
  const [retry, setRetry] = useState(0);
  const [allRoutes, setAllRoutes] = useState(() => initialWorkflows.filter((wf) => wf.execution_config?.route));
  const routes = allRoutes.filter((item) => item.execution_config.route.map_id === mapId);
  const [workflows, setWorkflows] = useState(() => physicalWorkflowLibrary(initialWorkflows));
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const routeFeedback = useRef(null);
  useEffect(() => {
    if (message) routeFeedback.current?.scrollIntoView?.({ block: 'nearest' });
  }, [message]);
  const [runMessage, setRunMessage] = useState('');
  const [selectedEndpoint, setSelectedEndpoint] = useState('');
  const [editedRepeatCount, setEditedRepeatCount] = useState(null);
  const [editedForever, setEditedForever] = useState(null);
  const [piLaps, setPiLaps] = useState(1);
  useEffect(() => {
    setPiLaps(interruptedPi?.target?.route_id === draft?.id ? interruptedPi?.target?.repeat_count || 1 : 1);
  }, [draft?.id, mapId, robotId, interruptedPi?.mission_id]);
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

  const runAction = async (activate, resumeFrom, revision) => {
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
      if (latestScreenOnly !== isScreenWorkflow) throw new Error('Loại workflow đã thay đổi. Hãy kiểm tra lại.');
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
          throw new Error('Robot đã thay đổi. Kiểm tra lại cấu hình trước khi chạy.');
        }
        if (editingLockedRef.current || activeMap.current !== mapId) return;
        const result = await executeWorkflow(latest.id, { robot_id: targetRobotId, map_id: mapId, resume_from: resumeFrom, review_revision: revision });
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
    setPane(null);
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
      next.name = `${wf.name} · ${routeStepLabel(target.step, vi)} · ${mapId}`.slice(0, 150);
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
            ? 'Mở “Chạy & lịch” để bắt đầu.'
            : 'Bật workflow trên xe thật để chạy.';
        setMessage(`Đã gán tuyến cho bước “${routeStepLabel(selectedStep, vi)}”. ${next}`);
      } else setMessage(onPiRoute ? 'Đã lưu tuyến. Chọn số vòng để chạy trên Pi.' : 'Đã lưu tuyến. Chọn workflow và bước để gán tuyến.');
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
  const piIssue = piLock || mapIssue || routeIssue || (unsavedEndpoints ? 'Đợi lưu xong các điểm mốc.' : '')
    || (!draft?.id || !savedDraft || JSON.stringify(savedDraft.execution_config.route) !== JSON.stringify(draft.execution_config.route)
      ? 'Chọn tuyến đã lưu hoặc vẽ và lưu tuyến mới.' : '')
    || (!Number.isInteger(piLaps) || piLaps < 1 || piLaps > 100 ? 'Chọn từ 1 đến 100 vòng.' : '')
    || (!closed && piLaps > 1 ? 'Khép kín tuyến và lưu lại trước khi chạy nhiều vòng.' : '');

  const runPiRoute = async (resumeFrom) => {
    if (!onPiRoute || busy || editingLockedRef.current || piIssue) return;
    setBusy(true);
    setRunMessage('');
    try {
      await onPiRoute(savedDraft, piLaps, resumeFrom);
    } catch (err) {
      setRunMessage(err.message);
    } finally {
      setBusy(false);
    }
  };

  const activeRobotLabel = robotId || workflow?.execution_config?.robot_id || 'RC-001';

  const choosing = changing && !runningWorkflowId;
  const text = (vn, en) => vi ? vn : en;
  const standalone = !detailWorkflow && showRouteSetup;
  const showPiRun = Boolean(onPiRoute && showRouteSetup && draft);
  const interruptedRoute = onPiRoute && routes.find(r => r.id === interruptedPi?.target?.route_id);
  const views = [
    standalone && ['library', Workflow, text('Workflow', 'Workflows')],
    showRouteSetup && ['route', Route, standalone ? text('Tuyến riêng', 'Routes') : text('Gán tuyến', 'Routes')],
    showPiRun && ['pi', Play, text('Chạy trên Pi', 'Run on Pi')],
    showRunControls && ['run', Play, text('Chạy & lịch', 'Run & schedule')],
    detailWorkflow && ['monitor', Activity, text('Theo dõi', 'Monitor')],
  ].filter(Boolean);
  const view = views.some(([key]) => key === pane) ? pane : standalone && draft ? 'route' : views[0]?.[0];
  const viewButtons = views.length > 1 && (
    <div className="pm-wf-tabs" role="group" aria-label={text('Thao tác workflow', 'Workflow actions')}>
      {views.map(([key, Icon, label]) => (
        <button key={key} type="button" aria-pressed={key === view} onClick={() => setPane(key)}>
          <Icon size={15} />{label}
          {key === 'route' && hasChanges && <span className="pm-unsaved" aria-label={text('Chưa lưu', 'Unsaved')} />}
        </button>
      ))}
    </div>
  );

  const pickRoute = async (id) => {
    if (editingLockedRef.current) return;
    if (changedRoute && !(await askDialog(text('Bỏ thay đổi chưa lưu của tuyến hiện tại?', 'Discard unsaved route changes?'), { tone: 'warning' }))) return;
    if (editingLockedRef.current) return;
    onSelectPoint?.(null);
    setSelectedEndpoint('');
    onDraftChange(id ? JSON.parse(JSON.stringify(routes.find((wf) => wf.id === id))) : newMapRoute(mapId));
    setMessage('');
    setRunMessage('');
  };
  const drawTitle = text('Vẽ và chỉnh tuyến trên map', 'Draw and edit route on map');
  const saveTitle = selectedStep ? text('Lưu tuyến & gán vào bước', 'Save route and assign to step') : text('Lưu tuyến', 'Save route');
  const loopLabel = text('Lặp vô hạn tuyến này', 'Loop this route forever');
  const remaining = 2 - points.length;
  return <div className="pm-wf" hidden={!active}>
    {loadError && <div role="alert" className="pm-note pm-error">
      {loadError} <button type="button" onClick={() => setRetry((n) => n + 1)} className="underline">{text('Thử lại', 'Retry')}</button>
    </div>}
    {editingLocked && !runningWorkflowId && <p role="status" className="pm-note pm-warning">
      {lockMessage || text('Dừng workflow trước khi chỉnh tuyến.', 'Stop the workflow before editing the route.')}
    </p>}
    {onPiRoute && <div className="pm-pi-status">
      <div><strong>{text('Tự hành trên Pi', 'Onboard navigation')}</strong><p role="status">{piStatus}</p></div>
      <button type="button" className="pm-pi-stop" onClick={onPiStop}>
        <Square size={12} fill="currentColor" />{text('Dừng xe', 'Stop robot')}
      </button>
    </div>}
    {interruptedRoute && view !== 'pi' && <div className="pm-note pm-warning">
      <strong>{interruptedRoute.name}</strong> · {text('Tuyến bị gián đoạn', 'Interrupted route')}
      <button type="button" className="block underline" disabled={busy || locked} onClick={async () => {
        if (await selectStep(null) === false) return;
        onDraftChange(JSON.parse(JSON.stringify(interruptedRoute)));
        setPiLaps(interruptedPi.target.repeat_count);
        setChanging(false);
        setPane('pi');
      }}>{text('Xem mốc khôi phục', 'Review checkpoint')}</button>
    </div>}
    {standalone && viewButtons}
    <div hidden={standalone && view !== 'library'}>
      <PhysicalWorkflowPicker vi={vi} workflows={workflows} selected={detailWorkflow}
        running={Boolean(runningWorkflowId)} locked={busy || locked} loading={loading} loadError={loadError} routes={allRoutes}
        mapId={mapId} stepId={selectedStep?.step_id} onSelect={selectStep} changing={choosing}
        setChanging={setChanging} showSteps={view === 'route'}>
        {!standalone && viewButtons}
      </PhysicalWorkflowPicker>
    </div>
    {piEndpointOnly && <p role="status" className="pm-note">
      {text('Pi chỉ nhận điểm đến. Chọn điểm trên bản đồ rồi bấm Tới Đích.',
        'This Pi accepts single destinations only. Select a waypoint on the map and send the goal.')}
    </p>}
    {onPiRoute && workflow && !runningWorkflowId && !isScreenWorkflow && !showRouteSetup &&
      <p className="pm-note">{text('Chọn Đổi → Bỏ chọn → Tuyến riêng để chạy một tuyến trên Pi.',
        'Choose Change → Clear selection → Routes to run a standalone route on the Pi.')}</p>}
    {showRouteSetup && <section className="pm-route-editor" hidden={choosing || view !== 'route'}>
      <div className="pm-row">
        <h4>{text('Tuyến đường', 'Route')}</h4>
        {hasChanges && <span className="pm-dirty">{text('Chưa lưu', 'Unsaved')}</span>}
      </div>
      <div className="pm-field-row pm-select-row">
        <Bookmark size={15} aria-hidden="true" />
        <select aria-label={text('Tuyến đã lưu', 'Saved routes')} value={draft?.id || ''} disabled={busy || locked}
          onChange={(e) => pickRoute(e.target.value)}>
          <option value="" disabled>{routes.length ? text(`Chọn tuyến đã lưu (${routes.length})`, `Saved routes (${routes.length})`)
            : text('Chưa có tuyến đã lưu', 'No saved routes')}</option>
          {routes.map((wf) => <option value={wf.id} key={wf.id}>{wf.name}</option>)}
        </select>
        <button type="button" className="pm-outline" disabled={busy || locked} onClick={() => pickRoute('')}>
          <Plus size={15} />{text('Tạo mới', 'New route')}
        </button>
      </div>
      {draft && <fieldset disabled={busy || locked} className="pm-route-fields">
        <div className="pm-field-row">
          <label className="pm-route-name" title={text('Tên tuyến', 'Route name')}>
            <Pencil size={14} aria-hidden="true" />
            <input value={draft.name} title={draft.name} aria-label={text('Tên tuyến', 'Route name')}
              placeholder={text('Tên tuyến', 'Route name')} maxLength={150} onChange={(e) => update('name', e.target.value)} />
          </label>
          {draft.id && <button type="button" className="pm-remove" disabled={busy} onClick={remove}
            title={text('Xóa tuyến', 'Delete route')} aria-label={text('Xóa tuyến', 'Delete route')}><Trash2 size={15} /></button>}
        </div>
        <div className="pm-route-stats">
          <span><MapPin size={14} />{editablePoints.length} {text('điểm', 'points')}</span>
          <span><Ruler size={14} />{distance.toFixed(2)} m</span>
          <span>{closed ? <Repeat size={14} /> : <Route size={14} />}
            {closed ? text('Khép kín', 'Closed loop') : text('Tuyến mở', 'Open route')}</span>
        </div>
        <div className="pm-route-actions">
          <button type="button" title={drawTitle} aria-label={drawTitle} onClick={() => onPickPoints()}
            className={points.length < 2 ? 'pm-cta' : 'pm-outline'}>
            <MousePointer2 size={16} />{points.length ? text('Chỉnh trên bản đồ', 'Edit on map') : text('Vẽ trên bản đồ', 'Draw on map')}
          </button>
          <button type="button" title={saveTitle} aria-label={saveTitle}
            disabled={busy || points.length < 2 || Boolean(routeIssue)} onClick={save} className="pm-cta">
            <Save size={15} />{busy ? text('Đang xử lý…', 'Saving…') : selectedStep ? text('Lưu & gán', 'Save & assign') : saveTitle}
          </button>
        </div>
        {routeIssue ? <p role="alert" className="pm-note pm-error">{routeIssue}</p>
          : remaining > 0 && <p className="pm-hint">{vi
            ? `Thêm ${remaining} điểm ${points.length ? 'nữa ' : ''}trên bản đồ hoặc chọn điểm mốc bên dưới.`
            : `Add ${remaining} more point${remaining === 1 ? '' : 's'} on the map or select a waypoint below.`}</p>}
        {message && <p ref={routeFeedback} role="status" className="pm-note">{message}</p>}
        <div className="pm-route-options">
          {selectedStep && <>
            <label className="pm-laps">{text('Số vòng', 'Laps')}
              <input type="number" min="1" max="100" step="1" value={repeatCount} disabled={forever}
                onChange={(e) => setEditedRepeatCount(e.target.value === '' ? '' : Number(e.target.value))} />
            </label>
            <button type="button" className="pm-repeat" role="switch" aria-checked={forever} aria-label={loopLabel}
              title={text('Lặp đến khi dừng hoặc hết giờ đã đặt.', 'Repeat until stopped or until the scheduled end.')}
              onClick={() => setEditedForever(!forever)}>
              <InfinityIcon size={16} /><span>{text('Vô hạn', 'Forever')}</span>
            </button>
          </>}
          <button type="button" className="pm-link" disabled={!closed && (points.length < 2 || points.length >= 200)}
            onClick={toggleClosed} title={closed ? text('Mở tuyến', 'Open route') : text('Nối điểm cuối về điểm đầu', 'Return to the start point')}>
            {closed ? <Unlink2 size={14} /> : <Link2 size={14} />}
            {closed ? text('Mở tuyến', 'Open route') : text('Khép kín', 'Close loop')}
          </button>
        </div>
        <div className="pm-row">
          <h4>{text('Điểm trên tuyến', 'Route points')}</h4>
          {closed && <span>{text('Quay về điểm đầu', 'Returns to start')}</span>}
        </div>
        {!closed && <div className="pm-field-row pm-select-row">
          <MapPin size={15} aria-hidden="true" />
          <select aria-label={text('Thêm điểm mốc vào tuyến', 'Add waypoint to route')} value={selectedEndpoint}
            onChange={(e) => setSelectedEndpoint(e.target.value)}>
            <option value="">{text('Chọn điểm mốc…', 'Select waypoint…')}</option>
            {endpoints.map((ep) => <option key={ep.id} value={ep.id}>{ep.name}</option>)}
          </select>
          <button type="button" className="pm-outline" disabled={!selectedEndpoint || points.length >= 200} onClick={addEndpoint}>
            <Plus size={15} />{text('Thêm', 'Add')}
          </button>
        </div>}
        <ol className="pm-waypoints" onKeyDown={onPointKeyDown}>
          {points.map((point, index) => {
            const end = closed && index === points.length - 1;
            const number = end ? 1 : index + 1;
            const label = (point.name === 'Điểm trung gian' || point.name === 'Waypoint')
              ? `${text('Vị trí', 'Position')} ${number}` : point.name;
            return <li key={point.id} aria-current={selectedPointId === point.id}>
              <button type="button" className="pm-point" aria-pressed={selectedPointId === point.id}
                aria-label={vi ? `Chọn điểm ${number} · ${label}` : `Select point ${number} · ${label}`}
                onClick={() => onSelectPoint?.(points[number - 1].id)} onFocus={() => onSelectPoint?.(points[number - 1].id)}>
                <span className="pm-step-index">{number}</span>
                <span className="min-w-0">
                  <strong className="block truncate" title={label}>{label}</strong>
                  <span>{routePointRole(points, index, language)} · ({point.x.toFixed(2)}, {point.y.toFixed(2)})</span>
                </span>
              </button>
              {index > 0 && <button type="button" disabled={points.length >= 200} onClick={() => onPickPoints(index)}
                aria-label={vi ? `Chèn điểm giữa ${index} và ${number}` : `Insert between ${index} and ${number}`}
                title={vi ? `Chèn điểm trên chặng ${index}–${number}` : `Insert on leg ${index}–${number}`}><Plus size={15} /></button>}
              {!end && <>
                <button type="button" aria-label={vi ? `Đưa điểm ${number} lên` : `Move point ${number} up`} disabled={!index}
                  onClick={() => updatePoints(moveRoutePoint(editablePoints, index, -1))}><ArrowUp size={15} /></button>
                <button type="button" aria-label={vi ? `Đưa điểm ${number} xuống` : `Move point ${number} down`} disabled={index === editablePoints.length - 1}
                  onClick={() => updatePoints(moveRoutePoint(editablePoints, index, 1))}><ArrowDown size={15} /></button>
                <button type="button" className="pm-remove" aria-label={vi ? `Xóa điểm ${number}` : `Remove point ${number}`}
                  onClick={() => { onDeletePoint?.(point.id); setMessage(''); }}><Trash2 size={14} /></button>
              </>}
            </li>;
          })}
        </ol>
      </fieldset>}
      {!draft && message && <p role="status" className="pm-note">{message}</p>}
    </section>}
    {showPiRun && <section className="pm-pi-run" hidden={choosing || view !== 'pi'}>
      <h4>{savedDraft?.name || draft.name}</h4>
      <p className="pm-hint">{text('Pi chỉ chạy tuyến này, bỏ qua các bước khác trong workflow.',
        'The Pi runs this route only, skipping other workflow steps.')}</p>
      <div className="pm-field-row">
        <label className="pm-laps">{text('Số vòng', 'Laps')}
          <input type="number" min="1" max="100" step="1" value={piLaps} disabled={busy || locked}
            onChange={(e) => setPiLaps(e.target.value === '' ? '' : Number(e.target.value))} />
        </label>
      </div>
      {savedDraft && <WorkflowPreflight key={interruptedPi?.mission_id || 'new'} vi={vi} active={active && !choosing && view === 'pi'}
        task={{ robot_id: activeRobotLabel, map_id: mapId, route_id: savedDraft.id,
          route: savedDraft.execution_config.route, repeat_count: piLaps }}
        disabled={busy || locked} issue={piIssue}
        onStart={runPiRoute} label={text('Chạy tuyến trên Pi', 'Run route on Pi')} />}
      {!locked && piIssue && <p className="pm-note pm-warning">{piIssue}</p>}
      {runMessage && <p role="alert" className="pm-note pm-error">{runMessage}</p>}
    </section>}
    {!showRouteSetup && message && <p role="status" className="pm-note">{message}</p>}
    {showRunControls && <div hidden={choosing || view !== 'run'}>
      <PhysicalMapWorkflowRunControls workflow={workflow} robotId={activeRobotLabel}
        issue={runIssue || (!isScreenWorkflow && mapIssue)} needsSave={needsSave} busy={busy || locked} feedback={runMessage}
        preflight={!isScreenWorkflow && <WorkflowPreflight vi={vi} active={active && !choosing && view === 'run'}
          task={{ workflowId: workflow.id, robot_id: activeRobotLabel, map_id: mapId }}
          issue={runIssue || mapIssue || needsSave || awaitingRoutes} disabled={busy || locked}
          label={text('Bắt đầu workflow', 'Start workflow')} onStart={(resumeFrom, revision) => runAction(false, resumeFrom, revision)} />}
        awaitingRoutes={awaitingRoutes} screenOnly={isScreenWorkflow}
        scheduleCoverage={isScreenWorkflow ? null : robotScheduleCoverage(workflows, workflow.id, activeRobotLabel)}
        onActivate={() => runAction(true)} onStart={() => runAction(false)}
        onSaveSchedule={saveSchedule} onClearSchedule={clearSchedule} />
    </div>}
    {detailWorkflow && <div hidden={choosing || view !== 'monitor'} className="pm-monitor">
      {connection && <WorkflowConnection key={connection.robotId} connection={connection} vi={vi} />}
      <PhysicalMapRunDetail key={`${detailWorkflow.id}:${detailScreenOnly}`} workflow={detailWorkflow}
        current={currentRunStatus} screenOnly={detailScreenOnly} routes={allRoutes} waypoints={endpoints} />
    </div>}
    {active && !choosing && <PhysicalMapBatterySimulator workflow={workflow} />}
  </div>;
}
