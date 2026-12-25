/* ============================================================================
 * 収束バトル — 1人用（CPUなし体験 / CPU対戦）ゲーム進行＆状態管理（純JS版）
 * github_upload/game.py のポーカー・チップ・フェイクアシスト進行をブラウザ完結で再現
 * ============================================================================ */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./engine.js'));
  } else {
    root.CBGame = factory(root.CBEngine);
  }
})(typeof self !== 'undefined' ? self : this, function (E) {
  'use strict';

  const HAND_SIZE = 2;
  const MIN_HOLE_USE = 1;
  const CHOOSE_SIZE = 5;
  const INITIAL_CHIPS = 100;
  const ANTE = 10;
  const MAX_BET = 20;

  const CPU_PROFILES = [
    { id: 'cpu-a', name: 'CPU-A（慎重）', style: 'cautious' },
    { id: 'cpu-b', name: 'CPU-B（強気）', style: 'aggressive' },
  ];

  // 論文（main.tex 図1・図3）と同一のカード構成（初級・直列）
  // 場札: 1/(s-1)不安定極, s-1不安定零点, [-1]符号反転, [0.5], 1/(s+1)
  // 手札: [2], 1/(0.5s+1)
  const PAPER_EXAMPLE = {
    difficulty: 'easy',
    boardLabels: ['1/(s-1) 不安定極', 's-1 不安定零点', '[ -1 ] 符号反転', '[ 0.5 ]', '1/(s+1)'],
    holeLabels: ['[ 2 ]', '1/(0.5s+1)'],
    fakeComboLabels: ['[ 2 ]', '1/(0.5s+1)', '1/(s-1) 不安定極', '[ -1 ] 符号反転', '[ 0.5 ]'],
  };

  function shuffle(arr) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }

  function cardDict(c) {
    return { id: c.id, label: c.label, kind: c.kind };
  }

  function makePlayer(id, name, isCpu = false, style = null) {
    return {
      id,
      name,
      is_cpu: isCpu,
      style,
      online: true,
      in_round: false,
      hole: [],
      selected_ids: [],
      special_ids: [],
      result: null,
      assist: null,
      viewed_ai: false,
      best: null,
      cpu_plan: null,
      chips: INITIAL_CHIPS,
      bet: 0,
      ante_paid: 0,
      secret_bet: null,
      folded: false,
      eliminated: false,
      eliminated_round: null,
      ever_played: false,
    };
  }

  class LocalRoom {
    constructor() {
      this.mode = 'battle';          // 'battle' (CPU対戦・標準) | 'practice' (CPUなし) | 'drill' (入門ドリル)
      this.cpuCount = 2;             // 1 | 2 (battle モード時)
      this.phase = 'lobby';          // 'lobby' | 'board' | 'select' | 'results'
      this.difficulty = 'easy';      // 'easy' | 'normal' | 'hard'
      this.choose_size = CHOOSE_SIZE;
      this.drill_stage = null;
      this.drill_cleared = false;
      this.ai_mode = 'fake';         // 'fake' | 'honest' | 'off'
      this.lie_rate_override = null; // null | 0..1
      this.round = 0;
      this.max_rounds = null;        // null | int
      this.pot = 0;
      this.carry_over = 0;
      this.table_bet = 0;
      this.bet_reveal = [];
      this.board = [];
      this.history = [];
      this.is_paper_example = false;
      this.stats = { played: 0, best: 0, saw_through: 0, wins: 0 };
      this.deckMap = new Map(E.buildDeck().map(c => [c.id, c]));
      this.players = {};
      this._initPlayers();
    }

    _initPlayers() {
      this.players = { me: makePlayer('me', 'あなた', false, null) };
      if (this.mode === 'battle') {
        const n = Math.max(1, Math.min(2, this.cpuCount));
        for (let i = 0; i < n; i++) {
          const prof = CPU_PROFILES[i];
          this.players[prof.id] = makePlayer(prof.id, prof.name, true, prof.style);
        }
      }
    }

    get topology() {
      return E.DIFFICULTY_PRESETS[this.difficulty].topology;
    }

    _specialCount() {
      return E.TOPOLOGIES[this.topology].special;
    }

    _lieRate() {
      if (this.ai_mode !== 'fake') return 0.0;
      if (this.lie_rate_override !== null) return this.lie_rate_override;
      return E.DIFFICULTY_PRESETS[this.difficulty].lie_rate;
    }

    _participants() {
      return Object.values(this.players).filter(p => p.in_round);
    }

    _sevenFor(p) {
      return p.hole.concat(this.board);
    }

    configure(opts = {}) {
      const modeChanged = opts.mode && opts.mode !== this.mode;
      const cpuChanged = typeof opts.cpuCount === 'number' && opts.cpuCount !== this.cpuCount;
      if (opts.mode === 'practice' || opts.mode === 'battle' || opts.mode === 'drill') this.mode = opts.mode;
      if (typeof opts.cpuCount === 'number') this.cpuCount = Math.max(1, Math.min(2, opts.cpuCount));
      if (opts.difficulty && E.DIFFICULTY_PRESETS[opts.difficulty]) this.difficulty = opts.difficulty;
      if (opts.ai_mode && ['fake', 'honest', 'off'].includes(opts.ai_mode)) this.ai_mode = opts.ai_mode;
      if (opts.lie_rate !== undefined) {
        if (opts.lie_rate === null || opts.lie_rate === 'default') this.lie_rate_override = null;
        else if (typeof opts.lie_rate === 'number' && opts.lie_rate >= 0 && opts.lie_rate <= 1) {
          this.lie_rate_override = opts.lie_rate;
        }
      }
      if (opts.max_rounds !== undefined) {
        this.max_rounds = (!opts.max_rounds || opts.max_rounds <= 0) ? null : Math.min(20, Math.floor(opts.max_rounds));
      }
      if (modeChanged || cpuChanged) {
        this.resetMatch();
      }
    }

    resetMatch() {
      this.round = 0;
      this.pot = 0;
      this.carry_over = 0;
      this.table_bet = 0;
      this.bet_reveal = [];
      this.board = [];
      this.history = [];
      this.phase = 'lobby';
      this.is_paper_example = false;
      this.choose_size = CHOOSE_SIZE;
      this.drill_stage = null;
      this.drill_cleared = false;
      this._initPlayers();
    }

    _hasBetting() {
      return this.mode === 'battle' || Boolean(this.mode === 'drill' && this.drill_stage && this.drill_stage.withBet);
    }

    _hasOpponents() {
      return this.mode === 'battle' || Boolean(this.mode === 'drill' && this.drill_stage && this.drill_stage.sparringCpu);
    }

    startDrill(stage) {
      if (!stage) return false;
      this.mode = 'drill';
      this.difficulty = stage.difficulty || 'easy';
      this.choose_size = stage.choose_size || CHOOSE_SIZE;
      this.drill_stage = stage;
      this.drill_cleared = false;
      this.ai_mode = stage.aiMode === 'paper_fake' ? 'fake' : 'off';
      this.is_paper_example = stage.aiMode === 'paper_fake';
      this.pot = 0;
      this.carry_over = 0;
      this.table_bet = 0;
      this.bet_reveal = [];
      this.round += 1;

      const me = makePlayer('me', 'あなた', false, null);
      me.in_round = true;
      me.ever_played = true;
      this.players = { me };

      const deck = E.buildDeck();
      const takeByLabel = label => {
        const idx = deck.findIndex(c => c.label === label);
        return idx >= 0 ? deck.splice(idx, 1)[0] : deck.pop();
      };
      this.board = stage.boardLabels.map(takeByLabel);
      me.hole = stage.holeLabels.map(takeByLabel);

      if (stage.sparringCpu) {
        const sc = stage.sparringCpu;
        const cpu = makePlayer('cpu-drill', sc.name || '練習CPU', true, 'cautious');
        cpu.in_round = true;
        cpu.ever_played = true;
        cpu.hole = sc.holeLabels.map(takeByLabel);
        const cpuPool = cpu.hole.concat(this.board).slice();
        const cpuCombo = [];
        for (const lbl of sc.comboLabels) {
          const i = cpuPool.findIndex(c => c.label === lbl);
          if (i >= 0) cpuCombo.push(cpuPool.splice(i, 1)[0]);
        }
        cpu.cpu_plan = { combo: cpuCombo, special_ids: [], status: 'OK' };
        this.players[cpu.id] = cpu;
      }

      if (stage.withBet) {
        let totalAnte = 0;
        for (const p of this._participants()) {
          const ante = Math.min(p.chips, ANTE);
          p.chips -= ante;
          p.bet = ante;
          p.ante_paid = ante;
          totalAnte += ante;
          if (p.is_cpu) {
            p.secret_bet = stage.sparringCpu && typeof stage.sparringCpu.secretBet === 'number'
              ? stage.sparringCpu.secretBet : 0;
          }
        }
        this.pot = totalAnte;
        this.table_bet = Math.max(0, ...this._participants().map(p => p.bet));
      }

      const cards = this._sevenFor(me);
      const holeIds = new Set(me.hole.map(c => c.id));
      me.best = E.bestSummary(cards, this.topology, this.choose_size, holeIds, MIN_HOLE_USE);

      if (stage.aiMode === 'paper_fake') {
        const hint = this._buildPaperExampleFakeHint(cards, holeIds);
        me.assist = hint ? {
          combo_ids: hint.combo.map(c => c.id),
          special_ids: (hint.special_ids || []).slice(),
          value: hint.value,
          dev: hint.dev,
          settling: hint.settling,
          reasons: hint.reasons,
          lie: hint.lie || null,
          lie_note: hint.lie_note || '',
        } : null;
      } else {
        me.assist = null;
      }

      this.phase = stage.withBet ? 'board' : 'select';
      return true;
    }

    startRound(opts = {}) {
      if (opts.difficulty && E.DIFFICULTY_PRESETS[opts.difficulty]) this.difficulty = opts.difficulty;
      if (opts.ai_mode && ['fake', 'honest', 'off'].includes(opts.ai_mode)) this.ai_mode = opts.ai_mode;
      if (opts.lie_rate !== undefined) {
        if (opts.lie_rate === null || opts.lie_rate === 'default') this.lie_rate_override = null;
        else if (typeof opts.lie_rate === 'number') this.lie_rate_override = opts.lie_rate;
      }
      if (opts.max_rounds !== undefined) {
        this.max_rounds = (!opts.max_rounds || opts.max_rounds <= 0) ? null : Math.min(20, Math.floor(opts.max_rounds));
      }
      const paperExample = Boolean(opts.paperExample);
      if (paperExample) {
        this.difficulty = PAPER_EXAMPLE.difficulty;
        this.ai_mode = 'fake';
      }
      this.choose_size = CHOOSE_SIZE;
      this.drill_stage = null;
      this.drill_cleared = false;

      if (this.mode === 'battle' && (this.matchOver() || (this.max_rounds !== null && this.round >= this.max_rounds))) {
        return false;
      }

      const activePlayers = Object.values(this.players).filter(p => (
        this.mode === 'practice' ? !p.is_cpu : (!p.eliminated && p.chips > 0)
      ));
      if (!activePlayers.length) return false;

      let totalAnte = 0;
      const activeIds = new Set(activePlayers.map(p => p.id));
      for (const p of Object.values(this.players)) {
        p.in_round = activeIds.has(p.id);
        p.hole = [];
        p.selected_ids = [];
        p.special_ids = [];
        p.result = null;
        p.assist = null;
        p.viewed_ai = false;
        p.best = null;
        p.cpu_plan = null;
        p.bet = 0;
        p.ante_paid = 0;
        p.secret_bet = null;
        p.folded = false;
        if (p.in_round) {
          p.ever_played = true;
          if (this.mode === 'battle') {
            const ante = Math.min(p.chips, ANTE);
            p.chips -= ante;
            p.bet = ante;
            p.ante_paid = ante;
            totalAnte += ante;
          }
        }
      }

      this.pot = this.mode === 'battle' ? (this.carry_over + totalAnte) : 0;
      this.table_bet = this.mode === 'battle' ? Math.max(0, ...this._participants().map(p => p.bet)) : 0;
      this.bet_reveal = [];
      this.board = [];
      this.round += 1;
      this.is_paper_example = paperExample;

      const deck = shuffle(E.buildDeck());
      const takeByLabel = label => {
        const idx = deck.findIndex(c => c.label === label);
        return idx >= 0 ? deck.splice(idx, 1)[0] : deck.pop();
      };

      if (paperExample) {
        this.board = PAPER_EXAMPLE.boardLabels.map(takeByLabel);
        this.players.me.hole = PAPER_EXAMPLE.holeLabels.map(takeByLabel);
        for (const p of this._participants()) {
          if (p.id !== 'me') p.hole = [deck.pop(), deck.pop()];
        }
      } else {
        for (const p of this._participants()) {
          p.hole = [deck.pop(), deck.pop()];
        }
        this.board = [];
        for (let i = 0; i < E.DIFFICULTY_PRESETS[this.difficulty].board_size; i++) {
          this.board.push(deck.pop());
        }
      }

      this._prepareAssistsAndCpus(paperExample);

      // モードごとの初期フェーズ:
      //  - CPUなし (practice): 即カード選択へ
      //  - CPU対戦 (battle)  : 配布＋場公開で秘密ベットへ
      if (this.mode === 'practice') {
        this.phase = 'select';
      } else {
        this.phase = 'board';
        // CPU の秘密ベットを（人間の手を見ずに）事前決定しておく
        for (const p of this._participants()) {
          if (p.is_cpu) {
            p.secret_bet = this._decideCpuSecretBet(p);
          }
        }
      }
      return true;
    }

    _prepareAssistsAndCpus(paperExample) {
      const preset = E.DIFFICULTY_PRESETS[this.difficulty];
      for (const p of this._participants()) {
        const cards = this._sevenFor(p);
        const holeIds = new Set(p.hole.map(c => c.id));
        p.best = E.bestSummary(cards, this.topology, CHOOSE_SIZE, holeIds, MIN_HOLE_USE);

        if (p.is_cpu) {
          p.cpu_plan = this._planCpuHand(p, cards, holeIds);
          continue;
        }

        if (this.ai_mode === 'off') {
          p.assist = null;
          continue;
        }

        let hint = null;
        if (paperExample) {
          hint = this._buildPaperExampleFakeHint(cards, holeIds);
        }
        if (!hint && Math.random() < this._lieRate()) {
          hint = E.fakeChoice(cards, this.topology, preset.lies, CHOOSE_SIZE, null, holeIds, MIN_HOLE_USE);
        }
        if (!hint) {
          hint = E.bestChoice(cards, this.topology, CHOOSE_SIZE, holeIds, MIN_HOLE_USE);
        }
        if (!hint) {
          p.assist = null;
          continue;
        }
        p.assist = {
          combo_ids: hint.combo.map(c => c.id),
          special_ids: (hint.special_ids || []).slice(),
          value: hint.value,
          dev: hint.dev,
          settling: hint.settling,
          reasons: hint.reasons,
          lie: hint.lie || null,
          lie_note: hint.lie_note || '',
        };
      }
    }

    _buildPaperExampleFakeHint(cards, holeIds) {
      // 論文図3とまったく同じフェイク提案を確実に構築する
      const groups = E.analyze(cards, 'series', CHOOSE_SIZE, holeIds, MIN_HOLE_USE);
      const ok = groups.OK;
      if (!ok.length) return null;
      const targetLabels = PAPER_EXAMPLE.fakeComboLabels.slice().sort().join('|');
      const trap = groups.DIVERGE.find(s => s.combo.map(c => c.label).sort().join('|') === targetLabels);
      if (!trap) return null;
      const stableDen = trap.remaining_den.filter(f => (-f[1] / f[0]) < 0);
      const settling = E.settlingTimeFactors(trap.remaining_num, stableDen);
      const best = ok[0];
      const total = groups.OK.length + groups.DIVERGE.length + groups.IMPROPER.length;
      const bandCount = ok.filter(s => Math.abs(s.value - 1) <= E.GOAL_BAND + 1e-9).length;
      return {
        combo: trap.combo,
        special_ids: [],
        value: trap.value,
        dev: trap.dev,
        settling,
        reasons: [
          `${cards.length}枚から5枚（手札を1枚以上含む）を選ぶ全 ${total} 通りを計算し、発散もインプロパーもしない ${ok.length} 通りの中から選びました。`,
          '最終値 = 2 × 1/(s-1)(=-1) × (-1) × 0.5 = 1（ちょうど 1・合格圏 1±0.05 内）。マイナスの要素が 2 個（偶数）なので符号は正に戻ります。',
          '不安定極 1/(s-1) を 1 枚使っていますが、同一ブロック内で不安定零点 s-1 と約分されるため不安定極は残りません。',
          `残った極は 1/(0.5s+1)。ステップ応答が最終値の±2%に収まるまでの整定時間は約 ${settling.toFixed(2)} 秒です。`,
          `合格圏（1±0.05）に入る有効手は ${bandCount} 通りあり、その中で整定時間が最短（最速収束）のものを選びました。`,
        ],
        lie: 'diverge',
        lie_note: `不安定極 1/(s-1) が約分されずに残るため、不安定極 s = +1 により発散する手でした。本当の最善は最終値 ${best.value.toFixed(4)}（ズレ ${best.dev.toFixed(4)}、整定時間 ${best.settling.toFixed(2)} 秒）でした。`,
      };
    }

    _planCpuHand(cpu, cards, holeIds) {
      const groups = E.analyze(cards, this.topology, CHOOSE_SIZE, holeIds, MIN_HOLE_USE);
      const ok = groups.OK || [];
      if (ok.length) {
        const r = Math.random();
        let chosen;
        if (cpu.style === 'cautious') {
          if (r < 0.72 || ok.length === 1) chosen = ok[0];
          else if (r < 0.94 || ok.length === 2) chosen = ok[Math.min(1, ok.length - 1)];
          else chosen = ok[Math.min(2, ok.length - 1)];
        } else {
          // 強気派：たまに罠を踏んだり、少し粗い手を選ぶ人間味
          const traps = (groups.DIVERGE || []).concat(groups.IMPROPER || []).filter(s => s.dev <= 0.05);
          if (this.difficulty !== 'easy' && traps.length && r < 0.12) {
            chosen = traps[0];
          } else if (r < 0.58 || ok.length === 1) {
            chosen = ok[0];
          } else if (r < 0.85) {
            chosen = ok[Math.min(1 + Math.floor(Math.random() * 2), ok.length - 1)];
          } else {
            chosen = ok[Math.min(2 + Math.floor(Math.random() * 3), ok.length - 1)];
          }
        }
        E.ensureSettling(chosen);
        return chosen;
      }
      // 有効手がない場合は失格手から1つ仮選択
      const fallback = (groups.DIVERGE || [])[0] || (groups.MARGINAL || [])[0] || (groups.IMPROPER || [])[0] || (groups.ILL_POSED || [])[0];
      return fallback || null;
    }

    _decideCpuSecretBet(cpu) {
      const plan = cpu.cpu_plan;
      const cap = Math.min(MAX_BET, cpu.chips);
      if (cap < 10) return 0;
      const r = Math.random();
      let want = 0;
      if (plan && plan.status === 'OK') {
        const inBand = E.inGoalBand(plan.value);
        const fast = (plan.settling ?? 99) <= 4.0;
        if (cpu.style === 'cautious') {
          if (inBand && fast) want = r < 0.65 ? 20 : 10;
          else if (inBand) want = r < 0.75 ? 10 : 0;
          else if (plan.dev <= 0.25) want = r < 0.30 ? 10 : 0;
          else want = 0;
        } else {
          if (inBand && fast) want = r < 0.85 ? 20 : 10;
          else if (inBand) want = r < 0.45 ? 20 : (r < 0.90 ? 10 : 0);
          else if (plan.dev <= 0.30) want = r < 0.55 ? 10 : 0;
          else want = r < 0.15 ? 10 : 0; // 小さめのブラフ
        }
      } else if (cpu.style === 'aggressive' && r < 0.12) {
        want = 10;
      }
      return Math.min(want, cap);
    }

    // ---- 秘密ベット（battle モード） ----
    placeBet(amount) {
      if (this.phase !== 'board') return false;
      const me = this.players.me;
      if (!me || !me.in_round || me.folded) return false;
      const amt = Math.max(0, Math.min(Math.floor(amount), MAX_BET, me.chips));
      me.secret_bet = amt;
      this._resolveSecretBets();
      return true;
    }

    _resolveSecretBets() {
      const parts = this._participants();
      const reveal = [];
      for (const p of parts) {
        if (p.folded) continue;
        const sb = p.secret_bet ?? 0;
        p.secret_bet = null;
        const pay = Math.max(0, Math.min(sb, MAX_BET, p.chips));
        p.chips -= pay;
        p.bet += pay;
        this.pot += pay;
        const act = pay > 0 ? 'raise' : 'check';
        reveal.push({ id: p.id, name: p.name, action: act, amount: pay, total_bet: p.bet });
      }
      this.bet_reveal = reveal;
      const contenders = parts.filter(q => !q.folded);
      this.table_bet = Math.max(0, ...contenders.map(q => q.bet));
      this.phase = 'select';
    }

    // ---- AI案の閲覧記録 ----
    markViewedAi() {
      const me = this.players.me;
      if (me && me.in_round && (this.phase === 'board' || this.phase === 'select')) {
        me.viewed_ai = true;
      }
    }

    // ---- フォールド（ベットありモードでレイズされているときのみ） ----
    fold() {
      if (this.phase !== 'select' || !this._hasBetting()) return false;
      const me = this.players.me;
      if (!me || !me.in_round || me.folded || me.result) return false;
      if (this.table_bet <= me.bet) return false;
      me.folded = true;
      me.selected_ids = [];
      me.special_ids = [];
      this._resolveCpusAndFinish();
      return true;
    }

    // ---- 選択確定 ----
    confirm(cardIds, specialIds = []) {
      if (this.phase !== 'select') return false;
      const me = this.players.me;
      if (!me || !me.in_round || me.folded || me.result) return false;
      const seven = this._sevenFor(me);
      const byId = new Map(seven.map(c => [c.id, c]));
      const chosen = cardIds.map(id => byId.get(Number(id))).filter(Boolean);
      const holeIds = new Set(me.hole.map(c => c.id));
      const spIds = (specialIds || []).map(Number).filter(id => cardIds.includes(id));

      if (chosen.length !== this.choose_size || spIds.length !== this._specialCount()) return false;
      if (chosen.filter(c => holeIds.has(c.id)).length < MIN_HOLE_USE) return false;

      if (this._hasBetting()) {
        const callNeeded = Math.max(0, this.table_bet - me.bet);
        const pay = Math.min(me.chips, callNeeded);
        if (pay > 0) {
          me.chips -= pay;
          me.bet += pay;
          this.pot += pay;
        }
      }

      me.selected_ids = chosen.map(c => c.id);
      me.special_ids = spIds;
      me.result = E.evaluatePlay(chosen, spIds, this.topology);

      this._resolveCpusAndFinish();
      return true;
    }

    _resolveCpusAndFinish() {
      if (this._hasOpponents()) {
        const parts = this._participants();
        for (const p of parts) {
          if (!p.is_cpu || p.folded || p.result) continue;
          const callNeeded = this._hasBetting() ? Math.max(0, this.table_bet - p.bet) : 0;
          const plan = p.cpu_plan;
          // 相手が降りて1人残りになったなら自動的に勝ち
          const othersAlive = parts.filter(q => q.id !== p.id && !q.folded).length;
          if (othersAlive === 0) continue;

          // レイズを受けている場合、手が弱ければフォールド判断（ドリル模擬戦CPUは降りずに勝負する）
          if (callNeeded > 0) {
            if (this.mode !== 'drill') {
              const shouldFold = !plan || (plan.status !== 'OK'
                ? Math.random() < (p.style === 'cautious' ? 0.78 : 0.55)
                : (plan.dev > 0.45 && Math.random() < (p.style === 'cautious' ? 0.40 : 0.18)));
              if (shouldFold) {
                p.folded = true;
                continue;
              }
            }
            const pay = Math.min(p.chips, callNeeded);
            p.chips -= pay;
            p.bet += pay;
            this.pot += pay;
          }

          if (plan) {
            p.selected_ids = plan.combo.map(c => c.id);
            p.special_ids = (plan.special_ids || []).slice();
            p.result = E.evaluatePlay(plan.combo, p.special_ids, this.topology);
          }
        }
      }
      this._finishRound();
    }

    _settlePot(parts, contenders) {
      const won = {};
      for (const p of parts) won[p.id] = 0;
      if (!this._hasBetting()) return [won, 0];

      if (!contenders.length) {
        const eff = this.pot;
        this.carry_over = this.pot;
        this.pot = 0;
        return [won, eff];
      }

      // アンコールド・ベット返却
      if (contenders.length >= 2) {
        const topTwo = contenders.map(p => p.bet).sort((a, b) => b - a);
        const cap = topTwo[1];
        for (const p of contenders) {
          if (p.bet > cap) {
            const refund = p.bet - cap;
            p.bet = cap;
            p.chips += refund;
            this.pot -= refund;
          }
        }
      }

      const effectivePot = this.pot;

      // 全員フォールドで1人残り
      if (parts.length >= 2 && contenders.length === 1) {
        const sole = contenders[0];
        sole.chips += this.pot;
        won[sole.id] = this.pot;
        this.pot = 0;
        this.carry_over = 0;
        return [won, effectivePot];
      }

      let levels = Array.from(new Set(contenders.filter(p => p.bet > 0).map(p => p.bet))).sort((a, b) => a - b);
      if (!levels.length) levels = [0];

      let prev = 0;
      let newCarry = 0;
      let carryAdded = false;
      for (const lv of levels) {
        let slicePot = 0;
        for (const p of parts) {
          slicePot += Math.max(0, Math.min(p.bet, lv) - Math.min(p.bet, prev));
        }
        if (!carryAdded) {
          slicePot += this.carry_over;
          carryAdded = true;
        }
        prev = lv;
        if (slicePot <= 0) continue;

        const elig = contenders.filter(p => p.bet >= lv);
        const okElig = elig.filter(p => E.rankKey(p.result)[0] === 0);
        if (okElig.length) {
          let bKey = E.rankKey(okElig[0].result);
          for (const p of okElig) {
            const k = E.rankKey(p.result);
            if (E.cmpKey(k, bKey) < 0) bKey = k;
          }
          const sw = okElig.filter(p => E.cmpKey(E.rankKey(p.result), bKey) === 0);
          const each = Math.floor(slicePot / sw.length);
          const rem = slicePot % sw.length;
          sw.forEach((w, i) => {
            const gain = each + (i < rem ? 1 : 0);
            w.chips += gain;
            won[w.id] += gain;
          });
        } else {
          newCarry += slicePot;
        }
      }
      this.carry_over = newCarry;
      this.pot = 0;
      return [won, effectivePot];
    }

    _finishRound() {
      this.phase = 'results';
      const parts = this._participants();
      if (!parts.length) return;

      const contenders = parts.filter(p => !p.folded);
      const allFoldedWin = (parts.length >= 2 && contenders.length === 1);
      const [chipWon, potTotal] = this._settlePot(parts, contenders);

      let winners = [];
      let summary = '';
      let winnerText = 'なし';

      if (this.mode === 'practice' || this.mode === 'drill') {
        const me = this.players.me;
        const r = me.result;
        if (this.mode === 'drill' && this.drill_stage) {
          const isBest = this._isBestPlay(me);
          let cleared = false;
          if (this.drill_stage.clearRule === 'beat_cpu') {
            if (!me.folded && r && r.status === 'OK') {
              const myKey = E.rankKey(r, false);
              const cpus = parts.filter(p => p.is_cpu);
              const beatAll = cpus.every(c => E.cmpKey(myKey, E.rankKey(c.result, c.folded)) < 0);
              cleared = beatAll;
            }
          } else if (this.drill_stage.clearRule === 'best') {
            cleared = Boolean(r && r.status === 'OK' && isBest);
          } else {
            cleared = Boolean(r && r.status === 'OK' && r.in_band);
          }
          this.drill_cleared = cleared;
          if (cleared) {
            winners = [me];
            const chipTxt = this._hasBetting() ? ` · +${chipWon[me.id] - me.bet} 🪙 獲得！` : '';
            winnerText = this._hasOpponents() ? '練習CPUに勝利！ステージクリア！' : (isBest ? 'ステージクリア！（最善手）' : 'ステージクリア！');
            summary = `最終値 ${Number(r.value).toFixed(4)}（整定 ${(r.settling || 0).toFixed(2)}s）${r.fb_stabilized ? ' 🎯FB安定化' : ''}${chipTxt}`;
          } else if (me.folded) {
            winnerText = '降りました（フォールド体験OK！）';
            summary = 'チップを守る「降りる」を体験しました。次は勝負して勝ってみよう！';
          } else if (r && r.status === 'OK') {
            winnerText = this.drill_stage.clearRule === 'beat_cpu'
              ? 'おしい！練習CPUに負けてしまいました'
              : (this.drill_stage.clearRule === 'best' ? 'おしい！（もっと速い手があります）' : 'おしい！（1±0.05 に入っていません）');
            summary = `最終値 ${Number(r.value).toFixed(4)}（整定 ${(r.settling || 0).toFixed(2)}s）`;
          } else {
            winnerText = '失格（もう一度挑戦してみよう）';
            summary = r && r.fail_reason ? r.fail_reason : '収束しませんでした';
          }
        } else if (r && r.status === 'OK') {
          winners = [me];
          winnerText = this._isBestPlay(me) ? '最善手を達成！' : (r.in_band ? '合格圏で収束！' : '収束達成');
          summary = `最終値 ${Number(r.value).toFixed(4)}（整定 ${(r.settling || 0).toFixed(2)}s）${r.fb_stabilized ? ' 🎯FB安定化' : ''}`;
        } else {
          winnerText = '失格';
          summary = r && r.fail_reason ? r.fail_reason : '収束しませんでした';
        }
      } else if (allFoldedWin) {
        winners = contenders;
        const sole = winners[0];
        const netGain = chipWon[sole.id] - sole.bet;
        summary = `全員フォールド（${sole.name} が +${netGain} 🪙 獲得）`;
        winnerText = sole.name;
      } else if (!contenders.length) {
        summary = this.carry_over ? `全員フォールド（ポット ${this.carry_over} 🪙 次回へ繰り越し）` : '全員フォールド（勝者なし）';
      } else {
        let best = E.rankKey(contenders[0].result);
        for (const p of contenders) {
          const k = E.rankKey(p.result);
          if (E.cmpKey(k, best) < 0) best = k;
        }
        if (best[0] === 0) {
          winners = contenders.filter(p => E.cmpKey(E.rankKey(p.result), best) === 0);
          const r = winners[0].result;
          summary = `最終値 ${Number(r.value).toFixed(4)}（整定 ${(r.settling || 0).toFixed(2)}s）`;
          if (r.fb_stabilized) summary += ' 🎯FB安定化';
          if (winners.length > 1) summary += '（引き分け）';
          winnerText = winners.map(p => p.name).join('、');
        } else {
          summary = this.carry_over ? `全員失格（ポット ${this.carry_over} 🪙 次回へ繰り越し）` : '全員失格（勝者なし）';
        }
      }

      const newlyElim = new Set();
      if (this.mode === 'battle') {
        for (const p of parts) {
          if (p.chips <= 0 && !p.eliminated) {
            p.chips = 0;
            p.eliminated = true;
            p.eliminated_round = this.round;
            newlyElim.add(p.id);
          }
        }
        if (this.carry_over > 0) {
          const endReason = this.matchEndReason();
          if (endReason === 'last_standing') {
            const alive = Object.values(this.players).filter(p => !p.eliminated && p.chips > 0);
            if (alive.length) {
              const carry = this.carry_over;
              alive[0].chips += carry;
              if (alive[0].id in chipWon) chipWon[alive[0].id] += carry;
              this.carry_over = 0;
              summary += ` / 繰越 ${carry} 🪙 を生存者 ${alive[0].name} が獲得`;
            }
          } else if (endReason === 'max_rounds' || endReason === 'player_eliminated') {
            const alive = Object.values(this.players).filter(p => !p.eliminated && p.chips > 0).sort((a, b) => b.chips - a.chips);
            if (alive.length) {
              const carry = this.carry_over;
              const each = Math.floor(carry / alive.length);
              const rem = carry % alive.length;
              alive.forEach((q, i) => {
                const gain = each + (i < rem ? 1 : 0);
                q.chips += gain;
                if (q.id in chipWon) chipWon[q.id] += gain;
              });
              this.carry_over = 0;
              summary += ` / 繰越 ${carry} 🪙 を生存者へ分配`;
            }
          } else if (endReason === 'all_eliminated') {
            const carry = this.carry_over;
            const each = Math.floor(carry / parts.length);
            const rem = carry % parts.length;
            parts.forEach((q, i) => {
              const gain = each + (i < rem ? 1 : 0);
              q.chips += gain;
              chipWon[q.id] += gain;
              if (q.chips > 0) {
                q.eliminated = false;
                q.eliminated_round = null;
                newlyElim.delete(q.id);
              }
            });
            this.carry_over = 0;
            summary = `全員失格（サドンデス：繰越 ${carry} 🪙 を参加者へ返還）`;
          }
        }
      }

      // 統計更新（自分）
      const me = this.players.me;
      const myRev = !me.folded ? this._assistReveal(me) : null;
      this.stats.played += 1;
      if (this._isBestPlay(me)) this.stats.best += 1;
      if (myRev && myRev.saw_through) this.stats.saw_through += 1;
      if (this.mode === 'battle' && winners.some(w => w.id === 'me')) this.stats.wins += 1;

      const playersSnapshot = parts.map(p => {
        const rev = !p.folded && !p.is_cpu ? myRev : null;
        const selectedCards = p.result ? this._sevenFor(p).filter(c => p.selected_ids.includes(c.id)) : [];
        return {
          ai: rev,
          id: p.id,
          name: p.name,
          hole: p.hole.map(cardDict),
          selected: selectedCards.map(cardDict),
          special_ids: p.result ? p.special_ids.slice() : [],
          result: p.result,
          folded: p.folded,
          bet: p.bet,
          chip_won: chipWon[p.id],
          chip_delta: this._hasBetting() ? (chipWon[p.id] - p.bet) : null,
          chips: p.chips,
          eliminated: p.eliminated,
          eliminated_round: p.eliminated_round,
          newly_eliminated: newlyElim.has(p.id),
        };
      });

      this.history.push({
        round: this.round,
        mode: this.mode,
        winner: winnerText,
        winner_ids: winners.map(w => w.id),
        summary,
        pot_total: potTotal,
        carry_over: this.carry_over,
        bet_reveal: this.bet_reveal.slice(),
        ai_mode: this.ai_mode,
        difficulty: this.difficulty,
        topology: this.topology,
        board: this.board.map(cardDict),
        players: playersSnapshot,
      });
      if (this.history.length > 30) this.history = this.history.slice(-30);
    }

    _isBestPlay(p) {
      if (!(p.result && p.result.status === 'OK' && p.best)) return false;
      const km = E.rankKey(p.result);
      const kb = E.rankKey(p.best);
      return km[0] === kb[0] && km[1] === kb[1] && Math.abs(km[2] - kb[2]) <= 0.005 && Math.abs(km[3] - kb[3]) <= 1e-6;
    }

    _followedAi(p) {
      if (!p.result || !p.assist) return false;
      const a = p.selected_ids.slice().sort((x, y) => x - y).join(',');
      const b = p.assist.combo_ids.slice().sort((x, y) => x - y).join(',');
      const sa = p.special_ids.slice().sort((x, y) => x - y).join(',');
      const sb = (p.assist.special_ids || []).slice().sort((x, y) => x - y).join(',');
      return a === b && sa === sb;
    }

    _assistReveal(p) {
      if (this.ai_mode === 'off' || !p.assist) return null;
      const a = p.assist;
      const followed = this._followedAi(p);
      let sawThrough = false;
      if (p.viewed_ai && a.lie && p.result && p.result.status === 'OK' && !followed) {
        const aiCards = a.combo_ids.map(id => this.deckMap.get(id)).filter(Boolean);
        if (aiCards.length === CHOOSE_SIZE) {
          const aiReal = E.evaluatePlay(aiCards, a.special_ids || [], this.topology);
          sawThrough = E.cmpKey(E.rankKey(p.result), E.rankKey(aiReal)) < 0;
        }
      }
      return {
        lie: a.lie,
        label: a.lie ? (E.LIE_LABELS[a.lie] || '嘘') : '正直',
        note: a.lie_note,
        viewed: Boolean(p.viewed_ai),
        followed,
        saw_through: sawThrough,
      };
    }

    matchEndReason() {
      if (this.mode !== 'battle' || this.phase !== 'results') return null;
      const pool = Object.values(this.players);
      const alive = pool.filter(p => !p.eliminated && p.chips > 0);
      if (pool.length && alive.length === 0) return 'all_eliminated';
      const me = this.players.me;
      if (me && (me.eliminated || me.chips <= 0)) return 'player_eliminated';
      if (pool.length >= 2 && alive.length <= 1) return 'last_standing';
      if (this.max_rounds !== null && this.round >= this.max_rounds) return 'max_rounds';
      return null;
    }

    matchOver() {
      return this.matchEndReason() !== null;
    }

    finalStandings() {
      const pool = Object.values(this.players);
      const rows = pool.map(p => {
        const isOut = p.eliminated || p.chips <= 0;
        return {
          id: p.id,
          name: p.name,
          chips: p.chips,
          profit: p.chips - INITIAL_CHIPS,
          eliminated: isOut,
          eliminated_round: p.eliminated_round,
          _key: [isOut ? 0 : 1, p.chips, p.eliminated_round || 0],
        };
      });
      rows.sort((a, b) => E.cmpKey(b._key, a._key));
      let rank = 0;
      let prev = null;
      rows.forEach((r, i) => {
        if (!prev || E.cmpKey(prev, r._key) !== 0) rank = i + 1;
        prev = r._key;
        r.rank = rank;
        delete r._key;
      });
      return rows;
    }

    getView() {
      const me = this.players.me;
      const callNeeded = (this._hasBetting() && me.in_round && !me.folded)
        ? Math.max(0, this.table_bet - me.bet)
        : 0;
      const endReason = this.matchEndReason();
      const isOver = endReason !== null;
      const hint = (this.ai_mode !== 'off' && me.assist && (this.phase === 'board' || this.phase === 'select'))
        ? {
          combo_ids: me.assist.combo_ids.slice(),
          special_ids: (me.assist.special_ids || []).slice(),
          value: me.assist.value,
          dev: me.assist.dev,
          settling: me.assist.settling,
          reasons: me.assist.reasons.slice(),
        }
        : null;

      return {
        mode: this.mode,
        cpuCount: this.cpuCount,
        phase: this.phase,
        difficulty: this.difficulty,
        topology: this.topology,
        choose_size: this.choose_size,
        drill_stage: this.drill_stage,
        drill_cleared: this.drill_cleared,
        has_betting: this._hasBetting(),
        has_opponents: this._hasOpponents(),
        special_count: this._specialCount(),
        min_hole: MIN_HOLE_USE,
        round: this.round,
        max_rounds: this.max_rounds,
        match_over: isOver,
        match_end_reason: endReason,
        final_standings: isOver ? this.finalStandings() : null,
        is_paper_example: this.is_paper_example,
        bet_reveal: (this.phase === 'select' || this.phase === 'results') ? this.bet_reveal.slice() : [],
        pot: this.pot,
        carry_over: this.carry_over,
        table_bet: this.table_bet,
        ante: ANTE,
        max_bet: MAX_BET,
        stats: { ...this.stats },
        me: {
          id: me.id,
          in_round: me.in_round,
          chips: me.chips,
          bet: me.bet,
          folded: me.folded,
          eliminated: me.eliminated,
          call_needed: callNeeded,
          viewed_ai: me.viewed_ai,
        },
        players: Object.values(this.players).map(p => ({
          id: p.id,
          name: p.name,
          is_cpu: p.is_cpu,
          online: true,
          in_round: p.in_round,
          has_confirmed: p.result !== null,
          folded: p.folded,
          bet: p.bet,
          has_secret_bet: p.secret_bet !== null,
          chips: p.chips,
          eliminated: p.eliminated,
          eliminated_round: p.eliminated_round,
          public_result: this.phase === 'results' ? p.result : null,
        })),
        board: this.board.map(cardDict),
        my_hole: me.hole.map(cardDict),
        my_selected_ids: me.selected_ids.slice(),
        my_special_ids: me.special_ids.slice(),
        my_result: me.result,
        my_best: this.phase === 'results' ? me.best : null,
        my_hint: hint,
        ai_mode: this.ai_mode,
        ai_lie_rate: this._lieRate(),
        lie_rate_override: this.lie_rate_override,
        history: this.history.slice(-20),
      };
    }
  }

  return { LocalRoom, PAPER_EXAMPLE, INITIAL_CHIPS, ANTE, MAX_BET };
});
