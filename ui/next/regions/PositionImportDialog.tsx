import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import {
  AiRequestError,
  type AiStatus,
  getAiStatus,
  postReadPositions,
  type ReadProduct,
} from '../../../data';
import type { AppController } from '../../components/useAppController';
import { disposeImage, type EncodedImage, latestPicker } from '../../imageEncode';
import type { State } from '../../state';
import { TEXT_SOURCE_MAX_BYTES } from '../../view/aiAttach';
import { parseNum } from '../../view/format';
import { sizeText } from '../../view/imageScale';
import { newTabUndoActions } from '../../view/newTab';
import {
  CSV_IMPORT_TITLE,
  CSV_NOTICE,
  editRow,
  HUGE_TEXT,
  hiddenRow,
  IMPORT_NEW_TAB_UNDO_TEXT,
  IMPORT_NOTICE,
  IMPORT_TITLE,
  type ImportField,
  type ImportRow,
  importPlan,
  initialRows,
  MARK_TEXT,
  type NetInfo,
  NOT_IMAGE_TEXT,
  NOT_POSITIONS_TEXT,
  netRows,
  PRODUCT_LABELS,
  PRODUCT_ORDER,
  READING_TEXT,
  readBlocked,
  readBlockedReload,
  readErrorText,
  readReload,
  remainingText,
  rowView,
  TOO_LARGE_TEXT,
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
/** 読み取りの知らせ（reload = [ページを読み直す] を出す。#341） */
interface ImportMsg {
  text: string;
  reload: boolean;
}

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

/** プレビューの最大（CSS の px。描画は devicePixelRatio 倍） */
const PREVIEW_MAX_W = 320;
const PREVIEW_MAX_H = 220;

/**
 * 画像から建玉を読み取る（#318・docs/design.md 14 章「画像から建玉を読み取る」・docs/adr-0009）: 段 1 = 画像を選ぶ
 * （PC は貼り付けも可）→ canvas のプレビュー・送る大きさ → 送る前の注意（[読み取る] の直上に常に見える）→ [読み取る]
 * （押したときだけ送る）、段 2 = 確認表（全部の欄を直せる・行ごとに [外す]・印）→ 「保有の印を付ける」→
 * [新しいタブに入れる]。画像・結果はこのダイアログのメモリだけ（閉じたら捨てる。保存しない）。表示モデルは
 * ui/view/positionImport.ts・ui/view/imageScale.ts、作り直しは ui/imageEncode.ts、送信は data/aiReadPositions.ts。
 */
export function PositionImportDialog(p: Props) {
  if (!p.open) return null;
  return p.mode === 'csv' ? <CsvBody {...p} /> : <ImportBody {...p} />;
}

function ImportBody(p: Props) {
  const { c } = p;
  const { state } = c;
  const chain = state.chain;
  const holidays = state.calendar.holidays;
  const [status, setStatus] = useState<StatusView>(null);
  const [image, setImage] = useState<EncodedImage | null>(null);
  const [encoding, setEncoding] = useState(false);
  const [reading, setReading] = useState(false);
  // 知らせ（reload = [ページを読み直す] を出す。#341）
  const [msg, setMsg] = useState<ImportMsg | null>(null);
  const [rows, setRows] = useState<ImportRow[] | null>(null);
  const [held, setHeld] = useState(true);
  const abort = useRef<AbortController | null>(null);
  const alive = useRef(true);
  const imageRef = useRef<EncodedImage | null>(null);
  imageRef.current = image;
  // 最後に選んだ画像だけを採る（作り直しの途中の古い結果は捨てる。#318 レビュー S2）
  const picker = useRef(latestPicker()).current;

  // 開いたら AI の状態を読む（押せる / 押せないの判定）。閉じたら読み取りを待つのをやめ、画像を捨てる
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
      picker.cancel();
      abort.current?.abort();
      disposeImage(imageRef.current);
    };
  }, [p.base]);

  const pick = async (file: Blob | null | undefined) => {
    if (!file || reading) return;
    setMsg(null);
    setEncoding(true);
    let out: Awaited<ReturnType<typeof picker.pick>> | null = null;
    try {
      out = await picker.pick(file);
      if (!alive.current) {
        if (out.kind === 'ok') disposeImage(out.image);
        return;
      }
      if (out.kind === 'stale') return; // もっと新しい選択が作り直し中
      disposeImage(imageRef.current);
      if (out.kind === 'error') {
        setImage(null);
        setMsg({
          text:
            out.error === 'too_large'
              ? TOO_LARGE_TEXT
              : out.error === 'huge'
                ? HUGE_TEXT
                : NOT_IMAGE_TEXT,
          reload: false,
        });
        return;
      }
      setImage(out.image);
    } finally {
      // 古い選択（stale）は新しい選択が「作り直し中」を持つので下ろさない
      if (alive.current && out?.kind !== 'stale') setEncoding(false);
    }
  };

  // PC の貼り付け（画像を選ぶ段だけ）
  useEffect(() => {
    if (rows !== null) return;
    const onPaste = (e: ClipboardEvent) => {
      const item = Array.from(e.clipboardData?.items ?? []).find((i) =>
        i.type.startsWith('image/'),
      );
      if (!item) return;
      e.preventDefault();
      void pick(item.getAsFile());
    };
    document.addEventListener('paste', onPaste);
    return () => document.removeEventListener('paste', onPaste);
  });

  const blocked = readBlocked({
    hasChain: chain !== null,
    status,
    hasImage: image !== null,
    reading: reading || encoding,
  });

  const read = async () => {
    if (!image || blocked !== null || !chain) return;
    setMsg(null);
    setReading(true);
    const ctl = new AbortController();
    abort.current = ctl;
    try {
      const res = await postReadPositions(
        { schema_version: 1, image: { media_type: image.mediaType, data: image.base64 } },
        ctl.signal,
        fetch,
        `${p.base}/read_positions`,
      );
      if (!alive.current) return;
      if (res.kind === 'not_positions') {
        setMsg({ text: NOT_POSITIONS_TEXT, reload: false });
        return;
      }
      setRows(initialRows(res, chain, holidays));
    } catch (e) {
      if (!alive.current) return;
      if (ctl.signal.aborted) setMsg({ text: readErrorText('aborted'), reload: false });
      else if (e instanceof AiRequestError) {
        setMsg({ text: readErrorText(e.code, e.remainingUsd), reload: readReload(e.code) });
      } else setMsg({ text: readErrorText('unavailable'), reload: false });
    } finally {
      if (alive.current) setReading(false);
      abort.current = null;
    }
  };

  const stage = rows === null ? 'imp-pick' : 'imp-confirm';
  useStepFocus(stage);
  return (
    <Dialog open title={IMPORT_TITLE} class="import" onClose={p.onClose}>
      {rows === null ? (
        <PickStep
          image={image}
          encoding={encoding}
          reading={reading}
          blocked={blocked}
          blockedReload={readBlockedReload({ hasChain: chain !== null, status })}
          msg={msg}
          onPick={pick}
          onRead={read}
          onAbort={() => abort.current?.abort()}
        />
      ) : (
        <ConfirmStep
          {...p}
          rows={rows}
          setRows={setRows}
          held={held}
          setHeld={setHeld}
          backLabel="画像を選び直す"
          onBack={() => setRows(null)}
        />
      )}
    </Dialog>
  );
}

