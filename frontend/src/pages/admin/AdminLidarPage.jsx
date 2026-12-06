import { RobotManualControls } from '../../components/admin/RobotManualControls';
import { DEFAULT_SLAM_SPEED, clampTeleopSpeed, getSlamTeleopMotion } from '../../utils/slamTeleop';
import { useRobotControlText } from '../../context/RobotControlLanguage';
import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { useAppDialog } from '../../context/AppDialogContext';
import { AdminCameraTab } from './tabs/AdminCameraTab';
import './robot-control.css';
import { FoxgloveWebViewer } from '../../components/admin/FoxgloveWebViewer';
import {
  fetchCurrentMap,
  loadSavedLidarMap,
  listSavedMaps,
  fetchRos2RuntimeStatus,
  startRos2Mapping,
  deleteSavedMapFile,
  saveRos2Map,
  publishSavedRos2Map,
  startRos2Navigation,
  startRos2Explore,
  stopRos2Explore,
  DEFAULT_PHYSICAL_MAP_ID,
  isDefaultPhysicalMap,
} from '../../services/workflowApi';
import {
  RosbridgeClient,
  ROS_TOPICS,
  ROS_MSG_TYPES,
  parseOccupancyGrid,
  parseLaserScan,
  quaternionToYaw,
  getRosbridgeUrl,
} from '../../services/rosbridgeService';
import { defaultMapName, describeExploreResult, isExploreCoverageVerified, piRequestErrorMessage } from './exploreResult';
import {
  ensurePiLidarReady,
  pauseRosbridgeReconnect,
  resumeRosbridgeReconnect,
} from './lidarConnectionHelpers';
import {
  Activity,
  BatteryCharging,
  Radio,
  ShieldAlert,
  Sparkles,
  Layers,
  Cpu,
  CheckCircle2,
  AlertTriangle,
  RefreshCw,
  Trash2,
  Video,
  Plus,
  ChevronDown,
  RotateCw,
  Server,
  Compass,
  Save,
  FolderOpen,
  FileText,
  Check,
  AlertOctagon,
  Download,
  Menu,
  X,
  Lock,
  Unlock,
} from 'lucide-react';

const PI5_IP = import.meta.env.VITE_PI5_IP || '100.93.152.7';
const PI5_API =
  typeof window !== 'undefined' && window.location.protocol === 'https:'
    ? '/api/v1/operations/robot/pi5'
    : (import.meta.env.VITE_PI5_API_URL || `http://${PI5_IP}:8000/api/v1`);
// Tu quet xe that: tu luc bam den khi frontier_explorer chay mat ~20-30 s
// (kiem tra Pi/LiDAR/encoder + bat Nav2 + dem nguoc 10 s an toan).
const EXPLORE_START_GRACE_MS = 60000;
const ROSBRIDGE_DEFAULT_URL = getRosbridgeUrl();

// Trạng thái nguồn Pi 5 do robot/scripts/pi_power_monitor.py phân loại.
const PI_POWER_BADGES = {
  OK: { label: 'Stable', className: 'bg-[#E9E5DC] text-[#262626]' },
  LOW_VOLTAGE: { label: 'Low voltage', className: 'bg-[#262626] text-[#F2EFE9]' },
  UNDERVOLTAGE: { label: 'Undervoltage', className: 'bg-[#262626] text-[#F2EFE9]' },
  UNDERVOLTAGE_OCCURRED: { label: 'Past undervoltage', className: 'bg-[#E9E5DC] text-[#262626]' },
  THROTTLED: { label: 'Throttled', className: 'bg-[#262626] text-[#F2EFE9]' },
  UNAVAILABLE: { label: 'Unavailable', className: 'bg-[#F2EFE9] text-[#8C8C8C]' },
  OFFLINE: { label: 'Pi offline', className: 'bg-[#F2EFE9] text-[#8C8C8C]' },
};

const formatPowerValue = (value, digits, unit) => (
  typeof value === 'number' ? `${value.toFixed(digits)}${unit}` : '---'
);

const formatDuration = (minutes, rc) => {
  if (typeof minutes !== 'number') return '---';
  const total = Math.max(0, Math.round(minutes));
  const hours = Math.floor(total / 60);
  const mins = total % 60;
  return hours > 0 ? `${hours}h${String(mins).padStart(2, '0')}` : `${mins} ${rc('min')}`;
};

