import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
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
} from '../../../services/rosbridgeService';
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
  fetchRos2RuntimeStatus,
  startRos2Navigation,
  updateRos2KeepoutMask,
  DEFAULT_PHYSICAL_MAP_ID, isDefaultPhysicalMap,
} from '../../../services/workflowApi';
import { buildCostmapImage, pathMsgToPoints } from './physicalMapCostmap';
import { drawPolygonZone, drawRoomLabel } from './physicalMapZoneDrawing';
import {
  amclPoseIsReliable, composeMapPose, laserPointToMap, localizationFromManager, navigationBlockingReason,
  obstacleClearanceAt, routeLegWallViolation, routePointWallViolation, sendNav2Endpoint, TURN_CLEARANCE_M,
} from './physicalMapNavigation';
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
  Activity,
  Cpu,
  Wifi,
  WifiOff,
  MapPin,
  Zap,
  RefreshCw,
  Sliders,
  ChevronUp,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Navigation,
  Layers,
  Eye,
  EyeOff,
  ShieldCheck,
  Battery,
  Compass,
  Plus,
  Save,
  Trash2,
  Check,
  X,
  Edit2,
  AlertTriangle,
  Crosshair,
  Home,
  Square,
  PanelRightClose,
  PanelRightOpen,
  Gamepad2,
  ShieldBan,
  LocateFixed,
  Gauge,
  DoorClosed,
  Wand2,
  ZoomIn,
  ZoomOut,
  Maximize2,
  MoveHorizontal,
} from 'lucide-react';
import { PANEL_SECTIONS, fitCanvasSize, loadPanelState, savePanelState } from './physicalMapPanel';
import PhysicalMapPopup from './PhysicalMapPopup';
import PhysicalMapAppearanceControls from './PhysicalMapAppearanceControls';
import { PhysicalMapRoutePlanner } from './PhysicalMapRoutePlanner';
import { useCurrentWorkflows, workflowIsRunning } from './workflow/WorkflowCurrentStatus';
import { routePoint, routeIsClosed, routePointRole, pickRoutePoints, removeRoutePoint, relocateRoutePoint, SELECTED_MAP_STORAGE_KEY } from '../../../utils/physicalMapRoute';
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

// Icon cho tung phan cua thanh ben phai (thu tu = PANEL_SECTIONS)
const PANEL_ICONS = {
  telemetry: Gauge,
  nav2: Compass,
  APPEARANCE: Wand2,
  pose: LocateFixed,
  WAYPOINTS: MapPin,
  ROUTES: Navigation,
  ZONES: ShieldBan,
  TELEOP: Gamepad2,
};

