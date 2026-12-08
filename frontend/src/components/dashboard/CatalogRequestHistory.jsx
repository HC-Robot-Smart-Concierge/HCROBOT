import React, { useEffect, useState } from 'react';
import { CatalogButton, CatalogDialog, CatalogTag } from './StaffCatalog';
import { useSystemSettings } from '../../context/SystemSettingsContext';
import {
  catalogErrorMessage, catalogName, departmentLabel, displayCatalogValue, displayTicketDate,
  fieldLabel, operationLabel, ticketStatus,
} from '../../utils/staffCatalogPresentation';

export function CatalogRequestHistory({ english, onClose, load, review, onReviewed }) {
  const { timezone: systemTimezone } = useSystemSettings();
  const label = (vi, en) => english ? en : vi;
  const [tickets, setTickets] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [filter, setFilter] = useState(review ? 'pending' : 'all');
  const [selected, setSelected] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    load().then((data) => { if (active) setTickets(data); })
      .catch(() => { if (active) setLoadError(label('Không tải được danh sách phiếu.', 'Could not load requests.')); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [load, english]);

  const ticket = tickets.find((entry) => entry.id === selected);
  const visible = tickets.filter((entry) => filter === 'all' || entry.status === filter);

  const decide = async (event) => {
    event.preventDefault();
    const decision = event.nativeEvent.submitter?.value;
    if (!decision) return;
    setBusy(true);
    setError('');
    try {
      const saved = await review(ticket.id, decision, new FormData(event.currentTarget).get('note') || '');
      setTickets((items) => items.map((entry) => entry.id === saved.id ? saved : entry));
      onReviewed(saved);
    } catch (cause) {
      setError(catalogErrorMessage(cause, english));
    } finally {
      setBusy(false);
    }
  };

  return (
    <CatalogDialog title={label('Phiếu thay đổi danh mục', 'Catalog change requests')} onClose={onClose} busy={busy}>
      {ticket ? (
        <div className="space-y-4 text-sm">
          <CatalogButton onClick={() => { setSelected(null); setError(''); }} disabled={busy}>{label('Quay lại danh sách', 'Back to requests')}</CatalogButton>
          <div className="space-y-1">
            <h3 className="font-semibold">{operationLabel(ticket.operation, english)} · {ticket.target_name}</h3>
            <p className="text-xs text-stone-600">{ticket.id} · {displayTicketDate(ticket.created_at, english, systemTimezone)}</p>
            <p>{departmentLabel(ticket.department_id, english)} · {catalogName(ticket.catalog, english)} · {ticket.requester_name}</p>
            <CatalogTag>{ticketStatus(ticket.status, english)}</CatalogTag>
          </div>
          <dl className="staff-catalog-detail-grid">
            <dt>{label('Lý do', 'Reason')}</dt><dd>{ticket.reason}</dd>
            {Object.entries(ticket.fields).map(([key, value]) => (
              <React.Fragment key={key}><dt>{fieldLabel(key, english)}</dt>
                <dd>{displayCatalogValue(key, value, ticket.catalog, english)}</dd></React.Fragment>
            ))}
            {ticket.status !== 'pending' && <>
              <dt>{label('Phản hồi của Admin', 'Admin response')}</dt><dd>{ticket.review_note || '—'}</dd>
            </>}
          </dl>
          {review && ticket.status === 'pending' && (
            <form className="staff-catalog-form space-y-3" key={ticket.id} onSubmit={decide}>
              <label className="block">{label('Ghi chú phản hồi', 'Review note')}
                <textarea name="note" rows={3} maxLength={2000} disabled={busy} className="mt-1" />
              </label>
              {error && <p role="alert" className="text-red-700">{error}</p>}
              <div className="staff-catalog-dialog-actions">
                <CatalogButton type="submit" value="rejected" disabled={busy}>{label('Từ chối', 'Reject')}</CatalogButton>
                <CatalogButton type="submit" variant="primary" value="approved" disabled={busy}>{label('Duyệt và áp dụng', 'Approve and apply')}</CatalogButton>
              </div>
            </form>
          )}
        </div>
      ) : (
        <div className="space-y-3">
          <div className="flex flex-wrap gap-2" role="group" aria-label={label('Trạng thái', 'Status')}>
            {['all', 'pending', 'approved', 'rejected'].map((key) => (
              <CatalogButton key={key} aria-pressed={filter === key} variant={filter === key ? 'primary' : 'default'}
                onClick={() => setFilter(key)}>
                {key === 'all' ? label('Tất cả', 'All') : ticketStatus(key, english)}
              </CatalogButton>
            ))}
          </div>
          {loading && <p role="status">{label('Đang tải phiếu…', 'Loading requests…')}</p>}
          {loadError && <p role="alert" className="text-red-700">{loadError}</p>}
          {!loading && !loadError && !visible.length && <p>{label('Không có phiếu ở trạng thái này.', 'No requests with this status.')}</p>}
          {visible.map((entry) => (
            <button type="button" key={entry.id} onClick={() => setSelected(entry.id)}
              className="flex w-full flex-wrap items-center justify-between gap-2 rounded-lg border border-stone-300 bg-white p-3 text-left text-xs hover:bg-stone-100">
              <span className="space-y-1">
                <strong className="block">{operationLabel(entry.operation, english)} · {entry.target_name}</strong>
                <span className="block text-stone-600">{departmentLabel(entry.department_id, english)} · {displayTicketDate(entry.created_at, english, systemTimezone)}</span>
              </span>
              <CatalogTag>{ticketStatus(entry.status, english)}</CatalogTag>
            </button>
          ))}
        </div>
      )}
    </CatalogDialog>
  );
}
