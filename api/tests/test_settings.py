"""設定（AC-4 の上限。docs/design.md 8.3）。"""

from pathlib import Path

import pytest

from simulator_api import settings as st


def env(**kw):
    return {"GCP_PROJECT": "example-project", **kw}


def test_defaults():
    cfg = st.from_env(env())
    assert cfg.data_source == "bigquery"
    assert cfg.dataset == "optionchan_tokyo"
    assert cfg.location == "asia-northeast1"
    assert cfg.maximum_bytes_billed == 536870912
    assert cfg.static_dir is None and cfg.chain_file is None


def test_project_required():
    with pytest.raises(RuntimeError):
        st.from_env({})


@pytest.mark.parametrize("value", ["536870913", "1073741824", "0", "-1", "abc", "1e6", " 12 3"])
def test_max_bytes_billed_rejected(value):
    with pytest.raises(ValueError):
        st.from_env(env(MAX_BYTES_BILLED=value))


def test_max_bytes_billed_accepted():
    assert st.from_env(env(MAX_BYTES_BILLED="536870912")).maximum_bytes_billed == 536870912
    assert st.from_env(env(MAX_BYTES_BILLED="1048576")).maximum_bytes_billed == 1048576


@pytest.mark.parametrize("key,value", [
    ("GCP_PROJECT", "bad`project"), ("GCP_PROJECT", "a.b"), ("BQ_DATASET", "x.y"), ("BQ_DATASET", "a`b"),
    ("BQ_LOCATION", "asia northeast1"),
])
def test_identifiers_validated(key, value):
    with pytest.raises(ValueError):
        st.from_env(env(**{key: value}))


def test_file_source_and_static_dir():
    cfg = st.from_env({"DATA_SOURCE": "file", "CHAIN_FILE": "/x/chain.json", "STATIC_DIR": "/x/dist"})
    assert cfg.data_source == "file"
    assert cfg.chain_file == Path("/x/chain.json") and cfg.static_dir == Path("/x/dist")
    with pytest.raises(ValueError):
        st.from_env({"DATA_SOURCE": "file"})
    with pytest.raises(ValueError):
        st.from_env({"DATA_SOURCE": "other"})


# ---- 領域ごとの供給元（#412・ADR-0015） ----

ALL_BQ = dict.fromkeys(st.DOMAINS, "bigquery")


@pytest.mark.parametrize("source,want", [
    ("bigquery", ALL_BQ),
    ("file", {"chain": "file", "calendar": "none", "iv": "none", "daily": "none", "bars": "none", "jscc": "none"}),
    ("quotes", {"chain": "quotes", "calendar": "file", "iv": "none", "daily": "none", "bars": "none",
                "jscc": "none"}),
])
def test_data_source_only_maps_to_domains(source, want):
    base = {"bigquery": env(), "file": {"CHAIN_FILE": "/x/c.json"},
            "quotes": {"QUOTES_FILE": "/x/q.json", "CALENDAR_FILE": "/x/cal.json"}}[source]
    cfg = st.from_env({**base, "DATA_SOURCE": source} if source != "bigquery" else base)
    assert cfg.sources() == want
    assert list(cfg.sources()) == list(st.DOMAINS)
    assert cfg.domain_overrides == ()


def test_domain_constants_are_consistent():
    assert set(st.DOMAIN_ENV) == set(st.DOMAIN_KINDS) == set(st.DOMAIN_SINCE) == set(st.DOMAINS)
    assert set(st.LEGACY_DOMAINS) == set(st.DATA_SOURCES)
    for mapping in st.LEGACY_DOMAINS.values():
        assert set(mapping) == set(st.DOMAINS)
        assert all(mapping[d] in st.DOMAIN_KINDS[d] for d in st.DOMAINS)
    assert all("none" in kinds for kinds in st.DOMAIN_KINDS.values())


def test_domain_override_from_env():
    cfg = st.from_env(env(DATA_SOURCE_IV="none", DATA_SOURCE_JSCC=" bigquery ", DATA_SOURCE_BARS=""))
    assert cfg.domain_overrides == (("iv", "none"), ("jscc", "bigquery"))  # 空・空白だけは無し扱い
    assert cfg.sources() == {**ALL_BQ, "iv": "none"}


