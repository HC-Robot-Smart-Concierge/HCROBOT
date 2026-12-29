import React, { useState, useEffect, useMemo } from 'react';
import { RefreshButton } from '../../../components/common/RefreshButton';
import { ToastNotification } from '../../../components/dashboard/ToastNotification';
import { useTemporaryNotification } from '../../../hooks/useTemporaryNotification';

import { Pagination } from '../../../components/common/Pagination';
import { useLanguage } from '../../../context/LanguageContext';
import { useSystemSettings } from '../../../context/SystemSettingsContext';
import { parseUtcDate } from '../../../utils/systemTimezone';
import {
  fetchLogs,
  fetchLogStatistics,
  fetchLogTrace,
  fetchAuditLogs,
  getLogExportUrl,
} from '../../../services/logsApi';
import { fetchChatSessions, fetchSessionMessages } from '../../../services/aiApi';
import { getAuthHeaders } from '../../../services/authApi';
import { AdminLogsAuditAndChatViews, AdminChatTranscriptModal } from './AdminLogsAuditAndChatViews';
import AdminRuntimeErrorsView from './AdminRuntimeErrorsView';
import {
  FilterBar,
  FilterClearButton,
  FilterMultiSelect,
  FilterSearch,
} from '../../../components/common/FilterBar';

const auditActorTypes = {
  ADMIN: 'logsAuditActorAdmin',
  STAFF: 'logsAuditActorStaff',
  GUEST: 'logsAuditActorGuest',
  ROBOT: 'logsAuditActorRobot',
  AI: 'logsAuditActorAi',
  SYSTEM: 'logsAuditActorSystem',
};

