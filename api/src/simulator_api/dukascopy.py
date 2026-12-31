"""Dukascopy の公式の S3（Requester Pays）から日経225 の値（記号 JPNIDXJPY）の足を読む（#450・
docs/adr-0016-index-bars-public-sources.md 決定 2・5・6・7）。外への通信は http_out の作法だけを通す。署名は
aws_sigv4（資格情報は環境変数の 3 つだけ。settings.Settings.aws_credentials）。

- ファイル（UTC。月は 0 始まり = 1 月が 00）: 日の 1 分足 JPNIDXJPY/年/月/日/BID_candles_min_1.bi5、
  月の 1 時間足 JPNIDXJPY/年/月/BID_candles_hour_1.bi5。LZMA_Alone（lzma.FORMAT_ALONE）で圧縮した 1 行 24 バイト
  （ビッグエンディアン: 秒・始・終・安・高 = uint32、出来高 = float32。値は POINT で割って円）
- 計画（plan。純関数）: 1m ← 日の 1 分足、1h・1d ← 配り終わった月（翌月 1 日 + MONTH_READY_DAYS 日）は月の 1 時間足、
  それ以外の日は日の 1 分足を時間に束ねる（1d の取引日への束ねは index_bars.build）。頼むのは立会の窓に重なる
  UTC の日（index_bars.in_session）・その日を含む月だけ。配られていない日（翌日 00:00 UTC + DAY_READY より前）は
  頼まない
- 上限: 1 回の要求 MAX_FILES ファイル・MAX_BYTES（上界 FILE_MAX_BYTES / ファイル。キャッシュにある分も数える =
  同じ要求がキャッシュの状態で通ったり落ちたりしない）。超えたら送らずに too_wide。プロセスの記憶で UTC の 1 日
  DAILY_FILES ファイル・DAILY_BYTES（送る分だけを送る前に予約。超えたら budget）
- ファイルのキャッシュ（FileCache）: 配られた日・配り終わった月の、形を確かめたファイルを圧縮のまま CACHE_BYTES まで。
  置いたファイルはプロセスが終わる（か LRU で落ちる）まで使い続ける = 取得元が後からファイルを直しても、起動し直す
  までは前の中身のまま（実測では日のファイルは翌日 0 時台 UTC に置かれ、DAY_READY 1 時間の余裕で足りる見込み）
- 1h の高安: 配り終わった月は取得元が束ねた月の 1 時間足をそのまま、それ以外の日は 1 分足（出来高 0 の行を捨てた後）
  を to_hours で束ねる。取得元の束ね方（値の無い分の扱い）と同じとは限らないので、月の境で 1h の高安の作りが少し
  違いうる（同じ値なら一致することは合成の値で確かめた。実の差は確かめていない）
- 応答: 200 は中身、404 はそのファイルが無い（その日・月を穴にする）、400・403 は denied、ほかは status
- 形の検査は厳しく、1 本でも違えば全部使わない（shape）。出来高 0 の行（値の無い分の埋め草）は捨てる
- 接続先は定数（設定で変えない）。外へ出すのはファイルのパス（記号と日付）だけ。URL・パス・署名・資格情報はログ・
  例外の文に出さない
"""

import calendar as pycal
import lzma
import math
import re
import struct
import threading
import time
from collections import OrderedDict
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta

from . import atm_iv, http_out, index_bars
from .aws_sigv4 import AwsCredentials, sign_get

REGION = "eu-west-1"
BUCKET = "cfg-public-proper-wallaby"  # 公式の公開のバケット（Requester Pays）
HOST = f"{BUCKET}.s3.{REGION}.amazonaws.com"
SYMBOL = "JPNIDXJPY"
POINT = 1_000  # 価格の割る数（整数 / POINT = 円。手元の確認で Hyperliquid の足と比べて決めた）
STEP_SECONDS = {"1m": 60, "1h": 3600, "1d": 3600}  # 返す足の長さ（1d は 1 時間足を取引日に束ねる）
ROW_BYTES = 24
FILE_MAX_BYTES = 64 * 1024  # 1 ファイルの大きさの上限（圧縮のまま）
LZMA_MEMORY = 64 * 1024 * 1024  # 解凍の記憶の上限
MAX_FILES = 80  # 1 回の要求のファイル数の上限
MAX_BYTES = 8 * 1024 * 1024  # 1 回の要求の大きさの上限（上界 = ファイル数 × FILE_MAX_BYTES）
DAILY_FILES = 2_000  # プロセスの UTC の 1 日に送るファイル数の上限
DAILY_BYTES = 200 * 1024 * 1024  # 同じく大きさの上限（上界で数える）
CACHE_BYTES = 16 * 1024 * 1024  # ファイルのキャッシュ（圧縮のまま）の上限
MAX_RUNNING = 8  # プロセスで外へ出ている受け取りのスレッドの上限
SEND_TIMEOUT = 5  # 1 回の受け取り（秒）
TOTAL_TIMEOUT = 20  # 1 要求の全体（秒）
DAY_READY = timedelta(hours=1)  # 日のファイルが置かれるまで（翌日 00:00 UTC から）
MONTH_READY_DAYS = 3  # 月のファイルが置かれるまで（翌月 1 日 00:00 UTC から）
PRICE_RANGE = (1_000, 1_000_000)  # 値の確かめ（円。[下限, 上限)）
DAY = timedelta(days=1)

