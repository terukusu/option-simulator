/**
 * 供給元の名乗り（#412 段階 B の画面側。docs/ui-redesign.md §3「板の読み込み・鮮度」、設計 docs/design.md 7.4）。純関数。
 *
 * - browserSources: 画面での名乗り = ブラウザが実際に読んだ出どころ。API から読んだ領域は `/api/sources` の kind、dev の合成の
 *   板・応答は synthetic、ファイル選択の板は local_file、板なしは none、同梱のカレンダーは bundled
 * - sourceRows: 市場ピルのポップオーバーの「供給元」6 行（供給元の文言・いつの値か・取れる期間の始まり・食い違いの印）
 */

import type {
  CalendarOrigin,
  DomainId,
  JsccFactorsInput,
  JsccInput,
  SourceMismatch,
  SourceName,
  SourcesView,
} from '../../data';
import { DOMAIN_IDS } from '../../data';
import type { ChainOrigin } from '../state';
import { DASH, fmtDateTime } from './format';

export type SourceNames = Readonly<Record<DomainId, SourceName>>;

export interface BrowserSourcesInput {
  /** `/api/sources` を読んだ結果（読めない・未読は全領域 unknown） */
  api: SourcesView;
  /** 表示中の板の出どころ（板が無ければ null） */
  chainOrigin: ChainOrigin | null;
  calendarOrigin: CalendarOrigin;
  /**
   * 過去データ・JSCC を dev サーバーの合成の応答（/fixtures/*）から読んでいる（dev で API 以外の板。NextApp の
   * 読み先・jsccEndpointOf と同じ条件）
   */
  devFixtures: boolean;
}

/** 画面での名乗り（6 領域） */
export function browserSources(i: BrowserSourcesInput): SourceNames {
  const chain: SourceName =
    i.chainOrigin === null
      ? 'none'
      : i.chainOrigin === 'api'
        ? i.api.chain.kind
        : i.chainOrigin === 'fixture'
          ? 'synthetic'
          : i.chainOrigin === 'file'
            ? 'local_file'
            : i.chainOrigin === 'settlement'
              ? 'jscc_settlement'
              : 'unknown';
  const calendar: SourceName = i.calendarOrigin === 'api' ? i.api.calendar.kind : 'bundled';
  const rest = (d: 'iv' | 'daily' | 'bars' | 'jscc'): SourceName =>
    i.devFixtures ? 'synthetic' : i.api[d].kind;
  return {
    chain,
    calendar,
    iv: rest('iv'),
    daily: rest('daily'),
    bars: rest('bars'),
    jscc: rest('jscc'),
  };
}

/** 行の見出し */
export const SOURCE_ROW_LABEL: Readonly<Record<DomainId, string>> = {
  chain: '板',
  calendar: '取引カレンダー',
  iv: 'IV 推移',
  daily: '日次の値',
  bars: '足',
  jscc: 'JSCC',
};

/**
 * 供給元の文言（内部の識別子は出さない）。quotes は板の source を括弧に（無ければ `気配の一覧`）、清算値の板は清算値段の日を
 * 括弧に（`JSCC の清算値（MM/DD）`。日が無ければ `JSCC の清算値`。#415）
 */
export function sourceNameText(
  n: SourceName,
  boardSource: string | null,
  settlementDate: string | null = null,
): string {
  switch (n) {
    case 'jscc_settlement':
      return settlementDate ? `JSCC の清算値（${md(settlementDate)}）` : 'JSCC の清算値';
    case 'bigquery':
      return 'optionchan';
    case 'file':
      return 'ファイル';
    case 'quotes':
      return boardSource ? `気配の一覧（${boardSource}）` : '気配の一覧';
    case 'hyperliquid':
      return 'Hyperliquid（日経225 の値）';
    case 'dukascopy':
      return 'Dukascopy（日経225 の値）';
    case 'none':
      return '無し';
    case 'synthetic':
      return '合成（開発用）';
    case 'local_file':
      return '読み込んだファイル';
    case 'bundled':
      return '同梱の版';
    case 'unknown':
      return '不明';
  }
}

