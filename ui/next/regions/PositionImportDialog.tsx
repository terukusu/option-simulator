import type { ComponentChildren } from 'preact';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import {
  AiRequestError,
  type AiStatus,
  getAiStatus,
  postReadPositions,
  type ReadProduct,
} from '../../../data';
import type { AppController } from '../../components/useAppController';
import { disposeImage, type EncodedImage, encodeImage } from '../../imageEncode';
import { activeHeld, type State, type UiLeg } from '../../state';
import { TEXT_SOURCE_MAX_BYTES } from '../../view/aiAttach';
import { parseNum } from '../../view/format';
import { sizeText } from '../../view/imageScale';
import {
  autoRetryBusy,
  BUSY_RETRY_MS,
  canStop,
  encoded,
  IMAGES_FULL_TEXT,
  IMPORT_MAX_IMAGES,
  type ImageItem,
  imageStateText,
  imagesBlocked,
  imagesSummary,
  nextToRead,
  retryImage,
  room,
  settle,
  stopsQueue,
  stopWaiting,
  takeFiles,
  tooManyText,
} from '../../view/importImages';
import { newTabUndoActions } from '../../view/newTab';
import {
  appendUndoActions,
  CSV_IMPORT_TITLE,
  CSV_NOTICE,
  dupKeys,
  editRow,
  fromTabText,
  HUGE_TEXT,
  hiddenRow,
  IMPORT_APPEND_UNDO_TEXT,
  IMPORT_NEW_TAB_UNDO_TEXT,
  IMPORT_NOTICE,
  IMPORT_TITLE,
  type ImportField,
  type ImportRow,
  type ImportTarget,
  imageTagText,
  importPlan,
  initialRows,
  MARK_TEXT,
  type NetInfo,
  NOT_IMAGE_TEXT,
  NOT_POSITIONS_TEXT,
  netWithTab,
  PRODUCT_LABELS,
  PRODUCT_ORDER,
  readBlocked,
  readBlockedReload,
  readErrorText,
  readReload,
  remainingText,
  rowView,
  TOO_LARGE_TEXT,
  tabSameKeys,
  unmatchedText,
} from '../../view/positionImport';
import type { ToastInput } from '../../view/toast';
import {
  type ColumnMap,
  type CsvTable,
  columnName,
  csvReasonText,
  missingFields,
  readTradeCsv,
  TRADE_FIELD_LABELS,
  TRADE_FIELDS,
  type TradeField,
  tradeRows,
  tradeUnread,
} from '../../view/tradeCsv';
import { Dialog } from '../parts/Dialog';
import { ReloadButton } from '../parts/ReloadButton';
import { Seg } from '../parts/Seg';
import { focusIfLost } from '../useGlobalKeys';

interface Props {
  open: boolean;
  /** image = 画像から建玉を読み取る（#318）、csv = 約定明細の CSV から建玉を作る（#403） */
  mode: 'image' | 'csv';
  onClose: () => void;
  c: AppController;
  /** 押した時点の state（[新しいタブに入れる]・[元に戻す] の判定） */
  getState: () => State;
  push: (t: ToastInput) => void;
  /** AI の中継の口（`/api/ai`。dev の合成の板は `/fixtures/ai`） */
  base: string;
}

type StatusView = AiStatus | null | { error: string };

/** 次の描画の後に、ダイアログの中の selector の要素へフォーカスを移す（押したボタンが消えるとき） */
function focusLater(selector: string): void {
  requestAnimationFrame(() =>
    document.querySelector<HTMLElement>(`dialog.sheet.import ${selector}`)?.focus(),
  );
}

/** 作業中のタブに足さないときのタブの足（空。useMemo の依存を変えない） */
const NO_LEGS: readonly UiLeg[] = [];

/** 確認表の欄の読み上げ名 */
const FIELD_LABEL: Readonly<Record<ImportField, string>> = {
  trade: '区分',
  openedTime: '時刻',
  product: '商品',
  expiry: '限月',
  type: 'C / P',
  k: '行使価格',
  side: '売買',
  qty: '枚数',
  entry: '建値',
  openedOn: '建てた日',
};

/** 小さなプレビューの最大（CSS の px。描画は devicePixelRatio 倍） */
const THUMB_MAX_W = 48;
const THUMB_MAX_H = 64;
/** 画像の file input の accept */
const IMAGE_ACCEPT = 'image/png,image/jpeg,image/webp';

/**
 * 画像から建玉を読み取る（#318・#406・docs/design.md 14 章「画像から建玉を読み取る」・docs/adr-0009）: 段 1 = 画像を選ぶ
 * （複数枚・PC は貼り付けも。横に 1 行の注意）→ 選んだらすぐ作り直して 1 枚ずつ順に送る（[読み取る] は無い）→ 段 2 =
 * 画像の一覧（小さなプレビュー・状態・[読み直す]・[外す]・[画像を足す]・[中止]）+ 確認表（画像の順に行が続く）→ 入れ先
 * （新しいタブ / 作業中のタブに足す）→ 適用。画像・結果はこのダイアログのメモリだけ（閉じたら捨てる。保存しない）。
 * 規則は ui/view/importImages.ts・ui/view/positionImport.ts、作り直しは ui/imageEncode.ts、送信は data/aiReadPositions.ts。
 */
export function PositionImportDialog(p: Props) {
  if (!p.open) return null;
  return p.mode === 'csv' ? <CsvBody {...p} /> : <ImportBody {...p} />;
}

type Item = ImageItem<EncodedImage>;

