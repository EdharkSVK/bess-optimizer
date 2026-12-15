"""Versioned, local hourly profile catalog."""
from __future__ import annotations

import csv
import gzip
import math
from datetime import datetime, timedelta, timezone
from functools import lru_cache
from pathlib import Path

import numpy as np

UTC = timezone.utc
HOUR = timedelta(hours=1)
DATA = Path(__file__).with_name("profile_data")
TECHNOLOGIES = {
    "industrial": ("60", "Industrial rooftop"),
    "residential": ("61", "Residential rooftop"),
    "fixed": ("62", "Utility fixed-tilt"),
    "tracking": ("63", "Utility single-axis tracking"),
}
PV_SOURCE = {
    "name": "Copernicus Climate Change Service / ECMWF and ENTSO-E",
    "version": "PECD v4.2 FV1 · ERA5 historical reanalysis · Czechia (NUTS 0)",
    "url": "https://doi.org/10.24381/cds.f323c5ec",
    "license": "CC BY 4.0",
    "unit": "MW/MWp",
}
LOAD_SOURCE = {
    "name": "Fritz Braeuer · 30 German industrial site profiles, 2017",
    "url": "https://doi.org/10.5281/zenodo.3899018",
    "license": "CC BY 4.0",
    "sourceMd5": "a79655288e18f84dddb242134353ab2f",
    "notes": "Interval ends interpreted in Europe/Berlin. Both fall-back occurrences are retained. "
    "Non-existent spring-forward intervals excluded. 25 missing year-end hours use the previous "
    "week at the same hour. Local New Year's first hour wraps to the last UTC hour of the template.",
}


def year_start(year):
    return datetime(year, 1, 1, tzinfo=UTC)


def year_hours(year):
    return (year_start(year + 1) - year_start(year)) // HOUR


def utc_timestamp(value):
    stamp = datetime.fromisoformat(value.strip().replace("Z", "+00:00"))
    return stamp.replace(tzinfo=UTC) if stamp.tzinfo is None else stamp.astimezone(UTC)


def validate_pv_rows(rows, year):
    tokens = []
    start = year_start(year)
    for index, (stamp, token) in enumerate(rows):
        if stamp != start + index * HOUR:
            raise ValueError(f"Missing, duplicate or off-grid PV timestamp near {stamp.isoformat()}.")
        factor = float(token)
        if not math.isfinite(factor) or factor < 0:
            raise ValueError(f"Invalid capacity factor at {stamp.isoformat()}.")
        tokens.append(token.strip())
    if len(tokens) != year_hours(year):
        raise ValueError(f"Expected {year_hours(year)} hourly values in {year}, got {len(tokens)}.")
    return tokens


class ProfileCatalog:
    def __init__(self, path=DATA):
        self.path = Path(path)

    def years(self):
        available = [{int(p.name.split('.')[0].rsplit('-', 1)[-1])
                      for p in self.path.glob(f'pv-{tech}-[0-9][0-9][0-9][0-9].csv.gz')}
                     for tech in TECHNOLOGIES]
        return sorted(set.intersection(*available))[-10:]

    def pv_path(self, tech, year):
        if tech not in TECHNOLOGIES or year not in self.years():
            raise KeyError(f"Czech PV profile for {tech} / {year} is unavailable.")
        return self.path / f"pv-{tech}-{year}.csv.gz"

    @lru_cache(maxsize=48)
    def pv(self, tech, year):
        path = self.pv_path(tech, year)
        with gzip.open(path, "rt", newline="") as source:
            rows = csv.DictReader(source)
            values = validate_pv_rows(((utc_timestamp(r["datetime"]), r["capacity_factor"]) for r in rows), year)
        array = np.array(values, dtype=float)
        array.flags.writeable = False
        return array

    @lru_cache(maxsize=4)
    def loads(self):
        with np.load(self.path / "load-de-2017.npz", allow_pickle=False) as pack:
            sites = tuple(pack["sites"].tolist())
            hourly = pack["hourly"]
        if (len(sites) != 30 or len(set(sites)) != 30 or hourly.shape != (30, year_hours(2017))
                or not np.isfinite(hourly).all() or (hourly < 0).any() or (hourly.sum(axis=1) <= 0).any()):
            raise ValueError("The local German load catalog is invalid.")
        hourly.flags.writeable = False
        return dict(zip(sites, hourly, strict=True))

    def load_input(self, key):
        from .presets import PRESETS, VERSION, method, source_pack
        if key in PRESETS:
            pack = source_pack(self, key)
            if pack is None:
                raise ValueError(f"{key} is unavailable.")
            label, kind, description = PRESETS[key]
            return pack["hourly"], dict(id=key, label=label, kind=kind, description=description,
                                        version=VERSION, method=method(key),
                                        source={k:v for k,v in pack.items() if k != "hourly"})
        return self.loads()[key], dict(id=key, label=key+" (2017)", kind="measured",
                                       version=VERSION, method=method(key),
                                       source=dict(LOAD_SOURCE, sourceYear=2017, wrappedLocalStart=True, source=LOAD_SOURCE["name"]))

    def load_for(self, site, year, annual):
        values, source = self.load_input(site)
        return replay_load(values, year, annual, source)

    def metadata(self):
        from .presets import metadata
        return {
            "years": self.years(),
            "targetYears": [2016, 2025], "presets": metadata(self),
            "technologies": [{"id": tech, "label": label} for tech, (_, label) in TECHNOLOGIES.items()],
            "pvSource": PV_SOURCE, "loadSource": LOAD_SOURCE,
            "loadSites": list(self.loads()) if (self.path / "load-de-2017.npz").is_file() else [],
        }


def replay_load(hourly, year, annual_mwh, source=None):
    """Missing metadata denotes the positional replay used in V1.11 snapshots."""
    if source:
        from .presets import map_hours
        mapped = map_hours(hourly, source, year)
        total = mapped.sum()
        if total <= 0 or not math.isfinite(total):
            raise ValueError("Calendar replay has no positive consumption for this year.")
        return mapped * (annual_mwh / total)
    extra = (31 + 28) * 24
    if year_hours(year) > len(hourly):
        hourly = np.concatenate((hourly[:extra], hourly[extra - 24:extra], hourly[extra:]))
    elif year_hours(year) < len(hourly):
        hourly = np.concatenate((hourly[:extra], hourly[extra + 24:]))
    return hourly * (annual_mwh / hourly.sum())
