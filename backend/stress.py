"""One-factor sensitivities. Frozen inputs always remain available for comparison."""
from dataclasses import replace
from math import fsum
import time
from threading import Event
from typing import Literal
from uuid import uuid4

from fastapi import HTTPException, Response
from pydantic import BaseModel, ConfigDict, Field, model_validator

from .domain import Battery
from .economics import Costs, evaluate


FEE_SHOCKS = {"upFee": "up", "downFee": "down", "fcrFee": "fcr"}


class Shock(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)
    kind: Literal['floor', 'cap', 'compress', 'wear', 'efficiency', 'cycles', 'upFee', 'downFee', 'fcrFee']
    value: float = Field(ge=0, le=1e7)

    @model_validator(mode="after")
    def limits(self):
        if self.kind == 'floor' and self.value != 0:
            raise ValueError('The negative-price test floors prices at zero.')
        if self.kind == 'efficiency' and not 0 < self.value <= 100:
            raise ValueError('Efficiency must be above 0 and at most 100%.')
        if (self.kind == 'compress' or self.kind in FEE_SHOCKS) and not 0 <= self.value <= 100:
            raise ValueError('Reduction must be between 0 and 100%.')
        return self

    def reserve_inputs(self, frozen):
        key = FEE_SHOCKS.get(self.kind)
        if not key:
            return frozen
        if not frozen or key not in frozen["info"]["config"]["services"]:
            raise ValueError("Select a service included in the original sizing run.")
        def adjust(entry):
            if entry is None:
                return None
            fee, fraction, price, mw = entry
            return (fee*(1-self.value/100), fraction, price, mw)
        days = {day: {**signals, key: [adjust(v) for v in signals[key]]}
                for day, signals in frozen["days"].items()}
        return dict(frozen, days=days)

    def inputs(self, study, batteries):
        if self.kind in FEE_SHOCKS:
            return study, batteries
        if self.kind in ('wear', 'cycles', 'efficiency'):
            key = dict(wear='wearCostPerMWh', cycles='maxCyclesPerDay',
                       efficiency='roundtripEfficiency')[self.kind]
            v = self.value / 100 if self.kind == 'efficiency' else self.value
            return study, [Battery(**{**b.model_dump(), key: v}) for b in batteries]

        def transform(product):
            mean = fsum(product.prices) / len(product.prices)
            def adjust(price):
                if self.kind == 'floor':
                    return max(price, 0.)
                if self.kind == 'cap':
                    return min(price, self.value)
                return price + (mean - price) * (self.value/100)
            return replace(product, prices=tuple(map(adjust, product.prices)))
        days = {day: {k: transform(p) for k, p in markets.items()} for day, markets in study.days.items()}
        return replace(study, days=days), batteries


class Batch(BaseModel):
    tests: list[Shock] = Field(min_length=1, max_length=9)


def register_tests(app, lock, lookup, enqueue, compare):
    @app.post('/api/sizing/{run_id}/economics')
    def economics(run_id: str, costs: Costs, month: str = ""):
        result = lookup(run_id)['result']
        if not any(not s.get("error") for s in result["scenarios"]):
            raise HTTPException(422, "No completed sizes.")
        if month and not ((len(month) == 4 and month.isdigit()) or
                          (len(month) == 7 and month[4] == '-' and month[:4].isdigit()
                           and month[5:].isdigit() and 1 <= int(month[5:]) <= 12)):
            raise HTTPException(422, "Expected YYYY or YYYY-MM.")
        try:
            return evaluate(result, costs, month, lookup(run_id)['_context']['study'].preview.get('desk',{}).get('zone','CSV'))
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from exc

    @app.post('/api/sizing/{run_id}/stress', status_code=202)
    def stress(run_id: str, batch: Batch):
        row = lookup(run_id)
        ctx = row['_context']
        good = [s for s in row['result']['scenarios'] if not s.get('error')]
        if not good:
            raise HTTPException(422, 'At least one completed size is required.')
        batteries = [ctx['batteries'][s['index']] for s in good]
        tests = list(row['result'].get('tests', []))
        shocks = [t for t in batch.tests if not any(t.model_dump()==v['shock'] for v in tests)]
        if len(set((t.kind,t.value) for t in shocks)) != len(shocks):
            raise HTTPException(422, 'Choose distinct sensitivities.')
        if len(tests) + len(shocks) > 12:
            raise HTTPException(422, 'Keep up to 12 stress tests per study. Remove a case first.')
        count = len(ctx['study'].days)*len(good)
        cancel = Event()

        def run(progress):
            for position, shock in enumerate(shocks):
                if cancel.is_set():
                    break
                study, changed = shock.inputs(ctx['study'], batteries)
                case = dict(joint=shock.reserve_inputs(ctx.get("joint")), operation=ctx.get("operation"),
                            cache=app.state.cache, cancel=cancel, details={}, physical=False)
                def update(u):
                    with lock:
                        row['touched'] = time.monotonic()
                    progress({**u, 'completed': position*count+u['completed'], 'shock': shock.model_dump()})
                outcome = compare(study, changed, case, update)
                if outcome['cancelled']:
                    break
                for s, base in zip(outcome['scenarios'], good):
                    if s.get('error'):
                        raise ValueError(s['error'])
                    s['index'] = base['index']
                test_id = str(uuid4())
                test = dict(id=test_id, shock=shock.model_dump(), **outcome)
                with lock:
                    ctx.setdefault('testDetails', {})[test_id] = {
                        base['index']:case['details'][i] for i,base in enumerate(good)}
                    tests.append(test)
                    row['result'] = {**row['result'], 'tests':list(tests)}
            return dict(cancelled=cancel.is_set(), tests=tests)
        return enqueue('stress', count*len(shocks), run, {'cancel':cancel, 'parent':run_id})

    @app.get('/api/sizing/{run_id}/stress/{test_id}/{index}')
    def detail(run_id:str, test_id:str, index:int):
        data = lookup(run_id)['_context'].get('testDetails',{}).get(test_id,{}).get(index)
        if data is None:
            raise HTTPException(404, 'Stress dispatch unavailable.')
        return Response(data, media_type='application/json', headers={'Content-Encoding':'gzip'})

    @app.delete('/api/sizing/{run_id}/stress/{test_id}')
    def delete(run_id:str, test_id:str):
        with lock:
            row = lookup(run_id)
            if any(r['kind']=='stress' and r['status'] in ('queued','running')
                   and r['_context']['parent']==run_id for r in app.state.runs.values() if 'kind' in r):
                raise HTTPException(409, 'Wait for stress tests to finish.')
            row['_context'].get('testDetails',{}).pop(test_id,None)
            row['result'] = {**row['result'], 'tests':[t for t in row['result'].get('tests',[]) if t['id']!=test_id]}
        return {'id':test_id}
