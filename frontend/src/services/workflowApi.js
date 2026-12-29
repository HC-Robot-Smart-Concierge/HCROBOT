import { getAuthHeaders } from './authApi';

const API_BASE = '/api/v1';
export const SIMULATOR_MAP_ID = 'simulator-lobby-v2';

const mapQuery = (mapId) => (mapId ? `?${new URLSearchParams({ map_id: mapId })}` : '');

export const DEFAULT_PHYSICAL_MAP_ID = 'MapLastest';
let activeDefaultPhysicalMapId = DEFAULT_PHYSICAL_MAP_ID;

export function getDefaultPhysicalMapId() {
  return activeDefaultPhysicalMapId;
}

export function isDefaultPhysicalMap(mapId, defaultMapId = activeDefaultPhysicalMapId) {
  if (!mapId || !defaultMapId) return false;
  return mapId.toUpperCase() === String(defaultMapId).toUpperCase();
}

/**
 * Fetch persistent LiDAR waypoints from database (only those of mapId when given)
 */
export async function fetchWaypoints(mapId = null, signal) {
  const res = await fetch(`${API_BASE}/map/waypoints${mapQuery(mapId)}`, { signal, cache: 'no-store' });
  if (!res.ok) throw new Error('Không thể tải danh sách Waypoints');
  return res.json();
}

/**
 * Save (create or upsert) a waypoint coordinate
 */
// Loi tu backend (vd. 400 "nam trong vung cam dung ... xoa endpoint truoc"): dung nguyen loi giai thich.
async function errorFromResponse(res, fallback) {
  const body = await res.json().catch(() => null);
  const detail = typeof body?.detail === 'string' ? body.detail : null;
  return Object.assign(new Error(detail || fallback), { status: res.status });
}

export async function saveWaypoint(waypoint) {
  const res = await fetch(`${API_BASE}/map/waypoints`, {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(waypoint),
  });
  if (!res.ok) throw await errorFromResponse(res, 'Lỗi khi lưu Waypoint');
  return res.json();
}

/**
 * Update an existing endpoint/waypoint by ID
 */
export async function updateWaypoint(waypointId, waypoint) {
  const res = await fetch(`${API_BASE}/map/waypoints/${waypointId}`, {
    method: 'PUT',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(waypoint),
  });
  if (!res.ok) throw await errorFromResponse(res, 'Lỗi khi cập nhật Endpoint');
  return res.json();
}

/**
 * Delete a waypoint by ID
 */
export async function deleteWaypoint(waypointId) {
  const res = await fetch(`${API_BASE}/map/waypoints/${waypointId}`, {
    method: 'DELETE',
    headers: getAuthHeaders(),
  });
  if (!res.ok) throw await errorFromResponse(res, 'Lỗi khi xóa Waypoint');
  return res.json();
}

/**
 * Fetch all Robot Workflows
 */
export async function fetchWorkflows() {
  const res = await fetch(`${API_BASE}/workflows`);
  if (!res.ok) throw await errorFromResponse(res, `Máy chủ trả lỗi ${res.status} khi tải workflow. Thử tải lại sau vài giây.`);
  return res.json();
}

export async function fetchGuestScenarioCopies() {
  const response = await fetch(`${API_BASE}/workflows/guest-scenarios`);
  if (!response.ok) throw new Error('Could not load saved guest scenario edits.');
  return response.json();
}

export async function saveGuestScenarioCopy(scenarioId, copy) {
  const response = await fetch(`${API_BASE}/workflows/guest-scenarios/${encodeURIComponent(scenarioId)}`, {
    method: 'PUT',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(copy),
  });
  if (!response.ok) throw await errorFromResponse(response, 'Could not save the guest scenario.');
  return response.json();
}

/**
 * Fetch a single workflow by ID
 */
export async function fetchWorkflowById(workflowId) {
  const res = await fetch(`${API_BASE}/workflows/${encodeURIComponent(workflowId)}`);
  if (!res.ok) throw new Error('Không thể tải chi tiết Workflow');
  return res.json();
}

/**
 * Create or save a workflow with steps
 */
