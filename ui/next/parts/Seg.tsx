import { Icon, type IconName } from './Icon';

/**
 * セグメント（2〜3 択の排他。docs/ui-redesign.md §5）。role="group" + aria-label、ボタンは aria-pressed。
 * 高さ 26px、折り返さない（入らなければ呼び出し側で ⋯ メニューへ退避）。
 * 選択肢に short（短い字）か icon（記号）があれば、文字を .seg-full、短い字 / 記号を .seg-short に入れる（どちらを見せるかは
 * 呼び出し側の CSS。既定は文字。#436 IV 推移などのツールの行は狭い枠で短い字 / 記号）。読み上げ名は label（全文）
 */

interface SegOptionBase<T extends string> {
  value: T;
  text: string;
  /** ホバーの名前（無ければ、短い字 / 記号を見せる選択肢は label の全文。docs/ui-guidelines.md「全文を aria-label / title に」） */
  title?: string;
  disabled?: boolean;
  /**
   * 押しても何も起きない選択肢（aria-disabled="true"。disabled と違いフォーカスと読み上げを保つ。押したときの onChange は
   * 呼ぶので、呼び出し側が同じ値を返して何もしない = Chip の ariaDisabled と同じ規則。#440 比較の系列の設定）
   */
  ariaDisabled?: boolean;
}

/**
 * Seg の選択肢。短い字（short）・記号（icon）を使うなら label（全文の読み上げ名）を必ず持つ（#436。型で縛る）
 */
export type SegOption<T extends string> = SegOptionBase<T> &
  (
    | {
        /** ボタンの aria-label（文字を短くしたときの全文。#84） */
        label?: string;
        short?: undefined;
        icon?: undefined;
      }
    | {
        label: string;
        /** 狭い枠で見せる短い字（#436） */
        short?: string;
        /** 狭い枠で見せる記号（#436。short より優先） */
        icon?: IconName;
      }
  );

export function Seg<T extends string>(p: {
  label: string;
  /** 選んでいる値（null = どれも選ばない。#319 銘柄の推移を開いている間の市場の Seg） */
  value: T | null;
  onChange: (v: T) => void;
  options: readonly SegOption<T>[];
}) {
  return (
    // biome-ignore lint/a11y/useSemanticElements: fieldset は既定の枠・余白と flex の癖があるので div + role="group"
    <div class="seg" role="group" aria-label={p.label}>
      {p.options.map((o) => (
        <button
          type="button"
          key={o.value}
          aria-pressed={o.value === p.value}
          title={o.title ?? (o.icon || o.short ? o.label : undefined)}
          aria-label={o.label}
          disabled={o.disabled}
          aria-disabled={o.ariaDisabled ? 'true' : undefined}
          onClick={() => {
            if (o.value !== p.value) p.onChange(o.value);
          }}
        >
          {o.icon || o.short ? (
            <>
              <span class="seg-full">{o.text}</span>
              <span class="seg-short">{o.icon ? <Icon name={o.icon} /> : o.short}</span>
            </>
          ) : (
            o.text
          )}
        </button>
      ))}
    </div>
  );
}
