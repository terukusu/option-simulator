import { useLayoutEffect, useRef } from 'preact/hooks';
import { pure } from '../../components/pure';
import {
  CMP_FIELD_TEXT,
  CMP_FIELDS,
  CMP_MA_PERIODS,
  type CmpField,
  type CmpMaKind,
  type CmpMaPeriod,
  type CmpPatch,
  type CmpPick,
  type CmpSeriesDef,
  cmpAddSibling,
  cmpBlockIds,
  cmpRemoveAt,
  cmpUpdateAt,
} from '../../view/compare';
import { HV_WINDOWS, type HvWindow } from '../../view/hvSeries';
import { Chip } from '../parts/Chip';
import { Icon } from '../parts/Icon';
import { Popover } from '../parts/Popover';
import { Seg } from '../parts/Seg';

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

/**
 * 比較の系列の設定（#440。docs/ui-redesign.md §4.9）: 系列の行の右端の [系列の設定]（⋯）で開く吹き出し。選んだ系列ごとの
 * 1 ブロック（defs の順）= 色の見本と名前・[もう 1 本]・[外す] / 値（始・高・安・終。HV は日数）と移動平均 / 期間（MA の
 * ときだけ）。変えるとすぐに効く（[適用] は無い）。規則に合わなくなる選択肢・ボタンは aria-disabled（押しても何も起きない =
 * 操作の純関数が同じ参照を返す）。吹き出しは overflow: hidden の祖先に切られないよう常に fit（固定の位置）。
 * ブロックのキーは系列ごとの安定した id（cmpBlockIds）。[外す] の後は押したボタンが消えるので、吹き出しの中の最初のボタンへ
 * フォーカスを移す（吹き出しは開いたまま。Esc でボタンへ戻る）。props が同じなら描き直さない（pure。パン・十字線での
 * CmpHistory の描き直しで、閉じた吹き出しの中身を作り直さない。onPicks は usePrefs の useCallback で安定）
 */
function CmpSettingsView(p: {
  picks: readonly CmpPick[];
  defs: readonly CmpSeriesDef[];
  onPicks: (picks: readonly CmpPick[]) => void;
}) {
  const { picks, defs } = p;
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
          return (
            // biome-ignore lint/a11y/useSemanticElements: fieldset は既定の枠・余白と flex の癖があるので div + role="group"
            <div key={bk} class="cmp-set-blk" role="group" aria-label={d.name}>
              <div class="cmp-set-row head">
                <span class={`k ${d.cls}${d.thin ? ' thin' : ''}`}>{d.name}</span>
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
              <div class="cmp-set-row">
                {d.kind === 'hv' && d.n !== undefined ? (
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
    </Popover>
  );
}

export const CmpSettings = pure(CmpSettingsView);
