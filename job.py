import array
import gc

import state

# Job state machine values
IDLE = "IDLE"
LOADING = "LOADING"
READY = "READY"
RUNNING = "RUNNING"
DONE = "DONE"

# Module-level job state (single source of truth).
# state.job_state mirrors this for cross-thread reads; keep them in sync.
_state = IDLE
_buf_a = None
_buf_b = None
_load_count = 0     # how many moves stored so far (LOADING phase)
_idx_a = 0          # execution pointer for turret A (RUNNING phase)
_idx_b = 0          # execution pointer for turret B (RUNNING phase)
_total = 0

# Memory guard: refuse BEGIN if free bytes < total*movesize + this headroom.
# 24 bytes/move (12 per turret: 3 ints * 4 bytes). Headroom for the rest of the system.
_MOVE_BYTES = 24
_HEADROOM = 1_000_000


def _set_state(s):
    global _state
    _state = s
    state.job_state = s


def status():
    # For STAT frames. Returns (state, n_done, total).
    # n_done during RUNNING = min of both indices (moves both turrets have fully
    # consumed); during LOADING = _load_count.
    if _state == RUNNING:
        return (_state, min(_idx_a, _idx_b), _total)
    return (_state, _load_count, _total)


def begin(total):
    # Returns True if buffers allocated and state -> LOADING.
    # Returns False if OOM (state stays IDLE, no partial alloc left behind).
    global _buf_a, _buf_b, _load_count, _idx_a, _idx_b, _total
    if _state != IDLE:
        return False
    if total <= 0:
        return False

    needed = total * _MOVE_BYTES + _HEADROOM
    free = gc.mem_free()
    # Advisory guard: if clearly not enough, refuse. On SPIRAM builds gc.mem_free()
    # reports total free (heap may span PSRAM). If PSRAM weren't mapped this would
    # be tiny and we'd refuse large jobs -- which is the right call.
    if free < needed:
        return False

    try:
        # Build arrays by extending a small seed -- avoids creating a huge
        # intermediate list ([0] * N) which can OOM before array() is ever
        # called. array.extend with a generator is memory-efficient.
        _buf_a = array.array('i')
        _buf_b = array.array('i')
        # Extend in blocks of 1024 to avoid a single giant allocation.
        remaining = total * 3
        block = array.array('i', [0] * 1024)
        while remaining > 0:
            n = min(1024, remaining)
            _buf_a.extend(block[:n])
            _buf_b.extend(block[:n])
            remaining -= n
    except:
        _buf_a = None
        _buf_b = None
        return False

    _load_count = 0
    _idx_a = 0
    _idx_b = 0
    _total = total
    _set_state(LOADING)
    return True


def store(i, ax, ay, al, bx, by, bl):
    # Store one move-pair at index i. Returns True on success.
    # Silently ignores out-of-range or wrong-state writes (caller checks seq).
    if _state != LOADING or i < 0 or i >= _total:
        return False
    try:
        base = i * 3
        _buf_a[base] = ax
        _buf_a[base + 1] = ay
        _buf_a[base + 2] = al
        _buf_b[base] = bx
        _buf_b[base + 1] = by
        _buf_b[base + 2] = bl
        return True
    except IndexError:
        return False


def advance_loaded(n):
    # Called by ws.handle_frame after storing a chunk of n moves in order.
    # When loaded count reaches total, flip to READY.
    global _load_count
    if _state != LOADING:
        return
    _load_count += n
    if _load_count >= _total:
        _load_count = _total
        _set_state(READY)


def go():
    # Client says "start drawing". Only valid from READY (everything loaded).
    # Returns True if state -> RUNNING.
    global _idx_a, _idx_b
    if _state != READY:
        return False
    _idx_a = 0
    _idx_b = 0
    _set_state(RUNNING)
    return True


def next_move(turret_key):
    if _state != RUNNING:
        return None
    if turret_key == "A":
        buf = _buf_a
        if buf is None or _idx_a >= _total:
            return None
        base = _idx_a * 3
        try:
            mv = (buf[base], buf[base + 1], buf[base + 2])
        except IndexError:
            return None
        _advance_a()
        return mv
    elif turret_key == "B":
        buf = _buf_b
        if buf is None or _idx_b >= _total:
            return None
        base = _idx_b * 3
        try:
            mv = (buf[base], buf[base + 1], buf[base + 2])
        except IndexError:
            return None
        _advance_b()
        return mv
    return None


def _advance_a():
    global _idx_a
    _idx_a += 1


def _advance_b():
    global _idx_b
    _idx_b += 1


def is_running():
    # Stays RUNNING while any turret still has moves to fetch OR is still
    # executing its last fetched move. The main loop calls check_done() each
    # tick to flip to DONE once both turrets are idle and exhausted.
    return _state == RUNNING


def check_done():
    # Called by the main loop every tick when RUNNING. Returns True when both
    # turrets have consumed all their moves (indices at total). The main loop
    # also checks neither turret is still moving before calling finish().
    if _state != RUNNING:
        return False
    if _idx_a >= _total and _idx_b >= _total:
        return True
    return False


def finish():
    # Called by the main loop to flip RUNNING -> DONE.
    if _state == RUNNING:
        _set_state(DONE)


def repeat():
    # Re-run the last completed job from its existing PSRAM buffer without
    # re-uploading. Only valid from DONE (buffers still held until a new
    # BEGIN or CLEAR frees them).
    global _idx_a, _idx_b
    if _state != DONE:
        return False
    _idx_a = 0
    _idx_b = 0
    _set_state(RUNNING)
    return True


def clear():
    # Abort from any phase. Free buffers, reset to IDLE.
    global _buf_a, _buf_b, _load_count, _idx_a, _idx_b, _total
    _buf_a = None
    _buf_b = None
    _load_count = 0
    _idx_a = 0
    _idx_b = 0
    _total = 0
    _set_state(IDLE)
    # Encourage GC to reclaim the big arrays now, not at the next job's BEGIN.
    gc.collect()
