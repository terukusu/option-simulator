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
- JSCC の公開データの利用条件の解釈・配り方・係数の作り手（7 章「オーナー判断が要るもの」。#413）
- optionchan への依頼の案（送っていない）: optionchan の文書（`docs/data.md`・`docs/runbook.md`・`infra/prod/jscc.tf` の注記）の「JSCC のサイト利用案内は無断転用・複製・再配布を禁じている」を、原文の語（「転用、複製、改変または販売等」）に合わせる（7.1 (c)。#413）

## 7. JSCC の公開データ（#413）

JSCC の VaR 証拠金の計算に使う公開ファイルを、板の供給元（optionchan の BigQuery）と切り離して simulator が読めるかの調査（Spike。確認日 2026-12-12）。続く #414（JSCC を切り離して読む）・#415（清算値段から前営業日の板）の可否と作りの前提にする。**利用条件の解釈はこの章では決めない**（原文の所在・要旨を集め、判断は 7.7 に回す）。値（ファイルの中身・清算値段・r・g）は書かず、件数・大きさ・列名だけを書く。

- 原文の所在の書き方: JSCC のサイトのホスト名は、このリポジトリが書かない取得元の名前の文字列を含む（CLAUDE.md の検査に当たる）ので、ホストを伏せてパスだけを書く。`<JSCC>` = JSCC（株式会社日本証券クリアリング機構）の公式サイト（`www.` で始まるホスト。検索で「日本証券クリアリング機構」と引けば出る）。トップから 清算・決済サービス > 先物・オプション取引 > 取引証拠金 > 新証拠金計算方式（VaR 方式）とは（S2）とたどれ、サイト利用案内（S1）はどのページの下にもリンクがある。`<JSCC ファイル>` = ファイルの掲載先（`jscc-h.` で始まるホスト）で、S2 の「VaR証拠金計算用パラメータファイル掲載先」「銘柄別VaR証拠金額ファイル掲載先」のリンクからたどれる
- 見たもの（どれも閲覧だけ。ファイルの本体は取得していない。形式は optionchan の取り込みのコードと文書から読んだ）:

| 記号 | 文書 | 所在 |
|---|---|---|
| S1 | サイト利用案内（1 著作権・2 免責事項・3 リンクの設定・4 商標・5 その他） | `https://<JSCC>/jscc/jouhou/site_policy.html` |
| S2 | 新証拠金計算方式（VaR 方式）とは（ソフトウェア・パラメータファイル・各種参考ファイルの案内） | `https://<JSCC>/jscc/seisan/sakimono/shokokin_seido/VaR.html` |
| S3 | VaR 証拠金計算アプリケーション利用規約（GUI・CLI。2023-01-31 施行） | `https://<JSCC>/jscc/seisan/sakimono/shokokin_seido/u89at3000000i04f-att/VMAriyoukiyaku(GUI).pdf` |
| S4 | ファイルの掲載先（パラメータファイル・銘柄別 VaR 証拠金額ファイル。一覧と過去分） | `https://<JSCC ファイル>/jscc/listed-derivatives/weekday/index.html`・`…/weekday/archive.html`・`…/im/index.html`・`…/im/archive.html` |
| S5 | お知らせ「VaR 方式導入に伴う本番並行稼働を開始します」（2023-07-14） | `https://<JSCC>/jscc/information/news/20230714-01.html` |
| S6 | robots.txt | `https://<JSCC>/robots.txt`（`Disallow:` が空）。`https://<JSCC ファイル>/robots.txt` は 403（中身なし） |
| S7 | GUI アプリケーション仕様書 v4.0（入出力ファイルのレイアウト） | `https://<JSCC>/jscc/seisan/sakimono/shokokin_seido/u89at3000000i04f-att/GUIsiyousyo_v4.0.pdf` |

### 7.1 Q1 利用条件

