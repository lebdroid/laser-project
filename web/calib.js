// ===== Calibration Wizard (empirical 5-point piecewise-linear map) =====
        // New device-side map: Home (center) + 4 physical corners per turret.
        // While RAW mode is on, manual jog (M| G0) bypasses the live map so we
        // measure raw step offsets; drawing/streaming is always mapped.

        function sendCanvasSize() {
            if (ws && ws.readyState === WebSocket.OPEN) {
                ws.send(`SETCANVAS|${CANVAS_W}|${CANVAS_H}`);
            }
        }

        function calibSetRaw(on) {
            if (ws && ws.readyState === WebSocket.OPEN) ws.send(`RAW|${on ? 1 : 0}`);
        }

        function calibSetStatus(msg, color) {
            const el = document.getElementById('calibStatus');
            if (el) {
                el.innerText = msg;
                el.style.color = color || '#0f0';
            }
        }

        function calibBegin() {
            calibSetRaw(true);
            calibSetStatus('RAW mode ON — manual jog bypasses the map. Home both turrets first.', '#ff0');
        }

        function calibHome() {
            calibSetRaw(true);
            const target = (document.getElementById('manualTarget') || {}).value || 'BOTH';
            if (ws && ws.readyState === WebSocket.OPEN) ws.send(`M|${target}:HOME`);
            const label = target === 'A' ? 'Turret A' : (target === 'B' ? 'Turret B' : 'Both turrets');
            calibSetStatus(`HOME done — ${label} zeroed at the center anchor. Jog to TR corner next.`, '#0f0');
        }

        function calibSave(corner, turret) {
            if (ws && ws.readyState !== WebSocket.OPEN) {
                calibSetStatus('Not connected to device.', 'red');
                return;
            }
            ws.send(`SETCAL|${turret}|${corner}`);
            calibSetStatus(`Saved ${corner} — Turret ${turret}. Jog the other turret to the same dot next.`, '#0f0');
        }

        function calibDone() {
            calibSetRaw(false);
            sendCanvasSize();
            calibSetStatus('RAW off. Corner map applied; job coordinates now go through the map.', '#0f0');
        }

        // Update the "saved offsets" readouts from a CFG json payload.
        function renderCalibCfg(cfg) {
            ['A', 'B'].forEach(function (t) {
                ['tr', 'tl', 'bl', 'br'].forEach(function (c) {
                    const el = document.getElementById(`calib_shown_${t}_${c}`);
                    if (!el) return;
                    let v = cfg[t] && cfg[t].corners && cfg[t].corners[c];
                    el.innerText = v ? `${v[0]}, ${v[1]}` : '—';
                });
            });
        }

        // Verify the map: both turrets draw the SAME pattern (identical paths)
        // so beam coincidence at every stroke is plainly visible.
        function calibTestJob() {
            calibSetRaw(false);
            const OX = OFFSET_X, OY = OFFSET_Y;
            const coords = [];
            const seg = (x0, y0, x1, y1) => {
                const n = Math.max(1, Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0)));
                for (let i = 0; i <= n; i++) {
                    const t = i / n;
                    coords.push({
                        x: Math.round(x0 + (x1 - x0) * t),
                        y: Math.round(y0 + (y1 - y0) * t),
                        lzr: i === 0 ? 0 : 1
                    });
                }
            };
            // border box
            seg(OX, OY, -OX, OY);
            seg(-OX, OY, -OX, -OY);
            seg(-OX, -OY, OX, -OY);
            seg(OX, -OY, OX, OY);
            // diagonals
            seg(OX, OY, -OX, -OY);
            seg(-OX, OY, OX, -OY);
            // center cross
            seg(0, OY, 0, -OY);
            seg(-OX, 0, OX, 0);

            if (!coords.length) return;
            jobStream = buildDualStream(coords, coords.slice());
            drawVectorPreview(coords);
            startUpload();
            calibSetStatus('Calibration test uploaded — A and B should coincide on every stroke.', '#0f0');
        }