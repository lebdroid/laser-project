import config_store

# Empirical 5-point piecewise-linear calibration map.
#
# Each turret stores measured (pan, tilt) step offsets at 4 physical corners,
# relative to the shared Home point (step 0 = center, both axes). The canvas is
# split into a 4-triangle fan around the center:
#
#   Ttop    : center(0,0), TR(1,1), TL(-1,1)   (in normalized space)
#   Tright  : center(0,0), BR(1,-1), TR(1,1)
#   Tbottom : center(0,0), BL(-1,-1), BR(1,-1)
#   Tleft   : center(0,0), TL(-1,1), BL(-1,-1)
#
# The four corner offsets are divided into a piecewise-linear (affine) field:
# a straight line in ideal canvas space maps to a straight line in step space,
# which is EXACT along the Bresenham walker inside a single triangle.
#
# Coordinates are normalized by the current canvas half-extents (u = x / ox,
# v = y / oy), so the map is independent of the canvas size chosen at draw
# time: whatever the resolution, u=1,v=1 always lands on the physical TR dot.

_EPS = -1.0e-3  # slightly negative allowed so points on seams resolve

# Normalized ideal-space positions of the 4 corners.
_PTS = {
    "tr": (1.0, 1.0),
    "tl": (-1.0, 1.0),
    "bl": (-1.0, -1.0),
    "br": (1.0, -1.0),
}

# Triangle fan: each entry is (corner name for P1, P2) walking counterclockwise.
_TRI = [("tr", "tl"), ("br", "tr"), ("bl", "br"), ("tl", "bl")]


def _uncalibrated(turret_key):
    cfg = config_store.SYS_CONFIG.get(turret_key)
    if not cfg:
        return True
    corners = cfg.get("corners")
    if not corners or not isinstance(corners, dict):
        return True
    for c in ("tr", "tl", "bl", "br"):
        v = corners.get(c)
        if not isinstance(v, (list, tuple)) or len(v) != 2:
            return True
        if v[0] != 0 or v[1] != 0:
            return False
    # All corners are exactly (0,0) -> never calibrated.
    return True


def map(turret_key, x, y):
    # Pure ideal -> step mapping. Returns (step_x, step_y) ints.
    # Falls back to identity when no corner data has been recorded.
    if _uncalibrated(turret_key):
        return int(x), int(y)

    cfg = config_store.SYS_CONFIG[turret_key]
    corners = cfg["corners"]

    # Normalize by the current canvas half-extents (fall back to identity
    # sized space if unset).
    canvas = config_store.SYS_CONFIG.get("canvas")
    if isinstance(canvas, (list, tuple)) and len(canvas) == 2 and canvas[0] and canvas[1]:
        ox, oy = float(canvas[0]), float(canvas[1])
    else:
        ox, oy = 1.0, 1.0
    u = x / ox
    v = y / oy

    # Clamp into the fan so a slightly-out-of-range target still maps.
    if u < -1.0:
        u = -1.0
    elif u > 1.0:
        u = 1.0
    if v < -1.0:
        v = -1.0
    elif v > 1.0:
        v = 1.0

    for name_a, name_b in _TRI:
        x1, y1 = _PTS[name_a]
        x2, y2 = _PTS[name_b]
        den = x1 * y2 - x2 * y1
        if den == 0:
            continue
        # Barycentric weights of P1 and P2 (P0 = center, its weight is 1-l1-l2).
        l1 = (u * y2 - x2 * v) / den
        l2 = (x1 * v - u * y1) / den
        l0 = 1.0 - l1 - l2
        if l1 >= _EPS and l2 >= _EPS and l0 >= _EPS:
            ca = corners[name_a]
            cb = corners[name_b]
            step_x = l1 * ca[0] + l2 * cb[0]
            step_y = l1 * ca[1] + l2 * cb[1]
            return int(round(step_x)), int(round(step_y))

    # Defensive: no triangle matched (shouldn't happen after clamping).
    return int(x), int(y)


def set_corner(turret_key, corner, pan, tilt):
    # Record a corner offset (in stepper steps relative to Home) and persist.
    if turret_key not in ("A", "B"):
        return
    if corner not in ("tr", "tl", "bl", "br"):
        return
    cfg = config_store.SYS_CONFIG.setdefault(turret_key, {})
    if not isinstance(cfg.get("corners"), dict):
        cfg["corners"] = {"tr": [0, 0], "tl": [0, 0], "bl": [0, 0], "br": [0, 0]}
    cfg["corners"][corner] = [int(pan), int(tilt)]
    config_store.save_config(config_store.SYS_CONFIG)


def set_canvas(w, h):
    # Record the canvas half-extents used to normalize ideal coordinates.
    # Sent by the client on connect and whenever the canvas size changes.
    try:
        config_store.SYS_CONFIG["canvas"] = [int(w) // 2, int(h) // 2]
        config_store.save_config(config_store.SYS_CONFIG)
    except (ValueError, TypeError):
        pass