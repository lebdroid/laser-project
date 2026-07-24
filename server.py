import network
import socket
import time
import binascii
import hashlib

import state
import job
import led
from ws import send_ws_frame, read_ws_frame, handle_frame, EOF
from netconf import SSID, PASSWORD


def web_server_thread(turrets):
    wlan = network.WLAN(network.STA_IF)
    wlan.active(True)
    wlan.connect(SSID, PASSWORD)
    while not wlan.isconnected():
        time.sleep_ms(500)

    s = socket.socket()
    s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    s.bind(('0.0.0.0', 80))
    s.listen(5)

    while True:
        conn = None
        try:
            conn, addr = s.accept()
            req = b""
            while b"\r\n\r\n" not in req:
                chunk = conn.recv(512)
                if not chunk:
                    break
                req += chunk

            headers_part = req.split(b"\r\n\r\n")[0].decode('utf-8')

            if "Upgrade: websocket" in headers_part:
                key = ""
                for line in headers_part.split("\r\n"):
                    if "Sec-WebSocket-Key:" in line:
                        key = line.split(":")[1].strip()

                resp_key = binascii.b2a_base64(
                    hashlib.sha1((key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").encode()).digest()
                )[:-1].decode()
                conn.send(
                    f"HTTP/1.1 101 Switching Protocols\r\n"
                    f"Upgrade: websocket\r\n"
                    f"Connection: Upgrade\r\n"
                    f"Sec-WebSocket-Accept: {resp_key}\r\n\r\n".encode()
                )
                conn.settimeout(0.01)
                led.set_ws_connected(True)
                waiting_for_data = False
                last_stat = 0     # time of last STAT|RUNNING send (ms)
                done_sent = False

                # ---------- INITIAL ACK REMOVED ----------
                # (It caused duplicate chunk 0→3)

                while True:
                    job_st = job.status()[0]

                    # Legacy backpressure ACK: only when no job is active (IDLE).
                    # During LOADING/RUNNING, ACKs are handled per-chunk in
                    # handle_frame and progress is sent via STAT.
                    if job_st == job.IDLE:
                        len_a, len_b = 0, 0
                        if turrets["A"].lock.acquire(False):
                            len_a = len(turrets["A"].queue)
                            turrets["A"].lock.release()
                        if turrets["B"].lock.acquire(False):
                            len_b = len(turrets["B"].queue)
                            turrets["B"].lock.release()

                        ACK_THRESHOLD = 50
                        if len_a < ACK_THRESHOLD and len_b < ACK_THRESHOLD and not waiting_for_data:
                            if send_ws_frame(conn, f"ACK|{state.last_received_seq}"):
                                waiting_for_data = True
                            else:
                                break

                    # Best-effort progress during RUNNING (every ~1s of motion).
                    elif job_st == job.RUNNING:
                        done_sent = False  # reset so the next DONE re-announces
                        now = time.ticks_ms()
                        if time.ticks_diff(now, last_stat) > 1000:
                            st, n, total = job.status()
                            try:
                                send_ws_frame(conn, f"STAT|{st}|{n}|{total}")
                            except:
                                pass
                            last_stat = now

                    # When the job flips to DONE, announce it once.
                    # Buffers stay allocated so REPEAT can re-run without uploading.
                    elif job_st == job.DONE:
                        if not done_sent:
                            st, n, total = job.status()
                            try:
                                send_ws_frame(conn, f"STAT|{st}|{n}|{total}")
                            except:
                                pass
                            done_sent = True

                    frame = read_ws_frame(conn)
                    if frame is EOF:
                        break
                    if frame is None:
                        time.sleep_ms(5)
                        continue

                    # Any received frame means data flowed, so the previous ACK is
                    # satisfied and we may ACK again. This prevents an interleaved
                    # M|/V|/CAL|/GET_CFG from leaving waiting_for_data=True and
                    # stalling the S| stream indefinitely. handle_frame may still
                    # override (e.g. CLEAR sets True after ACKing -1).
                    waiting_for_data = False

                    wf, should_break = handle_frame(frame, conn, turrets)
                    if wf is not None:
                        waiting_for_data = wf
                    if should_break:
                        break

                    time.sleep_ms(1)

                try:
                    conn.close()
                except:
                    pass
                led.set_ws_connected(False)
            else:
                conn.send("HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nConnection: close\r\n\r\n".encode())
                try:
                    with open('index.html', 'r') as f:
                        while True:
                            chunk = f.read(1024)
                            if not chunk:
                                break
                            conn.send(chunk.encode())
                except:
                    pass
                conn.close()
        except:
            if conn:
                try:
                    conn.close()
                except:
                    pass
            led.set_ws_connected(False)
