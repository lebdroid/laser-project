# AGENTS.md

MicroPython firmware for a wireless dual-laser turret controller. The rig draws
on a glow-in-the-dark canvas using two pan/tilt steppers, each fitted with a
binary (on/off) laser diode. There is no PWM — mid-tones are achieved by
spatial dithering, not by varying the laser power.

Targets an **ESP32-S3-N16R8** (16 MB flash, 8 MB octal PSRAM — the PSRAM is
required for the pre-loaded job buffer system). This is firmware, **not** a
CPython application.

## Tooling that does NOT apply here

There is no `pip install -r requirements.txt` for the firmware itself, no
`pytest`, no `black`, no `flake8`, no typecheck, no CI. Do not run those tools
against the `*.py` firmware files — they will either fail or report meaningless
errors against `machine` / `network` / `_thread` imports.

`machine`, `network`, `_thread`, `socket` here are MicroPython built-ins. You
can only run this firmware on an ESP32-S3, not on the host.

The host-side tools you DO need: `mpremote` (file transfer + reset) and
`esptool` (flashing the MicroPython runtime). Both are pinned in
`requirements.txt`. The web UI is built by `tools/build_html.py`, a plain
CPython script with no third-party deps.

## Architecture

Two threads:

- **Main thread** (`main.py`) — the stepping loop. Each tick (default
  `STEP_INTERVAL = 3000 µs`) it advances whichever turret is currently moving by
  one Bresenham step. When a pre-loaded `job` is RUNNING it pulls the next
  `(x, y, laser)` triple from the PSRAM buffer; otherwise it dequeues from the
  turret's live queue (`M|`/`G0` commands).
- **Server thread** (`server.py`, started via `_thread.start_new_thread`) —
  handles WiFi, listens on port 80, serves the web UI, performs the WS
  handshake, and dispatches frames to `ws.handle_frame()`. Sends progress
  (`STAT|...`) and upload-ACK (`ACK|...`) frames while the job is running.

Threading: separate per-turret locks (`lock_A`, `lock_B`) eliminate cross-turret
deadlocks. Module-level globals in `state.py` (`STEP_INTERVAL`,
`last_received_seq`, `job_state`) are atomic single-attribute reads/writes in
MicroPython — they don't need locks.

### Module list

```
main.py          Entry point — builds turrets, starts server thread, stepping loop
config_store.py  Calibration load (deep-merged over defaults) + atomic save
calib.py         Empirical 5-point corner map (4-triangle fan) per turret + raw-jog bypass
state.py         Cross-thread globals
turret.py        Turret class — Bresenham, watchdog, motor release queue flag
server.py        WiFi + HTTP + WS handshake + STAT/ACK polling loop
ws.py            WebSocket frame I/O + protocol handler (BEGIN/GO/REPEAT/M/CLEAR/LED/binary chunks)
job.py           Pre-loaded job state machine + PSRAM buffers + REPEAT
led.py           WS2812 RGB LED status indicator (GPIO 48) — mode + brightness
netconf.py       WiFi SSID/PASSWORD (gitignored, local only — never commit)
config.json      Runtime calibration (persisted on device by save_config atomic write)
web/             Browser UI sources (canvas.js, dither.js, raster.js, toolpath.js,
|                stream.js, protocol.js, calib.js, svg-worker.js, index.html, style.css)
|                Built into index.html by tools/build_html.py
tools/           build_html.py, flash_firmware.sh, flash_firmware.py, gen_bluenoise.py
```

### Turret objects

`Turret(name, pan_pins, tilt_pins, laser_pin, cfg_key, thread_lock)`. Allocated
in `main.py`, passed via a `turrets` dict keyed by `"A"` / `"B"`. Each turret:

