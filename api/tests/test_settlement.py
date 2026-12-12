"""清算値段から作る前営業日の板（/api/settlement_chain、#415 AC1〜AC5）: 純関数（基準日の選び方・清算値段 → 板・
使える板の判定）、サービス（キャッシュ・single-flight・run_id の照合・理由の符号）、アプリ（Cache-Control・ETag・
供給元ごとの 503）。偽の runner・時計。値はすべて架空（Black-76 で作った合成の清算値段。support.settlement_world）。"""

import json
import math
import threading
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal

import pytest
from support import (
    Clock,
    FakeRunner,
    World,
    black76,
    calendar_rows,
    jscc_world,
    jst,
    load_fixture,
    log_records,
    settlement_world,
)

from simulator_api import calendar as cal_mod
from simulator_api import chain, settlement, usable
from simulator_api import settings as st
from simulator_api.app import create_app
from simulator_api.service import (
    ChainService,
    FileChainService,
    NoSource,
    QuotesFileService,
    SettlementService,
    Unavailable,
)

D = date(2026, 11, 20)  # 架空の基準日（金曜）
NOW = jst(2026, 11, 20, 19, 0)  # 基準日の取り込みの後
CFG = st.Settings(project="example-project")
CAL = cal_mod.from_rows(calendar_rows())


def world(**kw) -> World:
    w = World()
    settlement_world(w, D, **kw)
    return w


def rows_of(w: World, d=D) -> list[dict]:
    return FakeRunner(w)("jscc_settlement", {"d": d})


def board(w=None, **kw) -> dict:
    return settlement.board_from_rows(rows_of(w or world(**kw)), "run-1", D, CAL)


# ---- 純関数: 基準日 ----

def _run(d, run_id, status="succeeded", hour=9):
    return {"business_date": d, "jscc_run_id": run_id, "status": status,
            "finished_at": datetime(d.year, d.month, d.day, hour, 40, tzinfo=UTC)}


def test_pick_latest_run_latest_succeeded_day():
    rows = [_run(D - timedelta(days=1), "a"), _run(D, "b", status="failed"), _run(D - timedelta(days=1), "c", hour=10),
            _run(D + timedelta(days=1), "future")]
    # 今日（D）は failed だけ → 前の日の最新の succeeded。今日より先の日は見ない
    assert settlement.pick_latest_run(rows, D) == (D - timedelta(days=1), "c")
    assert settlement.pick_latest_run(rows + [_run(D, "d")], D) == (D, "d")
    assert settlement.pick_latest_run([_run(D, "x", status="running")], D) is None
    assert settlement.pick_latest_run([], D) is None


@pytest.mark.parametrize("v,want", [(None, None), (0, None), (0.0, None), (-5.0, None), (float("nan"), None),
                                    (float("inf"), None), (True, None), ("12", None), (12.0, 12), (12, 12),
                                    (Decimal("7"), 7), (12.5, 12.5)])
def test_settlement_price(v, want):
    got = settlement.settlement_price(v)
    assert got == want and type(got) is type(want)


# ---- 純関数: 板 ----

def test_board_shape():
    obj = board()
    assert obj["schema_version"] == 1
    assert obj["snapshot_at"] == "2026-11-20T15:45:00+09:00"
    assert obj["reason"] == "settlement" and obj["source"] == "jscc_settlement"
    assert obj["delayed_minutes"] == 0
    assert obj["settlement_date"] == "2026-11-20"
    assert obj["spot"] == {"price": None, "price_time": None}
    # 先物 = D 15:45 の期近の四半期限月（2026-12）の清算値段（ミニの行は使わない）
    assert obj["future"] == {"price": 30000, "price_time": None, "contract_month": "2026-12",
                             "last_trading_day": "2026-12-10", "sq_date": "2026-12-11"}
    # 取引最終日 ≥ D の近い方から 2 限月（202611 は終わった限月、202702 は 3 番目）。週次の行は入らない
    assert [m["contract_month"] for m in obj["months"]] == ["2026-12", "2027-01"]
    assert [m["last_trading_day"] for m in obj["months"]] == ["2026-12-10", "2027-01-07"]
    ks = [r["k"] for r in obj["months"][0]["rows"]]
    assert ks == sorted(ks) and ks[0] == 24000 and ks[-1] == 36000 and len(ks) == 97
    for m in obj["months"]:
        for r in m["rows"]:
            for s in (r["call"], r["put"]):
                assert list(s) == list(chain.SIDE_KEYS)
                assert isinstance(s["bid"], int) and s["bid"] >= 1
                assert s["bid"] == s["ask"] == s["price"] == s["quotation"]
                assert s["quotation_date"] == "2026-11-20"
                assert all(s[k] is None for k in chain.SIDE_KEYS
                           if k not in ("bid", "ask", "price", "quotation", "quotation_date"))


