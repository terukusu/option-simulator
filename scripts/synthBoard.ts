/**
 * 合成の板 JSON（開発の既定・テストの固定の板）を作る。値はすべて架空（市場の実データは使わない）。
 *
 * Black-76 + SVI のスマイルから理論価格を作り、呼値で丸めて bid / ask を付ける（tests/support/synthChain.ts）。
 * そこに実データの「形」（設計 4 章・付録 A）を真似た欠損を足す:
 * - 2 限月（1 限月は先物と限月違い、2 限月は先物と同じ限月）+ 先物 1 本（直近四半期）
 * - ファー OTM の翼（put は両限月とも −55% まで。call は 1 限月 +33%、2 限月 +30% まで）
 * - 片側気配・気配なし（2 限月の 40% 超の put。両側の行もスプレッドが広い）、
 *   call の翼は上場を絞る（20〜30% は数本で両側、1 限月の 30% 超は ask だけ 1 本。付録 A.2）、気配の無い行
 * - データ元の IV（bid_iv / ask_iv）が欠けた行、約定（price・iv・データ元のグリーク）は一部の行だけ
 * - 不安定な行: ask ≤ 5 円は翼に自然に出る。IV の分解能の帯 > 5pt は 1 限月の 52% 超の put を
 *   ask 1 円にして意図的に入れる（AC16）
 *
 * 生成は決定的（種固定）。`npm run fixtures` が fixtures/synthetic/ に書き、
 * `npm run fixtures:check`（CI）がコミット済みのファイルと一致するか検査する。
 */

import { type ChainJson, type ChainRow, type ChainSide, SCHEMA_VERSION } from '../data/chainTypes';
import { black76Greeks, black76Price, type OptionType } from '../model/black76';
import { impliedVol } from '../model/iv';
import { roundOptionPrice } from '../model/tick';
import { jstInstant, sqInstant, yearFraction } from '../model/time';
import type { Quote } from '../model/types';
import { makeSvi, rng, sviTotalVariance, synthChain } from '../tests/support/synthChain';
import { buildAiAttachFixture } from './aiAttachFixture';
import { buildAiToolsFixture } from './aiToolsFixture';

export interface MonthSpec {
  contractMonth: string;
  lastTradingDay: string;
  sqDate: string;
  /** 真の F（合成先物） */
  F: number;
  /** ATM の IV と 40% OTM put の IV（SVI を決める） */
  atmVol: number;
  leftVol: number;
  /** 行使価格の範囲（F からの割合） */
  lowPct: number;
  highPct: number;
  seed: number;
  spreadTicks?: [number, number];
  /** ATM ±5% のスプレッド（片側の呼値数。夜間の広いスプレッド） */
  atmSpreadTicks?: [number, number];
  /** 気配なしにする行（F からの比 K/F に最も近い行使価格） */
  dropAt?: number[];
  /** データ元の bid_iv / ask_iv を欠かす行（気配はある。OTM 側だけ） */
  ivMissingAt?: number[];
  /**
   * put の OTM 度がこれを超える行は ask 1 円・bid なし（AC16 の「IV の分解能の帯 > 5pt」の行。
   * 1 限月の深い翼で 1 円の価格は ±0.5 円が IV で 5pt 超になる）。null なら無し
   */
  putWingOneYenFrom?: number;
  /** put の OTM 度がこれを超える行は片側・気配なしが混じる（null なら無し） */
  putWingSparseFrom: number | null;
  /** SVI の ρ（既定 −0.7。大きくすると call の翼の IV が上がる） */
  rho?: number;
  /**
   * call の翼（OTM 20% 超）の行使価格（K/F の比。500 円に丸める）。上場が薄い実態（付録 A.2）に合わせて
   * 本数を絞る。twoSided は両側気配、askOnly は ask だけ
   */
  callWing: { twoSided: number[]; askOnly: number[] };
  /** 約定のある側の割合 */
  tradeRatio: number;
  /** 建玉を入れるか（夜間序盤は全行 null） */
  positions: boolean;
  /** 行使価格を直接指定する（省略時は fixtureStrikes。322 行の板で使う） */
  strikes?: readonly number[];
}