const PI5_IP = import.meta.env.VITE_PI5_IP || '100.93.152.7';
const PI5_API = `http://${PI5_IP}:8000/api/v1`;
const PI5_WS = `ws://${PI5_IP}:8000/api/v1/map/ws`;
const ROSBRIDGE_DEFAULT_URL = import.meta.env.VITE_ROSBRIDGE_URL || 'ws://127.0.0.1:9090';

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
  name: isDefaultPhysicalMap(layout.map_id) ? DEFAULT_PHYSICAL_MAP_ID : layout.name,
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
  const { t } = useLanguage();
  const { data: currentWorkflows } = useCurrentWorkflows({ includeRoute: true });
  const runningRobot = currentWorkflows?.robot;
  const activeRoute = runningRobot?.route;
  const canvasRef = useRef(null);
  const rosClientRef = useRef(null);
  const pi5WsRef = useRef(null);

  // Hardware telemetry is direct from Pi; both views navigate through Nav2.
  const [connectionMode, setConnectionMode] = useState('pi5');
  const [pi5Ip, setPi5Ip] = useState(PI5_IP);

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
  const speedEmaRef = useRef(0);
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
  const [robotPose, setRobotPose] = useState({
    x: 0.0,
    y: 0.0,
    yaw: 0.0,
    linearVelocity: 0.0,
    angularVelocity: 0.0,
  });

  // Tia quet LiDAR thoi gian thuc
  const [scanPoints, setScanPoints] = useState([]);
  const [showLaserScan, setShowLaserScan] = useState(true);
  const [showLaserRays, setShowLaserRays] = useState(false);
  const [showZones, setShowZones] = useState(true);
  const [showEndpoints, setShowEndpoints] = useState(true);

  // Diem dich den dang chon (Click-to-Navigate)
  const [selectedGoal, setSelectedGoal] = useState(null);
  const [navStatus, setNavStatus] = useState('Sẵn sàng');
  const [annotationError, setAnnotationError] = useState('');
  const [isNavigating, setIsNavigating] = useState(false);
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

  // Che do chon va sua Endpoint / Zone
  const [selectedEndpoint, setSelectedEndpoint] = useState(null);
  const [selectedZone, setSelectedZone] = useState(null);
  const [selectedZoneVertex, setSelectedZoneVertex] = useState(null);
  const [zoneEdgeHover, setZoneEdgeHover] = useState(null);
  const deleteZoneVertexRef = useRef(null);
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

  // Thanh icon ho tro bat/tat nhieu popup cung luc; popup bam sau nam tren cung.
  const [openSections, setOpenSections] = useState([]);
  const lastSectionRef = useRef(loadPanelState().section || 'telemetry');
  const closePopup = useCallback((section = null) => {
    setOpenSections((current) => (section ? current.filter((item) => item !== section) : []));
  }, []);
  const openPanelSection = (section) => {
    lastSectionRef.current = section;
    setOpenSections((current) => [...current.filter((item) => item !== section), section]);
  };
  const focusPopup = (section) => {
    setOpenSections((current) => (
      current[current.length - 1] === section
        ? current
        : [...current.filter((item) => item !== section), section]
    ));
  };
  const handlePanelRail = (key) => {
    setIsPickingRoute(false);
    if (key == null) {
      setOpenSections((current) => (current.length ? [] : [lastSectionRef.current]));
      return;
    }
    lastSectionRef.current = key;
    setOpenSections((current) => (
      current.includes(key) ? current.filter((item) => item !== key) : [...current, key]
    ));
  };
  useEffect(() => {
    const last = openSections[openSections.length - 1] || lastSectionRef.current;
    savePanelState({ open: openSections.length > 0, section: last });
  }, [openSections]);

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
    const next = (writes.pending.get(key) || Promise.resolve()).catch(() => {}).then(write);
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
  const [mapConfig, setMapConfig] = useState(DEFAULT_MAP_CONFIG);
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
  const activeRouteOnMap = activeRoute?.map_id === mapConfig.mapId ? activeRoute : null;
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
  }, [mapConfig.mapId]);
  const [loadedMapImage, setLoadedMapImage] = useState(null);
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
  const routeWorkflowRunning = routeBinding?.mapId === mapConfig.mapId
    && workflowIsRunning(currentWorkflows, routeBinding.workflowId);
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
    return makeMapSchematic(displayPixels, mapConfig, { filterNoise, smoothWalls });
  }, [showSchematic, displayPixels, mapConfig, filterNoise, smoothWalls]);
  const displayMapImage = useMemo(() => {
    if (showSchematic) return null;
    if (!displayPixels || showOriginalMap || (!filterNoise && !smoothWalls && !hideRasterUnknown)) return mapImage;
    return makeMapDisplayCanvas(displayPixels, mapConfig, { filterNoise, smoothWalls, hideUnknown: hideRasterUnknown });
  }, [showSchematic, displayPixels, showOriginalMap, mapImage, mapConfig, filterNoise, smoothWalls, hideRasterUnknown]);
  const navigationMapReady = isRosConnected && nav2Runtime.mode === 'NAVIGATION' && nav2Runtime.activeMap === mapConfig.mapId;
  const managerLoc = localizationFromManager(locManager.msg, locManager.at);
  const isLocalized = managerLoc.fresh ? managerLoc.localized : localizationReady;
  const speedStatus = speedZoneStatus(robotPose, zones, healthState);
  const dockEndpoint = endpoints.find((ep) => ep.id === 'dock' || ['CHARGER', 'dock'].includes(ep.type));

  // Danh sach map SLAM da luu (robot/maps/*.yaml) cho o chon map
  useEffect(() => {
    let isMounted = true;
    listMapLayouts()
      .then((layouts) => {
        if (!isMounted) return;
        setMapLayouts(layouts);
        const storedId = localStorage.getItem(SELECTED_MAP_STORAGE_KEY);
        const selected = layouts.find((m) => m.map_id === storedId)
          || layouts.find((m) => isDefaultPhysicalMap(m.map_id))
          || layouts[0];
        if (selected) setMapConfig(layoutToMapConfig(selected));
      })
      .catch((err) => console.warn('[AdminPhysicalMapTab] Failed to list map layouts:', err));
    return () => {
      isMounted = false;
    };
  }, []);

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

  const handleSelectMap = (mapId) => {
    followRunningMapOnOpen.current = false;
    if (mapId === mapConfig.mapId) return;
    if (
      (hasUnsavedEndpoints || hasUnsavedMapZones || routeDraft) &&
      !window.confirm('Điểm mốc / vùng của map hiện tại chưa lưu. Vẫn chuyển map và bỏ thay đổi?')
    ) {
      return;
    }
    const layout = mapLayouts.find((m) => m.map_id === mapId);
    if (!layout) return;
    handleStop();
    applyMapSelection(layoutToMapConfig(layout));
    setNavStatus(`Đã chuyển sang bản đồ "${layout.name}"`);
  };

  const mapDeleteBlockedReason = (mapId) => {
    if (isDefaultPhysicalMap(mapId)) return 'Bản đồ mặc định';
    if (nav2Runtime.activeMap === mapId && ['NAVIGATION', 'STARTING'].includes(nav2Runtime.mode)) {
      return 'Bản đồ đang sử dụng';
    }
    return '';
  };

  const handleDeleteMap = async ({ map_id: mapId, name }) => {
    if (deletingMapId || mapDeleteBlockedReason(mapId)) return;
    const viewingMap = mapId === mapConfig.mapId;
    const unsaved = viewingMap && (hasUnsavedEndpoints || hasUnsavedMapZones || routeDraft);
    const warning = unsaved ? '\n\nCác thay đổi chưa lưu trên bản đồ này sẽ bị bỏ.' : '';
    if (!window.confirm(`Xóa bản đồ "${name}" khỏi danh sách đã lưu?${warning}`)) return;

    setDeletingMapId(mapId);
    try {
      await deleteSavedMapFile(mapId);
      const remaining = mapLayouts.filter((layout) => layout.map_id !== mapId);
      setMapLayouts(remaining);
      if (viewingMap) {
        const fallback = remaining.find((layout) => layout.map_id === nav2Runtime.activeMap)
          || remaining.find((layout) => isDefaultPhysicalMap(layout.map_id))
          || remaining[0];
        applyMapSelection(fallback ? layoutToMapConfig(fallback) : DEFAULT_MAP_CONFIG);
      }
      setNavStatus(`Đã xóa bản đồ "${name}"`);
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
    setEndpoints([]);
    setZones([]);
    setAnnotationError('');

    fetchMapLayoutImage(mapId)
      .then((img) => {
        if (!controller.signal.aborted) setLoadedMapImage({ mapId, image: img });
      })
      .catch((err) => {
        console.warn(`[AdminPhysicalMapTab] Failed to load map image "${mapId}":`, err);
      });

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
    };
  }, [mapConfig.mapId]);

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
        const url = `ws://${pi5Ip}:8000/api/v1/map/ws`;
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
    let active = true;
    let mapToOdom = null;
    let odom = null;
    const client = new RosbridgeClient(ROSBRIDGE_DEFAULT_URL, {
      onOpen: () => {
        if (!active) return;
        setIsRosConnected(true);
        setNavStatus('Đã kết nối Nav2. Bật Navigation với map đã chọn và đặt vị trí ban đầu.');
      },
      onClose: () => {
        if (!active) return;
        mapToOdom = odom = null;
        setNavPath([]);
        setIsNavigating(false);
        setIsRosConnected(false);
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
    localizationRef.current = { mapId: null, requestedAt: 0, confirmed: false };
    setLocalizationReady(false);
    const stripSlash = (frame) => String(frame || '').replace(/^\//, '');
    const updateMapPose = () => {
      const now = Date.now();
      if (!mapToOdom || !odom || now - mapToOdom.receivedAt > 2000 || now - odom.receivedAt > 1000) return;
      const pose = composeMapPose(mapToOdom, odom);
      if (!pose) return;
      navigationRef.current.poseAt = now;
      setRobotPose(pose);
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
        const rawSpeed = msg?.twist?.twist?.linear?.x || 0;
        speedEmaRef.current = 0.7 * speedEmaRef.current + 0.3 * rawSpeed;
        odom = {
          x: pos.x, y: pos.y, yaw: quaternionToYaw(ori?.z ?? 0, ori?.w ?? 1),
          receivedAt: Date.now(),
          linearVelocity: speedEmaRef.current, angularVelocity: msg?.twist?.twist?.angular?.z || 0
        };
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
                ? 'AMCL có độ bất định thấp. Kiểm tra laser khớp tường trước khi chọn endpoint.'
                : 'AMCL chưa ổn định. Kiểm tra vị trí/hướng ban đầu và LiDAR khớp tường trước khi đi.');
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
          code: 'ENCODER_INVALID', message: `Encoder lỗi: ${sensorFault}. Không dùng dữ liệu này để tính vị trí.`,
          hint: 'Kiểm tra encoder và dây A/B, sau đó định vị lại trước khi chạy tới endpoint.',
        } : navigationRef.current.health.drive_block;
        const now = Date.now();
        setDriveBlock((prev) => {
          if (block) {
            if (!prev || prev.code !== block.code || prev.message !== block.message) {
              setNavStatus(`⛔ Xe kẹt: ${block.message} ${block.hint}`);
            }
            return { ...block, at: now };
          }
          return prev && now - prev.at > 15000 ? null : prev;
        });
        if (!navigationRef.current.health.pi_ws_connected || !navigationRef.current.health.lidar_live || navigationRef.current.health.encoder_valid === false) {
          localizationRef.current.confirmed = false;
          setLocalizationReady(false);
        }
      } catch { /* Wait for a valid health sample. */ }
    });

    // Gac cong dinh vi tren robot: UNLOCALIZED / LOCALIZING / LOCALIZED / LOCALIZATION_LOST + ly do.
    client.subscribe('/localization/state', ROS_MSG_TYPES.STRING, (msg) => {
      try {
        const data = JSON.parse(msg.data);
        const previous = locManagerRef.current.msg?.state;
        locManagerRef.current = { msg: data, at: Date.now() };
        setLocManager(locManagerRef.current);
        if (previous && previous !== data.state && data.reason) setNavStatus(data.reason);
      } catch { /* bo qua goi tin hong */ }
    });

    client.subscribe(
      ROS_TOPICS.SCAN,
      ROS_MSG_TYPES.LASER_SCAN,
      (msg) => {
        const pts = parseLaserScan(msg);
        setScanPoints(pts);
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
      if (result === 'SUCCEEDED') setNavStatus('Nav2: đã tới đích');
      else if (result === 'CANCELED') setNavStatus('Nav2: đã huỷ đường đi');
      else setNavStatus('Nav2: không tới được đích (ABORTED). Kiểm tra vị trí ban đầu, vùng cấm, hoặc log Nav2.');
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
      client.disconnect();
      setIsRosConnected(false);
      rosClientRef.current = null;
      costmapRef.current = null;
    };
  }, [connectionMode, mapConfig.mapId]);

  // Trang thai stack ROS 2 tren laptop (OFFLINE / MAPPING / EXPLORING / NAVIGATION + map dang nap)
  useEffect(() => {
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
  }, []);

  // Bat map_server + AMCL + Nav2 voi map dang chon (backend sinh lai mask vung cam truoc).
  const handleStartNav2 = async () => {
    if (isStartingNav2) return;
    if (
      ['MAPPING', 'EXPLORING'].includes(nav2Runtime.mode) &&
      !window.confirm('Đang quét map. Bật Navigation sẽ dừng phiên quét (map chưa lưu sẽ mất). Tiếp tục?')
    ) {
      return;
    }
    setIsStartingNav2(true);
    localizationRef.current = { mapId: null, requestedAt: 0, confirmed: false };
    setLocalizationReady(false);
    navigationRef.current.poseAt = 0;
    navigationRef.current.costmapAt = 0;
    setNavStatus(`Đang bật Nav2 với map "${mapConfig.mapId}" (map_server + AMCL + Nav2, ~20-30 giây)...`);
    try {
      await startRos2Navigation(mapConfig.mapId, connectionMode === 'pi5' ? pi5Ip : null);
      setNav2Runtime({ mode: 'STARTING', activeMap: mapConfig.mapId });
      setNavStatus(
        `Đang khởi động Nav2 cho "${mapConfig.mapId}". Khi báo NAVIGATION: đặt vị trí ban đầu (Chọn trên map), kiểm tra chấm LiDAR nằm đè lên tường, rồi bấm Tới.`
      );
    } catch (err) {
      setNavStatus(`Không bật được Nav2: ${err.message}`);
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

  // ==========================================
  // QUAN LY ENDPOINTS (WAYPOINTS)
  // ==========================================
  // Vi pham luat vung cam dung/cam vao <-> endpoint: hop thoai (de admin khong bo lo) + dong trang thai
  const rejectZoneRule = (message) => {
    setNavStatus(`⛔ ${message}`);
    window.alert(message);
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
    setEndpoints(nextList);
    setSelectedEndpoint(newEp);
    setSelectedZone(null);
    markEndpointDirty(newEp.id); // luu tu dong, xem effect ben duoi
    openPanelSection('WAYPOINTS');
    setNavStatus(`Đã tạo ${newEp.name} tại (${newEp.x}m, ${newEp.y}m)`);

    if (rosClientRef.current?.isConnected) {
      rosClientRef.current.publish('/hotel_waypoints', 'std_msgs/String', createWaypointSyncMsg(nextList));
    }
    return newEp;
  };

  const handleNavigateToEndpoint = (ep) => {
    if (!ep) return;
    setSelectedEndpoint(ep);
    setSelectedZone(null);
    setNavigatingEndpointId(ep.id);
    // Bi tu choi (vung cam, chua dinh vi...) thi giu nguyen thong bao loi cua handleSendGoal.
    if (!handleSendGoal(Number(ep.x) || 0.0, Number(ep.y) || 0.0, Number(ep.yaw) || 0.0)) return;
    setNavStatus(`Bấm chọn '${ep.name}' → Đang điều hướng robot tới (${Number(ep.x).toFixed(2)}, ${Number(ep.y).toFixed(2)})...`);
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

  const handleDeleteEndpoint = (id) => {
    const target = endpoints.find((ep) => ep.id === id);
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
    setZones(nextList);
    setSelectedZone(newZone);
    setSelectedEndpoint(null);
    openPanelSection('ZONES');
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
          `${prefix} • Nav2: ${res?.keepout_zones ?? 0} vùng cấm, ${res?.speed_zones ?? 0} vùng giới hạn tốc độ ${res?.reloaded ? 'đã nạp lại ngay' : 'sẽ áp dụng khi bật Navigation'
          }`
        )
      )
      .catch((err) => {
        console.warn('[AdminPhysicalMapTab] Cập nhật mask vùng lỗi:', err.message);
        setNavStatus(`${prefix} • Chưa cập nhật được vùng cho Nav2: ${err.message}`);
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

  const handleDeleteZone = (id) => {
    const target = zones.find((z) => z.id === id);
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

    // 1. Xoa canvas voi mau nen kem (#F2EFE9) khi o che do So do, Slate toi khi o che do quet tho
    ctx.fillStyle = mapSchematic ? '#F2EFE9' : '#0F172A';
    ctx.fillRect(0, 0, width, height);

    const frame = mapFrame(width, height, viewConfig);
    const { scale, offsetX, offsetY, roomW, roomH, displayBounds } = frame;

    if (scannedBounds && !hideUnknown) {
      // Paint the backing in screen coordinates so it stays upright when the layers rotate.
      const padding = 8;
      ctx.fillStyle = mapSchematic ? '#D6E0E9' : '#C9CDD4';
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
      drawMapSchematic(ctx, mapSchematic, frame, { hideUnknown: hideRasterUnknown, showGrid, rotation: rotationRadians });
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

    // 3b. Lop costmap Nav2 (che do ROS 2): do = vat can/vung cam, cam = vung noi an toan
    const costmap = costmapRef.current;
    if (showCostmap && costmap) {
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
            active: zone.type === 'SPEED_ZONE' && isPointInZone(robotPose.x, robotPose.y, zone),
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
        const robotInsideSpeedZone = isSpeed && isPointInZone(robotPose.x, robotPose.y, zone);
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
    const { x: rpx, y: rpy } = worldToCanvas(robotPose.x, robotPose.y, width, height);
    const effectiveYaw = robotPose.yaw + (invertHeading ? Math.PI : 0);

    if (showLaserScan && navigationRef.current.poseAt && scanPoints.length > 0) {
      const rayStroke = 'rgba(34, 211, 238, 0.12)';
      const dotFill = 'rgba(34, 211, 238, 0.72)';
      const dotRadius = mapSchematic ? 1.4 : 1.6;
      ctx.save();
      ctx.lineWidth = 1;
      for (const pt of scanPoints) {
        const hit = laserPointToMap(pt, { ...robotPose, yaw: effectiveYaw });
        if (!hit) continue;
        const { x: lpx, y: lpy } = worldToCanvas(hit.x, hit.y, width, height);

        if (showLaserRays) {
          ctx.beginPath();
          ctx.moveTo(rpx, rpy);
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
        const isNavTarget =
          isNavigating &&
          (navigatingEndpointId === ep.id ||
            (selectedGoal && Math.hypot(ep.x - selectedGoal.x, ep.y - selectedGoal.y) < 0.15));
        const tmpl = getEndpointTemplateInfo(ep.type);
        const epColor = (mapSchematic && SCHEMATIC_ANNOTATIONS[tmpl.type]?.color) || tmpl.color || ep.color || '#3B82F6';

        // Endpoint sat vat can (< 25 cm): ve vong quay dau mau vang => xe toi do khong xoay duoc
        const epClearance = obstacleClearanceAt(navigationRef.current.costmap, ep.x, ep.y, TURN_CLEARANCE_M);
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
          ctx.fillText(`⚠ sát vật ${Math.round(epClearance * 100)}cm`, wpx, wpy + 26);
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
        const nameText = isNavTarget ? `🎯 ${ep.name}` : ep.name || 'Điểm mốc';
        const badgeW = Math.max(22, nameText.length * 5.2 + 12);
        const badgeH = 14;
        const bx = wpx - badgeW / 2;
        const by = wpy - 20;

        ctx.fillStyle = isNavTarget ? '#083344' : isSelected ? '#18181B' : isHovered ? '#1E293B' : '#0F172A';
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

    if (isNavigating && navPath.length > 0) {
      const startPt = worldToCanvas(robotPose.x, robotPose.y, width, height);
      ctx.save();
      ctx.setLineDash([7, 5]);
      ctx.strokeStyle = '#22D3EE';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.moveTo(startPt.x, startPt.y);
      for (const [px, py] of navPath) {
        const p = worldToCanvas(px, py, width, height);
        ctx.lineTo(p.x, p.y);
      }
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = '#22D3EE';
      for (const [px, py] of navPath.slice(0, -1)) {
        const p = worldToCanvas(px, py, width, height);
        ctx.beginPath();
        ctx.arc(p.x, p.y, 3.5, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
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
      if (target) {
        ctx.beginPath();
        ctx.arc(target.x, target.y, 7, 0, Math.PI * 2);
        ctx.fillStyle = mapSchematic ? SCHEMATIC_ANNOTATIONS.ROUTE.color : '#16A34A';
        ctx.fill();
        ctx.strokeStyle = '#FFFFFF';
        ctx.lineWidth = 2;
        ctx.stroke();
      }
      ctx.restore();
    }

    const route = routeDraft?.execution_config?.route;
    const routeOnMap = route?.map_id === mapConfig.mapId ? route : null;
    const routePreview = isPickingRoute && dragState?.type === 'ROUTE_POINT' ? dragState.preview : null;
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
    if (!routePreview && invalidRouteLegs.length) {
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
    if (selectedGoal) {
      const { x: gpx, y: gpy } = worldToCanvas(selectedGoal.x, selectedGoal.y, width, height);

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
      ctx.fillText(`Mục tiêu (${selectedGoal.x.toFixed(2)}, ${selectedGoal.y.toFixed(2)})`, gpx, gpy - 16);
    }

    // 9. Ve Robot HC-Robot
    ctx.save();
    ctx.translate(rpx, rpy);
    ctx.rotate(-effectiveYaw);

    // Dung kich thuoc vat ly that (0.33m x 0.17m ke ca banh) theo scale cua ban do.
    const robW = Math.max(8, 0.33 * scale);
    const robH = Math.max(4, 0.17 * scale);
    const wheelH = Math.max(1.5, robH * 0.14);
    const bodyH = Math.max(2, robH - wheelH * 2);
    const wheelW = robW * 0.62;
    ctx.fillStyle = '#18181b';
    ctx.beginPath();
    ctx.roundRect(-wheelW / 2, -robH / 2, wheelW, wheelH, 1);
    ctx.roundRect(-wheelW / 2, robH / 2 - wheelH, wheelW, wheelH, 1);
    ctx.fill();

    ctx.fillStyle = navigationRef.current.poseAt ? '#64748b' : '#94a3b8';
    ctx.strokeStyle = '#334155';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.roundRect(-robW / 2, -bodyH / 2, robW, bodyH, Math.min(3, bodyH * 0.25));
    ctx.fill();
    ctx.stroke();

    // Tam RPLiDAR
    const lidarR = Math.max(2, Math.min(4, bodyH * 0.24));
    ctx.beginPath();
    ctx.arc(0, 0, lidarR, 0, Math.PI * 2);
    ctx.fillStyle = '#334155';
    ctx.fill();
    ctx.strokeStyle = '#94a3b8';
    ctx.lineWidth = 0.8;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(0, 0, Math.max(1.2, lidarR * 0.36), 0, Math.PI * 2);
    ctx.fillStyle = '#cbd5e1';
    ctx.fill();

    // Mui xe phia truoc (+X) mau trang dong bo Simulation
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.moveTo(robW / 2 - 2, 0);
    ctx.lineTo(robW / 2 - Math.min(8, robW * 0.24), -Math.min(4, robH * 0.25));
    ctx.lineTo(robW / 2 - Math.min(8, robW * 0.24), Math.min(4, robH * 0.25));
    ctx.closePath();
    ctx.fill();

    ctx.restore();
    if (mapSchematic && navigationRef.current.poseAt) {
      drawSchematicLabel(ctx, { x: rpx, y: rpy }, 'Robot', 'ROBOT', rotationRadians, schematicLabels, 26);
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
          const label = routePointRole(routePoints, index);
          ctx.font = 'bold 12px sans-serif';
          const labelWidth = ctx.measureText(label).width + 12;
          ctx.fillStyle = color;
          ctx.fillRect(point.x - labelWidth / 2, point.y - 35, labelWidth, 18);
          ctx.fillStyle = '#FFFFFF'; ctx.fillText(label, point.x, point.y - 26);
        }
      });
      ctx.restore();
    }
    ctx.restore();
  }, [
    displayMapImage,
    mapSchematic,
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
    scanPoints,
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
    if (routeWorkflowRunning || route?.points !== previousPoints) return previous;
    return { ...previous, execution_config: { ...previous.execution_config, route: { ...route, points } } };
  });

  const handleDeleteRoutePoint = (pointId) => {
    if (routeWorkflowRunning || draftRoute?.map_id !== mapConfig.mapId || dragState?.type === 'ROUTE_POINT') return;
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
      if (routeWorkflowRunning) {
        setNavStatus('Dừng workflow trước khi chỉnh tuyến.');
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
          setSelectedEndpoint(ep);
          setSelectedZone(null);
          openPanelSection('WAYPOINTS');
          clickStartRef.current = {
            type: 'ENDPOINT',
            ep,
            startX: canvasX,
            startY: canvasY,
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
          openPanelSection('ZONES');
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

    if (clickStartRef.current) {
      const moved = Math.hypot(canvasX - clickStartRef.current.startX, canvasY - clickStartRef.current.startY);
      if (moved > 6) {
        clickStartRef.current.hasMoved = true;
      }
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

    if (clickStartRef.current) {
      const moved = Math.hypot(canvasX - clickStartRef.current.startX, canvasY - clickStartRef.current.startY);
      if (moved > 6) {
        clickStartRef.current.hasMoved = true;
      }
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
        const nextList = zones.map((z) => z.id === zone.id ? zone : z);
        setZones(nextList);
        persistZone(zone, finishedDrag.inserted
          ? `Đã thêm đỉnh ${finishedDrag.vertex + 1} vào vùng "${zone.name}" • ${zone.vertices.length} đỉnh`
          : `Đã cập nhật vùng "${zone.name}" (${Number(zone.width).toFixed(2)} × ${Number(zone.height).toFixed(2)} m • ${normalizeZoneYaw(zone.yaw)}°)`, { ...zone, ...finishedDrag.orig });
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
    }

    if (wasPoseDrag && poseDraft) {
      handleApplyInitialPose(poseDraft.x, poseDraft.y, poseDraft.yaw);
      return;
    }

    // Neu nguoi dung click vao Endpoint (khong phai keo di xa > 6px) -> Robot di chuyen toi endpoint do!
    if (clickCandidate?.type === 'ENDPOINT' && !clickCandidate.hasMoved) {
      handleNavigateToEndpoint(clickCandidate.ep);
    }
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
  const handleApplyInitialPose = async (px, py, pyawRad) => {
    setIsSettingPose(true);
    setPoseDraft({ x: px, y: py, yaw: pyawRad });
    setNavStatus(`Đang đặt vị trí ban đầu (${px.toFixed(2)}, ${py.toFixed(2)})...`);

    try {
      if (!rosClientRef.current?.isConnected) throw new Error('Chưa kết nối Nav2. Bật Nav2 với map này trước.');
      if (nav2Runtime.mode !== 'NAVIGATION' || nav2Runtime.activeMap !== mapConfig.mapId) {
        throw new Error('Bật Navigation với đúng map đang chọn trước khi đặt vị trí.');
      }
      rosClientRef.current.publish('/robot/nav_cancel', 'std_msgs/Empty', {});
      localizationRef.current = { mapId: mapConfig.mapId, requestedAt: Date.now(), confirmed: false };
      setLocalizationReady(false);
      const sent = rosClientRef.current.publish(
        ROS_TOPICS.INITIAL_POSE,
        ROS_MSG_TYPES.POSE_WITH_COVARIANCE,
        createInitialPoseMsg(px, py, pyawRad)
      );
      if (!sent) throw new Error('Không gửi được vị trí tới AMCL.');
      setNavStatus(`Đã gửi vị trí (${px.toFixed(2)}, ${py.toFixed(2)}); chờ AMCL khớp LiDAR với map.`);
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
    if (!navigationRef.current.poseAt) {
      setNavStatus('Chưa có vị trí trên map. Dùng “Chọn trên map” để đặt vị trí trước.');
      return;
    }
    await handleApplyInitialPose(robotPose.x, robotPose.y, robotPose.yaw);
  };

  // Every endpoint uses map-frame localization and Nav2's live obstacle costmap.
  // Tra ve true neu da gui goal toi Nav2.
  const handleSendGoal = (gx, gy, gyaw = 0.0) => {
    try {
      // KEEP_OUT: Nav2 da coi la vat can (mask), nhung bao ro ten vung. NO_STOP: chi duoc di
      // ngang qua => khong nhan dich ben trong (Nav2 khong co khai niem "cam dung").
      const zoneReason = endpointZoneViolation({ x: gx, y: gy }, zones);
      if (zoneReason) throw new Error(zoneReason);
      const loc = localizationFromManager(locManagerRef.current.msg, locManagerRef.current.at);
      const navState = {
        runtime: nav2Runtime, mapId: mapConfig.mapId, physical: connectionMode === 'pi5',
        localized: loc.fresh
          ? loc.localized
          : localizationRef.current.confirmed && localizationRef.current.mapId === mapConfig.mapId,
        localizationReason: loc.fresh ? loc.reason : undefined,
        ...navigationRef.current,
      };
      // Bao loi Nav2/dinh vi truoc, roi moi hoi ve cho quay dau (khong hoi xong lai bao loi khac).
      const blocking = navigationBlockingReason({ ...navState, connected: !!rosClientRef.current?.isConnected });
      if (blocking) throw new Error(blocking);
      // Endpoint sat tuong: toi noi xe khong quay dau duoc (Pi chan xoay khi hong < 13 cm) => ket
      // khi di endpoint tiep theo (log 08/11). Hoi truoc; endpoint Dock/tram sac sat tuong van di duoc.
      const clearance = obstacleClearanceAt(navigationRef.current.costmap, gx, gy, TURN_CLEARANCE_M);
      if (clearance < TURN_CLEARANCE_M) {
        const cm = Math.round(clearance * 100);
        const go = window.confirm(
          `Endpoint chỉ cách tường/vật cản khoảng ${cm} cm (cần ≥ ${Math.round(TURN_CLEARANCE_M * 100)} cm để quay đầu).\n\n`
          + 'Xe vẫn tới được, nhưng tới nơi có thể KHÔNG quay đầu được vì Pi chặn xoay khi hông sát vật '
          + '=> dễ kẹt khi đi endpoint tiếp theo.\n\nVẫn đi tới endpoint này?'
        );
        if (!go) {
          throw new Error(`Đã huỷ: endpoint quá sát vật cản (${cm} cm). Dời endpoint ra cách tường ≥ 25 cm (vòng tròn vàng trên map).`);
        }
      }
      sendNav2Endpoint(rosClientRef.current, navState, { x: gx, y: gy, yaw: gyaw }, mapConfig,
        navigationRef.current.costmap);
      lastGoalSentAtRef.current = Date.now();
      setSelectedGoal({ x: gx, y: gy });
      setIsNavigating(true);
      setNavPath([]);
      setNavStatus(`Nav2 đang lập đường tránh vật cản tới (${gx.toFixed(2)}, ${gy.toFixed(2)})...`);
      return true;
    } catch (err) {
      setNavStatus(err.message);
      setIsNavigating(false);
      setSelectedGoal(null);
      setNavigatingEndpointId(null);
      return false;
    }
  };

  // Dieu khien Teleop thu cong
  const physicalTeleopRef = useRef({ timer: null, command: null, deliver: null });
  const deliverTeleopCommand = (commandDirection, linearVel, angularVel) => {
    if (rosClientRef.current?.isConnected) {
      rosClientRef.current.publishManualCmdVel(linearVel, angularVel);
      return;
    }
    if (nav2Runtime.mode === 'EXPLORING') {
      setNavStatus('Mất kết nối ROS: chưa thể nhường quyền lái tay. Kết nối lại hoặc dừng tự quét.');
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

  // Keyboard controls WASD
  useEffect(() => {
    const handleKeyDown = (e) => {
      if (e.defaultPrevented) return;
      const key = e.key.toLowerCase();
      if (key === 'escape') {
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
      if (e.target.closest?.('[role="dialog"]') && [' ', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright'].includes(key)) return;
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
  }, [maxLinearSpeed]);

  const mapActions = [
    { key: 'laser', Icon: Zap, title: 'Laser LiDAR', label: `Laser: ${showLaserScan ? 'BẬT' : 'TẮT'} (${scanPoints.length} điểm)`, description: `${scanPoints.length} điểm quét đang được nhận. Bật để hiển thị các điểm LiDAR trên bản đồ.`, active: showLaserScan, onClick: () => setShowLaserScan((value) => !value) },
    { key: 'rays', Icon: showLaserRays ? Eye : EyeOff, title: 'Tia quét LiDAR', label: `Tia quét: ${showLaserRays ? 'BẬT' : 'TẮT'}`, description: 'Hiển thị đường tia từ robot đến các điểm quét LiDAR.', active: showLaserRays, onClick: () => setShowLaserRays((value) => !value) },
    { key: 'zones', Icon: ShieldCheck, title: 'Hiển thị vùng', label: `Hiển thị vùng (${zones.length})`, description: `${zones.length} vùng trên bản đồ. Thay đổi hiển thị không tắt các quy tắc của vùng.`, active: showZones, onClick: () => setShowZones((value) => !value) },
    { key: 'endpoints', Icon: MapPin, title: 'Hiển thị điểm mốc', label: `Hiển thị điểm mốc (${endpoints.length})`, description: `${endpoints.length} điểm mốc, trạm sạc và điểm đỗ trên bản đồ.`, active: showEndpoints, onClick: () => setShowEndpoints((value) => !value) },
    { key: 'costmap', Icon: Layers, title: 'Costmap Nav2', label: `Costmap Nav2${costmapVersion === 0 ? ' (chưa có dữ liệu)' : ''}: ${showCostmap ? 'BẬT' : 'TẮT'}`, description: costmapVersion === 0 ? 'Chưa nhận được costmap từ Nav2. Khi có dữ liệu, đỏ là vật cản hoặc vùng cấm; cam là khoảng nới an toàn.' : 'Đỏ là vật cản hoặc vùng cấm; cam là khoảng nới an toàn quanh vật cản.', active: showCostmap, onClick: () => setShowCostmap((value) => !value) },
    { key: 'heading', Icon: Compass, title: 'Hướng hiển thị robot', label: invertHeading ? 'Đảo đầu: 180°' : 'Đầu chuẩn: 0°', description: 'Đảo hướng hiển thị đầu xe và góc quét LiDAR 180° khi bị ngược với thực tế.', active: invertHeading, onClick: () => setInvertHeading((value) => !value) },
  ];
  // Shared by the Zones panel, the "Thêm vào bản đồ" menu and the drawing hint. In the
  // hint (zone type already chosen) switching shape keeps the type and only drops the draft.
  const renderZoneShapePicker = ({ keepDrawing = false } = {}) => (
    <div className="flex items-center gap-2 text-[11px] text-slate-300">
      <span>Hình vẽ:</span>
      {[['polygon', 'Đa giác (Polygon)'], ['rectangle', 'Chữ nhật']].map(([shape, label]) => (
        <button key={shape} type="button" aria-pressed={zoneDrawShape === shape}
          onClick={() => {
            setZoneDrawShape(shape);
            setZoneDraft(null);
            if (!keepDrawing) setZoneDrawType(null);
          }}
          className={`rounded border px-2 py-1 cursor-pointer font-medium transition-colors ${zoneDrawShape === shape ? 'border-[#262626] bg-[#262626] text-[#F2EFE9]' : 'border-[#BFBFBD] bg-white text-[#262626] hover:bg-[#F2EFE9]'}`}>
          {label}
        </button>
      ))}
    </div>
  );
  const zoneShapePicker = renderZoneShapePicker();
  const selectedRoom = selectedZone?.type === ROOM_ZONE.type;
  const drawingZoneLabel = zoneDrawType === ROOM_ZONE.type ? 'phòng' : zoneTemplate(zoneDrawType).badge;
  const getPopupTitle = (sectionKey) => (
    PANEL_SECTIONS.find((section) => section.key === sectionKey)?.label
    || mapActions.find((action) => action.key === sectionKey)?.title
    || 'Thêm vào bản đồ'
  );

  return (
    <div className="flex flex-col h-full bg-slate-900 text-slate-100 overflow-hidden font-sans">
      {/* Main Workspace: Canvas Map Area + Right Control Panel */}
      <div className="relative flex-1 min-h-0 flex overflow-hidden">
        {/* Map canvas */}
        <div className={`flex-1 min-w-0 relative flex flex-col items-center justify-center p-3 overflow-hidden select-none ${mapSchematic ? 'bg-[#F2EFE9]' : 'bg-slate-950'}`}>
          {/* Canvas Render Element */}
          {/* Khung chua canvas: kich thuoc do bang ResizeObserver -> canvas dung bang khung (map to ra
              khi thu gon panel ben phai). Canvas absolute de kich thuoc canvas khong day khung ra. */}
          <div ref={canvasHostRef} className="relative w-full flex-1 min-h-0">
            <div className="absolute top-3 left-3 z-30 flex max-w-[calc(100%_-_1.5rem)] flex-wrap items-center gap-2 rounded-lg border border-[#BFBFBD] bg-[#F2EFE9]/95 p-2 text-[#262626] shadow-lg backdrop-blur-md text-xs">
              <button type="button" onClick={() => { setIsPickingRoute(false); openPanelSection('ROUTES'); }} className="flex items-center gap-2 font-bold text-[#262626] hover:text-black cursor-pointer"><Navigation className="w-4 h-4 text-[#262626]" />Thư viện tuyến</button>
              {isPickingRoute && <>
                <span className="text-[#6B6862]">{draftRoute ? draftRoute.points.length - Number(routeIsClosed(draftRoute.points)) : 0} điểm</span>
                {selectedRoutePointIndex >= 0 && <button type="button" onClick={() => handleDeleteRoutePoint(selectedRoutePointId)}
                  className="flex items-center gap-1 rounded border border-rose-300 bg-rose-50 px-2 py-1 font-semibold text-rose-700 hover:bg-rose-100" title="Delete">
                  <Trash2 className="h-3.5 w-3.5" /> Xóa điểm {selectedRoutePointIndex + 1}
                </button>}
                <button type="button" onClick={() => { setIsPickingRoute(false); setRouteInsertBefore(null); openPanelSection('ROUTES'); }} className="px-3 py-1 rounded bg-[#262626] text-[#F2EFE9] font-bold hover:bg-[#333333]">Xong</button>
              </>}
            </div>
            <canvas
              tabIndex={0}
              aria-label={isPickingRoute
                ? 'Bản đồ tuyến: bấm cạnh để chèn, kéo điểm để dời, nhấn Delete để xóa điểm đã chọn'
                : 'Bản đồ: bấm cạnh đa giác để thêm đỉnh, kéo đỉnh để sửa, nhấn Delete để xóa đỉnh đã chọn'}
              ref={canvasRef}
              width={canvasSize.width}
              height={canvasSize.height}
              onPointerDown={handleCanvasMouseDown}
              onKeyDown={isPickingRoute ? handleRoutePointKeyDown : undefined}
              onPointerMove={handleCanvasMouseMove}
              onPointerUp={handleCanvasMouseUp}
              onPointerCancel={handleCanvasPointerCancel}
              onPointerLeave={() => {
                setHoveredEndpointId(null);
                setZoneEdgeHover(null);
                setZoneCursor(null);
                if (dragState?.type === 'PAN') handleCanvasMouseUp();
              }}
              style={{ touchAction: 'none', cursor: !zoneDrawType && !isPoseSetMode && !isAddEndpointMode ? (dragState ? 'grabbing' : zoneCursor || undefined) : undefined }}
              onContextMenu={(e) => e.preventDefault()}
              className={`absolute inset-0 w-full h-full rounded-xl border shadow-2xl ${mapSchematic ? 'border-[#BFBFBD] bg-[#F2EFE9]' : 'border-slate-800 bg-slate-900'} ${dragState?.type === 'PAN'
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
            {mapSchematic && (
              <details className="absolute left-3 top-14 z-10 max-w-[calc(100%_-_1.5rem)] rounded-xl border border-[#BFBFBD] bg-[#F2EFE9]/95 text-xs text-[#262626] shadow-md backdrop-blur-sm">
                <summary className="flex w-fit cursor-pointer list-none items-center gap-2 rounded-xl px-3 py-2 font-semibold text-[#262626] [&::-webkit-details-marker]:hidden">
                  <Layers aria-hidden="true" className="h-4 w-4 text-[#262626]" />
                  Chú thích bản đồ
                </summary>
                <ul className="grid grid-cols-2 gap-1.5 border-t border-[#BFBFBD]/80 p-2 min-[520px]:grid-cols-3">
                  {Object.values(SCHEMATIC_ANNOTATIONS).map(({ label, color, tint }) => (
                    <li key={label} className="flex items-center gap-1.5 rounded-md px-2 py-1 font-medium" style={{ color, backgroundColor: tint }}>
                      <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-sm" style={{ backgroundColor: color }} />
                      {label}
                    </li>
                  ))}
                </ul>
              </details>
            )}
            {/* Zoom map: lan chuot = zoom quanh con tro; keo vung trong / chuot phai = di chuyen map */}
            <div
              role="group"
              aria-label="Thu phóng bản đồ"
              className="absolute bottom-3 right-3 z-20 flex flex-col items-stretch gap-1 p-1 rounded-lg bg-[#F2EFE9]/95 border border-[#BFBFBD] shadow-lg text-[#262626] backdrop-blur-md"
            >
              <button
                type="button"
                onClick={() => zoomMapBy(1.25)}
                disabled={mapView.zoom >= MAX_ZOOM - 1e-6}
                className="w-8 h-8 rounded-md flex items-center justify-center hover:bg-[#E9E5DC] disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                title="Phóng to (hoặc lăn chuột lên trên map)"
                aria-label="Phóng to"
              >
                <ZoomIn className="w-4 h-4" />
              </button>
              <div className="text-center text-[10px] font-mono text-[#6B6862] select-none" aria-live="polite">
                {Math.round(mapView.zoom * 100)}%
              </div>
              <button
                type="button"
                onClick={() => zoomMapBy(0.8)}
                disabled={mapView.zoom <= 1 + 1e-6}
                className="w-8 h-8 rounded-md flex items-center justify-center hover:bg-[#E9E5DC] disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                title="Thu nhỏ (hoặc lăn chuột xuống)"
                aria-label="Thu nhỏ"
              >
                <ZoomOut className="w-4 h-4" />
              </button>
              <div className="h-px bg-[#BFBFBD] my-0.5" />
              <button
                type="button"
                onClick={() => setMapView(fitWidthView(canvasSize.width, canvasSize.height, viewGeometry))}
                className="w-8 h-8 rounded-md flex items-center justify-center hover:bg-[#E9E5DC] cursor-pointer"
                title="Vừa chiều ngang: map dọc phủ kín bề ngang, kéo lên/xuống để xem phần còn lại"
                aria-label="Vừa chiều ngang"
              >
                <MoveHorizontal className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => setMapView(DEFAULT_VIEW)}
                disabled={isDefaultView(mapView)}
                className="w-8 h-8 rounded-md flex items-center justify-center hover:bg-[#E9E5DC] disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                title="Xem toàn bộ map (vừa khung)"
                aria-label="Xem toàn bộ map"
              >
                <Maximize2 className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* Dong ho toc do (encoder) + huy hieu vung giam toc - de demo thay xe cham lai */}
          {isRosConnected && (
            <div
              className={`absolute top-3 right-3 z-20 px-3 py-2 rounded-xl border shadow-lg text-right backdrop-blur-md transition-colors duration-300 ${speedStatus.active
                ? 'bg-amber-50/95 border-amber-400 text-amber-950'
                : 'bg-[#F2EFE9]/95 border-[#BFBFBD] text-[#262626]'
                }`}
              style={{ minWidth: 150 }}
            >
              <div className="text-[10px] uppercase tracking-wide text-[#6B6862]">Tốc độ xe</div>
              <div className="font-mono font-bold text-2xl leading-tight">
                {Math.abs(robotPose.linearVelocity || 0).toFixed(2)}
                <span className="text-xs font-semibold ml-1 text-[#6B6862]">m/s</span>
              </div>
              {speedStatus.active ? (
                <div className="mt-1 text-[11px] font-bold text-amber-700 animate-pulse">{speedStatus.label}</div>
              ) : (
                <div className="mt-1 text-[10px] text-[#6B6862]">{speedStatus.zone ? 'Xe chưa nhận mức giới hạn' : 'Ngoài vùng giảm tốc'}</div>
              )}
              {speedStatus.warning && (
                <div className="mt-1 max-w-[260px] text-[10px] leading-snug text-left text-rose-700">{speedStatus.warning}</div>
              )}
            </div>
          )}

          {driveBlock && (
            <div
              role="alert"
              className="absolute bottom-4 left-1/2 -translate-x-1/2 z-20 w-[92%] max-w-2xl px-3 py-2 rounded-lg bg-red-950/95 border border-red-700 text-[11px] text-red-100 shadow-xl flex items-start gap-2"
            >
              <AlertTriangle className="w-4 h-4 shrink-0 text-red-400 mt-0.5" />
              <div className="flex-1 leading-relaxed">
                <div className="font-bold text-red-200">
                  Xe kẹt {driveBlock.stuck_sec}s: {driveBlock.message}
                </div>
                <div className="text-red-100/90">{driveBlock.hint}</div>
                {driveBlock.detail && (
                  <div className="text-[10px] text-red-300/70 font-mono mt-0.5">Pi: {driveBlock.detail}</div>
                )}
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

          {zoneDrawType && (
            <div className="absolute top-16 left-1/2 -translate-x-1/2 z-10 px-3 py-2 rounded-lg bg-amber-950/95 border border-amber-700 text-[11px] font-semibold text-amber-200 shadow-xl max-w-[90%]">
              {zoneDrawType === ROOM_ZONE.type && <p className="mb-2 truncate text-indigo-200">{newRoomName.trim()}</p>}
              <div className="mb-2">{renderZoneShapePicker({ keepDrawing: true })}</div>
              {zoneDrawShape === 'polygon' ? (
                <>
                  <p>Vẽ {drawingZoneLabel} bằng cách chấm từng đỉnh quanh vùng. Bấm đỉnh đầu hoặc Hoàn tất để đóng hình.</p>
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <span>{zoneDraft?.vertices?.length || 0}/64 đỉnh</span>
                    <button type="button" disabled={(zoneDraft?.vertices?.length || 0) < 3} onClick={finishPolygon} className="rounded bg-emerald-700 px-2 py-1 text-white disabled:opacity-40 cursor-pointer">Hoàn tất</button>
                    <button type="button" disabled={!zoneDraft?.vertices?.length} onClick={() => setZoneDraft((draft) => draft && { ...draft, vertices: draft.vertices.slice(0, -1) })} className="rounded bg-slate-700 px-2 py-1 text-white disabled:opacity-40 cursor-pointer">Bỏ đỉnh cuối</button>
                    <button type="button" onClick={() => { setZoneDraft(null); setZoneDrawType(null); }} className="rounded border border-amber-700 px-2 py-1 cursor-pointer">Hủy (Esc)</button>
                  </div>
                </>
              ) : <p>Vẽ {drawingZoneLabel} bằng cách kéo từ một góc đến góc đối diện. Nhấn Esc để hủy.</p>}
            </div>
          )}

          {isPoseSetMode && (
            <div className="absolute top-16 left-1/2 -translate-x-1/2 z-10 px-3 py-1.5 rounded-lg bg-emerald-950/90 border border-emerald-700 text-[11px] font-semibold text-emerald-300 shadow-xl">
              Đặt vị trí ban đầu: click chỗ robot đứng → kéo theo hướng mũi xe → thả chuột
            </div>
          )}

          {isAddEndpointMode && (
            <div className="absolute top-16 left-1/2 -translate-x-1/2 z-10 px-3.5 py-1.5 rounded-lg bg-blue-950/95 border border-blue-500 text-xs font-semibold text-blue-200 shadow-2xl flex items-center gap-2">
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

          {/* FLOATING ACTION BAR O DAY CANAS: CHINH SUA ZONE HOAC ENDPOINT Y CHANG GIA LAP */}
          {selectedZone && (
            <div className="absolute bottom-5 left-1/2 -translate-x-1/2 z-20 flex items-center flex-nowrap whitespace-nowrap gap-2 px-3.5 py-2 rounded-xl border shadow-2xl backdrop-blur-md bg-slate-900/95 border-slate-700 text-xs text-slate-100 max-w-[95%] overflow-x-auto">
              {/* Loai Vung Dropdown */}
              <div className="flex items-center gap-1.5 shrink-0">
                {selectedRoom ? <span className="flex items-center gap-1 text-indigo-200"><DoorClosed className="h-4 w-4" />Phòng</span> : <>
                  <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: zoneTemplate(selectedZone.type).color }} />
                  <select
                    value={selectedZone.type || 'KEEP_OUT'}
                    onChange={(e) => handleUpdateSelectedZone('type', e.target.value)}
                    className="px-2 py-1 rounded bg-slate-800 border border-slate-700 font-bold text-[11px] text-white focus:outline-none cursor-pointer"
                  >
                    <option value="KEEP_OUT">Cấm Vào (KEEP OUT)</option>
                    <option value="SPEED_ZONE">Giới Hạn Tốc Độ</option>
                    <option value="NO_STOP">Cấm Dừng (NO STOP)</option>
                  </select>
                </>}
              </div>

              {/* Input Ten Vung */}
              <input
                type="text"
                value={selectedZone.name || ''}
                onChange={(e) => handleUpdateSelectedZone('name', e.target.value)}
                aria-label={selectedRoom ? 'Tên phòng' : 'Tên vùng'}
                placeholder={selectedRoom ? 'Đặt tên phòng...' : 'Đặt tên vùng...'}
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
                <span className="text-slate-400">Tâm:</span>
                <span className="font-bold text-cyan-400">
                  ({Number(selectedZone.x).toFixed(2)}, {Number(selectedZone.y).toFixed(2)})
                </span>
                {isPolygonZone(selectedZone) ? (
                  <>
                    <span className="ml-2 text-cyan-300">Đa giác · {selectedZone.vertices.length} đỉnh</span>
                    <span className={selectedZoneVertex === null ? 'text-slate-400' : 'text-amber-300'}>
                      {selectedZoneVertex === null ? 'Chọn đỉnh để kéo hoặc xóa' : `Đã chọn đỉnh ${selectedZoneVertex + 1}`}
                    </span>
                    <span className="text-slate-400">· Bấm cạnh để thêm đỉnh</span>
                    <button type="button" onClick={handleDeleteSelectedVertex}
                      disabled={selectedZoneVertex === null || selectedZone.vertices.length <= 3 || !!dragState}
                      title={selectedZone.vertices.length <= 3 ? 'Đa giác phải giữ ít nhất 3 đỉnh' : 'Xóa đỉnh đang chọn và nối hai đỉnh liền kề (Delete)'}
                      className="ml-1 flex items-center gap-1 rounded border border-rose-800 bg-rose-950/60 px-2 py-1 text-rose-300 hover:bg-rose-900 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer">
                      <Trash2 className="h-3 w-3" /> Xóa đỉnh (Delete)
                    </button>
                  </>
                ) : <>
                  <span className="text-slate-400 ml-1">KT:</span>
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

          {/* NUT DUNG NOI: luon hien khi robot dang tu hanh toi dich */}
          {isNavigating && (
            <button
              type="button"
              onClick={handleStop}
              className="absolute top-5 right-5 z-30 px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-white font-extrabold text-sm flex items-center gap-2 shadow-2xl border border-rose-400 cursor-pointer"
              title="Dừng robot ngay (Space)"
            >
              <Square className="w-4 h-4 fill-current" />
              <span>DỪNG</span>
            </button>
          )}

          {/* FLOATING ACTION BAR: CHINH SUA ENDPOINT */}
          {selectedEndpoint && (
            <div className="hc-cream-popup absolute bottom-5 left-1/2 -translate-x-1/2 z-20 flex items-center flex-nowrap whitespace-nowrap gap-2 px-3.5 py-2 rounded-xl border shadow-2xl backdrop-blur-md bg-[#F2EFE9]/95 border-[#BFBFBD] text-xs text-[#262626] max-w-[95%] overflow-x-auto">
              {/* Dropdown Loai Endpoint */}
              <div className="flex items-center gap-1.5 shrink-0">
                <span
                  className="w-2.5 h-2.5 rounded-full shrink-0"
                  style={{ backgroundColor: getEndpointTemplateInfo(selectedEndpoint.type).color }}
                />
                <select
                  value={selectedEndpoint.type || 'WAYPOINT'}
                  onChange={(e) => handleUpdateSelectedEndpoint('type', e.target.value)}
                  className="px-2 py-1 rounded bg-slate-800 border border-slate-700 font-bold text-[11px] text-white focus:outline-none cursor-pointer"
                >
                  {OTTO_ENDPOINT_TEMPLATES.map((tmpl) => (
                    <option key={tmpl.type} value={tmpl.type}>
                      {tmpl.type === 'WAYPOINT' ? 'Waypoint' : tmpl.type === 'CHARGER' ? 'Trạm Sạc' : 'Điểm Đỗ'}
                    </option>
                  ))}
                </select>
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
                  title="Dừng robot ngay (Space)"
                >
                  <Square className="w-3.5 h-3.5 fill-current" />
                  <span>Dừng</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => handleNavigateToEndpoint(selectedEndpoint)}
                  className="px-2.5 py-1 rounded bg-cyan-600 hover:bg-cyan-500 text-white font-bold text-xs flex items-center gap-1 cursor-pointer transition-colors shrink-0"
                  title="Điều hướng robot chạy tới điểm này"
                >
                  <Navigation className="w-3.5 h-3.5" />
                  <span>Tới Đích</span>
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
                title={isSavingEndpoints ? 'Đang lưu...' : 'Lưu điểm mốc vào CSDL'}
              >
                <Save className={`w-3.5 h-3.5 ${isSavingEndpoints ? 'animate-spin' : ''}`} />
              </button>

              {/* Nut Xoa Endpoint */}
              <button
                type="button"
                onClick={() => handleDeleteEndpoint(selectedEndpoint.id)}
                className="p-1.5 rounded-lg border text-rose-400 hover:text-white bg-rose-950/60 hover:bg-rose-900 border-rose-800 cursor-pointer transition-colors shrink-0"
                title="Xóa điểm mốc này"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>

              {/* Nut Hoan Tat */}
              <button
                type="button"
                onClick={() => setSelectedEndpoint(null)}
                className="p-1.5 rounded-lg border text-slate-400 hover:text-white bg-slate-800 hover:bg-slate-700 border-slate-700 cursor-pointer transition-colors shrink-0"
                title="Đóng thanh chỉnh sửa"
              >
                <Check className="w-3.5 h-3.5 text-emerald-400" />
              </button>
            </div>
          )}

          <div className="mt-2 flex w-full items-center gap-2">
            <p role="status" aria-live="polite" className={`min-w-0 flex-1 truncate text-[11px] ${mapSchematic ? 'text-[#262626]' : 'text-slate-300'}`} title={navStatus}>
              {navStatus}
            </p>
            {annotationError && <span role="status" className="text-[11px] font-semibold text-amber-600">{annotationError}</span>}
            {activeRouteOnMap && (
              <span className="shrink-0 rounded border border-emerald-800 bg-emerald-950 px-2 py-1 text-[11px] font-semibold text-emerald-300"
                title={runningRobot?.workflow_name}>
                {runningRobot?.status === 'CANCELLING' ? 'Tuyến đang dừng' : 'Tuyến đang chạy'}
              </span>
            )}
            {isNavigating && (
              <button
                type="button"
                onClick={handleStop}
                className="shrink-0 px-2 py-0.5 rounded bg-rose-950/80 hover:bg-rose-900 border border-rose-700 text-rose-300 font-bold cursor-pointer text-[10px] flex items-center gap-1 transition-colors"
              >
                <Square className="w-2.5 h-2.5 fill-current" />
                <span>Dừng xe</span>
              </button>
            )}
          </div>
        </div>

        {/* Hien thi tat ca cac popup dang duoc bat tren thanh icon ben phai. */}
        {openSections.map((sectionKey, popupIndex) => {
          const popupAction = mapActions.find((action) => action.key === sectionKey);
          return (
            <PhysicalMapPopup
              key={sectionKey}
              title={getPopupTitle(sectionKey)}
              zIndex={40 + popupIndex}
              initialOffset={{ x: -(popupIndex * 28), y: popupIndex * 32 }}
              closeOnOutsideClick={false}
              onFocus={() => focusPopup(sectionKey)}
              onClose={() => closePopup(sectionKey)}
            >
              {sectionKey === 'APPEARANCE' && <PhysicalMapAppearanceControls
                key={mapConfig.mapId}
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
              />}
              {sectionKey === 'ROUTES' && <PhysicalMapRoutePlanner
                unsavedEndpoints={hasUnsavedEndpoints}
                workflowRunning={routeWorkflowRunning}
                key={mapConfig.mapId}
                mapId={mapConfig.mapId} endpoints={endpoints} draft={routeDraft}
                onDraftChange={setRouteDraft} validatePoint={validateRoutePoint} validateLeg={validateRouteLeg}
                routeIssue={routeIssue}
                selectedPointId={selectedRoutePointId} onSelectPoint={setSelectedRoutePointId}
                onDeletePoint={handleDeleteRoutePoint} onPointKeyDown={handleRoutePointKeyDown}
                binding={routeBinding?.mapId === mapConfig.mapId ? routeBinding : null}
                onBindingChange={(selection) => setRouteBinding({ ...selection, mapId: mapConfig.mapId })}
                onPickPoints={(insertBefore = null) => {
                  setRouteInsertBefore(insertBefore);
                  setSelectedRoutePointId(null);
                  setIsPickingRoute(true); setShowEndpoints(true); setIsAddEndpointMode(false);
                  setIsPoseSetMode(false); setPoseDraft(null); setZoneDrawType(null); setZoneDraft(null);
                  setSelectedEndpoint(null); setSelectedZone(null); closePopup();
                  setNavStatus(insertBefore === null
                    ? 'Bấm để thêm điểm, bấm cạnh để chèn, kéo để dời điểm hoặc nhấn Delete để xóa điểm đã chọn.'
                    : `Bấm vị trí muốn chèn trên chặng ${insertBefore}–${routeIsClosed(draftRoute.points) && insertBefore === draftRoute.points.length - 1 ? 1 : insertBefore + 1}.`);
                }}
              />}
              {sectionKey === 'ADD' && (
                <div className="space-y-4">
                  <p className="text-xs leading-relaxed text-slate-400">Chọn loại cần thêm, sau đó đặt trực tiếp trên bản đồ.</p>
                  <div className="space-y-2">
                    <h3 className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Điểm mốc / Point</h3>
                    <div className="grid grid-cols-2 gap-2">
                      {[
                        { type: 'CHARGER', label: 'Trạm sạc', Icon: Battery },
                        { type: 'PARK', label: 'Điểm đỗ', Icon: Home },
                      ].map(({ type, label, Icon }) => (
                        <button key={type} type="button" onClick={() => startPointPlacement(type)} className="flex cursor-pointer flex-col items-center gap-2 rounded-xl border border-slate-700 bg-slate-800/60 px-2 py-3 text-xs font-semibold text-blue-200 transition-colors hover:border-blue-500 hover:bg-blue-950/60">
                          <Icon className="h-5 w-5" />
                          {label}
                        </button>
                      ))}
                    </div>
                    <p className="text-[11px] text-slate-500">Click trên map để đặt điểm. Nhấn Esc để hủy.</p>
                  </div>
                  <form className="space-y-2 border-t border-slate-800 pt-3" onSubmit={(event) => {
                    event.preventDefault();
                    const name = guidePointName.trim();
                    if (!name) return;
                    startPointPlacement('WAYPOINT', name);
                    setGuidePointName('');
                  }}>
                    <h3 className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Đích dẫn khách ở sảnh</h3>
                    <div className="flex flex-wrap items-end gap-2">
                      <label className="min-w-0 flex-1 space-y-1 text-xs text-slate-300">
                        <span>Tên điểm đến</span>
                        <input
                          type="text"
                          value={guidePointName}
                          onChange={(event) => setGuidePointName(event.target.value)}
                          maxLength={100}
                          className="block w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-2 text-xs text-slate-100 focus:border-blue-500 focus:outline-none"
                        />
                      </label>
                      <button type="submit" disabled={!guidePointName.trim()}
                        className="rounded-lg border border-slate-700 px-2.5 py-2 text-xs font-semibold text-blue-200 hover:border-blue-500 disabled:cursor-not-allowed disabled:opacity-50">
                        Chọn vị trí
                      </button>
                    </div>
                    <p className="text-[11px] text-slate-400">Đặt điểm ở chỗ robot có thể dừng.</p>
                  </form>
                  <form className="space-y-2 border-t border-slate-800 pt-3" onSubmit={(event) => {
                    event.preventDefault();
                    if (newRoomName.trim()) toggleZoneDraw(ROOM_ZONE.type);
                  }}>
                    <h3 className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-indigo-200">
                      <DoorClosed className="h-4 w-4" /> Phòng hoặc khu vực
                    </h3>
                    <div className="flex flex-wrap items-end gap-2">
                      <label className="min-w-0 flex-1 space-y-1 text-xs text-slate-300">
                        <span>Tên phòng</span>
                        <input type="text" value={newRoomName} maxLength={100}
                          onChange={(event) => setNewRoomName(event.target.value)}
                          className="block w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-2 text-xs text-slate-100 focus:border-indigo-400 focus:outline-none" />
                      </label>
                      <button type="submit" disabled={!newRoomName.trim()}
                        className="rounded-lg border border-slate-700 px-2.5 py-2 text-xs font-semibold text-indigo-200 hover:border-indigo-400 disabled:cursor-not-allowed disabled:opacity-50">
                        Vẽ vùng phòng
                      </button>
                    </div>
                    <p className="text-[11px] text-slate-400">Khi lưu, hệ thống đặt điểm dẫn đường cùng tên cách mép phòng 25 cm nếu có chỗ dừng hợp lệ.</p>
                  </form>
                  <div className="space-y-2 border-t border-slate-800 pt-3">
                    <h3 className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Vùng / Zone</h3>
                    {zoneShapePicker}
                    {ZONE_TEMPLATES.map((template) => (
                      <button key={template.type} type="button" onClick={() => toggleZoneDraw(template.type)} className="flex w-full cursor-pointer items-center gap-3 rounded-xl border border-slate-700 bg-slate-800/60 p-3 text-left transition-colors hover:border-slate-500 hover:bg-slate-800">
                        <ShieldBan className="h-5 w-5 shrink-0" style={{ color: template.color }} />
                        <span>
                          <span className="block text-xs font-bold" style={{ color: template.color }}>{template.badge}</span>
                          <span className="mt-1 block text-[11px] leading-relaxed text-slate-400">{template.description}</span>
                        </span>
                      </button>
                    ))}
                    <p className="text-[11px] text-slate-500">
                      {zoneDrawShape === 'polygon'
                        ? 'Chấm từng đỉnh trên map, bấm đỉnh đầu hoặc Hoàn tất để đóng hình. Nhấn Esc để hủy.'
                        : 'Nhấn giữ và kéo trên map để vẽ vùng. Nhấn Esc để hủy.'}
                    </p>
                  </div>
                </div>
              )}
              {popupAction && (
                <div className="space-y-4">
                  <p className="text-xs leading-relaxed text-slate-400">{popupAction.description}</p>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={popupAction.active}
                    aria-label={popupAction.title}
                    onClick={popupAction.onClick}
                    className="flex w-full cursor-pointer items-center justify-between gap-3 rounded-xl border border-slate-700 bg-slate-950/70 p-3 text-xs font-semibold hover:border-cyan-700"
                  >
                    <span>{popupAction.key === 'heading' ? popupAction.label : 'Hiển thị trên bản đồ'}</span>
                    <span aria-hidden="true" className={`relative h-5 w-9 shrink-0 rounded-full transition-colors ${popupAction.active ? 'bg-cyan-500' : 'bg-slate-700'}`}>
                      <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white transition-transform ${popupAction.active ? 'translate-x-[18px] left-0' : 'left-0.5'}`} />
                    </span>
                  </button>
                </div>
              )}
              {/* Card 1: Telemetry Realtime */}
              {sectionKey === 'telemetry' && (
                <div className="p-3 rounded-xl bg-[#E9E5DC] border border-[#BFBFBD] scroll-mt-3 space-y-2.5">
                  <div className="flex items-center justify-between text-xs font-bold text-[#262626]">
                    <span
                      className={`px-2 py-0.5 rounded-md text-[11px] font-semibold border ${isNavigating ? 'bg-amber-100 text-amber-800 border-amber-300' : 'bg-white text-[#262626] border-[#BFBFBD]'
                        }`}
                    >
                      {isNavigating ? 'Đang Di Chuyển' : navigationMapReady && isLocalized ? 'Đã Định Vị' : 'Chưa Sẵn Sàng Đi'}
                    </span>
                    <span className="flex items-center gap-1 text-emerald-700 font-mono text-[11px]">
                      <Battery className="w-3.5 h-3.5" />
                      {hardwareInfo.battery}%
                    </span>
                  </div>

                  <div className="grid grid-cols-3 gap-2 text-center">
                    <div className="p-2 rounded-lg bg-white border border-[#BFBFBD]">
                      <span className="text-[10px] text-[#8C8C8C] block">X</span>
                      <span className="text-[#262626] font-bold text-sm">{robotPose.x.toFixed(2)}m</span>
                    </div>
                    <div className="p-2 rounded-lg bg-white border border-[#BFBFBD]">
                      <span className="text-[10px] text-[#8C8C8C] block">Y</span>
                      <span className="text-[#262626] font-bold text-sm">{robotPose.y.toFixed(2)}m</span>
                    </div>
                    <div className="p-2 rounded-lg bg-white border border-[#BFBFBD]">
                      <span className="text-[10px] text-[#8C8C8C] block">Yaw</span>
                      <span className="text-[#262626] font-bold text-sm">
                        {((robotPose.yaw * 180) / Math.PI).toFixed(0)}°
                      </span>
                    </div>
                  </div>
                </div>
              )}

              {/* Card Nav2 (che do ROS 2): bat map_server + AMCL + Nav2 voi map dang chon */}
              {sectionKey === 'nav2' && (
                <div className="p-3 rounded-lg bg-slate-950/70 border border-slate-800 space-y-2 scroll-mt-3">
                  <label
                    className="flex items-center w-full bg-slate-900 px-3 py-1.5 rounded-lg border border-slate-800 text-xs"
                    title={`${mapConfig.widthMeters}m × ${mapConfig.heightMeters}m • ${mapConfig.resolution}m/ô • gốc (${mapConfig.originX}, ${mapConfig.originY})`}
                  >
                    <Layers className="w-3.5 h-3.5 text-cyan-400 mr-1.5 shrink-0" />
                    <span className="text-[11px] font-semibold text-slate-400 mr-1.5">Bản đồ:</span>
                    <select
                      value={mapConfig.mapId}
                      onChange={(e) => handleSelectMap(e.target.value)}
                      disabled={Boolean(deletingMapId) || mapLayouts.length === 0}
                      className="bg-slate-900 text-[11px] font-semibold text-slate-200 outline-none cursor-pointer disabled:cursor-not-allowed flex-1 min-w-0"
                    >
                      {mapLayouts.length === 0 && (
                        <option value={mapConfig.mapId}>{mapConfig.name}</option>
                      )}
                      {mapLayouts.map((m) => (
                        <option key={m.map_id} value={m.map_id}>
                          {isDefaultPhysicalMap(m.map_id) ? `${DEFAULT_PHYSICAL_MAP_ID} (mặc định)` : m.name} • {m.width_m}×{m.height_m}m
                        </option>
                      ))}
                    </select>
                  </label>
                  <details className="rounded-lg border border-slate-800 bg-slate-900 text-xs">
                    <summary className="cursor-pointer px-3 py-2 font-semibold text-slate-200">Quản lý bản đồ</summary>
                    {mapLayouts.length ? (
                      <ul className="max-h-48 divide-y divide-slate-800 overflow-y-auto border-t border-slate-800">
                        {mapLayouts.map((layout) => {
                          const blockedReason = mapDeleteBlockedReason(layout.map_id);
                          return (
                            <li key={layout.map_id} className="flex items-center justify-between gap-2 px-3 py-2">
                              <span className="min-w-0 break-words text-slate-200">{layout.name}</span>
                              {blockedReason ? (
                                <span className="shrink-0 text-[10px] text-slate-400">{blockedReason}</span>
                              ) : (
                                <button
                                  type="button"
                                  disabled={Boolean(deletingMapId)}
                                  onClick={() => handleDeleteMap(layout)}
                                  aria-label={`Xóa bản đồ ${layout.name}`}
                                  className="inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-rose-300 hover:bg-rose-950 disabled:opacity-50"
                                >
                                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                                  {deletingMapId === layout.map_id ? 'Đang xóa…' : 'Xóa'}
                                </button>
                              )}
                            </li>
                          );
                        })}
                      </ul>
                    ) : <p className="px-3 pb-2 text-slate-400">Chưa có bản đồ đã lưu.</p>}
                  </details>
                  <div className="flex flex-wrap items-center gap-2">
                    {/* Toggle Target */}
                    <div className="flex items-center bg-white p-1 rounded-lg border border-[#BFBFBD] text-xs">
                      <button
                        onClick={() => setConnectionMode('pi5')}
                        className={`px-2.5 py-1 rounded text-[11px] font-semibold cursor-pointer transition-all flex items-center gap-1.5 ${connectionMode === 'pi5'
                          ? 'bg-[#262626] text-[#F2EFE9] shadow-sm'
                          : 'text-[#6B6862] hover:text-[#262626]'
                          }`}
                      >
                        <Cpu className="w-3 h-3" />
                        <span>Xe Thật Pi 5</span>
                      </button>
                      <button
                        onClick={() => setConnectionMode('ros2')}
                        className={`px-2.5 py-1 rounded text-[11px] font-semibold cursor-pointer transition-all flex items-center gap-1.5 ${connectionMode === 'ros2'
                          ? 'bg-[#262626] text-[#F2EFE9] shadow-sm'
                          : 'text-[#6B6862] hover:text-[#262626]'
                          }`}
                      >
                        <Activity className="w-3 h-3" />
                        <span>ROS 2</span>
                      </button>
                    </div>

                    {/* Connection status badge */}
                    <div
                      className={`px-2.5 py-1 rounded-lg text-xs font-semibold flex items-center gap-1.5 border ${isWsConnected
                        ? 'bg-[#262626] text-[#F2EFE9] border-[#262626]'
                        : 'bg-rose-50 text-rose-700 border-rose-300'
                        }`}
                    >
                      {isWsConnected ? <Wifi className="w-3.5 h-3.5" /> : <WifiOff className="w-3.5 h-3.5" />}
                      <span>
                        {isWsConnected
                          ? connectionMode === 'pi5'
                            ? `Pi 5 (${pi5Ip})`
                            : 'ROS 2 Live'
                          : 'Mất kết nối'}
                      </span>
                    </div>
                  </div>
                  <div className="h-px bg-[#BFBFBD]/80 my-3" />
                  <div className="flex items-center justify-between text-xs font-bold text-[#262626]">
                    <span className="flex items-center gap-1.5">
                      <Navigation className="w-3.5 h-3.5 text-[#262626]" />
                      {connectionMode === 'pi5' ? 'Xe thật • Nav2 + tránh vật cản' : 'Nav2'}
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded text-[10px] font-mono ${nav2Runtime.mode === 'NAVIGATION'
                        ? 'bg-[#262626] text-[#F2EFE9]'
                        : 'bg-white text-[#6B6862] border border-[#BFBFBD]'
                        }`}
                    >
                      {nav2Runtime.mode}
                      {nav2Runtime.activeMap ? ` • ${nav2Runtime.activeMap}` : ''}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={handleStartNav2}
                    disabled={isStartingNav2}
                    className="w-full px-2 py-2 rounded-lg text-[11px] font-semibold flex items-center justify-center gap-1.5 cursor-pointer transition-colors border bg-[#262626] text-[#F2EFE9] border-[#262626] hover:bg-[#333333] disabled:opacity-60"
                    title="Nạp map đang chọn vào map_server, bật AMCL + Nav2 và vùng cấm (KEEP_OUT)"
                  >
                    {isStartingNav2 ? <RefreshCw className="w-3 h-3 animate-spin" /> : <Navigation className="w-3 h-3" />}
                    {nav2Runtime.mode === 'NAVIGATION' && nav2Runtime.activeMap === mapConfig.mapId
                      ? 'Khởi động lại Nav2'
                      : `Bật Nav2 với map "${mapConfig.mapId}"`}
                  </button>
                  <p className="text-[10px] leading-snug text-[#6B6862]">
                    1. Bật Navigation → 2. Chọn đúng chỗ xe đang đứng và kéo theo hướng mũi xe → 3. Đợi AMCL xác nhận rồi bấm Tới.
                  </p>
                  <p role="status" aria-live="polite" className="text-[11px] leading-relaxed text-[#262626] bg-white border border-[#BFBFBD] rounded-lg px-2.5 py-1.5 break-words">
                    {navStatus}
                  </p>
                </div>
              )}

              {/* Card 2: Dat vi tri ban dau (Initial Pose / 2D Pose Estimate) */}
              {sectionKey === 'pose' && (
                <div className="p-3 rounded-lg bg-slate-950/70 border border-slate-800 space-y-2 scroll-mt-3">
                  <div className="flex items-center justify-between text-xs font-bold text-slate-300">
                    <span className="flex items-center gap-1.5">
                      <Crosshair className="w-3.5 h-3.5 text-emerald-400" />
                      2. Vị Trí Ban Đầu Robot
                    </span>
                    {isSettingPose && <RefreshCw className="w-3.5 h-3.5 text-emerald-400 animate-spin" />}
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setIsPoseSetMode((prev) => !prev);
                        setPoseDraft(null);
                        setSelectedEndpoint(null);
                        setSelectedZone(null);
                        setIsAddEndpointMode(false);
                        setZoneDrawType(null);
                        setZoneDraft(null);
                        closePopup();
                      }}
                      disabled={isSettingPose || !navigationMapReady}
                      className={`px-2 py-1.5 rounded text-[11px] font-semibold flex items-center justify-center gap-1.5 cursor-pointer transition-colors border ${isPoseSetMode
                        ? 'bg-emerald-600 text-white border-emerald-500 animate-pulse'
                        : 'bg-slate-800 text-slate-200 border-slate-700 hover:bg-slate-700'
                        }`}
                      title="Click vào vị trí robot trên bản đồ, giữ chuột kéo theo hướng mũi xe rồi thả"
                    >
                      <Crosshair className="w-3 h-3" />
                      {isPoseSetMode ? 'Hủy chọn' : 'Chọn trên map'}
                    </button>
                    <button
                      type="button"
                      onClick={handleSetPoseAtDock}
                      disabled={isSettingPose || !navigationMapReady || !dockEndpoint}
                      className="px-2 py-1.5 rounded text-[11px] font-semibold flex items-center justify-center gap-1.5 cursor-pointer transition-colors border bg-slate-800 text-slate-200 border-slate-700 hover:bg-slate-700"
                      title="Robot đang đứng tại Trạm Sạc (Home), mũi xe theo hướng yaw của điểm dock"
                    >
                      <Home className="w-3 h-3" />
                      Đặt tại Dock
                    </button>
                  </div>

                  <div className="flex items-center justify-between gap-2">
                    <span
                      className={`flex items-center gap-1.5 text-[11px] ${isLocalized
                        ? 'text-emerald-400'
                        : managerLoc.tone === 'busy'
                          ? 'text-amber-400'
                          : managerLoc.tone === 'bad'
                            ? 'text-rose-400'
                            : 'text-slate-400'
                        }`}
                      title={managerLoc.fresh ? managerLoc.reason : undefined}
                    >
                      <ShieldCheck className="w-3 h-3" />
                      {managerLoc.fresh
                        ? managerLoc.label
                        : localizationReady
                          ? 'AMCL đã định vị bằng LiDAR'
                          : 'Chưa xác nhận vị trí trên map'}
                    </span>
                    <button
                      type="button"
                      onClick={handleRelocalize}
                      disabled={isSettingPose || !navigationMapReady}
                      className="px-2 py-1 rounded text-[10px] font-semibold flex items-center gap-1 cursor-pointer transition-colors border bg-slate-900 text-cyan-300 border-slate-700 hover:bg-slate-800 disabled:opacity-40 disabled:cursor-not-allowed"
                      title="Khớp lại tia LiDAR với bản đồ quanh vị trí hiện tại để sửa trôi odometry"
                    >
                      <RefreshCw className="w-3 h-3" />
                      Định vị lại
                    </button>
                  </div>

                  <p className="text-[10px] text-slate-400 leading-relaxed">
                    {!navigationMapReady
                      ? 'Hiện chưa có Navigation đúng map. Bật Nav2 ở bước 1 trước; chế độ MAPPING chỉ dùng để quét.'
                      : !dockEndpoint
                        ? 'Map chưa có Dock. Gốc (0,0) không phải vị trí mặc định của xe; hãy dùng Chọn trên map.'
                        : 'Chỉ dùng Đặt tại Dock khi xe thật đang đứng đúng điểm Dock đã lưu.'}
                  </p>
                  {isPoseSetMode && (
                    <p className="text-[10px] text-emerald-300/90 leading-snug">
                      Click vào chỗ robot đang đứng, giữ chuột và kéo theo hướng mũi xe, rồi thả chuột.
                    </p>
                  )}
                </div>

              )}

              {/* NOI DUNG TAB 1: DANH SACH DIEM MOC (WAYPOINTS) */}
              {sectionKey === 'WAYPOINTS' && (
                <div className="p-3 rounded-lg bg-slate-950/70 border border-slate-800 space-y-2.5">
                  {/* Toolbar them & luu endpoint */}
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => handleAddEndpoint('CHARGER')}
                        className="px-2 py-1 rounded bg-emerald-600/80 hover:bg-emerald-600 text-white text-[10px] font-bold cursor-pointer transition-colors flex items-center gap-1"
                        title="Thêm trạm sạc pin"
                      >
                        <Plus className="w-3 h-3" />
                        <span>Trạm Sạc</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleAddEndpoint('PARK')}
                        className="px-2 py-1 rounded bg-slate-700 hover:bg-slate-600 text-white text-[10px] font-bold cursor-pointer transition-colors flex items-center gap-1"
                        title="Thêm điểm đỗ chờ"
                      >
                        <Plus className="w-3 h-3" />
                        <span>Điểm Đỗ</span>
                      </button>
                    </div>

                    <button
                      type="button"
                      onClick={handleSaveEndpoints}
                      disabled={isSavingEndpoints || !hasUnsavedEndpoints}
                      className={`px-2.5 py-1 rounded text-[10px] font-bold flex items-center gap-1 cursor-pointer transition-all ${hasUnsavedEndpoints
                        ? 'bg-emerald-600 text-white shadow-sm animate-pulse'
                        : 'bg-slate-800 text-slate-500 cursor-not-allowed'
                        }`}
                      title="Lưu tất cả điểm mốc vào CSDL"
                    >
                      <Save className="w-3 h-3" />
                      <span>{isSavingEndpoints ? 'Lưu...' : 'Lưu'}</span>
                    </button>
                  </div>

                  {isAddEndpointMode && (
                    <label className="flex items-center gap-2 rounded-lg border border-blue-500/50 bg-blue-950/40 p-2 text-[11px] text-blue-200">
                      <Crosshair className="w-3.5 h-3.5 shrink-0" />
                      <span>Ghim trên map:</span>
                      <select
                        aria-label="Loại điểm mốc cần ghim"
                        value={addEndpointType}
                        onChange={(e) => { setAddEndpointType(e.target.value); setAddEndpointName(null); }}
                        className="min-w-0 flex-1 rounded bg-slate-900 p-1 text-slate-100 outline-none"
                      >
                        <option value="CHARGER">Trạm Sạc</option>
                        <option value="PARK">Điểm Đỗ</option>
                        <option value="WAYPOINT">{addEndpointName || 'Waypoint'}</option>
                      </select>
                    </label>
                  )}

                  {/* Danh sach Waypoints */}
                  <div className="space-y-1.5 max-h-72 overflow-y-auto pr-1">
                    {endpoints.map((ep) => {
                      const tmpl = getEndpointTemplateInfo(ep.type);
                      const isSelected = selectedEndpoint?.id === ep.id;
                      const isNavTarget = isNavigating && navigatingEndpointId === ep.id;
                      return (
                        <div
                          key={ep.id}
                          onClick={() => handleNavigateToEndpoint(ep)}
                          className={`p-2 rounded-lg border flex items-center justify-between transition-colors cursor-pointer ${isNavTarget
                            ? 'bg-cyan-950/80 border-cyan-500 shadow-md ring-1 ring-cyan-400'
                            : isSelected
                              ? 'bg-blue-950/60 border-blue-500 shadow-sm'
                              : 'bg-slate-900 hover:bg-slate-850 border-slate-800'
                            }`}
                        >
                          <div className="flex items-center gap-2 overflow-hidden">
                            <span
                              className="w-2.5 h-2.5 rounded-full shrink-0"
                              style={{ backgroundColor: tmpl.color || ep.color }}
                            />
                            <div className="truncate">
                              <span className="text-xs font-semibold text-slate-200 block truncate flex items-center gap-1.5">
                                <span>{ep.name}</span>
                                {isNavTarget && (
                                  <span className="px-1.5 py-0.2 rounded bg-cyan-500/20 text-cyan-300 text-[9px] font-bold border border-cyan-500/40">
                                    Đang tới...
                                  </span>
                                )}
                              </span>
                              <span className="text-[10px] text-slate-400 font-mono block">
                                ({Number(ep.x).toFixed(2)}m, {Number(ep.y).toFixed(2)}m) • {tmpl.type}
                              </span>
                            </div>
                          </div>

                          <div className="flex items-center gap-1 shrink-0 ml-1">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleNavigateToEndpoint(ep);
                              }}
                              className={`px-2 py-1 rounded text-[10px] font-bold cursor-pointer transition-colors flex items-center gap-1 ${isNavTarget
                                ? 'bg-cyan-600 text-white shadow-sm'
                                : 'bg-slate-800 hover:bg-cyan-600 text-slate-300 hover:text-white'
                                }`}
                              title="Bấm để robot di chuyển tới điểm này"
                            >
                              <Navigation className="w-3 h-3" />
                              <span>Tới</span>
                            </button>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleDeleteEndpoint(ep.id);
                              }}
                              className="p-1 rounded text-slate-500 hover:text-rose-400 hover:bg-rose-950/40 cursor-pointer transition-colors"
                              title="Xóa điểm"
                            >
                              <Trash2 className="w-3 h-3" />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* NOI DUNG TAB 2: DANH SACH VUNG CHUC NANG (ZONES) */}
              {sectionKey === 'ZONES' && (
                <div className="p-3 rounded-lg bg-slate-950/70 border border-slate-800 space-y-2.5">
                  {zoneShapePicker}
                  {/* Toolbar them & luu zone */}
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1">
                      <button
                        onClick={() => toggleZoneDraw('KEEP_OUT')}
                        className={`px-2 py-1 rounded border text-[10px] font-bold cursor-pointer transition-colors flex items-center gap-1 ${zoneDrawType === 'KEEP_OUT' ? 'bg-red-600 text-white border-red-600' : 'bg-red-50 text-red-700 border-red-300 hover:bg-red-100'
                          }`}
                        title="Vẽ khu vực cấm vào theo hình đã chọn. Nav2 sẽ đi đường vòng, không nhận endpoint bên trong."
                      >
                        <Plus className="w-3 h-3" />
                        <span>{zoneDrawType === 'KEEP_OUT' ? 'Đang Vẽ...' : 'Cấm Vào'}</span>
                      </button>
                      <button
                        onClick={() => toggleZoneDraw('SPEED_ZONE')}
                        className={`px-2 py-1 rounded border text-[10px] font-bold cursor-pointer transition-colors flex items-center gap-1 ${zoneDrawType === 'SPEED_ZONE' ? 'bg-amber-500 text-white border-amber-500' : 'bg-amber-50 text-amber-800 border-amber-300 hover:bg-amber-100'
                          }`}
                        title="Vẽ vùng giới hạn tốc độ theo hình đã chọn. Robot tự chạy chậm lại khi vào vùng."
                      >
                        <Plus className="w-3 h-3" />
                        <span>{zoneDrawType === 'SPEED_ZONE' ? 'Đang Vẽ...' : 'Tốc Độ'}</span>
                      </button>
                      <button
                        onClick={() => toggleZoneDraw('NO_STOP')}
                        className={`px-2 py-1 rounded border text-[10px] font-bold cursor-pointer transition-colors flex items-center gap-1 ${zoneDrawType === 'NO_STOP' ? 'bg-rose-500 text-white border-rose-500' : 'bg-rose-50 text-rose-700 border-rose-300 hover:bg-rose-100'
                          }`}
                        title="Vẽ vùng cấm dừng theo hình đã chọn. Robot được đi ngang qua nhưng không nhận endpoint bên trong."
                      >
                        <Plus className="w-3 h-3" />
                        <span>{zoneDrawType === 'NO_STOP' ? 'Đang Vẽ...' : 'Cấm Dừng'}</span>
                      </button>
                    </div>

                    <button
                      onClick={handleSaveZones}
                      disabled={isSavingZones || !hasUnsavedMapZones || !isZoneSpeedValid}
                      className={`px-2.5 py-1 rounded border text-[10px] font-bold flex items-center gap-1 cursor-pointer transition-all ${hasUnsavedMapZones
                        ? 'bg-[#262626] text-[#F2EFE9] border-[#262626] shadow-sm animate-pulse'
                        : 'bg-white text-[#8C8C8C] border-[#BFBFBD] cursor-not-allowed'
                        }`}
                      title="Lưu tất cả vùng vào CSDL"
                    >
                      <Save className="w-3 h-3" />
                      <span>{isSavingZones ? 'Lưu...' : 'Lưu'}</span>
                    </button>
                  </div>

                  {/* Danh sach Zones */}
                  <div className="space-y-1.5 max-h-72 overflow-y-auto pr-1">
                    {zones.map((zone) => {
                      const isSelected = selectedZone?.id === zone.id;
                      const isSpeed = zone.type === 'SPEED_ZONE';
                      const color = zoneTemplate(zone.type).color;
                      return (
                        <div
                          key={zone.id}
                          onClick={() => {
                            setSelectedZone(zone);
                            setSelectedEndpoint(null);
                            setZoneDrawType(null);
                            setZoneDraft(null);
                          }}
                          className={`p-2 rounded-lg border flex items-center justify-between transition-colors cursor-pointer ${isSelected
                            ? 'bg-indigo-950/60 border-indigo-500 shadow-sm'
                            : 'bg-slate-900 hover:bg-slate-850 border-slate-800'
                            }`}
                        >
                          <div className="flex items-center gap-2 overflow-hidden">
                            {zone.type === ROOM_ZONE.type
                              ? <DoorClosed className="h-4 w-4 shrink-0 text-indigo-300" />
                              : <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: color }} />}
                            <div className="truncate">
                              <span className="text-xs font-semibold text-slate-200 block truncate">{zone.name}</span>
                              <span className="text-[10px] text-slate-400 font-mono block">
                                {isPolygonZone(zone) ? `Đa giác · ${zone.vertices.length} đỉnh` : `${Number(zone.width).toFixed(1)}m×${Number(zone.height).toFixed(1)}m`}
                                {' • '}Tâm ({Number(zone.x).toFixed(2)}, {Number(zone.y).toFixed(2)})
                                {isSpeed && ` • ${zone.speed_limit}m/s`}
                              </span>
                            </div>
                          </div>

                          <div className="flex items-center gap-1 shrink-0 ml-1">
                            <button
                              onClick={(e) => {
                                e.stopPropagation();
                                setSelectedZone(zone);
                                setSelectedEndpoint(null);
                                setZoneDrawType(null);
                                setZoneDraft(null);
                              }}
                              className="p-1 rounded text-slate-400 hover:text-cyan-400 hover:bg-slate-800 cursor-pointer transition-colors"
                              title="Sửa vùng"
                            >
                              <Edit2 className="w-3 h-3" />
                            </button>
                            <button
                              onClick={(e) => {
                                e.stopPropagation();
                                handleDeleteZone(zone.id);
                              }}
                              className="p-1 rounded text-slate-500 hover:text-rose-400 hover:bg-rose-950/40 cursor-pointer transition-colors"
                              title="Xóa vùng"
                            >
                              <Trash2 className="w-3 h-3" />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* NOI DUNG TAB 3: TELEOP DIEU KHIEN THU CONG */}
              {sectionKey === 'TELEOP' && (
                <div className="p-3 rounded-lg bg-slate-950/70 border border-slate-800 space-y-3">
                  <div className="flex items-center justify-between text-xs font-bold text-slate-300">
                    <span className="flex items-center gap-1.5">
                      <Sliders className="w-3.5 h-3.5 text-amber-400" />
                      Điều Khiển Thủ Công (D-Pad & Phím WASD)
                    </span>
                    <span className="text-[10px] text-amber-400 font-mono">
                      {speedPercent}% ({maxLinearSpeed.toFixed(2)}m/s)
                    </span>
                  </div>

                  {/* D-Pad Buttons */}
                  <div className="flex flex-col items-center justify-center gap-2 my-2">
                    <button
                      onMouseDown={() => sendTeleopCommand('forward', maxLinearSpeed, 0.0)}
                      onMouseUp={() => sendTeleopCommand('stop', 0.0, 0.0)}
                      onTouchStart={() => sendTeleopCommand('forward', maxLinearSpeed, 0.0)}
                      onTouchEnd={() => sendTeleopCommand('stop', 0.0, 0.0)}
                      className="w-12 h-10 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-600 flex items-center justify-center text-white active:bg-amber-600 cursor-pointer transition-colors"
                      title="Tiến lên (W / Up)"
                    >
                      <ChevronUp className="w-5 h-5" />
                    </button>

                    <div className="flex items-center gap-2">
                      <button
                        onMouseDown={() => sendTeleopCommand('left', 0.0, 0.5)}
                        onMouseUp={() => sendTeleopCommand('stop', 0.0, 0.0)}
                        onTouchStart={() => sendTeleopCommand('left', 0.0, 0.5)}
                        onTouchEnd={() => sendTeleopCommand('stop', 0.0, 0.0)}
                        className="w-12 h-10 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-600 flex items-center justify-center text-white active:bg-amber-600 cursor-pointer transition-colors"
                        title="Quay trái (A / Left)"
                      >
                        <ChevronLeft className="w-5 h-5" />
                      </button>

                      <button
                        onClick={handleStop}
                        className="w-12 h-10 rounded-lg bg-rose-700 hover:bg-rose-600 border border-rose-500 flex items-center justify-center text-white font-bold text-xs cursor-pointer active:scale-95 transition-all shadow-md"
                        title="Dừng khẩn cấp (Space)"
                      >
                        STOP
                      </button>

                      <button
                        onMouseDown={() => sendTeleopCommand('right', 0.0, -0.5)}
                        onMouseUp={() => sendTeleopCommand('stop', 0.0, 0.0)}
                        onTouchStart={() => sendTeleopCommand('right', 0.0, -0.5)}
                        onTouchEnd={() => sendTeleopCommand('stop', 0.0, 0.0)}
                        className="w-12 h-10 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-600 flex items-center justify-center text-white active:bg-amber-600 cursor-pointer transition-colors"
                        title="Quay phải (D / Right)"
                      >
                        <ChevronRight className="w-5 h-5" />
                      </button>
                    </div>

                    <button
                      onMouseDown={() => sendTeleopCommand('backward', -maxLinearSpeed, 0.0)}
                      onMouseUp={() => sendTeleopCommand('stop', 0.0, 0.0)}
                      onTouchStart={() => sendTeleopCommand('backward', -maxLinearSpeed, 0.0)}
                      onTouchEnd={() => sendTeleopCommand('stop', 0.0, 0.0)}
                      className="w-12 h-10 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-600 flex items-center justify-center text-white active:bg-amber-600 cursor-pointer transition-colors"
                      title="Lùi lại (S / Down)"
                    >
                      <ChevronDown className="w-5 h-5" />
                    </button>
                  </div>

                  {/* Speed slider toi uu cho LiDAR A1M8 quet tron ven */}
                  <div className="mt-2 text-xs">
                    <div className="flex justify-between text-[10px] text-slate-400 mb-1">
                      <span className="font-semibold text-amber-400">
                        Tốc độ quét an toàn: {speedPercent}% ({maxLinearSpeed.toFixed(2)} m/s)
                      </span>
                      <span>Max an toàn: 50%</span>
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
                      className="w-full h-1.5 bg-slate-700 rounded-lg appearance-none cursor-pointer accent-amber-500"
                    />
                    <p className="mt-1 text-[9px] text-slate-400 italic">
                      * Giảm tốc độ giúp RPLiDAR A1M8 (5.5Hz) quét đủ mật độ điểm, chống trượt bánh và chống méo bản đồ.
                    </p>
                  </div>            </div>
              )}

            </PhysicalMapPopup>
          );
        })}

        {/* Thanh icon: luon hien; bam icon de bat/tat popup tuong ung */}
        <nav
          data-physical-map-sidebar
          aria-label="Bảng điều khiển bản đồ"
          className="w-12 shrink-0 bg-[#E9E5DC] border-l border-[#BFBFBD] flex flex-col items-center gap-1 py-2 overflow-y-auto [&>button]:shrink-0 [&>div]:shrink-0"
        >
          <button
            type="button"
            onClick={() => handlePanelRail(null)}
            title={openSections.length > 0 ? 'Đóng tất cả popup' : 'Mở popup điều khiển'}
            aria-label={openSections.length > 0 ? 'Đóng tất cả popup' : 'Mở popup điều khiển'}
            aria-haspopup="dialog"
            aria-expanded={openSections.length > 0}
            className="w-9 h-9 rounded-lg flex items-center justify-center text-[#8C8C8C] hover:text-[#262626] hover:bg-[#BFBFBD] cursor-pointer transition-colors"
          >
            {openSections.length > 0 ? <PanelRightClose className="w-5 h-5" /> : <PanelRightOpen className="w-5 h-5" />}
          </button>
          <div className="w-7 h-px bg-[#BFBFBD] my-1" />
          {PANEL_SECTIONS.map(({ key, label }) => {
            const Icon = PANEL_ICONS[key];
            const active = openSections.includes(key);
            const count = key === 'WAYPOINTS' ? endpoints.length : key === 'ZONES' ? zones.length : null;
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
                className={`w-9 h-9 rounded-lg flex items-center justify-center border cursor-pointer transition-colors ${active
                  ? 'bg-[#262626] text-white border-[#262626]'
                  : 'bg-transparent text-[#8C8C8C] border-[#BFBFBD] hover:bg-[#BFBFBD] hover:text-[#262626]'
                  }`}
              >
                <Icon className="w-[18px] h-[18px]" />
              </button>
            );
          })}
          <div className="w-7 h-px bg-[#BFBFBD] my-1" />
          <button
            type="button"
            onClick={() => handlePanelRail('ADD')}
            title="Thêm vùng hoặc điểm mốc"
            aria-label="Thêm vùng hoặc điểm mốc"
            aria-haspopup="dialog"
            aria-expanded={openSections.includes('ADD')}
            className={`w-9 h-9 rounded-lg flex items-center justify-center border transition-colors cursor-pointer ${openSections.includes('ADD') ? 'bg-[#262626] text-white border-[#262626]' : 'bg-transparent text-[#8C8C8C] border-[#BFBFBD] hover:text-[#262626] hover:bg-[#BFBFBD]'
              }`}
          >
            <Plus className="w-[18px] h-[18px]" />
          </button>
          {mapActions.map(({ key, Icon, label, active }) => (
            <button
              key={key}
              type="button"
              onClick={() => handlePanelRail(key)}
              title={label}
              aria-label={label}
              aria-haspopup="dialog"
              aria-expanded={openSections.includes(key)}
              className={`w-9 h-9 rounded-lg flex items-center justify-center border transition-colors cursor-pointer ${active ? 'bg-[#262626] text-white border-[#262626]' : 'bg-transparent text-[#8C8C8C] border-[#BFBFBD] hover:text-[#262626] hover:bg-[#BFBFBD]'
                }`}
            >
              <Icon className="w-[18px] h-[18px]" />
            </button>
          ))}
        </nav>
      </div>
    </div>
  );
};
