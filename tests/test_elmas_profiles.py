"""ELMAS original-file import and fluctuation-preserving calendar replay."""
import csv
import hashlib
import json
from datetime import datetime

import numpy as np
import pytest

from backend.btm import BtmRequest, Size
from backend.presets import HOUR, load_for, local_grid, source_pack
from scripts import import_screening_profiles as importer
from test_solar import catalog, wait_job


@pytest.fixture
def elmas_csv(tmp_path):
    path = tmp_path / 'Time_series_18_clusters.csv'
    start = datetime(2018, 1, 1)
    with path.open('w', encoding='utf-8', newline='') as stream:
        writer = csv.writer(stream, delimiter=';')
        writer.writerow(['Time', *map(str, range(1, 19))])
        for i in range(8736):
            writer.writerow([(start + i * HOUR).isoformat(sep=' '),
                             *(str(1000 * c + i / 10).replace('.', ',') for c in range(1, 19))])
    return path


def test_original_cluster_import_keeps_all_published_values(elmas_csv, tmp_path):
    destination = tmp_path / 'packs'
    importer.import_elmas_clusters(elmas_csv, destination)
    for key, cluster in [('office', 5), ('retail', 2)]:
        pack = json.loads((destination / f'preset-{key}.json').read_text())
        np.testing.assert_array_equal(pack['hourly'], [(1000 * cluster + i / 10) / 1000 for i in range(8736)])
        assert pack['sourceSha256'] == hashlib.sha256(elmas_csv.read_bytes()).hexdigest()
        assert pack['sourceYear'] == 2018
        assert pack['calendarKind'] == 'published-local-hours'
        assert pack['sourceColumn'] == str(cluster)
        assert pack['license'] == 'CC BY 4.0'
        assert 'unconfirmed' in pack['calendarAssumption'].lower()
        assert len(set(pack['hourly'])) == 8736


@pytest.mark.parametrize('bad', ['gap', 'negative', 'nonfinite', 'header'])
def test_original_import_rejects_bad_sources(elmas_csv, tmp_path, bad):
    text = elmas_csv.read_text()
    if bad == 'gap':
        text = text.replace('2018-01-01 01:00:00', '2018-01-01 02:00:00', 1)
    elif bad == 'header':
        text = text.replace('Time;', 'Date;', 1)
    elif bad == 'negative':
        text = text.replace('2000,0', '-1', 1)
    else:
        text = text.replace('5000,0', 'nan', 1)
    elmas_csv.write_text(text)
    with pytest.raises(ValueError):
        importer.import_elmas_clusters(elmas_csv, tmp_path / 'bad')
    assert not (tmp_path / 'bad/preset-office.json').exists()


def test_elmas_replay_keeps_local_weekday_hour_and_observed_values(elmas_csv, tmp_path):
    from backend.presets import published_indices
    from types import SimpleNamespace
    destination = tmp_path / 'packs'
    importer.import_elmas_clusters(elmas_csv, destination)
    catalog = SimpleNamespace(path=destination)
    pack = source_pack(catalog, 'office')
    original = np.asarray(pack['hourly'])
    request = BtmRequest(presetId='office', technology='industrial', annualLoadMWh=1000,
                         importTariff=150, exportTariff=30, sizes=[Size(pvMWp=1)])
    for year in [2018, 2020, 2021]:
        indices = published_indices(year, pack['sourceYear'], len(original))
        values = load_for(request, catalog, 'office', year)
        np.testing.assert_allclose(values, original[indices] * 1000 / original[indices].sum())
        assert values.sum() == pytest.approx(1000)
        assert len(np.unique(values)) > 8000
        for target, index in zip(local_grid(year), indices):
            source = datetime(2018, 1, 1) + int(index) * HOUR
            assert source.weekday() == target.weekday() and source.hour == target.hour
        if year == 2018:
            # UTC 00:00 is local 01:00; no artificial one-hour clock shift.
            assert indices[0] == 1
            # DST repeats the published 02:00 value, without fabricating a second observation.
            autumn = [(t, i) for t, i in zip(local_grid(year), indices) if t.month == 10 and t.day == 28 and t.hour == 2]
            assert len(autumn) == 2 and autumn[0][1] == autumn[1][1]


def test_elmas_source_pack_rejects_truncated_import(elmas_csv, tmp_path):
    from types import SimpleNamespace
    importer.import_elmas_clusters(elmas_csv, tmp_path / 'packs')
    path = tmp_path / 'packs/preset-office.json'
    pack = json.loads(path.read_text()); pack['hourly'].pop(); path.write_text(json.dumps(pack))
    with pytest.raises(ValueError, match='Invalid source data'):
        source_pack(SimpleNamespace(path=path.parent), 'office')


@pytest.mark.parametrize('legacy_flag', ['--elmas-office-csv', '--elmas-retail-csv'])
def test_import_cli_rejects_competing_sources_before_writing(elmas_csv, tmp_path, monkeypatch, legacy_flag):
    from backend.profiles import year_start
    destination = tmp_path / 'mixed'
    legacy = tmp_path / 'legacy.csv'
    legacy.write_text('datetime,loadMW\n' + '\n'.join(f'{year_start(2018) + i * HOUR},1' for i in range(8760)))
    monkeypatch.setattr('sys.argv', ['import_screening_profiles', '--elmas-clusters-csv', str(elmas_csv),
        legacy_flag, str(legacy), '--destination', str(destination)])
    with pytest.raises(SystemExit) as error:
        importer.main()
    assert error.value.code == 2
    assert not destination.exists()


@pytest.mark.parametrize('preset', ['office', 'retail'])
def test_elmas_preset_api_and_dispatch_reconcile(elmas_csv, catalog, preset):
    from fastapi.testclient import TestClient
    from backend.app import create_app
    importer.import_elmas_clusters(elmas_csv, catalog.path)
    with TestClient(create_app(profile_path=catalog.path)) as client:
        profiles = client.get('/api/profiles').json()['presets']
        assert next(p for p in profiles if p['id'] == preset)['available']
        run_id, result = wait_job(client, client.post('/api/btm/runs', json=dict(
            presetId=preset, technology='industrial', annualLoadMWh=1000,
            importTariff=150, exportTariff=30, years=[2020],
            sizes=[dict(pvMWp=1, batteryMW=.5, batteryMWh=1)])))
        assert result['provenance']['load']['source']['sourceColumn'] == ('5' if preset == 'office' else '2')
        _, detail = wait_job(client, client.post(f'/api/btm/runs/{run_id}/detail',
            json=dict(candidate=2, year=2020, site=preset)))
        rows = detail['rows']
        assert len(rows) == 8784
        assert sum(r['loadMW'] for r in rows) == pytest.approx(1000)
        assert len(set(r['loadMW'] for r in rows)) > 8000
        assert sum(r['importMW'] for r in rows) == pytest.approx(result['candidates'][2]['summary']['importedMWh']['median'])
        for r in rows:
            assert r['loadMW'] == pytest.approx(r['pvToLoadMW'] + r['batteryToLoadMW'] + r['importMW'])
            assert r['pvMW'] == pytest.approx(r['pvToLoadMW'] + r['pvChargeMW'] + r['exportMW'] + r['curtailMW'])
