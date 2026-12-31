"""外への通信の作法（http_out.py。#449・ADR-0016 決定 6）。外へはつながない: 転送・プロキシの確かめは 127.0.0.1 の
使い捨ての http.server（このテストの中のスレッド）、ほかは偽の送信。"""

import http.client
import http.server
import socket
import ssl
import threading
import urllib.error
import urllib.request

import pytest
from support import Clock, FakeResponse, jst

from simulator_api import http_out


class _Handler(http.server.BaseHTTPRequestHandler):
    hits: list[str] = []
    headers_seen: list[dict] = []

    def do_POST(self):  # noqa: N802
        type(self).hits.append(self.path)
        n = int(self.headers.get("Content-Length") or 0)
        self.rfile.read(n)
        if self.path == "/redirect":
            self.send_response(302)
            self.send_header("Location", f"http://127.0.0.1:{self.server.server_port}/target")
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        body = b'{"ok":true}'
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):  # noqa: N802  get_many（#450）
        type(self).hits.append(self.path)
        type(self).headers_seen.append(dict(self.headers.items()))
        if self.path == "/redirect":
            self.send_response(302)
            self.send_header("Location", f"http://127.0.0.1:{self.server.server_port}/target")
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        code = {"/missing": 404, "/denied": 403, "/bad": 400, "/error": 500}.get(self.path, 200)
        body = b"" if code != 200 else self.path.encode()
        self.send_response(code)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):  # テストの出力を汚さない
        pass


@pytest.fixture
def server():
    _Handler.hits = []
    _Handler.headers_seen = []
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), _Handler)
    th = threading.Thread(target=srv.serve_forever, daemon=True)
    th.start()
    yield srv
    srv.shutdown()
    srv.server_close()


def closed_port() -> int:
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    port = s.getsockname()[1]
    s.close()
    return port


def post(url: str):
    return urllib.request.Request(url, data=b"{}", method="POST", headers={"Content-Type": "application/json"})


def test_redirect_is_not_followed(server):
    url = f"http://127.0.0.1:{server.server_port}/redirect"
    with pytest.raises(urllib.error.HTTPError) as e:
        http_out.default_open(post(url), 2)
    assert e.value.code == 302
    assert _Handler.hits == ["/redirect"]  # 転送先に要求が来ない
    assert http_out.reason_of(e.value) == "status"


def test_environment_proxy_is_not_used(server, monkeypatch):
    dead = f"http://127.0.0.1:{closed_port()}"
    for k in ("HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy"):
        monkeypatch.setenv(k, dead)
    for k in ("NO_PROXY", "no_proxy"):
        monkeypatch.delenv(k, raising=False)
    url = f"http://127.0.0.1:{server.server_port}/ok"
    # 対照: 既定の opener は環境のプロキシ（閉じたポート）へ行って失敗する（上の設定が効いている）
    with pytest.raises(urllib.error.URLError):
        urllib.request.build_opener().open(post(url), timeout=2)
    # この環境で作り直した opener も、作ってある opener も、プロキシを使わずに 127.0.0.1 に届く
    for opener in (http_out._make_opener(), http_out._OPENER):
        with opener.open(post(url), timeout=2) as res:
            assert res.status == 200
    assert _Handler.hits == ["/ok", "/ok"]


def test_user_agent_and_post_json_through_local_server(server):
    url = f"http://127.0.0.1:{server.server_port}/ok"
    got = http_out.post_json(http_out.default_open, url, b"{}", send_timeout=2, total_timeout=5, max_bytes=1024,
                             slots=threading.BoundedSemaphore(1))
    assert got == b'{"ok":true}'
    assert http_out.USER_AGENT == "option-simulator"


# ---- 偽の送信での作法 ----

def fake(status=200, body=b"[]", on_read=None, seen=None):
    def open_fn(req, timeout):
        if seen is not None:
            seen.append((req, timeout))
        return FakeResponse(status, body, on_read)
    return open_fn


def call(open_fn, **kw):
    args = {"send_timeout": 5, "total_timeout": 10, "max_bytes": 2 * 1024 * 1024,
            "slots": threading.BoundedSemaphore(4)}
    args.update(kw)
    return http_out.post_json(open_fn, "https://example.invalid/info", b'{"a":1}', **args)


def test_headers_and_timeout_passed():
    seen = []
    assert call(fake(seen=seen)) == b"[]"
    req, timeout = seen[0]
    assert req.get_method() == "POST" and req.data == b'{"a":1}'
    assert req.get_header("User-agent") == "option-simulator"
    assert req.get_header("Content-type") == "application/json"
    assert timeout == 5  # 1 回の受け取りの締め切り（全体の残りの方が長い）


