# 収束バトル — 制御工学カードゲーム（1人用）

伝達関数のカードを組み合わせて、ステップ応答の最終値を $1$ へ速く正確に収束させることを目指す、**サーバー不要・インストール不要（純 JavaScript）** の 1人用 Web カードゲームです。

- **公開URL（GitHub Pages）**：https://kusak7.github.io/syusokugame_solo/
- **リポジトリ**：https://github.com/kusak7/syusokugame_solo

## 主な特徴
- **ブラウザ完結＆PC／スマホ切替対応**：バックエンドサーバー不要で動作し、画面上部のボタンから **📱 スマホ表示 / 🖥 PC表示** をワンタップで切り替えられます。
- **🎓 チュートリアル（全7ステージ）**：3枚選びの基本から、CPUとの速さ勝負・失格回避・秘密ベット・AIの嘘見破り・中級（並列）・上級（フィードバック）までを段階的に学べます。
- **⚔️ CPU対戦（秘密ベットあり）**：CPU 2体（設定で1体に変更可）と秘密ベット・コール／フォールド・チップ精算で駆け引きしながら勝負できます。
- **📐 伝達関数 $G(s)$ リアルタイム数式表示**：選んだカードから未約分の $G(s)$ をリアルタイム表示（中級・上級では定常値メモ $G(0)$ も併用）。結果画面では整理後の $G(s)$・ステップ応答・$s$ 平面の極を最善手と比較できます。
- **🤖 フェイクアシスト（全難易度 50%）**：① 失格の罠（発散・次数・内部不安定等）、② 1ステップ誤算の嘘（符号落とし・積和混同・正帰還ミス等）、③ 極端な嘘（最悪の最終値・最遅の収束）の3系統をランダムに混ぜます。
- **全3難易度対応**：初級（直列）・中級（並列）・上級（フィードバック／内部安定性・良設定性）。

## ローカルでの動作確認

`index.html` をブラウザで直接開くか、ローカル HTTP サーバーで確認できます：

```bash
python -m http.server -d github_pages 8000
```

ブラウザで `http://localhost:8000` を開いてください。

## URL パラメータ
- 通常スタート画面：`https://kusak7.github.io/syusokugame_solo/`
- チュートリアルを即開始：`https://kusak7.github.io/syusokugame_solo/?mode=drill`（特定ステージは `?drill=1`〜`7`）
- CPU対戦（初級）を即開始：`https://kusak7.github.io/syusokugame_solo/?mode=battle&diff=easy`
- 1人練習（CPUなし）を即開始：`https://kusak7.github.io/syusokugame_solo/?mode=practice&diff=easy`
- フェイクアシストの例題を即開始：`https://kusak7.github.io/syusokugame_solo/?example=paper`
- スマホ／PC表示の指定：`?view=mobile` / `?view=pc`
