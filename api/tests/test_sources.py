"""供給元の口（sources.py。#154）: DATA_SOURCE の値 → 実装の表が 1 か所にあり、どの供給元も同じ口を持つ。
領域ごとの供給元（#412）: どの起動できる組み合わせでも 9 本が応答し、一括の値と同じ応答を返し、runner は 1 つ。
足の領域の指数の足（#449・#450）: 偽の送信（support.FakeIndexOpen = FakeHyperliquid・FakeDukascopy）で
外へつながない。"""

import inspect
import itertools
import json
from datetime import date, timedelta
from pathlib import Path

import pytest
from conftest import REPO_ROOT
from support import (
    FAKE_AWS_KEY,
    FAKE_AWS_SECRET,
    Clock,
    FakeDukascopy,
    FakeHyperliquid,
    FakeIndexOpen,
    FakeRunner,
    World,
    cm_daily_row,
    cm_rows,
    fake_aws,
    fut_row,
    jscc_factor_world,
    jscc_world,
    jst,
    load_fixture,
    opt_row,
    settlement_world,
    synth_board,
)
from test_quotes import quotes_from_board

from simulator_api import settings as st
from simulator_api import sources
from simulator_api.app import create_app
from simulator_api.service import CalendarFileService, ChainService, FileChainService, NoSource, QuotesFileService

METHODS = ("chain", "calendar", "atm_iv", "atm_daily", "future_bars", "option_bars")


def test_builders_match_settings():
    assert set(sources.BUILDERS) == set(st.DATA_SOURCES)


@pytest.mark.parametrize("cls", [ChainService, FileChainService, QuotesFileService])
def test_implementations_have_the_interface(cls):
    for name in METHODS:
        assert callable(getattr(cls, name, None)), f"{cls.__name__}.{name}"
        want = list(inspect.signature(getattr(sources.DataSource, name)).parameters)
        got = list(inspect.signature(getattr(cls, name)).parameters)
        assert len(got) == len(want), f"{cls.__name__}.{name} の引数"


def test_build_selects_implementation(tmp_path):
    clock = Clock(jst(2026, 10, 13, 21, 46))
    bq = sources.build(st.Settings(project="example-project"), FakeRunner(World()), clock, clock.monotonic)
    assert isinstance(bq, ChainService)
    f = sources.build(st.Settings(data_source="file", chain_file=tmp_path / "c.json"), None, clock, clock.monotonic)
    assert isinstance(f, FileChainService)
    q = sources.build(st.Settings(data_source="quotes", quotes_file=tmp_path / "q.json",
                                  calendar_file=tmp_path / "cal.json"), None, clock, clock.monotonic)
    assert isinstance(q, QuotesFileService)


def test_unknown_source_rejected_at_startup():
    with pytest.raises(ValueError):
        st.Settings(data_source="other")
    with pytest.raises(ValueError):
        st.from_env({"DATA_SOURCE": "other"})


def test_quotes_settings_from_env():
    cfg = st.from_env({"DATA_SOURCE": "quotes", "QUOTES_FILE": "/x/q.json", "CALENDAR_FILE": "/x/cal.json"})
    assert cfg.data_source == "quotes"
    assert cfg.quotes_file == Path("/x/q.json") and cfg.calendar_file == Path("/x/cal.json")
    with pytest.raises(ValueError):
        st.from_env({"DATA_SOURCE": "quotes", "QUOTES_FILE": "/x/q.json"})
    with pytest.raises(ValueError):
        st.from_env({"DATA_SOURCE": "quotes", "CALENDAR_FILE": "/x/cal.json"})
    # quotes は GCP のプロジェクトを要らない
    assert st.from_env({"DATA_SOURCE": "quotes", "QUOTES_FILE": "a", "CALENDAR_FILE": "b"}).project == ""


# ---- 領域ごとの供給元（#412・ADR-0015） ----

