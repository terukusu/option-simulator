/**
 * 用語集（#167。docs/ui-redesign.md §4.6・§5、docs/user-guide.md 14 章「用語集（説明カード）」）のデータと表示モデル
 * （純データと純関数。Preact・DOM に依存しない）。
 *
 * - GLOSSARY は関数・undefined を持たず JSON にそのまま直せる形（AI アドバイザー #137 の根拠と共有できる形）
 * - 説明は docs/design.md・docs/user-guide.md の定義に合わせる（定義は変えない）。例の数値は架空の値（「架空」と書く）
 * - 外部 URL を置かない。マニュアルの節は docs/user-guide.md の見出しのアンカー（GitHub の規則）と節の名前。画面は節の
 *   名前をボタンにし、押すと説明カードにその節を開く（#322。マニュアルはビルドに同梱して初めて開いたときだけ読む =
 *   docs/adr-0008-manual-bundled-viewer.md。索引は ui/view/manual.ts）
 * - 検索語（termSearchText）は見出し・読み・別名。パレット（ui/view/palette.ts）の行の keywords に入れる
 * - β の例の数は model の betaAddPt から作る（定数 BETA_SHAPE と文をずらさない。#306）
 */

import { BETA_SHAPE, betaAddPt } from '../../model/scenario';

/** β = 1 の上乗せ（pt。小数 2 桁の文字列） */
const betaPtText = (dXPct: number): string => String(Math.round(betaAddPt(dXPct, 1) * 100) / 100);
const BETA_10 = betaPtText(-10);
const BETA_POINTS = `−3% で +${betaPtText(-3)}pt、−6% で +${betaPtText(-6)}pt、−10% で +${BETA_10}pt`;

export type TermId =
  | 'iv-shift'
  | 'skew'
  | 'dx'
  | 'iv'
  | 'hv'
  | 'iv30'
  | 'beta'
  | 'greeks'
  | 'delta'
  | 'gamma'
  | 'vega'
  | 'theta'
  | 'forward'
  | 'basis'
  | 'sticky'
  | 'nov'
  | 'pfe'
  | 'margin'
  | 'requirement'
  | 'room'
  | 'margin-line'
  | 'hold-map'
  | 'replay'
  | 'var-span'
  | 'jscc';

export interface GlossaryTerm {
  id: TermId;
  /** 見出し（例「スキュー Δs」） */
  title: string;
  /** ボタンの短い形（ⓘ の「用語:」・関連する用語。例「Δs」） */
  short: string;
  /** 読み（ひらがな。空白で区切ってよい） */
  reading: string;
  /** 別名（記号・英語・言い換え。括弧を含めない） */
  aliases: string[];
  /** 一言 */
  summary: string;
  /** 説明（段落。1〜4） */
  body: string[];
  /** 式（テキスト） */
  formula?: string;
  /** 例（「架空」を含む） */
  example?: string;
  /** simulator のどこに出るか */
  where: string[];
  /** docs/user-guide.md の見出しのアンカー（# なし）と節の名前 */
  guide: { anchor: string; title: string };
  related: TermId[];
}

const G_STEPPER = { anchor: 'ステッパー', title: '6 章 シナリオ > ステッパー' };
const G_MODEL_PREMISE = { anchor: 'モデルの前提', title: '6 章 シナリオ > モデルの前提' };
const G_LINES = { anchor: '線と印', title: '4 章 損益グラフ > 線と印' };
const G_BREAKDOWN = { anchor: '内訳', title: '8 章 指標 · テール > 内訳' };
const G_MARGIN = { anchor: '証拠金概算', title: '8 章 指標 · テール > 証拠金（概算）' };
const G_HOLD = {
  anchor: '追証マップ',
  title: '8 章 指標 · テール > 追証マップ',
};
const G_REPLAY = {
  anchor: '過去の急落の再生',
  title: '8 章 指標 · テール > 過去の急落の再生',
};
const G_IV_HISTORY = {
  anchor: 'iv-推移atm-iv-の-30-日固定',
  title:
    '10 章 市場: スマイル・IV 推移・先物推移・銘柄の推移・比較 > IV 推移（ATM IV の 30 日固定）',
};
const G_COMPARE = {
  anchor: '比較iv先物hv-を重ねる',
  title:
    '10 章 市場: スマイル・IV 推移・先物推移・銘柄の推移・比較 > 比較（IV・先物・HV を重ねる）',
};
const G_PRICE_MODEL = { anchor: '価格モデル', title: '16 章 計算の前提と単位 > 価格モデル' };
const G_AXIS = {
  anchor: '横軸基準原資産-fと複数限月',
  title: '16 章 計算の前提と単位 > 横軸（基準原資産 F）と複数限月',
};
const G_UNITS = { anchor: '単位', title: '16 章 計算の前提と単位 > 単位' };

