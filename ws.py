import struct
import json
import time

import state
import config_store
import job
import led
import calib


class _EOF:
    pass


# Sentinel: returned by read_ws_frame when the TCP connection is closed.
# Distinguished from None (which means "no data yet, keep waiting").
EOF = _EOF()


def safe_parse_coord(line, key):
    if key not in line:
        return None
    try:
        parts = line.split(key)[1].strip()
        num_str = ""
        for char in parts:
            if char.isdigit() or char == '-':
                num_str += char
            else:
                break
        return int(num_str) if num_str else None
    except Exception:
        return None

def send_ws_frame(conn, text):
    # Returns True on success, False if the send failed (socket closed/buffer full).
    payload = text.encode('utf-8')
    length = len(payload)
    header = bytearray([0x81])
    if length < 126:
        header.append(length)
    elif length < 65536:
        header.append(126)
        header.extend(struct.pack(">H", length))
    else:
        header.append(127)
        header.extend(struct.pack(">Q", length))
    frame = bytes(header) + payload
    try:
        total = 0
        while total < len(frame):
            sent = conn.send(frame[total:])
            if sent == 0:
                break
            total += sent
        return total == len(frame)
    except:
        return False

def _recv_exact(conn, n):
    # Loop recv until exactly n bytes collected. TCP may return partial reads,
    # especially for large frames (e.g. 100-line stream chunks). The socket has
    # a short timeout (0.01s) so recv may raise ETIMEDOUT mid-frame when no new
    # bytes have arrived yet.
    #
    # If we have ZERO bytes so far and recv times out, return None so the server
    # loop can do other work (send STAT, check queues). But if we're MID-FRAME
    # (have some bytes), we MUST keep retrying — returning None here would
    # corrupt the WS stream (next read starts a "new" frame mid-payload).
    buf = b""
    while len(buf) < n:
        try:
            chunk = conn.recv(n - len(buf))
        except OSError:
            if len(buf) == 0:
                return None  # nothing yet, let server loop run
            time.sleep_ms(1)
            continue
        except:
            return None
        if not chunk:
            return EOF  # connection closed (TCP FIN)
        buf += chunk
    return buf

def read_ws_frame(conn):
    try:
        header = _recv_exact(conn, 2)
        if header is EOF:
            return EOF
        if header is None:
            return None
        b1, b2 = header[0], header[1]
        opcode = b1 & 0x0F
        masked = b2 & 0x80
        length = b2 & 0x7F
        
        if length == 126:
            ext = _recv_exact(conn, 2)
            if ext is EOF:
                return EOF
            if ext is None:
                return None
            length = struct.unpack(">H", ext)[0]
        elif length == 127:
            ext = _recv_exact(conn, 8)
            if ext is EOF:
                return EOF
            if ext is None:
                return None
            length = struct.unpack(">Q", ext)[0]

        mask = _recv_exact(conn, 4) if masked else None
        if masked and mask is EOF:
            return EOF
        if masked and mask is None:
            return None
            
        payload = _recv_exact(conn, length)
        if payload is EOF:
            return EOF
        if payload is None:
            return None
        
        if masked:
            unmasked = bytearray(length)
            for i in range(length):
                unmasked[i] = payload[i] ^ mask[i % 4]
            payload = bytes(unmasked)

        # Dispatch by opcode:
        #   0x1 = text frame -> decode utf-8, return string
        #   0x2 = binary frame -> return raw bytes (caller checks isinstance)
        #   0x8 = close -> return EOF so the server loop breaks and re-accepts
        #   0x9 = ping -> auto-reply with pong (0xA) and return None (skip)
        #   0xA = pong -> ignore (return None)
        #   0x0 = continuation -> not supported, treat as EOF
        if opcode == 0x1:
            return payload.decode('utf-8')
        elif opcode == 0x2:
            return payload  # raw bytes
        elif opcode == 0x8:
            return EOF
        elif opcode == 0x9:
            try:
                send_ws_frame_raw(conn, b'\x8a' + bytes([len(payload)]), payload)
            except:
                pass
            return None
        elif opcode == 0xA:
            return None
        else:
            return EOF
    except:
        return None


