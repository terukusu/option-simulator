"""指数の足の純粋な関数（index_bars.py。#449・ADR-0016 決定 3〜5）。値は架空（30,000 円前後）。

合成のカレンダー（support.CALENDAR_DAYS）: 2026-11-03（火）休業日・11-23（月）祝日取引の実施日
（is_trading_day = true）・12-31・2027-01-01 休業日。最初の日は 2026-11-03。12 月限の取引最終日は 2026-12-10（木）。
"""

from datetime import UTC, datetime, timedelta

import pytest
from support import calendar_rows, jst

from simulator_api import atm_iv, index_bars
from simulator_api import calendar as cal_mod
from simulator_api.atm_iv import AtmIvRequest

CAL = cal_mod.from_rows(calendar_rows())
NON_TRADING = atm_iv.non_trading_days(CAL)
H1, H4, M1 = 3600, 4 * 3600, 60


def bar(t: datetime, o=30000.0, h=None, low=None, c=None) -> dict:
    c = o if c is None else c
    return {"started_at": t, "open": o, "high": max(o, c) + 10 if h is None else h,
            "low": min(o, c) - 10 if low is None else low, "close": c}


def series(start: datetime, end: datetime, step: int, value=lambda t: 30000.0) -> list[dict]:
    out, t = [], start
    while t < end:
        out.append(bar(t, value(t)))
        t += timedelta(seconds=step)
    return out


def utc0(y, m, d) -> datetime:
    return datetime(y, m, d, tzinfo=UTC)


# ---- 取引時間の窓（決定 4） ----

@pytest.mark.parametrize("hour,keep", [
    (8, True),    # 8:00〜9:00 は 8:45 からの日中に重なる
    (15, True),   # 15:00〜16:00 は 15:40 の足まで
    (16, False),  # 15:41〜16:59 は立会の間
    (5, True),    # 5:00〜6:00 は前の日の夜間（〜5:55）
    (6, False),   # 5:56〜8:44 は立会の間
    (7, False),
    (17, True),
    (2, True),
])
def test_hourly_window_edges(hour, keep):
    # 2026-11-05（木）。前の日 11-04（水）も取引日
    assert index_bars.in_session(jst(2026, 11, 5, hour), H1, NON_TRADING) is keep


@pytest.mark.parametrize("hm,keep", [
    ((15, 40), True), ((15, 41), False), ((5, 55), True), ((5, 56), False),
    ((8, 44), False), ((8, 45), True), ((16, 59), False), ((17, 0), True),
])
def test_minute_window_edges(hm, keep):
    assert index_bars.in_session(jst(2026, 11, 5, *hm), M1, NON_TRADING) is keep


def test_weekend():
    # 土曜 5〜9 時の 4 時間足は金曜の夜間（〜土曜 5:55）を含むので残る。土曜 9 時以降・日曜は捨てる
    assert index_bars.in_session(jst(2026, 11, 7, 5), H4, NON_TRADING)
    for t in (jst(2026, 11, 7, 9), jst(2026, 11, 7, 17), jst(2026, 11, 8, 1), jst(2026, 11, 8, 5),
              jst(2026, 11, 8, 21)):
        assert not index_bars.in_session(t, H4, NON_TRADING), t
    # 月曜 1〜5 時（日曜の夜 = 夜間なし）は捨て、5〜9 時（月曜の日中の寄りを含む）は残す
    assert not index_bars.in_session(jst(2026, 11, 9, 1), H4, NON_TRADING)
    assert index_bars.in_session(jst(2026, 11, 9, 5), H4, NON_TRADING)


def test_holidays():
    # 休業日 11-03（火）の日中・夜間は捨てる。その日の朝は月曜（取引日）の夜間なので残る
    assert not index_bars.in_session(jst(2026, 11, 3, 10), H1, NON_TRADING)
    assert not index_bars.in_session(jst(2026, 11, 3, 17), H1, NON_TRADING)
    assert index_bars.in_session(jst(2026, 11, 3, 2), H1, NON_TRADING)
    # 休業日の翌朝（夜間の窓は始まる日 = 休業日で決まる）は捨てる
    assert not index_bars.in_session(jst(2026, 11, 4, 2), H1, NON_TRADING)
    assert index_bars.in_session(jst(2026, 11, 4, 10), H1, NON_TRADING)
    # 祝日取引の実施日（is_trading_day = true）は取引日
    assert index_bars.in_session(jst(2026, 11, 23, 10), H1, NON_TRADING)
    assert index_bars.in_session(jst(2026, 11, 23, 20), H1, NON_TRADING)


