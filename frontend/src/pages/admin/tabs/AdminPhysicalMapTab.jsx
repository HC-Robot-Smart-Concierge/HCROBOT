import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { useAppDialog } from '../../../context/AppDialogContext';
import { useLanguage } from '../../../context/LanguageContext';
import {
  ROS_TOPICS,
  ROS_MSG_TYPES,
  RosbridgeClient,
  parseLaserScan,
  quaternionToYaw,
  createInitialPoseMsg,
  createWaypointSyncMsg,
  createZoneSyncMsg,
  getRosbridgeUrl,
} from '../../../services/rosbridgeService';
import {
  fetchRobotActivityLogs,
  sendRobotMission,
  stopRobotMission,
  listRobotProfiles,
} from '../../../services/operationsApi';
import { usePiMission } from './usePiMission';
import {
  fetchWaypoints,
  saveWaypoint,
  deleteWaypoint,
  fetchZones,
  saveZone,
  deleteZone,
  listMapLayouts,
  deleteSavedMapFile,
  fetchMapLayoutImage,
  fetchEscortNavigation,
  fetchCurrentWorkflows,
  fetchRos2RuntimeStatus,
  startRos2Navigation,
  cancelWorkflowRun,
  updateRos2KeepoutMask,
  DEFAULT_PHYSICAL_MAP_ID,
  getDefaultPhysicalMapId,
  setDefaultPhysicalMap,
  isDefaultPhysicalMap,
} from '../../../services/workflowApi';
import { buildCostmapImage, pathMsgToPoints } from './physicalMapCostmap';
import { drawPolygonZone, drawRoomLabel } from './physicalMapZoneDrawing';
import {
  amclPoseIsReliable, composeMapPose, endpointObstacleClearance, endpointScanPose, ENDPOINT_SCAN_MAX_AGE_MS,
  isRepeatedEndpointRequest, laserPointToMap, localizationFromManager, navigationBlockingReason,
  routeLegWallViolation, routePointWallViolation, sendNav2Endpoint, TURN_CLEARANCE_M,
} from './physicalMapNavigation';
import { friendlyDriveBlock } from './robotIssueText';
import {
  endpointPlacementViolation,
  endpointZoneViolation,
  isPointInZone,
  normalizeZoneYaw,
  rotateZoneFromPointer,
  zoneRotationHandle,
  resizeZoneFromCorner,
  speedZoneStatus,
  zoneEndpointConflict,
  routeKeepoutOverlap,
  zoneCorners,
  zoneFromCorners,
  isPolygonZone,
  MAX_ZONE_VERTICES,
  polygonValidationError,
  zoneFromVertices,
  translateZone,
  removeZoneVertex,
  insertZoneVertex,
  polygonEdgeAtPoint, closestPointOnSegment,
} from './physicalMapZones';
import SpeedZoneLimitInput from './SpeedZoneLimitInput';
import {
  OTTO_ENDPOINT_TEMPLATES,
  getEndpointTemplateInfo,
} from './studio/studioConstants';
import {
  MapPin,
  RefreshCw,
  ChevronUp,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Navigation,
  Workflow,
  Layers,
  Compass,
  Save,
  Star,
  Trash2,
  Check,
  AlertTriangle,
  Square,
  PanelRightClose,
  PanelRightOpen,
  Gamepad2,
  Cpu,
  ScrollText,
  DoorClosed,
  ZoomIn,
  ZoomOut,
  Maximize2,
  MoveHorizontal,
} from 'lucide-react';
import { PANEL_SECTIONS, panelSectionLabel, fitCanvasSize, loadPanelState, savePanelState, showMapPanel } from './physicalMapPanel';
import { PhysicalMapToolbar } from './PhysicalMapToolbar';
import { PhysicalWorkflowActivity, PhysicalWorkflowActivityBadge } from './PhysicalWorkflowActivity';
import {
  computeTelemetryFreshnessKey,
  drawMapRobot,
  focusRobotView,
  robotMapStatus,
  shouldCommitRobotPose,
} from './physicalMapRobot';
import PhysicalMapPopup from './PhysicalMapPopup';
import PhysicalMapAppearanceControls from './PhysicalMapAppearanceControls';
import { PhysicalMapItemsPanel } from './PhysicalMapItemsPanel';
import { PhysicalMapRoutePlanner } from './PhysicalMapRoutePlanner';
import { SELECTED_ROBOT_STORAGE_KEY } from '../../../hooks/useFleetRobotSelector';
import PhysicalMapHardwareStatusPanel from './PhysicalMapHardwareStatusPanel';
import PhysicalMapTelemetryTracePanel from './PhysicalMapTelemetryTracePanel';
import HardwareFaultAlertModal, { HardwareFaultBadge } from '../../../components/admin/HardwareFaultAlertModal';
import { useHardwareFaultMonitor } from './useHardwareFaultMonitor';
import { useRobotConnection } from './useRobotConnection';
import { drawWifiHeatmap, useWifiHeatmap, WifiCellReadout } from './WifiHeatmap';
import { ConnectionDetails, ConnectionNotice } from './RobotConnection';
import { EcoPanel } from './RobotEco';
import { recordAdminError } from '../../../services/adminErrorLogger';
import { useCurrentWorkflows, workflowIsRunning } from './workflow/WorkflowCurrentStatus';
import { routePoint, routeIsClosed, routePointRole, pickRoutePoints, removeRoutePoint, relocateRoutePoint, SELECTED_MAP_STORAGE_KEY } from '../../../utils/physicalMapRoute';
import { currentConversationActivity } from '../../../utils/workflowLiveStatus';
import '../../../components/admin/occupancy-map.css';
import {
  DEFAULT_VIEW, MAX_ZOOM, clampView, fitWidthView, isDefaultView, mapFrame, panView, rotateCanvasPoint, wheelZoomFactor, zoomViewAt,
} from './physicalMapView';
import {
  DEFAULT_MAP_APPEARANCE, drawMapGrid, drawMapSchematic, estimateMapRotation, getRotatedScanBounds, getScannedRows, loadMapAppearances,
  makeMapDisplayCanvas, makeMapSchematic, saveMapAppearance,
} from './physicalMapAppearance';
import {
  drawSchematicEndpoint, drawSchematicLabel, drawSchematicRoute, SCHEMATIC_ANNOTATIONS,
} from './physicalMapSchematicAnnotations';

// 7 icon nhom chuc nang cot loi
const PANEL_ICONS = {
  SYSTEM: Compass,
  APPEARANCE: Layers,
  MAP_ITEMS: MapPin,
  ROUTES: Workflow,
  TELEOP: Gamepad2,
  HARDWARE: Cpu,
  DIAGNOSTICS: ScrollText,
};

const PI5_IP = import.meta.env.VITE_PI5_IP || '100.93.152.7';
const PI5_API = `http://${PI5_IP}:8000/api/v1`;
const PI5_WS = `ws://${PI5_IP}:8000/api/v1/map/ws`;
const ROSBRIDGE_DEFAULT_URL = getRosbridgeUrl();

const DEFAULT_MAP_CONFIG = {
  mapId: DEFAULT_PHYSICAL_MAP_ID,
  name: DEFAULT_PHYSICAL_MAP_ID,
  widthCells: 95,
  heightCells: 98,
  resolution: 0.05,
  widthMeters: 4.75,
  heightMeters: 4.9,
  originX: -0.856,
  originY: -2.159,
};


// Doi thong so tu API /map/layouts (doc tu .yaml + .pgm) sang cau hinh ve canvas
export const layoutToMapConfig = (layout) => ({
  mapId: layout.map_id,
  name: layout.name || layout.map_id,
  widthCells: layout.width,
  heightCells: layout.height,
  resolution: layout.resolution,
  widthMeters: Number((layout.width * layout.resolution).toFixed(3)),
  heightMeters: Number((layout.height * layout.resolution).toFixed(3)),
  originX: layout.origin_x,
  originY: layout.origin_y,
  originYaw: layout.origin_yaw,
  freeThreshold: layout.free_thresh,
  occupiedThreshold: layout.occupied_thresh,
  negate: layout.negate,
});

// Toc do quet an toan mac dinh de RPLiDAR A1M8 (5.5Hz) quet net 360 do, triet tieu truot banh va meo point cloud
export const DEFAULT_SAFE_SPEED_PERCENT = 25;
export const DEFAULT_SAFE_LINEAR_SPEED = 0.12;
// Mau va mau sac chuan cho cac loai Vung Chuc Nang
export const ZONE_TEMPLATES = [
  {
    type: 'KEEP_OUT',
    label: 'Khu vực cấm vào (KEEP OUT)',
    badge: 'CẤM VÀO',
    color: '#F87171',
    bgColor: 'rgba(248, 113, 113, 0.16)',
    borderColor: '#DC2626',
    defaultSpeed: 0.0,
    description: 'Robot tuyệt đối không đi vào hay nhận điểm đến trong vùng này.',
  },
  {
    type: 'SPEED_ZONE',
    label: 'Giới hạn tốc độ (SPEED ZONE)',
    badge: 'GIỚI HẠN TỐC ĐỘ',
    color: '#FBBF24',
    bgColor: 'rgba(251, 191, 36, 0.16)',
    borderColor: '#D97706',
    defaultSpeed: 0.12,
    description: 'Tốc độ của robot tự động giảm xuống ngưỡng an toàn khi qua vùng này.',
  },
  {
    type: 'NO_STOP',
    label: 'Khu vực cấm dừng (NO STOP)',
    badge: 'CẤM DỪNG',
    color: '#FB7185',
    bgColor: 'rgba(251, 113, 133, 0.16)',
    borderColor: '#E11D48',
    defaultSpeed: 0.15,
    description: 'Lối đi đông người hoặc cửa ra vào, robot chỉ được phép đi qua, cấm dừng chờ.',
  },
];

const ROOM_ZONE = {
  type: 'ROOM',
  badge: 'Phòng',
  color: '#6366F1',
  bgColor: 'rgba(99, 102, 241, 0.16)',
};

const zoneTemplate = (type) => type === ROOM_ZONE.type
  ? ROOM_ZONE
  : ZONE_TEMPLATES.find((template) => template.type === type) || ZONE_TEMPLATES[2];

// config.view (tuy chon) = zoom/keo map (physicalMapView.js); khong co = "vua khung" nhu cu.
export const transformWorldToCanvas = (worldX, worldY, canvasWidth, canvasHeight, config = DEFAULT_MAP_CONFIG) => {
  const { scale, offsetX, offsetY } = mapFrame(canvasWidth, canvasHeight, config);

  const relX = worldX - config.originX;
  const relY = worldY - config.originY;

  const px = offsetX + relX * scale;
  const py = offsetY + (config.heightMeters - relY) * scale;

  return { x: px, y: py, scale };
};

export const transformCanvasToWorld = (canvasX, canvasY, canvasWidth, canvasHeight, config = DEFAULT_MAP_CONFIG) => {
  const { scale, offsetX, offsetY } = mapFrame(canvasWidth, canvasHeight, config);

  const relX = (canvasX - offsetX) / scale;
  const relY = config.heightMeters - (canvasY - offsetY) / scale;

  const worldX = relX + config.originX;
  const worldY = relY + config.originY;

  return { worldX, worldY, scale };
};

const mapPointerPosition = (event, canvas, rotationRadians) => {
  const rect = canvas.getBoundingClientRect();
  if (!rect.width || !rect.height) return null;
  const x = (event.clientX - rect.left) * (canvas.width / rect.width);
  const y = (event.clientY - rect.top) * (canvas.height / rect.height);
  return rotateCanvasPoint(x, y, canvas.width, canvas.height, -rotationRadians);
};

