/**
 * 到達確率（#399）。期間 τ（年）の間に価格 B に一度でも触れる確率と、期間の終わりに B の外にいる確率。
 * 設計 docs/design.md 5.16。
 *
 * F はマルチンゲール: ln F は ドリフト μ = −σ²/2・拡散 σ のブラウン運動（リスク中立・r の割引なしの先物）。
 * 反射原理（ドリフトつきのブラウン運動の最小値 / 最大値の分布。Shreve "Stochastic Calculus for Finance II"
 * (Springer, 2004) 3.7 節の反射原理と 7.2 節の定理 7.2.1（ドリフトつきの最大値と終値の同時密度）。Haug
 * "The Complete Guide to Option Pricing Formulas" 2nd ed. の binary barrier（Reiner–Rubinstein）の到達の確率の
 * 項と同じ形）から、s = σ√τ、b = ln(B / X₀) として
 *
 * - 下抜け（B < X₀）: P(min ≤ B) = Φ((b + s²/2)/s) + (X₀/B)·Φ((b − s²/2)/s)、P(F_τ < B) = Φ((b + s²/2)/s)
 * - 上抜け（B > X₀）: P(max ≥ B) = Φ((−b − s²/2)/s) + (X₀/B)·Φ((−b + s²/2)/s)、P(F_τ > B) = Φ((−b − s²/2)/s)
 *
 * （一般のドリフト μ で P(min ≤ b) = Φ((b − μτ)/s) + e^{2μb/σ²}·Φ((b + μτ)/s)。μ = −σ²/2 で e^{2μb/σ²} = e^{−b} = X₀/B）。
 * 終わりの確率は Black-76（r = 0）の put の ∂P/∂K = Φ(−d₂)（上抜けは 1 − ∂P/∂K）と同じ。
 *
 * σ はその価格 B の位置のスマイルの IV（期間の終わりが SQ より前の最初の限月。touchAt）。
 */

import { normCdf } from './normal';
import { type BasisMode, underlyingAt } from './scenario';
import type { Smile } from './smile';
import { DAY_MS, T_MIN_YEARS } from './time';

export interface TouchProbability {
  /** 期間の間に B に一度でも触れる確率 [0, 1] */
  touch: number;
  /** 期間の終わりに B の外（下抜けは B より下、上抜けは上）にいる確率 [0, 1]。B = X₀ は側が無いので null */
  end: number | null;
}

const clamp01 = (v: number) => Math.min(Math.max(v, 0), 1);

/**
 * x0 から出た F が期間 tau（年）の間に barrier に触れる確率と、期間の終わりに barrier の外にいる確率。
 * barrier = x0 → { touch: 1, end: null }。tau ≤ tMin（B ≠ X₀）→ { 0, 0 }。
 * sigma ≤ 0・非有限、x0・barrier ≤ 0・非有限、tau 非有限 → null。
 */
export function touchProbability(
  x0: number,
  barrier: number,
  sigma: number,
  tau: number,
  tMin = T_MIN_YEARS,
): TouchProbability | null {
  if (!(Number.isFinite(x0) && x0 > 0 && Number.isFinite(barrier) && barrier > 0)) return null;
  if (!(Number.isFinite(sigma) && sigma > 0) || !Number.isFinite(tau)) return null;
  if (barrier === x0) return { touch: 1, end: null };
  if (tau <= tMin) return { touch: 0, end: 0 };
  const s = sigma * Math.sqrt(tau);
  if (!(s > 0) || !Number.isFinite(s)) return null;
  const b = Math.log(barrier / x0);
  const half = (s * s) / 2;
  // 下抜けは Φ(e)・Φ(f)、上抜けは Φ(−e)・Φ(−f)（e = (b + s²/2)/s、f = (b − s²/2)/s。1 − Φ でなく Φ(−·) で裾の桁を保つ）
  const sign = barrier < x0 ? 1 : -1;
  const ratio = x0 / barrier;
  const end = normCdf((sign * (b + half)) / s);
  const reflected = normCdf((sign * (b - half)) / s);
  // ratio·Φ(...) は B が遠いと 0 × 大 になりうるが、Φ が 0 に潰れるので有限（ratio は有限・正）
  const touch = clamp01(end + ratio * reflected);
  return { touch, end: Math.min(clamp01(end), touch) };
}

/** 到達確率の σ を取る限月（1 限月・2 限月）。 */
export interface TouchMonth {
  /** SQ 日 09:00 JST の epoch ミリ秒 */
  sqTime: number;
  /** 限月の F_i */
  forward: number;
  /** 限月のスマイル（無ければ null） */
  smile: Smile | null;
  /** ATM の IV（5.9 の ATM の行使価格での σ_smile。決まらなければ null） */
  atmIv: number | null;
}

