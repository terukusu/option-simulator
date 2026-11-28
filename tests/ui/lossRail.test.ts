/**
 * 追証マップの許容損失のレール（#400。ui/view/lossRail.ts）。値は架空。
 */

import { describe, expect, it } from 'vitest';
import {
  LOSS_RAIL_DOUBLE_TAP_MS,
  LOSS_RAIL_DOUBLE_TAP_PX,
  LOSS_RAIL_MAX_YEN,
  LOSS_RAIL_MIN_STEP,
  LOSS_RAIL_MOVE_PX,
  LOSS_RAIL_NO_LOSS,
  LOSS_RAIL_PAD,
  LOSS_RAIL_WAIT,
  lossRailAria,
  lossRailDoubleTap,
  lossRailIsDrag,
  lossRailKey,
  lossRailLayout,
  lossRailSpec,
  lossRailStep,
  lossRailText,
  lossRailValue,
  lossRailX,
} from '../../ui/view/lossRail';

describe('許容損失のレール（#400）', () => {
  it('刻みは R/100 を 1・2・5 × 10ⁿ に切り上げ下限 1,000 円', () => {
    expect(lossRailStep(3_456_000)).toBe(50_000);
    expect(lossRailStep(1_000_000)).toBe(10_000);
    expect(lossRailStep(1_500_000)).toBe(20_000);
    expect(lossRailStep(2_100_000)).toBe(50_000);
    expect(lossRailStep(6_000_000)).toBe(100_000);
    expect(lossRailStep(50_000)).toBe(LOSS_RAIL_MIN_STEP);
    expect(lossRailStep(0)).toBe(LOSS_RAIL_MIN_STEP);
    expect(lossRailStep(Number.NaN)).toBe(LOSS_RAIL_MIN_STEP);
    expect(lossRailStep(-5)).toBe(LOSS_RAIL_MIN_STEP);
  });

  it('範囲 R は最悪の損失と設定の大きい方を刻みの倍数に切り上げる', () => {
    expect(lossRailSpec(3_456_000, null)).toEqual({
      max: 3_500_000,
      step: 50_000,
      disabled: false,
      reason: null,
    });
    // 設定がマップの最悪の損失より大きければ設定まで（つまみがレールの上にある）
    expect(lossRailSpec(1_000_000, 5_000_000)).toMatchObject({ max: 5_000_000, step: 50_000 });
    // 設定が小さければ最悪の損失
    expect(lossRailSpec(3_456_000, 300_000).max).toBe(3_500_000);
    // ちょうど刻みの倍数なら切り上げない
    expect(lossRailSpec(2_000_000, null).max).toBe(2_000_000);
    // 上限で止める
    expect(lossRailSpec(5e12, null).max).toBe(LOSS_RAIL_MAX_YEN);
    // 最悪の損失 0 でも設定があれば設定まで動かせる
    expect(lossRailSpec(0, 300_000)).toMatchObject({ max: 300_000, disabled: false });
  });

  it('最悪の損失 0 かつ未設定・マップなしは無効', () => {
    expect(lossRailSpec(0, null)).toMatchObject({ disabled: true, reason: 'noLoss', max: 0 });
    expect(lossRailSpec(Number.NaN, null)).toMatchObject({ disabled: true, reason: 'noLoss' });
    expect(lossRailSpec(null, null)).toMatchObject({ disabled: true, reason: 'computing' });
    expect(lossRailSpec(null, null)).toMatchObject({ max: 0 });
    // 計算中でも設定があれば max は設定の切り上げ（aria-valuenow ≤ aria-valuemax。レビュー N-1）
    expect(lossRailSpec(null, 300_000)).toMatchObject({
      disabled: true,
      reason: 'computing',
      max: 300_000,
    });
    expect(lossRailSpec(null, 333_333).max).toBeGreaterThanOrEqual(333_333);
  });

  const spec = lossRailSpec(3_456_000, null); // 0〜3,500,000・刻み 50,000
  const W = 2 * LOSS_RAIL_PAD + 700; // トラック 700px = 5,000 円 / px

  it('値 → 位置は 0 が左端・R が右端', () => {
    expect(lossRailX(0, W, spec)).toBe(LOSS_RAIL_PAD);
    expect(lossRailX(3_500_000, W, spec)).toBe(W - LOSS_RAIL_PAD);
    expect(lossRailX(1_750_000, W, spec)).toBe(LOSS_RAIL_PAD + 350);
    // 範囲外・非有限は端
    expect(lossRailX(9e9, W, spec)).toBe(W - LOSS_RAIL_PAD);
    expect(lossRailX(-1, W, spec)).toBe(LOSS_RAIL_PAD);
    expect(lossRailX(Number.NaN, W, spec)).toBe(LOSS_RAIL_PAD);
    // 無効は左端
    expect(lossRailX(300_000, W, lossRailSpec(0, null))).toBe(LOSS_RAIL_PAD);
  });

  it('位置 → 値は刻みの格子で 0〜R に止め、半刻み未満は 0（なし）', () => {
    expect(lossRailValue(LOSS_RAIL_PAD + 60, W, spec)).toBe(300_000);
    // 61px = 305,000 → 300,000、65px = 325,000 → 350,000（四捨五入）
    expect(lossRailValue(LOSS_RAIL_PAD + 61, W, spec)).toBe(300_000);
    expect(lossRailValue(LOSS_RAIL_PAD + 65, W, spec)).toBe(350_000);
    // 半刻み（25,000 円 = 5px）未満は 0
    expect(lossRailValue(LOSS_RAIL_PAD + 4, W, spec)).toBe(0);
    expect(lossRailValue(LOSS_RAIL_PAD + 5, W, spec)).toBe(50_000);
    // 端の外は端
    expect(lossRailValue(-100, W, spec)).toBe(0);
    expect(lossRailValue(W + 100, W, spec)).toBe(3_500_000);
    expect(lossRailValue(Number.NaN, W, spec)).toBe(0);
    // 無効・幅なしは 0
    expect(lossRailValue(LOSS_RAIL_PAD + 60, W, lossRailSpec(null, null))).toBe(0);
    expect(lossRailValue(10, 2 * LOSS_RAIL_PAD, spec)).toBe(0);
  });

  it('キー: 矢印 ±1 刻み・Shift と PageUp / PageDown ±10 刻み・Home なし・End R', () => {
    expect(lossRailKey(spec, 300_000, 'ArrowRight', false)).toBe(350_000);
    expect(lossRailKey(spec, 300_000, 'ArrowUp', false)).toBe(350_000);
    expect(lossRailKey(spec, 300_000, 'ArrowLeft', false)).toBe(250_000);
    expect(lossRailKey(spec, 300_000, 'ArrowDown', false)).toBe(250_000);
    expect(lossRailKey(spec, 300_000, 'ArrowRight', true)).toBe(800_000);
    expect(lossRailKey(spec, 300_000, 'PageUp', false)).toBe(800_000);
    expect(lossRailKey(spec, 300_000, 'PageDown', false)).toBe(0);
    expect(lossRailKey(spec, 300_000, 'Home', false)).toBe(0);
    expect(lossRailKey(spec, 300_000, 'End', false)).toBe(3_500_000);
    // なし（0）から → で置く・端で止める
    expect(lossRailKey(spec, 0, 'ArrowRight', false)).toBe(50_000);
    expect(lossRailKey(spec, 0, 'ArrowLeft', false)).toBe(0);
    expect(lossRailKey(spec, 3_500_000, 'ArrowRight', false)).toBe(3_500_000);
    // 刻みの倍数でない設定は格子へ
    expect(lossRailKey(spec, 333_333, 'ArrowRight', false)).toBe(400_000);
    // ほかのキー・無効は null
    expect(lossRailKey(spec, 300_000, 'a', false)).toBeNull();
    expect(lossRailKey(spec, 300_000, 'Enter', false)).toBeNull();
    expect(lossRailKey(lossRailSpec(0, null), 0, 'ArrowRight', false)).toBeNull();
  });

  it('読み上げの文と吹き出しの文（なし・円 / 千円）', () => {
    expect(lossRailText(0, 'yen')).toBe('なし');
    expect(lossRailText(null, 'thousand')).toBe('なし');
    expect(lossRailText(300_000, 'yen')).toBe('300,000円');
    expect(lossRailText(300_000, 'thousand')).toBe('300千円');
    expect(lossRailText(50_000, 'thousand')).toBe('50.0千円');
    expect(lossRailAria(0, spec)).toBe('許容損失 なし');
    expect(lossRailAria(300_000, spec)).toBe('許容損失 300,000 円');
    expect(lossRailAria(null, lossRailSpec(null, null))).toBe(`許容損失 ${LOSS_RAIL_WAIT}`);
    expect(lossRailAria(null, lossRailSpec(0, null))).toBe(`許容損失 ${LOSS_RAIL_NO_LOSS}`);
  });

  it('タップとドラッグの境は 6px', () => {
    expect(LOSS_RAIL_MOVE_PX).toBe(6);
    expect(lossRailIsDrag(100, 105.9)).toBe(false);
    expect(lossRailIsDrag(100, 94.1)).toBe(false);
    expect(lossRailIsDrag(100, 106)).toBe(true);
    expect(lossRailIsDrag(100, 94)).toBe(true);
  });

  it('ダブルタップはタップとして離した時刻から 300ms 以内・位置の差 24px 以内のタッチだけ（縦のスワイプ・マウスでは外さない）', () => {
    expect(LOSS_RAIL_DOUBLE_TAP_MS).toBe(300);
    expect(LOSS_RAIL_DOUBLE_TAP_PX).toBe(24);
    // タップとして離した 1,000ms・x 100 の後 250ms で同じ所を押す = ダブルタップ
    expect(lossRailDoubleTap(1_000, 1_250, 'touch', 100, 100)).toBe(true);
    expect(lossRailDoubleTap(1_000, 1_299, 'pen', 100, 124)).toBe(true);
    expect(lossRailDoubleTap(1_000, 1_300, 'touch', 100, 100)).toBe(false);
    // 離れた所の 2 回目は置き直し（外さない）
    expect(lossRailDoubleTap(1_000, 1_100, 'touch', 100, 125)).toBe(false);
    expect(lossRailDoubleTap(1_000, 1_100, 'touch', 100, 70)).toBe(false);
    // 前のタップが無い（0 = ドラッグ・縦のスワイプ（cancel）の後・位置が無い）は数えない
    expect(lossRailDoubleTap(0, 120, 'touch', 100, 100)).toBe(false);
    expect(lossRailDoubleTap(1_000, 1_100, 'touch', Number.NaN, 100)).toBe(false);
    // マウスは dblclick で扱う
    expect(lossRailDoubleTap(1_000, 1_100, 'mouse', 100, 100)).toBe(false);
    // 時刻が戻る・非有限は数えない
    expect(lossRailDoubleTap(1_000, 900, 'touch', 100, 100)).toBe(false);
    expect(lossRailDoubleTap(1_000, Number.NaN, 'touch', 100, 100)).toBe(false);
  });

  it('吹き出しは端で止め、右端の値は重なれば出さない', () => {
    const w = 300;
    const lay = lossRailLayout(LOSS_RAIL_PAD, 'なし', '3,500千円', w);
    // 左端でも箱が窓の中
    expect(lay.bubble.x0).toBeGreaterThanOrEqual(0);
    expect(lay.showMax).toBe(true);
    const right = lossRailLayout(w - LOSS_RAIL_PAD, '3,500千円', '3,500千円', w);
    expect(right.bubble.x1).toBeLessThanOrEqual(w);
    expect(right.showMax).toBe(false);
    // 箱の中心は x（端でなければ）
    const mid = lossRailLayout(150, '300千円', '3,500千円', w);
    expect((mid.bubble.x0 + mid.bubble.x1) / 2).toBeCloseTo(mid.bubble.x, 6);
    expect(mid.bubble.x).toBe(150);
  });
});
