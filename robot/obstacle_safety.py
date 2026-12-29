"""Fail-safe giữa lệnh chuyển động và MotorController."""

from dataclasses import dataclass
import logging
import time
from typing import Optional


logger = logging.getLogger("ObstacleSafety")

SENSOR_NAMES = ("front", "rear", "left", "right")

DEFAULT_THRESHOLDS_CM = {
    "forward": 45.0,
    "backward": 40.0,
    "left": 18.0,
    "right": 18.0,
}


def classify_wheel_motion(left: int, right: int) -> str:
    """Quy lệnh vi sai (PWM có dấu hai bên) về hướng rời rạc để áp cùng luật an toàn.

    Cùng quy ước với MotorController: forward_left = trái dừng/phải tiến, ...
    Rẽ cung hai bên cùng dấu vẫn coi là forward/backward (kiểm tra trước/sau).
    """
    if left == 0 and right == 0:
        return "stop"
    if left > 0 and right > 0:
        return "forward"
    if left < 0 and right < 0:
        return "backward"
    if left == 0:
        return "forward_left" if right > 0 else "backward_left"
    if right == 0:
        return "forward_right" if left > 0 else "backward_right"
    return "left" if right > 0 else "right"


@dataclass(frozen=True)
class SafetyDecision:
    allowed: bool
    reason: str
    sensor: Optional[str] = None
    distance_cm: Optional[float] = None
    threshold_cm: Optional[float] = None


@dataclass
class _SensorState:
    last_valid_distance: Optional[float] = None
    last_valid_at: Optional[float] = None
    consecutive_invalid: int = 0


