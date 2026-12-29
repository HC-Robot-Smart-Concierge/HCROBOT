import React, { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Check, Copy, Search, Trash2, XCircle } from 'lucide-react';
import { Pagination } from '../../../components/common/Pagination';
import {
  clearAdminErrorLogs,
  getAdminErrorLogs,
  subscribeAdminErrorLogs,
} from '../../../services/adminErrorLogger';

const LEVEL_OPTIONS = ['ALL', 'ERROR', 'WARNING'];

export default function AdminRuntimeErrorsView({
  language = 'VI',
  formatTimestamp,
  currentPage: controlledPage,
  pageSize = 15,
  onPageChange,
}) {
  const isEn = language === 'EN';
  const [logs, setLogs] = useState(getAdminErrorLogs);
  const [levelFilter, setLevelFilter] = useState('ALL');
  const [search, setSearch] = useState('');
  const [copied, setCopied] = useState(false);
  const [internalPage, setInternalPage] = useState(1);

  const activePage = controlledPage ?? internalPage;
  const setPage = (nextPage) => {
    if (typeof onPageChange === 'function') {
      onPageChange(nextPage);
    } else {
      setInternalPage(nextPage);
    }
  };

  useEffect(() => subscribeAdminErrorLogs(setLogs), []);

  const filteredLogs = useMemo(() => {
    const q = search.trim().toLowerCase();
    return logs.filter((entry) => {
      if (levelFilter === 'ERROR' && !['ERROR', 'CRITICAL'].includes(entry.level)) return false;
      if (levelFilter === 'WARNING' && entry.level !== 'WARNING') return false;
      if (!q) return true;
      return (
        entry.source.toLowerCase().includes(q) ||
        entry.message.toLowerCase().includes(q) ||
        (entry.detail || '').toLowerCase().includes(q)
      );
    });
  }, [logs, levelFilter, search]);

  const totalPages = Math.max(1, Math.ceil(filteredLogs.length / pageSize));
  const safePage = Math.min(Math.max(1, activePage), totalPages);
  const paginatedLogs = useMemo(() => {
    const start = (safePage - 1) * pageSize;
    return filteredLogs.slice(start, start + pageSize);
  }, [filteredLogs, safePage, pageSize]);

  const errorCount = useMemo(
    () => logs.filter((entry) => ['ERROR', 'CRITICAL'].includes(entry.level)).length,
    [logs]
  );
  const warnCount = useMemo(
    () => logs.filter((entry) => entry.level === 'WARNING').length,
    [logs]
  );

  const handleCopyJson = async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(filteredLogs, null, 2));
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard unavailable in insecure context
    }
  };

  const levels = {
    ALL: { label: isEn ? 'All' : 'Tất cả', count: logs.length },
    ERROR: { label: isEn ? 'Errors' : 'Lỗi', count: errorCount },
    WARNING: { label: isEn ? 'Warnings' : 'Cảnh báo', count: warnCount },
  };
  const searchLabel = isEn ? 'Search message or source' : 'Tìm theo nội dung hoặc nguồn';
  const actionClass = 'inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium hover:bg-[#EEEDE8] disabled:opacity-40';

  return (
    <section aria-label={isEn ? 'System errors' : 'Lỗi hệ thống'}
      className="min-w-0 overflow-hidden rounded-xl border border-[#DAD6CC] bg-white text-[#323936]">
      <div className="flex flex-wrap items-center gap-2 border-b border-[#E4E1DA] bg-[#FCFBF9] p-3">
        <div className="flex flex-wrap gap-0.5 rounded-lg bg-[#EEEDE8] p-1">
          {LEVEL_OPTIONS.map((level) => (
            <button type="button" key={level} aria-pressed={level === levelFilter}
              onClick={() => { setLevelFilter(level); if (activePage !== 1) setPage(1); }}
              className={`flex items-center gap-1.5 rounded-md px-2 py-1.5 text-xs font-semibold transition-colors ${level === levelFilter
                ? 'bg-white text-[#29574F] shadow-sm' : 'text-[#5C605A] hover:bg-white/60'}`}>
              {levels[level].label}
              <span className="text-[11px] font-medium tabular-nums">{levels[level].count}</span>
            </button>
          ))}
        </div>
        <label className="relative min-w-0 basis-48 grow sm:ml-auto sm:max-w-xs">
          <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#626962]" aria-hidden="true" />
          <input type="search" value={search} onChange={(e) => { setSearch(e.target.value); if (activePage !== 1) setPage(1); }}
            aria-label={searchLabel} placeholder={searchLabel}
            className="h-9 w-full rounded-lg border border-[#DAD6CC] bg-white pl-8 pr-2 text-xs placeholder:text-[#686D67] focus:outline-[#457168]" />
        </label>
        <div className="flex items-center">
          <button type="button" onClick={handleCopyJson} disabled={!filteredLogs.length} className={actionClass}>
            {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
            {copied ? (isEn ? 'Copied' : 'Đã chép') : (isEn ? 'Copy JSON' : 'Chép JSON')}
          </button>
          <button type="button" onClick={clearAdminErrorLogs} disabled={!logs.length}
            className={`${actionClass} text-[#874A48]`}>
            <Trash2 className="h-3.5 w-3.5" />
            {isEn ? 'Clear all' : 'Xóa tất cả'}
          </button>
        </div>
      </div>
      {!filteredLogs.length ? (
        <p className="p-8 text-center text-xs text-[#61665F]">
          {logs.length
            ? (isEn ? 'No matching entries.' : 'Không có bản ghi phù hợp với bộ lọc.')
            : (isEn ? 'No issues recorded this session.' : 'Chưa ghi nhận sự cố trong phiên này.')}
        </p>
      ) : (
        <>
          <ul className="divide-y divide-[#EBE9E4]">
            {paginatedLogs.map((entry) => {
              const warning = entry.level === 'WARNING';
              const Icon = warning ? AlertTriangle : XCircle;
              return (
                <li key={entry.id} className="flex gap-3 px-4 py-3">
                  <span className={`mt-0.5 grid h-7 w-7 shrink-0 place-items-center rounded-lg ${warning
                    ? 'bg-[#F5F1E8] text-[#745932]' : 'bg-[#F6EEED] text-[#8C4745]'}`}>
                    <Icon className="h-4 w-4" aria-hidden="true" />
                    <span className="sr-only">{entry.level}</span>
                  </span>
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-[#626961]">
                      <span className="break-words font-medium">{entry.source}</span>
                      {entry.count > 1 && (
                        <span className="rounded bg-[#EFEFEA] px-1.5 font-medium tabular-nums">×{entry.count}</span>
                      )}
                      <time className="tabular-nums sm:ml-auto" dateTime={entry.lastSeenAt}>
                        {formatTimestamp ? formatTimestamp(entry.lastSeenAt) : entry.lastSeenAt}
                      </time>
                    </div>
                    <p className="select-text text-[13px] font-semibold leading-5 [overflow-wrap:anywhere]">{entry.message}</p>
                    {(entry.detail || entry.meta) && (
                      <details className="text-[11px] text-[#555E55]">
                        <summary className="w-fit cursor-pointer font-medium text-[#37685E] hover:underline">
                          {isEn ? 'Technical details' : 'Chi tiết kỹ thuật'}
                        </summary>
                        <pre className="mt-2 max-h-56 select-text overflow-auto whitespace-pre-wrap break-all rounded-lg bg-[#F5F6F3] p-3 font-mono leading-5">
                          {entry.detail}
                          {entry.meta ? `${entry.detail ? '\n' : ''}${JSON.stringify(entry.meta, null, 2)}` : ''}
                        </pre>
                      </details>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
          <Pagination
            currentPage={safePage}
            totalItems={filteredLogs.length}
            pageSize={pageSize}
            onPageChange={setPage}
            className="border-t border-[#E4E1DA] px-3 py-2"
          />
        </>
      )}
    </section>
  );
}