def test_board_is_json_serializable_and_has_board_keys():
    obj = board()
    json.dumps(obj)
    # 今の板（/api/chain）と同じキー + settlement_date だけ
    want = set(load_fixture("latest"))
    assert set(obj) == want | {"settlement_date"}


def _implied_vol(cp, f, k, t, price):
    lo, hi = 1e-4, 3.0
    for _ in range(100):
        mid = (lo + hi) / 2
        if black76(cp, f, k, t, mid) < price:
            lo = mid
        else:
            hi = mid
    return (lo + hi) / 2


def test_board_recovers_forward_and_iv():
    """合成の清算値段（F = 30000・IV 20%）から、パリティの F と ATM の IV が戻る（bid = ask = 清算値段）"""
    obj = board()
    m = obj["months"][0]
    t = (date(2026, 12, 10) - D).days / 365
    atm = next(r for r in m["rows"] if r["k"] == 30000)
    f = atm["k"] + atm["call"]["bid"] - atm["put"]["ask"]
    assert abs(f - 30000) <= 1
    iv = _implied_vol("C", 30000, 30000, t, atm["call"]["bid"])
    assert abs(iv - 0.2) < 0.002


@pytest.mark.parametrize("missing", [None, 0.0, -1.0])
def test_board_missing_prices_are_null(missing):
    obj = board(price=lambda cp, pc, k, theo: missing if k == 30125 and pc == "P" else theo)
    row = next(r for r in obj["months"][0]["rows"] if r["k"] == 30125)
    assert all(v is None for v in row["put"].values())
    assert row["call"]["bid"] is not None


@pytest.mark.parametrize("d,months,future", [
    (date(2026, 11, 20), ["2026-12", "2027-01"], "2026-12"),
    (date(2026, 12, 10), ["2026-12", "2027-01"], "2026-12"),  # 202612 の取引最終日 = D は入る（≥ の等号）
    (date(2026, 12, 11), ["2027-01", "2027-02"], "2027-03"),  # SQ 日 = 翌限月・先物も次の四半期
])
def test_board_months_and_future_around_last_trading_day(d, months, future):
    w = World()
    settlement_world(w, d, futures=("202612", "202703"))
    obj = settlement.board_from_rows(rows_of(w, d), "run-1", d, CAL)
    assert [m["contract_month"] for m in obj["months"]] == months
    assert obj["future"]["contract_month"] == future
    assert obj["settlement_date"] == d.isoformat()


def test_board_inconsistent_run_id():
    w = world()
    w.jscc_rows[3]["jscc_run_id"] = "other"
    with pytest.raises(settlement.Inconsistent):
        settlement.board_from_rows(rows_of(w), "run-1", D, CAL)


def test_board_unusable_without_front_future():
    with pytest.raises(settlement.Unusable):
        board(futures=("202703",))  # 期近（2026-12）の先物が無い
    w = world()
    next(r for r in w.jscc_rows if r["product_code"] == "NK225F" and r["contract_period_code"] == "202612")[
        "price"] = 0.0
    with pytest.raises(settlement.Unusable):
        settlement.board_from_rows(rows_of(w), "run-1", D, CAL)


def test_board_unusable_without_months():
    with pytest.raises(settlement.Unusable):
        board(periods={"202611": date(2026, 11, 12)})


def _band_misses(n_missing):
    """1 限月の ±5%・500 円の倍数（F = 30000 → 28500〜31500 の 7 行使価格 × 2 = 14 行）のうち n_missing 行を NULL"""
    targets = [(k, pc) for k in range(28500, 32000, 500) for pc in ("C", "P")][:n_missing]
    return lambda cp, pc, k, theo: None if cp == "202612" and (k, pc) in targets else theo


def test_board_fill_ratio_in_board():
    board(price=_band_misses(1))  # 13/14 ≥ 9/10
    with pytest.raises(settlement.Unusable):
        board(price=_band_misses(2))  # 12/14 < 9/10
    # 500 円の倍数でない行・2 限月の欠けは数えない
    board(price=lambda cp, pc, k, theo: None if k % 500 or cp == "202701" else theo)


