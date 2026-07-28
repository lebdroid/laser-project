// SVG path sampler with arc-length LUT — runs in Web Workers.
// Receives { paths: [{d, transform}], density }
// Returns { groups: [perSubpathGroup, ...], totalLens: [perPathLen, ...] }
//   - groups: array of subpath-point-arrays (split at each M command)
//   - totalLens: total arc length per d-string (for gap detection in main thread)
//
// Fixes in this version:
//   1. Relative commands converted to absolute BEFORE transform (Bug 2)
//   2. Path points split into per-subpath groups at each M (Bug 3)
//   3. Worker never skips empty paths — always pushes a group to preserve
//      index alignment with the caller's chunkIndices (Bug 4)
//   4. Returns totalLens so main thread uses step*scale (matching DOM) (Bug 1)
//
// Known limitations (Inkscape bitmap-trace SVGs are unaffected):
//   5. H/V commands only correct for translate/scale transforms; rotate is
//      approximate (endpoint only, rotation not applied to the axis). H/V are
//      rare in Inkscape bitmap traces (they use M/C/L/Z).
//   6. Arc transforms only adjust the endpoint; radii/rotation not
//      transformed. Arcs with transforms are rare in Inkscape bitmap traces.

var self = self || globalThis;
try {
    var _wt = require('worker_threads');
    if (_wt.parentPort) {
        self.postMessage = function (msg) { _wt.parentPort.postMessage(msg); };
        _wt.parentPort.on('message', function (msg) {
            if (self.onmessage) self.onmessage({ data: msg });
        });
    }
} catch (e) {}

self.onmessage = function (e) {
    var paths = e.data.paths;
    var density = e.data.density || 2000;
    try {
        var groups = [];
        var totalLens = [];
        for (var i = 0; i < paths.length; i++) {
            var result = samplePath(paths[i].d, density, paths[i].transform);
            // ALWAYS push — even if the group array is empty ([]). Skipping
            // shifts all subsequent paths into wrong indices (Bug 4).
            groups.push(result.groups);
            totalLens.push(result.totalLen);
        }
        self.postMessage({ groups: groups, totalLens: totalLens });
    } catch (err) {
        self.postMessage({ error: err.message });
    }
};

// ===== Apply 2D affine transform [a,b,c,d,e,f] to a point =====
function txPt(t, x, y) {
    if (!t) return { x: x, y: y };
    return { x: t[0]*x + t[2]*y + t[4], y: t[1]*x + t[3]*y + t[5] };
}

// ===== Parse d-string: convert all relative to absolute, then transform =====
// First pass: tokenize and convert all commands to absolute (track position).
// Second pass: apply the transform matrix to every absolute coordinate pair.
// This way BOTH absolute and relative commands get the transform (Bug 2).

