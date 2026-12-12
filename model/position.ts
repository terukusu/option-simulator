/**
 * ポジション（足の集まり）の評価。設計 docs/design.md 5.3〜5.6・5.8。
 *
 * - 足: ラージ OP / ラージ・ミニ・マイクロ先物、限月、売買、枚数、建値、アンカー IV
 * - 指定日の理論損益（シナリオ込み）、満期損益の区分線形の解析解、BEP、テール表
 * - グリークの表示単位: Δ ラージ換算枚数（とミニ換算）、Γ X 100 円あたりの Δ の変化、
 *   Θ 円 / 暦日（買いが負）、V 円 / IV 1pt
 * - 損益 = Σ 枚数 × 乗数 × (評価価格 − 建値) × 売買符号 − 手数料
 */

import {
  black76Greeks,
  black76Price,
  discountedIntrinsic,
  type Greeks,
  type OptionType,
} from './black76';
import { impliedVol } from './iv';
import { type FutureProduct, LARGE_MULTIPLIER, type OptionProduct, PRODUCTS } from './products';
import {
  type BasisMode,
  legSigmaBase,
  type Scenario,
  SIGMA_MIN,
  type SigmaBase,
  scenarioSigma,
  sigmaAt,
  underlyingAt,
  underlyingSlope,
} from './scenario';
import type { Smile } from './smile';
import { T_MIN_YEARS, yearFraction } from './time';

export type Side = 'buy' | 'sell';

export interface OptionLeg {
  kind: 'option';
  product: OptionProduct;
  type: OptionType;
  /** 限月 ID（MarketContext.options のキー） */
  expiry: string;
  strike: number;
  side: Side;
  qty: number;
  /** 建値（既定は買い = ask、売り = bid） */
  entry: number;
  /** 編集した IV（指定すればアンカー IV として使う） */
  iv?: number;
  /** 足を入れたときの板の mid（スプレッドコスト用。無ければ null） */
  mid?: number | null;
  /**
   * 建てた日時（足を入れた・建て直したときの板のスナップショット時刻の epoch ミリ秒。#299）。UI 由来の項目で、
   * model の評価は読まない（前の板で建てたかの判定と今の値段は表示モデルが求めて prepareLeg に渡す）
   */
  openedAt?: number;
}

export interface FutureLeg {
  kind: 'future';
  product: FutureProduct;
  /** 先物の限月 ID（MarketContext.futures のキー） */
  contract: string;
  side: Side;
  qty: number;
  entry: number;
  /** 建てた日時（OptionLeg.openedAt と同じ。UI 由来・model の評価は読まない。#299） */
  openedAt?: number;
}

export type Leg = OptionLeg | FutureLeg;

export interface OptionExpiryMarket {
  /** SQ 日 09:00 JST の epoch ミリ秒 */
  sqTime: number;
  /** 限月の F_i（板の合成先物、または手入力） */
  forward: number;
  /** その限月のスマイル（板が無ければ null） */
  smile: Smile | null;
}

export interface FutureMarket {
  sqTime: number;
  /** 先物価格（板が無い限月は手入力の初期値。設計 5.7） */
  price: number;
}

export interface MarketContext {
  /** 評価時刻（既定はスナップショット時刻）の epoch ミリ秒 */
  evalTime: number;
  /** 金利（連続複利、既定 0.5%） */
  r: number;
  /** 横軸の基準 X₀ */
  x0: number;
  options: Readonly<Record<string, OptionExpiryMarket>>;
  futures: Readonly<Record<string, FutureMarket>>;
  /**
   * 状態 S の JSCC の基準日を決める時刻の下限（epoch ミリ秒。#415）。清算値の板は清算値段の日 D の 17:00（D の清算値段が
   * 効き始める時刻 = 基準日 D）。今の板は省略（評価時刻 + d のまま）
   */
  jsccFrom?: number;
}

export interface ModelSettings {
  basisMode: BasisMode;
  /** 先物の足の basis: 固定（既定）/ 先物の SQ で 0 になるよう線形に減衰 */
  futureBasis: 'fixed' | 'decay';
  sigmaMin: number;
  /** 手数料（1 枚あたり円） */
  feePerLot: number;
  tMin: number;
}

export const DEFAULT_SETTINGS: ModelSettings = {
  basisMode: 'yen',
  futureBasis: 'fixed',
  sigmaMin: SIGMA_MIN,
  feePerLot: 0,
  tMin: T_MIN_YEARS,
};

