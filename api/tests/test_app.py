"""Flask のアプリ（AC-5 の応答・ログ、AC-6 の /api/calendar、AC-7 のヘッダ・入力、AC-10 の静的ファイル、
#90 の manifest・アイコン）。"""

import gzip
import json
import re
import threading
from datetime import timedelta

import pytest
from support import Clock, FakeRunner, World, jst, load_fixture, synth_board

from simulator_api import bq
from simulator_api import settings as st
from simulator_api.app import ROOT_FILES, SECURITY_HEADERS, create_app

# optionchan のビューアーと同じ CSP（#90 の前の値）。#90 で manifest-src 'self' を 1 つ足した
VIEWER_CSP = ("default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; "
              "base-uri 'none'; form-action 'none'; frame-ancestors 'none'")
CSP = ("default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; manifest-src 'self'; "
       "connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'")
CFG = st.Settings(project="example-project")


def make(world=None, errors=None, cfg=CFG, **kw):
    fx = load_fixture("latest")
    if world is None:
        world = World()
        world.add_fixture(fx)
    clock = Clock(jst(2026, 10, 13, 21, 46))
    runner = FakeRunner(world, errors=errors)
    app = create_app(runner=runner, clock=clock, monotonic=clock.monotonic, cfg=cfg, **kw)
    return app.test_client(), runner, clock


def assert_security_headers(res):
    assert res.headers["Content-Security-Policy"] == CSP
    assert res.headers["X-Content-Type-Options"] == "nosniff"
    assert res.headers["Referrer-Policy"] == "no-referrer"
    assert res.headers["X-Frame-Options"] == "DENY"


def directives(csp):
    return {d.strip() for d in csp.split(";") if d.strip()}


def test_csp():
    # #90 AC-4(c): ビューアーの CSP に manifest-src 'self' を足しただけ（他のディレクティブは同じ）
    assert SECURITY_HEADERS["Content-Security-Policy"] == CSP
    assert directives(CSP) == directives(VIEWER_CSP) | {"manifest-src 'self'"}


def test_chain_ok_headers():
    client, _, _ = make()
    res = client.get("/api/chain")
    assert res.status_code == 200
    assert res.headers["Content-Type"] == "application/json; charset=utf-8"
    assert res.headers["Cache-Control"] == "private, max-age=60"
    assert res.headers["Vary"] == "Accept-Encoding"
    # "<snapshot_at>-<finished_at>-<reason>-<カレンダーの版>"（UTC の秒）
    assert re.fullmatch(r'"\d+-\d+-latest-\d+"', res.headers["ETag"])
    assert_security_headers(res)
    body = res.get_json()
    assert body["schema_version"] == 1 and body["reason"] == "latest"


def test_chain_etag_304():
    client, runner, _ = make()
    etag = client.get("/api/chain").headers["ETag"]
    res = client.get("/api/chain", headers={"If-None-Match": etag})
    assert res.status_code == 304
    assert res.data == b""
    assert res.headers["ETag"] == etag
    assert_security_headers(res)
    assert client.get("/api/chain", headers={"If-None-Match": '"other"'}).status_code == 200


def test_chain_gzip():
    client, _, _ = make()
    plain = client.get("/api/chain").data
    res = client.get("/api/chain", headers={"Accept-Encoding": "gzip, deflate"})
    assert res.headers["Content-Encoding"] == "gzip"
    assert gzip.decompress(res.data) == plain
    assert len(res.data) < len(plain) / 3
    res = client.get("/api/chain", headers={"Accept-Encoding": "gzip;q=0"})
    assert "Content-Encoding" not in res.headers


def test_chain_at_is_400_without_reflection(capsys):
    # AC-7: ?at= は後段（#33 では 400）。本文・ログに入力値を含めず、BigQuery を呼ばない
    client, runner, _ = make()
    probe = "2026-10-13T12:00:00+09:00<script>"
    res = client.get("/api/chain", query_string={"at": probe})
    assert res.status_code == 400
    assert res.get_json() == {"error": "bad_request"}
    assert res.headers["Cache-Control"] == "no-store"
    assert_security_headers(res)
    assert probe.encode() not in res.data and b"2026" not in res.data
    out = capsys.readouterr().out
    assert "2026-10-13T12" not in out and "script" not in out
    assert json.loads(out.splitlines()[-1])["event"] == "bad_request"
    assert runner.calls == []


def test_chain_unknown_params_ignored():
    client, _, _ = make()
    assert client.get("/api/chain?foo=1").status_code == 200


def test_chain_runner_error_is_503_with_type_only(capsys):
    # AC-5: runner の例外 → 503。応答に例外本文を含まず、ログは例外の型だけ
    secret = "projects/123456/datasets/secret: Access Denied for user@example.com"
    client, _, _ = make(errors={"latest_runs": PermissionError(secret)})
    res = client.get("/api/chain")
    assert res.status_code == 503
    assert res.get_json() == {"error": "unavailable"}
    assert res.headers["Cache-Control"] == "no-store"
    assert_security_headers(res)
    out = capsys.readouterr().out
    assert "123456" not in out and "example.com" not in out and "Access Denied" not in out
    rec = [json.loads(line) for line in out.splitlines() if '"query_failed"' in line][-1]
    assert rec["error_type"] == "PermissionError" and rec["severity"] == "ERROR"


def test_chain_no_usable_board_is_503():
    w = World()
    at = jst(2026, 10, 13, 21, 31)
    w.add(at, synth_board(at, quoted=0), 30000.0)
    client, _, _ = make(world=w)
    res = client.get("/api/chain")
    assert res.status_code == 503
    assert res.get_json() == {"error": "unavailable"}


def test_chain_logs_served(capsys):
    client, _, _ = make()
    client.get("/api/chain")
    recs = [json.loads(line) for line in capsys.readouterr().out.splitlines()]
    served = [r for r in recs if r["event"] == "chain_served"][-1]
    assert served["reason"] == "latest" and served["board_reads"] == 1 and served["snapshot_at"]
    assert isinstance(served["elapsed_ms"], int) and served["elapsed_ms"] >= 0


