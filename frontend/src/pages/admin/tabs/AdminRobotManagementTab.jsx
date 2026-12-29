import { RefreshButton } from '../../../components/common/RefreshButton';
import {
  FilterBar,
  FilterClearButton,
  FilterMultiChoices,
  FilterMultiSelect,
} from '../../../components/common/FilterBar';
import { ToastNotification } from '../../../components/dashboard/ToastNotification';
import { useTemporaryNotification } from '../../../hooks/useTemporaryNotification';
import { resolveRobotPowerUrl } from '../../../hooks/useRobotBattery';
import { useSystemSettings } from '../../../context/SystemSettingsContext';
import { formatSystemDateTime, parseUtcDate } from '../../../utils/systemTimezone';
import React, { useState, useEffect, useCallback, useRef } from 'react';
import { useAppDialog } from '../../../context/AppDialogContext';
import { Trash2, Edit3, Wifi, WifiOff, X } from 'lucide-react';
import {
  createRobotProfile,
  fetchRobotProfile,
  listRobotProfiles,
  updateRobotProfile,
  verifyRobotConnection,
  fetchRobotSshStatus,
  fetchRobotMaintenance,
  createRobotMaintenance,
  updateRobotMaintenance,
  deleteRobotMaintenance,
} from '../../../services/operationsApi';
import { Pi5SshTerminalModal } from '../../../components/admin/Pi5SshTerminalModal';
import { Pi5WifiManagerModal } from '../../../components/admin/Pi5WifiManagerModal';
import { Pi5ConfigAndLogPanel } from '../../../components/admin/Pi5ConfigAndLogPanel';
import AdminPiSyncTab, { usePiSyncControl } from './AdminPiSyncTab';
import { SELECTED_ROBOT_STORAGE_KEY } from '../../../hooks/useFleetRobotSelector';
import { getAuthHeaders } from '../../../services/authApi';
import { fetchBatterySimulation } from '../../../services/workflowApi';
import { useLanguage } from '../../../context/LanguageContext';

const PI5_IP = import.meta.env.VITE_PI5_IP || '100.93.152.7';
const DEFAULT_ROBOT_ID = 'RC-001';
const WIFI_REFRESH_INTERVAL_MS = 15000;

const MAC_REGEX = /^([0-9A-Fa-f]{2}[:-]){5}[0-9A-Fa-f]{2}$/;
const isValidIpv4 = (raw) => {
  const value = String(raw || '').trim();
  const parts = value.split('.');
  if (parts.length !== 4) return false;
  return parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) >= 0 && Number(part) <= 255 && String(Number(part)) === part);
};
const isValidMac = (raw) => MAC_REGEX.test(String(raw || '').trim());

const makeProfileFields = (profile, fallbackIp = '') => ({
  name: profile?.name ?? '',
  model_type: profile?.model_type ?? 'Differential Drive Concierge',
  serial_number: profile?.serial_number ?? '',
  firmware_version: profile?.firmware_version ?? '',
  status: profile?.status ?? 'IDLE',
  battery_level: profile?.battery_level ?? 0,
  current_location: profile?.current_location ?? '',
  ip_address: profile?.ip_address || fallbackIp,
  mac_address: profile?.mac_address ?? '',
  notes: profile?.notes ?? '',
});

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
  if (subTab === 'robot_maintenance' || subTab === 'maintenance') return 'maintenance';
  return 'profile';
};

