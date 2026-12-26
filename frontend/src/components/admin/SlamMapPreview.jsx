import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Maximize, Minus, Plus, ScanLine } from 'lucide-react';
import { useRobotControlText } from '../../context/RobotControlLanguage';
import { ROS_MSG_TYPES, ROS_TOPICS, parseLaserScan, quaternionToYaw } from '../../services/rosbridgeService';
import { composeMapPose, endpointScanPose, laserPointToMap } from '../../pages/admin/tabs/physicalMapNavigation';
import { DEFAULT_VIEW, mapFrame, panView, zoomViewAt } from '../../pages/admin/tabs/physicalMapView';

const frame = (name) => name?.replace(/^\//, '');
const stampMs = (stamp) => stamp?.sec * 1000 + stamp?.nanosec / 1e6;

// Share the page's Rosbridge subscriptions. Never place raw odometry directly on /map.
export function watchMapOverlay(client, update) {
  const samples = [];
  let transform;
  let expiry;
  const offTf = client.subscribe('/tf', 'tf2_msgs/TFMessage', (msg) => {
    for (const t of msg.transforms || []) {
      if (frame(t.header?.frame_id) !== 'map' || frame(t.child_frame_id) !== 'odom') continue;
      const { translation, rotation } = t.transform;
      transform = { x: translation.x, y: translation.y, yaw: quaternionToYaw(rotation.z, rotation.w), at: Date.now() };
    }
  });
  const offOdom = client.subscribe(ROS_TOPICS.ODOM, ROS_MSG_TYPES.ODOMETRY, (msg) => {
    if (frame(msg.header?.frame_id) !== 'odom' || !msg.pose?.pose) return;
    const { position, orientation } = msg.pose.pose;
    samples.push({ x: position.x, y: position.y, yaw: quaternionToYaw(orientation.z, orientation.w), stamp: stampMs(msg.header.stamp) });
    if (samples.length > 30) samples.shift();
  });
  const offScan = client.subscribe(ROS_TOPICS.SCAN, ROS_MSG_TYPES.LASER_SCAN, (msg) => {
    if (!transform || Date.now() - transform.at > 2000 || !['laser', 'laser_frame'].includes(frame(msg.header?.frame_id))) return;
    const pose = endpointScanPose(transform, samples, stampMs(msg.header.stamp));
    if (!pose) return;
    const hits = parseLaserScan(msg).map((point) => laserPointToMap(point, pose)).filter(Boolean);
    update({ pose: composeMapPose(transform, samples.at(-1)), hits });
    clearTimeout(expiry);
    expiry = setTimeout(() => update(null), 1000);
  });
  return () => {
    clearTimeout(expiry);
    offTf();
    offOdom();
    offScan();
  };
}

function makeRaster(grid) {
  const { width, height, resolution } = grid?.metadata || {};
  if (!(width > 0 && height > 0 && resolution > 0) || grid.gridData?.length !== width * height) return null;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  const pixels = context.createImageData(width, height);
  // Row zero in nav_msgs/OccupancyGrid is the bottom of the map.
  for (let i = 0; i < grid.gridData.length; i++) {
    const cell = grid.gridData[i];
    if (cell < 0) continue;
    const offset = 4 * ((height - 1 - Math.floor(i / width)) * width + i % width);
    pixels.data[offset] = pixels.data[offset + 1] = pixels.data[offset + 2] = cell >= 65 ? 25 : 250;
    pixels.data[offset + 3] = 255;
  }
  context.putImageData(pixels, 0, 0);
  return { canvas, widthMeters: width * resolution, heightMeters: height * resolution };
}

export const SlamMapPreview = React.memo(function SlamMapPreview({ grid, rosClient }) {
  const rc = useRobotControlText();
  const canvas = useRef(null);
  const raster = useMemo(() => makeRaster(grid), [grid]);
  const [view, setView] = useState(DEFAULT_VIEW);
  const [overlay, setOverlay] = useState(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const live = grid?.live && rosClient;

  useEffect(() => {
    setOverlay(null);
    setView(DEFAULT_VIEW);
    if (live) return watchMapOverlay(live, setOverlay);
  }, [live]);

  useEffect(() => {
    if (!canvas.current) return;
    const observer = new ResizeObserver(([entry]) => setSize(entry.contentRect));
    observer.observe(canvas.current);
    return () => observer.disconnect();
  }, [Boolean(raster)]);

  const { width, height } = size;
  useEffect(() => {
    if (!raster || width < 50 || height < 50) return;
    const ctx = canvas.current.getContext('2d');
    const ratio = window.devicePixelRatio || 1;
    canvas.current.width = Math.round(width * ratio);
    canvas.current.height = Math.round(height * ratio);
    ctx.scale(ratio, ratio);
    const { offsetX, offsetY, roomW, roomH, scale } = mapFrame(width, height, { ...raster, view });
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(raster.canvas, offsetX, offsetY, roomW, roomH);
    if (!live || !overlay) return;
    const { origin_x, origin_y } = grid.metadata;
    const x = (point) => offsetX + (point.x - origin_x) * scale;
    const y = (point) => offsetY + roomH - (point.y - origin_y) * scale;
    ctx.fillStyle = '#e44928';
    for (const hit of overlay.hits) ctx.fillRect(x(hit) - 1.5, y(hit) - 1.5, 3, 3);
    ctx.translate(x(overlay.pose), y(overlay.pose));
    ctx.rotate(-overlay.pose.yaw);
    ctx.fillStyle = '#0875d1';
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(14, 0);
    ctx.lineTo(-9, -9);
    ctx.lineTo(-5, 0);
    ctx.lineTo(-9, 9);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  }, [raster, grid, view, overlay, live, width, height]);

  if (!raster) return (
    <div role="status" className="flex h-full flex-col items-center justify-center gap-3 px-4 text-center text-sm">
      <ScanLine size={28} aria-hidden="true" />
      {rosClient ? rc('Waiting for the ROS 2 map…') : rc('Start mapping or navigation to see the map here.')}
    </div>
  );
  const zoom = (factor) => setView((v) => zoomViewAt(v, factor, width / 2, height / 2, width, height, raster));
  return (
    <div className="slam-preview relative h-full overflow-hidden">
      <canvas ref={canvas} aria-label={rc('2D map')} className="block h-full w-full touch-none cursor-grab active:cursor-grabbing"
        onPointerDown={(event) => event.currentTarget.setPointerCapture(event.pointerId)}
        onPointerMove={(event) => {
          if (event.currentTarget.hasPointerCapture(event.pointerId)) {
            const { movementX, movementY } = event;
            setView((v) => panView(v, movementX, movementY, width, height, raster));
          }
        }}
      />
      <div className="absolute left-3 top-3 rounded-md bg-[#252823] px-2 py-1 text-xs">
        {live ? rc('Live map') : rc('Map snapshot')}
      </div>
      <div className="absolute bottom-3 right-3 flex flex-col gap-1 rounded-lg bg-[#252823] p-1">
        <button type="button" className="slam-tool" aria-label={rc('Zoom in')} onClick={() => zoom(1.35)}><Plus size={16} /></button>
        <button type="button" className="slam-tool" aria-label={rc('Zoom out')} onClick={() => zoom(1 / 1.35)}><Minus size={16} /></button>
        <button type="button" className="slam-tool" aria-label={rc('Fit map to view')} onClick={() => setView(DEFAULT_VIEW)}><Maximize size={15} /></button>
      </div>
    </div>
  );
});
