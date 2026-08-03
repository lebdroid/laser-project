        // --- Core Application Logic ---
        let CANVAS_W = 261, CANVAS_H = 261;
        let OFFSET_X = Math.floor(CANVAS_W / 2);
        let OFFSET_Y = Math.floor(CANVAS_H / 2);

        const sourceCanvas = document.getElementById('sourceCanvas'); const sourceCtx = sourceCanvas.getContext('2d');
        const previewCanvas = document.getElementById('previewCanvas'); const previewCtx = previewCanvas.getContext('2d');

        sourceCanvas.width = CANVAS_W; sourceCanvas.height = CANVAS_H;
        previewCanvas.width = CANVAS_W; previewCanvas.height = CANVAS_H;

        let currentMode = 'text', currentImage = null;
        let contentOffsetX = 0, contentOffsetY = 0;
        let isDragging = false, dragStartX = 0, dragStartY = 0;
        let drawHistory = [], isPenDown = false, isFirstPoint = false;
        let lastX = -999, lastY = -999, calX = 0, calY = 0;

        function resizeCanvases() {
            sourceCanvas.width = CANVAS_W; sourceCanvas.height = CANVAS_H;
            previewCanvas.width = CANVAS_W; previewCanvas.height = CANVAS_H;
        }

        document.getElementById('canvasWidthInput').addEventListener('input', (e) => {
            loadedJobActive = false;
            document.getElementById('canvasWidthVal').innerText = e.target.value;
            CANVAS_W = parseInt(e.target.value);
            OFFSET_X = Math.floor(CANVAS_W / 2);
            resizeCanvases();
            resetPosition();
            if (typeof sendCanvasSize === 'function') sendCanvasSize();
        });

        document.getElementById('canvasHeightInput').addEventListener('input', (e) => {
            loadedJobActive = false;
            document.getElementById('canvasHeightVal').innerText = e.target.value;
            CANVAS_H = parseInt(e.target.value);
            OFFSET_Y = Math.floor(CANVAS_H / 2);
            resizeCanvases();
            resetPosition();
            if (typeof sendCanvasSize === 'function') sendCanvasSize();
        });

        const triggers = ['textInput', 'fontSize', 'thresholdT', 'invertOutputT', 'zoom', 'thresholdI', 'invertOutputI', 'ditherMode'];
        triggers.forEach(id => {
            const el = document.getElementById(id);
            if (el) el.addEventListener('input', (e) => {
                loadedJobActive = false;
                if (document.getElementById(id.replace('T', '').replace('I', '') + 'Val')) {
                    document.getElementById(id.replace('T', '').replace('I', '') + 'Val').innerText = e.target.value;
                }
                processSource();
            });
        });

        // When the dither mode changes, repurpose the slider's label between
        // "Threshold" (hard cutoff, current behavior) and "Brightness" (the
        // slider becomes a brightness bias for the dithering modes). Same
        // slider, same range 1..255 — just a different semantic.
        const ditherSel = document.getElementById('ditherMode');
        if (ditherSel) ditherSel.addEventListener('change', () => {
            const lbl = document.getElementById('threshLabelI');
            if (lbl) {
                const v = ditherSel.value;
                lbl.innerHTML = (v === 'threshold')
                    ? 'Threshold: <span id="threshValI">128</span>'
                    : 'Brightness: <span id="threshValI">128</span>';
            }
            processSource();
        });

        document.getElementById('imageLoader').addEventListener('change', function (e) {
            loadedJobActive = false;
            const r = new FileReader();
            r.onload = function (event) {
                const img = new Image();
                img.onload = function () { currentImage = img; resetPosition(); }
                img.src = event.target.result;
            }
            if (e.target.files[0]) r.readAsDataURL(e.target.files[0]);
        });

        function toggleInputMode() {
            loadedJobActive = false;
            currentMode = document.getElementById('inputType').value;
            document.getElementById('textMode').style.display = currentMode === 'text' ? 'block' : 'none';
            document.getElementById('imageMode').style.display = currentMode === 'image' ? 'block' : 'none';
            document.getElementById('drawMode').style.display = currentMode === 'draw' ? 'block' : 'none';
            document.getElementById('calibrateMode').style.display = currentMode === 'calibrate' ? 'block' : 'none';
            const cws = document.getElementById('calibWizardSection');
            if (cws) cws.style.display = currentMode === 'calibrate' ? 'block' : 'none';
            document.getElementById('generativeMode').style.display = currentMode === 'generative' ? 'block' : 'none';
            document.getElementById('svgMode').style.display = currentMode === 'svg' ? 'block' : 'none';

            previewCanvas.style.cursor = (currentMode === 'draw' || currentMode === 'calibrate') ? 'crosshair' : 'grab';
            if (currentMode === 'draw') processSource();
            else if (currentMode === 'calibrate') { calX = OFFSET_X; calY = OFFSET_Y; drawCalibrationCrosshair(calX, calY); }
            else if (currentMode === 'generative' && jobStream.length > 0) {
                // Regenerate preview from existing stream? Actually we'll just show the last generated coords.
                // But we can call drawVectorPreview with the originalCoords stored last time.
                // To keep it simple, we'll skip auto-preview here; user will see it after pressing PREPARE.
            }
            else if (currentMode === 'svg' && jobStream.length > 0) {
                // Same: preview was drawn when SVG was parsed.
            }
            else resetPosition();
        }

        function resetPosition() { contentOffsetX = 0; contentOffsetY = 0; processSource(); }

        function drawVectorPreview(coordArray) {
            const ctx = previewCtx;
            ctx.fillStyle = "#111";
            ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);

            // Centre crosshair
            ctx.strokeStyle = "#050";
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(OFFSET_X, 0); ctx.lineTo(OFFSET_X, CANVAS_H);
            ctx.moveTo(0, OFFSET_Y); ctx.lineTo(CANVAS_W, OFFSET_Y);
            ctx.stroke();

            if (!coordArray || coordArray.length === 0) return;

            function toCanvas(pt) {
                return { px: pt.x + OFFSET_X, py: OFFSET_Y - pt.y };
            }

            // DRAW LOGIC:
            // We check the NEXT point's laser state. If next.lzr === 1, it means 
            // the laser should be ON while traveling from curr to next.
            for (let i = 0; i < coordArray.length - 1; i++) {
                const curr = coordArray[i];
                const next = coordArray[i + 1];

                // --- THIS IS THE FIXED LINE ---
                if (next.lzr !== 1) continue;

                const p1 = toCanvas(curr);
                const p2 = toCanvas(next);
                ctx.beginPath();
                ctx.strokeStyle = "#0f0";
                ctx.lineWidth = 1.5;
                ctx.moveTo(p1.px, p1.py);
                ctx.lineTo(p2.px, p2.py);
                ctx.stroke();
            }

            // Mark start (yellow) and end (red)
            if (coordArray.length > 0) {
                let start = toCanvas(coordArray[0]);
                let end = toCanvas(coordArray[coordArray.length - 1]);

                ctx.fillStyle = "#ff0";
                ctx.beginPath();
                ctx.arc(start.px, start.py, 4, 0, 2 * Math.PI);
                ctx.fill();

                ctx.fillStyle = "#f00";
                ctx.beginPath();
                ctx.arc(end.px, end.py, 4, 0, 2 * Math.PI);
                ctx.fill();
            }
        }

        previewCanvas.addEventListener('mousedown', (e) => {
            if (currentMode === 'draw') { isPenDown = true; isFirstPoint = true; executeDraw(e); }
            else if (currentMode === 'calibrate') { executeCalibrate(e); }
            else { isDragging = true; dragStartX = e.clientX; dragStartY = e.clientY; }
        });

        previewCanvas.addEventListener('mousemove', (e) => {
            if (currentMode === 'draw') { if (isPenDown) executeDraw(e); }
            else if (isDragging) {
                const rect = previewCanvas.getBoundingClientRect();
                contentOffsetX += ((e.clientX - dragStartX) * (CANVAS_W / rect.width));
                contentOffsetY += ((e.clientY - dragStartY) * (CANVAS_H / rect.height));
                dragStartX = e.clientX; dragStartY = e.clientY;
                processSource();
            }
        });

        previewCanvas.addEventListener('mouseup', () => { isDragging = false; isPenDown = false; });
        previewCanvas.addEventListener('mouseleave', () => { isDragging = false; isPenDown = false; });

        window.addEventListener('keydown', function (e) {
            if (currentMode !== 'calibrate') return;
            const step = 5;
            switch (e.key) {
                case 'ArrowUp': calY = Math.max(0, calY - step); break;
                case 'ArrowDown': calY = Math.min(CANVAS_H - 1, calY + step); break;
                case 'ArrowLeft': calX = Math.max(0, calX - step); break;
                case 'ArrowRight': calX = Math.min(CANVAS_W - 1, calX + step); break;
                default: return;
            }
            e.preventDefault();
            drawCalibrationCrosshair(calX, calY);
            sendJogFromCrosshair();
        });

        function executeCalibrate(e) {
            const rect = previewCanvas.getBoundingClientRect();
            let px = Math.floor((e.clientX - rect.left) * (CANVAS_W / rect.width));
            let py = Math.floor((e.clientY - rect.top) * (CANVAS_H / rect.height));
            if (px < 0 || py < 0 || px >= CANVAS_W || py >= CANVAS_H) return;
            calX = px; calY = py; drawCalibrationCrosshair(calX, calY); sendJogFromCrosshair();
        }

        function drawCalibrationCrosshair(x, y) {
            previewCtx.fillStyle = "#111"; previewCtx.fillRect(0, 0, CANVAS_W, CANVAS_H);
            previewCtx.strokeStyle = "#050"; previewCtx.lineWidth = 1;
            previewCtx.beginPath(); previewCtx.moveTo(OFFSET_X, 0); previewCtx.lineTo(OFFSET_X, CANVAS_H); previewCtx.stroke();
            previewCtx.beginPath(); previewCtx.moveTo(0, OFFSET_Y); previewCtx.lineTo(CANVAS_W, OFFSET_Y); previewCtx.stroke();

            previewCtx.strokeStyle = "#f00"; previewCtx.lineWidth = 2;
            previewCtx.beginPath(); previewCtx.arc(x, y, 6, 0, Math.PI * 2); previewCtx.stroke();
            previewCtx.beginPath(); previewCtx.moveTo(x - 10, y); previewCtx.lineTo(x + 10, y); previewCtx.stroke();
            previewCtx.beginPath(); previewCtx.moveTo(x, y - 10); previewCtx.lineTo(x, y + 10); previewCtx.stroke();
        }

        function sendJogFromCrosshair() { sendFast(`G0 X${calX - OFFSET_X} Y${OFFSET_Y - calY}`); }
        function goHome() { sendFast('G0 X0 Y0'); calX = OFFSET_X; calY = OFFSET_Y; if (currentMode === 'calibrate') { drawCalibrationCrosshair(calX, calY); } }

        function executeDraw(e) {
            const rect = previewCanvas.getBoundingClientRect();
            let px = Math.floor((e.clientX - rect.left) * (CANVAS_W / rect.width));
            let py = Math.floor((e.clientY - rect.top) * (CANVAS_H / rect.height));
            if (px < 0 || py < 0 || px >= CANVAS_W || py >= CANVAS_H) return;

            let X = px - OFFSET_X; let Y = OFFSET_Y - py;
            if (!isFirstPoint && Math.hypot(X - lastX, Y - lastY) < 3) return;

            if (isFirstPoint) { previewCtx.fillStyle = "#0f0"; previewCtx.fillRect(px, py, 2, 2); }
            else { previewCtx.beginPath(); previewCtx.strokeStyle = "#0f0"; previewCtx.lineWidth = 2; previewCtx.moveTo(lastCanvasX, lastCanvasY); previewCtx.lineTo(px, py); previewCtx.stroke(); }

            lastX = X; lastY = Y; lastCanvasX = px; lastCanvasY = py;
            let cmd = isFirstPoint ? `G0 X${X} Y${Y}` : `G1 X${X} Y${Y}`;
            isFirstPoint = false; drawHistory.push(cmd);
            if (drawHistory.length > 0) document.getElementById('gcodeOutput').value = drawHistory.join("\n");
        }

        function clearGrid() {
            loadedJobActive = false;
            previewCtx.fillStyle = "#000"; previewCtx.fillRect(0, 0, CANVAS_W, CANVAS_H);
            drawHistory = [];
            jobStream = [];
            document.getElementById('gcodeOutput').value = "";
            const el = document.getElementById('statusMsg');
            if (el) { el.innerText = "Canvas cleared."; el.style.color = "#0f0"; }
        }