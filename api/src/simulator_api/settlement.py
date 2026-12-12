"""清算値段から作る前営業日の板（/api/settlement_chain。#415・docs/design.md 13.1 K20 = 案 A）の純粋な関数。

板が取れないとき（板の供給元が無い・/api/chain が 503）に画面が読むフォールバック。JSCC の 1600 版（清算値段の確定後）の
jscc_var_scenario の price（清算値段）を、今の板と同じ形（板の JSON 版 1。chain.parse_board → chain.chain_json）にする。

- 基準日 D = 今日（JST）から SETTLEMENT_SEARCH_DAYS 暦日の取り込みの記録で、status = 'succeeded' のある最新の日
  （日ごとに jscc.pick_run = succeeded の最新の finished_at の run_id）。行の run_id がそれと違えば Inconsistent
- 限月: NK225E の月限（contract_period_code = YYYYMM。週次は jscc.row_key が捨てる）で、取引カレンダーの規則の
  取引最終日 ≥ D の近い方から SETTLEMENT_MONTHS 個。行 = 行使価格 × call / put
- 値: bid = ask = price = quotation = 清算値段（> 0 の有限の数。整数なら int）、quotation_date = D。清算値段が無い・
  0 以下の行は全キー null。ほかの列（IV・グリーク・出来高・建玉・時刻）は null
- 先物 = NK225F の D 15:45 の期近の四半期限月（future_bars.contract_at。今の板の先物と同じ規則。#192）の清算値段。
  price_time は null。日経平均は無い（null）
- 判定: usable.settlement_ok（先物 > 0、1 限月の ±5%・500 円の倍数の行の清算値段の割合 ≥ SETTLEMENT_FILL_RATIO）。
  外れれば Unusable
- 板の JSON: snapshot_at = D の SETTLEMENT_CLOSE（JST）、reason = "settlement"、source = "jscc_settlement"、
  delayed_minutes = 0。今の板に無いキー settlement_date = D（清算値段の日。画面が今の必要証拠金の JSCC の基準日を
  D にそろえるのに使う。#415 の main の決定）を足す（板の JSON は知らないキーを無視 = 前方互換）
"""

import math
from datetime import date, datetime
from decimal import Decimal

from . import calendar as cal_mod
from . import chain, future_bars, jscc, usable
from . import settings as st
from .atm_iv import non_trading_days
from .calendar import JST

REASON = "settlement"
SOURCE = "jscc_settlement"
FUTURE_PRODUCT = "NK225F"
_TYPES = {"C": 1, "P": 2}


class Inconsistent(Exception):
    """行の jscc_run_id が取り込みの記録の run_id と違う（取り直しの途中など）"""


class Unusable(Exception):
    """使える板でない（先物の清算値段が無い・±5% の清算値段が足りない・限月が無い）"""


def pick_latest_run(rows: list[dict], today: date) -> tuple[date, str] | None:
    """jscc_runs_range の行 → (succeeded のある最新の日 ≤ today, その日の run_id)。無ければ None"""
    by_day: dict[date, list[dict]] = {}
    for r in rows:
        d = r.get("business_date")
        if isinstance(d, date) and d <= today:
            by_day.setdefault(d, []).append(r)
    for d in sorted(by_day, reverse=True):
        run_id = jscc.pick_run(by_day[d])
        if run_id is not None:
            return d, run_id
    return None


def settlement_price(v) -> int | float | None:
    """清算値段（FLOAT / NUMERIC）→ > 0 の有限の数（整数なら int）。それ以外は None"""
    if v is None or isinstance(v, bool) or not isinstance(v, int | float | Decimal):
        return None
    x = float(v)
    if not math.isfinite(x) or x <= 0:
        return None
    return int(x) if x.is_integer() else x


def _period(cp: str) -> tuple[int, int] | None:
    y, m = int(cp[:4]), int(cp[4:])
    return (y, m) if 1 <= m <= 12 else None


def snapshot_at(business_date: date) -> datetime:
    return datetime.combine(business_date, st.SETTLEMENT_CLOSE, tzinfo=JST)


def board_from_rows(rows: list[dict], run_id: str, business_date: date, cal: cal_mod.Calendar) -> dict:
    """jscc_settlement の行（基準日 D の 1 日分）→ 板の JSON 版 1。run_id が違う行があれば Inconsistent、
    使える板でなければ Unusable"""
    holidays = cal.holidays
    at = snapshot_at(business_date)
    by_ltd: dict[date, list[dict]] = {}
    futures: dict[tuple[int, int], int | float | None] = {}
    for r in rows:
        if r.get("jscc_run_id") != run_id:
            raise Inconsistent("settlement")
        key = jscc.row_key(r)  # NK225E-YYYYMM-C|P-K / NK225F-YYYYMM（週次・形の外れた行・ほかの商品は None）
        if key is None:
            continue
        ym = _period(r["contract_period_code"])
        if ym is None:
            continue
        price = settlement_price(r.get("price"))
        if r["product_code"] == FUTURE_PRODUCT:
            futures[ym] = price
            continue
        if r["product_code"] != jscc.OPTION_PRODUCT:
            continue
        ltd = cal_mod.last_trading_day(ym[0], ym[1], holidays)
        if ltd < business_date:
            continue
        side = {"bid": price, "ask": price, "price": price, "quotation": price,
                "quotation_date": business_date if price is not None else None}
        _, _, pc, k = key.split("-")
        by_ltd.setdefault(ltd, []).append({"type": _TYPES[pc], "target_price": int(k), "last_trading_day": ltd,
                                           **dict.fromkeys(chain.SIDE_KEYS), **side})
    months = sorted(by_ltd)[:st.SETTLEMENT_MONTHS]
    if not months:
        raise Unusable("no_months")
    fy, fm = future_bars.contract_at(at, non_trading_days(cal), holidays)
    future_price = futures.get((fy, fm))
    option_rows = [row for ltd in months for row in by_ltd[ltd]]
    if not usable.settlement_ok(option_rows, future_price):
        raise Unusable("settlement_unusable")
    future = {"price": future_price, "price_time": None, "contract_month": date(fy, fm, 1)}
    obj = chain.chain_json(at, REASON, chain.parse_board(option_rows), future, None, cal, source=SOURCE,
                           delayed_minutes=0)
    obj["settlement_date"] = business_date.isoformat()
    return obj
