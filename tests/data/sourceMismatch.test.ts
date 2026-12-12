import { describe, expect, it } from 'vitest';
import {
  buildCalendar,
  type DomainId,
  IV_DEFINITION_TEXT,
  type JsccFactorsInput,
  type JsccInput,
  normalizeChain,
  type SourceMismatchInput,
  type SourceName,
  sourceMismatches,
} from '../../data';
import bundledJson from '../../data/calendar/calendar.json';
import type { JsccData } from '../../model/jsccMargin';
import type { JsccFactors } from '../../model/jsccRefit';
import { fixture } from '../support/fixtures';

/**
 * #412 段階 C: 供給元の食い違いの印。板は合成（fixtures/synthetic/latest.json。架空の値）、カレンダーは同梱の版。
 * 合成の板は 2026-10-13 21:31、11 月限 SQ 11/13・12 月限 12/11（同梱の版の covered_until 2027-06-30 の内）
 */
const CAL = buildCalendar(bundledJson, 'bundled');
const BOARD = normalizeChain(fixture('latest'));
const BASE = '2026-10-13';
const KEYS = ['NK225E-202611-C-67000', 'NK225E-202611-P-66000'];

const names = (n: SourceName, over: Partial<Record<DomainId, SourceName>> = {}) => ({
  chain: n,
  calendar: n,
  iv: n,
  daily: n,
  bars: n,
  jscc: n,
  ...over,
});

const jsccOk = (keys: readonly string[], businessDate = BASE): JsccInput => ({
  status: 'ok',
  data: {
    businessDate,
    set: { isHist: [true], confidence: 97.5, nStress: 0 },
    instruments: new Map(
      keys.map((k) => [k, { aggregationGroup: 'g', contractSize: 1000, price: 10, pnl: [0] }]),
    ),
  } satisfies JsccData,
});

const factorsOk = (businessDate = BASE): JsccFactorsInput => ({
  status: 'ok',
  data: {
    businessDate,
    set: { isHist: [true], confidence: 97.5, nStress: 0 },
    nodes: [],
    rows: new Map(),
  } satisfies JsccFactors,
});

function input(over: Partial<SourceMismatchInput> = {}): SourceMismatchInput {
  return {
    names: names('bigquery'),
    board: BOARD,
    calendar: CAL,
    jsccDate: BASE,
    jsccKeys: KEYS,
    jscc: jsccOk(KEYS),
    jsccFactors: factorsOk(),
    ivBars: 10,
    ivNow: true,
    ...over,
  };
}

/** chain と jscc / iv を混ぜた名乗り（板は気配の一覧、他は optionchan） */
const MIXED = names('bigquery', { chain: 'quotes' });

const kinds = (i: SourceMismatchInput) => sourceMismatches(i).map((m) => m.kind);

describe('sourceMismatches: 混ぜていない', () => {
  it('全領域 bigquery では、JSCC の日付・銘柄・IV の条件がそろっても calendar_sq 以外は出ない', () => {
    const i = input({
      jscc: { status: 'unavailable', reason: 'not_ready' },
      jsccFactors: factorsOk('2026-10-09'),
      jsccKeys: [...KEYS, 'NK225E-202611-C-99000'],
      ivBars: 100,
    });
    expect(kinds(i)).toEqual([]);
    expect(kinds({ ...i, jscc: jsccOk(KEYS) })).toEqual([]);
  });

  it('dev の合成（全領域 synthetic・カレンダー同梱）でも出ない', () => {
    expect(kinds(input({ names: names('synthetic', { calendar: 'bundled' }) }))).toEqual([]);
  });

  it('板が無ければ空', () => {
    expect(
      kinds(input({ names: MIXED, board: null, jsccFactors: factorsOk('2026-10-09') })),
    ).toEqual([]);
  });
});

