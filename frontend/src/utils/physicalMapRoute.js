import { executionConfig, executionError, isChargerMove } from './workflowExecution';

export const SELECTED_MAP_STORAGE_KEY = 'hcrobot.physicalMap.mapId';

export function routeBindingForMap(step, routes, mapId) {
  const params = step?.params || {};
  if (Object.hasOwn(params.route_bindings || {}, mapId)) return params.route_bindings[mapId];
  const legacyMap = params.map_id || routes.find((route) => route.id === params.route_id)?.execution_config?.route?.map_id;
  if (!mapId || (params.route_id && legacyMap === mapId)) return params;
  return !params.route_id && !Object.keys(params.route_bindings || {}).length ? params : {};
}

export function unconfiguredRouteSteps(workflow, routes = [], mapId) {
  return (workflow.steps || []).filter((step) => step.type === 'FOLLOW_ROUTE'
    && !routeBindingForMap(step, routes, mapId).route_id
    && (mapId || !Object.values(step.params?.route_bindings || {}).some((binding) => binding.route_id)));
}

export function workflowUsesRoutes(workflow) {
  return (workflow?.steps || []).some((step) => step.type === 'FOLLOW_ROUTE');
}

export function workflowUsesVehicle(workflow) {
  if (!workflow) return false;
  return workflow.execution_config?.execution_mode === 'ROBOT'
    || (workflow.steps || []).some((step) => step.type === 'FOLLOW_ROUTE' || (step.type === 'MOVE' && !isChargerMove(step)));
}

export function physicalWorkflowLibrary(workflows) {
  return (workflows || []).filter((workflow) => !workflow?.execution_config?.route);
}

export function workflowRouteTargets(workflows) {
  return physicalWorkflowLibrary(workflows).filter(workflowUsesRoutes);
}

export function physicalWorkflowForMap(workflow, routes, mapId, { allowPendingRoutes = false } = {}) {
  const pending = unconfiguredRouteSteps(workflow, routes, mapId);
  if (pending.length && !allowPendingRoutes) throw new Error(`Map ${mapId} còn bước Đi theo tuyến chưa được gán. Gán đủ tuyến trước khi chạy.`);
  const candidate = { ...workflow, is_active: true,
    execution_config: { ...executionConfig(workflow.execution_config), execution_mode: 'ROBOT' } };
  const error = executionError(candidate, { forSave: pending.length > 0 });
  if (error) throw new Error(error);
  const expanded = expandWorkflowRoutes({ ...candidate, steps: (candidate.steps || []).filter((step) => !pending.includes(step)) }, routes, { mapId });
  const moves = expanded.steps.filter((step) => step.type === 'MOVE' && !isChargerMove(step)); // a charger is picked at run time
  if (!moves.length && !pending.length) throw new Error('Workflow cần ít nhất một bước di chuyển.');
  if (moves.some((step) => step.params?.map_id !== mapId)) throw new Error('Các bước di chuyển phải dùng cùng bản đồ đang mở.');
  return candidate;
}

export function routeStepOnMap(workflow, stepId, routes, mapId) {
  const step = workflow?.steps?.find((s) => s.step_id === stepId && s.type === 'FOLLOW_ROUTE');
  if (!step) throw new Error('Chọn bước Đi theo tuyến cần cấu hình.');
  const binding = routeBindingForMap(step, routes, mapId);
  const route = routes.find((route) => route.id === binding.route_id && route.execution_config?.route?.map_id === mapId);
  return { step, binding, route };
}

export function newMapRoute(mapId) {
  return {
    name: 'Tuyến di chuyển mới', description: '', trigger_type: 'MANUAL', is_active: true,
    execution_config: { ...executionConfig(), route: { map_id: mapId, frame_id: 'map', points: [] } },
    steps: [],
  };
}

