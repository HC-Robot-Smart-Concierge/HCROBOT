import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Background, BaseEdge, ConnectionMode, ControlButton, Controls, MarkerType, MiniMap, ReactFlow, applyNodeChanges, getSmoothStepPath } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import {
  BATTERY, ESCORT_HANDLE, GUEST_EVENT, setBatteryBranch, appendStep, canConnectConversationOutput, canConnectEscort, conversationReturnTargets, enableParallel, eventBranch, connect, disconnect, markSelected, removeStep, setBatteryThreshold, setPosition, workflowToGraph,
} from '../../../../../utils/workflowGraph';
import { LANE_TYPES, laneIssues, parallelOf, runsForever } from '../../../../../utils/workflowLanes';
import { stepSetup } from '../../../../../utils/workflowStepSetup';
import { BATTERY_COLOR, COMMUNICATE_LABELS_EN, ERROR_COLOR, GUEST_COLOR, NODE_TYPES, OK_COLOR, SCREEN_COLOR } from './WorkflowCanvasNodes';
import { NodePalette, createChargerStep, createStep } from './NodePalette';
import { Plus, Maximize, LayoutGrid } from 'lucide-react';
import { useRobotControlText } from '../../../../../context/RobotControlLanguage';
import { useLanguage } from '../../../../../context/LanguageContext';

const LANE_COLORS = { screen: SCREEN_COLOR, guest: GUEST_COLOR, battery: BATTERY_COLOR };
const DELETE_KEYS = ['Backspace', 'Delete'];
const EMPTY_ROUTES = [];

/** The wire back to the ads runs below the nodes instead of behind them. */
function BackEdge({ id, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, label, labelStyle, labelBgStyle, style, markerEnd }) {
  const centerY = Math.max(sourceY, targetY) + 90;
  const [path] = getSmoothStepPath({ sourceX, sourceY, sourcePosition, targetX, targetY, targetPosition, centerY });
  return <BaseEdge id={id} path={path} label={label} labelX={(sourceX + targetX) / 2} labelY={centerY}
    labelStyle={labelStyle} labelBgStyle={labelBgStyle} style={style} markerEnd={markerEnd} />;
}
const EDGE_TYPES = { back: BackEdge };

function edgeStyle(edge) {
  const color = edge.data?.error ? ERROR_COLOR : edge.data?.battery ? BATTERY_COLOR : LANE_COLORS[edge.data?.lane] || OK_COLOR;
  return {
    ...edge, type: edge.data?.back ? 'back' : 'smoothstep', animated: !edge.data?.escort && Boolean(edge.data?.battery || edge.data?.lane),
    style: { stroke: color, strokeWidth: 2, strokeDasharray: edge.data?.escort ? '5 4' : undefined },
    markerEnd: { type: MarkerType.ArrowClosed, color },
    labelStyle: { fontSize: 10, fill: color }, labelBgStyle: { fill: '#fff' },
  };
}

/** Keep auto-laid-out nodes where they are when a structural edit would re-run the layout. */
function freezePositions(workflow, nodes) {
  return nodes.reduce((wf, node) => {
    const unsaved = node.id === BATTERY
      ? !eventBranch(wf, 'LOW_BATTERY')?.ui_position
      : node.type === 'step' && !wf.steps.find((s) => s.step_id === node.id)?.params?.ui_position;
    return unsaved ? setPosition(wf, node.id, node.position) : wf;
  }, workflow);
}

/**
 * n8n-style editor. The parent owns the workflow; every edit returns a whole new
 * workflow through onChange. Links are explicit, so branch-only steps never fall through.
 */
