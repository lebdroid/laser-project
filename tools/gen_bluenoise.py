#!/usr/bin/env python3
"""
Generate a 16x16 blue noise dither mask using farthest-point sampling on a
toroidal grid. The output is a flat array of 256 integers in range 0-255 where
each value appears exactly once. For a uniform gray image at pixel value V,
exactly V/255 of the cells in each tile will burn — making this a faithful
ordered-dither mask.

The 16x16 size is chosen because:
  - All 256 values 0..255 appear exactly once → no quantization loss for 8-bit.
  - Tiling is invisible across canvas sizes 101..501 (blue noise has minimal
    low-frequency content, no repeating grid pattern).
  - Trivial to embed in dither.js (~256 numbers).

Usage:
    python3 tools/gen_bluenoise.py            # prints JS literal to stdout
    python3 tools/gen_bluenoise.py > /dev/null # regenerate, view in print

The script uses a farthest-point (Poisson-disk-like) iterative sampling. For
each new point we pick the cell whose minimum toroidal distance to *any*
already-placed point is the *largest* — the "largest void" gets filled next.
This is a simplified version of Ulichney's void-and-cluster algorithm. It
produces true blue noise distribution with O(N^2) runtime (about 0.2 s pure
Python for N=256).
"""
import random
import sys

SIZE = 16
N = SIZE * SIZE  # 256

# A small additive jitter, applied as a tie-breaker in the min/max search.
# Deterministic scan order breaks ties the same way every time on the 16x16
# grid, producing a regular lattice (looks like Bayer) instead of blue noise.
# Random tie-breaking produces true blue noise. The seed is fixed so the mask
# is reproducible across runs — change the seed to get a different but equally
# blue-noise mask.
random.seed(1234)


def torus_dist2(p1, p2):
    """Squared Euclidean distance on a torus (wraps at SIZE)."""
    dx = abs(p1[0] - p2[0])
    dy = abs(p1[1] - p2[1])
    dx = min(dx, SIZE - dx)
    dy = min(dy, SIZE - dy)
    return dx * dx + dy * dy


def gen_farthest_point():
    # Place a random first cell so the scan doesn't bias toward the center
    # and the toroidal symmetry axes. A fixed random seed makes it
    # reproducible.
    sx, sy = random.randrange(SIZE), random.randrange(SIZE)
    placed = [(sx, sy)]
    placed_set = {(sx, sy)}

    # min_d2[y][x] = minimum squared distance to ANY placed point.
    # Unplaced cells start at inf and shrink as more points are placed.
    min_d2 = [[float("inf")] * SIZE for _ in range(SIZE)]
    for y in range(SIZE):
        for x in range(SIZE):
            if (x, y) != (sx, sy):
                min_d2[y][x] = torus_dist2((sx, sy), (x, y))

    for _ in range(N - 1):
        # Find the unplaced cell with the largest min_d2 → farthest from all
        # placed points → the "largest void" → next Poisson-disk sample. Many
        # cells on a 16x16 toroidal grid can tie exactly because distances
        # are commensurate. We collect all maximal cells and pick one
        # randomly to keep the resulting distribution truly blue-noise-like
        # instead of collapsing back to a regular lattice.
        best_d2 = -1.0
        candidates = []
        for y in range(SIZE):
            row = min_d2[y]
            for x in range(SIZE):
                if (x, y) not in placed_set:
                    d = row[x]
                    if d > best_d2:
                        best_d2 = d
                        candidates = [(x, y)]
                    elif d == best_d2:
                        candidates.append((x, y))
        best = random.choice(candidates)
        placed.append(best)
        placed_set.add(best)
        bx, by = best
        # Update min_d2 for the rest of the grid.
        for y in range(SIZE):
            for x in range(SIZE):
                if (x, y) not in placed_set:
                    d = torus_dist2(best, (x, y))
                    if d < min_d2[y][x]:
                        min_d2[y][x] = d
    return placed


def emit_js_literal(placement_order):
    """Emit a JS array literal of 256 ints, indexed by (y*SIZE + x), value 0..255."""
    mask = [0] * N
    for rank, (x, y) in enumerate(placement_order):
        mask[y * SIZE + x] = rank
    sys.stdout.write("const BLUE_NOISE_16 = [\n")
    for row in range(SIZE):
        sys.stdout.write("    ")
        sys.stdout.write(", ".join(str(mask[row * SIZE + col]) for col in range(SIZE)))
        sys.stdout.write(",\n")
    sys.stdout.write("];\n")


if __name__ == "__main__":
    order = gen_farthest_point()
    emit_js_literal(order)