/** いつの値か（読んでいなければ null） */
export interface SourceAsOf {
  /** 板の時刻（epoch ミリ秒） */
  chain: number | null;
  /** カレンダーの版の日付（YYYY-MM-DD） */
  calendar: string | null;
  /** IV 推移の最後の行の時刻（UNIX 秒） */
  iv: number | null;
  /** 日次の値の最後の日（YYYY-MM-DD） */
  daily: string | null;
  /** 足（先物推移・銘柄の推移）の最後の行の時刻（UNIX 秒） */
  bars: number | null;
  /** JSCC の基準日（YYYY-MM-DD。jsccAsOf） */
  jscc: string | null;
}

export const NO_AS_OF: SourceAsOf = {
  chain: null,
  calendar: null,
  iv: null,
  daily: null,
  bars: null,
  jscc: null,
};

/** 市場ピルのポップオーバーの供給元の 1 行 */
export interface PillSourceRow {
  k: string;
  v: string;
  /** `（<いつの値か>・<始まり>〜）`（none は null） */
  note: string | null;
  /** 食い違いの印の文（警告色で出す） */
  marks: string[];
}

export interface SourceRowsInput {
  names: SourceNames;
  api: SourcesView;
  asOf: SourceAsOf;
  /** 板の source（quotes の文言に使う。板が無ければ null） */
  boardSource: string | null;
  /** 清算値の板の清算値段の日（YYYY-MM-DD。#415。それ以外の板・板なしは null か省略） */
  settlementDate?: string | null;
  mismatches: readonly SourceMismatch[];
}

/** epoch ミリ秒 → `MM/DD HH:mm`（JST） */
const mdHm = (t: number): string => {
  const s = fmtDateTime(t);
  return s === DASH ? s : `${s.slice(5, 7)}/${s.slice(8, 10)} ${s.slice(11)}`;
};
/** YYYY-MM-DD → MM/DD */
const md = (d: string): string => `${d.slice(5, 7)}/${d.slice(8, 10)}`;

function asOfText(d: DomainId, a: SourceAsOf): string | null {
  switch (d) {
    case 'chain':
      return a.chain === null ? null : mdHm(a.chain);
    case 'calendar':
      return a.calendar === null ? null : `版 ${a.calendar}`;
    case 'iv':
      return a.iv === null ? null : mdHm(a.iv * 1000);
    case 'bars':
      return a.bars === null ? null : mdHm(a.bars * 1000);
    case 'daily':
      return a.daily === null ? null : md(a.daily);
    case 'jscc':
      return a.jscc === null ? null : md(a.jscc);
  }
}

/**
 * 供給元の 6 行（DOMAIN_IDS の順）。取れる期間の始まりは API から読んでいる領域（名乗り = API の kind）だけ。
 * 印は mismatches の domain の行に（同じ行に複数なら順に）
 */
export function sourceRows(i: SourceRowsInput): PillSourceRow[] {
  return DOMAIN_IDS.map((d) => {
    const name = i.names[d];
    const since = name === i.api[d].kind ? i.api[d].since : null;
    const asOf = asOfText(d, i.asOf) ?? DASH;
    return {
      k: SOURCE_ROW_LABEL[d],
      v: sourceNameText(name, i.boardSource, i.settlementDate ?? null),
      // 清算値の板は日付を供給元の文言に入れるので、いつの値かは時刻だけ（`（15:45）`）
      note:
        name === 'none'
          ? null
          : name === 'jscc_settlement' && i.asOf.chain !== null
            ? `（${mdHm(i.asOf.chain).slice(6)}）`
            : `（${asOf}${since ? `・${since}〜` : ''}）`,
      marks: i.mismatches.filter((m) => m.domain === d).map((m) => m.text),
    };
  });
}

/**
 * JSCC のいつの値か: 今の JSCC の基準日。当て直しが遡った（別の日の r・g を使う）ならその日。どちらも読めていなければ null
 */
export function jsccAsOf(jscc: JsccInput | null, factors: JsccFactorsInput | null): string | null {
  const j = jscc?.status === 'ok' ? jscc.data.businessDate : null;
  const f = factors?.status === 'ok' ? factors.data.businessDate : null;
  if (j !== null && f !== null && f !== j) return f;
  return j ?? f;
}
