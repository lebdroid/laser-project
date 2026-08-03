#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"

echo "Building index.html from web/ sources..."
if ! python3 "$SCRIPT_DIR/build_html.py"; then
    echo "Error: build_html.py failed. Aborting upload."
    exit 1
fi

# Files to upload from the repo root.
# netconf.py is excluded on purpose: it only holds WiFi credentials and rarely
# changes — flash it manually the first time or when you change WiFi.
# config.json is uploaded only when the operator confirms, to avoid overwriting
# the in-device calibration with the repo's copy on every flash.
FILES=(
    "main.py"
    "config_store.py"
    "calib.py"
    "state.py"
    "turret.py"
    "ws.py"
    "server.py"
    "job.py"
    "led.py"
    "index.html"
)

echo "Uploading ${#FILES[@]} files to ESP32..."

for file in "${FILES[@]}"; do
    TARGET_FILE="$ROOT_DIR/$file"
    if [ ! -f "$TARGET_FILE" ]; then
        echo "Error: File '$TARGET_FILE' not found. Aborting."
        exit 1
    fi
    echo "  -> $file"
    if ! mpremote cp "$TARGET_FILE" : ; then
        echo "Failed to upload: $file"
        exit 1
    fi
done

# config.json holds live calibration. Overwriting it resets the turret offsets
# to whatever is pinned in the repo — usually stale. Ask before pushing.
read -r -p "Upload config.json (overwrites the device's current calibration)? [y/N] " answer
if [[ "$answer" =~ ^[Yy]$ ]]; then
    CONFIG_FILE="$ROOT_DIR/config.json"
    if [ ! -f "$CONFIG_FILE" ]; then
        echo "Warning: $CONFIG_FILE not found, skipping."
    else
        echo "  -> config.json"
        if ! mpremote cp "$CONFIG_FILE" : ; then
            echo "Failed to upload: config.json (continuing anyway)"
        fi
    fi
fi

# netconf.py holds WiFi credentials (SSID/PASSWORD). It's gitignored and rarely
# changes, so it's skipped by default. Upload it when setting up a new device
# or changing the WiFi network.
read -r -p "Upload netconf.py (WiFi credentials)? [y/N] " answer
if [[ "$answer" =~ ^[Yy]$ ]]; then
    NETCONF_FILE="$ROOT_DIR/netconf.py"
    if [ ! -f "$NETCONF_FILE" ]; then
        echo "Warning: $NETCONF_FILE not found, skipping."
    else
        echo "  -> netconf.py"
        if ! mpremote cp "$NETCONF_FILE" : ; then
            echo "Failed to upload: netconf.py (continuing anyway)"
        fi
    fi
fi

echo "All files uploaded. Resetting ESP32..."
if mpremote reset; then
    echo "Done. ESP32 is running."
else
    echo "Warning: Reset command failed or device disconnected early."
fi