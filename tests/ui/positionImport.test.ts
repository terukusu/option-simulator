import { describe, expect, it } from 'vitest';
import type { Chain, ReadResult, ReadRow } from '../../data';
import { evaluatePosition, ZERO_SCENARIO } from '../../model';
import { CALENDAR } from '../../ui/calendar';
import { serializeWorkspace } from '../../ui/persist';
import { type Action, initialState, MAX_TABS, reduce, type State } from '../../ui/state';
import { newTabUndoActions } from '../../ui/view/newTab';
import { positionModel } from '../../ui/view/position';
import {
  appendUndoActions,
  CSV_NOTICE,
  csvEntryBlocked,
  dupKeys,
  editRow,
  fillYear,
  hiddenRow,
  IMPORT_NOTICE,
  type ImportRow,
  importEntryBlocked,
  importPlan,
  initialRows,
  legsOverText,
  MARK_TEXT,
  mixedReason,
  netRows,
  netWithTab,
  openedAtOf,
  openedAtOfDay,
  readBlocked,
  readBlockedReload,
  readErrorText,
  readReload,
  rowView,
  tabLegsOverText,
  tabSameKeys,
} from '../../ui/view/positionImport';
import { TABS_FULL_TEXT } from '../../ui/view/tabs';
import { boardsT0AndLater } from '../support/laterChain';

/**
 * #318 AC3・AC8・AC11: 画像から読み取った結果 → 確認表 → 新しい保有のタブ（ui/view/positionImport.ts）。
 * 合成の板 t₀（latest。2026-10-13 21:31 JST・限月 2026-11 / 2026-12・先物 2026-12）と t₀ + 3 日の板。値は架空。
 */

const { t0, later } = boardsT0AndLater();
const holidays = initialState.calendar.holidays;
const load = (s: State, c: Chain) => reduce(s, { type: 'loaded', chain: c, label: 'x' });
const run = (s: State, ...acts: Action[]) => acts.reduce(reduce, s);
const S0 = load(initialState, t0);

const row = (p: Partial<ReadRow> = {}): ReadRow => ({
  product: 'op_large',
  expiry_year: 2026,
  expiry_month: 12,
  type: 'P',
  strike: 64000,
  side: 'sell',
  qty: 2,
  price: 1500,
  opened_on: '2026-10-01',
  trade: null,
  opened_time: null,
  ...p,
});
const result = (...rows: ReadRow[]): ReadResult => ({ kind: 'positions', rows, remaining_usd: 2 });
const jst0 = (y: number, m: number, d: number) => Date.UTC(y, m - 1, d) - 9 * 3_600_000;

function planOk(rows: ImportRow[], st: State = S0, held = true, chain: Chain = t0) {
  const p = importPlan(rows, chain, holidays, st, held);
  if (!p.ok) throw new Error(`入れられない: ${p.reasons.join(' / ')}`);
  return p;
}

describe('openedAtOfDay（建てた日の 0:00 JST）', () => {
  it('YYYY-MM-DD → その日の 0:00 JST（前日の 15:00 UTC）', () => {
    expect(openedAtOfDay('2026-10-01')).toBe(Date.parse('2026-09-30T15:00:00Z'));
    expect(openedAtOfDay('2026-02-30')).toBeNull();
    expect(openedAtOfDay('2026/10/01')).toBeNull();
  });
});

