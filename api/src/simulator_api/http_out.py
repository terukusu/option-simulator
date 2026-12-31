"""外への通信の作法（公開の取得元。#449・docs/adr-0016-index-bars-public-sources.md 決定 6）。標準ライブラリだけ。
取得元の名前を持たない（Hyperliquid・Dukascopy で共用）。

- 転送（3xx）を追わない（_NoRedirect。3xx は HTTPError = status）・環境のプロキシを使わない（ProxyHandler({})。
  HTTP_PROXY・HTTPS_PROXY などを読まない）・TLS の検証は既定のまま
- 締め切り: 受け取りは別のスレッド（within）で、全体の締め切りを過ぎたら待たずに timeout。1 回の受け取りの締め切りは
  呼ぶ側が open の timeout に渡す。少しずつ届く応答も read_limited が締め切りを毎回見る
- 名前解決（getaddrinfo）は socket の timeout の外: 呼び手は全体の締め切りで見切る（503 timeout）が、見切ったスレッドは
  OS の resolver の締め切り（ふつう数秒〜数十秒）まで残り、その間は枠を持ち続ける（枠が埋まれば busy）。資源は枠の上限
  （Hyperliquid 4・Dukascopy 8）で抑える。Dukascopy（#450）も同じこの部品を使う（作法・この性質は共通）
- 同時の数: 受け取りのスレッドは枠（BoundedSemaphore。取得元ごとにプロセスで 1 つ）を取ってから始め、取れなければ
  待たずに  busy（見切ったスレッドが残る分を抑える）
- 応答の大きさの上限: read_limited（超えたら too_large）
- 失敗は OutboundError(理由)。理由は unreachable・status・timeout・too_large・shape・busy・denied（呼ぶ側が
  service.Unavailable("<取得元>_<理由>") にする）。URL・本文・応答・例外の文言は持たない・出さない
- post_json（Hyperliquid）: 1 回の POST。get_many（Dukascopy。#450）: 複数の GET を枠の空いている数まで並べて送る。
  始めに枠が 1 つも取れなければ送らずに busy、2 本目からは全体の締め切りの中で枠が空くのを順に待つ。状態ごとに
  「無い」（missing。既定 404 → None）・理由（status_reasons。例 403 → denied）・それ以外 status
- 自動の再試行をしない
"""

import http.client
import queue
import threading
import time
import urllib.error
import urllib.request
from collections.abc import Callable, Mapping, Sequence

USER_AGENT = "option-simulator"  # 個人の値を入れない
_CHUNK = 64 * 1024

REASONS = ("unreachable", "status", "timeout", "too_large", "shape", "busy", "denied")


class OutboundError(Exception):
    """外への通信の失敗。引数は理由の符号だけ。sent: get_many の busy のときだけ、それまでに始めた GET の本数
    （呼ぶ側が送っていない分の予約を戻す。ほかは None）"""

    def __init__(self, reason: str, sent: int | None = None):
        super().__init__(reason)
        self.reason = reason
        self.sent = sent


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """3xx を追わない（None を返すと HTTPDefaultErrorHandler が HTTPError にする）"""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def _make_opener() -> urllib.request.OpenerDirector:
    """環境のプロキシを読まない（ProxyHandler({}) が既定の ProxyHandler を置き換える）・転送を追わない"""
    return urllib.request.build_opener(urllib.request.ProxyHandler({}), _NoRedirect())


_OPENER = _make_opener()

OpenFn = Callable[[urllib.request.Request, float], object]


def default_open(req: urllib.request.Request, timeout: float):
    """本番の送信（opener.open と同じ形。テストは同じ形の偽物に差し替える）"""
    return _OPENER.open(req, timeout=timeout)


def reason_of(e: BaseException) -> str | None:
    """例外 → 理由の符号（通信の失敗でなければ None = 呼ぶ側がそのまま投げる）"""
    if isinstance(e, OutboundError):
        return e.reason
    if isinstance(e, urllib.error.HTTPError):  # URLError の子。3xx・4xx・5xx
        return "status"
    if isinstance(e, TimeoutError):
        return "timeout"
    if isinstance(e, urllib.error.URLError):
        return "timeout" if isinstance(e.reason, TimeoutError) else "unreachable"
    if isinstance(e, (http.client.HTTPException, OSError)):  # 接続・TLS・途中で切れた応答
        return "unreachable"
    return None


def read_limited(res, max_bytes: int, deadline: float, monotonic: Callable[[], float]) -> bytes:
    """応答の本文を少しずつ読む。max_bytes を超えたら too_large、締め切り（monotonic の値）を過ぎたら timeout"""
    chunks, total = [], 0
    while True:
        if monotonic() >= deadline:
            raise OutboundError("timeout")
        chunk = res.read1(_CHUNK)
        if not chunk:
            return b"".join(chunks)
        total += len(chunk)
        if total > max_bytes:
            raise OutboundError("too_large")
        chunks.append(chunk)


