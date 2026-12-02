import React from 'react';
import floorPlanUrl from './lobby-floor-plan.png';
import { LOBBY_OBSTACLES, meterToSvg } from './workflowSimulatorUtils';

// Use the same rectangle as meterToSvg so telemetry and waypoints stay aligned.
export function LobbyFloorPlan() {
  return (
    <g pointerEvents="none">
      <rect x="35" y="35" width="490" height="315" fill="#fff" />
      <path d="M35 35H525 M35 350H525" stroke="#44403c" strokeWidth="2" />
      {LOBBY_OBSTACLES.map(({ id, minX, minY, maxX, maxY }) => {
        const topLeft = meterToSvg(minX, maxY);
        const bottomRight = meterToSvg(maxX, minY);
        return <rect key={id} x={topLeft.x} y={topLeft.y}
          width={bottomRight.x - topLeft.x} height={bottomRight.y - topLeft.y}
          fill="#d6d3d1" stroke="#57534e" />;
      })}
      <image href={floorPlanUrl} xlinkHref={floorPlanUrl} x="35" y="35" width="490" height="315"
        preserveAspectRatio="none" />
    </g>
  );
}
