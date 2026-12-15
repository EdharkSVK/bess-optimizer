"""Bounded in-process cache for independent daily solves. No uploaded data on disk."""
from collections import OrderedDict, deque
from concurrent.futures import ProcessPoolExecutor
from concurrent.futures.process import BrokenProcessPool
from hashlib import sha256
import json
from multiprocessing import get_context
import os
from pathlib import Path
import zlib

from .domain import MARKETS
from .engine import optimize, solve_day

REVISION = sha256(Path(__file__).with_name('engine.py').read_bytes()).hexdigest()


def key_for(info, battery, markets):
    # The validated stage arrays have no timestamps or source metadata. These are
    # attached only in the parent when reconstructing the delivery schedule.
    inputs = [(m, markets[m].product_minutes, markets[m].prices) for m in MARKETS if m in markets]
    return sha256(json.dumps([REVISION, info, battery.model_dump(), inputs],
                             sort_keys=True, allow_nan=False).encode()).digest()


class DailyCache:
    def __init__(self, workers=None, limit=64*1024*1024):
        self.workers = max(1, min(4, workers or int(os.getenv("FLEX_WORKERS", "3"))))
        self.pool = None
        self.limit = limit
        self.used = 0
        self.hits = 0
        self.data = OrderedDict()
        self.scores = OrderedDict()

    def close(self):
        if self.pool:
            self.pool.shutdown(wait=False, cancel_futures=True)
            self.pool = None

    def remember(self, key, stages):
        payload = zlib.compress(json.dumps(stages, allow_nan=False).encode(), 1)
        self.used -= len(self.data.pop(key, b''))
        self.data[key] = payload
        self.used += len(payload)
        while self.used > self.limit:
            self.used -= len(self.data.popitem(last=False)[1])

    def recall(self, key):
        payload = self.data.get(key)
        if payload is None:
            return None
        self.data.move_to_end(key)
        self.hits += 1
        return json.loads(zlib.decompress(payload))

    def independent(self, jobs, solve):
        """Bounded ordered map for reset days. Only the parent touches the LRU."""
        pending = deque()
        try:
            for key, args in jobs:
                saved = self.recall(key)
                task = None
                if saved is None:
                    if not self.pool:
                        self.pool = ProcessPoolExecutor(self.workers, mp_context=get_context("spawn"))
                    task = self.pool.submit(solve, *args)
                pending.append((key, saved, task))
                if len(pending) >= 2*self.workers:
                    yield self._take(pending)
            while pending:
                yield self._take(pending)
        except BrokenProcessPool:
            self.close()
            raise
        finally:
            for _, _, task in pending:
                if task:
                    task.cancel()

    def _take(self, pending):
        key, saved, task = pending.popleft()
        if task is None:
            return saved
        value = task.result()
        self.remember(key, value)
        return value

    def stream(self, study, battery, path, info):
        parallel = len(study.days) >= 8 and self.workers > 1
        pending = deque()
        days = iter(study.days.values())
        try:
            while True:
                while len(pending) < (2*self.workers if parallel else 1):
                    markets = next(days, None)
                    if markets is None:
                        break
                    key = key_for(info, battery, markets)
                    hit = self.data.get(key)
                    task = None
                    if hit is not None:
                        self.data.move_to_end(key)
                    elif parallel:
                        if not self.pool:
                            self.pool = ProcessPoolExecutor(self.workers, mp_context=get_context("spawn"))
                        task = self.pool.submit(solve_day, markets, battery, path)
                    pending.append((key, hit, task, markets))
                if not pending:
                    return
                key, hit, task, markets = pending.popleft()
                if hit is not None:
                    self.hits += 1
                    yield json.loads(zlib.decompress(hit))
                else:
                    stages = task.result() if task else solve_day(markets, battery, path)
                    self.remember(key, stages)
                    yield stages
        except BrokenProcessPool:
            self.close()
            raise
        finally:
            for _, _, task, _ in pending:
                if task:
                    task.cancel()

    def calculate(self, study, battery, progress):
        return optimize(study, battery, progress, cache=self)