export function routePoint(x, y, endpoint = null) {
  return {
    id: `rp-${globalThis.crypto?.randomUUID?.() || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`}`,
    endpoint_id: endpoint?.id || null,
    name: endpoint?.name || 'Điểm trung gian',
    x: Number(x), y: Number(y), yaw: Number(endpoint?.yaw || 0),
  };
}

export function routeIsClosed(points) {
  if (points.length < 3) return false;
  const first = points[0], last = points[points.length - 1];
  return Math.hypot(first.x - last.x, first.y - last.y) < 1e-6;
}

export function closeRoutePoints(points) {
  if (routeIsClosed(points) || points.length < 2) return points;
  if (!points.some((point) => Math.hypot(point.x - points[0].x, point.y - points[0].y) >= 1e-6)) return points;
  if (points.length >= 200) throw new Error('Tuyến tối đa 200 điểm, cần chừa một điểm để quay về điểm đầu.');
  // Persist an actual return leg, so existing workflow executors also close the loop.
  return [...points, { ...points[0], id: routePoint(points[0].x, points[0].y).id }];
}

export function pickRoutePoints(points, point, closeToStart = false, insertBefore = null) {
  if (insertBefore !== null) {
    if (points.length >= 200) throw new Error('Tuyến tối đa 200 điểm.');
    if (!Number.isInteger(insertBefore) || insertBefore <= 0 || insertBefore >= points.length) {
      throw new Error('Chặng cần chèn điểm đã thay đổi. Chọn lại chặng trên bản đồ.');
    }
    return [...points.slice(0, insertBefore), point, ...points.slice(insertBefore)];
  }
  if (routeIsClosed(points)) return points;
  if (closeToStart) return closeRoutePoints(points);
  if (points.length >= 200) throw new Error('Tuyến tối đa 200 điểm.');
  return [...points, point];
}

export function removeRoutePoint(points, pointId) {
  const closed = routeIsClosed(points);
  const editable = closed ? points.slice(0, -1) : points;
  const remaining = editable.filter((point) => point.id !== pointId);
  if (remaining.length === editable.length) return points;
  return closed ? closeRoutePoints(remaining) : remaining;
}

export function relocateRoutePoint(points, index, x, y) {
  const point = points[index];
  if (!point || (point.x === x && point.y === y)) return points;
  const closed = routeIsClosed(points);
  const last = points.length - 1;
  if (closed && index === last) index = 0;
  const original = points[index];
  const moved = {
    ...original, x, y, endpoint_id: null,
    name: original.endpoint_id ? 'Điểm trung gian' : original.name,
  };
  return points.map((entry, i) => {
    if (i === index) return moved;
    if (closed && index === 0 && i === last) return { ...moved, id: entry.id };
    return entry;
  });
}

export function routePointRole(points, index, language = 'VI') {
  const vi = language !== 'EN';
  const closed = routeIsClosed(points);
  if (index === 0) return closed ? (vi ? 'Điểm đầu / cuối' : 'Start / End') : (vi ? 'Điểm đầu' : 'Start point');
  if (index === points.length - 1) return closed ? (vi ? 'Quay về điểm đầu' : 'Return to start') : (vi ? 'Điểm cuối' : 'End point');
  return vi ? 'Điểm trung gian' : 'Waypoint';
}

export function routeWorkflow(draft) {
  const config = executionConfig(draft.execution_config);
  const route = config.route;
  if (!draft.name?.trim()) throw new Error('Nhập tên tuyến đường.');
  if (!route?.map_id || route.frame_id !== 'map') throw new Error('Tuyến cần gắn với bản đồ hợp lệ.');
  if (route.points.length < 2 || route.points.length > 200) throw new Error('Chọn từ 2 đến 200 điểm cho tuyến.');
  if (route.points.some((p) => ![p.x, p.y, p.yaw].every(Number.isFinite))) throw new Error('Tọa độ tuyến không hợp lệ.');
  const error = executionError(draft);
  if (error) throw new Error(error);
  return {
    ...draft,
    name: draft.name.trim(),
    execution_config: config,
    steps: route.points.map((point, index) => ({
      step_id: point.id, type: 'MOVE', title: `${index + 1}. ${point.name}`,
      params: {
        map_id: route.map_id, frame_id: 'map', target_type: point.endpoint_id ? 'WAYPOINT' : 'COORDINATES',
        target_waypoint_id: point.endpoint_id, target_value: point.endpoint_id || point.id,
        waypoint_name: point.name, target_x: point.x, target_y: point.y, target_yaw: point.yaw,
        from_waypoint: index ? route.points[index - 1].endpoint_id || route.points[index - 1].id : 'CURRENT', speed: 0.12, timeout_sec: 120,
      },
    })),
  };
}

export function moveRoutePoint(points, index, delta) {
  const target = index + delta;
  if (target < 0 || target >= points.length) return points;
  const result = [...points];
  [result[index], result[target]] = [result[target], result[index]];
  return result;
}

export function expandWorkflowRoutes(workflow, routes, { mapId, preferredMapId } = {}) {
  const routeSteps = (workflow.steps || []).filter((step) => step.type === 'FOLLOW_ROUTE');
  if (!mapId && routeSteps.some((step) => Object.keys(step.params?.route_bindings || {}).length)) {
    const maps = new Set(routes.map((route) => route.execution_config?.route?.map_id).filter(Boolean));
    const readyMaps = [...maps].filter((id) => !unconfiguredRouteSteps(workflow, routes, id).length);
    mapId = readyMaps.includes(preferredMapId) ? preferredMapId : readyMaps.length === 1 ? readyMaps[0] : null;
    if (!mapId) throw new Error('Mở Khu vực robot làm việc và chọn bản đồ có đủ tuyến trước khi mô phỏng.');
  }
  const steps = (workflow.steps || []).flatMap((step) => {
    if (step.type !== 'FOLLOW_ROUTE') return [step];
    const binding = routeBindingForMap(step, routes, mapId);
    const route = routes.find((r) => r.id === binding.route_id && r.is_active);
    if (!route?.execution_config?.route) throw new Error('Tuyến chưa được gán hoặc không còn khả dụng. Cấu hình tuyến trong Khu vực robot làm việc.');
    if (mapId && route.execution_config.route.map_id !== mapId) throw new Error('Tuyến phải thuộc bản đồ đang mở.');
    const count = binding.repeat_forever === true ? 1 : binding.repeat_count ?? 1; // preview shows one lap
    if (!Number.isInteger(count) || count < 1 || count > 100) throw new Error('Số vòng của tuyến phải từ 1 đến 100.');
    const moves = routeWorkflow({ ...route, trigger_type: 'MANUAL' }).steps;
    const expanded = Array.from({ length: count }, (_, round) => moves.map((move, index) => ({
      ...move, step_id: round === 0 && index === 0 ? step.step_id : `${step.step_id}::${round}::${index}`,
      params: { ...move.params, source_route_id: route.id, source_route_step_id: step.step_id },
    }))).flat();
    if (step.params.next_step_id) expanded[expanded.length - 1].params.next_step_id = step.params.next_step_id;
    return expanded;
  });
  if (steps.length > 2000) throw new Error('Workflow sau khi mở tuyến vượt 2000 bước. Giảm số vòng.');
  return { ...workflow, steps };
}
