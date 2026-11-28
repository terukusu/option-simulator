/**
 * 到達確率の行（#399。純関数）。設計 docs/design.md 5.16。
 *
 * 十字線の値（pnlCrosshair）とシナリオ点の数値（readoutModel → BigReadout の 2 段目）に、その価格に d 日以内に触れる
 * 確率と d 日後に外にいる確率を `3 日以内に触れる 8% · 3 日後に外 4%` の 1 行で出す。d = 0 は出さない。
 * 価格が X₀ と同じなら `3 日以内に触れる 100%`（外の側が無い）。値は model/ の touchAt（σ は B の位置のスマイルの IV、
 * 板が見込むリスク中立の値で、シナリオの Δσ・Δs・β は入れない）。
 */

import type { AtmBasis } from '../../model';
import { type TouchMonth, touchAt } from '../../model';
import type { PnlBase } from './pnlChart';

/** 到達確率の σ を取る板の限月（ATM の IV は 5.9 の ATM の行使価格での σ_smile。aiTools と同じ定義）。 */
export function touchMonthsOf(
  chain: {
    months: ReadonlyArray<{
      sqTime: number;
      F: number;
      smile: { smile: TouchMonth['smile'] } | null;
      atm: Record<AtmBasis, { pick: { k: number } | null }>;
    }>;
  } | null,
  basis: AtmBasis,
): TouchMonth[] {
  if (!chain) return [];
  return chain.months.map((m) => {
    const smile = m.smile?.smile ?? null;
    const k = m.atm[basis].pick?.k;
    const atm =
      smile && k !== undefined && Number.isFinite(m.F) && m.F > 0
        ? smile.sigma(Math.log(k / m.F))
        : Number.NaN;
    return {
      sqTime: m.sqTime,
      forward: m.F,
      smile,
      atmIv: Number.isFinite(atm) && atm > 0 ? atm : null,
    };
  });
}

/** 確率の % 表記: 整数。0 < p で 0 に丸まれば `<1%`、p < 1 で 100 に丸まれば `>99%`。 */
export function touchPct(p: number): string {
  const n = Math.round(p * 100);
  if (n <= 0) return p > 0 ? '<1%' : '0%';
  if (n >= 100) return p < 1 ? '>99%' : '100%';
  return `${n}%`;
}

/** d の表記（読み取りの d と同じ。小数 2 桁まで、末尾の 0 なし） */
export function touchDays(days: number): string {
  return String(Math.round(days * 100) / 100);
}

/** 行の文の 2 つの部分（触れる・外）。end = null（価格 = X₀）は触れるだけの 1 つ。 */
export function touchParts(days: number, p: { touch: number; end: number | null }): string[] {
  const d = touchDays(days);
  const head = `${d} 日以内に触れる ${touchPct(p.touch)}`;
  return p.end === null ? [head] : [head, `${d} 日後に外 ${touchPct(p.end)}`];
}

/** 行の文（部分を ` · ` でつなぐ）。 */
export function touchText(days: number, p: { touch: number; end: number | null }): string {
  return touchParts(days, p).join(' · ');
}

/**
 * 横軸の価格 x の到達確率の行。d ≤ 0・非有限、base が無い、限月が無い、touchAt が求まらない（2 限月の SQ を越える・
 * σ が無い・価格 ≤ 0 など）なら null（行を出さない）。
 */
export function touchLine(
  base: PnlBase | null,
  months: readonly TouchMonth[] | undefined,
  days: number,
  x: number,
): string | null {
  return touchLineParts(base, months, days, x)?.join(' · ') ?? null;
}

/** touchLine の部分（十字線の値が狭い描画域で 2 行に割るとき）。 */
export function touchLineParts(
  base: PnlBase | null,
  months: readonly TouchMonth[] | undefined,
  days: number,
  x: number,
): string[] | null {
  if (!base || !months || months.length === 0) return null;
  if (!(Number.isFinite(days) && days > 0)) return null;
  const r = touchAt({
    x0: base.ctx.x0,
    barrier: x,
    evalTime: base.ctx.evalTime,
    days,
    months,
    basisMode: base.settings.basisMode,
    tMin: base.settings.tMin,
  });
  return r.ok ? touchParts(days, r) : null;
}
