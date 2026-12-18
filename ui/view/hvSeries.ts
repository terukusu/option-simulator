/**
 * HV（実現ボラ）の日次の系列と、推移のパネルの足への写像（#438。画面に出すのは #439）。docs/design.md 13.4「AI のツール
 * iv_stats」の `hv` と同じ計算: `/api/atm_daily` の 1 営業日の組（data/atmDaily.ts の atmMoves = 同じ限月のフォワード
 * どうし・欠けた日と限月の合わない日は組まない）の対数変化を組の並びのままつなぎ、最後の N 本で
 * HV = sqrt(245 / N × Σ r²)（model/ivStats.ts の rollingVol・HV_DAYS_PER_YEAR）。AI の `hv`（ui/view/aiIvStats.ts）も
 * 組と対数変化を hvLogReturns で作る（画面の HV と AI の HV が同じ元になる）。
 *
 * - 確定前の日の仮の値: 最後の確定日 D の次の営業日 P の値を、今の板の同じ限月のフォワードを仮の終値にして作る
 *   （板の取引日が P か、P の夜間 = 取引日が P の次の営業日でその日の 08:00 JST より前のときだけ）。足への写像では
 *   P と P の次の営業日の足に当てる（右端の夜間の足も今の値で見える）
 * - 足の取引日は ui/view/ivHistory.ts の ivTradingDayStart（17:00 からは次の取引日）、週足・月足の期間は
 *   ivPeriodStart / ivNextPeriodStart（docs/ui-redesign.md §4.7）
 * - 純関数（DOM・通信・時計に依存しない）
 */

import { type AtmDailyDay, type AtmMove, atmMoves, type ChainMonth } from '../../data';
import {
  type Holidays,
  HV_DAYS_PER_YEAR,
  nextBusinessDay,
  realizedVol,
  rollingVol,
} from '../../model';
import {
  type IvTf,
  isIvPeriodTf,
  ivNextPeriodStart,
  ivPeriodStart,
  ivTradingDayStart,
} from './ivHistory';

/** 選べる HV の本数（営業日の組の数）と既定（iv30 の期間に合う 20） */
export const HV_WINDOWS = [5, 10, 20, 60] as const;
export type HvWindow = (typeof HV_WINDOWS)[number];
export const HV_DEFAULT_WINDOW: HvWindow = 20;

/** 日ごとの HV（d = 組の d1。hv は %（年率 × 100）で丸めない。provisional = 確定前の日の仮の値） */
export interface HvDay {
  d: string;
  hv: number;
  provisional: boolean;
}

/** 仮の値の入力（t = 板のスナップショットの UNIX 秒、forwards = 限月ごとの合成先物のフォワード（円）） */
export interface HvProvisional {
  t: number;
  forwards: readonly { lastTradingDay: string; F: number }[];
}

/** 足ごとの HV（値の無い取引日は null。仮の値を当てた足は provisional） */
export interface HvBarValue {
  hv: number | null;
  provisional: boolean;
}

const JST_S = 9 * 3600;
/** UNIX 秒 → JST の日付（YYYY-MM-DD） */
const jstDate = (t: number): string => new Date((t + JST_S) * 1000).toISOString().slice(0, 10);
/** 日付 → その日の 00:00 JST の UNIX 秒 */
const dayStartT = (d: string): number => Date.parse(`${d}T00:00:00Z`) / 1000 - JST_S;
/** 取引日が P の次の営業日の板で仮の値を作る上限の時（JST。その日の 8:00 より前 = P の夜間。後は日次の遅れた日中） */
export const PROVISIONAL_NIGHT_END_H = 8;
const toSet = (h: Holidays): ReadonlySet<string> =>
  h instanceof Set ? h : new Set(h as readonly string[]);

/**
 * 1 営業日の組と対数変化（AI の `hv` と画面の HV の共通の元）。rets[i] = ln(1 + moves[i].dx)。
 * 前提: days は検証済み（d の昇順・重複なし）
 */
export function hvLogReturns(
  days: readonly AtmDailyDay[],
  holidays: Holidays,
): { moves: AtmMove[]; rets: number[] } {
  const moves = atmMoves(days, holidays, 1);
  return { moves, rets: moves.map((m) => Math.log(1 + m.dx)) };
}

/** 仮の値の今の値と基準（last.l1 で合えば f1、無ければ last.l2 で合えば f2。合わなければ null） */
function provisionalReturn(last: AtmDailyDay, p: HvProvisional): number | null {
  const byL1 = p.forwards.find((x) => x.lastTradingDay === last.l1);
  const byL2 =
    byL1 === undefined && last.l2 !== null
      ? p.forwards.find((x) => x.lastTradingDay === last.l2)
      : undefined;
  const hit = byL1 ?? byL2;
  const f0 = byL1 !== undefined ? last.f1 : byL2 !== undefined ? last.f2 : null;
  if (hit === undefined || f0 === null) return null;
  if (!(Number.isFinite(hit.F) && hit.F > 0 && Number.isFinite(f0) && f0 > 0)) return null;
  return Math.log(hit.F / f0);
}

