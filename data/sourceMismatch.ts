/**
 * 供給元の食い違いの印（#412 段階 C。設計 docs/design.md 7.4・7.5、docs/data-sources.md 3.1）。純関数（DOM・通信・時計に依存しない）。
 *
 * 領域ごとに供給元を混ぜたとき（板は自分の気配・JSCC は別の供給元など）に起きうる食い違いを、利用者に見える印にする。
 * 「混ぜている」= 比べる 2 領域の名乗り（data/sources.ts の SourceName）がどちらも none・unknown でなく、違うこと。
 * 同じ供給元（本番の全領域 optionchan）では calendar_sq 以外は判定に入らない。
 *
 * - jscc_date: 板と JSCC を混ぜていて（清算値の板 = 名乗り jscc_settlement も「混ぜている」に入る）、当て直しの r・g の基準日が板から求めた基準日と違う（当て直しが遡った）か、
 *   今の JSCC がまだ無い（not_ready）・当て直しに近い日が無い（no_recent）
 * - jscc_keys: 板と JSCC を混ぜていて、今の JSCC（ok）に足の銘柄が 1 件以上無い
 * - calendar_sq: 板の限月・先物の SQ 日・取引最終日が、画面の取引カレンダーで求めた値と違う（SQ 日が covered_until 以下の
 *   限月だけ。混ぜていなくても判定する。カレンダーを読めない（ok = false）ときは判定しない = 期限切れのタグが出る）
 * - iv_definition: 板と IV 推移を混ぜていて、IV 推移の足が 1 本以上あり、今の板から「今」の点が求まる（今の 1 点と過去の系列の
 *   iv30 の定義が違いうる。気配だけの板などで「今」の点が無ければ出さない）
 */

import { type Holidays, lastTradingDay, sqDate } from '../model/time';
import type { JsccFactorsInput, JsccInput } from './jscc';
import type { DomainId, SourceName } from './sources';

export type SourceMismatchKind = 'jscc_date' | 'jscc_keys' | 'calendar_sq' | 'iv_definition';

export interface SourceMismatch {
  kind: SourceMismatchKind;
  /** 印を付ける供給元の行 */
  domain: DomainId;
  /** 印の文 */
  text: string;
}

/** 板の限月・先物の日付（Chain の形の一部） */
interface BoardExpiry {
  /** YYYY-MM */
  id: string;
  sqDate: string;
  lastTradingDay: string;
}

export interface SourceMismatchInput {
  /** 6 領域の名乗り（欠けは unknown） */
  names: Partial<Readonly<Record<DomainId, SourceName>>>;
  /** 板（無ければ null = 印なし） */
  board: { months: readonly BoardExpiry[]; future: BoardExpiry } | null;
  /** 画面の取引カレンダー */
  calendar: { ok: boolean; holidays: Holidays; coveredUntil: string | null };
  /**
   * 板から求めた JSCC の基準日（chainJsccBaseDate。今の板は前営業日、清算値の板は清算値段の日。null なら jscc_* を判定しない）
   */
  jsccDate: string | null;
  /** 板が清算値の板（#415。印の文の「板の前営業日」を「板の清算値段の日」に）。省略は false */
  settlementBoard?: boolean;
  /** 要求した足の銘柄のキー（jsccRequestKeys） */
  jsccKeys: readonly string[];
  /** 今の JSCC（null = 未読） */
  jscc: JsccInput | null;
  /** 当て直しの r・g（null = 未読） */
  jsccFactors: JsccFactorsInput | null;
  /** IV 推移の読んだ足の本数 */
  ivBars: number;
  /** 今の板から「今」の点（iv30）が求まる（気配だけの板などで求まらなければ false = iv_definition を出さない） */
  ivNow: boolean;
}

/** 印の順（重複なし） */
export const SOURCE_MISMATCH_ORDER: readonly SourceMismatchKind[] = [
  'jscc_date',
  'jscc_keys',
  'calendar_sq',
  'iv_definition',
];

/** iv_definition の印の文（ポップオーバーの IV 推移の行と IV 推移の凡例の下で同じ文。行の見出しが「IV 推移」なので主語は付けない） */
export const IV_DEFINITION_TEXT =
  '「今」の点と過去の系列は供給元が違う（iv30 の定義が違うと段差が出る）';

const nameOf = (i: SourceMismatchInput, d: DomainId): SourceName => i.names[d] ?? 'unknown';