| 観点 | 区分 | 原文の所在（確認日 2026-12-12） | 要旨 |
|---|---|---|---|
| (a) 個人の利用と商用の利用 | 解釈が要る | S1「1 著作権」、S3 第 3 条・第 10 条 | S1 はサイトの個々の情報とサイト全体を著作権の対象とし、「内容の全部または一部」を JSCC に無断で「転用、複製、改変または販売等」できないとする。個人の利用・商用の利用を分けた記述は無い（販売は無断ではできない側に明記）。S3 はアプリ（VMA）の規約で、利用目的を「当社における清算・決済に関連して VaR 証拠金額等の計算を行うこと」とし（第 3 条 1 項）、利用者は VMA を「自社の業務又は第 6 条に規定する顧客への VMA 製品等の提供のために利用する」（同 5 項）、無償（第 10 条）。S3 の契約が成り立つのは VMA を JSCC のサイトからダウンロードしたとき（第 4 条）で、パラメータファイルだけを取る人に S3 が及ぶかは書かれていない。パラメータファイルそのものの利用の範囲は S1〜S3・S4 のどこにも書かれていない |
| (b) 自動の取得（スクリプト・頻度・作法） | 明記なし | S1・S4・S6 | 自動の取得・頻度・アクセスの作法を定めた記述は無い。S4 の一覧のページに注意書きは無い。`<JSCC>` の robots.txt は全部を許し、`<JSCC ファイル>` の robots.txt は 403。User-Agent の無い取得に 403 を返すことがある（optionchan の取り込みの観察）。S1「5 その他」に、障害・保守で情報の提供を一時止めることがあるとある |
| (c) 再配布（API の応答としてブラウザに返す・公開リポジトリ・fixture・AI への入力） | 解釈が要る | S1「1 著作権」、S3 第 3 条 4〜5 項・第 8 条 (7) | S1 の「無断で転用、複製、改変または販売等を行うことはできません」が、サイトから取得するデータのファイル（S4）の中身にどこまで及ぶか・どの形が「転用」「複製」に当たるかは書かれていない。「再配布」という語は S1 に無い（optionchan の文書（`docs/data.md`・`docs/runbook.md`・`infra/prod/jscc.tf` の注記）が「再配布を禁じる」と要約しているのは、原文では「転用、複製、改変または販売等」。このリポジトリの ADR-0014 は「値は書かない（JSCC のサイト利用案内）」とだけ書いている）。S3 は VMA と付随文書（仕様書・マニュアル）の第三者への提供と改変を禁じる（S3 第 6 条の顧客への VMA 製品等の提供を除く）。S3 は VMA をダウンロードした利用者との契約（第 4 条）で、仕様書だけを読む人・仕様書の項目名を写すことに及ぶかは解釈が要る（J3。この章は仕様書の文面を写さず、項目名と optionchan のパーサーの読み方だけを書いた） |
| (d) 加工した値（r・g・前営業日の板・証拠金の額）の表示と配布 | 解釈が要る | S1「1 著作権」、S2 | S1 は「改変」も無断ではできない側に並べる。ファイルから計算した値（当てはめた r・g、清算値段から組んだ板、証拠金の額）が「改変」「転用」に当たるかは書かれていない。S2 は、パラメータファイルを VMA に読ませて証拠金を計算する使い方と、銘柄別 VaR 証拠金額ファイル（1 枚あたりの額）を「日々公開」することを案内している（計算に使うこと自体は案内の目的。計算した値を他人に見せる・配ることの扱いは書かれていない） |
| (e) 出典の表示の要否 | 明記なし（出典）/ 明記あり（リンク） | S1「3 リンクの設定について」 | 出典の表示の要否・書き方は書かれていない。**リンク**は、設定する前に問い合わせフォームでリンク元の URL 等を知らせること、JSCC の作成したコンテンツであることが不明確になるリンク（フレームリンクなど）は断る、と明記。画面・README・文書から JSCC のページへリンクを張る形がこの「リンクの設定」に当たるかは解釈が要る（J5。この章の所在はホストを伏せたパスで、リンクにしていない） |
| (f) 免責・変更の通知 | 明記あり | S1「2 免責事項」「5 その他」、S3 第 9・11・12 条、S2 の【重要なお知らせ】 | S1: 掲載の情報の正確性に万全を期すが、利用者が情報を用いて行う一切の行為に責任を負わない。内容は予告なしに変更・削除することがあり、提供を一時止めることがある。S3: VMA の変更・停止は原則として事前にサイト等で通知、規約の変更は利用者の承諾なしにでき、重大な悪影響があるときは効力発生日の 7 日前までに通知。計算結果の正確性を保証しない。S2: 2027-04・2027-08 に稼働予定の変更（パラメータファイルのサンプル・VMA の v5.0）を掲載（ファイルの形が変わりうる。中身は未確認） |

