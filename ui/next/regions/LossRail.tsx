import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import {
  LOSS_RAIL_LABEL,
  LOSS_RAIL_PAD,
  type LossRailSpec,
  lossRailAria,
  lossRailDisabledText,
  lossRailDoubleTap,
  lossRailIsDrag,
  lossRailKey,
  lossRailLayout,
  lossRailSpec,
  lossRailText,
  lossRailValue,
  lossRailX,
} from '../../view/lossRail';
import type { AmountUnit } from '../../view/metrics';
import { useSize } from '../useSize';

const HEIGHT = 44;

/**
 * 追証マップの許容損失のレール（#400。docs/design.md 13.4）: 左端 = なし、右端 = マップの最悪の損失（と設定の大きい方）。
 * 時間レールと同じ操作（6px 未満で離す = その位置、それ以上 = ドラッグ。押した瞬間は変えない。1 フレーム 1 回）。
 * ドラッグ中は onDraft（部品の外の仮の値 = マップを描き直すだけ）、離したら onCommit（設定に書く）。ダブルクリック /
 * ダブルタップでなし（IV レールの 0 に戻すと同じ）。キーは押すごとに onCommit。touch-action: pan-y（縦のスワイプは
 * パネルのスクロール。ブラウザが取ったら pointercancel = 仮の値を捨てる）。位置は SVG の属性（ui/view/lossRail.ts）
 */