def test_before_calendar_start_is_dropped():
    assert index_bars.cal_start(CAL) == jst(2026, 11, 3, 0)
    req = AtmIvRequest("1h", utc0(2026, 11, 2), utc0(2026, 11, 4))
    raw = series(jst(2026, 11, 2, 9), jst(2026, 11, 4, 9), H1)
    got = index_bars.build(req, jst(2026, 11, 10, 12), raw, H1, CAL, req.start)
    assert got.bars and all(b["started_at"] >= jst(2026, 11, 3, 0) for b in got.bars)
    assert got.dropped == len(raw) - len(got.bars) > 0


def test_build_hourly_filters_window_and_range():
    req = AtmIvRequest("1h", utc0(2026, 11, 5), utc0(2026, 11, 6))
    raw = series(jst(2026, 11, 5, 0), jst(2026, 11, 6, 12), H1)
    got = index_bars.build(req, jst(2026, 11, 10, 12), raw, H1, CAL, req.start)
    hours = [b["started_at"].astimezone(index_bars.JST).hour for b in got.bars]
    # [UTC 11-05 0:00, 11-06 0:00) = JST 11-05 9:00〜11-06 8:59。16 時台・6・7 時台は捨てる
    assert hours == [9, 10, 11, 12, 13, 14, 15, 17, 18, 19, 20, 21, 22, 23, 0, 1, 2, 3, 4, 5, 8]
    # dropped は窓の外の元の足だけ（範囲の外は数えない）: 11-05 の 6・7・16 時台と 11-06 の 6・7 時台
    assert got.dropped == 5
    assert all(b["m"] == "2026-12" for b in got.bars)


# ---- 4h → 1d（決定 5） ----

def four_hour_days(start: datetime, end: datetime, special: dict | None = None) -> list[dict]:
    special = special or {}
    out, t = [], start
    while t < end:
        out.append(special.get(t, bar(t)))
        t += timedelta(seconds=H4)
    return out


def test_daily_from_four_hour_bars():
    # 11-12（木）の取引日 = 11-11 17:00〜11-12 16:59。5〜9 時の足に最高値、13〜17 時の足に最安値と終値
    special = {
        jst(2026, 11, 11, 17): bar(jst(2026, 11, 11, 17), o=30100.0),
        jst(2026, 11, 12, 5): bar(jst(2026, 11, 12, 5), h=30500.0),
        jst(2026, 11, 12, 13): bar(jst(2026, 11, 12, 13), low=29500.0, c=29900.0),
        jst(2026, 11, 12, 17): bar(jst(2026, 11, 12, 17), o=31000.0, h=31100.0),  # 次の取引日（11-13）
    }
    req = AtmIvRequest("1d", utc0(2026, 11, 10), utc0(2026, 11, 20))
    now = jst(2026, 11, 25, 12)
    lo, hi = index_bars.send_range(req, now, H4, index_bars.cal_start(CAL), None)
    assert lo == max(req.start - timedelta(days=10), jst(2026, 11, 3, 0)) == jst(2026, 11, 3, 0)
    raw = four_hour_days(utc0(2026, 11, 2) + timedelta(hours=20), hi, special)  # JST 11-03 5:00 から
    got = index_bars.build(req, now, raw, H4, CAL, lo)
    by_day = {b["started_at"]: b for b in got.bars}
    d = by_day[jst(2026, 11, 12, 0)]
    assert (d["open"], d["high"], d["low"], d["close"]) == (30100.0, 30500.0, 29500.0, 29900.0)
    nxt = by_day[jst(2026, 11, 13, 0)]
    assert nxt["open"] == 31000.0 and nxt["high"] == 31100.0  # 17:00 の足は 2 取引日にまたがらない
    assert all(b["started_at"].astimezone(index_bars.JST).hour == 0 for b in got.bars)
    # started_at（00:00 JST）が [start, end) の取引日（start = UTC 0 時 = JST 9:00 なので 11-10 は入らない。今と同じ）
    assert got.bars[0]["started_at"] == jst(2026, 11, 11, 0)
    assert all(b["m"] == "2026-12" for b in got.bars)


