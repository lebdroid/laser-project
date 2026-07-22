        function generateStreamFromPattern() {
            const pattern = document.getElementById('genPattern').value;
            const loops = parseInt(document.getElementById('loopsSlider').value);
            const totalPoints = parseInt(document.getElementById('pointsSlider').value);
            const maxRadius = OFFSET - 5;

            let originalCoords = [];

            // --- Helper: scale all raw coordinates to fit maxRadius (two‑pass) ---
            function scaleToFit(rawPoints) {
                let maxExtent = 0;
                rawPoints.forEach(p => {
                    maxExtent = Math.max(maxExtent, Math.abs(p.x), Math.abs(p.y));
                });
                if (maxExtent === 0) maxExtent = 1;
                return rawPoints.map(p => ({
                    x: Math.round(p.x * (maxRadius / maxExtent)),
                    y: Math.round(p.y * (maxRadius / maxExtent)),
                    lzr: p.lzr
                }));
            }

            for (let i = 0; i < totalPoints; i++) {
                let t = i / (totalPoints - 1);   // 0 .. 1
                let xVal, yVal;

                if (pattern === 'spiral') {
                    let theta = t * loops * 2 * Math.PI;
                    let radius = t * maxRadius;
                    xVal = Math.round(radius * Math.cos(theta));
                    yVal = Math.round(radius * Math.sin(theta));
                }
                else if (pattern === 'wave') {
                    const margin = 5;
                    const rangeX = 2 * OFFSET - margin * 2;
                    const rangeY = rangeX;
                    xVal = Math.round(-OFFSET + margin + t * rangeX);
                    let yLinear = -OFFSET + margin + t * rangeY;
                    let amplitude = Math.min(CANVAS_SIZE * 0.3, OFFSET - margin);
                    yVal = Math.round(yLinear + Math.sin(t * loops * 2 * Math.PI) * amplitude);
                    yVal = Math.max(-OFFSET + margin, Math.min(OFFSET - margin, yVal));
                }
                else if (pattern === 'spirograph') {
                    const R = maxRadius * 0.75;
                    const r = R * (0.3 + 0.2 * (loops % 5) / 5);
                    const d = r * 0.8;
                    const theta = t * loops * 2 * Math.PI;
                    const cx = (R - r) * Math.cos(theta);
                    const cy = (R - r) * Math.sin(theta);
                    const angle = (R - r) / r * theta;
                    xVal = Math.round(cx + d * Math.cos(angle));
                    yVal = Math.round(cy - d * Math.sin(angle));
                }
                else if (pattern === 'guilloche') {
                    const k = loops;
                    const A = maxRadius * 0.6;
                    const B = maxRadius * 0.3;
                    const theta = t * 2 * Math.PI * loops;
                    const radius = A * Math.cos(k * theta) + B;
                    const safeR = Math.min(radius, maxRadius);
                    xVal = Math.round(safeR * Math.cos(theta));
                    yVal = Math.round(safeR * Math.sin(theta));
                }
                else if (pattern === 'lissajous') {
                    const a = loops;
                    const b = loops + 1;
                    xVal = Math.round(maxRadius * Math.sin(a * t * 2 * Math.PI));
                    yVal = Math.round(maxRadius * Math.sin(b * t * 2 * Math.PI));
                }
                else if (pattern === 'epitrochoid') {
                    const R = maxRadius * 0.6;                  // larger fixed circle
                    const r = R * (0.4 + 0.15 * (loops % 1));   // rolling circle radius
                    const d = r * 0.6;                          // pen distance (small hole)

                    // FIX: Calculate the maximum theoretical extent of the entire curve ONCE
                    const globalMaxExtent = (R + r) + d;
                    const scale = globalMaxExtent > 0 ? maxRadius / globalMaxExtent : 1;

                    const theta = t * loops * 2 * Math.PI;
                    const cx = (R + r) * Math.cos(theta);
                    const cy = (R + r) * Math.sin(theta);
                    const angle = (R + r) / r * theta;
                    const rawX = cx - d * Math.cos(angle);
                    const rawY = cy - d * Math.sin(angle);

                    // FIX: Apply the constant global scale factor uniformly to all points
                    xVal = Math.round(rawX * scale);
                    yVal = Math.round(rawY * scale);

                }
                else if (pattern === 'rose') {
                    const k = loops;
                    const theta = t * 2 * Math.PI;
                    const radius = maxRadius * Math.cos(k * theta);
                    xVal = Math.round(radius * Math.cos(theta));
                    yVal = Math.round(radius * Math.sin(theta));
                }
                else if (pattern === 'butterfly') {
                    const tButterfly = t * 12 * Math.PI * loops;
                    const factor = Math.exp(Math.cos(tButterfly)) - 2 * Math.cos(4 * tButterfly) - Math.pow(Math.sin(tButterfly / 12), 5);
                    const scale = maxRadius / 4;
                    xVal = Math.round(Math.sin(tButterfly) * factor * scale);
                    yVal = Math.round(Math.cos(tButterfly) * factor * scale);
                }
                else if (pattern === 'harmonograph') {
                    // ----- FIXED HARMONOGRAPH -----
                    // Use a fixed total time (so the decay envelope looks full)
                    const totalTime = 12 * Math.PI;
                    const tTime = t * totalTime;

                    // Frequencies scale with loops for density
                    const f1 = 2.0 * loops;
                    const f2 = 5.0 * loops;
                    const f3 = 3.0 * loops;
                    const f4 = 4.0 * loops;

                    // Damping rates (constant, so envelope is independent of loops)
                    const d1 = 0.12, d2 = 0.15, d3 = 0.10, d4 = 0.13;
                    const p1 = 0, p2 = 1.3, p3 = 0.7, p4 = 2.0;
                    const A1 = 1.0, A2 = 0.5, A3 = 1.0, A4 = 0.6;

                    const rawX = A1 * Math.sin(f1 * tTime + p1) * Math.exp(-d1 * tTime) +
                        A2 * Math.sin(f2 * tTime + p2) * Math.exp(-d2 * tTime);
                    const rawY = A3 * Math.sin(f3 * tTime + p3) * Math.exp(-d3 * tTime) +
                        A4 * Math.sin(f4 * tTime + p4) * Math.exp(-d4 * tTime);

                    // Store raw coords for later two‑pass scaling
                    if (!this._rawHarmono) this._rawHarmono = [];
                    this._rawHarmono.push({ x: rawX, y: rawY, lzr: (i === 0) ? 0 : 1 });
                    continue;   // skip the push below, we'll process after the loop
                }

                // First point is a travel move (laser off)
                let lzrState = (i === 0) ? 0 : 1;
                originalCoords.push({ x: xVal, y: yVal, lzr: lzrState });
            }

            // Harmonograph post‑processing (two‑pass scale to fit)
            if (pattern === 'harmonograph' && this._rawHarmono) {
                originalCoords = scaleToFit(this._rawHarmono);
                delete this._rawHarmono;
            }

            // Dual arrays – Turret A forward, Turret B reversed (identical laser states)
            let coordsA = [...originalCoords];
            let coordsB = [...originalCoords].reverse();
            // let coordsB = [...originalCoords]

            jobStream = buildDualStream(coordsA, coordsB);

            drawVectorPreview(originalCoords);
            document.getElementById('statusMsg').innerText = `Toolpath ready (${jobStream.length} lines).`;
        }
        function loadSVGFile() {
            const fileInput = document.getElementById('svgLoader');
            if (!fileInput.files.length) return alert("Choose an SVG file first.");

            const reader = new FileReader();
            reader.onload = function (e) {
                const svgText = e.target.result;
                const parser = new DOMParser();
                const doc = parser.parseFromString(svgText, "image/svg+xml");
                const paths = doc.querySelectorAll("path");
                const density = parseInt(document.getElementById('svgDensity').value) || 2000;

                let rawCoords = [];
                let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;

                // Pass 1: Find the bounding box of the entire SVG
                paths.forEach(path => {
                    const len = path.getTotalLength();
                    const step = Math.max(1, Math.floor(len / density) || 1);
                    for (let s = 0; s <= len; s += step) {
                        let pt = path.getPointAtLength(s);
                        rawCoords.push({ x: pt.x, y: pt.y });
                        if (pt.x < minX) minX = pt.x;
                        if (pt.y < minY) minY = pt.y;
                        if (pt.x > maxX) maxX = pt.x;
                        if (pt.y > maxY) maxY = pt.y;
                    }
                });

                if (rawCoords.length === 0) return alert("No path data found.");

                const svgWidth = maxX - minX;
                const svgHeight = maxY - minY;
                const margin = 10;

                // Assuming CANVAS_SIZE is defined in your broader scope
                const availableW = CANVAS_SIZE - margin * 2;
                const availableH = CANVAS_SIZE - margin * 2;
                const scale = Math.min(availableW / svgWidth, availableH / svgHeight);
                const bboxCentreX = (minX + maxX) / 2;
                const bboxCentreY = (minY + maxY) / 2;

                let coordsWithMoves = [];

                // Pass 2: GENERATE TURRET A COORDS (WITH GAP DETECTION)
                paths.forEach(path => {
                    const len = path.getTotalLength();
                    const step = Math.max(1, Math.floor(len / density) || 1);

                    let prevCanvasX = null;
                    let prevCanvasY = null;

                    for (let s = 0; s <= len; s += step) {
                        let pt = path.getPointAtLength(s);
                        let scaledX = (pt.x - bboxCentreX) * scale;
                        let scaledY = (pt.y - bboxCentreY) * scale;
                        let canvasX = Math.round(scaledX);
                        let canvasY = Math.round(-scaledY);

                        let lzrState = 1; // Default to ON (drawing)

                        if (prevCanvasX === null) {
                            // First point in a <path> tag -> move to start with laser OFF
                            lzrState = 0;
                        } else {
                            // Check physical distance. If it's a massive jump, we crossed an invisible SVG gap.
                            let dx = canvasX - prevCanvasX;
                            let dy = canvasY - prevCanvasY;
                            let dist = Math.sqrt(dx * dx + dy * dy);

                            // Euclidean distance shouldn't exceed the scaled step length. 
                            // We use 2.5x as a safe threshold to account for sharp curves.
                            let expectedScaledStep = step * scale;
                            if (dist > expectedScaledStep * 2.5) {
                                lzrState = 0; // Turn laser OFF to jump the gap
                            }
                        }

                        coordsWithMoves.push({ x: canvasX, y: canvasY, lzr: lzrState });

                        prevCanvasX = canvasX;
                        prevCanvasY = canvasY;
                    }
                });

                if (coordsWithMoves.length === 0) return alert("No path data after processing.");

                // Pass 3: GENERATE TURRET B COORDS (WITH PROPER STATE REVERSAL)
                let coordsA = [...coordsWithMoves];
                let coordsB = [];
                const N = coordsA.length - 1;

                for (let i = 0; i <= N; i++) {
                    let origIndex = N - i;
                    let lzrB = 0;

                    if (i === 0) {
                        // The very first move for Turret B is always travel (laser OFF)
                        lzrB = 0;
                    } else {
                        // Turret B must inherit the laser state of the segment it's traversing backwards
                        lzrB = coordsA[origIndex + 1].lzr;
                    }

                    coordsB.push({
                        x: coordsA[origIndex].x,
                        y: coordsA[origIndex].y,
                        lzr: lzrB
                    });
                }

                // Pass 4: COMPILE JOB STREAM
                const total = coordsA.length;
                jobStream = []; // Assuming jobStream is defined in your broader scope

                for (let i = 0; i < total; i++) {
                    let A = coordsA[i];
                    let B = coordsB[i];
                    jobStream.push(`S|${i}|${A.x},${A.y},${A.lzr}|${B.x},${B.y},${B.lzr}`);
                }

                // Ensure lasers explicitly turn off at the very end
                let lastA = coordsA[total - 1];
                let lastB = coordsB[total - 1];
                jobStream.push(`S|${total}|${lastA.x},${lastA.y},0|${lastB.x},${lastB.y},0`);

                // Final park/home command
                jobStream.push(`S|${total + 1}|0,0,0|0,0,0`);

                drawVectorPreview(coordsA); // Passing coordsA so you preview the cleaned up path
                document.getElementById('statusMsg').innerText = `SVG ready (${jobStream.length} lines).`;
            };

            reader.readAsText(fileInput.files[0]);
        }
