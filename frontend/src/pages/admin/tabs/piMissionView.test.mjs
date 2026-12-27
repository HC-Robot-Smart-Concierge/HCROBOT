import { describe, expect, it } from 'vitest';
import { piMissionView } from './usePiMission';

const sample = {
  enabled: true, online: true, follow_path_ready: true, state: 'RUNNING', map_id: 'map_main',
  target: { map_id: 'map_main', repeat_count: 2, points: [{ x: 0 }, { x: 1 }, { x: 0 }] },
  progress: { lap: 2, point_index: 1 },
};
const view = (changes) => piMissionView({ ...sample, ...changes }, true, 'map_main');

describe('Pi route status', () => {
  it('shows only live obstacle stages without unlocking a waiting mission', () => {
    for (const [phase, label] of Object.entries({ observing: 'quan sát', checking: 'hai bên',
      planning: 'tìm đường vòng', detouring: 'nhập lại tuyến', waiting: 'chờ hỗ trợ' })) {
      const avoidance = { phase, elapsed_sec: 19 };
      const status = view({ avoidance });
      expect(status.label).toContain(label);
      expect(status.label).toContain('Vòng 2/2 · Điểm 2/3');
      expect(status.active).toBe(true);
      expect(view({ avoidance, online: false }).label).not.toContain(label);
      expect(view({ avoidance, state: 'CANCELED' }).label).not.toContain(label);
    }
  });
  it('shows the active target and one-based lap and point', () => {
    expect(view().label).toContain('Vòng 2/2 · Điểm 2/3');
    expect(view().route.point_index).toBe(1);
    expect(view().active).toBe(true);
  });
  it('gates stale data and recovers a completed lap', () => {
    expect(view({ online: false }).routeLock).toContain('Mất kết nối');
    expect(view({ map_id: 'different' }).routeLock).toContain('different');
    const done = view({ state: 'SUCCEEDED', progress: { lap: 2, point_index: 2 } });
    expect(done.label).toContain('Đã hoàn tất tuyến · Vòng 2/2 · Điểm 3/3');
    expect(done.active).toBe(false);
  });
  it('shows only a fresh onboard pose on the selected map without a ROS bridge', () => {
    const pose = [1.25, 2, -0.5];
    expect(view({ pose })).toMatchObject({ pose, poseStatus: 'located' });
    expect(view({ pose, online: false })).toMatchObject({ pose: null, poseStatus: 'offline' });
    expect(view({ pose, map_id: 'hall' })).toMatchObject({ pose: null, poseStatus: 'otherMap' });
    expect(view({ pose, blocked: 'not_localized' }).pose).toBeNull();
    expect(view({ pose: [0, NaN, 0] }).pose).toBeNull();
  });
  it('keeps endpoint and legacy control separate from route availability', () => {
    const endpoint = view({ state: 'IDLE', progress: null, follow_path_ready: undefined });
    expect(endpoint.routeLock).toContain('bám tuyến');
    expect(endpoint.lock).toBeFalsy();
    expect(piMissionView(null, true, 'map_main').checking).toBe(true);
    expect(piMissionView({ enabled: false }, true, 'map_main')).toEqual({});
  });
});
