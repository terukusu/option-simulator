import { describe, expect, it } from 'vitest';
import { preparePosition, type Scenario, theoreticalPnl, ZERO_SCENARIO } from '../../model';
import { amountUnit, fmtAmount, metricsModel } from '../../ui/view/metrics';
import {
  DEFAULT_PNL_Y,
  type PnlBase,
  pnlChartModel,
  pnlDomains,
  todayScenario,
} from '../../ui/view/pnlChart';
import { readoutModel } from '../../ui/view/readout';
import { scenarioMarks } from '../../ui/view/scenarioMarks';
import { bigReadout } from '../../ui/view/stage';
import { touchLine } from '../../ui/view/touch';
import { extremeBases, nonFinitePaths } from '../support/extremeScenarios';
import { M1, M2, makeMarket, touchMonthsOfMarket } from '../support/market';
import { PERF_LEGS } from '../support/perfPosition';

/** #52 AC-8・AC-9: 読み取りの帯（シナリオ点の値）の表示モデル。合成の板・架空の値。 */

const { ctx, rows } = makeMarket();
const board = {
  months: [
    { F: M1.F, rows: rows[M1.id] ?? [] },
    { F: M2.F, rows: rows[M2.id] ?? [] },
  ],
};
const base = pnlDomains(board, preparePosition(PERF_LEGS, ctx), ctx) as PnlBase;
if (!base) throw new Error('損益グラフの基礎が作れない');
const x0 = base.ctx.x0;

const scenarios: Scenario[] = [
  { ...ZERO_SCENARIO, days: 6, dX: -1_230, dSigma: 3, beta: 1 },
  { ...ZERO_SCENARIO, dX: 870 },
  { ...ZERO_SCENARIO, days: 999, dX: 2_000, skew: -1 },
];

describe('読み取りの帯（AC-9）', () => {
  it('X_s・ΔX（円・%）・d・指定日の損益・合計グリークが metricsModel と一致', () => {
    for (const sc of scenarios) {
      const metrics = metricsModel({ base, scenario: sc, unit: 'auto' });
      const r = readoutModel({ base, metrics, scenario: sc });
      expect(r.empty).toBe(false);
      expect(r.x).toBe(metrics.scenarioPoint.x);
      expect(r.x).toBeCloseTo(x0 + sc.dX, 9);
      expect(r.dX).toBeCloseTo(sc.dX, 9);
      expect(r.dXPct).toBe(metrics.scenarioPoint.dXPct);
      expect(r.days).toBe(metrics.days);
      expect(r.pnl.date).toBe(metrics.scenarioPoint.pnl);
      expect(r.greeks).toEqual(metrics.scenarioPoint.total);
      expect(r.unit).toBe(metrics.unit);
    }
  });

  it('満期・今日の損益が交点（AC-6）と一致', () => {
    for (const sc of scenarios) {
      const metrics = metricsModel({ base, scenario: sc, unit: 'auto' });
      const r = readoutModel({ base, metrics, scenario: sc });
      const xs = x0 + sc.dX;
      expect(r.pnl.expiry).toBe(base.expiry(xs));
      expect(r.pnl.today).toBe(
        theoreticalPnl(base.legs, xs, todayScenario(sc), base.ctx, base.settings),
      );
      const chart = pnlChartModel({
        base,
        scenario: sc,
        viewport: [xs - 3_000, xs + 3_000],
        pnlY: DEFAULT_PNL_Y,
        plotWidth: 400,
        plotHeight: 200,
      });
      const marks = scenarioMarks({ base, scenario: sc, chart, unit: metrics.unit });
      const by = Object.fromEntries(marks?.marks.map((m) => [m.kind, m.y]) ?? []);
      expect(Math.abs((by.expiry as number) - r.pnl.expiry)).toBeLessThan(1);
      expect(Math.abs((by.today as number) - r.pnl.today)).toBeLessThan(1);
      if (by.date !== undefined) expect(Math.abs(by.date - r.pnl.date)).toBeLessThan(1);
      expect(r.hasDate).toBe(by.date !== undefined);
    }
  });

  it('文字列: 金額は指標と同じ単位（fmtAmount）、桁は指標と同じ', () => {
    const sc = scenarios[0] as Scenario;
    const metrics = metricsModel({ base, scenario: sc, unit: 'auto' });
    const r = readoutModel({ base, metrics, scenario: sc });
    const u = metrics.unit;
    expect(r.text.pnlDate).toBe(fmtAmount(r.pnl.date, u, true));
    expect(r.text.pnlExpiry).toBe(fmtAmount(r.pnl.expiry, u, true));
    expect(r.text.pnlToday).toBe(fmtAmount(r.pnl.today, u, true));
    expect(r.text.theta).toBe(fmtAmount(r.greeks.thetaPerDay, u, true));
    expect(r.text.vega).toBe(fmtAmount(r.greeks.vegaPerPt, u, true));
    expect(r.text.x).toBe('66,580');
    expect(r.text.dX).toBe('−1,230');
    expect(r.text.dXPct).toBe('−1.8');
    expect(r.text.days).toBe('6');
    // 単位の固定
    const th = readoutModel({
      base,
      metrics: metricsModel({ base, scenario: sc, unit: 'thousand' }),
      scenario: sc,
    });
    expect(th.unitLabel).toBe('千円');
    expect(th.text.pnlDate).toBe(fmtAmount(r.pnl.date, 'thousand', true));
  });

  it('受取 + 支払 99,999 円なら円、100,000 円なら千円の文字列（AC-8）', () => {
    expect(fmtAmount(-54_321, amountUnit(50_000, 49_999, 'auto'), true)).toBe('−54,321');
    expect(fmtAmount(-54_321, amountUnit(50_000, 50_000, 'auto'), true)).toBe('−54.3');
  });

  it('足 0 本・評価できる足が無いときは空で例外を出さない', () => {
    const metrics = metricsModel({ base: null, scenario: ZERO_SCENARIO, unit: 'auto' });
    expect(readoutModel({ base: null, metrics, scenario: ZERO_SCENARIO }).empty).toBe(true);
    const noLegs = { ...base, legs: [] };
    const m2 = metricsModel({ base: noLegs, scenario: ZERO_SCENARIO, unit: 'auto' });
    expect(readoutModel({ base: noLegs, metrics: m2, scenario: ZERO_SCENARIO }).empty).toBe(true);
  });
});