def test_daily_skips_first_trading_day_of_read_range():
    # 読む範囲（詰めた後の始まり）の先頭の取引日は出さない（前の夜間が欠けうる）
    req = AtmIvRequest("1d", utc0(2026, 11, 4), utc0(2026, 11, 10))
    lo = jst(2026, 11, 4, 9)  # 例えば直近の本数で詰められた始まり（11-04 の日中の途中）
    raw = four_hour_days(lo, jst(2026, 11, 10, 9))
    got = index_bars.build(req, jst(2026, 11, 20, 12), raw, H4, CAL, lo)
    days = [b["started_at"] for b in got.bars]
    assert jst(2026, 11, 4, 0) not in days
    assert days[0] == jst(2026, 11, 5, 0)


def test_daily_last_at_uses_source_bars():
    req = AtmIvRequest("1d", utc0(2026, 11, 10), utc0(2026, 11, 14))
    now = jst(2026, 11, 20, 12)
    lo, hi = index_bars.send_range(req, now, H4, index_bars.cal_start(CAL), None)
    raw = four_hour_days(utc0(2026, 11, 2) + timedelta(hours=20), hi)
    got = index_bars.build(req, now, raw, H4, CAL, lo)
    assert got.bars[-1]["started_at"] == jst(2026, 11, 13, 0)
    # 11-13（金）の取引日の最後の元の足は 13:00〜17:00（その後の 17:00 の足は 11-16 の取引日 = 範囲の外）
    assert got.last_at == jst(2026, 11, 13, 17)


# ---- 限月 m（決定 3） ----

def test_contract_around_last_trading_day():
    # 12 月限の取引最終日 2026-12-10（木）: 15:00 の足は当限、17:00 の足は次限
    req = AtmIvRequest("1h", utc0(2026, 12, 9), utc0(2026, 12, 11))
    raw = series(jst(2026, 12, 10, 14), jst(2026, 12, 10, 19), H1)
    got = index_bars.build(req, jst(2026, 12, 20, 12), raw, H1, CAL, req.start)
    m = {b["started_at"].astimezone(index_bars.JST).hour: b["m"] for b in got.bars}
    assert m == {14: "2026-12", 15: "2026-12", 17: "2027-03", 18: "2027-03"}
    # 4 時間足でも同じ（13:00〜17:00 は当限、17:00〜は次限）
    raw4 = [bar(jst(2026, 12, 10, 13)), bar(jst(2026, 12, 10, 17))]
    got4 = index_bars.build(req, jst(2026, 12, 20, 12), raw4, H4, CAL, req.start)
    assert [b["m"] for b in got4.bars] == ["2026-12", "2027-03"]


# ---- last_at ----

def test_last_at():
    req = AtmIvRequest("1h", utc0(2026, 11, 5), utc0(2026, 11, 6))
    raw = series(jst(2026, 11, 5, 9), jst(2026, 11, 5, 12), H1)
    done = index_bars.build(req, jst(2026, 11, 5, 14), raw, H1, CAL, req.start)
    assert done.last_at == jst(2026, 11, 5, 12)  # 最後の足の終わり
    forming = index_bars.build(req, jst(2026, 11, 5, 11, 30), raw, H1, CAL, req.start)
    assert forming.last_at == jst(2026, 11, 5, 11, 30)  # 形成中 = 今
    empty = index_bars.build(req, jst(2026, 11, 5, 14), [], H1, CAL, req.start)
    assert empty.bars == [] and empty.last_at is None and empty.dropped == 0
    weekend_only = index_bars.build(req, jst(2026, 11, 9, 14), [bar(jst(2026, 11, 8, 10))], H1, CAL, req.start)
    assert weekend_only.bars == [] and weekend_only.last_at is None and weekend_only.dropped == 1