def test_calendar_endpoint():
    # AC-6: 版の全行を日付の昇順で、covered_until・listed_until・version_at を含む
    w = World()
    w.calendar = list(reversed(w.calendar))
    client, _, _ = make(world=w)
    res = client.get("/api/calendar")
    assert res.status_code == 200
    assert res.headers["Cache-Control"] == "private, max-age=3600"
    assert res.headers["Content-Type"] == "application/json; charset=utf-8"
    assert_security_headers(res)
    body = res.get_json()
    assert set(body) == {"schema_version", "source", "version_at", "covered_until", "listed_until", "days"}
    dates = [d["date"] for d in body["days"]]
    assert dates == sorted(dates) and len(dates) == len(w.calendar)
    assert any(d["is_trading_day"] for d in body["days"]) and not all(d["is_trading_day"] for d in body["days"])
    assert body["version_at"].endswith("+09:00")
    etag = res.headers["ETag"]
    assert client.get("/api/calendar", headers={"If-None-Match": etag}).status_code == 304


def test_calendar_error_is_503():
    client, _, _ = make(errors={"trading_calendar": RuntimeError("x")})
    res = client.get("/api/calendar")
    assert res.status_code == 503 and res.get_json() == {"error": "unavailable"}
    assert client.get("/api/chain").status_code == 503


def test_healthz_does_not_touch_bigquery():
    client, runner, _ = make()
    res = client.get("/healthz")
    assert res.status_code == 200 and res.data == b"ok\n"
    assert_security_headers(res)
    assert runner.calls == []


# ---- /api/sources（#412） ----

def test_sources_default_all_bigquery():
    client, runner, _ = make()
    res = client.get("/api/sources?foo=1")  # 知らないパラメータは無視
    assert res.status_code == 200
    assert res.headers["Content-Type"] == "application/json; charset=utf-8"
    assert res.headers["Cache-Control"] == "no-cache"
    assert "ETag" not in res.headers
    assert_security_headers(res)
    obj = json.loads(res.data)
    assert obj == {"schema_version": 1, "domains": {
        "chain": {"kind": "bigquery", "since": None},
        "calendar": {"kind": "bigquery", "since": None},
        "iv": {"kind": "bigquery", "since": "2010-01-01"},
        "daily": {"kind": "bigquery", "since": "2010-01-01"},
        "bars": {"kind": "bigquery", "since": "2010-01-01"},
        "jscc": {"kind": "bigquery", "since": "2026-11-16"}}}
    assert list(obj["domains"]) == list(st.DOMAINS)
    gz = client.get("/api/sources", headers={"Accept-Encoding": "gzip"})
    assert gz.headers["Content-Encoding"] == "gzip" and gzip.decompress(gz.data) == res.data
    assert runner.calls == []  # BigQuery に触れない


def test_sources_mixed(tmp_path):
    cfg = st.Settings(project="example-project", quotes_file=tmp_path / "q.json", calendar_file=tmp_path / "c.json",
                      domain_overrides=(("chain", "quotes"), ("calendar", "none"), ("iv", "none"),
                                        ("daily", "none"), ("bars", "none"), ("jscc", "bigquery")))
    client, runner, _ = make(cfg=cfg)
    obj = client.get("/api/sources").get_json()
    none = {"kind": "none", "since": None}
    assert obj["domains"] == {"chain": {"kind": "quotes", "since": None}, "calendar": none, "iv": none,
                              "daily": none, "bars": none, "jscc": {"kind": "bigquery", "since": "2026-11-16"}}
    assert runner.calls == []
    # ファイルのパス・プロジェクトは返さない
    text = client.get("/api/sources").get_data(as_text=True)
    assert str(tmp_path) not in text and "example-project" not in text


def test_startup_logs_resolved_domains(tmp_path, capsys):
    cfg = st.Settings(project="example-project", chain_file=tmp_path / "secret-path.json",
                      domain_overrides=(("chain", "file"), ("jscc", "none")))
    make(cfg=cfg)
    out = capsys.readouterr().out
    rec = [json.loads(line) for line in out.splitlines() if '"data_sources"' in line]
    assert len(rec) == 1 and rec[0]["severity"] == "INFO"
    assert rec[0]["domains"] == {"chain": "file", "calendar": "bigquery", "iv": "bigquery", "daily": "bigquery",
                                 "bars": "bigquery", "jscc": "none"}
    assert "secret-path" not in out and "example-project" not in out  # 種類だけ（パス・プロジェクトは出さない）


def test_sources_file_source(tmp_path):
    cfg = st.Settings(data_source="file", chain_file=tmp_path / "chain.json")
    obj = create_app(cfg=cfg, ai_cfg=st.AiSettings()).test_client().get("/api/sources").get_json()
    assert {d: v["kind"] for d, v in obj["domains"].items()} == {
        "chain": "file", "calendar": "none", "iv": "none", "daily": "none", "bars": "none", "jscc": "none"}
    assert all(v["since"] is None for v in obj["domains"].values())


def test_not_found_has_headers():
    client, _, _ = make()
    res = client.get("/nope")
    assert res.status_code == 404
    assert_security_headers(res)


# ---- 静的ファイル（AC-10）----

@pytest.fixture
def static_dir(tmp_path):
    d = tmp_path / "dist"
    (d / "assets").mkdir(parents=True)
    (d / "index.html").write_text("<!doctype html><title>t</title>", encoding="utf-8")
    (d / "assets" / "index-abc.js").write_text("console.log(1)", encoding="utf-8")
    (tmp_path / "secret.txt").write_text("secret", encoding="utf-8")
    # #90: manifest とアイコン（中身はダミー）と、決まった名前以外の直下のファイル（配らないこと）
    for name in ROOT_FILES:
        (d / name).write_text(f"root:{name}", encoding="utf-8")
    (d / "secret.txt").write_text("secret", encoding="utf-8")
    (d / "index-abc.js").write_text("secret()", encoding="utf-8")
    return d


