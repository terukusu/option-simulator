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

## 1. 候補の比較（確認日 2026-10-19）

日経225オプションの板（行使価格ごとの bid / ask）を、建てる前の検討に使える頻度で取れるかを見た。**どれも実際には呼んでいない**（口座・費用・契約が要るため）。条件は各社の公開ページの記述で、解釈は利用者が各社に確かめること。

| 候補 | 取れる項目（日経225 OP / 先物 / 日経平均） | 頻度 | 動く場所 | 条件（口座・費用・利用規約） | 出典（確認日） |
|---|---|---|---|---|---|
| optionchan（今の既定） | OP の bid / ask・bid / ask の IV・約定・約定 IV・データ元のグリーク・取引高・建玉・清算値・ATM の表示、ラージ先物 1 本、日経平均 | 毎分（ページの時刻で約 15 分遅れ） | クラウド（BigQuery） | 取引所の公開ページの取り込み。データの利用条件は取り込み元のサイトの規定による（利用者が確かめる） | `docs/design.md` 4 章（2026-10-19） |
| kabu ステーション API（三菱 UFJ e スマート証券） | `/board/{symbol}` に現値・売買高・最良気配（**Bid と Ask の名前が本来と逆**: `BidPrice` = 最良売気配）・IV・Delta・Gamma・Theta・Vega（「オプション銘柄かつ日通しの場合のみ」）。`/symbolname/option` で限月・行使価格（0 = ATM）から銘柄コード。先物の清算値。建玉残の項目は見当たらない | リアルタイム（REST・PUSH） | **手元の PC**: kabu ステーション（Windows アプリ）を起動し `http://localhost:18080/kabusapi`。トークンはアプリの終了・ログアウト・早朝の強制ログアウトで無効 | 口座。kabu ステーションの Professional プラン以上で無料。情報系は秒間 10 件ほど、**登録銘柄は REST / PUSH 合わせて最大 50 銘柄**（2 限月の全行使価格（数百銘柄）は一度に持てない）。「取得した…内容は、お客さまご自身でご利用いただく場合に限り…**複製、加工、再利用、転載、第三者への販売・再配信・共同利用を禁止**」「**第三者が作成されたプログラム等を利用することを禁止**」 | https://raw.githubusercontent.com/kabucom/kabusapi/master/reference/kabu_STATION_API.yaml 、https://kabu.com/item/kabustation_api/default.html （2026-10-19） |
| 立花証券 e 支店 API | 対象商品は日本株式（現物・信用）。マスタに先物・オプション銘柄の問い合わせはあるが、時価情報が先物・オプションに対応するかは **未確認** | リアルタイム（REQUEST / EVENT（WebSocket）） | クラウドから可（HTTPS。特定の OS・アプリに依らない） | 口座。無料。専用ページに「当社提供情報は、蓄積、編集および加工等は禁止」の記述（ページ内の扱いは要確認） | https://www.e-shiten.jp/api/ 、https://www.e-shiten.jp/e_api/ （v4r10。2026-10-19） |
| J-Quants | `/v2/derivatives/bars/daily/options/225`: 四本値（日通し・夜間・日中）・取引高・建玉・限月・行使価格・取引最終日・SQ 日・清算値・理論価格・基準ボラティリティ・原資産価格・IV・金利。**気配（bid / ask）は無い** | 日次（27:00 ごろ更新） | クラウドから可（API キー） | スタンダード以上（検索結果では月 3,300 円・税込。2025-08 の提供元の報道発表。要再確認）。規約本文は未確認 | J-Quants の API 仕様（デリバティブの日次の四本値・データの更新時刻のページ）（2026-10-19） |
| 楽天証券 MARKETSPEED II RSS | Excel の関数で先物 OP の時価（IV を含む市況）。関数名・項目は未確認 | リアルタイム | **手元の PC**（Windows・MARKETSPEED II・Excel） | 口座。規約未確認 | https://marketspeed.jp/guide/manual/ms2rss_function.pdf （検索結果のみ。2026-10-19） |
| Interactive Brokers | 日経 225 の先物・オプションの気配（購読） | 遅延は無料・リアルタイムは購読 | 手元の TWS / IB Gateway 経由の API | 口座・データの購読料（非プロの額は未確認）。表示・再配布は購読の規約による | https://www.interactivebrokers.com/ibis/marketData.php （検索結果のみ。2026-10-19） |

