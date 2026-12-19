/**
 * #441: 比較のパネルの銘柄の系列（ui/view/compare.ts の銘柄の分岐と ui/view/compareOpt.ts）。線（値段・IV・MA）・単位と軸・
 * 横軸の揃え（1h・1d・週足）・足の対象外・確定前・規則と操作・名前とキー・読み込みの待ち。
 * 値はすべて架空（合成の足・合成の板。日付も架空の 2030 年）。
 */
import { describe, expect, it } from 'vitest';
import type { Chain, OptBar, OptionBarsData } from '../../data';
import { sma } from '../../model/technicals';
import {
  CMP_OPT_TF_NOTE,
  CMP_PENDING_TEXT,
  type CmpOptIn,
  type CmpPick,
  cmpAddSibling,
  cmpAxes,
  cmpAxis,
  cmpCanAdd,
  cmpChartModel,
  cmpDef,
  cmpDefs,
  cmpLines,
  cmpNeeds,
  cmpOptPorts,
  cmpOptTf,
  cmpPickKey,
  cmpReadout,
  cmpReadoutDense,
  cmpReadPicks,
  cmpStatus,
  cmpToggle,
  cmpUnitTag,
  cmpUpdateAt,
} from '../../ui/view/compare';
import {
  CMP_OPT_WAIT_MS,
  type CmpOptBoard,
  cmpAddOpt,
  cmpAddOptReason,
  cmpOptBarsOf,
  cmpOptBoard,
  cmpOptEvict,
  cmpOptInProgress,
  cmpOptMonthPatch,
  cmpOptOnBoard,
  cmpOptToLoad,
  cmpOptWaitMs,
} from '../../ui/view/compareOpt';
import { optQuoteIv, optResampleWeekly } from '../../ui/view/optHistory';

const NONE = new Set<string>();
const jst = (s: string) => Date.parse(`${s}+09:00`) / 1000;
const DAY = 86400;
const LTD = '2030-12-12';
const PUT: CmpPick = { kind: 'opt', ltd: LTD, k: 30_000, type: 'put' };
const PUT_IV: CmpPick = { kind: 'opt', ltd: LTD, k: 30_000, type: 'put', v: 'iv' };
const CALL: CmpPick = { kind: 'opt', ltd: LTD, k: 28_000, type: 'call' };

/** 気配のある足（mid の o/h/l/c・bid ≤ ask・気配の IV。値は式で決まる架空の値） */
function quoted(t: number, v: number, iv: number | null = 20 + v / 100): OptBar {
  return {
    t,
    o: v,
    h: v + 5,
    l: v - 5,
    c: v + 1,
    bid: v - 2,
    ask: v + 2,
    bidIv: iv === null ? null : iv - 0.5,
    askIv: iv === null ? null : iv + 0.5,
    trade: null,
    tradeIv: null,
  };
}
/** 約定だけの足（気配なし） */
function tradeOnly(t: number, v: number): OptBar {
  return {
    t,
    o: null,
    h: null,
    l: null,
    c: null,
    bid: null,
    ask: null,
    bidIv: null,
    askIv: null,
    trade: v,
    tradeIv: 21,
  };
}
/** 平日の日足の t（from から n 本。00:00 JST） */
function weekdays(n: number, from = '2030-01-07'): number[] {
  const out: number[] = [];
  let t = jst(`${from}T00:00:00`);
  while (out.length < n) {
    const wd = new Date((t + 9 * 3600) * 1000).getUTCDay();
    if (wd !== 0 && wd !== 6) out.push(t);
    t += DAY;
  }
  return out;
}
const ivBar = (t: number, v = 18) => ({ t, o: v, h: v, l: v, c: v });
const data = (bars: OptBar[], tf: '1h' | '1d' = '1d'): OptionBarsData => ({
  ltd: LTD,
  k: 30_000,
  type: 'put',
  tf,
  lastAt: bars.length ? (bars[bars.length - 1] as OptBar).t : null,
  bars,
});
const port = (p: CmpPick) => cmpDef(p).opt?.port as string;
const optIn = (p: CmpPick, bars: readonly OptBar[], inProgress = false) =>
  new Map<string, CmpOptIn>([[port(p), { bars, inProgress }]]);

