import { RefreshButton } from '../../../components/common/RefreshButton';
import { ToastNotification } from '../../../components/dashboard/ToastNotification';
import { useTemporaryNotification } from '../../../hooks/useTemporaryNotification';
import React, { useState, useEffect, useMemo } from 'react';
import {
  Play,
  ExternalLink,
  RotateCw,
  X,
  Copy,
  Check,
  MessageSquareText,
  Loader2,
  AlertCircle,
} from 'lucide-react';
import {
  fetchHumanSupportSessions,
  fetchVideoCallMetrics,
  syncCloudinaryRecordings,
} from '../../../services/conciergeApi';
import { Pagination } from '../../../components/common/Pagination';
import { useLanguage } from '../../../context/LanguageContext';

export const AdminVideoCallsTab = () => {
  const { language } = useLanguage();
  const isEn = language === 'EN';
  const tr = (vi, en) => (isEn ? en : vi);

  const [sessions, setSessions] = useState([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isSyncing, setIsSyncing] = useState(false);
  const [toastMessage, showToast, dismissToast] = useTemporaryNotification(4000);
  const [error, setError] = useState(null);

  // Filters
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [recordingStatusFilter, setRecordingStatusFilter] = useState('all');
  const [searchTerm, setSearchTerm] = useState('');

  // Metrics
  const [metrics, setMetrics] = useState({
    total_calls: 0,
    ready_recordings: 0,
    saving_recordings: 0,
    failed_recordings: 0,
    no_recordings: 0,
  });

  // Video Player Modal & Alternative / Exception Flow State
  const [playingVideo, setPlayingVideo] = useState(null);
  const [videoError, setVideoError] = useState(false);
  const [videoErrorCode, setVideoErrorCode] = useState(null);
  const [isVideoLoading, setIsVideoLoading] = useState(false);
  const [useMp4Fallback, setUseMp4Fallback] = useState(false);
  const [autoRetriedMp4, setAutoRetriedMp4] = useState(false);
  const [retryCount, setRetryCount] = useState(0);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [detectedDuration, setDetectedDuration] = useState(null);
  const [transcriptSession, setTranscriptSession] = useState(null);

  // Pagination
  const [currentPage, setCurrentPage] = useState(() => {
    try {
      const p = parseInt(new URLSearchParams(window.location.search).get('page'), 10);
      return !isNaN(p) && p > 0 ? p : 1;
    } catch {
      return 1;
    }
  });
  const pageSize = 10;

  const handlePageChange = (newPage) => {
    setCurrentPage(newPage);
    try {
      const params = new URLSearchParams(window.location.search);
      params.set('tab', 'Video Calls');
      params.set('page', newPage.toString());
      window.history.pushState(null, '', `${window.location.pathname}?${params.toString()}`);
    } catch {
      // ignore history errors
    }
  };

  useEffect(() => {
    const onPopState = () => {
      try {
        const p = parseInt(new URLSearchParams(window.location.search).get('page'), 10);
        if (!isNaN(p) && p > 0) setCurrentPage(p);
      } catch {
        // ignore
      }
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const loadData = async () => {
    setIsLoading(true);
    setError(null);
    try {
      const [sessionsData, metricsData] = await Promise.all([
        fetchHumanSupportSessions(null, 100, 0),
        fetchVideoCallMetrics(startDate || null, endDate || null),
      ]);
      setSessions(Array.isArray(sessionsData) ? sessionsData : []);
      if (metricsData) {
        setMetrics(metricsData);
      }
    } catch (err) {
      console.error('[AdminVideoCalls] Error loading data:', err);
      setError('load_failed');
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, [startDate, endDate]);

  const getEffectiveRecordingStatus = (session) => {
    const rStat = (session?.recording_status || '').toLowerCase();
    const hasUrl = Boolean(session?.recording_url && session.recording_url.trim());
    if (rStat === 'saving') return 'saving';
    if (rStat === 'failed') return 'failed';
    if (hasUrl) return 'ready';
    return 'none';
  };

  const filteredSessions = useMemo(() => {
    const matched = sessions.filter((session) => {
      if (startDate && session.created_at) {
        const sDate = new Date(startDate);
        const itemDate = new Date(session.created_at);
        if (itemDate < sDate) return false;
      }
      if (endDate && session.created_at) {
        const eDate = new Date(endDate);
        eDate.setHours(23, 59, 59, 999);
        const itemDate = new Date(session.created_at);
        if (itemDate > eDate) return false;
      }

      const effectiveStatus = getEffectiveRecordingStatus(session);
      if (recordingStatusFilter !== 'all' && effectiveStatus !== recordingStatusFilter) {
        return false;
      }

      if (searchTerm.trim()) {
        const term = searchTerm.toLowerCase().trim();
        const codeMatch = (session.session_code || '').toLowerCase().includes(term);
        const robotMatch = (session.origin_robot_code || '').toLowerCase().includes(term);
        const ticketMatch = (session.linked_request_id || '').toLowerCase().includes(term);
        if (!codeMatch && !robotMatch && !ticketMatch) return false;
      }

      return true;
    });

    const priorityWeight = { ready: 3, saving: 2, failed: 1, none: 0 };
    return [...matched].sort((a, b) => {
      const pA = priorityWeight[getEffectiveRecordingStatus(a)] ?? 0;
      const pB = priorityWeight[getEffectiveRecordingStatus(b)] ?? 0;
      if (pA !== pB) return pB - pA;
      const tA = a.created_at ? new Date(a.created_at).getTime() : 0;
      const tB = b.created_at ? new Date(b.created_at).getTime() : 0;
      return tB - tA;
    });
  }, [sessions, startDate, endDate, recordingStatusFilter, searchTerm]);

  const paginatedSessions = useMemo(() => {
    const start = (currentPage - 1) * pageSize;
    return filteredSessions.slice(start, start + pageSize);
  }, [filteredSessions, currentPage]);

  const handleResetFilters = () => {
    setStartDate('');
    setEndDate('');
    setRecordingStatusFilter('all');
    setSearchTerm('');
    handlePageChange(1);
  };

  const handleSyncRecordings = async () => {
    setIsSyncing(true);
    try {
      const res = await syncCloudinaryRecordings();
      const count = typeof res?.synced_count === 'number' ? res.synced_count : 0;
      showToast(
        isEn
          ? `Synchronized ${count} call recording${count === 1 ? '' : 's'}.`
          : `Đã đồng bộ ${count} bản ghi cuộc gọi.`
      );
      await loadData();
    } catch (err) {
      console.error('[AdminVideoCalls] Sync error:', err);
      showToast(
        isEn
          ? 'Unable to synchronize call recordings right now.'
          : 'Không thể đồng bộ bản ghi cuộc gọi lúc này.'
      );
    } finally {
      setIsSyncing(false);
    }
  };

  const supportsAlternateMp4Stream = (rawUrl = '') =>
    rawUrl.includes('/video/upload/') && /\.webm(\?.*)?$/i.test(rawUrl);

  const handleOpenVideoPlayer = (session) => {
    const rawUrl = (session?.recording_url || '').trim();
    const canTranscodeMp4 = supportsAlternateMp4Stream(rawUrl);
    setPlayingVideo(session);
    setVideoError(false);
    setVideoErrorCode(null);
    setIsVideoLoading(true);
    setUseMp4Fallback(canTranscodeMp4);
    setAutoRetriedMp4(false);
    setRetryCount(0);
    setCopiedUrl(false);
    setDetectedDuration(session?.recording_duration > 0 ? session.recording_duration : null);
  };

  const getActivePlaybackUrl = () => {
    if (!playingVideo || !playingVideo.recording_url) return '';
    let url = playingVideo.recording_url.trim();
    if (useMp4Fallback && supportsAlternateMp4Stream(url)) {
      url = url.replace(/\.webm(\?.*)?$/i, '.mp4$1');
    }
    if (retryCount > 0) {
      const sep = url.includes('?') ? '&' : '?';
      url = `${url}${sep}_retry=${retryCount}`;
    }
    return url;
  };

  const handleVideoElementError = (e) => {
    const rawUrl = (playingVideo?.recording_url || '').trim();
    const canSwitchFormat = supportsAlternateMp4Stream(rawUrl);

    if (canSwitchFormat && !autoRetriedMp4) {
      setAutoRetriedMp4(true);
      setUseMp4Fallback((prev) => !prev);
      setIsVideoLoading(true);
      setVideoError(false);
      return;
    }

    setIsVideoLoading(false);
    setVideoError(true);
    setVideoErrorCode(e?.currentTarget?.error?.code || 0);
  };

  const getVideoErrorMessage = (code) => {
    if (code === 1) {
      return tr('Quá trình tải video đã bị hủy.', 'Video loading was aborted.');
    }
    if (code === 2) {
      return tr(
        'Lỗi kết nối mạng trong khi tải luồng video từ máy chủ.',
        'Network error while loading the video stream from the server.'
      );
    }
    if (code === 3) {
      return tr(
        'Lỗi giải mã khung hình (codec video chưa tương thích với trình duyệt).',
        'Video decoding error (codec is not compatible with this browser).'
      );
    }
    if (code === 4) {
      return tr(
        'Không tìm thấy file bản ghi trên máy chủ hoặc định dạng nguồn không được hỗ trợ.',
        'Recording file was not found on the server or the format is unsupported.'
      );
    }
    return tr(
      'Không thể phát trực tiếp luồng video trên trình duyệt.',
      'Unable to play this video stream directly in the browser.'
    );
  };

  const handleCopyVideoUrl = async () => {
    if (!playingVideo?.recording_url) return;
    try {
      await navigator.clipboard.writeText(playingVideo.recording_url);
      setCopiedUrl(true);
      setTimeout(() => setCopiedUrl(false), 2500);
    } catch {
      setCopiedUrl(false);
    }
  };

  const formatTimestamp = (ts) => {
    if (!ts) return '—';
    try {
      const d = new Date(ts);
      const locale = isEn ? 'en-US' : 'vi-VN';
      return `${d.toLocaleTimeString(locale, { hour12: false })} ${d.toLocaleDateString(locale)}`;
    } catch {
      return ts;
    }
  };

  const formatCallStatus = (rawStatus) => {
    const s = String(rawStatus || 'Resolved').trim();
    const lower = s.toLowerCase();
    if (lower === 'resolved' || lower === 'closed' || lower === 'completed') {
      return tr('Đã kết thúc', 'Resolved');
    }
    if (lower === 'connected' || lower === 'in progress' || lower === 'active') {
      return tr('Đang kết nối', 'Connected');
    }
    if (lower === 'pending' || lower === 'ringing') {
      return tr('Đang chờ', 'Pending');
    }
    if (lower === 'missed' || lower === 'cancelled') {
      return tr('Nhỡ / Đã hủy', 'Missed');
    }
    return s;
  };

  const getRecordingBadge = (status) => {
    if (status === 'failed') {
      return {
        label: tr('Lưu thất bại', 'Failed'),
        style: { backgroundColor: '#262626', color: '#F2EFE9', borderColor: '#262626' },
      };
    }
    if (status === 'saving') {
      return {
        label: tr('Đang lưu', 'Processing'),
        style: { backgroundColor: '#E9E5DC', color: '#262626', borderColor: '#BFBFBD' },
      };
    }
    if (status === 'ready') {
      return {
        label: tr('Có thể xem', 'Available'),
        style: { backgroundColor: '#E9E5DC', color: '#262626', borderColor: '#BFBFBD' },
      };
    }
    return {
      label: tr('Không có bản ghi', 'No Recording'),
      style: { backgroundColor: '#FFFFFF', color: '#8C8C8C', borderColor: '#BFBFBD' },
    };
  };

  const hasActiveFilters = Boolean(startDate || endDate || recordingStatusFilter !== 'all' || searchTerm);

  return (
    <div className="w-full flex flex-col min-h-full pb-4" style={{ color: '#262626' }}>
      <ToastNotification message={toastMessage} onClose={dismissToast} />

      {/* Header Bar - aligns seamlessly with System Logs & Audit Trail */}
      <div
        className="h-16 px-5 border-b flex items-center justify-between gap-4 shrink-0 sticky top-0 z-20"
        style={{ borderColor: '#BFBFBD', backgroundColor: '#F2EFE9' }}
      >
        <div className="min-w-0">
          <h2 className="text-sm sm:text-base font-bold tracking-tight leading-tight truncate" style={{ color: '#262626' }}>
            {tr('Cuộc Gọi Video & Bản Ghi Cuộc Gọi', 'Video Calls & Call Recordings')}
          </h2>
          <p className="text-[10px] sm:text-[11px] font-normal truncate mt-0.5" style={{ color: '#8C8C8C' }}>
            {tr(
              'Giám sát phiên gọi hỗ trợ trực tiếp từ Kiosk, nhân viên lễ tân và lịch sử bản ghi cuộc gọi',
              'Direct tracking of live kiosk support sessions, front desk calls, and archived call recordings'
            )}
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleSyncRecordings}
            disabled={isSyncing || isLoading}
            title={tr('Đồng bộ danh sách bản ghi cuộc gọi', 'Synchronize call recordings')}
            className="px-3 py-1.5 rounded-lg border text-xs font-medium cursor-pointer transition-all hover:bg-[#E9E5DC]/80 disabled:opacity-50"
            style={{
              backgroundColor: '#E9E5DC',
              borderColor: '#BFBFBD',
              color: '#262626',
            }}
          >
            {isSyncing ? tr('Đang đồng bộ...', 'Syncing...') : tr('Đồng bộ bản ghi', 'Sync Recordings')}
          </button>

          <RefreshButton onClick={loadData} loading={isLoading} disabled={isSyncing} />
        </div>
      </div>

      {/* Content Body */}
      <div className="p-4 space-y-3">
        {/* 4 Metric Cards (Static display blocks matching System Logs & Audit Trail) */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
          <div
            className="p-3 rounded-xl border flex flex-col justify-between"
            style={{ backgroundColor: '#FFFFFF', borderColor: '#BFBFBD' }}
          >
            <div className="text-[11px] font-semibold uppercase" style={{ color: '#8C8C8C' }}>
              {tr('TỔNG CUỘC GỌI', 'TOTAL CALL SESSIONS')}
            </div>
            <div className="flex items-baseline gap-1.5 my-1">
              <span className="text-2xl font-bold" style={{ color: '#262626' }}>
                {metrics.total_calls}
              </span>
              <span className="text-xs" style={{ color: '#8C8C8C' }}>
                {tr('phiên gọi', 'sessions')}
              </span>
            </div>
          </div>

          <div
            className="p-3 rounded-xl border flex flex-col justify-between"
            style={{ backgroundColor: '#FFFFFF', borderColor: '#BFBFBD' }}
          >
            <div className="text-[11px] font-semibold uppercase" style={{ color: '#8C8C8C' }}>
              {tr('BẢN GHI SẴN SÀNG', 'AVAILABLE RECORDINGS')}
            </div>
            <div className="flex items-baseline gap-1.5 my-1">
              <span className="text-2xl font-bold" style={{ color: '#262626' }}>
                {metrics.ready_recordings}
              </span>
              <span className="text-xs" style={{ color: '#8C8C8C' }}>
                {tr('có thể xem', 'playable')}
              </span>
            </div>
          </div>

          <div
            className="p-3 rounded-xl border flex flex-col justify-between"
            style={{ backgroundColor: '#FFFFFF', borderColor: '#BFBFBD' }}
          >
            <div className="text-[11px] font-semibold uppercase" style={{ color: '#8C8C8C' }}>
              {tr('ĐANG XỬ LÝ LƯU', 'PROCESSING ARCHIVE')}
            </div>
            <div className="flex items-baseline gap-1.5 my-1">
              <span className="text-2xl font-bold" style={{ color: '#262626' }}>
                {metrics.saving_recordings}
              </span>
              <span className="text-xs" style={{ color: '#8C8C8C' }}>
                {tr('đang lưu', 'in queue')}
              </span>
            </div>
          </div>

          <div
            className="p-3 rounded-xl border flex flex-col justify-between"
            style={{ backgroundColor: '#FFFFFF', borderColor: '#BFBFBD' }}
          >
            <div className="text-[11px] font-semibold uppercase" style={{ color: '#8C8C8C' }}>
              {tr('LƯU THẤT BẠI', 'RECORDING ERRORS')}
            </div>
            <div className="flex items-baseline gap-1.5 my-1">
              <span className="text-2xl font-bold" style={{ color: '#262626' }}>
                {metrics.failed_recordings}
              </span>
              <span className="text-xs" style={{ color: '#8C8C8C' }}>
                {tr('lỗi', 'errors')}
              </span>
            </div>
          </div>
        </div>

        {/* Filter Bar (Matches System Logs & Audit Trail) */}
        <div
          className="p-2.5 rounded-xl border flex flex-col lg:flex-row items-stretch lg:items-center justify-between gap-2.5"
          style={{
            backgroundColor: '#E9E5DC',
            borderColor: '#BFBFBD',
          }}
        >
          <div className="w-full lg:w-80">
            <input
              type="text"
              value={searchTerm}
              onChange={(e) => { setSearchTerm(e.target.value); handlePageChange(1); }}
              placeholder={tr(
                'Tìm theo mã phiên, mã robot, ticket...',
                'Search session ID, robot code, ticket...'
              )}
              className="w-full px-3 py-1.5 rounded-lg text-xs font-normal border focus:outline-none"
              style={{
                backgroundColor: '#FFFFFF',
                borderColor: '#BFBFBD',
                color: '#262626',
              }}
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <label
              className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs"
              style={{ backgroundColor: '#FFFFFF', borderColor: '#BFBFBD', color: '#262626' }}
            >
              <span style={{ color: '#8C8C8C' }}>{tr('Từ:', 'From:')}</span>
              <input
                type="date"
                value={startDate}
                onChange={(e) => { setStartDate(e.target.value); handlePageChange(1); }}
                className="bg-transparent text-xs focus:outline-none cursor-pointer"
                style={{ color: '#262626' }}
              />
            </label>

            <label
              className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs"
              style={{ backgroundColor: '#FFFFFF', borderColor: '#BFBFBD', color: '#262626' }}
            >
              <span style={{ color: '#8C8C8C' }}>{tr('Đến:', 'To:')}</span>
              <input
                type="date"
                value={endDate}
                onChange={(e) => { setEndDate(e.target.value); handlePageChange(1); }}
                className="bg-transparent text-xs focus:outline-none cursor-pointer"
                style={{ color: '#262626' }}
              />
            </label>

            <select
              value={recordingStatusFilter}
              onChange={(e) => { setRecordingStatusFilter(e.target.value); handlePageChange(1); }}
              className="px-2.5 py-1.5 rounded-lg text-xs font-medium border focus:outline-none cursor-pointer"
              style={{
                backgroundColor: '#FFFFFF',
                borderColor: '#BFBFBD',
                color: '#262626',
              }}
            >
              <option value="all">{tr('Tất cả trạng thái', 'All Statuses')}</option>
              <option value="ready">{tr('Có thể xem', 'Available')}</option>
              <option value="saving">{tr('Đang lưu', 'Processing')}</option>
              <option value="failed">{tr('Lưu thất bại', 'Failed')}</option>
              <option value="none">{tr('Không có bản ghi', 'No Recording')}</option>
            </select>

            {hasActiveFilters && (
              <button
                type="button"
                onClick={handleResetFilters}
                className="px-2.5 py-1.5 rounded-lg border text-xs font-medium cursor-pointer transition-colors hover:bg-stone-100"
                style={{
                  backgroundColor: '#FFFFFF',
                  borderColor: '#BFBFBD',
                  color: '#262626',
                }}
              >
                {tr('Xóa lọc', 'Reset')}
              </button>
            )}
          </div>
        </div>

        {/* Sessions & Recordings Table */}
        <div
          className="rounded-xl border overflow-hidden shadow-none"
          style={{
            backgroundColor: '#FFFFFF',
            borderColor: '#BFBFBD',
          }}
        >
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr
                  className="border-b text-[11px] font-semibold uppercase tracking-wider"
                  style={{
                    backgroundColor: '#E9E5DC',
                    borderColor: '#BFBFBD',
                    color: '#262626',
                  }}
                >
                  <th className="py-2.5 px-3.5">{tr('Mã phiên / Ticket', 'Session / Ticket')}</th>
                  <th className="py-2.5 px-3.5">{tr('Kênh gọi & Thiết bị', 'Channel & Device')}</th>
                  <th className="py-2.5 px-3.5">{tr('Thời điểm', 'Timestamp')}</th>
                  <th className="py-2.5 px-3.5">{tr('Thời lượng', 'Duration')}</th>
                  <th className="py-2.5 px-3.5">{tr('Cuộc gọi', 'Call Status')}</th>
                  <th className="py-2.5 px-3.5">{tr('Trạng thái bản ghi', 'Recording')}</th>
                  <th className="py-2.5 px-3.5 text-right">{tr('Thao tác', 'Action')}</th>
                </tr>
              </thead>
              <tbody className="divide-y text-xs" style={{ borderColor: '#E9E5DC' }}>
                {isLoading ? (
                  <tr>
                    <td colSpan={7} className="py-10 text-center" style={{ color: '#8C8C8C' }}>
                      {tr('Đang tải lịch sử cuộc gọi...', 'Loading video call sessions...')}
                    </td>
                  </tr>
                ) : error ? (
                  <tr>
                    <td colSpan={7} className="py-10 text-center space-y-2">
                      <p style={{ color: '#262626' }}>
                        {tr(
                          'Không thể tải danh sách cuộc gọi. Vui lòng kiểm tra kết nối máy chủ.',
                          'Unable to load video call sessions. Please check the server connection.'
                        )}
                      </p>
                      <button
                        type="button"
                        onClick={loadData}
                        className="px-3 py-1 rounded border text-xs font-semibold cursor-pointer"
                        style={{ backgroundColor: '#E9E5DC', borderColor: '#BFBFBD', color: '#262626' }}
                      >
                        {tr('Thử lại', 'Retry')}
                      </button>
                    </td>
                  </tr>
                ) : paginatedSessions.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-10 text-center" style={{ color: '#8C8C8C' }}>
                      {tr(
                        'Không có phiên gọi hoặc bản ghi nào khớp với bộ lọc.',
                        'No call sessions or recordings match the selected filters.'
                      )}
                    </td>
                  </tr>
                ) : (
                  paginatedSessions.map((session) => {
                    const effectiveStatus = getEffectiveRecordingStatus(session);
                    const hasUrl = effectiveStatus === 'ready';
                    const badge = getRecordingBadge(effectiveStatus);
                    const hasMessages = Array.isArray(session.messages) && session.messages.length > 0;

                    return (
                      <tr
                        key={session.id || session.session_code}
                        className="hover:bg-[#F2EFE9]/50 transition-colors"
                        style={{ borderColor: '#E9E5DC' }}
                      >
                        <td className="py-2.5 px-3.5 font-mono text-[11px]" style={{ color: '#262626' }}>
                          <div className="font-semibold">{session.session_code || session.id}</div>
                          {session.linked_request_id && (
                            <div className="text-[10px] font-sans" style={{ color: '#8C8C8C' }}>
                              Ticket: <span className="font-mono">{session.linked_request_id}</span>
                            </div>
                          )}
                        </td>

                        <td className="py-2.5 px-3.5">
                          <div className="font-semibold text-[11px]" style={{ color: '#262626' }}>
                            {tr('Robot Kiosk ⇄ Lễ tân', 'Robot Kiosk ⇄ Front Desk')}
                          </div>
                          <div className="text-[11px] font-mono" style={{ color: '#8C8C8C' }}>
                            {session.origin_robot_code || 'RC-001 (Main Lobby)'}
                          </div>
                        </td>

                        <td className="py-2.5 px-3.5 font-mono text-[11px]" style={{ color: '#8C8C8C' }}>
                          {formatTimestamp(session.created_at)}
                        </td>

                        <td className="py-2.5 px-3.5 font-medium text-[11px]" style={{ color: '#262626' }}>
                          {typeof session.recording_duration === 'number' && session.recording_duration > 0
                            ? `${session.recording_duration}s`
                            : hasUrl
                              ? tr('Đã ghi hình', 'Recorded')
                              : '—'}
                        </td>

                        <td className="py-2.5 px-3.5">
                          <span
                            className="px-2 py-0.5 rounded text-[10px] font-semibold border"
                            style={{
                              backgroundColor: '#FFFFFF',
                              color: '#262626',
                              borderColor: '#BFBFBD',
                            }}
                          >
                            {formatCallStatus(session.status)}
                          </span>
                        </td>

                        <td className="py-2.5 px-3.5">
                          <span
                            className="px-2 py-0.5 rounded text-[10px] font-semibold border"
                            style={badge.style}
                          >
                            {badge.label}
                          </span>
                        </td>

                        <td className="py-2.5 px-3.5 text-right">
                          {!hasUrl && !hasMessages && effectiveStatus !== 'failed' ? (
                            <span className="text-xs" style={{ color: '#8C8C8C' }}>—</span>
                          ) : (
                            <div className="inline-flex items-center justify-end gap-1.5">
                              {hasUrl && (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => handleOpenVideoPlayer(session)}
                                    title={tr('Phát bản ghi cuộc gọi', 'Play call recording')}
                                    className="inline-flex items-center gap-1 text-[11px] font-bold px-2.5 py-0.5 rounded border cursor-pointer hover:bg-stone-200 transition-colors"
                                    style={{
                                      backgroundColor: '#E9E5DC',
                                      borderColor: '#BFBFBD',
                                      color: '#262626',
                                    }}
                                  >
                                    <Play className="w-3 h-3 fill-current" />
                                    <span>{tr('Xem', 'Watch')}</span>
                                  </button>
                                  <a
                                    href={session.recording_url}
                                    target="_blank"
                                    rel="noreferrer"
                                    title={tr('Mở bản ghi trong tab mới', 'Open recording in new tab')}
                                    className="p-1 rounded border hover:bg-stone-200 transition-colors"
                                    style={{
                                      backgroundColor: '#FFFFFF',
                                      borderColor: '#BFBFBD',
                                      color: '#262626',
                                    }}
                                  >
                                    <ExternalLink className="w-3 h-3" />
                                  </a>
                                </>
                              )}
                              {hasMessages && (
                                <button
                                  type="button"
                                  onClick={() => setTranscriptSession(session)}
                                  title={tr('Xem nội dung hội thoại', 'View call transcript')}
                                  className="inline-flex items-center gap-1 text-[11px] font-bold px-2.5 py-0.5 rounded border cursor-pointer hover:bg-stone-200 transition-colors"
                                  style={{
                                    backgroundColor: '#E9E5DC',
                                    borderColor: '#BFBFBD',
                                    color: '#262626',
                                  }}
                                >
                                  <MessageSquareText className="w-3 h-3" />
                                  <span>
                                    {tr('Hội thoại', 'Transcript')} ({session.messages.length})
                                  </span>
                                </button>
                              )}
                              {!hasUrl && effectiveStatus === 'failed' && (
                                <button
                                  type="button"
                                  onClick={handleSyncRecordings}
                                  disabled={isSyncing}
                                  title={tr('Đồng bộ lại bản ghi', 'Retry recording sync')}
                                  className="inline-flex items-center gap-1 text-[11px] font-bold px-2.5 py-0.5 rounded border cursor-pointer hover:bg-stone-200 transition-colors disabled:opacity-50"
                                  style={{
                                    backgroundColor: '#E9E5DC',
                                    borderColor: '#BFBFBD',
                                    color: '#262626',
                                  }}
                                >
                                  <RotateCw className="w-3 h-3" />
                                  <span>{tr('Khôi phục', 'Recover')}</span>
                                </button>
                              )}
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          <Pagination
            currentPage={currentPage}
            totalItems={filteredSessions.length}
            pageSize={pageSize}
            onPageChange={handlePageChange}
            itemName={tr('phiên', 'sessions')}
            className="border-t px-3 py-2"
          />
        </div>
      </div>

      {/* Video Player Modal */}
      {playingVideo && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-xs p-3 md:p-6">
          <div className="bg-neutral-900 text-white rounded-2xl max-w-4xl w-full max-h-[92vh] overflow-hidden shadow-2xl border border-neutral-800 flex flex-col">
            <div className="px-4 py-3 bg-neutral-950/80 border-b border-neutral-800 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 truncate pr-2">
                <Play className="w-3.5 h-3.5 text-neutral-200 fill-current shrink-0" />
                <span className="text-xs font-medium text-neutral-200 truncate">
                  {playingVideo.session_code || playingVideo.id} — {tr('Robot Kiosk ⇄ Lễ tân', 'Robot Kiosk ⇄ Front Desk')}
                </span>
                {detectedDuration ? (
                  <span className="px-2 py-0.5 rounded bg-neutral-800 text-neutral-300 text-[10px] font-mono shrink-0">
                    {Math.round(detectedDuration)}s
                  </span>
                ) : null}
              </div>

              <div className="flex items-center gap-2 shrink-0">
                {supportsAlternateMp4Stream(playingVideo.recording_url || '') && (
                  <button
                    type="button"
                    onClick={() => {
                      setUseMp4Fallback((prev) => !prev);
                      setVideoError(false);
                      setIsVideoLoading(true);
                    }}
                    title={tr('Chuyển đổi định dạng phát MP4 / WebM', 'Switch MP4 / WebM playback format')}
                    className="px-2.5 py-1 rounded-lg bg-neutral-800 hover:bg-neutral-700 text-[11px] text-neutral-200 transition-colors cursor-pointer"
                  >
                    {useMp4Fallback
                      ? tr('Định dạng: MP4', 'Format: MP4')
                      : tr('Định dạng: WebM', 'Format: WebM')}
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => {
                    setPlayingVideo(null);
                    setVideoError(false);
                    setIsVideoLoading(false);
                  }}
                  title={tr('Đóng', 'Close')}
                  className="p-1 rounded-lg hover:bg-white/10 text-neutral-400 hover:text-white transition-colors cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="bg-black flex-1 flex items-center justify-center relative aspect-video max-h-[70vh]">
              {isVideoLoading && !videoError && (
                <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-2 bg-black/50 pointer-events-none">
                  <Loader2 className="w-6 h-6 animate-spin text-neutral-200" />
                  <span className="text-xs text-neutral-300">
                    {tr('Đang tải luồng video...', 'Loading video stream...')}
                  </span>
                </div>
              )}

              {videoError ? (
                <div className="p-6 text-center text-xs text-neutral-300 flex flex-col items-center justify-center gap-3 max-w-lg">
                  <AlertCircle className="w-8 h-8 text-neutral-300" />
                  <div>
                    <p className="font-semibold text-white text-sm">
                      {tr('Không thể phát trực tiếp bản ghi này', 'Unable to play this recording directly')}
                    </p>
                    <p className="text-[11px] text-neutral-400 mt-1">
                      {getVideoErrorMessage(videoErrorCode)}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center justify-center gap-2 mt-2">
                    {supportsAlternateMp4Stream(playingVideo.recording_url || '') && (
                      <button
                        type="button"
                        onClick={() => {
                          setUseMp4Fallback((prev) => !prev);
                          setVideoError(false);
                          setIsVideoLoading(true);
                        }}
                        className="px-3 py-1.5 rounded-lg bg-white text-neutral-900 hover:bg-neutral-200 font-semibold text-xs cursor-pointer transition-colors"
                      >
                        {useMp4Fallback
                          ? tr('Thử phát luồng WebM', 'Try WebM stream')
                          : tr('Chuyển sang định dạng MP4', 'Switch to MP4 format')}
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => {
                        setRetryCount((c) => c + 1);
                        setVideoError(false);
                        setIsVideoLoading(true);
                      }}
                      className="px-3 py-1.5 rounded-lg bg-neutral-800 hover:bg-neutral-700 text-white font-medium text-xs inline-flex items-center gap-1.5 cursor-pointer transition-colors"
                    >
                      <RotateCw className="w-3 h-3" />
                      <span>{tr('Thử lại', 'Retry')}</span>
                    </button>

                    <a
                      href={playingVideo.recording_url}
                      target="_blank"
                      rel="noreferrer"
                      className="px-3 py-1.5 rounded-lg bg-neutral-800 hover:bg-neutral-700 text-white font-medium text-xs inline-flex items-center gap-1.5 transition-colors"
                    >
                      <span>{tr('Mở trong tab mới', 'Open in new tab')}</span>
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  </div>
                </div>
              ) : (
                <video
                  key={`${playingVideo.recording_url}-${useMp4Fallback}-${retryCount}`}
                  src={getActivePlaybackUrl()}
                  controls
                  autoPlay
                  playsInline
                  preload="metadata"
                  onLoadStart={() => setIsVideoLoading(true)}
                  onLoadedMetadata={(e) => {
                    const dur = e?.currentTarget?.duration;
                    if (dur && Number.isFinite(dur) && dur > 0) {
                      setDetectedDuration(Math.round(dur));
                    }
                  }}
                  onCanPlay={() => setIsVideoLoading(false)}
                  onPlaying={() => setIsVideoLoading(false)}
                  onError={handleVideoElementError}
                  className="w-full h-full max-h-[70vh] object-contain"
                >
                  {tr('Trình duyệt không hỗ trợ phát video.', 'Your browser does not support video playback.')}
                </video>
              )}
            </div>

            <div className="px-4 py-2.5 bg-neutral-950 border-t border-neutral-800 text-xs text-neutral-400 flex items-center justify-between gap-2">
              <div className="truncate max-w-[65%] text-[11px] font-mono">
                {playingVideo.origin_robot_code || 'RC-001 (Main Lobby)'}
                {playingVideo.linked_request_id ? ` • ${playingVideo.linked_request_id}` : ''}
              </div>
              <div className="flex items-center gap-3 shrink-0">
                <button
                  type="button"
                  onClick={handleCopyVideoUrl}
                  className="inline-flex items-center gap-1 text-xs text-neutral-300 hover:text-white transition-colors cursor-pointer"
                >
                  {copiedUrl ? <Check className="w-3 h-3 text-white" /> : <Copy className="w-3 h-3 text-neutral-400" />}
                  <span>{copiedUrl ? tr('Đã sao chép', 'Copied') : tr('Sao chép liên kết', 'Copy link')}</span>
                </button>
                <a
                  href={playingVideo.recording_url}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-xs text-neutral-200 hover:text-white hover:underline transition-colors"
                >
                  <span>{tr('Mở tab mới', 'Open in new tab')}</span>
                  <ExternalLink className="w-3 h-3 text-neutral-400" />
                </a>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Transcript / Conversation Modal */}
      {transcriptSession && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4">
          <div
            className="bg-white rounded-2xl max-w-2xl w-full max-h-[80vh] overflow-hidden shadow-2xl border flex flex-col"
            style={{ borderColor: '#BFBFBD' }}
          >
            <div
              className="px-5 py-3.5 border-b flex items-center justify-between"
              style={{ borderColor: '#BFBFBD', backgroundColor: '#F2EFE9' }}
            >
              <div>
                <h3 className="text-sm font-bold" style={{ color: '#262626' }}>
                  {tr('Nội dung hội thoại', 'Call Transcript')} — {transcriptSession.session_code || transcriptSession.id}
                </h3>
                <p className="text-xs" style={{ color: '#8C8C8C' }}>
                  {transcriptSession.room_number || 'Robot Kiosk'} •{' '}
                  {Array.isArray(transcriptSession.messages) ? transcriptSession.messages.length : 0}{' '}
                  {tr('lượt nói', 'messages')}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setTranscriptSession(null)}
                className="p-1.5 rounded-lg hover:bg-stone-200 transition-colors cursor-pointer"
                style={{ color: '#262626' }}
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 overflow-y-auto space-y-3 flex-1" style={{ backgroundColor: '#FAF9F6' }}>
              {(transcriptSession.messages || []).map((msg, i) => {
                const isStaff = String(msg.speaker || '').toLowerCase() === 'staff';
                const mainText = msg.translated_text || msg.text || msg.raw_transcript || '';
                const rawText = msg.raw_transcript || '';
                return (
                  <div
                    key={i}
                    className="p-3 rounded-xl border"
                    style={{
                      backgroundColor: isStaff ? '#E9E5DC' : '#FFFFFF',
                      borderColor: '#BFBFBD',
                    }}
                  >
                    <div className="flex items-center justify-between text-[11px] font-semibold mb-1">
                      <span style={{ color: '#262626' }}>
                        {msg.speaker_name || (isStaff ? tr('Nhân viên hỗ trợ', 'Support Staff') : tr('Khách tại Sảnh', 'Lobby Guest'))}
                      </span>
                      {msg.source_lang && msg.target_lang && msg.needs_translation && (
                        <span className="uppercase" style={{ color: '#8C8C8C' }}>
                          {msg.source_lang} {'->'} {msg.target_lang}
                        </span>
                      )}
                    </div>
                    <p className="text-sm font-medium" style={{ color: '#262626' }}>{mainText}</p>
                    {rawText && rawText !== mainText && (
                      <p className="text-xs italic mt-1" style={{ color: '#8C8C8C' }}>"{rawText}"</p>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