@pytest.mark.parametrize("key,value", [
    ("DATA_SOURCE_IV", "quotes"), ("DATA_SOURCE_JSCC", "file"), ("DATA_SOURCE_DAILY", "file"),
    ("DATA_SOURCE_BARS", "other"), ("DATA_SOURCE_CALENDAR", "quotes"), ("DATA_SOURCE_CHAIN", "BigQuery"),
])
def test_unknown_domain_value_rejected(key, value):
    with pytest.raises(ValueError) as e:
        st.from_env(env(**{key: value}))
    # 許される値を並べる。入力値は文に入れない
    assert key in str(e.value) and "none" in str(e.value)
    assert value not in str(e.value)


def test_unknown_domain_name_rejected():
    with pytest.raises(ValueError):
        st.Settings(project="example-project", domain_overrides=(("other", "none"),))


@pytest.mark.parametrize("extra,needs", [
    ({"DATA_SOURCE_CHAIN": "file"}, "CHAIN_FILE"),
    ({"DATA_SOURCE_CALENDAR": "file"}, "CALENDAR_FILE"),
    ({"DATA_SOURCE_CHAIN": "quotes", "CALENDAR_FILE": "/x/cal.json"}, "QUOTES_FILE"),
    ({"DATA_SOURCE_CHAIN": "quotes", "QUOTES_FILE": "/x/q.json"}, "CALENDAR_FILE"),
])
def test_domain_files_required(extra, needs):
    with pytest.raises(ValueError) as e:
        st.from_env(env(**extra))
    assert needs in str(e.value)
    assert next(k for k in extra if k.startswith("DATA_SOURCE_")) in str(e.value)


def test_domain_files_given():
    cfg = st.from_env(env(DATA_SOURCE_CHAIN="file", CHAIN_FILE="/x/c.json", DATA_SOURCE_CALENDAR="file",
                          CALENDAR_FILE="/x/cal.json"))
    assert cfg.sources() == {**ALL_BQ, "chain": "file", "calendar": "file"}


def test_project_required_only_when_some_domain_is_bigquery():
    # DATA_SOURCE=file でも領域を bigquery にすれば GCP_PROJECT が要る
    with pytest.raises(RuntimeError):
        st.from_env({"DATA_SOURCE": "file", "CHAIN_FILE": "/x/c.json", "DATA_SOURCE_JSCC": "bigquery"})
    # 既定（bigquery）でも全領域を bigquery 以外にすれば要らない
    none_all = {st.DOMAIN_ENV[d]: "none" for d in st.DOMAINS}
    cfg = st.from_env(none_all)
    assert cfg.project == "" and set(cfg.sources().values()) == {"none"}
    cfg = st.from_env({**none_all, "DATA_SOURCE_CHAIN": "file", "CHAIN_FILE": "/x/c.json"})
    assert cfg.sources()["chain"] == "file" and cfg.project == ""
    # Settings を直接作るときも bigquery の領域があればプロジェクトの形式を見る
    with pytest.raises(ValueError):
        st.Settings(data_source="file", chain_file=Path("/x/c.json"), domain_overrides=(("iv", "bigquery"),))


def test_data_source_is_stripped_like_domain_vars():
    assert st.from_env({"DATA_SOURCE": " file ", "CHAIN_FILE": "/x/c.json"}).data_source == "file"
    assert st.from_env(env(DATA_SOURCE="  ")).data_source == "bigquery"  # 空白だけは無し扱い（既定）


def test_unknown_data_source_reported_before_project():
    # bigquery の領域があって GCP_PROJECT が無くても、先に DATA_SOURCE の値の誤りを出す（入力値は文に入れない）
    with pytest.raises(ValueError) as e:
        st.from_env({"DATA_SOURCE": "bogus", "DATA_SOURCE_CHAIN": "bigquery"})
    assert "DATA_SOURCE は" in str(e.value) and "bogus" not in str(e.value)


def test_quotes_board_with_jscc_bigquery():
    # #414（K18）: 板は気配の一覧・カレンダーはファイル・JSCC だけ BigQuery。JSCC の表を読むので GCP_PROJECT が要る
    base = {"DATA_SOURCE": "quotes", "QUOTES_FILE": "/x/q.json", "CALENDAR_FILE": "/x/cal.json",
            "DATA_SOURCE_JSCC": "bigquery"}
    cfg = st.from_env({**base, "GCP_PROJECT": "example-project"})
    assert cfg.domain_overrides == (("jscc", "bigquery"),)
    assert cfg.sources() == {"chain": "quotes", "calendar": "file", "iv": "none", "daily": "none", "bars": "none",
                             "jscc": "bigquery"}
    assert cfg.project == "example-project"
    with pytest.raises(RuntimeError):
        st.from_env(base)


# ---- 足の領域の指数の足（#449・ADR-0016 決定 4） ----

