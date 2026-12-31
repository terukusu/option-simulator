# ADR-0016: 足（先物推移）の供給元に、公開の取得元の日経225 の値（指数の足）を足す

- 状態: 採択（2026-12-31。名前の決まりと本番の `bars` はオーナー確定 = `docs/design.md` 13.1 の K26。ほかの細部は Claude が決め、PR で確かめる）
- 日付: 2026-12-31
- 関連: #448、EPIC #452（#449・#450・#451）、[ADR-0015](adr-0015-data-source-per-domain.md)（領域ごとの供給元）、[ADR-0003](adr-0003-data-source-abstraction.md)（供給元の口）、`docs/design.md` 7.1・7.4・13.1（K21・K25・K26）・13.4、`docs/data-sources.md` 3.1・3.2

## 背景

- 足（先物推移・比較パネルの先物・テクニカル・AI の `technicals`）は optionchan の BigQuery（`future_price_latest`。K25）だけが元で、optionchan を持たない人は領域 `bars` が `none` になり `/api/future_bars` が 503 になる
- オーナーの発話（2026-12-31）: 誰でも鍵なし・契約なしで取れる日経225 の値（Hyperliquid・Dukascopy）を足の供給元にしたい。決定は 2 つ: 取得元の名前を書かない決まり（2026-12-11・#409）を「公開の取得元」に限って改める、本番の `bars` は `bigquery` のまま
- 指数の値は 24 時間・週末も動き、限月が無く、先物と少しずれる。別のプロジェクトでの実測（Hyperliquid の `xyz:JP225` と期近の先物の 1 時間足の終値 1,082 本）で差の絶対値は中央値 0.14%・95% 点 0.32%・最大 0.85%。Dukascopy は未測
- 今の `/api/future_bars` の応答は足ごとの `m`（限月）が必須（前の版の画面の `validateFutureBarsJson` が検査する）。余分なキーは見ない

## 決定

番号はやること 1 の i〜x に合わせ、11 に子 Issue の分担を書く。

1. **公開の取得元（名前の決まり。K26）**
   - 定義: 申し込み・契約・審査なしで、誰でも同じ条件で取れる取得元。鍵の要らない公開 API と、誰でも自分のアカウントで読める公式の配布（費用が読む人持ち = Requester Pays を含む）。今は Hyperliquid（公開 API）と Dukascopy（公式の S3）
   - 書いてよい場所: docs・コード・画面の文言・Issue / PR 本文・コミットメッセージ・README
   - 対象外（今までどおり書かない）: optionchan の板の取得元（取引所など）。公開の取得元に当たっても書かない。CLAUDE.md の「README には板の取得元の名前を書かない」も変えない
   - `docs/design.md` 変更履歴 2026-12-11（#409）の「取得元の名前を書かない」は、板の取得元と公開の取得元でない取得元に狭める（#409 の節は当時の記録として書き換えず、2026-12-31 の節で改める）
   - 利用条件・ライセンスはここでも扱わない（決定 10）
2. **領域 `bars` の新しい値**: `hyperliquid`（記号 `xyz:JP225`）・`dukascopy`（記号 `JPNIDXJPY`）。`settings.DOMAIN_KINDS["bars"]` = `("bigquery", "hyperliquid", "dukascopy", "none")`、`data/sources.ts` の同じ表も
   - 選ぶのは `DATA_SOURCE_BARS` だけ。`DATA_SOURCE`（一括の値）は増やさない（= いつも `Composite` の経路。`BUILDERS` の経路・本番は 1 行も変わらない）
   - **順に試す値は作らない**（例 `hyperliquid,dukascopy`）: 2 つは別の商品（無期限先物と CFD の指数）で先物との差の向き・大きさが違い、1 本の系列に混ぜると継ぎ目に水準の段差が出る（テクニカル・比較の HV・変化率に偽の動きが入る）。キャッシュのキー・失敗の理由も 2 重になる。片方が落ちたら 503 で、使う人が値を替える
   - `option_bars`（銘柄の推移）は公開の取得元に無いので 503（ログの理由の符号 `no_source`。`none` と同じ）