export async function saveWorkflow(workflow) {
  const payload = workflow.trigger_type === 'AUTO_DETECT' ? { ...workflow, trigger_type: 'MANUAL' } : workflow;
  const res = await fetch(`${API_BASE}/workflows`, {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    const detail = body?.detail;
    throw new Error(Array.isArray(detail) ? detail.map((item) => item.msg).join('; ') : detail || 'Lỗi khi lưu Workflow');
  }
  return res.json();
}

async function updateWorkflow(workflowId, fields) {
  const res = await fetch(`${API_BASE}/workflows/${encodeURIComponent(workflowId)}`, {
    method: 'PUT', headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(fields),
  });
  if (!res.ok) throw await errorFromResponse(res, 'Không cập nhật được workflow');
  return res.json();
}

export function setWorkflowActive(workflowId, isActive) {
  return updateWorkflow(workflowId, { is_active: isActive });
}

export function activatePhysicalWorkflow(workflow) {
  return updateWorkflow(workflow.id, { is_active: true, execution_config: workflow.execution_config });
}

export function saveWorkflowSchedule(workflowId, { trigger_type, is_active, execution_config }) {
  return updateWorkflow(workflowId, { trigger_type, is_active, execution_config });
}

export async function previewWorkflowSchedule(executionConfig, signal) {
  const res = await fetch(`${API_BASE}/workflows/schedule-preview`, {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ execution_config: { ...executionConfig, route: null } }),
    signal,
  });
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    const detail = body?.detail;
    throw new Error(Array.isArray(detail) ? detail.map((item) => item.msg).join('; ') : detail || 'Không xem được lịch dự kiến');
  }
  return res.json();
}

/**
 * Delete a workflow by ID
 */
export async function deleteWorkflow(workflowId) {
  const res = await fetch(`${API_BASE}/workflows/${workflowId}`, {
    method: 'DELETE',
    headers: getAuthHeaders(),
  });
  if (!res.ok) throw await errorFromResponse(res, 'Lỗi khi xóa Workflow');
  return res.json();
}

/**
 * Execute or test-run a workflow
 */
export async function checkWorkflowRun({ workflowId, ...task }, signal) {
  const path = workflowId ? `/workflows/${encodeURIComponent(workflowId)}/preflight`
    : '/operations/robot/mission/route/preflight';
  const res = await fetch(API_BASE + path, {
    method: 'POST', signal, cache: 'no-store',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(workflowId ? task : { ...task, mission_id: Array.from(crypto.getRandomValues(new Uint8Array(16)),
      byte => byte.toString(16).padStart(2, '0')).join('') }),
  });
  if (!res.ok) throw await errorFromResponse(res, 'Không kiểm tra được điều kiện chạy.');
  return res.json();
}

export async function executeWorkflow(workflowId, payload = {}) {
  const res = await fetch(`${API_BASE}/workflows/${workflowId}/execute`, {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw await errorFromResponse(res, 'Lỗi khi chạy Workflow');
  return res.json();
}

export async function fetchWorkflowRuns(signal, workflowId) {
  const query = workflowId ? `?${new URLSearchParams({ workflow_id: workflowId })}` : '';
  const res = await fetch(`${API_BASE}/workflows/runs/recent${query}`, {
    signal, headers: getAuthHeaders(), cache: 'no-store',
  });
  if (!res.ok) throw await errorFromResponse(res, 'Không tải được lịch sử chạy workflow');
  return res.json();
}

export async function fetchWorkflowRunHistory(before, signal) {
  const query = before ? `?${new URLSearchParams({ before })}` : '';
  const res = await fetch(`${API_BASE}/workflows/runs/history${query}`, {
    signal, headers: getAuthHeaders(), cache: 'no-store',
  });
  if (!res.ok) throw await errorFromResponse(res, 'Không tải được lịch sử chạy workflow');
  return res.json();
}

export async function reportBatterySpeechDone(runId, presentationId) {
  const response = await fetch(`${API_BASE}/workflows/runs/${encodeURIComponent(runId)}/battery-speech-done`, {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ presentation_id: presentationId }),
  });
  if (!response.ok) throw await errorFromResponse(response, 'Chưa gửi được xác nhận phát lời thoại.');
  return response.json();
}

