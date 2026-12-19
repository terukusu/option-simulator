import type { ComponentChildren } from 'preact';
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'preact/hooks';
import { replayEventOf, replayPath } from '../../data/replay';
import { sourceMismatches } from '../../data/sourceMismatch';
import { defaultName } from '../book';
import { loadIvStatsData } from '../components/ivStatsData';
import { loadTechnicalsData } from '../components/technicalsData';
import type { AiStatusView } from '../components/useAiChat';
import {
  type Boot,
  DEV_FIXTURES,
  type OverwriteSnap,
  useAppController,
} from '../components/useAppController';
import { useAtmMoves } from '../components/useAtmMoves';
import { useCompareHistory } from '../components/useCompareHistory';
import { useHoldMap } from '../components/useHoldMap';
import { useFutureBars, useIvHistory } from '../components/useIvHistory';
import { useMediaQuery } from '../components/useMediaQuery';
import { useOptionBars } from '../components/useOptionBars';
import { useReplay } from '../components/useReplay';
import { API_LABEL, loaderNote } from '../load';
import { MAX_PINS, pinAddError } from '../pins';
import type { PrefsRead } from '../prefs';
import { shareSupported } from '../share';
import { type Action, activeHeld, legAtStrike, MAX_TABS, restoreTabAction } from '../state';
import { aiCheckRun, CHECK_NO_LEGS_TEXT } from '../view/aiChecks';
import { aiEnvFromState } from '../view/aiContext';
import { aiEvalSource } from '../view/aiEvalCase';
import type { AiPreset } from '../view/aiPresets';
import {
  NEW_TAB_UNDO_TEXT,
  newTabFullText,
  newTabPlan,
  newTabUndoActions,
  PROPOSAL_APPLY_ERROR,
  proposalApply,
  proposeApplyTarget,
} from '../view/aiPropose';
import { BOARD_PICK_LAYER, OPT_CHART_LAYER } from '../view/backStack';
import { marketAddPlan, marketAddToast } from '../view/boardPanel';
import { closedTabText, restoreTabError, type ShareResult, shareResultView } from '../view/boxTabs';
import { CMP_DEFAULT_PICKS, cmpHvWindows, cmpNeeds } from '../view/compare';
import { cmpOptBoard } from '../view/compareOpt';
import { fmtNum } from '../view/format';
import { futNowValue } from '../view/futHistory';
import { keptBoardNote } from '../view/header';
import { otherHeldCount } from '../view/holdings';
import { type HvDay, type HvWindow, hvDaily, hvProvisionalInput } from '../view/hvSeries';
import { type IndKind, toggleInd } from '../view/indicators';
import { ivNowValue, ivSourceNote } from '../view/ivHistory';
import { editableTarget, palettePanelActions, pickEscape } from '../view/keys';
import { LAND_QUERY, PC_QUERY, PHONE_QUERY } from '../view/layout';
import { manualAssumptions } from '../view/manualMarket';
import { allowedLossOf } from '../view/margin';
import { marketPill, type PillSourcesInput } from '../view/marketPill';
import {
  LOAD_FAILED_KIND,
  legErrorToast,
  loadFailedToast,
  noticeRoute,
  warnTagsModel,
} from '../view/notices';
import { type OptTarget, optKey } from '../view/optHistory';
import { type PaletteRun, paletteAtmK, paletteItems } from '../view/palette';
import { shareReplaceConfirmText } from '../view/persistNote';
import { csvEntryBlocked, importEntryBlocked } from '../view/positionImport';
import { clearUndo, REBASE_COPY_UNDO_TEXT, rebasePlan } from '../view/positionsRegion';
import type { DXUnit } from '../view/scenario';
import { presetRevealAction } from '../view/scenarioRegion';
import {
  aiVisible,
  type ChartMode,
  chartMode,
  cmpVisible,
  futVisible,
  holdMapActive,
  initialShell,
  ivVisible,
  layoutTier,
  leftView,
  metricsVisible,
  optVisible,
  replayActive,
  type ShellAction,
  shellReduce,
  smileView,
} from '../view/shell';
import { browserSources, jsccAsOf, sourceRows } from '../view/sources';
import { overwrittenText, restoreEntryFailText } from '../view/topMenu';
import { BookDialog } from './BookDialog';
import { initBackHistory, topLayerId, useBackLayer } from './backStack';
import { HoldingsDialog } from './HoldingsDialog';
import type { MarketAdd, OpenOptChart } from './market/BoardMonth';
import { CmpHistory } from './market/CmpHistory';
import { FutHistory } from './market/FutHistory';
import { IvHistory } from './market/IvHistory';
import { OptHistory } from './market/OptHistory';
import { PanelHead } from './PanelHead';
import { useAiAskHandler } from './parts/aiAsk';
import { claimEscape, closeOverlay, escapeClaimed } from './parts/overlay';
import { Palette } from './parts/Palette';
import { TermCard } from './parts/TermCard';
import { ToastSlot, useToastHost, useToasts } from './parts/Toast';
import { openTerm } from './parts/termCard';
import {
  type AiApply,
  type AiCheckApply,
  AiPanel,
  type AiPanelApi,
  type AiProposeApply,
} from './regions/AiChat';
import { Board } from './regions/Board';
import type { HoldBundle } from './regions/HoldMap';
import { Metrics } from './regions/Metrics';
import { PositionImportDialog } from './regions/PositionImportDialog';
import { Positions } from './regions/Positions';
import type { ReplayBundle } from './regions/Replay';
import { Scenario, scenarioInputOf } from './regions/Scenario';
import { ShapeDialog, type ShapeOpen } from './regions/ShapeDialog';
import { Smile } from './regions/Smile';
import { Stage } from './regions/Stage';
import { SettingsDialog } from './SettingsDialog';
import { Shell } from './Shell';
import { TopBar } from './TopBar';
import { ShareConfirm } from './top/ShareConfirm';
import { ShareUrlDialog } from './top/ShareUrlDialog';
import {
  focusElementLater,
  focusPanelLater,
  type GlobalKeysCtx,
  runGlobalKey,
  useGlobalKeys,
} from './useGlobalKeys';
import { usePrefs } from './usePrefs';
import { useTheme } from './useTheme';