function ImportBody(p: Props) {
  const { c } = p;
  const { state } = c;
  const chain = state.chain;
  const holidays = state.calendar.holidays;
  const [status, setStatus] = useState<StatusView>(null);
  const [items, setItems] = useState<Item[]>([]);
  const [rows, setRows] = useState<ImportRow[]>([]);
  const [held, setHeld] = useState(true);
  // 上限を超えて選ばなかった知らせ
  const [note, setNote] = useState<string | null>(null);
  // 読み取りが終わったら（行の更新の無い終わり方も）ポンプを回し直す
  const [tick, setTick] = useState(0);
  const itemsRef = useRef<Item[]>([]);
  const reading = useRef<{ no: number; ctl: AbortController } | null>(null);
  const alive = useRef(true);
  const nextNo = useRef(1);
  const encodeChain = useRef<Promise<void>>(Promise.resolve());
  const commit = (f: (xs: Item[]) => Item[]) => {
    itemsRef.current = f(itemsRef.current);
    setItems(itemsRef.current);
  };
  const has = (no: number) => itemsRef.current.some((x) => x.no === no);

  // 開いたら AI の状態を読む（選べる / 選べないの判定）。閉じたら読み取りを待つのをやめ、画像を全部捨てる
  useEffect(() => {
    alive.current = true;
    getAiStatus(fetch, `${p.base}/status`)
      .then((s) => alive.current && setStatus(s))
      .catch(
        (e) =>
          alive.current &&
          setStatus({ error: e instanceof AiRequestError ? e.code : 'unavailable' }),
      );
    return () => {
      alive.current = false;
      reading.current?.ctl.abort();
      for (const it of itemsRef.current) disposeImage(it.image);
      itemsRef.current = [];
    };
  }, [p.base]);

  const blocked = readBlocked({ hasChain: chain !== null, status, hasImage: true, reading: false });
  const blockedReload = readBlockedReload({ hasChain: chain !== null, status });

  const pick = (files: readonly Blob[]) => {
    if (blocked !== null || files.length === 0) return;
    const { take, dropped } = takeFiles(itemsRef.current, files);
    setNote(dropped > 0 ? tooManyText(dropped) : null);
    if (take.length === 0) return;
    const nos = take.map(() => nextNo.current++);
    commit((xs) => [
      ...xs,
      ...nos.map(
        (no): Item => ({ no, state: 'encoding', image: null, rows: 0, msg: null, retry: false }),
      ),
    ]);
    // 作り直しは 1 枚ずつ（端末のメモリを守る）。作り直した順に待ちに入る
    take.forEach((file, i) => {
      const no = nos[i] as number;
      encodeChain.current = encodeChain.current.then(async () => {
        if (!alive.current || !has(no)) return;
        let r: Awaited<ReturnType<typeof encodeImage>>;
        try {
          r = await encodeImage(file);
        } catch {
          r = { ok: false, error: 'not_image' };
        }
        if (!alive.current || !has(no)) {
          if (r.ok) disposeImage(r.image);
          return;
        }
        // 作り直し中に止めた画像は送らずに failed（[読み直す] で送れる。#406 レビュー B1）
        commit((xs) =>
          encoded(
            xs,
            no,
            r.ok
              ? { ok: true, image: r.image }
              : {
                  ok: false,
                  text:
                    r.error === 'too_large'
                      ? TOO_LARGE_TEXT
                      : r.error === 'huge'
                        ? HUGE_TEXT
                        : NOT_IMAGE_TEXT,
                },
          ),
        );
      });
    });
  };

  const read = async (no: number) => {
    const it = itemsRef.current.find((x) => x.no === no);
    if (!it?.image || !chain) return;
    const ctl = new AbortController();
    reading.current = { no, ctl };
    commit((xs) => xs.map((x) => (x.no === no ? { ...x, state: 'reading' } : x)));
    try {
      const res = await postReadPositions(
        { schema_version: 1, image: { media_type: it.image.mediaType, data: it.image.base64 } },
        ctl.signal,
        fetch,
        `${p.base}/read_positions`,
      );
      if (!alive.current || !has(no)) return;
      if (res.kind === 'not_positions') {
        commit((xs) =>
          settle(xs, no, { ok: false, text: NOT_POSITIONS_TEXT, reload: false, stop: false }),
        );
        return;
      }
      setRows((rs) => [
        ...rs,
        ...initialRows(res, chain, holidays, {
          keyFrom: rs.reduce((m, r) => Math.max(m, r.key), 0) + 1,
          image: no,
        }),
      ]);
      commit((xs) => settle(xs, no, { ok: true, rows: res.rows.length }));
    } catch (e) {
      if (!alive.current || !has(no)) return;
      const code = ctl.signal.aborted
        ? 'aborted'
        : e instanceof AiRequestError
          ? e.code
          : 'unavailable';
      const remaining = e instanceof AiRequestError ? e.remainingUsd : null;
      const cur = itemsRef.current.find((x) => x.no === no);
      if (cur && autoRetryBusy(cur, code)) {
        // 混み合い（会話と同時の本数・回数を共用）は 1 回だけ少し待って自動で送り直す（#406 レビュー N1）
        const at = Date.now() + BUSY_RETRY_MS;
        commit((xs) =>
          xs.map((x) =>
            x.no === no ? { ...x, state: 'waiting', notBefore: at, autoRetried: true } : x,
          ),
        );
        return;
      }
      commit((xs) =>
        settle(xs, no, {
          ok: false,
          text: readErrorText(code, remaining),
          reload: readReload(code),
          stop: stopsQueue(code),
          code,
        }),
      );
    } finally {
      if (reading.current?.ctl === ctl) reading.current = null;
      if (alive.current) setTick((t) => t + 1);
    }
  };

  // ポンプ: 読み取り中が無く、AI の状態が良ければ、待ちの先頭を送る（1 枚ずつ順に）
  useEffect(() => {
    if (blocked !== null || !chain || reading.current) return;
    const now = Date.now();
    const no = nextToRead(items, now);
    if (no !== null) {
      void read(no);
      return;
    }
    // 先頭の待ちが送り直しの待ち（notBefore）なら、その時刻に起こし直す
    const w = items.find((i) => i.state === 'waiting');
    if (!w?.notBefore || w.notBefore <= now) return;
    const id = setTimeout(() => setTick((t) => t + 1), w.notBefore - now);
    return () => clearTimeout(id);
  }, [items, blocked, chain, tick]);

  const remove = (no: number) => {
    if (reading.current?.no === no) reading.current.ctl.abort();
    const xs0 = itemsRef.current;
    const i = xs0.findIndex((x) => x.no === no);
    disposeImage(xs0[i]?.image ?? null);
    // 押した [外す] が消えるので、次の画像（無ければ前の画像）の [外す] へフォーカスを移す（#406 レビュー N2）
    const to = xs0[i + 1] ?? xs0[i - 1];
    commit((xs) => xs.filter((x) => x.no !== no));
    setRows((rs) => rs.filter((r) => r.image !== no));
    if (to) focusLater(`li.imp-image[data-image="${to.no}"] button[data-act="remove-image"]`);
  };
  const retry = (no: number) => {
    commit((xs) => retryImage(xs, no));
    // [読み直す] は消えるので、同じ画像の [外す] へ
    focusLater(`li.imp-image[data-image="${no}"] button[data-act="remove-image"]`);
  };
  const stop = () => {
    commit(stopWaiting);
    reading.current?.ctl.abort();
  };

  // 貼り付け（画像があれば足す。表の欄への文字の貼り付けは邪魔しない）
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const files = Array.from(e.clipboardData?.items ?? [])
        .filter((i) => i.kind === 'file' && i.type.startsWith('image/'))
        .map((i) => i.getAsFile())
        .filter((f): f is File => f !== null);
      if (files.length === 0) return;
      e.preventDefault();
      pick(files);
    };
    document.addEventListener('paste', onPaste);
    return () => document.removeEventListener('paste', onPaste);
  });

  const stage = items.length === 0 ? 'imp-pick' : 'imp-confirm';
  useStepFocus(stage);
  const full = room(items) === 0;
  return (
    <Dialog open title={IMPORT_TITLE} class="import" onClose={p.onClose}>
      {items.length === 0 ? (
        <section class="imp-pick" aria-label="画像を選ぶ" tabIndex={-1}>
          <p class="imp-notice">{IMPORT_NOTICE}</p>
          <div class="imp-file-row">
            <ImageInput text="画像を選ぶ" disabled={blocked !== null} onPick={pick} />
            <span class="imp-hint">何枚でも（{IMPORT_MAX_IMAGES} 枚まで）・PC は貼り付けも</span>
          </div>
          <PickWhy blocked={blocked} reload={blockedReload} note={note} />
        </section>
      ) : (
        <ConfirmStep
          {...p}
          rows={rows}
          setRows={(f) => setRows((rs) => f(rs) ?? [])}
          held={held}
          setHeld={setHeld}
          pending={imagesBlocked(items)}
          multiImage={items.length > 1}
          images={
            <div class="imp-images-box">
              <ul class="imp-images" aria-label="読み取る画像">
                {items.map((it) => (
                  <ImageRow
                    key={it.no}
                    item={it}
                    onRetry={() => retry(it.no)}
                    onRemove={() => remove(it.no)}
                  />
                ))}
              </ul>
              <p class="imp-status" role="status">
                {imagesSummary(items)}
              </p>
              <p class="imp-notice">{IMPORT_NOTICE}</p>
              <div class="imp-file-row">
                <ImageInput
                  text="画像を足す"
                  disabled={blocked !== null || full}
                  title={full ? IMAGES_FULL_TEXT : (blocked ?? undefined)}
                  onPick={pick}
                />
                {canStop(items) && (
                  <button type="button" class="btn" data-act="abort" onClick={stop}>
                    中止
                  </button>
                )}
              </div>
              <PickWhy blocked={blocked} reload={blockedReload} note={note} />
            </div>
          }
        />
      )}
    </Dialog>
  );
}