3. **足の契約（後方互換）**
   - 応答の形は今の `/api/future_bars` と同じ `{schema_version: 1, tf, start, end, last_at, bars: [{t, o, h, l, c, m}]}` に、上の階層の任意のキー **`instrument: "index"`** を 1 つ足す。キーが無い = 先物（今の bigquery の応答。bigquery の応答には足さない = 本文・ETag は今と同じバイト）
   - 値の読み方（画面。#451）: 無い → `future`、`"index"` → `index`、ほかの文字 → `index` 扱い（先物と言い切れるのは無いときだけ。後で値を足しても先物の印を誤って出さない）
   - **限月 `m`**: 指数の足にも今の `contract_at` の規則（足の取引日以後に取引最終日がある最初の四半期限月。1d は取引日から）で付ける。前の版の画面の `m` 必須の検査を通すため。意味は「その時刻の期近の限月」で、足が限月の値という意味ではない
   - 画面（#451）は `instrument` が `index` のとき、限月交代の線と札（`futRollMarks`）・読み取りの限月の札（`futReadout` の `contract`）・「今」の印（`futNowPoint` = 板の先物の値。水準が違う）を出さない。テクニカル・AI の `technicals` は限月をまたぐ変化を除かない（`sameContract` を使わない。指数に継ぎ目は無い）
   - 前の版の画面 × 新しい応答: `m` があり余分なキーは見ないので検査は通り足を描く。限月の線と「今」の印が出るのは前の版だけ（同じイメージが画面と API を配るので、続くのはキャッシュに残った古い画面の間だけ）
   - 前の版の画面 × 新しい `/api/sources`: `bars.kind` が `hyperliquid` / `dukascopy` だと前の版の `validateSourcesJson` は知らない kind としてその領域だけ `unknown`（名乗りが「不明」）にする。ほかの領域・足の表示は壊れない
   - 新しい画面 × 今の bigquery の応答: `instrument` が無い = 先物で、今と同じ表示
   - **確かめ方（テストで固定）**:
     - #449 `api/tests/test_app.py`: `DATA_SOURCE_BARS=hyperliquid`（偽の送信）で `/api/future_bars` が 200、本文のキーが `{schema_version, tf, start, end, last_at, bars, instrument}`、`instrument == "index"`、どの足も `m` が `^\d{4}-(03|06|09|12)$`。bigquery の応答（既存の偽の runner）に `instrument` が無い
     - #449 `tests/data/futureBars.test.ts`: `instrument: "index"` 付きの応答を今の `validateFutureBarsJson` に通して `ok: true`、足（t・o・h・l・c・m）がキー無しの同じ応答と同じ（前の版の画面の互換）
     - #451 `tests/data/futureBars.test.ts`: `instrument` が無い → `future`、`"index"` → `index`、知らない文字 → `index`
     - #451 `tests/ui/futHistory.test.ts`: 既存のテスト（`instrument` 無し）は変えずに通る（今と同じ表示）。`index` のとき `futRollMarks` が `[]`・`futReadout` の `contract` が `''`・`futNowPoint` が `null`
     - #451 `tests/ui/aiTechnicals.test.ts`: `index` のとき `rolls_excluded` が 0（限月の変わり目でも除かない）と、結果に `instrument: "index"`