export async function fetchCurrentWorkflows(signal, { includeRoute = false, robotId = null } = {}) {
  const params = new URLSearchParams();
  if (includeRoute) params.set('include_route', 'true');
  if (robotId) params.set('robot_id', robotId);
  const query = params.toString() ? `?${params.toString()}` : '';
  const res = await fetch(`${API_BASE}/workflows/runs/current${query}`, { signal, cache: 'no-store' });
  if (!res.ok) throw await errorFromResponse(res, 'Không tải được workflow đang chạy');
  return res.json();
}

export async function fetchEscortNavigation(runId, signal) {
  const res = await fetch(`${API_BASE}/workflows/runs/${encodeURIComponent(runId)}/escort-navigation`, {
    headers: getAuthHeaders(), signal, cache: 'no-store',
  });
  if (!res.ok) throw await errorFromResponse(res, 'Không tải được đường dẫn khách.');
  return res.json();
}

export async function reportScreenWorkflow(payload, signal, robotId) {
  const query = robotId ? `?robot_id=${encodeURIComponent(robotId)}` : '';
  const res = await fetch(`${API_BASE}/workflows/runs/screen-status${query}`, {
    method: 'POST', signal, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
  });
  if (!res.ok) throw await errorFromResponse(res, 'Không gửi được trạng thái workflow của màn hình');
  return res.json();
}

export function trackScreenSchedule(slot) {
  const key = Array.from(crypto.getRandomValues(new Uint8Array(16)),
    (byte) => byte.toString(16).padStart(2, '0')).join('');
  const send = async (status) => {
    const res = await fetch(`${API_BASE}/workflows/runs/screen-schedule`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      keepalive: status !== 'RUNNING',
      body: JSON.stringify({ slot, run_key: key, status }),
    });
    if (!res.ok) throw await errorFromResponse(res, 'Không lưu được lượt chạy màn hình.');
    return (await res.json()).accepted;
  };

  let registered = false;
  let pending;
  const heartbeat = () => {
    if (!pending) {
      pending = send('RUNNING')
        .then((accepted) => { registered ||= accepted; })
        .catch(() => {})
        .finally(() => { pending = null; });
    }
    return pending;
  };
  heartbeat();
  const timer = setInterval(heartbeat, 5000);
  return async (status) => {
    clearInterval(timer);
    await pending;
    if (!registered) await heartbeat();
    if (!registered) return;
    try {
      // An identical terminal report is safe to retry if the response was lost.
      await send(status).catch(() => send(status));
    } catch (error) {
      console.warn('Could not record the end of the scheduled screen workflow:', error.message);
    }
  };
}

export async function stopWorkflow(workflowId) {
  const res = await fetch(`${API_BASE}/workflows/${encodeURIComponent(workflowId)}/stop`, { method: 'POST' });
  if (!res.ok) throw await errorFromResponse(res, 'Không dừng được workflow');
}

export async function cancelWorkflowRun(runId) {
  const res = await fetch(`${API_BASE}/workflows/runs/${encodeURIComponent(runId)}/cancel`, {
    method: 'POST',
    headers: getAuthHeaders(),
  });
  if (!res.ok) throw await errorFromResponse(res, 'Không dừng được lượt chạy');
  return res.json();
}

export async function fetchBatterySimulation() {
  const res = await fetch(`${API_BASE}/workflows/runs/battery-simulation`, {
    cache: 'no-store',
    headers: getAuthHeaders(),
  });
  if (!res.ok) throw await errorFromResponse(res, 'Không đọc được trạng thái giả lập pin');
  return res.json();
}

/** percent null turns the simulation off. */
export async function setBatterySimulation(percent) {
  const res = await fetch(`${API_BASE}/workflows/runs/battery-simulation`, {
    method: 'PUT', headers: getAuthHeaders({ 'Content-Type': 'application/json' }), body: JSON.stringify({ percent }),
  });
  if (!res.ok) throw await errorFromResponse(res, 'Không đổi được giả lập pin');
  return res.json();
}

export async function bindWorkflowRoute(workflowId, stepId, route, expectedRouteId, repeatCount, repeatForever) {
  const res = await fetch(`${API_BASE}/workflows/${encodeURIComponent(workflowId)}/steps/${encodeURIComponent(stepId)}/route`, {
    method: 'PUT', headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ route_id: route.id, map_id: route.execution_config.route.map_id,
      expected_route_id: expectedRouteId || null, repeat_count: repeatCount ?? undefined,
      repeat_forever: repeatForever ?? undefined }),
  });
  if (!res.ok) throw await errorFromResponse(res, 'Không gán được tuyến vào bước workflow');
  return res.json();
}