export interface ChainSpec {
  /** 出力ファイル名（拡張子なし） */
  name: string;
  /** スナップショット時刻（JST の 'YYYY-MM-DD'・時・分） */
  snapshot: { date: string; hour: number; minute: number };
  reason: ChainJson['reason'];
  spot: { price: number; date: string; hour: number; minute: number };
  future: {
    price: number | null;
    /** 先物の約定時刻（スナップショットの何分前か） */
    minutesBefore: number;
    contractMonth: string;
    lastTradingDay: string;
    sqDate: string;
  };
  /** 清算値の日付（null なら清算値を入れない） */
  quotationDate: string | null;
  r: number;
  months: MonthSpec[];
}

const NOV = { contractMonth: '2026-11', lastTradingDay: '2026-11-12', sqDate: '2026-11-13' };
const DEC = { contractMonth: '2026-12', lastTradingDay: '2026-12-10', sqDate: '2026-12-11' };

/** 固定の板のパターン。値は架空（2026-10-13 の板に「似せた」だけ）。 */
export const SPECS: readonly ChainSpec[] = [
  {
    // 夜間 21:31。最新の使える板（開発の既定）
    name: 'latest',
    snapshot: { date: '2026-10-13', hour: 21, minute: 31 },
    reason: 'latest',
    spot: { price: 67777, date: '2026-10-13', hour: 15, minute: 45 },
    future: { price: 67880, minutesBefore: 6, ...DEC },
    quotationDate: '2026-10-13',
    r: 0.005,
    months: [
      {
        ...NOV,
        F: 67810,
        atmVol: 0.25,
        leftVol: 0.62,
        lowPct: 0.55,
        highPct: 0.2,
        seed: 101,
        dropAt: [1.06, 0.88],
        ivMissingAt: [0.95, 1.03],
        putWingSparseFrom: null,
        rho: -0.5,
        callWing: { twoSided: [1.21, 1.245, 1.28], askOnly: [1.33] },
        putWingOneYenFrom: 0.52,
        tradeRatio: 0.25,
        positions: true,
      },
      {
        ...DEC,
        F: 67885,
        atmVol: 0.255,
        leftVol: 0.55,
        lowPct: 0.55,
        highPct: 0.2,
        seed: 202,
        dropAt: [0.84],
        ivMissingAt: [0.97],
        putWingSparseFrom: 0.4,
        callWing: { twoSided: [1.205, 1.225, 1.245, 1.265, 1.28, 1.295], askOnly: [] },
        tradeRatio: 0.15,
        positions: true,
      },
    ],
  },
  {
    // 夜間の序盤 17:01。行使価格が少なく、ATM のスプレッドが広い、建玉は全行 null、約定はほぼ無い
    name: 'night_early',
    snapshot: { date: '2026-10-13', hour: 17, minute: 1 },
    reason: 'latest',
    spot: { price: 67777, date: '2026-10-13', hour: 15, minute: 45 },
    future: { price: 67900, minutesBefore: 0, ...DEC },
    quotationDate: '2026-10-13',
    r: 0.005,
    months: [
      {
        ...NOV,
        F: 67830,
        atmVol: 0.252,
        leftVol: 0.7,
        lowPct: 0.25,
        highPct: 0.15,
        seed: 303,
        atmSpreadTicks: [10, 16],
        putWingSparseFrom: null,
        rho: -0.5,
        callWing: { twoSided: [], askOnly: [] },
        tradeRatio: 0.03,
        positions: false,
      },
      {
        ...DEC,
        F: 67905,
        atmVol: 0.256,
        leftVol: 0.55,
        lowPct: 0.25,
        highPct: 0.15,
        seed: 404,
        atmSpreadTicks: [10, 16],
        putWingSparseFrom: 0.4,
        callWing: { twoSided: [], askOnly: [] },
        tradeRatio: 0.03,
        positions: false,
      },
    ],
  },
  {
    // 寄り前に API が返す「板寄せ前の最後のスナップショット」（日中 15:40。reason = pre_open。設計 7.2・Q5）
    name: 'pre_open',
    snapshot: { date: '2026-10-13', hour: 15, minute: 40 },
    reason: 'pre_open',
    spot: { price: 67720, date: '2026-10-13', hour: 15, minute: 40 },
    future: { price: 67700, minutesBefore: 1, ...DEC },
    quotationDate: '2026-10-09',
    r: 0.005,
    months: [
      {
        ...NOV,
        F: 67640,
        atmVol: 0.248,
        leftVol: 0.62,
        lowPct: 0.55,
        highPct: 0.2,
        seed: 505,
        dropAt: [1.07],
        ivMissingAt: [0.96],
        putWingSparseFrom: null,
        rho: -0.5,
        callWing: { twoSided: [1.21, 1.245, 1.28], askOnly: [1.33] },
        putWingOneYenFrom: 0.52,
        tradeRatio: 0.25,
        positions: true,
      },
      {
        ...DEC,
        F: 67705,
        atmVol: 0.253,
        leftVol: 0.55,
        lowPct: 0.55,
        highPct: 0.2,
        seed: 606,
        putWingSparseFrom: 0.4,
        callWing: { twoSided: [1.205, 1.225, 1.245, 1.265, 1.28, 1.295], askOnly: [] },
        tradeRatio: 0.15,
        positions: true,
      },
    ],
  },
];

