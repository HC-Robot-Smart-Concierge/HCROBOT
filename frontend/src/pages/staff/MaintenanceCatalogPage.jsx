import React, { useEffect, useRef, useState } from 'react';
import { FilterBar, FilterClearButton, FilterMultiChoices, FilterSearch } from '../../components/common/FilterBar';
import { Pagination } from '../../components/common/Pagination';
import {
  CatalogConfirmDialog, CatalogDialog, CatalogFormActions, CatalogIdentity,
  CatalogRowActions, CatalogStats, CatalogStatus, CatalogTable, CatalogTag, StaffCatalog,
} from '../../components/dashboard/StaffCatalog';
import { useStaffText } from '../../context/StaffLanguage';
import { useLanguage } from '../../context/LanguageContext';
import {
  createMaintenanceCatalogItem,
  deleteMaintenanceCatalogItem,
  fetchMaintenanceCatalog,
  toggleMaintenanceCatalogItem,
  updateMaintenanceCatalogItem,
} from '../../services/operationsApi';

const categories = [
  ['hvac', 'Điều hòa và thông gió', 'AC & Climate'],
  ['plumbing', 'Nước và vệ sinh', 'Plumbing'],
  ['electrical', 'Điện và chiếu sáng', 'Electrical'],
  ['door_lock', 'Khóa cửa và thẻ từ', 'Door & Lock'],
  ['media_network', 'Wi-Fi và tivi', 'Wi-Fi & Media'],
  ['other', 'Khác', 'Other'],
];

const priorities = [
  ['LOW', 'Thấp', 'Low'],
  ['NORMAL', 'Bình thường', 'Normal'],
  ['HIGH', 'Cao', 'High'],
  ['URGENT', 'Khẩn cấp', 'Urgent'],
];

const newIssue = {
  name_vi: '',
  name_en: '',
  description_vi: '',
  description_en: '',
  category: 'hvac',
  priority: 'NORMAL',
  estimated_fix_time: 15,
  is_active: true,
};


