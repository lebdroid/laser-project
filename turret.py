import machine

import state
import calib


# 8-step half-stepping sequence for the stepper motors
SEQ = [
    [1, 0, 0, 0],  # phase 0
    [1, 1, 0, 0],  # phase 1
    [0, 1, 0, 0],  # phase 2
    [0, 1, 1, 0],  # phase 3
    [0, 0, 1, 0],  # phase 4
    [0, 0, 1, 1],  # phase 5
    [0, 0, 0, 1],  # phase 6
    [1, 0, 0, 1],  # phase 7
]

class Turret:
    def __init__(self, name, pan_pins, tilt_pins, laser_pin, cfg_key, thread_lock):
        self.name = name
        self.cfg_key = cfg_key
        self.lock = thread_lock
        self.pan = [machine.Pin(p, machine.Pin.OUT) for p in pan_pins]
        self.tilt = [machine.Pin(p, machine.Pin.OUT) for p in tilt_pins]
        self.laser = machine.Pin(laser_pin, machine.Pin.OUT)
        self.laser.value(0)
        
        self.x, self.y = 0, 0
        self.px, self.py = 0, 0        # motor phases
        self.tx, self.ty = 0, 0
        self.dx, self.dy = 0, 0
        self.sx, self.sy = 0, 0
        self.err = 0
        self.is_moving = False
        self.motors_released = True
        
        self.queue = []
        self.stuck_counter = 0
        self.stuck_limit = 100000
        self._release_requested = False
        self.release_motors()
            
    def set_target(self, target_x, target_y, laser_state, is_raw=False):
        # is_raw=True only for the manual-jog path (calibration wizard)
        # to bypass the map. Job/drawing moves always go through calib.map().
        if is_raw:
            self.tx = int(target_x)
            self.ty = int(target_y)
        else:
            self.tx, self.ty = calib.map(self.cfg_key, target_x, target_y)
        
        try:
            self.laser.value(laser_state)
        except:
            pass
        
        # Zero-move protection (avoids infinite is_moving when dx=dy=0)
        if self.tx == self.x and self.ty == self.y:
            self.is_moving = False
            return
        
        self.dx = abs(self.tx - self.x)
        self.dy = abs(self.ty - self.y)
        self.sx = 1 if self.x < self.tx else -1
        self.sy = 1 if self.y < self.ty else -1
        self.err = (self.dx if self.dx > self.dy else -self.dy) // 2
        self.is_moving = True
        self.motors_released = False

    def step_motor(self, motor_pins, phase, direction):
        phase = (phase + direction) % 8
        step_vals = SEQ[phase]
        for i in range(4):
            motor_pins[i].value(step_vals[i])
        return phase

    def release_motors(self):
        for i in range(4):
            self.pan[i].value(0)
            self.tilt[i].value(0)
        self.motors_released = True

    def update(self, next_move=None):
        if self._release_requested:
            self.release_motors()
            self._release_requested = False
            self.is_moving = False
            return

        if not self.is_moving:
            self.stuck_counter = 0          # reset watchdog
            nxt = None
            raw = False
            if next_move is not None:
                nxt = next_move
            elif self.lock.acquire(False):
                try:
                    if len(self.queue) > 0:
                        nxt = self.queue.pop(0)
                        raw = state.RAW_JOG
                finally:
                    self.lock.release()
            if nxt is not None:
                self.set_target(nxt[0], nxt[1], nxt[2], is_raw=raw)
            return

        self.stuck_counter += 1
        if self.stuck_counter > self.stuck_limit:       # <-- WATCHDOG
            print(f"!! {self.name} STUCK – watchdog fired, clearing queue")
            self.is_moving = False
            self.release_motors()
            if self.lock.acquire(True):
                self.queue = []
                self.lock.release()
            return

        prev_x, prev_y = self.x, self.y
        e2 = self.err
        if e2 > -self.dx and self.x != self.tx:
            self.err -= self.dy
            self.x += self.sx
            self.px = self.step_motor(self.pan, self.px, self.sx)

        if e2 < self.dy and self.y != self.ty:
            self.err += self.dx
            self.y += self.sy
            self.py = self.step_motor(self.tilt, self.py, self.sy)

        # Only count as stuck if no progress was actually made this tick.
        if self.x != prev_x or self.y != prev_y:
            self.stuck_counter = 0
            
        if self.x == self.tx and self.y == self.ty:
            self.is_moving = False
