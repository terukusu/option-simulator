"""供給元のアダプタ（docs/data-sources.md「API の供給元のアダプタ」・docs/adr-0003-data-source-abstraction.md。#154）。

画面が読む /api/chain・/api/calendar・/api/atm_iv・/api/atm_daily・/api/future_bars・/api/option_bars・
/api/jscc_scenarios（#382）・/api/settlement_chain（#415）の中身を返すものを
「供給元」（DataSource）とし、環境変数 DATA_SOURCE の値 → 実装の対応をこのファイルの BUILDERS 1 か所に置く。
app.py はここで作った供給元を呼ぶだけ。

- bigquery: optionchan の BigQuery（service.ChainService。読み方・キャッシュ・single-flight・MAX_BYTES_BILLED は
  そのまま）
- file: 板の JSON 版 1 をそのまま返す（service.FileChainService。GCP なしで動かす）
- quotes: 中立の気配の一覧 + 取引カレンダーのファイルから板を組み立てる（service.QuotesFileService・quotes.py）

領域ごとの供給元（#412・docs/adr-0015-data-source-per-domain.md）: 6 領域（settings.DOMAINS）それぞれに
DATA_SOURCE_<領域> で値を選べる。上書きが無ければ今の BUILDERS[DATA_SOURCE]（一括の値。経路を変えない）、
あれば Composite（領域 → 値 → 部品の表 PARTS）。bigquery の領域が複数あっても BigQueryRunner・ChainService は 1 つ。

新しい供給元を足すとき: 下の DataSource を満たすクラス（その領域の関数だけでよい）を書き（板は
quotes.chain_from_quotes か chain.chain_json で版 1 の形にする。無いエンドポイントは Unavailable で 503。JSCC は
service.jscc_unavailable(日, "no_source")、清算値の板は Unavailable("no_source")）、settings.DOMAIN_KINDS と PARTS に
名前を足す。
"""

import time
from collections.abc import Callable
from typing import Protocol

from . import atm_iv, bq, http_out, jscc, option_bars
from . import calendar as cal_mod
from . import settings as st
from .atm_iv import AtmIvRequest
from .dukascopy import DukascopyFetcher
from .hyperliquid import HyperliquidFetcher
from .service import (
    CalendarFileService,
    ChainResult,
    ChainService,
    FileChainService,
    IndexBarsService,
    NoSource,
    Payload,
    QuotesFileService,
    encode_payload,
)


class DataSource(Protocol):
    """供給元。失敗は service.Unavailable（503。引数は理由の符号だけ）か任意の例外（503・ログは型だけ）"""

    def chain(self) -> ChainResult:
        """/api/chain（板の JSON 版 1。data/chainTypes.ts）"""
        ...

    def calendar(self) -> Payload:
        """/api/calendar（取引カレンダー。data/calendar.ts）"""
        ...

    def atm_iv(self, req: atm_iv.AtmIvRequest) -> Payload:
        """/api/atm_iv（IV 推移）"""
        ...

    def atm_daily(self) -> Payload:
        """/api/atm_daily（日次の値）"""
        ...

    def future_bars(self, req: AtmIvRequest) -> Payload:
        """/api/future_bars（先物推移。#190）"""
        ...

    def option_bars(self, req: option_bars.OptionBarsRequest) -> Payload:
        """/api/option_bars（銘柄の推移。#319）"""
        ...

    def jscc_scenarios(self, req: jscc.JsccRequest) -> Payload:
        """/api/jscc_scenarios（JSCC の VaR パラメータ。#382）。供給元に無ければ unavailable / no_source の
        Payload（200）を返す（service.jscc_unavailable。画面は概算に戻して理由を出す）"""
        ...

    def jscc_factors(self, req: jscc.FactorRequest) -> Payload:
        """/api/jscc_factors（当て直しの r・g。#387）。供給元に無ければ unavailable / no_source（200）"""
        ...

    def settlement_chain(self) -> ChainResult:
        """/api/settlement_chain（清算値段から作る前営業日の板。板の JSON 版 1・reason settlement。#415）。JSCC の
        領域。供給元に無ければ Unavailable("no_source")（503）"""
        ...


Builder = Callable[[st.Settings, object, Callable, Callable], DataSource]


def _bigquery(cfg: st.Settings, runner, clock, monotonic) -> DataSource:
    if runner is None:
        runner = bq.BigQueryRunner(cfg)
        runner.start_warm()  # import・Client・トークンをバックグラウンドで（起動プローブ・/ を待たせない）
    return ChainService(runner, clock, monotonic)


def _file(cfg: st.Settings, runner, clock, monotonic) -> DataSource:
    return FileChainService(cfg.chain_file)


def _quotes(cfg: st.Settings, runner, clock, monotonic) -> DataSource:
    return QuotesFileService(cfg.quotes_file, cfg.calendar_file, clock)


# DATA_SOURCE の値 → 実装（一括の値。領域の上書きが無いとき。キーは settings.DATA_SOURCES と同じ。
# tests/test_sources.py が検査。上書きありの PARTS と同じ応答になることも検査）
BUILDERS: dict[str, Builder] = {"bigquery": _bigquery, "file": _file, "quotes": _quotes}


# 領域 → その領域が受け持つ DataSource の関数（9 関数が漏れなく重複なく 1 領域に。tests/test_sources.py が検査）。
# 清算値の板（#415）は JSCC の表から作るので jscc
DOMAIN_METHODS: dict[str, tuple[str, ...]] = {
    "chain": ("chain",),
    "calendar": ("calendar",),
    "iv": ("atm_iv",),
    "daily": ("atm_daily",),
    "bars": ("future_bars", "option_bars"),
    "jscc": ("jscc_scenarios", "jscc_factors", "settlement_chain"),
}