- **配り方の違い**（このリポジトリを clone した人が各自で取得する形 / ある人の本番が取得して配る形）: S1〜S6 に、取得した人と見る人が違う場合を分けた記述は無い（**解釈が要る**）。違いが効きうる所は (c)（API の応答として利用者のブラウザに返す = 本番を他人が見るなら第三者に見せる形）と (d)（加工した値の表示）。今のオーナーの本番は、利用者 = 取得の主体の本人だけ（IAP）という観察まで
- 問い合わせ: S1 の窓口（問い合わせフォーム）は `<JSCC>` の「お問い合わせ」。解釈を JSCC に問い合わせるかもオーナー判断（7.7 の J7）

### 7.2 Q2 取得の方法と形式

**取得**（S2・S4・optionchan の `apps/ingest/src/optionchan_ingest/jscc_sync.py`・`settings.py`）:

- 認証なしの HTTPS。一覧のページ（S4 の 4 つ）から `<a href="ファイル名">` をたどる（ファイルの URL = 一覧のページと同じディレクトリ + ファイル名）。optionchan はリダイレクトをたどらず、User-Agent を付けている
- ファイル名: `BPF_IDX_YYYYMMDD_HHMM.zip`（指数の先物・OP の銘柄ごとのシナリオの値。zip の中に CSV が 1 つ）・`VaRParameter_YYYYMMDD_HHMM.csv`（VPF。信頼水準・ストレスの本数・相殺の係数）・`All-Instruments-VaR_YYYYMMDD_1600.csv`（銘柄別 VaR 証拠金額。1 枚の売り・買い。`im` の一覧）。ほかに商品カテゴリごとの BPF（`BPF_JGB`・`BPF_COM`・`BPF_SPE`・`BPF_SSO`・`BPF_ODEX`）・`APF`（割増額）・`SPF`（1700）がある（simulator は使わない）
- 版（`HHMM`）: `1100` と `1600` の 2 つ（2026-12-07〜11 の一覧）。今 simulator が読むのは optionchan と同じ `1600`（清算値段の確定後）だけ。`1100` の中身の違いは未確認（この Spike では使わない）
- 形式: CSV（UTF-8。先頭の BOM はあってもよい。改行は CRLF の想定で、optionchan は改行の種類によらず読む）。BPF の CSV はレコードの種類ごとのブロックで、各ブロックの前に `#` の見出し行: レコード 0 `DATE`（Record ID, Record Name, Date, File Type = `S`）→ 1 `INSTRUMENT`（Instrument Code, Product Group Code, Product Code, Contract Type, Put/Call Type, Contract Period Code, Underlying Period Code, Strike Price, Contract Size, Aggregation Group, Calculation Method Flag）→ 2 `PRICE`（Instrument Code, Price）→ 3 `HSPL`（Instrument Code, Scenario ID, Scenario Type, Unit PnL。銘柄 × シナリオの 1 行）→ 6 `SFR` → 7 `ASPL`。VPF はレコード 0（Level, Aggregation Group, Confidence Level, Stress Scenario Number。2024-06-07 までは Level・Aggregation Group の無い 4 列）・1 `HSRATIO`・2 `ASRATIO`。銘柄別 VaR 証拠金額は見出し 1 行の CSV（Instrument Code, Product Group Code, Margin for 1 Short, Margin for 1 Long ほか）。レイアウトの正は S7 と別紙（S2 からたどれる）
- **公開の時刻**（S4 の最終更新時刻。2026-12-07〜11 の 5 日）: 1600 版の VPF 15:30 ごろ、`BPF_IDX` 16:04〜16:09 ごろ、銘柄別 VaR 証拠金額 16:06〜16:10 ごろ（1100 版は 11:00〜11:19 ごろ）。optionchan は 18:30 JST に取り込む（ADR-0013 の「平日 17:00〜18:30 は前の営業日の JSCC」はこの取り込みの時刻による）
- **更新の頻度**: 営業日ごと（S4 の一覧に 5 営業日が並び、`archive.html` に過去分が移る。S2 は銘柄別 VaR 証拠金額ファイルを「日々公開」とする）。S5 は、VaR 方式の本番稼働（2023-11-06）の前の 2023-08-14 から本番稼働の前営業日まで、本番並行稼働として BPF・VPF を日々公開するとしたお知らせで、その間のファイルは参考ファイル（S5 の注 2）。祝日取引の実施日の扱いは未確認（S2・S5 の本文には見当たらない。確かめるには S5 の別紙・祝日取引の日の S4 の一覧を見る）
- **過去分の保持の期間**: `weekday/archive.html`（約 1.6 MB）のファイル名を数えると、1600 版の `BPF_IDX` は 2023-07-31 から 2026-12-04 まで 817 本並ぶ（2026-12-12。それより新しい日は `index.html` の側）。2023-11-06 より前の分は本番並行稼働の参考ファイル（S5）。消す期限の記述は無い。当て直しの遡り 10 営業日（ADR-0014）・#394 の過去分 126 営業日は、この保持の範囲に入る。ただし JSCC が過去分をいつまで置くかは書かれていない（未確認）
- **1 日の大きさ**: `BPF_IDX` の zip は 107〜116 MB（1600 版。S4 の 5 日。optionchan の取り込みの記録の中央値 約 120 MB）、展開すると 800 MB を超える（optionchan のコードの注記。指数の全商品を含む）。うち日経225（Product Group Code `NK225`）は 1 日 約 12,100 銘柄 × 1,422 シナリオ（H 1,250・S 172。2026-11-17〜12-11 の optionchan の取り込みの記録の中央値）。商品の内訳（2026-12-11 の件数）: 月次の OP `NK225E` 9,422 行・27 限月、週次 `NK225W*` 1,242 行、`NK225C*` 596 行、先物 `NK225F` 19・`NK225MF` 16・`NK225MCF` 4 限月。BigQuery の `jscc_var_scenario` は 1 日 約 131 MiB、optionchan の取り込みの gzip の NDJSON は 約 31 MB。VPF は 約 2.7 KB、銘柄別 VaR 証拠金額は 2.2〜2.6 MB（全商品）
- **#415 のための範囲**: 1600 版の BPF には、日経225 の月次の OP の全行使価格（C・P。27 限月）と先物 3 商品（ラージ・ミニ・マイクロ）の清算値段（PRICE の Price。2026-12-11 は日経225 の全行で欠け 0）が載る。板に要る項目のうち、行使価格（Strike Price）・限月（Contract Period Code = `YYYYMM`）・C/P はそろう。**満期（取引最終日・SQ 日）はファイルに無い**（取引カレンダーと規則から求める。optionchan の当てはめも同じ）。**気配（bid / ask）・日経平均・約定・IV は無い**。週次の OP は `YYYYMMn` の 7 桁で別商品
- 取得の回数と JSCC への負荷: 1 日 1 回なら `BPF_IDX` の zip 1 本（約 115 MB）+ CSV 2 本 + 一覧 1〜4 ページ

