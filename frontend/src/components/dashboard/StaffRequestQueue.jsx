import React, { useEffect, useRef, useState } from 'react';
import { CheckCircle2, ChevronRight, RefreshCw } from 'lucide-react';
import { Pagination } from '../common/Pagination';
import { staffStatusLabel, useStaffText } from '../../context/StaffLanguage';
import { useLanguage } from '../../context/LanguageContext';
import { localizeRequestText } from '../../utils/localizeRequestText';

const closedStatuses = new Set([
  'completed', 'resolved', 'done', 'closed', 'cancelled', 'canceled', 'declined',
  'rejected', 'delivered', 'missed', 'hoàn tất', 'hoàn thành', 'đã hoàn thành',
  'đã hoàn tất', 'đã giao', 'đã hủy', 'hủy', 'đã từ chối',
]);

export const isOpenStaffRequest = (request) => !closedStatuses.has(String(request.status || '').trim().toLowerCase());

export const staffDashboardButton = 'inline-flex items-center justify-center rounded-xl border border-[#D3BF9C] bg-[#F2ECE1] px-4 py-2 text-xs font-semibold text-[#252823] hover:bg-[#E5DCCD] transition-colors cursor-pointer disabled:cursor-not-allowed disabled:opacity-50';

export function StaffRequestTab({ count }) {
  const st = useStaffText();
  return (
    <div className="staff-page-tabs">
      <div className="inline-flex items-center gap-2 border-b-2 border-[#9E8055] px-3.5 py-3 text-xs font-semibold text-[#252823]">
        {st('Incoming requests')} <span className="staff-tab-count">{count}</span>
      </div>
    </div>
  );
}

export function StaffRequestEmpty({ description, onRefresh, onViewAll, loading, failed }) {
  const st = useStaffText();
  return (
    <section className="reception-panel rounded-2xl border border-[#E0D0B4] bg-white p-7 text-center sm:p-10">
      {!loading && !failed && (
        <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl border border-[#D3BF9C] bg-[#FAF6EB] text-[#252823]">
          <CheckCircle2 aria-hidden="true" className="h-8 w-8" />
        </div>
      )}
      <h3 className={`text-base font-bold text-stone-900 ${loading || failed ? '' : 'mt-4'}`}>
        {st(loading ? 'Loading requests...' : failed ? 'Could not load requests.' : 'No pending requests')}
      </h3>
      {!loading && !failed && (
        <p className="mx-auto mt-1.5 max-w-md text-xs leading-relaxed text-stone-500">
          {description || st('Ready to receive new requests from guests and HCRobot.')}
        </p>
      )}
      <div className="reception-request-actions">
        <button type="button" disabled={loading} onClick={onRefresh}
          className="inline-flex items-center gap-2 rounded-xl bg-[#9E8055] px-4 py-2 text-xs font-semibold text-white hover:bg-[#86693F] disabled:opacity-50">
          <RefreshCw aria-hidden="true" className={`h-3.5 w-3.5 ${loading ? 'motion-safe:animate-spin' : ''}`} />
          {st('Check for new requests')}
        </button>
        {onViewAll && <button type="button" className={staffDashboardButton} onClick={onViewAll}>{st('View request history')}</button>}
      </div>
    </section>
  );
}

export function StaffRequestQueue({ activeRequest, requests, renderRequest, loading, failed, onRefresh, onViewAll }) {
  const st = useStaffText();
  const { language } = useLanguage();
  const [page, setPage] = useState(1);
  const historyRef = useRef(null);
  const pageSize = 10;
  const pageCount = Math.max(1, Math.ceil(requests.length / pageSize));
  const currentPage = Math.min(page, pageCount);

  useEffect(() => {
    if (page !== currentPage) setPage(currentPage);
  }, [page, currentPage]);

  return (
    <div className="space-y-6">
      {activeRequest ? renderRequest(activeRequest) : (
        <StaffRequestEmpty loading={loading} failed={failed} onRefresh={onRefresh}
          onViewAll={onViewAll || (requests.length > 0 ? () => historyRef.current?.scrollIntoView() : undefined)} />
      )}
      <section ref={historyRef} className="reception-panel rounded-2xl border border-[#E2D3B9] bg-white p-4 sm:p-5">
        <div className="border-b border-[#E8DCC6] pb-3">
          <h3 className="text-xs font-bold uppercase tracking-wider text-stone-900">{st('Recent requests')}</h3>
          <p className="text-[11px] text-stone-500">{st('Recently received and processed support requests')}</p>
        </div>
        {requests.length === 0 && <p className="py-5 text-center text-xs text-stone-500">{st('No requests to display.')}</p>}
        <div className="mb-3 mt-3 divide-y divide-[#E8DCC6]">
          {requests.slice((currentPage - 1) * pageSize, currentPage * pageSize).map((request) => {
            const ticket = request.ticketCode || request.ticket_code || request.id;
            const title = localizeRequestText(request.title || request.name || st('Service request'), language);
            const status = staffStatusLabel(request.queueStatus || request.status || 'Pending');
            const room = request.room || request.room_number;
            const rawLocation = String(request.location || '').trim();
            const location = rawLocation
              ? (/^\d+$/.test(rawLocation) ? `${st('Room')} ${rawLocation}` : rawLocation)
              : (room ? `${st('Room')} ${room}` : st('Lobby'));
            const guestLabel = localizeRequestText(request.guestName || request.guest_name, language);
            const details = [localizeRequestText(location, language), guestLabel, request.contactPhone || request.guestPhone || request.guest_phone].filter(Boolean);
            return (
              <details key={ticket} className="group">
                <summary className="flex cursor-pointer list-none items-center justify-between gap-3 rounded-xl px-3 py-3 hover:bg-[#FCFAF4] [&::-webkit-details-marker]:hidden">
                  <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
                    <span className="rounded bg-stone-100 px-2 py-1 font-mono text-[11px] font-semibold text-stone-700">{ticket}</span>
                    <div className="min-w-0">
                      <p className="break-words text-xs font-semibold text-stone-900">{title}</p>
                      <p className="text-[11px] text-stone-500">{details.join(' · ')}</p>
                    </div>
                  </div>
                  <span className="flex shrink-0 items-center gap-2">
                    <span className="rounded-full border border-[#D3BF9C] bg-[#FAF6EB] px-2 py-1 text-[10px] font-bold text-[#252823]">
                      {st(status)}
                    </span>
                    <ChevronRight aria-hidden="true" className="h-3.5 w-3.5 text-stone-500 group-open:rotate-90" />
                  </span>
                </summary>
                <div className="px-3 pb-3 pt-1">{renderRequest(request)}</div>
              </details>
            );
          })}
        </div>
        {requests.length > 0 && (
          <Pagination currentPage={currentPage} totalItems={requests.length} pageSize={pageSize}
            onPageChange={setPage} itemName={st('requests')} className="rounded-xl border border-[#D3BF9C]" />
        )}
      </section>
    </div>
  );
}
