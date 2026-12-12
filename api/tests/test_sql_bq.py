"""API の SQL を BigQuery で dry run する検査（AC-4・AC-8 の手元分。課金 0）。

CI では動かさない（BigQuery の認証が要る）。手元で（ADC。gcloud の構成は CLOUDSDK_ACTIVE_CONFIG_NAME 等で渡す）:
    OPTIONCHAN_BQ_TEST=1 OPTIONCHAN_BQ_PROJECT=<PROJECT_ID> uv run --locked pytest -q tests/test_sql_bq.py
データセットは OPTIONCHAN_BQ_DATASET（既定 optionchan_tokyo）、ロケーションは OPTIONCHAN_BQ_LOCATION。

- 実際の runner と同じ SQL・パラメータの型で dry_run=True・use_query_cache=False のジョブを作る
- 見積もり（total_bytes_processed）が 512 MiB 以下（atm_cm_iv・future_bars は 64 MiB 以下、atm_cm_daily は
  128 MiB 以下。値は -s で表示。PR に記録する）
- 結果の列名・型が contract.py の宣言（集計するクエリは OUTPUTS）と一致（dry run の job.schema）
- option_bars（#319 AC 3）は前月の取引最終日の銘柄の一生（101 日。パーティション 1 個）。上限は 64 MiB
- jscc_*（#382）は数日前の平日の 1 日のパーティション。jscc_scenario は限月の全行（約 131 MiB）で上限は 256 MiB。
  jscc_settlement（#415）は pnl を除く 7 列（約 1.1 MB）で上限は 64 MiB
- atm_cm_iv（#79 AC6）・future_bars（#190 AC-3）は足ごとの最大の範囲（1m 3 日・1h 100 日・1d 400 日 + 読み足しの
  11 日）でも見る
"""

import os
from datetime import UTC, datetime, timedelta

import pytest

from simulator_api import atm_daily, atm_iv, bq, contract, future_bars, option_bars
from simulator_api import settings as st

PROJECT = os.environ.get("OPTIONCHAN_BQ_PROJECT", "")
DATASET = os.environ.get("OPTIONCHAN_BQ_DATASET", "optionchan_tokyo")
LOCATION = os.environ.get("OPTIONCHAN_BQ_LOCATION", "asia-northeast1")

pytestmark = pytest.mark.skipif(
    os.environ.get("OPTIONCHAN_BQ_TEST") != "1" or not PROJECT,
    reason="OPTIONCHAN_BQ_TEST=1 と OPTIONCHAN_BQ_PROJECT のときだけ",
)

MiB = 1024**2


@pytest.fixture(scope="module")
def runner():
    cfg = st.Settings(project=PROJECT, dataset=DATASET, location=LOCATION)
    return bq.BigQueryRunner(cfg)


def jscc_params(now):
    """JSCC の 4 表（#382）: 書き終わった営業日（今日の 3 日前から遡った最初の平日。祝日なら行は無いが見積もりは同じ =
    1 日のパーティション）と、その月の限月（YYYYMM の int）"""
    d = now.astimezone(option_bars.JST).date() - timedelta(days=3)
    while d.weekday() >= 5:
        d -= timedelta(days=1)
    return {"d": d, "cp": d.year * 100 + d.month}


def params(name, now):
    if name == "trading_calendar":
        return {}
    if name.startswith("jscc_"):
        p = jscc_params(now)
        if name in ("jscc_runs_range", "jscc_factor_quality"):  # 遡りの範囲（#387）
            return {"d0": p["d"] - timedelta(days=st.JSCC_FACTOR_RANGE_DAYS), "d": p["d"]}
        return p if name == "jscc_scenario" else {"d": p["d"]}
    if name == "atm_cm_iv":
        return atm_iv_params("1h", now)
    if name == "future_bars":  # 1d の最大（400 日 + 読み足し。#190 AC-3）
        return future_bars_params("1d", now)
    if name == "option_bars":
        return option_bars_params(now)
    if name == "atm_cm_daily":  # 全期間（#152。確定した範囲の終わりまで）
        start_at, end_at = atm_daily.read_window(atm_daily.settled_end(now))
        return {"start_at": start_at, "end_at": end_at}
    if name == "latest_runs":
        return {"start_at": now - timedelta(days=st.SEARCH_DAYS), "end_at": now + timedelta(seconds=1)}
    # 1 秒の窓。日中の後半（UTC の日の終わりに近い時刻 = 同じパーティションに日中 + 夜間 + 翌朝が入る）を見る。
    # 当日（書き込み中）のパーティションは dry run の見積もりが小さく出るので前日にする
    at = (now - timedelta(days=1)).replace(hour=6, minute=40, second=0, microsecond=0)  # JST 15:40
    return {"start_at": at, "end_at": at + timedelta(seconds=1)}


