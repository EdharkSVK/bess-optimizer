"""Private, read-only Docker adapter for Market Desk's native day-ahead prices."""
import json
import sqlite3
from contextlib import closing
from datetime import date, datetime, time, timedelta
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from zoneinfo import ZoneInfo

ZONES = ("CZ", "DE-LU", "AT", "PL", "SK")
TZ = ZoneInfo("Europe/Prague")


def midnight(day):
    return int(datetime.combine(day, time(), TZ).timestamp())


def validate(zone, start, end):
    if zone not in ZONES or not date(2016, 1, 1) <= start <= end < date(2100, 1, 1):
        raise ValueError("Select a supported zone and ordered dates from 2016.")
    if (end - start).days >= 366 * 3:
        raise ValueError("Select up to three years per study.")


def snapshot(zone, start, end, path=Path("/data/energy.sqlite")):
    validate(zone, start, end)
    with closing(sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True, timeout=3)) as db:
        db.execute("PRAGMA query_only=ON")
        db.execute("BEGIN")
        dataset, revision, changed = db.execute(
            "SELECT dataset, revision, changed_at FROM cache_revision WHERE id=1").fetchone()
        rows = db.execute("""SELECT start_utc, duration_s, value FROM observations
            WHERE zone=? AND kind='price' AND source='' AND start_utc>=? AND start_utc<?
            ORDER BY start_utc""", (zone, midnight(start), midnight(end + timedelta(days=1)))).fetchall()
    return dict(zone=zone, start=start.isoformat(), end=end.isoformat(), unit="EUR/MWh",
                dataset=dataset, revision=revision, changed=changed, rows=rows)


class Reader(BaseHTTPRequestHandler):
    def do_GET(self):
        try:
            _, route, zone, start, end = self.path.split("/")
            if route != "prices":
                raise ValueError()
            payload = snapshot(zone, date.fromisoformat(start), date.fromisoformat(end))
            body = json.dumps(payload, allow_nan=False).encode()
        except ValueError:
            return self.send_error(400)
        except (sqlite3.Error, OSError, TypeError):
            return self.send_error(503)
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


if __name__ == "__main__":
    ThreadingHTTPServer(("0.0.0.0", 8091), Reader).serve_forever()
