"""ツールの登録（docs/ai-advisor.md 論点 5・6、docs/design.md 14 章）。名前 → 入力の形・結果の形・説明・Anthropic に渡す
input_schema。

ツールはブラウザの決定論的な計算（K15。ui/view/aiTools.ts）。中継はツールを実行しない。AI の tool_use の入力と、
ブラウザが返す tool_result の結果・事前計算（context.precomputed）を、ここの形で検査する。唯一の例外は文書を読む
read_doc（#137。ai/docs.py。ここには登録しない = ブラウザには渡らない。ADR-0007）。

結果の値の単位はキーの名前で決める（ui/view/aiNumbers.ts の照合も同じ規則）: `*_yen` は円（整数）、`x`・`k`・`forward`・
`atm_k`・`*_x` は原資産・行使価格の水準（円）、`*_pct` は %（小数 1 桁）、`*_pt` は pt（小数 1 桁）、
`delta_*`・`gamma_*` は枚（ラージ / ミニ換算。Δ は小数 2 桁、Γ は 3 桁）、`*days*` は暦日、
`*ratio*`・`multiple` は倍。値はブラウザが丸めて入れる（AI が書き写す値 = 照合の値）。評価できない値は null。

ブラウザ側の実装と名前の集合・結果の形の一致は、生成した見本 fixtures/synthetic/ai_tools.json（scripts/synthBoard.ts）を
api/tests/test_ai_tools.py がここの result_shape に通して確かめる（言語をまたぐ契約）。
"""

from dataclasses import dataclass

from .shape import DATE, MONTH, Arr, Bool, Enum, Nullable, Num, Obj, Spec, Str


@dataclass(frozen=True)
class ToolSpec:
    name: str
    description: str
    input_shape: Obj
    result_shape: Spec
    input_schema: dict  # Anthropic の tools[].input_schema（JSON Schema。サーバーの定数）

    def definition(self) -> dict:
        return {"name": self.name, "description": self.description, "input_schema": self.input_schema}


Registry = dict[str, ToolSpec]

MAX_LEGS = 20
QTY_MAX = 100_000

YEN = Num(-1e13, 1e13, nullable=True)
LEVEL = Num(0, 1e8, nullable=True)  # 原資産・行使価格（円）
PCT = Num(-1e4, 1e4, nullable=True)
PT = Num(-1e4, 1e4, nullable=True)
LOTS = Num(-1e8, 1e8, nullable=True)
DAYS = Num(0, 1000, nullable=True)
RATIO = Num(-1e9, 1e9, nullable=True)
PRODUCT = Enum(("op", "fut_large", "fut_mini", "fut_micro"))
OPT_TYPE = Enum(("C", "P"))
SIDE = Enum(("buy", "sell"))
QTY = Num(1, QTY_MAX, integer=True)

GREEKS = Obj({"delta_large": LOTS, "delta_mini": LOTS, "gamma_per100": LOTS, "theta_yen_per_day": YEN,
              "vega_yen_per_pt": YEN})
LEG_ID = {"product": PRODUCT, "type": OPT_TYPE, "expiry": MONTH, "k": LEVEL, "side": SIDE, "qty": QTY}
LEG_OPTIONAL = frozenset({"type", "k"})  # 先物の足には無い

NO_INPUT = Obj({})
NO_INPUT_SCHEMA = {"type": "object", "properties": {}, "additionalProperties": False}

POSITION_SUMMARY = Obj({
    "x0": LEVEL,
    "max_days": DAYS,
    "n_legs": Num(0, MAX_LEGS, integer=True),
    "legs": Arr(Obj({"leg_no": Num(1, MAX_LEGS, integer=True), **LEG_ID, "entry_yen": Num(0, 1e9), "iv_pct": PCT,
                     "days_to_sq": DAYS, "delta_large": LOTS, "delta_mini": LOTS},
                    # leg_no は #139 で足した。デプロイ前に開いた画面（古い JS）は送らないので任意（400 にしない）
                    LEG_OPTIONAL | {"leg_no"}), MAX_LEGS),
    "premium": Obj({"received_yen": YEN, "paid_yen": YEN, "net_yen": YEN, "fees_yen": YEN,
                    "net_after_fees_yen": YEN}),
    # 無限なら max_*_yen・max_*_x は null（#260。proposal の要約と同じ意味）。有限の put 側の値は put_side_*（無限で
    # なければ null）。put_side_* は #260 で足した。デプロイ前に開いた画面（古い JS）は送らないので任意
    "expiry": Obj({"max_profit_yen": YEN, "max_profit_x": LEVEL, "max_profit_unbounded": Bool(),
                   "max_loss_yen": YEN, "max_loss_x": LEVEL, "max_loss_unbounded": Bool(),
                   "put_side_max_profit_yen": YEN, "put_side_max_profit_x": LEVEL,
                   "put_side_max_loss_yen": YEN, "put_side_max_loss_x": LEVEL,
                   "breakevens_x": Arr(LEVEL, 20)},
                  frozenset({"put_side_max_profit_yen", "put_side_max_profit_x",
                             "put_side_max_loss_yen", "put_side_max_loss_x"})),
    "greeks_now": GREEKS,
    "scenario_point": Obj({"days": DAYS, "dx_pct": PCT, "x": LEVEL, "pnl_yen": YEN, "greeks": GREEKS}),
    # #302: pnl_now_yen = シナリオ 0 の損益（手数料込み。保有のタブか前の板で建てた足があるときだけ）、unrealized_yen =
    # 含み損益（手数料の前。前の板で建てた足があるときだけ）。古い JS は送らないので任意
    "pnl_now_yen": YEN,
    "unrealized_yen": YEN,
}, frozenset({"pnl_now_yen", "unrealized_yen"}))

TAIL_TABLE = Obj({
    "days": DAYS,
    "base": Obj({"kind": Enum(("received", "paid")), "amount_yen": YEN}),
    # margin_source（#387）: 行の必要証拠金の出どころ（jscc_refit = JSCC のシナリオの当て直し / estimate = 概算）。
    # 古い JS は送らないので任意
    "rows": Arr(Obj({"shock_pct": PCT, "x": LEVEL, "sq_pnl_yen": YEN, "sq_ratio": RATIO, "scenario_pnl_yen": YEN,
                     "scenario_ratio": RATIO, "margin_yen": YEN, "room_yen": YEN,
                     "margin_source": Nullable(Enum(("jscc", "jscc_refit", "estimate")))},
                    frozenset({"margin_source"})), 10),
})