def test_static_files(static_dir):
    client, _, _ = make(cfg=st.Settings(project="example-project", static_dir=static_dir))
    res = client.get("/")
    assert res.status_code == 200 and b"<title>t</title>" in res.data
    assert res.headers["Cache-Control"] == "no-cache"
    assert_security_headers(res)
    res = client.get("/assets/index-abc.js")
    assert res.status_code == 200 and res.data == b"console.log(1)"
    assert res.headers["Cache-Control"] == "private, max-age=31536000, immutable"
    assert_security_headers(res)
    for path in ("/assets/../index.html", "/assets/..%2f..%2fsecret.txt", "/assets/%2e%2e/%2e%2e/secret.txt",
                 "/assets/missing.js", "/index.html/../../secret.txt"):
        r = client.get(path)
        assert r.status_code == 404, path
        assert b"secret" not in r.data


ROOT_FILE_TYPES = {
    "/manifest.webmanifest": "application/manifest+json",
    "/favicon.svg": "image/svg+xml",
    "/apple-touch-icon.png": "image/png",
    "/icon-192.png": "image/png",
    "/icon-512.png": "image/png",
}


def test_root_files_names():
    assert {f"/{n}": t for n, t in ROOT_FILES.items()} == ROOT_FILE_TYPES


def test_root_files(static_dir):
    # #90 AC-4(a): 5 つの名前は 200・Content-Type・no-cache・ETag で 304・CSP
    client, _, _ = make(cfg=st.Settings(project="example-project", static_dir=static_dir))
    for path, mimetype in ROOT_FILE_TYPES.items():
        res = client.get(path)
        assert res.status_code == 200, path
        assert res.data == f"root:{path[1:]}".encode(), path
        assert res.mimetype == mimetype, path  # SVG は Werkzeug が "; charset=utf-8" を付ける
        assert res.headers["Cache-Control"] == "no-cache", path
        assert "manifest-src 'self'" in res.headers["Content-Security-Policy"]
        assert_security_headers(res)
        etag = res.headers["ETag"]
        r = client.get(path, headers={"If-None-Match": etag})
        assert r.status_code == 304, path
        assert r.headers["Cache-Control"] == "no-cache", path
        assert_security_headers(r)
    # クエリ文字列は無視
    assert client.get("/manifest.webmanifest?x=1").status_code == 200


def test_root_files_allowlist(static_dir):
    # #90 AC-4(b): 静的ディレクトリに同名のファイルがあっても 5 つ以外は配らない。ディレクトリの外にも出ない
    client, _, _ = make(cfg=st.Settings(project="example-project", static_dir=static_dir))
    for path in ("/secret.txt", "/index-abc.js", "/manifest.webmanifest/../secret.txt", "/%2e%2e/secret.txt",
                 "/favicon.svg/", "/Favicon.svg", "/manifest.json", "/favicon.ico",
                 "/apple-touch-icon-precomposed.png", "/icon-192.png/../../secret.txt"):
        r = client.get(path)
        assert r.status_code == 404, path
        assert b"secret" not in r.data, path
        assert_security_headers(r)


def test_root_files_missing_is_404(tmp_path):
    # ビルド物に無い名前は 404（500 にしない）
    d = tmp_path / "dist"
    d.mkdir()
    (d / "index.html").write_text("<!doctype html>", encoding="utf-8")
    client, _, _ = make(cfg=st.Settings(project="example-project", static_dir=d))
    for path in ROOT_FILE_TYPES:
        assert client.get(path).status_code == 404, path


def test_static_disabled_without_dir():
    client, _, _ = make()
    assert client.get("/").status_code == 404
    assert client.get("/assets/index-abc.js").status_code == 404
    for path in ROOT_FILE_TYPES:
        r = client.get(path)
        assert r.status_code == 404, path
        assert_security_headers(r)


# ---- DATA_SOURCE=file ----

def test_file_source(tmp_path):
    f = tmp_path / "chain.json"
    f.write_text(json.dumps(load_fixture("night_early")), encoding="utf-8")
    cfg = st.Settings(data_source="file", chain_file=f)
    app = create_app(cfg=cfg)
    client = app.test_client()
    res = client.get("/api/chain")
    assert res.status_code == 200
    assert res.get_json() == load_fixture("night_early")
    assert_security_headers(res)
    assert client.get("/api/calendar").status_code == 503
    f.write_text(json.dumps({"schema_version": 2}), encoding="utf-8")
    assert client.get("/api/chain").status_code == 503


def test_clock_is_used_for_freshness():
    client, _, clock = make()
    clock.advance(timedelta(hours=3).total_seconds())
    assert client.get("/api/chain").get_json()["reason"] == "closed"


# ---- 起動時の BigQuery の準備（#95） ----

def test_warm_does_not_block_startup(monkeypatch):
    # 準備が終わらないままでも create_app が返り、/healthz が 200
    release, entered = threading.Event(), threading.Event()

    def stuck(self):
        entered.set()
        release.wait(5)
        raise RuntimeError("not ready")

    threads = []
    start_warm = bq.BigQueryRunner.start_warm
    monkeypatch.setattr(bq.BigQueryRunner, "_new_client", stuck)
    monkeypatch.setattr(bq.BigQueryRunner, "start_warm", lambda self: threads.append(start_warm(self)))
    try:
        app = create_app(cfg=CFG)
        assert entered.wait(5)  # 準備はバックグラウンドで始まっている
        res = app.test_client().get("/healthz")
        assert res.status_code == 200 and res.data == b"ok\n"
        assert len(threads) == 1 and threads[0].is_alive()
    finally:
        release.set()
        for t in threads:
            t.join(5)


