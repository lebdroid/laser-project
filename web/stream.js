        const CHUNK_SIZE = 500;
        const ACK_TIMEOUT_MS = 2000;
        let ackTimer = null;
        let lastChunkSent = null;  // the ArrayBuffer sent, for retry

        function clearAckTimer() {
            if (ackTimer) { clearTimeout(ackTimer); ackTimer = null; }
        }

        function startAckTimer() {
            clearAckTimer();
            ackTimer = setTimeout(() => {
                if (uploadPhase !== 'uploading' || !isStreaming) return;
                if (streamIndex >= uploadTotal) {
                    // Last chunk was sent but ACK never arrived. The device
                    // should have processed it by now — send GO to start
                    // drawing. If the device isn't READY yet (rare), GO is
                    // ignored and we'll retry once more below.
                    console.log("Last ACK lost, sending GO anyway");
                    ws.send("GO");
                    uploadPhase = 'drawing';
                    document.getElementById('btnSend').innerText = "DRAWING...";
                    document.getElementById('statusMsg').innerText = "Drawing… 0%";
                    // Safety net: if GO was ignored (device not READY), retry
                    // once more after a short delay.
                    setTimeout(() => {
                        if (uploadPhase === 'drawing') {
                            console.log("Retrying GO");
                            if (ws && ws.readyState === WebSocket.OPEN) ws.send("GO");
                        }
                    }, 1000);
                    return;
                }
                console.warn(`ACK timeout, resending chunk from index ${streamIndex}`);
                if (lastChunkSent !== null && ws && ws.readyState === WebSocket.OPEN) {
                    ws.send(lastChunkSent);
                    startAckTimer();  // re-arm for the retry
                }
            }, ACK_TIMEOUT_MS);
        }

        function startUpload() {
            // Called after jobStream is built. Sends BEGIN|total; the ACK-driven
            // loop in protocol.js handles sending chunks and GO.
            if (!ws || ws.readyState !== WebSocket.OPEN) return alert("WebSocket not connected!");
            if (!jobStream || jobStream.length === 0) return alert("No job stream built.");
            uploadTotal = jobStream.length;
            streamIndex = 0;
            isStreaming = true;
            uploadPhase = 'uploading';
            document.getElementById('btnRepeat').style.display = 'none';
            document.getElementById('btnSend').innerText = "UPLOADING...";
            document.getElementById('statusMsg').innerText = `Uploading… 0% (0/${uploadTotal})`;
            ws.send("CLEAR");
            ws.send(`BEGIN|${uploadTotal}`);
            // Device replies ACK|0 -> protocol.js sends first chunk from seq 0.
            // Start retry timer in case ACK|0 is lost
            startAckTimer();
        }

        function convertFreehandToTextStream() {
            if (drawHistory.length === 0) return alert("Nothing drawn yet!");

            let originalCoords = drawHistory.map(cmd => {
                let parts = cmd.split(' ');
                let isG0 = parts[0] === 'G0';
                let xVal = 0, yVal = 0;
                parts.forEach(p => {
                    if (p.startsWith('X')) xVal = parseInt(p.substring(1));
                    if (p.startsWith('Y')) yVal = parseInt(p.substring(1));
                });
                return { x: xVal, y: yVal, lzr: isG0 ? 0 : 1 };
            });

            let coordsA = [...originalCoords];

            // FIX APPLIED: Look back one point so Turret B doesn't drag laser lines while reversing
            // let coordsB = [...originalCoords].reverse();
            let coordsB = [...originalCoords]

            jobStream = buildDualStream(coordsA, coordsB);
            startUpload();
        }

        function startStreamJob() {
            if (!ws || ws.readyState !== WebSocket.OPEN) return alert("WebSocket not connected!");

            // ---- FREE DRAW ----
            if (currentMode === 'draw') {
                if (drawHistory.length === 0) return alert("Nothing drawn yet!");
                convertFreehandToTextStream();   // This already sets jobStream + starts upload
                return;
            }

            // ---- GENERATIVE / SVG ----
            if (currentMode === 'generative' || currentMode === 'svg') {
                if (!jobStream || jobStream.length === 0) return alert("Generate the toolpath first!");
                startUpload();
                return;
            }

            // ---- TEXT / IMAGE (raster) ----
            // If jobStream is already populated (e.g. from a loaded .laserjob
            // file), use it directly instead of rebuilding from the current
            // input. This prevents a loaded job from being overwritten by the
            // default text/image rasterizer.
            if (jobStream && jobStream.length > 0) {
                startUpload();
                return;
            }

            try {
                let coordsA = generateCoords(false);   // top-to-bottom
                let coordsB = generateCoords(true);    // bottom-to-top

                if (!coordsA.length || !coordsB.length) {
                    alert("No coordinates generated. Check your input.");
                    return;
                }

                // Convert {nx,ny,lzr} → {x,y,lzr} for buildDualStream
                coordsA = coordsA.map(p => ({ x: p.nx, y: p.ny, lzr: p.lzr }));
                coordsB = coordsB.map(p => ({ x: p.nx, y: p.ny, lzr: p.lzr }));

                // Build the coordinated dual stream (handles simultaneous / delay)
                jobStream = buildDualStream(coordsA, coordsB);
                startUpload();
            } catch (e) {
                console.error("Error in startStreamJob:", e);
                alert("Stream job failed. See console.");
            }
        }

        function sendNextChunk() {
            // Sends one CHUNK_SIZE-move binary chunk starting at streamIndex.
            // Called by protocol.js on ACK|<next_expected>. Binary format:
            //   byte 0: version 0x01
            //   uint32 LE: starting seq
            //   uint16 LE: move count N
            //   N x 9 bytes: int16 ax, int16 ay, int16 bx, int16 by, byte lasers
            // ws.send(ArrayBuffer) transmits as a WS binary frame (opcode 0x2).
            if (!isStreaming || uploadPhase !== 'uploading') return;

            const startIdx = streamIndex;
            let count = 0;
            for (let i = 0; i < CHUNK_SIZE && streamIndex < uploadTotal; i++, streamIndex++) {
                count++;
            }

            if (count > 0) {
                // Parse the S|i|ax,ay,al|bx,by,bl text lines from jobStream
                // and pack into binary. Each move is 9 bytes + 7 byte header.
                const buf = new ArrayBuffer(7 + count * 9);
                const dv = new DataView(buf);
                dv.setUint8(0, 0x01);              // version
                dv.setUint32(1, startIdx, true);   // starting seq (LE)
                dv.setUint16(5, count, true);      // move count (LE)

                for (let i = 0; i < count; i++) {
                    const line = jobStream[startIdx + i];
                    // Parse S|seq|ax,ay,al|bx,by,bl
                    const parts = line.split('|');
                    const a = parts[2].split(',');
                    const b = parts[3].split(',');
                    const ax = parseInt(a[0]), ay = parseInt(a[1]), al = parseInt(a[2]);
                    const bx = parseInt(b[0]), by = parseInt(b[1]), bl = parseInt(b[2]);
                    const off = 7 + i * 9;
                    dv.setInt16(off, ax, true);       // ax (LE)
                    dv.setInt16(off + 2, ay, true);   // ay (LE)
                    dv.setInt16(off + 4, bx, true);   // bx (LE)
                    dv.setInt16(off + 6, by, true);   // by (LE)
                    dv.setUint8(off + 8, (al & 1) | ((bl & 1) << 1));  // lasers packed
                }

                lastChunkSent = buf;
                ws.send(buf);
                let pct = Math.round((streamIndex / uploadTotal) * 100);
                document.getElementById('statusMsg').innerText = `Uploading… ${pct}% (${streamIndex}/${uploadTotal})`;
                startAckTimer();
            }
        }

        function stopStream() {
            isStreaming = false; jobStream = [];
            uploadPhase = null; uploadTotal = 0;
            if (ws && ws.readyState === WebSocket.OPEN) ws.send("CLEAR");
            document.getElementById('btnSend').innerText = "STREAM JOB";
            document.getElementById('statusMsg').innerText = "STOPPED.";
            document.getElementById('btnRepeat').style.display = 'none';
        }

        document.getElementById('dualMode').addEventListener('change', function () {
            document.getElementById('delaySettings').style.display = this.value === 'delay' ? 'block' : 'none';
        });

        function buildDualStream(coordArrayA, coordArrayB) {
            const mode = document.getElementById('dualMode').value;
            const total = Math.max(coordArrayA.length, coordArrayB.length);

            // Pad arrays to the same length with laser‑off rests at their final position
            const padA = (arr, len) => {
                const last = arr.length > 0 ? arr[arr.length - 1] : { x: 0, y: 0, lzr: 0 };
                while (arr.length < len) arr.push({ x: last.x, y: last.y, lzr: 0 });
            };
            padA(coordArrayA, total);
            padA(coordArrayB, total);

            if (mode === 'delay') {
                const delaySteps = parseInt(document.getElementById('delaySteps').value) || 200;
                // Insert delay at the beginning of B's path: hold at (0,0) laser off
                const holdPoint = { x: 0, y: 0, lzr: 0 };
                for (let i = 0; i < delaySteps; i++) {
                    coordArrayB.unshift(holdPoint);   // insert at front
                }
                // Extend A's end with its last position (laser off) so lengths match
                const lastA = coordArrayA.length > 0 ? coordArrayA[coordArrayA.length - 1] : { x: 0, y: 0, lzr: 0 };
                while (coordArrayA.length < coordArrayB.length) {
                    coordArrayA.push({ x: lastA.x, y: lastA.y, lzr: 0 });
                }
            }

            // Build the stream
            const stream = [];
            const len = Math.max(coordArrayA.length, coordArrayB.length);
            for (let i = 0; i < len; i++) {
                const A = coordArrayA[i] || { x: 0, y: 0, lzr: 0 };
                const B = coordArrayB[i] || { x: 0, y: 0, lzr: 0 };
                stream.push(`S|${i}|${A.x},${A.y},${A.lzr}|${B.x},${B.y},${B.lzr}`);
            }
            // Final parking
            const lastA = coordArrayA[len - 1] || { x: 0, y: 0, lzr: 0 };
            const lastB = coordArrayB[len - 1] || { x: 0, y: 0, lzr: 0 };
            stream.push(`S|${len}|${lastA.x},${lastA.y},0|${lastB.x},${lastB.y},0`);
            stream.push(`S|${len + 1}|0,0,0|0,0,0`);

            return stream;
        }

        // ===== Save / Load =====

        function saveJob() {
            if (!jobStream || jobStream.length === 0) return alert("No job stream built. Prepare a job first.");
            const payload = {
                version: 1,
                mode: currentMode,
                canvasW: CANVAS_W,
                canvasH: CANVAS_H,
                dither: (document.getElementById('ditherMode') || {}).value || 'threshold',
                bias: parseInt((document.getElementById('thresholdI') || {}).value || 128),
                invert: (document.getElementById('invertOutputI') || {}).checked || false,
                jobStream: jobStream
            };
            const json = JSON.stringify(payload);
            // Use a data: URI instead of a blob: URL. Chrome marks blob:
            // downloads from HTTP pages as "insecure" and blocks them,
            // leaving a .crdownload temp file. A data: URI with the MIME type
            // and a download attribute is treated as a same-origin download
            // and goes through without the insecure-content warning.
            const dataUri = 'data:application/json;charset=utf-8,' + encodeURIComponent(json);
            const a = document.createElement('a');
            a.href = dataUri;
            const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
            a.download = `laser-job-${ts}.laserjob`;
            a.style.display = 'none';
            document.body.appendChild(a);
            a.click();
            setTimeout(() => document.body.removeChild(a), 100);
            document.getElementById('statusMsg').innerText = `Saved ${jobStream.length} moves`;
        }

        function loadJob(file) {
            if (!file) return;
            const r = new FileReader();
            r.onload = function (e) {
                try {
                    const payload = JSON.parse(e.target.result);
                    if (!payload.jobStream || !Array.isArray(payload.jobStream)) throw new Error('Invalid format');
                    jobStream = payload.jobStream;
                    if (payload.canvasW && payload.canvasH) {
                        const wIn = document.getElementById('canvasWidthInput');
                        const hIn = document.getElementById('canvasHeightInput');
                        if (wIn) { wIn.value = payload.canvasW; wIn.dispatchEvent(new Event('input')); }
                        if (hIn) { hIn.value = payload.canvasH; hIn.dispatchEvent(new Event('input')); }
                    }
                    if (payload.dither) {
                        const dEl = document.getElementById('ditherMode');
                        if (dEl) dEl.value = payload.dither;
                    }
                    if (payload.bias !== undefined) {
                        const tEl = document.getElementById('thresholdI');
                        if (tEl) tEl.value = payload.bias;
                    }
                    if (payload.invert !== undefined) {
                        const iEl = document.getElementById('invertOutputI');
                        if (iEl) iEl.checked = payload.invert;
                    }
                    previewLoadedJob();
                    document.getElementById('statusMsg').innerText = `Loaded ${jobStream.length} moves — press STREAM JOB`;
                    document.getElementById('statusMsg').style.color = "#0f0";
                } catch (err) {
                    alert('Failed to load job: ' + err.message);
                }
            };
            r.readAsText(file);
            document.getElementById('jobFileInput').value = '';
        }

        // Parse the jobStream (S|seq|ax,ay,al|bx,by,bl text lines) back into
        // turret A coords and draw the preview. Used by loadJob so the
        // visualizer shows what will be streamed.
        function previewLoadedJob() {
            if (!jobStream || jobStream.length === 0) return;
            let coords = [];
            for (let i = 0; i < jobStream.length; i++) {
                let line = jobStream[i];
                if (!line.startsWith("S|")) continue;
                let parts = line.split('|');
                if (parts.length < 4) continue;
                let a = parts[2].split(',');
                let ax = parseInt(a[0]), ay = parseInt(a[1]), al = parseInt(a[2]);
                coords.push({ x: ax, y: ay, lzr: al });
            }
            if (coords.length > 0) drawVectorPreview(coords);
        }
