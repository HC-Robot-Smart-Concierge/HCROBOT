import React, { useEffect, useState } from 'react';
import { StaffPageHeader } from '../../components/dashboard/RoomServiceFrame';
import {
  isOpenStaffRequest, staffDashboardButton, StaffRequestQueue, StaffRequestTab,
} from '../../components/dashboard/StaffRequestQueue';
import {
  fetchMaintenanceDashboard, updateMaintenanceStatus, updateMaintenancePriority,
} from '../../services/operationsApi';
import { localizeRequestText } from '../../utils/localizeRequestText';
import { useLanguage } from '../../context/LanguageContext';
import { staffStatusLabel, useStaffText } from '../../context/StaffLanguage';

const normalizeRequest = (request) => ({
  ...request,
  id: request.ticket_code || request.id,
  status: request.status || 'Pending',
});

const isUrgent = (request) => String(request.priority || '').toUpperCase() === 'URGENT';
const primaryButton = 'rounded-lg bg-[#9E8055] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[#86693F] disabled:opacity-50';

export function MaintenanceDashboard({ onNotify = () => {}, onNavigate }) {
  const { language, t } = useLanguage();
  const st = useStaffText();
  const [requests, setRequests] = useState([]);
  const [updating, setUpdating] = useState(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    let timer;
    const loadData = async () => {
      const response = await fetchMaintenanceDashboard();
      if (cancelled) return;
      if (response?.requests) setRequests(response.requests.map(normalizeRequest));
      setFailed(!response?.requests);
      setLoading(false);
      timer = setTimeout(loadData, 15000);
    };
    loadData();
    return () => { cancelled = true; clearTimeout(timer); };
  }, [refreshKey]);

  const refresh = () => {
    setLoading(true);
    setRefreshKey((value) => value + 1);
  };

  const activeRequests = requests.filter(isOpenStaffRequest).sort((a, b) =>
    Number(isUrgent(b)) - Number(isUrgent(a)) ||
    (Date.parse(a.created_at) || 0) - (Date.parse(b.created_at) || 0) ||
    a.id.localeCompare(b.id)
  );
  const recentRequests = [...requests]
    .sort((a, b) => (Date.parse(b.created_at) || 0) - (Date.parse(a.created_at) || 0));

  const updateStatus = async (request, status) => {
    if (updating) return;
    setUpdating(request.id);
    try {
      const updated = await updateMaintenanceStatus(request.id, status);
      if (!updated?.id) throw new Error('Update failed');
      setRequests((previous) => previous.map((item) => item.id === request.id ? { ...item, status } : item));
      const message = {
        'In Progress': 'Request {0} accepted.',
        Declined: 'Request {0} declined.',
        Completed: 'Request {0} completed.',
      }[status];
      onNotify(st(message, request.id));
    } catch {
      onNotify(st('Could not update the request. Please try again.'));
    } finally {
      setUpdating(null);
    }
  };

  const updatePriority = async (request) => {
    if (updating) return;
    setUpdating(request.id);
    try {
      const updated = await updateMaintenancePriority(request.id, isUrgent(request) ? 'Normal' : 'Urgent');
      setRequests((previous) => previous.map((item) => item.id === request.id ? normalizeRequest(updated) : item));
      refresh();
      onNotify(st('Repair priority updated.'));
    } catch {
      onNotify(st('Could not update repair priority. Please refresh and try again.'));
    } finally {
      setUpdating(null);
    }
  };

  const renderRequest = (request) => {
    const status = staffStatusLabel(request.status);
    const isPending = status === 'Pending';
    const isInProgress = status === 'In Progress';
    return (
      <article className="reception-panel rounded-2xl border border-[#E2D3B9] bg-white p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2 text-[11px] text-stone-500">
              <span className="rounded bg-stone-100 px-2 py-1 font-mono font-bold text-stone-800">{request.id}</span>
              <span>{localizeRequestText(request.location || request.room_number || st('Lobby'), language)}</span>
              {isUrgent(request) && <span className="font-semibold text-rose-700">{st('Urgent')}</span>}
            </div>
            <h3 className="mt-2 text-base font-bold text-stone-900">{localizeRequestText(request.title, language)}</h3>
            {request.description && <p className="mt-1 whitespace-pre-line break-words text-xs text-stone-600">{request.description}</p>}
            <p className="mt-2 text-[11px] text-stone-500">{st(request.source || 'Received from HCRobot')}</p>
          </div>
          <span className="rounded-full border border-[#D3BF9C] bg-[#FAF6EB] px-2.5 py-1 text-[10px] font-bold">{st(status)}</span>
        </div>
        {(isPending || isInProgress) && (
          <div className="mt-4 flex flex-wrap items-center justify-end gap-2 border-t border-[#E8DCC6] pt-3">
            <button type="button" className={staffDashboardButton} disabled={Boolean(updating)} onClick={() => updatePriority(request)}>
              {st(isUrgent(request) ? 'Clear urgent priority' : 'Mark urgent')}
            </button>
            {isPending && <button type="button" className={staffDashboardButton} disabled={Boolean(updating)} onClick={() => updateStatus(request, 'Declined')}>{st('Decline')}</button>}
            <button type="button" className={primaryButton} disabled={Boolean(updating)} onClick={() => updateStatus(request, isPending ? 'In Progress' : 'Completed')}>
              {isPending ? st('Accept request') : st('Complete task')}
            </button>
          </div>
        )}
      </article>
    );
  };
  const onViewAll = onNavigate && (() => onNavigate('Requests'));

  return (
    <div className="staff-page-body flex-1 overflow-y-auto custom-scrollbar font-sans">
      <div className="staff-page-container">
        <StaffPageHeader>
          <div className="flex-1">
            <h2>{t('mnTitle')}</h2>
            <p>{t('mnSubtitle')}</p>
          </div>
        </StaffPageHeader>
        <StaffRequestTab count={requests.length} />
        <StaffRequestQueue
          activeRequest={activeRequests[0]}
          requests={recentRequests}
          renderRequest={renderRequest}
          loading={loading}
          failed={failed}
          onRefresh={refresh}
          onViewAll={onViewAll}
        />
      </div>
    </div>
  );
}
