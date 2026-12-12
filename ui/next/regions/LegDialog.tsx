import { useMemo, useState } from 'preact/hooks';
import {
  type Chain,
  type ManualMarket,
  manualFutureContract,
  manualMarketChain,
} from '../../../data';
import type { FutureProduct, Holidays, OptionType, Side } from '../../../model';
import type { Action } from '../../state';
import {
  defaultEvalTimeText,
  defaultForwardText,
  EVAL_TIME_PLACEHOLDER,
  MANUAL_MARKET_APPLY,
  MANUAL_MARKET_NOTE,
  manualAppliedToast,
  optionPreview,
  parseEvalTimeText,
  parseManualMarket,
  sameManualMarket,
} from '../../view/manualMarket';
import { PRODUCT_LABEL } from '../../view/position';
import {
  type FutureFormValues,
  futureForm,
  futureFormDefault,
  futureFormDefaultFor,
  OPTION_FORM_DEFAULT,
  type OptionFormValues,
  optionForm,
} from '../../view/positionsRegion';
import type { ToastInput } from '../../view/toast';
import { Dialog } from '../parts/Dialog';
import { Seg } from '../parts/Seg';
import { focusIfLost } from '../useGlobalKeys';

type Kind = 'future' | 'option';
const KINDS = [
  { value: 'future', text: '先物' },
  { value: 'option', text: 'OP（手入力）' },
] as const;
const FUTURE_PRODUCTS: readonly FutureProduct[] = ['fut_mini', 'fut_large', 'fut_micro'];

interface LegDialogProps {
  onClose: () => void;
  /** 板（state.chain）。null = 板が無い（F・評価時刻の欄を出す。#411） */
  chain: Chain | null;
  /** 板が無いときの市場（state.manualMarket。欄の初期値） */
  manualMarket: ManualMarket | null;
  /** 作業中のタブの足の本数（[F・時刻だけ反映] のトーストの文） */
  legCount: number;
  holidays: Holidays;
  dispatch: (a: Action) => void;
  push: (t: ToastInput) => void;
}

/**
 * 足の追加ダイアログ（docs/ui-redesign.md §3・§4.4・§9 の LegForms。#84）。欄・既定値は旧 LegForms と同じ。
 * [追加]（Enter でも）は ui/view/positionsRegion.ts の futureForm / optionForm で先に組み立てて検証し、通れば dispatch →
 * 閉じる → トースト、外れたら開いたまま中に role="alert"（モーダルの後ろの知らせの行に頼らない）。値は開くたびに既定値。
 * 板が無いとき（#411）は上に [F] [評価時刻] の欄（全部の足で共通）を出し、板の代わりの市場（data/manualMarket.ts）で検証して
 * 市場が変わっていれば setManualMarket を先に dispatch する。[F・時刻だけ反映] は足を入れずに市場だけを変える。
 * OP は追加の前の確認の 1 行（SQ 日・残存日数・逆算した / 入れた IV。ui/view/manualMarket.ts の optionPreview）
 */
export function LegDialog(p: LegDialogProps & { open: boolean }) {
  if (!p.open) return null;
  return <LegDialogBody {...p} />;
}

