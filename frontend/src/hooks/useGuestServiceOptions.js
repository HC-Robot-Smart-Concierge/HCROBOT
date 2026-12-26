import { useCallback, useEffect, useMemo, useState } from 'react';

const EMPTY = { items: [], loading: true, error: false };

export function preserveCatalogOnError(prev) {
  const existingItems = Array.isArray(prev?.items) ? prev.items : [];
  return {
    items: existingItems,
    loading: false,
    error: existingItems.length === 0,
  };
}

export function useGuestCatalog(catalog, enabled = true) {
  const [state, setState] = useState(EMPTY);
  const [revision, setRevision] = useState(0);
  const refresh = useCallback(() => setRevision((v) => v + 1), []);
  useEffect(() => {
    if (!enabled) return;
    let controller;
    const load = async () => {
      if (controller) return;
      controller = new AbortController();
      const { signal } = controller;
      const timeout = setTimeout(() => controller.abort(), 15000);
      try {
        const response = await fetch(`/api/v1/operations/service-options/${catalog}`, { cache: 'no-store', signal });
        if (!response.ok) throw new Error('Could not load service options');
        const items = await response.json();
        if (!Array.isArray(items)) throw new Error('Invalid service options');
        if (!signal.aborted) setState({ items, loading: false, error: false });
      } catch {
        if (!disposed) {
          setState(preserveCatalogOnError);
        }
      } finally {
        clearTimeout(timeout);
        controller = null;
      }
    };
    let disposed = false;
    setState(EMPTY);
    load();
    const visibleRefresh = () => { if (!document.hidden) load(); };
    const timer = setInterval(visibleRefresh, 30000);
    window.addEventListener('focus', visibleRefresh);
    return () => {
      disposed = true;
      controller?.abort();
      clearInterval(timer);
      window.removeEventListener('focus', visibleRefresh);
    };
  }, [catalog, enabled, revision]);
  return { ...(enabled ? state : EMPTY), refresh };
}

export function useGuestServiceOptions(catalog, enabled = true) {
  return useGuestCatalog(catalog, enabled).items;
}

export function useDiningCatalog() {
  const catalog = useGuestCatalog('dining');
  const categories = useMemo(() => Array.from(new Map(
    catalog.items.map(({ menu_id: id, menu_name: name }) => [id, { id, name }])
  ).values()), [catalog.items]);
  return { ...catalog, categories };
}

export function useCatalogCategories(items, labels, fallbackIcon) {
  return useMemo(() => [...new Set(items.map((item) => item.category))].map((id) =>
    labels.find((cat) => cat.id === id) || { id, name: id, nameVi: id, nameEn: id, icon: fallbackIcon }
  ), [items, labels, fallbackIcon]);
}

export function catalogMessage({ loading, error }, isEn) {
  if (loading) return isEn ? 'Loading menu…' : 'Đang tải danh mục…';
  if (error) return isEn ? 'Could not load the menu. Retrying soon.' : 'Chưa tải được danh mục. Robot sẽ tự thử lại.';
  return isEn ? 'No options are available right now.' : 'Hiện chưa có mục nào đang phục vụ.';
}

export function catalogChangedMessage(isEn) {
  return isEn ? 'The menu has changed. No order was sent. Please select again.'
    : 'Danh mục đã thay đổi. Đơn chưa được gửi. Quý khách vui lòng chọn lại.';
}

export function useTaxiPartners(enabled) {
  const colors = { mailinh: 'emerald', vinasun: 'red', tiensa: 'amber', airport_taxi: 'blue' };
  return useGuestServiceOptions('taxi', enabled).map((row) => ({
    id: row.code, name: row.name_vi, nameEn: row.name_en, hotline: row.hotline ?? '',
    shortCode: row.short_code, desc: row.description_vi, descEn: row.description_en,
    color: colors[row.code] ?? 'blue',
  }));
}
