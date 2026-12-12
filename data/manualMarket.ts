/**
 * 板が無いときの市場（#411。設計 docs/design.md 5.7「板が無いとき」）。純関数（時計・DOM・通信を読まない）。
 *
 * - 利用者が入れた原資産の価格 F と評価時刻から、評価の経路（positionModel・損益グラフ・指標・証拠金の格子の概算）に
 *   渡す板の代わり（限月 0 本・先物の価格 = F・評価時刻 = スナップショット時刻）を作る。state.chain には入れない
 *   （板に依存する機能の判定は今の「板が無い」のまま。「最後に取れた板」にも保存しない）
 * - 先物の限月 = 評価時刻の後で最初に SQ（9:00）を迎える四半期限月（3・6・9・12 月）。取引最終日の規則
 *   （ui/view/futHistory.ts）とは別で、SQ 日 9:00 ちょうどは次の四半期
 * - 金利は既定の DEFAULT_RATE（5.6）
 * - 手入力の OP の IV の確かめ（manualIvCheck）: IV 空欄なら建値から逆算できるか（model/ の impliedVol）、IV を入れたら
 *   建値が割引本源的価値と上限のあいだか
 */

import {
  DAY_MS,
  discountedIntrinsic,
  type Holidays,
  type IvFailure,
  impliedVol,
  type MonthlyExpiry,
  T_MIN_YEARS,
  upcomingMonthlyExpiries,
  upperBound,
  yearFraction,
} from '../model';
import { type ChainJson, SCHEMA_VERSION } from './chainTypes';
import type { ManualOptionLeg } from './legs';
import { type Chain, DEFAULT_RATE } from './normalize';

/** 板が無いときの市場（全部の足で共通）。forward = 円、evalTime = epoch ミリ秒 */
export interface ManualMarket {
  forward: number;
  evalTime: number;
}

/** 板が無いときの市場として使える値か（F 有限 > 0・評価時刻 有限）。 */
export function validManualMarket(m: ManualMarket): boolean {
  return Number.isFinite(m.forward) && m.forward > 0 && Number.isFinite(m.evalTime);
}

/**
 * 評価時刻の後で最初に SQ（9:00）を迎える四半期限月（3・6・9・12 月）。sqTime > evalTime（SQ 日 9:00 ちょうどは次の四半期）。
 * evalTime が有限でなければ投げる（呼び出し側が検証する前提。限月を探す繰り返しを止めるため）。
 */
export function manualFutureContract(evalTime: number, holidays: Holidays): MonthlyExpiry {
  if (!Number.isFinite(evalTime)) throw new RangeError('評価時刻が数でない');
  // 続く 3 本の月次限月には四半期限月がちょうど 1 本ある
  const q = upcomingMonthlyExpiries(evalTime, 3, holidays).find((e) => e.month % 3 === 0);
  if (!q) throw new RangeError('四半期限月が見つからない');
  return q;
}

const pad = (n: number) => String(n).padStart(2, '0');