def test_too_large():
    limit = 2 * 1024 * 1024
    assert len(call(fake(body=b"x" * limit))) == limit
    with pytest.raises(http_out.OutboundError) as e:
        call(fake(body=b"x" * (limit + 1)))
    assert e.value.reason == "too_large"


@pytest.mark.parametrize("status", [201, 204, 302, 429, 500])
def test_non_200_is_status(status):
    with pytest.raises(http_out.OutboundError) as e:
        call(fake(status=status))
    assert e.value.reason == "status"


def test_slow_body_is_cut_by_the_overall_deadline():
    clock = Clock(jst(2026, 11, 20, 10))
    # 1 回読むごとに 3 秒進む応答: 全体 10 秒の締め切りで見切る（大きさの上限の前に）
    with pytest.raises(http_out.OutboundError) as e:
        call(fake(body=b"x" * 100_000, on_read=lambda: clock.advance(3)), monotonic=clock.monotonic)
    assert e.value.reason == "timeout"


def test_blocked_receive_is_cut_and_slot_returned():
    gate = threading.Event()
    slots = threading.BoundedSemaphore(1)

    def stuck(req, timeout):
        gate.wait(5)
        return FakeResponse(200, b"[]")

    with pytest.raises(http_out.OutboundError) as e:
        call(stuck, total_timeout=0.2, slots=slots)
    assert e.value.reason == "timeout"
    # 見切ったスレッドは枠を持ったまま = 次は待たずに busy（送らない）
    seen = []
    with pytest.raises(http_out.OutboundError) as e:
        call(fake(seen=seen), slots=slots)
    assert e.value.reason == "busy" and seen == []
    gate.set()  # 受け取りが終わると枠が返る
    for _ in range(50):
        if slots.acquire(timeout=0.1):
            slots.release()
            break
    assert call(fake(), slots=slots) == b"[]"


def test_busy_without_sending():
    slots = threading.BoundedSemaphore(1)
    slots.acquire()
    seen = []
    with pytest.raises(http_out.OutboundError) as e:
        call(fake(seen=seen), slots=slots)
    assert e.value.reason == "busy" and seen == []


def test_thread_start_failure_is_busy_and_releases_slot(monkeypatch):
    slots = threading.BoundedSemaphore(1)

    def boom(self):
        raise RuntimeError("can't start new thread")

    monkeypatch.setattr(threading.Thread, "start", boom)
    with pytest.raises(http_out.OutboundError) as e:
        call(fake(), slots=slots)
    assert e.value.reason == "busy"
    assert slots.acquire(blocking=False)  # 枠は返っている


@pytest.mark.parametrize("exc,reason", [
    (urllib.error.HTTPError("https://example.invalid", 302, "Found", {}, None), "status"),
    (urllib.error.HTTPError("https://example.invalid", 429, "Too Many", {}, None), "status"),
    (TimeoutError("timed out"), "timeout"),
    (urllib.error.URLError(TimeoutError("timed out")), "timeout"),
    (urllib.error.URLError(ConnectionRefusedError(111, "refused")), "unreachable"),
    (urllib.error.URLError(socket.gaierror(-2, "Name or service not known")), "unreachable"),
    (ssl.SSLError("bad cert"), "unreachable"),
    (http.client.RemoteDisconnected("closed"), "unreachable"),
    (ConnectionResetError(104, "reset"), "unreachable"),
])
def test_exceptions_map_to_reasons(exc, reason):
    assert http_out.reason_of(exc) == reason

    def raising(req, timeout):
        raise exc

    with pytest.raises(http_out.OutboundError) as e:
        call(raising)
    assert e.value.reason == reason
    assert e.value.args == (reason,)  # 例外の文言・URL を運ばない
    assert e.value.__suppress_context__


def test_other_exceptions_propagate():
    def bug(req, timeout):
        raise KeyError("x")

    assert http_out.reason_of(KeyError("x")) is None
    with pytest.raises(KeyError):
        call(bug)


def test_http_error_response_is_closed():
    # 3xx・4xx・5xx の HTTPError の応答（ソケット）は理由の符号に変えるときに閉じる（レビュー指摘 1）
    import io

    closed = []

    class Body(io.BytesIO):
        def close(self):
            closed.append(True)
            super().close()

    def raising(req, timeout):
        raise urllib.error.HTTPError("https://example.invalid", 429, "Too Many", {}, Body(b"slow down"))

    with pytest.raises(http_out.OutboundError) as e:
        call(raising)
    assert e.value.reason == "status" and closed


# ---- 複数の GET（get_many。#450） ----

def many(open_fn, urls, **kw):
    args = {"send_timeout": 5, "total_timeout": 10, "max_bytes": 1024, "slots": threading.BoundedSemaphore(8),
            "status_reasons": {400: "denied", 403: "denied"}}
    args.update(kw)
    return http_out.get_many(open_fn, [(u, {"x-test": "1"}) for u in urls], **args)


