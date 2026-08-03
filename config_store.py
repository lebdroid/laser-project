import json
import os


DEFAULT_CONFIG = {
    "canvas": [130, 130],
    "A": {"corners": {"tr": [0, 0], "tl": [0, 0], "bl": [0, 0], "br": [0, 0]}},
    "B": {"corners": {"tr": [0, 0], "tl": [0, 0], "bl": [0, 0], "br": [0, 0]}}
}

def load_config():
    # Deep-merge a (possibly old or partial) config.json over the defaults.
    # Unknown/stray keys from legacy skew files are intentionally dropped —
    # only keys present in DEFAULT_CONFIG are carried over, and nested dicts
    # are merged field-by-field. Returns DEFAULT_CONFIG on any error so a
    # corrupt file can never crash the boot.
    try:
        with open('config.json', 'r') as f:
            loaded = json.load(f)
        out = {}
        for k, v in DEFAULT_CONFIG.items():
            if isinstance(v, dict):
                merged = dict(v)
                if k in loaded and isinstance(loaded[k], dict):
                    for sk in v:
                        if sk in loaded[k]:
                            merged[sk] = loaded[k][sk]
                out[k] = merged
            else:
                out[k] = loaded.get(k, v)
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