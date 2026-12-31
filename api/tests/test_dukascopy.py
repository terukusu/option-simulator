"""Dukascopy の足（dukascopy.py。#450・ADR-0016 決定 5・6・7）。外へはつながない（偽の送信 support.FakeDukascopy。
合成の bi5 = 架空の値を 24 バイトに詰めて LZMA_Alone で圧縮したもの）。"""

import lzma
import threading
import urllib.error
from datetime import UTC, date, datetime, timedelta

import pytest
from support import (
    FAKE_AWS_KEY,
    FAKE_AWS_SECRET,
    FAKE_AWS_TOKEN,
    Clock,
    FakeDukascopy,
    bi5,
    calendar_rows,
    duka_hour,
    duka_minute,
    fake_aws,
)

from simulator_api import atm_iv, dukascopy, http_out
from simulator_api import calendar as cal_mod

CAL = cal_mod.from_rows(calendar_rows())  # 合成のカレンダー（11-03・12-31・01-01 が休業日）
NT = atm_iv.non_trading_days(CAL)
FAR = datetime(2028, 6, 1, tzinfo=UTC)  # どの月も配り終わった「今」


def utc(y, mo, d, h=0, mi=0, s=0) -> datetime:
    return datetime(y, mo, d, h, mi, s, tzinfo=UTC)


def day_path(y, mo, d) -> str:
    return f"JPNIDXJPY/{y:04d}/{mo - 1:02d}/{d:02d}/BID_candles_min_1.bi5"


def month_path(y, mo) -> str:
    return f"JPNIDXJPY/{y:04d}/{mo - 1:02d}/BID_candles_hour_1.bi5"


def paths(files) -> list[str]:
    return [f.path for f in files]


def fetcher(fake, now, *, slots=None, budget=None, cache=None, creds=None, **kw) -> dukascopy.DukascopyFetcher:
    clock = now if isinstance(now, Clock) else Clock(now)
    return dukascopy.DukascopyFetcher(creds or fake_aws(), fake, clock, clock.monotonic,
                                      slots=slots or threading.BoundedSemaphore(8),
                                      budget=budget or dukascopy.DailyBudget(clock),
                                      cache=cache if cache is not None else dukascopy.FileCache(), **kw)


def reason(fn) -> str:
    with pytest.raises(http_out.OutboundError) as e:
        fn()
    return e.value.reason


# ---- 計画（純関数） ----

def test_paths_are_utc_and_months_zero_based():
    assert paths(dukascopy.plan("1m", utc(2027, 1, 5), utc(2027, 1, 6), FAR, NT)) == [day_path(2027, 1, 5)]
    assert day_path(2027, 1, 5) == "JPNIDXJPY/2027/00/05/BID_candles_min_1.bi5"
    assert paths(dukascopy.plan("1m", utc(2026, 12, 8), utc(2026, 12, 9), FAR, NT)) == [
        "JPNIDXJPY/2026/11/08/BID_candles_min_1.bi5"]
    assert paths(dukascopy.plan("1h", utc(2026, 12, 8), utc(2026, 12, 9), FAR, NT)) == [
        "JPNIDXJPY/2026/11/BID_candles_hour_1.bi5"]
    # JST 9:00 より前の足は前の UTC の日のファイル（JST 11-19 8:45〜8:55 = UTC 11-18 23:45〜23:55）
    jst_morning = utc(2026, 11, 18, 23, 45)
    assert paths(dukascopy.plan("1m", jst_morning, jst_morning + timedelta(minutes=10), FAR, NT)) == [
        day_path(2026, 11, 18)]


def test_weekend_days():
    # UTC の金曜 11-13・土曜 11-14・日曜 11-15・月曜 11-16
    got = paths(dukascopy.plan("1m", utc(2026, 11, 13), utc(2026, 11, 17), FAR, NT))
    assert got == [day_path(2026, 11, 13), day_path(2026, 11, 15), day_path(2026, 11, 16)]


