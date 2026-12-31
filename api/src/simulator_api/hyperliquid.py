"""Hyperliquid の公開 API（candleSnapshot）から日経225 の値（記号 xyz:JP225）の足を読む（#449・
docs/adr-0016-index-bars-public-sources.md 決定 2・5・6）。鍵なし。外への通信は http_out の作法だけを通す。

- 1 要求 = 1 回の POST。本文は type と req の coin・interval・startTime・endTime（ms）だけ（利用者・板・建玉の値は
  送らない）
- 足の長さ: 1m ← 1m、1h ← 1h、1d ← 4h（取引日に束ねる = index_bars.build）。足の長さごとに直近 約 5,000 本だけ
- 形の検査は厳しく、1 本でも違えば全部使わない（shape）: 配列・5,001 本まで・各要素の s（記号）と i（足の長さ）が
  頼んだもの・t が整数で厳密に昇順・足の長さの倍数・[startTime − 1 本, endTime] の中・o/h/l/c/v が数の文字列・
  0 < l ≤ min(o, c)・max(o, c) ≤ h・o/h/l/c が [1,000, 1,000,000)（割る数・記号の誤りを止める最後の守り）
- 接続先は定数（設定で変えない）
"""

import json
import re
import threading
import time
from collections.abc import Callable
from datetime import UTC, datetime, timedelta

from . import http_out

URL = "https://api.hyperliquid.xyz/info"
COIN = "xyz:JP225"
# tf → 取得元の足の長さ
INTERVALS = {"1m": "1m", "1h": "1h", "1d": "4h"}
STEP_SECONDS = {"1m": 60, "1h": 3600, "4h": 4 * 3600}
MAX_BARS = 5000  # 足の長さごとに取得元が持つ直近の本数
AVAILABLE_BARS = 4990  # 頼む範囲の始まりを詰める本数（形成中の足と時計のずれの余裕）
MAX_RESPONSE_BARS = MAX_BARS + 1
SEND_TIMEOUT = 5  # 1 回の受け取り（秒）
TOTAL_TIMEOUT = 10  # 1 要求の全体（秒）
MAX_RESPONSE = 2 * 1024 * 1024  # 応答の大きさの上限（バイト）
MAX_RUNNING = 4  # プロセスで外へ出ている受け取りのスレッドの上限
PRICE_RANGE = (1_000, 1_000_000)  # 値の確かめ（円。[下限, 上限)）

_SLOTS = threading.BoundedSemaphore(MAX_RUNNING)  # プロセス共通
_NUM_RE = re.compile(r"[0-9]+(\.[0-9]+)?")  # 数の文字列（符号・指数・全角の数字を受け付けない）


def request_body(coin: str, interval: str, start_ms: int, end_ms: int) -> bytes:
    return json.dumps({"type": "candleSnapshot",
                       "req": {"coin": coin, "interval": interval, "startTime": start_ms, "endTime": end_ms}},
                      separators=(",", ":")).encode()


def _num(v) -> float:
    if not isinstance(v, str) or not _NUM_RE.fullmatch(v):
        raise http_out.OutboundError("shape")
    return float(v)


def _int(v) -> int:
    if not isinstance(v, int) or isinstance(v, bool):
        raise http_out.OutboundError("shape")
    return v


def parse_candles(raw: bytes, coin: str, interval: str, start_ms: int, end_ms: int) -> list[dict]:
    """応答の本文 → 足（{"started_at": aware UTC, "open", "high", "low", "close"} の昇順）。形が違えば shape"""
    try:
        data = json.loads(raw)
    except (ValueError, RecursionError):
        raise http_out.OutboundError("shape") from None
    if not isinstance(data, list) or len(data) > MAX_RESPONSE_BARS:
        raise http_out.OutboundError("shape")
    step_ms = STEP_SECONDS[interval] * 1000
    lo_px, hi_px = PRICE_RANGE
    out, prev = [], None
    for c in data:
        if not isinstance(c, dict) or c.get("s") != coin or c.get("i") != interval:
            raise http_out.OutboundError("shape")
        t = _int(c.get("t"))
        if (prev is not None and t <= prev) or t % step_ms != 0 or not start_ms - step_ms <= t <= end_ms:
            raise http_out.OutboundError("shape")
        prev = t
        o, h, low, cl = (_num(c.get(k)) for k in ("o", "h", "l", "c"))
        _num(c.get("v"))
        if not (0 < low <= min(o, cl) and max(o, cl) <= h):
            raise http_out.OutboundError("shape")
        if not all(lo_px <= x < hi_px for x in (o, h, low, cl)):
            raise http_out.OutboundError("shape")
        out.append({"started_at": datetime.fromtimestamp(t / 1000, UTC), "open": o, "high": h, "low": low,
                    "close": cl})
    return out


_EPOCH = datetime(1970, 1, 1, tzinfo=UTC)
_ONE_MS = timedelta(milliseconds=1)


def _ms(t: datetime) -> int:
    """aware な時刻 → UNIX ミリ秒（整数の計算。float の丸めで 1 秒ずれない。ミリ秒未満は切り捨て）"""
    return (t - _EPOCH) // _ONE_MS


class HyperliquidFetcher:
    """IndexBarsService の取得元（tf → 足の長さ・直近の本数・足を読む）"""

    available_bars = AVAILABLE_BARS

    def __init__(self, open_fn: http_out.OpenFn | None = None, monotonic: Callable[[], float] = time.monotonic,
                 slots: threading.BoundedSemaphore | None = None, total_timeout: float = TOTAL_TIMEOUT):
        self.open_fn = open_fn or http_out.default_open
        self.monotonic = monotonic
        self.slots = slots or _SLOTS
        self.total_timeout = total_timeout

    def step_seconds(self, tf: str) -> int:
        return STEP_SECONDS[INTERVALS[tf]]

    def fetch(self, tf: str, start: datetime, end: datetime, cal=None) -> list[dict]:
        """[start, end)（aware）の足。cal（取引カレンダー）は受けて使わない（Dukascopy と同じ口）。失敗は
        http_out.OutboundError"""
        interval = INTERVALS[tf]
        start_ms, end_ms = _ms(start), _ms(end)
        raw = http_out.post_json(self.open_fn, URL, request_body(COIN, interval, start_ms, end_ms),
                                 send_timeout=SEND_TIMEOUT, total_timeout=self.total_timeout,
                                 max_bytes=MAX_RESPONSE, slots=self.slots, monotonic=self.monotonic)
        return parse_candles(raw, COIN, interval, start_ms, end_ms)
