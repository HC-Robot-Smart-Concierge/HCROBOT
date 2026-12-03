import React, { useState } from 'react';
import { CatalogDialog, CatalogFormActions } from '../../components/dashboard/StaffCatalog';
import { submitStaffCatalogRequest } from '../../services/knowledgeApi';
import {
  catalogCategories, catalogErrorMessage, catalogName, catalogPriorities, entryName, fieldLabel, operationLabel,
} from '../../utils/staffCatalogPresentation';

function RequestField({ spec, catalog, catalogs, english, value, disabled }) {
  const { key, required, type } = spec;
  const label = (vi, en) => english ? en : vi;
  const localized = (items) => Object.entries(items || {}).map(([id, labels]) => [id, labels[english ? 1 : 0]]);
  const choices = {
    category: localized(catalogCategories[catalog]),
    priority: localized(catalogPriorities),
    menu_id: (catalogs.menus?.rows || []).map((row) => [row.id, row.name]),
    food_item_id: (catalogs.dishes?.rows || []).map((row) => [row.id, row.name]),
  }[key] || [];
  const options = value && choices.length && !choices.some(([id]) => id === value) ? [[value, value], ...choices] : choices;
  const props = { name: key, required, disabled, defaultValue: value ?? '' };
  return (
    <label className="block">
      {fieldLabel(key, english)}{required && ' *'}
      {options.length || key === 'menu_id' || key === 'food_item_id' ? (
        <select {...props} className="mt-1">
          <option value="">{label('Chọn…', 'Choose…')}</option>
          {options.map(([id, text]) => <option key={id} value={id}>{text}</option>)}
        </select>
      ) : key.startsWith('description') ? (
        <textarea {...props} className="mt-1" rows={3} />
      ) : (
        <input {...props} className="mt-1" type={type === 'str' ? 'text' : 'number'}
          min={type === 'str' ? undefined : 0} step={type === 'float' ? 'any' : undefined} />
      )}
    </label>
  );
}

export function CatalogChangeForm({ catalogs, initialCatalog, initialMenu, english, onClose, onSent }) {
  const label = (vi, en) => english ? en : vi;
  const [catalog, setCatalog] = useState(initialCatalog);
  const [operation, setOperation] = useState('add');
  const [targetId, setTargetId] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const data = catalogs[catalog];
  const target = data.rows.find((row) => row.id === targetId);
  const fields = operation === 'add' ? data.add_fields : operation === 'edit' && target ? data.edit_fields : [];
  const canSubmit = operation === 'add' || Boolean(target);

  const submit = async (event) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const values = {};
    for (const field of fields) {
      const raw = form.get(field.key).trim();
      if (raw) values[field.key] = field.type === 'str' ? raw : Number(raw);
      else if (operation === 'edit' && field.nullable && target[field.key] != null) values[field.key] = null;
    }
    if (operation === 'edit' && !Object.entries(values).some(([key, value]) => target[key] !== value)) {
      setError(label('Hãy thay đổi ít nhất một trường.', 'Change at least one field.'));
      return;
    }
    setBusy(true);
    setError('');
    try {
      const ticket = await submitStaffCatalogRequest({
        catalog, operation, target_id: target?.id, revision: target?.updated_at, fields: values, reason: form.get('reason'),
      });
      onSent(ticket);
    } catch (cause) {
      setError(catalogErrorMessage(cause, english));
    } finally {
      setBusy(false);
    }
  };

  return (
    <CatalogDialog title={label('Gửi yêu cầu cho Admin', 'Send a request to Admin')} onClose={onClose} busy={busy}>
      <form className="staff-catalog-form space-y-4" onSubmit={submit}>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label>{label('Danh mục', 'Catalog')}
            <select className="mt-1" value={catalog} disabled={busy} onChange={(e) => {
              setCatalog(e.target.value); setTargetId(''); setError('');
            }}>
              {Object.keys(catalogs).map((key) => <option key={key} value={key}>{catalogName(key, english)}</option>)}
            </select>
          </label>
          <label>{label('Thao tác đề xuất', 'Proposed change')}
            <select className="mt-1" value={operation} disabled={busy} onChange={(e) => {
              setOperation(e.target.value); setTargetId(''); setError('');
            }}>
              {['add', 'edit', 'delete'].map((key) => <option key={key} value={key}>{operationLabel(key, english)}</option>)}
            </select>
          </label>
        </div>
        {operation !== 'add' && (
          <label className="block">{label('Mục cần thay đổi', 'Catalog entry')} *
            <select className="mt-1" value={targetId} disabled={busy} required onChange={(e) => {
              setTargetId(e.target.value); setError('');
            }}>
              <option value="">{label('Chọn mục…', 'Choose an entry…')}</option>
              {data.rows.map((row) => (
                <option key={row.id} value={row.id}>{entryName(row, english)}{row.menu_name && ` · ${row.menu_name}`}</option>
              ))}
            </select>
          </label>
        )}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2" key={`${catalog}:${operation}:${targetId}`}>
          {fields.map((field) => (
            <RequestField key={field.key} spec={field} catalog={catalog} catalogs={catalogs} english={english}
              disabled={busy} value={target?.[field.key] ?? (field.key === 'menu_id' ? initialMenu : undefined)} />
          ))}
        </div>
        <label className="block">{label('Lý do gửi yêu cầu', 'Reason for request')} *
          <textarea className="mt-1" name="reason" rows={3} required maxLength={2000} disabled={busy} />
        </label>
        {error && <p role="alert" className="text-xs text-red-700">{error}</p>}
        <CatalogFormActions onCancel={onClose} busy={busy} disabled={!canSubmit} saveLabel={label('Gửi phiếu', 'Send request')} />
      </form>
    </CatalogDialog>
  );
}
