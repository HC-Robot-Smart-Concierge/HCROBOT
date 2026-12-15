import React, { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Check, Copy, Search, Trash2, XCircle } from 'lucide-react';
import {
  clearAdminErrorLogs,
  subscribeAdminErrorLogs,
} from '../../../services/adminErrorLogger';

const LEVEL_OPTIONS = ['ALL', 'ERROR', 'WARNING'];

export default function AdminRuntimeErrorsView({ language = 'VI', formatTimestamp }) {
  const isEn = language === 'EN';
  const [logs, setLogs] = useState([]);
  const [levelFilter, setLevelFilter] = useState('ALL');
  const [search, setSearch] = useState('');
  const [copied, setCopied] = useState(false);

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

  return (
    <div className="space-y-3 text-[#252823]">
      {/* Summary & Controls */}
      <div className="rounded-xl border border-[#D3BF9C] bg-white p-3.5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="px-2.5 py-1 rounded-lg bg-[#FAF6EB] border border-[#D3BF9C] font-bold">
            {isEn ? 'Total' : 'Tổng lỗi'}: {logs.length}
          </span>
          <span className="px-2.5 py-1 rounded-lg bg-[#FBEAE8] border border-[#E8C5C2] text-[#9C3B36] font-bold">
            ERROR: {errorCount}
          </span>
          <span className="px-2.5 py-1 rounded-lg bg-[#FDF6E3] border border-[#E8D5A3] text-[#7A5D18] font-bold">
            WARNING: {warnCount}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center rounded-lg border border-[#D3BF9C] bg-[#FAF6EB] p-0.5">
            {LEVEL_OPTIONS.map((opt) => (
              <button
                key={opt}
                type="button"
                onClick={() => setLevelFilter(opt)}
                className={`px-2.5 py-1 rounded-md text-[11px] font-bold cursor-pointer transition-colors ${
                  levelFilter === opt
                    ? 'bg-[#252823] text-[#FAF6EB]'
                    : 'text-[#4E4A42] hover:text-[#252823]'
                }`}
              >
                {opt === 'ALL' ? (isEn ? 'All' : 'Tất cả') : opt}
              </button>
            ))}
          </div>

          <div className="relative">
            <Search className="w-3.5 h-3.5 text-[#8A8173] absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={isEn ? 'Filter errors...' : 'Tìm lỗi, thiết bị, API...'}
              className="pl-8 pr-3 py-1.5 rounded-lg border border-[#D3BF9C] bg-[#FAF6EB] text-xs text-[#252823] placeholder-[#8A8173] focus:outline-none focus:border-[#9E8055] w-52"
            />
          </div>

          <button
            type="button"
            onClick={handleCopyJson}
            disabled={filteredLogs.length === 0}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#D3BF9C] bg-[#FAF6EB] hover:bg-[#F2ECE1] text-xs font-semibold cursor-pointer disabled:opacity-40"
          >
            {copied ? <Check className="w-3.5 h-3.5 text-emerald-700" /> : <Copy className="w-3.5 h-3.5" />}
            <span>{copied ? (isEn ? 'Copied' : 'Đã chép') : 'Copy JSON'}</span>
          </button>

          <button
            type="button"
            onClick={clearAdminErrorLogs}
            disabled={logs.length === 0}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#E8C5C2] bg-[#FFF8F7] hover:bg-[#FBEAE8] text-xs font-semibold text-[#9C3B36] cursor-pointer disabled:opacity-40"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>{isEn ? 'Clear' : 'Xóa log'}</span>
          </button>
        </div>
      </div>

      {/* Log entries */}
      {filteredLogs.length === 0 ? (
        <div className="rounded-xl border border-[#D3BF9C] bg-white p-8 text-center text-xs text-[#4E4A42]">
          {isEn
            ? 'No system/hardware/API errors recorded in this session.'
            : 'Chưa ghi nhận lỗi hệ thống, phần cứng hoặc API nào trong phiên làm việc này.'}
        </div>
      ) : (
        <div className="space-y-2">
          {filteredLogs.map((entry) => {
            const isWarn = entry.level === 'WARNING';
            return (
              <div
                key={entry.id}
                className={`rounded-xl border p-3.5 bg-white space-y-1.5 ${
                  isWarn ? 'border-[#E8D5A3]' : 'border-[#E8C5C2]'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <span
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                        isWarn
                          ? 'bg-[#FDF6E3] text-[#7A5D18] border-[#E8D5A3]'
                          : 'bg-[#FBEAE8] text-[#9C3B36] border-[#E8C5C2]'
                      }`}
                    >
                      {isWarn ? <AlertTriangle className="w-3 h-3" /> : <XCircle className="w-3 h-3" />}
                      {entry.level}
                    </span>
                    <span className="px-2 py-0.5 rounded bg-[#FAF6EB] border border-[#D3BF9C] text-[10px] font-mono font-bold text-[#252823]">
                      {entry.source}
                    </span>
                    {entry.count > 1 && (
                      <span className="px-1.5 py-0.5 rounded-full bg-[#252823] text-[#FAF6EB] text-[10px] font-mono font-bold">
                        x{entry.count}
                      </span>
                    )}
                  </div>
                  <span className="text-[11px] font-mono text-[#4E4A42]">
                    {formatTimestamp ? formatTimestamp(entry.lastSeenAt) : entry.lastSeenAt}
                  </span>
                </div>

                <p className="text-xs font-semibold text-[#252823] break-words">{entry.message}</p>

                {(entry.detail || entry.meta) && (
                  <details className="text-[11px] text-[#4E4A42]">
                    <summary className="cursor-pointer font-medium text-[#86693F] hover:underline select-none">
                      {isEn ? 'Technical details' : 'Chi tiết kỹ thuật'}
                    </summary>
                    <pre className="mt-1.5 p-2.5 rounded-lg bg-[#FAF6EB] border border-[#E0D0B4] font-mono text-[10.5px] overflow-x-auto whitespace-pre-wrap break-all">
                      {entry.detail}
                      {entry.meta ? `${entry.detail ? '\n' : ''}${JSON.stringify(entry.meta, null, 2)}` : ''}
                    </pre>
                  </details>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