/**
 * 行使価格: ATM ±10% は 125 円、±25% は 250 円、その外は 1,000 円刻み（実際は 500〜2,500 円の飛び）。
 * 上側は F × (1 + highPct) 未満まで、その先は extra（call の翼）だけ。
 */
export function fixtureStrikes(
  F: number,
  lowPct: number,
  highPct: number,
  extra: readonly number[] = [],
): number[] {
  const out: number[] = [];
  const start = Math.floor((F * (1 - lowPct)) / 1000) * 1000;
  const end = F * (1 + highPct);
  for (let k = start; k <= end; ) {
    out.push(k);
    const m = Math.abs(k / F - 1);
    const step = m < 0.1 ? 125 : m < 0.25 ? 250 : 1000;
    // 刻みが変わる境目で格子からずれないよう、次の刻みの倍数に揃える
    k = Math.floor(k / step) * step + step;
  }
  // call の翼（OTM 20% 超）: 指定した比の行使価格だけを足す（500 円に丸める）
  for (const x of extra) {
    const k = Math.round((F * x) / 500) * 500;
    if (k > end && !out.includes(k)) out.push(k);
  }
  out.sort((a, b) => a - b);
  return out;
}

function nearestStrike(strikes: readonly number[], target: number): number {
  let best = strikes[0] as number;
  for (const k of strikes) if (Math.abs(k - target) < Math.abs(best - target)) best = k;
  return best;
}

/** 小数 d 桁に丸める（−0 を出さない）。 */
function round(v: number, d: number): number {
  const s = 10 ** d;
  const x = Math.round(v * s) / s;
  return x === 0 ? 0 : x;
}

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

/** epoch ミリ秒を JST の ISO 8601（+09:00）に。 */
export function isoJst(t: number): string {
  const d = new Date(t + 9 * 3_600_000);
  return (
    `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}` +
    `T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}+09:00`
  );
}

/** その立会の開始時刻（夜間 17:00、日中 8:45。JST）。 */
export function sessionStart(snapshot: number): number {
  const jst = new Date(snapshot + 9 * 3_600_000);
  const date = jst.toISOString().slice(0, 10);
  const minutes = jst.getUTCHours() * 60 + jst.getUTCMinutes();
  if (minutes >= 17 * 60) return jstInstant(date, 17, 0);
  if (minutes < 8 * 60 + 45) {
    // 夜間（翌朝まで）: 前日の 17:00
    return jstInstant(date, 17, 0) - 86_400_000;
  }
  return jstInstant(date, 8, 45);
}

/** 約定時刻: スナップショットの 1〜120 分前。その立会の開始より前にはしない。 */
function tradeTime(snapshot: number, rand: () => number): number {
  const start = sessionStart(snapshot);
  const span = Math.floor((snapshot - start) / 60_000);
  const back = 1 + Math.floor(rand() * 120);
  return snapshot - Math.min(back, Math.max(span, 0)) * 60_000;
}

function ivPct(type: OptionType, price: number | null, F: number, K: number, T: number, r: number) {
  if (price === null || !(price > 0)) return null;
  const res = impliedVol(type, price, F, K, T, r);
  return res.ok ? round(res.sigma * 100, 2) : null;
}

