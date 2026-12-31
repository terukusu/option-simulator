"""Hyperliquid の足の送信と形の検査（hyperliquid.py）・IndexBarsService（service.py）。#449・ADR-0016 決定 5・6。
外へはつながない（偽の送信 support.FakeHyperliquid。値は架空）。"""

import json
import threading
import urllib.error
from datetime import UTC, datetime, timedelta

import pytest
from support import Clock, FakeHyperliquid, calendar_rows, jst, log_records

from simulator_api import calendar as cal_mod
from simulator_api import http_out, hyperliquid
from simulator_api.atm_iv import AtmIvRequest
from simulator_api.service import IndexBarsService, Unavailable

NOW = jst(2026, 11, 20, 10, 30)  # 架空の金曜の日中
CAL = cal_mod.from_rows(calendar_rows())
START, END = jst(2026, 11, 19, 9), jst(2026, 11, 20, 9)


def fetcher(fake, **kw) -> hyperliquid.HyperliquidFetcher:
    return hyperliquid.HyperliquidFetcher(fake, slots=threading.BoundedSemaphore(4), **kw)


def ms(t: datetime) -> int:
    return int(t.timestamp() * 1000)


# ---- 送信 ----

@pytest.mark.parametrize("tf,interval", [("1m", "1m"), ("1h", "1h"), ("1d", "4h")])
def test_request_is_one_post_with_four_values(tf, interval):
    fake = FakeHyperliquid()
    bars = fetcher(fake).fetch(tf, START, END)
    assert bars
    assert len(fake.calls) == 1
    c = fake.calls[0]
    assert c["url"] == "https://api.hyperliquid.xyz/info" == hyperliquid.URL
    assert c["method"] == "POST"
    assert c["headers"]["User-agent"] == "option-simulator"
    assert c["headers"]["Content-type"] == "application/json"
    assert c["body"] == {"type": "candleSnapshot", "req": {"coin": "xyz:JP225", "interval": interval,
                                                            "startTime": ms(START), "endTime": ms(END)}}
    assert c["timeout"] == hyperliquid.SEND_TIMEOUT
    assert fetcher(fake).step_seconds(tf) == hyperliquid.STEP_SECONDS[interval]


def test_parse_ok():
    fake = FakeHyperliquid()
    bars = fetcher(fake).fetch("1h", START, END)
    assert [b["started_at"] for b in bars][:2] == [START, START + timedelta(hours=1)]
    assert all(b["started_at"].tzinfo is UTC for b in bars)
    b = bars[0]
    assert set(b) == {"started_at", "open", "high", "low", "close"}
    assert all(isinstance(b[k], float) for k in ("open", "high", "low", "close"))
    assert b["low"] <= min(b["open"], b["close"]) and max(b["open"], b["close"]) <= b["high"]


def first(f):
    def tr(cs):
        cs[0] = f(dict(cs[0]))
        return cs
    return tr


def second(f):
    def tr(cs):
        cs[1] = f(dict(cs[1]))
        return cs
    return tr


SHAPE_CASES = {
    "降順": lambda cs: list(reversed(cs)),
    "同じ t": second(lambda c: {**c, "t": c["t"] - 3600 * 1000}),
    "倍数でない t": first(lambda c: {**c, "t": c["t"] + 1}),
    "範囲の前の t": lambda cs: [{**cs[0], "t": cs[0]["t"] - 2 * 3600 * 1000}, *cs],
    "範囲の後の t": lambda cs: [*cs, {**cs[-1], "t": ms(END) + 3600 * 1000}],
    "t が文字列": first(lambda c: {**c, "t": str(c["t"])}),
    "t が真偽値": first(lambda c: {**c, "t": True}),
    "l > min(o,c)": first(lambda c: {**c, "l": str(min(float(c["o"]), float(c["c"])) + 1)}),
    "h < max(o,c)": first(lambda c: {**c, "h": str(max(float(c["o"]), float(c["c"])) - 1)}),
    "l が 0": first(lambda c: {**c, "l": "0", "o": "1000", "c": "1000", "h": "1000"}),
    "数でない値": first(lambda c: {**c, "o": "abc"}),
    "符号つき": first(lambda c: {**c, "o": "-30000"}),
    "指数表記": first(lambda c: {**c, "o": "3e4"}),
    "全角の数字": first(lambda c: {**c, "o": "３００００"}),
    "数値型の値": first(lambda c: {**c, "o": 30000.0}),
    "v が無い": first(lambda c: {k: v for k, v in c.items() if k != "v"}),
    "999 円": first(lambda c: {**c, "o": "999", "c": "999", "l": "999", "h": "999"}),
    "1,000,000 円": first(lambda c: {**c, "o": "1000000", "c": "1000000", "l": "1000000", "h": "1000000"}),
    "別の記号": first(lambda c: {**c, "s": "JP225"}),
    "別の足の長さ": first(lambda c: {**c, "i": "4h"}),
    "要素が配列": lambda cs: [[1, 2, 3], *cs[1:]],
    "5,002 本": lambda cs: [dict(cs[0], t=cs[0]["t"] + i * 3600 * 1000) for i in range(5002)],
}