- Has its own empirical calibration: measured `(pan, tilt)` step offsets at
  the 4 physical corners (`config_store.SYS_CONFIG[cfg_key]["corners"]`),
  applied in `set_target()` via `calib.map()` — a 4-triangle affine fan around
  the shared Home anchor (step 0 = physical center). Normalized by the canvas
  half-extents (`SYS_CONFIG["canvas"]`), so the map is resolution-independent.
  When uncalibrated (all corners 0) the map is identity. `state.RAW_JOG=1`
  (Wizard) bypasses the map during calibration so measurements aren't warped.
- Home vs Go Home: `HOME` (set by the Wizard's "SET HOME" button) only zeroes
  the counters without moving — it locks the anchor after the user has
  manually aligned both beams. The Manual Console "GO HOME" button instead
  physically re-drives the selected turret(s) back to the anchor via
  `M|<t>:G0 X0 Y0` (Bresenham + map), which returns relative steppers to
  wherever zero currently is (no limit switches).
- Stepper output: 4 direct coil pins driven by an 8-phase half-step sequence
  (`SEQ` in `turret.py`).
- Watchdog: per-turret `stuck_limit=100000` ticks with no axis progress; on
  trip it releases that turret's motors and clears its queue (harmless to the
  other turret). Progress is measured per-tick — a long but successful move
  no longer trips the watchdog.
- `_release_requested` flag: UNLOCK sets this from the server thread; the main
  loop's `update()` performs the actual motor release on its next tick to avoid
  a cross-thread pin-write race with `step_motor`. UNLOCK also calls
  `release_motors()` directly for an immediate release (parity with CLEAR).
- Bresenham state (`x, y, tx, ty, dx, dy, sx, sy, err`) is owned by the main
  thread's `update()`. HOME/UNLOCK/CLEAR reset these fields; if a race produces
  a 1-2 step glitch it's invisible on the glow canvas.

### Pre-loaded jobs

`BEGIN|<total>` → device allocates `array('i')` buffers in PSRAM and enters
`LOADING`. `S|` chunks store by index with stop-and-wait ACK (seq-checked,
`NACK` on gap, dedup on retry). Chunks are sent as **binary WebSocket frames**
(see Binary protocol below). `GO` flips `READY → RUNNING` — drawing proceeds
**WiFi-independent** from the buffer. OOM guard in `job.begin()` checks
`gc.mem_free()` and refuses if `total * 24 + 1MB` exceeds free RAM.

**DONE keeps buffers:** when the job completes (`DONE`), the buffers stay
allocated so `REPEAT` can re-run without re-uploading. The server thread
announces `STAT|DONE` once per connection (via a `done_sent` flag); a new
`BEGIN` while in `DONE` auto-clears first. `CLEAR` (or device reboot) frees the
buffers.

### REPEAT

`REPEAT` (only valid from `DONE`) resets both turret indices to 0 and flips
`DONE → RUNNING`. The PSRAM buffer is reused as-is, no upload required. The web
UI shows a "REPEAT LAST JOB" button after `STAT|DONE` arrives.

### LED status indicator (GPIO 48)

WS2812 NeoPixel on the DevKitC-1 board. Three modes (settable from web UI):

| Mode | Behavior |
|------|----------|
| `auto` | State-driven: red=disconnected, blue=connected, rainbow=loading, green=running |
| `off` | Always dark |
| `rainbow` | Always cycling rainbow |

Brightness slider (0-100%) applies to all modes. On WS disconnect, mode is
forced to `auto` + red so the safety indicator is always visible. The web UI
resends LED settings on reconnect (`sendLedSettings()` in `protocol.js` called
from `ws.onopen`) so the device matches the UI. Controls are in the web UI's
"LED Status" section (mode dropdown + brightness slider).

Colors in `auto` mode:

| Color | State | Trigger |
|-------|-------|---------|
| Red | `disconnected` | Boot, WS disconnect at any layer |
| Blue | `connected` | WS handshake completes |
| Rainbow cycle | `loading` | `BEGIN` received |
| Green | `running` | `GO` or `REPEAT` |
| Blue (or red if WS dropped) | `done` | Job completion (`STAT|DONE`) |