/**
 * 画面のルート（docs/ui-redesign.md §2・§10.1。#91 から唯一の画面）。作業の状態・保存・共有は旧画面と同じだった
 * useAppController（キー・形式を変えない）、見た目の状態（パネル・シート・市場）はここのローカル（保存しない）。
 * #81 の器（トップバー・見出し行・ドック）に、#82 で舞台（regions/Stage.tsx）を入れた。
 * 舞台で選んだ足（selectedLeg）はここのローカル（保存しない）。行使価格の変更はトーストの [元に戻す] で戻せる。
 * #83 でシナリオ（regions/Scenario.tsx）を入れた。ΔX の単位はここのローカル（保存しない。#87 の設定も同じ値を触る）。
 * #84 でポジション（regions/Positions.tsx。key = 作業中のタブ）を入れた。タブが変わったら [元に戻す] 付きのトーストを閉じる。
 * #86 で指標 · テール（regions/Metrics.tsx。c.metrics と state.feePerLot だけを渡す = pure が効く）を入れた。
 * #85 で板・スマイル（regions/Board.tsx・Smile.tsx。state の値を個別に渡す = pure が効く）を入れた。板・スマイルから
 * 足を入れたら [元に戻す]（removeLeg）付きのトーストを出し、入れた足を選ぶ（市場のパネルは開いたまま）。
 * #87 (A) で知らせの行をやめ、知らせをトースト / トップバーの警告のタグ / 共有を開く確認のダイアログ / 市場ピルへ
 * 振り分けた（ui/view/notices.ts）。トーストへ振り分けた知らせは push してから c.closeNote で消す（
 * c.notes に残るのは警告のタグのものだけ）。
 * #87 (B) でトップバーに BOX タブを入れた。タブを閉じるのは即実行 + [元に戻す]（keep 付きのトースト。閉じる前の写しを
 * restoreTabAction で控え、押した時点のタブで restoreTabError を先に判定して restoreTab を 1 回 dispatch）。
 * URL をコピーの結果はトースト、クリップボードに書けなければ「共有の URL」のダイアログ（shareResultView）。
 * #87 (C) で ⋯ に保存一覧・設定・書き出し / 読み込み…・全クリアを入れた。保存一覧の [上書き] は即実行 + [元に戻す]
 * （keep 付きのトースト。上書きの直前と書いた項目を控え、restoreEntry で書いたままのときだけ戻す）。保存一覧を
 * 開いている間はトーストをそのダイアログの中に描く（モーダルの外は押せない）。全クリアはポジションの ⋯ と同じ処理。
 * #89 段 A で全体のキー（1〜5・G・T。useGlobalKeys）を入れた。
 * #89 段 B でコマンドパレット（Ctrl / ⌘ + K。parts/Palette.tsx）を入れた。行（ui/view/palette.ts）は開いている間だけ
 * 作り、実行の記述を runPalette が dispatch / send / 既存のコールバックへ振り分ける（新しい state の action は無い）。
 * #79 段 B で IV 推移（market/IvHistory.tsx）を入れた。読み込みの状態は常駐の useIvHistory（パネルを閉じても残る・
 * 保存しない）。見えたら（ivVisible）初めての 1 回だけ右端を読む。データ元が API のときは /api/atm_iv、dev の合成の板・
 * ファイルのときは dev だけ /fixtures/atm_iv（本番のビルドは常に /api/atm_iv）。トップバーの [最新] では読み直さない。
 * 段 C で左右の追加読み込み（useIvHistory）・「今」の 1 点（ivNowValue）・シナリオの水準（state.scenario と舞台の X₀）を足した。
 * #190 で先物推移（market/FutHistory.tsx）を入れた。読み込みは常駐の useFutureBars（IV 推移と同じ規則・別の状態）で、
 * 口は /api/future_bars（dev の合成の板・ファイルは dev だけ /fixtures/future_bars）。IV 推移 ⇄ 先物の切替（市場の Seg）
 * では、離れる側の足と見ていた時間の範囲を入る側に渡す（shellSend）。
 * #152 で指標 · テールに追証マップ（regions/HoldMap.tsx）を入れた。開閉は ShellState.holdMap（保存しない）、過去の点は
 * 常駐の useAtmMoves（指標のパネルが見えたら 1 回だけ /api/atm_daily を先読み。#176）、マスの計算は useHoldMap（止まってから列ごと）。
 * #135 で AI のチャット（regions/AiChat.tsx の AiPanel。会話の状態は AiPanel の中の useAiChat）を入れた。ツールの環境は
 * 送るときに今の state と端末の証拠金の設定から作る（aiEnvFromState）。口は API のときは /api/ai、dev の合成の板は
 * dev だけ /fixtures/ai（偽の SSE）。PC は左の列（市場）の入れ替え（#280。ShellState.left・トップバーの [AI]・キー 6）。
 * #136 で数字・パネルの [AI に聞く]（parts/AskAi.tsx → parts/aiAsk.ts の口 → AI のパネルを開いて AiPanelApi.ask）。
 */
const NO_IND_KINDS: readonly IndKind[] = [];