export const AdminLidarPage = ({ currentUser, initialView = 'slam' }) => {
  const askDialog = useAppDialog();
  const rc = useRobotControlText();
  const [activeView, setActiveView] = useState(initialView);
  const [emergencyStopVersion, setEmergencyStopVersion] = useState(0);
  const [hardwareInfo, setHardwareInfo] = useState(null);
  const [isWsConnected, setIsWsConnected] = useState(false);
  const [rosbridgeUrl, setRosbridgeUrl] = useState(ROSBRIDGE_DEFAULT_URL);

  // Telemetry & Scan Data
  const [scanPoints, setScanPoints] = useState([]);
  const [gridData, setGridData] = useState([]);
  const [gridMetadata, setGridMetadata] = useState({ width: 200, height: 200, resolution: 0.05, origin_x: -5.0, origin_y: -5.0 });
  const [selectedMapId, setSelectedMapId] = useState(DEFAULT_PHYSICAL_MAP_ID);

  const [telemetry, setTelemetry] = useState({
    x: 0.0,
    y: 0.0,
    yaw: 0.0,
    linearVelocity: 0.0,
    angularVelocity: 0.0,
    status: 'WAITING_FOR_ROS2_CONNECTION',
    source: 'ROS2_SLAM_NAV2',
  });

  // Nguồn cấp Pi 5 (PMIC); null khi chưa gọi được Pi.
  const [piPower, setPiPower] = useState(null);
  // % pin dự phòng ước tính theo thời gian cấp nguồn (robot/scripts/pi_battery_estimator.py).
  const [piBattery, setPiBattery] = useState(null);
  const [isBatteryEditOpen, setIsBatteryEditOpen] = useState(false);
  const [batteryInputPercent, setBatteryInputPercent] = useState('');
  const [batteryInputRate, setBatteryInputRate] = useState('');
  const [isSyncingBattery, setIsSyncingBattery] = useState(false);

  const [encoders, setEncoders] = useState({
    m1: { ticks: 0, rpm: 0.0, dir: 0 },
    m2: { ticks: 0, rpm: 0.0, dir: 0 },
    m3: { ticks: 0, rpm: 0.0, dir: 0 },
    m4: { ticks: 0, rpm: 0.0, dir: 0 },
  });

  const [activeNavGoal, setActiveNavGoal] = useState(null);
  const [navNotification, setNavNotification] = useState('');

  // Map saving & loading state
  const [isSaveMapModalOpen, setIsSaveMapModalOpen] = useState(false);
  const [saveMapName, setSaveMapName] = useState('floor1_map');
  const [isSavedMapsModalOpen, setIsSavedMapsModalOpen] = useState(false);
  const [savedMapsList, setSavedMapsList] = useState([]);
  const [deletingSavedMap, setDeletingSavedMap] = useState(null);
  const [publishingSavedMap, setPublishingSavedMap] = useState(null);
  const [savedMapsAction, setSavedMapsAction] = useState(null);
  const [isSavingMap, setIsSavingMap] = useState(false);
  const [pendingCloudMap, setPendingCloudMap] = useState(null);
  const [cloudSaveError, setCloudSaveError] = useState('');
  const [isMapLocked, setIsMapLocked] = useState(false);
  const [mapMode, setMapMode] = useState('MAPPING');
  const [isRos2RuntimeBusy, setIsRos2RuntimeBusy] = useState(false);
  const [sensorHealth, setSensorHealth] = useState(null);
  const [hasLiveRosMap, setHasLiveRosMap] = useState(false);

  // Frontier Exploration (Quet full phong tu dong bang SLAM)
  const [isExploring, setIsExploring] = useState(false);
  const [exploredCount, setExploredCount] = useState(0);
  const [isExploreModalOpen, setIsExploreModalOpen] = useState(false);
  // The explorer can exit after completion or a safety stop.
  const [exploreResult, setExploreResult] = useState(null);
  const [exploreNeedsReview, setExploreNeedsReview] = useState(false);
  const [saveFromExplore, setSaveFromExplore] = useState(false);
  const exploreResultRef = useRef(null);
  const [exploreError, setExploreError] = useState('');

  // Workflow Manager
  const [isWorkflowModalOpen, setIsWorkflowModalOpen] = useState(false);
  const [workflowList, setWorkflowList] = useState([]);
  const [isWorkflowRunning, setIsWorkflowRunning] = useState(false);
  const [workflowProgress, setWorkflowProgress] = useState({});
  const [newWorkflow, setNewWorkflow] = useState({
    name: rc("Floor 1 patrol"),
    description: '',
    steps: [
      { name: rc("Point A"), action: 'navigate', x: 1.0, y: 0.0, timeout: 45 },
      { name: rc("Wait"), action: 'wait', wait_sec: 3 },
      { name: rc("Return home"), action: 'return_home'},
    ],
  });

  // Overlay Map
  const [overlayActive, setOverlayActive] = useState(false);
  const [overlayWaypoints, setOverlayWaypoints] = useState([]);
  const [isOverlayModalOpen, setIsOverlayModalOpen] = useState(false);
  const [overlayMapName, setOverlayMapName] = useState('floor_plan_overlay');

  // Real-time LiDAR Safety & Obstacle Clearances
  const [safetyInfo, setSafetyInfo] = useState({ front_cm: null, rear_cm: null, left_cm: null, right_cm: null, alert: ''});

  const rosClientRef = useRef(null);
  const exploreStartedAtRef = useRef(0); // Date.now() luc bam "Quet Full Phong" (0 = khong cho)
  const exploreSeenRef = useRef(false); // da thay backend bao EXPLORING trong phien nay
  const [isMenuDropdownOpen, setIsMenuDropdownOpen] = useState(false);
  const menuDropdownRef = useRef(null);

  const mapStats = useMemo(() => {
    let occupied = 0;
    let free = 0;
    for (const cell of gridData) {
      if (cell >= 65) occupied += 1;
      else if (cell === 0) free += 1;
    }
    return { occupied, free, known: occupied + free };
  }, [gridData]);

  const lidarLive = Boolean(sensorHealth?.lidar_live && scanPoints.length > 0);
  const odometryMotionSeen = Boolean(sensorHealth?.encoder_motion_detected);
  const mapHasContent = mapStats.occupied > 0 || mapStats.free > 0;
  const mappingReadyToSave = true; // Luôn cho phép lưu map tự do bất kỳ lúc nào

  const piPowerBadge = PI_POWER_BADGES[piPower ? piPower.status : 'OFFLINE'] || PI_POWER_BADGES.UNAVAILABLE;
  const piVoltageLow = piPower?.status === 'UNDERVOLTAGE' || piPower?.status === 'LOW_VOLTAGE';
  const piBatteryPercent = typeof piBattery?.percent === 'number' ? piBattery.percent : null;
  const piBatteryBarColor = 'bg-[#262626]';
  const piPowerNotes = [];
  if (!piPower) {
    piPowerNotes.push(rc("Pi 5 is unreachable (port 8000)."));
  } else {
    if (piPower.message) piPowerNotes.push(piPower.message);
    if (typeof piPower.psu_max_current_ma === 'number' && piPower.psu_max_current_ma < 3000) {
      piPowerNotes.push(
        rc("Power supply advertises only {0} A to Pi", [(piPower.psu_max_current_ma / 1000).toFixed(1)])
        + `${piPower.psu_usb_pd === false ? rc(" (no USB-PD)") : ''}.`
      );
    }
  }

  useEffect(() => {
    const handleClickOutside = (event) => {
      if (menuDropdownRef.current && !menuDropdownRef.current.contains(event.target)) {
        setIsMenuDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  // Tự động tải danh sách bản đồ và nạp bản đồ tĩnh hiện tại từ Backend
  useEffect(() => {
    const initMaps = async () => {
      try {
        const listData = await listSavedMaps();
        if (listData?.maps && listData.maps.length > 0) {
          setSavedMapsList(listData.maps);
          const selected = listData.maps.find((map) => map.map_id === listData.active_map_id)
            || listData.maps.find((map) => isDefaultPhysicalMap(map.map_id))
            || listData.maps[0];
          setSelectedMapId(selected.map_id);
        }
        if (typeof listData?.is_map_locked === 'boolean') {
          setIsMapLocked(listData.is_map_locked);
          setMapMode(listData.map_mode || (listData.is_map_locked ? 'NAVIGATION' : 'MAPPING'));
        }
        const currMap = await fetchCurrentMap();
        if (currMap?.grid_data && currMap.grid_data.some((v) => v !== -1)) {
          setGridData(currMap.grid_data);
          if (currMap.metadata) setGridMetadata(currMap.metadata);
        }
      } catch (err) {
        console.warn('Lỗi load bản đồ tĩnh ban đầu:', err);
      }
    };
    initMaps();
  }, []);

  // Dong bo trang thai tu quet tu backend ROS 2 (frontier_explorer chay -> mode EXPLORING).
  // Sau khi bam bat dau, stack can ~20-30 s (kiem tra cam bien + Nav2 + dem nguoc 10 s)
  // moi co explorer: giu isExploring=true trong luc cho de nut khong nhay ve "Quet".
  useEffect(() => {
    let isMounted = true;
    let polling = false;
    const pollExploreStatus = async () => {
      if (polling) return;
      polling = true;
      try {
        const data = await fetchRos2RuntimeStatus();
        if (!isMounted) return;
        const startedAt = exploreStartedAtRef.current;
        const waitingForExplorer = startedAt > 0 && Date.now() - startedAt < EXPLORE_START_GRACE_MS;
        if (data?.mode === 'EXPLORING') {
          exploreSeenRef.current = true;
          setIsExploring(true);
        } else if (exploreSeenRef.current || !waitingForExplorer) {
          if (exploreSeenRef.current && data?.mode === 'MAPPING') {
            // Explorer exit also happens after a safety stop. SLAM keeps the live map.
            setMapMode('MAPPING');
            setIsMapLocked(false);
            const verified = isExploreCoverageVerified(exploreResultRef.current);
            setExploreNeedsReview(!verified);
            if (verified) {
              setSaveMapName(defaultMapName());
              setSaveFromExplore(true);
              setIsSaveMapModalOpen(true);
            }
          }
          exploreSeenRef.current = false;
          exploreStartedAtRef.current = 0;
          setIsExploring(false);
        }
      } catch {
        // Backend/WSL dang ban: giu nguyen trang thai
      } finally {
        polling = false;
      }
    };

    const timer = setInterval(pollExploreStatus, 3000);
    pollExploreStatus();
    return () => {
      isMounted = false;
      clearInterval(timer);
    };
  }, []);

  // Nguồn Pi 5 đọc thẳng từ Pi (port 8000), không phụ thuộc ROS 2 có chạy hay không.
  useEffect(() => {
    let isMounted = true;
    const pollPiPower = async () => {
      try {
        const res = await fetch(`${PI5_API}/system/power`);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        if (isMounted) {
          setPiPower(data.power || null);
          setPiBattery(data.battery || null);
        }
      } catch {
        if (isMounted) {
          setPiPower(null);
          setPiBattery(null);
        }
      }
    };

    const timer = setInterval(pollPiPower, 2000);
    pollPiPower();
    return () => {
      isMounted = false;
      clearInterval(timer);
    };
  }, []);

  // Ô để trống thì không gửi: chỉ nhập % thì Pi tự học tốc độ tụt giữa các lần nhập.
  const handleSyncBattery = async () => {
    const body = {};
    if (batteryInputPercent !== '') body.percent = Number(batteryInputPercent);
    if (batteryInputRate !== '') body.minutes_per_percent = Number(batteryInputRate);
    if (Object.keys(body).length === 0) {
      setIsBatteryEditOpen(false);
      return;
    }

    setIsSyncingBattery(true);
    try {
      const res = await fetch(`${PI5_API}/system/battery/sync`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!res.ok || data.status !== 'SUCCESS') throw new Error(data.message || `HTTP ${res.status}`);
      setPiBattery(data.battery);
      setBatteryInputPercent('');
      setBatteryInputRate('');
      setIsBatteryEditOpen(false);
      setNavNotification(
        rc("Pi 5 battery updated: {0}%", [Math.round(data.battery.percent)])
        + (data.battery.calibrated ? rc(" · auto-calibrated to {0} min/1%", [data.battery.minutes_per_percent]) : '')
      );
    } catch (err) {
      setNavNotification(rc("Could not update Pi 5 battery: {0}", [err.message]));
    } finally {
      setIsSyncingBattery(false);
    }
  };

  const handleSelectMap = async (mapId) => {
    if (savedMapsList.find((map) => map.map_id === mapId)?.source === 'CLOUD') {
      await handleStartNavigationFromWeb(mapId);
      return;
    }
    try {
      setSelectedMapId(mapId);
      setNavNotification(rc("Loading map: {0}...", [mapId]));
      await loadSavedLidarMap(mapId);
      const curr = await fetchCurrentMap();
      if (curr?.grid_data) {
        setGridData(curr.grid_data);
        if (curr.metadata) setGridMetadata(curr.metadata);
        setNavNotification(rc("Map loaded: {0}", [mapId]));
      }
    } catch (err) {
      setNavNotification(rc("Could not load map: {0}", [err.message]));
    }
  };

  // ROS 2 Rosbridge connection
  useEffect(() => {
    setIsWsConnected(false);
    let waitingNoticeTimer = null;
    const waitingNotice = rc("[ROS 2] Rosbridge connected ({0}); waiting for live LiDAR data...", [rosbridgeUrl]);

    const client = new RosbridgeClient(rosbridgeUrl, {
      autoReconnect: true,
      onOpen: () => {
        setIsWsConnected(true);
        setHardwareInfo({
          is_connected: true,
          device_info: {
            model: 'ROS 2 SLAM Toolbox & Nav2',
            port: rosbridgeUrl,
            health: 'Active',
          },
        });
        setTelemetry((prev) => ({
          ...prev,
          status: 'ROS2_CONNECTED',
          source: 'ROS2_SLAM_NAV2',
        }));
        setNavNotification(waitingNotice);
        if (waitingNoticeTimer) clearTimeout(waitingNoticeTimer);
        waitingNoticeTimer = setTimeout(() => {
          setNavNotification((prev) => (prev === waitingNotice ? '' : prev));
        }, 5000);
      },
      onClose: () => {
        setIsWsConnected(false);
      },
      onError: () => {
        setIsWsConnected(false);
      },
    });

    rosClientRef.current = client;
    client.connect();

    // 1. Subscribe Occupancy Grid Map (/map)
    const unsubMap = client.subscribe(ROS_TOPICS.MAP, ROS_MSG_TYPES.OCCUPANCY_GRID, (msg) => {
      const parsed = parseOccupancyGrid(msg);
      if (parsed) {
        setHasLiveRosMap(true);
        setGridData(parsed.gridData);
        setGridMetadata(parsed.metadata);
      }
    });

    // 2. Subscribe 2D Laser Scan (/scan)
    const unsubScan = client.subscribe(ROS_TOPICS.SCAN, ROS_MSG_TYPES.LASER_SCAN, (msg) => {
      const points = parseLaserScan(msg);
      setScanPoints(points);
      if (points.length > 0) {
        setNavNotification((prev) => (prev === waitingNotice ? '' : prev));
      }
    });

    // 3. Subscribe Odometry (/odom)
    const unsubOdom = client.subscribe(ROS_TOPICS.ODOM, ROS_MSG_TYPES.ODOMETRY, (msg) => {
      const pos = msg.pose?.pose?.position;
      const ori = msg.pose?.pose?.orientation;
      if (pos) {
        const yaw = ori ? quaternionToYaw(ori.z, ori.w) : 0;
        setTelemetry((prev) => ({
          ...prev,
          x: Number(pos.x.toFixed(2)),
          y: Number(pos.y.toFixed(2)),
          yaw: Number((yaw * (180 / Math.PI)).toFixed(1)),
          linearVelocity: Number(msg.twist?.twist?.linear?.x?.toFixed(2) || 0),
          angularVelocity: Number(msg.twist?.twist?.angular?.z?.toFixed(2) || 0),
          source: 'ROS2_SLAM_NAV2',
        }));
      }
    });

    // 4. Subscribe AMCL Robot Pose (/amcl_pose)
    const unsubAmcl = client.subscribe(ROS_TOPICS.AMCL_POSE, ROS_MSG_TYPES.POSE_WITH_COVARIANCE, (msg) => {
      const pos = msg.pose?.pose?.position;
      const ori = msg.pose?.pose?.orientation;
      if (pos) {
        const yaw = ori ? quaternionToYaw(ori.z, ori.w) : 0;
        setTelemetry((prev) => ({
          ...prev,
          x: Number(pos.x.toFixed(2)),
          y: Number(pos.y.toFixed(2)),
          yaw: Number((yaw * (180 / Math.PI)).toFixed(1)),
          status: 'AMCL_LOCALIZED',
          source: 'ROS2_SLAM_NAV2',
        }));
      }
    });

    // 5. Subscribe Encoder Telemetry (/robot/encoder_telemetry)
    const unsubTelemetry = client.subscribe('/robot/encoder_telemetry', 'std_msgs/String', (msg) => {
      try {
        const encData = typeof msg.data === 'string'? JSON.parse(msg.data) : msg.data;
        if (encData && encData.m1) {
          setEncoders({
            m1: encData.m1,
            m2: encData.m2,
            m3: encData.m3,
            m4: encData.m4,
          });
        }
      } catch {
        // ignore parsing error
      }
    });

    // 6. Subscribe 2D Goal Pose (/goal_pose) từ Foxglove hoặc Web Admin.
    const unsubGoal = client.subscribe(ROS_TOPICS.GOAL_POSE, ROS_MSG_TYPES.POSE_STAMPED, (msg) => {
      const pos = msg.pose?.position;
      if (pos) {
        const gx = Number(pos.x.toFixed(2));
        const gy = Number(pos.y.toFixed(2));
        setActiveNavGoal({ x: gx, y: gy });
        setNavNotification(rc("[NAV2] Goal received from Foxglove: X={0}m, Y={1}m -> Navigating to destination!", [gx, gy]));
        setTimeout(() => setNavNotification(''), 4500);
      }
    });

    // 7. Subscribe Mapping Status (/robot/mapping_status)
    const unsubStatus = client.subscribe('/robot/mapping_status', 'std_msgs/String', (msg) => {
      if (msg?.data === 'PAUSED') {
        setIsMapLocked(true);
        setMapMode('PAUSED');
      } else if (msg?.data === 'MAPPING') {
        setIsMapLocked(false);
        setMapMode('MAPPING');
      } else if (msg?.data === 'NAVIGATION') {
        setIsMapLocked(true);
        setMapMode('NAVIGATION');
      }
    });

    // 8. Trạng thái dữ liệu thật xuyên suốt Pi -> ROS 2. Một socket mở chưa
    // đồng nghĩa LiDAR/encoder đang phát dữ liệu.
    const unsubSensorHealth = client.subscribe('/robot/sensor_health', 'std_msgs/String', (msg) => {
      try {
        const health = typeof msg.data === 'string' ? JSON.parse(msg.data) : msg.data;
        setSensorHealth(health || null);
      } catch {
        setSensorHealth(null);
      }
    });

    // 9. Ket qua tu quet (frontier_explorer phat roi tu thoat): noi dung bang Luu map
    const unsubExplore = client.subscribe('/explore/status', 'std_msgs/String', (msg) => {
      try {
        const result = typeof msg.data === 'string' ? JSON.parse(msg.data) : msg.data;
        exploreResultRef.current = result;
        setExploreResult(result);
      } catch {
        // bo qua goi tin hong
      }
    });

    return () => {
      if (waitingNoticeTimer) clearTimeout(waitingNoticeTimer);
      unsubMap();
      unsubScan();
      unsubOdom();
      unsubAmcl();
      unsubTelemetry();
      unsubGoal();
      unsubStatus();
      unsubSensorHealth();
      unsubExplore();
      client.disconnect();
    };
  }, [rosbridgeUrl]);

  // Reconnect logic
  const handleReconnect = () => {
    setNavNotification(rc("Reconnecting to ROS 2 Rosbridge ({0})...", [rosbridgeUrl]));
    if (rosClientRef.current) {
      rosClientRef.current.disconnect();
      rosClientRef.current.autoReconnect = true;
      rosClientRef.current.connect();
    }
    setTimeout(() => setNavNotification(''), 4000);
  };

  const waitForRos2Runtime = useCallback(async (expectedMode) => {
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline) {
      try {
        const remaining = Math.max(1, deadline - Date.now());
        const statusData = await fetchRos2RuntimeStatus(AbortSignal.timeout(Math.min(6000, remaining)));
        const modeOk = Array.isArray(expectedMode)
          ? expectedMode.includes(statusData?.mode)
          : statusData?.mode === expectedMode;
        if (statusData?.rosbridge_online && statusData?.foxglove_online && modeOk) {
          return statusData;
        }
      } catch {
        // WSL2/ROS 2 đang khởi động; tiếp tục chờ.
      }
      await new Promise((resolve) => setTimeout(resolve, Math.max(0, Math.min(1500, deadline - Date.now()))));
    }
    throw new Error(rc("ROS 2/Foxglove startup timed out. Check the backend logs."));
  }, []);

  const handleStartMappingFromWeb = useCallback(async () => {
    if (isRos2RuntimeBusy) return;
    setIsRos2RuntimeBusy(true);
    setNavNotification(rc("Starting WSL2 + SLAM Toolbox + Foxglove for live mapping..."));
    try {
      setGridData(new Array(200 * 200).fill(-1));
      setScanPoints([]);
      setSensorHealth(null);
      setHasLiveRosMap(false);
      // Yêu cầu Pi mở lại motor/luồng đọc RPLiDAR nếu chưa live. ROS bridge sau đó
      // vẫn tự kiểm tra dữ liệu thực; phản hồi SUCCESS ở đây không được xem là đủ.
      await ensurePiLidarReady({
        piApiBase: PI5_API,
        piIp: PI5_IP,
        fallbackMessage: rc("Pi opened the port but RPLiDAR is not producing scan data."),
      });
      pauseRosbridgeReconnect(rosClientRef.current);
      await startRos2Mapping();
      await waitForRos2Runtime('MAPPING');
      exploreResultRef.current = null;
      setExploreResult(null);
      setExploreNeedsReview(false);
      setMapMode('MAPPING');
      setIsMapLocked(false);
      resumeRosbridgeReconnect(rosClientRef.current);
      setNavNotification(rc("MAPPING is active. Save only when both LiDAR LIVE and ODOM MOVING are green."));
    } catch (err) {
      setNavNotification(rc("Could not start mapping: {0}", [err.message]));
    } finally {
      if (rosClientRef.current && !rosClientRef.current.autoReconnect) {
        resumeRosbridgeReconnect(rosClientRef.current);
      }
      setIsRos2RuntimeBusy(false);
      setTimeout(() => setNavNotification(''), 7000);
    }
  }, [isRos2RuntimeBusy, waitForRos2Runtime]);

  const handleStartNavigationFromWeb = useCallback(async (requestedMapName = null) => {
    if (isRos2RuntimeBusy) return;
    const mapName = typeof requestedMapName === 'string' && requestedMapName
      ? requestedMapName
      : (selectedMapId || DEFAULT_PHYSICAL_MAP_ID);
    setIsRos2RuntimeBusy(true);
    setNavNotification(rc("Loading static map \"{0}\" and starting AMCL + Nav2...", [mapName]));
    try {
      pauseRosbridgeReconnect(rosClientRef.current);
      await startRos2Navigation(mapName);
      await waitForRos2Runtime('NAVIGATION');
      setSelectedMapId(mapName);
      setMapMode('NAVIGATION');
      setIsMapLocked(true);
      resumeRosbridgeReconnect(rosClientRef.current);
      setNavNotification(rc("NAVIGATION is ready with static map \"{0}\".", [mapName]));
    } catch (err) {
      setNavNotification(rc("Could not start Navigation: {0}", [err.message]));
    } finally {
      if (rosClientRef.current && !rosClientRef.current.autoReconnect) {
        resumeRosbridgeReconnect(rosClientRef.current);
      }
      setIsRos2RuntimeBusy(false);
      setTimeout(() => setNavNotification(''), 7000);
    }
  }, [isRos2RuntimeBusy, selectedMapId, waitForRos2Runtime]);

  // Reset SLAM grid map (xóa sạch bản đồ trên Foxglove & SLAM Toolbox).
  const handleResetGridMap = async () => {
    if (!(await askDialog(rc("Clear the current SLAM map and return the robot to (0, 0) to start a new scan?"), { tone: 'warning' }))) {
      return;
    }

    try {
      setNavNotification(rc("Clearing the SLAM Toolbox map and returning the robot to the origin..."));

      // 1. Gửi tín hiệu Reset tới ROS 2 SLAM Toolbox qua Rosbridge
      if (rosClientRef.current?.isConnected) {
        rosClientRef.current.resetMap();
      }

      // 2. Gửi tín hiệu Reset tới Pi 5 Backend
      try {
        await fetch(`${PI5_API}/map/reset_map`, { method: 'POST'});
      } catch {
        // Fallback ignore if Pi5 endpoint is busy
      }

      // 3. Reset state giao diện Web Admin
      setIsExploring(false);
      setExploredCount(0);
      setGridData(new Array(200 * 200).fill(-1));
      setScanPoints([]);
      setTelemetry((prev) => ({
        ...prev,
        x: 0.0,
        y: 0.0,
        yaw: 0.0,
        linearVelocity: 0.0,
        angularVelocity: 0.0,
        status: 'SLAM_MAP_CLEARED',
      }));

      setNavNotification(rc("SLAM map cleared. Robot is at (0,0), ready for a new scan."));
    } catch (err) {
      console.error('Reset map error:', err);
      setNavNotification(rc("Could not clear map: {0}", [err.message]));
    }
    setTimeout(() => setNavNotification(''), 4500);
  };

  // Khóa bản đồ gốc / Tiếp tục quét
  const handleToggleLockMap = () => {
    try {
      if (mapMode === 'NAVIGATION') {
        setNavNotification(rc("NAVIGATION is active: the saved map is read-only. Run quet_map_mot_lan.bat to scan again."));
        setTimeout(() => setNavNotification(''), 5000);
        return;
      }
      if (rosClientRef.current?.isConnected) {
        rosClientRef.current.togglePauseMap();
        const nextLocked = !isMapLocked;
        setIsMapLocked(nextLocked);
        setMapMode(nextLocked ? 'PAUSED' : 'MAPPING');
        setNavNotification(
          nextLocked
            ? rc("Base map locked. The map is fixed and new walls will not be added.")
            : rc("Map unlocked. Scanning and map updates resumed.")
        );
      } else {
        setNavNotification(rc('Not connected to Rosbridge ({0})!', [rosbridgeUrl]));
      }
    } catch (err) {
      setNavNotification(rc("Could not lock/unlock map: {0}", [err.message]));
    }
    setTimeout(() => setNavNotification(''), 4000);
  };

  const handleScan360 = async () => {
    setNavNotification(rc("Starting a 360-degree scan of the room walls..."));
    try {
      await fetch(`${PI5_API}/map/scan_360`, { method: 'POST'});
    } catch (err) {
      console.error('Lỗi quét 360:', err);
    }
  };

  const handleOpenSaveMapModal = () => {
    if (mapMode !== 'MAPPING') {
      setNavNotification(
        mapMode === 'NAVIGATION'
          ? rc("Cannot save during NAVIGATION: this is a saved static map. Select \"1. START MAPPING\" first.")
          : rc("The map is locked. Resume MAPPING before saving.")
      );
      setTimeout(() => setNavNotification(''), 6500);
      return;
    }
    setSaveMapName(exploreNeedsReview ? `${defaultMapName()}_nhap` : defaultMapName());
    setSaveFromExplore(exploreNeedsReview);
    setIsSaveMapModalOpen(true);
  };

  const triggerMapDownload = async (mapName) => {
    try {
      const res = await fetch(`/api/v1/map/download/${encodeURIComponent(mapName)}?format=zip`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const blob = await res.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.style.display = 'none';
      a.href = url;
      a.download = `${mapName}_slam_map.zip`;
      document.body.appendChild(a);
      a.click();
      setTimeout(() => {
        document.body.removeChild(a);
        window.URL.revokeObjectURL(url);
      }, 3000);
      return true;
    } catch (err) {
      console.warn('Lỗi fetch download, chuyển sang direct download link:', err);
      const a = document.createElement('a');
      a.href = `/api/v1/map/download/${encodeURIComponent(mapName)}?format=zip`;
      a.download = `${mapName}_slam_map.zip`;
      document.body.appendChild(a);
      a.click();
      setTimeout(() => document.body.removeChild(a), 1000);
      return false;
    }
  };

  const handleSaveMap = async (e) => {
    if (e) e.preventDefault();
    if (isSavingMap) return;
    if (!pendingCloudMap && mapMode !== 'MAPPING') {
      setNavNotification(rc("Save new maps only while SLAM Toolbox is in MAPPING mode. Navigation reads saved static maps."));
      setTimeout(() => setNavNotification(''), 6500);
      return;
    }
    const trimmedName = pendingCloudMap || saveMapName.trim();
    if (!trimmedName) return;
    const saveDraftOnly = exploreNeedsReview && !pendingCloudMap;
    setIsSavingMap(true);
    setCloudSaveError('');
    setNavNotification(rc(pendingCloudMap ? 'Uploading map "{0}"…' : 'Saving map "{0}"…', [trimmedName]));
    let cloudNotice = '';

    try {
      const saved = pendingCloudMap
        ? await publishSavedRos2Map(pendingCloudMap)
        : await saveRos2Map(trimmedName, !saveDraftOnly);
      const savedMapId = saved.map_name || trimmedName;

      if (saveDraftOnly) {
        setNavNotification(rc('Saved draft "{0}". Live mapping is still running.', [trimmedName]));
        setIsSaveMapModalOpen(false);
        setSaveFromExplore(false);
        return;
      }

      if (saved.cloud_status !== 'SYNCED') {
        setPendingCloudMap(savedMapId);
        setCloudSaveError(`${rc('The map is saved on this computer. Retry uploading it to Supabase.')} ${saved.cloud_message || ''}`.trim());
        setNavNotification('');
        return;
      }

      cloudNotice = rc('Synced to Supabase (v{0}).', [saved.cloud_version]);
      setPendingCloudMap(null);
      setSelectedMapId(savedMapId);
      setIsMapLocked(true);
      setMapMode('PAUSED');
      setIsSaveMapModalOpen(false);
      setNavNotification(`${cloudNotice} ${rc('Starting Navigation with "{0}"…', [savedMapId])}`);

      // 2. Kết thúc mapping và tự nạp đúng map vừa lưu bằng Map Server + AMCL + Nav2.
      await startRos2Navigation(savedMapId);
      await waitForRos2Runtime('NAVIGATION');
      setMapMode('NAVIGATION');
      rosClientRef.current?.connect();

      const listData = await listSavedMaps().catch(() => null);
      if (listData?.maps) setSavedMapsList(listData.maps);
      setNavNotification(`${rc("Saved and locked \"{0}\". Navigation is running.", [trimmedName])} ${cloudNotice}`);
    } catch (err) {
      console.warn('Map setup failed', err);
      if (!cloudNotice) setCloudSaveError(err.message || rc('Could not finish setting up the map.'));
      setNavNotification(cloudNotice
        ? `${cloudNotice} Chưa chuyển được sang Navigation.`
        : (err.message || rc('Could not finish setting up the map.')));
    } finally {
      setIsSavingMap(false);
      setTimeout(() => setNavNotification(''), 8000);
    }
  };

  const closeSaveMapModal = () => {
    setIsSaveMapModalOpen(false);
    setSaveFromExplore(false);
    setPendingCloudMap(null);
    setCloudSaveError('');
  };

  const handleOpenSavedMapsModal = async () => {
    setIsSavedMapsModalOpen(true);
    setSavedMapsAction(null);
    try {
      // 1. Tải danh sách bản đồ từ Pi 5
      const pi5Res = await fetch(`${PI5_API}/map/saved_list`).catch(() => null);
      let pi5Maps = [];
      if (pi5Res && pi5Res.ok) {
        const data = await pi5Res.json();
        pi5Maps = (data.maps || []).map((item) => ({
          ...item,
          pi_in_use: data.map_mode === 'NAVIGATION' && data.active_map_name === item.name,
        }));
      }

      // 2. Tải danh sách bản đồ lưu trên máy tính (backend robot/maps & static/maps)
      const data = await listSavedMaps().catch(() => null);
      const localMaps = data?.maps || [];

      // Hợp nhất danh sách bản đồ
      const mergedMap = new Map();
      pi5Maps.forEach((m) => {
        mergedMap.set(m.name, { ...m, source: 'PI5'});
      });
      localMaps.forEach((m) => {
        const existing = mergedMap.get(m.name);
        const isCloud = m.source === 'CLOUD';
        if (existing) {
          mergedMap.set(m.name, { ...existing, has_local_file: !isCloud, can_publish: m.can_publish, local_map_id: m.map_id, cloud_version: m.cloud_version });
        } else {
          mergedMap.set(m.name, {
            name: m.name,
            floor: m.floor || rc("Floor 1 lobby"),
            width: m.width,
            height: m.height,
            resolution: m.resolution,
            has_ros2_yaml: true,
            has_local_file: !isCloud,
            can_publish: m.can_publish,
            cloud_version: m.cloud_version,
            local_map_id: m.map_id,
            created_at: m.created_at,
            source: isCloud ? 'CLOUD' : 'LOCAL_DISK',
            map_id: m.map_id,
          });
        }
      });

      setSavedMapsList(Array.from(mergedMap.values()));
    } catch (err) {
      console.warn('Lỗi tải danh sách bản đồ:', err);
    }
  };

  const handlePublishSavedMap = async (mapItem) => {
    if (publishingSavedMap || deletingSavedMap) return;
    const mapId = mapItem.local_map_id;
    setPublishingSavedMap(mapId);
    setSavedMapsAction(null);
    try {
      const result = await publishSavedRos2Map(mapId);
      if (result.cloud_status !== 'SYNCED') {
        throw new Error(result.cloud_message || rc('Could not upload the map to Supabase.'));
      }
      setSavedMapsList((maps) => maps.map((map) => map.local_map_id === mapId
        ? { ...map, cloud_version: result.cloud_version }
        : map));
      setSavedMapsAction({ text: rc('Synced to Supabase (v{0}).', [result.cloud_version]), error: false });
    } catch (err) {
      setSavedMapsAction({ text: err.message, error: true });
    } finally {
      setPublishingSavedMap(null);
    }
  };

  const handleLoadSavedMap = async (mapItem) => {
    const mapName = mapItem.name;
    if (mapItem.source === 'CLOUD') {
      await handleStartNavigationFromWeb(mapItem.map_id);
      return;
    }
    setNavNotification(rc("Loading map \"{0}\"...", [mapName]));
    try {
      const res = await fetch(`${PI5_API}/map/load`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json'},
        body: JSON.stringify({ name: mapName }),
      });
      const data = await res.json();
      if (data.status === 'SUCCESS') {
        setNavNotification(rc("Map \"{0}\" loaded into the system.", [mapName]));
        setIsSavedMapsModalOpen(false);
      } else {
        setNavNotification(rc("Could not load map: {0}", [data.message]));
      }
    } catch (err) {
      setNavNotification(rc("Connection error: {0}", [err.message]));
    }
    setTimeout(() => setNavNotification(''), 4000);
  };

  const handleDeleteSavedMap = async (mapItem) => {
    const mapName = mapItem.name;
    if (deletingSavedMap || mapItem.pi_in_use || isDefaultPhysicalMap(mapItem.local_map_id || mapName)) return;
    const cloudVersion = mapItem.cloud_version;
    const prompt = cloudVersion
      ? `Xóa bản đồ "${mapName}" trên Supabase và các bản lưu cục bộ hiển thị trong danh sách này?`
      : rc("Delete map file \"{0}\"?", [mapName]);
    if (!(await askDialog(prompt, { tone: 'delete' }))) return;
    setDeletingSavedMap(mapName);
    setSavedMapsAction(null);
    try {
      if (mapItem.has_local_file || cloudVersion) await deleteSavedMapFile(mapItem.local_map_id || mapName, cloudVersion);
      if (mapItem.source === 'PI5') {
        const res = await fetch(`${PI5_API}/map/saved/${encodeURIComponent(mapName)}`, { method: 'DELETE' });
        const data = await res.json().catch(() => null);
        if (!res.ok || data?.status !== 'SUCCESS') {
          throw new Error(data?.detail || data?.message || 'Pi 5');
        }
      }
      setSavedMapsList((prev) => prev.filter((m) => m.name !== mapName));
      setSavedMapsAction({ text: cloudVersion ? `Đã xóa bản đồ "${mapName}" trên Supabase.` : rc("Deleted map file \"{0}\"", [mapName]), error: false });
    } catch (err) {
      setSavedMapsAction({ text: rc("Could not delete: {0}", [err.message]), error: true });
    } finally {
      setDeletingSavedMap(null);
    }
  };

  const [slamSpeed, setSlamSpeed] = useState(DEFAULT_SLAM_SPEED);
  const [slamSpeedDraft, setSlamSpeedDraft] = useState(null);
  const [slamActiveMotion, setSlamActiveMotion] = useState('stop');
  const slamSpeedRef = useRef(DEFAULT_SLAM_SPEED);
  const handleSlamSpeedChange = (value) => {
    const speed = clampTeleopSpeed(value);
    slamSpeedRef.current = speed;
    setSlamSpeed(speed);
  };

  const teleopIntervalRef = useRef(null);
  const activeTeleopCmdRef = useRef(null);

  const sendMotion = (command) => {
    const motion = getSlamTeleopMotion(command, slamSpeedRef.current);

    if (rosClientRef.current?.isConnected) {
      rosClientRef.current.publishCmdVel(motion.linear, motion.angular);
    } else {
      fetch(`${PI5_API}/map/teleop`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json'},
        body: JSON.stringify({
          command,
          speed: motion.speed,
        }),
      }).catch(() => {});
    }
  };

  const startTeleop = (command) => {
    if (activeTeleopCmdRef.current === command && teleopIntervalRef.current) {
      return;
    }
    if (teleopIntervalRef.current) {
      clearInterval(teleopIntervalRef.current);
    }
    activeTeleopCmdRef.current = command;
    setSlamActiveMotion({ forward: 'w', backward: 's', left: 'a', right: 'd' }[command] || 'stop');
    sendMotion(command);
    teleopIntervalRef.current = setInterval(() => {
      sendMotion(command);
    }, 100);
  };

  const stopTeleop = () => {
    if (teleopIntervalRef.current) {
      clearInterval(teleopIntervalRef.current);
      teleopIntervalRef.current = null;
    }
    activeTeleopCmdRef.current = null;
    setSlamActiveMotion('stop');
    sendMotion('stop');
  };

  const handleTeleop = (command) => {
    if (command === 'stop') {
      stopTeleop();
    } else {
      sendMotion(command);
    }
  };

  // Keyboard Teleop: W-A-S-D hoặc Phím Mũi Tên (giữ phím để xe chạy liên tục)
  useEffect(() => {
    if (activeView !== 'slam') return;
    const handleKeyDown = (e) => {
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName)) return;
      const key = e.key.toLowerCase();
      if (['1', '2', '3', '+', '=', '-', '_'].includes(key)) {
        const presets = { '1': 50, '2': 75, '3': 100 };
        handleSlamSpeedChange(presets[key] ?? (slamSpeedRef.current + (key === '-' || key === '_' ? -10 : 10)));
        return;
      }
      let targetCmd = null;
      if (key === 'w'|| key === 'arrowup') targetCmd = 'forward';
      else if (key === 's'|| key === 'arrowdown') targetCmd = 'backward';
      else if (key === 'a'|| key === 'arrowleft') targetCmd = 'left';
      else if (key === 'd'|| key === 'arrowright') targetCmd = 'right';
      else if (key === ' '|| key === 'x') {
        stopTeleop();
        return;
      }

      if (targetCmd && activeTeleopCmdRef.current !== targetCmd) {
        startTeleop(targetCmd);
      }
    };

    // Release must stop even when focus moved into an input mid-press.
    const handleKeyUp = (e) => {
      const key = e.key.toLowerCase();
      if (['w', 's', 'a', 'd', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright'].includes(key)) {
        stopTeleop();
      }
    };

    // Alt+Tab or switching tabs while holding a key never delivers keyup, and the
    // 100 ms interval kept the real robot spinning with nobody at the keyboard.
    const handleFocusLost = () => {
      if (activeTeleopCmdRef.current) stopTeleop();
    };
    const handleVisibility = () => {
      if (document.hidden) handleFocusLost();
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    window.addEventListener('blur', handleFocusLost);
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
      window.removeEventListener('blur', handleFocusLost);
      document.removeEventListener('visibilitychange', handleVisibility);
      if (teleopIntervalRef.current) clearInterval(teleopIntervalRef.current);
      if (activeTeleopCmdRef.current) sendMotion('stop');
    };
  }, [activeView]);

  const handleSetGoal = async (targetX, targetY) => {
    setActiveNavGoal({ x: targetX, y: targetY });

    if (rosClientRef.current?.isConnected) {
      rosClientRef.current.publishGoal(targetX, targetY, 0);
      setNavNotification(rc("[NAV2] Published /goal_pose -> X: {0}m, Y: {1}m -> Navigating to destination!", [targetX.toFixed(2), targetY.toFixed(2)]));
    } else {
      setNavNotification(`[NAV GOAL SET] X: ${targetX.toFixed(2)}m, Y: ${targetY.toFixed(2)}m`);
      try {
        await fetch(`${PI5_API}/map/navigate`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json'},
          body: JSON.stringify({ target_x: targetX, target_y: targetY }),
        });
      } catch (err) {
        console.error('Navigate command failed:', err);
      }
    }

    setTimeout(() => setNavNotification(''), 4500);
  };

  const handleEmergencyStop = async () => {
    // 0. Tắt ngay bộ tự quét ROS 2 (explorer + Nav2) để ngừng phát /cmd_vel; backend còn
    //    gửi UDP "stop" thẳng tới Pi. Không await để các bước dừng bên dưới chạy ngay.
    exploreStartedAtRef.current = 0;
    stopRos2Explore().catch((err) => console.warn('Lỗi dừng tự quét ROS 2:', err));

    // Dừng vòng lặp lái tay đang giữ phím và báo tab Camera (dùng chung nút lái) dừng theo.
    if (teleopIntervalRef.current) clearInterval(teleopIntervalRef.current);
    teleopIntervalRef.current = null;
    activeTeleopCmdRef.current = null;
    setSlamActiveMotion('stop');
    setEmergencyStopVersion((version) => version + 1);

    // 1. Cập nhật state UI ngay lập tức
    setIsExploring(false);
    setActiveNavGoal(null);
    setTelemetry((prev) => ({
      ...prev,
      status: 'EMERGENCY_STOPPED',
      linearVelocity: 0,
      angularVelocity: 0,
    }));
    setNavNotification(rc("[EMERGENCY STOP] ALL MOTION AND MAPPING STOPPED. THE ROBOT IS STATIONARY."));

    // 2. Ngắt vận tốc ROS 2 (/cmd_vel = 0)
    if (rosClientRef.current?.isConnected) {
      rosClientRef.current.publishCmdVel(0, 0);
    }

    // 3. Dừng quét tự hành Frontier Exploration trên Pi 5
    try {
      await fetch(`${PI5_API}/map/explore/stop`, { method: 'POST'});
    } catch (err) {
      console.warn('Lỗi dừng explore:', err);
    }

    // 4. Gửi tín hiệu dừng khẩn cấp / teleop stop tới Pi 5
    try {
      await fetch(`${PI5_API}/map/emergency_stop`, { method: 'POST'});
    } catch {
      fetch(`${PI5_API}/map/teleop`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json'},
        body: JSON.stringify({ command: 'stop'}),
      }).catch(() => null);
    }

    // 5. Gửi UDP stop động cơ trực tiếp qua Backend operations port 9999
    try {
      await fetch('/api/v1/operations/robot/control', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json'},
        body: JSON.stringify({
          command: 'stop',
          target_ip: PI5_IP,
          port: 9999,
        }),
      });
    } catch (err) {
      console.warn('Lỗi gửi lệnh dừng khẩn cấp tới động cơ:', err);
    }

    setTimeout(() => setNavNotification(''), 6000);
  };

  // ─── Frontier Exploration (SLAM Tu Hanh Quet Full Phong) ────────────────
  // Xe THAT tu quet: SLAM Toolbox + Nav2 + frontier explorer tren laptop (backend chay
  // start_wsl_slam.sh EXPLORE=1). KHONG dung bo tu quet cu tren Pi (/map/explore/start):
  // hai bo cung lai xe se tranh lenh motor.
  const handleStartExplore = async () => {
    if (isRos2RuntimeBusy) return;
    setIsRos2RuntimeBusy(true);
    setIsExploreModalOpen(false);
    setExploreError('');
    setNavNotification('Đang kiểm tra Pi rồi bật SLAM + Nav2 để robot tự quét map...');
    let failed = false;
    try {
      // Tat bo tu quet cu tren Pi neu dang chay (bo qua loi neu Pi khong co).
      await fetch(`${PI5_API}/map/explore/stop`, { method: 'POST', signal: AbortSignal.timeout(4000) })
        .catch(() => null);
      await ensurePiLidarReady({
        piApiBase: PI5_API,
        piIp: PI5_IP,
        fallbackMessage: 'Pi đã mở cổng nhưng RPLiDAR không phát dữ liệu scan.',
      });
      setGridData(new Array(200 * 200).fill(-1));
      setScanPoints([]);
      setHasLiveRosMap(false);
      // The Web offers to save after it receives a verified result.
      setNavNotification('Đã nhận dữ liệu LiDAR. Đang yêu cầu backend khởi động ROS 2 trong Ubuntu WSL…');
      pauseRosbridgeReconnect(rosClientRef.current);
      const result = await startRos2Explore('auto_explored_map', false, AbortSignal.timeout(15000)).catch((err) => {
        if (err.name === 'TimeoutError') {
          throw new Error('Backend chưa phản hồi yêu cầu tự quét sau 15 giây. Kiểm tra trạng thái ROS 2 trước khi thử lại.');
        }
        throw err;
      });
      exploreResultRef.current = null;
      setExploreResult(null);
      setExploreNeedsReview(false);
      setSaveFromExplore(false);
      setExploredCount(0);
      exploreStartedAtRef.current = Date.now();
      exploreSeenRef.current = false;
      setIsExploring(true);
      setNavNotification('Đang chờ ROS 2 kết nối. Robot sẽ kiểm tra cảm biến trước khi tự chạy…');
      await waitForRos2Runtime(['MAPPING', 'EXPLORING']);
      setMapMode('MAPPING');
      setIsMapLocked(false);
      resumeRosbridgeReconnect(rosClientRef.current);
      setNavNotification(
        result?.message
          || rc("The robot will DRIVE ITSELF after the sensor check and a 10-second countdown. Stand clear; press Stop Exploration / E-STOP to stop.")
      );
    } catch (err) {
      failed = true;
      exploreStartedAtRef.current = 0;
      setIsExploring(false);
      setNavNotification('');
      // Loi hien bang do, giu toi khi nguoi dung tat (toast thuong tu mat sau 10 s - de bo lo)
      setExploreError(rc("Could not enable autonomous scanning: {0}", [err.message]));
    } finally {
      if (rosClientRef.current && !rosClientRef.current.autoReconnect) {
        resumeRosbridgeReconnect(rosClientRef.current);
      }
      setIsRos2RuntimeBusy(false);
      if (!failed) setTimeout(() => setNavNotification(''), 10000);
    }
  };

  const handleStopExplore = async () => {
    exploreStartedAtRef.current = 0;
    setIsExploring(false);
    publishCmdVel(0, 0);
    try {
      await stopRos2Explore();
      exploreSeenRef.current = false;
      const previous = exploreResultRef.current;
      const result = previous?.state === 'INCOMPLETE' ? previous : { state: 'STOPPED' };
      exploreResultRef.current = result;
      setExploreResult(result);
      setExploreNeedsReview(true);
      await fetch(`${PI5_API}/map/explore/stop`, { method: 'POST' }).catch(() => null);
      setNavNotification(rc("Automatic scanning stopped. The robot is stationary. SLAM is still running: you can save the map or keep driving manually."));
      return true;
    } catch (err) {
      setNavNotification(rc("Could not stop exploration: {0}. Press E-STOP if the robot is still moving!", [err.message]));
      return false;
    } finally {
      setTimeout(() => setNavNotification(''), 6000);
    }
  };

  // Explorer paused (BLOCKED: stuck / frontiers it cannot reach) keeps running, so the
  // auto "scan finished -> save" dialog never opens. Let the operator keep what was scanned.
  const handleStopAndSaveExplore = async () => {
    if (!await handleStopExplore()) return;
    setMapMode('MAPPING');
    setIsMapLocked(false);
    setSaveMapName(`${defaultMapName()}_nhap`);
    setSaveFromExplore(true);
    setIsSaveMapModalOpen(true);
  };

  // ─── Workflow Manager ────────────────────────────────────────────────
  const loadWorkflows = async () => {
    try {
      const res = await fetch(`${PI5_API.replace('map', 'workflow')}/list`.replace('/map/list', '').replace(/\/map$/, '') + '/../workflow/list');
      // Simplified direct URL:
      const res2 = await fetch(`http://${PI5_IP}:8000/api/v1/workflow/list`);
      if (res2.ok) {
        const data = await res2.json();
        setWorkflowList(data.workflows || []);
      }
    } catch (err) {
      console.warn('Lỗi tải workflow:', err);
    }
  };

  const handleOpenWorkflowModal = async () => {
    setIsWorkflowModalOpen(true);
    await loadWorkflows();
  };

  const handleSaveWorkflow = async () => {
    try {
      const res = await fetch(`http://${PI5_IP}:8000/api/v1/workflow/create`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json'},
        body: JSON.stringify(newWorkflow),
      });
      const data = await res.json();
      setNavNotification(rc("Workflow \"{0}\" saved (ID: {1})", [newWorkflow.name, data.id]));
      await loadWorkflows();
    } catch (err) {
      setNavNotification(rc("Could not save workflow: {0}", [err.message]));
    }
    setTimeout(() => setNavNotification(''), 4000);
  };

  const handleExecuteWorkflow = async (wid) => {
    try {
      const res = await fetch(`http://${PI5_IP}:8000/api/v1/workflow/execute/${wid}`, { method: 'POST'});
      const data = await res.json();
      setIsWorkflowRunning(true);
      setNavNotification(`▶️ ${data.message}`);
      setIsWorkflowModalOpen(false);
    } catch (err) {
      setNavNotification(rc("Execution error: {0}", [err.message]));
    }
    setTimeout(() => setNavNotification(''), 4000);
  };

  const handleStopWorkflow = async () => {
    try {
      await fetch(`http://${PI5_IP}:8000/api/v1/workflow/stop`, { method: 'POST'});
      setIsWorkflowRunning(false);
      setNavNotification(rc("Workflow stopped."));
    } catch (err) {
      setNavNotification(`${err.message}`);
    }
    setTimeout(() => setNavNotification(''), 3000);
  };

  const handleDeleteWorkflow = async (wid) => {
    if (!(await askDialog(rc("Delete workflow \"{0}\"?", [wid]), { tone: 'delete' }))) return;
    try {
      await fetch(`http://${PI5_IP}:8000/api/v1/workflow/${wid}`, { method: 'DELETE'});
      await loadWorkflows();
    } catch (err) {
      console.warn('Lỗi xóa workflow:', err);
    }
  };

  // ─── Overlay Map ─────────────────────────────────────────────────────
  const handleLoadOverlay = async () => {
    try {
      const res = await fetch(`${PI5_API}/map/overlay/load`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json'},
        body: JSON.stringify({ map_name: overlayMapName }),
      });
      const data = await res.json();
      if (data.status === 'SUCCESS') {
        setOverlayActive(true);
        setOverlayWaypoints(data.waypoints || []);
        setNavNotification(rc("Overlay map \"{0}\" loaded", [overlayMapName]));
        setIsOverlayModalOpen(false);
      } else {
        setNavNotification(`${data.message}`);
      }
    } catch (err) {
      setNavNotification(rc("Error: {0}", [err.message]));
    }
    setTimeout(() => setNavNotification(''), 4000);
  };

  const handleDisableOverlay = async () => {
    try {
      await fetch(`${PI5_API}/map/overlay/disable`, { method: 'POST'});
      setOverlayActive(false);
      setOverlayWaypoints([]);
      setNavNotification(rc("Overlay map disabled"));
    } catch (err) {
      setNavNotification(`${err.message}`);
    }
    setTimeout(() => setNavNotification(''), 3000);
  };

  const handleGenerateOverlayTemplate = async () => {
    try {
      const res = await fetch(`${PI5_API}/map/overlay/template?name=${overlayMapName}`);
      const data = await res.json();
      setNavNotification(`${data.message}`);
    } catch (err) {
      setNavNotification(`${err.message}`);
    }
    setTimeout(() => setNavNotification(''), 4000);
  };

  const switchView = (view) => {
    if (view === activeView) return;
    if (activeTeleopCmdRef.current) stopTeleop();
    setActiveView(view);
  };

  const isRealHardwareActive = telemetry.source === 'REAL_RPLIDAR_HARDWARE';

  return (
    <div className="robot-control-page w-full h-full flex flex-col overflow-hidden font-sans select-none" style={{ background: '#F2EFE9', color: '#262626' }}>
      <header className="robot-page-heading">
        <div className="min-w-0">
          <h2 className="text-sm sm:text-base font-bold tracking-tight leading-tight truncate" style={{ color: '#262626' }}>
            {rc('Robot Control')}
          </h2>
          <p className="text-[10px] sm:text-[11px] font-normal truncate mt-0.5" style={{ color: '#8C8C8C' }}>
            {rc('Control & SLAM')} · {rc('Live Camera')}
          </p>
        </div>
      </header>
      {/* Status Banner — Dedicated ROS 2 Connection */}
      <div
        className="robot-status-bar w-full border-b px-5 py-2 flex items-center justify-between text-xs font-mono"
        style={{ background: '#E9E5DC', borderColor: '#BFBFBD', color: '#8C8C8C' }}
      >
        <div className="flex items-center gap-3">
          <span
            className="font-bold px-2.5 py-1 rounded-md border text-[10px] flex items-center gap-1.5"
            style={
              isWsConnected
                ? { background: '#262626', color: '#F2EFE9', borderColor: '#262626' }
                : { background: '#F2EFE9', color: '#8C8C8C', borderColor: '#BFBFBD' }
            }
          >
            <span>
              {isWsConnected
                ? `ROSBRIDGE ONLINE — ${rosbridgeUrl}`
                : `ROSBRIDGE OFFLINE — ${rosbridgeUrl}`}
            </span>
          </span>

          {isWsConnected && (
            <span
              className="text-[10px] px-2 py-0.5 rounded border font-bold hidden sm:inline-block"
              style={
                lidarLive
                  ? { backgroundColor: '#262626', color: '#F2EFE9', borderColor: '#262626' }
                  : { backgroundColor: '#FFFFFF', color: '#8C8C8C', borderColor: '#BFBFBD' }
              }
            >
              {lidarLive ? `LIDAR LIVE: ${scanPoints.length} PTS` : rc('LIDAR: NO SCAN')}
            </span>
          )}

          {isWsConnected && (
            <span
              className="text-[10px] px-2 py-0.5 rounded border font-bold hidden sm:inline-block"
              style={
                odometryMotionSeen
                  ? { backgroundColor: '#262626', color: '#F2EFE9', borderColor: '#262626' }
                  : { backgroundColor: '#FFFFFF', color: '#8C8C8C', borderColor: '#BFBFBD' }
              }
            >
              {odometryMotionSeen ? rc('ODOM: MOTION DETECTED') : rc('ODOM: STATIONARY')}
            </span>
          )}

          <span style={{ color: '#8C8C8C' }}>
            MAP {hasLiveRosMap ? 'LIVE' : rc('NOT LIVE')}:{' '}
            <strong style={{ color: '#262626' }}>
              {mapStats.known} {rc('cells')}
            </strong>
          </span>
        </div>

        <div className="flex items-center gap-2 relative" ref={menuDropdownRef}>
          {/* Nút Khóa Bản Đồ Gốc (Freeze / Lock Base Map) */}
          <button
            type="button"
            onClick={handleToggleLockMap}
            className="px-2.5 py-1 text-[11px] font-semibold rounded-md border flex items-center gap-1.5 transition-all cursor-pointer"
            style={
              isMapLocked
                ? { backgroundColor: '#262626', color: '#F2EFE9', borderColor: '#262626' }
                : { backgroundColor: '#FFFFFF', color: '#262626', borderColor: '#BFBFBD' }
            }
            title={
              mapMode === 'NAVIGATION'
                ? rc('Navigation uses the saved static map. LaserScan is used for localization and obstacle avoidance.')
                : isMapLocked
                ? rc('The base map is locked and new scans are paused. Click to resume scanning.')
                : rc('Lock the base map to prevent SLAM from adding duplicate walls while moving.')
            }
          >
            {isMapLocked ? <Lock className="w-3 h-3" /> : <Unlock className="w-3 h-3" />}
            <span>
              {mapMode === 'NAVIGATION'
                ? rc('NAVIGATION · STATIC MAP')
                : isMapLocked
                ? rc('MAPPING PAUSED')
                : rc('MAPPING · SCANNING')}
            </span>
          </button>

          {/* Nút Dừng Khẩn Cấp (E-STOP) nhanh trên thanh công cụ */}
          <button
            type="button"
            onClick={handleEmergencyStop}
            className="px-3 py-1 text-[11px] font-bold rounded-md border flex items-center gap-1.5 transition-all cursor-pointer hover:opacity-90"
            style={{ backgroundColor: '#262626', color: '#F2EFE9', borderColor: '#262626' }}
            title={rc('EMERGENCY STOP: stop all wheel motion and autonomous navigation immediately')}
          >
            <span>E-STOP</span>
          </button>

          {/* Icon Menu Dropdown gom toàn bộ các lệnh thao tác bản đồ & robot */}
          <button
            type="button"
            onClick={() => setIsMenuDropdownOpen((prev) => !prev)}
            className="px-2.5 py-1 text-[11px] font-semibold rounded-md border flex items-center gap-1.5 transition-all cursor-pointer hover:bg-[#F2EFE9]"
            style={{ background: '#FFFFFF', borderColor: '#BFBFBD', color: '#262626' }}
            title={rc('Robot commands and map actions')}
          >
            <Menu className="w-3.5 h-3.5" />
            <span>{rc('COMMANDS')}</span>
            <ChevronDown className={`w-3.5 h-3.5 transition-transform duration-200 ${isMenuDropdownOpen ? 'rotate-180' : ''}`} />
          </button>

          {/* Floating Dropdown Menu Panel */}
          {isMenuDropdownOpen && (
            <div
              className="absolute right-0 top-full mt-1.5 w-64 rounded-xl border shadow-xl py-1.5 z-50 flex flex-col font-sans"
              style={{ background: '#FFFFFF', borderColor: '#BFBFBD' }}
            >
              <button
                type="button"
                disabled={isRos2RuntimeBusy}
                onClick={() => {
                  handleStartMappingFromWeb();
                  setIsMenuDropdownOpen(false);
                }}
                className="w-full px-3 py-2 text-left text-xs font-semibold flex flex-col hover:bg-[#F2EFE9] disabled:opacity-50 transition-colors cursor-pointer"
                style={{ color: '#262626' }}
              >
                <span className="font-bold">{rc('1. Start Mapping')}</span>
                <span className="text-[10px] font-normal" style={{ color: '#8C8C8C' }}>
                  {rc('Start WSL2, SLAM Toolbox and Foxglove')}
                </span>
              </button>

              <button
                type="button"
                disabled={isRos2RuntimeBusy}
                onClick={() => {
                  handleStartNavigationFromWeb();
                  setIsMenuDropdownOpen(false);
                }}
                className="w-full px-3 py-2 text-left text-xs font-semibold flex flex-col hover:bg-[#F2EFE9] disabled:opacity-50 transition-colors cursor-pointer"
                style={{ color: '#262626' }}
              >
                <span className="font-bold">{rc('3. Start Navigation')}</span>
                <span className="text-[10px] font-normal" style={{ color: '#8C8C8C' }}>
                  {rc('Load static map:')} {selectedMapId || rc('not selected')}
                </span>
              </button>

              <div className="h-px my-1" style={{ backgroundColor: '#E9E5DC' }} />

              {/* Quét Full Phòng SLAM / Dừng Quét */}
              {isExploring ? (
                <button
                  type="button"
                  onClick={() => {
                    handleStopExplore();
                    setIsMenuDropdownOpen(false);
                  }}
                  className="w-full px-3 py-2 text-left text-xs font-semibold flex flex-col hover:bg-[#F2EFE9] transition-colors cursor-pointer"
                  style={{ color: '#262626' }}
                >
                  <span className="font-bold">{rc('Stop Exploration')}</span>
                  <span className="text-[10px] font-normal" style={{ color: '#8C8C8C' }}>
                    {rc('The robot is exploring (SLAM + Nav2) · click to stop')}
                  </span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setIsExploreModalOpen(true);
                    setIsMenuDropdownOpen(false);
                  }}
                  className="w-full px-3 py-2 text-left text-xs font-semibold flex flex-col hover:bg-[#F2EFE9] transition-colors cursor-pointer"
                  style={{ color: '#262626' }}
                >
                  <span className="font-bold">{rc('Scan Entire Room (SLAM)')}</span>
                  <span className="text-[10px] font-normal" style={{ color: '#8C8C8C' }}>
                    {rc('Autonomously navigate and scan the room')}
                  </span>
                </button>
              )}

              <div className="h-px my-1" style={{ backgroundColor: '#E9E5DC' }} />

              {/* Khóa Bản Đồ Gốc / Tiếp Tục Quét */}
              <button
                type="button"
                onClick={() => {
                  handleToggleLockMap();
                  setIsMenuDropdownOpen(false);
                }}
                className="w-full px-3 py-2 text-left text-xs font-semibold flex flex-col hover:bg-[#F2EFE9] transition-colors cursor-pointer"
                style={{ color: '#262626' }}
              >
                <span className="font-bold">{isMapLocked ? rc('Resume Mapping') : rc('Lock Base Map')}</span>
                <span className="text-[10px] font-normal" style={{ color: '#8C8C8C' }}>
                  {isMapLocked
                    ? rc('Resume scanning to extend the map')
                    : rc('Keep one fixed base map without duplicate walls')}
                </span>
              </button>

              <div className="h-px my-1" style={{ backgroundColor: '#E9E5DC' }} />

              {/* Lưu Bản Đồ */}
              <button
                type="button"
                onClick={() => {
                  handleOpenSaveMapModal();
                  setIsMenuDropdownOpen(false);
                }}
                className="w-full px-3 py-2 text-left text-xs font-semibold flex flex-col hover:bg-[#F2EFE9] transition-colors cursor-pointer"
                style={{ color: '#262626' }}
              >
                <span className="font-bold">{rc('2. Save, Lock & Navigate')}</span>
                <span className="text-[10px] font-normal" style={{ color: '#8C8C8C' }}>
                  {rc('Save YAML/PGM, lock the map and start Navigation')}
                </span>
              </button>

              {/* Bản Đồ Đã Lưu */}
              <button
                type="button"
                onClick={() => {
                  handleOpenSavedMapsModal();
                  setIsMenuDropdownOpen(false);
                }}
                className="w-full px-3 py-2 text-left text-xs font-semibold flex flex-col hover:bg-[#F2EFE9] transition-colors cursor-pointer"
                style={{ color: '#262626' }}
              >
                <span className="font-bold">{rc('Saved Maps')}</span>
                <span className="text-[10px] font-normal" style={{ color: '#8C8C8C' }}>
                  {rc('Browse and load saved maps')}
                </span>
              </button>

              {/* Nạp nhanh bản đồ nếu có trong danh sách */}
              {savedMapsList.length > 0 && (
                <div className="px-3 py-1.5 border-y flex flex-col gap-1 text-[11px] my-1" style={{ backgroundColor: '#FAF9F6', borderColor: '#E9E5DC' }}>
                  <span className="text-[9px] font-bold uppercase tracking-wider" style={{ color: '#8C8C8C' }}>
                    {rc('Quick-load map:')}
                  </span>
                  <select
                    value={selectedMapId}
                    onChange={(e) => {
                      handleSelectMap(e.target.value);
                      setIsMenuDropdownOpen(false);
                    }}
                    className="w-full py-1 px-1.5 rounded border text-[11px] font-semibold bg-white outline-none cursor-pointer"
                    style={{ borderColor: '#BFBFBD', color: '#262626' }}
                  >
                    {savedMapsList.map((m) => (
                      <option key={m.map_id} value={m.map_id}>
                        {m.name || m.map_id} ({m.width}x{m.height})
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div className="h-px my-1" style={{ backgroundColor: '#E9E5DC' }} />

              {/* Xóa Bản Đồ (Reset) */}
              <button
                type="button"
                onClick={() => {
                  handleResetGridMap();
                  setIsMenuDropdownOpen(false);
                }}
                className="w-full px-3 py-2 text-left text-xs font-semibold flex flex-col hover:bg-[#F2EFE9] transition-colors cursor-pointer"
                style={{ color: '#262626' }}
              >
                <span className="font-bold">{rc('Reset Map')}</span>
                <span className="text-[10px] font-normal" style={{ color: '#8C8C8C' }}>
                  {rc('Clear the SLAM grid and return the robot to (0,0)')}
                </span>
              </button>

              {/* Kết Nối Lại */}
              <button
                type="button"
                onClick={() => {
                  handleReconnect();
                  setIsMenuDropdownOpen(false);
                }}
                className="w-full px-3 py-2 text-left text-xs font-semibold flex flex-col hover:bg-[#F2EFE9] transition-colors cursor-pointer"
                style={{ color: '#262626' }}
              >
                <span className="font-bold">{rc('Reconnect')}</span>
                <span className="text-[10px] font-normal" style={{ color: '#8C8C8C' }}>
                  {rc('Reconnect to Rosbridge')}
                </span>
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Loi bat tu quet */}
      {exploreError && (
        <div
          role="alert"
          className="absolute top-14 left-1/2 -translate-x-1/2 z-50 max-w-xl px-4 py-2.5 rounded-lg shadow-lg border flex items-start gap-2 text-xs font-bold pointer-events-auto"
          style={{ background: '#262626', borderColor: '#BFBFBD', color: '#F2EFE9' }}
        >
          <span className="leading-relaxed">{exploreError}</span>
          <button onClick={() => setExploreError('')} className="ml-2 opacity-70 hover:opacity-100 font-bold text-xs cursor-pointer">✕</button>
        </div>
      )}

      {/* Floating Toast Notification */}
      {navNotification && !exploreError && (
        <div
          className="absolute top-14 left-1/2 -translate-x-1/2 z-50 px-4 py-2 rounded-lg shadow-md border flex items-center gap-2 text-xs font-semibold pointer-events-auto"
          style={{ background: '#262626', borderColor: '#BFBFBD', color: '#F2EFE9' }}
        >
          <span>{navNotification}</span>
          <button onClick={() => setNavNotification('')} className="ml-2 opacity-70 hover:opacity-100 font-bold text-xs cursor-pointer">✕</button>
        </div>
      )}

      <div className="robot-view-tabs" role="tablist" aria-label="Robot Control">
        <button type="button" role="tab" id="robot-slam-tab" aria-selected={activeView === 'slam'} aria-controls="robot-slam-panel" onClick={() => switchView('slam')}>
          {rc('Control & SLAM')}
        </button>
        <button type="button" role="tab" id="robot-camera-tab" aria-selected={activeView === 'camera'} aria-controls="robot-camera-panel" onClick={() => switchView('camera')}>
          {rc('Live Camera')}
        </button>
      </div>

      <AdminCameraTab
        currentUser={currentUser}
        active={activeView === 'camera'}
        telemetry={telemetry}
        emergencyStopVersion={emergencyStopVersion}
        renderWorkspace={({ cameraView, cameraControls, cameraExtras, activeMotion }) => (
          <main className="robot-workspace">
            <div className="robot-workspace-main">
              <section id="robot-slam-panel" role="tabpanel" aria-labelledby="robot-slam-tab" hidden={activeView !== 'slam'} className="robot-slam-view">
                {/* SLAM Workflow Bar (Monochrome, no icons) */}
                <div
                  className="shrink-0 rounded-xl border bg-white px-3 py-2 flex items-center gap-2 text-[11px]"
                  style={{ borderColor: '#BFBFBD' }}
                >
                  <button
                    type="button"
                    disabled={isRos2RuntimeBusy}
                    onClick={handleStartMappingFromWeb}
                    className="px-3 py-1.5 rounded-lg border font-semibold disabled:opacity-50 cursor-pointer transition-colors hover:bg-[#E9E5DC]"
                    style={
                      mapMode === 'MAPPING'
                        ? { backgroundColor: '#262626', color: '#F2EFE9', borderColor: '#262626' }
                        : { backgroundColor: '#F2EFE9', color: '#262626', borderColor: '#BFBFBD' }
                    }
                  >
                    {rc('1. SCAN MAP')}
                  </button>

                  <button
                    type="button"
                    disabled={isRos2RuntimeBusy}
                    onClick={handleOpenSaveMapModal}
                    className="px-3 py-1.5 rounded-lg border font-semibold disabled:opacity-40 cursor-pointer transition-colors hover:bg-[#E9E5DC]"
                    style={{ backgroundColor: '#FFFFFF', color: '#262626', borderColor: '#BFBFBD' }}
                    title={rc('Save the current map and switch to Navigation')}
                  >
                    {rc('2. SAVE TO SUPABASE')}
                  </button>

                  <select
                    value={selectedMapId}
                    onChange={(e) => setSelectedMapId(e.target.value)}
                    className="min-w-0 flex-1 px-2.5 py-1.5 rounded-lg border font-semibold outline-none cursor-pointer"
                    style={{ backgroundColor: '#FAF9F6', borderColor: '#BFBFBD', color: '#262626' }}
                    title={rc('Map for Navigation')}
                  >
                    {savedMapsList.length === 0 && <option value={DEFAULT_PHYSICAL_MAP_ID}>{DEFAULT_PHYSICAL_MAP_ID}</option>}
                    {savedMapsList.map((mapItem) => (
                      <option key={mapItem.map_id || mapItem.name} value={mapItem.map_id || mapItem.name}>
                        {mapItem.name || mapItem.map_id}
                      </option>
                    ))}
                  </select>

                  <button
                    type="button"
                    disabled={isRos2RuntimeBusy}
                    onClick={() => handleStartNavigationFromWeb()}
                    className="px-3 py-1.5 rounded-lg border font-semibold disabled:opacity-50 cursor-pointer transition-colors hover:bg-[#E9E5DC]"
                    style={
                      mapMode === 'NAVIGATION'
                        ? { backgroundColor: '#262626', color: '#F2EFE9', borderColor: '#262626' }
                        : { backgroundColor: '#F2EFE9', color: '#262626', borderColor: '#BFBFBD' }
                    }
                  >
                    3. NAVIGATION
                  </button>

                  {isRos2RuntimeBusy && <RefreshCw className="w-4 h-4 animate-spin shrink-0" style={{ color: '#262626' }} />}
                </div>

                {mapMode === 'MAPPING' && lidarLive && !odometryMotionSeen && (
                  <div
                    className="shrink-0 rounded-lg border px-3 py-2 text-[11px] font-medium"
                    style={{ backgroundColor: '#FFFFFF', borderColor: '#BFBFBD', color: '#262626' }}
                  >
                    {rc('LiDAR is scanning while stationary. Encoders must report motion to extend the map. If the robot has moved and this message remains, stop scanning and check encoders/odometry before saving.')}
                  </div>
                )}

                <div className="w-full flex-1 relative overflow-hidden">
                  <FoxgloveWebViewer
                    activeMapName={selectedMapId}
                    isRuntimeBusy={isRos2RuntimeBusy}
                    onStartMapping={handleStartMappingFromWeb}
                    onStartNavigation={() => handleStartNavigationFromWeb()}
                  />
                  {/* Floating Status HUD khi dang tu hanh quet full phong */}
                  {isExploring && (
                    <div className="absolute top-3 left-1/2 -translate-x-1/2 z-20 flex items-center gap-2.5 px-4 py-2 bg-[#1C1C1C] border border-[#404040] rounded-full shadow-2xl text-[#F2EFE9] text-xs font-semibold pointer-events-auto">
                      <span className="w-2 h-2 rounded-full bg-[#F2EFE9] animate-pulse shrink-0" />
                      <span className="font-mono font-bold">{rc('AUTONOMOUS SLAM:')}</span>
                      <span>
                        {exploreResult?.state === 'BLOCKED'
                          ? exploreResult.message
                          : rc('The robot is scanning the entire room...')}
                      </span>
                      {exploredCount > 0 && (
                        <span className="px-2 py-0.5 rounded-full bg-[#262626] border border-[#404040] text-[10px] font-mono">
                          {exploredCount} {rc('locations')}
                        </span>
                      )}
                      {exploreResult?.state === 'BLOCKED' && (
                        <button
                          type="button"
                          onClick={handleStopAndSaveExplore}
                          className="ml-1.5 px-3 py-1 rounded-full border border-[#F2EFE9] hover:bg-[#404040] text-[#F2EFE9] font-bold text-[11px] cursor-pointer transition-colors"
                          title={rc('Stop scanning and save the map scanned so far')}
                        >
                          {rc('Stop & save map')}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={handleEmergencyStop}
                        className="ml-1.5 px-3 py-1 rounded-full bg-[#F2EFE9] hover:bg-white text-[#262626] font-bold text-[11px] cursor-pointer transition-colors"
                        title={rc('Stop all autonomous navigation and motors immediately')}
                      >
                        {rc('Emergency Stop')}
                      </button>
                    </div>
                  )}
                  {!isExploring && exploreNeedsReview && mapMode === 'MAPPING' && (
                    <div role="status" className="absolute top-3 left-1/2 -translate-x-1/2 z-20 w-[calc(100%_-_1.5rem)] max-w-md rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-950 shadow-md">
                      <p className="font-bold">{rc('Automatic scanning stopped before completion')}</p>
                      {exploreResult?.state === 'INCOMPLETE' && exploreResult.message && <p className="mt-1">{exploreResult.message}</p>}
                      <p className="mt-1">{rc('The live map is still available. Use manual driving to scan more.')}</p>
                      <button type="button" onClick={handleOpenSaveMapModal} className="mt-2 rounded-md border border-amber-400 bg-white px-2.5 py-1 font-semibold hover:bg-amber-100">
                        {rc('Save draft map')}
                      </button>
                    </div>
                  )}
                </div>
              </section>

              <section id="robot-camera-panel" role="tabpanel" aria-labelledby="robot-camera-tab" hidden={activeView !== 'camera'} className="robot-camera-panel">
                {cameraView}
                {cameraExtras}
              </section>
            </div>

            <aside className="robot-workspace-sidebar">
              {/* Card 1: Telemetry & Odometry */}
              <div className="robot-telemetry border rounded-xl p-3 flex flex-col gap-2" style={{ background: '#FFFFFF', borderColor: '#BFBFBD' }}>
                <div className="flex items-center justify-between border-b pb-1.5" style={{ borderColor: '#BFBFBD' }}>
                  <span className="text-[9px] font-bold tracking-widest uppercase" style={{ color: '#262626' }}>
                    {rc('Telemetry & Odometry')}
                  </span>
                  <span className="text-[8.5px] font-mono font-bold px-1.5 py-0.2 rounded border" style={{ color: '#8C8C8C' }}>
                    {telemetry.source}
                  </span>
                </div>

                {/* Position (X, Y, Yaw) & Speeds (Vx, Wz) */}
                <div className="grid grid-cols-5 gap-1 text-center font-mono">
                  <div className="p-1 rounded border">
                    <div className="text-[7.5px] font-bold font-sans">X</div>
                    <div className="text-[11px] font-black text-[#262626]">{telemetry.x}m</div>
                  </div>
                  <div className="p-1 rounded border">
                    <div className="text-[7.5px] font-bold font-sans">Y</div>
                    <div className="text-[11px] font-black text-[#262626]">{telemetry.y}m</div>
                  </div>
                  <div className="p-1 rounded border">
                    <div className="text-[7.5px] font-bold font-sans">YAW</div>
                    <div className="text-[11px] font-black text-[#262626]">{telemetry.yaw}°</div>
                  </div>
                  <div className="p-1 rounded border">
                    <div className="text-[7.5px] font-bold font-sans">Vx</div>
                    <div className="text-[10px] font-bold text-[#262626]">
                      {telemetry.linearVelocity} <span className="text-[7px]">m/s</span>
                    </div>
                  </div>
                  <div className="p-1 rounded border">
                    <div className="text-[7.5px] font-bold font-sans">Wz</div>
                    <div className="text-[10px] font-bold text-[#262626]">
                      {telemetry.angularVelocity} <span className="text-[7px]">r/s</span>
                    </div>
                  </div>
                </div>

                {/* Real-time LiDAR Obstacle Clearances */}
                <div className="p-1.5 rounded-lg border flex flex-col gap-1">
                  <div className="flex items-center justify-between text-[8.5px]">
                    <span className="font-bold uppercase font-sans" style={{ color: '#262626' }}>
                      {rc('Obstacle distance (LiDAR)')}
                    </span>
                    <span
                      className="font-bold px-1.5 py-0.5 rounded text-[8px] border"
                      style={
                        safetyInfo.front_cm && safetyInfo.front_cm < 35
                          ? { backgroundColor: '#262626', color: '#F2EFE9', borderColor: '#262626' }
                          : { backgroundColor: '#E9E5DC', color: '#262626', borderColor: '#BFBFBD' }
                      }
                    >
                      {safetyInfo.front_cm && safetyInfo.front_cm < 35 ? rc('DANGER (<35cm)') : rc('Safe')}
                    </span>
                  </div>
                  <div className="grid grid-cols-4 gap-1 text-[9px] text-center font-mono">
                    <div className="py-0.5 rounded border text-[#262626]">
                      <div className="text-[7px] font-sans">{rc('Front')}</div>
                      <div className="font-bold">{safetyInfo.front_cm !== null && safetyInfo.front_cm !== undefined ? `${safetyInfo.front_cm}cm` : '---'}</div>
                    </div>
                    <div className="py-0.5 rounded border text-[#262626]">
                      <div className="text-[7px] font-sans">{rc('Rear')}</div>
                      <div className="font-bold">{safetyInfo.rear_cm !== null && safetyInfo.rear_cm !== undefined ? `${safetyInfo.rear_cm}cm` : '---'}</div>
                    </div>
                    <div className="py-0.5 rounded border text-[#262626]">
                      <div className="text-[7px] font-sans">{rc('Left')}</div>
                      <div className="font-bold">{safetyInfo.left_cm !== null && safetyInfo.left_cm !== undefined ? `${safetyInfo.left_cm}cm` : '---'}</div>
                    </div>
                    <div className="py-0.5 rounded border text-[#262626]">
                      <div className="text-[7px] font-sans">{rc('Right')}</div>
                      <div className="font-bold">{safetyInfo.right_cm !== null && safetyInfo.right_cm !== undefined ? `${safetyInfo.right_cm}cm` : '---'}</div>
                    </div>
                  </div>
                </div>

                {/* Nguồn cấp Pi 5 */}
                <div className="p-1.5 rounded-lg border flex flex-col gap-1">
                  <div className="flex items-center justify-between text-[8.5px]">
                    <span
                      className="font-bold tracking-wider uppercase font-sans"
                      style={{ color: '#262626' }}
                      title={rc("Measured after Pi's USB-C input. A power bank maintains 5V until cutoff, so this reading cannot determine battery percentage.")}
                    >
                      {rc('Pi 5 Power (PMIC)')}
                    </span>
                    <span className={`font-bold px-1.5 py-0.5 rounded text-[8px] border border-[#BFBFBD] ${piPowerBadge.className}`}>
                      {rc(piPowerBadge.label)}
                    </span>
                  </div>
                  <div className="grid grid-cols-4 gap-1 text-[9px] text-center font-mono">
                    <div className="py-0.5 rounded border text-[#262626]">
                      <div className="text-[7px] font-sans">{rc('Input voltage')}</div>
                      <div className="font-bold">{formatPowerValue(piPower?.ext5v_v, 2, 'V')}</div>
                    </div>
                    <div
                      className="py-0.5 rounded border text-[#262626]"
                      title={rc('Total PMIC rails, excluding USB devices (LiDAR, ESP32, camera).')}
                    >
                      <div className="text-[7px] font-sans">{rc('Power')}</div>
                      <div className="font-bold">{formatPowerValue(piPower?.pmic_power_w, 2, 'W')}</div>
                    </div>
                    <div
                      className="py-0.5 rounded border text-[#262626]"
                      title={rc('PMIC power divided by input voltage. Actual current is higher due to USB devices.')}
                    >
                      <div className="text-[7px] font-sans">{rc('Current ≈')}</div>
                      <div className="font-bold">{formatPowerValue(piPower?.est_current_a, 2, 'A')}</div>
                    </div>
                    <div className="py-0.5 rounded border text-[#262626]">
                      <div className="text-[7px] font-sans">{rc('CPU temp')}</div>
                      <div className="font-bold">{formatPowerValue(piPower?.cpu_temp_c, 0, '°C')}</div>
                    </div>
                  </div>
                  {/* Pin dự phòng */}
                  <div className="flex items-center gap-2 pt-0.5">
                    <span
                      className="text-[8.5px] font-bold tracking-wider font-sans"
                      style={{ color: '#8C8C8C' }}
                      title={rc('Estimate: starting charge minus elapsed runtime divided by minutes per 1%. Use EDIT to enter the charge shown on the power bank.')}
                    >
                      {rc('Battery ≈')}
                    </span>
                    <div className="flex-1 h-2 rounded-full overflow-hidden" style={{ backgroundColor: '#E9E5DC' }}>
                      <div className={`h-full transition-all duration-300 ${piBatteryBarColor}`} style={{ width: `${piBatteryPercent ?? 0}%` }} />
                    </div>
                    <span className="text-[9px] font-mono font-bold text-[#262626]">
                      {piBatteryPercent !== null ? `${Math.round(piBatteryPercent)}%` : '---'}
                    </span>
                    <button
                      type="button"
                      onClick={() => setIsBatteryEditOpen((open) => !open)}
                      disabled={!piBattery?.available}
                      className="text-[7.5px] font-bold px-1.5 py-0.5 rounded border bg-white hover:bg-[#F2EFE9] disabled:opacity-40 font-sans"
                      style={{ borderColor: '#BFBFBD', color: '#262626' }}
                    >
                      {rc('EDIT')}
                    </button>
                  </div>
                  {piBattery?.available && (
                    <div className="text-[7.5px] leading-snug font-sans" style={{ color: '#8C8C8C' }}>
                      {rc('Powered for')} {formatDuration(piBattery.session_min, rc)} {rc('· remaining ~')} {formatDuration(piBattery.remaining_min, rc)}
                      {' · '}{piBattery.minutes_per_percent} {rc('min/1%')}{' '}
                      {piBattery.anchor_source === 'assumed' && rc(' · assumes a full battery at startup')}
                    </div>
                  )}
                  {isBatteryEditOpen && (
                    <div className="flex flex-wrap items-center gap-1 text-[8px] font-sans">
                      <span style={{ color: '#8C8C8C' }}>{rc('Power bank %')}</span>
                      <input
                        type="number"
                        min="0"
                        max="100"
                        step="1"
                        value={batteryInputPercent}
                        placeholder={piBatteryPercent !== null ? String(Math.round(piBatteryPercent)) : ''}
                        onChange={(e) => setBatteryInputPercent(e.target.value)}
                        className="w-12 px-1 py-0.5 rounded border bg-white font-mono text-[9px]"
                        style={{ borderColor: '#BFBFBD', color: '#262626' }}
                      />
                      <span style={{ color: '#8C8C8C' }}>{rc('min/1%')}</span>
                      <input
                        type="number"
                        min="0.5"
                        max="120"
                        step="0.5"
                        value={batteryInputRate}
                        placeholder={String(piBattery?.minutes_per_percent ?? '')}
                        onChange={(e) => setBatteryInputRate(e.target.value)}
                        className="w-12 px-1 py-0.5 rounded border bg-white font-mono text-[9px]"
                        style={{ borderColor: '#BFBFBD', color: '#262626' }}
                      />
                      <button
                        type="button"
                        onClick={handleSyncBattery}
                        disabled={isSyncingBattery}
                        className="px-1.5 py-0.5 rounded font-bold disabled:opacity-50"
                        style={{ backgroundColor: '#262626', color: '#F2EFE9' }}
                      >
                        {isSyncingBattery ? '...' : rc('SAVE')}
                      </button>
                    </div>
                  )}
                  {piPowerNotes.length > 0 && (
                    <div className="text-[7.5px] leading-snug font-sans" style={{ color: '#8C8C8C' }}>
                      {piPowerNotes.join(' · ')}
                    </div>
                  )}
                </div>
              </div>

              {/* Card 2: Unified Manual Control */}
              <section className="robot-manual-card robot-card">
                <div className="robot-card-heading">
                  <h2>{rc('Manual control')}</h2>
                  <span>
                    <i
                      className={`robot-status-dot ${
                        activeView === 'camera'
                          ? activeMotion !== 'stop'
                            ? 'is-online'
                            : ''
                          : Number(telemetry.linearVelocity) !== 0 || Number(telemetry.angularVelocity) !== 0
                          ? 'is-online'
                          : ''
                      }`}
                    />
                    {activeView === 'camera'
                      ? activeMotion === 'stop'
                        ? rc('Stopped')
                        : rc('Moving')
                      : Number(telemetry.linearVelocity) !== 0 || Number(telemetry.angularVelocity) !== 0
                      ? rc('Moving')
                      : rc('Stopped')}
                  </span>
                </div>
                {activeNavGoal && (
                  <div className="robot-nav-goal">
                    NAV GOAL · X: {activeNavGoal.x.toFixed(2)}m · Y: {activeNavGoal.y.toFixed(2)}m
                  </div>
                )}
                {activeView === 'camera' ? (
                  cameraControls
                ) : (
                  <RobotManualControls
                    speed={slamSpeed}
                    speedDraft={slamSpeedDraft}
                    onSpeedDraftChange={setSlamSpeedDraft}
                    onSpeedChange={handleSlamSpeedChange}
                    activeMotion={slamActiveMotion}
                    onMove={(key) => startTeleop({ w: 'forward', s: 'backward', a: 'left', d: 'right' }[key])}
                    onStop={stopTeleop}
                    stopOnLeave
                  />
                )}
                <button
                  type="button"
                  onClick={handleEmergencyStop}
                  className="mt-3.5 w-full py-2.5 text-[11px] font-bold rounded-xl transition-all active:scale-[0.98] cursor-pointer uppercase tracking-wider flex items-center justify-center gap-2 border hover:opacity-90"
                  style={{
                    backgroundColor: '#262626',
                    color: '#F2EFE9',
                    borderColor: '#262626',
                  }}
                  title={rc('EMERGENCY STOP: stop all wheel motion, mapping and autonomous navigation immediately')}
                >
                  <span>{rc('EMERGENCY STOP')}</span>
                </button>
              </section>

              {/* Card 3: 4-Wheel Encoder Telemetry (ESP32 JGA25-370) */}
              <details className="robot-encoders robot-card">
                <summary className="flex items-center justify-between text-[11px]">
                  <span className="font-bold tracking-wider uppercase font-sans">{rc('4-wheel encoders (ESP32)')}</span>
                  <span className="font-mono font-bold px-1 rounded border text-[7.5px]">CPR 330</span>
                </summary>
                <div className="grid grid-cols-2 gap-1 text-[8px] font-mono">
                  <div className="px-1.5 py-1 rounded border bg-[#FAF9F6] border-[#E9E5DC] flex justify-between items-center">
                    <span className="font-sans" style={{ color: '#8C8C8C' }}>{rc('M1 (Front left):')}</span>
                    <span className="font-bold text-[#262626]">{encoders.m1?.rpm || 0} RPM · {encoders.m1?.ticks || 0} tick</span>
                  </div>
                  <div className="px-1.5 py-1 rounded border bg-[#FAF9F6] border-[#E9E5DC] flex justify-between items-center">
                    <span className="font-sans" style={{ color: '#8C8C8C' }}>{rc('M3 (Front right):')}</span>
                    <span className="font-bold text-[#262626]">{encoders.m3?.rpm || 0} RPM · {encoders.m3?.ticks || 0} tick</span>
                  </div>
                  <div className="px-1.5 py-1 rounded border bg-[#FAF9F6] border-[#E9E5DC] flex justify-between items-center">
                    <span className="font-sans" style={{ color: '#8C8C8C' }}>{rc('M2 (Rear left):')}</span>
                    <span className="font-bold text-[#262626]">{encoders.m2?.rpm || 0} RPM · {encoders.m2?.ticks || 0} tick</span>
                  </div>
                  <div className="px-1.5 py-1 rounded border bg-[#FAF9F6] border-[#E9E5DC] flex justify-between items-center">
                    <span className="font-sans" style={{ color: '#8C8C8C' }}>{rc('M4 (Rear right):')}</span>
                    <span className="font-bold text-[#262626]">{encoders.m4?.rpm || 0} RPM · {encoders.m4?.ticks || 0} tick</span>
                  </div>
                </div>
              </details>
            </aside>
          </main>
        )}
      />

      {/* MODAL: Lưu Bản Đồ SLAM LiDAR */}
      {isSaveMapModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4">
          <div
            className="max-w-md w-full rounded-2xl border p-6 space-y-4 shadow-xl"
            style={{ backgroundColor: '#FFFFFF', borderColor: '#BFBFBD'}}
          >
            <div className="flex items-center justify-between border-b pb-3"style={{ borderColor: '#BFBFBD'}}>
              <div className="flex items-center gap-2">
                <Save className="w-4 h-4 text-blue-600"/>
                <h3 className="text-sm font-bold"style={{ color: '#262626'}}>
                  {rc(exploreNeedsReview && !pendingCloudMap ? 'Save draft map' : 'Save Map to Supabase')}
                </h3>
              </div>
              <button
                type="button"
                onClick={closeSaveMapModal}
                disabled={isSavingMap}
                className="text-stone-400 hover:text-stone-700 text-lg cursor-pointer"
              > {rc("×")} </button>
            </div>

            {/* Mo ra vi robot tu quet xong: bao ket qua truoc khi dat ten */}
            {saveFromExplore && (() => {
              const result = exploreNeedsReview && exploreResult?.state === 'BLOCKED' ? { state: 'STOPPED' } : exploreResult;
              const info = describeExploreResult(result);
              const tone = info.tone === 'success'
                ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                : info.tone === 'warning'
                ? 'border-amber-200 bg-amber-50 text-amber-800'
                : 'border-stone-200 bg-stone-50 text-stone-700';
              return (
                <div className={`p-3 rounded-lg border text-xs leading-relaxed ${tone}`}>
                  <span className="font-bold block mb-0.5">{info.title}</span>
                  {info.detail}
                  <span className="block mt-1 opacity-80">
                    {rc(exploreNeedsReview
                      ? 'The live map is still available. Use manual driving to scan more.'
                      : 'Name the map and save it, or cancel to keep mapping.')}
                  </span>
                </div>
              );
            })()}

            <form onSubmit={handleSaveMap} className="space-y-3">
              <div>
                <label className="block text-[11px] font-semibold mb-1"style={{ color: '#8C8C8C'}}> {rc("MAP NAME (UNIQUE IDENTIFIER)")} </label>
                <input
                  type="text"
                  required
                  value={saveMapName}
                  onChange={(e) => setSaveMapName(e.target.value)}
                  disabled={isSavingMap || Boolean(pendingCloudMap)}
                  placeholder="VD: tang_1_sanh, phong_hop_a, phong_lab..."
                  className="w-full px-3 py-2 rounded-lg text-xs border focus:outline-none font-mono"
                  style={{ backgroundColor: '#FFFFFF', borderColor: '#BFBFBD', color: '#262626'}}
                />
              </div>

              <div className="p-2.5 rounded-lg border border-emerald-200 bg-emerald-50 text-[11px] text-emerald-800 flex items-center gap-2">
                <Save className="w-4 h-4 text-emerald-600 shrink-0"/>
                <span>
                  {exploreNeedsReview && !pendingCloudMap
                    ? rc('Save the current scan as a draft and keep mapping.')
                    : rc('Navigation starts after Supabase confirms the upload.')}
                </span>
              </div>
              {cloudSaveError && <p role="alert" className="text-xs text-red-700">{cloudSaveError}</p>}

              <div className="flex justify-end gap-2 pt-3 border-t"style={{ borderColor: '#BFBFBD'}}>
                <button
                  type="button"
                  onClick={closeSaveMapModal}
                  disabled={isSavingMap}
                  className="px-4 py-2 rounded-lg text-xs font-semibold border cursor-pointer"
                  style={{ backgroundColor: '#FFFFFF', borderColor: '#BFBFBD', color: '#262626'}}
                > {rc("Cancel")} </button>
                <button
                  type="submit"
                  disabled={isSavingMap}
                  className="px-4 py-2 rounded-lg text-xs font-bold cursor-pointer flex items-center gap-1.5"
                  style={{ backgroundColor: '#262626', color: '#FFFFFF'}}
                >
                  <Save className="w-3.5 h-3.5"/>
                  <span>{rc(pendingCloudMap
                    ? (isSavingMap ? 'Uploading to Supabase…' : 'Retry Supabase upload')
                    : exploreNeedsReview
                    ? (isSavingMap ? 'Saving draft map...' : 'Save draft map')
                    : (isSavingMap ? 'Saving & syncing map...' : 'Save to Supabase & Start Navigation'))}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: Danh Sách Bản Đồ Đã Lưu */}
      {isSavedMapsModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4">
          <div
            className="max-w-2xl w-full rounded-2xl border p-6 space-y-4 shadow-xl max-h-[85vh] flex flex-col"
            style={{ backgroundColor: '#FFFFFF', borderColor: '#BFBFBD'}}
          >
            <div className="flex items-center justify-between border-b pb-3 shrink-0"style={{ borderColor: '#BFBFBD'}}>
              <div className="flex items-center gap-2">
                <FolderOpen className="w-4 h-4 text-amber-600"/>
                <h3 className="text-sm font-bold"style={{ color: '#262626'}}> {rc("Saved Maps on Robot")} </h3>
              </div>
              <button
                type="button"
                onClick={() => setIsSavedMapsModalOpen(false)}
                className="text-stone-400 hover:text-stone-700 text-lg cursor-pointer"
              > {rc("×")} </button>
            </div>

            {savedMapsAction && (
              <p role="status" className={`text-xs ${savedMapsAction.error ? 'text-red-700' : 'text-emerald-700'}`}>
                {savedMapsAction.text}
              </p>
            )}
            <div className="flex-1 overflow-y-auto space-y-2 pr-1">
              {savedMapsList.length === 0 ? (
                <div className="py-8 text-center text-xs text-stone-500 font-mono"> {rc("No saved maps yet.")} <br /> {rc("Scan the room and select \"SAVE MAP\" to save your first map.")} </div>
              ) : (
                savedMapsList.map((mapItem) => (
                  <div
                    key={mapItem.name}
                    className="p-3 rounded-xl border flex flex-wrap items-center justify-between gap-3 hover:bg-stone-50 transition-all"
                    style={{ borderColor: '#E3DFD5', backgroundColor: '#FAF8F5'}}
                  >
                    <div className="flex flex-col gap-0.5">
                      <div className="flex items-center gap-2">
                        <FileText className="w-3.5 h-3.5 text-stone-600"/>
                        <span className="font-bold text-xs text-stone-900 font-mono">{mapItem.name}</span>
                        {mapItem.cloud_version && (
                          <span className="text-[10px] font-semibold text-emerald-700">Supabase v{mapItem.cloud_version}</span>
                        )}
                      </div>
                      <div className="text-[10px] text-stone-500 font-mono">
                        {mapItem.created_at || rc("Time: N/A")} • {mapItem.width}x{mapItem.height} ({mapItem.resolution}m/px)
                      </div>
                      {mapItem.statistics && (
                        <div className="text-[10px] text-stone-600"> {rc("Obstacles:")} <strong>{mapItem.statistics.occupied_cells}</strong> {rc("cells | Free:")} <strong>{mapItem.statistics.free_cells}</strong> {rc("cells")} </div>
                      )}
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => triggerMapDownload(mapItem.name)}
                        className="px-2.5 py-1 text-[11px] font-bold rounded-lg border bg-blue-50 hover:bg-blue-100 text-blue-700 border-blue-300 cursor-pointer shadow-xs flex items-center gap-1 transition-all"
                        title={rc("Download map package (.zip containing .yaml + .pgm) to Downloads")}
                      >
                        <Download className="w-3 h-3 text-blue-600"/>
                        <span> {rc("Download")} </span>
                      </button>
                      <button
                        onClick={() => handleLoadSavedMap(mapItem)}
                        className="px-2.5 py-1 text-[11px] font-bold rounded-lg border bg-white hover:bg-stone-100 text-stone-800 cursor-pointer shadow-xs"
                        style={{ borderColor: '#BFBFBD'}}
                        title={rc("Load this map into SLAM")}
                      > {rc("Load Map")} </button>
                      {mapItem.can_publish && (
                        <button
                          type="button"
                          disabled={Boolean(publishingSavedMap || deletingSavedMap)}
                          onClick={() => handlePublishSavedMap(mapItem)}
                          className="rounded-lg border border-stone-300 px-2 py-1 text-[11px] font-semibold text-stone-700 hover:bg-stone-50 disabled:opacity-50"
                        >{rc(publishingSavedMap === mapItem.local_map_id ? 'Uploading to Supabase…' : 'Upload to Supabase')}</button>
                      )}
                      <button
                        type="button"
                        disabled={Boolean(deletingSavedMap || publishingSavedMap) || mapItem.pi_in_use || isDefaultPhysicalMap(mapItem.local_map_id || mapItem.name)}
                        onClick={() => handleDeleteSavedMap(mapItem)}
                        className="flex items-center gap-1 rounded-lg border border-red-200 px-2 py-1 text-[11px] font-semibold text-red-700 hover:bg-red-50 disabled:cursor-not-allowed disabled:opacity-50"
                        title={mapItem.pi_in_use ? rc('Map in use') : rc('Delete this map')}
                      >
                        <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                        {deletingSavedMap === mapItem.name ? rc('Deleting map…') : rc('Delete this map')}
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>

            <div className="flex justify-end pt-3 border-t shrink-0"style={{ borderColor: '#BFBFBD'}}>
              <button
                type="button"
                onClick={() => setIsSavedMapsModalOpen(false)}
                className="px-4 py-2 rounded-lg text-xs font-semibold border cursor-pointer"
                style={{ backgroundColor: '#FFFFFF', borderColor: '#BFBFBD', color: '#262626'}}
              > {rc("Close")} </button>
            </div>
          </div>
        </div>
      )}

      {/* Frontier Exploration Modal */}
      {isExploreModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs">
          <div
            className="w-full max-w-md rounded-xl shadow-2xl p-6 flex flex-col gap-4 border"
            style={{ backgroundColor: '#FAF8F5', borderColor: '#BFBFBD'}}
          >
            <div className="flex items-center justify-between pb-3 border-b"style={{ borderColor: '#BFBFBD'}}>
              <div className="flex items-center gap-2">
                <Sparkles className="w-5 h-5 text-emerald-600"/>
                <h3 className="text-base font-bold text-stone-900"> {rc("Scan Entire Room (Autonomous SLAM)")} </h3>
              </div>
              <button
                type="button"
                onClick={() => setIsExploreModalOpen(false)}
                className="text-stone-400 hover:text-stone-600 font-bold text-lg cursor-pointer px-2"
              >
                ✕
              </button>
            </div>

            <div className="text-xs text-stone-600 space-y-2.5">
              <p> {rc("The robot combines")} <strong>ROS 2 SLAM Toolbox</strong> {rc("with the algorithm")} <strong>Frontier Exploration</strong>:
              </p>
              <ul className="list-disc pl-5 space-y-1 text-stone-700">
                <li> {rc("Automatically identify reachable frontiers of unexplored space.")} </li>
                <li> {rc("Navigate to room corners and corridors to extend the map.")} </li>
                <li> {rc("Avoid obstacles in real time using 360° LiDAR A1 and ultrasonic sensors.")} </li>
                <li> {rc("Extend the live SLAM map in Foxglove until the room is covered.")} </li>
              </ul>
              <div className="p-3 bg-amber-50 border border-amber-200 rounded-lg text-amber-800 text-[11px]"> {rc("Ensure the floor has no steep steps or holes. You can select \"STOP EXPLORATION\" at any time.")} </div>
            </div>

            <div className="p-3 rounded-lg border border-emerald-200 bg-emerald-50 text-[11px] text-emerald-800 flex items-start gap-2">
              <Save className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5"/>
              <span> {rc("No need to name the map first: when the robot finishes scanning (or is stopped), the web app reports the result and opens the")}
                <strong> {rc("Save map")}</strong> {rc("panel so you can name and save it.")}
              </span>
            </div>

            <div className="flex justify-end gap-2 pt-3 border-t"style={{ borderColor: '#BFBFBD'}}>
              <button
                type="button"
                onClick={() => setIsExploreModalOpen(false)}
                className="px-4 py-2 rounded-lg text-xs font-semibold border cursor-pointer bg-white text-stone-700 hover:bg-stone-100"
                style={{ borderColor: '#BFBFBD'}}
              > {rc("Cancel")} </button>
              <button
                type="button"
                onClick={handleStartExplore}
                className="px-4 py-2 rounded-lg text-xs font-semibold cursor-pointer bg-emerald-600 hover:bg-emerald-700 text-white flex items-center gap-1.5 shadow-sm"
              >
                <Sparkles className="w-3.5 h-3.5"/>
                <span> {rc("Start Full Room Scan")} </span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Workflow Manager Modal */}
      {isWorkflowModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs">
          <div
            className="w-full max-w-3xl max-h-[85vh] rounded-xl shadow-2xl p-6 flex flex-col gap-4 border"
            style={{ backgroundColor: '#FAF8F5', borderColor: '#BFBFBD'}}
          >
            <div className="flex items-center justify-between pb-3 border-b shrink-0"style={{ borderColor: '#BFBFBD'}}>
              <div className="flex items-center gap-2">
                <Layers className="w-5 h-5 text-purple-600"/>
                <h3 className="text-base font-bold text-stone-900"> {rc("Automatic Workflow Manager")} </h3>
              </div>
              <button
                type="button"
                onClick={() => setIsWorkflowModalOpen(false)}
                className="text-stone-400 hover:text-stone-600 font-bold text-lg cursor-pointer px-2"
              >
                ✕
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 flex-1 overflow-y-auto">
              {/* Column 1: Saved Workflows */}
              <div className="flex flex-col gap-2 border-r pr-3"style={{ borderColor: '#E5E4E2'}}>
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-stone-700 uppercase tracking-wide"> {rc("Saved workflows (")} {workflowList.length})</span>
                  <button
                    onClick={loadWorkflows}
                    className="text-[11px] text-purple-600 hover:underline flex items-center gap-1"
                  >
                    <RefreshCw className="w-3 h-3"/> {rc("Refresh")} </button>
                </div>

                <div className="space-y-2 overflow-y-auto max-h-[360px] pr-1">
                  {workflowList.length === 0 ? (
                    <div className="text-xs text-stone-400 italic text-center py-8"> {rc("No workflows yet")} </div>
                  ) : (
                    workflowList.map((wf) => (
                      <div
                        key={wf.id}
                        className="p-3 bg-white rounded-lg border flex flex-col gap-2 shadow-xs"
                        style={{ borderColor: '#BFBFBD'}}
                      >
                        <div className="flex items-start justify-between">
                          <div>
                            <div className="text-xs font-bold text-stone-800">{wf.name}</div>
                            {wf.description && <div className="text-[10px] text-stone-500">{wf.description}</div>}
                            <div className="text-[10px] text-purple-600 font-semibold mt-0.5">
                              {wf.steps?.length || 0} {rc("steps")} </div>
                          </div>
                          <div className="flex items-center gap-1">
                            <button
                              onClick={() => handleExecuteWorkflow(wf.id)}
                              className="px-2 py-1 bg-purple-600 hover:bg-purple-700 text-white rounded text-[10px] font-bold cursor-pointer"
                              title={rc("Run workflow")}
                            > {rc("▶ Run")} </button>
                            <button
                              onClick={() => handleDeleteWorkflow(wf.id)}
                              className="p-1 text-red-500 hover:text-red-700 rounded text-[10px] cursor-pointer"
                              title={rc("Delete workflow")}
                            >
                              <Trash2 className="w-3.5 h-3.5"/>
                            </button>
                          </div>
                        </div>

                        {/* Steps preview */}
                        <div className="text-[10px] text-stone-500 bg-stone-50 rounded p-1.5 space-y-0.5">
                          {wf.steps?.map((st, i) => (
                            <div key={i} className="truncate">
                              {i + 1}. <span className="font-semibold text-stone-700">{st.action}</span> - {st.name} {st.x !== undefined && `(${st.x}, ${st.y})`}
                            </div>
                          ))}
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>

              {/* Column 2: New Workflow Editor */}
              <div className="flex flex-col gap-2">
                <span className="text-xs font-bold text-stone-700 uppercase tracking-wide"> {rc("Create Workflow")} </span>

                <div className="space-y-2">
                  <div>
                    <label className="block text-[11px] font-semibold text-stone-600"> {rc("Workflow name")} </label>
                    <input
                      type="text"
                      value={newWorkflow.name}
                      onChange={(e) => setNewWorkflow({ ...newWorkflow, name: e.target.value })}
                      className="w-full px-2.5 py-1.5 rounded border text-xs bg-white text-stone-800"
                      style={{ borderColor: '#BFBFBD'}}
                      placeholder={rc("E.g. Main lobby patrol")}
                    />
                  </div>

                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <label className="text-[11px] font-semibold text-stone-600"> {rc("Workflow steps")} </label>
                      <button
                        type="button"
                        onClick={() =>
                          setNewWorkflow({
                            ...newWorkflow,
                            steps: [
                              ...newWorkflow.steps,
                              { name: rc("Step {0}", [newWorkflow.steps.length + 1]), action: 'navigate', x: 0, y: 0, timeout: 30 },
                            ],
                          })
                        }
                        className="text-[10px] text-purple-600 hover:underline flex items-center gap-0.5"
                      >
                        <Plus className="w-3 h-3"/> {rc("Add step")} </button>
                    </div>

                    <div className="space-y-1.5 max-h-[220px] overflow-y-auto pr-1">
                      {newWorkflow.steps.map((st, idx) => (
                        <div key={idx} className="p-2 bg-white rounded border text-xs space-y-1"style={{ borderColor: '#E5E4E2'}}>
                          <div className="flex items-center gap-1 justify-between">
                            <span className="font-bold text-[10px] text-purple-700">#{idx + 1}</span>
                            <input
                              type="text"
                              value={st.name}
                              onChange={(e) => {
                                const updated = [...newWorkflow.steps];
                                updated[idx].name = e.target.value;
                                setNewWorkflow({ ...newWorkflow, steps: updated });
                              }}
                              className="px-1.5 py-0.5 border rounded text-[11px] flex-1"
                              placeholder={rc("Step name")}
                            />
                            <select
                              value={st.action}
                              onChange={(e) => {
                                const updated = [...newWorkflow.steps];
                                updated[idx].action = e.target.value;
                                setNewWorkflow({ ...newWorkflow, steps: updated });
                              }}
                              className="px-1.5 py-0.5 border rounded text-[11px] bg-stone-50"
                            >
                              <option value="navigate">navigate</option>
                              <option value="wait">wait</option>
                              <option value="scan_360">scan_360</option>
                              <option value="return_home">return_home</option>
                            </select>
                            <button
                              type="button"
                              onClick={() => {
                                const updated = newWorkflow.steps.filter((_, i) => i !== idx);
                                setNewWorkflow({ ...newWorkflow, steps: updated });
                              }}
                              className="text-red-500 hover:text-red-700 px-1"
                            >
                              ✕
                            </button>
                          </div>

                          {st.action === 'navigate'&& (
                            <div className="grid grid-cols-2 gap-1 text-[10px]">
                              <div>X (m): <input type="number"step="0.1"value={st.x ?? 0} onChange={(e) => {
                                const updated = [...newWorkflow.steps];
                                updated[idx].x = parseFloat(e.target.value) || 0;
                                setNewWorkflow({ ...newWorkflow, steps: updated });
                              }} className="w-16 px-1 border rounded"/></div>
                              <div>Y (m): <input type="number"step="0.1"value={st.y ?? 0} onChange={(e) => {
                                const updated = [...newWorkflow.steps];
                                updated[idx].y = parseFloat(e.target.value) || 0;
                                setNewWorkflow({ ...newWorkflow, steps: updated });
                              }} className="w-16 px-1 border rounded"/></div>
                            </div>
                          )}

                          {st.action === 'wait'&& (
                            <div className="text-[10px]"> {rc("Wait (seconds):")} <input type="number"value={st.wait_sec ?? 3} onChange={(e) => {
                                const updated = [...newWorkflow.steps];
                                updated[idx].wait_sec = parseInt(e.target.value) || 3;
                                setNewWorkflow({ ...newWorkflow, steps: updated });
                              }} className="w-16 px-1 border rounded"/>
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={handleSaveWorkflow}
                    className="w-full py-2 bg-purple-600 hover:bg-purple-700 text-white rounded text-xs font-bold cursor-pointer flex items-center justify-center gap-1.5 shadow-sm"
                  >
                    <Save className="w-3.5 h-3.5"/>
                    <span> {rc("Save New Workflow")} </span>
                  </button>
                </div>
              </div>
            </div>

            <div className="flex justify-end pt-3 border-t shrink-0"style={{ borderColor: '#BFBFBD'}}>
              <button
                type="button"
                onClick={() => setIsWorkflowModalOpen(false)}
                className="px-4 py-2 rounded-lg text-xs font-semibold border cursor-pointer bg-white text-stone-700 hover:bg-stone-100"
                style={{ borderColor: '#BFBFBD'}}
              > {rc("Close")} </button>
            </div>
          </div>
        </div>
      )}

      {/* Overlay Map Modal */}
      {isOverlayModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs">
          <div
            className="w-full max-w-md rounded-xl shadow-2xl p-6 flex flex-col gap-4 border"
            style={{ backgroundColor: '#FAF8F5', borderColor: '#BFBFBD'}}
          >
            <div className="flex items-center justify-between pb-3 border-b"style={{ borderColor: '#BFBFBD'}}>
              <div className="flex items-center gap-2">
                <FileText className="w-5 h-5 text-teal-600"/>
                <h3 className="text-base font-bold text-stone-900"> {rc("Static Map Overlay")} </h3>
              </div>
              <button
                type="button"
                onClick={() => setIsOverlayModalOpen(false)}
                className="text-stone-400 hover:text-stone-600 font-bold text-lg cursor-pointer px-2"
              >
                ✕
              </button>
            </div>

            <div className="text-xs text-stone-600 space-y-2">
              <p> {rc("Overlay the designed floor plan (permanent walls, restricted zones and departments) on the LiDAR SLAM grid.")} </p>
              <div className="p-2.5 bg-teal-50 border border-teal-200 rounded-lg text-teal-900 text-[11px]">
                ️ <strong> {rc("How it works:")} </strong> {rc("Overlay walls are treated as solid obstacles (100%), ensuring A* navigation never routes through them.")} </div>
            </div>

            <div className="space-y-3 pt-1">
              <div>
                <label className="block text-xs font-semibold text-stone-700 mb-1"> {rc("Overlay map filename")} </label>
                <input
                  type="text"
                  value={overlayMapName}
                  onChange={(e) => setOverlayMapName(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border text-xs bg-white text-stone-800 outline-none focus:border-teal-500"
                  style={{ borderColor: '#BFBFBD'}}
                  placeholder="floor_plan_overlay"
                />
              </div>

              <div className="flex items-center justify-between p-2.5 bg-white rounded border text-xs"style={{ borderColor: '#BFBFBD'}}>
                <span className="font-semibold text-stone-700"> {rc("Status:")} </span>
                <span className={`font-bold px-2 py-0.5 rounded text-[11px] ${overlayActive ? 'bg-teal-100 text-teal-800': 'bg-stone-100 text-stone-600'}`}>
                  {overlayActive ? rc("ACTIVE"): rc("INACTIVE")}
                </span>
              </div>

              {overlayWaypoints.length > 0 && (
                <div className="text-xs text-stone-600">
                  <span className="font-semibold"> {rc("Overlay waypoints:")} </span>
                  <div className="mt-1 flex flex-wrap gap-1 max-h-24 overflow-y-auto">
                    {overlayWaypoints.map((wp, idx) => (
                      <span key={idx} className="px-2 py-0.5 bg-teal-100 text-teal-800 rounded text-[10px] font-medium">
                         {wp.name} ({wp.x}, {wp.y})
                      </span>
                    ))}
                  </div>
                </div>
              )}
            </div>

            <div className="flex flex-col gap-2 pt-3 border-t"style={{ borderColor: '#BFBFBD'}}>
              <div className="flex justify-between gap-2">
                <button
                  type="button"
                  onClick={handleGenerateOverlayTemplate}
                  className="px-3 py-2 rounded-lg text-xs font-semibold border cursor-pointer bg-white text-stone-700 hover:bg-stone-100 flex items-center gap-1"
                  style={{ borderColor: '#BFBFBD'}}
                  title={rc("Create a sample JSON file on Pi 5")}
                >
                  <FileText className="w-3.5 h-3.5 text-stone-500"/>
                  <span> {rc("Create JSON Template")} </span>
                </button>

                {overlayActive ? (
                  <button
                    type="button"
                    onClick={handleDisableOverlay}
                    className="px-4 py-2 rounded-lg text-xs font-semibold cursor-pointer bg-red-600 hover:bg-red-700 text-white"
                  > {rc("Disable Overlay")} </button>
                ) : (
                  <button
                    type="button"
                    onClick={handleLoadOverlay}
                    className="px-4 py-2 rounded-lg text-xs font-semibold cursor-pointer bg-teal-600 hover:bg-teal-700 text-white flex items-center gap-1.5 shadow-sm"
                  >
                    <Check className="w-3.5 h-3.5"/>
                    <span> {rc("Load Map Overlay")} </span>
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