# ---- 純関数: 使える板の判定（usable.settlement_ok） ----

def _rows(priced: int, f=30000, ks=(29000, 29500, 30000, 30500, 31000), bad=None):
    out = []
    i = 0
    for k in ks:
        for typ in (1, 2):
            p = (100 if i < priced else bad)
            i += 1
            out.append({"type": typ, "target_price": k, "last_trading_day": date(2026, 12, 10), "bid": p, "ask": p})
    return out


def test_settlement_ok_boundary():
    assert usable.settlement_ok(_rows(9), 30000.0)  # ちょうど 9/10
    assert not usable.settlement_ok(_rows(8), 30000.0)
    assert not usable.settlement_ok(_rows(8, bad=0), 30000.0)  # 0 は清算値段なし
    assert usable.settlement_ok(_rows(10), 30000)


@pytest.mark.parametrize("f", [None, 0, 0.0, -1.0])
def test_settlement_ok_needs_future(f):
    assert not usable.settlement_ok(_rows(10), f)


def test_settlement_ok_empty_band_is_false():
    assert not usable.settlement_ok([], 30000.0)
    assert not usable.settlement_ok(_rows(10, ks=(20000, 40000)), 30000.0)  # 帯の外だけ = 分母 0


def test_board_ok_unchanged_by_refactor():
    # 今の板の判定（3/5・bid と ask の両方）は変わらない
    rows = _rows(6)
    assert usable.board_ok(rows, 30000.0)
    assert not usable.board_ok(_rows(5), 30000.0)
    rows[0]["ask"] = None
    assert not usable.board_ok(rows, 30000.0)


# ---- サービス ----

def svc(w=None, clock=None):
    clock = clock or Clock(NOW)
    runner = FakeRunner(w or world())
    return ChainService(runner, clock, clock.monotonic), runner, clock


def test_service_ok_queries_and_cache():
    s, runner, clock = svc()
    p = s.settlement_chain()
    obj = json.loads(p.json_bytes)
    assert obj["reason"] == "settlement" and p.reason == "settlement"
    assert p.snapshot_at == jst(2026, 11, 20, 15, 45)
    assert runner.names() == ["jscc_runs_range", "trading_calendar", "jscc_settlement"]
    assert runner.calls[0][1] == {"d0": D - timedelta(days=st.SETTLEMENT_SEARCH_DAYS), "d": D}
    assert runner.calls[2][1] == {"d": D}
    assert p.etag.startswith('"settlement-2026-11-20-') and "run-1" not in p.etag
    runner.reset()
    # 今日の取り込みを選べた = 取り込みの記録は JSCC_RUNS_TTL_SECONDS、板は (日, run_id, 版) で持つ
    clock.advance(st.JSCC_RUNS_TTL_SECONDS - 1)
    assert s.settlement_chain().json_bytes == p.json_bytes
    assert runner.names() == []
    clock.advance(2)
    s.settlement_chain()
    assert runner.names() == ["jscc_runs_range"]


def test_service_previous_day_rereads_runs_after_miss_ttl():
    """今日の取り込みがまだ無い（前の日の板）ときは JSCC_RUNS_MISS_TTL_SECONDS で記録を読み直し、取り込まれたら
    今日の板に替わる"""
    prev = D - timedelta(days=1)
    w = World()
    settlement_world(w, prev, run_id="run-0")
    s, runner, clock = svc(w)
    assert json.loads(s.settlement_chain().json_bytes)["settlement_date"] == "2026-11-19"
    settlement_world(w, D, run_id="run-1")
    clock.advance(st.JSCC_RUNS_MISS_TTL_SECONDS - 1)
    assert json.loads(s.settlement_chain().json_bytes)["settlement_date"] == "2026-11-19"
    clock.advance(2)
    runner.reset()
    assert json.loads(s.settlement_chain().json_bytes)["settlement_date"] == "2026-11-20"
    assert runner.names() == ["jscc_runs_range", "jscc_settlement"]  # カレンダーはキャッシュから


def test_service_searches_back_only_within_days():
    old = D - timedelta(days=st.SETTLEMENT_SEARCH_DAYS + 1)
    w = World()
    settlement_world(w, old)
    s, _, _ = svc(w)
    with pytest.raises(Unavailable) as e:
        s.settlement_chain()
    assert e.value.args == ("no_settlement",)


