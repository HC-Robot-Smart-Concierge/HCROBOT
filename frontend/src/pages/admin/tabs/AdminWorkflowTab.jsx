import { ToastNotification } from '../../../components/dashboard/ToastNotification';
import { useTemporaryNotification } from '../../../hooks/useTemporaryNotification';
import React, { useState, useEffect, useMemo } from 'react';
import { useAppDialog } from '../../../context/AppDialogContext';
import {
  Play,
  Send,
  Edit3,
  Trash2,
  Plus,
  Power,
} from 'lucide-react';
import {
  fetchWorkflows,
  fetchWorkflowById,
  fetchGuestScenarioCopies,
  saveGuestScenarioCopy,
  saveWorkflow,
  setWorkflowActive,
  deleteWorkflow,
  fetchWaypoints,
  executeWorkflow,
} from '../../../services/workflowApi';
import { OTTO_STEP_TYPES } from './workflow/workflowConstants';
import { WorkflowBuilderModal } from './workflow/WorkflowBuilderModal';
import { WorkflowSimulatorModal } from './workflow/WorkflowSimulatorModal';
import { WorkflowSimulatorStudio } from './workflow/WorkflowSimulatorStudio';
import { buildGuestJourneys, guestScenarioCopy } from './workflow/simulatorGuestJourneys';
import { GuestScenarioEditor } from './workflow/GuestScenarioEditor';

import { useLanguage } from '../../../context/LanguageContext';
import { useRobotControlText } from '../../../context/RobotControlLanguage';
import { executionError, executionSummary, isLegacyWorkflowTemplate, workflowName, workflowStepLabel } from '../../../utils/workflowExecution';
import { repairLinks } from '../../../utils/workflowGraph';
import { robotIds } from '../../../utils/workflowLanes';
import { useWorkflowEditing } from './workflow/useWorkflowEditing';
import { expandWorkflowRoutes, SELECTED_MAP_STORAGE_KEY, unconfiguredRouteSteps } from '../../../utils/physicalMapRoute';
import { stepSetup } from '../../../utils/workflowStepSetup';
import { WorkflowRunHistory, WorkflowRunsPanel } from './workflow/WorkflowRunsPanel';
import { useCurrentWorkflows, WorkflowCurrentStatus, workflowIsRunning } from './workflow/WorkflowCurrentStatus';

export { OTTO_STEP_TYPES };

function stepsForRun(workflow) {
  const steps = workflow.steps || [];
  if (workflow.execution_config?.execution_mode === 'ROBOT') return steps;
  const connected = new Set(robotIds(workflow));
  return steps.filter((step) => step.type !== 'FOLLOW_ROUTE' || connected.has(step.step_id));
}

const triggerLabels = {
  AUTO_DETECT: 'Manual', // camera trigger was removed; old workflows start manually
  GUEST_TAP: 'Guest touch',
  KIOSK_TOUCH: 'Robot screen touch',
  SCHEDULE: 'Scheduled',
  PATROL_LOOP: 'Patrol loop',
};