const mapViewToSubTab = (view) => {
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
  const dt = iso ? parseUtcDate(iso) : new Date(Date.now() + 86400000);
  if (!dt) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())}T${pad(dt.getHours())}:${pad(dt.getMinutes())}`;
};

export const AdminRobotManagementTab = (props) => {
  const { language } = useLanguage();
  const isEN = language === 'EN';
  const [robots, setRobots] = useState([]);
  const [robotId, setRobotId] = useState(() => {
    try {
      return sessionStorage.getItem(SELECTED_ROBOT_STORAGE_KEY) || DEFAULT_ROBOT_ID;
    } catch {
      return DEFAULT_ROBOT_ID;
    }
  });
  const [fleetError, setFleetError] = useState(false);

  useEffect(() => {
    try {
      if (robotId) sessionStorage.setItem(SELECTED_ROBOT_STORAGE_KEY, robotId);
    } catch {
      // ignore storage errors
    }
  }, [robotId]);
  const [draft, setDraft] = useState(null);
  const [createError, setCreateError] = useState('');
  const [isCreating, setIsCreating] = useState(false);

  const loadRobots = useCallback(async (signal) => {
    try {
      const list = await listRobotProfiles({ signal });
      if (signal?.aborted) return;
      setRobots(list);
      setFleetError(false);
    } catch {
      if (!signal?.aborted) setFleetError(true);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    loadRobots(controller.signal);
    return () => controller.abort();
  }, [loadRobots]);

  const updateFleetEntry = (robot) => setRobots((previous) => (
    previous.some((item) => item.id === robot.id)
      ? previous.map((item) => item.id === robot.id ? { ...item, ...robot } : item)
      : [...previous, robot]
  ));

  const handleCreate = async (event) => {
    event.preventDefault();
    const { code, name, model_type, ip_address, mac_address } = draft;
    const cleanCode = code.trim().toUpperCase();
    const cleanName = name.trim();
    const cleanIp = ip_address.trim();
    const cleanMac = mac_address.trim().replace(/-/g, ':').toUpperCase();

    if (!cleanCode || !cleanName) {
      setCreateError(isEN ? 'Enter a robot code and display name.' : 'Nhập mã robot và tên hiển thị.');
      return;
    }

    const dupCode = robots.find((r) => (r.code || r.id || '').trim().toUpperCase() === cleanCode);
    if (dupCode) {
      setCreateError(
        isEN
          ? `Robot code "${cleanCode}" already exists.`
          : `Mã robot "${cleanCode}" đã tồn tại.`
      );
      return;
    }

    const dupName = robots.find((r) => (r.name || '').trim().toLowerCase() === cleanName.toLowerCase());
    if (dupName) {
      setCreateError(
        isEN
          ? `Display name "${cleanName}" is already used by robot "${dupName.code || dupName.id}".`
          : `Tên robot "${cleanName}" đã được sử dụng cho robot "${dupName.code || dupName.id}".`
      );
      return;
    }

    if (cleanIp) {
      if (!isValidIpv4(cleanIp)) {
        setCreateError(
          isEN
            ? `Invalid Pi 5 IPv4 address "${cleanIp}" (expected format like 100.93.152.7).`
            : `Địa chỉ IP Pi 5 "${cleanIp}" không hợp lệ (định dạng IPv4 chuẩn, VD: 100.93.152.7).`
        );
        return;
      }
      const dupIp = robots.find((r) => (r.ip_address || '').trim().toLowerCase() === cleanIp.toLowerCase());
      if (dupIp) {
        setCreateError(
          isEN
            ? `Pi 5 IP "${cleanIp}" is already assigned to robot "${dupIp.code || dupIp.id}".`
            : `Địa chỉ IP Pi 5 "${cleanIp}" đã được khai báo cho robot "${dupIp.code || dupIp.id}".`
        );
        return;
      }
    }

    if (cleanMac) {
      if (!isValidMac(cleanMac)) {
        setCreateError(
          isEN
            ? `Invalid MAC address "${cleanMac}" (expected format AA:BB:CC:DD:EE:FF).`
            : `Địa chỉ MAC "${cleanMac}" không hợp lệ (định dạng chuẩn: AA:BB:CC:DD:EE:FF).`
        );
        return;
      }
      const dupMac = robots.find(
        (r) => (r.mac_address || '').trim().replace(/-/g, ':').toUpperCase() === cleanMac
      );
      if (dupMac) {
        setCreateError(
          isEN
            ? `MAC address "${cleanMac}" is already assigned to robot "${dupMac.code || dupMac.id}".`
            : `Địa chỉ MAC "${cleanMac}" đã được khai báo cho robot "${dupMac.code || dupMac.id}".`
        );
        return;
      }
    }

    setIsCreating(true);
    setCreateError('');
    try {
      const robot = await createRobotProfile({
        code: cleanCode,
        name: cleanName,
        ip_address: cleanIp || null,
        mac_address: cleanMac || null,
        ...(model_type.trim() ? { model_type: model_type.trim() } : {}),
      });
      updateFleetEntry(robot);
      setRobotId(robot.id);
      setDraft(null);
      loadRobots();
    } catch (error) {
      setCreateError(error.message || (isEN ? 'Could not create the profile.' : 'Không thể tạo hồ sơ robot.'));
    } finally {
      setIsCreating(false);
    }
  };

  const fleetActions = (
    <div className="flex flex-wrap items-center gap-2">
      <select
        aria-label={isEN ? 'Select robot' : 'Chọn robot'}
        value={robotId}
        onChange={(event) => setRobotId(event.target.value)}
        className="min-w-0 max-w-full rounded-lg border border-[#D3BF9C] bg-white px-3 py-1.5 text-xs font-semibold sm:max-w-72"
      >
        {!robots.some((robot) => robot.id === robotId) && <option value={robotId}>{robotId}</option>}
        {robots.map((robot) => (
          <option key={robot.id} value={robot.id}>
            {robot.is_online ? '● Online' : '○ Offline'} · {robot.id} — {robot.name}
          </option>
        ))}
      </select>
      <button
        type="button"
        onClick={() => {
          setDraft({ code: '', name: '', model_type: '', ip_address: '', mac_address: '' });
          setCreateError('');
        }}
        className="rounded-lg bg-[#9E8055] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#86693F]"
      >
        {isEN ? 'Add robot' : 'Thêm robot'}
      </button>
    </div>
  );

  return (
    <>
      <RobotProfileWorkspace
        key={robotId}
        {...props}
        robotId={robotId}
        fleetActions={fleetActions}
        fleetError={fleetError}
        onRefreshFleet={loadRobots}
        onProfileSaved={updateFleetEntry}
      />
      {draft && (
        <dialog
          ref={(dialog) => { if (dialog && !dialog.open) dialog.showModal(); }}
          aria-labelledby="create-robot-heading"
          onCancel={(event) => {
            event.preventDefault();
            if (!isCreating) setDraft(null);
          }}
          className="m-auto w-11/12 max-w-md rounded-2xl border border-[#D3BF9C] bg-white p-0 text-[#252823] backdrop:bg-black/50"
        >
          <form onSubmit={handleCreate} className="space-y-4 p-5">
            <h3 id="create-robot-heading" className="text-sm font-bold">{isEN ? 'Add robot profile' : 'Thêm hồ sơ robot'}</h3>
            {[
              ['code', isEN ? 'Robot code' : 'Mã robot', 30, true, 'RC-002'],
              ['name', isEN ? 'Display name' : 'Tên hiển thị', 100, true, ''],
              ['model_type', isEN ? 'Model' : 'Dòng thiết bị / Model', 50, false, 'Differential Drive Concierge'],
              ['ip_address', isEN ? 'Pi 5 address (IP)' : 'Địa chỉ IP Pi 5', 50, false, '100.x.x.x'],
              ['mac_address', isEN ? 'Hardware MAC address' : 'Địa chỉ MAC phần cứng', 32, false, 'AA:BB:CC:DD:EE:FF'],
            ].map(([field, label, maxLength, required, placeholder]) => (
              <label key={field} className="block space-y-1 text-xs font-semibold">
                <span>{label}</span>
                <input
                  autoFocus={field === 'code'}
                  value={draft[field]}
                  onChange={(event) => setDraft((previous) => ({
                    ...previous,
                    [field]: field === 'mac_address' ? event.target.value.toUpperCase() : event.target.value,
                  }))}
                  maxLength={maxLength}
                  required={required}
                  pattern={field === 'code' ? String.raw`[A-Za-z0-9][A-Za-z0-9_\-]{0,29}` : undefined}
                  placeholder={placeholder}
                  disabled={isCreating}
                  className={`w-full rounded-lg border border-[#D3BF9C] px-3 py-2 font-normal ${field === 'mac_address' || field === 'ip_address' ? 'font-mono' : ''}`}
                />
              </label>
            ))}
            {createError && <p role="alert" className="text-xs text-rose-700">{createError}</p>}
            <div className="flex justify-end gap-2">
              <button type="button" disabled={isCreating} onClick={() => setDraft(null)} className="rounded-lg border border-[#D3BF9C] px-4 py-2 text-xs font-semibold">
                {isEN ? 'Cancel' : 'Hủy'}
              </button>
              <button type="submit" disabled={isCreating} className="rounded-lg bg-[#9E8055] px-4 py-2 text-xs font-bold text-white disabled:opacity-60">
                {isCreating ? (isEN ? 'Saving...' : 'Đang lưu...') : (isEN ? 'Create profile' : 'Tạo hồ sơ')}
              </button>
            </div>
          </form>
        </dialog>
      )}
    </>
  );
};