_MARGIN_STATE_FIELDS = {"x": LEVEL, "margin_yen": YEN, "requirement_yen": YEN, "nov_yen": YEN, "room_yen": YEN,
                        "multiple": RATIO, "multiple_unbounded": Bool()}
MARGIN_STATE = Obj(_MARGIN_STATE_FIELDS)
# 今（#382）: source = jscc（JSCC の VaR 証拠金の計算）/ estimate（概算）、jscc_business_date = JSCC の基準日（JSCC の
# ときだけ。概算は null）。デプロイ前に開いた画面（古い JS）は送らないので任意
MARGIN_NOW = Obj({**_MARGIN_STATE_FIELDS, "source": Enum(("jscc", "jscc_refit", "estimate")),
                  "jscc_business_date": Nullable(DATE)},
                 frozenset({"source", "jscc_business_date"}))
# シナリオの点（#387）: 今と同じ形。source = jscc_refit（JSCC のシナリオの当て直し = 推定）のとき jscc_business_date は
# 当て直したシナリオの基準日。古い JS は送らないので任意
MARGIN_POINT = MARGIN_NOW
MARGIN_SUMMARY = Obj({
    "capital_yen": YEN,
    "params": Obj({"range_pct": PCT, "iv_up_pct": PCT, "iv_down_pct": PCT, "factor_pct": PCT,
                   "ignore_long_options": Bool()}),
    "now": MARGIN_NOW,
    "point": MARGIN_POINT,
    "call_levels_x": Arr(LEVEL, 40),
})

GRID_DX = 7
GRID_IV = 4
GRID_DAYS = 3
SCENARIO_GRID = Obj({
    "beta": Num(0, 100, nullable=True),
    "skew_pt": PT,
    "days": Arr(DAYS, GRID_DAYS, min_len=1),
    "dx_pct": Arr(PCT, GRID_DX, fixed=True),
    "x": Arr(LEVEL, GRID_DX, fixed=True),
    "iv_shift_pt": Arr(PT, GRID_IV, fixed=True),
    "pnl_yen": Arr(Arr(Arr(YEN, GRID_IV, fixed=True), GRID_DX, fixed=True), GRID_DAYS, min_len=1),
})

SMILE_POSITION = Obj({
    "expiries": Arr(Obj({"expiry": MONTH, "sq_date": DATE, "t_days": DAYS, "forward": LEVEL, "atm_k": LEVEL,
                         "atm_iv_pct": PCT, "put5_iv_pct": PCT, "call5_iv_pct": PCT, "put5_minus_atm_pt": PT,
                         "call5_minus_atm_pt": PT}), 6),
    "legs": Arr(Obj({"expiry": MONTH, "type": OPT_TYPE, "k": LEVEL, "side": SIDE, "qty": QTY, "moneyness_pct": PCT,
                     "iv_pct": PCT, "atm_iv_pct": PCT, "iv_minus_atm_pt": PT}), MAX_LEGS),
})

# evaluate_scenario の入力の範囲（画面のシナリオの欄で入れられる範囲。ui/state.ts の validScenarioPatch）
EVAL_INPUT = Obj({
    "dx_pct": Num(-60, 60),
    "x": Num(0, 1e8, lo_open=True),
    "days": Num(0, 400),
    "iv_shift_pt": Num(-10, 40),
    "skew_pt": Num(-5, 5),
}, frozenset({"dx_pct", "x", "skew_pt"}))
EVAL_INPUT_SCHEMA = {
    "type": "object",
    "properties": {
        "dx_pct": {"type": "number", "minimum": -60, "maximum": 60,
                   "description": "原資産の変化（今の F₀（横軸の基準）に対する %。例 -6 は 6% 安）。x と片方だけ"},
        "x": {"type": "number", "exclusiveMinimum": 0, "description": "原資産の水準（円）。dx_pct と片方だけ"},
        "days": {"type": "number", "minimum": 0, "maximum": 400,
                 "description": "今からの経過日数（暦日。最遠の足の SQ までに収める）"},
        "iv_shift_pt": {"type": "number", "minimum": -10, "maximum": 40,
                        "description": "IV の平行移動（pt。例 5 は全足の IV を 5pt 上げる）"},
        "skew_pt": {"type": "number", "minimum": -5, "maximum": 5,
                    "description": "スキューの変化（pt / moneyness 10%）。省略は今のシナリオの値"},
    },
    "required": ["days", "iv_shift_pt"],
    "additionalProperties": False,
}
EVALUATE_SCENARIO = Obj({
    "scenario": Obj({"days": DAYS, "dx_pct": PCT, "x": LEVEL, "iv_shift_pt": PT, "skew_pt": PT,
                     "days_clamped": Bool()}),
    "pnl_yen": YEN,
    "expiry_pnl_yen": YEN,
    "greeks": GREEKS,
    "legs": Arr(Obj({**LEG_ID, "pnl_yen": YEN, "iv_pct": PCT}, LEG_OPTIONAL), MAX_LEGS),
})


# technicals（#200）: 先物の週足・日足・4 時間足のテクニカル指標（ui/view/aiTechnicals.ts）。生の足の列は返さない
TECH_TFS = ("weekly", "daily", "4h")
TECH_INDICATORS = ("rsi", "macd", "stoch", "ema")  # ema は #206
TECH_RECENT = 20
INDEX = Num(0, 100, nullable=True)  # RSI・%K・%D（0〜100）
COUNT = Num(0, 100_000, integer=True)
ZONE = Enum(("high", "low", "mid", None))
BARS_SINCE = Num(0, 100_000, integer=True, nullable=True)
BASE_RATE = Obj({"n": COUNT, "median_pct": PCT, "p10_pct": PCT, "p90_pct": PCT, "insufficient": Bool(),
                 "rolls_excluded": COUNT,
                 "condition": Enum(("rsi_high", "rsi_low", "rsi_mid", "stoch_high", "stoch_low", "stoch_mid",
                                    "macd_above_signal_above_zero", "macd_above_signal_below_zero",
                                    "macd_below_signal_above_zero", "macd_below_signal_below_zero",
                                    "ema_order_up", "ema_order_down", "ema_order_mixed"))},
                frozenset({"condition"}))
