"""Value-only supplier templates. Match physical sizes explicitly, never by row position."""
import csv
import io
import zipfile
from math import isclose
from xml.etree import ElementTree as ET

import xlsxwriter
from fastapi import HTTPException, Response, UploadFile
from pydantic import BaseModel, ConfigDict, Field

COLUMNS = ["Supplier","Grid MW","Internal usable MWh","Turnkey EUR","OPEX EUR per year",
           "Availability %","Life years","Warranty internal MWh","Source / terms"]


class Offer(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False, str_strip_whitespace=True)
    supplier: str = Field(min_length=1,max_length=80)
    mw: float = Field(gt=0)
    mwh: float = Field(gt=0)
    price: float = Field(gt=0,le=1e12)
    opex: float | None = Field(default=None,ge=0,le=1e12)
    availability: float | None = Field(default=None,ge=0,le=100)
    life: int | None = Field(default=None,ge=1,le=100)
    warranty: float | None = Field(default=None,ge=0,le=1e12)
    notes: str = Field(default="",max_length=300)


def match(offers, scenarios):
    by_key = {}
    for q in offers:
        matches = [s for s in scenarios if not s.get("error")
                   and isclose(q.mw,s["battery"]["maxPowerMW"],rel_tol=1e-8)
                   and isclose(q.mwh,s["battery"]["capacityMWh"],rel_tol=1e-8)]
        if len(matches) != 1:
            raise ValueError(f"{q.supplier} · {q.mw:g} MW / {q.mwh:g} MWh does not match a completed size.")
        key = q.supplier.casefold(), matches[0]["index"]
        if key in by_key:
            raise ValueError(f"Duplicate offer for {q.supplier} at {q.mwh:g} MWh.")
        by_key[key] = q
    return by_key


def template(scenarios):
    out = io.BytesIO()
    book = xlsxwriter.Workbook(out, {"strings_to_formulas":False})
    sheet = book.add_worksheet("Quotes")
    sheet.set_column(0,8,24)
    sheet.set_column(8,8,48)
    sheet.freeze_panes(1,1)
    sheet.write_row(0,0,COLUMNS,book.add_format({"bold":True,"font_color":"white","bg_color":"#002c5f"}))
    for i,s in enumerate(scenarios):
        if not s.get("error"):
            b = s["battery"]
            sheet.write_row(i+1,1,[b["maxPowerMW"],b["capacityMWh"]])
    help_sheet = book.add_worksheet("Instructions")
    help_sheet.set_column(0,0,120)
    for i,line in enumerate([
        "Copy the size rows for each supplier. Fill A and D for each offer. Keep the first sheet and headers.",
        "Enter total installed cost including connection once. Enter 98 for 98% availability. Use values only.",
        "Blank E–G use the study assumptions. H is the lifetime internal discharge allowance. I records scope and exclusions.",
        "Match power, internal usable energy, efficiency and warranty basis. Different dispatch assumptions require another run."
    ]):
        help_sheet.write(i,0,line)
    book.close()
    return out.getvalue()


def excel_rows(content):
    # Only the small, first-sheet template is supported. Ignore styles, links and macros.
    with zipfile.ZipFile(io.BytesIO(content)) as archive:
        if sum(x.file_size for x in archive.infolist()) > 4_000_000:
            raise ValueError("Workbook too large. Use the blank template.")
        def xml(path):
            data = archive.read(path)
            if b"<!DOCTYPE" in data.upper() or b"\x00" in data:
                raise ValueError("Unsupported XML in workbook.")
            return ET.fromstring(data)
        strings = []
        if 'xl/sharedStrings.xml' in archive.namelist():
            strings = [''.join(n.itertext()) for n in xml("xl/sharedStrings.xml")]
        for row in xml("xl/worksheets/sheet1.xml").findall(".//{*}row"):
            values = [""]*len(COLUMNS)
            for cell in row.findall("{*}c"):
                if cell.find("{*}f") is not None:
                    raise ValueError("Paste values instead of formulas in the Quotes sheet.")
                col = cell.attrib["r"].rstrip("0123456789")
                value = cell.findtext("{*}v","")
                if cell.get("t") == "s":
                    value = strings[int(value)]
                if cell.get("t") == "inlineStr":
                    value = ''.join(cell.itertext())
                if value:
                    if len(col)!=1 or col not in 'ABCDEFGHI':
                        raise ValueError("Unexpected columns. Use the Quotes template.")
                    values[ord(col)-65] = value
            yield values


def parse(content):
    source = excel_rows(content) if content.startswith(b'PK') else csv.reader(io.StringIO(content.decode("utf-8-sig")))
    if next(source,None) != COLUMNS:
        raise ValueError("Use the original nine template headers in sheet 1 or a comma-separated UTF-8 CSV.")
    offers = []
    for i, values in enumerate(source,2):
        fields = [v.strip() for v in values]
        if not any(fields[:1]+fields[3:]):
            continue
        if len(fields)!=len(COLUMNS):
            raise ValueError(f"Check the nine fields on row {i}.")
        try:
            offers.append(Offer(**{k:v for k,v in zip(Offer.model_fields,fields) if v}))
        except ValueError as exc:
            raise ValueError(f"Row {i} needs supplier, MW, MWh, positive total price and valid optional terms.") from exc
    if not 1<=len(offers)<=120:
        raise ValueError("Provide 1 to 120 offers.")
    return offers


def register_quotes(app, lookup):
    @app.get("/api/sizing/{run_id}/offers")
    def download(run_id:str):
        return Response(template(lookup(run_id)["result"]["scenarios"]),
                        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                        headers={"Content-Disposition":"attachment; filename=FlexOptima-offers.xlsx"})

    @app.post("/api/sizing/{run_id}/offers")
    def upload(run_id:str, file:UploadFile):
        content=file.file.read(1_000_001)
        if len(content)>1_000_000:
            raise HTTPException(422,"Use a template under 1 MB.")
        scenarios = lookup(run_id)["result"]["scenarios"]
        try:
            offers=parse(content)
            match(offers,scenarios)
            return offers
        except ValueError as exc:
            raise HTTPException(422,str(exc)) from exc
        except (KeyError,IndexError,ET.ParseError,zipfile.BadZipFile,RuntimeError,csv.Error) as exc:
            raise HTTPException(422,"Unreadable supplier template.") from exc
