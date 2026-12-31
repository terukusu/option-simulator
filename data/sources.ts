/**
 * 領域ごとの供給元の名乗り（`/api/sources`。#412。設計 docs/design.md 7.1・7.4、docs/data-sources.md 3.1）。
 *
 * - API は 6 領域（板・取引カレンダー・IV 推移・日次の値・足・JSCC）それぞれの実装（kind）と取れる期間の始まり（since）を返す
 * - 検証（validateSourcesJson）は例外を投げない。壊れた応答は全領域 unknown、知らない kind はその領域だけ unknown
 * - 読み込み（loadSourcesJson）も AbortError 以外を投げない。404・503・ログイン切れ（302）・通信の失敗・JSON でない →
 *   全領域 unknown（画面は止まらない。名乗りが「不明」になるだけ）
 * - 画面での名乗り（SourceName）は API の kind に、ブラウザが実際に読んだ出どころ（dev の合成・ファイル選択・同梱の版・清算値の板）を
 *   足したもの
 */

import type { FetchLike } from './adapter';
import { isIsoDate } from './calendar';

/** 領域（API の settings.py の DOMAINS と同じ順） */
export const DOMAIN_IDS = ['chain', 'calendar', 'iv', 'daily', 'bars', 'jscc'] as const;
export type DomainId = (typeof DOMAIN_IDS)[number];

/**
 * API の kind（unknown = 読めない・知らない値。hyperliquid・dukascopy = 公開の取得元の日経225 の値の足。
 * #449・#450・ADR-0016）
 */
export type SourceKind =
  | 'bigquery'
  | 'file'
  | 'quotes'
  | 'hyperliquid'
  | 'dukascopy'
  | 'none'
  | 'unknown';

/**
 * 画面での名乗り（API の kind + ブラウザが読んだ出どころ: dev の合成・ファイル選択の板・同梱のカレンダー・JSCC の清算値段から
 * 作った板 = jscc_settlement（#415。板の領域だけ））
 */
export type SourceName = SourceKind | 'synthetic' | 'local_file' | 'bundled' | 'jscc_settlement';

export interface DomainSource {
  kind: SourceKind;
  /** 取れる期間の始まり（YYYY-MM-DD。分からなければ null） */
  since: string | null;
}

export type SourcesView = Readonly<Record<DomainId, DomainSource>>;

/** 領域ごとに API が返しうる kind（API の settings.py の DOMAIN_KINDS と同じ） */
const DOMAIN_KINDS: Readonly<Record<DomainId, readonly SourceKind[]>> = {
  chain: ['bigquery', 'file', 'quotes', 'none'],
  calendar: ['bigquery', 'file', 'none'],
  iv: ['bigquery', 'none'],
  daily: ['bigquery', 'none'],
  bars: ['bigquery', 'hyperliquid', 'dukascopy', 'none'],
  jscc: ['bigquery', 'none'],
};

const UNKNOWN: DomainSource = { kind: 'unknown', since: null };

/** 全領域が不明（読めない・まだ読んでいない） */
export const UNKNOWN_SOURCES: SourcesView = {
  chain: UNKNOWN,
  calendar: UNKNOWN,
  iv: UNKNOWN,
  daily: UNKNOWN,
  bars: UNKNOWN,
  jscc: UNKNOWN,
};

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

function domainOf(id: DomainId, v: unknown): DomainSource {
  if (!isObject(v)) return UNKNOWN;
  const kind = DOMAIN_KINDS[id].find((k) => k === v.kind);
  if (kind === undefined) return UNKNOWN;
  return { kind, since: isIsoDate(v.since) ? v.since : null };
}

/**
 * `/api/sources` の JSON の検査（例外を投げない）。ルートが object でない・配列・schema_version ≠ 1・domains が object
 * でない → 全領域 unknown。領域が欠けている・知らない kind → その領域だけ unknown。since は YYYY-MM-DD だけ通す（他は null）
 */
export function validateSourcesJson(v: unknown): SourcesView {
  if (!isObject(v) || v.schema_version !== 1 || !isObject(v.domains)) return UNKNOWN_SOURCES;
  const d = v.domains;
  return {
    chain: domainOf('chain', d.chain),
    calendar: domainOf('calendar', d.calendar),
    iv: domainOf('iv', d.iv),
    daily: domainOf('daily', d.daily),
    bars: domainOf('bars', d.bars),
    jscc: domainOf('jscc', d.jscc),
  };
}

export interface SourcesLoadOptions {
  /** API の URL（既定は同一オリジンの /api/sources） */
  endpoint?: string;
  fetch?: FetchLike;
  signal?: AbortSignal;
}

export const SOURCES_ENDPOINT = '/api/sources';

const defaultFetch: FetchLike = (input, init) => globalThis.fetch(input, init);

/**
 * `/api/sources` を読んで検証する。fetch の作法は他のアダプタと同じ（`cache: 'no-cache'`・`redirect: 'manual'`）。
 * 失敗はすべて全領域 unknown（AbortError だけ投げ直す）
 */
export async function loadSourcesJson(opts: SourcesLoadOptions = {}): Promise<SourcesView> {
  const init: { cache: RequestCache; redirect: RequestRedirect; signal?: AbortSignal } = {
    cache: 'no-cache',
    redirect: 'manual',
  };
  if (opts.signal) init.signal = opts.signal;
  try {
    const res = await (opts.fetch ?? defaultFetch)(opts.endpoint ?? SOURCES_ENDPOINT, init);
    if (res.type === 'opaqueredirect' || !res.ok) return UNKNOWN_SOURCES;
    return validateSourcesJson(JSON.parse(await res.text()));
  } catch (e) {
    if (e instanceof Error && e.name === 'AbortError') throw e;
    return UNKNOWN_SOURCES;
  }
}
