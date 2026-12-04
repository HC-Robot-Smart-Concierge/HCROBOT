export function formatScenarioTriggers(keywords, matchType) {
  return Array.isArray(keywords) ? keywords.join(matchType === 'regex' ? '\n' : ', ') : '';
}

export function parseScenarioTriggers(text, matchType) {
  const separator = matchType === 'regex' ? /\r?\n/ : ',';
  return text.split(separator).map((entry) => entry.trim()).filter(Boolean);
}

export function buildScenarioActionPayload(form) {
  const original = form.action_type === form.original_action_type ? form.original_action_payload : null;
  const destination = form.destination_key.trim();
  const eyeExpression = form.eye_expression === 'none' ? '' : form.eye_expression;
  const destinationChanged = form.action_type === 'show_map' && destination !== (original?.destination_key || '');
  const eyeChanged = eyeExpression !== (original?.eye_expression || '');
  if (!destinationChanged && !eyeChanged) return original;

  const payload = original && typeof original === 'object' && !Array.isArray(original) ? { ...original } : {};
  if (destinationChanged) {
    if (destination) payload.destination_key = destination;
    else delete payload.destination_key;
  }
  if (eyeChanged) {
    if (eyeExpression) payload.eye_expression = eyeExpression;
    else delete payload.eye_expression;
  }
  return original || Object.keys(payload).length ? payload : null;
}
