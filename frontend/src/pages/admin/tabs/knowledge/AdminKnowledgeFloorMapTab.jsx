import React, { useState, useEffect, useRef } from 'react';
import {
  Plus,
  Trash2,
  Upload,
  Save,
  RotateCcw,
  MapPin,
  Bot,
  ArrowUpDown,
  Layers,
  Check,
  Navigation,
  Route,
  Undo2,
  Eraser,
} from 'lucide-react';
import {
  HOTEL_FLOORS,
  HOTEL_DESTINATIONS,
  ROUTE_GROUND_TO_ELEVATOR,
} from '../../../../components/robot/FloorMap';
import {
  fetchGuestMapConfig,
  saveGuestMapConfig,
  uploadFloorMapImage,
  resetGuestMapConfig,
  buildOrthogonalSvgPath,
  toPortraitPoint,
  fromPortraitPoint,
  toPortraitPath,
  getLocalizedFloorImage,
} from '../../../../services/guestMapApi';
import { useLanguage } from '../../../../context/LanguageContext';

const parseDefaultPathWaypoints = (pathStr) => {
  const nums = (String(pathStr || '').match(/-?\d+(\.\d+)?/g) || []).map(Number);
  const pts = [];
  for (let i = 0; i < nums.length - 1; i += 2) {
    pts.push({ x: Math.round(nums[i]), y: Math.round(nums[i + 1]) });
  }
  if (pts.length <= 2) return [];
  return pts.slice(1, -1);
};

// Dấu vân tay hình học: đổi => lời chỉ đường / md / Fast-Path cần Lưu lại để cập nhật
// Ảnh dọc ≈ ảnh ngang xoay 90°: rộng/cao gần bằng cao/rộng của ảnh ngang. Điểm đặt theo phần trăm nên
// ảnh vẽ lại có kéo khung vẫn khớp; chỉ chặn khi lệch quá xa (như backend), ví dụ tải nhầm ảnh ngang
export const PORTRAIT_RATIO_TOLERANCE = 0.35;
export const portraitRatioOk = (landW, landH, portW, portH) => {
  if (!landW || !landH || !portW || !portH) return false;
  const expected = landH / landW;
  return Math.abs(portW / portH - expected) / expected <= PORTRAIT_RATIO_TOLERANCE;
};

const routeGeometryKey = (floors, destinations) =>
  JSON.stringify([
    (floors || []).map((f) => [f.id, f.level, f.is_ground, f.robot_coords, f.elevator_coords, f.ground_to_elevator_waypoints]),
    (destinations || []).map((d) => [d.id, d.name, d.floor_id, d.coords, d.waypoints, d.distance]),
  ]);

const buildInitialFloorsFromDefaults = () =>
  HOTEL_FLOORS.map((f, idx) => {
    const isGround = f.id === '3' || f.level === 'Ground';
    const numMap = { B2: -2, B1: -1, Ground: 1 };
    const parsedNum =
      numMap[f.level] ??
      (Number.parseInt(String(f.level).replace(/\D+/g, ''), 10) || idx + 1);
    return {
      id: f.id,
      floor_number: parsedNum,
      level: f.level,
      name: f.name,
      image: f.image,
      image_vi: f.image_vi || null,
      width: f.width || 1840,
      height: f.height || 1174,
      is_ground: isGround,
      elevator_coords: { x: 1715, y: 560 },
      robot_coords: isGround ? { x: 350, y: 580 } : null,
      ground_to_elevator_waypoints: isGround
        ? parseDefaultPathWaypoints(ROUTE_GROUND_TO_ELEVATOR)
        : [],
    };
  });

const buildInitialDestinationsFromDefaults = () =>
  Object.values(HOTEL_DESTINATIONS).map((d) => ({
    id: d.id,
    name: d.name,
    floor_id: d.floorId,
    category: d.category || 'Tiện ích',
    time: d.time || '2 Phút',
    distance: d.distance || '80m',
    coords: d.coords || { x: 920, y: 580 },
    waypoints: parseDefaultPathWaypoints(d.routeTarget),
    // Để trống: lời chỉ đường được backend sinh từ chính đường vẽ (auto_step*_text)
    step1_text: '',
    step2_text: '',
    step1_text_en: '',
    step2_text_en: '',
  }));

