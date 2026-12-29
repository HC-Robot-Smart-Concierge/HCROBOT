/**
 * Rosbridge v2.0 Protocol Client for ROS 2 Navigation & SLAM Toolbox
 * Connects directly to rosbridge_websocket over native WebSockets
 */

export const ROSBRIDGE_PORT = __HCROBOT_ROSBRIDGE_PORT__;
export const FOXGLOVE_PORT = __HCROBOT_FOXGLOVE_PORT__;

const LOCAL_ROSBRIDGE_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

export const getRosbridgeUrl = (host, locationOverride) => {
  const configured = import.meta.env?.VITE_ROSBRIDGE_URL?.trim();
  if (configured) return configured;

  const loc = locationOverride ?? (typeof window !== 'undefined' ? window.location : null);
  const candidateHost = host || loc?.hostname || '127.0.0.1';
  const isLocalHost = LOCAL_ROSBRIDGE_HOSTS.has(String(candidateHost).toLowerCase());

  if (!isLocalHost && loc?.host && (!host || host === loc.hostname)) {
    const wsProtocol = loc.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${wsProtocol}//${loc.host}/rosbridge`;
  }

  return `ws://${host || '127.0.0.1'}:${ROSBRIDGE_PORT}`;
};

export const ROS_TOPICS = {
  MAP: '/map',
  SCAN: '/scan',
  ODOM: '/odom',
  AMCL_POSE: '/amcl_pose',
  GOAL_POSE: '/goal_pose',
  INITIAL_POSE: '/initialpose',
  LOCALIZATION_RELOCALIZE_CMD: '/localization/relocalize_cmd',
  CMD_VEL: '/cmd_vel',
  MANUAL_CMD_VEL: '/robot/manual_cmd_vel',
  MANUAL_OVERRIDE: '/robot/manual_override',
  GOAL_REACHED: '/goal_reached',
  HOTEL_ZONES: '/hotel_zones',
  ZONE_TELEMETRY: '/zone_telemetry',
  ZONE_MARKERS: '/zone_markers',
};

export const ROS_MSG_TYPES = {
  OCCUPANCY_GRID: 'nav_msgs/OccupancyGrid',
  LASER_SCAN: 'sensor_msgs/LaserScan',
  ODOMETRY: 'nav_msgs/Odometry',
  POSE_WITH_COVARIANCE: 'geometry_msgs/PoseWithCovarianceStamped',
  POSE_STAMPED: 'geometry_msgs/PoseStamped',
  TWIST: 'geometry_msgs/Twist',
  STRING: 'std_msgs/String',
};

/**
 * Chuyển đổi ROS 2 nav_msgs/OccupancyGrid sang định dạng Canvas Grid
 */
export const parseOccupancyGrid = (msg) => {
  if (!msg || !msg.info || !Array.isArray(msg.data)) {
    return null;
  }
  const { width, height, resolution, origin } = msg.info;
  const originX = origin?.position?.x ?? -5.0;
  const originY = origin?.position?.y ?? -5.0;

  return {
    gridData: msg.data,
    metadata: {
      width,
      height,
      resolution,
      origin_x: originX,
      origin_y: originY,
    },
  };
};

/**
 * Chuyển đổi ROS 2 sensor_msgs/LaserScan sang mảng tọa độ tia cực
 */
export const parseLaserScan = (msg) => {
  if (!msg || !Array.isArray(msg.ranges)) {
    return [];
  }
  const { angle_min = 0, angle_increment = 0.01745, ranges, intensities, range_min = 0.1, range_max = 12.0 } = msg;
  const points = [];

  for (let i = 0; i < ranges.length; i++) {
    const dist = ranges[i];
    // rosbridge serializes ROS +/-Infinity values as null.  The global
    // isFinite(null) returns true and null.toFixed() then crashes the whole
    // subscription callback, leaving the UI stuck at "RAW: 0 PTS".
    if (typeof dist === 'number' && Number.isFinite(dist) && dist >= range_min && dist <= range_max) {
      const angleRad = angle_min + i * angle_increment;
      const angleDeg = (angleRad * (180 / Math.PI)) % 360;
      points.push({
        angle: angleDeg < 0 ? angleDeg + 360 : angleDeg,
        distance: Number(dist.toFixed(3)),
        quality: intensities && intensities[i] ? Math.round(intensities[i]) : 47,
      });
    }
  }

  return points;
};