def test_holiday_only_utc_days_are_not_requested():
    # 合成のカレンダー: 12-31（木）・01-01（金）が休業日。UTC 12-31 = JST 12-31 9:00〜01-01 9:00 は窓に重ならない
    got = paths(dukascopy.plan("1m", utc(2026, 12, 29), utc(2027, 1, 5), FAR, NT))
    assert got == [day_path(2026, 12, 29), day_path(2026, 12, 30), day_path(2027, 1, 3), day_path(2027, 1, 4)]
    # 対照: 休業日を知らなければ 12-31 を頼む（UTC 01-01 は翌日が土曜なので頼まない）
    assert day_path(2026, 12, 31) in paths(dukascopy.plan("1m", utc(2026, 12, 29), utc(2027, 1, 5), FAR,
                                                          frozenset()))


def test_month_ready_boundary():
    start, end = utc(2026, 10, 1), utc(2026, 11, 1)
    edge = utc(2026, 11, 4)  # 翌月 1 日 + 3 日
    before = dukascopy.plan("1h", start, end, edge - timedelta(seconds=1), NT)
    assert all(f.row_seconds == 60 for f in before) and len(before) > 15
    assert paths(before)[0] == day_path(2026, 10, 1)
    assert paths(dukascopy.plan("1h", start, end, edge, NT)) == [month_path(2026, 10)]
    # 1d は 1h と同じ計画、1m は月のファイルを使わない
    assert dukascopy.plan("1d", start, end, edge, NT) == dukascopy.plan("1h", start, end, edge, NT)
    assert all(f.row_seconds == 60 for f in dukascopy.plan("1m", start, end, edge, NT))


def test_month_and_days_mix_by_month():
    got = paths(dukascopy.plan("1h", utc(2026, 10, 28), utc(2026, 11, 4), utc(2026, 11, 5), NT))
    # 10 月は配り終わった = 月のファイル 1 個、11 月は日（11-01 は日曜、11-03 は休業日だが翌日 11-04 が取引日）
    assert got == [month_path(2026, 10), day_path(2026, 11, 1), day_path(2026, 11, 2), day_path(2026, 11, 3)]


def test_undelivered_days_are_not_requested():
    start, end = utc(2026, 11, 18), utc(2026, 11, 21)
    early = dukascopy.plan("1m", start, end, utc(2026, 11, 20, 0, 59, 59), NT)
    assert paths(early) == [day_path(2026, 11, 18)]  # 11-19 はまだ（翌日 UTC 1 時から）・11-20 は今日
    assert paths(dukascopy.plan("1m", start, end, utc(2026, 11, 20, 1), NT)) == [day_path(2026, 11, 18),
                                                                                  day_path(2026, 11, 19)]


def test_leap_day_and_year_boundary_paths():
    got = paths(dukascopy.plan("1m", utc(2028, 2, 28), utc(2028, 3, 2), FAR, frozenset()))
    assert got == [day_path(2028, 2, 28), day_path(2028, 2, 29), day_path(2028, 3, 1)]
    assert got[1] == "JPNIDXJPY/2028/01/29/BID_candles_min_1.bi5"
    feb = dukascopy.plan("1h", utc(2028, 2, 10), utc(2028, 2, 11), FAR, frozenset())
    assert paths(feb) == ["JPNIDXJPY/2028/01/BID_candles_hour_1.bi5"]
    assert feb[0].max_rows == 29 * 24 and feb[0].length == timedelta(days=29)
    year = paths(dukascopy.plan("1h", utc(2026, 12, 15), utc(2027, 1, 10), FAR, NT))
    assert year == ["JPNIDXJPY/2026/11/BID_candles_hour_1.bi5", "JPNIDXJPY/2027/00/BID_candles_hour_1.bi5"]


# ---- 読み・束ね（偽の送信） ----

def test_month_file_bars_across_year_and_leap_day():
    fake = FakeDukascopy()
    # 休業日なし（cal なし）: UTC 12-31・01-01 の両方が窓に重なる = 12 月・1 月の月のファイル
    bars = fetcher(fake, FAR).fetch("1h", utc(2026, 12, 31, 22), utc(2027, 1, 1, 2), None)
    assert sorted(fake.paths()) == [month_path(2026, 12), month_path(2027, 1)]
    assert [b["started_at"] for b in bars] == [utc(2026, 12, 31, 22), utc(2026, 12, 31, 23), utc(2027, 1, 1, 0),
                                               utc(2027, 1, 1, 1)]
    t = int(utc(2027, 1, 1, 0).timestamp())
    o, c, low, h, _ = duka_hour(t)
    assert bars[2] == {"started_at": utc(2027, 1, 1, 0), "open": o / 1000, "high": h / 1000, "low": low / 1000,
                       "close": c / 1000}
    leap = fetcher(FakeDukascopy(), FAR).fetch("1m", utc(2028, 2, 29, 23, 58), utc(2028, 3, 1, 0, 2), None)
    assert [b["started_at"] for b in leap][0] == utc(2028, 2, 29, 23, 58)
    assert utc(2028, 3, 1, 0, 0) in [b["started_at"] for b in leap]


