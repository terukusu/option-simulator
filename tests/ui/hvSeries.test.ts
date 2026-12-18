/**
 * #438: HV の日次の系列と足への写像（ui/view/hvSeries.ts）。AI の iv_stats の hv との一致・手計算・欠けた日・限月交代・
 * 確定前の日の仮の値・足への写像。値はすべて架空（合成の日次の値。限月の日付も架空の 2030 年）。
 */
import { describe, expect, it } from 'vitest';
import type { AtmDailyDay } from '../../data/atmDaily';
import { HV_DAYS_PER_YEAR, nextBusinessDay, rollingVol } from '../../model';
import { ivStatsTool } from '../../ui/view/aiIvStats';
import { r1 } from '../../ui/view/aiRound';
import {
  HV_DEFAULT_WINDOW,
  HV_WINDOWS,
  type HvDay,
  hvDaily,
  hvForBars,
  hvLogReturns,
  hvProvisionalInput,
} from '../../ui/view/hvSeries';

const NONE = new Set<string>();
// biome-ignore lint/suspicious/noExplicitAny: 結果の JSON を添字で読む
type R = Record<string, any>;

const L = ['2030-01-10', '2030-02-14', '2030-03-14', '2030-04-11', '2030-05-09'] as const;
/** 抜く行・限月交代の行・3 本目の限月に跳ぶ行の位置（weekdays の通し番号） */
const SKIP = 30;
const ROLL = 50;
const JUMP = 70;

/** JST の日時 → UNIX 秒 */
const jst = (s: string) => Date.parse(`${s}+09:00`) / 1000;

/** 平日の日次の値（2025-01-06（月）から n 日の平日、SKIP の日を抜く。ROLL で l1 ← 前の l2、JUMP で 3 本目の限月へ） */
function weekdays(n: number, f1: (i: number) => number = wiggle): AtmDailyDay[] {
  const out: AtmDailyDay[] = [];
  let t = Date.parse('2025-01-06T00:00:00Z');
  let i = 0;
  while (i < n) {
    const wd = new Date(t).getUTCDay();
    if (wd !== 0 && wd !== 6) {
      const d = new Date(t).toISOString().slice(0, 10);
      const k = i < ROLL ? 0 : i < JUMP ? 1 : 3;
      if (i !== SKIP) {
        const f = f1(i);
        out.push({
          d,
          t: jst(`${d}T15:00:00`),
          iv: 18 + Math.sin(i / 5),
          f1: f,
          l1: L[k] as string,
          f2: f * 1.002,
          l2: L[k + 1] as string,
        });
      }
      i++;
    }
    t += 86_400_000;
  }
  return out;
}
/** 架空のフォワードの揺れ（式で決まる） */
function wiggle(i: number): number {
  return 30_000 * Math.exp(0.02 * Math.sin(i * 1.3) + 0.01 * Math.cos(i * 0.7) + 0.0005 * i);
}

const DAYS = weekdays(90);
const last = DAYS[DAYS.length - 1] as AtmDailyDay;
const P = nextBusinessDay(last.d, NONE);
const P2 = nextBusinessDay(P, NONE);

/** 同じ組の対数変化を手で（atmMoves を通さずに） */
function manualRets(days: readonly AtmDailyDay[]): { d1: string; r: number }[] {
  const byD = new Map(days.map((x) => [x.d, x]));
  const out: { d1: string; r: number }[] = [];
  for (const a of days) {
    const b = byD.get(nextBusinessDay(a.d, NONE));
    if (!b) continue;
    const f0 = b.l1 === a.l1 ? a.f1 : b.l1 === a.l2 ? a.f2 : null;
    if (f0 === null) continue;
    out.push({ d1: b.d, r: Math.log(b.f1 / (f0 as number)) });
  }
  return out;
}
const manualHv = (rs: readonly number[], n: number) =>
  Math.sqrt((245 / n) * rs.slice(-n).reduce((s, r) => s + r * r, 0)) * 100;

