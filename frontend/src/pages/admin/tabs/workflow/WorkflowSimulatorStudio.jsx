import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { WorkflowLaunchDialog } from '../WorkflowPreflight';
import {
  isPolygonZone,
  translateZone,
  zoneFromVertices,
  polygonValidationError,
  removeZoneVertex,
  insertZoneVertex,
  polygonEdgeAtPoint,
  MAX_ZONE_VERTICES,
  endpointZoneViolation,
  zoneEndpointConflict,
  zoneCorners,
  zoneBounds,
  resizeZoneFromCorner,
} from '../physicalMapZones';
import {
  Play,
  Pause,
  SkipForward,
  RotateCcw,
  Square,
  Send,
  Navigation,
  Edit3,
  Check,
  Layers,
  Gauge,
  Ban,
  AlertTriangle,
  X,
  Move,
  Trash2,
  ChevronDown,
  ListOrdered,
  Megaphone,
  ZoomIn,
  ZoomOut,
  Maximize2,
  MinusCircle,
  PlusCircle,
} from 'lucide-react';
import { useSpeechSynthesis } from '../../../../hooks/useSpeechSynthesis';
import { workflowSpeechLanguage, workflowSpeechRate, workflowStepSpeech } from '../../../../utils/workflowSpeech';
import { useRobotControlText } from '../../../../context/RobotControlLanguage';
import { LobbyFloorPlan } from './LobbyFloorPlan';
import { LOBBY_HEIGHT, LOBBY_PADDING, LOBBY_SVG_HEIGHT, LOBBY_SVG_WIDTH, LOBBY_WIDTH } from './simulatorLobbyLayout';
import {
  RosbridgeClient,
  ROS_TOPICS,
  ROS_MSG_TYPES,
  quaternionToYaw,
  createZoneSyncMsg,
  createWaypointSyncMsg,
  getRosbridgeUrl,
} from '../../../../services/rosbridgeService';
import {
  fetchWorkflows,
  saveWorkflow,
  executeWorkflow,
  fetchZones,
  saveZone,
  deleteZone,
  fetchWaypoints,
  SIMULATOR_MAP_ID,
  saveWaypoint,
  deleteWaypoint,
} from '../../../../services/workflowApi';
import {
  OTTO_ENDPOINT_TEMPLATES,
  getEndpointTemplateInfo,
} from '../studio/studioConstants';
import {
  ROBOT_INITIAL_POSE,
  STANDARD_LOBBY_WAYPOINTS,
  meterToSvg,
  svgToMeter,
  getStepActionDetail,
  SIMULATOR_HOTEL_ZONES,
  isPointInSimulatorZone,
  getActiveSimulatorZone,
  zoneToSvgRect,
  validateWorkflowStepZone,
  resolveMoveTarget,
  resolveSimulatorWaypoint,
  simulatorParkingPose,
  simulatorStartPose,
} from './workflowSimulatorUtils';
import { guestRequestPhase, hasFollowUpConfirmationStep } from '../../../../utils/workflowGuestRequest';
import { WorkflowGuestRequestPanel } from './WorkflowGuestRequestPanel';
import { useLanguage } from '../../../../context/LanguageContext';
import { isLegacyWorkflowTemplate, workflowName, workflowStepLabel } from '../../../../utils/workflowExecution';
import { KioskChoicePrompt } from './KioskChoicePrompt';
import { OUTCOME, findBrokenFlowLinks, getChoiceTimeoutSec, resolveNextStepIndex } from '../../../../utils/workflowFlow';
import {
  findChargeRoutine,
} from '../../../../utils/batteryPolicy';
import { useWorkflowZoomPan } from './useWorkflowZoomPan';
import { useSimulatedGuest } from './useSimulatedGuest';
import { SimulatorGuestControls, SimulatorGuestMarker } from './SimulatorGuest';
import { useGuestScenarioPlayback } from './useGuestScenarioPlayback';
import { SimulatorGuestJourney } from './SimulatorGuestJourney';
import { buildGuestJourneys } from './simulatorGuestJourneys';
import { simulatorRobotStatus } from './workflowSimulatorPresentation';
import { SimulatorMapMode } from './SimulatorMapMode';
import { simulatorGoalViolation, isSimulatorRouteClear, planSimulatorRoute, buildSimulatorMotion, sampleSimulatorMotion } from './simulatorNavigation';

// Kich thuoc ViewBox co so (om sat map 490x315 voi le 3px de anh map to toi da)
const BASE_VB_WIDTH = LOBBY_SVG_WIDTH + 6;
const BASE_VB_HEIGHT = LOBBY_SVG_HEIGHT + 6;
const MAP_SAVE_BUTTON = 'shrink-0 whitespace-nowrap rounded-lg border border-[#9E8055] bg-[#9E8055] px-2.5 py-1 text-xs font-semibold text-white hover:bg-[#86693F] disabled:cursor-not-allowed disabled:border-[#E0D0B4] disabled:bg-stone-100 disabled:text-stone-500';

