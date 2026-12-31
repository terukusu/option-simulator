"""SigV4（aws_sigv4.py。#450・ADR-0016 決定 7）。外へつながない。

出典: Amazon S3 API Reference「Signature Calculations for the Authorization Header: Transferring Payload in a Single
Chunk (AWS Signature Version 4)」の「Example: GET Object」
（https://docs.aws.amazon.com/AmazonS3/latest/API/sig-v4-header-based-auth.html）。鍵・秘密は文書の架空の値
（AKIAIOSFODNN7EXAMPLE）。下の正規の要求・署名する文字列・署名は文書の値を写したもの。
"""

import hashlib

from simulator_api import aws_sigv4 as sig

# ---- 文書の例（Example: GET Object） ----

DOC_KEY = "AKIAIOSFODNN7EXAMPLE"
DOC_SECRET = "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY"
DOC_DATE = "20130524T000000Z"
DOC_HOST = "examplebucket.s3.amazonaws.com"
DOC_CANONICAL = (
    "GET\n"
    "/test.txt\n"
    "\n"
    "host:examplebucket.s3.amazonaws.com\n"
    "range:bytes=0-9\n"
    "x-amz-content-sha256:e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855\n"
    "x-amz-date:20130524T000000Z\n"
    "\n"
    "host;range;x-amz-content-sha256;x-amz-date\n"
    "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
)
DOC_CANONICAL_SHA256 = "7344ae5b7ee6c3e7e6b0fe0640412a37625d1fbfff95c48bbb2dc43964946972"
DOC_STRING_TO_SIGN = (
    "AWS4-HMAC-SHA256\n"
    "20130524T000000Z\n"
    "20130524/us-east-1/s3/aws4_request\n"
    "7344ae5b7ee6c3e7e6b0fe0640412a37625d1fbfff95c48bbb2dc43964946972"
)
DOC_SIGNATURE = "f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41"
DOC_AUTHORIZATION = (
    "AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request,"
    "SignedHeaders=host;range;x-amz-content-sha256;x-amz-date,"
    "Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41"
)


def doc_creds(token=None) -> sig.AwsCredentials:
    return sig.AwsCredentials(DOC_KEY, DOC_SECRET, token)


def test_empty_payload_hash_is_the_document_value():
    assert sig.EMPTY_SHA256 == "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"


def test_document_example_step_by_step():
    headers = {"Host": DOC_HOST, "Range": "bytes=0-9", "x-amz-content-sha256": sig.EMPTY_SHA256,
               "x-amz-date": DOC_DATE}
    canonical, signed = sig.canonical_request("GET", "/test.txt", "", headers, sig.EMPTY_SHA256)
    assert canonical == DOC_CANONICAL
    assert signed == "host;range;x-amz-content-sha256;x-amz-date"
    assert hashlib.sha256(canonical.encode()).hexdigest() == DOC_CANONICAL_SHA256
    to_sign = sig.string_to_sign(DOC_DATE, sig.scope("20130524", "us-east-1", "s3"), canonical)
    assert to_sign == DOC_STRING_TO_SIGN
    assert sig.signature(DOC_SECRET, "20130524", "us-east-1", "s3", to_sign) == DOC_SIGNATURE


def test_document_example_through_sign_get():
    got = sig.sign_get(doc_creds(), DOC_HOST, "/test.txt", "us-east-1", DOC_DATE, {"Range": "bytes=0-9"})
    assert got == {"range": "bytes=0-9", "x-amz-content-sha256": sig.EMPTY_SHA256, "x-amz-date": DOC_DATE,
                   "authorization": DOC_AUTHORIZATION}
    assert "host" not in got  # urllib が URL から付ける


# ---- セッショントークン・Requester Pays ----

def signed_headers(auth: str) -> list[str]:
    part = next(p for p in auth.split(",") if p.startswith("SignedHeaders="))
    return part.removeprefix("SignedHeaders=").split(";")


def test_session_token_is_signed_only_when_present():
    with_token = sig.sign_get(doc_creds("FAKE-SESSION-TOKEN"), DOC_HOST, "/test.txt", "us-east-1", DOC_DATE)
    assert with_token["x-amz-security-token"] == "FAKE-SESSION-TOKEN"
    assert "x-amz-security-token" in signed_headers(with_token["authorization"])
    without = sig.sign_get(doc_creds(), DOC_HOST, "/test.txt", "us-east-1", DOC_DATE)
    assert "x-amz-security-token" not in without
    assert "x-amz-security-token" not in signed_headers(without["authorization"])
    assert with_token["authorization"] != without["authorization"]
    # 空のトークンは無いのと同じ
    assert sig.sign_get(doc_creds(""), DOC_HOST, "/test.txt", "us-east-1", DOC_DATE) == without


def test_requester_pays_header_is_signed():
    got = sig.sign_get(doc_creds(), "bucket.s3.eu-west-1.amazonaws.com", "/A/2026/00/01/x.bi5", "eu-west-1",
                       "20260102T030405Z", {"x-amz-request-payer": "requester"})
    assert got["x-amz-request-payer"] == "requester"
    assert signed_headers(got["authorization"]) == ["host", "x-amz-content-sha256", "x-amz-date",
                                                    "x-amz-request-payer"]
    assert got["authorization"].startswith(
        "AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20260102/eu-west-1/s3/aws4_request,")


def test_signature_depends_on_every_signed_input():
    base = dict(creds=doc_creds(), host=DOC_HOST, path="/test.txt", region="us-east-1", amz_date=DOC_DATE,
                extra={"x-amz-request-payer": "requester"})
    ref = sig.sign_get(**base)["authorization"]
    for k, v in (("host", "other.s3.amazonaws.com"), ("path", "/test2.txt"), ("region", "eu-west-1"),
                 ("amz_date", "20130524T000001Z"), ("extra", {"x-amz-request-payer": "owner"}),
                 ("creds", sig.AwsCredentials(DOC_KEY, DOC_SECRET + "x"))):
        assert sig.sign_get(**{**base, k: v})["authorization"] != ref, k


def test_credentials_repr_has_no_values():
    c = sig.AwsCredentials("AKIAFAKEFAKEFAKE0000", "fake/secret/value", "fake-token-value")
    text = repr(c) + str(c)
    for v in ("AKIAFAKEFAKEFAKE0000", "fake/secret/value", "fake-token-value"):
        assert v not in text
