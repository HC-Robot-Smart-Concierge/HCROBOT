import { ToastNotification } from '../../../components/dashboard/ToastNotification';
import { useTemporaryNotification } from '../../../hooks/useTemporaryNotification';
import React, { useState, useEffect, useMemo } from 'react';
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
  fetchGuestScenarioCopies,
  saveGuestScenarioCopy,
  saveWorkflow,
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
import { executionError, executionSummary, workflowName, workflowStepLabel } from '../../../utils/workflowExecution';
import { explicitLinks } from '../../../utils/workflowGraph';
import { useWorkflowEditing } from './workflow/useWorkflowEditing';
import { expandWorkflowRoutes, unconfiguredRouteSteps } from '../../../utils/physicalMapRoute';
import { stepSetup } from '../../../utils/workflowStepSetup';
import { WorkflowRunsPanel } from './workflow/WorkflowRunsPanel';

export { OTTO_STEP_TYPES };

const triggerLabels = {
  AUTO_DETECT: 'Automatic detection',
  GUEST_TAP: 'Guest touch',
  KIOSK_TOUCH: 'Kiosk touch',
  SCHEDULE: 'Scheduled',
  PATROL_LOOP: 'Patrol loop',
};
const olderGuestTemplateIds = new Set(['wf-03-room-service', 'wf-04-call-staff', 'wf-08-wakeup']);

