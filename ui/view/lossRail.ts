/**
 * 追証マップの許容損失のレール（#400。docs/design.md 13.4「追証マップの画面」）の表示モデル（純関数。Preact・DOM に依存しない）。
 *
 * - 横の 1 本: 左端 = なし（0 = 設定の未設定）、右端 = R = max(マップの最悪の損失, 今の設定) を刻みの倍数に切り上げ
 * - 刻み = R/100 を 1・2・5 × 10ⁿ に切り上げ（下限 1,000 円）。位置 → 値は刻みの格子（半刻み未満は 0 = なし）
 * - キーはステッパー・IV レールの stepSlider と同じ規則（矢印 ±1・Shift / PageUp / PageDown ±10・Home・End）
 * - 部品は ui/next/regions/LossRail.tsx（座標は SVG の数値の属性だけ）
 */

import { MARGIN_PREF_RANGE } from '../prefs';
import { fmtNum } from './format';
import { AMOUNT_UNIT_LABEL, type AmountUnit, fmtAmount } from './metrics';
import { BIG_STEP } from './scenario';
import { labelWidth } from './scenarioMarks';

/** レールの左右の余白（px。時間レールの TIME_RAIL_PAD と同じ） */
export const LOSS_RAIL_PAD = 12;
/** タップとドラッグの境（px。時間レールと同じ） */
export const LOSS_RAIL_MOVE_PX = 6;
/** 刻みの下限（円） */
export const LOSS_RAIL_MIN_STEP = 1_000;
/** R を何刻みに分けるか（の目安。刻みは 1・2・5 × 10ⁿ に切り上げる） */
export const LOSS_RAIL_DIVS = 100;
/** 範囲の上限（円。設定の許容損失の上限と同じ） */
export const LOSS_RAIL_MAX_YEN = MARGIN_PREF_RANGE.allowedLossYen.max;
export const LOSS_RAIL_LABEL = '許容損失';
export const LOSS_RAIL_NONE = 'なし';
export const LOSS_RAIL_WAIT = '計算中…';
export const LOSS_RAIL_NO_LOSS = 'マップの範囲に損失なし';

export interface LossRailSpec {
  /** 右端の値（円。無効なら 0） */
  max: number;
  /** 刻み（円） */
  step: number;
  disabled: boolean;
  /** 無効の理由（computing = マップがまだ無い、noLoss = マップの範囲に損失が無く未設定） */
  reason: 'computing' | 'noLoss' | null;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);
const snap = (v: number, step: number) => Number((Math.round(v / step) * step).toFixed(6));

/** 刻み: r/100 を 1・2・5 × 10ⁿ に切り上げ（下限 LOSS_RAIL_MIN_STEP） */
export function lossRailStep(r: number): number {
  if (!(Number.isFinite(r) && r > 0)) return LOSS_RAIL_MIN_STEP;
  const raw = r / LOSS_RAIL_DIVS;
  const p = 10 ** Math.floor(Math.log10(raw));
  let step = 10 * p;
  for (const m of [1, 2, 5]) {
    if (m * p >= raw * (1 - 1e-12)) {
      step = m * p;
      break;
    }
  }
  return Math.max(LOSS_RAIL_MIN_STEP, step);
}

/**
 * レールの範囲。worst = マップの最悪の損失（円。holdMapWorstLoss。マップが無ければ null）、allowed = 今の設定（null = なし）
 */
export function lossRailSpec(worst: number | null, allowed: number | null): LossRailSpec {
  const a = allowed !== null && Number.isFinite(allowed) && allowed > 0 ? allowed : 0;
  const w = worst !== null && Number.isFinite(worst) && worst > 0 ? worst : 0;
  const base = Math.max(w, a);
  const step = lossRailStep(base);
  // 計算中でも設定があれば max は設定の切り上げ（aria-valuenow ≤ aria-valuemax を保つ）
  const max = base > 0 ? Math.min(Math.ceil(base / step - 1e-9) * step, LOSS_RAIL_MAX_YEN) : 0;
  if (worst === null) return { max, step, disabled: true, reason: 'computing' };
  if (!(base > 0)) return { max: 0, step: LOSS_RAIL_MIN_STEP, disabled: true, reason: 'noLoss' };
  return { max, step, disabled: false, reason: null };
}

/** 値 → 横の画素（0 → 左端、max → 右端。範囲外は端で止める。無効は左端） */
export function lossRailX(v: number, w: number, spec: LossRailSpec): number {
  const span = w - 2 * LOSS_RAIL_PAD;
  if (spec.disabled || !(spec.max > 0) || !(span > 0)) return LOSS_RAIL_PAD;
  return LOSS_RAIL_PAD + (clamp(Number.isFinite(v) ? v : 0, 0, spec.max) / spec.max) * span;
}

/** 横の画素 → 値（刻みの格子・0〜max。半刻み未満は 0 = なし。無効・幅なしは 0） */
export function lossRailValue(x: number, w: number, spec: LossRailSpec): number {
  const span = w - 2 * LOSS_RAIL_PAD;
  if (spec.disabled || !(spec.max > 0) || !(span > 0) || !Number.isFinite(x)) return 0;
  const raw = ((x - LOSS_RAIL_PAD) / span) * spec.max;
  return clamp(snap(raw, spec.step), 0, spec.max);
}