export const AdminWorkflowTab = () => {
  const askDialog = useAppDialog();
  const rc = useRobotControlText();
  const { language } = useLanguage();
  const vi = language === 'VI';
  const [guestCopies, setGuestCopies] = useState(null);
  const guestScenarios = useMemo(() => buildGuestJourneys(language, guestCopies || {}), [language, guestCopies]);
  const [editingGuest, setEditingGuest] = useState(null);
  const [workflows, setWorkflows] = useState([]);
  const [routes, setRoutes] = useState([]);
  const [waypoints, setWaypoints] = useState([]);
  const [isLoading, setIsLoading] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [notification, showTemporaryMessage, dismissToast] = useTemporaryNotification();
  const [startedRunId, setStartedRunId] = useState(null);
  const currentWorkflows = useCurrentWorkflows();

  const [activeView, setActiveView] = useState('list');

  // Editor State
  const [viewingWorkflow, setViewingWorkflow] = useState(null);
  const editing = useWorkflowEditing();
  const editingWorkflow = editing.workflow;

  useEffect(() => { setSaveError(''); }, [editingWorkflow]);

  // Simulation State
  const [simulatingWorkflow, setSimulatingWorkflow] = useState(null);
  const [isSimulatorOpen, setIsSimulatorOpen] = useState(false);

  const showNotification = (msg) => showTemporaryMessage(msg);

  const loadData = async () => {
    setIsLoading(true);
    try {
      const [workflowResult, waypointResult, guestResult] = await Promise.allSettled([
        fetchWorkflows(), fetchWaypoints(), fetchGuestScenarioCopies(),
      ]);
      const errors = [];
      if (workflowResult.status === 'fulfilled') {
        const wfList = workflowResult.value || [];
        setWorkflows(wfList.filter((wf) => !wf.execution_config?.route && !isLegacyWorkflowTemplate(wf)));
        setRoutes(wfList.filter((wf) => wf.is_active && wf.execution_config?.route));
      } else errors.push(`${vi ? 'Không tải được workflow' : 'Failed to load workflows'}: ${workflowResult.reason.message}`);
      if (waypointResult.status === 'fulfilled') setWaypoints(waypointResult.value || []);
      else errors.push(`${vi ? 'Không tải được điểm mốc' : 'Failed to load waypoints'}: ${waypointResult.reason.message}`);
      if (guestResult.status === 'fulfilled') setGuestCopies(guestResult.value);
      else errors.push(rc('Could not load saved guest scenario edits.'));
      if (errors.length) showNotification(errors.join(' · '));
    } catch (err) {
      showNotification(`${vi ? 'Lỗi tải dữ liệu' : 'Failed to load data'}: ${err.message}`);
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, []);

  const handleSaveWorkflow = async () => {
    setSaveError('');
    if (isSaving || workflowIsRunning(currentWorkflows.data, editingWorkflow?.id)) return;
    // Canvas links are explicit so steps reached only by a branch never fall through.
    const toSave = repairLinks(editingWorkflow);
    // A toast would be hidden behind the editor, so the reason is shown inside it.
    const refuse = (message) => setSaveError(message);
    const usesVehicle = toSave.execution_config.execution_mode === 'ROBOT';
    const pendingRoutes = usesVehicle ? unconfiguredRouteSteps(toSave) : [];
    const pendingStart = toSave.execution_config.ui_start_disconnected;
    const configError = executionError(toSave, { allowDraft: pendingStart || !toSave.is_active, forSave: true });
    if (configError) {
      refuse(configError);
      return;
    }
    if (!editingWorkflow.name.trim()) {
      refuse(vi ? 'Vui lòng nhập tên kịch bản workflow' : 'Please enter a workflow name');
      return;
    }
    try {
      setIsSaving(true);
      const saved = await saveWorkflow(pendingStart ? { ...toSave, is_active: false } : toSave);
      const isRoute = Boolean(saved.execution_config?.route);
      const updateSaved = (list, include) => {
        const remaining = list.filter((item) => item.id !== saved.id);
        return include ? [...remaining, saved].sort((a, b) => a.id.localeCompare(b.id)) : remaining;
      };
      setWorkflows((list) => updateSaved(list, !isRoute && !isLegacyWorkflowTemplate(saved)));
      setRoutes((list) => updateSaved(list, isRoute && saved.is_active));
      showNotification(pendingStart
        ? (vi
          ? `Đã lưu bản nháp "${editingWorkflow.name}". Nối node Bắt đầu trước khi chạy.`
          : `Saved draft "${editingWorkflow.name}". Connect the Start node before running.`)
        : pendingRoutes.length
          ? (vi
            ? `Đã lưu "${editingWorkflow.name}". Sang Khu vực robot làm việc → Thư viện workflow để gán tuyến trước khi chạy.`
            : `Saved "${editingWorkflow.name}". Go to Physical Map → Workflow Library to assign routes before running.`)
          : (vi
            ? `Đã lưu kịch bản "${editingWorkflow.name}" thành công!`
            : `Saved workflow "${editingWorkflow.name}" successfully!`));
      editing.close();
    } catch (err) {
      refuse((vi ? 'Lỗi khi lưu: ' : 'Save error: ') + err.message);
    } finally {
      setIsSaving(false);
    }
  };

  const handleDeleteWorkflow = async (id, name) => {
    if (workflowIsRunning(currentWorkflows.data, id)) return;
    if (!(await askDialog(vi ? `Xác nhận xóa kịch bản "${name}"?` : `Confirm deleting workflow "${name}"?`, { tone: 'delete' }))) return;
    try {
      setIsLoading(true);
      await deleteWorkflow(id);
      showNotification(vi ? `Đã xóa kịch bản "${name}"` : `Deleted workflow "${name}"`);
      await loadData();
    } catch (err) {
      showNotification((vi ? 'Lỗi khi xóa: ' : 'Delete error: ') + err.message);
    } finally {
      setIsLoading(false);
    }
  };

  const handleToggleActive = async (wf) => {
    try {
      await setWorkflowActive(wf.id, !wf.is_active);
      currentWorkflows.refresh();
      await loadData();
    } catch (err) {
      showNotification((vi ? 'Lỗi cập nhật: ' : 'Update error: ') + err.message);
    }
  };

  const hasRunConfiguration = (wf) => {
    const error = executionError(wf);
    if (error) { showNotification(error); return false; }
    if (!wf.steps?.length) { showNotification(vi ? 'Thêm ít nhất một bước trước khi chạy workflow.' : 'Add at least one step before running the workflow.'); return false; }
    const steps = stepsForRun(wf);
    const index = wf.steps.findIndex((step) => steps.includes(step) && !stepSetup(step, routes).ready);
    if (index >= 0) {
      showNotification(vi
        ? `Bước ${index + 1} cần cấu hình: ${stepSetup(wf.steps[index], routes).issues.join(' ')}`
        : `Step ${index + 1} needs setup: ${stepSetup(wf.steps[index], routes).issues.join(' ')}`);
      return false;
    }
    return true;
  };

  const handleTestRun = (wf) => {
    if (wf.guestDemo) {
      setSimulatingWorkflow(wf);
      setActiveView('simulator');
      return;
    }
    if (!hasRunConfiguration(wf)) return;
    try {
      const preferredMapId = localStorage.getItem(SELECTED_MAP_STORAGE_KEY);
      setSimulatingWorkflow(expandWorkflowRoutes({ ...wf, steps: stepsForRun(wf) }, routes, { preferredMapId }));
      setActiveView('simulator');
    }
    catch (err) { showNotification(err.message); }
  };

  const handleEdit = (workflow) => {
    if (workflowIsRunning(currentWorkflows.data, workflow.id)) return;
    if (!workflow.guestDemo) {
      editing.openEdit(workflow);
      return;
    }
    if (!guestCopies) {
      showNotification(rc('Could not load saved guest scenario edits.'));
      return;
    }
    const vi = buildGuestJourneys('VI', guestCopies).find((item) => item.id === workflow.id);
    const en = buildGuestJourneys('EN', guestCopies).find((item) => item.id === workflow.id);
    setEditingGuest({ scenario: workflow, copy: guestScenarioCopy(vi, en) });
  };

  const handleSaveGuest = async (id, copy) => {
    const saved = await saveGuestScenarioCopy(id, copy);
    setGuestCopies((previous) => ({ ...previous, [id]: saved }));
    setEditingGuest(null);
    showNotification(rc('Guest scenario saved.'));
  };

  const handleDispatchToRobot = async (wf) => {
    if (!hasRunConfiguration(wf)) return;
    try {
      const result = await executeWorkflow(wf.id, { robot_id: 'RC-001' });
      currentWorkflows.refresh();
      if (result.run_id) setStartedRunId(result.run_id);
      showNotification(result.message || (vi ? 'Đã gửi workflow.' : 'Workflow dispatched.'));
    } catch (err) {
      showNotification(`${vi ? 'Không gửi được workflow' : 'Could not dispatch workflow'}: ${err.message}`);
    }
  };

  const handleViewWorkflow = async (id) => {
    try {
      setViewingWorkflow(await fetchWorkflowById(id));
    } catch (err) {
      showNotification(`${vi ? 'Không mở được sơ đồ workflow' : 'Could not open workflow diagram'}: ${err.message}`);
    }
  };

  const listedWorkflows = [...workflows, ...guestScenarios];

  return (
    <div
      className="flex h-full min-h-0 w-full flex-col overflow-hidden"
      style={{ color: '#252823' }}
    >
      <ToastNotification message={notification} onClose={dismissToast} />

      <div
        className="px-3 sm:px-5 py-2 border-b flex flex-wrap items-center justify-between gap-2 shrink-0 select-none"
        style={{ minHeight: 'var(--admin-header-height, 4rem)', backgroundColor: '#FAF6EB', borderColor: 'var(--admin-header-border, #E2D8C8)' }}
      >
        <div role="group" aria-label={rc('Workflow views')} className="flex flex-wrap items-center gap-1.5">
          {[
            { view: 'list', label: 'Workflow list', count: listedWorkflows.length },
            { view: 'history', label: 'Run history' },
            { view: 'simulator', label: 'Simulator' },
          ].map(({ view, label, count }) => {
            const active = activeView === view;
            return (
              <button
                key={view}
                type="button"
                aria-pressed={active}
                onClick={() => setActiveView(view)}
                className={`px-3.5 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer flex items-center gap-2 ${active
                  ? 'bg-[#9E8055] text-white shadow-xs'
                  : 'text-[#252823] hover:bg-[#FAF6EB] border border-transparent hover:border-[#D3BF9C]'
                  }`}
              >
                <span>{rc(label)}</span>
                {count != null && (
                  <span className={`text-[10px] font-mono px-1.5 py-0.2 rounded-full ${active ? 'bg-white/20 text-white' : 'bg-[#FAF6EB] text-[#252823] border border-[#D3BF9C]'
                    }`}>
                    {count}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {activeView === 'list' && (
          <div className="flex items-center gap-2">
            <button type="button" onClick={editing.openRouteWorkflow} className="rounded-lg border border-cyan-800 px-3 py-1.5 text-xs font-bold text-cyan-900">{rc('New route workflow')}</button>
            <button
              type="button"
              onClick={editing.openCreate} title={rc('New workflow')} aria-label={rc('New workflow')}
              className="px-3.5 py-1.5 rounded-lg text-xs font-bold border cursor-pointer transition-colors whitespace-nowrap shrink-0 flex items-center gap-1.5 shadow-2xs hover:bg-[#3A3D36]"
              style={{ backgroundColor: '#252823', color: '#FFFFFF', borderColor: '#252823' }}
            >
              <Plus className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">{rc('New workflow')}</span>
            </button>
          </div>
        )}
      </div>

      {/* Content Body: Simulator Studio hoặc Workflow Cards Grid */}
      {activeView === 'simulator' ? (
        <div className="flex-1 min-h-0 overflow-hidden">
          <WorkflowSimulatorStudio
            workflows={workflows}
            routes={routes}
            guestScenarios={guestScenarios}
            initialWorkflowId={simulatingWorkflow?.id || (workflows.length > 0 ? workflows[0].id : null)}
            onClose={() => {
              setActiveView('list');
              if (!simulatingWorkflow?.guestDemo) loadData();
            }}
            onNotify={showNotification}
            onWorkflowUpdated={(updatedWf) => {
              if (!updatedWf || !updatedWf.id) return;
              setWorkflows((prev) =>
                prev.map((w) => (w.id === updatedWf.id ? updatedWf : w))
              );
            }}
          />
        </div>
      ) : activeView === 'history' ? (
        <div className="flex-1 min-h-0 overflow-y-auto custom-scrollbar p-4 sm:p-5" style={{ backgroundColor: '#FAF6EB' }}>
          <WorkflowRunHistory />
        </div>
      ) : (
        <div className="flex-1 min-h-0 overflow-y-auto custom-scrollbar p-4 sm:p-5 space-y-4" style={{ backgroundColor: '#FAF6EB' }}>
          <WorkflowCurrentStatus current={currentWorkflows} onViewWorkflow={handleViewWorkflow} />
          <WorkflowRunsPanel key={startedRunId || 'latest'} runId={startedRunId || undefined} />
          {/* Workflow Cards Grid - 2 Cột rộng rãi, màu xám #F2ECE1 đồng bộ */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {listedWorkflows.map((wf) => {
              const running = workflowIsRunning(currentWorkflows.data, wf.id);
              const stepCount = wf.steps?.length || 0;
              const displayName = workflowName(wf, language);
              const pendingRoutes = wf.guestDemo || wf.execution_config?.execution_mode !== 'ROBOT' ? 0 : unconfiguredRouteSteps(wf).length;
              const dispatchLabel = rc(wf.execution_config?.execution_mode === 'ROBOT' ? 'Run on robot' : 'Send to screen');
              return (
                <article
                  key={wf.id}
                  className="p-5 rounded-xl border flex flex-col justify-between space-y-3.5 transition-all hover:shadow-md"
                  style={{ backgroundColor: '#F2ECE1', borderColor: '#D3BF9C' }}
                >
                  <div>
                    {/* Top Status & Trigger Header */}
                    <div className="flex items-center justify-between gap-2 mb-2">
                      <span
                        className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[10px] font-bold border"
                        style={{
                          backgroundColor: wf.is_active ? '#FAF6EB' : '#FCFAF4',
                          color: wf.is_active ? '#252823' : '#8A8173',
                          borderColor: '#D3BF9C',
                        }}
                      >
                        <span
                          className="w-1.5 h-1.5 rounded-full"
                          style={{ backgroundColor: wf.is_active ? '#252823' : '#E2D8C8' }}
                        />
                        {rc(wf.guestDemo ? 'Simulation only' : wf.is_active ? 'Active' : 'Inactive')}
                      </span>
                      <span className="text-[10px] font-mono font-medium" style={{ color: '#4E4A42' }}>
                        {!wf.guestDemo && rc(triggerLabels[wf.trigger_type] || 'Manual')}
                      </span>
                    </div>

                    {/* Workflow Title & Description */}
                    <h3 className="font-bold text-sm leading-snug line-clamp-2" style={{ color: '#252823' }}>
                      {displayName}
                    </h3>
                    <p className="text-[11px] line-clamp-2 min-h-[32px] mt-1.5 leading-relaxed" style={{ color: '#4E4A42' }}>
                      {(language === 'EN' ? wf.description_en || wf.description : wf.description) || rc('No description')}
                    </p>
                    {!wf.guestDemo && <p className="mt-2 text-[11px] font-semibold text-stone-600">{executionSummary(wf, language)}</p>}
                    {running && <p className="mt-1 text-xs font-semibold text-amber-900">
                      {vi
                        ? 'Dừng workflow trong mục Workflow hiện tại để chỉnh sửa.'
                        : 'Stop the workflow in Current workflow to edit it.'}
                    </p>}
                    {pendingRoutes > 0 && <p className="mt-1 text-[11px] text-amber-800">
                      {language === 'VI' ? `Chờ gán tuyến cho ${pendingRoutes} bước trên bản đồ xe thật.`
                        : `Assign a route to ${pendingRoutes} ${pendingRoutes === 1 ? 'step' : 'steps'} on the physical map before running.`}
                    </p>}

                    {/* Steps Pipeline Preview */}
                    <div className="mt-3 pt-2.5 border-t flex items-center justify-between text-xs" style={{ borderColor: '#D3BF9C' }}>
                      <span className="text-[11px] font-medium" style={{ color: '#4E4A42' }}>
                        {rc('Steps')} <strong style={{ color: '#252823' }}>{stepCount}</strong>
                      </span>
                      <div className="flex items-center gap-1.5 flex-wrap justify-end">
                        {(wf.steps || []).slice(0, 6).map((s, idx) => (
                          <span
                            key={idx}
                            className="px-2 py-0.5 rounded text-[9.5px] font-mono font-bold border"
                            style={{ backgroundColor: '#FAF6EB', borderColor: '#D3BF9C', color: '#252823' }}
                          >
                            {workflowStepLabel(s.type, language)}
                          </span>
                        ))}
                        {stepCount > 6 && (
                          <span className="text-[10px] font-bold" style={{ color: '#4E4A42' }}>
                            +{stepCount - 6}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Actions Footer */}
                  <div className="pt-2.5 border-t flex items-center justify-between gap-2" style={{ borderColor: '#D3BF9C' }}>
                    {/* Left: Execution Triggers */}
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => handleTestRun(wf)}
                        className="px-2.5 py-1.5 rounded-lg text-xs font-bold border cursor-pointer hover:bg-[#FAF6EB] transition-colors flex items-center gap-1.5 shadow-2xs"
                        style={{ backgroundColor: '#FAF6EB', borderColor: '#D3BF9C', color: '#252823' }}
                        aria-label={`${rc('Simulator')} · ${displayName}`}
                      >
                        <Play className="w-3 h-3 fill-[#252823] text-[#252823]" />
                        <span>{rc('Simulator')}</span>
                      </button>
                      {!wf.guestDemo && <button
                        type="button"
                        disabled={pendingRoutes > 0 || running || !wf.is_active}
                        onClick={() => handleDispatchToRobot(wf)}
                        className="px-2.5 py-1.5 rounded-lg text-xs font-bold border cursor-pointer hover:bg-[#3A3D36] transition-colors flex items-center gap-1.5 shadow-2xs disabled:opacity-50 disabled:cursor-not-allowed"
                        style={{ backgroundColor: '#252823', borderColor: '#252823', color: '#FFFFFF' }}
                        title={`${rc('Run workflow')} · ${dispatchLabel}`}
                      >
                        <Send className="w-3 h-3" />
                        <span>{dispatchLabel}</span>
                      </button>}
                    </div>

                    {/* Right: Management Controls */}
                    <div className="flex items-center gap-1">
                      {!wf.guestDemo && <button
                        type="button"
                        onClick={() => handleToggleActive(wf)}
                        className="p-1.5 rounded-lg border cursor-pointer hover:bg-[#FAF6EB] transition-colors"
                        style={{ backgroundColor: '#FAF6EB', borderColor: '#D3BF9C' }}
                        title={rc(wf.is_active ? 'Disable workflow' : 'Enable workflow')}
                      >
                        <Power className={`w-3.5 h-3.5 ${wf.is_active ? 'text-emerald-700' : 'text-[#4E4A42]'}`} />
                      </button>}
                      <button
                        type="button"
                        onClick={() => handleEdit(wf)}
                        disabled={running}
                        className="p-1.5 rounded-lg border cursor-pointer hover:bg-[#FAF6EB] transition-colors disabled:cursor-not-allowed disabled:opacity-50"
                        style={{ backgroundColor: '#FAF6EB', borderColor: '#D3BF9C', color: '#252823' }}
                        title={rc(wf.guestDemo ? 'Edit guest scenario' : 'Edit workflow')}
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                      </button>
                      {!wf.guestDemo && <button
                        type="button"
                        onClick={() => handleDeleteWorkflow(wf.id, wf.name)}
                        disabled={running}
                        className="p-1.5 rounded-lg border cursor-pointer hover:bg-red-100 hover:border-red-300 hover:text-red-700 transition-colors disabled:cursor-not-allowed disabled:opacity-50"
                        style={{ backgroundColor: '#FAF6EB', borderColor: '#D3BF9C', color: '#4E4A42' }}
                        title={rc('Delete workflow')}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>}
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        </div>
      )}

      {editingGuest && (
        <GuestScenarioEditor scenario={editingGuest.scenario} initialCopy={editingGuest.copy} language={language}
          onSave={handleSaveGuest} onClose={() => setEditingGuest(null)} />
      )}

      {/* MODAL 1: WORKFLOW BUILDER (Scratch-style block editor) */}
      <WorkflowBuilderModal
        isOpen={Boolean(editingWorkflow || viewingWorkflow)}
        workflow={viewingWorkflow || editingWorkflow}
        readOnly={Boolean(viewingWorkflow)}
        currentWorkflows={currentWorkflows}
        workflows={workflows}
        onSelectWorkflow={(id) => {
          const selected = workflows.find((item) => item.id === id);
          if (selected) handleEdit(selected);
        }}
        waypoints={waypoints}
        routes={routes}
        isLoading={isSaving}
        saveError={saveError}
        onClose={() => {
          if (viewingWorkflow) {
            setViewingWorkflow(null);
            return;
          }
          editing.close();
        }}
        onSave={handleSaveWorkflow}
        canUndo={editing.canUndo}
        onUndo={editing.undo}
        onWorkflowChange={editing.replaceWorkflow}
        onRemoveStep={editing.removeStep}
        onStepParamChange={editing.changeStepParam}
        onWorkflowMetaChange={editing.changeMeta}
      />

      {/* MODAL 2: WORKFLOW SIMULATOR (Live Robot reactions & laptop audio) */}
      <WorkflowSimulatorModal
        workflow={simulatingWorkflow}
        isOpen={isSimulatorOpen}
        onClose={() => {
          setIsSimulatorOpen(false);
          setSimulatingWorkflow(null);
        }}
      />
    </div>
  );
};
