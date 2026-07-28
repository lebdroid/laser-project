// Image dithering for the laser turret rig. The laser diode is binary (no PWM),
// so mid-tones on the glow canvas are produced by spatial dithering — same
// model as a binary inkjet printer. Each pixel in the raster is one integer
// motor position; the laser is on or off at that position.
//
// Four methods are exposed:
//   - 'threshold'      Hard cutoff at slider value. Binary, 2 levels.
//                      Text, logos, line art only.
//   - 'bayer4'         Ordered dithering with a 4x4 Bayer matrix. ~17 levels,
//                      geometric crosshatch (newspaper) look.
//   - 'bluenoise'      Ordered dithering with a precomputed 16x16 Parker-style
//                      blue noise mask. 256 levels, film grain, no grid.
//                      Best general-purpose dither for the glow canvas.
//   - 'floydsteinberg' Error diffusion. 256 levels, soft mottling. Best photo
//                      realism; produces a 2D bitmap up front (order-dependent).
//
// The slider repurposes as a brightness bias in dithering modes: slider LEFT
// (low value) = darker result (more pixels burn), slider RIGHT (high value) =
// lighter result (fewer pixels burn). In 'threshold' mode the slider is the
// hard cutoff with the existing semantics (higher = darker), unchanged.
//
// All four methods are pure and order-independent EXCEPT floydsteinberg, which
// must run once over the whole image buffer. raster.js calls shouldBurn() for
// the three position-ordered methods and reads the precomputed bitmap for
// floyd-steinberg.

// ===== Bayer 4x4 ordered dithering matrix =====
// Standard Bayer threshold matrix. Cell values range 0..15; we scale to 0..255
// at use time by multiplying by 17 (= 0, 17, 34, ..., 255). 16 distinct cells
// produce ~17 perceptual gray levels (the crosshatch has actual aesthetic
// appeal for stylized work).
const DITHER_BAYER_4x4 = [
    0,  8,  2, 10,
    12, 4, 14,  6,
    3, 11,  1,  9,
    15, 7, 13,  5
];

// ===== Blue noise mask (16x16, precomputed) =====
// Generated offline by tools/gen_bluenoise.py using farthest-point sampling on
// a toroidal 16x16 grid with random tie-breaking. All 256 threshold values
// 0..255 appear exactly once, so a uniform gray image at value V burns exactly
// V/255 of the cells in each tile. The mask tiles seamlessly across the
// canvas (CANVAS_SIZE 101..501) because blue noise has minimal low-frequency
// content — no repeating grid pattern, tile seams are invisible.
//
// To regenerate: python3 tools/gen_bluenoise.py  (random seed 1234 fixed)
const BLUE_NOISE_16 = [
    186, 125, 236, 120, 225, 74, 253, 64, 136, 78, 254, 85, 132, 93, 237, 123,
    20, 179, 46, 169, 19, 129, 49, 146, 16, 191, 35, 149, 17, 140, 56, 211,
    183, 68, 187, 104, 128, 108, 153, 70, 245, 110, 233, 105, 219, 81, 209, 83,
    48, 188, 8, 178, 57, 177, 2, 248, 51, 172, 9, 131, 43, 230, 0, 165,
    249, 79, 137, 118, 152, 103, 155, 102, 181, 95, 196, 76, 161, 72, 251, 66,
    28, 134, 41, 148, 24, 167, 40, 180, 30, 159, 37, 241, 23, 226, 55, 144,
    143, 116, 185, 127, 189, 80, 222, 124, 130, 119, 201, 101, 235, 82, 195, 126,
    61, 212, 4, 204, 39, 252, 10, 168, 50, 206, 5, 193, 60, 190, 15, 213,
    160, 75, 199, 99, 154, 73, 217, 121, 151, 69, 145, 115, 176, 90, 244, 88,
    31, 138, 62, 170, 27, 221, 32, 229, 26, 234, 34, 164, 22, 205, 38, 157,
    184, 106, 240, 87, 223, 107, 232, 122, 215, 112, 214, 84, 158, 97, 202, 71,
    54, 147, 14, 246, 53, 220, 1, 250, 59, 162, 11, 239, 36, 210, 3, 175,
    208, 117, 198, 98, 173, 113, 142, 67, 203, 91, 194, 89, 243, 77, 171, 109,
    21, 247, 44, 166, 18, 150, 58, 224, 25, 135, 63, 238, 29, 255, 33, 174,
    141, 92, 218, 86, 192, 96, 207, 94, 139, 65, 156, 111, 197, 100, 133, 114,
    45, 242, 7, 216, 52, 182, 13, 228, 42, 163, 6, 231, 47, 227, 12, 200,
];

// ===== Threshold math =====
// All methods use the same interface: burn the pixel if luminance < effective
// threshold. `bias` shifts the threshold midpoint and takes the place of the
// existing threshold slider. The dither offsets are centered at 0 (subtract
// 128 from the mask value), so at bias=128 (the middle of the slider) the
// dithering kicks in symmetrically around the midpoint of the luminance range.

