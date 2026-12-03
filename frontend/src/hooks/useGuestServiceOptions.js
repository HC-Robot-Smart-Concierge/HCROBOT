import { useEffect, useState } from 'react';

export function useGuestServiceOptions(catalog, enabled = true) {
  const [options, setOptions] = useState([]);
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    fetch(`/api/v1/operations/service-options/${catalog}`, { cache: 'no-store', signal: controller.signal })
      .then((response) => {
        if (!response.ok) throw new Error('Could not load service options');
        return response.json();
      })
      .then((items) => {
        if (!controller.signal.aborted) setOptions(items);
      })
      .catch(() => {
        if (!controller.signal.aborted) setOptions([]);
      });
    return () => controller.abort();
  }, [catalog, enabled]);
  return options;
}

export function useTaxiPartners(enabled) {
  const colors = { mailinh: 'emerald', vinasun: 'red', tiensa: 'amber', airport_taxi: 'blue' };
  return useGuestServiceOptions('taxi', enabled).map((row) => ({
    id: row.code, name: row.name_vi, nameEn: row.name_en, hotline: row.hotline ?? '',
    shortCode: row.short_code, desc: row.description_vi, descEn: row.description_en,
    color: colors[row.code] ?? 'blue',
  }));
}