def test_denied_is_a_reason():
    assert "denied" in http_out.REASONS


def test_get_many_through_local_server(server):
    base = f"http://127.0.0.1:{server.server_port}"
    got = many(http_out.default_open, [f"{base}/a", f"{base}/missing", f"{base}/b"])
    assert got == [b"/a", None, b"/b"]  # 順は items と同じ・404 は None
    assert sorted(_Handler.hits) == ["/a", "/b", "/missing"]
    for h in _Handler.headers_seen:
        assert h["User-Agent"] == "option-simulator" and h["X-Test"] == "1"


@pytest.mark.parametrize("path,reason", [("/denied", "denied"), ("/bad", "denied"), ("/error", "status"),
                                         ("/redirect", "status")])
def test_get_many_status_through_local_server(server, path, reason):
    base = f"http://127.0.0.1:{server.server_port}"
    with pytest.raises(http_out.OutboundError) as e:
        many(http_out.default_open, [f"{base}{path}"])
    assert e.value.reason == reason
    assert _Handler.hits == [path]  # 転送先に要求が来ない


def test_get_many_ignores_environment_proxy(server, monkeypatch):
    dead = f"http://127.0.0.1:{closed_port()}"
    for k in ("HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy"):
        monkeypatch.setenv(k, dead)
    for k in ("NO_PROXY", "no_proxy"):
        monkeypatch.delenv(k, raising=False)
    base = f"http://127.0.0.1:{server.server_port}"
    opener = http_out._make_opener()  # この環境で作り直した opener も
    assert many(lambda req, timeout: opener.open(req, timeout=timeout), [f"{base}/a"]) == [b"/a"]
    assert many(http_out.default_open, [f"{base}/a"]) == [b"/a"]


def fake_get(statuses=None, body=b"ok", seen=None, on_read=None):
    statuses = statuses or {}

    def open_fn(req, timeout):
        if seen is not None:
            seen.append((req, timeout))
        return FakeResponse(statuses.get(req.full_url, 200), body, on_read)
    return open_fn


def test_get_many_fake_request_shape():
    seen = []
    assert many(fake_get(seen=seen), ["https://example.invalid/x"]) == [b"ok"]
    req, timeout = seen[0]
    assert req.get_method() == "GET" and req.data is None and timeout == 5
    assert req.get_header("User-agent") == "option-simulator" and req.get_header("X-test") == "1"
    assert many(fake_get(), []) == []


@pytest.mark.parametrize("status,reason", [(403, "denied"), (400, "denied"), (500, "status"), (302, "status"),
                                           (206, "status")])
def test_get_many_fake_status(status, reason):
    with pytest.raises(http_out.OutboundError) as e:
        many(fake_get({"https://example.invalid/b": status}), ["https://example.invalid/a",
                                                               "https://example.invalid/b"])
    assert e.value.reason == reason


def test_get_many_missing_is_none_without_reading():
    reads = []
    got = many(fake_get({"https://example.invalid/b": 404}, on_read=lambda: reads.append(1)),
               ["https://example.invalid/a", "https://example.invalid/b"])
    assert got == [b"ok", None]
    assert len(reads) == 2  # a の本文だけ（read1 2 回 = 本文 + 終わり）。404 は読まない


def test_get_many_http_error_codes_map_like_status():
    def raising(code):
        def open_fn(req, timeout):
            raise urllib.error.HTTPError(req.full_url, code, "x", {}, None)
        return open_fn

    assert many(raising(404), ["https://example.invalid/a"]) == [None]
    for code, reason in ((403, "denied"), (400, "denied"), (500, "status"), (302, "status")):
        with pytest.raises(http_out.OutboundError) as e:
            many(raising(code), ["https://example.invalid/a"])
        assert e.value.reason == reason and e.value.args == (reason,)


def test_get_many_too_large():
    assert many(fake_get(body=b"x" * 1024), ["https://example.invalid/a"]) == [b"x" * 1024]
    with pytest.raises(http_out.OutboundError) as e:
        many(fake_get(body=b"x" * 1025), ["https://example.invalid/a"])
    assert e.value.reason == "too_large"


@pytest.mark.parametrize("exc,reason", [
    (TimeoutError("timed out"), "timeout"),
    (urllib.error.URLError(ConnectionRefusedError(111, "refused")), "unreachable"),
])
def test_get_many_exceptions(exc, reason):
    def raising(req, timeout):
        raise exc

    with pytest.raises(http_out.OutboundError) as e:
        many(raising, ["https://example.invalid/a"])
    assert e.value.reason == reason and e.value.args == (reason,)