/**
 * Fetch all persistent functional zones from database
 */
export async function fetchZones(mapId = null, signal) {
  const res = await fetch(`${API_BASE}/map/zones${mapQuery(mapId)}`, { signal, cache: 'no-store' });
  if (!res.ok) throw new Error('Không thể tải danh sách Vùng Chức Năng');
  return res.json();
}

/**
 * Danh sách map SLAM (.yaml + .pgm) kèm kích thước, độ phân giải và gốc tọa độ
 */
export async function listMapLayouts(signal) {
  const res = await fetch(`${API_BASE}/map/layouts`, { headers: getAuthHeaders(), signal, cache: 'no-store' });
  if (res.status === 401 || res.status === 403) {
    throw new Error('Phiên đăng nhập không có quyền xem bản đồ. Đăng nhập lại bằng tài khoản quản trị.');
  }
  if (!res.ok) throw new Error(`Backend trả lỗi ${res.status} khi tải danh sách bản đồ.`);
  const data = await res.json();
  if (typeof data?.default_map_id === 'string' && data.default_map_id.trim()) {
    activeDefaultPhysicalMapId = data.default_map_id.trim();
  }
  return data.maps || [];
}

/**
 * Đặt bản đồ SLAM mặc định của hệ thống (lưu trên backend)
 */
export async function setDefaultPhysicalMap(mapId) {
  const res = await fetch(`${API_BASE}/map/default`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
    body: JSON.stringify({ map_id: mapId }),
  });
  if (!res.ok) throw await errorFromResponse(res, 'Không thể đặt bản đồ mặc định.');
  const data = await res.json();
  if (typeof data?.default_map_id === 'string' && data.default_map_id.trim()) {
    activeDefaultPhysicalMapId = data.default_map_id.trim();
  }
  return data;
}

/**
 * Giải mã PGM binary (P5) thành canvas để vẽ bằng drawImage (hàng 0 là đỉnh ảnh)
 */
