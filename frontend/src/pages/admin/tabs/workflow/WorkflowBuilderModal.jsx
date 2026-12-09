import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Layers, Settings2, Undo2, Workflow, X } from 'lucide-react';
import { WorkflowDiagramPanel } from './WorkflowDiagramPanel';
import { WorkflowMetaPanel } from './WorkflowMetaPanel';
import { WorkflowCurrentStatus, workflowIsRunning } from './WorkflowCurrentStatus';
import { unconfiguredRouteSteps } from '../../../../utils/physicalMapRoute';
import { executionConfig, robotScheduleConflicts, robotScheduleCoverage } from '../../../../utils/workflowExecution';
import { liveStepsForWorkflow } from '../../../../utils/workflowLiveStatus';
import { useLanguage } from '../../../../context/LanguageContext';
import { useAppDialog } from '../../../../context/AppDialogContext';
import { useRobotControlText } from '../../../../context/RobotControlLanguage';

const TABS = [
  ['steps', 'Diagram', Workflow],
  ['workflow', 'Information', Settings2],
];
const noop = () => {};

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
  const running = !guestEditor && workflowIsRunning(currentWorkflows?.data, workflow?.id);
  const viewOnly = readOnly || running;
  const config = executionConfig(workflow?.execution_config);
  const hasRobotSchedule = isOpen && workflow?.trigger_type === 'SCHEDULE' && config.execution_mode === 'ROBOT' && !config.route;
  const scheduleCoverage = useMemo(
    () => hasRobotSchedule ? robotScheduleCoverage(workflows, workflow?.id, config.robot_id) : null,
    [hasRobotSchedule, workflows, workflow?.id, config.robot_id],
  );
  const scheduleConflict = workflow?.is_active && !config.ui_start_disconnected
    && config.schedules.some((schedule) => robotScheduleConflicts(schedule, scheduleCoverage));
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
  const pendingRoute = unconfiguredRouteSteps(workflow).length > 0;

  return (
    <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-2xs flex items-center justify-center p-2 sm:p-4 overflow-y-auto">
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-label={viewOnly ? (vi ? `Sơ đồ workflow ${workflow.name}` : `Workflow diagram ${workflow.name}`) : rc('Workflow setup')}
        className="w-[98vw] max-w-[1600px] rounded-2xl border shadow-2xl flex flex-col h-[94vh] max-h-[96vh] overflow-hidden"
        style={{ backgroundColor: '#FAF6EB', borderColor: '#D3BF9C' }}>
        <div className="px-5 py-3 border-b flex flex-wrap items-center justify-between gap-3 shrink-0" style={{ backgroundColor: '#F2ECE1', borderColor: '#D3BF9C' }}>
          <div className="min-w-0">
            <h3 className="font-extrabold text-sm sm:text-base flex items-center gap-2 text-[#252823]">
              <Layers className="w-4 h-4" /><span>{viewOnly ? workflow.name : rc('Workflow setup')}</span>
            </h3>
            {viewOnly ? <p className="mt-0.5 text-xs text-stone-700">{running
              ? (vi ? 'Chỉ đọc trong lúc workflow đang chạy.' : 'Read-only while the workflow is running.')
              : (vi ? 'Chế độ chỉ đọc' : 'Read-only view')}</p> : <p className="text-[11px] sm:text-xs mt-0.5 text-[#4E4A42]">{rc(guestEditor
              ? 'Connect the ports to link steps. Select a step to edit it.'
              : 'Connect the ports to link steps. Select the Trigger node to set how it starts or schedule it.')}</p>}
            {!guestEditor && <WorkflowCurrentStatus current={currentWorkflows} compact workflowId={viewOnly ? workflow.id : undefined} />}
            {!viewOnly && pendingRoute && <p className="mt-1 text-xs text-amber-800">{rc('Save the workflow and assign routes in Robot Area before running it.')}</p>}
          </div>
          <div className="flex items-center gap-2">
            {!viewOnly && onUndo && <button type="button" onClick={onUndo} disabled={!canUndo || isLoading}
              aria-keyshortcuts="Control+Z Meta+Z" title={vi ? 'Hoàn tác (Ctrl+Z)' : 'Undo (Ctrl+Z)'}
              className="flex items-center gap-1.5 rounded-lg border border-[#D3BF9C] bg-white px-3 py-1.5 text-xs font-bold hover:bg-stone-50 disabled:opacity-50">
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
            }} className="bg-white/60 border border-[#D3BF9C] rounded-lg px-2 py-1.5 text-xs max-w-[240px]">
              {!workflows.some((item) => item.id === workflow.id) && <option value={workflow.id || ''}>{workflow.name || (vi ? 'Workflow mới' : 'New workflow')}</option>}
              {workflows.map((item) => <option value={item.id} key={item.id}
                disabled={item.id !== workflow.id && workflowIsRunning(currentWorkflows?.data, item.id)}>{item.name}</option>)}
            </select>}
            <button type="button" onClick={onClose} disabled={Boolean(guestEditor && isLoading)} className="px-3 py-1.5 rounded-lg text-xs font-bold border flex items-center gap-1.5 hover:bg-[#FCFAF4]" style={{ backgroundColor: '#FAF6EB', borderColor: '#D3BF9C', color: '#252823' }}>
              <X className="w-3.5 h-3.5" /><span>{rc('Close')}</span>
            </button>
          </div>
        </div>

        {!viewOnly && <div role="tablist" aria-label={rc('Workflow setup')} className="flex gap-1 px-4 pt-2 shrink-0 border-b border-[#D3BF9C]">
          {TABS.map(([key, label, Icon]) => <button key={key} type="button" role="tab" aria-selected={panel === key} onClick={() => setPanel(key)}
            className={`flex items-center gap-1.5 rounded-t-lg px-4 py-2 text-xs font-bold ${panel === key ? 'bg-white text-stone-900 border border-b-0 border-[#D3BF9C]' : 'text-stone-600 hover:bg-white/60'}`}>
            <Icon className="w-4 h-4" />{rc(label)}
          </button>)}
        </div>}

        {viewOnly || panel === 'steps' ? <WorkflowDiagramPanel
          workflow={workflow} routes={routes} waypoints={waypoints} liveSteps={liveSteps} selectedId={selectedId}
          onSelect={setSelectedId} readOnly={viewOnly} isLoading={isLoading} onWorkflowChange={onWorkflowChange}
          onWorkflowMetaChange={onWorkflowMetaChange} onStepParamChange={onStepParamChange} onRemoveStep={onRemoveStep}
          scheduleCoverage={scheduleCoverage} guestEditor={guestEditor}
        /> : <div className="flex-1 min-h-0 overflow-y-auto p-4 sm:p-6 space-y-4">
          {guestEditor?.metadata || <WorkflowMetaPanel workflow={workflow} onWorkflowMetaChange={onWorkflowMetaChange} />}
        </div>}

        {!viewOnly && <div className="px-5 py-3 border-t flex items-center justify-between shrink-0" style={{ backgroundColor: '#F2ECE1', borderColor: '#D3BF9C' }}>
          <button type="button" onClick={onClose} disabled={Boolean(guestEditor && isLoading)} className="px-4 py-2 rounded-lg text-xs font-bold border shadow-xs hover:bg-[#FCFAF4]" style={{ backgroundColor: '#FAF6EB', borderColor: '#D3BF9C', color: '#252823' }}>
            {rc('Cancel')}
          </button>
          {guestEditor?.error && <p role="alert" className="mx-3 text-xs font-semibold text-rose-800">{guestEditor.error}</p>}
          {(scheduleConflict || saveError) && <p role="alert" className="mx-3 min-w-0 flex-1 rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-800">
            {saveError
              ? `${vi ? 'Chưa lưu được' : 'Could not save'}: ${saveError}`
              : (vi ? 'Khung giờ trùng với workflow khác của xe. Hãy đổi giờ hoặc ngày chạy.' : 'This time window overlaps another workflow for the robot. Change the time or days.')}
          </p>}
          <button type="button" onClick={onSave} disabled={isLoading || scheduleConflict} className="px-5 py-2 rounded-lg text-xs font-bold shadow-xs disabled:opacity-50 hover:bg-[#3A3D36]" style={{ backgroundColor: '#252823', color: '#FFFFFF' }}>
            {rc(isLoading ? 'Saving…' : 'Save workflow')}
          </button>
        </div>}
      </div>
    </div>
  );
};