def test_warm_only_for_default_runner(monkeypatch, tmp_path):
    started = []
    monkeypatch.setattr(bq.BigQueryRunner, "start_warm", lambda self: started.append(self))
    make()  # runner を渡す（テスト）
    f = tmp_path / "chain.json"
    f.write_text(json.dumps(load_fixture("night_early")), encoding="utf-8")
    create_app(cfg=st.Settings(data_source="file", chain_file=f))
    assert started == []
    create_app(cfg=CFG)
    assert len(started) == 1


# ---- /api/atm_iv（#79 AC3・AC5） ----

def atm_world():
    from support import cm_rows

    w = World()
    w.add_fixture(load_fixture("latest"))
    w.cm = cm_rows(jst(2026, 10, 13, 8, 45), jst(2026, 10, 13, 21, 0), value=lambda t: 20.0 + t.minute / 100)
    return w


def test_atm_iv_ok_headers():
    client, runner, _ = make(world=atm_world())
    res = client.get("/api/atm_iv?tf=1h")
    assert res.status_code == 200
    assert res.headers["Content-Type"] == "application/json; charset=utf-8"
    assert res.headers["Cache-Control"] == "private, max-age=60"
    assert "ETag" not in res.headers
    assert_security_headers(res)
    body = res.get_json()
    assert set(body) == {"schema_version", "tf", "start", "end", "last_at", "bars"}
    assert body["schema_version"] == 1 and body["tf"] == "1h" and body["bars"]
    assert set(body["bars"][0]) == {"t", "o", "h", "l", "c"}
    assert runner.names() == ["atm_cm_iv"]  # 板・カレンダーは読まない
    gz = client.get("/api/atm_iv?tf=1h", headers={"Accept-Encoding": "gzip"})
    assert gz.headers["Content-Encoding"] == "gzip" and json.loads(gzip.decompress(gz.data)) == body
    assert runner.names() == ["atm_cm_iv"]  # 2 回目はキャッシュ


def test_atm_iv_settled_cache_control():
    client, _, _ = make(world=atm_world())
    res = client.get("/api/atm_iv?tf=1h&start=2026-09-01T00:00:00Z&end=2026-10-11T00:00:00Z")
    assert res.status_code == 200 and res.headers["Cache-Control"] == "private, max-age=3600"


@pytest.mark.parametrize("tf,days", [("1m", 3), ("1h", 100), ("1d", 400)])
def test_atm_iv_max_range_boundary(tf, days):
    client, runner, _ = make(world=atm_world())
    end = "2026-10-14T00:00:00Z"
    start = (jst(2026, 10, 14, 9) - timedelta(days=days)).strftime("%Y-%m-%dT%H:%M:%SZ")
    res = client.get("/api/atm_iv", query_string={"tf": tf, "start": start, "end": end})
    assert res.status_code == 200, (tf, days)
    over = (jst(2026, 10, 14, 9) - timedelta(days=days + 1)).strftime("%Y-%m-%dT%H:%M:%SZ")
    runner.reset()
    res = client.get("/api/atm_iv", query_string={"tf": tf, "start": over, "end": end})
    assert res.status_code == 400 and res.get_json() == {"error": "bad_request"}
    assert runner.calls == []


@pytest.mark.parametrize("query", [
    {"tf": "5m"},
    {},
    {"tf": "1h", "start": "2026-10-01T00:00:00Z"},
    {"tf": "1h", "start": "2026-10-01T00:00:00", "end": "2026-10-02T00:00:00"},
    {"tf": "1h", "start": "2026-10-01T00:00:00.5Z", "end": "2026-10-02T00:00:00Z"},
    {"tf": "1h", "start": "2026-10-01T03:00:00Z", "end": "2026-10-02T00:00:00Z"},
    {"tf": "1h", "start": "2026-10-02T00:00:00Z", "end": "2026-10-01T00:00:00Z"},
    {"tf": "1d", "start": "2009-01-01T00:00:00Z", "end": "2009-06-01T00:00:00Z"},
])
def test_atm_iv_bad_request_without_reflection(query, capsys):
    client, runner, _ = make(world=atm_world())
    probe = "<script>x</script>"
    q = dict(query)
    q["tf"] = q.get("tf", "") + ("" if q.get("tf") in ("1h", "1d") else probe)
    res = client.get("/api/atm_iv", query_string=q)
    assert res.status_code == 400
    assert res.get_json() == {"error": "bad_request"}
    assert res.headers["Cache-Control"] == "no-store"
    assert_security_headers(res)
    assert b"script" not in res.data and b"2026" not in res.data and b"2009" not in res.data
    out = capsys.readouterr().out
    assert "script" not in out and "2026-10" not in out and "2009" not in out
    rec = json.loads(out.splitlines()[-1])
    assert rec["event"] == "bad_request" and rec["endpoint"] == "atm_iv"
    assert rec["param"] in ("tf", "start", "end", "range")
    assert runner.calls == []


def test_atm_iv_unknown_params_ignored():
    client, _, _ = make(world=atm_world())
    assert client.get("/api/atm_iv?tf=1m&foo=1").status_code == 200


def test_atm_iv_runner_error_is_503_with_type_only(capsys):
    secret = "projects/123456: bytesBilledLimitExceeded for user@example.com"
    client, _, _ = make(world=atm_world(), errors={"atm_cm_iv": RuntimeError(secret)})
    res = client.get("/api/atm_iv?tf=1h")
    assert res.status_code == 503 and res.get_json() == {"error": "unavailable"}
    assert res.headers["Cache-Control"] == "no-store"
    out = capsys.readouterr().out
    assert "123456" not in out and "example.com" not in out and "bytesBilled" not in out
    rec = [json.loads(line) for line in out.splitlines() if '"query_failed"' in line][-1]
    assert rec["endpoint"] == "atm_iv" and rec["error_type"] == "RuntimeError"