読み取れること:

- **板（行使価格ごとの気配）を毎分以上で取れるのは証券会社の API**（kabu・IB。立花は未確認）。J-Quants は日次で気配が無いので、今の画面（気配の mid から F・スマイル）には足りない（清算値と IV で組む「清算値モード」（`docs/design.md` 7.2 の 5。後段）向き）
- kabu は **手元の PC のアプリが要り**（Cloud Run から直接は呼べない）、**50 銘柄の上限**で 2 限月の全行使価格は持てない（ATM の近くに絞る・入れ替えながら読む）。さらに「第三者が作成されたプログラム等の利用の禁止」「加工の禁止」があり、clone した人が本ツールで kabu の値を使う方式が条件に合うかは **オーナー判断・証券会社への確認が要る**（#154 の懸念）
- 証券会社の API はどれも口座が前提で、値は「本人が使う」範囲。本ツールは本人の環境（自分の GCP・手元）で動かす前提なので、他人に配ることにはならないが、規約の文言は各社で確かめる

## 2. 板の契約（板の JSON の必須 / 欠けうる）

データ形式はバージョン 1 のまま（`schema_version: 1`。キーは省略しない。欠けは null。省略してよいのは `source`・`quotation`・`quotation_date`・`is_atm` だけ。知らないキーは無視）。下の「欠けうる」は、**供給元によって全行 null でよい**項目。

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
| `quotation`・`quotation_date` | 任意・欠けうる | 「清算値」モード（後段）用。今は運ぶだけ |
| `is_atm` | 任意・欠けうる | IV 推移の「今」の 1 点（optionchan と同じ定義の iv30。`model/constantMaturity.ts`。`bid_iv`・`ask_iv` も使う）が出ない（誤った点は出さない。シナリオの水準の基準は最新の足の終値になる）。ATM の判定は自前（5.9）なので影響なし |
| `spot.price`・`spot.price_time` | 欠けうる（キーは必須） | ヘッダの「日経平均」が — |
| `source` | 任意 | ヘッダの「データ元」に出す |

AI（ツール・文脈。docs/design.md 14 章）は上の欠けうる項目を直接は読まない（文脈にデータ元のグリーク・`bid_iv` / `ask_iv`・数量・建玉を送らない。数字は気配から自前で計算した値）。ただしスマイルを通して `price` を間接に使う（上の `price` の行。気配が両側とも無く約定だけがある側の節点）ので、約定が欠けるとその分だけスマイルと AI の結果が変わりうる（正しい挙動で、壊れはしない）。`iv_stats` は `/api/atm_daily`・`/api/atm_iv`（optionchan の表 `atm_cm_iv` の iv30）を読むので、供給元が変わると iv30 の定義が少し違いうる（optionchan 側でデータ元の値との差を測る。#257）。列の形式は変わらないので壊れない。

テスト（#154・#272）: 欠けうる項目をすべて null にした板は `scripts/synthBoard.ts` の `quotesOnlyChainJson`（合成の `latest.json` から作る。fixture のファイルにはしない）。

