/**
 * #439: 比較のパネルの表示モデル（ui/view/compare.ts）。系列の規則・ひな形・2 軸・横軸の和集合・線の区間・HV の写像・
 * 確定前・十字線・読み取り・読み込みの状態・拡大の端。#440: 系列ごとの値（OHLC）・移動平均・同じ種類の 2 本目・名前・操作。
 * 値はすべて架空（合成の足・合成の日次の値。日付も架空の 2030 年）。
 */
import { describe, expect, it } from 'vitest';
import type { AtmDailyDay } from '../../data/atmDaily';
import { nextBusinessDay } from '../../model';
import { ema, sma } from '../../model/technicals';
import {
  CMP_DEFAULT_PICKS,
  CMP_HV_AXIS_NAME,
  CMP_PENDING_TEXT,
  CMP_PRESETS,
  type CmpBarsIn,
  type CmpLine,
  type CmpPick,
  type CmpSeriesDef,
  cmpAddSibling,
  cmpAxes,
  cmpAxis,
  cmpBlockIds,
  cmpCanAdd,
  cmpChartModel,
  cmpCrosshair,
  cmpDef,
  cmpDefs,
  cmpFailedText,
  cmpFollowViewport,
  cmpFutName,
  cmpHvN,
  cmpHvWindows,
  cmpLines,
  cmpNeeds,
  cmpPickKey,
  cmpReadout,
  cmpReadoutDense,
  cmpReadoutLongName,
  cmpReadPicks,
  cmpRemoveAt,
  cmpSeriesViewport,
  cmpSetHvN,
  cmpStatus,
  cmpToggle,
  cmpToggleEnabled,
  cmpUpdateAt,
  cmpValidPicks,
  cmpViewport,
  sameCmpPicks,
} from '../../ui/view/compare';
import {
  type HvDay,
  type HvWindow,
  hvDaily,
  hvForBars,
  hvProvisionalInput,
} from '../../ui/view/hvSeries';
import {
  barsForTf,
  IV_LEFT_SLACK,
  IV_MIN_BARS,
  type IvTf,
  ivEdges,
  ivFullDomain,
} from '../../ui/view/ivHistory';

const NONE = new Set<string>();
/** JST の日時 → UNIX 秒 */
const jst = (s: string) => Date.parse(`${s}+09:00`) / 1000;
const DAY = 86400;

/** 平日の日足（2030-01-07（月）から n 本。t = 取引日の 00:00 JST）。c は式で決まる架空の値 */
function dailyBars(n: number, c: (i: number) => number, from = '2030-01-07') {
  const out: { t: number; o: number; h: number; l: number; c: number }[] = [];
  let t = jst(`${from}T00:00:00`);
  while (out.length < n) {
    const wd = new Date((t + 9 * 3600) * 1000).getUTCDay();
    if (wd !== 0 && wd !== 6) {
      const v = c(out.length);
      out.push({ t, o: v, h: v + 0.5, l: v - 0.5, c: v });
    }
    t += DAY;
  }
  return out;
}
const ivAt = (i: number) => 18 + Math.sin(i / 4);
const futAt = (i: number) => Math.round(30_000 + 400 * Math.sin(i / 7) + 3 * i);

/** 合成の日次の値（dailyBars と同じ平日。skip の日を抜く。限月は架空の 2030 年） */
function daily(n: number, skip: readonly number[] = []): AtmDailyDay[] {
  return dailyBars(n, futAt)
    .map((b, i) => ({ b, i }))
    .filter(({ i }) => !skip.includes(i))
    .map(({ b, i }) => {
      const d = new Date((b.t + 9 * 3600) * 1000).toISOString().slice(0, 10);
      const f = 30_000 * Math.exp(0.02 * Math.sin(i * 1.3) + 0.0005 * i);
      return {
        d,
        t: jst(`${d}T15:15:00`),
        iv: ivAt(i),
        f1: f,
        l1: '2030-12-12',
        f2: f * 1.002,
        l2: '2031-01-09',
      };
    });
}

const inp = (bars: CmpBarsIn['bars'], inProgress = false): CmpBarsIn => ({
  bars,
  inProgress,
});
/** N ごとの日次の HV（cmpLines の hv の入力。#440） */
const hvm = (n: HvWindow, s: readonly HvDay[]) => new Map<HvWindow, readonly HvDay[]>([[n, s]]);
const ALL3: CmpPick[] = [{ kind: 'iv' }, { kind: 'hv', n: 20 }, { kind: 'fut' }];
/** path の M の数（線の区間の数） */
const mCount = (d: string) => (d.match(/M/g) ?? []).length;

describe('比較の系列の規則（#439）', () => {
  it('ひな形 HV だけ は HV(20) の 1 本、IV と HV は IV + HV(20) の 2 本で軸は % の 1 本', () => {
    const hv = CMP_PRESETS.find((p) => p.id === 'hv');
    const ivhv = CMP_PRESETS.find((p) => p.id === 'ivhv');
    expect(cmpDefs(hv?.picks ?? []).map((d) => d.name)).toEqual(['HV20']);
    expect(cmpAxes(cmpDefs(hv?.picks ?? []))).toEqual({ left: '%', right: null });
    const defs = cmpDefs(ivhv?.picks ?? []);
    expect(defs.map((d) => d.name)).toEqual(['IV', 'HV20']);
    expect(cmpAxes(defs)).toEqual({ left: '%', right: null });
    // 既定（保存が無い）は IV と HV
    expect(sameCmpPicks(CMP_DEFAULT_PICKS, ivhv?.picks ?? [])).toBe(true);
    for (const p of CMP_PRESETS) expect(cmpValidPicks([...p.picks])).toBe(true);
  });

  it('IV・HV・先物の 3 本は % が左・円が右の 2 軸', () => {
    const defs = cmpDefs(ALL3);
    expect(cmpAxes(defs)).toEqual({ left: '%', right: '円' });
    // 先物を先に選んでも % が左
    expect(cmpAxes(cmpDefs([{ kind: 'fut' }, { kind: 'iv' }]))).toEqual({
      left: '%',
      right: '円',
    });
    const bars = dailyBars(30, ivAt);
    const axis = cmpAxis(bars, bars);
    const lines = cmpLines({
      axis,
      tf: '1d',
      defs,
      iv: inp(bars),
      fut: inp(dailyBars(30, futAt)),
      hv: null,
      nonTradingDays: NONE,
    });
    expect(lines.map((l) => l.side)).toEqual(['left', 'left', 'right']);
    const m = cmpChartModel({
      axis,
      tf: '1d',
      lines,
      axes: cmpAxes(defs),
      viewport: [-0.5, 32.5],
      width: 400,
      height: 200,
    });
    expect(m.range).toEqual([40, 352]);
    expect(m.y.left?.unit).toBe('%');
    expect(m.y.right?.unit).toBe('円');
    expect(m.unitTags.map((t) => t.text)).toEqual(['%', '円']);
    // 低い描画域（スマホの覗く = 160px 前後）でも左右の軸に目盛りが 2 本以上（縮尺が読める）
    for (const height of [120, 160, 200]) {
      const low = cmpChartModel({
        axis,
        tf: '1d',
        lines,
        axes: cmpAxes(defs),
        viewport: [-0.5, 32.5],
        width: 400,
        height,
      });
      expect(low.y.left?.ticks.length).toBeGreaterThanOrEqual(2);
      expect(low.y.right?.ticks.length).toBeGreaterThanOrEqual(2);
    }
  });

  it('先物だけは左の 1 軸（円）', () => {
    const defs = cmpDefs([{ kind: 'fut' }]);
    expect(cmpAxes(defs)).toEqual({ left: '円', right: null });
    expect(cmpNeeds([{ kind: 'fut' }])).toEqual({ iv: false, fut: true, daily: false });
    const fut = dailyBars(30, futAt);
    const axis = cmpAxis(null, fut);
    const lines = cmpLines({
      axis,
      tf: '1d',
      defs,
      iv: null,
      fut: inp(fut),
      hv: null,
      nonTradingDays: NONE,
    });
    expect(lines[0]?.side).toBe('left');
    const m = cmpChartModel({
      axis,
      tf: '1d',
      lines,
      axes: cmpAxes(defs),
      viewport: [-0.5, 32.5],
      width: 400,
      height: 200,
    });
    expect(m.range).toEqual([48, 390]);
    expect(m.y.right).toBeNull();
    expect(m.unitTags).toEqual([]);
    // 目盛りは円の整数・桁区切り
    for (const t of m.y.left?.ticks ?? []) expect(t.label).toMatch(/^\d{1,3}(,\d{3})*$/);
  });

  it('cmpCanAdd: 4 本目は足せない・単位が 3 種になる系列は足せない（架空の 3 つ目の単位の定義で）・同じ設定は 2 本目を足せない', () => {
    const three = cmpDefs(ALL3);
    const extra: CmpSeriesDef = { ...cmpDef({ kind: 'iv' }), kind: 'hv', key: 'x', unit: 'x' };
    // 4 本目（どの単位でも）
    expect(cmpCanAdd(three, { ...extra, unit: '%' })).toBe(false);
    // 単位が 3 種（% と円に x を足す）
    const two = cmpDefs([{ kind: 'iv' }, { kind: 'fut' }]);
    expect(cmpCanAdd(two, extra)).toBe(false);
    // 2 種のうちなら足せる
    expect(cmpCanAdd(two, cmpDef({ kind: 'hv', n: 20 }))).toBe(true);
    // 単位 x は 1 種目・2 種目なら足せる
    expect(cmpCanAdd(cmpDefs([{ kind: 'iv' }]), { ...extra, kind: 'fut' })).toBe(true);
    // 同じ設定の 2 本目は足せない（#440 で同じ種類は設定違いの 2 本まで = HV5 と HV60 は足せる。下の #440 の規則）
    expect(cmpCanAdd(cmpDefs([{ kind: 'hv', n: 5 }]), cmpDef({ kind: 'hv', n: 5 }))).toBe(false);
    expect(cmpCanAdd(cmpDefs([{ kind: 'iv' }]), cmpDef({ kind: 'iv' }))).toBe(false);
  });

  it('トグル: 最後の 1 本は外せない・足せない組は同じ値・HV の本数だけを替える', () => {
    const one: readonly CmpPick[] = [{ kind: 'hv', n: 20 }];
    expect(cmpToggle(one, 'hv')).toBe(one);
    const two = cmpToggle(one, 'iv');
    expect(two).toEqual([{ kind: 'hv', n: 20 }, { kind: 'iv' }]);
    expect(cmpToggle(two, 'hv')).toEqual([{ kind: 'iv' }]);
    const three = cmpToggle(two, 'fut');
    expect(three).toHaveLength(3);
    expect(cmpValidPicks([...three])).toBe(true);
    expect(cmpSetHvN(three, 60)).toEqual([{ kind: 'hv', n: 60 }, { kind: 'iv' }, { kind: 'fut' }]);
    expect(cmpSetHvN(three, 20)).toBe(three);
    const noHv: readonly CmpPick[] = [{ kind: 'iv' }];
    expect(cmpSetHvN(noHv, 5)).toBe(noHv);
  });

  it('保存の読み: 不正（知らない kind・N・4 本・重複・配列でない）は null、余分なキーは捨てる', () => {
    expect(
      cmpReadPicks([
        { kind: 'iv', x: 1 },
        { kind: 'hv', n: 60 },
      ]),
    ).toEqual([{ kind: 'iv' }, { kind: 'hv', n: 60 }]);
    expect(cmpReadPicks([{ kind: 'opt' }])).toBeNull();
    expect(cmpReadPicks([{ kind: 'hv', n: 15 }])).toBeNull();
    expect(cmpReadPicks([...ALL3, { kind: 'iv' }])).toBeNull();
    expect(cmpReadPicks([{ kind: 'iv' }, { kind: 'iv' }])).toBeNull();
    expect(cmpReadPicks({ kind: 'iv' })).toBeNull();
    expect(cmpReadPicks([])).toBeNull();
  });
});