/** 用語（並びはパレットの行の順。IV を先頭に = `?シグマ` の Enter で IV（Δσ より前）） */
export const GLOSSARY: readonly GlossaryTerm[] = [
  {
    id: 'iv',
    title: 'IV（インプライド・ボラティリティ）σ',
    short: 'IV',
    reading: 'あいぶい いんぷらいど ぼらてぃりてぃ しぐま',
    aliases: ['IV', 'σ', 'sigma', 'implied volatility', 'インプライドボラティリティ', '予想変動率'],
    summary: 'オプションの価格から逆算した、市場が織り込む変動率（年率 %）',
    body: [
      'IV はオプションの価格（気配・建値）から Black-76 を逆に解いて逆算した変動率。市場参加者が見込む値動きの大きさ（年率 %）を表す。実際の値動きから計算する HV（ヒストリカルボラティリティ）と対になる用語。',
      '式では σ と書く。σ はグリークではない（グリークは価格の微分で、σ に対する価格の感応度がベガ）。',
      'simulator は足を入れた時点の建値から逆算した IV（アンカー IV）を足ごとに持ち、スマイル（限月ごとの IV の曲線）で行使価格による違いを補う。シナリオの Δσ・Δs・β はこの IV を動かす。',
      'IV と HV の差（IV − HV）はボラティリティ・プレミアムと呼ばれる。',
    ],
    formula: 'Black-76 の理論価格(F, K, T, σ) = 市場の価格 となる σ が IV',
    example:
      '例（架空の値）: IV 20% は 1 年で ±20% 程度（1 標準偏差）の値動きを織り込む水準。30 日なら 20% × √(30 / 365) ≒ 5.7%',
    where: [
      '板の IV の列',
      'スマイル',
      'ポジションの足の IV（アンカー IV）',
      '損益グラフの IV レール',
    ],
    guide: G_PRICE_MODEL,
    related: ['hv', 'iv30', 'vega', 'greeks', 'iv-shift'],
  },
  {
    id: 'iv-shift',
    title: 'IV 平行移動 Δσ',
    short: 'Δσ',
    reading: 'あいぶい へいこういどう でるたしぐま',
    aliases: ['Δσ', 'デルタシグマ', 'delta sigma', 'IV シフト', 'IV の平行移動'],
    summary: 'すべての行使価格の IV に同じだけ足すシナリオの値（pt）',
    body: [
      'シナリオのステッパーの 1 つ。すべての足・行使価格の IV に同じだけ足す。単位は pt（IV の % ポイント）で、範囲は −10〜+40pt、0.5pt 刻み。',
      `β（IV–原資産連動）とは別に足し算される。β = 1 で原資産が −10% なら、β の分の +${BETA_10}pt に Δσ が加わる。`,
      'Δσ はグリークではなくシナリオの入力。Δσ を 1pt 動かしたときの損益の変化の目安がベガ（V）。',
    ],
    formula: 'σ′ = max(1%, σ_base + Δσ + Δσ_β − Δs × x_eff / 0.1)',
    example: `例（架空の値）: ATM の IV 20% で Δσ +5 なら 25%。β = 1・ΔF −10% も適用すると ${Math.round((25 + betaAddPt(-10, 1)) * 100) / 100}%`,
    where: [
      'シナリオのステッパー「IV 平行移動 Δσ」',
      '損益グラフの IV レール',
      'プリセットのチップ（急落 −10% / +20pt / +3 など）',
      '必要証拠金・余力のタイルの点の印',
    ],
    guide: G_STEPPER,
    related: ['skew', 'beta', 'vega', 'iv'],
  },
  {
    id: 'skew',
    title: 'スキュー Δs',
    short: 'Δs',
    reading: 'すきゅー でるたえす',
    aliases: ['Δs', 'デルタエス', 'skew', 'スキューの変化', 'IV の傾き'],
    summary: 'moneyness 10% あたりの IV の傾きを変えるシナリオの値（pt / 10%）',
    body: [
      'シナリオのステッパーの 1 つ。単位は pt / moneyness 10%。正の値で put 側（安い行使価格）の IV が上がり、call 側（高い行使価格）の IV が下がる。範囲は −5〜+5、0.5 刻み。',
      'moneyness は x = ln(K / F)。ATM（K = F）では効かないので、ATM の IV（IV 推移のシナリオの水準など）は Δs で動かない。',
      '急落のときに put の IV がより大きく上がる（スキューが立つ）場面を表すのに使う。',
    ],
    formula: 'IV の変化（pt）= −Δs × ln(K / F) / 0.1',
    example:
      '例（架空の値）: Δs = 3 なら 10% OTM の put（ln 0.9 ≒ −0.105）で +3.16pt、10% OTM の call（ln 1.1 ≒ +0.095）で −2.86pt',
    where: [
      'シナリオのステッパー「スキュー Δs」',
      'プリセットのチップ',
      '必要証拠金・余力のタイルの点の印',
    ],
    guide: G_STEPPER,
    related: ['iv-shift', 'iv', 'sticky'],
  },
  {
    id: 'dx',
    title: '原資産の変化 ΔF',
    short: 'ΔF',
    reading: 'げんしさんのへんか でるたえふ でるたえっくす きじゅんげんしさん',
    aliases: ['ΔF', 'デルタエフ', 'F₀', 'ΔX', 'デルタエックス', 'X₀', '基準原資産', '原資産'],
    summary: '基準原資産 F₀ からの変化。損益グラフの横軸は基準原資産 F',
    body: [
      '損益グラフの横軸は基準原資産 F。基準 F₀ は 1 限月の基準価格（既定は 1 限月の合成先物 F。ATM の基準 A なら直近四半期のラージ先物）。',
      'ΔF はシナリオで F₀ を動かす量で、% か円で入れる。操作の範囲は −90%〜+100%、数値入力は −99%〜+900%。',
      '他の限月・先物の足の原資産は、F との差（basis）を一定に保って動く（円モード）。',
      'トップバー・板の情報の F は表示中の限月の F（その限月の合成先物）。横軸の F₀ との差はその限月の basis で、ATM の基準 B のまま 1 限月を表示しているときだけ同じ値（2 限月を表示しているとき・ATM の基準 A のときは basis の分だけ違う）。',
    ],
    formula: 'F′ = F₀ + ΔF',
    example: '例（架空の値）: F₀ 40,000 円で ΔF −5% なら F′ = 38,000 円',
    where: [
      'シナリオのステッパー「原資産 ΔF」',
      '損益グラフのハンドル（シナリオ点）と F₀ の縦線',
      'シナリオ点の数値・指標の F',
      '追証マップの横軸',
    ],
    guide: G_AXIS,
    related: ['forward', 'basis', 'beta'],
  },
  {
    id: 'hv',
    title: 'HV（ヒストリカルボラティリティ）',
    short: 'HV',
    reading: 'えいちぶい ひすとりかる ぼらてぃりてぃ',
    aliases: ['HV', 'historical volatility', 'ヒストリカルボラ', '実現ボラティリティ'],
    summary: '実際の値動き（日々の騰落率）から計算した変動率（年率 %）',
    body: [
      'HV は原資産の実際の値動きから計算した変動率で、日々の騰落率の標準偏差を年率にしたもの。過去に実際にどれだけ動いたかを表す。',
      'IV（オプションの価格から逆算した、市場が織り込む変動率）と対になる。IV − HV はボラティリティ・プレミアムと呼ばれ、IV が HV より高いほど、オプションは実際の値動きに比べて高く値付けされている。',
      '比較のパネルで HV(5・10・20・60) を IV と重ねて見られる（AI の `iv_stats` と同じ計算。同じ限月のフォワードの 1 営業日の対数変化の直近 N 本、年 245 取引日）。AI に「IV は HV に比べて高い？」のように聞くと、IV の過去の統計として HV（5・20・60 取引日）と IV − HV を計算して返す。',
    ],
    formula: 'HV ≒ 日々の騰落率の標準偏差 × √（1 年の営業日の数）',
    example: '例（架空の値）: 日々の騰落率の標準偏差が 1.2% なら HV ≒ 1.2% × √245 ≒ 18.8%',
    where: [
      '比較のパネル（HV(5・10・20・60)。IV と重ねる）',
      'AI に聞くと IV の過去の統計として返す',
    ],
    guide: G_COMPARE,
    related: ['iv', 'iv30'],
  },
  {
    id: 'iv30',
    title: 'iv30（IV 推移の 30 日固定）',
    short: 'iv30',
    reading: 'あいぶいさんじゅう さんじゅうにちこてい',
    aliases: ['iv30', '30 日固定', 'IV 推移', 'constant maturity', 'コンスタントマチュリティ'],
    summary: '残存 30 日にそろえた ATM の IV（%）。IV 推移のチャートの値',
    body: [
      'optionchan が板から 1 回ごとに計算して保存している、残存 30 日にそろえた ATM の IV。期近・次限月の ATM の IV を総分散で 30 日に補間する（SQ の前 3 日は次限月を使う）。限月の乗り換え・ATM の移動による段差が無い。',
      'スマイルの ATM IV・足のアンカー IV（simulator のモデルの IV）とは計算の仕方が別で、近いことが多いが一致しない。',
      '今の IV が過去に比べて高いか低いかを見るのに使う。追証マップの過去の点（2 営業日の IV の倍率）もこの値から作る。',
    ],
    formula: '総分散 w = σ² × T を期近・次限月の間で T = 30 日に線形補間し、iv30 = √(w / T)',
    example:
      '例（架空の値）: 期近（残り 20 日）の ATM IV 22%・次限月（残り 48 日）の 20% なら iv30 は約 20.9%',
    where: ['IV 推移のチャート（「今」の点・シナリオの水準）', '追証マップの過去の点'],
    guide: G_IV_HISTORY,
    related: ['iv', 'hv', 'hold-map'],
  },
  {
    id: 'beta',
    title: 'IV–原資産連動 β',
    short: 'β',
    reading: 'あいぶいげんしさんれんどう べーた',
    aliases: ['β', 'ベータ', 'beta', 'IV 連動'],
    summary: '原資産の下落幅に応じて IV を上げる量の倍率（β 1.0 = 実測の中央値の形）',
    body: [
      `シナリオの「モデルの前提」の設定。原資産が下がったときに IV に足す量を、実測の形 g(ΔF%) の何倍にするかの倍率（0〜10）。既定 1.0 は ${BETA_SHAPE.period} の日経平均オプションの実測の中央値の形（測った日 ${BETA_SHAPE.measuredOn}）で、${BETA_POINTS}（下げが深いほど 1% あたりの上がり方が大きい。−10% より深い所では緩み、上乗せは最大 ${BETA_SHAPE.capPt}pt）。上げでは IV を動かさない。0 で連動なし、2 で 2 倍。`,
      '評価する点ごとに、その点の下落率で効く（損益グラフの横軸の各点・テール表の各行）。Δσ とは別に足し算される。形は sticky strike（既定）用で、同じ行使価格の IV の変化から測った。',
      '株価指数は急落のときに IV が上がりやすい。β はその傾向をシナリオに入れるためのもので、株式の β（市場との連動の係数）とは別の意味。もっと厳しく見たいときは β を上げる。',
    ],
    formula: 'Δσ_β = β × g(ΔF%)（pt。g は実測の形）',
    example: `例（架空の値）: β = 1.0 で原資産 −10% なら IV +${BETA_10}pt。プリセット「急落」の Δσ +20pt を足すと ATM の IV は +${Math.round((20 + betaAddPt(-10, 1)) * 100) / 100}pt`,
    where: [
      'シナリオの「モデルの前提」の行（β ×1.0 · sticky strike …）',
      '損益グラフ・テール表の各点の IV',
      'IV 推移のシナリオの水準',
    ],
    guide: G_MODEL_PREMISE,
    related: ['iv-shift', 'dx', 'sticky'],
  },
  {
    id: 'greeks',
    title: 'グリーク',
    short: 'グリーク',
    reading: 'ぐりーく',
    aliases: ['greeks', '感応度'],
    summary: 'オプションの価格を原資産・時間・IV で微分した感応度の総称',
    body: [
      'グリークは、オプションの評価額を原資産・時間・IV で微分した値（感応度）。Δ（デルタ）・Γ（ガンマ）・Θ（シータ）・ベガ（V）がある。ベガはギリシャ文字ではないが、慣用でグリークに含める。',
      'どれも「いまの点で少しだけ動いたときの変化」の近似。大きく動いたときの損益は損益グラフ・シナリオで見る。',
      'σ（IV）はグリークではない。σ は価格を決める入力で、σ に対する感応度がベガ。',
      'simulator の合計グリークは、シナリオ点（d・ΔF・Δσ・Δs を適用した点）の値を全部の足で合計したもの（乗数込み）。',
    ],
    formula: 'Δ = ∂V/∂F、Γ = ∂²V/∂F²、Θ = −∂V/∂T（T = 残存期間）、ベガ = ∂V/∂σ（V = 評価額）',
    where: [
      'グラフの下のシナリオ点の数値（Δ・Θ・V。Γ は Δ の副題）',
      '内訳「合計グリーク（シナリオ点）」',
      'ポジションの行の詳細「シナリオ点（足別）」',
    ],
    guide: G_BREAKDOWN,
    related: ['delta', 'gamma', 'theta', 'vega', 'iv'],
  },
  {
    id: 'delta',
    title: 'デルタ Δ',
    short: 'Δ',
    reading: 'でるた',
    aliases: ['Δ', 'delta'],
    summary: '原資産が動いたときの評価額の変化。ラージ先物換算の枚数で出す',
    body: [
      'Δ は評価額を原資産で微分した値。simulator はラージ換算（ラージ先物の枚数。Σ 枚数 × δ × 乗数 / 1,000）で出し、括弧にミニ換算（× 10）を添える。',
      'Δ が +1 枚なら、原資産が 100 円上がると約 +100,000 円（ラージ先物 1 枚分）動く。put の買い・call の売りは負。先物は 1 枚で ラージ 1 / ミニ 0.1 / マイクロ 0.01。',
      'ポジションのデルタヘッジは、この Δ を 0 に近づける先物の枚数を出す。',
    ],
    formula: 'Δ（ラージ換算）= Σ 売買の符号 × 枚数 × δ × 乗数 / 1,000、ミニ換算 = ラージ換算 × 10',
    example: '例（架空の値）: δ −0.20 の put を 5 枚売ると Δ = +1.000 枚（ミニ +10.00）',
    where: [
      'グラフの下の数値「Δ ラージ(ミニ)」',
      '内訳の Δ',
      'ポジションの行の詳細',
      'デルタヘッジ',
    ],
    guide: G_UNITS,
    related: ['gamma', 'greeks', 'forward'],
  },
  {
    id: 'gamma',
    title: 'ガンマ Γ',
    short: 'Γ',
    reading: 'がんま',
    aliases: ['Γ', 'gamma'],
    summary: '原資産が 100 円動いたときの Δ（ラージ換算）の変化',
    body: [
      'Γ は Δ を原資産で微分した値（評価額の 2 階微分）。simulator は原資産が 100 円動いたときの Δ（ラージ換算の枚数）の変化で出す（単位は / 100 円）。',
      'オプションの買いは正、売りは負。売りで Γ が負に大きいと、原資産が動くほど Δ が不利な向きに増え、損失が加速する。',
      '満期が近く ATM に近い足ほど大きい。',
    ],
    formula: 'Γ（/ 100 円）= Σ 売買の符号 × 枚数 × γ × 乗数 / 1,000 × 100（γ は 1 円あたり）',
    example: '例（架空の値）: Γ −0.0500 / 100 円なら、原資産が 100 円上がると Δ が約 0.05 枚減る',
    where: ['内訳の Γ', 'グラフの下の数値「Δ ラージ(ミニ)」の副題'],
    guide: G_UNITS,
    related: ['delta', 'theta', 'greeks'],
  },
  {
    id: 'vega',
    title: 'ベガ V',
    short: 'V',
    reading: 'べが',
    aliases: ['V', 'vega', 'ν'],
    summary: 'IV が 1pt 動いたときの評価額の変化（円 / IV 1pt）',
    body: [
      'ベガは評価額を IV（σ）で微分した値。simulator は IV が 1pt（% ポイント）上がったときの円の変化（乗数込み）で出す（円 / IV 1pt）。',
      'オプションの買いは正（IV が上がると得）、売りは負。残存が長いほど大きい。',
      'ベガは σ に対する感応度で、σ（IV）そのものはグリークではない。Δσ を 1pt 動かしたときの損益の変化の目安がベガ。',
    ],
    formula: 'V = Σ 売買の符号 × 枚数 × 乗数 × ∂価格/∂σ ÷ 100（円 / IV 1pt）',
    example: '例（架空の値）: V −12,000 円 / pt で Δσ +5 なら、ほかが同じとき損益は約 −60,000 円',
    where: ['内訳の V（/ pt）', 'グラフの下の数値「V / pt」（グラフの幅が広いとき）'],
    guide: G_UNITS,
    related: ['iv', 'iv-shift', 'theta', 'greeks'],
  },
  {
    id: 'theta',
    title: 'シータ Θ',
    short: 'Θ',
    reading: 'しーた',
    aliases: ['Θ', 'theta'],
    summary: '1 暦日たったときの評価額の変化（円 / 暦日）',
    body: [
      'Θ は時間の経過による評価額の変化。simulator は 1 暦日（土日・休日も 1 日）たったときの円の変化（乗数込み）で出す（円 / 暦日。画面の表示は「/ 日」）。',
      'オプションの買いは負（時間がたつと価値が減る）、売りは正。満期が近く ATM に近い足ほど大きい。',
      '時間は暦日 / 365 で数える（営業日ではない）。',
    ],
    formula: 'Θ = Σ 売買の符号 × 枚数 × 乗数 × θ（θ は 1 暦日あたりの価格の変化）',
    example: '例（架空の値）: Θ +8,000 円 / 日なら、ほかが同じとき 3 暦日で約 +24,000 円',
    where: ['内訳の Θ（/ 日）', 'グラフの下の数値「Θ / 日」（グラフの幅が広いとき）'],
    guide: G_UNITS,
    related: ['vega', 'gamma', 'greeks'],
  },
  {
    id: 'forward',
    title: 'F（合成先物・フォワード価格）',
    short: 'F',
    reading: 'えふ ごうせいさきもの ふぉわーど',
    aliases: ['F', 'フォワード', 'forward', '合成先物', 'プット・コール・パリティ', 'PCP'],
    summary: '限月ごとに、板の put・call の気配から逆算したフォワード価格',
    body: [
      'F は Forward（フォワード価格）の F。simulator は限月ごとに、板の put と call の気配からプット・コール・パリティで逆算した合成先物を F にする（ATM ±4% の行の無裁定の幅を重ねた中点）。',
      'オプションの価格は Black-76（F を原資産にした Black-Scholes の仲間。Fischer Black 1976）で計算する。日経 225 OP は SQ で決済されるヨーロピアン型なので、配当・金利を織り込んだ F を使えば現物と配当の推定が要らない。',
      '取引所の先物の値とは別。板の情報（トップバー）の「先物」は直近四半期限月のラージ先物の値で、限月が違うと F とずれる。気配のペアが足りない限月は先物で代用し、印が付く。',
      'トップバー・板の情報の F は表示中の限月の F。損益グラフの横軸の F は 1 限月の基準価格（F₀ が基準。ATM の基準 A なら直近四半期のラージ先物）で、ATM の基準 B のまま 1 限月を表示しているときだけ同じ値（2 限月を表示しているとき・ATM の基準 A のときは basis の分だけ違う）。',
    ],
    formula: 'C − P = e^(−rT) × (F − K) から F = K + (C − P) × e^(rT)',
    example: '例（架空の値）: K 40,000 で C 600・P 500（金利の影響を無視）なら F ≒ 40,100',
    where: [
      '板の情報（トップバー）の「F · ATM」',
      '損益グラフの横軸の基準 F₀（既定は 1 限月の F）',
      'スマイルの moneyness ln(K / F)',
    ],
    guide: G_PRICE_MODEL,
    related: ['basis', 'dx', 'iv'],
  },
  {
    id: 'basis',
    title: 'basis（限月の差）',
    short: 'basis',
    reading: 'べーしす',
    aliases: ['basis', 'ベーシス', '限月差'],
    summary: '足の原資産（各限月の F・先物）と横軸の基準原資産 F の差',
    body: [
      'basis_i = F_i − F₀（F_i は限月 i の F・先物、F₀ は横軸の基準 = 1 限月の F）。他の限月・先物の足は、F が動いてもこの差を一定に保って動かす（円モード）。',
      'そのため満期の線の折れ点は「行使価格 − その限月の basis」の位置に出る。',
      'モデルの前提の「先物の basis: 固定 / 減衰」は、先物の足の basis を一定にするか、先物の SQ に向けて 0 へ線形に減らすかの選択。',
    ],
    formula: 'F_i′ = F′ + basis_i（basis_i = F_i − F₀）',
    example:
      '例（架空の値）: 2 限月の F_2 が F₀ より 75 円高ければ、横軸の F が動いても F_2 は常に F + 75',
    where: ['シナリオの「モデルの前提」の先物の basis', '満期の線の折れ点'],
    guide: G_AXIS,
    related: ['forward', 'dx', 'sticky'],
  },
  {
    id: 'sticky',
    title: 'sticky strike / sticky moneyness',
    short: 'sticky',
    reading: 'すてぃっきー すとらいく まねねす',
    aliases: ['sticky', 'スティッキーストライク', 'スティッキーマネネス', 'IV の動き方'],
    summary: '原資産が動いたときに IV（スマイル）をどう動かすかの選択',
    body: [
      'sticky strike（既定）: 原資産が動いても、行使価格ごとの IV は変えない。',
      'sticky moneyness: スマイルが原資産と一緒に動く（同じ moneyness = ln(K / F) の IV を保つ）。put スキューの上では、原資産が下がると同じ行使価格の IV は下がる向きに動く。',
      'どちらでも、急落時の IV の上昇は β と Δσ で表す。',
    ],
    formula:
      'sticky strike: x = ln(K / F)、sticky moneyness: x = ln(K / F′)（F′ はシナリオ後の F）',
    where: ['シナリオの「モデルの前提」の IV の動き方', '損益グラフの前提（ⓘ）'],
    guide: G_MODEL_PREMISE,
    related: ['beta', 'skew', 'basis'],
  },
  {
    id: 'nov',
    title: 'NOV（OP の評価額）',
    short: 'NOV',
    reading: 'えぬおーぶい ねっとおぷしょんばりゅー',
    aliases: ['NOV', 'Net Option Value', 'ネットオプションバリュー', 'OP の評価額'],
    summary: '証拠金に入れるオプションの足の評価額の合計。買いは +、売りは −',
    body: [
      'NOV（Net Option Value）は、証拠金の計算に入れるオプションの足の評価額の合計（売買の符号 × 枚数 × 乗数 × 評価価格）。買いは正、売りは負。',
      '証拠金所要額 = 必要証拠金 − NOV。売りでは NOV が負なので、受け取ったプレミアムの分だけ所要額が大きくなる。',
      '必要証拠金（今は JSCC の計算 × 掛け目、ほかは k × PFE の概算）には NOV を含めない。所要額で NOV を引くので、今の値段の NOV が必要証拠金とは別にもう 1 回効く（証券会社の必要委託と同じ形）。',
    ],
    formula: 'NOV = Σ 売買の符号 × 枚数 × 乗数 × 評価価格',
    example: '例（架空の値）: 評価価格 100 円の put を 2 枚売ると NOV = −200,000 円',
    where: ['内訳の NOV（シナリオ点）・NOV（今）', '必要証拠金のタイルの全文'],
    guide: G_MARGIN,
    related: ['requirement', 'margin', 'pfe'],
  },
  {
    id: 'pfe',
    title: 'PFE（格子の最悪の損失）',
    short: 'PFE',
    reading: 'ぴーえふいー',
    aliases: ['PFE', '最悪の損失', '最悪の点'],
    summary: '原資産・IV・経過を動かした格子の中での評価額の最悪の損失',
    body: [
      '必要証拠金の概算の元になる値。原資産を ±R・±R/2・0、IV を足ごとの状態の IV（シナリオの β・Δσ などを入れた値）の ×(1 + 上げ) / ×1 / ×(1 − 下げ)、経過を 0 / 2 営業日にした 30 点の格子で評価額を計算し、今の評価額からの最悪の損失を PFE とする（0 未満にしない）。',
      '既定は R 5%・IV ×1.5 / ×0.75。⋯ > 設定… で変えられる。',
      '決めた幅で動かした場面の最悪値を取る作りは SPAN 型に近い。今の必要証拠金は JSCC の計算なので PFE を使わない（JSCC のデータが無いときの概算と、シナリオの点・テール・追証の線で使う）。',
    ],
    formula: 'PFE = max(0, max_格子 (V(今) − V(格子の点)))',
    example:
      '例（架空の値）: 30 点のうち原資産 −5%・IV ×1.5・経過 0 日の点で評価額が 480,000 円下がるのが最悪なら PFE = 480,000 円',
    where: ['内訳の「最悪の点」', '必要証拠金（= 掛け目 × PFE）'],
    guide: G_MARGIN,
    related: ['margin', 'var-span', 'nov'],
  },
  {
    id: 'margin',
    title: '必要証拠金（JSCC の計算 / 概算）',
    short: '必要証拠金',
    reading: 'ひつようしょうこきん じぇいえすしーしーのけいさん がいさん',
    aliases: [
      '必要証拠金',
      '証拠金',
      'margin',
      '必要委託証拠金',
      'JSCC の計算',
      'JSCC 推定',
      '概算',
    ],
    summary:
      '今は JSCC の VaR 証拠金の計算 × 掛け目。ほかの点は JSCC のシナリオを当て直した推定、データが無ければ格子の概算',
    body: [
      '今の必要証拠金は JSCC の計算: JSCC が毎営業日に公開する VaR 証拠金のパラメータ（過去の値動きとストレスシナリオでの銘柄ごとの値）から、今のポジションの VaR 証拠金額を JSCC と同じ手順で求め、掛け目を掛ける。前営業日の清算値で 1 日固定（証券会社の額と同じ）。タイルの副題に「JSCC 11/20」のように基準日が出る（値は架空）。',
      'JSCC 推定: シナリオの点・テール・追証の線は、その日の JSCC のシナリオ（限月ごとの先物の動きと、ATM からの離れ方ごとの IV の動き）を動かした先の状態に当て直し、JSCC と同じ手順で求めた額 × 掛け目（全文に「JSCC 推定 11/20」）。今の値とは前営業日からの値動きと推定の誤差の分だけ違う（内訳の「今を推定で」）。大きく動いた点では JSCC と同じく先物の動きを大きくし直す（内訳の「急変の係数」）が、IV の動きの大きさの変化は入れないので数 % 小さめになりうる（遡った日から大きく上げた点はやや大きめ）。',
      '概算 = 掛け目 k × PFE。基準日の JSCC のデータが無いとき（平日の 17:00〜18:30 ごろ・取り込みの失敗）は、直近の使える日（10 営業日まで）の JSCC のシナリオで推定し（JSCC 推定 + 使った日）、どの日も使えないときだけ概算（副題・全文に「概算」）。追証マップ・過去の急落の再生も概算。組み合わせによっては JSCC の値と大きくずれうる。',
      '既定（買いの OP で相殺する）では全足で計算する（JSCC の形）。証券会社によっては買いの OP で減らさない扱いがあり、設定で「減らさない」にすると売りの OP と先物だけで計算する。',
    ],
    formula:
      '必要証拠金（今）= k × JSCC の VaR 証拠金額、（JSCC 推定）= k × 当て直した VaR 証拠金額、（概算）= k × PFE（k = 掛け目。既定 100%）',
    example:
      '例（架空の値）: JSCC の VaR 証拠金額 480,000 円・掛け目 100% なら必要証拠金 480,000 円',
    where: [
      '指標のタイル「必要証拠金」（副題の「JSCC 11/20」/「概算」）',
      '内訳の必要証拠金（シナリオ点）・（今）',
      'テールの証拠金の表',
    ],
    guide: G_MARGIN,
    related: ['pfe', 'requirement', 'nov', 'room', 'var-span'],
  },
  {
    id: 'requirement',
    title: '証拠金所要額',
    short: '所要額',
    reading: 'しょうこきんしょようがく',
    aliases: ['所要額', 'requirement'],
    summary: '必要証拠金 − NOV（0 未満にしない）。余力の計算に使う額',
    body: [
      '証拠金所要額 = max(0, 必要証拠金 − NOV)。売りでは NOV が負なので、受け取ったプレミアムの分だけ必要証拠金より大きい。掛け目は NOV には掛けない。',
      '余力・建てられる倍数・追証の線はこの額で計算する。',
    ],
    formula: '証拠金所要額 = max(0, 必要証拠金 − NOV)',
    example: '例（架空の値）: 必要証拠金 480,000 円・NOV −200,000 円なら所要額 680,000 円',
    where: ['内訳の証拠金所要額（シナリオ点）・（今）', '必要証拠金・余力のタイルの全文'],
    guide: G_MARGIN,
    related: ['margin', 'nov', 'room'],
  },
  {
    id: 'room',
    title: '余力',
    short: '余力',
    reading: 'よりょく',
    aliases: ['余力', '建てられる倍数'],
    summary: '資金から支払・手数料・所要額を引いた残り。負なら追証の目安',
    body: [
      '余力 = 資金 − 支払 + 受取 − 手数料 − 先物の評価損 + 決済済みの足の清算額 − 証拠金所要額。先物の評価益は、指定日が今から日中の引け（15:45 の値洗い）をまたがない間は足さない（先物の足の評価損益の合計が負のときだけ引く）。引けを 1 回以上またいだら、値洗いで益も損も受入証拠金に入るので評価損益をそのまま足す（最後の値洗いの価格をシナリオ点の価格と見なす概算）。資金は ⋯ > 設定… で入れる（未設定なら「—」）。',
      '証券会社の計算式（余力 = 受入証拠金 − 必要委託証拠金 − 拘束金額）を、建てて受渡の済んだ状態で読んだもの。拘束金額は先物の評価損（前営業日の値洗いからの当日分）だけになり、余力が負 = 追加証拠金（維持証拠金 − 受入証拠金）が出る状態。',
      '余力が負なら追証の目安（警告の色）。建てられる倍数は、今のポジションの何倍まで余力が 0 以上かを表す。',
      'タイルの値はシナリオ点（d・ΔF・Δσ・Δs を適用した点）のもの。副題は今の余力。',
    ],
    formula:
      '余力 = 資金 − 支払 + 受取 − 手数料 + 先物の評価損益（引けをまたぐまでは損だけ）+ 決済済みの足の清算額 − 証拠金所要額',
    example:
      '例（架空の値）: 資金 3,000,000 円・受取 200,000 円・手数料 0・所要額 680,000 円なら余力 2,520,000 円',
    where: [
      '指標のタイル「余力」（副題の「JSCC 11/20」/「概算」）',
      '内訳の余力（シナリオ点）・（今）',
      'テールの証拠金の表',
    ],
    guide: G_MARGIN,
    related: ['requirement', 'margin-line', 'hold-map'],
  },
  {
    id: 'margin-line',
    title: '追証の線',
    short: '追証の線',
    reading: 'おいしょうのせん',
    aliases: ['追証', '追加証拠金', 'margin call', 'マージンコール'],
    summary: '余力が 0 になる原資産の水準（損益グラフの赤の破線）',
    body: [
      '損益グラフの赤の破線とラベル「追証」。指定日 + シナリオで原資産だけを動かしたとき、余力（概算）が 0 になる原資産の水準。',
      '資金を設定したときだけ出る。余力がどこでも正なら出ない。ΔF・パン・拡大では動かず、d・Δσ・Δs・β などを動かしている間は消え、止まると出る。',
      '余力が負 = 証券会社の追加証拠金（維持証拠金 − 受入証拠金）が出る状態と同じ判定。指定日が今から日中の引けをまたがない間は先物の評価益を余力に足さないので、先物の買いでは上げ側にも出ることがある（またいだら益も足すので出にくい）。',
      '原資産だけを動かす線なので、急落と IV の急騰が同時に来る場面は追証マップで見る。',
    ],
    formula: '余力(F) = 0 となる F',
    example:
      '例（架空の値）: F₀ 40,000 円で追証の線が 36,400 円なら、ほかが同じまま原資産が約 −9% 動くと余力が 0',
    where: ['損益グラフ（赤の破線とラベル「追証」）', 'テールの証拠金の表の「追証」の印'],
    guide: G_LINES,
    related: ['room', 'hold-map', 'margin'],
  },
  {
    id: 'hold-map',
    title: '追証マップ',
    short: '追証マップ',
    reading: 'おいしょうまっぷ',
    // 旧名（#179 で改名）も検索で引けるよう別名に残す
    aliases: ['持ちこたえマップ', 'ホールドマップ', 'hold map'],
    summary: '原資産と IV が同時に動いたときの余力を、余力あり / 追証の 2 色で塗り分けた図',
    body: [
      '指標 · テールの末尾の折りたたみ。横 = 原資産の変化（−30%〜+20%）、縦 = ATM の IV の倍率（限月ごと。×0.5〜×2.5）で、各マスの余力が正か負（追証）かを 2 色で塗る。',
      '過去の点は、取り込まれた全期間の 2 営業日の動き（原資産の変化と iv30 の倍率）。追証の側に入った回数が上に出る。',
      '足の IV は、動いた後の ATM の IV がちょうど縦軸の倍率になるよう、今のスマイルの形のまま同じ幅だけ上げ下げする（同じ行使価格の IV の上がり方は IV の動き方 sticky strike / moneyness で変わる）。日数・スキュー・IV の動き方はシナリオのまま。ΔF・Δσ・β は効かない（縦軸が IV の変化そのもの）。',
      '追証の側（赤）は simulator の証拠金の概算で余力が負になるところ。実際の追証の判定は引けの清算値で行われるので、日中に追証の側へ入っても引けで戻れば追証にならない。',
    ],
    example:
      '例（架空の値）: 原資産 −6%・ATM IV ×1.6 のマスが追証の色なら、2 日でそれだけ動くと余力が負になる',
    where: ['指標 · テールの「追証マップ」'],
    guide: G_HOLD,
    related: ['margin-line', 'room', 'iv30', 'replay'],
  },
  {
    id: 'replay',
    title: '過去の急落の再生',
    short: '急落の再生',
    reading: 'かこのきゅうらくのさいせい',
    // 英語の replay は AI の英語の返答（replayed など）に下線が付くので別名にしない
    aliases: ['リプレイ'],
    summary:
      '過去の急落の道筋を今のポジションに 1 日ずつ当て、何日目に追証になるか・最悪の損益を見る表',
    body: [
      '指標 · テールの追証マップの下の折りたたみ。2018-10 以降の大きな下げ（コロナ・ショック、2024 年 8 月の急落など）から 1 つを選ぶと、当時の日中の引けの原資産の変化と ATM の IV の倍率を、今日から 1 営業日ずつ今のポジションに当てた余力と損益が日ごとに出る。',
      '「実際」はその後に戻った道筋、「戻らなかった」は底からもう一度同じだけ下げた道筋（IV は底の水準のまま）。データの期間の大きな下げはすべて戻っているので、戻らなかった場合も並べる。',
      '足の IV は追証マップと同じく今のスマイルの形のまま上げ下げし、水準だけを当時の ATM の IV の倍率（足の残存に合わせた値）で当てる。追証になった日の後も入金して持ち続けた前提。',
    ],
    example:
      '例（架空の値）: 実際は 8 営業日目に追証・最も足りない額 −120 千円、戻らなかった道筋では 8 営業日目に追証のまま最悪 −900 千円',
    where: ['指標 · テールの「過去の急落の再生」'],
    guide: G_REPLAY,
    related: ['hold-map', 'room', 'iv30'],
  },
  {
    id: 'var-span',
    title: 'VaR / SPAN（証拠金の計算方式）',
    short: 'VaR / SPAN',
    reading: 'ばりゅーあっとりすく すぱん',
    aliases: ['VaR', 'SPAN', 'HS-VaR', 'value at risk', 'バリューアットリスク', 'スパン'],
    summary: 'JSCC の証拠金の計算方式。2023-11 に SPAN から VaR 方式へ変わった',
    body: [
      'SPAN（米国の CME が作った方式）は、決めた幅で原資産と IV を動かした十数通りの場面の最大の損失をもとに証拠金を決め、深い OTM の売りには売りオプションの最低証拠金（下限。リスク量と比べて大きい方を取る）を設けていた。JSCC は 2023-11-06 に SPAN から VaR 方式へ変えた。',
      'VaR 方式（指数先物・OP はヒストリカル・シミュレーションの HS-VaR）は、過去の値動き（1,250 日分）とストレスシナリオでポートフォリオの損益を計算し、大きな損失をカバーする額を証拠金にする。',
      'simulator の今の必要証拠金は、JSCC が公開する VaR のパラメータで JSCC と同じ手順の VaR 証拠金額を求める（ヒストリカルの全部とストレスの損失の大きい方から決まった本数の、損失の大きい側 2.5% の平均 = 期待ショートフォール）。シナリオの点・テールなどは決めた幅の格子の最悪の損失（SPAN 型）× 掛け目の概算。',
    ],
    where: ['指標の ⓘ・設定の証拠金の注記'],
    guide: G_MARGIN,
    related: ['jscc', 'margin', 'pfe'],
  },
  {
    id: 'jscc',
    title: 'JSCC（日本証券クリアリング機構）',
    short: 'JSCC',
    reading: 'じぇいえすしーしー にほんしょうけんくりありんぐきこう',
    aliases: ['JSCC', '日本証券クリアリング機構', '清算機関'],
    summary: '日経 225 先物・OP の清算機関。証拠金の計算方式を決める',
    body: [
      'JSCC は清算機関で、日経 225 先物・OP の取引の清算（決済の保証）をし、証拠金の計算方式を決める。',
      '今の方式は VaR 方式（2023-11 から。以前は SPAN）。証券会社が投資家に求める証拠金は、JSCC の額をもとに各社が決める。',
      'simulator の今の必要証拠金は JSCC の公開データ（前営業日の清算値）で計算する。シナリオの点・テール・追証の線は同じ日のシナリオを動かした先に当て直した推定（JSCC 推定）、追証マップなどは概算。証拠金割増・グループをまたぐ相殺などは入れないので、建てる前に証券会社の画面の額で確かめる。',
    ],
    where: ['指標の ⓘ', '設定の証拠金の注記'],
    guide: G_MARGIN,
    related: ['var-span', 'margin'],
  },
];