@pytest.mark.parametrize("name", list(SHAPE_CASES))
def test_shape_errors(name):
    end = END if name != "5,002 本" else START + timedelta(hours=6000)
    with pytest.raises(http_out.OutboundError) as e:
        fetcher(FakeHyperliquid(transform=SHAPE_CASES[name])).fetch("1h", START, end)
    assert e.value.reason == "shape"


def test_boundary_values_pass():
    # 範囲の端: 1,000 円ちょうど・999,999.99 円・始まりの 1 本前の足・終わりちょうどの足は通る
    def tr(cs):
        cs[0] = {**cs[0], "o": "1000", "c": "1000", "l": "1000", "h": "1000"}
        cs[1] = {**cs[1], "o": "999999.99", "c": "999999.99", "l": "999999.99", "h": "999999.99"}
        assert cs[-1]["t"] == ms(END)  # 偽物は終わりちょうどの足まで返す
        return [{**cs[0], "t": cs[0]["t"] - 3600 * 1000, "o": "30000", "c": "30000", "l": "30000", "h": "30000"},
                *cs]

    bars = fetcher(FakeHyperliquid(transform=tr)).fetch("1h", START, END)
    assert bars[0]["started_at"] == START - timedelta(hours=1) and bars[-1]["started_at"] == END


@pytest.mark.parametrize("body", [b"not json", b"{}", b'{"a": []}', b"[" * 100_000, b"null"])
def test_bad_body_is_shape(body):
    with pytest.raises(http_out.OutboundError) as e:
        fetcher(FakeHyperliquid(body=body)).fetch("1h", START, END)
    assert e.value.reason == "shape"


def test_empty_list_is_ok():
    assert fetcher(FakeHyperliquid(body=b"[]")).fetch("1h", START, END) == []


def test_redirect_status_and_errors():
    err = urllib.error.HTTPError(hyperliquid.URL, 302, "Found", {}, None)
    with pytest.raises(http_out.OutboundError) as e:
        fetcher(FakeHyperliquid(error=err)).fetch("1h", START, END)
    assert e.value.reason == "status"
    with pytest.raises(http_out.OutboundError) as e:
        fetcher(FakeHyperliquid(status=500)).fetch("1h", START, END)
    assert e.value.reason == "status"
    with pytest.raises(http_out.OutboundError) as e:
        fetcher(FakeHyperliquid(body=b"[" + b" " * (2 * 1024 * 1024) + b"]")).fetch("1h", START, END)
    assert e.value.reason == "too_large"


def test_timeout_and_busy():
    gate = threading.Event()
    slots = threading.BoundedSemaphore(1)
    stuck = hyperliquid.HyperliquidFetcher(FakeHyperliquid(block=gate), slots=slots, total_timeout=0.2)
    with pytest.raises(http_out.OutboundError) as e:
        stuck.fetch("1h", START, END)
    assert e.value.reason == "timeout"
    other = FakeHyperliquid()
    with pytest.raises(http_out.OutboundError) as e:
        hyperliquid.HyperliquidFetcher(other, slots=slots).fetch("1h", START, END)
    assert e.value.reason == "busy" and other.calls == []  # 枠が埋まっていれば送らない
    gate.set()


def test_constants():
    assert hyperliquid.MAX_RUNNING == 4 and hyperliquid.TOTAL_TIMEOUT == 10 and hyperliquid.SEND_TIMEOUT == 5
    assert hyperliquid.MAX_RESPONSE == 2 * 1024 * 1024 and hyperliquid.AVAILABLE_BARS < hyperliquid.MAX_BARS
    assert hyperliquid.INTERVALS == {"1m": "1m", "1h": "1h", "1d": "4h"}


# ---- IndexBarsService（取得元の名前を持たない部品 + Hyperliquid） ----

def service(fake, clock=None, calendar=lambda: CAL):
    clock = clock or Clock(NOW)
    f = hyperliquid.HyperliquidFetcher(fake, clock.monotonic, slots=threading.BoundedSemaphore(4))
    return IndexBarsService(f, "hyperliquid", calendar, clock, clock.monotonic), clock