describe('AC3: 行の判定と足の組み立て', () => {
  it('板の限月・板の行使価格の行は板の足（建値 = 読んだ値、openedAt = 建てた日の 0:00 JST）', () => {
    const rows = initialRows(result(row()), t0, holidays);
    expect(rows[0]).toMatchObject({ expiry: '2026-12', type: 'P', k: 64000, include: true });
    const p = planOk(rows);
    const leg = p.legs[0];
    expect(leg?.leg).toMatchObject({
      kind: 'option',
      product: 'op_large',
      type: 'put',
      expiry: '2026-12',
      strike: 64000,
      side: 'sell',
      qty: 2,
      entry: 1500,
      openedAt: jst0(2026, 10, 1),
    });
    expect(leg?.leg.kind === 'option' && leg.leg.mid).not.toBeNull(); // 板の行の mid
    expect(leg?.optionMarket).toBeUndefined();
    expect(p.ivProvisional).toEqual([]);
    expect(p.ivNote).toBeNull();
  });

  it('板に無い行使価格の行は手入力の足（板の市場・その行使価格のスマイルの IV）', () => {
    const rows = initialRows(result(row({ type: 'C', strike: 92000, side: 'buy' })), t0, holidays);
    expect(rowView(rows[0] as ImportRow, t0, holidays).ivProvisional).toBe(false);
    const p = planOk(rows);
    const leg = p.legs[0];
    if (leg?.leg.kind !== 'option') throw new Error('OP でない');
    expect(leg.leg.strike).toBe(92000);
    expect(leg.leg.iv).toBeGreaterThan(0);
    const m = t0.months.find((x) => x.id === '2026-12');
    expect(leg.leg.iv).toBeCloseTo(m?.smile?.smile.sigma(Math.log(92000 / (m?.F ?? 1))) ?? 0, 12);
    expect(leg.optionMarket).toBeUndefined(); // 板の限月 = 板の市場
    expect(leg.marks).not.toContain('no_board');
  });

  it('板に無い限月の行は手入力の足（SQ が最も近い板の限月の ATM IV・IV 仮・板なしの印）', () => {
    const rows = initialRows(
      result(row({ expiry_year: 2027, expiry_month: 3, strike: 60000 })),
      t0,
      holidays,
    );
    expect(rowView(rows[0] as ImportRow, t0, holidays).ivProvisional).toBe(true);
    const p = planOk(rows);
    expect(p.ivProvisional).toEqual([1]);
    // 入れた後の知らせ（足の印には残らないので、どの行の IV を確かめるかを示す。#318 レビュー S1）
    expect(p.ivNote).toContain('IV 仮の行があります（1 行目');
    expect(p.ivNote).toContain('足の詳細で IV を確かめて');
    const leg = p.legs[0];
    if (leg?.leg.kind !== 'option') throw new Error('OP でない');
    const dec = t0.months.find((x) => x.id === '2026-12');
    const k = dec?.atm.B.pick?.k ?? 0;
    expect(leg.leg.iv).toBeCloseTo(dec?.smile?.smile.sigma(Math.log(k / (dec?.F ?? 1))) ?? 0, 12);
    expect(leg.marks).toContain('no_board');
    expect(leg.optionMarket?.expiry).toBe('2027-03');
    expect(leg.leg.openedAt).toBe(jst0(2026, 10, 1));
    // 確認表だけの印は足の marks に入れない（保存の形を変えない）
    expect(leg.marks.some((x) => String(x).includes('仮'))).toBe(false);
  });

  it('先物の行は先物の足（商品・限月・建値・建てた日）', () => {
    const rows = initialRows(
      result(
        row({ product: 'fut_mini', type: null, strike: null, side: 'buy', qty: 3, price: 66000 }),
      ),
      t0,
      holidays,
    );
    const p = planOk(rows);
    const leg = p.legs[0];
    expect(leg?.leg).toMatchObject({
      kind: 'future',
      product: 'fut_mini',
      contract: '2026-12',
      side: 'buy',
      qty: 3,
      entry: 66000,
      openedAt: jst0(2026, 10, 1),
    });
    expect(leg?.futureMarket?.contract).toBe('2026-12');
  });

  it('商品 unknown の行は対象外で足に入らない', () => {
    const rows = initialRows(result(row({ product: 'unknown' }), row()), t0, holidays);
    expect(rows[0]?.include).toBe(false);
    expect(rowView(rows[0] as ImportRow, t0, holidays).excluded).toBe('unknown');
    expect(planOk(rows).legs).toHaveLength(1);
  });

  it('年の無い限月は今の板の日付から最も近い未来の同じ月（年を補った）', () => {
    const rows = initialRows(
      result(
        row({ expiry_year: null, expiry_month: 12 }),
        row({ expiry_year: null, expiry_month: 10 }),
      ),
      t0,
      holidays,
    );
    expect(rows.map((r) => [r.expiry, r.yearFilled])).toEqual([
      ['2026-12', true],
      // 2026-10 の SQ（10/9）は板の日付（10/13）より前 → 翌年
      ['2027-10', true],
    ]);
    expect(fillYear(11, t0, holidays)).toBe('2026-11');
    // 限月を直したら「年を補った」は消える
    expect(editRow(rows[0] as ImportRow, { expiry: '2027-12' }).yearFilled).toBe(false);
  });

  it('SQ 済みの限月の行は SQ 済みで足に入らない', () => {
    const rows = initialRows(result(row({ expiry_month: 10 }), row()), t0, holidays);
    expect(rowView(rows[0] as ImportRow, t0, holidays).excluded).toBe('sq_done');
    expect(rows[0]?.include).toBe(false);
    expect(planOk(rows).legs).toHaveLength(1);
  });

  it('null の欄が残る・建てた日が空・範囲外（枚数 0・100,001、建値 < 0）なら入れられず、理由が返る', () => {
    const base = initialRows(result(row()), t0, holidays)[0] as ImportRow;
    const cases: [Partial<ImportRow>, RegExp][] = [
      [{ k: null }, /行使価格が空/],
      [{ type: null }, /C \/ P が空/],
      [{ side: null }, /売買が空/],
      [{ expiry: null }, /限月が空/],
      [{ openedOn: null }, /建てた日が空/],
      [{ qty: 0 }, /枚数は 1〜100,000/],
      [{ qty: 100_001 }, /枚数は 1〜100,000/],
      [{ qty: 1.5 }, /枚数は 1〜100,000/],
      [{ entry: -1 }, /建値は 0 以上/],
      [{ entry: null }, /建値が空/],
      [{ openedOn: '2026-10-14' }, /建てた日が今の板より後/],
      [{ openedOn: '2026-13-01' }, /建てた日の形/],
    ];
    for (const [patch, re] of cases) {
      const p = importPlan([{ ...base, ...patch }], t0, holidays, S0, true);
      expect(p.ok, JSON.stringify(patch)).toBe(false);
      if (!p.ok) expect(p.reasons.join(' / ')).toMatch(re);
    }
    // 読み取りで null だった欄は「読めない」の印
    const unread = initialRows(result(row({ strike: null, opened_on: null })), t0, holidays)[0];
    expect(unread?.unreadable).toEqual(['k', 'openedOn']);
    // 外した行はエラーにしない。入れる行が 0 なら理由
    const off = importPlan([{ ...base, k: null, include: false }], t0, holidays, S0, true);
    expect(off).toEqual({ ok: false, reasons: ['入れる行がありません'] });
  });

  it('タブが上限なら入れられない（理由）', () => {
    const full = run(
      S0,
      ...Array.from({ length: MAX_TABS - 1 }, () => ({ type: 'addTab', mode: 'empty' }) as Action),
    );
    expect(full.tabs).toHaveLength(MAX_TABS);
    const p = importPlan(initialRows(result(row()), t0, holidays), t0, holidays, full, true);
    expect(p).toEqual({ ok: false, reasons: [TABS_FULL_TEXT] });
  });

  it('分割の約定（同じ銘柄 2 行）はまとめず 2 本', () => {
    const p = planOk(initialRows(result(row(), row({ price: 1520, qty: 1 })), t0, holidays));
    expect(p.legs.map((l) => [l.leg.qty, l.leg.entry])).toEqual([
      [2, 1500],
      [1, 1520],
    ]);
  });
});

