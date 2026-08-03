import machine
import neopixel

_np = None
_state = "disconnected"
_ws_connected = False
_last_rendered = None  # (state, hue) to skip redundant writes

_rainbow_hue = 0
_rainbow_tick = 0
RAINBOW_SPEED = 2  # advance the rainbow hue every N main-loop ticks

LED_PIN = 48  # ESP32-S3-DevKitC-1 built-in RGB LED

_brightness = 0.2  # Set from 0.0 (off) to 1.0 (max brightness)
_mode = "auto"     # "auto" (state-driven), "off", "rainbow"


def set_brightness(level):
    global _brightness, _last_rendered
    _brightness = max(0.0, min(1.0, level))
    _last_rendered = None  # Force a re-render on the next update()


def set_mode(mode):
    global _mode, _last_rendered
    if mode in ("auto", "off", "rainbow"):
        _mode = mode
        _last_rendered = None  # Force re-render


def init(pin=LED_PIN):
    global _np
    try:
        _np = neopixel.NeoPixel(machine.Pin(pin), 1)
        _set_pixels((255, 0, 0))
    except Exception as e:
        print(f"[LED] init failed: {e}")
        _np = None


def set_ws_connected(connected):
    global _ws_connected
    _ws_connected = connected
    if connected:
        set_state("connected")
    else:
        # On disconnect, always revert to auto + red safety indicator
        # regardless of the user's manual override.
        global _mode
        _mode = "auto"
        _last_rendered = None
        set_state("disconnected")


def set_state(state):
    global _state
    _state = state


def update():
    global _rainbow_hue, _rainbow_tick, _last_rendered

    # "off" mode: always dark, skip all state logic
    if _mode == "off":
        if _last_rendered != "off":
            _last_rendered = "off"
            _set_pixels((0, 0, 0))
        return

    # "rainbow" mode: always cycle, ignore state-driven colors
    if _mode == "rainbow":
        _rainbow_tick += 1
        if _rainbow_tick >= RAINBOW_SPEED:
            _rainbow_tick = 0
            _rainbow_hue = (_rainbow_hue + 1) % 360
        key = ("rainbow", _rainbow_hue)
        if key != _last_rendered:
            _last_rendered = key
            _set_pixels(_hsv_to_rgb(_rainbow_hue, 1.0, 1.0))
        return

    # "auto" mode: state-driven colors (existing behavior)
    if _state == "loading":
        _rainbow_tick += 1
        if _rainbow_tick >= RAINBOW_SPEED:
            _rainbow_tick = 0
            _rainbow_hue = (_rainbow_hue + 1) % 360
        key = ("loading", _rainbow_hue)
        if key != _last_rendered:
            _last_rendered = key
            _set_pixels(_hsv_to_rgb(_rainbow_hue, 1.0, 1.0))
        return

    key = _state
    if key != _last_rendered:
        _last_rendered = key
        if _state == "running":
            _set_pixels((0, 255, 0))
        elif _state == "connected":
            _set_pixels((0, 0, 255))
        elif _state == "disconnected":
            _set_pixels((255, 0, 0))
        elif _state == "done":
            if _ws_connected:
                _set_pixels((0, 0, 255))
            else:
                _set_pixels((255, 0, 0))


def _set_pixels(color):
    if _np is None:
        return
    try:
        # Scale the R, G, B values by the global brightness factor
        r = int(color[0] * _brightness)
        g = int(color[1] * _brightness)
        b = int(color[2] * _brightness)

        _np[0] = (r, g, b)
        _np.write()
    except Exception as e:
        print(f"[LED] write failed: {e}")


def _hsv_to_rgb(h, s, v):
    h = h % 360
    hi = h // 60
    f = h / 60.0 - hi
    p = v * (1 - s)
    q = v * (1 - f * s)
    t = v * (1 - (1 - f) * s)
    if hi == 0:
        r, g, b = v, t, p
    elif hi == 1:
        r, g, b = q, v, p
    elif hi == 2:
        r, g, b = p, v, t
    elif hi == 3:
        r, g, b = p, q, v
    elif hi == 4:
        r, g, b = t, p, v
    else:
        r, g, b = v, p, q
    return (int(r * 255), int(g * 255), int(b * 255))