/**
 * アンカー IV の出どころ: entry = 建値から逆算、mark = 今の値段から逆算（前の板で建てた足。#299）、
 * manual = 編集した IV、smile = スマイルの σ(x₀)（逆算できない）、none = σ_min
 */
export type AnchorSource = 'entry' | 'mark' | 'manual' | 'smile' | 'none';

export interface PreparedLeg {
  leg: Leg;
  multiplier: number;
  /** 買い +1、売り −1 */
  sign: 1 | -1;
  /** 足の原資産（板の F_i か先物価格） */
  F: number;
  /** basis_i = F − X₀ */
  basis: number;
  /** 満期（SQ 日 9:00）の epoch ミリ秒 */
  expiryTime: number;
  /** 評価時刻での T */
  T0: number;
  /**
   * 時価評価に使った今の値段（円。前の板で建てた足。#299）。使わなかったら null（今の板で入れた足・
   * 渡さなかった・使えない = OP で F が決まらない・SQ を過ぎた）。含み損益 = 符号 × 枚数 × 乗数 × (mark − 建値)
   */
  mark: number | null;
  /** オプションの足だけ */
  option?: {
    anchor: number;
    anchorSource: AnchorSource;
    x0: number;
    sigmaBase: SigmaBase;
    /**
     * 建値ずれ = 基準の値段 − アンカー IV の理論価格（価格単位。基準は今の値段（mark がある足）か建値。
     * entry・mark で決まった足は 0）
     */
    mismatch: number;
  };
}

export const sideSign = (side: Side): 1 | -1 => (side === 'buy' ? 1 : -1);

const validMark = (v: number | undefined): v is number =>
  v !== undefined && Number.isFinite(v) && v >= 0;

/**
 * 足を入れた時点の値（アンカー IV・basis）を決める。
 *
 * mark（省略可。#299）: 前の板で建てた足の今の値段（円。OP はプレミアム、先物は価格）。呼び出し側が今の板から
 * 求めて渡す（model は板・時計を読まない）。OP の足は mark が有限 ≥ 0・F 有限・T₀ > 0 のときだけ使い、
 * IV を編集していなければアンカー IV を mark から逆算する（シナリオ 0 の理論価格 = mark、損益 = 含み損益）。
 * 逆算できなければスマイルの σ(x₀)（無ければ σ_min）で、差 mark − 理論価格 が建値ずれ。IV を編集した足は
 * 編集した IV がアンカー（建値ずれ = mark − 理論価格）。先物の足の評価は変えない（PreparedLeg.mark に写すだけ。
 * 呼び出し側は評価に使う先物価格 = ctx.futures の価格を渡す）。
 * 使えない mark（NaN・負・Infinity、F が決まらない、SQ を過ぎた）は渡さないのと同じ（mark: null。例外を投げない）。
 */