describe('比較の横軸と線（#439）', () => {
  /** 1 分足（2030-01-08（火）09:00 から 60 本。skip の分を抜く） */
  function minuteBars(c: (i: number) => number, skip: (i: number) => boolean = () => false) {
    const t0 = jst('2030-01-08T09:00:00');
    const out: { t: number; o: number; h: number; l: number; c: number }[] = [];
    for (let i = 0; i < 60; i++) {
      if (skip(i)) continue;
      const v = c(i);
      out.push({ t: t0 + i * 60, o: v, h: v, l: v, c: v });
    }
    return out;
  }

  it('足の和集合: 片方にしか無い足では無い系列が null で、線は飛ばしてつなぐ・時間の空きの欠けで切る', () => {
    // IV は 09:10 の 1 本だけ欠け（1 分 < 30 分 = 欠けでない）、先物は 09:30〜10:09 の 40 分が無い（欠け）
    const iv = minuteBars(ivAt, (i) => i === 10);
    const fut = minuteBars(futAt, (i) => i >= 30 && i < 70);
    const axis = cmpAxis(iv, fut);
    expect(axis.bars).toHaveLength(60);
    expect(axis.at.iv?.[10]).toBe(-1);
    expect(axis.at.fut?.[10]).toBe(10);
    const defs = cmpDefs([{ kind: 'iv' }, { kind: 'fut' }]);
    const lines = cmpLines({
      axis,
      tf: '1m',
      defs,
      iv: inp(iv),
      fut: inp(fut),
      hv: null,
      nonTradingDays: NONE,
    });
    const [ivLine, futLine] = lines;
    expect(Number.isNaN(ivLine?.values[10] as number)).toBe(true);
    expect(ivLine?.seg[9]).toBe(ivLine?.seg[11]);
    const ro = cmpReadout(axis, '1m', defs, lines, 10);
    expect(ro.items.map((x) => x.text)).toEqual(['—', futAt(10).toLocaleString('en-US')]);
    const m = cmpChartModel({
      axis,
      tf: '1m',
      lines,
      axes: cmpAxes(defs),
      viewport: [-0.5, 59.5],
      width: 600,
      height: 200,
    });
    // IV は 09:10 を飛ばしてつなぐ（区間は 1 つ）
    expect(mCount(m.paths[0]?.d ?? '')).toBe(1);
    // 先物（1 時間足でなく 1 分足の空き 40 分 ≥ 30 分）は無いので 1 区間。空きのある系列を作って切る
    expect(futLine?.values.filter((v) => !Number.isNaN(v)).length).toBe(30);
    const ivGap = minuteBars(ivAt, (i) => i >= 20 && i < 55);
    const axis2 = cmpAxis(ivGap, minuteBars(futAt));
    const lines2 = cmpLines({
      axis: axis2,
      tf: '1m',
      defs,
      iv: inp(ivGap),
      fut: inp(minuteBars(futAt)),
      hv: null,
      nonTradingDays: NONE,
    });
    const m2 = cmpChartModel({
      axis: axis2,
      tf: '1m',
      lines: lines2,
      axes: cmpAxes(defs),
      viewport: [-0.5, 59.5],
      width: 600,
      height: 200,
    });
    // 35 分の空き（≥ 30 分）で IV の線を切る（2 区間）、先物は 1 区間
    expect(mCount(m2.paths[0]?.d ?? '') + mCount(m2.paths[0]?.dots ?? '')).toBe(2);
    expect(mCount(m2.paths[1]?.d ?? '')).toBe(1);
  });

  it('HV だけのときは IV の足を横軸に使う', () => {
    const picks: CmpPick[] = [{ kind: 'hv', n: 5 }];
    expect(cmpNeeds(picks)).toEqual({ iv: true, fut: false, daily: true });
    // 先物 + HV は先物の足が横軸（IV は読まない）
    expect(cmpNeeds([{ kind: 'fut' }, { kind: 'hv', n: 5 }])).toEqual({
      iv: false,
      fut: true,
      daily: true,
    });
    const iv = dailyBars(40, ivAt);
    const axis = cmpAxis(iv, null);
    expect(axis.bars.map((b) => b.t)).toEqual(iv.map((b) => b.t));
    const hv = hvDaily(daily(40), NONE, 5);
    const lines = cmpLines({
      axis,
      tf: '1d',
      defs: cmpDefs(picks),
      iv: inp(iv),
      fut: null,
      hv: hvm(5, hv),
      nonTradingDays: NONE,
    });
    // IV の線は作らない（HV の 1 本だけ）
    expect(lines.map((l) => l.key)).toEqual(['hv5']);
    expect(lines[0]?.values.filter((v) => !Number.isNaN(v)).length).toBe(hv.length);
  });

  it('HV の値の無い取引日で HV の線を切る', () => {
    const iv = dailyBars(40, ivAt);
    const axis = cmpAxis(iv, null);
    // 20 本目の日次を抜く → その日と次の日の組が無い → HV(5) はその日から 5 日ほど値が無い
    const hv = hvDaily(daily(40, [20]), NONE, 5);
    const lines = cmpLines({
      axis,
      tf: '1d',
      defs: cmpDefs([{ kind: 'hv', n: 5 }]),
      iv: inp(iv),
      fut: null,
      hv: hvm(5, hv),
      nonTradingDays: NONE,
    });
    const l = lines[0];
    const segs = new Set(Array.from(l?.seg ?? []).filter((s) => s >= 0));
    expect(segs.size).toBe(2);
    expect(Number.isNaN(l?.values[20] as number)).toBe(true);
    const m = cmpChartModel({
      axis,
      tf: '1d',
      lines,
      axes: { left: '%', right: null },
      viewport: [-0.5, 42.5],
      width: 400,
      height: 200,
    });
    expect(mCount(m.paths[0]?.d ?? '') + mCount(m.paths[0]?.dots ?? '')).toBe(2);
  });

  it('週足・月足の HV は期間の最後の日の値（hvForBars と一致）', () => {
    const d = dailyBars(120, ivAt);
    const hv = hvDaily(daily(120), NONE, 10);
    for (const tf of ['1w', '1M'] as const) {
      const bars = barsForTf(d, tf);
      const axis = cmpAxis(bars, null);
      const [l] = cmpLines({
        axis,
        tf,
        defs: cmpDefs([{ kind: 'hv', n: 10 }]),
        iv: inp(bars),
        fut: null,
        hv: hvm(10, hv),
        nonTradingDays: NONE,
      });
      const want = hvForBars(hv, bars, tf, NONE).map((x) => x.hv ?? Number.NaN);
      expect(Array.from(l?.values ?? [])).toEqual(want);
      // 期間の最後の日の値（最後の値のある期間）
      const lastHv = hv[hv.length - 1];
      expect(l?.values[bars.length - 1]).toBe(lastHv?.hv);
    }
  });

  it('確定前の HV の区間と右端の進行中の足は progress', () => {
    const days = daily(40);
    const last = days[days.length - 1] as AtmDailyDay;
    const P = nextBusinessDay(last.d, NONE);
    // 板 = P の 10:00 JST、限月は l1 と同じ
    const prov = hvProvisionalInput(jst(`${P}T10:00:00`), [
      { lastTradingDay: '2030-12-12', F: last.f1 * 1.01, syntheticOk: true },
    ]);
    const hv = hvDaily(days, NONE, 5, prov);
    expect(hv[hv.length - 1]?.provisional).toBe(true);
    // 横軸は日次の日 + P（右端の進行中の足）
    const iv = dailyBars(41, ivAt);
    const axis = cmpAxis(iv, null);
    const defs = cmpDefs([{ kind: 'iv' }, { kind: 'hv', n: 5 }]);
    const lines = cmpLines({
      axis,
      tf: '1d',
      defs,
      iv: inp(iv, true),
      fut: null,
      hv: hvm(5, hv),
      nonTradingDays: NONE,
    });
    const n = axis.bars.length;
    expect(lines[0]?.prog[n - 1]).toBe(1);
    expect(lines[0]?.prog[n - 2]).toBe(0);
    expect(lines[1]?.prog[n - 1]).toBe(1);
    const m = cmpChartModel({
      axis,
      tf: '1d',
      lines,
      axes: cmpAxes(defs),
      viewport: [n - 20.5, n + 2.5],
      width: 400,
      height: 200,
    });
    // 確定前の点へ入る線分は progress（確定の線は最後の 1 本前で終わる）
    expect(m.paths[0]?.progress).toMatch(/^M[\d.]+ [\d.]+L[\d.]+ [\d.]+$/);
    expect(m.paths[1]?.progress).toMatch(/^M[\d.]+ [\d.]+L[\d.]+ [\d.]+$/);
    const ro = cmpReadout(axis, '1d', defs, lines, null);
    expect(ro.progress).toBe(true);
    expect(cmpReadout(axis, '1d', defs, lines, n - 3).progress).toBe(false);
  });

  it('仮の値の入力が無い（板が無い）ときは仮の HV を出さない', () => {
    const days = daily(40);
    const hv = hvDaily(days, NONE, 5, null);
    expect(hv.some((x) => x.provisional)).toBe(false);
    const iv = dailyBars(41, ivAt);
    const axis = cmpAxis(iv, null);
    const [, l] = cmpLines({
      axis,
      tf: '1d',
      defs: cmpDefs([{ kind: 'iv' }, { kind: 'hv', n: 5 }]),
      iv: inp(iv),
      fut: null,
      hv: hvm(5, hv),
      nonTradingDays: NONE,
    });
    expect(Number.isNaN(l?.values[axis.bars.length - 1] as number)).toBe(true);
    expect(Array.from(l?.prog ?? []).some((x) => x === 1)).toBe(false);
  });
});

