import { drawOccupancyRaster, occupancyCanvas, FREE, UNKNOWN, WALL } from '../../../utils/occupancyRaster.js';
import { rotateCanvasPoint } from './physicalMapView.js';

const STORAGE_KEY = 'hcrobot.physicalMap.appearance';
export const MAX_MAP_ROTATION = 45;
export const MAP_GRID_SPACING_METERS = 0.5;
export const DEFAULT_MAP_APPEARANCE = Object.freeze({
  schematic: true,
  showGrid: false,
  filterNoise: true,
  smoothWalls: true,
  hideUnknown: false,
  rotation: null,
});

export function loadMapAppearances() {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY)) || {};
  } catch {
    return {};
  }
}

export function saveMapAppearance(mapId, appearance) {
  try {
    const settings = { ...loadMapAppearances(), [mapId]: appearance };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Keep the current preview available when browser storage is disabled.
  }
}

function classifyPixels({ data, width, height }, map) {
  const cells = new Uint8Array(width * height);
  const freeThreshold = map.freeThreshold ?? 0.196;
  const occupiedThreshold = map.occupiedThreshold ?? 0.65;
  for (let i = 0; i < cells.length; i += 1) {
    if (!data[i * 4 + 3]) continue;
    const gray = data[i * 4] / 255;
    const occupancy = map.negate ? gray : 1 - gray;
    cells[i] = occupancy < freeThreshold ? FREE : occupancy > occupiedThreshold ? WALL : UNKNOWN;
  }
  return cells;
}

export function getScannedRows(image, map) {
  const { width, height } = image;
  const cells = classifyPixels(image, map);
  const rows = [];
  for (let y = 0; y < height; y += 1) {
    const start = y * width;
    let left = 0;
    let right = width;
    while (left < right && cells[start + left] === UNKNOWN) left += 1;
    if (left === right) continue;
    while (cells[start + right - 1] === UNKNOWN) right -= 1;
    rows.push({ y, left, right });
  }
  return { width, height, rows };
}

export function getRotatedScanBounds(scan, widthMeters, heightMeters, angle) {
  if (!scan?.rows.length) return null;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const cellW = widthMeters / scan.width;
  const cellH = heightMeters / scan.height;
  const bounds = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const row of scan.rows) {
    for (const column of [row.left, row.right]) {
      const x = column * cellW - widthMeters / 2;
      for (const line of [row.y, row.y + 1]) {
        const y = line * cellH - heightMeters / 2;
        const rx = x * cos - y * sin;
        const ry = x * sin + y * cos;
        bounds.minX = Math.min(bounds.minX, rx);
        bounds.minY = Math.min(bounds.minY, ry);
        bounds.maxX = Math.max(bounds.maxX, rx);
        bounds.maxY = Math.max(bounds.maxY, ry);
      }
    }
  }
  return bounds;
}

// A one-cell spur or notch has three occupied neighbours on one side,
// three free neighbours on the other and matching neighbours along the wall.
function hasStraightEdge(cells, i, along, across, sideNeighbours) {
  if (cells[i - along] !== sideNeighbours || cells[i + along] !== sideNeighbours) return false;
  const sideMatches = (offset, kind) => cells[i + offset - along] === kind
    && cells[i + offset] === kind && cells[i + offset + along] === kind;
  return (sideMatches(across, WALL) && sideMatches(-across, FREE))
    || (sideMatches(-across, WALL) && sideMatches(across, FREE));
}

export function cleanMapPixels(image, map, { filterNoise, smoothWalls, hideUnknown }) {
  const { data, width, height } = image;
  const cells = classifyPixels(image, map);
  const output = new Uint8ClampedArray(data);
  const wallShade = map.negate ? 255 : 0;
  const freeShade = map.negate ? 0 : 254;
  const neighbours = [-width - 1, -width, -width + 1, -1, 1, width - 1, width, width + 1];

  if (hideUnknown) {
    for (let i = 0; i < cells.length; i += 1) {
      if (cells[i] === UNKNOWN) output[i * 4 + 3] = 0;
    }
  }
  if (filterNoise || smoothWalls) {
    for (let y = 1; y < height - 1; y += 1) {
      for (let x = 1; x < width - 1; x += 1) {
        const i = y * width + x;
        const cell = cells[i];
        if (cell === UNKNOWN) continue;
        const speck = filterNoise && cell === WALL && neighbours.every((offset) => cells[i + offset] === FREE);
        const opposite = cell === WALL ? FREE : WALL;
        const edge = smoothWalls && (hasStraightEdge(cells, i, 1, width, opposite)
          || hasStraightEdge(cells, i, width, 1, opposite));
        if (speck || edge) output.fill(cell === WALL ? freeShade : wallShade, i * 4, i * 4 + 3);
      }
    }
  }
  return output;
}