describe('hvDaily（確定した日）', () => {
  it('AI の iv_stats の hv と一致（k = 5・20・60）', () => {
    const res = ivStatsTool({ days: DAYS, now: null }, NONE, { sections: ['hv'] }) as R;
    for (const k of [5, 20, 60]) {
      const w = res.hv.windows.find((x: R) => x.days === k);
      const s = hvDaily(DAYS, NONE, k);
      expect(r1((s.at(-1) as HvDay).hv)).toBe(w.hv_pct);
      expect((s.at(-1) as HvDay).d).toBe(res.hv.as_of_d);
    }
  });

  it('N = 10 の各値が手計算と一致し、定数は [5, 10, 20, 60]・既定 20', () => {
    expect(HV_WINDOWS).toEqual([5, 10, 20, 60]);
    expect(HV_DEFAULT_WINDOW).toBe(20);
    expect(HV_DAYS_PER_YEAR).toBe(245);
    const m = manualRets(DAYS);
    const s = hvDaily(DAYS, NONE, 10);
    expect(s.length).toBe(m.length - 9);
    s.forEach((x, j) => {
      const i = j + 9;
      expect(x.d).toBe((m[i] as { d1: string }).d1);
      expect(x.hv).toBeCloseTo(
        manualHv(
          m.slice(0, i + 1).map((y) => y.r),
          10,
        ),
        9,
      );
      expect(x.provisional).toBe(false);
    });
  });

  it('対数変化が +a, −a の交互なら全部の n で a·sqrt(245)·100', () => {
    const a = 0.012;
    const days = weekdays(80, () => 1);
    // 限月を替えずに f1 = 基準 × e^{±a} の累積（交互）
    let f = 28_000;
    const flat = days.map((x, i) => {
      f = i === 0 ? f : f * Math.exp(i % 2 ? a : -a);
      return { ...x, f1: f, f2: f * 1.002, l1: L[0], l2: L[1] } as AtmDailyDay;
    });
    // 抜いた日をまたぐ組は無いので、交互の符号は組ごとに替わるとは限らないが |r| = a は保たれる
    for (const n of HV_WINDOWS) {
      const s = hvDaily(flat, NONE, n);
      expect(s.length).toBeGreaterThan(0);
      for (const x of s) expect(x.hv).toBeCloseTo(a * Math.sqrt(245) * 100, 9);
    }
  });

  it('全部同じ値なら 0（NaN にしない）、尺度を変えても不変', () => {
    const flat = weekdays(40, () => 25_000);
    for (const x of hvDaily(flat, NONE, 5)) expect(x.hv).toBe(0);
    const scaled = DAYS.map((x) => ({ ...x, f1: x.f1 * 3, f2: (x.f2 as number) * 3 }));
    const a = hvDaily(DAYS, NONE, 20);
    const b = hvDaily(scaled, NONE, 20);
    expect(b.map((x) => x.d)).toEqual(a.map((x) => x.d));
    b.forEach((x, i) => {
      expect(x.hv).toBeCloseTo((a[i] as HvDay).hv, 9);
    });
  });

  it('欠けた日: 前の営業日の行が無い日は系列に無く、またいだ窓は最後の n 本の組', () => {
    const skipped = DAYS.find(
      (x, i) => i > 0 && x.d > (DAYS[SKIP - 1] as AtmDailyDay).d,
    ) as AtmDailyDay;
    // SKIP の日が抜けているので、その次の日（skipped）は前の営業日の行が無い
    const ds = new Set(hvDaily(DAYS, NONE, 5).map((x) => x.d));
    expect(ds.has(skipped.d)).toBe(false);
    const m = manualRets(DAYS);
    const after = m.findIndex((x) => x.d1 > skipped.d);
    const s = hvDaily(DAYS, NONE, 5);
    const x = s.find((y) => y.d === (m[after] as { d1: string }).d1) as HvDay;
    expect(x.hv).toBeCloseTo(
      manualHv(
        m.slice(0, after + 1).map((y) => y.r),
        5,
      ),
      9,
    );
  });

  it('限月交代: d1 の l1 が d0 の l2 の日は f2(d0) が基準、どちらとも合わない日は無い', () => {
    const roll = DAYS.find((x) => x.l1 === L[1]) as AtmDailyDay;
    const before = DAYS[DAYS.indexOf(roll) - 1] as AtmDailyDay;
    const { moves, rets } = hvLogReturns(DAYS, NONE);
    const i = moves.findIndex((m) => m.d1 === roll.d);
    expect(i).toBeGreaterThan(0);
    expect(rets[i]).toBeCloseTo(Math.log(roll.f1 / (before.f2 as number)), 12);
    expect(hvDaily(DAYS, NONE, 5).some((x) => x.d === roll.d)).toBe(true);
    const jump = DAYS.find((x) => x.l1 === L[3]) as AtmDailyDay;
    expect(moves.some((m) => m.d1 === jump.d)).toBe(false);
    expect(hvDaily(DAYS, NONE, 5).some((x) => x.d === jump.d)).toBe(false);
  });

  it('先頭: 組が n 本に満たない日は無い、n が 0・負・小数・NaN・Infinity なら空', () => {
    const m = manualRets(DAYS);
    for (const n of HV_WINDOWS) {
      expect((hvDaily(DAYS, NONE, n)[0] as HvDay).d).toBe((m[n - 1] as { d1: string }).d1);
    }
    for (const n of [0, -1, 2.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(hvDaily(DAYS, NONE, n)).toEqual([]);
    }
    expect(hvDaily([], NONE, 5, { t: jst('2025-06-02T10:00:00'), forwards: [] })).toEqual([]);
    expect(hvDaily(DAYS.slice(0, 4), NONE, 5)).toEqual([]);
  });

  it('hvLogReturns は組の ln(1 + dx) と同じ長さ', () => {
    const { moves, rets } = hvLogReturns(DAYS, NONE);
    expect(rets.length).toBe(moves.length);
    moves.forEach((m, i) => {
      expect(rets[i]).toBe(Math.log(1 + m.dx));
    });
  });
});

describe('hvDaily（確定前の日の仮の値）', () => {
  const F = last.f1 * 1.015;
  const { rets } = hvLogReturns(DAYS, NONE);
  const expectV = (r: number, n: number) =>
    (rollingVol([...rets, r], n, HV_DAYS_PER_YEAR).at(-1) as number) * 100;

  it('P の日中（15:30）と夜間（20:00）のどちらでも最後が { d: P, provisional: true }', () => {
    for (const at of ['15:30:00', '20:00:00']) {
      const pv = { t: jst(`${P}T${at}`), forwards: [{ lastTradingDay: last.l1, F }] };
      for (const n of HV_WINDOWS) {
        const s = hvDaily(DAYS, NONE, n, pv);
        const tail = s.at(-1) as HvDay;
        expect(tail.d).toBe(P);
        expect(tail.provisional).toBe(true);
        expect(tail.hv).toBeCloseTo(expectV(Math.log(F / last.f1), n), 9);
        expect(s.slice(0, -1).every((x) => !x.provisional)).toBe(true);
        expect(s.length).toBe(hvDaily(DAYS, NONE, n).length + 1);
      }
    }
  });

  it('板に l1 が無く l2 で合えば f2(D) が基準', () => {
    const F2 = (last.f2 as number) * 0.99;
    const pv = {
      t: jst(`${P}T10:00:00`),
      forwards: [
        { lastTradingDay: '2031-01-09', F: 1 },
        { lastTradingDay: last.l2 as string, F: F2 },
      ],
    };
    const tail = hvDaily(DAYS, NONE, 20, pv).at(-1) as HvDay;
    expect(tail.provisional).toBe(true);
    expect(tail.hv).toBeCloseTo(expectV(Math.log(F2 / (last.f2 as number)), 20), 9);
  });

  it('仮の値が無い: 板が last.t 以前・限月が合わない・2 日以上遅れ・使える限月が無い', () => {
    const base = hvDaily(DAYS, NONE, 20);
    const cases = [
      { t: last.t, forwards: [{ lastTradingDay: last.l1, F }] },
      { t: last.t - 3600, forwards: [{ lastTradingDay: last.l1, F }] },
      { t: jst(`${P}T10:00:00`), forwards: [{ lastTradingDay: '2031-01-09', F }] },
      {
        t: jst(`${nextBusinessDay(P2, NONE)}T10:00:00`),
        forwards: [{ lastTradingDay: last.l1, F }],
      },
      hvProvisionalInput(jst(`${P}T10:00:00`), [
        { lastTradingDay: last.l1, F, syntheticOk: false },
        { lastTradingDay: last.l2 as string, F: Number.NaN, syntheticOk: true },
      ]),
      { t: jst(`${P}T10:00:00`), forwards: [{ lastTradingDay: last.l1, F: 0 }] },
      { t: Number.NaN, forwards: [{ lastTradingDay: last.l1, F }] },
    ];
    for (const pv of cases) {
      const s = hvDaily(DAYS, NONE, 20, pv);
      expect(s).toEqual(base);
      expect((s.at(-1) as HvDay).provisional).toBe(false);
    }
    expect(hvDaily(DAYS, NONE, 20, null)).toEqual(base);
  });

  it('P の次の営業日の取引日の板は 08:00 JST より前（P の夜間）だけ、日中（日次の遅れ）は作らない', () => {
    const base = hvDaily(DAYS, NONE, 20);
    const at = (s: string) => ({ t: jst(s), forwards: [{ lastTradingDay: last.l1, F }] });
    // DAYS の最後は金曜 → P = 月曜、P2 = 火曜
    for (const s of [`${P}T17:00:00`, `${P}T23:30:00`, `${P2}T05:30:00`, `${P2}T07:59:59`]) {
      const tail = hvDaily(DAYS, NONE, 20, at(s)).at(-1) as HvDay;
      expect([s, tail.d, tail.provisional]).toEqual([s, P, true]);
      expect(tail.hv).toBeCloseTo(expectV(Math.log(F / last.f1), 20), 9);
    }
    for (const s of [`${P2}T08:00:00`, `${P2}T10:00:00`, `${P2}T15:30:00`]) {
      expect([s, hvDaily(DAYS, NONE, 20, at(s))]).toEqual([s, base]);
    }
  });

  it('P が金曜: 金曜の夜間・土曜の未明の板は仮の値あり、月曜の日中はなし。週足は翌週の足にも当たる', () => {
    const days = DAYS.slice(0, -1); // 最後が木曜
    const d = days.at(-1) as AtmDailyDay;
    const fri = nextBusinessDay(d.d, NONE);
    const mon = nextBusinessDay(fri, NONE);
    expect(new Date(`${fri}T00:00:00Z`).getUTCDay()).toBe(5);
    expect(new Date(`${mon}T00:00:00Z`).getUTCDay()).toBe(1);
    const at = (s: string) => ({ t: jst(s), forwards: [{ lastTradingDay: d.l1, F: d.f1 * 1.01 }] });
    const sat = new Date(Date.parse(`${fri}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
    for (const s of [`${fri}T20:00:00`, `${sat}T03:00:00`]) {
      expect((hvDaily(days, NONE, 20, at(s)).at(-1) as HvDay).d).toBe(fri);
    }
    expect((hvDaily(days, NONE, 20, at(`${mon}T10:00:00`)).at(-1) as HvDay).provisional).toBe(
      false,
    );
    const s = hvDaily(days, NONE, 20, at(`${fri}T20:00:00`));
    const tail = s.at(-1) as HvDay;
    const prev = s.at(-2) as HvDay;
    const pv = { hv: tail.hv, provisional: true };
    // 1 時間足: 金曜の日中 = 金曜、金曜の夜間・土曜の未明 = 月曜の取引日
    const hours = [`${fri}T10:00:00`, `${fri}T20:00:00`, `${sat}T03:00:00`].map((x) => ({
      t: jst(x),
    }));
    expect(hvForBars(s, hours, '1h', NONE)).toEqual([pv, pv, pv]);
    // 週足: 金曜の週の最後 = 金曜の仮の値、翌週（月曜の点）= 同じ仮の値。前の週は確定した値
    const weekOf = (x: string) => {
      const t = Date.parse(`${x}T00:00:00Z`);
      const wd = (new Date(t).getUTCDay() + 6) % 7;
      return jst(`${new Date(t - wd * 86_400_000).toISOString().slice(0, 10)}T00:00:00`);
    };
    const weeks = [{ t: weekOf(fri) - 7 * 86400 }, { t: weekOf(fri) }, { t: weekOf(mon) }];
    expect(weekOf(mon) - weekOf(fri)).toBe(7 * 86400);
    const w = hvForBars(s, weeks, '1w', NONE);
    expect(w[1]).toEqual(pv);
    expect(w[2]).toEqual(pv);
    expect(w[0]?.provisional).toBe(false);
    expect(prev.provisional).toBe(false);
    // 仮の値が無ければ翌週の足は null
    expect(hvForBars(hvDaily(days, NONE, 20), weeks, '1w', NONE)[2]).toEqual({
      hv: null,
      provisional: false,
    });
  });

  it('hvProvisionalInput は合成先物が使える限月だけを入力の順で入れる', () => {
    const pv = hvProvisionalInput(123, [
      { lastTradingDay: 'a', F: 100, syntheticOk: true },
      { lastTradingDay: 'b', F: 200, syntheticOk: false },
      { lastTradingDay: 'c', F: Number.NaN, syntheticOk: true },
      { lastTradingDay: 'd', F: -1, syntheticOk: true },
      { lastTradingDay: 'e', F: 300, syntheticOk: true },
    ]);
    expect(pv).toEqual({
      t: 123,
      forwards: [
        { lastTradingDay: 'a', F: 100 },
        { lastTradingDay: 'e', F: 300 },
      ],
    });
  });
});

describe('hvForBars', () => {
  // 架空の系列（2026-03 の平日。2026-03-20（金）を休業日にする）
  const ntd = new Set(['2026-03-20']);
  const S: HvDay[] = [
    { d: '2026-03-09', hv: 10, provisional: false },
    { d: '2026-03-10', hv: 11, provisional: false },
    { d: '2026-03-11', hv: 12, provisional: false },
    // 03-12 は値なし
    { d: '2026-03-13', hv: 14, provisional: false },
    { d: '2026-03-16', hv: 16, provisional: false },
    { d: '2026-03-17', hv: 17, provisional: false },
    { d: '2026-03-18', hv: 18, provisional: false },
    { d: '2026-03-19', hv: 19, provisional: false },
  ];

  it('1 分〜日足: 同じ取引日は同じ値、17:00 以降は次の取引日、無い日は null', () => {
    const bars = [
      { t: jst('2026-03-10T09:00:00') },
      { t: jst('2026-03-10T14:59:00') },
      { t: jst('2026-03-10T17:00:00') }, // 03-11 の取引日
      { t: jst('2026-03-11T05:00:00') }, // 03-11
      { t: jst('2026-03-12T10:00:00') }, // 値なし
      { t: jst('2026-03-13T18:00:00') }, // 金曜の夜間 = 03-16
      { t: jst('2026-03-19T17:30:00') }, // 03-20 は休業日 = 03-23（値なし）
    ];
    const want = [11, 11, 12, 12, null, 16, null];
    for (const tf of ['1m', '5m', '15m', '1h', '4h'] as const) {
      const out = hvForBars(S, bars, tf, ntd);
      expect(out.length).toBe(bars.length);
      expect(out.map((x) => x.hv)).toEqual(want);
      expect(out.every((x) => !x.provisional)).toBe(true);
    }
    const daily = hvForBars(
      S,
      S.map((x) => ({ t: jst(`${x.d}T00:00:00`) })),
      '1d',
      ntd,
    );
    expect(daily.map((x) => x.hv)).toEqual(S.map((x) => x.hv));
    expect(hvForBars(S, [], '1h', ntd)).toEqual([]);
    expect(hvForBars([], bars, '1h', ntd).every((x) => x.hv === null)).toBe(true);
  });

  it('週足・月足: 期間の中で値がある最後の日（最後の日が無い週は 1 つ前の日）', () => {
    const series: HvDay[] = [
      { d: '2026-02-26', hv: 5, provisional: false },
      ...S.filter((x) => x.d !== '2026-03-13'),
      { d: '2026-04-01', hv: 30, provisional: false },
    ];
    const weeks = [
      { t: jst('2026-02-23T00:00:00') },
      { t: jst('2026-03-02T00:00:00') }, // 値なしの週
      { t: jst('2026-03-09T00:00:00') }, // 03-13 が無い → 03-11
      { t: jst('2026-03-16T00:00:00') },
      { t: jst('2026-03-30T00:00:00') },
    ];
    expect(hvForBars(series, weeks, '1w', ntd).map((x) => x.hv)).toEqual([5, null, 12, 19, 30]);
    const months = [
      { t: jst('2026-02-02T00:00:00') },
      { t: jst('2026-03-02T00:00:00') },
      { t: jst('2026-04-01T00:00:00') },
      { t: jst('2026-05-01T00:00:00') },
    ];
    expect(hvForBars(series, months, '1M', ntd).map((x) => x.hv)).toEqual([5, 19, 30, null]);
  });

  it('仮の値: P と P の次の営業日（夜間）の足に当て、その足だけ provisional', () => {
    const pv: HvDay = { d: '2026-03-23', hv: 21, provisional: true };
    const series = [...S, pv];
    const bars = [
      { t: jst('2026-03-19T10:00:00') },
      { t: jst('2026-03-23T10:00:00') }, // P
      { t: jst('2026-03-23T20:00:00') }, // P の夜間 = 03-24
      { t: jst('2026-03-24T03:00:00') },
    ];
    const out = hvForBars(series, bars, '1h', ntd);
    expect(out).toEqual([
      { hv: 19, provisional: false },
      { hv: 21, provisional: true },
      { hv: 21, provisional: true },
      { hv: 21, provisional: true },
    ]);
    // 仮の値が無ければ P の夜間の足は null
    expect(hvForBars(S, bars, '1h', ntd).map((x) => x.hv)).toEqual([19, null, null, null]);
    // 週足: P の週の最後は仮の値（P の次の営業日も同じ週）
    const w = hvForBars(
      series,
      [{ t: jst('2026-03-16T00:00:00') }, { t: jst('2026-03-23T00:00:00') }],
      '1w',
      ntd,
    );
    expect(w).toEqual([
      { hv: 19, provisional: false },
      { hv: 21, provisional: true },
    ]);
  });

  it('hvDaily の仮の値をそのまま渡すと、板の夜間の足が仮の値になる', () => {
    const F = last.f1 * 1.01;
    const pv = { t: jst(`${P}T20:00:00`), forwards: [{ lastTradingDay: last.l1, F }] };
    const s = hvDaily(DAYS, NONE, 20, pv);
    const tail = s.at(-1) as HvDay;
    const bars = [{ t: jst(`${last.d}T10:00:00`) }, { t: jst(`${P}T10:00:00`) }, { t: pv.t }];
    const out = hvForBars(s, bars, '1h', NONE);
    expect(out[1]).toEqual({ hv: tail.hv, provisional: true });
    expect(out[2]).toEqual({ hv: tail.hv, provisional: true });
    expect(out[0]?.provisional).toBe(false);
    // 確定した日だけなら夜間の足（取引日 = P の次の営業日）は null
    expect(hvForBars(hvDaily(DAYS, NONE, 20), bars, '1h', NONE)[2]).toEqual({
      hv: null,
      provisional: false,
    });
  });
});