const RobotProfileWorkspace = ({
  initialView = 'profile',
  onSwitchSubTab,
  robotId,
  fleetActions,
  fleetError,
  onRefreshFleet,
  onProfileSaved,
}) => {
  const askDialog = useAppDialog();
  const { language } = useLanguage();
  const { timezone: systemTimezone } = useSystemSettings();
  const isEN = language === 'EN';
  const isDefaultRobot = robotId === DEFAULT_ROBOT_ID;

  const [activeView, setActiveView] = useState(() => mapSubTabToView(initialView));
  const [toast, showTemporaryMessage, dismissToast] = useTemporaryNotification();
  const [isLoading, setIsLoading] = useState(false);

  // Profile & Live Pi5 Power
  const [profile, setProfile] = useState(null);
  const draftKey = `hcrobot:profile-draft:${robotId}`;
  const [profileDraft, setProfileDraft] = useState(() => {
    try {
      const draft = JSON.parse(sessionStorage.getItem(draftKey));
      return Object.fromEntries(Object.keys(makeProfileFields()).filter((key) => (
        typeof draft?.[key] === 'string' || (key === 'battery_level' && typeof draft?.[key] === 'number')
      )).map((key) => [key, draft[key]]));
    } catch {
      return {};
    }
  });
  const savedFields = makeProfileFields(profile, isDefaultRobot ? PI5_IP : '');
  const profileForm = { ...savedFields, ...profileDraft };
  const profileChanges = Object.fromEntries(Object.entries(profileDraft).filter(([key, value]) => String(savedFields[key]) !== String(value)));
  const hasProfileChanges = Object.keys(profileChanges).length > 0;
  const [isSavingProfile, setIsSavingProfile] = useState(false);
  const [connProbe, setConnProbe] = useState(null);
  const [isVerifyingConn, setIsVerifyingConn] = useState(false);
  const [isSshModalOpen, setIsSshModalOpen] = useState(false);
  const [isWifiModalOpen, setIsWifiModalOpen] = useState(false);
  const [hasActiveSsh, setHasActiveSsh] = useState(false);
  const [sshSyncTick, setSshSyncTick] = useState(0);
  const piSync = usePiSyncControl({ enabled: activeView === 'profile', language, robotId });
  const lastSyncNoticeAt = useRef(0);
  const [piBattery, setPiBattery] = useState(null);
  const [simulatedBattery, setSimulatedBattery] = useState(null);
  const [wifiNetwork, setWifiNetwork] = useState(null);
  const [wifiRefreshVersion, setWifiRefreshVersion] = useState(0);
  const [liveActivityLogs, setLiveActivityLogs] = useState([]);
  const wifiTarget = savedFields.ip_address.trim();
  const hasPiTarget = Boolean(wifiTarget);

  const pushActivityLog = useCallback((entry) => {
    setLiveActivityLogs((prev) => [
      {
        id: `fe-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        timestamp: new Date().toISOString(),
        robot_id: robotId,
        actor_id: 'admin',
        ...entry,
      },
      ...prev,
    ].slice(0, 30));
  }, [robotId]);

  useEffect(() => {
    try {
      if (Object.keys(profileDraft).length) sessionStorage.setItem(draftKey, JSON.stringify(profileDraft));
      else sessionStorage.removeItem(draftKey);
    } catch {
      // Drafts remain editable if browser storage is blocked.
    }
  }, [draftKey, profileDraft]);

  const editProfile = (field, value) => {
    setProfileDraft((previous) => {
      const next = { ...previous };
      if (String(savedFields[field]) === String(value)) delete next[field];
      else next[field] = value;
      return next;
    });
  };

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
  const [isEditingProfile, setIsEditingProfile] = useState(false);

  useEffect(() => {
    setIsEditingProfile(false);
  }, [robotId]);

  const handleCancelEditProfile = () => {
    setProfileDraft({});
    setIsEditingProfile(false);
  };

  useEffect(() => {
    setActiveView(mapSubTabToView(initialView));
  }, [initialView]);

  useEffect(() => {
    const note = piSync.notice;
    if (!note || note.at === lastSyncNoticeAt.current) return;
    lastSyncNoticeAt.current = note.at;
    showTemporaryMessage({ msg: note.message, isError: Boolean(note.error) });
  }, [piSync.notice, showTemporaryMessage]);

  const showToast = (msg, isError = false) => showTemporaryMessage({ msg, isError });

  const handleSelectView = (view) => {
    setActiveView(view);
    if (onSwitchSubTab) {
      onSwitchSubTab(mapViewToSubTab(view));
    }
  };

  const loadProfile = useCallback(async () => {
    const data = await fetchRobotProfile(robotId);
    setProfile(data);
  }, [robotId]);

  const handleVerifyConnection = useCallback(async () => {
    if (!wifiTarget) return;
    setIsVerifyingConn(true);
    setWifiRefreshVersion((version) => version + 1);
    try {
      const res = await verifyRobotConnection({
        robotId,
        syncToProfile: true,
      });
      setConnProbe({ ...res, target: wifiTarget });
      setProfile((prev) => {
        if (!prev) return prev;
        const next = {
          ...prev,
          is_online: Boolean(res.online),
          status: res.status || prev.status,
          mac_address: res.saved_mac_address ?? prev.mac_address,
          serial_number: res.saved_serial_number ?? prev.serial_number,
        };
        onProfileSaved(next);
        return next;
      });
      pushActivityLog({
        level: res.online && res.mac_matched !== false ? 'INFO' : 'WARNING',
        event_type: 'PI5_VERIFY_CONNECTION',
        message: res.message || `[${robotId}] Pi 5 ${res.online ? 'ONLINE' : 'OFFLINE'}`,
        metadata: {
          latency_ms: res.latency_ms,
          detected_mac: res.detected_mac,
          pi_hostname: res.hostname,
        },
      });
      if (res.mac_matched === false) showToast(res.message, true);
      else showToast(res.message || (res.online ? (isEN ? 'Pi 5 is Online.' : 'Pi 5 đang trực tuyến.') : (isEN ? 'Pi 5 is Offline.' : 'Pi 5 đang ngoại tuyến.')), !res.online);
    } catch (err) {
      showToast(err.message || (isEN ? 'Connection verification failed.' : 'Không thể kiểm tra kết nối Pi 5.'), true);
    } finally {
      setIsVerifyingConn(false);
    }
  }, [robotId, wifiTarget, isEN, onProfileSaved, pushActivityLog]);

  const loadMaintenance = useCallback(async () => {
    const res = await fetchRobotMaintenance({
      robotId,
      status: maintStatusFilters.length > 0 ? maintStatusFilters : 'all',
      component: maintComponentFilters.length > 0 ? maintComponentFilters : 'all',
    });
    setMaintData(res);
  }, [robotId, maintStatusFilters, maintComponentFilters]);

  const loadAll = useCallback(async () => {
    setIsLoading(true);
    try {
      await Promise.all([loadProfile(), loadMaintenance()]);
    } catch (err) {
      showToast(err.message || (isEN ? `Failed to load ${robotId}.` : `Không thể tải dữ liệu ${robotId}.`), true);
    } finally {
      setIsLoading(false);
    }
  }, [loadProfile, loadMaintenance, robotId, isEN]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  useEffect(() => {
    if (!wifiTarget) return undefined;
    let active = true;
    const runInitialVerify = async () => {
      try {
        const [res, sshStat] = await Promise.all([
          verifyRobotConnection({ robotId, syncToProfile: true }),
          fetchRobotSshStatus(robotId).catch(() => ({ active: false })),
        ]);
        if (!active) return;
        setHasActiveSsh(Boolean(sshStat?.active));
        setConnProbe((previous) => previous?.target === wifiTarget ? previous : { ...res, target: wifiTarget });
        setProfile((prev) => {
          if (!prev) return prev;
          const next = {
            ...prev,
            is_online: Boolean(res.online),
            status: res.status || prev.status,
            mac_address: res.saved_mac_address ?? prev.mac_address,
            serial_number: res.saved_serial_number ?? prev.serial_number,
          };
          onProfileSaved(next);
          return next;
        });
      } catch {
        // Ignore background probe errors on initial load
      }
    };
    runInitialVerify();
    return () => { active = false; };
  }, [robotId, wifiTarget]);

  // Đọc thêm nguồn pin Pi 5 thực tế nếu Pi 5 đang online (không block nếu offline)
  useEffect(() => {
    if (!isDefaultRobot) return undefined;
    let mounted = true;
    const pollPi = async () => {
      try {
        const res = await fetch(resolveRobotPowerUrl());
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        if (mounted) {
          setPiBattery(data?.battery ?? null);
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
  }, [isDefaultRobot]);

  useEffect(() => {
    if (activeView !== 'profile' || !wifiTarget) return undefined;

    const controller = new AbortController();
    const storageKey = `hcrobot:last-wifi:${robotId}:${wifiTarget}`;
    let lastSsid = null;
    let timer;
    try {
      lastSsid = localStorage.getItem(storageKey);
    } catch {
      // Live Wi-Fi status is still available if the browser blocks storage.
    }
    setWifiNetwork((previous) => (
      previous?.target === wifiTarget ? previous : { target: wifiTarget, status: 'unknown', ssid: lastSsid }
    ));

    const pollWifi = async () => {
      let status = 'unknown';
      let battery = null;
      let piReachable = null;
      let latencyMs = null;
      try {
        const query = new URLSearchParams({ target_ip: wifiTarget });
        const response = await fetch(`/api/v1/operations/robot/hardware-status?${query}`, {
          headers: getAuthHeaders(),
          cache: 'no-store',
          signal: controller.signal,
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = await response.json();
        if (controller.signal.aborted) return;

        const wifi = data.devices?.find((device) => device.id === 'wifi');
        const pi = data.devices?.find((device) => device.id === 'pi5');
        if (pi) {
          piReachable = Boolean(pi.connected);
          latencyMs = pi.latency_ms ?? null;
        }
        if (pi?.connected) battery = pi.raw?.battery ?? null;
        if (wifi?.connected && typeof wifi.ssid === 'string' && wifi.ssid.trim()) {
          status = 'connected';
          if (lastSsid !== wifi.ssid) {
            lastSsid = wifi.ssid;
            try {
              localStorage.setItem(storageKey, lastSsid);
            } catch {
              // Keep the last network in memory if it cannot be persisted.
            }
          }
        } else if (pi?.connected && wifi?.status === 'offline') {
          status = 'disconnected';
        }
      } catch {
        // Show the last known network when a new reading is unavailable.
      }
      if (controller.signal.aborted) return;
      if (!isDefaultRobot) setPiBattery(battery);
      setWifiNetwork((previous) => ({
        target: wifiTarget,
        status,
        piReachable,
        latencyMs,
        ssid: lastSsid ?? (previous?.target === wifiTarget ? previous.ssid : null),
      }));
      timer = setTimeout(pollWifi, WIFI_REFRESH_INTERVAL_MS);
    };

    pollWifi();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [activeView, isDefaultRobot, robotId, wifiTarget, wifiRefreshVersion]);

  const handleSaveProfile = async (e) => {
    e.preventDefault();
    if (!profile || !hasProfileChanges || isSavingProfile) return;
    if ('name' in profileChanges && !profileChanges.name.trim()) {
      showToast(isEN ? 'Enter a display name.' : 'Nhập tên hiển thị.', true);
      return;
    }
    if ('ip_address' in profileChanges) {
      const cleanIp = String(profileChanges.ip_address || '').trim();
      if (cleanIp && !isValidIpv4(cleanIp)) {
        showToast(
          isEN
            ? `Invalid Pi 5 IPv4 address "${cleanIp}" (e.g. 100.93.152.7).`
            : `Địa chỉ IP Pi 5 "${cleanIp}" không hợp lệ (VD: 100.93.152.7).`,
          true
        );
        return;
      }
    }
    if ('mac_address' in profileChanges) {
      const cleanMac = String(profileChanges.mac_address || '').trim();
      if (cleanMac && !isValidMac(cleanMac)) {
        showToast(
          isEN
            ? `Invalid MAC address "${cleanMac}" (e.g. AA:BB:CC:DD:EE:FF).`
            : `Địa chỉ MAC "${cleanMac}" không hợp lệ (VD: AA:BB:CC:DD:EE:FF).`,
          true
        );
        return;
      }
    }
    const ipChanged = 'ip_address' in profileChanges
      && String(profileChanges.ip_address || '').trim() !== String(savedFields.ip_address || '').trim();
    const macChanged = 'mac_address' in profileChanges
      && String(profileChanges.mac_address || '').trim().replace(/-/g, ':').toUpperCase()
        !== String(savedFields.mac_address || '').trim().replace(/-/g, ':').toUpperCase();
    if (ipChanged || macChanged) {
      const changedLabelEn = ipChanged && macChanged
        ? 'Pi 5 IP & Hardware MAC'
        : ipChanged ? 'Pi 5 IP' : 'Hardware MAC';
      const changedLabelVi = ipChanged && macChanged
        ? 'Địa chỉ IP và MAC Pi 5'
        : ipChanged ? 'Địa chỉ IP Pi 5' : 'Địa chỉ MAC Pi 5';
      const confirmed = await askDialog(
        isEN
          ? `You changed ${changedLabelEn} for ${robotId}. Incorrect network values can disconnect this robot from the server. Save anyway?`
          : `Bạn đang thay đổi ${changedLabelVi} của ${robotId}. Nhập sai thông số này có thể làm mất kết nối giữa server và robot. Bạn có chắc muốn lưu không?`,
        { tone: 'warning' }
      );
      if (!confirmed) return;
    }
    setIsSavingProfile(true);
    try {
      const updated = await updateRobotProfile(
        {
          ...profileChanges,
          ...('name' in profileChanges && { name: profileChanges.name.trim() }),
          ...('ip_address' in profileChanges && { ip_address: profileChanges.ip_address.trim() || null }),
          ...('mac_address' in profileChanges && {
            mac_address: profileChanges.mac_address.trim()
              ? profileChanges.mac_address.trim().replace(/-/g, ':').toUpperCase()
              : null,
          }),
          ...('battery_level' in profileChanges && { battery_level: Number(profileChanges.battery_level) }),
        },
        robotId
      );
      setProfile(updated);
      setProfileDraft({});
      setIsEditingProfile(false);
      onProfileSaved(updated);
      pushActivityLog({
        level: 'INFO',
        event_type: 'ROBOT_PROFILE_UPDATED',
        message: isEN
          ? `[${robotId}] Updated profile fields: ${Object.keys(profileChanges).join(', ')}`
          : `[${robotId}] Đã cập nhật hồ sơ robot: ${Object.entries(profileChanges).map(([k, v]) => `${k}=${v}`).join(', ')}`,
      });
      showToast(isEN ? `${robotId} profile & status saved.` : `Đã cập nhật hồ sơ & trạng thái ${robotId}.`);
    } catch (err) {
      showToast(err.message || 'Lỗi lưu hồ sơ robot', true);
    } finally {
      setIsSavingProfile(false);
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
        robot_id: robotId,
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

  const measuredBattery = wifiTarget ? piBattery?.percent : null;
  const liveBattery = simulatedBattery !== null ? Math.round(simulatedBattery)
    : typeof measuredBattery === 'number' ? Math.round(measuredBattery) : profile?.battery_level;
  const robotWifi = wifiNetwork?.target === wifiTarget ? wifiNetwork : null;
  const activeProbe = connProbe?.target === wifiTarget ? connProbe : null;
  const macMismatch = profileForm.mac_address === savedFields.mac_address && activeProbe?.mac_matched === false;
  const macVerified = profileForm.mac_address === savedFields.mac_address && activeProbe?.verified && activeProbe.mac_matched !== false;
  const piOnline = robotWifi?.piReachable === true || (robotWifi?.piReachable == null && activeProbe?.online === true);
  const piOffline = !piOnline && activeProbe?.online === false;
  const latency = robotWifi?.latencyMs ?? (robotWifi?.piReachable == null ? activeProbe?.latency_ms : null);
  const connectionLabel = !hasPiTarget ? (isEN ? 'No address' : 'Chưa có địa chỉ')
    : isVerifyingConn ? (isEN ? 'Checking…' : 'Đang kiểm tra…')
      : piOnline ? `${isEN ? 'Online' : 'Trực tuyến'}${latency != null ? ` · ${Math.round(latency)} ms` : ''}`
        : piOffline ? (isEN ? 'Offline' : 'Ngoại tuyến')
          : (isEN ? 'Unconfirmed' : 'Chưa xác nhận');
  const wifiIsCurrent = robotWifi?.status === 'connected';
  const wifiStatusText = robotWifi?.status === 'disconnected'
    ? (isEN ? 'Wi-Fi disconnected' : 'Chưa kết nối Wi-Fi')
    : (isEN ? 'No data yet' : 'Chưa có dữ liệu');

  return (
    <div className="w-full h-full flex flex-col overflow-hidden" style={{ backgroundColor: '#FAF6EB', color: '#252823' }}>
      <ToastNotification message={toast?.msg} onClose={dismissToast} isError={toast?.isError} />

      {/* Header */}
      <div
        className="min-h-16 px-5 py-3 border-b flex flex-wrap items-center justify-between gap-3 shrink-0 lg:flex-nowrap"
        style={{ borderColor: '#D3BF9C', backgroundColor: '#FAF6EB' }}
      >
        <div className="min-w-0">
          <h2 className="text-sm sm:text-base font-bold tracking-tight truncate">
            {robotId}
            {profile?.code && profile.code !== profile.id ? ` (${profile.code})` : ''}{profile?.name ? ` — ${profile.name}` : ''}
          </h2>
          {fleetError && <p role="alert" className="mt-1 text-[11px] text-rose-700">{isEN ? 'Robot list unavailable.' : 'Chưa tải được danh sách robot.'}</p>}
        </div>

        <div className="flex flex-wrap items-center gap-2 lg:shrink-0">
          {fleetActions}
          <RefreshButton onClick={() => {
            setWifiRefreshVersion((version) => version + 1);
            piSync.refresh();
            onRefreshFleet();
            loadAll();
          }} loading={isLoading} />
        </div>
      </div>

      {/* Mobile Sub-view Switcher */}
      <div className="md:hidden px-4 py-2 border-b flex gap-1.5" style={{ borderColor: '#D3BF9C', backgroundColor: '#F2ECE1' }}>
        {[
          { id: 'profile', label: isEN ? 'Profile' : 'Hồ sơ' },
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
      <div className="flex-1 overflow-y-auto custom-scrollbar p-3 sm:p-5 space-y-3">
        <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-[#D3BF9C] bg-[#D3BF9C] lg:grid-cols-4">
          {[
            { label: isEN ? 'Status' : 'Trạng thái', value: profile?.status || '—' },
            { label: isEN ? 'Battery' : 'Pin', value: liveBattery == null ? '—' : `${liveBattery}%`, source: simulatedBattery !== null
              ? (isEN ? 'Simulated' : 'Giả lập')
              : typeof measuredBattery === 'number' || liveBattery == null ? null : (isEN ? 'Saved' : 'Đã lưu') },
            { label: isEN ? 'Jobs run' : 'Tác vụ đã chạy', value: profile?.total_jobs ?? '—' },
            { label: isEN ? 'Open maintenance' : 'Việc bảo trì', value: maintData.scheduled + maintData.in_progress + maintData.overdue },
          ].map(({ label, value, source }) => (
            <div key={label} className="min-w-0 bg-white px-3 py-2">
              <dt className="text-xs font-medium text-[#4E4A42]">{label}</dt>
              <dd className="mt-0.5 flex flex-wrap items-baseline gap-x-2 text-sm font-bold tabular-nums">
                {value}
                {source && <span className="text-[11px] font-medium text-[#4E4A42]">{source}</span>}
              </dd>
            </div>
          ))}
        </dl>

        {/* ============================================================
            VIEW 1: ROBOT PROFILE & OPERATING STATUS
           ============================================================ */}
        {activeView === 'profile' && (
          <form
            onSubmit={handleSaveProfile}
            className="rounded-xl border bg-white p-3 sm:p-5 space-y-4"
            style={{ borderColor: '#D3BF9C' }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b" style={{ borderColor: '#E0D0B4' }}>
              <div>
                <h3 className="text-sm font-bold">
                  {isEN ? 'Robot profile' : 'Hồ sơ robot'}
                </h3>
                {profile?.last_heartbeat && (
                  <p className="text-[11px] text-[#4E4A42]">
                    {isEN ? 'Last update' : 'Cập nhật'} · {formatDateTime(profile.last_heartbeat, systemTimezone)}
                  </p>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleVerifyConnection}
                  disabled={isVerifyingConn || !hasPiTarget}
                  className="px-3 py-1.5 rounded-lg border text-xs font-semibold cursor-pointer hover:bg-[#F2ECE1] disabled:opacity-50 flex items-center gap-1.5"
                  style={{ backgroundColor: '#FAF6EB', borderColor: '#D3BF9C' }}
                >
                  {isVerifyingConn
                    ? (isEN ? 'Checking Pi 5...' : 'Đang kiểm tra...')
                    : (isEN ? 'Verify Pi 5' : 'Kiểm tra Pi 5')}
                </button>
                <button
                  type="button"
                  onClick={() => setIsSshModalOpen(true)}
                  disabled={!hasPiTarget}
                  className="px-3 py-1.5 rounded-lg border text-xs font-semibold cursor-pointer hover:bg-[#F2ECE1] flex items-center gap-1.5 disabled:opacity-50"
                  style={{ backgroundColor: '#FAF6EB', borderColor: '#D3BF9C', color: '#252823' }}
                  title={hasActiveSsh ? (isEN ? 'Re-attach running SSH terminal' : 'Mở lại phiên SSH đang chạy nền') : 'SSH Pi 5'}
                >
                  SSH Pi 5
                  {hasActiveSsh && <span className="text-[10px] text-emerald-700">{isEN ? 'Active' : 'Đang mở'}</span>}
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 text-xs">
              <div className="min-w-0 rounded-lg border border-[#D3BF9C] bg-[#FAF6EB] px-3 py-2">
                <div id="robot-connection-label" className="font-medium text-[#4E4A42]">{isEN ? 'Live Connection' : 'Kết nối thực tế'}</div>
                <div
                  role="status"
                  aria-labelledby="robot-connection-label"
                  title={activeProbe?.message}
                  className={`mt-0.5 font-semibold ${isVerifyingConn ? 'text-[#4E4A42]' : piOnline ? 'text-emerald-800' : piOffline ? 'text-rose-700' : 'text-[#4E4A42]'}`}
                >
                  {connectionLabel}
                </div>
              </div>
              <div className="min-w-0 rounded-lg border border-[#D3BF9C] bg-[#FAF6EB] px-3 py-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div id="robot-wifi-label" className="font-medium text-[#4E4A42]">{isEN ? 'Current Wi-Fi' : 'Wi-Fi đang dùng'}</div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {piSync.remaining > 0 ? (
                      <>
                        <span className="rounded-md bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-900 tabular-nums">
                          {isEN ? `Reconnect in ${piSync.remaining}s` : `Bật lại sau ${piSync.remaining}s`}
                        </span>
                        <button
                          type="button"
                          onClick={() => piSync.radio(0)}
                          disabled={!piSync.canEnableWifi}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[11px] font-semibold cursor-pointer hover:bg-[#EFE6D4] disabled:opacity-40 disabled:cursor-not-allowed"
                          style={{ backgroundColor: '#FCF9F2', borderColor: '#D3BF9C', color: '#1A644D' }}
                        >
                          <Wifi className="w-3 h-3" aria-hidden="true" />
                          {isEN ? 'Enable Wi-Fi' : 'Bật Wi-Fi'}
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          type="button"
                          onClick={() => { piSync.setSupervised(false); piSync.setConfirm({ wifi: true }); }}
                          disabled={!piSync.canPause}
                          title={piSync.canPause
                            ? (isEN ? 'Temporarily pause Pi 5 Wi-Fi with recovery timer' : 'Tạm tắt Wi-Fi Pi 5 có hẹn giờ tự bật lại')
                            : (piSync.pauseLockReason || (isEN ? 'Wi-Fi pause unavailable' : 'Chưa thể tắt Wi-Fi'))}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[11px] font-semibold cursor-pointer hover:bg-amber-50 disabled:opacity-40 disabled:cursor-not-allowed"
                          style={{ backgroundColor: '#FCF9F2', borderColor: '#D3BF9C', color: '#883B21' }}
                        >
                          <WifiOff className="w-3 h-3" aria-hidden="true" />
                          {isEN ? 'Pause Wi-Fi' : 'Tắt Wi-Fi'}
                        </button>
                        {!piSync.mismatchLock && piSync.data?.radio === false && (
                          <button
                            type="button"
                            onClick={() => piSync.radio(0)}
                            disabled={!piSync.canEnableWifi}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[11px] font-semibold cursor-pointer hover:bg-[#EFE6D4] disabled:opacity-40 disabled:cursor-not-allowed"
                            style={{ backgroundColor: '#FCF9F2', borderColor: '#D3BF9C', color: '#1A644D' }}
                          >
                            <Wifi className="w-3 h-3" aria-hidden="true" />
                            {isEN ? 'Enable Wi-Fi' : 'Bật Wi-Fi'}
                          </button>
                        )}
                      </>
                    )}
                    <button
                      type="button"
                      onClick={() => setIsWifiModalOpen(true)}
                      disabled={!hasPiTarget}
                      className="px-2 py-0.5 rounded-md border text-[11px] font-semibold cursor-pointer hover:bg-[#EFE6D4] disabled:opacity-40 disabled:cursor-not-allowed"
                      style={{ backgroundColor: '#FCF9F2', borderColor: '#D3BF9C', color: '#252823' }}
                    >
                      {isEN ? 'Manage Wi-Fi' : 'Quản lý Wi-Fi'}
                    </button>
                  </div>
                </div>
                <div role="status" aria-labelledby="robot-wifi-label" className="mt-0.5 flex flex-wrap items-baseline gap-x-2">
                  {robotWifi?.ssid ? (
                    <>
                      <bdi className="max-w-full break-words font-semibold">{robotWifi.ssid}</bdi>
                      {!wifiIsCurrent && <span className="text-[11px] text-[#4E4A42]">{isEN ? 'Last known network' : 'Mạng gần nhất'}</span>}
                    </>
                  ) : <span className="text-[#4E4A42]">{wifiStatusText}</span>}
                </div>
                {piSync.remaining > 0 ? (
                  <p className="mt-1 text-[11px] font-medium text-amber-900">
                    {isEN ? `Scheduled Wi-Fi recovery in ${piSync.remaining}s.` : `Dự kiến tự bật lại Wi-Fi sau ${piSync.remaining}s.`}
                  </p>
                ) : ((piSync.data || piSync.unreachable) && !piSync.canPause && piSync.pauseLockReason && (
                  <p className="mt-1 text-[11px] text-[#4E4A42]">
                    {piSync.pauseLockReason}
                  </p>
                ))}
              </div>
            </div>

            {!isEditingProfile ? (
              <div className="min-w-0 space-y-4 text-xs">
                {/* Row 1: Identity & Connection */}
                <dl className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  <div className="min-w-0">
                    <dt className="text-[10px] font-bold uppercase mb-1" style={{ color: '#4E4A42' }}>
                      {isEN ? 'Robot ID / Code' : 'Mã định danh Robot'}
                    </dt>
                    <dd className="font-mono font-bold text-sm text-[#252823] break-words">
                      {profile?.code && profile.code !== profile.id ? `${profile.id} (${profile.code})` : robotId}
                    </dd>
                  </div>
                  <div className="min-w-0">
                    <dt className="text-[10px] font-bold uppercase mb-1" style={{ color: '#4E4A42' }}>
                      {isEN ? 'Raspberry Pi 5 IP' : 'Địa chỉ IP Pi 5'}
                    </dt>
                    <dd className="font-mono text-sm text-[#252823] break-words">
                      {profileForm.ip_address || '—'}
                    </dd>
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center justify-between gap-2 mb-1">
                      <dt className="text-[10px] font-bold uppercase" style={{ color: '#4E4A42' }}>
                        {isEN ? 'Hardware MAC' : 'Địa chỉ MAC Pi 5'}
                      </dt>
                      {macVerified && (
                        <span className="text-[10px] font-bold text-emerald-700">
                          {isEN ? 'Verified' : 'Đã xác thực'}
                        </span>
                      )}
                      {macMismatch && (
                        <span className="text-[10px] font-bold text-rose-700">
                          {isEN ? 'MAC Mismatch' : 'Sai MAC'}
                        </span>
                      )}
                    </div>
                    <dd className="font-mono text-sm text-[#252823] break-words">
                      {profileForm.mac_address || '—'}
                    </dd>
                  </div>
                </dl>

                {/* Row 2: Robot Metadata */}
                <dl className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 pt-3 border-t border-[#EFE6D7]">
                  <div className="min-w-0">
                    <dt className="text-[10px] font-bold uppercase mb-1" style={{ color: '#4E4A42' }}>
                      {isEN ? 'Display Name' : 'Tên hiển thị'}
                    </dt>
                    <dd className="font-semibold text-sm text-[#252823] break-words">
                      {profileForm.name || '—'}
                    </dd>
                  </div>
                  <div className="min-w-0">
                    <dt className="text-[10px] font-bold uppercase mb-1" style={{ color: '#4E4A42' }}>
                      {isEN ? 'Model Type' : 'Dòng thiết bị / Model'}
                    </dt>
                    <dd className="text-sm text-[#252823] break-words">
                      {profileForm.model_type || '—'}
                    </dd>
                  </div>
                  <div className="min-w-0">
                    <dt className="text-[10px] font-bold uppercase mb-1" style={{ color: '#4E4A42' }}>
                      {isEN ? 'CPU Serial Number' : 'Số Serial Pi 5'}
                    </dt>
                    <dd className="font-mono text-sm text-[#252823] break-words">
                      {profileForm.serial_number || '—'}
                    </dd>
                  </div>
                  <div className="min-w-0">
                    <dt className="text-[10px] font-bold uppercase mb-1" style={{ color: '#4E4A42' }}>
                      {isEN ? 'Operating Mode' : 'Chế độ vận hành'}
                    </dt>
                    <dd className="font-bold text-sm text-[#252823]">
                      {profileForm.status || '—'}
                    </dd>
                  </div>
                </dl>

                {/* Row 3: Notes */}
                <dl className="pt-3 border-t border-[#EFE6D7]">
                  <dt className="text-[10px] font-bold uppercase mb-1" style={{ color: '#4E4A42' }}>
                    {isEN ? 'Notes' : 'Ghi chú'}
                  </dt>
                  <dd className="text-sm text-[#252823] whitespace-pre-wrap break-words">
                    {profileForm.notes || '—'}
                  </dd>
                </dl>
              </div>
            ) : (
            <fieldset disabled={!profile || isSavingProfile} className="min-w-0 space-y-4">
              {/* Row 1: Fixed Pi 5 connection & identity fields (Read-only to protect connection) */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 text-xs">
                <div>
                  <label htmlFor="robot-profile-id" className="block text-[10px] font-bold uppercase mb-1" style={{ color: '#4E4A42' }}>
                    {isEN ? 'Robot ID / Code' : 'Mã định danh Robot'}
                  </label>
                  <input id="robot-profile-id"
                    type="text"
                    value={profile?.code && profile.code !== profile.id ? `${profile.id} (${profile.code})` : robotId}
                    readOnly
                    disabled
                    className="w-full px-3 py-2 rounded-lg border font-mono font-bold bg-[#FAF6EB] cursor-not-allowed"
                    style={{ borderColor: '#D3BF9C', color: '#5A544A' }}
                  />
                </div>

                <div>
                  <label htmlFor="robot-profile-address" className="block text-[10px] font-bold uppercase mb-1" style={{ color: '#4E4A42' }}>
                    {isEN ? 'Raspberry Pi 5 IP' : 'Địa chỉ IP Pi 5'}
                  </label>
                  <input id="robot-profile-address"
                    type="text"
                    value={profileForm.ip_address}
                    placeholder="100.x.x.x"
                    onChange={(e) => editProfile('ip_address', e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border font-mono bg-white"
                    style={{ borderColor: '#D3BF9C', color: '#252823' }}
                  />
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label htmlFor="robot-profile-mac" className="block text-[10px] font-bold uppercase" style={{ color: '#4E4A42' }}>
                      {isEN ? 'Hardware MAC' : 'Địa chỉ MAC Pi 5'}
                    </label>
                    {macVerified && (
                      <span className="text-[10px] font-bold text-emerald-700">
                        {isEN ? 'Verified' : 'Đã xác thực'}
                      </span>
                    )}
                    {macMismatch && (
                      <span className="text-[10px] font-bold text-rose-700">
                        {isEN ? 'MAC Mismatch' : 'Sai MAC'}
                      </span>
                    )}
                  </div>
                  <input id="robot-profile-mac"
                    type="text"
                    value={profileForm.mac_address}
                    placeholder="AA:BB:CC:DD:EE:FF"
                    onChange={(e) => editProfile('mac_address', e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border font-mono bg-white"
                    style={{ borderColor: macMismatch ? '#E11D48' : '#D3BF9C', color: '#252823' }}
                  />
                </div>
              </div>

              {/* Row 2: Editable robot metadata */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 text-xs">
                <div>
                  <label htmlFor="robot-profile-name" className="block text-[10px] font-bold uppercase mb-1" style={{ color: '#4E4A42' }}>
                    {isEN ? 'Display Name' : 'Tên hiển thị'}
                  </label>
                  <input id="robot-profile-name"
                    type="text"
                    value={profileForm.name}
                    maxLength={100}
                    onChange={(e) => editProfile('name', e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border font-semibold"
                    style={{ borderColor: '#D3BF9C' }}
                    required
                  />
                </div>

                <div>
                  <label htmlFor="robot-profile-model" className="block text-[10px] font-bold uppercase mb-1" style={{ color: '#4E4A42' }}>
                    {isEN ? 'Model Type' : 'Dòng thiết bị / Model'}
                  </label>
                  <input id="robot-profile-model"
                    type="text"
                    value={profileForm.model_type}
                    onChange={(e) => editProfile('model_type', e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border"
                    style={{ borderColor: '#D3BF9C' }}
                  />
                </div>

                <div>
                  <label htmlFor="robot-profile-serial" className="block text-[10px] font-bold uppercase mb-1" style={{ color: '#4E4A42' }}>
                    {isEN ? 'CPU Serial Number' : 'Số Serial Pi 5'}
                  </label>
                  <input id="robot-profile-serial"
                    type="text"
                    value={profileForm.serial_number}
                    onChange={(e) => editProfile('serial_number', e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border font-mono"
                    style={{ borderColor: '#D3BF9C' }}
                  />
                </div>

                <div>
                  <label htmlFor="robot-profile-status" className="block text-[10px] font-bold uppercase mb-1" style={{ color: '#4E4A42' }}>
                    {isEN ? 'Operating Mode' : 'Chế độ vận hành'}
                  </label>
                  <select id="robot-profile-status"
                    value={profileForm.status}
                    onChange={(e) => editProfile('status', e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border font-bold bg-white"
                    style={{ borderColor: '#D3BF9C' }}
                  >
                    {!['IDLE', 'MAINTENANCE', 'CHARGING'].includes(profileForm.status) && profileForm.status && (
                      <option value={profileForm.status}>{profileForm.status}</option>
                    )}
                    <option value="IDLE">IDLE</option>
                    <option value="CHARGING">CHARGING</option>
                    <option value="MAINTENANCE">MAINTENANCE</option>
                  </select>
                </div>
              </div>

              {/* Row 3: Notes */}
              <div className="text-xs">
                <label htmlFor="robot-profile-notes" className="block text-[10px] font-bold uppercase mb-1" style={{ color: '#4E4A42' }}>
                  {isEN ? 'Notes' : 'Ghi chú'}
                </label>
                <textarea
                  id="robot-profile-notes"
                  rows={2}
                  value={profileForm.notes}
                  onChange={(e) => editProfile('notes', e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border"
                  style={{ borderColor: '#D3BF9C' }}
                  placeholder={isEN ? 'Hardware notes, calibration details...' : 'Thông số phần cứng, ghi chú vận hành...'}
                />
              </div>
            </fieldset>
            )}

            <div className={`flex flex-wrap items-center justify-end gap-2 border-t border-[#E0D0B4] bg-white py-2 ${isEditingProfile && hasProfileChanges ? 'sticky bottom-0 z-10' : ''}`}>
              {!isEditingProfile ? (
                <button
                  type="button"
                  disabled={isLoading || isVerifyingConn || !profile}
                  onClick={() => setIsEditingProfile(true)}
                  className="px-4 py-2 rounded-lg text-xs font-bold flex items-center gap-1.5 cursor-pointer text-white bg-[#9E8055] hover:bg-[#86693F] disabled:opacity-60"
                >
                  <Edit3 className="w-3.5 h-3.5" />
                  {isEN ? 'Edit' : 'Chỉnh sửa'}
                </button>
              ) : (
                <>
                  {hasProfileChanges && (
                    <span role="status" className="mr-auto text-xs font-medium text-[#6C532E]">
                      {isEN ? 'Unsaved changes' : 'Chưa lưu'}
                    </span>
                  )}
                  <button
                    type="button"
                    disabled={isSavingProfile}
                    onClick={handleCancelEditProfile}
                    className="rounded-lg px-3 py-2 text-xs font-semibold text-[#4E4A42] hover:bg-[#F2ECE1] disabled:opacity-50 cursor-pointer"
                  >
                    {isEN ? 'Cancel' : 'Hủy'}
                  </button>
                  <button
                    type="submit"
                    disabled={isSavingProfile || isLoading || isVerifyingConn || !profile || !hasProfileChanges}
                    className="px-4 py-2 rounded-lg text-xs font-bold flex items-center gap-2 cursor-pointer text-white bg-[#9E8055] hover:bg-[#86693F] disabled:opacity-60"
                  >
                    {isSavingProfile ? (isEN ? 'Saving…' : 'Đang lưu…') : (isEN ? 'Save' : 'Lưu')}
                  </button>
                </>
              )}
            </div>
          </form>
        )}

        {activeView === 'profile' && (
          <section className="rounded-xl border bg-white p-3 sm:p-5" style={{ borderColor: '#D3BF9C' }}>
            <AdminPiSyncTab
              embedded
              language={language}
              robotId={robotId}
              syncControl={piSync}
              sshSyncTick={sshSyncTick}
              onOpenSsh={() => setIsSshModalOpen(true)}
              onSshSessionChange={setHasActiveSsh}
              onOpenMaps={() => onSwitchSubTab?.('physical_map')}
            />
          </section>
        )}

        {activeView === 'profile' && (
          <Pi5ConfigAndLogPanel
            robotId={robotId}
            host={wifiTarget}
            macAddress={savedFields.mac_address}
            isRobotOnline={piOnline}
            isEN={isEN}
            systemTimezone={systemTimezone}
            externalLogs={liveActivityLogs}
            onToast={showToast}
            onPiStatusSync={(online) => {
              setProfile((prev) => {
                if (!prev) return prev;
                const nextStatus = online ? (prev.status === 'OFFLINE' ? 'IDLE' : prev.status) : 'OFFLINE';
                if (prev.is_online === online && prev.status === nextStatus) return prev;
                const next = { ...prev, is_online: online, status: nextStatus };
                onProfileSaved(next);
                return next;
              });
            }}
          />
        )}

        {/* ============================================================
            VIEW 2: ROBOT MAINTENANCE SCHEDULES
           ============================================================ */}
        {activeView === 'maintenance' && (
          <div className="rounded-xl border bg-white p-3 sm:p-5 space-y-4" style={{ borderColor: '#D3BF9C' }}>
            <h3 className="text-sm font-bold">{isEN ? 'Maintenance' : 'Lịch bảo trì'}</h3>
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
                {isEN ? 'Add schedule' : 'Thêm lịch'}
              </button>
            </FilterBar>

            <div className="space-y-2.5">
              {maintData.items.length === 0 ? (
                <div className="py-10 text-center text-xs rounded-xl border border-dashed" style={{ borderColor: '#D3BF9C', color: '#4E4A42' }}>
                  {maintStatusFilters.length || maintComponentFilters.length
                    ? (isEN ? 'No matching schedules.' : 'Không có lịch khớp bộ lọc.')
                    : (isEN ? 'No maintenance scheduled.' : 'Chưa có lịch bảo trì.')}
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
                            <span>{isEN ? 'Start' : 'Bắt đầu'}</span>
                          </button>
                        )}
                        {!isCompleted && (
                          <button
                            type="button"
                            onClick={() => handleQuickMaintStatus(item, 'Completed')}
                            className="px-2.5 py-1.5 rounded-lg text-[11px] font-bold cursor-pointer bg-[#9E8055] text-white hover:bg-[#86693F] inline-flex items-center gap-1"
                          >
                            <span>{isEN ? 'Complete' : 'Hoàn thành'}</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => openEditMaintModal(item)}
                          className="p-1.5 rounded-lg border cursor-pointer hover:bg-[#F2ECE1]"
                          style={{ borderColor: '#D3BF9C', backgroundColor: '#FFFFFF' }}
                          aria-label={isEN ? `Edit ${item.title}` : `Sửa ${item.title}`}
                          title={isEN ? 'Edit' : 'Sửa'}
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteMaint(item)}
                          className="p-1.5 rounded-lg border cursor-pointer hover:bg-red-50 hover:text-red-700"
                          style={{ borderColor: '#D3BF9C', backgroundColor: '#FFFFFF', color: '#4E4A42' }}
                          aria-label={isEN ? `Delete ${item.title}` : `Xóa ${item.title}`}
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
                  ? (isEN ? 'Edit Robot Maintenance Schedule' : `Cập nhật lịch bảo trì ${robotId}`)
                  : (isEN ? 'New Robot Maintenance Schedule' : `Tạo lịch bảo trì ${robotId}`)}
              </h4>
              <button type="button" aria-label={isEN ? 'Close' : 'Đóng'} onClick={() => setIsMaintModalOpen(false)} className="p-1.5 rounded-lg hover:bg-black/5 cursor-pointer">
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
      <Pi5SshTerminalModal
        isOpen={isSshModalOpen}
        onClose={() => {
          setIsSshModalOpen(false);
          setSshSyncTick((t) => t + 1);
        }}
        onSessionChange={(open) => {
          setHasActiveSsh(open);
          setSshSyncTick((t) => t + 1);
        }}
        robotId={robotId}
        host={wifiTarget}
        isEN={isEN}
      />
      <Pi5WifiManagerModal
        isOpen={isWifiModalOpen}
        onClose={() => setIsWifiModalOpen(false)}
        robotId={robotId}
        host={wifiTarget}
        currentSsid={robotWifi?.ssid || ''}
        isEN={isEN}
        onWifiChanged={(refreshed) => {
          setWifiRefreshVersion((v) => v + 1);
          if (refreshed?.active_ssid) {
            pushActivityLog({
              level: 'INFO',
              event_type: 'PI5_WIFI_SWITCHED',
              message: isEN
                ? `[${robotId}] Pi 5 connected to Wi-Fi "${refreshed.active_ssid}"`
                : `[${robotId}] Pi 5 đã chuyển sang Wi-Fi "${refreshed.active_ssid}"`,
            });
          }
        }}
      />
    </div>
  );
};