4. **取引時間の外の足**
   - 捨てる: 1m・1h（と 1d の元の足）は、足の区間 `[t, t + 足の長さ)` が先物の立会の窓に重ならない足を捨てる。窓は `settings.DAY_SESSION`（8:45〜15:40。分の足は 15:40 の足まで = `[8:45, 15:41)`）と `NIGHT_SESSION`（17:00〜翌 5:55 = `[17:00, 翌 5:56)`）。日中の窓はその日（JST）が取引日のとき、夜間の窓は始まる日（JST）が取引日のときだけ。取引日 = 土日でなく `nonTradingDays`（`atm_iv.non_trading_days` = `is_trading_day = false`）に無い日（祝日取引の実施日は取引日。D14）。週末・休業日・立会の間（5:56〜8:44・15:41〜16:59）だけの足は出ない（画面の横軸は足の番号なので、残すと先物と違う長さの空白の足が並ぶ）
   - 1h 以上の足は窓に重なれば残すので、端の足（8 時台・15 時台・5 時台）は窓の外の数十分の値動きを含む。1 分足から作り直さない（Hyperliquid の 1 分足は約 3.4 日しか無い。作り方を取得元で揃えるため）
   - 取引カレンダーに夜間の有無の列が無いので、実際に夜間の無い日（年末の最終日の夜など）の足が残りうる（数時間分の足が余るだけ）
   - 取引カレンダーの最初の日より前の足は出さない（休業日が分からない。同梱の版は 2018-01-01 から）
   - 1d: 残した足を今の `atm_iv.daily` と同じ取引日（17:00 の境。夜間は次の取引日）に束ねる。読む範囲の先頭の取引日は出さない（今と同じ）。`started_at` = 取引日の 00:00 JST
   - **取引カレンダーが要る**: 領域 `calendar` が `none` で `DATA_SOURCE_BARS` が `hyperliquid` / `dukascopy` なら **起動時に止める**（`Settings.__post_init__` の ValueError。文: `DATA_SOURCE_BARS=<値> には取引カレンダー（DATA_SOURCE_CALENDAR=bigquery / file）が必要`。入力値は入れず許される値を並べる）。カレンダーは `calendar` の領域の部品から読む（`bigquery` = `ChainService` のカレンダー、`file` = `CalendarFileService.load`。`Composite` の組み立てで足の部品に読み出しの関数を渡す）。API のイメージには同梱の版（`data/calendar/calendar.json`）が入っていないので、clone した人は `DATA_SOURCE_CALENDAR=file CALENDAR_FILE=../data/calendar/calendar.json`（`api/README.md` の例と同じく `api/` で起動するときの相対。リポジトリ直下からなら `data/calendar/calendar.json`）を足す（`quotes` の `CALENDAR_FILE` 必須と同じ形）
   - 例（GCP なし。`api/` で起動）: `DATA_SOURCE=file CHAIN_FILE=../fixtures/synthetic/latest.json DATA_SOURCE_CALENDAR=file CALENDAR_FILE=../data/calendar/calendar.json DATA_SOURCE_BARS=hyperliquid`