function parseAndTransform(d, transform) {
    var tokens = d.match(/[a-zA-Z]|[-+]?(?:\d*\.)?\d+(?:[eE][-+]?\d+)?/g);
    if (!tokens) return [];
    var PARAMS = { M:2, L:2, H:1, V:1, C:6, S:4, Q:4, T:2, A:7, Z:0 };
    var raw = [], lastCmd = "", i = 0;
    while (i < tokens.length) {
        var token = tokens[i], cmd;
        if (/^[a-zA-Z]$/.test(token)) { cmd = token; lastCmd = cmd; i++; }
        else {
            if (!lastCmd) { i++; continue; }
            cmd = lastCmd;
            if (cmd === "M") cmd = "L"; else if (cmd === "m") cmd = "l";
        }
        var upper = cmd.toUpperCase();
        var pc = PARAMS[upper];
        if (pc === undefined) { i++; continue; }
        if (upper === "Z") { raw.push({ cmd: cmd, params: [] }); continue; }
        var params = [], need = pc;
        while (need > 0 && i < tokens.length) {
            var t = tokens[i];
            if (/^[a-zA-Z]$/.test(t)) break;
            params.push(parseFloat(t)); need--; i++;
        }
        if (params.length === pc) raw.push({ cmd: cmd, params: params });
    }
    if (raw.length === 0) return [];

    // ---- Pass 1: convert everything to absolute ----
    var abs = [];
    var cx = 0, cy = 0, subX = 0, subY = 0;
    for (var ri = 0; ri < raw.length; ri++) {
        var cmd2 = raw[ri], upper2 = cmd2.cmd.toUpperCase();
        var rel2 = (cmd2.cmd === cmd2.cmd.toLowerCase() && cmd2.cmd !== cmd2.cmd.toUpperCase());
        var p = cmd2.params, ap = [];

        if (upper2 === "Z") {
            abs.push({ cmd: "Z", params: [] });
            cx = subX; cy = subY;
            continue;
        }

        // Convert each param to absolute based on command type.
        if (upper2 === "M" || upper2 === "L" || upper2 === "T") {
            ap[0] = rel2 ? cx + p[0] : p[0];
            ap[1] = rel2 ? cy + p[1] : p[1];
        } else if (upper2 === "H") {
            ap[0] = rel2 ? cx + p[0] : p[0];
            // H only has x; endpoint is (x, cy) in absolute terms.
        } else if (upper2 === "V") {
            ap[0] = rel2 ? cy + p[0] : p[0];
            // V only has y; endpoint is (cx, y).
        } else if (upper2 === "C") {
            ap[0] = rel2 ? cx + p[0] : p[0]; ap[1] = rel2 ? cy + p[1] : p[1];
            ap[2] = rel2 ? cx + p[2] : p[2]; ap[3] = rel2 ? cy + p[3] : p[3];
            ap[4] = rel2 ? cx + p[4] : p[4]; ap[5] = rel2 ? cy + p[5] : p[5];
        } else if (upper2 === "S" || upper2 === "Q") {
            ap[0] = rel2 ? cx + p[0] : p[0]; ap[1] = rel2 ? cy + p[1] : p[1];
            ap[2] = rel2 ? cx + p[2] : p[2]; ap[3] = rel2 ? cy + p[3] : p[3];
        } else if (upper2 === "A") {
            ap[0] = p[0]; ap[1] = p[1]; // radii (unchanged by rel→abs)
            ap[2] = p[2]; ap[3] = p[3]; ap[4] = p[4]; // flags (unchanged)
            ap[5] = rel2 ? cx + p[5] : p[5];
            ap[6] = rel2 ? cy + p[6] : p[6];
        }

        abs.push({ cmd: upper2, params: ap });

        // Update position.
        var ep = absEnd(upper2, ap, cx, cy, subX, subY);
        if (upper2 === "M") { subX = ep.x; subY = ep.y; }
        cx = ep.x; cy = ep.y;
    }

    // ---- Pass 2: apply transform to every coordinate pair ----
    if (!transform || (transform[0] === 1 && transform[1] === 0 &&
        transform[2] === 0 && transform[3] === 1 &&
        transform[4] === 0 && transform[5] === 0)) {
        return abs; // identity — no work needed
    }
    for (var ai = 0; ai < abs.length; ai++) {
        var a = abs[ai], up3 = a.cmd;
        var p3 = a.params;
        if (up3 === "M" || up3 === "L" || up3 === "T") {
            var tp = txPt(transform, p3[0], p3[1]); p3[0] = tp.x; p3[1] = tp.y;
        } else if (up3 === "H") {
            // H: x only. Transform the endpoint (x, cy) — but we don't have cy
            // at parse time. For rotate this is approximate (Bug 5).
            var th = txPt(transform, p3[0], 0); p3[0] = th.x;
        } else if (up3 === "V") {
            var tv = txPt(transform, 0, p3[0]); p3[0] = tv.y;
        } else if (up3 === "C") {
            var t1 = txPt(transform, p3[0], p3[1]); p3[0]=t1.x; p3[1]=t1.y;
            var t2 = txPt(transform, p3[2], p3[3]); p3[2]=t2.x; p3[3]=t2.y;
            var t3 = txPt(transform, p3[4], p3[5]); p3[4]=t3.x; p3[5]=t3.y;
        } else if (up3 === "S" || up3 === "Q") {
            var ts1 = txPt(transform, p3[0], p3[1]); p3[0]=ts1.x; p3[1]=ts1.y;
            var ts2 = txPt(transform, p3[2], p3[3]); p3[2]=ts2.x; p3[3]=ts2.y;
        } else if (up3 === "A") {
            var ta = txPt(transform, p3[5], p3[6]); p3[5] = ta.x; p3[6] = ta.y;
            // Radii and rotation not transformed (Bug 6).
        }
    }
    return abs;
}

// ===== Endpoint of an absolute segment =====
function absEnd(upper, p, cx, cy, subX, subY) {
    if (upper === "Z") return { x: subX, y: subY };
    if (upper === "M") return { x: p[0], y: p[1] };
    if (upper === "L") return { x: p[0], y: p[1] };
    if (upper === "H") return { x: p[0], y: cy };
    if (upper === "V") return { x: cx, y: p[0] };
    if (upper === "C") return { x: p[4], y: p[5] };
    if (upper === "S") return { x: p[2], y: p[3] };
    if (upper === "Q") return { x: p[2], y: p[3] };
    if (upper === "T") return { x: p[0], y: p[1] };
    if (upper === "A") return { x: p[5], y: p[6] };
    return { x: cx, y: cy };
}

