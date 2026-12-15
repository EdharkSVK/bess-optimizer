"""Reproducibility metadata for saved runs and exact reuse of complete design scores."""
from hashlib import sha256
import json
from pathlib import Path

import scipy

from .engine import solver_info


def digest(value):
    return sha256(json.dumps(value, sort_keys=True, allow_nan=False, separators=(",", ":")).encode()).hexdigest()


def model_hash():
    sources = ("engine", "joint", "reserve", "hybrid", "btm", "solar_search", "pv_search", "continuous_project", "profiles", "presets", "solar_inputs", "economics", "auto_size", "refinement")
    return sha256(b"".join(Path(__file__).with_name(k+".py").read_bytes() for k in sources)).hexdigest()


def manifest(study, context):
    prices = {d: {m: (v.product_minutes, v.prices) for m,v in markets.items()} for d,markets in study.days.items()}
    policy = context.get("operation")
    info = dict(version="1.12.3", model=model_hash(), timezone=study.timezone, prices=digest(prices),
                dates=digest(list(study.days)), days=len(prices), services=digest(context.get("joint")),
                policy=policy or "sequential-empty-daily", products=sorted({f"{m}:{v.product_minutes}"
                    for day in study.days.values() for m,v in day.items()}),
                solver=scipy.__version__ if policy else solver_info())
    return dict(info, digest=digest(info))