interface SideContext {
  type: OptionType;
  k: number;
  F: number;
  T: number;
  r: number;
  vol: number;
  quote: Quote;
  snapshot: number;
  spec: MonthSpec;
  quotationDate: string | null;
  ivMissing: boolean;
  isAtm: boolean;
  rand: () => number;
}

function makeSide(c: SideContext): ChainSide {
  const { type, k, F, T, r, vol, quote, spec, rand } = c;
  const theo = black76Price(type, F, k, T, vol, r);
  const hasQuote = quote.bid !== null || quote.ask !== null;
  const traded = hasQuote && rand() < spec.tradeRatio;
  const mid =
    quote.bid !== null && quote.ask !== null ? (quote.bid + quote.ask) / 2 : (quote.ask ?? null);
  const price = traded && mid !== null ? Math.max(roundOptionPrice(mid), 1) : null;
  const greeks = traded ? black76Greeks(type, F, k, T, vol, r) : null;
  const otm = type === 'put' ? 1 - k / F : k / F - 1;
  // 建玉: ATM 付近と put の翼に厚く、ITM は薄い（架空の形）
  const oi = spec.positions
    ? Math.round((otm >= -0.02 ? 3000 * Math.exp(-Math.abs(otm) * 4) + 200 : 50) * (0.5 + rand()))
    : null;
  return {
    bid: quote.bid,
    ask: quote.ask,
    bid_iv: c.ivMissing ? null : ivPct(type, quote.bid, F, k, T, r),
    ask_iv: c.ivMissing ? null : ivPct(type, quote.ask, F, k, T, r),
    price,
    price_time: price === null ? null : isoJst(tradeTime(c.snapshot, rand)),
    iv: price === null ? null : ivPct(type, price, F, k, T, r),
    volume: price === null ? null : 1 + Math.floor(rand() * 400),
    positions: oi,
    quotation: c.quotationDate === null ? null : Math.max(roundOptionPrice(theo), 1),
    quotation_date: c.quotationDate,
    // データ元のグリークと同じ単位（原資産 1 単位あたり。設計 5.6「データ元のグリークの単位」）: Black-76 の δ・Γ（1 円あたり）・Θ（円 / 暦日）・V（円 / IV 1pt）。
    // データ元と違い Γ を小数 4 桁に丸めず、約定の IV ではなく生成の IV・スナップショット時刻の F で付ける（架空）
    delta: greeks ? round(greeks.delta, 4) : null,
    gamma: greeks ? round(greeks.gamma, 8) : null,
    theta: greeks ? round(greeks.theta / 365, 4) : null,
    vega: greeks ? round(greeks.vega / 100, 4) : null,
    is_atm: c.isAtm,
  };
}

