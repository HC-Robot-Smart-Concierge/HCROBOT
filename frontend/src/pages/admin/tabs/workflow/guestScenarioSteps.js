export const GUEST_ACTIONS = {
  message: { label: 'Show message', type: 'SHOW' },
  greet: { label: 'Greet guest', type: 'GREET' },
  dialogue: { label: 'Dialogue', type: 'COMMUNICATE' },
  room: { label: 'Enter room number', type: 'LISTEN' },
  pin: { label: 'Enter demo PIN', type: 'SHOW' },
  directory: { label: 'Show taxi directory', type: 'SHOW' },
  directions: { label: 'Show directions QR', type: 'SHOW' },
  ticket: { label: 'Show demo ticket', type: 'CREATE_REQUEST' },
  rating: { label: 'Collect a rating', type: 'FEEDBACK' },
  choice: { label: 'Ask the guest to choose', type: 'CHOICE' },
};

export const GUEST_ROLES = {
  system: 'System', robot: 'Robot', guest: 'Guest', staff: 'Staff',
};

export function guestStepSettings(scene = {}, hasChoices = false) {
  const action = hasChoices ? 'choice'
    : scene.greeting ? 'greet'
      : ['room', 'pin', 'directory', 'directions', 'ticket', 'rating'].find((key) =>
        scene[key === 'directions' ? 'destination' : key])
      || (scene.actor ? 'dialogue' : 'message');
  return {
    action,
    actor: scene.actor || 'system',
    room: scene.room || '302',
    pin: scene.pin || 'correct',
    ticket: scene.ticket || 'DEMO-01',
    destination: scene.destination || 'spa',
    timeout_sec: 0,
  };
}

export function configureGuestScene(settings, original, text) {
  const defaults = guestStepSettings(original, settings.action === 'choice');
  const activities = {
    greet: 'listening', dialogue: settings.actor === 'robot' ? 'listening' : 'talking',
    room: 'requesting', pin: 'requesting', directions: 'readingMap', ticket: 'requesting',
    rating: 'rating', choice: 'choosing',
  };
  return {
    actor: settings.actor,
    activity: settings.action !== 'choice' && original?.activity && settings.action === defaults.action && settings.actor === defaults.actor
      ? original.activity : activities[settings.action] || 'viewing',
    text,
    ...(settings.action === 'room' && { room: settings.room }),
    ...(settings.action === 'pin' && { pin: settings.pin }),
    ...(settings.action === 'directory' && { directory: true }),
    ...(settings.action === 'directions' && { destination: settings.destination }),
    ...(settings.action === 'ticket' && { ticket: settings.ticket }),
    ...(settings.action === 'rating' && { rating: true }),
  };
}

export function guestStepName(settings, scene, translate) {
  if (settings.action === 'message' && scene?.activity === 'approaching') return translate('Guest approaches');
  if (settings.action === 'dialogue') {
    const roles = { robot: 'Robot reply', guest: 'Guest reply', staff: 'Staff action' };
    return translate(roles[settings.actor] || 'Dialogue');
  }
  return translate(GUEST_ACTIONS[settings.action].label);
}
