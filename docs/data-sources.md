# データの供給元（板の契約と供給元のアダプタ）

画面は **板の JSON**（`GET /api/chain`。形式のバージョン 1 = `schema_version: 1`。型は `data/chainTypes.ts`、検証は `data/chainJson.ts`）のデータ形式だけに依存し、価格モデル（F の推定・スマイル・ATM・グリーク・損益）は **気配（bid / ask）からブラウザで計算する**。どこから板を取ってくるか（供給元）は API の中の差し替えられる部品にした（#154・[ADR-0003](adr-0003-data-source-abstraction.md)）。

```
供給元（DATA_SOURCE）              API（api/）                         画面（ui/・model/）
 bigquery: optionchan の BigQuery ─┐
 file:     板の JSON のファイル      ─┼─ sources.build → /api/chain ─→ 検証 → 正規化（F・スマイル・ATM）→ 損益
 quotes:   中立の気配の一覧 +       ─┘                 /api/calendar
           取引カレンダーのファイル
```

**所定のフォーマット（2 章の板の契約）を満たせば、どこのデータでも動く**。既定の供給元は `bigquery`（optionchan の BigQuery に毎分取り込んだ板。`docs/design.md` 4 章）で、`file`・`quotes` など別の仕組みで用意したデータでも動かせる。`quotes` は、利用者が **自分で契約した API（証券会社の API・有料のデータ API）から書き出した気配の一覧** を読み込む方式（アダプタ）で、供給元ごとに書くのは「気配を取り出してこのデータ形式で書き出す」部分だけで済むようにした。

データの利用条件（ライセンス・利用規約）は使う人が判断する。この文書では扱わない（板の供給元・JSCC の公開データ・過去データの候補のどれも）。

## 1. 候補の比較（確認日 2026-10-19）

日経225オプションの板（行使価格ごとの bid / ask）を、建てる前の検討に使える頻度で取れるかを見た。**どれも実際には呼んでいない**（口座・費用・契約が要るため）。条件は各社の公開ページの記述（確認日の時点）。

| 候補 | 取れる項目（日経225 OP / 先物 / 日経平均） | 頻度 | 動く場所 | 条件（口座・費用） | 出典（確認日） |
|---|---|---|---|---|---|
| optionchan（今の既定） | OP の bid / ask・bid / ask の IV・約定・約定 IV・データ元のグリーク・取引高・建玉・清算値・ATM の表示、ラージ先物 1 本、日経平均 | 毎分（ページの時刻で約 15 分遅れ） | クラウド（BigQuery） | 取引所の公開ページを取り込む（optionchan を自分の GCP で動かす。費用は BigQuery のクエリ量。`docs/design.md` 13.2 の D8） | `docs/design.md` 4 章（2026-10-19） |
| kabu ステーション API（三菱 UFJ e スマート証券） | `/board/{symbol}` に現値・売買高・最良気配（**Bid と Ask の名前が本来と逆**: `BidPrice` = 最良売気配）・IV・Delta・Gamma・Theta・Vega（「オプション銘柄かつ日通しの場合のみ」）。`/symbolname/option` で限月・行使価格（0 = ATM）から銘柄コード。先物の清算値。建玉残の項目は見当たらない | リアルタイム（REST・PUSH） | **手元の PC**: kabu ステーション（Windows アプリ）を起動し `http://localhost:18080/kabusapi`。トークンはアプリの終了・ログアウト・早朝の強制ログアウトで無効 | 口座。kabu ステーションの Professional プラン以上で無料。情報系は秒間 10 件ほど、**登録銘柄は REST / PUSH 合わせて最大 50 銘柄**（2 限月の全行使価格（数百銘柄）は一度に持てない） | https://raw.githubusercontent.com/kabucom/kabusapi/master/reference/kabu_STATION_API.yaml 、https://kabu.com/item/kabustation_api/default.html （2026-10-19） |
| 立花証券 e 支店 API | 対象商品は日本株式（現物・信用）。マスタに先物・オプション銘柄の問い合わせはあるが、時価情報が先物・オプションに対応するかは **未確認** | リアルタイム（REQUEST / EVENT（WebSocket）） | クラウドから可（HTTPS。特定の OS・アプリに依らない） | 口座。無料 | https://www.e-shiten.jp/api/ 、https://www.e-shiten.jp/e_api/ （v4r10。2026-10-19） |
| J-Quants | `/v2/derivatives/bars/daily/options/225`: 四本値（日通し・夜間・日中）・取引高・建玉・限月・行使価格・取引最終日・SQ 日・清算値・理論価格・基準ボラティリティ・原資産価格・IV・金利。**気配（bid / ask）は無い** | 日次（27:00 ごろ更新） | クラウドから可（API キー） | スタンダード以上（検索結果では月 3,300 円・税込。2025-08 の提供元の報道発表。要再確認） | J-Quants の API 仕様（デリバティブの日次の四本値・データの更新時刻のページ）（2026-10-19） |
| 楽天証券 MARKETSPEED II RSS | Excel の関数で先物 OP の時価（IV を含む市況）。関数名・項目は未確認 | リアルタイム | **手元の PC**（Windows・MARKETSPEED II・Excel） | 口座 | https://marketspeed.jp/guide/manual/ms2rss_function.pdf （検索結果のみ。2026-10-19） |
| Interactive Brokers | 日経 225 の先物・オプションの気配（購読） | 遅延は無料・リアルタイムは購読 | 手元の TWS / IB Gateway 経由の API | 口座・データの購読料（非プロの額は未確認） | https://www.interactivebrokers.com/ibis/marketData.php （検索結果のみ。2026-10-19） |

読み取れること:

- **板（行使価格ごとの気配）を毎分以上で取れるのは証券会社の API**（kabu・IB。立花は未確認）。J-Quants は日次で気配が無いので、今の画面（気配の mid から F・スマイル）には足りない（清算値と IV で組む「清算値モード」（`docs/design.md` 7.2 の 5。後段）向き）
- kabu は **手元の PC のアプリが要り**（Cloud Run から直接は呼べない）、**50 銘柄の上限**で 2 限月の全行使価格は持てない（ATM の近くに絞る・入れ替えながら読む）
- 証券会社の API はどれも口座が前提。本ツールは本人の環境（自分の GCP・手元）で動かす前提で、自分の口座の API から気配を書き出して読み込む（4 章の `quotes`）

## 2. 板の契約（板の JSON の必須 / 欠けうる）

データ形式はバージョン 1 のまま（`schema_version: 1`。キーは省略しない。欠けは null。省略してよいのは `source`・`settlement_date`（清算値の板だけ。#415）・`quotation`・`quotation_date`・`is_atm` だけ。知らないキーは無視）。下の「欠けうる」は、**供給元によって全行 null でよい**項目。

| 項目 | 区分 | 欠けたときの画面 |
|---|---|---|
| `schema_version`・`snapshot_at`（オフセット付き）・`reason` | 必須 | — （無ければ検証で拒否） |
| `delayed_minutes` | 必須（0 可） | 0 なら「遅れなし」、それ以外は「約 N 分遅れ」 |
| `future.contract_month`・`last_trading_day`・`sq_date`、`months[].contract_month`・`last_trading_day`・`sq_date`・`rows[].k` | 必須 | — （限月・満期・先物の足の ID） |
| `call` / `put` の `bid`・`ask` | 必須（キー）。値は null 可 | 画面の計算の元。気配の無い行は「気配なし」。両側気配が 5 組未満の限月は F が先物価格（無ければ NaN → スマイル・ATM なし） |
| `future.price` | 欠けうる（null 可） | F の推定に使う行使価格の範囲の中心と、合成先物が作れないときの代わりに使う。null なら合成先物だけ。ATM の基準 A（直近四半期のラージ先物）が出ない |
| `bid_iv`・`ask_iv` | 欠けうる | **板全体で 1 つも無ければ**、板の IV 列は気配の価格から Black-76（限月の F・T・r）で求めた値を出し、「データ元の IV 欠損」の印は付けない。一部の行だけ欠ける板（今の optionchan）は従来どおり印を付ける。スマイル・足のアンカー IV はもともと気配の価格から求めている。IV 推移の「今」の 1 点は出ない（下の `is_atm`） |
| `price`・`price_time`（約定） | 欠けうる | 気配の無い行でスマイルの節点を約定価格から作る候補が無くなるだけ |
| `iv`（約定 IV） | 欠けうる | 使っていない（運ぶだけ） |
| `delta`・`gamma`・`theta`・`vega`（データ元のグリーク） | 欠けうる | 画面のグリークは Black-76 で自前。手元の照合（AC7。`data/sourceGreeks.ts`）が出ないだけ |
| `volume`・`positions` | 欠けうる | 使っていない（運ぶだけ） |
| `quotation`・`quotation_date` | 任意・欠けうる | 「清算値」モード（後段）用。今は運ぶだけ。清算値の板（下。#415）では清算値段（= `bid` = `ask`）と清算値段の日 |
| `is_atm` | 任意・欠けうる | IV 推移の「今」の 1 点（optionchan と同じ定義の iv30。`model/constantMaturity.ts`。`bid_iv`・`ask_iv` も使う）が出ない（誤った点は出さない。シナリオの水準の基準は最新の足の終値になる）。ATM の判定は自前（5.9）なので影響なし |
| `spot.price`・`spot.price_time` | 欠けうる（キーは必須） | ヘッダの「日経平均」が — |
| `source` | 任意 | ヘッダの「データ元」に出す |

AI（ツール・文脈。docs/design.md 14 章）は上の欠けうる項目を直接は読まない（文脈にデータ元のグリーク・`bid_iv` / `ask_iv`・数量・建玉を送らない。数字は気配から自前で計算した値）。ただしスマイルを通して `price` を間接に使う（上の `price` の行。気配が両側とも無く約定だけがある側の節点）ので、約定が欠けるとその分だけスマイルと AI の結果が変わりうる（正しい挙動で、壊れはしない）。`iv_stats` は `/api/atm_daily`・`/api/atm_iv`（optionchan の表 `atm_cm_iv` の iv30）を読むので、供給元が変わると iv30 の定義が少し違いうる（optionchan 側でデータ元の値との差を測る。#257）。列の形式は変わらないので壊れない。

テスト（#154・#272）: 欠けうる項目をすべて null にした板は `scripts/synthBoard.ts` の `quotesOnlyChainJson`（合成の `latest.json` から作る。fixture のファイルにはしない）。

- `tests/data/quotesOnly.test.ts`: 検証・F の回復・スマイル・印・板の IV 列・足の評価、AI のツールの結果と文脈（`scripts/aiToolsFixture.ts` の `buildAiToolsFixture`。`fixtures/synthetic/ai_tools.json` と同じ組み立て）が元の板と同じ（データ元の名前を除く。合成の `latest.json` には約定だけの側が無いので、約定からの節点の経路はこの比較に入らない）、IV 推移の「今」の 1 点が null
- `api/tests/test_service.py` の `test_roundtrip_quotes_only_board`: `bigquery` の経路で option_price の欠けうる列が全部 NULL の行 → `/api/chain` が `latest` の板（全キーあり、欠けは null）。`DATA_SOURCE=quotes` の経路は `api/tests/test_quotes.py`
- 画面の縦・横スクロールと折り返し: `npm run ui:check -- --quotes-only`（手元の検査。dev の `/fixtures/latest.json` を気配だけの板に差し替える）

清算値の板（`GET /api/settlement_chain`。#415・`docs/design.md` 13.1 K20）: 板が取れないときのフォールバックに、JSCC の 1600 版の清算値段から前営業日の板を同じ版 1 の形で返す。`reason: "settlement"`（この板だけの値。`/api/chain` は返さない）、`source: "jscc_settlement"`、`snapshot_at` = 清算値段の日 D の 15:45+09:00、`delayed_minutes: 0`、`spot` は null、`call` / `put` は `bid` = `ask` = `price` = `quotation` = 清算値段（清算値段が無い・0 以下の行は全キー null）と `quotation_date` = D、ほかの欠けうる項目（IV・グリーク・数量・建玉・約定の時刻）は null。`future.price` は D 15:45 の期近の四半期限月のラージ先物の清算値段（`price_time` は null）。OP は取引最終日 ≥ D の 2 限月。D は今日から 10 暦日の中で取り込みが succeeded の最新の日で、その日の板が使える板の判定（先物 > 0、±5%・500 円の倍数の行の清算値段の割合 ≥ 9/10）に落ちれば前の日には戻らず 503。今の板に無いキー `settlement_date`（D。`YYYY-MM-DD`）を足す（知らないキーは無視 = 前方互換。画面は今の必要証拠金の JSCC の基準日を D にそろえるのに使う）。読む表は 7.7（`jscc_ingest_runs`・`jscc_var_scenario`）と取引カレンダー（限月の取引最終日・先物の限月の規則）。API の作りは `api/README.md`

画面（#415。`docs/design.md` 5.7「今の板が取れないとき」）: 板が無い（または表示中が清算値の板）ときに `/api/chain` が失敗（ログイン切れを除く）したら読み、保存した最後の板と `snapshot_at` の新しい方を出す。市場ピルに警告のタグ「前営業日の清算値」・理由の 1 行・供給元の板の行「JSCC の清算値（MM/DD）」。bid = ask の板なので F は合成先物（パリティ）、スマイル・ATM は mid = 清算値段（板全体で気配の IV が無い = 上の `bid_iv` の行の規則）。気配の幅に関わる値（スプレッドコスト）は「—」、裁定のチェックの幅は呼値の 2 倍。今の必要証拠金の JSCC の基準日は D（板の時刻 D 15:45 の前営業日ではない）。テストは `tests/data/settlement.test.ts`・`tests/ui/settlement.test.ts`（合成の清算値の板 `fixtures/synthetic/settlement_chain.json`。`scripts/synthBoard.ts` の `buildSettlementChainJson`）、画面は `npm run ui:check -- --settlement`

取引カレンダー（`/api/calendar`）は板とは別のエンドポイント。供給元が返せなければ 503 で、画面は同梱の版（`data/calendar/calendar.json`）を使う。`source` が `bigquery` 以外の API の版は、ヘッダの前提に「API の版」と出す。IV 推移（`/api/atm_iv`）・日次の値（`/api/atm_daily`）・先物推移（`/api/future_bars`。#190）・銘柄の推移（`/api/option_bars`。#319）は BigQuery の表（既定は optionchan。契約は 8.4。`docs/design.md` 13.1 の K25）だけから作っており（先物推移は公開の取得元の日経225 の値からも作れる。3.2）、その領域が `bigquery` でない（`DATA_SOURCE=file`・`quotes` の既定は `none`。3.1）と 503（IV 推移・追証マップの過去の点・先物推移・銘柄の推移は「読めない」）。

## 3. API の供給元のアダプタ

`api/src/simulator_api/sources.py`:

- `DataSource`（Protocol）: `chain()`（`/api/chain`）・`calendar()`（`/api/calendar`）・`atm_iv(req)`・`atm_daily()`・`future_bars(req)`（#190）・`option_bars(req)`（#319）・`jscc_scenarios(req)`（#382。JSCC の VaR パラメータ。今の必要証拠金）・`jscc_factors(req)`（#387）・`settlement_chain()`（#415。清算値段から作る前営業日の板。JSCC の領域。無い供給元は 503 の `no_source`）。失敗は `service.Unavailable`（503 `{"error":"unavailable"}`。理由の符号だけをログに）か任意の例外（503・ログは型だけ）
- JSCC の VaR パラメータ（`/api/jscc_scenarios`。#382）は `bigquery` の供給元だけ（optionchan の JSCC の 4 表）。`file`・`quotes` は 200 の `{status: "unavailable", reason: "no_source"}` を返し、画面は今の必要証拠金を概算に戻して理由（データ元に JSCC のデータが無い）を出す。新しい供給元で JSCC のデータを持たないときも同じ（`service.jscc_unavailable`）。当て直しの r・g（`/api/jscc_factors`。#387。optionchan が JSCC の表から当てはめた派生の表）も同じ扱い（`file`・`quotes` は `no_source`、画面はシナリオの点・テール・追証の線を概算に戻す）。`no_source` になるのは `file`・`quotes` の既定（`DATA_SOURCE_JSCC` を指定しないとき）だけで、`DATA_SOURCE_JSCC=bigquery`（`GCP_PROJECT` が要る）を足せば板が `file`・`quotes` でも JSCC の計算になる（#414。応答は全領域 `bigquery` と同じ。JSCC の表を自分で用意するときの契約は 7.7）
- `BUILDERS`: 環境変数 `DATA_SOURCE` の値 → 実装（`bigquery` = `ChainService`、`file` = `FileChainService`、`quotes` = `QuotesFileService`）。キーは `settings.DATA_SOURCES` と同じ（`api/tests/test_sources.py`）。未知の値は起動時にエラー
- `bigquery` の読み方・クエリ・キャッシュ・single-flight・`MAX_BYTES_BILLED` は #154 で変えていない（`docs/design.md` 7.2・7.3）

### 3.1 領域ごとの供給元（#412・[ADR-0015](adr-0015-data-source-per-domain.md)）

領域ごとに供給元がばらばらでありうる前提で、`DataSource` の 9 関数を 6 つの **領域**（同じ時点・同じ定義で揃っていないと計算が崩れる単位）に分け、領域ごとに環境変数で値を選べる。名前は `settings.DOMAINS`、取れる値は `settings.DOMAIN_KINDS` の 1 か所:

| 領域 | 環境変数 | 中身（関数） | 取れる値 |
|---|---|---|---|
| `chain`（板） | `DATA_SOURCE_CHAIN` | `chain`（OP の気配・約定・先物・日経平均。同じ時刻でないと崩れるので中は分けない） | `bigquery` / `file`（`CHAIN_FILE`）/ `quotes`（`QUOTES_FILE`・`CALENDAR_FILE`）/ `none` |
| `calendar`（取引カレンダー） | `DATA_SOURCE_CALENDAR` | `calendar` | `bigquery` / `file`（`CALENDAR_FILE`）/ `none` |
| `iv`（IV 推移） | `DATA_SOURCE_IV` | `atm_iv` | `bigquery` / `none` |
| `daily`（日次の値） | `DATA_SOURCE_DAILY` | `atm_daily` | `bigquery` / `none` |
| `bars`（足） | `DATA_SOURCE_BARS` | `future_bars`・`option_bars` | `bigquery` / `hyperliquid` / `dukascopy` / `none`（`hyperliquid`・`dukascopy` は `future_bars` だけ。`option_bars` は 503 `no_source`。3.2） |
| `jscc`（JSCC） | `DATA_SOURCE_JSCC` | `jscc_scenarios`・`jscc_factors`（同じ回の取り込みで揃っていないと使えない）・`settlement_chain`（清算値段から作る前営業日の板。#415） | `bigquery` / `none` |

- 領域の変数が無い・空なら `DATA_SOURCE` から決める（`DATA_SOURCE` と領域の変数はどちらも前後の空白を落として読む。解決した 6 領域の値は起動時にログ `data_sources` に種類だけ出す）（今と同じ応答になる対応表。`settings.LEGACY_DOMAINS`）:

  | `DATA_SOURCE` | chain | calendar | iv・daily・bars・jscc |
  |---|---|---|---|
  | `bigquery`（既定） | `bigquery` | `bigquery` | `bigquery` |
  | `file` | `file` | `none` | `none` |
  | `quotes` | `quotes` | `file` | `none` |

- `none` = その領域の供給元が無い。板・カレンダー・IV 推移・日次の値・足は 503 `{"error":"unavailable"}`（ログの理由の符号 `no_source`）、JSCC 2 本は 200 の `{status: "unavailable", reason: "no_source"}`、清算値の板は 503。画面は欠けた領域を「読めない」・概算にして止まらない（板の `none` は #411 の板なしの手入力で始められる）
- 過去データ（`iv`・`daily`・`bars`）と `jscc` の取れる値は `bigquery` / `none` だけ（`file` は作らない。`docs/design.md` 13.1 の K25・K18）。optionchan 以外のデータを使うなら、契約の表（過去データは 8.4、JSCC は 7.7）を BigQuery に用意する。例外は `bars` の公開の取得元の値 `hyperliquid`・`dukascopy`（先物推移だけ。3.2）
- 起動時の検証: 領域ごとの未知の値、`GCP_PROJECT` は **どれかの領域が `bigquery` のときだけ** 必須、chain `file` → `CHAIN_FILE`、chain `quotes` → `QUOTES_FILE` と `CALENDAR_FILE`、calendar `file` → `CALENDAR_FILE`、bars `hyperliquid` / `dukascopy` → calendar が `none` でない、bars `dukascopy` → `AWS_ACCESS_KEY_ID`・`AWS_SECRET_ACCESS_KEY`（空でない。3 つとも空白を含まない ASCII。calendar の検証は #449、`dukascopy` は #450 で実装）。エラーの文は許される値を並べる（入力値は入れない）
- 組み立て（`sources.build`）: 領域の上書きが無ければ今の `BUILDERS[DATA_SOURCE]`、あれば `Composite`（領域 → 値 → 部品の表 `sources.PARTS`。9 関数をそれぞれの領域の部品に渡すだけ）。`bigquery` の領域が複数あっても `BigQueryRunner`・`ChainService` は 1 つを共有する（キャッシュ・single-flight・`MAX_BYTES_BILLED` もそのまま）。各領域の中で使う取引カレンダーは今のまま（`bigquery` の板・IV 推移・足・清算値の板は BigQuery のカレンダー、`quotes` の板は `CALENDAR_FILE`）
- 名乗り `GET /api/sources`: `{"schema_version": 1, "domains": {"chain": {"kind": "bigquery", "since": null}, …, "jscc": {"kind": "bigquery", "since": "2026-11-16"}}}`。`kind` = 領域の値、`since` = 取れる期間の始まり（`bigquery` のときだけ、要求できる範囲の下限の定数。データの実際の始まりではない。他は null）。BigQuery を呼ばない固定の本文、`Cache-Control: no-cache`。いつの値か（as-of）は各エンドポイントの今の項目（板 `snapshot_at`・カレンダー `version_at`・IV 推移と足 `last_at`・日次の値 `days` の最後・JSCC `business_date`）から取る
- 例（手元）: 板は自分の気配の一覧、JSCC と過去データは BigQuery = `DATA_SOURCE_CHAIN=quotes QUOTES_FILE=… CALENDAR_FILE=… GCP_PROJECT=…`（他の領域は既定の `bigquery`）
- 画面の名乗り: ブラウザは API の板を読むときに `/api/sources` を読み（`data/sources.ts`。読めた値は保つ。読めなければ全領域「不明」で止まらず、次の [最新] で読み直す）、実際に読んだ出どころ（dev の合成・ファイル選択の板・同梱のカレンダー）と合わせて、市場ピルの詳細に「供給元」の 6 行を出す（`ui/view/sources.ts`。設計 7.4）
- 食い違いの印（`data/sourceMismatch.ts`。設計 7.4・7.5）: 2 領域の名乗りがどちらも値を持ち違う = **混ぜている** とき、次を市場ピルのタグ `供給元の食い違い` と該当の行の 1 文で出す。`jscc_date`（板と JSCC。当て直しの基準日 ≠ 板から求めた基準日、今の JSCC が `not_ready`、当て直しが `no_recent`）、`jscc_keys`（板と JSCC。今の JSCC に足の銘柄が 1 件以上無い = 銘柄のキーの対応が違う可能性）、`iv_definition`（板と IV 推移。IV 推移の足があり今の板から「今」の点が求まれば、その点と過去の系列の iv30 の定義が違いうる。IV 推移の凡例の下にも 1 行）。`calendar_sq`（板の `sq_date`・`last_trading_day` が画面の取引カレンダーから求めた日と違う。`covered_until` 以下の限月だけ）は混ぜていなくても判定する。閾値は日付の一致（離れ 0 営業日で印）と件数 ≥ 1。全領域が同じ供給元（既定の全 `bigquery`）なら `calendar_sq` 以外は出ない

### 3.2 公開の取得元の足（#448・[ADR-0016](adr-0016-index-bars-public-sources.md)）

optionchan を持たない人のために、領域 `bars` の `future_bars`（先物推移・比較の先物・テクニカル・AI の `technicals`）を **公開の取得元**（申し込み・契約なしで誰でも同じ条件で取れる取得元。`docs/design.md` 13.1 の K26）の日経225 の値（指数の足）から作れる。hyperliquid は #449、dukascopy は #450、画面は #451 で実装（応答の `instrument` が `index` のとき「日経225 の値」と出し、限月の印・「今」の印を出さない）。本番の `bars` は `bigquery` のまま。

| 値（`DATA_SOURCE_BARS`） | 取得元 | 記号 | 要るもの |
|---|---|---|---|
| `hyperliquid` | 公開 API（鍵なし） | `xyz:JP225` | 取引カレンダー |
| `dukascopy` | 公式の S3（`eu-west-1`・Requester Pays。費用は使う人の AWS アカウント持ち） | `JPNIDXJPY` | 取引カレンダー・使う人の AWS の資格情報（環境変数 `AWS_ACCESS_KEY_ID`・`AWS_SECRET_ACCESS_KEY`・任意の `AWS_SESSION_TOKEN` だけを読む） |

- 足の契約: 今の `/api/future_bars` と同じ形に、上の階層の任意のキー `instrument: "index"` を足す（無ければ先物 = 今の bigquery の応答）。足ごとの `m` は今の `contract_at` の規則（その時刻の期近の限月）で付ける（前の版の画面の検査を通す。足が限月の値という意味ではない）。画面は `index` のとき「日経225 の値」と出し、限月の印・「今」の印を出さない
- 取引時間の外の足: 足の区間が先物の立会の窓（日中 8:45〜15:40・夜間 17:00〜翌 5:55。取引日だけ）に重ならない足は捨てる。1h 以上の端の足は窓の外の値動きを含む。取引カレンダーが要るので calendar が `none` の組では起動しない
- 1d: Hyperliquid は 4 時間足（境が 17:00 の取引日の境に揃う）、Dukascopy は 1 時間足を、今の bigquery と同じ取引日（17:00 の境）に束ねる。Hyperliquid の日足は終が 17:00 直前の値で、高安に寄り前・引け後の値動きを含みうる
- さかのぼれる範囲: Hyperliquid は足の長さごとに直近 約 5,000 本（1m 約 3.4 日・1h 約 208 日・1d 約 833 日）。1d の約 833 日は API の本数の上限で、`xyz:JP225` のデータの始まりは 2026-04 の前半（2026-12-31 の実測。#449）。それより前は 200 の空の足（長い過去は `dukascopy`）。範囲の外は 200 の空の足。右端は Hyperliquid がほぼ今、Dukascopy が最大 約 1 日半遅れ（`last_at` で分かる）。`/api/sources` の `since` は null
- 通信: 固定の接続先・転送を追わない・環境のプロキシを使わない・締め切り・大きさと同時の数の上限・自動の再試行なし・依存パッケージなし（Dukascopy の署名は標準ライブラリの SigV4）。失敗は 503。外へ出すのは記号・足の長さ・期間だけ（Dukascopy はファイルのパス = 記号と UTC の日付だけ。無いファイル（404）はその日・月を穴にし、1 回 80 ファイル・UTC の 1 日 2,000 ファイルを超える要求は送らずに 503）
- 設定の例（GCP なし。`api/README.md` と同じく `api/` で起動）: `DATA_SOURCE=file CHAIN_FILE=../fixtures/synthetic/latest.json DATA_SOURCE_CALENDAR=file CALENDAR_FILE=../data/calendar/calendar.json DATA_SOURCE_BARS=hyperliquid`（API のイメージには同梱のカレンダーが入っていないので `CALENDAR_FILE` を渡す）。`dukascopy` は同じ設定の `DATA_SOURCE_BARS=dukascopy` に AWS の資格情報の環境変数を足す（SSO の人は `eval "$(aws configure export-credentials --profile <名前> --format env)"`）
- 先物との差: 指数の値は先物そのものではない。別のプロジェクトでの実測（Hyperliquid と期近の先物の 1 時間足の終値 1,082 本）で差の絶対値は中央値 0.14%・95% 点 0.32%・最大 0.85%。Dukascopy は先物と比べていない（Hyperliquid の 1 時間足の終値との比 − 1 は 843 本で −0.44%〜+0.30%。#450）。差は補正しない
- 利用条件は扱わない（冒頭の 1 文のとおり。使う人が確かめて設定する）。既定（何も設定しない）では外へつながない

## 4. 中立の気配の一覧（`DATA_SOURCE=quotes`。形式のバージョン 1）

`QUOTES_FILE`（このデータ形式の JSON）と `CALENDAR_FILE`（`/api/calendar` と同じデータ形式。同梱の `data/calendar/calendar.json` を指せる）を読み、`api/src/simulator_api/quotes.py` が板の JSON にする。要求ごとに読み直すので、利用者のスクリプトがファイルを書き換えれば [最新] で新しい板になる。

```json
{
  "quotes_version": 1,
  "source": "my-broker",
  "snapshot_at": "2026-10-13T21:31:00+09:00",
  "delayed_minutes": 0,
  "future": { "contract_month": "2026-12", "price": 67900, "price_time": "2026-10-13T21:30:58+09:00" },
  "spot": null,
  "options": [
    { "contract_month": "2026-11", "type": "put", "k": 67750, "bid": 865, "ask": 880 },
    { "contract_month": "2026-11", "type": "call", "k": 67750, "bid": 1010, "ask": 1025, "volume": 12 }
  ]
}
```

