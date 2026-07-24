import json
import os


DEFAULT_CONFIG = {
    "A": {"up": 0.0, "down": 0.0, "right": 0.0, "left": 0.0,
          "scale_x_pos": 1.0, "scale_x_neg": 1.0,
          "scale_y_pos": 1.0, "scale_y_neg": 1.0},
    "B": {"up": 0.0, "down": 0.0, "right": 0.0, "left": 0.0,
          "scale_x_pos": 1.0, "scale_x_neg": 1.0,
          "scale_y_pos": 1.0, "scale_y_neg": 1.0}
}

def load_config():
    try:
        with open('config.json', 'r') as f:
            loaded = json.load(f)
        out = {}
        for k, v in DEFAULT_CONFIG.items():
            out[k] = dict(v)
            if k in loaded:
                out[k].update(loaded[k])
        return out
    except:
        return DEFAULT_CONFIG

def save_config(config_data):
    try:
        with open('config.json.tmp', 'w') as f:
            json.dump(config_data, f)
        os.rename('config.json.tmp', 'config.json')
    except Exception as e:
        print("Failed to save config:", e)

SYS_CONFIG = load_config()