def test_service_ok_and_cache(capsys):
    fake = FakeHyperliquid(now=lambda: NOW)
    svc, _ = service(fake)
    req = AtmIvRequest("1h", datetime(2026, 11, 16, tzinfo=UTC), datetime(2026, 11, 21, tzinfo=UTC))
    p = svc.future_bars(req)
    obj = json.loads(p.json_bytes)
    assert obj["instrument"] == "index" and obj["bars"]
    assert svc.future_bars(req).json_bytes == p.json_bytes
    assert len(fake.calls) == 1  # 2 回目はキャッシュ
    recs = [r for r in log_records(capsys.readouterr().out) if r["event"] == "index_bars_served"]
    assert [r["cache"] for r in recs] == ["miss", "hit"]
    r = recs[0]
    assert list(r)[3:] == ["source", "tf", "days", "bars", "dropped", "cache", "elapsed_ms"]
    assert r["source"] == "hyperliquid" and r["tf"] == "1h" and r["days"] == 5 and r["bars"] == len(obj["bars"])
    assert r["dropped"] > 0  # 週末・立会の間の足を捨てた


def test_service_out_of_range_does_not_send():
    fake = FakeHyperliquid(now=lambda: NOW)
    svc, _ = service(fake)
    # 1m の直近 4,990 本（約 3.5 日）より前・カレンダーの始まり（2026-11-03）より前
    for req in (AtmIvRequest("1m", datetime(2026, 11, 13, tzinfo=UTC), datetime(2026, 11, 16, tzinfo=UTC)),
                AtmIvRequest("1h", datetime(2026, 10, 1, tzinfo=UTC), datetime(2026, 11, 1, tzinfo=UTC))):
        obj = json.loads(svc.future_bars(req).json_bytes)
        assert obj["bars"] == [] and obj["last_at"] is None and obj["instrument"] == "index"
    assert fake.calls == []


@pytest.mark.parametrize("fake,code", [
    (FakeHyperliquid(error=urllib.error.URLError(ConnectionRefusedError(111, "refused"))), "hyperliquid_unreachable"),
    (FakeHyperliquid(status=429), "hyperliquid_status"),
    (FakeHyperliquid(body=b"<html>"), "hyperliquid_shape"),
])
def test_service_errors_are_unavailable_with_reason(fake, code):
    svc, _ = service(fake)
    with pytest.raises(Unavailable) as e:
        svc.future_bars(AtmIvRequest("1h", datetime(2026, 11, 16, tzinfo=UTC), datetime(2026, 11, 21, tzinfo=UTC)))
    assert e.value.args == (code,)
    # 失敗はキャッシュしない（次の要求でもう一度送る）
    with pytest.raises(Unavailable):
        svc.future_bars(AtmIvRequest("1h", datetime(2026, 11, 16, tzinfo=UTC), datetime(2026, 11, 21, tzinfo=UTC)))
    assert len(fake.calls) == 2


def test_service_calendar_failure_does_not_send():
    fake = FakeHyperliquid()

    def broken():
        raise Unavailable("calendar_file")

    for cal in (broken, lambda: cal_mod.Calendar(CAL.version_at, CAL.covered_until, CAL.listed_until, ())):
        svc, _ = service(fake, calendar=cal)
        with pytest.raises(Unavailable) as e:
            svc.future_bars(AtmIvRequest("1h", datetime(2026, 11, 16, tzinfo=UTC),
                                         datetime(2026, 11, 21, tzinfo=UTC)))
        assert e.value.args == ("calendar",)
    assert fake.calls == []


def test_service_option_bars_is_no_source():
    svc, _ = service(FakeHyperliquid())
    with pytest.raises(Unavailable) as e:
        svc.option_bars(None)
    assert e.value.args == ("no_source",)


def test_service_calendar_failure_logs_type_only(capsys):
    # レビュー指摘 2: カレンダーの失敗は型だけをログに残す（本文・文言は出さない）
    def broken():
        raise RuntimeError("projects/123456 user@example.com")

    svc, _ = service(FakeHyperliquid(), calendar=broken)
    with pytest.raises(Unavailable):
        svc.future_bars(AtmIvRequest("1h", datetime(2026, 11, 16, tzinfo=UTC), datetime(2026, 11, 21, tzinfo=UTC)))
    out = capsys.readouterr().out
    assert "123456" not in out and "example.com" not in out
    rec = [r for r in log_records(out) if r["event"] == "index_bars_calendar_failed"]
    assert len(rec) == 1 and rec[0]["error_type"] == "RuntimeError" and rec[0]["source"] == "hyperliquid"


@pytest.mark.parametrize("t,want", [
    (datetime(2026, 11, 20, 1, 30, 0, 999_999, tzinfo=UTC), 1_795_138_200_999),
    (datetime(2026, 11, 20, 1, 30, 59, 999_999, tzinfo=UTC), 1_795_138_259_999),
    (datetime(2026, 11, 20, 1, 30, tzinfo=UTC), 1_795_138_200_000),
    (jst(2026, 11, 20, 10, 30), 1_795_138_200_000),
])
def test_ms_is_exact(t, want):
    # レビュー指摘 3: float を通さない（.999999 秒の近くでも 1 秒先にならない）
    assert hyperliquid._ms(t) == want
