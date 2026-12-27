import { afterEach, describe, expect, it, vi } from 'vitest';
import { FREE, UNKNOWN, WALL, liveMapRaster } from '../../../utils/occupancyRaster.js';
import {
  DEFAULT_MAP_APPEARANCE, alignMapCells, drawMapSchematic, makeMapSchematic, smoothMapEdges,
} from './physicalMapAppearance.js';

afterEach(() => vi.unstubAllGlobals());

function stubCanvas() {
  vi.stubGlobal('document', { createElement: () => {
    const canvas = {};
    canvas.getContext = () => ({
      createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }),
      putImageData: ({ data }) => { canvas.pixels = data; },
    });
    return canvas;
  } });
}

describe('Workflow 2D map', () => {
  it('matches the live palette and row order without changing the pixels used for routing', () => {
    stubCanvas();
    const metadata = { width: 3, height: 2, resolution: 0.05 };
    const live = liveMapRaster({ metadata, gridData: [0, -1, 100, 100, 0, -1] });
    const data = new Uint8ClampedArray([0, 254, 205, 254, 205, 0].flatMap(v => [v, v, v, 255]));
    const original = data.slice();
    const saved = makeMapSchematic({ ...metadata, data }, {}, DEFAULT_MAP_APPEARANCE);
    expect(saved.canvas.pixels).toEqual(live.canvas.pixels);
    expect(Array.from(saved.canvas.pixels.slice(0, 12))).toEqual([25, 25, 25, 255, 250, 250, 250, 255, 0, 0, 0, 0]);
    expect(data).toEqual(original);
    expect(liveMapRaster({ metadata, gridData: [0] })).toBeNull();
  });

  it('respects inverted PGM values and custom occupancy thresholds', () => {
    stubCanvas();
    const data = new Uint8ClampedArray([20, 125, 245].flatMap(v => [v, v, v, 255]));
    const map = { negate: true, occupiedThreshold: 0.45, freeThreshold: 0.1 };
    const { canvas } = makeMapSchematic({ width: 3, height: 1, data }, map, DEFAULT_MAP_APPEARANCE);
    expect(Array.from(canvas.pixels.filter((_, i) => i % 4 === 0))).toEqual([250, 25, 25]);
  });

  it('rotates around the original centre without stretching or flipping the source', () => {
    const cells = Uint8Array.of(WALL, FREE, UNKNOWN, UNKNOWN, FREE, FREE);
    expect(alignMapCells(cells, 3, 2, 0).cells).toBe(cells);
    const angle = Math.PI / 2;
    expect(alignMapCells(cells, 3, 2, angle)).toEqual({
      cells: Uint8Array.of(UNKNOWN, WALL, FREE, FREE, FREE, UNKNOWN), width: 2, height: 3,
    });
    const ctx = { save: vi.fn(), restore: vi.fn(), translate: vi.fn(), rotate: vi.fn(), drawImage: vi.fn() };
    const canvas = { width: 2, height: 3 };
    drawMapSchematic(ctx, { canvas, rotation: angle, cols: 3, rows: 2 },
      { offsetX: 12, offsetY: 22, roomW: 30, roomH: 20 });
    expect(ctx.translate).toHaveBeenCalledWith(27, 32);
    expect(ctx.rotate).toHaveBeenCalledWith(-angle);
    expect(ctx.drawImage).toHaveBeenCalledWith(canvas, -10, -15, 20, 30);
    expect(ctx.imageSmoothingEnabled).toBe(false);
  });

  it('smooths a bump on a wall while retaining a doorway and a separate obstacle', () => {
    const cells = new Uint8Array(11 * 8).fill(FREE);
    cells.fill(WALL, 22, 33);
    cells[30] = FREE;
    cells[36] = WALL;
    cells[58] = WALL;
    const result = smoothMapEdges(cells, 11, 8);
    expect(result[36]).toBe(FREE);
    expect(result[30]).toBe(FREE);
    expect(result[58]).toBe(WALL);
    expect(cells[36]).toBe(WALL);
  });
});
