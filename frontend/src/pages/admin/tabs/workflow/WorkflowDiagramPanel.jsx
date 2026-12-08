import React from 'react';
import { BatteryLow, Trash2 } from 'lucide-react';
import { useLanguage } from '../../../../context/LanguageContext';
import { useRobotControlText } from '../../../../context/RobotControlLanguage';
import { isChargerMove } from '../../../../utils/workflowExecution';
import { BATTERY, END_NODE, GUEST_EVENT, SCREEN_LANE, START, eventBranch, removeBatteryBranch, setBatteryThreshold } from '../../../../utils/workflowGraph';
import { parallelOf } from '../../../../utils/workflowLanes';
import { linkFields, setLink } from '../../../../utils/workflowLinks';
import { selectedStepIndex, stepSetup } from '../../../../utils/workflowStepSetup';
import { WorkflowCanvas } from './canvas/WorkflowCanvas';
import { DriveAndAdsPanel } from './DriveAndAdsPanel';
import { ParallelLanePanel } from './ParallelLanePanel';
import { WorkflowStepBlock } from './WorkflowStepBlock';
import { WorkflowTriggerPanel } from './WorkflowTriggerPanel';
import { displayStepTitle, stepTypeDescription } from './workflowConstants';

const noop = () => {};
const EMPTY_ROUTES = [];

function BatteryBranchPanel({ workflow, branch, onWorkflowChange, onSelect, readOnly }) {
  const { language } = useLanguage();
  const vi = language === 'VI';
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
    {!readOnly && <p className="text-amber-800">{vi
      ? <>Kéo hai dây từ node ⚡ tới <b>SPEAK</b> và <b>SHOW</b>. Nối hai bước đó tới cùng node <b>Về trạm sạc gần nhất</b> để xe đi sau khi cả hai hoàn tất.</>
      : <>Connect two wires from the battery node to <b>SPEAK</b> and <b>SHOW</b>, then connect both to <b>Go to nearest charger</b> so the robot moves after both complete.</>}</p>}
    <p className="text-amber-800">{vi
      ? 'Map cần có điểm Trạm sạc. Không đọc được pin từ Pi thì nhánh không kích hoạt.'
      : 'The map must include a Charging station waypoint. If battery cannot be read from the Pi, this branch will not trigger.'}</p>
    {!readOnly && <button type="button" onClick={() => { onWorkflowChange(removeBatteryBranch(workflow)); onSelect(null); }}
      className="flex items-center gap-1.5 rounded-lg border border-rose-300 px-3 py-1.5 font-bold text-rose-800 hover:bg-rose-50">
      <Trash2 className="w-3.5 h-3.5" />{vi ? 'Xóa nhánh pin yếu' : 'Remove low-battery branch'}</button>}
  </section>;
}