function PickStep(p: {
  image: EncodedImage | null;
  encoding: boolean;
  reading: boolean;
  blocked: string | null;
  blockedReload: boolean;
  msg: ImportMsg | null;
  onPick: (f: Blob | null | undefined) => void;
  onRead: () => void;
  onAbort: () => void;
}) {
  const { image } = p;
  const canvas = useRef<HTMLCanvasElement>(null);
  // プレビュー: 送るものと同じ画像を canvas に描く（<img src=blob:> を使わない = CSP の img-src を変えない）
  useLayoutEffect(() => {
    const el = canvas.current;
    if (!el || !image) return;
    const s = Math.min(1, PREVIEW_MAX_W / image.width, PREVIEW_MAX_H / image.height);
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    el.width = Math.max(1, Math.round(image.width * s * dpr));
    el.height = Math.max(1, Math.round(image.height * s * dpr));
    el.getContext('2d')?.drawImage(image.preview, 0, 0, el.width, el.height);
  }, [image]);
  return (
    <section class="imp-pick" aria-label="画像を選ぶ" tabIndex={-1}>
      <div class="imp-file-row">
        <label class={p.reading || p.encoding ? 'btn imp-file disabled' : 'btn imp-file'}>
          <input
            type="file"
            class="imp-input"
            accept="image/png,image/jpeg,image/webp"
            disabled={p.reading || p.encoding}
            onChange={(e) => {
              const input = e.currentTarget;
              void p.onPick(input.files?.[0]);
              // 同じファイルを選び直せるように（値は持たない）
              input.value = '';
            }}
          />
          <span>{image ? '画像を選び直す' : '画像を選ぶ'}</span>
        </label>
        <span class="imp-hint">PC は画像の貼り付けでも選べる</span>
      </div>
      {p.encoding && (
        <p class="imp-status" role="status">
          画像を作り直しています…
        </p>
      )}
      {image && (
        <figure class="imp-preview">
          <canvas ref={canvas} class="imp-canvas" aria-label="送る画像のプレビュー" />
          <figcaption class="imp-meta">
            <span>
              送る画像 {image.width}×{image.height}
            </span>
            <span>
              {sizeText(image.bytes)}・{image.mediaType === 'image/png' ? 'PNG' : 'JPEG'}
            </span>
          </figcaption>
        </figure>
      )}
      <ul class="imp-notice" aria-label="送る前の注意">
        {IMPORT_NOTICE.map((t) => (
          <li key={t}>{t}</li>
        ))}
      </ul>
      <div class="imp-acts">
        {p.reading && (
          <>
            <span class="imp-status" role="status">
              {READING_TEXT}
            </span>
            <button type="button" class="btn" data-act="abort" onClick={p.onAbort}>
              中止
            </button>
          </>
        )}
        <button
          type="button"
          class="btn primary"
          data-act="read"
          disabled={p.blocked !== null}
          title={p.blocked ?? undefined}
          onClick={p.onRead}
        >
          読み取る
        </button>
      </div>
      {p.blocked !== null && !p.reading && image && (
        <p class="imp-why">
          {p.blocked}
          {p.blockedReload && <ReloadButton class="imp-reload" />}
        </p>
      )}
      {p.msg && (
        <p class="imp-msg" role="status">
          {p.msg.text}
          {p.msg.reload && <ReloadButton class="imp-reload" />}
        </p>
      )}
    </section>
  );
}