export function estimateMapRotation(image, map) {
  const { width, height } = image;
  const cells = classifyPixels(image, map);
  const isWallEdge = (i) => cells[i] === WALL && (cells[i - 1] === FREE || cells[i + 1] === FREE
    || cells[i - width] === FREE || cells[i + width] === FREE);
  let edgeCount = 0;
  for (let y = 1; y < height - 1; y += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      if (isWallEdge(y * width + x)) edgeCount += 1;
    }
  }
  if (edgeCount < 30) return null;

  const sample = [];
  const sampleEvery = Math.ceil(edgeCount / 6000);
  let seen = 0;
  for (let y = 1; y < height - 1; y += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      if (isWallEdge(y * width + x) && seen++ % sampleEvery === 0) sample.push({ x, y });
    }
  }

  // Dominant wall directions put more edge pixels in the same projected rows and columns.
  const diagonal = Math.ceil(Math.hypot(width, height));
  const rows = new Uint32Array(2 * diagonal + 1);
  const cols = new Uint32Array(rows.length);
  const score = (degrees) => {
    const angle = degrees * Math.PI / 180;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    let total = 0;
    rows.fill(0);
    cols.fill(0);
    for (const { x, y } of sample) {
      total += rows[Math.round(x * sin + y * cos) + diagonal]++;
      total += cols[Math.round(x * cos - y * sin) + diagonal]++;
    }
    return total;
  };

  const baseline = score(0);
  let bestRotation = 0;
  let bestScore = baseline;
  let totalScore = 0;
  let candidates = 0;
  const consider = (rotation) => {
    const value = score(rotation);
    totalScore += value;
    candidates += 1;
    if (value > bestScore) {
      bestScore = value;
      bestRotation = rotation;
    }
  };
  for (let rotation = -MAX_MAP_ROTATION; rotation <= MAX_MAP_ROTATION; rotation += 2) consider(rotation);
  const coarseRotation = bestRotation;
  for (let rotation = Math.max(-MAX_MAP_ROTATION, coarseRotation - 2);
    rotation <= Math.min(MAX_MAP_ROTATION, coarseRotation + 2); rotation += 0.25) consider(rotation);
  if (bestScore < 1.08 * totalScore / candidates) return null;
  return bestScore < baseline * 1.03 ? 0 : bestRotation;
}

export function makeMapDisplayCanvas(image, map, appearance) {
  const canvas = document.createElement('canvas');
  canvas.width = image.width;
  canvas.height = image.height;
  const context = canvas.getContext('2d');
  const pixels = context.createImageData(canvas.width, canvas.height);
  pixels.data.set(cleanMapPixels(image, map, appearance));
  context.putImageData(pixels, 0, 0);
  return canvas;
}

// Re-sample the display copy once in the straightened frame. Rotating enlarged
// source pixels instead would turn each step along a wall into a visible tooth.
export function alignMapCells(source, width, height, angle) {
  if (!angle) return { cells: source, width, height };
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const w = Math.ceil(width * Math.abs(cos) + height * Math.abs(sin) - 1e-9);
  const h = Math.ceil(height * Math.abs(cos) + width * Math.abs(sin) - 1e-9);
  const cells = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const dx = x + 0.5 - w / 2;
      const dy = y + 0.5 - h / 2;
      const u = width / 2 + dx * cos + dy * sin;
      const v = height / 2 - dx * sin + dy * cos;
      // Sample the footprint, giving thin walls priority over free space.
      let walls = 0, free = 0;
      if (u < -1 || v < -1 || u > width + 1 || v > height + 1) continue;
      for (let j = -1; j <= 1; j++) {
        for (let i = -1; i <= 1; i++) {
          const col = Math.floor(u + (i * cos + j * sin) / 3);
          const row = Math.floor(v + (j * cos - i * sin) / 3);
          if (col < 0 || col >= width || row < 0 || row >= height) continue;
          const cell = source[row * width + col];
          if (cell === WALL) walls++;
          if (cell === FREE) free++;
        }
      }
      cells[y * w + x] = walls >= 3 ? WALL : free >= 5 ? FREE : UNKNOWN;
    }
  }
  return { cells, width: w, height: h };
}