TECH_FRAME = Obj({
    "tf": Enum(TECH_TFS),
    "n_bars": COUNT,
    "last_t": Nullable(Str(r"\d{4}-\d{2}-\d{2}( \d{2}:\d{2})?", 16)),
    "close_x": LEVEL,
    "horizon_bars": Num(1, 20, integer=True),
    "last_bar_may_be_partial": Bool(),
    "rsi": Obj({"rsi": INDEX, "recent": Arr(INDEX, TECH_RECENT), "zone": ZONE, "bars_in_zone": COUNT}),
    "macd": Obj({"macd_yen": YEN, "signal_yen": YEN, "hist_yen": YEN, "recent_hist_yen": Arr(YEN, TECH_RECENT),
                 "above_signal": Nullable(Bool()), "bars_since_cross": BARS_SINCE,
                 "above_zero": Nullable(Bool())}),
    "stoch": Obj({"stoch_k": INDEX, "stoch_d": INDEX, "recent_k": Arr(INDEX, TECH_RECENT), "zone": ZONE,
                  "bars_in_zone": COUNT, "k_above_d": Nullable(Bool()), "bars_since_cross": BARS_SINCE}),
    # EMA の 3 本（#206）: 各線の値・終値との距離・並び順（パーフェクトオーダー）と続いた本数・組ごとの直近の交差
    "ema": Obj({
        "lines": Arr(Obj({"period": Num(1, 100, integer=True), "ema_x": LEVEL, "dist_yen": YEN, "dist_pct": PCT}),
                     3, fixed=True),
        "order": Enum(("up", "down", "mixed", None)),
        "bars_in_order": COUNT,
        "crosses": Arr(Obj({"pair": Enum(("short_mid", "mid_long", "short_long")),
                            "shorter_above": Nullable(Bool()), "bars_since_cross": BARS_SINCE}), 3, fixed=True),
    }),
    "base_rates": Obj({"all": BASE_RATE, "rsi": BASE_RATE, "macd": BASE_RATE, "stoch": BASE_RATE, "ema": BASE_RATE},
                      frozenset({"rsi", "macd", "stoch", "ema"})),
}, frozenset({"rsi", "macd", "stoch", "ema"}))
TECHNICALS = Obj({
    "params": Obj({"rsi": Num(1, 100, integer=True), "macd": Arr(Num(1, 100, integer=True), 3, fixed=True),
                   "stoch": Arr(Num(1, 100, integer=True), 3, fixed=True),
                   "ema": Arr(Num(1, 100, integer=True), 3, fixed=True),
                   "rsi_zones": Arr(INDEX, 2, fixed=True), "stoch_zones": Arr(INDEX, 2, fixed=True)},
                  # ema は #206 で足した。デプロイ前に開いた画面（古い JS）は送らないので任意（400 にしない）
                  frozenset({"ema"})),
    "frames": Arr(TECH_FRAME, len(TECH_TFS), min_len=1),
    # #451（ADR-0016 決定 3・8）: 指数の足（日経225 の値）のときだけ "index"。先物のときブラウザはキーを付けない
    "instrument": Enum(("index",)),
}, frozenset({"instrument"}))
TECHNICALS_INPUT = Obj({
    "timeframes": Arr(Enum(TECH_TFS), len(TECH_TFS), min_len=1),
    "indicators": Arr(Enum(TECH_INDICATORS), len(TECH_INDICATORS), min_len=1),
    "horizon_bars": Num(1, 20, integer=True),
}, frozenset({"timeframes", "indicators", "horizon_bars"}))
TECHNICALS_INPUT_SCHEMA = {
    "type": "object",
    "properties": {
        "timeframes": {"type": "array", "items": {"enum": list(TECH_TFS)}, "minItems": 1, "maxItems": 3,
                       "description": "足（省略 = 3 つ）"},
        "indicators": {"type": "array", "items": {"enum": list(TECH_INDICATORS)}, "minItems": 1,
                       "maxItems": len(TECH_INDICATORS),
                       "description": "指標（stoch = スロー・ストキャスティクス、ema = EMA の 3 本。省略 = 4 つ）"},
        "horizon_bars": {"type": "integer", "minimum": 1, "maximum": 20,
                         "description": "基準率の何本先（省略 = 週足 4・日足 5・4 時間足 5）"},
    },
    "additionalProperties": False,
}