5. **1d / 1h / 1m の作り方とさかのぼれる範囲**
   - 要求・最大日数・既定の範囲・400・Cache-Control は今と同じ（`atm_iv.parse_request`。1m 3 日・1h 100 日・1d 400 日）
   - **Hyperliquid**（`candleSnapshot`。足の長さごとに直近 約 5,000 本だけ）: 1m ← `1m`（3 日 = 4,320 本 ≤ 5,000。さかのぼれるのは約 3.4 日）、1h ← `1h`（100 日 = 2,400 本。約 208 日）、1d ← **`4h`** を取引日に束ねる（約 833 日）。1 要求 = 1 回の送信。**実際にさかのぼれる範囲**: 1d の約 833 日は API の本数の上限で、`xyz:JP225` のデータの始まりは **2026-04 の前半**（2026-12-31 の実測。#449）。それより前は 200 の空の足（下の「範囲の外」）。長い過去が要るときは `dukascopy`
   - **Hyperliquid の 1d を 4h から作る理由と、境の揃い方**:
     - 4 時間足の境は UTC 0・4・8・12・16・20 時 = **JST 9・13・17・21・1・5 時**（UTC の 0 時からの 4 時間ごと。#449 が形の検査 = `t` が足の長さの倍数で守り、手元で 1 回確かめて PR に要約を書く。外れていたら #449 でこの ADR を直す）
     - **取引日の境（17:00）には揃う**: 17:00 JST = UTC 8:00 が 4 時間足の境なので、1 本の 4 時間足が 2 つの取引日にまたがらない。夜間の始まり（17:00）も境に乗るので、日足の始は 17:00 からの足の始 = 先物の夜間の始まりと同じ時刻
     - **セッションの切れ目のほかの 3 つ（夜間の終わり 5:55・日中の始まり 8:45・日中の終わり 15:40）には揃わない**。揃わない足は窓に重なるので残し（決定 4）、窓の外の値を含む:
       - JST 5〜9 時の足: 夜間の最後（5:00〜5:55）・立会の間（5:56〜8:44）・日中の最初（8:45〜8:59）が 1 本に入る。窓の外は約 2 時間 49 分で、**寄り前の値（立会の間の値動き）が高安に混じる**。取引日はどちらも同じ日なので取引日はまたがない。土曜の 5〜9 時の足（金曜の夜間の最後を含む。取引日は休み明けの日）は 5:56〜9:00 の週末の値を含み、休み明けの日の 5〜9 時の足は日中の寄りを含むので、その日の 5:00〜8:44 の値も含む
       - JST 13〜17 時の足: 日中の後半（13:00〜15:40）と立会の間（15:41〜16:59）。窓の外は約 1 時間 19 分で、**引け後の値が高安と終に混じる**
       - JST 9〜13・17〜21・21〜1・1〜5 時の足は窓の中だけ
     - 日足への影響: 日足の終は 13〜17 時の足の終 = **17:00 直前の値**（先物の日中の引け 15:45 より約 1 時間 15 分後）、高安は寄り前（5:56〜8:44）と引け後（15:41〜16:59）の値動きを含みうる。始（17:00）は先物と同じ時刻
     - 代わりに **1h から作る** と、端の足は 5 時台（窓の外 4 分）・8 時台（45 分）・15 時台（19 分）だけで窓の外は 1 日に最大 約 1 時間 8 分、終は 16:00 直前の値になり先物の日足に近い。ただし Hyperliquid の 1 時間足は直近 約 5,000 本 = **約 208 日しかさかのぼれず**、1d の 1 回の最大（400 日）にも、AI の `technicals` と先物推移の日足の読み込み（365 日 × 2 = 約 2 年）にも足りない。4 時間足なら約 833 日
     - 決め: **さかのぼれる範囲を取り、4h** にする。指数の足はもともと先物と離れ（中央値 0.14%）、日足の終の時刻と高安の範囲の違いは同じ種類のずれとして画面の説明（決定 8「先物と少し離れることがある」）に含める。直近は 1h・古い所は 4h のように **混ぜない**（同じ系列の途中で終の時刻と高安の範囲が変わり、継ぎ目で日足の意味が変わる。送信も 2 回になる）
   - **Dukascopy**（Bid。日の 1 分足 `記号/年/月/日/BID_candles_min_1.bi5`・月の 1 時間足 `記号/年/月/BID_candles_hour_1.bi5`。月は 0 始まり・UTC・raw LZMA。1 行 24 バイト = 秒・始・終・安・高・出来高）: 1m ← 日の 1 分足、1h ← 配り終わった月（翌月 1 日から 3 日たった月）は月の 1 時間足、それ以外の日は日の 1 分足を時間に束ねる、1d ← 1h を取引日に束ねる（今の bigquery と同じ。1 時間の境なので日足の端は上の「1h から作る」と同じ）。出来高 0 の行（値動きの無い分・時間）は捨てる。頼むのは立会の窓に重なる UTC の日・月だけ。窓に重ならない UTC の日（ふつうの週は **UTC の土曜** = JST 土曜 9:00〜日曜 9:00 だけ。UTC の金曜は JST 土曜 5:55 までの夜間を、UTC の日曜は JST 月曜 8:45〜9:00 を含むので頼む。休業日の前後も同じ「窓に重なるか」の規則）は頼まない
   - **範囲の外**: 取得元に無い範囲（Hyperliquid の直近 5,000 本より前・取得元の始まりより前・カレンダーの始まりより前）は **200 の空の足**（`bars: []`）。送る前に分かるもの（Hyperliquid の `end ≤ now − 4,990 本`）は送らない。503 は失敗（決定 6・7 の理由）だけ。範囲の一部だけあるときはある分を返す（今の bigquery の 2018-10 より前と同じ）
   - **右端の遅れ**: Hyperliquid はほぼ今まで（形成中の最後の足を含む = bigquery の 1m と同じ）。Dukascopy の日のファイルは翌日の UTC 1 時ごろに置かれるので、配られていない日は頼まず、ある所までを返す（最大で約 1 日半遅れ。503 にしない）。`last_at` = 返した足の元にした最後の足の終わり（今より後なら今。無ければ null）。画面の「いつの値か」（市場ピルの供給元の行の `bars`）がこれで遅れを示す
   - `/api/sources` の **`since`**: `hyperliquid`・`dukascopy` は **null**（足の長さで範囲が違い、取得元の始まりも定数で持たない）。`DOMAIN_SINCE` は bigquery のときだけ使う今の作りのまま
   - キャッシュ（応答）: 今の `FutureBarsService` と同じ `ExpiringLRUCache`（キー `(tf, start, end)`・件数 `ATM_IV_CACHE_SIZE`・寿命は確定前 `ATM_IV_TTL_SECONDS` / 確定 `ATM_IV_SETTLED_TTL_SECONDS`・single-flight）
