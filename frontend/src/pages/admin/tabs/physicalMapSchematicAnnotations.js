import { rotateCanvasPoint } from './physicalMapView.js';

export const SCHEMATIC_ANNOTATIONS = {
  ROOM: { label: 'Phòng', labelEn: 'Room', color: '#7046B4', tint: '#F3EDFC', icon: 'M2 11h8 M3 11V1h6v10 M7 6h.5' },
  WAYPOINT: { label: 'Điểm đến', labelEn: 'Destination', color: '#087C78', tint: '#E6F7F5', icon: 'M10 5c0 2.6-4 6-4 6S2 7.6 2 5a4 4 0 1 1 8 0Z M6 5h.1' },
  CHARGER: { label: 'Trạm sạc', labelEn: 'Charging station', color: '#197546', tint: '#E9F7EC', icon: 'M7 1 2 7h4l-1 4 5-6H6Z' },
  PARK: { label: 'Điểm đỗ', labelEn: 'Parking point', color: '#2457A2', tint: '#EAF1FF', icon: 'M4 10V2h3a2.2 2.2 0 0 1 0 4.4H4' },
  KEEP_OUT: { label: 'Cấm vào', labelEn: 'Keep-out', color: '#AF344A', tint: '#FCECF0', icon: 'M10.5 6a4.5 4.5 0 1 1-9 0 4.5 4.5 0 0 1 9 0Z M3 3l6 6' },
  SPEED_ZONE: { label: 'Giới hạn tốc độ', labelEn: 'Speed limit', color: '#895209', tint: '#FFF4DD', icon: 'M2 9a4.5 4.5 0 1 1 8 0 M6 8l2-3' },
  NO_STOP: { label: 'Cấm dừng', labelEn: 'No stopping', color: '#A03383', tint: '#FCECF8', icon: 'M4 1.5h4L10.5 4v4L8 10.5H4L1.5 8V4Z M4 6h4' },
  ROUTE: { label: 'Tuyến đường', labelEn: 'Route', color: '#315CCB', tint: '#E8EFFF', icon: 'M1.5 6h9 M7 2.5 10.5 6 7 9.5' },
  ESTIMATE: { label: 'Vị trí ước tính', labelEn: 'Estimated pose', color: '#97560F', tint: '#FFF3DC', icon: 'M11 6a5 5 0 1 1-10 0 5 5 0 1 1 10 0 M6 3v3 M6 8.5h.1' },
  ROBOT: { label: 'Robot', labelEn: 'Robot', color: '#00786D', tint: '#E6F3EF', icon: 'M6 3V1 M2 4h8v6H2Z M4 7h.5 M7.5 7H8' },
};

const glyphs = new Map();

function drawGlyph(ctx, x, y, style, color) {
  let glyph = glyphs.get(style.icon);
  if (!glyph) {
    glyph = new Path2D(style.icon);
    glyphs.set(style.icon, glyph);
  }
  ctx.save();
  ctx.translate(x - 6, y - 6);
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.5;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.stroke(glyph);
  ctx.restore();
}

function withUprightAnchor(ctx, { x, y }, rotation, draw) {
  const { width, height } = ctx.canvas;
  const screen = rotateCanvasPoint(x, y, width, height, rotation);
  if (screen.x < 0 || screen.x > width || screen.y < 0 || screen.y > height) return;
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(-rotation);
  ctx.setLineDash([]);
  draw(screen);
  ctx.restore();
}

