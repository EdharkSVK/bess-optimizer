"""Per-study PV and consumption series, independent of the installed catalog."""
import csv
import io
from datetime import timedelta
from pathlib import Path

import numpy as np

from .profiles import replay_load, HOUR, year_hours, year_start, utc_timestamp


def summary(values, minutes):
    stride = 60 // minutes
    hourly = values.reshape(-1, stride).mean(axis=1)
    day = hourly.reshape(-1, 24)
    return dict(minutes=minutes, intervals=int(np.isfinite(values).sum()),
                total=float(np.nansum(values) / stride),
                typical=[float(np.nanmean(col)) if np.isfinite(col).any() else None for col in day.T])


def parse_profile(raw, kind, filename):
    column = "capacity_factor" if kind == "pv" else "load_mw"
    reader = csv.DictReader(io.StringIO(raw.decode("utf-8-sig"), newline=""))
    if reader.fieldnames != ["datetime", column]:
        raise ValueError(f"Expected datetime,{column} (interval starts in UTC or with offsets).")
    first = last = interval = None
    values = []
    for row in reader:
        try:
            stamp = utc_timestamp(row["datetime"])
            value = float(row[column])
            if (None in row or not np.isfinite(value) or value < 0 or value > 1e7 or
                    stamp.minute % 15 or stamp.second or stamp.microsecond or not 1900 <= stamp.year <= 2099):
                raise ValueError()
        except (TypeError, AttributeError, OverflowError, ValueError):
            raise ValueError(f"Check timestamp and nonnegative {column} at line {reader.line_num}.") from None
        if last is not None:
            interval = interval or stamp - last
            if interval not in (HOUR, HOUR / 4) or stamp - last != interval:
                raise ValueError(f"Missing, duplicate or irregular interval at line {reader.line_num}.")
        first = first or stamp
        last = stamp
        values.append(value)
    if not interval or (interval == HOUR and first.minute):
        raise ValueError("Supply at least two hourly or quarter-hourly intervals on the delivery grid.")
    if last.year - first.year >= 11:
        raise ValueError("Supply at most ten years of profile data.")
    minutes = interval // timedelta(minutes=1)
    step = 60 // minutes
    years, complete = {}, []
    end = last + interval
    for year in range(first.year, last.year + 1):
        start = year_start(year)
        data = np.full(year_hours(year) * step, np.nan)
        offset = (start - first) // interval
        left, right = max(0, -offset), min(len(data), len(values) - offset)
        data[left:right] = values[left+offset:right+offset]
        years[year] = data
        if left == 0 and right == len(data):
            complete.append(year)
    if len(complete) > 10:
        raise ValueError("Supply at most ten full years.")
    if kind == "load" and (len(years) != 1 or not complete or sum(values) <= 0):
        raise ValueError("Supply one complete UTC calendar year of consumption with a positive annual total.")
    meta = dict(kind=kind, filename=Path(filename or kind+".csv").name, years=list(years),
                fullYears=complete, start=first.isoformat(), end=end.isoformat(),
                **summary(np.concatenate(list(years.values())), minutes))
    return meta, years


class StudyProfiles:
    """Freeze the actual inputs used for both the original run and later dispatch."""
    def __init__(self, pv, loads, overrides, sources=None):
        self.sources = sources or {}
        self._mapped = {}
        self.solar = pv
        self.consumption = loads
        self.overrides = overrides

    def years(self):
        return sorted(self.solar)

    def contains(self, stamp):
        data = self.solar.get(stamp.year)
        if data is None:
            return False
        stride = len(data) // year_hours(stamp.year)
        i = ((stamp - year_start(stamp.year)) // HOUR) * stride
        return np.isfinite(data[i:i+stride]).all()

    def quarters(self, stamp):
        data = self.solar[stamp.year]
        i = (stamp - year_start(stamp.year)) // HOUR
        if len(data) == year_hours(stamp.year):
            return np.repeat(data[i], 4)
        return data[i*4:i*4+4]

    def pv(self, tech, year):
        return self.solar[year].reshape(year_hours(year), -1).mean(axis=1)

    def loads(self):
        return {key: data.reshape(-1, 4).mean(axis=1) if len(data) > 8784 else data
                for key, data in self.consumption.items()}

    def load_for(self, site, year, annual):
        key = site, year, annual
        if key not in self._mapped:
            values = self.loads()[site]
            mapped = replay_load(values, year, annual, self.sources.get(site))
            mapped.flags.writeable = False
            self._mapped[key] = mapped
        return self._mapped[key]

    def pack(self):
        def encode(values):
            return [None if np.isnan(v) else float(v) for v in values]
        return dict(pv={k: encode(v) for k,v in self.solar.items()},
                    loads={k: v.tolist() for k,v in self.consumption.items()}, overrides=self.overrides, sources=self.sources)

    @classmethod
    def unpack(cls, data):
        return cls({int(k): np.asarray(v, dtype=float) for k,v in data["pv"].items()},
                   {k: np.asarray(v) for k,v in data["loads"].items()}, data["overrides"], data.get("sources"))