# iv_stats（#138・#158）: 30 日固定の ATM IV（iv30）の日次の終値と同じ限月のフォワード（/api/atm_daily）からの統計
# （ui/view/aiIvStats.ts）。生の日次の列は返さない
IV_SECTIONS = ("level", "spikes", "moves", "hv")
IV_WINDOW = Enum(("1y", "3y", "all"))
DAYS_N = Num(0, 100_000, integer=True, nullable=True)  # 取引日の数（データのある行）
DIST_DAYS = Obj({"n": COUNT, "median_days": DAYS_N, "p10_days": DAYS_N, "p90_days": DAYS_N, "insufficient": Bool()})
TIME_JST = Str(r"\d{4}-\d{2}-\d{2} \d{2}:\d{2}", 16)
IV_LEVEL = Obj({
    "windows": Arr(Obj({"window": IV_WINDOW, "n": COUNT, "percentile_pct": PCT, "min_pct": PCT, "p10_pct": PCT,
                        "p25_pct": PCT, "p50_pct": PCT, "p75_pct": PCT, "p90_pct": PCT, "max_pct": PCT}),
                   3, fixed=True),
    "changes": Arr(Obj({"days": Num(1, 20, integer=True), "from_d": Nullable(DATE), "iv_change_pt": PT,
                        "iv_change_pct": PCT,
                        "percentile_pct": PCT, "n": COUNT}), 3, fixed=True),
})
IV_SPIKES = Obj({
    "rise_threshold_pct": PCT,
    "lookback_days": Num(1, 100, integer=True),
    "now_rise_from_low_pct": PCT,
    "now_in_spike": Bool(),
    "n": COUNT,
    "summary": Obj({"days_to_peak": DIST_DAYS, "days_to_half": DIST_DAYS, "days_to_90pct": DIST_DAYS,
                    "not_retraced_90pct": COUNT}),
    "after_peak": Arr(Obj({"days": Num(1, 100, integer=True), "n": COUNT, "median_pct": PCT, "p10_pct": PCT,
                           "p90_pct": PCT, "insufficient": Bool()}), 3, fixed=True),
    "recent": Arr(Obj({"start_d": DATE, "base_pct": PCT, "trigger_pct": PCT, "peak_d": DATE, "peak_pct": PCT,
                       "rise_pct": PCT, "days_to_peak": DAYS_N, "half_d": Nullable(DATE), "days_to_half": DAYS_N,
                       "days_to_90pct": DAYS_N, "ongoing": Bool()}), 8),
})
EDGE = Num(-100, 100, nullable=True)
IV_MOVES = Obj({
    "horizon_days": Num(1, 20, integer=True),
    "n": COUNT,
    "overlapping": Bool(),
    "dx_quantiles": Obj({"p1_pct": PCT, "p5_pct": PCT, "p50_pct": PCT, "p95_pct": PCT, "p99_pct": PCT}),
    "buckets": Arr(Obj({"dx_from_pct": EDGE, "dx_to_pct": EDGE, "n": COUNT, "iv_change_p5_pct": PCT,
                        "iv_change_median_pct": PCT, "iv_change_p95_pct": PCT, "iv_change_median_pt": PT,
                        "insufficient": Bool()}), 8, fixed=True),
    "latest": Nullable(Obj({"d0": DATE, "d1": DATE, "dx_pct": PCT, "iv_change_pct": PCT, "iv_change_pt": PT,
                            "bucket": Num(0, 7, integer=True)})),
    "beta": Arr(Obj({"window": Enum(("all", "1y")), "down_pt": PT, "up_pt": PT, "all_pt": PT, "n_down": COUNT,
                     "n_up": COUNT}), 2, fixed=True),
})
IV_HV = Obj({
    "days_per_year": Num(1, 400, integer=True),
    "as_of_d": Nullable(DATE),
    "iv_pct": PCT,
    "windows": Arr(Obj({"days": Num(1, 100, integer=True), "n": COUNT, "hv_pct": PCT, "iv_minus_hv_pt": PT}), 3,
                   fixed=True),
    "iv_minus_hv20_percentile_pct": PCT,
    "iv_minus_hv20_p50_pt": PT,
    "n_hv20": COUNT,
})
IV_STATS = Obj({
    "data": Obj({"first_d": DATE, "last_d": DATE, "n_days": COUNT, "last_close_pct": PCT,
                 "now_source": Enum(("intraday", "daily_close")), "now_at": TIME_JST, "iv_now_pct": PCT,
                 "provisional_closes": Arr(Obj({"d": DATE, "iv_pct": PCT}), 5)}),
    "level": IV_LEVEL,
    "spikes": IV_SPIKES,
    "moves": IV_MOVES,
    "hv": IV_HV,
}, frozenset(IV_SECTIONS))
IV_STATS_INPUT = Obj({
    "sections": Arr(Enum(IV_SECTIONS), len(IV_SECTIONS), min_len=1),
    "spike_rise_pct": Num(10, 100),
}, frozenset({"sections", "spike_rise_pct"}))
IV_STATS_INPUT_SCHEMA = {
    "type": "object",
    "properties": {
        "sections": {"type": "array", "items": {"enum": list(IV_SECTIONS)}, "minItems": 1,
                     "maxItems": len(IV_SECTIONS),
                     "description": "節（level = 今の IV の分位・変化、spikes = スパイクと萎み方、"
                                    "moves = 2 日の動きと IV・β の実測、hv = 実現ボラと IV − HV。省略 = 4 つ）"},
        "spike_rise_pct": {"type": "number", "minimum": 10, "maximum": 100,
                           "description": "スパイクのしきい値（直近 10 取引日の最低からの上昇率 %。省略 = 30）"},
    },
    "additionalProperties": False,
}

# ---- ポジションの提案（#139。ui/view/aiPropose.ts）: 候補は simulator が板の行から作り、AI は propose_position で足を
# 構造化して出す（画面が板で検査・評価してカードにする）
MAX_CHANGES = 10
SCAN_MAX_ROWS = 25
MAX_CANDIDATES = 5
CALL_LEVELS_MAX = 4
# 型（ui/view/aiPropose.ts の STRUCTURES と同じ並び）。後ろの 6 つは #20 の戦略テンプレートの残りの形（組み立ては画面の
# ui/view/templates.ts の shapeLegs と共通）
STRUCTURES = ("short_put", "short_call", "short_strangle", "short_straddle", "iron_condor", "bull_put", "bear_call",
              "put_ratio", "long_strangle", "long_straddle", "bull_call", "bear_put", "call_butterfly", "calendar")
# 型の説明（structure_candidates と propose_position の candidate で同じ文）
STRUCTURES_TEXT = "".join((
    "型（short_put・short_call・short_strangle・short_straddle（ATM）・iron_condor・bull_put・",
    "bear_call・put_ratio（1 買 2 売）・long_strangle・long_straddle（ATM）・",
    "bull_call（ATM の call を買い上の call を売る）・bear_put（ATM の put を買い下の put を売る）・",
    "call_butterfly（ATM の call を 2 枚売り、上下に同じ幅の call を買う）・",
    "calendar（ATM の行の OTM 側を expiry の限月で売り、板の次の限月で買う。次の限月が無ければ not_on_board））。",
    "ATM の型は ATM の 1 候補で abs_delta を使わない",
))
WING_TEXT = ("翼の距離（基準の足の行使価格に対する %。iron_condor・bull_put・bear_call は売りの足から、bull_call・"
             "bear_put は ATM の買いの足から、call_butterfly は中心から上下に同じ幅。省略 = 3）")
STRIKE = Num(0, 1e8, lo_open=True)
ENTRY = Num(0, 1e9)
SUMMARY = Obj({
    "n_legs": Num(0, MAX_LEGS, integer=True), "premium_net_yen": YEN, "max_profit_yen": YEN,
    "max_profit_unbounded": Bool(), "max_loss_yen": YEN, "max_loss_x": LEVEL, "max_loss_unbounded": Bool(),
    "margin_yen": YEN, "room_yen": YEN, "multiple": RATIO, "delta_large": LOTS, "delta_mini": LOTS,
    "theta_yen_per_day": YEN, "vega_yen_per_pt": YEN, "call_levels_x": Arr(LEVEL, CALL_LEVELS_MAX),
    # 形の幅（#260。AI が行使価格の差を自分で引かずに写す）。デプロイ前に開いた画面（古い JS）は送らないので任意
    "put_width_x": LEVEL, "call_width_x": LEVEL, "short_gap_x": Num(-1e8, 1e8, nullable=True),
}, frozenset({"put_width_x", "call_width_x", "short_gap_x"}))


