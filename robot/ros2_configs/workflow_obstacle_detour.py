"""Wait for a blocked drawn route; after 20 s drive round the obstacle. Mixed into Executor.

The controller's collision check and the Pi's sonar/LiDAR brake stay active on the detour.
"""
import math
import time

from obstacle_detour import plan_detour, sonar_front_blocked

DETOUR_AFTER_SEC = 20.0
DETOUR_RETRY_SEC = 5.0
DETOUR_TIMEOUT_SEC = 60.0
REJOIN_TOLERANCE_M = 0.30
SONAR_KEEPALIVE_SEC = 1.0
STATUS_SUCCEEDED, STATUS_CANCELED = 4, 5


class ObstacleDetourMixin:
    detour_at = None            # when the current blockage may be driven round
    detour_tried = False
    sonar_requested_at = -math.inf

    def _sonar(self):
        fresh = self.health_at and time.monotonic() - self.health_at <= 3
        return self.health.get('pi_sonar') if fresh else None

    def _sonar_front_blocked(self):
        return sonar_front_blocked(self._sonar())

    def _keep_sonar_alive(self):
        """The Pi stops reporting sonar 10 s after its last command; ask while standing still."""
        now = time.monotonic()
        if now - self.sonar_requested_at >= SONAR_KEEPALIVE_SEC:
            self.sonar_requested_at = now
            self.request_sonar()

    def _mark_blocked(self):
        if self.detour_at is None:
            self.detour_at = time.monotonic() + DETOUR_AFTER_SEC
            self.detour_tried = False

    def _clear_blocked(self):
        self.detour_at, self.detour_tried = None, False

    def _wait_or_detour(self, samples, lengths, progress, deadline):
        """Returns (seconds that do not count against the route deadline, progress)."""
        since = time.monotonic()
        while not self._wait_drawn_path_clear(samples, progress, self.detour_at):
            rejoined = self._drive_detour(samples, lengths, progress)
            self.detour_tried = True
            self.detour_at = time.monotonic() + DETOUR_RETRY_SEC
            if rejoined is not None:
                progress = rejoined
                break
        return time.monotonic() - since, progress

    def _drive_detour(self, samples, lengths, progress):
        """Index on the route where the robot rejoined it, or None."""
        plan = plan_detour(self.costmap, self._route_robot_pose(), samples, lengths, progress, self._sonar())
        if plan is None:
            if not self.detour_tried:
                self.emit('STEP_RETRY', 'Vật cản vẫn đứng đó nhưng chưa có lối lách an toàn. Xe tiếp tục chờ.')
            return None
        path, rejoin = plan
        self.emit('STEP_RETRY', 'Vật cản đứng quá 20 giây. Xe lách qua rồi quay lại tuyến.')
        until = time.monotonic() + DETOUR_TIMEOUT_SEC
        future = self._send_follow_path(path, until)
        while not future.done():
            self.spin_checked()
            if time.monotonic() >= until:
                raise TimeoutError('Quá thời gian lách vật cản.')
        result = future.result()
        if self.goal is not None:
            self.finished_goal_ids.add(bytes(self.goal.goal_id.uuid))
        self.goal = self.goal_future = None
        self._refresh_active_goals()
        if result.status == STATUS_CANCELED:
            raise RuntimeError('Tuyến bị dừng từ bên ngoài (dừng khẩn cấp, lỗi encoder hoặc lệnh dừng).')
        if (result.status != STATUS_SUCCEEDED
                or math.dist(self._route_robot_xy(), samples[rejoin][:2]) > REJOIN_TOLERANCE_M):
            return None
        self.emit('STEP_RETRY', 'Đã lách qua vật cản, xe đi tiếp trên tuyến.')
        return rejoin