def test_get_many_busy_when_no_slot():
    slots = threading.BoundedSemaphore(8)
    for _ in range(8):
        slots.acquire()
    seen = []
    with pytest.raises(http_out.OutboundError) as e:
        many(fake_get(seen=seen), ["https://example.invalid/a"] * 3, slots=slots)
    assert e.value.reason == "busy" and seen == []


def test_get_many_waits_for_free_slots_in_turn():
    slots = threading.BoundedSemaphore(8)
    for _ in range(6):
        slots.acquire()  # 他の要求が 6 つ持っている = 空きは 2
    gate = threading.Event()
    lock = threading.Lock()
    running, peak, calls = [0], [0], []

    def gated(req, timeout):
        with lock:
            calls.append(req.full_url)
            running[0] += 1
            peak[0] = max(peak[0], running[0])
        gate.wait(5)
        with lock:
            running[0] -= 1
        return FakeResponse(200, req.full_url.encode())

    def open_gate():
        for _ in range(100):
            with lock:
                if len(calls) >= 2:
                    break
            threading.Event().wait(0.01)
        threading.Event().wait(0.1)
        with lock:
            assert len(calls) == 2  # 空いた 2 本だけ送って、残りは待っている
        gate.set()

    opener = threading.Thread(target=open_gate)
    opener.start()
    urls = [f"https://example.invalid/{i}" for i in range(7)]
    got = many(gated, urls, slots=slots)
    opener.join()
    assert got == [u.encode() for u in urls]
    assert peak[0] <= 2 and len(calls) == 7


def test_get_many_overall_deadline():
    clock = Clock(jst(2026, 11, 20, 10))
    with pytest.raises(http_out.OutboundError) as e:
        many(fake_get(body=b"x" * 900, on_read=lambda: clock.advance(6)), ["https://example.invalid/a"] * 3,
             monotonic=clock.monotonic, max_bytes=100_000)
    assert e.value.reason == "timeout"


def test_get_many_blocked_receive_is_cut():
    gate = threading.Event()

    def stuck(req, timeout):
        gate.wait(5)
        return FakeResponse(200, b"x")

    with pytest.raises(http_out.OutboundError) as e:
        many(stuck, ["https://example.invalid/a"], total_timeout=0.2)
    assert e.value.reason == "timeout"
    gate.set()


def test_get_many_stops_starting_after_a_failure():
    seen = []
    slots = threading.BoundedSemaphore(1)  # 1 本ずつ = 1 本目の失敗を見てから 2 本目を始めるか決める
    with pytest.raises(http_out.OutboundError) as e:
        many(fake_get({"https://example.invalid/0": 500}, seen=seen),
             [f"https://example.invalid/{i}" for i in range(5)], slots=slots)
    assert e.value.reason == "status"
    # 枠 1 つ: 1 本目の失敗は枠を返す前に届くので、枠を取った後にそれを見て 2 本目を始めない（レビュー指摘 1）
    assert len(seen) == 1


def test_get_many_failure_while_waiting_for_a_slot_stops_next():
    """2 本目の枠を待つ間に 1 本目が失敗して枠を返しても、次の GET を送らない（レビュー指摘 1）"""
    gate = threading.Event()
    seen = []
    slots = threading.BoundedSemaphore(1)

    def slow_fail(req, timeout):
        seen.append(req.full_url)
        gate.wait(5)
        return FakeResponse(500, b"")

    timer = threading.Timer(0.2, gate.set)  # 本体が 2 本目の枠を待ち始めてから 1 本目を失敗させる
    timer.start()
    with pytest.raises(http_out.OutboundError) as e:
        many(slow_fail, [f"https://example.invalid/{i}" for i in range(4)], slots=slots)
    timer.join()
    assert e.value.reason == "status"
    assert seen == ["https://example.invalid/0"]
    assert slots.acquire(blocking=False)  # 待って取った枠も返っている


def test_get_many_busy_reports_started_count(monkeypatch):
    """スレッドを作れないときの busy は、それまでに始めた本数を sent で返す（最初の枠が取れない busy は 0）"""
    slots = threading.BoundedSemaphore(8)
    real_start = threading.Thread.start
    count = [0]

    def flaky(self):
        count[0] += 1
        if count[0] == 3:
            raise RuntimeError("can't start new thread")
        real_start(self)

    monkeypatch.setattr(threading.Thread, "start", flaky)
    with pytest.raises(http_out.OutboundError) as e:
        many(fake_get(), [f"https://example.invalid/{i}" for i in range(5)], slots=slots)
    assert e.value.reason == "busy" and e.value.sent == 2 and e.value.args == ("busy",)
    monkeypatch.setattr(threading.Thread, "start", real_start)
    full = threading.BoundedSemaphore(1)
    full.acquire()
    with pytest.raises(http_out.OutboundError) as e:
        many(fake_get(), ["https://example.invalid/a"], slots=full)
    assert e.value.reason == "busy" and e.value.sent == 0