ALL_METHODS = (*METHODS, "jscc_scenarios", "jscc_factors", "settlement_chain")
NOW = jst(2026, 11, 20, 10, 0)  # 架空の金曜の日中（JSCC の基準日の範囲の中）
JSCC_DAY = date(2026, 11, 20)
# 9 エンドポイント（JSCC は基準日 = JSCC_DAY。銘柄・限月は合成の 4 表にあるもの。清算値の板は #415）
REQUESTS = (
    ("chain", "/api/chain"),
    ("calendar", "/api/calendar"),
    ("iv", "/api/atm_iv?tf=1h"),
    ("daily", "/api/atm_daily"),
    ("bars", "/api/future_bars?tf=1h"),
    ("bars", "/api/option_bars?ltd=2026-12-10&k=30000&type=put&tf=1h"),
    ("jscc", "/api/jscc_scenarios?date=2026-11-20&i=NK225E-202612-P-30000"),
    ("jscc", "/api/jscc_factors?date=2026-11-20&p=202612"),
    ("jscc", "/api/settlement_chain"),
)


def world() -> World:
    """偽の BigQuery の中身: NOW の 1 分前の使える板と、IV 推移・日次の値・足・JSCC の合成の行（架空の値）"""
    w = World()
    at = NOW - timedelta(minutes=1)
    w.add(at, synth_board(at, ltd=date(2026, 12, 10), ltd2=date(2027, 1, 7)), 30000.0)
    w.cm = cm_rows(NOW - timedelta(hours=6), NOW)
    w.cm_daily = [cm_daily_row(jst(2026, 11, d, 14, 0), l1=date(2026, 12, 10), l2=date(2027, 1, 7))
                  for d in (17, 18, 19)]
    w.fut = [fut_row(NOW - timedelta(minutes=m), 30000.0 + m) for m in range(1, 120, 5)]
    w.opt = [opt_row(NOW - timedelta(hours=h), ltd=date(2026, 12, 10)) for h in range(1, 6)]
    jscc_world(w, JSCC_DAY)
    jscc_factor_world(w, JSCC_DAY)
    settlement_world(w, JSCC_DAY, add_run=False)  # 同じ取り込みの清算値段（#415）
    return w


@pytest.fixture(scope="module")
def files(tmp_path_factory):
    """一時ファイル: CHAIN_FILE = 合成の板、QUOTES_FILE = 合成の板から作った気配の一覧、CALENDAR_FILE = 同梱の版"""
    d = tmp_path_factory.mktemp("sources")
    fx = load_fixture("latest")
    (d / "chain.json").write_text(json.dumps(fx), encoding="utf-8")
    (d / "quotes.json").write_text(json.dumps(quotes_from_board(fx)), encoding="utf-8")
    (d / "calendar.json").write_bytes((REPO_ROOT / "data" / "calendar" / "calendar.json").read_bytes())
    return {"chain_file": d / "chain.json", "quotes_file": d / "quotes.json", "calendar_file": d / "calendar.json"}


def settings(files, data_source="bigquery", overrides=()) -> st.Settings:
    # dukascopy の組は架空の AWS の資格情報（AWS の文書の架空の鍵と架空の秘密）
    return st.Settings(data_source=data_source, project="example-project", domain_overrides=tuple(overrides),
                       aws_credentials=fake_aws(), **files)


def app_for(cfg: st.Settings, w: World | None = None, index_open=None):
    clock = Clock(NOW)
    runner = FakeRunner(w or world())
    # 指数の足の偽の送信（外へつながない。POST = Hyperliquid、GET = Dukascopy）
    index_open = index_open or FakeIndexOpen(FakeHyperliquid(now=clock), FakeDukascopy(now=clock))
    app = create_app(runner=runner, clock=clock, monotonic=clock.monotonic, cfg=cfg, ai_cfg=st.AiSettings(),
                     index_open=index_open)
    return app.test_client(), runner


