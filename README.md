# Wireless Dual-Laser Turret Controller

MicroPython firmware for an **ESP32-S3-N16R8** (16 MB flash, 8 MB octal PSRAM)
that drives two independent pan-and-tilt laser turrets over WiFi. A browser-based
web UI lets you prepare jobs (text, image, freehand, generative patterns, SVG),
upload them to the device, and control playback — all wirelessly.

---

## Features

- **Dual turret control** — two steppers per turret and one laser each.
  Each turret moves independently using Bresenham line interpolation.
- **Pre-loaded jobs** — large job streams are uploaded to PSRAM-backed
  buffers and played back WiFi-independently. Stop-and-wait ACK flow control
  handles retransmission and gaps.
- **REPEAT** — re-run the last completed job from its PSRAM buffer without
  re-uploading.
- **Live streaming** — legacy `S|` mode pushes individual moves directly to
  turret queues with backpressure ACK.
- **Manual console** — jog (`G0`), laser on/off (`M3`/`M5`), home (`HOME`),
  unlock motors (`UNLOCK`), both turrets or per-turret.
- **Per-direction calibration** — adjustable skew and scale factors per
  turret, persisted to `config.json` on device.
- **Web UI** — text rasterization, image rasterization, freehand draw,
  generative patterns (spiral, spirograph, Lissajous, rose, butterfly,
  harmonograph, etc.), SVG path loading, live visualizer.
- **RGB LED status indicator** on the board (GPIO 48):

  | Color | Meaning |
  |-------|---------|
  | Red | Boot / WebSocket disconnected |
  | Blue | WebSocket connected |
  | Rainbow cycle | Job uploading |
  | Green | Drawing (job running) |

- **Watchdog** — each turret has a stuck detector that releases motors if no
  progress is made for an extended period.
- **Atomic config saves** — calibration writes to a temp file then renames,
  surviving power loss without corruption.

---

## Hardware Requirements

| Component | Note |
|-----------|------|
| ESP32-S3-DevKitC-1 N16R8 | 16 MB flash, 8 MB octal PSRAM. The PSRAM is required for the job buffer system. |
| 2x pan stepper motors | 4-pin unipolar (e.g., 28BYJ-48 with ULN2003 driver). |
| 2x tilt stepper motors | Same as above. |
| 2x laser modules | Any GPIO-switched laser (driven via transistor or relay as needed). |
| 2x stepper driver boards | ULN2003 for 5 V unipolar; or adapt for A4988/DRV8825 if using bipolar. |
| Power supply | Adequate for your motors and lasers. |

---

## Pin Wiring

Each turret has 4 pan pins, 4 tilt pins, and 1 laser pin. The pins drive the
motor phases directly using an 8-step half-step sequence, so the driver board
must accept 4 direct coil inputs (ULN2003-style).

Pin assignments live in the `Turret(...)` constructor calls in `main.py`:

```python
turret_A = Turret("Top", [4, 5, 6, 7], [15, 16, 17, 18], 13, "A", lock_A)
turret_B = Turret("Bottom", [9, 10, 11, 12], [42, 41, 40, 39], 14, "B", lock_B)
```

The arguments are: `Turret(name, pan_pins, tilt_pins, laser_pin, cfg_key, lock)`

### Turret A (Top)

| ESP32-S3 GPIO | Connects To |
|---------------|-------------|
| GPIO 4 | Pan coil 1 (driver IN1) |
| GPIO 5 | Pan coil 2 (driver IN2) |
| GPIO 6 | Pan coil 3 (driver IN3) |
| GPIO 7 | Pan coil 4 (driver IN4) |
| GPIO 15 | Tilt coil 1 (driver IN1) |
| GPIO 16 | Tilt coil 2 (driver IN2) |
| GPIO 17 | Tilt coil 3 (driver IN3) |
| GPIO 18 | Tilt coil 4 (driver IN4) |
| GPIO 13 | Laser trigger (via transistor/relay) |

### Turret B (Bottom)

| ESP32-S3 GPIO | Connects To |
|---------------|-------------|
| GPIO 9 | Pan coil 1 (driver IN1) |
| GPIO 10 | Pan coil 2 (driver IN2) |
| GPIO 11 | Pan coil 3 (driver IN3) |
| GPIO 12 | Pan coil 4 (driver IN4) |
| GPIO 42 | Tilt coil 1 (driver IN1) |
| GPIO 41 | Tilt coil 2 (driver IN2) |
| GPIO 40 | Tilt coil 3 (driver IN3) |
| GPIO 39 | Tilt coil 4 (driver IN4) |
| GPIO 14 | Laser trigger (via transistor/relay) |

### On-board

| GPIO | Device |
|------|--------|
| GPIO 48 | Built-in WS2812 RGB LED |

### Changing the wiring

To remap pins, edit the two `Turret(...)` lines in `main.py` and the `LED_PIN`
constant in `led.py`. No other code touches pin numbers directly.

---

## Software Setup

Install the host tools (CPython on your computer, not the ESP32):

```bash
pip install -r requirements.txt
```

This gives you `mpremote` (file transfer + reset) and `esptool` (firmware
flashing).

---

## Flashing MicroPython Firmware (with PSRAM support)

The ESP32-S3-N16R8 has 8 MB of **octal PSRAM**. A generic MicroPython build will
not enable it. Use the SPIRAM-enabled build.