/**
 * Chuyển đổi Quaternion (z, w) sang góc Euler Yaw (radian & degree)
 */
export const quaternionToYaw = (z = 0, w = 1) => {
  return 2 * Math.atan2(z, w);
};

/**
 * Tạo message điều hướng Goal Pose cho Nav2 (/goal_pose)
 */
export const createGoalPoseMsg = (x, y, yaw = 0, frameId = 'map') => {
  const halfYaw = yaw / 2;
  return {
    header: {
      stamp: {
        sec: Math.floor(Date.now() / 1000),
        nanosec: (Date.now() % 1000) * 1000000,
      },
      frame_id: frameId,
    },
    pose: {
      position: {
        x: Number(x.toFixed(3)),
        y: Number(y.toFixed(3)),
        z: 0.0,
      },
      orientation: {
        x: 0.0,
        y: 0.0,
        z: Math.sin(halfYaw),
        w: Math.cos(halfYaw),
      },
    },
  };
};

/**
 * Tạo message vị trí ban đầu /initialpose cho AMCL (tương đương "2D Pose Estimate" của RViz)
 * Covariance: ±0.25m (var 0.0625) cho x/y, ±~15° (var 0.068) cho yaw.
 */
export const createInitialPoseMsg = (x, y, yaw = 0, frameId = 'map') => {
  const { header, pose } = createGoalPoseMsg(x, y, yaw, frameId);
  const covariance = new Array(36).fill(0);
  covariance[0] = 0.0625;
  covariance[7] = 0.0625;
  covariance[35] = 0.06853891945200942;
  return { header, pose: { pose, covariance } };
};

/**
 * Tạo message vận tốc /cmd_vel cho Robot
 */
export const createCmdVelMsg = (linearX = 0, angularZ = 0) => {
  return {
    linear: {
      x: Number(linearX),
      y: 0.0,
      z: 0.0,
    },
    angular: {
      x: 0.0,
      y: 0.0,
      z: Number(angularZ),
    },
  };
};

/**
 * Tạo message đồng bộ danh sách Vùng Chức Năng (/hotel_zones)
 */
export const createZoneSyncMsg = (zones = []) => {
  return {
    data: JSON.stringify(zones.filter((zone) => zone.type !== 'ROOM')),
  };
};

export const createWaypointSyncMsg = (waypoints = []) => {
  return {
    data: JSON.stringify(waypoints),
  };
};

/**
 * Rosbridge WebSocket Client Class
 */
const WS_CONNECTING = 0;
const WS_OPEN = 1;

const isWsConnectingOrOpen = (ws) => {
  if (!ws) return false;
  const openState = typeof WebSocket !== 'undefined' ? WebSocket.OPEN : WS_OPEN;
  const connectingState = typeof WebSocket !== 'undefined' ? WebSocket.CONNECTING : WS_CONNECTING;
  return ws.readyState === openState || ws.readyState === connectingState;
};

const isWsOpen = (ws) => {
  if (!ws) return false;
  const openState = typeof WebSocket !== 'undefined' ? WebSocket.OPEN : WS_OPEN;
  return ws.readyState === openState;
};

export class RosbridgeClient {
  constructor(url, options = {}) {
    this.url = url;
    this.options = options;
    this.ws = null;
    this.subscriptions = new Map(); // topic -> { type, callbacks: Set() }
    this.advertisedTopics = new Set();
    this.isConnected = false;
    this.reconnectTimer = null;
    this.autoReconnect = options.autoReconnect ?? true;
  }

  connect() {
    try {
      if (isWsConnectingOrOpen(this.ws)) {
        return;
      }

      this.ws = new WebSocket(this.url);

      this.ws.onopen = () => {
        this.isConnected = true;
        if (this.reconnectTimer) {
          clearTimeout(this.reconnectTimer);
          this.reconnectTimer = null;
        }
        if (this.options.onOpen) this.options.onOpen();

        // Re-advertise previously registered publish topics
        this.advertisedTopics.clear();

        // Resubscribe to all topics with explicit type specification
        this.subscriptions.forEach((sub, topic) => {
          this.sendSubscribeOp(topic, sub.type, sub.throttleRate);
        });
      };

      this.ws.onmessage = (event) => {
        try {
          const data = JSON.parse(event.data);
          if (data.op === 'publish' && data.topic) {
            const sub = this.subscriptions.get(data.topic);
            if (sub && sub.callbacks) {
              sub.callbacks.forEach((cb) => {
                try {
                  cb(data.msg);
                } catch (err) {
                  console.error(`Callback error for topic ${data.topic}:`, err);
                }
              });
            }
          }
        } catch (err) {
          console.error('Rosbridge JSON parse error:', err);
        }
      };

      this.ws.onerror = (err) => {
        this.isConnected = false;
        if (this.options.onError) this.options.onError(err);
      };

      this.ws.onclose = () => {
        this.isConnected = false;
        if (this.options.onClose) this.options.onClose();

        if (this.autoReconnect && !this.reconnectTimer) {
          this.reconnectTimer = setTimeout(() => {
            this.reconnectTimer = null;
            this.connect();
          }, 3000);
        }
      };
    } catch (err) {
      console.error('Failed to initiate Rosbridge connection:', err);
    }
  }