def test_service_no_run_and_failed_run():
    s, runner, _ = svc(World())
    with pytest.raises(Unavailable, match="no_settlement"):
        s.settlement_chain()
    assert runner.names() == ["jscc_runs_range"]  # 板もカレンダーも読まない
    s, _, _ = svc(world(status="failed"))
    with pytest.raises(Unavailable, match="no_settlement"):
        s.settlement_chain()


def test_service_inconsistent_is_not_cached():
    w = world()
    w.jscc_rows[0]["jscc_run_id"] = "other"
    s, runner, _ = svc(w)
    with pytest.raises(Unavailable, match="settlement_inconsistent"):
        s.settlement_chain()
    w.jscc_rows[0]["jscc_run_id"] = "run-1"
    runner.reset()
    assert s.settlement_chain().reason == "settlement"
    assert runner.names() == ["jscc_settlement"]


def test_service_unusable_is_cached():
    s, runner, _ = svc(world(futures=()))
    for _ in range(2):
        with pytest.raises(Unavailable, match="settlement_unusable"):
            s.settlement_chain()
    assert runner.count("jscc_settlement") == 1  # 不採用も (日, run_id, 版) で覚える（要求のたびに読まない）


def test_service_single_flight():
    w = world()
    gate = threading.Event()
    clock = Clock(NOW)
    runner = FakeRunner(w, gates={"jscc_settlement": gate})
    s = ChainService(runner, clock, clock.monotonic)
    out = []
    ts = [threading.Thread(target=lambda: out.append(s.settlement_chain())) for _ in range(3)]
    for t in ts:
        t.start()
    runner.started["jscc_settlement"].wait(5)
    gate.set()
    for t in ts:
        t.join(5)
    assert len(out) == 3 and len({p.json_bytes for p in out}) == 1
    assert runner.count("jscc_settlement") == 1 and runner.count("jscc_runs_range") == 1


def test_service_logs_counts_not_prices(capsys):
    s, _, _ = svc()
    s.settlement_chain()
    out = capsys.readouterr().out
    rec = next(r for r in log_records(out) if r.get("message") == "settlement_served")
    assert rec["business_date"] == "2026-11-20" and rec["months"] == 2 and rec["rows"] == 97 * 2
    assert rec["cache"] == "miss" and rec["queries"] == 2
    assert "30000" not in out and "run-1" not in out


def test_service_budget_stops_before_next_query():
    clock = Clock(NOW)
    runner = FakeRunner(world())

    def slow(name, params):
        rows = runner(name, params)
        clock.advance(st.REQUEST_BUDGET_SECONDS + 1)
        return rows

    s = SettlementService(slow, clock, clock.monotonic, calendar=lambda budget: CAL)
    with pytest.raises(Unavailable, match="request_budget"):
        s.get()
    assert runner.names() == ["jscc_runs_range"]


@pytest.mark.parametrize("make", [lambda tmp: FileChainService(tmp / "x.json"),
                                  lambda tmp: QuotesFileService(tmp / "q.json", tmp / "c.json", Clock(NOW)),
                                  lambda tmp: NoSource()])
def test_other_sources_are_no_source(tmp_path, make):
    with pytest.raises(Unavailable, match="no_source"):
        make(tmp_path).settlement_chain()


# ---- アプリ ----

def client(w=None, cfg=CFG, runner=None):
    clock = Clock(NOW)
    runner = runner or FakeRunner(w or world())
    app = create_app(runner=runner, clock=clock, monotonic=clock.monotonic, cfg=cfg, ai_cfg=st.AiSettings())
    return app.test_client(), runner


def test_app_ok_cache_control_etag_gzip():
    c, runner = client()
    res = c.get("/api/settlement_chain", headers={"Accept-Encoding": "gzip"})
    assert res.status_code == 200
    assert res.headers["Cache-Control"] == f"private, max-age={st.SETTLEMENT_MAX_AGE_SECONDS}"
    assert res.headers["Content-Encoding"] == "gzip"
    etag = res.headers["ETag"]
    plain = c.get("/api/settlement_chain")
    assert json.loads(plain.get_data())["reason"] == "settlement"
    assert c.get("/api/settlement_chain", headers={"If-None-Match": etag}).status_code == 304
    # パラメータは読まない（?at= も 400 にしない・キャッシュのキーにしない）
    runner.reset()
    assert c.get("/api/settlement_chain?at=2026-01-01&x=<script>").get_data() == plain.get_data()
    assert runner.names() == []