class ObstacleSafetyController:
    """Chỉ chuyển lệnh tới motor khi mọi cảm biến liên quan đều an toàn.

    Khi quay tại chỗ, đầu và đuôi xe quét sang hai phía đối nhau. Kiểm tra
    cả hai hông, phía trước và phía sau để tránh quệt góc đuôi bên đối diện.
    """

    def __init__(
        self,
        motor,
        sensor_reader,
        thresholds_cm=None,
        stale_timeout=0.4,
        invalid_grace=0.2,
        allowed_null_packets=1,
        resume_margin_cm=10.0,
        resume_valid_packets=3,
        turn_clearance_cm=25.0,
        ignored_sensors=(),
        turn_check_opposite_side=True,
        lidar_clearances=None,
        lidar_turn_clearance_cm=2.0,
    ):
        self.motor = motor
        self.sensor_reader = sensor_reader
        self.thresholds_cm = dict(DEFAULT_THRESHOLDS_CM)
        if thresholds_cm:
            self.thresholds_cm.update(
                {name: float(value) for name, value in thresholds_cm.items()}
            )

        self.stale_timeout = float(stale_timeout)
        self.invalid_grace = max(0.0, float(invalid_grace))
        self.allowed_null_packets = max(0, int(allowed_null_packets))
        self.resume_margin_cm = max(0.0, float(resume_margin_cm))
        self.resume_valid_packets = max(1, int(resume_valid_packets))
        self.turn_clearance_cm = float(turn_clearance_cm)
        self.ignored_sensors = set(ignored_sensors or ())
        self.turn_check_opposite_side = bool(turn_check_opposite_side)
        # Callable -> {front, rear, left, right, turn: cm | None} while the LiDAR
        # is live, else None. Each side uses the closer of sonar and LiDAR; a null
        # sonar falls back to LiDAR instead of locking the robot.
        self.lidar_clearances = lidar_clearances
        self.lidar_turn_clearance_cm = max(0.0, float(lidar_turn_clearance_cm))

        self.motion = "stop"
        # Lan chan gan nhat (monotonic, huong, ly do) de gui ve laptop hien len terminal.
        self.last_block = None
        self._sensor_states = {name: _SensorState() for name in SENSOR_NAMES}
        self._last_snapshot_key = None
        self._blocked_motions = set()
        self._block_reasons = {}
        self._clear_streak = {
            motion: 0
            for motion in (
                "forward",
                "backward",
                "left",
                "right",
                "forward_left",
                "forward_right",
                "backward_left",
                "backward_right",
            )
        }

    def _base_requirements(self, motion):
        if motion == "forward":
            return (("front", self.thresholds_cm["forward"]),)
        elif motion == "backward":
            return (("rear", self.thresholds_cm["backward"]),)
        elif motion in ("left", "right"):
            side = "left" if motion == "left" else "right"
            opposite = "right" if side == "left" else "left"
            sides = ((side, self.thresholds_cm[side]),)
            if self.turn_check_opposite_side:
                sides += ((opposite, self.thresholds_cm[opposite]),)
            return sides + (
                ("front", self.turn_clearance_cm),
                ("rear", self.turn_clearance_cm),
            )
        elif motion == "forward_left":
            return (
                ("front", self.thresholds_cm["forward"]),
                ("left", self.thresholds_cm["left"]),
            )
        elif motion == "forward_right":
            return (
                ("front", self.thresholds_cm["forward"]),
                ("right", self.thresholds_cm["right"]),
            )
        elif motion == "backward_left":
            return (
                ("rear", self.thresholds_cm["backward"]),
                ("left", self.thresholds_cm["left"]),
            )
        elif motion == "backward_right":
            return (
                ("rear", self.thresholds_cm["backward"]),
                ("right", self.thresholds_cm["right"]),
            )
        return ()

    def _requirements(self, motion):
        base = self._base_requirements(motion)
        if not base:
            return ()
        if self.ignored_sensors:
            return tuple(r for r in base if r[0] not in self.ignored_sensors)
        return base

    def _lidar(self):
        if self.lidar_clearances is None:
            return None
        try:
            return self.lidar_clearances()
        except Exception as exc:  # a LiDAR glitch must not crash the brake
            logger.debug("LiDAR clearances unavailable: %s", exc)
            return None

    def _turn_blocked_by_lidar(self, motion, lidar, margin_cm=0.0):
        if motion not in ("left", "right") or lidar is None:
            return None
        gap = lidar.get("turn")
        if gap is not None and gap <= self.lidar_turn_clearance_cm + margin_cm:
            return gap
        return None

    def _packet_is_clear_for_resume(self, snapshot, motion, lidar=None):
        """Resume chỉ dùng số đo hiện tại, tuyệt đối không dùng giá trị giữ tạm."""
        is_in_place_turn = motion in ("left", "right")
        if self._turn_blocked_by_lidar(motion, lidar, margin_cm=self.resume_margin_cm) is not None:
            return False
        for sensor_name, stop_threshold in self._requirements(motion):
            if sensor_name in self.ignored_sensors:
                continue
            limit = stop_threshold + self.resume_margin_cm
            if not is_in_place_turn:
                lidar_gap = lidar.get(sensor_name) if lidar is not None else None
                if lidar_gap is not None and lidar_gap <= limit:
                    return False
            distance = snapshot.distance(sensor_name)
            if distance is None:
                if lidar is not None:
                    continue  # sonar null: LiDAR above already judged this side / turn circle
                return False
            if distance <= limit:
                return False
        return True

    def _refresh(self, snapshot):
        """Cập nhật trạng thái đúng một lần cho mỗi packet Serial."""
        snapshot_key = (snapshot.port, snapshot.sequence, snapshot.received_at)
        if snapshot_key == self._last_snapshot_key:
            return
        self._last_snapshot_key = snapshot_key

        for sensor_name in SENSOR_NAMES:
            state = self._sensor_states[sensor_name]
            distance = snapshot.distance(sensor_name)
            if distance is None:
                state.consecutive_invalid += 1
            else:
                state.last_valid_distance = distance
                state.last_valid_at = snapshot.received_at
                state.consecutive_invalid = 0

        lidar = self._lidar()
        for motion in self._clear_streak:
            if self._packet_is_clear_for_resume(snapshot, motion, lidar):
                self._clear_streak[motion] += 1
            else:
                self._clear_streak[motion] = 0

    def _distance_for_safety(self, snapshot, sensor_name, now):
        if sensor_name in self.ignored_sensors:
            return None, False, None

        current = snapshot.distance(sensor_name)
        if current is not None:
            return current, False, None

        state = self._sensor_states[sensor_name]
        if state.last_valid_distance is None or state.last_valid_at is None:
            return None, False, f"sensor {sensor_name} chưa có số đo hợp lệ"

        valid_age = now - state.last_valid_at
        if state.consecutive_invalid > self.allowed_null_packets:
            return (
                None,
                False,
                f"sensor {sensor_name} null {state.consecutive_invalid} packet liên tiếp",
            )
        if valid_age > self.invalid_grace:
            return (
                None,
                False,
                f"sensor {sensor_name} không có số đo hợp lệ trong {valid_age:.2f}s",
            )

        return state.last_valid_distance, True, None

    def update(self):
        """Nhận packet mới cả khi xe đang dừng để chuẩn bị mở khóa an toàn."""
        snapshot = self.sensor_reader.latest() if self.sensor_reader is not None else None
        if snapshot is not None:
            self._refresh(snapshot)

    def evaluate(self, motion: str) -> SafetyDecision:
        if motion == "stop":
            return SafetyDecision(True, "stop luôn được phép")
        if not self._base_requirements(motion):
            return SafetyDecision(False, f"lệnh không hợp lệ: {motion}")

        reqs = self._requirements(motion)
        primary_sensor, primary_threshold = (reqs or self._base_requirements(motion))[0]
        snapshot = self.sensor_reader.latest() if self.sensor_reader is not None else None
        if snapshot is None:
            return SafetyDecision(False, "chưa nhận được packet từ ESP32",
                                  sensor=primary_sensor, threshold_cm=primary_threshold)

        self._refresh(snapshot)
        now = time.monotonic()
        age = snapshot.age_seconds(now)
        if not 0 <= age <= self.stale_timeout:
            return SafetyDecision(False, f"dữ liệu ESP32 không còn hợp lệ ({age:.2f}s)",
                                  sensor=primary_sensor, threshold_cm=primary_threshold)
        if not reqs:
            self._blocked_motions.discard(motion)
            self._block_reasons.pop(motion, None)
            return SafetyDecision(True, f"toàn bộ cảm biến cho {motion} đã được bỏ qua (cho phép)")

        if motion in self._blocked_motions:
            streak = self._clear_streak[motion]
            if streak < self.resume_valid_packets:
                cause = self._block_reasons.get(motion)
                latch_msg = (
                    "khóa an toàn: cần {needed} packet liên tiếp cao hơn ngưỡng "
                    "+ {margin:.1f}cm (hiện có {current})".format(
                        needed=self.resume_valid_packets,
                        margin=self.resume_margin_cm,
                        current=streak,
                    )
                )
                return SafetyDecision(
                    False,
                    f"{cause} ({latch_msg})" if cause else latch_msg,
                    sensor=primary_sensor,
                    threshold_cm=primary_threshold + self.resume_margin_cm,
                )

        lidar = self._lidar()
        turn_gap = self._turn_blocked_by_lidar(motion, lidar)
        if turn_gap is not None:
            return SafetyDecision(
                False,
                f"LiDAR: góc xe quét khi xoay chỉ còn {turn_gap:.1f}cm "
                f"<= {self.lidar_turn_clearance_cm:.1f}cm",
                sensor="lidar",
                distance_cm=turn_gap,
                threshold_cm=self.lidar_turn_clearance_cm,
            )

        is_in_place_turn = motion in ("left", "right")
        readings = []
        for sensor_name, threshold in self._requirements(motion):
            distance, held, error = self._distance_for_safety(
                snapshot, sensor_name, now
            )
            source = "sonar"
            if error is not None:
                if lidar is None:
                    return SafetyDecision(
                        False,
                        error,
                        sensor=sensor_name,
                        threshold_cm=threshold,
                    )
                if is_in_place_turn:
                    turn_clear = lidar.get("turn")
                    label = f"vòng xoay trống {turn_clear:.1f}cm" if turn_clear is not None else "trống"
                    readings.append(f"{sensor_name}={label} (LiDAR, sonar null)")
                    continue
                # Sonar unusable on this side but the LiDAR is live: let it decide.
                distance, held, source = lidar.get(sensor_name), False, "LiDAR (sonar null)"
            elif not is_in_place_turn and lidar is not None and sensor_name not in self.ignored_sensors:
                lidar_gap = lidar.get(sensor_name)
                if lidar_gap is not None and (distance is None or lidar_gap < distance):
                    distance, held, source = lidar_gap, False, "LiDAR"
            if distance is not None:
                if distance <= threshold:
                    return SafetyDecision(
                        False,
                        f"vật cản {sensor_name}={distance:.1f}cm ({source}) <= {threshold:.1f}cm",
                        sensor=sensor_name,
                        distance_cm=distance,
                        threshold_cm=threshold,
                    )
                suffix = " (giữ tạm)" if held else ""
                readings.append(f"{sensor_name}={distance:.1f}cm {source}{suffix}")
            elif source.startswith("LiDAR"):
                readings.append(f"{sensor_name}=trống ({source})")
            else:
                readings.append(f"{sensor_name}=bỏ qua (chưa kết nối)")

        return SafetyDecision(True, ", ".join(readings))

    def command(self, motion: str) -> bool:
        """Thực thi lệnh nếu an toàn; nếu không thì dừng motor ngay."""
        if motion == "stop":
            self.stop()
            return True

        same_motion = motion == self.motion and getattr(self.motor, 'motion', None) != 'drive'
        was_blocked = motion in self._blocked_motions
        decision = self.evaluate(motion)
        if not decision.allowed:
            self.motor.stop()
            self.motion = "stop"
            self._blocked_motions.add(motion)
            if not was_blocked:
                self._clear_streak[motion] = 0
                self._block_reasons[motion] = decision.reason
            self._note_block(motion, decision.reason)
            logger.warning("SAFETY BLOCK %s: %s", motion.upper(), decision.reason)
            return False

        self._blocked_motions.discard(motion)
        self._block_reasons.pop(motion, None)
        if same_motion:
            # Recheck sensors on repeated commands, but do not toggle motor pins.
            return True
        actions = {
            "forward": self.motor.forward,
            "backward": self.motor.backward,
            "left": self.motor.turn_left,
            "right": self.motor.turn_right,
            "forward_left": self.motor.turn_forward_left,
            "forward_right": self.motor.turn_forward_right,
            "backward_left": self.motor.turn_backward_left,
            "backward_right": self.motor.turn_backward_right,
        }
        actions[motion]()
        self.motion = motion
        logger.info("SAFETY ALLOW %s: %s", motion.upper(), decision.reason)
        return True

    def drive(self, left: int, right: int) -> bool:
        """Lệnh vi sai (Nav2): kiểm tra an toàn theo hướng tương đương rồi đặt PWM từng bên.

        Cùng hướng với lệnh trước thì chỉ cập nhật tốc độ (enforce() vẫn giám sát
        liên tục); đổi hướng thì đánh giá lại như command().
        """
        motion = classify_wheel_motion(int(left), int(right))
        if motion == "stop":
            self.stop()
            return True
        if not hasattr(self.motor, "drive_wheels"):
            return self.command(motion)

        was_blocked = motion in self._blocked_motions
        decision = self.evaluate(motion)
        if not decision.allowed:
            self.motor.stop()
            self.motion = "stop"
            self._blocked_motions.add(motion)
            if not was_blocked:
                self._clear_streak[motion] = 0
                self._block_reasons[motion] = decision.reason
            self._note_block(motion, decision.reason)
            logger.warning("SAFETY BLOCK DRIVE %s: %s", motion.upper(), decision.reason)
            return False
        self._blocked_motions.discard(motion)
        self._block_reasons.pop(motion, None)
        if motion != self.motion:
            logger.info("SAFETY ALLOW DRIVE %s: %s", motion.upper(), decision.reason)

        self.motor.drive_wheels(int(left), int(right))
        self.motion = motion
        return True

    def enforce(self) -> bool:
        """Gọi liên tục; dừng motor nếu vật cản hoặc dữ liệu không còn an toàn."""
        self.update()
        if self.motion == "stop":
            return True

        decision = self.evaluate(self.motion)
        if decision.allowed:
            return True

        stopped_motion = self.motion
        self.motor.stop()
        self.motion = "stop"
        self._blocked_motions.add(stopped_motion)
        self._clear_streak[stopped_motion] = 0
        self._block_reasons[stopped_motion] = decision.reason
        self._note_block(stopped_motion, decision.reason)
        logger.error("SAFETY STOP %s: %s", stopped_motion.upper(), decision.reason)
        return False

    def stop(self):
        self.motor.stop()
        self.motion = "stop"

    def _note_block(self, motion: str, reason: str):
        self.last_block = (time.monotonic(), motion, reason)

    def status(self, now: Optional[float] = None) -> dict:
        """Trang thai gon cho laptop: huong dang chay, so do sonar (cm), lan chan gan nhat."""
        now = time.monotonic() if now is None else now
        snapshot = self.sensor_reader.latest() if self.sensor_reader else None
        sonar = {name: (snapshot.distance(name) if snapshot else None) for name in SENSOR_NAMES}
        block = None
        if self.last_block is not None:
            at, motion, reason = self.last_block
            block = {"motion": motion, "reason": reason, "age": round(now - at, 2)}
        return {
            "motion": self.motion,
            "sonar": sonar,
            "sonar_age": round(snapshot.age_seconds(now), 2) if snapshot else None,
            "block": block,
            "thresholds": {**self.thresholds_cm, "turn_clearance": self.turn_clearance_cm},
        }

    def set_speed(self, speed_percent: int) -> int:
        """Cài đặt mức vận tốc xuống motor."""
        if hasattr(self.motor, "set_speed"):
            return self.motor.set_speed(speed_percent)
        return 100

    @property
    def speed(self) -> int:
        return getattr(self.motor, "speed", 100)

