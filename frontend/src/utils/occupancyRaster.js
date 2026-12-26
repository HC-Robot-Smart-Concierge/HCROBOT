// Both ROS grids and saved maps use the same top-down display palette.
// Unknown cells stay transparent so the preview background shows through.
export const UNKNOWN = 0;
export const FREE = 1;
export const WALL = 2;

export function occupancyCanvas(width, height, cells) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  const pixels = ctx.createImageData(width, height);
  for (let i = 0; i < cells.length; i++) {
    if (cells[i] === UNKNOWN) continue;
    const offset = i * 4;
    pixels.data[offset] = pixels.data[offset + 1] = pixels.data[offset + 2] = cells[i] === WALL ? 25 : 250;
    pixels.data[offset + 3] = 255;
  }
  ctx.putImageData(pixels, 0, 0);
  return canvas;
}

export function liveMapRaster(grid) {
  const { width, height, resolution } = grid?.metadata || {};
  if (!(width > 0 && height > 0 && resolution > 0) || grid.gridData?.length !== width * height) return null;
  const cells = new Uint8Array(width * height);
  // Only nav_msgs/OccupancyGrid starts at the bottom. PGM row zero is already at the top.
  for (let i = 0; i < cells.length; i++) {
    const value = grid.gridData[i];
    if (value < 0) continue;
    cells[(height - 1 - Math.floor(i / width)) * width + i % width] = value >= 65 ? WALL : FREE;
  }
  return { canvas: occupancyCanvas(width, height, cells), widthMeters: width * resolution, heightMeters: height * resolution };
}

export function drawOccupancyRaster(ctx, canvas, { offsetX, offsetY, roomW, roomH }) {
  ctx.save();
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(canvas, offsetX, offsetY, roomW, roomH);
  ctx.restore();
}
