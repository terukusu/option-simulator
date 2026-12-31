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
- 失敗は OutboundError(理由)。理由は unreachable・status・timeout・too_large・shape・busy（呼ぶ側が
  service.Unavailable("<取得元>_<理由>") にする）。URL・本文・応答・例外の文言は持たない・出さない
- 自動の再試行をしない
"""

import http.client
import queue
import threading
import time
import urllib.error
import urllib.request
from collections.abc import Callable

USER_AGENT = "option-simulator"  # 個人の値を入れない
_CHUNK = 64 * 1024

REASONS = ("unreachable", "status", "timeout", "too_large", "shape", "busy")


class OutboundError(Exception):
    """外への通信の失敗。引数は理由の符号だけ"""

    def __init__(self, reason: str):
        super().__init__(reason)
        self.reason = reason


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