STRIKE_SCAN_INPUT = Obj({
    "type": OPT_TYPE, "side": SIDE, "expiry": MONTH, "qty": QTY, "max_loss_floor_yen": Num(-1e12, 0),
    "k_min": STRIKE, "k_max": STRIKE,
}, frozenset({"expiry", "qty", "max_loss_floor_yen", "k_min", "k_max"}))
STRIKE_SCAN_INPUT_SCHEMA = {
    "type": "object",
    "properties": {
        "type": {"enum": ["P", "C"], "description": "足す足の種別"},
        "side": {"enum": ["buy", "sell"], "description": "足す足の売買（ヘッジの put は buy）"},
        "expiry": {"type": "string", "pattern": r"^\d{4}-\d{2}$",
                   "description": "限月 YYYY-MM（省略 = 今の足の最初の OP の限月、無ければ期近）"},
        "qty": {"type": "integer", "minimum": 1, "maximum": 100000, "description": "枚数（省略 = 1）"},
        "max_loss_floor_yen": {"type": "number", "maximum": 0,
                               "description": "満期の最大損失の下限（円・負の数。例 -1000000 = −1,000 千円まで）。"
                                              "行ごとに満たすか（meets_floor）と、満たす中で最も安い行（best_k）を返す"},
        "k_min": {"type": "number", "exclusiveMinimum": 0,
                  "description": "行使価格の下限（省略 = OTM 側の F の 30% まで）"},
        "k_max": {"type": "number", "exclusiveMinimum": 0, "description": "行使価格の上限"},
    },
    "required": ["type", "side"],
    "additionalProperties": False,
}
STRIKE_SCAN = Obj({
    "expiry": MONTH, "type": OPT_TYPE, "side": SIDE, "qty": QTY, "forward": LEVEL, "max_loss_floor_yen": YEN,
    "before": Nullable(SUMMARY), "best_k": LEVEL, "n_scanned": Num(0, 10_000, integer=True),
    "rows": Arr(Obj({"k": LEVEL, "entry_yen": ENTRY, "leg_premium_yen": YEN, "max_loss_yen": YEN,
                     "max_loss_unbounded": Bool(), "margin_yen": YEN, "delta_large": LOTS, "delta_mini": LOTS,
                     "meets_floor": Nullable(Bool())}), SCAN_MAX_ROWS, min_len=1),
})

# 型の 1 組の枚数の上限（足の倍率の最大 2 = put レシオの売り・バタフライの中心で QTY_MAX を越えない。
# ui/view/aiPropose.ts の CANDIDATE_QTY_MAX と同じ）
CANDIDATE_QTY_MAX = QTY_MAX // 2
CANDIDATE_QTY = Num(1, CANDIDATE_QTY_MAX, integer=True)
CANDIDATES_INPUT = Obj({"structure": Enum(STRUCTURES), "expiry": MONTH, "qty": CANDIDATE_QTY, "wing_pct": Num(1, 10)},
                       frozenset({"expiry", "qty", "wing_pct"}))
CANDIDATES_INPUT_SCHEMA = {
    "type": "object",
    "properties": {
        "structure": {"enum": list(STRUCTURES), "description": STRUCTURES_TEXT},
        "expiry": {"type": "string", "pattern": r"^\d{4}-\d{2}$",
                   "description": "限月 YYYY-MM（省略 = 期近）"},
        "qty": {"type": "integer", "minimum": 1, "maximum": CANDIDATE_QTY_MAX,
                "description": "1 組の枚数（省略 = 1。倍率 2 の足は 2 倍）"},
        "wing_pct": {"type": "number", "minimum": 1, "maximum": 10, "description": WING_TEXT},
    },
    "required": ["structure"],
    "additionalProperties": False,
}
CANDIDATES = Obj({
    "structure": Enum(STRUCTURES), "expiry": MONTH, "forward": LEVEL, "qty": QTY, "wing_pct": PCT,
    "capital_yen": YEN,
    "candidates": Arr(Obj({
        "id": Str(r"c[1-9]", 2), "target_abs_delta": Num(0, 1, nullable=True),
        "legs": Arr(Obj({**LEG_ID, "entry_yen": ENTRY}, LEG_OPTIONAL), 4, min_len=1),
        "breakevens_x": Arr(LEVEL, 4),
        "shocks": Arr(Obj({"shock_pct": PCT, "x": LEVEL, "sq_pnl_yen": YEN}), 4, fixed=True),
        "summary": SUMMARY,
    }), MAX_CANDIDATES, min_len=1),
})

LEG_IN = {"product": PRODUCT, "type": OPT_TYPE, "expiry": MONTH, "k": STRIKE, "side": SIDE, "qty": QTY}
FLOOR = Num(-1e12, 0)
ABS_DELTA = Num(0.01, 0.6)
CHANGE = Obj({"action": Enum(("add", "remove", "set_qty", "move_strike")), "leg_no": Num(1, MAX_LEGS, integer=True),
              **LEG_IN, "max_loss_floor_yen": FLOOR, "abs_delta": ABS_DELTA},
             frozenset({"leg_no", *LEG_IN, "max_loss_floor_yen", "abs_delta"}))
CANDIDATE_IN = Obj({"structure": Enum(STRUCTURES), "abs_delta": ABS_DELTA, "expiry": MONTH, "qty": CANDIDATE_QTY,
                    "wing_pct": Num(1, 10)}, frozenset({"abs_delta", "expiry", "qty", "wing_pct"}))