/** 合成の板の要約（2 限月。行使価格は 250 刻みの架空の値） */
const BOARD: CmpOptBoard = {
  monthId: '2030-12',
  months: [
    { id: '2030-11', ltd: '2030-11-07', ks: [29_000, 29_500, 30_000, 30_500], atmK: 29_500 },
    { id: '2030-12', ltd: LTD, ks: [27_750, 28_000, 28_250, 30_000, 31_000], atmK: 28_250 },
  ],
};

describe('#441 銘柄の線（AC1）', () => {
  it('値段は気配の中値の足の f、IV は気配の IV の中値。約定だけの足は並びから除き、線はそこで切れる', () => {
    const ts = weekdays(6);
    const raw = [
      quoted(ts[0] as number, 100),
      quoted(ts[1] as number, 110),
      tradeOnly(ts[2] as number, 120),
      quoted(ts[3] as number, 130),
      quoted(ts[4] as number, 140, null),
      quoted(ts[5] as number, 150),
    ];
    const bars = cmpOptBarsOf(data(raw), '1d');
    expect(bars.map((b) => b.t)).toEqual([ts[0], ts[1], ts[3], ts[4], ts[5]]);
    const picks: CmpPick[] = [{ ...PUT, f: 'l' }, PUT_IV];
    const defs = cmpDefs(picks);
    const axis = cmpAxis(null, null, [{ port: port(PUT), bars }], '1d');
    expect(axis.bars.map((b) => b.t)).toEqual(bars.map((b) => b.t));
    const [price, iv] = cmpLines({
      axis,
      tf: '1d',
      defs,
      iv: null,
      fut: null,
      hv: null,
      opt: optIn(PUT, bars),
      nonTradingDays: NONE,
    });
    expect([...(price?.values ?? [])]).toEqual([95, 105, 125, 135, 145]);
    // 約定だけの足（ts[2]）は並びに無い = 時間の欠けで区間が割れる
    expect(price?.seg[1]).not.toBe(price?.seg[2]);
    expect([...(iv?.values ?? [])].map((v) => (Number.isNaN(v) ? null : v))).toEqual([
      optQuoteIv(bars[0] as OptBar),
      optQuoteIv(bars[1] as OptBar),
      optQuoteIv(bars[2] as OptBar),
      null,
      optQuoteIv(bars[4] as OptBar),
    ]);
    // IV の値の無い足で切れる
    expect(iv?.seg[3]).toBe(-1);
    expect(iv?.seg[4]).not.toBe(iv?.seg[2]);
  });

  it('IV に f は不正（保存）。週足の値は optResampleWeekly の値', () => {
    expect(cmpReadPicks([{ ...PUT_IV, f: 'h' }])).toBeNull();
    const ts = weekdays(10);
    const raw = ts.map((t, i) => quoted(t, 100 + i * 10));
    const w = cmpOptBarsOf(data(raw), '1w');
    expect(w).toEqual(optResampleWeekly(raw));
    expect(w).toHaveLength(2);
  });

  it('足の対象外・口が無い・読めていない → 値なし', () => {
    const ts = weekdays(3);
    const bars = ts.map((t) => quoted(t, 100));
    const axis = cmpAxis(null, null, [{ port: port(PUT), bars }], '1d');
    const base = {
      axis,
      defs: cmpDefs([PUT]),
      iv: null,
      fut: null,
      hv: null,
      nonTradingDays: NONE,
    };
    for (const tf of ['1m', '5m', '15m', '4h', '1M'] as const) {
      const [l] = cmpLines({ ...base, tf, opt: optIn(PUT, bars) });
      expect([...(l?.values ?? [])].every(Number.isNaN)).toBe(true);
    }
    const [none] = cmpLines({ ...base, tf: '1d', opt: null });
    expect([...(none?.values ?? [])].every(Number.isNaN)).toBe(true);
  });
});