describe('AC3: 新しいタブ・保有の印', () => {
  const work = run(S0, {
    type: 'addBoardLeg',
    expiry: '2026-11',
    k: 70000,
    optionType: 'call',
    side: 'buy',
  });

  it('「保有の印を付ける」オンで openPositionInNewTab の held: true。作業中のタブの足と印は変わらない', () => {
    const rows = initialRows(
      result(row(), row({ type: 'C', strike: 70000, side: 'buy' })),
      t0,
      holidays,
    );
    const p = planOk(rows, work, true);
    expect(p.action).toMatchObject({ type: 'openPositionInNewTab', held: true });
    const next = reduce(work, p.action);
    expect(next.tabs).toHaveLength(work.tabs.length + 1);
    const added = next.tabs.find((t) => t.id === next.activeTab);
    expect(added?.held).toBe(true);
    expect(next.legs).toHaveLength(2);
    const prev = next.tabs.find((t) => t.id === work.activeTab);
    expect(prev?.held).toBeUndefined();
    expect(prev?.saved?.legs).toEqual(work.legs.map(({ id: _id, ...rest }) => rest));
    expect(p.text).toBe('建玉 2 本を新しいタブに入れた');
    // [元に戻す]: 印を付けて入れたタブはそのまま戻せる（印を外したら変えた扱い）
    if (p.undo.target !== 'new_tab') throw new Error('new_tab');
    const undo = newTabUndoActions(next, p.undo.newTab);
    expect(Array.isArray(undo)).toBe(true);
    const back = (undo as Action[]).reduce(reduce, next);
    expect(back.tabs).toHaveLength(work.tabs.length);
    expect(back.activeTab).toBe(work.activeTab);
    const unheld = reduce(next, { type: 'setTabHeld', held: false });
    expect(newTabUndoActions(unheld, p.undo.newTab)).toBe('edited');
  });

  it('オフなら印なし', () => {
    const p = planOk(initialRows(result(row()), t0, holidays), work, false);
    expect('held' in p.action).toBe(false);
    const next = reduce(work, p.action);
    expect(next.tabs.find((t) => t.id === next.activeTab)?.held).toBeUndefined();
  });

  it('前の板の日付で建てた足は時価評価（シナリオ 0 の損益 = 符号 × 枚数 × 1,000 ×（今の値段 − 建値））', () => {
    // t₀ + 3 日の板を読んだ画面に、t₀ の日付で建てた売り P 2 枚・建値 1,500 円を取り込む
    const S3 = load(initialState, later);
    const rows = initialRows(result(row({ opened_on: '2026-10-13' })), later, holidays);
    const p = planOk(rows, S3, true, later);
    const st = reduce(S3, p.action);
    const leg = st.legs[0];
    if (leg?.leg.kind !== 'option' || leg.leg.mid == null) throw new Error('板の足でない');
    expect(leg.leg.openedAt).toBe(jst0(2026, 10, 13));
    expect(leg.leg.openedAt).toBeLessThan(later.snapshotAt);
    const m = positionModel(later, st.legs, 'B', CALENDAR);
    const ev = evaluatePosition(m.prepared, ZERO_SCENARIO, m.ctx);
    const want = -1 * 2 * 1000 * (leg.leg.mid - 1500);
    expect(ev.legs[0]?.pnl).toBeCloseTo(want, 6);
    expect(m.heldDays).toBeGreaterThan(0);
  });
});