（値は架空。実際は 2 限月の行使価格を並べ、少なくとも 1 限月の先物 ±5% の行を含める）

- 必須: `quotes_version`（1）・`snapshot_at`（オフセット付き）・`delayed_minutes`（≥ 0）・`future.contract_month`・`options`（1 件以上、最大 10,000 件）と各行の `contract_month`・`type`（`call` / `put`）・`k`（整数円）・`bid`・`ask`（キーは必須、値は null 可）
- 任意（省略 = null）: `source`（英数字と `_ . -` の 40 文字まで。既定 `quotes`）、`future.price`・`price_time`、`spot`、各行の `bid_iv`・`ask_iv`・`price`・`price_time`・`iv`・`volume`・`positions`・`delta`〜`vega`・`quotation`・`quotation_date`・`is_atm`（意味・単位は板の JSON と同じ。IV は %、グリークは原資産 1 単位あたり）。知らないキーは無視
- サーバーが入れるもの: 限月・先物の `last_trading_day`・`sq_date`（カレンダーの規則。第 2 金曜、休業日なら前へ）、行の並び（行使価格の昇順。同じ (限月, K, 種別) は最初の 1 件）、`reason`（`snapshot_at` が 45 分以内かつ連続売買の時間帯なら `latest`、それ以外は寄り前 / 引け後 / `closed`。7.2 と同じ時間帯）
- 使える板の判定は optionchan と同じ（`usable.board_ok`: 先物の価格があり、1 限月の先物 ±5% の 500 円の倍数の行使価格で両側気配が 60% 以上。docs/design.md 7.2）。満たさなければ 503。**ATM の近くの行使価格を必ず含める**（kabu の 50 銘柄の上限のような制約があるときも、ATM ±5% を先に）
- 形式の誤りは 503（ログ `quotes_file_invalid` に JSON の位置だけ。値は出さない）。`snapshot_at` が今から 5 分より先（未来）も形式の誤り（時計・オフセットの誤り）。`QUOTES_FILE`・`CALENDAR_FILE` が 16 MiB を超えたら読まずに 503（ログ `file_too_large`）。`/api/calendar` は `CALENDAR_FILE` を `source: "file"` で返す。`/api/atm_iv`・`/api/atm_daily`・`/api/future_bars` は 503

## 5. 新しい供給元の足し方

1. **いちばん手軽な方法（コードを足さない）**: 自分の API から気配を取り出して上の中立のデータ形式の JSON を書くスクリプトを自分の環境で動かし、API を `DATA_SOURCE=quotes QUOTES_FILE=… CALENDAR_FILE=…` で起動する（`api/README.md`「手元で動かす」）
2. **API の中に供給元を足す**: 足したい領域の関数（3.1 の表）を持つクラスを書き（取得 → `quotes.parse_quotes` / `quotes.chain_from_quotes` で板に。無いエンドポイントは `Unavailable`）、`settings.DOMAIN_KINDS` のその領域と `sources.PARTS` に名前を足す（領域ごとに選べる。`DATA_SOURCE` の一括の値にも足すときは `settings.DATA_SOURCES`・`LEGACY_DOMAINS`・`sources.BUILDERS` も）。`api/tests/test_sources.py` の組み合わせのテストが新しい値も回す。テストは合成の応答（架空の値）で書き、実際の API は CI で呼ばない。費用・回数の上限（クエリ量・流量制限）はキャッシュと single-flight で守る（`service.ChainService` が参考になる実装）
3. 板の JSON のデータ形式（バージョン 1）は変えない。新しい項目が要るならバージョンを上げる設計を先にする（`docs/design.md` 7.1）
4. 過去データ・JSCC は、契約の表（8.4・7.7）を BigQuery に用意すればコードを足さずに動く（K25・K18）。BigQuery 以外の置き場から読むなら 2 の方法で自分の部品を書く（simulator は過去データ・JSCC の `file` を持たない）

## 6. 未確認・残り

未確認:

- 立花 e 支店 API の先物・オプションの時価の有無（実測は #247。optionchan の取り込み元の差し替えの中で行う）、J-Quants・楽天・IB の料金（1 章の表の「未確認」）

後段（別 Issue の候補・待ち）:

- J-Quants の日次の値（清算値・IV）で板を組む「清算値モード」
- optionchan 側で取り込み元を差し替えられるようになったとき（optionchan のリポジトリの EPIC）の、契約の照合（固定コミットの更新）・iv30 の定義の差の確認・この文書の更新（#257）。IV・グリーク・ATM の表示・約定が空の板で画面・API・AI が動くことは合成の板で確認済み（#272。2 章の「テスト」）
- IV 推移の「今」の 1 点を、データ元の IV が無い板で気配から計算し直すか（今は出さない。optionchan の iv30 の定義が決まってから。#257）

決まったもの:

- 前営業日の清算値段から作る板（#415 で実装済み。`docs/design.md` 13.1 の K20 の案 A。JSCC の配り方・係数の作り手は K18・K19、契約は 7.7）
- 過去データ（IV 推移・日次の値・先物推移・銘柄の推移）は BigQuery 前提（`docs/design.md` 13.1 の K25。#433）。契約は 8.4、候補の比較と板の蓄積から作れるかは 8.1〜8.3、有料の契約・iv30 の定義・貯める前の過去は K22〜K24（8.5）。過去データの `file` の供給元・変換のスクリプトは作らない（#423・#424・#431 は閉じた）

## 7. JSCC の公開データ（#413）

JSCC の VaR 証拠金の計算に使う公開ファイルを、板の供給元（optionchan の BigQuery）と切り離して simulator が読めるかの調査（Spike。確認日 2026-12-12）。続く #414（JSCC を切り離して読む）・#415（清算値段から前営業日の板）の可否と作りの前提にする。オーナーの決定は 7.6（`docs/design.md` 13.1 の K17〜K20）。値（ファイルの中身・清算値段・r・g）は書かず、件数・大きさ・列名だけを書く。

- 所在の書き方: JSCC のサイトのホスト名は、このリポジトリが書かない取得元の名前の文字列を含む（CLAUDE.md の検査に当たる）ので、ホストを伏せてパスだけを書く。`<JSCC>` = JSCC（株式会社日本証券クリアリング機構）の公式サイト（`www.` で始まるホスト。検索で「日本証券クリアリング機構」と引けば出る）。トップから 清算・決済サービス > 先物・オプション取引 > 取引証拠金 > 新証拠金計算方式（VaR 方式）とは（S1）とたどれる。`<JSCC ファイル>` = ファイルの掲載先（`jscc-h.` で始まるホスト）で、S1 の「VaR証拠金計算用パラメータファイル掲載先」「銘柄別VaR証拠金額ファイル掲載先」のリンクからたどれる
- 見たもの（どれも閲覧だけ。ファイルの本体は取得していない。形式は optionchan の取り込みのコードと文書から読んだ）:

| 記号 | 文書 | 所在 |
|---|---|---|
| S1 | 新証拠金計算方式（VaR 方式）とは（ソフトウェア・パラメータファイル・各種参考ファイルの案内） | `https://<JSCC>/jscc/seisan/sakimono/shokokin_seido/VaR.html` |
| S2 | ファイルの掲載先（パラメータファイル・銘柄別 VaR 証拠金額ファイル。一覧と過去分） | `https://<JSCC ファイル>/jscc/listed-derivatives/weekday/index.html`・`…/weekday/archive.html`・`…/im/index.html`・`…/im/archive.html` |
| S3 | お知らせ「VaR 方式導入に伴う本番並行稼働を開始します」（2023-07-14） | `https://<JSCC>/jscc/information/news/20230714-01.html` |
| S4 | GUI アプリケーション仕様書 v4.0（入出力ファイルのレイアウト） | `https://<JSCC>/jscc/seisan/sakimono/shokokin_seido/u89at3000000i04f-att/GUIsiyousyo_v4.0.pdf` |

### 7.1 Q1 取得の方法と形式

**取得**（S1・S2・optionchan の `apps/ingest/src/optionchan_ingest/jscc_sync.py`・`settings.py`）:

- 認証なしの HTTPS。一覧のページ（S2 の 4 つ）から `<a href="ファイル名">` をたどる（ファイルの URL = 一覧のページと同じディレクトリ + ファイル名）。optionchan はリダイレクトをたどらず、User-Agent を付けている
- ファイル名: `BPF_IDX_YYYYMMDD_HHMM.zip`（指数の先物・OP の銘柄ごとのシナリオの値。zip の中に CSV が 1 つ）・`VaRParameter_YYYYMMDD_HHMM.csv`（VPF。信頼水準・ストレスの本数・相殺の係数）・`All-Instruments-VaR_YYYYMMDD_1600.csv`（銘柄別 VaR 証拠金額。1 枚の売り・買い。`im` の一覧）。ほかに商品カテゴリごとの BPF（`BPF_JGB`・`BPF_COM`・`BPF_SPE`・`BPF_SSO`・`BPF_ODEX`）・`APF`（割増額）・`SPF`（1700）がある（simulator は使わない）
- 版（`HHMM`）: `1100` と `1600` の 2 つ（2026-12-07〜11 の一覧）。今 simulator が読むのは optionchan と同じ `1600`（清算値段の確定後）だけ。`1100` の中身の違いは未確認（この Spike では使わない）
- 形式: CSV（UTF-8。先頭の BOM はあってもよい。改行は CRLF の想定で、optionchan は改行の種類によらず読む）。BPF の CSV はレコードの種類ごとのブロックで、各ブロックの前に `#` の見出し行: レコード 0 `DATE`（Record ID, Record Name, Date, File Type = `S`）→ 1 `INSTRUMENT`（Instrument Code, Product Group Code, Product Code, Contract Type, Put/Call Type, Contract Period Code, Underlying Period Code, Strike Price, Contract Size, Aggregation Group, Calculation Method Flag）→ 2 `PRICE`（Instrument Code, Price）→ 3 `HSPL`（Instrument Code, Scenario ID, Scenario Type, Unit PnL。銘柄 × シナリオの 1 行）→ 6 `SFR` → 7 `ASPL`。VPF はレコード 0（Level, Aggregation Group, Confidence Level, Stress Scenario Number。2024-06-07 までは Level・Aggregation Group の無い 4 列）・1 `HSRATIO`・2 `ASRATIO`。銘柄別 VaR 証拠金額は見出し 1 行の CSV（Instrument Code, Product Group Code, Margin for 1 Short, Margin for 1 Long ほか）。レイアウトの正は S4 と別紙（S1 からたどれる）
- **公開の時刻**（S2 の最終更新時刻。2026-12-07〜11 の 5 日）: 1600 版の VPF 15:30 ごろ、`BPF_IDX` 16:04〜16:09 ごろ、銘柄別 VaR 証拠金額 16:06〜16:10 ごろ（1100 版は 11:00〜11:19 ごろ）。optionchan は 18:30 JST に取り込む（ADR-0013 の「平日 17:00〜18:30 は前の営業日の JSCC」はこの取り込みの時刻による）
- **更新の頻度**: 営業日ごと（S2 の一覧に 5 営業日が並び、`archive.html` に過去分が移る。S1 は銘柄別 VaR 証拠金額ファイルを「日々公開」とする）。S3 は、VaR 方式の本番稼働（2023-11-06）の前の 2023-08-14 から本番稼働の前営業日まで、本番並行稼働として BPF・VPF を日々公開するとしたお知らせで、その間のファイルは参考ファイル（S3 の注 2）。祝日取引の実施日の扱いは未確認（S1・S3 の本文には見当たらない。確かめるには S3 の別紙・祝日取引の日の S2 の一覧を見る）
- **過去分の保持の期間**: `weekday/archive.html`（約 1.6 MB）のファイル名を数えると、1600 版の `BPF_IDX` は 2023-07-31 から 2026-12-04 まで 817 本並ぶ（2026-12-12。それより新しい日は `index.html` の側）。2023-11-06 より前の分は本番並行稼働の参考ファイル（S3）。消す期限の記述は無い。当て直しの遡り 10 営業日（ADR-0014）・#394 の過去分 126 営業日は、この保持の範囲に入る。ただし JSCC が過去分をいつまで置くかは書かれていない（未確認）
- **1 日の大きさ**: `BPF_IDX` の zip は 107〜116 MB（1600 版。S2 の 5 日。optionchan の取り込みの記録の中央値 約 120 MB）、展開すると 800 MB を超える（optionchan のコードの注記。指数の全商品を含む）。うち日経225（Product Group Code `NK225`）は 1 日 約 12,100 銘柄 × 1,422 シナリオ（H 1,250・S 172。2026-11-17〜12-11 の optionchan の取り込みの記録の中央値）。商品の内訳（2026-12-11 の件数）: 月次の OP `NK225E` 9,422 行・27 限月、週次 `NK225W*` 1,242 行、`NK225C*` 596 行、先物 `NK225F` 19・`NK225MF` 16・`NK225MCF` 4 限月。BigQuery の `jscc_var_scenario` は 1 日 約 131 MiB、optionchan の取り込みの gzip の NDJSON は 約 31 MB。VPF は 約 2.7 KB、銘柄別 VaR 証拠金額は 2.2〜2.6 MB（全商品）
- **#415 のための範囲**: 1600 版の BPF には、日経225 の月次の OP の全行使価格（C・P。27 限月）と先物 3 商品（ラージ・ミニ・マイクロ）の清算値段（PRICE の Price。2026-12-11 は日経225 の全行で欠け 0）が載る。板に要る項目のうち、行使価格（Strike Price）・限月（Contract Period Code = `YYYYMM`）・C/P はそろう。**満期（取引最終日・SQ 日）はファイルに無い**（取引カレンダーと規則から求める。optionchan の当てはめも同じ）。**気配（bid / ask）・日経平均・約定・IV は無い**。週次の OP は `YYYYMMn` の 7 桁で別商品
- 取得の回数と JSCC への負荷: 1 日 1 回なら `BPF_IDX` の zip 1 本（約 115 MB）+ CSV 2 本 + 一覧 1〜4 ページ

**contract.py の JSCC の 5 表の列と公開ファイルの対応**（`api/src/simulator_api/contract.py` の JSCC の Relation は 7 つ（同じ表を読む Relation がある）で宣言は 38 列、表 × 列で重複を除くと次の 31 行。取り込みの 4 表は公開ファイルの項目、係数の表は 7.3 の入力の記号）:

