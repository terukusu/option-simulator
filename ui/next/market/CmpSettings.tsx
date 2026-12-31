import { useLayoutEffect, useRef } from 'preact/hooks';
import type { OptionType } from '../../../model';
import { pure } from '../../components/pure';
import { monthSegOptions } from '../../view/boardPanel';
import {
  CMP_FIELD_TEXT,
  CMP_FIELDS,
  CMP_MA_PERIODS,
  type CmpField,
  type CmpMaKind,
  type CmpMaPeriod,
  type CmpOptValue,
  type CmpPatch,
  type CmpPick,
  type CmpSeriesDef,
  cmpAddSibling,
  cmpBlockIds,
  cmpRemoveAt,
  cmpUpdateAt,
} from '../../view/compare';
import {
  type CmpOptBoard,
  cmpAddOpt,
  cmpAddOptReason,
  cmpOptMonthPatch,
  cmpOptOnBoard,
} from '../../view/compareOpt';
import { fmtNum } from '../../view/format';
import { HV_WINDOWS, type HvWindow } from '../../view/hvSeries';
import { Chip } from '../parts/Chip';
import { Icon } from '../parts/Icon';
import { Popover } from '../parts/Popover';
import { Seg } from '../parts/Seg';
import { Stepper } from '../parts/Stepper';

/** HV の日数の Seg の選択肢（系列の行と設定の中で共用） */
export const HV_N_OPTIONS = HV_WINDOWS.map((n) => ({
  value: String(n) as `${HvWindow}`,
  text: String(n),
  label: `HV ${n} 日`,
}));

const FIELD_LABEL: Readonly<Record<CmpField, string>> = {
  o: '始値',
  h: '高値',
  l: '安値',
  c: '終値',
};

type MaValue = 'none' | CmpMaKind;
const MA_OPTIONS: readonly { value: MaValue; text: string; label: string }[] = [
  { value: 'none', text: 'なし', label: '移動平均なし' },
  { value: 'sma', text: 'SMA', label: '単純移動平均（SMA）' },
  { value: 'ema', text: 'EMA', label: '指数移動平均（EMA）' },
];

/** 銘柄の C / P（#441） */
const TYPE_OPTIONS: readonly { value: OptionType; text: string; label: string }[] = [
  { value: 'call', text: 'C', label: 'コール' },
  { value: 'put', text: 'P', label: 'プット' },
];
/** 銘柄の値段 / IV（#441） */
const OPT_VALUE_OPTIONS: readonly { value: CmpOptValue; text: string; label: string }[] = [
  { value: 'price', text: '値段', label: '値段（気配の中値）' },
  { value: 'iv', text: 'IV', label: 'IV（気配の IV）' },
];

/**
 * 比較の系列の設定（#440。docs/ui-redesign.md §4.9）: 系列の行の右端の [系列の設定]（⋯）で開く吹き出し。選んだ系列ごとの
 * 1 ブロック（defs の順）= 色の見本と名前・[もう 1 本]・[外す] / 値（始・高・安・終。HV は日数）と移動平均 / 期間（MA の
 * ときだけ）。銘柄（#441）は 名前の行 / 限月・C P / 行使価格（板の行使価格を 1 本ずつ送る Stepper。板に無い銘柄はその代わりに
 * タグ）/ 値段 IV・値（値段のとき）/ 移動平均 / 期間。末尾に [銘柄を足す]（選んでいる限月の ATM）。変えるとすぐに効く（[適用] は無い）。規則に合わなくなる選択肢・ボタンは aria-disabled（押しても何も起きない =
 * 操作の純関数が同じ参照を返す）。吹き出しは overflow: hidden の祖先に切られないよう常に fit（固定の位置）。
 * ブロックのキーは系列ごとの安定した id（cmpBlockIds）。[外す] の後は押したボタンが消えるので、吹き出しの中の最初のボタンへ
 * フォーカスを移す（吹き出しは開いたまま。Esc でボタンへ戻る）。props が同じなら描き直さない（pure。パン・十字線での
 * CmpHistory の描き直しで、閉じた吹き出しの中身を作り直さない。onPicks は usePrefs の useCallback で安定）
 */
