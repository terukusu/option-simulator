"""optionchan の BigQuery との契約（AC25・#79 AC1）: API が読むテーブル関数・ビュー・表と、使う列・型をここ 1 か所に
宣言する。

- 照合は tests/test_contract.py（optionchan の固定コミット = api/contract/optionchan_commit.txt の
  schema/tokyo/*.json・schema/cm/atm_cm_iv.json と。CI はリポジトリ変数 OPTIONCHAN_REPO があるときだけ）と
  tests/test_sql_bq.py（OPTIONCHAN_BQ_TEST=1 のときの dry run の結果の列）
- sql/<query>.sql はここに宣言した列だけを、この順で SELECT する（SELECT * を使わない。test_contract が検査）。
  集計して返すクエリ（atm_cm_iv・atm_cm_daily）は、結果の列を OUTPUTS に別に宣言する（dry run の列の比較に使う）
- 型の名前は BigQuery の schema JSON の表記（INTEGER / FLOAT / BOOLEAN / ...）
"""

from dataclasses import dataclass, field


@dataclass(frozen=True)
class Relation:
    """optionchan の 1 つのテーブル関数 / ビュー"""

    name: str  # optionchan_tokyo の中の名前
    # optionchan の schema/ からの相対パス（テーブル関数は元のテーブルの列をそのまま返すので、元のテーブルの JSON）
    schema_file: str
    columns: tuple[tuple[str, str], ...]  # (列, 型)。SQL の SELECT の順
    required: frozenset[str]  # コードが非 NULL を前提にする列（schema で REQUIRED であること）
    # 配列の列（schema で REPEATED であること。#382 の pnl・scenarios）。それ以外の列は REPEATED でないこと
    repeated: frozenset[str] = field(default_factory=frozenset)
    # optionchan の固定コミットにまだ無い表（依頼中。#387 の jscc_factor = optionchan #168）。schema との照合を飛ばす。
    # optionchan の PR がマージされたら固定コミットを上げて False にする（tests/test_contract.py）
    pending: bool = False


