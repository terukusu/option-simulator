/**
 * 清算値の板（#415 AC7）の画面側: フォールバックの判断の純関数（ui/view/settlement.ts）、市場ピルのタグと理由の 1 行、
 * 供給元の板の行、スプレッドコストの「—」、清算値の板のショートストラングルの損益グラフ。板は合成の清算値の板
 * （scripts/synthBoard.ts の buildSettlementChainJson。架空の値）
 */

import { describe, expect, it } from 'vitest';
import { normalizeChain, UNKNOWN_SOURCES } from '../../data';
import { DEFAULT_SETTINGS, type ModelSettings } from '../../model';
import { jstInstant } from '../../model/time';
import { buildSettlementChainJson, SETTLEMENT_DATE } from '../../scripts/synthBoard';
import { CALENDAR } from '../../ui/calendar';
import { API_LABEL, SETTLEMENT_ENDPOINT, savedOrigin, settlementUrlOf } from '../../ui/load';
import { readSavedBoard, serializeBoard } from '../../ui/persist';
import { type Action, initialState, reduce, type State } from '../../ui/state';
import { boardRows } from '../../ui/view/board';
import { boardRowTexts } from '../../ui/view/boardPanel';
import { delayText, headerModel } from '../../ui/view/header';
import { marginFloorAt } from '../../ui/view/margin';
import { marketPill, type PillLoad } from '../../ui/view/marketPill';
import { metricsModel } from '../../ui/view/metrics';
import { metricsBreakdown } from '../../ui/view/metricsPanel';
import { type PnlBase, pnlChartModel, pnlDomains } from '../../ui/view/pnlChart';
import { positionModel } from '../../ui/view/position';
import { legFairValue, legSpreadCosts } from '../../ui/view/positionsRegion';
import {
  isSpreadless,
  pickFallback,
  readsSettlement,
  SETTLEMENT_TAG_PREVIOUS,
  SETTLEMENT_TAG_TODAY,
  settlementNote,
  settlementTag,
  settlementTagChangesAt,
} from '../../ui/view/settlement';
import { smileAct } from '../../ui/view/smilePanel';
import { browserSources, sourceNameText, sourceRows } from '../../ui/view/sources';
import { fixture } from '../support/fixtures';

const settled = normalizeChain(buildSettlementChainJson());
const now = normalizeChain(fixture('latest'));
const IDLE: PillLoad = { loading: false, error: null, kept: null, loaderNote: '' };
const HOL = CALENDAR.holidays;
/** 清算値段の日（2026-10-13 火）の翌営業日の昼・当日の 16:30 */
const NEXT_NOON = jstInstant('2026-10-14', 12, 0);
const SAME_DAY = jstInstant(SETTLEMENT_DATE, 16, 30);

const brief = (reason: string, at: string) => ({ reason, snapshotAt: Date.parse(at) });