export function decodePgmToCanvas(buffer) {
  const bytes = new Uint8Array(buffer);
  let pos = 0;
  const tokens = [];
  while (tokens.length < 4 && pos < bytes.length) {
    while (pos < bytes.length && /\s/.test(String.fromCharCode(bytes[pos]))) pos += 1;
    if (bytes[pos] === 0x23) {
      while (pos < bytes.length && bytes[pos] !== 0x0a) pos += 1;
      continue;
    }
    let token = '';
    while (pos < bytes.length && !/\s/.test(String.fromCharCode(bytes[pos]))) {
      token += String.fromCharCode(bytes[pos]);
      pos += 1;
    }
    tokens.push(token);
  }
  pos += 1; // một ký tự trắng ngăn header và pixel
  const [magic, w, h, maxVal] = tokens;
  const width = Number(w);
  const height = Number(h);
  if (magic !== 'P5' || !width || !height || Number(maxVal) > 255 || bytes.length < pos + width * height) {
    throw new Error('File PGM không hợp lệ');
  }

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(width, height);
  for (let i = 0; i < width * height; i += 1) {
    const v = bytes[pos + i];
    img.data[i * 4] = v;
    img.data[i * 4 + 1] = v;
    img.data[i * 4 + 2] = v;
    img.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}

/**
 * Tải ảnh map SLAM và trả về canvas sẵn sàng cho drawImage
 */
export async function fetchMapLayoutImage(mapId) {
  const res = await fetch(`${API_BASE}/map/layouts/${encodeURIComponent(mapId)}/image`, { headers: getAuthHeaders() });
  if (!res.ok) throw new Error(`Không tải được ảnh bản đồ "${mapId}"`);
  return decodePgmToCanvas(await res.arrayBuffer());
}

/**
 * Save (create or upsert) a functional zone
 */
export async function saveZone(zone) {
  const res = await fetch(`${API_BASE}/map/zones`, {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(zone),
  });
  if (!res.ok) throw await errorFromResponse(res, 'Lỗi khi lưu Vùng Chức Năng');
  return res.json();
}

/**
 * Update an existing zone by ID
 */
export async function updateZone(zoneId, zone) {
  const res = await fetch(`${API_BASE}/map/zones/${zoneId}`, {
    method: 'PUT',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(zone),
  });
  if (!res.ok) throw new Error('Lỗi khi cập nhật Vùng Chức Năng');
  return res.json();
}

/**
 * Delete a zone by ID
 */
export async function deleteZone(zoneId) {
  const res = await fetch(`${API_BASE}/map/zones/${zoneId}`, {
    method: 'DELETE',
    headers: getAuthHeaders(),
  });
  if (!res.ok) throw await errorFromResponse(res, 'Lỗi khi xóa Vùng Chức Năng');
  return res.json();
}

/**
 * Lưu bản đồ Occupancy Grid hiện tại vào CSDL và lưu file cố định
 */
export async function saveCurrentLidarMap(mapId = 'phong_lam_viec', name = 'Bản đồ Phòng Làm Việc', floor = 'Phòng Làm Việc') {
  const params = new URLSearchParams({ map_id: mapId, name, floor });
  const res = await fetch(`${API_BASE}/map/save_map?${params.toString()}`, {
    method: 'POST',
    headers: getAuthHeaders(),
  });
  if (!res.ok) throw await errorFromResponse(res, 'Không thể lưu bản đồ');
  return res.json();
}

/**
 * Nạp lại bản đồ cố định đã lưu từ CSDL/file
 */
export async function loadSavedLidarMap(mapId = 'phong_lam_viec') {
  const params = new URLSearchParams({ map_id: mapId, lock: 'true' });
  const res = await fetch(`${API_BASE}/map/load_map?${params.toString()}`, {
    method: 'POST',
    headers: getAuthHeaders(),
  });
  if (!res.ok) throw new Error('Không thể tải bản đồ');
  return res.json();
}

/**
 * Bật/tắt chế độ khóa bản đồ tĩnh
 */
export async function toggleLidarMapLock(lock = null) {
  const params = lock !== null ? `?lock=${lock}` : '';
  const res = await fetch(`${API_BASE}/map/toggle_lock${params}`, {
    method: 'POST',
    headers: getAuthHeaders(),
  });
  if (!res.ok) throw new Error('Không thể thay đổi trạng thái khóa bản đồ');
  return res.json();
}

/**
 * Lấy dữ liệu bản đồ SLAM Occupancy Grid 2D hiện tại
 */
export async function fetchCurrentMap() {
  const res = await fetch(`${API_BASE}/map/current`);
  if (!res.ok) throw new Error('Không thể tải dữ liệu bản đồ hiện tại');
  return res.json();
}

/**
 * Xác định URL WebSocket kết nối tới LiDAR SLAM service (tự động thích ứng localhost/LAN/Pi5)
 */
export function getMapWebSocketUrl() {
  const loc = window.location;
  // On HTTPS origins (e.g. Cloudflare Workers / Tailscale Funnel), always use same-origin wss://
  // to prevent Mixed Content SecurityError even if VITE_PI5_IP is set at build time.
  if (loc.protocol === 'https:') {
    return `wss://${loc.host}/api/v1/map/ws`;
  }
  const customIp = import.meta.env.VITE_PI5_IP;
  if (customIp && customIp !== 'localhost' && customIp !== '127.0.0.1' && customIp !== '100.73.245.66') {
    return `ws://${customIp}:8000/api/v1/map/ws`;
  }
  if (loc.hostname === 'localhost' || loc.hostname === '127.0.0.1') {
    return `ws://127.0.0.1:8000/api/v1/map/ws`;
  }
  return `ws://${loc.host}/api/v1/map/ws`;
}

export async function listSavedMaps() {
  const res = await fetch(`${API_BASE}/map/list_saved_maps`, { headers: getAuthHeaders() });
  if (!res.ok) throw new Error('Không thể lấy danh sách bản đồ đã lưu');
  return res.json();
}

export async function deleteSavedMapFile(mapId, cloudVersion) {
  const query = cloudVersion ? `?${new URLSearchParams({ include_cloud: 'true', cloud_version: cloudVersion })}` : '';
  const res = await fetch(`${API_BASE}/map/saved/${encodeURIComponent(mapId)}${query}`, {
    method: 'DELETE',
    headers: getAuthHeaders(),
  });
  if (!res.ok) throw await errorFromResponse(res, 'Không thể xóa bản đồ');
  const result = await res.json();
  if (cloudVersion && typeof result.cloud_deleted !== 'boolean') {
    throw new Error('Backend chưa xác nhận xóa trên Supabase. Kiểm tra phiên bản backend.');
  }
  return result;
}

async function parseRos2RuntimeResponse(res, fallbackMessage) {
  let data = null;
  try {
    data = await res.json();
  } catch {
    // Phản hồi lỗi từ backend có thể không phải JSON.
  }
  if (!res.ok) throw new Error(data?.detail?.message || data?.detail || data?.message || fallbackMessage);
  return data;
}

export async function fetchRos2RuntimeStatus(signal) {
  const res = await fetch(`${API_BASE}/map/ros2/runtime`, { headers: getAuthHeaders(), signal });
  return parseRos2RuntimeResponse(res, 'Không đọc được trạng thái ROS 2/WSL2');
}

export async function startRos2Mapping() {
  const res = await fetch(`${API_BASE}/map/ros2/start_mapping`, {
    method: 'POST',
    headers: getAuthHeaders(),
  });
  return parseRos2RuntimeResponse(res, 'Không khởi động được chế độ quét map');
}

export async function saveRos2Map(mapName, publish = true) {
  const res = await fetch(`${API_BASE}/map/ros2/save`, {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ name: mapName, publish }),
  });
  return parseRos2RuntimeResponse(res, 'Không lưu được bản đồ ROS 2');
}