### Step 1 — Download the firmware

Download the ESP32-S3 SPIRAM (octal PSRAM) firmware from the MicroPython site:

```
https://micropython.org/download/ESP32_GENERIC_S3/
```

Look for a file named like:

```
ESP32_GENERIC_S3-SPIRAM_OCT-<date>-v<version>.bin
```

(`SPIRAM_OCT` is the key for octal PSRAM support.)

### Step 2 — Erase the flash (first time only)

Connect the ESP32-S3 via USB and find the serial port (e.g., `/dev/ttyUSB0`
on Linux, `COM3` on Windows, `/dev/cu.usbmodem*` on macOS):

```bash
esptool.py --chip esp32s3 --port /dev/ttyUSB0 erase_flash
```

### Step 3 — Flash the MicroPython firmware

```bash
esptool.py --chip esp32s3 --port /dev/ttyUSB0 --baud 460800 write_flash -z 0 \
    ESP32_GENERIC_S3-SPIRAM_OCT-*.bin
```

Wait for the write and verify to finish. On success the device resets into
MicroPython.

---

## Flashing the Application Firmware

### Step 1 — Configure WiFi

Create `netconf.py` in the repo root with your WiFi credentials:

```python
SSID = "your_wifi_name"
PASSWORD = "your_wifi_password"
```

This file is gitignored — it will never be committed.

### Step 2 — Upload everything

Run the flash script:

```bash
bash tools/flash_firmware.sh
```

This builds `index.html` from the `web/` sources, uploads all `.py` modules and
`index.html`, then optionally uploads `config.json` (calibration) and
`netconf.py` (WiFi) if you answer `y` to the prompts. The device resets
automatically after upload.

For manual control, you can also upload files individually:

```bash
mpremote connect /dev/ttyUSB0 cp main.py config_store.py state.py turret.py \
    ws.py server.py job.py led.py index.html : reset
```

Flash `netconf.py` separately on a new device:

```bash
mpremote connect /dev/ttyUSB0 cp netconf.py :
```

### Step 3 — Connect

On boot the device joins your WiFi. Find its IP from the serial REPL:

```bash
mpremote connect /dev/ttyUSB0 soft_reset exec 'import network; print(network.WLAN(network.STA_IF).ifconfig()[0])'
```

Or check your router's DHCP table for the ESP. Open the IP in a browser:

```
http://<esp32_ip>/
```

---

## WiFi Configuration

`netconf.py` holds the SSID and password:

```python
SSID = "your_wifi_name"
PASSWORD = "your_wifi_password"
```

The device connects as a station (not AP mode). If the AP is down the server
thread retries indefinitely — the steppers keep running from buffered jobs in
the meantime.

---

## Web UI

The web UI is served from the device over HTTP (port 80). It includes:

- **Input source panel** — text engraving, image raster, freehand draw,
  generative art patterns, SVG upload, live calibrate mode.
- **Live visualizer** — shows the current artwork and toolpath.
- **Wireless execution panel** — speed slider, dual-turret mode
  (simultaneous or delayed follow), STREAM JOB button, EMERGENCY STOP,
  REPEAT LAST JOB button.
- **Manual console** — per-turret or both: laser on/off, jog, home, unlock.
- **Calibration panel** — directional skew and per-direction scale factors
  persisted to the device.

---

## WebSocket Protocol (brief)

The client speaks a text-WebSocket protocol to the device on port 80. Key
commands:

| Command | Effect |
|---------|--------|
| `V\|<int>` | Set step interval in microseconds. |
| `BEGIN\|<total>` | Allocate PSRAM buffers, enter upload mode. |
| `S\|<seq>\|...` | Upload a move chunk (after BEGIN). |
| `GO` | Start drawing from the buffer. |
| `REPEAT` | Re-run the last completed job from memory. |
| `M\|<target>:<gcode>` | Manual control (jog, laser, home, unlock). |
| `CAL\|<turret>\|<dir>\|<val>` | Update and persist calibration. |
| `CLEAR` | Abort everything, release motors. |

See `AGENTS.md` for the full protocol specification.

---

## Project Structure

```
main.py          Entry point — builds turrets, starts server, runs stepping loop
config_store.py  Calibration load/save (atomic), DEFAULT_CONFIG
state.py         Cross-thread globals (STEP_INTERVAL, last_received_seq)
turret.py        Turret class — Bresenham movement, watchdog, motor release
ws.py            WebSocket frame I/O and protocol handler
server.py        WiFi join, HTTP serve, WS handshake, STAT/ACK loop
job.py           Pre-loaded job state machine, PSRAM buffers, REPEAT
led.py           WS2812 RGB LED status indicator
netconf.py       WiFi credentials (gitignored, not in repo)
config.json      Runtime calibration (persisted by device)
web/             Browser UI sources (built into index.html)
tools/           build_html.py, flash_firmware.sh
```

---

## Building the Web UI

`index.html` is generated from `web/` sources. Do not hand-edit it. After
modifying any file in `web/`, rebuild:

```bash
python3 tools/build_html.py
```

This inlines `web/style.css` into `<style>` and concatenates the JS modules
in a fixed load order (important for `let`/`const` temporal dead zone
semantics — do not reorder without checking `tools/build_html.py`).

---

## License

MIT (see `LICENSE`).