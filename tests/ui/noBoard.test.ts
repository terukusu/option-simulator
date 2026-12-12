/**
 * 板が無いときも手入力で始める（#411。設計 docs/design.md 5.7「板が無いとき」）。reducer（ui/state.ts）・評価の経路
 * （positionModel・pnlDomains・metricsModel・marginNow）を、画面の controller と同じ evalChainOf で回す。
 * 価格は架空の値（F 38,000・put 36,000 の建値 150 など）。
 */
import { describe, expect, it } from 'vitest';
import {
  type Chain,
  type ManualMarket,
  type ManualOptionLegInput,
  normalizeChain,
} from '../../data';
import {
  DEFAULT_MARGIN_PARAMS,
  DEFAULT_SETTINGS,
  jstInstant,
  type ModelSettings,
  ZERO_SCENARIO,
} from '../../model';
import { serializeWorkspace } from '../../ui/persist';
import {
  type Action,
  evalChainOf,
  initialState,
  MAX_TABS,
  reduce,
  type State,
} from '../../ui/state';
import { hedgeContracts } from '../../ui/view/hedge';
import {
  evalJscc,
  JSCC_NO_BOARD,
  MANUAL_F_EMPTY_TEXT,
  MANUAL_F_INVALID_TEXT,
  MANUAL_PILL_CLOCK,
  MANUAL_PILL_TIME,
  MANUAL_TIME_INVALID_TEXT,
  manualAppliedToast,
  parseEvalTimeText,
  parseManualMarket,
} from '../../ui/view/manualMarket';
import { marginNow } from '../../ui/view/margin';
import { marketPill, type PillLoad } from '../../ui/view/marketPill';
import { metricsModel } from '../../ui/view/metrics';
import { JSCC_REASON_TEXT, marginBasisText } from '../../ui/view/metricsPanel';
import {
  DEFAULT_PNL_Y,
  pnlChartModel,
  pnlDomains,
  scenarioFull,
  withScenarioFull,
} from '../../ui/view/pnlChart';
import { positionModel } from '../../ui/view/position';
import { rebasePlan } from '../../ui/view/positionsRegion';
import { initialShapeForm, shapeCard } from '../../ui/view/shapes';
import { NO_CHAIN_TEXT, rebaseBlockedText } from '../../ui/view/topMenu';
import { fixture } from '../support/fixtures';

const EVAL = jstInstant('2026-12-14', 10, 30);
const MARKET: ManualMarket = { forward: 38_000, evalTime: EVAL };

/** put 36,000 の売り 1 枚・建値 150・IV 空欄（2027-03 限） */
const PUT: ManualOptionLegInput = {
  product: 'op_large',
  expiry: '2027-03',
  type: 'put',
  k: 36_000,
  side: 'sell',
  qty: 1,
  entry: 150,
};

function run(state: State, ...actions: Action[]): State {
  return actions.reduce(reduce, state);
}

const noBoard = (...actions: Action[]): State =>
  run(initialState, { type: 'setManualMarket', market: MARKET }, ...actions);

/** 画面の controller と同じ経路で評価する（評価用の Chain = 板か板なしの市場） */
function evalOf(s: State) {
  const ec = evalChainOf(s.chain, s.manualMarket, s.calendar.holidays);
  if (!ec) throw new Error('評価用の Chain が無い');
  const settings: ModelSettings = {
    ...DEFAULT_SETTINGS,
    feePerLot: s.feePerLot,
    futureBasis: s.futureBasis,
  };
  const pm = positionModel(ec, s.legs, s.atmBasis, s.calendar, settings);
  const board = pnlDomains(ec, pm.prepared, pm.ctx, settings);
  const base = board ? withScenarioFull(board, scenarioFull(board, s.scenario.dX)) : null;
  const metrics = metricsModel({ base, scenario: s.scenario, unit: s.metricsUnit });
  return { ec, pm, board, base, metrics };
}

const chain: Chain = normalizeChain(fixture('latest'));