describe('#441 単位と軸（AC2）', () => {
  it('値段は OP円（札「OP 円」）、IV は %。左右は % → 円 → OP円 の順', () => {
    expect(cmpDef(PUT).unit).toBe('OP円');
    expect(cmpDef(PUT_IV).unit).toBe('%');
    expect(cmpDef(PUT).cls).toBe('opt');
    expect(cmpUnitTag('OP円')).toBe('OP 円');
    expect(cmpUnitTag('%')).toBe('%');
    expect(cmpAxes(cmpDefs([PUT, { kind: 'iv' }]))).toEqual({ left: '%', right: 'OP円' });
    expect(cmpAxes(cmpDefs([PUT, { kind: 'fut' }]))).toEqual({ left: '円', right: 'OP円' });
    expect(cmpAxes(cmpDefs([PUT_IV, { kind: 'fut' }]))).toEqual({ left: '%', right: '円' });
    expect(cmpAxes(cmpDefs([PUT]))).toEqual({ left: 'OP円', right: null });
  });

  it('IV + 先物 + 銘柄の値段（単位 3 種）は足せない', () => {
    expect(cmpCanAdd(cmpDefs([{ kind: 'iv' }, { kind: 'fut' }]), cmpDef(PUT))).toBe(false);
    expect(cmpCanAdd(cmpDefs([{ kind: 'iv' }, { kind: 'fut' }]), cmpDef(PUT_IV))).toBe(true);
  });

  it('2 軸の単位の札の右は「OP 円」', () => {
    const ts = weekdays(5);
    const bars = ts.map((t, i) => quoted(t, 100 + i));
    const iv = ts.map((t) => ivBar(t));
    const picks: CmpPick[] = [{ kind: 'iv' }, PUT];
    const defs = cmpDefs(picks);
    const axis = cmpAxis(iv, null, [{ port: port(PUT), bars }], '1d');
    const lines = cmpLines({
      axis,
      tf: '1d',
      defs,
      iv: { bars: iv, inProgress: false },
      fut: null,
      hv: null,
      opt: optIn(PUT, bars),
      nonTradingDays: NONE,
    });
    const m = cmpChartModel({
      axis,
      tf: '1d',
      lines,
      axes: cmpAxes(defs),
      viewport: [0, 4],
      width: 400,
      height: 200,
    });
    expect(m.unitTags.map((t) => t.text)).toEqual(['%', 'OP 円']);
  });
});

describe('#441 移動平均（AC3）', () => {
  it('値段 / IV × SMA / EMA は値のある足を詰めた並びに掛けた値。IV の値の無い足をまたいで数え、その足で線は切れる', () => {
    const ts = weekdays(30);
    const bars = ts.map((t, i) => quoted(t, 100 + 3 * i, i === 12 ? null : 18 + Math.sin(i)));
    const picks: CmpPick[] = [
      { ...PUT, ma: 'sma', p: 5 },
      { ...PUT_IV, ma: 'sma', p: 5 },
    ];
    const axis = cmpAxis(null, null, [{ port: port(PUT), bars }], '1d');
    const [pl, il] = cmpLines({
      axis,
      tf: '1d',
      defs: cmpDefs(picks),
      iv: null,
      fut: null,
      hv: null,
      opt: optIn(PUT, bars),
      nonTradingDays: NONE,
    });
    const pexp = sma(
      bars.map((b) => b.c as number),
      5,
    );
    pexp.forEach((v, i) => {
      if (v === null) expect(Number.isNaN(pl?.values[i] as number)).toBe(true);
      else expect(pl?.values[i]).toBe(v);
    });
    const ivs = bars.map(optQuoteIv);
    const packed = ivs.filter((v): v is number => v !== null);
    const iexp = sma(packed, 5);
    let q = 0;
    ivs.forEach((v, i) => {
      if (v === null) {
        expect(Number.isNaN(il?.values[i] as number)).toBe(true);
        return;
      }
      const e = iexp[q++];
      if (e === null || e === undefined) expect(Number.isNaN(il?.values[i] as number)).toBe(true);
      else expect(il?.values[i]).toBe(e);
    });
    // ウォームアップ（先頭 4 本）は値なし。12 本目の前後で区間が違う
    expect(Number.isNaN(il?.values[3] as number)).toBe(true);
    expect(il?.seg[11]).not.toBe(il?.seg[13]);
    expect(Number.isNaN(il?.values[13] as number)).toBe(false);
  });
});

