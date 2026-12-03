import React, { useCallback, useEffect, useState } from 'react';
import { FilterBar, FilterChoices, FilterSearch, FilterSelect } from '../../components/common/FilterBar';
import { Pagination } from '../../components/common/Pagination';
import { CatalogRequestHistory } from '../../components/dashboard/CatalogRequestHistory';
import {
  CatalogDialog, CatalogIdentity, CatalogRowActions, CatalogStats,
  CatalogStatus, CatalogTable, CatalogTag, StaffCatalog,
} from '../../components/dashboard/StaffCatalog';
import { useLanguage } from '../../context/LanguageContext';
import {
  fetchStaffCatalogs, fetchStaffCatalogRequests, updateStaffCatalogAvailability,
} from '../../services/knowledgeApi';
import {
  catalogCategoryKey, catalogErrorMessage, catalogName, displayCatalogValue, entryDetails, entryName, fieldLabel,
} from '../../utils/staffCatalogPresentation';
import { CatalogChangeForm } from './CatalogChangeForm';

const columnsByCatalog = {
  types: ['code'],
  maintenance: ['category', 'priority', 'estimated_fix_time'],
  'room-service': ['category', 'price', 'prep_time'],
  dishes: ['category', 'prep_time_minutes'],
  menus: ['category'],
  'menu-items': ['menu_name', 'category', 'price'],
  bell: ['category'],
  reception: ['category'],
  taxi: ['hotline', 'short_code'],
};
const images = new Set(['dishes', 'room-service', 'menu-items']);
const pageSize = 10;