| 表 | 列 | 公開ファイルの項目 / 作り方 |
|---|---|---|
| `jscc_ingest_runs` | `business_date` | ファイル名の `YYYYMMDD`（BPF の DATE レコードの Date と一致を確かめる） |
| `jscc_ingest_runs` | `jscc_run_id` | 公開ファイルに無い（取り込みの実行が付ける ID） |
| `jscc_ingest_runs` | `status` | 公開ファイルに無い（取り込みの結果 `succeeded` / `failed`） |
| `jscc_ingest_runs` | `finished_at` | 公開ファイルに無い（取り込みの終わりの時刻。近いものは S2 の最終更新時刻） |
| `jscc_var_scenario_set` | `jscc_run_id` | 公開ファイルに無い |
| `jscc_var_scenario_set` | `scenarios`（`scenario_id`・`scenario_type`） | BPF のレコード 3 HSPL の Scenario ID・Scenario Type（最初の銘柄の並び。全銘柄で同じ並び） |
| `jscc_var_parameter` | `jscc_run_id` | 公開ファイルに無い |
| `jscc_var_parameter` | `aggregation_group` | VPF のレコード 0 の Aggregation Group（2024-06-07 までの 4 列の形は無い = 空文字列） |
| `jscc_var_parameter` | `record_id` | VPF の Record ID（0 = VAR） |
| `jscc_var_parameter` | `confidence_level` | VPF のレコード 0 の Confidence Level（% 表記） |
| `jscc_var_parameter` | `stress_scenario_number` | VPF のレコード 0 の Stress Scenario Number |
| `jscc_var_scenario` | `jscc_run_id` | 公開ファイルに無い |
| `jscc_var_scenario` | `product_code` | BPF のレコード 1 INSTRUMENT の Product Code |
| `jscc_var_scenario` | `contract_type` | INSTRUMENT の Contract Type（`FUT` / `OOP`） |
| `jscc_var_scenario` | `put_call_type` | INSTRUMENT の Put/Call Type（先物は空） |
| `jscc_var_scenario` | `contract_period_code` | INSTRUMENT の Contract Period Code |
| `jscc_var_scenario` | `strike_price` | INSTRUMENT の Strike Price（先物は空） |
| `jscc_var_scenario` | `contract_size` | INSTRUMENT の Contract Size |
| `jscc_var_scenario` | `aggregation_group` | INSTRUMENT の Aggregation Group |
| `jscc_var_scenario` | `price` | BPF のレコード 2 PRICE の Price（清算値段。1 単位あたり） |
| `jscc_var_scenario` | `pnl` | BPF のレコード 3 HSPL の Unit PnL（1 枚あたりの円。シナリオの並び順に集める） |
| `jscc_var_scenario_factor` | `business_date` | I1 |
| `jscc_var_scenario_factor` | `jscc_run_id` | X1（当てはめの実行が付ける ID。公開ファイルに無い） |
| `jscc_var_scenario_factor` | `product_code` | I3（月次の OP の限月は `NK225E`、OP の無い先物だけの限月はその先物の商品） |
| `jscc_var_scenario_factor` | `contract_period_code` | I3 |
| `jscc_var_scenario_factor` | `forward` | I2（同じ限月の先物の清算値段。無ければ OP の清算値段からパリティ = I2・I3・C1・K2） |
| `jscc_var_scenario_factor` | `nodes` | C2（13 節点の定数） |
| `jscc_var_scenario_factor` | `r` | I2・I4・I3（F′_j = F₀ + pnl_j / contract_size、r_j = ln(F′_j / F₀)） |
| `jscc_var_scenario_factor` | `g` | I2・I3・I4・K1・K2・C1・C2・C3（IV の逆算と折れ線の当てはめ） |
| `jscc_var_scenario_factor` | `check_median_rel` | `g` の入力 + I5・I6（基準の状態で当て直した 1 枚の売りの ES と銘柄別 VaR 証拠金額の相対誤差の中央値） |
| `jscc_var_scenario_factor` | `check_p90_rel` | 同じ（90 パーセンタイル） |

### 7.2 Q2 置き場と費用

| 候補 | 取得の回数と JSCC への負荷 | Cloud Run のメモリ・冷えたとき | 月額の目安 | Terraform の差分 | 取得・加工の主体 |
|---|---|---|---|---|---|
| (a) API が要求のときに取得してメモリに持つ | インスタンスが冷えるたび・日が替わるたびに `BPF_IDX`（約 115 MB）を取得（最大 2 インスタンス × 起動の回数。1 日に数回〜十数回） | 今の 512 MiB・1 vCPU・要求 60 秒・`cpu_idle`（要求の外は CPU を絞る）では、115 MB の取得 + 800 MB 超の CSV を順に読む + 当てはめ（7.3）が 1 要求に収まらない（optionchan の取り込みは 1 日分で 約 3 分。中央値）。メモリ・CPU の増量と背景の処理が要る | Cloud Run の増量分（メモリ 1〜2 GiB・常時 CPU なら月 数千円の桁。目安） | `infra/prod` の Cloud Run の資源の変更（小〜中） | 本番の API が取得して、ブラウザに返す。取得の回数が利用の回数に比例して増える |
| (b) 定期のジョブが取得して中立の形（7.4）で GCS に置き、API が読む | 1 営業日 1 回（zip 1 本 + CSV 2 本 + 一覧）。optionchan と同じ回数 | API は 1 限月 約 3〜4 MB の小さいファイルを読むだけ（今の BigQuery のクエリの結果と同じ大きさ）。冷えたときは GCS の読み 1〜数回 | Cloud Run ジョブ（1 vCPU・2 GiB × 約 5 分 / 日）+ Scheduler 1 本 + GCS（gzip で 1 日 約 30 MB、1 年で 約 8 GB）で、月 1 ドル前後（目安。無料枠しだいでそれ以下） | `infra/prod` にジョブ・Scheduler・バケット・SA の権限（中〜大。今の simulator には定期のジョブが無い） | 本番のジョブが 1 日 1 回取得・加工して保存し、API がブラウザに返す |
| (c) 利用者が自分で取得したファイルを中立の形で置き、API が読む（`quotes` と同じ考え方） | 利用者ごとに、自分で取得する回数（手・自分のスクリプト） | API はローカルのファイルを読むだけ（`QUOTES_FILE` と同じ扱い。メモリは (b) と同じ） | 0 円（利用者の手元） | なし（環境変数 `DATA_SOURCE_JSCC=file`・`JSCC_DIR` などを足すだけ） | 利用者本人（clone した人が各自で取得・変換する）。変換のスクリプト（原ファイル → 中立の形・当てはめ）が要る |
| (d) 今の optionchan の BigQuery のまま（今の `bigquery`） | optionchan の取り込みが 1 営業日 1 回 | 今のまま（限月ごとに 1 回のクエリ。スキャンは 1 日のパーティション 約 131 MiB、結果は 1 限月 約 3〜4 MB） | 今のまま（D8 の共有の上限の中） | なし | 取得・加工は optionchan（オーナーの環境）。optionchan の無い利用者は使えない（今の `no_source`） |
| （参考）ブラウザが JSCC から直接取得 | 利用者の閲覧ごと | — | — | — | 115 MB の zip をブラウザで展開する・クロスオリジンの取得（CORS の許可は未確認）で現実的でない。比較から外す |

- 観察: (a) は今の Cloud Run の形に合わず、JSCC への取得の回数も読めない。(b) と (c) は同じ中立の形（7.4）を API が読む点で同じ作りにでき、違いは「誰が取得・変換するか」（本番のジョブか利用者か）だけ。(d) はオーナーの本番の今の経路で、#414 の後も既定のまま残せる
- どれを採るか・費用とインフラを増やすか（(b) のジョブとバケット）はオーナー判断（7.6 の J2）

### 7.3 Q3 r・g を simulator 側で作れるか

当てはめの手順は optionchan の `docs/data.md`「JSCC のシナリオの r・g の当てはめ（#168）」と `apps/ingest/src/optionchan_ingest/jscc_factor.py`（純 Python・numpy なし）。#383 の手順を毎日の形にしたもの。入力:

| 記号 | 入力 | 分類 | 使い道 |
|---|---|---|---|
| I1 | 営業日（ファイル名・DATE レコード） | JSCC の公開データ | 行の日・T₀・h の起点 |
| I2 | 清算値段（BPF の PRICE） | JSCC の公開データ | F₀（先物）、σ₀（OP の IV の逆算）、使う OP の選別（5 円以上） |
| I3 | 銘柄の属性（BPF の INSTRUMENT: 商品・C/P・限月・行使価格・Contract Size・Aggregation Group） | JSCC の公開データ | 限月ごとの組み分け・Black-76 の K・1 単位への換算 |
| I4 | シナリオの値（BPF の HSPL の Unit PnL と Scenario Type） | JSCC の公開データ | F′_j、シナリオ後の OP の値 V′_ij、H / S の区別 |
| I5 | 信頼水準・ストレスの本数（VPF のレコード 0） | JSCC の公開データ | 質の列の ES |
| I6 | 1 枚の売りの証拠金（銘柄別 VaR 証拠金額ファイルの Margin for 1 Short） | JSCC の公開データ | 質の列の基準（`check_*`）。r・g そのものには要らない |
| K1 | 取引カレンダー（休業日・祝日取引の日） | simulator の既存（`/api/calendar`・同梱の `data/calendar/calendar.json`。領域 `calendar`） | SQ（第 2 金曜。休業日なら前）・T₀ =（SQ − 営業日 − 6.75/24）/ 365・h = 2 営業日後までの暦日 |
| K2 | 限月 → SQ の規則（月次 = 第 2 金曜） | simulator の既存（`model/`・`data/calendar.ts` の規則。週次は simulator は読まないので要らない） | T₀・T₁ |
| C1 | 割引の金利 0.005 | それ以外（optionchan の定数 `JSCC_FACTOR_RATE`。simulator に写す） | Black-76・パリティ |
| C2 | 節点 13 個・リッジ 1e-4 | それ以外（optionchan の定数。simulator の `nodes` の既定と同じ値） | g の折れ線 |
| C3 | 当てはめの閾値（使う OP は清算値段 5 円以上・5 本以上、IV の区間 [1e-4, 5]・1 円以下の点を除く） | それ以外（optionchan の定数） | 点の選別 |
| X1 | 実行の ID | それ以外（作る側が付ける。中立の形では営業日 + 生成時刻で足りる） | 表の間の一致の確かめ |

- **答え: JSCC の公開データ（I1〜I6）+ simulator が既に持つカレンダー（K1・K2）+ 定数（C1〜C3）で足りる**。公開データ以外のデータの取得元は要らない。足りないもの（公開データで作れないもの）の名前: 無し（定数を simulator 側に写すことと、カレンダーの版が optionchan と同じでないと T₀・h が 1 日ずれうること（D14 と同じ休業日の集合の問題）は残る）。質の列（I6）を省くと `check_*` が NULL になり、画面は質が分からないまま使う（今の API の扱い = NULL は使う）
- **CPU 時間**（合成の入力。値は出さない）: optionchan の `jscc_factor.factor_rows` を、optionchan のテストの合成の生成器（`apps/ingest/tests/jsccgen.py` の `factor_month`。既知の r・g から Black-76 で OP の pnl を作る）で 1 限月・1,422 シナリオ（H 1,250・S 172）・行使価格 91〜300 本（清算値段 1 円超の OP 171〜227 本。うち当てはめに使う OTM・清算値段 5 円以上の OP は 62 本前後で、IV の逆算はそれ × 1,422 シナリオから 1 円以下の点を除いた 約 8.8 万点）に流した
  - コマンド: scratchpad の計測スクリプト（`sys.path` に optionchan の `apps/ingest/src`・`tests` を足し、`time.process_time()` で `factor_rows` だけを測る）を optionchan の `apps/ingest/.venv/bin/python`（Python 3.13.16）で実行。環境は AMD EPYC 9R14・4 vCPU のうち 1 スレッド、負荷の低いとき
  - 結果: **当てはめ 0.37〜0.50 秒 / 限月**（CPU。プロファイルでは IV の逆算と Black-76 が 3 分の 2）。BPF を読んで質の基準を作る分は別に 0.24〜0.33 秒。1 日の全限月（月次 27・週次・先物だけの行で 約 35 行。週次と遠い限月は OP が少ない）では 10〜20 秒の見積もり（未測。限月の数 × 上の値の上限）
  - ADR-0014「選ばなかった案」の「純 Python で 1 限月 2.5〜10 秒」は #383 の Spike の実装での計測で、今の optionchan の実装（#168）ではこの 1/5〜1/20。Cloud Run（1 vCPU・1 ワーカー）で要求の中でやれば、その間ほかの要求が止まることは変わらない
  - ブラウザ（参考）: 1 限月ぶんの IV の逆算（約 8.8 万点。当てはめの支配的な部分）を今の `model/iv.ts` の `impliedVol` で Node 24.22 で 0.24 秒（CPU）。ただしブラウザで当てはめると、限月あたり OP 300 本前後 × 1,422 本の値（1 限月 約 3〜4 MB）を毎日読むことになり（ADR-0014 の「選ばなかった案」と同じ）、応答が今の r・g（限月 約 80 KB）の数十倍になる
  - numpy: simulator は numpy に依存していない（依存の追加はオーナー判断。7.6 の J3）ので測っていない
- **置き場の案**: (1) 中立の形に変換するスクリプト / ジョブの中で当てはめる（7.2 の (b)(c)。1 日 1 回 10〜20 秒で、API は結果を読むだけ = 今の `/api/jscc_factors` の作りのまま）、(2) API の中（冷えたときに 1 回。要求を止めるので背景のスレッド + キャッシュが要る。勧めない）、(3) ブラウザ（応答が大きい。勧めない）。観察としては (1) が今の作り（optionchan が作って API が返すだけ）にいちばん近い
- **照らす検証の方法**: 同じ営業日について、simulator 側で作った行と optionchan の `jscc_var_scenario_factor` を (product_code, contract_period_code) ごとに比べる: `r` は全要素の最大の絶対差（同じ式なので浮動小数の誤差の範囲）、`g` は節点ごとの差の分位、`forward`・`check_*` の差、行の有無（g が空の限月・行なしの限月の一致）。値は貼らず件数と誤差の分位だけを記録する。BigQuery は `business_date = @d` の 1 日 約 6 MB（最小課金 10 MiB）。さらに今の画面の当て直し（`model/jsccRefit.ts`）を両方の r・g で流し、ES の差を合成のポジションで見る（`tests/model/jsccRefit.test.ts` の種つき乱数のポジションと同じ作り）

### 7.4 Q4 中立のファイルの形の案

**位置づけ（#414・K18）: 利用者が自分でアダプタ（`sources.PARTS` の `jscc` の部品）を書くときの入力の形の例（simulator は読まない）**。simulator は JSCC の `file` のアダプタを作らず、JSCC は BigQuery の表（7.7 の契約）から読む。下の表は #413 の調査の記録として残す。

