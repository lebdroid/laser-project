import struct
import json
import time

import state
import config_store
import job
import led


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
            return unmasked.decode('utf-8')
        return payload.decode('utf-8')
    except:
        return None

def handle_frame(frame, conn, turrets):
    # Returns (waiting_for_data_or_None, should_break).
    # waiting_for_data: None = no change, True/False = set it.
    # should_break: True = break the WS loop (socket error).

    if frame.startswith("V|"):
        try:
            v = int(frame.split('|')[1])
            if 200 <= v <= 100000:
                state.STEP_INTERVAL = v
        except:
            pass
        return (None, False)

    elif frame.startswith("CAL|"):
        parts = frame.split('|')
        if len(parts) == 4:
            t_key, direction, val_str = parts[1], parts[2], parts[3]
            try:
                config_store.SYS_CONFIG[t_key][direction] = float(val_str)
                config_store.save_config(config_store.SYS_CONFIG)
                send_ws_frame(conn, f"CFG|{json.dumps(config_store.SYS_CONFIG)}")
            except:
                pass
        return (None, False)

    elif frame == "GET_CFG":
        send_ws_frame(conn, f"CFG|{json.dumps(config_store.SYS_CONFIG)}")
        return (None, False)

    elif frame.startswith("BEGIN|"):
        try:
            total = int(frame.split('|')[1])
        except:
            return (None, False)
        print(f"[BEGIN] total={total}")
        if job.status()[0] == job.DONE:
            job.clear()
        ok = job.begin(total)
        if ok:
            state.last_received_seq = -1
            led.set_state("loading")
            print(f"[BEGIN] OK, sending ACK|0")
            send_ws_frame(conn, "ACK|0")
            return (None, False)
        else:
            print(f"[BEGIN] FAILED (OOM?), sending STAT|ERROR|mem")
            send_ws_frame(conn, "STAT|ERROR|mem")
            return (None, False)

    elif frame == "GO":
        print(f"[GO] job state={job.status()[0]}")
        ok = job.go()
        if ok:
            led.set_state("running")
        print(f"[GO] result={ok}, job state={job.status()[0]}")
        return (None, False)

    elif frame == "REPEAT":
        ok = job.repeat()
        if ok:
            led.set_state("running")
        return (None, False)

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
                    t.lock.acquire()
                    t.is_moving = False
                    t.queue = []
                    t._release_requested = True
                    t.lock.release()
                    t.release_motors()
        except:
            pass
        return (None, False)

    elif frame.startswith("S|"):
        # Job-loading path: if device is in LOADING or READY state, handle as
        # job chunk with sequence checking + ACK/NACK. READY means the load
        # already completed (all chunks received) — a duplicate chunk arriving
        # after completion must still get an ACK so the client can move on to GO.
        # Otherwise (IDLE/RUNNING/DONE) fall back to legacy direct-to-queue.
        if job.status()[0] in (job.LOADING, job.READY):
            return _handle_s_chunk(frame, conn)

        # Legacy path: push directly to turret queues (no seq check).
        lines = frame.split('\n')
        parsed_a = []
        parsed_b = []
        local_seq = state.last_received_seq
        for line in lines:
            if not line.startswith("S|"):
                continue
            parts = line.split('|')
            if len(parts) == 4:
                local_seq = int(parts[1])
                ax, ay, al = map(int, parts[2].split(','))
                bx, by, bl = map(int, parts[3].split(','))
                parsed_a.append((ax, ay, al))
                parsed_b.append((bx, by, bl))
        if parsed_a:
            turrets["A"].lock.acquire()
            turrets["A"].queue.extend(parsed_a)
            turrets["A"].lock.release()
        if parsed_b:
            turrets["B"].lock.acquire()
            turrets["B"].queue.extend(parsed_b)
            turrets["B"].lock.release()
        state.last_received_seq = local_seq
        return (False, False)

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
        try:
            send_ws_frame(conn, f"ACK|{state.last_received_seq}")
            return (True, False)
        except:
            return (None, True)

    return (None, False)


def _handle_s_chunk(frame, conn):
    # Parse a chunk of S|i|ax,ay,al|bx,by,bl lines (newline-joined in one WS
    # frame). The first line's seq must equal last_received_seq + 1 (next
    # expected). On match: store all, advance, ACK|<new_expected>. On duplicate:
    # re-ACK current expected (dedup, don't store). On gap: NACK|<expected>.
    try:
        lines = frame.split('\n')
        parsed = []
        first_seq = None
        for line in lines:
            if not line.startswith("S|"):
                continue
            parts = line.split('|')
            if len(parts) == 4:
                seq = int(parts[1])
                if first_seq is None:
                    first_seq = seq
                try:
                    ax, ay, al = map(int, parts[2].split(','))
                    bx, by, bl = map(int, parts[3].split(','))
                except ValueError:
                    print(f"[S_CHUNK] PARSE FAIL line: {line}")
                    raise
                parsed.append((seq, ax, ay, al, bx, by, bl))
    except Exception as e:
        print(f"[S_CHUNK] parse error: {e}")
        return (None, False)

    if not parsed:
        print("[S_CHUNK] no parsed lines")
        return (None, False)

    expected = state.last_received_seq + 1
    print(f"[S_CHUNK] first_seq={first_seq} expected={expected} lines={len(parsed)} job={job.status()[0]}")
    
    if first_seq == expected:
        for seq, ax, ay, al, bx, by, bl in parsed:
            ok = job.store(seq, ax, ay, al, bx, by, bl)
            if not ok:
                print(f"[S_CHUNK] store FAILED at seq={seq}")
        last_seq = parsed[-1][0]
        job.advance_loaded(len(parsed))
        state.last_received_seq = last_seq
        ack = f"ACK|{state.last_received_seq + 1}"
        print(f"[S_CHUNK] sending {ack}, job={job.status()[0]}")
        for attempt in range(5):
            if send_ws_frame(conn, ack):
                print(f"[S_CHUNK] ACK sent OK (attempt {attempt+1})")
                break
            print(f"[S_CHUNK] ACK send failed (attempt {attempt+1})")
            time.sleep_ms(10)
        return (None, False)
    elif first_seq <= state.last_received_seq:
        ack = f"ACK|{expected}"
        print(f"[S_CHUNK] duplicate, sending {ack}")
        for attempt in range(5):
            if send_ws_frame(conn, ack):
                break
            time.sleep_ms(10)
        return (None, False)
    else:
        nack = f"NACK|{expected}"
        print(f"[S_CHUNK] gap, sending {nack}")
        for attempt in range(5):
            if send_ws_frame(conn, nack):
                break
            time.sleep_ms(10)
        return (None, False)