6. **外への通信の作法**（両方。共通の部品は #449 が作り #450 が使う）
   - 接続先は定数の固定の URL / ホスト（Hyperliquid `https://api.hyperliquid.xyz/info`、Dukascopy は公式の S3 の 1 ホスト・`eu-west-1`）。設定で変えない
   - 外へ出すのは記号・足の長さ・始まり・終わり（Dukascopy はファイルのパス = 記号と日付）だけ。利用者・板・建玉の値は送らない
   - **転送（3xx）を追わない**（3xx は失敗）・**環境のプロキシを使わない**（`ProxyHandler({})`。`HTTPS_PROXY` などを読まない）・TLS の検証は既定のまま
   - **締め切り**: 1 回の送信 5 秒、1 要求の全体 Hyperliquid 10 秒・Dukascopy 20 秒（gunicorn の `--timeout 60`・`REQUEST_BUDGET_SECONDS` 40 秒より短く）。受け取りは別のスレッドで、名前解決・接続・少しずつ届く応答も全体の締め切りで見切る
     - **名前解決の間の性質**（#449 で確認）: 名前解決（`getaddrinfo`）は socket の timeout の外なので、呼び手は全体の締め切りで見切る（503 `timeout`）が、見切ったスレッドは OS の resolver の締め切り（ふつう数秒〜数十秒）まで残り、その間は **同時の数の枠を持ち続ける**（枠が埋まれば `busy`）。資源は下の枠の上限（Hyperliquid 4・Dukascopy 8）で抑える。部品は `api/src/simulator_api/http_out.py` の 1 つで、**#450（Dukascopy）も同じ `http_out` を使う**（作法もこの性質も共通）
   - 応答の大きさの上限: Hyperliquid 2 MiB、Dukascopy 1 ファイル 64 KiB（圧縮のまま）・解凍の記憶 64 MiB・解凍後の長さが 24 の倍数で日 1,440 行・月はその月の時間の数まで
   - 同時の数の上限: プロセスで外へ出ている受け取りのスレッドは Hyperliquid 4・Dukascopy 8（見切ったスレッドが残る分を抑える）。1 要求の中では、空いている枠の数まで並べて送り、残りのファイルは枠が空くのを順に待つ（全体の締め切りの中。締め切りを過ぎたら `timeout`）。要求の始めに枠が他の要求で埋まっていて **1 本も始められないときだけ** 待たずに 503 `busy`（Hyperliquid は 1 要求 1 本なので、枠が埋まっていれば `busy`）
   - **自動の再試行をしない**（もう一度読むのは画面の ⟳・左右の読み込み）
   - 形の検査は厳しく、1 本でも違えば全部使わない（Hyperliquid: 記号・足の長さが頼んだものと同じ・`t` が整数で昇順・足の長さの倍数・`[start − 1 本, end]` の中・o/h/l/c/v が数の文字列・`0 < l ≤ min(o, c)`・`max(o, c) ≤ h`。本数は 5,001 まで）
   - 値の確かめ: 円で `[1,000, 1,000,000)` の外の値があれば形の誤り（割る数・記号の誤りを止める最後の守り）
   - 失敗は `service.Unavailable` で 503 `{"error":"unavailable"}`（今と同じ本文）。ログの理由の符号は `<取得元>_<理由>`: `unreachable`（接続・名前解決・TLS）・`status`（200 以外・3xx・429 を含む）・`timeout`・`too_large`・`shape`・`busy`、Dukascopy だけ `denied`（403）・`too_wide`（1 回の上限）・`budget`（1 日の上限）。カレンダーが読めないときは今の `calendar`
   - ログ: 成功は `index_bars_served`（source・tf・days・bars・dropped（窓の外で捨てた本数）・cache・elapsed_ms。`future_bars_served` と同じ並び）、失敗は今の `unavailable`（endpoint・code）。URL のクエリ・署名・`Authorization`・資格情報・応答の本文・例外の文言は出さない（例外は型だけ）
   - 依存パッケージを足さない（`urllib.request`・`http.client`・`lzma`・`hmac`・`hashlib` の標準ライブラリだけ）。User-Agent は `option-simulator`（個人の値を入れない）
   - テストは外へつながない（送信の関数を差し替える偽物。CI に外への通信を足さない）