function ConfirmStep(
  p: Props & {
    rows: ImportRow[];
    setRows: (f: (rows: ImportRow[] | null) => ImportRow[] | null) => void;
    held: boolean;
    setHeld: (v: boolean) => void;
    backLabel: string;
    onBack: () => void;
  },
) {
  const { c, rows } = p;
  const exec = rows[0]?.source === 'executions';
  const [showAll, setShowAll] = useState(false);
  const { state } = c;
  const chain = state.chain;
  const holidays = state.calendar.holidays;
  const views = useMemo(
    () => (chain ? rows.map((r) => rowView(r, chain, holidays)) : []),
    [rows, chain, holidays],
  );
  // 約定明細の突き合わせ（先入れ先出し。#403）: 確認表の今の値から毎回
  const net = useMemo(
    () => (chain && exec ? netRows(rows, chain, holidays) : new Map<number, NetInfo>()),
    [rows, chain, holidays, exec],
  );
  const plan = useMemo(
    () =>
      chain
        ? importPlan(rows, chain, holidays, state, p.held, c.atmBasis)
        : { ok: false as const, reasons: ['板がありません'] },
    [rows, chain, holidays, state, p.held, c.atmBasis],
  );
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
    const fresh = chain ? importPlan(rows, chain, holidays, st, p.held, c.atmBasis) : plan;
    if (!fresh.ok) return;
    c.dispatch(fresh.action);
    p.onClose();
    // 新しいタブの最初の足の行へ（ダイアログを開いたボタンが消えていればフォーカスが落ちるので拾う）
    focusIfLost('section.positions li.leg .leg-main');
    const undo = fresh.undo;
    p.push({
      kind: 'position-import',
      text: fresh.text,
      keep: true,
      undo: () => {
        const acts = newTabUndoActions(p.getState(), undo);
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
      {exec ? (
        <p class="imp-lead">
          約定 {rows.length} 件（足にする {taken}{' '}
          件）。返済は同じ銘柄の古い新規から順に減らしました。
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
                    {r.unreadable.length > 0 && (
                      <span class="tag warn">{MARK_TEXT.unreadable}</span>
                    )}
                    {r.yearFilled && <span class="tag warn">{MARK_TEXT.yearFilled}</span>}
                    {v.ivProvisional && <span class="tag warn">{MARK_TEXT.ivProvisional}</span>}
                    {v.excluded === 'unknown' && <span class="tag">{MARK_TEXT.unknown}</span>}
                    {v.excluded === 'sq_done' && <span class="tag">{MARK_TEXT.sqDone}</span>}
                    {exec && r.trade === 'close' && <span class="tag">{MARK_TEXT.close}</span>}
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
      {!plan.ok && (
        <ul class="imp-why" aria-label="入れられない理由">
          {plan.reasons.map((t) => (
            <li key={t}>{t}</li>
          ))}
        </ul>
      )}
      <label class="imp-held">
        <input
          type="checkbox"
          checked={p.held}
          onChange={(e) => p.setHeld(e.currentTarget.checked)}
        />
        <span>保有の印を付ける</span>
      </label>
      <div class="imp-acts">
        <button type="button" class="btn" data-act="back" onClick={p.onBack}>
          {p.backLabel}
        </button>
        <button
          type="button"
          class="btn primary"
          data-act="apply"
          disabled={!plan.ok}
          title={plan.ok ? undefined : plan.reasons[0]}
          onClick={apply}
        >
          新しいタブに入れる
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