describe('sourceMismatches: jscc_date', () => {
  it('(a) 当て直しの基準日が板の前営業日と違う → 印（文に両方の日付）', () => {
    const r = sourceMismatches(input({ names: MIXED, jsccFactors: factorsOk('2026-10-09') }));
    expect(r.map((m) => m.kind)).toEqual(['jscc_date', 'iv_definition']);
    expect(r[0]).toEqual({
      kind: 'jscc_date',
      domain: 'jscc',
      text: 'JSCC の基準日が板と揃っていない（板の前営業日 10/13・JSCC 10/09）',
    });
  });

  it('(b) 今の JSCC が not_ready・当て直しが no_recent → 印', () => {
    const a = input({ names: MIXED, jscc: { status: 'unavailable', reason: 'not_ready' } });
    expect(kinds(a)).toContain('jscc_date');
    expect(sourceMismatches(a)[0]?.text).toBe(
      'JSCC の基準日が板と揃っていない（板の前営業日 10/13・JSCC —）',
    );
    const b = input({ names: MIXED, jsccFactors: { status: 'unavailable', reason: 'no_recent' } });
    expect(kinds(b)).toContain('jscc_date');
  });

  it('日付が一致・読み込み中・未読・失敗・jsccDate null → 出ない', () => {
    expect(kinds(input({ names: MIXED }))).not.toContain('jscc_date');
    for (const reason of ['loading', 'error', 'no_source'] as const) {
      const i = input({
        names: MIXED,
        jscc: { status: 'unavailable', reason },
        jsccFactors: { status: 'unavailable', reason },
      });
      expect(kinds(i)).not.toContain('jscc_date');
    }
    expect(kinds(input({ names: MIXED, jscc: null, jsccFactors: null }))).not.toContain(
      'jscc_date',
    );
    expect(
      kinds(input({ names: MIXED, jsccDate: null, jsccFactors: factorsOk('2026-10-09') })),
    ).toEqual(['iv_definition']);
  });

  it('JSCC が none・unknown なら比べない', () => {
    for (const n of ['none', 'unknown'] as const) {
      const i = input({
        names: names('bigquery', { chain: 'quotes', jscc: n }),
        jsccFactors: factorsOk('2026-10-09'),
      });
      expect(kinds(i)).not.toContain('jscc_date');
    }
    // 板が unknown（/api/sources を読めない）でも比べない
    const u = input({
      names: names('bigquery', { chain: 'unknown' }),
      jsccFactors: factorsOk('2026-10-09'),
    });
    expect(kinds(u)).toEqual([]);
  });
});

describe('sourceMismatches: jscc_keys', () => {
  it('今の JSCC に足の銘柄が n 件無い → 印', () => {
    const i = input({
      names: MIXED,
      jsccKeys: [...KEYS, 'NK225E-202611-C-99000', 'NK225F-202612'],
    });
    const m = sourceMismatches(i).find((x) => x.kind === 'jscc_keys');
    expect(m).toEqual({
      kind: 'jscc_keys',
      domain: 'jscc',
      text: 'JSCC に足の銘柄が 2 件無い（銘柄のキーの対応が違う可能性）',
    });
  });

  it('missing 0 件・JSCC が ok でない・混ぜていない → 出ない', () => {
    expect(kinds(input({ names: MIXED }))).not.toContain('jscc_keys');
    expect(
      kinds(
        input({
          names: MIXED,
          jsccKeys: [...KEYS, 'NK225E-202611-C-99000'],
          jscc: { status: 'unavailable', reason: 'loading' },
        }),
      ),
    ).not.toContain('jscc_keys');
    expect(kinds(input({ jsccKeys: [...KEYS, 'NK225E-202611-C-99000'] }))).not.toContain(
      'jscc_keys',
    );
  });
});