**contract.py の JSCC の 5 表の列と公開ファイルの対応**（`api/src/simulator_api/contract.py` の JSCC の Relation は 7 つ（同じ表を読む Relation がある）で宣言は 38 列、表 × 列で重複を除くと次の 31 行。取り込みの 4 表は公開ファイルの項目、係数の表は 7.4 の入力の記号）:

| 表 | 列 | 公開ファイルの項目 / 作り方 |
|---|---|---|
| `jscc_ingest_runs` | `business_date` | ファイル名の `YYYYMMDD`（BPF の DATE レコードの Date と一致を確かめる） |
| `jscc_ingest_runs` | `jscc_run_id` | 公開ファイルに無い（取り込みの実行が付ける ID） |
| `jscc_ingest_runs` | `status` | 公開ファイルに無い（取り込みの結果 `succeeded` / `failed`） |
| `jscc_ingest_runs` | `finished_at` | 公開ファイルに無い（取り込みの終わりの時刻。近いものは S4 の最終更新時刻） |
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

### 7.3 Q3 置き場と費用

| 候補 | 取得の回数と JSCC への負荷 | Cloud Run のメモリ・冷えたとき | 月額の目安 | Terraform の差分 | Q1 の観点との関係 |
|---|---|---|---|---|---|
| (a) API が要求のときに取得してメモリに持つ | インスタンスが冷えるたび・日が替わるたびに `BPF_IDX`（約 115 MB）を取得（最大 2 インスタンス × 起動の回数。1 日に数回〜十数回） | 今の 512 MiB・1 vCPU・要求 60 秒・`cpu_idle`（要求の外は CPU を絞る）では、115 MB の取得 + 800 MB 超の CSV を順に読む + 当てはめ（7.4）が 1 要求に収まらない（optionchan の取り込みは 1 日分で 約 3 分。中央値）。メモリ・CPU の増量と背景の処理が要る | Cloud Run の増量分（メモリ 1〜2 GiB・常時 CPU なら月 数千円の桁。目安） | `infra/prod` の Cloud Run の資源の変更（小〜中） | 観点 (b): 取得の回数が利用の回数に比例して増える。観点 (c): 本番が取得して API でブラウザに返す形 |
| (b) 定期のジョブが取得して中立の形（7.5）で GCS に置き、API が読む | 1 営業日 1 回（zip 1 本 + CSV 2 本 + 一覧）。optionchan と同じ回数 | API は 1 限月 約 3〜4 MB の小さいファイルを読むだけ（今の BigQuery のクエリの結果と同じ大きさ）。冷えたときは GCS の読み 1〜数回 | Cloud Run ジョブ（1 vCPU・2 GiB × 約 5 分 / 日）+ Scheduler 1 本 + GCS（gzip で 1 日 約 30 MB、1 年で 約 8 GB）で、月 1 ドル前後（目安。無料枠しだいでそれ以下） | `infra/prod` にジョブ・Scheduler・バケット・SA の権限（中〜大。今の simulator には定期のジョブが無い） | 観点 (b): 1 日 1 回。観点 (c)(d): 本番が取得・加工して保存し、API でブラウザに返す形 |
| (c) 利用者が自分で取得したファイルを中立の形で置き、API が読む（`quotes` と同じ考え方） | 利用者ごとに、自分で取得する回数（手・自分のスクリプト） | API はローカルのファイルを読むだけ（`QUOTES_FILE` と同じ扱い。メモリは (b) と同じ） | 0 円（利用者の手元） | なし（環境変数 `DATA_SOURCE_JSCC=file`・`JSCC_DIR` などを足すだけ） | 取得・変換の主体 = 利用者本人。配り方は「clone した人が各自で取得する形」。変換のスクリプト（原ファイル → 中立の形・当てはめ）をこのリポジトリに置くかは観点 (c)(d) の判断（J3・J4） |
| (d) 今の optionchan の BigQuery のまま（今の `bigquery`） | optionchan の取り込みが 1 営業日 1 回 | 今のまま（限月ごとに 1 回のクエリ。スキャンは 1 日のパーティション 約 131 MiB、結果は 1 限月 約 3〜4 MB） | 今のまま（D8 の共有の上限の中） | なし | 取得・加工は optionchan（オーナーの環境）。optionchan の無い利用者は使えない（今の `no_source`） |
| （参考）ブラウザが JSCC から直接取得 | 利用者の閲覧ごと | — | — | — | 115 MB の zip をブラウザで展開する・クロスオリジンの取得（CORS の許可は未確認）で現実的でない。比較から外す |

