"""API の設定（環境変数）と、判定・キャッシュ・AI の中継の定数（docs/design.md 7.2・7.3・8.3・13.4）。

プロジェクト ID は必須（既定値なし。リポジトリに利用者個人の設定を入れないため）。
データセット・ロケーション・上限は汎用の既定値を持つ。
"""

import os
import re
from dataclasses import dataclass, field
from datetime import time
from pathlib import Path

from .aws_sigv4 import AwsCredentials

# BigQuery のプロジェクト ID / データセット名として許す形（SQL の識別子に埋めるので厳密に検査する）
# ドメイン付きのプロジェクト ID（example.com:my-project）も受け付ける。バッククォート・空白・ドットの連続等は拒否
_PROJECT_RE = re.compile(r"^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*:)?"
                         r"[a-z][a-z0-9-]{4,28}[a-z0-9]$")
_DATASET_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]{0,1023}$")
_LOCATION_RE = re.compile(r"^[A-Za-z0-9-]{2,40}$")
_INT_RE = re.compile(r"^[0-9]{1,20}$")

MiB = 1024**2
# 1 ジョブのクエリ量の上限（既定かつ最大。D8 = 2026-10-14 のオーナー判断。板 1 回は約 152 MiB）
MAX_BYTES_BILLED_LIMIT = 512 * MiB

# ---- 使える板の判定（7.2）。#38 の実測で直すのはこの定数だけ。時刻は snapshot_at の JST ----
SEARCH_DAYS = 14  # latest_runs を探す範囲（年末年始の休場を含む。optionchan のビューアーと同じ）
DAY_SESSION = (time(8, 45), time(15, 40))  # 日中の連続売買の窓（両端含む。15:40 = 日中の板寄せ前の最後）
NIGHT_SESSION = (time(17, 0), time(5, 55))  # 夜間の連続売買の窓（翌 5:55 まで。5:55 = 夜間の板寄せ前の最後）
PRE_OPEN_WINDOWS = ((time(8, 39), time(8, 46)), (time(16, 45), time(17, 0)))  # 寄り前（両端含む）
AFTER_CLOSE_WINDOWS = ((time(15, 41), time(16, 44)), (time(5, 56), time(8, 38)))  # 引け後（両端含む）
CLOSED_AFTER_MINUTES = 45  # 最新の snapshot_at がこれより古ければ closed（土日・休業日・取り込みの停止）
MIN_ROWS = 300  # rows_option の下限（夜間序盤の 522 行を捨てない）
# 気配の割合は 1 限月の先物 ±5% のうち行使価格が FILL_STRIKE_STEP の倍数の行（call・put を別に）だけで数える（#196）。
# 深夜の薄い夜は細かい刻みから気配が消える（2026-10-20 01:10: 125 円刻みだけの行 0/52・250 円刻み（500 でない）13/26・
# 500 円刻み 25/26）。2026-10-13〜10-20 の候補 5,934 本で、500 円刻みの割合は壊れた板（日中 08:45 の板寄せ直後・
# 板の欠け）が最大 0.38、薄い夜が最小 0.73。下限 3/5 はその間（0.75 だと 10-20 未明の 19/26 が落ち、1/2 だと
# call だけ・put だけの板が通る）。旧（全行で 75%）で採用 → 新で不採用は 0 本
FILL_STRIKE_STEP = 500
FILL_RATIO = (3, 5)  # 上の行のうち両側気配のある割合の下限（分数 = 60%。浮動小数の境界を避ける）
BAND = 0.05  # 先物 ±5%
# 読む上限はキャッシュ済みの評価（不採用として覚えた板）も数える（#245。#196 の後の候補 約 3,600 本で連続した不採用は
# 最長 2 本）
MAX_BOARD_READS = 3  # 1 リクエストで板（option_price_latest）を読む上限
MAX_FUTURE_READS = 10  # 1 リクエストで候補の先物を読む上限（先物 NULL が続くときの安全弁）

# ---- キャッシュ・待ち時間（13.4） ----
RUNS_TTL_SECONDS = 10  # latest_runs
CALENDAR_TTL_SECONDS = 3600  # trading_calendar_latest
BOARD_CACHE_SIZE = 16  # 板の LRU（キー = (snapshot_at, finished_at)）
REQUEST_BUDGET_SECONDS = 40  # 1 リクエストの BigQuery 待ちの合計（gunicorn の --timeout 60 より短く）
JOB_TIMEOUT_SECONDS = 20  # 1 ジョブの待ち上限
QUERY_THREADS = 4  # 候補内の並列（カレンダー・現物を別のスレッドで読む）。ChainService ごと
# 1 プロセスで同時に走る BigQuery の呼び出しの上限。requests の接続プールの既定の大きさ（DEFAULT_POOLSIZE）と同じにし、
# 要求のスレッド（gunicorn --threads 8）+ QUERY_THREADS が同時に読んでもプールを超えない（超えると urllib3 が WARNING）
BQ_CONCURRENCY = 10
DELAYED_MINUTES = 15  # 既定の供給元（取り込むページ）の遅れ（板の JSON の delayed_minutes）

# ---- IV 推移（/api/atm_iv。表 atm_cm_iv の iv30、#79。docs/design.md 7.1・7.3・13.4） ----
# 足 → (読む足の秒数, 1 回の最大日数, 右端の既定の日数)。最大はビューアーの BARS_RANGE と同じ。既定は画面の 1 回分と同じ
# （5m・15m は画面が 1m から束ねる）。1d は 1 時間足を読んで取引日に束ねる
ATM_IV_TIMEFRAMES: dict[str, tuple[int, int, int]] = {
    "1m": (60, 3, 3),
    "1h": (3600, 100, 60),
    "1d": (3600, 400, 365),
}
ATM_IV_EPOCH_ISO = "2010-01-01T00:00:00+00:00"  # start の下限（ビューアーの BARS_EPOCH。これより前のデータは無い）
ATM_IV_DAILY_LOOKBEHIND_DAYS = 10  # 日足: start の何日前から 1 時間足を読むか（ビューアーと同じ）
ATM_IV_SETTLED_HOURS = 48  # end がこれより古い範囲は確定（表の作り直し = 毎時 45 分の直近 2 時間・07 時台の前日分の外）
ATM_IV_TTL_SECONDS = 300  # 確定していない範囲（右端を含む）のサーバーのキャッシュ
ATM_IV_SETTLED_TTL_SECONDS = 86400  # 確定した範囲のサーバーのキャッシュ
ATM_IV_CACHE_SIZE = 64  # キャッシュの件数（キー = (tf, start, end)）
ATM_IV_MAX_AGE_SECONDS = 60  # Cache-Control（確定していない範囲）
ATM_IV_SETTLED_MAX_AGE_SECONDS = 3600  # Cache-Control（確定した範囲）