export function WorkflowDiagramPanel({
  workflow, routes = EMPTY_ROUTES, waypoints, liveSteps, selectedId, onSelect, readOnly = false, isLoading = false,
  onWorkflowChange = noop, onWorkflowMetaChange = noop, onStepParamChange = noop, onRemoveStep = noop, scheduleCoverage, guestEditor,
}) {
  const rc = useRobotControlText();
  const { language } = useLanguage();
  const vi = language === 'VI';
  const steps = workflow.steps || [];
  const triggerSelected = !guestEditor && selectedId === START;
  const battery = selectedId === BATTERY ? eventBranch(workflow, 'LOW_BATTERY') : null;
  const laneSelected = [SCREEN_LANE, GUEST_EVENT].includes(selectedId) && Boolean(parallelOf(workflow));
  const endSelected = readOnly && selectedId === END_NODE;
  const activeIndex = triggerSelected || battery || laneSelected || endSelected || (readOnly && !selectedId)
    ? -1 : selectedStepIndex(steps, selectedId);
  const active = steps[activeIndex];
  const status = active && !guestEditor ? stepSetup(active, routes) : null;
  const changeWorkflow = readOnly ? noop : onWorkflowChange;
  const changeMeta = readOnly ? noop : onWorkflowMetaChange;

  return <div className="flex flex-1 min-h-0 flex-col lg:flex-row">
    <div className={`flex-1 ${readOnly ? 'min-h-56' : 'min-h-[45vh]'} lg:min-h-0 border-b lg:border-b-0 lg:border-r border-[#D3BF9C]`}>
      <WorkflowCanvas key={workflow.id} workflow={workflow} routes={routes} selectedId={selectedId}
        onSelect={onSelect} onChange={changeWorkflow} liveSteps={liveSteps} readOnly={readOnly || isLoading} />
    </div>
    <aside aria-label={readOnly ? (vi ? 'Cấu hình node chỉ đọc' : 'Read-only node settings') : rc('Step settings')}
      className="nokey min-w-0 flex-1 lg:flex-none lg:w-[400px] min-h-0 overflow-y-auto p-4">
      <fieldset disabled={readOnly} className="min-w-0 space-y-4">
        {!readOnly && !guestEditor && <DriveAndAdsPanel workflow={workflow} onWorkflowChange={changeWorkflow} onSelect={onSelect} />}
        {triggerSelected && <WorkflowTriggerPanel workflow={workflow} onWorkflowMetaChange={changeMeta} scheduleCoverage={scheduleCoverage} readOnly={readOnly} />}
        {battery && <BatteryBranchPanel workflow={workflow} branch={battery} onWorkflowChange={changeWorkflow} onSelect={onSelect} readOnly={readOnly} />}
        {laneSelected && <ParallelLanePanel workflow={workflow} selectedId={selectedId} onWorkflowChange={changeWorkflow} onSelect={onSelect} readOnly={readOnly} />}
        {endSelected && <p className="text-xs text-stone-600">{vi ? 'Node này kết thúc workflow.' : 'This node ends the workflow.'}</p>}
        {active && <>
          <div>
            <h4 className="text-base font-bold text-stone-900">
              {readOnly ? (vi ? `Bước ${activeIndex + 1}` : `Step ${activeIndex + 1}`) : rc('Configure step {0}', [activeIndex + 1])} · {displayStepTitle(active, language)}
            </h4>
            <p className="text-xs text-stone-500 mt-1">{guestEditor
              ? rc('Set what this step displays or asks the guest to do.')
              : stepTypeDescription(active.type, language)}</p>
          </div>
          {status && !status.ready && <div role="status" className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900"><p className="font-bold mb-1">{vi ? 'Cần hoàn thiện' : 'Needs completion'}</p><ul className="list-disc pl-4 space-y-1">{status.issues.map((issue) => <li key={issue}>{issue}</li>)}</ul></div>}
          {isChargerMove(active) ? <div className="rounded-xl border border-emerald-300 bg-emerald-50 p-4 space-y-3 text-xs">
            <p className="text-emerald-900">{vi ? 'Trạm sạc gần nhất được chọn lúc chạy (điểm Trạm sạc cùng map, gần xe nhất).' : 'The nearest charging station on the active map is chosen automatically at run time.'}</p>
            {!readOnly && <button type="button" onClick={() => { onSelect(null); onRemoveStep(activeIndex); }}
              className="flex items-center gap-1.5 rounded-lg border border-rose-300 px-3 py-1.5 font-bold text-rose-800 hover:bg-rose-50">
              <Trash2 className="w-3.5 h-3.5" />{vi ? 'Xóa node' : 'Delete node'}</button>}
          </div> : <WorkflowStepBlock
            key={active.step_id}
            step={active}
            index={activeIndex}
            totalSteps={steps.length}
            allSteps={steps}
            waypoints={waypoints}
            routes={routes}
            readOnly={readOnly}
            allowGuestWait={workflow.execution_config?.execution_mode !== 'ROBOT'}
            onParamChange={readOnly ? noop : guestEditor?.onParamChange || onStepParamChange}
            linkFields={guestEditor ? [] : linkFields(workflow, active.step_id, language)}
            onLinkChange={readOnly ? noop : (key, value) => changeWorkflow(setLink(workflow, active.step_id, key, value))}
            onMoveUp={guestEditor ? (index) => guestEditor.moveStep(index, -1) : noop}
            onMoveDown={guestEditor ? (index) => guestEditor.moveStep(index, 1) : noop}
            onRemove={(index) => { onSelect(null); (guestEditor?.removeStep || onRemoveStep)(index); }}
            guestContent={guestEditor && ((targets) => guestEditor.renderStep(active, targets))}
          />}
        </>}
        {!triggerSelected && !battery && !laneSelected && !endSelected && !active && <p className="p-6 text-center text-stone-500 border-2 border-dashed border-[#D3BF9C] rounded-xl text-xs font-semibold">
          {readOnly ? (vi ? 'Bấm một node trên sơ đồ để xem cấu hình.' : 'Select a node to view its settings.') : rc('Select a step on the diagram or add a new one.')}
        </p>}
      </fieldset>
    </aside>
  </div>;
}
