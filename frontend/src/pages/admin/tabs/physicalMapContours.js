const EAST = 0;
const SOUTH = 1;
const WEST = 2;
const NORTH = 3;

// Trace clockwise cell edges, with the filled cells on the right. At a corner
// shared by two diagonally touching cells, keep their outlines separate.
export function traceMapContours(mask, width, height) {
  const stride = width + 1;
  const edges = new Uint8Array(stride * (height + 1));
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const cell = y * width + x;
      if (!mask[cell]) continue;
      const vertex = y * stride + x;
      if (!y || !mask[cell - width]) edges[vertex] |= 1 << EAST;
      if (x === width - 1 || !mask[cell + 1]) edges[vertex + 1] |= 1 << SOUTH;
      if (y === height - 1 || !mask[cell + width]) edges[vertex + stride + 1] |= 1 << WEST;
      if (!x || !mask[cell - 1]) edges[vertex + stride] |= 1 << NORTH;
    }
  }

  const contours = [];
  const steps = [1, stride, -1, -stride];
  for (let start = 0; start < edges.length; start += 1) {
    while (edges[start]) {
      const firstDirection = Math.log2(edges[start] & -edges[start]);
      const points = [];
      let vertex = start;
      let direction = firstDirection;
      let corner = true;
      do {
        if (corner) points.push({ x: vertex % stride, y: Math.floor(vertex / stride) });
        edges[vertex] &= ~(1 << direction);
        vertex += steps[direction];
        const outgoing = edges[vertex] | (vertex === start ? 1 << firstDirection : 0);
        let next = (direction + 1) % 4;
        while (!(outgoing & (1 << next))) next = (next + 3) % 4;
        corner = next !== direction;
        direction = next;
      } while (vertex !== start || direction !== firstDirection);
      contours.push(points);
    }
  }
  return contours;
}

function distanceSquared(a, b) {
  return (a.x - b.x) ** 2 + (a.y - b.y) ** 2;
}

function segmentDistanceSquared(point, a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const t = Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
  return distanceSquared(point, { x: a.x + t * dx, y: a.y + t * dy });
}

export function simplifyMapContour(points, tolerance) {
  if (points.length <= 4 || !tolerance) return points;
  const last = points.length;
  const closed = [...points, points[0]];
  let opposite = 1;
  for (let i = 2; i < last; i += 1) {
    if (distanceSquared(points[i], points[0]) > distanceSquared(points[opposite], points[0])) opposite = i;
  }
  const keep = new Set([0, opposite]);
  const segments = [[0, opposite], [opposite, last]];
  const threshold = tolerance ** 2;
  while (segments.length) {
    const [start, end] = segments.pop();
    let max = threshold;
    let farthest = -1;
    for (let i = start + 1; i < end; i += 1) {
      const distance = segmentDistanceSquared(closed[i], closed[start], closed[end]);
      if (distance <= max) continue;
      max = distance;
      farthest = i;
    }
    if (farthest !== -1) {
      keep.add(farthest);
      segments.push([start, farthest], [farthest, end]);
    }
  }
  return keep.size >= 3 ? points.filter((_, index) => keep.has(index)) : points;
}