def test_atm_iv_concurrent_requests_share_one_job():
    gate = threading.Event()
    w = atm_world()
    clock = Clock(jst(2026, 10, 13, 21, 46))
    runner = FakeRunner(w, gate=gate)
    app = create_app(runner=runner, clock=clock, monotonic=clock.monotonic, cfg=CFG)
    codes = []

    def work():
        codes.append(app.test_client().get("/api/atm_iv?tf=1h").status_code)

    threads = [threading.Thread(target=work) for _ in range(8)]
    for t in threads:
        t.start()
    runner.started["atm_cm_iv"].wait(5)
    threading.Event().wait(0.2)
    gate.set()
    for t in threads:
        t.join(10)
    assert codes == [200] * 8
    assert runner.count("atm_cm_iv") == 1


def test_atm_iv_file_source_is_503(tmp_path):
    f = tmp_path / "chain.json"
    f.write_text(json.dumps(load_fixture("latest")), encoding="utf-8")
    client = create_app(cfg=st.Settings(data_source="file", chain_file=f)).test_client()
    assert client.get("/api/atm_iv?tf=1h").status_code == 503
    assert client.get("/api/atm_iv?tf=5m").status_code == 400


# ---- /api/future_bars（#190 AC-5） ----

def fut_world():
    from support import fut_row

    w = World()
    w.add_fixture(load_fixture("latest"))
    t = jst(2026, 10, 13, 8, 45)
    while t < jst(2026, 10, 13, 21, 0):
        w.fut.append(fut_row(t, 30000.0 + t.minute))
        t += timedelta(minutes=1)
    return w


def test_future_bars_ok_headers():
    client, runner, _ = make(world=fut_world())
    res = client.get("/api/future_bars?tf=1h")
    assert res.status_code == 200
    assert res.headers["Content-Type"] == "application/json; charset=utf-8"
    assert res.headers["Cache-Control"] == "private, max-age=60"
    assert "ETag" not in res.headers
    assert_security_headers(res)
    body = res.get_json()
    assert set(body) == {"schema_version", "tf", "start", "end", "last_at", "bars"}
    assert body["schema_version"] == 1 and body["tf"] == "1h" and body["bars"]
    assert set(body["bars"][0]) == {"t", "o", "h", "l", "c", "m"}
    assert sorted(runner.names()) == ["future_bars", "trading_calendar"]  # 板・IV は読まない
    gz = client.get("/api/future_bars?tf=1h", headers={"Accept-Encoding": "gzip"})
    assert gz.headers["Content-Encoding"] == "gzip" and json.loads(gzip.decompress(gz.data)) == body
    assert runner.count("future_bars") == 1  # 2 回目はキャッシュ


def test_future_bars_settled_cache_control():
    client, _, _ = make(world=fut_world())
    res = client.get("/api/future_bars?tf=1h&start=2026-09-01T00:00:00Z&end=2026-10-11T00:00:00Z")
    assert res.status_code == 200 and res.headers["Cache-Control"] == "private, max-age=3600"


@pytest.mark.parametrize("query", [
    {"tf": "5m"},
    {},
    {"tf": "1h", "start": "2026-10-01T00:00:00Z"},
    {"tf": "1h", "start": "2026-10-01T03:00:00Z", "end": "2026-10-02T00:00:00Z"},
    {"tf": "1m", "start": "2026-09-01T00:00:00Z", "end": "2026-09-05T00:00:00Z"},
])
def test_future_bars_bad_request_logs_param_only(query, capsys):
    client, runner, _ = make(world=fut_world())
    probe = "<script>x</script>"
    q = dict(query)
    q["tf"] = q.get("tf", "") + ("" if q.get("tf") in ("1h", "1m") else probe)
    res = client.get("/api/future_bars", query_string=q)
    assert res.status_code == 400 and res.get_json() == {"error": "bad_request"}
    assert res.headers["Cache-Control"] == "no-store"
    assert b"script" not in res.data and b"2026" not in res.data
    out = capsys.readouterr().out
    assert "script" not in out and "2026-09" not in out and "2026-10" not in out
    rec = json.loads(out.splitlines()[-1])
    assert rec["event"] == "bad_request" and rec["endpoint"] == "future_bars"
    assert set(rec) >= {"param"} and rec["param"] in ("tf", "start", "end", "range")
    assert runner.calls == []


def test_future_bars_runner_error_is_503_with_type_only(capsys):
    secret = "projects/123456: bytesBilledLimitExceeded for user@example.com"
    client, _, _ = make(world=fut_world(), errors={"future_bars": RuntimeError(secret)})
    res = client.get("/api/future_bars?tf=1h")
    assert res.status_code == 503 and res.get_json() == {"error": "unavailable"}
    out = capsys.readouterr().out
    assert "123456" not in out and "example.com" not in out
    rec = [json.loads(line) for line in out.splitlines() if '"query_failed"' in line][-1]
    assert rec["endpoint"] == "future_bars" and rec["error_type"] == "RuntimeError"


@pytest.mark.parametrize("source", ["file", "quotes"])
def test_future_bars_file_and_quotes_are_503(tmp_path, source):
    f = tmp_path / "chain.json"
    f.write_text(json.dumps(load_fixture("latest")), encoding="utf-8")
    cfg = (st.Settings(data_source="file", chain_file=f) if source == "file" else
           st.Settings(data_source="quotes", quotes_file=tmp_path / "q.json", calendar_file=tmp_path / "c.json"))
    client = create_app(cfg=cfg).test_client()
    res = client.get("/api/future_bars?tf=1h")
    assert res.status_code == 503 and res.get_json() == {"error": "unavailable"}
    assert client.get("/api/future_bars?tf=5m").status_code == 400


def test_future_bars_bigquery_has_no_instrument():
    # ADR-0016 決定 3: bigquery の応答には instrument を足さない（今と同じバイト）
    client, _, _ = make(world=fut_world())
    assert "instrument" not in client.get("/api/future_bars?tf=1h").get_json()


