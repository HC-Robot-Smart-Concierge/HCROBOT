import React from 'react';
import { Compass, MapPin, Gauge, ShieldCheck } from 'lucide-react';

import { LobbyFloorPlan } from './LobbyFloorPlan';
import { meterToSvg, originalLobbyWaypoint, resolveMoveTarget, resolveSimulatorWaypoint, ROBOT_INITIAL_POSE, SIMULATOR_HOTEL_ZONES } from './workflowSimulatorUtils';
import { LOBBY_PADDING, LOBBY_SVG_WIDTH, LOBBY_SVG_HEIGHT, LOBBY_VIEW_BOX } from './simulatorLobbyLayout';
import { planSimulatorRoute, simulatorGoalViolation } from './simulatorNavigation';

// Footprints in the existing live kiosk floor image.
const kioskObstacles = [
  [0, 0.25, 0, 5.75], [0, 0.25, 6.75, 12.60],
  [19.35, 19.60, 0, 3], [19.35, 19.60, 4.06, 12.60],
  [9.70, 13.10, 4, 8.65], [5.60, 7.45, 5.35, 7.15],
  [12.50, 12.85, 11, 12.60], [12.60, 12.95, 0, 1.45],
  [0, 2.30, 8.30, 12.60], [0, 4.70, 0, 1.60],
  [15.30, 19.60, 7.60, 10], [17.80, 19.60, 4.06, 7.80],
  [17.80, 19.60, 0, 3], [15.30, 18, 0, 1.90],
].map(([minX, maxX, minY, maxY]) => ({ minX, maxX, minY, maxY }));

export const Kiosk2DMapPreview = ({ activeStep, preview = false, robotId = 'Robot' }) => {
  const params = activeStep?.params || {};
  const isMove = activeStep?.type === 'MOVE';
  const waypointName = params.waypoint_name || params.target_value || 'Quầy Lễ Tân';
  const speed = params.speed || 0.4;

  const x = parseFloat(params.target_x), y = parseFloat(params.target_y);
  const liveTarget = Number.isFinite(x) && Number.isFinite(y)
    ? { x, y }
    : originalLobbyWaypoint(params.target_waypoint_id || params.target_value);
  const target = preview ? resolveMoveTarget(activeStep) : liveTarget;
  const origin = preview ? resolveSimulatorWaypoint(params.from_waypoint) : originalLobbyWaypoint(params.from_waypoint);
  const start = origin || ROBOT_INITIAL_POSE;
  const startPixel = meterToSvg(start.x, start.y);
  const targetPixel = target && meterToSvg(target.x, target.y);
  const zones = preview ? SIMULATOR_HOTEL_ZONES : [];
  const route = isMove && target && !simulatorGoalViolation(target, zones)
    ? planSimulatorRoute(start, target, zones, preview ? undefined : kioskObstacles)?.map(point => {
        const { x, y } = meterToSvg(point.x, point.y);
        return `${x},${y}`;
      }).join(' ')
    : '';

  return (
    <div className="space-y-3 animate-in fade-in duration-300">
      {/* Header HUD */}
      <div className="flex items-center justify-between pb-1 border-b border-[#E0D0B4]">
        <h4 className="text-xs font-black text-cyan-800 flex items-center gap-1.5 uppercase tracking-wide">
          <Compass className="w-4 h-4 text-cyan-600 animate-spin" />
          {isMove ? 'Bản Đồ 2D Điều Hướng Tự Hành (SLAM + LiDAR)' : 'Sơ Đồ Bản Đồ Sảnh Tầng 1 (Floor Map)'}
        </h4>
        <span className="px-2.5 py-0.5 rounded-full text-[10px] font-mono font-bold bg-cyan-100 text-cyan-900 border border-cyan-300">
          TẦNG 1 • LOBBY
        </span>
      </div>

      {/* Interactive 2D Floor Plan Blueprint */}
      <div className="relative rounded-2xl bg-[#09101d] border-2 border-cyan-400/40 p-2 overflow-hidden shadow-xl">
        <svg viewBox={LOBBY_VIEW_BOX} className="w-full h-auto select-none" aria-label="Bản đồ sảnh tầng trệt">
          {preview
            ? <LobbyFloorPlan />
            : <image href="/maps/3.png" x={LOBBY_PADDING} y={LOBBY_PADDING} width={LOBBY_SVG_WIDTH}
                height={LOBBY_SVG_HEIGHT} preserveAspectRatio="none" pointerEvents="none" />}
          {route && <polyline points={route} fill="none" stroke="#0891b2" strokeWidth="2.5" strokeDasharray="4 4" />}
          <circle cx={startPixel.x} cy={startPixel.y} r="5" fill="#0891b2" stroke="white" strokeWidth="2">
            <title>{robotId || 'Robot'}</title>
          </circle>
          {targetPixel && <circle cx={targetPixel.x} cy={targetPixel.y} r="5" fill="#f59e0b" stroke="white" strokeWidth="2">
            <title>{waypointName}</title>
          </circle>}
        </svg>
      </div>

      {/* Luminous Telemetry Footer Cards */}
      <div className="grid grid-cols-3 gap-2 text-[11px]">
        <div className="p-2.5 rounded-2xl bg-white border border-[#E0D0B4] shadow-sm flex items-center gap-2">
          <div className="w-7 h-7 rounded-lg bg-amber-50 text-amber-600 flex items-center justify-center shrink-0">
            <MapPin className="w-3.5 h-3.5" />
          </div>
          <div className="truncate">
            <span className="text-[9px] text-stone-500 block uppercase font-bold">Đích đến:</span>
            <span className="font-extrabold text-stone-900 truncate block">{waypointName}</span>
          </div>
        </div>

        <div className="p-2.5 rounded-2xl bg-white border border-[#E0D0B4] shadow-sm flex items-center gap-2">
          <div className="w-7 h-7 rounded-lg bg-cyan-50 text-cyan-600 flex items-center justify-center shrink-0">
            <Gauge className="w-3.5 h-3.5" />
          </div>
          <div>
            <span className="text-[9px] text-stone-500 block uppercase font-bold">Vận tốc:</span>
            <span className="font-mono font-black text-cyan-800">{speed} m/s</span>
          </div>
        </div>

        <div className="p-2.5 rounded-2xl bg-white border border-[#E0D0B4] shadow-sm flex items-center gap-2">
          <div className="w-7 h-7 rounded-lg bg-emerald-50 text-emerald-600 flex items-center justify-center shrink-0">
            <ShieldCheck className="w-3.5 h-3.5" />
          </div>
          <div>
            <span className="text-[9px] text-stone-500 block uppercase font-bold">Trạng thái:</span>
            <span className="font-bold text-emerald-700">{isMove ? 'Đang dẫn đường' : 'Đã định vị'}</span>
          </div>
        </div>
      </div>
    </div>
  );
};
