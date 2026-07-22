#!/usr/bin/env python3
"""
Build the device-served index.html from web/ source files.

Inlines web/style.css into <style> and concatenates the JS modules
(canvas, raster, toolpath, stream, protocol) into one <script> block.

Usage:
    python tools/build_html.py

Output: index.html in the repo root (overwrites).

JS concat order is fixed for correct load-time semantics:
  canvas.js   - globals, canvas refs, drawing, calibrate (runs first, declares let/const)
  raster.js   - processSource() + generateCoords (load-time call to processSource)
  toolpath.js - generative patterns + SVG loader (function declarations only)
  stream.js   - dual-stream builder, job control (function declarations only)
  protocol.js - WS globals, connectWS() load-time call, config/manual UI (runs last)

Do NOT reorder without re-checking let/const TDZ boundaries.
"""
import os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WEB = os.path.join(ROOT, "web")

JS_ORDER = ["canvas.js", "raster.js", "toolpath.js", "stream.js", "protocol.js"]

def build():
    with open(os.path.join(WEB, "index.html"), "r") as f:
        template = f.read()

    with open(os.path.join(WEB, "style.css"), "r") as f:
        css = f.read().rstrip("\n")

    js_parts = []
    for name in JS_ORDER:
        with open(os.path.join(WEB, name), "r") as f:
            content = f.read()
        if not content.endswith("\n"):
            content += "\n"
        js_parts.append(content)
    js = "\n".join(js_parts).rstrip("\n")

    output = template.replace("<!--STYLE-->", css).replace("<!--SCRIPT-->", js)

    out_path = os.path.join(ROOT, "index.html")
    with open(out_path, "w") as f:
        f.write(output)

    print(f"Built {out_path} ({len(output)} bytes)")

if __name__ == "__main__":
    build()