export function prepareLeg(
  leg: Leg,
  ctx: MarketContext,
  settings: ModelSettings = DEFAULT_SETTINGS,
  mark?: number,
): PreparedLeg {
  const multiplier = PRODUCTS[leg.product].multiplier;
  const sign = sideSign(leg.side);
  if (leg.kind === 'future') {
    const m = ctx.futures[leg.contract];
    if (!m) throw new Error(`先物の限月が無い: ${leg.contract}`);
    const T0 = yearFraction(ctx.evalTime, m.sqTime);
    return {
      leg,
      multiplier,
      sign,
      F: m.price,
      basis: m.price - ctx.x0,
      expiryTime: m.sqTime,
      T0,
      // 先物の SQ を過ぎた足は評価が X' になる（今の価格でない）ので使わない
      mark: validMark(mark) && T0 > 0 ? mark : null,
    };
  }
  const m = ctx.options[leg.expiry];
  if (!m) throw new Error(`オプションの限月が無い: ${leg.expiry}`);
  const F = m.forward;
  const T0 = yearFraction(ctx.evalTime, m.sqTime);
  if (!Number.isFinite(F)) {
    // F が決まらない限月（合成も先物も無い）: アンカー IV は決めず、評価は建値のまま（no_forward）
    const anchor = leg.iv ?? settings.sigmaMin;
    return {
      leg,
      multiplier,
      sign,
      F,
      basis: 0,
      expiryTime: m.sqTime,
      T0,
      mark: null,
      option: { anchor, anchorSource: 'none', x0: 0, sigmaBase: () => anchor, mismatch: 0 },
    };
  }
  const x0 = Math.log(leg.strike / F);
  // 今の値段を使うのは SQ 前だけ（SQ を過ぎた足は満期損益 = 今と同じ。AC6）
  const usedMark = validMark(mark) && T0 > 0 ? mark : null;
  // アンカー IV の基準の値段: 今の値段（前の板で建てた足）か建値
  const basePrice = usedMark ?? leg.entry;
  const fromBase: AnchorSource = usedMark !== null ? 'mark' : 'entry';
  let anchor: number;
  let anchorSource: AnchorSource;
  const theo = (s: number) =>
    T0 > settings.tMin
      ? black76Price(leg.type, F, leg.strike, T0, s, ctx.r)
      : discountedIntrinsic(leg.type, F, leg.strike, T0, ctx.r);
  if (leg.iv !== undefined) {
    anchor = leg.iv;
    anchorSource = 'manual';
  } else {
    const res = impliedVol(leg.type, basePrice, F, leg.strike, T0, ctx.r, {
      tMin: settings.tMin,
    });
    if (res.ok) {
      anchor = res.sigma;
      anchorSource = fromBase;
    } else if (m.smile) {
      // 基準の値段 ≤ 割引本源的価値など: σ_anchor = σ_smile(x₀)、差は建値ずれとして別に出す
      anchor = m.smile.sigma(x0);
      anchorSource = 'smile';
    } else {
      anchor = settings.sigmaMin;
      anchorSource = 'none';
    }
  }
  const mismatch = anchorSource === fromBase ? 0 : basePrice - theo(anchor);
  return {
    leg,
    multiplier,
    sign,
    F,
    basis: F - ctx.x0,
    expiryTime: m.sqTime,
    T0,
    mark: usedMark,
    option: { anchor, anchorSource, x0, sigmaBase: legSigmaBase(anchor, x0, m.smile), mismatch },
  };
}

export function preparePosition(
  legs: readonly Leg[],
  ctx: MarketContext,
  settings: ModelSettings = DEFAULT_SETTINGS,
): PreparedLeg[] {
  return legs.map((l) => prepareLeg(l, ctx, settings));
}

/** no_forward: 原資産 F が決まらない足（評価は建値のまま、損益は手数料だけ。NaN を広げない） */
export type LegState = 'live' | 'near_expiry' | 'expired' | 'settled_flat' | 'no_forward';

export interface LegEvaluation {
  /** 評価価格（オプションはプレミアム、先物は価格） */
  value: number;
  /** 損益（円、手数料込み） */
  pnl: number;
  /** 使った IV（オプションで live のときだけ） */
  sigma: number | null;
  /** 足の原資産 F_i' */
  underlying: number;
  /** 生のグリーク（原資産 1 単位あたり） */
  greeks: Greeks;
  state: LegState;
}

const NO_GREEKS: Greeks = { delta: 0, gamma: 0, vega: 0, theta: 0 };

function futureValue(
  p: PreparedLeg,
  xPrime: number,
  Tm: number,
  ctx: MarketContext,
  settings: ModelSettings,
) {
  if (Tm <= 0) {
    // 先物の SQ を過ぎた: 先に SQ で決済し、経路は評価値で平らと仮定して F = X'（設計 5.8。単純化）
    return { value: xPrime, state: 'settled_flat' as const };
  }
  const factor = settings.futureBasis === 'decay' && p.T0 > 0 ? Math.min(Tm / p.T0, 1) : 1;
  if (settings.basisMode === 'yen')
    return { value: xPrime + p.basis * factor, state: 'live' as const };
  return { value: xPrime * (1 + (p.F / ctx.x0 - 1) * factor), state: 'live' as const };
}