RELATIONS = {
    "latest_runs": Relation(
        name="latest_runs",
        schema_file="tokyo/ingest_runs.json",
        columns=(("snapshot_at", "TIMESTAMP"), ("rows_option", "INTEGER"), ("finished_at", "TIMESTAMP")),
        required=frozenset({"snapshot_at", "rows_option", "finished_at"}),
    ),
    "option_price": Relation(
        name="option_price_latest",
        schema_file="tokyo/option_price.json",
        columns=(
            ("type", "INTEGER"),
            ("target_price", "INTEGER"),
            ("last_trading_day", "DATE"),
            ("bid", "INTEGER"),
            ("ask", "INTEGER"),
            ("bid_iv", "FLOAT"),
            ("ask_iv", "FLOAT"),
            ("price", "INTEGER"),
            ("price_time", "DATETIME"),
            ("iv", "FLOAT"),
            ("delta", "FLOAT"),
            ("gamma", "FLOAT"),
            ("theta", "FLOAT"),
            ("vega", "FLOAT"),
            ("quotation", "INTEGER"),
            ("quotation_date", "DATE"),
            ("volume", "INTEGER"),
            ("positions", "INTEGER"),
            ("is_atm", "BOOLEAN"),
            ("created_at", "TIMESTAMP"),
        ),
        required=frozenset({"target_price", "last_trading_day", "created_at"}),
    ),
    "future_price": Relation(
        name="future_price_latest",
        schema_file="tokyo/future_price.json",
        columns=(("price", "FLOAT"), ("price_time", "DATETIME"), ("contract_month", "DATE")),
        required=frozenset({"contract_month"}),
    ),
    "spot_price": Relation(
        name="spot_price_latest",
        schema_file="tokyo/spot_price.json",
        columns=(("price", "FLOAT"), ("price_time", "DATETIME")),
        required=frozenset(),
    ),
    "trading_calendar": Relation(
        name="trading_calendar_latest",
        schema_file="tokyo/trading_calendar.json",
        columns=(
            ("version_at", "TIMESTAMP"),
            ("calendar_date", "DATE"),
            ("is_trading_day", "BOOLEAN"),
            ("status", "STRING"),
            ("name", "STRING"),
            ("covered_until", "DATE"),
            ("listed_until", "DATE"),
        ),
        required=frozenset({"version_at", "calendar_date", "is_trading_day", "covered_until", "listed_until"}),
    ),
    # 30 日固定の ATM IV（#79）。表（テーブル関数は無い）。月パーティション（created_at）で requirePartitionFilter は
    # false なので、sql/atm_cm_iv.sql の created_at の半開区間の絞りは tests/test_atm_iv.py の静的検査で守る（4.1）
    "atm_cm_iv": Relation(
        name="atm_cm_iv",
        schema_file="cm/atm_cm_iv.json",
        columns=(("created_at", "TIMESTAMP"), ("iv30", "FLOAT")),
        required=frozenset({"created_at"}),
    ),
    # 日次の値（/api/atm_daily、#152）。同じ表 atm_cm_iv から日中の終値の iv30 と 1 / 2 限月のフォワード・最終取引日・
    # ATM IV（m1_iv・m2_iv。#307 の再生の倍率）を読む（method・*_days は読まない）。created_at の半開区間の絞りは
    # tests/test_atm_daily.py の静的検査で守る
    "atm_cm_daily": Relation(
        name="atm_cm_iv",
        schema_file="cm/atm_cm_iv.json",
        columns=(
            ("created_at", "TIMESTAMP"),
            ("iv30", "FLOAT"),
            ("m1_last_trading_day", "DATE"),
            ("m1_forward", "FLOAT"),
            ("m2_last_trading_day", "DATE"),
            ("m2_forward", "FLOAT"),
            ("m1_iv", "FLOAT"),
            ("m2_iv", "FLOAT"),
        ),
        required=frozenset({"created_at"}),
    ),
    # 先物推移（/api/future_bars、#190）。future_price と同じテーブル関数を範囲で読む（範囲の全スナップショット）。
    # 足は sql/future_bars.sql が price_time で束ねる。contract_month は照合のログだけ（限月は取引カレンダーから求める）
    "future_bars": Relation(
        name="future_price_latest",
        schema_file="tokyo/future_price.json",
        columns=(("created_at", "TIMESTAMP"), ("price", "FLOAT"), ("price_time", "DATETIME"),
                 ("contract_month", "DATE")),
        required=frozenset({"created_at", "contract_month"}),
    ),
    # 銘柄の推移（/api/option_bars、#319）。optionchan が全銘柄を 1 時間足に束ねた表（optionchan のリポジトリの #161）。
    # 表（テーブル関数は無い）。パーティション = last_trading_day の月（requirePartitionFilter: true）、クラスタ =
    # target_price, type, started_at。sql/option_bars.sql の last_trading_day・target_price・type の等号と started_at の
    # 半開区間の絞りは tests/test_option_bars.py の静的検査で守る（4.1）。trade_open/high/low・volume・positions・
    # snapshots は第 1 弾では読まない
    "option_bars": Relation(
        name="option_price_hourly",
        schema_file="tokyo/option_price_hourly.json",
        columns=(
            ("started_at", "TIMESTAMP"),
            ("mid_open", "FLOAT"),
            ("mid_high", "FLOAT"),
            ("mid_low", "FLOAT"),
            ("mid_close", "FLOAT"),
            ("bid_close", "INTEGER"),
            ("ask_close", "INTEGER"),
            ("bid_iv_close", "FLOAT"),
            ("ask_iv_close", "FLOAT"),
            ("trade_close", "INTEGER"),
            ("iv_close", "FLOAT"),
            ("last_at", "TIMESTAMP"),
        ),
        required=frozenset({"started_at"}),
    ),
    # JSCC の VaR パラメータ（/api/jscc_scenarios、#382。optionchan の #164）。4 表とも business_date
    # （JSCC の営業日）の日パーティション。sql/jscc_*.sql は business_date = @d の等号と file_version = '1600' で
    # 絞る（tests/test_jscc.py の静的検査）。取り込みの記録で status = 'succeeded' の最新の jscc_run_id を選び、
    # ほかの 3 表の jscc_run_id と照らす
    "jscc_runs": Relation(
        name="jscc_ingest_runs",
        schema_file="tokyo/jscc_ingest_runs.json",
        columns=(("jscc_run_id", "STRING"), ("status", "STRING"), ("finished_at", "TIMESTAMP")),
        required=frozenset({"jscc_run_id", "status", "finished_at"}),
    ),
    # シナリオの並び（1 日 1 行）。scenarios の 0 始まりの添字が jscc_var_scenario.pnl の添字
    "jscc_scenario_set": Relation(
        name="jscc_var_scenario_set",
        schema_file="tokyo/jscc_var_scenario_set.json",
        columns=(("jscc_run_id", "STRING"), ("scenarios", "RECORD")),
        required=frozenset({"jscc_run_id"}),
        repeated=frozenset({"scenarios"}),
    ),
    # VaRParameter のレコード 0（集計グループごとの信頼水準・ストレスの本数）。params（レコード 1・2 の係数）は読まない
    "jscc_parameter": Relation(
        name="jscc_var_parameter",
        schema_file="tokyo/jscc_var_parameter.json",
        columns=(("jscc_run_id", "STRING"), ("aggregation_group", "STRING"), ("record_id", "INTEGER"),
                 ("confidence_level", "FLOAT"), ("stress_scenario_number", "INTEGER")),
        required=frozenset({"jscc_run_id", "aggregation_group", "record_id"}),
    ),
    # 銘柄ごとのシナリオの値（require_partition_filter。1 日 約 131 MiB）。pnl は 1 枚あたりの円（Contract Size を掛けた
    # 後の値なので掛けない。先物はシナリオの損益、OP はシナリオ後の評価額）。price は清算値段（OP の NOV_清算）。
    # instrument_code・margin_*_jscc は読まない（銘柄は属性で引く）
    "jscc_scenario": Relation(
        name="jscc_var_scenario",
        schema_file="tokyo/jscc_var_scenario.json",
        columns=(
            ("jscc_run_id", "STRING"),
            ("product_code", "STRING"),
            ("contract_type", "STRING"),
            ("put_call_type", "STRING"),
            ("contract_period_code", "STRING"),
            ("strike_price", "NUMERIC"),
            ("contract_size", "INTEGER"),
            ("aggregation_group", "STRING"),
            ("price", "FLOAT"),
            ("pnl", "INTEGER"),
        ),
        required=frozenset({"jscc_run_id", "product_code", "contract_type", "contract_period_code",
                            "contract_size", "aggregation_group"}),
        repeated=frozenset({"pnl"}),
    ),
    # 清算値段から作る前営業日の板（/api/settlement_chain、#415。K20）。jscc_scenario と同じ表の部分集合（pnl・
    # contract_size・aggregation_group を読まない = 1 日 約 1.1 MB）。price は清算値段（OP の NOV_清算・先物の清算値段）
    "jscc_settlement": Relation(
        name="jscc_var_scenario",
        schema_file="tokyo/jscc_var_scenario.json",
        columns=(
            ("jscc_run_id", "STRING"),
            ("product_code", "STRING"),
            ("contract_type", "STRING"),
            ("put_call_type", "STRING"),
            ("contract_period_code", "STRING"),
            ("strike_price", "NUMERIC"),
            ("price", "FLOAT"),
        ),
        required=frozenset({"jscc_run_id", "product_code", "contract_type", "contract_period_code"}),
    ),
    # 遡り（#387）: 基準日から JSCC_FACTOR_RANGE_DAYS 暦日の取り込みの記録（日ごとの succeeded の run_id）。
    # 清算値の板（#415）も今日から SETTLEMENT_SEARCH_DAYS 暦日で使う
    "jscc_runs_range": Relation(
        name="jscc_ingest_runs",
        schema_file="tokyo/jscc_ingest_runs.json",
        columns=(("business_date", "DATE"), ("jscc_run_id", "STRING"), ("status", "STRING"),
                 ("finished_at", "TIMESTAMP")),
        required=frozenset({"business_date", "jscc_run_id", "status", "finished_at"}),
    ),
    # 遡り（#387）: 同じ範囲の当て直しの表の日・限月ごとの推定の質（配列の列を読まない）
    "jscc_factor_quality": Relation(
        name="jscc_var_scenario_factor",
        schema_file="tokyo/jscc_var_scenario_factor.json",
        columns=(("business_date", "DATE"), ("jscc_run_id", "STRING"), ("product_code", "STRING"),
                 ("contract_period_code", "STRING"), ("check_median_rel", "FLOAT")),
        required=frozenset({"business_date", "jscc_run_id", "product_code", "contract_period_code"}),
    ),
    # 当て直しの r・g（#387。optionchan #168 が jscc_var_scenario から毎日当てはめる派生の表。
    # 1 行 = 日 × 商品 × 限月）。r は限月の先物の対数リターン（長さ = シナリオの本数。添字は pnl と同じ）、
    # g は 13 節点の IV の対数変化（13 × 本数。シナリオごとに 13 個ずつ）、nodes は z の節点。先物だけの限月の行は
    # g・nodes が空。check_median_rel / check_p90_rel は基準の状態で当て直した 1 枚の売りの ES と JSCC の値の相対誤差
    # （比。中央値・90 パーセンタイル）で、画面が限月ごとの推定の質として出し、中央値が大きい限月は格子に戻す。
    # forward は基準日のその行の F で、画面が急変の係数の x = ln(F_S / F_基準) に使う（#395）
    "jscc_factor": Relation(
        name="jscc_var_scenario_factor",
        schema_file="tokyo/jscc_var_scenario_factor.json",
        columns=(
            ("jscc_run_id", "STRING"),
            ("product_code", "STRING"),
            ("contract_period_code", "STRING"),
            ("forward", "FLOAT"),
            ("nodes", "FLOAT"),
            ("r", "FLOAT"),
            ("g", "FLOAT"),
            ("check_median_rel", "FLOAT"),
            ("check_p90_rel", "FLOAT"),
        ),
        required=frozenset({"jscc_run_id", "product_code", "contract_period_code", "forward"}),
        repeated=frozenset({"nodes", "r", "g"}),
    ),
}