- 観察: (a) は今の Cloud Run の形に合わず、JSCC への取得の回数も読めない。(b) と (c) は同じ中立の形（7.5）を API が読む点で同じ作りにでき、違いは「誰が取得・変換するか」（本番のジョブか利用者か）だけ。(d) はオーナーの本番の今の経路で、#414 の後も既定のまま残せる
- どれを採るか・費用とインフラを増やすか（(b) のジョブとバケット）はオーナー判断（7.7 の J8）

### 7.4 Q4 r・g を simulator 側で作れるか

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
  - numpy: simulator は numpy に依存していない（依存の追加はオーナー判断。7.7 の J9）ので測っていない
- **置き場の案**: (1) 中立の形に変換するスクリプト / ジョブの中で当てはめる（7.3 の (b)(c)。1 日 1 回 10〜20 秒で、API は結果を読むだけ = 今の `/api/jscc_factors` の作りのまま）、(2) API の中（冷えたときに 1 回。要求を止めるので背景のスレッド + キャッシュが要る。勧めない）、(3) ブラウザ（応答が大きい。勧めない）。観察としては (1) が今の作り（optionchan が作って API が返すだけ）にいちばん近い
- **照らす検証の方法**: 同じ営業日について、simulator 側で作った行と optionchan の `jscc_var_scenario_factor` を (product_code, contract_period_code) ごとに比べる: `r` は全要素の最大の絶対差（同じ式なので浮動小数の誤差の範囲）、`g` は節点ごとの差の分位、`forward`・`check_*` の差、行の有無（g が空の限月・行なしの限月の一致）。値は貼らず件数と誤差の分位だけを記録する。BigQuery は `business_date = @d` の 1 日 約 6 MB（最小課金 10 MiB）。さらに今の画面の当て直し（`model/jsccRefit.ts`）を両方の r・g で流し、ES の差を合成のポジションで見る（`tests/model/jsccRefit.test.ts` の種つき乱数のポジションと同じ作り）