/** 画像を選ぶ / 足す（label.btn の中の見えない file input。複数枚） */
function ImageInput(p: {
  text: string;
  disabled: boolean;
  title?: string | undefined;
  onPick: (files: readonly Blob[]) => void;
}) {
  return (
    <label class={p.disabled ? 'btn imp-file disabled' : 'btn imp-file'} title={p.title}>
      <input
        type="file"
        class="imp-input"
        accept={IMAGE_ACCEPT}
        multiple
        disabled={p.disabled}
        data-act={p.text === '画像を足す' ? 'add-image' : 'pick-image'}
        onChange={(e) => {
          const input = e.currentTarget;
          p.onPick(Array.from(input.files ?? []));
          // 同じファイルを選び直せるように（値は持たない）
          input.value = '';
        }}
      />
      <span>{p.text}</span>
    </label>
  );
}

/** 選べない理由・上限の知らせ */
function PickWhy(p: { blocked: string | null; reload: boolean; note: string | null }) {
  return (
    <>
      {p.blocked !== null && (
        <p class="imp-why">
          {p.blocked}
          {p.reload && <ReloadButton class="imp-reload" />}
        </p>
      )}
      {p.note && (
        <p class="imp-msg" role="status">
          {p.note}
        </p>
      )}
    </>
  );
}

