import { useEffect, useState } from 'react';
import { fetchServiceRecommendations } from '../services/aiApi';
import { usesAiRecommendations } from '../utils/workflowFlow';

export function useWorkflowPreviewRecommendations(step, cue, language) {
  const [result, setResult] = useState(null);
  const key = usesAiRecommendations(step) ? `${cue}:${step.step_id}:${language}` : null;

  useEffect(() => {
    if (!key) return undefined;
    const controller = new AbortController();
    const done = (items) => {
      if (controller.signal.aborted) return;
      clearTimeout(timeout);
      setResult({ key, items: Array.isArray(items) ? items : [] });
    };
    const timeout = setTimeout(() => {
      done([]);
      controller.abort();
    }, 1800);
    fetchServiceRecommendations({ language, ageGroup: 'unknown', gender: 'unknown', signal: controller.signal })
      .then(done).catch(() => done([]));
    return () => {
      clearTimeout(timeout);
      controller.abort();
    };
  }, [key, language]);

  return { items: key && result?.key === key ? result.items : [], ready: !key || result?.key === key };
}
