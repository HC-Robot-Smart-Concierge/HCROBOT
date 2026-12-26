import React, { useId, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { useLanguage } from '../../../context/LanguageContext';
import { liveStepsForWorkflow } from '../../../utils/workflowLiveStatus';
import { WorkflowDeviceCards } from './workflow/WorkflowCurrentStatus';
import { WorkflowDiagramPanel } from './workflow/WorkflowDiagramPanel';
import { WorkflowCanvas } from './workflow/canvas/WorkflowCanvas';

const TAB_DEVICES = { screen: ['kiosk'], robot: ['robot'] };
export function PhysicalMapRunDetail({ workflow, current, screenOnly, routes, waypoints }) {
  const { language } = useLanguage();
  const vi = language === 'VI';
  const id = useId();
  const [activeTab, setActiveTab] = useState(screenOnly ? 'screen' : 'robot');
  const [expanded, setExpanded] = useState(false);
  const [selectedId, setSelectedId] = useState(null);
  const diagramDialog = useRef(null);
  const tabs = [['screen', vi ? 'Màn hình' : 'Screen'], ['robot', 'Robot'], ['workflow', 'Workflow']];
  const liveSteps = liveStepsForWorkflow({ robot: current?.data?.robot, kiosk: current?.data?.kiosk }, workflow.id);

  const expandDiagram = (nodeId = null) => {
    const dialog = diagramDialog.current;
    if (!dialog || dialog.open) return;
    setSelectedId(nodeId);
    dialog.showModal();
    setExpanded(true);
  };

  const closeDiagram = () => {
    diagramDialog.current?.close();
    setExpanded(false);
  };

  const handleTabKey = (event, tab) => {
    const index = tabs.findIndex(([key]) => key === tab);
    let nextIndex;
    if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = tabs.length - 1;
    else if (event.key === 'ArrowLeft') nextIndex = (index + tabs.length - 1) % tabs.length;
    else if (event.key === 'ArrowRight') nextIndex = (index + 1) % tabs.length;
    else return;
    event.preventDefault();
    const [next] = tabs[nextIndex];
    setActiveTab(next);
    document.getElementById(`${id}-${next}`)?.focus();
  };

  return <section aria-labelledby={`${id}-heading`} className="rounded-xl border border-[#D3BF9C] bg-white p-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 id={`${id}-heading`} className="text-sm font-bold text-stone-800">{vi ? 'Chi tiết lượt chạy' : 'Run details'}</h3>
      <div role="tablist" aria-labelledby={`${id}-heading`} className="inline-flex max-w-full flex-wrap rounded-lg border border-[#D3BF9C] bg-stone-100 p-0.5 text-xs font-semibold">
        {tabs.map(([key, label]) => {
          const selected = activeTab === key;
          return <button key={key} id={`${id}-${key}`} type="button" role="tab" aria-selected={selected}
            aria-controls={`${id}-panel`} tabIndex={selected ? 0 : -1}
            onClick={() => setActiveTab(key)} onKeyDown={(event) => handleTabKey(event, key)}
            className={`rounded-md px-2 py-1.5 ${selected ? 'bg-[#155f55] text-[#FFFFFF] shadow-sm' : 'text-[#252823] hover:bg-white'}`}>
            {label}
          </button>;
        })}
      </div>
    </div>
    <div id={`${id}-panel`} role="tabpanel" aria-labelledby={`${id}-${activeTab}`}>
      {activeTab === 'workflow' ? (
        <div className="mt-3 space-y-2">
          <h4 className="break-words text-xs font-semibold text-stone-800">{workflow.name}</h4>
          {Array.isArray(workflow.steps) ? <div className="h-64 overflow-hidden rounded-lg border border-[#E0D0B4]">
            <WorkflowCanvas workflow={workflow} routes={routes} onSelect={(nodeId) => { if (nodeId) expandDiagram(nodeId); }}
              readOnly compact onExpand={() => expandDiagram()} liveSteps={liveSteps} />
          </div> : <p className="text-xs text-stone-600">{vi ? 'Chưa có sơ đồ workflow.' : 'Workflow diagram unavailable.'}</p>}
        </div>
      ) : <WorkflowDeviceCards current={current} workflow={workflow} deviceKeys={TAB_DEVICES[activeTab]} />}
    </div>
    <dialog ref={diagramDialog} aria-labelledby={`${id}-diagram-title`}
      onClose={(event) => { if (!event.currentTarget.open) setExpanded(false); }}
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        closeDiagram();
      }}
      className="m-auto h-[85dvh] max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-6xl overflow-hidden rounded-2xl border border-[#D3BF9C] bg-white p-0 text-stone-900 shadow-2xl backdrop:bg-black/50">
      <div className="flex h-full flex-col">
        <header className="flex shrink-0 items-center justify-between gap-3 border-b border-[#E0D0B4] px-4 py-3">
          <h3 id={`${id}-diagram-title`} className="min-w-0 break-words text-sm font-bold">{workflow.name}</h3>
          <button type="button" onClick={closeDiagram}
            className="flex shrink-0 items-center gap-1.5 rounded-md border border-[#D3BF9C] px-2.5 py-1.5 text-xs font-semibold hover:bg-stone-100">
            <X className="h-4 w-4" aria-hidden="true" />{vi ? 'Đóng' : 'Close'}
          </button>
        </header>
        {expanded && <WorkflowDiagramPanel workflow={workflow} routes={routes} waypoints={waypoints} liveSteps={liveSteps}
          selectedId={selectedId} onSelect={setSelectedId} readOnly />}
      </div>
    </dialog>
  </section>;
}