describe('比較の軸・十字線・読み取り・状態（#439）', () => {
  const iv = dailyBars(60, ivAt);
  const fut = dailyBars(60, futAt);
  const hv = hvDaily(daily(60), NONE, 20);
  const defs = cmpDefs(ALL3);
  const axis = cmpAxis(iv, fut);
  const lines = cmpLines({
    axis,
    tf: '1d',
    defs,
    iv: inp(iv),
    fut: inp(fut),
    hv: hvm(20, hv),
    nonTradingDays: NONE,
  });
  const model = (viewport: [number, number], ls = lines) =>
    cmpChartModel({
      axis,
      tf: '1d',
      lines: ls,
      axes: cmpAxes(defs),
      viewport,
      width: 420,
      height: 240,
    });

  it('軸の範囲は軸ごとの見えている値。十字線の札は左右それぞれの軸の値（% 小数 2 桁・円の整数）', () => {
    const vp: [number, number] = [29.5, 59.5];
    const m = model(vp);
    // 見えている足（30〜59）の値だけが入る
    const xs = Array.from({ length: 30 }, (_, j) => futAt(30 + j));
    const [flo, fhi] = [Math.min(...xs), Math.max(...xs)];
    const rd = m.y.right?.domain as [number, number];
    expect(rd[0]).toBeLessThan(flo as number);
    expect(rd[1]).toBeGreaterThan(fhi as number);
    expect(rd[0]).toBeGreaterThan(Math.min(...fut.slice(0, 30).map((b) => b.c)) - 400);
    // 先物の線を外しても % の軸は変わらない（軸ごとに独立）
    const m2 = model(vp, lines.slice(0, 2));
    expect(m2.y.left?.domain).toEqual(m.y.left?.domain);
    // 見えている外（0〜29）だけの値が変われば軸は変わらない
    const bumped = lines.map((l) => {
      const v = Float64Array.from(l.values);
      v[0] = l.side === 'left' ? 99 : 1;
      return { ...l, values: v };
    });
    expect(model(vp, bumped).y.left?.domain).toEqual(m.y.left?.domain);
    expect(model(vp, bumped).y.right?.domain).toEqual(m.y.right?.domain);
    const c = cmpCrosshair({ axis, tf: '1d', viewport: vp, cursor: 40, y: 120, lines, model: m });
    expect(c?.yTags.left?.text).toMatch(/^\d+\.\d{2}$/);
    expect(c?.yTags.right?.text).toMatch(/^\d{1,3}(,\d{3})*$/);
    // 札の値 = その高さを各軸で逆変換した値
    const ld = m.y.left?.domain as [number, number];
    const bottom = 240 - 22;
    const want = ld[0] + ((bottom - 120) / (bottom - m.top)) * (ld[1] - ld[0]);
    expect(c?.yTags.left?.text).toBe(want.toFixed(2));
    // 左の札は左の列、右の札は右の列
    expect((c?.yTags.left?.x ?? 0) + (c?.yTags.left?.w ?? 0)).toBeLessThanOrEqual(m.range[0]);
    expect(c?.yTags.right?.x).toBeGreaterThanOrEqual(m.range[1]);
    // 範囲の外のカーソルは null
    expect(cmpCrosshair({ axis, tf: '1d', viewport: vp, cursor: 5, y: 120, lines, model: m })).toBe(
      null,
    );
  });

  it('読み取り: 系列ごとの値・値なしは —・カーソルが無ければ最新の足', () => {
    const ro = cmpReadout(axis, '1d', defs, lines, null);
    expect(ro.time).toBe('2030/03/29');
    expect(ro.items.map((x) => x.name)).toEqual(['IV', 'HV20', '先物']);
    expect(ro.items[0]?.text).toBe(ivAt(59).toFixed(2));
    expect(ro.items[2]?.text).toBe(futAt(59).toLocaleString('en-US'));
    // HV(20) は最初の 20 組まで値なし
    const early = cmpReadout(axis, '1d', defs, lines, 2);
    expect(early.items[1]?.text).toBe('—');
    expect(early.time).toBe('2030/01/09');
  });

  it('読み取り: まだ読めていない系列（IV が先に読めて先物が読み中・HV の日次が読み中）は値の所が「読み込み中…」（レビュー N8）', () => {
    // 先物の口がまだ読めていない: 横軸は IV だけ、先物の線は値なし
    const ivOnly = cmpAxis(iv, null);
    const ln = cmpLines({
      axis: ivOnly,
      tf: '1d',
      defs,
      iv: inp(iv),
      fut: null,
      hv: null,
      nonTradingDays: NONE,
    });
    const ro = cmpReadout(ivOnly, '1d', defs, ln, null, new Set(['fut', 'hv']));
    expect(ro.items.map((x) => [x.name, x.text, x.pending])).toEqual([
      ['IV', ivAt(59).toFixed(2), false],
      ['HV20', CMP_PENDING_TEXT, true],
      ['先物', CMP_PENDING_TEXT, true],
    ]);
    // 描画域の右上にも「更新中…」（busy）。IV は読めていて先物・HV は何も読めずに読み中
    expect(
      cmpStatus(
        [
          {
            name: 'IV',
            axis: true,
            hasData: true,
            loading: false,
            failed: false,
            failedSide: null,
          },
          {
            name: '先物',
            axis: true,
            hasData: false,
            loading: true,
            failed: false,
            failedSide: null,
          },
          {
            name: 'HV',
            axis: false,
            hasData: false,
            loading: true,
            failed: false,
            failedSide: null,
          },
        ],
        60,
      ),
    ).toEqual({ kind: 'ready', failedNames: [], leftFailed: false, busy: 'right' });
    // 値の無い右の軸（先物が読み中）は目盛りも十字線の札も出さない（[0, 1] の仮の目盛りを値と読ませない）
    const m = cmpChartModel({
      axis: ivOnly,
      tf: '1d',
      lines: ln,
      axes: cmpAxes(defs),
      viewport: [-0.5, 59.5],
      width: 400,
      height: 200,
    });
    expect(m.y.right?.ticks).toEqual([]);
    expect((m.y.left?.ticks.length ?? 0) >= 2).toBe(true);
    const c = cmpCrosshair({
      axis: ivOnly,
      tf: '1d',
      viewport: [-0.5, 59.5],
      cursor: 30,
      y: 100,
      lines: ln,
      model: m,
    });
    expect(c?.yTags.left).not.toBeNull();
    expect(c?.yTags.right).toBeNull();
    // 読み中でなければ値なしは —（印なし）
    const done = cmpReadout(ivOnly, '1d', defs, ln, null);
    expect(done.items.map((x) => [x.text, x.pending])).toEqual([
      [ivAt(59).toFixed(2), false],
      ['—', false],
      ['—', false],
    ]);
    // 読み中の系列は横軸が空でも印を出す
    expect(
      cmpReadout(cmpAxis(null, null), '1d', defs, [], null, new Set(['iv'])).items[0]?.text,
    ).toBe(CMP_PENDING_TEXT);
  });

  it('読み込みの状態: 一部の系列の失敗は読めた系列を描き、失敗した系列の名前を返す', () => {
    const ok = { hasData: true, loading: false, failed: false, failedSide: null };
    const s = cmpStatus(
      [
        { name: 'IV', axis: true, ...ok },
        {
          name: '先物',
          axis: true,
          hasData: false,
          loading: false,
          failed: true,
          failedSide: 'right',
        },
        { name: 'HV', axis: false, ...ok },
      ],
      60,
    );
    expect(s).toEqual({ kind: 'ready', failedNames: ['先物'], leftFailed: false, busy: null });
    expect(cmpFailedText(['先物'])).toBe('先物を読めません');
    expect(cmpFailedText(['HV'])).toBe('HV を読めません');
    expect(cmpFailedText(['先物', 'HV'])).toBe('先物・HV を読めません');
    expect(cmpFailedText([CMP_HV_AXIS_NAME])).toBe('HV の横軸の足を読めません');
    // 全部読み中 / 全部失敗
    const idle = { hasData: false, failed: false, failedSide: null };
    expect(cmpStatus([{ name: 'IV', axis: true, loading: true, ...idle }], 0).kind).toBe('loading');
    expect(
      cmpStatus(
        [
          {
            name: 'IV',
            axis: true,
            hasData: false,
            loading: false,
            failed: true,
            failedSide: 'right',
          },
          {
            name: 'HV',
            axis: false,
            hasData: false,
            loading: false,
            failed: true,
            failedSide: null,
          },
        ],
        0,
      ),
    ).toMatchObject({ kind: 'failed', failedNames: ['IV', 'HV'] });
    // 左の追加の失敗は左上（名前に入れない）・読み中のバッジ
    expect(
      cmpStatus(
        [
          {
            name: 'IV',
            axis: true,
            hasData: true,
            loading: false,
            failed: true,
            failedSide: 'left',
          },
          {
            name: '先物',
            axis: true,
            hasData: true,
            loading: true,
            pendingSide: 'left',
            ...{ failed: false, failedSide: null },
          },
        ],
        10,
      ),
    ).toEqual({ kind: 'ready', failedNames: [], leftFailed: true, busy: 'left' });
    // 読めたが足が 0 本
    expect(cmpStatus([{ name: 'IV', axis: true, ...ok }], 0).kind).toBe('empty');
  });

  it('読み込みの状態: HV の日次だけ読めていても、横軸の足の口が読み中なら loading・全部失敗なら failed（レビュー B1）', () => {
    const hv = {
      name: 'HV',
      axis: false,
      hasData: true,
      loading: false,
      failed: false,
      failedSide: null,
    };
    // 足の切替の読み込み中（新しい足の口はまだ 0 本）: 「データがありません」でなく「読み込み中…」
    expect(
      cmpStatus(
        [
          {
            name: 'IV',
            axis: true,
            hasData: false,
            loading: true,
            failed: false,
            failedSide: null,
          },
          hv,
        ],
        0,
      ),
    ).toEqual({ kind: 'loading', failedNames: [], leftFailed: false, busy: null });
    // HV だけで横軸の IV が失敗: 「読み込めませんでした」（選んでいない「IV」の名前は出さない）
    const failed = cmpStatus(
      [
        {
          name: CMP_HV_AXIS_NAME,
          axis: true,
          hasData: false,
          loading: false,
          failed: true,
          failedSide: 'right',
        },
        hv,
      ],
      0,
    );
    expect(failed.kind).toBe('failed');
    expect(failed.failedNames).not.toContain('IV');
    // 横軸の足が読めた後の右端の失敗は札（「HV の横軸の足を読めません」）
    expect(
      cmpStatus(
        [
          {
            name: CMP_HV_AXIS_NAME,
            axis: true,
            hasData: true,
            loading: false,
            failed: true,
            failedSide: 'right',
          },
          hv,
        ],
        30,
      ).failedNames,
    ).toEqual([CMP_HV_AXIS_NAME]);
  });

  it('拡大の端: 最小幅 10 本・全域（左の余白を含む）を越えない・左の追加読み込みで前に足しても見ている時刻が動かない', () => {
    const tf: IvTf = '1d';
    const narrow = cmpViewport(axis, tf, [20, 22], null, IV_LEFT_SLACK);
    expect(narrow[1] - narrow[0]).toBeCloseTo(IV_MIN_BARS);
    const full = ivFullDomain(axis.bars.length, IV_LEFT_SLACK);
    const wide = cmpViewport(axis, tf, [-500, 500], null, IV_LEFT_SLACK);
    expect(wide).toEqual(full);
    expect(cmpViewport(axis, tf, [-30, 0], null, IV_LEFT_SLACK)[0]).toBe(-0.5 - IV_LEFT_SLACK);
    // 左に 20 本足す（前の 20 日を読んだ）: 見ていた足の時刻が同じ
    const ivMore = dailyBars(80, ivAt, '2029-12-10');
    const futMore = dailyBars(80, futAt, '2029-12-10');
    const startT = iv[0]?.t as number;
    const k = ivMore.findIndex((b) => b.t === startT);
    expect(k).toBe(20);
    const next = cmpAxis(ivMore.slice(0, 20).concat(iv), futMore.slice(0, 20).concat(fut));
    const vp: [number, number] = [5, 25];
    const f = cmpFollowViewport(axis, next, vp) as [number, number];
    expect(next.bars[Math.round(f[0])]?.t).toBe(axis.bars[5]?.t);
    expect(next.bars[Math.round(f[1])]?.t).toBe(axis.bars[25]?.t);
    // 和集合の表示範囲を口の index に写しても端の判定は同じ（同じ足の並びなら同じ範囲）
    expect(cmpSeriesViewport(axis, 'iv', vp)).toEqual(vp);
    expect(ivEdges(cmpSeriesViewport(axis, 'fut', [3, 20]), fut.length, 10).left).toBe(true);
    // 片方にしか無い足があっても、口の index の端の判定は和集合の時刻で同じ側
    const half = cmpAxis(iv, fut.slice(30));
    const sv = cmpSeriesViewport(half, 'fut', [28, 45]);
    expect(ivEdges(sv, 30, 10).left).toBe(true);
    expect(ivEdges(cmpSeriesViewport(half, 'fut', [45, 59]), 30, 10)).toEqual({
      left: false,
      right: true,
    });
  });
});