7. **Dukascopy**
   - 公式の S3（**Requester Pays**・`eu-west-1`）を、**使う人の AWS の資格情報** で、依存なしの **SigV4**（`hmac`・`hashlib`。ヘッダ `x-amz-request-payer: requester`・`x-amz-content-sha256`・`x-amz-date`・あれば `x-amz-security-token`）で GET する。費用は使う人の AWS アカウントに付く
   - 資格情報を読む場所は **環境変数だけ**: `AWS_ACCESS_KEY_ID`・`AWS_SECRET_ACCESS_KEY`（必須）・`AWS_SESSION_TOKEN`（任意）。`~/.aws` のファイル・プロファイル・SSO のキャッシュ・インスタンスのメタデータは読まない（読む場所を 1 つにして、思わぬアカウントに費用を付けない）。SSO の人は `aws configure export-credentials --profile <名前> --format env` の出力を環境に入れる（README・#450）
   - 資格情報が無い（2 つの必須のどちらかが空）→ **起動時に止める**（`DATA_SOURCE_BARS=dukascopy には AWS_ACCESS_KEY_ID と AWS_SECRET_ACCESS_KEY が必要`）。値は `Settings` に `repr=False` で持ち、ログ・例外・`/api/sources` に出さない。期限切れ・権限なしは実行中の 403 → 503 `dukascopy_denied`（新しい値で起動し直す）。404 は「そのファイルが無い」としてその日・月を穴にする（403 と 404 のどちらで返るかは #450 で 1 回確かめて決め、要約だけ PR に書く）
   - 1 回の要求の上限: **80 ファイル・8 MiB**（大きさは種類ごとの上界 64 KiB で送る前に数える。今の上界では 80 × 64 KiB = 5 MiB でファイル数の上限が先に効き、バイトの上限は上界を見直して大きくしたときに効く歯止め。#450 の `too_wide` のテストはファイル数で作る）。1d 400 日 + 読み足しの最悪（月の 1 時間足 15 個 + 配られていない今月と先月の日のファイル 62 個）が入る。超える計画は送らずに 503 `dukascopy_too_wide`
   - 1 日の上限: プロセスの記憶で UTC の 1 日 **2,000 ファイル・200 MiB**（送る前に上界で予約。今の上界では 2,000 × 64 KiB = 125 MiB でファイル数が先に効き、バイトは上界を見直したときの歯止め。超えたら 503 `dukascopy_budget`。起動し直すと 0 に戻る = 歯止めで、費用の約束ではない。Firestore などの置き場は足さない = 本番で使わず、手元の 1 プロセスで足りる）
   - ファイルのキャッシュ: 配り終わった日・月の形を確かめたファイル（圧縮のまま）をプロセスの記憶に 16 MiB まで（LRU）。上限に数えるのは実際に送った分だけ
   - 価格の割る数: 記号ごとの定数 1 つ（`JPNIDXJPY` は 1,000 の見込み）。#450 が手元で 1 回取った値を、同じ時刻の別の元（Hyperliquid の足か optionchan の先物）と比べて比が 1 の近く（±2%）になる数に決め、差の分位（%）と本数の要約だけを PR に書く（実の値・ファイルはコミットしない。`fixtures/local/` にだけ置く）。実行中は決定 6 の値の範囲の検査が守る
   - テストの bi5 は合成（架空の値を 24 バイトに詰めて `lzma` の raw で圧縮したもの）。SigV4 は AWS の公開の文書の例（架空の鍵）で固める