- `tests/data/quotesOnly.test.ts`: 検証・F の回復・スマイル・印・板の IV 列・足の評価、AI のツールの結果と文脈（`scripts/aiToolsFixture.ts` の `buildAiToolsFixture`。`fixtures/synthetic/ai_tools.json` と同じ組み立て）が元の板と同じ（データ元の名前を除く。合成の `latest.json` には約定だけの側が無いので、約定からの節点の経路はこの比較に入らない）、IV 推移の「今」の 1 点が null
- `api/tests/test_service.py` の `test_roundtrip_quotes_only_board`: `bigquery` の経路で option_price の欠けうる列が全部 NULL の行 → `/api/chain` が `latest` の板（全キーあり、欠けは null）。`DATA_SOURCE=quotes` の経路は `api/tests/test_quotes.py`
- 画面の縦・横スクロールと折り返し: `npm run ui:check -- --quotes-only`（手元の検査。dev の `/fixtures/latest.json` を気配だけの板に差し替える）

取引カレンダー（`/api/calendar`）は板とは別のエンドポイント。供給元が返せなければ 503 で、画面は同梱の版（`data/calendar/calendar.json`）を使う。`source` が `bigquery` 以外の API の版は、ヘッダの前提に「API の版」と出す。IV 推移（`/api/atm_iv`）・日次の値（`/api/atm_daily`）・先物推移（`/api/future_bars`。#190）・銘柄の推移（`/api/option_bars`。#319）は optionchan の表だけから作っており、他の供給元では 503（IV 推移・追証マップの過去の点・先物推移・銘柄の推移は「読めない」）。

## 3. API の供給元のアダプタ

`api/src/simulator_api/sources.py`:

- `DataSource`（Protocol）: `chain()`（`/api/chain`）・`calendar()`（`/api/calendar`）・`atm_iv(req)`・`atm_daily()`・`future_bars(req)`（#190）・`option_bars(req)`（#319）・`jscc_scenarios(req)`（#382。JSCC の VaR パラメータ。今の必要証拠金）。失敗は `service.Unavailable`（503 `{"error":"unavailable"}`。理由の符号だけをログに）か任意の例外（503・ログは型だけ）
- JSCC の VaR パラメータ（`/api/jscc_scenarios`。#382）は `bigquery` の供給元だけ（optionchan の JSCC の 4 表）。`file`・`quotes` は 200 の `{status: "unavailable", reason: "no_source"}` を返し、画面は今の必要証拠金を概算に戻して理由（データ元に JSCC のデータが無い）を出す。新しい供給元で JSCC のデータを持たないときも同じ（`service.jscc_unavailable`）。当て直しの r・g（`/api/jscc_factors`。#387。optionchan が JSCC の表から当てはめた派生の表）も同じ扱い（`file`・`quotes` は `no_source`、画面はシナリオの点・テール・追証の線を概算に戻す）
- `BUILDERS`: 環境変数 `DATA_SOURCE` の値 → 実装（`bigquery` = `ChainService`、`file` = `FileChainService`、`quotes` = `QuotesFileService`）。キーは `settings.DATA_SOURCES` と同じ（`api/tests/test_sources.py`）。未知の値は起動時にエラー
- `bigquery` の読み方・クエリ・キャッシュ・single-flight・`MAX_BYTES_BILLED` は #154 で変えていない（`docs/design.md` 7.2・7.3）

### 3.1 領域ごとの供給元（#412・[ADR-0015](adr-0015-data-source-per-domain.md)）

領域ごとに供給元がばらばらでありうる前提で、`DataSource` の 8 関数を 6 つの **領域**（同じ時点・同じ定義で揃っていないと計算が崩れる単位）に分け、領域ごとに環境変数で値を選べる。名前は `settings.DOMAINS`、取れる値は `settings.DOMAIN_KINDS` の 1 か所:

| 領域 | 環境変数 | 中身（関数） | 取れる値 |
|---|---|---|---|
| `chain`（板） | `DATA_SOURCE_CHAIN` | `chain`（OP の気配・約定・先物・日経平均。同じ時刻でないと崩れるので中は分けない） | `bigquery` / `file`（`CHAIN_FILE`）/ `quotes`（`QUOTES_FILE`・`CALENDAR_FILE`）/ `none` |
| `calendar`（取引カレンダー） | `DATA_SOURCE_CALENDAR` | `calendar` | `bigquery` / `file`（`CALENDAR_FILE`）/ `none` |
| `iv`（IV 推移） | `DATA_SOURCE_IV` | `atm_iv` | `bigquery` / `none` |
| `daily`（日次の値） | `DATA_SOURCE_DAILY` | `atm_daily` | `bigquery` / `none` |
| `bars`（足） | `DATA_SOURCE_BARS` | `future_bars`・`option_bars` | `bigquery` / `none` |
| `jscc`（JSCC） | `DATA_SOURCE_JSCC` | `jscc_scenarios`・`jscc_factors`（同じ回の取り込みで揃っていないと使えない） | `bigquery` / `none` |

- 領域の変数が無い・空なら `DATA_SOURCE` から決める（`DATA_SOURCE` と領域の変数はどちらも前後の空白を落として読む。解決した 6 領域の値は起動時にログ `data_sources` に種類だけ出す）（今と同じ応答になる対応表。`settings.LEGACY_DOMAINS`）:

  | `DATA_SOURCE` | chain | calendar | iv・daily・bars・jscc |
  |---|---|---|---|
  | `bigquery`（既定） | `bigquery` | `bigquery` | `bigquery` |
  | `file` | `file` | `none` | `none` |
  | `quotes` | `quotes` | `file` | `none` |

- `none` = その領域の供給元が無い。板・カレンダー・IV 推移・日次の値・足は 503 `{"error":"unavailable"}`（ログの理由の符号 `no_source`）、JSCC 2 本は 200 の `{status: "unavailable", reason: "no_source"}`。画面は欠けた領域を「読めない」・概算にして止まらない（板の `none` は #411 の板なしの手入力で始められる）
- 起動時の検証: 領域ごとの未知の値、`GCP_PROJECT` は **どれかの領域が `bigquery` のときだけ** 必須、chain `file` → `CHAIN_FILE`、chain `quotes` → `QUOTES_FILE` と `CALENDAR_FILE`、calendar `file` → `CALENDAR_FILE`。エラーの文は許される値を並べる（入力値は入れない）
- 組み立て（`sources.build`）: 領域の上書きが無ければ今の `BUILDERS[DATA_SOURCE]`、あれば `Composite`（領域 → 値 → 部品の表 `sources.PARTS`。8 関数をそれぞれの領域の部品に渡すだけ）。`bigquery` の領域が複数あっても `BigQueryRunner`・`ChainService` は 1 つを共有する（キャッシュ・single-flight・`MAX_BYTES_BILLED` もそのまま）。各領域の中で使う取引カレンダーは今のまま（`bigquery` の板・IV 推移・足は BigQuery のカレンダー、`quotes` の板は `CALENDAR_FILE`）
- 名乗り `GET /api/sources`: `{"schema_version": 1, "domains": {"chain": {"kind": "bigquery", "since": null}, …, "jscc": {"kind": "bigquery", "since": "2026-11-16"}}}`。`kind` = 領域の値、`since` = 取れる期間の始まり（`bigquery` のときだけ、要求できる範囲の下限の定数。データの実際の始まりではない。他は null）。BigQuery を呼ばない固定の本文、`Cache-Control: no-cache`。いつの値か（as-of）は各エンドポイントの今の項目（板 `snapshot_at`・カレンダー `version_at`・IV 推移と足 `last_at`・日次の値 `days` の最後・JSCC `business_date`）から取る
- 例（手元）: 板は自分の気配の一覧、JSCC と過去データは BigQuery = `DATA_SOURCE_CHAIN=quotes QUOTES_FILE=… CALENDAR_FILE=… GCP_PROJECT=…`（他の領域は既定の `bigquery`）
- 画面の名乗り: ブラウザは API の板を読むときに `/api/sources` を読み（`data/sources.ts`。読めた値は保つ。読めなければ全領域「不明」で止まらず、次の [最新] で読み直す）、実際に読んだ出どころ（dev の合成・ファイル選択の板・同梱のカレンダー）と合わせて、市場ピルの詳細に「供給元」の 6 行を出す（`ui/view/sources.ts`。設計 7.4）
- 食い違いの印（`data/sourceMismatch.ts`。設計 7.4・7.5）: 2 領域の名乗りがどちらも値を持ち違う = **混ぜている** とき、次を市場ピルのタグ `供給元の食い違い` と該当の行の 1 文で出す。`jscc_date`（板と JSCC。当て直しの基準日 ≠ 板から求めた基準日、今の JSCC が `not_ready`、当て直しが `no_recent`）、`jscc_keys`（板と JSCC。今の JSCC に足の銘柄が 1 件以上無い = 銘柄のキーの対応が違う可能性）、`iv_definition`（板と IV 推移。IV 推移の足があり今の板から「今」の点が求まれば、その点と過去の系列の iv30 の定義が違いうる。IV 推移の凡例の下にも 1 行）。`calendar_sq`（板の `sq_date`・`last_trading_day` が画面の取引カレンダーから求めた日と違う。`covered_until` 以下の限月だけ）は混ぜていなくても判定する。閾値は日付の一致（離れ 0 営業日で印）と件数 ≥ 1。全領域が同じ供給元（既定の全 `bigquery`）なら `calendar_sq` 以外は出ない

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