_PATH_RE = re.compile(r"^JPNIDXJPY/[0-9]{4}/[0-9]{2}(/[0-9]{2})?/BID_candles_(min|hour)_1\.bi5$")
_ROW = struct.Struct(">5If")


@dataclass(frozen=True)
class File:
    path: str  # バケットの中のパス（頭に / なし）
    begin: datetime  # aware UTC（日・月の始まり）
    length: timedelta  # ファイルの範囲（日 = 1 日、月 = その月の日数）
    row_seconds: int  # 1 行の長さ（60 / 3600）
    max_rows: int


def _day_file(d: date) -> File:
    return File(f"{SYMBOL}/{d.year:04d}/{d.month - 1:02d}/{d.day:02d}/BID_candles_min_1.bi5",
                datetime(d.year, d.month, d.day, tzinfo=UTC), DAY, 60, 1_440)


def _month_file(year: int, month: int) -> File:
    days = pycal.monthrange(year, month)[1]
    return File(f"{SYMBOL}/{year:04d}/{month - 1:02d}/BID_candles_hour_1.bi5",
                datetime(year, month, 1, tzinfo=UTC), timedelta(days=days), 3600, days * 24)


def _next_month(year: int, month: int) -> tuple[int, int]:
    return (year + 1, 1) if month == 12 else (year, month + 1)


def day_ready(d: date, now: datetime) -> bool:
    """UTC の日 d の 1 分足が配られた（翌日 00:00 UTC + DAY_READY から）"""
    return now >= datetime(d.year, d.month, d.day, tzinfo=UTC) + DAY + DAY_READY


def month_ready(year: int, month: int, now: datetime) -> bool:
    """UTC の月の 1 時間足を配り終わった（翌月 1 日 00:00 UTC + MONTH_READY_DAYS 日から）"""
    ny, nm = _next_month(year, month)
    return now >= datetime(ny, nm, 1, tzinfo=UTC) + timedelta(days=MONTH_READY_DAYS)


def _wanted_days(start: datetime, end: datetime, non_trading: frozenset[date]) -> list[date]:
    """[start, end) に重なり、立会の窓に重なる UTC の日（古い順）"""
    out = []
    d = start.astimezone(UTC).date()
    while (begin := datetime(d.year, d.month, d.day, tzinfo=UTC)) < end:
        if begin + DAY > start and index_bars.in_session(begin, 86_400, non_trading):
            out.append(d)
        d += DAY
    return out


def plan(tf: str, start: datetime, end: datetime, now: datetime, non_trading: frozenset[date]) -> list[File]:
    """頼むファイル（古い順）。1m は日の 1 分足だけ、1h・1d は配り終わった月を月の 1 時間足、ほかの月は日の 1 分足
    （同じ月で月と日を混ぜない）"""
    days = _wanted_days(start, end, non_trading)
    if tf == "1m":
        return [_day_file(d) for d in days if day_ready(d, now)]
    out: list[File] = []
    by_month: dict[tuple[int, int], list[date]] = {}
    for d in days:
        by_month.setdefault((d.year, d.month), []).append(d)
    for (y, m), ds in by_month.items():
        if month_ready(y, m, now):
            out.append(_month_file(y, m))
        else:
            out.extend(_day_file(d) for d in ds if day_ready(d, now))
    return out


def _shape():
    return http_out.OutboundError("shape")