# ---- /api/future_bars の指数の足（#449・ADR-0016 決定 3・6。偽の送信で外へつながない） ----

INDEX_NOW = jst(2026, 10, 13, 21, 46)  # make() の時計と同じ（架空の火曜の夜間）
M_RE = re.compile(r"^\d{4}-(03|06|09|12)$")


def index_app(fake, tmp_path):
    from conftest import REPO_ROOT

    f = tmp_path / "chain.json"
    f.write_text(json.dumps(load_fixture("latest")), encoding="utf-8")
    cfg = st.Settings(data_source="file", chain_file=f, calendar_file=REPO_ROOT / "data" / "calendar" / "calendar.json",
                      domain_overrides=(("calendar", "file"), ("bars", "hyperliquid")))
    clock = Clock(INDEX_NOW)
    app = create_app(clock=clock, monotonic=clock.monotonic, cfg=cfg, ai_cfg=st.AiSettings(), index_open=fake)
    return app.test_client()


@pytest.mark.parametrize("tf", ["1m", "1h", "1d"])
def test_index_bars_ok(tmp_path, tf):
    from support import FakeHyperliquid

    fake = FakeHyperliquid(now=lambda: INDEX_NOW)
    client = index_app(fake, tmp_path)
    res = client.get(f"/api/future_bars?tf={tf}")
    assert res.status_code == 200
    assert res.headers["Content-Type"] == "application/json; charset=utf-8"
    assert res.headers["Cache-Control"] == "private, max-age=60"
    body = res.get_json()
    assert set(body) == {"schema_version", "tf", "start", "end", "last_at", "bars", "instrument"}
    assert body["instrument"] == "index" and body["tf"] == tf and body["bars"]
    assert all(set(b) == {"t", "o", "h", "l", "c", "m"} and M_RE.match(b["m"]) for b in body["bars"])
    assert client.get(f"/api/future_bars?tf={tf}").get_data() == res.get_data()
    assert len(fake.calls) == 1  # 2 回目はキャッシュ
    assert fake.calls[0]["body"]["req"]["interval"] == {"1m": "1m", "1h": "1h", "1d": "4h"}[tf]


def test_index_option_bars_is_503(tmp_path, capsys):
    from support import FakeHyperliquid

    fake = FakeHyperliquid()
    client = index_app(fake, tmp_path)
    res = client.get("/api/option_bars?ltd=2026-11-12&k=30000&type=put&tf=1h")
    assert res.status_code == 503 and res.get_json() == {"error": "unavailable"}
    rec = [json.loads(line) for line in capsys.readouterr().out.splitlines() if '"unavailable"' in line][-1]
    assert rec["endpoint"] == "option_bars" and rec["code"] == "no_source"
    assert fake.calls == []


SECRET = "boom https://api.hyperliquid.xyz/info?token=abc user@example.com"


@pytest.mark.parametrize("kind,code", [
    ("refused", "hyperliquid_unreachable"),
    ("http", "hyperliquid_status"),
    ("shape", "hyperliquid_shape"),
    ("html", "hyperliquid_shape"),
])
def test_index_bars_failure_is_503_without_details(tmp_path, capsys, kind, code):
    import urllib.error

    from support import FakeHyperliquid

    fake = {
        "refused": FakeHyperliquid(error=urllib.error.URLError(ConnectionRefusedError(111, SECRET))),
        "http": FakeHyperliquid(error=urllib.error.HTTPError(SECRET, 500, SECRET, {}, None)),
        "shape": FakeHyperliquid(now=lambda: INDEX_NOW, transform=lambda cs: [{**cs[0], "s": SECRET}, *cs[1:]]),
        "html": FakeHyperliquid(body=SECRET.encode()),
    }[kind]
    client = index_app(fake, tmp_path)
    res = client.get("/api/future_bars?tf=1h")
    assert res.status_code == 503 and res.get_json() == {"error": "unavailable"}
    out = capsys.readouterr().out
    for word in ("boom", "hyperliquid.xyz", "token", "example.com", "candleSnapshot", "JP225"):
        assert word not in out, word
    rec = [r for r in map(json.loads, out.splitlines()) if r.get("event") == "unavailable"][-1]
    assert rec["endpoint"] == "future_bars" and rec["code"] == code
    # 失敗はキャッシュしない
    assert client.get("/api/future_bars?tf=1h").status_code == 503
    assert len(fake.calls) == 2


# ---- /api/atm_daily（#152 A5） ----

def daily_world():
    from support import cm_daily_row

    w = World()
    w.add_fixture(load_fixture("latest"))
    for d in (9, 12, 13):
        w.cm_daily.append(cm_daily_row(jst(2026, 10, d, 14, 59), iv30=20.0 + d / 10, f1=30000.0 + d))
    return w


def test_atm_daily_ok_headers():
    client, runner, _ = make(world=daily_world())  # 今 = 10/13 21:46 JST → 範囲の終わり 10/13（10/12 まで）
    res = client.get("/api/atm_daily")
    assert res.status_code == 200
    assert res.headers["Content-Type"] == "application/json; charset=utf-8"
    assert res.headers["Cache-Control"] == "private, max-age=3600"
    assert res.headers["ETag"] == '"atm-daily-2026-10-13-2-v"'
    assert res.headers["Vary"] == "Accept-Encoding"
    assert_security_headers(res)
    body = res.get_json()
    assert set(body) == {"schema_version", "start", "end", "days"}
    assert body["schema_version"] == 1 and body["end"] == "2026-10-13"
    assert [d["d"] for d in body["days"]] == ["2026-10-09", "2026-10-12"]
    assert runner.names() == ["atm_cm_daily"]  # 板・カレンダーは読まない
    gz = client.get("/api/atm_daily", headers={"Accept-Encoding": "gzip"})
    assert gz.headers["Content-Encoding"] == "gzip" and json.loads(gzip.decompress(gz.data)) == body
    assert runner.names() == ["atm_cm_daily"]  # 2 回目はキャッシュ


