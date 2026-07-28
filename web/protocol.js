        // --- WebSocket & Device Control ---
        let ws, jobStream = [], streamIndex = 0, isStreaming = false;
        let uploadTotal = 0, uploadPhase = null;  // null | 'uploading' | 'drawing'

        function connectWS() {
            ws = new WebSocket(`ws://${window.location.host}`);
            ws.onopen = () => {
                ws.binaryType = "arraybuffer";
                document.getElementById('statusMsg').innerText = "WS Connected. Ready.";
                document.getElementById('statusMsg').style.color = "#0f0";
                // Request current config from ESP32 memory to populate UI
                ws.send("GET_CFG");
                // Resend LED settings so the device matches the UI after reconnect
                sendLedSettings();
            };
            ws.onclose = () => {
                clearAckTimer();
                isStreaming = false;
                uploadPhase = null;
                streamIndex = 0;
                document.getElementById('btnSend').innerText = "STREAM JOB";
                document.getElementById('statusMsg').innerText = "WS Disconnected. Reconnecting...";
                document.getElementById('statusMsg').style.color = "red";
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
                        document.getElementById('statusMsg').innerText = "Drawing… 0%";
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
                        document.getElementById('statusMsg').innerText = "Device error: " + (parts[2] || "unknown");
                        document.getElementById('statusMsg').style.color = "red";
                        isStreaming = false; uploadPhase = null;
                        document.getElementById('btnSend').innerText = "STREAM JOB";
                        return;
                    }
                    let n = parseInt(parts[2]), total = parseInt(parts[3]);
                    let pct = total > 0 ? Math.round((n / total) * 100) : 0;
                    if (parts[1] === "RUNNING" || parts[1] === "DONE") {
                        document.getElementById('statusMsg').innerText = `Drawing… ${pct}% (${n}/${total})`;
                        if (parts[1] === "DONE") {
                            isStreaming = false; uploadPhase = null;
                            document.getElementById('btnSend').innerText = "STREAM JOB";
                            document.getElementById('statusMsg').innerText = "Job Complete.";
                            document.getElementById('btnRepeat').style.display = '';
                        }
                    } else if (parts[1] === "LOADING") {
                        document.getElementById('statusMsg').innerText = `Uploading… ${pct}% (${n}/${total})`;
                    }
                    return;
                }

                // ===== Legacy ACK|<seq> (non-upload backpressure from device) =====
                if (data.startsWith("ACK|")) {
                    // Not in upload phase — old-style "ready for more" signal.
                    if (isStreaming) sendNextChunk();
                    return;
                }

                // ===== Config from ESP32 =====
                if (data.startsWith("CFG|")) {
                    try {
                        const config = JSON.parse(data.substring(4));
                        ['A', 'B'].forEach(t => {
                            ['up', 'down', 'right', 'left', 'scale_x_pos', 'scale_x_neg', 'scale_y_pos', 'scale_y_neg'].forEach(dir => {
                                let el = document.getElementById(`cfg_${t}_${dir}`);
                                if (el) {
                                    let defaultVal = dir.startsWith('scale') ? 1.0 : 0.0;
                                    el.value = (config[t] && config[t][dir] !== undefined) ? config[t][dir] : defaultVal;
                                }
                            });
                        });
                    } catch (err) {
                        console.error("Failed to parse CFG:", err);
                    }
                    return;
                }
            };
        }
        connectWS();

        // Send Skew config live update
        function updateCfg(turret, direction, val) {
            if (ws && ws.readyState === WebSocket.OPEN) {
                ws.send(`CAL|${turret}|${direction}|${val}`);
            }
        }

        async function sendFast(cmd) { document.getElementById('manualGcode').value = cmd; await submitManual(); }
        async function submitManual() {
            const target = document.getElementById('manualTarget').value;
            const gcode = document.getElementById('manualGcode').value;
            if (!gcode.trim()) return;
            if (ws && ws.readyState === WebSocket.OPEN) ws.send(`M|${target}:${gcode}`);
            else fetch('/manual', { method: 'POST', body: `${target}:${gcode}` });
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
            document.getElementById('statusMsg').innerText = "Repeating last job… 0%";
            document.getElementById('statusMsg').style.color = "#0f0";
            ws.send("REPEAT");
        }

        function sendLedSettings() {
            if (!ws || ws.readyState !== WebSocket.OPEN) return;
            const mode = document.getElementById('ledMode').value;
            const bright = parseInt(document.getElementById('ledBrightness').value);
            ws.send(`LED|${mode}|${bright}`);
        }