| 方式 | 良い所 | 悪い所 |
|---|---|---|
| JSCC の原ファイルをそのまま読む（API が `BPF_IDX` の zip・VPF・銘柄別 VaR 証拠金額を読む） | 利用者は落としたファイルを置くだけ（変換の手間が無い）。手を加えない形で持てる | API が 115 MB の zip と 800 MB 超の CSV を読み、当てはめ（7.3）もする（7.2 の (a) と同じ重さ）。JSCC のレイアウトの変更（2027-04・2027-08 の予定。S1）が API に直接効く。日経225 以外の指数の行も読み飛ばす |
| 中立の JSON に書き出したものを読む（変換のスクリプト / ジョブが原ファイルから日経225 の月次 OP・先物だけを抜き、当てはめも済ませる） | API は今の BigQuery の読みと同じ大きさ（1 限月 約 3〜4 MB）を読むだけで、今の応答の形をそのまま作れる。JSCC のレイアウトの変更は変換の側だけで吸収できる。合成の fixture で API のテストが書ける | 変換のスクリプトが要る（取得・展開・当てはめ。7.3 の (1)） |

案（中立の JSON。形式のバージョン `jscc_version: 1`。1 営業日 = 1 ディレクトリ `<JSCC_DIR>/<YYYY-MM-DD>/`、その中に日の値 `day.json` と限月ごとの `NK225-<YYYYMM>.json`。限月で分けるのは、今の API が限月ごとに読みキャッシュする（1 件 約 4 MB）のと同じ単位にするため。遡り（10 営業日）は前の日のディレクトリの `day.json` を読む）:

| ファイル | 項目 | 型 | 単位・意味 | 必須 |
|---|---|---|---|---|
| `day.json` | `jscc_version` | 整数 | 形式のバージョン（1） | 必須 |
| `day.json` | `business_date` | 文字列 `YYYY-MM-DD` | JSCC の営業日（ファイル名の日） | 必須 |
| `day.json` | `file_version` | 文字列 | 原ファイルの版（`1600`） | 必須 |
| `day.json` | `generated_at` | 文字列（オフセット付きの日時） | 変換した時刻（実行の ID の代わり。X1） | 必須 |
| `day.json` | `source` | 文字列（英数字と `_ . -`、40 文字まで） | 変換の名乗り（`quotes` の `source` と同じ規則） | 任意 |
| `day.json` | `aggregation_group` | 文字列 | 日経225 の集計グループ（今は `IDX_IDX`） | 必須 |
| `day.json` | `confidence_level` | 数 | VPF のレコード 0 の信頼水準（%） | 必須 |
| `day.json` | `stress_scenario_number` | 整数 | ストレスのうち使う本数 | 必須 |
| `day.json` | `scenario_types` | 文字列の配列（`H` / `S`） | シナリオの並び（長さ n。添字 = `pnl`・`r` の添字） | 必須 |
| `day.json` | `factors` | オブジェクト または null | 当て直しの r・g（null / 無し = 当てはめていない。`/api/jscc_factors` は `no_source`） | 任意 |
| `day.json` | `factors.nodes` | 数の配列（13） | z の節点（昇順） | `factors` があれば必須 |
| `day.json` | `factors.rows[]` | 配列 | 限月ごとの行 | 同上 |
| `day.json` | `factors.rows[].key` | 文字列 | `NK225E-YYYYMM`（月次の OP の限月）/ `NK225F-YYYYMM` など（先物だけの限月） | 同上 |
| `day.json` | `factors.rows[].forward` | 数 | F₀（円） | 同上 |
| `day.json` | `factors.rows[].r` | 数の配列（n） | 先物の対数リターン（無次元。量子化しない。API が今と同じく × 1e6 の整数にする） | 同上 |
| `day.json` | `factors.rows[].g` | 数の配列（13 × n）または null | IV の対数変化（無次元。シナリオ j・節点 m が `g[j*13+m]`）。先物だけ・当てはめられない限月は null | 同上 |
| `day.json` | `factors.rows[].check_median_rel`・`check_p90_rel` | 数 または null | 推定の質（比。I6 が無ければ null） | 任意 |
| `NK225-<YYYYMM>.json` | `jscc_version`・`business_date` | 同上 | `day.json` と同じ値（違えば `inconsistent`） | 必須 |
| `NK225-<YYYYMM>.json` | `contract_period` | 文字列 `YYYYMM` | 限月 | 必須 |
| `NK225-<YYYYMM>.json` | `instruments[]` | 配列 | 限月の月次の OP（C/P の全行使価格）と先物 3 商品の行 | 必須 |
| `NK225-<YYYYMM>.json` | `instruments[].key` | 文字列 | 今の API の銘柄のキー（`NK225E-YYYYMM-C|P-行使価格` / `NK225F|NK225MF|NK225MCF-YYYYMM`） | 必須 |
| `NK225-<YYYYMM>.json` | `instruments[].aggregation_group` | 文字列 | 集計グループ | 必須 |
| `NK225-<YYYYMM>.json` | `instruments[].contract_size` | 整数 | 取引単位（1 枚あたりの倍率） | 必須 |
| `NK225-<YYYYMM>.json` | `instruments[].price` | 数 | 清算値段（円 / 1 単位） | 必須 |
| `NK225-<YYYYMM>.json` | `instruments[].pnl` | 整数の配列（n） | 原ファイルの Unit PnL のまま（**1 枚あたりの円**。1 単位の値は ÷ `contract_size`。先物はシナリオの損益、OP はシナリオ後の評価額） | 必須 |

- 大きさ: 1 限月 約 300〜450 行 × 1,422 個の整数で 3〜4 MB（JSON）。上限は `QUOTES_FILE` と同じ 16 MiB / ファイル。`day.json` は r・g で 約 35 行 × 最大 160 KB = 約 6 MB
- 版の上げ方: 項目を足すだけなら版はそのまま（知らないキーは無視）、意味・単位を変えるときは `jscc_version` を上げる（板の JSON・`quotes` と同じ規則）

今の応答の各項目と案の対応:

| 応答 | 項目 | 案のどこから |
|---|---|---|
| `/api/jscc_scenarios` | `schema_version` | API の定数（1） |
| 同 | `status` | API（`ok` / `unavailable`） |
| 同 | `business_date` | 要求の日 = 読んだディレクトリの `day.json` の `business_date` |
| 同 | `confidence_level`・`stress_scenario_number`・`scenario_types` | `day.json` の同じ名前の項目 |
| 同 | `instruments[].key`・`aggregation_group`・`contract_size`・`price`・`pnl` | `NK225-<YYYYMM>.json` の `instruments[]` の同じ名前の項目（要求のキーだけ） |
| 同 | `missing` | API（要求のキーのうち `instruments[]` に無いもの） |
| 同 | `reason`（unavailable） | `not_ready` = その日のディレクトリ・`day.json` が無い、`inconsistent` = 限月のファイルと `day.json` の `business_date`・`pnl` の長さ（n）が違う、`no_source` = 領域の供給元が無い |
| `/api/jscc_factors` | `schema_version`・`status` | API |
| 同 | `business_date` | 使った日（遡ったときは前の日）の `day.json` の `business_date` |
| 同 | `requested_date` | 要求の日 |
| 同 | `confidence_level`・`stress_scenario_number`・`scenario_types` | 使った日の `day.json` |
| 同 | `nodes` | 使った日の `factors.nodes` |
| 同 | `scale` | API の定数（r × 1e6・g × 1e4） |
| 同 | `rows[].key`・`forward`・`check_median_rel`・`check_p90_rel` | `factors.rows[]` の同じ名前の項目 |
| 同 | `rows[].r`・`rows[].g` | `factors.rows[].r`・`g` を API が量子化（今と同じ） |
| 同 | `missing` | API（要求の限月のうち `factors.rows[]` に無いもの） |
| 同 | 遡りの判定（`pick_factor_date`） | 基準日から前の営業日のディレクトリを新しい順に 10 日まで（今の取り込みの記録 = ディレクトリの有無、質 = `factors.rows[].check_median_rel`） |
| 同 | `reason`（unavailable） | `not_ready`・`no_recent`（10 日のどれも使えない）・`no_source`（`factors` が無い日しか無いときも） |

### 7.5 Q5 #414・#415 に渡す結論

決定（`docs/design.md` 13.1 の K17〜K20、2026-12-12）を受けた今の状態:

- **#414（JSCC を板の供給元と切り離して読む）: 済み**。JSCC の領域は BigQuery 前提（K18）で、板が `file`・`quotes` でも `DATA_SOURCE_JSCC=bigquery` で全領域 `bigquery` と同じ応答になることをテストで固めた（`api/tests/test_sources.py` の `test_jscc_with_file_or_quotes_board_matches_bigquery`、`tests/ui/jsccBoardSources.test.ts`）。JSCC の `file`（`JSCC_DIR`）のアダプタは作らない。JSCC の表を自分で用意する人向けの契約は 7.7、r・g は optionchan のまま（K19）
- **#415（清算値段から前営業日の板）: 済み**（K20 の案 A。清算値段を bid = ask に入れ、清算値の板だけ使える板の判定を変える。板の供給元が無い・板が取れないときのフォールバックだけで、画面に「前営業日の清算値」と出す）。API は `GET /api/settlement_chain`（2 章の「清算値の板」・7.7）、画面は 2 章の「画面」。前営業日の 1600 版で値が固定になること（1600 版の公開（16:10 ごろ）か取り込みの後から、次の営業日の同じ時刻まで同じ板）は理由の 1 行「次の公開（営業日の 16 時過ぎ）まで値は変わらない」で示す。今の必要証拠金の JSCC の基準日は清算値段の日にそろえた

### 7.6 オーナー判断が要るもの

**決定: `docs/design.md` 13.1 の K17〜K20（2026-12-12。K17 = JSCC の公開データを画面・加工した値・AI への入力に使う作り、J1・J2 → K18 BigQuery 前提、J3 → K19 optionchan のまま、J4 → K20 案 A）**。下の表は判断の前の記録として残す。

判断の前は `docs/design.md` 13.2 の D16〜D18 に行で載せた（J1・J2 = D16、J3 = D17、J4 = D18）。Spike は決めない。

| # | 論点 | 関わる節 | 選択肢 | Spike の観察 |
|---|---|---|---|---|
| J1 | 配り方（clone した人が各自で取得 / 本番が取得して配る） | 7.2 | 各自で取得する形に限る（7.2 (c)）/ 本番のジョブで取得して API で返す（(b)）も認める | 今のオーナーの本番は、見る人 = 取得の主体の本人だけ（IAP） |
| J2 | 置き場（7.2）と費用・インフラの増加 | 7.2 | (b) ジョブ + GCS（月 1 ドル前後・Terraform 中〜大）/ (c) 利用者のファイル（0 円・Terraform なし）/ (d) 今のまま / 組み合わせ | (a) は今の Cloud Run に合わない |
| J3 | 係数 r・g の作り手 | 7.3 | optionchan のまま（(d) の人だけ）/ simulator の変換のスクリプト・ジョブにも持つ（optionchan の手順を移す。純 Python なら依存なし、numpy なら依存の追加） | 純 Python で 1 限月 0.5 秒以下（今の optionchan の実装） |
| J4 | #415 の板の気配の扱い | 7.1 | 清算値段を bid = ask に入れる / `quotation` に入れて清算値で評価するモード（スコープ外の「清算値モード」）を先にする / 使える板の判定を清算値の板だけ別にする | ファイルに気配は無い。今の判定（両側気配 60%）は気配を前提にしている |

### 7.7 JSCC のインターフェイスの契約（#414。K18・K19）

JSCC の領域（`DATA_SOURCE_JSCC=bigquery`）が読む BigQuery の 5 表の形。optionchan を使わずに JSCC の表を自分で用意する人（自分の取り込み・変換で同じ表を作る人）は、この形に合わせれば `/api/jscc_scenarios`・`/api/jscc_factors`・`/api/settlement_chain`（清算値段から作る前営業日の板。#415。同じデータセットの取引カレンダー `trading_calendar_latest` も読む。無ければ 503）がそのまま動き、板の供給元（`bigquery` / `file` / `quotes`）によらず画面の今の必要証拠金・シナリオの点・テール・追証の線が JSCC の計算になる（全領域 `bigquery` と同じ応答 = `api/tests/test_sources.py` の `test_jscc_with_file_or_quotes_board_matches_bigquery`）。

- **正は `api/src/simulator_api/contract.py`**（JSCC の 8 つの Relation。同じ表を読む Relation がある）。下の 5 つの表は、その表名・列・型・必須・配列と一致する（`api/tests/test_contract.py` の `test_jscc_contract_doc_matches_relations`。列を足す・消すと落ちる）。読むのは書いた列だけで、ほかの列があってもよい
- 型は BigQuery の schema の表記。**必須** = REQUIRED（コードが非 NULL を前提にする）、**配列** = REPEATED。どちらでもない列は NULLABLE でよい。ただし NULLABLE の列でも、`scenarios`・`confidence_level`・`stress_scenario_number`・`pnl` は値が無い（空・長さ違いを含む）と `inconsistent`、`r` は値が無い・長さ違いの行を使わない（その限月は `missing`）、`price` は NULL の OP を画面が `missing` にする
- **絞り込み**: 5 表とも `business_date`（DATE）と `file_version`（STRING）の列を持つ（下の表に行が無い表でも WHERE で使う）。どの表も `business_date`（DATE。JSCC の営業日。日のパーティションにする。要求の基準日と等号、遡りは範囲）と `file_version`（STRING。公開ファイルの版。`'1600'` だけを読む）。`jscc_var_scenario`・`jscc_var_scenario_factor` はさらに `product_code IN ('NK225E', 'NK225F', 'NK225MF', 'NK225MCF')`（月次の OP とラージ・ミニ・マイクロの先物）、`jscc_var_scenario` は限月 `contract_period_code`（`YYYYMM` の文字列。清算値の板は限月で絞らず `product_code IN ('NK225E', 'NK225F')`・`contract_type IN ('OOP', 'FUT')` の全限月の 7 列 = `pnl` を読まない）、`jscc_var_parameter` は `record_id = 0`・`aggregation_group = 'IDX_IDX'`
- **取り込みの記録と照らし方**: 基準日の `jscc_ingest_runs` のうち `status = 'succeeded'` で `finished_at` が最新の行の `jscc_run_id` を、その日の取り込みとする（無ければ `not_ready`）。ほかの表の行の `jscc_run_id` がそれと違えば `inconsistent`（取り直しの途中など。応答は 200 の `unavailable`）。1 回の取り込みで 4 表（と r・g の表）を同じ `jscc_run_id` で書く
- **遡り**（`/api/jscc_factors`。ADR-0014）: 基準日の r・g が使えなければ、基準日を含め、基準日から 21 暦日（`settings.JSCC_FACTOR_RANGE_DAYS`）の中で succeeded の取り込みがある日（取引カレンダーではなく `jscc_ingest_runs` の日）を新しい順に 10 日（`JSCC_FACTOR_MAX_BACK`）まで探す。使える日 = 要求の限月の行（OP・先物のどちらか）がそろい、`NK225E` の行の `check_median_rel` が 5%（`JSCC_FACTOR_MAX_MEDIAN_REL`）以下（NULL は使う。先物だけの限月の行は見ない）。どれも使えなければ `no_recent`
- **r・g の作り方**（K19）: `jscc_var_scenario_factor` は optionchan が `jscc_var_scenario` から毎日当てはめる派生の表。手順・入力・定数は 7.3（optionchan の `docs/data.md`「JSCC のシナリオの r・g の当てはめ（#168）」と `apps/ingest/src/optionchan_ingest/jscc_factor.py`）。simulator は当てはめない。`/api/jscc_factors` もシナリオの並び・信頼水準・ストレスの本数は同じ日の `jscc_var_scenario_set`・`jscc_var_parameter` から読む（`jscc_run_id` が違えば `inconsistent`）。r・g を作らないときも、この表は（行が空のまま）置く。行が無ければ `/api/jscc_factors` は `no_recent` で、画面はシナリオの点・テール・追証の線を概算に戻す（今の必要証拠金は 4 表だけで JSCC の計算になる）。表そのものが無いとクエリが失敗して 503（画面は「読めない」）になる
- **置き場の設定**: `DATA_SOURCE_JSCC=bigquery`・`GCP_PROJECT`（表のあるプロジェクト）・`BQ_DATASET`（表のあるデータセット。既定 `optionchan_tokyo`）・`BQ_LOCATION`。**制約**: `GCP_PROJECT`・`BQ_DATASET` は `bigquery` の領域すべてで 1 つ（領域ごとに別のデータセットは選べない）。JSCC の表だけを自分のデータセットに置くなら、ほかの領域は `bigquery` 以外（`file`・`quotes`・`none`）にするか、ほかの領域の表も同じデータセットに置く。API のサービスアカウントに、そのデータセットの `roles/bigquery.dataViewer` と、`GCP_PROJECT` のプロジェクトの `roles/bigquery.jobUser`（ジョブはこのプロジェクトで走る）が要る
- 例の値はすべて架空（この文書・テストに公開ファイルの値を書かない。7 章の冒頭）