describe('押せる / 押せない', () => {
  const st = {
    schema_version: 1,
    enabled: true,
    model: null,
    credential: null,
    counted: true,
    limit_usd: 3,
    remaining_usd: 2,
    resets_at: null,
  } as const;

  it('入口: 板なし → 理由、AI 無効・今日の上限 → 理由、状態を読んでいなければ押せる', () => {
    expect(importEntryBlocked(false, st)).toBe('板が無い');
    expect(importEntryBlocked(true, null)).toBeNull();
    expect(importEntryBlocked(true, { error: 'network' })).toBeNull();
    expect(importEntryBlocked(true, st)).toBeNull();
    expect(importEntryBlocked(true, { ...st, enabled: false })).toMatch(/無効/);
    expect(importEntryBlocked(true, { ...st, remaining_usd: 0 })).toMatch(/上限/);
  });

  it('[読み取る]: 板・状態・上限・読み取り中・画像の順', () => {
    const base = { hasChain: true, status: st, hasImage: true, reading: false };
    expect(readBlocked(base)).toBeNull();
    expect(readBlocked({ ...base, hasChain: false })).toMatch(/板/);
    expect(readBlocked({ ...base, status: null })).toMatch(/読んでいます/);
    expect(readBlocked({ ...base, status: { ...st, enabled: false } })).toMatch(/無効/);
    expect(readBlocked({ ...base, status: { ...st, remaining_usd: 0 } })).toMatch(/上限/);
    expect(readBlocked({ ...base, reading: true })).toMatch(/読み取り中/);
    expect(readBlocked({ ...base, hasImage: false })).toMatch(/画像を選んで/);
  });

  it('#341: session_expired の知らせ・押せない理由だけ [ページを読み直す]', () => {
    expect(readErrorText('session_expired')).toContain('[ページを読み直す]');
    expect(readReload('session_expired')).toBe(true);
    for (const c of ['network', 'timeout', 'too_large', 'bad_result', 'aborted', 'unavailable']) {
      expect(readReload(c)).toBe(false);
      expect(readErrorText(c)).not.toContain('[ページを読み直す]');
    }
    const expired = { error: 'session_expired' };
    expect(
      readBlocked({ hasChain: true, status: expired, hasImage: true, reading: false }),
    ).toContain('[ページを読み直す]');
    expect(readBlockedReload({ hasChain: true, status: expired })).toBe(true);
    expect(readBlockedReload({ hasChain: false, status: expired })).toBe(false);
    expect(readBlockedReload({ hasChain: true, status: { error: 'network' } })).toBe(false);
    expect(readBlockedReload({ hasChain: true, status: null })).toBe(false);
    expect(readBlockedReload({ hasChain: true, status: st })).toBe(false);
  });
});

describe('AC11・AC8: 送る前の注意・保存しない', () => {
  it('注意の文に「Anthropic」「保存しません」「切り取って」が入る', () => {
    const all = IMPORT_NOTICE;
    for (const w of ['Anthropic', '保存しません', '切り取って']) expect(all).toContain(w);
  });

  it('取り込みの後の作業の保存に画像（base64）・確認表だけの印が入らない', () => {
    const image = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4';
    const rows = initialRows(
      result(row({ expiry_year: 2027, expiry_month: 3, strike: 60000 }), row()),
      t0,
      holidays,
    );
    const st = reduce(S0, planOk(rows).action);
    const saved = serializeWorkspace(st, Date.parse('2026-10-13T13:00:00Z'));
    expect(saved).not.toContain(image.slice(0, 32));
    expect(saved).not.toContain('data:image');
    for (const w of ['IV 仮', '年を補った', '読めない', 'yearFilled', 'unreadable']) {
      expect(saved).not.toContain(w);
    }
  });
});

// ---------------------------------------------------------------- #403 約定明細

/** 約定明細の 1 行（新規の売り・2026-12 P 64000 が既定。値は架空） */
const ex = (p: Partial<ReadRow> = {}): ReadRow =>
  row({ trade: 'open', opened_time: '10:15', ...p });
const execs = (...rows: ReadRow[]) => ({ kind: 'executions' as const, rows });
const jstAt = (y: number, m: number, d: number, h: number, mi: number) =>
  Date.UTC(y, m - 1, d, h, mi) - 9 * 3_600_000;

