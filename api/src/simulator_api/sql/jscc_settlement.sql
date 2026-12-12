-- /api/settlement_chain（#415）: 基準日 @d の日経225 OP（NK225E）と先物（NK225F）の全限月の清算値段（price）。
-- 板が取れないときに前営業日の板を作る（清算値段を bid = ask に入れる。K20）。表は require_partition_filter
-- （business_date の日パーティション）。pnl（1 日 約 131 MiB の大半）・contract_size・aggregation_group は読まない
-- = 1 日 約 1.1 MB。週次（NK225W*・NK225C*・YYYYMMW）はアプリが捨てる（jscc.row_key）。値はクエリパラメータだけ。
-- 列は contract.py の jscc_settlement と同じ 7 列だけ
SELECT jscc_run_id, product_code, contract_type, put_call_type, contract_period_code, strike_price, price
FROM `${project}.${dataset}.jscc_var_scenario`
WHERE business_date = @d
  AND file_version = '1600'
  AND product_code IN ('NK225E', 'NK225F')
  AND contract_type IN ('OOP', 'FUT')