function ditherThreshold(lum, x, y, bias) {
    return lum < bias;
}

function ditherBayer4(lum, x, y, bias) {
    // 4x4 Bayer matrix lookup. Cell value 0..15 scaled to 0..255 gives 16
    // distinct threshold offsets. Subtract 128 to center them at zero so the
    // bias slider is the midpoint of the dither range.
    let cell = DITHER_BAYER_4x4[(y % 4) * 4 + (x % 4)];
    let offset = cell * 17 - 128;   // -128 .. +127
    return lum < bias + offset;
}

function ditherBluenoise(lum, x, y, bias) {
    // 16x16 mask lookup. Mask values are 0..255 (one of each per tile),
    // subtract 128 to center at zero. Tiling via modulo is seamless because
    // blue noise has minimal low-frequency content; visible grid patterns
    // don't form across tiles.
    let m = BLUE_NOISE_16[(y % 16) * 16 + (x % 16)];
    let offset = m - 128;   // -128 .. +127
    return lum < bias + offset;
}

// ===== Floyd–Steinberg error diffusion =====
// Error diffusion is order-dependent, so we run it once over the whole buffer
// producing a 2D binary bitmap. raster.js then walks this bitmap in its
// existing serpentine (boustrophedon) order — the scan direction the client
// uses for G-code emission doesn't matter, since the dithering was already
// computed. Coefficients: 7/16 to the right, 3/16 to bottom-left, 5/16 to
// bottom, 1/16 to bottom-right. Threshold is the bias; error distributes
// per pixel which is why no spatial offset is needed.
function ditherFloydSteinberg(srcData, w, h, bias) {
    // Build a working buffer of luminance values, scaled to hold error.
    // We use a Float32Array-free path with regular arrays for portability
    // on the device-hosted browser context.
    let work = new Array(w * h);
    for (let i = 0; i < w * h; i++) {
        let r = srcData[i * 4];
        let g = srcData[i * 4 + 1];
        let b = srcData[i * 4 + 2];
        work[i] = r * 0.299 + g * 0.587 + b * 0.114;
    }
    let out = new Array(h);
    for (let y = 0; y < h; y++) out[y] = new Uint8Array(w);
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            let i = y * w + x;
            let old = work[i];
            // Quantize: anything below bias burns (laser on), else off.
            let neuu = old < bias ? 0 : 255;
            out[y][x] = neuu === 0 ? 1 : 0;
            let err = old - neuu;
            // Distribute error: 7/16 right, 3/16 bottom-left, 5/16 bottom, 1/16 bottom-right.
            if (x + 1 < w) work[i + 1] += err * 7 / 16;
            if (y + 1 < h) {
                if (x > 0) work[(y + 1) * w + x - 1] += err * 3 / 16;
                work[(y + 1) * w + x] += err * 5 / 16;
                if (x + 1 < w) work[(y + 1) * w + x + 1] += err * 1 / 16;
            }
        }
    }
    return out;
}

// ===== Dispatcher used by raster.js for position-ordered methods =====
// Returns true if the pixel at (x, y) with luminance `lum` should burn.
// For 'floydsteinberg' raster.js calls ditherFloydSteinberg() directly up
// front and reads the resulting bitmap, so this dispatcher is only used for
// the three ordered methods.
//
// Slider semantics:
//   - 'threshold' mode: the slider IS the threshold. Existing behavior is
//     preserved: higher slider = more dark pixels pass = darker result.
//   - Dither modes: the slider is a "brightness" control. Slider LEFT (low
//     value) = darker result (more pixels burn). Slider RIGHT (high value)
//     = lighter result (fewer pixels burn). We invert the bias to get the
//     effective threshold the dither functions compare against.
function shouldBurn(ditherMode, lum, x, y, bias) {
    if (ditherMode === 'threshold') return ditherThreshold(lum, x, y, bias);
    const t = 255 - bias;   // invert: low slider → high threshold → more burns
    if (ditherMode === 'bayer4') return ditherBayer4(lum, x, y, t);
    if (ditherMode === 'bluenoise') return ditherBluenoise(lum, x, y, t);
    // Unknown mode = fall back to threshold behavior
    return ditherThreshold(lum, x, y, bias);
}

// Get the raw binary mask for any dither mode at a given canvas size.
// For 'floydsteinberg' this runs the error-diffusion pass once and returns
// a typed-array bitmap; for the ordered modes it returns null (raster.js
// calls shouldBurn() per pixel instead). Used by processSource() and
// generateCoords() so both paths share the same FS state.
//
// The same bias inversion as shouldBurn() applies: in dither modes the
// slider is brightness (left=dark), so we pass `255 - bias` as the
// threshold to ditherFloydSteinberg().
function buildDitherBitmap(ditherMode, srcData, w, h, bias) {
    if (ditherMode === 'floydsteinberg') {
        return ditherFloydSteinberg(srcData, w, h, 255 - bias);
    }
    return null;
}