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

    def log_message(self, *args):  # テストの出力を汚さない
        pass


@pytest.fixture
def server():
    _Handler.hits = []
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