def test_minutes_to_hours_match_month_file():
    start, end = utc(2026, 10, 5), utc(2026, 10, 10)
    day_fake, month_fake = FakeDukascopy(), FakeDukascopy()
    from_days = fetcher(day_fake, utc(2026, 11, 3, 23, 59, 59)).fetch("1h", start, end, CAL)
    from_month = fetcher(month_fake, utc(2026, 11, 4)).fetch("1h", start, end, CAL)
    assert all(p.endswith("min_1.bi5") for p in day_fake.paths())
    assert month_fake.paths() == [month_path(2026, 10)]
    assert len(from_days) > 50
    assert from_days == from_month  # 始 = 最初・終 = 最後・高安 = 最大 / 最小
    assert all(b["started_at"].minute == 0 for b in from_days)


def test_to_hours_rule():
    t = utc(2026, 10, 5, 3)
    rows = [{"started_at": t + timedelta(minutes=m), "open": o, "high": h, "low": low, "close": c}
            for m, o, h, low, c in ((0, 10, 12, 9, 11), (1, 11, 15, 10, 14), (59, 14, 14, 8, 13), (60, 20, 21, 19, 20))]
    assert dukascopy.to_hours(rows) == [
        {"started_at": t, "open": 10, "high": 15, "low": 8, "close": 13},
        {"started_at": t + timedelta(hours=1), "open": 20, "high": 21, "low": 19, "close": 20}]


def day_file(y=2026, mo=10, d=5) -> dukascopy.File:
    return dukascopy.plan("1m", utc(y, mo, d), utc(y, mo, d) + timedelta(days=1), FAR, frozenset())[0]


def row(sec, o=30_000_000, c=30_010_000, low=29_990_000, h=30_020_000, v=1.5):
    return (sec, o, c, low, h, v)


def test_zero_volume_rows_are_dropped():
    f = day_file()
    got = dukascopy.parse_file(bi5([row(0), row(60, v=0.0), row(120)]), f)
    assert [b["started_at"] for b in got] == [f.begin, f.begin + timedelta(minutes=2)]
    # 出来高 0 の行は値の守りの対象にしない（値の無い分の埋め草）
    assert len(dukascopy.parse_file(bi5([row(0), row(60, 0, 0, 0, 0, 0.0)]), f)) == 1
    # 偽の送信の 97 分に 1 回の出来高 0 の分も足にならない
    bars = fetcher(FakeDukascopy(), FAR).fetch("1m", utc(2026, 10, 5), utc(2026, 10, 6), CAL)
    zero = [utc(2026, 10, 5) + timedelta(minutes=i) for i in range(1440)
            if duka_minute(int((utc(2026, 10, 5) + timedelta(minutes=i)).timestamp()))[4] == 0]
    assert zero and not set(zero) & {b["started_at"] for b in bars}
    assert len(bars) == 1440 - len(zero)


def test_values_are_divided_by_point():
    f = day_file()
    got = dukascopy.parse_file(bi5([row(0, 30_000_000, 30_010_000, 29_990_000, 30_020_000)]), f)
    assert got == [{"started_at": f.begin, "open": 30000.0, "high": 30020.0, "low": 29990.0, "close": 30010.0}]


def test_empty_files_are_zero_bars():
    f = day_file()
    assert dukascopy.parse_file(b"", f) == []
    assert dukascopy.parse_file(lzma.compress(b"", format=lzma.FORMAT_ALONE), f) == []
    start = utc(2026, 10, 5)
    fake = FakeDukascopy(body={day_path(2026, 10, 5): b"", day_path(2026, 10, 6): bi5([])})
    cache = dukascopy.FileCache()
    bars = fetcher(fake, FAR, cache=cache).fetch("1m", start, start + timedelta(days=3), CAL)
    assert {b["started_at"].date() for b in bars} == {date(2026, 10, 7)}
    assert len(cache) == 3  # 配られた日の確かめたファイルなので 0 バイトもキャッシュする


