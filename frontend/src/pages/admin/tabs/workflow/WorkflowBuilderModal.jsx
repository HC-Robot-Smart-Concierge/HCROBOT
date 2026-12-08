import React, { useEffect, useMemo, useRef, useState } from 'react';
import { BatteryLow, Layers, Settings2, Trash2, Undo2, Workflow, X } from 'lucide-react';
import { displayStepTitle, stepTypeDescription } from './workflowConstants';
import { WorkflowStepBlock } from './WorkflowStepBlock';
import { WorkflowMetaPanel } from './WorkflowMetaPanel';
import { WorkflowTriggerPanel } from './WorkflowTriggerPanel';
import { WorkflowCurrentStatus, workflowIsRunning } from './WorkflowCurrentStatus';
import { WorkflowCanvas } from './canvas/WorkflowCanvas';
import { DriveAndAdsPanel } from './DriveAndAdsPanel';
import { ParallelLanePanel } from './ParallelLanePanel';
import { unconfiguredRouteSteps } from '../../../../utils/physicalMapRoute';
import { selectedStepIndex, stepSetup } from '../../../../utils/workflowStepSetup';
import { isChargerMove } from '../../../../utils/workflowExecution';
import { BATTERY, GUEST_EVENT, SCREEN_LANE, START, eventBranch, removeBatteryBranch, setBatteryThreshold } from '../../../../utils/workflowGraph';
import { linkFields, setLink } from '../../../../utils/workflowLinks';
import { parallelOf } from '../../../../utils/workflowLanes';
import { liveStepsForWorkflow } from '../../../../utils/workflowLiveStatus';
import { useLanguage } from '../../../../context/LanguageContext';
import { useAppDialog } from '../../../../context/AppDialogContext';
import { useRobotControlText } from '../../../../context/RobotControlLanguage';

const TABS = [
  ['steps', 'Diagram', Workflow],
  ['workflow', 'Information', Settings2],
];
const noop = () => {};

function BatteryBranchPanel({ workflow, onWorkflowChange, onSelect }) {
  const { language } = useLanguage();
  const vi = language === 'VI';
  const branch = eventBranch(workflow, 'LOW_BATTERY');
  if (!branch) return null;
  return <section className="rounded-xl border border-amber-300 bg-amber-50 p-4 space-y-3 text-xs">
    <h4 className="flex items-center gap-1.5 text-sm font-bold text-amber-900"><BatteryLow className="w-4 h-4" />{vi ? 'Nhánh pin yếu' : 'Low-battery branch'}</h4>
    <p className="text-amber-900">{vi
      ? 'Khi pin (ước tính trên Pi 5) xuống dưới ngưỡng lúc xe thật đang chạy, robot hủy bước hiện tại, chạy các bước nối từ node này rồi kết thúc lượt chạy. Mỗi lượt chỉ kích hoạt một lần.'
      : 'When the Pi 5 estimated battery drops below the threshold during a physical robot run, the robot cancels the current step, runs the steps connected to this node, and ends the run. Triggers once per run.'}</p>
    <label className="block space-y-1"><span className="font-semibold">{vi ? 'Ngưỡng pin (%)' : 'Battery threshold (%)'}</span>
      <input type="number" min="5" max="90" step="1" key={branch.threshold_percent} defaultValue={branch.threshold_percent ?? 20}
        onBlur={(e) => onWorkflowChange(setBatteryThreshold(workflow, e.target.value))}
        onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }}
        className="w-full rounded-lg border border-amber-300 bg-white px-2 py-1.5" /></label>
    <p className="text-amber-800">{vi
      ? <>Kéo hai dây từ node ⚡ tới <b>SPEAK</b> và <b>SHOW</b>. Nối hai bước đó tới cùng node <b>Về trạm sạc gần nhất</b> để xe đi sau khi cả hai hoàn tất.</>
      : <>Connect two wires from the battery node to <b>SPEAK</b> and <b>SHOW</b>, then connect both to <b>Go to nearest charger</b> so the robot moves after both complete.</>}</p>
    <p className="text-amber-800">{vi
      ? 'Map cần có điểm Trạm sạc. Không đọc được pin từ Pi thì nhánh không kích hoạt.'
      : 'The map must include a Charging station waypoint. If battery cannot be read from the Pi, this branch will not trigger.'}</p>
    <button type="button" onClick={() => { onWorkflowChange(removeBatteryBranch(workflow)); onSelect(null); }}
      className="flex items-center gap-1.5 rounded-lg border border-rose-300 px-3 py-1.5 font-bold text-rose-800 hover:bg-rose-50">
      <Trash2 className="w-3.5 h-3.5" />{vi ? 'Xóa nhánh pin yếu' : 'Remove low-battery branch'}</button>
  </section>;
}