INDEX_NEEDS_CALENDAR = "DATA_SOURCE_BARS=hyperliquid には取引カレンダー（DATA_SOURCE_CALENDAR=bigquery / file）が必要"


@pytest.mark.parametrize("environ", [
    # calendar を明示で none
    {"GCP_PROJECT": "example-project", "DATA_SOURCE_CALENDAR": "none", "DATA_SOURCE_BARS": "hyperliquid"},
    # DATA_SOURCE=file の既定（calendar = none）
    {"DATA_SOURCE": "file", "CHAIN_FILE": "/x/c.json", "DATA_SOURCE_BARS": "hyperliquid"},
])
def test_index_bars_need_calendar(environ):
    with pytest.raises(ValueError) as e:
        st.from_env(environ)
    assert str(e.value) == INDEX_NEEDS_CALENDAR


def test_index_bars_without_gcp():
    # ADR-0016 決定 4 の例（GCP なし）: GCP_PROJECT が要らない
    cfg = st.from_env({"DATA_SOURCE": "file", "CHAIN_FILE": "../fixtures/synthetic/latest.json",
                       "DATA_SOURCE_CALENDAR": "file", "CALENDAR_FILE": "../data/calendar/calendar.json",
                       "DATA_SOURCE_BARS": "hyperliquid"})
    assert cfg.project == ""
    assert cfg.sources() == {"chain": "file", "calendar": "file", "iv": "none", "daily": "none",
                             "bars": "hyperliquid", "jscc": "none"}
    # calendar が bigquery（既定）なら GCP_PROJECT が要る（カレンダーを BigQuery から読む）
    assert st.from_env(env(DATA_SOURCE_BARS="hyperliquid")).sources()["bars"] == "hyperliquid"
    with pytest.raises(RuntimeError):
        st.from_env({"DATA_SOURCE_BARS": "hyperliquid"})


def test_index_bar_kinds_are_bars_kinds():
    assert set(st.INDEX_BAR_KINDS) <= set(st.DOMAIN_KINDS["bars"]) - {"bigquery", "none"}
    assert st.DOMAIN_KINDS["bars"] == ("bigquery", "hyperliquid", "dukascopy", "none")
    assert st.INDEX_BAR_KINDS == ("hyperliquid", "dukascopy")


# ---- dukascopy（#450・ADR-0016 決定 4・7） ----

FAKE_KEY = "AKIAIOSFODNN7EXAMPLE"  # AWS の文書の架空の鍵
FAKE_SECRET = "Fake0Secret0Value/For0Tests0Only0000000x"  # 架空の秘密
FAKE_TOKEN = "FakeSessionToken0For0Tests0Only0000000000"  # 架空のセッショントークン
NO_GCP = {"DATA_SOURCE": "file", "CHAIN_FILE": "../fixtures/synthetic/latest.json",
          "DATA_SOURCE_CALENDAR": "file", "CALENDAR_FILE": "../data/calendar/calendar.json",
          "DATA_SOURCE_BARS": "dukascopy"}
NEEDS_AWS = "DATA_SOURCE_BARS=dukascopy には AWS_ACCESS_KEY_ID と AWS_SECRET_ACCESS_KEY が必要"


def test_dukascopy_without_gcp():
    cfg = st.from_env({**NO_GCP, "AWS_ACCESS_KEY_ID": FAKE_KEY, "AWS_SECRET_ACCESS_KEY": FAKE_SECRET})
    assert cfg.project == ""
    assert cfg.sources()["bars"] == "dukascopy"
    assert cfg.aws_credentials.access_key_id == FAKE_KEY
    assert cfg.aws_credentials.secret_access_key == FAKE_SECRET
    assert cfg.aws_credentials.session_token is None  # 任意
    with_token = st.from_env({**NO_GCP, "AWS_ACCESS_KEY_ID": FAKE_KEY, "AWS_SECRET_ACCESS_KEY": FAKE_SECRET,
                              "AWS_SESSION_TOKEN": FAKE_TOKEN})
    assert with_token.aws_credentials.session_token == FAKE_TOKEN
    # 空の AWS_SESSION_TOKEN は無いのと同じ
    empty = st.from_env({**NO_GCP, "AWS_ACCESS_KEY_ID": FAKE_KEY, "AWS_SECRET_ACCESS_KEY": FAKE_SECRET,
                         "AWS_SESSION_TOKEN": ""})
    assert empty.aws_credentials.session_token is None


