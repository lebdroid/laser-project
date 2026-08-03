import time
import _thread

import state
import job
import led
from turret import Turret
from server import web_server_thread



# Separate locks to completely eliminate cross-thread deadlocks
lock_A = _thread.allocate_lock()
lock_B = _thread.allocate_lock()

# Pin map for ESP32-S3-N16R8. Changing hardware = edit these two lines.
turret_A = Turret("Top", [4, 5, 6, 7], [15, 16, 17, 18], 13, "A", lock_A)
turret_B = Turret("Bottom", [9, 10, 11, 12], [42, 41, 40, 39], 14, "B", lock_B)

turrets = {"A": turret_A, "B": turret_B}

led.init()

# Start the web server in a separate thread
_thread.start_new_thread(web_server_thread, (turrets,))

# Stepping loop (main thread). When a pre-loaded job is RUNNING, each turret
# pulls its next move from the job buffer (WiFi-independent) via update(next_move).
# Otherwise it pulls from its live queue (M|/G0 commands) as before. Each turret
# advances its own buffer index, so they run independently -- buildDualStream in
# the client already pads both arrays to equal length so they finish together.
while True:
    try:
        if job.is_running():
            if turret_A.is_moving:
                turret_A.update()
            else:
                mv = job.next_move("A")
                if mv is not None:
                    turret_A.update(mv)
            if turret_B.is_moving:
                turret_B.update()
            else:
                mv = job.next_move("B")
                if mv is not None:
                    turret_B.update(mv)
            # Only flip to DONE when both turrets are idle and all moves consumed.
            if not turret_A.is_moving and not turret_B.is_moving and job.check_done():
                job.finish()
                led.set_state("done")
        else:
            turret_A.update()
            turret_B.update()
    except Exception as e:
        print("[main] step error:", e)
    try:
        led.update()
    except Exception as e:
        print("[led] update error:", e)
    time.sleep_us(state.STEP_INTERVAL)