def send_ws_frame_raw(conn, header_bytes, payload):
    """Send a raw WS frame (for pong replies). No mask, no encoding."""
    try:
        frame = header_bytes + payload
        total = 0
        while total < len(frame):
            sent = conn.send(frame[total:])
            if sent == 0:
                break
            total += sent
    except:
        pass

def handle_frame(frame, conn, turrets):
    # Returns True to break the WS loop (socket error), False otherwise.

    # Binary frames (opcode 0x2) carry S| chunk data in compact binary form.
    # Text frames (opcode 0x1) carry all control commands (BEGIN/GO/etc).
    if isinstance(frame, bytes):
        return _handle_binary_chunk(frame, conn)

    if frame.startswith("V|"):
        try:
            v = int(frame.split('|')[1])
            if 200 <= v <= 100000:
                state.STEP_INTERVAL = v
        except:
            pass
        return False

    elif frame == "GET_CFG":
        send_ws_frame(conn, f"CFG|{json.dumps(config_store.SYS_CONFIG)}")
        return False

    elif frame.startswith("SETCAL|"):
        # SETCAL|<t>|<corner>  — read the turret's current stepper position
        # (measured relative to Home, step 0) and persist it as that corner.
        try:
            parts = frame.split('|')
            t_key = parts[1].strip().upper()
            corner = parts[2].strip().lower()
            if t_key in ("A", "B"):
                cur = turrets[t_key]
                # x/y are updated by the main thread only; single reads are
                # atomic, no lock needed.
                calib.set_corner(t_key, corner, cur.x, cur.y)
                send_ws_frame(conn, f"CFG|{json.dumps(config_store.SYS_CONFIG)}")
        except:
            pass
        return False

    elif frame.startswith("SETCANVAS|"):
        try:
            parts = frame.split('|')
            calib.set_canvas(int(parts[1]), int(parts[2]))
        except:
            pass
        return False

    elif frame.startswith("RAW|"):
        try:
            state.RAW_JOG = frame.split('|')[1].strip() in ("1", "on", "true")
        except:
            pass
        return False

    elif frame.startswith("LED|"):
        # LED|<mode>|<brightness> where mode = auto/off/rainbow, brightness = 0-100
        try:
            parts = frame.split('|')
            mode = parts[1]
            brightness = int(parts[2]) if len(parts) > 2 else 20
            led.set_mode(mode)
            led.set_brightness(brightness / 100.0)
        except:
            pass
        return False

    elif frame.startswith("BEGIN|"):
        try:
            total = int(frame.split('|')[1])
        except:
            return False
        print(f"[BEGIN] total={total}")
        if job.status()[0] == job.DONE:
            job.clear()
        ok = job.begin(total)
        if ok:
            state.last_received_seq = -1
            led.set_state("loading")
            print(f"[BEGIN] OK, sending ACK|0")
            send_ws_frame(conn, "ACK|0")
            return False
        else:
            print(f"[BEGIN] FAILED (OOM?), sending STAT|ERROR|mem")
            send_ws_frame(conn, "STAT|ERROR|mem")
            return False

    elif frame == "GO":
        print(f"[GO] job state={job.status()[0]}")
        ok = job.go()
        if ok:
            led.set_state("running")
        print(f"[GO] result={ok}, job state={job.status()[0]}")
        return False

    elif frame == "REPEAT":
        ok = job.repeat()
        if ok:
            led.set_state("running")
        return False

    elif frame.startswith("M|"):
        try:
            _, cmd = frame.split("|", 1)
            target_str, gcode_str = cmd.split(":", 1)
            t_list = []
            if target_str == "A":
                t_list = [turrets["A"]]
            elif target_str == "B":
                t_list = [turrets["B"]]
            else:
                t_list = [turrets["A"], turrets["B"]]

            for t in t_list:
                g = gcode_str.upper()
                if "M3" in g:
                    t.laser.value(1)
                elif "M5" in g:
                    t.laser.value(0)
                elif "G0" in g or "G1" in g:
                    nx_val = safe_parse_coord(g, 'X')
                    ny_val = safe_parse_coord(g, 'Y')
                    nx = nx_val if nx_val is not None else t.x
                    ny = ny_val if ny_val is not None else t.y
                    t.lock.acquire()
                    t.queue.append((nx, ny, t.laser.value()))
                    t.lock.release()
                elif "HOME" in g:
                    t.lock.acquire()
                    t.x, t.y, t.tx, t.ty = 0, 0, 0, 0
                    t.dx, t.dy, t.err = 0, 0, 0
                    t.sx, t.sy = 0, 0
                    t.is_moving = False
                    t.queue = []
                    t.lock.release()
                elif "UNLOCK" in g:
                    job.clear()
                    for t in (turrets["A"], turrets["B"]):
                        t.lock.acquire()
                        t.is_moving = False
                        t.queue = []
                        t._release_requested = True
                        t.lock.release()
                        t.release_motors()
        except:
            pass
        return False

    elif frame == "CLEAR":
        job.clear()
        led.set_state("connected")
        turrets["A"].lock.acquire()
        turrets["A"].queue = []
        turrets["A"].is_moving = False
        turrets["A"].laser.value(0)
        turrets["A"].lock.release()
        turrets["B"].lock.acquire()
        turrets["B"].queue = []
        turrets["B"].is_moving = False
        turrets["B"].laser.value(0)
        turrets["B"].lock.release()
        state.last_received_seq = -1
        turrets["A"].release_motors()
        turrets["B"].release_motors()
        send_ws_frame(conn, f"ACK|{state.last_received_seq}")
        return False

    return False


