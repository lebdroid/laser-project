#!/usr/bin/env python3
import os
import subprocess
import sys

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
ROOT_DIR = os.path.dirname(SCRIPT_DIR)


def run(cmd, cwd=None):
    print(f"  -> {' '.join(cmd)}")
    result = subprocess.run(cmd, cwd=cwd)
    if result.returncode != 0:
        print(f"Error: command failed: {' '.join(cmd)}")
        sys.exit(1)
    return result


def main():
    os.chdir(ROOT_DIR)

    print("Building index.html from web/ sources...")
    run([sys.executable, os.path.join(SCRIPT_DIR, "build_html.py")])

    files = [
        "main.py",
        "config_store.py",
        "calib.py",
        "state.py",
        "turret.py",
        "ws.py",
        "server.py",
        "job.py",
        "led.py",
        "index.html",
    ]

    print(f"Uploading {len(files)} files to ESP32...")
    for f in files:
        path = os.path.join(ROOT_DIR, f)
        if not os.path.isfile(path):
            print(f"Error: File '{path}' not found. Aborting.")
            sys.exit(1)
        run(["mpremote", "cp", path, ":"])

    answer = input("Upload config.json (overwrites the device's current calibration)? [y/N] ")
    if answer.strip().lower() in ("y", "yes"):
        config_path = os.path.join(ROOT_DIR, "config.json")
        if not os.path.isfile(config_path):
            print("Warning: config.json not found, skipping.")
        else:
            print("  -> mpremote cp " + config_path + " :")
            res = subprocess.run(["mpremote", "cp", config_path, ":"])
            if res.returncode != 0:
                print("Failed to upload: config.json (continuing anyway)")

    answer = input("Upload netconf.py (WiFi credentials)? [y/N] ")
    if answer.strip().lower() in ("y", "yes"):
        netconf_path = os.path.join(ROOT_DIR, "netconf.py")
        if not os.path.isfile(netconf_path):
            print("Warning: netconf.py not found, skipping.")
        else:
            print("  -> mpremote cp " + netconf_path + " :")
            res = subprocess.run(["mpremote", "cp", netconf_path, ":"])
            if res.returncode != 0:
                print("Failed to upload: netconf.py (continuing anyway)")

    print("All files uploaded. Resetting ESP32...")
    result = subprocess.run(["mpremote", "reset"])
    if result.returncode == 0:
        print("Done. ESP32 is running.")
    else:
        print("Warning: Reset command failed or device disconnected early.")


if __name__ == "__main__":
    main()