/** 始・高・安・終がそれぞれ違う合成の足（#440。値は架空） */
function ohlcBars(n: number, c: (i: number) => number, from = '2030-01-07') {
  return dailyBars(n, c, from).map((b, i) => ({
    t: b.t,
    o: b.c - 0.3 * Math.cos(i / 3),
    h: b.c + 0.5 + 0.1 * Math.sin(i),
    l: b.c - 0.6 - 0.1 * Math.cos(i),
    c: b.c,
  }));
}
const FIELDS = ['o', 'h', 'l', 'c'] as const;
const PERIODS = [5, 10, 20, 25, 50, 75, 100, 200] as const;
/** 線の i 番目の値（NaN を null に） */
const at = (l: { values: Float64Array } | undefined, i: number) => {
  const v = l?.values[i] as number;
  return Number.isNaN(v) ? null : v;
};

describe('比較の系列の設定: 値（OHLC）（#440 AC1）', () => {
  it('先物・IV の f を o / h / l / c にすると線の値が足の o / h / l / c と一致（日足・週足）', () => {
    const iv0 = ohlcBars(160, ivAt);
    const fut0 = ohlcBars(160, futAt);
    for (const tf of ['1d', '1w'] as const) {
      const iv = barsForTf(iv0, tf);
      const fut = barsForTf(fut0, tf);
      const axis = cmpAxis(iv, fut);
      for (const f of FIELDS) {
        const picks: CmpPick[] =
          f === 'c'
            ? [{ kind: 'iv' }, { kind: 'fut' }]
            : [
                { kind: 'iv', f },
                { kind: 'fut', f },
              ];
        const [li, lf] = cmpLines({
          axis,
          tf,
          defs: cmpDefs(picks),
          iv: inp(iv),
          fut: inp(fut),
          hv: null,
          nonTradingDays: NONE,
        });
        iv.forEach((b, k) => {
          expect(at(li, axis.idx.iv?.[k] as number)).toBe(b[f]);
        });
        fut.forEach((b, k) => {
          expect(at(lf, axis.idx.fut?.[k] as number)).toBe(b[f]);
        });
      }
      // 週足は束ねた足の o / h / l / c（日足と違う値になる）
      if (tf === '1w') expect(iv.length).toBeLessThan(iv0.length);
    }
  });

  it('HV は OHLC を持たない: f つきの HV（c を含む）は cmpReadPicks が null。IV・先物の c は省いて読む', () => {
    expect(cmpReadPicks([{ kind: 'hv', n: 20, f: 'h' }])).toBeNull();
    expect(cmpReadPicks([{ kind: 'hv', n: 20, f: 'c' }])).toBeNull();
    expect(cmpReadPicks([{ kind: 'fut', f: 'c' }])).toEqual([{ kind: 'fut' }]);
    expect(cmpReadPicks([{ kind: 'iv', f: 'l' }])).toEqual([{ kind: 'iv', f: 'l' }]);
    expect(cmpReadPicks([{ kind: 'iv', f: 'x' }])).toBeNull();
    expect(cmpDef({ kind: 'hv', n: 20 }).f).toBe('c');
    // HV に f の変更は効かない
    const one: readonly CmpPick[] = [{ kind: 'hv', n: 20 }];
    expect(cmpUpdateAt(one, 0, { f: 'h' })).toBe(one);
  });
});

