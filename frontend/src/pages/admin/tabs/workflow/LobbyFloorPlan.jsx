import React from 'react';
import {
  LOBBY_DOORS, LOBBY_FIXTURES, LOBBY_HEIGHT, LOBBY_PADDING,
  LOBBY_SVG_HEIGHT, LOBBY_SVG_WIDTH, LOBBY_WIDTH,
} from './simulatorLobbyLayout';

const rect = (box) => ({
  x: box.minX, y: LOBBY_HEIGHT - box.maxY,
  width: box.maxX - box.minX, height: box.maxY - box.minY,
});

function FixtureSymbol({ fixture, children }) {
  return (
    <svg {...rect(LOBBY_FIXTURES[fixture])} viewBox="0 0 100 100" preserveAspectRatio="none">
      {children}
    </svg>
  );
}

export function LobbyFloorPlan() {
  const west = LOBBY_DOORS.west;
  const east = LOBBY_DOORS.east;
  return (
    <svg x={LOBBY_PADDING} y={LOBBY_PADDING} width={LOBBY_SVG_WIDTH} height={LOBBY_SVG_HEIGHT}
      viewBox={`0 0 ${LOBBY_WIDTH} ${LOBBY_HEIGHT}`} overflow="visible" pointerEvents="none" aria-hidden="true">
      <rect width={LOBBY_WIDTH} height={LOBBY_HEIGHT} fill="#fff" />
      <g fill="#fff" stroke="#252823" strokeWidth=".075" strokeLinejoin="round">
        {Object.entries(LOBBY_FIXTURES).map(([id, box]) => (
          <rect key={id} {...rect(box)} fill={id.startsWith('PART_') ? '#252823' : '#fff'} />
        ))}
      </g>
      <g fill="none" stroke="#252823" strokeWidth=".075" strokeLinecap="square">
        <path d={`M0 ${LOBBY_HEIGHT - west.maxY}V0H${LOBBY_WIDTH}V${LOBBY_HEIGHT - east.maxY}
          M0 ${LOBBY_HEIGHT - west.minY}V${LOBBY_HEIGHT}H${LOBBY_WIDTH}V${LOBBY_HEIGHT - east.minY}`} />
      </g>
      {Object.values(LOBBY_DOORS).map(({ x, minY, maxY }) => {
        const leaf = (maxY - minY) / 2;
        return (
          <g key={x} transform={`translate(${x} ${LOBBY_HEIGHT - maxY}) scale(${x === 0 ? 1 : -1} 1)`}
            fill="none" stroke="#777b7b" strokeWidth=".028">
            <path d={`M0 0H${leaf}A${leaf} ${leaf} 0 0 1 0 ${leaf}A${leaf} ${leaf} 0 0 1 ${leaf} ${leaf * 2}H0`} />
            <path d={`M0 0v.25 M0 ${leaf * 2 - .25}v.25`} stroke="#a0aeb4" strokeWidth=".075" />
          </g>
        );
      })}
      {['SOFA_NORTH', 'SOFA_SOUTH'].map((fixture) => (
        <FixtureSymbol key={fixture} fixture={fixture}>
          <path d="M6 5H95V16H30V50H95 M6 50H95 M6 5V95H31V16 M31 55H95V95H31Z"
            fill="none" stroke="#252823" strokeWidth="3.2" strokeLinejoin="round" />
        </FixtureSymbol>
      ))}
      <FixtureSymbol fixture="ARMCHAIR_NORTH">
        <path d="M16 57V33Q16 7 36 7H64Q84 7 84 33V57 M16 39Q6 39 6 50V77Q6 84 15 84H85Q94 84 94 77V50Q94 39 84 39
          Q76 39 76 49V64H24V49Q24 39 16 39Z M24 84V95H32V84 M68 84V95H76V84"
          fill="none" stroke="#252823" strokeWidth="4.3" strokeLinejoin="round" />
      </FixtureSymbol>
      {['PLANT_NORTH', 'PLANT_SOUTH'].map((fixture) => (
        <FixtureSymbol key={fixture} fixture={fixture}>
          <g fill="none" stroke="#3A3D36" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M27 67L34 92Q50 100 67 92L74 67 M47 60Q54 37 60 22L71 12
              M54 35C50 20 62 7 78 6C79 21 68 33 54 35Z M49 48C33 48 24 34 25 21C39 23 52 34 49 48Z
              M51 42L34 28 M50 54C61 39 68 39 78 42C73 53 65 58 50 54Z" />
            <ellipse cx="50" cy="65" rx="25" ry="7" />
          </g>
        </FixtureSymbol>
      ))}
      <g fill="none" stroke="#252823" strokeWidth=".055">
        <path d="M10.07 6.51H11.40 M10.07 6.96H11.40" />
        <circle cx="10.735" cy="5.79" r=".19" />
        <path d="M10.38 6.37a.355 .37 0 1 1 .71 0Z" />
        <path d="M10.46 6.74h.54" strokeDasharray=".035 .08" strokeLinecap="round" />
      </g>
      <g fill="none" stroke="#4E4A42" strokeWidth=".055" strokeLinejoin="round">
        <rect x="18.39" y="5.25" width="1.05" height="1.74" />
        <rect x="18.62" y="5.02" width=".59" height=".16" rx=".035" />
        <path d="M18.49 6.99V5.37H19.34V6.99 M18.915 5.38V6.98
          M18.67 5.64L18.76 5.51L18.85 5.64 M18.995 5.51L19.08 5.64L19.17 5.51" />
      </g>
      <g transform="translate(18.36 7.11)">
        <rect width="1.12" height="1.12" fill="#087d60" />
        <path d="M.19 .96V.17H.63 M.32 .91H.77 M.42 .35H.27L.16 .52 M.42 .35L.59 .40L.72 .57H.88
          M.59 .40L.49 .65L.72 .80L.66 .99 M.49 .65L.38 .82H.19"
          stroke="#fff" strokeWidth=".07" fill="none" strokeLinecap="round" strokeLinejoin="round" />
        <circle cx=".68" cy=".24" r=".09" fill="#fff" />
      </g>
      <g fill="#252823" textAnchor="middle" dominantBaseline="middle" fontFamily="sans-serif" fontSize=".52">
        <text x="18.925" y="11.22">WC</text>
        <text x="16.85" y="11.94">WC</text>
      </g>
    </svg>
  );
}
