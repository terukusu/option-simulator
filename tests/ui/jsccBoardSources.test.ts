import { describe, expect, it } from 'vitest';
import {
  buildCalendar,
  type Chain,
  type ChainJson,
  JSCC_KEY_RE,
  type JsccFactorsInput,
  type JsccInput,
  jsccBaseDate,
  jsccFactorPeriods,
  jsccRequestKeys,
  normalizeChain,
  type SourceMismatchInput,
  sourceMismatches,
  validateJsccFactorsJson,
  validateJsccJson,
} from '../../data';
import bundledJson from '../../data/calendar/calendar.json';
import {
  DEFAULT_MARGIN_PARAMS,
  DEFAULT_SETTINGS,
  type ModelSettings,
  ZERO_SCENARIO,
} from '../../model';
import { SYNTH_JSCC_DATE, synthJscc, synthJsccFactors } from '../../scripts/devFixtures.mjs';
import { quotesOnlyChainJson } from '../../scripts/synthBoard';
import { CALENDAR } from '../../ui/calendar';
import { type Action, initialState, reduce, type State } from '../../ui/state';
import { marginNow, marginNowRefit } from '../../ui/view/margin';
import { type PnlBase, pnlDomains } from '../../ui/view/pnlChart';
import { positionModel } from '../../ui/view/position';
import { fixture } from '../support/fixtures';

/**
 * #414（K18）: 板の供給元（bigquery・file・quotes）によらず、JSCC のキー・基準日・計算・食い違いの印が同じ。
 * 板は合成の latest（架空の値）を 3 つの形で読む: bigquery と file は同じ JSON（板の契約の全項目）、quotes は欠けうる
 * 項目を null にした気配だけの板（scripts/synthBoard.ts の quotesOnlyChainJson）。JSCC の応答は dev の合成の応答
 * （scripts/devFixtures.mjs の synthJscc・synthJsccFactors。架空の値）
 */

const { holidays } = CALENDAR;
const CAL = buildCalendar(bundledJson, 'bundled');

const FORMS: Record<'bigquery' | 'file' | 'quotes', ChainJson> = {
  bigquery: fixture('latest'),
  file: structuredClone(fixture('latest')),
  quotes: quotesOnlyChainJson(fixture('latest')),
};

/** 足: 直近限月の put 売り・call 買い + ミニ先物の買い（架空の値） */
function stateOf(chain: Chain): State {
  const [m1] = chain.months;
  if (!m1) throw new Error('限月が無い');
  const actions: Action[] = [
    { type: 'addBoardLeg', expiry: m1.id, k: 67_750, optionType: 'put', side: 'sell' },
    { type: 'addBoardLeg', expiry: m1.id, k: 71_000, optionType: 'call', side: 'buy' },
    { type: 'addFutureLeg', input: { side: 'buy', qty: 1 } },
  ];
  return actions.reduce(reduce, reduce(initialState, { type: 'loaded', chain, label: 'latest' }));
}

/** margin.test.ts と同じ組み立て（positionModel → pnlDomains）を板を引数にして */
function baseOf(chain: Chain, s: State): PnlBase {
  const settings: ModelSettings = { ...DEFAULT_SETTINGS, feePerLot: s.feePerLot };
  const pm = positionModel(chain, s.legs, s.atmBasis, CALENDAR, settings);
  const base = pnlDomains(chain, pm.prepared, pm.ctx, settings);
  if (!base) throw new Error('基礎が作れない');
  return base;
}

/** useAppController と同じ順: 基準日 → キー・限月 → 応答の検証 → 画面の入力 */
function jsccOf(form: keyof typeof FORMS, respond = synthJscc) {
  const chain = normalizeChain(FORMS[form]);
  const s = stateOf(chain);
  const legs = s.legs.map((l) => l.leg);
  // dev の合成の応答と同じく下限（JSCC_MIN_DATE）を見ない（合成の板の日付はデータの始まりより前）
  const date = jsccBaseDate(chain.snapshotAt, holidays, null);
  if (date === null) throw new Error('基準日が無い');
  const keys = jsccRequestKeys(legs, date);
  const periods = jsccFactorPeriods(legs, date, holidays);
  const v = validateJsccJson(respond(date, keys), date, keys);
  if (!v.ok) throw new Error(v.errors.join('\n'));
  const fv = validateJsccFactorsJson(synthJsccFactors(date, periods), date, periods);
  if (!fv.ok) throw new Error(fv.errors.join('\n'));
  const jscc: JsccInput = v.value.status === 'ok' ? { status: 'ok', data: v.value.data } : v.value;
  const factors: JsccFactorsInput =
    fv.value.status === 'ok' ? { status: 'ok', data: fv.value.data } : fv.value;
  return {
    chain,
    s,
    date,
    keys,
    periods,
    missing: v.value.status === 'ok' ? v.value.missing : null,
    jscc,
    factors,
  };
}

