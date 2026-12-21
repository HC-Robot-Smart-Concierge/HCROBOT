import React, { useState, useEffect } from 'react';
import { RefreshButton } from '../../../components/common/RefreshButton';
import {
  FilterBar,
  FilterClearButton,
  FilterMultiChoices,
  FilterMultiSelect,
  FilterSearch,
} from '../../../components/common/FilterBar';
import {
  PlusCircle,
  Clock,
  CheckCircle2,
  User,
  Bot,
  MapPin,
  RefreshCw,
  Send,
  Building2,
  Sparkles,
  MessageSquare,
  Eye,
  Edit3,
} from 'lucide-react';
import {
  fetchAdminTasks,
  fetchAdminSummary,
  dispatchAdminTask,
  updateAdminTask,
  fetchAdminTaskDetail,
  fetchStaffRoster,
  listRobotProfiles,
} from '../../../services/operationsApi';
import { Pagination } from '../../../components/common/Pagination';
import { useLanguage } from '../../../context/LanguageContext';
import { useSystemSettings } from '../../../context/SystemSettingsContext';
import { formatSystemDateTime } from '../../../utils/systemTimezone';

export const AdminOperationsTab = ({
  currentUser,
  onNotify = () => {},
}) => {
  const { t, language } = useLanguage();
  const { timezone: systemTimezone } = useSystemSettings();
  const formatTaskTime = (task) => {
    if (!task) return '—';
    const locale = language === 'EN' ? 'en-US' : 'vi-VN';
    if (task.created_at) {
      const formatted = formatSystemDateTime(
        task.created_at,
        { timeZone: systemTimezone, hour12: false },
        locale
      );
      if (formatted) return formatted;
    }
    return task.time || '—';
  };

  const [tasks, setTasks] = useState([]);
  const [staffList, setStaffList] = useState([]);
  const [robotFleet, setRobotFleet] = useState([]);

  const [summary, setSummary] = useState({
    total_active: 0,
    all_count: 0,
    reception_count: 0,
    room_service_count: 0,
    bell_services_count: 0,
    maintenance_count: 0,
    concierge_count: 0,
    taxi_count: 0,
  });

  const [deptFilters, setDeptFilters] = useState([]);
  const [statusFilters, setStatusFilters] = useState([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [isCreateModalOpen, setIsCreateModalOpen] = useState(false);
  const [selectedTask, setSelectedTask] = useState(null);
  const [isDetailLoading, setIsDetailLoading] = useState(false);
  const [editTaskForm, setEditTaskForm] = useState({
    status: '',
    assigned_to: '',
    assigned_robot: '',
    note: '',
  });

  const [currentPage, setCurrentPage] = useState(1);
  const pageSize = 20;

  // Reset page when filters change
  useEffect(() => {
    setCurrentPage(1);
  }, [deptFilters, statusFilters, searchQuery]);

  const paginatedTasks = tasks.slice((currentPage - 1) * pageSize, currentPage * pageSize);

  // Form Dispatch State
  const [dispatchForm, setDispatchForm] = useState({
    department: 'Room Service',
    title: '',
    room_number: '',
    guest_name: 'Hotel Guest',
    description: '',
    assigned_staff_name: '',
    assigned_robot_code: '',
  });
  const [isSubmitting, setIsSubmitting] = useState(false);

  const loadData = async (overrides = {}) => {
    setIsLoading(true);
    const effectiveDepts = overrides.department !== undefined ? overrides.department : deptFilters;
    const effectiveStatuses = overrides.status !== undefined ? overrides.status : statusFilters;
    const effectiveSearch = overrides.search !== undefined ? overrides.search : searchQuery;
    try {
      const [tasksData, summaryData, rosterData, fleetData] = await Promise.all([
        fetchAdminTasks({
          department: effectiveDepts.length > 0 ? effectiveDepts : 'All',
          status: effectiveStatuses.length > 0 ? effectiveStatuses : 'All',
          search: effectiveSearch,
        }),
        fetchAdminSummary(),
        fetchStaffRoster(),
        listRobotProfiles().catch(() => []),
      ]);

      if (Array.isArray(tasksData)) {
        setTasks(tasksData);
      }
      if (summaryData) {
        setSummary(summaryData);
      }
      if (Array.isArray(rosterData)) {
        setStaffList(rosterData);
      }
      if (Array.isArray(fleetData)) {
        setRobotFleet(fleetData);
        const firstCode = fleetData[0]?.code || fleetData[0]?.unit_code || fleetData[0]?.id || '';
        if (firstCode) {
          setDispatchForm((prev) => (
            prev.assigned_robot_code ? prev : { ...prev, assigned_robot_code: firstCode }
          ));
        }
      }
    } catch (err) {
      console.error('Error loading operations data:', err);
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, [deptFilters, statusFilters]);

  const handleSearchSubmit = (e) => {
    e.preventDefault();
    loadData();
  };

  const hasActiveFilters = Boolean(
    searchQuery.trim() || statusFilters.length > 0 || deptFilters.length > 0
  );

  const handleClearFilters = () => {
    const onlySearchChanged = deptFilters.length === 0 && statusFilters.length === 0 && Boolean(searchQuery);
    setSearchQuery('');
    setStatusFilters([]);
    setDeptFilters([]);
    if (onlySearchChanged) {
      loadData({ department: [], status: [], search: '' });
    }
  };

  const handleStatusChange = async (ticketId, nextStatus) => {
    try {
      const res = await updateAdminTask(ticketId, { status: nextStatus });
      if (res && res.success) {
        onNotify(t('opsNotifyStatusChanged').replace('{id}', ticketId).replace('{status}', nextStatus));
        loadData();
      }
    } catch (err) {
      onNotify(t('opsNotifyStatusError'));
    }
  };

  const handleOpenTaskDetail = async (task) => {
    setSelectedTask(task);
    setEditTaskForm({
      status: task.status || 'Pending',
      assigned_to: task.assigned_to || '',
      assigned_robot: task.assigned_robot || '',
      note: task.notes || '',
    });

    setIsDetailLoading(true);
    try {
      const detail = await fetchAdminTaskDetail(task.id);
      if (detail) {
        setSelectedTask(detail);
        setEditTaskForm({
          status: detail.status || task.status || 'Pending',
          assigned_to: detail.assigned_to || task.assigned_to || '',
          assigned_robot: detail.assigned_robot || task.assigned_robot || '',
          note: detail.notes || task.notes || '',
        });
      }
    } catch {
      // keep current task
    } finally {
      setIsDetailLoading(false);
    }
  };

  const handleSaveTaskDetail = async (e) => {
    e.preventDefault();
    if (!selectedTask) return;
    try {
      const res = await updateAdminTask(selectedTask.id, {
        status: editTaskForm.status,
        assigned_to: editTaskForm.assigned_to || null,
        assigned_robot: editTaskForm.assigned_robot || null,
        note: editTaskForm.note || null,
      });
      if (res && res.success) {
        onNotify(t('opsNotifyUpdated').replace('{id}', selectedTask.id));
        setSelectedTask(null);
        loadData();
      }
    } catch {
      onNotify(t('opsNotifyUpdateError'));
    }
  };

  const handleDispatchSubmit = async (e) => {
    e.preventDefault();
    if (!dispatchForm.title || !dispatchForm.room_number) {
      onNotify(t('opsNotifyRequiredFields'));
      return;
    }

    setIsSubmitting(true);
    try {
      const res = await dispatchAdminTask(dispatchForm);
      if (res && res.id) {
        onNotify(t('opsNotifyDispatched').replace('{id}', res.id));
        const defaultRobotCode = robotFleet[0]?.code || robotFleet[0]?.unit_code || robotFleet[0]?.id || '';
        setDispatchForm({
          department: 'Room Service',
          title: '',
          room_number: '',
          guest_name: 'Hotel Guest',
          description: '',
          assigned_staff_name: '',
          assigned_robot_code: defaultRobotCode,
        });
        setIsCreateModalOpen(false);
        loadData();
      }
    } catch (err) {
      onNotify(t('opsNotifyDispatchError'));
    } finally {
      setIsSubmitting(false);
    }
  };

  const deptOptions = [
    { value: 'Reception', label: language === 'VI' ? 'Lễ tân' : 'Reception', count: summary.reception_count },
    { value: 'F&B', label: language === 'VI' ? 'Phục vụ phòng' : 'Room Service', count: summary.room_service_count },
    { value: 'Bell Services', label: language === 'VI' ? 'Hành lý' : 'Bell Services', count: summary.bell_services_count },
    { value: 'Maintenance', label: language === 'VI' ? 'Kỹ thuật' : 'Maintenance', count: summary.maintenance_count },
    { value: 'Concierge', label: language === 'VI' ? 'Trợ lý Concierge' : 'Concierge Assistant', count: summary.concierge_count || 0 },
    { value: 'Taxi', label: language === 'VI' ? 'Đặt xe & Taxi' : 'Taxi & Transport', count: summary.taxi_count || 0 },
  ];

  const statusOptions = [
    { value: 'Pending', label: t('pending') },
    { value: 'In Progress', label: t('inProgress') },
    { value: 'Completed', label: t('completed') },
  ];

  return (
    <div className="w-full min-h-full flex flex-col pb-4" style={{ color: '#252823' }}>
      {/* Header Bar - seamlessly aligned with sidebar brand header */}
      <div
        className="h-16 px-5 border-b flex items-center justify-between gap-4 shrink-0 sticky top-0 z-20"
        style={{ borderColor: '#D3BF9C', backgroundColor: '#FAF6EB' }}
      >
        <div className="min-w-0">
          <h2 className="text-sm sm:text-base font-bold tracking-tight leading-tight truncate" style={{ color: '#252823' }}>
            {t('opsTitle')}
          </h2>
          <p className="text-[10px] sm:text-[11px] font-normal truncate mt-0.5" style={{ color: '#4E4A42' }}>
            {t('opsSubtitle')}
          </p>
        </div>

        <button
          onClick={() => setIsCreateModalOpen(true)}
          className="px-3.5 py-1.5 rounded-lg border text-xs font-semibold cursor-pointer transition-colors whitespace-nowrap shrink-0 hover:bg-[#252823]/90 flex items-center gap-1.5"
          style={{
            backgroundColor: '#252823',
            color: '#FAF6EB',
            borderColor: '#252823',
          }}
        >
          <PlusCircle className="w-3.5 h-3.5" />
          <span>{t('opsCreateDispatch')}</span>
        </button>
      </div>

      <div className="p-4 space-y-4">

      {/* SERVICE REQUESTS LIST */}
      <div className="space-y-6">
        <FilterBar search={
          <FilterSearch
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            onSubmit={handleSearchSubmit}
            onClear={() => {
              setSearchQuery('');
              loadData({ search: '' });
            }}
            clearLabel={language === 'VI' ? 'Xóa từ khóa' : 'Clear search'}
            placeholder={t('searchPlaceholder')}
          />
        }>
          <FilterMultiChoices
            label={language === 'VI' ? 'Trạng thái' : 'Status'}
            allLabel={t('opsFilterAllStatus')}
            values={statusFilters}
            options={statusOptions}
            onChange={setStatusFilters}
          />
          <FilterMultiSelect
            label={t('logsAllDepartments')}
            allLabel={`${t('logsAllDepartments')} (${summary.all_count || 0})`}
            selectedLabel={(n) => (language === 'VI' ? `${n} phòng ban` : `${n} Departments`)}
            values={deptFilters}
            options={deptOptions}
            onChange={setDeptFilters}
          />
          {hasActiveFilters && (
            <FilterClearButton onClick={handleClearFilters}>
              {language === 'VI' ? 'Xóa bộ lọc' : 'Clear filters'}
            </FilterClearButton>
          )}
          <RefreshButton onClick={() => loadData()} loading={isLoading} iconOnly />
        </FilterBar>

        {/* Cards List */}
        {isLoading ? (
          <div className="py-20 text-center text-stone-500 flex flex-col items-center justify-center space-y-2">
            <RefreshCw className="w-8 h-8 animate-spin text-stone-700" />
            <p className="text-sm font-semibold">{t('opsLoading')}</p>
          </div>
        ) : paginatedTasks.length === 0 ? (
          <div className="py-16 text-center bg-white rounded-2xl border border-dashed border-[#D3BF9C] text-stone-500 space-y-2">
            <Building2 className="w-10 h-10 mx-auto text-stone-300" />
            <p className="text-sm font-bold text-stone-700">{t('opsEmptyTitle')}</p>
            <p className="text-xs text-stone-500">{t('opsEmptyDesc')}</p>
          </div>
        ) : (
          <div className="space-y-3.5">
            {paginatedTasks.map((task) => {
              const isDone = (task.status || '').toLowerCase() === 'completed';
              const isInProgress =
                (task.status || '').toLowerCase().includes('progress') ||
                (task.status || '').toLowerCase().includes('delivering');

              return (
                <div
                  key={task.id}
                  className="bg-white rounded-2xl border border-[#E0D0B4]/90 shadow-sm hover:shadow-md transition-all p-5 flex flex-col md:flex-row md:items-center justify-between gap-4"
                >
                  {/* Left Meta & Content */}
                  <div className="space-y-2.5 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      {/* ID Badge */}
                      <span className="font-mono text-xs font-extrabold text-stone-900 bg-stone-100 px-2 py-0.5 rounded-md border border-[#E0D0B4]">
                        {task.id}
                      </span>

                      {/* Department Badge */}
                      <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-700 border border-indigo-200">
                        {task.department}
                      </span>

                      {/* Location / Room */}
                      <span className="text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-[#F7F3EA] text-stone-800 border border-[#D3BF9C]">
                        {task.location}
                      </span>

                      {/* Robot Indicator */}
                      {task.assigned_robot && (
                        <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-stone-100 text-stone-700 border border-[#E0D0B4] flex items-center gap-1">
                          <Bot className="w-3 h-3 text-stone-600" />
                          {task.assigned_robot}
                        </span>
                      )}
                    </div>

                    {/* Title & Notes */}
                    <div>
                      <h4 className="text-base font-extrabold text-stone-900 tracking-tight">
                        {task.title}
                      </h4>
                      <p className="text-xs text-stone-600 mt-0.5">
                        <span className="font-semibold text-stone-800">{task.guest_name}</span>
                        {task.notes ? ` — ${t('opsNotes')}: ${task.notes}` : ''}
                      </p>
                    </div>

                    {/* Source & Assigned Staff info */}
                    <div className="flex items-center gap-4 text-[11px] text-stone-500">
                      <span className="flex items-center gap-1">
                        <Clock className="w-3 h-3" />
                        {formatTaskTime(task)}
                      </span>
                      <span>•</span>
                      <span>{t('opsSource')}: {task.source}</span>
                      {task.assigned_to && (
                        <>
                          <span>•</span>
                          <span className="text-indigo-600 font-semibold flex items-center gap-1">
                            <User className="w-3 h-3" />
                            {task.assigned_to}
                          </span>
                        </>
                      )}
                    </div>
                  </div>

                  {/* Right Actions & Status */}
                  <div className="flex items-center gap-2.5 self-end md:self-center border-t md:border-t-0 pt-3 md:pt-0 w-full md:w-auto justify-between md:justify-end">
                    {/* Status Pill */}
                    <div className="text-right">
                      <span
                        className={`text-xs font-extrabold px-3 py-1 rounded-full ${
                          isDone
                            ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                            : isInProgress
                            ? 'bg-amber-50 text-amber-700 border border-amber-200'
                            : 'bg-stone-100 text-stone-700 border border-[#E0D0B4]'
                        }`}
                      >
                        {task.status === 'Completed' ? t('completed') : task.status === 'In Progress' ? t('inProgress') : task.status === 'Pending' ? t('pending') : task.status}
                      </span>
                    </div>

                    {/* Detail button */}
                    <button
                      onClick={() => handleOpenTaskDetail(task)}
                      className="px-3 py-1.5 rounded-xl border border-[#E0D0B4] bg-stone-50 hover:bg-stone-100 text-stone-700 text-xs font-semibold flex items-center gap-1.5 cursor-pointer transition-all shadow-2xs hover:border-[#D3BF9C]"
                    >
                      <Eye className="w-3.5 h-3.5 text-stone-500" />
                      <span>{t('details')}</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Pagination Footer */}
        <Pagination
          currentPage={currentPage}
          totalItems={tasks.length}
          pageSize={pageSize}
          onPageChange={setCurrentPage}
          className="rounded-2xl border border-[#E0D0B4] shadow-sm mt-4 bg-white"
        />
      </div>
      </div>

      {/* MODAL: TASK DETAIL (READ-ONLY FOR ADMIN) */}
      {selectedTask && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="max-w-lg w-full bg-white p-6 rounded-3xl border border-[#E0D0B4] shadow-2xl space-y-4 animate-in fade-in zoom-in-95 duration-200">
            <div className="flex items-center justify-between border-b border-[#E8DCC6] pb-3">
              <div>
                <h3 className="text-base font-black text-stone-900 tracking-tight flex items-center gap-2">
                  <span>{t('opsModalTaskDetailTitle').replace('{id}', selectedTask.id)}</span>
                  <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-700 border border-indigo-200">
                    {selectedTask.department}
                  </span>
                </h3>
                <p className="text-xs text-stone-500 mt-0.5">
                  {t('opsModalLocationGuest')
                    .replace('{location}', selectedTask.location)
                    .replace('{guest}', selectedTask.guest_name)}
                </p>
              </div>
              <button
                onClick={() => setSelectedTask(null)}
                className="w-8 h-8 rounded-full bg-stone-100 text-stone-500 hover:bg-stone-200 flex items-center justify-center font-bold text-xs cursor-pointer"
              >
                ✕
              </button>
            </div>

            <div className="space-y-3.5 text-xs">
              <div className="p-3.5 bg-stone-50 rounded-2xl border border-[#E0D0B4] space-y-1.5">
                <div className="font-extrabold text-stone-900 text-sm">{selectedTask.title}</div>
                <div className="flex flex-wrap items-center gap-3 text-[11px] text-stone-500">
                  <span>{t('opsModalSource')}: <strong>{selectedTask.source}</strong></span>
                  <span>•</span>
                  <span>{t('opsModalCreatedAt')}: <strong>{formatTaskTime(selectedTask)}</strong></span>
                </div>
              </div>

              {/* Status & Location Display */}
              <div className="grid grid-cols-2 gap-3">
                <div className="p-3 bg-stone-50 rounded-xl border border-[#E0D0B4]">
                  <span className="block text-[10px] font-bold text-stone-500 uppercase tracking-wider mb-1">
                    {t('opsModalCurrentStatus')}
                  </span>
                  <span className="px-2.5 py-0.5 rounded-full text-xs font-extrabold bg-stone-200 text-stone-800">
                    {selectedTask.status}
                  </span>
                </div>

                <div className="p-3 bg-stone-50 rounded-xl border border-[#E0D0B4]">
                  <span className="block text-[10px] font-bold text-stone-500 uppercase tracking-wider mb-1">
                    {t('opsModalRoomLocation')}
                  </span>
                  <span className="text-xs font-bold text-stone-900">
                    {selectedTask.location}
                  </span>
                </div>
              </div>

              {/* Assigned Staff Display */}
              <div className="p-3 bg-stone-50 rounded-xl border border-[#E0D0B4]">
                <span className="block text-[10px] font-bold text-stone-500 uppercase tracking-wider mb-1">
                  {t('opsModalAssignedStaff')}
                </span>
                <span className="text-xs font-bold text-stone-900 flex items-center gap-1.5">
                  <User className="w-3.5 h-3.5 text-indigo-600" />
                  <span>{selectedTask.assigned_to || t('opsModalUnassignedStaff')}</span>
                </span>
              </div>

              {/* Assigned Robot Display */}
              {selectedTask.assigned_robot && (
                <div className="p-3 bg-stone-50 rounded-xl border border-[#E0D0B4]">
                  <span className="block text-[10px] font-bold text-stone-500 uppercase tracking-wider mb-1">
                    {t('opsModalAssignedRobot')}
                  </span>
                  <span className="text-xs font-bold text-stone-900 flex items-center gap-1.5">
                    <Bot className="w-3.5 h-3.5 text-stone-600" />
                    <span>{selectedTask.assigned_robot}</span>
                  </span>
                </div>
              )}

              {/* Note Display */}
              {selectedTask.notes && (
                <div className="p-3 bg-stone-50 rounded-xl border border-[#E0D0B4]">
                  <span className="block text-[10px] font-bold text-stone-500 uppercase tracking-wider mb-1">
                    {t('opsModalGuestNotes')}
                  </span>
                  <p className="text-xs text-stone-700 leading-relaxed font-medium">
                    {selectedTask.notes}
                  </p>
                </div>
              )}

              <div className="flex items-center justify-end pt-3 border-t border-[#E8DCC6]">
                <button
                  type="button"
                  onClick={() => setSelectedTask(null)}
                  className="px-5 py-2 rounded-xl text-xs font-bold bg-[#9E8055] hover:bg-[#86693F] text-white transition-all cursor-pointer shadow-sm"
                >
                  {t('opsModalClose')}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: DISPATCH NEW TASK POPUP */}
      {isCreateModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="max-w-xl w-full bg-white p-6 rounded-3xl border border-[#E0D0B4] shadow-2xl space-y-5 animate-in fade-in zoom-in-95 duration-200">
            <div className="flex items-center justify-between border-b border-[#E8DCC6] pb-3">
              <h3 className="text-base font-black text-stone-900 tracking-tight flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-indigo-600" />
                <span>{t('opsCreateDispatchTitle')}</span>
              </h3>
              <button
                onClick={() => setIsCreateModalOpen(false)}
                className="w-8 h-8 rounded-full bg-stone-100 text-stone-500 hover:bg-stone-200 flex items-center justify-center font-bold text-xs cursor-pointer"
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleDispatchSubmit} className="space-y-4">
              {/* Department Selection */}
              <div>
                <label className="block text-[11px] font-bold text-stone-700 uppercase tracking-wider mb-1">
                  {t('opsDispatchDeptLabel')}
                </label>
                <div className="grid grid-cols-3 gap-1.5">
                  {['Reception', 'Room Service', 'Kitchen', 'Bell Services', 'Maintenance', 'Concierge', 'Taxi', 'Directive'].map(
                    (d) => (
                      <button
                        type="button"
                        key={d}
                        onClick={() => setDispatchForm({ ...dispatchForm, department: d })}
                        className={`px-2.5 py-1.5 rounded-lg text-xs font-bold transition-all border text-center cursor-pointer ${
                          dispatchForm.department === d
                            ? 'bg-indigo-600 text-white border-indigo-600 shadow-sm'
                            : 'bg-stone-50 text-stone-700 border-[#E0D0B4] hover:bg-stone-100'
                        }`}
                      >
                        {d}
                      </button>
                    )
                  )}
                </div>
              </div>

              {/* Task Title */}
              <div>
                <label className="block text-[11px] font-bold text-stone-700 uppercase tracking-wider mb-1">
                  {t('opsDispatchTitleLabel')}
                </label>
                <input
                  type="text"
                  required
                  value={dispatchForm.title}
                  onChange={(e) => setDispatchForm({ ...dispatchForm, title: e.target.value })}
                  placeholder={t('opsDispatchTitlePlaceholder')}
                  className="w-full px-3.5 py-2 bg-stone-50 border border-[#E0D0B4] rounded-xl text-xs text-stone-900 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
                />
              </div>

              {/* Location & Guest Name */}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-bold text-stone-700 uppercase tracking-wider mb-1">
                    {t('opsDispatchRoomLabel')}
                  </label>
                  <input
                    type="text"
                    required
                    value={dispatchForm.room_number}
                    onChange={(e) => setDispatchForm({ ...dispatchForm, room_number: e.target.value })}
                    placeholder={t('opsDispatchRoomPlaceholder')}
                    className="w-full px-3.5 py-2 bg-stone-50 border border-[#E0D0B4] rounded-xl text-xs text-stone-900 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-stone-700 uppercase tracking-wider mb-1">
                    {t('opsDispatchGuestLabel')}
                  </label>
                  <input
                    type="text"
                    value={dispatchForm.guest_name}
                    onChange={(e) => setDispatchForm({ ...dispatchForm, guest_name: e.target.value })}
                    placeholder={t('opsDispatchGuestPlaceholder')}
                    className="w-full px-3.5 py-2 bg-stone-50 border border-[#E0D0B4] rounded-xl text-xs text-stone-900 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
                  />
                </div>
              </div>

              {/* Assign to Robot */}
              <div>
                <label className="block text-[11px] font-bold text-stone-700 uppercase tracking-wider mb-1">
                  {t('opsDispatchRobotLabel')}
                </label>
                <select
                  value={dispatchForm.assigned_robot_code}
                  onChange={(e) =>
                    setDispatchForm({ ...dispatchForm, assigned_robot_code: e.target.value })
                  }
                  className="w-full px-3 py-2 bg-stone-50 border border-[#E0D0B4] rounded-xl text-xs text-stone-900 font-bold focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 cursor-pointer"
                >
                  {robotFleet.map((robot) => {
                    const code = robot.code || robot.unit_code || robot.id;
                    const displayName = robot.name || robot.display_name || robot.model || code;
                    return (
                      <option key={code} value={code}>
                        {displayName !== code ? `${displayName} (${code})` : code}
                      </option>
                    );
                  })}
                  <option value="">{t('opsDispatchRobotOptNone')}</option>
                </select>
              </div>

              {/* Notes */}
              <div>
                <label className="block text-[11px] font-bold text-stone-700 uppercase tracking-wider mb-1">
                  {t('opsDispatchNotesLabel')}
                </label>
                <textarea
                  rows={2}
                  value={dispatchForm.description}
                  onChange={(e) => setDispatchForm({ ...dispatchForm, description: e.target.value })}
                  placeholder={t('opsDispatchNotesPlaceholder')}
                  className="w-full px-3.5 py-2 bg-stone-50 border border-[#E0D0B4] rounded-xl text-xs text-stone-900 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
                />
              </div>

              {/* Action Buttons */}
              <div className="flex items-center justify-end gap-2 pt-3 border-t border-[#E8DCC6]">
                <button
                  type="button"
                  onClick={() => setIsCreateModalOpen(false)}
                  className="px-4 py-2 rounded-xl text-xs font-bold text-stone-600 hover:bg-stone-100 transition-all cursor-pointer"
                >
                  {t('opsModalClose')}
                </button>
                <button
                  type="submit"
                  disabled={isSubmitting}
                  className="px-5 py-2 rounded-xl text-xs font-bold bg-indigo-600 hover:bg-indigo-500 text-white transition-all shadow-md flex items-center gap-1.5 cursor-pointer"
                >
                  <Send className="w-3.5 h-3.5" />
                  <span>{isSubmitting ? t('opsDispatchSubmitting') : t('opsDispatchSubmit')}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