function drawBadge(ctx, screen, name, style, offsetY, showGlyph, occupied) {
  ctx.font = '600 11px system-ui, sans-serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  const letters = Array.from(name?.trim() || style.label);
  let label = letters.join('');
  while (letters.length > 1 && ctx.measureText(label).width > 148) {
    letters.pop();
    label = `${letters.join('')}…`;
  }
  const inset = showGlyph ? 27 : 9;
  const width = Math.ceil(ctx.measureText(label).width) + inset + 9;
  const screenLeft = Math.max(4, Math.min(screen.x - width / 2, ctx.canvas.width - width - 4));
  const left = screenLeft - screen.x;
  const preferred = screen.y + offsetY < 14 ? 28 : offsetY;
  const robot = style === SCHEMATIC_ANNOTATIONS.ROBOT || style === SCHEMATIC_ANNOTATIONS.ESTIMATE;
  const shifts = robot ? [offsetY, -offsetY, offsetY + 25, -offsetY - 25] : [preferred, preferred - 25, preferred + 25, -28, 28, -53, 53];
  const positions = shifts.map((shift) => Math.max(14, Math.min(ctx.canvas.height - 14, screen.y + shift)));
  const position = positions.find((candidate) => (!robot || Math.abs(candidate - screen.y) >= offsetY - 1)
    && (showGlyph || Math.abs(candidate - screen.y) >= 22)
    && !occupied.some((badge) => screenLeft < badge.right + 3 && screenLeft + width > badge.left - 3
      && Math.abs(candidate - badge.y) < 24));
  if (robot && position == null) return;
  const center = position ?? positions[0];
  occupied.push({ left: screenLeft, right: screenLeft + width, y: center });
  const y = center - screen.y;

  ctx.beginPath();
  ctx.roundRect(left, y - 11, width, 22, 7);
  ctx.fillStyle = style.tint;
  ctx.fill();
  ctx.strokeStyle = `${style.color}66`;
  ctx.lineWidth = 1;
  ctx.stroke();

  if (showGlyph) {
    ctx.beginPath();
    ctx.roundRect(left + 4, y - 8, 16, 16, 4);
    ctx.fillStyle = style.color;
    ctx.fill();
    drawGlyph(ctx, left + 12, y, style, '#FFFFFF');
  }
  ctx.fillStyle = style.color;
  ctx.fillText(label, left + inset, y);
}

export function drawSchematicLabel(ctx, point, name, type, rotation, occupied, offsetY = 0) {
  const style = SCHEMATIC_ANNOTATIONS[type];
  withUprightAnchor(ctx, point, rotation, (screen) => drawBadge(ctx, screen, name, style, offsetY, true, occupied));
}

export function drawSchematicEndpoint(ctx, point, name, type, rotation, occupied, emphasized) {
  const style = SCHEMATIC_ANNOTATIONS[type];
  withUprightAnchor(ctx, point, rotation, (screen) => {
    ctx.beginPath();
    ctx.roundRect(-11, -11, 22, 22, 6);
    ctx.fillStyle = emphasized ? style.color : style.tint;
    ctx.fill();
    ctx.strokeStyle = style.color;
    ctx.lineWidth = 1.4;
    ctx.stroke();
    drawGlyph(ctx, 0, 0, style, emphasized ? '#FFFFFF' : style.color);
    drawBadge(ctx, screen, name, style, -28, false, occupied);
  });
}

export function drawSchematicRoute(ctx, points, active = false) {
  if (points.length < 2) return;
  const { color } = SCHEMATIC_ANNOTATIONS.ROUTE;
  ctx.save();
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(points[0].x, points[0].y);
  for (const point of points.slice(1)) ctx.lineTo(point.x, point.y);
  ctx.strokeStyle = `${color}26`;
  ctx.lineWidth = active ? 15 : 12;
  ctx.stroke();
  ctx.strokeStyle = color;
  ctx.lineWidth = active ? 2.5 : 1.7;
  ctx.stroke();

  for (let i = 1; i < points.length; i += 1) {
    const start = points[i - 1];
    const end = points[i];
    const dx = end.x - start.x;
    const dy = end.y - start.y;
    const length = Math.hypot(dx, dy);
    if (length < 36) continue;
    const count = Math.min(4, Math.max(1, Math.floor(length / 70)));
    for (let j = 1; j <= count; j += 1) {
      const t = j / (count + 1);
      ctx.save();
      ctx.translate(start.x + t * dx, start.y + t * dy);
      ctx.rotate(Math.atan2(dy, dx));
      ctx.beginPath();
      ctx.moveTo(-4, -3.5);
      ctx.lineTo(1, 0);
      ctx.lineTo(-4, 3.5);
      ctx.stroke();
      ctx.restore();
    }
  }
  ctx.restore();
}
