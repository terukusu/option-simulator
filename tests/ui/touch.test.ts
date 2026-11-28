import { describe, expect, it } from 'vitest';
import { preparePosition, SQ_TOLERANCE_MS, type TouchMonth, touchAt } from '../../model';
import { daysToExpire, type PnlBase, pnlDomains } from '../../ui/view/pnlChart';
import { touchLine, touchMonthsOf, touchPct, touchText } from '../../ui/view/touch';
import { M1, M2, makeMarket, touchMonthsOfMarket } from '../support/market';
import { PERF_LEGS } from '../support/perfPosition';

/** #399: 到達確率の行の文と限月（純関数）。合成の板・架空の値。 */

const market = makeMarket();
const { ctx, rows } = market;
const board = {
  months: [
    { F: M1.F, rows: rows[M1.id] ?? [] },
    { F: M2.F, rows: rows[M2.id] ?? [] },
  ],
};
const base = pnlDomains(board, preparePosition(PERF_LEGS.slice(0, 4), ctx), ctx) as PnlBase;
if (!base) throw new Error('損益グラフの基礎が作れない');
const months = touchMonthsOfMarket(market);

describe('% の表記', () => {
  it('整数の %。0 < p で 0 に丸まれば <1%、p < 1 で 100 に丸まれば >99%', () => {
    expect(touchPct(0)).toBe('0%');
    expect(touchPct(1e-9)).toBe('<1%');
    expect(touchPct(0.0049)).toBe('<1%');
    expect(touchPct(0.005)).toBe('1%');
    expect(touchPct(0.0814)).toBe('8%');
    expect(touchPct(0.994)).toBe('99%');
    expect(touchPct(0.996)).toBe('>99%');
    expect(touchPct(1)).toBe('100%');
  });
});

describe('行の文', () => {
  it('`d 日以内に触れる N% · d 日後に外 M%`、X₀ と同じ価格は触れるだけ', () => {
    expect(touchText(3, { touch: 0.0814, end: 0.04 })).toBe('3 日以内に触れる 8% · 3 日後に外 4%');
    expect(touchText(1.5, { touch: 0.31, end: 0.18 })).toBe(
      '1.5 日以内に触れる 31% · 1.5 日後に外 18%',
    );
    expect(touchText(2.345, { touch: 1, end: null })).toBe('2.35 日以内に触れる 100%');
  });
});

describe('板の限月（touchMonthsOf）', () => {
  it('SQ・F・スマイル・ATM の行使価格の σ_smile。スマイルか ATM が無ければ atmIv = null', () => {
    const smile = ctx.options[M1.id]?.smile ?? null;
    const chain = {
      months: [
        {
          sqTime: 1,
          F: M1.F,
          smile: smile ? { smile } : null,
          atm: { A: { pick: { k: 67_750 } }, B: { pick: { k: 67_875 } } },
        },
        { sqTime: 2, F: M2.F, smile: null, atm: { A: { pick: null }, B: { pick: null } } },
      ],
    };
    const out = touchMonthsOf(chain, 'B');
    expect(out).toHaveLength(2);
    expect(out[0]).toMatchObject({ sqTime: 1, forward: M1.F, smile });
    expect(out[0]?.atmIv).toBeCloseTo(smile?.sigma(Math.log(67_875 / M1.F)) as number, 15);
    expect(touchMonthsOf(chain, 'A')[0]?.atmIv).toBeCloseTo(
      smile?.sigma(Math.log(67_750 / M1.F)) as number,
      15,
    );
    expect(out[1]).toEqual({ sqTime: 2, forward: M2.F, smile: null, atmIv: null });
    expect(touchMonthsOf(null, 'B')).toEqual([]);
  });
});

describe('touchLine', () => {
  it('d > 0 で touchAt の値の文。d = 0・負・NaN、限月なし、base なしは null', () => {
    const x = base.ctx.x0 * 0.97;
    const r = touchAt({
      x0: base.ctx.x0,
      barrier: x,
      evalTime: base.ctx.evalTime,
      days: 3,
      months,
      basisMode: base.settings.basisMode,
    });
    if (!r.ok) throw new Error('求まらない');
    expect(touchLine(base, months, 3, x)).toBe(touchText(3, r));
    expect(touchLine(base, months, 3, x)).toMatch(/^3 日以内に触れる \d+% · 3 日後に外 \d+%$/);
    for (const d of [0, -1, Number.NaN]) expect(touchLine(base, months, d, x)).toBeNull();
    expect(touchLine(base, [], 3, x)).toBeNull();
    expect(touchLine(base, undefined, 3, x)).toBeNull();
    expect(touchLine(null, months, 3, x)).toBeNull();
  });

  it('2 限月の SQ を越える d は null（beyond_expiry）、X₀ は 100%', () => {
    expect(touchLine(base, months, M2.days + 1, base.ctx.x0 * 0.9)).toBeNull();
    expect(touchLine(base, months, 3, base.ctx.x0)).toBe('3 日以内に触れる 100%');
  });

  it('指定日の上限ちょうど（daysToExpire）の d はその限月のまま。SQ との比較は 1 ms の許容（SQ_TOLERANCE_MS）', () => {
    const at = (evalTime: number, days: number, sqs: number[]) =>
      touchAt({
        x0: base.ctx.x0,
        barrier: base.ctx.x0 * 0.95,
        evalTime,
        days,
        months: sqs.map((sqTime, k) => ({ ...(months[k] as TouchMonth), sqTime })),
        basisMode: 'yen',
      });
    const DAY = 86_400_000;
    // 評価時刻と SQ の組を変えて daysToExpire（T0×365 を ulp ずつ上げた値。終わりは SQ 以上）を d にする
    for (let i = 0; i < 500; i++) {
      const evalTime = ctx.evalTime + i * 61_123.7;
      const sq1 = evalTime + (3 + (i % 37) * 0.731) * DAY + (i * 7.3) / 1000;
      const days = daysToExpire((sq1 - evalTime) / (365 * DAY));
      expect(evalTime + days * DAY - sq1).toBeLessThan(SQ_TOLERANCE_MS);
      expect(at(evalTime, days, [sq1, sq1 + 30 * DAY])).toMatchObject({ ok: true, month: 0 });
      expect(at(evalTime, days, [sq1]).ok).toBe(true);
    }
    // 許容の端: 終わりが SQ の 0.5 ms 後は同じ限月、2 ms 後は次の限月（無ければ beyond_expiry）
    const e = ctx.evalTime;
    const sq = e + 10 * DAY;
    expect(at(e, (10 * DAY + 0.5) / DAY, [sq, sq + 30 * DAY])).toMatchObject({
      ok: true,
      month: 0,
    });
    expect(at(e, (10 * DAY + 2) / DAY, [sq, sq + 30 * DAY])).toMatchObject({ ok: true, month: 1 });
    expect(at(e, (10 * DAY + 2) / DAY, [sq])).toEqual({ ok: false, reason: 'beyond_expiry' });
  });
});
