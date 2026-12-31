"""AWS Signature Version 4 の Authorization ヘッダ（S3 の GET だけ。#450・docs/adr-0016-index-bars-public-sources.md
決定 7）。標準ライブラリ（hmac・hashlib・urllib.parse）だけ。通信・時計を持たない純関数（amz_date は呼ぶ側が渡す）。

- 本文の無い GET だけ: x-amz-content-sha256 = 空の本文の SHA-256。クエリ文字列は空
- 署名するヘッダ: host・x-amz-content-sha256・x-amz-date・呼ぶ側の追加（S3 の Requester Pays の
  x-amz-request-payer など）・あれば x-amz-security-token（一時的な資格情報）。ヘッダ名は小文字・値は前後の空白を
  落とし・名前の順に並べる
- 資格情報（AwsCredentials）は repr に値を出さない。ログ・例外の文に入れない
"""

import hashlib
import hmac
import urllib.parse
from dataclasses import dataclass, field

ALGORITHM = "AWS4-HMAC-SHA256"
EMPTY_SHA256 = hashlib.sha256(b"").hexdigest()


@dataclass(frozen=True)
class AwsCredentials:
    """環境変数 AWS_ACCESS_KEY_ID・AWS_SECRET_ACCESS_KEY・AWS_SESSION_TOKEN（任意）の値。repr に値を出さない"""

    access_key_id: str = field(repr=False)
    secret_access_key: str = field(repr=False)
    session_token: str | None = field(default=None, repr=False)


def _hmac(key: bytes, msg: str) -> bytes:
    return hmac.new(key, msg.encode(), hashlib.sha256).digest()


def canonical_request(method: str, path: str, query: str, headers: dict[str, str],
                      payload_hash: str) -> tuple[str, str]:
    """(正規の要求, SignedHeaders)。path は頭に / のあるパス（S3 は 1 回だけ符号化）"""
    items = sorted((k.lower(), " ".join(v.strip().split())) for k, v in headers.items())
    signed = ";".join(k for k, _ in items)
    lines = [method, urllib.parse.quote(path, safe="/-_.~"), query,
             "".join(f"{k}:{v}\n" for k, v in items), signed, payload_hash]
    return "\n".join(lines), signed


def scope(day: str, region: str, service: str) -> str:
    return f"{day}/{region}/{service}/aws4_request"


def string_to_sign(amz_date: str, credential_scope: str, canonical: str) -> str:
    return "\n".join([ALGORITHM, amz_date, credential_scope, hashlib.sha256(canonical.encode()).hexdigest()])


def signature(secret: str, day: str, region: str, service: str, to_sign: str) -> str:
    k = _hmac(("AWS4" + secret).encode(), day)
    k = _hmac(k, region)
    k = _hmac(k, service)
    k = _hmac(k, "aws4_request")
    return hmac.new(k, to_sign.encode(), hashlib.sha256).hexdigest()


def sign_get(creds: AwsCredentials, host: str, path: str, region: str, amz_date: str,
             extra: dict[str, str] | None = None, service: str = "s3") -> dict[str, str]:
    """本文の無い GET の署名したヘッダ（host を除く。host は urllib が URL から付ける）。amz_date = %Y%m%dT%H%M%SZ"""
    headers = {"host": host, "x-amz-content-sha256": EMPTY_SHA256, "x-amz-date": amz_date}
    for k, v in (extra or {}).items():
        headers[k.lower()] = v
    if creds.session_token:
        headers["x-amz-security-token"] = creds.session_token
    canonical, signed = canonical_request("GET", path, "", headers, EMPTY_SHA256)
    day = amz_date[:8]
    cred_scope = scope(day, region, service)
    sig = signature(creds.secret_access_key, day, region, service, string_to_sign(amz_date, cred_scope, canonical))
    out = {k: v for k, v in headers.items() if k != "host"}
    out["authorization"] = (f"{ALGORITHM} Credential={creds.access_key_id}/{cred_scope},"
                            f"SignedHeaders={signed},Signature={sig}")
    return out
