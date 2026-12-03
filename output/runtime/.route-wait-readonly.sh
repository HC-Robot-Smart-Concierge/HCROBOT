source /opt/ros/jazzy/setup.bash
export ROS_DOMAIN_ID=0
if [ "$1" = params ]; then
    timeout 12s ros2 param dump /local_costmap/local_costmap
    exit $?
fi
timeout 12s python3 -B - <<'PY'
import json
import math
import sys
import time
from collections import Counter
from pathlib import Path
from rclpy.time import Time

import rclpy
from rclpy.qos import QoSProfile, DurabilityPolicy
from action_msgs.msg import GoalStatusArray
from nav_msgs.msg import OccupancyGrid
from rcl_interfaces.msg import Log
from rcl_interfaces.srv import GetParameters
from sensor_msgs.msg import LaserScan
from std_msgs.msg import String
from tf2_ros import Buffer, TransformListener
sys.path.insert(0, 'robot/ros2_configs')
from drawn_route import densify, samples_ahead
from workflow_navigation_logic import route_pose_targets

runtime = Path('output/runtime/workflow-runs')
events = max(runtime.glob('*.events.jsonl'), key=lambda p: p.stat().st_mtime)
plan = json.loads(events.with_name(events.name.replace('.events.jsonl', '.json')).read_text(encoding='utf-8'))
last = json.loads(events.read_text(encoding='utf-8').splitlines()[-1])
print('last event:', last, flush=True)
samples = densify(route_pose_targets(plan['steps']))
rclpy.init()
node = rclpy.create_node('hcr_readonly_route_wait')
buffer = Buffer()
listener = TransformListener(buffer, node)
values, updates = {}, Counter()
action_changes = []
scans = []
logs = []
def record(topic, msg):
    updates[topic] += 1
    values[topic] = msg
    if isinstance(msg, LaserScan):
        scans.append(msg)
    if isinstance(msg, Log) and ('controller_server' in msg.name or 'costmap' in msg.name):
        logs.append((msg.name, msg.msg))
    if isinstance(msg, GoalStatusArray):
        states = [(bytes(s.goal_info.goal_id.uuid).hex()[:10], s.status) for s in msg.status_list]
        if not action_changes or action_changes[-1] != states:
            action_changes.append(states)
latched = QoSProfile(depth=10, durability=DurabilityPolicy.TRANSIENT_LOCAL)
for topic in ['/global_costmap/costmap', '/local_costmap/costmap', '/keepout_filter_mask', '/map',
              '/local_costmap/obstacle_layer', '/local_costmap/inflation_layer']:
    node.create_subscription(OccupancyGrid, topic, lambda msg, key=topic: record(key, msg), latched)
for topic in ['/robot/sensor_health', '/localization/state']:
    node.create_subscription(String, topic, lambda msg, key=topic: record(key, msg), 10)
node.create_subscription(GoalStatusArray, '/follow_path/_action/status',
                         lambda msg: record('/follow_path/_action/status', msg), latched)
node.create_subscription(LaserScan, '/scan', lambda msg: record('/scan', msg), rclpy.qos.qos_profile_sensor_data)
node.create_subscription(Log, '/rosout', lambda msg: record('/rosout', msg), 100)
names = ['global_frame', 'rolling_window', 'plugins', 'filters', 'obstacle_layer.scan.topic',
         'obstacle_layer.scan.clearing', 'obstacle_layer.scan.marking',
         'obstacle_layer.scan.observation_persistence', 'obstacle_layer.scan.expected_update_rate',
         'obstacle_layer.scan.raytrace_min_range', 'obstacle_layer.scan.raytrace_max_range',
         'obstacle_layer.scan.min_obstacle_height', 'obstacle_layer.scan.max_obstacle_height',
         'obstacle_layer.scan.sensor_frame', 'obstacle_layer.tf_filter_tolerance']
client = node.create_client(GetParameters, '/local_costmap/local_costmap/get_parameters')
request = GetParameters.Request(names=names)
params = None
until = time.monotonic() + 7
while time.monotonic() < until:
    rclpy.spin_once(node, timeout_sec=.15)
    if params is None and client.service_is_ready():
        params = client.call_async(request)