def test_missing_file_is_a_hole():
    start = utc(2026, 10, 5)
    fake = FakeDukascopy(missing={day_path(2026, 10, 6)})
    cache = dukascopy.FileCache()
    bars = fetcher(fake, FAR, cache=cache).fetch("1m", start, start + timedelta(days=3), CAL)
    assert {b["started_at"].date() for b in bars} == {date(2026, 10, 5), date(2026, 10, 7)}
    assert cache.get(day_path(2026, 10, 6)) is None and len(cache) == 2  # 404 はキャッシュしない


# ---- 失敗 ----

TWO_DAYS = (utc(2026, 10, 5), utc(2026, 10, 7))


@pytest.mark.parametrize("status,want", [(403, "denied"), (400, "denied"), (500, "status"), (302, "status"),
                                         (503, "status")])
def test_status_reasons(status, want):
    fake = FakeDukascopy(status={day_path(2026, 10, 6): status})
    assert reason(lambda: fetcher(fake, FAR).fetch("1m", *TWO_DAYS, CAL)) == want


@pytest.mark.parametrize("exc,want", [
    (TimeoutError("timed out"), "timeout"),
    (urllib.error.URLError(TimeoutError("timed out")), "timeout"),
    (urllib.error.URLError(ConnectionRefusedError(111, "refused")), "unreachable"),
    (urllib.error.HTTPError("https://example.invalid", 403, "Forbidden", {}, None), "denied"),
    (urllib.error.HTTPError("https://example.invalid", 404, "Not Found", {}, None), None),
])
def test_exception_reasons(exc, want):
    fake = FakeDukascopy(error={day_path(2026, 10, 6): exc})
    f = fetcher(fake, FAR)
    if want is None:  # 本物の urllib の 404 は HTTPError で来る = 穴
        assert {b["started_at"].date() for b in f.fetch("1m", *TWO_DAYS, CAL)} == {date(2026, 10, 5)}
    else:
        assert reason(lambda: f.fetch("1m", *TWO_DAYS, CAL)) == want


def test_slow_body_is_timeout():
    clock = Clock(FAR)
    fake = FakeDukascopy(on_read=lambda: clock.advance(7))
    assert reason(lambda: fetcher(fake, clock).fetch("1m", *TWO_DAYS, CAL)) == "timeout"


def test_too_large():
    fake = FakeDukascopy(body={day_path(2026, 10, 6): b"x" * (64 * 1024 + 1)})
    assert reason(lambda: fetcher(fake, FAR).fetch("1m", *TWO_DAYS, CAL)) == "too_large"


def _feb_2027():
    return dukascopy.plan("1h", utc(2027, 2, 10), utc(2027, 2, 11), FAR, frozenset())[0]


SHAPES = {
    "not_lzma": lambda f: b"not an lzma stream at all",
    "truncated": lambda f: bi5([row(i * 60) for i in range(100)])[:-6],
    "not_24": lambda f: lzma.compress(b"x" * 25, format=lzma.FORMAT_ALONE),
    "rows_1441": lambda f: bi5([row(i * 60) for i in range(1440)] + [row(1440 * 60 - 30)]),
    "not_ascending": lambda f: bi5([row(120), row(60)]),
    "same_second": lambda f: bi5([row(60), row(60)]),
    "outside_day": lambda f: bi5([row(0), row(86_400)]),
    "not_on_minute": lambda f: bi5([row(30)]),
    "low_above_open": lambda f: bi5([row(0, o=30_000_000, c=30_010_000, low=30_005_000)]),
    "high_below_close": lambda f: bi5([row(0, o=30_000_000, c=30_010_000, h=30_005_000)]),
    "low_zero": lambda f: bi5([row(0, low=0)]),
    "price_too_low": lambda f: bi5([row(0, 999_000, 999_000, 999_000, 999_000)]),
    "price_too_high": lambda f: bi5([row(0, 30_000_000, 30_000_000, 30_000_000, 1_000_000_000)]),
    "volume_nan": lambda f: bi5([row(0, v=float("nan"))]),
    "volume_negative": lambda f: bi5([row(0, v=-1.0)]),
    "trailing_bytes": lambda f: bi5([row(0)]) + b"\x00",  # LZMA の流れの後ろの余り（レビュー指摘 2）
}