# ---- 先物推移（/api/future_bars。future_price_latest の現在値、#190。docs/design.md 7.1・7.3・13.4） ----
# 要求・最大日数・既定の範囲・キャッシュ・Cache-Control は IV 推移（ATM_IV_*）と同じ。足は price_time で切るので、
# created_at は足の上限よりこの分だけ先まで読む（UTC 0 時 = JST 9:00 の境で created_at が 1〜2 分遅れた行を落とさない）
FUTURE_BARS_READ_AFTER_MINUTES = 10

# ---- 銘柄の推移（/api/option_bars。表 option_price_hourly、#319。docs/design.md 7.1・7.3・13.4） ----
# 1 銘柄（限月 × 行使価格 × put / call）の一生を 1 回で読む: started_at を [JST 0 時の (ltd − LOOKBACK), JST 0 時の
# (ltd + 1 日)) で読む（月限の銘柄が 1・2 限月のページに載るのは最長 約 2 か月 = 100 日で覆う。今で打ち切らない =
# キーが今に依らない）
OPTION_BARS_LOOKBACK_DAYS = 100
OPTION_BARS_TIMEFRAMES = ("1h", "1d")  # 1h は表の行そのまま、1d は 1 時間足を取引日に束ねる
OPTION_BARS_MIN_LTD_ISO = "2018-10-01"  # これより前の限月は表に無い（表の始まり 2018-10）。クエリを出さず bars: []
OPTION_BARS_SETTLED_HOURS = 48  # JST 0 時の (ltd + 1 日) からこれだけ経てば確定（表の作り直しの外）
OPTION_BARS_TTL_SECONDS = 300  # 確定していない銘柄のサーバーのキャッシュ
OPTION_BARS_SETTLED_TTL_SECONDS = 86400  # 確定した銘柄のサーバーのキャッシュ
OPTION_BARS_CACHE_SIZE = 64  # キャッシュの件数（行 = (ltd, k, type)・応答 = (ltd, k, type, tf) のそれぞれ）
OPTION_BARS_MAX_AGE_SECONDS = 60  # Cache-Control（確定していない銘柄）
OPTION_BARS_SETTLED_MAX_AGE_SECONDS = 3600  # Cache-Control（確定した銘柄）

# ---- 日次の値（/api/atm_daily。表 atm_cm_iv の日中の終値の iv30・1 / 2 限月のフォワード、#152。docs/design.md 7.1・
# 7.3・13.4） ----
ATM_DAILY_CLOSE_WINDOW = (time(9, 0), time(15, 0))  # 日中の終値を取る窓（JST。両端含む。この中の最後の行）
# 範囲の終わり（その日を含まない）が JST の今日になる時刻。表は毎時 45 分に直近 2 時間、JST 7 時台に前日 07:00〜当日
# 07:00 を作り直すので、8:00 には前日の日中が確定している（8:00 前は前日を含めない）
ATM_DAILY_SETTLED_AT = time(8, 0)
ATM_DAILY_TTL_SECONDS = 86400  # サーバーのキャッシュ（中身は確定した日だけ。キー = 範囲の終わり）
ATM_DAILY_CACHE_SIZE = 2  # キャッシュの件数（範囲の終わりが変わる境で新旧 2 件）
ATM_DAILY_MAX_AGE_SECONDS = 3600  # Cache-Control

# ---- JSCC の VaR パラメータ（/api/jscc_scenarios。表 jscc_var_scenario など 4 表、#382。
# docs/design.md 5.10・7.1・7.3・13.4・ADR-0013） ----
JSCC_MIN_DATE_ISO = "2026-11-16"  # これより前の営業日の行は無い（optionchan の取り込みの始まり）。date の下限
JSCC_MAX_AHEAD_DAYS = 7  # date の上限 = 今日（JST）+ この日数
JSCC_MAX_KEYS = 64  # 1 要求の銘柄（i）の上限
JSCC_MAX_PERIODS = 4  # 1 要求の限月の上限（限月ごとに 1 クエリ = 1 日のパーティション全部を読む）
JSCC_FILE_VERSION = "1600"  # 清算値段の確定後の版だけ読む
JSCC_AGGREGATION_GROUP = "IDX_IDX"  # 日経225 の銘柄の集計グループ（パラメータのレコード 0 を引く）
JSCC_RUNS_TTL_SECONDS = 600  # 基準日の取り込みの記録（succeeded があったとき）
JSCC_RUNS_MISS_TTL_SECONDS = 60  # 同じ（succeeded がまだ無いとき。18:30 の取り込みを待つ）
JSCC_SET_CACHE_SIZE = 8  # シナリオの並び・パラメータのキャッシュの件数（キー = (日, run_id)）
JSCC_ROWS_CACHE_SIZE = 6  # 限月の行のキャッシュの件数（キー = (日, run_id, 限月)。1 件 約 4 MB）
JSCC_MAX_AGE_SECONDS = 600  # Cache-Control（ok・inconsistent）
JSCC_NOT_READY_MAX_AGE_SECONDS = 60  # Cache-Control（not_ready）
# 当て直しの r・g（/api/jscc_factors。表 jscc_var_scenario_factor、#387・ADR-0014）
# 1 要求の限月（p）の上限（読むのは 1 日分の 1 クエリ。保有の一覧の合計でも 1 回で日がそろう）
JSCC_FACTOR_MAX_PERIODS = 24
JSCC_FACTOR_CACHE_SIZE = 4  # 1 日分の r・g のキャッシュの件数（キー = (日, run_id)。1 件 約 20 限月 × 約 80 KB）
# 遡る範囲（オーナーの承認「正確になるように」）: 基準日の表が無い・使えないときは、
# それより前の直近の使える日の JSCC のシナリオを今の状態に当て直す。遡るのは JSCC の営業日
# （succeeded のある日）で 10 日まで（数日ではシナリオの規模はほぼ変わらないが、
# 急変の後は EWMA で変わるので遠い日は使わない。設計 5.10・ADR-0014）
JSCC_FACTOR_MAX_BACK = 10
JSCC_FACTOR_RANGE_DAYS = 21  # 探す暦日の幅（10 営業日を年末年始・連休でも含む）
JSCC_FACTOR_MAX_MEDIAN_REL = 0.05  # 限月の推定の質の閾値（画面の JSCC_REFIT_MAX_MEDIAN_REL と同じ）
JSCC_FACTOR_INDEX_CACHE_SIZE = 8  # 遡りの索引（取り込みの記録・質）のキャッシュの件数（キー = 要求の基準日）