Color tuples are passed to `_np[0]` directly as `(r, g, b)` — the MicroPython
NeoPixel library handles the GRB byte order encoding internally. **Do not
pre-swap to `(_, g, r)` or red and green will be flipped.**

### Config persistence

`config_store.save_config()` writes to `config.json.tmp` then `os.rename`s —
atomic on the ESP32 filesystem, survives power loss without truncating the
live `config.json`. `load_config()` deep-merges loaded values over
`DEFAULT_CONFIG` so a corrupt or partial `config.json` cannot `KeyError` in
`turret.py`'s `set_target()`.

## WebSocket protocol

Client → device frames come in two types:

- **Text frames** (opcode 0x1): all control commands — `V|`, `GET_CFG`, `SETCAL|`,
  `SETCANVAS|`, `RAW|`, `BEGIN|`, `GO`, `REPEAT`, `M|`, `CLEAR`, `LED|`. ACK/NACK/
  STAT/CFG replies are also text.
- **Binary frames** (opcode 0x2): `S|` move data only, in the compact binary
  encoding described below.

### Binary chunk format

```
Header (7 bytes):
  byte 0:       version = 0x01
  uint32 LE:    starting seq (bytes 1-4)
  uint16 LE:    move count N (bytes 5-6)

Payload (N x 9 bytes per move):
  int16 LE:     ax (turret A X)
  int16 LE:     ay (turret A Y)
  int16 LE:     bx (turret B X)
  int16 LE:     by (turret B Y)
  byte:         bit 0 = laser A, bit 1 = laser B
```

500 moves per chunk. ACKs/NACKs remain text frames. The WS frame parser in
`ws.py` dispatches by opcode: 0x1=text (decode utf-8), 0x2=binary (return raw
bytes), 0x8=close (return EOF), 0x9=ping (auto-pong + skip).

### Text commands

| From client | Effect |
|-------------|--------|
| `V\|<int>` | Set `state.STEP_INTERVAL` (µs). Clamped to 200–100000. |
| `GET_CFG` | Reply `CFG\|<json>` with current config. |
| `SETCAL\|<t>\|<corner>` | Read turret's current step position and persist it as that corner (`tr/tl/bl/br`), reply `CFG\|<json>`. |
| `SETCANVAS\|<w>\|<h>` | Store canvas half-extents (`SYS_CONFIG["canvas"]`) so `calib.map()` normalizes correctly. No reply. |
| `RAW\|<0/1>` | Toggle `state.RAW_JOG` — manual jog bypasses the calibration map while the wizard is measuring corners. |
| `LED\|<mode>\|<brightness>` | Set LED mode (`auto`/`off`/`rainbow`) and brightness (0-100). No reply. |
| `BEGIN\|<total>` | Allocate PSRAM buffers for `<total>` move-pairs, enter `LOADING`. If state is `DONE`, auto-clear first. Reply `ACK\|0` or `STAT\|ERROR\|mem` (OOM). |
| (binary frame) | In `LOADING`/`READY`: store moves by seq, reply `ACK\|<next>` / `NACK\|<expected>` / dedup `ACK\|<expected>`. |
| `GO` | `READY → RUNNING`. Ignored if not `READY`. |
| `REPEAT` | `DONE → RUNNING` — re-run the last completed job from its existing PSRAM buffer without re-uploading. Resets both turret indices to 0. Ignored if not `DONE`. |
| `M\|<targets>:<gcode>` | `targets` = `A` / `B` / `BOTH`. gcode: `M3`/`M5` laser on/off, `G0`/`G1 X.. Y..` queued move, `HOME` zero + clear, `UNLOCK` stop + release all motors on both turrets (target ignored). |
| `CLEAR` | Abort any job phase, stop both turrets, empty queues/buffers, lasers off, reset `last_received_seq`, reply `ACK\|-1`. |

Device → client: `ACK\|<seq>` (upload flow control),
`NACK\|<expected>` (gap — client backtracks), `CFG\|<json>`,
`STAT\|<state>\|<n>\|<total>` (`LOADING`/`RUNNING`/`DONE` progress),
`STAT\|ERROR\|mem` (OOM).