/** epoch ミリ秒 → JST の ISO 8601（`YYYY-MM-DDTHH:mm:ss+09:00`）。 */
function isoJst(t: number): string {
  const d = new Date(t + 9 * 3_600_000);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}+09:00`;
}

/**
 * 板が無いときの評価用の Chain（限月 0 本・先物 = F・評価時刻 = スナップショット時刻 = 入れた評価時刻・金利 = 既定）。
 * json は同じ値の ChainJson（検証はしない。state.chain に入らないので板の JSON を読む所には届かない）。
 */
export function manualMarketChain(m: ManualMarket, holidays: Holidays): Chain {
  const fut = manualFutureContract(m.evalTime, holidays);
  const at = isoJst(m.evalTime);
  const json: ChainJson = {
    schema_version: SCHEMA_VERSION,
    snapshot_at: at,
    delayed_minutes: 0,
    reason: 'latest',
    source: 'manual',
    spot: { price: null, price_time: null },
    future: {
      price: m.forward,
      price_time: at,
      contract_month: fut.id,
      last_trading_day: fut.lastTradingDay,
      sq_date: fut.sqDate,
    },
    months: [],
  };
  return {
    snapshotAt: m.evalTime,
    snapshotAtText: at,
    delayedMinutes: 0,
    reason: 'latest',
    source: 'manual',
    settlementDate: null,
    quoteIvProvided: false,
    r: DEFAULT_RATE,
    evalTime: m.evalTime,
    spot: { price: null, priceTime: null },
    future: {
      price: m.forward,
      priceTime: m.evalTime,
      id: fut.id,
      lastTradingDay: fut.lastTradingDay,
      sqDate: fut.sqDate,
      sqTime: fut.sqTime,
    },
    months: [],
    json,
  };
}

/** IV 空欄の手入力の OP で建値から IV を求められない理由の文（impliedVol の理由ごと） */
export const MANUAL_IV_ERROR_TEXT: Record<IvFailure, string> = {
  below_intrinsic: '建値が割引本源的価値以下で IV を求められない（IV を入れるか建値を直す）',
  above_upper:
    '建値が上限（call は F、put は K の割引値）以上で IV を求められない（IV を入れるか建値を直す）',
  expired: '評価時刻が SQ（9:00）以降で IV を求められない（IV を入れるか評価時刻を直す）',
  invalid: 'F が無いので IV を求められない（F を入れる）',
};

/**
 * 板があるときの同じ理由の文。板があるときの評価時刻・F は板の値でダイアログからは直せないので、その画面で直せる手
 * （IV・建値・限月）だけを書く（expired = SQ を過ぎた限月、invalid = 先物価格の無い板）
 */
export const BOARD_IV_ERROR_TEXT: Record<IvFailure, string> = {
  below_intrinsic: MANUAL_IV_ERROR_TEXT.below_intrinsic,
  above_upper: MANUAL_IV_ERROR_TEXT.above_upper,
  expired: '限月の SQ（9:00）を過ぎていて IV を求められない（IV を入れるか限月を直す）',
  invalid: '板に先物価格が無いので IV を求められない（IV を入れる）',
};

/** IV を入れた手入力の OP で建値が価格の範囲の外の文 */
export const MANUAL_ENTRY_ERROR_TEXT: Record<'below_intrinsic' | 'above_upper', string> = {
  below_intrinsic: '建値が割引本源的価値より小さい（建値を直す）',
  above_upper: '建値が上限（call は F、put は K の割引値）以上（建値を直す）',
};

export type ManualIvCheck =
  | {
      ok: true;
      /** 逆算した IV（entry）か入れた IV（manual）。小数 */
      iv: number;
      source: 'entry' | 'manual';
      /** 足の限月の SQ（9:00）。epoch ミリ秒 */
      sqTime: number;
      /** 評価時刻から SQ までの暦日（負にしうる。表示は UI） */
      days: number;
    }
  | { ok: false; reason: IvFailure; message: string };

/**
 * 手入力の OP の足の IV を確かめる（ダイアログの確認の 1 行と [追加] の検証）。market の F・SQ と評価時刻・r で:
 * - IV 空欄（leg.iv なし）: impliedVol が解ければその IV（= model/ の prepareLeg のアンカー IV と同じ計算）、解けなければ理由と文
 * - IV あり: checkEntry（既定 true）かつ F が有限 > 0 かつ T > tMin のときだけ、建値 < 割引本源的価値 / 建値 ≥ 上限 を
 *   失敗にする（それ以外は入れた IV）。板がある経路のフォームは checkEntry = false（今までどおり受ける）
 * checkEntry = false（板がある）ときの逆算の失敗の文は BOARD_IV_ERROR_TEXT（板では評価時刻・F を直せないため）
 */
export function manualIvCheck(
  built: ManualOptionLeg,
  evalTime: number,
  r: number,
  tMin: number = T_MIN_YEARS,
  checkEntry = true,
): ManualIvCheck {
  const { leg, market } = built;
  const F = market.forward;
  const T = yearFraction(evalTime, market.sqTime);
  const days = (market.sqTime - evalTime) / DAY_MS;
  if (leg.iv === undefined) {
    const res = impliedVol(leg.type, leg.entry, F, leg.strike, T, r, { tMin });
    if (res.ok) return { ok: true, iv: res.sigma, source: 'entry', sqTime: market.sqTime, days };
    const text = checkEntry ? MANUAL_IV_ERROR_TEXT : BOARD_IV_ERROR_TEXT;
    return { ok: false, reason: res.reason, message: text[res.reason] };
  }
  if (checkEntry && Number.isFinite(F) && F > 0 && T > tMin) {
    if (leg.entry < discountedIntrinsic(leg.type, F, leg.strike, T, r)) {
      return {
        ok: false,
        reason: 'below_intrinsic',
        message: MANUAL_ENTRY_ERROR_TEXT.below_intrinsic,
      };
    }
    if (leg.entry >= upperBound(leg.type, F, leg.strike, T, r)) {
      return { ok: false, reason: 'above_upper', message: MANUAL_ENTRY_ERROR_TEXT.above_upper };
    }
  }
  return { ok: true, iv: leg.iv, source: 'manual', sqTime: market.sqTime, days };
}