describe('(a) フォールバックの判断', () => {
  it('板なし + /api/chain の失敗（503・通信・形の不正・その他）→ 清算値を読む', () => {
    for (const f of ['http', 'network', 'invalid', 'other'] as const) {
      expect(readsSettlement(null, f)).toBe(true);
    }
  });

  it('今の板を表示中 → 読まない（前の板のまま）', () => {
    expect(readsSettlement(now, 'http')).toBe(false);
    expect(readsSettlement(brief('closed', '2026-10-12T15:40:00+09:00'), 'network')).toBe(false);
  });

  it('表示中が清算値の板 → 読み、新しければ置き換える（同じなら置き換え = 取得時刻だけ新しく、古い・読めなければそのまま）', () => {
    expect(readsSettlement(settled, 'http')).toBe(true);
    const shown = brief('settlement', '2026-10-13T15:45:00+09:00');
    const newer = brief('settlement', '2026-10-14T15:45:00+09:00');
    expect(pickFallback({ shown, settlement: newer, saved: null })).toBe('settlement');
    expect(pickFallback({ shown, settlement: shown, saved: null })).toBe('settlement');
    expect(
      pickFallback({
        shown,
        settlement: brief('settlement', '2026-10-09T15:45:00+09:00'),
        saved: null,
      }),
    ).toBe('keep');
    expect(pickFallback({ shown, settlement: null, saved: null })).toBe('keep');
  });

  it('表示中が保存した今の板（古い板の印）→ 読み、新しいときだけ置き換える（同じなら保存した板のまま。ライブの板は読まない）', () => {
    const savedNow = brief('latest', '2026-10-09T21:31:00+09:00');
    expect(readsSettlement(savedNow, 'http', true)).toBe(true);
    expect(readsSettlement(savedNow, 'network', true)).toBe(true);
    expect(readsSettlement(savedNow, 'auth', true)).toBe(false);
    expect(readsSettlement(savedNow, 'http', false)).toBe(false);
    const s = brief('settlement', '2026-10-13T15:45:00+09:00');
    expect(pickFallback({ shown: savedNow, shownStale: true, settlement: s, saved: null })).toBe(
      'settlement',
    );
    const same = brief('after_close', '2026-10-13T15:45:00+09:00');
    expect(pickFallback({ shown: same, shownStale: true, settlement: s, saved: null })).toBe(
      'keep',
    );
    const newer = brief('latest', '2026-10-13T21:31:00+09:00');
    expect(pickFallback({ shown: newer, shownStale: true, settlement: s, saved: null })).toBe(
      'keep',
    );
    expect(pickFallback({ shown: savedNow, shownStale: true, settlement: null, saved: null })).toBe(
      'keep',
    );
    // ライブの今の板（stale でない）は新しい清算値の板があっても置き換えない
    expect(pickFallback({ shown: savedNow, settlement: s, saved: null })).toBe('keep');
    // 保存した清算値の板は清算値の板の規則（同じなら置き換え）
    expect(pickFallback({ shown: s, shownStale: true, settlement: s, saved: null })).toBe(
      'settlement',
    );
  });

  it('ログイン切れ → 読まない（板が無くても）', () => {
    expect(readsSettlement(null, 'auth')).toBe(false);
    expect(readsSettlement(settled, 'auth')).toBe(false);
  });

  it('保存した板と比べて snapshot_at の新しい方、同じなら保存した板（保存も清算値の板なら読めた方）', () => {
    const s = brief('settlement', '2026-10-13T15:45:00+09:00');
    const older = brief('latest', '2026-10-12T21:31:00+09:00');
    const newer = brief('latest', '2026-10-13T21:31:00+09:00');
    const same = brief('after_close', '2026-10-13T15:45:00+09:00');
    expect(pickFallback({ shown: null, settlement: s, saved: older })).toBe('settlement');
    expect(pickFallback({ shown: null, settlement: s, saved: newer })).toBe('saved');
    expect(pickFallback({ shown: null, settlement: s, saved: same })).toBe('saved');
    expect(pickFallback({ shown: null, settlement: s, saved: s })).toBe('settlement');
    expect(pickFallback({ shown: null, settlement: s, saved: null })).toBe('settlement');
    expect(pickFallback({ shown: null, settlement: null, saved: older })).toBe('saved');
    expect(pickFallback({ shown: null, settlement: null, saved: null })).toBe('none');
  });

  it('読み先: API の板 → /api/settlement_chain、dev の合成の板 → 合成の清算値の板、ファイル選択 → 読まない', () => {
    expect(settlementUrlOf(false, 'api')).toBe(SETTLEMENT_ENDPOINT);
    expect(settlementUrlOf(true, 'api')).toBe(SETTLEMENT_ENDPOINT);
    expect(settlementUrlOf(true, 'fixture')).toBe('/fixtures/settlement_chain.json');
    expect(settlementUrlOf(false, 'fixture')).toBeNull();
    expect(settlementUrlOf(true, 'file')).toBeNull();
  });

  it('保存した板の出どころ: 清算値の板は settlement、ほかは保存したときの名前から', () => {
    expect(savedOrigin(settled, API_LABEL)).toBe('settlement');
    expect(savedOrigin(settled, 'settlement_chain')).toBe('settlement');
    expect(savedOrigin(now, API_LABEL)).toBe('api');
    expect(savedOrigin(now, 'latest')).toBe('fixture');
  });

  it('reducer: 清算値の板を origin settlement で読む・保存した清算値の板は古い板の印つき', () => {
    const s = reduce(initialState, {
      type: 'loaded',
      chain: settled,
      label: API_LABEL,
      fetchedAt: NEXT_NOON,
      origin: 'settlement',
    });
    expect(s.chainOrigin).toBe('settlement');
    expect(s.boardStale).toBe(false);
    const f = reduce(initialState, {
      type: 'loadFailed',
      error: { message: 'x', errors: [] },
      fallback: { chain: settled, label: '保存した板（API）', fetchedAt: 1, origin: 'settlement' },
    });
    expect(f.chainOrigin).toBe('settlement');
    expect(f.boardStale).toBe(true);
  });
});