describe('#403 AC2: 約定明細（1 行 = 1 約定・先入れ先出しの突き合わせ）', () => {
  it('openedAtOf: 日の 0:00 JST + 時刻の分（時刻なしは 0:00・形の違いは null）', () => {
    expect(openedAtOf('2026-10-05', '10:15')).toBe(jstAt(2026, 10, 5, 10, 15));
    expect(openedAtOf('2026-10-05', null)).toBe(jst0(2026, 10, 5));
    expect(openedAtOf('2026-10-05', '24:00')).toBeNull();
    expect(openedAtOf('2026-10-05', '9:05')).toBeNull();
    expect(openedAtOf('2026-02-30', '10:00')).toBeNull();
  });

  it('新規 3 枚 + 新規 2 枚 + 返済 4 枚 → 1 本目は決済済み・2 本目は残り 1 枚（建値・約定日時はその約定のまま）', () => {
    const rows = initialRows(
      execs(
        ex({ qty: 3, price: 1500, opened_on: '2026-10-01', opened_time: '09:00' }),
        ex({ qty: 2, price: 1600, opened_on: '2026-10-02', opened_time: '13:45' }),
        ex({ trade: 'close', side: 'buy', qty: 4, price: 900, opened_on: '2026-10-05' }),
      ),
      t0,
      holidays,
    );
    const net = netRows(rows, t0, holidays);
    expect(net.get(1)).toEqual({ closed: 3, remaining: 0, unmatched: 0 });
    expect(net.get(2)).toEqual({ closed: 1, remaining: 1, unmatched: 0 });
    expect(net.get(3)).toEqual({ closed: 0, remaining: 0, unmatched: 0 });
    const p = planOk(rows);
    expect(p.legs).toHaveLength(1);
    expect(p.legs[0]?.leg).toMatchObject({
      side: 'sell',
      qty: 1,
      entry: 1600,
      openedAt: jstAt(2026, 10, 2, 13, 45),
    });
    // 隠す行: 決済済みの新規と返済。残りのある新規は出す
    const views = rows.map((r) => rowView(r, t0, holidays));
    expect(rows.map((r, i) => hiddenRow(r, views[i] as never, net.get(r.key)))).toEqual([
      true,
      false,
      true,
    ]);
  });

  it('分割の約定は 1 件ずつ別の足（同じ銘柄・同じ建値・同じ時刻でもまとめない）', () => {
    const rows = initialRows(execs(ex({ qty: 1 }), ex({ qty: 1 }), ex({ qty: 2 })), t0, holidays);
    const p = planOk(rows);
    expect(p.legs.map((l) => l.leg.qty)).toEqual([1, 1, 2]);
    expect(p.text).toBe('建玉 3 本を新しいタブに入れた');
  });

  it('相手の新規が無い返済は減らさない（相手なし）・反対の売買だけが相手・別の銘柄は相手にしない', () => {
    const rows = initialRows(
      execs(
        ex({ qty: 2 }),
        // 同じ売り（反対でない）の返済・別の行使価格の返済・先物の返済 = どれも相手なし
        ex({ trade: 'close', side: 'sell', qty: 1, opened_time: '11:00' }),
        ex({ trade: 'close', side: 'buy', strike: 63000, qty: 1, opened_time: '11:00' }),
        ex({
          product: 'fut_mini',
          type: null,
          strike: null,
          trade: 'close',
          side: 'buy',
          qty: 1,
          price: 66000,
          opened_time: '11:00',
        }),
      ),
      t0,
      holidays,
    );
    const net = netRows(rows, t0, holidays);
    expect(net.get(1)?.remaining).toBe(2);
    expect([2, 3, 4].map((k) => net.get(k)?.unmatched)).toEqual([1, 1, 1]);
    expect(planOk(rows).legs.map((l) => l.leg.qty)).toEqual([2]);
  });

  it('返済の時刻より後の新規は相手にしない・同じ時刻は新規が先・同じ時刻の新規は上の行から', () => {
    const later = initialRows(
      execs(
        ex({ trade: 'close', side: 'buy', qty: 1, opened_time: '10:00' }),
        ex({ qty: 1, opened_time: '10:30' }),
      ),
      t0,
      holidays,
    );
    const n1 = netRows(later, t0, holidays);
    expect(n1.get(1)?.unmatched).toBe(1);
    expect(n1.get(2)?.remaining).toBe(1);
    // 時刻なし（同じ日の 0:00）: 返済が上の行でも新規が先
    const same = initialRows(
      execs(
        ex({ trade: 'close', side: 'buy', qty: 1, opened_time: null }),
        ex({ qty: 1, price: 1500, opened_time: null }),
        ex({ qty: 1, price: 1700, opened_time: null }),
      ),
      t0,
      holidays,
    );
    const n2 = netRows(same, t0, holidays);
    expect(n2.get(1)?.unmatched).toBe(0);
    expect(n2.get(2)?.remaining).toBe(0);
    expect(n2.get(3)?.remaining).toBe(1);
    expect(planOk(same).legs[0]?.leg).toMatchObject({ entry: 1700, openedAt: jst0(2026, 10, 1) });
  });

  it('外した行は突き合わせに入らない（外した新規の分は次の新規から減らす）', () => {
    const rows = initialRows(
      execs(
        ex({ qty: 1, price: 1500 }),
        ex({ qty: 1, price: 1600, opened_time: '10:20' }),
        ex({
          trade: 'close',
          side: 'buy',
          qty: 1,
          opened_time: '11:00',
        }),
      ),
      t0,
      holidays,
    );
    const off = rows.map((r) => (r.key === 1 ? editRow(r, { include: false }) : r));
    const net = netRows(off, t0, holidays);
    expect(net.has(1)).toBe(false);
    expect(net.get(2)?.remaining).toBe(0);
    // 外した新規も、決済されたもう 1 本も入らない = 入れる行が無い
    expect(importPlan(off, t0, holidays, S0, true)).toEqual({
      ok: false,
      reasons: ['残りのある新規の約定がありません'],
    });
    // 返済を外すと 2 本とも残る（外した 1 本目を除いて 1 本）
    const offClose = rows.map((r) => (r.key === 3 ? editRow(r, { include: false }) : r));
    expect(planOk(offClose).legs.map((l) => l.leg.entry)).toEqual([1500, 1600]);
    // 外した行は隠さない
    const v = rowView(off[0] as ImportRow, t0, holidays);
    expect(hiddenRow(off[0] as ImportRow, v, undefined)).toBe(false);
  });

  it('区分が読めない行は印「読めない」とエラー・返済の行は単価のエラーを出さない', () => {
    const rows = initialRows(
      execs(ex({ trade: null }), ex({ trade: 'close', side: 'buy', price: null })),
      t0,
      holidays,
    );
    expect(rows[0]?.unreadable).toContain('trade');
    expect(rowView(rows[0] as ImportRow, t0, holidays).errors).toEqual([
      { field: 'trade', reason: '区分（新規 / 返済）が空' },
    ]);
    expect(rowView(rows[1] as ImportRow, t0, holidays).errors).toEqual([]);
    const p = importPlan(rows, t0, holidays, S0, true);
    expect(p.ok).toBe(false);
    if (!p.ok) expect(p.reasons).toEqual(['1 行目: 区分（新規 / 返済）が空']);
  });

  it('約定日の判定は日の 0:00（同じ日の板より後の時刻は入れられる・翌日は入れられない）', () => {
    // t0 = 2026-10-13 21:31 JST
    const today = initialRows(
      execs(ex({ opened_on: '2026-10-13', opened_time: '23:50' })),
      t0,
      holidays,
    );
    expect(planOk(today).legs[0]?.leg.openedAt).toBe(jstAt(2026, 10, 13, 23, 50));
    const next = initialRows(
      execs(ex({ opened_on: '2026-10-14', opened_time: '00:10' })),
      t0,
      holidays,
    );
    expect(rowView(next[0] as ImportRow, t0, holidays).errors.map((e) => e.reason)).toEqual([
      '約定日が今の板より後',
    ]);
  });

  it('SQ 済み・対象外の約定は突き合わせに入らず、既定で隠す', () => {
    const rows = initialRows(
      execs(ex({ expiry_year: 2026, expiry_month: 9 }), ex({ product: 'unknown' })),
      t0,
      holidays,
    );
    const net = netRows(rows, t0, holidays);
    expect(net.size).toBe(0);
    const views = rows.map((r) => rowView(r, t0, holidays));
    expect(views.map((v) => v.excluded)).toEqual(['sq_done', 'unknown']);
    expect(rows.map((r, i) => hiddenRow(r, views[i] as never, undefined))).toEqual([true, true]);
  });

  it('先物の約定も突き合わせる（商品・限月が同じなら）', () => {
    const fut = (p: Partial<ReadRow>) =>
      ex({ product: 'fut_large', type: null, strike: null, price: 38000, ...p });
    const rows = initialRows(
      execs(
        fut({ side: 'buy', qty: 2 }),
        fut({ trade: 'close', side: 'sell', qty: 1, opened_time: '14:00' }),
      ),
      t0,
      holidays,
    );
    const p = planOk(rows);
    expect(p.legs).toHaveLength(1);
    expect(p.legs[0]?.leg).toMatchObject({ kind: 'future', qty: 1, side: 'buy' });
  });

  it('建玉の一覧（positions）の行は今までどおり（区分なし・時刻があれば分まで）', () => {
    const rows = initialRows(result(row({ trade: 'close', opened_time: '10:15' })), t0, holidays);
    expect(rows[0]).toMatchObject({ source: 'positions', trade: null, openedTime: '10:15' });
    expect(rowView(rows[0] as ImportRow, t0, holidays).errors).toEqual([]);
    expect(netRows(rows, t0, holidays).size).toBe(0);
    expect(
      hiddenRow(rows[0] as ImportRow, rowView(rows[0] as ImportRow, t0, holidays), undefined),
    ).toBe(false);
    expect(planOk(rows).legs[0]?.leg.openedAt).toBe(jstAt(2026, 10, 1, 10, 15));
  });

  it('CSV の入口は板が無いときだけ押せない・注意の文（送らない・保存しない・先入れ先出し）', () => {
    expect(csvEntryBlocked(true)).toBeNull();
    expect(csvEntryBlocked(false)).not.toBeNull();
    const all = CSV_NOTICE.join('\n');
    for (const w of ['送りません', '保存もしません', '先入れ先出し']) expect(all).toContain(w);
  });
});