def test_app_previous_day_board_has_short_max_age():
    """今日の取り込みの前（清算値段の日が今日より前）の板はブラウザのキャッシュも短く（304 も同じ）"""
    w = World()
    settlement_world(w, D - timedelta(days=1), run_id="run-0")
    c, _ = client(w)
    res = c.get("/api/settlement_chain")
    assert res.status_code == 200 and res.get_json()["settlement_date"] == "2026-11-19"
    assert res.headers["Cache-Control"] == f"private, max-age={st.SETTLEMENT_PREVIOUS_MAX_AGE_SECONDS}"
    again = c.get("/api/settlement_chain", headers={"If-None-Match": res.headers["ETag"]})
    assert again.status_code == 304
    assert again.headers["Cache-Control"] == f"private, max-age={st.SETTLEMENT_PREVIOUS_MAX_AGE_SECONDS}"
    assert st.SETTLEMENT_PREVIOUS_MAX_AGE_SECONDS == st.JSCC_RUNS_MISS_TTL_SECONDS


def test_app_does_not_change_chain():
    """清算値の板があっても /api/chain は変わらない（使える板が無ければ 503 のまま）"""
    c, runner = client()
    assert c.get("/api/chain").status_code == 503
    assert "jscc_settlement" not in runner.names()


def test_app_unavailable_is_503_without_detail():
    c, _ = client(World())
    res = c.get("/api/settlement_chain")
    assert res.status_code == 503 and res.get_json() == {"error": "unavailable"}
    assert res.headers["Cache-Control"] == "no-store"
    c, _ = client(runner=FakeRunner(world(), errors={"jscc_settlement": RuntimeError("secret project 123")}))
    res = c.get("/api/settlement_chain")
    assert res.status_code == 503 and "secret" not in res.get_data(as_text=True)


@pytest.mark.parametrize("kind", ["file", "quotes", "jscc_none"])
def test_app_without_jscc_bigquery_is_503(kind, tmp_path):
    files = {"chain_file": tmp_path / "x.json", "quotes_file": tmp_path / "q.json",
             "calendar_file": tmp_path / "c.json"}
    cfg = (st.Settings(project="example-project", domain_overrides=(("jscc", "none"),)) if kind == "jscc_none"
           else st.Settings(project="example-project", data_source=kind, **files))
    c, runner = client(cfg=cfg)
    res = c.get("/api/settlement_chain")
    assert res.status_code == 503 and res.get_json() == {"error": "unavailable"}
    assert "jscc_settlement" not in runner.names()


def test_app_board_file_with_jscc_bigquery(tmp_path):
    """板が file でも DATA_SOURCE_JSCC=bigquery なら清算値の板を返す（全領域 bigquery と同じバイト列・ETag）"""
    (tmp_path / "x.json").write_text(json.dumps(load_fixture("latest")), encoding="utf-8")
    mixed = st.Settings(project="example-project", data_source="file", chain_file=tmp_path / "x.json",
                        domain_overrides=(("jscc", "bigquery"),))
    a, runner = client(cfg=mixed)
    b, _ = client()
    ra, rb = a.get("/api/settlement_chain"), b.get("/api/settlement_chain")
    assert ra.status_code == rb.status_code == 200
    assert ra.get_data() == rb.get_data() and ra.headers["ETag"] == rb.headers["ETag"]
    assert set(runner.names()) == {"jscc_runs_range", "trading_calendar", "jscc_settlement"}


def test_jscc_scenarios_still_work_with_settlement_rows():
    """同じ日の清算値段の行（全限月・全行使価格）があっても /api/jscc_scenarios の読みは変わらない"""
    w = World()
    jscc_world(w, D)
    settlement_world(w, D, add_run=False)
    c, _ = client(w)
    res = c.get("/api/jscc_scenarios?date=2026-11-20&i=NK225E-202612-P-30000&i=NK225E-202612-P-29500")
    obj = res.get_json()
    assert res.status_code == 200 and obj["status"] == "ok" and obj["missing"] == []
    assert c.get("/api/settlement_chain").status_code == 200


def test_snapshot_at_is_close_of_business_date():
    assert settlement.snapshot_at(D) == datetime(2026, 11, 20, 15, 45, tzinfo=cal_mod.JST)
    assert math.isclose(settlement.snapshot_at(D).timestamp(), jst(2026, 11, 20, 15, 45).timestamp())