PROPOSE_INPUT = Obj({
    "target": Enum(("current", "new_tab")),
    "changes": Arr(CHANGE, MAX_CHANGES, min_len=1),
    "legs": Arr(Obj(LEG_IN, frozenset({"product", "type", "expiry", "k", "qty"})), MAX_LEGS, min_len=1),
    "candidate": CANDIDATE_IN,
}, frozenset({"changes", "legs", "candidate"}))
_LEG_IN_SCHEMA = {
    "product": {"enum": ["op", "fut_large", "fut_mini", "fut_micro"],
                "description": "op（既定）か先物（板の先物の限月）"},
    "type": {"enum": ["P", "C"], "description": "OP の種別"},
    "expiry": {"type": "string", "pattern": r"^\d{4}-\d{2}$",
               "description": "限月 YYYY-MM（OP は必須）"},
    "k": {"type": "number", "exclusiveMinimum": 0, "description": "行使価格（板にある値だけ。ツールの結果から写す）"},
    "side": {"enum": ["buy", "sell"]},
    "qty": {"type": "integer", "minimum": 1, "maximum": 100000, "description": "枚数（省略 = 1）"},
}
PROPOSE_INPUT_SCHEMA = {
    "type": "object",
    "properties": {
        "target": {"enum": ["current", "new_tab"],
                   "description": "current = 今のタブへの差分（changes）、new_tab = 新しいタブに足の丸ごと（legs）"},
        "changes": {
            "type": "array", "minItems": 1, "maxItems": MAX_CHANGES,
            "description": "target=current のとき。add（足を足す: product・type・expiry・k・side・qty。OP の k を"
                           "省いて max_loss_floor_yen か abs_delta を渡すと simulator が板から行使価格を選ぶ）・"
                           "remove（leg_no）・set_qty（leg_no・qty）・move_strike（leg_no・k）。"
                           "leg_no は position_summary.legs の leg_no"
                           "（無ければ <context> の position.legs の順に 1 から）",
            "items": {"type": "object", "additionalProperties": False, "required": ["action"],
                      "properties": {
                          "action": {"enum": ["add", "remove", "set_qty", "move_strike"]},
                          "leg_no": {"type": "integer", "minimum": 1, "maximum": MAX_LEGS},
                          **_LEG_IN_SCHEMA,
                          "max_loss_floor_yen": {
                              "type": "number", "maximum": 0,
                              "description": "add で k を省くとき: 足した後の満期の最大損失の下限（円・負）。"
                                             "満たす中で受払が最も有利な行使価格（strike_scan の best_k）"},
                          "abs_delta": {"type": "number", "minimum": 0.01, "maximum": 0.6,
                                        "description": "add で k を省くとき: OTM 側で |Δ| が最も近い行使価格"}}},
        },
        "legs": {
            "type": "array", "minItems": 1, "maxItems": MAX_LEGS,
            "description": "target=new_tab のとき（candidate と片方だけ）。新しいタブの足"
                           "（structure_candidates の候補の legs を写す）",
            "items": {"type": "object", "additionalProperties": False, "required": ["side"],
                      "properties": _LEG_IN_SCHEMA},
        },
        "candidate": {
            "type": "object", "additionalProperties": False, "required": ["structure"],
            "description": "target=new_tab のとき（legs と片方だけ）。型と短い足の |Δ| を渡すと simulator が"
                           "structure_candidates と同じ規則で板から足を作る",
            "properties": {"structure": {"enum": list(STRUCTURES), "description": STRUCTURES_TEXT},
                           "abs_delta": {"type": "number", "minimum": 0.01, "maximum": 0.6,
                                         "description": "短い足の |Δ|（省略 = 0.15。ATM の型は無視）"},
                           "expiry": {"type": "string", "pattern": r"^\d{4}-\d{2}$"},
                           "qty": {"type": "integer", "minimum": 1, "maximum": CANDIDATE_QTY_MAX},
                           "wing_pct": {"type": "number", "minimum": 1, "maximum": 10}},
        },
    },
    "required": ["target"],
    "additionalProperties": False,
}
# ---- 行使価格の理論価格（#266。ui/view/aiQuote.ts）: 任意の行使価格（板に無い遠い OTM を含む）のスマイルの IV・
# 理論価格（#264 の「周りの行から」）・気配。値の作り方と桁は画面の理論価格と同じ
QUOTE_MAX_KS = 10
STRIKE_QUOTE_INPUT = Obj({"ks": Arr(STRIKE, QUOTE_MAX_KS, min_len=1), "expiry": MONTH, "type": OPT_TYPE},
                         frozenset({"expiry", "type"}))
STRIKE_QUOTE_INPUT_SCHEMA = {
    "type": "object",
    "properties": {
        "ks": {"type": "array", "minItems": 1, "maxItems": QUOTE_MAX_KS,
               "items": {"type": "number", "exclusiveMinimum": 0},
               "description": "行使価格（円）の列。1〜10 本。板に無い行使価格も可（F の 0.3〜2 倍の範囲）"},
        "expiry": {"type": "string", "pattern": r"^\d{4}-\d{2}$",
                   "description": "限月 YYYY-MM（省略 = 今の足の最初の OP の限月、無ければ期近）"},
        "type": {"enum": ["P", "C"], "description": "種別（省略 = 行ごとに OTM 側。K < F は P、それ以外は C）"},
    },
    "required": ["ks"],
    "additionalProperties": False,
}
QUOTE_PRICE = Num(0, 1e9, nullable=True)
STRIKE_QUOTE = Obj({
    "expiry": MONTH, "sq_date": DATE, "t_days": DAYS, "forward": LEVEL,
    "rows": Arr(Obj({
        "k": LEVEL, "type": OPT_TYPE, "on_board": Bool(), "moneyness_pct": PCT, "smile_iv_pct": PCT,
        "smile_mark": Enum(("node", "interpolated", "extrapolated")), "fair_yen": QUOTE_PRICE, "fair_iv_pct": PCT,
        "fair_mark": Enum(("interpolated", "extrapolated", None)), "bid_yen": QUOTE_PRICE, "ask_yen": QUOTE_PRICE,
        "fair_position": Enum(("below_bid", "near_bid", "middle", "near_ask", "above_ask", "above_bid", "below_ask",
                               None)),
        "iv_unstable": Nullable(Bool()),
    }), QUOTE_MAX_KS, min_len=1),
})

PROPOSE_POSITION = Obj({
    "target": Enum(("current", "new_tab")),
    "diff": Arr(Obj({"change": Enum(("add", "remove", "qty", "strike")),
                     "leg_no": Num(1, MAX_LEGS, integer=True, nullable=True), **LEG_ID, "entry_yen": ENTRY,
                     "quoted": Bool(), "from_qty": QTY, "from_k": LEVEL, "picked_by": Enum(("floor", "delta"))},
                    LEG_OPTIONAL | {"from_qty", "from_k", "picked_by"}), MAX_LEGS, min_len=1),
    "legs_before": Arr(Obj(LEG_ID, LEG_OPTIONAL), MAX_LEGS),
    "before": Nullable(SUMMARY),
    "after": SUMMARY,
})


