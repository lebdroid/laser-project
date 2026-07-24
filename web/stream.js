        const CHUNK_SIZE = 100;
        const ACK_TIMEOUT_MS = 2000;
        let ackTimer = null;
        let lastChunkSent = null;  // the raw string sent, for retry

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
            console.log(`startUpload: total=${uploadTotal}, first line: ${jobStream[0]}, last line: ${jobStream[uploadTotal-1]}`);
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
            // Sends one CHUNK_SIZE-line chunk starting at streamIndex. Called by
            // protocol.js on ACK|<next_expected>. The device ACKs after each
            // chunk; when streamIndex reaches uploadTotal, protocol.js sends GO.
            if (!isStreaming || uploadPhase !== 'uploading') return;

            let chunk = [];
            const startIdx = streamIndex;
            for (let i = 0; i < CHUNK_SIZE && streamIndex < uploadTotal; i++, streamIndex++) {
                chunk.push(jobStream[streamIndex]);
            }

            if (chunk.length > 0) {
                lastChunkSent = chunk.join('\n');
                console.log(`Sending chunk [${startIdx} → ${streamIndex - 1}] (${chunk.length} lines)`);
                ws.send(lastChunkSent);
                let pct = Math.round((streamIndex / uploadTotal) * 100);
                document.getElementById('statusMsg').innerText = `Uploading… ${pct}% (${streamIndex}/${uploadTotal})`;
                startAckTimer();  // re-arm: if no ACK within timeout, resend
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
