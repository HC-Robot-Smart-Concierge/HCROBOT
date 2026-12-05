import { describe, it, expect } from 'vitest';
import { parseLaserScan } from '../../../services/rosbridgeService';
import { endpointObstacleClearance, endpointScanPose, laserPointToMap, isRepeatedEndpointRequest, navigationBlockingReason } from './physicalMapNavigation';

describe('Physical robot encoder gate', () => {
  const state = {
    connected: true, runtime: { mode: 'NAVIGATION', activeMap: 'lab' }, mapId: 'lab',
    physical: true, localized: true, poseAt: 10000, costmapAt: 10000, healthAt: 10000, now: 10000,
    health: { pi_ws_connected: true, lidar_live: true, encoder_packets: 20, last_encoder_age_sec: 0.01 },
  };
  it('blocks new goals even when faulty encoder packets are arriving freshly', () => {
    expect(navigationBlockingReason({ ...state, health: { ...state.health, encoder_valid: false, encoder_fault: 'ENCODER_M1_IMPOSSIBLE_SPEED' } })).toContain('ENCODER_M1');
  });
  it('accepts clean encoder data and preserves compatibility with older telemetry', () => {
    expect(navigationBlockingReason(state)).toBeNull();
    expect(navigationBlockingReason({ ...state, health: { ...state.health, encoder_valid: true } })).toBeNull();
  });
  it('requires an initial pose even with healthy encoder data', () => {
    expect(navigationBlockingReason({ ...state, localized: false })).toContain('đặt vị trí ban đầu');
  });
});

describe('Endpoint click navigation', () => {
  const first = { id: 'desk', time: 100 };
  const second = { ...first, time: 350 };

  it('allows one click and ignores a quick repeat on the same endpoint', () => {
    expect(isRepeatedEndpointRequest(null, first)).toBe(false);
    expect(isRepeatedEndpointRequest(first, second)).toBe(true);
    expect(isRepeatedEndpointRequest(first, { ...second, id: 'dock' })).toBe(false);
    expect(isRepeatedEndpointRequest(first, { ...second, time: 700 })).toBe(false);
  });
});

const mapToOdom = { x: 2, y: 3, yaw: Math.PI / 2 };
const samples = [
  { x: 1, y: 0, yaw: 0, stamp: 2000 },
  { x: 1.2, y: 0, yaw: 0, stamp: 2220 },
];

describe('endpoint clearance from LiDAR and the costmap', () => {
  it('warns about a valid return before it appears in the costmap', () => {
    const pose = endpointScanPose(mapToOdom, samples, 2020);
    const points = parseLaserScan({ ranges: [0.8, null, Infinity], range_min: 0.15, range_max: 12 });
    const hits = points.map((point) => laserPointToMap(point, pose));
    expect(hits).toHaveLength(1);
    expect(endpointObstacleClearance(null, { hits, receivedAt: 5000 }, 2, 4.98, 5050)).toBeCloseTo(0.18);
    expect(endpointObstacleClearance(null, { hits, receivedAt: 5000 }, 2, 5.10, 5050)).toBe(Infinity);
  });

  it('rejects scans without matching odometry and ignores expired scan hits', () => {
    expect(endpointScanPose(mapToOdom, samples, 2600)).toBeNull();
    expect(endpointScanPose(mapToOdom, samples, 0)).toBeNull();
    const costmap = {
      info: { width: 1, height: 1, resolution: 0.4, origin: { position: { x: 0, y: 0 } } },
      data: [100],
    };
    const scan = { hits: [{ x: 0.02, y: 0.2 }], receivedAt: 5000 };
    expect(endpointObstacleClearance(costmap, scan, 0, 0.2, 5050)).toBeCloseTo(0.02);
    expect(endpointObstacleClearance(costmap, scan, 0, 0.2, 6000)).toBeCloseTo(0.2);
  });
});
