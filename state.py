STEP_INTERVAL = 3000
last_received_seq = -1
job_state = "IDLE"  # mirrored by job._set_state(); read via state.job_state cross-thread
RAW_JOG = False  # True during calibration: manual jog bypasses the calibration map