describe('#441 横軸の揃え（AC4）', () => {
  it('1h・1d で IV と銘柄の同じ t が同じ index', () => {
    for (const step of [3600, DAY]) {
      const t0 = jst('2030-01-07T09:00:00');
      const iv = Array.from({ length: 10 }, (_, i) => ivBar(t0 + i * step));
      const bars = Array.from({ length: 6 }, (_, i) => quoted(t0 + (i + 3) * step, 100));
      const axis = cmpAxis(iv, null, [{ port: 'a', bars }]);
      expect(axis.bars).toHaveLength(10);
      const idx = axis.opt.get('a')?.idx;
      expect([...(idx ?? [])]).toEqual([3, 4, 5, 6, 7, 8]);
      expect(axis.at.iv?.[5]).toBe(5);
    }
  });

  it('週足: 銘柄の週の最初の日足が火曜でも、IV の週足と同じ本数・同じ位置', () => {
    const mondays: [number, number] = [jst('2030-01-07T00:00:00'), jst('2030-01-14T00:00:00')];
    const iv = mondays.map((t) => ivBar(t));
    const raw = [
      quoted(mondays[0] + DAY, 100),
      quoted(mondays[0] + 2 * DAY, 110),
      quoted(mondays[1] + DAY, 120),
    ];
    const bars = cmpOptBarsOf(data(raw), '1w');
    const axis = cmpAxis(iv, null, [{ port: 'a', bars }], '1w');
    expect(axis.bars.map((b) => b.t)).toEqual(mondays);
    expect([...(axis.opt.get('a')?.idx ?? [])]).toEqual([0, 1]);
    // 揃えなければ 4 本になる（揃えの効き目）
    expect(cmpAxis(iv, null, [{ port: 'a', bars }], '1d').bars).toHaveLength(4);
  });

  it('週足: IV・先物が無く銘柄 2 口だけで、週の最初の日足が月曜と火曜に分かれても同じ週は 1 本（レビュー B1）', () => {
    const mondays = [
      jst('2030-01-07T00:00:00'),
      jst('2030-01-14T00:00:00'),
      jst('2030-01-21T00:00:00'),
    ];
    const a = cmpOptBarsOf(data(mondays.map((t, i) => quoted(t, 100 + i))), '1w');
    const b = cmpOptBarsOf(data(mondays.map((t, i) => quoted(t + DAY, 200 + i))), '1w');
    expect(a).toHaveLength(3);
    expect(b).toHaveLength(3);
    const axis = cmpAxis(
      null,
      null,
      [
        { port: 'a', bars: a },
        { port: 'b', bars: b },
      ],
      '1w',
    );
    expect(axis.bars).toHaveLength(3);
    // 先の口（a）の t を使う。どちらの口も同じ index
    expect(axis.bars.map((x) => x.t)).toEqual(mondays);
    expect([...(axis.opt.get('a')?.idx ?? [])]).toEqual([0, 1, 2]);
    expect([...(axis.opt.get('b')?.idx ?? [])]).toEqual([0, 1, 2]);
    // 揃えなければ 6 本
    expect(
      cmpAxis(
        null,
        null,
        [
          { port: 'a', bars: a },
          { port: 'b', bars: b },
        ],
        '1d',
      ).bars,
    ).toHaveLength(6);
  });

  it('2 引数は #439 と同じ結果（銘柄の口は空）。銘柄だけなら横軸は銘柄の足', () => {
    const iv = [ivBar(10), ivBar(20)];
    const fut = [ivBar(15), ivBar(20)];
    const a = cmpAxis(iv, fut);
    expect(a.bars.map((b) => b.t)).toEqual([10, 15, 20]);
    expect([...(a.at.iv ?? [])]).toEqual([0, -1, 1]);
    expect(a.opt.size).toBe(0);
    const bars = [quoted(5, 1), quoted(25, 2)];
    expect(cmpAxis(null, null, [{ port: 'a', bars }]).bars.map((b) => b.t)).toEqual([5, 25]);
  });

  it('HV + 銘柄（先物なし）は IV の足を横軸に読む。値段と IV は 1 つの口', () => {
    expect(cmpNeeds([{ kind: 'hv', n: 20 }, PUT]).iv).toBe(true);
    expect(cmpNeeds([PUT]).iv).toBe(false);
    expect(cmpOptPorts([PUT, PUT_IV, CALL], '1d').map((x) => x.port)).toEqual([
      `${LTD}|30000|put`,
      `${LTD}|28000|call`,
    ]);
  });
});