function buildMonth(spec: MonthSpec, snapshot: number, r: number, quotationDate: string | null) {
  const T = yearFraction(snapshot, sqInstant(spec.sqDate));
  const wing = [...spec.callWing.twoSided, ...spec.callWing.askOnly];
  const strikes = spec.strikes
    ? [...spec.strikes]
    : fixtureStrikes(spec.F, spec.lowPct, spec.highPct, wing);
  const askOnlyKs = new Set(spec.callWing.askOnly.map((x) => nearestStrike(strikes, spec.F * x)));
  const svi = makeSvi(T, spec.atmVol, spec.leftVol, Math.log(0.6), spec.rho ?? -0.7);
  const drop = (spec.dropAt ?? []).map((x) => nearestStrike(strikes, spec.F * x));
  const ivMissing = new Set(
    (spec.ivMissingAt ?? []).map((x) => nearestStrike(strikes, spec.F * x)),
  );
  const atmK = nearestStrike(strikes, spec.F);
  const synthOpts: Parameters<typeof synthChain>[0] = {
    F: spec.F,
    T,
    r,
    strikes,
    svi,
    seed: spec.seed,
    drop,
  };
  if (spec.spreadTicks) synthOpts.spreadTicks = spec.spreadTicks;
  if (spec.atmSpreadTicks) synthOpts.atmSpreadTicks = spec.atmSpreadTicks;
  const chain = synthChain(synthOpts);
  const rand = rng(spec.seed * 7919 + 13);
  const rows: ChainRow[] = chain.rows.map((row) => {
    const vol = Math.sqrt(sviTotalVariance(svi, Math.log(row.k / spec.F)) / T);
    const call = { ...row.call };
    const put = { ...row.put };
    const putOtm = 1 - row.k / spec.F;
    const callOtm = row.k / spec.F - 1;
    if (spec.putWingOneYenFrom !== undefined && putOtm > spec.putWingOneYenFrom) {
      put.bid = null;
      put.ask = 1;
    }
    if (spec.putWingSparseFrom !== null && putOtm > spec.putWingSparseFrom) {
      // 使えない翼（付録 A.2: 2 限月の 40% 超の put は両側 28%・平均 8 / 45 円）:
      // 両側 4 割（スプレッドが広い）、ask だけ 4 割、気配なし 2 割
      const u = rand();
      const theo = black76Price('put', spec.F, row.k, T, vol, r);
      if (u < 0.4) {
        put.bid = Math.max(1, Math.floor(theo * 0.3));
        put.ask = Math.max(put.bid + 5, Math.ceil(theo * 2.5) + 4);
      } else {
        put.bid = null;
        if (u >= 0.8) put.ask = null;
      }
    }
    if (callOtm > 0.2) {
      if (askOnlyKs.has(row.k)) call.bid = null;
      else if (call.bid === null && call.ask !== null) {
        // 20〜30% の翼は数本だけ上場し、両側気配がある（付録 A.2）
        call.bid = 1;
        call.ask = Math.max(call.ask, 2);
      }
    }
    const side = (type: OptionType, q: Quote): ChainSide =>
      makeSide({
        type,
        k: row.k,
        F: spec.F,
        T,
        r,
        vol,
        quote: q,
        snapshot,
        spec,
        quotationDate,
        // IV 欠損は OTM 側の気配だけ（K < F は put、それ以外は call）
        ivMissing: ivMissing.has(row.k) && (type === 'put') === row.k < spec.F,
        isAtm: row.k === atmK,
        rand,
      });
    return { k: row.k, call: side('call', call), put: side('put', put) };
  });
  return {
    contract_month: spec.contractMonth,
    last_trading_day: spec.lastTradingDay,
    sq_date: spec.sqDate,
    rows,
  };
}

/** 仕様から板の JSON を作る。 */
export function buildChainJson(spec: ChainSpec): ChainJson {
  const snapshot = jstInstant(spec.snapshot.date, spec.snapshot.hour, spec.snapshot.minute);
  return {
    schema_version: SCHEMA_VERSION,
    snapshot_at: isoJst(snapshot),
    delayed_minutes: 15,
    reason: spec.reason,
    source: 'synthetic',
    spot: {
      price: spec.spot.price,
      price_time: isoJst(jstInstant(spec.spot.date, spec.spot.hour, spec.spot.minute)),
    },
    future: {
      price: spec.future.price,
      price_time:
        spec.future.price === null ? null : isoJst(snapshot - spec.future.minutesBefore * 60_000),
      contract_month: spec.future.contractMonth,
      last_trading_day: spec.future.lastTradingDay,
      sq_date: spec.future.sqDate,
    },
    months: spec.months.map((m) => buildMonth(m, snapshot, spec.r, spec.quotationDate)),
  };
}

/** JSON の書き出し: 見出しは字下げ、行は 1 行 1 行使価格（差分を読みやすく、サイズを抑える）。 */
export function serializeChainJson(json: ChainJson): string {
  const { months, ...head } = json;
  const lines: string[] = ['{'];
  for (const [key, value] of Object.entries(head)) {
    lines.push(`  ${JSON.stringify(key)}: ${JSON.stringify(value)},`);
  }
  lines.push('  "months": [');
  months.forEach((m, mi) => {
    const { rows, ...mh } = m;
    lines.push('    {');
    for (const [key, value] of Object.entries(mh)) {
      lines.push(`      ${JSON.stringify(key)}: ${JSON.stringify(value)},`);
    }
    lines.push('      "rows": [');
    rows.forEach((row, ri) => {
      lines.push(`        ${JSON.stringify(row)}${ri + 1 < rows.length ? ',' : ''}`);
    });
    lines.push('      ]');
    lines.push(`    }${mi + 1 < months.length ? ',' : ''}`);
  });
  lines.push('  ]');
  lines.push('}');
  return `${lines.join('\n')}\n`;
}

