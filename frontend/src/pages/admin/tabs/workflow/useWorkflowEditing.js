import { useCallback, useReducer, useRef } from 'react';
import { executionConfig } from '../../../../utils/workflowExecution';
import { removeStep as removeGraphStep, syncWorkflowExecutionMode } from '../../../../utils/workflowGraph';

/** One starting point; branches, loops and the execution mode are all set inside the editor. */
const newWorkflow = () => ({
  id: `wf-${Date.now().toString(36)}`, name: 'Workflow mới', description: '',
  trigger_type: 'MANUAL', is_active: true,
  execution_config: { ...executionConfig(), ui_start_disconnected: true },
  steps: [],
});

/** Shortcut kept from main: a vehicle workflow already wired route -> wait. */
const newRouteWorkflow = () => ({
  id: `wf-${Date.now().toString(36)}`, name: 'Chạy tuyến trên xe thật', description: '',
  trigger_type: 'MANUAL', is_active: true,
  execution_config: { ...executionConfig(), execution_mode: 'ROBOT' },
  steps: [
    { step_id: 'route', type: 'FOLLOW_ROUTE', title: 'Đi theo tuyến', params: {} },
    { step_id: 'wait', type: 'WAIT', title: 'Chờ tại điểm cuối', params: { duration_sec: 5 } },
  ],
});

const HISTORY_LIMIT = 50;
const EMPTY_EDITOR = { workflow: null, history: [], group: null };

export function workflowEditorReducer(state, action) {
  if (action.type === 'open') return { ...EMPTY_EDITOR, workflow: syncWorkflowExecutionMode(action.workflow) };
  if (action.type === 'close') return EMPTY_EDITOR;
  if (action.type === 'undo') {
    if (!state.history.length) return state;
    return { workflow: state.history.at(-1), history: state.history.slice(0, -1), group: null };
  }
  if (action.type !== 'edit' || !state.workflow) return state;
  const workflow = action.update(state.workflow);
  if (JSON.stringify(workflow) === JSON.stringify(state.workflow)) return state;
  const history = action.group === state.group ? state.history : [...state.history.slice(1 - HISTORY_LIMIT), state.workflow];
  return { workflow, history, group: action.group };
}

export function useWorkflowEditing() {
  const [state, dispatch] = useReducer(workflowEditorReducer, EMPTY_EDITOR);
  const editGroup = useRef(null);
  const edit = useCallback((update) => {
    // One control can update several params in one event. Undo them together.
    if (!editGroup.current) {
      editGroup.current = {};
      queueMicrotask(() => { editGroup.current = null; });
    }
    dispatch({ type: 'edit', update, group: editGroup.current });
  }, []);
  const open = useCallback((workflow) => dispatch({ type: 'open', workflow }), []);
  const close = useCallback(() => dispatch({ type: 'close' }), []);
  const undo = useCallback(() => dispatch({ type: 'undo' }), []);
  const openCreate = useCallback(() => open(newWorkflow()), [open]);
  const openRouteWorkflow = useCallback(() => open(newRouteWorkflow()), [open]);
  const replaceWorkflow = useCallback((next) => edit(() => syncWorkflowExecutionMode(next)), [edit]);

  const removeStep = useCallback((index) => edit((prev) => {
    const step = prev.steps[index];
    return step ? syncWorkflowExecutionMode(removeGraphStep(prev, step.step_id)) : prev;
  }), [edit]);

  const changeStepParam = useCallback((stepIndex, paramKey, val) => edit((prev) => {
    if (!prev.steps[stepIndex]) return prev;
    const steps = [...prev.steps];
    steps[stepIndex] = { ...steps[stepIndex], params: { ...(steps[stepIndex].params || {}), [paramKey]: val } };
    return syncWorkflowExecutionMode({ ...prev, steps });
  }), [edit]);

  const changeMeta = useCallback((key, val) => edit((prev) => ({ ...prev, [key]: val })), [edit]);

  return {
    workflow: state.workflow, canUndo: state.history.length > 0, undo, close,
    openCreate, openEdit: open, openRouteWorkflow, replaceWorkflow, removeStep, changeStepParam, changeMeta,
  };
}