print('updates:', dict(updates))
print('parameter service discovered', client.service_is_ready(), 'response ready', params is not None and params.done())
if params is not None and params.done():
    attrs = {0: None, 1: 'bool_value', 2: 'integer_value', 3: 'double_value', 4: 'string_value', 9: 'string_array_value'}
    print('live parameters', {name: getattr(v, attrs[v.type]) if attrs[v.type] else None for name,v in zip(names, params.result().values)})
print('scan endpoints', 'publishers', [(i.node_namespace,i.node_name) for i in node.get_publishers_info_by_topic('/scan')],
      'subscribers', [(i.node_namespace,i.node_name) for i in node.get_subscriptions_info_by_topic('/scan')])
print('recent action states:', action_changes[-12:])
print('nav2 logs:', dict(Counter(logs)))
for topic in ['/robot/sensor_health', '/localization/state']:
    if topic in values:
        print(topic, values[topic].data)

base = buffer.lookup_transform('map', 'base_link', rclpy.time.Time()).transform
pose = base.translation
odom = buffer.lookup_transform('odom', 'map', rclpy.time.Time()).transform
map_from_odom = buffer.lookup_transform('map', 'odom', rclpy.time.Time()).transform
def yaw(q):
    return math.atan2(2*(q.w*q.z + q.x*q.y), 1-2*(q.y*q.y+q.z*q.z))
def cell(msg, x, y):
    info = msg.info
    if msg.header.frame_id == 'odom':
        angle = yaw(odom.rotation)
        x, y = (odom.translation.x + math.cos(angle)*x - math.sin(angle)*y,
                odom.translation.y + math.sin(angle)*x + math.cos(angle)*y)
    p, q = info.origin.position, info.origin.orientation
    angle, dx, dy = yaw(q), x-p.x, y-p.y
    i = math.floor((math.cos(angle)*dx + math.sin(angle)*dy)/info.resolution)
    j = math.floor((-math.sin(angle)*dx + math.cos(angle)*dy)/info.resolution)
    return msg.data[j * info.width + i] if 0 <= i < info.width and 0 <= j < info.height else None
near = [i for i, pt in enumerate(samples) if pt[3] == last['step_index']]
if not near:
    near = list(range(len(samples)))
progress = min(near, key=lambda i: math.hypot(samples[i][0]-pose.x, samples[i][1]-pose.y))
print('pose:', round(pose.x,3), round(pose.y,3), 'approximate progress', progress)
for x, y, _, _ in samples_ahead(samples, progress, near_m=0.0):
    print(round(x,3), round(y,3), {t:cell(v,x,y) for t,v in values.items() if isinstance(v, OccupancyGrid)})
def transform_point(transform, x, y):
    if hasattr(transform, 'rotation'):
        position, rotation = transform.translation, transform.rotation
    else:
        position, rotation = transform.position, transform.orientation
    angle = yaw(rotation)
    return (position.x + math.cos(angle)*x - math.sin(angle)*y,
            position.y + math.sin(angle)*x + math.cos(angle)*y)