export const WorkflowBuilderModal = ({
  isOpen,
  workflow,
  readOnly = false,
  currentWorkflows,
  workflows = [],
  onSelectWorkflow,
  waypoints = [],
  routes = [],
  isLoading = false,
  saveError = '',
  onClose,
  onSave,
  canUndo = false,
  onUndo,
  onWorkflowChange = noop,
  onRemoveStep = noop,
  onStepParamChange = noop,
  onWorkflowMetaChange = noop,
  guestEditor,
}) => {
  const rc = useRobotControlText();
  const { language } = useLanguage();
  const vi = language === 'VI';
  const askDialog = useAppDialog();
  const [selectedId, setSelectedId] = useState(null);
  const [panel, setPanel] = useState('steps');
  const dialogRef = useRef(null);
  const steps = workflow?.steps || [];
  const running = !guestEditor && workflowIsRunning(currentWorkflows?.data, workflow?.id);
  const viewOnly = readOnly || running;
  const liveSteps = useMemo(
    () => liveStepsForWorkflow(currentWorkflows?.data, workflow?.id),
    [currentWorkflows?.data, workflow?.id],
  );

  useEffect(() => {
    setSelectedId(workflow?.guestDemo ? workflow.steps[0]?.step_id || null : null);
    setPanel('steps');
  }, [workflow?.id, isOpen]);

  useEffect(() => {
    if (!isOpen || viewOnly || isLoading || !canUndo || !onUndo) return undefined;
    const onKeyDown = (event) => {
      if (event.defaultPrevented || event.isComposing || !(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey
          || event.key.toLowerCase() !== 'z') return;
      const target = event.target;
      if (target.isContentEditable || target.closest?.('input, textarea, select, [role="textbox"]')) return;
      if (target !== document.body && !dialogRef.current?.contains(target)) return;
      if (document.querySelector('dialog[open]')) return;
      event.preventDefault();
      onUndo();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [isOpen, viewOnly, isLoading, canUndo, onUndo]);

  if (!isOpen || !workflow) return null;
  const triggerSelected = !guestEditor && selectedId === START;
  const batterySelected = selectedId === BATTERY && Boolean(eventBranch(workflow, 'LOW_BATTERY'));
  const laneSelected = [SCREEN_LANE, GUEST_EVENT].includes(selectedId) && Boolean(parallelOf(workflow));
  const activeIndex = triggerSelected || batterySelected || laneSelected ? -1 : selectedStepIndex(steps, selectedId);
  const active = activeIndex >= 0 ? steps[activeIndex] : null;
  const status = active && !guestEditor ? stepSetup(active, routes) : null;
  const pendingRoute = unconfiguredRouteSteps(workflow).length > 0;

  return (
    <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-2xs flex items-center justify-center p-2 sm:p-4 overflow-y-auto">
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-label={viewOnly ? (vi ? `Sơ đồ workflow ${workflow.name}` : `Workflow diagram ${workflow.name}`) : rc('Workflow setup')}
        className="w-[98vw] max-w-[1600px] rounded-2xl border shadow-2xl flex flex-col h-[94vh] max-h-[96vh] overflow-hidden"
        style={{ backgroundColor: '#F2EFE9', borderColor: '#BFBFBD' }}>
        <div className="px-5 py-3 border-b flex flex-wrap items-center justify-between gap-3 shrink-0" style={{ backgroundColor: '#E9E5DC', borderColor: '#BFBFBD' }}>
          <div className="min-w-0">
            <h3 className="font-extrabold text-sm sm:text-base flex items-center gap-2 text-[#262626]">
              <Layers className="w-4 h-4" /><span>{viewOnly ? workflow.name : rc('Workflow setup')}</span>
            </h3>
            {viewOnly ? <p className="mt-0.5 text-xs text-stone-700">{running
              ? (vi ? 'Chế độ xem · Có thể chỉnh sửa sau khi lượt chạy kết thúc.' : 'View mode · Editable after the current run finishes.')
              : (vi ? 'Chế độ xem sơ đồ' : 'Diagram view')}</p> : <p className="text-[11px] sm:text-xs mt-0.5 text-[#8C8C8C]">{rc(guestEditor
              ? 'Connect the ports to link steps. Select a step to edit it.'
              : 'Connect the ports to link steps. Select the Trigger node to set how it starts or schedule it.')}</p>}
            {!guestEditor && <WorkflowCurrentStatus current={currentWorkflows} compact workflowId={viewOnly ? workflow.id : undefined} />}
            {!viewOnly && pendingRoute && <p className="mt-1 text-xs text-amber-800">{rc('Save the workflow and assign routes in Physical Map before running it.')}</p>}
          </div>
          <div className="flex items-center gap-2">
            {!viewOnly && onUndo && <button type="button" onClick={onUndo} disabled={!canUndo || isLoading}
              aria-keyshortcuts="Control+Z Meta+Z" title={vi ? 'Hoàn tác (Ctrl+Z)' : 'Undo (Ctrl+Z)'}
              className="flex items-center gap-1.5 rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-xs font-bold hover:bg-stone-50 disabled:opacity-50">
              <Undo2 className="h-3.5 w-3.5" />{vi ? 'Hoàn tác' : 'Undo'}
            </button>}
            {guestEditor && <span className="max-w-52 truncate text-xs font-semibold" title={workflow.name}>{workflow.name}</span>}
            {guestEditor?.languagePicker}
            {!viewOnly && onSelectWorkflow && <select aria-label={vi ? 'Chọn workflow để cấu hình' : 'Select workflow to configure'} value={workflow.id || ''} onChange={async (e) => {
              const id = e.target.value;
              if (id === workflow.id) return;
              const original = workflows.find((item) => item.id === workflow.id);
              if (JSON.stringify(original) !== JSON.stringify(workflow) && !(await askDialog(vi ? 'Chuyển workflow sẽ bỏ thay đổi chưa lưu. Tiếp tục?' : 'Switching workflows will discard unsaved changes. Continue?', { tone: 'warning' }))) return;
              onSelectWorkflow(id);
            }} className="bg-white/60 border border-stone-300 rounded-lg px-2 py-1.5 text-xs max-w-[240px]">
              {!workflows.some((item) => item.id === workflow.id) && <option value={workflow.id || ''}>{workflow.name || (vi ? 'Workflow mới' : 'New workflow')}</option>}
              {workflows.map((item) => <option value={item.id} key={item.id}
                disabled={item.id !== workflow.id && workflowIsRunning(currentWorkflows?.data, item.id)}>{item.name}</option>)}
            </select>}
            <button type="button" onClick={onClose} disabled={Boolean(guestEditor && isLoading)} className="px-3 py-1.5 rounded-lg text-xs font-bold border flex items-center gap-1.5 hover:bg-[#FAF8F5]" style={{ backgroundColor: '#F2EFE9', borderColor: '#BFBFBD', color: '#262626' }}>
              <X className="w-3.5 h-3.5" /><span>{rc('Close')}</span>
            </button>
          </div>
        </div>

        {!viewOnly && <div role="tablist" aria-label={rc('Workflow setup')} className="flex gap-1 px-4 pt-2 shrink-0 border-b border-stone-300">
          {TABS.map(([key, label, Icon]) => <button key={key} type="button" role="tab" aria-selected={panel === key} onClick={() => setPanel(key)}
            className={`flex items-center gap-1.5 rounded-t-lg px-4 py-2 text-xs font-bold ${panel === key ? 'bg-white text-stone-900 border border-b-0 border-stone-300' : 'text-stone-600 hover:bg-white/60'}`}>
            <Icon className="w-4 h-4" />{rc(label)}
          </button>)}
        </div>}

        {viewOnly ? <div className="flex-1 min-h-0">
          <WorkflowCanvas workflow={workflow} routes={routes} onSelect={noop} onChange={noop} liveSteps={liveSteps} readOnly />
        </div> : <div className="flex-1 min-h-0 flex flex-col lg:flex-row">
          {panel === 'steps' && <>
            <div className="flex-1 min-h-[45vh] lg:min-h-0 border-b lg:border-b-0 lg:border-r border-stone-300">
              <WorkflowCanvas key={workflow.id} workflow={workflow} routes={routes} selectedId={selectedId}
                onSelect={setSelectedId} onChange={onWorkflowChange} liveSteps={liveSteps} readOnly={isLoading} />
            </div>
            <aside aria-label={rc('Step settings')} className="nokey flex-1 lg:flex-none lg:w-[400px] min-h-0 overflow-y-auto p-4 space-y-4">
              {!guestEditor && <DriveAndAdsPanel workflow={workflow} onWorkflowChange={onWorkflowChange} onSelect={setSelectedId} />}
              {triggerSelected && <WorkflowTriggerPanel workflow={workflow} onWorkflowMetaChange={onWorkflowMetaChange} />}
              {batterySelected && <BatteryBranchPanel workflow={workflow} onWorkflowChange={onWorkflowChange} onSelect={setSelectedId} />}
              {laneSelected && <ParallelLanePanel workflow={workflow} selectedId={selectedId} onWorkflowChange={onWorkflowChange} onSelect={setSelectedId} />}
              {active && <>
                <div><h4 className="text-base font-bold text-stone-900">{rc('Configure step {0}', [activeIndex + 1])} · {displayStepTitle(active, language)}</h4>
                  <p className="text-xs text-stone-500 mt-1">{guestEditor
                    ? rc('Set what this step displays or asks the guest to do.')
                    : stepTypeDescription(active.type, language)}</p></div>
                {status && !status.ready && <div role="status" className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900"><p className="font-bold mb-1">{vi ? 'Cần hoàn thiện' : 'Needs completion'}</p><ul className="list-disc pl-4 space-y-1">{status.issues.map((issue) => <li key={issue}>{issue}</li>)}</ul></div>}
                {isChargerMove(active) ? <div className="rounded-xl border border-emerald-300 bg-emerald-50 p-4 space-y-3 text-xs">
                  <p className="text-emerald-900">{vi ? 'Trạm sạc gần nhất được chọn lúc chạy (điểm Trạm sạc cùng map, gần xe nhất).' : 'The nearest charging station on the active map is chosen automatically at run time.'}</p>
                  <button type="button" onClick={() => { setSelectedId(null); onRemoveStep(activeIndex); }}
                    className="flex items-center gap-1.5 rounded-lg border border-rose-300 px-3 py-1.5 font-bold text-rose-800 hover:bg-rose-50">
                    <Trash2 className="w-3.5 h-3.5" />{vi ? 'Xóa node' : 'Delete node'}</button>
                </div> : <WorkflowStepBlock
                  key={active.step_id}
                  step={active}
                  index={activeIndex}
                  totalSteps={steps.length}
                  allSteps={steps}
                  waypoints={waypoints}
                  allowGuestWait={workflow.execution_config?.execution_mode !== 'ROBOT'}
                  onParamChange={guestEditor?.onParamChange || onStepParamChange}
                  linkFields={guestEditor ? [] : linkFields(workflow, active.step_id, language)}
                  onLinkChange={(key, value) => onWorkflowChange(setLink(workflow, active.step_id, key, value))}
                  onMoveUp={guestEditor ? (index) => guestEditor.moveStep(index, -1) : noop}
                  onMoveDown={guestEditor ? (index) => guestEditor.moveStep(index, 1) : noop}
                  onRemove={(index) => { setSelectedId(null); (guestEditor?.removeStep || onRemoveStep)(index); }}
                  guestContent={guestEditor && ((targets) => guestEditor.renderStep(active, targets))}
                />}
              </>}
              {!triggerSelected && !batterySelected && !laneSelected && !active && <div className="p-8 text-center text-stone-400 border-2 border-dashed border-stone-300 rounded-2xl text-xs font-semibold">
                {rc('Select a step on the diagram or add a new one.')}
              </div>}
            </aside>
          </>}
          {panel === 'workflow' && <div className="flex-1 min-h-0 overflow-y-auto p-4 sm:p-6 space-y-4">
            {guestEditor?.metadata || <WorkflowMetaPanel workflow={workflow} onWorkflowMetaChange={onWorkflowMetaChange} />}
          </div>}
        </div>}

        {!viewOnly && <div className="px-5 py-3 border-t flex items-center justify-between shrink-0" style={{ backgroundColor: '#E9E5DC', borderColor: '#BFBFBD' }}>
          <button type="button" onClick={onClose} disabled={Boolean(guestEditor && isLoading)} className="px-4 py-2 rounded-lg text-xs font-bold border shadow-xs hover:bg-[#FAF8F5]" style={{ backgroundColor: '#F2EFE9', borderColor: '#BFBFBD', color: '#262626' }}>
            {rc('Cancel')}
          </button>
          {guestEditor?.error && <p role="alert" className="mx-3 text-xs font-semibold text-rose-800">{guestEditor.error}</p>}
          {saveError && <p role="alert" className="mx-3 min-w-0 flex-1 rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-800">{vi ? 'Chưa lưu được' : 'Could not save'}: {saveError}</p>}
          <button type="button" onClick={onSave} disabled={isLoading} className="px-5 py-2 rounded-lg text-xs font-bold shadow-xs disabled:opacity-50 hover:bg-[#363636]" style={{ backgroundColor: '#262626', color: '#FFFFFF' }}>
            {rc(isLoading ? 'Saving…' : 'Save workflow')}
          </button>
        </div>}
      </div>
    </div>
  );
};