/** 2 領域を混ぜている（どちらも値があり、名乗りが違う） */
export function mixesSources(i: SourceMismatchInput, a: DomainId, b: DomainId): boolean {
  const na = nameOf(i, a);
  const nb = nameOf(i, b);
  const has = (n: SourceName) => n !== 'none' && n !== 'unknown';
  return has(na) && has(nb) && na !== nb;
}

/** YYYY-MM-DD → MM/DD */
const md = (d: string): string => `${d.slice(5, 7)}/${d.slice(8, 10)}`;

const YM = /^(\d{4})-(\d{2})$/;

function jsccDateMismatch(i: SourceMismatchInput, base: string): SourceMismatch | null {
  const f = i.jsccFactors;
  let jsccSide: string | null = null;
  if (f?.status === 'ok' && f.data.businessDate !== base) jsccSide = md(f.data.businessDate);
  else if (
    (i.jscc?.status === 'unavailable' && i.jscc.reason === 'not_ready') ||
    (f?.status === 'unavailable' && f.reason === 'no_recent')
  ) {
    jsccSide = '—';
  }
  if (jsccSide === null) return null;
  return {
    kind: 'jscc_date',
    domain: 'jscc',
    text: `JSCC の基準日が板と揃っていない（${i.settlementBoard ? '板の清算値段の日' : '板の前営業日'} ${md(base)}・JSCC ${jsccSide}）`,
  };
}

function jsccKeysMismatch(i: SourceMismatchInput): SourceMismatch | null {
  const j = i.jscc;
  if (j?.status !== 'ok') return null;
  const n = i.jsccKeys.filter((k) => !j.data.instruments.has(k)).length;
  if (n === 0) return null;
  return {
    kind: 'jscc_keys',
    domain: 'jscc',
    text: `JSCC に足の銘柄が ${n} 件無い（銘柄のキーの対応が違う可能性）`,
  };
}

function calendarSqMismatch(i: SourceMismatchInput): SourceMismatch | null {
  const { board, calendar } = i;
  if (board === null || !calendar.ok || calendar.coveredUntil === null) return null;
  const covered = calendar.coveredUntil;
  const items: { label: string; e: BoardExpiry }[] = board.months.map((e) => ({
    label: `${e.id} 限`,
    e,
  }));
  // 先物の限月が OP の限月と同じなら同じ日付なので数えない
  if (!board.months.some((m) => m.id === board.future.id)) {
    items.push({ label: `先物 ${board.future.id} 限`, e: board.future });
  }
  const diffs: string[] = [];
  for (const { label, e } of items) {
    const m = YM.exec(e.id);
    if (!m || !(e.sqDate <= covered)) continue;
    const y = Number(m[1]);
    const mo = Number(m[2]);
    if (mo < 1 || mo > 12) continue;
    const sq = sqDate(y, mo, calendar.holidays);
    if (sq !== e.sqDate) {
      diffs.push(
        `板の SQ 日と取引カレンダーが違う（${label} 板 ${md(e.sqDate)}・カレンダー ${md(sq)}`,
      );
      continue;
    }
    const ltd = lastTradingDay(y, mo, calendar.holidays);
    if (ltd !== e.lastTradingDay) {
      diffs.push(
        `板の取引最終日と取引カレンダーが違う（${label} 板 ${md(e.lastTradingDay)}・カレンダー ${md(ltd)}`,
      );
    }
  }
  const [first] = diffs;
  if (first === undefined) return null;
  const more = diffs.length > 1 ? `。ほか ${diffs.length - 1} 件` : '';
  return { kind: 'calendar_sq', domain: 'calendar', text: `${first}${more}）` };
}

/** 食い違いの印（SOURCE_MISMATCH_ORDER の順・種類ごとに 1 つまで）。板が無ければ空 */
export function sourceMismatches(i: SourceMismatchInput): SourceMismatch[] {
  if (i.board === null) return [];
  const out: SourceMismatch[] = [];
  const base = i.jsccDate;
  if (base !== null && mixesSources(i, 'chain', 'jscc')) {
    const d = jsccDateMismatch(i, base);
    if (d) out.push(d);
    const k = jsccKeysMismatch(i);
    if (k) out.push(k);
  }
  const c = calendarSqMismatch(i);
  if (c) out.push(c);
  if (i.ivBars > 0 && i.ivNow && mixesSources(i, 'chain', 'iv')) {
    out.push({ kind: 'iv_definition', domain: 'iv', text: IV_DEFINITION_TEXT });
  }
  return out;
}