if scans:
    scan = scans[-1]
    laser = buffer.lookup_transform('map', scan.header.frame_id, rclpy.time.Time()).transform
    laser_xy = laser.translation.x, laser.translation.y
    laser_heading = yaw(laser.rotation)
    local = values['/local_costmap/obstacle_layer']
    info, origin = local.info, local.info.origin
    lethal = []
    for index, value in enumerate(local.data):
        if value != 100:
            continue
        x, y = transform_point(origin, ((index%info.width)+.5)*info.resolution, ((index//info.width)+.5)*info.resolution)
        x, y = transform_point(map_from_odom, x, y)
        distance = math.hypot(x-pose.x, y-pose.y)
        if distance <= .55:
            lethal.append((distance,x,y))
    print('heading', round(math.degrees(yaw(base.rotation)), 1), 'near lethal cells', len(lethal))
    for distance,x,y in sorted(lethal)[:24]:
        angle = math.atan2(y-laser_xy[1], x-laser_xy[0])-laser_heading
        radius = math.hypot(x-laser_xy[0], y-laser_xy[1])
        index = round((angle-scan.angle_min)/scan.angle_increment)%len(scan.ranges)
        seen = [s.ranges[index] for s in scans if len(s.ranges) == len(scan.ranges) and math.isfinite(s.ranges[index])]
        print('near', round(distance,2), round(x,3), round(y,3),
              'expected', round(radius,2), 'bearing', round(math.degrees(angle),1),
              'finite', len(seen), 'range', (round(min(seen),2), round(max(seen),2)) if seen else None,
              'layers', {t:cell(v,x,y) for t,v in values.items() if isinstance(v, OccupancyGrid)})
        def idx(px, py):
            return (math.floor((px-origin.position.x)/info.resolution),
                    math.floor((py-origin.position.y)/info.resolution))
        def cells_between(start, end):
            x0, y0 = start
            x1, y1 = end
            dx, dy = abs(x1-x0), abs(y1-y0)
            sx, sy = (1 if x1>x0 else -1), (1 if y1>y0 else -1)
            err = (dx if dx>dy else -dy)//2 if dx>dy else -(dy//2)
            while (x0,y0) != end:
                yield x0,y0
                e2 = err
                if e2 > -dx:
                    err -= dy
                    x0 += sx
                if e2 < dy:
                    err += dx
                    y0 += sy
        def nav2_ray(start, end, minimum):
            sx, sy = start
            ex, ey = end
            dx, dy = ex-sx, ey-sy
            distance = math.hypot(dx, dy)
            minimum = math.ceil(minimum/info.resolution)
            if distance < minimum:
                return
            if distance > 0:
                sx, sy = int(sx+dx/distance*minimum), int(sy+dy/distance*minimum)
            dx, dy = ex-sx, ey-sy
            ax, ay = abs(dx), abs(dy)
            transpose = ay > ax
            if transpose:
                sx, sy, dx, dy, ax, ay = sy, sx, dy, dx, ay, ax
            err = ax//2
            steps = min(ax, int(ax*(min(1.0, math.ceil(3.5/info.resolution)/distance) if distance else 1)))
            for _ in range(steps+1):
                yield (sy,sx) if transpose else (sx,sy)
                sx += 1 if dx > 0 else -1
                err += ay
                if err >= ax:
                    sy += 1 if dy > 0 else -1
                    err -= ax
        target = idx(*transform_point(odom, x, y))
        classified = Counter()
        laser_samples = []
        for s in scans:
            try:
                laser_odom = buffer.lookup_transform('odom', s.header.frame_id, Time.from_msg(s.header.stamp)).transform
            except Exception:
                classified['no_tf_at_scan_stamp'] += 1
                continue
            las_x, las_y = laser_odom.translation.x, laser_odom.translation.y
            laser_samples.append(laser_odom)
            laser_angle = yaw(laser_odom.rotation)
            start = idx(las_x, las_y)
            for i, measured in enumerate(s.ranges):
                if not (s.range_min <= measured < s.range_max):
                    continue
                theta = laser_angle + s.angle_min + i*s.angle_increment
                ray_x, ray_y = math.cos(theta), math.sin(theta)
                scale = min(measured,
                            (origin.position.x+info.width*info.resolution-.001-las_x)/ray_x if ray_x>0 else (origin.position.x-las_x)/ray_x,
                            (origin.position.y+info.height*info.resolution-.001-las_y)/ray_y if ray_y>0 else (origin.position.y-las_y)/ray_y)
                end = idx(las_x+scale*ray_x,las_y+scale*ray_y)
                if end == target:
                    classified['hit'] += 1
                if target in cells_between(start, end):
                    classified['positive_ray_through'] += 1
                if target in nav2_ray(start, end, .12):
                    classified['nav2_ray_through'] += 1
        print('exact odom cell', target, 'scan observations', dict(classified))
        print('grid origin', origin, 'laser transform', laser_samples[-1] if laser_samples else None)
node.destroy_node()
rclpy.shutdown()
PY