export function WorkflowCanvas({ workflow, routes = EMPTY_ROUTES, selectedId, onSelect, onChange, liveSteps, readOnly = false, compact = false, onExpand }) {
  const rc = useRobotControlText();
  const { language } = useLanguage();
  const guestDemo = Boolean(workflow.guestDemo);
  const robotMode = workflow.execution_config?.execution_mode === 'ROBOT';
  const hasBatteryBranch = Boolean(eventBranch(workflow, 'LOW_BATTERY'));
  const hasParallel = Boolean(parallelOf(workflow));

  const graph = useMemo(() => {
    const { nodes, edges } = workflowToGraph(workflow);
    const parallelIssues = laneIssues(workflow);
    const endless = runsForever(workflow);
    const isParallel = Boolean(parallelOf(workflow));
    const decorated = nodes.map((node) => {
      if (readOnly && onSelect && node.type !== 'start') {
        const onKeyDownCapture = (event) => {
          if (event.key !== 'Enter' && event.key !== ' ') return;
          event.preventDefault();
          event.stopPropagation();
          onSelect(node.id);
        };
        node = { ...node, ariaRole: 'button', domAttributes: { onKeyDownCapture } };
      }
      if (node.type === 'battery') {
        return { ...node, data: { ...node.data, readOnly, onThreshold: readOnly ? undefined : (value) => onChange(setBatteryThreshold(workflow, value)) } };
      }
      if (node.type === 'start') {
        return { ...node, draggable: false, data: { ...node.data, guestDemo, readOnly, onConfigure: onSelect ? () => onSelect(node.id) : undefined } };
      }
      if (node.type !== 'step') return { ...node, draggable: false, selectable: false };
      const issues = guestDemo ? [] : [...stepSetup(node.data.step, routes).issues, ...(parallelIssues[node.id] || [])];
      if (robotMode && !isParallel && node.data.lane !== 'battery' && !LANE_TYPES.robot.has(node.data.step.type)) {
        issues.push(language === 'VI'
          ? 'Bước màn hình: nối vào làn màn hình hoặc nhánh pin yếu.'
          : 'Screen step: connect it to the screen lane or low-battery branch.');
      }
      const { params = {} } = node.data.step;
      const forever = endless && !node.data.lane?.match(/screen|guest|battery/) && (params.repeat_forever === true || params.open_end === true);
      return { ...node, data: { ...node.data, issues, forever } };
    });
    const edgeLabelMapEn = {
      'Có khách': 'Guest detected',
      'Quảng cáo': 'Ads',
      'Lặp lại': 'Repeat',
      'Pin yếu': 'Low battery',
      ...COMMUNICATE_LABELS_EN,
    };
    const localizedEdges = edges.map((edge) => edgeStyle({
      ...edge, label: edge.sourceHandle === 'timeout' ? rc('Timeout')
        : edge.sourceHandle === 'cancel' ? rc('Cancel')
          : language === 'EN' && edgeLabelMapEn[edge.label]
            ? edgeLabelMapEn[edge.label]
            : edge.label,
    }));
    return { nodes: decorated, edges: localizedEdges };
  }, [workflow, routes, robotMode, guestDemo, readOnly, onChange, onSelect, rc, language]);

  const [nodes, setNodes] = useState(() => markSelected(graph.nodes, selectedId));
  const flow = useRef(null);
  const diagramRef = useRef(null);
  const fitAfterLayout = useRef(false);
  useEffect(() => {
    setNodes(markSelected(graph.nodes, selectedId));
    if (!fitAfterLayout.current) return;
    fitAfterLayout.current = false;
    const frame = requestAnimationFrame(() => flow.current?.fitView({ padding: 0.2 }));
    return () => cancelAnimationFrame(frame);
  }, [graph, selectedId]);
  const liveNodes = useMemo(() => nodes.map((node) => {
    const live = liveSteps?.[node.id];
    return node.type === 'step' && live ? { ...node, data: { ...node.data, live } } : node;
  }), [nodes, liveSteps]);

  const [selectedEdgeIds, setSelectedEdgeIds] = useState(() => new Set());
  const edges = useMemo(() => graph.edges.map((edge) => ({ ...edge, selected: selectedEdgeIds.has(edge.id) })),
    [graph.edges, selectedEdgeIds]);

  const commit = useCallback((edit) => onChange(edit(freezePositions(workflow, nodes))), [workflow, nodes, onChange]);

  const onNodesChange = useCallback((changes) => {
    setNodes((current) => applyNodeChanges(changes.filter((c) => c.type !== 'remove'), current));
  }, []);

  const onEdgesChange = useCallback((changes) => {
    const selection = changes.filter((change) => change.type === 'select');
    if (!selection.length) return;
    setSelectedEdgeIds((current) => {
      const next = new Set(current);
      selection.forEach(({ id, selected }) => { if (selected) next.add(id); else next.delete(id); });
      return next;
    });
  }, []);

  const validConnection = ({ source, sourceHandle, target, targetHandle }) => {
    if (source === target || !sourceHandle) return false;
    if (sourceHandle === ESCORT_HANDLE) {
      return (!targetHandle || targetHandle === 'ok') && canConnectEscort(workflow, source, target);
    }
    if (targetHandle === ESCORT_HANDLE) {
      return sourceHandle === 'ok' && canConnectEscort(workflow, target, source);
    }
    if (targetHandle) return false; // Other links must end at a node input.
    const sourceStep = workflow.steps?.find((step) => step.step_id === source);
    const targetStep = workflow.steps?.find((step) => step.step_id === target);
    const returnTargets = sourceHandle === 'skip-feedback' ? conversationReturnTargets(workflow, source) : undefined;
    return canConnectConversationOutput(sourceStep, sourceHandle, targetStep, returnTargets);
  };

  const connectEdge = (drawn) => {
    // A route's right port can also be dragged towards Escort guest.
    const connection = drawn.targetHandle === ESCORT_HANDLE
      ? { source: drawn.target, sourceHandle: ESCORT_HANDLE, target: drawn.source }
      : drawn;
    const next = connect(freezePositions(workflow, nodes), connection);
    const edge = workflowToGraph(next).edges.find(({ source, sourceHandle, target }) =>
      source === connection.source && sourceHandle === connection.sourceHandle && target === connection.target);
    setSelectedEdgeIds(new Set(edge ? [edge.id] : []));
    onSelect(null);
    onChange(next);
    diagramRef.current?.focus({ preventScroll: true });
  };

  const addStep = (step) => {
    const last = nodes.filter((n) => n.type === 'step').reduce((max, n) => Math.max(max, n.position.y), 0);
    commit((wf) => appendStep(wf, step, { x: 260, y: last + 160 }));
    onSelect(step.step_id);
  };

  const deleteSelection = ({ nodes: gone = [], edges: cut = [] }) => {
    // React Flow reports a deleted node's edges too. Commit both changes together.
    if (!gone.length && !cut.length) return;
    setSelectedEdgeIds(new Set());
    const removed = new Set(gone.map((node) => node.id));
    commit((wf) => gone.reduce((acc, node) => removeStep(acc, node.id),
      cut.filter((edge) => !removed.has(edge.source) && !removed.has(edge.target))
        .reduce((acc, edge) => disconnect(acc, edge), wf)));
    if (removed.has(selectedId)) onSelect(null);
  };
  const selectedEdge = edges.find((edge) => edge.selected && edge.deletable !== false);

  return <div ref={diagramRef} tabIndex={-1} className="relative h-full w-full bg-stone-50 outline-none" aria-label={rc('Diagram')}>
    {!readOnly && (guestDemo ? (
      <div className="absolute left-3 top-3 z-10 flex gap-2">
        <button type="button"
          onClick={() => addStep(createStep('SHOW', { title: rc('New scenario step'), params: { guest_scene: { activity: 'viewing' } } }))}
          className="flex items-center gap-1.5 rounded-lg bg-stone-900 px-3 py-2 text-xs font-bold text-white shadow">
          <Plus className="h-3.5 w-3.5" />{rc('Add step')}
        </button>
        <button type="button" onClick={() => {
          fitAfterLayout.current = true;
          onChange({ ...workflow, steps: workflow.steps.map((step) => ({
            ...step, params: { ...step.params, ui_position: undefined },
          })) });
        }} className="flex items-center gap-1.5 rounded-lg border border-[#D3BF9C] bg-white px-3 py-2 text-xs font-bold shadow">
          <LayoutGrid className="h-3.5 w-3.5" />{rc('Auto arrange')}
        </button>
      </div>
    ) : <NodePalette robotMode={robotMode} hasBatteryBranch={hasBatteryBranch} hasParallel={hasParallel} onAdd={addStep}
      onAddBattery={() => { commit((wf) => setBatteryBranch(wf, true, createChargerStep())); onSelect(BATTERY); }}
      onEnableParallel={() => { commit((wf) => enableParallel(wf, createStep)); onSelect(null); }} />)}
    {!readOnly && selectedEdge && <button type="button"
      aria-keyshortcuts="Delete Backspace" title="Delete"
      className="absolute right-3 top-3 z-10 rounded-lg border border-rose-300 bg-white px-3 py-2 text-xs font-bold text-rose-800 shadow hover:bg-rose-50"
      onClick={() => { deleteSelection({ edges: [selectedEdge] }); onSelect(null); }}>
      {rc('Delete connection')}
    </button>}
    <ReactFlow
      onInit={(instance) => { flow.current = instance; }}
      nodes={liveNodes}
      edges={edges}
      onEdgesChange={readOnly ? undefined : onEdgesChange}
      connectionMode={ConnectionMode.Loose}
      isValidConnection={validConnection}
      nodeTypes={NODE_TYPES}
      edgeTypes={EDGE_TYPES}
      onNodesChange={onNodesChange}
      onNodeDragStop={readOnly ? undefined : (_, node) => onChange(setPosition(workflow, node.id, node.position))}
      onConnect={readOnly ? undefined : connectEdge}
      onDelete={readOnly ? undefined : deleteSelection}
      onNodeClick={onSelect ? (_, node) => onSelect(readOnly || node.type !== 'end' ? node.id : null) : undefined}
      onEdgeClick={onSelect ? (_, edge) => onSelect(edge.data?.guestEntry ? GUEST_EVENT : null) : undefined}
      onPaneClick={onSelect ? () => onSelect(null) : undefined}
      nodesDraggable={!readOnly}
      nodesConnectable={!readOnly}
      elementsSelectable={!readOnly}
      deleteKeyCode={readOnly ? null : DELETE_KEYS}
      fitView
      fitViewOptions={{ padding: 0.2 }}
      minZoom={0.2}
      zoomOnScroll={!compact}
      proOptions={{ hideAttribution: true }}
    >
      <Background gap={20} color="#E5DCCD" />
      <Controls showInteractive={false} showFitView={!onExpand}>
        {onExpand && <ControlButton onClick={onExpand} aria-label={language === 'VI' ? 'Mở sơ đồ trong popup' : 'Expand workflow diagram'}
          title={language === 'VI' ? 'Mở sơ đồ trong popup' : 'Expand workflow diagram'}>
          <Maximize />
        </ControlButton>}
      </Controls>
      {!compact && <MiniMap pannable zoomable nodeStrokeWidth={3} />}
    </ReactFlow>
  </div>;
}