describe('比較の系列の設定: 移動平均（#440 AC2・AC3）', () => {
  // 先物は IV に無い足を持ち（先頭 10 本を余分に持つ）、IV にも先物に無い足がある（20〜24 本目を先物から抜く）
  const ivB = ohlcBars(260, ivAt);
  const futAll = ohlcBars(270, futAt, '2029-12-24');
  const fut = futAll.filter((_, k) => k < 30 || k > 34);
  const axis = cmpAxis(ivB, fut);

  it('IV・先物の SMA / EMA（期間の候補すべて）= その系列自身の足の f の配列に sma / ema を掛けた値（和集合で片方にしか無い足があっても）。ウォームアップは NaN・seg −1', () => {
    expect(axis.bars.length).toBeGreaterThan(ivB.length);
    expect(axis.bars.length).toBeGreaterThan(fut.length);
    for (const ma of ['sma', 'ema'] as const) {
      for (const p of PERIODS) {
        const picks: CmpPick[] = [
          { kind: 'iv', f: 'h', ma, p },
          { kind: 'fut', ma, p },
        ];
        const [li, lf] = cmpLines({
          axis,
          tf: '1d',
          defs: cmpDefs(picks),
          iv: inp(ivB),
          fut: inp(fut),
          hv: null,
          nonTradingDays: NONE,
        });
        const fn = ma === 'sma' ? sma : ema;
        const wantIv = fn(
          ivB.map((b) => b.h),
          p,
        );
        const wantFut = fn(
          fut.map((b) => b.c),
          p,
        );
        ivB.forEach((_, k) => {
          const i = axis.idx.iv?.[k] as number;
          expect(at(li, i)).toBe(wantIv[k]);
          expect(li?.seg[i] === -1).toBe(wantIv[k] === null);
        });
        fut.forEach((_, k) => {
          const i = axis.idx.fut?.[k] as number;
          expect(at(lf, i)).toBe(wantFut[k]);
          expect(lf?.seg[i] === -1).toBe(wantFut[k] === null);
        });
        // ウォームアップ = 先頭 p − 1 本は値なし
        expect(at(lf, axis.idx.fut?.[p - 2] ?? 0)).toBeNull();
        expect(at(lf, axis.idx.fut?.[p - 1] as number)).not.toBeNull();
      }
    }
  });

  it('足の本数 < 期間 → その系列は全部値なし', () => {
    const short = ohlcBars(30, futAt);
    const ax = cmpAxis(null, short);
    const [l] = cmpLines({
      axis: ax,
      tf: '1d',
      defs: cmpDefs([{ kind: 'fut', ma: 'sma', p: 50 }]),
      iv: null,
      fut: inp(short),
      hv: null,
      nonTradingDays: NONE,
    });
    expect(Array.from(l?.values ?? []).every(Number.isNaN)).toBe(true);
    expect(
      cmpReadout(ax, '1d', cmpDefs([{ kind: 'fut', ma: 'sma', p: 50 }]), [l as CmpLine], null)
        .items[0]?.text,
    ).toBe('—');
  });

  it('HV の MA = 値のある日を詰めた日次の並びに sma / ema を掛けた値。値の無い取引日をはさんでも MA が途切れない（その日の足は値なし）', () => {
    const iv = dailyBars(90, ivAt);
    const ax = cmpAxis(iv, null);
    const series = hvDaily(daily(90, [40]), NONE, 5);
    for (const ma of ['sma', 'ema'] as const) {
      const [l] = cmpLines({
        axis: ax,
        tf: '1d',
        defs: cmpDefs([{ kind: 'hv', n: 5, ma, p: 10 }]),
        iv: inp(iv),
        fut: null,
        hv: hvm(5, series),
        nonTradingDays: NONE,
      });
      const m = (ma === 'sma' ? sma : ema)(
        series.map((x) => x.hv),
        10,
      );
      const byDay = new Map(series.map((x, i) => [x.d, m[i] ?? null]));
      const dayOf = (t: number) => new Date((t + 9 * 3600) * 1000).toISOString().slice(0, 10);
      ax.bars.forEach((b, i) => {
        expect(at(l, i)).toBe(byDay.get(dayOf(b.t)) ?? null);
      });
      // 値の無い日（日次の 40 本目を抜いた日）は値なし、線は 2 区間
      expect(at(l, 40)).toBeNull();
      expect(new Set(Array.from(l?.seg ?? []).filter((s) => s >= 0)).size).toBe(2);
      // 抜けた日の後の最初の値のある日の MA は、詰めた並びで前の日に続く（ウォームアップに戻らない）
      const after = series.findIndex((x) => x.d > dayOf((iv[40] as { t: number }).t));
      expect(after).toBeGreaterThan(10);
      expect(m[after]).not.toBeNull();
      // 抜けた日をまたいだ窓の SMA（詰めた並びの 10 個の平均）
      if (ma === 'sma') {
        const win = series.slice(after - 9, after + 1).map((x) => x.hv);
        expect(m[after]).toBeCloseTo(win.reduce((a, v) => a + v, 0) / 10, 12);
      }
    }
  });

  it('週足の HV の MA は期間の最後の日の日次の MA', () => {
    const d = dailyBars(160, ivAt);
    const series = hvDaily(daily(160), NONE, 10);
    const bars = barsForTf(d, '1w');
    const ax = cmpAxis(bars, null);
    const [l] = cmpLines({
      axis: ax,
      tf: '1w',
      defs: cmpDefs([{ kind: 'hv', n: 10, ma: 'ema', p: 20 }]),
      iv: inp(bars),
      fut: null,
      hv: hvm(10, series),
      nonTradingDays: NONE,
    });
    const m = ema(
      series.map((x) => x.hv),
      20,
    );
    const pts = series.flatMap((x, i) =>
      m[i] === null ? [] : [{ d: x.d, hv: m[i] as number, provisional: false }],
    );
    const want = hvForBars(pts, bars, '1w', NONE).map((x) => x.hv ?? Number.NaN);
    expect(Array.from(l?.values ?? [])).toEqual(want);
    expect(l?.values[bars.length - 1]).toBe(m[m.length - 1]);
  });

  it('右端の確定前の足・HV の仮の日の MA の点は prog = 1', () => {
    const days = daily(60);
    const last = days[days.length - 1] as AtmDailyDay;
    const P = nextBusinessDay(last.d, NONE);
    const prov = hvProvisionalInput(jst(`${P}T10:00:00`), [
      { lastTradingDay: '2030-12-12', F: last.f1 * 1.01, syntheticOk: true },
    ]);
    const series = hvDaily(days, NONE, 5, prov);
    const iv = ohlcBars(61, ivAt);
    const ax = cmpAxis(iv, null);
    const defs = cmpDefs([
      { kind: 'iv', ma: 'ema', p: 5 },
      { kind: 'hv', n: 5, ma: 'sma', p: 5 },
    ]);
    const lines = cmpLines({
      axis: ax,
      tf: '1d',
      defs,
      iv: inp(iv, true),
      fut: null,
      hv: hvm(5, series),
      nonTradingDays: NONE,
    });
    const n = ax.bars.length;
    expect(lines[0]?.prog[n - 1]).toBe(1);
    expect(lines[1]?.prog[n - 1]).toBe(1);
    expect(lines[1]?.prog[n - 2]).toBe(0);
    const m = sma(
      series.map((x) => x.hv),
      5,
    );
    expect(at(lines[1], n - 1)).toBe(m[m.length - 1]);
    expect(cmpReadout(ax, '1d', defs, lines, null).progress).toBe(true);
  });

  it('左の追加読み込みの後の MA は増えた足の全体で計算した値（EMA は始点で値が変わる）', () => {
    const more = ohlcBars(200, futAt, '2029-09-03');
    const tail = more.slice(60);
    const defs = cmpDefs([{ kind: 'fut', ma: 'ema', p: 20 }]);
    const run = (bars: typeof more) =>
      cmpLines({
        axis: cmpAxis(null, bars),
        tf: '1d',
        defs,
        iv: null,
        fut: inp(bars),
        hv: null,
        nonTradingDays: NONE,
      })[0];
    const before = run(tail);
    const after = run(more);
    const want = ema(
      more.map((b) => b.c),
      20,
    );
    more.forEach((_, k) => {
      expect(at(after, k)).toBe(want[k]);
    });
    // 同じ時刻（tail の 25 本目 = more の 85 本目）の EMA は始点が違うので変わる
    expect(at(before, 25)).not.toBe(at(after, 85));
    expect(Math.abs((at(before, 25) as number) - (at(after, 85) as number))).toBeGreaterThan(0);
  });
});

