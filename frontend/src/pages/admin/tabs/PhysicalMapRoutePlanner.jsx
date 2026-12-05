import React, { useEffect, useRef, useState } from 'react';
import { useAppDialog } from '../../../context/AppDialogContext';
import { ArrowUp, ArrowDown, Plus, Save, Trash2, MousePointer2 } from 'lucide-react';
import { fetchWorkflows, saveWorkflow, deleteWorkflow, bindWorkflowRoute, activatePhysicalWorkflow, executeWorkflow, setWorkflowActive } from '../../../services/workflowApi';
import { newMapRoute, routePoint, routeWorkflow, moveRoutePoint, workflowRouteTargets, routeStepOnMap, routeBindingForMap, routeIsClosed, closeRoutePoints, routePointRole, physicalWorkflowForMap, unconfiguredRouteSteps } from '../../../utils/physicalMapRoute';
import { PhysicalMapWorkflowRunControls } from './PhysicalMapWorkflowRunControls';
import { PhysicalMapBatterySimulator } from './PhysicalMapBatterySimulator';
import { WorkflowRunsPanel } from './workflow/WorkflowRunsPanel';

export function PhysicalMapRoutePlanner({ mapId, endpoints, draft, onDraftChange, onPickPoints, validatePoint, validateLeg, routeIssue = '',
  selectedPointId, onSelectPoint, onDeletePoint, onPointKeyDown, binding, onBindingChange, unsavedEndpoints = false,
  editingLocked = false, lockMessage = 'Dừng workflow trước khi chỉnh tuyến.', onRunStarted }) {
  const askDialog = useAppDialog();
  const [allRoutes, setAllRoutes] = useState([]);
  const routes = allRoutes.filter((item) => item.execution_config.route.map_id === mapId);
  const [workflows, setWorkflows] = useState([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [selectedEndpoint, setSelectedEndpoint] = useState('');
  const [editedRepeatCount, setEditedRepeatCount] = useState(null);
  const [editedForever, setEditedForever] = useState(null);
  const [startedRun, setStartedRun] = useState(null);
  const activeMap = useRef(null);
  const editingLockedRef = useRef(editingLocked);
  useEffect(() => { editingLockedRef.current = editingLocked; }, [editingLocked]);
  const points = draft?.execution_config?.route?.points || [];
  const closed = routeIsClosed(points);
  const editablePoints = closed ? points.slice(0, -1) : points;
  const workflow = workflows.find((wf) => wf.id === binding?.workflowId);
  const awaitingRoutes = Boolean(workflow && unconfiguredRouteSteps(workflow, allRoutes, mapId).length);
  const routeSteps = (workflow?.steps || []).filter((step) => step.type === 'FOLLOW_ROUTE');
  const selectedStep = routeSteps.find((step) => step.step_id === binding?.stepId);
  const savedBinding = routeBindingForMap(selectedStep, allRoutes, mapId);
  const savedRepeatCount = savedBinding.repeat_count ?? 1;
  const repeatCount = editedRepeatCount ?? savedRepeatCount;
  const savedForever = savedBinding.repeat_forever === true;
  const forever = editedForever ?? savedForever;
  const savedDraft = routes.find((route) => route.id === draft?.id);
  const needsSave = !draft?.id || savedBinding.route_id !== draft.id
    || JSON.stringify(savedDraft) !== JSON.stringify(draft) || repeatCount !== savedRepeatCount || forever !== savedForever;
  let runIssue = '';
  if (workflow) {
    try { physicalWorkflowForMap(workflow, allRoutes, mapId); }
    catch (err) { runIssue = err.message; }
  }
  if (routeIssue) runIssue = routeIssue;

  if (unsavedEndpoints) runIssue = 'Điểm mốc trên map (trạm sạc, điểm đỗ) chưa lưu xong. Đợi một giây hoặc bấm Lưu rồi chạy lại.';

  const runAction = async (activate) => {
    if (busy || editingLockedRef.current || (needsSave && !(activate && awaitingRoutes))) return;
    setBusy(true); setMessage('');
    try {
      // Use the latest saved workflow, including route bindings edited elsewhere.
      const list = await fetchWorkflows();
      setWorkflows(workflowRouteTargets(list));
      const latestRoutes = list.filter((item) => item.execution_config?.route);
      setAllRoutes(latestRoutes);
      const latest = list.find((item) => item.id === workflow.id);
      if (!latest) throw new Error('Workflow không còn tồn tại.');
      const candidate = physicalWorkflowForMap(latest, latestRoutes, mapId,
        { allowPendingRoutes: activate });
      if (editingLockedRef.current) return;
      if (activate) {
        if (needsSave && !unconfiguredRouteSteps(latest, latestRoutes, mapId).length) throw new Error('Lưu gán tuyến đang chỉnh trước khi bật workflow.');
        const updated = latest.execution_config?.execution_mode === 'ROBOT'
          ? await setWorkflowActive(latest.id, true)
          : await activatePhysicalWorkflow(candidate);
        setWorkflows((previous) => previous.map((item) => item.id === updated.id ? updated : item));
        setMessage(unconfiguredRouteSteps(updated, latestRoutes, mapId).length
          ? 'Đã bật workflow. Gán các tuyến còn thiếu trước khi chạy.'
          : 'Đã bật workflow trên xe thật. Bấm “Bắt đầu workflow” khi sẵn sàng.');
      } else {
        if (!latest.is_active || latest.execution_config?.execution_mode !== 'ROBOT') throw new Error('Kích hoạt workflow trên xe thật trước khi bắt đầu.');
        const result = await executeWorkflow(latest.id, { robot_id: latest.execution_config.robot_id || 'RC-001', map_id: mapId });
        if (result.run_id) setStartedRun({ workflowId: latest.id, runId: result.run_id });
        onRunStarted?.();
        setMessage(result.message || 'Đã tạo lượt chạy workflow.');
      }
    } catch (err) { setMessage(err.message); }
    finally { setBusy(false); }
  };

  useEffect(() => {
    let current = true;
    activeMap.current = mapId;
    setEditedRepeatCount(null); setEditedForever(null);
    fetchWorkflows().then((list) => {
      if (current) {
        setAllRoutes(list.filter((wf) => wf.execution_config?.route));
        setWorkflows(workflowRouteTargets(list));
      }
    }).catch((err) => { if (current) setMessage(err.message); });
    return () => { current = false; activeMap.current = null; };
  }, [mapId]);

  const selectStep = async (wf, stepId) => {
    if (editingLockedRef.current) return;
    if (draft && points.length && !(await askDialog('Đổi bước cần cấu hình? Thay đổi chưa lưu của tuyến hiện tại sẽ bị bỏ.', { tone: 'warning' }))) return;
    if (editingLockedRef.current) return;
    setEditedRepeatCount(null); setEditedForever(null);
    if (!wf || !stepId) {
      onBindingChange?.({ workflowId: '', stepId: '', expectedRouteId: null });
      setMessage(''); return;
    }
    const target = routeStepOnMap(wf, stepId, allRoutes, mapId);
    onBindingChange?.({ workflowId: wf.id, stepId, expectedRouteId: target.binding.route_id || null });
    if (target.route) onDraftChange(JSON.parse(JSON.stringify(target.route)));
    else {
      const next = newMapRoute(mapId);
      next.name = `${wf.name} · ${target.step.title || 'Đi theo tuyến'} · ${mapId}`.slice(0, 150);
      onDraftChange(next);
    }
    setMessage(target.route ? '' : 'Chọn tuyến đã lưu hoặc vẽ tuyến mới cho map này.');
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
    setBusy(true); setMessage('');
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
        const next = unconfiguredRouteSteps(updated, [...allRoutes, saved], mapId).length
          ? 'Gán các tuyến còn thiếu trước khi chạy.'
          : updated.is_active && updated.execution_config?.execution_mode === 'ROBOT'
            ? 'Bấm “Bắt đầu workflow” bên dưới để chạy.'
            : 'Bật workflow trên xe thật để chạy.';
        setMessage(`Đã lưu và gán tuyến cho “${updated.name}” → “${selectedStep.title}”. ${next}`);
      } else setMessage('Đã lưu tuyến. Chọn workflow và bước ở trên để gán tuyến.');
    } catch (err) { setMessage(savedRoute ? `Đã lưu tuyến nhưng chưa gán vào workflow: ${err.message}` : err.message); }
    finally { setBusy(false); }
  };
  const remove = async () => {
    if (editingLockedRef.current || !draft?.id || !(await askDialog(`Xóa tuyến “${draft.name}” khỏi thư viện?`, { tone: 'delete' }))) return;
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

  return <div className="space-y-3 text-xs">
    <p className="text-[#6B6862]">Bản đồ: <strong className="text-[#262626]">{mapId}</strong></p>
    <div className="rounded-xl border border-[#BFBFBD] bg-[#E9E5DC] p-3 space-y-3">
      <label className="block space-y-1"><span className="font-bold">Workflow cần cấu hình tuyến</span>
        <select aria-label="Workflow cần cấu hình tuyến" value={workflow?.id || ''} disabled={busy || editingLocked} onChange={(e) => {
          const wf = workflows.find((item) => item.id === e.target.value);
          selectStep(wf, wf?.steps?.find((step) => step.type === 'FOLLOW_ROUTE')?.step_id);
        }} className="w-full rounded-lg border border-[#BFBFBD] bg-white p-2 text-[#262626]">
          <option value="">Chỉ lưu tuyến, chưa gán workflow</option>
          {workflows.map((wf) => <option key={wf.id} value={wf.id}>{wf.name}{wf.is_active ? ' · đang bật' : ' · tạm tắt/bản nháp'}</option>)}
        </select>
      </label>
      {workflow && <label className="block space-y-1"><span className="font-bold">Bước nhận tham số tuyến</span>
        <select aria-label="Bước nhận tham số tuyến" value={selectedStep?.step_id || ''} disabled={busy || editingLocked} onChange={(e) => selectStep(workflow, e.target.value)} className="w-full rounded-lg border border-[#BFBFBD] bg-white p-2 text-[#262626]">
          <option value="">Chọn bước Đi theo tuyến…</option>
          {routeSteps.map((step) => <option key={step.step_id} value={step.step_id}>{step.title}{routeBindingForMap(step, allRoutes, mapId).route_id ? ' · đã có tuyến' : ' · chờ cấu hình'}</option>)}
        </select>
      </label>}
      {!workflows.length && <p className="text-[#6B6862] text-[11px]">Tạo và lưu workflow có bước Đi theo tuyến để gán tuyến tại đây.</p>}
    </div>
    <div className="flex gap-2">
      <select aria-label="Tuyến đã lưu" value={draft?.id || ''} disabled={busy || editingLocked} onChange={async (e) => {
        const routeId = e.target.value;
        if (editingLockedRef.current) return;
        if (draft && !(await askDialog('Mở tuyến khác? Thay đổi chưa lưu của tuyến hiện tại sẽ bị bỏ.', { tone: 'warning' }))) return;
        if (editingLockedRef.current) return;
        onDraftChange(routeId ? JSON.parse(JSON.stringify(routes.find((wf) => wf.id === routeId))) : null); setMessage('');
      }} className="min-w-0 flex-1 rounded-lg border border-[#BFBFBD] bg-white p-2 text-[#262626]">
        <option value="">Chọn tuyến đã lưu ({routes.length})</option>
        {routes.map((wf) => <option value={wf.id} key={wf.id}>{wf.name}</option>)}
      </select>
      <button type="button" disabled={busy || editingLocked} onClick={async () => {
        if (editingLockedRef.current) return;
        if (draft && !(await askDialog('Tạo tuyến mới? Thay đổi chưa lưu của tuyến hiện tại sẽ bị bỏ.', { tone: 'warning' }))) return;
        if (editingLockedRef.current) return;
        onDraftChange(newMapRoute(mapId)); setMessage('');
      }} className="flex items-center gap-1 px-3 py-2 rounded-lg bg-[#262626] text-[#F2EFE9] hover:bg-[#333333] font-bold cursor-pointer"><Plus className="w-3 h-3" />Tạo tuyến</button>
    </div>
    {message && !(workflow && selectedStep) && <p role="status" className="rounded-lg border border-[#BFBFBD] bg-white p-2 text-[#262626]">{message}</p>}
    {editingLocked && <p role="status" className="font-semibold text-amber-900">{lockMessage}</p>}
    {draft && <fieldset disabled={busy || editingLocked} className="min-w-0 space-y-3">
      <label className="block space-y-1"><span className="font-bold">Tên tuyến</span><input value={draft.name} maxLength={150} onChange={(e) => update('name', e.target.value)} className="w-full rounded-lg border border-[#BFBFBD] bg-white px-3 py-2 text-[#262626]" /></label>
      <button type="button" onClick={() => onPickPoints()} className="w-full flex items-center justify-center gap-2 rounded-lg bg-[#262626] hover:bg-[#333333] text-[#F2EFE9] py-2.5 font-bold cursor-pointer"><MousePointer2 className="w-4 h-4" />Vẽ và chỉnh tuyến trên map</button>
      <p className="text-[#6B6862] text-[11px]">Bấm cạnh để chèn điểm, kéo điểm để dời, nhấn Delete để xóa, hoặc bấm lại điểm đầu để khép kín.</p>
      <div className="flex items-center justify-between gap-2 rounded-lg border border-[#BFBFBD] bg-white p-2">
        <span className={closed ? 'text-[#262626] font-bold' : 'text-[#6B6862]'}>{closed ? 'Tuyến khép kín · quay về điểm đầu' : 'Tuyến mở'}</span>
        <button type="button" disabled={!closed && (points.length < 2 || points.length >= 200)} onClick={toggleClosed} className="rounded border border-[#262626] px-2 py-1 text-[#262626] hover:bg-[#E9E5DC] disabled:opacity-40">{closed ? 'Mở tuyến' : 'Khép kín tuyến'}</button>
      </div>
      {selectedStep && <label className="flex items-center justify-between gap-2 rounded-lg border border-[#BFBFBD] bg-white p-2 text-[#262626]">
        <span className="font-bold">Số vòng của bước này</span>
        <input type="number" min="1" max="100" step="1" value={repeatCount} disabled={forever}
          onChange={(e) => setEditedRepeatCount(e.target.value === '' ? '' : Number(e.target.value))}
          className="w-20 rounded border border-[#BFBFBD] bg-[#F2EFE9] px-2 py-1 text-[#262626] disabled:opacity-40" />
      </label>}
      {selectedStep && <label className="flex items-center justify-between gap-2 rounded-lg border border-[#BFBFBD] bg-white p-2 text-[#262626] cursor-pointer">
        <span><span className="block font-bold">Lặp vô hạn</span><span className="block text-[#6B6862] text-[11px]">Chạy liên tục đến khi bấm Dừng.</span></span>
        <input type="checkbox" role="switch" aria-label="Lặp vô hạn tuyến này" checked={forever}
          onChange={(e) => setEditedForever(e.target.checked)} className="w-5 h-5 accent-[#262626]" />
      </label>}
      <div className="flex gap-2"><select disabled={closed} aria-label="Thêm điểm mốc vào tuyến" value={selectedEndpoint} onChange={(e) => setSelectedEndpoint(e.target.value)} className="min-w-0 flex-1 p-2 rounded-lg bg-white border border-[#BFBFBD] text-[#262626]"><option value="">Chọn điểm mốc…</option>{endpoints.map((ep) => <option key={ep.id} value={ep.id}>{ep.name}</option>)}</select><button type="button" disabled={closed || !selectedEndpoint || points.length >= 200} onClick={addEndpoint} className="px-3 rounded-lg border border-[#BFBFBD] bg-white text-[#262626] hover:bg-[#E9E5DC] disabled:opacity-40 font-semibold cursor-pointer">Thêm</button></div>
      <ol className="space-y-1.5 max-h-60 overflow-y-auto" onKeyDown={onPointKeyDown}>
        {points.map((point, index) => <li key={point.id} className="flex items-center gap-2 rounded-lg border border-[#D6D2C9] p-2 bg-white">
          {closed && index === points.length - 1
            ? <span className="bg-[#262626] text-[#F2EFE9] rounded-full w-5 h-5 flex items-center justify-center shrink-0 font-bold">1</span>
            : <button type="button" aria-label={`Chọn điểm ${index + 1}`} aria-pressed={selectedPointId === point.id}
              onClick={() => onSelectPoint?.(point.id)} onFocus={() => onSelectPoint?.(point.id)}
              className="bg-[#262626] text-[#F2EFE9] rounded-full w-5 h-5 flex items-center justify-center shrink-0 font-bold aria-pressed:ring-2 aria-pressed:ring-[#6B6862]">{index + 1}</button>}
          <div className="min-w-0 flex-1"><p className={`text-[10px] font-bold ${index === 0 ? 'text-[#2B6B46]' : index === points.length - 1 ? 'text-[#9B3B34]' : 'text-[#355280]'}`}>{routePointRole(points, index)}</p><p className="truncate font-bold text-[#262626]">{point.name === 'Điểm trung gian' ? `Vị trí ${closed && index === points.length - 1 ? 1 : index + 1}` : point.name}</p><p className="text-[10px] text-[#6B6862] font-mono">({point.x.toFixed(2)}, {point.y.toFixed(2)}) m</p></div>
          {index > 0 && <button type="button" disabled={points.length >= 200} onClick={() => onPickPoints(index)}
            aria-label={`Chèn điểm giữa ${index} và ${closed && index === points.length - 1 ? 1 : index + 1}`}
            title={`Chèn điểm trên chặng ${index}–${closed && index === points.length - 1 ? 1 : index + 1}`}
            className="rounded p-1 text-[#355280] hover:bg-[#EAEFF8] disabled:opacity-40"><Plus className="h-3.5 w-3.5" /></button>}
          {!(closed && index === points.length - 1) && <>
            <button type="button" aria-label={`Đưa điểm ${index + 1} lên`} disabled={!index} onClick={() => updatePoints(moveRoutePoint(editablePoints, index, -1))} className="text-[#262626] disabled:opacity-20"><ArrowUp className="w-3.5 h-3.5" /></button>
            <button type="button" aria-label={`Đưa điểm ${index + 1} xuống`} disabled={index === editablePoints.length - 1} onClick={() => updatePoints(moveRoutePoint(editablePoints, index, 1))} className="text-[#262626] disabled:opacity-20"><ArrowDown className="w-3.5 h-3.5" /></button>
            <button type="button" aria-label={`Xóa điểm ${index + 1}`} onClick={() => { onDeletePoint?.(point.id); setMessage(''); }}><Trash2 className="w-3.5 h-3.5 text-[#9B3B34]" /></button>
          </>}
        </li>)}
      </ol>
      <p className="text-[#6B6862] text-[11px]">{editablePoints.length} điểm{closed ? ' · khép kín vòng lặp' : ''}</p>
      <div className="flex gap-2"><button type="button" disabled={busy || points.length < 2} onClick={save} className="flex-1 flex items-center justify-center gap-2 py-2.5 rounded-lg bg-[#262626] hover:bg-[#333333] text-[#F2EFE9] disabled:opacity-40 font-bold cursor-pointer"><Save className="w-4 h-4" />{busy ? 'Đang xử lý…' : selectedStep ? 'Lưu tuyến & gán vào bước' : 'Lưu tuyến'}</button>{draft.id && <button type="button" disabled={busy} onClick={remove} aria-label="Xóa tuyến" className="px-3 rounded-lg border border-[#E7C2BE] bg-[#FBEAE8] text-[#9B3B34] hover:bg-[#F5D6D2]"><Trash2 className="w-4 h-4" /></button>}</div>
    </fieldset>}
    <PhysicalMapBatterySimulator workflow={workflow} />
    {workflow && selectedStep && <>
      <PhysicalMapWorkflowRunControls workflow={workflow} issue={runIssue} needsSave={needsSave} busy={busy || editingLocked} feedback={message} awaitingRoutes={awaitingRoutes}
        onActivate={() => runAction(true)} onStart={() => runAction(false)} />
      <WorkflowRunsPanel key={`${workflow.id}:${startedRun?.workflowId === workflow.id ? startedRun.runId : ''}`}
        workflowId={workflow.id} runId={startedRun?.workflowId === workflow.id ? startedRun.runId : undefined} />
    </>}
  </div>;
}