// ===== Arc-length LUT =====
function buildLUT(samples) {
    var cum = [0];
    for (var i = 1; i < samples.length; i++) {
        var dx = samples[i].x - samples[i-1].x;
        var dy = samples[i].y - samples[i-1].y;
        cum[i] = cum[i-1] + Math.sqrt(dx*dx + dy*dy);
    }
    return { cum: cum, total: cum[cum.length - 1] };
}
function tForArcLength(lut, s) {
    if (s <= 0) return 0;
    if (s >= lut.total) return 1;
    var lo = 0, hi = lut.cum.length - 1;
    while (lo < hi - 1) {
        var mid = (lo + hi) >> 1;
        if (lut.cum[mid] < s) lo = mid; else hi = mid;
    }
    var segLen = lut.cum[hi] - lut.cum[lo];
    var frac = segLen > 0 ? (s - lut.cum[lo]) / segLen : 0;
    return (lo + frac) / (lut.cum.length - 1);
}

// ===== Sample a single segment at fraction t =====
// All coordinates are already absolute (transformed).
function segSample(upper, p, cx, cy, t, subX, subY, prevCX, prevCY, prevCmd) {
    if (upper === "L" || upper === "T") {
        var ex = p[0], ey = p[1];
        if (upper === "T" && (prevCmd === "Q" || prevCmd === "T")) {
            var rx1 = 2*cx - prevCX, ry1 = 2*cy - prevCY;
            return quadPt(cx, cy, rx1, ry1, ex, ey, t);
        }
        return { x: cx+(ex-cx)*t, y: cy+(ey-cy)*t };
    }
    if (upper === "H") { return { x: cx+(p[0]-cx)*t, y: cy }; }
    if (upper === "V") { return { x: cx, y: cy+(p[0]-cy)*t }; }
    if (upper === "M") { return { x: p[0], y: p[1] }; }
    if (upper === "Z") { return { x: cx+(subX-cx)*t, y: cy+(subY-cy)*t }; }
    if (upper === "C") {
        return cubicPt(cx,cy,p[0],p[1],p[2],p[3],p[4],p[5],t);
    }
    if (upper === "S") {
        var sx1, sy1;
        if (prevCmd === "C" || prevCmd === "S") { sx1 = 2*cx-prevCX; sy1 = 2*cy-prevCY; }
        else { sx1 = cx; sy1 = cy; }
        return cubicPt(cx,cy,sx1,sy1,p[0],p[1],p[2],p[3],t);
    }
    if (upper === "Q") {
        return quadPt(cx,cy,p[0],p[1],p[2],p[3],t);
    }
    if (upper === "A") {
        var arx=Math.abs(p[0]), ary=Math.abs(p[1]);
        if (arx===0||ary===0) return { x: cx+(p[5]-cx)*t, y: cy+(p[6]-cy)*t };
        var beziers = arcToCubic(cx,cy,p[5],p[6],arx,ary,p[2],p[3],p[4]);
        if (beziers.length===0) return { x: p[5], y: p[6] };
        var si = Math.min(Math.floor(t*beziers.length), beziers.length-1);
        var lt = (t*beziers.length) - si;
        var b = beziers[si];
        var ssx = (si===0) ? cx : beziers[si-1].x;
        var ssy = (si===0) ? cy : beziers[si-1].y;
        return cubicPt(ssx,ssy,b.x1,b.y1,b.x2,b.y2,b.x,b.y,lt);
    }
    return { x: cx, y: cy };
}