/** キー（stepSlider と同じ規則）。動かないキー・無効は null */
export function lossRailKey(
  spec: LossRailSpec,
  value: number,
  key: string,
  shift: boolean,
): number | null {
  if (spec.disabled) return null;
  const cur = Number.isFinite(value) ? clamp(value, 0, spec.max) : 0;
  const move = (n: number) => clamp(snap(cur + n * spec.step, spec.step), 0, spec.max);
  switch (key) {
    case 'ArrowLeft':
    case 'ArrowDown':
      return move(shift ? -BIG_STEP : -1);
    case 'ArrowRight':
    case 'ArrowUp':
      return move(shift ? BIG_STEP : 1);
    case 'PageDown':
      return move(-BIG_STEP);
    case 'PageUp':
      return move(BIG_STEP);
    case 'Home':
      return 0;
    case 'End':
      return spec.max;
    default:
      return null;
  }
}

/** 吹き出し・右端の文字（なし / 金額 + 単位。指標の金額の単位） */
export function lossRailText(v: number | null, unit: AmountUnit): string {
  if (v === null || !(v > 0)) return LOSS_RAIL_NONE;
  return `${fmtAmount(v, unit)}${AMOUNT_UNIT_LABEL[unit]}`;
}

/** 無効のときの吹き出しの文（無効でなければ null） */
export function lossRailDisabledText(spec: LossRailSpec): string | null {
  if (spec.reason === 'computing') return LOSS_RAIL_WAIT;
  if (spec.reason === 'noLoss') return LOSS_RAIL_NO_LOSS;
  return null;
}

/** 読み上げの文（円の全桁。値があれば無効でも値） */
export function lossRailAria(v: number | null, spec: LossRailSpec): string {
  if (v !== null && v > 0) return `${LOSS_RAIL_LABEL} ${fmtNum(v, 0)} 円`;
  return `${LOSS_RAIL_LABEL} ${lossRailDisabledText(spec) ?? LOSS_RAIL_NONE}`;
}

/** タッチのダブルタップの間（ms。IV レールと同じ） */
export const LOSS_RAIL_DOUBLE_TAP_MS = 300;
/** タッチのダブルタップの 2 回のタップの位置の差の上限（px。指の的の大きさ程度。再レビュー R2-2） */
export const LOSS_RAIL_DOUBLE_TAP_PX = 24;

/**
 * ダブルタップか（#400 レビュー B-1・R2-2）: 押した時刻 downT が、前に「タップとして離した」時刻 lastTapUp（無ければ 0）から
 * 300ms 以内のタッチで、押した位置 x が前のタップの位置 lastTapX から 24px 以内（離れた所の 2 回目は置き直し）。判定は押したときに控え、動かさずに離したときにだけ効かせる（縦のスワイプ = pointercancel・
 * ドラッグでは外さない）。lastTapUp はタップとして離したときだけ書き、ドラッグ・cancel で 0 にする
 */
export function lossRailDoubleTap(
  lastTapUp: number,
  downT: number,
  pointerType: string,
  lastTapX: number,
  x: number,
): boolean {
  return (
    pointerType !== 'mouse' &&
    Number.isFinite(lastTapX) &&
    Number.isFinite(x) &&
    Math.abs(x - lastTapX) <= LOSS_RAIL_DOUBLE_TAP_PX &&
    lastTapUp > 0 &&
    Number.isFinite(downT) &&
    downT - lastTapUp >= 0 &&
    downT - lastTapUp < LOSS_RAIL_DOUBLE_TAP_MS
  );
}

/** 押した位置から 6px 以上動いたらドラッグ */
export function lossRailIsDrag(x0: number, x: number): boolean {
  return Math.abs(x - x0) >= LOSS_RAIL_MOVE_PX;
}

/** 吹き出しの文字（11px）と幅の見積もり（10px の labelWidth）の比（IV レールと同じ） */
const BUBBLE_FONT_RATIO = 1.1;
const BUBBLE_PAD = 8;
/** 右端の値と吹き出しの間の最小の隙間（px） */
const MAX_GAP = 6;

/**
 * 吹き出し（つまみの下の行）と右端の値の配置: 吹き出しは中心 = つまみ、窓の端で止める。右端の値（text-anchor end・
 * x = w）は吹き出しと重なれば出さない
 */
export function lossRailLayout(
  kx: number,
  text: string,
  maxText: string,
  w: number,
): { bubble: { x: number; x0: number; x1: number }; showMax: boolean } {
  const bw = labelWidth(text) * BUBBLE_FONT_RATIO + BUBBLE_PAD;
  const x = clamp(kx, bw / 2, Math.max(bw / 2, w - bw / 2));
  const x0 = x - bw / 2;
  const x1 = x + bw / 2;
  const mw = labelWidth(maxText);
  return { bubble: { x, x0, x1 }, showMax: x1 + MAX_GAP <= w - mw };
}
