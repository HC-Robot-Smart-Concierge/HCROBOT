"""Follow the admin's drawn route exactly: dense path samples + monotonic progress (no ROS).

The planner-based route (NavigateThroughPoses + ComputePathThroughPoses) let Nav2 pick
its own path between route points, cutting corners or detouring. Here the route is the
straight segments the admin drew, sampled every few centimetres and handed to the
controller as-is; the executor waits when an obstacle sits on it instead of re-routing.
"""

import math
from bisect import bisect_right

SPACING_M = 0.05
WINDOW_HANDOFF_M = 0.55
TURN_WINDOW_M = 1.4
STRAIGHT_MIN_M = 0.70
STRAIGHT_HEADING_RAD = math.radians(5)
GOAL_CLEARANCE_M = 0.35


def densify(targets, spacing=SPACING_M, start=None):
    """Samples [(x, y, yaw, reached)] along the drawn segments.

    targets: route points (dicts with target_x/target_y, optional target_yaw on the last).
    reached: index of the last route point at or behind the sample (-1 on a lead-in
    segment from `start`, the robot position, to the first point).
    """
    points = [(float(t['target_x']), float(t['target_y'])) for t in targets]
    samples = []
    if start is not None and math.hypot(points[0][0] - start[0], points[0][1] - start[1]) > spacing:
        samples.append([float(start[0]), float(start[1]), None, -1])
        _segment(samples, points[0], spacing, reached_on_way=-1, reached_at_end=0)
    else:
        samples.append([points[0][0], points[0][1], None, 0])
    for i in range(1, len(points)):
        _segment(samples, points[i], spacing, reached_on_way=i - 1, reached_at_end=i)
    # Heading: along the next segment; the last sample keeps the endpoint yaw if given.
    for i in range(len(samples)):
        if samples[i][2] is None:
            nxt = next((s for s in samples[i + 1:] if (s[0], s[1]) != (samples[i][0], samples[i][1])), None)
            samples[i][2] = math.atan2(nxt[1] - samples[i][1], nxt[0] - samples[i][0]) if nxt else (
                samples[i - 1][2] if i else 0.0)
    last_yaw = targets[-1].get('target_yaw')
    if last_yaw is not None:
        samples[-1][2] = float(last_yaw)
    return [tuple(s) for s in samples]


def _segment(samples, end, spacing, reached_on_way, reached_at_end):
    x0, y0 = samples[-1][0], samples[-1][1]
    dx, dy = end[0] - x0, end[1] - y0
    length = math.hypot(dx, dy)
    if length < 1e-6:
        samples[-1][3] = reached_at_end
        return
    yaw = math.atan2(dy, dx)
    if samples[-1][2] is None:
        samples[-1][2] = yaw
    n = max(1, math.ceil(length / spacing))
    for k in range(1, n + 1):
        samples.append([x0 + dx * k / n, y0 + dy * k / n, yaw, reached_at_end if k == n else reached_on_way])


def advance(samples, robot, current, lookahead=40, max_offset=0.5):
    """Progress index: nearest sample ahead within `lookahead` samples (~2 m).

    Never moves backwards and never jumps to a later pass of a looping route.
    """
    best, best_d = current, math.inf
    for i in range(current, min(len(samples), current + lookahead + 1)):
        d = math.hypot(samples[i][0] - robot[0], samples[i][1] - robot[1])
        if d < best_d:
            best, best_d = i, d
    return best if best_d <= max_offset else current


def arc_lengths(samples):
    lengths = [0.0]
    for a, b in zip(samples, samples[1:]):
        lengths.append(lengths[-1] + math.hypot(b[0] - a[0], b[1] - a[1]))
    return lengths


def turnaround_indices(samples):
    """Indices where adjacent segments turn back by at least 150 degrees."""
    threshold = math.cos(math.radians(150))
    for index, (previous, point, following) in enumerate(zip(samples, samples[1:], samples[2:]), 1):
        dx_in, dy_in = point[0] - previous[0], point[1] - previous[1]
        dx_out, dy_out = following[0] - point[0], following[1] - point[1]
        scale = math.hypot(dx_in, dy_in) * math.hypot(dx_out, dy_out)
        if scale and dx_in * dx_out + dy_in * dy_out <= threshold * scale:
            yield index


def _straight_end(samples, start, end):
    """Exclusive end of the straight run starting here, independent of map size.

    Measure the entire range of segment bearings. Checking adjacent bearings
    alone would misclassify a curve made of many small turns as a straight.
    Coordinates also avoid the saved yaw of a waypoint or final pose.
    """
    if end - start < 2 or samples[start][3] < 0:
        return start
    x, y = samples[start][:2]
    heading = math.atan2(samples[start + 1][1] - y, samples[start + 1][0] - x)
    low = high = 0.0
    for i in range(start + 1, end):
        nx, ny = samples[i][:2]
        angle = math.remainder(math.atan2(ny - y, nx - x) - heading, math.tau)
        low, high = min(low, angle), max(high, angle)
        if high - low > STRAIGHT_HEADING_RAD:
            return i
        x, y = nx, ny
    return end


def straight_span(samples, start=0, end=None):
    """Use the longer lookahead only for sustained straight tracking."""
    end = len(samples) if end is None else end
    return (end - start >= 2
            and math.dist(samples[start][:2], samples[end - 1][:2]) >= STRAIGHT_MIN_M
            and _straight_end(samples, start, end) == end)


def tracking_window_end(samples, lengths, start, robot):
    """Exclusive end of a path whose goal is clear of earlier passes.

    Nav2 checks position/yaw against the path's last pose, even if that pose
    occurs again later in a loop. Leave room to replace temporary goals before
    the controller starts slowing down or aligning to their headings.
    """
    if len(samples) == 1:
        return 1
    # Send the entire straight up to the bend. Nav2 tracks the local portion
    # as its rolling costmap moves. Near bends use a short overlapping path.
    limit = max(_straight_end(samples, start, len(samples)),
                bisect_right(lengths, lengths[start] + TURN_WINDOW_M))
    for end in range(limit - 1, start, -1):
        remaining = lengths[end] - lengths[start]
        x, y = samples[end][:2]
        if end < len(samples) - 1 and remaining <= WINDOW_HANDOFF_M:
            break
        if remaining > WINDOW_HANDOFF_M and math.hypot(x - robot[0], y - robot[1]) <= GOAL_CLEARANCE_M:
            continue
        prior_end = bisect_right(lengths, lengths[end] - WINDOW_HANDOFF_M, lo=start)
        if all(math.hypot(x - samples[i][0], y - samples[i][1]) > GOAL_CLEARANCE_M
               for i in range(start, prior_end)):
            return end + 1
    return start


def samples_ahead(samples, current, near_m=0.25, far_m=0.75):
    """Path samples between near_m and far_m along the path ahead of `current`."""
    out, travelled = [], 0.0
    for i in range(current + 1, len(samples)):
        travelled += math.hypot(samples[i][0] - samples[i - 1][0], samples[i][1] - samples[i - 1][1])
        if travelled > far_m:
            break
        if travelled >= near_m:
            out.append(samples[i])
    return out


def reached_end(samples, robot, tolerance=0.30):
    x, y = samples[-1][0], samples[-1][1]
    return math.hypot(x - robot[0], y - robot[1]) <= tolerance