describe('板なしの評価', () => {
  it('板なしで手入力の足を入れると positionModel の行・損益グラフの線・指標（グリーク・満期の最大損益・BEP）が null でなく有限', () => {
    const s = noBoard(
      { type: 'addManualLeg', input: PUT },
      { type: 'addFutureLeg', input: { product: 'fut_mini', contract: '2027-03', side: 'buy' } },
    );
    expect(s.legError).toBeNull();
    expect(s.legs).toHaveLength(2);
    const { pm, base, metrics } = evalOf(s);
    expect(pm.rows).toHaveLength(2);
    expect(pm.prepared).toHaveLength(2);
    expect(pm.rows.every((r) => r.error === null)).toBe(true);
    expect(base).not.toBeNull();
    const chart = pnlChartModel({
      base,
      scenario: { ...ZERO_SCENARIO, days: 10 },
      viewport: null,
      pnlY: DEFAULT_PNL_Y,
      plotWidth: 600,
      plotHeight: 300,
    });
    expect(chart.lines.length).toBeGreaterThan(0);
    for (const l of chart.lines) {
      expect(l.d.length).toBeGreaterThan(0);
      expect(l.ys.every(Number.isFinite)).toBe(true);
    }
    expect(metrics.empty).toBe(false);
    for (const v of Object.values(metrics.scenarioPoint.total))
      expect(Number.isFinite(v)).toBe(true);
    expect(metrics.scenarioPoint.total.deltaLarge).not.toBe(0);
    // 先物の買いがあるので最大利益は +∞（反対側の有限の最大を併記）
    expect(
      Number.isFinite(metrics.expiry.profitFinite?.value ?? metrics.expiry.maxProfit.value),
    ).toBe(true);
    expect(Number.isFinite(metrics.expiry.lossFinite?.value ?? metrics.expiry.maxLoss.value)).toBe(
      true,
    );
    expect(metrics.expiry.breakevens.length).toBeGreaterThan(0);
    expect(metrics.expiry.breakevens.every(Number.isFinite)).toBe(true);
  });

  it('板なしのシナリオ 0 の損益は手数料だけ（IV 空欄の足。±1 円）', () => {
    for (const fee of [0, 330]) {
      const s = noBoard(
        { type: 'setFee', fee },
        { type: 'addManualLeg', input: { ...PUT, qty: 2 } },
      );
      const { pm, metrics } = evalOf(s);
      expect(pm.prepared[0]?.option?.anchorSource).toBe('entry');
      expect(Math.abs(metrics.scenarioPoint.pnl + fee * 2)).toBeLessThanOrEqual(1);
    }
  });

  it('板なしでも state.chain は null のまま・板から追加・形から組む・建値を今の板に合わせる・デルタヘッジは押せない理由が今と同じ', () => {
    const s = noBoard({ type: 'addManualLeg', input: PUT });
    expect(s.chain).toBeNull();
    expect(s.legs).toHaveLength(1);
    // 板から追加: reducer は何もしない（今と同じ）
    const picked = reduce(s, {
      type: 'addBoardLeg',
      expiry: '2027-03',
      k: 36_000,
      optionType: 'put',
      side: 'sell',
    });
    expect(picked).toBe(s);
    // 建値を今の板に合わせる: 板が無い
    expect(rebaseBlockedText(s.chain !== null, s.legs.length)).toBe(NO_CHAIN_TEXT);
    expect(rebasePlan(s)).toBeNull();
    // 形から組む: 板が無い
    const card = shapeCard(
      {
        chain: s.chain,
        basis: s.atmBasis,
        legs: s.legs,
        calendar: s.calendar,
        feePerLot: s.feePerLot,
        futureBasis: s.futureBasis,
        unit: s.metricsUnit,
        nowScenario: ZERO_SCENARIO,
        params: DEFAULT_MARGIN_PARAMS,
        capital: null,
        canAddTab: s.tabs.length < MAX_TABS,
      },
      initialShapeForm('short_strangle'),
    );
    expect(card?.failCode).toBe('no_chain');
    // デルタヘッジ: 限月の選択肢は板からだけ・限月の設定は通らない（ヘッジのパネルは state.chain が要る）
    expect(reduce(s, { type: 'setHedge', patch: { contract: '2027-03' } })).toBe(s);
    expect(hedgeContracts(chain).length).toBeGreaterThan(0);
  });

  it('板なしの証拠金は JSCC を要求せず格子の概算で、概算の理由が出る', () => {
    const s = noBoard({ type: 'addManualLeg', input: PUT });
    const { ec, board } = evalOf(s);
    if (!board) throw new Error('基礎が無い');
    // controller は JSCC の基準日を state.chain から決める（板が無ければ null = 要求しない）。読んだ値は使わない
    const jscc = evalJscc(s.chain, ec, null);
    expect(jscc).toBe(JSCC_NO_BOARD);
    const now = marginNow(
      board,
      ZERO_SCENARIO,
      DEFAULT_MARGIN_PARAMS,
      null,
      s.calendar.holidays,
      jscc,
    );
    expect(now).not.toBeNull();
    expect(now?.basis).toEqual({ kind: 'estimate', reason: 'no_board' });
    expect(Number.isFinite(now?.result.margin ?? Number.NaN)).toBe(true);
    expect(marginBasisText(now?.basis ?? { kind: 'estimate', reason: null })).toContain(
      JSCC_REASON_TEXT.no_board,
    );
    expect(JSCC_REASON_TEXT.no_board).toBe('板が無い（F・評価時刻は手入力）');
    // 板があれば読んだ値のまま（同じ参照）
    const fetched = { status: 'unavailable', reason: 'loading' } as const;
    expect(evalJscc(chain, chain, fetched)).toBe(fetched);
  });

  it('F・評価時刻を変えると全部の足を作り直す（IV 空欄の足は新しい F で逆算し直す）', () => {
    const s = noBoard(
      { type: 'addManualLeg', input: PUT },
      { type: 'addFutureLeg', input: { product: 'fut_mini', contract: '2027-03', side: 'buy' } },
    );
    const before = evalOf(s);
    const s2 = reduce(s, { type: 'setManualMarket', market: { ...MARKET, forward: 39_000 } });
    expect(s2.manualMarket).toEqual({ ...MARKET, forward: 39_000 });
    expect(s2.legs[0]?.optionMarket?.market.forward).toBe(39_000);
    expect(s2.legs[1]?.futureMarket?.market.price).toBe(39_000);
    // 建値・枚数・売買は変えない
    expect(s2.legs.map((l) => l.leg)).toEqual(s.legs.map((l) => l.leg));
    const after = evalOf(s2);
    const a0 = before.pm.prepared[0]?.option;
    const a1 = after.pm.prepared[0]?.option;
    expect(a1?.anchorSource).toBe('entry');
    expect(a1?.anchor).not.toBe(a0?.anchor);
    // 評価時刻を変えると残存期間が変わる（全部の足の T₀）
    const s3 = reduce(s2, {
      type: 'setManualMarket',
      market: { forward: 39_000, evalTime: jstInstant('2027-01-15', 10, 0) },
    });
    const later = evalOf(s3);
    expect(later.pm.prepared[0]?.T0).toBeLessThan(after.pm.prepared[0]?.T0 ?? 0);
    expect(later.pm.prepared[0]?.option?.anchor).not.toBe(a1?.anchor);
    // 同じ値なら作り直さない（同じ参照）
    expect(reduce(s3, { type: 'setManualMarket', market: s3.manualMarket as ManualMarket })).toBe(
      s3,
    );
  });

  it('板があとから読めたら板の市場で評価し、F は板の先物・IV 空欄の足は逆算し直す。板なしの市場は持ち続ける', () => {
    const s = noBoard({ type: 'addManualLeg', input: PUT });
    const before = evalOf(s);
    const s2 = reduce(s, { type: 'loaded', chain, label: 'API', fetchedAt: 1 });
    expect(s2.manualMarket).toEqual(MARKET);
    expect(evalChainOf(s2.chain, s2.manualMarket, s2.calendar.holidays)).toBe(chain);
    const after = evalOf(s2);
    expect(after.ec).toBe(chain);
    expect(after.pm.ctx.options['2027-03']?.forward).toBe(chain.future.price);
    expect(after.pm.ctx.evalTime).toBe(chain.evalTime);
    expect(after.pm.prepared[0]?.option?.anchorSource).toBe('entry');
    expect(after.pm.prepared[0]?.option?.anchor).not.toBe(before.pm.prepared[0]?.option?.anchor);
    // 板があるあいだの setManualMarket は値だけ置き、足は作り直さない（板が優先）
    const s3 = reduce(s2, { type: 'setManualMarket', market: { ...MARKET, forward: 41_000 } });
    expect(s3.legs).toBe(s2.legs);
    expect(s3.manualMarket?.forward).toBe(41_000);
  });

  it('板なしの市場を『最後に取れた板』に保存しない', () => {
    const s = noBoard({ type: 'addManualLeg', input: PUT });
    // 板の読み込み（loaded）を通らない = 板の名前・取得時刻・古い板の印も変わらない（BOARD_KEY は loaded の後に書く）
    expect(s.chain).toBeNull();
    expect(s.sourceLabel).toBeNull();
    expect(s.fetchedAt).toBeNull();
    expect(s.boardStale).toBe(false);
    const text = serializeWorkspace(s, EVAL);
    expect(text).not.toContain('"months"');
    expect(text).not.toContain('"snapshot_at"');
    const saved = JSON.parse(text);
    expect(saved.tabs[0].position.board_snapshot_at).toBeNull();
  });

  it('[F・時刻だけ反映] のトースト: 値が変わり足が 1 本以上のときだけ「作り直した」', () => {
    expect(manualAppliedToast(2, true).text).toBe('F・評価時刻を反映（足 2 本を作り直した）');
    expect(manualAppliedToast(0, true).text).toBe('F・評価時刻を反映');
    for (const n of [0, 3]) {
      expect(manualAppliedToast(n, false).text).toBe('F・評価時刻は変わっていない');
    }
  });

  it('市場ピル: 板を読めなくても板なしの市場があれば、時刻の場所（広い幅）と短い文（スマホ）は両方 F 手入力。市場が無ければ今のまま', () => {
    const idle: PillLoad = { loading: false, error: null, kept: null, loaderNote: '' };
    const failed: PillLoad = { ...idle, error: { message: '板を読めない', errors: [] } };
    for (const load of [idle, failed]) {
      const m = marketPill(null, null, { ...load, manual: MARKET });
      expect(m.time).toBe(MANUAL_PILL_TIME);
      expect(m.clock).toBe(MANUAL_PILL_CLOCK);
      expect(m.values?.f).toBe('F 38,000');
    }
    const loading = marketPill(null, null, { ...idle, loading: true, manual: MARKET });
    expect([loading.time, loading.clock]).toEqual(['読み込み中…', '読み込み中…']);
    const noManual = marketPill(null, null, failed);
    expect([noManual.time, noManual.clock, noManual.values]).toEqual([
      '板を読めない',
      '板を読めない',
      null,
    ]);
    expect(marketPill(null, null, idle).time).toBe('板なし');
  });

  it('評価時刻の欄だけを読む（限月の既定の追従に使う。parseManualMarket と同じ規則）', () => {
    expect(parseEvalTimeText('2026-12-14 10:30')).toBe(EVAL);
    expect(parseEvalTimeText('2026-12-14T10:30')).toBe(EVAL);
    for (const tt of ['', '2026-02-30 10:00', '2026-12-14 24:00', '12/14 10:30']) {
      expect(parseEvalTimeText(tt)).toBeNull();
    }
  });

  it('F・評価時刻の欄の検証（空欄・0 以下・数でない・日時として読めない）は理由つきのエラーで足を入れない', () => {
    const t = '2026-12-14 10:30';
    expect(parseManualMarket('', t)).toEqual({ ok: false, message: MANUAL_F_EMPTY_TEXT });
    for (const f of ['0', '-5', '−38,000', 'abc', '1e', 'Infinity']) {
      expect(parseManualMarket(f, t)).toEqual({ ok: false, message: MANUAL_F_INVALID_TEXT });
    }
    for (const tt of [
      '',
      '2026-02-30 10:00',
      '2026-12-14 24:00',
      '2026-12-14 10:60',
      '12/14 10:30',
      '2026-12-14',
      '2026-13-01 10:00',
    ]) {
      expect(parseManualMarket('38000', tt)).toEqual({
        ok: false,
        message: MANUAL_TIME_INVALID_TEXT,
      });
    }
    expect(parseManualMarket('38,000', t)).toEqual({ ok: true, value: MARKET });
    expect(parseManualMarket(' 38000 ', '2026-12-14T10:30')).toEqual({ ok: true, value: MARKET });
    // reducer も検証する: 不正な市場は state のまま（足も市場も変えない）
    const s = noBoard({ type: 'addManualLeg', input: PUT });
    for (const market of [
      { forward: 0, evalTime: EVAL },
      { forward: Number.NaN, evalTime: EVAL },
      { forward: 38_000, evalTime: Number.NaN },
      { forward: Number.POSITIVE_INFINITY, evalTime: EVAL },
    ]) {
      expect(reduce(s, { type: 'setManualMarket', market })).toBe(s);
    }
    // 板も市場も無いときの手入力の OP は F が無い（今と同じ）
    const bare = reduce(initialState, { type: 'addManualLeg', input: PUT });
    expect(evalChainOf(bare.chain, bare.manualMarket, bare.calendar.holidays)).toBeNull();
  });

  it('板なしで入れた足は openedAt を持たない', () => {
    const s = noBoard(
      { type: 'addManualLeg', input: PUT },
      { type: 'addManualLeg', input: { ...PUT, k: 35_000, iv: 0.22 } },
      { type: 'addFutureLeg', input: { product: 'fut_large', contract: '2027-03', side: 'sell' } },
      { type: 'addFutureLeg', input: { product: 'fut_mini', contract: '2027-06', side: 'buy' } },
    );
    expect(s.legs).toHaveLength(4);
    for (const l of s.legs) expect('openedAt' in l.leg).toBe(false);
    // 限月違いの先物は「建値は手入力」の印・建値の既定は F
    expect(s.legs[3]?.marks).toContain('future_manual');
    expect(s.legs[3]?.leg.entry).toBe(38_000);
    // 板がある経路は今と同じく openedAt を付ける
    const withBoard = run(
      initialState,
      { type: 'loaded', chain, label: 'API' },
      { type: 'addManualLeg', input: { ...PUT, iv: 0.2 } },
    );
    expect(withBoard.legs[0]?.leg.openedAt).toBe(chain.snapshotAt);
  });
});