// ===== State for S/T reflection and subpath start =====
function makeState(cx, cy, subX, subY, prevCX, prevCY, prevCmd) {
    return { cx:cx, cy:cy, subX:subX, subY:subY, prevCX:prevCX, prevCY:prevCY, prevCmd:prevCmd };
}
function advanceState(st, upper, p) {
    var ep = absEnd(upper, p, st.cx, st.cy, st.subX, st.subY);
    if (upper === "M") {
        st.cx = ep.x; st.cy = ep.y; st.subX = ep.x; st.subY = ep.y;
        st.prevCmd = "M"; st.prevCX = ep.x; st.prevCY = ep.y;
    } else if (upper === "Z") {
        st.cx = st.subX; st.cy = st.subY; st.prevCmd = "Z";
    } else if (upper === "C") {
        st.prevCX = p[2]; st.prevCY = p[3]; st.prevCmd = "C";
        st.cx = ep.x; st.cy = ep.y;
    } else if (upper === "S") {
        st.prevCX = p[0]; st.prevCY = p[1]; st.prevCmd = "S";
        st.cx = ep.x; st.cy = ep.y;
    } else if (upper === "Q") {
        st.prevCX = p[0]; st.prevCY = p[1]; st.prevCmd = "Q";
        st.cx = ep.x; st.cy = ep.y;
    } else if (upper === "T") {
        if (st.prevCmd === "Q" || st.prevCmd === "T") {
            st.prevCX = 2*st.cx - st.prevCX; st.prevCY = 2*st.cy - st.prevCY;
        } else { st.prevCX = st.cx; st.prevCY = st.cy; }
        st.prevCmd = "T";
        st.cx = ep.x; st.cy = ep.y;
    } else {
        st.cx = ep.x; st.cy = ep.y; st.prevCmd = upper;
    }
}

// ===== Main sampling: returns { groups: [subpathArrays], totalLen } =====
// Points are split into per-subpath arrays at each M command after the first
// (Bug 3). Each subpath is sampled at uniform arc-length intervals via LUT.

function samplePath(d, density, transform) {
    var cmds = parseAndTransform(d, transform);
    if (cmds.length === 0) return { groups: [[]], totalLen: 0 };
    var perPath = Math.max(4, density);

    // ---- Pass 1: build per-segment LUTs and total length ----
    var LUT_SIZE = 50;
    var segLUTs = [], segLens = [], totalLen = 0;
    var st = makeState(0,0,0,0,0,0,"");

    for (var ci = 0; ci < cmds.length; ci++) {
        var cmd = cmds[ci], upper = cmd.cmd;
        if (upper === "M") { advanceState(st, upper, cmd.params); segLUTs.push(null); segLens.push(0); continue; }

        var lutSamples = [];
        for (var li = 0; li <= LUT_SIZE; li++) {
            var lt = li / LUT_SIZE;
            var lst = makeState(st.cx, st.cy, st.subX, st.subY, st.prevCX, st.prevCY, st.prevCmd);
            lutSamples.push(segSample(upper, cmd.params, lst.cx, lst.cy, lt, lst.subX, lst.subY, lst.prevCX, lst.prevCY, lst.prevCmd));
        }
        var lut = buildLUT(lutSamples);
        segLUTs.push(lut); segLens.push(lut.total); totalLen += lut.total;
        advanceState(st, upper, cmd.params);
    }

    if (totalLen < 0.001) {
        // Degenerate — return the final endpoint as a single subpath.
        var fst = makeState(0,0,0,0,0,0,"");
        for (var fi = 0; fi < cmds.length; fi++) advanceState(fst, cmds[fi].cmd, cmds[fi].params);
        return { groups: [[{ x: fst.cx, y: fst.cy }]], totalLen: 0 };
    }

    // ---- Pass 2: emit points at uniform arc-length intervals, split at M ----
    var step = totalLen / perPath;
    if (step < 0.001) step = 0.001;
    var groups = [[]];  // first subpath
    var currentGroup = groups[0];
    st = makeState(0,0,0,0,0,0,"");
    var accumulated = 0, nextSample = 0;

    for (var si = 0; si < cmds.length; si++) {
        var cmd2 = cmds[si], upper2 = cmd2.cmd;

        if (upper2 === "M") {
            advanceState(st, upper2, cmd2.params);
            // Start a new subpath group if this isn't the very first M and
            // the current group already has points.
            if (si > 0 && currentGroup.length > 0) {
                groups.push([]);
                currentGroup = groups[groups.length - 1];
            }
            // Emit the M position as the first point of this subpath.
            currentGroup.push({ x: st.cx, y: st.cy });
            continue;
        }

        var segLen = segLens[si];
        var lut = segLUTs[si];
        if (!lut || segLen < 0.001) { advanceState(st, upper2, cmd2.params); continue; }

        while (nextSample <= accumulated + segLen && nextSample <= totalLen + 0.001) {
            var sInSeg = nextSample - accumulated;
            var t = tForArcLength(lut, sInSeg);
            var sst = makeState(st.cx, st.cy, st.subX, st.subY, st.prevCX, st.prevCY, st.prevCmd);
            currentGroup.push(segSample(upper2, cmd2.params, sst.cx, sst.cy, t, sst.subX, sst.subY, sst.prevCX, sst.prevCY, sst.prevCmd));
            nextSample += step;
        }
        advanceState(st, upper2, cmd2.params);
        accumulated += segLen;
    }

    // Include final endpoint in the last subpath.
    var fst2 = makeState(0,0,0,0,0,0,"");
    for (var fe = 0; fe < cmds.length; fe++) advanceState(fst2, cmds[fe].cmd, cmds[fe].params);
    if (currentGroup.length === 0 || currentGroup[currentGroup.length-1].x !== fst2.cx || currentGroup[currentGroup.length-1].y !== fst2.cy) {
        currentGroup.push({ x: fst2.cx, y: fst2.cy });
    }

    return { groups: groups, totalLen: totalLen };
}