/** 書き出すファイル（fixtures/synthetic/ からの相対パス → 中身）。 */
export function buildFixtureFiles(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const spec of SPECS) out[`${spec.name}.json`] = serializeChainJson(buildChainJson(spec));
  // ツールの出力の見本（#135。中継の pytest が結果の形に通す）
  const latest = SPECS.find((s) => s.name === 'latest') as ChainSpec;
  // 保有の文脈（#302）は後の板（t₀ + 3 日）で作る
  out['ai_tools.json'] = buildAiToolsFixture(
    JSON.parse(out[`${latest.name}.json`] as string),
    buildLaterChainJson(),
  );
  // 会話の添付の見本の要求（#369。中継の pytest と vitest が同じ要求を使う）
  out['ai_attach.json'] = buildAiAttachFixture();
  // 合成の清算値の板（#415。dev の DEV_SETTLEMENT=1 と ui:check の --settlement が配る）
  out['settlement_chain.json'] = serializeChainJson(buildSettlementChainJson());
  return out;
}

/** 322 行の板の行使価格の本数（設計 9 章「板は 322 行 × 2 種別を 16 ms」） */
export const WIDE_STRIKE_COUNT = 322;

/** F の周りに 125 円刻みで count 本（F − 20,000 円付近から）。 */
export function wideStrikes(F: number, count = WIDE_STRIKE_COUNT): number[] {
  const start = Math.round((F - 20_000) / 125) * 125;
  return Array.from({ length: count }, (_, i) => start + i * 125);
}

/**
 * 322 行 × 2 限月の板（性能の確認・ジャンプのテスト用）。latest と同じ時刻・先物で、行使価格だけを
 * 125 円刻みの 322 本にする。fixtures/synthetic/ には入れない（`npm run fixtures -- --wide` は
 * fixtures/local/ に書く。約 650 KB をリポジトリに足さない）。
 */
export function buildWideChainJson(): ChainJson {
  const base = SPECS.find((s) => s.name === 'latest') as ChainSpec;
  return buildChainJson({
    ...base,
    name: 'synthetic_wide',
    months: base.months.map((m) => ({
      ...m,
      callWing: { twoSided: [], askOnly: [] },
      strikes: wideStrikes(m.F),
    })),
  });
}

/** 'YYYY-MM-DD' に暦日を足す（UTC の暦で数える。時差に依らない）。 */
function addDays(date: string, days: number): string {
  const t = Date.parse(`${date}T00:00:00Z`) + days * 86_400_000;
  return new Date(t).toISOString().slice(0, 10);
}

/**
 * 建ててから時間がたった板（#299。前の板で建てた足の時価評価の確認・テスト用。値は架空）: latest の days 日後
 * （既定 3 日 = 2026-10-16 21:31）の板。F・先物を約 1.3% 下げ、ATM の IV を 2pt 上げ、乱数の種を変える。
 * 行使価格は latest と同じ（latest で入れた足の行が残る）。fixtures/synthetic/ には入れない
 * （`npm run fixtures -- --later` は fixtures/local/synthetic_later.json に書く）。
 */
export function buildLaterChainJson(days = 3): ChainJson {
  const base = SPECS.find((s) => s.name === 'latest') as ChainSpec;
  const shift = 0.987;
  const move = (v: number) => Math.round((v * shift) / 5) * 5;
  return buildChainJson({
    ...base,
    name: 'synthetic_later',
    snapshot: { ...base.snapshot, date: addDays(base.snapshot.date, days) },
    spot: { ...base.spot, price: move(base.spot.price), date: addDays(base.spot.date, days) },
    future: { ...base.future, price: base.future.price === null ? null : move(base.future.price) },
    quotationDate: base.quotationDate === null ? null : addDays(base.quotationDate, days),
    months: base.months.map((m) => ({
      ...m,
      F: move(m.F),
      atmVol: m.atmVol + 0.02,
      seed: m.seed + 1000,
      // latest と同じ行使価格（翼の比は latest の F で決めた本数のまま）
      strikes: fixtureStrikes(m.F, m.lowPct, m.highPct, [
        ...m.callWing.twoSided,
        ...m.callWing.askOnly,
      ]),
    })),
  });
}

/**
 * 気配だけの供給元で欠けうる側の項目（docs/data-sources.md 2 章。#154・#272）: 気配の IV・約定・約定 IV・データ元のグリーク・
 * 取引高・建玉・清算値・ATM の表示
 */