1. **いちばん手軽な方法（コードを足さない）**: 自分の API から気配を取り出して上の中立のデータ形式の JSON を書くスクリプトを自分の環境で動かし、API を `DATA_SOURCE=quotes QUOTES_FILE=… CALENDAR_FILE=…` で起動する（`api/README.md`「手元で動かす」）。供給元の API の利用条件（本人の利用に限る・加工の禁止など）は自分で確かめる
2. **API の中に供給元を足す**: 足したい領域の関数（3.1 の表）を持つクラスを書き（取得 → `quotes.parse_quotes` / `quotes.chain_from_quotes` で板に。無いエンドポイントは `Unavailable`）、`settings.DOMAIN_KINDS` のその領域と `sources.PARTS` に名前を足す（領域ごとに選べる。`DATA_SOURCE` の一括の値にも足すときは `settings.DATA_SOURCES`・`LEGACY_DOMAINS`・`sources.BUILDERS` も）。`api/tests/test_sources.py` の組み合わせのテストが新しい値も回す。テストは合成の応答（架空の値）で書き、実際の API は CI で呼ばない。費用・回数の上限（クエリ量・流量制限）はキャッシュと single-flight で守る（`service.ChainService` が参考になる実装）
3. 板の JSON のデータ形式（バージョン 1）は変えない。新しい項目が要るならバージョンを上げる設計を先にする（`docs/design.md` 7.1）

## 6. 未確認・残り

- kabu ステーション API の条件の解釈（第三者のプログラムの利用・加工の禁止）。オーナー判断・証券会社への確認（#154）
- 立花 e 支店 API の先物・オプションの時価の有無（実測は #247。optionchan の取り込み元の差し替えの中で行う）、J-Quants・楽天・IB の規約本文と料金
- J-Quants の日次の値（清算値・IV）で板を組む「清算値モード」（後段。別 Issue の候補）
- optionchan 側で取り込み元を差し替えられるようになったとき（optionchan のリポジトリの EPIC）の、契約の照合（固定コミットの更新）・iv30 の定義の差の確認・この文書の更新（#257）。IV・グリーク・ATM の表示・約定が空の板で画面・API・AI が動くことは合成の板で確認済み（#272。2 章の「テスト」）
- IV 推移の「今」の 1 点を、データ元の IV が無い板で気配から計算し直すか（今は出さない。optionchan の iv30 の定義が決まってから。#257）