/** 1 本の足を評価点 X'・シナリオで評価する。 */
export function evaluateLeg(
  p: PreparedLeg,
  xPrime: number,
  scenario: Scenario,
  ctx: MarketContext,
  settings: ModelSettings = DEFAULT_SETTINGS,
): LegEvaluation {
  const T = p.T0 - scenario.days / 365;
  const qtyMult = p.sign * p.leg.qty * p.multiplier;
  const fee = settings.feePerLot * p.leg.qty;
  if (!Number.isFinite(p.F)) {
    return {
      value: p.leg.entry,
      pnl: 0 - fee,
      sigma: null,
      underlying: Number.NaN,
      greeks: NO_GREEKS,
      state: 'no_forward',
    };
  }
  if (p.leg.kind === 'future') {
    const { value, state } = futureValue(p, xPrime, T, ctx, settings);
    return {
      value,
      pnl: qtyMult * (value - p.leg.entry) - fee,
      sigma: null,
      underlying: value,
      greeks: state === 'live' ? { ...NO_GREEKS, delta: 1 } : NO_GREEKS,
      state,
    };
  }
  const leg = p.leg;
  const opt = p.option as NonNullable<PreparedLeg['option']>;
  const Fp = underlyingAt(p.F, ctx.x0, xPrime, settings.basisMode);
  if (T <= 0) {
    // SQ を過ぎた足は満期損益（SQ_i = F_i'）。IV の変化は無視
    const value = leg.type === 'call' ? Math.max(Fp - leg.strike, 0) : Math.max(leg.strike - Fp, 0);
    return {
      value,
      pnl: qtyMult * (value - leg.entry) - fee,
      sigma: null,
      underlying: Fp,
      greeks: NO_GREEKS,
      state: 'expired',
    };
  }
  const sigma = scenarioSigma({
    sigmaBase: opt.sigmaBase,
    k: leg.strike,
    Fi: p.F,
    FiPrime: Fp,
    x0: ctx.x0,
    xPrime,
    scenario,
    sigmaMin: settings.sigmaMin,
  });
  if (T <= settings.tMin) {
    // T' ≤ T_min: 本源的価値。グリークは T_min の値で固定
    const value = discountedIntrinsic(leg.type, Fp, leg.strike, T, ctx.r);
    return {
      value,
      pnl: qtyMult * (value - leg.entry) - fee,
      sigma,
      underlying: Fp,
      greeks: black76Greeks(leg.type, Fp, leg.strike, settings.tMin, sigma, ctx.r),
      state: 'near_expiry',
    };
  }
  const value = black76Price(leg.type, Fp, leg.strike, T, sigma, ctx.r);
  return {
    value,
    pnl: qtyMult * (value - leg.entry) - fee,
    sigma,
    underlying: Fp,
    greeks: black76Greeks(leg.type, Fp, leg.strike, T, sigma, ctx.r),
    state: 'live',
  };
}

/** 足の評価価格だけ（グリークを計算せず、オブジェクトを作らない。evaluateLeg と同じ規則）。 */
export function legValue(
  p: PreparedLeg,
  xPrime: number,
  scenario: Scenario,
  ctx: MarketContext,
  settings: ModelSettings = DEFAULT_SETTINGS,
): number {
  const T = p.T0 - scenario.days / 365;
  const leg = p.leg;
  if (!Number.isFinite(p.F)) return leg.entry;
  if (leg.kind === 'future') {
    if (T <= 0) return xPrime;
    const factor = settings.futureBasis === 'decay' && p.T0 > 0 ? Math.min(T / p.T0, 1) : 1;
    return settings.basisMode === 'yen'
      ? xPrime + p.basis * factor
      : xPrime * (1 + (p.F / ctx.x0 - 1) * factor);
  }
  const Fp = settings.basisMode === 'yen' ? xPrime + p.basis : (xPrime * p.F) / ctx.x0;
  // σ が効くのは T > tMin だけ（それ以外は本源的価値）
  const sigma =
    T > settings.tMin
      ? sigmaAt(
          (p.option as NonNullable<PreparedLeg['option']>).sigmaBase,
          leg.strike,
          p.F,
          Fp,
          ctx.x0,
          xPrime,
          scenario,
          settings.sigmaMin,
        )
      : settings.sigmaMin;
  return optionValueAt(leg, Fp, T, ctx, settings, sigma);
}

/**
 * 生きている OP の足（F 有限・T > 0）の評価 IV（sigmaAt。β・Δσ・Δs・動き方・スマイル込み）。
 * 先物・F が決まらない足・T ≤ 0 は null。証拠金の格子が状態 S の σ を 1 回求めるのに使う（#150）。
 */