def atm_iv_params(tf, now):
    """右端の end（明日の UTC の 0 時）から足ごとの最大の日数（1d は読み足し込み）"""
    _, max_days, _ = st.ATM_IV_TIMEFRAMES[tf]
    end = atm_iv.right_edge(now)
    req = atm_iv.AtmIvRequest(tf, end - timedelta(days=max_days), end)
    start_at, end_at, step = atm_iv.read_window(req, now)
    return {"start_at": start_at, "end_at": end_at, "step": step}


def future_bars_params(tf, now):
    _, max_days, _ = st.ATM_IV_TIMEFRAMES[tf]
    end = atm_iv.right_edge(now)
    req = atm_iv.AtmIvRequest(tf, end - timedelta(days=max_days), end)
    start_at, end_at, step, _ = future_bars.read_window(req, now)
    return {"start_at": start_at, "end_at": end_at, "step": step}


def option_bars_params(now):
    """前月（書き終わった最新のパーティション）の 1 日を取引最終日とする架空の銘柄（K・put）の一生。パーティションは
    last_trading_day の月なので、日付・K は見積もりに効かない（月の 1 日でよい）"""
    first = now.astimezone(option_bars.JST).date().replace(day=1)
    ltd = (first - timedelta(days=1)).replace(day=1)
    req = option_bars.OptionBarsRequest(ltd, 30000, 2, "1h")
    start_at, end_at = option_bars.read_window(req)
    return {"ltd": ltd, "k": req.k, "type": req.type, "start_at": start_at, "end_at": end_at}


def dry_run(runner, name, query_params, label, record_property):
    from google.cloud import bigquery

    cfg = runner.job_config(name, query_params)
    cfg.dry_run = True
    cfg.use_query_cache = False
    assert isinstance(cfg, bigquery.QueryJobConfig)
    job = runner.client.query(runner.sql[name], job_config=cfg, location=LOCATION)
    nbytes = job.total_bytes_processed
    record_property("bytes", nbytes)
    print(f"dry run {label}: {nbytes} bytes ({nbytes / MiB:.2f} MiB)")
    assert nbytes <= runner.maximum_bytes_billed(name) <= st.MAX_BYTES_BILLED_LIMIT
    schema = [(f.name, f.field_type) for f in (job.schema or [])]
    assert schema, f"{name}: dry run の結果の列が取れない"
    assert schema == list(contract.output_columns(name))


@pytest.mark.parametrize("name", contract.QUERY_NAMES)
def test_dry_run(runner, name, record_property):
    if contract.RELATIONS[name].pending:
        pytest.skip(f"{name} の表は optionchan にまだ無い（依頼中。#387）")
    now = datetime.now(UTC).replace(microsecond=0)
    dry_run(runner, name, params(name, now), name, record_property)


@pytest.mark.parametrize("tf", tuple(st.ATM_IV_TIMEFRAMES))
def test_atm_cm_iv_max_range_dry_run(runner, tf, record_property):
    now = datetime.now(UTC).replace(microsecond=0)
    p = atm_iv_params(tf, now)
    days = (p["end_at"] - p["start_at"]).days
    dry_run(runner, "atm_cm_iv", p, f"atm_cm_iv {tf} {days} 日", record_property)
    assert runner.maximum_bytes_billed("atm_cm_iv") == 64 * MiB


def test_atm_cm_daily_cap_is_128mib(runner):
    assert runner.maximum_bytes_billed("atm_cm_daily") == 128 * MiB


@pytest.mark.parametrize("tf", tuple(st.ATM_IV_TIMEFRAMES))
def test_future_bars_max_range_dry_run(runner, tf, record_property):
    now = datetime.now(UTC).replace(microsecond=0)
    p = future_bars_params(tf, now)
    days = (p["end_at"] - p["start_at"]).days
    dry_run(runner, "future_bars", p, f"future_bars {tf} {days} 日", record_property)
    assert runner.maximum_bytes_billed("future_bars") == 64 * MiB


def test_option_bars_cap_is_64mib(runner):
    assert runner.maximum_bytes_billed("option_bars") == 64 * MiB


def test_jscc_caps(runner):
    # jscc_var_scenario は 1 日のパーティション全部（約 131 MiB。#382）を読むので 256 MiB、ほかの 3 つは 64 MiB
    assert runner.maximum_bytes_billed("jscc_scenario") == 256 * MiB
    for name in ("jscc_runs", "jscc_scenario_set", "jscc_parameter", "jscc_factor", "jscc_runs_range",
                 "jscc_factor_quality", "jscc_settlement"):
        assert runner.maximum_bytes_billed(name) == 64 * MiB