class _Shared:
    """Composite を作る間だけの共有の部品（bigquery の ChainService は最初に要った時に 1 回だけ作る）"""

    def __init__(self, cfg: st.Settings, runner, clock, monotonic, index_open=None):
        self.cfg, self.runner, self.clock, self.monotonic = cfg, runner, clock, monotonic
        self.index_open = index_open or http_out.default_open  # 指数の足の送信（テストは偽物）
        self._bq: DataSource | None = None

    def bigquery(self) -> DataSource:
        if self._bq is None:
            self._bq = _bigquery(self.cfg, self.runner, self.clock, self.monotonic)
        return self._bq

    def calendar_reader(self) -> Callable[[], cal_mod.Calendar]:
        """calendar の領域の部品から取引カレンダーを読む関数（指数の足の窓・取引日・限月。#449）。bigquery は
        ChainService のキャッシュを共有、file は CALENDAR_FILE を要求ごとに読む。none は起動時に止まる（Settings）"""
        kind = self.cfg.sources()["calendar"]
        if kind == "bigquery":
            return self.bigquery().load_calendar
        if kind == "file":
            return CalendarFileService(self.cfg.calendar_file).load
        raise ValueError("指数の足には取引カレンダーが必要")


PartBuilder = Callable[[_Shared], object]

# 領域 → 値 → 部品（キーは settings.DOMAINS・DOMAIN_KINDS と同じ。tests/test_sources.py が検査）。部品はその領域の
# 関数（DOMAIN_METHODS）を持つもの
PARTS: dict[str, dict[str, PartBuilder]] = {
    "chain": {
        "bigquery": lambda s: s.bigquery(),
        "file": lambda s: FileChainService(s.cfg.chain_file),
        "quotes": lambda s: QuotesFileService(s.cfg.quotes_file, s.cfg.calendar_file, s.clock),
        "none": lambda s: NoSource(),
    },
    "calendar": {
        "bigquery": lambda s: s.bigquery(),
        "file": lambda s: CalendarFileService(s.cfg.calendar_file),
        "none": lambda s: NoSource(),
    },
    **{d: {"bigquery": lambda s: s.bigquery(), "none": lambda s: NoSource()} for d in ("iv", "daily", "jscc")},
    "bars": {
        "bigquery": lambda s: s.bigquery(),
        # 公開の取得元の日経225 の値（#449・ADR-0016）。カレンダーは calendar の領域の部品から
        "hyperliquid": lambda s: IndexBarsService(HyperliquidFetcher(s.index_open, s.monotonic), "hyperliquid",
                                                  s.calendar_reader(), s.clock, s.monotonic),
        # Dukascopy の公式の S3（Requester Pays。#450・ADR-0016 決定 7）。資格情報は環境変数の 3 つだけ
        "dukascopy": lambda s: IndexBarsService(
            DukascopyFetcher(s.cfg.aws_credentials, s.index_open, s.clock, s.monotonic), "dukascopy",
            s.calendar_reader(), s.clock, s.monotonic),
        "none": lambda s: NoSource(),
    },
}


class Composite:
    """領域ごとの部品を束ねた供給元（#412）。各関数はその領域の部品に渡すだけ"""

    def __init__(self, parts: dict[str, object]):
        self.parts = parts  # 領域 → 部品

    def chain(self) -> ChainResult:
        return self.parts["chain"].chain()

    def calendar(self) -> Payload:
        return self.parts["calendar"].calendar()

    def atm_iv(self, req: atm_iv.AtmIvRequest) -> Payload:
        return self.parts["iv"].atm_iv(req)

    def atm_daily(self) -> Payload:
        return self.parts["daily"].atm_daily()

    def future_bars(self, req: AtmIvRequest) -> Payload:
        return self.parts["bars"].future_bars(req)

    def option_bars(self, req: option_bars.OptionBarsRequest) -> Payload:
        return self.parts["bars"].option_bars(req)

    def jscc_scenarios(self, req: jscc.JsccRequest) -> Payload:
        return self.parts["jscc"].jscc_scenarios(req)

    def jscc_factors(self, req: jscc.FactorRequest) -> Payload:
        return self.parts["jscc"].jscc_factors(req)

    def settlement_chain(self) -> ChainResult:
        return self.parts["jscc"].settlement_chain()


def build(cfg: st.Settings, runner=None, clock=None, monotonic=None, index_open=None) -> DataSource:
    """設定の供給元を作る。runner は bigquery の偽の runner（テスト用。省略時は設定の BigQuery）。index_open は指数の
    足の送信（http_out.default_open と同じ形の偽物。テスト用。省略時は本物）"""
    monotonic = monotonic or time.monotonic
    if not cfg.domain_overrides:
        # 領域の上書きが無い = 今の一括の値（本番の経路）
        builder = BUILDERS.get(cfg.data_source)
        if builder is None:
            raise ValueError("未知の DATA_SOURCE")
        return builder(cfg, runner, clock, monotonic)
    shared = _Shared(cfg, runner, clock, monotonic, index_open)
    return Composite({d: PARTS[d][kind](shared) for d, kind in cfg.sources().items()})


def sources_json(cfg: st.Settings) -> dict:
    """/api/sources の本文（#412）。領域ごとの値と取れる期間の始まり（bigquery のときだけ。他は null）。
    設定だけから作る（BigQuery・ファイルに触れない。パス・プロジェクトは返さない）"""
    return {"schema_version": 1,
            "domains": {d: {"kind": kind, "since": st.DOMAIN_SINCE[d] if kind == "bigquery" else None}
                        for d, kind in cfg.sources().items()}}


def sources_payload(cfg: st.Settings) -> Payload:
    """/api/sources の応答（他のエンドポイントと同じ詰め方。ETag なし）"""
    return encode_payload(sources_json(cfg))