@pytest.mark.parametrize("name", list(SHAPES))
def test_shape_errors(name):
    f = day_file(2026, 10, 6)
    raw = SHAPES[name](f)
    assert reason(lambda: dukascopy.parse_file(raw, f)) == "shape"
    cache = dukascopy.FileCache()
    fake = FakeDukascopy(body={f.path: raw})
    assert reason(lambda: fetcher(fake, FAR, cache=cache).fetch("1m", *TWO_DAYS, CAL)) == "shape"
    assert len(cache) == 0  # 1 本でも形の誤りがあれば、受け取った分は 1 つも置かない


def test_day_with_1440_rows_is_ok():
    f = day_file()
    assert len(dukascopy.parse_file(bi5([row(i * 60) for i in range(1440)]), f)) == 1440


def test_month_rows_limit():
    f = _feb_2027()
    assert f.max_rows == 28 * 24
    ok = bi5([row(i * 3600) for i in range(28 * 24)])
    assert len(dukascopy.parse_file(ok, f)) == 28 * 24
    over = bi5([row(i * 3600) for i in range(28 * 24)] + [row(28 * 86_400 - 1800)])
    assert reason(lambda: dukascopy.parse_file(over, f)) == "shape"
    outside = bi5([row(28 * 86_400)])  # 3 月 1 日 0 時 = 2 月のファイルの外
    assert reason(lambda: dukascopy.parse_file(outside, f)) == "shape"
    not_on_hour = bi5([row(60)])
    assert reason(lambda: dukascopy.parse_file(not_on_hour, f)) == "shape"


# ---- 上限 ----

def _range_with(n: int) -> tuple[datetime, datetime]:
    """1m の計画がちょうど n ファイルになる [start, end)"""
    start = utc(2026, 1, 5)
    end = start
    while len(dukascopy.plan("1m", start, end, FAR, NT)) < n:
        end += timedelta(days=1)
    assert len(dukascopy.plan("1m", start, end, FAR, NT)) == n
    return start, end


def test_too_wide_is_not_sent():
    fake = FakeDukascopy()
    budget = dukascopy.DailyBudget(Clock(FAR))
    assert reason(lambda: fetcher(fake, FAR, budget=budget).fetch("1m", *_range_with(81), CAL)) == "too_wide"
    assert fake.calls == [] and budget.files == 0
    got = fetcher(fake, FAR).fetch("1m", *_range_with(80), CAL)
    assert len(fake.calls) == 80 and got


def test_too_wide_counts_cached_files_too():
    cache = dukascopy.FileCache()
    start, end = _range_with(80)
    fetcher(FakeDukascopy(), FAR, cache=cache).fetch("1m", start, end, CAL)
    fake = FakeDukascopy()
    _, end81 = _range_with(81)
    assert reason(lambda: fetcher(fake, FAR, cache=cache).fetch("1m", start, end81, CAL)) == "too_wide"
    assert fake.calls == []


def test_daily_budget():
    clock = Clock(utc(2026, 11, 20, 12))
    budget = dukascopy.DailyBudget(clock)
    assert budget.reserve(1_995, 0)
    fake = FakeDukascopy()
    f = fetcher(fake, clock, budget=budget)
    start = utc(2026, 10, 5)
    # 6 ファイル（10-05〜10-09 の平日 5 日 + 日曜 10-11）は 2,000 を超える
    assert reason(lambda: f.fetch("1m", start, start + timedelta(days=7), CAL)) == "budget"
    assert fake.calls == [] and budget.files == 1_995
    clock.advance(12 * 3600)  # UTC の日が替わる
    f.fetch("1m", start, start + timedelta(days=7), CAL)
    assert budget.files == 6 and len(fake.calls) == 6
    # キャッシュから返した分は数えない
    f.fetch("1m", start, start + timedelta(days=7), CAL)
    assert budget.files == 6 and len(fake.calls) == 6
    assert budget.bytes == 6 * 64 * 1024


def test_daily_budget_bytes():
    budget = dukascopy.DailyBudget(Clock(FAR), files=10_000, nbytes=200 * 1024 * 1024)
    assert budget.reserve(3_200, 3_200 * 64 * 1024)
    assert not budget.reserve(1, 64 * 1024)  # 200 MiB ちょうどまで