describe('#441 足の対象外・確定前（AC5）', () => {
  it('1m / 5m / 15m / 4h / 1M は口が空・注記。銘柄だけなら empty', () => {
    for (const tf of ['1m', '5m', '15m', '4h', '1M'] as const) {
      expect(cmpOptTf(tf)).toBeNull();
      expect(cmpOptPorts([PUT], tf)).toEqual([]);
    }
    for (const tf of ['1h', '1d', '1w'] as const) expect(cmpOptTf(tf)).toBe(tf);
    expect(cmpStatus([], 0, CMP_OPT_TF_NOTE)).toEqual({
      kind: 'empty',
      failedNames: [],
      leftFailed: false,
      busy: null,
      note: CMP_OPT_TF_NOTE,
    });
    const ok = { hasData: true, loading: false, failed: false, failedSide: null };
    const s = cmpStatus([{ name: 'IV', axis: true, ...ok }], 5, CMP_OPT_TF_NOTE);
    expect(s.kind).toBe('ready');
    expect(s.note).toBe(CMP_OPT_TF_NOTE);
    expect(cmpStatus([{ name: 'IV', axis: true, ...ok }], 5).note).toBeUndefined();
  });

  it('cmpOptInProgress: 1h / 1d / 1w × 期間に入る / 入らない × 取引最終日の前 / 後、夜間は翌取引日', () => {
    const h = jst('2030-12-10T10:00:00');
    expect(cmpOptInProgress(h, '1h', h + 1800, LTD, NONE)).toBe(true);
    expect(cmpOptInProgress(h, '1h', h + 3600, LTD, NONE)).toBe(false);
    const d = jst('2030-12-10T00:00:00');
    expect(cmpOptInProgress(d, '1d', jst('2030-12-10T14:00:00'), LTD, NONE)).toBe(true);
    // 夜間（17:00 以降）は翌取引日 = 12-10 の日足は確定
    expect(cmpOptInProgress(d, '1d', jst('2030-12-10T20:00:00'), LTD, NONE)).toBe(false);
    expect(cmpOptInProgress(d + DAY, '1d', jst('2030-12-10T20:00:00'), LTD, NONE)).toBe(true);
    // 週足: 同じ週（月曜 12-09 の週）
    const mon = jst('2030-12-09T00:00:00');
    expect(cmpOptInProgress(mon, '1w', jst('2030-12-11T10:00:00'), LTD, NONE)).toBe(true);
    expect(cmpOptInProgress(mon, '1w', jst('2030-12-16T10:00:00'), '2030-12-20', NONE)).toBe(false);
    // 取引最終日を過ぎた銘柄の最後の足は確定
    const last = jst('2030-12-12T00:00:00');
    expect(cmpOptInProgress(last, '1d', jst('2030-12-12T14:00:00'), LTD, NONE)).toBe(true);
    expect(cmpOptInProgress(last, '1w', jst('2030-12-13T10:00:00'), LTD, NONE)).toBe(false);
    expect(cmpOptInProgress(null, '1d', d, LTD, NONE)).toBe(false);
    expect(cmpOptInProgress(d, '1d', null, LTD, NONE)).toBe(false);
    expect(cmpOptInProgress(d, '4h', d, LTD, NONE)).toBe(false);
  });

  it('確定前の点は口の右端の足', () => {
    const ts = weekdays(4);
    const bars = ts.map((t) => quoted(t, 100));
    const axis = cmpAxis(null, null, [{ port: port(PUT), bars }], '1d');
    const [l] = cmpLines({
      axis,
      tf: '1d',
      defs: cmpDefs([PUT]),
      iv: null,
      fut: null,
      hv: null,
      opt: optIn(PUT, bars, true),
      nonTradingDays: NONE,
    });
    expect([...(l?.prog ?? [])]).toEqual([0, 0, 0, 1]);
  });
});

