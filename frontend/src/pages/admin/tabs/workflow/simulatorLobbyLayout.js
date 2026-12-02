export const LOBBY_WIDTH = 19.6;
export const LOBBY_HEIGHT = 12.6;
export const LOBBY_SCALE = 25;
export const LOBBY_PADDING = 35;
export const LOBBY_SVG_WIDTH = LOBBY_WIDTH * LOBBY_SCALE;
export const LOBBY_SVG_HEIGHT = LOBBY_HEIGHT * LOBBY_SCALE;
export const LOBBY_VIEW_BOX = `${LOBBY_PADDING} ${LOBBY_PADDING} ${LOBBY_SVG_WIDTH} ${LOBBY_SVG_HEIGHT}`;

export const LOBBY_DOORS = {
  west: { x: 0, minY: 5.53, maxY: 6.97 },
  east: { x: LOBBY_WIDTH, minY: 2.76, maxY: 4.24 },
};

// World coordinates in metres, with the origin at the lower left of the floor plan.
// The same footprints draw the floor plan and constrain both robot and guest routes.
export const LOBBY_FIXTURES = {
  SOFA_NORTH: { minX: 0, maxX: 1.33, minY: 9.88, maxY: 12.6 },
  ARMCHAIR_NORTH: { minX: 1.33, maxX: 2.64, minY: 11.25, maxY: 12.6 },
  SOFA_SOUTH: { minX: 0, maxX: 1.33, minY: 0, maxY: 2.67 },
  PLANT_NORTH: { minX: 5.05, maxX: 6.40, minY: 8.47, maxY: 9.81 },
  PLANT_SOUTH: { minX: 5.05, maxX: 6.40, minY: 3.60, maxY: 4.94 },
  RECEPTION: { minX: 10.07, maxX: 11.40, minY: 4.23, maxY: 8.40 },
  PART_NORTH: { minX: 12.68, maxX: 12.84, minY: 11.29, maxY: 12.6 },
  PART_SOUTH: { minX: 12.76, maxX: 12.92, minY: 0, maxY: 1.32 },
  BENCH_EAST: { minX: 15.45, maxX: 19.6, minY: 8.46, maxY: 9.81 },
  ELEVATOR: { minX: 18.25, maxX: 19.6, minY: 5.61, maxY: 8.46 },
  EXIT_SIGN: { minX: 18.25, maxX: 19.6, minY: 4.24, maxY: 5.61 },
  WC_EAST: { minX: 18.25, maxX: 19.6, minY: 0, maxY: 2.76 },
  WC_SOUTH: { minX: 15.46, maxX: 18.25, minY: 0, maxY: 1.32 },
};

export const LOBBY_OBSTACLES = [
  ...Object.entries(LOBBY_FIXTURES).map(([id, box]) => ({ id, ...box })),
  ...Object.entries(LOBBY_DOORS).flatMap(([side, door]) => {
    const west = side === 'west';
    const wall = { minX: west ? 0 : LOBBY_WIDTH - 0.1, maxX: west ? 0.1 : LOBBY_WIDTH };
    return [
      { ...wall, minY: 0, maxY: door.minY },
      { ...wall, minY: door.maxY, maxY: LOBBY_HEIGHT },
    ];
  }),
];
