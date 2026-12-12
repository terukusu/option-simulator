/**
 * 清算値の板（#415。設計 docs/design.md 5.7「板が無いとき」・6.1・7.1、13.1 K20）の判断と文言。純関数（DOM・通信・時計に依存しない）。
 *
 * 清算値の板 = JSCC が公開する日中の引けの清算値段から作った前営業日の板（`/api/settlement_chain`。bid = ask = 清算値段、
 * reason `settlement`）。使うのは今の板（`/api/chain`）が取れないときのフォールバックだけ:
 *
 * - 読むか（readsSettlement）: 表示中の板が無い、表示中が清算値の板、または表示中が保存した最後の板（古い板の印つき。
 *   ライブの板ではない）のときに `/api/chain` が失敗した（503・通信・形の不正など）。ログイン切れ（auth）では読まない
 *   （読んでも同じくログイン画面に飛ばされる）。表示中のライブの今の板があれば読まない（前の板のまま = 今の挙動）
 * - どれを出すか（pickFallback）: 表示中が清算値の板なら、読めた清算値の板が同じか新しければ置き換える（同じなら取得時刻
 *   だけ新しくなる）。表示中が保存した今の板なら、読めた清算値の板が新しいときだけ置き換える（同じなら保存した板のまま =
 *   開いたときの規則）。古い・読めなければ表示中のまま。板が無ければ、清算値の板と保存した最後の板の snapshot_at の
 *   新しい方（同じなら保存した板。ただし保存した板も清算値の板なら同じ中身なので読めた方）
 * - 市場ピルのタグ（settlementTag）: 清算値段の日が今の取引日（17:00 以降は次の営業日）と同じなら「当日の清算値」
 *   （公開の 16:10 ごろ〜17:00）、前営業日なら「前営業日の清算値」、それより前なら「MM/DD の清算値」。文が次に変わる
 *   時刻は settlementTagChangesAt（画面はその時刻にタイマーを 1 本だけ張る。ポーリングしない）
 */

import { jstDate } from '../../data/calendar';
import { tradingDayOf } from '../../data/jscc';
import { type Holidays, jstInstant, previousBusinessDay } from '../../model/time';

/** 市場ピルの警告のタグ（清算値段の日が前営業日） */
export const SETTLEMENT_TAG_PREVIOUS = '前営業日の清算値';
/** 市場ピルの警告のタグ（清算値段の日が今の取引日 = 公開の 16:10 ごろ〜17:00） */
export const SETTLEMENT_TAG_TODAY = '当日の清算値';
/** スマホの短縮形 */
export const SETTLEMENT_TAG_SHORT = '清算値';

/** YYYY-MM-DD → MM/DD */
const md = (d: string): string => `${d.slice(5, 7)}/${d.slice(8, 10)}`;

/**
 * 市場ピルのタグの文。now = ブラウザの今の時刻（epoch ミリ秒。null・非有限なら前営業日として扱う）。
 * 清算値段の日が今の取引日以後 → 当日、前営業日 → 前営業日、それより前 → `MM/DD の清算値`
 */
export function settlementTag(date: string, now: number | null, holidays: Holidays): string {
  if (now === null || !Number.isFinite(now)) return SETTLEMENT_TAG_PREVIOUS;
  const today = tradingDayOf(now, holidays);
  if (date >= today) return SETTLEMENT_TAG_TODAY;
  if (date === previousBusinessDay(today, holidays)) return SETTLEMENT_TAG_PREVIOUS;
  return `${md(date)} の清算値`;
}

const DAY_MS = 86_400_000;
/** 文が変わる時刻を探す日数（休業日の連続より十分長い） */
const TAG_SEARCH_DAYS = 20;

