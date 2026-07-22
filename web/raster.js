        function processSource() {
            if (currentMode === 'draw') return;
            const isInverted = document.getElementById(currentMode === 'text' ? 'invertOutputT' : 'invertOutputI').checked;
            sourceCtx.fillStyle = "#ffffff"; sourceCtx.fillRect(0, 0, CANVAS_SIZE, CANVAS_SIZE);

            if (currentMode === 'text') {
                const text = document.getElementById('textInput').value;
                const fontSize = parseInt(document.getElementById('fontSize').value);
                const lines = text.split('\n');
                sourceCtx.fillStyle = "#000000"; sourceCtx.font = `bold ${fontSize}px sans-serif`;
                sourceCtx.textAlign = "center"; sourceCtx.textBaseline = "middle";
                const startY = (CANVAS_SIZE / 2) - (((lines.length - 1) * (fontSize * 1.1)) / 2) + contentOffsetY;
                lines.forEach((line, i) => sourceCtx.fillText(line, (CANVAS_SIZE / 2) + contentOffsetX, startY + (i * fontSize * 1.1)));
            }
            else if (currentMode === 'image' && currentImage) {
                const drawSize = parseInt(document.getElementById('zoom').value);
                const aspect = currentImage.width / currentImage.height;
                let drawW = drawSize, drawH = drawSize;
                if (aspect > 1) drawH = drawW / aspect; else drawW = drawH * aspect;
                sourceCtx.drawImage(currentImage, ((CANVAS_SIZE - drawW) / 2) + contentOffsetX, ((CANVAS_SIZE - drawH) / 2) + contentOffsetY, drawW, drawH);
            }

            const data = sourceCtx.getImageData(0, 0, CANVAS_SIZE, CANVAS_SIZE).data;
            const threshold = parseInt(document.getElementById(currentMode === 'text' ? 'thresholdT' : 'thresholdI').value);
            previewCtx.fillStyle = "#000"; previewCtx.fillRect(0, 0, CANVAS_SIZE, CANVAS_SIZE); previewCtx.fillStyle = "#0f0";

            let gcode = [];
            for (let y = 0; y < CANVAS_SIZE; y++) {
                let isEven = (y % 2 === 0); let burning = false;
                for (let i = 0; i < CANVAS_SIZE; i++) {
                    let px = isEven ? i : (CANVAS_SIZE - 1 - i);
                    let idx = (y * CANVAS_SIZE + px) * 4;
                    let isDark = (data[idx] * 0.299 + data[idx + 1] * 0.587 + data[idx + 2] * 0.114) < threshold;
                    if (isInverted) isDark = !isDark;
                    if (isDark) previewCtx.fillRect(px, y, 1, 1);

                    let X = px - OFFSET; let Y = OFFSET - y;
                    if (isDark && !burning) { burning = true; gcode.push(`G0 X${X} Y${Y}`); }
                    else if (!isDark && burning) { burning = false; gcode.push(`G1 X${isEven ? X - 1 : X + 1} Y${Y}`); }
                }
                if (burning) gcode.push(`G1 X${isEven ? OFFSET : -OFFSET} Y${OFFSET - y}`);
            }
            document.getElementById('gcodeOutput').value = gcode.join("\n");
        }
        processSource();

        function generateCoords(reverseY) {
            const isInverted = document.getElementById(currentMode === 'text' ? 'invertOutputT' : 'invertOutputI').checked;
            const threshold = parseInt(document.getElementById(currentMode === 'text' ? 'thresholdT' : 'thresholdI').value);
            const srcData = sourceCtx.getImageData(0, 0, CANVAS_SIZE, CANVAS_SIZE).data;
            let coords = [];

            for (let row = 0; row < CANVAS_SIZE; row++) {
                let y = reverseY ? (CANVAS_SIZE - 1 - row) : row;
                let isEven = (row % 2 === 0);
                let lightShouldBeOn = false;

                for (let i = 0; i < CANVAS_SIZE; i++) {
                    let px = isEven ? i : (CANVAS_SIZE - 1 - i);
                    let idx = (y * CANVAS_SIZE + px) * 4;
                    let isDark = (srcData[idx] * 0.299 + srcData[idx + 1] * 0.587 + srcData[idx + 2] * 0.114) < threshold;
                    let activeGlowPixel = isInverted ? !isDark : isDark;

                    let X = px - OFFSET; let Y = OFFSET - y;

                    if (activeGlowPixel && !lightShouldBeOn) {
                        coords.push({ nx: X, ny: Y, lzr: 0 });
                        coords.push({ nx: X, ny: Y, lzr: 1 });
                        lightShouldBeOn = true;
                    } else if (!activeGlowPixel && lightShouldBeOn) {
                        let lastX = isEven ? (px - 1) - OFFSET : (px + 1) - OFFSET;
                        coords.push({ nx: lastX, ny: Y, lzr: 1 });
                        coords.push({ nx: lastX, ny: Y, lzr: 0 });
                        lightShouldBeOn = false;
                    }
                }
                if (lightShouldBeOn) {
                    let lastX = isEven ? (CANVAS_SIZE - 1) - OFFSET : -OFFSET;
                    coords.push({ nx: lastX, ny: OFFSET - y, lzr: 1 });
                    coords.push({ nx: lastX, ny: OFFSET - y, lzr: 0 });
                }
            }
            return coords;
        }
