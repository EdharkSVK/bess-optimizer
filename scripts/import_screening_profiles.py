"""Import approved source files; no credentials or runtime downloads.

Prefer the original ELMAS 52-week Time_series_18_clusters.csv. Legacy prepared
hourly UTC datetime,loadMW extracts remain supported with their documented
monthly-template replay. Retain the original archive for source auditing.
"""
import argparse
import csv
import hashlib
import io
import json
import re
import xml.etree.ElementTree as ET
import zipfile
from datetime import datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

import numpy as np

from backend.presets import parse_load_csv
from backend.profiles import DATA, UTC


def write_pack(destination, preset, year, hourly, source, url, license, raw, transformation, **metadata):
    pack = dict(sourceYear=year, hourly=list(map(float, hourly)), source=source, url=url,
                license=license, sourceSha256=hashlib.sha256(raw).hexdigest(), transformation=transformation, **metadata)
    destination.mkdir(parents=True, exist_ok=True)
    (destination / f'preset-{preset}.json').write_text(json.dumps(pack, separators=(',', ':')), encoding='utf-8')


def import_ote(path, destination):
    raw = path.read_bytes()
    ns = {'s': 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'}
    with zipfile.ZipFile(path) as archive:
        strings = [''.join(x.itertext()) for x in ET.fromstring(archive.read('xl/sharedStrings.xml'))]
        rows = ET.fromstring(archive.read('xl/worksheets/sheet1.xml')).findall('s:sheetData/s:row', ns)
    records = []
    header = False
    for row in rows:
        cells = {}
        for cell in row:
            value = cell.find('s:v', ns)
            if value is not None:
                cells[re.sub(r'\d', '', cell.attrib['r'])] = strings[int(value.text)] if cell.attrib.get('t') == 's' else value.text
        if cells.get('G') == 'TDD4 ČR':
            header = True
        if 'A' in cells and 'G' in cells and cells.get('C', '').startswith(tuple(f'{h:02d}:' for h in range(24))):
            records.append(cells)
    if not header or not records:
        raise ValueError('Expected official OTE workbook with G = TDD4 ČR and quarter-hour interval starts.')
    year = (datetime(1899, 12, 30) + timedelta(days=float(records[0]['A']))).year
    zone = ZoneInfo('Europe/Prague')
    start = datetime(year, 1, 1, tzinfo=zone).astimezone(UTC)
    values = {}
    for i, record in enumerate(records):
        stamp = start + timedelta(minutes=15 * i)
        local = stamp.astimezone(zone)
        source_date = (datetime(1899, 12, 30) + timedelta(days=float(record['A']))).date()
        if source_date != local.date() or record['C'][:5] != local.strftime('%H:%M'):
            raise ValueError(f'OTE timestamp mismatch at quarter {i}; inspect source DST convention.')
        values[stamp] = float(record['G'])
    if start + len(records) * timedelta(minutes=15) != datetime(year + 1, 1, 1, tzinfo=zone).astimezone(UTC):
        raise ValueError('OTE year is incomplete.')
    # Cyclic boundary extends the first local hour to the missing final UTC hour.
    utc_start = datetime(year, 1, 1, tzinfo=UTC)
    hours = int((datetime(year + 1, 1, 1, tzinfo=UTC) - utc_start).total_seconds() / 3600)
    hourly = []
    for i in range(hours):
        quarters = []
        for q in range(4):
            stamp = utc_start + timedelta(hours=i, minutes=15*q)
            quarters.append(values.get(stamp, values[start + timedelta(minutes=15*q)]))
        hourly.append(float(np.mean(quarters)))
    write_pack(destination, 'residential', year, hourly, f'OTE normalized TDD4 ČR {year}',
               'https://www.ote-cr.cz/cs/statistika/typove-diagramy-dodavek-elektriny/normalizovane-tdd',
               'OTE published data; attribution and OTE terms apply (not asserted CC BY)', raw,
               'TDD4 column; actual local quarter starts checked including DST; mean quarters per UTC hour; '
               'first source hour wraps at final UTC boundary; replay monthly local day-type/hour means.')


def import_elmas_clusters(path, destination):
    """Import the original publisher's 52-week file, without extending/smoothing it."""
    raw = path.read_bytes()
    reader = csv.DictReader(io.StringIO(raw.decode('utf-8-sig')), delimiter=';')
    if reader.fieldnames != ['Time', *map(str, range(1, 19))]:
        raise ValueError('Expected original ELMAS Time;1;...;18 cluster file.')
    rows = list(reader)
    start = datetime(2018, 1, 1)
    if len(rows) != 8736 or any(datetime.fromisoformat(r['Time']) != start + timedelta(hours=i)
                              for i, r in enumerate(rows)):
        raise ValueError('Expected ELMAS 52 weeks: Jan 1 through Dec 30, 2018, continuous labeled hours.')
    columns = {key: np.array([float(r[column].replace(',', '.')) / 1000 for r in rows])
               for key, column in [('office', '5'), ('retail', '2')]}
    if any(not np.isfinite(v).all() or (v < 0).any() or v.sum() <= 0 for v in columns.values()):
        raise ValueError('ELMAS consumption must be finite, nonnegative and have positive energy.')
    for key, column, name in [('office', '5', 'Office'), ('retail', '2', 'Trades (non food)')]:
        write_pack(destination, key, 2018, columns[key], f'Bellinguer et al. ELMAS cluster {column}: {name}',
                   'https://doi.org/10.6084/m9.figshare.23889780', 'CC BY 4.0', raw,
                   'Original semicolon/decimal-comma cluster column; weighted hourly kWh divided by 1000 '
                   'to hourly mean MW. All 8,736 published observations retained, no smoothing, clipping or '
                   'de-standardization. The publisher describes these columns as weighted consumption in kWh.',
                   sourceColumn=column, calendarKind='published-local-hours',
                   sourceStartLocal='2018-01-01T00:00:00', sourceEndLocal='2018-12-30T23:00:00',
                   calendarAssumption='UNCONFIRMED source timezone and interval convention: treat published '
                   'labels as local hour starts (Europe/Paris, matching Prague clock). File has 24 labeled '
                   'hours every day, including DST dates. Skip the nonexistent target spring hour; reuse '
                   'the published 02:00 value for both autumn folds. This is a sector screening proxy.',
                   replay='Nearest seasonal source observation with the same weekday and local hour; '
                   'no averaging or target-holiday flattening. Dec 31 and leap dates use this same rule; '
                   'annual MWh scaled once. Source is 52 weeks, not a complete civil year.',
                   paper='https://doi.org/10.1038/s41597-023-02542-z')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--ote-xlsx', type=Path)
    parser.add_argument('--elmas-office-csv', type=Path)
    parser.add_argument('--elmas-retail-csv', type=Path)
    parser.add_argument('--elmas-clusters-csv', type=Path, help='Original Time_series_18_clusters.csv (52 weeks).')
    parser.add_argument('--destination', type=Path, default=DATA)
    args = parser.parse_args()
    if args.elmas_clusters_csv and (args.elmas_office_csv or args.elmas_retail_csv):
        parser.error('Choose the original ELMAS cluster file or prepared extracts, not both; no profiles imported.')
    if args.ote_xlsx:
        import_ote(args.ote_xlsx, args.destination)
    if args.elmas_clusters_csv:
        import_elmas_clusters(args.elmas_clusters_csv, args.destination)
    for key, path, cluster in (('office', args.elmas_office_csv, '5 Office'),
                               ('retail', args.elmas_retail_csv, '2 Trades (non food)')):
        if path:
            raw = path.read_bytes()
            data = parse_load_csv(raw.decode('utf-8-sig'))
            if data['year'] != 2018:
                raise ValueError('ELMAS extract must retain the 2018 source calendar.')
            write_pack(args.destination, key, 2018, data['hourly'], f'Bellinguer et al. ELMAS cluster {cluster}',
                       'https://doi.org/10.6084/m9.figshare.23889780', 'CC BY 4.0', raw,
                       'User-provided hourly UTC cluster extract; replay monthly local day-type/hour means. '
                       'Checksum identifies the supplied extract; retain its derivation from original archive.')


if __name__ == '__main__':
    main()
