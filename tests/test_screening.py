import numpy as np
import pytest

from backend.screening import daily_margin


def test_solar_recovers_clipped_energy_at_shared_connection():
    prices = np.array([30., 150.])
    pv = [2., 0.]
    recovery = daily_margin(prices, pv, 1, 1, 1, curtailed_only=True)
    # Seven 1/8 MWh steps fit in the one-hour charge window after losses.
    stored = 7 / 8
    assert recovery == pytest.approx(stored * (np.sqrt(.85) * 150 - 20))
    assert daily_margin(prices, pv, 1, 1, 1) == pytest.approx(recovery)
    assert daily_margin(prices, pv, 1, 1, 0) == 0


def test_solar_values_shifting_separately_from_curtailment():
    prices = [10., 150.]
    assert daily_margin(prices, [1., 0.], 1, 1, 1, curtailed_only=True) == 0
    assert daily_margin(prices, [1., 0.], 1, 1, 1) > 0


def test_standalone_nonprofitable_cycle_and_negative_price_charging():
    assert daily_margin([50., 50.], [0, 0], 1, 2, 1, standalone=True) == 0
    assert daily_margin([-100., 100.], [0, 0], 1, 2, 1, standalone=True) > 0
    assert daily_margin([-100.], [0], 1, 2, 1, standalone=True) == 0


def test_screen_hurdle_uses_paired_battery_value():
    from backend.profiles import ProfileCatalog
    from backend.screening import ScreenRequest, screen

    request = ScreenRequest(kind='BtM', power=1, duration=2, buy=0, sell=0, hurdle=0)
    result = screen(request, ProfileCatalog(), None, lambda _: None)
    assert len(result['rows']) == 9
    assert result['passing'] == 0
    assert all(row['value'] == 0 for row in result['rows'])
    assert result['minDaysPerYear'] is None