describe('#441 規則と操作（AC6）', () => {
  it('[銘柄を足す]: 選んでいる限月の ATM の call 値段 → put 値段 → call IV → put IV。押せないときは同じ参照と理由', () => {
    const a = cmpAddOpt([{ kind: 'iv' }], BOARD);
    expect(a.at(-1)).toEqual({ kind: 'opt', ltd: LTD, k: 28_250, type: 'call' });
    // IV + 先物 → 値段は単位 3 種 = IV の call
    const b = cmpAddOpt([{ kind: 'iv' }, { kind: 'fut' }], BOARD);
    expect(b.at(-1)).toEqual({ kind: 'opt', ltd: LTD, k: 28_250, type: 'call', v: 'iv' });
    // 既に call 値段がある → put 値段
    const c = cmpAddOpt([{ kind: 'opt', ltd: LTD, k: 28_250, type: 'call' }], BOARD);
    expect(c.at(-1)).toEqual({ kind: 'opt', ltd: LTD, k: 28_250, type: 'put' });
    const full: CmpPick[] = [{ kind: 'iv' }, { kind: 'fut' }, { kind: 'hv', n: 20 }];
    expect(cmpAddOpt(full, BOARD)).toBe(full);
    expect(cmpAddOptReason(full, BOARD)).toContain('これ以上重ねられません');
    const ps: CmpPick[] = [{ kind: 'iv' }];
    expect(cmpAddOpt(ps, null)).toBe(ps);
    expect(cmpAddOptReason(ps, null)).toBe('板がありません');
    const noAtm: CmpOptBoard = {
      ...BOARD,
      months: BOARD.months.map((m) => ({ ...m, atmK: null })),
    };
    expect(cmpAddOpt(ps, noAtm)).toBe(ps);
    expect(cmpAddOptReason(ps, noAtm)).toBe('ATM が決まりません');
    expect(cmpAddOptReason(ps, BOARD)).toBeNull();
    // 選んでいる限月が板に無ければ先頭
    expect(cmpAddOpt(ps, { ...BOARD, monthId: '2031-01' }).at(-1)).toMatchObject({
      ltd: '2030-11-07',
      k: 29_500,
    });
  });

  it('限月を替える: 同じ行使価格、無ければ最も近い（同じ距離は小さい方）', () => {
    expect(cmpOptMonthPatch(BOARD, { k: 30_000 }, '2030-11')).toEqual({
      ltd: '2030-11-07',
      k: 30_000,
    });
    expect(cmpOptMonthPatch(BOARD, { k: 28_250 }, '2030-11')).toEqual({
      ltd: '2030-11-07',
      k: 29_000,
    });
    expect(cmpOptMonthPatch(BOARD, { k: 29_750 }, '2030-11')).toEqual({
      ltd: '2030-11-07',
      k: 29_500,
    });
    expect(cmpOptMonthPatch(BOARD, { k: 30_000 }, '2031-01')).toBeNull();
    expect(cmpOptMonthPatch(null, { k: 30_000 }, '2030-11')).toBeNull();
    const ps = [PUT];
    const mp = cmpOptMonthPatch(BOARD, PUT as { k: number }, '2030-11');
    expect(cmpUpdateAt(ps, 0, mp ?? {})[0]).toEqual({ ...PUT, ltd: '2030-11-07' });
  });

  it('板の上の位置（板に無い銘柄は null）', () => {
    expect(cmpOptOnBoard(BOARD, { ltd: LTD, k: 30_000 })).toMatchObject({ index: 3 });
    expect(cmpOptOnBoard(BOARD, { ltd: LTD, k: 30_250 })).toBeNull();
    expect(cmpOptOnBoard(BOARD, { ltd: '2030-10-09', k: 30_000 })).toBeNull();
    expect(cmpOptOnBoard(null, { ltd: LTD, k: 30_000 })).toBeNull();
  });

  it('値段 ⇄ IV・C/P・行使価格。単位 3 種になる・重複は同じ参照。IV にすると f は消える', () => {
    const ps: CmpPick[] = [{ ...PUT, f: 'h' }];
    expect(cmpUpdateAt(ps, 0, { v: 'iv' })[0]).toEqual(PUT_IV);
    expect(cmpUpdateAt([PUT_IV], 0, { f: 'h' })).toEqual([PUT_IV]);
    expect(cmpUpdateAt([PUT_IV], 0, { v: 'price' })[0]).toEqual(PUT);
    expect(cmpUpdateAt([PUT], 0, { type: 'call' })[0]).toEqual({ ...PUT, type: 'call' });
    expect(cmpUpdateAt([PUT], 0, { k: 31_000 })[0]).toEqual({ ...PUT, k: 31_000 });
    // IV + 先物 + 銘柄の IV → 値段にすると単位 3 種
    const three: CmpPick[] = [{ kind: 'iv' }, { kind: 'fut' }, PUT_IV];
    expect(cmpUpdateAt(three, 2, { v: 'price' })).toBe(three);
    // 同じ銘柄の重複
    const two: CmpPick[] = [PUT, { ...PUT, k: 31_000 }];
    expect(cmpUpdateAt(two, 1, { k: 30_000 })).toBe(two);
    // 銘柄以外に v・k は効かない
    const iv: CmpPick[] = [{ kind: 'iv' }];
    expect(cmpUpdateAt(iv, 0, { v: 'iv', k: 1 })).toBe(iv);
    // 種類のトグルに銘柄は無い
    expect(cmpToggle(iv, 'opt')).toBe(iv);
  });

  it('[もう 1 本]: 同じ銘柄・同じ値で MA なし → EMA20 → SMA20、通らなければもう片方の値（MA なし）', () => {
    expect(cmpAddSibling([PUT], 0).at(-1)).toEqual({ ...PUT, ma: 'ema', p: 20 });
    expect(cmpAddSibling([{ ...PUT, f: 'l', ma: 'ema', p: 20 }], 0).at(-1)).toEqual({
      ...PUT,
      f: 'l',
    });
    // IV + 先物 + 銘柄の IV（3 本）→ 足せない
    const three: CmpPick[] = [{ kind: 'iv' }, { kind: 'fut' }, PUT_IV];
    expect(cmpAddSibling(three, 2)).toBe(three);
    // 先物 + 銘柄の値段 → 同じ値の MA（単位は変わらない）
    expect(cmpAddSibling([{ kind: 'fut' }, PUT], 1).at(-1)).toEqual({ ...PUT, ma: 'ema', p: 20 });
    // 同じ種類 2 本まで（銘柄 2 本で 3 本目は足せない）
    const twoOpt: CmpPick[] = [PUT, CALL];
    expect(cmpAddSibling(twoOpt, 0)).toBe(twoOpt);
    expect(cmpCanAdd(cmpDefs(twoOpt), cmpDef(PUT_IV))).toBe(false);
  });

  it('名前・縮めた形・キー（一意）・dense の判定', () => {
    expect(cmpDef(PUT).name).toBe('12月限 30,000P');
    expect(cmpDef({ ...PUT, f: 'l', ma: 'sma', p: 200 }).name).toBe('12月限 30,000P 安 SMA200');
    const civ: CmpPick = { ...CALL, v: 'iv', ma: 'ema', p: 20 };
    expect(cmpDef(civ).name).toBe('12月限 28,000C IV EMA20');
    expect(cmpDef({ ...PUT_IV, ma: 'ema', p: 20 }).short).toBe('30,000P IV E20');
    expect(cmpPickKey({ ...PUT, f: 'l', ma: 'sma', p: 200 })).toBe(`opt:${LTD}:30000:P:l:sma200`);
    expect(cmpPickKey(civ)).toBe(`opt:${LTD}:28000:C:iv:ema20`);
    const all: CmpPick[] = [
      PUT,
      PUT_IV,
      CALL,
      { ...PUT, f: 'h' },
      { ...PUT, ma: 'sma', p: 20 },
      { ...PUT_IV, ma: 'sma', p: 20 },
      { ...PUT, ltd: '2030-11-07' },
    ];
    expect(new Set(all.map(cmpPickKey)).size).toBe(all.length);
    // 往復（正規形 → 保存 → 読む）
    for (const p of all) expect(cmpReadPicks([p])).toEqual([p]);
    expect(cmpReadoutDense(cmpDefs([PUT, { kind: 'iv' }]))).toBe(false);
    expect(cmpReadoutDense(cmpDefs([PUT, CALL]))).toBe(true);
    expect(cmpReadoutDense(cmpDefs([PUT, { kind: 'fut', f: 'h' }]))).toBe(true);
  });

  it('読み取り: 銘柄の口が読み中の系列は系列のキーで「…」', () => {
    const iv = [ivBar(10)];
    const picks: CmpPick[] = [{ kind: 'iv' }, PUT];
    const defs = cmpDefs(picks);
    const axis = cmpAxis(iv, null);
    const lines = cmpLines({
      axis,
      tf: '1d',
      defs,
      iv: { bars: iv, inProgress: false },
      fut: null,
      hv: null,
      opt: null,
      nonTradingDays: NONE,
    });
    const ro = cmpReadout(axis, '1d', defs, lines, null, new Set([cmpPickKey(PUT)]));
    expect(ro.items.map((x) => x.text)).toEqual(['18.00', CMP_PENDING_TEXT]);
  });

  it('読み込みの状態: 銘柄 2 口の片方だけ失敗 → その名前だけ', () => {
    const ok = { hasData: true, loading: false, failed: false, failedSide: null };
    const s = cmpStatus(
      [
        { name: '12月限 30,000P', axis: true, ...ok },
        { name: '12月限 28,000C', axis: true, ...ok, hasData: false, failed: true },
      ],
      5,
    );
    expect(s.kind).toBe('ready');
    expect(s.failedNames).toEqual(['12月限 28,000C']);
  });
});