describe('比較の系列の設定: 規則と操作（#440 AC4）', () => {
  const defsOf = (ps: CmpPick[]) => cmpDefs(ps);
  it('cmpCanAdd: 4 本目・単位 3 種・同じ設定・同じ種類の 3 本目を拒み、設定違いの 2 本目は許す', () => {
    // 同じ種類の設定違い
    expect(cmpCanAdd(defsOf([{ kind: 'fut' }]), cmpDef({ kind: 'fut', ma: 'ema', p: 20 }))).toBe(
      true,
    );
    expect(cmpCanAdd(defsOf([{ kind: 'hv', n: 20 }]), cmpDef({ kind: 'hv', n: 60 }))).toBe(true);
    // 同じ設定
    expect(
      cmpCanAdd(
        defsOf([{ kind: 'fut', ma: 'ema', p: 20 }]),
        cmpDef({ kind: 'fut', ma: 'ema', p: 20 }),
      ),
    ).toBe(false);
    expect(cmpCanAdd(defsOf([{ kind: 'hv', n: 20 }]), cmpDef({ kind: 'hv', n: 20 }))).toBe(false);
    // 同じ種類の 3 本目
    expect(
      cmpCanAdd(
        defsOf([{ kind: 'fut' }, { kind: 'fut', f: 'h' }]),
        cmpDef({ kind: 'fut', ma: 'sma', p: 5 }),
      ),
    ).toBe(false);
    // 4 本目
    expect(
      cmpCanAdd(
        defsOf([{ kind: 'fut' }, { kind: 'fut', f: 'h' }, { kind: 'iv' }]),
        cmpDef({ kind: 'hv', n: 5 }),
      ),
    ).toBe(false);
    // 単位 3 種（架空の単位）
    const x: CmpSeriesDef = { ...cmpDef({ kind: 'hv', n: 5 }), key: 'x', unit: 'x' };
    expect(cmpCanAdd(defsOf([{ kind: 'iv' }, { kind: 'fut' }]), x)).toBe(false);
    // 読みも同じ規則
    expect(cmpReadPicks([{ kind: 'fut' }, { kind: 'fut', ma: 'ema', p: 20 }])).toEqual([
      { kind: 'fut' },
      { kind: 'fut', ma: 'ema', p: 20 },
    ]);
    expect(
      cmpReadPicks([
        { kind: 'hv', n: 20 },
        { kind: 'hv', n: 60 },
        { kind: 'hv', n: 5 },
      ]),
    ).toBeNull();
  });

  it('thin は defs の順で同じ種類の 2 本目', () => {
    const d = cmpDefs([{ kind: 'hv', n: 60 }, { kind: 'iv' }, { kind: 'hv', n: 20 }]);
    expect(d.map((x) => x.thin)).toEqual([false, false, true]);
    const bars = ohlcBars(30, ivAt);
    const ax = cmpAxis(bars, null);
    const lines = cmpLines({
      axis: ax,
      tf: '1d',
      defs: d,
      iv: inp(bars),
      fut: null,
      hv: null,
      nonTradingDays: NONE,
    });
    expect(lines.map((l) => l.thin)).toEqual([false, false, true]);
    const m = cmpChartModel({
      axis: ax,
      tf: '1d',
      lines,
      axes: cmpAxes(d),
      viewport: [-0.5, 30.5],
      width: 400,
      height: 200,
    });
    expect(m.paths.map((x) => x.thin)).toEqual([false, false, true]);
    expect(cmpReadout(ax, '1d', d, lines, null).items.map((x) => x.thin)).toEqual([
      false,
      false,
      true,
    ]);
  });

  it('トグル: その種類が 1 本以上あれば全部外す（残り 0 本は同じ参照）・無ければ既定の設定で 1 本足す', () => {
    const two: readonly CmpPick[] = [{ kind: 'fut' }, { kind: 'fut', ma: 'ema', p: 20 }];
    expect(cmpToggle(two, 'fut')).toBe(two);
    expect(cmpToggleEnabled(two, 'fut')).toBe(false);
    const three = cmpToggle(two, 'iv');
    expect(three).toEqual([...two, { kind: 'iv' }]);
    expect(cmpToggle(three, 'fut')).toEqual([{ kind: 'iv' }]);
    // 3 本ある → 足せない
    expect(cmpToggle(three, 'hv')).toBe(three);
    expect(cmpToggleEnabled(three, 'hv')).toBe(false);
    const hv2: readonly CmpPick[] = [
      { kind: 'hv', n: 20 },
      { kind: 'hv', n: 60, ma: 'sma', p: 5 },
    ];
    expect(cmpToggle(hv2, 'fut')).toEqual([...hv2, { kind: 'fut' }]);
  });

  it('[もう 1 本]: IV・先物は同じ値で MA なし → EMA20 → SMA20、HV は 60 → 20 → 10 → 5 の元と違う N。拒む条件は同じ参照', () => {
    const f1: readonly CmpPick[] = [{ kind: 'fut', f: 'h' }];
    expect(cmpAddSibling(f1, 0)).toEqual([...f1, { kind: 'fut', f: 'h', ma: 'ema', p: 20 }]);
    const f2: readonly CmpPick[] = [{ kind: 'fut', ma: 'sma', p: 50 }];
    expect(cmpAddSibling(f2, 0)).toEqual([...f2, { kind: 'fut' }]);
    const h60: readonly CmpPick[] = [{ kind: 'hv', n: 60, ma: 'ema', p: 5 }];
    expect(cmpAddSibling(h60, 0)).toEqual([...h60, { kind: 'hv', n: 20 }]);
    const h20: readonly CmpPick[] = [{ kind: 'iv' }, { kind: 'hv', n: 20 }];
    expect(cmpAddSibling(h20, 1)).toEqual([...h20, { kind: 'hv', n: 60 }]);
    // 3 本ある
    const full: readonly CmpPick[] = [{ kind: 'iv' }, { kind: 'hv', n: 20 }, { kind: 'fut' }];
    expect(cmpAddSibling(full, 2)).toBe(full);
    // 同じ種類が 2 本ある
    const pair: readonly CmpPick[] = [{ kind: 'fut' }, { kind: 'fut', ma: 'ema', p: 20 }];
    expect(cmpAddSibling(pair, 0)).toBe(pair);
    // 範囲外
    expect(cmpAddSibling(f1, 3)).toBe(f1);
  });

  it('[外す]: i 番目を外す。最後の 1 本・範囲外は同じ参照', () => {
    const one: readonly CmpPick[] = [{ kind: 'iv' }];
    expect(cmpRemoveAt(one, 0)).toBe(one);
    const two: readonly CmpPick[] = [{ kind: 'iv' }, { kind: 'fut', ma: 'ema', p: 20 }];
    expect(cmpRemoveAt(two, 0)).toEqual([{ kind: 'fut', ma: 'ema', p: 20 }]);
    expect(cmpRemoveAt(two, 5)).toBe(two);
  });

  it('設定の変更: 正規形（終は省く・MA なしで期間も消す・MA の既定 20・SMA ⇄ EMA で期間を保つ）。重複・同じ値は同じ参照', () => {
    const ps: readonly CmpPick[] = [{ kind: 'fut' }, { kind: 'fut', ma: 'ema', p: 20 }];
    // 1 本目を EMA にすると 2 本目と同じ（EMA20）→ 同じ参照
    expect(cmpUpdateAt(ps, 0, { ma: 'ema' })).toBe(ps);
    expect(cmpUpdateAt(ps, 0, { ma: 'sma' })).toEqual([
      { kind: 'fut', ma: 'sma', p: 20 },
      { kind: 'fut', ma: 'ema', p: 20 },
    ]);
    expect(cmpUpdateAt(ps, 1, { p: 200 })).toEqual([
      { kind: 'fut' },
      { kind: 'fut', ma: 'ema', p: 200 },
    ]);
    const s200 = cmpUpdateAt(ps, 1, { p: 200 });
    expect(cmpUpdateAt(s200, 1, { ma: 'sma' })).toEqual([
      { kind: 'fut' },
      { kind: 'fut', ma: 'sma', p: 200 },
    ]);
    // MA なしにすると p も消える（1 本目と同じになる → 同じ参照）
    expect(cmpUpdateAt(ps, 1, { ma: null })).toBe(ps);
    expect(cmpUpdateAt(ps, 1, { ma: null, f: 'l' })).toEqual([
      { kind: 'fut' },
      { kind: 'fut', f: 'l' },
    ]);
    // 終に戻すと f を省く
    const hi: readonly CmpPick[] = [{ kind: 'iv', f: 'h' }];
    const back = cmpUpdateAt(hi, 0, { f: 'c' });
    expect(back).toEqual([{ kind: 'iv' }]);
    expect(Object.keys(back[0] as object)).toEqual(['kind']);
    // 同じ値
    expect(cmpUpdateAt(hi, 0, { f: 'h' })).toBe(hi);
    // MA なしの期間は効かない
    expect(cmpUpdateAt(hi, 0, { p: 50 })).toBe(hi);
    // HV の N（2 本目と同じ N は同じ参照）
    const hv: readonly CmpPick[] = [
      { kind: 'hv', n: 20 },
      { kind: 'hv', n: 60 },
    ];
    expect(cmpUpdateAt(hv, 0, { n: 60 })).toBe(hv);
    expect(cmpUpdateAt(hv, 0, { n: 5 })).toEqual([
      { kind: 'hv', n: 5 },
      { kind: 'hv', n: 60 },
    ]);
    // 結果は常に読める組
    for (const r of [cmpUpdateAt(ps, 0, { ma: 'sma' }), cmpUpdateAt(hv, 0, { n: 5 })])
      expect(cmpValidPicks([...r])).toBe(true);
  });

  it('系列の行の HV の日数: HV がちょうど 1 本のときだけ出し、N だけを替える（MA を保つ）', () => {
    const one: readonly CmpPick[] = [{ kind: 'iv' }, { kind: 'hv', n: 20, ma: 'ema', p: 50 }];
    expect(cmpHvN(one)).toBe(20);
    expect(cmpSetHvN(one, 60)).toEqual([{ kind: 'iv' }, { kind: 'hv', n: 60, ma: 'ema', p: 50 }]);
    const two: readonly CmpPick[] = [
      { kind: 'hv', n: 20 },
      { kind: 'hv', n: 60 },
    ];
    expect(cmpHvN(two)).toBeNull();
    expect(cmpSetHvN(two, 5)).toBe(two);
    expect(cmpHvN([{ kind: 'iv' }])).toBeNull();
    expect(cmpHvWindows([{ kind: 'hv', n: 60 }, { kind: 'iv' }, { kind: 'hv', n: 5 }])).toEqual([
      5, 60,
    ]);
    expect(
      cmpHvWindows([
        { kind: 'hv', n: 20 },
        { kind: 'hv', n: 20, ma: 'sma', p: 5 },
      ]),
    ).toEqual([20]);
  });
});

