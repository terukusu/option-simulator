/**
 * 画像から建玉を読み取るの複数枚の画像（#406・docs/design.md 14 章「画像から建玉を読み取る」）の規則（純関数。DOM・時計・
 * 通信に依存しない）。部品は ui/next/regions/PositionImportDialog.tsx。
 *
 * - 1 つのダイアログで IMPORT_MAX_IMAGES 枚まで。選んだ（貼り付けた）らすぐ作り直し → 待ち → 読み取り
 * - 送るのは 1 枚ずつ順に（読み取り中の画像があれば次を送らない = 同時の本数・1 分の回数・1 日の上限の予約を会話と取り合わない。
 *   1 枚 = 1 回の POST /api/ai/read_positions のまま）
 * - 画像ごとの失敗（読み取れない・時間切れ・形の外）は次の画像へ進む。混み合い（同時の本数・1 分の回数 = busy・
 *   rate_limited）はその画像だけ 1 回だけ BUSY_RETRY_MS（5 秒）後に自動で送り直し、2 回目は止める種類の失敗として扱う。
 *   止める種類の失敗（今日の上限・セッション切れ・AI が無効・2 回目の混み合い・通信）は待ちの画像も止める
 * - [中止]・止める種類の失敗では、作り直し中の画像にも止めた印（halt）を付け、作り直しが終わっても送らない（failed・
 *   [読み直す] で送れる）。待ち・止めた画像の文は理由つき（stoppedText「送る前に止めました（今日の上限のため）」など）
 */

/** 画像の状態: 作り直し中 / 待ち / 読み取り中 / 読めた / 失敗・止めた */
export type ImageState = 'encoding' | 'waiting' | 'reading' | 'done' | 'failed';

export interface ImageItem<I = unknown> {
  /** 画像の番号（1 から。外しても振り直さない） */
  no: number;
  state: ImageState;
  /** 作り直した画像（作り直し中・作り直しの失敗は null） */
  image: I | null;
  /** 読めた行の数（done のとき） */
  rows: number;
  /** 失敗・止めた理由（reload = [ページを読み直す] を出す） */
  msg: { text: string; reload: boolean } | null;
  /** 読み直せる（作り直しの失敗は読み直せない） */
  retry: boolean;
  /**
   * 作り直し中に止めた理由（[中止]・止める種類の失敗。#406 レビュー B1）。作り直しが終わったら送らずに failed にする
   * （encoded）。無ければ null
   */
  halt?: string | null;
  /** この時刻（epoch ミリ秒）より前は送らない（混み合いの自動の送り直しの待ち。#406 レビュー N1） */
  notBefore?: number;
  /** 混み合いで 1 回だけ自動で送り直した */
  autoRetried?: boolean;
}

/** 1 つのダイアログの画像の上限（6 × 20 行 = 120 行 < 足の保存の上限 200。1 分の回数 10 の内側） */
export const IMPORT_MAX_IMAGES = 6;

/** 上限の文（[画像を足す] が押せない理由） */
export const IMAGES_FULL_TEXT = `一度に読めるのは ${IMPORT_MAX_IMAGES} 枚までです`;

/** 上限を超えて選ばなかった枚数の知らせ */
export const tooManyText = (dropped: number): string =>
  `${IMAGES_FULL_TEXT}（${dropped} 枚は選んでいません）`;

/** [中止] で、まだ送っていない待ちの画像に付ける文 */
export const STOPPED_TEXT = '送る前に止めました';

/** 混み合い（同時の本数・回数）のときに自動で 1 回送り直すまでの待ち（ms。#406 レビュー N1） */
export const BUSY_RETRY_MS = 5_000;

/** 混み合いの code（1 回だけ自動で送り直す） */
const BUSY: ReadonlySet<string> = new Set(['busy', 'rate_limited']);

/** 止める種類の失敗で待ちの画像に付ける文（理由を短く。#406 レビュー N4） */
export function stoppedText(code: string | null): string {
  const why: Record<string, string> = {
    budget_exceeded: '今日の上限',
    session_expired: 'ログインの期限切れ',
    ai_disabled: 'AI が無効',
    busy: '混み合い',
    rate_limited: '混み合い',
    network: '接続できない',
  };
  const w = code === null ? undefined : why[code];
  return w ? `${STOPPED_TEXT}（${w}のため）` : STOPPED_TEXT;
}

/** 読み取り中・待ち・作り直し中の画像があるときの入れられない理由 */
export const PENDING_TEXT =
  '読み取り中の画像があります（終わるまで待つか、その画像を外してください）';

/** 足せる枚数（上限 − 今の枚数。0 未満にしない） */
export function room(items: readonly ImageItem[]): number {
  return Math.max(0, IMPORT_MAX_IMAGES - items.length);
}

/** 選んだ files を上限で切る（受け付ける先頭の n 枚と、選ばなかった枚数） */
export function takeFiles<F>(
  items: readonly ImageItem[],
  files: readonly F[],
): { take: F[]; dropped: number } {
  const n = room(items);
  return { take: files.slice(0, n), dropped: Math.max(0, files.length - n) };
}

/**
 * 次に送る画像の番号（読み取り中があれば null。待ちの先頭 = 選んだ順）。先頭の待ちが notBefore の前なら null
 * （順を守る。呼び出し側は notBefore に起こし直す）
 */
export function nextToRead(
  items: readonly ImageItem[],
  now = Number.POSITIVE_INFINITY,
): number | null {
  if (items.some((i) => i.state === 'reading')) return null;
  const w = items.find((i) => i.state === 'waiting');
  if (!w || (w.notBefore ?? 0) > now) return null;
  return w.no;
}