# ---- 送る範囲（決定 5） ----

def test_send_range_intraday():
    now = jst(2026, 11, 20, 10, 30)
    req = AtmIvRequest("1h", utc0(2026, 11, 10), utc0(2026, 11, 21))
    assert index_bars.send_range(req, now, H1, jst(2026, 11, 3, 0), 4990) == (req.start, now)


def test_send_range_trims_to_available_bars():
    now = jst(2026, 11, 20, 10, 30)
    lim = jst(2018, 1, 1, 0)
    # 1m の直近 4,990 本 = 約 3.47 日。3 日の要求の始まりは削られず、それより前は詰める
    req = AtmIvRequest("1m", utc0(2026, 11, 16), utc0(2026, 11, 19))
    lo, hi = index_bars.send_range(req, now, M1, lim, 4990)
    edge = now - timedelta(minutes=4990)
    assert lo == edge.replace(second=0, microsecond=0) + timedelta(minutes=0 if edge.second == 0 else 1)
    assert lo > req.start and hi == req.end
    assert (hi - lo) / timedelta(minutes=1) <= 5001
    # 範囲が全部直近の本数の外 → 送らない
    old = AtmIvRequest("1m", utc0(2026, 11, 10), utc0(2026, 11, 13))
    assert index_bars.send_range(old, now, M1, lim, 4990) is None
    # 1h は 4,990 時間 ≈ 208 日
    far = AtmIvRequest("1h", utc0(2026, 1, 1), utc0(2026, 3, 1))
    assert index_bars.send_range(far, now, H1, lim, 4990) is None
    part = AtmIvRequest("1h", utc0(2026, 4, 20), utc0(2026, 7, 20))
    lo, hi = index_bars.send_range(part, now, H1, lim, 4990)
    assert part.start < lo < part.end and lo.timestamp() % H1 == 0


def test_send_range_calendar_start():
    now = jst(2026, 11, 20, 10, 30)
    req = AtmIvRequest("1h", utc0(2026, 10, 1), utc0(2026, 11, 3))
    assert index_bars.send_range(req, now, H1, jst(2026, 11, 3, 0), 4990) == (jst(2026, 11, 3, 0), req.end)
    before = AtmIvRequest("1h", utc0(2026, 10, 1), utc0(2026, 11, 2))
    assert index_bars.send_range(before, now, H1, jst(2026, 11, 3, 0), 4990) is None


def test_send_range_daily_reads_around():
    now = jst(2026, 11, 20, 10, 30)
    req = AtmIvRequest("1d", utc0(2026, 6, 1), utc0(2026, 11, 21))
    lo, hi = index_bars.send_range(req, now, H4, jst(2018, 1, 1, 0), 4990)
    assert lo == req.start - timedelta(days=10)
    assert hi == min(req.end + timedelta(days=1), atm_iv.right_edge(now)) == utc0(2026, 11, 21)
    # 4,990 本の 4 時間足 ≈ 832 日より前は詰める
    old = AtmIvRequest("1d", utc0(2024, 1, 1), utc0(2025, 1, 1))
    lo, _ = index_bars.send_range(old, now, H4, jst(2018, 1, 1, 0), 4990)
    assert lo > old.start - timedelta(days=10) and lo.timestamp() % H4 == 0


def test_json_has_instrument_and_same_keys_as_future_bars():
    req = AtmIvRequest("1h", utc0(2026, 11, 5), utc0(2026, 11, 6))
    now = jst(2026, 11, 10, 12)
    got = index_bars.build(req, now, series(jst(2026, 11, 5, 9), jst(2026, 11, 5, 12), H1), H1, CAL, req.start)
    obj = index_bars.index_bars_json(req, now, got.bars, got.last_at)
    assert list(obj) == ["schema_version", "tf", "start", "end", "last_at", "bars", "instrument"]
    assert obj["instrument"] == "index" and obj["schema_version"] == 1
    assert obj["bars"][0] == {"t": "2026-11-05T09:00:00+09:00", "o": 30000.0, "h": 30010.0, "l": 29990.0,
                              "c": 30000.0, "m": "2026-12"}
    assert obj["last_at"] == "2026-11-05T12:00:00+09:00"