def within(seconds: float, fn: Callable[[], object], slots: threading.BoundedSemaphore):
    """fn を別のスレッドで動かし、seconds 秒で見切る（スレッドは止められないので残る。枠は終わったときに返す）。
    枠が取れない・スレッドを作れないときは送らずに busy。fn の例外は通信の失敗なら OutboundError にして投げる"""
    if seconds <= 0:
        raise OutboundError("timeout")
    if not slots.acquire(blocking=False):
        raise OutboundError("busy")
    box: queue.Queue = queue.Queue(maxsize=1)

    def run():
        try:
            box.put((True, fn()))
        except BaseException as e:  # noqa: BLE001  呼ぶ側に渡す
            box.put((False, e))
        finally:
            slots.release()

    try:
        threading.Thread(target=run, name="outbound", daemon=True).start()
    except RuntimeError:
        slots.release()
        raise OutboundError("busy") from None
    try:
        ok, value = box.get(timeout=seconds)
    except queue.Empty:
        raise OutboundError("timeout") from None
    if ok:
        return value
    if isinstance(value, urllib.error.HTTPError):
        value.close()  # 3xx・4xx・5xx の応答（ソケット）を GC を待たずに閉じる
    reason = reason_of(value)
    if reason is None:
        raise value
    raise OutboundError(reason) from None


def post_json(open_fn: OpenFn, url: str, body: bytes, *, send_timeout: float, total_timeout: float,
              max_bytes: int, slots: threading.BoundedSemaphore,
              monotonic: Callable[[], float] = time.monotonic) -> bytes:
    """JSON の本文を 1 回だけ POST して、200 の応答の本文を返す（上の作法をすべて通す）"""
    deadline = monotonic() + total_timeout

    def receive() -> bytes:
        remaining = deadline - monotonic()
        if remaining <= 0:
            raise OutboundError("timeout")
        req = urllib.request.Request(url, data=body, method="POST",
                                     headers={"Content-Type": "application/json", "User-Agent": USER_AGENT})
        with open_fn(req, min(send_timeout, remaining)) as res:
            if getattr(res, "status", None) != 200:
                raise OutboundError("status")
            return read_limited(res, max_bytes, deadline, monotonic)

    return within(deadline - monotonic(), receive, slots)


def _raise_failure(value: BaseException):
    """受け取りのスレッドの例外 → 通信の失敗なら OutboundError(理由)、そうでなければそのまま"""
    if isinstance(value, urllib.error.HTTPError):
        value.close()
    reason = reason_of(value)
    if reason is None:
        raise value
    raise OutboundError(reason) from None


def get_many(open_fn: OpenFn, items: Sequence[tuple[str, Mapping[str, str]]], *, send_timeout: float,
             total_timeout: float, max_bytes: int, slots: threading.BoundedSemaphore,
             monotonic: Callable[[], float] = time.monotonic, missing: frozenset[int] = frozenset({404}),
             status_reasons: Mapping[int, str] | None = None) -> list[bytes | None]:
    """items = (URL, 追加のヘッダ) の GET（本文なし）を並べて送り、items と同じ順の本文を返す（missing の状態は None）。
    1 本でも失敗すれば OutboundError（次を始めない。始めたスレッドは残り、終わったときに枠を返す）"""
    if not items:
        return []
    deadline = monotonic() + total_timeout
    reasons = dict(status_reasons or {})

    def by_status(status) -> None:
        if status in missing:
            return None
        raise OutboundError(reasons.get(status, "status"))

    def receive(url: str, headers: Mapping[str, str]) -> bytes | None:
        remaining = deadline - monotonic()
        if remaining <= 0:
            raise OutboundError("timeout")
        req = urllib.request.Request(url, method="GET", headers={**headers, "User-Agent": USER_AGENT})
        try:
            res = open_fn(req, min(send_timeout, remaining))
        except urllib.error.HTTPError as e:  # 本物の urllib は 2xx 以外を HTTPError で返す
            code = e.code
            e.close()
            return by_status(code)
        with res:
            status = getattr(res, "status", None)
            if status != 200:
                return by_status(status)
            return read_limited(res, max_bytes, deadline, monotonic)

    box: queue.Queue = queue.Queue()

    def run(i: int, url: str, headers: Mapping[str, str]):
        try:
            box.put((i, True, receive(url, headers)))
        except BaseException as e:  # noqa: BLE001  呼ぶ側に渡す
            box.put((i, False, e))
        finally:
            slots.release()

    results: list[bytes | None] = [None] * len(items)
    done = 0

    def take(block: bool):
        """届いた結果を 1 つ受け取る（失敗なら投げる）。block なら締め切りまで待つ。届いていなければ False"""
        nonlocal done
        try:
            if block:
                remaining = deadline - monotonic()
                if remaining <= 0:
                    raise OutboundError("timeout")
                i, ok, value = box.get(timeout=remaining)
            else:
                i, ok, value = box.get_nowait()
        except queue.Empty:
            if block:
                raise OutboundError("timeout") from None
            return False
        if not ok:
            _raise_failure(value)
        results[i] = value
        done += 1
        return True

    started = 0
    for i, (url, headers) in enumerate(items):
        while take(False):  # 届いた失敗を先に見る（次を始めない）
            pass
        if i == 0:
            if not slots.acquire(blocking=False):
                raise OutboundError("busy", sent=0)
        else:
            remaining = deadline - monotonic()
            if remaining <= 0 or not slots.acquire(timeout=remaining):
                raise OutboundError("timeout")
            try:  # 枠を待つ間に先のスレッドが失敗して枠を返したかもしれない: 失敗なら次を始めない
                while take(False):
                    pass
            except BaseException:
                slots.release()
                raise
        try:
            threading.Thread(target=run, args=(i, url, headers), name="outbound", daemon=True).start()
        except RuntimeError:
            slots.release()
            raise OutboundError("busy", sent=started) from None
        started += 1
    while done < started:
        take(True)
    return results