function LegDialogBody(p: LegDialogProps) {
  const { chain, holidays } = p;
  const noBoard = chain === null;
  // 板が無いときの市場の欄（初期値 = 入れた市場、無ければ F 空欄・評価時刻 = 開いた時の端末の時刻）
  const [fText, setFText] = useState(() => defaultForwardText(p.manualMarket));
  const [tText, setTText] = useState(() => defaultEvalTimeText(p.manualMarket, Date.now()));
  const [kind, setKind] = useState<Kind>('future');
  const [fut, setFut] = useState<FutureFormValues>(() =>
    chain
      ? futureFormDefault(chain)
      : futureFormDefaultFor(
          manualFutureContract(p.manualMarket?.evalTime ?? Date.now(), holidays).id,
        ),
  );
  // 先物の限月を自分で変えたか（変えていなければ評価時刻に合わせて既定の限月を追従させる）
  const [contractTouched, setContractTouched] = useState(false);
  const [opt, setOpt] = useState<OptionFormValues>(OPTION_FORM_DEFAULT);
  const [error, setError] = useState<string | null>(null);
  const futSet = (patch: Partial<FutureFormValues>) => setFut({ ...fut, ...patch });
  const optSet = (patch: Partial<OptionFormValues>) => setOpt({ ...opt, ...patch });
  const val = (e: Event) => (e.currentTarget as HTMLInputElement | HTMLSelectElement).value;
  /** 評価時刻の欄: 読める時刻になったら、限月を自分で変えていなければ既定の限月（板の代わりの先物の限月）に合わせる */
  const onEvalTime = (text: string) => {
    setTText(text);
    if (contractTouched) return;
    const t = parseEvalTimeText(text);
    if (t === null) return;
    const id = manualFutureContract(t, holidays).id;
    setFut((f) => (f.contract === id ? f : { ...f, contract: id }));
  };

  // 評価に使う Chain（板か、欄の市場から作った板の代わり。欄が読めなければ null）
  const evalChain = useMemo(() => {
    if (chain) return chain;
    const m = parseManualMarket(fText, tText);
    return m.ok ? manualMarketChain(m.value, holidays) : null;
  }, [chain, fText, tText, holidays]);
  const preview = useMemo(
    () => (kind === 'option' ? optionPreview(evalChain, holidays, opt, noBoard) : null),
    [kind, evalChain, holidays, opt, noBoard],
  );

  /** 板が無いときの市場の欄を読む（失敗は中にエラー = null） */
  const readMarket = (): ManualMarket | null => {
    const m = parseManualMarket(fText, tText);
    if (!m.ok) {
      setError(m.message);
      return null;
    }
    return m.value;
  };

  const submit = (e: Event) => {
    e.preventDefault();
    let target: Chain;
    let nextMarket: ManualMarket | null = null;
    if (chain) target = chain;
    else {
      const m = readMarket();
      if (!m) return;
      target = manualMarketChain(m, holidays);
      if (!sameManualMarket(p.manualMarket, m)) nextMarket = m;
    }
    const r =
      kind === 'future'
        ? futureForm(target, holidays, fut)
        : optionForm(target, holidays, opt, noBoard);
    if (!r.ok) {
      setError(r.message);
      return;
    }
    // 市場を先に置く（reducer は今の市場で足を作る）
    if (nextMarket) p.dispatch({ type: 'setManualMarket', market: nextMarket });
    p.dispatch(r.action);
    p.onClose();
    // 空の欄の [手入力…] から開いた（開いたボタンが足で消えた）ならフォーカスは入れた足（最後の行）へ（#20 レビュー N3）
    focusIfLost('section.positions li.leg:last-child .leg-main');
    p.push({ kind: 'leg-add', text: r.toast });
  };

  const applyMarket = () => {
    const m = readMarket();
    if (!m) return;
    const changed = !sameManualMarket(p.manualMarket, m);
    if (changed) p.dispatch({ type: 'setManualMarket', market: m });
    p.onClose();
    p.push(manualAppliedToast(p.legCount, changed));
  };

  return (
    <Dialog open title="手入力で足を追加" onClose={p.onClose}>
      <form class="pos-form" onSubmit={submit}>
        {noBoard && (
          <>
            <p class="note">{MANUAL_MARKET_NOTE}</p>
            <div class="fields">
              <label class="fld">
                <span class="lab">F</span>
                <input
                  class="input"
                  name="forward"
                  aria-label="原資産の価格（F・円）"
                  inputMode="decimal"
                  placeholder="円"
                  value={fText}
                  onInput={(e) => setFText(val(e))}
                />
              </label>
              <label class="fld">
                <span class="lab">評価時刻</span>
                <input
                  class="input"
                  name="evalTime"
                  placeholder={EVAL_TIME_PLACEHOLDER}
                  value={tText}
                  onInput={(e) => onEvalTime(val(e))}
                />
              </label>
            </div>
          </>
        )}
        <Seg<Kind>
          label="足の種類"
          value={kind}
          options={KINDS}
          onChange={(k) => {
            setKind(k);
            setError(null);
          }}
        />
        {kind === 'future' ? (
          <div class="fields">
            <label class="fld">
              <span class="lab">商品</span>
              <select
                name="product"
                value={fut.product}
                onChange={(e) => futSet({ product: val(e) as FutureProduct })}
              >
                {FUTURE_PRODUCTS.map((pr) => (
                  <option key={pr} value={pr}>
                    {PRODUCT_LABEL[pr]}
                  </option>
                ))}
              </select>
            </label>
            <label class="fld">
              <span class="lab">限月</span>
              <input
                class="input"
                name="contract"
                value={fut.contract}
                onInput={(e) => {
                  setContractTouched(true);
                  futSet({ contract: val(e) });
                }}
              />
            </label>
            <label class="fld">
              <span class="lab">売買</span>
              <select
                name="side"
                value={fut.side}
                onChange={(e) => futSet({ side: val(e) as Side })}
              >
                <option value="buy">買い</option>
                <option value="sell">売り</option>
              </select>
            </label>
            <label class="fld">
              <span class="lab">枚数</span>
              <input
                class="input"
                name="qty"
                inputMode="numeric"
                value={fut.qty}
                onInput={(e) => futSet({ qty: val(e) })}
              />
            </label>
            <label class="fld">
              <span class="lab">建値</span>
              <input
                class="input"
                name="entry"
                inputMode="decimal"
                placeholder={noBoard ? 'F' : '板の先物'}
                value={fut.entry}
                onInput={(e) => futSet({ entry: val(e) })}
              />
            </label>
          </div>
        ) : (
          <>
            <p class="note">
              板の無い限月は SQ 日を取引カレンダー（optionchan
              の版か同梱の版）から求める。確定の最終日より後の限月は「休業日未確定」。
              {noBoard ? 'F は上で入れた値。' : 'F は板の先物価格で代用。'}IV
              を空欄にすると建値から求める。
            </p>
            <div class="fields">
              <label class="fld">
                <span class="lab">限月</span>
                <input
                  class="input"
                  name="expiry"
                  placeholder="YYYY-MM"
                  value={opt.expiry}
                  onInput={(e) => optSet({ expiry: val(e) })}
                />
              </label>
              <label class="fld">
                <span class="lab">種別</span>
                <select
                  name="type"
                  value={opt.type}
                  onChange={(e) => optSet({ type: val(e) as OptionType })}
                >
                  <option value="put">put</option>
                  <option value="call">call</option>
                </select>
              </label>
              <label class="fld">
                <span class="lab">K</span>
                <input
                  class="input"
                  name="k"
                  inputMode="numeric"
                  value={opt.k}
                  onInput={(e) => optSet({ k: val(e) })}
                />
              </label>
              <label class="fld">
                <span class="lab">売買</span>
                <select
                  name="side"
                  value={opt.side}
                  onChange={(e) => optSet({ side: val(e) as Side })}
                >
                  <option value="sell">売り</option>
                  <option value="buy">買い</option>
                </select>
              </label>
              <label class="fld">
                <span class="lab">枚数</span>
                <input
                  class="input"
                  name="qty"
                  inputMode="numeric"
                  value={opt.qty}
                  onInput={(e) => optSet({ qty: val(e) })}
                />
              </label>
              <label class="fld">
                <span class="lab">建値</span>
                <input
                  class="input"
                  name="entry"
                  inputMode="decimal"
                  value={opt.entry}
                  onInput={(e) => optSet({ entry: val(e) })}
                />
              </label>
              <label class="fld">
                <span class="lab">IV %</span>
                <input
                  class="input"
                  name="iv"
                  inputMode="decimal"
                  placeholder="建値から"
                  value={opt.iv}
                  onInput={(e) => optSet({ iv: val(e) })}
                />
              </label>
            </div>
            {/* 1 打鍵ごとに変わるので読み上げない（aria-live なし。BigReadout と同じ。失敗は [追加] のエラーで知らせる） */}
            <p class={preview?.warn ? 'note preview warn' : 'note preview'}>
              {preview?.text ?? ''}
            </p>
          </>
        )}
        {error !== null && (
          <p class="form-err" role="alert">
            {error}
          </p>
        )}
        <div class="form-acts">
          {noBoard && (
            <button type="button" class="btn" onClick={applyMarket}>
              {MANUAL_MARKET_APPLY}
            </button>
          )}
          <button type="submit" class="btn primary">
            追加
          </button>
        </div>
      </form>
    </Dialog>
  );
}