8. **画面の表示の方針**（実装は #451）
   - 足の供給元が `hyperliquid` / `dukascopy`（応答の `instrument` が `index`）のとき、先物推移の見出しを「日経225 の値」にし（今の「先物」の所）、比較パネルの系列名・テクニカルの見出しも「日経225 の値」。AI の `technicals` の結果に `instrument: "index"` を足し、スキルの文に「指数の足のときは先物の値ではない」を 1 文
   - 先物そのものの値ではないことの説明は、先物推移の ⓘ（節のボタン）とマニュアル（`docs/user-guide.md` の先物推移の節）の 1 段落: 「公開の取得元の日経225 の値（指数の足）。先物そのものの値ではなく、先物と少し離れることがある。限月の印と『今』の印は出さない。取引時間の外の足は出さない」
   - `/api/sources` の名乗りの表示名（`ui/view/sources.ts` の `sourceNameText`）: `hyperliquid` → `Hyperliquid（日経225 の値）`、`dukascopy` → `Dukascopy（日経225 の値）`（`SourceKind` を足すと型が網羅を求めるので #449・#450 がそれぞれ足す）
   - 手入力・ほかの画面の値（板の先物・F）は変えない。指数の足を先物の値として計算に使わない（差の補正もしない）
9. **本番**: 本番の `bars` は `bigquery` のまま。`infra/prod` に `DATA_SOURCE_BARS` も AWS の資格情報も足さない（費用・外への通信を本番で増やさない。オーナー確定）。公開の取得元を使うのは clone して使う人の設定
10. **利用条件**: 取得元の利用条件・ライセンス・利用できる地域は扱わない（K21）。使う人が確かめて設定する。既定（何も設定しない）では外へつながない
11. **分担**（どの子が何を作り・どのテストで固定するか）
    - **#449 hyperliquid**: `settings.DOMAIN_KINDS`・起動時の検証（calendar `none` で止める）・`sources.PARTS`（足の部品にカレンダーの読み出しを渡す）・共通の部品（取引時間の窓・4h / 1h → 1d・`m`・`instrument` の付いた応答 = 新しい純関数のモジュール、外への通信の作法 = 締め切り・大きさ・同時の数・転送・プロキシ）・`hyperliquid.py`・`data/sources.ts` の kind・`sourceNameText`。テスト: 純関数（窓の重なりの 8 時・15 時・16 時・5 時・6 時台、土日・休業日・祝日取引の日、4h の 17:00 の境と 5〜9 時・13〜17 時の足を残すこと、SQ の前後の `m`、カレンダーの始まりより前）、送信（本文が 4 つの値だけ・固定の URL・3xx を追わない・プロキシなし・2 MiB 超・形の誤り・締め切り・`busy`・範囲の外は送らずに `[]`・1m/1h/1d → `1m`/`1h`/`4h`）、`api/tests/test_settings.py`（calendar `none` で ValueError・GCP なしで起動）、`api/tests/test_sources.py`（`PARTS` のキー・組み合わせのテストは起動できる組だけ・`sources_json` の kind と `since: null`）、`api/tests/test_app.py`（決定 3 の確かめ方・`option_bars` 503）、`tests/data/sources.test.ts`・`tests/data/futureBars.test.ts`（決定 3）・`tests/ui/sources.test.ts`（表示名）。docs: design.md・data-sources.md の「（実装は #449）」の注を外す、design.md 7.1 の `GET /api/sources` の `kind` の値・7.4 の「起動時の検証」の項と「テスト」の項の組み合わせの数（bars が 4 値になり起動できない組を除く）を実装に合わせる、README の手順（hyperliquid の例）
    - **#450 dukascopy**: SigV4（新しいモジュール）・`dukascopy.py`（ファイルの計画・1 回 / 1 日の上限・ファイルのキャッシュ・bi5 の解凍と検査・割る数）・資格情報の読み取りと起動時の検証。テスト: SigV4 の公開の例、合成の bi5、計画（要る UTC の日だけ・配り終わった月は月の 1 時間足・80 ファイル / 8 MiB 超で `too_wide`）、1 日の上限、出来高 0 を捨てる、404 の穴・403 の `denied`、ヘッダ `x-amz-request-payer`、資格情報が `repr`・ログに出ない（caplog）、`api/tests/test_settings.py`（AWS の変数が無いと ValueError）、`api/tests/test_app.py`（#449 と同じ確かめ方）、`data/sources.ts`・`sourceNameText`。docs: 設定の行（design.md 8.3 の「設定」）に AWS の 3 つの変数、注を外す、README
    - **#451 画面**: `data/futureBars.ts` の `instrument`、先物推移（`ui/view/futHistory.ts`・`ui/next/market/FutHistory.tsx`）・比較パネル（`ui/next/market/CmpSettings.tsx` などの系列名）・テクニカルと AI の `technicals`（`ui/view/aiTechnicals.ts`・スキルの文）・ⓘ・マニュアル・README の「optionchan なしで使う」。テストは決定 3 の #451 の分と表示名・見出し。`npm run fixtures`（マニュアルの見出しを変えたら）、`ui:check`（既定と、dev の指数の足の合成の応答を足すならその実行）

