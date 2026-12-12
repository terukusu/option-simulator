/**
 * 板が無いときの市場（#411。data/manualMarket.ts）。価格は架空の値（F 38,000 など）。
 * 逆算の性質テストは種つき乱数（tests/support/synthChain.ts の rng）で 200 ケース。
 */
import { describe, expect, it } from 'vitest';
import {
  axisOrigin,
  BOARD_IV_ERROR_TEXT,
  buildMarketContext,
  DEFAULT_RATE,
  MANUAL_ENTRY_ERROR_TEXT,
  MANUAL_IV_ERROR_TEXT,
  type ManualOptionLegInput,
  manualFutureContract,
  manualIvCheck,
  manualMarketChain,
  manualOptionLeg,
} from '../../data';
import {
  black76Price,
  DAY_MS,
  DEFAULT_SETTINGS,
  evaluatePosition,
  jstInstant,
  monthlyExpiry,
  prepareLeg,
  ZERO_SCENARIO,
} from '../../model';
import { rng } from '../support/synthChain';

const HOLIDAYS: string[] = [];
const F = 38_000;

const input = (o: Partial<ManualOptionLegInput> = {}): ManualOptionLegInput => ({
  product: 'op_large',
  expiry: '2027-03',
  type: 'put',
  k: 36_000,
  side: 'sell',
  qty: 1,
  entry: 150,
  ...o,
});

describe('manualMarketChain', () => {
  it('板なしの市場: 限月 0 本・先物の価格 = F・評価時刻 = 入れた時刻・先物の限月 = 評価時刻の後の最初の四半期限月', () => {
    const evalTime = jstInstant('2026-12-12', 10, 30);
    const c = manualMarketChain({ forward: F, evalTime }, HOLIDAYS);
    expect(c.months).toHaveLength(0);
    expect(c.future.price).toBe(F);
    expect(c.evalTime).toBe(evalTime);
    expect(c.snapshotAt).toBe(evalTime);
    expect(c.snapshotAtText).toBe('2026-12-12T10:30:00+09:00');
    expect(c.r).toBe(DEFAULT_RATE);
    expect(c.json.months).toEqual([]);
    expect(c.json.future.price).toBe(F);
    // 2026-12 の SQ（12/11）は過ぎている → 2027-03
    expect(c.future.id).toBe('2027-03');
    expect(c.future.sqTime).toBe(monthlyExpiry(2027, 3, HOLIDAYS).sqTime);
    expect(c.future.sqTime).toBeGreaterThan(evalTime);
    // 前の四半期の SQ は評価時刻以前
    expect(monthlyExpiry(2026, 12, HOLIDAYS).sqTime).toBeLessThanOrEqual(evalTime);
    expect(axisOrigin(c, 'A')).toBe(F);
    expect(axisOrigin(c, 'B')).toBe(F);
  });

  it('四半期の境: SQ の 1 ms 前 → その四半期、ちょうど・後 → 次の四半期。四半期でない月の途中 → 次の四半期', () => {
    const sq = monthlyExpiry(2027, 3, HOLIDAYS).sqTime;
    expect(manualFutureContract(sq - 1, HOLIDAYS).id).toBe('2027-03');
    expect(manualFutureContract(sq, HOLIDAYS).id).toBe('2027-06');
    expect(manualFutureContract(sq + 1, HOLIDAYS).id).toBe('2027-06');
    expect(manualFutureContract(jstInstant('2027-01-20', 12, 0), HOLIDAYS).id).toBe('2027-03');
    expect(manualFutureContract(jstInstant('2027-11-01', 12, 0), HOLIDAYS).id).toBe('2027-12');
    // 休業日で SQ がずれても同じ規則（SQ の時刻で決める）
    const sq9 = monthlyExpiry(2027, 9, HOLIDAYS).sqTime;
    expect(manualFutureContract(sq9 - 1, HOLIDAYS).id).toBe('2027-09');
  });

  it('同じ入力で同じ値（純粋）・評価時刻が数でなければ投げる', () => {
    const m = { forward: F, evalTime: jstInstant('2027-02-01', 9, 0) };
    expect(manualMarketChain(m, HOLIDAYS)).toEqual(manualMarketChain(m, HOLIDAYS));
    expect(() => manualFutureContract(Number.NaN, HOLIDAYS)).toThrow();
  });
});

describe('manualOptionLeg（IV 任意）', () => {
  it('IV を省くと足は iv キーを持たない・渡せば今と同じ検証', () => {
    const c = manualMarketChain({ forward: F, evalTime: jstInstant('2026-12-12', 10, 30) }, []);
    const b = manualOptionLeg(c, input());
    expect('iv' in b.leg).toBe(false);
    expect(b.marks).toEqual(['no_board', 'forward_from_future']);
    expect(b.market.forward).toBe(F);
    expect(manualOptionLeg(c, input({ iv: 0.2 })).leg.iv).toBe(0.2);
    expect(() => manualOptionLeg(c, input({ iv: 0 }))).toThrow('IV は正の数（小数）');
  });
});