describe('#403 レビュー対応', () => {
  it('B2: 足が保存の上限（200 本）を超えたら入れない（200 本は入る）', () => {
    const many = (n: number) =>
      initialRows(execs(...Array.from({ length: n }, () => ex({ qty: 1 }))), t0, holidays);
    expect(planOk(many(200)).legs).toHaveLength(200);
    expect(importPlan(many(201), t0, holidays, S0, true)).toEqual({
      ok: false,
      reasons: [legsOverText(201)],
    });
    expect(legsOverText(201)).toContain('200 本');
  });
  it('N2: 相手なしの返済は隠さない（印を見せる）', () => {
    const rows = initialRows(
      execs(
        ex({ trade: 'close', side: 'buy', qty: 1 }),
        ex({ trade: 'close', side: 'buy', qty: 1, strike: 63000 }),
      ),
      t0,
      holidays,
    );
    const open1 = initialRows(
      execs(ex({ qty: 1, opened_time: '09:00' })),
      t0,
      holidays,
    )[0] as ImportRow;
    const withOpen = [{ ...open1, key: 3 }, ...rows];
    const net = netRows(withOpen, t0, holidays);
    // 1 本目の返済は新規 3 と突き合う（隠す）・2 本目は相手なし（出す）
    const view = (r: ImportRow) => rowView(r, t0, holidays);
    const r1 = rows[0] as ImportRow;
    const r2 = rows[1] as ImportRow;
    expect(net.get(1)?.unmatched).toBe(0);
    expect(net.get(2)?.unmatched).toBe(1);
    expect(hiddenRow(r1, view(r1), net.get(1))).toBe(true);
    expect(hiddenRow(r2, view(r2), net.get(2))).toBe(false);
  });
});