def parse_file(raw: bytes, f: File, point: int = POINT) -> list[dict]:
    """ファイル（圧縮のまま）→ 行（{"started_at", "open", "high", "low", "close"}。値は円の float・昇順。出来高 0 の
    行は捨てる）。形が違えば shape"""
    if not raw:
        return []  # 値の無い日（0 バイト）
    limit = f.max_rows * ROW_BYTES
    dec = lzma.LZMADecompressor(format=lzma.FORMAT_ALONE, memlimit=LZMA_MEMORY)
    try:
        data = dec.decompress(raw, max_length=limit + 1)
    except (lzma.LZMAError, EOFError, MemoryError):
        raise _shape() from None
    if len(data) > limit or not dec.eof or dec.unused_data or len(data) % ROW_BYTES:
        raise _shape()
    span = int(f.length.total_seconds())
    lo_px, hi_px = PRICE_RANGE
    out, prev = [], None
    for sec, o, c, low, h, vol in _ROW.iter_unpack(data):
        if (prev is not None and sec <= prev) or sec % f.row_seconds or not 0 <= sec < span:
            raise _shape()
        prev = sec
        if not math.isfinite(vol) or vol < 0:
            raise _shape()
        if vol == 0:
            continue  # 値の無い分の埋め草
        if not (0 < low <= min(o, c) and max(o, c) <= h):
            raise _shape()
        px = [x / point for x in (o, h, low, c)]
        if not all(lo_px <= x < hi_px for x in px):
            raise _shape()
        out.append({"started_at": f.begin + timedelta(seconds=sec), "open": px[0], "high": px[1], "low": px[2],
                    "close": px[3]})
    return out


def to_hours(rows: list[dict]) -> list[dict]:
    """1 分足（昇順）→ UTC の時の頭で束ねた 1 時間足（始 = 最初・終 = 最後・高 = 最大・安 = 最小）"""
    out: list[dict] = []
    for r in rows:
        t = r["started_at"].replace(minute=0, second=0, microsecond=0)
        if out and out[-1]["started_at"] == t:
            b = out[-1]
            b["high"], b["low"], b["close"] = max(b["high"], r["high"]), min(b["low"], r["low"]), r["close"]
        else:
            out.append({"started_at": t, "open": r["open"], "high": r["high"], "low": r["low"], "close": r["close"]})
    return out


class FileCache:
    """圧縮のままのファイル（パス → バイト）。合計 limit バイトを超えたら古い順に落とす（スレッド安全）"""

    def __init__(self, limit: int = CACHE_BYTES):
        self.limit = limit
        self._items: OrderedDict[str, bytes] = OrderedDict()
        self._size = 0
        self._lock = threading.Lock()

    def get(self, path: str) -> bytes | None:
        with self._lock:
            raw = self._items.get(path)
            if raw is not None:
                self._items.move_to_end(path)
            return raw

    def put(self, path: str, raw: bytes):
        with self._lock:
            old = self._items.pop(path, None)
            if old is not None:
                self._size -= len(old)
            if len(raw) > self.limit:
                return
            self._items[path] = raw
            self._size += len(raw)
            while self._size > self.limit:
                _, dropped = self._items.popitem(last=False)
                self._size -= len(dropped)

    def __len__(self) -> int:
        return len(self._items)


class DailyBudget:
    """プロセスの記憶で数える UTC の 1 日の上限（ファイル数・バイト数の上界）。日が替われば 0 から"""

    def __init__(self, clock: Callable[[], datetime], files: int = DAILY_FILES, nbytes: int = DAILY_BYTES):
        self.clock = clock
        self.files_limit, self.bytes_limit = files, nbytes
        self._day: date | None = None
        self.files = self.bytes = 0
        self._lock = threading.Lock()

    def _roll(self):
        today = self.clock().astimezone(UTC).date()
        if today != self._day:
            self._day, self.files, self.bytes = today, 0, 0

    def reserve(self, files: int, nbytes: int) -> bool:
        with self._lock:
            self._roll()
            if self.files + files > self.files_limit or self.bytes + nbytes > self.bytes_limit:
                return False
            self.files += files
            self.bytes += nbytes
            return True

    def release(self, files: int, nbytes: int):
        with self._lock:
            self._roll()
            self.files = max(0, self.files - files)
            self.bytes = max(0, self.bytes - nbytes)


_SLOTS = threading.BoundedSemaphore(MAX_RUNNING)  # プロセス共通
_BUDGET = DailyBudget(lambda: datetime.now(UTC))
_CACHE = FileCache()