export const AdminWorkflowTab = () => {
  const rc = useRobotControlText();
  const { language } = useLanguage();
  const [guestCopies, setGuestCopies] = useState(null);
  const guestScenarios = useMemo(() => buildGuestJourneys(language, guestCopies || {}), [language, guestCopies]);
  const [editingGuest, setEditingGuest] = useState(null);
  const [workflows, setWorkflows] = useState([]);
  const [showOlderTemplates, setShowOlderTemplates] = useState(false);
  const [routes, setRoutes] = useState([]);
  const [waypoints, setWaypoints] = useState([]);
  const [isLoading, setIsLoading] = useState(false);
  const [notification, showTemporaryMessage, dismissToast] = useTemporaryNotification();
  const [startedRunId, setStartedRunId] = useState(null);

  const [activeView, setActiveView] = useState('list');

  // Editor State
  const [editingWorkflow, setEditingWorkflow] = useState(null);
  const [isEditorOpen, setIsEditorOpen] = useState(false);
  const editing = useWorkflowEditing(setEditingWorkflow, setIsEditorOpen);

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
        setWorkflows(wfList.filter((wf) => !wf.execution_config?.route));
        setRoutes(wfList.filter((wf) => wf.is_active && wf.execution_config?.route));
      } else errors.push(`Không tải được workflow: ${workflowResult.reason.message}`);
      if (waypointResult.status === 'fulfilled') setWaypoints(waypointResult.value || []);
      else errors.push(`Không tải được điểm mốc: ${waypointResult.reason.message}`);
      if (guestResult.status === 'fulfilled') setGuestCopies(guestResult.value);
      else errors.push(rc('Could not load saved guest scenario edits.'));
      if (errors.length) showNotification(errors.join(' · '));
    } catch (err) {
      showNotification(`Lỗi tải dữ liệu: ${err.message}`);
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, []);

  const handleSaveWorkflow = async () => {
    const pendingRoutes = unconfiguredRouteSteps(editingWorkflow);
    for (const step of editingWorkflow.steps || []) {
      if (step.type !== 'FOLLOW_ROUTE') continue;
      if (step.params?.route_id && !routes.some((r) => r.id === step.params.route_id)) { showNotification('Tuyến đã chọn không còn khả dụng. Chọn lại hoặc để trống để cấu hình sau trên Map.'); return; }
      if (!Number.isInteger(step.params.repeat_count) || step.params.repeat_count < 1 || step.params.repeat_count > 100) { showNotification('Số vòng của bước Đi theo tuyến phải từ 1 đến 100.'); return; }
    }
    const configError = executionError(editingWorkflow, { allowDraft: pendingRoutes.length > 0 || !editingWorkflow.is_active, forSave: true });
    if (configError) {
      showNotification(configError);
      return;
    }
    if (!editingWorkflow.name.trim()) {
      showNotification('Vui lòng nhập tên kịch bản workflow');
      return;
    }
    try {
      setIsLoading(true);
      // Canvas links are explicit so steps reached only by a branch never fall through.
      const toSave = explicitLinks(editingWorkflow);
      await saveWorkflow(pendingRoutes.length ? { ...toSave, is_active: false } : toSave);
      showNotification(pendingRoutes.length
        ? `Đã lưu bản nháp "${editingWorkflow.name}". Sang Physical Map → Tuyến đường, chọn workflow và bước để gán tuyến.`
        : `Đã lưu kịch bản "${editingWorkflow.name}" thành công!`);
      setIsEditorOpen(false);
      setEditingWorkflow(null);
      await loadData();
    } catch (err) {
      showNotification('Lỗi khi lưu: ' + err.message);
    } finally {
      setIsLoading(false);
    }
  };

  const handleDeleteWorkflow = async (id, name) => {
    if (!window.confirm(`Xác nhận xóa kịch bản "${name}"?`)) return;
    try {
      setIsLoading(true);
      await deleteWorkflow(id);
      showNotification(`Đã xóa kịch bản "${name}"`);
      await loadData();
    } catch (err) {
      showNotification('Lỗi khi xóa: ' + err.message);
    } finally {
      setIsLoading(false);
    }
  };

  const handleToggleActive = async (wf) => {
    if (!wf.is_active && unconfiguredRouteSteps(wf).length) {
      showNotification('Workflow còn bước chưa có tuyến. Sang Physical Map → Tuyến đường để cấu hình tham số trước khi bật.');
      return;
    }
    try {
      await saveWorkflow({ ...wf, is_active: !wf.is_active });
      await loadData();
    } catch (err) {
      showNotification('Lỗi cập nhật: ' + err.message);
    }
  };

  const hasRunConfiguration = (wf) => {
    const error = executionError(wf);
    if (error) { showNotification(error); return false; }
    if (!wf.steps?.length) { showNotification('Thêm ít nhất một bước trước khi chạy workflow.'); return false; }
    const index = wf.steps.findIndex((step) => !stepSetup(step, routes).ready);
    if (index >= 0) {
      showNotification(`Bước ${index + 1} cần cấu hình: ${stepSetup(wf.steps[index], routes).issues.join(' ')}`);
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
    try { setSimulatingWorkflow(expandWorkflowRoutes(wf, routes)); setActiveView('simulator'); }
    catch (err) { showNotification(err.message); }
  };

  const handleEdit = (workflow) => {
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
      if (result.run_id) setStartedRunId(result.run_id);
      showNotification(result.message || 'Đã gửi workflow.');
    } catch (err) {
      showNotification(`Không gửi được workflow: ${err.message}`);
    }
  };

  const olderTemplates = workflows.filter((workflow) =>
    !workflow.is_active && Boolean(workflow.name_en) && olderGuestTemplateIds.has(workflow.id));
  const currentWorkflows = workflows.filter((workflow) => !olderTemplates.includes(workflow));
  const listedWorkflows = [...currentWorkflows, ...guestScenarios, ...(showOlderTemplates ? olderTemplates : [])];

  return (
    <div
      className="flex h-full min-h-0 w-full flex-col overflow-hidden"
      style={{ color: '#262626' }}
    >
      <ToastNotification message={notification} onClose={dismissToast} />

      <div
        className="px-3 sm:px-5 py-2 border-b flex flex-wrap items-center justify-between gap-2 shrink-0 select-none"
        style={{ minHeight: 'var(--admin-header-height, 4rem)', backgroundColor: '#F2EFE9', borderColor: 'var(--admin-header-border, #BFBFBD)' }}
      >
        <div role="group" aria-label={rc('Workflow views')} className="flex flex-wrap items-center gap-1.5">
          {[
            { view: 'list', label: 'Workflow list', count: listedWorkflows.length },
            { view: 'simulator', label: 'Simulator' },
          ].map(({ view, label, count }) => {
            const active = activeView === view;
            return (
              <button
                key={view}
                type="button"
                aria-pressed={active}
                onClick={() => setActiveView(view)}
                className={`px-3.5 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer flex items-center gap-2 ${
                  active
                    ? 'bg-[#262626] text-white shadow-xs'
                    : 'text-[#262626] hover:bg-[#F2EFE9] border border-transparent hover:border-[#BFBFBD]'
                }`}
              >
                <span>{rc(label)}</span>
                {count != null && (
                  <span className={`text-[10px] font-mono px-1.5 py-0.2 rounded-full ${
                    active ? 'bg-white/20 text-white' : 'bg-[#F2EFE9] text-[#262626] border border-[#BFBFBD]'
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
            className="px-3.5 py-1.5 rounded-lg text-xs font-bold border cursor-pointer transition-colors whitespace-nowrap shrink-0 flex items-center gap-1.5 shadow-2xs hover:bg-[#363636]"
            style={{ backgroundColor: '#262626', color: '#FFFFFF', borderColor: '#262626' }}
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
      ) : (
        <div className="flex-1 min-h-0 overflow-y-auto custom-scrollbar p-4 sm:p-5 space-y-4" style={{ backgroundColor: '#F2EFE9' }}>
        <WorkflowRunsPanel key={startedRunId || 'latest'} runId={startedRunId || undefined} />
        {/* Workflow Cards Grid - 2 Cột rộng rãi, màu xám #E9E5DC đồng bộ */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {listedWorkflows.map((wf) => {
              const stepCount = wf.steps?.length || 0;
              const displayName = workflowName(wf, language);
              const draftSteps = wf.guestDemo ? 0 : unconfiguredRouteSteps(wf).length;
              const dispatchLabel = rc(wf.execution_config?.execution_mode === 'ROBOT' ? 'Run on robot' : 'Send to screen');
              return (
                <article
                  key={wf.id}
                  className="p-5 rounded-xl border flex flex-col justify-between space-y-3.5 transition-all hover:shadow-md"
                  style={{ backgroundColor: '#E9E5DC', borderColor: '#BFBFBD' }}
                >
                  <div>
                    {/* Top Status & Trigger Header */}
                    <div className="flex items-center justify-between gap-2 mb-2">
                      <span
                        className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[10px] font-bold border"
                        style={{
                          backgroundColor: wf.is_active ? '#F2EFE9' : '#FAF8F5',
                          color: wf.is_active ? '#262626' : '#8C8C8C',
                          borderColor: '#BFBFBD',
                        }}
                      >
                        <span
                          className="w-1.5 h-1.5 rounded-full"
                          style={{ backgroundColor: wf.is_active ? '#262626' : '#BFBFBD' }}
                        />
                        {rc(wf.guestDemo ? 'Simulation only' : wf.is_active ? 'Active' : 'Inactive')}
                      </span>
                      <span className="text-[10px] font-mono font-medium" style={{ color: '#8C8C8C' }}>
                        {!wf.guestDemo && rc(triggerLabels[wf.trigger_type] || 'Manual')}
                      </span>
                    </div>

                    {/* Workflow Title & Description */}
                    <h3 className="font-bold text-sm leading-snug line-clamp-2" style={{ color: '#262626' }}>
                      {displayName}
                    </h3>
                    <p className="text-[11px] line-clamp-2 min-h-[32px] mt-1.5 leading-relaxed" style={{ color: '#8C8C8C' }}>
                      {(language === 'EN' ? wf.description_en || wf.description : wf.description) || rc('No description')}
                    </p>
                    {!wf.guestDemo && <p className="mt-2 text-[11px] font-semibold text-stone-600">{executionSummary(wf, language)}</p>}
                    {draftSteps > 0 && <p className="mt-1 text-[11px] text-amber-800">
                      {language === 'VI' ? `Bản nháp · Chờ gán tuyến cho ${draftSteps} bước trên bản đồ xe thật.`
                        : `Draft · Assign a route to ${draftSteps} ${draftSteps === 1 ? 'step' : 'steps'} on the physical map.`}
                    </p>}

                    {/* Steps Pipeline Preview */}
                    <div className="mt-3 pt-2.5 border-t flex items-center justify-between text-xs" style={{ borderColor: '#BFBFBD' }}>
                      <span className="text-[11px] font-medium" style={{ color: '#8C8C8C' }}>
                        {rc('Steps')} <strong style={{ color: '#262626' }}>{stepCount}</strong>
                      </span>
                      <div className="flex items-center gap-1.5 flex-wrap justify-end">
                        {(wf.steps || []).slice(0, 6).map((s, idx) => (
                          <span
                            key={idx}
                            className="px-2 py-0.5 rounded text-[9.5px] font-mono font-bold border"
                            style={{ backgroundColor: '#F2EFE9', borderColor: '#BFBFBD', color: '#262626' }}
                          >
                            {workflowStepLabel(s.type, language)}
                          </span>
                        ))}
                        {stepCount > 6 && (
                          <span className="text-[10px] font-bold" style={{ color: '#8C8C8C' }}>
                            +{stepCount - 6}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Actions Footer */}
                  <div className="pt-2.5 border-t flex items-center justify-between gap-2" style={{ borderColor: '#BFBFBD' }}>
                    {/* Left: Execution Triggers */}
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => handleTestRun(wf)}
                        className="px-2.5 py-1.5 rounded-lg text-xs font-bold border cursor-pointer hover:bg-[#F2EFE9] transition-colors flex items-center gap-1.5 shadow-2xs"
                        style={{ backgroundColor: '#F2EFE9', borderColor: '#BFBFBD', color: '#262626' }}
                        aria-label={`${rc('Simulator')} · ${displayName}`}
                      >
                        <Play className="w-3 h-3 fill-[#262626] text-[#262626]" />
                        <span>{rc('Simulator')}</span>
                      </button>
                      {!wf.guestDemo && <button
                        type="button"
                        onClick={() => handleDispatchToRobot(wf)}
                        className="px-2.5 py-1.5 rounded-lg text-xs font-bold border cursor-pointer hover:bg-[#363636] transition-colors flex items-center gap-1.5 shadow-2xs"
                        style={{ backgroundColor: '#262626', borderColor: '#262626', color: '#FFFFFF' }}
                        title={dispatchLabel}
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
                        className="p-1.5 rounded-lg border cursor-pointer hover:bg-[#F2EFE9] transition-colors"
                        style={{ backgroundColor: '#F2EFE9', borderColor: '#BFBFBD' }}
                        title={rc(wf.is_active ? 'Disable workflow' : 'Enable workflow')}
                      >
                        <Power className={`w-3.5 h-3.5 ${wf.is_active ? 'text-emerald-700' : 'text-[#8C8C8C]'}`} />
                      </button>}
                      <button
                        type="button"
                        onClick={() => handleEdit(wf)}
                        className="p-1.5 rounded-lg border cursor-pointer hover:bg-[#F2EFE9] transition-colors"
                        style={{ backgroundColor: '#F2EFE9', borderColor: '#BFBFBD', color: '#262626' }}
                        title={rc(wf.guestDemo ? 'Edit guest scenario' : 'Edit workflow')}
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                      </button>
                      {!wf.guestDemo && <button
                        type="button"
                        onClick={() => handleDeleteWorkflow(wf.id, wf.name)}
                        className="p-1.5 rounded-lg border cursor-pointer hover:bg-red-100 hover:border-red-300 hover:text-red-700 transition-colors"
                        style={{ backgroundColor: '#F2EFE9', borderColor: '#BFBFBD', color: '#8C8C8C' }}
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
        {olderTemplates.length > 0 && (
          <button type="button" aria-expanded={showOlderTemplates}
            onClick={() => setShowOlderTemplates((visible) => !visible)}
            className="rounded-lg border border-[#BFBFBD] bg-[#FAF8F5] px-3 py-2 text-xs font-bold">
            {rc('Older workflow templates')} ({olderTemplates.length})
          </button>
        )}
      </div>
      )}

      {editingGuest && (
        <GuestScenarioEditor scenario={editingGuest.scenario} initialCopy={editingGuest.copy} language={language}
          onSave={handleSaveGuest} onClose={() => setEditingGuest(null)} />
      )}

      {/* MODAL 1: WORKFLOW BUILDER (Scratch-style block editor) */}
      <WorkflowBuilderModal
        isOpen={isEditorOpen}
        workflow={editingWorkflow}
        workflows={workflows}
        onSelectWorkflow={(id) => {
          const selected = workflows.find((item) => item.id === id);
          if (selected) editing.openEdit(selected);
        }}
        waypoints={waypoints}
        routes={routes}
        onRouteSaved={(route) => setRoutes((previous) => [...previous.filter((r) => r.id !== route.id), route])}
        isLoading={isLoading}
        onClose={() => {
          setIsEditorOpen(false);
          setEditingWorkflow(null);
        }}
        onSave={handleSaveWorkflow}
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