def test_domain_tables_match_settings():
    assert set(sources.PARTS) == set(st.DOMAINS)
    for d in st.DOMAINS:
        assert set(sources.PARTS[d]) == set(st.DOMAIN_KINDS[d]), d
    assert list(sources.DOMAIN_METHODS) == list(st.DOMAINS)
    owned = [m for ms in sources.DOMAIN_METHODS.values() for m in ms]
    protocol = [n for n, v in vars(sources.DataSource).items() if callable(v) and not n.startswith("_")]
    assert sorted(owned) == sorted(set(owned)) == sorted(protocol) == sorted(ALL_METHODS)


@pytest.mark.parametrize("cls", [NoSource, sources.Composite])
def test_new_implementations_have_the_interface(cls):
    for name in ALL_METHODS:
        assert callable(getattr(cls, name, None)), f"{cls.__name__}.{name}"
        want = list(inspect.signature(getattr(sources.DataSource, name)).parameters)
        got = list(inspect.signature(getattr(cls, name)).parameters)
        assert len(got) == len(want), f"{cls.__name__}.{name} の引数"


def test_calendar_file_part_has_calendar():
    want = list(inspect.signature(sources.DataSource.calendar).parameters)
    assert len(inspect.signature(CalendarFileService.calendar).parameters) == len(want)


def startable(combo) -> bool:
    """起動できる組（指数の足は取引カレンダーが要る = calendar none × bars hyperliquid / dukascopy は起動時に止まる。
    #449・#450）"""
    kinds = dict(zip(st.DOMAINS, combo, strict=True))
    return not (kinds["calendar"] == "none" and kinds["bars"] in st.INDEX_BAR_KINDS)


ALL_COMBOS = list(itertools.product(*(st.DOMAIN_KINDS[d] for d in st.DOMAINS)))
COMBOS = [c for c in ALL_COMBOS if startable(c)]


def test_combinations_count(files):
    # chain 4 × calendar 3 × iv・daily・jscc 2^3 × bars 4 = 384 から
    # calendar none × bars hyperliquid / dukascopy の 4 × 2^3 × 2 = 64 を除く
    assert len(ALL_COMBOS) == 4 * 3 * 2 ** 3 * 4 == 384
    assert len(COMBOS) == 384 - 4 * 2 ** 3 * 2 == 320
    for combo in ALL_COMBOS:
        if not startable(combo):
            with pytest.raises(ValueError) as e:
                st.Settings(project="example-project", domain_overrides=tuple(zip(st.DOMAINS, combo, strict=True)),
                            aws_credentials=fake_aws(), **files)
            assert "取引カレンダー" in str(e.value)


@pytest.mark.parametrize("combo", COMBOS, ids=["-".join(c) for c in COMBOS])
def test_every_combination_answers(files, combo):
    """どの組み合わせでも 9 本が例外なく応答し、none の領域は 503 か no_source、他は 200"""
    overrides = tuple(zip(st.DOMAINS, combo, strict=True))
    client, _ = app_for(settings(files, overrides=overrides))
    kinds = dict(overrides)
    for domain, url in REQUESTS:
        res = client.get(url)
        if url == "/api/settlement_chain":  # 板の JSON（JSCC の領域。none は 503）
            if kinds[domain] == "none":
                assert res.status_code == 503 and res.get_json() == {"error": "unavailable"}, url
            else:
                assert res.status_code == 200 and res.get_json()["reason"] == "settlement", url
        elif domain == "jscc":
            assert res.status_code == 200, url
            obj = res.get_json()
            if kinds[domain] == "none":
                assert obj["status"] == "unavailable" and obj["reason"] == "no_source", url
            else:
                assert obj["status"] == "ok", url  # 合成の 4 表・当て直しの行がある
        elif kinds[domain] == "none" or (url.startswith("/api/option_bars") and kinds[domain] in st.INDEX_BAR_KINDS):
            # 銘柄の推移は公開の取得元に無い（#449・#450）
            assert res.status_code == 503 and res.get_json() == {"error": "unavailable"}, url
        else:
            assert res.status_code == 200, (url, kinds[domain])
            if url.startswith("/api/future_bars"):
                obj = res.get_json()
                assert obj["bars"], (url, combo)
                assert ("instrument" in obj) is (kinds[domain] in st.INDEX_BAR_KINDS), url


