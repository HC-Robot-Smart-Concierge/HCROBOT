"""Đổi lệnh vận tốc Twist (Nav2 /cmd_vel) sang % PWM có dấu cho hai bên bánh.

Động học vi sai: v_trái = vx - wz*track/2, v_phải = vx + wz*track/2.
PWM tỉ lệ tuyến tính với tốc độ bánh (mps_per_pct), có sàn PWM để motor
thắng ma sát tĩnh (xoay tại chỗ cần sàn cao hơn vì lốp skid-steer trượt ngang),
và trần PWM; vượt trần thì co cả hai bên cùng tỉ lệ để giữ nguyên độ cong.
"""

from __future__ import annotations

from dataclasses import dataclass, replace
import math
from typing import Tuple


@dataclass(frozen=True)
class DiffDriveConfig:
    track_m: float = 0.297          # track hiệu dụng (HCROBOT_EFFECTIVE_TRACK)
    mps_per_pct: float = 0.0048     # 1% PWM ~ 0.0048 m/s (100% ~ 0.48 m/s)
    min_pwm: int = 22               # sàn khi hai bên cùng chiều / một bên đứng
    spin_min_pwm: int = 38          # sàn khi hai bên ngược chiều (xoay tại chỗ)
    max_pwm: int = 50               # trần an toàn
    deadband_mps: float = 0.02      # tốc độ bánh nhỏ hơn => bên đó dừng


def twist_to_wheel_pwm(vx: float, wz: float, cfg: DiffDriveConfig) -> Tuple[int, int]:
    """Trả về (trái %, phải %) có dấu; (0, 0) nghĩa là dừng."""
    half = cfg.track_m / 2.0
    v_left = vx - wz * half
    v_right = vx + wz * half

    left = v_left / cfg.mps_per_pct
    right = v_right / cfg.mps_per_pct

    # Vượt trần: co hai bên cùng tỉ lệ để giữ hướng cong Nav2 yêu cầu.
    peak = max(abs(left), abs(right))
    if peak > cfg.max_pwm:
        scale = cfg.max_pwm / peak
        left *= scale
        right *= scale
        v_left *= scale
        v_right *= scale

    spinning = (v_left > cfg.deadband_mps and v_right < -cfg.deadband_mps) or (
        v_left < -cfg.deadband_mps and v_right > cfg.deadband_mps
    )
    floor = cfg.spin_min_pwm if spinning else cfg.min_pwm

    def _side(pct: float, v: float) -> int:
        if abs(v) < cfg.deadband_mps:
            return 0
        mag = min(cfg.max_pwm, max(floor, abs(pct)))
        return int(round(mag)) if pct > 0 else -int(round(mag))

    return _side(left, v_left), _side(right, v_right)


@dataclass(frozen=True)
class StraightDriveConfig:
    """Chế độ 'straight' cho tự quét xe thật: chỉ XOAY TẠI CHỖ hoặc CHẠY THẲNG.

    Xe thật (skid-steer, L298N) không lăn với cung rẽ PWM thấp kiểu drive:0:22 hay
    drive:22:31 mà DWB hay phát lúc xe đang đứng => odom = 0 => DWB tiếp tục phát cung
    yếu => "Failed to make progress". Hai chuyển động lái tay đã chạy được: xoay 38%
    và tiến 30%. Vì vậy: Nav2 muốn XOAY (gần như không tiến) => xoay tại chỗ; còn lại
    chạy tiến/lùi với hai bên >= min_pwm, lệch tốc tối đa max_side_ratio để bám đường.

    Cung rẽ có tiến KHÔNG đổi thành xoay: Pi chỉ cần phía trước trống khi xe tiến, còn
    xoay cần cả hông trống (góc xe lố ~10 cm) => sát tường thì xoay bị chặn, xe đứng
    yên (log 05/11 14:07: hông phải 12 cm). Rẽ gắt thật sự (lệch > ~30°) thì
    RotationShim của Nav2 tự xoay tại chỗ ở chỗ thoáng.
    """
    track_m: float = 0.297
    mps_per_pct: float = 0.0048
    min_pwm: int = 30               # sàn khi chạy thẳng (= HCROBOT_TELEOP_PWM, đã chạy được)
    max_pwm: int = 50
    spin_radius_m: float = 0.15     # bán kính cong nhỏ hơn (gần như chỉ xoay) => xoay tại chỗ
    max_side_ratio: float = 1.4     # bên nhanh / bên chậm khi chạy thẳng (hiệu chỉnh hướng nhẹ)
    min_linear_mps: float = 0.02    # |vx| nhỏ hơn coi như 0
    min_angular_rps: float = 0.1    # |wz| nhỏ hơn coi như 0 khi không tiến

    def for_navigation(self, max_linear_mps: float) -> StraightDriveConfig:
        """Cap both wheels, even when the PWM floor raises a slow curved command."""
        if not math.isfinite(max_linear_mps) or max_linear_mps <= 0 or self.mps_per_pct <= 0:
            raise ValueError("Invalid navigation speed or PWM calibration")
        cap = min(self.max_pwm, round(max_linear_mps / self.mps_per_pct))
        if cap < self.min_pwm:
            raise ValueError("Navigation speed is below the motor PWM floor")
        return replace(self, max_pwm=cap)