#### `jscc_ingest_runs`（取り込みの記録。1 回の取り込み = 1 行）

| 列 | 型 | 必須 | 配列 | 意味・単位 |
|---|---|---|---|---|
| `business_date` | DATE | 必須 | — | JSCC の営業日（遡りで日ごとの取り込みを引く） |
| `jscc_run_id` | STRING | 必須 | — | 取り込みの ID（ほかの表の行と照らす。形は自由） |
| `status` | STRING | 必須 | — | 取り込みの結果。`succeeded` の行だけを使う（`failed` などは無視） |
| `finished_at` | TIMESTAMP | 必須 | — | 取り込みの終わりの時刻（同じ日に succeeded が複数あれば最新を使う） |

#### `jscc_var_scenario_set`（シナリオの並び。1 日 1 行）

| 列 | 型 | 必須 | 配列 | 意味・単位 |
|---|---|---|---|---|
| `jscc_run_id` | STRING | 必須 | — | 取り込みの ID |
| `scenarios` | RECORD | — | 配列 | シナリオの並び。0 始まりの添字が `jscc_var_scenario.pnl`・`jscc_var_scenario_factor.r` の添字。要素の `scenario_type`（STRING・REQUIRED）が `H`（ヒストリカル）/ `S`（ストレス）、`scenario_id`（STRING）は読まない |

#### `jscc_var_parameter`（VaR のパラメータ。集計グループごと）

| 列 | 型 | 必須 | 配列 | 意味・単位 |
|---|---|---|---|---|
| `jscc_run_id` | STRING | 必須 | — | 取り込みの ID |
| `aggregation_group` | STRING | 必須 | — | 集計グループ（日経225 は `IDX_IDX`） |
| `record_id` | INTEGER | 必須 | — | パラメータのレコードの番号（`0` = VaR の信頼水準・ストレスの本数だけを読む） |
| `confidence_level` | FLOAT | — | — | ES の信頼水準（% 表記。例 `97.5`） |
| `stress_scenario_number` | INTEGER | — | — | ストレスのシナリオのうち ES に使う本数 |

#### `jscc_var_scenario`（銘柄ごとのシナリオの値。1 銘柄 = 1 行）

| 列 | 型 | 必須 | 配列 | 意味・単位 |
|---|---|---|---|---|
| `jscc_run_id` | STRING | 必須 | — | 取り込みの ID |
| `product_code` | STRING | 必須 | — | 商品（`NK225E` = 月次の OP、`NK225F`・`NK225MF`・`NK225MCF` = ラージ・ミニ・マイクロの先物） |
| `contract_type` | STRING | 必須 | — | `OOP`（OP）/ `FUT`（先物）。ほかは読み飛ばす |
| `put_call_type` | STRING | — | — | `C` / `P`（OP だけ。先物は NULL） |
| `contract_period_code` | STRING | 必須 | — | 限月（`YYYYMM`）。画面の足の限月（板の `contract_month`）と同じ月 |
| `strike_price` | NUMERIC | — | — | 行使価格（円。整数。OP だけ。先物は NULL）。画面の足の `k` と一致して引く |
| `contract_size` | INTEGER | 必須 | — | 取引単位（1 枚あたりの倍率。ラージ 1,000・ミニ 100・マイクロ 10） |
| `aggregation_group` | STRING | 必須 | — | 集計グループ（`IDX_IDX`。ほかのグループの銘柄は無い扱い） |
| `price` | FLOAT | — | — | 清算値段（円 / 1 単位。先物・OP とも。OP は清算値の NOV の元。NULL の OP は無い扱い = `missing`。清算値の板（#415）の `bid` = `ask`。NULL・0 以下はその行の気配なし） |
| `pnl` | INTEGER | — | 配列 | シナリオの値（**1 枚あたりの円**。`contract_size` を掛けた後。先物はシナリオの損益、OP はシナリオ後の評価額）。長さ = `scenarios` の本数、添字 = シナリオの添字 |

#### `jscc_var_scenario_factor`（当て直しの r・g。1 行 = 日 × 商品 × 限月。K19）

| 列 | 型 | 必須 | 配列 | 意味・単位 |
|---|---|---|---|---|
| `business_date` | DATE | 必須 | — | JSCC の営業日 |
| `jscc_run_id` | STRING | 必須 | — | 当てはめた元の取り込みの ID（その日の `jscc_ingest_runs` と照らす） |
| `product_code` | STRING | 必須 | — | 月次の OP の限月は `NK225E`、OP の無い先物だけの限月はその先物の商品 |
| `contract_period_code` | STRING | 必須 | — | 限月（`YYYYMM`） |
| `forward` | FLOAT | 必須 | — | 基準日のその限月の F₀（円。急変の係数の x = ln(F_S / F₀) に使う） |
| `nodes` | FLOAT | — | 配列 | IV の節点 z（13 個・昇順。先物だけの行は空） |
| `r` | FLOAT | — | 配列 | 限月の先物の対数リターン（無次元。長さ = シナリオの本数、添字 = `pnl` の添字） |
| `g` | FLOAT | — | 配列 | 13 節点の IV の対数変化（無次元。長さ 13 × シナリオの本数、シナリオ j・節点 m が `g[j*13+m]`。先物だけの行は空） |
| `check_median_rel` | FLOAT | — | — | 推定の質（基準の状態で当て直した 1 枚の売りの ES と JSCC の値の相対誤差の中央値。比。NULL = 分からないまま使う） |
| `check_p90_rel` | FLOAT | — | — | 同じ相対誤差の 90 パーセンタイル（画面に推定の質として出すだけ） |

## 8. 過去データの差し替え先（#416）

過去データの 4 本（IV 推移 `/api/atm_iv`・日次の値 `/api/atm_daily`・先物推移 `/api/future_bars`・銘柄の推移 `/api/option_bars`。領域 `iv`・`daily`・`bars`。3.1）を、optionchan の BigQuery の表と切り離して差し替えられるかの調査（Spike。確認日 2026-12-12）と、その後の決定。**過去データの 4 本は BigQuery 前提**（`docs/design.md` 13.1 の K25。JSCC の K18 と同じ）で、このリポジトリが示すのは 8.4 のインターフェイスの契約（表・列・型・意味）だけ。ファイル用のアダプタ・変換のスクリプトは使う人が用意する（simulator は過去データの `file` を持たない）。8.1〜8.3 は Spike の観察（契約の表を自分で作るときの材料）、決定（K22〜K25）と判断の前の記録は 8.5。市場の値は書かず、件数・期間・大きさ・誤差の要約だけを書く。

### 8.1 Q1 必要最小限（使う機能 × 項目・期間・粒度）

コード（`ui/components/`・`ui/view/`・`data/`・`model/`）から、機能ごとに実際に読む項目を拾った。「期間」の列は画面・ツールが読みに行く範囲。今の optionchan の表にある範囲は 8.2 の (f)（どれも 2018-10-19 から）。

| エンドポイント | 使う機能 | 使う項目 | 期間 | 粒度（`tf`） | 領域が `none` のときに失うもの |
|---|---|---|---|---|---|
| `/api/atm_iv` | IV 推移の画面（`ui/components/useIvHistory.ts`・`ui/view/ivHistory.ts`・`ivLoad.ts`） | `tf`・`start`・`end`（読んだ範囲の継ぎ足しと左の終わりの判定）・`last_at`（「今」の印を出すか・読み込み中の印）・`bars[].t, o, h, l, c`（ローソク足 / 折れ線） | 右端の 1 回分（1m 3 日・1h 60 日・1d 365 日）から、パンで左へ 2010-01-01 まで（データは 2018-10 から） | 1m（5m・15m は画面が束ねる）・1h（4h は画面が束ねる）・1d | IV 推移の画面が「読めない」。「今」の 1 点（板から計算。`model/constantMaturity.ts`）だけでは系列にならない |
| `/api/atm_iv` | AI の `iv_stats` の今の IV（`ui/components/ivStatsData.ts`・`ui/view/aiIvStats.ts`） | `last_at`・`bars[].t, c`（最後の足の終値と、確定していない日の終値の近似） | 1h の右端の 1 回分（60 日） | 1h | 今の IV が最後の日次の終値に代わる（ツールは動く。`daily_close`） |
| `/api/atm_daily` | AI の `iv_stats` の統計（`ui/view/aiIvStats.ts`・`model/ivStats.ts`） | `days[].d, t, iv`（分位・変化・スパイク・実現ボラとの差）、`f1, l1, f2, l2`（2 営業日の動きの組 = β・動きの分布。`data/atmDaily.ts` の `atmMoves`） | 全期間（窓は 1y・3y・all。all は表の始まりから） | 日（JST 9:00〜15:00 の最後の行 = 日中の終値） | ツールが `no_data` |
| `/api/atm_daily` | 追証マップの過去の点（`ui/components/useAtmMoves.ts`・`ui/view/holdMap.ts`） | `days[].d, iv, f1, l1, f2, l2`（2 営業日の組の `dx`・`ivRatio`・`ivPt`） | 全期間（注記に最初と最後の月） | 日 | 過去の点が出ず [再試行] だけ（マップの面・線は板から作るので残る） |
| `/api/atm_daily` | 過去の急落の再生（`data/replay.ts`） | `days[].d, t, iv, f1, l1, f2, l2, v1, v2`（同じ限月のフォワードをつないだ原資産・期間構造の倍率） | 出来事の範囲（2018-12-03 から 2026-08-05 までの 8 件。`REPLAY_DATA_FROM` = 2018-10-01 より前は `no_data`） | 日 | 再生が `no_data`（全部の出来事） |
| `/api/future_bars` | 先物推移の画面（`ui/view/futHistory.ts`・`useIvHistory.ts` の `useFutureBars`） | `tf`・`start`・`end`・`last_at`・`bars[].t, o, h, l, c, m`（`m` は限月の境の印と「今」の印の限月の一致） | IV 推移と同じ（右端の 1 回分から 2010-01-01 まで） | 1m（5m・15m）・1h（4h）・1d | 先物推移の画面が「読めない」 |
| `/api/future_bars` | AI の `technicals`（`ui/components/technicalsData.ts`・`ui/view/aiTechnicals.ts`・`model/technicals.ts`） | `start`（左の 1 回分の範囲）・`bars[].t, h, l, c, m`（`m` は限月をまたぐ変化を除く） | 1d: 右端 365 日 + 左 365 日（約 2 年）、1h: 60 日 + 60 日（約 120 日） | 1d・1h | ツールが `no_data` |
| `/api/option_bars` | 銘柄の推移（`ui/components/useOptionBars.ts`・`ui/view/optHistory.ts`） | `tf`・`ltd, k, type`（要求との一致の検査だけ）・`last_at`（「最後の値」の時刻）・`bars[].t, o, h, l, c, bid, ask, bid_iv, ask_iv, trade, trade_iv` | 1 銘柄の一生（取引最終日の 100 日前から取引最終日まで）。今の限月と、建てた足の限月（終わった限月も） | 1h・1d | 銘柄の推移が「読めない」 |

- **どの機能も使っていない項目**: `/api/atm_daily` の `start`・`end`（形の検査だけ。`end` と同じ値がサーバーの ETag に入る。`start` は定数）、`/api/atm_iv` の `o`・`h`・`l` は `iv_stats` では使わない（IV 推移の画面のローソク足は使う）、`/api/future_bars` の `o` は `technicals` では使わない（画面は使う）、`/api/option_bars` の `ltd`・`k`・`type` は要求の写しの検査だけ。`v1`・`v2` は再生だけが使う（`iv_stats`・追証マップは使わない）
- **最小限のまとめ**（差し替え先に要るもの）: iv = 30 日固定の ATM IV の 1 分ごとの値（1m の画面が要らなければ 1 時間ごと）、daily = 取引日ごとの日中の終値の iv30 と 1・2 限月のフォワード・最終取引日（再生に 1・2 限月の ATM IV）、bars の先物 = ラージ期近の 1 分足（`technicals` だけなら 1 時間足と日足）、bars の銘柄 = 銘柄ごとの 1 時間足の mid の四本値と足の終わりの気配・気配の IV・約定。期間は、再生と `iv_stats` の all が 2018-10 からを前提にし、ほかは右端の数日〜2 年

### 8.2 Q2 候補の比較

**どれも申し込み・登録・有料の呼び出しをしていない**（公開ページの閲覧だけ）。