def snapshot(client) -> list[tuple]:
    out = []
    for _, url in REQUESTS:
        for enc in ({}, {"Accept-Encoding": "gzip"}):
            res = client.get(url, headers=enc)
            out.append((url, bool(enc), res.status_code, res.get_data(), res.headers.get("ETag"),
                        res.headers.get("Cache-Control"), res.headers.get("Content-Encoding")))
    return out


@pytest.mark.parametrize("source", st.DATA_SOURCES)
def test_explicit_domains_match_data_source(files, source):
    """DATA_SOURCE だけ（今の BUILDERS の経路）と、同じ値を 6 領域で明示（Composite の経路）で応答が一致"""
    legacy_client, _ = app_for(settings(files, source))
    explicit = tuple(st.LEGACY_DOMAINS[source].items())
    explicit_cfg = settings(files, source, explicit)
    assert isinstance(sources.build(explicit_cfg, FakeRunner(World()), Clock(NOW), Clock(NOW).monotonic),
                      sources.Composite)
    explicit_client, _ = app_for(explicit_cfg)
    got, want = snapshot(explicit_client), snapshot(legacy_client)
    assert [r[2] for r in want].count(200) >= 4  # 比べる中身がある（全部 503 で一致、ではない）
    assert got == want


def test_bigquery_domains_share_one_runner(monkeypatch):
    made = []

    class CountingRunner:
        def __init__(self, cfg):
            made.append(self)

        def start_warm(self):
            pass

        def __call__(self, name, params):
            raise AssertionError("build ではクエリしない")

    monkeypatch.setattr(sources.bq, "BigQueryRunner", CountingRunner)
    overrides = tuple((d, "bigquery" if d in ("chain", "iv", "jscc") else "none") for d in st.DOMAINS)
    clock = Clock(NOW)
    service = sources.build(st.Settings(project="example-project", domain_overrides=overrides), None, clock,
                            clock.monotonic)
    assert len(made) == 1
    assert isinstance(service.parts["chain"], ChainService)
    assert service.parts["iv"] is service.parts["chain"] is service.parts["jscc"]
    assert isinstance(service.parts["calendar"], NoSource)


def test_bigquery_domains_share_queries_through_app(monkeypatch):
    """bigquery の領域が複数（chain・calendar・iv・jscc）でも、app 経由のクエリは 1 つの runner に集まり、
    共有の ChainService のキャッシュ（取引カレンダー）も 1 回だけ読む"""
    made = []

    class CountingRunner(FakeRunner):
        def __init__(self, cfg):
            super().__init__(world())
            made.append(self)

        def start_warm(self):
            pass

    monkeypatch.setattr(sources.bq, "BigQueryRunner", CountingRunner)
    on = ("chain", "calendar", "iv", "jscc")
    overrides = tuple((d, "bigquery" if d in on else "none") for d in st.DOMAINS)
    clock = Clock(NOW)
    app = create_app(clock=clock, monotonic=clock.monotonic, ai_cfg=st.AiSettings(),
                     cfg=st.Settings(project="example-project", domain_overrides=overrides))
    assert len(made) == 1
    client = app.test_client()
    for domain, url in REQUESTS:
        res = client.get(url)
        assert res.status_code == (503 if domain in ("daily", "bars") else 200), url
    runner = made[0]
    names = set(runner.names())
    assert {"latest_runs", "trading_calendar", "atm_cm_iv"} <= names
    assert any(n.startswith("jscc_") for n in names)
    assert not names & {"atm_cm_daily", "future_bars", "option_bars"}  # none の領域はクエリしない
    assert runner.count("trading_calendar") == 1  # 板と /api/calendar が同じ ChainService のキャッシュを使う
    assert len(made) == 1


