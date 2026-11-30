import { useCallback } from 'react';
import { createStep } from './canvas/NodePalette';
import { executionConfig } from '../../../../utils/workflowExecution';
import { removeStep as removeGraphStep } from '../../../../utils/workflowGraph';

/** One starting point; branches, loops and the execution mode are all set inside the editor. */
const newWorkflow = () => ({
  id: `wf-${Date.now().toString(36)}`, name: 'Workflow mới', description: '',
  trigger_type: 'MANUAL', is_active: true,
  execution_config: { ...executionConfig(), execution_mode: 'ROBOT' },
  steps: [{ ...createStep('FOLLOW_ROUTE', { title: 'Đi theo tuyến' }) }],
});

/** Editor actions of the workflow tab (moved out of AdminWorkflowTab, same behavior). */
export function useWorkflowEditing(setEditingWorkflow, setIsEditorOpen) {
  const open = useCallback((workflow) => { setEditingWorkflow(workflow); setIsEditorOpen(true); }, [setEditingWorkflow, setIsEditorOpen]);
  const openCreate = useCallback(() => open(newWorkflow()), [open]);
  const openEdit = useCallback((wf) => open(JSON.parse(JSON.stringify(wf))), [open]);

  const replaceWorkflow = useCallback((next) => setEditingWorkflow(next), [setEditingWorkflow]);

  // Removing a step also clears every link that pointed at it (canvas links are explicit).
  const removeStep = useCallback((index) => setEditingWorkflow((prev) =>
    removeGraphStep(prev, prev.steps[index]?.step_id)), [setEditingWorkflow]);

  // Functional update: one edit may change several params in a row (e.g. picking a MOVE target)
  const changeStepParam = useCallback((stepIndex, paramKey, val) => setEditingWorkflow((prev) => {
    const steps = [...prev.steps];
    steps[stepIndex] = { ...steps[stepIndex], params: { ...(steps[stepIndex].params || {}), [paramKey]: val } };
    return { ...prev, steps };
  }), [setEditingWorkflow]);

  const changeMeta = useCallback((key, val) => setEditingWorkflow((prev) => ({ ...prev, [key]: val })), [setEditingWorkflow]);

  return { openCreate, openEdit, replaceWorkflow, removeStep, changeStepParam, changeMeta };
}