// ===== Bezier evaluation =====
function cubicPt(x0,y0,x1,y1,x2,y2,x3,y3,t) {
    var mt=1-t, mt2=mt*mt, mt3=mt2*mt, t2=t*t, t3=t2*t;
    return { x: mt3*x0+3*mt2*t*x1+3*mt*t2*x2+t3*x3, y: mt3*y0+3*mt2*t*y1+3*mt*t2*y2+t3*y3 };
}
function quadPt(x0,y0,x1,y1,x2,y2,t) {
    var mt=1-t;
    return { x: mt*mt*x0+2*mt*t*x1+t*t*x2, y: mt*mt*y0+2*mt*t*y1+t*t*y2 };
}

// ===== Arc-to-Cubic (SVG spec Appendix F.6) =====
function arcToCubic(x1,y1,x2,y2,rx,ry,phi,largeArc,sweep) {
    if (rx===0||ry===0) return [];
    phi=phi*Math.PI/180; var sP=Math.sin(phi),cP=Math.cos(phi);
    var dx2=(x1-x2)/2, dy2=(y1-y2)/2;
    var x1p=cP*dx2+sP*dy2, y1p=-sP*dx2+cP*dy2;
    var l=x1p*x1p/(rx*rx)+y1p*y1p/(ry*ry);
    if(l>1){rx*=Math.sqrt(l);ry*=Math.sqrt(l);}
    var sign=(largeArc!==sweep)?1:-1;
    var num=rx*rx*ry*ry-rx*rx*y1p*y1p-ry*ry*x1p*x1p;
    var den=rx*rx*y1p*y1p+ry*ry*x1p*x1p;
    var sq=num/den; if(sq<0)sq=0;
    var coef=sign*Math.sqrt(sq);
    var cxp=coef*(rx*y1p/ry), cyp=coef*(-ry*x1p/rx);
    var cx=cP*cxp-sP*cyp+(x1+x2)/2, cy=sP*cxp+cP*cyp+(y1+y2)/2;
    function va(ux,uy,vx,vy){var d=ux*vx+uy*vy;var ln=Math.sqrt(ux*ux+uy*uy)*Math.sqrt(vx*vx+vy*vy);var a=Math.acos(Math.max(-1,Math.min(1,d/(ln||1))));if(ux*vy-uy*vx<0)a=-a;return a;}
    var sa=va(1,0,(x1p-cxp)/rx,(y1p-cyp)/ry);
    var TP=2*Math.PI;
    var da=va((x1p-cxp)/rx,(y1p-cyp)/ry,(-x1p-cxp)/rx,(-y1p-cyp)/ry);
    da=da-TP*Math.floor(da/TP);
    if(!sweep&&da>0)da-=TP; if(sweep&&da<0)da+=TP;
    var segs=Math.ceil(Math.abs(da)/(Math.PI/2));
    var sg=da/segs, k=(4/3)*Math.tan(sg/4);
    var bez=[], ang=sa;
    for(var i=0;i<segs;i++){
        var c=Math.cos(ang),s=Math.sin(ang),cN=Math.cos(ang+sg),sN=Math.sin(ang+sg);
        var sx=cx+rx*c*cP-ry*s*sP, sy=cy+rx*c*sP+ry*s*cP;
        var ex=cx+rx*cN*cP-ry*sN*sP, ey=cy+rx*cN*sP+ry*sN*cP;
        var kx1=-rx*k*s, ky1=ry*k*c;
        var cx1=sx+kx1*cP-ky1*sP, cy1=sy+kx1*sP+ky1*cP;
        var kx2=rx*k*sN, ky2=-ry*k*cN;
        var cx2=ex+kx2*cP-ky2*sP, cy2=ey+kx2*sP+ky2*cP;
        bez.push({x1:cx1,y1:cy1,x2:cx2,y2:cy2,x:ex,y:ey}); ang+=sg;
    }
    return bez;
}
