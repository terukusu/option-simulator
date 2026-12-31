# ADR-0015: 供給元を 1 つの値から領域ごとの値に広げる

- 状態: 採択（2026-12-12）
- 日付: 2026-12-12
- 関連: #412、EPIC #417（#414 JSCC・#415 前営業日の板・#416 過去データの差し替え）、[ADR-0003](adr-0003-data-source-abstraction.md)（供給元の口）、#154、`docs/data-sources.md` 3.1、`docs/design.md` 4 章・7.1・7.4・8.3・13.4

## 背景

- [ADR-0003](adr-0003-data-source-abstraction.md) で、API の中身を返す供給元を `sources.DataSource`（8 関数）にし、環境変数 `DATA_SOURCE` の 1 つの値（`bigquery` / `file` / `quotes`）で 8 関数をまとめて選ぶようにした
- オーナーの方針（2026-12-12）は「領域ごとに供給元がばらばらでありうる前提」。板は自分の気配の一覧、JSCC は公開データ、過去データは差し替え先、のような組み合わせが要る。1 つの値のままだと、組み合わせごとに `DATA_SOURCE` の値と実装が増え、`file`・`quotes` を選ぶと `bigquery` の領域を一部だけ残すこともできない

## 決定

- 8 関数を 6 つの **領域** に分ける。領域 = 同じ時点・同じ定義で揃っていないと計算が崩れる単位（`settings.DOMAINS`）: `chain`（板。OP・先物・日経平均は同じ時刻でないと崩れるので中は分けない）・`calendar`・`iv`（`atm_iv`）・`daily`（`atm_daily`）・`bars`（`future_bars`・`option_bars`）・`jscc`（`jscc_scenarios`・`jscc_factors`。同じ回の取り込みで揃っていないと使えない）
- 領域ごとの環境変数 `DATA_SOURCE_<領域>` で値を選ぶ（取れる値は `settings.DOMAIN_KINDS`）。新しい値は `none`（その領域の供給元が無い）だけ。`none` は今の `file`・`quotes` の欠けと同じ扱い（503 / JSCC は 200 の `no_source`）
- `DATA_SOURCE` は残し、領域の変数が無い・空のときの既定の対応表（`settings.LEGACY_DOMAINS`。今と同じ応答になる）にする。`GCP_PROJECT` はどれかの領域が `bigquery` のときだけ必須
- 組み立ての表を 2 つ持つ（どちらも `sources.py`）:
  - `BUILDERS`（一括の値 → 実装）: 領域の上書きが 1 つも無いとき。今のコードの経路そのままで、本番（`DATA_SOURCE` も上書きも渡さない）の経路は 1 行も変わらない
  - `PARTS`（領域 → 値 → 部品）: 上書きがあるとき。`Composite` が 8 関数をそれぞれの領域の部品に渡すだけ。`bigquery` の部品は 1 つの `ChainService`（runner も 1 つ）を共有するので、キャッシュ・single-flight・`MAX_BYTES_BILLED` とクエリ費用は変わらない
  - 2 つの表が同じ応答を返すことは後方互換のテスト（`DATA_SOURCE` だけと、同じ値を 6 領域で明示した設定で、8 本の状態・本文・ETag・Cache-Control が一致）で固める。どの組み合わせ（192 通り）でも 8 本が応答することも固める
- 領域ごとの名乗りは `GET /api/sources`（`{kind, since}`。設定から作る固定の本文で BigQuery を呼ばない）。いつの値か（as-of）は既存の応答の項目から取り、既存の応答には項目を足さない
- ADR-0003 の決定（`DataSource` の口・板の JSON 版 1・中立の気配の一覧・特定の API のアダプタを置かない）は変えない

## 検討した選択肢

| 案 | 良い点 | 悪い点 |
|---|---|---|
| A. 領域ごとの変数 + `DATA_SOURCE` を既定の対応表に（採択） | 今の設定（本番・手元の `DATA_SOURCE=file` / `quotes`）がそのまま動く。組み合わせを足しても実装が増えない（部品を足すだけ） | 表が 2 つ（BUILDERS・PARTS）になる。同じ応答をテストで固める必要がある |
| B. `Composite` だけにして BUILDERS を消す | 表が 1 つ | 本番の経路が変わる。既存のテスト（`build` が返す型）を書き換えることになる |
| C. `DATA_SOURCE` に組み合わせの値を足す（例 `quotes+bigquery`） | 変数が増えない | 組み合わせの数だけ値と実装が増える。EPIC #417 の差し替えのたびに増える |
| D. 1 つの JSON の設定（`DATA_SOURCES='{"chain":"quotes",…}'`） | 1 つの変数にまとまる | Cloud Run・シェルで書きにくい。検証の文が分かりにくい |

## 結果

- 良い点: 領域ごとに別の供給元を選べ、欠けた領域は黙って欠ける（画面は止まらない）。続く差し替え（#414・#415・#416）は `DOMAIN_KINDS` と `PARTS` に部品を足すだけで、どの組み合わせでも組み合わせのテストが回る。本番の経路・クエリ費用は変わらない
- 悪い点: 混ぜたときの食い違い（板と JSCC の日付・カレンダーの版・iv30 の定義）は API では見えない。画面での名乗りと食い違いの印は #412 の画面側で出す
- 残り: なし。JSCC（#414。`docs/design.md` 13.1 の K18）と過去データ（`iv`・`daily`・`bars`。#433。K25）はどちらも BigQuery 前提で `file` の値を作らず、表の契約だけを `docs/data-sources.md` 7.7・8.4 に書いた（ファイル用のアダプタは使う人が用意する）

## 追記（2026-12-31・#448）

- 領域 `bars` の値に `hyperliquid`・`dukascopy`（公開の取得元の日経225 の値 = 指数の足。`future_bars` だけ）が増えた（[ADR-0016](adr-0016-index-bars-public-sources.md)）。`DATA_SOURCE`（一括の値）は増やさず `DATA_SOURCE_BARS` でだけ選ぶので、`BUILDERS` の経路と本番は変わらない
- この 2 つの部品は `calendar` の領域のカレンダーを読む（領域どうしの依存はこれが初めて）。calendar `none` とは組めず起動時に止める。組み合わせのテストは起動できる組だけを回す（#449 で実装）
