"""Calendar-aware, versioned screening proxies; never infer a measured site's shifts."""
from __future__ import annotations

from calendar import monthrange
from functools import lru_cache
import json
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

import numpy as np

from .profiles import HOUR, year_hours, year_start

VERSION = "prague-1.12"
ZONE = ZoneInfo("Europe/Prague")
PRESETS = {
    "manufacturing-1": ("One-shift manufacturing · LG 1 (2016)", "measured", "Braeuer 2016 LG 1; measured fluctuations, no synthetic shift schedule"),
    "manufacturing-2": ("Two-shift manufacturing · LG 6 (2016)", "measured", "Braeuer 2016 LG 6; measured fluctuations, no synthetic shift schedule"),
    "manufacturing-3": ("Three-shift manufacturing · LG 8 (2016)", "measured", "Braeuer 2016 LG 8; measured fluctuations, including weekend demand"),
    "retail": ("Retail · ELMAS non-food", "proxy", "ELMAS 2018 cluster 2, non-food trade; French sector aggregate, not a measured shopping centre"),
    "office": ("Office building · ELMAS", "proxy", "ELMAS 2018 cluster 5, Office; French sector aggregate, not an individual building"),
    "residential": ("Residential · no electric heating", "proxy", "OTE normalized TDD4, Czech household without electric heating"),
}


@lru_cache(maxsize=64)
def holidays(year):
    # Gregorian Easter (Meeus); Czech public holidays, including Good Friday since 2016.
    a, b, c = year % 19, year // 100, year % 100
    d, e = b // 4, b % 4
    f = (b + 8) // 25
    g = (b - f + 1) // 3
    h = (19 * a + b - d - g + 15) % 30
    i, k = c // 4, c % 4
    l = (32 + 2 * e + 2 * i - h - k) % 7
    m = (a + 11 * h + 22 * l) // 451
    month = (h + l - 7 * m + 114) // 31
    easter = date(year, month, (h + l - 7 * m + 114) % 31 + 1)
    return {date(year, mo, da) for mo, da in ((1, 1), (5, 1), (5, 8), (7, 5), (7, 6),
            (9, 28), (10, 28), (11, 17), (12, 24), (12, 25), (12, 26))} | {
            easter - timedelta(days=2), easter + timedelta(days=1)}


@lru_cache(maxsize=24)
def local_grid(year):
    return [(year_start(year) + i * HOUR).astimezone(ZONE) for i in range(year_hours(year))]


def day_type(stamp):
    return 2 if stamp.date() in holidays(stamp.year) or stamp.weekday() == 6 else 1 if stamp.weekday() == 5 else 0


def calendar_replay(values, source_year, year):
    """Monthly day-type/hour means, replayed on the target local calendar."""
    source = local_grid(source_year)
    groups = {}
    for stamp, value in zip(source, values, strict=True):
        groups.setdefault((stamp.month, day_type(stamp), stamp.hour), []).append(value)
    means = {k: np.mean(v) for k,v in groups.items()}
    return np.array([means[t.month, day_type(t), t.hour] for t in local_grid(year)])


@lru_cache(maxsize=24)
def measured_indices(year, start_utc):
    """Select measured observations, never averaged day-type templates."""
    start = datetime.fromisoformat(start_utc)
    source_year = start.astimezone(ZONE).year
    source = [(start + i * HOUR).astimezone(ZONE) for i in range(year_hours(source_year))]
    if year == source_year:
        offset = int((year_start(year) - start) / HOUR)
        result = (np.arange(year_hours(year)) + offset) % len(source)
    else:
        buckets = {}
        for i, t in enumerate(source):
            buckets.setdefault((t.weekday(), t.hour), []).append(i)
        indices = []
        for t in local_grid(year):
            reference = date(source_year, t.month, min(t.day, monthrange(source_year, t.month)[1]))
            candidates = buckets[(t.weekday(), t.hour)]
            index = min(candidates, key=lambda i: (abs((source[i].date() - reference).days),
                                                    source[i].fold != t.fold, i))
            indices.append(index)
        result = np.asarray(indices)
    result.flags.writeable = False
    return result


@lru_cache(maxsize=24)
def published_indices(year, source_year, count):
    """Replay published clock labels whose source has no UTC/DST offsets."""
    source = [datetime(source_year, 1, 1) + i * HOUR for i in range(count)]
    buckets = {}
    for i, t in enumerate(source):
        buckets.setdefault((t.weekday(), t.hour), []).append(i)
    indices = []
    for t in local_grid(year):
        # A non-leap source has no Feb 29: choose the nearest same-weekday/hour
        # to Feb 28, retaining an observation rather than interpolating values.
        reference = date(source_year, t.month, min(t.day, 28) if t.month == 2 else t.day)
        indices.append(min(buckets[(t.weekday(), t.hour)],
                           key=lambda i: (abs((source[i].date() - reference).days), i)))
    result = np.asarray(indices)
    result.flags.writeable = False
    return result


@lru_cache(maxsize=24)
def source_pack(catalog, preset):
    if preset not in PRESETS:
        raise KeyError(preset)
    path = catalog.path / f"preset-{preset}.json"
    if not path.is_file():
        return None
    pack = json.loads(path.read_text(encoding="utf-8"))
    values = np.asarray(pack["hourly"], dtype=float)
    published = pack.get('calendarKind') == 'published-local-hours'
    expected = 8736 if published and pack['sourceYear'] == 2018 else year_hours(pack['sourceYear'])
    if (len(values) != expected or not np.isfinite(values).all()
            or (values < 0).any() or values.sum() <= 0):
        raise ValueError(f"Invalid source data for {preset}.")
    if not all(pack.get(k) for k in ("source", "url", "license", "sourceSha256", "transformation")):
        raise ValueError(f"Missing provenance for {preset}.")
    values.flags.writeable = False
    pack["hourly"] = values
    return pack


def metadata(catalog):
    result = []
    for key, (label, kind, description) in PRESETS.items():
        pack = source_pack(catalog, key)
        available = pack is not None
        result.append(dict(id=key, label=label, kind=kind, description=description, available=available,
                           version=VERSION, method=method(key), source={k: v for k, v in (pack or {}).items() if k != "hourly"}))
    return result


def method(key):
    if key in ("office", "retail"):
        return "published-local-hours"
    if key == "residential":
        return "monthly-day-type"
    return "nearest-weekday"


def map_hours(values, source, year):
    if source["version"] != VERSION:
        raise ValueError("Unavailable consumption replay version.")
    meta = source["source"]
    origin = meta["sourceYear"]
    if source["method"] == "published-local-hours":
        return values[published_indices(year, origin, len(values))]
    if source["method"] == "monthly-day-type":
        return calendar_replay(values, origin, year)
    if meta.get("wrappedLocalStart"):
        # The 2017 importer moved Jan 1 at local midnight to the last UTC
        # interval. Restore its original weekday before cross-year matching.
        start = (year_start(origin) - HOUR).isoformat()
        return np.roll(values, 1)[measured_indices(year, start)]
    start = meta.get("startUtc") or year_start(origin).isoformat()
    return values[measured_indices(year, start)]