/**
 * settlementTag の文が now の後で次に変わる時刻（epoch ミリ秒）。取引日は JST の 17:00 にだけ進む（深夜 0 時・休業日は
 * 17:00 に進んだ日のまま）ので、now の後の各日の 17:00 を調べ、文が今と違う最初の時刻を返す。変わらない（「MM/DD の
 * 清算値」のまま）・now が有限でなければ null
 */
export function settlementTagChangesAt(
  date: string,
  now: number,
  holidays: Holidays,
): number | null {
  if (!Number.isFinite(now)) return null;
  const current = settlementTag(date, now, holidays);
  const day0 = Date.parse(`${jstDate(now)}T00:00:00Z`);
  for (let k = 0; k <= TAG_SEARCH_DAYS; k++) {
    const at = jstInstant(new Date(day0 + k * DAY_MS).toISOString().slice(0, 10), 17, 0);
    if (at <= now) continue;
    if (settlementTag(date, at, holidays) !== current) return at;
  }
  return null;
}

/** 清算値の板（bid = ask）か = 気配の幅に関わる値（スプレッドコスト・理論価格の気配の中の位置）を「—」にするか */
export function isSpreadless(chain: { reason: string } | null): boolean {
  return chain?.reason === 'settlement';
}

/** 市場ピルの詳細の理由の 1 行（清算値の板だけ） */
export function settlementNote(date: string): string {
  return `今の板が取れないため、${md(date)} の日中の引けの清算値段（JSCC）から作った板を表示。気配・約定・日経平均は無く、次の公開（営業日の 16 時過ぎ）まで値は変わらない`;
}

/** 判断に使う板の一部（Chain の形） */
export interface BoardBrief {
  reason: string;
  snapshotAt: number;
}

/** `/api/chain` の失敗の種類（ChainLoadError の kind。それ以外の例外は other） */
export type BoardFailure = 'invalid' | 'http' | 'auth' | 'network' | 'other';

/** `/api/chain` が失敗したときに清算値の板を読むか */
export function readsSettlement(
  shown: BoardBrief | null,
  failure: BoardFailure,
  /** 表示中の板が保存した最後の板（古い板の印。state.boardStale） */
  shownStale = false,
): boolean {
  if (failure === 'auth') return false;
  return shown === null || shown.reason === 'settlement' || shownStale;
}

/**
 * 出す板: settlement = 読めた清算値の板、saved = 保存した最後の板（古い板の印つき）、keep = 表示中の板のまま、none = 板なし
 * （どちらも無い）。keep と none は今の失敗の扱い（エラーを出す）
 */
export type FallbackPick = 'settlement' | 'saved' | 'keep' | 'none';

export function pickFallback(i: {
  /** 表示中の板（readsSettlement が真のときだけ呼ぶので、無いか清算値の板か保存した板） */
  shown: BoardBrief | null;
  /** 表示中の板が保存した最後の板（古い板の印） */
  shownStale?: boolean;
  /** 読めた清算値の板（読めなければ null） */
  settlement: BoardBrief | null;
  /** 保存した最後の板（無い・壊れていれば null） */
  saved: BoardBrief | null;
}): FallbackPick {
  const { shown, settlement, saved } = i;
  if (shown !== null) {
    if (settlement === null) return 'keep';
    // 表示中が清算値の板 = 同じか新しければ置き換え。保存した今の板 = 新しいときだけ（同じなら保存した板 = 開いたときの規則）
    if (shown.reason === 'settlement') {
      return settlement.snapshotAt >= shown.snapshotAt ? 'settlement' : 'keep';
    }
    return i.shownStale === true && settlement.snapshotAt > shown.snapshotAt
      ? 'settlement'
      : 'keep';
  }
  if (settlement === null) return saved === null ? 'none' : 'saved';
  if (saved === null) return 'settlement';
  if (settlement.snapshotAt > saved.snapshotAt) return 'settlement';
  if (settlement.snapshotAt < saved.snapshotAt) return 'saved';
  return saved.reason === 'settlement' ? 'settlement' : 'saved';
}