  disconnect() {
    this.autoReconnect = false;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      try {
        this.ws.close();
      } catch (err) {
        console.warn('Error closing Rosbridge socket:', err);
      }
      this.ws = null;
    }
    this.isConnected = false;
  }

  send(payload) {
    if (isWsOpen(this.ws)) {
      this.ws.send(JSON.stringify(payload));
      return true;
    }
    return false;
  }

  sendSubscribeOp(topic, type, throttleRate) {
    const payload = {
      op: 'subscribe',
      topic,
    };
    if (type) payload.type = type;
    // rosbridge: so ms toi thieu giua 2 message gui ve client
    if (throttleRate) payload.throttle_rate = throttleRate;
    return this.send(payload);
  }

  subscribe(topic, type, callback, options = {}) {
    if (!this.subscriptions.has(topic)) {
      this.subscriptions.set(topic, { type, throttleRate: options.throttleRate, callbacks: new Set() });
      if (this.isConnected) {
        this.sendSubscribeOp(topic, type, options.throttleRate);
      }
    }
    const sub = this.subscriptions.get(topic);
    if (type && !sub.type) {
      sub.type = type;
    }
    sub.callbacks.add(callback);

    // Return unbind function
    return () => this.unsubscribe(topic, callback);
  }

  unsubscribe(topic, callback) {
    const sub = this.subscriptions.get(topic);
    if (!sub) return;

    if (callback) {
      sub.callbacks.delete(callback);
    }

    if (!callback || sub.callbacks.size === 0) {
      this.subscriptions.delete(topic);
      this.send({
        op: 'unsubscribe',
        topic,
      });
    }
  }

  advertise(topic, type) {
    if (!this.advertisedTopics.has(topic)) {
      this.advertisedTopics.add(topic);
      this.send({
        op: 'advertise',
        topic,
        type,
      });
    }
  }

  publish(topic, type, msg) {
    if (type && !this.advertisedTopics.has(topic)) {
      this.advertise(topic, type);
    }
    return this.send({
      op: 'publish',
      topic,
      type,
      msg,
    });
  }

  publishGoal(x, y, yaw = 0) {
    const msg = createGoalPoseMsg(x, y, yaw);
    return this.publish(ROS_TOPICS.GOAL_POSE, ROS_MSG_TYPES.POSE_STAMPED, msg);
  }

  publishCmdVel(linearX = 0, angularZ = 0) {
    const msg = createCmdVelMsg(linearX, angularZ);
    return this.publish(ROS_TOPICS.CMD_VEL, ROS_MSG_TYPES.TWIST, msg);
  }

  publishManualCmdVel(linearX = 0, angularZ = 0) {
    return this.publish(ROS_TOPICS.MANUAL_CMD_VEL, ROS_MSG_TYPES.TWIST,
      createCmdVelMsg(linearX, angularZ));
  }

  resetMap() {
    return this.publish('/robot/reset_map', 'std_msgs/Empty', {});
  }

  saveSlamMap(mapName) {
    const rawName = (mapName || '').trim();
    return this.publish('/robot/save_map', 'std_msgs/String', { data: rawName });
  }

  togglePauseMap() {
    return this.publish('/robot/pause_map', 'std_msgs/Empty', {});
  }

  requestRelocalize({ allowMotion = false } = {}) {
    return this.publish(ROS_TOPICS.LOCALIZATION_RELOCALIZE_CMD, ROS_MSG_TYPES.STRING, {
      data: JSON.stringify({ allow_motion: Boolean(allowMotion) }),
    });
  }
}