export interface TouchInput {
  /** 横軸の基準 X₀（円） */
  x0: number;
  /** 価格 B（横軸の円） */
  barrier: number;
  /** 評価時刻（epoch ミリ秒） */
  evalTime: number;
  /** 経過日数 d（暦日。τ = d / 365） */
  days: number;
  /** 板の限月（順不同。評価時刻より後に SQ を迎えるものを SQ 順に並べた先頭 2 本だけを見る） */
  months: readonly TouchMonth[];
  /** 横軸から限月の F への写し方（5.5） */
  basisMode: BasisMode;
  tMin?: number;
}

export type TouchFailure = 'beyond_expiry' | 'no_sigma' | 'invalid';

export type TouchResult =
  | (TouchProbability & {
      ok: true;
      /** 使った σ */
      sigma: number;
      /** σ の出どころ: smile = B の位置のスマイル、atm = ATM の IV */
      source: 'smile' | 'atm';
      /** 使った限月（0 = 1 限月、1 = 2 限月） */
      month: 0 | 1;
    })
  | { ok: false; reason: TouchFailure };

/** 期間の終わりと SQ の比較の許容（ミリ秒） */
export const SQ_TOLERANCE_MS = 1;

const validSigma = (v: number | null | undefined): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v > 0;

/**
 * 横軸の価格 B に d 日以内に触れる確率と d 日後に外にいる確率（設計 5.16）。
 *
 * - 限月: 期間の終わり evalTime + d 日が SQ₁ 以下なら 1 限月、SQ₂ 以下なら 2 限月、越えるなら beyond_expiry（比較は 1 ms の許容）
 * - 限月 i の目盛り: B_i = underlyingAt(F_i, X₀, B)、出発点は F_i（B = X₀ なら写像の丸めによらず触れる 1）
 * - σ = σ_smile_i(ln(B_i / F_i))。正で有限でなければ ATM の IV、それも無ければ no_sigma
 * - X₀・B・F_i・B_i が正でない・非有限、d が負・非有限 → invalid
 */
export function touchAt(input: TouchInput): TouchResult {
  const { x0, barrier, evalTime, days, basisMode } = input;
  if (
    !(Number.isFinite(x0) && x0 > 0 && Number.isFinite(barrier) && barrier > 0) ||
    !(Number.isFinite(days) && days >= 0) ||
    !Number.isFinite(evalTime)
  ) {
    return { ok: false, reason: 'invalid' };
  }
  const months = input.months
    .filter((m) => Number.isFinite(m.sqTime) && m.sqTime > evalTime)
    .sort((a, b) => a.sqTime - b.sqTime)
    .slice(0, 2);
  if (months.length === 0) return { ok: false, reason: 'no_sigma' };
  const endTime = evalTime + days * DAY_MS;
  // SQ ちょうどの d（指定日の上限 = daysToExpire は T0×365 を ulp ずつ上げた値）は浮動小数の端数で 1 ms 未満 SQ を越えうるので
  // SQ_TOLERANCE_MS（1 ms）まで同じ限月に数える
  const i = months.findIndex((m) => endTime <= m.sqTime + SQ_TOLERANCE_MS);
  if (i < 0) return { ok: false, reason: 'beyond_expiry' };
  const m = months[i] as TouchMonth;
  const F = m.forward;
  if (!(Number.isFinite(F) && F > 0)) return { ok: false, reason: 'invalid' };
  const atX0 = barrier === x0;
  const B = atX0 ? F : underlyingAt(F, x0, barrier, basisMode);
  if (!(Number.isFinite(B) && B > 0)) return { ok: false, reason: 'invalid' };
  const fromSmile = m.smile ? m.smile.sigma(Math.log(B / F)) : Number.NaN;
  let sigma: number;
  let source: 'smile' | 'atm';
  if (validSigma(fromSmile)) {
    sigma = fromSmile;
    source = 'smile';
  } else if (validSigma(m.atmIv)) {
    sigma = m.atmIv;
    source = 'atm';
  } else return { ok: false, reason: 'no_sigma' };
  const p = touchProbability(F, B, sigma, days / 365, input.tMin ?? T_MIN_YEARS);
  if (p === null) return { ok: false, reason: 'invalid' };
  return { ok: true, ...p, sigma, source, month: i === 0 ? 0 : 1 };
}
