/** 足の束ね（#200・#436。model/bars.ts）: 立会に合わせた 4 時間足と週足・月足。値はすべて架空 */
import { describe, expect, it } from 'vitest';
import {
  fourHourStart,
  monthStart,
  resample4h,
  resampleMonthly,
  resampleWeekly,
  weekStart,
} from '../../model/bars';

const jst = (s: string) => Date.parse(`${s}+09:00`) / 1000;
const iso = (t: number) => new Date((t + 9 * 3600) * 1000).toISOString().slice(0, 16);

describe('4 時間足の区切り（立会に合わせる）', () => {
  it.each([
    ['2026-10-14T08:00', '2026-10-14T08:00'],
    ['2026-10-14T11:00', '2026-10-14T08:00'],
    ['2026-10-14T12:00', '2026-10-14T12:00'],
    ['2026-10-14T15:00', '2026-10-14T12:00'],
    ['2026-10-14T16:00', '2026-10-14T12:00'],
    ['2026-10-14T17:00', '2026-10-14T17:00'],
    ['2026-10-14T20:00', '2026-10-14T17:00'],
    ['2026-10-14T21:00', '2026-10-14T21:00'],
    ['2026-10-14T23:00', '2026-10-14T21:00'],
    ['2026-10-15T00:00', '2026-10-14T21:00'],
    ['2026-10-15T01:00', '2026-10-15T01:00'],
    ['2026-10-15T05:00', '2026-10-15T01:00'],
    ['2026-10-15T07:00', '2026-10-15T01:00'],
  ])('%s → %s', (t, want) => {
    expect(iso(fourHourStart(jst(`${t}:00`)))).toBe(want);
  });
  it('1 時間足の途中の時刻も同じ足', () => {
    expect(fourHourStart(jst('2026-10-14T09:59:59'))).toBe(jst('2026-10-14T08:00:00'));
  });
  it('1 取引日（日中 8 本 + 夜間 13 本の 1 時間足）→ 5 本。夜間の最後は 01:00〜06:00 の 5 本ぶん', () => {
    const hours = [8, 9, 10, 11, 12, 13, 14, 15];
    const night = [17, 18, 19, 20, 21, 22, 23];
    const after = [0, 1, 2, 3, 4, 5];
    const bars = [
      ...hours.map((h) => jst(`2026-10-14T${String(h).padStart(2, '0')}:00:00`)),
      ...night.map((h) => jst(`2026-10-14T${h}:00:00`)),
      ...after.map((h) => jst(`2026-10-15T0${h}:00:00`)),
    ].map((t, i) => ({
      t,
      o: 100 + i,
      h: 110 + i,
      l: 90 + i,
      c: 101 + i,
      m: i < 8 ? '2026-12' : '2027-03',
    }));
    const out = resample4h(bars);
    expect(out.map((b) => iso(b.t))).toEqual([
      '2026-10-14T08:00',
      '2026-10-14T12:00',
      '2026-10-14T17:00',
      '2026-10-14T21:00',
      '2026-10-15T01:00',
    ]);
    // 始値 = 最初、終値 = 最後、高安 = 最大・最小、他のキー = 最後の足
    expect(out[0]).toEqual({
      t: jst('2026-10-14T08:00:00'),
      o: 100,
      h: 113,
      l: 90,
      c: 104,
      m: '2026-12',
    });
    expect(out[3]).toMatchObject({ o: 112, c: 116 });
    expect(out[4]).toMatchObject({ o: 116, h: 130, c: 121, m: '2027-03' });
    // 日中の終わり（15 時）と夜間の始まり（17 時）は別の足、限月交代（17:00）は境
    expect(out[1]?.m).toBe('2026-12');
    expect(out[2]?.m).toBe('2027-03');
    // 入力を変えない
    expect(bars[1]?.t).toBe(jst('2026-10-14T09:00:00'));
  });
});

describe('週足（JST の月曜始まり）', () => {
  it('週の始まり', () => {
    // 2026-10-12 は月曜
    expect(iso(weekStart(jst('2026-10-12T00:00:00')))).toBe('2026-10-12T00:00');
    expect(iso(weekStart(jst('2026-10-16T23:00:00')))).toBe('2026-10-12T00:00');
    expect(iso(weekStart(jst('2026-10-18T12:00:00')))).toBe('2026-10-12T00:00');
    expect(iso(weekStart(jst('2026-10-19T00:00:00')))).toBe('2026-10-19T00:00');
  });
  it('日足 → 週足（足の t は週の最初の日足）', () => {
    const days = ['2026-10-13', '2026-10-14', '2026-10-16', '2026-10-19', '2026-10-20'];
    const bars = days.map((d, i) => ({
      t: jst(`${d}T00:00:00`),
      o: 10 + i,
      h: 20 + i,
      l: 5 - i,
      c: 11 + i,
    }));
    const out = resampleWeekly(bars);
    expect(out).toEqual([
      { t: jst('2026-10-13T00:00:00'), o: 10, h: 22, l: 3, c: 13 },
      { t: jst('2026-10-19T00:00:00'), o: 13, h: 24, l: 1, c: 15 },
    ]);
  });
});