function CmpSettingsView(p: {
  picks: readonly CmpPick[];
  defs: readonly CmpSeriesDef[];
  /** 板の要約（#441。板が無ければ null） */
  board: CmpOptBoard | null;
  /** 先物の口が指数の足（#451。名前「日経225 の値」が長いので見出しは縮めた形 + title） */
  longFut?: boolean;
  onPicks: (picks: readonly CmpPick[]) => void;
}) {
  const { picks, defs, board } = p;
  const idRef = useRef<{ picks: readonly CmpPick[]; ids: number[]; seq: number } | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const focusFirst = useRef(false);
  let st = idRef.current;
  if (!st) {
    st = { picks, ids: picks.map((_, i) => i), seq: picks.length };
    idRef.current = st;
  } else if (st.picks !== picks) {
    const cur = st;
    cur.ids = cmpBlockIds(cur.picks, cur.ids, picks, () => cur.seq++);
    cur.picks = picks;
  }
  const ids = st.ids;
  useLayoutEffect(() => {
    if (!focusFirst.current) return;
    focusFirst.current = false;
    listRef.current?.querySelector<HTMLButtonElement>('button')?.focus();
  }, [picks]);
  const apply = (next: readonly CmpPick[]) => {
    if (next !== picks) p.onPicks(next);
  };
  // 選ぶと重複になる値（今の値でなく、変えても同じ参照）
  const blocked = (i: number, patch: CmpPatch, now: boolean) =>
    !now && cmpUpdateAt(picks, i, patch) === picks;
  const addReason = cmpAddOptReason(picks, board);
  const monthOpts = board ? monthSegOptions(board.months) : [];
  // 銘柄のブロックの 2・3・4 行目（限月・C P / 行使価格 / 値段 IV・値）。#441
  const optRows = (d: CmpSeriesDef, i: number) => {
    const o = d.opt;
    if (!o) return null;
    const on = cmpOptOnBoard(board, o);
    // 板に無い銘柄（限月だけ板にある場合も）は限月の Seg をどれも押されていない状態にする（#441 レビュー N3）
    const monthNow = on ? on.month.id : null;
    const monthPatch = (id: string) => cmpOptMonthPatch(board, o, id);
    return (
      <>
        <div class="cmp-set-row">
          {board && (
            <Seg
              label={`${d.name} の限月`}
              value={monthNow}
              options={monthOpts.map((m) => {
                const mp = monthPatch(m.value);
                return {
                  ...m,
                  ariaDisabled: mp === null || blocked(i, mp, on !== null && m.value === monthNow),
                };
              })}
              onChange={(id) => {
                const mp = monthPatch(id);
                if (mp) apply(cmpUpdateAt(picks, i, mp));
              }}
            />
          )}
          <Seg
            label={`${d.name} のコール / プット`}
            value={o.type}
            options={TYPE_OPTIONS.map((t) => ({
              ...t,
              ariaDisabled: blocked(i, { type: t.value }, t.value === o.type),
            }))}
            onChange={(type) => apply(cmpUpdateAt(picks, i, { type }))}
          />
        </div>
        <div class="cmp-set-row strike">
          {on ? (
            <Stepper
              label={`${d.name} の行使価格`}
              spec={{
                min: 0,
                max: on.month.ks.length - 1,
                step: 1,
                def: Math.max(0, on.month.atmK === null ? 0 : on.month.ks.indexOf(on.month.atmK)),
              }}
              value={on.index}
              format={(x) => fmtNum(on.month.ks[x] ?? Number.NaN)}
              onChange={(x) => {
                const k = on.month.ks[x];
                if (k !== undefined) apply(cmpUpdateAt(picks, i, { k }));
              }}
            />
          ) : (
            <span class="tag">板に無い銘柄</span>
          )}
        </div>
        <div class="cmp-set-row">
          <Seg
            label={`${d.name} の値段 / IV`}
            value={o.v}
            options={OPT_VALUE_OPTIONS.map((x) => ({
              ...x,
              ariaDisabled: blocked(i, { v: x.value }, x.value === o.v),
            }))}
            onChange={(v) => apply(cmpUpdateAt(picks, i, { v }))}
          />
          {o.v === 'price' && fieldSeg(d, i)}
        </div>
      </>
    );
  };
  // 値（始・高・安・終）の Seg（IV・先物・銘柄の値段）
  const fieldSeg = (d: CmpSeriesDef, i: number) => (
    <Seg
      label={`${d.name} の値`}
      value={d.f}
      options={CMP_FIELDS.map((f) => ({
        value: f,
        text: CMP_FIELD_TEXT[f],
        label: FIELD_LABEL[f],
        ariaDisabled: blocked(i, { f }, f === d.f),
      }))}
      onChange={(f) => apply(cmpUpdateAt(picks, i, { f }))}
    />
  );
  return (
    <Popover
      label="系列の設定"
      button={<Icon name="more" />}
      buttonClass="btn ghost icon sm cmp-set-btn"
      popClass="cmp-set"
      fit
    >
      <div class="cmp-set-list" ref={listRef}>
        {defs.map((d, i) => {
          const ma: MaValue = d.ma ? d.ma.kind : 'none';
          // ブロックのキーは系列ごとの安定した id（設定を変えてもブロックを作り直さない = 押したボタンのフォーカスを保つ。
          // 外した系列のブロックは消え、残った系列が外したブロックの DOM を継がない）
          const bk = ids[i] ?? -1 - i;
          // 見出しを縮めた形にするか（銘柄・指数の足の先物。全文は title とブロックの名前）
          const shortHead = !!d.opt || (!!p.longFut && d.kind === 'fut');
          return (
            // biome-ignore lint/a11y/useSemanticElements: fieldset は既定の枠・余白と flex の癖があるので div + role="group"
            <div key={bk} class="cmp-set-blk" role="group" aria-label={d.name}>
              <div class="cmp-set-row head">
                {/* 銘柄・指数の足の先物（#451）は縮めた形（銘柄の限月は 2 行目の Seg。全文は title とブロックの名前 = 320px の
                    1 行目に [もう 1 本]・[外す] と並べる） */}
                <span
                  class={`k ${d.cls}${d.thin ? ' thin' : ''}`}
                  {...(shortHead ? { title: d.name } : {})}
                >
                  {shortHead ? d.short : d.name}
                </span>
                <span class="spacer" />
                <Chip
                  text="もう 1 本"
                  label={`${d.name} と同じ種類をもう 1 本重ねる`}
                  ariaDisabled={cmpAddSibling(picks, i) === picks}
                  onClick={() => apply(cmpAddSibling(picks, i))}
                />
                <Chip
                  text="外す"
                  label={`${d.name} を外す`}
                  ariaDisabled={cmpRemoveAt(picks, i) === picks}
                  onClick={() => {
                    const next = cmpRemoveAt(picks, i);
                    if (next === picks) return;
                    focusFirst.current = true;
                    p.onPicks(next);
                  }}
                />
              </div>
              {d.opt && optRows(d, i)}
              <div class="cmp-set-row">
                {d.kind === 'opt' ? null : d.kind === 'hv' && d.n !== undefined ? (
                  <Seg
                    label={`${d.name} の日数`}
                    value={String(d.n) as `${HvWindow}`}
                    options={HV_N_OPTIONS.map((o) => ({
                      ...o,
                      ariaDisabled: blocked(
                        i,
                        { n: Number(o.value) as HvWindow },
                        o.value === String(d.n),
                      ),
                    }))}
                    onChange={(v) => apply(cmpUpdateAt(picks, i, { n: Number(v) as HvWindow }))}
                  />
                ) : (
                  fieldSeg(d, i)
                )}
                <Seg
                  label={`${d.name} の移動平均`}
                  value={ma}
                  options={MA_OPTIONS.map((o) => ({
                    ...o,
                    ariaDisabled: blocked(
                      i,
                      { ma: o.value === 'none' ? null : o.value },
                      o.value === ma,
                    ),
                  }))}
                  onChange={(v) => apply(cmpUpdateAt(picks, i, { ma: v === 'none' ? null : v }))}
                />
              </div>
              {d.ma && (
                <div class="cmp-set-row period">
                  <Seg
                    label={`${d.name} の期間`}
                    value={String(d.ma.p) as `${CmpMaPeriod}`}
                    options={CMP_MA_PERIODS.map((n) => ({
                      value: String(n) as `${CmpMaPeriod}`,
                      text: String(n),
                      label: `${n} ${d.kind === 'hv' ? '日' : '本'}`,
                      ariaDisabled: blocked(i, { p: n }, n === d.ma?.p),
                    }))}
                    onChange={(v) => apply(cmpUpdateAt(picks, i, { p: Number(v) as CmpMaPeriod }))}
                  />
                </div>
              )}
            </div>
          );
        })}
      </div>
      <div class="cmp-set-add">
        <Chip
          text="銘柄を足す"
          label="銘柄（選んでいる限月の ATM）を足す"
          {...(addReason ? { title: addReason } : {})}
          ariaDisabled={addReason !== null}
          onClick={() => apply(cmpAddOpt(picks, board))}
        />
      </div>
    </Popover>
  );
}

export const CmpSettings = pure(CmpSettingsView);
