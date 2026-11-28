import { useCallback, useEffect, useRef, useState } from 'react';

export function useTemporaryNotification(defaultDuration = 3500) {
  const [notification, setNotification] = useState(null);
  const timeoutRef = useRef(null);

  const clearTimer = useCallback(() => {
    clearTimeout(timeoutRef.current);
    timeoutRef.current = null;
  }, []);

  useEffect(() => clearTimer, [clearTimer]);

  const dismiss = useCallback(() => {
    clearTimer();
    setNotification(null);
  }, [clearTimer]);

  const show = useCallback((message, duration = defaultDuration) => {
    clearTimer();
    setNotification(message);
    timeoutRef.current = setTimeout(dismiss, duration);
  }, [clearTimer, defaultDuration, dismiss]);

  return [notification, show, dismiss];
}
