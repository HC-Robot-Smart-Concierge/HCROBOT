import { describe, expect, it } from 'vitest';
import defaultWorkflows from '../../../../../../backend/app/api/v1/endpoints/data/default_workflows.json';
import seededMap from '../../../../../../backend/app/api/v1/endpoints/data/simulator_lobby_v2.json';
import { findBrokenFlowLinks } from '../../../../utils/workflowFlow';
import { buildGuestJourneys } from './simulatorGuestJourneys';
import { advanceSimulatedGuest, createSimulatedGuest, departSimulatedGuest } from './simulatorGuestModel';
import { buildSimulatorMotion, isSimulatorRouteClear, planSimulatorRoute, simulatorGoalViolation } from './simulatorNavigation';
import { LOBBY_FIXTURES, LOBBY_HEIGHT, LOBBY_WIDTH } from './simulatorLobbyLayout';
import {
  GUEST_ENTRANCE, LOBBY_WAYPOINTS, SIMULATOR_HOTEL_ZONES as zones,
  STANDARD_LOBBY_WAYPOINTS as endpoints, meterToSvg, resolveMoveTarget, simulatorParkingPose, simulatorStartPose, svgToMeter,
} from './workflowSimulatorUtils';

const center = ({ minX, maxX, minY, maxY }) => ({ x: (minX + maxX) / 2, y: (minY + maxY) / 2 });

describe('new simulator lobby', () => {
  it('keeps the map size and uses the same coordinates for routes and overlays', () => {
    expect([LOBBY_WIDTH, LOBBY_HEIGHT]).toEqual([19.6, 12.6]);
    for (const point of endpoints) {
      const position = meterToSvg(point.x, point.y);
      expect(svgToMeter(position.x, position.y)).toEqual({ x: point.x, y: point.y });
      expect(seededMap.waypoints.find((saved) => saved.id === point.id)).toMatchObject({ x: point.x, y: point.y });
    }
    expect(seededMap.zones).toEqual(zones);
  });

  it('finds routes between all landmarks and rejects the new fixtures and no-stop zone', () => {
    for (const origin of endpoints) {
      for (const goal of endpoints) {
        const route = planSimulatorRoute(origin, goal, zones);
        expect(route, `${origin.key} to ${goal.key}`).toBeTruthy();
        expect(route.at(-1)).toMatchObject({ x: goal.x, y: goal.y });
        expect(isSimulatorRouteClear(route, zones)).toBe(true);
      }
    }
    for (const fixture of Object.values(LOBBY_FIXTURES)) {
      expect(planSimulatorRoute(GUEST_ENTRANCE, center(fixture), zones)).toBeNull();
    }
    expect(simulatorGoalViolation({ x: 18.7, y: 3.5 }, zones)).toContain('No stopping');
    const route = planSimulatorRoute(LOBBY_WAYPOINTS.CENTRAL_LOBBY, LOBBY_WAYPOINTS.FRONT_DESK, zones);
    expect(buildSimulatorMotion(route, zones, 0.35).segments.map((part) => part.speed)).toContain(0.2);
  });

  it('retargets legacy stock MOVE steps, keeps deliberate points and uses saved simulator edits', () => {
    const step = { type: 'MOVE', params: { target_value: 'FRONT_DESK', target_x: 11.44, target_y: 2.8 } };
    expect(resolveMoveTarget(step)).toEqual(LOBBY_WAYPOINTS.FRONT_DESK);
    expect(resolveMoveTarget({ ...step, params: { ...step.params, map_id: 'physical-map' } })).toEqual({ x: 11.44, y: 2.8 });
    expect(resolveMoveTarget({ ...step, params: { ...step.params, target_type: 'COORDINATES' } })).toEqual({ x: 11.44, y: 2.8 });
    const editedEndpoint = { ...LOBBY_WAYPOINTS.FRONT_DESK, x: 8.85, y: 6.78 };
    expect(resolveMoveTarget(step, [editedEndpoint])).toEqual(editedEndpoint);
  });

  it('retargets all movement steps from the stock workflow templates', () => {
    for (const workflow of defaultWorkflows) {
      let start = simulatorStartPose(workflow, endpoints);
      for (const step of workflow.steps.filter((entry) => entry.type === 'MOVE')) {
        const targetKey = step.params._move_target_key;
        const goal = resolveMoveTarget({ ...step, params: { ...step.params, target_value: targetKey } }, endpoints);
        expect(goal, step.step_id).toEqual(LOBBY_WAYPOINTS[targetKey]);
        expect(planSimulatorRoute(start, goal, zones), step.step_id).toBeTruthy();
        start = goal;
      }
    }
  });

  it('uses the latest saved parking point for standby and leaves scripted interaction starts in place', () => {
    const parking = { id: 'new-parking', x: 9.2, y: 10.4, yaw: 0.5, type: 'PARK', updated_at: '2026-12-02T10:05:00' };
    const older = { ...LOBBY_WAYPOINTS.ROBOT_STANDBY, updated_at: '2026-12-02T10:00:00' };
    const points = [parking, { ...LOBBY_WAYPOINTS.CHARGER_STATION, updated_at: '2026-12-02T10:20:00' }, older];
    const pose = { x: parking.x, y: parking.y, yaw: parking.yaw };
    expect(simulatorParkingPose(points)).toEqual(pose);
    expect(simulatorStartPose({}, points)).toEqual(pose);
    const standby = { type: 'MOVE', params: { target_value: 'ROBOT_STANDBY', target_x: 7.2, target_y: 9.6 } };
    expect(resolveMoveTarget(standby, points)).toEqual(parking);
    expect(simulatorStartPose({ simulationWaypoint: 'MAIN_ENTRANCE' }, points)).toMatchObject({ x: 0.9, y: 6.25 });
    expect(simulatorParkingPose([older])).toMatchObject({ x: older.x, y: older.y });
  });

  it.each(['VI', 'EN'])('runs all 29 guest journeys at reachable interaction points in %s', (language) => {
    const workflows = buildGuestJourneys(language);
    expect(workflows).toHaveLength(29);
    for (const workflow of workflows) {
      expect(findBrokenFlowLinks(workflow.steps), workflow.id).toEqual([]);
      const robot = simulatorStartPose(workflow, endpoints);
      expect(isSimulatorRouteClear([robot], zones), workflow.id).toBe(true);
      const guest = createSimulatedGuest({ workflow, step: workflow.steps[0], robot, endpoints, zones });
      expect(isSimulatorRouteClear([guest.pose, ...guest.route], zones), workflow.id).toBe(true);
      advanceSimulatedGuest(guest, robot, 30, zones);
      expect(Math.hypot(guest.pose.x - robot.x, guest.pose.y - robot.y), workflow.id).toBeLessThan(1.55);
      departSimulatedGuest(guest, robot, workflow.id, zones);
      expect(isSimulatorRouteClear([guest.pose, ...guest.route], zones), workflow.id).toBe(true);
      expect(advanceSimulatedGuest(guest, robot, 30, zones)).toBe(false);
      expect(guest.pose).toEqual(GUEST_ENTRANCE);
    }
  });
});
