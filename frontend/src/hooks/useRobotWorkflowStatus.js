import { useEffect, useRef, useState } from 'react';
import { reportScreenWorkflow } from '../services/workflowApi';

export function useRobotWorkflowStatus(source, workflowId, workflowName, stepTitle, stepIndex, stepId, conversationActivity, runId, onStop, robotId, onRunStatus) {
  const [screenId] = useState(() => globalThis.crypto?.randomUUID?.() ?? `screen-${Date.now()}-${Math.random()}`);
  const sequence = useRef(0);
  const stop = useRef(onStop);
  stop.current = onStop;

  useEffect(() => {
    const controller = new AbortController();
    const publish = () => reportScreenWorkflow({
      screen_id: screenId,
      source,
      sequence: ++sequence.current,
      workflow_id: workflowId || null,
      run_id: runId || undefined,
      workflow_name: workflowName?.slice(0, 200),
      step_title: stepTitle?.slice(0, 250),
      step_index: Number.isInteger(stepIndex) && stepIndex >= 0 ? stepIndex : undefined,
      step_id: stepId?.slice(0, 160),
      conversation_activity: conversationActivity || undefined,
    }, controller.signal, robotId).then(({ stop_requested, run_status }) => {
      if (controller.signal.aborted) return;
      if (stop_requested) stop.current?.();
      else if (run_status?.robot_id === robotId && run_status?.parallel) onRunStatus?.(run_status);
    }).catch(() => {});
    publish();
    const timer = setInterval(publish, 5000);
    return () => {
      clearInterval(timer);
      controller.abort();
    };
  }, [source, screenId, workflowId, workflowName, stepTitle, stepIndex, stepId, conversationActivity, runId, robotId, onRunStatus]);
}