export function legSigma(
  p: PreparedLeg,
  xPrime: number,
  scenario: Scenario,
  ctx: MarketContext,
  settings: ModelSettings = DEFAULT_SETTINGS,
): number | null {
  const leg = p.leg;
  if (leg.kind !== 'option' || !Number.isFinite(p.F)) return null;
  if (p.T0 - scenario.days / 365 <= 0) return null;
  const opt = p.option as NonNullable<PreparedLeg['option']>;
  const Fp = settings.basisMode === 'yen' ? xPrime + p.basis : (xPrime * p.F) / ctx.x0;
  return sigmaAt(opt.sigmaBase, leg.strike, p.F, Fp, ctx.x0, xPrime, scenario, settings.sigmaMin);
}

/**
 * σ を外から渡す legValue（F'・満期 T ≤ 0 の本源的価値・T ≤ tMin の割引本源的価値の規則は legValue と
 * 同じ。σ が効くのは T > tMin の OP だけ）。先物・F が決まらない足は sigma を無視して legValue と同じ。
 * legValue(p, …) = legValueAtSigma(p, …, legSigma(p, …))。#150
 */
export function legValueAtSigma(
  p: PreparedLeg,
  xPrime: number,
  scenario: Scenario,
  ctx: MarketContext,
  settings: ModelSettings,
  sigma: number,
): number {
  if (p.leg.kind !== 'option' || !Number.isFinite(p.F)) {
    return legValue(p, xPrime, scenario, ctx, settings);
  }
  const Fp = settings.basisMode === 'yen' ? xPrime + p.basis : (xPrime * p.F) / ctx.x0;
  return optionValueAt(p.leg, Fp, p.T0 - scenario.days / 365, ctx, settings, sigma);
}

/** OP の足の評価価格（F' は足の原資産）。T ≤ 0 は本源的価値、T ≤ tMin は割引本源的価値、それ以外は Black-76。 */
function optionValueAt(
  leg: OptionLeg,
  Fp: number,
  T: number,
  ctx: MarketContext,
  settings: ModelSettings,
  sigma: number,
): number {
  if (T <= 0)
    return leg.type === 'call' ? Math.max(Fp - leg.strike, 0) : Math.max(leg.strike - Fp, 0);
  if (T <= settings.tMin) return discountedIntrinsic(leg.type, Fp, leg.strike, T, ctx.r);
  return black76Price(leg.type, Fp, leg.strike, T, sigma, ctx.r);
}

/** 指定日の理論損益の合計（グラフ・BEP・テール表で使う速い版）。 */
export function theoreticalPnl(
  legs: readonly PreparedLeg[],
  xPrime: number,
  scenario: Scenario,
  ctx: MarketContext,
  settings: ModelSettings = DEFAULT_SETTINGS,
): number {
  let total = 0;
  for (const p of legs) {
    const v = legValue(p, xPrime, scenario, ctx, settings);
    total += p.sign * p.leg.qty * p.multiplier * (v - p.leg.entry) - settings.feePerLot * p.leg.qty;
  }
  return total;
}

// ---------------------------------------------------------------- グリークの表示単位

export interface DisplayGreeks {
  /** Δ（ラージ先物換算の枚数） */
  deltaLarge: number;
  /** Δ（ミニ先物換算の枚数 = ラージ × 10） */
  deltaMini: number;
  /** Γ: X が 100 円動いたときの Δ（ラージ換算）の変化 */
  gammaPer100: number;
  /** Θ: 円 / 暦日（乗数込み。買いが負） */
  thetaPerDay: number;
  /** V: 円 / IV 1pt（乗数込み） */
  vegaPerPt: number;
}

/** ラージ換算の Δ をラージ / ミニ / マイクロ換算の枚数に。 */
export function deltaUnits(deltaLarge: number): { large: number; mini: number; micro: number } {
  return { large: deltaLarge, mini: deltaLarge * 10, micro: deltaLarge * 100 };
}

export function displayGreeks(
  p: PreparedLeg,
  e: LegEvaluation,
  ctx: MarketContext,
  settings: ModelSettings = DEFAULT_SETTINGS,
): DisplayGreeks {
  const lots = (p.sign * p.leg.qty * p.multiplier) / LARGE_MULTIPLIER;
  const dFdX = underlyingSlope(p.F, ctx.x0, settings.basisMode);
  const deltaLarge = lots * e.greeks.delta;
  return {
    deltaLarge,
    deltaMini: deltaLarge * 10,
    gammaPer100: lots * e.greeks.gamma * dFdX * 100,
    thetaPerDay: (p.sign * p.leg.qty * p.multiplier * e.greeks.theta) / 365,
    vegaPerPt: (p.sign * p.leg.qty * p.multiplier * e.greeks.vega) / 100,
  };
}

