import { useEffect, useState } from 'react';

export function reduceMedia(browser) {
  const connection = browser?.connection;
  return browser?.onLine === false || connection?.saveData === true
    || ['slow-2g', '2g', '3g'].includes(connection?.effectiveType)
    || connection?.rtt >= 250;
}

export function useKioskBandwidth() {
  const [limited, setLimited] = useState(() => reduceMedia(globalThis.navigator));
  useEffect(() => {
    const update = () => setLimited(reduceMedia(navigator));
    const connection = navigator.connection;
    connection?.addEventListener?.('change', update);
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    return () => {
      connection?.removeEventListener?.('change', update);
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
    };
  }, []);
  return limited;
}