/**
 * 日次の HV(n) の系列（d の昇順）。n が正の整数でなければ空。組が n 本に満たない間の日・組の無い日は入れない。
 * provisional を渡し、板が最後の日次の後で、板の取引日が P（最後の日の次の営業日）か、P の次の営業日でその日の
 * 08:00 JST より前（P の夜間）で、板の限月が最後の日の l1 / l2 と合えば、末尾に { d: P, provisional: true } を 1 個足す
 */
export function hvDaily(
  days: readonly AtmDailyDay[],
  holidays: Holidays,
  n: number,
  provisional?: HvProvisional | null,
): HvDay[] {
  if (!(Number.isInteger(n) && n > 0)) return [];
  const { moves, rets } = hvLogReturns(days, holidays);
  const out: HvDay[] = [];
  rollingVol(rets, n, HV_DAYS_PER_YEAR).forEach((v, i) => {
    if (v !== null) out.push({ d: (moves[i] as AtmMove).d1, hv: v * 100, provisional: false });
  });
  const last = days[days.length - 1];
  if (!provisional || last === undefined) return out;
  if (!(Number.isFinite(provisional.t) && provisional.t > last.t)) return out;
  const set = toSet(holidays);
  const p = nextBusinessDay(last.d, set);
  const td = jstDate(ivTradingDayStart(provisional.t, set));
  const p2 = nextBusinessDay(p, set);
  // P の次の営業日の取引日は、P の夜間（その日の 08:00 JST より前）だけ。日中（日次が 1 日遅れた）は 2 営業日分の動きに
  // なるので作らない
  if (td !== p && !(td === p2 && provisional.t < dayStartT(p2) + PROVISIONAL_NIGHT_END_H * 3600))
    return out;
  const r = provisionalReturn(last, provisional);
  if (r === null) return out;
  // 最後の n − 1 本の組と仮の組の n 本だけで計算する（rollingVol の最後の値と同じ）
  const v = realizedVol(
    rets.slice(Math.max(0, rets.length - n + 1)).concat(r),
    n,
    HV_DAYS_PER_YEAR,
  );
  if (v !== null) out.push({ d: p, hv: v * 100, provisional: true });
  return out;
}

/**
 * 正規化した板の限月から仮の値の入力を作る（合成先物が使える = syntheticOk で F が有限の正の数の限月だけ。
 * フォールバックの F = 先物価格は限月・定義が違うので入れない）。snapshotT は板の UNIX 秒
 */
export function hvProvisionalInput(
  snapshotT: number,
  months: readonly Pick<ChainMonth, 'lastTradingDay' | 'F' | 'syntheticOk'>[],
): HvProvisional {
  return {
    t: snapshotT,
    forwards: months
      .filter((m) => m.syntheticOk && Number.isFinite(m.F) && m.F > 0)
      .map((m) => ({ lastTradingDay: m.lastTradingDay, F: m.F })),
  };
}

/**
 * 日次の HV を足に当てる（足と同じ長さ・同じ順）。1 分〜日足は足の取引日の値、週足・月足は期間の中で値がある最後の日の
 * 値。値の無い取引日は null（前の日の値で埋めない）。仮の値（系列の最後の provisional、d = P）は P と P の次の営業日
 * （夜間の足の取引日）の両方に当てる。前提: series は d の昇順（hvDaily の出力）、bars は t の昇順
 */
export function hvForBars(
  series: readonly HvDay[],
  bars: readonly { t: number }[],
  tf: IvTf,
  nonTradingDays: ReadonlySet<string>,
): HvBarValue[] {
  const points: HvDay[] = [...series];
  const tail = series[series.length - 1];
  if (tail?.provisional) points.push({ ...tail, d: nextBusinessDay(tail.d, nonTradingDays) });
  const none: HvBarValue = { hv: null, provisional: false };
  if (!isIvPeriodTf(tf)) {
    const byDay = new Map(points.map((x) => [x.d, x]));
    return bars.map((b) => {
      const x = byDay.get(jstDate(ivTradingDayStart(b.t, nonTradingDays)));
      return x ? { hv: x.hv, provisional: x.provisional } : none;
    });
  }
  const ts = points.map((x) => dayStartT(x.d));
  let j = 0;
  return bars.map((b) => {
    const from = ivPeriodStart(b.t, tf);
    const to = ivNextPeriodStart(b.t, tf);
    while (j < ts.length && (ts[j] as number) < from) j++;
    let k = j;
    while (k < ts.length && (ts[k] as number) < to) k++;
    const x = k > j ? (points[k - 1] as HvDay) : undefined;
    return x ? { hv: x.hv, provisional: x.provisional } : none;
  });
}