@dataclass
class NavigationTurnGuard:
    """Limit each physical spin and require a post-turn scan before another move.

    The pulse timer still bounds the on-time if odometry lags. This gate can
    only replace a requested motion with stop, never start motion on its own.
    """
    rest_sec: float
    max_step_deg: float = 8.0
    max_scan_age_sec: float = 1.5
    direction: str = ""
    start_yaw: float = 0.0
    stopped_at: float | None = None
    previous_direction: str = ""
    repeat_rest_sec: float = 0.0

    def resting(self, now: float) -> bool:
        stopped_at = self.stopped_at
        return stopped_at is not None and now - stopped_at < self.rest_sec

    @staticmethod
    def strong_match(state: dict) -> bool:
        """Require more evidence than the ordinary motion interlock for a short pause."""
        limits = (("score", 0.75, 1.0), ("weak_sector", 0.50, 1.0), ("beams", 60, 360),
                  ("sigma_xy", 0.0, 0.15), ("sigma_yaw", 0.0, 0.18))
        for key, low, high in limits:
            value = state.get(key)
            if type(value) not in (int, float) or not low <= value <= high:
                return False
        return True

    def release_if_ready(self, motion: str, *, now: float, scan_start: float,
                         last_fast_turn: float, command_at: float,
                         matched_scan_start: float | None = None) -> bool:
        """Only a confirmed sweep can shorten the pause between like spins."""
        if self.stopped_at is None:
            return True
        after = max(self.stopped_at, last_fast_turn)
        if not (after < scan_start <= command_at <= now
                and now - scan_start <= self.max_scan_age_sec):
            return False
        if self.resting(now):
            if not (motion == self.previous_direction and motion in ("left", "right")
                    and 0.5 <= self.repeat_rest_sec <= now - self.stopped_at
                    and matched_scan_start is not None
                    and after < matched_scan_start <= scan_start
                    and now - matched_scan_start <= 0.45 and now - command_at <= 0.20):
                return False
        self.stopped_at = None
        return True

    def filter_motion(self, motion: str, *, now: float, yaw: float, scan_start: float,
                      last_fast_turn: float, command_at: float) -> str:
        if self.direction:
            delta = (yaw - self.start_yaw + 180.0) % 360.0 - 180.0
            if motion == self.direction and abs(delta) < self.max_step_deg:
                return motion
            # Latch even if the next command switches straight to drive or reverses.
            self.previous_direction = self.direction
            self.direction = ""
            self.stopped_at = now
            return "stop"

        if motion == "stop":
            return motion
        if not self.release_if_ready(motion, now=now, scan_start=scan_start,
                                     last_fast_turn=last_fast_turn, command_at=command_at):
            return "stop"
        if motion in ("left", "right"):
            self.direction = motion
            self.start_yaw = yaw
        return motion


def twist_to_straight_command(vx: float, wz: float, cfg: StraightDriveConfig) -> Tuple[str, int, int]:
    """Trả về ("stop"|"left"|"right"|"drive", trái %, phải %).

    "left"/"right": xoay tại chỗ (bridge gửi lệnh rời rạc + cắt xung như lái tay).
    "drive": PWM có dấu hai bên, cùng chiều, mỗi bên >= min_pwm.
    """
    moving = abs(vx) >= cfg.min_linear_mps
    if not moving:
        if abs(wz) < cfg.min_angular_rps:
            return ("stop", 0, 0)
        return ("left" if wz > 0 else "right", 0, 0)
    if abs(wz) > 1e-6 and abs(vx) / abs(wz) < cfg.spin_radius_m:
        return ("left" if wz > 0 else "right", 0, 0)

    half = cfg.track_m / 2.0
    sign = 1.0 if vx > 0 else -1.0
    # Độ lớn tốc độ hai bên theo chiều chạy (luôn dương vì bán kính >= spin_radius > half).
    fast_left = (abs(vx) - sign * wz * half) / cfg.mps_per_pct
    fast_right = (abs(vx) + sign * wz * half) / cfg.mps_per_pct
    lo, hi = min(fast_left, fast_right), max(fast_left, fast_right)
    ratio = min(cfg.max_side_ratio, hi / lo) if lo > 0 else cfg.max_side_ratio
    base = min(cfg.max_pwm / ratio, max(cfg.min_pwm, lo))
    lo_pwm = int(round(max(cfg.min_pwm, base)))
    hi_pwm = int(round(min(cfg.max_pwm, max(lo_pwm, base * ratio))))
    left, right = (lo_pwm, hi_pwm) if fast_left <= fast_right else (hi_pwm, lo_pwm)
    s = 1 if vx > 0 else -1
    return ("drive", s * left, s * right)
