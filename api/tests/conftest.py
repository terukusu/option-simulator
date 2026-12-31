import sys
import threading
from pathlib import Path

import pytest

TESTS_DIR = Path(__file__).resolve().parent
API_ROOT = TESTS_DIR.parent
PKG_DIR = API_ROOT / "src" / "simulator_api"
REPO_ROOT = API_ROOT.parent

# support（合成の板・偽の runner）を import できるようにする
sys.path.insert(0, str(TESTS_DIR))


@pytest.fixture(autouse=True)
def _fresh_dukascopy(monkeypatch):
    """Dukascopy のプロセス共通の枠・1 日の上限・ファイルのキャッシュをテストごとに新しくする（#450）"""
    from simulator_api import dukascopy

    monkeypatch.setattr(dukascopy, "_SLOTS", threading.BoundedSemaphore(dukascopy.MAX_RUNNING))
    monkeypatch.setattr(dukascopy, "_BUDGET", dukascopy.DailyBudget(dukascopy._BUDGET.clock))
    monkeypatch.setattr(dukascopy, "_CACHE", dukascopy.FileCache())