# ---- 清算値段から作る前営業日の板（/api/settlement_chain。表 jscc_var_scenario の price、#415。K20・
# docs/design.md 7.1・7.2・13.4） ----
# 板が取れないときのフォールバック（画面が判断する）。JSCC の 1600 版の清算値段を bid = ask に入れた板を返す
SETTLEMENT_SEARCH_DAYS = 10  # 基準日を探す暦日の幅（今日から遡る。年末年始・連休を含む）
# 1 限月の先物 ±5%・500 円の倍数の行（call・put を別に）のうち清算値段（> 0）のある割合の下限（分数 = 90%）。
# 清算値段は全銘柄に付く（実測: 最新の 1600 版で price の NULL・0 以下は 0 行）ので、今の板（3/5）より高い
SETTLEMENT_FILL_RATIO = (9, 10)
SETTLEMENT_MONTHS = 2  # 板に入れる OP の限月の数（取引最終日 ≥ 基準日の近い方から）
SETTLEMENT_CLOSE = time(15, 45)  # 板の時刻（基準日のこの JST の時刻。日中の引けの後 = 清算値段の時点）
SETTLEMENT_CACHE_SIZE = 4  # 板のキャッシュの件数（キー = (基準日, run_id, カレンダーの版)）
SETTLEMENT_MAX_AGE_SECONDS = 600  # Cache-Control（基準日 = 今日（JST）の板）
# Cache-Control（基準日が今日より前の板 = 今日の取り込みを待つ間。サーバーが記録を読み直す JSCC_RUNS_MISS_TTL_SECONDS と
# 同じにし、取り込みの後にブラウザが古い板を持ち続けない）
SETTLEMENT_PREVIOUS_MAX_AGE_SECONDS = 60

# クエリごとの maximum_bytes_billed の上限（設定の MAX_BYTES_BILLED との小さい方。#79 の判断 6: 予期しない全期間・全列の
# 読み込みの保険。atm_cm_iv は 2 列で全期間 ≈ 20 MiB、全列 ≈ 112 MiB。atm_cm_daily は 8 列（m1_iv・m2_iv は #307）
# で全期間 ≈ 94 MiB（2026-10-31）、1 年で約 11 MiB 増える = 上限 128 MiB まで約 3 年。越えそうなら範囲を絞るか
# 上限を見直す）
# future_bars（#190）は future_price_latest の 4 列で全期間 ≈ 155 MiB、1d 400 日 + 読み足し ≈ 21 MiB（2026-10-19）
# option_bars（#319）は option_price_hourly の 12 列。パーティション（last_trading_day の月）1 個だけを読み、1 銘柄の
# 一生の dry run は 28.8 MiB、最も大きい月のパーティション（2026-09）で 41.2 MiB（2026-11-01）。上限が dry run の
# 見積もりより小さいとジョブは課金 0 で失敗する（その限月の銘柄が 503）ので、最大の 1.5 倍余りの 64 MiB。
# パーティションが大きくなって越えそうなら上限を見直す（tests/test_sql_bq.py が前月のパーティションで見る）
# jscc_scenario（#382）は jscc_var_scenario の 1 日のパーティション全部（約 131 MiB。クラスタの絞りはこの大きさでは
# 効かず、1 銘柄の等号でも同じ課金）なので 1 日の 2 倍弱の 256 MiB。ほかの JSCC の 3 表は 1 日で 10 MiB（最小課金）
# jscc_factor（#387）は 1 日 約 3 MB（最小課金 10 MiB）
# jscc_settlement（#415）は jscc_var_scenario の 1 日のパーティションの pnl を除く 7 列（NK225E・NK225F）で 約 1.1 MB
# （最小課金 10 MiB。pnl を読まないので 1 日 約 131 MiB の全列より 2 桁小さい）
QUERY_MAX_BYTES_BILLED: dict[str, int] = {"atm_cm_iv": 64 * MiB, "atm_cm_daily": 128 * MiB, "future_bars": 64 * MiB,
                                          "option_bars": 64 * MiB, "jscc_runs": 64 * MiB,
                                          "jscc_scenario_set": 64 * MiB, "jscc_parameter": 64 * MiB,
                                          "jscc_scenario": 256 * MiB, "jscc_factor": 64 * MiB,
                                          "jscc_runs_range": 64 * MiB, "jscc_factor_quality": 64 * MiB,
                                          "jscc_settlement": 64 * MiB}

# ---- 中立の気配の一覧（DATA_SOURCE=quotes。quotes.py・service.QuotesFileService。#154） ----
QUOTES_MAX_FILE_BYTES = 16 * MiB  # QUOTES_FILE・CALENDAR_FILE の大きさの上限（超えたら読まずに 503）
QUOTES_MAX_FUTURE_SECONDS = 300  # snapshot_at が今からこれより先（未来）なら不正（時計・タイムゾーンの誤り）

