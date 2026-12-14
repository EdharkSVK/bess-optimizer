"""Interval-start reserve data. Preserve price/activation covariance before resampling."""
import csv
from datetime import datetime, timezone
from hashlib import sha256
import io
import math
import os
import time
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
import zipfile

ZONE = "10YCZ-CEPS-----N"
CEPS = "https://www.ceps.cz/_layouts/CepsData.asmx"
FIELDS = ("up_eur_mw_h", "down_eur_mw_h", "fcr_eur_mw_h", "up_fraction",
          "down_fraction", "up_eur_mwh", "down_eur_mwh",
          "up_activated_mw", "down_activated_mw", "up_procured_mw", "down_procured_mw")
SERVICES = ("up", "down", "fcr")


def minute(stamp):
    t = datetime.fromisoformat(stamp.replace("Z", "+00:00"))
    if t.utcoffset() is None or t.second or t.microsecond:
        raise ValueError("Use interval starts on whole minutes with Z or a UTC offset.")
    return int(t.timestamp() // 60)


class Grid:
    def __init__(self, start, end):
        self.first, self.end = int(start.timestamp()//60), int(end.timestamp()//60)
        self.data = {}
        self.sources = []

    def put(self, name, start, length, value):
        begin, end = max(start, self.first), min(start+length, self.end)
        if begin >= end:
            return
        if not math.isfinite(value) or abs(value) > 1e7 or (name.endswith("_fraction") and not 0 <= value <= 1):
            raise ValueError(f"Invalid {name}. Fractions must be between 0 and 1.")
        col = self.data.setdefault(name, [])
        if not col:
            col.extend([None]*(self.end-self.first))
        i, j = begin-self.first, end-self.first
        if any(x is not None for x in col[i:j]):
            raise ValueError(f"Overlapping intervals for {name}. Supply each observation once.")
        col[i:j] = [value]*(j-i)

    def upload_prices(self, raw, service, zone, interval=None):
        """One market per price file. Never extend a price to the next observation."""
        if service not in SERVICES:
            raise ValueError("Choose a reserve market for this file.")
        stream = io.TextIOWrapper(io.BytesIO(raw), encoding="utf-8-sig", newline="")
        reader = csv.DictReader(stream)
        fields = reader.fieldnames or []
        if service+"_eur_mw_h" in fields and "price" not in fields:
            self.upload(raw, [service])
            return
        allowed = {"datetime", "price", "minutes", "procured_mw"}
        if service != "fcr":
            allowed.update(("fraction", "activation_price", "activated_mw"))
        if not {"datetime", "price"} <= set(fields) <= allowed or len(set(fields)) != len(fields):
            raise ValueError(f"{service} prices require datetime,price. Use the combined template for named reserve columns.")
        aliases = {"price":"eur_mw_h", "procured_mw":"mw", "activated_mw":"activated",
                   "fraction":"fraction", "activation_price":"eur_mwh"}
        def stamp(row):
            raw_date = (row["datetime"] or "").strip()
            if len(raw_date)<16 or None in row:
                raise ValueError("Check date, time and column count.")
            dt = datetime.fromisoformat(raw_date.replace("Z","+00:00"))
            return dt.replace(tzinfo=zone) if dt.tzinfo is None else dt.astimezone(zone)

        # Scan the native grid before applying a single price. Missing deliveries
        # must not silently extend the previous price across the gap.
        try:
            if not interval and "minutes" not in fields:
                choices = [240, 120, 60, 30, 15]
                for row in reader:
                    local = stamp(row)
                    choices = [n for n in choices if (local.hour*60 + local.minute) % n == 0]
                    if not choices:
                        raise ValueError("Use quarter-hour delivery starts or specify minutes.")
                interval = choices[0]
                stream.seek(0)
                reader = csv.DictReader(stream)
            for row in reader:
                start = minute(stamp(row).isoformat())
                length = int(row["minutes"]) if "minutes" in fields else interval
                if not 1 <= length <= 1440:
                    raise ValueError("Enter 1–1440 minutes.")
                if not (row["price"] or "").strip():
                    raise ValueError("Missing price.")
                for key, suffix in aliases.items():
                    if row.get(key):
                        value = float(row[key])
                        if key.endswith("_mw") and value < 0:
                            raise ValueError("Use positive MW magnitudes.")
                        self.put(service+"_"+suffix, start, length, value)
        except (TypeError, ValueError, OverflowError, csv.Error) as exc:
            raise ValueError(f"{service} CSV line {reader.line_num}. {exc}") from None
        cadence = "per row" if "minutes" in fields else f"{interval} min"
        self.sources.append(f"{service} CSV {cadence} SHA256 "+sha256(raw).hexdigest())

    def upload(self, raw, services=SERVICES):
        reader = csv.DictReader(io.StringIO(raw.decode("utf-8-sig")))
        fields = reader.fieldnames or []
        if (len(set(fields)) != len(fields) or not {"datetime", "minutes"} <= set(fields)
                or not set(fields).intersection(FIELDS) or set(fields)-set(FIELDS)-{"datetime","minutes"}):
            raise ValueError("Use the CSV template with datetime, minutes and one or more reserve columns.")
        for row in reader:
            try:
                start, length = minute(row["datetime"]), int(row["minutes"])
                if not 1 <= length <= 1440 or None in row:
                    raise ValueError("Check column count and interval length (1–1440 minutes).")
                for key in FIELDS:
                    if key.split("_", 1)[0] in services and row.get(key):
                        field = key.replace("_activated_mw","_activated").replace("_procured_mw","_mw")
                        value = float(row[key])
                        if key.endswith("_mw") and value < 0:
                            raise ValueError("Use positive magnitudes for activated and procured MW.")
                        self.put(field, start, length, value)
            except (TypeError, ValueError) as exc:
                raise ValueError(f"CSV line {reader.line_num}. {exc}") from None
        self.sources.append("CSV SHA256 "+sha256(raw).hexdigest())

    def quarter(self, start, service, calls, public):
        offset = start-self.first
        def at(key, i):
            col = self.data.get(service+"_"+key)
            return col[i] if col else None
        rate = fraction = payment = 0.
        has_volume = service+"_mw" in self.data
        min_volume = None
        for i in range(offset, offset+15):
            fee = at("eur_mw_h", i)
            volume = at("mw", i)
            if fee is None or ((public or has_volume) and (volume is None or volume <= 0)):
                return None
            if volume is not None:
                min_volume = volume if min_volume is None else min(volume,min_volume)
            rate += fee
            if calls and service != "fcr":
                f = at("fraction", i)
                activated = at("activated", i)
                if activated is not None:
                    if f is not None:
                        raise ValueError("Supply either activated MW or a fraction for each interval.")
                    if volume is None:
                        raise ValueError("Activated MW requires corresponding procured MW.")
                    f = min(1.,activated/volume)
                price = at("eur_mwh", i)
                if f is None or (f and price is None):
                    return None
                fraction += f
                payment += f*(price or 0.)
        # Effective EUR/MWh at activated volume. Capacity always quoted per MW-hour.
        return rate/15, fraction/15, payment/fraction if fraction else None, min_volume


class _Direct(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def fetch(grid, label, url, body=None, headers=None):
    for attempt in range(3):
        try:
            req = urllib.request.Request(url, data=body, headers=headers or {})
            with urllib.request.build_opener(_Direct).open(req, timeout=60) as response:
                data = response.read(32*1024*1024+1)
            if len(data) > 32*1024*1024:
                raise ValueError()
            break
        except Exception as exc:
            code = getattr(exc,"code",None)
            if attempt==2 or (code and code < 500 and code!=429):
                status = f" (HTTP {code})" if code else ""
                raise ValueError(f"{label} unavailable{status}. Retry or use reserve CSV files.") from None
            time.sleep(2**attempt)
    grid.sources.append(label+" SHA256 "+sha256(data).hexdigest())
    return data


def procurement(grid, raw, process):
    documents = [raw]
    if raw.startswith(b"PK"):
        with zipfile.ZipFile(io.BytesIO(raw)) as archive:
            if sum(x.file_size for x in archive.infolist()) > 32*1024*1024:
                raise ValueError("Oversized reserve archive.")
            documents = [archive.read(f) for f in archive.namelist() if f.lower().endswith(".xml")]
    for doc in documents:
        root = ET.fromstring(doc)
        for t in root.iter():
            t.tag = t.tag.split("}")[-1]
        if root.tag.startswith("Acknowledgement") and any("No matching data" in (x.text or "") for x in root.iter()):
            continue
        if (root.findtext("type"),root.findtext("process.processType"),root.findtext("area_Domain.mRID")) != ("A81",process,ZONE):
            raise ValueError("Unexpected ENTSO-E response. Check API access and dates.")
        for series in root.findall("TimeSeries"):
            kind = {"A01":"up","A02":"down","A03":"fcr"}.get(series.findtext("flowDirection.direction"))
            curve = series.findtext("curveType")
            if (not kind or (kind=="fcr") != (process=="A52") or curve not in ("A01","A03") or
                    [series.findtext(k) for k in ("businessType","type_MarketAgreement.type","currency_Unit.name",
                     "quantity_Measure_Unit.name","standard_MarketProduct.marketProductType")] != ["B95","A01","EUR","MAW","A01"]):
                raise ValueError("Unexpected procurement units, direction or product.")
            for period in series.findall("Period"):
                base = minute(period.findtext("timeInterval/start"))
                end = minute(period.findtext("timeInterval/end"))
                step = {"PT15M":15,"PT60M":60,"PT1H":60}.get(period.findtext("resolution"))
                if not step:
                    raise ValueError("Unknown procurement resolution.")
                points = sorted([(base+(int(p.findtext("position"))-1)*step, p)
                                 for p in period.findall("Point")], key=lambda pair: pair[0])
                for i,(start,p) in enumerate(points):
                    stop = (points[i+1][0] if i+1<len(points) else end) if curve=="A03" else start+step
                    if not base <= start < stop <= end or p.findtext("imbalance_Price.category") != "A06":
                        raise ValueError("Unrecognised reserve price category or interval.")
                    if p.findtext("procurement_Price.amount") and p.findtext("quantity"):
                        grid.put(kind+"_eur_mw_h",start,stop-start,float(p.findtext("procurement_Price.amount")))
                        grid.put(kind+"_mw",start,stop-start,float(p.findtext("quantity")))


def activation(grid, raw, prices):
    root = ET.fromstring(raw)
    columns = {s.get("name"):s.get("id") for s in root.findall(".//{*}serie")}
    rows = root.findall(".//{*}item")
    if not rows:
        raise ValueError("No ČEPS activation data. Check dates or select capacity only.")
    for row in rows:
        start = minute(row.get("date"))
        for direction, symbol, sign in (("up","+",1),("down","-",-1)):
            label = "aFRR [EUR/MWh]" if prices else f"aFRR{symbol} [MW]"
            if label not in columns:
                raise ValueError("Unexpected ČEPS aFRR series or unit.")
            value = row.get(columns[label])
            if value:
                if prices:
                    grid.put(direction+"_eur_mwh",start,1,float(value))
                else:
                    mw = sign*float(value)
                    if mw < 0:
                        raise ValueError("Unexpected ČEPS activation sign.")
                    grid.put(direction+"_activated",start,1,mw)


def czech(grid, start, end, services, calls, progress, cancel):
    token = os.getenv("ENTSOE_API_TOKEN")
    if not token:
        raise ValueError("Configure ENTSOE_API_TOKEN on the server or use CSV files.")
    def stamp(t):
        return t.astimezone(timezone.utc).strftime("%Y%m%d%H%M")
    afrr = bool(set(services) & {"up","down"})
    for code, needed in (("A51",afrr),("A52","fcr" in services)):
        if not needed or cancel.is_set():
            continue
        label = "ENTSO-E CZ A81 "+code
        progress(dict(currentDate=label))
        query = {"securityToken":token,"documentType":"A81","periodStart":stamp(start),"periodEnd":stamp(end),
                 "controlArea_Domain":ZONE,"businessType":"B95","processType":code,"type_MarketAgreement.Type":"A01"}
        procurement(grid,fetch(grid,label,"https://web-api.tp.entsoe.eu/api?"+urllib.parse.urlencode(query)),code)
    if calls and afrr:
        for op in ("AktivaceSVRvCR","AktualniCenaRE"):
            if cancel.is_set():
                return
            progress(dict(currentDate="ČEPS · "+op))
            ns = "https://www.ceps.cz/CepsData/"
            body = (f'<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body><{op} xmlns="{ns}">'
                    f'<dateFrom>{start.date()}T00:00:00</dateFrom><dateTo>{end.date()}T00:00:00</dateTo>'
                    f'<agregation/><function/><param1/></{op}></soap:Body></soap:Envelope>').encode()
            raw = fetch(grid,"ČEPS "+op,CEPS,body,{"Content-Type":"text/xml; charset=utf-8","SOAPAction":f'"{ns}{op}"'})
            activation(grid,raw,op=="AktualniCenaRE")