`S|` binary chunks carry a sequence number; the device tracks
`last_received_seq` and ACKs it so the client can resume/confirm. No initial
ACK is sent on connect — the client starts the upload from `BEGIN`'s
`ACK|0`.

The WS frame parser (`ws.py`) detects TCP FIN by returning an `EOF` sentinel
that's distinct from `None` (idle timeout). The server loop `break`s on `EOF`
and re-`accept()`s.

## Pin assignments

Pin assignments live in `main.py`'s `Turret(...)` constructor calls. Changing
hardware = edit those two lines. The on-board RGB LED pin lives in `led.py`
(`LED_PIN = 48`).

Current map (ESP32-S3):

| Turret | cfg_key | pan pins        | tilt pins        | laser |
|--------|---------|------------------|------------------|-------|
| Top    | A       | 4, 5, 6, 7       | 15, 16, 17, 18   | 13    |
| Bottom | B       | 9, 10, 11, 12    | 42, 41, 40, 39    | 14    |

On-board:
| GPIO | Device |
|------|--------|
| 48   | Built-in WS2812 RGB LED |

## Web UI build

`index.html` is generated from `web/` sources. Do not hand-edit. After
modifying any file in `web/`, rebuild:

```bash
python3 tools/build_html.py
```

JS concat order (in `tools/build_html.py`'s `JS_ORDER`):

```
canvas.js → dither.js → raster.js → toolpath.js → stream.js → protocol.js → calib.js
```

`dither.js` loads before `raster.js` because `raster.js` calls the dithering
dispatcher `shouldBurn(...)` which is defined in `dither.js`. Do not reorder
without re-checking `let`/`const` temporal dead zone semantics in each file.

Additionally, `svg-worker.js` (the Web Worker SVG path sampler) is embedded as
a backtick-escaped string literal (`SVG_WORKER_CODE`) before the JS concat
order, so the main thread can create Worker instances from a Blob URL at
runtime without a separate HTTP request.

## Canvas dimensions

The canvas has independent **width** (`CANVAS_W`, pan axis) and **height**
(`CANVAS_H`, tilt axis), each adjustable via separate sliders (101–501 px, step
2). `OFFSET_X = floor(CANVAS_W / 2)`, `OFFSET_Y = floor(CANVAS_H / 2)`. All
coordinate math uses these: `X = px - OFFSET_X`, `Y = OFFSET_Y - y`. Dithering
masks tile via modulo so they work seamlessly with non-square canvases. No
firmware changes needed — the device receives `(x, y, laser)` coords regardless
of canvas shape. `clearGrid()` also resets `jobStream` and updates the status message.

## Image dithering

The laser diode is binary (no PWM). Mid-tones on the glow canvas are produced
by *spatial dithering* — same model as a binary inkjet printer. Each pixel in
the raster is one integer motor position; the laser is on or off at that
position. The web UI offers four options in image mode:

| Mode | Method | Quality | When to use |
|------|--------|---------|-------------|
| `Threshold` | Hard cutoff at slider value | Binary, 2 levels | Text, logos, line art |
| `Bayer 4×4` | Ordered dithering with 4×4 Bayer matrix | ~17 levels, geometric crosshatch | Stylized photos, retro look |
| `Blue noise` | Ordered dithering with precomputed 16×16 blue noise mask | 256 levels, film-grain, no grid | Portraits, smooth gradients |
| `Floyd–Steinberg` | Error diffusion (7/16, 3/16, 5/16, 1/16) | 256 levels, soft mottling | Best photo realism; runs once over the buffer producing a 2D bitmap |

The slider repurposes as a **brightness bias** in dither mode: slider left
(low) → more pixels burn → darker result; slider right (high) → fewer pixels
burn → lighter result. In `Threshold` mode it's the hard cutoff, exactly as
before (higher = darker, unchanged).

### Blue noise mask

The 16×16 mask is generated offline by `tools/gen_bluenoise.py` using
farthest-point sampling on a toroidal grid with random tie-breaking (seed
1234). All 256 threshold values 0–255 appear exactly once in the mask, so a
uniform gray image at value `V` burns exactly `V/255` of the cells in each
tile. The mask tiles cleanly across canvases of any size from 101 to 501 px.

The mask values are embedded directly in `web/dither.js` as `BLUE_NOISE_16`.
Regenerate by running `python3 tools/gen_bluenoise.py` — the script prints a
JS literal you can paste into `dither.js`.

## Save / Load G-code

The web UI has "SAVE JOB" and "LOAD JOB" buttons. Jobs are saved as `.laserjob`
JSON files containing the `jobStream` array plus metadata (mode, canvasW,
canvasH, dither, bias, invert). Loading a `.laserjob` file restores all
settings and redraws the preview. No localStorage persistence — saving to a
file is the only persistence mechanism.

## SVG loading (Web Workers)

SVG files are parsed client-side by a pool of Web Workers (up to
`navigator.hardwareConcurrency`, max 4). Each worker contains a full SVG path
sampler with arc-length LUT — replaces the previous `DOMParser` +
`getPointAtLength` approach for ~5–10x speedup on large traces.

### Worker pipeline

1. `extractPathsWithTransforms(svgText)` in the main thread parses the raw SVG
   with a regex tokenizer. It walks `<g>` / `<path>` tags, accumulates
   effective transform matrices via `matMul`, and skips non-renderable sections
   (`<defs>`, `<metadata>`, `<sodipodi:...>`, `<title>`, `<desc>`, `<style>`,
   `<script>` — all common in Inkscape Trace Bitmap output).

2. Each path + its flattened transform matrix is dispatched round-robin across
   the worker pool.

3. Inside the worker, `parseAndTransform(d, transform)` tokenizes the `d`
   string, converts all relative commands to absolute, then applies the affine
   transform matrix to every control point. This fixes relative-vs-absolute
   transform bugs and supports all SVG commands (M/L/H/V/C/S/Q/T/A/Z).

4. `samplePath()` builds per-segment arc-length LUTs (50-sample resolution),
   computes total arc length, then emits points at uniform arc-length intervals
   via binary search in the LUT. Paths are split into per-subpath groups at
   each `M` command for proper gap detection.

5. Workers return `{ groups: [perSubpathGroups], totalLens: [perPathLen] }`.
   The main thread flattens across paths, computes a bounding box, scales to
   fit the canvas, and applies gap detection per subpath (reset `prevX`/`prevY`
   at each `M` — first point of every subpath is a travel move with laser off).

6. Turret B coordinates are generated by reversing the Turret A array with
   inherited laser state (the laser state of the next point in the forward
   direction becomes the state of the previous point when reversed).

### Known limitations (Inkscape bitmap-trace SVGs are unaffected)

- `H`/`V` commands are correct only for translate/scale transforms; rotation
  is approximate (endpoint only)
- Arc transforms only adjust the endpoint; radii/rotation not transformed

## Resilience notes

- The main stepping loop wraps its body in `try/except` so a single pin I/O or
  race fault can't kill stepping permanently (logs to serial, continues).
- `job.next_move()` captures a local buffer reference and double-checks for
  `None` so a concurrent `job.clear()` can't crash it with `TypeError`.
- WS frame reads return `EOF` on TCP FIN — distinct from `None` (idle). The
  server loop breaks on `EOF` and re-`accept()`s, fixing "device doesn't
  respond after closing the browser tab".
- `send_ws_frame` validates its return value on the send path; a dead socket
  breaks the loop instead of stalling the stream.
- Atomic `config.json` write (temp + rename) survives power loss without
  truncating user calibration.
- The watchdog counts as "stuck" only when no axis progress was made that
  tick — a long jog (e.g. `G0 X5000`) isn't truncated mid-move.