| 候補 | 取れる期間 | 粒度 | 費用（公開の範囲） | iv | daily | bars（先物） | bars（銘柄） |
|---|---|---|---|---|---|---|---|
| (a) 利用者が自分で貯めた板（`quotes` の気配の一覧を時刻ごとに保存したもの。8.3） | 貯め始めてから（それより前は作れない） | 貯める間隔（1 分〜1 時間） | 0 円（板の供給元の費用は 1 章。置き場は 8.3 の大きさ） | 作れる（データ元の IV と `is_atm` が無い板の定義は K23 の案 A。8.4） | 作れる | 作れる（`future.price` があれば） | 作れる（約定は `price` がある板だけ） |
| (b) 日次の有料データ API（1 章の表の日次の候補 = J-Quants） | 未確認（この Spike では仕様・料金のページを閲覧していない。確かめる方法: 公開の API 仕様の「データの提供期間」を読む） | 日次（1 章: 27:00 ごろ更新） | 1 章の記述（スタンダード以上・月 3,300 円・税込。2025-08 の報道。要再確認） | 1d だけ（行使価格ごとの IV・基準ボラティリティから日次の値を組む。定義は iv30 と違う） | 作れる見込み（1・2 限月の清算値・IV・原資産価格。時刻は清算の時点で日中の終値ではない） | 日足だけ（先物の日次の四本値があるかは未確認） | 日足の四本値・清算値（気配・気配の IV が無い） |
| (c) JSCC の公開ファイルの清算値段（7 章） | 2023-07-31 から（2023-11-06 より前は参考ファイル。7.1） | 1 営業日 1 回（1600 版） | 0 円（取得と置き場は 7.2） | 1d だけ（清算値段から Black-76 で IV を出して組む。定義は iv30 と違う） | 作れる（先物の清算値段 = f1・f2、清算値段の IV = iv・v1・v2。時刻は清算の時点） | 1 日 1 点（四本値は無い） | 1 日 1 点の清算値段（気配・約定が無い） |
| (d) 証券会社の API の過去の足 | IB: 期限が過ぎた先物は満期から 2 年まで、**期限が過ぎたオプションは無い**。kabu ステーション API・立花 e 支店 API: 先物・オプションの過去の足を返す口が仕様に無い | IB: 1 分以上の足（30 秒以下は 6 か月まで。取得の回数の制限あり: 小さい足で 10 分に 60 回まで・同じ要求を 15 秒以内に繰り返さない） | IB: 口座・データの購読（非プロの額は未確認。1 章） | 未確認（IB の IV の足が日経225 の先物・指数に出るかは未確認） | 作れない（終わった限月のオプションが無い） | IB は作れる見込み（2 年まで） | 作れない（終わった限月が無い。今の限月だけなら IB で貯められる = (a) と同じ） |
| (e) 無料の公開データ（日経平均プロフィルの指数値、FRED の日経平均） | 未確認（日経平均プロフィルの無料のダウンロードは日次 3 年分という検索結果のみ） | 日次 | 無料（指数のダウンロード）。ほかに有料のデータ（年間契約） | 1d だけ・**別の定義**（日経平均ボラティリティー・インデックスは iv30 と別の算出方法の指数） | 作れない（フォワード・最終取引日が無い。`f1`・`l1` は必須） | 作れない（指数で先物ではない） | 作れない |
| (f) 今の optionchan の表（基準） | 3 表とも 2018-10-19〜2026-12-11（データのある日 2,498 = UTC の日付の数）。`atm_cm_iv` 約 167 万行（`iv30` あり 88%）、`future_price` 約 167 万行、`option_price_hourly` 約 2,000 万行・取引最終日 100 個（2018-11-08 から） | 1 分（iv・先物）・1 時間（銘柄） | D8 の共有の上限の中 | 今のまま | 今のまま | 今のまま | 今のまま |

- 観察: Q1 の最小限（2018-10 からの日次と 1 分の IV・先物・銘柄の 1 時間足）を **ひとつで満たす候補は (f) だけ**。(a) は形はそろうが期間が貯め始めから、(b)(c) は日次だけ（1m・1h の IV 推移・銘柄の 1 時間足は作れない）、(d) は終わった限月のオプションが無い、(e) は定義が違い IV だけ。組み合わせ（例: daily を (b) か (c)、iv・bars を (a)）は、領域ごとに供給元を分けられる今の作り（3.1）でそのまま表せる。組み合わせたときは iv と daily の定義が違いうる（8.4 の「iv30 の定義」）
- 日次の候補 (b)(c) で daily を作ると、`t` が清算の時点（日中の終値の 15:00 ではない）・`iv` が iv30 と違う定義になる。追証マップ・`iv_stats`・再生は日々の比・差を使うので形は崩れないが、今の系列とつなぐと段差が出うる（未測。確かめる方法: 同じ日の (f) の `atm_daily` と (c) から組んだ値の差の分位を、値を書かずに測る）

### 8.3 Q3 板の蓄積から作れるか

**(1) iv30**: 今の定義（`model/constantMaturity.ts` = optionchan の `sql/cm/atm_cm.sql`）は、限月の基準をデータ元の `is_atm`、IV をデータ元の `bid_iv`・`ask_iv` の中値から取る。どちらも `quotes` では任意（2 章）なので、無い板では値が出ない。代わりの定義の案:

| 案 | 基準 k0 | 行使価格ごとの IV | 30 日の補間 | 差（合成の板。下） |
|---|---|---|---|---|
| 今 | `is_atm` の行使価格 | `bid_iv`・`ask_iv` の中値（データ元） | 今の規則（m1 / interp / m2） | — |
| A（K23 で採用） | 正規化の ATM の基準 B（限月の合成先物の最寄り。`docs/design.md` 5.9） | 気配の価格から Black-76（限月の F・T・r）で求めた bid・ask の IV の中値（正規化が `bid_iv` の無い板で出す板の IV 列と同じ） | 今と同じ | 差の絶対値 中央値 0.001pt・90% 0.002〜0.003pt・最大 0.003pt |
| B | （使わない） | 自前のスマイル（`docs/design.md` 5.3）の F での IV（モデルの ATM IV） | 今と同じ分散の補間（限月の日数は SQ 9:00 まで） | 中央値 0.008〜0.027pt・90% 0.026〜0.081pt・最大 0.110pt |

- 測り方: 合成の板（`scripts/synthBoard.ts` の `latest`・`night_early`・`pre_open` の 3 つ × スナップショットの日を 0〜29 日ずらした 10 通り × 種 10 通り = 各 100 枚、m1 10・interp 80・m2 10）で、今の定義の iv30 と、同じ板を `quotesOnlyChainJson`（データ元の IV・`is_atm` などを null）にしてから案 A・B で求めた iv30 の差。値が出なかった板は 0 枚。コマンド: scratchpad の vitest のファイル（`scripts/synthBoard.ts`・`data/normalize.ts`・`model/constantMaturity.ts`・`model/smile.ts` を import）を `npx vitest run --config <scratchpad の設定>` で実行。環境は Node 24.22・vitest 5.0.2
- `is_atm` を 1 行使価格ずらした感度（今の定義のまま、600 通り）: 差の絶対値 中央値 0.000pt・90% 0.003pt・最大 0.011pt。基準の行使価格の選び方は iv30 にほとんど効かない（F は近い 5 本の中央値、IV は F をはさむ 2 本の補間のため）
- **読み方の注意**: 合成の板のデータ元の IV は、生成に使った真の F で気配の価格から Black-76 で求めたもの（`scripts/synthBoard.ts` の `ivPct`）なので、案 A の差が小さいのは作りの上で当然で、**定義の差の下限**（仕組みが同じことの確認）にすぎない。実データでの差は、データ元の IV と Black-76 の整合（`docs/design.md` 付録 A.3: RMSE 0.13〜0.22pt）と、データ元の ATM 表示と合成先物の最寄りの一致（同 付録 A.4: 74〜82%）の程度に効く。実データでの差は未測（確かめる方法: optionchan の板の数日分で今の定義と案 A を並べ、差の分位だけを記録する。#257 の iv30 の差の確認と同じ作業）
- 案 B は節点の作り方（OTM 側だけ・補間）の差が出る分、A より差が大きい。A は「データ元の IV の代わりに気配から求める」だけの置き換えで、今の定義の手順（近い 5 本・9 本・補間）を保つ

**(2) 足**（どれも 8.4 の契約の表の列と同じ意味で作れば、API がそのまま読む）:

- 先物の足: 貯めた板の `future.price`・`future.price_time`（任意）を時刻の順に並べ、今の `/api/future_bars` と同じ規則（`price_time` の分で切る・始 / 終は `(price_time, snapshot_at)` の順で最初 / 最後・高 / 安は最大 / 最小・`price` が無い / 0 以下の行は捨てる・`m` は取引カレンダーから）で 1 分足に束ねる。`price_time` が無い供給元は `snapshot_at` で代える（立会の外で止まった値の扱いが変わる）。1 分より粗く貯めると 1m の足はその間隔の点になる
- 銘柄の 1 時間足: 板の行（限月 × 行使価格 × 種別）ごとに、時（`started_at` = 時の始まり）で束ねる。`option_price_hourly` の列と同じ意味: `mid_open/high/low/close` = 両側気配の mid の始高安終、`bid_close`・`ask_close`・`bid_iv_close`・`ask_iv_close` = 時の中の最後の行の気配と気配の IV（IV が無い板は案 A と同じく Black-76 で求めるか null）、`trade_close`・`iv_close` = 時の中の最後の約定（`price`・`iv`。無い板は null）、`last_at` = 時の中の最後のスナップショット。取引最終日は板の `last_trading_day`
- iv: 貯めた板ごとに iv30 を求め（今の定義か案 A）、時刻つきの点として持つ。daily は取引日ごとの 9:00〜15:00 の最後の点の iv30 と、そのときの 1・2 限月の F・最終取引日・ATM IV（`constantMaturityIv` の `m1`・`m2`）

**(3) 大きさと作れない期間**:

| 貯める間隔 | 1 日の回数（日中 7 時間 + 夜間 13 時間の目安） | 1 日の大きさ（bid / ask だけ） | 同（任意の項目も） |
|---|---|---|---|
| 1 分 | 1,200 | 生 約 98 MB・gzip 約 12 MB | 生 約 220 MB・gzip 約 23 MB |
| 5 分 | 240 | 生 約 20 MB・gzip 約 2.4 MB | 生 約 44 MB・gzip 約 4.6 MB |
| 15 分 | 80 | 生 約 6.5 MB・gzip 約 0.8 MB | 生 約 15 MB・gzip 約 1.5 MB |
| 1 時間 | 20 | 生 約 1.6 MB・gzip 約 0.2 MB | 生 約 3.7 MB・gzip 約 0.4 MB |

- 測り方: 合成の板（`latest` 404 行使価格・`--wide` 644 行使価格（件数は種別でその 2 倍））を `quotes` の形（4 章）にして 1 回分の JSON の大きさを測り、60 回分を時刻と気配を少しずつ変えて NDJSON にまとめた gzip の大きさから 1 行あたりに直し、実際の板の行数（約 1,100 件 = 2 限月の行使価格 × 種別。`docs/design.md` 4.3）に掛けた。1 行（行使価格 × 種別 = 1 件）あたり 生 約 74 B（bid / ask だけ）・約 170 B（任意の項目も）、gzip 約 9 B・約 17 B。合成の気配は実際より規則的で、gzip の効きは実データより良く出うる（目安）
- 参考: optionchan の `option_price` は 2,498 日で 1 日平均 約 48 MB（BigQuery の論理サイズ、約 30 万行 / 日。2026-12-12 のパーティションのメタデータ）
- 貯めた板は API が読むものではない（API が読むのは 8.4 の表だけ）ので、置き場と形は使う人が決める。参考: 1 分の生の JSON は 1 回 約 80〜190 KB
- **貯め始める前の過去は作れない**: 再生の出来事（2018-12 から）・`iv_stats` の all・追証マップの過去の点の大半・終わった限月の銘柄の推移は、貯め始めてからの分しか無い。埋めるには、daily だけなら (b)(c) と組む（(c) は 2023-07 から = 2024-08 以降の 4 件の出来事だけ）、全部なら (f)。決定は K24（貯めてから使う。もっと前の過去が要る人は自分で用意して 8.4 の表に入れる）

### 8.4 過去データのインターフェイスの契約（#433。K25）

過去データの 3 領域（`DATA_SOURCE_IV`・`DATA_SOURCE_DAILY`・`DATA_SOURCE_BARS` が `bigquery`）が読む BigQuery の表の形。optionchan を使わずに過去データを自分で用意する人（板を貯めて作る・日次の候補から組む・ほかの置き場から移す人）は、この形の表を用意すれば `/api/atm_iv`・`/api/atm_daily`・`/api/future_bars`・`/api/option_bars` がそのまま動き、8.1 の機能（IV 推移・AI の `iv_stats`・追証マップの過去の点・過去の急落の再生・先物推移・AI の `technicals`・銘柄の推移）が使える。応答の形は `docs/design.md` 7.1 のまま（足に束ねる・日次の値を選ぶのは SQL と API）。ファイルを読む供給元（`file`）・変換のスクリプトは simulator に無く、使う人が用意する（K25）。