/** 画像の一覧の 1 行（小さなプレビュー・番号・寸法と大きさ・状態・[読み直す]・[外す]） */
function ImageRow(p: { item: Item; onRetry: () => void; onRemove: () => void }) {
  const { item } = p;
  const image = item.image;
  const canvas = useRef<HTMLCanvasElement>(null);
  // プレビュー: 送るものと同じ画像を canvas に描く（<img src=blob:> を使わない = CSP の img-src を変えない）
  useLayoutEffect(() => {
    const el = canvas.current;
    if (!el || !image) return;
    const s = Math.min(1, THUMB_MAX_W / image.width, THUMB_MAX_H / image.height);
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    el.width = Math.max(1, Math.round(image.width * s * dpr));
    el.height = Math.max(1, Math.round(image.height * s * dpr));
    el.getContext('2d')?.drawImage(image.preview, 0, 0, el.width, el.height);
  }, [image]);
  const name = imageTagText(item.no);
  return (
    <li class="imp-image" data-image={item.no} data-state={item.state}>
      {image ? (
        <canvas ref={canvas} class="imp-canvas" aria-label={`${name}のプレビュー`} />
      ) : (
        <span class="imp-canvas empty" aria-hidden="true" />
      )}
      <div class="imp-image-main">
        <div class="imp-image-head">
          <span class="imp-image-no">{name}</span>
          {image && (
            <span class="imp-meta">
              <span>
                {image.width}×{image.height}
              </span>
              <span>
                {sizeText(image.bytes)}・{image.mediaType === 'image/png' ? 'PNG' : 'JPEG'}
              </span>
            </span>
          )}
        </div>
        <span class={item.state === 'failed' ? 'imp-image-state bad' : 'imp-image-state'}>
          {imageStateText(item)}
          {item.msg?.reload && <ReloadButton class="imp-reload" />}
        </span>
      </div>
      <div class="imp-image-acts">
        {item.state === 'failed' && item.retry && image && (
          <button
            type="button"
            class="btn sm"
            data-act="retry"
            aria-label={`${name}を読み直す`}
            onClick={p.onRetry}
          >
            読み直す
          </button>
        )}
        <button
          type="button"
          class="btn sm"
          data-act="remove-image"
          aria-label={`${name}を外す`}
          onClick={p.onRemove}
        >
          外す
        </button>
      </div>
    </li>
  );
}

