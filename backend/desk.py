"""Convert one frozen market window into the same validated study as CSV."""
import csv
import hashlib
import io
import json
import math
import os
from collections import defaultdict
from datetime import date, datetime, timedelta, timezone
from urllib.request import urlopen

from .desk_feed import TZ, midnight, validate
from .domain import InputError, make_study


class DeskUnavailable(Exception):
    pass


def load_window(zone, start, end):
    url = os.getenv("DESK_PRICE_URL")
    if not url:
        raise DeskUnavailable("Market Desk is disconnected. Start the linked Docker services or use CSV.")
    try:
        with urlopen(f"{url}/prices/{zone}/{start}/{end}", timeout=8) as response:
            return json.load(response)
    except (OSError, ValueError) as exc:
        raise DeskUnavailable("Cannot read Market Desk. Check the cache and reader, or use CSV.") from exc


def desk_study(zone, start, end, extra):
    try:
        validate(zone, start, end)
    except ValueError as exc:
        raise InputError(str(exc)) from exc
    data = load_window(zone, start, end)
    if (data["zone"], data["start"], data["end"], data["unit"]) != (
            zone, start.isoformat(), end.isoformat(), "EUR/MWh"):
        raise DeskUnavailable("Price response did not match the requested market, dates or units.")
    groups = defaultdict(list)
    for row in data["rows"]:
        groups[datetime.fromtimestamp(row[0], TZ).date()].append(row)
    buf = io.StringIO(newline="")
    writer = csv.writer(buf)
    writer.writerow(["datetime", "price"])
    errors = {}
    for i in range((end - start).days + 1):
        day = start + timedelta(days=i)
        rows = groups[day]
        lo, hi = midnight(day), midnight(day + timedelta(days=1))
        if zone in ("DE-LU", "AT") and day < date(2018, 10, 1):
            errors[day] = "Before the October 2018 bidding-zone split"
        elif not rows:
            errors[day] = "No cached day-ahead prices"
        else:
            step = rows[0][1]
            # Check duration too. Sparse quarter-hours can masquerade as 24 hourly products.
            if (step not in (900, 3600) or len(rows) * step != hi - lo or
                    any(t != lo + j * step or d != step or not math.isfinite(p)
                        for j, (t, d, p) in enumerate(rows))):
                errors[day] = f"Incomplete or invalid native delivery grid ({len(rows)} prices)"
            elif hi - lo == 86400:
                writer.writerows((datetime.fromtimestamp(t, timezone.utc).isoformat(), p) for t, _, p in rows)
    files = {**extra, "daa": (f"Market Desk {zone}.csv", buf.getvalue().encode())}
    study = make_study(files, str(TZ), window=(start, end), grid_errors=errors)
    study.preview["desk"] = {
        **{k: data[k] for k in ("zone", "start", "end", "unit", "dataset", "revision", "changed")},
        "completePriceDays": (end - start).days + 1 - len(errors),
        "snapshotHash": hashlib.sha256(json.dumps(data["rows"]).encode()).hexdigest(),
    }
    return study


def preview_prices(study):
    # Return native cadence only for common eligible dates. The browser never supplies solver prices.
    return {day: list(markets["daa"].prices[::markets["daa"].product_minutes // 15])
            for day, markets in study.days.items() if "daa" in markets}


def study_preview(study):
    """Provide the same chart inputs for included intraday products as for day-ahead."""
    other = {m: {day: list(row[m].prices) for day, row in study.days.items() if m in row}
             for m in study.preview["markets"] if m != "daa"}
    return dict(studyId=study.id, preview=study.preview, prices=preview_prices(study),
                **({"intraday": other} if other else {}))