export const QUOTES_ONLY_NULL_KEYS = [
  'bid_iv',
  'ask_iv',
  'price',
  'price_time',
  'iv',
  'volume',
  'positions',
  'quotation',
  'quotation_date',
  'delta',
  'gamma',
  'theta',
  'vega',
  'is_atm',
] as const satisfies readonly (keyof ChainSide)[];

/**
 * 気配だけの板: 欠けうる項目（QUOTES_ONLY_NULL_KEYS と日経平均）をすべて null にした写し（気配 bid / ask と限月・先物だけが
 * 残る）。fixture のファイルにはしない（テスト・ui:check の --quotes-only が既存の合成の板から作る）
 */
export function quotesOnlyChainJson(json: ChainJson): ChainJson {
  const out = structuredClone(json);
  out.source = 'quotes-only';
  out.spot = { price: null, price_time: null };
  for (const m of out.months) {
    for (const row of m.rows) {
      for (const side of [row.call, row.put]) {
        for (const k of QUOTES_ONLY_NULL_KEYS) (side as unknown as Record<string, null>)[k] = null;
      }
    }
  }
  return out;
}

/** 合成の清算値の板の清算値段の日（latest と同じ日。日中の引け 15:45 の値） */
export const SETTLEMENT_DATE = '2026-10-13';

/**
 * 合成の清算値の板（#415。`/api/settlement_chain` と同じ形）: latest の仕様（F・SVI のスマイル・行使価格）で、清算値段の日の
 * 15:45 の Black-76 の理論値を清算値段にした板。各側 bid = ask = price = quotation = 清算値段・quotation_date = 清算値段の日、
 * 気配の IV・約定時刻・グリーク・数量・建玉・ATM の表示は null、日経平均は null、遅れ 0。round = 呼値に丸める（1 円未満は
 * 1 円。fixture・ui:check の板）、false = 丸めない理論値（F・IV の回復のテスト）。値は架空
 */
export function buildSettlementChainJson(opts: { round?: boolean } = {}): ChainJson {
  const round = opts.round ?? true;
  const base = SPECS.find((s) => s.name === 'latest') as ChainSpec;
  const snapshot = jstInstant(SETTLEMENT_DATE, 15, 45);
  const months = base.months.map((spec) => {
    const T = yearFraction(snapshot, sqInstant(spec.sqDate));
    const strikes = spec.strikes
      ? [...spec.strikes]
      : fixtureStrikes(spec.F, spec.lowPct, spec.highPct, [
          ...spec.callWing.twoSided,
          ...spec.callWing.askOnly,
        ]);
    const svi = makeSvi(T, spec.atmVol, spec.leftVol, Math.log(0.6), spec.rho ?? -0.7);
    const side = (type: OptionType, k: number): ChainSide => {
      const vol = Math.sqrt(sviTotalVariance(svi, Math.log(k / spec.F)) / T);
      const theo = black76Price(type, spec.F, k, T, vol, base.r);
      const p = round ? Math.max(roundOptionPrice(theo), 1) : theo;
      return {
        bid: p,
        ask: p,
        bid_iv: null,
        ask_iv: null,
        price: p,
        price_time: null,
        iv: null,
        volume: null,
        positions: null,
        quotation: p,
        quotation_date: SETTLEMENT_DATE,
        delta: null,
        gamma: null,
        theta: null,
        vega: null,
        is_atm: null,
      };
    };
    return {
      contract_month: spec.contractMonth,
      last_trading_day: spec.lastTradingDay,
      sq_date: spec.sqDate,
      rows: strikes.map((k) => ({ k, call: side('call', k), put: side('put', k) })),
    };
  });
  return {
    schema_version: SCHEMA_VERSION,
    snapshot_at: isoJst(snapshot),
    delayed_minutes: 0,
    reason: 'settlement',
    source: 'jscc_settlement',
    settlement_date: SETTLEMENT_DATE,
    spot: { price: null, price_time: null },
    future: {
      price: base.future.price,
      price_time: null,
      contract_month: base.future.contractMonth,
      last_trading_day: base.future.lastTradingDay,
      sq_date: base.future.sqDate,
    },
    months,
  };
}
