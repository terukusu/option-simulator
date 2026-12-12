/**
 * 清算値の板（#415 AC6・main の追加の決定）: JSCC の清算値段から作った前営業日の板（`/api/settlement_chain` と同じ形。
 * 合成の値は scripts/synthBoard.ts の buildSettlementChainJson = latest の仕様の Black-76 の理論値）。
 *
 * - 検証: reason `settlement`・`settlement_date` を受ける（保存した板でも落とさない）。形の違う settlement_date は拒否
 * - 正規化: bid = ask の板から F（合成先物）・ATM の IV・スマイルが出る（気配の IV は無いので気配の価格から求める）
 * - JSCC の基準日: 清算値の板は清算値段の日（今の板は板の時刻の取引日の前営業日のまま）。食い違いの印の文
 */

import { describe, expect, it } from 'vitest';
import { validateChainJson } from '../../data/chainJson';
import { chainJsccBaseDate, JSCC_MIN_DATE, jsccBaseDate } from '../../data/jscc';
import { buildMarketContext } from '../../data/legs';
import { normalizeChain } from '../../data/normalize';
import { sourceMismatches } from '../../data/sourceMismatch';
import settlementFixture from '../../fixtures/synthetic/settlement_chain.json';
import { jstInstant } from '../../model/time';
import {
  buildSettlementChainJson,
  type ChainSpec,
  SETTLEMENT_DATE,
  SPECS,
} from '../../scripts/synthBoard';
import { fixture } from '../support/fixtures';
import { makeSvi, sviTotalVariance } from '../support/synthChain';

const latest = SPECS.find((s) => s.name === 'latest') as ChainSpec;

describe('清算値の板の JSON の検証', () => {
  it('合成の清算値の板（コミット済みの fixture）は通り、reason・settlement_date を保つ', () => {
    const res = validateChainJson(settlementFixture);
    expect(res.ok ? [] : res.errors).toEqual([]);
    if (!res.ok) return;
    expect(res.value.reason).toBe('settlement');
    expect(res.value.settlement_date).toBe(SETTLEMENT_DATE);
    expect(res.value.source).toBe('jscc_settlement');
    expect(res.value.delayed_minutes).toBe(0);
    expect(res.value.spot.price).toBeNull();
    for (const m of res.value.months) {
      for (const r of m.rows) {
        for (const s of [r.call, r.put]) {
          expect(s.bid).toBe(s.ask);
          expect(s.quotation).toBe(s.bid);
          expect(s.price).toBe(s.bid);
          expect(s.quotation_date).toBe(SETTLEMENT_DATE);
          expect(s.bid_iv).toBeNull();
          expect(s.delta).toBeNull();
        }
      }
    }
  });

  it('settlement_date が実在の日付でなければ拒否、無ければ通る（任意）', () => {
    const bad = structuredClone(settlementFixture) as Record<string, unknown>;
    bad.settlement_date = '2026-02-30';
    const r1 = validateChainJson(bad);
    expect(r1.ok).toBe(false);
    if (!r1.ok) expect(r1.errors.join('\n')).toMatch(/settlement_date: 存在しない日付/);
    bad.settlement_date = 20261013;
    expect(validateChainJson(bad).ok).toBe(false);
    delete bad.settlement_date;
    const r2 = validateChainJson(bad);
    expect(r2.ok).toBe(true);
    if (r2.ok) expect(r2.value.settlement_date).toBeUndefined();
  });

  it('知らない reason は今までどおり拒否（settlement は通る）', () => {
    const j = structuredClone(settlementFixture) as Record<string, unknown>;
    j.reason = 'settled';
    const r = validateChainJson(j);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.join('\n')).toMatch(/settlement のどれでもない/);
  });
});