def _handle_binary_chunk(frame, conn):
    # Binary S| chunk format:
    #   byte 0:       version = 0x01
    #   uint32 LE:    starting seq (bytes 1-4)
    #   uint16 LE:    move count N (bytes 5-6)
    #   N x 9 bytes per move:
    #     int16 LE:   ax
    #     int16 LE:   ay
    #     int16 LE:   bx
    #     int16 LE:   by
    #     byte:       bit 0 = laser A, bit 1 = laser B
    #
    # Only valid in LOADING/READY state. On seq match: store all, advance,
    # ACK|<next>. On duplicate: re-ACK. On gap: NACK|<expected>. ACKs/NACKs
    # are text frames.
    if job.status()[0] not in (job.LOADING, job.READY):
        return False

    if len(frame) < 7:
        return False

    try:
        version = frame[0]
        if version != 0x01:
            print(f"[BCHUNK] bad version {version}")
            return False
        start_seq = struct.unpack("<I", frame[1:5])[0]
        count = struct.unpack("<H", frame[5:7])[0]
    except:
        return False

    expected = state.last_received_seq + 1

    if start_seq == expected:
        # Store all moves
        base = 7
        for i in range(count):
            off = base + i * 9
            if off + 9 > len(frame):
                print(f"[BCHUNK] truncated at move {i}")
                break
            ax = struct.unpack("<h", frame[off:off + 2])[0]
            ay = struct.unpack("<h", frame[off + 2:off + 4])[0]
            bx = struct.unpack("<h", frame[off + 4:off + 6])[0]
            by = struct.unpack("<h", frame[off + 6:off + 8])[0]
            lasers = frame[off + 8]
            al = lasers & 0x01
            bl = (lasers >> 1) & 0x01
            job.store(start_seq + i, ax, ay, al, bx, by, bl)
        job.advance_loaded(count)
        state.last_received_seq = start_seq + count - 1
        ack = f"ACK|{state.last_received_seq + 1}"
        for attempt in range(5):
            if send_ws_frame(conn, ack):
                break
            time.sleep_ms(10)
        return False

    elif start_seq <= state.last_received_seq:
        # Duplicate chunk — re-ACK expected
        ack = f"ACK|{expected}"
        for attempt in range(5):
            if send_ws_frame(conn, ack):
                break
            time.sleep_ms(10)
        return False

    else:
        # Gap — NACK with expected seq
        nack = f"NACK|{expected}"
        for attempt in range(5):
            if send_ws_frame(conn, nack):
                break
            time.sleep_ms(10)
        return False