describe('比較の系列の設定: 名前とキー（#440 AC5）', () => {
  it('名前は 種類 + 終以外の値 + MA。短い名前は MA を S / E に縮める', () => {
    const cases: [CmpPick, string, string][] = [
      [{ kind: 'iv' }, 'IV', 'IV'],
      [{ kind: 'iv', f: 'h' }, 'IV 高', 'IV 高'],
      [{ kind: 'fut', ma: 'ema', p: 20 }, '先物 EMA20', '先物 E20'],
      [{ kind: 'fut', f: 'l', ma: 'sma', p: 200 }, '先物 安 SMA200', '先物 安 S200'],
      [{ kind: 'hv', n: 60, ma: 'ema', p: 5 }, 'HV60 EMA5', 'HV60 E5'],
      [{ kind: 'iv', f: 'o' }, 'IV 始', 'IV 始'],
    ];
    for (const [p, name, short] of cases) {
      expect(cmpDef(p).name).toBe(name);
      expect(cmpDef(p).short).toBe(short);
    }
  });

  it('キーは設定ごとに一意（#439 の既定の系列の iv・fut は同じ）', () => {
    expect(cmpPickKey({ kind: 'iv' })).toBe('iv');
    expect(cmpPickKey({ kind: 'fut' })).toBe('fut');
    expect(cmpPickKey({ kind: 'fut', f: 'h', ma: 'ema', p: 20 })).toBe('fut:h:ema20');
    expect(cmpPickKey({ kind: 'hv', n: 60 })).toBe('hv60');
    expect(cmpPickKey({ kind: 'hv', n: 60, ma: 'ema', p: 5 })).toBe('hv60:ema5');
    const all: CmpPick[] = [];
    for (const f of FIELDS)
      for (const ma of [undefined, 'sma', 'ema'] as const)
        for (const p of ma ? PERIODS : [undefined]) {
          const fp = f === 'c' ? {} : { f };
          const mp = ma && p ? { ma, p } : {};
          all.push({ kind: 'iv', ...fp, ...mp }, { kind: 'fut', ...fp, ...mp });
        }
    for (const n of [5, 10, 20, 60] as const)
      for (const ma of [undefined, 'sma', 'ema'] as const)
        for (const p of ma ? PERIODS : [undefined])
          all.push({ kind: 'hv', n, ...(ma && p ? { ma, p } : {}) });
    const keys = all.map(cmpPickKey);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('読み取りの行を色の見本だけにする（< 520px）のは、値か MA を持つ系列が 2 本以上のとき', () => {
    expect(cmpReadoutDense(cmpDefs([{ kind: 'iv' }, { kind: 'hv', n: 20 }, { kind: 'fut' }]))).toBe(
      false,
    );
    expect(cmpReadoutDense(cmpDefs([{ kind: 'fut' }, { kind: 'fut', ma: 'ema', p: 20 }]))).toBe(
      false,
    );
    expect(
      cmpReadoutDense(
        cmpDefs([
          { kind: 'iv', f: 'h', ma: 'sma', p: 200 },
          { kind: 'hv', n: 60, ma: 'ema', p: 200 },
          { kind: 'fut', f: 'l', ma: 'ema', p: 200 },
        ]),
      ),
    ).toBe(true);
  });

  it('保存の読み: ma と p は両方あるか両方無いか・候補の期間だけ・null は不正', () => {
    expect(cmpReadPicks([{ kind: 'fut', ma: 'ema' }])).toBeNull();
    expect(cmpReadPicks([{ kind: 'fut', p: 20 }])).toBeNull();
    expect(cmpReadPicks([{ kind: 'fut', ma: 'ema', p: 15 }])).toBeNull();
    expect(cmpReadPicks([{ kind: 'fut', ma: 'wma', p: 20 }])).toBeNull();
    expect(cmpReadPicks([{ kind: 'fut', ma: null, p: null }])).toBeNull();
    expect(cmpReadPicks([{ kind: 'hv', n: 20, ma: 'sma', p: 200 }])).toEqual([
      { kind: 'hv', n: 20, ma: 'sma', p: 200 },
    ]);
    expect(
      sameCmpPicks([{ kind: 'fut', ma: 'ema', p: 20 }], [{ kind: 'fut', ma: 'ema', p: 50 }]),
    ).toBe(false);
  });
});

describe('#440 レビュー N1: 設定のブロックの安定した id（cmpBlockIds）', () => {
  const seq = (start: number) => {
    let n = start;
    return () => n++;
  };
  const fut: CmpPick = { kind: 'fut' };
  const futE: CmpPick = { kind: 'fut', ma: 'ema', p: 20 };
  const iv: CmpPick = { kind: 'iv' };
  it('1 本の設定を変えても（本数が同じ）全部の id を継ぐ', () => {
    const prev = [iv, fut];
    const next = cmpUpdateAt(prev, 1, { f: 'h' });
    expect(next).not.toBe(prev);
    expect(cmpBlockIds(prev, [7, 8], next, seq(100))).toEqual([7, 8]);
  });
  it('同じ種類の 1 本目を外すと、残った 2 本目は自分の id のまま（外したブロックの id を継がない）', () => {
    const prev = [fut, futE, iv];
    const next = cmpRemoveAt(prev, 0);
    expect(next).toEqual([futE, iv]);
    expect(cmpBlockIds(prev, [1, 2, 3], next, seq(100))).toEqual([2, 3]);
  });
  it('足した系列は新しい id、ほかは継ぐ', () => {
    const prev = [fut, iv];
    const next = cmpAddSibling(prev, 0);
    const ids = cmpBlockIds(prev, [1, 2], next, seq(100));
    expect(ids).toHaveLength(3);
    expect(ids[next.indexOf(fut)]).toBe(1);
    expect(ids[next.indexOf(iv)]).toBe(2);
    expect(ids.filter((id) => id >= 100)).toHaveLength(1);
  });
});

describe('#439 レビュー N8 / #440 レビュー B1: 読み込み中の値の字（compare.css に規則が残っている）', () => {
  const fs = (
    globalThis as unknown as {
      process: { getBuiltinModule(id: 'node:fs'): { readFileSync(p: URL, enc: 'utf8'): string } };
    }
  ).process.getBuiltinModule('node:fs');
  it('.cmp-ro > .v.pending は弱い字（--ink-3）・本文の字体', () => {
    const css = fs.readFileSync(new URL('../../ui/next/css/compare.css', import.meta.url), 'utf8');
    const m = /\.cmp-ro > \.v\.pending \{([^}]*)\}/.exec(css);
    expect(m).not.toBeNull();
    expect(m?.[1]).toContain('color: var(--ink-3)');
    expect(m?.[1]).toContain('font-family: var(--font)');
  });
});

describe('#451: 先物の口が指数の足（日経225 の値）のときの系列名', () => {
  const pick: CmpPick = { kind: 'fut', ma: 'ema', p: 20 };
  it('index → 「日経225 の値」（全文と縮めた形・EMA20 付き）。キー・単位・色は同じ', () => {
    const fut = cmpDef(pick, false);
    const idx = cmpDef(pick, false, cmpFutName('index'));
    expect(cmpFutName('index')).toBe('日経225 の値');
    expect(idx.name).toBe('日経225 の値 EMA20');
    expect(idx.short).toBe('日経225 の値 E20');
    expect({ ...idx, name: fut.name, short: fut.short }).toEqual(fut);
    expect(cmpDef({ kind: 'fut' }, false, cmpFutName('index')).name).toBe('日経225 の値');
  });

  it('future → 「先物」（今と同じ）。cmpDefs も名前だけ替える', () => {
    expect(cmpFutName('future')).toBe('先物');
    expect(cmpDef(pick, false, cmpFutName('future'))).toEqual(cmpDef(pick));
    expect(cmpDef(pick).name).toBe('先物 EMA20');
    expect(cmpDef(pick).short).toBe('先物 E20');
    const ps: CmpPick[] = [{ kind: 'iv' }, { kind: 'fut' }, pick, { kind: 'hv', n: 20 }];
    const plain = cmpDefs(ps);
    const idx = cmpDefs(ps, cmpFutName('index'));
    expect(idx.map((d) => d.name)).toEqual(['IV', '日経225 の値', '日経225 の値 EMA20', 'HV20']);
    expect(idx.map((d) => [d.key, d.unit, d.cls, d.thin])).toEqual(
      plain.map((d) => [d.key, d.unit, d.cls, d.thin]),
    );
    expect(cmpDefs(ps, cmpFutName('future'))).toEqual(plain);
  });
});

describe('#451: 指数の足の名前は長いので、もっと狭い段（< 350px）でも色の見本と値だけ', () => {
  const all3 = cmpDefs(
    [{ kind: 'iv' }, { kind: 'hv', n: 20 }, { kind: 'fut' }],
    cmpFutName('index'),
  );
  it('先物の口が index で先物の系列があるときだけ', () => {
    expect(cmpReadoutLongName(all3, 'index')).toBe(true);
    expect(cmpReadoutLongName(all3, 'future')).toBe(false);
    expect(cmpReadoutLongName(cmpDefs([{ kind: 'iv' }, { kind: 'hv', n: 20 }]), 'index')).toBe(
      false,
    );
    // < 520px の dense の規則は変えない（指数の足でも 3 本の終値だけなら dense ではない）
    expect(cmpReadoutDense(all3)).toBe(false);
  });
});