export const AdminLogsTab = ({ subTabProp = 'operational', onSelectSubTab }) => {
  const { t, language } = useLanguage();
  const { timezone: systemTimezone } = useSystemSettings();
  const [activeView, setActiveView] = useState(subTabProp || 'operational'); // 'operational' | 'audit' | 'conversations'
  const [logs, setLogs] = useState([]);
  const [totalLogs, setTotalLogs] = useState(0);
  const [auditLogs, setAuditLogs] = useState([]);
  const [totalAudit, setTotalAudit] = useState(0);
  const [isAuditLoading, setIsAuditLoading] = useState(true);
  const [auditError, setAuditError] = useState(false);
  const [auditSearchInput, setAuditSearchInput] = useState('');
  const [auditSearch, setAuditSearch] = useState('');
  const [auditActorTypesSelected, setAuditActorTypesSelected] = useState([]);
  const [auditReload, setAuditReload] = useState(0);
  const [chatSessions, setChatSessions] = useState([]);
  const [isChatLoading, setIsChatLoading] = useState(false);
  const [chatSearchQuery, setChatSearchQuery] = useState('');
  const [selectedChatSession, setSelectedChatSession] = useState(null);
  const [chatMessages, setChatMessages] = useState([]);
  const [isChatModalLoading, setIsChatModalLoading] = useState(false);

  const [statistics, setStatistics] = useState({
    total: 0,
    errors: 0,
    critical: 0,
    warnings: 0,
    ai_requests: 0,
    robot_events: 0,
    dispatch_events: 0,
  });

  const [isLoading, setIsLoading] = useState(true);
  const [isLiveStreaming, setIsLiveStreaming] = useState(true);
  const [toastMessage, showToast, dismissToast] = useTemporaryNotification();

  const [currentPage, setCurrentPage] = useState(() => {
    try {
      const p = parseInt(new URLSearchParams(window.location.search).get('page'), 10);
      return !isNaN(p) && p > 0 ? p : 1;
    } catch {
      return 1;
    }
  });
  const pageSize = 15;

  const switchView = (nextView) => {
    setActiveView(nextView);
    setCurrentPage(1);
    if (typeof onSelectSubTab === 'function') {
      onSelectSubTab(nextView);
    }
  };

  useEffect(() => {
    if (
      subTabProp &&
      ['operational', 'audit', 'conversations', 'errors'].includes(subTabProp) &&
      subTabProp !== activeView
    ) {
      setActiveView(subTabProp);
      setCurrentPage(1);
    }
  }, [subTabProp]);

  const handlePageChange = (newPage) => {
    setCurrentPage(newPage);
    try {
      const params = new URLSearchParams(window.location.search);
      params.set('tab', 'Logs');
      params.set('page', newPage.toString());
      window.history.pushState(null, '', `${window.location.pathname}?${params.toString()}`);
    } catch { }
  };

  useEffect(() => {
    const onPopState = () => {
      try {
        const p = parseInt(new URLSearchParams(window.location.search).get('page'), 10);
        if (!isNaN(p) && p > 0) setCurrentPage(p);
      } catch { }
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  // Filters
  const [selectedLevels, setSelectedLevels] = useState([]);
  const [selectedCategories, setSelectedCategories] = useState([]);
  const [selectedDepartments, setSelectedDepartments] = useState([]);
  const [searchQuery, setSearchQuery] = useState('');

  // Selected Log Modal
  const [selectedLog, setSelectedLog] = useState(null);
  // Trace Modal
  const [activeTrace, setActiveTrace] = useState(null);
  const [isTraceLoading, setIsTraceLoading] = useState(false);


  const formatLogMessage = (msg) => {
    if (!msg || typeof msg !== 'string') return '';
    const isEN = language === 'EN';

    // Helper: translate department or role strings
    const translateDeptOrRole = (info) => {
      if (!info) return '';
      const map = {
        'Bộ phận Quản trị': 'Operations Admin',
        'Bộ Phận Quản Trị': 'Operations Admin',
        'Bộ phận Bếp': 'Kitchen Dept',
        'Bộ phận Hành lý': 'Bellman Dept',
        'Bộ phận Nhà hàng': 'Restaurant Dept',
        'Bộ phận Trợ lý Concierge & Đặt xe': 'Concierge & Taxi Booking',
        'Bộ phận Buồng phòng': 'Housekeeping Dept',
        'Bộ phận Lễ tân': 'Reception Dept',
        'Bộ phận Phục vụ phòng': 'Room Service Dept',
        'Bộ phận Kỹ thuật': 'Maintenance Dept',
        'Bộ phận Y tế': 'Medical Dept',
        'Bộ phận Hậu cần': 'Logistics Dept',
        'Bộ phận An ninh': 'Security Dept',
        'Bộ phận Dịch vụ khách hàng': 'Customer Service Dept',
      };
      return map[info.trim()] || info;
    };

    // 1. Raw pattern: [STAFF] admin performed LOGIN on SESSION:...
    const staffMatch = msg.match(/^\[([A-Z_]+)\]\s+([\w\d_-]+)\s+performed\s+([A-Z_]+)(?:\s+on\s+([A-Z_]+):?([^\s]*))?/i);
    if (staffMatch) {
      const [, , actor, action, resource] = staffMatch;
      const act = action.toUpperCase();
      const isRobot = actor.toLowerCase().startsWith('robot');

      if (isEN) {
        const prefix = isRobot ? 'Robot' : 'Staff';
        const resStr = resource ? ` (${resource})` : '';
        if (act === 'LOGIN') return `${prefix} '${actor}' successfully logged into the system.`;
        if (act === 'LOGOUT') return `${prefix} '${actor}' successfully logged out of the system.`;
        if (act === 'CREATE') return `${prefix} '${actor}' created new data${resStr}.`;
        if (act === 'UPDATE') return `${prefix} '${actor}' updated data${resStr}.`;
        if (act === 'DELETE') return `${prefix} '${actor}' deleted data from the system${resStr}.`;
        return `${prefix} '${actor}' performed ${action.toLowerCase()} action.`;
      } else {
        const prefix = isRobot ? 'Robot' : 'Nhân viên';
        const resStr = resource ? ` (${resource})` : '';
        if (act === 'LOGIN') return `${prefix} '${actor}' đã đăng nhập thành công vào hệ thống.`;
        if (act === 'LOGOUT') return `${prefix} '${actor}' đã đăng xuất thành công khỏi hệ thống.`;
        if (act === 'CREATE') return `${prefix} '${actor}' đã tạo mới dữ liệu${resStr}.`;
        if (act === 'UPDATE') return `${prefix} '${actor}' đã cập nhật thông tin dữ liệu${resStr}.`;
        if (act === 'DELETE') return `${prefix} '${actor}' đã xóa dữ liệu khỏi hệ thống${resStr}.`;
        return `${prefix} '${actor}' đã thực hiện thao tác ${action.toLowerCase()}.`;
      }
    }

    // 2. Stored Vietnamese patterns:
    // e.g. "Nhân viên 'admin' (Bộ phận Quản trị) đã đăng nhập thành công vào hệ thống."
    //      "Nhân viên 'robot_01' (Robot Kiosk Unit 01) đã đăng nhập thành công vào hệ thống."
    //      "Nhân viên 'bellman' (Bộ phận Hành lý) đã đăng xuất thành công khỏi hệ thống."
    //      "Nhân viên 'admin' đã đăng nhập thành công vào hệ thống."
    const vnStaffRegex = /^(?:Nhân viên|Robot)\s+'([^']+)'(?:\s+\(([^)]+)\))?\s+(.+)$/i;
    const vnMatch = msg.match(vnStaffRegex);
    if (vnMatch) {
      const [, actor, info, actionText] = vnMatch;
      const isRobot = actor.toLowerCase().startsWith('robot') || (info && info.toLowerCase().includes('robot'));

      if (isEN) {
        const prefix = isRobot ? 'Robot' : 'Staff';
        const infoStr = info ? ` (${translateDeptOrRole(info)})` : '';

        if (/đã đăng nhập thành công/i.test(actionText)) {
          return `${prefix} '${actor}'${infoStr} successfully logged into the system.`;
        }
        if (/đã đăng xuất thành công/i.test(actionText)) {
          return `${prefix} '${actor}'${infoStr} successfully logged out of the system.`;
        }
        if (/đã tạo mới dữ liệu/i.test(actionText)) {
          const res = actionText.match(/\(([^)]+)\)/);
          return `${prefix} '${actor}'${infoStr} created new data${res ? ` (${res[1]})` : ''}.`;
        }
        if (/đã cập nhật/i.test(actionText)) {
          const res = actionText.match(/\(([^)]+)\)/);
          return `${prefix} '${actor}'${infoStr} updated data${res ? ` (${res[1]})` : ''}.`;
        }
        if (/đã xóa dữ liệu/i.test(actionText)) {
          const res = actionText.match(/\(([^)]+)\)/);
          return `${prefix} '${actor}'${infoStr} deleted data from the system${res ? ` (${res[1]})` : ''}.`;
        }
        if (/đã thực hiện thao tác/i.test(actionText)) {
          const actMatch = actionText.match(/đã thực hiện thao tác\s+([^\s.]+)/i);
          return `${prefix} '${actor}'${infoStr} performed ${actMatch ? actMatch[1] : 'an'} action on the system.`;
        }
        return `${prefix} '${actor}'${infoStr} ${actionText}`;
      } else {
        if (isRobot && msg.startsWith('Nhân viên')) {
          return msg.replace(/^Nhân viên/, 'Robot');
        }
        return msg;
      }
    }

    // 3. Failed login attempt pattern
    if (!isEN) {
      const failedMatch = msg.match(/^Failed login attempt for username '([^']+)'/i);
      if (failedMatch) {
        return `Đăng nhập thất bại cho tài khoản '${failedMatch[1]}'`;
      }
    }

    // 4. Session & token cleanup
    const sessionText = isEN ? 'Session' : 'Phiên làm việc';
    return msg.replace(/SESSION:[a-zA-Z0-9_\-]+/gi, sessionText)
              .replace(/token:[a-zA-Z0-9_\-\.]+/gi, '***');
  };

  const loadLogsData = async (overrides = {}) => {
    if (activeView === 'operational') {
      const levels = overrides.levels !== undefined ? overrides.levels : selectedLevels;
      const categories = overrides.categories !== undefined ? overrides.categories : selectedCategories;
      const departments = overrides.departments !== undefined ? overrides.departments : selectedDepartments;
      const searchVal = overrides.search !== undefined ? overrides.search : searchQuery;
      try {
        const res = await fetchLogs({
          page: overrides.page !== undefined ? overrides.page : currentPage,
          limit: pageSize,
          level: levels.length > 0 ? levels : 'ALL',
          category: categories.length > 0 ? categories : 'ALL',
          department: departments.length > 0 ? departments : 'ALL',
          search: searchVal,
        });
        if (res && res.status === 'success') {
          setLogs(res.items || []);
          setTotalLogs(res.total || 0);
        }
      } catch {
        // Fallback
      }
    } else if (activeView === 'conversations') {
      setIsChatLoading(true);
      try {
        const res = await fetchChatSessions();
        if (Array.isArray(res)) {
          setChatSessions(res);
        }
      } catch {
        // Fallback
      } finally {
        setIsChatLoading(false);
      }
    }
  };

  useEffect(() => {
    if (activeView !== 'audit') return;
    const controller = new AbortController();
    setIsAuditLoading(true);
    setAuditError(false);
    fetchAuditLogs({
      page: currentPage,
      limit: pageSize,
      search: auditSearch,
      actor_type: auditActorTypesSelected,
    }, { signal: controller.signal }).then((res) => {
      if (controller.signal.aborted) return;
      const succeeded = res?.status === 'success';
      setAuditLogs(succeeded ? (res.items || []) : []);
      setTotalAudit(succeeded ? (res.total || 0) : 0);
      setAuditError(!succeeded);
      setIsAuditLoading(false);
    });
    return () => controller.abort();
  }, [activeView, currentPage, auditSearch, auditActorTypesSelected, auditReload]);

  const loadStats = async () => {
    try {
      const res = await fetchLogStatistics();
      if (res && res.status === 'success') {
        setStatistics(res.data || {});
      }
    } catch {
      // Fallback
    }
  };

  const handleManualRefresh = async () => {
    setIsLoading(true);
    try {
      await Promise.all([loadLogsData(), loadStats()]);
      showToast(language === 'EN' ? 'Refreshed latest log data.' : 'Đã làm mới dữ liệu nhật ký mới nhất.');
    } catch {
      showToast(language === 'EN' ? 'Failed to refresh data.' : 'Không thể làm mới dữ liệu.');
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    const loadAll = async () => {
      setIsLoading(true);
      await Promise.all([loadLogsData(), loadStats()]);
      setIsLoading(false);
    };
    loadAll();
  }, [activeView, currentPage, selectedLevels, selectedCategories, selectedDepartments]);

  useEffect(() => {
    let interval = null;
    if (isLiveStreaming && activeView === 'operational') {
      interval = setInterval(() => {
        if (typeof document !== 'undefined' && document.hidden) return;
        loadLogsData();
        loadStats();
      }, 15000);
    }
    return () => {
      if (interval) clearInterval(interval);
    };
  }, [isLiveStreaming, activeView, currentPage, selectedLevels, selectedCategories, selectedDepartments]);

  const handleSearchSubmit = (e) => {
    e.preventDefault();
    if (currentPage === 1) loadLogsData();
    else handlePageChange(1);
  };

  const updateMultiFilter = (setter) => (nextValues) => {
    setter(nextValues);
    if (currentPage !== 1) handlePageChange(1);
  };

  const hasOperationalFilters = Boolean(
    searchQuery.trim() ||
      selectedLevels.length > 0 ||
      selectedCategories.length > 0 ||
      selectedDepartments.length > 0
  );

  const clearOperationalFilters = () => {
    const onlySearchActive =
      selectedLevels.length === 0 &&
      selectedCategories.length === 0 &&
      selectedDepartments.length === 0 &&
      Boolean(searchQuery);
    setSearchQuery('');
    setSelectedLevels([]);
    setSelectedCategories([]);
    setSelectedDepartments([]);
    if (currentPage !== 1) {
      handlePageChange(1);
    } else if (onlySearchActive) {
      loadLogsData({ levels: [], categories: [], departments: [], search: '', page: 1 });
    }
  };

  const handleAuditSearch = (e) => {
    e.preventDefault();
    setAuditSearch(auditSearchInput.trim());
    if (currentPage !== 1) handlePageChange(1);
  };

  const clearAuditFilters = () => {
    setAuditSearchInput('');
    setAuditSearch('');
    setAuditActorTypesSelected([]);
    if (currentPage !== 1) handlePageChange(1);
  };

  const handleExportLogs = async (format = 'csv') => {
    const url = getLogExportUrl(format, {
      level: selectedLevels.length > 0 ? selectedLevels : 'ALL',
      category: selectedCategories.length > 0 ? selectedCategories : 'ALL',
      department: selectedDepartments.length > 0 ? selectedDepartments : 'ALL',
      search: searchQuery,
    });
    showToast(
      language === 'EN'
        ? `Downloading ${format.toUpperCase()} log file...`
        : `Đang tải xuống tệp Log ${format.toUpperCase()}...`
    );
    try {
      const response = await fetch(url, { headers: getAuthHeaders() });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      const blob = await response.blob();
      const blobUrl = window.URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = blobUrl;
      link.download = `hcrobot_logs.${format === 'json' ? 'json' : 'csv'}`;
      document.body.appendChild(link);
      link.click();
      setTimeout(() => {
        document.body.removeChild(link);
        window.URL.revokeObjectURL(blobUrl);
      }, 2000);
    } catch {
      showToast(
        language === 'EN'
          ? 'Failed to export log file.'
          : 'Không thể xuất tệp Log.'
      );
    }
  };

  const handleOpenTrace = async (correlationId) => {
    if (!correlationId) return;
    setIsTraceLoading(true);
    setActiveTrace({ correlation_id: correlationId, timeline: [] });
    try {
      const res = await fetchLogTrace(correlationId);
      if (res && res.status === 'success') {
        setActiveTrace(res);
      } else {
        showToast(language === 'EN' ? 'Corresponding trace sequence not found.' : 'Không tìm thấy chuỗi trace tương ứng.');
      }
    } catch {
      showToast(language === 'EN' ? 'Failed to query lifecycle trace.' : 'Lỗi truy vấn trace vòng đời.');
    } finally {
      setIsTraceLoading(false);
    }
  };

  const handleOpenChatTranscript = async (session) => {
    if (!session?.id) return;
    setSelectedChatSession(session);
    setChatMessages([]);
    setIsChatModalLoading(true);
    try {
      const res = await fetchSessionMessages(session.id);
      setChatMessages(Array.isArray(res) ? res : []);
    } catch {
      setChatMessages([]);
    } finally {
      setIsChatModalLoading(false);
    }
  };

  const filteredChatSessions = useMemo(() => {
    const q = chatSearchQuery.trim().toLowerCase();
    if (!q) return chatSessions;
    return chatSessions.filter(
      (s) =>
        String(s.id || '').toLowerCase().includes(q) ||
        String(s.room_number || '').toLowerCase().includes(q) ||
        String(s.guest_name || '').toLowerCase().includes(q)
    );
  }, [chatSessions, chatSearchQuery]);

  const paginatedChatSessions = useMemo(() => {
    const start = (currentPage - 1) * pageSize;
    return filteredChatSessions.slice(start, start + pageSize);
  }, [filteredChatSessions, currentPage, pageSize]);

  const formatTimestamp = (ts) => {
    if (!ts) return '--:--:--';
    try {
      const d = parseUtcDate(ts);
      if (!d) return ts;
      const locale = language === 'EN' ? 'en-US' : 'vi-VN';
      return (
        d.toLocaleTimeString(locale, { hour12: false, timeZone: systemTimezone }) +
        ' ' +
        d.toLocaleDateString(locale, { timeZone: systemTimezone })
      );
    } catch {
      return ts;
    }
  };

  const getLevelBadgeStyle = (level = '') => {
    const l = level.toUpperCase();
    if (l === 'CRITICAL' || l === 'ERROR') {
      return {
        backgroundColor: '#252823',
        color: '#FAF6EB',
        borderColor: '#252823',
      };
    }
    if (l === 'WARNING') {
      return {
        backgroundColor: '#F2ECE1',
        color: '#252823',
        borderColor: '#D3BF9C',
      };
    }
    return {
      backgroundColor: '#FFFFFF',
      color: '#4E4A42',
      borderColor: '#D3BF9C',
    };
  };

  return (
    <div className="w-full flex flex-col min-h-full pb-4" style={{ color: '#252823' }}>
      <ToastNotification message={toastMessage} onClose={dismissToast} />

      {/* Header Bar - aligns seamlessly with sidebar brand box line */}
      <div
        className="h-16 px-5 border-b flex items-center justify-between gap-4 shrink-0 sticky top-0 z-20"
        style={{ borderColor: '#D3BF9C', backgroundColor: '#FFFFFF' }}
      >
        <div className="min-w-0">
          <h2 className="text-sm sm:text-base font-bold tracking-tight leading-tight truncate" style={{ color: '#252823' }}>
            {activeView === 'errors' ? (language === 'EN' ? 'System errors' : 'Lỗi hệ thống') : t('logsTabTitle')}
          </h2>
          <p className="text-[10px] sm:text-[11px] font-normal truncate mt-0.5" style={{ color: '#4E4A42' }}>
            {activeView === 'errors'
              ? (language === 'EN' ? 'Issues recorded in this browser session' : 'Các sự cố ghi nhận trong phiên làm việc này')
              : t('logsTabSubtitle')}
          </p>
        </div>

        {activeView !== 'errors' && <div className="flex items-center gap-2 shrink-0">
          <button
            onClick={() => handleExportLogs('csv')}
            className="px-3 py-1.5 rounded-lg border text-xs font-medium cursor-pointer transition-all hover:bg-[#F2ECE1]/80"
            style={{
              backgroundColor: '#F2ECE1',
              borderColor: '#D3BF9C',
              color: '#252823',
            }}
          >
            {t('logsExportCsv')}
          </button>
          <button
            onClick={() => handleExportLogs('json')}
            className="px-3 py-1.5 rounded-lg border text-xs font-medium cursor-pointer transition-all hover:bg-[#F2ECE1]/80"
            style={{
              backgroundColor: '#F2ECE1',
              borderColor: '#D3BF9C',
              color: '#252823',
            }}
          >
            {t('logsExportJson')}
          </button>
        </div>}
      </div>

      {/* Content Body */}
      <div className="p-4 space-y-3">

      {/* 4 Metric Cards (Single Compact Row) */}
      {activeView !== 'errors' && <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
        <div className="p-3 rounded-xl border flex flex-col justify-between" style={{ backgroundColor: '#FFFFFF', borderColor: '#D3BF9C' }}>
          <div className="text-[11px] font-semibold" style={{ color: '#4E4A42' }}>{t('logsMetricTotal')}</div>
          <div className="flex items-baseline gap-1.5 my-1">
            <span className="text-2xl font-bold" style={{ color: '#252823' }}>
              {statistics.total || totalLogs}
            </span>
            <span className="text-xs" style={{ color: '#4E4A42' }}>{t('logsMetricEvents')}</span>
          </div>
          <div className="text-[10px] font-medium" style={{ color: '#4E4A42' }}></div>
        </div>

        <div className="p-3 rounded-xl border flex flex-col justify-between" style={{ backgroundColor: '#FFFFFF', borderColor: '#D3BF9C' }}>
          <div className="text-[11px] font-semibold" style={{ color: '#4E4A42' }}>{t('logsMetricWarning')}</div>
          <div className="flex items-baseline gap-1.5 my-1">
            <span className="text-2xl font-bold" style={{ color: '#252823' }}>{statistics.warnings || 0}</span>
            <span className="text-xs" style={{ color: '#4E4A42' }}>{t('logsMetricToReview')}</span>
          </div>
          <div className="text-[10px] font-medium" style={{ color: '#4E4A42' }}></div>
        </div>

        <div className="p-3 rounded-xl border flex flex-col justify-between" style={{ backgroundColor: '#FFFFFF', borderColor: '#D3BF9C' }}>
          <div className="text-[11px] font-semibold" style={{ color: '#4E4A42' }}>{t('logsMetricErrors')}</div>
          <div className="flex items-baseline gap-1.5 my-1">
            <span className="text-2xl font-bold" style={{ color: '#252823' }}>{(statistics.errors || 0) + (statistics.critical || 0)}</span>
            <span className="text-xs" style={{ color: '#4E4A42' }}>{t('logsMetricErrorsUnit')}</span>
          </div>
          <div className="text-[10px] font-medium" style={{ color: '#4E4A42' }}></div>
        </div>

        <div className="p-3 rounded-xl border flex flex-col justify-between" style={{ backgroundColor: '#FFFFFF', borderColor: '#D3BF9C' }}>
          <div className="text-[11px] font-semibold" style={{ color: '#4E4A42' }}>{t('logsMetricTraceStatus')}</div>
          <div className="flex items-baseline gap-1.5 my-1">
            <span className="text-2xl font-bold" style={{ color: '#252823' }}>{isLiveStreaming ? t('logsMetricLiveAuto') : t('logsMetricManual')}</span>
          </div>
        </div>
      </div>}

      {activeView === 'audit' && (
        <FilterBar search={
          <FilterSearch
            value={auditSearchInput}
            onChange={(e) => setAuditSearchInput(e.target.value)}
            onSubmit={handleAuditSearch}
            onClear={() => {
              setAuditSearchInput('');
              setAuditSearch('');
              if (currentPage !== 1) handlePageChange(1);
            }}
            clearLabel={language === 'EN' ? 'Clear search' : 'Xóa từ khóa'}
            placeholder={t('logsAuditSearchPlaceholder')}
            maxLength={200}
          />
        }>
          <FilterMultiSelect
            label={t('logsAuditActorType')}
            allLabel={t('logsAuditAllActors')}
            selectedLabel={(n) => (language === 'EN' ? `${n} Actor Types` : `${n} loại tác nhân`)}
            values={auditActorTypesSelected}
            options={Object.entries(auditActorTypes).map(([value, labelKey]) => ({
              value,
              label: t(labelKey),
            }))}
            onChange={updateMultiFilter(setAuditActorTypesSelected)}
          />
          {(auditActorTypesSelected.length > 0 || auditSearchInput || auditSearch) && (
            <FilterClearButton onClick={clearAuditFilters}>
              {t('logsAuditClearFilters')}
            </FilterClearButton>
          )}
          <RefreshButton onClick={() => setAuditReload((value) => value + 1)} loading={isAuditLoading} iconOnly />
        </FilterBar>
      )}

      {activeView === 'operational' ? (
        <>
          <FilterBar search={
            <FilterSearch
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              onSubmit={handleSearchSubmit}
              onClear={() => {
                setSearchQuery('');
                if (currentPage !== 1) handlePageChange(1);
                else loadLogsData({ search: '' });
              }}
              clearLabel={language === 'EN' ? 'Clear search' : 'Xóa từ khóa'}
              placeholder={t('logsSearchPlaceholder')}
            />
          }>
            <FilterMultiSelect
              label={t('logsAllLevels')}
              allLabel={t('logsAllLevels')}
              selectedLabel={(n) => (language === 'EN' ? `${n} Levels` : `${n} mức độ`)}
              values={selectedLevels}
              options={[
                { value: 'INFO', label: 'INFO' },
                { value: 'WARNING', label: 'WARNING' },
                { value: 'ERROR', label: 'ERROR' },
                { value: 'CRITICAL', label: 'CRITICAL' },
              ]}
              onChange={updateMultiFilter(setSelectedLevels)}
            />
            <FilterMultiSelect
              label={t('logsAllCategories')}
              allLabel={t('logsAllCategories')}
              selectedLabel={(n) => (language === 'EN' ? `${n} Categories` : `${n} phân loại`)}
              values={selectedCategories}
              options={[
                { value: 'AUDIT', label: t('logsCatAudit') },
                { value: 'SYSTEM', label: t('logsCatSystem') },
                { value: 'ROBOT', label: t('logsCatRobot') },
                { value: 'AI', label: t('logsCatAi') },
                { value: 'SERVICE', label: t('logsCatService') },
              ]}
              onChange={updateMultiFilter(setSelectedCategories)}
            />
            <FilterMultiSelect
              label={t('logsAllDepartments')}
              allLabel={t('logsAllDepartments')}
              selectedLabel={(n) => (language === 'EN' ? `${n} Departments` : `${n} phòng ban`)}
              values={selectedDepartments}
              options={[
                { value: 'reception', label: t('deptReception') },
                { value: 'room_service', label: t('deptFB') },
                { value: 'bell_services', label: t('deptBell') },
                { value: 'maintenance', label: t('deptMaintenance') },
              ]}
              onChange={updateMultiFilter(setSelectedDepartments)}
            />
            {hasOperationalFilters && (
              <FilterClearButton onClick={clearOperationalFilters}>
                {language === 'EN' ? 'Clear filters' : 'Xóa bộ lọc'}
              </FilterClearButton>
            )}
            <RefreshButton onClick={handleManualRefresh} loading={isLoading} iconOnly />
          </FilterBar>

          {/* Logs Table */}
          <div
            className="rounded-xl border overflow-hidden shadow-none"
            style={{
              backgroundColor: '#FFFFFF',
              borderColor: '#D3BF9C',
            }}
          >
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr
                    className="border-b text-[11px] font-semibold uppercase tracking-wider"
                    style={{
                      backgroundColor: '#F2ECE1',
                      borderColor: '#D3BF9C',
                      color: '#252823',
                    }}
                  >
                    <th className="py-2 px-3 w-28">{t('logsColTime')}</th>
                    <th className="py-2 px-3 w-24 text-center">{t('logsColLevel')}</th>
                    <th className="py-2 px-3 w-32">{t('logsColCategory')}</th>
                    <th className="py-2 px-3 w-32">{t('logsColActor')}</th>
                    <th className="py-2 px-3">{t('logsColMessage')}</th>
                    <th className="py-2 px-3 w-32 text-right">{t('logsColAction')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y text-xs" style={{ borderColor: '#E0D0B4' }}>
                  {isLoading && logs.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-6 text-center" style={{ color: '#4E4A42' }}>
                        {t('logsLoading')}
                      </td>
                    </tr>
                  ) : logs.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-6 text-center" style={{ color: '#4E4A42' }}>
                        {t('logsEmpty')}
                      </td>
                    </tr>
                  ) : (
                    logs.map((item) => {
                      const badgeStyle = getLevelBadgeStyle(item.level);
                      return (
                        <tr
                          key={item.id}
                          className="hover:bg-[#FAF6EB]/50 transition-colors"
                          style={{ borderColor: '#E0D0B4' }}
                        >
                          <td className="py-2 px-3 font-mono text-[11px]" style={{ color: '#4E4A42' }}>
                            {formatTimestamp(item.timestamp)}
                          </td>
                          <td className="py-2 px-3 text-center">
                            <span
                              className="px-2 py-0.5 rounded text-[10px] font-semibold border"
                              style={badgeStyle}
                            >
                              {item.level}
                            </span>
                          </td>
                          <td className="py-2 px-3 font-semibold text-[11px]" style={{ color: '#252823' }}>
                            {item.category}
                          </td>
                          <td className="py-2 px-3 font-mono text-[11px]" style={{ color: '#4E4A42' }}>
                            {item.actor_id || item.actor_type || 'N/A'}
                          </td>
                          <td className="py-2 px-3 font-medium text-[11px]" style={{ color: '#252823' }}>
                            {formatLogMessage(item.message)}
                          </td>
                          <td className="py-2 px-3 text-right space-x-1.5">
                            {item.correlation_id && (
                              <button
                                onClick={() => handleOpenTrace(item.correlation_id)}
                                className="text-[11px] font-bold px-2 py-0.5 rounded border cursor-pointer hover:bg-stone-200"
                                style={{
                                  backgroundColor: '#F2ECE1',
                                  borderColor: '#D3BF9C',
                                  color: '#252823',
                                }}
                                title={t('logsActionTrace')}
                              >
                                {t('logsActionTrace')}
                              </button>
                            )}
                            <button
                              onClick={() => setSelectedLog(item)}
                              className="text-[11px] font-bold px-2 py-0.5 rounded border cursor-pointer hover:bg-stone-200"
                              style={{
                                backgroundColor: '#F2ECE1',
                                borderColor: '#D3BF9C',
                                color: '#252823',
                              }}
                            >
                              {t('logsActionView')}
                            </button>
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
              totalItems={totalLogs}
              pageSize={pageSize}
              onPageChange={handlePageChange}
              className="border-t px-3 py-2"
            />
          </div>
        </>
      ) : activeView === 'errors' ? (
        <AdminRuntimeErrorsView
          language={language}
          formatTimestamp={formatTimestamp}
          currentPage={currentPage}
          pageSize={pageSize}
          onPageChange={handlePageChange}
        />
      ) : (
        <AdminLogsAuditAndChatViews
          activeView={activeView}
          auditLogs={auditLogs}
          totalAudit={totalAudit}
          isAuditLoading={isAuditLoading}
          auditError={auditError}
          currentPage={currentPage}
          pageSize={pageSize}
          onPageChange={handlePageChange}
          formatTimestamp={formatTimestamp}
          chatSearchQuery={chatSearchQuery}
          onChatSearchChange={setChatSearchQuery}
          onRefreshChat={loadLogsData}
          isChatLoading={isChatLoading}
          filteredChatSessions={filteredChatSessions}
          paginatedChatSessions={paginatedChatSessions}
          onOpenChatTranscript={handleOpenChatTranscript}
        />
      )}
      </div>

      {/* MODAL: LOG DETAILS */}
      {selectedLog && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div
            className="max-w-xl w-full p-4 rounded-xl border shadow-xl space-y-3"
            style={{
              backgroundColor: '#FFFFFF',
              borderColor: '#D3BF9C',
            }}
          >
            <div className="flex items-center justify-between border-b pb-2" style={{ borderColor: '#D3BF9C' }}>
              <h3 className="text-xs font-bold" style={{ color: '#252823' }}>
                {t('logsDetailTitle')} #{selectedLog.id}
              </h3>
              <button
                onClick={() => setSelectedLog(null)}
                className="text-xs font-bold px-2 py-0.5 rounded border cursor-pointer"
                style={{
                  backgroundColor: '#F2ECE1',
                  borderColor: '#D3BF9C',
                  color: '#252823',
                }}
              >
                {t('logsDetailClose')}
              </button>
            </div>

            <div className="space-y-2 text-xs">
              <div className="p-2.5 rounded border space-y-1" style={{ backgroundColor: '#F2ECE1', borderColor: '#D3BF9C' }}>
                <div className="font-semibold text-xs" style={{ color: '#252823' }}>
                  {formatLogMessage(selectedLog.message)}
                </div>
                <div className="text-[10px] font-mono" style={{ color: '#4E4A42' }}>
                  {t('logsDetailTime')} {selectedLog.timestamp}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2 text-[11px]">
                <div className="p-2 rounded border" style={{ backgroundColor: '#FFFFFF', borderColor: '#D3BF9C' }}>
                  <span style={{ color: '#4E4A42' }}>{t('logsDetailLevel')} </span>
                  <span className="font-bold" style={{ color: '#252823' }}>{selectedLog.level}</span>
                </div>
                <div className="p-2 rounded border" style={{ backgroundColor: '#FFFFFF', borderColor: '#D3BF9C' }}>
                  <span style={{ color: '#4E4A42' }}>{t('logsDetailCategory')} </span>
                  <span className="font-bold" style={{ color: '#252823' }}>{selectedLog.category}</span>
                </div>
                <div className="p-2 rounded border" style={{ backgroundColor: '#FFFFFF', borderColor: '#D3BF9C' }}>
                  <span style={{ color: '#4E4A42' }}>{t('logsDetailActor')} </span>
                  <span className="font-mono font-bold" style={{ color: '#252823' }}>
                    {selectedLog.actor_id || selectedLog.actor_type || 'N/A'}
                  </span>
                </div>
                <div className="p-2 rounded border" style={{ backgroundColor: '#FFFFFF', borderColor: '#D3BF9C' }}>
                  <span style={{ color: '#4E4A42' }}>{t('logsDetailModule')} </span>
                  <span className="font-mono font-bold" style={{ color: '#252823' }}>{selectedLog.module || 'core'}</span>
                </div>
              </div>

              {selectedLog.correlation_id && (
                <div className="p-2 rounded border flex items-center justify-between" style={{ backgroundColor: '#F2ECE1', borderColor: '#D3BF9C' }}>
                  <div>
                    <span className="text-[10px] font-bold text-stone-500 block">{t('logsDetailCorrelation')}</span>
                    <span className="font-mono text-xs font-bold text-stone-800">{selectedLog.correlation_id}</span>
                  </div>
                  <button
                    onClick={() => {
                      const corr = selectedLog.correlation_id;
                      setSelectedLog(null);
                      handleOpenTrace(corr);
                    }}
                    className="px-2.5 py-1 rounded bg-[#9E8055] text-white text-[11px] font-bold cursor-pointer"
                  >
                    {t('logsDetailViewFullTrace')}
                  </button>
                </div>
              )}

              {selectedLog.metadata && (
                <div>
                  <div className="text-[10px] font-semibold mb-1" style={{ color: '#4E4A42' }}>{t('logsDetailMetadata')}</div>
                  <pre
                    className="p-2.5 rounded border text-[11px] font-mono overflow-x-auto max-h-40"
                    style={{
                      backgroundColor: '#F2ECE1',
                      borderColor: '#D3BF9C',
                      color: '#252823',
                    }}
                  >
                    {JSON.stringify(selectedLog.metadata, null, 2)}
                  </pre>
                </div>
              )}
            </div>

            <div className="flex justify-end pt-2 border-t" style={{ borderColor: '#D3BF9C' }}>
              <button
                onClick={() => setSelectedLog(null)}
                className="px-3 py-1.5 rounded text-xs font-semibold border cursor-pointer"
                style={{
                  backgroundColor: '#252823',
                  borderColor: '#252823',
                  color: '#FAF6EB',
                }}
              >
                {t('logsDetailDone')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: TRANSACTION TRACE TIMELINE */}
      {activeTrace && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="max-w-2xl w-full bg-white p-6 rounded-2xl border border-[#E0D0B4] shadow-2xl space-y-4 animate-in fade-in zoom-in-95 duration-200 max-h-[85vh] flex flex-col">
            <div className="flex items-center justify-between border-b pb-3">
              <div>
                <h3 className="text-sm font-bold text-stone-900">
                  {t('logsTraceTitle')} #{activeTrace.correlation_id}
                </h3>
                <p className="text-[11px] text-stone-500">
                  {t('logsTraceSteps').replace('{count}', activeTrace.total_steps || activeTrace.timeline?.length || 0)}
                </p>
              </div>
              <button
                onClick={() => setActiveTrace(null)}
                className="w-7 h-7 rounded-full bg-stone-100 text-stone-600 hover:bg-stone-200 flex items-center justify-center font-bold text-xs cursor-pointer"
              >
                ✕
              </button>
            </div>

            <div className="flex-1 overflow-y-auto custom-scrollbar space-y-3 pr-1 text-xs">
              {isTraceLoading ? (
                <div className="py-10 text-center text-stone-500">{t('logsTraceLoading')}</div>
              ) : activeTrace.timeline?.length === 0 ? (
                <div className="py-10 text-center text-stone-500">{t('logsTraceEmpty')}</div>
              ) : (
                activeTrace.timeline?.map((step, idx) => (
                  <div key={step.id || idx} className="p-3 bg-stone-50 rounded-xl border border-[#E0D0B4] space-y-1">
                    <div className="flex items-center justify-between">
                      <span className="font-mono text-[10px] text-indigo-600 font-bold">
                        {t('logsTraceStep')} {idx + 1} • {step.event_type || step.category}
                      </span>
                      <span className="font-mono text-[10px] text-stone-500">
                        {step.timestamp}
                      </span>
                    </div>
                    <div className="font-semibold text-stone-900">{formatLogMessage(step.message)}</div>
                    <div className="text-[10px] text-stone-500">
                      Module: <span className="font-mono">{step.module}</span> • {t('logsColActor')}: <span className="font-mono">{step.actor_id || step.actor_type}</span>
                    </div>
                  </div>
                ))
              )}
            </div>

            <div className="flex justify-end pt-3 border-t">
              <button
                onClick={() => setActiveTrace(null)}
                className="px-4 py-2 rounded-xl text-xs font-bold bg-stone-900 text-white cursor-pointer"
              >
                {t('logsDetailClose')}
              </button>
            </div>
          </div>
        </div>
      )}

      <AdminChatTranscriptModal
        session={selectedChatSession}
        messages={chatMessages}
        isLoading={isChatModalLoading}
        formatTimestamp={formatTimestamp}
        onClose={() => setSelectedChatSession(null)}
      />
    </div>
  );
};