describe('sourceMismatches: calendar_sq', () => {
  it('合成の板 + 同梱のカレンダー → 0 件', () => {
    expect(kinds(input())).toEqual([]);
    expect(kinds(input({ names: MIXED, ivBars: 0 }))).toEqual([]);
  });

  it('1 限月の sq_date を 1 日ずらす → 1 件（混ぜていなくても）', () => {
    const json = fixture('latest');
    const m0 = json.months[0];
    if (!m0) throw new Error('限月があるはず');
    m0.sq_date = '2026-11-12';
    const r = sourceMismatches(input({ board: normalizeChain(json) }));
    expect(r).toEqual([
      {
        kind: 'calendar_sq',
        domain: 'calendar',
        text: '板の SQ 日と取引カレンダーが違う（2026-11 限 板 11/12・カレンダー 11/13）',
      },
    ]);
  });

  it('取引最終日の違い・2 件目は「ほか n 件」', () => {
    const json = fixture('latest');
    const [m0, m1] = json.months;
    if (!m0 || !m1) throw new Error('2 限月のはず');
    m0.last_trading_day = '2026-11-11';
    m1.sq_date = '2026-12-10';
    const r = sourceMismatches(input({ board: normalizeChain(json) }));
    expect(r).toHaveLength(1);
    expect(r[0]?.text).toBe(
      '板の取引最終日と取引カレンダーが違う（2026-11 限 板 11/11・カレンダー 11/12。ほか 1 件）',
    );
  });

  it('先物の限月が OP に無ければ先物も比べる', () => {
    const board = {
      months: BOARD.months,
      future: { id: '2027-03', sqDate: '2027-03-11', lastTradingDay: '2027-03-10' },
    };
    const r = sourceMismatches(input({ board }));
    expect(r[0]?.text).toBe(
      '板の SQ 日と取引カレンダーが違う（先物 2027-03 限 板 03/11・カレンダー 03/12）',
    );
  });

  it('covered_until より後の限月・カレンダーを読めない → 出ない', () => {
    const json = fixture('latest');
    const m0 = json.months[0];
    if (!m0) throw new Error('限月があるはず');
    m0.sq_date = '2026-11-12';
    const board = normalizeChain(json);
    expect(kinds(input({ board, calendar: { ...CAL, coveredUntil: '2026-11-11' } }))).toEqual([]);
    expect(kinds(input({ board, calendar: { ...CAL, ok: false } }))).toEqual([]);
    expect(kinds(input({ board, calendar: { ...CAL, coveredUntil: null } }))).toEqual([]);
  });

  it('限月 0 個 → 0 件', () => {
    const board = { months: [], future: BOARD.future };
    expect(kinds(input({ board }))).toEqual([]);
  });
});

describe('sourceMismatches: iv_definition', () => {
  it('板と IV 推移を混ぜていて足が 1 本以上 → 印', () => {
    const r = sourceMismatches(
      input({ names: names('bigquery', { chain: 'local_file' }), ivBars: 1 }),
    );
    expect(r).toEqual([{ kind: 'iv_definition', domain: 'iv', text: IV_DEFINITION_TEXT }]);
  });

  it('今の板から「今」の点が求まらない（気配だけの板など）→ 出ない', () => {
    expect(kinds(input({ names: MIXED, ivBars: 10, ivNow: false }))).toEqual([]);
    expect(kinds(input({ names: MIXED, ivBars: 10, ivNow: true }))).toEqual(['iv_definition']);
  });

  it('足 0 本・IV 推移が none / unknown・混ぜていない → 出ない', () => {
    expect(kinds(input({ names: MIXED, ivBars: 0 }))).toEqual([]);
    expect(kinds(input({ names: names('bigquery', { chain: 'quotes', iv: 'none' }) }))).toEqual([]);
    expect(kinds(input({ names: names('bigquery', { chain: 'quotes', iv: 'unknown' }) }))).toEqual(
      [],
    );
    expect(kinds(input({ ivBars: 5 }))).toEqual([]);
  });
});

describe('sourceMismatches: 性質', () => {
  it('順は jscc_date, jscc_keys, calendar_sq, iv_definition・種類ごとに 1 つ', () => {
    const json = fixture('latest');
    const m0 = json.months[0];
    if (!m0) throw new Error('限月があるはず');
    m0.sq_date = '2026-11-12';
    const r = kinds(
      input({
        names: MIXED,
        board: normalizeChain(json),
        jsccFactors: factorsOk('2026-10-09'),
        jsccKeys: [...KEYS, 'NK225E-202611-C-99000'],
      }),
    );
    expect(r).toEqual(['jscc_date', 'jscc_keys', 'calendar_sq', 'iv_definition']);
  });

  it('名乗りを入れ替えても混ぜているかは同じ・入力を変えない', () => {
    const i = input({ names: MIXED, jsccFactors: factorsOk('2026-10-09') });
    const swapped = input({
      names: names('bigquery', { jscc: 'quotes', iv: 'quotes' }),
      jsccFactors: factorsOk('2026-10-09'),
    });
    const before = JSON.stringify({ ...i, board: null });
    expect(kinds(swapped)).toEqual(kinds(i));
    expect(JSON.stringify({ ...i, board: null })).toBe(before);
  });
});