export async function publishSavedRos2Map(mapId) {
  const res = await fetch(`${API_BASE}/map/ros2/publish/${encodeURIComponent(mapId)}`, {
    method: 'POST',
    headers: getAuthHeaders(),
  });
  return parseRos2RuntimeResponse(res, 'Không đồng bộ được bản đồ lên Supabase');
}

// Xe THAT tu di quet map: backend chay start_wsl_slam.sh EXPLORE=1 (SLAM + Nav2 + frontier).
export async function startRos2Explore(mapName, autoSave = true, signal) {
  const res = await fetch(`${API_BASE}/map/ros2/start_explore`, {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ name: mapName || 'auto_explored_map', auto_save: autoSave }),
    signal,
  });
  return parseRos2RuntimeResponse(res, 'Không khởi động được chế độ tự quét map');
}

// Dung xe tu quet: tat explorer + Nav2, gui stop toi Pi; GIU SLAM de con luu map.
export async function stopRos2Explore(robotId) {
  const query = robotId ? '?robot_id=' + encodeURIComponent(robotId) : '';
  const res = await fetch(`${API_BASE}/map/ros2/stop_explore` + query, {
    signal: AbortSignal.timeout(10000),
    method: 'POST',
    headers: getAuthHeaders(),
  });
  const result = await parseRos2RuntimeResponse(res, 'Không dừng được chế độ tự quét map');
  if (result?.status !== 'STOPPED' || !result.nav_stopped || !result.motor_acknowledged) {
    throw new Error('Chưa xác nhận được Nav2 và Pi đã nhận lệnh dừng.');
  }
  return result;
}

export async function startRos2Navigation(mapName, piIp = null, robotId = null) {
  const res = await fetch(`${API_BASE}/map/ros2/start_navigation`, {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({
      name: mapName,
      ...(piIp ? { pi_ip: piIp } : {}),
      ...(robotId ? { robot_id: robotId } : {}),
    }),
  });
  return parseRos2RuntimeResponse(res, 'Không bật được chế độ tự đi');
}

// Ghi lai mask vung cam (KEEP_OUT) cua map tu CSDL; Nav2 dang chay thi nap lai ngay.
export async function updateRos2KeepoutMask(mapName) {
  const res = await fetch(`${API_BASE}/map/ros2/keepout_mask/${encodeURIComponent(mapName)}`, {
    method: 'POST',
    headers: getAuthHeaders(),
  });
  return parseRos2RuntimeResponse(res, 'Không áp dụng được vùng cấm cho robot');
}