export function MaintenanceCatalogPage({ onNotify = () => {} }) {
  const { language, t } = useLanguage();
  const st = useStaffText();
  const isEn = language === 'EN';
  const label = (vi, en) => isEn ? en : vi;
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [draft, setDraft] = useState(null);
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState(false);
  const [search, setSearch] = useState('');
  const [selectedCategories, setSelectedCategories] = useState([]);
  const [page, setPage] = useState(1);
  const [deleteConfirm, setDeleteConfirm] = useState(null);
  const nameInputRef = useRef(null);
  const draftOpen = Boolean(draft);

  const loadCatalog = async () => {
    setLoading(true);
    const result = await fetchMaintenanceCatalog();
    setLoadFailed(!Array.isArray(result));
    if (Array.isArray(result)) setItems(result);
    setLoading(false);
  };

  useEffect(() => { loadCatalog(); }, []);

  useEffect(() => {
    if (draftOpen) nameInputRef.current?.focus();
  }, [draftOpen]);

  const openEditor = (issue = newIssue) => {
    setFormError(false);
    setDraft({ ...issue, description_vi: issue.description_vi ?? '', description_en: issue.description_en ?? '' });
  };

  const changeField = (key, value) => {
    setDraft((current) => ({ ...current, [key]: value }));
  };

  const saveIssue = async (event) => {
    event.preventDefault();
    const { id, created_at, updated_at, ...form } = draft;
    const data = {
      ...form,
      name_vi: form.name_vi.trim(),
      name_en: form.name_en.trim(),
      description_vi: form.description_vi.trim(),
      description_en: form.description_en.trim(),
      estimated_fix_time: Number(form.estimated_fix_time),
    };
    if (Math.min(data.name_vi.length, data.name_en.length) < 2) {
      nameInputRef.current?.focus();
      setFormError(true);
      return;
    }
    setBusy(true);
    setFormError(false);
    const result = id ? await updateMaintenanceCatalogItem(id, data) : await createMaintenanceCatalogItem(data);
    if (result?.id) {
      setItems((previous) => id ? previous.map((issue) => issue.id === id ? result : issue) : [...previous, result]);
      setDraft(null);
      onNotify(label('Đã lưu sự cố.', 'Issue saved.'));
    } else {
      setFormError(true);
    }
    setBusy(false);
  };

  const toggleIssue = async (issue) => {
    setBusy(true);
    const updated = await toggleMaintenanceCatalogItem(issue.id);
    if (updated?.id) {
      setItems((previous) => previous.map((item) => item.id === issue.id ? updated : item));
      onNotify(label('Đã cập nhật trạng thái hiển thị.', 'Visibility updated.'));
    } else {
      onNotify(label('Không thể cập nhật trạng thái.', 'Could not update visibility.'));
    }
    setBusy(false);
  };

  const deleteIssue = async () => {
    const issue = deleteConfirm;
    setBusy(true);
    const result = await deleteMaintenanceCatalogItem(issue.id);
    if (result?.id === issue.id) {
      setItems((previous) => previous.filter((item) => item.id !== issue.id));
      setDeleteConfirm(null);
      onNotify(label('Đã xóa sự cố.', 'Issue removed.'));
    } else {
      onNotify(label('Không thể xóa sự cố.', 'Could not remove the issue.'));
    }
    setBusy(false);
  };

  const query = search.trim().toLowerCase();
  const visibleItems = items.filter((item) =>
    (selectedCategories.length === 0 || selectedCategories.includes(item.category)) &&
    (!query || [item.name_vi, item.name_en, item.description_vi, item.description_en].some((text) => text?.toLowerCase().includes(query)))
  );
  const pageSize = 10;
  const totalPages = Math.max(1, Math.ceil(visibleItems.length / pageSize));
  const activeCount = items.filter((item) => item.is_active).length;
  useEffect(() => { if (page > totalPages) setPage(totalPages); }, [page, totalPages]);
  const optionLabel = (options, value) => options.find(([key]) => key === value)?.[isEn ? 2 : 1] || value;
  const actionDisabled = loading || busy || draftOpen;

  return (
    <StaffCatalog
      title={t('menuMaintenanceCatalog')}
      description={label('Quản lý mẫu sự cố để khách chọn hoặc nói tên sự cố trên màn hình báo hỏng của robot.',
        'Manage the issue templates guests can select or name on the robot’s repair screen.')}
      loading={loading}
      onRefresh={loadCatalog}
      primary={{ label: label('Thêm sự cố', 'Add issue'), onClick: () => openEditor(), disabled: actionDisabled }}
    >
      <CatalogStats items={[
        { label: label('Tổng số mẫu', 'Issue templates'), value: items.length },
        { label: label('Đang hiển thị', 'Visible issues'), value: activeCount },
        { label: label('Đang ẩn', 'Hidden issues'), value: items.length - activeCount },
        { label: label('Ưu tiên khẩn cấp', 'Urgent issues'), value: items.filter((item) => item.priority === 'URGENT').length },
      ]} />

      <FilterBar search={<FilterSearch
        value={search}
        onChange={(event) => { setSearch(event.target.value); setPage(1); }}
        onClear={() => { setSearch(''); setPage(1); }}
        clearLabel={st('Clear search')}
        placeholder={label('Tìm theo tên hoặc mô tả sự cố…', 'Search issue names or descriptions…')}
      />}>
        <FilterMultiChoices label={st('Category')} allLabel={st('All')} values={selectedCategories}
          options={categories.map(([value, vi, en]) => ({ value, label: label(vi, en) }))}
          onChange={(values) => { setSelectedCategories(values); setPage(1); }} />
        {selectedCategories.length > 0 && (
          <FilterClearButton onClick={() => { setSearch(''); setSelectedCategories([]); setPage(1); }}>
            {st('Clear filters')}
          </FilterClearButton>
        )}
      </FilterBar>

      {loadFailed && <p role="alert" className="text-xs text-rose-800">{label('Không thể tải danh mục. Vui lòng làm mới để thử lại.',
        'Could not load the catalog. Refresh to try again.')}</p>}

      <CatalogTable label={t('menuMaintenanceCatalog')}
        columns={[label('Tên sự cố', 'Issue name'), st('Category'), label('Độ ưu tiên', 'Priority'),
          label('Thời gian dự kiến', 'Estimated time'), st('Status')]}
        loading={loading} emptyMessage={loadFailed ? st('No data available') : label('Không có sự cố để hiển thị.', 'No issues to show.')}
        pagination={visibleItems.length > 0 && <Pagination currentPage={page} onPageChange={setPage}
          totalItems={visibleItems.length} pageSize={pageSize} itemName={label('sự cố', 'issues')} />}>
        {visibleItems.slice((page - 1) * pageSize, page * pageSize).map((item) => (
          <tr key={item.id}>
            <th scope="row"><CatalogIdentity name={label(item.name_vi, item.name_en)}
              details={<span lang={isEn ? 'vi' : 'en'}>{label(item.name_en, item.name_vi)}</span>} /></th>
            <td><CatalogTag>{optionLabel(categories, item.category)}</CatalogTag></td>
            <td>{optionLabel(priorities, item.priority)}</td>
            <td>{item.estimated_fix_time} {st('min')}</td>
            <td><CatalogStatus active={item.is_active} /></td>
            <td><CatalogRowActions active={item.is_active} disabled={actionDisabled} onToggle={() => toggleIssue(item)}
              onEdit={() => openEditor(item)} onRemove={() => setDeleteConfirm(item)} /></td>
          </tr>
        ))}
      </CatalogTable>

      {draft && (
        <CatalogDialog title={draft.id ? label("Sửa sự cố", "Edit issue") : label("Thêm sự cố", "Add issue")}
          onClose={() => setDraft(null)} busy={busy}>
          <form onSubmit={saveIssue} className="staff-catalog-form space-y-4">
            <fieldset disabled={busy} className="grid gap-4 sm:grid-cols-2">
              {[['vi', label('Tên tiếng Việt', 'Vietnamese name'), label('Mô tả tiếng Việt', 'Vietnamese description')],
                ['en', label('Tên tiếng Anh', 'English name'), label('Mô tả tiếng Anh', 'English description')]].map(([lang, nameLabel, descriptionLabel]) => (
                <div className="space-y-3" key={lang}>
                  <label className="block space-y-1 text-xs font-semibold">
                    <span>{nameLabel}</span>
                    <input ref={lang === 'vi' ? nameInputRef : undefined} required minLength={2} maxLength={150}
                      value={draft[`name_${lang}`]} onChange={(event) => changeField(`name_${lang}`, event.target.value)} />
                  </label>
                  <label className="block space-y-1 text-xs font-semibold">
                    <span>{descriptionLabel}</span>
                    <textarea rows={2} value={draft[`description_${lang}`]}
                      onChange={(event) => changeField(`description_${lang}`, event.target.value)} />
                  </label>
                </div>
              ))}
              <div className="grid gap-3 sm:col-span-2 sm:grid-cols-3">
                <label className="space-y-1 text-xs font-semibold">
                  <span>{label('Phân loại', 'Category')}</span>
                  <select value={draft.category} onChange={(event) => changeField('category', event.target.value)}>
                    {!categories.some(([key]) => key === draft.category) && <option value={draft.category}>{draft.category}</option>}
                    {categories.map(([key, vi, en]) => <option key={key} value={key}>{label(vi, en)}</option>)}
                  </select>
                </label>
                <label className="space-y-1 text-xs font-semibold">
                  <span>{label('Độ ưu tiên', 'Priority')}</span>
                  <select value={draft.priority} onChange={(event) => changeField('priority', event.target.value)}>
                    {priorities.map(([key, vi, en]) => <option key={key} value={key}>{label(vi, en)}</option>)}
                  </select>
                </label>
                <label className="space-y-1 text-xs font-semibold">
                  <span>{label('Thời gian dự kiến (phút)', 'Estimated time (minutes)')}</span>
                  <input type="number" required min={5} max={120} value={draft.estimated_fix_time}
                    onChange={(event) => changeField('estimated_fix_time', event.target.value)} />
                </label>
              </div>
              <label className="flex items-center gap-2 text-xs font-semibold">
                <input type="checkbox" checked={draft.is_active} onChange={(event) => changeField('is_active', event.target.checked)} />
                {label('Hiện trên robot', 'Show on robot')}
              </label>
            </fieldset>
            {formError && <p role="alert" className="text-xs font-semibold text-rose-800">
              {label('Không thể lưu sự cố. Kiểm tra tên ở cả hai ngôn ngữ rồi thử lại.', 'Could not save the issue. Check both names and try again.')}
            </p>}
            <CatalogFormActions onCancel={() => setDraft(null)} busy={busy}
              saveLabel={draft.id ? undefined : label("Thêm sự cố", "Add issue")} />
          </form>
        </CatalogDialog>
      )}

      {deleteConfirm && (
        <CatalogConfirmDialog title={st("Delete {0}?", label(deleteConfirm.name_vi, deleteConfirm.name_en))}
          onClose={() => setDeleteConfirm(null)} onConfirm={deleteIssue} busy={busy} />
      )}
    </StaffCatalog>
  );
}