export const AdminKnowledgeFloorMapTab = ({ onShowToast = () => {} }) => {
  const { language } = useLanguage();
  const isEN = language === 'EN';
  const [floors, setFloors] = useState([]);
  const [destinations, setDestinations] = useState([]);
  const [hasCustomConfig, setHasCustomConfig] = useState(false);
  const [isProjectDefault, setIsProjectDefault] = useState(false);
  const [savedGeometryKey, setSavedGeometryKey] = useState('');
  const [selectedFloorId, setSelectedFloorId] = useState('');
  const [selectedDestId, setSelectedDestId] = useState('');
  // 'destination' | 'dest_path' | 'elevator' | 'robot' | 'leg1_path'
  const [pickMode, setPickMode] = useState('destination');
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [isUploading, setIsUploading] = useState(false);

  const [newFloorForm, setNewFloorForm] = useState(() => ({
    floor_number: 7,
    level: isEN ? 'Floor 7' : 'Tầng 7',
    name: isEN ? 'Floor 7 · New Amenity Area' : 'Tầng 7 · Khu Tiện Ích Mới',
  }));
  const [showAddFloor, setShowAddFloor] = useState(false);

  const [newDestForm, setNewDestForm] = useState(() => ({
    id: '',
    name: '',
    category: isEN ? 'Amenity' : 'Tiện ích',
    time: isEN ? '2 Min' : '2 Phút',
    distance: '80m',
  }));
  const [showAddDest, setShowAddDest] = useState(false);

  // Xem / chấm trên ảnh dọc (toạ độ vẫn lưu theo ảnh ngang)
  const [viewPortrait, setViewPortrait] = useState(false);

  const fileInputRef = useRef(null);
  const portraitInputRef = useRef(null);
  const canvasRef = useRef(null);

  const loadConfig = async () => {
    setIsLoading(true);
    try {
      const data = await fetchGuestMapConfig();
      if (data?.has_custom_config && Array.isArray(data.floors) && data.floors.length > 0) {
        const sorted = [...data.floors].sort((a, b) => a.floor_number - b.floor_number);
        setFloors(sorted);
        setDestinations(data.destinations || []);
        setSavedGeometryKey(routeGeometryKey(sorted, data.destinations || []));
        setHasCustomConfig(true);
        setIsProjectDefault(Boolean(data.is_project_default));
        const ground = sorted.find((f) => f.is_ground) || sorted[0];
        setSelectedFloorId(ground.id);
      } else {
        const defFloors = buildInitialFloorsFromDefaults().sort(
          (a, b) => a.floor_number - b.floor_number
        );
        setFloors(defFloors);
        setDestinations(buildInitialDestinationsFromDefaults());
        setSavedGeometryKey('');
        setHasCustomConfig(false);
        setIsProjectDefault(false);
        const ground = defFloors.find((f) => f.is_ground) || defFloors[0];
        setSelectedFloorId(ground?.id || '');
      }
    } catch (err) {
      onShowToast(err.message || (isEN ? 'Could not load map configuration' : 'Không thể tải cấu hình bản đồ'));
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    loadConfig();
  }, []);

  const selectedFloor = floors.find((f) => f.id === selectedFloorId) || floors[0] || null;
  // Kích thước điểm / nét vẽ chuẩn theo ảnh rộng 1840px: ảnh nhỏ hơn thì thu nhỏ theo để không bị to
  const portraitView = Boolean(viewPortrait && selectedFloor?.image_portrait);
  // Khung đang hiển thị: dọc thì theo đúng kích thước ảnh dọc (không bóp méo ảnh)
  const viewW = portraitView ? selectedFloor.portrait_width : selectedFloor?.width;
  const viewH = portraitView ? selectedFloor.portrait_height : selectedFloor?.height;
  // Kích thước điểm / nét: chuẩn theo ảnh rộng 1840px; xem dọc thì chiều rộng ảnh dọc ứng với chiều cao ảnh ngang
  const mk =
    ((selectedFloor?.width || 1840) / 1840) *
    (portraitView ? selectedFloor.portrait_width / (selectedFloor.height || 1174) : 1);
  // Điểm / đường lưu theo ảnh ngang; xem dọc thì đổi sang khung ảnh dọc theo phần trăm
  const vp = (p) => (portraitView && p ? toPortraitPoint(p, selectedFloor) : p);
  const vpath = (d) => (portraitView ? toPortraitPath(d, selectedFloor) : d);
  const floorDestinations = destinations.filter((d) => d.floor_id === selectedFloor?.id);
  const selectedDest =
    floorDestinations.find((d) => d.id === selectedDestId) || floorDestinations[0] || null;

  useEffect(() => {
    if (selectedFloor && !floorDestinations.some((d) => d.id === selectedDestId)) {
      setSelectedDestId(floorDestinations[0]?.id || '');
    }
    if (selectedFloor && !selectedFloor.is_ground && (pickMode === 'robot' || pickMode === 'leg1_path')) {
      setPickMode('destination');
    }
  }, [selectedFloorId, destinations]);

  const handleSetGroundFloor = (floorId) => {
    setFloors((prev) =>
      prev.map((f) => ({
        ...f,
        is_ground: f.id === floorId,
        robot_coords:
          f.id === floorId
            ? f.robot_coords || { x: Math.round(f.width / 2), y: Math.round(f.height / 2) }
            : null,
        ground_to_elevator_waypoints:
          f.id === floorId ? f.ground_to_elevator_waypoints || [] : [],
      }))
    );
  };

  const handleUpdateFloorField = (field, value) => {
    if (!selectedFloor) return;
    setFloors((prev) =>
      prev.map((f) => (f.id === selectedFloor.id ? { ...f, [field]: value } : f))
    );
  };

  const handleAddFloor = () => {
    const level = newFloorForm.level.trim();
    const name = newFloorForm.name.trim();
    if (!level || !name) {
      onShowToast(
        isEN
          ? 'Please enter both floor label and floor description'
          : 'Vui lòng nhập đầy đủ nhãn tầng và tên tầng'
      );
      return;
    }
    const id = `floor_${Date.now().toString(36)}`;
    const nextFloor = {
      id,
      floor_number: Number(newFloorForm.floor_number) || floors.length + 1,
      level,
      name,
      image: '/maps/floor_1.png',
      width: 1840,
      height: 1174,
      is_ground: floors.length === 0,
      elevator_coords: { x: 920, y: 580 },
      robot_coords: floors.length === 0 ? { x: 400, y: 580 } : null,
      ground_to_elevator_waypoints: [],
    };
    const nextList = [...floors, nextFloor].sort((a, b) => a.floor_number - b.floor_number);
    setFloors(nextList);
    setSelectedFloorId(id);
    setShowAddFloor(false);
    setNewFloorForm({
      floor_number: nextFloor.floor_number + 1,
      level: isEN ? `Floor ${nextFloor.floor_number + 1}` : `Tầng ${nextFloor.floor_number + 1}`,
      name: isEN
        ? `Floor ${nextFloor.floor_number + 1} · New Area`
        : `Tầng ${nextFloor.floor_number + 1} · Khu vực mới`,
    });
  };

  const handleDeleteFloor = (floorId) => {
    if (floors.length <= 1) {
      onShowToast(isEN ? 'At least 1 floor must be kept' : 'Cần giữ lại ít nhất 1 tầng');
      return;
    }
    const remaining = floors.filter((f) => f.id !== floorId);
    if (!remaining.some((f) => f.is_ground)) {
      remaining[0] = {
        ...remaining[0],
        is_ground: true,
        robot_coords: { x: 400, y: 580 },
        ground_to_elevator_waypoints: [],
      };
    }
    setFloors(remaining);
    setDestinations((prev) => prev.filter((d) => d.floor_id !== floorId));
    if (selectedFloorId === floorId) {
      setSelectedFloorId(remaining[0].id);
    }
  };

  const handleUploadImage = async (e) => {
    const file = e.target.files?.[0];
    if (!file || !selectedFloor) return;
    setIsUploading(true);
    try {
      const res = await uploadFloorMapImage(file);
      const newW = res.width || 1840;
      const newH = res.height || 1174;
      // Toạ độ lưu theo pixel ảnh: đổi ảnh khác kích thước thì co giãn mọi điểm của tầng này theo,
      // nếu không điểm / đường cũ sẽ nằm ngoài ảnh mới và nối vào đường vẽ mới
      const sx = newW / (selectedFloor.width || 1840);
      const sy = newH / (selectedFloor.height || 1174);
      const fit = (p) => (p ? { x: Math.round(p.x * sx * 10) / 10, y: Math.round(p.y * sy * 10) / 10 } : p);
      const fitAll = (pts) => (Array.isArray(pts) ? pts.map(fit) : pts);
      // Ảnh ngang mới khác tỉ lệ => ảnh dọc cũ không còn khớp, bỏ đi để Admin xuất lại
      const dropPortrait =
        Boolean(selectedFloor.image_portrait) &&
        !portraitRatioOk(newW, newH, selectedFloor.portrait_width, selectedFloor.portrait_height);
      if (dropPortrait) setViewPortrait(false);
      setFloors((prev) =>
        prev.map((f) =>
          f.id === selectedFloor.id
            ? {
                ...f,
                image: res.url,
                width: newW,
                height: newH,
                ...(dropPortrait ? { image_portrait: null, portrait_width: null, portrait_height: null } : {}),
                robot_coords: fit(f.robot_coords),
                elevator_coords: fit(f.elevator_coords),
                ground_to_elevator_waypoints: fitAll(f.ground_to_elevator_waypoints),
              }
            : f
        )
      );
      setDestinations((prev) =>
        prev.map((d) =>
          d.floor_id === selectedFloor.id ? { ...d, coords: fit(d.coords), waypoints: fitAll(d.waypoints) } : d
        )
      );
      onShowToast(
        isEN
          ? (sx !== 1 || sy !== 1
              ? `Uploaded image for ${selectedFloor.level} (${newW}x${newH}). Existing markers and paths were scaled to fit the new image — please review and adjust if needed.`
              : `Uploaded floor map image for ${selectedFloor.level} (${newW}x${newH})`) +
            (dropPortrait
              ? ' The previous portrait image no longer matched the aspect ratio and was removed — please upload a new portrait image.'
              : '')
          : (sx !== 1 || sy !== 1
              ? `Đã tải ảnh cho ${selectedFloor.level} (${newW}x${newH}). Các điểm và đường cũ đã co theo ảnh mới, hãy kiểm tra và chấm lại nếu lệch.`
              : `Đã tải ảnh bản đồ cho ${selectedFloor.level} (${newW}x${newH})`) +
            (dropPortrait ? ' Ảnh dọc cũ không còn khớp tỉ lệ nên đã bị gỡ, hãy tải lại ảnh dọc.' : '')
      );
    } catch (err) {
      onShowToast(err.message || (isEN ? 'Image upload failed' : 'Tải ảnh thất bại'));
    } finally {
      setIsUploading(false);
      e.target.value = '';
    }
  };

  const handleUploadPortrait = async (e) => {
    const file = e.target.files?.[0];
    if (!file || !selectedFloor) return;
    setIsUploading(true);
    try {
      const res = await uploadFloorMapImage(file);
      const pw = res.width || 0;
      const ph = res.height || 0;
      if (!portraitRatioOk(selectedFloor.width, selectedFloor.height, pw, ph)) {
        onShowToast(
          isEN
            ? `Image ${pw}x${ph} differs too much from landscape ${selectedFloor.width}x${selectedFloor.height} rotated 90° (aspect ratio should be close to ${selectedFloor.height}:${selectedFloor.width}). Did you select a landscape image by mistake?`
            : `Ảnh ${pw}x${ph} quá khác ảnh ngang ${selectedFloor.width}x${selectedFloor.height} xoay 90° ` +
              `(tỉ lệ nên gần ${selectedFloor.height}:${selectedFloor.width}). Có phải đang chọn nhầm ảnh ngang?`
        );
        return;
      }
      setFloors((prev) =>
        prev.map((f) =>
          f.id === selectedFloor.id
            ? { ...f, image_portrait: res.url, portrait_width: pw, portrait_height: ph, portrait_rotation: f.portrait_rotation || 'cw' }
            : f
        )
      );
      setViewPortrait(true);
      onShowToast(
        isEN
          ? `Attached portrait image for ${selectedFloor.level} (${pw}x${ph}). If markers appear on the opposite side, change "Rotation" and click "Save configuration".`
          : `Đã gắn ảnh dọc cho ${selectedFloor.level} (${pw}x${ph}). Nếu các điểm lệch sang phía đối diện, đổi "Chiều xoay" rồi bấm "Lưu cấu hình".`
      );
    } catch (err) {
      onShowToast(err.message || (isEN ? 'Portrait image upload failed' : 'Tải ảnh dọc thất bại'));
    } finally {
      setIsUploading(false);
      e.target.value = '';
    }
  };

  const handleRemovePortrait = () => {
    if (!selectedFloor) return;
    setFloors((prev) =>
      prev.map((f) =>
        f.id === selectedFloor.id ? { ...f, image_portrait: null, portrait_width: null, portrait_height: null } : f
      )
    );
    setViewPortrait(false);
  };

  const handleCanvasClick = (e) => {
    if (!selectedFloor || !canvasRef.current) return;
    const rect = canvasRef.current.getBoundingClientRect();
    const relX = (e.clientX - rect.left) / rect.width;
    const relY = (e.clientY - rect.top) / rect.height;
    // Đang xem ảnh dọc: quy điểm bấm về toạ độ ảnh ngang (toạ độ luôn lưu theo ảnh ngang)
    const raw = portraitView
      ? fromPortraitPoint({ x: relX * selectedFloor.portrait_width, y: relY * selectedFloor.portrait_height }, selectedFloor)
      : { x: relX * selectedFloor.width, y: relY * selectedFloor.height };
    const rawX = raw.x;
    const rawY = raw.y;
    const px = Math.round(Math.max(0, Math.min(selectedFloor.width, rawX)));
    const py = Math.round(Math.max(0, Math.min(selectedFloor.height, rawY)));

    if (pickMode === 'robot' && selectedFloor.is_ground) {
      handleUpdateFloorField('robot_coords', { x: px, y: py });
      return;
    }
    if (pickMode === 'elevator') {
      handleUpdateFloorField('elevator_coords', { x: px, y: py });
      return;
    }
    if (pickMode === 'leg1_path' && selectedFloor.is_ground) {
      const curr = selectedFloor.ground_to_elevator_waypoints || [];
      handleUpdateFloorField('ground_to_elevator_waypoints', [...curr, { x: px, y: py }]);
      return;
    }
    if (pickMode === 'dest_path' && selectedDest) {
      setDestinations((prev) =>
        prev.map((d) =>
          d.id === selectedDest.id
            ? { ...d, waypoints: [...(d.waypoints || []), { x: px, y: py }] }
            : d
        )
      );
      return;
    }
    if (pickMode === 'destination' && selectedDest) {
      setDestinations((prev) =>
        prev.map((d) => (d.id === selectedDest.id ? { ...d, coords: { x: px, y: py } } : d))
      );
    }
  };

  const handleUndoWaypoint = () => {
    if (pickMode === 'leg1_path' && selectedFloor?.is_ground) {
      const curr = selectedFloor.ground_to_elevator_waypoints || [];
      handleUpdateFloorField('ground_to_elevator_waypoints', curr.slice(0, -1));
      return;
    }
    if (pickMode === 'dest_path' && selectedDest) {
      setDestinations((prev) =>
        prev.map((d) =>
          d.id === selectedDest.id
            ? { ...d, waypoints: (d.waypoints || []).slice(0, -1) }
            : d
        )
      );
    }
  };

  const handleClearWaypoints = () => {
    if (pickMode === 'leg1_path' && selectedFloor?.is_ground) {
      handleUpdateFloorField('ground_to_elevator_waypoints', []);
      return;
    }
    if (pickMode === 'dest_path' && selectedDest) {
      setDestinations((prev) =>
        prev.map((d) => (d.id === selectedDest.id ? { ...d, waypoints: [] } : d))
      );
    }
  };

  const handleAddDestination = () => {
    if (!selectedFloor) return;
    const rawName = newDestForm.name.trim();
    if (!rawName) {
      onShowToast(isEN ? 'Please enter a destination name' : 'Vui lòng nhập tên điểm đến');
      return;
    }
    const cleanId =
      newDestForm.id.trim().toLowerCase().replace(/[^a-z0-9_]/g, '_') ||
      `poi_${Date.now().toString(36)}`;
    if (destinations.some((d) => d.id === cleanId)) {
      onShowToast(
        isEN ? `Destination key "${cleanId}" already exists` : `Mã điểm đến "${cleanId}" đã tồn tại`
      );
      return;
    }
    const nextDest = {
      id: cleanId,
      name: rawName,
      floor_id: selectedFloor.id,
      category: newDestForm.category.trim() || (isEN ? 'Amenity' : 'Tiện ích'),
      time: newDestForm.time.trim() || (isEN ? '2 Min' : '2 Phút'),
      distance: newDestForm.distance.trim() || '80m',
      coords: {
        x: Math.round(selectedFloor.width / 2),
        y: Math.round(selectedFloor.height / 2),
      },
      waypoints: [],
      step1_text: '',
      step2_text: '',
      step1_text_en: '',
      step2_text_en: '',
    };
    setDestinations((prev) => [...prev, nextDest]);
    setSelectedDestId(cleanId);
    setPickMode('destination');
    setShowAddDest(false);
    setNewDestForm({
      id: '',
      name: '',
      category: isEN ? 'Amenity' : 'Tiện ích',
      time: isEN ? '2 Min' : '2 Phút',
      distance: '80m',
    });
  };

  const handleDeleteDestination = (destId) => {
    setDestinations((prev) => prev.filter((d) => d.id !== destId));
  };

  const handleSave = async () => {
    setIsSaving(true);
    try {
      const saved = await saveGuestMapConfig({
        has_custom_config: true,
        floors,
        destinations,
      });
      setHasCustomConfig(saved.has_custom_config);
      setIsProjectDefault(Boolean(saved.is_project_default));
      // Nhận lại lời chỉ đường backend vừa sinh từ đường vẽ
      const savedFloors = [...(saved.floors || [])].sort((a, b) => a.floor_number - b.floor_number);
      setFloors(savedFloors);
      setDestinations(saved.destinations || []);
      setSavedGeometryKey(routeGeometryKey(savedFloors, saved.destinations || []));
      onShowToast(
        isEN
          ? 'Saved floor maps, synced Knowledge Vault (RAG) & Fast-Path wayfinding scenarios'
          : 'Đã lưu Sơ đồ tầng, đồng bộ Knowledge Vault (RAG) & kịch bản Fast-Path chỉ đường'
      );
    } catch (err) {
      onShowToast(err.message || (isEN ? 'Failed to save configuration' : 'Lưu cấu hình thất bại'));
    } finally {
      setIsSaving(false);
    }
  };

  const handleReset = async () => {
    setIsSaving(true);
    try {
      await resetGuestMapConfig();
      await loadConfig();
      onShowToast(
        isEN ? 'Restored default map configuration' : 'Đã khôi phục cấu hình bản đồ mặc định'
      );
    } catch (err) {
      onShowToast(err.message || (isEN ? 'Restore failed' : 'Khôi phục thất bại'));
    } finally {
      setIsSaving(false);
    }
  };

  if (isLoading) {
    return (
      <div className="p-8 text-center text-sm text-stone-500">
        {isEN ? 'Loading floor map configuration...' : 'Đang tải cấu hình sơ đồ tầng...'}
      </div>
    );
  }

  const leg1Path =
    selectedFloor?.is_ground && selectedFloor?.robot_coords && selectedFloor?.elevator_coords
      ? buildOrthogonalSvgPath(
          selectedFloor.robot_coords,
          selectedFloor.elevator_coords,
          selectedFloor.ground_to_elevator_waypoints
        )
      : '';

  const leg2StartPt = selectedFloor?.is_ground
    ? selectedFloor?.robot_coords
    : selectedFloor?.elevator_coords;
  const leg2Path =
    selectedDest && leg2StartPt
      ? buildOrthogonalSvgPath(leg2StartPt, selectedDest.coords, selectedDest.waypoints)
      : '';

  const isPathEditingMode = pickMode === 'leg1_path' || pickMode === 'dest_path';
  const activeWaypoints =
    pickMode === 'leg1_path'
      ? selectedFloor?.ground_to_elevator_waypoints || []
      : pickMode === 'dest_path'
      ? selectedDest?.waypoints || []
      : [];

  return (
    <div className="space-y-3">
      {/* Compact Status & Action Strip */}
      <div className="flex flex-wrap items-center justify-between gap-2 bg-white border border-stone-200 rounded-xl px-3.5 py-2.5 shadow-2xs">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span
            className={`px-2.5 py-0.5 rounded-full text-[11px] font-semibold border ${
              hasCustomConfig
                ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                : 'bg-stone-100 text-stone-600 border-stone-200'
            }`}
          >
            {isProjectDefault
              ? (isEN ? 'Using project default map' : 'Đang dùng bản đồ mặc định của dự án')
              : hasCustomConfig
                ? (isEN ? 'Using custom configuration' : 'Đang dùng cấu hình tùy chỉnh')
                : (isEN ? 'Using default data' : 'Đang dùng dữ liệu mặc định')}
          </span>
          <span className="text-stone-500 hidden sm:inline">
            {isEN ? (
              <>
                · Ground floor draws <strong>Leg 1 (Robot → Elevator)</strong>; other floors draw{' '}
                <strong>Leg 2 (Elevator → Destination)</strong>.
              </>
            ) : (
              <>
                · Tầng Trệt vẽ <strong>Chặng 1 (Robot → Thang máy)</strong>, các tầng khác vẽ{' '}
                <strong>Chặng 2 (Thang máy → Điểm đến)</strong>.
              </>
            )}
          </span>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={handleReset}
            disabled={isSaving}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold text-stone-700 bg-stone-100 hover:bg-stone-200 transition cursor-pointer disabled:opacity-50"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>{isEN ? 'Restore defaults' : 'Khôi phục mặc định'}</span>
          </button>
          <button
            onClick={handleSave}
            disabled={isSaving}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-semibold text-white bg-stone-900 hover:bg-stone-800 transition cursor-pointer disabled:opacity-50"
          >
            <Save className="w-3.5 h-3.5" />
            <span>
              {isSaving
                ? (isEN ? 'Saving...' : 'Đang lưu...')
                : (isEN ? 'Save configuration' : 'Lưu cấu hình')}
            </span>
          </button>
        </div>
      </div>

      {/* Main Split Workspace */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 items-start">
        {/* Left Sidebar: Floors + Destinations on Selected Floor */}
        <div className="lg:col-span-4 space-y-3">
          {/* Card 1: Floors */}
          <div className="bg-white border border-stone-200 rounded-xl p-3 space-y-2 shadow-2xs">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5">
                <Layers className="w-4 h-4 text-stone-700" />
                <h3 className="text-xs font-bold text-stone-900 uppercase tracking-wide">
                  {isEN ? `Floors (${floors.length})` : `Tầng (${floors.length})`}
                </h3>
              </div>
              <button
                onClick={() => setShowAddFloor((v) => !v)}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-semibold bg-stone-900 text-white hover:bg-stone-800 cursor-pointer"
              >
                <Plus className="w-3 h-3" />
                <span>{isEN ? 'Add floor' : 'Thêm tầng'}</span>
              </button>
            </div>

            {showAddFloor && (
              <div className="p-2.5 rounded-lg bg-stone-50 border border-stone-200 space-y-1.5">
                <div className="grid grid-cols-3 gap-1.5">
                  <input
                    type="number"
                    value={newFloorForm.floor_number}
                    onChange={(e) =>
                      setNewFloorForm((p) => ({ ...p, floor_number: Number(e.target.value) }))
                    }
                    placeholder={isEN ? 'No.' : 'Số'}
                    className="px-2 py-1 rounded border border-stone-300 text-xs bg-white"
                  />
                  <input
                    type="text"
                    value={newFloorForm.level}
                    onChange={(e) => setNewFloorForm((p) => ({ ...p, level: e.target.value }))}
                    placeholder={isEN ? 'Label (Floor 7)' : 'Nhãn (Tầng 7)'}
                    className="col-span-2 px-2 py-1 rounded border border-stone-300 text-xs bg-white"
                  />
                </div>
                <input
                  type="text"
                  value={newFloorForm.name}
                  onChange={(e) => setNewFloorForm((p) => ({ ...p, name: e.target.value }))}
                  placeholder={isEN ? 'Floor description' : 'Mô tả tầng'}
                  className="w-full px-2 py-1 rounded border border-stone-300 text-xs bg-white"
                />
                <div className="flex justify-end gap-1.5">
                  <button
                    onClick={() => setShowAddFloor(false)}
                    className="px-2 py-1 rounded text-[11px] text-stone-600 hover:bg-stone-200 cursor-pointer"
                  >
                    {isEN ? 'Cancel' : 'Hủy'}
                  </button>
                  <button
                    onClick={handleAddFloor}
                    className="px-2.5 py-1 rounded text-[11px] font-semibold bg-stone-900 text-white cursor-pointer"
                  >
                    {isEN ? 'Create' : 'Tạo'}
                  </button>
                </div>
              </div>
            )}

            <div className="space-y-1 max-h-[210px] overflow-y-auto pr-1">
              {floors.map((floor) => {
                const isSelected = floor.id === selectedFloor?.id;
                const poiCount = destinations.filter((d) => d.floor_id === floor.id).length;
                return (
                  <div
                    key={floor.id}
                    onClick={() => setSelectedFloorId(floor.id)}
                    className={`px-2.5 py-1.5 rounded-lg border transition cursor-pointer flex items-center justify-between gap-2 ${
                      isSelected
                        ? 'bg-stone-900 text-white border-stone-900'
                        : 'bg-white text-stone-800 border-stone-200 hover:bg-stone-50'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="text-xs font-bold truncate">{floor.level}</span>
                        <span
                          className={`text-[10px] px-1 rounded ${
                            isSelected ? 'bg-stone-700 text-stone-200' : 'bg-stone-100 text-stone-500'
                          }`}
                        >
                          {isEN ? `${poiCount} ${poiCount === 1 ? 'point' : 'points'}` : `${poiCount} điểm`}
                        </span>
                        {floor.is_ground && (
                          <span className="text-[10px] px-1.5 rounded bg-emerald-500/20 text-emerald-400 font-semibold">
                            {isEN ? 'Ground Floor' : 'Tầng Trệt'}
                          </span>
                        )}
                      </div>
                      <p
                        className={`text-[10px] truncate ${
                          isSelected ? 'text-stone-300' : 'text-stone-500'
                        }`}
                      >
                        {floor.name}
                      </p>
                    </div>

                    <div className="flex items-center gap-0.5 shrink-0">
                      {!floor.is_ground && (
                        <button
                          type="button"
                          title={isEN ? 'Set as Ground Floor (Robot location)' : 'Đặt làm Tầng Trệt (Robot đứng)'}
                          onClick={(e) => {
                            e.stopPropagation();
                            handleSetGroundFloor(floor.id);
                          }}
                          className={`p-1 rounded cursor-pointer ${
                            isSelected
                              ? 'hover:bg-stone-700 text-stone-300'
                              : 'hover:bg-stone-100 text-stone-500'
                          }`}
                        >
                          <Bot className="w-3.5 h-3.5" />
                        </button>
                      )}
                      <button
                        type="button"
                        title={isEN ? 'Delete floor' : 'Xóa tầng'}
                        onClick={(e) => {
                          e.stopPropagation();
                          handleDeleteFloor(floor.id);
                        }}
                        className={`p-1 rounded cursor-pointer ${
                          isSelected
                            ? 'hover:bg-rose-500/20 text-rose-300'
                            : 'hover:bg-rose-50 text-rose-500'
                        }`}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Card 2: Destinations on Selected Floor */}
          {selectedFloor && (
            <div className="bg-white border border-stone-200 rounded-xl p-3 space-y-2 shadow-2xs">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-1.5">
                  <Navigation className="w-4 h-4 text-stone-700" />
                  <h3 className="text-xs font-bold text-stone-900 uppercase tracking-wide">
                    {isEN
                      ? `Destinations · ${selectedFloor.level} (${floorDestinations.length})`
                      : `Điểm đến · ${selectedFloor.level} (${floorDestinations.length})`}
                  </h3>
                </div>
                <button
                  type="button"
                  onClick={() => setShowAddDest((v) => !v)}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-semibold bg-stone-900 text-white hover:bg-stone-800 cursor-pointer"
                >
                  <Plus className="w-3 h-3" />
                  <span>{isEN ? 'Add point' : 'Thêm điểm'}</span>
                </button>
              </div>

              {showAddDest && (
                <div className="p-2.5 rounded-lg bg-stone-50 border border-stone-200 space-y-1.5">
                  <input
                    type="text"
                    value={newDestForm.name}
                    onChange={(e) => setNewDestForm((p) => ({ ...p, name: e.target.value }))}
                    placeholder={isEN ? 'Destination name (e.g. Kids Club)' : 'Tên điểm đến (VD: Khu vui chơi)'}
                    className="w-full px-2 py-1 rounded border border-stone-300 text-xs bg-white"
                  />
                  <div className="grid grid-cols-2 gap-1.5">
                    <input
                      type="text"
                      value={newDestForm.id}
                      onChange={(e) => setNewDestForm((p) => ({ ...p, id: e.target.value }))}
                      placeholder={isEN ? 'Key ID (kids_club)' : 'Mã key (kids_club)'}
                      className="px-2 py-1 rounded border border-stone-300 text-xs bg-white"
                    />
                    <input
                      type="text"
                      value={newDestForm.time}
                      onChange={(e) => setNewDestForm((p) => ({ ...p, time: e.target.value }))}
                      placeholder={isEN ? 'Est. time (2 Min)' : 'Thời gian (2 Phút)'}
                      className="px-2 py-1 rounded border border-stone-300 text-xs bg-white"
                    />
                  </div>
                  <div className="flex justify-end gap-1.5">
                    <button
                      type="button"
                      onClick={() => setShowAddDest(false)}
                      className="px-2 py-1 rounded text-[11px] text-stone-600 hover:bg-stone-200 cursor-pointer"
                    >
                      {isEN ? 'Cancel' : 'Hủy'}
                    </button>
                    <button
                      type="button"
                      onClick={handleAddDestination}
                      className="px-2.5 py-1 rounded text-[11px] font-semibold bg-stone-900 text-white cursor-pointer inline-flex items-center gap-1"
                    >
                      <Check className="w-3 h-3" />
                      <span>{isEN ? 'Create' : 'Tạo'}</span>
                    </button>
                  </div>
                </div>
              )}

              {floorDestinations.length === 0 ? (
                <p className="text-xs text-stone-400 py-2">
                  {isEN ? 'No destinations on this floor yet.' : 'Chưa có điểm đến nào trên tầng này.'}
                </p>
              ) : (
                <div className="space-y-1 max-h-[260px] overflow-y-auto pr-1">
                  {floorDestinations.map((dest) => {
                    const active = dest.id === selectedDest?.id;
                    const wpCount = dest.waypoints?.length || 0;
                    return (
                      <div
                        key={dest.id}
                        onClick={() => setSelectedDestId(dest.id)}
                        className={`px-2.5 py-1.5 rounded-lg border flex items-center justify-between gap-2 cursor-pointer ${
                          active
                            ? 'border-rose-500 bg-rose-50/70'
                            : 'border-stone-200 hover:bg-stone-50'
                        }`}
                      >
                        <div className="min-w-0">
                          <p className="text-xs font-bold text-stone-900 truncate">{dest.name}</p>
                          <p className="text-[10px] text-stone-500 truncate">
                            {dest.id} · ({dest.coords.x}, {dest.coords.y}) ·{' '}
                            {isEN ? `${wpCount} ${wpCount === 1 ? 'waypoint' : 'waypoints'}` : `${wpCount} điểm uốn`}
                          </p>
                        </div>
                        <button
                          type="button"
                          title={isEN ? 'Delete destination' : 'Xóa điểm đến'}
                          onClick={(e) => {
                            e.stopPropagation();
                            handleDeleteDestination(dest.id);
                          }}
                          className="p-1 rounded text-rose-500 hover:bg-rose-100 cursor-pointer shrink-0"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Right Workspace: Floor Metadata + Path & Marker Canvas */}
        <div className="lg:col-span-8">
          {selectedFloor && (
            <div className="bg-white border border-stone-200 rounded-xl p-3.5 space-y-2.5 shadow-2xs">
              {/* Row 1: Floor metadata + Upload button */}
              <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-end">
                <div className="sm:col-span-2">
                  <label className="block text-[10px] font-semibold text-stone-500 mb-0.5">
                    {isEN ? 'Order' : 'Thứ tự'}
                  </label>
                  <input
                    type="number"
                    value={selectedFloor.floor_number}
                    onChange={(e) =>
                      handleUpdateFloorField('floor_number', Number(e.target.value))
                    }
                    className="w-full px-2.5 py-1.5 rounded-lg border border-stone-300 text-xs"
                  />
                </div>
                <div className="sm:col-span-3">
                  <label className="block text-[10px] font-semibold text-stone-500 mb-0.5">
                    {isEN ? 'Floor label' : 'Nhãn tầng'}
                  </label>
                  <input
                    type="text"
                    value={selectedFloor.level}
                    onChange={(e) => handleUpdateFloorField('level', e.target.value)}
                    className="w-full px-2.5 py-1.5 rounded-lg border border-stone-300 text-xs"
                  />
                </div>
                <div className="sm:col-span-4">
                  <label className="block text-[10px] font-semibold text-stone-500 mb-0.5">
                    {isEN ? 'Floor description' : 'Mô tả tầng'}
                  </label>
                  <input
                    type="text"
                    value={selectedFloor.name}
                    onChange={(e) => handleUpdateFloorField('name', e.target.value)}
                    className="w-full px-2.5 py-1.5 rounded-lg border border-stone-300 text-xs"
                  />
                </div>
                <div className="sm:col-span-3">
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    onChange={handleUploadImage}
                    className="hidden"
                  />
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    disabled={isUploading}
                    className="w-full inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-stone-100 hover:bg-stone-200 text-stone-800 cursor-pointer disabled:opacity-50"
                  >
                    <Upload className="w-3.5 h-3.5" />
                    <span>
                      {isUploading
                        ? (isEN ? 'Uploading...' : 'Đang tải...')
                        : (isEN ? 'Change floor image' : 'Đổi ảnh tầng')}
                    </span>
                  </button>
                </div>
              </div>

              {/* Row 1b: Ảnh dọc cho trang QR điện thoại (dùng chung toạ độ với ảnh ngang) */}
              <div className="flex flex-wrap items-center gap-2 text-[11px]">
                <input
                  ref={portraitInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  onChange={handleUploadPortrait}
                  className="hidden"
                />
                <span className="font-semibold text-stone-600">
                  {isEN ? 'Portrait image (Mobile QR):' : 'Ảnh dọc (QR điện thoại):'}
                </span>
                {selectedFloor.image_portrait ? (
                  <>
                    <span className="font-mono text-[10px] text-emerald-700">
                      {selectedFloor.portrait_width}x{selectedFloor.portrait_height}px
                    </span>
                    <div className="inline-flex rounded-lg border border-stone-200 overflow-hidden">
                      <button
                        type="button"
                        onClick={() => setViewPortrait(false)}
                        className={`px-2 py-1 font-semibold cursor-pointer ${!portraitView ? 'bg-stone-800 text-white' : 'bg-white text-stone-700'}`}
                      >
                        {isEN ? 'Landscape' : 'Xem ngang'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setViewPortrait(true)}
                        className={`px-2 py-1 font-semibold cursor-pointer ${portraitView ? 'bg-stone-800 text-white' : 'bg-white text-stone-700'}`}
                      >
                        {isEN ? 'Portrait' : 'Xem dọc'}
                      </button>
                    </div>
                    <label className="inline-flex items-center gap-1 text-stone-600">
                      <span>{isEN ? 'Rotation:' : 'Chiều xoay:'}</span>
                      <select
                        value={selectedFloor.portrait_rotation || 'cw'}
                        onChange={(e) => {
                          handleUpdateFloorField('portrait_rotation', e.target.value);
                          setViewPortrait(true);
                        }}
                        className="px-1.5 py-1 rounded-lg border border-stone-300 bg-white text-[11px]"
                      >
                        <option value="cw">
                          {isEN
                            ? 'Right (landscape right edge at bottom)'
                            : 'Phải (phía phải ảnh ngang nằm dưới)'}
                        </option>
                        <option value="ccw">
                          {isEN
                            ? 'Left (landscape right edge at top)'
                            : 'Trái (phía phải ảnh ngang nằm trên)'}
                        </option>
                      </select>
                    </label>
                    <button
                      type="button"
                      onClick={() => portraitInputRef.current?.click()}
                      disabled={isUploading}
                      className="px-2 py-1 rounded-lg font-semibold bg-stone-100 hover:bg-stone-200 text-stone-800 cursor-pointer disabled:opacity-50"
                    >
                      {isEN ? 'Change portrait' : 'Đổi ảnh dọc'}
                    </button>
                    <button
                      type="button"
                      onClick={handleRemovePortrait}
                      className="px-2 py-1 rounded-lg font-semibold bg-rose-50 text-rose-700 border border-rose-200 hover:bg-rose-100 cursor-pointer"
                    >
                      {isEN ? 'Remove portrait' : 'Gỡ ảnh dọc'}
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={() => portraitInputRef.current?.click()}
                      disabled={isUploading}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded-lg font-semibold bg-stone-100 hover:bg-stone-200 text-stone-800 cursor-pointer disabled:opacity-50"
                    >
                      <Upload className="w-3 h-3" />
                      <span>{isEN ? 'Upload portrait' : 'Tải ảnh dọc'}</span>
                    </button>
                    <span className="text-stone-500">
                      {isEN
                        ? 'Landscape image rotated 90° (left or right), upright labels/icons, cropped to walls with no margin. No need to re-place markers.'
                        : 'Ảnh ngang xoay 90° (trái hoặc phải), chữ / icon vẽ đứng thẳng, sát khung tường, không lề. Không cần chấm lại điểm.'}
                    </span>
                  </>
                )}
              </div>

              {/* Row 2: Tool Mode Selector */}
              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-stone-100">
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setPickMode('destination')}
                    className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-semibold cursor-pointer border ${
                      pickMode === 'destination'
                        ? 'bg-rose-600 text-white border-rose-600'
                        : 'bg-white text-stone-700 border-stone-200 hover:bg-stone-50'
                    }`}
                  >
                    <MapPin className="w-3 h-3" />
                    <span>{isEN ? 'Place Destination' : 'Đặt Điểm đến'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setPickMode('dest_path')}
                    disabled={!selectedDest}
                    className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-semibold cursor-pointer border disabled:opacity-40 ${
                      pickMode === 'dest_path'
                        ? 'bg-sky-600 text-white border-sky-600'
                        : 'bg-white text-stone-700 border-stone-200 hover:bg-stone-50'
                    }`}
                  >
                    <Route className="w-3 h-3" />
                    <span>
                      {selectedFloor.is_ground
                        ? (isEN ? 'Draw path to Destination' : 'Vẽ đường tới Điểm')
                        : (isEN ? 'Draw Leg 2 (Elevator → Destination)' : 'Vẽ Chặng 2 (Thang máy → Điểm)')}
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setPickMode('elevator')}
                    className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-semibold cursor-pointer border ${
                      pickMode === 'elevator'
                        ? 'bg-indigo-600 text-white border-indigo-600'
                        : 'bg-white text-stone-700 border-stone-200 hover:bg-stone-50'
                    }`}
                  >
                    <ArrowUpDown className="w-3 h-3" />
                    <span>{isEN ? 'Place Elevator' : 'Đặt Thang máy'}</span>
                  </button>

                  {selectedFloor.is_ground && (
                    <>
                      <button
                        type="button"
                        onClick={() => setPickMode('robot')}
                        className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-semibold cursor-pointer border ${
                          pickMode === 'robot'
                            ? 'bg-emerald-600 text-white border-emerald-600'
                            : 'bg-white text-stone-700 border-stone-200 hover:bg-stone-50'
                        }`}
                      >
                        <Bot className="w-3 h-3" />
                        <span>{isEN ? 'Robot Position' : 'Vị trí Robot'}</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => setPickMode('leg1_path')}
                        className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-semibold cursor-pointer border ${
                          pickMode === 'leg1_path'
                            ? 'bg-teal-600 text-white border-teal-600'
                            : 'bg-white text-stone-700 border-stone-200 hover:bg-stone-50'
                        }`}
                      >
                        <Route className="w-3 h-3" />
                        <span>
                          {isEN ? 'Draw Leg 1 (Robot → Elevator)' : 'Vẽ Chặng 1 (Robot → Thang máy)'}
                        </span>
                      </button>
                    </>
                  )}
                </div>

                {isPathEditingMode && (
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={handleUndoWaypoint}
                      disabled={activeWaypoints.length === 0}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-semibold bg-amber-50 text-amber-700 border border-amber-200 hover:bg-amber-100 cursor-pointer disabled:opacity-40"
                    >
                      <Undo2 className="w-3 h-3" />
                      <span>{isEN ? 'Undo 1 point' : 'Lùi 1 điểm'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleClearWaypoints}
                      disabled={activeWaypoints.length === 0}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-semibold bg-rose-50 text-rose-700 border border-rose-200 hover:bg-rose-100 cursor-pointer disabled:opacity-40"
                    >
                      <Eraser className="w-3 h-3" />
                      <span>{isEN ? 'Clear path' : 'Xóa đường'}</span>
                    </button>
                  </div>
                )}
              </div>

              {/* Row 3: Interactive Canvas (Bounded height so it fits neatly on screen) */}
              <div className="w-full flex justify-center bg-stone-100 rounded-xl border border-stone-200 p-2">
                <div
                  ref={canvasRef}
                  onClick={handleCanvasClick}
                  className="relative max-h-[450px] w-full overflow-hidden rounded-lg bg-white cursor-crosshair select-none shadow-xs"
                  style={{
                    aspectRatio: `${viewW} / ${viewH}`,
                    maxWidth: `calc(450px * ${viewW} / ${viewH})`,
                  }}
                >
                  <img
                    src={portraitView ? selectedFloor.image_portrait : getLocalizedFloorImage(selectedFloor, isEN)}
                    alt={selectedFloor.name}
                    className="w-full h-full object-fill pointer-events-none"
                  />

                  <svg
                    viewBox={`0 0 ${viewW} ${viewH}`}
                    preserveAspectRatio="none"
                    className="absolute inset-0 w-full h-full pointer-events-none"
                  >
                    {/* Toạ độ lưu theo ảnh ngang; ảnh dọc = xoay 90° chiều kim đồng hồ: (x, y) -> (H - y, x) */}
                    <g>
                    {/* Leg 1: Robot -> Elevator on Ground floor */}
                    {leg1Path && (
                      <path
                        d={vpath(leg1Path)}
                        fill="none"
                        stroke="#0d9488"
                        strokeWidth={8 * mk}
                        strokeDasharray={`${16 * mk} ${10 * mk}`}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        opacity={pickMode === 'leg1_path' ? 1 : 0.7}
                      />
                    )}

                    {/* Leg 2 (or Ground direct): Elevator/Robot -> Selected Destination */}
                    {leg2Path && (
                      <path
                        d={vpath(leg2Path)}
                        fill="none"
                        stroke="#0284c7"
                        strokeWidth={9 * mk}
                        strokeDasharray={`${14 * mk} ${10 * mk}`}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    )}

                    {/* Active Waypoint Nodes */}
                    {activeWaypoints.map((wp, idx) => (
                      <g key={`wp-${idx}`} transform={`translate(${vp(wp).x}, ${vp(wp).y})`}>
                        <circle
                          r={12 * mk}
                          fill="#ffffff"
                          stroke={pickMode === 'leg1_path' ? '#0d9488' : '#0284c7'}
                          strokeWidth={5 * mk}
                        />
                        <text
                          y={4 * mk}
                          textAnchor="middle"
                          fontSize={11 * mk}
                          fontWeight="bold"
                          fill="#0f172a"
                        >
                          {idx + 1}
                        </text>
                      </g>
                    ))}

                    {/* Elevator marker */}
                    {selectedFloor.elevator_coords && (
                      <g
                        transform={`translate(${vp(selectedFloor.elevator_coords).x}, ${vp(selectedFloor.elevator_coords).y})`}
                      >
                        <circle r={22 * mk} fill="#4f46e5" stroke="#ffffff" strokeWidth={5 * mk} />
                        <text
                          y={7 * mk}
                          textAnchor="middle"
                          fill="#ffffff"
                          fontSize={19 * mk}
                          fontWeight="bold"
                        >
                          E
                        </text>
                      </g>
                    )}

                    {/* Robot default marker */}
                    {selectedFloor.is_ground && selectedFloor.robot_coords && (
                      <g
                        transform={`translate(${vp(selectedFloor.robot_coords).x}, ${vp(selectedFloor.robot_coords).y})`}
                      >
                        <circle r={22 * mk} fill="#059669" stroke="#ffffff" strokeWidth={5 * mk} />
                        <text
                          y={7 * mk}
                          textAnchor="middle"
                          fill="#ffffff"
                          fontSize={19 * mk}
                          fontWeight="bold"
                        >
                          R
                        </text>
                      </g>
                    )}

                    {/* Floor destination markers */}
                    {floorDestinations.map((dest) => {
                      const isActive = dest.id === selectedDest?.id;
                      return (
                        <g
                          key={dest.id}
                          transform={`translate(${vp(dest.coords).x}, ${vp(dest.coords).y})`}
                        >
                          <circle
                            r={(isActive ? 22 : 15) * mk}
                            fill={isActive ? '#e11d48' : '#fb7185'}
                            stroke="#ffffff"
                            strokeWidth={4 * mk}
                          />
                        </g>
                      );
                    })}
                    </g>
                  </svg>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-stone-500">
                <span>
                  {isPathEditingMode
                    ? (isEN
                        ? 'Drawing path: Click corner points along the corridor to route around tables/walls.'
                        : 'Đang vẽ đường: Click lần lượt các điểm bẻ góc trên hành lang để đi vòng qua bàn/tường.')
                    : (isEN
                        ? 'Click on the map to place the selected tool (R = Robot, E = Elevator, Red = Destination).'
                        : 'Click lên ảnh để đặt vị trí cho công cụ đang chọn (R = Robot, E = Thang máy, Đỏ = Điểm đến).')}
                </span>
                <span className="font-mono text-[10px]">
                  {portraitView
                    ? (isEN
                        ? `Portrait ${selectedFloor.portrait_width}x${selectedFloor.portrait_height}px · coordinates stored in landscape ${selectedFloor.width}x${selectedFloor.height}px`
                        : `Ảnh dọc ${selectedFloor.portrait_width}x${selectedFloor.portrait_height}px · toạ độ lưu theo ảnh ngang ${selectedFloor.width}x${selectedFloor.height}px`)
                    : `${selectedFloor.width}x${selectedFloor.height}px`}
                </span>
              </div>

              {selectedDest && (
                <div className="rounded-xl border border-stone-200 bg-stone-50/60 p-3 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-bold text-stone-800">
                      {isEN ? `Directions · ${selectedDest.name}` : `Lời chỉ đường · ${selectedDest.name}`}
                    </span>
                  </div>
                  {routeGeometryKey(floors, destinations) !== savedGeometryKey && (
                    <div className="text-[11px] font-semibold text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-1.5">
                      {isEN
                        ? 'Paths or markers have changed. Click "Save configuration" to regenerate directions and sync Markdown, RAG, and Fast-Path.'
                        : 'Đường đi / vị trí đã thay đổi. Bấm "Lưu cấu hình" để sinh lại lời chỉ đường và đồng bộ file md, RAG, Fast-Path.'}
                    </div>
                  )}
                  {[
                    {
                      field: 'step1_text',
                      auto: 'auto_step1_text',
                      label: selectedFloor?.is_ground
                        ? (isEN ? 'Route (from Robot) · Vietnamese' : 'Đường đi (từ Robot) · Tiếng Việt')
                        : (isEN ? 'Leg 1 (Robot → Elevator) · Vietnamese' : 'Chặng 1 (Robot → Thang máy) · Tiếng Việt'),
                      hint: selectedFloor?.is_ground
                        ? (isEN
                            ? 'Generated from the path drawn from the Robot position to this destination on the Ground Floor.'
                            : 'Sinh từ đường vẽ từ vị trí Robot tới điểm đến này trên Tầng Trệt.')
                        : (isEN
                            ? 'Shared across all other floors: only changes when editing the Robot → Elevator path on the Ground Floor. Drawing on this floor updates Leg 2.'
                            : 'Dùng chung cho mọi điểm đến khác tầng: chỉ đổi khi sửa đường Robot → Thang máy ở Tầng Trệt. Đường vẽ trên tầng này đổi lời ở Chặng 2.'),
                    },
                    {
                      field: 'step1_text_en',
                      auto: 'auto_step1_text_en',
                      label: selectedFloor?.is_ground
                        ? (isEN ? 'Route (from Robot) · English' : 'Đường đi (từ Robot) · Tiếng Anh')
                        : (isEN ? 'Leg 1 (Robot → Elevator) · English' : 'Chặng 1 (Robot → Thang máy) · Tiếng Anh'),
                    },
                    ...(selectedFloor?.is_ground ? [] : [
                      {
                        field: 'step2_text',
                        auto: 'auto_step2_text',
                        label: isEN ? 'Leg 2 (Elevator → Destination) · Vietnamese' : 'Chặng 2 (Thang máy → Điểm đến) · Tiếng Việt',
                        hint: isEN
                          ? 'Generated from the path drawn on this floor (Elevator → Destination): add/remove waypoints and click "Save configuration" to update.'
                          : 'Sinh từ đường vẽ trên tầng này (Thang máy → điểm đến): thêm/bớt điểm uốn rồi bấm "Lưu cấu hình" để cập nhật.',
                      },
                      {
                        field: 'step2_text_en',
                        auto: 'auto_step2_text_en',
                        label: isEN ? 'Leg 2 (Elevator → Destination) · English' : 'Chặng 2 (Thang máy → Điểm đến) · Tiếng Anh',
                      },
                    ]),
                  ].map(({ field, auto, label, hint }) => (
                    <div key={field} className="space-y-1">
                      <div className="text-[11px] font-semibold text-stone-600">{label}</div>
                      {hint && <div className="text-[10px] text-amber-700">{hint}</div>}
                      <div className="text-[11px] text-stone-700 bg-white border border-stone-200 rounded-lg px-2.5 py-1.5">
                        <span className="font-semibold text-emerald-700">
                          {isEN ? 'Auto-generated from drawn path: ' : 'Tự sinh từ đường vẽ: '}
                        </span>
                        {selectedDest[auto] || (
                          <span className="italic text-stone-400">
                            {isEN ? 'click "Save configuration" to generate' : 'bấm "Lưu cấu hình" để tạo'}
                          </span>
                        )}
                      </div>
                      <textarea
                        rows={2}
                        maxLength={500}
                        value={selectedDest[field] || ''}
                        onChange={(e) => {
                          const v = e.target.value;
                          setDestinations((prev) => prev.map((d) => (d.id === selectedDest.id ? { ...d, [field]: v } : d)));
                        }}
                        placeholder={
                          isEN
                            ? 'Leave blank = use auto-generated text above (recommended so directions always match the drawn path)'
                            : 'Để trống = dùng lời tự sinh ở trên (khuyên dùng để luôn khớp đường vẽ)'
                        }
                        className="w-full px-2.5 py-1.5 bg-white border border-stone-300 rounded-lg text-[11px] text-stone-900 focus:outline-none"
                      />
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