describe('(b) 市場ピルのタグと理由の 1 行', () => {
  it('タグ: 前営業日 / 当日（16:10〜17:00 の今の取引日）/ それより前は日付', () => {
    expect(settlementTag(SETTLEMENT_DATE, NEXT_NOON, HOL)).toBe(SETTLEMENT_TAG_PREVIOUS);
    expect(settlementTag(SETTLEMENT_DATE, SAME_DAY, HOL)).toBe(SETTLEMENT_TAG_TODAY);
    // 17:00 以降は次の取引日 → 前営業日
    expect(settlementTag(SETTLEMENT_DATE, jstInstant(SETTLEMENT_DATE, 17, 0), HOL)).toBe(
      SETTLEMENT_TAG_PREVIOUS,
    );
    // 翌営業日の夜間（翌々営業日の取引日）・数日後 → 日付
    expect(settlementTag(SETTLEMENT_DATE, jstInstant('2026-10-14', 18, 0), HOL)).toBe(
      '10/13 の清算値',
    );
    expect(settlementTag(SETTLEMENT_DATE, jstInstant('2026-10-20', 10, 0), HOL)).toBe(
      '10/13 の清算値',
    );
    // 時計が無ければ前営業日の扱い
    expect(settlementTag(SETTLEMENT_DATE, null, HOL)).toBe(SETTLEMENT_TAG_PREVIOUS);
  });

  it('週末をまたぐ: 金曜の清算値は月曜の日中に前営業日', () => {
    expect(settlementTag('2026-10-16', jstInstant('2026-10-19', 10, 0), HOL)).toBe(
      SETTLEMENT_TAG_PREVIOUS,
    );
  });

  it('ヘッダ: reason「清算値」・遅れ「清算値」・理由の 1 行・タグ', () => {
    const h = headerModel(settled, 'B', CALENDAR, { now: NEXT_NOON });
    expect(h.reason).toBe('清算値');
    expect(h.delay).toBe('清算値');
    expect(delayText(0)).toBe('遅れなし');
    expect(h.settlement).toBe(SETTLEMENT_TAG_PREVIOUS);
    expect(h.reasonNote).toBe(settlementNote(SETTLEMENT_DATE));
    expect(h.reasonNote).toBe(
      '今の板が取れないため、10/13 の日中の引けの清算値段（JSCC）から作った板を表示。気配・約定・日経平均は無く、次の公開（営業日の 16 時過ぎ）まで値は変わらない',
    );
    expect(headerModel(settled, 'B', CALENDAR, { now: SAME_DAY }).settlement).toBe(
      SETTLEMENT_TAG_TODAY,
    );
    expect(headerModel(now, 'B', CALENDAR, { now: NEXT_NOON }).settlement).toBeNull();
  });

  it('ピル: 警告のタグ（短縮形「清算値」・● の警告色）、reason のタグは重ねない、全文の板の行のタグも警告', () => {
    const h = headerModel(settled, 'B', CALENDAR, { now: NEXT_NOON });
    const m = marketPill(h, null, IDLE);
    const t = m.tags.find((x) => x.key === 'settlement');
    expect(t).toEqual({
      key: 'settlement',
      label: '前営業日の清算値',
      short: '清算値',
      warn: true,
    });
    expect(m.tags.some((x) => x.key === 'reason')).toBe(false);
    expect(m.warn).toBe(true);
    expect(m.state).toBe('ready');
    expect(m.summary).toContain('前営業日の清算値');
    expect(m.full.reasonNote).toBe(settlementNote(SETTLEMENT_DATE));
    const row = m.full.rows.find((r) => r.k === '板');
    expect(row?.note).toBe('（清算値）');
    expect(row?.tags[0]).toEqual({ label: '前営業日の清算値', warn: true });
    // 古い板（保存した清算値の板）のときは古い板の次
    const stale = marketPill(
      headerModel(settled, 'B', CALENDAR, { now: NEXT_NOON, stale: true, fetchedAt: 1 }),
      null,
      IDLE,
    );
    expect(stale.tags.map((x) => x.key).slice(0, 2)).toEqual(['boardStale', 'settlement']);
  });
});

