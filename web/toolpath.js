        function generateStreamFromPattern() {
            const pattern = document.getElementById('genPattern').value;
            const loops = parseInt(document.getElementById('loopsSlider').value);
            const totalPoints = parseInt(document.getElementById('pointsSlider').value);
            const maxRadius = Math.min(OFFSET_X, OFFSET_Y) - 5;

            let originalCoords = [];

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
                let t = i / (totalPoints - 1);
                let xVal, yVal;

                if (pattern === 'spiral') {
                    let theta = t * loops * 2 * Math.PI;
                    let radius = t * maxRadius;
                    xVal = Math.round(radius * Math.cos(theta));
                    yVal = Math.round(radius * Math.sin(theta));
                }
                else if (pattern === 'wave') {
                    const margin = 5;
                    const rangeX = 2 * OFFSET_X - margin * 2;
                    const rangeY = 2 * OFFSET_Y - margin * 2;
                    xVal = Math.round(-OFFSET_X + margin + t * rangeX);
                    let yLinear = -OFFSET_Y + margin + t * rangeY;
                    let amplitude = Math.min(CANVAS_H * 0.3, OFFSET_Y - margin);
                    yVal = Math.round(yLinear + Math.sin(t * loops * 2 * Math.PI) * amplitude);
                    yVal = Math.max(-OFFSET_Y + margin, Math.min(OFFSET_Y - margin, yVal));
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
                    const R = maxRadius * 0.6;
                    const r = R * (0.4 + 0.15 * (loops % 1));
                    const d = r * 0.6;
                    const globalMaxExtent = (R + r) + d;
                    const scale = globalMaxExtent > 0 ? maxRadius / globalMaxExtent : 1;
                    const theta = t * loops * 2 * Math.PI;
                    const cx = (R + r) * Math.cos(theta);
                    const cy = (R + r) * Math.sin(theta);
                    const angle = (R + r) / r * theta;
                    const rawX = cx - d * Math.cos(angle);
                    const rawY = cy - d * Math.sin(angle);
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
                    const totalTime = 12 * Math.PI;
                    const tTime = t * totalTime;
                    const f1 = 2.0 * loops, f2 = 5.0 * loops, f3 = 3.0 * loops, f4 = 4.0 * loops;
                    const d1 = 0.12, d2 = 0.15, d3 = 0.10, d4 = 0.13;
                    const p1 = 0, p2 = 1.3, p3 = 0.7, p4 = 2.0;
                    const A1 = 1.0, A2 = 0.5, A3 = 1.0, A4 = 0.6;
                    const rawX = A1 * Math.sin(f1 * tTime + p1) * Math.exp(-d1 * tTime) +
                        A2 * Math.sin(f2 * tTime + p2) * Math.exp(-d2 * tTime);
                    const rawY = A3 * Math.sin(f3 * tTime + p3) * Math.exp(-d3 * tTime) +
                        A4 * Math.sin(f4 * tTime + p4) * Math.exp(-d4 * tTime);
                    if (!this._rawHarmono) this._rawHarmono = [];
                    this._rawHarmono.push({ x: rawX, y: rawY, lzr: (i === 0) ? 0 : 1 });
                    continue;
                }

                let lzrState = (i === 0) ? 0 : 1;
                originalCoords.push({ x: xVal, y: yVal, lzr: lzrState });
            }

            if (pattern === 'harmonograph' && this._rawHarmono) {
                originalCoords = scaleToFit(this._rawHarmono);
                delete this._rawHarmono;
            }

            let coordsA = [...originalCoords];
            let coordsB = [...originalCoords].reverse();

            jobStream = buildDualStream(coordsA, coordsB);
            drawVectorPreview(originalCoords);
            document.getElementById('statusMsg').innerText = `Toolpath ready (${jobStream.length} lines).`;
        }

        // ===== Multi-worker SVG parser =====
        // Workers use manual bezier math with arc-length LUT for accuracy
        // matching getPointAtLength. Transforms applied to control points
        // before sampling so arc-length is in transformed space.

        let _workerPool = null;

        function getWorkerPool() {
            if (!_workerPool) {
                const blob = new Blob([SVG_WORKER_CODE], { type: 'application/javascript' });
                const url = URL.createObjectURL(blob);
                const count = Math.min(4, navigator.hardwareConcurrency || 2);
                _workerPool = [];
                for (let i = 0; i < count; i++) _workerPool.push(new Worker(url));
            }
            return _workerPool;
        }

        // Parse SVG transform string into [a,b,c,d,e,f] matrix.
        function parseTransform(str) {
            if (!str) return [1,0,0,1,0,0];
            let result = [1,0,0,1,0,0];
            const re = /(translate|scale|rotate|matrix)\s*\(([^)]*)\)/gi;
            let m;
            while ((m = re.exec(str)) !== null) {
                const op = m[1].toLowerCase();
                const args = m[2].trim().split(/[\s,]+/).map(parseFloat);
                let mat;
                if (op === 'translate') mat = [1,0,0,1,args[0]||0,args[1]||0];
                else if (op === 'scale') { const sx=args[0]!==undefined?args[0]:1; const sy=args.length>1?args[1]:sx; mat=[sx,0,0,sy,0,0]; }
                else if (op === 'rotate') {
                    const a=(args[0]||0)*Math.PI/180, c=Math.cos(a), s=Math.sin(a);
                    if (args.length>=3) {
                        const cx=args[1],cy=args[2];
                        mat=matMul(matMul([1,0,0,1,cx,cy],[c,s,-s,c,0,0]),[1,0,0,1,-cx,-cy]);
                    } else mat=[c,s,-s,c,0,0];
                }
                else if (op === 'matrix') mat=[args[0]||1,args[1]||0,args[2]||0,args[3]||1,args[4]||0,args[5]||0];
                else continue;
                result = matMul(result, mat);
            }
            return result;
        }

        function matMul(m1, m2) {
            return [m1[0]*m2[0]+m1[2]*m2[1], m1[1]*m2[0]+m1[3]*m2[1],
                    m1[0]*m2[2]+m1[2]*m2[3], m1[1]*m2[2]+m1[3]*m2[3],
                    m1[0]*m2[4]+m1[2]*m2[5]+m1[4], m1[1]*m2[4]+m1[3]*m2[5]+m1[5]];
        }

        // Extract <path> elements with d attribute and effective transform
        // (path's own + all ancestor <g> transforms).
        // Skips <defs>, <metadata>, <sodipodi:*>, and other non-renderable
        // sections — Inkscape Trace Bitmap files always include these, and
        // paths inside them (markers, clip paths, metadata) must NOT be drawn.
        function extractPathsWithTransforms(svgText) {
            const results = [];
            let stack = [[1,0,0,1,0,0]];
            // Tags that open/close renderable vs non-renderable sections.
            // We track a skipDepth: >0 means we're inside a non-renderable tag.
            const tagRE = /<(\/?)(g|path|defs|metadata|sodipodi:[a-zA-Z:]+|title|desc|style|script)\b([^>]*)>/gi;
            let m;
            let skipDepth = 0;
            while ((m = tagRE.exec(svgText)) !== null) {
                const closing = m[1] === '/';
                const tag = m[2].toLowerCase();
                const attrs = m[3] || '';
                // Self-closing tags like <defs/> or <sodipodi:namedview ... /> open and
                // close immediately — they must NOT change skipDepth.
                const selfClosing = /\/\s*$/.test(attrs);

                // Non-renderable sections: defs, metadata, sodipodi, title, desc, style, script.
                const nonRenderable = (tag === 'defs' || tag === 'metadata' ||
                    tag.startsWith('sodipodi:') || tag === 'title' || tag === 'desc' ||
                    tag === 'style' || tag === 'script');
                if (nonRenderable) {
                    if (!closing && !selfClosing) skipDepth++;   // only open if not self-closing
                    else if (closing && skipDepth > 0) skipDepth--;
                    continue;
                }
                if (skipDepth > 0) continue;   // inside a non-renderable section — skip

                if (closing) {
                    if (tag === 'g' && stack.length > 1) stack.pop();
                    continue;
                }
                if (tag === 'g') {
                    let tAttr = '';
                    const tm = attrs.match(/\btransform\s*=\s*"([^"]*)"/i); if (tm) tAttr = tm[1];
                    const tms = attrs.match(/\btransform\s*=\s*'([^']*)'/i); if (tms) tAttr = tms[1];
                    stack.push(matMul(stack[stack.length-1], parseTransform(tAttr)));
                } else if (tag === 'path') {
                    let d = '';
                    const dm = attrs.match(/\bd\s*=\s*"([^"]*)"/i); if (dm) d = dm[1];
                    else { const dms = attrs.match(/\bd\s*=\s*'([^']*)'/i); if (dms) d = dms[1]; }
                    if (!d) continue;
                    let pAttr = '';
                    const pm = attrs.match(/\btransform\s*=\s*"([^"]*)"/i); if (pm) pAttr = pm[1];
                    const pms = attrs.match(/\btransform\s*=\s*'([^']*)'/i); if (pms) pAttr = pms[1];
                    const eff = matMul(stack[stack.length-1], parseTransform(pAttr));
                    results.push({ d: d, transform: eff });
                }
            }
            return results;
        }

        function loadSVGFile() {
            const fileInput = document.getElementById('svgLoader');
            if (!fileInput.files.length) return alert("Choose an SVG file first.");

            const reader = new FileReader();
            reader.onload = function (e) {
                const svgText = e.target.result;
                const density = parseInt(document.getElementById('svgDensity').value) || 2000;

                const pathData = extractPathsWithTransforms(svgText);
                if (pathData.length === 0) return alert("No <path> data found in SVG.");

                document.getElementById('statusMsg').innerText = "Parsing SVG\u2026";
                document.getElementById('statusMsg').style.color = "#ff0";

                const pool = getWorkerPool();
                const workerCount = Math.min(pool.length, pathData.length);

                // Split paths round-robin, track original indices for ordered merge.
                const chunks = [], chunkIdx = [];
                for (let w = 0; w < workerCount; w++) { chunks.push([]); chunkIdx.push([]); }
                for (let d = 0; d < pathData.length; d++) {
                    chunks[d % workerCount].push(pathData[d]);
                    chunkIdx[d % workerCount].push(d);
                }

                let completed = 0;
                let allGroups = new Array(pathData.length);
                let allLens = new Array(pathData.length);
                let hasError = false;

                for (let wi = 0; wi < workerCount; wi++) {
                    const worker = pool[wi];
                    const myIdx = chunkIdx[wi];
                    worker.onmessage = function (ev) {
                        if (hasError) return;
                        if (ev.data.error) {
                            hasError = true;
                            alert("SVG parse error: " + ev.data.error);
                            document.getElementById('statusMsg').innerText = "SVG parse failed.";
                            document.getElementById('statusMsg').style.color = "red";
                            return;
                        }
                        // Worker always returns groups.length === paths.length (Bug 4
                        // fixed — never skips). Map each group back to its original index.
                        for (let g = 0; g < ev.data.groups.length; g++) {
                            allGroups[myIdx[g]] = ev.data.groups[g];
                            allLens[myIdx[g]] = (ev.data.totalLens && ev.data.totalLens[g]) || 0;
                        }
                        completed++;
                        let pct = Math.round((completed / workerCount) * 100);
                        document.getElementById('statusMsg').innerText = `Parsing SVG\u2026 ${pct}%`;
                        if (completed === workerCount) finishParse();
                    };
                    worker.postMessage({ paths: chunks[wi], density: density });
                }

                function finishParse() {
                    // Flatten per-path subpath groups into a flat list of subpaths,
                    // preserving path order. Each entry: {points: [...], totalLen: N}.
                    let subpaths = [];
                    for (let g = 0; g < allGroups.length; g++) {
                        if (!allGroups[g]) continue;
                        const totalLen = allLens[g] || 0;
                        for (let sp = 0; sp < allGroups[g].length; sp++) {
                            const pts = allGroups[g][sp];
                            if (pts && pts.length > 0) subpaths.push({ points: pts, totalLen: totalLen });
                        }
                    }
                    if (subpaths.length === 0) {
                        document.getElementById('statusMsg').innerText = "No path data found.";
                        document.getElementById('statusMsg').style.color = "red";
                        return;
                    }

                    // Bounding box from all subpath points.
                    let minX=Infinity, minY=Infinity, maxX=-Infinity, maxY=-Infinity;
                    for (let g = 0; g < subpaths.length; g++)
                        for (let k = 0; k < subpaths[g].points.length; k++) {
                            const p = subpaths[g].points[k];
                            if (p.x<minX) minX=p.x; if (p.y<minY) minY=p.y;
                            if (p.x>maxX) maxX=p.x; if (p.y>maxY) maxY=p.y;
                        }

                    const svgW = maxX-minX, svgH = maxY-minY;
                    const margin = 10;
                    const scale = Math.min((CANVAS_W-margin*2)/svgW, (CANVAS_H-margin*2)/svgH);
                    const bcx = (minX+maxX)/2, bcy = (minY+maxY)/2;

                    // Scale + gap detection + turret A.
                    // Bug 1 fix: use step * scale (matching old DOM code) where
                    // step = max(1, floor(totalLen / density)).
                    // Bug 3 fix: reset prevX = null at EACH subpath so the first
                    // point of every subpath is a travel move (laser off).
                    let coordsA = [];
                    for (let g = 0; g < subpaths.length; g++) {
                        const sp = subpaths[g];
                        const grp = sp.points;
                        const step = Math.max(1, Math.floor(sp.totalLen / density) || 1);
                        const expStep = step * scale;

                        let prevX = null, prevY = null;   // reset per subpath
                        for (let k = 0; k < grp.length; k++) {
                            const cx = Math.round((grp[k].x-bcx)*scale);
                            const cy = Math.round(-(grp[k].y-bcy)*scale);
                            let lzr = 1;
                            if (prevX === null) lzr = 0;
                            else {
                                const d = Math.sqrt((cx-prevX)**2 + (cy-prevY)**2);
                                if (d > expStep * 2.5) lzr = 0;
                            }
                            coordsA.push({x:cx, y:cy, lzr:lzr});
                            prevX = cx; prevY = cy;
                        }
                    }

                    if (coordsA.length === 0) {
                        document.getElementById('statusMsg').innerText = "No coords after processing.";
                        return;
                    }

                    // Turret B reversal.
                    const N = coordsA.length - 1;
                    let coordsB = [];
                    for (let i = 0; i <= N; i++) {
                        const oi = N - i;
                        coordsB.push({x:coordsA[oi].x, y:coordsA[oi].y, lzr: i>0 ? coordsA[oi+1].lzr : 0});
                    }

                    // Compile job stream.
                    jobStream = [];
                    for (let i = 0; i <= N; i++)
                        jobStream.push(`S|${i}|${coordsA[i].x},${coordsA[i].y},${coordsA[i].lzr}|${coordsB[i].x},${coordsB[i].y},${coordsB[i].lzr}`);
                    jobStream.push(`S|${N+1}|${coordsA[N].x},${coordsA[N].y},0|${coordsB[N].x},${coordsB[N].y},0`);
                    jobStream.push(`S|${N+2}|0,0,0|0,0,0`);

                    drawVectorPreview(coordsA);
                    document.getElementById('statusMsg').innerText = `SVG ready (${jobStream.length} lines).`;
                    document.getElementById('statusMsg').style.color = "#0f0";
                }
            };
            reader.readAsText(fileInput.files[0]);
        }