const BY_ID: ReadonlyMap<TermId, GlossaryTerm> = new Map(GLOSSARY.map((t) => [t.id, t]));

/** id の用語（無ければ null） */
export function termById(id: string): GlossaryTerm | null {
  return BY_ID.get(id as TermId) ?? null;
}

/**
 * 用語の検索語（見出し・読み・別名を改行で区切る）。パレットの行の keywords。正規化（かな・NFKC・ギリシャ文字の読み）は
 * パレットの paletteFilter が問い合わせと行の両方にかける
 */
export function termSearchText(t: GlossaryTerm): string {
  return [t.title, t.reading, ...t.aliases].join('\n');
}

/** ⓘ の吹き出しの末尾の「用語:」に並べる用語（7 か所。#190 で先物推移、#439 で比較） */
export const HINT_TERMS: Readonly<
  Record<
    'scenario' | 'positions' | 'metrics' | 'stage' | 'ivHistory' | 'futHistory' | 'compare',
    readonly TermId[]
  >
> = {
  scenario: ['dx', 'iv-shift', 'skew', 'beta', 'sticky', 'basis'],
  positions: ['greeks', 'delta', 'theta', 'vega', 'iv'],
  metrics: [
    'greeks',
    'margin',
    'nov',
    'requirement',
    'room',
    'pfe',
    'hold-map',
    'var-span',
    'jscc',
  ],
  stage: ['iv-shift', 'skew', 'beta', 'sticky', 'margin-line'],
  ivHistory: ['iv30', 'iv', 'hv', 'beta'],
  compare: ['iv30', 'hv', 'iv'],
  futHistory: ['forward', 'basis', 'hv'],
};