describe('manualIvCheck', () => {
  it('IV 空欄の手入力の OP: 逆算の IV で理論価格 = 建値（相対誤差 1e-8 以内）。種つきの 200 ケース（K/F 0.7〜1.3・残存 1〜120 日・IV 5〜80%）', () => {
    // 生成の規則: 限月 2027-03 の SQ − 残存日数を評価時刻にし、建値 = Black-76 の価格（丸めない）。時間価値
    // （建値 − 割引本源的価値）が 1 円未満の組は逆算の精度が決まらないので飛ばして 200 件集める
    const r = rng(411);
    const sqTime = monthlyExpiry(2027, 3, HOLIDAYS).sqTime;
    let n = 0;
    let tries = 0;
    while (n < 200 && tries < 5000) {
      tries++;
      const ratio = 0.7 + 0.6 * r();
      const days = 1 + 119 * r();
      const sigma = 0.05 + 0.75 * r();
      const type = r() < 0.5 ? 'put' : 'call';
      const k = Math.round(F * ratio);
      const evalTime = sqTime - days * DAY_MS;
      const T = (days * DAY_MS) / (365 * DAY_MS);
      const entry = black76Price(type, F, k, T, sigma, DEFAULT_RATE);
      const intrinsic = Math.exp(-DEFAULT_RATE * T) * Math.max(type === 'call' ? F - k : k - F, 0);
      if (entry - intrinsic < 1) continue;
      const c = manualMarketChain({ forward: F, evalTime }, HOLIDAYS);
      const built = manualOptionLeg(c, input({ type, k, entry }), HOLIDAYS);
      const res = manualIvCheck(built, c.evalTime, c.r);
      if (!res.ok) throw new Error(`逆算できない: ${type} K ${k} 残存 ${days} σ ${sigma}`);
      expect(res.source).toBe('entry');
      expect(res.sqTime).toBe(sqTime);
      expect(res.days).toBeCloseTo(days, 9);
      const theo = black76Price(type, F, k, T, res.iv, DEFAULT_RATE);
      expect(Math.abs(theo - entry) / entry).toBeLessThanOrEqual(1e-8);
      // model/ の prepareLeg のアンカー IV と同じ（評価のたびに同じ値を逆算する）
      const ctx = buildMarketContext(c, {
        extraOptions: { [built.leg.expiry]: built.market },
      });
      const p = prepareLeg(built.leg, ctx);
      expect(p.option?.anchorSource).toBe('entry');
      expect(p.option?.anchor).toBe(res.iv);
      n++;
    }
    expect(n).toBe(200);
  });

  it('逆算できない建値（割引本源的価値以下・上限以上・評価時刻が SQ 以降・F なし）はエラーで、理由ごとの文言', () => {
    const sqTime = monthlyExpiry(2027, 3, HOLIDAYS).sqTime;
    const evalTime = sqTime - 30 * DAY_MS;
    const c = manualMarketChain({ forward: F, evalTime }, HOLIDAYS);
    const check = (o: Partial<ManualOptionLegInput>, at = evalTime) =>
      manualIvCheck(manualOptionLeg(c, input(o), HOLIDAYS), at, c.r);
    // 深い ITM の put（K 46,000）の建値 5 = 割引本源的価値以下
    expect(check({ k: 46_000, entry: 5 })).toEqual({
      ok: false,
      reason: 'below_intrinsic',
      message: MANUAL_IV_ERROR_TEXT.below_intrinsic,
    });
    // call の建値 ≥ F の割引値（上限）
    expect(check({ type: 'call', k: 36_000, entry: 38_000 })).toEqual({
      ok: false,
      reason: 'above_upper',
      message: MANUAL_IV_ERROR_TEXT.above_upper,
    });
    // 評価時刻が SQ（9:00）ちょうど・以降
    for (const at of [sqTime, sqTime + DAY_MS]) {
      expect(check({}, at)).toEqual({
        ok: false,
        reason: 'expired',
        message: MANUAL_IV_ERROR_TEXT.expired,
      });
    }
    // F なし（板が無く F も入れていない Chain = 先物の価格なし）
    const noF = { ...c, future: { ...c.future, price: null } };
    const built = manualOptionLeg(noF, input(), HOLIDAYS);
    expect(Number.isNaN(built.market.forward)).toBe(true);
    expect(manualIvCheck(built, evalTime, c.r)).toEqual({
      ok: false,
      reason: 'invalid',
      message: MANUAL_IV_ERROR_TEXT.invalid,
    });
    // 文言は 4 種とも違う
    expect(new Set(Object.values(MANUAL_IV_ERROR_TEXT)).size).toBe(4);
  });

  it('板がある経路（checkEntry = false）の逆算の失敗は、その画面で直せる手だけの文（評価時刻・F を直すとは書かない）', () => {
    const sqTime = monthlyExpiry(2027, 3, HOLIDAYS).sqTime;
    const evalTime = sqTime - 30 * DAY_MS;
    const c = manualMarketChain({ forward: F, evalTime }, HOLIDAYS);
    const check = (o: Partial<ManualOptionLegInput>, at = evalTime) =>
      manualIvCheck(manualOptionLeg(c, input(o), HOLIDAYS), at, c.r, undefined, false);
    expect(check({ k: 46_000, entry: 5 })).toMatchObject({
      reason: 'below_intrinsic',
      message: BOARD_IV_ERROR_TEXT.below_intrinsic,
    });
    expect(check({}, sqTime)).toMatchObject({
      reason: 'expired',
      message: BOARD_IV_ERROR_TEXT.expired,
    });
    const noF = { ...c, future: { ...c.future, price: null } };
    expect(
      manualIvCheck(manualOptionLeg(noF, input(), HOLIDAYS), evalTime, c.r, undefined, false),
    ).toMatchObject({ reason: 'invalid', message: BOARD_IV_ERROR_TEXT.invalid });
    for (const text of Object.values(BOARD_IV_ERROR_TEXT)) {
      expect(text).not.toMatch(/評価時刻を直す|F を入れる/);
    }
    expect(new Set(Object.values(BOARD_IV_ERROR_TEXT)).size).toBe(4);
  });

  it('IV を入れた足: 範囲内の建値は入れた IV、割引本源的価値より小さい・上限以上はエラー（IV 1%・建値 5 の深い ITM の put）', () => {
    const sqTime = monthlyExpiry(2027, 3, HOLIDAYS).sqTime;
    const evalTime = sqTime - 30 * DAY_MS;
    const c = manualMarketChain({ forward: F, evalTime }, HOLIDAYS);
    const check = (o: Partial<ManualOptionLegInput>, at = evalTime) =>
      manualIvCheck(manualOptionLeg(c, input(o), HOLIDAYS), at, c.r);
    expect(check({ iv: 0.2 })).toMatchObject({ ok: true, iv: 0.2, source: 'manual' });
    expect(check({ k: 46_000, entry: 5, iv: 0.01 })).toEqual({
      ok: false,
      reason: 'below_intrinsic',
      message: MANUAL_ENTRY_ERROR_TEXT.below_intrinsic,
    });
    expect(check({ type: 'call', entry: 40_000, iv: 0.2 })).toEqual({
      ok: false,
      reason: 'above_upper',
      message: MANUAL_ENTRY_ERROR_TEXT.above_upper,
    });
    // SQ 以降・F なしは今どおり受ける（評価は満期の値・建値のまま）
    expect(check({ k: 46_000, entry: 5, iv: 0.01 }, sqTime)).toMatchObject({ ok: true });
  });

  it('SQ 日 9:00 ちょうど・取引最終日 15:45 の評価時刻で NaN・Infinity を出さない', () => {
    const e = monthlyExpiry(2027, 3, HOLIDAYS);
    for (const evalTime of [e.sqTime, jstInstant(e.lastTradingDay, 15, 45)]) {
      const c = manualMarketChain({ forward: F, evalTime }, HOLIDAYS);
      expect(Number.isFinite(c.future.sqTime)).toBe(true);
      expect(c.future.sqTime).toBeGreaterThan(evalTime);
      // その四半期（2027-03）と次の限月の足、IV 空欄と IV あり
      const legs = [
        manualOptionLeg(c, input(), HOLIDAYS),
        manualOptionLeg(c, input({ type: 'call', k: 40_000, iv: 0.18 }), HOLIDAYS),
        manualOptionLeg(c, input({ expiry: '2027-04', entry: 300 }), HOLIDAYS),
      ];
      const extraOptions = Object.fromEntries(legs.map((b) => [b.leg.expiry, b.market]));
      const ctx = buildMarketContext(c, { extraOptions });
      expect(Number.isFinite(ctx.x0)).toBe(true);
      const prepared = legs.map((b) => prepareLeg(b.leg, ctx, DEFAULT_SETTINGS));
      for (const p of prepared) {
        expect(Number.isFinite(p.T0)).toBe(true);
        expect(Number.isFinite(p.option?.anchor ?? Number.NaN)).toBe(true);
        expect(Number.isFinite(p.option?.mismatch ?? Number.NaN)).toBe(true);
      }
      for (const dX of [-2000, 0, 2000]) {
        const ev = evaluatePosition(prepared, { ...ZERO_SCENARIO, dX }, ctx, DEFAULT_SETTINGS);
        expect(Number.isFinite(ev.pnl)).toBe(true);
        for (const v of Object.values(ev.total)) expect(Number.isFinite(v)).toBe(true);
      }
      for (const b of legs) {
        const res = manualIvCheck(b, c.evalTime, c.r);
        if (res.ok) {
          expect(Number.isFinite(res.iv)).toBe(true);
          expect(Number.isFinite(res.days)).toBe(true);
        } else expect(res.message.length).toBeGreaterThan(0);
      }
    }
  });
});