/** #144 AC-6: ΔX −99% / +900%（sticky strike・moneyness、basis が負の足で F' ≤ 0 を含む）、d = 0 と満期で有限。 */
describe('ΔX の数値欄の端で読み取りの数値が有限（#144）', () => {
  for (const [name, b] of extremeBases()) {
    it(name, () => {
      const X = b.ctx.x0;
      for (const ratio of [-0.99, 9])
        for (const ivDynamics of ['sticky_strike', 'sticky_moneyness'] as const)
          for (const days of [0, b.maxDays]) {
            const sc: Scenario = { ...ZERO_SCENARIO, dX: ratio * X, days, ivDynamics };
            const metrics = metricsModel({ base: b, scenario: sc, unit: 'auto' });
            const r = readoutModel({ base: b, metrics, scenario: sc });
            const tag = `${ratio} ${ivDynamics} d=${days}`;
            expect(r.empty, tag).toBe(false);
            expect([r.x, r.dX, r.dXPct, r.days].every(Number.isFinite), tag).toBe(true);
            expect(nonFinitePaths(r.pnl), tag).toEqual([]);
            expect(nonFinitePaths(r.greeks), tag).toEqual([]);
            for (const t of Object.values(r.text)) expect(t, tag).not.toMatch(/NaN|Infinity|∞/);
          }
    });
  }
});