function ConfirmStep(
  p: Props & {
    rows: ImportRow[];
    setRows: (f: (rows: ImportRow[] | null) => ImportRow[] | null) => void;
    held: boolean;
    setHeld: (v: boolean) => void;
    /** 戻るボタン（CSV の [列の対応を直す]。画像は無し = 画像ごとに [外す]） */
    backLabel?: string;
    onBack?: () => void;
    /** 画像の一覧（#406。確認表の上） */
    images?: ComponentChildren;
    /** 画像の側の入れられない理由（読み取り中の画像がある。#406） */
    pending?: string | null;
    /** 画像が 2 枚以上（行に「画像 n」の印。#406） */
    multiImage?: boolean;
  },
) {
  const { c, rows } = p;
  const exec = rows[0]?.source === 'executions';
  const [showAll, setShowAll] = useState(false);
  // 入れ先（#406）: 新しいタブ（既定）/ 作業中のタブに足す
  const [target, setTarget] = useState<ImportTarget>('new_tab');
  const { state } = c;
  const chain = state.chain;
  const holidays = state.calendar.holidays;
  const tabName = state.tabs.find((t) => t.id === state.activeTab)?.name ?? '';
  const tabHeld = activeHeld(state);
  const tabLegs = target === 'current' ? state.legs : NO_LEGS;
  const views = useMemo(
    () => (chain ? rows.map((r) => rowView(r, chain, holidays)) : []),
    [rows, chain, holidays],
  );
  // 約定明細の突き合わせ（先入れ先出し。#403）: 確認表の今の値から毎回
  const net = useMemo(
    () =>
      chain && exec ? netWithTab(rows, chain, holidays, tabLegs).rows : new Map<number, NetInfo>(),
    [rows, chain, holidays, exec, tabLegs],
  );
  const dups = useMemo(
    () => (p.multiImage ? dupKeys(rows) : new Set<number>()),
    [rows, p.multiImage],
  );
  const inTab = useMemo(
    () => (target === 'current' && !exec ? tabSameKeys(rows, tabLegs) : new Set<number>()),
    [rows, tabLegs, target, exec],
  );
  const plan0 = useMemo(
    () =>
      chain
        ? importPlan(rows, chain, holidays, state, p.held, c.atmBasis, target)
        : { ok: false as const, reasons: ['板がありません'] },
    [rows, chain, holidays, state, p.held, c.atmBasis, target],
  );
  const plan: typeof plan0 = p.pending ? { ok: false, reasons: [p.pending] } : plan0;
  if (!chain) return <p class="imp-msg">板がありません（板を読んでから）</p>;

  const set = (key: number, patch: Parameters<typeof editRow>[1]) =>
    p.setRows((rs) =>
      (rs ?? []).map((r) => {
        if (r.key !== key) return r;
        const before = rowView(r, chain, holidays).excluded;
        const next = editRow(r, patch);
        // 対象外・SQ 済みから直して入れられる行になったら入れる側に
        if (before !== null && rowView(next, chain, holidays).excluded === null)
          next.include = true;
        return next;
      }),
    );
  const num = (v: string): number | null => (v.trim() === '' ? null : parseNum(v));
  const str = (v: string): string | null => (v.trim() === '' ? null : v.trim());

  const apply = () => {
    if (!plan.ok) return;
    const st = p.getState();
    const fresh = chain ? importPlan(rows, chain, holidays, st, p.held, c.atmBasis, target) : plan;
    if (!fresh.ok) return;
    for (const a of fresh.actions) c.dispatch(a);
    p.onClose();
    // 入れたタブの最初の足の行へ（ダイアログを開いたボタンが消えていればフォーカスが落ちるので拾う）
    focusIfLost('section.positions li.leg .leg-main');
    const undo = fresh.undo;
    p.push({
      kind: 'position-import',
      text: fresh.text,
      keep: true,
      undo: () => {
        const now = p.getState();
        if (undo.target === 'current') {
          const acts = appendUndoActions(now, undo.append);
          if (typeof acts === 'string') {
            p.push({ kind: 'position-import', text: IMPORT_APPEND_UNDO_TEXT[acts], note: 'info' });
            return;
          }
          for (const a of acts) c.dispatch(a);
          return;
        }
        const acts = newTabUndoActions(now, undo.newTab);
        if (typeof acts === 'string') {
          p.push({ kind: 'position-import', text: IMPORT_NEW_TAB_UNDO_TEXT[acts], note: 'info' });
          return;
        }
        for (const a of acts) c.dispatch(a);
      },
    });
    // IV 仮の行（板に無い限月の OP）は入れた後の足の印に残らないので、どの行を確かめるかを [閉じる] まで出す（#318 レビュー S1）
    if (fresh.ivNote) p.push({ kind: 'position-import-iv', text: fresh.ivNote, note: 'warn' });
  };

  const hidden = rows.map((r, i) => {
    const v = views[i];
    return exec && v !== undefined && hiddenRow(r, v, net.get(r.key));
  });
  const hiddenCount = hidden.filter(Boolean).length;
  const taken = exec
    ? [...net.values()].filter((n) => n.remaining > 0).length
    : rows.filter((r, i) => r.include && views[i]?.excluded === null).length;
  const label = (f: ImportField): string =>
    exec && f === 'openedOn' ? '約定日' : exec && f === 'entry' ? '単価' : FIELD_LABEL[f];
  return (
    <section class="imp-confirm" aria-label="確認表" tabIndex={-1}>
      {p.images}
      {rows.length === 0 ? (
        <p class="imp-lead">
          {p.pending
            ? '画像を読み取っています…'
            : '読み取れた行がありません（画像を足すか、外してください）'}
        </p>
      ) : exec ? (
        <p class="imp-lead">
          約定 {rows.length} 件（足にする {taken} 件）。返済は同じ銘柄の古い新規
          {target === 'current' ? `（タブ ${tabName} の足を含む）` : ''}から順に減らしました。
          証券会社の明細と見比べて、違う欄は直してください。
        </p>
      ) : (
        <p class="imp-lead">
          読み取った {rows.length} 行（入れる {taken}{' '}
          行）。証券会社の画面と見比べて、違う欄は直してください。
        </p>
      )}
      {exec && (hiddenCount > 0 || showAll) && (
        <label class="imp-held imp-showall">
          <input
            type="checkbox"
            data-act="show-all"
            checked={showAll}
            onChange={(e) => setShowAll(e.currentTarget.checked)}
          />
          <span>決済済み・返済・対象外の行も出す（{hiddenCount} 行）</span>
        </label>
      )}
      {rows.length > 0 && (
        <div class="imp-table-wrap">
          <table class="imp-table">
            <thead>
              <tr>
                <th scope="col">#</th>
                {exec && <th scope="col">区分</th>}
                <th scope="col">商品</th>
                <th scope="col">限月</th>
                <th scope="col">C/P</th>
                <th scope="col">行使価格</th>
                <th scope="col">売買</th>
                <th scope="col">枚数</th>
                <th scope="col">{exec ? '単価' : '建値'}</th>
                <th scope="col">{exec ? '約定日' : '建てた日'}</th>
                {exec && <th scope="col">時刻</th>}
                <th scope="col">
                  <span class="sr">外す</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => {
                const v = views[i];
                if (!v || (hidden[i] && !showAll)) return null;
                const n = net.get(r.key);
                const settled =
                  exec && (r.trade === 'close' || (n !== undefined && n.remaining === 0));
                const off = !r.include || v.excluded !== null || settled;
                const bad = new Set(v.errors.map((e) => e.field));
                const opt = r.product === 'op_large';
                const cell = (f: ImportField) => ({
                  'aria-label': `${r.key} 行目の${label(f)}`,
                  'aria-invalid': bad.has(f) ? ('true' as const) : undefined,
                  'data-unread': r.unreadable.includes(f) ? '' : undefined,
                });
                return (
                  <tr key={r.key} class={off ? 'off' : undefined} data-row={r.key}>
                    <th scope="row" class="imp-no">
                      <span class="n">{r.key}</span>
                      {p.multiImage && r.image !== null && (
                        <span class="tag">{imageTagText(r.image)}</span>
                      )}
                      {dups.has(r.key) && <span class="tag warn">{MARK_TEXT.dup}</span>}
                      {inTab.has(r.key) && <span class="tag warn">{MARK_TEXT.inTab}</span>}
                      {r.unreadable.length > 0 && (
                        <span class="tag warn">{MARK_TEXT.unreadable}</span>
                      )}
                      {r.yearFilled && <span class="tag warn">{MARK_TEXT.yearFilled}</span>}
                      {v.ivProvisional && <span class="tag warn">{MARK_TEXT.ivProvisional}</span>}
                      {v.excluded === 'unknown' && <span class="tag">{MARK_TEXT.unknown}</span>}
                      {v.excluded === 'sq_done' && <span class="tag">{MARK_TEXT.sqDone}</span>}
                      {exec && r.trade === 'close' && <span class="tag">{MARK_TEXT.close}</span>}
                      {exec && n?.fromTab !== undefined && (
                        <span class="tag">{fromTabText(n.fromTab)}</span>
                      )}
                      {exec && n !== undefined && n.unmatched > 0 && (
                        <span class="tag warn">{unmatchedText(n.unmatched)}</span>
                      )}
                      {exec && r.trade === 'open' && n !== undefined && n.closed > 0 && (
                        <span class="tag">
                          {n.remaining === 0
                            ? MARK_TEXT.closed
                            : remainingText(n.remaining, r.qty ?? n.remaining)}
                        </span>
                      )}
                    </th>
                    {exec && (
                      <td>
                        <select
                          class="imp-in trade"
                          {...cell('trade')}
                          value={r.trade ?? ''}
                          onChange={(e) => {
                            const t = e.currentTarget.value;
                            set(r.key, { trade: t === 'open' || t === 'close' ? t : null });
                          }}
                        >
                          <option value="">—</option>
                          <option value="open">新規</option>
                          <option value="close">返済</option>
                        </select>
                      </td>
                    )}
                    <td>
                      <select
                        class="imp-in"
                        {...cell('product')}
                        value={r.product}
                        onChange={(e) =>
                          set(r.key, { product: e.currentTarget.value as ReadProduct })
                        }
                      >
                        {PRODUCT_ORDER.map((x) => (
                          <option key={x} value={x}>
                            {PRODUCT_LABELS[x]}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td>
                      <input
                        type="month"
                        class="imp-in month"
                        {...cell('expiry')}
                        value={r.expiry ?? ''}
                        onChange={(e) => set(r.key, { expiry: str(e.currentTarget.value) })}
                      />
                    </td>
                    <td>
                      <select
                        class="imp-in cp"
                        {...cell('type')}
                        disabled={!opt}
                        value={r.type ?? ''}
                        onChange={(e) => {
                          const t = e.currentTarget.value;
                          set(r.key, { type: t === 'C' || t === 'P' ? t : null });
                        }}
                      >
                        <option value="">—</option>
                        <option value="C">C</option>
                        <option value="P">P</option>
                      </select>
                    </td>
                    <td>
                      <input
                        type="text"
                        inputMode="numeric"
                        class="imp-in k"
                        {...cell('k')}
                        disabled={!opt}
                        key={`k-${r.key}-${r.product}`}
                        defaultValue={r.k === null ? '' : String(r.k)}
                        onChange={(e) => set(r.key, { k: num(e.currentTarget.value) })}
                      />
                    </td>
                    <td>
                      <select
                        class="imp-in side"
                        {...cell('side')}
                        value={r.side ?? ''}
                        onChange={(e) => {
                          const s = e.currentTarget.value;
                          set(r.key, { side: s === 'buy' || s === 'sell' ? s : null });
                        }}
                      >
                        <option value="">—</option>
                        <option value="sell">売</option>
                        <option value="buy">買</option>
                      </select>
                    </td>
                    <td>
                      <input
                        type="text"
                        inputMode="numeric"
                        class="imp-in qty"
                        {...cell('qty')}
                        defaultValue={r.qty === null ? '' : String(r.qty)}
                        onChange={(e) => set(r.key, { qty: num(e.currentTarget.value) })}
                      />
                    </td>
                    <td>
                      <input
                        type="text"
                        inputMode="decimal"
                        class="imp-in entry"
                        {...cell('entry')}
                        defaultValue={r.entry === null ? '' : String(r.entry)}
                        onChange={(e) => set(r.key, { entry: num(e.currentTarget.value) })}
                      />
                    </td>
                    <td>
                      <input
                        type="date"
                        class="imp-in date"
                        {...cell('openedOn')}
                        value={r.openedOn ?? ''}
                        onChange={(e) => set(r.key, { openedOn: str(e.currentTarget.value) })}
                      />
                    </td>
                    {exec && (
                      <td>
                        <input
                          type="time"
                          class="imp-in time"
                          {...cell('openedTime')}
                          value={r.openedTime ?? ''}
                          onChange={(e) => set(r.key, { openedTime: str(e.currentTarget.value) })}
                        />
                      </td>
                    )}
                    <td>
                      {v.excluded === null && (
                        <button
                          type="button"
                          class="btn sm"
                          aria-label={`${r.key} 行目を${r.include ? '外す' : '戻す'}`}
                          onClick={() => set(r.key, { include: !r.include })}
                        >
                          {r.include ? '外す' : '戻す'}
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {!plan.ok && (
        <ul class="imp-why" aria-label="入れられない理由">
          {plan.reasons.map((t) => (
            <li key={t}>{t}</li>
          ))}
        </ul>
      )}
      <div class="imp-target">
        <span class="imp-target-label">入れ先</span>
        <Seg
          label="入れ先"
          value={target}
          onChange={setTarget}
          options={[
            { value: 'new_tab', text: '新しいタブ' },
            // Seg の文は短く（タブの名前は 12 字まで = 360px で横にはみ出す。#406 レビュー B2）。全文は読み上げ名と title
            {
              value: 'current',
              text: 'このタブに足す',
              label: `このタブ（作業中のタブ ${tabName}）に足す`,
              title: `作業中のタブ ${tabName} に足す`,
            },
          ]}
        />
      </div>
      {!(target === 'current' && tabHeld) && (
        <label class="imp-held">
          <input
            type="checkbox"
            checked={p.held}
            onChange={(e) => p.setHeld(e.currentTarget.checked)}
          />
          <span>保有の印を付ける</span>
        </label>
      )}
      <div class="imp-acts">
        {p.backLabel && p.onBack && (
          <button type="button" class="btn" data-act="back" onClick={p.onBack}>
            {p.backLabel}
          </button>
        )}
        <button
          type="button"
          class="btn primary"
          data-act="apply"
          disabled={!plan.ok}
          title={plan.ok ? undefined : plan.reasons[0]}
          onClick={apply}
        >
          {target === 'current' ? `タブ ${tabName} に足す` : '新しいタブに入れる'}
        </button>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------- 約定明細の CSV（#403）

/** CSV の file input の accept（CSV・TSV・TXT） */
const CSV_ACCEPT = '.csv,.tsv,.txt,text/csv,text/tab-separated-values,text/plain';
/** 列の対応の段の例の値の字数 */
const SAMPLE_MAX = 24;
/** 全部の行で新規 / 返済が読めないときの知らせ（列の対応の段に出す） */
const TRADE_UNREAD_TEXT =
  '新規 / 返済が読めません。「新規 / 返済」の列を選ぶか、（全部 新規）を選んでください';
/**
 * 段が変わったら、その段（tabIndex -1 の section。aria-label が段の名前）にフォーカスを移す（押した要素が消えるので。
 * 消えた要素のフォーカスは body かダイアログ自身に落ちる）。開いた直後（最初の段）は Dialog のフォーカスのまま
 */
function useStepFocus(stage: string) {
  const prev = useRef(stage);
  useEffect(() => {
    if (prev.current === stage) return;
    prev.current = stage;
    const id = requestAnimationFrame(() => {
      const el = document.querySelector<HTMLElement>(`dialog.sheet.import section.${stage}`);
      const now = document.activeElement;
      if (!el || (now !== null && el.contains(now))) return;
      if (now === null || now === document.body || !now.isConnected || now.matches('dialog'))
        el.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(id);
  }, [stage]);
}

/**
 * 約定明細の CSV から建玉を作る（#403・docs/design.md 14 章「約定明細から建玉を作る」）: 段 1 = CSV を選ぶ（端末の中で
 * 読むだけ。送らない）→ 列の対応がそろえば確認表、欠ければ段 1b「列の対応」→ 確認表（約定明細の列つき）→
 * [新しいタブに入れる]。ファイル・中身はこのダイアログのメモリだけ（閉じたら捨てる）。解析は ui/view/tradeCsv.ts
 */
function CsvBody(p: Props) {
  const { c } = p;
  const chain = c.state.chain;
  const holidays = c.state.calendar.holidays;
  const [csv, setCsv] = useState<CsvTable | null>(null);
  const [map, setMap] = useState<ColumnMap | null>(null);
  const [mapping, setMapping] = useState(false);
  const [rows, setRows] = useState<ImportRow[] | null>(null);
  const [held, setHeld] = useState(true);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const alive = useRef(true);
  const gen = useRef(0);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  /** 列の対応 → 確認表の行（約定が 0 行なら知らせて列の対応の段に残る） */
  const toRows = (t: CsvTable, m: ColumnMap): boolean => {
    if (!chain) return false;
    const read = tradeRows(t.table, t.header, m).rows;
    if (read.length === 0) {
      setMsg('約定の行がありません（見出しより下に約定の行のある CSV を選んでください）');
      return false;
    }
    // 売買の列が「売」「買」だけ（新規 / 返済の言葉が無い）なら確認表へ進まず、列の対応の段で選んでもらう
    if (tradeUnread(read, m)) {
      setMsg(TRADE_UNREAD_TEXT);
      return false;
    }
    setRows(initialRows({ kind: 'executions', rows: read }, chain, holidays));
    return true;
  };

  const pick = async (file: File | null | undefined) => {
    if (!file || busy) return;
    const my = ++gen.current;
    setMsg(null);
    setBusy(true);
    try {
      // 大きすぎるファイルは読まない（readTradeCsv も同じ上限で断る）
      let r: ReturnType<typeof readTradeCsv>;
      if (file.size > TEXT_SOURCE_MAX_BYTES) r = { ok: false, reason: 'source_size' };
      else {
        try {
          r = readTradeCsv(new Uint8Array(await file.arrayBuffer()));
        } catch {
          r = { ok: false, reason: 'not_text' };
        }
      }
      if (!alive.current || my !== gen.current) return;
      if (!r.ok) {
        setCsv(null);
        setMap(null);
        setMsg(csvReasonText(r.reason));
        return;
      }
      const t: CsvTable = { table: r.table, header: r.header, map: r.map };
      setCsv(t);
      setMap(r.map);
      if (missingFields(r.map).length === 0 && toRows(t, r.map)) setMapping(false);
      else setMapping(true);
    } finally {
      if (alive.current && my === gen.current) setBusy(false);
    }
  };

  const stage =
    rows !== null && csv ? 'imp-confirm' : mapping && csv && map ? 'imp-map' : 'imp-pick';
  useStepFocus(stage);
  return (
    <Dialog open title={CSV_IMPORT_TITLE} class="import" onClose={p.onClose}>
      {rows !== null && csv ? (
        <ConfirmStep
          {...p}
          rows={rows}
          setRows={setRows}
          held={held}
          setHeld={setHeld}
          backLabel="列の対応を直す"
          onBack={() => {
            setRows(null);
            setMapping(true);
          }}
        />
      ) : mapping && csv && map ? (
        <MapStep
          csv={csv}
          map={map}
          msg={msg}
          onMap={(m) => {
            setMsg(null);
            setMap(m);
          }}
          onBack={() => {
            setCsv(null);
            setMap(null);
            setMapping(false);
            setMsg(null);
          }}
          onNext={() => {
            setMsg(null);
            if (toRows(csv, map)) setMapping(false);
          }}
        />
      ) : (
        <section class="imp-pick" aria-label="CSV を選ぶ" tabIndex={-1}>
          <div class="imp-file-row">
            <label class={busy ? 'btn imp-file disabled' : 'btn imp-file'}>
              <input
                type="file"
                class="imp-input"
                accept={CSV_ACCEPT}
                disabled={busy || !chain}
                onChange={(e) => {
                  const input = e.currentTarget;
                  void pick(input.files?.[0]);
                  input.value = '';
                }}
              />
              <span>CSV を選ぶ</span>
            </label>
            <span class="imp-hint">UTF-8・Shift_JIS・1 MB まで</span>
          </div>
          <ul class="imp-notice local" aria-label="読む前の注意">
            {CSV_NOTICE.map((t) => (
              <li key={t}>{t}</li>
            ))}
          </ul>
          {!chain && <p class="imp-why">板がありません（板を読んでから）</p>}
          {busy && (
            <p class="imp-status" role="status">
              読んでいます…
            </p>
          )}
          {msg && (
            <p class="imp-msg" role="status">
              {msg}
            </p>
          )}
        </section>
      )}
    </Dialog>
  );
}

/** 列の対応の段: 欄ごとに列を選ぶ（自動の対応が初期値。例の値は見出しの次の約定の行のセル） */
function MapStep(p: {
  csv: CsvTable;
  map: ColumnMap;
  msg: string | null;
  onMap: (m: ColumnMap) => void;
  onBack: () => void;
  onNext: () => void;
}) {
  const { csv, map } = p;
  const header = csv.table[csv.header] ?? [];
  const sample = csv.table.slice(csv.header + 1).find((r) => r.some((x) => x.trim() !== '')) ?? [];
  const missing = missingFields(map);
  const width = Math.max(header.length, sample.length);
  const cols = Array.from({ length: width }, (_, i) => i);
  const sampleOf = (i: number | null): string => {
    if (i === null) return '';
    const v = (sample[i] ?? '').trim();
    return v.length > SAMPLE_MAX ? `${v.slice(0, SAMPLE_MAX)}…` : v;
  };
  const set = (f: TradeField, v: string) => {
    if (f === 'trade' && v === 'all_open') {
      p.onMap({ ...map, trade: null, allOpen: true });
      return;
    }
    const n = v === '' ? null : Number(v);
    p.onMap({ ...map, [f]: n, ...(f === 'trade' ? { allOpen: false } : {}) });
  };
  return (
    <section class="imp-map" aria-label="列の対応" tabIndex={-1}>
      <p class="imp-lead">
        見出しは {csv.header + 1}{' '}
        行目。足りない欄・違う欄の列を選んでください（例はその列の最初の約定の値）。
      </p>
      <div class="imp-map-grid">
        {TRADE_FIELDS.map((f) => {
          const value = f === 'trade' && map.allOpen ? 'all_open' : String(map[f] ?? '');
          const bad = missing.includes(f);
          return (
            <div class="imp-map-row" key={f}>
              <label class="imp-map-label" for={`imp-map-${f}`}>
                {TRADE_FIELD_LABELS[f]}
              </label>
              <select
                id={`imp-map-${f}`}
                class="imp-in imp-map-sel"
                data-field={f}
                aria-invalid={bad ? 'true' : undefined}
                value={value}
                onChange={(e) => set(f, e.currentTarget.value)}
              >
                <option value="">（なし）</option>
                {f === 'trade' && <option value="all_open">（全部 新規）</option>}
                {cols.map((i) => (
                  <option key={i} value={String(i)}>
                    {columnName(header, i)}
                  </option>
                ))}
              </select>
              <span class="imp-map-eg">{sampleOf(map[f])}</span>
            </div>
          );
        })}
      </div>
      {missing.length > 0 && (
        <p class="imp-why">
          選んでください: {missing.map((f) => TRADE_FIELD_LABELS[f]).join('・')}
          {missing.includes('name') ? '（銘柄か限月のどちらか）' : ''}
        </p>
      )}
      {p.msg && (
        <p class="imp-msg" role="status">
          {p.msg}
        </p>
      )}
      <div class="imp-acts">
        <button type="button" class="btn" data-act="back" onClick={p.onBack}>
          CSV を選び直す
        </button>
        <button
          type="button"
          class="btn primary"
          data-act="next"
          disabled={missing.length > 0}
          onClick={p.onNext}
        >
          確認表へ
        </button>
      </div>
    </section>
  );
}