# 集計して返すクエリの結果の列（名前 → (列, 型)。dry run の job.schema と比べる）。無いクエリは RELATIONS の columns
OUTPUTS: dict[str, tuple[tuple[str, str], ...]] = {
    "atm_cm_iv": (
        ("started_at", "TIMESTAMP"),
        ("open", "FLOAT"),
        ("high", "FLOAT"),
        ("low", "FLOAT"),
        ("close", "FLOAT"),
        ("last_at", "TIMESTAMP"),
    ),
    "atm_cm_daily": (
        ("day", "DATE"),
        ("close_at", "TIMESTAMP"),
        ("iv30", "FLOAT"),
        ("m1_last_trading_day", "DATE"),
        ("m1_forward", "FLOAT"),
        ("m2_last_trading_day", "DATE"),
        ("m2_forward", "FLOAT"),
        ("m1_iv", "FLOAT"),
        ("m2_iv", "FLOAT"),
    ),
    "future_bars": (
        ("started_at", "TIMESTAMP"),
        ("open", "FLOAT"),
        ("high", "FLOAT"),
        ("low", "FLOAT"),
        ("close", "FLOAT"),
        ("last_at", "TIMESTAMP"),
        ("contract_month", "DATE"),
    ),
}

# クエリの名前（sql/<name>.sql）→ 読む Relation のキー。名前は RELATIONS と同じ
QUERY_NAMES = tuple(RELATIONS)


def column_names(query: str) -> tuple[str, ...]:
    return tuple(c for c, _ in RELATIONS[query].columns)


def output_columns(query: str) -> tuple[tuple[str, str], ...]:
    """クエリの結果の列（dry run の列の比較に使う）"""
    return OUTPUTS.get(query, RELATIONS[query].columns)