# ---- AI の中継（/api/ai/messages・/api/ai/status、#134。docs/design.md 8.3・13.4、ai-advisor.md 論点 3・4・6〜8） ----
# 料金表（USD / 100 万トークン を µUSD / 100 万トークン の整数で）。出典（確認日 AI_PRICE_CHECKED）:
# https://platform.claude.com/docs/en/about-claude/pricing 。読み取りは入力の 0.05 倍。
# 料金が変わったらこの表と確認日を直す PR を出す（自動ではない）
AI_PRICE_CHECKED = "2026-10-19"
AI_PRICES: dict[str, dict[str, int]] = {
    "claude-opus-5-5": {
        "input": 4_000_000,
        "cache_write_5m": 5_000_000,
        "cache_write_1h": 8_000_000,
        "cache_read": 200_000,
        "output": 20_000_000,
    },
}
AI_MODEL_DEFAULT = "claude-opus-5-5"  # AI_MODEL で上書きできるのは料金表にあるモデルだけ
AI_DAILY_LIMIT_USD_DEFAULT = 3  # 1 日（JST）の上限（K15）。AI_DAILY_LIMIT_USD で上書き（0 < 値 ≤ 最大）
AI_DAILY_LIMIT_USD_MAX = 20
AI_MAX_TOKENS = 8000  # 出力の上限（thinking を含む）。予約額の出力側。#135 が測って直す
AI_EFFORT = "medium"  # output_config.effort。#135 が測って決める
# 1 要求で上流を呼ぶ回数の上限（#221。Skill を 2 回 + 答え）。超えたら CLI は error_max_turns で終わる
# （SSE は error: upstream_unavailable）。予約額の上界も turn の数で数える（budget.reserve_micro_usd）
AI_MAX_TURNS = 3
# スキル（ai/plugin/skills/*/SKILL.md）の合計の大きさの上限（tests/test_ai_skills.py。#338 で 16 → 24 KiB）。予約額の
# 上界には実際の合計 + AI_SKILL_OVERHEAD_TOKENS（Skill の tool_use・tool_result・deny の文の枠と CLI が足す前置き）=
# S（budget.skill_tokens）を turn ごとに足す。24 KiB ちょうどでも本文 90k の予約が $2 未満（tests/test_ai_budget.py）
AI_SKILL_MAX_BYTES = 24 * 1024
AI_SKILL_OVERHEAD_TOKENS = 1000
# 1 要求の Skill の呼び出し（許可・deny の合計）の上限（#338。ai/skills.SkillGuard・agent_sdk のフック）。数えるのは
# フックまで届いた呼び出しだけ（CLI がフックより前にエラーで返すもの = 一覧に無い名前・入力の型の誤りは数えられない。
# docs/adr-0007-ai-docs-read-tool.md の追補の「残る例外」、#355）。
# - 同じスキルの 2 回目（素の名前と <プラグイン>:<スキル> は同じスキル）・args が空でない呼び出しは deny（turn は
#   続く）。なので各スキルは 1 要求に 1 回まで読み、モデルの出力（args）が SKILL.md の後ろに足されることも無い
# - 上限を超えた呼び出しは deny + continue_=False（要求を終える = その結果は上流に送られない。read_doc と同じ）
# - 値の根拠（CLI 2.1.283 の実測。JSON のバイト = トークン数の上界。tool_use の id は実際の長さの上界・deny の理由は
#   最も長い文で数える）: 1 回の枠は許可 ≤ 113 B（SKILL.md のファイルを除く）・deny ≤ 161 B、turn ごとの固定 ≤ 118 B
#   → 5 × 161 + 118 = 923 ≤ AI_SKILL_OVERHEAD_TOKENS（tests/test_ai_agent_sdk_cli.py で固定）。スキル 4 本 + 予備 1。
#   ≥ スキルの数（tests/test_ai_agent_sdk.py）
AI_SKILL_MAX_CALLS = 5
# 文書（マニュアル・設計書の節。#137 = docs/adr-0007-ai-docs-read-tool.md）。中継の中で実行するツール read_doc が返す
# 大きさの上限: 1 回の読み（超える節は part に分ける）・1 要求の合計・1 要求の呼び出しの回数。予約額の上界には
# 1 要求の合計 + AI_DOC_OVERHEAD_TOKENS を 1 要求に 1 回足す。
# - 1 回の読みの返り（見出しの行・「続きは」の行を含む）≤ AI_DOC_READ_MAX_BYTES（本文は AI_DOC_FRAME_BYTES を引いた
#   大きさで part に分ける）。2 回 ≤ 1 要求の合計なので、part を 2 つは必ず読める
# - 呼び出しは 1 要求で AI_DOC_MAX_READS 回まで。超えた呼び出しはフックが deny + continue_=False で止める（上流を
#   もう呼ばない = その結果は送られない）。なので read_doc の結果の合計 ≤ 1 要求の合計（本文）+ 回数 ×（エラーの文の
#   上限 AI_DOC_ERROR_MAX_BYTES + tool_result の枠 AI_DOC_RESULT_FRAME_BYTES）≤ 1 要求の合計 + AI_DOC_OVERHEAD_TOKENS
#   （トークン数 ≤ バイト数。tests/test_ai_docs.py で固定）= D（budget.doc_tokens）。Reader が要求全体で数えるので
#   予約額には 1 要求に 1 回だけ足す（#338。スキルの S は turn ごと）
AI_DOC_READ_MAX_BYTES = 8 * 1024
AI_DOC_REQUEST_MAX_BYTES = 16 * 1024
AI_DOC_FRAME_BYTES = 512
AI_DOC_MAX_READS = 6
AI_DOC_ERROR_MAX_BYTES = 256
AI_DOC_RESULT_FRAME_BYTES = 200  # tool_result の type・tool_use_id・is_error・content の枠
AI_DOC_OVERHEAD_TOKENS = 3000
# 文書の置き場所（イメージは Dockerfile の ENV で /app/docs）。未設定ならリポジトリの docs/（手元・テスト）
AI_DOCS_DIR_ENV = "AI_DOCS_DIR"
# 1 要求の締め切り（_start の頭 = 予約の前から数える）。超えたら error: timeout で閉じる。
# 締め切りの直前に final が来ると精算（Firestore の書き込み、最大 AI_FIRESTORE_TIMEOUT_SECONDS = 5 秒）が
# その後に走るので、最悪 50 + 5 = 55 秒で Cloud Run の 60 秒の内側に収まる
AI_DEADLINE_SECONDS = 50
AI_MAX_CONCURRENT = 2  # インスタンスごとに同時に流す本数（gunicorn の 8 スレッドのうち 6 本は /api/chain などに残す）
AI_RATE_PER_MINUTE = 10  # インスタンスごとの 1 分の回数
# 入力トークンの見積もり = 送る本文（system・tools・messages）の UTF-8 のバイト数 + AI_INPUT_OVERHEAD_TOKENS。
# バイト単位の BPE のトークンは 1 つ 1 バイト以上なので、トークン数 ≤ バイト数（数字・記号の多い JSON でも過小にならない
# 上界。ASCII 1 字 = 1、日本語 1 字 = 3）。OVERHEAD は本文に見えない分（message の区切り・ツールを使うときの
# system prompt など。数百トークン）の余裕
AI_INPUT_OVERHEAD_TOKENS = 2000
# CLI（Claude Agent SDK の同梱の CLI。#221）が送る本文に足す分: system の先頭の 2 block（約 135 B）・Skill の
# ツールの定義（約 1.8 KB）・role=system の環境の message（cwd・OS・モデル名・スキルの一覧。約 1.0 KB）。
# CLI 2.1.283 の実測で、送った本文（system・tools・messages の UTF-8）− 中継の本文 = 2,843〜2,884 B
# （tests/test_ai_agent_sdk_cli.py がこの値以下であることを固定する）。見積もり E に足す
AI_CLI_OVERHEAD_TOKENS = 4000
# 建玉の一覧の画像の読み取り（POST /api/ai/read_positions。#318 = docs/adr-0009-ai-image-read-positions.md）。
# 画像 1 枚（image/png・image/jpeg の base64）を同梱の CLI で上流へ送り、読み取り専用のツール report_positions の
# 入力だけを返す。上限は CLI が画像を作り直さずにバイトのまま上流へ渡す範囲（CLI 2.1.283 の観測: 長辺 2,000 px 以下・
# 生のバイト数 約 512,000 B 以下。tests/test_ai_agent_sdk_cli.py で固定）の内側。
AI_READ_MAX_BODY_BYTES = 768 * 1024  # 要求の本文の上限（413。base64 の 500,000 B ≈ 666,668 字 + 枠）
AI_IMAGE_MAX_BYTES = 500_000  # 画像の生のバイト数の上限（400）
AI_IMAGE_MAX_EDGE = 2000  # 画像の長辺（px）の上限（400）
# 画像 1 枚の入力トークンの上界（公式の文書の高解像度の段の 1 枚の上限 4,784。2026-11-01 確認）。予約額の E に足す
# （base64 のバイト数はトークンに数えない）。⌈w/28⌉×⌈h/28⌉ の素の計算は 2,000×2,000 で 5,184 だが、4,784 を超える寸法は
# 上流が縮めて 4,784 に収める前提（崩れても過少は最大 約 400 トークン = 約 $0.003 で精算で戻る。
# モデル・SDK の更新時に見直す）
AI_IMAGE_MAX_TOKENS = 4784
# CLI が最後の発言の画像 1 枚ごとに足す text `[Image: source: <要求ごとの一時ディレクトリの中のパス>]`
# （#369 の F3）の分。
# CLI 2.1.283 の実測で 1 つ 約 315 B（block の枠・パスの cwd 名と uuid を含む。本番の /tmp の長さに直した値。画像 3 枚で
# CLI の上乗せが 2,884 → 3,825 B）に余裕を足した上界。AI_CLI_OVERHEAD_TOKENS（画像なしの上乗せ）とは別に、最後の発言の
# 画像の枚数ぶん見積もり E に足す（relay.input_estimate。tests/test_ai_agent_sdk_cli.py が上乗せ ≤ 両方の和を固定する）
AI_IMAGE_SOURCE_TEXT_TOKENS = 400
# 会話の添付（#369 = docs/adr-0010-ai-chat-attachments.md）: 会話全体の画像の枚数とテキストの添付の字数の合計の上限。
# allowlist.py の MAX_IMAGES・MAX_ATTACH_TEXT_TOTAL と同じ値（settings は allowlist を import しない。
# tests/test_ai_settings.py が一致を固定する）
AI_CHAT_MAX_IMAGES = 5
AI_ATTACH_TEXT_MAX_TOTAL = 40_000
# 会話の要求の本文の上限（413）= 添付の無い会話（自由文・context・ツールの結果）の 512 KiB + 画像 5 枚の base64
# （1 枚 ⌈500,000 / 3⌉ × 4 = 666,668 字）+ テキストの添付の JSON の最悪（1 code point が UTF-8 で 4 B。
# \t\n\r・"・\ の 2 B の escape も 4 B 以内）+ 枠 64 KiB（block のキー・名前 120 字 × 15 など）= 4,083,164 B
# （約 3.9 MiB。IAP / Cloud Run の HTTP/1 の 32 MiB の内側）。読み取り（AI_READ_MAX_BODY_BYTES）とは別
AI_MAX_BODY_BYTES = (512 * 1024 + AI_CHAT_MAX_IMAGES * (-(-AI_IMAGE_MAX_BYTES // 3) * 4)
                     + AI_ATTACH_TEXT_MAX_TOTAL * 4 + 64 * 1024)
# Claude Agent SDK が CLI の stdout の 1 行を読むバッファの上限（SDK の既定 1 MiB）。CLI は prompt の user の message を
# 画像の base64 ごと 1 行の JSON で返すので、最後の発言に上限近い画像 3 枚（約 2 MB）で既定を超えて CLIJSONDecodeError
# になる（#369 の spike F5）。本文の上限の 2 倍（バッファは実際の行の大きさまでしか育たない）
AI_SDK_MAX_BUFFER_BYTES = 2 * AI_MAX_BODY_BYTES
AI_READ_MAX_TOKENS = 6000  # 読み取りの出力の上限（thinking を含む。Opus 5.5 は thinking を切れない）
AI_READ_EFFORT = "low"  # 読み取りの output_config.effort
AI_FIRESTORE_DATABASE = "simulator-ai"  # 日の計上の置き場所（Firestore の名前つき DB。infra/bootstrap/ai_budget.tf）
AI_FIRESTORE_COLLECTION = "ai_spend"
AI_FIRESTORE_TIMEOUT_SECONDS = 5.0
AI_FIRESTORE_RETRIES = 3  # 前提条件の失敗（他のインスタンスと競合）の読み直し
# fake は手元とテスト用の偽の送信先（Terraform の変数は通さない）
AI_CREDENTIALS = ("api_key", "oauth_token", "wif", "fake")
# Anthropic の WIF（#184。ADR-0001 の追補・ADR-0006）: 中継が要求ごとに Cloud Run のメタデータサーバーから実行 SA の
# Google の ID トークンを取り、同梱の CLI に ANTHROPIC_IDENTITY_TOKEN で渡す（CLI が Anthropic の短命トークンに
# 交換する）。
# format=full は email の claim を入れる（federation rule は sub と email の両方を固定する）
AI_WIF_AUDIENCE = "https://api.anthropic.com"
AI_IDENTITY_TOKEN_URL = ("http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/identity"
                         f"?audience={AI_WIF_AUDIENCE}&format=full")  # 公式の手順と同じ形
AI_IDENTITY_TOKEN_TIMEOUT_SECONDS = 3.0
AI_IDENTITY_TOKEN_MAX_BYTES = 16 * 1024
# WIF の ID の形（値は秘密ではないが利用者個人のもの。リポジトリ・ログに書かない）。組織 ID は UUID、他は英数字・_・-
_AI_WIF_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,128}$")
_AI_ORG_ID_RE = re.compile(r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$")
AI_BUDGET_STORES = ("firestore", "memory")
_AI_LIMIT_RE = re.compile(r"^[0-9]{1,2}(?:\.[0-9]{1,2})?$")

# 供給元（DATA_SOURCE の値）。値 → 実装の表は sources.py の BUILDERS
# （docs/data-sources.md「API の供給元のアダプタ」。#154）
DATA_SOURCES = ("bigquery", "file", "quotes")
# 領域ごとの供給元（#412・docs/adr-0015-data-source-per-domain.md）。領域 = 同じ時点・同じ定義で揃っていないと計算が
# 崩れる単位。値 → 部品の表は sources.py の PARTS、領域 → DataSource の関数は sources.DOMAIN_METHODS
DOMAINS = ("chain", "calendar", "iv", "daily", "bars", "jscc")
DOMAIN_ENV = {d: f"DATA_SOURCE_{d.upper()}" for d in DOMAINS}  # 領域の環境変数（無い・空なら DATA_SOURCE から）
DOMAIN_KINDS: dict[str, tuple[str, ...]] = {
    "chain": ("bigquery", "file", "quotes", "none"),
    "calendar": ("bigquery", "file", "none"),
    "iv": ("bigquery", "none"),
    "daily": ("bigquery", "none"),
    "bars": ("bigquery", "hyperliquid", "dukascopy", "none"),
    "jscc": ("bigquery", "none"),
}
# 足の領域の指数の足（公開の取得元の日経225 の値。#449・docs/adr-0016-index-bars-public-sources.md）。取引時間の窓・
# 取引日・限月に取引カレンダーが要るので、calendar の領域が none なら起動時に止める
INDEX_BAR_KINDS = ("hyperliquid", "dukascopy")
# dukascopy（#450・ADR-0016 決定 7）の資格情報: 環境変数の 3 つだけ（~/.aws・AWS_PROFILE・SSO のキャッシュ・
# インスタンスのメタデータは読まない）。ヘッダに入れるので見える ASCII（空白・改行なし）だけを受け付ける
AWS_ENV = ("AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_SESSION_TOKEN")
_AWS_VALUE_RE = re.compile(r"[!-~]+")
# DATA_SOURCE の値 → 6 領域の値（領域の環境変数が無いときの既定。今の DATA_SOURCE と同じ応答になる対応）
LEGACY_DOMAINS: dict[str, dict[str, str]] = {
    "bigquery": dict.fromkeys(DOMAINS, "bigquery"),
    "file": {**dict.fromkeys(DOMAINS, "none"), "chain": "file"},
    "quotes": {**dict.fromkeys(DOMAINS, "none"), "chain": "quotes", "calendar": "file"},
}
# /api/sources の since（kind が bigquery のときの、要求できる範囲の下限。データの実際の始まりではない）。
# bigquery 以外・分からない領域は None
DOMAIN_SINCE: dict[str, str | None] = {
    "chain": None,
    "calendar": None,
    "iv": ATM_IV_EPOCH_ISO[:10],
    "daily": ATM_IV_EPOCH_ISO[:10],
    "bars": ATM_IV_EPOCH_ISO[:10],
    "jscc": JSCC_MIN_DATE_ISO,
}


@dataclass(frozen=True)
class Settings:
    data_source: str = "bigquery"
    project: str = ""
    dataset: str = "optionchan_tokyo"
    location: str = "asia-northeast1"
    maximum_bytes_billed: int = MAX_BYTES_BILLED_LIMIT
    chain_file: Path | None = None
    quotes_file: Path | None = None  # DATA_SOURCE=quotes の気配の一覧（中立の形。quotes.py）
    calendar_file: Path | None = None  # chain=quotes・calendar=file の取引カレンダー（/api/calendar と同じ形の JSON）
    static_dir: Path | None = None
    # 領域ごとの上書き（(領域, 値) の組。DATA_SOURCE_<領域>。#412）。無い領域は DATA_SOURCE の対応表の値
    domain_overrides: tuple[tuple[str, str], ...] = ()
    # DATA_SOURCE_BARS=dukascopy の AWS の資格情報（repr・ログ・例外の文・/api/sources に出さない）
    aws_credentials: AwsCredentials | None = field(default=None, repr=False)

    def sources(self) -> dict[str, str]:
        """6 領域の値（DOMAINS の順）。DATA_SOURCE の対応表（LEGACY_DOMAINS）に上書きを重ねる"""
        out = dict(LEGACY_DOMAINS[self.data_source])
        out.update(self.domain_overrides)
        return {d: out[d] for d in DOMAINS}

    def __post_init__(self):
        if self.data_source not in DATA_SOURCES:
            raise ValueError("DATA_SOURCE は " + " / ".join(DATA_SOURCES) + " のどれか")
        for d, kind in self.domain_overrides:
            if d not in DOMAINS:
                raise ValueError("領域は " + " / ".join(DOMAINS) + " のどれか")
            if kind not in DOMAIN_KINDS[d]:
                raise ValueError(f"{DOMAIN_ENV[d]} は " + " / ".join(DOMAIN_KINDS[d]) + " のどれか")
        src = self.sources()
        if "bigquery" in src.values() and not _PROJECT_RE.match(self.project):
            raise ValueError("GCP_PROJECT の形式が不正")
        if not _DATASET_RE.match(self.dataset):
            raise ValueError("BQ_DATASET の形式が不正")
        if not _LOCATION_RE.match(self.location):
            raise ValueError("BQ_LOCATION の形式が不正")
        if isinstance(self.maximum_bytes_billed, bool) or not isinstance(self.maximum_bytes_billed, int):
            raise ValueError("MAX_BYTES_BILLED は整数のバイト数")
        if not 0 < self.maximum_bytes_billed <= MAX_BYTES_BILLED_LIMIT:
            raise ValueError("MAX_BYTES_BILLED は 1〜536870912（512 MiB）のバイト数")
        # 文の変数名: 上書きが無ければ今と同じ DATA_SOURCE、あれば領域の変数
        chain_var = DOMAIN_ENV["chain"] if any(d == "chain" for d, _ in self.domain_overrides) else "DATA_SOURCE"
        cal_var = DOMAIN_ENV["calendar"] if any(d == "calendar" for d, _ in self.domain_overrides) else "DATA_SOURCE"
        if src["chain"] == "file" and self.chain_file is None:
            raise ValueError(f"{chain_var}=file には CHAIN_FILE が必要")
        if src["chain"] == "quotes" and (self.quotes_file is None or self.calendar_file is None):
            raise ValueError(f"{chain_var}=quotes には QUOTES_FILE と CALENDAR_FILE が必要")
        if src["calendar"] == "file" and self.calendar_file is None:
            raise ValueError(f"{cal_var}=file には CALENDAR_FILE が必要")
        if src["bars"] in INDEX_BAR_KINDS and src["calendar"] == "none":
            # 値は許される値の表から来たもの（入力値の反射ではない）
            raise ValueError(f"DATA_SOURCE_BARS={src['bars']} には取引カレンダー"
                             "（DATA_SOURCE_CALENDAR=bigquery / file）が必要")
        if src["bars"] == "dukascopy":
            c = self.aws_credentials
            if c is None or not c.access_key_id or not c.secret_access_key:
                raise ValueError("DATA_SOURCE_BARS=dukascopy には AWS_ACCESS_KEY_ID と AWS_SECRET_ACCESS_KEY が必要")
            values = (c.access_key_id, c.secret_access_key, *((c.session_token,) if c.session_token else ()))
            if not all(isinstance(v, str) and _AWS_VALUE_RE.fullmatch(v) for v in values):
                raise ValueError("AWS_ACCESS_KEY_ID・AWS_SECRET_ACCESS_KEY・AWS_SESSION_TOKEN は"
                                 "空白を含まない ASCII の文字")


def from_env(env=None) -> Settings:
    env = os.environ if env is None else env
    source = (env.get("DATA_SOURCE") or "").strip() or "bigquery"  # 領域の変数と同じく前後の空白は落とす
    if source not in DATA_SOURCES:
        # GCP_PROJECT の要否より先に本当の原因を出す（入力値は文に入れない）
        raise ValueError("DATA_SOURCE は " + " / ".join(DATA_SOURCES) + " のどれか")
    kwargs: dict = {"data_source": source}
    overrides = tuple((d, v) for d in DOMAINS if (v := (env.get(DOMAIN_ENV[d]) or "").strip()))
    if overrides:
        kwargs["domain_overrides"] = overrides
    resolved = {**LEGACY_DOMAINS[source], **dict(overrides)}
    if resolved["bars"] == "dukascopy":
        key, secret, token = (env.get(k) or "" for k in AWS_ENV)
        if key and secret:
            kwargs["aws_credentials"] = AwsCredentials(key, secret, token or None)
    if "bigquery" in resolved.values():
        project = env.get("GCP_PROJECT", "")
        if not project:
            raise RuntimeError("環境変数 GCP_PROJECT（BigQuery のプロジェクト ID）が必要")
        kwargs["project"] = project
    if env.get("BQ_DATASET"):
        kwargs["dataset"] = env["BQ_DATASET"]
    if env.get("BQ_LOCATION"):
        kwargs["location"] = env["BQ_LOCATION"]
    if env.get("MAX_BYTES_BILLED"):
        raw = env["MAX_BYTES_BILLED"].strip()
        if not _INT_RE.match(raw):
            raise ValueError("MAX_BYTES_BILLED は整数のバイト数")
        kwargs["maximum_bytes_billed"] = int(raw)
    if env.get("CHAIN_FILE"):
        kwargs["chain_file"] = Path(env["CHAIN_FILE"])
    if env.get("QUOTES_FILE"):
        kwargs["quotes_file"] = Path(env["QUOTES_FILE"])
    if env.get("CALENDAR_FILE"):
        kwargs["calendar_file"] = Path(env["CALENDAR_FILE"])
    if env.get("STATIC_DIR"):
        kwargs["static_dir"] = Path(env["STATIC_DIR"])
    return Settings(**kwargs)


@dataclass(frozen=True)
class WifIds:
    """Anthropic の WIF の ID（ANTHROPIC_FEDERATION_RULE_ID・ANTHROPIC_ORGANIZATION_ID は必須、
    ANTHROPIC_SERVICE_ACCOUNT_ID・ANTHROPIC_WORKSPACE_ID は任意 = SDK と同じ）。個人の値なので repr に出さない"""

    federation_rule_id: str = field(repr=False)
    organization_id: str = field(repr=False)
    service_account_id: str | None = field(default=None, repr=False)
    workspace_id: str | None = field(default=None, repr=False)


@dataclass(frozen=True)
class AiSettings:
    """AI の中継の設定。credential が None なら AI は無効（disabled は理由の列挙。値は持たない）。
    secret は repr に出さない（ログ・例外に鍵を出さない）"""

    credential: str | None = None
    model: str = AI_MODEL_DEFAULT
    daily_limit_micro_usd: int = AI_DAILY_LIMIT_USD_DEFAULT * 1_000_000
    budget_store: str | None = None  # firestore / memory。oauth_token は数えないので None
    project: str = ""
    deadline_seconds: float = AI_DEADLINE_SECONDS
    disabled: str | None = "not_configured"
    secret: str | None = field(default=None, repr=False)
    wif: WifIds | None = field(default=None, repr=False)  # credential が wif のときだけ

    @property
    def enabled(self) -> bool:
        return self.credential is not None

    @property
    def counted(self) -> bool:
        return self.budget_store is not None


def _ai_disabled(reason: str, warn: bool) -> AiSettings:
    if warn:
        from .log import log

        # 値は出さない（どの設定が駄目かの列挙だけ）
        log("WARNING", "ai_disabled", reason=reason)
    return AiSettings(disabled=reason)


def ai_from_env(env=None) -> AiSettings:
    """AI_CREDENTIAL（none / 未設定は無効）・ANTHROPIC_API_KEY / ANTHROPIC_AUTH_TOKEN・WIF の ID（wif のとき）・
    AI_MODEL・AI_DAILY_LIMIT_USD・AI_BUDGET_STORE・GCP_PROJECT から。設定が不正なときは AI だけを無効にする
    （simulator 全体は起動する）。
    SDK に環境変数を読ませず、選んだ種類の資格情報だけを中継が渡す（ADR-0001）"""
    env = os.environ if env is None else env
    credential = (env.get("AI_CREDENTIAL") or "none").strip()
    if credential == "none":
        return AiSettings()
    if credential not in AI_CREDENTIALS:
        return _ai_disabled("ai_credential_invalid", True)
    key, token = env.get("ANTHROPIC_API_KEY") or None, env.get("ANTHROPIC_AUTH_TOKEN") or None
    secret = None
    wif: WifIds | None = None
    if credential == "wif":
        if key is not None or token is not None:
            # 鍵なしで動かすつもりの所に長命の鍵が残っている（取り違えの元）。無効にして気づかせる
            return _ai_disabled("ai_credential_conflict", True)
        ids = {name: (env.get(name) or "").strip() or None for name in (
            "ANTHROPIC_FEDERATION_RULE_ID", "ANTHROPIC_ORGANIZATION_ID", "ANTHROPIC_SERVICE_ACCOUNT_ID",
            "ANTHROPIC_WORKSPACE_ID")}
        rule, org = ids["ANTHROPIC_FEDERATION_RULE_ID"], ids["ANTHROPIC_ORGANIZATION_ID"]
        sa, ws = ids["ANTHROPIC_SERVICE_ACCOUNT_ID"], ids["ANTHROPIC_WORKSPACE_ID"]
        if rule is None or org is None:
            return _ai_disabled("ai_credential_missing", True)
        if (not _AI_ORG_ID_RE.match(org)
                or any(v is not None and not _AI_WIF_ID_RE.match(v) for v in (rule, sa, ws))):
            return _ai_disabled("ai_wif_invalid", True)
        wif = WifIds(federation_rule_id=rule, organization_id=org, service_account_id=sa, workspace_id=ws)
    elif credential != "fake":
        if key is not None and token is not None:
            # 両方あると SDK は X-Api-Key と Authorization の両方を送る（API は拒否する）。取り違えを避けて無効に
            return _ai_disabled("ai_credential_conflict", True)
        secret = key if credential == "api_key" else token
        if secret is None:
            return _ai_disabled("ai_credential_missing", True)
    model = (env.get("AI_MODEL") or AI_MODEL_DEFAULT).strip()
    if model not in AI_PRICES:
        return _ai_disabled("ai_model_unpriced", True)
    limit = AI_DAILY_LIMIT_USD_DEFAULT * 1_000_000
    if env.get("AI_DAILY_LIMIT_USD"):
        raw = env["AI_DAILY_LIMIT_USD"].strip()
        if not _AI_LIMIT_RE.match(raw):
            return _ai_disabled("ai_daily_limit_invalid", True)
        whole, _, frac = raw.partition(".")
        limit = int(whole) * 1_000_000 + int((frac + "00")[:2]) * 10_000
        if not 0 < limit <= AI_DAILY_LIMIT_USD_MAX * 1_000_000:
            return _ai_disabled("ai_daily_limit_invalid", True)
    store: str | None = None
    project = ""
    if credential != "oauth_token":
        store = (env.get("AI_BUDGET_STORE") or ("memory" if credential == "fake" else "firestore")).strip()
        if store not in AI_BUDGET_STORES:
            return _ai_disabled("ai_budget_store_invalid", True)
        if store == "firestore":
            project = env.get("GCP_PROJECT", "")
            if not _PROJECT_RE.match(project):
                return _ai_disabled("ai_budget_project_missing", True)
        elif credential in ("api_key", "wif"):
            from .log import log

            # インスタンスごとのメモリ = 冷えるたびに 0 に戻る（手元の確認用）
            log("WARNING", "ai_budget_memory")
    return AiSettings(credential=credential, model=model, daily_limit_micro_usd=limit, budget_store=store,
                      project=project, disabled=None, secret=secret, wif=wif)