describe('#403 再レビュー対応 R5（突き合わせの順）', () => {
  it('時刻の無い返済は、同じ日の前の行（新規 10:00）の後に来る（相手なしにならない）', () => {
    const rows = initialRows(
      execs(
        ex({ qty: 1, opened_on: '2026-10-05', opened_time: '10:00' }),
        ex({ trade: 'close', side: 'buy', qty: 1, opened_on: '2026-10-05', opened_time: null }),
      ),
      t0,
      holidays,
    );
    const net = netRows(rows, t0, holidays);
    expect(net.get(2)?.unmatched).toBe(0);
    expect(net.get(1)?.remaining).toBe(0);
  });
  it('同じ日の最初の行が時刻なしなら 0:00（後ろの時刻ありの新規は相手にしない）', () => {
    const rows = initialRows(
      execs(
        ex({ trade: 'close', side: 'buy', qty: 1, opened_on: '2026-10-05', opened_time: null }),
        ex({ qty: 1, opened_on: '2026-10-05', opened_time: '10:00' }),
      ),
      t0,
      holidays,
    );
    expect(netRows(rows, t0, holidays).get(1)?.unmatched).toBe(1);
  });
});

describe('#406 複数枚の画像・作業中のタブに足す', () => {
  const rowsOf = (st: State) => st.legs;
  /** 作業中のタブに足す（actions を順に） */
  function addCur(rows: ImportRow[], st: State, held = true) {
    const p = importPlan(rows, t0, holidays, st, held, 'B', 'current');
    if (!p.ok) throw new Error(`入れられない: ${p.reasons.join(' / ')}`);
    return { p, next: p.actions.reduce(reduce, st) };
  }
  // 作業中のタブ（印なし）に、建てた日 10/01 の P 64000 売り 3 枚（建玉の一覧から足した）
  const base = addCur(initialRows(result(row({ qty: 3 })), t0, holidays), S0, false).next;

  it('AC5: initialRows の keyFrom・image で番号は通し、画像の番号を持つ（CSV は null）', () => {
    const a = initialRows(result(row(), row()), t0, holidays, { image: 1 });
    const b = initialRows(result(row()), t0, holidays, { keyFrom: 3, image: 2 });
    expect(a.map((r) => [r.key, r.image])).toEqual([
      [1, 1],
      [2, 1],
    ]);
    expect(b.map((r) => [r.key, r.image])).toEqual([[3, 2]]);
    expect(initialRows(result(row()), t0, holidays)[0]?.image).toBeNull();
  });

  it('AC5: 前の画像の入れる行と全部の欄が同じ行に印（同じ画像の中の同じ行には付けない）', () => {
    const a = initialRows(result(row(), row()), t0, holidays, { image: 1 });
    const b = initialRows(result(row(), row({ qty: 1 })), t0, holidays, { keyFrom: 3, image: 2 });
    expect([...dupKeys([...a, ...b])]).toEqual([3]);
    // 前の画像の同じ行を外したら印は消える
    const off = a.map((r) => ({ ...r, include: false }));
    expect(dupKeys([...off, ...b]).size).toBe(0);
    expect(MARK_TEXT.dup).toBe('前の画像と同じ');
  });

  it('AC6: 建玉の一覧と約定明細が混ざったら入れない（違う方の画像の番号）', () => {
    const a = initialRows(result(row()), t0, holidays, { image: 1 });
    const b = initialRows(execs(ex()), t0, holidays, { keyFrom: 2, image: 2 });
    const reason = mixedReason([...a, ...b]);
    expect(reason).toContain('画像 2');
    expect(importPlan([...a, ...b], t0, holidays, S0, true)).toEqual({
      ok: false,
      reasons: [reason],
    });
    expect(mixedReason(a)).toBeNull();
  });

  it('AC7: 作業中のタブに足す = replaceLegs（前 + 読んだ足・expect = 前）、印、[元に戻す] で戻る', () => {
    const rows = initialRows(result(row({ type: 'C', strike: 70000 })), t0, holidays);
    const { p, next } = addCur(rows, base, true);
    expect(p.action).toMatchObject({ type: 'replaceLegs', tab: base.activeTab });
    expect(p.actions.map((a) => a.type)).toEqual(['replaceLegs', 'setTabHeld']);
    expect(next.tabs).toHaveLength(base.tabs.length);
    expect(rowsOf(next)).toHaveLength(2);
    expect(rowsOf(next)[0]).toEqual(rowsOf(base)[0]);
    expect(next.tabs.find((t) => t.id === next.activeTab)?.held).toBe(true);
    expect(p.text).toBe('建玉 1 本をタブ A に足した');
    if (p.undo.target !== 'current') throw new Error('current');
    const acts = appendUndoActions(next, p.undo.append);
    if (typeof acts === 'string') throw new Error(acts);
    const back = acts.reduce(reduce, next);
    expect(rowsOf(back)).toEqual(rowsOf(base));
    expect(back.tabs.find((t) => t.id === back.activeTab)?.held).toBeUndefined();
    // 足を編集したら戻さない
    const edited = reduce(next, { type: 'removeLeg', id: rowsOf(next)[1]?.id as number });
    expect(appendUndoActions(edited, p.undo.append)).toBe('edited');
  });

  it('AC7: 作業中のタブがすでに保有なら setTabHeld を出さない', () => {
    const heldTab = reduce(base, { type: 'setTabHeld', held: true });
    const { p } = addCur(initialRows(result(row({ strike: 62000 })), t0, holidays), heldTab, true);
    expect(p.actions).toHaveLength(1);
  });

  it('AC7: 約定明細の返済はタブの足を古い順に減らす（0 枚の足は外す・明細の新規と合わせて先入れ先出し）', () => {
    // タブ: 10/01 0:00 の売り 3 枚。明細: 10/02 新規 売り 2 枚・10/05 返済 買い 4 枚 → タブの足 3 枚 + 明細の新規 1 枚
    const rows = initialRows(
      execs(
        ex({ qty: 2, price: 1600, opened_on: '2026-10-02', opened_time: '13:45' }),
        ex({ trade: 'close', side: 'buy', qty: 4, opened_on: '2026-10-05' }),
      ),
      t0,
      holidays,
    );
    const net = netWithTab(rows, t0, holidays, base.legs);
    expect(net.tab).toEqual([3]);
    expect(net.rows.get(2)).toEqual({ closed: 0, remaining: 0, unmatched: 0, fromTab: 3 });
    expect(net.rows.get(1)).toEqual({ closed: 1, remaining: 1, unmatched: 0 });
    const { p, next } = addCur(rows, base, false);
    expect(rowsOf(next)).toHaveLength(1);
    expect(rowsOf(next)[0]?.leg).toMatchObject({ qty: 1, entry: 1600 });
    expect(p.text).toBe('建玉 1 本をタブ A に足した・返済で足 1 本を減らした');
    // 新しいタブならタブの足は減らさない（明細の新規 2 枚を減らし、残り 2 枚は相手なし）
    expect(netRows(rows, t0, holidays).get(2)).toEqual({ closed: 0, remaining: 0, unmatched: 2 });
  });

  it('AC7: 返済の時刻より後に建てたタブの足は減らさない・一部なら枚数を減らす', () => {
    const rows = initialRows(
      execs(ex({ trade: 'close', side: 'buy', qty: 1, opened_on: '2026-09-30' })),
      t0,
      holidays,
    );
    expect(netWithTab(rows, t0, holidays, base.legs).tab).toEqual([0]);
    const later = initialRows(
      execs(ex({ trade: 'close', side: 'buy', qty: 1, opened_on: '2026-10-03' })),
      t0,
      holidays,
    );
    const { p, next } = addCur(later, base, false);
    expect(rowsOf(next)[0]?.leg.qty).toBe(2);
    expect(p.text).toBe('タブ A の返済で足 1 本を減らした');
    // 建てた日時の無い足は最も古い扱い
    const noAt = base.legs.map((l) => {
      const { openedAt: _a, ...leg } = l.leg as typeof l.leg & { openedAt?: number };
      return { ...l, leg } as typeof l;
    });
    expect(netWithTab(rows, t0, holidays, noAt).tab).toEqual([1]);
  });

  it('AC7: 建玉の一覧の行がタブの足と同じなら印「このタブにある」', () => {
    const same = initialRows(result(row({ qty: 3 }), row({ qty: 2 })), t0, holidays);
    expect([...tabSameKeys(same, base.legs)]).toEqual([1]);
    expect(MARK_TEXT.inTab).toBe('このタブにある');
  });

  it('AC7: 足した後が 200 本を超えたら入れない', () => {
    const many = initialRows(
      result(...Array.from({ length: 200 }, (_, i) => row({ qty: 1, price: 1000 + i }))),
      t0,
      holidays,
    );
    expect(importPlan(many, t0, holidays, base, true, 'B', 'current')).toEqual({
      ok: false,
      reasons: [tabLegsOverText(201)],
    });
  });
});
