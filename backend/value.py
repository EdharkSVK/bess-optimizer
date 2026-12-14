"""Physical measures use internal usable energy and grid-side power."""
from math import sqrt, fsum


def measures(day, battery):
    points = day["schedule"]
    power = battery["maxPowerMW"]
    peak = max(points[0].get("socStartMWh", 0), max(p["socEndMWh"] for p in points)) / battery["capacityMWh"]
    flows = [(t, t["price"]) for p in points for t in p["trades"].values()]
    result = dict(peak=min(1., max(0., peak)),
                  chargeHours=sum(p["chargeMW"] >= power*(1-1e-6) for p in points)/4,
                  dischargeHours=sum(p["dischargeMW"] >= power*(1-1e-6) for p in points)/4,
                  negativeHours=sum(p["trades"]["daa"]["price"] < 0 for p in points)/4
                  if "daa" in points[0]["trades"] else None)
    for side in ("buy", "sell"):
        result[side+"MWh"] = fsum((t[side+"MW"] + t[side+"ToCloseMW"])/4 for t, _ in flows)
        result[side+"EUR"] = fsum(price*(t[side+"MW"] + t[side+"ToCloseMW"])/4 for t, price in flows)
    return result


def enrich(s, detail):
    for row, day in zip(s["daily"], detail["daily"], strict=True):
        if row["date"] != day["date"]:
            raise ValueError("Saved dispatch dates differ from the study.")
        row.update(measures(day, s["battery"]))


def utilization(scenarios, operation=None):
    rows = []
    previous = None
    for s in scenarios:
        if s.get("error"):
            continue
        b, days = s["battery"], s["daily"]
        e, mw = b["capacityMWh"], b["maxPowerMW"]
        window = (operation["maximum"]-operation["minimum"])/100 if operation else 1
        ac = e*window*sqrt(b["roundtripEfficiency"])
        margin = fsum(d["wearAdjustedMargin"] for d in days)
        throughput = e*fsum(d["cycles"] for d in days)
        prior = rows[-1] if rows else None
        added = e - (prior["internalMWh"] if prior else 0)
        delta = margin - (prior["margin"] if prior else 0)
        item = dict(hours=e/mw, internalMWh=e, gridMWh=ac, gridHours=ac/mw, days=len(days),
                    margin=margin, addedMWh=added, addedMargin=delta, marginal=delta/added,
                    throughput=throughput, extraThroughput=throughput-(prior["throughput"] if prior else 0),
                    cycles=throughput/e, flatDays=sum(abs(d["wearAdjustedMargin"]-
                    (previous[i]["wearAdjustedMargin"] if previous else 0)) < .005 for i,d in enumerate(days)))
        if all("peak" in d for d in days):
            for threshold in (25,50,75,100):
                item[f"soc{threshold}"] = sum(d["peak"] >= threshold/100-1e-6 for d in days)
            for key in ("chargeHours","dischargeHours"):
                item[key] = fsum(d[key] for d in days)
            for side in ("buy","sell"):
                volume = fsum(d[side+"MWh"] for d in days)
                item[side] = fsum(d[side+"EUR"] for d in days)/volume if volume > 1e-8 else None
        rows.append(item)
        previous = days
    return rows