def _spec(name, description, result, input_shape=NO_INPUT, input_schema=None) -> ToolSpec:
    return ToolSpec(name=name, description=description, input_shape=input_shape, result_shape=result,
                    input_schema=NO_INPUT_SCHEMA if input_schema is None else input_schema)


REGISTRY: Registry = {t.name: t for t in (
    _spec("position_summary",
          "今のポジションの要約（画面の指標と同じ計算）。足ごとの売買・枚数・建値・IV（%）・Δ、"
          "受取 / 支払 / 差し引き / 手数料（円）、満期の最大利益・最大損失（円）とその原資産・無限か"
          "（無限なら max_*_yen は null。そのとき有限の put 側の値は put_side_max_*。"
          "これは最大損失・最大利益ではない）、"
          "損益分岐点、今の合計グリーク（Δ はラージ枚と"
          "ミニ枚、Γ は原資産 100 円あたりの Δ の変化、Θ は円 / 日、V は円 / IV 1pt）、今のシナリオの点の損益。"
          "診断では最初の <context> の precomputed に入っている", POSITION_SUMMARY),
    _spec("tail_table",
          "急落のテール表（画面のテール表と同じ）。原資産 −5・−10・−20・−30・−40% の行ごとに、SQ（満期）の損益と、"
          "今のシナリオの日数・IV での損益（円）、受取（または掛け金）に対する倍率、資金があれば必要証拠金と"
          "余力（円）と"
          "その出どころ（margin_source = jscc_refit は JSCC のシナリオの当て直し、estimate は概算）",
          TAIL_TABLE),
    _spec("margin_summary",
          "証拠金（画面の証拠金のタイルと同じ）。今は JSCC の VaR 証拠金の計算（now.source = jscc。基準日は"
          " now.jscc_business_date = 前営業日の清算値で 1 日固定）。基準日の JSCC のデータが使えないとき（平日"
          "17:00〜18:30 など）の今は now.source = jscc_refit で、直近の使える日（now.jscc_business_date。基準日より前も"
          "ある。10 営業日まで）の JSCC のシナリオで今を推定した値（正確な値ではない）。シナリオの点と追証の水準は、"
          "その日の JSCC のシナリオを"
          "動かした先に当て直した推定（point.source = jscc_refit）。JSCC のデータが無いときは概算"
          "（source = estimate。格子の最悪値）。今とシナリオの点の必要証拠金・所要額・NOV・"
          "余力（円。資金が未設定なら null）・何倍まで建てられるか、"
          "追証の水準（余力が 0 になる原資産。資金があるとき）、"
          "前提（値動き幅 R・IV の上げ / 下げ・掛け目の %）", MARGIN_SUMMARY),
    _spec("scenario_grid",
          "シナリオの格子。原資産の変化 dx_pct（−10・−5・−3・0・+3・+5・+10%）× IV の平行移動 iv_shift_pt"
          "（−5・0・+5・+10pt）× 経過日数 days（0・今のシナリオの日数・最遠の SQ の前日）の損益（円）。"
          "pnl_yen[日数][原資産][IV] の順。β・スキューは今のシナリオの値", SCENARIO_GRID),
    _spec("smile_position",
          "スマイルと足の IV。限月ごとの F・ATM の行使価格と IV（%）・残存日数・ATM と ±5% の IV の差（pt。スキューの"
          "傾き）、足ごとの行使価格の F に対する位置（%）・足の IV と ATM の IV の差（pt）", SMILE_POSITION),
    _spec("evaluate_scenario",
          "任意のシナリオの点の評価（画面の損益グラフ・指標と同じ計算）。"
          "原資産（dx_pct か x）・経過日数・IV の平行移動・"
          "スキューを指定すると、その点の損益（指定日と満期。円）・合計グリーク・足ごとの損益と IV を返す。"
          "<context> や他のツールに無い条件の数字が要るときに呼ぶ", EVALUATE_SCENARIO, EVAL_INPUT, EVAL_INPUT_SCHEMA),
    _spec("technicals",
          "日経225 先物（ラージ・期近）の週足・日足・4 時間足のテクニカル指標（画面の先物推移の段と同じ計算）。"
          "RSI・MACD（円）・スロー・ストキャスティクスの今の値・直近 20 本・"
          "期間は利用者の設定（params。既定 RSI 14・MACD 12/26/9・ストキャスティクス 14/3/3・EMA 5/25/75。"
          "書くときは params の期間を添える）・"
          "ゾーン（high / low / mid）と続いた本数・シグナル交差から何本目、"
          "ema = EMA 短期・中期・長期の値（ema_x）と終値との距離（dist_yen = 終値 − EMA、dist_pct）・"
          "並び順 order（up = 短 > 中 > 長 の上向きのパーフェクトオーダー、down = 下向き、mixed = それ以外。"
          "足りない足では null）と続いた本数・組ごとの直近の交差（shorter_above = 短い方が上、何本目）、"
          "base_rates = 今と同じ状態だった過去の足の horizon_bars 本先の騰落率の分布"
          "（件数 n・中央値・p10・p90 の %。all は条件なし）。insufficient は件数 20 未満。"
          "足は期近のつなぎ足（調整なし）で限月交代の跳びが指標に入る。交代をまたぐ窓は基準率から除く（rolls_excluded）。"
          "instrument が index のときは日経225 の値（指数の足）で先物の値ではなく、"
          "限月をまたぐ窓を除かない（rolls_excluded は 0）。"
          "最新の足は確定前のことがあり（last_bar_may_be_partial）、今の値は確定値として扱わない", TECHNICALS,
          TECHNICALS_INPUT, TECHNICALS_INPUT_SCHEMA),
    _spec("iv_stats",
          "IV（日経225 オプションの 30 日固定の ATM IV。IV 推移の画面と同じ値）の過去の統計と、原資産の動きとの関係"
          "（画面の追証マップの過去の点と同じ日次の値。取引日の日中の終値、全期間）。"
          "data = 期間・今の IV（now_source: intraday = 今の値、daily_close = 今の値が読めず最後の確定日 last_d の"
          "終値で代えた）・provisional_closes = まだ確定していない日（夕方・夜間の当日）の終値を 1 時間足で近似した値。"
          "level = 今の IV の分位（1y / 3y / all の日次の終値の中で今以下の割合 percentile_pct）と分布、"
          "1・5・20 取引日前（起点の日 from_d）からの変化（pt・%）とその変化の過去の中での分位。"
          "spikes = 直近 10 取引日の最低から rise_threshold_pct 以上の上昇を起点にした過去のスパイク: 山までの日数・"
          "半分戻し（days_to_half）・9 割戻し（days_to_90pct。次のスパイクの起点の前まで）までの日数（山から数える。"
          "データのある取引日）の分布と、9 割は戻らなかった回の数（not_retraced_90pct。9 割戻しの分布に入らない）、"
          "山から 5・10・20 取引日後の IV の変化（%）、新しい順の最大 8 回（ongoing = 戻し切っていない）、"
          "今がスパイクの中か（now_in_spike）。"
          "moves = 2 営業日の原資産（同じ限月のフォワード）の変化の分布と、変化の区分ごとの IV の変化"
          "（% と pt。区分の境ちょうどは大きさの大きい側 = −8% ちょうどは −8% 以下、+5% ちょうどは +5% 以上、"
          "−1〜+1 は両端を含まない）、直近の 2 日、β の実測（down_pt / up_pt / all_pt = "
          "原資産 1% の下げあたりの IV の上昇 pt。ATM の IV の反応で、シナリオの β（実測の形の倍率）とは"
          "単位も量も違う。全期間と直近 1 年）。組は日をずらして"
          "重なる（overlapping）。"
          "hv = 実現ボラ（HV。1 営業日の対数変化の 5・20・60 本、年 245 取引日）と、同じ日の IV − HV（pt）、"
          "IV − HV20 の過去の中での分位。insufficient は件数が少ない（スパイク 5 回未満・区分 20 組未満）。"
          "分位・分布は過去の集計で予想ではない", IV_STATS, IV_STATS_INPUT, IV_STATS_INPUT_SCHEMA),
    _spec("strike_scan",
          "ヘッジ・調整の足の探索（#139）。今のポジションに 1 本の OP の足（種別・売買・限月・枚数）を足したときの、"
          "板の行使価格（両気配の行）ごとの結果: 建値・足の受払（leg_premium_yen。負は支払）・足した後の満期の"
          "最大損失（円。無限なら max_loss_unbounded）・必要証拠金・Δ（ラージ / ミニ）。max_loss_floor_yen を"
          "渡すと行ごとに満たすか（meets_floor）と、満たす中で受払が最も有利な行（best_k）。before は今の要約。"
          "行は最大 25（下限の境の周り）", STRIKE_SCAN, STRIKE_SCAN_INPUT, STRIKE_SCAN_INPUT_SCHEMA),
    _spec("strike_quote",
          "行使価格ごとの理論価格と気配（#266）。任意の行使価格（板に無い遠い OTM も可。<context> のスマイルの 11 点"
          "（m = ln(K/F) が ±0.2）の外も）について: 板にある行か（on_board）・F に対する位置（moneyness_pct）・"
          "スマイルの IV（今の線。smile_iv_pct。smile_mark = 節点 node / 補間 / 外挿）・"
          "理論価格（fair_yen。円。画面の「理論価格（周りの行から）」と同じ = その行の気配を使わず、周りの気配の"
          "狭い行のスマイルの IV で Black-76。100 円未満は小数 1 桁、以上は整数。呼値に丸めない）と使った IV"
          "（fair_iv_pct。今の線の IV とは違いうる）・fair_mark（extrapolated = 周りの狭い行の外側で確からしさが"
          "落ちる）、その行の気配（bid_yen・ask_yen。無ければ null）と理論価格の気配の中の位置（fair_position: "
          "below_bid / near_bid（幅の 1/3 まで）/ middle / near_ask（2/3 から）/ above_ask、片側だけなら "
          "above_bid / below_ask、気配が無ければ null）、iv_unstable（その行の OTM 側が IV 不安定 = 分解能の帯 > "
          "5pt か ask ≤ 5 円。板に無い行は null）。薄い行・遠い OTM の妥当な値段を聞かれたらこれを呼ぶ",
          STRIKE_QUOTE, STRIKE_QUOTE_INPUT, STRIKE_QUOTE_INPUT_SCHEMA),
    _spec("structure_candidates",
          "組み合わせの候補（#139）。型を指定すると、simulator が板の両気配の行から短い足の |Δ| 0.10・0.15・0.20・"
          "0.25・0.30 で候補（最大 5 つ。id c1〜）を作り、単体で評価する: 足（行使価格・建値）・損益分岐・"
          "原資産 ±10・20% の SQ 損益（shocks）・summary（受払・満期の最大利益 / 最大損失（無限なら null と"
          "*_unbounded）・必要証拠金・余力・何倍・Δ・Θ・V・追証の水準 call_levels_x（資金があるとき）・"
          "形の幅（put_width_x・call_width_x = 縦の幅、short_gap_x = 売りの put と call の間。円、"
          "決まらなければ null。幅は行使価格を引き算せずにここから写す））。行使価格は自分で選ばず、ここの候補から選ぶ",
          CANDIDATES, CANDIDATES_INPUT, CANDIDATES_INPUT_SCHEMA),
    _spec("propose_position",
          "ポジションの提案を画面のカードにする（#139）。target=current は今のタブへの差分（changes）、new_tab は"
          "新しいタブの足（legs か candidate）。行使価格は自分で決めない: 結果の値を写すか、k を省いて"
          " max_loss_floor_yen / abs_delta / candidate で simulator に板から選ばせる。"
          "画面が今の板で検査（板に無い限月・行使価格は error）し、差分（diff）と前 → 後の要約（満期の最大損失・"
          "必要証拠金・Δ・追証の水準・形の幅 put_width_x / call_width_x / short_gap_x など。before / after）"
          "を返す。利用者はカードのボタンで反映し、元に戻せる",
          PROPOSE_POSITION, PROPOSE_INPUT, PROPOSE_INPUT_SCHEMA),
)}


def definitions(registry: Registry) -> list[dict]:
    """送る tools（名前の順。毎回同じバイト列にして prompt caching の前置きを保つ）"""
    return [registry[name].definition() for name in sorted(registry)]