export function NextApp({ boot, prefs }: { boot: Boot; prefs: PrefsRead }) {
  // 端末の設定（テーマ・証拠金。#131）は useAppController より先に（証拠金の項目を渡す）
  const userPrefs = usePrefs(prefs, boot.storage);
  const c = useAppController(boot, userPrefs.prefs.margin);
  const { state, dispatch } = c;
  const theme = useTheme(userPrefs.prefs.theme, userPrefs.setTheme);
  const tier = layoutTier(useMediaQuery(PHONE_QUERY), useMediaQuery(PC_QUERY));
  // スマホの横向き（#348）: 段は phone のまま。つまみの向きだけ（配置は CSS の @media）
  const land = useMediaQuery(LAND_QUERY);
  // 足 0 本で開いたらドックの既定は板（#275）
  const [shell, send] = useReducer(shellReduce, c.curLegs.length, initialShell);
  const ivEndpoint =
    import.meta.env.DEV && state.sourceLabel !== API_LABEL ? '/fixtures/atm_iv' : '/api/atm_iv';
  const iv = useIvHistory(ivVisible(shell, tier), ivEndpoint);
  const futEndpoint =
    import.meta.env.DEV && state.sourceLabel !== API_LABEL
      ? '/fixtures/future_bars'
      : '/api/future_bars';
  const fut = useFutureBars(futVisible(shell, tier), futEndpoint);
  // 比較（#439）: IV 推移・先物推移と別の状態で、選んだ系列が要る口だけを見えている間に読む（足・表示範囲を共有しない）
  const cmpShown = cmpVisible(shell, tier);
  const cmpPicks = userPrefs.prefs.compare ?? CMP_DEFAULT_PICKS;
  const cmpNeed = useMemo(() => cmpNeeds(cmpPicks), [cmpPicks]);
  // 銘柄の推移（#319）: 開いた銘柄 × 足ごとに見えたら 1 回だけ読む（dev の合成の板・ファイルは dev だけ /fixtures/option_bars）
  const optEndpoint =
    import.meta.env.DEV && state.sourceLabel !== API_LABEL
      ? '/fixtures/option_bars'
      : '/api/option_bars';
  // 比較の銘柄（#441）の確定前の判定の時刻（UNIX 秒）: 本番は今の時刻。dev の合成の応答のときだけ板の時刻（合成の足は板の
  // 「今」で止まるので、実の時刻では右端の確定前を見られない。条件は optEndpoint と同じ = 本番のビルドでは効かない）
  const cmpClockRef = useRef<number | null>(null);
  cmpClockRef.current =
    import.meta.env.DEV && state.sourceLabel !== API_LABEL && state.chain
      ? state.chain.snapshotAt / 1000
      : null;
  const cmpClock = useCallback(() => cmpClockRef.current ?? Date.now() / 1000, []);
  const cmp = useCompareHistory({
    active: cmpShown,
    picks: cmpPicks,
    ivEndpoint,
    futEndpoint,
    optEndpoint,
    clock: cmpClock,
  });
  const optCtl = useOptionBars(shell.opt ?? null, optVisible(shell, tier), optEndpoint);
  // 先物推移の指標の段（#200。既定はすべて隠す。保存しない = ローソク / 線と同じ）
  const [indKinds, setIndKinds] = useState<readonly IndKind[]>(NO_IND_KINDS);
  const onIndToggle = useCallback((k: IndKind) => setIndKinds((s) => toggleInd(s, k)), []);
  // 先物推移の EMA の 3 本（#206）: 既定は出す（線は高さを使わない）。段の切替と同じく保存しない
  const [showEma, setShowEma] = useState(true);
  const onEmaToggle = useCallback(() => setShowEma((v) => !v), []);
  // IV 推移 ⇄ 先物の切替で足と見ていた時間の範囲を保つ（離れる側に読んだ足があるときだけ渡す）
  const shellRef = useRef(shell);
  shellRef.current = shell;
  const histRef = useRef({ iv, fut });
  histRef.current = { iv, fut };
  const shellSend = useCallback(
    (a: ShellAction) => {
      if (a.type === 'market') {
        const from = smileView(shellRef.current, tier);
        const to = smileView({ ...shellRef.current, market: a.market }, tier);
        const { iv: ivCtl, fut: futCtl } = histRef.current;
        const pair =
          from === 'iv' && to === 'fut'
            ? ([ivCtl, futCtl] as const)
            : from === 'fut' && to === 'iv'
              ? ([futCtl, ivCtl] as const)
              : null;
        if (pair) {
          const snap = pair[0].snapshot();
          if (snap.keep) pair[1].adopt(snap.tf, snap.keep);
        }
      }
      send(a);
    },
    [tier],
  );
  // IV 推移の「今」の 1 点（#79 段 C）: 今の板の生の気配から optionchan と同じ定義の iv30（板・カレンダーが変わったときだけ）
  const boardJson = state.chain?.json ?? null;
  const { nonTradingDays } = state.calendar;
  const ivNow = useMemo(
    () => (boardJson ? ivNowValue(boardJson, nonTradingDays) : null),
    [boardJson, nonTradingDays],
  );
  // 先物推移の「今」の 1 点（#190）: 今の板の先物の値と、スナップショットの時刻から求めた限月
  const sqHolidays = state.calendar.holidays;
  const futNow = useMemo(
    () => (boardJson ? futNowValue(boardJson, sqHolidays, nonTradingDays) : null),
    [boardJson, sqHolidays, nonTradingDays],
  );
  // 追証マップ（#152）: 指標のパネルが見えている間は閉じていても計算する（#274。見出しに結論 = 過去 N 回中 M 回が
  // 追証の側を出す）。過去の値（/api/atm_daily）は指標のパネルが初めて見えたときに 1 回先読みする（#176）。
  // dev の合成の板・ファイルでは dev だけ /fixtures/atm_daily（本番のビルドは常に /api/atm_daily）
  const holdOpen = shell.holdMap ?? false;
  const metricsShown = metricsVisible(shell, tier);
  const { holdMapInput } = c;
  const dailyEndpoint =
    import.meta.env.DEV && state.sourceLabel !== API_LABEL
      ? '/fixtures/atm_daily'
      : '/api/atm_daily';
  // 比較の HV（#439）も同じ日次を共有する（比較が見えていて HV を選んでいる間に 1 回）
  const atmMoves = useAtmMoves(
    (metricsShown && holdMapInput !== null) || (cmpShown && cmpNeed.daily),
    dailyEndpoint,
    nonTradingDays,
  );
  // 比較の HV の日次（#439。比較が見えている間だけ計算する）: AI の iv_stats と同じ休業日の集合（calendar.holidays）。確定前の日の仮の値は今の板の合成先物
  // （板が無い・清算値の板は出さない。snapshotAt はミリ秒 → 秒）
  // HV は選んだ N ごと（#440。同じ種類を設定違いで 2 本 = HV20 と HV60 など）。memo の依存は N の並びの文字列
  const cmpHvKey = cmpHvWindows(cmpPicks).join(',');
  const cmpChain = state.chain;
  const cmpProv = useMemo(
    () =>
      cmpChain && cmpChain.reason !== 'settlement'
        ? hvProvisionalInput(Math.floor(cmpChain.snapshotAt / 1000), cmpChain.months)
        : null,
    [cmpChain],
  );
  const cmpDaily = atmMoves.daily;
  const cmpHv = useMemo(() => {
    if (!cmpShown || !cmpDaily || cmpHvKey === '') return null;
    const out = new Map<HvWindow, readonly HvDay[]>();
    for (const n of cmpHvKey.split(',').map(Number) as HvWindow[])
      out.set(n, hvDaily(cmpDaily.days, sqHolidays, n, cmpProv));
    return out;
  }, [cmpShown, cmpDaily, cmpHvKey, sqHolidays, cmpProv]);
  const holdCtl = useHoldMap(holdMapInput, atmMoves.moves, holdMapActive(shell, tier));
  const onHoldToggle = useCallback(() => send({ type: 'holdMap', open: !holdOpen }), [holdOpen]);
  const holdX0 = c.positions?.ctx.x0 ?? Number.NaN;
  const holdDXRatio = holdX0 > 0 ? state.scenario.dX / holdX0 : 0;
  const holdNoLegs = c.curLegs.length === 0;
  const holdNoCapital = (c.marginView?.capital ?? null) === null;
  const holdDays = c.metrics.days;
  const holdAllowedLoss = allowedLossOf(userPrefs.prefs.margin);
  // 許容損失のレール（#400）: 値は設定そのもの（allowed_loss_yen。null = 未設定）
  const { setMargin } = userPrefs;
  const onHoldAllowedLoss = useCallback(
    (v: number | null) => setMargin({ allowedLossYen: v }),
    [setMargin],
  );
  const hold = useMemo<HoldBundle>(
    () => ({
      open: holdOpen,
      onToggle: onHoldToggle,
      noLegs: holdNoLegs,
      noCapital: holdNoCapital,
      map: holdCtl,
      moves: atmMoves,
      dXRatio: holdDXRatio,
      days: holdDays,
      allowedLoss: holdAllowedLoss,
      onAllowedLoss: onHoldAllowedLoss,
    }),
    [
      holdOpen,
      onHoldToggle,
      holdNoLegs,
      holdNoCapital,
      holdCtl,
      atmMoves,
      holdDXRatio,
      holdDays,
      holdAllowedLoss,
      onHoldAllowedLoss,
    ],
  );
  // 過去の急落の再生（#307）: 道筋は読めた日次の値（追証マップと同じ 1 回の読み込み）・選んだ出来事・nonTradingDays から。
  // 日ごとの計算は折りたたみが開いていて指標のパネルが見えている間だけ（useReplay）。開閉と出来事は ShellState（保存しない）
  const replayOpen = shell.replay ?? false;
  const replayEv = replayEventOf(shell.replayEvent);
  const dailyData = atmMoves.daily;
  const replayBuild = useMemo(
    () => (dailyData ? replayPath(dailyData.days, replayEv, nonTradingDays) : null),
    [dailyData, replayEv, nonTradingDays],
  );
  const replayOkPath = replayBuild?.status === 'ok' ? replayBuild : null;
  const replayCtl = useReplay(c.replayInput, replayOkPath, replayActive(shell, tier));
  const onReplayToggle = useCallback(
    () => send({ type: 'replay', open: !replayOpen }),
    [replayOpen],
  );
  const onReplayEvent = useCallback((id: string) => send({ type: 'replayEvent', id }), []);
  const replayIvNow = ivNow?.iv ?? null;
  const replay = useMemo<ReplayBundle>(
    () => ({
      open: replayOpen,
      onToggle: onReplayToggle,
      noLegs: holdNoLegs,
      noCapital: holdNoCapital,
      load: atmMoves,
      event: replayEv,
      onEvent: onReplayEvent,
      build: replayBuild,
      ctl: replayCtl,
      allowedLoss: holdAllowedLoss,
      ivNow: replayIvNow,
    }),
    [
      replayOpen,
      onReplayToggle,
      holdNoLegs,
      holdNoCapital,
      atmMoves,
      replayEv,
      onReplayEvent,
      replayBuild,
      replayCtl,
      holdAllowedLoss,
      replayIvNow,
    ],
  );
  // 全体のキー 1〜5・G・T・Ctrl / ⌘ + K（#89。パレットの行の実行も同じ ctx）
  const [paletteOpen, setPaletteOpen] = useState(false);
  const onPalette = useCallback(() => setPaletteOpen(true), []);
  const closePalette = useCallback(() => setPaletteOpen(false), []);
  const keyCtx: GlobalKeysCtx = {
    tier,
    shell,
    send,
    resolvedTheme: theme.resolved,
    chooseTheme: theme.choose,
    onPalette,
  };
  useGlobalKeys(keyCtx);
  // 戻る（スマホの戻るジェスチャー・ブラウザの戻る）で開いているものを 1 つ閉じる（#320。./backStack.ts）
  useEffect(() => initBackHistory(), []);
  // 板から追加（#325）: 始めるのは見出し・空の欄の [＋ 板から追加] とパレット。フォーカスは板の枠へ（押したボタンが
  // 隠れて body に落ちない。PC はキー 1 と同じ）
  const onPickBoard = useCallback(() => {
    send({ type: 'pick', tier });
    focusPanelLater('board');
  }, [tier]);
  // 帯が出ている間は戻るの層 1 段（板の K の吹き出し・説明カードはこの上に積む）。戻る / Esc = 帯を消してポジションへ
  const pickBack = useCallback(() => {
    send({ type: 'pickBack' });
    focusPanelLater('positions');
  }, []);
  const picking = shell.pick === true;
  useBackLayer(BOARD_PICK_LAYER, picking, pickBack);
  // Esc は capture で受ける: 吹き出し（バブルの listener）が先に閉じて一番上が帯に変わった同じ Esc で帯まで消さない
  useEffect(() => {
    if (!picking) return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target instanceof Element ? e.target : null;
      const summary = {
        key: e.key,
        isComposing: e.isComposing,
        keyCode: e.keyCode,
        defaultPrevented: e.defaultPrevented,
        // 入力欄（Stepper の数値・トップバーの欄など）の Esc は編集の取りやめ（useGlobalKeys と同じ判定）
        editable: editableTarget(
          t === null
            ? null
            : {
                tagName: t.tagName,
                isContentEditable: t instanceof HTMLElement && t.isContentEditable,
              },
        ),
        // タブのつかみの取りやめ（BoxTabs は window の capture で先に受けて claimEscape する）
        claimed: escapeClaimed(e),
      };
      if (!pickEscape(summary, topLayerId())) return;
      claimEscape(e);
      e.preventDefault();
      pickBack();
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [picking, pickBack]);
  // 銘柄の推移（#319）: 開く = 板の K のポップオーバー・足の詳細の [推移]。閉じる（× / Esc / 戻る）と開く前の見え方に
  // 戻し、フォーカスを開いたボタンへ戻す（ボタンが無くなっていればそのパネルの枠）
  const optFrom = useRef<HTMLElement | null>(null);
  const onOptOpen = useCallback(
    (target: OptTarget, from: HTMLElement | null) => {
      optFrom.current = from;
      send({ type: 'opt', target, tier });
      focusPanelLater('smile');
    },
    [tier],
  );
  const onBoardOpt = useCallback<OpenOptChart>(
    (month, ltd, k, type, from) => onOptOpen({ month, ltd, k, type }, from),
    [onOptOpen],
  );
  const optClose = useCallback(() => {
    send({ type: 'optClose' });
    const from = optFrom.current;
    optFrom.current = null;
    focusElementLater(from);
  }, []);
  const optOpen = shell.opt !== undefined;
  // Seg・ドック・AI の列などで外れた（optClose を通らない = 押した先を優先してフォーカスは動かさない）ときも控えを捨てる
  useEffect(() => {
    if (!optOpen) optFrom.current = null;
  }, [optOpen]);
  useBackLayer(OPT_CHART_LAYER, optOpen, optClose);
  useEffect(() => {
    if (!optOpen) return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target instanceof Element ? e.target : null;
      const summary = {
        key: e.key,
        isComposing: e.isComposing,
        keyCode: e.keyCode,
        defaultPrevented: e.defaultPrevented,
        editable: editableTarget(
          t === null
            ? null
            : {
                tagName: t.tagName,
                isContentEditable: t instanceof HTMLElement && t.isContentEditable,
              },
        ),
        claimed: escapeClaimed(e),
      };
      if (!pickEscape(summary, topLayerId(), OPT_CHART_LAYER)) return;
      claimEscape(e);
      e.preventDefault();
      optClose();
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [optOpen, optClose]);
  // PC は帯を出さない（幅が PC に変わったら帯だけ消す。層も閉じる）
  useEffect(() => {
    if (tier === 'pc' && picking) send({ type: 'pickEnd' });
  }, [tier, picking]);
  const { pendingShare } = c;
  const toasts = useToasts();
  const [picked, setPicked] = useState<number | null>(null);
  const [dXUnit, setDXUnit] = useState<DXUnit>('pct');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [bookFocusName, setBookFocusName] = useState(false);
  // 形の一覧（#20。ポジションの ⋯・空の欄・パレット）。開いている間の入力は ShapeDialog のローカル（保存しない）
  const [shapes, setShapes] = useState<ShapeOpen | null>(null);
  const onShapes = useCallback(() => setShapes({ shape: null }), []);
  const closeShapes = useCallback(() => setShapes(null), []);
  // 画像から建玉を読み取る（#318。パレット・保有ポジションの一覧（⋯ の保有ポジション…））。画像・結果はダイアログの
  // メモリだけ（閉じたら捨てる）
  // 約定明細の CSV から建玉を作る（#403）も同じダイアログ（mode = csv。CSV はダイアログのメモリだけ・送らない）
  const [importMode, setImportMode] = useState<'image' | 'csv' | null>(null);
  const closeImport = useCallback(() => setImportMode(null), []);
  // 保有ポジションの一覧から: 一覧を閉じて開く（ダイアログを重ねない）
  const { closeHoldings } = c;
  const onHoldingsImport = useCallback(() => {
    closeHoldings();
    setImportMode('image');
  }, [closeHoldings]);
  const onHoldingsImportCsv = useCallback(() => {
    closeHoldings();
    setImportMode('csv');
  }, [closeHoldings]);
  // 足が消えたら選択を外す
  const selectedLeg = picked !== null && c.curLegs.some((l) => l.id === picked) ? picked : null;
  const onChart = useCallback((chart: ChartMode) => send({ type: 'chart', chart }), []);
  const onSmileEff = useCallback((on: boolean) => send({ type: 'smileEff', on }), []);
  const onPickLeg = useCallback(
    (id: number) => {
      setPicked(id);
      send({ type: 'open', panel: 'positions', tier });
    },
    [tier],
  );
  const { push, dropUndo, drop } = toasts;
  // 閉じたタブの [元に戻す] は押した時点の state で判定する（トーストの undo は push した時点のクロージャ）
  const stateRef = useRef(state);
  stateRef.current = state;
  const getState = useCallback(() => stateRef.current, []);
  // ---- AI（#135）。ツールの環境は送るときに今の state・証拠金の設定から作る（参照の変わらない関数）
  const marginRef = useRef(userPrefs.prefs.margin);
  marginRef.current = userPrefs.prefs.margin;
  // AI に渡す自分の前提（#156）も送るときの端末の設定を読む（文脈の profile）
  const profileRef = useRef(userPrefs.prefs.aiProfile);
  profileRef.current = userPrefs.prefs.aiProfile;
  // ほかの保有の数（#302。文脈の position.other_held）は送るときの state と保存一覧の読みから数える（評価しない）
  const bookReadRef = useRef(c.bookRead);
  bookReadRef.current = c.bookRead;
  // 今の必要証拠金の JSCC の入力（#382。margin_summary の now が指標と同じ値になるように）
  const jsccRef = useRef(c.jscc);
  jsccRef.current = c.jscc;
  // 当て直しの r・g（#387。margin_summary の point・tail_table・追証の線が指標と同じ値になるように）
  const jsccFactorsRef = useRef(c.jsccFactors);
  jsccFactorsRef.current = c.jsccFactors;
  const aiEnv = useCallback(
    () =>
      aiEnvFromState(
        stateRef.current,
        marginRef.current,
        profileRef.current,
        otherHeldCount(stateRef.current, bookReadRef.current),
        jsccRef.current,
        jsccFactorsRef.current,
      ),
    [],
  );
  // 評価に残す（#159）: 押した時点の state・証拠金の設定・前提から文脈の作り直しの材料を作る（ダウンロードだけ）
  const aiEvalSrc = useCallback(
    () =>
      aiEvalSource(
        stateRef.current,
        marginRef.current,
        profileRef.current,
        Date.now(),
        otherHeldCount(stateRef.current, bookReadRef.current),
      ),
    [],
  );
  // technicals のツール（#200）: 先物推移と同じ口から日足・1 時間足を読む（呼ばれたときだけ・10 分覚える）
  // 期間（#205）は送るときの端末の設定 = 先物推移の段と同じ値をデータに載せる（中継のスキーマは変えない）
  const techRef = useRef(userPrefs.technicals);
  techRef.current = userPrefs.technicals;
  const aiTech = useCallback(
    () => loadTechnicalsData(futEndpoint).then((d) => ({ ...d, params: techRef.current })),
    [futEndpoint],
  );
  // iv_stats のツール（#138・#158）: 追証マップの日次の値と IV 推移の右端と同じ口から読む（呼ばれたときだけ・10 分覚える）
  const aiIvStats = useCallback(
    () => loadIvStatsData(dailyEndpoint, ivEndpoint),
    [dailyEndpoint, ivEndpoint],
  );
  const aiApi = useRef<AiPanelApi | null>(null);
  const aiBase =
    import.meta.env.DEV && state.sourceLabel !== API_LABEL ? '/fixtures/ai' : '/api/ai';
  // シナリオを変えて [元に戻す] つきの知らせ（[シナリオに適用]・返答のチップ（#278）で共通。戻すのは押す前のシナリオ）
  const applyScenarioUndo = useCallback(
    (action: Action, text: string) => {
      const before = stateRef.current.scenario;
      dispatch(action);
      push({
        kind: 'ai-apply',
        text,
        undo: () =>
          dispatch({
            type: 'setScenario',
            patch: {
              days: before.days,
              dX: before.dX,
              dSigma: before.dSigma,
              skew: before.skew,
              ivShift: before.ivShift,
            },
          }),
      });
    },
    [dispatch, push],
  );
  const onAiApply = useCallback(
    (sc: AiApply) =>
      applyScenarioUndo(
        {
          type: 'setScenario',
          patch: {
            days: sc.days,
            dX: sc.dX,
            dSigma: sc.dSigma,
            skew: sc.skew,
            ivShift: 'absolute',
          },
        },
        'AI が計算したシナリオを入れた',
      ),
    [applyScenarioUndo],
  );
  // 提案のカード（#139）: 押した時点の state で作り直し、今のタブは足を丸ごと置き換え（[元に戻す] は前の足へ）、
  // 新しいタブは足して切り替える（[元に戻す] は足したタブを閉じる。タブの切り替えで閉じない keep のトースト）
  const onAiPropose = useCallback<AiProposeApply>(
    (input, result) => {
      const st = stateRef.current;
      const r = proposalApply(aiEnvFromState(st, marginRef.current), input, result);
      if ('error' in r) {
        push({ kind: 'ai-propose', text: PROPOSAL_APPLY_ERROR[r.error], note: 'info' });
        return;
      }
      // 保有のタブ（#301）: 今のタブ向けの提案も新しいタブ（検討中）に入れる（保有のタブの足は変えない）
      const held = activeHeld(st);
      if (proposeApplyTarget(r.target, held) === 'current') {
        const before = st.legs;
        const tab = st.activeTab;
        dispatch({ type: 'replaceLegs', legs: r.legs, expect: before, tab });
        push({
          kind: 'ai-propose',
          text: `AI の提案を今のタブに入れた（足 ${r.legs.length} 本）`,
          undo: () => dispatch({ type: 'replaceLegs', legs: before, expect: r.legs, tab }),
        });
        return;
      }
      const plan = newTabPlan(st, r.legs);
      if (!plan) {
        push({ kind: 'ai-propose', text: newTabFullText(MAX_TABS), note: 'info' });
        return;
      }
      dispatch(plan.action);
      push({
        kind: 'ai-propose',
        text:
          held && r.target === 'current'
            ? `AI の提案を新しいタブに入れた（足 ${r.legs.length} 本・保有のタブは変えない）`
            : `AI の提案を新しいタブに入れた（足 ${r.legs.length} 本）`,
        keep: true,
        undo: () => {
          // 押したときのタブに戻り、足したタブだけを閉じる。編集していたら戻さない（#139 レビュー B1）
          const acts = newTabUndoActions(stateRef.current, plan.undo);
          if (typeof acts === 'string') {
            push({ kind: 'ai-propose', text: NEW_TAB_UNDO_TEXT[acts], note: 'info' });
            return;
          }
          for (const a of acts) dispatch(a);
        },
      });
    },
    [dispatch, push],
  );
  const onAi = useCallback(() => send({ type: 'left' }), []);
  // [AI に聞く]（#136）: AI のパネルを見せて（PC は左の列を AI に）その値の質問を送る（パレットの診断と同じ口）
  useAiAskHandler((a) => {
    send({ type: 'open', panel: 'ai', tier });
    aiApi.current?.ask(a);
    // 押したボタン（閉じた吹き出しの中）からフォーカスを AI のパネルへ（キー 6 と同じ行き先。キーボードで続けて読める）
    focusPanelLater('ai');
  });
  // 形の一覧の [この形で AI に相談]（#20 第 2 弾）: [AI に聞く] と同じく AI のパネルを見せて定型（kind preset・ID shape）を送る
  const onShapeAi = useCallback(
    (pr: AiPreset) => {
      send({ type: 'open', panel: 'ai', tier });
      aiApi.current?.preset(pr);
      focusPanelLater('ai');
    },
    [tier],
  );
  // 押せない理由は AI のパネルが変わるたびに上げてもらう（ダイアログを開いたままでも追従する。#20 レビュー N2）。
  // undefined = AI のパネルがまだ描かれていない
  const [shapeAiReason, setShapeAiReason] = useState<string | null | undefined>(undefined);
  // AI のパネルが読んだ状態（#318 の入口の押せる / 押せない。state にして変わったら描き直す = レビュー N5）
  const [aiStatus, setAiStatus] = useState<AiStatusView>(null);
  const onCloseTab = useCallback(
    (id: number) => {
      const action = restoreTabAction(stateRef.current, id);
      if (!action) return;
      dispatch({ type: 'closeTab', id });
      push({
        kind: 'tab-closed',
        text: closedTabText(action.name, action.position.legs.length),
        keep: true,
        undo: () => {
          const err = restoreTabError(stateRef.current.tabs, action.name);
          if (err !== null) push({ kind: 'tab-restore', text: err });
          else dispatch(action);
        },
      });
    },
    [dispatch, push],
  );
  // 全クリア（ポジションの ⋯ とパレット。#275 でトップの ⋯ から外した）: 押した時点の state で写しを作り、[元に戻す] 付きのトースト（#84 と同じ）
  const onClearLegs = useCallback(() => {
    const u = clearUndo(stateRef.current);
    if (!u) return;
    dispatch({ type: 'clearLegs' });
    push({
      kind: u.kind,
      text: u.text,
      undo: () => {
        for (const a of u.undo) dispatch(a);
      },
    });
  }, [dispatch, push]);
  // 建値を今の板に合わせる（#298。ポジションの ⋯ とパレット）: 押した時点の state で建て直し、建値が変わった足があれば
  // 作業中のタブの足を丸ごと置き換える（[元に戻す] は逆向きの replaceLegs。AI の提案の [今のタブに適用] と同じ）
  // 保有のタブ（#301）は写し: 建て直した足を新しいタブに入れて切り替える（[元に戻す] は足したタブを閉じる。タブが
  // 変わっても消えない keep のトースト = AI の [新しいタブに入れる] と同じ）
  const onRebaseLegs = useCallback(() => {
    const p = rebasePlan(stateRef.current);
    if (!p) return;
    const { apply, undo, copy } = p;
    if (apply) dispatch(apply);
    if (copy) {
      push({
        kind: p.kind,
        text: p.text,
        keep: true,
        undo: () => {
          const acts = newTabUndoActions(stateRef.current, copy);
          if (typeof acts === 'string') {
            push({ kind: p.kind, text: REBASE_COPY_UNDO_TEXT[acts], note: 'info' });
            return;
          }
          for (const a of acts) dispatch(a);
        },
      });
      return;
    }
    push(
      undo
        ? { kind: p.kind, text: p.text, undo: () => dispatch(undo) }
        : { kind: p.kind, text: p.text, note: 'info' },
    );
  }, [dispatch, push]);
  // 保存一覧・設定（#87 (C)）
  const { openBook, onBookOverwriteForUndo, onBookRestoreEntry } = c;
  const onOpenBook = useCallback(() => {
    setBookFocusName(false);
    openBook();
  }, [openBook]);
  const onSaveToBook = useCallback(() => {
    setBookFocusName(true);
    openBook();
  }, [openBook]);
  const onOpenSettings = useCallback(() => setSettingsOpen(true), []);
  const closeSettings = useCallback(() => setSettingsOpen(false), []);
  // 保存一覧の [上書き]: 即実行 + [元に戻す]（続けて上書きしたら同じ kind の置き換えで最後の 1 つだけ戻せる）
  const onBookOverwrite = useCallback(
    (id: string) => {
      const snap: OverwriteSnap | null = onBookOverwriteForUndo(id);
      if (!snap) return;
      push({
        kind: 'book-overwrite',
        text: overwrittenText(snap.name),
        keep: true,
        undo: () => {
          const r = onBookRestoreEntry(snap);
          if (r !== null)
            push({ kind: 'book-restore', text: restoreEntryFailText(r), note: 'warn' });
        },
      });
    },
    [onBookOverwriteForUndo, onBookRestoreEntry, push],
  );
  // URL をコピー（タブのメニュー・⋯）の結果: トースト、書けなければ「共有の URL」のダイアログ
  const [shareOk] = useState(shareSupported);
  const [shareUrl, setShareUrl] = useState<{ url: string; text: string } | null>(null);
  const onShareResult = useCallback(
    (r: ShareResult) => {
      const v = shareResultView(r);
      if ('toast' in v) push(v.toast);
      else setShareUrl(v.dialog);
    },
    [push],
  );
  const closeShareUrl = useCallback(() => setShareUrl(null), []);
  // 知らせ（#87）: トーストに振り分けるものは出してから消す。警告のタグのものは c.notes に残す
  const { notes, closeNote } = c;
  useEffect(() => {
    for (const n of notes) {
      const r = noticeRoute(n);
      if (r.to !== 'toast') continue;
      push(r.toast);
      closeNote(n.kind);
    }
  }, [notes, closeNote, push]);
  // 読み込みの失敗: 失敗した瞬間に警告のトースト、次に成功したら（loadError が null に戻ったら）消す
  const { loadError, legError } = state;
  const hasChain = state.chain !== null;
  // 画像から建玉を読み取る…（#318。パレット・保有ポジションの一覧）が押せない理由: 板なし・（AI のパネルが読んだ状態で）AI が無効・今日の上限。
  // 状態をまだ読んでいなければ押せる（ダイアログが読んで [画像を選ぶ] を判定する）
  const importBlocked = importEntryBlocked(hasChain, aiStatus);
  // 約定明細の CSV から建玉を作る…（#403）: 板が無いときだけ押せない（送らないので AI の状態に依らない）
  const importCsvBlocked = csvEntryBlocked(hasChain);
  const keptNote = hasChain ? keptBoardNote(state.fetchedAt, state.boardStale) : null;
  const failRef = useRef(loadError);
  useEffect(() => {
    if (failRef.current === loadError) return;
    failRef.current = loadError;
    if (loadError) push(loadFailedToast(hasChain, loadError, keptNote));
    else drop(LOAD_FAILED_KIND);
  }, [loadError, hasChain, keptNote, push, drop]);
  // 足を追加できない: 警告のトーストに出して消す（同じ文がもう一度来ても出す）
  useEffect(() => {
    if (legError === null) return;
    push(legErrorToast(legError));
    dispatch({ type: 'clearLegError' });
  }, [legError, push, dispatch]);
  // タブが変わったら [元に戻す] 付きのトーストを閉じる（別のタブでは restoreLeg が何もしないボタンを残さない。#84）
  const tabRef = useRef(state.activeTab);
  useEffect(() => {
    if (tabRef.current === state.activeTab) return;
    tabRef.current = state.activeTab;
    dropUndo();
    // 板から追加の帯も消す（#325。パネルはそのまま）
    send({ type: 'pickEnd' });
  }, [state.activeTab, dropUndo]);
  const onChangeStrike = useCallback(
    (id: number, k: number) => {
      // 保有のタブ（#301）: 足マーカーはつかめない（舞台の表示モデル）。reducer も守る。ここでも何もしない
      if (activeHeld(state)) return;
      const index = state.legs.findIndex((l) => l.id === id);
      const before = state.legs[index];
      const after = before ? legAtStrike(state.chain, before, k) : null;
      if (!before || !after || before.leg.kind !== 'option') return;
      dispatch({ type: 'changeLegStrike', id, k });
      const tab = state.activeTab;
      const price = (v: number) => fmtNum(v, Number.isInteger(v) ? 0 : 1);
      push({
        kind: 'strike',
        text: `K ${fmtNum(before.leg.strike, 0)} → ${fmtNum(k, 0)} · 建値 ${price(before.leg.entry)} → ${price(after.leg.entry)}`,
        undo: () => dispatch({ type: 'restoreLeg', leg: before, index, expect: after, tab }),
      });
    },
    [state.legs, state.chain, state.activeTab, state.tabs, dispatch, push],
  );
  // 板・スマイルから足を入れる: 入る足を先に求め（reducer と同じ boardOptionLeg）、addBoardLeg は必ず送る
  // （作れなければ reducer が legError を入れる = 今と同じ「足を追加できない: …」）
  // 板の 322 行が持つ関数なので参照を変えない（板・次の id は ref で読む = 足を入れても行を描き直さない）
  const { chain } = state;
  const latest = useRef({ chain, nextId: state.nextId });
  latest.current = { chain, nextId: state.nextId };
  // 足が入ったら true（#325 の板から追加が戻るかを決める。スマイル・パレットは戻り値を使わない）
  const onMarketAdd = useCallback(
    (...[expiry, k, type, side]: Parameters<MarketAdd>): boolean => {
      const leg = marketAddPlan(latest.current.chain, { expiry, k, type, side });
      const id = latest.current.nextId;
      dispatch({ type: 'addBoardLeg', expiry, k, optionType: type, side });
      if (!leg) return false;
      // 再描画の前にもう一度押されても次の id を指す（reducer は足を入れたら nextId を 1 進める）
      latest.current = { ...latest.current, nextId: id + 1 };
      setPicked(id);
      push({
        kind: 'market-add',
        text: marketAddToast(leg),
        undo: () => dispatch({ type: 'removeLeg', id }),
      });
      return true;
    },
    [dispatch, push],
  );
  // 板の bid / ask（#325）: 帯が出ていれば、足が入ったらポジションへ戻る（入った足は onMarketAdd が選ぶ）。入らなければ
  // 帯と板のまま。shell は ref で読む（板の 322 行に渡す関数の参照を変えない）
  const onBoardAdd = useCallback<MarketAdd>(
    (expiry, k, type, side) => {
      const ok = onMarketAdd(expiry, k, type, side);
      if (shellRef.current.pick !== true) return;
      send({ type: 'picked', ok });
      if (!ok) return;
      // 板の K の吹き出しを開いたまま隠さない（戻るの層を残さない）
      closeOverlay();
      focusPanelLater('positions');
    },
    [onMarketAdd],
  );
  const monthId = c.month?.id ?? chain?.months[0]?.id ?? '';
  // 比較の [銘柄を足す]・銘柄のブロック（#441）の板の要約（吹き出しの props を保つ = 板・限月・ATM の基準が変わったときだけ）
  const cmpBoard = useMemo(
    () => cmpOptBoard(chain, monthId, c.atmBasis),
    [chain, monthId, c.atmBasis],
  );
  // 市場ピル・警告のタグ（#87）: シナリオの操作では入力が変わらない（TopBar は pure）
  const { header } = c;
  const { loading, sourceLabel } = state;
  // 供給元の名乗り・食い違いの印（#412）: 名乗りはブラウザが実際に読んだ出どころ（過去データ・JSCC の読み先は上の endpoint と同じ条件）
  const devFixtures = import.meta.env.DEV && sourceLabel !== API_LABEL;
  const chainOrigin = chain ? state.chainOrigin : null;
  const calendarOrigin = state.calendar.origin;
  const { apiSources } = c;
  const sourceNames = useMemo(
    () => browserSources({ api: apiSources, chainOrigin, calendarOrigin, devFixtures }),
    [apiSources, chainOrigin, calendarOrigin, devFixtures],
  );
  const ivBarCount = Object.values(iv.load.entries).reduce((n, e) => n + (e?.bars.length ?? 0), 0);
  const mismatches = useMemo(
    () =>
      sourceMismatches({
        names: sourceNames,
        board: chain,
        calendar: state.calendar,
        jsccDate: c.jsccDate,
        settlementBoard: chain?.reason === 'settlement',
        jsccKeys: c.jsccKeys,
        jscc: c.jscc,
        jsccFactors: c.jsccFactors,
        ivBars: ivBarCount,
        ivNow: ivNow !== null,
      }),
    [
      sourceNames,
      chain,
      state.calendar,
      c.jsccDate,
      c.jsccKeys,
      c.jscc,
      c.jsccFactors,
      ivBarCount,
      ivNow,
    ],
  );
  const ivSrcNote = useMemo(() => ivSourceNote(mismatches), [mismatches]);
  const dailyLast = atmMoves.daily?.days.at(-1)?.d ?? null;
  const futLastAt = fut.load.lastAt;
  const optLastAt = optCtl.entry?.data?.lastAt ?? null;
  const barsLastAt =
    futLastAt === null
      ? optLastAt
      : optLastAt === null
        ? futLastAt
        : Math.max(futLastAt, optLastAt);
  const jsccOn = jsccAsOf(c.jscc, c.jsccFactors);
  const pillSources = useMemo<PillSourcesInput>(
    () => ({
      rows: sourceRows({
        names: sourceNames,
        api: apiSources,
        asOf: {
          chain: chain?.snapshotAt ?? null,
          calendar: state.calendar.versionOn,
          iv: iv.load.lastAt,
          daily: dailyLast,
          bars: barsLastAt,
          jscc: jsccOn,
        },
        boardSource: chain?.source ?? null,
        settlementDate: chain?.settlementDate ?? null,
        mismatches,
      }),
      mismatch: mismatches.length > 0,
    }),
    [
      sourceNames,
      apiSources,
      chain,
      state.calendar.versionOn,
      iv.load.lastAt,
      dailyLast,
      barsLastAt,
      jsccOn,
      mismatches,
    ],
  );
  const pill = useMemo(
    () =>
      marketPill(header, monthId || null, {
        loading,
        error: loadError,
        kept: keptNote,
        loaderNote: loaderNote(loading, sourceLabel),
        manual: state.chain ? null : state.manualMarket,
        sources: pillSources,
      }),
    [
      header,
      monthId,
      loading,
      loadError,
      keptNote,
      sourceLabel,
      state.chain,
      state.manualMarket,
      pillSources,
    ],
  );
  // 設定の前提（板が無く板なしの市場があるとき。#411）
  const settingsManual = useMemo(
    () =>
      c.header === null && state.manualMarket
        ? manualAssumptions(state.manualMarket, state.calendar)
        : null,
    [c.header, state.manualMarket, state.calendar],
  );
  const warn = useMemo(() => warnTagsModel(notes), [notes]);
  const cancelShare = useCallback(() => c.setPendingShare(null), [c.setPendingShare]);
  // タブが上限で共有を開く確認に入ったら、前の URL の「読めない」警告のトーストを残さない（#87 (A) のレビュー）
  const asking = pendingShare !== null;
  useEffect(() => {
    if (asking) drop('note-shared');
  }, [asking, drop]);
  const emptyMarket = (title: string, seg: ComponentChildren) => (
    <>
      <PanelHead title={title}>{seg}</PanelHead>
      <div class="panel-body" />
    </>
  );
  const mini = tier === 'phone' && shell.sheet === 'full';
  // コマンドパレット（#89 段 B）: 行は開いている間だけ作る（閉じている間は舞台・シナリオの操作に何も足さない）。
  // 依存は行に使う値だけ（c は毎回新しいオブジェクト）
  const [atmJump, setAtmJump] = useState(0);
  /** 消費した atmJump（#91 段 C。Board を作り直しても同じ要求で跳ばない） */
  const atmJumpDone = useRef(0);
  const atmK = paletteOpen ? paletteAtmK(chain, monthId, c.atmBasis) : null;
  const items = useMemo(
    () =>
      paletteOpen
        ? paletteItems({
            chartFocusable: c.pnlBase !== null && !mini,
            chartEmpty: c.pnlBase === null,
            scenario: scenarioInputOf(c, dXUnit),
            pins: {
              noLegs: c.pnlBase === null,
              pins: c.pinTargets,
              pinLine: c.pinLine,
              pinTabs: c.pinTabs,
            },
            chain,
            monthId,
            atmK,
            tabs: c.tabsView,
            legCount: c.curLegs.length,
            bookCount: c.bookCount,
            aiDiagnoseBlocked: aiApi.current?.paletteReason ?? null,
            importBlocked,
            importCsvBlocked,
          })
        : [],
    [
      paletteOpen,
      c.pnlBase,
      mini,
      state.scenario,
      state.futureBasis,
      c.positions,
      c.targets,
      dXUnit,
      c.pinTargets,
      c.pinLine,
      c.pinTabs,
      chain,
      monthId,
      atmK,
      c.tabsView,
      c.curLegs.length,
      c.bookCount,
      importBlocked,
      importCsvBlocked,
    ],
  );
  const runPalette = (run: PaletteRun) => {
    switch (run.kind) {
      case 'key':
        // パネルの行の「AI に相談」は出すだけ（PC で開いていても閉じない。#280 レビュー指摘 2）
        if (run.key.kind === 'panel' && run.key.panel === 'ai') {
          for (const a of palettePanelActions('ai', tier)) send(a);
          focusPanelLater('ai');
          return;
        }
        runGlobalKey(run.key, keyCtx);
        return;
      case 'action': {
        // プリセットの行はチップと同じく、点が表示範囲の内側 10% に入るように広げる（#276）
        const reveal = presetRevealAction(run.action, c.pnlBase, state.pnlViewport);
        dispatch(run.action);
        if (reveal) dispatch(reveal);
        return;
      }
      case 'shell':
        send(run.action);
        return;
      case 'pinCurrent':
        c.pinCurrent();
        return;
      case 'atm':
        // 板を見せて（キー 1 と同じ）、板の [ATM] と同じジャンプ
        runGlobalKey({ kind: 'panel', panel: 'board' }, keyCtx);
        setAtmJump((n) => n + 1);
        return;
      case 'add':
        onMarketAdd(run.add.expiry, run.add.k, run.add.type, run.add.side);
        return;
      case 'pick':
        onPickBoard();
        return;
      case 'shape':
        setShapes({ shape: run.shape });
        return;
      case 'holdings':
        c.openHoldings();
        return;
      case 'importImage':
        setImportMode('image');
        return;
      case 'importCsv':
        setImportMode('csv');
        return;
      case 'book':
        onOpenBook();
        return;
      case 'saveToBook':
        onSaveToBook();
        return;
      case 'clear':
        onClearLegs();
        return;
      case 'rebase':
        onRebaseLegs();
        return;
      case 'settings':
        onOpenSettings();
        return;
      case 'theme':
        theme.choose(run.theme);
        return;
      case 'term':
        // パレットの finish がフォーカスを戻した後なので、カードの「開く前の要素」はパレットを開く前の要素
        openTerm(run.id);
        return;
      case 'diagnose':
        // AI のパネルを見せて（PC は左の列を AI に）[このポジションを診断]
        send({ type: 'open', panel: 'ai', tier });
        aiApi.current?.diagnose();
        return;
    }
  };
  // 返答の「確かめるとよいこと」のチップ（#278）: 押した時点の画面で動作を決める（ui/view/aiChecks.ts）。プリセット・
  // 評価時刻は [シナリオに適用] と同じ（[元に戻す] つき）、ピンは「今の線を残す」、パネルはキー 1〜6 と同じ開き方。
  // AiPanel は pure なので渡す関数は変えない（中身は毎回の描画で最新の c・keyCtx を見る）
  const aiCheckRef = useRef<AiCheckApply>(() => {});
  aiCheckRef.current = (check) => {
    const r = aiCheckRun(
      check,
      scenarioInputOf(c, dXUnit),
      c.pnlBase === null ? CHECK_NO_LEGS_TEXT : pinAddError(c.pins),
    );
    switch (r.kind) {
      case 'scenario':
        applyScenarioUndo(r.action, r.text);
        return;
      case 'pin':
        c.pinCurrent();
        return;
      case 'panel':
        runGlobalKey({ kind: 'panel', panel: r.panel }, keyCtx);
        return;
      case 'blocked':
        push({ kind: 'ai-check', text: r.text, note: 'info' });
        return;
    }
  };
  const onAiCheck = useCallback<AiCheckApply>((check) => aiCheckRef.current(check), []);
  // 保存一覧を開いている間はそのダイアログの中に置く（1 か所だけ = 読み上げも 1 回。箱は同じ要素を移す = #124）
  const toastHost = useToastHost({
    toasts: toasts.toasts,
    onUndo: toasts.undo,
    onDismiss: toasts.dismiss,
  });
  return (
    <div class="screen">
      <TopBar
        pill={pill}
        warn={warn}
        tier={tier}
        loading={state.loading}
        theme={theme.pref}
        onTheme={theme.choose}
        sourceLabel={sourceLabel}
        fixtures={DEV_FIXTURES}
        onLatest={c.onLatest}
        onFile={c.onFile}
        onFixture={c.onFixture}
        onCloseNote={closeNote}
        tabs={c.tabsView}
        dispatch={dispatch}
        onCloseTab={onCloseTab}
        makeShareUrl={c.makeShareUrl}
        subscribeShare={c.subscribeShare}
        shareSupported={shareOk}
        onShareResult={onShareResult}
        bookCount={c.bookCount}
        onOpenBook={onOpenBook}
        onOpenHoldings={c.openHoldings}
        onSaveToBook={onSaveToBook}
        onOpenSettings={onOpenSettings}
        aiOpen={leftView(shell) === 'ai'}
        onAi={onAi}
      />
      <Shell
        tier={tier}
        land={land}
        state={shell}
        send={shellSend}
        legCount={c.curLegs.length}
        stage={
          <Stage
            c={c}
            selectedLeg={selectedLeg}
            mini={mini}
            chart={chartMode(shell)}
            onChart={onChart}
            theme={theme.resolved}
            onPickLeg={onPickLeg}
            onChangeStrike={onChangeStrike}
            tipSeen={userPrefs.prefs.stageHintSeen === true}
            onTipSeen={userPrefs.setStageHintSeen}
          />
        }
        scenario={<Scenario c={c} dXUnit={dXUnit} onDXUnit={setDXUnit} />}
        positions={
          <Positions
            key={state.activeTab}
            c={c}
            onPickBoard={onPickBoard}
            selectedLeg={selectedLeg}
            onSelectLeg={setPicked}
            push={push}
            onClear={onClearLegs}
            onRebase={onRebaseLegs}
            onShapes={onShapes}
            onOptChart={onOptOpen}
          />
        }
        metrics={
          <Metrics
            model={c.metrics}
            feePerLot={state.feePerLot}
            margin={c.marginView}
            hold={hold}
            replay={replay}
          />
        }
        board={(seg) =>
          chain && c.header ? (
            <Board
              chain={chain}
              months={c.header.months}
              monthId={monthId}
              basis={c.atmBasis}
              target={state.target}
              filterAsk={state.filterAsk}
              legs={c.curLegs}
              dispatch={dispatch}
              onAdd={onBoardAdd}
              pickBand={picking && tier !== 'pc'}
              onOptChart={onBoardOpt}
              marketSeg={seg}
              atmJump={atmJump}
              atmJumpDone={atmJumpDone}
            />
          ) : (
            emptyMarket('板', seg)
          )
        }
        smile={(seg) =>
          smileView(shell, tier) === 'opt' && shell.opt ? (
            <OptHistory
              key={optKey(shell.opt, '1h')}
              target={shell.opt}
              ctl={optCtl}
              nonTradingDays={nonTradingDays}
              seg={seg}
              onClose={optClose}
            />
          ) : smileView(shell, tier) === 'cmp' ? (
            <CmpHistory
              ctl={cmp}
              picks={cmpPicks}
              onPicks={userPrefs.setCompare}
              board={cmpBoard}
              hv={cmpHv}
              hvStatus={atmMoves.status}
              onHvRetry={atmMoves.retry}
              nonTradingDays={nonTradingDays}
              seg={seg}
            />
          ) : smileView(shell, tier) === 'fut' ? (
            <FutHistory
              load={fut.load}
              view={fut.view}
              bars={fut.bars}
              viewport={fut.viewport}
              leftSlack={fut.leftSlack}
              now={futNow}
              nonTradingDays={nonTradingDays}
              seg={seg}
              onRefresh={fut.refresh}
              onRetry={fut.retry}
              onTf={fut.setTf}
              onMode={fut.setMode}
              onViewport={fut.setViewport}
              indKinds={indKinds}
              onIndToggle={onIndToggle}
              showEma={showEma}
              onEmaToggle={onEmaToggle}
              techParams={userPrefs.technicals}
              paneH={userPrefs.prefs.futPaneH}
              onPaneH={userPrefs.setFutPaneH}
              lineWidths={userPrefs.techLineWidths}
            />
          ) : smileView(shell, tier) === 'iv' ? (
            <IvHistory
              load={iv.load}
              view={iv.view}
              bars={iv.bars}
              viewport={iv.viewport}
              leftSlack={iv.leftSlack}
              now={ivNow}
              scenario={state.scenario}
              x0={c.positions?.ctx.x0 ?? Number.NaN}
              nonTradingDays={nonTradingDays}
              seg={seg}
              onRefresh={iv.refresh}
              onRetry={iv.retry}
              onTf={iv.setTf}
              onMode={iv.setMode}
              onViewport={iv.setViewport}
              sourceNote={ivSrcNote}
            />
          ) : chain ? (
            <Smile
              chain={chain}
              monthId={monthId}
              basis={c.atmBasis}
              axis={state.smileAxis}
              viewport={state.smileViewport}
              pick={state.smilePick}
              scenarioAtm={c.scenarioAtmView}
              effOn={shell.smileEff === true}
              onEff={onSmileEff}
              eff={shell.smileEff ? c.smileEffBase : null}
              scenario={shell.smileEff ? c.smileEffScenario : null}
              unit={c.metrics.unit}
              spreadless={c.spreadless}
              dispatch={dispatch}
              onAdd={onMarketAdd}
              marketSeg={seg}
            />
          ) : (
            emptyMarket('スマイル', seg)
          )
        }
        ai={
          <AiPanel
            visible={aiVisible(shell, tier)}
            base={aiBase}
            env={aiEnv}
            evalSource={aiEvalSrc}
            tech={aiTech}
            ivStats={aiIvStats}
            hasChain={chain !== null}
            legCount={c.pnlBase?.legs.length ?? 0}
            x0={c.positions?.ctx.x0 ?? Number.NaN}
            disclaimerSeen={userPrefs.prefs.aiDisclaimerSeen === true}
            onDisclaimerSeen={userPrefs.setAiDisclaimerSeen}
            onApplyScenario={onAiApply}
            onApplyProposal={onAiPropose}
            onCheck={onAiCheck}
            held={c.tabsView.active.held}
            apiRef={aiApi}
            onPresetReason={setShapeAiReason}
            onStatus={setAiStatus}
          />
        }
      />
      <ShareConfirm
        text={
          pendingShare
            ? shareReplaceConfirmText(
                MAX_TABS,
                pendingShare.legs.length,
                c.tabsView.active.name,
                c.curLegs.length,
              )
            : null
        }
        onReplace={c.confirmShare}
        onCancel={cancelShare}
      />
      <ShareUrlDialog share={shareUrl} onClose={closeShareUrl} />
      <ShapeDialog
        open={shapes}
        onClose={closeShapes}
        c={c}
        getState={getState}
        push={push}
        onPick={onPickLeg}
        aiReason={shapeAiReason}
        onAiAsk={onShapeAi}
      />
      <PositionImportDialog
        open={importMode !== null}
        mode={importMode ?? 'image'}
        onClose={closeImport}
        c={c}
        getState={getState}
        push={push}
        base={aiBase}
      />
      <SettingsDialog
        open={settingsOpen}
        onClose={closeSettings}
        atmBasis={state.atmBasis}
        metricsUnit={state.metricsUnit}
        feePerLot={state.feePerLot}
        header={c.header}
        manual={settingsManual}
        dispatch={dispatch}
        tier={tier}
        theme={theme.pref}
        onTheme={theme.choose}
        margin={userPrefs.prefs.margin}
        onMargin={userPrefs.setMargin}
        techParams={userPrefs.technicals}
        onTechParams={userPrefs.setTechnicals}
        techLineWidths={userPrefs.techLineWidths}
        onTechLineWidths={userPrefs.setTechLineWidths}
        aiProfile={userPrefs.prefs.aiProfile ?? ''}
        onAiProfile={userPrefs.setAiProfile}
      />
      <BookDialog
        open={c.bookOpen}
        view={c.bookView}
        legCount={c.curLegs.length}
        hasBoard={chain !== null}
        defaultName={defaultName(c.curLegs.map((l) => l.leg))}
        message={c.bookMsg}
        onClose={c.closeBook}
        onSave={c.onBookSave}
        onOpen={c.onBookOpenEntry}
        onOpenNewTab={c.onBookOpenNewTab}
        canAddTab={c.tabsView.canAdd}
        onOverlay={c.onBookOverlay}
        canPin={c.pins.length < MAX_PINS}
        tabName={c.tabsView.active.name}
        onOverwrite={onBookOverwrite}
        onDuplicate={c.onBookDuplicate}
        onRename={c.onBookRename}
        onRemove={c.onBookRemove}
        onClear={c.onBookClear}
        onExport={c.onBookExport}
        onImport={c.onBookImport}
        toasts={c.bookOpen ? <ToastSlot host={toastHost} /> : null}
        focusName={bookFocusName}
      />
      <HoldingsDialog
        open={c.holdingsOpen}
        chain={chain}
        tabs={state.tabs}
        activeTab={state.activeTab}
        legs={c.curLegs}
        read={c.bookRead}
        atmBasis={state.atmBasis}
        calendar={state.calendar}
        feePerLot={state.feePerLot}
        futureBasis={state.futureBasis}
        unitSetting={state.metricsUnit}
        nowScenario={c.nowScenario}
        params={c.marginParams}
        capital={c.capital}
        jsccDate={c.jsccDate}
        jsccEndpoint={c.jsccEndpoint}
        jsccReload={c.jsccReload}
        message={c.holdingsMsg}
        onImport={onHoldingsImport}
        importBlocked={importBlocked}
        onImportCsv={onHoldingsImportCsv}
        importCsvBlocked={importCsvBlocked}
        onClose={c.closeHoldings}
        onSwitchTab={c.onHoldingSwitchTab}
        onOpenNewTab={c.onHoldingOpenNewTab}
        toasts={c.holdingsOpen ? <ToastSlot host={toastHost} /> : null}
      />
      {!c.bookOpen && !c.holdingsOpen && <ToastSlot host={toastHost} />}
      <Palette open={paletteOpen} items={items} onClose={closePalette} onRun={runPalette} />
      <TermCard />
    </div>
  );
}
