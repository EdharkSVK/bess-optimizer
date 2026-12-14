"""One internal study workbook, including partial runs and exclusions."""
import gzip
import io
import json
from collections import defaultdict
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

import xlsxwriter

from .economics import Costs, evaluate


def workbook(run_id, context, result, costs=None):
    study = context["study"]
    preview = study.preview
    desk = preview.get("desk", {})
    buffer = io.BytesIO()
    book = xlsxwriter.Workbook(buffer, {"constant_memory": True, "strings_to_formulas": False,
                                       "strings_to_urls": False})
    header = book.add_format({"bg_color": "#002C5F", "font_color": "white", "bold": True})
    numeric = book.add_format({"num_format": '#,##0.00;[Red](#,##0.00);0.00'})
    counts = {}

    def sheet(name, columns, widths=()):
        ws = book.add_worksheet(name)
        ws.freeze_panes(1, 1)
        ws.set_tab_color("#155CB4")
        ws.set_row(0, 25)
        ws.write_row(0, 0, columns, header)
        for i, label in enumerate(columns):
            ws.set_column(i, i, widths[i] if i < len(widths) else max(17, len(label) + 3))
        counts[ws] = [0, len(columns)]
        return ws

    def append(ws, *values):
        counts[ws][0] += 1
        for i, value in enumerate(values):
            ws.write(counts[ws][0], i, value, numeric if isinstance(value, float) else None)

    readme = sheet("00_Readme", ["FlexOptima", "Historical storage screening · internal study"], [26, 130])
    summary = sheet("01_Summary", ["Duration (h)", "Gross EUR", "Wear EUR", "Margin EUR", "Cycles",
                                    "Margin EUR/MW", "Margin EUR/MWh", "Buy EUR/MWh", "Sell EUR/MWh"])
    settings = sheet("02_Assumptions", ["Scenario", "Power MW", "Capacity MWh", "Efficiency (fraction)",
                                        "Wear EUR/MWh", "Daily cycle limit", "Status"], [16, 16, 16, 25, 18, 19, 75])
    compare = sheet("03_Comparison", ["Duration (h)", "Added MWh", "Added margin EUR", "Added margin EUR/added MWh"])
    period_headers = ["Duration (h)", "Period", "Days", "Gross EUR", "Wear EUR", "Margin EUR", "Cycles"]
    annual = sheet("04_Annual", period_headers)
    monthly = sheet("05_Monthly", period_headers)
    daily = sheet("06_Daily", period_headers)
    joint = result.get("joint")
    op = result.get("operation")
    operations = ("Charge limits %.2f–%.2f%%, target %.2f%%. " % (op["minimum"], op["maximum"], op["target"]) +
                  ("Rolling 48 hours, reset at gaps." if op["carry"] else "Daily start and end at target.") if op else
                  "Daily 50% start and end." if joint else "Daily empty start and end.")
    reserve_fields = (["scheduledMW", "actualMW", "upMW", "downMW", "fcrMW", "upRate", "downRate",
                       "fcrRate", "upFee", "downFee", "fcrFee", "upFraction", "downFraction", "upPrice",
                       "downPrice", "upMWh", "downMWh", "activationEUR", "upProcuredMW", "downProcuredMW",
                       "fcrProcuredMW"] if joint else [])
    fee_fields = ["upFee", "downFee", "fcrFee", "activationEUR"] if joint else []
    dispatch = sheet("07_Dispatch", ["Duration (h)", "Delivery start", "Charge MW", "Discharge MW", "Start SOC MWh",
                      "End SOC MWh", "Gross EUR", "Wear EUR", "Margin EUR", "Cycles", "DAA EUR", "IDA EUR", "IDC EUR", *reserve_fields], [16, 30])
    prices = sheet("08_Prices", ["Market", "Delivery start", "Product minutes", "EUR/MWh"], [16, 30, 20, 17])
    coverage = sheet("09_Coverage", ["Day", "Eligibility", "Reason"], [16, 20, 110])
    issues = sheet("10_Validation", ["Market", "File", "Date", "Row", "Code", "Issue", "Missing starts"], [12, 38, 16, 12, 26, 75, 75])
    audit = sheet("11_Audit", ["Item", "Value"], [35, 100])
    strategy = ["baseEUR", "afrrEUR", "fcrEUR", "upliftEUR", "opportunityEUR", "callEffectEUR",
                "upHours", "downHours", "fcrHours", "upMWhReserved", "downMWhReserved", "fcrMWhReserved"] if joint else []
    drivers = sheet("12_Revenue_drivers", ["Duration (h)", "Delivery date", "Sales EUR", "Purchases EUR",
        "Negative price buys EUR", "Negative price sales EUR", "Wear EUR", "Margin EUR", "Added margin EUR", *fee_fields, *strategy])
    concentration = sheet("13_Incremental_value", ["From hours", "To hours", "Added margin EUR",
        "Top 10 days EUR", "April to September EUR", "Best day", "Best day EUR", "Days below EUR 0.005"])
    previous = None
    for key, value in [
        ("Source", "ENTSO-E · " + desk["zone"] if desk else "Analyst CSV"),
        ("Time zone", study.timezone), ("Markets", ", ".join(preview["markets"]).upper()),
        ("Modelled days", len(study.days)), ("Excluded days", preview["excludedDays"]),
        ("Outcome", "Cancelled · completed scenarios only" if result["cancelled"] else "See Assumptions for scenario status"),
        ("Interpretation", "Perfect foresight within each stage. Historical potential only. No forecast or execution guarantee."),
        ("Operations", operations),
        ("Margin", "Day-ahead plus capacity fees and activation less wear on actual discharge." if joint else "Trading gross less wear on internal discharge. Excludes fees, other costs and unmodelled markets."),
        ("Buy and sell", "Volume-weighted trade prices including financial closures. Blank when no volume."),
        ("Periods", "Only eligible days. Partial years and months are not annualized. Exclusions are never replaced with zero."),
        ("Comparison", "Incremental margin relative to the preceding successful size at the same grid power."),
        ("Drivers", "Signed trading cash flows include position closures. Margin includes wear. Negative-price purchases earn cash."),
        ("Added margin", "Difference from the preceding successful size on identical delivery dates. Top days rank by this difference."),
        ("Prices", "Model inputs at delivery product cadence. All times include UTC offsets. Keep internal pending redistribution clearance."),
    ]:
        append(readme, key, value)
    for k, v in {"Run": context.get("originalRun", run_id), "Study": study.id, "Completed UTC": result["finished"],
                 "DA product": preview["dayAheadProduct"], **desk}.items():
        append(audit, k, str(v))
    if joint:
        append(readme, "Strategy margins", "Sheet 12 compares day-ahead, aFRR and FCR after wear. Uplift uses matched charge limits. Reserved MW-hours are capacity, not energy.")
        append(readme, "IRR and payback", "Only with at least 99% of eligible blocks for each selected service, in addition to the annual sample test.")
        append(readme, "Reserve sizing", str(joint["config"]))
        append(readme, "Eligible blocks", f'{joint["coverage"]} out of {joint["blocks"]} per service. Missing blocks disable that service.')
        append(readme, "Reserve dispatch", "Rates EUR/MW/h, fees EUR, activation prices EUR/MWh. Buy and sell averages cover day-ahead only.")
        for source in joint["sources"]:
            append(audit, "Reserve input", source)
    for file in preview["files"]:
        append(audit, file["filename"], file["sha256"])
    excluded = {r["date"]: r["reasons"] for r in preview["excludedDates"]}
    for day in sorted(set(study.days) | set(excluded)):
        append(coverage, day, "Excluded" if day in excluded else "Included", " / ".join(excluded.get(day, [])))
    for issue in preview["issues"]:
        append(issues, issue["market"], issue["filename"], issue["date"], issue["row"], issue["code"],
               issue["message"], ", ".join(issue["missingTimestamps"]))
    for day, markets in study.days.items():
        start = datetime.fromisoformat(day).replace(tzinfo=ZoneInfo(study.timezone))
        for market, product in markets.items():
            for n in range(0, 96, product.product_minutes // 15):
                append(prices, market.upper(), (start + timedelta(minutes=15*n)).isoformat(),
                       product.product_minutes, product.prices[n])
    keys = ("totalRevenue", "wearCost", "wearAdjustedMargin", "cycles")
    for idx, battery in enumerate(context["batteries"]):
        s = result["scenarios"][idx] if idx < len(result["scenarios"]) else {"error": "Cancelled"}
        append(settings, idx+1, battery.maxPowerMW, battery.capacityMWh, battery.roundtripEfficiency,
               battery.wearCostPerMWh, battery.maxCyclesPerDay, s.get("error", "Complete"))
        if "error" in s:
            continue
        hours = battery.capacityMWh / battery.maxPowerMW
        append(summary, hours, *(s[k] for k in (*keys, "perMW", "perMWh", "buyPrice", "sellPrice")))
        append(compare, hours, s["addedMWh"], s["delta"], s["incremental"])
        detail = json.loads(gzip.decompress(context["details"][idx]))
        if counts[summary][0] == 1:
            for key, value in detail["metadata"].items():
                if key not in ("battery", "assumptions"):
                    append(audit, key, str(value))
        changes = {}
        for d in s["daily"]:
            if previous:
                changes[d["date"]] = d["wearAdjustedMargin"] - previous[d["date"]]
            append(drivers, hours, d["date"], d["sales"], d["purchases"], d["negativeBuys"],
                   d["negativeSales"], -d["wearCost"], d["wearAdjustedMargin"], changes.get(d["date"]), *(d[k] for k in fee_fields),
                   *(d.get("comparison", {}).get(k) for k in strategy))
        if previous:
            best = max(changes, key=changes.get)
            append(concentration, previous_hours, hours, s["delta"], sum(sorted(changes.values(), reverse=True)[:10]),
                   sum(v for day,v in changes.items() if "04" <= day[5:7] <= "09"), best, changes[best],
                   sum(v < .005 for v in changes.values()))
        previous = {d["date"]: d["wearAdjustedMargin"] for d in s["daily"]}
        previous_hours = hours
        for ws, size in ((annual, 4), (monthly, 7), (daily, 10)):
            groups = defaultdict(list)
            for d in s["daily"]:
                groups[d["date"][:size]].append(d)
            for period, group in groups.items():
                append(ws, hours, period, len(group), *(sum(d[k] for d in group) for k in keys))
        for day in detail["daily"]:
            for row in day["schedule"]:
                append(dispatch, hours, row["datetime"], row["chargeMW"], row["dischargeMW"],
                       row["socStartMWh"], row["socEndMWh"], row["revenue"], row["wearCost"],
                       row["wearAdjustedMargin"], row["cycles"],
                       *(row["trades"].get(m, {}).get("revenue") for m in ("daa", "ida", "idc")),
                       *(row["reserve"][k] for k in reserve_fields))
        del detail
    costs = costs or Costs()
    analysis = evaluate(result, costs, zone=desk.get("zone","CSV")) if any("error" not in s for s in result["scenarios"]) else None
    if analysis:
        inputs = sheet("14_Cost_inputs", ["Project screen", "Value"], [40, 100])
        for k, v in [
            ("Reserve coverage", str(analysis["reserveCoverage"]) if joint else "Energy only"),
            ("Mode",costs.mode),
            ("Illustration", "Example inputs only" if costs.illustrative else "Analyst inputs or unspecified"),
            ("Energy EUR/kWh", costs.energy), ("Power EUR/kW", costs.power),
            ("Connection EUR", costs.connection), ("Fixed OPEX EUR/year", costs.fixed),
            ("OPEX EUR/MWh installed/year", costs.variable),
            ("Life years", costs.life), ("Discount %", costs.discount),
            ("Gross realisation %", costs.realisation), ("Availability %", costs.availability),
            ("Capital recovery factor", analysis["base"]["recovery"]),
            ("Eligible years", analysis["base"]["years"]),
            ("Basis", "Annual charges prorated by eligible days in each calendar year. No extrapolation."),
            ("Operating", "Availability × (gross × realisation less wear). No dispatch change for cost edits."),
            ("Stress", "Day-ahead price and product-specific fee shocks reoptimise awards independently." if joint else "Each case independently reoptimised. Price shocks apply to all markets separately."),
            ("Spread", "Compress each product price toward its own market daily mean by the stated percent."),
            ("Break-even", "Negative headroom means the remaining charges already exceed available margin."),
            ("Returns", "IRR and simple payback repeat mean annual operating less annual OPEX over project life. Whole years with at least 99% coverage. No terminal value."),
            ("Scope", "Historical screening. Blank values need inputs or lack a defined ratio. No replacement costs included."),
        ]:
            append(inputs, k, v)
        economics = sheet("15_Economics", ["Case", "Duration h", "Operating EUR", "CAPEX EUR", "Capital EUR/year",
            "Period capital EUR", "Period OPEX EUR", "Period net EUR", "Net change EUR", "Max CAPEX EUR",
            "Max energy EUR/kWh", "Min realisation %", "Max added EUR/kWh", "Max premium EUR", "IRR %", "Simple payback years"], [34])
        tests = sheet("16_Stress_tests", ["Case", "Duration h", "Gross EUR", "Wear EUR", "Margin EUR",
            "Change vs base EUR", "Cycles", "Added margin EUR", "Completed UTC", "Period net EUR", "Best size after costs"], [34, 17, 17, 17, 17, 22, 17, 20, 32])
        risk = sheet("17_Concentration", ["Duration h", "Basis", "Days removed", "Removed EUR", "Remaining EUR",
            "Remaining EUR per MWh"], [18, 30])
        good = [s for s in result["scenarios"] if not s.get("error")]
        units = dict(upFee="%", downFee="%", fcrFee="%", floor="EUR/MWh", cap="EUR/MWh", compress="%", efficiency="%", wear="EUR/MWh", cycles="/day")
        for case, values in zip([result, *result.get("tests", [])], [analysis["base"], *analysis["tests"]]):
            shock = case.get("shock")
            label = (f"{shock['kind']} {shock['value']:g} {units[shock['kind']]}" if shock else "Historical")
            leader = None
            if values["rows"][0]["net"] is not None:
                best = max(values["rows"], key=lambda item:item["net"])
                size = next(s["battery"] for s in good if s["index"]==best["index"])
                leader = f"{size['capacityMWh']/size['maxPowerMW']:g} h" if best["net"]>0 else "Non-positive in period"
            for base, s, r in zip(good, [x for x in case["scenarios"] if not x.get("error")], values["rows"]):
                h = s["battery"]["capacityMWh"]/s["battery"]["maxPowerMW"]
                append(economics, label, h, *(r[k] for k in ("operating","capex","annual","capitalCharge","fixed",
                       "net","change","maxCapex","maxUnit","required","extra")), r["maxAdded"] if r["extra"] is not None else None,
                       r["irrPercent"], r["paybackYears"])
                append(tests, label, h, s["totalRevenue"], s["wearCost"], s["wearAdjustedMargin"],
                       s["wearAdjustedMargin"]-base["wearAdjustedMargin"], s["cycles"], s["delta"], case["finished"], r["net"], leader)
        matrix = sheet("18_Sensitivity", ["Energy EUR/kWh", "Realisation %", "Leading size",
                          *[f"Net EUR {s['battery']['capacityMWh']/s['battery']['maxPowerMW']:g} h" for s in good]])
        for row in analysis["grid"]:
            for cell in row["cells"]:
                best = cell["best"]
                bat = good[best]["battery"] if best is not None else None
                label = f"{bat['capacityMWh']/bat['maxPowerMW']:g} h" if bat else "Non-positive in period"
                append(matrix, row["price"], cell["rate"], label, *cell["net"])
        for i,s in enumerate(good):
            b = s["battery"]
            for extra in range(1+int(i>0)):
                before = {d["date"]: d["wearAdjustedMargin"] for d in good[i-1]["daily"]} if extra else {}
                ranked = sorted((d["wearAdjustedMargin"]-before.get(d["date"],0) for d in s["daily"]), reverse=True)
                mwh = s["addedMWh"] if extra else b["capacityMWh"]
                for n in (10,20,30):
                    if len(ranked)>n:
                        append(risk, b["capacityMWh"]/b["maxPowerMW"], "Increment vs prior" if extra else "Absolute",
                               n, sum(ranked[:n]), sum(ranked[n:]), sum(ranked[n:])/mwh)
        def records(name, rows):
            if rows:
                table = sheet(name,list(rows[0]))
                for record in rows:
                    append(table,*record.values())
                return table

        if "search" in result:
            search = result["search"]
            records("27_Auto_sizing", search["grid"])
            ranking = analysis["ranking"]
            records("28_Current_sizing", ranking["cells"])
            records("29_Budget_frontier", [ranking["cells"][i] for i in ranking["frontier"]])
            append(readme, "Current sizing", "Full dates. 28 uses " + ("current costs" if ranking["current"] else "original search costs") +
                   ". 29 lists improvements above zero among tested sizes within budget, when available.")
            append(inputs, "Affordable sizes requiring a new solve", ranking["untested"])
            append(inputs, "Original auto sizing · full study", json.dumps({k:v for k,v in search.items() if k != "grid"}))
            append(readme, "Auto sizing", "27_Auto_sizing uses original costs and full dates. Detailed sheets cover the best tested power.")
            append(readme, "Search result", "Positive net" if search["positive"] else "No positive net. Compare with no build.")
        records("19_Utilisation", analysis.get("value",[]))
        records("20_Supplier_offers",analysis["offers"])
        for key,prefix in (("history","21_Study"),("markets","22_Market")):
            for field in ("years","rolling"):
                records(prefix+"_"+field,[dict(zone=v["zone"],hours=v["hours"],mw=v["mw"],mwh=v["mwh"],**item)
                    for v in analysis.get(key,[]) for item in v[field]])
        if "benchmark" in result:
            batch = result["benchmark"]
            records("23_Market_coverage",batch["coverage"])
            append(inputs,"Market benchmark · independent day-ahead window",json.dumps(batch["config"]))
        if "reserve" in result:
            r = result["reserve"]
            append(readme,"Reserves · 24–26","Separate day-ahead comparison with 50% start and end charge. Includes capacity fees. See reserve basis in the inputs.")
            reserve_summary = records("24_Reserve_EUR",[r["totals"]])
            records("25_Reserve_days",r["daily"])
            records("26_Reserve_dispatch",r["rows"])
            days = r["daily"]
            chart = book.add_chart({"type":"column"})
            chart.set_title({"name":"Daily margin after wear · EUR"})
            chart.set_size({"width":850,"height":365})
            chart.set_legend({"position":"bottom"})
            for field, label, colour in (("baseEUR","Day-ahead alone","#57B3D9"),("marginEUR","With reserves","#002C5F")):
                col = list(days[0]).index(field)
                chart.add_series({"name":label,"fill":{"color":colour},
                                  "categories":["25_Reserve_days",1,0,len(days),0],
                                  "categories_data":[d["date"] for d in days],
                                  "values":["25_Reserve_days",1,col,len(days),col],
                                  "values_data":[d[field] for d in days]})
            reserve_summary.insert_chart("A5",chart)
            append(inputs,"Reserves · independent run",r["created"],json.dumps(r["config"]))
            append(inputs,"Reserve battery",json.dumps(r["battery"]))
            append(inputs,"Complete blocks per product",json.dumps(r["coverage"]),"Out of",r["blocks"])
            for item in r["method"]+r["sources"]:
                append(inputs,"Reserve basis",item)
        append(inputs,"Sizing basis","Internal usable MWh. Grid MWh assumes full discharge with symmetric efficiency. Marginal EUR per extra internal MWh.")
        append(inputs,"Incremental ceilings","EUR/kWh, after capacity-based OPEX. Annual comparisons require at least 99% coverage. Supplier limits allow different OPEX and lives.")
        append(inputs,"Vendor basis","Turnkey EUR including connection. Common dispatch and realisation. Warranty is lifetime internal discharged MWh.")
        append(inputs,"History","Month-end 12-month sums require 99% coverage. Timestamps use the delivery calendar. Negative hours are day-ahead hours.")
    for ws, (length, width) in counts.items():
        if length and ws not in (readme, audit):
            ws.autofilter(0, 0, length, width-1)
    completed = [s for s in result["scenarios"] if "error" not in s]
    for ws, title in ((summary, "Wear-adjusted margin · EUR"), (compare, "Incremental margin · EUR per added MWh")):
        if counts[ws][0] < (2 if ws == compare else 1):
            continue
        chart = book.add_chart({"type": "column"})
        chart.set_title({"name": title})
        chart.set_x_axis({"name": "Battery duration (hours)"})
        chart.set_legend({"none": True})
        limits = [ws.name, 2 if ws == compare else 1]
        # In streaming mode XlsxWriter no longer holds the sheet cells for chart caches.
        points = completed[1:] if ws == compare else completed
        chart.add_series({"categories_data": [s["battery"]["capacityMWh"]/s["battery"]["maxPowerMW"] for s in points],
                          "values_data": [s["incremental" if ws == compare else "wearAdjustedMargin"] for s in points],
                          "categories": [*limits, 0, counts[ws][0], 0], "values": [*limits, 3, counts[ws][0], 3],
                          "fill": {"color": "#155CB4" if ws == summary else "#57B3D9"}})
        ws.insert_chart("A"+str(max(10,counts[ws][0]+3)), chart)
    book.close()
    return buffer.getvalue()