def test_no_bigquery_domain_makes_no_runner(monkeypatch):
    made = []
    monkeypatch.setattr(sources.bq, "BigQueryRunner", lambda cfg: made.append(cfg))
    overrides = tuple((d, "none") for d in st.DOMAINS)
    clock = Clock(NOW)
    sources.build(st.Settings(domain_overrides=overrides), None, clock, clock.monotonic)
    assert made == []


def test_calendar_file_domain_matches_quotes_calendar(files):
    """calendar=file の部品と DATA_SOURCE=quotes の /api/calendar は同じ実装（応答のバイト列・ETag が同じ）"""
    a, _ = app_for(settings(files, overrides=(("calendar", "file"),)))
    b, _ = app_for(settings(files, "quotes"))
    ra, rb = a.get("/api/calendar"), b.get("/api/calendar")
    assert ra.status_code == rb.status_code == 200
    assert ra.get_data() == rb.get_data() and ra.headers["ETag"] == rb.headers["ETag"]


# ---- JSCC を板の供給元と切り離して読む（#414。D16・K18） ----

# JSCC の要求（基準日の当日・取り込み前の日・当て直しの当日・遡り）。銘柄・限月は合成の 4 表にあるもの
JSCC_REQUESTS = (
    "/api/jscc_scenarios?date=2026-11-20&i=NK225E-202612-P-30000&i=NK225F-202612",
    "/api/jscc_scenarios?date=2026-11-19&i=NK225E-202612-P-30000",  # 11-19 の取り込みが無い = not_ready
    "/api/jscc_factors?date=2026-11-20&p=202612",
    "/api/jscc_factors?date=2026-11-19&p=202612",  # 11-19 は取り込みの記録が無い（not_ready の日）= 11-18 に遡る
)


def jscc_board_world() -> World:
    """world() に 11-18 の JSCC の 4 表と r・g を足す（11-19 は記録も 4 表も無い = 1 日遡る確認用。架空の値）"""
    w = world()
    prev = JSCC_DAY - timedelta(days=2)
    jscc_world(w, prev, run_id="run-0", seed=3)
    jscc_factor_world(w, prev, run_id="run-0", seed=4)
    return w


def jscc_snapshot(client) -> list[tuple]:
    out = []
    for url in JSCC_REQUESTS:
        for enc in ({}, {"Accept-Encoding": "gzip"}):
            res = client.get(url, headers=enc)
            out.append((url, bool(enc), res.status_code, res.get_data(), res.headers.get("ETag"),
                        res.headers.get("Cache-Control"), res.headers.get("Content-Encoding")))
    return out


@pytest.mark.parametrize("chain", ["file", "quotes"])
def test_jscc_with_file_or_quotes_board_matches_bigquery(files, chain):
    """板が file・quotes でも DATA_SOURCE_JSCC=bigquery なら、JSCC の応答は全領域 bigquery と同じ（バイト列・ETag・
    キャッシュの指示・gzip）。JSCC の読みは板・カレンダーの供給元に依存しない"""
    mixed, mixed_runner = app_for(settings(files, chain, (("jscc", "bigquery"),)), jscc_board_world())
    full, full_runner = app_for(settings(files), jscc_board_world())
    got, want = jscc_snapshot(mixed), jscc_snapshot(full)
    assert got == want
    # 比べる中身がある（全部 unavailable で一致、ではない）: 当日の 2 本は ok、取り込み前は not_ready、遡りは 11-18
    objs = {url: json.loads(gzip_free(mixed, url)) for url in JSCC_REQUESTS}
    assert [objs[u]["status"] for u in JSCC_REQUESTS] == ["ok", "unavailable", "ok", "ok"]
    assert objs[JSCC_REQUESTS[1]]["reason"] == "not_ready"
    assert objs[JSCC_REQUESTS[0]]["business_date"] == objs[JSCC_REQUESTS[2]]["business_date"] == "2026-11-20"
    assert objs[JSCC_REQUESTS[3]]["business_date"] == "2026-11-18"
    # 板・カレンダーも読み、それでも BigQuery に問い合わせるのは JSCC の表だけ（板・カレンダーは file・quotes の部品）
    assert mixed.get("/api/chain").status_code == 200
    # calendar: file = none（503）、quotes = CALENDAR_FILE（200）。どちらも BigQuery を読まない
    assert mixed.get("/api/calendar").status_code == (503 if chain == "file" else 200)
    names = mixed_runner.names()
    assert names and all(n.startswith("jscc_") for n in names), sorted(set(names))
    # 対照: 全領域 bigquery では同じ 2 本が板・カレンダーのクエリを出す（上の検査が効いている）
    assert full.get("/api/chain").status_code == 200 and full.get("/api/calendar").status_code == 200
    assert {"latest_runs", "trading_calendar"} <= set(full_runner.names())
    src = mixed.get("/api/sources").get_json()["domains"]
    assert src["jscc"]["kind"] == "bigquery" and src["chain"]["kind"] == chain