def url_of(path: str) -> str:
    if not _PATH_RE.fullmatch(path):  # 作り方の誤りの守り（パーセント符号化の要らない文字だけ）
        raise ValueError("ファイルのパスの形が違う")
    return f"https://{HOST}/{path}"


class DukascopyFetcher:
    """IndexBarsService の取得元（tf → 足の長さ・直近の本数（無制限）・足を読む）"""

    available_bars = None

    def __init__(self, credentials: AwsCredentials | None, open_fn: http_out.OpenFn | None = None,
                 clock: Callable[[], datetime] | None = None, monotonic: Callable[[], float] = time.monotonic, *,
                 slots: threading.BoundedSemaphore | None = None, budget: DailyBudget | None = None,
                 cache: FileCache | None = None, total_timeout: float = TOTAL_TIMEOUT, point: int = POINT):
        self.credentials = credentials
        self.open_fn = open_fn or http_out.default_open
        self.clock = clock or (lambda: datetime.now(UTC))
        self.monotonic = monotonic
        self.slots = slots or _SLOTS
        self.budget = budget or _BUDGET
        self.cache = cache if cache is not None else _CACHE
        self.total_timeout = total_timeout
        self.point = point

    def __repr__(self) -> str:
        return "DukascopyFetcher()"

    def step_seconds(self, tf: str) -> int:
        return STEP_SECONDS[tf]

    def _receive(self, files: list[File]) -> list[bytes | None]:
        if self.credentials is None:
            raise http_out.OutboundError("denied")
        amz_date = self.clock().astimezone(UTC).strftime("%Y%m%dT%H%M%SZ")
        items = []
        for f in files:
            url = url_of(f.path)
            items.append((url, sign_get(self.credentials, HOST, "/" + f.path, REGION, amz_date,
                                        {"x-amz-request-payer": "requester"})))
        return http_out.get_many(self.open_fn, items, send_timeout=SEND_TIMEOUT, total_timeout=self.total_timeout,
                                 max_bytes=FILE_MAX_BYTES, slots=self.slots, monotonic=self.monotonic,
                                 missing=frozenset({404}), status_reasons={400: "denied", 403: "denied"})

    def fetch(self, tf: str, start: datetime, end: datetime, cal=None) -> list[dict]:
        """[start, end)（aware）の足（started_at の昇順）。cal = 取引カレンダー（立会の窓に重なる日だけ頼む）。
        失敗は http_out.OutboundError"""
        now = self.clock()
        non_trading = atm_iv.non_trading_days(cal) if cal is not None else frozenset()
        files = plan(tf, start, end, now, non_trading)
        if len(files) > MAX_FILES or len(files) * FILE_MAX_BYTES > MAX_BYTES:
            raise http_out.OutboundError("too_wide")
        raws: dict[str, bytes | None] = {}
        need = []
        for f in files:
            hit = self.cache.get(f.path)
            if hit is not None:
                raws[f.path] = hit
            else:
                need.append(f)
        if need:
            n, nbytes = len(need), len(need) * FILE_MAX_BYTES
            if not self.budget.reserve(n, nbytes):
                raise http_out.OutboundError("budget")
            try:
                got = self._receive(need)
            except http_out.OutboundError as e:
                if e.reason == "busy" and e.sent is not None:  # 送っていない分だけ戻す（ほかの失敗は多めに数える側）
                    unsent = n - e.sent
                    self.budget.release(unsent, unsent * FILE_MAX_BYTES)
                raise
            raws.update((f.path, raw) for f, raw in zip(need, got, strict=True))
        parsed = {f.path: parse_file(raw, f, self.point) for f in files if (raw := raws[f.path]) is not None}
        for f in need:  # 全部の形を確かめた後に置く（1 本でも形の誤りがあれば 1 つも置かない）
            raw = raws[f.path]
            if raw is not None and self._settled(f, now):
                self.cache.put(f.path, raw)
        out: list[dict] = []
        for f in files:
            rows = parsed.get(f.path)
            if rows is None:
                continue  # 404 の穴
            out.extend(rows if f.row_seconds == 3600 or tf == "1m" else to_hours(rows))
        out.sort(key=lambda b: b["started_at"])
        return [b for b in out if start <= b["started_at"] < end]

    @staticmethod
    def _settled(f: File, now: datetime) -> bool:
        if f.row_seconds == 3600:
            return month_ready(f.begin.year, f.begin.month, now)
        return day_ready(f.begin.date(), now)