### 7.5 Q5 中立のファイルの形の案

| 方式 | 良い所 | 悪い所 |
|---|---|---|
| JSCC の原ファイルをそのまま読む（API が `BPF_IDX` の zip・VPF・銘柄別 VaR 証拠金額を読む） | 利用者は落としたファイルを置くだけ（変換の手間が無い）。手を加えない形で持てる | API が 115 MB の zip と 800 MB 超の CSV を読み、当てはめ（7.4）もする（7.3 の (a) と同じ重さ）。JSCC のレイアウトの変更（2027-04・2027-08 の予定。S2）が API に直接効く。日経225 以外の指数の行も読み飛ばす |
| 中立の JSON に書き出したものを読む（変換のスクリプト / ジョブが原ファイルから日経225 の月次 OP・先物だけを抜き、当てはめも済ませる） | API は今の BigQuery の読みと同じ大きさ（1 限月 約 3〜4 MB）を読むだけで、今の応答の形をそのまま作れる。JSCC のレイアウトの変更は変換の側だけで吸収できる。合成の fixture で API のテストが書ける | 変換のスクリプトが要る（取得・展開・当てはめ。7.4 の (1)）。手を加えた形を持つことになる（Q1 (d) の解釈が要る） |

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

### 7.6 Q6 #414・#415 に渡す結論

- **#414（JSCC を板の供給元と切り離して読む）: 条件つき**。待つオーナー判断は 7.7 の J1〜J7（利用条件の解釈・配り方・問い合わせ）と、作りに効く J8（置き場）・J9（係数の作り手）。技術の面では作れる見込み（公開データ + 既存のカレンダー + 定数で r・g まで作れ、当てはめは 1 限月 0.5 秒以下の CPU）。判断が出たときの作りの案（観察）: 7.5 の中立の形を読む JSCC の供給元 `file`（`DATA_SOURCE_JSCC=file`・`JSCC_DIR`）を API に足し、原ファイル → 中立の形（当てはめを含む）の変換は API の外（利用者のスクリプト = 7.3 (c)、または本番のジョブ = (b)）。オーナーの本番は既定の `bigquery`（(d)）のまま。テストは合成の BPF 相当（optionchan の `jsccgen.py` と同じ考え方の架空の値）
- **#415（清算値段から前営業日の板）: 条件つき**。#414 と同じ判断（とくに J4 = 加工した値の表示）に加えて、J10（板の気配の扱い）を待つ。範囲は足りる（月次の OP の全行使価格・先物 3 商品の清算値段がそろう。満期は取引カレンダーから求める）が、ファイルに **気配（bid / ask）が無い**ので、今の板の契約（2 章: 気配が画面の計算の元。両側気配 5 組未満の限月はスマイル・ATM なし）と使える板の判定（`usable.board_ok`: 両側気配 60% 以上）をそのままでは通らない。前営業日の 1600 版で値が固定になること（1600 版の公開（16:10 ごろ）か取り込みの後から、次の営業日の同じ時刻まで同じ板）を画面ではっきり示す必要も変わらない
- どちらも「見送り」の根拠（EPIC #417 の終了条件 4・5 を外す理由）は、今の時点では技術の面に無い。判断の結果が「取り込まない・公開しない」なら見送り