export function LossRail(p: {
  /** 今の設定（円。null = なし） */
  value: number | null;
  /** ドラッグ中の仮の値（0 = なし。無ければ undefined） */
  draft: number | undefined;
  /** マップの最悪の損失（円。マップが無ければ null） */
  worst: number | null;
  unit: AmountUnit;
  onDraft: (v: number | undefined) => void;
  onCommit: (v: number | null) => void;
}) {
  const { value, draft, onDraft, onCommit } = p;
  const { ref, width } = useSize<HTMLDivElement>(300, HEIGHT);
  // 範囲は設定の値から（ドラッグ中の仮の値では変えない = つまみの下で目盛りが動かない）
  const spec = useMemo(() => lossRailSpec(p.worst, value), [p.worst, value]);
  // 押している間は押した時点の範囲で値も描画も求める（作り直しが終わってもつまみが指からずれない。再レビュー R2-1）
  const [held, setHeld] = useState<LossRailSpec | null>(null);
  const view = held ?? spec;
  const cur = draft !== undefined ? draft : (value ?? 0);
  const frame = useRef(0);
  const pending = useRef<number | null>(null);
  /** 押している指・押した位置・動いたか・ダブルタップの 2 回目か・押した時点の範囲（ドラッグ中は範囲を固定。レビュー N-2） */
  const press = useRef<{
    id: number;
    x0: number;
    moved: boolean;
    dbl: boolean;
    spec: LossRailSpec;
  } | null>(null);
  /** タップとして離した時刻と位置（ダブルタップの判定。ドラッグ・cancel で時刻 0） */
  const lastTap = useRef(0);
  const lastTapX = useRef(Number.NaN);
  useEffect(() => () => cancelAnimationFrame(frame.current), []);

  const draftAt = (v: number) => {
    pending.current = v;
    if (frame.current) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      const next = pending.current;
      pending.current = null;
      if (next !== null && press.current) onDraft(next);
    });
  };
  const commit = (v: number) => {
    cancelAnimationFrame(frame.current);
    frame.current = 0;
    pending.current = null;
    onDraft(undefined);
    setHeld(null);
    const next = v > 0 ? v : null;
    if (next !== value) onCommit(next);
  };
  const xOf = (e: PointerEvent) => {
    const el = ref.current;
    return el ? e.clientX - el.getBoundingClientRect().left : 0;
  };

  const kx = lossRailX(cur, width, view);
  const off = lossRailDisabledText(view);
  const text = off !== null && !(cur > 0) ? off : lossRailText(cur, p.unit);
  const maxText = lossRailText(view.max, p.unit);
  const lay = lossRailLayout(kx, text, maxText, width);
  const on = cur > 0;
  return (
    <div
      class={on ? 'lossrail hot' : 'lossrail'}
      ref={ref}
      role="slider"
      tabIndex={0}
      aria-label={LOSS_RAIL_LABEL}
      aria-valuemin={0}
      aria-valuemax={Math.max(view.max, cur)}
      aria-valuenow={cur}
      aria-valuetext={lossRailAria(cur, view)}
      aria-disabled={spec.disabled ? true : undefined}
      onPointerDown={(e) => {
        if (spec.disabled || (e.pointerType === 'mouse' && e.button !== 0)) return;
        // 押したときは値を変えない（縦のスワイプなら pointercancel になる）。ダブルタップかは控えて、離したときに効かせる
        const x0 = xOf(e);
        press.current = {
          id: e.pointerId,
          x0,
          moved: false,
          dbl: lossRailDoubleTap(lastTap.current, e.timeStamp, e.pointerType, lastTapX.current, x0),
          spec,
        };
        setHeld(spec);
        try {
          e.currentTarget.setPointerCapture(e.pointerId);
        } catch {
          // capture できない環境でも操作は続ける
        }
      }}
      onPointerMove={(e) => {
        const pr = press.current;
        if (!pr || pr.id !== e.pointerId) return;
        const x = xOf(e);
        if (!pr.moved && !lossRailIsDrag(pr.x0, x)) return;
        pr.moved = true;
        // ドラッグの間はダブルタップに数えない
        lastTap.current = 0;
        e.preventDefault();
        draftAt(lossRailValue(x, width, pr.spec));
      }}
      onPointerUp={(e) => {
        const pr = press.current;
        if (!pr || pr.id !== e.pointerId) return;
        press.current = null;
        if (pr.moved) {
          lastTap.current = 0;
          commit(lossRailValue(xOf(e), width, pr.spec));
          return;
        }
        // タッチのダブルタップ（タップとして離して 300ms 以内にもう一度タップ）でなし
        if (pr.dbl) {
          lastTap.current = 0;
          commit(0);
          return;
        }
        lastTap.current = e.timeStamp;
        lastTapX.current = xOf(e);
        commit(lossRailValue(xOf(e), width, pr.spec));
      }}
      onPointerCancel={() => {
        lastTap.current = 0;
        setHeld(null);
        if (!press.current) return;
        press.current = null;
        cancelAnimationFrame(frame.current);
        frame.current = 0;
        pending.current = null;
        onDraft(undefined);
      }}
      onDblClick={(e) => {
        if (spec.disabled) return;
        e.preventDefault();
        commit(0);
      }}
      onKeyDown={(e) => {
        const next = lossRailKey(spec, cur, e.key, e.shiftKey);
        if (next === null) return;
        e.preventDefault();
        commit(next);
      }}
    >
      <svg width={width} height={HEIGHT} aria-hidden="true">
        <rect
          class="track"
          x={LOSS_RAIL_PAD}
          y={10}
          width={Math.max(width - 2 * LOSS_RAIL_PAD, 0)}
          height={6}
          rx={3}
        />
        {on && (
          <rect
            class="fillbar"
            x={LOSS_RAIL_PAD}
            y={10}
            width={Math.max(kx - LOSS_RAIL_PAD, 0)}
            height={6}
            rx={3}
          />
        )}
        {!spec.disabled && lay.showMax && (
          <text class="mtxt end" x={width} y={36}>
            {maxText}
          </text>
        )}
        {!spec.disabled && <circle class="knob" cx={kx} cy={13} r={9} />}
        <g class="cur">
          <rect x={lay.bubble.x0} y={29} width={lay.bubble.x1 - lay.bubble.x0} height={14} rx={4} />
          <text x={lay.bubble.x} y={36}>
            {text}
          </text>
        </g>
      </svg>
    </div>
  );
}