describe('#414 JSCC を板の供給元と切り離して読む', () => {
  const by = {
    bigquery: jsccOf('bigquery'),
    file: jsccOf('file'),
    quotes: jsccOf('quotes'),
  };

  it('(a) 3 つの形で要求のキー・限月が同じで、キーは API の形', () => {
    const want = by.bigquery;
    expect(want.keys.length).toBe(3); // put・call・ミニ先物
    expect(want.periods.length).toBeGreaterThan(0);
    for (const k of want.keys) expect(k).toMatch(JSCC_KEY_RE);
    for (const form of ['file', 'quotes'] as const) {
      expect(by[form].keys, form).toEqual(want.keys);
      expect(by[form].periods, form).toEqual(want.periods);
    }
  });

  it('(b) 基準日は合成の応答の日で、どの形でも応答に足の銘柄が全部ある', () => {
    for (const form of ['bigquery', 'file', 'quotes'] as const) {
      expect(by[form].date, form).toBe(SYNTH_JSCC_DATE);
      expect(by[form].missing, form).toEqual([]);
      expect(by[form].jscc.status, form).toBe('ok');
      expect(by[form].factors.status, form).toBe('ok');
    }
  });

  it('(c) 気配だけの板でも今の必要証拠金は JSCC の計算、今を当て直すと jscc_refit', () => {
    const { chain, s, jscc, factors } = by.quotes;
    const base = baseOf(chain, s);
    const now = marginNow(
      base,
      ZERO_SCENARIO,
      DEFAULT_MARGIN_PARAMS,
      10_000_000,
      holidays,
      jscc,
      factors,
    );
    expect(now?.basis).toEqual({ kind: 'jscc', businessDate: SYNTH_JSCC_DATE });
    expect(now?.result.source).toBe('jscc');
    const refit = marginNowRefit(
      base,
      ZERO_SCENARIO,
      DEFAULT_MARGIN_PARAMS,
      10_000_000,
      holidays,
      now ?? null,
      factors,
    );
    expect(refit?.basis.kind).toBe('jscc_refit');
  });

  const mismatchInput = (jscc: JsccInput, keys: readonly string[]): SourceMismatchInput => ({
    names: {
      chain: 'quotes',
      calendar: 'file',
      iv: 'none',
      daily: 'none',
      bars: 'none',
      jscc: 'bigquery',
    },
    board: by.quotes.chain,
    calendar: CAL,
    jsccDate: by.quotes.date,
    jsccKeys: keys,
    jscc,
    jsccFactors: by.quotes.factors,
    ivBars: 0,
    ivNow: false,
  });

  it('(d) 板 quotes・JSCC bigquery を混ぜても、日付・銘柄がそろえば JSCC の食い違いの印は出ない', () => {
    const kinds = sourceMismatches(mismatchInput(by.quotes.jscc, by.quotes.keys)).map(
      (m) => m.kind,
    );
    expect(kinds).not.toContain('jscc_keys');
    expect(kinds).not.toContain('jscc_date');
  });

  it('(d) 対照: 応答から 1 銘柄が欠ければ jscc_keys の印が出る（検査が効いている）', () => {
    const [drop] = by.quotes.keys;
    if (drop === undefined) throw new Error('キーが無い');
    const partial = jsccOf('quotes', (date, keys) =>
      synthJscc(
        date,
        keys.filter((k) => k !== drop),
      ),
    );
    expect(partial.jscc.status).toBe('ok');
    const kinds = sourceMismatches(mismatchInput(partial.jscc, by.quotes.keys)).map((m) => m.kind);
    expect(kinds).toContain('jscc_keys');
  });

  it('(d) 対照: 当て直しの基準日が板の前営業日と違う・今の JSCC が not_ready なら jscc_date の印が出る', () => {
    const f = by.quotes.factors;
    if (f.status !== 'ok') throw new Error('r・g が無い');
    const back = sourceMismatches({
      ...mismatchInput(by.quotes.jscc, by.quotes.keys),
      jsccFactors: { status: 'ok', data: { ...f.data, businessDate: '2026-10-09' } },
    }).map((m) => m.kind);
    expect(back).toContain('jscc_date');
    const notReady = sourceMismatches(
      mismatchInput({ status: 'unavailable', reason: 'not_ready' }, by.quotes.keys),
    ).map((m) => m.kind);
    expect(notReady).toContain('jscc_date');
  });
});
