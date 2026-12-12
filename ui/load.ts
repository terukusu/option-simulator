/**
 * 板の読み込み。設計 docs/design.md 7.4・M9。
 * 本番は開いたら 1 回と [最新] で `bigquery` アダプタ（同一オリジンの /api/chain。#34）。
 * dev サーバーは合成の fixture（vite.config.ts のプラグインが配る）が既定で、API（Vite の /api プロキシ）にも切り替えられる。
 * ファイル選択（`file` アダプタ）はどちらでも使える。自動ポーリングはしない（7.3 (4)）。
 * 取引カレンダー（/api/calendar）は API の板を読むときだけ、板と並行に独立して読む（readsCalendar。7.5）。
 */

import {
  buildCalendar,
  type Calendar,
  type Chain,
  type ChainJson,
  ChainLoadError,
  createBigQueryAdapter,
  createFileAdapter,
  DEFAULT_RATE,
  loadCalendarJson,
  normalizeChain,
} from '../data';
import type { ChainOrigin, LoadErrorView } from './state';
import { AUTH_EXPIRED_TEXT } from './view/reloadPage';

/** 読み込みエラーで出す明細の最大件数 */
export const MAX_ERROR_LINES = 20;

/** API から読んだ板のデータ元のラベル（Loader の「表示中」・ヘッダの取得時刻に出す） */
export const API_LABEL = 'API';

/**
 * JSCC の VaR パラメータの読み先（#382）: 本番は /api/jscc_scenarios、dev で API 以外の板（合成の板・ファイル）は
 * dev サーバーの合成の応答 /fixtures/jscc_scenarios（IV 推移・銘柄の推移と同じ規則）
 */
export function jsccEndpointOf(isDev: boolean, sourceLabel: string | null): string {
  return isDev && sourceLabel !== API_LABEL ? JSCC_FIXTURE_ENDPOINT : '/api/jscc_scenarios';
}

/** dev サーバーの合成の応答（基準日の下限を見ない = 合成の板の古い日付でも読む） */
export const JSCC_FIXTURE_ENDPOINT = '/fixtures/jscc_scenarios';

/**
 * 当て直しの r・g の読み先（#387）: JSCC の VaR パラメータの読み先と同じ規則（本番は /api/jscc_factors、dev の合成の板・
 * ファイルは /fixtures/jscc_factors）
 */
export function jsccFactorsEndpointOf(jsccEndpoint: string): string {
  return jsccEndpoint === JSCC_FIXTURE_ENDPOINT ? '/fixtures/jscc_factors' : '/api/jscc_factors';
}

/**
 * 保存した最後の板の出どころ（#412・#415）: 清算値の板（reason settlement）は settlement、保存したときの名前が API なら api、
 * それ以外は dev の合成の板（保存の形式は変えない）
 */
export function savedOrigin(chain: { reason: string }, label: string): ChainOrigin {
  if (chain.reason === 'settlement') return 'settlement';
  return label === API_LABEL ? 'api' : 'fixture';
}

/** 保存した最後の板で表示しているときのデータ元の表示（#23） */
export function savedBoardLabel(label: string): string {
  return `保存した板（${label}）`;
}

export type InitialSource = { kind: 'fixture'; name: 'latest' } | { kind: 'api' };

/** 画面を開いたときに最初に読むデータ元（dev = 合成の latest、本番 = API）。 */
export function initialSource(isDev: boolean): InitialSource {
  return isDev ? { kind: 'fixture', name: 'latest' } : { kind: 'api' };
}

/**
 * そのデータ元を読むときに取引カレンダー（/api/calendar）も読むか。API（本番の初回・[最新]、dev で API に
 * 切り替えたとき）だけ。dev の合成の板・ファイル選択では読まない（同梱の版のまま）。
 */
export function readsCalendar(source: InitialSource | { kind: 'file' }): boolean {
  return source.kind === 'api';
}

/** 読み込みの行の文言（読み込み中 / 「表示中: <データ元>」。ファイルならその名前。#48）。 */
export function loaderNote(loading: boolean, sourceLabel: string | null): string {
  if (loading) return '読み込み中…';
  return sourceLabel ? `表示中: ${sourceLabel}` : '';
}

/** dev サーバーが配る合成の板の URL（`/fixtures/<name>.json`）。 */
export function fixtureUrl(name: string): string {
  return `/fixtures/${encodeURIComponent(name)}.json`;
}

/** 読み込んだ板（正規化した板と、保存に使う検証済みの板 JSON。#23）。 */
export interface LoadedBoard {
  chain: Chain;
  json: ChainJson;
}