/** 混み合いの失敗を 1 回だけ自動で送り直すか（その画像がまだ自動で送り直していない） */
export function autoRetryBusy(item: ImageItem, code: string): boolean {
  return BUSY.has(code) && item.autoRetried !== true;
}

/** 作り直しが終わった（ok = 待ちへ、失敗 = 理由で failed。止めた画像は送らずに failed + [読み直す]。#406 レビュー B1） */
export function encoded<I>(
  items: readonly ImageItem<I>[],
  no: number,
  out: { ok: true; image: I } | { ok: false; text: string },
): ImageItem<I>[] {
  return items.map((i) => {
    if (i.no !== no || i.state !== 'encoding') return i;
    if (!out.ok)
      return { ...i, state: 'failed', msg: { text: out.text, reload: false }, retry: false };
    if (i.halt)
      return {
        ...i,
        state: 'failed',
        image: out.image,
        msg: { text: i.halt, reload: false },
        retry: true,
        halt: null,
      };
    return { ...i, state: 'waiting', image: out.image };
  });
}

/** 画像ごとの失敗の code（次の画像へ進む）。ほかは待ちの画像も止める */
const PER_IMAGE: ReadonlySet<string> = new Set([
  'bad_result',
  'no_result',
  'upstream_bad_request',
  'upstream_incomplete',
  'timeout',
  'too_large',
  'bad_request',
  'not_positions',
  'aborted',
]);

/** その失敗で待ちの画像も止めるか（今日の上限・セッション切れ・AI が無効・回数・通信など） */
export function stopsQueue(code: string): boolean {
  return !PER_IMAGE.has(code);
}

/** 1 枚の読み取りが終わった後の画像の列（no の画像を done / failed に。stop なら待ちの画像も止める） */
export function settle<I>(
  items: readonly ImageItem<I>[],
  no: number,
  out:
    | { ok: true; rows: number }
    | { ok: false; text: string; reload: boolean; stop: boolean; code?: string },
): ImageItem<I>[] {
  return items.map((i) => {
    if (i.no === no) {
      return out.ok
        ? { ...i, state: 'done', rows: out.rows, msg: null }
        : { ...i, state: 'failed', msg: { text: out.text, reload: out.reload }, retry: true };
    }
    if (!out.ok && out.stop) return halted(i, stoppedText(out.code ?? null));
    return i;
  });
}

/** 待ちは止めて failed に、作り直し中は止めた印（作り直しが終わったら送らずに failed。encoded） */
function halted<I>(i: ImageItem<I>, text: string): ImageItem<I> {
  if (i.state === 'waiting')
    return { ...i, state: 'failed', msg: { text, reload: false }, retry: true };
  if (i.state === 'encoding') return { ...i, halt: text };
  return i;
}

/** [中止]: 待ち・作り直し中の画像を止める（読み取り中の 1 枚は呼び出し側が abort して settle で失敗にする） */
export function stopWaiting<I>(items: readonly ImageItem<I>[]): ImageItem<I>[] {
  return items.map((i) => halted(i, STOPPED_TEXT));
}

/** [中止] を出すか（読み取り中・待ち・止めていない作り直し中があれば） */
export function canStop(items: readonly ImageItem[]): boolean {
  return items.some(
    (i) => i.state === 'reading' || i.state === 'waiting' || (i.state === 'encoding' && !i.halt),
  );
}

/** [読み直す]: 失敗・止めた画像を待ちに戻す（作り直しの失敗は戻さない） */
export function retryImage<I>(items: readonly ImageItem<I>[], no: number): ImageItem<I>[] {
  return items.map((i) =>
    i.no === no && i.state === 'failed' && i.retry && i.image !== null
      ? { ...i, state: 'waiting', msg: null, notBefore: 0, autoRetried: false }
      : i,
  );
}

/** 画像の状態の文（一覧の 1 行） */
export function imageStateText(i: ImageItem): string {
  switch (i.state) {
    case 'encoding':
      return i.halt ?? '作り直しています…';
    case 'waiting':
      return (i.notBefore ?? 0) > 0 ? '混み合っているので、少し待って送り直します' : '待ち';
    case 'reading':
      return '読み取り中…（10〜30 秒ほど）';
    case 'done':
      return `${i.rows} 行`;
    case 'failed':
      return i.msg?.text ?? '読めませんでした';
  }
}

/** 入れられない理由（画像の側。読み取り中・待ち・作り直し中があれば。無ければ null） */
export function imagesBlocked(items: readonly ImageItem[]): string | null {
  return items.some((i) => i.state === 'encoding' || i.state === 'waiting' || i.state === 'reading')
    ? PENDING_TEXT
    : null;
}

/** 画像の一覧の要約（読み上げの status。例「画像 3 枚: 読めた 1・読み取り中 1・待ち 1」） */
export function imagesSummary(items: readonly ImageItem[]): string {
  const n = (s: ImageState) => items.filter((i) => i.state === s).length;
  const parts: string[] = [];
  const done = n('done');
  const reading = n('reading');
  const waiting = n('waiting') + n('encoding');
  const failed = n('failed');
  if (done) parts.push(`読めた ${done}`);
  if (reading) parts.push(`読み取り中 ${reading}`);
  if (waiting) parts.push(`待ち ${waiting}`);
  if (failed) parts.push(`読めない・止めた ${failed}`);
  return `画像 ${items.length} 枚: ${parts.join('・')}`;
}
