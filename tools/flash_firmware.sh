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
FILES=(
    "main.py"
    "config_store.py"
    "state.py"
    "turret.py"
    "ws.py"
    "server.py"
    "job.py"
    "config.json"
    "index.html"
)

echo "Uploading ${#FILES[@]} files to ESP32..."

for file in "${FILES[@]}"; do
    TARGET_FILE="$ROOT_DIR/$file"
    if [ ! -f "$TARGET_FILE" ]; then
        echo "Error: File '$TARGET_FILE' not found. Aborting."
        exit 1
    fi
    echo "  → $file"
    if ! mpremote cp "$TARGET_FILE" : ; then
        echo "Failed to upload: $file"
        exit 1
    fi
done

echo "All files uploaded. Resetting ESP32..."
if mpremote reset; then
    echo "Done. ESP32 is running."
else
    echo "Warning: Reset command failed or device disconnected early."
fi