export function StaffServiceCatalogPage({ onNotify }) {
  const { language, t } = useLanguage();
  const english = language === 'EN';
  const label = (vi, en) => english ? en : vi;
  const [catalogs, setCatalogs] = useState({});
  const [selected, setSelected] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('');
  const [menu, setMenu] = useState('');
  const [page, setPage] = useState(1);
  const [dialog, setDialog] = useState(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      setCatalogs(await fetchStaffCatalogs());
    } catch (cause) {
      setError(catalogErrorMessage(cause, english));
    } finally {
      setLoading(false);
    }
  }, [english]);
  useEffect(() => { load(); }, [load]);

  const keys = Object.keys(catalogs);
  const catalog = catalogs[selected] ? selected : keys[0];
  const data = catalogs[catalog];
  const rows = data?.rows || [];
  const fields = columnsByCatalog[catalog] || [];
  const isKitchenCatalog = ['dishes', 'menus', 'menu-items'].includes(catalog);
  const menuRows = menu ? rows.filter((row) => row.menu_id === menu) : rows;
  const categories = [...new Set(menuRows.map((row) => catalogCategoryKey(catalog, row.category)).filter(Boolean))];
  const selectedCategory = categories.includes(category) ? category : '';
  const categoryOptions = categories.map((value) => ({ value, label: displayCatalogValue('category', value, catalog, english) }));
  if (isKitchenCatalog) categoryOptions.sort((a, b) => a.label.localeCompare(b.label, english ? 'en' : 'vi'));
  categoryOptions.unshift({ value: '', label: label('Tất cả nhóm', 'All categories') });
  const activeCount = rows.filter((row) => row[data.status_field]).length;
  const query = search.trim().toLocaleLowerCase();
  const filtered = menuRows.filter((row) => (
    (!selectedCategory || catalogCategoryKey(catalog, row.category) === selectedCategory)
    && (!query || [row.id, row.code, row.name, row.name_vi, row.name_en, row.description,
      row.description_vi, row.description_en, row.hotline].some((value) => String(value || '').toLocaleLowerCase().includes(query)))
  ));
  const currentPage = Math.min(page, Math.max(1, Math.ceil(filtered.length / pageSize)));
  const visible = filtered.slice((currentPage - 1) * pageSize, currentPage * pageSize);
  const { row: details } = dialog || {};

  const toggle = async (row) => {
    const nextActive = !row[data.status_field];
    setBusy(true);
    setError('');
    try {
      const result = await updateStaffCatalogAvailability(catalog, row, nextActive);
      setCatalogs((items) => ({
        ...items,
        [catalog]: {
          ...items[catalog],
          rows: items[catalog].rows.map((item) => item.id === row.id
            ? { ...item, [data.status_field]: nextActive, updated_at: result.updated_at }
            : item),
        },
      }));
      onNotify(result.knowledge_synced
        ? label('Đã cập nhật trạng thái.', 'Availability updated.')
        : label('Đã đổi trạng thái. Tri thức AI chưa đồng bộ.', 'Availability changed. AI knowledge is not yet synced.'));
    } catch (cause) {
      setError(catalogErrorMessage(cause, english));
    } finally {
      setBusy(false);
    }
  };

  return (
    <StaffCatalog title={t('adminSubServiceCatalog')}
      description={label('Xem dịch vụ của bộ phận và gửi đề xuất thay đổi cho Admin.', 'View your department’s services and submit changes to Admin.')}
      loading={loading || busy} onRefresh={load}
      secondary={{ label: label('Phiếu đã gửi', 'Submitted requests'), onClick: () => setDialog({ kind: 'history' }) }}
      primary={{ label: label('Gửi yêu cầu', 'Send request'), onClick: () => setDialog({ kind: 'send' }), disabled: !data || loading || busy }}>
      {error && <p className="text-red-700" role="alert">{error}</p>}
      {keys.length > 1 && (
        <nav className="flex flex-wrap border-b border-stone-300" aria-label={label('Danh mục bộ phận', 'Department catalogs')}>
          {keys.map((key) => (
            <button key={key} type="button" aria-pressed={key === catalog} disabled={busy}
              className="border-b-2 border-transparent px-3 py-2.5 text-xs font-semibold text-stone-600 aria-pressed:border-stone-900 aria-pressed:text-stone-900"
              onClick={() => { setSelected(key); setSearch(''); setCategory(''); setMenu(''); setPage(1); }}>
              {catalogName(key, english)} <CatalogTag>{catalogs[key].rows.length}</CatalogTag>
            </button>
          ))}
        </nav>
      )}
      {data && <CatalogStats items={[
        { label: label('Tổng số mục', 'Total entries'), value: rows.length },
        { label: label('Đang hoạt động', 'Active'), value: activeCount },
        { label: label('Đã tạm dừng', 'Paused'), value: rows.length - activeCount },
      ]} />}
      <FilterBar search={<FilterSearch value={search} placeholder={label('Tìm theo tên, mã hoặc mô tả…', 'Search by name, code or description…')}
        onChange={(event) => { setSearch(event.target.value); setPage(1); }} />}>
        {catalog === 'menu-items' && (
          <FilterSelect label={label('Thực đơn', 'Menu')} value={menu}
            onChange={(event) => { setMenu(event.target.value); setCategory(''); setPage(1); }}>
            <option value="">{label('Tất cả thực đơn', 'All menus')}</option>
            {catalogs.menus.rows.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}
          </FilterSelect>
        )}
        {categories.length > 1 && (
          isKitchenCatalog ? (
            <FilterSelect label={fieldLabel('category', english)} value={selectedCategory}
              onChange={(event) => { setCategory(event.target.value); setPage(1); }}>
              {categoryOptions.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
            </FilterSelect>
          ) : (
            <FilterChoices label={fieldLabel('category', english)} value={selectedCategory}
              onChange={(value) => { setCategory(value); setPage(1); }} options={categoryOptions} />
          )
        )}
      </FilterBar>
      <CatalogTable label={catalog ? catalogName(catalog, english) : t('adminSubServiceCatalog')}
        columns={[fieldLabel('name', english), ...fields.map((key) => fieldLabel(key, english)), label('Trạng thái', 'Status')]}
        loading={loading} emptyMessage={label('Không có mục phù hợp.', 'No matching entries.')}
        pagination={filtered.length > 0 && <Pagination className="staff-catalog-pagination" currentPage={currentPage}
          pageSize={pageSize} onPageChange={setPage} totalItems={filtered.length} itemName={label('mục', 'entries')} />}>
        {visible.map((row) => (
          <tr key={row.id}>
            <td><CatalogIdentity name={entryName(row, english)} details={entryDetails(row, english)}
              imageUrl={row.image_url} showImage={images.has(catalog)} /></td>
            {fields.map((key) => <td key={key}>
              {key === 'category'
                ? <CatalogTag>{displayCatalogValue(key, row[key], catalog, english)}</CatalogTag>
                : displayCatalogValue(key, row[key], catalog, english)}
            </td>)}
            <td><CatalogStatus active={row[data.status_field]} /></td>
            <td><CatalogRowActions active={row[data.status_field]} onToggle={() => toggle(row)} disabled={busy || loading}
              onView={() => setDialog({ kind: 'view', row })} /></td>
          </tr>
        ))}
      </CatalogTable>
      {dialog?.kind === 'send' && (
        <CatalogChangeForm catalogs={catalogs} initialCatalog={catalog} initialMenu={menu} english={english}
          onClose={() => setDialog(null)} onSent={() => {
            setDialog(null); onNotify(label('Đã gửi phiếu cho Admin.', 'Request sent to Admin.'));
          }} />
      )}
      {dialog?.kind === 'history' && <CatalogRequestHistory english={english} load={fetchStaffCatalogRequests} onClose={() => setDialog(null)} />}
      {details && (
        <CatalogDialog title={entryName(details, english)} onClose={() => setDialog(null)}>
          <CatalogStatus active={details[data.status_field]} />
          <dl className="staff-catalog-detail-grid mt-4">
            {Object.entries(details).filter(([key]) => key !== data.status_field && key !== 'updated_at').map(([key, value]) => (
              <React.Fragment key={key}><dt>{fieldLabel(key, english)}</dt>
                <dd>{displayCatalogValue(key, value, catalog, english)}</dd></React.Fragment>
            ))}
          </dl>
        </CatalogDialog>
      )}
    </StaffCatalog>
  );
}