export const WorkflowSimulatorStudio = ({
  workflows = [],
  guestScenarios,
  initialWorkflowId = null,
  onClose = null,
  onNotify = () => { },
  onWorkflowUpdated = null,
}) => {
  const rc = useRobotControlText();
  const { language } = useLanguage();
  const [guestRequest, setGuestRequest] = useState({});
  // Khoi tao danh sach workflow thuc te tu props (Khong dung fallback seed gia lap)
  const [localWorkflows, setLocalWorkflows] = useState(() =>
    Array.isArray(workflows) && workflows.length > 0 ? workflows : []
  );
  const availableWorkflows = useMemo(() => [
    ...localWorkflows.filter((workflow) => !isLegacyWorkflowTemplate(workflow)),
    ...(guestScenarios || buildGuestJourneys(language)),
  ], [localWorkflows, guestScenarios, language]);

  // Chon workflow dang duoc mo phong
  const [selectedWorkflowId, setSelectedWorkflowId] = useState(() => {
    if (initialWorkflowId) return initialWorkflowId;
    return (Array.isArray(workflows) && workflows[0]?.id) || null;
  });

  // Dong bo workflows thuc te tu props hoac tu dong goi API neu chua co du lieu
  useEffect(() => {
    if (Array.isArray(workflows) && workflows.length > 0) {
      setLocalWorkflows(workflows);
    } else {
      fetchWorkflows()
        .then((data) => {
          if (Array.isArray(data) && data.length > 0) {
            setLocalWorkflows(data);
          }
        })
        .catch(() => { });
    }
  }, [workflows]);

  // Cap nhat selectedWorkflowId ngay lap tuc khi initialWorkflowId hoac localWorkflows thay doi
  useEffect(() => {
    if (initialWorkflowId) {
      setSelectedWorkflowId(initialWorkflowId);
    }
  }, [initialWorkflowId]);

  useEffect(() => {
    setSelectedWorkflowId((id) => availableWorkflows.some((w) => w.id === id) ? id : availableWorkflows[0]?.id);
  }, [availableWorkflows]);

  const activeWorkflow =
    availableWorkflows.find((w) => w.id === selectedWorkflowId) ||
    availableWorkflows[0] ||
    null;
  const steps = activeWorkflow?.steps || [];
  const stepCountLabel = (count) => language === 'VI' ? `${count} bước` : `${count} ${count === 1 ? 'step' : 'steps'}`;
  const isGuestDemo = Boolean(activeWorkflow?.guestDemo);
  const isGuestDemoRef = useRef(isGuestDemo);
  isGuestDemoRef.current = isGuestDemo;

  // Che do chinh sua nhanh diem moc cua buoc MOVE ngay tai sa ban
  const [editingStepIdx, setEditingStepIdx] = useState(null);

  const handleUpdateMoveStepWaypoints = (stepIdx, fromKey, toKey) => {
    const targetWp = resolveSimulatorWaypoint(toKey, endpointsRef.current);
    const fromWp = resolveSimulatorWaypoint(fromKey, endpointsRef.current);
    if (!targetWp || (fromKey !== 'CURRENT' && !fromWp)) return;

    const startPt = fromWp || robotPoseRef.current;
    const goalPt = { x: targetWp.x, y: targetWp.y };
    const pts = !simulatorGoalViolation(goalPt, zonesRef.current, language) &&
      planSimulatorRoute(startPt, goalPt, zonesRef.current);
    if (!pts) {
      onNotify(language === 'VI' ? 'Không có lộ trình khả dụng giữa hai điểm.' : 'No clear route between these endpoints.', 'warning');
      setCurrentPath(null);
      return;
    }

    const toCleanName = targetWp?.name?.split('(')[0]?.trim() || toKey;
    const stepNumber = stepIdx + 1;
    const newTitle = `${stepNumber}. ${rc('Move to {0}', [toCleanName])}`;

    setLocalWorkflows((prevList) => {
      return prevList.map((wf) => {
        if (wf.id !== selectedWorkflowId) return wf;
        const updatedSteps = (wf.steps || []).map((st, i) => {
          if (i !== stepIdx) return st;
          return {
            ...st,
            title: newTitle,
            params: {
              ...(st.params || {}),
              from_waypoint: fromKey,
              from_waypoint_name: fromWp ? fromWp.name : 'Vị trí hiện tại của Robot',
              target_value: toKey,
              target_waypoint_id: toKey,
              waypoint_name: targetWp.name,
              target_x: targetWp.x,
              target_y: targetWp.y,
            },
          };
        });
        return { ...wf, steps: updatedSteps };
      });
    });

    let totalDist = 0;
    for (let i = 0; i < pts.length - 1; i++) {
      totalDist += Math.hypot(pts[i + 1].x - pts[i].x, pts[i + 1].y - pts[i].y);
    }
    setCurrentPath({
      preview: true,
      waypoints: pts,
      label: targetWp.name,
      targetPoint: goalPt,
      totalDistance: totalDist,
    });
    setManualNavLabel(`${rc('Route')} · ${fromKey === 'CURRENT' ? rc('Current position') : (fromWp?.name?.split('(')[0]?.trim() || fromKey)} → ${toCleanName}`);

    // Dong bo luu truc tiep vao Database & cap nhat len Tab Danh Sach
    const currentWf = localWorkflows.find((w) => w.id === selectedWorkflowId);
    if (currentWf) {
      const updatedSteps = (currentWf.steps || []).map((st, i) => {
        if (i !== stepIdx) return st;
        return {
          ...st,
          title: newTitle,
          params: {
            ...(st.params || {}),
            from_waypoint: fromKey,
            from_waypoint_name: fromWp ? fromWp.name : 'Vị trí hiện tại của Robot',
            target_value: toKey,
            target_waypoint_id: toKey,
            waypoint_name: targetWp.name,
            target_x: targetWp.x,
            target_y: targetWp.y,
          },
        };
      });
      const wfToSave = { ...currentWf, steps: updatedSteps };
      saveWorkflow(wfToSave)
        .then((savedWf) => {
          onWorkflowUpdated?.(savedWf || wfToSave);
          onNotify?.(rc('Saved waypoints for step {0}', [stepNumber]), 'success');
        })
        .catch((err) => {
          console.warn('Lỗi tự động lưu kịch bản vào Database:', err);
        });
    }
  };

  // Cap nhat loi quang ba/phat loa khi di chuyen cho buoc MOVE
  const handleUpdateMoveStepBroadcast = (stepIdx, speechText) => {
    setLocalWorkflows((prevList) => {
      return prevList.map((wf) => {
        if (wf.id !== selectedWorkflowId) return wf;
        const updatedSteps = (wf.steps || []).map((st, i) => {
          if (i !== stepIdx) return st;
          return {
            ...st,
            params: {
              ...(st.params || {}),
              broadcast_speech: speechText,
            },
          };
        });
        return { ...wf, steps: updatedSteps };
      });
    });

    const currentWf = localWorkflows.find((w) => w.id === selectedWorkflowId);
    if (currentWf) {
      const updatedSteps = (currentWf.steps || []).map((st, i) => {
        if (i !== stepIdx) return st;
        return {
          ...st,
          params: {
            ...(st.params || {}),
            broadcast_speech: speechText,
          },
        };
      });
      const wfToSave = { ...currentWf, steps: updatedSteps };
      saveWorkflow(wfToSave)
        .then((savedWf) => {
          onWorkflowUpdated?.(savedWf || wfToSave);
        })
        .catch((err) => {
          console.warn('Lỗi lưu lời phát loa vào Database:', err);
        });
    }
  };

  // Trang thai thuc thi
  const [currentStepIndex, setCurrentStepIndex] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const [stepProgress, setStepProgress] = useState(0);
  // Tang moi lan vao buoc de buoc nhay ve chinh no van chay lai; cac buoc da chay that su (co re nhanh)
  const [stepRun, setStepRun] = useState(0);
  const [visitedSteps, setVisitedSteps] = useState(() => new Set());
  const [simGuestPresent, setSimGuestPresent] = useState(false);
  const [guestRunId, setGuestRunId] = useState(0);
  const promotionProgressRef = useRef({ key: null, percent: 0 });

  // Duong di hien tai cua robot: { waypoints: [{x, y}], label: string }
  const [currentPath, setCurrentPath] = useState(null);

  // The saved parking point is applied once the simulator map loads.
  const [robotPose, setRobotPose] = useState(ROBOT_INITIAL_POSE);
  const [manualNavLabel, setManualNavLabel] = useState(null);
  const [isRosConnected, setIsRosConnected] = useState(false);
  const [interactionMode, setInteractionMode] = useState('CONTROL');
  const interactionModeRef = useRef(interactionMode);
  interactionModeRef.current = interactionMode;
  const [mapLoadStatus, setMapLoadStatus] = useState('loading');
  const isMapEditing = mapLoadStatus === 'saved' && interactionMode === 'EDIT' && !isPlaying && (!currentPath || currentPath.preview);
  const [linearSpeed, setLinearSpeed] = useState(0);
  const navigationContextRef = useRef({ language, mapLoadStatus });
  navigationContextRef.current = { language, mapLoadStatus };

  // Quan ly 3 Vung Chuc Nang: Keep-Out, Speed Zone, No-Stop
  const [zones, setZones] = useState([]);
  const [showZones, setShowZones] = useState(true);
  const [selectedZone, setSelectedZone] = useState(null);
  const [zoneAlert, setZoneAlert] = useState(null);

  // Zone feedback stays on the map instead of also opening the parent toast.
  useEffect(() => {
    if (!zoneAlert) return;
    const timeout = window.setTimeout(() => setZoneAlert(null), 3500);
    return () => window.clearTimeout(timeout);
  }, [zoneAlert]);

  const svgRef = useRef(null);
  const {
    zoomScale,
    setZoomScale,
    panOffset,
    setPanOffset,
    isPanning,
    setIsPanning,
    panStartRef,
    handleZoomIn,
    handleZoomOut,
    handleResetZoom,
    handleWheelZoom,
    getSvgPointFromClient,
    currentVbWidth,
    currentVbHeight,
    currentVbX,
    currentVbY,
    viewBoxString: dynamicViewBox,
  } = useWorkflowZoomPan({
    baseWidth: BASE_VB_WIDTH,
    baseHeight: BASE_VB_HEIGHT,
    centerX: 280,
    centerY: 192.5,
    svgRef,
  });

  // Che do keo tha va thay doi kich thuoc Vung tren sa ban map
  const [isZoneEditMode, setIsZoneEditMode] = useState(false);
  const [dragState, setDragState] = useState(null);
  const savedZonesRef = useRef([]);
  const mapWriteRef = useRef(false);
  const pendingZones = useMemo(() => zones.filter((zone) => {
    const saved = savedZonesRef.current.find((item) => item.id === zone.id);
    return JSON.stringify(saved) !== JSON.stringify(zone);
  }), [zones]);
  const hasUnsavedZones = pendingZones.length > 0;
  const [isSavingZones, setIsSavingZones] = useState(false);
  const [isZoneMenuOpen, setIsZoneMenuOpen] = useState(false);
  const wasDraggingRef = useRef(false);

  // Polygon draw mode (giong AdminPhysicalMapTab)
  const [zoneDrawType, setZoneDrawType] = useState(null); // null | 'KEEP_OUT' | 'SPEED_ZONE' | 'NO_STOP'
  const [zoneDrawShape, setZoneDrawShape] = useState('rectangle'); // 'rectangle' | 'polygon'
  const [zoneDraft, setZoneDraft] = useState(null); // { type, vertices: [{x,y}], cursor: {x,y} } hoac { type, a, b }
  const [selectedZoneVertex, setSelectedZoneVertex] = useState(null); // index dinh polygon dang chon
  const [zoneEdgeHover, setZoneEdgeHover] = useState(null); // { zoneId, edgeIndex, point: {x,y} }

  useEffect(() => {
    setSelectedZoneVertex(null);
    setZoneEdgeHover(null);
  }, [selectedZone?.id]);

  // Dropdown menu Workflow, Ban do, Tien trinh kịch bản & Menu Tuy chon mo phong
  const [isWorkflowMenuOpen, setIsWorkflowMenuOpen] = useState(false);
  const [isMapMenuOpen, setIsMapMenuOpen] = useState(false);
  const [mapMenuTab, setMapMenuTab] = useState('ZONES'); // 'ZONES' | 'ENDPOINTS'
  const [isStepsMenuOpen, setIsStepsMenuOpen] = useState(false);
  const workflowMenuRef = useRef(null);
  const mapMenuRef = useRef(null);
  const stepsMenuRef = useRef(null);

  // Tu dong dong Dropdown khi click ben ngoai
  useEffect(() => {
    const handleClickOutside = (event) => {
      if (workflowMenuRef.current && !workflowMenuRef.current.contains(event.target)) {
        setIsWorkflowMenuOpen(false);
      }
      if (mapMenuRef.current && !mapMenuRef.current.contains(event.target)) {
        setIsMapMenuOpen(false);
      }
      if (stepsMenuRef.current && !stepsMenuRef.current.contains(event.target)) {
        setIsStepsMenuOpen(false);
      }
    };
    document.addEventListener('pointerdown', handleClickOutside);
    return () => {
      document.removeEventListener('pointerdown', handleClickOutside);
    };
  }, []);

  // Them Vung moi tren sa ban (Add Zone)
  const handleAddZone = (type) => {
    if (!isMapEditing || mapWriteRef.current) return;
    setIsZoneMenuOpen(false);
    setIsMapMenuOpen(false);
    const count = zones.filter((z) => z.type === type).length + 1;
    let name = '';
    let speedLimit = null;
    let width = 2.0;
    let height = 2.0;

    const slot = zones.length % 4;
    const initialX = Number((3.5 + slot * 0.8).toFixed(2));
    const initialY = Number((3.0 + (slot % 2 === 0 ? 0.4 : -0.4)).toFixed(2));

    if (type === 'KEEP_OUT') {
      name = `Khu Vực Cấm Vào #${count}`;
    } else if (type === 'SPEED_ZONE' || type === 'SLOW_SPEED') {
      name = `Vùng Giới Hạn Tốc Độ #${count}`;
      speedLimit = 0.20;
      width = 2.4;
      height = 2.0;
    } else {
      name = `Khu Vực Cấm Dừng #${count}`;
      width = 1.8;
      height = 1.6;
    }

    const newZone = {
      id: `zone_${Date.now()}`,
      name,
      type,
      x: initialX,
      y: initialY,
      width,
      height,
      speed_limit: speedLimit,
      description: 'Vùng được tạo mới bởi quản trị viên.',
    };

    const conflict = zoneEndpointConflict(newZone, endpointsRef.current);
    if (conflict) { onNotify(conflict.message, 'warning'); return; }
    const updatedZones = [...zones, newZone];
    setZones(updatedZones);
    setSelectedZone(newZone);
    setIsZoneEditMode(true);
    setShowZones(true);


    onNotify(`Đã thêm ${name}. Hãy kéo thân để di chuyển hoặc kéo 4 góc để co giãn.`, 'success');
  };

  // Toggle polygon/rect draw mode (giong AdminPhysicalMapTab.toggleZoneDraw)
  const toggleZoneDraw = (type) => {
    if (!isMapEditing || mapWriteRef.current) return;
    setZoneDraft(null);
    setZoneDrawType((cur) => (cur === type ? null : type));
    setIsMapMenuOpen(false);
  };

  // Hoan thanh polygon zone (khi nguoi dung double-click hoac bam nut Xong)
  const finishPolygon = () => {
    if (!isMapEditing || mapWriteRef.current) return;
    const vertices = zoneDraft?.vertices || [];
    const error = polygonValidationError(vertices);
    if (error) { onNotify(error, 'warning'); return; }
    const count = zones.filter((z) => z.type === zoneDrawType).length + 1;
    const typeLabels = { KEEP_OUT: 'Cấm Vào', SPEED_ZONE: 'Giới Hạn Tốc Độ', NO_STOP: 'Cấm Dừng' };
    const newZone = {
      id: `zone_${Date.now()}`,
      name: `${typeLabels[zoneDrawType] || 'Vùng'} #${count}`,
      type: zoneDrawType,
      speed_limit: zoneDrawType === 'SPEED_ZONE' ? 0.20 : null,
      description: 'Vùng đa giác được vẽ trong Simulator.',
      ...zoneFromVertices(vertices),
      vertices,
    };
    const conflict = zoneEndpointConflict(newZone, endpointsRef.current);
    if (conflict) { onNotify(conflict.message, 'warning'); return; }
    const updatedZones = [...zones, newZone];
    setZones(updatedZones);
    setSelectedZone(newZone);
    setSelectedZoneVertex(null);
    setIsZoneEditMode(true);
    setShowZones(true);
    setZoneDraft(null);
    setZoneDrawType(null);
    onNotify(`Đã tạo vùng đa giác "${newZone.name}".`, 'success');
  };

  // Xoa dinh dang chon cua polygon (Toi thieu 3 dinh)
  const handleDeleteSelectedVertex = () => {
    if (!isMapEditing || mapWriteRef.current) return false;
    if (!isPolygonZone(selectedZone) || selectedZoneVertex === null || !showZones || zoneDrawType) return false;
    const result = removeZoneVertex(selectedZone, selectedZoneVertex);
    if (result.error) {
      onNotify(result.error, 'warning');
      return false;
    }
    const updated = result.zone;
    const conflict = zoneEndpointConflict(updated, endpointsRef.current);
    if (conflict) { onNotify(conflict.message, 'warning'); return false; }
    const nextList = zones.map((z) => (z.id === updated.id ? updated : z));
    setZones(nextList);
    setSelectedZone(updated);
    setSelectedZoneVertex(null);
    onNotify(`Đã xóa đỉnh ${selectedZoneVertex + 1}. Vùng "${updated.name}" còn ${updated.vertices.length} đỉnh.`, 'info');
    return true;
  };
  const deleteZoneVertexRef = useRef(handleDeleteSelectedVertex);
  deleteZoneVertexRef.current = handleDeleteSelectedVertex;

  // Keyboard listener: Esc de huy ve, Delete/Backspace de xoa dinh polygon dang chon
  useEffect(() => {
    const handleKeyDown = (e) => {
      const key = e.key.toLowerCase();
      if (key === 'escape') {
        setSelectedZoneVertex(null);
        setZoneDrawType(null);
        setZoneDraft(null);
        return;
      }
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target?.tagName)) return;
      if (key === 'delete' || key === 'backspace') {
        if (!e.repeat && !e.ctrlKey && !e.metaKey && !e.altKey && !e.target.isContentEditable) {
          if (deleteZoneVertexRef.current?.()) {
            e.preventDefault();
          }
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  // Xoa Vung duoc chon (Delete Zone)
  const handleDeleteZone = async (zoneId) => {
    if (!isMapEditing || mapWriteRef.current) return;
    if (!zoneId) return;
    const target = zones.find((zone) => zone.id === zoneId);
    mapWriteRef.current = true;
    setIsSavingZones(true);
    try {
      if (savedZonesRef.current.some((zone) => zone.id === zoneId)) await deleteZone(zoneId);
      savedZonesRef.current = savedZonesRef.current.filter((zone) => zone.id !== zoneId);
      setZones((current) => current.filter((zone) => zone.id !== zoneId));
      setSelectedZone(null);
      publishSavedZones();
      onNotify(`Đã xóa vùng "${target?.name || zoneId}" khỏi bản đồ.`, 'info');
    } catch (error) {
      onNotify(error.message, 'warning');
    } finally {
      mapWriteRef.current = false;
      setIsSavingZones(false);
    }
  };

  // Cap nhat thuoc tinh cua Vung dang chon (Edit Zone attributes)
  const handleUpdateSelectedZone = (field, value) => {
    if (!isMapEditing || mapWriteRef.current) return;
    if (!selectedZone) return;
    const updated = { ...selectedZone, [field]: value };
    if (field === 'type') {
      const conflict = zoneEndpointConflict(updated, endpointsRef.current);
      if (conflict) { onNotify(conflict.message, 'warning'); return; }
    }
    setSelectedZone(updated);
    setZones((prev) => prev.map((z) => (z.id === selectedZone.id ? updated : z)));
  };

  // Luu cau hinh 3 Vung Chuc Nang vao CSDL va phat len topic ROS 2
  const handleSaveZones = async () => {
    if (!isMapEditing || mapWriteRef.current) return;
    for (const zone of pendingZones) {
      const error = getZonePlacementError(zone) ||
        (!zone.name?.trim() && (language === 'VI' ? 'Vui lòng nhập tên vùng.' : 'Enter a zone name.'));
      if (error) { onNotify(error, 'warning'); return; }
    }
    if (!pendingZones.length) return;
    mapWriteRef.current = true;
    setIsSavingZones(true);
    try {
      for (const zone of pendingZones) await persistZone(zone);
      onNotify(language === 'VI' ? 'Đã lưu vùng.' : 'Zones saved.', 'success');
    } catch (error) {
      onNotify(language === 'VI' ? `Chưa lưu được vùng: ${error.message}` : `Zones were not saved: ${error.message}`, 'warning');
    } finally {
      mapWriteRef.current = false;
      setIsSavingZones(false);
    }
  };

  // Khoi phuc vi tri 3 Vung Chuc Nang ve mac dinh
  const handleResetDefaultZones = () => {
    if (!isMapEditing || mapWriteRef.current) return;
    const defaults = new Map(zones.map((zone) => [zone.id, zone]));
    for (const zone of SIMULATOR_HOTEL_ZONES) defaults.set(zone.id, zone);
    setZones([...defaults.values()]);
    setSelectedZone(null);
    onNotify(language === 'VI' ? 'Đã khôi phục vùng mặc định của sảnh mới.' : 'Restored the default zones for the new lobby.', 'info');
  };

  // ========================================================
  // QUAN LY ENDPOINTS (3 LOAI CHUAN: WAYPOINT, CHARGER, PARK)
  // ========================================================
  const [endpoints, setEndpoints] = useState([]);
  const endpointsRef = useRef(endpoints);
  endpointsRef.current = endpoints;

  const [selectedEndpoint, setSelectedEndpoint] = useState(null);
  const [hoveredEndpointId, setHoveredEndpointId] = useState(null);
  const [isEndpointEditMode, setIsEndpointEditMode] = useState(false);
  const [dragEndpointState, setDragEndpointState] = useState(null);
  const [isEndpointMenuOpen, setIsEndpointMenuOpen] = useState(false);
  const [dirtyEndpointIds, setDirtyEndpointIds] = useState(new Set());
  const hasUnsavedEndpoints = dirtyEndpointIds.size > 0;
  const [isSavingEndpoints, setIsSavingEndpoints] = useState(false);
  const savedEndpointsRef = useRef([]);
  const isSavingMap = isSavingZones || isSavingEndpoints;
  const hasMapEdits = hasUnsavedZones || hasUnsavedEndpoints;

  useEffect(() => {
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 8000);
    let active = true;
    Promise.allSettled([
      fetchWaypoints(SIMULATOR_MAP_ID, controller.signal),
      fetchZones(SIMULATOR_MAP_ID, controller.signal),
    ]).then(([points, areas]) => {
      window.clearTimeout(timeout);
      if (!active) return;
      const hasPoints = points.status === 'fulfilled' && Array.isArray(points.value);
      const hasZones = areas.status === 'fulfilled' && Array.isArray(areas.value);
      savedEndpointsRef.current = hasPoints ? points.value : STANDARD_LOBBY_WAYPOINTS;
      savedZonesRef.current = hasZones ? areas.value : SIMULATOR_HOTEL_ZONES;
      setEndpoints(savedEndpointsRef.current);
      setZones(savedZonesRef.current);
      setMapLoadStatus(hasPoints && hasZones ? 'saved' : 'offline');
    });
    return () => {
      active = false;
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, []);

  useEffect(() => {
    if (mapLoadStatus !== 'saved' || !isRosConnected) return;
    rosClientRef.current?.publish('/simulator/hotel_waypoints', 'std_msgs/String', createWaypointSyncMsg(savedEndpointsRef.current));
    rosClientRef.current?.publish('/simulator/hotel_zones', 'std_msgs/String', createZoneSyncMsg(savedZonesRef.current));
  }, [mapLoadStatus, isRosConnected]);

  // Them Endpoint moi (Add Endpoint)
  const handleAddEndpoint = (type = 'WAYPOINT', customCoords = null) => {
    if (!isMapEditing || mapWriteRef.current) return;
    setIsEndpointMenuOpen(false);
    setIsMapMenuOpen(false);
    const count = endpoints.filter((e) => (e.type || 'WAYPOINT') === type).length + 1;
    const typeInfo = getEndpointTemplateInfo(type);
    const defaultName =
      type === 'CHARGER'
        ? `Trạm Sạc #${count}`
        : type === 'PARK'
          ? `Điểm Chờ #${count}`
          : `Điểm Mốc #${count}`;

    const x = customCoords ? Number(customCoords.x.toFixed(2)) : Number(Math.min(18.5, Math.max(1.0, robotPose.x + 0.8)).toFixed(2));
    const y = customCoords ? Number(customCoords.y.toFixed(2)) : Number(Math.min(11.5, Math.max(1.0, robotPose.y + 0.5)).toFixed(2));

    const newEndpoint = {
      id: `wp-${Date.now().toString(36)}`,
      name: defaultName,
      type,
      x,
      y,
      yaw: 0,
      floor: 'Sảnh Tầng 1',
      description: typeInfo.description,
      map_id: SIMULATOR_MAP_ID,
    };

    const placementError = getEndpointPlacementError(newEndpoint, zones);
    if (placementError) { onNotify(placementError, 'warning'); return; }

    setEndpoints((prev) => [...prev, newEndpoint]);
    setSelectedEndpoint(newEndpoint);
    setSelectedZone(null);
    setIsEndpointEditMode(true);
    setDirtyEndpointIds((ids) => new Set(ids).add(newEndpoint.id));
  };

  // Cap nhat thong tin Endpoint (ten, loai)
  const handleUpdateSelectedEndpoint = (field, value) => {
    if (!isMapEditing || mapWriteRef.current || !selectedEndpoint) return;
    const updated = { ...selectedEndpoint, [field]: value };
    setSelectedEndpoint(updated);
    const nextEndpoints = endpoints.map((e) => (e.id === updated.id ? updated : e));
    setEndpoints(nextEndpoints);
    setDirtyEndpointIds((ids) => new Set(ids).add(updated.id));
  };

  const publishSavedZones = () => {
    if (isRosConnectedRef.current) {
      rosClientRef.current.publish('/simulator/hotel_zones', 'std_msgs/String', createZoneSyncMsg(savedZonesRef.current));
    }
  };

  const persistZone = async (zone) => {
    const saved = await saveZone({ ...zone, name: zone.name.trim(), map_id: SIMULATOR_MAP_ID });
    const next = new Map(savedZonesRef.current.map((item) => [item.id, item]));
    next.set(saved.id, saved);
    savedZonesRef.current = [...next.values()];
    setZones((items) => items.map((item) => item === zone ? saved : item));
    setSelectedZone((item) => item?.id === zone.id ? saved : item);
    publishSavedZones();
  };

  const publishSavedEndpoints = () => {
    if (isRosConnectedRef.current) {
      rosClientRef.current.publish('/simulator/hotel_waypoints', 'std_msgs/String', createWaypointSyncMsg(savedEndpointsRef.current));
    }
  };

  const getZonePlacementError = (zone) => {
    const bounds = zoneBounds(zone);
    const outside = bounds.minX < 0 || bounds.maxX > LOBBY_WIDTH || bounds.minY < 0 || bounds.maxY > LOBBY_HEIGHT;
    return (outside && (language === 'VI' ? 'Vùng phải nằm trong sảnh.' : 'Keep the zone inside the lobby.')) ||
      (isPolygonZone(zone) && polygonValidationError(zone.vertices)) ||
      zoneEndpointConflict(zone, savedEndpointsRef.current)?.message;
  };

  const getEndpointPlacementError = (point, mapZones) => endpointZoneViolation(point, mapZones) ||
    (!isSimulatorRouteClear([point], mapZones) && (language === 'VI'
      ? 'Chọn vị trí cách tường và vật cản ít nhất 20 cm.'
      : 'Place the waypoint at least 20 cm from walls and obstacles.'));

  const handleSaveEndpoints = async (updates) => {
    if (!isMapEditing || mapWriteRef.current) return false;
    if (!updates.length) return true;
    mapWriteRef.current = true;
    setIsSavingEndpoints(true);
    const savedUpdates = new Map();
    try {
      for (const endpoint of updates) {
        if (!endpoint.name?.trim()) throw new Error(language === 'VI' ? 'Vui lòng nhập tên điểm.' : 'Enter a waypoint name.');
        const placementError = getEndpointPlacementError(endpoint, savedZonesRef.current);
        if (placementError) throw new Error(placementError);
        const saved = await saveWaypoint({ ...endpoint, name: endpoint.name.trim(), map_id: SIMULATOR_MAP_ID });
        savedUpdates.set(saved.id, saved);
      }
      onNotify(language === 'VI' ? 'Đã lưu điểm mốc.' : 'Waypoints saved.', 'success');
      return true;
    } catch (err) {
      onNotify(language === 'VI' ? `Chưa lưu được điểm: ${err.message}` : `Waypoint not saved: ${err.message}`, 'warning');
      return false;
    } finally {
      if (savedUpdates.size) {
        const savedById = new Map(savedEndpointsRef.current.map((point) => [point.id, point]));
        for (const [id, point] of savedUpdates) savedById.set(id, point);
        savedEndpointsRef.current = [...savedById.values()];
        setEndpoints((points) => points.map((point) => savedUpdates.get(point.id) || point));
        setSelectedEndpoint((point) => savedUpdates.get(point?.id) || point);
        setDirtyEndpointIds((ids) => new Set([...ids].filter((id) => !savedUpdates.has(id))));
        publishSavedEndpoints();
      }
      mapWriteRef.current = false;
      setIsSavingEndpoints(false);
    }
  };

  const handleDeleteEndpoint = async (endpointId) => {
    if (!isMapEditing || mapWriteRef.current) return;
    mapWriteRef.current = true;
    setIsSavingEndpoints(true);
    try {
      if (savedEndpointsRef.current.some((point) => point.id === endpointId)) await deleteWaypoint(endpointId);
      savedEndpointsRef.current = savedEndpointsRef.current.filter((point) => point.id !== endpointId);
      setEndpoints((points) => points.filter((point) => point.id !== endpointId));
      setDirtyEndpointIds((ids) => new Set([...ids].filter((id) => id !== endpointId)));
      setSelectedEndpoint(null);
      setIsEndpointEditMode(false);
      publishSavedEndpoints();
    } catch (error) {
      onNotify(language === 'VI' ? `Chưa xóa được điểm: ${error.message}` : `Waypoint not deleted: ${error.message}`, 'warning');
    } finally {
      mapWriteRef.current = false;
      setIsSavingEndpoints(false);
    }
  };

  const handleResetDefaultEndpoints = () => {
    if (!isMapEditing || mapWriteRef.current) return;
    const defaults = STANDARD_LOBBY_WAYPOINTS.filter((point) => !getEndpointPlacementError(point, zonesRef.current));
    const points = new Map(endpoints.map((point) => [point.id, point]));
    for (const point of defaults) points.set(point.id, point);
    setEndpoints([...points.values()]);
    setSelectedEndpoint(null);
    setDirtyEndpointIds((ids) => new Set([...ids, ...defaults.map((point) => point.id)]));
  };

  const saveDirtyEndpoints = () => handleSaveEndpoints(endpoints.filter((point) => dirtyEndpointIds.has(point.id)));

  const handleDiscardMapEdits = () => {
    if (mapWriteRef.current || dragState || dragEndpointState) return;
    setZones(savedZonesRef.current);
    setEndpoints(savedEndpointsRef.current);
    setDirtyEndpointIds(new Set());
    setSelectedZone(null);
    setSelectedEndpoint(null);
    setSelectedZoneVertex(null);
    setZoneEdgeHover(null);
    setZoneDraft(null);
    setZoneDrawType(null);
    setIsZoneEditMode(false);
    setIsEndpointEditMode(false);
    setZoneAlert(null);
  };

  // PointerDown de keo tha Endpoint tren SVG Map
  const handleEndpointPointerDown = (e, ep) => {
    if (!isMapEditing || mapWriteRef.current || zoneDrawType || e.shiftKey) return;
    if (e.button !== 0) return;
    e.stopPropagation();
    setSelectedEndpoint(ep);
    setSelectedZone(null);
    setIsEndpointEditMode(true);
    wasDraggingRef.current = false;
    setDragEndpointState({
      endpointId: ep.id,
      pointerId: e.pointerId,
      startClientX: e.clientX,
      startClientY: e.clientY,
      initialEndpoint: { ...ep },
    });
  };

  // Bat dau keo tha di chuyen hoac co gian kich thuoc Vung
  const handleZonePointerDown = (e, zone, type = 'MOVE') => {
    if (!isMapEditing || mapWriteRef.current || e.shiftKey) return;
    if (e.button !== 0) return;
    if (zoneDrawType) return;
    e.stopPropagation();
    e.preventDefault();
    setSelectedZone(zone);
    setSelectedEndpoint(null);
    setIsZoneEditMode(true);
    wasDraggingRef.current = false;
    setDragState({
      type,
      zoneId: zone.id,
      pointerId: e.pointerId,
      startClientX: e.clientX,
      startClientY: e.clientY,
      initialZone: { ...zone },
    });
  };

  // Tinh toan toa do keo tha thoi gian thuc tren he toa do met ROS
  const handleSvgPointerMove = (e) => {
    // Xu ly Pan ban do khi dang giu chuot giua hoac giu phim Space
    if (isPanning) {
      const dx = e.clientX - panStartRef.current.x;
      const dy = e.clientY - panStartRef.current.y;
      const svgRect = svgRef.current?.getBoundingClientRect();
      const scaleX = (BASE_VB_WIDTH / zoomScale) / (svgRect?.width || 1);
      const scaleY = (BASE_VB_HEIGHT / zoomScale) / (svgRect?.height || 1);
      setPanOffset({
        x: panStartRef.current.initialPan.x + dx * scaleX,
        y: panStartRef.current.initialPan.y + dy * scaleY,
      });
      return;
    }

    // Cap nhat cursor cho polygon draw preview
    if (!isMapEditing) return;
    if (zoneDrawType && zoneDrawShape === 'polygon' && zoneDraft?.vertices) {
      const pt = getSvgPointFromClient(e.clientX, e.clientY);
      const p = svgToMeter(pt.x, pt.y);
      setZoneDraft((prev) => prev ? { ...prev, cursor: p } : prev);
      return;
    }

    // Kiem tra edge hover tren Polygon Zone dang chon (khi khong keo tha) de them dinh moi
    if (!dragState && !dragEndpointState && showZones && isPolygonZone(selectedZone) && !zoneDrawType) {
      const pt = getSvgPointFromClient(e.clientX, e.clientY);
      const points = selectedZone.vertices.map((p) => meterToSvg(p.x, p.y));
      const nearVertex = points.some((p) => Math.hypot(pt.x - p.x, pt.y - p.y) <= 10);
      if (!nearVertex && selectedZone.vertices.length < MAX_ZONE_VERTICES) {
        const edge = polygonEdgeAtPoint(points, pt, 8);
        if (edge) {
          const meterPoint = svgToMeter(edge.point.x, edge.point.y);
          setZoneEdgeHover({
            zoneId: selectedZone.id,
            edgeIndex: edge.edgeIndex,
            point: meterPoint,
            svgPoint: edge.point,
          });
        } else {
          setZoneEdgeHover(null);
        }
      } else {
        setZoneEdgeHover(null);
      }
    }

    if ((!dragState && !dragEndpointState) || !svgRef.current) return;

    // QUAN TRỌNG: Neu chuot KHONG con duoc de nhan (e.buttons === 0), lap tuc huy trang thai keo tha
    if (e.buttons !== undefined && (e.buttons & 1) === 0) {
      handleSvgPointerUp(e);
      return;
    }

    const activeStartClientX = dragState ? dragState.startClientX : dragEndpointState.startClientX;
    const activeStartClientY = dragState ? dragState.startClientY : dragEndpointState.startClientY;

    const deltaClientX = e.clientX - activeStartClientX;
    const deltaClientY = e.clientY - activeStartClientY;
    const moveDist = Math.hypot(deltaClientX, deltaClientY);

    // Nguong phan biet click va drag (4px): Neu chi bam click ma khong re chuot thi khong bat drag
    if (moveDist < 4) return;
    if (!wasDraggingRef.current) {
      wasDraggingRef.current = true;
      try {
        const pId = dragState?.pointerId || dragEndpointState?.pointerId || e.pointerId;
        if (svgRef.current?.setPointerCapture && pId) {
          svgRef.current.setPointerCapture(pId);
        }
      } catch {
        // Ignore fallback
      }
    }

    const svgRect = svgRef.current.getBoundingClientRect();
    if (!svgRect.width || !svgRect.height) return;

    const scaleX = (BASE_VB_WIDTH / zoomScale) / svgRect.width;
    const scaleY = (BASE_VB_HEIGHT / zoomScale) / svgRect.height;

    const deltaSvgX = deltaClientX * scaleX;
    const deltaSvgY = deltaClientY * scaleY;

    // Dong bo ti le 1:1 voi Gazebo: PPM = 90 px/m cho ca X va Y
    const deltaMeterX = deltaSvgX / 25.0;
    const deltaMeterY = -deltaSvgY / 25.0;

    // 1. KEO THA ENDPOINT
    if (dragEndpointState) {
      const initEp = dragEndpointState.initialEndpoint;
      const rawX = initEp.x + deltaMeterX;
      const rawY = initEp.y + deltaMeterY;
      const clampedX = Number(Math.max(0.5, Math.min(19.1, rawX)).toFixed(2));
      const clampedY = Number(Math.max(0.5, Math.min(12.1, rawY)).toFixed(2));

      const updatedEndpoints = endpointsRef.current.map((ep) =>
        ep.id === dragEndpointState.endpointId ? { ...ep, x: clampedX, y: clampedY } : ep
      );
      endpointsRef.current = updatedEndpoints;

      setEndpoints(updatedEndpoints);
      setSelectedEndpoint((prev) =>
        prev && prev.id === dragEndpointState.endpointId
          ? { ...prev, x: clampedX, y: clampedY }
          : prev
      );
      return;
    }

    // 2. KEO THA DINH POLYGON (ZONE_VERTEX)
    if (dragState.type === 'ZONE_VERTEX') {
      const pt = getSvgPointFromClient(e.clientX, e.clientY);
      const meterPt = svgToMeter(pt.x, pt.y);
      const clampedX = Number(Math.max(0.2, Math.min(19.4, meterPt.x)).toFixed(2));
      const clampedY = Number(Math.max(0.2, Math.min(12.4, meterPt.y)).toFixed(2));
      const initZ = dragState.initialZone;
      const vertices = initZ.vertices.map((p, idx) =>
        idx === dragState.vertex ? { x: clampedX, y: clampedY } : p
      );
      const updated = { ...initZ, ...zoneFromVertices(vertices), vertices };
      zonesRef.current = zonesRef.current.map((z) => (z.id === dragState.zoneId ? updated : z));
      setZones(zonesRef.current);
      setSelectedZone(updated);
      return;
    }

    const initZone = dragState.initialZone;
    if (isPolygonZone(initZone) && dragState.type !== 'MOVE') return;

    if (dragState.type === 'MOVE') {
      const halfW = (Number(initZone.width) || 2.0) / 2;
      const halfH = (Number(initZone.height) || 2.0) / 2;

      const rawX = initZone.x + deltaMeterX;
      const rawY = initZone.y + deltaMeterY;
      const clampedX = Number(Math.max(halfW, Math.min(19.60 - halfW, rawX)).toFixed(2));
      const clampedY = Number(Math.max(halfH, Math.min(12.60 - halfH, rawY)).toFixed(2));

      const updated = translateZone(initZone, clampedX - initZone.x, clampedY - initZone.y);
      const updatedZones = zonesRef.current.map((z) => z.id === dragState.zoneId ? updated : z);
      zonesRef.current = updatedZones;
      setZones(updatedZones);
      setSelectedZone(updated);
    } else {
      const pt = getSvgPointFromClient(e.clientX, e.clientY);
      const updated = { ...initZone, ...resizeZoneFromCorner(initZone,
        dragState.type.replace('RESIZE_', '').toLowerCase(), svgToMeter(pt.x, pt.y), 0.6) };
      const updatedZones = zonesRef.current.map((z) => z.id === dragState.zoneId ? updated : z);
      zonesRef.current = updatedZones;
      setZones(updatedZones);
      setSelectedZone(updated);
    }
  };

  // Ket thuc keo tha
  const handleSvgPointerUp = (e) => {
    if (isPanning) {
      setIsPanning(false);
    }
    if (!dragState && !dragEndpointState) return;
    try {
      const pId = dragState?.pointerId || dragEndpointState?.pointerId || e.pointerId;
      if (svgRef.current?.releasePointerCapture && pId) {
        svgRef.current.releasePointerCapture(pId);
      }
      if (pId) {
        e.currentTarget?.releasePointerCapture?.(pId);
      }
    } catch {
      // Ignore
    }

    if (dragEndpointState) {
      const curEp = endpointsRef.current.find((ep) => ep.id === dragEndpointState.endpointId);
      const placementError = curEp && getEndpointPlacementError(curEp, zonesRef.current);
      if (placementError && wasDraggingRef.current) {
        const restored = endpointsRef.current.map((ep) => ep.id === curEp.id ? dragEndpointState.initialEndpoint : ep);
        endpointsRef.current = restored;
        setEndpoints(restored);
        setSelectedEndpoint(dragEndpointState.initialEndpoint);
        onNotify(placementError, 'warning');
      } else if (curEp && wasDraggingRef.current) {
        setDirtyEndpointIds((ids) => new Set(ids).add(curEp.id));
      }
      setDragEndpointState(null);
    }

    if (dragState) {
      const curZone = zonesRef.current.find((z) => z.id === dragState.zoneId);
      const zoneError = curZone && getZonePlacementError(curZone);
      if (zoneError && wasDraggingRef.current) {
        const restored = zonesRef.current.map((z) => z.id === curZone.id ? dragState.initialZone : z);
        zonesRef.current = restored;
        setZones(restored);
        setSelectedZone(dragState.initialZone);
        onNotify(zoneError, 'warning');
      }
      setDragState(null);
    }

    setTimeout(() => {
      wasDraggingRef.current = false;
    }, 80);
  };

  // Bat dau Pan ban do
  const handleSvgPointerDown = (e) => {
    if (e.button === 1 || (e.button === 0 && e.shiftKey)) {
      e.preventDefault();
      setIsPanning(true);
      panStartRef.current = {
        x: e.clientX,
        y: e.clientY,
        initialPan: { ...panOffset },
      };
    }
  };

  // Xu ly click chon vung hoac chuyen doi luan phien khi cac vung chong len nhau
  const handleZoneClick = (e, clickedZone) => {
    if (!isMapEditing || e.shiftKey) return;
    if (zoneDrawType) return;
    e.stopPropagation();
    if (wasDraggingRef.current) return;

    setSelectedEndpoint(null);
    setIsZoneEditMode(true);

    const pt = getSvgPointFromClient(e.clientX, e.clientY);
    const meter = svgToMeter(pt.x, pt.y);

    // Tim tat ca cac vung bao phu toa do click
    const overlapping = zones.filter((z) => isPointInSimulatorZone(meter.x, meter.y, z));
    if (overlapping.length > 1) {
      const currentIdx = overlapping.findIndex((z) => z.id === selectedZone?.id);
      const nextIdx = (currentIdx + 1) % overlapping.length;
      setSelectedZone(overlapping[nextIdx]);
      return;
    }

    setSelectedZone(clickedZone);
  };

  // TTS Voice Hook
  const { speak, cancel: stopSpeaking } = useSpeechSynthesis({ syncVoiceSettings: true });

  // Refs de tranh re-render loop va dong bo trang thai thoi gian thuc
  const timerRef = useRef(null);
  const animFrameRef = useRef(null);
  const rosClientRef = useRef(null);
  const speakRef = useRef(speak);
  const stopSpeakingRef = useRef(stopSpeaking);
  const stepsRef = useRef(steps);
  const isPlayingRef = useRef(isPlaying);
  const currentStepIndexRef = useRef(currentStepIndex);
  const robotPoseRef = useRef(robotPose);
  const isRosConnectedRef = useRef(isRosConnected);
  const currentPathRef = useRef(currentPath);
  const targetTelemetryPoseRef = useRef(null);
  const zonesRef = useRef(zones);
  const isLoopModeRef = useRef(false);
  const { x: parkX, y: parkY, yaw: parkYaw } = simulatorParkingPose(savedEndpointsRef.current);

  useEffect(() => {
    if (mapLoadStatus === 'loading' || (isRosConnected && !isGuestDemo) || isPlayingRef.current ||
        (currentPathRef.current && !currentPathRef.current.preview)) return;
    const parkingPose = { x: parkX, y: parkY, yaw: parkYaw };
    robotPoseRef.current = parkingPose;
    setRobotPose(parkingPose);
    setManualNavLabel(null);
  }, [parkX, parkY, parkYaw, mapLoadStatus, isRosConnected, isGuestDemo]);

  useEffect(() => {
    speakRef.current = speak;
    stopSpeakingRef.current = stopSpeaking;
    stepsRef.current = steps;
    isPlayingRef.current = isPlaying;
    currentStepIndexRef.current = currentStepIndex;
    robotPoseRef.current = robotPose;
    isRosConnectedRef.current = isRosConnected;
    currentPathRef.current = currentPath;
    zonesRef.current = zones;
    isLoopModeRef.current = activeWorkflow?.trigger_type === 'PATROL_LOOP';
  });

  // Giai phong trang thai keo tha tren toan bo document / window khi nguoi dung tha chuot
  useEffect(() => {
    const handleGlobalPointerUp = (e) => {
      if (dragState || dragEndpointState) {
        handleSvgPointerUp(e);
      }
    };
    window.addEventListener('pointerup', handleGlobalPointerUp);
    return () => {
      window.removeEventListener('pointerup', handleGlobalPointerUp);
    };
  }, [dragState, dragEndpointState]);

  // Vung chuc nang ma robot dang dung hien tai
  const activeRobotZone = getActiveSimulatorZone(robotPose.x, robotPose.y, zones);

  // VONG LAP LERP NOI SUY MUOT 60FPS: Dong bo ti le 1:1 theo Gazebo, khong bi giat lag
  useEffect(() => {
    let animId;
    const smoothUpdate = () => {
      if (isRosConnectedRef.current && !isGuestDemoRef.current && targetTelemetryPoseRef.current) {
        const cur = robotPoseRef.current;
        const target = targetTelemetryPoseRef.current;
        const lerpFactor = 0.28;

        const dx = target.x - cur.x;
        const dy = target.y - cur.y;
        let dyaw = target.yaw - cur.yaw;
        dyaw = Math.atan2(Math.sin(dyaw), Math.cos(dyaw));

        if (Math.abs(dx) > 0.001 || Math.abs(dy) > 0.001 || Math.abs(dyaw) > 0.005) {
          const nextPose = {
            x: Number((cur.x + dx * lerpFactor).toFixed(3)),
            y: Number((cur.y + dy * lerpFactor).toFixed(3)),
            yaw: Number((cur.yaw + dyaw * lerpFactor).toFixed(3)),
          };
          robotPoseRef.current = nextPose;
          setRobotPose(nextPose);
        }
      }
      animId = requestAnimationFrame(smoothUpdate);
    };

    animId = requestAnimationFrame(smoothUpdate);
    return () => cancelAnimationFrame(animId);
  }, []);

  const activeStep = isPlaying && currentStepIndex < steps.length ? steps[currentStepIndex] : null;
  const guestScene = activeStep?.params?.guest_scene;
  const showingIdlePromo = activeWorkflow?.id === 'wf-06-idle-promo' && activeStep?.type === 'SHOW';
  const promotionInterrupted = showingIdlePromo && simGuestPresent;
  const requestPhase = guestScene ? null : guestRequestPhase(activeWorkflow?.id, activeStep);
  const isMoving = Boolean(currentPath && !currentPath.preview && currentPath.waypoints && currentPath.waypoints.length > 0);

  const robotStatus = simulatorRobotStatus({
    step: activeStep, language, isMoving, manualNavLabel, isPaused, promotionInterrupted,
  });

  const activeDetail = activeStep
    ? getStepActionDetail(activeStep, language)
    : manualNavLabel
      ? { label: 'NAV', bubbleTitle: robotStatus.label, bubbleBody: manualNavLabel }
      : getStepActionDetail(null, language);

  // Chuyen buoc ke tiep
  // outcome: { type: 'CHOSEN' | 'TIMEOUT' | 'CANCEL', optionId } cho buoc CHOICE; bo trong = xong buoc
  const handleStepFinish = useCallback((outcome) => {
    setLinearSpeed(0);
    if (timerRef.current) clearTimeout(timerRef.current);
    if (animFrameRef.current) cancelAnimationFrame(animFrameRef.current);
    if (stopSpeakingRef.current) stopSpeakingRef.current();

    if (!isGuestDemoRef.current && isRosConnectedRef.current) {
      rosClientRef.current.publishCmdVel(0.0, 0.0);
    }

    setStepProgress(100);

    // Luon reset currentPath ngay lap tuc de khong trigger lap lai o buoc sau
    setCurrentPath(null);
    currentPathRef.current = null;

    setCurrentStepIndex((prev) => {
      const totalSteps = stepsRef.current?.length || 0;
      const nextIdx = resolveNextStepIndex(stepsRef.current, prev, outcome);
      if (nextIdx >= 0) {
        return nextIdx;
      } else if (!isGuestDemoRef.current && isLoopModeRef.current && totalSteps > 0) {
        onNotify?.(rc('Restarting the patrol'), 'info');
        return 0;
      } else {
        setIsPlaying(false);
        setIsPaused(false);
        return 0;
      }
    });
    setStepRun((n) => n + 1);
  }, []);

  // Ket noi ROS 2 Bridge ngam (Co autoReconnect de luon dong bo voi Gazebo)
  useEffect(() => {
    let receivedWorldPose = false;
    const resetTelemetry = () => {
      receivedWorldPose = false;
      targetTelemetryPoseRef.current = null;
      isRosConnectedRef.current = false;
      setIsRosConnected(false);
    };
    const rosUrl = getRosbridgeUrl();
    const client = new RosbridgeClient(rosUrl, {
      autoReconnect: true,
      onClose: resetTelemetry,
      onError: resetTelemetry,
    });
    rosClientRef.current = client;
    client.connect();

    // The previous Gazebo world shares the ROS topics but uses different obstacles.
    const unbindLayout = client.subscribe('/simulator/lobby_layout', 'std_msgs/String', (msg) => {
      if (msg?.data !== SIMULATOR_MAP_ID || isRosConnectedRef.current ||
          isPlayingRef.current || (currentPathRef.current && !currentPathRef.current.preview)) return;
      isRosConnectedRef.current = true;
      setIsRosConnected(true);
    });

    // 1. Subscribe /robot_pose (Toa do the gioi tieu chuan thuc te tu Gazebo)
    const unbindRobotPose = client.subscribe(
      '/robot_pose',
      'geometry_msgs/msg/PoseStamped',
      (msg) => {
        if (!isRosConnectedRef.current || isGuestDemoRef.current) return;
        const pos = msg?.pose?.position;
        const orient = msg?.pose?.orientation;
        if (Number.isFinite(pos?.x) && Number.isFinite(pos?.y)) {
          receivedWorldPose = true;
          const yaw = orient ? quaternionToYaw(orient.z, orient.w) : 0.0;
          targetTelemetryPoseRef.current = {
            x: Number(pos.x.toFixed(3)),
            y: Number(pos.y.toFixed(3)),
            yaw: Number(yaw.toFixed(3)),
          };

          // Dong bo tien do quang duong thuc te tu Gazebo (Chi ap dung khi dang o buoc MOVE)
          const curPath = currentPathRef.current;
          const curStep = stepsRef.current?.[currentStepIndexRef.current];
          const isMoveStep = isPlayingRef.current ? curStep?.type === 'MOVE' : Boolean(curPath);

          if (curPath?.targetPoint && !curPath.preview && isMoveStep) {
            const distRemaining = Math.hypot(pos.x - curPath.targetPoint.x, pos.y - curPath.targetPoint.y);
            const totalDist = curPath.totalDistance || 1.0;
            const progress = Math.max(0, Math.min(99, Math.round(((totalDist - distRemaining) / totalDist) * 100)));
            setStepProgress(progress);

            // Nguong den noi theo tieu chuan vi tri thuc cua Gazebo (0.35m)
            if (distRemaining < 0.35 && !simulatorGoalViolation({ x: pos.x, y: pos.y }, zonesRef.current)) {
              setStepProgress(100);
              setCurrentPath(null);
              currentPathRef.current = null;
              if (isPlayingRef.current) {
                handleStepFinish();
              } else {
                setManualNavLabel(`Da den: ${curPath.label}`);
              }
            }
          }
        }
      }
    );

    // 2. Fallback subscribe /odom truc tiep tu Gazebo DiffDrive
    const unbindOdom = client.subscribe(ROS_TOPICS.ODOM, ROS_MSG_TYPES.ODOMETRY, (msg) => {
      if (!isRosConnectedRef.current || isGuestDemoRef.current) return;
      setLinearSpeed(Math.abs(Number(msg?.twist?.twist?.linear?.x) || 0));
      const pos = msg?.pose?.pose?.position;
      const orient = msg?.pose?.pose?.orientation;
      if (!receivedWorldPose && Number.isFinite(pos?.x) && Number.isFinite(pos?.y)) {
        const rawOdomYaw = orient ? quaternionToYaw(orient.z, orient.w) : 0.0;
        const { x, y, yaw } = ROBOT_INITIAL_POSE;
        const worldX = x + pos.x * Math.cos(yaw) - pos.y * Math.sin(yaw);
        const worldY = y + pos.x * Math.sin(yaw) + pos.y * Math.cos(yaw);
        const worldYaw = Math.atan2(Math.sin(yaw + rawOdomYaw), Math.cos(yaw + rawOdomYaw));

        targetTelemetryPoseRef.current = {
          x: Number(worldX.toFixed(3)),
          y: Number(worldY.toFixed(3)),
          yaw: Number(worldYaw.toFixed(3)),
        };
      }
    });

    // 3. Subscribe trang thai /goal_reached tu Autonomous Navigator
    const unbindGoalReached = client.subscribe(
      '/goal_reached',
      'std_msgs/String',
      (msg) => {
        if (!isRosConnectedRef.current || isGuestDemoRef.current) return;
        if (msg?.data?.startsWith('REJECTED') && currentPathRef.current && !currentPathRef.current.preview) {
          const isVi = navigationContextRef.current.language === 'VI';
          const message = msg.data === 'REJECTED:NO_CLEAR_ROUTE'
            ? (isVi ? 'Gazebo không tìm được đường đi qua các vật cản.' : 'Gazebo could not find a clear route.')
            : msg.data;
          setZoneAlert({ type: 'error', message });
          setCurrentPath(null);
          currentPathRef.current = null;
          setLinearSpeed(0);
          setIsPlaying(false);
          setIsPaused(false);
          return;
        }
        if (msg?.data?.startsWith('REACHED')) {
          const curPath = currentPathRef.current;
          const curStep = stepsRef.current?.[currentStepIndexRef.current];
          const isMoveStep = isPlayingRef.current ? curStep?.type === 'MOVE' : Boolean(curPath);

          if (isMoveStep && curPath && !curPath.preview) {
            setStepProgress(100);
            setCurrentPath(null);
            currentPathRef.current = null;
            if (isPlayingRef.current) {
              handleStepFinish();
            } else {
              setManualNavLabel(`Da den: ${curPath.label}`);
            }
          }
        }
      }
    );

    return () => {
      unbindLayout();
      if (unbindRobotPose) unbindRobotPose();
      if (unbindOdom) unbindOdom();
      if (unbindGoalReached) unbindGoalReached();
      client.disconnect();
    };
  }, [handleStepFinish]);

  // Both manual goals and workflow moves use the same zone rules.
  const handleNavigateToGoal = useCallback(
    (targetX, targetY, targetName = 'Destination', fromWorkflow = false, via = null) => {
      const { language, mapLoadStatus } = navigationContextRef.current;
      if (mapLoadStatus === 'loading') return;
      if (!fromWorkflow && (interactionModeRef.current !== 'CONTROL' || isPlayingRef.current)) return;
      const gazeboConnected = isRosConnectedRef.current && !isGuestDemoRef.current;
      const startPose = (gazeboConnected && targetTelemetryPoseRef.current) || robotPoseRef.current;
      const startPoint = { x: Number(startPose.x), y: Number(startPose.y) };
      const goalPoint = { x: Number(Number(targetX).toFixed(2)), y: Number(Number(targetY).toFixed(2)) };
      const violation = simulatorGoalViolation(goalPoint, zonesRef.current, language);
      const departure = !gazeboConnected && via
        ? planSimulatorRoute(startPoint, via, zonesRef.current) : [startPoint];
      const remaining = !violation && departure
        ? planSimulatorRoute(departure.at(-1), goalPoint, zonesRef.current) : null;
      const waypoints = remaining ? [...departure.slice(0, -1), ...remaining] : null;
      if (violation || !waypoints) {
        const message = violation || (language === 'VI'
          ? 'Không có lộ trình đủ khoảng cách an toàn tới điểm này. Kiểm tra vật cản, vùng cấm vào và vị trí xuất phát.'
          : 'No route with enough clearance to this destination. Check obstacles, keep-out zones and the starting position.');
        setZoneAlert({ type: 'error', message });
        if (fromWorkflow) { setIsPlaying(false); setIsPaused(false); setLinearSpeed(0); }
        return;
      }
      if (timerRef.current) clearTimeout(timerRef.current);
      if (animFrameRef.current) cancelAnimationFrame(animFrameRef.current);
      stopSpeakingRef.current?.();
      setZoneAlert(null);
      const cruiseSpeed = fromWorkflow ? Number(stepsRef.current?.[currentStepIndexRef.current]?.params?.speed) : 0.35;
      const motion = buildSimulatorMotion(waypoints, zonesRef.current, cruiseSpeed);
      const path = { waypoints, label: targetName, targetPoint: goalPoint, totalDistance: motion.totalDistance };
      currentPathRef.current = path;
      setCurrentPath(path);
      setStepProgress(0);
      if (!fromWorkflow) setManualNavLabel(`${language === 'VI' ? 'Tới' : 'To'}: ${targetName}`);

      // Gazebo owns its actual motion. Web-only simulation uses physical distance / speed.
      if (gazeboConnected) {
        rosClientRef.current.publishGoal(goalPoint.x, goalPoint.y, 0.0);
        return;
      }
      let previousTime = performance.now(), seconds = 0;
      const animateMove = (now) => {
        seconds += Math.max(0, now - previousTime) / 1000;
        previousTime = now;
        const sample = sampleSimulatorMotion(motion, seconds);
        const pose = { x: Number(sample.x.toFixed(3)), y: Number(sample.y.toFixed(3)), yaw: sample.yaw };
        robotPoseRef.current = pose;
        setRobotPose(pose);
        setLinearSpeed(sample.speed);
        setStepProgress(sample.progress);
        if (sample.progress < 100) {
          animFrameRef.current = requestAnimationFrame(animateMove);
        } else {
          currentPathRef.current = null;
          setCurrentPath(null);
          if (fromWorkflow) handleStepFinish();
          else setManualNavLabel(`${language === 'VI' ? 'Đã đến' : 'Arrived'}: ${targetName}`);
        }
      };
      animFrameRef.current = requestAnimationFrame(animateMove);
    },
    [handleStepFinish]
  );

  // Thuc thi buoc hien tai (Chi trigger khi chuyen buoc hoac bam Play/Pause)
  useEffect(() => {
    if (!isPlaying || isPaused || !activeStep || promotionInterrupted) {
      if (promotionInterrupted) stopSpeakingRef.current?.();
      return;
    }

    if (guestScene) {
      setVisitedSteps((prev) => new Set(prev).add(currentStepIndex));
      return;
    }

    if (timerRef.current) clearTimeout(timerRef.current);
    if (animFrameRef.current) cancelAnimationFrame(animFrameRef.current);

    // Kiem tra an toan Vung chuc nang truoc khi thuc thi buoc
    const stepValidation = validateWorkflowStepZone(activeStep, zonesRef.current, endpointsRef.current, robotPoseRef.current);
    if (!stepValidation.valid) {
      setIsPlaying(false);
      setIsPaused(false);
      setZoneAlert({ type: 'error', message: stepValidation.error });
      return;
    }
    if (stepValidation.warning) {
      onNotify(stepValidation.warning, 'info');
    }

    const promotionKey = `${selectedWorkflowId}:${guestRunId}:${stepRun}:${currentStepIndex}`;
    if (promotionProgressRef.current.key !== promotionKey) {
      promotionProgressRef.current = { key: promotionKey, percent: 0 };
    }
    const resumedProgress = showingIdlePromo ? promotionProgressRef.current.percent : 0;
    setStepProgress(resumedProgress);
    setVisitedSteps((prev) => (prev.has(currentStepIndex) ? prev : new Set(prev).add(currentStepIndex)));
    if (requestPhase) return;
    const stepType = activeStep.type;
    const params = activeStep.params || {};



    if (['GREET', 'SPEAK', 'COMMUNICATE', 'CHOICE', 'SHOW', 'FEEDBACK'].includes(stepType)) {
      const lang = workflowSpeechLanguage(activeStep, language);
      const voiceText = workflowStepSpeech(activeStep, lang);
      const voiceSpeed = workflowSpeechRate(params);

      if (voiceText.trim() && speakRef.current) {
        speakRef.current(voiceText, lang, null, null, null, voiceSpeed);
      }
    }

    // XU LY DI CHUYEN NE TUONG (MOVE)
    if (stepType === 'MOVE') {
      const target = resolveMoveTarget(activeStep, endpointsRef.current);
      if (!target) return;
      const wpName = target.name || params.waypoint_name || params.target_value || rc('Destination');

      // THUC THI PHAT THANH / QUANG BA SONG SONG KHI DANG DI CHUYEN (Concurrent Broadcast)
      const broadcastText = (params.broadcast_speech || params.speech_text || '').trim();
      if (broadcastText && speakRef.current) {
        const lang = params.language || 'vi-VN';
        const voiceSpeed = workflowSpeechRate(params);
        speakRef.current(broadcastText, lang, null, null, null, voiceSpeed);
      }

      const via = currentPathRef.current && !currentPathRef.current.preview
        ? null : resolveSimulatorWaypoint(params.from_waypoint, endpointsRef.current);
      handleNavigateToGoal(target.x, target.y, wpName, true, via);
    } else {
      // CAC BUOC TUONG TAC (GREET, COMMUNICATE, SPEAK, SHOW, LISTEN, RECOMMEND, CREATE_REQUEST, FEEDBACK)
      let waitDurationSec = 3.5;
      if (stepType === 'WAIT') {
        waitDurationSec = Number(params.duration_sec) || 5;
      } else if (stepType === 'COMMUNICATE') {
        const textContent = params.initial_prompt || params.speech_text || params.text || '';
        const len = textContent.trim().length;
        const silenceSec = parseInt(params.silence_timeout_sec || params.timeout) || 30;
        waitDurationSec = Math.max(4.0, Math.min(silenceSec, Math.ceil(len * 0.085) + 3));
      } else if (stepType === 'GREET' || stepType === 'SPEAK') {
        const textContent =
          stepType === 'GREET'
            ? params.greeting_text || params.text || 'Xin chào quý khách'
            : params.text || params.speech_text || '';
        const len = textContent.trim().length;
        waitDurationSec = Math.max(3.5, Math.min(10.0, Math.ceil(len * 0.085)));
      } else if (stepType === 'SHOW') {
        waitDurationSec = parseInt(params.timeout || params.slide_duration_sec) || 4;
      } else if (stepType === 'LISTEN') {
        waitDurationSec = parseInt(params.timeout || params.timeout_sec) || 4;
      } else if (stepType === 'RECOMMEND') {
        waitDurationSec = 3.5;
      } else if (stepType === 'CREATE_REQUEST') {
        waitDurationSec = 3;
      } else if (stepType === 'FEEDBACK') {
        waitDurationSec = 3.5;
      } else if (stepType === 'CHOICE') {
        // Cho khach chon tren khung lua chon; het gio thi theo nhanh het gio
        waitDurationSec = getChoiceTimeoutSec(activeStep);
      }

      const totalMs = waitDurationSec * 1000;
      const startTime = performance.now();

      const animateProgress = (now) => {
        const elapsed = now - startTime;
        const progress = Math.min(1.0, resumedProgress / 100 + elapsed / totalMs);
        if (showingIdlePromo) promotionProgressRef.current.percent = progress * 100;
        setStepProgress(Math.round(progress * 100));

        if (progress < 1.0) {
          animFrameRef.current = requestAnimationFrame(animateProgress);
        }
      };

      animFrameRef.current = requestAnimationFrame(animateProgress);
      timerRef.current = setTimeout(
        () => handleStepFinish(stepType === 'CHOICE' ? { type: OUTCOME.TIMEOUT } : undefined),
        totalMs * (1 - resumedProgress / 100)
      );
    }

    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
      if (animFrameRef.current) cancelAnimationFrame(animFrameRef.current);
    };
  }, [isPlaying, isPaused, currentStepIndex, stepRun, selectedWorkflowId, handleStepFinish, handleNavigateToGoal, promotionInterrupted, showingIdlePromo, guestRunId, guestScene, language]);

  const guestApproachingRef = useRef(false);
  const guestPlayback = useGuestScenarioPlayback({
    step: guestScene ? activeStep : null, runKey: `${selectedWorkflowId}:${guestRunId}:${stepRun}`,
    paused: isPaused, language, speakRef, stopSpeakingRef, guestApproachingRef,
    onFinish: handleStepFinish, onProgress: setStepProgress,
  });
  const guestMoment = guestPlayback.view?.moments[guestPlayback.view.index];
  const guestMapStep = guestMoment?.actor === 'guest' && !guestMoment.room && !guestMoment.pin && !guestMoment.rating
    ? { ...activeStep, params: { ...activeStep.params, guest_scene: { ...guestScene, activity: 'talking' } } }
    : activeStep;
  const chargeRoutineId = useMemo(() => findChargeRoutine(localWorkflows).id, [localWorkflows]);
  const isChargeRoutineRunning = isPlaying && activeWorkflow?.id === chargeRoutineId;
  const simulatedGuest = useSimulatedGuest({
    workflow: activeWorkflow, step: guestMapStep, stepRun, runId: guestRunId,
    isPlaying, isPaused, isCharging: isChargeRoutineRunning, chargeRoutineId,
    robot: robotPose, endpoints, zones, simSpeed: 1, onPresenceChange: setSimGuestPresent,
  });
  guestApproachingRef.current = simulatedGuest.guest?.mode === 'approaching' && simulatedGuest.guest.route.length > 0;

  // Bo dieu khien
  const handleStartSim = () => {
    if (mapLoadStatus === 'loading') return;
    if (!steps || steps.length === 0) {
      onNotify(rc("This workflow has no steps"), 'warning');
      return;
    }
    const initialPose = !isRosConnectedRef.current || isGuestDemo
      ? simulatorStartPose(activeWorkflow, endpointsRef.current)
      : null;
    const placementError = initialPose && getEndpointPlacementError(initialPose, zonesRef.current);
    if (placementError) {
      setZoneAlert({ type: 'error', message: placementError });
      return;
    }
    if (!handleInteractionModeChange('CONTROL')) return;
    setZoneAlert(null);
    if (animFrameRef.current) cancelAnimationFrame(animFrameRef.current);
    currentPathRef.current = null;
    setCurrentPath(null);
    setLinearSpeed(0);
    setGuestRequest({});
    setGuestRunId((id) => id + 1);
    setSimGuestPresent(false);
    setIsPlaying(true);
    setIsPaused(false);
    setCurrentStepIndex(0);
    setStepProgress(0);
    setManualNavLabel(null);
    setVisitedSteps(new Set());
    const brokenLinks = findBrokenFlowLinks(steps);
    if (brokenLinks.length > 0) {
      onNotify(
        rc('The workflow contains {0} broken links. Following one ends the simulation.', [brokenLinks.length]),
        'warning'
      );
    }

    if (initialPose) {
      robotPoseRef.current = initialPose;
      setRobotPose(initialPose);
    }
  };

  const handlePauseSim = () => {
    setIsPaused((prev) => !prev);
    if (!isPaused) {
      setLinearSpeed(0);
      if (!isGuestDemo && isRosConnectedRef.current) {
        rosClientRef.current.publish('/nav_mode', 'std_msgs/String', { data: 'STOP' });
        rosClientRef.current.publishCmdVel(0, 0);
      }
      if (timerRef.current) clearTimeout(timerRef.current);
      if (animFrameRef.current) cancelAnimationFrame(animFrameRef.current);
      if (stopSpeakingRef.current) stopSpeakingRef.current();
    }
  };

  const handleStopSim = () => {
    setLinearSpeed(0);
    currentPathRef.current = null;
    if (!isGuestDemo && isRosConnectedRef.current) {
      rosClientRef.current.publish('/nav_mode', 'std_msgs/String', { data: 'STOP' });
      rosClientRef.current.publishCmdVel(0, 0);
    }
    simulatedGuest.reset();
    setIsPlaying(false);
    setIsPaused(false);
    setCurrentStepIndex(0);
    setVisitedSteps(new Set());
    setStepProgress(0);
    setCurrentPath(null);
    setManualNavLabel(null);
    if (timerRef.current) clearTimeout(timerRef.current);
    if (animFrameRef.current) cancelAnimationFrame(animFrameRef.current);
    if (stopSpeakingRef.current) stopSpeakingRef.current();
    if (!isRosConnectedRef.current || isGuestDemo) {
      const parkingPose = simulatorParkingPose(savedEndpointsRef.current);
      robotPoseRef.current = parkingPose;
      setRobotPose(parkingPose);
    }
  };

  const handleNextStep = () => {
    if (guestScene) guestPlayback.skip();
    else handleStepFinish();
  };

  const handleReset = () => {
    handleStopSim();
  };

  const canLeaveMapEdits = () => {
    if (mapWriteRef.current || dragState || dragEndpointState) return false;
    if (!hasMapEdits) return true;
    setZoneAlert({
      type: 'warning',
      message: language === 'VI' ? 'Hãy lưu hoặc bỏ các thay đổi trên bản đồ.' : 'Save or discard the map changes first.',
    });
    return false;
  };

  const handleInteractionModeChange = (mode) => {
    if (mode === 'CONTROL' && !canLeaveMapEdits()) return false;
    if (mode === 'EDIT' && (isPlayingRef.current || (currentPathRef.current && !currentPathRef.current.preview))) return false;
    if (dragState || dragEndpointState) return false;
    // A draft is not a saved zone; changing mode must not leave invisible edit targets.
    setZoneDraft(null);
    setZoneDrawType(null);
    setSelectedZone(null);
    setSelectedZoneVertex(null);
    setZoneEdgeHover(null);
    setSelectedEndpoint(null);
    setIsZoneEditMode(false);
    setIsEndpointEditMode(false);
    setIsMapMenuOpen(false);
    if (currentPathRef.current?.preview) { currentPathRef.current = null; setCurrentPath(null); }
    interactionModeRef.current = mode;
    setInteractionMode(mode);
    return true;
  };

  const handleMapClick = (e) => {
    if (e.shiftKey || e.target?.closest?.('[data-sim-guest]')) return;
    if (wasDraggingRef.current || dragState || dragEndpointState) return;
    if (e.target?.closest?.('[data-endpoint]') && !zoneDrawType) return;
    if (isMapEditing && !zoneDrawType && e.target?.closest?.('[data-zone]')) return;
    const { x: svgX, y: svgY } = getSvgPointFromClient(e.clientX, e.clientY);
    if (svgX < LOBBY_PADDING || svgX > LOBBY_PADDING + LOBBY_SVG_WIDTH ||
        svgY < LOBBY_PADDING || svgY > LOBBY_PADDING + LOBBY_SVG_HEIGHT) return;
    const meter = svgToMeter(svgX, svgY);
    if (isMapEditing) {
      if (zoneDrawType && zoneDrawShape === 'polygon') {
        const vertices = zoneDraft?.vertices || [];
        if (vertices.length >= 3) {
          const first = meterToSvg(vertices[0].x, vertices[0].y);
          if (Math.hypot(svgX - first.x, svgY - first.y) < 6 || e.detail >= 2) {
            finishPolygon();
            return;
          }
        }
        if (vertices.length >= MAX_ZONE_VERTICES) return;
        setZoneDraft({ type: zoneDrawType, vertices: [...vertices, meter], cursor: meter });
      } else {
        setSelectedZone(null);
        setSelectedZoneVertex(null);
        setSelectedEndpoint(null);
      }
      return;
    }
    handleNavigateToGoal(meter.x, meter.y, `${meter.x}m, ${meter.y}m`);
  };

  const [review, setReview] = useState(null);
  const handleDispatchToRobot = async () => {
    if (isGuestDemo) return;
    if (activeWorkflow?.execution_config?.execution_mode === 'ROBOT') {
      setReview(activeWorkflow);
      return;
    }
    try {
      await executeWorkflow(selectedWorkflowId);
      onNotify(rc('Workflow sent to the robot'), 'success');
    } catch {
      onNotify(rc('Could not send the workflow to the robot'), 'warning');
    } finally {
      if (onClose) {
        onClose();
      }
    }
  };

  return (
    <div className="flex flex-col h-full w-full overflow-hidden select-none" style={{ backgroundColor: '#FAF6EB' }}>
      {review && <WorkflowLaunchDialog vi={language === 'VI'} workflow={review} onClose={() => setReview(null)}
        onStart={async (resumeFrom, revision) => {
          await executeWorkflow(review.id, { robot_id: review.execution_config.robot_id, resume_from: resumeFrom, review_revision: revision });
          onNotify(rc('Workflow sent to the robot'), 'success');
          onClose?.();
        }} />}
      {/* THANH DIEU KHIEN CHINH - Gọn gàng, phân nhóm trực quan chuẩn UX */}
      <div
        className="relative z-20 min-h-14 px-3 sm:px-5 py-2 border-b flex flex-wrap items-center justify-between gap-2 shrink-0 select-none"
        style={{ backgroundColor: '#F2ECE1', borderColor: '#D3BF9C' }}
      >
        {/* NHOM 1: CHON KICH BAN VA QUAN LY LOP BAN DO */}
        <div className="flex items-center gap-2 min-w-0">
          {/* Dropdown Kịch bản: BÊN NGOÀI CHỈ HIỆN WORKFLOW X + CHEVRON */}
          <div className="relative" ref={workflowMenuRef}>
            <button
              type="button"
              onClick={() => {
                setIsWorkflowMenuOpen(!isWorkflowMenuOpen);
                setIsMapMenuOpen(false);
              }}
              className={`h-8 px-3 rounded-lg border text-xs font-bold flex items-center gap-1.5 shadow-xs transition-all cursor-pointer ${isWorkflowMenuOpen
                  ? 'bg-[#9E8055] text-white border-[#9E8055]'
                  : 'text-[#252823] hover:bg-[#FCFAF4]'
                }`}
              style={!isWorkflowMenuOpen ? { backgroundColor: '#FAF6EB', borderColor: '#D3BF9C' } : {}}
              title={activeWorkflow ? workflowName(activeWorkflow, language) : rc('Select workflow')}
            >
              <span className="max-w-44 truncate">
                {activeWorkflow ? workflowName(activeWorkflow, language) : rc('Select workflow')}
              </span>
              <ChevronDown className={`w-3 h-3 transition-transform opacity-70 ${isWorkflowMenuOpen ? 'rotate-180' : ''}`} />
            </button>

            {/* DANH SÁCH CHI TIẾT KHI MỞ RA */}
            {isWorkflowMenuOpen && (
              <div
                className="absolute top-full left-0 mt-1.5 w-80 sm:w-96 rounded-xl border shadow-2xl p-2.5 z-50 text-xs space-y-1.5 animate-fadeIn"
                style={{ backgroundColor: '#FFFFFF', borderColor: '#D3BF9C', color: '#252823' }}
              >
                <div className="flex items-center justify-between pb-2 border-b px-1" style={{ borderColor: '#E0D0B4' }}>
                  <span className="font-bold text-xs uppercase tracking-wider text-[#4E4A42]">
                    {rc('Scenario list')} ({availableWorkflows.length})
                  </span>
                  <button
                    type="button"
                    onClick={() => setIsWorkflowMenuOpen(false)}
                    aria-label={rc('Close')}
                    className="p-1 rounded hover:bg-[#FAF6EB] text-[#4E4A42] hover:text-[#252823] cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>

                <div className="max-h-72 overflow-y-auto space-y-1 pr-1">
                  {availableWorkflows.map((wf, idx) => {
                    const isSelected = wf.id === selectedWorkflowId;
                    return (
                      <button
                        key={wf.id}
                        type="button"
                        aria-pressed={isSelected}
                        onClick={() => {
                          handleStopSim();
                          setSelectedWorkflowId(wf.id);
                          setIsWorkflowMenuOpen(false);
                        }}
                        className={`w-full text-left p-2 rounded-lg border flex items-center justify-between gap-2.5 transition-all cursor-pointer ${isSelected
                            ? 'bg-[#9E8055] text-white border-[#9E8055] shadow-xs'
                            : 'hover:bg-[#FAF6EB] border-transparent hover:border-[#E2D3B9] text-[#252823]'
                          }`}
                      >
                        <div className="flex items-start gap-2 min-w-0">
                          <span
                            className={`w-5 h-5 rounded-md flex items-center justify-center font-mono font-bold text-[10px] shrink-0 mt-0.5 ${isSelected ? 'bg-white/20 text-white' : 'bg-[#F2ECE1] text-[#252823]'
                              }`}
                          >
                            {idx + 1}
                          </span>
                          <div className="min-w-0">
                            <div className="font-bold text-xs truncate">
                              {workflowName(wf, language)}
                            </div>
                            <div
                              className={`text-[10px] mt-0.5 truncate ${isSelected ? 'text-white/70' : 'text-[#4E4A42]'
                                }`}
                            >
                              {(language === 'EN' ? wf.description_en || wf.description : wf.description) || rc('No description')}
                            </div>
                          </div>
                        </div>

                        <span
                          className={`text-[10px] font-mono px-2 py-0.5 rounded-full shrink-0 font-bold ${isSelected ? 'bg-white/20 text-white' : 'bg-[#F2ECE1] text-[#252823]'
                            }`}
                        >
                          {stepCountLabel(wf.steps?.length || 0)}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {/* ICON BUTTON BẢN ĐỒ (CHỈ DÙNG ICON LAYERS + CHEVRON, TOOLTIP CHI TIẾT) */}
          <div className="relative" ref={mapMenuRef}>
            <button
              type="button"
              onClick={() => {
                setIsMapMenuOpen((prev) => !prev);
                setIsWorkflowMenuOpen(false);
              }}
              className={`h-8 px-2.5 rounded-lg border text-xs font-bold flex items-center gap-1 shadow-xs transition-all cursor-pointer ${isMapMenuOpen || selectedZone || selectedEndpoint
                  ? 'bg-[#9E8055] text-white border-[#9E8055]'
                  : 'text-[#252823] hover:bg-[#FCFAF4]'
                }`}
              style={!(isMapMenuOpen || selectedZone || selectedEndpoint) ? { backgroundColor: '#FAF6EB', borderColor: '#D3BF9C' } : {}}
              title={`${rc('Map layers')} · ${zones.length} ${rc('Zones')} · ${endpoints.length} ${rc('Waypoints')}`}
            >
              <Layers className="w-4 h-4" />
              {(hasUnsavedZones || hasUnsavedEndpoints) && (
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse shrink-0" />
              )}
              <ChevronDown className={`w-3 h-3 transition-transform opacity-70 ${isMapMenuOpen ? 'rotate-180' : ''}`} />
            </button>

            {/* DROPDOWN POPOVER BẢN ĐỒ */}
            {isMapMenuOpen && (
              <div
                className="absolute top-full left-0 mt-1.5 w-80 rounded-xl border shadow-2xl p-3 z-50 text-xs space-y-3 animate-fadeIn"
                style={{ backgroundColor: '#FFFFFF', borderColor: '#D3BF9C', color: '#252823' }}
              >
                {/* Header */}
                <div className="flex items-center justify-between pb-2 border-b" style={{ borderColor: '#E0D0B4' }}>
                  <div className="flex items-center gap-1.5 font-bold text-xs">
                    <Layers className="w-4 h-4 text-[#252823]" />
                    <span>{rc("Map layers")}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setIsMapMenuOpen(false)}
                    className="p-1 rounded hover:bg-[#FAF6EB] text-[#4E4A42] hover:text-[#252823] cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>

                {/* Tabs chuyển đổi giữa Vùng và Điểm đích (Text thuần túy) */}
                <div className="flex p-0.5 rounded-lg border bg-[#FAF6EB]" style={{ borderColor: '#E0D0B4' }}>
                  <button
                    type="button"
                    onClick={() => setMapMenuTab('ZONES')}
                    className={`flex-1 py-1 px-2 rounded-md font-bold text-[11px] transition-all flex items-center justify-center cursor-pointer ${mapMenuTab === 'ZONES' ? 'bg-[#9E8055] text-white shadow-xs' : 'text-[#EDE7DD] hover:text-[#252823]'
                      }`}
                  >
                    <span>{rc("Zones")} ({zones.length})</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setMapMenuTab('ENDPOINTS')}
                    className={`flex-1 py-1 px-2 rounded-md font-bold text-[11px] transition-all flex items-center justify-center cursor-pointer ${mapMenuTab === 'ENDPOINTS' ? 'bg-[#9E8055] text-white shadow-xs' : 'text-[#EDE7DD] hover:text-[#252823]'
                      }`}
                  >
                    <span>{rc("Waypoints")} ({endpoints.length})</span>
                  </button>
                </div>

                {/* TAB 1: VÙNG QUY ĐỊNH */}
                {mapMenuTab === 'ZONES' && (
                  <fieldset disabled={!isMapEditing} className="space-y-2.5 disabled:opacity-45">
                    {/* Bật/Tắt hiển thị & Kéo thả (Gọn gàng không chèn icon) */}
                    <div className="space-y-1">
                      <button
                        type="button"
                        onClick={() => setShowZones((prev) => !prev)}
                        className="w-full px-2.5 py-1.5 rounded-lg border flex items-center justify-between font-semibold hover:bg-[#FAF6EB] cursor-pointer transition-colors text-left text-xs"
                        style={{ borderColor: '#E0D0B4' }}
                      >
                        <span className="text-[#252823]">{rc("Show zones")}</span>
                        <span
                          className={`text-[9.5px] font-mono font-bold px-1.5 py-0.2 rounded ${showZones ? 'bg-emerald-100 text-emerald-800' : 'bg-[#F2ECE1] text-[#4E4A42]'
                            }`}
                        >
                          {showZones ? rc("On") : rc("Off")}
                        </span>
                      </button>


                    </div>

                    {/* Thêm Vùng mới */}
                    <div className="pt-1.5 border-t space-y-1" style={{ borderColor: '#E0D0B4' }}>
                      {/* Selector hình vẽ: Chữ nhật / Đa giác */}
                      <div className="text-[10px] font-bold uppercase tracking-wider text-[#4E4A42]">
                        Hình vẽ:
                      </div>
                      <div className="flex gap-1 mb-1">
                        {[['rectangle', rc('Rectangle')], ['polygon', rc('Polygon')]].map(([shape, label]) => (
                          <button
                            key={shape}
                            type="button"
                            aria-pressed={zoneDrawShape === shape}
                            onClick={() => { setZoneDrawShape(shape); setZoneDraft(null); setZoneDrawType(null); }}
                            className={`flex-1 py-1 px-2 rounded border text-[10px] font-bold cursor-pointer transition-colors ${zoneDrawShape === shape
                                ? 'border-[#9E8055] bg-[#9E8055] text-white'
                                : 'border-[#D3BF9C] bg-[#FAF6EB] text-[#4E4A42] hover:text-[#252823]'
                              }`}
                          >
                            {label}
                          </button>
                        ))}
                      </div>

                      <div className="text-[10px] font-bold uppercase tracking-wider text-[#4E4A42]">
                        + Thêm vùng chức năng:
                      </div>
                      <div className="space-y-0.5">
                        {/* Nếu đang ở polygon mode: hiện nút "Vẽ" thay cho "Thêm" */}
                        {zoneDrawShape === 'polygon' ? (
                          <>
                            {[
                              { type: 'KEEP_OUT', label: rc('Draw keep-out zone'), cls: 'hover:bg-red-50 text-red-700', dot: 'bg-red-600' },
                              { type: 'SPEED_ZONE', label: rc('Draw speed-limit zone'), cls: 'hover:bg-amber-50 text-amber-800', dot: 'bg-amber-500' },
                              { type: 'NO_STOP', label: rc('Draw no-stop zone'), cls: 'hover:bg-rose-50 text-rose-700', dot: 'bg-rose-500' },
                            ].map(({ type, label, cls, dot }) => (
                              <button
                                key={type}
                                type="button"
                                onClick={() => toggleZoneDraw(type)}
                                className={`w-full text-left px-2 py-1.2 rounded-lg flex items-center gap-2 font-semibold cursor-pointer transition-colors ${zoneDrawType === type
                                    ? 'ring-2 ring-inset ring-current bg-opacity-10'
                                    : cls
                                  }`}
                              >
                                <span className={`w-2.5 h-2.5 rounded-full ${dot} shrink-0`} />
                                <span>{zoneDrawType === type ? rc('Click to add a vertex. Double-click to finish.') : label}</span>
                              </button>
                            ))}
                            {zoneDrawType && zoneDraft?.vertices?.length >= 3 && (
                              <button
                                type="button"
                                onClick={() => { finishPolygon(); setIsMapMenuOpen(false); }}
                                className="w-full mt-1 py-1.5 rounded-lg bg-emerald-700 text-white text-xs font-bold cursor-pointer hover:bg-emerald-800"
                              >
                                Tạo vùng ({zoneDraft.vertices.length} đỉnh)
                              </button>
                            )}
                            {zoneDrawType && (
                              <button
                                type="button"
                                onClick={() => { setZoneDrawType(null); setZoneDraft(null); }}
                                className="w-full py-1 rounded-lg border text-xs text-[#4E4A42] hover:text-[#252823] hover:bg-[#FAF6EB] cursor-pointer"
                                style={{ borderColor: '#D3BF9C' }}
                              >
                                Hủy vẽ
                              </button>
                            )}
                          </>
                        ) : (
                          <>
                            <button
                              type="button"
                              onClick={() => handleAddZone('KEEP_OUT')}
                              className="w-full text-left px-2 py-1.2 rounded-lg flex items-center gap-2 hover:bg-red-50 text-red-700 font-semibold cursor-pointer transition-colors"
                            >
                              <span className="w-2.5 h-2.5 rounded-full bg-red-600 shrink-0" />
                              <span>{rc("Keep-out zone")}</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => handleAddZone('SPEED_ZONE')}
                              className="w-full text-left px-2 py-1.2 rounded-lg flex items-center gap-2 hover:bg-amber-50 text-amber-800 font-semibold cursor-pointer transition-colors"
                            >
                              <span className="w-2.5 h-2.5 rounded-full bg-amber-500 shrink-0" />
                              <span>{rc("Speed-limit zone")}</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => handleAddZone('NO_STOP')}
                              className="w-full text-left px-2 py-1.2 rounded-lg flex items-center gap-2 hover:bg-rose-50 text-rose-700 font-semibold cursor-pointer transition-colors"
                            >
                              <span className="w-2.5 h-2.5 rounded-full bg-rose-500 shrink-0" />
                              <span>{rc("No-stop zone")}</span>
                            </button>
                          </>
                        )}
                      </div>
                    </div>

                    {/* Lưu & Đặt lại Vùng (Pure Text CTA) */}
                    <div className="pt-2 border-t flex items-center gap-2" style={{ borderColor: '#E0D0B4' }}>
                      <button
                        type="button"
                        onClick={() => {
                          handleSaveZones();
                          setIsMapMenuOpen(false);
                        }}
                        disabled={isSavingMap || !hasUnsavedZones}
                        className={`flex-1 h-7.5 px-2 rounded-lg font-bold text-xs flex items-center justify-center shadow-xs transition-all ${hasUnsavedZones
                            ? 'bg-emerald-700 hover:bg-emerald-800 text-white cursor-pointer animate-pulse'
                            : 'bg-[#FAF6EB] text-[#4E4A42] cursor-not-allowed border border-[#E2D3B9]'
                          }`}
                      >
                        <span>{isSavingZones ? rc("Saving…") : rc("Save zones")}</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          handleResetDefaultZones();
                          setIsMapMenuOpen(false);
                        }}
                        className="h-7.5 px-3 rounded-lg border text-xs font-semibold flex items-center justify-center text-[#4E4A42] hover:text-[#252823] hover:bg-[#FAF6EB] cursor-pointer"
                        style={{ borderColor: '#D3BF9C' }}
                        title={rc("Restore default zones")}
                      >
                        <span>{rc("Reset")}</span>
                      </button>
                    </div>
                  </fieldset>
                )}

                {/* TAB 2: ĐIỂM ĐÍCH (ENDPOINTS) */}
                {mapMenuTab === 'ENDPOINTS' && (
                  <fieldset disabled={!isMapEditing} className="space-y-2.5 disabled:opacity-45">
                    {/* Thêm Endpoint Mới */}
                    <div className="space-y-1">
                      <div className="text-[10px] font-bold uppercase tracking-wider text-[#4E4A42]">
                        {rc("Add a waypoint")}
                      </div>
                      <div className="space-y-0.5">
                        <button
                          type="button"
                          onClick={() => handleAddEndpoint('WAYPOINT')}
                          className="w-full text-left px-2 py-1.5 rounded-lg flex items-center gap-2 hover:bg-[#FAF6EB] text-[#252823] font-semibold cursor-pointer transition-colors"
                        >
                          <span className="w-2.5 h-2.5 rounded-full bg-[#9E8055] shrink-0" />
                          <span>{rc("Waypoint")}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleAddEndpoint('CHARGER')}
                          className="w-full text-left px-2 py-1.5 rounded-lg flex items-center gap-2 hover:bg-emerald-50 text-emerald-800 font-semibold cursor-pointer transition-colors"
                        >
                          <span className="w-2.5 h-2.5 rounded-full bg-[#059669] shrink-0" />
                          <span>{rc("Charging station")}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleAddEndpoint('PARK')}
                          className="w-full text-left px-2 py-1.5 rounded-lg flex items-center gap-2 hover:bg-[#F2ECE1] text-stone-800 font-semibold cursor-pointer transition-colors"
                        >
                          <span className="w-2.5 h-2.5 rounded-full bg-[#71717A] shrink-0" />
                          <span>{rc("Parking point")}</span>
                        </button>
                      </div>
                    </div>

                    {/* Lưu & Đặt lại Endpoints (Pure Text CTA) */}
                    <div className="pt-2 border-t flex items-center gap-2" style={{ borderColor: '#E0D0B4' }}>
                      <button
                        type="button"
                        onClick={() => {
                          void saveDirtyEndpoints();
                          setIsMapMenuOpen(false);
                        }}
                        disabled={isSavingMap || !hasUnsavedEndpoints}
                        className={`flex-1 h-7.5 px-2 rounded-lg font-bold text-xs flex items-center justify-center shadow-xs transition-all ${hasUnsavedEndpoints
                            ? 'bg-[#9E8055] hover:bg-[#86693F] text-[#FAF6EB] cursor-pointer'
                            : 'bg-[#FAF6EB] text-[#4E4A42] cursor-not-allowed border border-[#E2D3B9]'
                          }`}
                      >
                        <span>{isSavingEndpoints ? rc("Saving…") : rc("Save waypoints")}</span>
                      </button>

                      <button
                        type="button"
                        disabled={isSavingMap}
                        onClick={() => {
                          handleResetDefaultEndpoints();
                          setIsMapMenuOpen(false);
                        }}
                        className="h-7.5 px-3 rounded-lg border text-xs font-semibold flex items-center justify-center text-[#4E4A42] hover:text-[#252823] hover:bg-[#FAF6EB] cursor-pointer"
                        style={{ borderColor: '#D3BF9C' }}
                        title={rc("Restore default waypoints")}
                      >
                        <span>{rc("Reset")}</span>
                      </button>
                    </div>
                  </fieldset>
                )}
              </div>
            )}
          </div>
        </div>

        {/* NHOM 2: BỘ ĐIỀU KHIỂN CHẠY & TIẾN TRÌNH WORKFLOW HỢP NHẤT TRÊN THANH CÔNG CỤ */}
        <div className="order-last xl:order-none w-full xl:w-auto xl:flex-1 flex flex-wrap sm:flex-nowrap items-center justify-center gap-2 min-w-0">
          {/* Cụm Nút Playback Controls: ĐỒNG BỘ 4 NÚT CÙNG TỈ LỆ VÀ KÍCH THƯỚC (32x32px) */}
          <div className="flex items-center gap-1 bg-[#FAF6EB] p-1 rounded-xl border shrink-0" style={{ borderColor: '#D3BF9C' }}>
            {/* 1. Nút Chạy / Tạm dừng */}
            <button
              type="button"
              onClick={isPlaying ? handlePauseSim : handleStartSim}
              className={`h-8 w-8 rounded-lg text-white flex items-center justify-center shadow-xs transition-all cursor-pointer ${isPlaying && !isPaused
                  ? 'bg-amber-600 hover:bg-amber-700'
                  : 'bg-emerald-700 hover:bg-emerald-800'
                }`}
              title={
                isPlaying && !isPaused
                  ? rc('Pause simulation')
                  : isPlaying && isPaused
                    ? rc('Resume simulation')
                    : rc('Run simulation')
              }
            >
              {isPlaying && !isPaused ? (
                <Pause className="w-3.5 h-3.5" />
              ) : (
                <Play className="w-3.5 h-3.5 fill-current" />
              )}
            </button>

            {/* 2. Nút Bước tiếp theo */}
            <button
              type="button"
              onClick={isPlaying ? handleNextStep : handleStartSim}
              className="h-8 w-8 rounded-lg text-white flex items-center justify-center shadow-xs cursor-pointer hover:bg-[#3A3D36] transition-colors"
              style={{ backgroundColor: '#252823' }}
              title={rc(isPlaying ? 'Next step' : 'Run simulation')}
            >
              <SkipForward className="w-3.5 h-3.5" />
            </button>

            {/* 3. Nút Dừng hẳn mô phỏng */}
            <button
              type="button"
              onClick={handleStopSim}
              className="h-8 w-8 rounded-lg bg-red-700 hover:bg-red-800 text-white flex items-center justify-center shadow-xs cursor-pointer transition-colors"
              title={rc('Stop simulation')}
            >
              <Square className="w-3.5 h-3.5 fill-current" />
            </button>

            {/* 4. Nút Đặt Robot về vị trí chờ ban đầu */}
            <button
              type="button"
              onClick={handleReset}
              className="h-8 w-8 rounded-lg border bg-white hover:bg-[#FCFAF4] text-[#252823] shadow-xs flex items-center justify-center cursor-pointer transition-colors"
              style={{ borderColor: '#D3BF9C' }}
              title={rc('Reset robot position')}
            >
              <RotateCcw className="w-3.5 h-3.5" />
            </button>
          </div>

          {/* DÃY TIẾN TRÌNH STEPPER VÀ TRẠNG THÁI REALTIME */}
          <div
            className="flex items-center gap-2 px-2.5 py-1 rounded-xl border bg-[#FAF6EB] shadow-xs min-w-0"
            style={{ borderColor: '#D3BF9C' }}
          >
            {/* Dãy Stepper các bước ngang (Horizontal Steps) */}
            <div className="flex items-center gap-1 min-w-0 overflow-x-auto py-0.5">
              {steps.map((st, idx) => {
                const isActive = isPlaying && currentStepIndex === idx;
                const isPast = isPlaying && !isActive && visitedSteps.has(idx);
                const stDetail = getStepActionDetail(st, language);

                return (
                  <button
                    key={st.step_id || idx}
                    type="button"
                    onClick={() => {
                      setIsStepsMenuOpen(true);
                      setEditingStepIdx(idx);
                      setIsWorkflowMenuOpen(false);
                      setIsMapMenuOpen(false);
                    }}
                    className={`h-7 min-w-7 shrink-0 px-1.5 rounded-lg flex items-center justify-center text-[10.5px] font-mono font-bold transition-all cursor-pointer ${isActive
                        ? 'bg-[#9E8055] text-white shadow-xs ring-2 ring-emerald-500/60 animate-pulse'
                        : isPast
                          ? 'bg-[#E2D8C8] text-[#252823]'
                          : 'border hover:bg-[#F2ECE1] text-[#4E4A42] hover:text-[#252823]'
                      }`}
                    style={!isActive && !isPast ? { backgroundColor: '#FFFFFF', borderColor: '#D3BF9C' } : {}}
                    title={`${rc('Step')} ${idx + 1} · ${st.title || stDetail.shortChip}`}
                  >
                    {idx + 1}
                  </button>
                );
              })}
            </div>

            {/* Vách ngăn mỏng */}
            <div className="w-px h-5 bg-[#E2D8C8] shrink-0" />

            {/* Chip Trạng thái & Tiến độ bước thời gian thực */}
            <div className="flex flex-col justify-center min-w-0 shrink-0 max-w-[35vw]">
              <div className="flex items-center gap-1.5 text-xs">
                <span
                  className="px-1.5 py-0.2 rounded text-[9.5px] font-mono font-bold tracking-wider shrink-0"
                  style={{
                    backgroundColor: isPlaying ? '#252823' : '#F2ECE1',
                    color: isPlaying ? '#FFFFFF' : '#252823',
                    border: '1px solid #D3BF9C',
                  }}
                >
                  {isPlaying && activeStep ? `${currentStepIndex + 1}/${steps.length} ${workflowStepLabel(activeStep.type, language)}` : rc('Ready')}
                </span>
                <span
                  className="font-bold text-[11px] truncate max-w-[120px] sm:max-w-[200px]"
                  style={{ color: '#252823' }}
                  title={activeStep ? (activeStep.title || activeDetail.shortChip) : rc('Robot ready')}
                >
                  {activeStep ? (activeStep.title || activeDetail.shortChip) : rc('Robot ready')}
                </span>
                {isPlaying && (
                  <span className="font-mono font-bold text-[11px] text-[#252823] shrink-0">
                    {stepProgress}%
                  </span>
                )}
              </div>

              {/* Progress Bar mảnh chạy theo tiến độ */}
              {isPlaying && (
                <div className="w-full h-1 rounded-full bg-[#F2ECE1] overflow-hidden mt-0.5 border border-[#D3BF9C]/50">
                  <div
                    className="h-full bg-[#9E8055] transition-all duration-150 rounded-full"
                    style={{ width: `${stepProgress}%` }}
                  />
                </div>
              )}
            </div>

            {/* Nút Popover mở Danh sách tất cả các bước chi tiết (ListOrdered) */}
            <div className="relative shrink-0" ref={stepsMenuRef}>
              <button
                type="button"
                onClick={() => {
                  setIsStepsMenuOpen((prev) => !prev);
                  setIsWorkflowMenuOpen(false);
                  setIsMapMenuOpen(false);
                }}
                className={`h-7 w-7 rounded-lg border flex items-center justify-center shadow-2xs transition-all cursor-pointer ${isStepsMenuOpen ? 'bg-[#9E8055] text-white border-[#9E8055]' : 'text-[#252823] hover:bg-[#FCFAF4]'
                  }`}
                style={!isStepsMenuOpen ? { backgroundColor: '#FFFFFF', borderColor: '#D3BF9C' } : {}}
                title={rc('Workflow progress')}
              >
                <ListOrdered className="w-3.5 h-3.5" />
              </button>

              {/* DROPDOWN POPOVER DANH SÁCH BƯỚC VÀ ĐỔI ĐIỂM MỐC */}
              {isStepsMenuOpen && (
                <div
                  className="absolute top-full left-1/2 -translate-x-1/2 sm:left-auto sm:right-0 sm:translate-x-0 mt-2 w-80 sm:w-96 rounded-xl border shadow-2xl p-3 z-50 text-xs space-y-2 animate-fadeIn"
                  style={{ backgroundColor: '#FFFFFF', borderColor: '#D3BF9C', color: '#252823' }}
                >
                  {/* Header Popover */}
                  <div className="flex items-center justify-between pb-2 border-b" style={{ borderColor: '#E0D0B4' }}>
                    <div className="flex items-center gap-1.5 font-bold text-xs text-[#252823]">
                      <ListOrdered className="w-4 h-4 text-[#252823]" />
                      <span>{rc('Workflow progress')}</span>
                      <span className="font-mono text-[10px] text-[#4E4A42]">({stepCountLabel(steps.length)})</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setIsStepsMenuOpen(false)}
                      className="p-1 rounded hover:bg-[#FAF6EB] text-[#4E4A42] hover:text-[#252823] cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  {/* Danh sách các bước dạng cuộn */}
                  <div className="max-h-80 overflow-y-auto space-y-2 pr-1">
                    {steps.map((st, idx) => {
                      const isActive = isPlaying && currentStepIndex === idx;
                      const isPast = isPlaying && !isActive && visitedSteps.has(idx);
                      const stDetail = getStepActionDetail(st, language);

                      return (
                        <div
                          key={st.step_id || idx}
                          className="p-2 rounded-lg border transition-all flex flex-col gap-1.5 select-none"
                          style={{
                            backgroundColor: isActive ? '#FFFFFF' : isPast ? '#F2ECE1' : '#FAF6EB',
                            borderColor: isActive ? '#252823' : '#E2D8C8',
                          }}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex-1 flex items-center gap-2 min-w-0">
                              <span
                                className={`w-5 h-5 rounded-md flex items-center justify-center font-mono font-bold text-[10px] shrink-0 ${isActive
                                    ? 'bg-[#9E8055] text-white'
                                    : isPast
                                      ? 'bg-[#E2D8C8] text-[#252823]'
                                      : 'bg-[#F2ECE1] text-[#252823]'
                                  }`}
                              >
                                {idx + 1}
                              </span>
                              {/* Nhãn loại bước rộng cố định để tiêu đề các bước thẳng một cột */}
                              <span
                                className="w-[78px] px-1 py-0.5 rounded text-[9px] text-center truncate font-mono font-bold tracking-wider border shrink-0"
                                style={{ backgroundColor: '#F2ECE1', borderColor: '#D3BF9C', color: '#252823' }}
                                title={workflowStepLabel(st.type, language)}
                              >
                                {workflowStepLabel(st.type, language)}
                              </span>
                              {/* Tiêu đề dài tự xuống dòng, không cắt bằng dấu ba chấm */}
                              <span className="flex-1 min-w-0 font-bold text-xs leading-snug break-words">
                                {st.title || stDetail.shortChip}
                              </span>
                            </div>

                            {st.type === 'MOVE' && !isPlaying && (
                              <button
                                type="button"
                                onClick={() => setEditingStepIdx(editingStepIdx === idx ? null : idx)}
                                className="p-1 rounded border transition-colors cursor-pointer shrink-0 hover:bg-[#FCFAF4]"
                                style={{ backgroundColor: '#F2ECE1', borderColor: '#D3BF9C', color: '#252823' }}
                                title={editingStepIdx === idx ? rc("Close") : rc("Change waypoints")}
                              >
                                <Edit3 className="w-3 h-3" />
                              </button>
                            )}
                          </div>

                          {/* Bảng chỉnh sửa điểm mốc nếu đang mở */}
                          {editingStepIdx === idx && st.type === 'MOVE' && (
                            <div
                              className="mt-1 pt-2 border-t space-y-2 p-2 rounded-lg"
                              style={{ backgroundColor: '#F2ECE1', borderColor: '#D3BF9C', color: '#252823' }}
                            >
                              <div className="flex items-center justify-between text-[10px] font-bold">
                                <span>{rc("Change waypoints")}</span>
                                <button
                                  type="button"
                                  onClick={() => setEditingStepIdx(null)}
                                  className="p-0.5 rounded hover:bg-[#FCFAF4] cursor-pointer text-[#252823] transition-colors"
                                  title={rc("Done")}
                                >
                                  <Check className="w-3.5 h-3.5 text-emerald-700" />
                                </button>
                              </div>

                              <div className="space-y-0.5">
                                <label className="block text-[9px] font-bold uppercase text-[#4E4A42]">
                                  {rc("Start waypoint")}
                                </label>
                                <select
                                  value={resolveSimulatorWaypoint(st.params?.from_waypoint, endpoints)?.id || 'CURRENT'}
                                  onChange={(e) =>
                                    handleUpdateMoveStepWaypoints(
                                      idx,
                                      e.target.value,
                                      st.params?.target_value || st.params?.target_waypoint_id || 'FRONT_DESK'
                                    )
                                  }
                                  className="w-full px-2 py-1 rounded text-[10px] font-semibold border focus:outline-none cursor-pointer"
                                  style={{ backgroundColor: '#FAF6EB', borderColor: '#D3BF9C', color: '#252823' }}
                                >
                                  <option value="CURRENT">{rc("Current robot position")}</option>
                                  {endpoints.map((wp) => (
                                    <option key={wp.id} value={wp.id}>
                                      {wp.name}
                                    </option>
                                  ))}
                                </select>
                              </div>

                              <div className="space-y-0.5">
                                <label className="block text-[9px] font-bold uppercase text-[#4E4A42]">
                                  {rc("Destination waypoint")}
                                </label>
                                <select
                                  value={resolveMoveTarget(st, endpoints)?.id || ''}
                                  onChange={(e) =>
                                    handleUpdateMoveStepWaypoints(
                                      idx,
                                      st.params?.from_waypoint || 'CURRENT',
                                      e.target.value
                                    )
                                  }
                                  className="w-full px-2 py-1 rounded text-[10px] font-semibold border focus:outline-none cursor-pointer"
                                  style={{ backgroundColor: '#FAF6EB', borderColor: '#D3BF9C', color: '#252823' }}
                                >
                                  <option value="" disabled>{rc('Destination')}</option>
                                  {endpoints.map((wp) => (
                                    <option key={wp.id} value={wp.id}>
                                      {wp.name}
                                    </option>
                                  ))}
                                </select>
                              </div>

                              {/* Phát loa quảng cáo khi di chuyển */}
                              <div className="space-y-0.5 pt-1 border-t" style={{ borderColor: '#D3BF9C' }}>
                                <label className="block text-[9px] font-bold uppercase text-[#4F46E5] flex items-center gap-1">
                                  <Megaphone className="w-2.5 h-2.5" />
                                  <span>{rc("Announcement while moving")}</span>
                                </label>
                                <input
                                  type="text"
                                  value={st.params?.broadcast_speech || ''}
                                  onChange={(e) => handleUpdateMoveStepBroadcast(idx, e.target.value)}
                                  placeholder={rc("Enter an announcement…")}
                                  className="w-full px-2 py-1 rounded text-[10px] font-medium border focus:outline-none"
                                  style={{ backgroundColor: '#FAF6EB', borderColor: '#D3BF9C', color: '#252823' }}
                                />
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
          {/* NÚT PHÁT: ICON BUTTON CAO CẤP */}
          {!isGuestDemo && <button
            type="button"
            onClick={handleDispatchToRobot}
            className="h-8 w-8 rounded-lg text-white flex items-center justify-center shadow-xs transition-all cursor-pointer shrink-0 hover:bg-[#3A3D36]"
            style={{ backgroundColor: '#252823' }}
            title={rc('Send workflow to robot')}
          >
            <Send className="w-3.5 h-3.5" />
          </button>}

          {/* NÚT ĐÓNG: ICON X GỌN GÀNG */}
          {onClose && (
            <button
              type="button"
              onClick={() => { if (canLeaveMapEdits()) onClose(); }}
              className="h-8 w-8 rounded-lg border flex items-center justify-center cursor-pointer shadow-xs hover:bg-[#FCFAF4]"
              style={{ backgroundColor: '#FAF6EB', borderColor: '#D3BF9C', color: '#252823' }}
              title={rc('Close simulator')}
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#D3BF9C] px-3 py-1.5 shrink-0">
        <SimulatorMapMode mode={interactionMode} onChange={handleInteractionModeChange}
          busy={mapLoadStatus !== 'saved' || isPlaying || Boolean(currentPath && !currentPath.preview)} language={language} showZones={showZones}
          onToggleZones={() => setShowZones((value) => !value)} />
        {isMapEditing && hasMapEdits && (
          <div className="flex flex-wrap items-center gap-2">
            {hasUnsavedEndpoints && !selectedEndpoint && (
              <button type="button" className={MAP_SAVE_BUTTON} disabled={isSavingMap} onClick={saveDirtyEndpoints}>
                {rc(isSavingEndpoints ? 'Saving…' : 'Save waypoints')}
              </button>
            )}
            {hasUnsavedZones && !selectedZone && (
              <button type="button" className={MAP_SAVE_BUTTON} disabled={isSavingMap} onClick={handleSaveZones}>
                {rc(isSavingZones ? 'Saving…' : 'Save zones')}
              </button>
            )}
            <button type="button" disabled={isSavingMap} onClick={handleDiscardMapEdits}
              className="whitespace-nowrap rounded-lg border border-[#D3BF9C] px-2.5 py-1 text-xs font-semibold hover:bg-stone-200 disabled:opacity-50">
              {language === 'VI' ? 'Bỏ thay đổi' : 'Discard changes'}
            </button>
          </div>
        )}
        <span className="text-[11px] text-stone-500">
          {mapLoadStatus === 'loading'
            ? (language === 'VI' ? 'Đang tải điểm và vùng đã lưu…' : 'Loading saved waypoints and zones…')
            : mapLoadStatus === 'offline'
              ? (language === 'VI' ? 'Không tải được bản đồ đã lưu. Mở lại Simulator để thử lại.' : 'Saved map unavailable. Reopen Simulator to retry.')
              : language === 'VI'
            ? (isMapEditing ? 'Chọn hoặc kéo vùng/điểm để sửa. Click sàn không di chuyển robot.' : 'Click sàn hoặc endpoint để điều hướng. Vùng và điểm đã khóa chỉnh sửa.')
            : (isMapEditing ? 'Select or drag a zone/endpoint to edit. Floor clicks do not move the robot.' : 'Click the floor or an endpoint to navigate. Zone and endpoint editing is locked.')}
        </span>
      </div>

      <SimulatorGuestControls simulation={simulatedGuest} language={language} isPlaying={isPlaying}
        isPaused={isPaused} isCharging={isChargeRoutineRunning} promotionInterrupted={promotionInterrupted}
        ticket={guestRequest.ticket} scripted={isGuestDemo} />

      {/* KHONG GIAN SA BAN 2D TOAN MAN HINH (FULL-WIDTH GROUND FLOOR VIEWPORT) */}
      <div className="flex-1 min-h-0 flex overflow-hidden">
        <main
          className="flex-1 w-full h-full relative p-0 sm:p-1 flex items-center justify-center overflow-hidden"
          style={{ backgroundColor: '#FAF6EB' }}
        >
          {/* HUD Tieu de Sanh Khach San o goc tren ben trai */}
          <div className="absolute top-3 left-4 z-10 select-none pointer-events-none flex items-center gap-2">
            <span
              className="font-mono font-bold text-xs px-2 py-0.5 rounded-md border shadow-2xs"
              style={{ backgroundColor: '#F2ECE1', borderColor: '#D3BF9C', color: '#252823' }}
            >
              {rc('Ground floor')}
            </span>
            <span className="font-mono text-[11px] font-medium" style={{ color: '#4E4A42' }}>
              {rc('Hotel lobby')} · {LOBBY_WIDTH.toFixed(2)} m × {LOBBY_HEIGHT.toFixed(2)} m
            </span>
          </div>

          {/* BANNER HUONG DAN & DIEU KHIEN KHI DANG VE VUNG (KHONG BI AN DI) */}
          {zoneDrawType && (
            <div
              className="absolute top-3 left-1/2 -translate-x-1/2 z-30 px-3.5 py-2 rounded-xl border shadow-2xl flex items-center gap-3 animate-fadeIn text-xs max-w-[90%] select-none"
              style={{ backgroundColor: '#252823', borderColor: '#D3BF9C', color: '#FAF6EB' }}
            >
              <div className="flex items-center gap-2">
                <span
                  className="w-2.5 h-2.5 rounded-full shrink-0"
                  style={{
                    backgroundColor:
                      zoneDrawType === 'KEEP_OUT'
                        ? '#DC2626'
                        : zoneDrawType === 'SPEED_ZONE'
                          ? '#D97706'
                          : '#E11D48',
                  }}
                />
                <span className="font-semibold">
                  {zoneDrawShape === 'polygon'
                    ? rc('Click to add vertices ({0}/64)', [zoneDraft?.vertices?.length || 0])
                    : rc('Drag on the map to draw the zone')}
                </span>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                {zoneDrawShape === 'polygon' && (
                  <>
                    <button
                      type="button"
                      disabled={(zoneDraft?.vertices?.length || 0) < 3}
                      onClick={finishPolygon}
                      className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white font-bold text-xs cursor-pointer transition-all shadow-xs"
                    >
                      {rc("Finish drawing")}
                    </button>
                    <button
                      type="button"
                      disabled={!zoneDraft?.vertices?.length}
                      onClick={() => setZoneDraft((draft) => draft && { ...draft, vertices: draft.vertices.slice(0, -1) })}
                      className="px-2 py-1 rounded-lg bg-[#3F3F46] hover:bg-[#52525B] disabled:opacity-40 text-white text-xs cursor-pointer transition-colors"
                      title={rc("Undo last vertex")}
                    >
                      {rc("Undo last vertex")}
                    </button>
                  </>
                )}
                <button
                  type="button"
                  onClick={() => { setZoneDrawType(null); setZoneDraft(null); }}
                  className="px-2 py-1 rounded-lg border border-[#71717A] hover:bg-[#3F3F46] text-[#D4D4D8] text-xs cursor-pointer transition-colors"
                  title={rc("Cancel drawing (Esc)")}
                >
                  {rc("Cancel (Esc)")}
                </button>
              </div>
            </div>
          )}

          {/* Thanh huong dan dieu huong truc quan & HUD Trang thai Vung cua Robot */}
          <div className="absolute top-3 right-4 z-10 flex flex-col items-end gap-1.5 select-none pointer-events-none">
            <div
              className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg border shadow-xs text-xs font-medium backdrop-blur-xs"
              style={{ backgroundColor: '#F2ECE1', borderColor: '#D3BF9C', color: '#252823' }}
            >
              {isMapEditing ? (
                <span title={rc("Map editing mode")}>
                  <Move className="w-3.5 h-3.5 text-amber-700" />
                </span>
              ) : (
                <span title={rc("Click the map to navigate")}>
                  <Navigation className="w-3.5 h-3.5 text-[#4E4A42]" />
                </span>
              )}
              <span
                className="font-mono font-bold px-1.5 py-0.5 rounded border text-[11px]"
                style={{ backgroundColor: '#FAF6EB', borderColor: '#D3BF9C', color: '#252823' }}
                title={rc("Current robot position")}
              >
                {robotPose.x}m, {robotPose.y}m · {linearSpeed.toFixed(2)} m/s
              </span>
              {/* Chip HUD Trang thai Vung hien tai cua Robot */}
              {activeRobotZone ? (
                <span
                  className={`flex items-center gap-1 px-1.5 py-0.5 rounded font-mono font-bold text-[10px] border shadow-2xs ${activeRobotZone.type === 'KEEP_OUT'
                      ? 'bg-red-100 text-red-800 border-red-300 animate-pulse'
                      : activeRobotZone.type === 'SPEED_ZONE' || activeRobotZone.type === 'SLOW_SPEED'
                        ? 'bg-amber-100 text-amber-900 border-amber-300'
                        : 'bg-rose-100 text-rose-800 border-rose-300'
                    }`}
                  title={
                    activeRobotZone.type === 'KEEP_OUT'
                      ? rc("Robot is in a keep-out zone")
                      : activeRobotZone.type === 'SPEED_ZONE' || activeRobotZone.type === 'SLOW_SPEED'
                        ? rc('Robot is in a speed-limit zone ({0} m/s)', [activeRobotZone.speed_limit || 0.20])
                        : rc("Robot is in a no-stop zone")
                  }
                >
                  {activeRobotZone.type === 'KEEP_OUT' && <Ban className="w-3 h-3 text-red-600" />}
                  {(activeRobotZone.type === 'SPEED_ZONE' || activeRobotZone.type === 'SLOW_SPEED') && (
                    <Gauge className="w-3 h-3 text-amber-600" />
                  )}
                  {activeRobotZone.type === 'NO_STOP' && <AlertTriangle className="w-3 h-3 text-rose-600" />}
                  <span>
                    {activeRobotZone.type === 'KEEP_OUT'
                      ? rc("Keep out")
                      : activeRobotZone.type === 'SPEED_ZONE' || activeRobotZone.type === 'SLOW_SPEED'
                        ? `${activeRobotZone.speed_limit || 0.20}m/s`
                        : rc("No stopping")}
                  </span>
                </span>
              ) : (
                <span
                  className="px-1.5 py-0.5 rounded font-mono text-[9.5px] border font-bold"
                  style={{ backgroundColor: '#FAF6EB', borderColor: '#D3BF9C', color: '#4E4A42' }}
                  title={rc('Robot is in the unrestricted area')}
                >
                  {rc('Unrestricted')}
                </span>
              )}
            </div>

            {/* Toast Cảnh Báo An Toàn Vùng (Nổi khi vi phạm hoặc click vùng cấm) */}
            {zoneAlert && (
              <div
                role="status"
                className="pointer-events-auto flex items-center gap-2 px-3 py-1.5 rounded-lg border shadow-md text-xs font-semibold animate-fadeIn max-w-md"
                style={{
                  backgroundColor: zoneAlert.type === 'error' ? '#FEF2F2' : '#FFFBEB',
                  borderColor: zoneAlert.type === 'error' ? '#FCA5A5' : '#FCD34D',
                  color: zoneAlert.type === 'error' ? '#991B1B' : '#92400E',
                }}
              >
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span className="text-[11px] leading-tight flex-1">{zoneAlert.message}</span>
                <button
                  type="button"
                  onClick={() => setZoneAlert(null)}
                  aria-label={language === 'VI' ? 'Đóng thông báo' : 'Dismiss notification'}
                  className="p-1 rounded hover:bg-black/5 cursor-pointer shrink-0"
                >
                  <X className="w-3 h-3" />
                </button>
              </div>
            )}
          </div>

          {guestScene && guestPlayback.view && (
            <SimulatorGuestJourney scene={guestScene} playback={guestPlayback.view} paused={isPaused}
              workflowName={activeWorkflow.name} index={currentStepIndex} total={steps.length}
              language={language}
              onChoose={(optionId) => guestPlayback.choose({ type: OUTCOME.CHOSEN, optionId })}
              onCancel={() => guestPlayback.choose({ type: OUTCOME.CANCEL })} />
          )}
          {requestPhase && !isPaused && (
            <div className="absolute bottom-6 left-1/2 -translate-x-1/2 z-30 w-[min(440px,94%)] max-h-[90%] overflow-y-auto rounded-xl border bg-white p-4 shadow-xl">
              <WorkflowGuestRequestPanel key={activeStep.step_id + ':' + stepRun} workflowId={activeWorkflow.id} step={activeStep}
                followUpConfirmation={hasFollowUpConfirmationStep(steps, currentStepIndex)}
                phase={requestPhase} session={guestRequest} setSession={setGuestRequest} preview english={language === 'EN'}
                onNext={() => handleStepFinish()} onCancel={handleStopSim} />
            </div>
          )}
          {/* KHUNG LUA CHON CUA KHACH (BUOC CHOICE) - dung chung voi man hinh robot */}
          {!guestScene && activeStep?.type === 'CHOICE' && (
            <div
              className="absolute bottom-16 left-1/2 -translate-x-1/2 z-30 w-[min(520px,92%)] rounded-2xl border shadow-2xl p-3 bg-white/95 backdrop-blur-xs"
              style={{ borderColor: '#D3BF9C' }}
            >
              <KioskChoicePrompt
                step={activeStep}
                disabled={isPaused}
                remainingSec={Math.ceil((getChoiceTimeoutSec(activeStep) * (100 - stepProgress)) / 100)}
                onChoose={(optionId) => handleStepFinish({ type: OUTCOME.CHOSEN, optionId })}
                onCancel={() => handleStepFinish({ type: OUTCOME.CANCEL })}
              />
            </div>
          )}

          {/* FLOATING ZOOM CONTROLS (PHÓNG TO / THU NHỎ / RESET ZOOM TRÊN BẢN ĐỒ) */}
          <div
            className="absolute bottom-4 right-4 z-20 flex items-center gap-1 p-1 rounded-xl border shadow-lg backdrop-blur-xs select-none"
            style={{ backgroundColor: 'rgba(255, 255, 255, 0.95)', borderColor: '#D3BF9C' }}
          >
            <button
              type="button"
              onClick={handleZoomOut}
              disabled={zoomScale <= 0.75}
              className="w-7 h-7 rounded-lg flex items-center justify-center text-[#252823] hover:bg-[#FAF6EB] disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer transition-colors"
              title={rc("Zoom out")}
            >
              <ZoomOut className="w-3.5 h-3.5" />
            </button>

            <button
              type="button"
              onClick={handleResetZoom}
              className="h-7 px-2 rounded-lg font-mono font-bold text-[11px] text-[#252823] hover:bg-[#FAF6EB] cursor-pointer transition-colors"
              title={rc("Reset zoom")}
            >
              {Math.round(zoomScale * 100)}%
            </button>

            <button
              type="button"
              onClick={handleZoomIn}
              disabled={zoomScale >= 2.5}
              className="w-7 h-7 rounded-lg flex items-center justify-center text-[#252823] hover:bg-[#FAF6EB] disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer transition-colors"
              title={rc("Zoom in")}
            >
              <ZoomIn className="w-3.5 h-3.5" />
            </button>

            <div className="w-px h-4 bg-[#E2D8C8] mx-0.5" />

            <button
              type="button"
              onClick={handleResetZoom}
              className="w-7 h-7 rounded-lg flex items-center justify-center text-[#252823] hover:bg-[#FAF6EB] cursor-pointer transition-colors"
              title={rc("Fit map to view")}
            >
              <Maximize2 className="w-3.5 h-3.5" />
            </button>
          </div>

          <svg
            ref={svgRef}
            viewBox={dynamicViewBox}
            onClick={handleMapClick}
            onWheel={handleWheelZoom}
            onPointerDown={handleSvgPointerDown}
            onPointerMove={handleSvgPointerMove}
            onPointerUp={handleSvgPointerUp}
            className={`w-full h-full object-contain select-none ${isPanning
                ? 'cursor-grabbing'
                : dragState
                  ? 'cursor-grabbing'
                  : isZoneEditMode || selectedZone
                    ? 'cursor-default'
                    : 'cursor-crosshair'
              }`}
          >
            <defs>
              {/* Pattern soc cheo do nhe cho KEEP_OUT */}
              <pattern id="keepoutStripes" width="16" height="16" patternTransform="rotate(45 0 0)" patternUnits="userSpaceOnUse">
                <line x1="0" y1="0" x2="0" y2="16" stroke="#EF4444" strokeWidth="2" opacity="0.16" />
              </pattern>
              {/* Pattern cham ho phach nhe cho SPEED_ZONE */}
              <pattern id="speedZonePattern" width="14" height="14" patternUnits="userSpaceOnUse">
                <circle cx="3" cy="3" r="1.5" fill="#F59E0B" opacity="0.18" />
              </pattern>
              {/* Pattern soc cheo do hong nhe cho NO_STOP */}
              <pattern id="nostopStripes" width="14" height="14" patternTransform="rotate(-45 0 0)" patternUnits="userSpaceOnUse">
                <line x1="0" y1="0" x2="0" y2="14" stroke="#F43F5E" strokeWidth="2" opacity="0.16" />
              </pattern>
            </defs>

            <rect x="0" y="0" width="560" height="385" fill="#F7F3EA" />


            <LobbyFloorPlan />
            {/* LOP 3 VUNG CHUC NANG (KEEP-OUT, SPEED ZONE, NO-STOP) TRUOC MAT BANG SAU TUONG SAN */}
            {showZones &&
              zones.map((zone) => {
                const rect = zoneToSvgRect(zone);
                const ZoneShape = isPolygonZone(zone) ? 'polygon' : 'rect';
                const shapeProps = isPolygonZone(zone)
                  ? { points: zone.vertices.map((p) => `${35 + p.x * 25},${35 + (12.60 - p.y) * 25}`).join(' ') }
                  : { ...rect, transform: `rotate(${-Number(zone.yaw || 0)}, ${rect.x + rect.width / 2}, ${rect.y + rect.height / 2})` };
                const isKeepOut = zone.type === 'KEEP_OUT';
                const isSpeed = zone.type === 'SPEED_ZONE' || zone.type === 'SLOW_SPEED';
                const isSelected = isMapEditing && selectedZone?.id === zone.id;
                const isDraggingThis = dragState?.zoneId === zone.id;

                const fillPattern = isKeepOut
                  ? 'url(#keepoutStripes)'
                  : isSpeed
                    ? 'url(#speedZonePattern)'
                    : 'url(#nostopStripes)';

                const strokeColor = isKeepOut ? '#F87171' : isSpeed ? '#FBBF24' : '#FB7185';
                const bgTint = isKeepOut
                  ? 'rgba(239, 68, 68, 0.05)'
                  : isSpeed
                    ? 'rgba(245, 158, 11, 0.05)'
                    : 'rgba(244, 63, 94, 0.05)';


                const isZoneInteractable = isMapEditing && !zoneDrawType;

                return (
                  <g
                    key={zone.id}
                    data-zone="true"
                    data-zone-id={zone.id}
                    onPointerDown={(e) => {
                      if (isZoneInteractable) {
                        handleZonePointerDown(e, zone, 'MOVE');
                      }
                    }}
                    onPointerUp={(e) => {
                      handleSvgPointerUp(e);
                    }}
                    onClick={(e) => handleZoneClick(e, zone)}
                    className={`select-none transition-opacity ${!isZoneInteractable
                        ? 'pointer-events-none'
                        : isDraggingThis
                          ? 'cursor-grabbing opacity-90 pointer-events-auto'
                          : isSelected
                            ? 'cursor-grab hover:opacity-95 pointer-events-auto'
                            : 'cursor-pointer hover:opacity-95 pointer-events-auto'
                      }`}
                  >
                    {/* Nen mau tint nhe */}
                    <ZoneShape
                      {...shapeProps}
                      fill={bgTint}
                      style={{ pointerEvents: isZoneInteractable ? 'all' : 'none' }}
                    />
                    {/* Lop hoa van pattern */}
                    <ZoneShape
                      {...shapeProps}
                      fill={fillPattern}
                      style={{ pointerEvents: 'none' }}
                    />
                    {/* Vien bao net dut ky thuat */}
                    <ZoneShape
                      {...shapeProps}
                      fill="none"
                      stroke={strokeColor}
                      strokeWidth={isSelected ? '2' : '1.2'}
                      strokeDasharray={isKeepOut ? '6 4' : isSpeed ? '5 3' : '4 3'}
                      strokeOpacity="0.75"
                      style={{ pointerEvents: 'none' }}
                    />

                    {/* Chú thích vùng bằng ICON và MÀU RIÊNG ở góc trên bên phải của vùng (Click vao Icon de chon va sua Vung) */}
                    <g
                      transform={`translate(${rect.x + rect.width - (isSpeed ? 26 : 16)}, ${rect.y + 4})`}
                      className="select-none cursor-pointer group"
                      style={{ pointerEvents: isZoneInteractable ? 'auto' : 'none' }}
                      onClick={(e) => {
                        if (!isZoneInteractable || e.shiftKey) return;
                        e.stopPropagation();
                        const nextSelected = isSelected ? null : zone;
                        setSelectedZone(nextSelected);
                        setIsZoneEditMode(Boolean(nextSelected));
                      }}
                      title={`Click vào Icon để chọn và chỉnh sửa Vùng: ${zone.name}`}
                    >
                      {isKeepOut && (
                        <g filter="drop-shadow(0 1px 2px rgba(0,0,0,0.20))">
                          {/* Vòng nền đỏ riêng biệt */}
                          <circle cx="6.5" cy="6.5" r="6" fill="#DC2626" />
                          {/* Icon Cấm Vào (Ban / Circle Slash) */}
                          <circle cx="6.5" cy="6.5" r="3.8" fill="none" stroke="#FFFFFF" strokeWidth="1.1" />
                          <line x1="3.8" y1="3.8" x2="9.2" y2="9.2" stroke="#FFFFFF" strokeWidth="1.1" />
                        </g>
                      )}
                      {!isKeepOut && !isSpeed && (
                        <g filter="drop-shadow(0 1px 2px rgba(0,0,0,0.20))">
                          {/* Vòng nền hồng đỏ riêng biệt */}
                          <circle cx="6.5" cy="6.5" r="6" fill="#E11D48" />
                          {/* Icon Cấm Dừng (Stop / Octagon Hand) */}
                          <polygon points="4.5,2.5 8.5,2.5 10.5,4.5 10.5,8.5 8.5,10.5 4.5,10.5 2.5,8.5 2.5,4.5" fill="#FFFFFF" />
                          <rect x="4.5" y="5.8" width="4" height="1.2" rx="0.3" fill="#E11D48" />
                        </g>
                      )}
                      {isSpeed && (
                        <g filter="drop-shadow(0 1px 2px rgba(0,0,0,0.20))">
                          {/* Pill badge nền cam hổ phách */}
                          <rect x="0" y="0" width="24" height="12" rx="6" fill="#D97706" />
                          {/* Gauge arc & needle */}
                          <path d="M 4 8.5 A 3 3 0 1 1 9 8.5" fill="none" stroke="#FFFFFF" strokeWidth="0.9" strokeLinecap="round" />
                          <line x1="6.5" y1="6.5" x2="8" y2="5" stroke="#FFFFFF" strokeWidth="0.9" strokeLinecap="round" />
                          <text
                            x="16"
                            y="8.5"
                            textAnchor="middle"
                            fill="#FFFFFF"
                            className="text-[5.5px] font-mono font-bold"
                            fontFamily="sans-serif"
                          >
                            {zone.speed_limit || 0.2}
                          </text>
                        </g>
                      )}
                    </g>

                    {/* TAY NAM GOC VUONG MINI FIGMA/CAD (6x6px trang vien xam dam, thanh lich, khong hinh tron, khong hao quang) */}
                    {isSelected && !isPolygonZone(zone) && (
                      <g className="zone-resize-handles">
                        {Object.entries(zoneCorners(zone)).map(([corner, position]) => {
                          const point = meterToSvg(position.x, position.y);
                          const handle = { cx: point.x, cy: point.y, type: `RESIZE_${corner.toUpperCase()}`,
                            cursor: ['nw', 'se'].includes(corner) ? 'cursor-nwse-resize' : 'cursor-nesw-resize' };
                          return (
                          <g key={handle.type}>
                            {/* Vung nhan click tang hinh de de trỏ chuot */}
                            <rect
                              x={handle.cx - 8}
                              y={handle.cy - 8}
                              width="16"
                              height="16"
                              fill="transparent"
                              className={`${handle.cursor} select-none`}
                              onPointerDown={(e) => {
                                e.stopPropagation();
                                handleZonePointerDown(e, zone, handle.type);
                              }}
                            />
                            {/* Mau vuong mini Figma style: 6x6px trang vien xam dam */}
                            <rect
                              x={handle.cx - 3}
                              y={handle.cy - 3}
                              width="6"
                              height="6"
                              rx="1"
                              fill="#FFFFFF"
                              stroke="#252823"
                              strokeWidth="1.2"
                              className={`pointer-events-none ${handle.cursor}`}
                            />
                          </g>
                        ); })}
                      </g>
                    )}

                    {/* TAY NAM DINH & CANH CUA POLYGON KHI DUOC CHON */}
                    {isSelected && isPolygonZone(zone) && (
                      <g className="polygon-vertex-handles">
                        {/* Edge hover: nút bấm thêm đỉnh tại cạnh */}
                        {zoneEdgeHover && zoneEdgeHover.zoneId === zone.id && (
                          <g
                            className="cursor-copy"
                            onPointerDown={(e) => {
                              e.stopPropagation();
                              e.preventDefault();
                              const result = insertZoneVertex(zone, zoneEdgeHover.edgeIndex, zoneEdgeHover.point);
                              if (result.error) {
                                onNotify(result.error, 'warning');
                                return;
                              }
                              const updated = result.zone;
                              setZones((prev) => prev.map((z) => (z.id === zone.id ? updated : z)));
                              setSelectedZone(updated);
                              setSelectedZoneVertex(result.vertexIndex);
                              setDragState({
                                type: 'ZONE_VERTEX',
                                zoneId: zone.id,
                                vertex: result.vertexIndex,
                                pointerId: e.pointerId,
                                startClientX: e.clientX,
                                startClientY: e.clientY,
                                initialZone: { ...updated },
                              });
                            }}
                          >
                            <circle
                              cx={zoneEdgeHover.svgPoint.x}
                              cy={zoneEdgeHover.svgPoint.y}
                              r="7"
                              fill="#0F172A"
                              stroke="#22D3EE"
                              strokeWidth="2"
                            />
                            <line
                              x1={zoneEdgeHover.svgPoint.x - 3}
                              y1={zoneEdgeHover.svgPoint.y}
                              x2={zoneEdgeHover.svgPoint.x + 3}
                              y2={zoneEdgeHover.svgPoint.y}
                              stroke="#22D3EE"
                              strokeWidth="1.5"
                            />
                            <line
                              x1={zoneEdgeHover.svgPoint.x}
                              y1={zoneEdgeHover.svgPoint.y - 3}
                              x2={zoneEdgeHover.svgPoint.x}
                              y2={zoneEdgeHover.svgPoint.y + 3}
                              stroke="#22D3EE"
                              strokeWidth="1.5"
                            />
                          </g>
                        )}

                        {/* Các đỉnh của Polygon (kéo thả hoặc chọn đỉnh để xóa) */}
                        {zone.vertices.map((v, vIdx) => {
                          const vSvg = meterToSvg(v.x, v.y);
                          const isSelectedV = selectedZoneVertex === vIdx;
                          return (
                            <g key={vIdx}>
                              {/* Hitbox lớn để dễ nhấn chuột */}
                              <circle
                                cx={vSvg.x}
                                cy={vSvg.y}
                                r="10"
                                fill="transparent"
                                className="cursor-crosshair select-none"
                                onPointerDown={(e) => {
                                  e.stopPropagation();
                                  e.preventDefault();
                                  setSelectedZoneVertex(vIdx);
                                  setDragState({
                                    type: 'ZONE_VERTEX',
                                    zoneId: zone.id,
                                    vertex: vIdx,
                                    pointerId: e.pointerId,
                                    startClientX: e.clientX,
                                    startClientY: e.clientY,
                                    initialZone: { ...zone },
                                  });
                                }}
                              />
                              {/* Nốt đỉnh hiển thị */}
                              <circle
                                cx={vSvg.x}
                                cy={vSvg.y}
                                r={isSelectedV ? 6 : 4}
                                fill={isSelectedV ? '#FBBF24' : '#FFFFFF'}
                                stroke={isSelectedV ? '#FFFFFF' : '#0891B2'}
                                strokeWidth={isSelectedV ? '2' : '1.5'}
                                className="pointer-events-none"
                              />
                            </g>
                          );
                        })}
                      </g>
                    )}
                  </g>
                );
              })}

            {/* POLYGON DRAFT: Hien thi cac dinh da chon khi dang ve da giac */}
            {isMapEditing && zoneDrawType && zoneDrawShape === 'polygon' && zoneDraft?.vertices && (() => {
              const ZONE_COLORS = { KEEP_OUT: '#F87171', SPEED_ZONE: '#FBBF24', NO_STOP: '#FB7185' };
              const color = ZONE_COLORS[zoneDrawType] || '#22D3EE';
              const toSvg = (p) => meterToSvg(p.x, p.y);
              const svgVerts = zoneDraft.vertices.map(toSvg);
              const cursorSvg = zoneDraft.cursor ? toSvg(zoneDraft.cursor) : null;
              const allPoints = cursorSvg ? [...svgVerts, cursorSvg] : svgVerts;
              return (
                <g style={{ pointerEvents: 'none' }}>
                  {/* Preview polygon fill */}
                  {allPoints.length >= 3 && (
                    <polygon
                      points={allPoints.map((p) => `${p.x},${p.y}`).join(' ')}
                      fill={`${color}25`}
                      stroke={color}
                      strokeWidth="1.5"
                      strokeDasharray="5,3"
                    />
                  )}
                  {/* Preview line from last vertex to cursor */}
                  {svgVerts.length >= 1 && cursorSvg && (
                    <line
                      x1={svgVerts[svgVerts.length - 1].x} y1={svgVerts[svgVerts.length - 1].y}
                      x2={cursorSvg.x} y2={cursorSvg.y}
                      stroke={color} strokeWidth="1.2" strokeDasharray="4,3"
                    />
                  )}
                  {/* Vertices dots */}
                  {svgVerts.map((p, i) => (
                    <circle key={i} cx={p.x} cy={p.y} r={i === 0 ? 5 : 3.5}
                      fill={i === 0 ? '#22D3EE' : '#FFFFFF'} stroke={color} strokeWidth="1.5" />
                  ))}
                  {/* Snap hint at first vertex */}
                  {svgVerts.length >= 3 && cursorSvg && (() => {
                    const dist = Math.hypot(cursorSvg.x - svgVerts[0].x, cursorSvg.y - svgVerts[0].y);
                    return dist < 15 ? (
                      <circle cx={svgVerts[0].x} cy={svgVerts[0].y} r="8"
                        fill="none" stroke="#22D3EE" strokeWidth="2" opacity="0.7" />
                    ) : null;
                  })()}
                </g>
              );
            })()}

            {/* CAC DIEM MOC ENDPOINTS TREN SA BAN - 3 LOAI CHUAN (WAYPOINT, CHARGER, PARK), HO TRO KEO THA & SUA TEN */}
            {endpoints.map((ep) => {
              const wpSvg = meterToSvg(ep.x, ep.y);
              const isTarget =
                currentPath?.targetPoint &&
                Math.abs(currentPath.targetPoint.x - ep.x) < 0.25 &&
                Math.abs(currentPath.targetPoint.y - ep.y) < 0.25;
              const isSelected = isMapEditing && selectedEndpoint?.id === ep.id;
              const isDraggingThis = dragEndpointState?.endpointId === ep.id;
              const isHovered = hoveredEndpointId === ep.id;
              const showLabel = isSelected || isDraggingThis || isHovered;

              const tmpl = getEndpointTemplateInfo(ep.type);
              const epColor = tmpl.color || '#252823';

              // Ten diem moc do nguoi dung dat (Ty le nho gon, tinh te)
              const nameText = ep.name || rc('Waypoint');
              const badgeWidth = Math.max(20, nameText.length * 2.5 + 8);
              const isTopHalf = ep.y > 3.0;
              const badgeOffsetY = isTopHalf ? 7.0 : -7.0;

              return (
                <g
                  key={ep.id}
                  data-endpoint="true"
                  data-endpoint-id={ep.id}
                  onMouseEnter={() => setHoveredEndpointId(ep.id)}
                  onMouseLeave={() => setHoveredEndpointId((prev) => (prev === ep.id ? null : prev))}
                  onPointerDown={(e) => handleEndpointPointerDown(e, ep)}
                  onPointerUp={(e) => { if (isMapEditing) handleSvgPointerUp(e); }}
                  onClick={(e) => {
                    if (zoneDrawType || e.shiftKey) return;
                    e.stopPropagation();
                    if (wasDraggingRef.current) return;
                    if (isMapEditing) {
                      setSelectedEndpoint(ep);
                      setSelectedZone(null);
                      setIsEndpointEditMode(true);
                    } else {
                      handleNavigateToGoal(ep.x, ep.y, ep.name);
                    }
                  }}
                  style={{ pointerEvents: zoneDrawType ? 'none' : 'auto' }}
                  className={`select-none ${isDraggingThis ? 'cursor-grabbing' : 'cursor-pointer'} group`}
                >
                  {/* 1. Vung nhan dien Pointer va Halo khi duoc chon */}
                  {isSelected && (
                    <circle
                      cx={wpSvg.x}
                      cy={wpSvg.y}
                      r="13"
                      fill={epColor}
                      fillOpacity="0.12"
                      stroke={epColor}
                      strokeOpacity="0.6"
                      strokeWidth="1.2"
                      strokeDasharray="3 2"
                      className="animate-pulse pointer-events-none"
                    />
                  )}

                  {/* Vung nhan dien tuong tac rong r=16 de de tro chuot / keo tha */}
                  <circle
                    cx={wpSvg.x}
                    cy={wpSvg.y}
                    r="16"
                    fill="transparent"
                    stroke="transparent"
                    className={isDraggingThis ? 'cursor-grabbing' : 'cursor-grab'}
                  />

                  {/* 2. Diem tron filled dac mau theo loai Endpoint (co vien trang tuong phan ro net) */}
                  <circle
                    cx={wpSvg.x}
                    cy={wpSvg.y}
                    r={isSelected ? 6.5 : isHovered ? 5.8 : 4.8}
                    fill={epColor}
                    stroke="#FFFFFF"
                    strokeWidth={isSelected ? '2.0' : isHovered ? '1.8' : '1.4'}
                    filter="drop-shadow(0 1px 3px rgba(0,0,0,0.20))"
                    className="transition-all duration-150"
                  />

                  {/* 4. The Nhan ten Endpoint - Ty le nho gon tinh te */}
                  {showLabel && (
                    <g
                      transform={`translate(${wpSvg.x}, ${wpSvg.y + badgeOffsetY})`}
                      className="cursor-pointer transition-all duration-150"
                    >
                      {/* Card nen trang / xam tinh gon */}
                      <rect
                        x={-badgeWidth / 2}
                        y="-3.8"
                        width={badgeWidth}
                        height="7.6"
                        rx="1.8"
                        fill={isSelected ? '#252823' : '#FFFFFF'}
                        stroke={isSelected ? epColor : '#E2D8C8'}
                        strokeWidth={isSelected ? '0.9' : '0.6'}
                        filter="drop-shadow(0 1px 2px rgba(0,0,0,0.14))"
                      />

                      {/* Dot mau phan biet loai Endpoint */}
                      <circle
                        cx={-badgeWidth / 2 + 2.8}
                        cy="0"
                        r="0.9"
                        fill={epColor}
                        className="pointer-events-none"
                      />

                      {/* Chu ten do nguoi dung dat */}
                      <text
                        x="1.5"
                        y="1.1"
                        textAnchor="middle"
                        fill={isSelected ? '#FFFFFF' : '#252823'}
                        className="text-[3.6px] font-semibold tracking-tight truncate pointer-events-none"
                        fontFamily="sans-serif"
                      >
                        {nameText.length > 24 ? nameText.slice(0, 22) + '...' : nameText}
                      </text>
                    </g>
                  )}
                </g>
              );
            })}

            {/* THE HIEN DUONG DI NE TUONG VA VAT CAN (OBSTACLE-AVOIDANCE TRAJECTORY) */}
            {currentPath?.waypoints?.length > 1 && (() => {
              const pathData = currentPath.waypoints
                .map((pt, idx) => {
                  const s = meterToSvg(pt.x, pt.y);
                  return `${idx === 0 ? 'M' : 'L'} ${s.x} ${s.y}`;
                })
                .join(' ');

              const curSvg = meterToSvg(robotPose.x, robotPose.y);
              const targetSvg = meterToSvg(
                currentPath.targetPoint.x,
                currentPath.targetPoint.y
              );
              const targetLabel = currentPath.label || rc('Destination');
              const labelWidth = Math.max(42, targetLabel.length * 3.8 + 10);

              // Tinh toan vet duong da lan banh qua (bam theo cac waypoints da di qua, tuyet doi khong ve duong thang cat xuyen tuong)
              const traveledPathData = (() => {
                const pts = currentPath.waypoints;
                const traveledPts = [pts[0]];
                let foundCurrentSeg = false;

                for (let i = 0; i < pts.length - 1; i++) {
                  const pA = pts[i];
                  const pB = pts[i + 1];
                  const segLen = Math.hypot(pB.x - pA.x, pB.y - pA.y);
                  if (segLen < 0.001) continue;

                  const vAx = robotPose.x - pA.x;
                  const vAy = robotPose.y - pA.y;
                  const vABx = pB.x - pA.x;
                  const vABy = pB.y - pA.y;
                  const proj = (vAx * vABx + vAy * vABy) / (segLen * segLen);

                  const clampedProj = Math.max(0, Math.min(1, proj));
                  const closestX = pA.x + clampedProj * vABx;
                  const closestY = pA.y + clampedProj * vABy;
                  const distToSeg = Math.hypot(robotPose.x - closestX, robotPose.y - closestY);

                  if (distToSeg < 0.6 && proj >= -0.15 && proj <= 1.05) {
                    traveledPts.push({ x: robotPose.x, y: robotPose.y });
                    foundCurrentSeg = true;
                    break;
                  } else {
                    traveledPts.push(pB);
                  }
                }

                if (!foundCurrentSeg && traveledPts.length > 0) {
                  traveledPts.push({ x: robotPose.x, y: robotPose.y });
                }

                return traveledPts
                  .map((pt, idx) => {
                    const s = meterToSvg(pt.x, pt.y);
                    return `${idx === 0 ? 'M' : 'L'} ${s.x} ${s.y}`;
                  })
                  .join(' ');
              })();

              return (
                <g>
                  {/* 1. Duong dan huong ne tuong (Polyline uon quanh qua cua mo - Mau nhat thanh lich) */}
                  <path
                    d={pathData}
                    fill="none"
                    stroke="#94A3B8"
                    strokeWidth="1.6"
                    strokeDasharray="4 3"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    opacity="0.55"
                  />

                  {/* 2. Vet duong robot da lan banh qua toi vi tri hien tai (Mau Slate nhat diu mat, khong bi dam den) */}
                  <path
                    d={traveledPathData}
                    fill="none"
                    stroke="#475569"
                    strokeWidth="2.0"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    opacity="0.65"
                  />

                  {/* 3. Vong tron dich den tinh gon gang */}
                  <g>
                    <circle
                      cx={targetSvg.x}
                      cy={targetSvg.y}
                      r="10"
                      fill="rgba(71, 85, 105, 0.04)"
                      stroke="#64748B"
                      strokeWidth="1.2"
                      strokeDasharray="3 3"
                      strokeOpacity="0.55"
                    />
                    <g transform={`translate(${targetSvg.x}, ${targetSvg.y - 9.5})`}>
                      <rect
                        x={-labelWidth / 2}
                        y="-5"
                        width={labelWidth}
                        height="10"
                        rx="2"
                        fill="#334155"
                        fillOpacity="0.92"
                        stroke="#475569"
                        strokeWidth="0.8"
                        filter="drop-shadow(0 1px 2px rgba(0,0,0,0.10))"
                      />
                      <text
                        x="0"
                        y="1.8"
                        textAnchor="middle"
                        className="text-[5.2px] font-bold fill-white tracking-wide"
                        fontFamily="sans-serif"
                      >
                        {targetLabel}
                      </text>
                    </g>
                  </g>
                </g>
              );
            })()}

            <SimulatorGuestMarker guest={simulatedGuest.guest} language={language} ticket={guestRequest.ticket} scripted={isGuestDemo} />

            {/* ROBOT MARKER KEM BONG BONG ACTION HUD THONG MINH TREN DAU ROBOT */}
            {(() => {
              const robotSvg = meterToSvg(robotPose.x, robotPose.y);
              const svgAngle = -(robotPose.yaw * 180) / Math.PI;

              return (
                <g transform={`translate(${robotSvg.x}, ${robotSvg.y})`} pointerEvents="none" role="img" aria-label="Robot">
                  {/* BONG BONG TRANG THAI TINH GON TREN DAU ROBOT (Ty le nho gon, tinh te) */}
                  {(() => {
                    const statusText = robotStatus.label;
                    const pillWidth = Math.max(46, statusText.length * 4.2 + 14);
                    return (
                      <g transform="translate(0, -12)" className="pointer-events-none select-none">
                        {/* Card nen trang tinh te */}
                        <rect
                          x={-pillWidth / 2}
                          y="-5.5"
                          width={pillWidth}
                          height="11"
                          rx="2.5"
                          fill="#FFFFFF"
                          stroke="#E2D8C8"
                          strokeWidth="0.8"
                          filter="drop-shadow(0 1px 3px rgba(0,0,0,0.12))"
                        />
                        {/* Mui ten tro xuong robot */}
                        <polygon points="-2,5.5 2,5.5 0,8.5" fill="#FFFFFF" stroke="#E2D8C8" strokeWidth="0.8" />
                        <line x1="-1.8" y1="5.5" x2="1.8" y2="5.5" stroke="#FFFFFF" strokeWidth="1.2" />

                        {/* Dot trang thai nho */}
                        <circle
                          cx={-pillWidth / 2 + 5.5}
                          cy="0"
                          r="1.6"
                          fill={robotStatus.dotColor}
                          className={robotStatus.isMoving ? 'animate-pulse' : ''}
                        />

                        {/* Chu trang thai cua robot */}
                        <text
                          x="2"
                          y="1.8"
                          textAnchor="middle"
                          className="text-[5.5px] font-bold tracking-wider uppercase"
                          fill="#252823"
                          fontFamily="sans-serif"
                        >
                          {statusText}
                        </text>
                      </g>
                    );
                  })()}

                  {/* Robot hinh chu nhat mau xam don gian, toi gian ky thuat (Kich thuoc nho gon hon) */}
                  <g transform={`rotate(${svgAngle})`}>
                    {/* 2 Banh xe mau xam den o 2 ben hong xe */}
                    <rect x="-5" y="-8.5" width="10" height="2.2" rx="0.5" fill="#252823" />
                    <rect x="-5" y="6.3" width="10" height="2.2" rx="0.5" fill="#252823" />

                    {/* Than xe hinh chu nhat mau xam toi gian */}
                    <rect
                      x="-8"
                      y="-6"
                      width="16"
                      height="12"
                      rx="2"
                      fill="#64748b"
                      stroke="#334155"
                      strokeWidth="1.2"
                      filter="drop-shadow(0 1px 3px rgba(0,0,0,0.15))"
                    />

                    {/* Tam LiDAR nho mau xam dam */}
                    <circle cx="-2" cy="0" r="2.2" fill="#334155" stroke="#94a3b8" strokeWidth="0.6" />
                    <circle cx="-2" cy="0" r="0.8" fill="#cbd5e1" />

                    {/* Mui ten chi huong dau xe (+X) mau trang tinh gon */}
                    <polygon points="6,0 3,-2.2 3,2.2" fill="#ffffff" />
                  </g>
                </g>
              );
            })()}
          </svg>

          {/* FLOATING ACTION BAR TINH GON O DUOI DAY SA BAN (EDIT ZONE & DRAG/RESIZE) */}
          {isMapEditing && selectedZone && (
            <div
              className="absolute bottom-4 left-1/2 -translate-x-1/2 z-20 flex items-center flex-nowrap whitespace-nowrap gap-2 px-3.5 py-1.5 rounded-xl border shadow-2xl backdrop-blur-md animate-fadeIn text-xs max-w-[95%] overflow-x-auto select-none"
              style={{ backgroundColor: '#FFFFFF', borderColor: '#D3BF9C', color: '#252823' }}
            >
              {/* 1. Loai Vung Dropdown */}
              <div className="flex items-center gap-1.5 shrink-0">
                <span
                  className="w-2.5 h-2.5 rounded-full shrink-0"
                  style={{
                    backgroundColor:
                      selectedZone.type === 'KEEP_OUT'
                        ? '#DC2626'
                        : selectedZone.type === 'SPEED_ZONE' || selectedZone.type === 'SLOW_SPEED'
                          ? '#D97706'
                          : '#E11D48',
                  }}
                />
                <select
                  value={
                    selectedZone.type === 'SLOW_SPEED' ? 'SPEED_ZONE' : selectedZone.type || 'KEEP_OUT'
                  }
                  onChange={(e) => handleUpdateSelectedZone('type', e.target.value)}
                  disabled={isSavingMap}
                  className="px-2 py-1 rounded-lg font-bold text-[11px] border focus:outline-none cursor-pointer"
                  style={{ backgroundColor: '#FAF6EB', borderColor: '#D3BF9C', color: '#252823' }}
                >
                  <option value="KEEP_OUT">{rc("Keep-out zone")}</option>
                  <option value="SPEED_ZONE">{rc("Speed-limit zone")}</option>
                  <option value="NO_STOP">{rc("No-stop zone")}</option>
                </select>
              </div>

              {/* 2. Sua Ten Vung Inline */}
              <div className="flex items-center gap-1 shrink-0">
                <input
                  type="text"
                  value={selectedZone.name || ''}
                  onChange={(e) => handleUpdateSelectedZone('name', e.target.value)}
                  disabled={isSavingMap}
                  placeholder={rc('Zone name')}
                  className="w-36 sm:w-44 px-2 py-1 rounded-lg text-xs font-semibold border focus:outline-none"
                  style={{ backgroundColor: '#FAF6EB', borderColor: '#D3BF9C', color: '#252823' }}
                />
              </div>

              {/* 3. Neu la Speed Zone: Cho sua van toc toi da */}
              {(selectedZone.type === 'SPEED_ZONE' || selectedZone.type === 'SLOW_SPEED') && (
                <div className="flex items-center gap-1 text-[11px] font-mono shrink-0">
                  <span className="text-[#4E4A42]">{rc("Maximum")}</span>
                  <input
                    type="number"
                    step="0.05"
                    min="0.05"
                    max="1.0"
                    value={selectedZone.speed_limit || 0.2}
                    onChange={(e) => handleUpdateSelectedZone('speed_limit', parseFloat(e.target.value) || 0.2)}
                    disabled={isSavingMap}
                    className="w-14 px-1.5 py-1 rounded-lg text-xs font-bold text-center border focus:outline-none"
                    style={{ backgroundColor: '#FAF6EB', borderColor: '#D3BF9C', color: '#D97706' }}
                  />
                  <span className="text-[#4E4A42]">m/s</span>
                </div>
              )}

              {/* 4. Thong so toa do & O nhap kich thuoc hoac thong tin dinh Polygon */}
              {isPolygonZone(selectedZone) ? (
                <div
                  className="flex items-center gap-2 px-2 py-1 rounded-lg font-mono text-[11px] border shrink-0"
                  style={{ backgroundColor: '#FAF6EB', borderColor: '#E0D0B4', color: '#252823' }}
                >
                  <span className="font-bold text-[#0891B2]">{rc("Polygon")} · {rc("{0} vertices", [selectedZone.vertices.length])}</span>
                  {selectedZoneVertex !== null ? (
                    <span className="font-bold text-amber-700">{rc('Vertex {0} selected', [selectedZoneVertex + 1])}</span>
                  ) : (
                    <span className="text-[#4E4A42] text-[10px]">{rc("Select a vertex to move or delete it. Select an edge to add one.")}</span>
                  )}
                </div>
              ) : (
                <div
                  className="flex items-center gap-1.5 px-2 py-1 rounded-lg font-mono text-[10.5px] border shrink-0"
                  style={{ backgroundColor: '#FAF6EB', borderColor: '#E0D0B4', color: '#252823' }}
                >
                  <span className="text-[#4E4A42]">{rc("Centre")}</span>
                  <span className="font-bold">({Number(selectedZone.x).toFixed(1)}m, {Number(selectedZone.y).toFixed(1)}m)</span>
                  <span className="text-[#4E4A42] ml-1">KT:</span>
                  <input
                    type="number"
                    step="0.1"
                    min="0.4"
                    max="8.0"
                    value={selectedZone.width || 2.0}
                    onChange={(e) => handleUpdateSelectedZone('width', Math.max(0.3, parseFloat(e.target.value) || 0.4))}
                    disabled={isSavingMap}
                    className="w-12 px-1 py-0.5 rounded text-center font-bold border focus:outline-none"
                    style={{ backgroundColor: '#FFFFFF', borderColor: '#D3BF9C', color: '#252823' }}
                    title={rc("Zone width (m)")}
                  />
                  <span className="text-[#4E4A42]">×</span>
                  <input
                    type="number"
                    step="0.1"
                    min="0.4"
                    max="8.0"
                    value={selectedZone.height || 2.0}
                    onChange={(e) => handleUpdateSelectedZone('height', Math.max(0.3, parseFloat(e.target.value) || 0.4))}
                    disabled={isSavingMap}
                    className="w-12 px-1 py-0.5 rounded text-center font-bold border focus:outline-none"
                    style={{ backgroundColor: '#FFFFFF', borderColor: '#D3BF9C', color: '#252823' }}
                    title={rc("Zone height (m)")}
                  />
                  <span className="text-[#4E4A42]">m</span>
                </div>
              )}

              {/* Nut xoa dinh dang chon (cho Polygon Zone) */}
              {isPolygonZone(selectedZone) && selectedZoneVertex !== null && (
                <button
                  type="button"
                  onClick={handleDeleteSelectedVertex}
                  disabled={isSavingMap || selectedZone.vertices.length <= 3}
                  className="px-2 py-1 rounded-lg border text-red-600 bg-red-50 hover:bg-red-100 border-red-200 cursor-pointer transition-colors flex items-center gap-1 text-[11px] font-semibold disabled:opacity-40 disabled:cursor-not-allowed shrink-0"
                  title={rc("Delete this vertex. At least 3 vertices are required.")}
                >
                  <MinusCircle className="w-3.5 h-3.5" />
                  <span>Xóa đỉnh #{selectedZoneVertex + 1}</span>
                </button>
              )}

              {/* 5. Nut Dat lai vi tri mac dinh ban dau (neu la vung mac dinh) */}
              {SIMULATOR_HOTEL_ZONES.some((d) => d.id === selectedZone.id) && (
                <button
                  type="button"
                  disabled={isSavingMap}
                  onClick={() => {
                    const def = SIMULATOR_HOTEL_ZONES.find((d) => d.id === selectedZone.id);
                    if (def) {
                      const next = zones.map((z) => (z.id === def.id ? { ...def } : z));
                      setZones(next);
                      setSelectedZone(def);
                      onNotify(`Đã đặt lại vị trí mặc định cho "${def.name}".`, 'info');
                    }
                  }}
                  className="p-1.5 rounded-lg border text-[#4E4A42] hover:text-[#252823] hover:bg-[#FAF6EB] border-[#D3BF9C] cursor-pointer transition-colors shrink-0"
                  title={rc("Restore the default zone position")}
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                </button>
              )}

              <button
                type="button"
                onClick={handleSaveZones}
                disabled={isSavingMap || !hasUnsavedZones || Boolean(dragState)}
                className={MAP_SAVE_BUTTON}
              >
                {rc(isSavingZones ? 'Saving…' : 'Save zones')}
              </button>

              {/* 6. Nut Xoa Vung (Delete Zone) */}
              <button
                type="button"
                disabled={isSavingMap}
                onClick={() => handleDeleteZone(selectedZone.id)}
                className="p-1.5 rounded-lg border text-red-600 hover:text-red-700 bg-red-50 hover:bg-red-100 border-red-200 cursor-pointer transition-colors shrink-0"
                title={rc("Delete zone")}
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>

              {/* 7. Nut Hoan tat / Dong che do sua */}
              <button
                type="button"
                onClick={() => {
                  setSelectedZone(null);
                  setIsZoneEditMode(false);
                }}
                className="p-1.5 rounded-lg border text-[#4E4A42] hover:text-[#252823] hover:bg-[#FAF6EB] border-transparent hover:border-[#D3BF9C] cursor-pointer transition-colors shrink-0"
                title={rc("Close")}
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {/* FLOATING ACTION BAR TINH GON O DUOI DAY SA BAN (EDIT ENDPOINT: DAT TEN, LOAI, TOA DO, DIEN DEN, XOA) */}
          {isMapEditing && selectedEndpoint && (
            <div
              className="absolute bottom-4 left-1/2 -translate-x-1/2 z-20 flex items-center flex-nowrap whitespace-nowrap gap-2 px-3.5 py-1.5 rounded-xl border shadow-2xl backdrop-blur-md animate-fadeIn text-xs max-w-[95%] overflow-x-auto select-none"
              style={{ backgroundColor: '#FFFFFF', borderColor: '#D3BF9C', color: '#252823' }}
            >
              {/* 1. Loai Endpoint Dropdown (3 Loai Chuan: WAYPOINT, CHARGER, PARK) */}
              <div className="flex items-center gap-1.5 shrink-0">
                <span
                  className="w-2.5 h-2.5 rounded-full shrink-0"
                  style={{ backgroundColor: getEndpointTemplateInfo(selectedEndpoint.type).color }}
                />
                <select
                  value={getEndpointTemplateInfo(selectedEndpoint.type).type}
                  onChange={(e) => handleUpdateSelectedEndpoint('type', e.target.value)}
                  disabled={isSavingMap}
                  className="px-2 py-1 rounded-lg font-bold text-[11px] border focus:outline-none cursor-pointer"
                  style={{ backgroundColor: '#FAF6EB', borderColor: '#D3BF9C', color: '#252823' }}
                >
                  {OTTO_ENDPOINT_TEMPLATES.map((tmpl) => (
                    <option key={tmpl.type} value={tmpl.type}>
                      {tmpl.label}
                    </option>
                  ))}
                </select>
              </div>

              {/* 2. Dat ten cho cho do Inline */}
              <div className="flex items-center gap-1 shrink-0">
                <input
                  type="text"
                  value={selectedEndpoint.name || ''}
                  onChange={(e) => handleUpdateSelectedEndpoint('name', e.target.value)}
                  disabled={isSavingMap}
                  placeholder={rc("Waypoint name")}
                  className="w-40 sm:w-56 px-2 py-1 rounded-lg text-xs font-semibold border focus:outline-none"
                  style={{ backgroundColor: '#FAF6EB', borderColor: '#D3BF9C', color: '#252823' }}
                />
              </div>

              {/* 3. Thong so toa do realtime */}
              <div
                className="flex items-center gap-1 px-2 py-1 rounded-lg font-mono text-[10.5px] border shrink-0"
                style={{ backgroundColor: '#FAF6EB', borderColor: '#E0D0B4', color: '#252823' }}
              >
                <span className="text-[#4E4A42]">{rc("Coordinates")}</span>
                <span className="font-bold">
                  ({Number(selectedEndpoint.x).toFixed(2)}m, {Number(selectedEndpoint.y).toFixed(2)}m)
                </span>
              </div>

              <button
                type="button"
                onClick={saveDirtyEndpoints}
                disabled={isSavingMap || !hasUnsavedEndpoints || Boolean(dragEndpointState)}
                className={MAP_SAVE_BUTTON}
              >
                {rc(isSavingEndpoints ? 'Saving…' : 'Save waypoints')}
              </button>

              <button
                type="button"
                disabled={isSavingMap}
                onClick={() => handleDeleteEndpoint(selectedEndpoint.id)}
                className="p-1.5 rounded-lg border text-red-600 hover:text-red-700 bg-red-50 hover:bg-red-100 border-red-200 cursor-pointer transition-colors shrink-0"
                title={rc("Delete waypoint")}
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>

              {/* 6. Nut Hoan tat / Dong che do sua */}
              <button
                type="button"
                onClick={() => {
                  setSelectedEndpoint(null);
                  setIsEndpointEditMode(false);
                }}
                className="p-1.5 rounded-lg border text-[#4E4A42] hover:text-[#252823] hover:bg-[#FAF6EB] border-transparent hover:border-[#D3BF9C] cursor-pointer transition-colors shrink-0"
                title={rc("Close")}
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

        </main>
      </div>
    </div>
  );
};

export default WorkflowSimulatorStudio;