/** #144 AC-13: 読み取りの副題の ΔX% は |ΔX| ≥ 100% で整数（幅 360px に収める）。readoutModel の文字列は小数 1 桁のまま。 */
describe('読み取りの副題の ΔX%（#144）', () => {
  const sub = (dX: number) => {
    const sc: Scenario = { ...ZERO_SCENARIO, dX };
    const metrics = metricsModel({ base, scenario: sc, unit: 'auto' });
    const r = readoutModel({ base, metrics, scenario: sc });
    const date = bigReadout(r, null).find((it) => it.key === 'date');
    return { sub: date?.sub ?? '', pct: r.text.dXPct };
  };

  it('+900% → 「/+900%)」、−99% → 「/−99.0%)」、−40% → 「/−40.0%)」。readoutModel の文字列は小数 1 桁', () => {
    const up = sub(9 * x0);
    expect(up.sub).toMatch(/\/\+900%\)$/);
    expect(up.pct).toBe('+900.0');
    expect(sub(-0.99 * x0).sub).toMatch(/\/−99\.0%\)$/);
    expect(sub(-0.4 * x0).sub).toMatch(/\/−40\.0%\)$/);
    expect(sub(1.5 * x0).sub).toMatch(/\/\+150%\)$/);
  });
});

describe('到達確率の行（#399）', () => {
  const months = touchMonthsOfMarket(makeMarket());
  const ro = (sc: Scenario, m: typeof months | undefined = months) =>
    readoutModel({
      base,
      metrics: metricsModel({ base, scenario: sc, unit: 'auto' }),
      scenario: sc,
      touchMonths: m,
    });

  it('d > 0・ΔX ≠ 0 でシナリオ点 X₀ + ΔX の `d 日以内に触れる N% · d 日後に外 M%`（十字線と同じ文）', () => {
    for (const [days, dX] of [
      [3, -2_000],
      [1.5, -400],
      [6, 1_500],
    ] as const) {
      const sc: Scenario = { ...ZERO_SCENARIO, days, dX };
      const r = ro(sc);
      expect(r.touch.shown).toBe(true);
      expect(r.touch.text).toBe(touchLine(base, months, r.days, x0 + dX));
      expect(r.touch.text).toMatch(
        new RegExp(`^${days} 日以内に触れる (\\d+|<1)% · ${days} 日後に外 (\\d+|<1)%$`),
      );
    }
  });

  it('d = 0・ΔX = 0・求まらない d は行の高さだけ残して空（d の 0 跨ぎで高さが変わらない）。限月を渡さなければ出さない', () => {
    expect(ro({ ...ZERO_SCENARIO, dX: -2_000 }).touch).toEqual({ shown: true, text: '' });
    expect(ro({ ...ZERO_SCENARIO, dX: -2_000, dSigma: 3 }).touch).toEqual({
      shown: true,
      text: '',
    });
    expect(ro({ ...ZERO_SCENARIO, days: 3 }).touch).toEqual({ shown: true, text: '' });
    expect(ro({ ...ZERO_SCENARIO, days: 3, dX: -2_000 }, months.slice(1)).touch.shown).toBe(true);
    // σ を取る限月の SQ を越える d（2 限月の足があり、限月は 1 限月だけ）
    expect(ro({ ...ZERO_SCENARIO, days: 40, dX: -2_000 }, months.slice(0, 1)).touch).toEqual({
      shown: true,
      text: '',
    });
    const sc3: Scenario = { ...ZERO_SCENARIO, days: 3, dX: -2_000 };
    const noMonths = readoutModel({
      base,
      metrics: metricsModel({ base, scenario: sc3, unit: 'auto' }),
      scenario: sc3,
    });
    expect(noMonths.touch).toEqual({ shown: false, text: '' });
    expect(ro({ ...ZERO_SCENARIO, days: 3, dX: -2_000 }, []).touch.shown).toBe(false);
    const empty = readoutModel({
      base: null,
      metrics: metricsModel({ base: null, scenario: ZERO_SCENARIO, unit: 'auto' }),
      scenario: { ...ZERO_SCENARIO, days: 3 },
      touchMonths: months,
    });
    // 足 0 本でも板の限月があれば行の高さを確保（空）。限月が無ければ出さない
    expect(empty.touch).toEqual({ shown: true, text: '' });
    const emptyNoMonths = readoutModel({
      base: null,
      metrics: metricsModel({ base: null, scenario: ZERO_SCENARIO, unit: 'auto' }),
      scenario: { ...ZERO_SCENARIO, days: 3 },
    });
    expect(emptyNoMonths.touch).toEqual({ shown: false, text: '' });
  });
});