describe('(b) タグの文が次に変わる時刻（タイマー 1 本）', () => {
  const at17 = (d: string) => jstInstant(d, 17, 0);
  it('D の 16:30（当日）→ D 17:00 に前営業日へ、D+1 の昼（前営業日）→ D+1 17:00 に日付つきへ', () => {
    expect(settlementTag(SETTLEMENT_DATE, SAME_DAY, HOL)).toBe(SETTLEMENT_TAG_TODAY);
    expect(settlementTagChangesAt(SETTLEMENT_DATE, SAME_DAY, HOL)).toBe(at17(SETTLEMENT_DATE));
    expect(settlementTag(SETTLEMENT_DATE, at17(SETTLEMENT_DATE), HOL)).toBe(
      SETTLEMENT_TAG_PREVIOUS,
    );
    expect(settlementTagChangesAt(SETTLEMENT_DATE, NEXT_NOON, HOL)).toBe(at17('2026-10-14'));
    expect(settlementTag(SETTLEMENT_DATE, at17('2026-10-14'), HOL)).toBe('10/13 の清算値');
  });

  it('週末をまたぐ: 金曜の清算値は金 17:00〜月 17:00 が前営業日（土日の 17:00 では変わらない）', () => {
    const fri = '2026-10-16';
    expect(settlementTagChangesAt(fri, jstInstant(fri, 17, 30), HOL)).toBe(at17('2026-10-19'));
    expect(settlementTagChangesAt(fri, jstInstant('2026-10-17', 12, 0), HOL)).toBe(
      at17('2026-10-19'),
    );
  });

  it('日付つき（それより前）はもう変わらない = null、時計が無効なら null', () => {
    expect(
      settlementTagChangesAt(SETTLEMENT_DATE, jstInstant('2026-10-15', 12, 0), HOL),
    ).toBeNull();
    expect(settlementTagChangesAt(SETTLEMENT_DATE, Number.NaN, HOL)).toBeNull();
  });
});

describe('(c) 供給元の板の行', () => {
  it('名乗り jscc_settlement・文言「JSCC の清算値（MM/DD）」・いつの値かは時刻だけ', () => {
    const names = browserSources({
      api: UNKNOWN_SOURCES,
      chainOrigin: 'settlement',
      calendarOrigin: 'bundled',
      devFixtures: false,
    });
    expect(names.chain).toBe('jscc_settlement');
    expect(sourceNameText('jscc_settlement', null, SETTLEMENT_DATE)).toBe('JSCC の清算値（10/13）');
    expect(sourceNameText('jscc_settlement', null)).toBe('JSCC の清算値');
    const rows = sourceRows({
      names,
      api: UNKNOWN_SOURCES,
      asOf: {
        chain: settled.snapshotAt,
        calendar: null,
        iv: null,
        daily: null,
        bars: null,
        jscc: null,
      },
      boardSource: settled.source,
      settlementDate: settled.settlementDate,
      mismatches: [],
    });
    expect(rows[0]).toEqual({ k: '板', v: 'JSCC の清算値（10/13）', note: '（15:45）', marks: [] });
  });
});