- **正は `api/src/simulator_api/contract.py`**（`atm_cm_iv`・`atm_cm_daily`・`future_bars`・`option_bars` と、日足・先物の限月に使う取引カレンダーの `trading_calendar` の 5 つの Relation。`atm_cm_iv` と `atm_cm_daily` は同じ表を読む）。下の 4 つの表は、その表名・列・型・必須・配列と一致する（`api/tests/test_contract.py` の `test_history_contract_doc_matches_relations`。列を足す・消すと落ちる）。読むのは書いた列と下の「絞り込み」の列だけで、ほかの列があってもよい。読む SQL は `api/src/simulator_api/sql/` の同じ名前のファイル
- 型・必須・配列の表記は 7.7 と同じ（**必須** = REQUIRED。どちらでもない列は NULLABLE でよい。この 4 表に配列の列は無い）。TIMESTAMP は時刻（瞬間）、DATETIME は JST の壁時計（タイムゾーンなし）、金額は円、IV は %（小数にしない。板の JSON と同じ）
- **1 行の単位**: `atm_cm_iv` は時刻ごとに 1 行（同じ `created_at` を 2 行にしない）、`future_price_latest` はスナップショット（`created_at`）ごとにラージ先物の期近の四半期限月の 1 行、`option_price_hourly` は (限月, 行使価格, 種別, 足の始まり) ごとに 1 行（同じ足が 2 行あれば足になる最初の行を使い、残りはログ `option_bars_duplicate` に数える）
- **粒度**: `atm_cm_iv`・`future_price_latest` は 1 分を最小にする（画面の 1m の足が 1 分）。粗い間隔（5 分・1 時間）で入れた表もそのまま読め、1m の足がその間隔の点になるだけ。1 時間足は SQL が UNIX 秒で切り、日足は API が 1 時間足を取引日（JST + 7 時間の日付から土日と `is_trading_day = false` の日を飛ばした日。夜間は次の取引日）に束ねる。`option_price_hourly` は 1 時間足が最小（日足は API が同じ規則で束ねる）
- **絞り込みとパーティション**（どれもクエリパラメータ。SQL の静的検査が守る = `api/tests/test_atm_iv.py`・`test_atm_daily.py`・`test_option_bars.py`）:
  - `atm_cm_iv`: `created_at >= @start_at AND created_at < @end_at`（半開区間）。`created_at` でパーティションにする（今の表は月のパーティション）。IV 推移は 1 回に最大 3 日（1m）・100 日（1h）・400 日 + 前の 10 日（1d）、日次の値は 2010-01-01 から範囲の終わりの日（JST 0 時。含まない）までの全期間を 1 回で読む
  - `future_price_latest`: **テーブル関数**（引数 `start_at TIMESTAMP, end_at TIMESTAMP`）で、`created_at` が `[start_at, end_at)` の行を返す（今の optionchan はスナップショットごとに最新の完了した取り込みの行を選ぶ。表をそのまま返す関数でもよい）。足の範囲の 10 分先まで読む（`FUTURE_BARS_READ_AFTER_MINUTES`）。板の領域（`DATA_SOURCE_CHAIN=bigquery`）も同じ関数の `price`・`price_time`・`contract_month` を板の時刻の 1 秒の範囲で読む（`contract.py` の `future_price`）
  - `option_price_hourly`: `last_trading_day = @ltd AND target_price = @k AND type = @type AND started_at >= @start_at AND started_at < @end_at`。絞り込みの列は `last_trading_day`（DATE・必須。限月の最終取引日）・`target_price`（INTEGER・必須。行使価格の円）・`type`（INTEGER・必須。`1` = call、`2` = put）。今の表は `last_trading_day` の月のパーティション（`require_partition_filter`）と `target_price, type, started_at` のクラスタ。1 回は 1 銘柄の一生（取引最終日の 100 日前の JST 0 時から取引最終日の翌日の JST 0 時まで）。取引最終日が 2018-10-01 より前の銘柄はクエリを出さない（`OPTION_BARS_MIN_LTD_ISO`）
  - `trading_calendar_latest`: ビュー（最新の版の全行）。絞らずに全行を読む
- **1 回のクエリ量の上限**（`settings.QUERY_MAX_BYTES_BILLED` と `MAX_BYTES_BILLED` の小さい方）: `atm_cm_iv`・`future_bars`・`option_bars` 64 MiB、`atm_cm_daily` 128 MiB。超えるジョブは BigQuery が拒み 503（画面は「読めない」）。日次の値は全期間の 8 列を毎回読むので、その大きさがこの上限の中に収まる表にする
- **確定と作り直し**: API は終わりが 48 時間より前の範囲（`ATM_IV_SETTLED_HOURS`。銘柄は取引最終日の翌日の JST 0 時から 48 時間 = `OPTION_BARS_SETTLED_HOURS`）を確定とみなして 1 日キャッシュし、日次の値は JST 8:00 に前日の日中が確定したとみなす（`ATM_DAILY_SETTLED_AT`）。表の行を作り直すならその時間の内だけにする（外を書き直すと、キャッシュが切れるまで最大 1 日は前の値が出る）
- **iv30 の定義**（`atm_cm_iv.iv30`。`m1_*`・`m2_*` は同じ計算の限月ごとの値）:
  - 今の定義（データ元の IV と ATM の表示がある板。optionchan の `sql/cm/atm_cm.sql` と同じ = `model/constantMaturity.ts`。`docs/design.md` 13.4 の IV 推移の「今」の 1 点）: 限月ごとに、使える気配（bid > 0、ask ≥ bid、スプレッドが中値の 30% 以下）の中値と、データ元の `bid_iv`・`ask_iv` の中値（mid IV）を使う。基準 k0 = ATM の表示（`is_atm`）の行使価格、F = k0 に近い 5 本のうち call・put の中値が両方ある行使価格の C − P + K の中央値（3 本以上。`m1_forward`・`m2_forward`）、行使価格ごとの IV = k0 に近い 9 本の call・put の mid IV の平均、限月の ATM IV = F をはさむ 2 本の IV を log K で線形に補間（`m1_iv`・`m2_iv`）。SQ = 最終取引日の次の営業日の 9:00 JST、T = SQ までの暦日（秒は切り捨て）。1 限月 = SQ がその時刻より後で最終取引日が最も早い限月、2 限月 = その次。1 限月の T1 ≥ 30 なら 1 限月の ATM IV、3 ≤ T1 < 30 なら 1・2 限月の総分散 σ²T を T について線形に補間した 30 日の値、T1 < 3 なら 2 限月の ATM IV
  - データ元の IV・ATM の表示が無い板（`docs/design.md` 13.1 の K23 = 8.3 の (1) の案 A）: mid IV を、気配の価格から Black-76（限月の F・T・r）で求めた bid・ask の IV の中値にし、基準 k0 を合成先物の最寄り（`docs/design.md` 5.9 の基準 B）にする。ほかの手順（近い 5 本・9 本・補間・30 日の規則）は今の定義と同じ
  - 別の定義の値（日次の候補の清算値段から求めた IV など）も入れられるが、API・画面は定義を見分けない（`/api/sources` の名乗りは `bigquery` のまま。食い違いの印 `iv_definition`（3.1）は名乗りが違うときにしか出ない）。定義を混ぜると、IV 推移・追証マップ・`iv_stats`・再生の比に段差が出うる（8.2）
- **置き場の設定**: 7.7 と同じ（`GCP_PROJECT`・`BQ_DATASET`・`BQ_LOCATION`。`bigquery` の領域すべてで 1 つのデータセット。サービスアカウントの権限も同じ）。表・関数・列が無いとクエリが失敗して 503。IV 推移の日足・先物推移・銘柄の推移の日足は同じデータセットの `trading_calendar_latest` も読む（無ければ 503。カレンダーの領域が `file` でも、`bigquery` の過去データは BigQuery のカレンダーを使う = 3.1）
- 例の値は書かない（市場の値。8 章の冒頭）

#### `atm_cm_iv`（30 日固定の ATM IV と 1・2 限月の値。時刻ごとに 1 行）

| 列 | 型 | 必須 | 配列 | 意味・単位 |
|---|---|---|---|---|
| `created_at` | TIMESTAMP | 必須 | — | その値の時刻（スナップショットの時刻）。パーティションの列。IV 推移の足の区間と `last_at`（範囲の中の最後の行。`iv30` が NULL の行も数える）、日次の値の日（JST の日付）と日中の終値の行（JST 9:00〜15:00 の両端を含む窓の最後の行）を決める |
| `iv30` | FLOAT | — | — | 30 日固定の ATM IV（%。上の「iv30 の定義」）。NULL = その時刻は求まらなかった（足の値に入れず、全部 NULL の足は返さない）。日次の値は NULL の行を終値の候補にしない（`iv`） |
| `m1_last_trading_day` | DATE | — | — | 1 限月の最終取引日（日次の値の `l1`）。NULL の行は終値の候補にしない |
| `m1_forward` | FLOAT | — | — | 1 限月のフォワード F（円。`f1`）。NULL の行は終値の候補にしない。終値の行で有限で正でない日は返さない |
| `m2_last_trading_day` | DATE | — | — | 2 限月の最終取引日（`l2`）。`m2_forward` と組で、片方でも無ければ両方 null |
| `m2_forward` | FLOAT | — | — | 2 限月のフォワード F（円。`f2`） |
| `m1_iv` | FLOAT | — | — | 1 限月の ATM IV（%。`v1`。過去の急落の再生の期間構造の倍率。無ければ画面は iv30 の比に戻す） |
| `m2_iv` | FLOAT | — | — | 2 限月の ATM IV（%。`v2`。`m2_forward`・`m2_last_trading_day` の組があるときだけ使う） |

#### `future_price_latest`（先物の現在値。テーブル関数。スナップショットごとに 1 行）

| 列 | 型 | 必須 | 配列 | 意味・単位 |
|---|---|---|---|---|
| `created_at` | TIMESTAMP | 必須 | — | スナップショットの時刻（関数の引数の範囲で絞る列）。足の `last_at` = 足に入った行の最大 |
| `price` | FLOAT | — | — | ラージ先物の期近の四半期限月の現在値（円。丸めない）。NULL・0 以下の行は捨てる |
| `price_time` | DATETIME | — | — | その値がついた時刻（JST の壁時計）。足はこの時刻で切る（立会の外で値が止まった行は前の足に入り、新しい足を作らない）。始値・終値はこの時刻（同じなら `created_at`）の順で最初・最後、高値・安値は最大・最小（約定の高安ではない）。NULL の行は捨てる |
| `contract_month` | DATE | 必須 | — | その行の先物の限月。照合のログだけに使う（足の限月 `m` は取引カレンダーから求める = 足の取引日以後に取引最終日がある最初の四半期限月） |

#### `option_price_hourly`（銘柄ごとの 1 時間足。限月 × 行使価格 × 種別 × 足の始まりで 1 行）

| 列 | 型 | 必須 | 配列 | 意味・単位 |
|---|---|---|---|---|
| `started_at` | TIMESTAMP | 必須 | — | 足の始まり（正時） |
| `mid_open` | FLOAT | — | — | 両側の気配の中値（(bid + ask) / 2。円）の足の始値 |
| `mid_high` | FLOAT | — | — | 同じ中値の高値 |
| `mid_low` | FLOAT | — | — | 同じ中値の安値 |
| `mid_close` | FLOAT | — | — | 同じ中値の終値（足の中の最後の気配の行） |
| `bid_close` | INTEGER | — | — | `mid_close` の行の bid（円） |
| `ask_close` | INTEGER | — | — | `mid_close` の行の ask（円） |
| `bid_iv_close` | FLOAT | — | — | `mid_close` の行の bid の IV（%。有限で正でなければ null で返す） |
| `ask_iv_close` | FLOAT | — | — | `mid_close` の行の ask の IV（%。同） |
| `trade_close` | INTEGER | — | — | 足の中の最後の約定の値段（円。正でなければ約定なし） |
| `iv_close` | FLOAT | — | — | `trade_close` の約定の IV（%。約定があり有限で正のときだけ返す） |
| `last_at` | TIMESTAMP | — | — | 足に入った最後のスナップショットの時刻（応答の `last_at` = 残した足の最大。約定だけの足は NULL でよい） |

- 気配あり = `mid_*` の 4 つが有限で正、安値 ≤ 始値・終値 ≤ 高値、`bid_close`・`ask_close` が正で bid ≤ ask。そうでない足は捨てずに気配の値（四本値・bid・ask・両方の IV）を null にする。気配も約定も無い足は返さない（`docs/design.md` 7.1）

#### `trading_calendar_latest`（取引カレンダーの最新の版。ビュー。休業日に当たる平日ごとに 1 行）

| 列 | 型 | 必須 | 配列 | 意味・単位 |
|---|---|---|---|---|
| `version_at` | TIMESTAMP | 必須 | — | 版の時刻（版が混ざっていれば最新の版の行だけを使う） |
| `calendar_date` | DATE | 必須 | — | 休業日に当たる平日（祝日・年末年始など。土日の行は置かない） |
| `is_trading_day` | BOOLEAN | 必須 | — | true = その日も取引する（祝日取引）、false = 休業。日足の取引日は false の日と土日を飛ばす。SQ・取引最終日の規則は true の日も休業日に数える（`docs/design.md` 7.5） |
| `status` | STRING | — | — | `confirmed`（確定）/ `planned`（予定） |
| `name` | STRING | — | — | 休業日の名前（`/api/calendar` の `name`） |
| `covered_until` | DATE | 必須 | — | 版の値（全行で同じ）。確定の最終日 |
| `listed_until` | DATE | 必須 | — | 版の値（全行で同じ）。載っている最後の日（これより後の平日の休業日は分からない） |

- カレンダーの領域（`DATA_SOURCE_CALENDAR=bigquery`）・板の領域の `bigquery` も同じビューを読む

### 8.5 決定（K22〜K25）と判断の記録

**決定: `docs/design.md` 13.1 の K22〜K25（2026-12-13）**:

- K22（H1）: オーナーの本番は有料のデータを契約しない（optionchan の表で足りる）。ほかの利用者が有料のデータを使うかはその人の判断で、使う人は 8.4 の契約の表を用意する
- K23（H2）: iv30 の定義は案 A（8.3 の (1)。データ元の IV がある板は今の定義のまま）。契約の `iv30` の意味として 8.4 に書いた
- K24（H3）: 貯めてから使う（ほかの利用者が板を貯めて導入するときの話）。作れない期間は作らない。もっと前の過去が要る人は自分で用意して契約の表に入れ、画面はあるデータの範囲だけを使う。オーナーの本番は今の optionchan の表のまま
- K25: 過去データの 4 本は BigQuery 前提（JSCC の K18 と同じ）。このリポジトリは 8.4 の契約だけを書き、ファイル用のアダプタ・変換のスクリプトは使う人が用意する。Spike の後に起票した 3 本（#423 = iv・daily の `file`、#424 = bars の `file`、#431 = 貯めた板から作るスクリプト）は作らずに閉じた。候補ごとの取り込み（8.2 の (b)(c)(e)）も作らない（有料のデータを使うか・どの候補を使うかは使う人の判断 = K22）。(d) の証券会社の過去の足は終わった限月のオプションが無く、銘柄の推移・daily の最小限を満たさない

下の表は判断の前の記録として残す（判断の前は 13.2 の D20〜D22。H1 = D20、H2 = D21、H3 = D22）。

| # | 論点 | 関わる候補 | 選択肢 | Spike の観察 |
|---|---|---|---|---|
| H1 | 有料の候補を契約するか | (b)・(d)・(e) の有料 | 契約しない / J-Quants（1 章の料金）/ IB の購読 / 日経の有料データ（年間契約） | どれも申し込み・呼び出しをしていない。日次の候補は 1m・1h の IV 推移・銘柄の 1 時間足を満たさない |
| H2 | iv30 の定義（データ元の IV・`is_atm` の無い板と、別の供給元の系列） | — | 今の定義のまま（無い板では出さない）/ 案 A（気配から Black-76・基準は合成先物）/ 案 B（モデルの ATM IV）/ 別の定義の系列を印つきで並べる | 合成の板で案 A の差 ≤ 0.003pt・案 B ≤ 0.11pt（仕組みの確認。実データの差は未測で、`docs/design.md` 付録 A.3 の RMSE 0.13〜0.22pt の程度が効く）。IV 推移の「今」の 1 点（6 章の残り）と同じ論点 |
| H3 | 貯める前の過去（2018-10 から）の扱い | — | 貯め始めてからだけ（古い出来事・all の窓は欠ける）/ daily だけ日次の候補で埋める（定義の印つき）/ 今の optionchan のまま残す（領域ごとに既定の `bigquery`） | 板の蓄積は過去を作れない。(c) は 2023-07 から、(f) は 2018-10 から |