/** 日足（t = 取引日の 00:00 JST）。値は架空 */
const dailyOf = (days: readonly string[], m?: readonly string[]) =>
  days.map((d, i) => ({
    t: jst(`${d}T00:00:00`),
    o: 100 + i,
    h: 110 + i,
    l: 90 - i,
    c: 101 + i,
    ...(m ? { m: m[i] } : {}),
  }));
const ts = (bars: readonly { t: number }[]) => bars.map((b) => iso(b.t).slice(0, 10));

describe('月足（取引日の JST の暦月。#436）', () => {
  it('月の始まり', () => {
    expect(iso(monthStart(jst('2026-10-01T00:00:00')))).toBe('2026-10-01T00:00');
    expect(iso(monthStart(jst('2026-10-17T13:45:00')))).toBe('2026-10-01T00:00');
    expect(iso(monthStart(jst('2026-12-31T23:59:59')))).toBe('2026-12-01T00:00');
    expect(iso(monthStart(jst('2027-01-01T00:00:00')))).toBe('2027-01-01T00:00');
    const t = jst('2026-11-15T09:00:00');
    expect(monthStart(monthStart(t))).toBe(monthStart(t));
    expect(monthStart(t)).toBeLessThanOrEqual(t);
    expect(monthStart(Number.NaN)).toBeNaN();
  });
  it('月足: 取引日の暦月で束ねる（足の t は月の最初の日足）', () => {
    const bars = dailyOf([
      '2026-09-28',
      '2026-09-29',
      '2026-09-30',
      '2026-10-01',
      '2026-10-02',
      '2026-10-30',
      '2026-11-02',
    ]);
    const out = resampleMonthly(bars);
    expect(ts(out)).toEqual(['2026-09-28', '2026-10-01', '2026-11-02']);
    expect(out[1]).toEqual({ t: jst('2026-10-01T00:00:00'), o: 103, h: 115, l: 85, c: 106 });
  });
  it('月足: 月初が休業日（1 日が土日・元日）なら最初の取引日の t', () => {
    // 2026-08-01 は土曜、2026-11-01 は日曜、2027-01-01 は元日（金曜）
    const bars = dailyOf([
      '2026-07-31',
      '2026-08-03',
      '2026-10-30',
      '2026-11-02',
      '2026-12-30',
      '2027-01-04',
    ]);
    expect(ts(resampleMonthly(bars))).toEqual([
      '2026-07-31',
      '2026-08-03',
      '2026-10-30',
      '2026-11-02',
      '2026-12-30',
      '2027-01-04',
    ]);
  });
});

describe('週足・月足の区切り（#436）', () => {
  it('週足: 月曜が祝日の週は火曜の t・取引日が 1 日だけの週も 1 本', () => {
    // 2026-10-12（月）は祝日。2026-10-26 の週は金曜（10-30）だけ
    const bars = dailyOf(['2026-10-09', '2026-10-13', '2026-10-14', '2026-10-16', '2026-10-30']);
    const out = resampleWeekly(bars);
    expect(ts(out)).toEqual(['2026-10-09', '2026-10-13', '2026-10-30']);
    expect(out[2]).toEqual({ t: jst('2026-10-30T00:00:00'), o: 104, h: 114, l: 86, c: 105 });
  });
  it('週足・月足: 金曜（月末）の夜間を含む日足は翌週（翌月）の足に入る', () => {
    // 金曜 2026-10-30 の夜間はサーバーの日足で次の取引日 2026-11-02（月）の足に入っている。束ねは日足の t だけで決まる
    const bars = dailyOf(['2026-10-29', '2026-10-30', '2026-11-02']);
    expect(ts(resampleWeekly(bars))).toEqual(['2026-10-29', '2026-11-02']);
    expect(ts(resampleMonthly(bars))).toEqual(['2026-10-29', '2026-11-02']);
    expect(resampleWeekly(bars)[1]?.o).toBe(102);
    expect(resampleMonthly(bars)[1]?.o).toBe(102);
  });
  it('月足・週足: 年末年始をまたぐ（12 月の最後の取引日と 1 月の最初の取引日が別の月・週になる）', () => {
    const bars = dailyOf(['2026-12-28', '2026-12-30', '2027-01-04', '2027-01-05']);
    expect(ts(resampleWeekly(bars))).toEqual(['2026-12-28', '2027-01-04']);
    expect(ts(resampleMonthly(bars))).toEqual(['2026-12-28', '2027-01-04']);
  });
  it('週足・月足: 限月 m は最後の日足の値・o は最初の日足の値', () => {
    const bars = dailyOf(
      ['2026-12-07', '2026-12-10', '2026-12-11'],
      ['2026-12', '2026-12', '2027-03'],
    );
    for (const out of [resampleWeekly(bars), resampleMonthly(bars)]) {
      expect(out).toHaveLength(1);
      expect(out[0]).toEqual({
        t: jst('2026-12-07T00:00:00'),
        o: 100,
        h: 112,
        l: 88,
        c: 103,
        m: '2027-03',
      });
    }
  });
  it('月足: 入力を変えない・空なら空', () => {
    const bars = dailyOf(['2026-10-01', '2026-10-02', '2026-11-02']);
    const copy = structuredClone(bars);
    resampleMonthly(bars);
    expect(bars).toEqual(copy);
    expect(resampleMonthly([])).toEqual([]);
  });
});