describe('#441 板の要約と読み込みの待ち', () => {
  it('cmpOptBoard: 行使価格は昇順・重複なし、ATM は基準の pick。板が無い・限月 0 本は null', () => {
    const chain = {
      months: [
        {
          id: '2030-12',
          lastTradingDay: LTD,
          rows: [{ k: 30_000 }, { k: 29_000 }, { k: 30_000 }],
          atm: { A: { pick: { k: 29_000 } }, B: { pick: null } },
        },
      ],
    } as unknown as Chain;
    expect(cmpOptBoard(chain, '2030-12', 'A')).toEqual({
      monthId: '2030-12',
      months: [{ id: '2030-12', ltd: LTD, ks: [29_000, 30_000], atmK: 29_000 }],
    });
    expect(cmpOptBoard(chain, 'x', 'B')?.months[0]?.atmK).toBeNull();
    expect(cmpOptBoard(chain, 'x', 'B')?.monthId).toBe('2030-12');
    expect(cmpOptBoard(null, '2030-12', 'A')).toBeNull();
    expect(cmpOptBoard({ months: [] } as unknown as Chain, '', 'A')).toBeNull();
  });

  it('待ち: 口の集合が変わってから 400 ms。読むのはまだ無いキーだけ（重複なし）', () => {
    expect(CMP_OPT_WAIT_MS).toBe(400);
    expect(cmpOptWaitMs(null, 1000)).toBe(0);
    expect(cmpOptWaitMs(1000, 1100)).toBe(300);
    expect(cmpOptWaitMs(1000, 1500)).toBe(0);
    const has = new Set(['a']);
    expect(cmpOptToLoad(['a', 'b', 'b', 'c'], (k) => has.has(k))).toEqual(['b', 'c']);
  });

  it('追い出し: 上限を超えた分を古い順に、今の口のキーは飛ばす（レビュー N1）', () => {
    const keys = ['k1', 'k2', 'k3', 'k4', 'k5', 'k6', 'k7', 'k8', 'k9', 'k10'];
    expect(cmpOptEvict(keys, new Set(), 8)).toEqual(['k1', 'k2']);
    // 一番古いのが今の口 → その次から
    expect(cmpOptEvict(keys, new Set(['k1']), 8)).toEqual(['k2', 'k3']);
    expect(cmpOptEvict(keys, new Set(['k1', 'k3']), 8)).toEqual(['k2', 'k4']);
    // 上限以内なら追い出さない
    expect(cmpOptEvict(keys.slice(0, 8), new Set(), 8)).toEqual([]);
  });
});