export interface PositionEvaluation {
  pnl: number;
  legs: Array<LegEvaluation & { display: DisplayGreeks }>;
  total: DisplayGreeks;
}

/** シナリオ点（X' = X₀ + ΔX）でのポジション全体の評価（足別グリーク・合計）。 */
export function evaluatePosition(
  legs: readonly PreparedLeg[],
  scenario: Scenario,
  ctx: MarketContext,
  settings: ModelSettings = DEFAULT_SETTINGS,
  xPrime: number = ctx.x0 + scenario.dX,
): PositionEvaluation {
  const total: DisplayGreeks = {
    deltaLarge: 0,
    deltaMini: 0,
    gammaPer100: 0,
    thetaPerDay: 0,
    vegaPerPt: 0,
  };
  let pnl = 0;
  const out = legs.map((p) => {
    const e = evaluateLeg(p, xPrime, scenario, ctx, settings);
    const display = displayGreeks(p, e, ctx, settings);
    pnl += e.pnl;
    total.deltaLarge += display.deltaLarge;
    total.deltaMini += display.deltaMini;
    total.gammaPer100 += display.gammaPer100;
    total.thetaPerDay += display.thetaPerDay;
    total.vegaPerPt += display.vegaPerPt;
    return { ...e, display };
  });
  return { pnl, legs: out, total };
}

// ---------------------------------------------------------------- プレミアム・コスト

export interface PremiumSummary {
  /** 受取（売りの足の建値 × 枚数 × 乗数） */
  received: number;
  /** 支払（買いの足） */
  paid: number;
  /** 受取 − 支払（正なら受取超） */
  net: number;
  /** 手数料の合計（全足） */
  fees: number;
  /** net − オプションの足の手数料 */
  netAfterFees: number;
  /** スプレッドコスト Σ |建値 − mid| 方向込み（建値側が不利なら正）。mid の無い足は除く */
  spreadCost: number;
  /**
   * 建値ずれ（円）= シナリオ 0 の理論損益への影響 Σ −(建値 − 理論価格) × 売買符号 × 枚数 × 乗数（不利なら負。
   * 足の詳細の建値ずれの合計と同じ向き。手数料は含めない。#260）。前の板で建てた足は建値の代わりに今の値段（#299）
   */
  entryMismatch: number;
  /**
   * 含み損益（円）= Σ 売買符号 × 枚数 × 乗数 × (今の値段 − 建値)（今の値段を使った足 = PreparedLeg.mark がある足
   * だけ。OP・先物とも。#299）。恒等式: シナリオ 0 の損益 = unrealized + entryMismatch − fees
   * （今の板で入れた足は今の板で建値を編集した先物の足を除く）
   */
  unrealized: number;
  /** 今の値段を使った足の本数（0 なら含み損益の行を出さない） */
  markedLegs: number;
}

export function premiumSummary(
  legs: readonly PreparedLeg[],
  settings: ModelSettings = DEFAULT_SETTINGS,
): PremiumSummary {
  let received = 0;
  let paid = 0;
  let fees = 0;
  let optionFees = 0;
  let spreadCost = 0;
  let entryMismatch = 0;
  let unrealized = 0;
  let markedLegs = 0;
  for (const p of legs) {
    const fee = settings.feePerLot * p.leg.qty;
    fees += fee;
    if (p.mark !== null) {
      unrealized += p.sign * p.leg.qty * p.multiplier * (p.mark - p.leg.entry);
      markedLegs += 1;
    }
    if (p.leg.kind !== 'option') continue;
    optionFees += fee;
    const amount = p.leg.entry * p.leg.qty * p.multiplier;
    if (p.sign < 0) received += amount;
    else paid += amount;
    if (p.leg.mid !== undefined && p.leg.mid !== null) {
      spreadCost += (p.leg.entry - p.leg.mid) * p.sign * p.leg.qty * p.multiplier;
    }
    if (p.option) entryMismatch -= p.option.mismatch * p.sign * p.leg.qty * p.multiplier;
  }
  return {
    received,
    paid,
    net: received - paid,
    fees,
    netAfterFees: received - paid - optionFees,
    spreadCost,
    // || 0: −0 を 0 にする
    entryMismatch: entryMismatch || 0,
    unrealized: unrealized || 0,
    markedLegs,
  };
}