// ---------------------------------------------------------------- 説明カードの表示モデル

export interface TermCardView {
  id: TermId;
  title: string;
  reading: string;
  /** 別名を「 · 」で連ねた文（無ければ空） */
  aliases: string;
  summary: string;
  body: readonly string[];
  formula: string | null;
  example: string | null;
  where: readonly string[];
  /** マニュアルの節の名前（ボタンの文字。#322 で押すとその節を開く） */
  guide: string;
  /** マニュアルの節のアンカー（ui/view/manual.ts の索引の byAnchor） */
  guideAnchor: string;
  related: readonly { id: TermId; title: string; short: string }[];
}

/** 説明カードの中身（無い id は null） */
export function termCardView(id: string): TermCardView | null {
  const t = termById(id);
  if (!t) return null;
  const related: { id: TermId; title: string; short: string }[] = [];
  for (const r of t.related) {
    const u = BY_ID.get(r);
    if (u) related.push({ id: u.id, title: u.title, short: u.short });
  }
  return {
    id: t.id,
    title: t.title,
    reading: t.reading,
    aliases: t.aliases.join(' · '),
    summary: t.summary,
    body: t.body,
    formula: t.formula ?? null,
    example: t.example ?? null,
    where: t.where,
    guide: t.guide.title,
    guideAnchor: t.guide.anchor,
    related,
  };
}