def test_atm_daily_etag_304():
    client, _, _ = make(world=daily_world())
    etag = client.get("/api/atm_daily").headers["ETag"]
    res = client.get("/api/atm_daily", headers={"If-None-Match": etag})
    assert res.status_code == 304 and res.data == b""
    assert res.headers["ETag"] == etag and res.headers["Cache-Control"] == "private, max-age=3600"
    assert client.get("/api/atm_daily", headers={"If-None-Match": '"atm-daily-2026-10-12-1"'}).status_code == 200
    # #307: v1・v2 の無い古い形の ETag（同じ範囲の終わり・件数）では 304 にしない
    assert client.get("/api/atm_daily", headers={"If-None-Match": '"atm-daily-2026-10-13-2"'}).status_code == 200


def test_atm_daily_unknown_params_ignored(capsys):
    client, runner, _ = make(world=daily_world())
    a = client.get("/api/atm_daily")
    b = client.get("/api/atm_daily?start=2009-01-01&at=x&foo=<script>")
    assert b.status_code == 200 and b.data == a.data
    assert runner.count("atm_cm_daily") == 1  # キャッシュのキーはパラメータで増えない
    assert "script" not in capsys.readouterr().out


def test_atm_daily_runner_error_is_503_with_type_only(capsys):
    secret = "projects/123456: bytesBilledLimitExceeded for user@example.com"
    client, _, _ = make(world=daily_world(), errors={"atm_cm_daily": RuntimeError(secret)})
    res = client.get("/api/atm_daily")
    assert res.status_code == 503 and res.get_json() == {"error": "unavailable"}
    assert res.headers["Cache-Control"] == "no-store"
    assert b"123456" not in res.data and b"bytesBilled" not in res.data
    out = capsys.readouterr().out
    assert "123456" not in out and "example.com" not in out and "bytesBilled" not in out
    rec = [json.loads(line) for line in out.splitlines() if '"query_failed"' in line][-1]
    assert rec["endpoint"] == "atm_daily" and rec["error_type"] == "RuntimeError"


def test_atm_daily_file_source_is_503(tmp_path):
    f = tmp_path / "chain.json"
    f.write_text(json.dumps(load_fixture("latest")), encoding="utf-8")
    client = create_app(cfg=st.Settings(data_source="file", chain_file=f)).test_client()
    res = client.get("/api/atm_daily")
    assert res.status_code == 503 and res.get_json() == {"error": "unavailable"}


# ---- /api/future_bars の指数の足（dukascopy。#450・ADR-0016 決定 3・7。偽の送信で外へつながない） ----

def dukascopy_app(fake, tmp_path, now=INDEX_NOW):
    from conftest import REPO_ROOT
    from support import fake_aws

    f = tmp_path / "chain.json"
    f.write_text(json.dumps(load_fixture("latest")), encoding="utf-8")
    cfg = st.Settings(data_source="file", chain_file=f, calendar_file=REPO_ROOT / "data" / "calendar" / "calendar.json",
                      domain_overrides=(("calendar", "file"), ("bars", "dukascopy")),
                      aws_credentials=fake_aws("FakeSessionToken0For0Tests0Only0000000000"))
    clock = Clock(now)
    app = create_app(clock=clock, monotonic=clock.monotonic, cfg=cfg, ai_cfg=st.AiSettings(), index_open=fake)
    return app.test_client()


def _in_window(t, minutes: int) -> bool:
    """足の区間 [t, t + minutes 分) のどこかが日中 [8:45, 15:41) か夜間 [17:00, 翌 5:56) の中で、土曜 6:00〜月曜 8:45
    （JST）に掛からない（取引時間の外の足が無いことの確かめ）"""
    from datetime import time as dtime

    from support import JST

    for i in range(minutes):
        u = (t + timedelta(minutes=i)).astimezone(JST)
        tt, wd = u.time(), u.weekday()
        weekend = (wd == 5 and tt >= dtime(6, 0)) or wd == 6 or (wd == 0 and tt < dtime(8, 45))
        if not weekend and (dtime(8, 45) <= tt < dtime(15, 41) or tt >= dtime(17, 0) or tt < dtime(5, 56)):
            return True
    return False


@pytest.mark.parametrize("tf", ["1m", "1h", "1d"])
def test_dukascopy_bars_ok(tmp_path, capsys, tf):
    from datetime import datetime

    from support import FakeDukascopy

    fake = FakeDukascopy(now=lambda: INDEX_NOW)
    client = dukascopy_app(fake, tmp_path)
    res = client.get(f"/api/future_bars?tf={tf}")
    assert res.status_code == 200
    assert res.headers["Content-Type"] == "application/json; charset=utf-8"
    assert res.headers["Cache-Control"] == "private, max-age=60"
    body = res.get_json()
    assert set(body) == {"schema_version", "tf", "start", "end", "last_at", "bars", "instrument"}
    assert body["instrument"] == "index" and body["tf"] == tf and body["bars"]
    assert all(set(b) == {"t", "o", "h", "l", "c", "m"} and M_RE.match(b["m"]) for b in body["bars"])
    if tf != "1d":
        minutes = {"1m": 1, "1h": 60}[tf]
        assert all(_in_window(datetime.fromisoformat(b["t"]), minutes) for b in body["bars"])
    n = len(fake.calls)
    assert n >= 1 and all(c["method"] == "GET" for c in fake.calls)
    assert client.get(f"/api/future_bars?tf={tf}").get_data() == res.get_data()
    assert len(fake.calls) == n  # 2 回目は応答のキャッシュ
    out = capsys.readouterr().out
    rec = [r for r in map(json.loads, out.splitlines()) if r.get("event") == "index_bars_served"][0]
    assert rec["source"] == "dukascopy" and rec["tf"] == tf and rec["bars"] == len(body["bars"])