def test_busy_releases_the_reservation():
    slots = threading.BoundedSemaphore(8)
    for _ in range(8):
        slots.acquire()
    clock = Clock(FAR)
    budget = dukascopy.DailyBudget(clock)
    fake = FakeDukascopy()
    assert reason(lambda: fetcher(fake, clock, slots=slots, budget=budget).fetch("1m", *TWO_DAYS, CAL)) == "busy"
    assert fake.calls == [] and budget.files == 0 and budget.bytes == 0


def test_busy_after_some_sent_keeps_their_reservation(monkeypatch):
    """2 本目以降でスレッドを作れずに busy になったときは、送った分は数えたまま、送っていない分だけ戻す
    （レビュー指摘 3）"""
    real_start = threading.Thread.start
    count = [0]

    def flaky(self):
        count[0] += 1
        if count[0] == 3:
            raise RuntimeError("can't start new thread")
        real_start(self)

    clock = Clock(FAR)
    budget = dukascopy.DailyBudget(clock)
    fake = FakeDukascopy()
    start = utc(2026, 10, 5)
    monkeypatch.setattr(threading.Thread, "start", flaky)
    got = reason(lambda: fetcher(fake, clock, budget=budget).fetch("1m", start, start + timedelta(days=7), CAL))
    monkeypatch.setattr(threading.Thread, "start", real_start)
    assert got == "busy"
    for _ in range(200):  # 始めた 2 本のスレッドが偽の送信に届くのを待つ
        if len(fake.calls) >= 2:
            break
        threading.Event().wait(0.01)
    assert len(fake.calls) == 2  # 6 ファイルのうち 2 本を送った
    assert budget.files == 2 and budget.bytes == 2 * 64 * 1024


def test_other_failures_keep_the_reservation():
    clock = Clock(FAR)
    budget = dukascopy.DailyBudget(clock)
    fake = FakeDukascopy(status={day_path(2026, 10, 6): 500})
    assert reason(lambda: fetcher(fake, clock, budget=budget).fetch("1m", *TWO_DAYS, CAL)) == "status"
    assert budget.files == 2  # 多めに数える側


# ---- キャッシュ ----

def test_cache_second_time_is_not_sent():
    cache = dukascopy.FileCache()
    fake = FakeDukascopy()
    a = fetcher(fake, FAR, cache=cache).fetch("1h", utc(2026, 9, 28), utc(2026, 10, 3), CAL)
    n = len(fake.calls)
    assert n == 2  # 9 月・10 月の月のファイル
    b = fetcher(fake, FAR, cache=cache).fetch("1h", utc(2026, 9, 28), utc(2026, 10, 3), CAL)
    assert a == b and len(fake.calls) == n


def test_undelivered_days_are_not_cached():
    cache = dukascopy.FileCache()
    now = utc(2026, 11, 20, 0, 30)
    fetcher(FakeDukascopy(now=lambda: now), now, cache=cache).fetch("1m", utc(2026, 11, 18), utc(2026, 11, 21), CAL)
    assert cache.get(day_path(2026, 11, 18)) is not None
    assert cache.get(day_path(2026, 11, 19)) is None and cache.get(day_path(2026, 11, 20)) is None


def test_cache_drops_oldest_over_limit():
    c = dukascopy.FileCache(limit=10)
    c.put("a", b"1234")
    c.put("b", b"1234")
    assert c.get("a") == b"1234"  # a が新しくなる
    c.put("c", b"1234")  # 12 > 10 → いちばん古い b を落とす
    assert c.get("b") is None and c.get("a") and c.get("c")
    assert len(c) == 2
    c.put("big", b"x" * 11)  # 1 個で上限を超えるものは置かない
    assert c.get("big") is None
    assert dukascopy.CACHE_BYTES == 16 * 1024 * 1024


def test_cache_limit_through_fetcher():
    cache = dukascopy.FileCache(limit=1)  # どのファイルも置けない大きさ
    fake = FakeDukascopy()
    fetcher(fake, FAR, cache=cache).fetch("1m", *TWO_DAYS, CAL)
    fetcher(fake, FAR, cache=cache).fetch("1m", *TWO_DAYS, CAL)
    assert len(fake.calls) == 4


# ---- 同時の数 ----

