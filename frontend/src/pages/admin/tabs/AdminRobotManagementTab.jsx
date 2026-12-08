import { RefreshButton } from '../../../components/common/RefreshButton';
import {
  FilterBar,
  FilterClearButton,
  FilterMultiChoices,
  FilterMultiSelect,
} from '../../../components/common/FilterBar';
import { ToastNotification } from '../../../components/dashboard/ToastNotification';
import { useTemporaryNotification } from '../../../hooks/useTemporaryNotification';
import { useSystemSettings } from '../../../context/SystemSettingsContext';
import { formatSystemDateTime } from '../../../utils/systemTimezone';
import React, { useState, useEffect, useCallback } from 'react';
import { useAppDialog } from '../../../context/AppDialogContext';
import {
  Bot,
  BatteryCharging,
  MapPin,
  Cpu,
  History,
  Wrench,
  Save,
  Plus,
  CheckCircle2,
  Play,
  Trash2,
  Edit3,
  Eye,
  X,
  AlertTriangle,
  Clock,
  Wifi,
  WifiOff,
} from 'lucide-react';
import {
  fetchRobotProfile,
  updateRobotProfile,
  fetchRobotJobs,
  fetchRobotJobDetail,
  fetchRobotMaintenance,
  createRobotMaintenance,
  updateRobotMaintenance,
  deleteRobotMaintenance,
  sendRobotControlCommand,
} from '../../../services/operationsApi';
import { fetchBatterySimulation } from '../../../services/workflowApi';
import { useLanguage } from '../../../context/LanguageContext';

const PI5_IP = import.meta.env.VITE_PI5_IP || '100.93.152.7';
const PI5_API = `http://${PI5_IP}:8000/api/v1`;

const ROBOT_STATUS_OPTIONS = ['IDLE', 'NAVIGATING', 'INTERACTING', 'CHARGING', 'MAINTENANCE', 'ERROR', 'OFFLINE'];

const COMPONENT_OPTIONS = [
  { value: 'lidar', vi: 'Cảm biến LiDAR', en: 'LiDAR Sensor' },
  { value: 'battery', vi: 'Pin & Nguồn Pi 5', en: 'Battery & Power' },
  { value: 'motors', vi: 'Động cơ & Bánh xe', en: 'Motors & Wheels' },
  { value: 'camera', vi: 'Camera & Màn hình', en: 'Camera & Display' },
  { value: 'chassis', vi: 'Khung vỏ & Cơ khí', en: 'Chassis & Frame' },
  { value: 'software', vi: 'Phần mềm ROS 2 / AI', en: 'ROS 2 / AI Software' },
  { value: 'general', vi: 'Tổng quát', en: 'General' },
];

const MAINTENANCE_TYPE_OPTIONS = [
  { value: 'preventive', vi: 'Bảo trì định kỳ', en: 'Preventive' },
  { value: 'inspection', vi: 'Kiểm tra kỹ thuật', en: 'Inspection' },
  { value: 'calibration', vi: 'Hiệu chỉnh (Calibration)', en: 'Calibration' },
  { value: 'repair', vi: 'Sửa chữa / Thay thế', en: 'Repair' },
];

const mapSubTabToView = (subTab) => {
  if (subTab === 'robot_jobs' || subTab === 'history') return 'history';
  if (subTab === 'robot_maintenance' || subTab === 'maintenance') return 'maintenance';
  return 'profile';
};

const mapViewToSubTab = (view) => {
  if (view === 'history') return 'robot_jobs';
  if (view === 'maintenance') return 'robot_maintenance';
  return 'robot_profile';
};

const formatDateTime = (iso, timeZone) => {
  if (!iso) return '---';
  return (
    formatSystemDateTime(
      iso,
      {
        ...(timeZone ? { timeZone } : {}),
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      },
      'vi-VN'
    ) || String(iso)
  );
};