def test_dukascopy_option_bars_is_503(tmp_path, capsys):
    from support import FakeDukascopy

    fake = FakeDukascopy()
    client = dukascopy_app(fake, tmp_path)
    res = client.get("/api/option_bars?ltd=2026-11-12&k=30000&type=put&tf=1h")
    assert res.status_code == 503 and res.get_json() == {"error": "unavailable"}
    rec = [json.loads(line) for line in capsys.readouterr().out.splitlines() if '"unavailable"' in line][-1]
    assert rec["endpoint"] == "option_bars" and rec["code"] == "no_source"
    assert fake.calls == []


DUKA_SECRET = "boom https://cfg-public-proper-wallaby.s3.eu-west-1.amazonaws.com/x?X-Amz-Signature=abc user@example.com"


@pytest.mark.parametrize("kind,code", [
    ("refused", "dukascopy_unreachable"),
    ("timeout", "dukascopy_timeout"),
    ("http500", "dukascopy_status"),
    ("forbidden", "dukascopy_denied"),
    ("bad_request", "dukascopy_denied"),
    ("redirect", "dukascopy_status"),
    ("shape", "dukascopy_shape"),
    ("too_large", "dukascopy_too_large"),
])
def test_dukascopy_failure_is_503_without_details(tmp_path, capsys, caplog, kind, code):
    import logging
    import urllib.error

    from support import FAKE_AWS_KEY, FAKE_AWS_SECRET, FakeDukascopy

    caplog.set_level(logging.DEBUG)
    fake = {
        "refused": FakeDukascopy(error=urllib.error.URLError(ConnectionRefusedError(111, DUKA_SECRET))),
        "timeout": FakeDukascopy(error=TimeoutError(DUKA_SECRET)),
        "http500": FakeDukascopy(error=urllib.error.HTTPError(DUKA_SECRET, 500, DUKA_SECRET, {}, None)),
        "forbidden": FakeDukascopy(error=urllib.error.HTTPError(DUKA_SECRET, 403, DUKA_SECRET, {}, None)),
        "bad_request": FakeDukascopy(error=urllib.error.HTTPError(DUKA_SECRET, 400, DUKA_SECRET, {}, None)),
        "redirect": FakeDukascopy(error=urllib.error.HTTPError(DUKA_SECRET, 302, DUKA_SECRET, {}, None)),
        "shape": FakeDukascopy(body={"JPNIDXJPY/2026/09/12/BID_candles_min_1.bi5": DUKA_SECRET.encode()}),
        "too_large": FakeDukascopy(body={"JPNIDXJPY/2026/09/12/BID_candles_min_1.bi5": b"x" * 70_000}),
    }[kind]
    client = dukascopy_app(fake, tmp_path)
    res = client.get("/api/future_bars?tf=1m")
    assert res.status_code == 503 and res.get_json() == {"error": "unavailable"}
    assert res.headers["Cache-Control"] == "no-store"
    out = capsys.readouterr().out
    text = out + "\n".join(r.getMessage() for r in caplog.records) + res.get_data(as_text=True)
    for word in ("boom", "amazonaws", "wallaby", "Signature", "example.com", "JPNIDXJPY", "AWS4-HMAC-SHA256",
                 FAKE_AWS_KEY, FAKE_AWS_SECRET, "FakeSessionToken"):
        assert word not in text, word
    rec = [r for r in map(json.loads, out.splitlines()) if r.get("event") == "unavailable"][-1]
    assert rec["endpoint"] == "future_bars" and rec["code"] == code
    # 失敗はキャッシュしない
    n = len(fake.calls)
    assert client.get("/api/future_bars?tf=1m").status_code == 503
    assert len(fake.calls) > n


@pytest.mark.parametrize("make_fetcher_fail,code", [("too_wide", "dukascopy_too_wide"),
                                                    ("budget", "dukascopy_budget"),
                                                    ("busy", "dukascopy_busy")])
def test_dukascopy_limits_are_503(tmp_path, capsys, monkeypatch, make_fetcher_fail, code):
    from support import FakeDukascopy

    from simulator_api import dukascopy

    if make_fetcher_fail == "too_wide":
        monkeypatch.setattr(dukascopy, "MAX_FILES", 0)
    elif make_fetcher_fail == "budget":
        assert dukascopy._BUDGET.reserve(dukascopy.DAILY_FILES, 0)
    else:
        for _ in range(dukascopy.MAX_RUNNING):
            dukascopy._SLOTS.acquire()
    fake = FakeDukascopy()
    client = dukascopy_app(fake, tmp_path)
    res = client.get("/api/future_bars?tf=1m")
    assert res.status_code == 503 and res.get_json() == {"error": "unavailable"}
    rec = [r for r in map(json.loads, capsys.readouterr().out.splitlines()) if r.get("event") == "unavailable"][-1]
    assert rec["code"] == code
    assert fake.calls == []


def test_hyperliquid_response_unchanged_through_index_open(tmp_path):
    """hyperliquid の応答（状態・本文・ETag・Cache-Control）は、GET を Dukascopy へ振り分ける偽の送信でも同じ"""
    from support import FakeHyperliquid, FakeIndexOpen

    def snap(client):
        out = []
        for tf in ("1m", "1h", "1d"):
            r = client.get(f"/api/future_bars?tf={tf}")
            out.append((r.status_code, r.get_data(), r.headers.get("ETag"), r.headers.get("Cache-Control")))
        return out

    plain = snap(index_app(FakeHyperliquid(now=lambda: INDEX_NOW), tmp_path))
    routed = snap(index_app(FakeIndexOpen(FakeHyperliquid(now=lambda: INDEX_NOW)), tmp_path))
    assert plain == routed and all(s == 200 for s, *_ in plain)