// Correct short bumps only along a supported straight edge. An isolated
// obstacle or a doorway with no parallel wall behind it must stay intact.
export function smoothMapEdges(cells, width, height) {
  const result = cells.slice();
  const smooth = (i, along, across) => {
    const backing = cells[i + across];
    const outside = cells[i - across];
    if (backing !== WALL || outside === WALL || cells[i + across - along] !== WALL
      || cells[i + across + along] !== WALL) return;
    const replacement = cells[i] === WALL ? outside : WALL;
    let votes = 0;
    for (const step of [-2, -1, 1, 2]) {
      if (cells[i + along * step] === replacement) votes++;
    }
    if (votes >= 3) result[i] = replacement;
  };
  for (let y = 2; y < height - 2; y++) {
    for (let x = 2; x < width - 2; x++) {
      const i = y * width + x;
      // A pinhole fully enclosed in a thick wall is not a passage.
      if (cells[i] !== WALL && cells[i - 1] === WALL && cells[i + 1] === WALL
        && cells[i - width] === WALL && cells[i + width] === WALL) {
        result[i] = WALL;
        continue;
      }
      smooth(i, 1, width);
      smooth(i, 1, -width);
      smooth(i, width, 1);
      smooth(i, width, -1);
    }
  }
  return result;
}

export function makeMapSchematic(image, map, appearance, rotation = 0) {
  const data = cleanMapPixels(image, map, appearance);
  const source = classifyPixels({ data, width: image.width, height: image.height }, map);
  const aligned = alignMapCells(source, image.width, image.height, rotation);
  const { width, height } = aligned;
  const cells = appearance.smoothWalls ? smoothMapEdges(aligned.cells, width, height) : aligned.cells;
  const floor = appearance.showGrid ? new Path2D() : null;
  if (floor) {
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        if (cells[y * width + x] !== FREE) continue;
        const start = x;
        while (x + 1 < width && cells[y * width + x + 1] === FREE) x++;
        floor.rect(start, y, x - start + 1, 1);
      }
    }
  }
  return { canvas: occupancyCanvas(width, height, cells), floor, rotation, cols: image.width, rows: image.height };
}

export function drawMapSchematic(ctx, schematic, frame) {
  const { canvas, floor, rotation, cols, rows } = schematic;
  const roomW = canvas.width * frame.roomW / cols;
  const roomH = canvas.height * frame.roomH / rows;
  // Keep the original map centre and metres per cell. Only the bitmap is
  // pre-rotated. All route, robot and zone overlays still use the world frame.
  ctx.save();
  ctx.translate(frame.offsetX + frame.roomW / 2, frame.offsetY + frame.roomH / 2);
  ctx.rotate(-rotation);
  drawOccupancyRaster(ctx, canvas, { offsetX: -roomW / 2, offsetY: -roomH / 2, roomW, roomH });
  if (floor) {
    ctx.translate(-roomW / 2, -roomH / 2);
    ctx.scale(roomW / canvas.width, roomH / canvas.height);
    ctx.clip(floor);
    drawMapGrid(ctx, frame, rotation, true);
  }
  ctx.restore();
}

export function drawMapGrid(ctx, { offsetX, offsetY, roomW, roomH, scale }, rotation, clipped = false) {
  const { width, height } = ctx.canvas;
  const spacing = scale * MAP_GRID_SPACING_METERS;
  if (!Number.isFinite(spacing) || spacing < 6) return;
  const anchor = rotateCanvasPoint(offsetX, offsetY, width, height, rotation);

  ctx.save();
  if (!clipped) {
    ctx.beginPath();
    ctx.rect(offsetX, offsetY, roomW, roomH);
    ctx.clip();
  }

  // The clip follows the map. Grid lines follow the straightened screen axes.
  ctx.resetTransform();
  ctx.lineWidth = 1;
  for (const major of [false, true]) {
    const interval = spacing * 2;
    const offset = major ? 0 : spacing;
    ctx.strokeStyle = major ? 'rgba(71, 85, 105, 0.38)' : 'rgba(71, 85, 105, 0.22)';
    ctx.beginPath();
    for (let x = (anchor.x + offset) % interval; x <= width; x += interval) {
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
    }
    for (let y = (anchor.y + offset) % interval; y <= height; y += interval) {
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
    }
    ctx.stroke();
  }
  ctx.restore();
}