const toDatetimeLocalInput = (iso) => {
  const dt = iso ? new Date(iso) : new Date(Date.now() + 86400000);
  if (Number.isNaN(dt.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())}T${pad(dt.getHours())}:${pad(dt.getMinutes())}`;
};

export const AdminRobotManagementTab = ({
  initialView = 'profile',
  onSwitchSubTab,
}) => {
  const askDialog = useAppDialog();
  const { language } = useLanguage();
  const { timezone: systemTimezone } = useSystemSettings();
  const isEN = language === 'EN';

  const [activeView, setActiveView] = useState(() => mapSubTabToView(initialView));
  const [toast, showTemporaryMessage, dismissToast] = useTemporaryNotification();
  const [isLoading, setIsLoading] = useState(false);

  // Profile & Live Pi5 Power
  const [profile, setProfile] = useState(null);
  const [profileForm, setProfileForm] = useState({
    name: '',
    model_type: '',
    serial_number: '',
    firmware_version: '',
    status: 'IDLE',
    battery_level: 100,
    current_location: 'Main Lobby',
    is_online: true,
    ip_address: PI5_IP,
    notes: '',
  });
  const [isSavingProfile, setIsSavingProfile] = useState(false);
  const [piBattery, setPiBattery] = useState(null);
  const [simulatedBattery, setSimulatedBattery] = useState(null);

  // Job History
  const [jobsData, setJobsData] = useState({ total: 0, completed: 0, running: 0, failed: 0, items: [] });
  const [jobStatusFilters, setJobStatusFilters] = useState([]);
  const [jobTriggerFilters, setJobTriggerFilters] = useState([]);
  const [selectedJob, setSelectedJob] = useState(null);
  const [isLoadingJobDetail, setIsLoadingJobDetail] = useState(false);

  // Maintenance Schedules
  const [maintData, setMaintData] = useState({ total: 0, scheduled: 0, in_progress: 0, completed: 0, overdue: 0, items: [] });
  const [maintStatusFilters, setMaintStatusFilters] = useState([]);
  const [maintComponentFilters, setMaintComponentFilters] = useState([]);
  const [isMaintModalOpen, setIsMaintModalOpen] = useState(false);
  const [editingMaint, setEditingMaint] = useState(null);
  const [maintForm, setMaintForm] = useState({
    title: '',
    maintenance_type: 'preventive',
    component: 'lidar',
    priority: 'Normal',
    status: 'Scheduled',
    scheduled_date: toDatetimeLocalInput(null),
    interval_days: 30,
    assigned_technician: '',
    notes: '',
  });
  const [isSavingMaint, setIsSavingMaint] = useState(false);

  useEffect(() => {
    setActiveView(mapSubTabToView(initialView));
  }, [initialView]);

  const showToast = (msg, isError = false) => showTemporaryMessage({ msg, isError });

  const handleSelectView = (view) => {
    setActiveView(view);
    if (onSwitchSubTab) {
      onSwitchSubTab(mapViewToSubTab(view));
    }
  };

  const loadProfile = useCallback(async () => {
    const data = await fetchRobotProfile('RC-001');
    setProfile(data);
    setProfileForm({
      name: data.name || 'Aurora Concierge Unit 01',
      model_type: data.model_type || 'Differential Drive Concierge',
      serial_number: data.serial_number || '',
      firmware_version: data.firmware_version || '',
      status: data.status || 'IDLE',
      battery_level: typeof data.battery_level === 'number' ? data.battery_level : 100,
      current_location: data.current_location || 'Main Lobby',
      is_online: Boolean(data.is_online),
      ip_address: data.ip_address || PI5_IP,
      notes: data.notes || '',
    });
  }, []);

  const loadJobs = useCallback(async () => {
    const res = await fetchRobotJobs({
      robotId: 'RC-001',
      status: jobStatusFilters.length > 0 ? jobStatusFilters : 'ALL',
      triggerType: jobTriggerFilters.length > 0 ? jobTriggerFilters : 'ALL',
      limit: 100,
    });
    setJobsData(res);
  }, [jobStatusFilters, jobTriggerFilters]);

  const loadMaintenance = useCallback(async () => {
    const res = await fetchRobotMaintenance({
      robotId: 'RC-001',
      status: maintStatusFilters.length > 0 ? maintStatusFilters : 'all',
      component: maintComponentFilters.length > 0 ? maintComponentFilters : 'all',
    });
    setMaintData(res);
  }, [maintStatusFilters, maintComponentFilters]);

  const loadAll = useCallback(async () => {
    setIsLoading(true);
    try {
      await Promise.all([loadProfile(), loadJobs(), loadMaintenance()]);
    } catch (err) {
      showToast(err.message || (isEN ? 'Failed to load RC-001 data.' : 'Không thể tải dữ liệu RC-001.'), true);
    } finally {
      setIsLoading(false);
    }
  }, [loadProfile, loadJobs, loadMaintenance, isEN]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  // Đọc thêm nguồn pin Pi 5 thực tế nếu Pi 5 đang online (không block nếu offline)
  useEffect(() => {
    let mounted = true;
    const pollPi = async () => {
      try {
        const res = await fetch(`${PI5_API}/system/power`);
        if (!res.ok) return;
        const data = await res.json();
        if (mounted && data?.battery) {
          setPiBattery(data.battery);
        }
      } catch {
        if (mounted) setPiBattery(null);
      }
    };
    // The Physical Map battery simulator overrides the shown level while it is on (15 min).
    const pollSimulation = async () => {
      try {
        const state = await fetchBatterySimulation();
        if (mounted) setSimulatedBattery(typeof state?.simulated_percent === 'number' ? state.simulated_percent : null);
      } catch {
        if (mounted) setSimulatedBattery(null);
      }
    };
    const poll = () => { pollPi(); pollSimulation(); };
    poll();
    const timer = setInterval(poll, 5000);
    return () => {
      mounted = false;
      clearInterval(timer);
    };
  }, []);

  const handleSaveProfile = async (e) => {
    e.preventDefault();
    setIsSavingProfile(true);
    try {
      const updated = await updateRobotProfile(
        {
          ...profileForm,
          battery_level: Math.max(0, Math.min(100, Number(profileForm.battery_level) || 0)),
        },
        'RC-001'
      );
      setProfile(updated);
      showToast(isEN ? 'RC-001 profile & status saved.' : 'Đã cập nhật hồ sơ & trạng thái RC-001.');
    } catch (err) {
      showToast(err.message || 'Lỗi lưu hồ sơ robot', true);
    } finally {
      setIsSavingProfile(false);
    }
  };

  const handleQuickAction = async (cmd, nextStatus, nextLocation) => {
    try {
      await sendRobotControlCommand(cmd);
    } catch {
      // UDP may be unreachable in dev; still update DB status cleanly
    }
    try {
      const updated = await updateRobotProfile(
        {
          status: nextStatus,
          ...(nextLocation ? { current_location: nextLocation } : {}),
        },
        'RC-001'
      );
      setProfile(updated);
      setProfileForm((prev) => ({
        ...prev,
        status: updated.status,
        current_location: updated.current_location,
      }));
      showToast(
        isEN
          ? `RC-001 status updated to ${nextStatus}.`
          : `Đã chuyển trạng thái RC-001 sang ${nextStatus}.`
      );
    } catch (err) {
      showToast(err.message || 'Lỗi gửi lệnh điều khiển', true);
    }
  };

  const handleViewJobDetail = async (jobId) => {
    setIsLoadingJobDetail(true);
    try {
      const detail = await fetchRobotJobDetail(jobId);
      setSelectedJob(detail);
    } catch (err) {
      showToast(err.message || 'Không thể tải chi tiết Job', true);
    } finally {
      setIsLoadingJobDetail(false);
    }
  };

  const openCreateMaintModal = () => {
    setEditingMaint(null);
    setMaintForm({
      title: '',
      maintenance_type: 'preventive',
      component: 'lidar',
      priority: 'Normal',
      status: 'Scheduled',
      scheduled_date: toDatetimeLocalInput(null),
      interval_days: 30,
      assigned_technician: '',
      notes: '',
    });
    setIsMaintModalOpen(true);
  };

  const openEditMaintModal = (item) => {
    setEditingMaint(item);
    setMaintForm({
      title: item.title || '',
      maintenance_type: item.maintenance_type || 'preventive',
      component: item.component || 'general',
      priority: item.priority || 'Normal',
      status: item.status || 'Scheduled',
      scheduled_date: toDatetimeLocalInput(item.scheduled_date),
      interval_days: item.interval_days || '',
      assigned_technician: item.assigned_technician || '',
      notes: item.notes || '',
    });
    setIsMaintModalOpen(true);
  };

  const handleSaveMaintenance = async (e) => {
    e.preventDefault();
    if (!maintForm.title.trim()) {
      showToast(isEN ? 'Please enter maintenance title.' : 'Vui lòng nhập tiêu đề lịch bảo trì.', true);
      return;
    }
    setIsSavingMaint(true);
    try {
      const payload = {
        robot_id: 'RC-001',
        title: maintForm.title.trim(),
        maintenance_type: maintForm.maintenance_type,
        component: maintForm.component,
        priority: maintForm.priority,
        status: maintForm.status,
        scheduled_date: new Date(maintForm.scheduled_date).toISOString(),
        interval_days: maintForm.interval_days ? Number(maintForm.interval_days) : null,
        assigned_technician: maintForm.assigned_technician.trim() || null,
        notes: maintForm.notes.trim() || null,
      };

      if (editingMaint) {
        await updateRobotMaintenance(editingMaint.id, payload);
        showToast(isEN ? 'Maintenance schedule updated.' : 'Đã cập nhật lịch bảo trì.');
      } else {
        await createRobotMaintenance(payload);
        showToast(isEN ? 'Maintenance schedule created.' : 'Đã tạo lịch bảo trì mới.');
      }
      setIsMaintModalOpen(false);
      await Promise.all([loadMaintenance(), loadProfile()]);
    } catch (err) {
      showToast(err.message || 'Lỗi lưu lịch bảo trì', true);
    } finally {
      setIsSavingMaint(false);
    }
  };

  const handleQuickMaintStatus = async (item, nextStatus) => {
    try {
      await updateRobotMaintenance(item.id, { status: nextStatus, auto_schedule_next: true });
      showToast(
        nextStatus === 'Completed'
          ? (isEN ? 'Marked completed (next cycle scheduled if recurring).' : 'Đã hoàn thành bảo trì (tự tạo kỳ tiếp theo nếu định kỳ).')
          : (isEN ? `Updated to ${nextStatus}.` : `Đã chuyển sang trạng thái ${nextStatus}.`)
      );
      await Promise.all([loadMaintenance(), loadProfile()]);
    } catch (err) {
      showToast(err.message || 'Lỗi cập nhật trạng thái bảo trì', true);
    }
  };

  const handleDeleteMaint = async (item) => {
    if (!(await askDialog(isEN ? `Delete maintenance "${item.title}"?` : `Xóa lịch bảo trì "${item.title}"?`, { tone: 'delete' }))) return;
    try {
      await deleteRobotMaintenance(item.id);
      showToast(isEN ? 'Maintenance schedule deleted.' : 'Đã xóa lịch bảo trì.');
      await Promise.all([loadMaintenance(), loadProfile()]);
    } catch (err) {
      showToast(err.message || 'Lỗi xóa lịch bảo trì', true);
    }
  };

  const getComponentLabel = (val) => {
    const found = COMPONENT_OPTIONS.find((c) => c.value === val);
    return found ? (isEN ? found.en : found.vi) : val;
  };

  const getMaintTypeLabel = (val) => {
    const found = MAINTENANCE_TYPE_OPTIONS.find((t) => t.value === val);
    return found ? (isEN ? found.en : found.vi) : val;
  };

  const liveBattery = simulatedBattery !== null ? Math.round(simulatedBattery)
    : typeof piBattery?.percent === 'number' ? Math.round(piBattery.percent) : (profile?.battery_level ?? 100);

  return (
    <div className="w-full h-full flex flex-col overflow-hidden" style={{ backgroundColor: '#FAF6EB', color: '#252823' }}>
      <ToastNotification message={toast?.msg} onClose={dismissToast} isError={toast?.isError} />

      {/* Header */}
      <div
        className="h-16 px-5 border-b flex items-center justify-between gap-3 shrink-0"
        style={{ borderColor: '#D3BF9C', backgroundColor: '#FAF6EB' }}
      >
        <div className="min-w-0">
          <h2 className="text-sm sm:text-base font-bold tracking-tight truncate">
            {profile?.id || 'RC-001'}
            {profile?.code && profile.code !== profile.id ? ` (${profile.code})` : ''} — {profile?.name || 'Aurora Concierge Unit 01'}
          </h2>
          <p className="text-[11px] truncate mt-0.5" style={{ color: '#4E4A42' }}>
            {isEN
              ? 'Single-robot profile, live operating status, real job history & maintenance schedule'
              : 'Quản lý hồ sơ RC-001, trạng thái vận hành, lịch sử Job thực tế và lịch bảo trì định kỳ'}
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <RefreshButton onClick={loadAll} loading={isLoading} />
        </div>
      </div>

      {/* Mobile Sub-view Switcher */}
      <div className="md:hidden px-4 py-2 border-b flex gap-1.5" style={{ borderColor: '#D3BF9C', backgroundColor: '#F2ECE1' }}>
        {[
          { id: 'profile', label: isEN ? 'Profile' : 'Hồ sơ' },
          { id: 'history', label: isEN ? 'Jobs' : 'Lịch sử Job' },
          { id: 'maintenance', label: isEN ? 'Maintenance' : 'Bảo trì' },
        ].map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => handleSelectView(tab.id)}
            className="flex-1 py-1.5 rounded-lg text-xs font-bold cursor-pointer"
            style={{
              backgroundColor: activeView === tab.id ? '#252823' : '#FFFFFF',
              color: activeView === tab.id ? '#FFFFFF' : '#252823',
            }}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Main Content */}
      <div className="flex-1 overflow-y-auto custom-scrollbar p-5 space-y-4">
        {/* KPI Strip */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
          <div
            className="p-3.5 rounded-xl border flex flex-col justify-between"
            style={{ backgroundColor: '#FFFFFF', borderColor: '#D3BF9C' }}
          >
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold uppercase" style={{ color: '#4E4A42' }}>
                {isEN ? 'Operating Status' : 'Trạng thái vận hành'}
              </span>
              <MapPin className="w-3.5 h-3.5" style={{ color: '#4E4A42' }} />
            </div>
            <div className="flex items-baseline gap-1.5 mt-1.5">
              <span className="text-2xl font-bold font-mono" style={{ color: '#252823' }}>
                {profile?.status || 'IDLE'}
              </span>
            </div>
          </div>

          <div
            className="p-3.5 rounded-xl border flex flex-col justify-between"
            style={{ backgroundColor: '#FFFFFF', borderColor: '#D3BF9C' }}
          >
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold uppercase" style={{ color: '#4E4A42' }}>
                {isEN ? 'Battery Level' : 'Mức Pin Hiện Tại'}
              </span>
              <BatteryCharging className="w-3.5 h-3.5" style={{ color: '#4E4A42' }} />
            </div>
            <div className="flex items-baseline gap-1.5 mt-1.5">
              <span className="text-2xl font-bold font-mono" style={{ color: '#252823' }}>
                {liveBattery}%
              </span>
              {simulatedBattery !== null && (
                <span className="text-[11px] font-semibold" style={{ color: '#B45309' }}>
                  {isEN ? 'Simulated' : 'Giả lập'}
                </span>
              )}
            </div>
          </div>

          <div
            className="p-3.5 rounded-xl border flex flex-col justify-between"
            style={{ backgroundColor: '#FFFFFF', borderColor: '#D3BF9C' }}
          >
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold uppercase" style={{ color: '#4E4A42' }}>
                {isEN ? 'Executed Jobs' : 'Tổng Job Đã Chạy'}
              </span>
              <History className="w-3.5 h-3.5" style={{ color: '#4E4A42' }} />
            </div>
            <div className="flex items-baseline gap-1.5 mt-1.5">
              <span className="text-2xl font-bold font-mono" style={{ color: '#252823' }}>
                {jobsData.total}
              </span>
            </div>
          </div>

          <div
            className="p-3.5 rounded-xl border flex flex-col justify-between"
            style={{ backgroundColor: '#FFFFFF', borderColor: '#D3BF9C' }}
          >
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold uppercase" style={{ color: '#4E4A42' }}>
                {isEN ? 'Maintenance Queue' : 'Lịch Bảo Trì'}
              </span>
              <Wrench className="w-3.5 h-3.5" style={{ color: '#4E4A42' }} />
            </div>
            <div className="flex items-baseline gap-1.5 mt-1.5">
              <span className="text-2xl font-bold font-mono" style={{ color: '#252823' }}>
                {maintData.scheduled + maintData.in_progress + maintData.overdue}
              </span>
            </div>
          </div>
        </div>

        {/* ============================================================
            VIEW 1: ROBOT PROFILE & OPERATING STATUS
           ============================================================ */}
        {activeView === 'profile' && (
          <form
            onSubmit={handleSaveProfile}
            className="rounded-xl border bg-white p-5 space-y-4"
            style={{ borderColor: '#D3BF9C' }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b" style={{ borderColor: '#E0D0B4' }}>
              <div>
                <h3 className="text-sm font-bold">
                  {isEN ? 'RC-001 Profile & Hardware Configuration' : 'Thông tin Hồ sơ & Trạng thái Robot RC-001'}
                </h3>
                <p className="text-[11px]" style={{ color: '#4E4A42' }}>
                  {isEN ? `Last heartbeat: ${formatDateTime(profile?.last_heartbeat)}` : `Cập nhật cuối: ${formatDateTime(profile?.last_heartbeat)}`}
                  {profile?.hardware_status ? ` · LiDAR: ${profile.hardware_status}` : ''}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => handleQuickAction('dock', 'CHARGING', 'Trạm Sạc Robot Sảnh')}
                  className="px-3 py-1.5 rounded-lg border text-xs font-semibold cursor-pointer hover:bg-[#F2ECE1]"
                  style={{ backgroundColor: '#FAF6EB', borderColor: '#D3BF9C' }}
                >
                  {isEN ? 'Send to Dock / Charging' : 'Về trạm sạc'}
                </button>
                <button
                  type="button"
                  onClick={() => handleQuickAction('stop', 'IDLE', null)}
                  className="px-3 py-1.5 rounded-lg border text-xs font-bold cursor-pointer bg-[#9E8055] text-white hover:bg-[#86693F]"
                  style={{ borderColor: '#252823' }}
                >
                  {isEN ? 'Emergency Stop -> IDLE' : 'Dừng & Đặt IDLE'}
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 text-xs">
              <div>
                <label className="block text-[10px] font-bold uppercase mb-1" style={{ color: '#4E4A42' }}>
                  {isEN ? 'Robot ID / Code' : 'Mã định danh Robot'}
                </label>
                <input
                  type="text"
                  value={profile?.code && profile.code !== profile.id ? `${profile.id} (${profile.code})` : (profile?.id || 'RC-001')}
                  disabled
                  className="w-full px-3 py-2 rounded-lg border font-mono font-bold bg-[#FAF6EB]"
                  style={{ borderColor: '#D3BF9C', color: '#5A544A' }}
                />
              </div>

              <div>
                <label className="block text-[10px] font-bold uppercase mb-1" style={{ color: '#4E4A42' }}>
                  {isEN ? 'Display Name' : 'Tên hiển thị'}
                </label>
                <input
                  type="text"
                  value={profileForm.name}
                  onChange={(e) => setProfileForm({ ...profileForm, name: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border font-semibold"
                  style={{ borderColor: '#D3BF9C' }}
                  required
                />
              </div>

              <div>
                <label className="block text-[10px] font-bold uppercase mb-1" style={{ color: '#4E4A42' }}>
                  {isEN ? 'Model Type' : 'Dòng thiết bị / Model'}
                </label>
                <input
                  type="text"
                  value={profileForm.model_type}
                  onChange={(e) => setProfileForm({ ...profileForm, model_type: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border"
                  style={{ borderColor: '#D3BF9C' }}
                />
              </div>

              <div>
                <label className="block text-[10px] font-bold uppercase mb-1" style={{ color: '#4E4A42' }}>
                  {isEN ? 'Serial Number' : 'Số Serial'}
                </label>
                <input
                  type="text"
                  value={profileForm.serial_number}
                  onChange={(e) => setProfileForm({ ...profileForm, serial_number: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border font-mono"
                  style={{ borderColor: '#D3BF9C' }}
                />
              </div>

              <div>
                <label className="block text-[10px] font-bold uppercase mb-1" style={{ color: '#4E4A42' }}>
                  {isEN ? 'Firmware Version' : 'Phiên bản Firmware'}
                </label>
                <input
                  type="text"
                  value={profileForm.firmware_version}
                  onChange={(e) => setProfileForm({ ...profileForm, firmware_version: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border font-mono"
                  style={{ borderColor: '#D3BF9C' }}
                />
              </div>

              <div>
                <label className="block text-[10px] font-bold uppercase mb-1" style={{ color: '#4E4A42' }}>
                  {isEN ? 'Raspberry Pi 5 IP' : 'Địa chỉ IP Pi 5'}
                </label>
                <input
                  type="text"
                  value={profileForm.ip_address}
                  onChange={(e) => setProfileForm({ ...profileForm, ip_address: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border font-mono"
                  style={{ borderColor: '#D3BF9C' }}
                />
              </div>

              <div>
                <label className="block text-[10px] font-bold uppercase mb-1" style={{ color: '#4E4A42' }}>
                  {isEN ? 'Operating Status' : 'Trạng thái vận hành'}
                </label>
                <select
                  value={profileForm.status}
                  onChange={(e) => setProfileForm({ ...profileForm, status: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border font-bold bg-white"
                  style={{ borderColor: '#D3BF9C' }}
                >
                  {ROBOT_STATUS_OPTIONS.map((st) => (
                    <option key={st} value={st}>{st}</option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-[10px] font-bold uppercase mb-1" style={{ color: '#4E4A42' }}>
                  {isEN ? 'Current Location' : 'Vị trí hiện tại'}
                </label>
                <input
                  type="text"
                  value={profileForm.current_location}
                  onChange={(e) => setProfileForm({ ...profileForm, current_location: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border"
                  style={{ borderColor: '#D3BF9C' }}
                />
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[10px] font-bold uppercase mb-1" style={{ color: '#4E4A42' }}>
                    {isEN ? 'Battery (%)' : 'Pin (%)'}
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={100}
                    value={profileForm.battery_level}
                    onChange={(e) => setProfileForm({ ...profileForm, battery_level: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border font-bold"
                    style={{ borderColor: '#D3BF9C' }}
                  />
                </div>
                <div>
                  <label className="block text-[10px] font-bold uppercase mb-1" style={{ color: '#4E4A42' }}>
                    {isEN ? 'Connection' : 'Kết nối'}
                  </label>
                  <button
                    type="button"
                    onClick={() => setProfileForm({ ...profileForm, is_online: !profileForm.is_online })}
                    className={`w-full px-3 py-2 rounded-lg border font-bold cursor-pointer ${
                      profileForm.is_online ? 'bg-emerald-50 text-emerald-700 border-emerald-300' : 'bg-stone-100 text-stone-600 border-[#D3BF9C]'
                    }`}
                  >
                    {profileForm.is_online ? 'Online' : 'Offline'}
                  </button>
                </div>
              </div>
            </div>

            <div className="text-xs">
              <label className="block text-[10px] font-bold uppercase mb-1" style={{ color: '#4E4A42' }}>
                {isEN ? 'Technical Notes' : 'Ghi chú kỹ thuật & Vận hành'}
              </label>
              <textarea
                rows={3}
                value={profileForm.notes}
                onChange={(e) => setProfileForm({ ...profileForm, notes: e.target.value })}
                className="w-full px-3 py-2 rounded-lg border"
                style={{ borderColor: '#D3BF9C' }}
                placeholder={isEN ? 'Hardware notes, calibration details...' : 'Thông số phần cứng, ghi chú vận hành...'}
              />
            </div>

            <div className="flex justify-end pt-2">
              <button
                type="submit"
                disabled={isSavingProfile}
                className="px-4 py-2 rounded-lg text-xs font-bold flex items-center gap-2 cursor-pointer text-white bg-[#9E8055] hover:bg-[#86693F] disabled:opacity-60"
              >
                <Save className="w-3.5 h-3.5" />
                <span>{isSavingProfile ? (isEN ? 'Saving...' : 'Đang lưu...') : (isEN ? 'Save Profile & Status' : 'Lưu Hồ sơ & Trạng thái')}</span>
              </button>
            </div>
          </form>
        )}

        {/* ============================================================
            VIEW 2: REAL ROBOT JOB EXECUTION HISTORY
           ============================================================ */}
        {activeView === 'history' && (
          <div className="rounded-xl border bg-white p-5 space-y-4" style={{ borderColor: '#D3BF9C' }}>
            <div>
              <h3 className="text-sm font-bold">
                {isEN ? 'Real Job Execution History (RC-001)' : 'Lịch sử Job Chạy Thực Tế của Robot RC-001'}
              </h3>
              <p className="text-[11px]" style={{ color: '#4E4A42' }}>
                {isEN
                  ? 'Automatically recorded whenever workflows or missions are dispatched to RC-001.'
                  : 'Tự động ghi nhận mỗi lần phát lệnh quy trình (Workflow) hoặc nhiệm vụ tới RC-001.'}
              </p>
            </div>
            <FilterBar>
              <FilterMultiChoices
                label={isEN ? 'Job status' : 'Trạng thái nhiệm vụ'}
                allLabel={isEN ? 'All Statuses' : 'Tất cả trạng thái'}
                values={jobStatusFilters}
                options={[
                  { value: 'PENDING', label: isEN ? 'Pending' : 'Đang chờ' },
                  { value: 'RUNNING', label: isEN ? 'Running' : 'Đang chạy' },
                  { value: 'COMPLETED', label: isEN ? 'Completed' : 'Hoàn tất' },
                  { value: 'FAILED', label: isEN ? 'Failed' : 'Thất bại' },
                  { value: 'CANCELLED', label: isEN ? 'Cancelled' : 'Đã hủy' },
                ]}
                onChange={setJobStatusFilters}
              />
              <FilterMultiSelect
                label={isEN ? 'Trigger' : 'Nguồn'}
                allLabel={isEN ? 'All Triggers' : 'Tất cả nguồn'}
                selectedLabel={(n) => (isEN ? `${n} Triggers` : `${n} nguồn`)}
                values={jobTriggerFilters}
                options={[
                  { value: 'MANUAL', label: 'MANUAL' },
                  { value: 'AUTO_DETECT', label: 'AUTO_DETECT' },
                  { value: 'SCHEDULE', label: 'SCHEDULE' },
                  { value: 'VOICE', label: 'VOICE' },
                  { value: 'GUEST_TAP', label: 'GUEST_TAP' },
                ]}
                onChange={setJobTriggerFilters}
              />
              {(jobStatusFilters.length > 0 || jobTriggerFilters.length > 0) && (
                <FilterClearButton
                  onClick={() => {
                    setJobStatusFilters([]);
                    setJobTriggerFilters([]);
                  }}
                >
                  {isEN ? 'Clear filters' : 'Xóa bộ lọc'}
                </FilterClearButton>
              )}
            </FilterBar>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs border-collapse">
                <thead>
                  <tr className="text-[10px] font-bold uppercase border-b" style={{ borderColor: '#E0D0B4', color: '#4E4A42' }}>
                    <th className="py-2.5 px-2">Job Code</th>
                    <th className="py-2.5 px-2">{isEN ? 'Workflow / Task' : 'Nhiệm vụ / Kịch bản'}</th>
                    <th className="py-2.5 px-2">{isEN ? 'Trigger' : 'Nguồn'}</th>
                    <th className="py-2.5 px-2">{isEN ? 'Steps' : 'Bước'}</th>
                    <th className="py-2.5 px-2">{isEN ? 'Status' : 'Trạng thái'}</th>
                    <th className="py-2.5 px-2">{isEN ? 'Started' : 'Thời gian'}</th>
                    <th className="py-2.5 px-2 text-right">{isEN ? 'Details' : 'Chi tiết'}</th>
                  </tr>
                </thead>
                <tbody className="divide-y" style={{ borderColor: '#E0D0B4' }}>
                  {jobsData.items.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-8 text-center text-xs" style={{ color: '#4E4A42' }}>
                        {isEN ? 'No job execution records yet. Dispatch a workflow to record one.' : 'Chưa có bản ghi Job nào. Hãy phát lệnh một kịch bản ở mục Quản lý Quy trình.'}
                      </td>
                    </tr>
                  ) : (
                    jobsData.items.map((job) => (
                      <tr key={job.id} className="hover:bg-[#FAF6EB]/60">
                        <td className="py-2.5 px-2 font-mono font-bold whitespace-nowrap">{job.job_code}</td>
                        <td className="py-2.5 px-2 font-medium max-w-[260px] truncate">{job.title}</td>
                        <td className="py-2.5 px-2">
                          <span className="px-2 py-0.5 rounded text-[10px] font-mono border bg-[#FAF6EB]" style={{ borderColor: '#D3BF9C' }}>
                            {job.trigger_type}
                          </span>
                        </td>
                        <td className="py-2.5 px-2 font-mono">
                          {job.current_step_index}/{job.total_steps}
                        </td>
                        <td className="py-2.5 px-2">
                          <span
                            className={`px-2 py-0.5 rounded text-[10px] font-bold border ${
                              job.status === 'COMPLETED'
                                ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                : job.status === 'FAILED'
                                ? 'bg-red-50 text-red-700 border-red-200'
                                : 'bg-amber-50 text-amber-700 border-amber-200'
                            }`}
                          >
                            {job.status}
                          </span>
                        </td>
                        <td className="py-2.5 px-2 text-[11px] whitespace-nowrap" style={{ color: '#4E4A42' }}>
                          {formatDateTime(job.started_at || job.created_at)}
                        </td>
                        <td className="py-2.5 px-2 text-right">
                          <button
                            type="button"
                            onClick={() => handleViewJobDetail(job.id)}
                            disabled={isLoadingJobDetail}
                            className="px-2.5 py-1 rounded-lg border text-[11px] font-semibold cursor-pointer hover:bg-[#F2ECE1] inline-flex items-center gap-1"
                            style={{ borderColor: '#D3BF9C' }}
                          >
                            <Eye className="w-3 h-3" />
                            <span>{isEN ? 'View' : 'Xem'}</span>
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* ============================================================
            VIEW 3: ROBOT MAINTENANCE SCHEDULES
           ============================================================ */}
        {activeView === 'maintenance' && (
          <div className="rounded-xl border bg-white p-5 space-y-4" style={{ borderColor: '#D3BF9C' }}>
            <div>
              <h3 className="text-sm font-bold">
                {isEN ? 'Robot Hardware & Software Maintenance Schedule' : 'Lịch Bảo Trì & Kiểm Tra Định Kỳ RC-001'}
              </h3>
              <p className="text-[11px]" style={{ color: '#4E4A42' }}>
                {isEN
                  ? 'Track preventive checks, calibration & repairs; recurring items auto-schedule upon completion.'
                  : 'Theo dõi lịch kiểm tra LiDAR, hiệu chỉnh pin, cơ khí; tự động lên lịch kỳ tiếp theo khi hoàn tất.'}
              </p>
            </div>
            <FilterBar>
              <FilterMultiChoices
                label={isEN ? 'Maintenance status' : 'Trạng thái bảo trì'}
                allLabel={isEN ? 'All Statuses' : 'Tất cả trạng thái'}
                values={maintStatusFilters}
                options={[
                  { value: 'Scheduled', label: isEN ? 'Scheduled' : 'Đã lên lịch' },
                  { value: 'In Progress', label: isEN ? 'In Progress' : 'Đang thực hiện' },
                  { value: 'Overdue', label: isEN ? 'Overdue' : 'Quá hạn' },
                  { value: 'Completed', label: isEN ? 'Completed' : 'Hoàn tất' },
                ]}
                onChange={setMaintStatusFilters}
              />
              <FilterMultiSelect
                label={isEN ? 'Component' : 'Bộ phận'}
                allLabel={isEN ? 'All Components' : 'Tất cả bộ phận'}
                selectedLabel={(n) => (isEN ? `${n} Components` : `${n} bộ phận`)}
                values={maintComponentFilters}
                options={COMPONENT_OPTIONS.map((c) => ({
                  value: c.value,
                  label: isEN ? c.en : c.vi,
                }))}
                onChange={setMaintComponentFilters}
              />
              {(maintStatusFilters.length > 0 || maintComponentFilters.length > 0) && (
                <FilterClearButton
                  onClick={() => {
                    setMaintStatusFilters([]);
                    setMaintComponentFilters([]);
                  }}
                >
                  {isEN ? 'Clear filters' : 'Xóa bộ lọc'}
                </FilterClearButton>
              )}
              <button
                type="button"
                onClick={openCreateMaintModal}
                className="px-3 py-1.5 rounded-lg text-xs font-bold bg-[#9E8055] text-white hover:bg-[#86693F] cursor-pointer inline-flex items-center gap-1.5"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>{isEN ? 'Schedule Maintenance' : 'Thêm lịch bảo trì'}</span>
              </button>
            </FilterBar>

            <div className="space-y-2.5">
              {maintData.items.length === 0 ? (
                <div className="py-10 text-center text-xs rounded-xl border border-dashed" style={{ borderColor: '#D3BF9C', color: '#4E4A42' }}>
                  {isEN ? 'No maintenance schedules found.' : 'Chưa có lịch bảo trì nào khớp bộ lọc.'}
                </div>
              ) : (
                maintData.items.map((item) => {
                  const isOverdue = item.status === 'Overdue';
                  const isCompleted = item.status === 'Completed';
                  return (
                    <div
                      key={item.id}
                      className="p-3.5 rounded-xl border flex flex-col lg:flex-row lg:items-center justify-between gap-3"
                      style={{
                        borderColor: isOverdue ? '#FCA5A5' : '#E2D8C8',
                        backgroundColor: isOverdue ? '#FEF2F2' : '#FFFFFF',
                      }}
                    >
                      <div className="space-y-1 min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span
                            className={`px-2 py-0.5 rounded text-[10px] font-bold border ${
                              isCompleted
                                ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                : isOverdue
                                ? 'bg-red-100 text-red-700 border-red-300'
                                : item.status === 'In Progress'
                                ? 'bg-amber-50 text-amber-700 border-amber-200'
                                : 'bg-[#FAF6EB] text-[#252823] border-[#D3BF9C]'
                            }`}
                          >
                            {isOverdue && <AlertTriangle className="w-3 h-3 inline mr-1" />}
                            {item.status}
                          </span>
                          <span className="px-2 py-0.5 rounded text-[10px] font-semibold border bg-[#F2ECE1]" style={{ borderColor: '#D3BF9C' }}>
                            {getComponentLabel(item.component)}
                          </span>
                          <span className="text-[10px] font-mono" style={{ color: '#4E4A42' }}>
                            {getMaintTypeLabel(item.maintenance_type)} · {item.priority}
                          </span>
                          {item.interval_days && (
                            <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-stone-100 border border-[#E0D0B4]">
                              {isEN ? `Every ${item.interval_days}d` : `Chu kỳ ${item.interval_days} ngày`}
                            </span>
                          )}
                        </div>
                        <div className="text-xs font-bold">{item.title}</div>
                        {item.notes && (
                          <div className="text-[11px]" style={{ color: '#5A544A' }}>{item.notes}</div>
                        )}
                        <div className="flex flex-wrap items-center gap-3 text-[11px]" style={{ color: '#4E4A42' }}>
                          <span className="inline-flex items-center gap-1">
                            <Clock className="w-3 h-3" />
                            {isEN ? 'Scheduled:' : 'Dự kiến:'} {formatDateTime(item.scheduled_date)}
                          </span>
                          {item.completed_date && (
                            <span>{isEN ? 'Completed:' : 'Hoàn thành:'} {formatDateTime(item.completed_date)}</span>
                          )}
                          {item.assigned_technician && (
                            <span>{isEN ? 'Tech:' : 'Phụ trách:'} {item.assigned_technician}</span>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        {!isCompleted && item.status !== 'In Progress' && (
                          <button
                            type="button"
                            onClick={() => handleQuickMaintStatus(item, 'In Progress')}
                            className="px-2.5 py-1.5 rounded-lg border text-[11px] font-semibold cursor-pointer hover:bg-[#F2ECE1] inline-flex items-center gap-1"
                            style={{ borderColor: '#D3BF9C', backgroundColor: '#FFFFFF' }}
                          >
                            <Play className="w-3 h-3" />
                            <span>{isEN ? 'Start' : 'Bắt đầu'}</span>
                          </button>
                        )}
                        {!isCompleted && (
                          <button
                            type="button"
                            onClick={() => handleQuickMaintStatus(item, 'Completed')}
                            className="px-2.5 py-1.5 rounded-lg text-[11px] font-bold cursor-pointer bg-[#9E8055] text-white hover:bg-[#86693F] inline-flex items-center gap-1"
                          >
                            <CheckCircle2 className="w-3 h-3" />
                            <span>{isEN ? 'Complete' : 'Hoàn thành'}</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => openEditMaintModal(item)}
                          className="p-1.5 rounded-lg border cursor-pointer hover:bg-[#F2ECE1]"
                          style={{ borderColor: '#D3BF9C', backgroundColor: '#FFFFFF' }}
                          title={isEN ? 'Edit' : 'Sửa'}
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteMaint(item)}
                          className="p-1.5 rounded-lg border cursor-pointer hover:bg-red-50 hover:text-red-700"
                          style={{ borderColor: '#D3BF9C', backgroundColor: '#FFFFFF', color: '#4E4A42' }}
                          title={isEN ? 'Delete' : 'Xóa'}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        )}
      </div>

      {/* Job Detail Modal */}
      {selectedJob && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border w-full max-w-2xl max-h-[85vh] flex flex-col overflow-hidden" style={{ borderColor: '#D3BF9C' }}>
            <div className="px-5 py-3.5 border-b flex items-center justify-between" style={{ backgroundColor: '#FAF6EB', borderColor: '#D3BF9C' }}>
              <div>
                <div className="text-xs font-mono font-bold" style={{ color: '#4E4A42' }}>{selectedJob.job_code}</div>
                <h4 className="text-sm font-bold">{selectedJob.title}</h4>
              </div>
              <button type="button" onClick={() => setSelectedJob(null)} className="p-1.5 rounded-lg hover:bg-black/5 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 overflow-y-auto space-y-4 text-xs">
              <div>
                <h5 className="text-[11px] font-bold uppercase mb-2" style={{ color: '#4E4A42' }}>
                  {isEN ? 'Executed Steps' : 'Các bước đã thực thi'} ({selectedJob.job_steps?.length || 0})
                </h5>
                <div className="space-y-1.5">
                  {(selectedJob.job_steps || []).map((st) => (
                    <div key={st.id} className="px-3 py-2 rounded-lg border flex items-center justify-between" style={{ borderColor: '#E0D0B4' }}>
                      <span className="font-mono font-bold">#{st.step_index + 1} · {st.step_type}</span>
                      <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">{st.status}</span>
                    </div>
                  ))}
                </div>
              </div>
              <div>
                <h5 className="text-[11px] font-bold uppercase mb-2" style={{ color: '#4E4A42' }}>
                  {isEN ? 'Execution Events' : 'Nhật ký sự kiện Job'} ({selectedJob.job_events?.length || 0})
                </h5>
                <div className="space-y-1.5">
                  {(selectedJob.job_events || []).map((ev) => (
                    <div key={ev.id} className="px-3 py-2 rounded-lg border bg-[#FAF6EB]/50" style={{ borderColor: '#E0D0B4' }}>
                      <div className="flex items-center justify-between text-[10px] font-mono" style={{ color: '#4E4A42' }}>
                        <span>{ev.event_type} ({ev.severity})</span>
                        <span>{formatDateTime(ev.created_at)}</span>
                      </div>
                      <div className="mt-0.5 font-medium">{ev.message}</div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Maintenance Create/Edit Modal */}
      {isMaintModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <form
            onSubmit={handleSaveMaintenance}
            className="bg-white rounded-2xl border w-full max-w-lg overflow-hidden"
            style={{ borderColor: '#D3BF9C' }}
          >
            <div className="px-5 py-3.5 border-b flex items-center justify-between" style={{ backgroundColor: '#FAF6EB', borderColor: '#D3BF9C' }}>
              <h4 className="text-sm font-bold">
                {editingMaint
                  ? (isEN ? 'Edit Robot Maintenance Schedule' : 'Cập nhật Lịch Bảo Trì RC-001')
                  : (isEN ? 'New Robot Maintenance Schedule' : 'Tạo Lịch Bảo Trì RC-001')}
              </h4>
              <button type="button" onClick={() => setIsMaintModalOpen(false)} className="p-1.5 rounded-lg hover:bg-black/5 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-3 text-xs">
              <div>
                <label className="block text-[10px] font-bold uppercase mb-1" style={{ color: '#4E4A42' }}>
                  {isEN ? 'Title' : 'Nội dung / Tiêu đề'} *
                </label>
                <input
                  type="text"
                  value={maintForm.title}
                  onChange={(e) => setMaintForm({ ...maintForm, title: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border font-semibold"
                  style={{ borderColor: '#D3BF9C' }}
                  placeholder={isEN ? 'e.g. Clean RPLIDAR optical window' : 'VD: Vệ sinh cảm biến RPLIDAR A1'}
                  required
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[10px] font-bold uppercase mb-1" style={{ color: '#4E4A42' }}>
                    {isEN ? 'Component' : 'Bộ phận'}
                  </label>
                  <select
                    value={maintForm.component}
                    onChange={(e) => setMaintForm({ ...maintForm, component: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border bg-white"
                    style={{ borderColor: '#D3BF9C' }}
                  >
                    {COMPONENT_OPTIONS.map((c) => (
                      <option key={c.value} value={c.value}>{isEN ? c.en : c.vi}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[10px] font-bold uppercase mb-1" style={{ color: '#4E4A42' }}>
                    {isEN ? 'Maintenance Type' : 'Loại bảo trì'}
                  </label>
                  <select
                    value={maintForm.maintenance_type}
                    onChange={(e) => setMaintForm({ ...maintForm, maintenance_type: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border bg-white"
                    style={{ borderColor: '#D3BF9C' }}
                  >
                    {MAINTENANCE_TYPE_OPTIONS.map((m) => (
                      <option key={m.value} value={m.value}>{isEN ? m.en : m.vi}</option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[10px] font-bold uppercase mb-1" style={{ color: '#4E4A42' }}>
                    {isEN ? 'Scheduled Date' : 'Ngày giờ dự kiến'} *
                  </label>
                  <input
                    type="datetime-local"
                    value={maintForm.scheduled_date}
                    onChange={(e) => setMaintForm({ ...maintForm, scheduled_date: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border"
                    style={{ borderColor: '#D3BF9C' }}
                    required
                  />
                </div>
                <div>
                  <label className="block text-[10px] font-bold uppercase mb-1" style={{ color: '#4E4A42' }}>
                    {isEN ? 'Repeat Interval (days)' : 'Chu kỳ lặp (ngày)'}
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={3650}
                    value={maintForm.interval_days}
                    onChange={(e) => setMaintForm({ ...maintForm, interval_days: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border"
                    style={{ borderColor: '#D3BF9C' }}
                    placeholder="30"
                  />
                </div>
              </div>

              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="block text-[10px] font-bold uppercase mb-1" style={{ color: '#4E4A42' }}>
                    {isEN ? 'Priority' : 'Độ ưu tiên'}
                  </label>
                  <select
                    value={maintForm.priority}
                    onChange={(e) => setMaintForm({ ...maintForm, priority: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border bg-white"
                    style={{ borderColor: '#D3BF9C' }}
                  >
                    <option value="Low">Low</option>
                    <option value="Normal">Normal</option>
                    <option value="High">High</option>
                    <option value="Urgent">Urgent</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[10px] font-bold uppercase mb-1" style={{ color: '#4E4A42' }}>
                    {isEN ? 'Status' : 'Trạng thái'}
                  </label>
                  <select
                    value={maintForm.status}
                    onChange={(e) => setMaintForm({ ...maintForm, status: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border bg-white"
                    style={{ borderColor: '#D3BF9C' }}
                  >
                    <option value="Scheduled">Scheduled</option>
                    <option value="In Progress">In Progress</option>
                    <option value="Completed">Completed</option>
                    <option value="Cancelled">Cancelled</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[10px] font-bold uppercase mb-1" style={{ color: '#4E4A42' }}>
                    {isEN ? 'Technician' : 'Kỹ thuật viên'}
                  </label>
                  <input
                    type="text"
                    value={maintForm.assigned_technician}
                    onChange={(e) => setMaintForm({ ...maintForm, assigned_technician: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border"
                    style={{ borderColor: '#D3BF9C' }}
                    placeholder={isEN ? 'Optional' : 'Tùy chọn'}
                  />
                </div>
              </div>

              <div>
                <label className="block text-[10px] font-bold uppercase mb-1" style={{ color: '#4E4A42' }}>
                  {isEN ? 'Notes' : 'Ghi chú kiểm tra'}
                </label>
                <textarea
                  rows={2}
                  value={maintForm.notes}
                  onChange={(e) => setMaintForm({ ...maintForm, notes: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border"
                  style={{ borderColor: '#D3BF9C' }}
                />
              </div>
            </div>
            <div className="px-5 py-3 border-t flex justify-end gap-2" style={{ backgroundColor: '#FAF6EB', borderColor: '#D3BF9C' }}>
              <button
                type="button"
                onClick={() => setIsMaintModalOpen(false)}
                className="px-3.5 py-1.5 rounded-lg border text-xs font-semibold cursor-pointer bg-white"
                style={{ borderColor: '#D3BF9C' }}
              >
                {isEN ? 'Cancel' : 'Hủy'}
              </button>
              <button
                type="submit"
                disabled={isSavingMaint}
                className="px-4 py-1.5 rounded-lg text-xs font-bold cursor-pointer text-white bg-[#9E8055] hover:bg-[#86693F] disabled:opacity-60"
              >
                {isSavingMaint ? (isEN ? 'Saving...' : 'Đang lưu...') : (isEN ? 'Save' : 'Lưu')}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};