export const AdminPhysicalMapTab = ({ currentUser }) => {
  const askDialog = useAppDialog();
  const { t, language } = useLanguage();
  const vi = language === 'VI';
  const [selectedRobotId, setSelectedRobotId] = useState(() => {
    try {
      return sessionStorage.getItem(SELECTED_ROBOT_STORAGE_KEY) || 'RC-001';
    } catch {
      return 'RC-001';
    }
  });
  const currentRunStatus = useCurrentWorkflows({ includeRoute: true, robotId: selectedRobotId });
  const { data: currentWorkflows, error: currentWorkflowError, refresh: refreshCurrentWorkflows } = currentRunStatus;
  const runningRobot = currentWorkflows?.robot;
  const activeRoute = runningRobot?.route;
  const runId = runningRobot?.run_id;
  const [escort, setEscort] = useState(null);
  useEffect(() => {
    if (!runId) return undefined;
    const controller = new AbortController();
    let timer;
    const refresh = async () => {
      try {
        const data = await fetchEscortNavigation(runId, controller.signal);
        if (!controller.signal.aborted) setEscort({ runId, data });
      } catch {
        if (!controller.signal.aborted) setEscort(null);
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(refresh, 1200);
      }
    };
    refresh();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [runId]);
  const activeEscort = runId && escort?.runId === runId ? escort.data : null;
  const runDetailStatus = activeEscort ? {
    ...currentRunStatus,
    data: { ...currentWorkflows, robot: { ...runningRobot,
      conversation_activity: currentConversationActivity({ escortStatus: activeEscort.status }),
    } },
  } : currentRunStatus;
  const [stoppingRunId, setStoppingRunId] = useState(null);
  const [dismissedWorkflowRunKey, setDismissedWorkflowRunKey] = useState(null);
  const [workflowActivityManualFocus, setWorkflowActivityManualFocus] = useState(false);
  const workflowActivityTriggerRef = useRef(null);
  const workflowObservedRef = useRef({ key: null, at: 0 });
  const activeWorkflowRunKey = runningRobot ? (runId || runningRobot.workflow_id || 'active') : null;
  if (workflowObservedRef.current.key !== activeWorkflowRunKey) {
    workflowObservedRef.current = { key: activeWorkflowRunKey, at: activeWorkflowRunKey ? Date.now() : 0 };
  }
  const isWorkflowActivityOpen = Boolean(runningRobot && dismissedWorkflowRunKey !== activeWorkflowRunKey);
  useEffect(() => {
    if (!activeWorkflowRunKey) {
      setDismissedWorkflowRunKey(null);
      setWorkflowActivityManualFocus(false);
    }
  }, [activeWorkflowRunKey]);
  const canvasRef = useRef(null);
  const rosClientRef = useRef(null);
  const pi5WsRef = useRef(null);

  // Hardware telemetry is direct from Pi; both views navigate through Nav2.
  const [connectionMode, setConnectionMode] = useState('pi5');
  const [pi5Ip, setPi5Ip] = useState(PI5_IP);
  const [fleetRobots, setFleetRobots] = useState([]);
  const [multiMapHistory, setMultiMapHistory] = useState([]);

  useEffect(() => {
    const controller = new AbortController();
    listRobotProfiles({ signal: controller.signal })
      .then((list) => {
        if (controller.signal.aborted || !Array.isArray(list)) return;
        setFleetRobots(list);
        const current = list.find((r) => r.id === selectedRobotId);
        if (current?.ip_address) setPi5Ip(current.ip_address);
      })
      .catch(() => {});
    return () => controller.abort();
  }, []);

  useEffect(() => {
    let alive = true;
    fetchRobotActivityLogs(selectedRobotId, 30)
      .then((res) => {
        if (!alive || !Array.isArray(res?.items)) return;
        const navLogs = res.items
          .filter((item) => item.event_type === 'MULTI_MAP_NAVIGATION_START' && item.metadata?.map_name)
          .map((item) => ({
            mapId: item.metadata.map_name,
            robotId: item.robot_id || selectedRobotId,
            piIp: item.metadata.pi_ip || null,
            at: item.timestamp,
          }));
        setMultiMapHistory(navLogs);
      })
      .catch(() => {});
    return () => { alive = false; };
  }, [selectedRobotId]);

  const selectedRobot = useMemo(
    () => fleetRobots.find((r) => r.id === selectedRobotId) || null,
    [fleetRobots, selectedRobotId]
  );

  const visitedMultiMaps = useMemo(() => {
    const unique = [];
    const seen = new Set();
    for (const item of multiMapHistory) {
      if (!item?.mapId || seen.has(item.mapId)) continue;
      seen.add(item.mapId);
      unique.push(item);
    }
    return unique;
  }, [multiMapHistory]);

  const handleSelectFleetRobot = (nextRobotId) => {
    setSelectedRobotId(nextRobotId);
    try {
      sessionStorage.setItem(SELECTED_ROBOT_STORAGE_KEY, nextRobotId);
    } catch {
      // ignore storage errors
    }
    const found = fleetRobots.find((r) => r.id === nextRobotId);
    if (found?.ip_address) {
      setPi5Ip(found.ip_address);
    } else if (nextRobotId === 'RC-001') {
      setPi5Ip(PI5_IP);
    }
  };

  // Trang thai ket noi
  const [isPiConnected, setIsPiConnected] = useState(false);
  const [isRosConnected, setIsRosConnected] = useState(false);
  const isWsConnected = connectionMode === 'pi5' ? isPiConnected : isRosConnected;
  const [localizationReady, setLocalizationReady] = useState(false);
  const localizationRef = useRef({ mapId: null, requestedAt: 0, confirmed: false });
  // /localization/state tu localization_manager.py tren robot (co thi uu tien hon kiem tra AMCL o Web)
  const [locManager, setLocManager] = useState({ msg: null, at: 0 });
  const locManagerRef = useRef({ msg: null, at: 0 });
  // Ly do xe dang ket (drive_block trong /robot/sensor_health) + luc nhan (ms)
  const [driveBlock, setDriveBlock] = useState(null);
  // Ban sao /robot/sensor_health (1 Hz) de ve lai dong ho toc do + huy hieu vung giam toc
  const [healthState, setHealthState] = useState(null);
  // Re-evaluate freshness only when a telemetry stream transitions between fresh and stale.
  const [, setTelemetryFreshness] = useState('0000');
  useEffect(() => {
    if (!isRosConnected) {
      setTelemetryFreshness('0000');
      return undefined;
    }
    const syncFreshness = () => {
      const nextKey = computeTelemetryFreshnessKey({
        speedAt: speedAtRef.current,
        healthAt: navigationRef.current.healthAt,
        poseAt: navigationRef.current.poseAt,
        locAt: locManagerRef.current.at,
      });
      setTelemetryFreshness((prev) => (prev === nextKey ? prev : nextKey));
    };
    syncFreshness();
    const timer = setInterval(syncFreshness, 500);
    return () => clearInterval(timer);
  }, [isRosConnected]);
  const speedEmaRef = useRef(0);
  const speedAtRef = useRef(0);
  const stationarySinceRef = useRef(0);
  const lastPoseCommitRef = useRef({ pose: null, at: 0 });
  const navigationRef = useRef({ poseAt: 0, costmapAt: 0, costmap: null, healthAt: 0, health: null });
  const [hardwareInfo, setHardwareInfo] = useState({
    model: 'RPLiDAR A1M8',
    port: '/dev/ttyUSB1',
    firmware: '1.29',
    health: 'Good',
    battery: 100,
  });

  // Dao huong dau xe 180 do neu dau robot nguoc voi vi tri dock
  const [invertHeading, setInvertHeading] = useState(false);

  // Du lieu Telemetry Robot thoi gian thuc
  const [rosRobotPose, setRobotPose] = useState({
    x: 0.0,
    y: 0.0,
    yaw: 0.0,
    linearVelocity: 0.0,
    angularVelocity: 0.0,
  });
  const [robotMoving, setRobotMoving] = useState(false);

  // Tia quet LiDAR thoi gian thuc
  const [displayScan, setDisplayScan] = useState(null);
  const endpointScanRef = useRef(null);
  const [showLaserScan, setShowLaserScan] = useState(true);
  const [showLaserRays, setShowLaserRays] = useState(false);
  const [showZones, setShowZones] = useState(true);
  const [showEndpoints, setShowEndpoints] = useState(true);

  // Diem dich den dang chon (Click-to-Navigate)
  const [selectedGoal, setSelectedGoal] = useState(null);
  const [navStatus, setNavStatus] = useState('');
  const [annotationError, setAnnotationError] = useState('');
  const [rosNavigating, setIsNavigating] = useState(false);
  const [missionPending, setMissionPending] = useState(false);
  // Planner overlay for an endpoint selected directly on this map.
  const [navPath, setNavPath] = useState([]);

  // Che do ROS 2 (Nav2 tren laptop WSL): trang thai stack, lop costmap, thoi diem gui goal
  const [nav2Runtime, setNav2Runtime] = useState({ mode: 'OFFLINE', activeMap: null });
  const [isStartingNav2, setIsStartingNav2] = useState(false);
  const [showCostmap, setShowCostmap] = useState(false);
  const costmapRef = useRef(null); // { canvas, originX, originY, widthM, heightM }
  const [costmapVersion, setCostmapVersion] = useState(0);
  const lastGoalSentAtRef = useRef(0);

  // Toc do dieu khien: Giam ve 25% (0.12 m/s) de RPLiDAR A1M8 quet tron ven 360 do
  const [speedPercent, setSpeedPercent] = useState(DEFAULT_SAFE_SPEED_PERCENT);
  const [maxLinearSpeed, setMaxLinearSpeed] = useState(DEFAULT_SAFE_LINEAR_SPEED);
  // Danh sach Endpoints (Waypoints) va Zones quan ly thoi gian thuc
  const [endpoints, setEndpoints] = useState([]);
  const [zones, setZones] = useState([]);
  const orderedZones = useMemo(() => [
    ...zones.filter((zone) => zone.type === ROOM_ZONE.type),
    ...zones.filter((zone) => zone.type !== ROOM_ZONE.type),
  ], [zones]);
  const roomByWaypointId = useMemo(() => {
    const map = new Map();
    for (const z of zones) {
      if (z.type === ROOM_ZONE.type && z.room_waypoint_id) {
        map.set(z.room_waypoint_id, z);
      }
    }
    for (const ep of endpoints) {
      if (!map.has(ep.id) && typeof ep.id === 'string' && ep.id.startsWith('room-')) {
        const match = zones.find(
          (z) =>
            z.type === ROOM_ZONE.type &&
            (z.room_waypoint_id === ep.id ||
              (z.name || '').trim().toLowerCase() === (ep.name || '').trim().toLowerCase())
        );
        if (match) map.set(ep.id, match);
      }
    }
    return map;
  }, [zones, endpoints]);
  const waypointByRoomId = useMemo(() => {
    const map = new Map();
    for (const [wpId, room] of roomByWaypointId.entries()) {
      const ep = endpoints.find((item) => item.id === wpId);
      if (ep) map.set(room.id, ep);
    }
    return map;
  }, [roomByWaypointId, endpoints]);
  const [routeDraft, setRouteDraft] = useState(null);
  const [routeBinding, setRouteBinding] = useState(null);
  const [isPickingRoute, setIsPickingRoute] = useState(false);
  const [selectedRoutePointId, setSelectedRoutePointId] = useState(null);
  const [routeInsertBefore, setRouteInsertBefore] = useState(null);

  // Che do Ghim nhieu Endpoint truc tiep tren ban do (Click de them)
  const [isAddEndpointMode, setIsAddEndpointMode] = useState(false);
  const [addEndpointType, setAddEndpointType] = useState('PARK'); // CHARGER | PARK | WAYPOINT
  const [addEndpointName, setAddEndpointName] = useState(null);
  const [guidePointName, setGuidePointName] = useState('');
  const [navigatingEndpointId, setNavigatingEndpointId] = useState(null);
  const [hoveredEndpointId, setHoveredEndpointId] = useState(null);
  const clickStartRef = useRef(null);
  const endpointRequestRef = useRef(null);

  // Che do chon va sua Endpoint / Zone
  const [selectedEndpoint, setSelectedEndpoint] = useState(null);
  const selectedEndpointRoom = selectedEndpoint ? roomByWaypointId.get(selectedEndpoint.id) || null : null;
  const [selectedZone, setSelectedZone] = useState(null);
  const [selectedZoneVertex, setSelectedZoneVertex] = useState(null);
  const [zoneEdgeHover, setZoneEdgeHover] = useState(null);
  const deleteZoneVertexRef = useRef(null);
  const [mapUndoStack, setMapUndoStack] = useState([]);
  const lastUndoCoalesceRef = useRef({ key: null, time: 0 });
  const undoMapEditRef = useRef(null);
  const cloneMapAnnotation = (item) => (item ? JSON.parse(JSON.stringify(item)) : item);
  const pushMapUndo = (entry, coalesceKey = null) => {
    const now = Date.now();
    if (
      coalesceKey &&
      lastUndoCoalesceRef.current.key === coalesceKey &&
      now - lastUndoCoalesceRef.current.time < 800
    ) {
      lastUndoCoalesceRef.current.time = now;
      setMapUndoStack((prev) => {
        if (!prev.length) return [entry];
        const last = prev[prev.length - 1];
        if (last.type === entry.type) {
          return [...prev.slice(0, -1), { ...last, after: entry.after }];
        }
        return [...prev.slice(-39), entry];
      });
      return;
    }
    lastUndoCoalesceRef.current = { key: coalesceKey, time: coalesceKey ? now : 0 };
    setMapUndoStack((prev) => [...prev.slice(-39), entry]);
  };
  useEffect(() => { setSelectedZoneVertex(null); setZoneEdgeHover(null); }, [selectedZone?.id]);
  const [hasUnsavedEndpoints, setHasUnsavedEndpoints] = useState(false);
  const dirtyEndpointsRef = useRef(new Map());
  const markEndpointDirty = (id) => {
    dirtyEndpointsRef.current.set(id, {});
    setHasUnsavedEndpoints(true);
  };
  const [hasUnsavedZones, setHasUnsavedZones] = useState(false);
  const dirtyZonesRef = useRef(new Map());
  const markZoneDirty = (id) => {
    dirtyZonesRef.current.set(id, {});
    setHasUnsavedZones(true);
  };
  const [isZoneSpeedValid, setIsZoneSpeedValid] = useState(true);
  const [isSavingEndpoints, setIsSavingEndpoints] = useState(false);
  const [isSavingZones, setIsSavingZones] = useState(false);

  // Giu nguyen thu tu DOM trong openSections, quan ly thu tu noi bat qua popupZOrder de khong lam dong <select>.
  const [openSections, setOpenSections] = useState([]);
  const [popupZOrder, setPopupZOrder] = useState([]);
  const workflowOpen = openSections.includes('ROUTES');
  const workflowContentRef = useRef(null);
  useEffect(() => {
    if (workflowOpen && workflowContentRef.current) workflowContentRef.current.scrollTop = 0;
  }, [workflowOpen, routeBinding?.workflowId]);
  const [mapItemsTab, setMapItemsTab] = useState('WAYPOINTS');
  const lastSectionRef = useRef(loadPanelState().section || 'SYSTEM');
  const closePopup = useCallback((section = null) => {
    setOpenSections((current) => (section ? current.filter((item) => item !== section) : []));
    setPopupZOrder((current) => (section ? current.filter((item) => item !== section) : []));
  }, []);
  const openPanelSection = (section) => {
    lastSectionRef.current = section;
    setOpenSections((current) => showMapPanel(current, section));
    setPopupZOrder((current) => showMapPanel(current.filter((item) => item !== section), section));
  };
  const focusPopup = (section) => {
    setPopupZOrder((current) => (
      current[current.length - 1] === section
        ? current
        : [...current.filter((item) => item !== section), section]
    ));
  };
  const handlePanelRail = (key) => {
    if (isPickingRoute) setNavStatus('');
    setIsPickingRoute(false);
    setRouteInsertBefore(null);
    if (key == null) {
      const next = openSections.length ? [] : [lastSectionRef.current];
      setOpenSections(next);
      setPopupZOrder(next);
      return;
    }
    if (openSections.includes(key)) {
      lastSectionRef.current = key;
      closePopup(key);
    } else openPanelSection(key);
  };
  useEffect(() => {
    const last = [...popupZOrder].reverse().find((item) => item !== 'ACTIVITY')
      || openSections[openSections.length - 1]
      || lastSectionRef.current;
    savePanelState({ open: openSections.length > 0, section: last });
  }, [openSections, popupZOrder]);

  // Canvas map gian theo khung chua (truoc day co dinh 850 x 560, toi da 960 x 640 px)
  const canvasHostRef = useRef(null);
  const [canvasSize, setCanvasSize] = useState({ width: 850, height: 560 });
  useEffect(() => {
    const host = canvasHostRef.current;
    if (!host || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(([entry]) => {
      const next = fitCanvasSize(entry.contentRect.width, entry.contentRect.height);
      setCanvasSize((prev) => (prev.width === next.width && prev.height === next.height ? prev : next));
    });
    observer.observe(host);
    return () => observer.disconnect();
  }, []);

  // Dat vi tri ban dau (2D Pose Estimate): click chon vi tri, keo de chon huong dau xe
  const [isPoseSetMode, setIsPoseSetMode] = useState(false);
  const [poseDraft, setPoseDraft] = useState(null); // { x, y, yaw } toa do the gioi, yaw radian
  const [isSettingPose, setIsSettingPose] = useState(false);

  // Keo tha tren Canvas
  const zoneEditRef = useRef(null);
  const [zoneCursor, setZoneCursor] = useState(null);
  const [dragState, setDragState] = useState(null);
  const isDraggingRef = useRef(false);
  const panLastRef = useRef(null); // vi tri chuot lan truoc khi keo map (px canvas)

  // Ve vung bang chuot: chon loai vung roi keo hinh chu nhat tren map
  const [zoneDrawType, setZoneDrawType] = useState(null);
  const [zoneDrawShape, setZoneDrawShape] = useState('polygon');
  const [newRoomName, setNewRoomName] = useState('');
  const [dirtyRooms, setDirtyRooms] = useState(() => new Map());
  const hasUnsavedMapZones = hasUnsavedZones || dirtyRooms.size > 0;
  const annotationWrites = useRef({ pending: new Map(), revision: 0 });
  const annotationEditing = useRef(false);
  annotationEditing.current = Boolean(dragState || hasUnsavedEndpoints || hasUnsavedMapZones);
  const queueAnnotationWrite = async (key, write) => {
    const writes = annotationWrites.current;
    const next = (writes.pending.get(key) || Promise.resolve()).catch(() => { }).then(write);
    writes.revision += 1;
    writes.pending.set(key, next);
    try {
      return await next;
    } finally {
      if (writes.pending.get(key) === next) writes.pending.delete(key);
    }
  };
  const [zoneDraft, setZoneDraft] = useState(null); // { type, a: {x,y}, b: {x,y} } toa do the gioi

  // Ban do dang chon (thong so tu .yaml) va anh map (.pgm giai ma thanh canvas)
  const [mapLayouts, setMapLayouts] = useState([]);
  const [mapListReload, setMapListReload] = useState(0);
  const [defaultMapId, setDefaultMapId] = useState(() => getDefaultPhysicalMapId());
  const [isSettingDefaultMap, setIsSettingDefaultMap] = useState(false);
  const [mapListLoading, setMapListLoading] = useState(true);
  const [mapListError, setMapListError] = useState('');
  const [mapConfig, setMapConfig] = useState(DEFAULT_MAP_CONFIG);
  const piMission = usePiMission(selectedRobotId, connectionMode === 'pi5', mapConfig.mapId, vi);
  const piNav = Boolean(piMission.enabled);
  const isNavigating = piNav ? piMission.active || missionPending : rosNavigating;
  const robotPose = useMemo(() => {
    if (!piNav) return rosRobotPose;
    const [x, y, yaw] = piMission.pose || [0, 0, 0];
    return { x, y, yaw, linearVelocity: 0, angularVelocity: 0 };
  }, [piNav, piMission.pose, rosRobotPose]);
  useEffect(() => {
    if (!piNav) return;
    if (piMission.active && piMission.target?.map_id === mapConfig.mapId) {
      setSelectedGoal(piMission.target.points?.[piMission.progress?.point_index] ?? piMission.target);
    } else if (piMission.online && !missionPending) {
      setSelectedGoal(null);
      setNavigatingEndpointId(null);
    }
  }, [piNav, piMission.online, piMission.active, piMission.target, piMission.progress, mapConfig.mapId, missionPending]);
  const endpointNavigationLock = runningRobot ? 'Workflow xe thật đang điều khiển robot.'
    : currentWorkflowError ? 'Chưa xác nhận được trạng thái workflow xe thật.'
    : !currentWorkflows ? 'Đang kiểm tra trạng thái workflow xe thật…'
    : piMission.lock ? piMission.lock
    : piNav && hasUnsavedMapZones ? 'Hãy lưu vùng an toàn trước khi giao đích.'
    : isNavigating || (!piNav && robotMoving) ? 'Đợi xe dừng và hoàn tất điều hướng để chọn đích mới.'
    : '';
  const goalContextRef = useRef(null);
  useEffect(() => {
    goalContextRef.current = { connectionMode, mapConfig, nav2Runtime, zones, endpointNavigationLock, selectedRobotId, piNav };
  }, [connectionMode, mapConfig, nav2Runtime, zones, endpointNavigationLock, selectedRobotId, piNav]);
  const [deletingMapId, setDeletingMapId] = useState(null);
  const [mapAppearances, setMapAppearances] = useState(loadMapAppearances);
  const [showOriginalMap, setShowOriginalMap] = useState(false);
  const appearance = { ...DEFAULT_MAP_APPEARANCE, ...mapAppearances[mapConfig.mapId] };
  const updateMapAppearance = (next, fitView = false) => {
    setMapAppearances((settings) => ({ ...settings, [mapConfig.mapId]: next }));
    saveMapAppearance(mapConfig.mapId, next);
    if (fitView || next.rotation !== appearance.rotation || showOriginalMap) setMapView(DEFAULT_VIEW);
    setShowOriginalMap(false);
  };
  const followRunningMapOnOpen = useRef(true);
  const displayedRoute = piNav ? (piMission.active ? piMission.route : null) : activeRoute;
  const activeRouteOnMap = displayedRoute?.map_id === mapConfig.mapId ? displayedRoute : null;
  const escortOnMap = activeEscort?.map_id === mapConfig.mapId ? activeEscort.navigation : null;
  // Zoom/keo map (lan chuot, keo vung trong / chuot phai, nut goc duoi phai). Doi map => ve "vua khung".
  const [mapView, setMapView] = useState(DEFAULT_VIEW);
  useEffect(() => {
    setMapView(DEFAULT_VIEW);
    setShowOriginalMap(false);
    setZoneDrawType(null);
    setZoneDraft(null);
    setNewRoomName('');
    setDirtyRooms(new Map());
    setDragState(null);
    setSelectedZoneVertex(null);
    setZoneEdgeHover(null);
    zoneEditRef.current = null;
    clickStartRef.current = null;
    endpointRequestRef.current = null;
  }, [mapConfig.mapId]);
  const [loadedMapImage, setLoadedMapImage] = useState(null);
  const [mapImageError, setMapImageError] = useState('');
  const [utilityPanel, setUtilityPanel] = useState(null);
  const networkOpen = utilityPanel === 'network';
  const ecoOpen = utilityPanel === 'eco';
  const ecoTrigger = useRef(null);
  const networkTrigger = useRef(null);
  const networkTarget = selectedRobot?.ip_address || (selectedRobotId === 'RC-001' ? PI5_IP : null);
  const hardwareMonitor = useHardwareFaultMonitor({
    pi5Ip: networkTarget,
    robotId: selectedRobotId,
    piNav,
    isRosConnected,
    rosbridgeUrl: ROSBRIDGE_DEFAULT_URL,
    enabled: Boolean(networkTarget),
    monitorFaults: connectionMode === 'pi5',
    language,
  });
  const connection = useRobotConnection({
    hardware: hardwareMonitor.hardware, pi5Ip: networkTarget, robotId: selectedRobotId,
    piNav, checking: piMission.checking, rosConnected: isRosConnected,
  });
  const heatmapTarget = connectionMode === 'pi5' ? networkTarget : null;
  const [hoveredWifi, setHoveredWifi] = useState(null);
  const heatmap = useWifiHeatmap({
    iface: connection.iface, adapterKind: connection.kind,
    target: heatmapTarget, robot: selectedRobotId, map: mapConfig.mapId, limited: connection.limited || connection.eco?.active,
    version: piNav && piMission.map_id === mapConfig.mapId ? piMission.map_version : undefined,
  });
  const mapImage = loadedMapImage?.mapId === mapConfig.mapId ? loadedMapImage.image : null;
  const mapPixels = useMemo(() => mapImage?.getContext?.('2d')?.getImageData(0, 0, mapImage.width, mapImage.height), [mapImage]);
  const validateRoutePoint = useCallback((point, clearance) => {
    if (![Number(point.x), Number(point.y)].every(Number.isFinite)) return 'Tọa độ không hợp lệ.';
    const restricted = zones.find((zone) => routeKeepoutOverlap([point], zone)
      || (zone.type === 'NO_STOP' && isPointInZone(point.x, point.y, zone)));
    if (restricted) return `Điểm tuyến nằm trong hoặc sát vùng “${restricted.name || restricted.id}”.`;
    return routePointWallViolation(point, mapConfig, mapPixels, clearance);
  }, [zones, mapConfig, mapPixels]);
  const validateRouteLeg = useCallback((a, b) => {
    const zone = zones.find((candidate) => routeKeepoutOverlap([a, b], candidate));
    if (zone) return `Đường nối chạm vùng cấm “${zone.name || zone.id}”. Thêm điểm trung gian để đi vòng.`;
    return routeLegWallViolation(a, b, mapConfig, mapPixels);
  }, [zones, mapConfig, mapPixels]);
  const draftRoute = routeDraft?.execution_config?.route;
  const boundWorkflowRunning = routeBinding?.mapId === mapConfig.mapId
    && workflowIsRunning(currentWorkflows, routeBinding.workflowId);
  const routeEditingLocked = Boolean(!currentWorkflows || currentWorkflowError || runningRobot
    || isNavigating || (!piNav && robotMoving) || boundWorkflowRunning);
  const routeLockMessage = currentWorkflowError ? 'Chưa xác nhận được xe đã dừng.'
    : !currentWorkflows ? 'Đang kiểm tra trạng thái xe…' : 'Dừng xe và chờ lượt chạy kết thúc để chỉnh tuyến.';
  useEffect(() => {
    if (!routeEditingLocked || !isPickingRoute) return;
    setIsPickingRoute(false);
    setRouteInsertBefore(null);
    setSelectedRoutePointId(null);
    if (dragState?.type === 'ROUTE_POINT') {
      isDraggingRef.current = false;
      clickStartRef.current = null;
      setDragState(null);
    }
  }, [routeEditingLocked, isPickingRoute, dragState]);
  const selectedRoutePointIndex = draftRoute?.map_id === mapConfig.mapId
    ? draftRoute.points.findIndex((point) => point.id === selectedRoutePointId) : -1;
  const invalidRoutePoints = useMemo(() => {
    if (draftRoute?.map_id !== mapConfig.mapId || !mapPixels) return [];
    return draftRoute.points.flatMap((point, index) => {
      const error = validateRoutePoint(point);
      return error ? [{ index, error }] : [];
    });
  }, [draftRoute, mapConfig.mapId, mapPixels, validateRoutePoint]);
  const invalidRouteLegs = useMemo(() => {
    if (draftRoute?.map_id !== mapConfig.mapId || !mapPixels) return [];
    return draftRoute.points.slice(1).flatMap((point, index) => {
      const error = validateRouteLeg(draftRoute.points[index], point);
      return error ? [{ index, error }] : [];
    });
  }, [draftRoute, mapConfig.mapId, mapPixels, validateRouteLeg]);
  const firstInvalidPoint = invalidRoutePoints[0];
  const firstInvalidLeg = invalidRouteLegs[0];
  const routeIssue = firstInvalidPoint
    ? `Điểm ${firstInvalidPoint.index + 1} · ${firstInvalidPoint.error}`
    : firstInvalidLeg ? `Chặng ${firstInvalidLeg.index + 1}–${firstInvalidLeg.index + 2} · ${firstInvalidLeg.error}` : '';
  const displayPixels = useMemo(() => {
    if (mapPixels || !mapImage) return mapPixels;
    // The PNG fallback is for display. Route validation uses the saved occupancy grid.
    const canvas = document.createElement('canvas');
    canvas.width = mapImage.naturalWidth;
    canvas.height = mapImage.naturalHeight;
    const context = canvas.getContext('2d');
    context.drawImage(mapImage, 0, 0);
    return context.getImageData(0, 0, canvas.width, canvas.height);
  }, [mapImage, mapPixels]);
  const estimatedRotation = useMemo(() => displayPixels ? estimateMapRotation(displayPixels, mapConfig) : null,
    [displayPixels, mapConfig]);
  const rotationDegrees = appearance.rotation ?? (appearance.schematic ? estimatedRotation : null) ?? 0;
  const rotationRadians = showOriginalMap ? 0 : rotationDegrees * Math.PI / 180;
  const scannedRows = useMemo(() => displayPixels ? getScannedRows(displayPixels, mapConfig) : null, [displayPixels, mapConfig]);
  const scannedBounds = useMemo(() => rotationRadians
    ? getRotatedScanBounds(scannedRows, mapConfig.widthMeters, mapConfig.heightMeters, rotationRadians) : null,
    [scannedRows, mapConfig, rotationRadians]);
  const viewGeometry = useMemo(() => ({ ...mapConfig, rotationRadians, scannedBounds }), [mapConfig, rotationRadians, scannedBounds]);
  const viewConfig = useMemo(() => ({ ...viewGeometry, view: mapView }), [viewGeometry, mapView]);
  const viewConfigRef = useRef(viewConfig);
  viewConfigRef.current = viewConfig;
  useEffect(() => {
    setMapView((v) => clampView(v, canvasSize.width, canvasSize.height, viewGeometry));
  }, [canvasSize, viewGeometry]);
  const zoomMapBy = (factor) =>
    setMapView((v) => zoomViewAt(v, factor, canvasSize.width / 2, canvasSize.height / 2, canvasSize.width, canvasSize.height, viewGeometry));
  const { filterNoise, smoothWalls, hideUnknown, schematic, showGrid } = appearance;
  const hideRasterUnknown = hideUnknown || Boolean(scannedBounds);
  const showSchematic = Boolean(displayPixels) && schematic && !showOriginalMap;
  const mapSchematic = useMemo(() => {
    if (!showSchematic) return null;
    return makeMapSchematic(displayPixels, mapConfig, { filterNoise, smoothWalls, showGrid }, rotationRadians);
  }, [showSchematic, displayPixels, mapConfig, filterNoise, smoothWalls, showGrid, rotationRadians]);
  const displayMapImage = useMemo(() => {
    if (showSchematic) return null;
    if (!displayPixels || showOriginalMap || (!filterNoise && !smoothWalls && !hideRasterUnknown)) return mapImage;
    return makeMapDisplayCanvas(displayPixels, mapConfig, { filterNoise, smoothWalls, hideUnknown: hideRasterUnknown });
  }, [showSchematic, displayPixels, showOriginalMap, mapImage, mapConfig, filterNoise, smoothWalls, hideRasterUnknown]);
  const navigationMapReady = !piNav && isRosConnected && nav2Runtime.mode === 'NAVIGATION' && nav2Runtime.activeMap === mapConfig.mapId;
  const locReceivedAt = locManagerRef.current.at || locManager.at;
  const managerLoc = localizationFromManager(locManager.msg, locReceivedAt);
  const isLocalized = managerLoc.fresh
    ? managerLoc.localized && locReceivedAt >= localizationRef.current.requestedAt
    : localizationReady;
  const showInitialPoseAction = navigationMapReady && connectionMode === 'pi5'
    && (isPoseSetMode || (!isLocalized && managerLoc.tone !== 'busy'));
  const poseStatus = piNav ? piMission.poseStatus : robotMapStatus({
    connected: isRosConnected, runtime: nav2Runtime, mapId: mapConfig.mapId,
    poseAt: navigationRef.current.poseAt, localized: isLocalized,
  });
  const hasRobotPose = poseStatus === 'located' || poseStatus === 'estimate';
  const escortPosition = !piNav && !hasRobotPose && escortOnMap?.position;
  const hasEscortPose = Array.isArray(escortPosition) && [escortPosition[0], escortPosition[1]].every(Number.isFinite);
  const speedStatus = speedZoneStatus(robotPose, poseStatus === 'located' ? zones : [],
    isRosConnected && Date.now() - navigationRef.current.healthAt <= 3000 ? healthState : null);
  const focusRobot = () => {
    const pose = hasRobotPose ? robotPose : { x: escortPosition[0], y: escortPosition[1] };
    setMapView((v) => focusRobotView(pose, canvasSize.width, canvasSize.height, viewGeometry, v.zoom, transformWorldToCanvas));
  };
  const dockEndpoint = endpoints.find((ep) => ep.id === 'dock' || ['CHARGER', 'dock'].includes(ep.type));

  useEffect(() => {
    const controller = new AbortController();
    setMapListLoading(true);
    setMapListError('');
    listMapLayouts(controller.signal)
      .then((layouts) => {
        if (controller.signal.aborted) return;
        const resolvedDefault = layouts.find((m) => m.is_default)?.map_id || getDefaultPhysicalMapId();
        setDefaultMapId(resolvedDefault);
        setMapLayouts(layouts);
        const storedId = localStorage.getItem(SELECTED_MAP_STORAGE_KEY);
        setMapConfig((current) => {
          const selectedId = mapListReload ? current.mapId : storedId;
          const selected = layouts.find((m) => m.map_id === selectedId)
            || layouts.find((m) => isDefaultPhysicalMap(m.map_id, resolvedDefault))
            || layouts[0];
          return selected ? layoutToMapConfig(selected) : current;
        });
      })
      .catch((err) => {
        if (!controller.signal.aborted) {
          setMapListError(err.message);
          recordAdminError({
            level: 'ERROR',
            source: 'Map',
            message: err.message || 'Không tải được danh sách bản đồ',
          });
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setMapListLoading(false);
      });
    return () => controller.abort();
  }, [mapListReload]);

  useEffect(() => {
    if (!followRunningMapOnOpen.current || !activeRoute?.map_id) return;
    const layout = mapLayouts.find((map) => map.map_id === activeRoute.map_id);
    if (!layout) return;
    followRunningMapOnOpen.current = false;
    setMapConfig((current) => current.mapId === layout.map_id ? current : layoutToMapConfig(layout));
  }, [activeRoute?.map_id, mapLayouts]);

  const applyMapSelection = (config) => {
    followRunningMapOnOpen.current = false;
    localStorage.setItem(SELECTED_MAP_STORAGE_KEY, config.mapId);
    localizationRef.current = { mapId: null, requestedAt: 0, confirmed: false };
    setLocalizationReady(false);
    setMapConfig(config);
    setRouteDraft(null);
    setRouteBinding(null);
    setSelectedRoutePointId(null);
    setRouteInsertBefore(null);
    setIsPickingRoute(false);
    setSelectedEndpoint(null);
    setSelectedZone(null);
    setSelectedGoal(null);
    setNavigatingEndpointId(null);
    setIsAddEndpointMode(false);
    setNavPath([]);
    setPoseDraft(null);
    dirtyEndpointsRef.current = new Map();
    dirtyZonesRef.current = new Map();
    setDirtyRooms(new Map());
    setHasUnsavedEndpoints(false);
    setHasUnsavedZones(false);
  };

  const handleSelectMap = async (mapId) => {
    followRunningMapOnOpen.current = false;
    if (mapId === mapConfig.mapId) return;
    if (
      (hasUnsavedEndpoints || hasUnsavedMapZones || routeDraft) &&
      !(await askDialog(vi ? 'Điểm mốc / vùng của map hiện tại chưa lưu. Vẫn chuyển map và bỏ thay đổi?' : 'Unsaved waypoints/zones on the current map will be discarded. Switch map anyway?', { tone: 'warning' }))
    ) {
      return;
    }
    const layout = mapLayouts.find((m) => m.map_id === mapId);
    if (!layout) return;
    if (piNav && isNavigating) return setNavStatus('Hãy đợi Pi hoàn tất chuyến đi trước khi đổi bản đồ.');
    if (!piNav) handleStop();
    applyMapSelection(layoutToMapConfig(layout));
    setNavStatus(vi ? `Đã chuyển sang bản đồ "${layout.name}"` : `Switched to map "${layout.name}"`);
  };

  const mapDeleteBlockedReason = (mapId) => {
    if (isDefaultPhysicalMap(mapId, defaultMapId)) return vi ? 'Bản đồ mặc định' : 'Default map';
    if (nav2Runtime.activeMap === mapId && ['NAVIGATION', 'STARTING'].includes(nav2Runtime.mode)) {
      return vi ? 'Bản đồ đang sử dụng' : 'Map currently in use';
    }
    return '';
  };

  const handleSetDefaultMap = async (layout) => {
    if (!layout || isSettingDefaultMap || isDefaultPhysicalMap(layout.map_id, defaultMapId)) return;
    setIsSettingDefaultMap(true);
    try {
      const res = await setDefaultPhysicalMap(layout.map_id);
      const nextDefaultId = res?.default_map_id || layout.map_id;
      setDefaultMapId(nextDefaultId);
      setMapLayouts((prev) =>
        prev.map((m) => ({
          ...m,
          is_default: isDefaultPhysicalMap(m.map_id, nextDefaultId),
        }))
      );
      setNavStatus(vi ? `Đã đặt "${layout.name}" làm bản đồ mặc định.` : `Set "${layout.name}" as default map.`);
    } catch (err) {
      setNavStatus(err?.message || (vi ? 'Không thể đặt bản đồ mặc định.' : 'Could not set default map.'));
    } finally {
      setIsSettingDefaultMap(false);
    }
  };

  const handleDeleteMap = async ({ map_id: mapId, name, version, has_local: hasLocal, has_cloud: hasCloud }) => {
    if (deletingMapId || mapDeleteBlockedReason(mapId)) return;
    const viewingMap = mapId === mapConfig.mapId;
    const unsaved = viewingMap && (hasUnsavedEndpoints || hasUnsavedMapZones || routeDraft);
    const warning = unsaved ? (vi ? '\n\nCác thay đổi chưa lưu trên bản đồ này sẽ bị bỏ.' : '\n\nUnsaved changes to this map will be discarded.') : '';
    const onCloud = hasCloud ?? Boolean(version);
    const onLocal = hasLocal ?? true;
    const scope = onCloud && onLocal
      ? (vi ? 'trên máy này và trên Supabase' : 'from this computer and Supabase')
      : onCloud
        ? (vi ? 'trên Supabase' : 'from Supabase')
        : (vi ? 'trên máy này' : 'from this computer');
    if (!(await askDialog(vi ? `Xóa bản đồ "${name}" ${scope}?${warning}` : `Delete map "${name}" ${scope}?${warning}`, { tone: 'delete', title: vi ? 'Xóa bản đồ' : 'Delete map', actionLabel: vi ? 'Xóa bản đồ' : 'Delete map' }))) return;

    setDeletingMapId(mapId);
    try {
      await deleteSavedMapFile(mapId, onCloud ? version : undefined);
      const remaining = mapLayouts.filter((layout) => layout.map_id !== mapId);
      setMapLayouts(remaining);
      if (viewingMap) {
        const fallback = remaining.find((layout) => layout.map_id === nav2Runtime.activeMap)
          || remaining.find((layout) => isDefaultPhysicalMap(layout.map_id))
          || remaining[0];
        applyMapSelection(fallback ? layoutToMapConfig(fallback) : DEFAULT_MAP_CONFIG);
      }
      setNavStatus(vi ? `Đã xóa bản đồ "${name}" ${scope}.` : `Map "${name}" was deleted ${scope}.`);
    } catch (error) {
      setNavStatus(error.message);
    } finally {
      setDeletingMapId(null);
    }
  };

  // Điểm mốc và vùng được chia sẻ qua API theo map đang xem.
  useEffect(() => {
    const controller = new AbortController();
    const mapId = mapConfig.mapId;
    let timer;
    setLoadedMapImage(null);
    setMapImageError('');
    setEndpoints([]);
    setZones([]);
    setMapUndoStack([]);
    lastUndoCoalesceRef.current = { key: null, time: 0 };
    setAnnotationError('');

    let imageRetryTimer;
    const loadImage = (attempt = 0) => {
      fetchMapLayoutImage(mapId)
        .then((img) => {
          if (!controller.signal.aborted) {
            setLoadedMapImage({ mapId, image: img });
            setMapImageError('');
          }
        })
        .catch((err) => {
          if (controller.signal.aborted) return;
          if (attempt < 1) {
            imageRetryTimer = setTimeout(() => loadImage(attempt + 1), 2000);
            return;
          }
          const msg = err?.message || `Không tải được ảnh bản đồ "${mapId}"`;
          setMapImageError(msg);
          recordAdminError({
            level: 'ERROR',
            source: 'Map Image',
            message: msg,
            meta: { mapId },
          });
        });
    };
    loadImage(0);

    const update = (records, setRecords, setSelected) => {
      const unchanged = (before, after) => JSON.stringify(before) === JSON.stringify(after);
      setRecords((current) => unchanged(current, records) ? current : records);
      setSelected((current) => {
        if (!current) return null;
        const saved = records.find((item) => item.id === current.id) || null;
        return unchanged(current, saved) ? current : saved;
      });
    };
    const refresh = async () => {
      try {
        const writes = annotationWrites.current;
        if (annotationEditing.current || writes.pending.size) return;
        const { revision } = writes;
        const [waypoints, zones] = await Promise.allSettled([
          fetchWaypoints(mapId, controller.signal),
          fetchZones(mapId, controller.signal),
        ]);
        if (controller.signal.aborted || viewConfigRef.current.mapId !== mapId
          || annotationEditing.current || writes.pending.size || writes.revision !== revision) return;
        if (waypoints.status === 'fulfilled') {
          update(waypoints.value, setEndpoints, setSelectedEndpoint);
        }
        if (zones.status === 'fulfilled') {
          const normalized = zones.value.map((zone) =>
            zone.type === 'SLOW_SPEED' ? { ...zone, type: 'SPEED_ZONE' } : zone);
          update(normalized, setZones, setSelectedZone);
        }
        setAnnotationError(waypoints.status === 'rejected' || zones.status === 'rejected'
          ? 'Chưa đồng bộ được điểm mốc hoặc vùng trên bản đồ.' : '');
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(refresh, 3000);
      }
    };
    refresh();

    return () => {
      controller.abort();
      clearTimeout(timer);
      clearTimeout(imageRetryTimer);
    };
  }, [mapConfig.mapId, mapListReload]);

  useEffect(() => {
    if (!isRosConnected) return undefined;
    let active = true;
    fetchZones(mapConfig.mapId).then((saved) => {
      if (active && rosClientRef.current?.isConnected) {
        rosClientRef.current.publish('/hotel_zones', 'std_msgs/String', createZoneSyncMsg(saved));
      }
    }).catch((err) => console.warn('Chưa đọc được vùng đã lưu:', err.message));
    return () => { active = false; };
  }, [mapConfig.mapId, isRosConnected]);

  // 1. KET NOI XE THAT (Pi 5 WebSocket: ws://100.93.152.7:8000/api/v1/map/ws)
  useEffect(() => {
    if (connectionMode !== 'pi5') return;

    let ws = null;
    let isMounted = true;
    let reconnectTimeout = null;

    const connectPi5Ws = () => {
      try {
        const url = `ws://${pi5Ip}:8000/api/v1/map/ws?consumer=admin-summary`;
        ws = new WebSocket(url);
        pi5WsRef.current = ws;

        ws.onopen = () => {
          if (!isMounted) return;
          setIsPiConnected(true);
        };

        ws.onmessage = (event) => {
          if (!isMounted) return;
          try {
            const data = JSON.parse(event.data);
            // Pi robot_pose and scan_points use the Pi's independent odom frame.
            // Only ROS map-frame poses/scans may drive the map overlay.

            if (typeof data.battery === 'number') {
              setHardwareInfo((prev) => ({ ...prev, battery: data.battery }));
            }


            if (data.hardware_info) {
              setHardwareInfo((prev) => ({
                ...prev,
                battery: data.hardware_info.battery ?? prev.battery,
                port: data.hardware_info.port ?? prev.port,
              }));
            }

          } catch (err) {
            console.warn('[AdminPhysicalMapTab] Pi5 WS parse error:', err);
          }
        };

        ws.onclose = () => {
          if (!isMounted) return;
          setIsPiConnected(false);
          reconnectTimeout = setTimeout(connectPi5Ws, 2500);
        };

        ws.onerror = () => {
          if (!isMounted) return;
          setIsPiConnected(false);
        };
      } catch (err) {
        if (!isMounted) return;
        setIsPiConnected(false);
        reconnectTimeout = setTimeout(connectPi5Ws, 3000);
      }
    };

    connectPi5Ws();

    return () => {
      isMounted = false;
      setIsPiConnected(false);
      if (reconnectTimeout) clearTimeout(reconnectTimeout);
      if (ws) {
        ws.close();
        pi5WsRef.current = null;
      }
    };
  }, [connectionMode, pi5Ip]);

  // Localization, planning and obstacle avoidance use ROS in both hardware views.
  useEffect(() => {
    if (piNav || piMission.checking) return;
    let active = true;
    let mapToOdom = null;
    let odom = null;
    let odomSamples = [];
    let scanTimer;
    const clearScan = () => {
      clearTimeout(scanTimer);
      endpointScanRef.current = null;
      setDisplayScan(null);
    };
    const resetTelemetry = () => {
      locManagerRef.current = { msg: null, at: 0 };
      setLocManager(locManagerRef.current);
      setHealthState(null);
      speedEmaRef.current = 0;
      speedAtRef.current = 0;
      stationarySinceRef.current = 0;
      setDriveBlock(null);
      costmapRef.current = null;
      setCostmapVersion(0);
    };
    resetTelemetry();
    const client = new RosbridgeClient(ROSBRIDGE_DEFAULT_URL, {
      onOpen: () => {
        if (!active) return;
        setIsRosConnected(true);
      },
      onClose: () => {
        if (!active) return;
        mapToOdom = odom = null;
        odomSamples = [];
        clearScan();
        setNavPath([]);
        setIsNavigating(false);
        setIsRosConnected(false);
        resetTelemetry();
        localizationRef.current.confirmed = false;
        setLocalizationReady(false);
        navigationRef.current.poseAt = 0;
        navigationRef.current.costmapAt = 0;
      },
      onError: () => {
        if (!active) return;
        setIsRosConnected(false);
      },
    });

    rosClientRef.current = client;
    client.connect();

    // Vi tri xe tren map = (map -> odom tu /tf) ∘ (odom -> base_link tu /odom).
    // map -> odom do SLAM Toolbox (che do quet map) hoac AMCL (Navigation) phat,
    // nen cach nay chay ca khi quet map, luc chua co /amcl_pose.
    navigationRef.current = { poseAt: 0, costmapAt: 0, costmap: null, healthAt: 0, health: null };
    lastPoseCommitRef.current = { pose: null, at: 0 };
    clearScan();
    localizationRef.current = { mapId: null, requestedAt: 0, confirmed: false };
    setLocalizationReady(false);
    const stripSlash = (frame) => String(frame || '').replace(/^\//, '');
    const stampMs = (stamp) => Number(stamp?.sec || 0) * 1000 + Number(stamp?.nanosec || 0) / 1e6;
    const updateMapPose = () => {
      const now = Date.now();
      if (!mapToOdom || !odom || now - mapToOdom.receivedAt > 2000 || now - odom.receivedAt > 1000) return;
      const pose = composeMapPose(mapToOdom, odom);
      if (!pose || ![pose.x, pose.y, pose.yaw].every(Number.isFinite)) return;
      const wasPoseStale = !navigationRef.current.poseAt || now - navigationRef.current.poseAt > 2000;
      navigationRef.current.poseAt = now;
      if (
        wasPoseStale ||
        shouldCommitRobotPose(lastPoseCommitRef.current.pose, pose, lastPoseCommitRef.current.at, now)
      ) {
        lastPoseCommitRef.current = { pose, at: now };
        setRobotPose(pose);
      }
    };

    client.subscribe(
      '/tf',
      'tf2_msgs/TFMessage',
      (msg) => {
        for (const t of msg?.transforms || []) {
          if (stripSlash(t?.header?.frame_id) !== 'map' || stripSlash(t?.child_frame_id) !== 'odom') continue;
          const tr = t.transform?.translation;
          const rot = t.transform?.rotation;
          mapToOdom = {
            x: tr?.x ?? 0, y: tr?.y ?? 0,
            yaw: quaternionToYaw(rot?.z ?? 0, rot?.w ?? 1), receivedAt: Date.now()
          };
          updateMapPose();
        }
      }
      // Khong throttle /tf: map->odom xen giua cac TF khac, throttle co the lam roi mat no.
    );

    client.subscribe(
      ROS_TOPICS.ODOM,
      ROS_MSG_TYPES.ODOMETRY,
      (msg) => {
        const pos = msg?.pose?.pose?.position;
        const ori = msg?.pose?.pose?.orientation;
        if (!pos || stripSlash(msg?.header?.frame_id) !== 'odom') return;
        // Toc do do bang encoder, lam muot (EMA) cho dong ho toc do khoi nhay so
        const measuredSpeed = msg?.twist?.twist?.linear?.x;
        const rawSpeed = Number.isFinite(measuredSpeed) ? measuredSpeed : 0;
        const angularVelocity = msg?.twist?.twist?.angular?.z ?? 0;
        const moving = Math.abs(rawSpeed) > 0.015 || Math.abs(angularVelocity) > 0.05;
        setRobotMoving((prev) => (prev === moving ? prev : moving));
        const at = Number.isFinite(measuredSpeed) && Number.isFinite(angularVelocity) ? Date.now() : 0;
        if (moving || !at) stationarySinceRef.current = 0;
        else if (!stationarySinceRef.current || at - speedAtRef.current > 2000) stationarySinceRef.current = at;
        speedAtRef.current = at;
        speedEmaRef.current = 0.7 * speedEmaRef.current + 0.3 * rawSpeed;
        odom = {
          x: pos.x, y: pos.y, yaw: quaternionToYaw(ori?.z ?? 0, ori?.w ?? 1),
          receivedAt: Date.now(),
          stamp: stampMs(msg.header?.stamp),
          linearVelocity: speedEmaRef.current, angularVelocity
        };
        odomSamples.push(odom);
        if (odomSamples.length > 30) odomSamples.shift();
        updateMapPose();
      },
      { throttleRate: 50 }
    );

    client.subscribe(
      ROS_TOPICS.AMCL_POSE,
      ROS_MSG_TYPES.POSE_WITH_COVARIANCE,
      (msg) => {
        if (stripSlash(msg?.header?.frame_id) !== 'map') return;
        const pos = msg?.pose?.pose?.position;
        if (pos) {
          const request = localizationRef.current;
          const stamp = Number(msg?.header?.stamp?.sec || 0) * 1000 + Number(msg?.header?.stamp?.nanosec || 0) / 1e6;
          // Robot co localization_manager => no quyet dinh (so ca LiDAR voi map), Web khong tu danh gia.
          const managerActive = localizationFromManager(locManagerRef.current.msg, locManagerRef.current.at).fresh;
          if (!managerActive && request.mapId === mapConfig.mapId && request.requestedAt && stamp >= request.requestedAt - 50) {
            const reliable = amclPoseIsReliable(msg);
            if (reliable !== request.confirmed) {
              request.confirmed = reliable;
              setLocalizationReady(reliable);
              setNavStatus(reliable
                ? 'Robot đã xác định được vị trí. Kiểm tra các chấm quét nằm khớp tường trước khi chọn điểm đến.'
                : 'Robot chưa chắc chắn vị trí. Kiểm tra lại vị trí/hướng đã đặt và các chấm quét có khớp tường không.');
            }
          }
          // AMCL reports the pose at a scan's timestamp. Do not alternate it with
          // the current TF + odometry pose: delayed scans make the marker jump
          // backwards. Only updateMapPose owns the displayed pose and freshness.
        }
      },
      { throttleRate: 50 }
    );

    client.subscribe('/robot/sensor_health', ROS_MSG_TYPES.STRING, (msg) => {
      try {
        navigationRef.current.health = JSON.parse(msg.data);
        navigationRef.current.healthAt = Date.now();
        setHealthState(navigationRef.current.health);
        // Xe ket (bridge: dung yen >= 2 s du co lenh chay) -> khung do + ly do. Giu them 15 s sau
        // khi het ket (luc Nav2 dang Wait/lui khong ra lenh) de nguoi dung kip doc.
        const sensorFault = navigationRef.current.health.encoder_fault;
        const block = sensorFault ? {
          code: 'ENCODER_INVALID', fault: sensorFault,
          message: `Encoder lỗi: ${sensorFault}. Không dùng dữ liệu này để tính vị trí.`,
        } : navigationRef.current.health.drive_block;
        const now = Date.now();
        setDriveBlock((prev) => {
          if (block) return { ...block, at: now };
          return prev && now - prev.at > 15000 ? null : prev;
        });
        if (!navigationRef.current.health.pi_ws_connected || !navigationRef.current.health.lidar_live || navigationRef.current.health.encoder_valid === false) {
          localizationRef.current.confirmed = false;
          setLocalizationReady(false);
        }
      } catch { /* Wait for a valid health sample. */ }
    });

    // Gac cong dinh vi tren robot: UNLOCALIZED / LOCALIZING / LOCALIZED / LOCALIZATION_LOST + ly do.
    let lastLocSignature = '';
    client.subscribe('/localization/state', ROS_MSG_TYPES.STRING, (msg) => {
      try {
        const data = JSON.parse(msg.data);
        const now = Date.now();
        const prevEntry = locManagerRef.current;
        const previous = prevEntry.msg?.state;
        const wasLocStale = !prevEntry.at || now - prevEntry.at > 5000;
        const crossedRequest = prevEntry.at < localizationRef.current.requestedAt
          && now >= localizationRef.current.requestedAt;
        const scorePct = Number.isFinite(data.score) ? Math.round(data.score * 100) : '';
        const candidateCount = Array.isArray(data.candidates) ? data.candidates.length : 0;
        const nextSignature = [
          data.state || '',
          data.map || '',
          Boolean(data.motion_allowed),
          Boolean(data.relocalizing),
          data.relocalize_phase || '',
          Boolean(data.auto_relocalize),
          data.reason || '',
          scorePct,
          candidateCount,
        ].join('|');
        locManagerRef.current = { msg: data, at: now };
        if (wasLocStale || crossedRequest || nextSignature !== lastLocSignature) {
          lastLocSignature = nextSignature;
          setLocManager(locManagerRef.current);
        }
        if (previous && previous !== data.state && data.reason) setNavStatus(data.reason);
      } catch { /* bo qua goi tin hong */ }
    });

    client.subscribe(
      ROS_TOPICS.SCAN,
      ROS_MSG_TYPES.LASER_SCAN,
      (msg) => {
        if (!active) return;
        const pts = parseLaserScan(msg);
        const now = Date.now();
        const runtime = goalContextRef.current?.nav2Runtime;
        const request = localizationRef.current;
        const loc = localizationFromManager(locManagerRef.current.msg, locManagerRef.current.at, now);
        const localized = loc.fresh
          ? loc.localized && locManagerRef.current.at >= request.requestedAt
          : request.confirmed && request.mapId === mapConfig.mapId;
        const frame = stripSlash(msg?.header?.frame_id);
        const scanPose = runtime?.mode === 'NAVIGATION' && runtime.activeMap === mapConfig.mapId
          && (frame === 'laser_frame' || frame === 'laser')
          && mapToOdom && now - mapToOdom.receivedAt <= 2000 && mapToOdom.receivedAt >= request.requestedAt
          && odom && now - odom.receivedAt <= 1000
          ? endpointScanPose(mapToOdom, odomSamples, stampMs(msg.header?.stamp)) : null;
        // Freeze the returns in map coordinates so later odometry cannot move an old obstacle.
        const projected = scanPose && pts.length ? {
          receivedAt: now, pose: scanPose, hits: pts.map((point) => laserPointToMap(point, scanPose)).filter(Boolean),
        } : null;
        // Estimates can help align the map visually. Only confirmed scans may validate a physical goal.
        endpointScanRef.current = connectionMode !== 'pi5' || localized ? projected : null;
        setDisplayScan(projected);
        clearTimeout(scanTimer);
        scanTimer = setTimeout(clearScan, ENDPOINT_SCAN_MAX_AGE_MS);
      },
      { throttleRate: 80 }
    );

    client.subscribe(
      ROS_TOPICS.GOAL_REACHED,
      ROS_MSG_TYPES.STRING,
      (msg) => {
        if (msg?.data) {
          setNavStatus(`Đã tới đích: ${msg.data}`);
          setIsNavigating(false);
          setSelectedGoal(null);
          setNavigatingEndpointId(null);
        }
      }
    );

    // Duong Nav2 vua lap (planner, ~1 Hz khi dang chay) => ve len map thay cho duong thang.
    client.subscribe(
      '/plan',
      'nav_msgs/Path',
      (msg) => {
        const pts = pathMsgToPoints(msg);
        if (pts.length > 0) setNavPath(pts);
      },
      { throttleRate: 500 }
    );

    // Ket qua goal Nav2 do bridge doc tu /navigate_to_pose/_action/status.
    client.subscribe('/robot/nav_result', ROS_MSG_TYPES.STRING, (msg) => {
      let result = null;
      try {
        result = JSON.parse(msg?.data || '{}').status || null;
      } catch {
        result = null;
      }
      if (!result) return;
      // Gui goal moi khi dang chay => Nav2 huy goal cu (ABORTED); bo qua de khong xoa goal moi.
      if (result !== 'SUCCEEDED' && Date.now() - lastGoalSentAtRef.current < 1500) return;
      setIsNavigating(false);
      setSelectedGoal(null);
      setNavigatingEndpointId(null);
      setNavPath([]);
      if (result === 'SUCCEEDED') setNavStatus('Robot đã tới nơi.');
      else if (result === 'CANCELED') setNavStatus('Đã huỷ chuyến đi.');
      else setNavStatus('Robot không tìm được đường tới điểm đến. Kiểm tra vị trí robot trên bản đồ có đúng không, hoặc điểm đến có bị chặn/nằm trong vùng cấm.');
    });

    // Costmap toan cuc cua Nav2 (tuong + vung noi + vung cam) ve chong len map.
    client.subscribe(
      '/global_costmap/costmap',
      ROS_MSG_TYPES.OCCUPANCY_GRID,
      (msg) => {
        const img = buildCostmapImage(msg);
        if (!img || stripSlash(msg?.header?.frame_id) !== 'map') return;
        navigationRef.current.costmap = msg;
        navigationRef.current.costmapAt = Date.now();
        const off = document.createElement('canvas');
        off.width = img.width;
        off.height = img.height;
        off.getContext('2d').putImageData(new ImageData(img.rgba, img.width, img.height), 0, 0);
        costmapRef.current = {
          canvas: off,
          originX: img.originX,
          originY: img.originY,
          widthM: img.width * img.resolution,
          heightM: img.height * img.resolution,
        };
        setCostmapVersion((v) => v + 1);
      },
      { throttleRate: 2000 }
    );

    return () => {
      active = false;
      clearTimeout(scanTimer);
      client.disconnect();
      setIsRosConnected(false);
      rosClientRef.current = null;
      costmapRef.current = null;
    };
  }, [connectionMode, mapConfig.mapId, selectedRobotId, piNav, piMission.checking]);

  // Trang thai stack ROS 2 tren laptop (OFFLINE / MAPPING / EXPLORING / NAVIGATION + map dang nap)
  useEffect(() => {
    if (piNav || piMission.checking) return;
    let alive = true;
    const poll = () =>
      fetchRos2RuntimeStatus()
        .then((d) => {
          if (alive) setNav2Runtime({ mode: d?.mode || 'OFFLINE', activeMap: d?.active_map || null });
        })
        .catch(() => {
          if (alive) setNav2Runtime({ mode: 'OFFLINE', activeMap: null });
        });
    poll();
    const timer = setInterval(poll, 5000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [piNav, piMission.checking]);

  // Bat map_server + AMCL + Nav2 voi map dang chon (backend sinh lai mask vung cam truoc).
  const handleStartNav2 = async () => {
    if (isStartingNav2 || piNav || piMission.checking) return;
    if (
      ['MAPPING', 'EXPLORING'].includes(nav2Runtime.mode) &&
      !(await askDialog('Đang quét map. Bật chế độ tự đi sẽ dừng phiên quét (map chưa lưu sẽ mất). Tiếp tục?', { tone: 'warning' }))
    ) {
      return;
    }
    setIsStartingNav2(true);
    localizationRef.current = { mapId: null, requestedAt: 0, confirmed: false };
    endpointScanRef.current = null;
    setDisplayScan(null);
    setLocalizationReady(false);
    navigationRef.current.poseAt = 0;
    navigationRef.current.costmapAt = 0;
    setNavStatus(`Đang bật chế độ tự đi cho khu vực "${mapConfig.mapId}" (khoảng 20-30 giây)...`);
    try {
      await startRos2Navigation(mapConfig.mapId, connectionMode === 'pi5' ? pi5Ip : null, selectedRobotId);
      setNav2Runtime({ mode: 'STARTING', activeMap: mapConfig.mapId });
      setMultiMapHistory((prev) => [
        { mapId: mapConfig.mapId, robotId: selectedRobotId, piIp: connectionMode === 'pi5' ? pi5Ip : null, at: new Date().toISOString() },
        ...prev,
      ].slice(0, 30));
      setNavStatus(
        `Đang khởi động chế độ tự đi cho "${mapConfig.mapId}" (${selectedRobotId}). Khi sẵn sàng: bấm “Chọn trên map” để đặt vị trí robot, kiểm tra các chấm quét nằm đè lên tường, rồi bấm Tới.`
      );
    } catch (err) {
      setNavStatus(`Không bật được chế độ tự đi: ${err.message}`);
    } finally {
      setIsStartingNav2(false);
    }
  };

  // Chuyen doi Toa do Thuc (Meters) sang Canvas Pixels
  const worldToCanvas = useCallback(
    (worldX, worldY, canvasWidth, canvasHeight) =>
      transformWorldToCanvas(worldX, worldY, canvasWidth, canvasHeight, viewConfig),
    [viewConfig]
  );

  // Chuyen doi Canvas Pixels sang Toa do Thuc (Meters)
  const canvasToWorld = useCallback(
    (canvasX, canvasY, canvasWidth, canvasHeight) =>
      transformCanvasToWorld(canvasX, canvasY, canvasWidth, canvasHeight, viewConfig),
    [viewConfig]
  );
  useEffect(() => { setHoveredWifi(null); }, [viewConfig, heatmap.data]);

  // ==========================================
  // QUAN LY ENDPOINTS (WAYPOINTS)
  // ==========================================
  // Vi pham luat vung cam dung/cam vao <-> endpoint: hop thoai (de admin khong bo lo) + dong trang thai
  const rejectZoneRule = (message) => {
    setNavStatus(message);
    void askDialog(message, { tone: 'notice' });
  };

  const handleAddEndpoint = (type = 'PARK', customCoords = null, name = null) => {
    const tmpl = getEndpointTemplateInfo(type);
    const count = endpoints.length + 1;
    const typeLabel = type === 'CHARGER' ? 'Trạm Sạc' : type === 'PARK' ? 'Điểm Đỗ' : 'Điểm Mốc';
    // Nut "+": dat tai vi tri robot (chac chan di duoc), khong dat mot toa do co dinh co the nam trong tuong.
    const spot = customCoords || (localizationReady ? { x: robotPose.x, y: robotPose.y } : { x: 1.5, y: 0.0 });
    const placement = endpointPlacementViolation(spot, zones);
    if (placement) {
      rejectZoneRule(placement);
      return;
    }
    const newEp = {
      id: `wp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      name: name || `${typeLabel} #${count}`,
      type,
      x: Number(spot.x.toFixed(2)),
      y: Number(spot.y.toFixed(2)),
      yaw: 0.0,
      color: tmpl.color || '#3B82F6',
      map_id: mapConfig.mapId,
    };
    const nextList = [...endpoints, newEp];
    pushMapUndo({ type: 'ADD_ENDPOINT', endpoint: cloneMapAnnotation(newEp) });
    setEndpoints(nextList);
    setSelectedEndpoint(newEp);
    setSelectedZone(null);
    markEndpointDirty(newEp.id); // luu tu dong, xem effect ben duoi
    setMapItemsTab('WAYPOINTS');
    openPanelSection('MAP_ITEMS');
    setNavStatus(`Đã tạo ${newEp.name} tại (${newEp.x}m, ${newEp.y}m)`);

    if (rosClientRef.current?.isConnected) {
      rosClientRef.current.publish('/hotel_waypoints', 'std_msgs/String', createWaypointSyncMsg(nextList));
    }
    return newEp;
  };

  const selectMapEndpoint = (ep) => {
    setSelectedEndpoint(ep);
    setSelectedZone(null);
  };

  const handleNavigateToEndpoint = async (ep) => {
    if (!ep) return;
    selectMapEndpoint(ep);
    if (endpointNavigationLock) {
      setNavStatus(endpointNavigationLock);
      return;
    }
    const request = { id: ep.id, time: performance.now() };
    if (isRepeatedEndpointRequest(endpointRequestRef.current, request)) return;
    endpointRequestRef.current = request;
    const x = Number(ep.x);
    const y = Number(ep.y);
    const yaw = Number(ep.yaw ?? 0);
    if (ep.x == null || ep.y == null || ![x, y, yaw].every(Number.isFinite)) {
      setNavStatus(`Điểm đến “${ep.name}” có toạ độ không hợp lệ. Hãy đặt lại điểm này.`);
      return;
    }
    if (!(await handleSendGoal(x, y, yaw, request))) return;
    setNavigatingEndpointId(ep.id);
    setNavStatus(piNav ? `Pi đã nhận đích “${ep.name}”.` : `Đang điều hướng tới “${ep.name}” (${x.toFixed(2)}, ${y.toFixed(2)})…`);
  };

  const handleUpdateSelectedEndpoint = (field, value) => {
    if (!selectedEndpoint) return;
    const updated = { ...selectedEndpoint, [field]: value };
    if (field === 'x' || field === 'y') {
      const placement = endpointPlacementViolation({ x: Number(updated.x), y: Number(updated.y) }, zones);
      if (placement) {
        rejectZoneRule(placement);
        return;
      }
    }
    if (field === 'type') {
      const tmpl = getEndpointTemplateInfo(value);
      updated.color = tmpl.color || updated.color;
    }
    pushMapUndo(
      {
        type: 'UPDATE_ENDPOINT',
        before: cloneMapAnnotation(selectedEndpoint),
        after: cloneMapAnnotation(updated),
      },
      `ep:${selectedEndpoint.id}:${field}`
    );
    setSelectedEndpoint(updated);
    const nextList = endpoints.map((ep) => (ep.id === updated.id ? updated : ep));
    setEndpoints(nextList);
    markEndpointDirty(updated.id);

    if (rosClientRef.current?.isConnected) {
      rosClientRef.current.publish('/hotel_waypoints', 'std_msgs/String', createWaypointSyncMsg(nextList));
    }
  };

  const saveDirtyEndpoints = async () => {
    const dirty = dirtyEndpointsRef.current;
    const pending = endpoints.filter((endpoint) => dirty.has(endpoint.id));
    const results = await Promise.allSettled(pending.map((endpoint) => {
      const edit = dirty.get(endpoint.id);
      edit.saving ??= queueAnnotationWrite(`endpoint:${endpoint.id}`,
        () => saveWaypoint({ ...endpoint, map_id: mapConfig.mapId }))
        .then(() => { if (dirty.get(endpoint.id) === edit) dirty.delete(endpoint.id); })
        .finally(() => { edit.saving = null; });
      return edit.saving;
    }));
    if (dirtyEndpointsRef.current !== dirty) return;
    setHasUnsavedEndpoints(dirty.size > 0);
    const errors = results.flatMap((result, index) => result.status === 'rejected'
      ? [`${pending[index].name}: ${result.reason.message}`] : []);
    if (errors.length) throw new Error(errors.join(' · '));
    return pending;
  };

  const handleSaveEndpoints = async () => {
    setIsSavingEndpoints(true);
    try {
      const saved = await saveDirtyEndpoints();
      if (!saved) return;
      setNavStatus('Đã lưu thay đổi điểm mốc vào CSDL');

      if (rosClientRef.current?.isConnected) {
        rosClientRef.current.publish('/hotel_waypoints', 'std_msgs/String', createWaypointSyncMsg(endpoints));
      }
      if (pi5WsRef.current && pi5WsRef.current.readyState === WebSocket.OPEN) {
        pi5WsRef.current.send(JSON.stringify({ type: 'SYNC_WAYPOINTS', waypoints: endpoints }));
      }
    } catch (err) {
      console.warn('[AdminPhysicalMapTab] Failed to save endpoints:', err);
      setNavStatus(`Chưa lưu được điểm mốc: ${err.message}`);
    } finally {
      setIsSavingEndpoints(false);
    }
  };

  // Keo / sua / them diem moc thi tu luu: workflow chay theo toa do trong CSDL, khong theo hinh ve tren map.
  useEffect(() => {
    if (!hasUnsavedEndpoints || dragState) return undefined;
    const timer = setTimeout(() => {
      saveDirtyEndpoints().then((saved) => {
        if (saved?.length) setNavStatus(`Đã lưu ${saved.map((ep) => ep.name).join(', ')}`);
      }).catch((err) => setNavStatus(`Chưa lưu được điểm mốc (bấm Lưu để thử lại): ${err.message}`));
    }, 600);
    return () => clearTimeout(timer);
  }, [endpoints, hasUnsavedEndpoints, dragState, mapConfig.mapId]);

  const handleDeleteEndpoint = (id, { skipHistory = false } = {}) => {
    const target = endpoints.find((ep) => ep.id === id);
    if (!skipHistory && roomByWaypointId.has(id)) {
      const ownerRoom = roomByWaypointId.get(id);
      setNavStatus(
        `Điểm dừng "${ownerRoom?.name || target?.name || id}" đang gắn với phòng — chỉ được di chuyển vị trí, không thể xóa lẻ.`
      );
      return;
    }
    if (target && !skipHistory) {
      pushMapUndo({ type: 'DELETE_ENDPOINT', endpoint: cloneMapAnnotation(target) });
    }
    const dirty = dirtyEndpointsRef.current;
    const pendingEdit = dirty.get(id);
    const nextList = endpoints.filter((ep) => ep.id !== id);
    setEndpoints(nextList);
    if (selectedEndpoint?.id === id) {
      setSelectedEndpoint(null);
    }
    if (navigatingEndpointId === id) {
      setNavigatingEndpointId(null);
      setIsNavigating(false);
      setSelectedGoal(null);
    }
    dirtyEndpointsRef.current.delete(id);
    setHasUnsavedEndpoints(dirtyEndpointsRef.current.size > 0);

    queueAnnotationWrite(`endpoint:${id}`, () => deleteWaypoint(id).catch((err) => {
      if (err.status !== 404) throw err;
    }))
      .then(() => setNavStatus(`Đã xóa điểm mốc "${target?.name || id}"`))
      .catch((err) => {
        if (dirtyEndpointsRef.current !== dirty) return;
        if (target) setEndpoints((current) => [...current, target]);
        if (pendingEdit) markEndpointDirty(id);
        setNavStatus(`Chưa xóa được điểm mốc: ${err.message}`);
      });

    if (rosClientRef.current?.isConnected) {
      rosClientRef.current.publish('/hotel_waypoints', 'std_msgs/String', createWaypointSyncMsg(nextList));
    }
  };

  // ==========================================
  // QUAN LY ZONES (VUNG CHUC NANG)
  // ==========================================
  // Luu 1 vung vao CSDL roi tao lai mask Nav2 (vung cam + gioi han toc do): Nav2 dang chay
  // thi ap dung ngay, khong can bam "Lưu".
  const checkZonePlacement = (zone) => {
    const endpointConflict = zoneEndpointConflict(zone, endpoints);
    if (endpointConflict) return endpointConflict.message;
    const route = routeDraft?.execution_config?.route;
    const overlap = route?.map_id === mapConfig.mapId && routeKeepoutOverlap(route.points, zone);
    return overlap ? `Vùng cấm “${zone.name}” chạm ${overlap} của tuyến đang vẽ.` : null;
  };

  const publishSavedZones = () => fetchZones(mapConfig.mapId).then((saved) => {
    if (rosClientRef.current?.isConnected) {
      rosClientRef.current.publish('/hotel_zones', 'std_msgs/String', createZoneSyncMsg(saved));
    }
    if (pi5WsRef.current?.readyState === WebSocket.OPEN) {
      pi5WsRef.current.send(JSON.stringify({ type: 'SYNC_ZONES', zones: saved.filter((zone) => zone.type !== ROOM_ZONE.type) }));
    }
  }).catch((err) => console.warn('Chưa đồng bộ được vùng đã lưu:', err.message));

  const syncRoomWaypoint = (id, waypoint, mapId) => {
    if (!id || viewConfigRef.current.mapId !== mapId) return;
    dirtyEndpointsRef.current.delete(id);
    setEndpoints((current) => {
      const remaining = current.filter((point) => point.id !== id);
      return waypoint ? [...remaining, waypoint] : remaining;
    });
    setSelectedEndpoint((current) => current?.id === id ? waypoint : current);
  };

  const saveRoom = async (room) => {
    const name = room.name.trim();
    if (!name) throw new Error('Nhập tên cho phòng trước khi lưu.');
    const result = await queueAnnotationWrite(`zone:${room.id}`, () => saveZone({ ...room, name }));
    if (result?.room_waypoint_id && viewConfigRef.current.mapId === room.map_id) {
      setZones((current) =>
        current.map((z) =>
          z.id === room.id ? { ...z, room_waypoint_id: result.room_waypoint_id } : z
        )
      );
    }
    syncRoomWaypoint(result.room_waypoint_id, result.waypoint, room.map_id);
    setDirtyRooms((current) => {
      if (current.get(room.id) !== room) return current;
      const next = new Map(current);
      next.delete(room.id);
      return next;
    });
    return result.waypoint_message || (result.waypoint ? 'Đã đặt endpoint cách mép phòng 25 cm.' : '');
  };

  const persistZone = (zone, prefix, previousZone = null) => {
    if (zone.type === ROOM_ZONE.type) {
      setDirtyRooms((current) => new Map(current).set(zone.id, zone));
      saveRoom(zone).then((message) => {
        if (viewConfigRef.current.mapId === zone.map_id) setNavStatus(message ? `${prefix} • ${message}` : prefix);
      }).catch((err) => {
        if (viewConfigRef.current.mapId === zone.map_id) setNavStatus(`Chưa lưu được phòng “${zone.name}”: ${err.message}`);
      });
      return;
    }
    queueAnnotationWrite(`zone:${zone.id}`, () => saveZone({ ...zone, map_id: mapConfig.mapId }))
      .then(() => Promise.all([publishSavedZones(), refreshNav2Keepout(prefix)]))
      .catch((err) => {
        if (viewConfigRef.current.mapId !== mapConfig.mapId) return;
        console.warn('Lỗi lưu zone vào backend:', err.message);
        if (err.status === 409) {
          setZones((current) => current.flatMap((item) => item === zone ? (previousZone ? [previousZone] : []) : [item]));
          setSelectedZone((current) => current === zone ? previousZone : current);
          rejectZoneRule(err.message);
          return;
        }
        markZoneDirty(zone.id);
        setNavStatus(`Chưa lưu được vùng "${zone.name}" vào CSDL: ${err.message}`);
      });
  };

  // rect = { x, y, width, height } (vung ve bang chuot); khong co thi dat 1x1 m giua map.
  const handleAddZone = (type = 'KEEP_OUT', rect = null) => {
    const isRoom = type === ROOM_ZONE.type;
    const roomName = newRoomName.trim();
    if (isRoom && !roomName) return false;
    const tmpl = zoneTemplate(type);
    const count = zones.length + 1;
    const prefix = type === 'KEEP_OUT' ? 'Cấm Vào' : type === 'SPEED_ZONE' ? 'Giới Hạn Tốc Độ' : 'Cấm Dừng';
    const geometry = rect || {
      x: Number((mapConfig.originX + mapConfig.widthMeters / 2).toFixed(2)),
      y: Number((mapConfig.originY + mapConfig.heightMeters / 2).toFixed(2)),
      width: 1.0,
      height: 1.0,
    };
    const newZone = {
      id: `zone-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      name: isRoom ? roomName : `${prefix} #${count}`,
      type,
      ...geometry,
      speed_limit: tmpl.defaultSpeed,
      description: tmpl.description,
      map_id: mapConfig.mapId,
    };
    const conflict = checkZonePlacement(newZone);
    if (conflict) {
      rejectZoneRule(conflict);
      return false;
    }
    const nextList = [...zones, newZone];
    pushMapUndo({ type: 'ADD_ZONE', zone: cloneMapAnnotation(newZone) });
    setZones(nextList);
    setSelectedZone(newZone);
    setSelectedEndpoint(null);
    setMapItemsTab('ZONES');
    openPanelSection('MAP_ITEMS');
    if (isRoom) setNewRoomName('');
    persistZone(newZone, `Đã lưu ${isRoom ? 'phòng' : 'vùng'} “${newZone.name}” (${newZone.width} × ${newZone.height} m)`);
    return true;
  };

  const finishPolygon = () => {
    const vertices = zoneDraft?.vertices || [];
    const error = polygonValidationError(vertices);
    if (error) {
      rejectZoneRule(error);
      return;
    }
    if (handleAddZone(zoneDrawType, zoneFromVertices(vertices))) {
      setZoneDraft(null);
      setZoneDrawType(null);
    }
  };

  const handleDeleteSelectedVertex = () => {
    if (!isPolygonZone(selectedZone) || selectedZoneVertex === null || !showZones
      || zoneDrawType || isPoseSetMode || isAddEndpointMode || dragState || isDraggingRef.current) return false;
    const result = removeZoneVertex(selectedZone, selectedZoneVertex);
    const conflict = result.zone && checkZonePlacement(result.zone);
    if (result.error || conflict) {
      rejectZoneRule(result.error || conflict);
      return true;
    }
    const updated = result.zone;
    pushMapUndo({
      type: 'UPDATE_ZONE',
      before: cloneMapAnnotation(selectedZone),
      after: cloneMapAnnotation(updated),
    });
    const nextList = zones.map((z) => z.id === updated.id ? updated : z);
    setZones(nextList);
    setSelectedZone(updated);
    setSelectedZoneVertex(null);
    persistZone(updated, `Đã xóa đỉnh ${selectedZoneVertex + 1} của vùng "${updated.name}" • Còn ${updated.vertices.length} đỉnh`, selectedZone);
    return true;
  };
  // The keyboard listener is stable; keep its vertex action on the current selection.
  deleteZoneVertexRef.current = handleDeleteSelectedVertex;

  const toggleZoneDraw = (type) => {
    setZoneDraft(null);
    setZoneDrawType((cur) => (cur === type && type !== ROOM_ZONE.type ? null : type));
    setShowZones(true);
    setIsAddEndpointMode(false);
    setIsPoseSetMode(false);
    setPoseDraft(null);
    setSelectedEndpoint(null);
    setSelectedZone(null);
    closePopup();
  };

  const startPointPlacement = (type, name = null) => {
    setAddEndpointType(type);
    setAddEndpointName(name);
    setIsAddEndpointMode(true);
    setShowEndpoints(true);
    setIsPoseSetMode(false);
    setPoseDraft(null);
    setZoneDrawType(null);
    setZoneDraft(null);
    setSelectedEndpoint(null);
    setSelectedZone(null);
    closePopup();
    setNavStatus('Click trên bản đồ để đặt điểm mốc. Nhấn Esc để hủy.');
  };

  const handleUpdateSelectedZone = (field, value) => {
    if (!selectedZone) return false;
    const updated = { ...selectedZone, [field]: value };
    if (field === 'type' && value === 'SPEED_ZONE' && !updated.speed_limit) {
      updated.speed_limit = ZONE_TEMPLATES.find((template) => template.type === 'SPEED_ZONE').defaultSpeed;
    }
    // Doi loai sang cam dung/cam vao, hoac doi tam/kich thuoc bang o nhap => de len endpoint?
    // (Doi ten/mo ta thi khong xet, de vung cu lo de endpoint van sua ten duoc.)
    const geometryChange = ['type', 'x', 'y', 'width', 'height', 'yaw'].includes(field);
    const conflict = geometryChange && checkZonePlacement(updated);
    if (conflict) {
      rejectZoneRule(conflict);
      return false;
    }
    pushMapUndo(
      {
        type: 'UPDATE_ZONE',
        before: cloneMapAnnotation(selectedZone),
        after: cloneMapAnnotation(updated),
      },
      `zone:${selectedZone.id}:${field}`
    );
    setSelectedZone(updated);
    const nextList = zones.map((z) => (z.id === updated.id ? updated : z));
    setZones(nextList);
    if (updated.type === ROOM_ZONE.type) {
      setDirtyRooms((current) => new Map(current).set(updated.id, updated));
    } else {
      markZoneDirty(updated.id);
    }

    return true;
  };

  // KEEP_OUT -> mask Keepout Filter, SPEED_ZONE -> mask Speed Filter cua Nav2
  // (robot/maps/keepout|speed/<map>.pgm); Nav2 dang chay thi nap lai ngay, khong thi dung khi
  // bat Navigation lan sau. NO_STOP khong co mask: chan endpoint ngay tren Web (handleSendGoal).
  const refreshNav2Keepout = (prefix) => {
    return updateRos2KeepoutMask(mapConfig.mapId)
      .then((res) =>
        setNavStatus(
          `${prefix} • ${res?.keepout_zones ?? 0} vùng cấm, ${res?.speed_zones ?? 0} vùng giới hạn tốc độ ${res?.reloaded ? 'đã áp dụng ngay' : 'sẽ áp dụng khi bật chế độ tự đi'
          }`
        )
      )
      .catch((err) => {
        console.warn('[AdminPhysicalMapTab] Cập nhật mask vùng lỗi:', err.message);
        setNavStatus(`${prefix} • Chưa áp dụng được vùng cấm/giới hạn cho robot: ${err.message}`);
      });
  };

  const handleSaveZones = async () => {
    if (!isZoneSpeedValid) return;
    setIsSavingZones(true);
    let savedAny = false;
    const roomSaves = Promise.allSettled([...dirtyRooms.values()].map(saveRoom));
    try {
      if (hasUnsavedZones) {
        const dirty = dirtyZonesRef.current;
        const pending = zones.filter((zone) => dirty.has(zone.id));
        const results = await Promise.allSettled(pending.map((zone) => {
          const edit = dirty.get(zone.id);
          return queueAnnotationWrite(`zone:${zone.id}`, () => saveZone({ ...zone, map_id: mapConfig.mapId })).then(() => {
            savedAny = true;
            if (dirty.get(zone.id) === edit) dirty.delete(zone.id);
          });
        }));
        if (dirtyZonesRef.current === dirty) setHasUnsavedZones(dirty.size > 0);
        const failure = results.find((result) => result.status === 'rejected');
        if (failure) throw failure.reason;
        if (savedAny) await Promise.all([publishSavedZones(), refreshNav2Keepout('Đã lưu vùng chức năng')]);
      }
    } catch (err) {
      console.warn('[AdminPhysicalMapTab] Failed to save zones:', err);
      if (savedAny) await Promise.all([publishSavedZones(), refreshNav2Keepout('Đã đồng bộ các vùng lưu thành công')]);
      rejectZoneRule(err.message);
    } finally {
      const results = await roomSaves;
      const failure = results.find((result) => result.status === 'rejected');
      if (viewConfigRef.current.mapId === mapConfig.mapId) {
        if (failure) rejectZoneRule(`Chưa lưu được phòng: ${failure.reason.message}`);
        else if (results.length) {
          const message = results.map((result) => result.value).filter(Boolean).join(' ');
          setNavStatus(`Đã lưu tên và vùng phòng. ${message}`.trim());
        }
      }
      setIsSavingZones(false);
    }
  };

  const handleSaveAllMapItems = async () => {
    const tasks = [];
    if (hasUnsavedEndpoints) tasks.push(handleSaveEndpoints());
    if (hasUnsavedMapZones && isZoneSpeedValid) tasks.push(handleSaveZones());
    await Promise.all(tasks);
  };

  const handleDeleteZone = (id, { skipHistory = false } = {}) => {
    const target = zones.find((z) => z.id === id);
    if (target && !skipHistory) {
      pushMapUndo({ type: 'DELETE_ZONE', zone: cloneMapAnnotation(target) });
    }
    if (target?.type === ROOM_ZONE.type) {
      const dirtyRoom = dirtyRooms.get(id);
      setZones((current) => current.filter((zone) => zone.id !== id));
      setSelectedZone((current) => current?.id === id ? null : current);
      setDirtyRooms((current) => {
        const next = new Map(current);
        next.delete(id);
        return next;
      });
      queueAnnotationWrite(`zone:${id}`, () => deleteZone(id).catch((err) => {
        if (err.status !== 404) throw err;
      })).then((result) => {
        syncRoomWaypoint(result?.room_waypoint_id, null, target.map_id);
        if (viewConfigRef.current.mapId === target.map_id) setNavStatus(`Đã xóa phòng “${target.name}”`);
      }).catch((err) => {
        if (viewConfigRef.current.mapId !== target.map_id) return;
        setZones((current) => current.some((zone) => zone.id === id) ? current : [...current, target]);
        if (dirtyRoom) setDirtyRooms((current) => new Map(current).set(id, dirtyRoom));
        rejectZoneRule(`Chưa xóa được phòng “${target.name}”: ${err.message}`);
      });
      return;
    }
    const nextList = zones.filter((z) => z.id !== id);
    setZones(nextList);
    if (selectedZone?.id === id) {
      setSelectedZone(null);
    }
    const pendingEdit = dirtyZonesRef.current.get(id);
    dirtyZonesRef.current.delete(id);
    setHasUnsavedZones(dirtyZonesRef.current.size > 0);

    queueAnnotationWrite(`zone:${id}`, () => deleteZone(id))
      .then(() => Promise.all([publishSavedZones(), refreshNav2Keepout(`Đã xóa vùng "${target?.name || id}"`)]))
      .catch((err) => {
        if (viewConfigRef.current.mapId !== mapConfig.mapId) return;
        if (err.status !== 404 && target) {
          setZones((current) => current.some((zone) => zone.id === id) ? current : [...current, target]);
          if (pendingEdit) markZoneDirty(id);
        }
        rejectZoneRule(`Chưa xóa được vùng: ${err.message}`);
      });
  };

  // ==========================================
  // RENDER CANVAS CHINH
  // ==========================================
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const width = canvas.width;
    const height = canvas.height;

    // Bat che do lam min do hoa Canvas
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';

    // Leave unknown cells transparent over the shared 2D map backdrop.
    if (mapSchematic && !hideUnknown) ctx.clearRect(0, 0, width, height);
    else {
      ctx.fillStyle = mapSchematic ? '#FAF6EB' : '#0F172A';
      ctx.fillRect(0, 0, width, height);
    }

    const frame = mapFrame(width, height, viewConfig);
    const { scale, offsetX, offsetY, roomW, roomH, displayBounds } = frame;

    if (!mapSchematic && scannedBounds && !hideUnknown) {
      // Paint the backing in screen coordinates so it stays upright when the layers rotate.
      const padding = 8;
      ctx.fillStyle = '#C9CDD4';
      ctx.fillRect(displayBounds.x - padding, displayBounds.y - padding,
        displayBounds.width + padding * 2, displayBounds.height + padding * 2);
    }

    // Rotate the background and all map overlays as one view. Pointer events invert this transform.
    ctx.save();
    if (rotationRadians) {
      ctx.translate(width / 2, height / 2);
      ctx.rotate(rotationRadians);
      ctx.translate(-width / 2, -height / 2);
    }

    // 2. Tinh toan padding va ti le thu phong
    // (cung cong thuc voi worldToCanvas, gom ca zoom/keo map)
    if (mapSchematic) {
      drawMapSchematic(ctx, mapSchematic, frame);
    } else {
      if (!scannedBounds) {
        ctx.fillStyle = '#1E293B';
        ctx.fillRect(offsetX, offsetY, roomW, roomH);
      }
      if (displayMapImage) {
        ctx.save();
        ctx.globalAlpha = 0.95;
        // Phong to (moi o >= 3 px): ve o luoi sac net thay vi lam mo
        if (scale * (mapConfig.resolution || 0.05) >= 3) ctx.imageSmoothingEnabled = false;
        ctx.drawImage(displayMapImage, offsetX, offsetY, roomW, roomH);
        ctx.restore();
      }
      if (showGrid) drawMapGrid(ctx, frame, rotationRadians);
    }

    drawWifiHeatmap(ctx, heatmap.data, frame, mapConfig);

    // 3b. Lop costmap Nav2 (che do ROS 2): do = vat can/vung cam, cam = vung noi an toan
    const costmap = costmapRef.current;
    if (showCostmap && costmap && navigationMapReady) {
      const tl = worldToCanvas(costmap.originX, costmap.originY + costmap.heightM, width, height);
      const br = worldToCanvas(costmap.originX + costmap.widthM, costmap.originY, width, height);
      ctx.save();
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(costmap.canvas, tl.x, tl.y, br.x - tl.x, br.y - tl.y);
      ctx.restore();
    }

    const schematicLabels = [];
    // 4. VE CAC VUNG CHUC NANG (ZONES: KEEP-OUT, SPEED-ZONE, NO-STOP)
    if (showZones) {
      for (const zone of orderedZones) {
        const isSelected = selectedZone?.id === zone.id;
        const isRoom = zone.type === ROOM_ZONE.type;
        const template = zoneTemplate(zone.type);
        const annotation = mapSchematic && SCHEMATIC_ANNOTATIONS[zone.type];
        const color = annotation?.color || template.color;
        const fill = annotation ? `${color}25` : template.bgColor;
        if (isPolygonZone(zone)) {
          const points = zone.vertices.map((p) => worldToCanvas(p.x, p.y, width, height));
          drawPolygonZone(ctx, points, {
            color, label: isRoom || annotation ? null : zone.name, selected: isSelected, hatched: !isRoom && (!annotation || zone.type === 'KEEP_OUT'),
            selectedVertex: isSelected ? selectedZoneVertex : null,
            edgeHover: isSelected && zoneEdgeHover?.zoneId === zone.id ? {
              edgeIndex: zoneEdgeHover.edgeIndex,
              point: worldToCanvas(zoneEdgeHover.point.x, zoneEdgeHover.point.y, width, height),
            } : null,
            active: poseStatus === 'located' && zone.type === 'SPEED_ZONE' && isPointInZone(robotPose.x, robotPose.y, zone),
          });
          if (isRoom || annotation) {
            const anchor = isPointInZone(zone.x, zone.y, zone)
              ? worldToCanvas(zone.x, zone.y, width, height)
              : points.reduce((top, point) => point.y < top.y ? point : top);
            if (annotation) drawSchematicLabel(ctx, anchor, zone.name, zone.type, rotationRadians, schematicLabels, isRoom ? 0 : -12);
            else drawRoomLabel(ctx, anchor, zone.name, color);
          }
          continue;
        }
        const halfW = (Number(zone.width) || 1.0) / 2;
        const halfH = (Number(zone.height) || 1.0) / 2;
        const zx = Number(zone.x) || 0;
        const zy = Number(zone.y) || 0;

        const center = worldToCanvas(zx, zy, width, height);
        const zw = 2 * halfW * scale;
        const zh = 2 * halfH * scale;
        const tl = { x: -zw / 2, y: -zh / 2 };
        const br = { x: zw / 2, y: zh / 2 };
        ctx.save();
        ctx.translate(center.x, center.y);
        ctx.rotate(-normalizeZoneYaw(zone.yaw) * Math.PI / 180);

        const isKeepOut = zone.type === 'KEEP_OUT';
        const isSpeed = zone.type === 'SPEED_ZONE';

        // Nen vung. Xe dang trong vung giam toc => sang len + vien phat sang (de khan gia thay)
        const robotInsideSpeedZone = poseStatus === 'located' && isSpeed && isPointInZone(robotPose.x, robotPose.y, zone);
        ctx.fillStyle = robotInsideSpeedZone ? 'rgba(245, 158, 11, 0.42)' : fill;
        ctx.fillRect(tl.x, tl.y, zw, zh);
        if (robotInsideSpeedZone) {
          ctx.save();
          ctx.shadowColor = '#F59E0B';
          ctx.shadowBlur = 18;
          ctx.strokeStyle = '#FBBF24';
          ctx.lineWidth = 3;
          ctx.strokeRect(tl.x, tl.y, zw, zh);
          ctx.restore();
        }

        // Pattern soc chéo
        if (!isRoom && (!annotation || isKeepOut)) {
          ctx.save();
          ctx.beginPath();
          ctx.rect(tl.x, tl.y, zw, zh);
          ctx.clip();
          ctx.strokeStyle = isKeepOut
            ? 'rgba(239, 68, 68, 0.28)'
            : isSpeed
              ? 'rgba(245, 158, 11, 0.28)'
              : 'rgba(244, 63, 94, 0.28)';
          ctx.lineWidth = 1.2;
          for (let i = -zh; i <= zw; i += 12) {
            ctx.beginPath();
            ctx.moveTo(tl.x + i, tl.y);
            ctx.lineTo(tl.x + i + zh, tl.y + zh);
            ctx.stroke();
          }
          ctx.restore();
        }

        // Vien bao net dut
        ctx.save();
        ctx.strokeStyle = isSelected ? '#FFFFFF' : color;
        ctx.lineWidth = isSelected ? 2.2 : 1.2;
        ctx.setLineDash(isRoom ? [] : isKeepOut ? [6, 4] : isSpeed ? [5, 3] : [4, 3]);
        ctx.strokeRect(tl.x, tl.y, zw, zh);
        ctx.restore();

        // Neu duoc chon: Ve 4 goc handles
        if (isSelected) {
          ctx.fillStyle = '#FFFFFF';
          [tl.x, br.x].forEach((hx) => {
            [tl.y, br.y].forEach((hy) => {
              ctx.fillRect(hx - 5, hy - 5, 10, 10);
              ctx.strokeStyle = '#22D3EE';
              ctx.strokeRect(hx - 5, hy - 5, 10, 10);
            });
          });
          ctx.beginPath();
          ctx.moveTo(0, tl.y);
          ctx.lineTo(0, tl.y - 28);
          ctx.strokeStyle = '#22D3EE';
          ctx.stroke();
          ctx.beginPath();
          ctx.arc(0, tl.y - 28, 9, 0, Math.PI * 2);
          ctx.fillStyle = '#0891B2';
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = '#FFFFFF';
          ctx.font = 'bold 14px sans-serif';
          ctx.textAlign = 'center';
          ctx.fillText('↻', 0, tl.y - 23);
        }

        if (isRoom || annotation) {
          ctx.restore();
          if (annotation) drawSchematicLabel(ctx, center, zone.name, zone.type, rotationRadians, schematicLabels, isRoom ? 0 : -12);
          else drawRoomLabel(ctx, center, zone.name, color);
          continue;
        }

        // Nhãn tên vùng nhỏ gọn tinh tế
        const labelText = zone.name || (isKeepOut ? 'CẤM VÀO' : isSpeed ? `${zone.speed_limit}m/s` : 'CẤM DỪNG');
        ctx.fillStyle = isSelected ? '#0F172A' : 'rgba(15, 23, 42, 0.85)';
        const textW = Math.max(28, labelText.length * 5.2 + 8);
        ctx.fillRect(tl.x + 3, tl.y + 3, textW, 14);
        ctx.strokeStyle = color;
        ctx.lineWidth = 0.8;
        ctx.strokeRect(tl.x + 3, tl.y + 3, textW, 14);

        ctx.fillStyle = isSelected ? '#FFFFFF' : color;
        ctx.font = 'bold 9px sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(labelText.length > 20 ? labelText.slice(0, 18) + '...' : labelText, tl.x + 3 + textW / 2, tl.y + 13);
        ctx.restore();
      }
    }

    // 4b. Vung dang ve bang chuot (chua tha): khung net dut + kich thuoc
    if (zoneDraft?.vertices) {
      drawPolygonZone(ctx, zoneDraft.vertices.map((p) => worldToCanvas(p.x, p.y, width, height)), {
        color: zoneTemplate(zoneDraft.type).color, draft: true,
        hover: zoneDraft.cursor && worldToCanvas(zoneDraft.cursor.x, zoneDraft.cursor.y, width, height),
      });
    } else if (zoneDraft) {
      const { a, b } = zoneDraft;
      const tl = worldToCanvas(Math.min(a.x, b.x), Math.max(a.y, b.y), width, height);
      const br = worldToCanvas(Math.max(a.x, b.x), Math.min(a.y, b.y), width, height);
      const tmpl = zoneTemplate(zoneDraft.type);
      ctx.save();
      ctx.fillStyle = tmpl.bgColor;
      ctx.fillRect(tl.x, tl.y, br.x - tl.x, br.y - tl.y);
      ctx.strokeStyle = tmpl.color;
      ctx.lineWidth = 2;
      ctx.setLineDash([6, 4]);
      ctx.strokeRect(tl.x, tl.y, br.x - tl.x, br.y - tl.y);
      ctx.setLineDash([]);
      ctx.font = 'bold 10px sans-serif';
      ctx.textAlign = 'left';
      ctx.fillStyle = tmpl.color;
      ctx.fillText(
        `${tmpl.badge} ${Math.abs(a.x - b.x).toFixed(2)} x ${Math.abs(a.y - b.y).toFixed(2)} m`,
        tl.x + 4,
        Math.max(12, tl.y - 5)
      );
      ctx.restore();
    }

    // 5. Ve tia Laser RPLiDAR thoi gian thuc
    const [robotX, robotY] = hasEscortPose ? escortPosition : [robotPose.x, robotPose.y];
    const { x: rpx, y: rpy } = worldToCanvas(robotX, robotY, width, height);
    const goalOnMap = !isNavigating && escortOnMap
      ? { x: escortOnMap.target[0], y: escortOnMap.target[1] }
      : selectedGoal;
    const effectiveYaw = robotPose.yaw + (invertHeading ? Math.PI : 0);

    const liveEndpointScan = navigationMapReady && (connectionMode !== 'pi5' || isLocalized) ? endpointScanRef.current : null;
    const now = Date.now();
    const mappedScan = liveEndpointScan && now - liveEndpointScan.receivedAt < ENDPOINT_SCAN_MAX_AGE_MS ? liveEndpointScan : null;
    if (showLaserScan && hasRobotPose && displayScan && now - displayScan.receivedAt < ENDPOINT_SCAN_MAX_AGE_MS) {
      const rayStroke = 'rgba(34, 211, 238, 0.12)';
      const dotFill = mapSchematic ? '#e44928' : 'rgba(34, 211, 238, 0.8)';
      const dotRadius = mapSchematic ? 1.4 : 1.6;
      ctx.save();
      ctx.lineWidth = 1;
      const rayOrigin = worldToCanvas(displayScan.pose.x, displayScan.pose.y, width, height);
      for (const hit of displayScan.hits) {
        if (!hit) continue;
        const { x: lpx, y: lpy } = worldToCanvas(hit.x, hit.y, width, height);

        if (showLaserRays) {
          ctx.beginPath();
          ctx.moveTo(rayOrigin.x, rayOrigin.y);
          ctx.lineTo(lpx, lpy);
          ctx.strokeStyle = rayStroke;
          ctx.stroke();
        }

        ctx.beginPath();
        ctx.arc(lpx, lpy, dotRadius, 0, Math.PI * 2);
        ctx.fillStyle = dotFill;
        ctx.fill();
      }
      ctx.restore();
    }

    // 7. Ve cac diem moc cua ban do
    if (showEndpoints && endpoints.length > 0) {
      for (const ep of endpoints) {
        const { x: wpx, y: wpy } = worldToCanvas(ep.x, ep.y, width, height);
        const isSelected = selectedEndpoint?.id === ep.id;
        const isHovered = hoveredEndpointId === ep.id;
        const isNavTarget = (isNavigating && navigatingEndpointId === ep.id) ||
          ((isNavigating || escortOnMap) && goalOnMap && Math.hypot(ep.x - goalOnMap.x, ep.y - goalOnMap.y) < 0.15);
        const tmpl = getEndpointTemplateInfo(ep.type);
        const epColor = (mapSchematic && SCHEMATIC_ANNOTATIONS[tmpl.type]?.color) || tmpl.color || ep.color || '#3B82F6';

        // Endpoint sat vat can (< 25 cm): ve vong quay dau mau vang => xe toi do khong xoay duoc
        const epClearance = endpointObstacleClearance(navigationRef.current.costmap, mappedScan, ep.x, ep.y, now);
        if (epClearance < TURN_CLEARANCE_M) {
          const edge = worldToCanvas(ep.x + TURN_CLEARANCE_M, ep.y, width, height);
          ctx.save();
          ctx.beginPath();
          ctx.arc(wpx, wpy, Math.max(10, Math.abs(edge.x - wpx)), 0, Math.PI * 2);
          ctx.fillStyle = 'rgba(245, 158, 11, 0.10)';
          ctx.fill();
          ctx.strokeStyle = '#F59E0B';
          ctx.lineWidth = 1.5;
          ctx.setLineDash([3, 3]);
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.font = 'bold 9px sans-serif';
          ctx.textAlign = 'center';
          ctx.fillStyle = mapSchematic ? '#895209' : '#FBBF24';
          ctx.fillText(`Sát vật · ${Math.round(epClearance * 100)} cm`, wpx, wpy + 26);
          ctx.restore();
        }

        // Halo khi dang di toi, hover hoac duoc chon
        if (isNavTarget) {
          ctx.beginPath();
          ctx.arc(wpx, wpy, 16, 0, Math.PI * 2);
          ctx.strokeStyle = '#22D3EE';
          ctx.lineWidth = 2.5;
          ctx.setLineDash([4, 3]);
          ctx.stroke();
          ctx.setLineDash([]);
        } else if (isHovered) {
          ctx.beginPath();
          ctx.arc(wpx, wpy, 14, 0, Math.PI * 2);
          ctx.strokeStyle = '#38BDF8';
          ctx.lineWidth = 1.8;
          ctx.stroke();
        } else if (isSelected) {
          ctx.beginPath();
          ctx.arc(wpx, wpy, 13, 0, Math.PI * 2);
          ctx.strokeStyle = epColor;
          ctx.lineWidth = 1.4;
          ctx.setLineDash([3, 2]);
          ctx.stroke();
          ctx.setLineDash([]);
        }

        if (mapSchematic) {
          drawSchematicEndpoint(ctx, { x: wpx, y: wpy }, ep.name, tmpl.type, rotationRadians, schematicLabels, isNavTarget || isHovered || isSelected);
          continue;
        }

        // Diem tron filled
        ctx.beginPath();
        ctx.arc(wpx, wpy, isNavTarget ? 8.0 : isHovered ? 6.5 : isSelected ? 6.5 : 5.0, 0, Math.PI * 2);
        ctx.fillStyle = isNavTarget ? '#22D3EE' : epColor;
        ctx.fill();
        ctx.strokeStyle = '#FFFFFF';
        ctx.lineWidth = isNavTarget ? 2.0 : 1.5;
        ctx.stroke();

        // Nhãn tên điểm mốc nhỏ gọn, tinh tế
        const pointName = ep.name || 'Điểm mốc';
        const nameText = isNavTarget ? `Đích · ${pointName}` : pointName;
        const badgeW = Math.max(22, nameText.length * 5.2 + 12);
        const badgeH = 14;
        const bx = wpx - badgeW / 2;
        const by = wpy - 20;

        ctx.fillStyle = isNavTarget ? '#083344' : isSelected ? '#252823' : isHovered ? '#1E293B' : '#0F172A';
        ctx.fillRect(bx, by, badgeW, badgeH);
        ctx.strokeStyle = isNavTarget ? '#22D3EE' : isSelected ? epColor : isHovered ? '#38BDF8' : '#475569';
        ctx.lineWidth = isNavTarget ? 1.5 : 0.8;
        ctx.strokeRect(bx, by, badgeW, badgeH);

        // Dot mau loai
        ctx.beginPath();
        ctx.arc(bx + 4.5, by + badgeH / 2, 2.0, 0, Math.PI * 2);
        ctx.fillStyle = isNavTarget ? '#22D3EE' : epColor;
        ctx.fill();

        ctx.fillStyle = isNavTarget ? '#67E8F9' : isSelected || isHovered ? '#FFFFFF' : '#CBD5E1';
        ctx.font = 'bold 8.5px sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(nameText.length > 22 ? nameText.slice(0, 20) + '...' : nameText, bx + badgeW / 2 + 2, by + 10);
      }
    }

    if (activeRouteOnMap?.points?.length) {
      const points = activeRouteOnMap.points.map((point) => worldToCanvas(point.x, point.y, width, height));
      const target = points[activeRouteOnMap.point_index];
      ctx.save();
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      if (mapSchematic) drawSchematicRoute(ctx, points, true);
      else {
        ctx.strokeStyle = '#16A34A';
        ctx.lineWidth = 5;
        ctx.beginPath();
        ctx.moveTo(points[0].x, points[0].y);
        points.slice(1).forEach((point) => ctx.lineTo(point.x, point.y));
        ctx.stroke();
      }
      const routeColor = mapSchematic ? SCHEMATIC_ANNOTATIONS.ROUTE.color : '#098453';
      for (const point of points) {
        if (point === target) continue;
        ctx.beginPath();
        ctx.arc(point.x, point.y, 4, 0, Math.PI * 2);
        ctx.fillStyle = '#FFFFFF';
        ctx.fill();
        ctx.strokeStyle = routeColor;
        ctx.lineWidth = 2;
        ctx.stroke();
      }
      if (target) {
        ctx.translate(target.x, target.y);
        ctx.rotate(-rotationRadians);
        ctx.beginPath();
        ctx.arc(0, 0, 13, 0, Math.PI * 2);
        ctx.fillStyle = routeColor;
        ctx.fill();
        ctx.strokeStyle = '#FFFFFF';
        ctx.lineWidth = 2.5;
        ctx.stroke();
        ctx.font = 'bold 12px system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = '#FFFFFF';
        ctx.fillText(String(activeRouteOnMap.point_index + 1), 0, 0, 21);
      }
      ctx.restore();
    }

    const plannedPath = isNavigating ? navPath : escortOnMap?.path;
    if (plannedPath?.length) {
      ctx.save();
      ctx.setLineDash([7, 5]);
      ctx.strokeStyle = '#22D3EE';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      if (hasRobotPose || hasEscortPose) ctx.moveTo(rpx, rpy);
      for (const [x, y] of plannedPath) {
        const point = worldToCanvas(x, y, width, height);
        ctx.lineTo(point.x, point.y);
      }
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = '#22D3EE';
      for (const [x, y] of plannedPath.slice(0, -1)) {
        const point = worldToCanvas(x, y, width, height);
        ctx.beginPath();
        ctx.arc(point.x, point.y, 3.5, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    const route = routeDraft?.execution_config?.route;
    const routeOnMap = !routeEditingLocked && route?.map_id === mapConfig.mapId ? route : null;
    const routePreview = !routeEditingLocked && isPickingRoute && dragState?.type === 'ROUTE_POINT' ? dragState.preview : null;
    const routePoints = routePreview || routeOnMap?.points || [];
    const routeCanvasPoints = routePoints.map((p) => worldToCanvas(p.x, p.y, width, height));
    if (mapSchematic) drawSchematicRoute(ctx, routeCanvasPoints);
    else if (routeCanvasPoints.length > 1) {
      ctx.save();
      ctx.strokeStyle = '#22D3EE';
      ctx.lineWidth = 3;
      ctx.setLineDash([8, 5]);
      ctx.beginPath();
      ctx.moveTo(routeCanvasPoints[0].x, routeCanvasPoints[0].y);
      routeCanvasPoints.slice(1).forEach((point) => ctx.lineTo(point.x, point.y));
      ctx.stroke();
      ctx.restore();
    }
    if (routeOnMap && !routePreview && invalidRouteLegs.length) {
      ctx.save();
      ctx.strokeStyle = '#E11D48';
      ctx.lineWidth = 4;
      ctx.beginPath();
      invalidRouteLegs.forEach(({ index }) => {
        ctx.moveTo(routeCanvasPoints[index].x, routeCanvasPoints[index].y);
        ctx.lineTo(routeCanvasPoints[index + 1].x, routeCanvasPoints[index + 1].y);
      });
      ctx.stroke();
      ctx.restore();
    }

    // 8. Ve Diem Dich Den (Selected Goal)
    if (goalOnMap) {
      const { x: gpx, y: gpy } = worldToCanvas(goalOnMap.x, goalOnMap.y, width, height);

      ctx.beginPath();
      ctx.arc(gpx, gpy, 12, 0, Math.PI * 2);
      ctx.strokeStyle = '#EF4444';
      ctx.lineWidth = 2.5;
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(gpx, gpy, 4, 0, Math.PI * 2);
      ctx.fillStyle = '#EF4444';
      ctx.fill();

      ctx.fillStyle = '#EF4444';
      ctx.font = 'bold 11px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(`Mục tiêu (${goalOnMap.x.toFixed(2)}, ${goalOnMap.y.toFixed(2)})`, gpx, gpy - 16);
    }

    if (hasRobotPose || hasEscortPose) {
      const estimated = poseStatus !== 'located';
      const offset = drawMapRobot(ctx, {
        x: rpx, y: rpy, scale, yaw: hasRobotPose ? effectiveYaw : null, estimated,
      });
      if (mapSchematic) {
        drawSchematicLabel(ctx, { x: rpx, y: rpy }, selectedRobotId, estimated ? 'ESTIMATE' : 'ROBOT',
          rotationRadians, schematicLabels, offset);
      }
    }

    // 9b. Vi tri ban dau dang chon (2D Pose Estimate): vong tron + mui ten huong dau xe
    if (poseDraft) {
      const { x: dpx, y: dpy } = worldToCanvas(poseDraft.x, poseDraft.y, width, height);
      const arrowLen = 0.45 * scale;
      const ax = dpx + arrowLen * Math.cos(poseDraft.yaw);
      const ay = dpy - arrowLen * Math.sin(poseDraft.yaw);

      ctx.beginPath();
      ctx.arc(dpx, dpy, 0.22 * scale, 0, Math.PI * 2);
      ctx.strokeStyle = '#22C55E';
      ctx.lineWidth = 2;
      ctx.setLineDash([4, 3]);
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.beginPath();
      ctx.moveTo(dpx, dpy);
      ctx.lineTo(ax, ay);
      ctx.strokeStyle = '#22C55E';
      ctx.lineWidth = 3;
      ctx.stroke();

      const head = 9;
      ctx.beginPath();
      ctx.moveTo(ax, ay);
      ctx.lineTo(ax - head * Math.cos(poseDraft.yaw - 0.45), ay + head * Math.sin(poseDraft.yaw - 0.45));
      ctx.lineTo(ax - head * Math.cos(poseDraft.yaw + 0.45), ay + head * Math.sin(poseDraft.yaw + 0.45));
      ctx.closePath();
      ctx.fillStyle = '#22C55E';
      ctx.fill();

      ctx.fillStyle = '#22C55E';
      ctx.font = 'bold 10px monospace';
      ctx.textAlign = 'center';
      ctx.fillText(
        `Start (${poseDraft.x.toFixed(2)}, ${poseDraft.y.toFixed(2)}, ${((poseDraft.yaw * 180) / Math.PI).toFixed(0)}°)`,
        dpx,
        dpy + 0.22 * scale + 14
      );
    }

    if (!mapSchematic) {
      const { x: opx, y: opy } = worldToCanvas(0.0, 0.0, width, height);
      ctx.beginPath();
      ctx.arc(opx, opy, 4, 0, Math.PI * 2);
      ctx.fillStyle = '#10B981';
      ctx.fill();
      ctx.font = 'bold 9px monospace';
      ctx.fillText('Gốc map (0,0)', opx + 6, opy + 12);
    }

    if (routeCanvasPoints.length) {
      const closed = routeIsClosed(routePoints);
      const invalidPoints = new Set(invalidRoutePoints.map(({ index }) => index));
      ctx.save();
      ctx.lineWidth = 2;
      routeCanvasPoints.forEach((point, index) => {
        if (index && !mapSchematic) {
          const previous = routeCanvasPoints[index - 1];
          const angle = Math.atan2(point.y - previous.y, point.x - previous.x);
          const x = (point.x + previous.x) / 2, y = (point.y + previous.y) / 2;
          ctx.strokeStyle = '#22D3EE';
          ctx.beginPath(); ctx.moveTo(x, y);
          ctx.lineTo(x - 10 * Math.cos(angle - 0.5), y - 10 * Math.sin(angle - 0.5));
          ctx.moveTo(x, y); ctx.lineTo(x - 10 * Math.cos(angle + 0.5), y - 10 * Math.sin(angle + 0.5)); ctx.stroke();
        }
        if (closed && index === routeCanvasPoints.length - 1) return;
        // Keep the text upright even on automatically straightened maps.
        ctx.save();
        ctx.translate(point.x, point.y);
        ctx.rotate(-rotationRadians);
        ctx.translate(-point.x, -point.y);
        if (!routePreview && invalidPoints.has(index)) {
          ctx.beginPath(); ctx.arc(point.x, point.y, 16, 0, Math.PI * 2);
          ctx.strokeStyle = '#E11D48'; ctx.stroke();
        }
        if (routePoints[index].id === selectedRoutePointId) {
          ctx.beginPath(); ctx.arc(point.x, point.y, 19, 0, Math.PI * 2);
          ctx.strokeStyle = '#FCD34D'; ctx.stroke();
        }
        ctx.beginPath(); ctx.arc(point.x, point.y, 12, 0, Math.PI * 2);
        const isStart = index === 0, isEnd = !closed && index === routeCanvasPoints.length - 1;
        const color = isStart ? '#059669' : isEnd ? '#E11D48' : '#0E7490';
        ctx.fillStyle = color; ctx.fill(); ctx.strokeStyle = '#FFFFFF'; ctx.stroke();
        ctx.fillStyle = '#FFFFFF'; ctx.font = 'bold 11px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(String(index + 1), point.x, point.y);
        if (isStart || isEnd) {
          const label = routePointRole(routePoints, index, language);
          ctx.font = 'bold 12px sans-serif';
          const labelWidth = ctx.measureText(label).width + 12;
          ctx.fillStyle = color;
          ctx.fillRect(point.x - labelWidth / 2, point.y - 35, labelWidth, 18);
          ctx.fillStyle = '#FFFFFF'; ctx.fillText(label, point.x, point.y - 26);
        }
        ctx.restore();
      });
      ctx.restore();
    }
    ctx.restore();
  }, [
    language,
    hasRobotPose,
    hasEscortPose,
    poseStatus,
    selectedRobotId,
    displayMapImage,
    mapSchematic,
    heatmap.data,
    hideUnknown,
    hideRasterUnknown,
    showGrid,
    scannedBounds,
    rotationRadians,
    mapConfig,
    showCostmap,
    costmapVersion,
    connectionMode,
    robotPose,
    displayScan,
    navigationMapReady,
    isLocalized,
    showLaserScan,
    showLaserRays,
    showZones,
    showEndpoints,
    navPath,
    selectedGoal,
    endpoints,
    orderedZones,
    selectedEndpoint,
    selectedZone,
    selectedZoneVertex,
    zoneEdgeHover,
    invertHeading,
    poseDraft,
    worldToCanvas,
    isNavigating,
    navigatingEndpointId,
    hoveredEndpointId,
    zoneDraft,
    routeDraft,
    isPickingRoute,
    dragState,
    selectedRoutePointId,
    invalidRoutePoints,
    invalidRouteLegs,
    activeRouteOnMap,
    escortOnMap,
    routeEditingLocked,
    canvasSize,
    viewConfig,
  ]);

  // Lan chuot tren map = zoom quanh con tro. Gan listener thuong (passive: false) vi onWheel cua
  // React la passive -> khong chan duoc cuon trang.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return undefined;
    const onWheel = (e) => {
      e.preventDefault();
      const config = viewConfigRef.current;
      const point = mapPointerPosition(e, canvas, config.rotationRadians);
      if (!point) return;
      const factor = wheelZoomFactor(e.deltaY, e.deltaMode);
      setMapView((v) => zoomViewAt(v, factor, point.x, point.y, canvas.width, canvas.height, config));
    };
    canvas.addEventListener('wheel', onWheel, { passive: false });
    return () => canvas.removeEventListener('wheel', onWheel);
  }, []);

  // ==========================================
  // TUONG TAC CHUOT (SELECT, DRAG & DROP)
  // ==========================================
  const updateRoutePoints = (previousPoints, points) => setRouteDraft((previous) => {
    const route = previous?.execution_config?.route;
    if (routeEditingLocked || route?.points !== previousPoints) return previous;
    return { ...previous, execution_config: { ...previous.execution_config, route: { ...route, points } } };
  });

  const handleDeleteRoutePoint = (pointId) => {
    if (routeEditingLocked || draftRoute?.map_id !== mapConfig.mapId || dragState?.type === 'ROUTE_POINT') return;
    const points = removeRoutePoint(draftRoute.points, pointId);
    if (points === draftRoute.points) return;
    updateRoutePoints(draftRoute.points, points);
    setSelectedRoutePointId(null);
    setRouteInsertBefore(null);
    setNavStatus('Đã xóa điểm khỏi tuyến.');
  };

  const handleRoutePointKeyDown = (e) => {
    if (e.key === 'Escape' && dragState?.type === 'ROUTE_POINT') {
      e.preventDefault();
      handleCanvasPointerCancel();
      return;
    }
    if (e.key !== 'Delete' || e.repeat || e.altKey || e.ctrlKey || e.metaKey || selectedRoutePointIndex < 0
      || e.target.isContentEditable || e.target.closest?.('input, textarea, select')) return;
    e.preventDefault();
    e.stopPropagation();
    handleDeleteRoutePoint(selectedRoutePointId);
  };

  const routeCanvasTarget = (points, pointer, canvas) => {
    const drawn = points.map(({ x, y }) => worldToCanvas(x, y, canvas.width, canvas.height));
    const count = routeIsClosed(points) ? drawn.length - 1 : drawn.length;
    let pointIndex = -1;
    let distance = 12;
    for (let index = 0; index < count; index += 1) {
      const gap = Math.hypot(pointer.x - drawn[index].x, pointer.y - drawn[index].y);
      if (gap > distance || (gap === distance && pointIndex >= 0)) continue;
      pointIndex = index;
      distance = gap;
    }
    if (pointIndex >= 0) return { pointIndex };

    let edge = null;
    distance = 8;
    for (let index = 1; index < drawn.length; index += 1) {
      const projected = closestPointOnSegment(pointer, drawn[index - 1], drawn[index]);
      const gap = Math.hypot(pointer.x - projected.x, pointer.y - projected.y);
      if (gap > distance || (gap === distance && edge)) continue;
      edge = { insertBefore: index, projected };
      distance = gap;
    }
    return { pointIndex, ...edge };
  };

  const routeDragPoints = (drag, pointer, canvas) => {
    if (!pointer) return drag.preview;
    const { worldX, worldY } = canvasToWorld(pointer.x, pointer.y, canvas.width, canvas.height);
    const origin = drag.base[drag.index];
    return relocateRoutePoint(drag.base, drag.index,
      Number((origin.x + worldX - drag.startWorld.x).toFixed(3)),
      Number((origin.y + worldY - drag.startWorld.y).toFixed(3)));
  };

  const handleCanvasMouseDown = (e) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const point = mapPointerPosition(e, canvas, rotationRadians);
    if (!point) return;
    const { x: canvasX, y: canvasY } = point;
    e.currentTarget.focus({ preventScroll: true });
    e.currentTarget.setPointerCapture?.(e.pointerId);
    zoneEditRef.current = null;
    setZoneEdgeHover(null);
    const { worldX, worldY } = canvasToWorld(canvasX, canvasY, canvas.width, canvas.height);

    // Chuot phai / chuot giua = keo map (dung duoc ca khi dang o che do ghim/ve vung/dat vi tri)
    if (e.button === 1 || e.button === 2) {
      e.preventDefault();
      panLastRef.current = { x: canvasX, y: canvasY };
      setDragState({ type: 'PAN' });
      isDraggingRef.current = true;
      return;
    }

    if (isPickingRoute && draftRoute?.map_id === mapConfig.mapId) {
      if (routeEditingLocked) {
        setNavStatus(routeLockMessage);
        return;
      }
      const original = draftRoute.points;
      const closed = routeIsClosed(original);
      const target = routeInsertBefore === null ? routeCanvasTarget(original, point, canvas) : { pointIndex: -1 };
      const { pointIndex, projected } = target;
      const insertBefore = routeInsertBefore ?? target.insertBefore ?? null;
      if (closed && pointIndex < 0 && insertBefore === null) {
        setNavStatus('Chọn một đoạn của tuyến để chèn điểm.');
        return;
      }
      try {
        let base = original;
        const added = pointIndex < 0;
        const index = added ? insertBefore ?? original.length : pointIndex;
        if (added) {
          const ep = insertBefore === null ? endpoints.find((item) => {
            const position = worldToCanvas(item.x, item.y, canvas.width, canvas.height);
            return Math.hypot(canvasX - position.x, canvasY - position.y) <= 18;
          }) : null;
          const position = projected
            ? canvasToWorld(projected.x, projected.y, canvas.width, canvas.height)
            : { worldX, worldY };
          base = pickRoutePoints(original, routePoint(ep?.x ?? position.worldX, ep?.y ?? position.worldY, ep), false, insertBefore);
        }
        const id = base[index].id;
        const closeOnClick = !added && index === 0 && !closed && original.length > 1 && id === selectedRoutePointId;
        setSelectedRoutePointId(id);
        clickStartRef.current = { type: 'ROUTE_POINT', startX: canvasX, startY: canvasY, hasMoved: false };
        setDragState({
          type: 'ROUTE_POINT', index, added, insertBefore, closeOnClick, original, base, preview: base,
          startWorld: { x: worldX, y: worldY },
        });
        isDraggingRef.current = true;
      } catch (err) { setNavStatus(err.message); }
      return;
    }

    // 0. Che do Dat vi tri ban dau: click = vi tri, keo = huong dau xe
    if (isPoseSetMode) {
      setPoseDraft({ x: worldX, y: worldY, yaw: robotPose.yaw });
      setDragState({ type: 'POSE', mouseStartX: canvasX, mouseStartY: canvasY });
      isDraggingRef.current = true;
      return;
    }

    // 0b. Che do Ghim Endpoint: Click de dat endpoint moi ngay tai vi tri click tren ban do
    if (isAddEndpointMode) {
      const point = { x: worldX, y: worldY };
      if (addEndpointName) {
        const issue = validateRoutePoint(point, TURN_CLEARANCE_M);
        if (issue) {
          rejectZoneRule(issue);
          return;
        }
      }
      const added = handleAddEndpoint(addEndpointType, point, addEndpointName);
      if (added && addEndpointName) {
        setIsAddEndpointMode(false);
        setAddEndpointName(null);
      }
      return;
    }

    // 0c. Che do Ve vung: nhan chuot = 1 goc, keo toi goc doi dien, tha chuot = tao vung
    if (zoneDrawType) {
      const p = { x: Number(worldX.toFixed(3)), y: Number(worldY.toFixed(3)) };
      if (zoneDrawShape === 'polygon') {
        const vertices = zoneDraft?.vertices || [];
        if (vertices.length >= 3) {
          const first = worldToCanvas(vertices[0].x, vertices[0].y, canvas.width, canvas.height);
          if (Math.hypot(canvasX - first.x, canvasY - first.y) <= 12) {
            finishPolygon();
            return;
          }
        }
        if (vertices.length >= MAX_ZONE_VERTICES) {
          rejectZoneRule('Đa giác tối đa 64 đỉnh. Bấm Hoàn tất hoặc Bỏ đỉnh cuối để chỉnh lại.');
          return;
        }
        if (vertices.some((v) => Math.hypot(v.x - p.x, v.y - p.y) < 0.005)) return;
        setZoneDraft({ type: zoneDrawType, vertices: [...vertices, p], cursor: p });
        return;
      }
      setZoneDraft({ type: zoneDrawType, a: p, b: p });
      setDragState({ type: 'ZONE_DRAW' });
      isDraggingRef.current = true;
      return;
    }

    // 0d. Vung dang chon: nhan trung o vuong o goc (<= 8px) => keo de doi kich thuoc
    if (showZones && isPolygonZone(selectedZone)) {
      const vertex = selectedZone.vertices.findIndex((p) => {
        const c = worldToCanvas(p.x, p.y, canvas.width, canvas.height);
        return Math.hypot(canvasX - c.x, canvasY - c.y) <= 12;
      });
      if (vertex >= 0) {
        setSelectedZoneVertex(vertex);
        clickStartRef.current = { type: 'ZONE', startX: canvasX, startY: canvasY, hasMoved: false };
        setDragState({ type: 'ZONE_VERTEX', id: selectedZone.id, vertex, orig: selectedZone });
        isDraggingRef.current = true;
        return;
      }
      const edge = polygonEdgeAtPoint(
        selectedZone.vertices.map((p) => worldToCanvas(p.x, p.y, canvas.width, canvas.height)),
        { x: canvasX, y: canvasY }
      );
      if (edge) {
        const result = insertZoneVertex(selectedZone, edge.edgeIndex, { x: worldX, y: worldY });
        if (result.error) { rejectZoneRule(result.error); return; }
        setSelectedZone(result.zone);
        setSelectedZoneVertex(result.vertexIndex);
        setZones((prev) => prev.map((z) => z.id === selectedZone.id ? result.zone : z));
        zoneEditRef.current = result.zone;
        clickStartRef.current = { type: 'ZONE', startX: canvasX, startY: canvasY, hasMoved: false };
        // Commit on release, so one press can insert and drag without saving an intermediate shape.
        setDragState({
          type: 'ZONE_VERTEX', id: selectedZone.id, vertex: result.vertexIndex,
          orig: selectedZone, editBase: result.zone, inserted: true
        });
        isDraggingRef.current = true;
        return;
      }
    } else if (showZones && selectedZone) {
      const { scale } = transformWorldToCanvas(0, 0, canvas.width, canvas.height, viewConfig);
      const rotation = zoneRotationHandle(selectedZone, 28 / scale);
      const handle = worldToCanvas(rotation.x, rotation.y, canvas.width, canvas.height);
      if (Math.hypot(canvasX - handle.x, canvasY - handle.y) <= 12) {
        clickStartRef.current = { type: 'ZONE', startX: canvasX, startY: canvasY, hasMoved: false };
        setDragState({
          type: 'ZONE_ROTATE', id: selectedZone.id, orig: { ...selectedZone },
          startPoint: { x: worldX, y: worldY }
        });
        isDraggingRef.current = true;
        return;
      }
      const corners = zoneCorners(selectedZone);
      const center = worldToCanvas(selectedZone.x, selectedZone.y, canvas.width, canvas.height);
      const hit = Math.hypot(canvasX - center.x, canvasY - center.y) > 4 && Object.keys(corners).map((key) => {
        const c = worldToCanvas(corners[key].x, corners[key].y, canvas.width, canvas.height);
        return { key, distance: Math.hypot(canvasX - c.x, canvasY - c.y) };
      }).sort((a, b) => a.distance - b.distance).find((c) => c.distance <= 12)?.key;
      if (hit) {
        clickStartRef.current = { type: 'ZONE', startX: canvasX, startY: canvasY, hasMoved: false };
        setDragState({
          type: 'ZONE_RESIZE', id: selectedZone.id, corner: hit,
          orig: { ...selectedZone },
        });
        isDraggingRef.current = true;
        return;
      }
    }

    setSelectedZoneVertex(null);

    // 1. Kiem tra click trúng Endpoint (r <= 18px)
    if (showEndpoints) {
      for (const ep of endpoints) {
        const { x: epx, y: epy } = worldToCanvas(ep.x, ep.y, canvas.width, canvas.height);
        const dist = Math.hypot(canvasX - epx, canvasY - epy);
        if (dist <= 18) {
          selectMapEndpoint(ep);
          setMapItemsTab('WAYPOINTS');
          openPanelSection('MAP_ITEMS');
          clickStartRef.current = {
            type: 'ENDPOINT',
            ep,
            startX: canvasX,
            startY: canvasY,
            clientX: e.clientX,
            clientY: e.clientY,
            hasMoved: false,
          };
          setDragState({
            type: 'ENDPOINT',
            id: ep.id,
            mouseStartX: canvasX,
            mouseStartY: canvasY,
            initX: ep.x,
            initY: ep.y,
          });
          isDraggingRef.current = true;
          return;
        }
      }
    }

    // 2. Kiem tra click trúng Zone
    if (showZones) {
      for (let i = orderedZones.length - 1; i >= 0; i--) {
        const zone = orderedZones[i];
        if (isPointInZone(worldX, worldY, zone)) {
          setSelectedZone(zone);
          setSelectedEndpoint(null);
          setMapItemsTab('ZONES');
          openPanelSection('MAP_ITEMS');
          clickStartRef.current = {
            type: 'ZONE',
            zone,
            startX: canvasX,
            startY: canvasY,
            hasMoved: false,
          };
          setDragState({
            type: 'ZONE',
            id: zone.id,
            mouseStartX: canvasX,
            mouseStartY: canvasY,
            initX: zone.x,
            initY: zone.y,
            orig: { ...zone },
          });
          isDraggingRef.current = true;
          return;
        }
      }
    }

    // 3. Neu khong trung: Bo chon (Khong tu dong chay robot khi click vung trong); giu chuot keo = keo map
    setSelectedEndpoint(null);
    setSelectedZone(null);
    clickStartRef.current = null;
    panLastRef.current = { x: canvasX, y: canvasY };
    setDragState({ type: 'PAN' });
    isDraggingRef.current = true;
  };

  const handleCanvasMouseMove = (e) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const point = mapPointerPosition(e, canvas, rotationRadians);
    if (!point) return;
    const { x: canvasX, y: canvasY } = point;
    if (heatmap.cellAt) {
      setHoveredWifi(dragState || isPickingRoute || zoneDrawType || isPoseSetMode || isAddEndpointMode
        ? null : heatmap.cellAt(canvasToWorld(canvasX, canvasY, canvas.width, canvas.height)));
    }

    if (!dragState && isPickingRoute && draftRoute?.map_id === mapConfig.mapId) {
      const target = routeInsertBefore === null ? routeCanvasTarget(draftRoute.points, point, canvas) : null;
      setZoneCursor(target?.pointIndex >= 0 ? 'grab' : target?.insertBefore != null ? 'copy' : null);
      return;
    }

    if (zoneDrawType && zoneDrawShape === 'polygon' && zoneDraft?.vertices && !dragState) {
      const { worldX, worldY } = canvasToWorld(canvasX, canvasY, canvas.width, canvas.height);
      setZoneDraft((draft) => draft && { ...draft, cursor: { x: worldX, y: worldY } });
    }
    if (!dragState && showZones && isPolygonZone(selectedZone)) {
      const vertex = selectedZone.vertices.some((p) => {
        const c = worldToCanvas(p.x, p.y, canvas.width, canvas.height);
        return Math.hypot(canvasX - c.x, canvasY - c.y) <= 12;
      });
      const { worldX, worldY } = canvasToWorld(canvasX, canvasY, canvas.width, canvas.height);
      const edge = !vertex && polygonEdgeAtPoint(
        selectedZone.vertices.map((p) => worldToCanvas(p.x, p.y, canvas.width, canvas.height)),
        { x: canvasX, y: canvasY }
      );
      const canInsert = selectedZone.vertices.length < MAX_ZONE_VERTICES;
      if (edge && canInsert) {
        const p = canvasToWorld(edge.point.x, edge.point.y, canvas.width, canvas.height);
        setZoneEdgeHover({ zoneId: selectedZone.id, edgeIndex: edge.edgeIndex, point: { x: p.worldX, y: p.worldY } });
      } else setZoneEdgeHover(null);
      setZoneCursor(vertex ? 'crosshair' : edge ? (canInsert ? 'copy' : 'not-allowed')
        : isPointInZone(worldX, worldY, selectedZone) ? 'move' : null);
    } else if (!dragState && showZones && selectedZone) {
      const { scale } = transformWorldToCanvas(0, 0, canvas.width, canvas.height, viewConfig);
      const rotation = zoneRotationHandle(selectedZone, 28 / scale);
      const rh = worldToCanvas(rotation.x, rotation.y, canvas.width, canvas.height);
      const corner = Object.values(zoneCorners(selectedZone)).some((p) => {
        const c = worldToCanvas(p.x, p.y, canvas.width, canvas.height);
        return Math.hypot(canvasX - c.x, canvasY - c.y) <= 12;
      });
      const { worldX, worldY } = canvasToWorld(canvasX, canvasY, canvas.width, canvas.height);
      setZoneCursor(Math.hypot(canvasX - rh.x, canvasY - rh.y) <= 12 ? 'grab'
        : corner ? 'crosshair' : isPointInZone(worldX, worldY, selectedZone) ? 'move' : null);
    } else if (!dragState) setZoneCursor(null);

    // Kiem tra hover len Endpoint khi khong keo tha de tao con tro chuot pointer
    if (!dragState && showEndpoints) {
      let hovered = null;
      for (const ep of endpoints) {
        const { x: epx, y: epy } = worldToCanvas(ep.x, ep.y, canvas.width, canvas.height);
        if (Math.hypot(canvasX - epx, canvasY - epy) <= 18) {
          hovered = ep.id;
          break;
        }
      }
      setHoveredEndpointId(hovered);
    }

    if (!dragState) return;

    const gesture = clickStartRef.current;
    if (gesture) {
      const distance = gesture.type === 'ENDPOINT'
        ? Math.hypot(e.clientX - gesture.clientX, e.clientY - gesture.clientY)
        : Math.hypot(canvasX - gesture.startX, canvasY - gesture.startY);
      if (distance > 6) gesture.hasMoved = true;
    }

    if (dragState.type === 'ROUTE_POINT') {
      if (clickStartRef.current?.hasMoved) {
        const preview = routeDragPoints(dragState, point, canvas);
        setDragState((current) => current?.type === 'ROUTE_POINT' ? { ...current, preview } : current);
      }
      return;
    }

    if (dragState.type === 'PAN') {
      const last = panLastRef.current;
      panLastRef.current = { x: canvasX, y: canvasY };
      if (last) {
        const dx = canvasX - last.x;
        const dy = canvasY - last.y;
        setMapView((v) => panView(v, dx, dy, canvas.width, canvas.height, viewGeometry));
      }
      return;
    }

    if (dragState.type === 'POSE') {
      const dx = canvasX - dragState.mouseStartX;
      const dy = canvasY - dragState.mouseStartY;
      // Truc Y canvas huong xuong, truc Y the gioi huong len => dao dau dy
      if (Math.hypot(dx, dy) > 8) {
        setPoseDraft((prev) => (prev ? { ...prev, yaw: Math.atan2(-dy, dx) } : prev));
      }
      return;
    }

    if (['ZONE', 'ZONE_RESIZE', 'ZONE_ROTATE', 'ZONE_VERTEX'].includes(dragState.type) && !clickStartRef.current?.hasMoved) return;

    if (dragState.type === 'ZONE_VERTEX') {
      const { worldX, worldY } = canvasToWorld(canvasX, canvasY, canvas.width, canvas.height);
      const base = dragState.editBase || dragState.orig;
      const vertices = base.vertices.map((p, i) => i === dragState.vertex
        ? { x: Number(worldX.toFixed(3)), y: Number(worldY.toFixed(3)) } : p);
      const updated = { ...base, ...zoneFromVertices(vertices) };
      zoneEditRef.current = updated;
      setSelectedZone(updated);
      setZones((prev) => prev.map((z) => z.id === updated.id ? updated : z));
      return;
    }

    if (['ZONE_DRAW', 'ZONE_RESIZE', 'ZONE_ROTATE'].includes(dragState.type)) {
      const { worldX, worldY } = canvasToWorld(canvasX, canvasY, canvas.width, canvas.height);
      if (dragState.type === 'ZONE_DRAW') {
        setZoneDraft((prev) => (prev ? { ...prev, b: { x: worldX, y: worldY } } : prev));
      } else {
        const updated = {
          ...dragState.orig,
          ...(dragState.type === 'ZONE_ROTATE'
            ? rotateZoneFromPointer(dragState.orig, dragState.startPoint, { x: worldX, y: worldY }, e.shiftKey)
            : resizeZoneFromCorner(dragState.orig, dragState.corner, { x: worldX, y: worldY })),
        };
        zoneEditRef.current = updated;
        setSelectedZone(updated);
        setZones((prev) => prev.map((z) => (z.id === dragState.id ? updated : z)));
      }
      return;
    }

    const { scale } = transformWorldToCanvas(0, 0, canvas.width, canvas.height, viewConfig);
    const dxMeters = (canvasX - dragState.mouseStartX) / scale;
    const dyMeters = -(canvasY - dragState.mouseStartY) / scale;

    if (dragState.type === 'ENDPOINT') {
      if (!clickStartRef.current?.hasMoved) return;
      const newX = Number((dragState.initX + dxMeters).toFixed(2));
      const newY = Number((dragState.initY + dyMeters).toFixed(2));
      const updated = { ...selectedEndpoint, x: newX, y: newY };
      setSelectedEndpoint(updated);
      setEndpoints((prev) => prev.map((ep) => (ep.id === dragState.id ? updated : ep)));
      markEndpointDirty(dragState.id);
    } else if (dragState.type === 'ZONE') {
      const newX = Number((dragState.initX + dxMeters).toFixed(2));
      const newY = Number((dragState.initY + dyMeters).toFixed(2));
      const updated = translateZone(dragState.orig, newX - dragState.initX, newY - dragState.initY);
      zoneEditRef.current = updated;
      setSelectedZone(updated);
      setZones((prev) => prev.map((z) => (z.id === dragState.id ? updated : z)));
    }
  };

  const handleCanvasMouseUp = (event) => {
    const finishedDrag = dragState;
    const wasPoseDrag = finishedDrag?.type === 'POSE';
    const clickCandidate = clickStartRef.current;

    setDragState(null);
    isDraggingRef.current = false;
    clickStartRef.current = null;

    panLastRef.current = null;
    if (finishedDrag?.type === 'PAN') return;
    if (finishedDrag?.type === 'ROUTE_POINT') {
      const { original, base, index, added, insertBefore, closeOnClick } = finishedDrag;
      if (!isPickingRoute || draftRoute?.points !== original) return;
      const canvas = canvasRef.current;
      const pointer = event && canvas && mapPointerPosition(event, canvas, rotationRadians);
      const moved = clickCandidate && (clickCandidate.hasMoved || (pointer
        && Math.hypot(pointer.x - clickCandidate.startX, pointer.y - clickCandidate.startY) > 6));
      if (!moved && !added && !closeOnClick) {
        setNavStatus(`Đã chọn điểm ${index + 1}. Kéo để đổi vị trí hoặc nhấn Delete để xóa.`);
        return;
      }
      const points = moved ? routeDragPoints(finishedDrag, pointer, canvas) : base;
      const issue = validateRoutePoint(points[index]);
      if (issue) {
        if (added) setSelectedRoutePointId(null);
        setNavStatus(issue);
        return;
      }
      try {
        if (!moved && closeOnClick) {
          const closed = pickRoutePoints(original, original[0], true);
          updateRoutePoints(original, closed);
          if (closed !== original) setNavStatus('Đã khép kín tuyến và thêm chặng quay về điểm đầu.');
        } else {
          updateRoutePoints(original, points);
          setNavStatus(added
            ? (insertBefore === null ? `Đã thêm điểm ${index + 1}.` : `Đã chèn điểm ${index + 1} vào tuyến.`)
            : `Đã dời điểm ${index + 1}.`);
        }
        setRouteInsertBefore(null);
      } catch (err) { setNavStatus(err.message); }
      return;
    }

    // Tha chuot sau khi ve: tao vung (qua nho = bam nham, bo qua) va thoat che do ve
    if (finishedDrag?.type === 'ZONE_DRAW') {
      const draft = zoneDraft;
      setZoneDraft(null);
      const rect = draft && zoneFromCorners(draft.a, draft.b);
      if (rect || draft?.type !== ROOM_ZONE.type) setZoneDrawType(null);
      if (rect) {
        handleAddZone(draft.type, rect);
      } else {
        setNavStatus('Vùng quá nhỏ: nhấn giữ chuột rồi kéo thành hình chữ nhật trên bản đồ (mỗi cạnh tối thiểu 20 cm).');
      }
      return;
    }

    // Keo/doi kich thuoc vung xong: de len endpoint => tra ve cho cu + bao; khong thi luu + cap nhat Nav2
    if (['ZONE', 'ZONE_RESIZE', 'ZONE_ROTATE', 'ZONE_VERTEX'].includes(finishedDrag?.type) && (clickCandidate?.hasMoved || finishedDrag.inserted)) {
      const zone = zoneEditRef.current || zones.find((z) => z.id === finishedDrag.id);
      const conflict = zone && checkZonePlacement(zone);
      const geometryError = isPolygonZone(zone) && polygonValidationError(zone.vertices);
      if (conflict || geometryError) {
        const orig = finishedDrag.orig;
        const reverted = { ...zone, ...orig };
        setZones((prev) => prev.map((z) => (z.id === zone.id ? reverted : z)));
        setSelectedZone(reverted);
        if (finishedDrag.inserted) setSelectedZoneVertex(null);
        rejectZoneRule(geometryError || conflict);
      } else if (zone) {
        const prevZone = { ...zone, ...finishedDrag.orig };
        pushMapUndo({
          type: 'UPDATE_ZONE',
          before: cloneMapAnnotation(prevZone),
          after: cloneMapAnnotation(zone),
        });
        const nextList = zones.map((z) => z.id === zone.id ? zone : z);
        setZones(nextList);
        persistZone(zone, finishedDrag.inserted
          ? `Đã thêm đỉnh ${finishedDrag.vertex + 1} vào vùng "${zone.name}" • ${zone.vertices.length} đỉnh`
          : `Đã cập nhật vùng "${zone.name}" (${Number(zone.width).toFixed(2)} × ${Number(zone.height).toFixed(2)} m • ${normalizeZoneYaw(zone.yaw)}°)`, prevZone);
      }
      zoneEditRef.current = null;
    }

    // Keo endpoint vao vung cam dung/cam vao => tra ve cho cu + bao
    if (finishedDrag?.type === 'ENDPOINT' && clickCandidate?.hasMoved) {
      const ep = endpoints.find((e) => e.id === finishedDrag.id);
      const placement = ep && endpointPlacementViolation({ x: Number(ep.x), y: Number(ep.y) }, zones);
      if (placement) {
        const reverted = { ...ep, x: finishedDrag.initX, y: finishedDrag.initY };
        setEndpoints((prev) => prev.map((e) => (e.id === ep.id ? reverted : e)));
        setSelectedEndpoint(reverted);
        rejectZoneRule(placement);
        return;
      }
      if (ep) {
        pushMapUndo({
          type: 'UPDATE_ENDPOINT',
          before: cloneMapAnnotation({ ...ep, x: finishedDrag.initX, y: finishedDrag.initY }),
          after: cloneMapAnnotation(ep),
        });
      }
    }

    if (wasPoseDrag && poseDraft) {
      handleApplyInitialPose(poseDraft.x, poseDraft.y, poseDraft.yaw);
      return;
    }

    if (clickCandidate?.type !== 'ENDPOINT' || clickCandidate.hasMoved || !event || event.button !== 0
      || Math.hypot(event.clientX - clickCandidate.clientX, event.clientY - clickCandidate.clientY) > 6) return;

    const ep = endpoints.find((point) => point.id === clickCandidate.ep.id);
    if (ep) handleNavigateToEndpoint(ep);
  };

  const handleCanvasPointerCancel = () => {
    panLastRef.current = null;
    if (dragState?.type === 'ROUTE_POINT' && dragState.added) setSelectedRoutePointId(null);
    if (dragState?.orig && dragState.type.startsWith('ZONE')) {
      setZones((prev) => prev.map((z) => z.id === dragState.id ? dragState.orig : z));
      setSelectedZone(dragState.orig);
      if (dragState.inserted) setSelectedZoneVertex(null);
    }
    zoneEditRef.current = null;
    clickStartRef.current = null;
    isDraggingRef.current = false;
    setDragState(null);
    setZoneDraft(null);
    setPoseDraft(null);
  };

  // ==========================================
  // DAT VI TRI BAN DAU (INITIAL POSE) TREN BAN DO DA QUET
  // ==========================================
  const toggleInitialPoseMode = () => {
    if (!navigationMapReady || isSettingPose) return;
    setIsPoseSetMode(!isPoseSetMode);
    setPoseDraft(null);
    if (isPoseSetMode) {
      setNavStatus('Đã hủy đặt vị trí ban đầu.');
      return;
    }
    setSelectedEndpoint(null);
    setSelectedZone(null);
    setIsAddEndpointMode(false);
    setIsPickingRoute(false);
    setRouteInsertBefore(null);
    setZoneDrawType(null);
    setZoneDraft(null);
    setNavStatus('Nhấn tại vị trí robot đang đứng, kéo theo hướng đầu robot rồi thả chuột.');
  };

  const handleApplyInitialPose = async (px, py, pyawRad) => {
    setIsSettingPose(true);
    setPoseDraft({ x: px, y: py, yaw: pyawRad });
    setNavStatus(`Đang đặt vị trí ban đầu (${px.toFixed(2)}, ${py.toFixed(2)})...`);

    try {
      if (!rosClientRef.current?.isConnected) throw new Error('Chế độ tự đi chưa bật. Bấm “Bật định vị bản đồ” cho khu vực này trước.');
      if (nav2Runtime.mode !== 'NAVIGATION' || nav2Runtime.activeMap !== mapConfig.mapId) {
        throw new Error('Bấm “Bật định vị bản đồ” cho đúng khu vực đang chọn trước khi đặt vị trí.');
      }
      rosClientRef.current.publish('/robot/nav_cancel', 'std_msgs/Empty', {});
      localizationRef.current = { mapId: mapConfig.mapId, requestedAt: Date.now(), confirmed: false };
      endpointScanRef.current = null;
      setDisplayScan(null);
      setLocalizationReady(false);
      const sent = rosClientRef.current.publish(
        ROS_TOPICS.INITIAL_POSE,
        ROS_MSG_TYPES.POSE_WITH_COVARIANCE,
        createInitialPoseMsg(px, py, pyawRad)
      );
      if (!sent) throw new Error('Không gửi được vị trí tới robot. Kiểm tra kết nối rồi thử lại.');
      setNavStatus(`Đã đặt vị trí (${px.toFixed(2)}, ${py.toFixed(2)}); đang chờ robot so khớp với bản đồ...`);
      setIsNavigating(false);
      setNavPath([]);
      setSelectedGoal(null);
      setNavigatingEndpointId(null);

      // Pose da duoc dat dung huong that => khong can dao dau xe 180° tren giao dien nua
      setInvertHeading(false);
      setIsPoseSetMode(false);
      setPoseDraft(null);
    } catch (err) {
      console.warn('[AdminPhysicalMapTab] Set initial pose error:', err);
      setNavStatus(`Lỗi đặt vị trí ban đầu: ${err.message}`);
    } finally {
      setIsSettingPose(false);
    }
  };

  const handleSetPoseAtDock = () => {
    const dock = dockEndpoint;
    if (!dock) {
      setNavStatus('Map này chưa có điểm Dock. Dùng “Chọn trên map” tại đúng vị trí xe đang đứng.');
      return;
    }
    handleApplyInitialPose(Number(dock.x) || 0, Number(dock.y) || 0, Number(dock.yaw) || 0);
  };

  const handleRelocalize = async () => {
    setIsSettingPose(true);
    try {
      if (!rosClientRef.current?.isConnected) {
        throw new Error('Chế độ tự đi chưa bật. Bấm "Bật định vị bản đồ" cho khu vực này trước.');
      }
      if (nav2Runtime.mode !== 'NAVIGATION' || nav2Runtime.activeMap !== mapConfig.mapId) {
        throw new Error('Bấm "Bật định vị bản đồ" cho đúng khu vực đang chọn trước khi tự định vị.');
      }
      const sent = rosClientRef.current.requestRelocalize({ allowMotion: false });
      if (!sent) {
        throw new Error('Không gửi được lệnh tự định vị tới robot. Kiểm tra kết nối rồi thử lại.');
      }
      localizationRef.current = { mapId: mapConfig.mapId, requestedAt: Date.now(), confirmed: false };
      endpointScanRef.current = null;
      setDisplayScan(null);
      setLocalizationReady(false);
      setIsNavigating(false);
      setNavPath([]);
      setSelectedGoal(null);
      setNavigatingEndpointId(null);
      setNavStatus('Robot đứng yên để đối chiếu LiDAR với bản đồ. Nếu chưa khớp, hãy chọn vị trí và hướng xe.');
    } catch (err) {
      setNavStatus(`Lỗi tự định vị: ${err.message}`);
    } finally {
      setIsSettingPose(false);
    }
  };

  // Every endpoint uses map-frame localization and Nav2's live obstacle costmap.
  // Tra ve true neu da gui goal toi Nav2.
  const handlePiRoute = async (saved, repeatCount, resumeFrom) => {
    const current = goalContextRef.current;
    if (!current.piNav || current.mapConfig.mapId !== mapConfig.mapId || current.selectedRobotId !== selectedRobotId) {
      throw new Error('Robot hoặc bản đồ đã thay đổi. Hãy chọn lại tuyến.');
    }
    if (current.endpointNavigationLock) throw new Error(current.endpointNavigationLock);
    const request = {};
    endpointRequestRef.current = request;
    setMissionPending(true);
    setNavStatus('Đang chờ Pi nhận tuyến…');
    try {
      await sendRobotMission({
        robot_id: selectedRobotId, map_id: mapConfig.mapId, route_id: saved.id,
        route: saved.execution_config.route, repeat_count: repeatCount, resume_from: resumeFrom,
      });
      if (endpointRequestRef.current === request) setNavStatus(`Pi đã nhận tuyến “${saved.name}”.`);
    } catch (error) {
      if (endpointRequestRef.current === request) setNavStatus(error.message);
      throw error;
    } finally {
      setMissionPending(false);
    }
  };

  const handleSendGoal = async (gx, gy, gyaw, request) => {
    const target = { x: gx, y: gy, yaw: gyaw };
    const getNavState = () => {
      const current = goalContextRef.current;
      if (current.mapConfig.mapId !== mapConfig.mapId || current.connectionMode !== connectionMode
          || current.selectedRobotId !== selectedRobotId || current.piNav !== piNav) {
        throw new Error('Bản đồ hoặc kết nối đã thay đổi. Hãy chọn lại điểm đến.');
      }
      if (current.endpointNavigationLock) throw new Error(current.endpointNavigationLock);
      // KEEP_OUT: Nav2 da coi la vat can (mask), nhung bao ro ten vung. NO_STOP: chi duoc di
      // ngang qua => khong nhan dich ben trong (Nav2 khong co khai niem "cam dung").
      const zoneReason = endpointZoneViolation(target, current.zones);
      if (zoneReason) throw new Error(zoneReason);
      const loc = localizationFromManager(locManagerRef.current.msg, locManagerRef.current.at);
      return {
        runtime: current.nav2Runtime, mapId: mapConfig.mapId, physical: connectionMode === 'pi5',
        localized: loc.fresh
          ? loc.localized
          : localizationRef.current.confirmed && localizationRef.current.mapId === mapConfig.mapId,
        localizationReason: loc.fresh ? loc.reason : undefined,
        ...navigationRef.current,
      };
    };
    try {
      const navState = getNavState();
      if (piNav) {
        const workflows = await fetchCurrentWorkflows();
        if (workflows.robot) throw new Error('Workflow xe thật đang điều khiển robot.');
        if (endpointRequestRef.current !== request) return false;
        getNavState();
        setMissionPending(true);
        setNavStatus('Đang chờ Pi xác nhận điểm đến…');
        try {
          await sendRobotMission({ ...target, map_id: mapConfig.mapId, robot_id: selectedRobotId });
          if (endpointRequestRef.current !== request) return false;
          setSelectedGoal(target);
          return true;
        } finally {
          setMissionPending(false);
        }
      }
      // Bao loi Nav2/dinh vi truoc, roi moi hoi ve cho quay dau (khong hoi xong lai bao loi khac).
      const blocking = navigationBlockingReason({ ...navState, connected: !!rosClientRef.current?.isConnected });
      if (blocking) throw new Error(blocking);
      // Endpoint sat tuong: toi noi xe khong quay dau duoc (Pi chan xoay khi hong < 13 cm) => ket
      // khi di endpoint tiep theo (log 08/11). Hoi truoc; endpoint Dock/tram sac sat tuong van di duoc.
      const clearance = endpointObstacleClearance(navigationRef.current.costmap, endpointScanRef.current, gx, gy);
      if (clearance < TURN_CLEARANCE_M) {
        const cm = Math.round(clearance * 100);
        const go = await askDialog(
          `Endpoint chỉ cách tường/vật cản khoảng ${cm} cm (cần ≥ ${Math.round(TURN_CLEARANCE_M * 100)} cm để quay đầu).\n\n`
          + 'Vật cản có thể chắn đường hoặc khiến xe khó quay đầu tại điểm đến.\n\nVẫn gửi lệnh tới endpoint này?',
          { tone: 'warning', title: 'Điểm đến sát vật cản', actionLabel: 'Vẫn đi tới' },
        );
        if (!go) {
          throw new Error(`Đã huỷ: điểm đến quá sát vật cản (${cm} cm). Dời điểm đến ra cách tường ít nhất 25 cm (vòng tròn vàng trên bản đồ).`);
        }
      }
      const current = await fetchCurrentWorkflows();
      if (current.robot) throw new Error('Workflow xe thật đang điều khiển robot.');
      if (endpointRequestRef.current !== request) return false;
      sendNav2Endpoint(rosClientRef.current, getNavState(), target, goalContextRef.current.mapConfig,
        navigationRef.current.costmap);
      lastGoalSentAtRef.current = Date.now();
      setSelectedGoal({ x: gx, y: gy });
      setIsNavigating(true);
      setNavPath([]);
      setNavStatus(`Robot đang tìm đường tránh vật cản tới (${gx.toFixed(2)}, ${gy.toFixed(2)})...`);
      return true;
    } catch (err) {
      if (endpointRequestRef.current !== request) return false;
      setNavStatus(err.message);
      if (!goalContextRef.current.endpointNavigationLock) {
        setIsNavigating(false);
        setSelectedGoal(null);
        setNavigatingEndpointId(null);
      }
      return false;
    }
  };

  // Dieu khien Teleop thu cong
  const physicalTeleopRef = useRef({ timer: null, command: null, deliver: null });
  const deliverTeleopCommand = (commandDirection, linearVel, angularVel) => {
    if (piNav) return;
    if (rosClientRef.current?.isConnected) {
      rosClientRef.current.publishManualCmdVel(linearVel, angularVel);
      return;
    }
    if (nav2Runtime.mode === 'EXPLORING') {
      setNavStatus('Mất kết nối với robot: chưa thể chuyển sang lái tay. Kết nối lại hoặc dừng tự quét.');
      return;
    }
    if (connectionMode === 'pi5') {
      try {
        // Thanh trượt chỉ áp dụng cho tiến/lùi. Xoay tại chỗ gửi speed=null để
        // Pi dùng TELEOP_PWM_TURN riêng (lidar_service.py).
        const isTurn = commandDirection === 'left' || commandDirection === 'right';
        let speed = speedPercent;
        if (commandDirection === 'stop') speed = 0;
        else if (isTurn) speed = null;
        fetch(`http://${pi5Ip}:8000/api/v1/map/teleop`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ command: commandDirection, speed }),
        });
      } catch (err) {
        console.warn('[AdminPhysicalMapTab] Pi5 teleop error:', err);
      }
      return;
    }

  };
  physicalTeleopRef.current.deliver = deliverTeleopCommand;
  const sendTeleopCommand = (commandDirection, linearVel, angularVel) => {
    if (piNav) return;
    const control = physicalTeleopRef.current;
    if (control.timer) clearInterval(control.timer);
    control.timer = null;
    control.command = commandDirection === 'stop' ? null : commandDirection;
    control.deliver(commandDirection, linearVel, angularVel);
    if (control.command) {
      control.timer = setInterval(() => control.deliver(commandDirection, linearVel, angularVel), 100);
    }
  };
  useEffect(() => {
    const release = () => {
      const control = physicalTeleopRef.current;
      if (control.timer) clearInterval(control.timer);
      control.timer = null;
      if (control.command) control.deliver('stop', 0, 0);
      control.command = null;
    };
    window.addEventListener('blur', release);
    window.addEventListener('pointerup', release);
    window.addEventListener('pointercancel', release);
    return () => {
      window.removeEventListener('blur', release);
      window.removeEventListener('pointerup', release);
      window.removeEventListener('pointercancel', release);
      release();
    };
  }, []);

  const handleStop = () => {
    endpointRequestRef.current = null;
    if (piNav) {
      setNavStatus('Đang chờ Pi xác nhận dừng…');
      stopRobotMission(selectedRobotId)
        .then(() => setNavStatus('Pi đã xác nhận phanh.'))
        .catch(() => setNavStatus('Chưa xác nhận xe dừng. Hãy dùng nút dừng tại xe.'));
      return;
    }
    // Che do ROS 2: huy goal Nav2 (bridge goi cancel_goal + gui stop cho Pi); chi /cmd_vel=0
    // thi controller Nav2 van phat lenh va xe chay tiep.
    if (rosClientRef.current?.isConnected) {
      rosClientRef.current.publish('/robot/nav_cancel', 'std_msgs/Empty', {});
    }
    sendTeleopCommand('stop', 0.0, 0.0);
    setIsNavigating(false);
    setSelectedGoal(null);
    setNavigatingEndpointId(null);
    setNavPath([]);
    setNavStatus('Đã dừng khẩn cấp (STOP)');
  };

  const handleStopWorkflowRun = async () => {
    const runId = runningRobot?.run_id;
    if (!runId || stoppingRunId === runId || runningRobot.status === 'CANCELLING') return;
    setStoppingRunId(runId);
    try {
      await cancelWorkflowRun(runId);
      refreshCurrentWorkflows();
    } catch (err) {
      setStoppingRunId(null);
      setNavStatus(err.message || 'Chưa dừng được workflow.');
    }
  };

  const canUndoMapEdit = mapUndoStack.length > 0 || Boolean(zoneDraft?.vertices?.length);

  const handleUndoMapEdit = () => {
    // 1. Nếu đang vẽ đa giác dở dang: hoàn tác đỉnh vừa chấm gần nhất
    if (zoneDraft?.vertices?.length) {
      const nextVertices = zoneDraft.vertices.slice(0, -1);
      setZoneDraft(nextVertices.length ? { ...zoneDraft, vertices: nextVertices } : null);
      setNavStatus(
        nextVertices.length
          ? `Đã hoàn tác đỉnh vừa chấm (còn ${nextVertices.length} đỉnh).`
          : 'Đã hủy điểm bắt đầu đa giác.'
      );
      return;
    }

    if (mapUndoStack.length === 0) return;
    const entry = mapUndoStack[mapUndoStack.length - 1];
    setMapUndoStack((prev) => prev.slice(0, -1));
    lastUndoCoalesceRef.current = { key: null, time: 0 };

    if (entry.type === 'ADD_ENDPOINT') {
      handleDeleteEndpoint(entry.endpoint.id, { skipHistory: true });
      setNavStatus(`Đã hoàn tác thêm điểm mốc "${entry.endpoint.name}".`);
      return;
    }

    if (entry.type === 'DELETE_ENDPOINT') {
      const restored = cloneMapAnnotation(entry.endpoint);
      const nextList = endpoints.some((ep) => ep.id === restored.id)
        ? endpoints.map((ep) => (ep.id === restored.id ? restored : ep))
        : [...endpoints, restored];
      setEndpoints(nextList);
      setSelectedEndpoint(restored);
      setSelectedZone(null);
      markEndpointDirty(restored.id);
      if (rosClientRef.current?.isConnected) {
        rosClientRef.current.publish('/hotel_waypoints', 'std_msgs/String', createWaypointSyncMsg(nextList));
      }
      setNavStatus(`Đã khôi phục điểm mốc "${restored.name}".`);
      return;
    }

    if (entry.type === 'UPDATE_ENDPOINT') {
      const restored = cloneMapAnnotation(entry.before);
      const nextList = endpoints.some((ep) => ep.id === restored.id)
        ? endpoints.map((ep) => (ep.id === restored.id ? restored : ep))
        : [...endpoints, restored];
      setEndpoints(nextList);
      setSelectedEndpoint(restored);
      setSelectedZone(null);
      markEndpointDirty(restored.id);
      if (rosClientRef.current?.isConnected) {
        rosClientRef.current.publish('/hotel_waypoints', 'std_msgs/String', createWaypointSyncMsg(nextList));
      }
      setNavStatus(`Đã hoàn tác chỉnh sửa điểm mốc "${restored.name}".`);
      return;
    }

    if (entry.type === 'ADD_ZONE') {
      handleDeleteZone(entry.zone.id, { skipHistory: true });
      setNavStatus(`Đã hoàn tác thêm "${entry.zone.name}".`);
      return;
    }

    if (entry.type === 'DELETE_ZONE') {
      const restored = cloneMapAnnotation(entry.zone);
      const nextList = zones.some((z) => z.id === restored.id)
        ? zones.map((z) => (z.id === restored.id ? restored : z))
        : [...zones, restored];
      setZones(nextList);
      setSelectedZone(restored);
      setSelectedEndpoint(null);
      setSelectedZoneVertex(null);
      persistZone(restored, `Đã khôi phục "${restored.name}"`);
      return;
    }

    if (entry.type === 'UPDATE_ZONE') {
      const restored = cloneMapAnnotation(entry.before);
      const nextList = zones.some((z) => z.id === restored.id)
        ? zones.map((z) => (z.id === restored.id ? restored : z))
        : [...zones, restored];
      setZones(nextList);
      setSelectedZone(restored);
      setSelectedEndpoint(null);
      setSelectedZoneVertex(null);
      persistZone(restored, `Đã hoàn tác chỉnh sửa "${restored.name}"`);
    }
  };
  undoMapEditRef.current = handleUndoMapEdit;

  // Keyboard controls WASD
  useEffect(() => {
    const handleKeyDown = (e) => {
      if (e.defaultPrevented) return;
      const key = e.key.toLowerCase();
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && key === 'z') {
        if (!['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName) && !e.target.isContentEditable) {
          e.preventDefault();
          undoMapEditRef.current?.();
        }
        return;
      }
      if (key === 'escape') {
        if (isPickingRoute) {
          openPanelSection('ROUTES');
          setNavStatus('');
        }
        setIsPickingRoute(false);
        setRouteInsertBefore(null);
        setSelectedZoneVertex(null);
        // Huy ve vung dang do dang
        setZoneDrawType(null);
        setZoneDraft(null);
        setIsAddEndpointMode(false);
        setIsPoseSetMode(false);
        setPoseDraft(null);
        setDragState((cur) => (['ZONE_DRAW', 'ROUTE_POINT'].includes(cur?.type) ? null : cur));
        return;
      }
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName)) return;
      if (key === 'delete') {
        if (!e.repeat && !e.ctrlKey && !e.metaKey && !e.altKey && !e.target.isContentEditable
          && !e.target.closest?.('[role="dialog"], [role="textbox"]') && deleteZoneVertexRef.current?.()) {
          e.preventDefault();
        }
        return;
      }
      // Space activates focused popup buttons; it must not also send a motor command.
      if (e.target.closest?.('.pm-workflow-popup, .pm-toolbar') || e.target.isContentEditable) return;
      if (e.target.closest?.('[role="dialog"]') && [' ', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright'].includes(key)) return;
      if (key === ' ' && e.target.closest?.('button, summary')) return;
      if (key === 'w' || key === 'arrowup') {
        e.preventDefault();
        sendTeleopCommand('forward', maxLinearSpeed, 0.0);
      } else if (key === 's' || key === 'arrowdown') {
        e.preventDefault();
        sendTeleopCommand('backward', -maxLinearSpeed, 0.0);
      } else if (key === 'a' || key === 'arrowleft') {
        e.preventDefault();
        sendTeleopCommand('left', 0.0, 0.5);
      } else if (key === 'd' || key === 'arrowright') {
        e.preventDefault();
        sendTeleopCommand('right', 0.0, -0.5);
      } else if (key === ' ') {
        e.preventDefault();
        handleStop();
      }
    };

    const handleKeyUp = (e) => {
      const key = e.key.toLowerCase();
      if (physicalTeleopRef.current.command && ['w', 's', 'a', 'd', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright'].includes(key)) {
        sendTeleopCommand('stop', 0.0, 0.0);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);

    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
    };
  }, [maxLinearSpeed, isPickingRoute, piNav, selectedRobotId]);

  const mapActions = [
    { key: 'laser', label: `Laser LiDAR (${displayScan?.hits.length || 0})`, active: showLaserScan, onClick: () => setShowLaserScan((value) => !value) },
    { key: 'rays', label: vi ? 'Tia quét LiDAR' : 'LiDAR scan rays', active: showLaserRays, onClick: () => setShowLaserRays((value) => !value) },
    { key: 'zones', label: vi ? `Hiển thị vùng (${zones.length})` : `Show zones (${zones.length})`, active: showZones, onClick: () => setShowZones((value) => !value) },
    { key: 'endpoints', label: vi ? `Hiển thị điểm mốc (${endpoints.length})` : `Show waypoints (${endpoints.length})`, active: showEndpoints, onClick: () => setShowEndpoints((value) => !value) },
    { key: 'costmap', label: vi ? `Vùng vật cản${costmapVersion === 0 ? ' (chưa có)' : ''}` : `Obstacle costmap${costmapVersion === 0 ? ' (none)' : ''}`, active: showCostmap, onClick: () => setShowCostmap((value) => !value) },
    { key: 'heading', label: vi ? 'Đảo đầu hiển thị 180°' : 'Flip display 180°', active: invertHeading, onClick: () => setInvertHeading((value) => !value) },
  ];
  const renderZoneShapePicker = ({ keepDrawing = false } = {}) => (
    <div className="flex items-center gap-1.5 text-[11px] text-[#4E4A42]">
      <span>{vi ? 'Hình:' : 'Shape:'}</span>
      {[['polygon', vi ? 'Đa giác' : 'Polygon'], ['rectangle', vi ? 'Chữ nhật' : 'Rectangle']].map(([shape, label]) => (
        <button key={shape} type="button" aria-pressed={zoneDrawShape === shape}
          onClick={() => {
            setZoneDrawShape(shape);
            setZoneDraft(null);
            if (!keepDrawing) setZoneDrawType(null);
          }}
          className={`rounded-md border px-2 py-1 cursor-pointer font-semibold transition-colors ${zoneDrawShape === shape ? 'border-[#9E8055] bg-[#9E8055] text-[#FAF6EB]' : 'border-[#D3BF9C] bg-white text-[#252823] hover:bg-[#FAF6EB]'}`}>
          {label}
        </button>
      ))}
    </div>
  );
  const zoneShapePicker = renderZoneShapePicker();
  const selectedRoom = selectedZone?.type === ROOM_ZONE.type;
  const drawingZoneLabel = zoneDrawType === ROOM_ZONE.type ? 'phòng' : zoneTemplate(zoneDrawType).badge;
  const getPopupTitle = (sectionKey) => (
    panelSectionLabel(PANEL_SECTIONS.find((section) => section.key === sectionKey), language)
  );
  const poseHint = {
    offline: vi ? 'Đang chờ kết nối ROS 2.' : 'Waiting for ROS 2.',
    inactive: vi ? 'Mở Hệ thống & Định vị để bật định vị cho bản đồ này.' : 'Open System & Localization to start localization.',
    otherMap: vi ? `Robot đang dùng bản đồ ${nav2Runtime.activeMap}.` : `Robot is using ${nav2Runtime.activeMap}.`,
    waiting: vi ? 'Đang chờ dữ liệu vị trí mới từ robot.' : 'Waiting for a fresh robot pose.',
    estimate: vi ? 'Vị trí ước tính. Đối chiếu các điểm LiDAR với tường trên bản đồ.' : 'Estimated pose. Check LiDAR alignment against the walls.',
    located: vi ? 'Đã định vị. Chọn một điểm mốc hoặc mở thư viện workflow.' : 'Localized. Choose a waypoint or open the workflow library.',
  };
  const recoveringWorkflow = runningRobot?.status === 'RUNNING' && managerLoc.fresh
    && locManager.msg?.map === mapConfig.mapId && (managerLoc.relocalizing
      || (locManager.msg.state === 'LOCALIZATION_LOST' && locManager.msg.auto_relocalize));
  const displayNavStatus = recoveringWorkflow
    ? (vi ? 'Đang tự định vị lại. Workflow sẽ tiếp tục khi xe đủ điều kiện di chuyển.'
      : 'Relocalizing. The workflow will resume once the pose and safety checks pass.')
    : navStatus || (runningRobot && poseStatus === 'located'
      ? (vi ? 'Chọn tên workflow để xem chi tiết lượt chạy.' : 'Select the workflow name to see run details.')
      : poseHint[poseStatus]) || (vi ? 'Đang khởi động…' : 'Starting…');
  const finishPicking = () => {
    setIsPickingRoute(false);
    setRouteInsertBefore(null);
    setNavStatus('');
    openPanelSection('ROUTES');
  };

  return (
    <div className="pm-workspace flex flex-col h-full overflow-hidden font-sans">
      {/* Main Workspace: Canvas Map Area + Right Control Panel */}
      <div className="relative flex-1 min-h-0 flex overflow-hidden">
        {networkOpen && (
          <PhysicalMapPopup vi={vi} title={vi ? 'Kết nối robot' : 'Robot connection'} subtitle={selectedRobotId}
            className="pm-net-popup" zIndex={48} openerRef={networkTrigger} onClose={() => setUtilityPanel(null)}>
            <ConnectionDetails connection={connection} vi={vi} />
          </PhysicalMapPopup>
        )}
        {ecoOpen && (
          <PhysicalMapPopup vi={vi} title={vi ? 'Chế độ tiết kiệm' : 'Eco mode'} subtitle={selectedRobotId}
            className="pm-eco-popup" zIndex={48} openerRef={ecoTrigger} onClose={() => setUtilityPanel(null)}>
            <EcoPanel key={selectedRobotId} vi={vi} robotId={selectedRobotId} eco={connection.eco}
              refresh={hardwareMonitor.refreshNow} />
          </PhysicalMapPopup>
        )}
        {runningRobot && (
          <PhysicalMapPopup
            key={activeWorkflowRunKey}
            vi={vi}
            title={vi ? 'Trạng thái workflow' : 'Workflow status'}
            subtitle={[mapConfig.name || mapConfig.mapId, selectedRobotId].filter(Boolean).join(' · ')}
            className="pm-activity-popup"
            anchor="left"
            autoFocus={workflowActivityManualFocus}
            open={isWorkflowActivityOpen}
            zIndex={40 + Math.max(popupZOrder.indexOf('ACTIVITY'), popupZOrder.length)}
            openerRef={workflowActivityTriggerRef}
            closeOnOutsideClick={false}
            onFocus={() => focusPopup('ACTIVITY')}
            onClose={() => {
              setWorkflowActivityManualFocus(false);
              setDismissedWorkflowRunKey(activeWorkflowRunKey);
            }}
          >
            <PhysicalWorkflowActivity
              run={runningRobot}
              vi={vi}
              mapId={mapConfig.mapId}
              stopping={stoppingRunId === runId}
              onStop={handleStopWorkflowRun}
              onOpen={() => openPanelSection('ROUTES')}
              speedAt={speedAtRef.current}
              stillSince={stationarySinceRef.current}
              observedAt={workflowObservedRef.current.at}
              block={healthState?.drive_block || healthState?.encoder_fault ? driveBlock : null}
            >
              {activeEscort && (
                <p className="mt-0.5 font-semibold text-blue-800">
                  {activeEscort.status === 'RETURNING'
                    ? (vi ? 'Đang quay lại tuyến' : 'Returning to patrol')
                    : activeEscort.status === 'CANCELLING'
                      ? (vi ? 'Đang dừng dẫn khách' : 'Stopping guest guidance')
                      : (vi ? 'Đang dẫn khách' : 'Guiding a guest')}
                  {activeEscort.map_id !== mapConfig.mapId && ` · ${activeEscort.map_id}`}
                  {activeEscort.map_id === mapConfig.mapId && activeEscort.status !== 'CANCELLING'
                    && !escortOnMap?.path?.length && (vi ? ' · Đang tìm đường đi' : ' · Waiting for the Nav2 path')}
                </p>
              )}
            </PhysicalWorkflowActivity>
          </PhysicalMapPopup>
        )}
        {(workflowOpen || routeDraft || routeBinding?.workflowId) && (
          <PhysicalMapPopup
            vi={vi}
            title={getPopupTitle('ROUTES')}
            subtitle={[mapConfig.mapId, selectedRobotId].filter(Boolean).join(' · ')}
            className="pm-workflow-popup"
            contentRef={workflowContentRef}
            open={workflowOpen}
            zIndex={40 + Math.max(0, popupZOrder.indexOf('ROUTES'))}
            closeOnOutsideClick={false}
            onFocus={() => focusPopup('ROUTES')}
            onClose={() => closePopup('ROUTES')}
          >
            <PhysicalMapRoutePlanner active={workflowOpen}
              connection={connection}
              onPiRoute={piNav && !piMission.endpoint_only ? handlePiRoute : undefined}
              piEndpointOnly={piNav && piMission.endpoint_only}
              piLock={piMission.routeLock || endpointNavigationLock || (!mapPixels ? 'Chờ tải bản đồ.' : '')}
              piStatus={piNav ? piMission.label : ''}
              interruptedPi={piNav && piMission.state === 'INTERRUPTED' && piMission.route_recovery ? piMission : null}
              mapIssue={hasUnsavedMapZones ? 'Hãy lưu vùng an toàn trước khi chạy.' : ''}
              onPiStop={piNav ? handleStop : undefined}
              robotId={selectedRobotId}
              unsavedEndpoints={hasUnsavedEndpoints}
              editingLocked={routeEditingLocked}
              lockMessage={routeLockMessage}
              onRunStarted={refreshCurrentWorkflows}
              currentRunStatus={runDetailStatus}
              key={JSON.stringify([mapConfig.mapId, selectedRobotId, piNav])}
              mapId={mapConfig.mapId} endpoints={endpoints} draft={routeDraft}
              onDraftChange={setRouteDraft} validatePoint={validateRoutePoint} validateLeg={validateRouteLeg}
              routeIssue={routeIssue}
              selectedPointId={selectedRoutePointId} onSelectPoint={setSelectedRoutePointId}
              onDeletePoint={handleDeleteRoutePoint} onPointKeyDown={handleRoutePointKeyDown}
              binding={routeBinding?.mapId === mapConfig.mapId ? routeBinding : null}
              onBindingChange={(selection) => setRouteBinding({ ...selection, mapId: mapConfig.mapId })}
              onPickPoints={(insertBefore = null) => {
                if (routeEditingLocked) return;
                setRouteInsertBefore(insertBefore);
                setSelectedRoutePointId(null);
                setIsPickingRoute(true); setShowEndpoints(true); setIsAddEndpointMode(false);
                setIsPoseSetMode(false); setPoseDraft(null); setZoneDrawType(null); setZoneDraft(null);
                setSelectedEndpoint(null); setSelectedZone(null); closePopup();
                setNavStatus(insertBefore === null
                  ? 'Bấm để thêm điểm, bấm cạnh để chèn, kéo để dời điểm hoặc nhấn Delete để xóa điểm đã chọn.'
                  : `Bấm vị trí muốn chèn trên chặng ${insertBefore}–${routeIsClosed(draftRoute.points) && insertBefore === draftRoute.points.length - 1 ? 1 : insertBefore + 1}.`);
              }}
            />
          </PhysicalMapPopup>
        )}
        {/* Map canvas */}
        <div className={`pm-stage flex-1 min-w-0 relative flex flex-col items-center p-3 overflow-hidden select-none ${mapSchematic ? 'bg-white' : 'bg-slate-950 text-slate-100'}`}>
          <PhysicalMapToolbar
            vi={vi} name={mapConfig.name || mapConfig.mapId} robotId={selectedRobotId}
            connection={connection} networkOpen={networkOpen} networkTrigger={networkTrigger}
            onNetwork={() => setUtilityPanel(networkOpen ? null : 'network')}
            ecoOpen={ecoOpen} ecoTrigger={ecoTrigger} onEco={() => setUtilityPanel(ecoOpen ? null : 'eco')}
            status={poseStatus} piNav={piNav}
            speed={isRosConnected && Date.now() - speedAtRef.current <= 1500 ? speedEmaRef.current : null}
            heading={hasRobotPose ? robotPose.yaw : null} showLegend={Boolean(mapSchematic)}
            heatmap={heatmapTarget ? heatmap : null}
            workflowOpen={workflowOpen} onWorkflow={() => isPickingRoute ? finishPicking() : handlePanelRail('ROUTES')}
            onSystem={() => openPanelSection('SYSTEM')} onFocusRobot={hasRobotPose || hasEscortPose ? focusRobot : null}
            navigating={isNavigating} onStop={handleStop}
            canUndo={canUndoMapEdit} undoCount={mapUndoStack.length} onUndo={handleUndoMapEdit}
          />

          {(speedStatus.active || speedStatus.zone || speedStatus.warning) && (
            <div role="status" className="mb-2 w-full rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-950">
              <strong>{speedStatus.label || (vi ? 'Xe chưa nhận mức giới hạn tốc độ' : 'Speed limit not received')}</strong>
              {speedStatus.warning && <span className="ml-2 text-rose-800">{speedStatus.warning}</span>}
            </div>
          )}
          {isPickingRoute && draftRoute && (
            <div className="pm-drawing mb-2 flex w-full flex-wrap items-center gap-2 rounded-lg border border-[#a2cec6] bg-[#eaf7f3] px-3 py-2 text-xs text-[#155f55]">
              <strong title={routeDraft.name} className="min-w-0 max-w-[35%] truncate">{routeDraft.name}</strong>
              <span>{draftRoute.points.length - Number(routeIsClosed(draftRoute.points))} {vi ? 'điểm' : 'points'}</span>
              <span className="pm-drawing-help">{vi ? 'Bấm để thêm · Kéo để di chuyển · Bấm điểm đầu để khép kín' : 'Click to add · Drag to move · Click the first point to close'}</span>
              {selectedRoutePointIndex >= 0 && <button type="button" onClick={() => handleDeleteRoutePoint(selectedRoutePointId)}
                className="flex items-center gap-1 rounded border border-rose-300 bg-rose-50 px-2 py-1 font-semibold text-rose-700 hover:bg-rose-100">
                <Trash2 size={14} />{vi ? `Xóa điểm ${selectedRoutePointIndex + 1}` : `Delete point ${selectedRoutePointIndex + 1}`}
              </button>}
              <button type="button" onClick={finishPicking} className="ml-auto flex items-center gap-1 rounded-md bg-[#155f55] px-3 py-1.5 font-bold text-white">
                <Check size={14} />{vi ? 'Xong' : 'Done'} <kbd>Esc</kbd>
              </button>
              {routeIssue && <p role="alert" className="w-full font-medium text-rose-800">{routeIssue}</p>}
            </div>
          )}
          {/* Only the map host sizes the canvas. Floating tools stay outside its layout. */}
          <div ref={canvasHostRef} className="relative w-full flex-1 min-h-0">
            <canvas
              tabIndex={0}
              aria-label={isPickingRoute
                ? 'Bản đồ tuyến: bấm cạnh để chèn, kéo điểm để dời, nhấn Delete để xóa điểm đã chọn'
                : 'Bản đồ: bấm điểm mốc để điều hướng, kéo điểm mốc để chỉnh vị trí'}
              ref={canvasRef}
              width={canvasSize.width}
              height={canvasSize.height}
              onPointerDown={handleCanvasMouseDown}
              onKeyDown={isPickingRoute ? handleRoutePointKeyDown : undefined}
              onPointerMove={handleCanvasMouseMove}
              onPointerUp={handleCanvasMouseUp}
              onPointerCancel={handleCanvasPointerCancel}
              onPointerLeave={() => {
                setHoveredWifi(null);
                setHoveredEndpointId(null);
                setZoneEdgeHover(null);
                setZoneCursor(null);
                if (dragState?.type === 'PAN') handleCanvasMouseUp();
              }}
              style={{ touchAction: 'none', cursor: !zoneDrawType && !isPoseSetMode && !isAddEndpointMode ? (dragState ? 'grabbing' : zoneCursor || undefined) : undefined }}
              onContextMenu={(e) => e.preventDefault()}
              className={`pm-canvas absolute inset-0 w-full h-full rounded-xl border ${mapSchematic ? 'border-[#D3BF9C] occupancy-map' : 'border-slate-800 bg-slate-900'} ${dragState?.type === 'PAN'
                ? 'cursor-grabbing'
                : isPickingRoute || zoneDrawType
                  ? 'cursor-crosshair'
                  : dragState
                    ? 'cursor-grabbing'
                    : isPoseSetMode
                      ? 'cursor-crosshair'
                      : isAddEndpointMode
                        ? 'cursor-copy'
                        : hoveredEndpointId
                          ? 'cursor-pointer'
                          : 'cursor-grab'
                } ${zoneDrawType
                  ? 'ring-2 ring-amber-500/70'
                  : isPoseSetMode
                    ? 'ring-2 ring-emerald-500/70'
                    : isAddEndpointMode
                      ? 'ring-2 ring-blue-500/70'
                      : ''
                }`}
            />
            <WifiCellReadout vi={vi} survey={heatmap.data} cell={hoveredWifi} />
            {runningRobot && !isWorkflowActivityOpen && (
              <PhysicalWorkflowActivityBadge
                ref={workflowActivityTriggerRef}
                run={runningRobot}
                vi={vi}
                stopping={stoppingRunId === runId}
                speedAt={speedAtRef.current}
                stillSince={stationarySinceRef.current}
                observedAt={workflowObservedRef.current.at}
                block={healthState?.drive_block || healthState?.encoder_fault ? driveBlock : null}
                onOpenPopup={() => {
                  setWorkflowActivityManualFocus(true);
                  setDismissedWorkflowRunKey(null);
                }}
              />
            )}
            {/* Zoom map: lan chuot = zoom quanh con tro; keo vung trong / chuot phai = di chuyen map */}
            <div
              role="group"
              aria-label="Thu phóng bản đồ"
              className="absolute bottom-3 left-3 z-20 flex items-center gap-1 p-1 rounded-lg bg-white/95 border border-[#D3BF9C] shadow-sm text-[#252823] backdrop-blur-md"
            >
              <button
                type="button"
                onClick={() => zoomMapBy(1.25)}
                disabled={mapView.zoom >= MAX_ZOOM - 1e-6}
                className="w-8 h-8 rounded-md flex items-center justify-center hover:bg-[#F2ECE1] disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                title="Phóng to (hoặc lăn chuột lên trên map)"
                aria-label="Phóng to"
              >
                <ZoomIn className="w-4 h-4" />
              </button>
              <div className="text-center text-[10px] font-mono text-[#4E4A42] select-none" aria-live="polite">
                {Math.round(mapView.zoom * 100)}%
              </div>
              <button
                type="button"
                onClick={() => zoomMapBy(0.8)}
                disabled={mapView.zoom <= 1 + 1e-6}
                className="w-8 h-8 rounded-md flex items-center justify-center hover:bg-[#F2ECE1] disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                title="Thu nhỏ (hoặc lăn chuột xuống)"
                aria-label="Thu nhỏ"
              >
                <ZoomOut className="w-4 h-4" />
              </button>
              <div className="h-5 w-px bg-[#E2D8C8] mx-0.5" />
              <button
                type="button"
                onClick={() => setMapView(fitWidthView(canvasSize.width, canvasSize.height, viewGeometry))}
                className="w-8 h-8 rounded-md flex items-center justify-center hover:bg-[#F2ECE1] cursor-pointer"
                title="Vừa chiều ngang: map dọc phủ kín bề ngang, kéo lên/xuống để xem phần còn lại"
                aria-label="Vừa chiều ngang"
              >
                <MoveHorizontal className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => setMapView(DEFAULT_VIEW)}
                disabled={isDefaultView(mapView)}
                className="w-8 h-8 rounded-md flex items-center justify-center hover:bg-[#F2ECE1] disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                title="Xem toàn bộ map (vừa khung)"
                aria-label="Xem toàn bộ map"
              >
                <Maximize2 className="w-4 h-4" />
              </button>
            </div>
            {(
              (!hardwareMonitor.isPopupOpen && hardwareMonitor.hasUnacknowledgedFaults)
              || runningRobot || piMission.active
              || (driveBlock && (!activeRoute || stoppingRunId === runId || runningRobot?.status === 'CANCELLING'))
              || isPoseSetMode
              || isAddEndpointMode
            ) && (
              <div className="pointer-events-none absolute top-3 inset-x-3 z-20 flex flex-col items-center gap-2">
                {!hardwareMonitor.isPopupOpen && hardwareMonitor.hasUnacknowledgedFaults && (
                  <HardwareFaultBadge
                    faults={hardwareMonitor.faults}
                    onOpenPopup={hardwareMonitor.openPopup}
                    language={language}
                    className="pointer-events-auto"
                  />
                )}
                {driveBlock && (!activeRoute || stoppingRunId === runId || runningRobot?.status === 'CANCELLING') && (
                  <div
                    role="alert"
                    className="pointer-events-auto w-full max-w-2xl px-3 py-2 rounded-lg bg-red-950/95 border border-red-700 text-[11px] text-red-100 shadow-xl flex items-start gap-2"
                  >
                    <AlertTriangle className="w-4 h-4 shrink-0 text-red-400 mt-0.5" />
                    <div className="flex-1 leading-relaxed">
                      {(() => {
                        const friendly = friendlyDriveBlock(driveBlock);
                        return (
                          <>
                            <div className="font-bold text-red-200">
                              Robot đang dừng{driveBlock.stuck_sec ? ` (${driveBlock.stuck_sec} giây)` : ''}: {friendly.title}
                            </div>
                            {friendly.detail && <div className="text-red-100">{friendly.detail}</div>}
                            <div className="text-red-100/90">{friendly.hint}</div>
                            <div className="text-[10px] text-red-200/80 font-mono mt-0.5">Chi tiết kỹ thuật: {friendly.tech}</div>
                          </>
                        );
                      })()}
                    </div>
                    <button
                      type="button"
                      onClick={() => setDriveBlock(null)}
                      className="text-red-300 hover:text-white font-bold text-xs cursor-pointer"
                      title="Ẩn"
                    >
                      ✕
                    </button>
                  </div>
                )}
                {(runningRobot || piMission.active) && <ConnectionNotice connection={connection} vi={vi} />}
                {isPoseSetMode && (
                  <div className="pointer-events-auto px-3 py-1.5 rounded-lg bg-emerald-950/90 border border-emerald-700 text-[11px] font-semibold text-emerald-300 shadow-xl">
                    Đặt vị trí ban đầu: click chỗ robot đứng → kéo theo hướng mũi xe → thả chuột
                  </div>
                )}
                {isAddEndpointMode && (
                  <div className="pointer-events-auto px-3.5 py-1.5 rounded-lg bg-blue-950/95 border border-blue-500 text-xs font-semibold text-blue-200 shadow-2xl flex items-center gap-2">
                    <MapPin className="w-3.5 h-3.5 text-blue-400 animate-bounce" />
                    <span>Bấm vào bản đồ để đặt {addEndpointName || (addEndpointType === 'CHARGER' ? 'Trạm sạc' : addEndpointType === 'PARK' ? 'Điểm đỗ' : 'Waypoint')}</span>
                    <button
                      type="button"
                      onClick={() => setIsAddEndpointMode(false)}
                      className="ml-2 px-2 py-0.5 rounded bg-blue-600 hover:bg-blue-500 text-white text-[10px] font-bold cursor-pointer transition-colors"
                    >
                      Xong
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* FLOATING ACTION BAR O DAY CANAS: CHINH SUA ZONE HOAC ENDPOINT Y CHANG GIA LAP */}
          {selectedZone && (
            <div className="absolute bottom-5 left-1/2 -translate-x-1/2 z-20 flex items-center flex-nowrap whitespace-nowrap gap-2 px-3.5 py-2 rounded-xl border shadow-2xl backdrop-blur-md bg-slate-900/95 border-slate-700 text-xs text-slate-100 max-w-[95%] overflow-x-auto">
              {/* Loai Vung Dropdown */}
              <div className="flex items-center gap-1.5 shrink-0">
                {selectedRoom ? <span className="flex items-center gap-1 text-indigo-200"><DoorClosed className="h-4 w-4" />{vi ? 'Phòng' : 'Room'}</span> : <>
                  <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: zoneTemplate(selectedZone.type).color }} />
                  <select
                    value={selectedZone.type || 'KEEP_OUT'}
                    onChange={(e) => handleUpdateSelectedZone('type', e.target.value)}
                    className="px-2 py-1 rounded bg-slate-800 border border-slate-700 font-bold text-[11px] text-white focus:outline-none cursor-pointer"
                  >
                    <option value="KEEP_OUT">{vi ? 'Cấm Vào (KEEP OUT)' : 'Keep-Out Zone'}</option>
                    <option value="SPEED_ZONE">{vi ? 'Giới Hạn Tốc Độ' : 'Speed Limit Zone'}</option>
                    <option value="NO_STOP">{vi ? 'Cấm Dừng (NO STOP)' : 'No-Stop Zone'}</option>
                  </select>
                </>}
              </div>

              {/* Input Ten Vung */}
              <input
                type="text"
                value={selectedZone.name || ''}
                onChange={(e) => handleUpdateSelectedZone('name', e.target.value)}
                aria-label={selectedRoom ? (vi ? 'Tên phòng' : 'Room name') : (vi ? 'Tên vùng' : 'Zone name')}
                placeholder={selectedRoom ? (vi ? 'Đặt tên phòng...' : 'Enter room name...') : (vi ? 'Đặt tên vùng...' : 'Enter zone name...')}
                maxLength={100}
                className="w-40 sm:w-48 px-2 py-1 rounded bg-slate-800 border border-slate-700 text-xs font-semibold text-white focus:outline-none"
              />
              {/* Neu la SPEED_ZONE: input toc do */}
              {selectedZone.type === 'SPEED_ZONE' && <SpeedZoneLimitInput
                zone={selectedZone}
                onCommit={(speed) => handleUpdateSelectedZone('speed_limit', speed)}
                motorMinSpeed={healthState?.motor_min_linear_speed_mps}
                onDirty={() => markZoneDirty(selectedZone.id)}
                onValidityChange={setIsZoneSpeedValid}
              />}

              {/* Tam & Kich thuoc */}
              <div className="flex items-center gap-1.5 px-2 py-1 rounded bg-slate-800 border border-slate-700 font-mono text-[10px] shrink-0 text-slate-300">
                <span className="text-slate-400">{vi ? 'Tâm:' : 'Center:'}</span>
                <span className="font-bold text-cyan-400">
                  ({Number(selectedZone.x).toFixed(2)}, {Number(selectedZone.y).toFixed(2)})
                </span>
                {isPolygonZone(selectedZone) ? (
                  <>
                    <span className="ml-2 text-cyan-300">
                      {vi ? `Đa giác · ${selectedZone.vertices.length} đỉnh` : `Polygon · ${selectedZone.vertices.length} pts`}
                    </span>
                    <span className={selectedZoneVertex === null ? 'text-slate-400' : 'text-amber-300'}>
                      {selectedZoneVertex === null
                        ? (vi ? 'Chọn đỉnh để kéo hoặc xóa' : 'Select vertex to drag or delete')
                        : (vi ? `Đã chọn đỉnh ${selectedZoneVertex + 1}` : `Vertex ${selectedZoneVertex + 1} selected`)}
                    </span>
                    <span className="text-slate-400">{vi ? '· Bấm cạnh để thêm đỉnh' : '· Click edge to add vertex'}</span>
                    <button type="button" onClick={handleDeleteSelectedVertex}
                      disabled={selectedZoneVertex === null || selectedZone.vertices.length <= 3 || !!dragState}
                      title={selectedZone.vertices.length <= 3
                        ? (vi ? 'Đa giác phải giữ ít nhất 3 đỉnh' : 'Polygon must keep at least 3 vertices')
                        : (vi ? 'Xóa đỉnh đang chọn và nối hai đỉnh liền kề (Delete)' : 'Delete selected vertex (Delete)')}
                      className="ml-1 flex items-center gap-1 rounded border border-rose-800 bg-rose-950/60 px-2 py-1 text-rose-300 hover:bg-rose-900 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer">
                      <Trash2 className="h-3 w-3" /> {vi ? 'Xóa đỉnh (Delete)' : 'Delete vertex (Del)'}
                    </button>
                  </>
                ) : <>
                  <span className="text-slate-400 ml-1">{vi ? 'KT:' : 'Size:'}</span>
                  <input
                    type="number"
                    step="0.1"
                    min="0.3"
                    max="5.0"
                    value={selectedZone.width || 1.0}
                    onChange={(e) => handleUpdateSelectedZone('width', Math.max(0.2, parseFloat(e.target.value) || 0.3))}
                    className="w-11 px-1 py-0.5 rounded text-center font-bold bg-slate-900 border border-slate-700 text-white focus:outline-none"
                    title="Chiều rộng (m)"
                  />
                  <span>×</span>
                  <input
                    type="number"
                    step="0.1"
                    min="0.3"
                    max="5.0"
                    value={selectedZone.height || 1.0}
                    onChange={(e) => handleUpdateSelectedZone('height', Math.max(0.2, parseFloat(e.target.value) || 0.3))}
                    className="w-11 px-1 py-0.5 rounded text-center font-bold bg-slate-900 border border-slate-700 text-white focus:outline-none"
                    title="Chiều dài (m)"
                  />
                  <span>m</span>
                  <input
                    type="number"
                    step="15"
                    value={normalizeZoneYaw(selectedZone.yaw)}
                    onChange={(e) => handleUpdateSelectedZone('yaw', normalizeZoneYaw(e.target.value))}
                    className="w-12 px-1 py-0.5 rounded text-center font-bold bg-slate-900 border border-slate-700 text-white focus:outline-none"
                    aria-label="Góc xoay vùng (độ)"
                    title="Góc xoay vùng (độ)"
                  />
                  <span>°</span>
                </>}
              </div>

              {/* Nut Luu Vung */}
              <button
                type="button"
                onClick={handleSaveZones}
                disabled={isSavingZones || !hasUnsavedMapZones || !isZoneSpeedValid}
                className={`p-1.5 rounded-lg border cursor-pointer transition-colors shrink-0 flex items-center justify-center ${hasUnsavedMapZones
                  ? 'bg-emerald-600 hover:bg-emerald-700 text-white border-emerald-500 animate-pulse'
                  : 'bg-slate-800 text-slate-500 border-slate-700 cursor-not-allowed'
                  }`}
                title={isSavingZones ? 'Đang lưu...' : selectedRoom ? 'Lưu phòng' : 'Lưu vùng vào CSDL'}
              >
                <Save className={`w-3.5 h-3.5 ${isSavingZones ? 'animate-spin' : ''}`} />
              </button>

              {/* Nut Xoa Vung */}
              <button
                type="button"
                onClick={() => handleDeleteZone(selectedZone.id)}
                className="p-1.5 rounded-lg border text-rose-400 hover:text-white bg-rose-950/60 hover:bg-rose-900 border-rose-800 cursor-pointer transition-colors shrink-0"
                title="Xóa vùng này"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>

              {/* Nut Hoan Tat */}
              <button
                type="button"
                onClick={() => setSelectedZone(null)}
                className="p-1.5 rounded-lg border text-slate-400 hover:text-white bg-slate-800 hover:bg-slate-700 border-slate-700 cursor-pointer transition-colors shrink-0"
                title="Đóng thanh chỉnh sửa"
              >
                <Check className="w-3.5 h-3.5 text-emerald-400" />
              </button>
            </div>
          )}

          {/* FLOATING ACTION BAR: CHINH SUA ENDPOINT */}
          {selectedEndpoint && (
            <div className="hc-cream-popup absolute bottom-5 left-1/2 -translate-x-1/2 z-20 flex items-center flex-nowrap whitespace-nowrap gap-2 px-3.5 py-2 rounded-xl border shadow-2xl backdrop-blur-md bg-[#FAF6EB]/95 border-[#D3BF9C] text-xs text-[#252823] max-w-[95%] overflow-x-auto">
              {/* Dropdown Loai Endpoint (khóa nếu là điểm dừng gắn phòng) */}
              <div className="flex items-center gap-1.5 shrink-0">
                <span
                  className="w-2.5 h-2.5 rounded-full shrink-0"
                  style={{ backgroundColor: getEndpointTemplateInfo(selectedEndpoint.type).color }}
                />
                {selectedEndpointRoom ? (
                  <span
                    className="px-2 py-1 rounded bg-[#155f55] border border-[#155f55] font-bold text-[11px] text-white"
                    title={vi
                      ? `Điểm dừng gắn với phòng "${selectedEndpointRoom.name}" — chỉ có thể di chuyển, muốn xóa hãy xóa phòng.`
                      : `Stop linked to room "${selectedEndpointRoom.name}" — move-only, delete the room to remove.`}
                  >
                    {vi ? 'Điểm phòng · Chỉ di chuyển' : 'Room stop · Move only'}
                  </span>
                ) : (
                  <select
                    value={selectedEndpoint.type || 'WAYPOINT'}
                    onChange={(e) => handleUpdateSelectedEndpoint('type', e.target.value)}
                    className="px-2 py-1 rounded bg-slate-800 border border-slate-700 font-bold text-[11px] text-white focus:outline-none cursor-pointer"
                  >
                    {OTTO_ENDPOINT_TEMPLATES.map((tmpl) => (
                      <option key={tmpl.type} value={tmpl.type}>
                        {tmpl.type === 'WAYPOINT' ? 'Waypoint' : tmpl.type === 'CHARGER' ? (vi ? 'Trạm Sạc' : 'Charger') : (vi ? 'Điểm Đỗ' : 'Park')}
                      </option>
                    ))}
                  </select>
                )}
              </div>

              {/* Input Ten Endpoint */}
              <input
                type="text"
                value={selectedEndpoint.name || ''}
                onChange={(e) => handleUpdateSelectedEndpoint('name', e.target.value)}
                placeholder="Đặt tên điểm mốc..."
                className="w-40 sm:w-48 px-2 py-1 rounded bg-slate-800 border border-slate-700 text-xs font-semibold text-white focus:outline-none"
              />
              <input
                type="text"
                aria-label="Tầng của điểm mốc"
                placeholder="Tầng 1"
                maxLength={50}
                value={selectedEndpoint.floor ?? 'Sảnh Tầng 1'}
                onChange={(e) => handleUpdateSelectedEndpoint('floor', e.target.value)}
                className="w-28 px-2 py-1 rounded bg-slate-800 border border-slate-700 text-xs text-white focus:outline-none"
              />

              {/* Toa do X, Y */}
              <div className="flex items-center gap-1.5 px-2 py-1 rounded bg-slate-800 border border-slate-700 font-mono text-[10px] shrink-0 text-slate-300">
                <span className="text-slate-400">X:</span>
                <input
                  type="number"
                  step="0.05"
                  value={selectedEndpoint.x}
                  onChange={(e) => handleUpdateSelectedEndpoint('x', parseFloat(e.target.value) || 0.0)}
                  className="w-12 px-1 py-0.5 rounded text-center font-bold bg-slate-900 border border-slate-700 text-cyan-400 focus:outline-none"
                />
                <span className="text-slate-400">Y:</span>
                <input
                  type="number"
                  step="0.05"
                  value={selectedEndpoint.y}
                  onChange={(e) => handleUpdateSelectedEndpoint('y', parseFloat(e.target.value) || 0.0)}
                  className="w-12 px-1 py-0.5 rounded text-center font-bold bg-slate-900 border border-slate-700 text-cyan-400 focus:outline-none"
                />
                <span>m</span>
              </div>

              {/* Nut Dieu Huong Toi Day / Dung khi dang chay */}
              {isNavigating && navigatingEndpointId === selectedEndpoint.id ? (
                <button
                  type="button"
                  onClick={handleStop}
                  className="px-2.5 py-1 rounded bg-rose-600 hover:bg-rose-500 text-white font-bold text-xs flex items-center gap-1 cursor-pointer transition-colors shrink-0"
                  title={vi ? 'Dừng robot ngay (Space)' : 'Stop robot now (Space)'}
                >
                  <Square className="w-3.5 h-3.5 fill-current" />
                  <span>{vi ? 'Dừng' : 'Stop'}</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => handleNavigateToEndpoint(selectedEndpoint)}
                  disabled={Boolean(endpointNavigationLock)}
                  className="px-2.5 py-1 rounded bg-cyan-600 hover:bg-cyan-500 text-white font-bold text-xs flex items-center gap-1 cursor-pointer transition-colors shrink-0 disabled:opacity-50 disabled:cursor-not-allowed"
                  title={endpointNavigationLock || (vi ? 'Điều hướng robot chạy tới điểm này' : 'Navigate robot to this waypoint')}
                >
                  <Navigation className="w-3.5 h-3.5" />
                  <span>{vi ? 'Tới Đích' : 'Go Here'}</span>
                </button>
              )}

              {/* Nut Luu Endpoint */}
              <button
                type="button"
                onClick={handleSaveEndpoints}
                disabled={isSavingEndpoints || !hasUnsavedEndpoints}
                className={`p-1.5 rounded-lg border cursor-pointer transition-colors shrink-0 flex items-center justify-center ${hasUnsavedEndpoints
                  ? 'bg-emerald-600 hover:bg-emerald-700 text-white border-emerald-500 animate-pulse'
                  : 'bg-slate-800 text-slate-500 border-slate-700 cursor-not-allowed'
                  }`}
                title={isSavingEndpoints ? (vi ? 'Đang lưu...' : 'Saving...') : (vi ? 'Lưu điểm mốc vào CSDL' : 'Save waypoint')}
              >
                <Save className={`w-3.5 h-3.5 ${isSavingEndpoints ? 'animate-spin' : ''}`} />
              </button>

              {/* Nut Xoa Endpoint (ẩn nếu waypoint đang gắn với phòng) */}
              {!selectedEndpointRoom && (
                <button
                  type="button"
                  onClick={() => handleDeleteEndpoint(selectedEndpoint.id)}
                  className="p-1.5 rounded-lg border text-rose-400 hover:text-white bg-rose-950/60 hover:bg-rose-900 border-rose-800 cursor-pointer transition-colors shrink-0"
                  title={vi ? 'Xóa điểm mốc này' : 'Delete this waypoint'}
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              )}

              {/* Nut Hoan Tat */}
              <button
                type="button"
                onClick={() => setSelectedEndpoint(null)}
                className="p-1.5 rounded-lg border text-slate-400 hover:text-white bg-slate-800 hover:bg-slate-700 border-slate-700 cursor-pointer transition-colors shrink-0"
                title={vi ? 'Đóng thanh chỉnh sửa' : 'Close edit bar'}
              >
                <Check className="w-3.5 h-3.5 text-emerald-400" />
              </button>
            </div>
          )}

          {zoneDrawType && (
            <section aria-label={vi ? 'Công cụ vẽ vùng' : 'Zone drawing tools'} className="mt-2 w-full shrink-0 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-[11px] text-amber-950">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                {renderZoneShapePicker({ keepDrawing: true })}
                {zoneDrawShape === 'polygon' && (
                  <>
                    <span className="font-semibold tabular-nums">{zoneDraft?.vertices?.length || 0}/{MAX_ZONE_VERTICES} {vi ? 'đỉnh' : 'pts'}</span>
                    <button type="button" disabled={(zoneDraft?.vertices?.length || 0) < 3} onClick={finishPolygon} className="rounded bg-emerald-700 px-2 py-1 font-semibold text-white disabled:opacity-40 cursor-pointer">{vi ? 'Hoàn tất' : 'Finish'}</button>
                    <button type="button" disabled={!zoneDraft?.vertices?.length} onClick={() => setZoneDraft((draft) => draft && { ...draft, vertices: draft.vertices.slice(0, -1) })} className="rounded border border-amber-300 bg-white px-2 py-1 font-semibold disabled:opacity-40 cursor-pointer">{vi ? 'Bỏ đỉnh cuối' : 'Undo vertex'}</button>
                  </>
                )}
                <button type="button" onClick={() => { setZoneDraft(null); setZoneDrawType(null); }} className="rounded border border-amber-300 bg-white px-2 py-1 font-semibold cursor-pointer">{vi ? 'Hủy (Esc)' : 'Cancel (Esc)'}</button>
              </div>
              <p className="mt-1 break-words leading-snug">
                <strong>{zoneDrawType === ROOM_ZONE.type ? (newRoomName.trim() || (vi ? 'phòng' : 'room')) : drawingZoneLabel}</strong>
                {' · '}{zoneDrawShape === 'polygon'
                  ? (vi ? 'Chấm từng đỉnh. Bấm đỉnh đầu hoặc Hoàn tất để đóng hình.' : 'Click each vertex. Click the first point or Finish to close.')
                  : (vi ? 'Kéo từ một góc đến góc đối diện.' : 'Drag from one corner to the opposite corner.')}
              </p>
            </section>
          )}

          <div className="mt-2 flex w-full flex-wrap items-center gap-2">
            <p role="status" aria-live="polite" className={`min-w-[12rem] flex-1 text-[11px] ${mapSchematic ? 'text-[#252823]' : 'text-slate-300'}`}>
              {piNav && <span className="block font-semibold">Pi · {piMission.label}</span>}
              {piNav ? navStatus : displayNavStatus}
            </p>
            {showInitialPoseAction && (
              <button
                type="button"
                onClick={toggleInitialPoseMode}
                disabled={isSettingPose}
                className="shrink-0 rounded border border-amber-500/50 bg-amber-50 px-2 py-1 text-[11px] font-semibold text-amber-950 hover:bg-amber-100 disabled:opacity-60"
              >
                {isPoseSetMode ? (vi ? 'Hủy đặt vị trí' : 'Cancel pose') : (vi ? 'Đặt vị trí trên map' : 'Set pose on map')}
              </button>
            )}
            {annotationError && <span role="status" className="text-[11px] font-semibold text-amber-600">{annotationError}</span>}
            {(isNavigating || piNav) && (
              <button
                type="button"
                onClick={handleStop}
                className="shrink-0 px-2 py-0.5 rounded bg-rose-950/80 hover:bg-rose-900 border border-rose-700 text-rose-300 font-bold cursor-pointer text-[10px] flex items-center gap-1 transition-colors"
              >
                <Square className="w-2.5 h-2.5 fill-current" />
                <span>{vi ? 'Dừng xe' : 'Stop robot'}</span>
              </button>
            )}
          </div>
        </div>

        {/* Hien thi tat ca cac popup dang duoc bat tren thanh icon ben phai (giu thu tu DOM on dinh). */}
        {openSections.filter((key) => key !== 'ROUTES').map((sectionKey, popupIndex) => {
          const zIndexOffset = popupZOrder.indexOf(sectionKey);
          return (
            <PhysicalMapPopup
              key={sectionKey}
              vi={vi}
              title={getPopupTitle(sectionKey)}
              zIndex={40 + (zIndexOffset >= 0 ? zIndexOffset : popupIndex)}
              initialOffset={{ x: -(popupIndex * 28), y: popupIndex * 32 }}
              closeOnOutsideClick={false}
              onFocus={() => focusPopup(sectionKey)}
              onClose={() => closePopup(sectionKey)}
            >
              {sectionKey === 'APPEARANCE' && <PhysicalMapAppearanceControls
                key={mapConfig.mapId}
                vi={vi}
                appearance={appearance}
                hasImage={Boolean(displayPixels)}
                showOriginal={showOriginalMap}
                onChange={updateMapAppearance}
                onToggleOriginal={() => {
                  setMapView(DEFAULT_VIEW);
                  setShowOriginalMap((current) => !current);
                }}
                rotationDegrees={rotationDegrees}
                estimatedRotation={estimatedRotation}
                mapLayers={mapActions}
              />}
              {sectionKey === 'MAP_ITEMS' && (
                <PhysicalMapItemsPanel
                  vi={vi}
                  endpoints={endpoints}
                  selectedEndpoint={selectedEndpoint}
                  isNavigating={isNavigating}
                  navigatingEndpointId={navigatingEndpointId}
                  isAddEndpointMode={isAddEndpointMode}
                  addEndpointType={addEndpointType}
                  addEndpointName={addEndpointName}
                  onChangeAddEndpointType={(nextType) => {
                    setAddEndpointType(nextType);
                    setAddEndpointName(null);
                  }}
                  onStartPointPlacement={startPointPlacement}
                  onAddEndpoint={handleAddEndpoint}
                  onSelectEndpoint={selectMapEndpoint}
                  onNavigateToEndpoint={handleNavigateToEndpoint}
                  endpointNavigationLock={endpointNavigationLock}
                  onDeleteEndpoint={handleDeleteEndpoint}
                  getEndpointTemplateInfo={getEndpointTemplateInfo}
                  zones={zones}
                  selectedZone={selectedZone}
                  zoneDrawShape={zoneDrawShape}
                  zoneDrawType={zoneDrawType}
                  newRoomName={newRoomName}
                  onNewRoomNameChange={setNewRoomName}
                  roomZoneType={ROOM_ZONE.type}
                  zoneTemplates={ZONE_TEMPLATES}
                  zoneShapePicker={zoneShapePicker}
                  isZoneSpeedValid={isZoneSpeedValid}
                  onToggleZoneDraw={toggleZoneDraw}
                  onSelectZone={(zone) => {
                    setSelectedZone(zone);
                    setSelectedEndpoint(null);
                    setZoneDrawType(null);
                    setZoneDraft(null);
                  }}
                  onDeleteZone={handleDeleteZone}
                  zoneTemplate={zoneTemplate}
                  roomByWaypointId={roomByWaypointId}
                  waypointByRoomId={waypointByRoomId}
                  hasUnsavedItems={hasUnsavedEndpoints || hasUnsavedMapZones}
                  isSavingItems={isSavingEndpoints || isSavingZones}
                  onSaveAllItems={handleSaveAllMapItems}
                  canUndo={canUndoMapEdit}
                  undoCount={mapUndoStack.length}
                  onUndo={handleUndoMapEdit}
                />
              )}
              {sectionKey === 'SYSTEM' && (
                <div className="pm-system">
                  {/* Telemetry */}
                  <div className="space-y-2">
                    <div className="flex items-center justify-between text-xs font-semibold text-[#252823]">
                      <span
                        className={`px-2 py-0.5 rounded-md text-[11px] font-semibold border ${isNavigating
                          ? 'bg-[#FDF4DC] text-[#7A5D18] border-[#E7D8AF]'
                          : poseStatus === 'located'
                            ? 'bg-[#E7F3EC] text-[#286342] border-[#C5DEC9]'
                            : 'bg-white text-[#4E4A42] border-[#D3BF9C]'
                          }`}
                      >
                        {piNav
                          ? piMission.label
                          : isNavigating
                            ? (vi ? 'Đang di chuyển' : 'Navigating')
                            : poseStatus === 'located'
                              ? (vi ? 'Đã định vị' : 'Localized')
                              : hasRobotPose
                                ? (vi ? 'Vị trí ước tính' : 'Estimated pose')
                                : (vi ? 'Chưa sẵn sàng' : 'Not ready')}
                      </span>
                      <span className="font-mono text-[11px] text-[#286342] bg-[#E7F3EC] border border-[#C5DEC9] px-2 py-0.5 rounded-md">
                        {vi ? 'Pin' : 'Battery'} {hardwareInfo.battery}%
                      </span>
                    </div>

                    <div className="pm-coordinates grid grid-cols-3 text-center">
                      <div className="py-1.5 px-2 rounded-lg bg-white border border-[#D3BF9C]">
                        <span className="text-[10px] text-[#4E4A42] block">X</span>
                        <span className="text-[#252823] font-bold text-xs font-mono">{hasRobotPose ? `${robotPose.x.toFixed(2)} m` : '—'}</span>
                      </div>
                      <div className="py-1.5 px-2 rounded-lg bg-white border border-[#D3BF9C]">
                        <span className="text-[10px] text-[#4E4A42] block">Y</span>
                        <span className="text-[#252823] font-bold text-xs font-mono">{hasRobotPose ? `${robotPose.y.toFixed(2)} m` : '—'}</span>
                      </div>
                      <div className="py-1.5 px-2 rounded-lg bg-white border border-[#D3BF9C]">
                        <span className="text-[10px] text-[#4E4A42] block">Yaw</span>
                        <span className="text-[#252823] font-bold text-xs font-mono">
                          {hasRobotPose ? `${((robotPose.yaw * 180) / Math.PI).toFixed(0)}°` : '—'}
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* Bản đồ & Nav2 */}
                  <div className="space-y-2">
                    <label className="flex items-center w-full bg-white px-2.5 py-1.5 rounded-lg border border-[#D3BF9C] text-xs">
                      <span className="text-[11px] font-semibold text-[#4E4A42] mr-1.5 shrink-0">Robot</span>
                      <select
                        aria-label={vi ? 'Chọn robot điều hướng' : 'Select navigation robot'}
                        disabled={piNav && isNavigating}
                        value={selectedRobotId}
                        onChange={(e) => handleSelectFleetRobot(e.target.value)}
                        className="bg-white text-[11px] font-semibold text-[#252823] outline-none cursor-pointer flex-1 min-w-0"
                      >
                        {!selectedRobot && (
                          <option value={selectedRobotId}>{selectedRobotId}</option>
                        )}
                        {fleetRobots.map((r) => (
                          <option key={r.id} value={r.id}>
                            {r.is_online ? '● Online' : '○ Offline'} · {r.code || r.id} — {r.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    {selectedRobot && (
                      <div className="flex flex-wrap items-center justify-between gap-1 px-1 text-[10px] font-mono text-[#4E4A42]">
                        <span>IP: {selectedRobot.ip_address || pi5Ip}</span>
                        <span>MAC: {selectedRobot.mac_address || (vi ? 'chưa xác thực' : 'unverified')}</span>
                      </div>
                    )}

                    {(() => {
                      const currentLayout = mapLayouts.find((m) => m.map_id === mapConfig.mapId) || null;
                      const isCurrentDefault = currentLayout ? isDefaultPhysicalMap(currentLayout.map_id, defaultMapId) : false;
                      const deleteBlocked = currentLayout ? mapDeleteBlockedReason(currentLayout.map_id) : (vi ? 'Chưa có bản đồ' : 'No map');
                      const storageScope = currentLayout?.storage_scope
                        || (currentLayout?.version ? 'BOTH' : 'LOCAL');
                      const versionSuffix = currentLayout?.version ? ` v${currentLayout.version}` : '';
                      const storageBadge = storageScope === 'BOTH'
                        ? { label: `Local + Supabase${versionSuffix}`, cls: 'border-[#B9D8C8] bg-[#ECF6F0] text-[#275A44]' }
                        : storageScope === 'CLOUD'
                          ? { label: `${vi ? 'Chỉ Supabase' : 'Supabase only'}${versionSuffix}`, cls: 'border-[#B8D2E8] bg-[#EDF5FB] text-[#244E73]' }
                          : { label: vi ? 'Chỉ Local' : 'Local only', cls: 'border-[#D3BF9C] bg-[#FAF6EB] text-[#5B5041]' };
                      return (
                        <div className="space-y-1">
                        <div className="flex items-center gap-1.5">
                          <label
                            className="flex items-center flex-1 min-w-0 bg-white px-2.5 py-1.5 rounded-lg border border-[#D3BF9C] text-xs"
                            title={vi
                              ? `${mapConfig.widthMeters}m × ${mapConfig.heightMeters}m • ${mapConfig.resolution}m/ô • gốc (${mapConfig.originX}, ${mapConfig.originY})`
                              : `${mapConfig.widthMeters}m × ${mapConfig.heightMeters}m • ${mapConfig.resolution}m/cell • origin (${mapConfig.originX}, ${mapConfig.originY})`}
                          >
                            <span className="text-[11px] font-semibold text-[#4E4A42] mr-1.5 shrink-0">
                              {vi ? `Bản đồ (${mapLayouts.length})` : `Maps (${mapLayouts.length})`}
                            </span>
                            <select
                              value={mapConfig.mapId}
                              onChange={(e) => handleSelectMap(e.target.value)}
                              disabled={Boolean(deletingMapId) || mapLayouts.length === 0}
                              className="bg-white text-[11px] font-semibold text-[#252823] outline-none cursor-pointer disabled:cursor-not-allowed flex-1 min-w-0"
                            >
                              {mapLayouts.length === 0 && (
                                <option value={mapConfig.mapId}>{mapConfig.name}</option>
                              )}
                              {mapLayouts.map((m) => (
                                <option key={m.map_id} value={m.map_id}>
                                  {isDefaultPhysicalMap(m.map_id, defaultMapId)
                                    ? `${m.name} (${vi ? 'mặc định' : 'default'})`
                                    : m.name} • {m.width_m}×{m.height_m}m
                                </option>
                              ))}
                            </select>
                          </label>
                          <button
                            type="button"
                            onClick={() => currentLayout && handleSetDefaultMap(currentLayout)}
                            disabled={!currentLayout || isCurrentDefault || isSettingDefaultMap || Boolean(deletingMapId)}
                            aria-label={
                              currentLayout
                                ? (isCurrentDefault
                                    ? (vi ? `${currentLayout.name} đang là bản đồ mặc định` : `${currentLayout.name} is the default map`)
                                    : (vi ? `Đặt ${currentLayout.name} làm bản đồ mặc định` : `Set ${currentLayout.name} as default map`))
                                : (vi ? 'Đặt bản đồ mặc định' : 'Set default map')
                            }
                            title={
                              !currentLayout
                                ? (vi ? 'Chưa có bản đồ' : 'No map')
                                : isCurrentDefault
                                  ? (vi ? `"${currentLayout.name}" đang là bản đồ mặc định` : `"${currentLayout.name}" is already the default map`)
                                  : (vi ? `Đặt "${currentLayout.name}" làm bản đồ mặc định` : `Set "${currentLayout.name}" as default map`)
                            }
                            className={`p-1.5 rounded-lg border transition-colors shrink-0 ${
                              isCurrentDefault
                                ? 'border-[#E7D8AF] bg-[#FDF4DC] text-[#9E6B15] cursor-default'
                                : 'border-[#D3BF9C] bg-white text-[#4E4A42] hover:bg-[#FDF4DC] hover:text-[#9E6B15] cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed'
                            }`}
                          >
                            <Star className={`h-3.5 w-3.5 ${isCurrentDefault ? 'fill-current' : ''}`} />
                          </button>
                          <button
                            type="button"
                            onClick={() => setMapListReload((value) => value + 1)}
                            disabled={mapListLoading}
                            aria-label={vi ? 'Làm mới danh sách bản đồ' : 'Refresh map list'}
                            title={mapListLoading ? (vi ? 'Đang tải bản đồ…' : 'Loading maps…') : (vi ? 'Làm mới danh sách bản đồ' : 'Refresh map list')}
                            className="p-1.5 rounded-lg border border-[#D3BF9C] bg-white text-[#252823] hover:bg-[#FAF6EB] cursor-pointer disabled:opacity-50 shrink-0"
                          >
                            <RefreshCw className={`h-3.5 w-3.5 ${mapListLoading ? 'animate-spin' : ''}`} />
                          </button>
                          <button
                            type="button"
                            onClick={() => currentLayout && handleDeleteMap(currentLayout)}
                            disabled={!currentLayout || Boolean(deletingMapId) || Boolean(deleteBlocked)}
                            aria-label={currentLayout ? (vi ? `Xóa bản đồ ${currentLayout.name}` : `Delete map ${currentLayout.name}`) : (vi ? 'Xóa bản đồ' : 'Delete map')}
                            title={deleteBlocked || (vi ? `Xóa bản đồ ${currentLayout?.name || ''}` : `Delete map ${currentLayout?.name || ''}`)}
                            className="p-1.5 rounded-lg border border-[#D3BF9C] bg-white text-[#9C3B36] hover:bg-[#FBEAE8] cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed shrink-0"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                        {currentLayout && (
                          <div className="flex items-center gap-1.5 text-[10px]">
                            <span className={`px-1.5 py-0.5 rounded border font-semibold ${storageBadge.cls}`}>
                              {storageBadge.label}
                            </span>
                            {storageScope === 'LOCAL' && (
                              <span className="text-[#6E6353]">{vi ? 'Chưa đồng bộ lên Supabase' : 'Not synced to Supabase'}</span>
                            )}
                          </div>
                        )}
                        </div>
                      );
                    })()}
                    {mapListError && <p role="alert" className="text-[11px] text-rose-800">{mapListError}</p>}

                    {visitedMultiMaps.length > 0 && (
                      <div className="px-2 py-1.5 rounded-lg bg-white border border-[#D3BF9C] text-[10px] space-y-0.5">
                        <div className="font-semibold text-[#252823]">
                          {vi
                            ? `Lịch sử đa bản đồ của ${selectedRobotId} (${visitedMultiMaps.length} map):`
                            : `Multi-map history for ${selectedRobotId} (${visitedMultiMaps.length} ${visitedMultiMaps.length === 1 ? 'map' : 'maps'}):`}
                        </div>
                        <div className="flex flex-wrap gap-1">
                          {visitedMultiMaps.slice(0, 6).map((entry) => (
                            <button
                              key={`hist-${entry.mapId}`}
                              type="button"
                              onClick={() => handleSelectMap(entry.mapId)}
                              className="px-1.5 py-0.5 rounded bg-[#FAF6EB] border border-[#D3BF9C] font-mono text-[9.5px] text-[#252823] hover:bg-[#F2ECE1] cursor-pointer"
                            >
                              {entry.mapId}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    <div className="flex flex-wrap items-center justify-between gap-1.5">
                      <div className="flex items-center bg-white p-0.5 rounded-lg border border-[#D3BF9C] text-[11px]">
                        <button
                          type="button"
                          onClick={() => setConnectionMode('pi5')}
                          className={`px-2 py-1 rounded-md font-semibold cursor-pointer transition-colors ${connectionMode === 'pi5'
                            ? 'bg-[#9E8055] text-[#FAF6EB]'
                            : 'text-[#4E4A42] hover:text-[#252823]'
                            }`}
                        >
                          Pi 5
                        </button>
                        <button
                          type="button"
                          onClick={() => setConnectionMode('ros2')}
                          disabled={piNav && isNavigating}
                          className={`px-2 py-1 rounded-md font-semibold cursor-pointer transition-colors ${connectionMode === 'ros2'
                            ? 'bg-[#9E8055] text-[#FAF6EB]'
                            : 'text-[#4E4A42] hover:text-[#252823]'
                            }`}
                        >
                          ROS 2
                        </button>
                      </div>

                      <span
                        className={`px-2 py-1 rounded-lg text-[11px] font-semibold border ${isWsConnected
                          ? 'bg-[#E7F3EC] text-[#286342] border-[#C5DEC9]'
                          : 'bg-[#FBEAE8] text-[#9C3B36] border-[#E8C5C2]'
                          }`}
                      >
                        {isWsConnected
                          ? connectionMode === 'pi5'
                            ? `Pi 5 (${pi5Ip})`
                            : 'ROS 2 Live'
                          : (vi ? 'Mất kết nối' : 'Disconnected')}
                      </span>
                    </div>

                    <div className="flex items-center justify-between text-[11px] font-semibold text-[#252823] pt-1 border-t border-[#D3BF9C]">
                      <span>{vi ? 'Chế độ tự đi' : 'Autonomous navigation'}</span>
                      <span
                        className={`px-2 py-0.5 rounded text-[10px] font-mono border ${nav2Runtime.mode === 'NAVIGATION'
                          ? 'bg-[#E7F3EC] text-[#286342] border-[#C5DEC9]'
                          : 'bg-white text-[#4E4A42] border-[#D3BF9C]'
                          }`}
                      >
                        {piNav
                          ? (piMission.online ? 'Pi online' : 'Pi offline')
                          : (vi
                              ? ({ NAVIGATION: 'Đang bật', STARTING: 'Đang khởi động', MAPPING: 'Đang quét map', EXPLORING: 'Đang tự quét', OFFLINE: 'Đang tắt', IDLE: 'Đang tắt', STOPPED: 'Đang tắt' })[nav2Runtime.mode]
                              : ({ NAVIGATION: 'Active', STARTING: 'Starting', MAPPING: 'Mapping', EXPLORING: 'Exploring', OFFLINE: 'Off', IDLE: 'Off', STOPPED: 'Off' })[nav2Runtime.mode]
                            ) || nav2Runtime.mode}
                        {piNav ? piMission.map_id && ` • ${piMission.map_id}` : nav2Runtime.activeMap && ` • ${nav2Runtime.activeMap}`}
                      </span>
                    </div>

                    <button
                      type="button"
                      onClick={handleStartNav2}
                      disabled={isStartingNav2 || piNav || piMission.checking}
                      className="w-full px-2.5 py-1.5 rounded-lg text-[11px] font-semibold flex items-center justify-center gap-1.5 cursor-pointer transition-colors border bg-[#9E8055] text-[#FAF6EB] border-[#9E8055] hover:bg-[#3A3D36] disabled:opacity-60"
                      title={vi ? 'Nạp bản đồ khu vực đang chọn để robot tự định vị và tự đi' : 'Load the selected map so the robot can localize and navigate'}
                    >
                      {isStartingNav2 && <RefreshCw className="w-3 h-3 animate-spin" />}
                      {piNav
                        ? (vi ? 'Nav2 chạy trực tiếp trên Pi' : 'Nav2 runs directly on Pi')
                        : nav2Runtime.mode === 'NAVIGATION' && nav2Runtime.activeMap === mapConfig.mapId
                          ? (vi ? 'Khởi động lại định vị bản đồ' : 'Restart map localization')
                          : (vi ? `Bật định vị bản đồ (${mapConfig.mapId})` : `Start map localization (${mapConfig.mapId})`)}
                    </button>

                    <p role="status" aria-live="polite" className="text-[11px] leading-snug text-[#252823] bg-white border border-[#D3BF9C] rounded-lg px-2.5 py-1.5 break-words">
                      {piNav ? piMission.label : displayNavStatus}
                    </p>
                  </div>

                  {/* Initial pose controls use the WSL ROS bridge. */}
                  {!piNav && <div className="space-y-2">
                    <div className="flex items-center justify-between text-xs font-semibold text-[#252823]">
                      <span>{vi ? 'Vị trí ban đầu' : 'Initial pose'}</span>
                      {isSettingPose && <RefreshCw className="w-3.5 h-3.5 text-[#286342] animate-spin" />}
                    </div>

                    <div className="grid grid-cols-2 gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          toggleInitialPoseMode();
                          closePopup();
                        }}
                        disabled={isSettingPose || !navigationMapReady}
                        className={`px-2 py-1.5 rounded-lg text-[11px] font-semibold cursor-pointer transition-colors border disabled:opacity-45 disabled:cursor-not-allowed ${isPoseSetMode
                          ? 'bg-[#E7F3EC] text-[#286342] border-[#9EC9AF]'
                          : 'bg-white text-[#252823] border-[#D3BF9C] hover:bg-[#FAF6EB]'
                          }`}
                        title={vi ? 'Click vị trí robot trên bản đồ và kéo theo hướng mũi xe' : 'Click robot position on map and drag toward heading'}
                      >
                        {isPoseSetMode ? (vi ? 'Hủy chọn' : 'Cancel') : (vi ? 'Chọn trên map' : 'Pick on map')}
                      </button>
                      <button
                        type="button"
                        onClick={handleSetPoseAtDock}
                        disabled={isSettingPose || !navigationMapReady || !dockEndpoint}
                        className="px-2 py-1.5 rounded-lg text-[11px] font-semibold cursor-pointer transition-colors border bg-white text-[#252823] border-[#D3BF9C] hover:bg-[#FAF6EB] disabled:opacity-45 disabled:cursor-not-allowed"
                        title={vi ? 'Đặt xe đang đứng tại Trạm sạc' : 'Place robot pose at the charging dock'}
                      >
                        {vi ? 'Đặt tại Dock' : 'Place at Dock'}
                      </button>
                    </div>

                    <div className="flex items-center justify-between gap-2">
                      <span
                        className={`text-[11px] font-medium ${isLocalized
                          ? 'text-[#286342]'
                          : managerLoc.tone === 'busy'
                            ? 'text-[#7A5D18]'
                            : managerLoc.tone === 'bad'
                              ? 'text-[#9C3B36]'
                              : 'text-[#4E4A42]'
                          }`}
                        title={managerLoc.fresh ? managerLoc.reason : undefined}
                      >
                        {managerLoc.fresh
                          ? managerLoc.label
                          : localizationReady
                            ? (vi ? 'Đã định vị' : 'Localized')
                            : (vi ? 'Chưa xác nhận vị trí' : 'Pose not confirmed')}
                      </span>
                      <button
                        type="button"
                        onClick={handleRelocalize}
                        disabled={isSettingPose || !navigationMapReady || Boolean(managerLoc.relocalizing)}
                        className="px-2 py-1 rounded-md text-[10px] font-semibold cursor-pointer transition-colors border bg-white text-[#252823] border-[#D3BF9C] hover:bg-[#FAF6EB] disabled:opacity-45 disabled:cursor-not-allowed"
                        title={vi ? 'Giữ xe đứng yên và tìm lại vị trí bằng LiDAR' : 'Keep robot still and relocalize using LiDAR'}
                      >
                        {managerLoc.relocalizing ? (vi ? 'Đang định vị...' : 'Relocalizing...') : (vi ? 'Định vị lại' : 'Relocalize')}
                      </button>
                    </div>

                    {isPoseSetMode ? (
                      <p className="text-[10px] text-[#286342] leading-snug">
                        {vi ? 'Nhấn giữ tại vị trí xe và kéo theo hướng mũi xe.' : 'Press at robot position and drag in heading direction.'}
                      </p>
                    ) : !navigationMapReady && (
                      <p className="text-[10px] text-[#4E4A42] leading-snug">
                        {vi ? 'Cần bật Nav2 trước khi đặt vị trí.' : 'Enable Nav2 before setting initial pose.'}
                      </p>
                    )}
                  </div>}
                </div>
              )}

              {sectionKey === 'TELEOP' && piNav && (
                <div className="space-y-3 rounded-xl border border-[#D3BF9C] bg-[#F2ECE1] p-3 text-xs text-[#252823]">
                  <p>{vi ? 'Pi đang giữ quyền điều khiển. Lái tay qua mạng đã khóa.' : 'Pi holds motion control. Network teleop is locked.'}</p>
                  <button type="button" onClick={handleStop}
                    className="w-full rounded-lg bg-rose-600 px-3 py-2 font-bold text-white">
                    {vi ? 'Dừng xe' : 'Stop robot'}
                  </button>
                </div>
              )}
              {sectionKey === 'TELEOP' && !piNav && (
                <div className="p-3 rounded-xl bg-[#F2ECE1] border border-[#D3BF9C] space-y-3">
                  <div className="flex items-center justify-between text-xs font-semibold text-[#252823]">
                    <span>{vi ? 'Điều khiển (WASD)' : 'Manual Control (WASD)'}</span>
                    <span className="px-2 py-0.5 rounded-md bg-white border border-[#D3BF9C] text-[10px] text-[#252823] font-mono">
                      {speedPercent}% · {maxLinearSpeed.toFixed(2)}m/s
                    </span>
                  </div>

                  {/* D-Pad */}
                  <div className="flex flex-col items-center justify-center gap-1.5">
                    <button
                      type="button"
                      onMouseDown={() => sendTeleopCommand('forward', maxLinearSpeed, 0.0)}
                      onMouseUp={() => sendTeleopCommand('stop', 0.0, 0.0)}
                      onTouchStart={() => sendTeleopCommand('forward', maxLinearSpeed, 0.0)}
                      onTouchEnd={() => sendTeleopCommand('stop', 0.0, 0.0)}
                      className="w-11 h-9 rounded-lg bg-white hover:bg-[#FAF6EB] active:bg-[#9E8055] active:text-[#FAF6EB] border border-[#D3BF9C] flex items-center justify-center text-[#252823] cursor-pointer transition-colors"
                      title={vi ? 'Tiến (W)' : 'Forward (W)'}
                    >
                      <ChevronUp className="w-4 h-4" />
                    </button>

                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onMouseDown={() => sendTeleopCommand('left', 0.0, 0.5)}
                        onMouseUp={() => sendTeleopCommand('stop', 0.0, 0.0)}
                        onTouchStart={() => sendTeleopCommand('left', 0.0, 0.5)}
                        onTouchEnd={() => sendTeleopCommand('stop', 0.0, 0.0)}
                        className="w-11 h-9 rounded-lg bg-white hover:bg-[#FAF6EB] active:bg-[#9E8055] active:text-[#FAF6EB] border border-[#D3BF9C] flex items-center justify-center text-[#252823] cursor-pointer transition-colors"
                        title={vi ? 'Quay trái (A)' : 'Turn left (A)'}
                      >
                        <ChevronLeft className="w-4 h-4" />
                      </button>

                      <button
                        type="button"
                        onClick={handleStop}
                        className="w-11 h-9 rounded-lg bg-[#FBEAE8] hover:bg-[#F6D7D4] border border-[#E8C5C2] flex items-center justify-center text-[#9C3B36] font-bold text-[10px] cursor-pointer transition-colors"
                        title={vi ? 'Dừng (Space)' : 'Stop (Space)'}
                      >
                        STOP
                      </button>

                      <button
                        type="button"
                        onMouseDown={() => sendTeleopCommand('right', 0.0, -0.5)}
                        onMouseUp={() => sendTeleopCommand('stop', 0.0, 0.0)}
                        onTouchStart={() => sendTeleopCommand('right', 0.0, -0.5)}
                        onTouchEnd={() => sendTeleopCommand('stop', 0.0, 0.0)}
                        className="w-11 h-9 rounded-lg bg-white hover:bg-[#FAF6EB] active:bg-[#9E8055] active:text-[#FAF6EB] border border-[#D3BF9C] flex items-center justify-center text-[#252823] cursor-pointer transition-colors"
                        title={vi ? 'Quay phải (D)' : 'Turn right (D)'}
                      >
                        <ChevronRight className="w-4 h-4" />
                      </button>
                    </div>

                    <button
                      type="button"
                      onMouseDown={() => sendTeleopCommand('backward', -maxLinearSpeed, 0.0)}
                      onMouseUp={() => sendTeleopCommand('stop', 0.0, 0.0)}
                      onTouchStart={() => sendTeleopCommand('backward', -maxLinearSpeed, 0.0)}
                      onTouchEnd={() => sendTeleopCommand('stop', 0.0, 0.0)}
                      className="w-11 h-9 rounded-lg bg-white hover:bg-[#FAF6EB] active:bg-[#9E8055] active:text-[#FAF6EB] border border-[#D3BF9C] flex items-center justify-center text-[#252823] cursor-pointer transition-colors"
                      title={vi ? 'Lùi (S)' : 'Backward (S)'}
                    >
                      <ChevronDown className="w-4 h-4" />
                    </button>
                  </div>

                  {/* Speed slider */}
                  <div className="space-y-1">
                    <div className="flex justify-between text-[10px] text-[#4E4A42]">
                      <span>{vi ? 'Tốc độ quét' : 'Drive speed'}</span>
                      <span>{vi ? 'Tối đa 50%' : 'Max 50%'}</span>
                    </div>
                    <input
                      type="range"
                      min="15"
                      max="50"
                      step="5"
                      value={speedPercent}
                      onChange={(e) => {
                        const val = parseInt(e.target.value, 10);
                        setSpeedPercent(val);
                        setMaxLinearSpeed(Number((val * 0.0048).toFixed(2)));
                      }}
                      className="w-full h-1.5 bg-[#E5DCCD] rounded-lg appearance-none cursor-pointer accent-[#252823]"
                    />
                  </div>
                </div>
              )}

              {sectionKey === 'HARDWARE' && (
                <PhysicalMapHardwareStatusPanel
                  pi5Ip={pi5Ip}
                  isPiConnected={isPiConnected}
                  isRosConnected={isRosConnected}
                  rosbridgeUrl={ROSBRIDGE_DEFAULT_URL}
                  nav2Runtime={nav2Runtime}
                  language={language}
                />
              )}

              {sectionKey === 'DIAGNOSTICS' && (
                <PhysicalMapTelemetryTracePanel language={language} />
              )}

            </PhysicalMapPopup>
          );
        })}

        {/* Thanh icon: luon hien; bam icon de bat/tat popup tuong ung */}
        <nav
          data-physical-map-sidebar
          aria-label={vi ? 'Bảng điều khiển bản đồ' : 'Map control panel'}
          className="pm-rail w-12 shrink-0 flex flex-col items-center gap-1 py-2 overflow-y-auto [&>button]:shrink-0 [&>div]:shrink-0"
        >
          <button
            type="button"
            onClick={() => handlePanelRail(null)}
            title={openSections.length > 0 ? (vi ? 'Đóng tất cả popup' : 'Close all popups') : (vi ? 'Mở popup điều khiển' : 'Open control panel')}
            aria-label={openSections.length > 0 ? (vi ? 'Đóng tất cả popup' : 'Close all popups') : (vi ? 'Mở popup điều khiển' : 'Open control panel')}
            aria-haspopup="dialog"
            aria-expanded={openSections.length > 0}
            className="w-9 h-9 rounded-lg flex items-center justify-center text-[#4E4A42] hover:text-[#252823] hover:bg-[#E2D8C8] cursor-pointer transition-colors"
          >
            {openSections.length > 0 ? <PanelRightClose className="w-5 h-5" /> : <PanelRightOpen className="w-5 h-5" />}
          </button>
          <div className="w-7 h-px bg-[#E2D8C8] my-1" />
          {PANEL_SECTIONS.map((section) => {
            const { key } = section;
            const label = panelSectionLabel(section, language);
            const Icon = PANEL_ICONS[key];
            const active = openSections.includes(key);
            const count = key === 'MAP_ITEMS'
              ? endpoints.length + zones.length
              : key === 'HARDWARE' && hardwareMonitor.faults.length > 0
                ? hardwareMonitor.faults.length
                : null;
            const title = count == null ? label : `${label} (${count})`;
            return (
              <button
                key={key}
                type="button"
                onClick={() => handlePanelRail(key)}
                title={title}
                aria-label={title}
                aria-haspopup="dialog"
                aria-expanded={active}
                className="relative w-9 h-9 rounded-lg flex items-center justify-center cursor-pointer transition-colors"
              >
                <Icon className="w-[18px] h-[18px]" />
                {key === 'HARDWARE' && hardwareMonitor.faults.length > 0 && (
                  <span className="absolute -top-1 -right-1 min-w-[16px] h-4 px-1 rounded-full bg-[#9C3B36] text-white text-[9px] font-bold flex items-center justify-center">
                    {hardwareMonitor.faults.length}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        {(mapImageError || mapListError) && !loadedMapImage && (
          <div className="absolute bottom-14 left-1/2 -translate-x-1/2 z-30 flex items-center gap-3 px-4 py-2 rounded-xl border border-[#E8C5C2] bg-[#FFF8F7] text-[#9C3B36] shadow-md text-xs">
            <span className="font-semibold">{mapListError || mapImageError}</span>
            <button
              type="button"
              onClick={() => setMapListReload((v) => v + 1)}
              className="px-2.5 py-1 rounded-lg bg-[#9C3B36] text-white font-bold hover:opacity-90 cursor-pointer"
            >
              {vi ? 'Thử lại' : 'Retry'}
            </button>
          </div>
        )}

        <HardwareFaultAlertModal
          faults={hardwareMonitor.faults}
          isOpen={hardwareMonitor.isPopupOpen}
          hideBadge
          refreshing={hardwareMonitor.refreshing}
          onClose={hardwareMonitor.dismissPopup}
          onOpenPopup={hardwareMonitor.openPopup}
          onRefresh={hardwareMonitor.refreshNow}
          onOpenHardwarePanel={() => {
            hardwareMonitor.dismissPopup();
            if (!openSections.includes('HARDWARE')) {
              handlePanelRail('HARDWARE');
            }
          }}
          language={language}
        />
      </div>
    </div>
  );
};