### 7.7 オーナー判断が要るもの

7.1 の「明記なし」「解釈が要る」の行はすべてここに載せる（`docs/design.md` 13.2 の D15〜D18 にも行で。J1〜J5・J7 = D15、J6・J8 = D16、J9 = D17、J10 = D18）。Spike は決めない。

| # | 論点 | 7.1 の行 | 選択肢 | Spike の観察 |
|---|---|---|---|---|
| J1 | 個人の利用と商用の利用の区別 | (a) 解釈が要る | 本人の個人の利用に限る / 区別しない / JSCC に確かめる | 原文は区別していない。販売は無断ではできない側に明記 |
| J2 | 自動の取得（頻度・作法） | (b) 明記なし | 1 営業日 1 回・User-Agent を名乗る・リダイレクトをたどらない（optionchan の今の作法）でよいとするか / 手での取得に限るか | 定めた記述は無い。optionchan は 1 営業日 1 回 |
| J3 | 再配布（API の応答としてブラウザに返す・公開リポジトリ・fixture・AI への入力） | (c) 解釈が要る | 本人だけが見る本番に限る / 公開リポジトリと fixture には実ファイル・値を入れない（今の運用）/ AI に送る文脈に JSCC の値を入れるか | 原文は「転用、複製、改変または販売等」を無断ではできないとし、データのファイルへの及び方は書かれていない。今の AI の文脈は計算した証拠金の額だけで、ファイルの値（pnl・r・g）は送っていない |
| J4 | 加工した値（r・g・前営業日の板・証拠金の額）の表示と配布 | (d) 解釈が要る | 本人の画面に出すだけ / 他人に見せる・配る形も含める / JSCC に確かめる | 原文は「改変」も並べる。計算に使うこと自体は S2 の案内の目的 |
| J5 | 出典の表示とリンク | (e) 明記なし / リンクは明記あり | 画面・README に出典（JSCC の名前）を出すか / JSCC のページへリンクを張るか（張るなら事前に問い合わせフォームで知らせる） | 今の画面の印は `JSCC 11/20` などの名前だけで、リンクは無い |
| J6 | 配り方（clone した人が各自で取得 / 本番が取得して配る） | 7.1 の「配り方の違い」解釈が要る | 各自で取得する形に限る（7.3 (c)）/ 本番のジョブで取得して API で返す（(b)）も認める | 原文に区別の記述は無い |
| J7 | JSCC への問い合わせ | J1〜J6 | 問い合わせる（窓口は S1 の問い合わせフォーム）/ 問い合わせずに原文の範囲で決める | — |
| J8 | 置き場（7.3）と費用・インフラの増加 | — | (b) ジョブ + GCS（月 1 ドル前後・Terraform 中〜大）/ (c) 利用者のファイル（0 円・Terraform なし）/ (d) 今のまま / 組み合わせ | (a) は今の Cloud Run に合わない |
| J9 | 係数 r・g の作り手 | — | optionchan のまま（(d) の人だけ）/ simulator の変換のスクリプト・ジョブにも持つ（optionchan の手順を移す。純 Python なら依存なし、numpy なら依存の追加） | 純 Python で 1 限月 0.5 秒以下（今の optionchan の実装） |
| J10 | #415 の板の気配の扱い | — | 清算値段を bid = ask に入れる / `quotation` に入れて清算値で評価するモード（スコープ外の「清算値モード」）を先にする / 使える板の判定を清算値の板だけ別にする | ファイルに気配は無い。今の判定（両側気配 60%）は気配を前提にしている |
