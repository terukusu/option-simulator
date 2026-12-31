"""/api/future_bars の指数の足（公開の取得元の日経225 の値。#449・docs/adr-0016-index-bars-public-sources.md
決定 3〜5）の純粋な関数。通信・時計を持たない（now は引数）。取得元の名前を持たない（Hyperliquid・Dukascopy で共用）。

- 足の内部の形: {"started_at": aware UTC, "open", "high", "low", "close"}（atm_iv.daily・
  future_bars.with_contracts と同じ）
- 取引時間の窓（in_session）: 足の区間 [t, t + 足の長さ) が先物の立会の窓に重ならない足は捨てる。日中 [d 8:45, d 15:41)
  は d が取引日のとき、夜間 [d 17:00, d+1 5:56) は始まる日 d が取引日のときだけ。取引日 = 土日でなく
  atm_iv.non_trading_days（is_trading_day = false）に無い日
- 取引カレンダーの最初の日（cal_start）より前に始まる足は出さない（休業日が分からない）
- 送る範囲（send_range）: 1m・1h は [start, min(end, now))、1d は future_bars.read_window と同じ読み足し。始まりを
  カレンダーの始まりと取得元の直近の本数（available_bars）に詰め、詰めた後に空なら送らない（200 の空の足）
- 1d: 窓に重なる足を atm_iv.daily_bars で取引日（17:00 の境）に束ねる。読む範囲の先頭の取引日（詰めた後の始まり）は
  出さない
- 限月 m: future_bars.with_contracts（今の contract_at の規則のまま。その時刻の期近の限月）
- last_at: 返した足の元にした足の終わりの最大（今より後なら今。0 本なら null）
- 応答: future_bars.future_bars_json に上の階層のキー instrument: "index" を足したもの（bigquery の応答には足さない）
"""

import math
from dataclasses import dataclass
from datetime import UTC, date, datetime, time, timedelta

from . import atm_iv, future_bars
from . import calendar as cal_mod
from . import settings as st
from .atm_iv import DAY, AtmIvRequest
from .usable import JST

INSTRUMENT = "index"
_MINUTE = timedelta(minutes=1)
# 窓の端（分の足は 15:40・5:55 の足まで = 終わりは +1 分の手前まで）
_DAY_OPEN, _DAY_CLOSE = st.DAY_SESSION[0], (datetime.combine(date.min, st.DAY_SESSION[1]) + _MINUTE).time()
_NIGHT_OPEN, _NIGHT_CLOSE = st.NIGHT_SESSION[0], (datetime.combine(date.min, st.NIGHT_SESSION[1]) + _MINUTE).time()


def is_trading_day(d: date, non_trading: frozenset[date]) -> bool:
    return d.weekday() < 5 and d not in non_trading


def _windows(d: date) -> tuple[tuple[datetime, datetime], tuple[datetime, datetime]]:
    """JST の日 d の日中と夜間（d の夕方〜翌朝）の窓（aware）"""
    day = (datetime.combine(d, _DAY_OPEN, JST), datetime.combine(d, _DAY_CLOSE, JST))
    night = (datetime.combine(d, _NIGHT_OPEN, JST), datetime.combine(d + DAY, _NIGHT_CLOSE, JST))
    return day, night


def in_session(t: datetime, step: int, non_trading: frozenset[date]) -> bool:
    """足の区間 [t, t + step 秒) が、取引日の日中・夜間の窓のどれかと重なるか"""
    end = t + timedelta(seconds=step)
    first = t.astimezone(JST).date() - DAY  # 前の日の夜間が t の朝に掛かる
    last = (end - timedelta(microseconds=1)).astimezone(JST).date()
    d = first
    while d <= last:
        if is_trading_day(d, non_trading):
            for lo, hi in _windows(d):
                if lo < end and t < hi:
                    return True
        d += DAY
    return False


def cal_start(cal: cal_mod.Calendar) -> datetime | None:
    """取引カレンダーの最初の日の 00:00 JST（aware UTC）。日が 1 つも無ければ None（休業日が分からない）"""
    if not cal.days:
        return None
    return datetime.combine(min(d.date for d in cal.days), time(0), JST).astimezone(UTC)


def _ceil_to(t: datetime, step: int) -> datetime:
    """t を UNIX 時刻の step 秒の倍数に切り上げる"""
    return datetime.fromtimestamp(-(-math.ceil(t.timestamp()) // step) * step, UTC)


def send_range(req: AtmIvRequest, now: datetime, step: int, start_limit: datetime,
               available_bars: int | None) -> tuple[datetime, datetime] | None:
    """取得元に頼む範囲 [始まり, 終わり)（aware UTC）。step = 取得元の足の長さ（秒）。start_limit = カレンダーの始まり、
    available_bars = 取得元が持つ直近の本数（形成中を除く余裕を引いた数。無制限なら None）。詰めた後に空なら None"""
    if req.tf == "1d":
        lo = req.start - timedelta(days=st.ATM_IV_DAILY_LOOKBEHIND_DAYS)
        hi = min(req.end + DAY, atm_iv.right_edge(now))
    else:
        lo, hi = req.start, min(req.end, now)
    lo = max(lo, start_limit)
    if available_bars is not None:
        lo = max(lo, _ceil_to(now - timedelta(seconds=available_bars * step), step))
    if lo >= hi:
        return None
    return lo, hi


@dataclass(frozen=True)
class IndexBars:
    bars: list[dict]  # 返す足（m 付き。started_at の昇順）
    last_at: datetime | None
    dropped: int  # 窓に重ならない・カレンダーの前で捨てた元の足の本数（ログだけ）


def build(req: AtmIvRequest, now: datetime, raw: list[dict], step: int, cal: cal_mod.Calendar,
          read_start: datetime) -> IndexBars:
    """取得元の足（started_at の昇順。足の長さ step 秒）→ 返す足。read_start = send_range の詰めた後の始まり
    （1d の読む範囲の先頭の取引日を出さない）"""
    non_trading = atm_iv.non_trading_days(cal)
    first = cal_start(cal)
    kept = [b for b in raw if (first is None or b["started_at"] >= first)
            and in_session(b["started_at"], step, non_trading)]
    dropped = len(raw) - len(kept)
    length = timedelta(seconds=step)
    if req.tf == "1d":
        days = atm_iv.daily_bars(kept, non_trading, req, read_start, now)
        out_days = {d["started_at"].astimezone(JST).date() for d in days}
        sources = [b for b in kept if atm_iv.trading_day(b["started_at"], non_trading) in out_days]
        bars = future_bars.with_contracts(days, non_trading, cal.holidays, daily=True)
    else:
        sources = [b for b in kept if req.start <= b["started_at"] < req.end]
        bars = future_bars.with_contracts(sources, non_trading, cal.holidays)
    last_at = min(max(b["started_at"] for b in sources) + length, now) if sources else None
    return IndexBars(bars=bars, last_at=last_at, dropped=dropped)


def index_bars_json(req: AtmIvRequest, now: datetime, bars: list[dict], last_at: datetime | None) -> dict:
    """応答の JSON（future_bars_json + instrument: "index"。キーの順は schema_version, tf, start, end, last_at, bars,
    instrument）"""
    return {**future_bars.future_bars_json(req, now, bars, last_at), "instrument": INSTRUMENT}