def gzip_free(client, url) -> bytes:
    res = client.get(url)
    assert res.status_code == 200 and res.headers.get("Content-Encoding") is None, url
    return res.get_data()


# ---- 足の領域の指数の足（#449・ADR-0016） ----

def test_sources_json_index_bars(files):
    cfg = settings(files, "file", (("calendar", "file"), ("bars", "hyperliquid")))
    obj = sources.sources_json(cfg)
    assert obj["domains"]["bars"] == {"kind": "hyperliquid", "since": None}
    client, _ = app_for(cfg)
    assert client.get("/api/sources").get_json()["domains"]["bars"] == {"kind": "hyperliquid", "since": None}


@pytest.mark.parametrize("calendar", ["bigquery", "file"])
def test_index_bars_read_calendar_from_calendar_domain(files, calendar):
    """カレンダーは calendar の領域の部品から読む（bigquery は ChainService のキャッシュを共有。file は BigQuery を
    読まない）"""
    cfg = settings(files, "file", (("calendar", calendar), ("bars", "hyperliquid")))
    fake = FakeHyperliquid(now=Clock(NOW))
    client, runner = app_for(cfg, index_open=fake)
    assert client.get("/api/future_bars?tf=1h").status_code == 200
    assert client.get("/api/calendar").status_code == 200
    if calendar == "bigquery":
        assert runner.names() == ["trading_calendar"]  # 足とカレンダーで 1 回だけ
    else:
        assert runner.names() == []
    assert len(fake.calls) == 1


# ---- dukascopy（#450・ADR-0016 決定 3・7） ----

def dukascopy_settings(files, calendar="file") -> st.Settings:
    return settings(files, "file", (("calendar", calendar), ("bars", "dukascopy")))


def test_sources_json_dukascopy(files):
    cfg = dukascopy_settings(files)
    assert sources.sources_json(cfg)["domains"]["bars"] == {"kind": "dukascopy", "since": None}
    client, _ = app_for(cfg)
    res = client.get("/api/sources")
    assert res.get_json()["domains"]["bars"] == {"kind": "dukascopy", "since": None}
    text = res.get_data(as_text=True)
    for word in (FAKE_AWS_KEY, FAKE_AWS_SECRET, "amazonaws", "wallaby", "JPNIDXJPY"):
        assert word not in text, word


@pytest.mark.parametrize("calendar", ["bigquery", "file"])
def test_dukascopy_reads_calendar_from_calendar_domain(files, calendar):
    cfg = dukascopy_settings(files, calendar)
    fake = FakeDukascopy(now=Clock(NOW))
    client, runner = app_for(cfg, index_open=FakeIndexOpen(dukascopy=fake))
    res = client.get("/api/future_bars?tf=1h")
    assert res.status_code == 200 and res.get_json()["instrument"] == "index" and res.get_json()["bars"]
    assert runner.names() == (["trading_calendar"] if calendar == "bigquery" else [])
    assert fake.calls and all(c["method"] == "GET" for c in fake.calls)
