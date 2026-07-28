function processSource() {
            if (currentMode === 'draw') return;
            const isInverted = document.getElementById(currentMode === 'text' ? 'invertOutputT' : 'invertOutputI').checked;
            sourceCtx.fillStyle = "#ffffff"; sourceCtx.fillRect(0, 0, CANVAS_W, CANVAS_H);

            if (currentMode === 'text') {
                const text = document.getElementById('textInput').value;
                const fontSize = parseInt(document.getElementById('fontSize').value);
                const lines = text.split('\n');
                sourceCtx.fillStyle = "#000000"; sourceCtx.font = `bold ${fontSize}px sans-serif`;
                sourceCtx.textAlign = "center"; sourceCtx.textBaseline = "middle";
                const startY = (CANVAS_H / 2) - (((lines.length - 1) * (fontSize * 1.1)) / 2) + contentOffsetY;
                lines.forEach((line, i) => sourceCtx.fillText(line, (CANVAS_W / 2) + contentOffsetX, startY + (i * fontSize * 1.1)));
            }
            else if (currentMode === 'image' && currentImage) {
                const drawSize = parseInt(document.getElementById('zoom').value);
                const aspect = currentImage.width / currentImage.height;
                let drawW = drawSize, drawH = drawSize;
                if (aspect > 1) drawH = drawW / aspect; else drawW = drawH * aspect;
                sourceCtx.drawImage(currentImage, ((CANVAS_W - drawW) / 2) + contentOffsetX, ((CANVAS_H - drawH) / 2) + contentOffsetY, drawW, drawH);
            }

            const data = sourceCtx.getImageData(0, 0, CANVAS_W, CANVAS_H).data;
            const threshold = parseInt(document.getElementById(currentMode === 'text' ? 'thresholdT' : 'thresholdI').value);
            previewCtx.fillStyle = "#000"; previewCtx.fillRect(0, 0, CANVAS_W, CANVAS_H); previewCtx.fillStyle = "#0f0";

            // Image-mode dithering dispatch. Only image mode uses dithering —
            // text mode stays as a hard threshold (dithering text buys nothing
            // and wastes upload time on extra transitions).
            let ditherMode = 'threshold';
            if (currentMode === 'image') {
                const el = document.getElementById('ditherMode');
                if (el) ditherMode = el.value;
            }
            // For Floyd-Steinberg, run the error diffusion once over the whole
            // buffer; the serpentine walker reads the precomputed bitmap.
            const fsBitmap = (ditherMode === 'floydsteinberg')
                ? buildDitherBitmap(ditherMode, data, CANVAS_W, CANVAS_H, threshold)
                : null;

            let gcode = [];
            for (let y = 0; y < CANVAS_H; y++) {
                let isEven = (y % 2 === 0); let burning = false;
                for (let i = 0; i < CANVAS_W; i++) {
                    let px = isEven ? i : (CANVAS_W - 1 - i);
                    let idx = (y * CANVAS_W + px) * 4;
                    let lum = data[idx] * 0.299 + data[idx + 1] * 0.587 + data[idx + 2] * 0.114;
                    let isDark;
                    if (fsBitmap) {
                        isDark = fsBitmap[y][px] === 1;
                    } else if (ditherMode !== 'threshold' && currentMode === 'image') {
                        isDark = shouldBurn(ditherMode, lum, px, y, threshold);
                    } else {
                        isDark = lum < threshold;
                    }
                    if (isInverted) isDark = !isDark;
                    if (isDark) previewCtx.fillRect(px, y, 1, 1);

                    let X = px - OFFSET_X; let Y = OFFSET_Y - y;
                    if (isDark && !burning) { burning = true; gcode.push(`G0 X${X} Y${Y}`); }
                    else if (!isDark && burning) { burning = false; gcode.push(`G1 X${isEven ? X - 1 : X + 1} Y${Y}`); }
                }
                if (burning) gcode.push(`G1 X${isEven ? OFFSET_X : -OFFSET_X} Y${OFFSET_Y - y}`);
            }
            document.getElementById('gcodeOutput').value = gcode.join("\n");
        }
        processSource();

        function generateCoords(reverseY) {
            const isInverted = document.getElementById(currentMode === 'text' ? 'invertOutputT' : 'invertOutputI').checked;
            const threshold = parseInt(document.getElementById(currentMode === 'text' ? 'thresholdT' : 'thresholdI').value);
            const srcData = sourceCtx.getImageData(0, 0, CANVAS_W, CANVAS_H).data;

            // Same dithering dispatch as processSource() — image-only, text
            // stays as a hard threshold. buildDitherBitmap keeps the FS pass
            // consistent across both functions so preview and stream match.
            let ditherMode = 'threshold';
            if (currentMode === 'image') {
                const el = document.getElementById('ditherMode');
                if (el) ditherMode = el.value;
            }
            const fsBitmap = (ditherMode === 'floydsteinberg')
                ? buildDitherBitmap(ditherMode, srcData, CANVAS_W, CANVAS_H, threshold)
                : null;

            let coords = [];

            for (let row = 0; row < CANVAS_H; row++) {
                let y = reverseY ? (CANVAS_H - 1 - row) : row;
                let isEven = (row % 2 === 0);
                let lightShouldBeOn = false;

                for (let i = 0; i < CANVAS_W; i++) {
                    let px = isEven ? i : (CANVAS_W - 1 - i);
                    let idx = (y * CANVAS_W + px) * 4;
                    let isDark;
                    if (fsBitmap) {
                        isDark = fsBitmap[y][px] === 1;
                    } else if (ditherMode !== 'threshold' && currentMode === 'image') {
                        let lum = srcData[idx] * 0.299 + srcData[idx + 1] * 0.587 + srcData[idx + 2] * 0.114;
                        isDark = shouldBurn(ditherMode, lum, px, y, threshold);
                    } else {
                        isDark = (srcData[idx] * 0.299 + srcData[idx + 1] * 0.587 + srcData[idx + 2] * 0.114) < threshold;
                    }
                    let activeGlowPixel = isInverted ? !isDark : isDark;

                    let X = px - OFFSET_X; let Y = OFFSET_Y - y;

                    if (activeGlowPixel && !lightShouldBeOn) {
                        coords.push({ nx: X, ny: Y, lzr: 0 });
                        coords.push({ nx: X, ny: Y, lzr: 1 });
                        lightShouldBeOn = true;
                    } else if (!activeGlowPixel && lightShouldBeOn) {
                        let lastX = isEven ? (px - 1) - OFFSET_X : (px + 1) - OFFSET_X;
                        coords.push({ nx: lastX, ny: Y, lzr: 1 });
                        coords.push({ nx: lastX, ny: Y, lzr: 0 });
                        lightShouldBeOn = false;
                    }
                }
                if (lightShouldBeOn) {
                    let lastX = isEven ? (CANVAS_W - 1) - OFFSET_X : -OFFSET_X;
                    coords.push({ nx: lastX, ny: OFFSET_Y - y, lzr: 1 });
                    coords.push({ nx: lastX, ny: OFFSET_Y - y, lzr: 0 });
                }
            }
            return coords;
        }