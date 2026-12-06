"""Fingerprints of calculation code only; never inspect local credentials."""
import hashlib
from pathlib import Path


def model_files():
    root = Path(__file__).parent
    return {name: hashlib.sha256((root / name).read_bytes()).hexdigest()
            for name in ('btm.py', 'sizing.py', 'hybrid.py', 'presets.py', 'profiles.py', 'domain.py', 'solar_api.py')}
