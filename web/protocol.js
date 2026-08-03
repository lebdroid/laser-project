        // --- WebSocket & Device Control ---
        let ws, jobStream = [], streamIndex = 0, isStreaming = false;
        let uploadTotal = 0, uploadPhase = null;  // null | 'uploading' | 'drawing'

        function setStatus(msg, color) {
            const el = document.getElementById('statusMsg');
            if (!el) return;
            el.innerText = msg;
            el.style.color = color || '#0f0';
        }

        function connectWS() {
            ws = new WebSocket(`ws://${window.location.host}`);
            ws.onopen = () => {
                ws.binaryType = "arraybuffer";
                setStatus("WS Connected. Ready.");
                // Request current config from ESP32 memory to populate UI
                ws.send("GET_CFG");
                // Resend LED settings so the device matches the UI after reconnect
                sendLedSettings();
                // Sync current canvas half-extents so the calibration map
                // normalizes against the size the UI is actually using.
                sendCanvasSize();
            };
            ws.onclose = () => {
                clearAckTimer();
                isStreaming = false;
                uploadPhase = null;
                streamIndex = 0;
                document.getElementById('btnSend').innerText = "STREAM JOB";
                setStatus("WS Disconnected. Reconnecting...", "red");
                document.getElementById('btnRepeat').style.display = 'none';
                setTimeout(connectWS, 2000);
            };
            ws.onmessage = (e) => {
                const data = e.data;
                if (typeof data !== 'string') return;

                // ===== ACK|<next_expected> : job upload flow control =====
                // Device confirmed receipt up to (next_expected - 1) and wants
                // the chunk starting at next_expected. Drive the upload loop.
                // Ignore ACK|-1: that's the CLEAR reply, not an upload ACK.
                if (data.startsWith("ACK|") && uploadPhase === 'uploading') {
                    let nextExpected = parseInt(data.split("|")[1]);
                    console.log(`ACK|${nextExpected}, streamIndex was ${streamIndex}, uploadTotal=${uploadTotal}`);
                    if (nextExpected < 0) return;  // CLEAR's ACK|-1, not ours
                    clearAckTimer();
                    streamIndex = nextExpected;
                    if (streamIndex >= uploadTotal) {
                        // All uploaded — tell device to start drawing.
                        console.log("Upload complete, sending GO");
                        ws.send("GO");
                        uploadPhase = 'drawing';
                        document.getElementById('btnSend').innerText = "DRAWING...";
                        setStatus("Drawing… 0%");
                    } else {
                        sendNextChunk();
                    }
                    return;
                }

                // ===== NACK|<expected> : gap detected, backtrack =====
                if (data.startsWith("NACK|") && uploadPhase === 'uploading') {
                    let expected = parseInt(data.split("|")[1]);
                    console.warn(`NACK: backtracking to ${expected}`);
                    clearAckTimer();
                    streamIndex = expected;
                    sendNextChunk();
                    return;
                }

                // ===== STAT|<state>|<n>|<total> : progress / completion =====
                if (data.startsWith("STAT|")) {
                    let parts = data.split("|");
                    if (parts[1] === "ERROR") {
                        setStatus("Device error: " + (parts[2] || "unknown"), "red");
                        isStreaming = false; uploadPhase = null;
                        document.getElementById('btnSend').innerText = "STREAM JOB";
                        return;
                    }
                    let n = parseInt(parts[2]), total = parseInt(parts[3]);
                    let pct = total > 0 ? Math.round((n / total) * 100) : 0;
                    if (parts[1] === "RUNNING" || parts[1] === "DONE") {
                        setStatus(`Drawing… ${pct}% (${n}/${total})`);
                        if (parts[1] === "DONE") {
                            isStreaming = false; uploadPhase = null;
                            document.getElementById('btnSend').innerText = "STREAM JOB";
                            setStatus("Job Complete.");
                            document.getElementById('btnRepeat').style.display = '';
                        }
                    } else if (parts[1] === "LOADING") {
                        setStatus(`Uploading… ${pct}% (${n}/${total})`);
                    }
                    return;
                }

                // ===== Config from ESP32 =====
                if (data.startsWith("CFG|")) {
                    try {
                        const config = JSON.parse(data.substring(4));
                        // Refresh the calibration wizard saved-offset readouts.
                        if (typeof renderCalibCfg === 'function') renderCalibCfg(config);
                    } catch (err) {
                        console.error("Failed to parse CFG:", err);
                    }
                    return;
                }
            };
        }
        connectWS();

        async function sendFast(cmd) { document.getElementById('manualGcode').value = cmd; await submitManual(); }
        async function submitManual() {
            const target = document.getElementById('manualTarget').value;
            const gcode = document.getElementById('manualGcode').value;
            if (!gcode.trim()) return;
            if (ws && ws.readyState === WebSocket.OPEN) ws.send(`M|${target}:${gcode}`);
        }

        document.getElementById('speedInput').addEventListener('input', (e) => {
            document.getElementById('speedVal').innerText = e.target.value;
            if (ws && ws.readyState === WebSocket.OPEN) ws.send(`V|${e.target.value}`);
        });

        function repeatJob() {
            if (!ws || ws.readyState !== WebSocket.OPEN) return;
            isStreaming = true;
            uploadPhase = 'drawing';
            document.getElementById('btnRepeat').style.display = 'none';
            document.getElementById('btnSend').innerText = "DRAWING...";
            setStatus("Repeating last job… 0%");
            ws.send("REPEAT");
        }

        function sendLedSettings() {
            if (!ws || ws.readyState !== WebSocket.OPEN) return;
            const mode = document.getElementById('ledMode').value;
            const bright = parseInt(document.getElementById('ledBrightness').value);
            ws.send(`LED|${mode}|${bright}`);
        }