describe('清算値の板の正規化（AC6）', () => {
  // 丸めない理論値の板（気配の IV なし・bid = ask = Black-76 の理論値）
  const exact = normalizeChain(buildSettlementChainJson({ round: false }));

  it('settlementDate = settlement_date（無ければ snapshot_at の JST の日付）、今の板は null', () => {
    expect(exact.reason).toBe('settlement');
    expect(exact.settlementDate).toBe(SETTLEMENT_DATE);
    const noDate = buildSettlementChainJson();
    delete noDate.settlement_date;
    expect(normalizeChain(noDate).settlementDate).toBe(SETTLEMENT_DATE);
    // 今の板に settlement_date があっても使わない
    const now = { ...fixture('latest'), settlement_date: '2026-10-09' };
    expect(normalizeChain(now).settlementDate).toBeNull();
  });

  it('気配の IV が無い板として扱う（印を出さず、気配の価格から IV を求める）', () => {
    expect(exact.quoteIvProvided).toBe(false);
    expect(exact.evalTime).toBe(jstInstant(SETTLEMENT_DATE, 15, 45));
  });

  it.each(latest.months.map((m, i) => [m.contractMonth, i] as const))(
    '%s: F は真の F の ±1 円、ATM の IV は真の値の ±0.1pt、スマイルがある',
    (_id, i) => {
      const spec = latest.months[i] as (typeof latest.months)[number];
      const m = exact.months[i];
      if (!m) throw new Error('限月が無い');
      expect(m.syntheticOk).toBe(true);
      expect(Math.abs(m.F - spec.F)).toBeLessThanOrEqual(1);
      expect(m.smile).not.toBeNull();
      const pick = m.atm.B.pick;
      if (!pick || !m.smile) throw new Error('ATM・スマイルが無い');
      const svi = makeSvi(m.T, spec.atmVol, spec.leftVol, Math.log(0.6), spec.rho ?? -0.7);
      const truth = Math.sqrt(sviTotalVariance(svi, Math.log(pick.k / spec.F)) / m.T) * 100;
      const got = m.smile.smile.sigma(Math.log(pick.k / m.F)) * 100;
      expect(Math.abs(got - truth)).toBeLessThanOrEqual(0.1);
    },
  );

  it('呼値に丸めた板（fixture と同じ）でも F・スマイルが出る', () => {
    const rounded = normalizeChain(buildSettlementChainJson());
    for (const [i, m] of rounded.months.entries()) {
      const spec = latest.months[i] as (typeof latest.months)[number];
      expect(Math.abs(m.F - spec.F)).toBeLessThanOrEqual(5);
      expect(m.smile).not.toBeNull();
    }
  });
});

describe('清算値の板の JSCC の基準日（main の追加の決定）', () => {
  const HOL = new Set<string>();
  const settled = normalizeChain(buildSettlementChainJson());

  it('清算値の板は清算値段の日（D 15:45 の板の前営業日 D−1 ではない）', () => {
    expect(jsccBaseDate(settled.snapshotAt, HOL, null)).toBe('2026-10-12');
    expect(chainJsccBaseDate(settled, HOL, null)).toBe(SETTLEMENT_DATE);
  });

  it('当て直しの状態 S の基準日の下限（MarketContext.jsccFrom）= 清算値段の日の 17:00（今の板は無し）', () => {
    expect(buildMarketContext(settled).jsccFrom).toBe(jstInstant(SETTLEMENT_DATE, 17, 0));
    expect(jsccBaseDate(jstInstant(SETTLEMENT_DATE, 17, 0), HOL, null)).toBe(SETTLEMENT_DATE);
    expect('jsccFrom' in buildMarketContext(normalizeChain(fixture('latest')))).toBe(false);
  });

  it('今の板は今の規則（板の時刻の取引日の前営業日）のまま', () => {
    const now = normalizeChain(fixture('pre_open'));
    expect(chainJsccBaseDate(now, HOL, null)).toBe(jsccBaseDate(now.snapshotAt, HOL, null));
    expect(chainJsccBaseDate(now, HOL, null)).toBe('2026-10-12');
  });

  it('下限（データの始まり）より前は null、清算値段の日が無い・形が違えば null', () => {
    expect(SETTLEMENT_DATE < JSCC_MIN_DATE).toBe(true);
    expect(chainJsccBaseDate(settled, HOL)).toBeNull();
    const d = { snapshotAt: settled.snapshotAt, reason: 'settlement' };
    expect(chainJsccBaseDate({ ...d, settlementDate: '2026-12-09' }, HOL)).toBe('2026-12-09');
    expect(chainJsccBaseDate({ ...d, settlementDate: null }, HOL, null)).toBeNull();
    expect(chainJsccBaseDate({ ...d, settlementDate: '12/09' }, HOL, null)).toBeNull();
  });

  it('食い違いの印 jscc_date: 基準日 D の当て直しと揃えば出ない、遡れば「板の清算値段の日」で出る', () => {
    const base = {
      names: { chain: 'jscc_settlement', jscc: 'bigquery' } as const,
      board: settled,
      calendar: { ok: false, holidays: HOL, coveredUntil: null },
      jsccDate: chainJsccBaseDate(settled, HOL, null),
      settlementBoard: true,
      jsccKeys: [],
      jscc: null,
      ivBars: 0,
      ivNow: false,
    };
    const factors = (date: string) =>
      ({ status: 'ok', data: { businessDate: date } }) as unknown as Parameters<
        typeof sourceMismatches
      >[0]['jsccFactors'];
    expect(sourceMismatches({ ...base, jsccFactors: factors(SETTLEMENT_DATE) })).toEqual([]);
    const [m] = sourceMismatches({ ...base, jsccFactors: factors('2026-10-09') });
    expect(m?.kind).toBe('jscc_date');
    expect(m?.text).toBe('JSCC の基準日が板と揃っていない（板の清算値段の日 10/13・JSCC 10/09）');
    // 今の板は今の文のまま
    const [n] = sourceMismatches({
      ...base,
      names: { chain: 'quotes', jscc: 'bigquery' },
      settlementBoard: false,
      jsccFactors: factors('2026-10-09'),
    });
    expect(n?.text).toBe('JSCC の基準日が板と揃っていない（板の前営業日 10/13・JSCC 10/09）');
  });
});