// ---- (d)(e) 足を入れた画面（清算値の板）
const run = (s: State, ...a: Action[]) => a.reduce(reduce, s);
const m1 = settled.months[0];
if (!m1) throw new Error('限月が無い');
const atm = m1.atm.B.pick?.k as number;
/** ショートストラングル（ATM ±1,000 の put / call の売り） */
const strangle = run(
  reduce(initialState, {
    type: 'loaded',
    chain: settled,
    label: API_LABEL,
    origin: 'settlement',
  }),
  { type: 'addBoardLeg', expiry: m1.id, k: atm - 1000, optionType: 'put', side: 'sell' },
  { type: 'addBoardLeg', expiry: m1.id, k: atm + 1000, optionType: 'call', side: 'sell' },
);
const settings: ModelSettings = { ...DEFAULT_SETTINGS, feePerLot: strangle.feePerLot };
const pm = positionModel(settled, strangle.legs, strangle.atmBasis, CALENDAR, settings);
const base = pnlDomains(settled, pm.prepared, pm.ctx, settings) as PnlBase;

describe('(d) スプレッドコストは「—」', () => {
  it('足のスプレッドコスト（spreadless）は全部 null、今の板は値', () => {
    expect(legSpreadCosts(pm, settings, true)).toEqual([null, null]);
    // 清算値の板では建値 = bid = ask = mid なので spreadless でなくても 0（意味が無いので「—」にする）
    expect(legSpreadCosts(pm, settings)).toEqual([0, 0]);
  });

  it('指標のスプレッドコストは null で内訳は「—」', () => {
    const m = metricsModel({ base, scenario: strangle.scenario, unit: 'yen', spreadless: true });
    expect(m.premium.spreadCost).toBeNull();
    const row = metricsBreakdown(m).find((r) => r.k === 'スプレッドコスト');
    expect(row?.v).toBe('—');
    const plain = metricsModel({ base, scenario: strangle.scenario, unit: 'yen' });
    expect(plain.premium.spreadCost).toBe(0);
  });
});

describe('(e) 清算値の板の足 2 本（ショートストラングル）の損益グラフ', () => {
  it('建値は清算値段、系列（満期・指定日）は有限、スマイルつきで IV が出る', () => {
    expect(strangle.legs).toHaveLength(2);
    for (const l of strangle.legs) {
      const leg = l.leg;
      if (leg.kind !== 'option') throw new Error('OP の足');
      const row = m1.source.find((r) => r.k === leg.strike);
      expect(leg.entry).toBe(leg.type === 'put' ? row?.put.bid : row?.call.bid);
    }
    expect(m1.smile).not.toBeNull();
    for (const p of pm.prepared) expect(Number.isFinite(p.F)).toBe(true);
    const chart = pnlChartModel({
      base,
      scenario: { ...strangle.scenario, days: 5 },
      viewport: null,
      pnlY: strangle.pnlY,
      plotWidth: 600,
      plotHeight: 220,
    });
    expect(chart.empty).toBe(false);
    expect(chart.lines.length).toBeGreaterThanOrEqual(2);
    for (const line of chart.lines) {
      expect(line.ys.length).toBeGreaterThanOrEqual(2);
      expect(line.ys.every((y) => Number.isFinite(y))).toBe(true);
      expect(line.d.length).toBeGreaterThan(0);
    }
    // 指定日の線（理論値。スマイルの IV で評価）は細かく取る
    expect(Math.max(...chart.lines.map((l) => l.ys.length))).toBeGreaterThan(10);
  });
});