## 選択肢

| 案 | 良い点 | 悪い点 |
|---|---|---|
| 順に試す値（`hyperliquid,dukascopy`）を作る | 片方が落ちても足が出る | 継ぎ目に水準の段差が出る。キャッシュと失敗の理由が 2 重（採らない） |
| `m` を付けない・`null` にする | 意味が正確 | 前の版の画面の検査が落ちて先物推移が「読めない」（採らない） |
| 指数の印を足ごとに（`bars[].i` など） | 混ぜた系列に備えられる | 混ぜないので要らない。本文が大きくなる（採らない） |
| 取引時間の外の足を残す | 取得元のまま | 横軸が足の番号なので週末・夜の空白の足が並び、先物と長さが変わる。テクニカルの本数の意味が変わる（採らない） |
| 1d を取得元の日足（UTC 0 時の境 = JST 9:00）から | 1 回で長く取れる | 日中の立会の途中で切れて先物の日足と区切りが違う（採らない） |
| Hyperliquid の 1d を 1h から | 作り方が bigquery と同じ。窓の外の値は 1 日に最大 約 1 時間 8 分・終は 16:00 直前で先物に近い | 約 208 日しかさかのぼれず、1d の 1 回の最大（400 日）・日足の読み込み（約 2 年）に足りない（採らない。4h） |
| Hyperliquid の 1d を直近は 1h・古い所は 4h から | 直近の日足が先物に近く、範囲も長い | 系列の途中で日足の終の時刻・高安の範囲が変わる。送信が 2 回（採らない） |
| カレンダーが `none` のとき土日だけで判定する / 同梱の版をイメージに入れる | 起動が楽 | 休業日・SQ の規則で `m` と窓が違う。API のイメージの中身が増え版の更新が 2 か所（採らない。起動時に止める） |
| 資格情報を `~/.aws`・プロファイルからも読む | 手元で楽 | 読む場所が増え、思わぬアカウントに費用が付く。依存なしで SSO のキャッシュを読むのは重い（採らない） |
| 1 日の上限を Firestore で数える | プロセスをまたいで正確 | 本番で使わないのに置き場が要る（採らない） |
| boto3 などの依存を足す | 署名・再試行が付く | 2 種類の呼び出しに大きな依存。既定の資格情報を自分で探す（採らない） |
| 本番も公開の取得元に | optionchan の費用が減りうる | オーナー確定で採らない（決定 9） |

## 結果

- 良い点: optionchan を持たない人も、`DATA_SOURCE_BARS` とカレンダーのファイルを足すだけで先物推移・比較・テクニカルに日経225 の値が出る。本番の経路・クエリ費用・応答のバイトは変わらない。前の版の画面も壊れない
- 悪い点: 先物そのものの値ではない（差は補正しない。画面で言う）。1h 以上の足の端に窓の外の値動きが入り、Hyperliquid の日足は終が 17:00 直前の値で高安に寄り前・引け後の値動きを含みうる。Hyperliquid の 1m は約 3.4 日・1h は約 208 日・1d は約 833 日まで。Dukascopy は最大約 1 日半遅れ。銘柄の推移は無い（503）。1 日の上限はプロセスの記憶なので起動し直すと戻る。実際に夜間の無い日の足が残りうる。前の版の画面がキャッシュに残る間、指数の足に限月の線と「今」の印が出る
- 残り: Hyperliquid の 4 時間足の境・5,000 本の上限は #449（2026-12-31 に確認: 記号 `xyz:JP225`・境 JST 1・5・9・13・17・21 時は決定 5 のとおり。データの始まりは 2026-04 の前半）、Dukascopy の割る数・403 / 404・月のファイルの置かれる時期は #450 で 1 回確かめる（要約だけ PR に）。Dukascopy と先物の差は必要なら #450 で要約だけ測る。差の補正・順に試す値は作らない
- 切り戻し: `DATA_SOURCE_BARS` を外す（`none` / `bigquery`）。保存するものは無い
