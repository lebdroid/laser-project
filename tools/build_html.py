#!/usr/bin/env python3
"""
Build the device-served index.html from web/ source files.

Inlines web/style.css into <style> and concatenates the JS modules into one
<script> block. The SVG web worker (web/svg-worker.js) is embedded as a string
literal so it can be created from a Blob URL at runtime.

Usage:
    python tools/build_html.py

Output: index.html in the repo root (overwrites).

JS concat order is fixed for correct load-time semantics:
  canvas.js   - globals, canvas refs, drawing, calibrate (runs first, declares let/const)
  dither.js   - dithering constants + functions (declares consts, no load-time calls)
  raster.js   - processSource() + generateCoords (load-time call to processSource)
  toolpath.js - generative patterns + SVG loader (DOM sampling + worker post-processing)
  stream.js   - dual-stream builder, job control (function declarations only)
  protocol.js - WS globals, connectWS() load-time call, config/manual UI (runs last)

Do NOT reorder without re-checking let/const TDZ boundaries.
"""
import os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WEB = os.path.join(ROOT, "web")

JS_ORDER = ["canvas.js", "dither.js", "raster.js", "toolpath.js", "stream.js", "protocol.js", "calib.js"]


def build():
    with open(os.path.join(WEB, "index.html"), "r") as f:
        template = f.read()

    with open(os.path.join(WEB, "style.css"), "r") as f:
        css = f.read().rstrip("\n")

    # Embed the SVG web worker as a JS string literal.
    with open(os.path.join(WEB, "svg-worker.js"), "r") as f:
        worker_code = f.read()
    worker_code = worker_code.replace("\\", "\\\\")
    worker_code = worker_code.replace("`", "\\`")
    worker_code = worker_code.replace("${", "\\${")

    js_parts = ["const SVG_WORKER_CODE = `" + worker_code + "`;"]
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