@pytest.mark.parametrize("aws", [
    {},
    {"AWS_ACCESS_KEY_ID": FAKE_KEY},
    {"AWS_SECRET_ACCESS_KEY": FAKE_SECRET},
    {"AWS_ACCESS_KEY_ID": "", "AWS_SECRET_ACCESS_KEY": FAKE_SECRET},
    {"AWS_ACCESS_KEY_ID": FAKE_KEY, "AWS_SECRET_ACCESS_KEY": ""},
    {"AWS_SESSION_TOKEN": FAKE_TOKEN},
    {"AWS_PROFILE": "example-profile"},  # ~/.aws を読まない
    {"AWS_PROFILE": "example-profile", "AWS_DEFAULT_PROFILE": "example-profile"},
])
def test_dukascopy_needs_aws_env(aws):
    with pytest.raises(ValueError) as e:
        st.from_env({**NO_GCP, **aws})
    assert str(e.value) == NEEDS_AWS


def test_dukascopy_does_not_read_aws_files(tmp_path, monkeypatch):
    # 本物の資格情報ファイルの形のものを置いても読まない（環境変数の 3 つだけ）
    (tmp_path / ".aws").mkdir()
    (tmp_path / ".aws" / "credentials").write_text(
        f"[default]\naws_access_key_id = {FAKE_KEY}\naws_secret_access_key = {FAKE_SECRET}\n", encoding="utf-8")
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setenv("AWS_SHARED_CREDENTIALS_FILE", str(tmp_path / ".aws" / "credentials"))
    with pytest.raises(ValueError) as e:
        st.from_env(dict(NO_GCP))
    assert str(e.value) == NEEDS_AWS


@pytest.mark.parametrize("key,value", [
    ("AWS_ACCESS_KEY_ID", "AKIA EXAMPLE"), ("AWS_ACCESS_KEY_ID", "AKIA\nX-Evil: 1"),
    ("AWS_SECRET_ACCESS_KEY", "secret\twith tab"), ("AWS_SECRET_ACCESS_KEY", "秘密"),
    ("AWS_SESSION_TOKEN", "token\r\nX-Evil: 1"), ("AWS_SESSION_TOKEN", "tok en"),
])
def test_dukascopy_values_are_visible_ascii(key, value):
    environ = {**NO_GCP, "AWS_ACCESS_KEY_ID": FAKE_KEY, "AWS_SECRET_ACCESS_KEY": FAKE_SECRET, key: value}
    with pytest.raises(ValueError) as e:
        st.from_env(environ)
    msg = str(e.value)
    assert msg == "AWS_ACCESS_KEY_ID・AWS_SECRET_ACCESS_KEY・AWS_SESSION_TOKEN は空白を含まない ASCII の文字"
    assert value not in msg


def test_dukascopy_needs_calendar():
    aws = {"AWS_ACCESS_KEY_ID": FAKE_KEY, "AWS_SECRET_ACCESS_KEY": FAKE_SECRET}
    want = "DATA_SOURCE_BARS=dukascopy には取引カレンダー（DATA_SOURCE_CALENDAR=bigquery / file）が必要"
    assert want == INDEX_NEEDS_CALENDAR.replace("hyperliquid", "dukascopy")  # hyperliquid と同じ文
    for environ in ({"GCP_PROJECT": "example-project", "DATA_SOURCE_CALENDAR": "none", "DATA_SOURCE_BARS": "dukascopy"},
                    {"DATA_SOURCE": "file", "CHAIN_FILE": "/x/c.json", "DATA_SOURCE_BARS": "dukascopy"}):
        with pytest.raises(ValueError) as e:
            st.from_env({**environ, **aws})
        assert str(e.value) == want


def test_aws_env_is_read_only_for_dukascopy():
    aws = {"AWS_ACCESS_KEY_ID": FAKE_KEY, "AWS_SECRET_ACCESS_KEY": FAKE_SECRET}
    assert st.from_env(env(**aws)).aws_credentials is None
    assert st.from_env({**NO_GCP, "DATA_SOURCE_BARS": "hyperliquid", **aws}).aws_credentials is None


def test_dukascopy_secrets_not_in_repr():
    cfg = st.from_env({**NO_GCP, "AWS_ACCESS_KEY_ID": FAKE_KEY, "AWS_SECRET_ACCESS_KEY": FAKE_SECRET,
                       "AWS_SESSION_TOKEN": FAKE_TOKEN})
    text = repr(cfg) + str(cfg) + repr(cfg.aws_credentials)
    for v in (FAKE_KEY, FAKE_SECRET, FAKE_TOKEN):
        assert v not in text