describe('当て直しの状態 S の基準日（AC14。marginFloorAt = シナリオの点・テール・追証の線が使う配線）', () => {
  it('清算値の板は d = 0・d = 1 とも清算値段の日 D（D 15:45 の前営業日 D−1 にしない）', () => {
    expect(marginFloorAt(base, { ...strangle.scenario, days: 0 }, HOL)?.baseDate).toBe(
      SETTLEMENT_DATE,
    );
    expect(marginFloorAt(base, { ...strangle.scenario, days: 1 }, HOL)?.baseDate).toBe(
      SETTLEMENT_DATE,
    );
    // d が進めば今の規則（D+2 15:45 の取引日 10/15 の前営業日 = 10/14）
    expect(marginFloorAt(base, { ...strangle.scenario, days: 2 }, HOL)?.baseDate).toBe(
      '2026-10-14',
    );
  });

  it('今の板は従来どおり（板の時刻 + d の取引日の前営業日）', () => {
    const live = run(
      reduce(initialState, { type: 'loaded', chain: now, label: API_LABEL, origin: 'api' }),
      { type: 'addBoardLeg', expiry: m1.id, k: atm - 1000, optionType: 'put', side: 'sell' },
    );
    const lpm = positionModel(now, live.legs, live.atmBasis, CALENDAR, settings);
    const lbase = pnlDomains(now, lpm.prepared, lpm.ctx, settings) as PnlBase;
    expect(lbase.ctx.jsccFrom).toBeUndefined();
    // latest = 10/13 21:31（夜間 = 取引日 10/14）→ d = 0 は 10/13、d = 1 は 10/15 の前営業日 10/14
    expect(marginFloorAt(lbase, { ...live.scenario, days: 0 }, HOL)?.baseDate).toBe('2026-10-13');
    expect(marginFloorAt(lbase, { ...live.scenario, days: 1 }, HOL)?.baseDate).toBe('2026-10-14');
  });
});

describe('理論価格の気配の中の位置（清算値の板は出さない）', () => {
  it('isSpreadless は清算値の板だけ', () => {
    expect(isSpreadless(settled)).toBe(true);
    expect(isSpreadless(now)).toBe(false);
    expect(isSpreadless(null)).toBe(false);
  });

  it('足・スマイルの操作行・板の行で、価格・IV は出し位置は null', () => {
    const fv = pm.rows.map((r) => legFairValue(settled, r));
    expect(fv).toHaveLength(2);
    expect(fv.every((f) => f !== null && f.price.length > 0 && f.position === null)).toBe(true);
    const act = smileAct(m1, atm, settled.r, false, true);
    expect('fair' in act && act.fair?.position).toBeNull();
    const withPos = smileAct(m1, atm, settled.r, false, false);
    expect('fair' in withPos && withPos.fair?.position).not.toBeNull();
    const texts = [...boardRowTexts(settled, m1, boardRows(settled, m1)).values()];
    const fairs = texts.flatMap((t) => [t.call.fair, t.put.fair]).filter((f) => f !== null);
    expect(fairs.length).toBeGreaterThan(10);
    expect(fairs.every((f) => f.position === null)).toBe(true);
    // 今の板は位置を出す
    const nowM = now.months[0];
    if (!nowM) throw new Error('限月');
    const nowFairs = [...boardRowTexts(now, nowM, boardRows(now, nowM)).values()].flatMap((t) => [
      t.call.fair,
      t.put.fair,
    ]);
    expect(nowFairs.some((f) => f !== null && f.position !== null)).toBe(true);
  });
});

describe('保存 → 復元の往復（最後に取れた板）', () => {
  it('reason・settlement_date・出どころ settlement が保たれる', () => {
    const json = buildSettlementChainJson();
    const back = readSavedBoard(serializeBoard(json, Date.parse('2026-10-14T03:00:00Z'), 'API'));
    expect(back).not.toBeNull();
    expect(back?.chain.reason).toBe('settlement');
    expect(back?.chain.settlementDate).toBe(SETTLEMENT_DATE);
    expect(back && savedOrigin(back.chain, back.label)).toBe('settlement');
    expect(back?.label).toBe('API');
  });
});