def test_busy_when_all_slots_are_taken():
    slots = threading.BoundedSemaphore(8)
    for _ in range(8):
        slots.acquire()
    fake = FakeDukascopy()
    assert reason(lambda: fetcher(fake, FAR, slots=slots).fetch("1m", *TWO_DAYS, CAL)) == "busy"
    assert fake.calls == []


def test_partial_slots_send_in_turn():
    slots = threading.BoundedSemaphore(8)
    for _ in range(6):
        slots.acquire()
    gate = threading.Event()
    fake = FakeDukascopy(block=gate)
    seen = []

    def open_later():
        for _ in range(200):
            if len(fake.calls) >= 2:
                break
            threading.Event().wait(0.01)
        threading.Event().wait(0.1)
        seen.append(len(fake.calls))
        gate.set()

    th = threading.Thread(target=open_later)
    th.start()
    start = utc(2026, 10, 5)
    bars = fetcher(fake, FAR, slots=slots).fetch("1m", start, start + timedelta(days=7), CAL)
    th.join()
    assert seen == [2]  # 空いた 2 本だけを並べて送り、残りは枠が空くのを待った
    assert len(fake.calls) == 6
    assert len({b["started_at"].date() for b in bars}) == 6


# ---- 送る要求・漏れ ----

def test_request_shape():
    fake = FakeDukascopy()
    fetcher(fake, utc(2026, 11, 20, 1, 2, 3), creds=fake_aws(FAKE_AWS_TOKEN)).fetch("1m", *TWO_DAYS, CAL)
    assert len(fake.calls) == 2
    for c in fake.calls:
        assert c["url"] == f"https://cfg-public-proper-wallaby.s3.eu-west-1.amazonaws.com/{c['path']}"
        assert "?" not in c["url"] and c["method"] == "GET" and c["data"] is None
        assert c["timeout"] == dukascopy.SEND_TIMEOUT
        h = {k.lower(): v for k, v in c["headers"].items()}
        assert h["x-amz-request-payer"] == "requester"
        assert h["x-amz-content-sha256"] == "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        assert h["x-amz-date"] == "20261120T010203Z"
        assert h["x-amz-security-token"] == FAKE_AWS_TOKEN
        assert h["user-agent"] == "option-simulator"
        auth = h["authorization"]
        assert auth.startswith(f"AWS4-HMAC-SHA256 Credential={FAKE_AWS_KEY}/20261120/eu-west-1/s3/aws4_request,")
        assert "SignedHeaders=host;x-amz-content-sha256;x-amz-date;x-amz-request-payer;x-amz-security-token," in auth
    assert [c["path"] for c in sorted(fake.calls, key=lambda c: c["path"])] == [day_path(2026, 10, 5),
                                                                               day_path(2026, 10, 6)]


def test_url_guard():
    assert dukascopy.url_of(day_path(2026, 10, 5)).startswith("https://cfg-public-proper-wallaby.s3.eu-west-1.")
    for bad in ("JPNIDXJPY/2026/10/05/../x.bi5", "OTHER/2026/10/05/BID_candles_min_1.bi5",
                "JPNIDXJPY/2026/10/05/BID_candles_min_1.bi5?x=1"):
        with pytest.raises(ValueError):
            dukascopy.url_of(bad)


def test_errors_do_not_carry_secrets():
    fake = FakeDukascopy(status={day_path(2026, 10, 6): 403})
    with pytest.raises(http_out.OutboundError) as e:
        fetcher(fake, FAR, creds=fake_aws(FAKE_AWS_TOKEN)).fetch("1m", *TWO_DAYS, CAL)
    text = str(e.value) + repr(e.value) + repr(e.value.args)
    f = fetcher(fake, FAR, creds=fake_aws(FAKE_AWS_TOKEN))
    text += repr(f)
    for word in (FAKE_AWS_KEY, FAKE_AWS_SECRET, FAKE_AWS_TOKEN, "AWS4-HMAC-SHA256", "Signature=",
                 "cfg-public-proper-wallaby", "JPNIDXJPY"):
        assert word not in text, word


def test_fetcher_interface():
    f = fetcher(FakeDukascopy(), FAR)
    assert f.available_bars is None
    assert [f.step_seconds(tf) for tf in ("1m", "1h", "1d")] == [60, 3600, 3600]
