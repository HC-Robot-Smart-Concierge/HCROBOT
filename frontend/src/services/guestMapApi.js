const API_BASE = '/api/v1/guest-maps';

/**
 * Fetch custom guest floor map & wayfinding configuration.
 */
export async function fetchGuestMapConfig() {
  try {
    const res = await fetch(API_BASE);
    if (!res.ok) {
      throw new Error(`Không thể tải cấu hình bản đồ tầng (${res.status})`);
    }
    return await res.json();
  } catch (err) {
    console.error('fetchGuestMapConfig error:', err);
    throw err;
  }
}

/**
 * Save custom guest floor map & destinations configuration.
 */
export async function saveGuestMapConfig(payload) {
  try {
    const res = await fetch(API_BASE, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.detail || `Lưu cấu hình bản đồ thất bại (${res.status})`);
    }
    return await res.json();
  } catch (err) {
    console.error('saveGuestMapConfig error:', err);
    throw err;
  }
}

/**
 * Upload a floor plan image and receive its URL + detected dimensions.
 */
export async function uploadFloorMapImage(file) {
  try {
    const formData = new FormData();
    formData.append('file', file);
    const res = await fetch(`${API_BASE}/upload-image`, {
      method: 'POST',
      body: formData,
    });
    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.detail || `Tải ảnh bản đồ thất bại (${res.status})`);
    }
    return await res.json();
  } catch (err) {
    console.error('uploadFloorMapImage error:', err);
    throw err;
  }
}

/**
 * Reset custom guest floor map config back to built-in defaults.
 */
export async function resetGuestMapConfig() {
  try {
    const res = await fetch(`${API_BASE}/reset`, { method: 'POST' });
    if (!res.ok) {
      throw new Error(`Khôi phục bản đồ mặc định thất bại (${res.status})`);
    }
    return await res.json();
  } catch (err) {
    console.error('resetGuestMapConfig error:', err);
    throw err;
  }
}

/**
 * Build an SVG polyline path through an ordered list of 2D points.
 */
export function buildPolylineSvgPath(points = []) {
  const valid = (points || []).filter(
    (p) => p && Number.isFinite(Number(p.x)) && Number.isFinite(Number(p.y))
  );
  if (valid.length === 0) return '';
  if (valid.length === 1) return `M ${Math.round(valid[0].x)} ${Math.round(valid[0].y)}`;
  return valid
    .map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${Math.round(p.x)} ${Math.round(p.y)}`)
    .join(' ');
}

/**
 * Build a clean orthogonal SVG path between two 2D points.
 */
export function buildOrthogonalSvgPath(startPt, endPt, waypoints = []) {
  if (!startPt || !endPt) return '';
  if (Array.isArray(waypoints) && waypoints.length > 0) {
    return buildPolylineSvgPath([startPt, ...waypoints, endPt]);
  }
  const x1 = Math.round(startPt.x);
  const y1 = Math.round(startPt.y);
  const x2 = Math.round(endPt.x);
  const y2 = Math.round(endPt.y);
  if (x1 === x2 && y1 === y2) return `M ${x1} ${y1}`;
  if (x1 === x2 || y1 === y2) return `M ${x1} ${y1} L ${x2} ${y2}`;
  const midX = Math.round((x1 + x2) / 2);
  return `M ${x1} ${y1} L ${midX} ${y1} L ${midX} ${y2} L ${x2} ${y2}`;
}

/**
 * Merge API custom config with built-in fallback floors & destinations.
 */
export function buildDynamicMapData(config, fallbackFloors, fallbackDestinations) {
  if (!config?.has_custom_config || !Array.isArray(config.floors) || config.floors.length === 0) {
    const fallbackGround =
      fallbackFloors.find((f) => f.id === '3' || f.level === 'Ground') || fallbackFloors[0];
    return {
      isCustom: false,
      floors: fallbackFloors,
      destinations: fallbackDestinations,
      groundFloor: fallbackGround,
      groundToElevatorPath: null,
    };
  }

  const sortedFloors = [...config.floors]
    .sort((a, b) => (a.floor_number ?? 0) - (b.floor_number ?? 0))
    .map((f) => ({
      id: f.id,
      floor_number: f.floor_number ?? 1,
      level: f.level,
      name: f.name,
      image: f.image,
      width: f.width || 1840,
      height: f.height || 1174,
      is_ground: Boolean(f.is_ground),
      elevator_coords: f.elevator_coords || null,
      robot_coords: f.robot_coords || null,
      ground_to_elevator_waypoints: Array.isArray(f.ground_to_elevator_waypoints)
        ? f.ground_to_elevator_waypoints
        : [],
    }));

  const groundFloor = sortedFloors.find((f) => f.is_ground) || sortedFloors[0];
  const floorById = Object.fromEntries(sortedFloors.map((f) => [f.id, f]));

  const groundToElevatorPath =
    groundFloor?.robot_coords && groundFloor?.elevator_coords
      ? buildOrthogonalSvgPath(
          groundFloor.robot_coords,
          groundFloor.elevator_coords,
          groundFloor.ground_to_elevator_waypoints
        )
      : '';

  const destMap = {};
  (config.destinations || []).forEach((dest) => {
    const targetFloor = floorById[dest.floor_id];
    if (!targetFloor) return;
    const isDifferentFloor = targetFloor.id !== groundFloor.id;
    const startPt = isDifferentFloor
      ? targetFloor.elevator_coords || { x: Math.round(targetFloor.width / 2), y: Math.round(targetFloor.height / 2) }
      : groundFloor.robot_coords || { x: Math.round(groundFloor.width / 2), y: Math.round(groundFloor.height / 2) };

    const routeTarget = buildOrthogonalSvgPath(startPt, dest.coords, dest.waypoints);

    destMap[dest.id] = {
      id: dest.id,
      name: dest.name,
      floorId: targetFloor.id,
      floorLevel: targetFloor.level,
      category: dest.category || 'Tiện ích',
      icon: '',
      time: dest.time || '2 Phút',
      distance: dest.distance || '80m',
      isDifferentFloor,
      step1Text:
        dest.step1_text ||
        (isDifferentFloor
          ? `Chặng 1: Đi từ vị trí Robot đến Thang máy và lên ${targetFloor.level}.`
          : `Đi theo đường dẫn trên sơ đồ ${groundFloor.level} tới ${dest.name}.`),
      step2Text:
        dest.step2_text ||
        (isDifferentFloor
          ? `Chặng 2: Ra khỏi thang máy tại ${targetFloor.level}, đi theo chỉ dẫn tới ${dest.name}.`
          : ''),
      coords: dest.coords,
      routeTarget,
    };
  });

  return {
    isCustom: true,
    floors: sortedFloors,
    destinations: Object.keys(destMap).length > 0 ? destMap : fallbackDestinations,
    groundFloor,
    groundToElevatorPath,
  };
}