function board(json: ChainJson): LoadedBoard {
  return { chain: normalizeChain(json, { r: DEFAULT_RATE }), json };
}

/** URL（dev の合成の fixture）から板を読む。 */
export async function loadBoardFromUrl(url: string, signal?: AbortSignal): Promise<LoadedBoard> {
  return board(await createFileAdapter({ url }).loadChain(signal ? { signal } : {}));
}

/** API（`/api/chain`）から最新の板を読む。 */
export async function loadBoardFromApi(signal?: AbortSignal): Promise<LoadedBoard> {
  return board(await createBigQueryAdapter().loadChain(signal ? { signal } : {}));
}

/** 清算値の板（#415）の API（JSCC の領域。今の板が取れないときだけ読む） */
export const SETTLEMENT_ENDPOINT = '/api/settlement_chain';
/** dev サーバーの合成の清算値の板の名前（`/fixtures/settlement_chain.json`。DEV_SETTLEMENT=1 のときだけ配る） */
export const SETTLEMENT_FIXTURE = 'settlement_chain';

/**
 * 清算値の板の読み先（#415）: API の板（origin api）が取れないときは /api/settlement_chain、dev の合成の板が取れないときは
 * dev サーバーの合成の清算値の板。ほか（ファイル選択など）は読まない（null）
 */
export function settlementUrlOf(isDev: boolean, origin: string): string | null {
  if (origin === 'api') return SETTLEMENT_ENDPOINT;
  if (isDev && origin === 'fixture') return fixtureUrl(SETTLEMENT_FIXTURE);
  return null;
}

/**
 * 清算値の板を読む（#415）。API は `/api/chain` と同じ作法（`cache: 'no-cache'` で ETag の再検証・`redirect: 'manual'` で
 * ログイン切れ）、dev の合成の板は file アダプタ。検証は同じ。reason が settlement でない板は不正として拒否する
 */
export async function loadSettlementBoard(url: string, signal?: AbortSignal): Promise<LoadedBoard> {
  const opts = signal ? { signal } : {};
  const json =
    url === SETTLEMENT_ENDPOINT
      ? await createBigQueryAdapter({ endpoint: url }).loadChain(opts)
      : await createFileAdapter({ url }).loadChain(opts);
  if (json.reason !== 'settlement') {
    throw new ChainLoadError('清算値の板の JSON が不正', ['$.reason: settlement でない']);
  }
  return board(json);
}

/** API（`/api/calendar`）から取引カレンダーの版を読む（検証済み。失敗は ChainLoadError か AbortError）。 */
export async function loadCalendarFromApi(signal?: AbortSignal): Promise<Calendar> {
  return buildCalendar(await loadCalendarJson(signal ? { signal } : {}), 'api');
}

export async function loadFromUrl(url: string, signal?: AbortSignal): Promise<Chain> {
  return (await loadBoardFromUrl(url, signal)).chain;
}

/** API（`/api/chain`）から最新の板を読んで正規化する。 */
export async function loadFromApi(signal?: AbortSignal): Promise<Chain> {
  return (await loadBoardFromApi(signal)).chain;
}

export async function loadFromFile(file: Blob & { name?: string }): Promise<Chain> {
  const json = await createFileAdapter({ blob: file, name: file.name ?? 'ファイル' }).loadChain();
  return normalizeChain(json, { r: DEFAULT_RATE });
}

/** 例外を画面に出す形に（明細は検証エラーだけ、最大 MAX_ERROR_LINES 件）。応答の本文は含めない。 */
export function describeLoadError(e: unknown): LoadErrorView {
  if (e instanceof ChainLoadError) {
    switch (e.kind) {
      case 'http':
        return {
          message:
            e.status === 503
              ? 'API が板を返せない（HTTP 503: 使える板が無いか BigQuery に届かない。しばらくして [最新]）'
              : `板を読めない（HTTP ${e.status ?? '?'}）`,
          errors: [],
        };
      case 'auth':
        // #341: ホーム画面のアプリには再読み込みのボタンが無いので、知らせに [ページを読み直す] を出す
        return {
          message: AUTH_EXPIRED_TEXT,
          errors: [],
          reload: true,
        };
      case 'network':
        return { message: '板を読めない（通信エラー）', errors: [] };
      case 'invalid': {
        const errors = e.errors.slice(0, MAX_ERROR_LINES);
        if (e.errors.length > MAX_ERROR_LINES) {
          errors.push(`ほか ${e.errors.length - MAX_ERROR_LINES} 件`);
        }
        return { message: e.message, errors };
      }
    }
  }
  return { message: '板を読めない（JSON として読めないか、正規化に失敗）', errors: [] };
}
