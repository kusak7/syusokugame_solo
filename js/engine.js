/* ============================================================================
 * 収束バトル — 制御理論計算・評価・フェイクアシスト生成エンジン（純JS版）
 * response.py / engine.py / topology.py の完全移植（サーバー・Pyodide不要）
 * ============================================================================ */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.CBEngine = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const SETTLE_BAND = 0.02; // 整定時間の許容幅（±2%）
  const GOAL_BAND = 0.05;   // 定常値の合格許容幅（1±0.05 = 0.95〜1.05）
  const POLE_EPS = 1e-7;    // 虚軸判定の許容誤差
  const CHOOSE_SIZE_DEFAULT = 5;

  const TOPOLOGIES = {
    series: { label: '1ブロック（積）', special: 0, slot: '' },
    parallel: { label: '1ブロック（積＋和）', special: 2, slot: '和の項' },
    feedback: { label: 'フィードバック', special: 1, slot: 'フィードバック H' },
  };

  const DIFFICULTY_PRESETS = {
    easy: { label: '初級', board_size: 5, topology: 'series', lie_rate: 0.50, lies: ['diverge', 'improper', 'calc_mistake', 'extreme_val', 'extreme_slow'] },
    normal: { label: '中級', board_size: 5, topology: 'parallel', lie_rate: 0.50, lies: ['diverge', 'improper', 'calc_mistake', 'extreme_val', 'extreme_slow'] },
    hard: { label: '上級', board_size: 5, topology: 'feedback', lie_rate: 0.50, lies: ['diverge', 'improper', 'calc_mistake', 'extreme_val', 'extreme_slow'] },
  };

  const LIE_LABELS = {
    diverge: '失格の罠：発散・不安定',
    improper: '失格の罠：次数・非良設定',
    calc_mistake: '1ステップ誤算の嘘',
    extreme_val: '極端な嘘：最悪の最終値',
    extreme_slow: '極端な嘘：最遅の収束',
    near: '惜しい手',
    fudge: '計算のごまかし',
  };

  const LIE_CATEGORY = {
    diverge: 'disqualify',
    improper: 'disqualify',
    calc_mistake: 'calc',
    extreme_val: 'extreme',
    extreme_slow: 'extreme',
    near: 'other',
    fudge: 'other',
  };

  function pickLieByCategory(options, rng) {
    const byCat = new Map();
    for (const opt of options) {
      const cat = LIE_CATEGORY[opt[0]] || 'other';
      if (!byCat.has(cat)) byCat.set(cat, []);
      byCat.get(cat).push(opt);
    }
    const cats = Array.from(byCat.keys());
    const chosenCat = rng.choice(cats);
    return rng.choice(byCat.get(chosenCat));
  }

  // デッキの全カード定義（52枚・20種類 — engine.py と完全一致）
  const CARD_POOL_DEF = [
    // --- ゲイン (19枚: 8種類) ---
    ['[ 4 ]', 4.0, [1], [1], 'gain'], ['[ 4 ]', 4.0, [1], [1], 'gain'],
    ['[ 0.25 ]', 0.25, [1], [1], 'gain'], ['[ 0.25 ]', 0.25, [1], [1], 'gain'],
    ['[ 2 ]', 2.0, [1], [1], 'gain'], ['[ 2 ]', 2.0, [1], [1], 'gain'], ['[ 2 ]', 2.0, [1], [1], 'gain'],
    ['[ 0.5 ]', 0.5, [1], [1], 'gain'], ['[ 0.5 ]', 0.5, [1], [1], 'gain'], ['[ 0.5 ]', 0.5, [1], [1], 'gain'],
    ['[ 1.5 ]', 1.5, [1], [1], 'gain'], ['[ 1.5 ]', 1.5, [1], [1], 'gain'], ['[ 1.5 ]', 1.5, [1], [1], 'gain'],
    ['[ 0.7 ]', 0.7, [1], [1], 'gain'], ['[ 0.7 ]', 0.7, [1], [1], 'gain'],
    ['[ 1.25 ]', 1.25, [1], [1], 'gain'], ['[ 1.25 ]', 1.25, [1], [1], 'gain'],
    ['[ 0.8 ]', 0.8, [1], [1], 'gain'], ['[ 0.8 ]', 0.8, [1], [1], 'gain'],
    // --- 符号反転 (2枚) ---
    ['[ -1 ] 符号反転', -1.0, [1], [1], 'curse'], ['[ -1 ] 符号反転', -1.0, [1], [1], 'curse'],
    // --- 安定極 (18枚: 5種類) ---
    ['1/(0.2s+1)', 1.0, [1], [0.2, 1], 'pole'], ['1/(0.2s+1)', 1.0, [1], [0.2, 1], 'pole'],
    ['1/(0.5s+1)', 1.0, [1], [0.5, 1], 'pole'], ['1/(0.5s+1)', 1.0, [1], [0.5, 1], 'pole'],
    ['1/(0.5s+1)', 1.0, [1], [0.5, 1], 'pole'], ['1/(0.5s+1)', 1.0, [1], [0.5, 1], 'pole'],
    ['1/(s+1)', 1.0, [1], [1, 1], 'pole'], ['1/(s+1)', 1.0, [1], [1, 1], 'pole'],
    ['1/(s+1)', 1.0, [1], [1, 1], 'pole'], ['1/(s+1)', 1.0, [1], [1, 1], 'pole'],
    ['1/(2s+1)', 1.0, [1], [2, 1], 'pole'], ['1/(2s+1)', 1.0, [1], [2, 1], 'pole'],
    ['1/(2s+1)', 1.0, [1], [2, 1], 'pole'], ['1/(2s+1)', 1.0, [1], [2, 1], 'pole'],
    ['1/(5s+1)', 1.0, [1], [5, 1], 'pole'], ['1/(5s+1)', 1.0, [1], [5, 1], 'pole'],
    ['1/(5s+1)', 1.0, [1], [5, 1], 'pole'], ['1/(5s+1)', 1.0, [1], [5, 1], 'pole'],
    // --- 零点 (6枚: 4種類) ---
    ['0.5s+1', 1.0, [0.5, 1], [1], 'zero'],
    ['s+1', 1.0, [1, 1], [1], 'zero'], ['s+1', 1.0, [1, 1], [1], 'zero'],
    ['2s+1', 1.0, [2, 1], [1], 'zero'], ['2s+1', 1.0, [2, 1], [1], 'zero'],
    ['5s+1', 1.0, [5, 1], [1], 'zero'],
    // --- 不安定極 (3枚) と不安定零点 (4枚) ---
    ['1/(s-1) 不安定極', 1.0, [1], [1, -1], 'mine'],
    ['1/(s-1) 不安定極', 1.0, [1], [1, -1], 'mine'],
    ['1/(s-1) 不安定極', 1.0, [1], [1, -1], 'mine'],
    ['s-1 不安定零点', 1.0, [1, -1], [1], 'disarm'],
    ['s-1 不安定零点', 1.0, [1, -1], [1], 'disarm'],
    ['s-1 不安定零点', 1.0, [1, -1], [1], 'disarm'],
    ['s-1 不安定零点', 1.0, [1, -1], [1], 'disarm'],
  ];

  function buildDeck() {
    return CARD_POOL_DEF.map((c, i) => ({
      id: i,
      label: c[0],
      K: c[1],
      num: c[2].slice(),
      den: c[3].slice(),
      kind: c[4],
    }));
  }

  // --------------------------------------------------------------------------
  // 数値フォーマット・ユーティリティ
  // --------------------------------------------------------------------------
  function roundDec(x, d) {
    const f = Math.pow(10, d);
    return Math.round(x * f) / f;
  }

  function fmtG(x, sig) {
    if (!Number.isFinite(x)) return String(x);
    if (Object.is(x, -0) || Math.abs(x) === 0) return '0';
    const s = sig ? Number(x).toPrecision(sig) : String(Number(x.toPrecision(12)));
    if (s.includes('e') || s.includes('E')) {
      return s.replace(/(\.\d*?[1-9])0+(e)/i, '$1$2').replace(/\.0+(e)/i, '$1');
    }
    if (s.includes('.')) {
      return s.replace(/0+$/, '').replace(/\.$/, '');
    }
    return s;
  }

  function fmtNum(x) {
    const s = fmtG(x, 4);
    return x < 0 ? `(${s})` : s;
  }

  function factorText(f, isPole) {
    const [a, b] = f;
    const sPart = a === 1 ? 's' : `${fmtG(a, 6)}s`;
    const expr = `${sPart}${b >= 0 ? '+' : '-'}${fmtG(Math.abs(b), 6)}`;
    return isPole ? `1/(${expr})` : expr;
  }

  function combinations(arr, k) {
    const out = [];
    if (k === 0) return [[]];
    if (k > arr.length) return out;
    const cur = new Array(k);
    function rec(start, depth) {
      if (depth === k) {
        out.push(cur.slice());
        return;
      }
      const limit = arr.length - (k - depth);
      for (let i = start; i <= limit; i++) {
        cur[depth] = arr[i];
        rec(i + 1, depth + 1);
      }
    }
    rec(0, 0);
    return out;
  }

  function defaultRng() {
    return {
      random: () => Math.random(),
      choice: arr => arr[Math.floor(Math.random() * arr.length)],
      weightedChoice: (items, weights) => {
        const total = weights.reduce((a, b) => a + b, 0);
        let r = Math.random() * total;
        for (let i = 0; i < items.length; i++) {
          r -= weights[i];
          if (r <= 0) return items[i];
        }
        return items[items.length - 1];
      },
    };
  }

  // --------------------------------------------------------------------------
  // 多項式（係数は高次から：NumPy 互換）＆ 複素根計算
  // --------------------------------------------------------------------------
  function trim(p) {
    if (!p || !p.length) return [0.0];
    let scale = 0;
    for (let i = 0; i < p.length; i++) {
      const a = Math.abs(p[i]);
      if (a > scale) scale = a;
    }
    if (scale === 0) return [0.0];
    const thresh = scale * 1e-12;
    let first = 0;
    while (first < p.length && Math.abs(p[first]) <= thresh) first++;
    if (first >= p.length) return [0.0];
    return Array.from(p.slice(first), Number);
  }

  function degree(p) {
    const t = trim(p);
    return (t.length === 1 && t[0] === 0) ? -1 : t.length - 1;
  }

  function polyMulHi(a, b) {
    const out = new Array(a.length + b.length - 1).fill(0);
    for (let i = 0; i < a.length; i++) {
      const ai = a[i];
      if (ai === 0) continue;
      for (let j = 0; j < b.length; j++) out[i + j] += ai * b[j];
    }
    return out;
  }

  function polyAddHi(a, b) {
    const n = Math.max(a.length, b.length);
    const out = new Array(n).fill(0);
    const oa = n - a.length;
    const ob = n - b.length;
    for (let i = 0; i < a.length; i++) out[oa + i] += a[i];
    for (let i = 0; i < b.length; i++) out[ob + i] += b[i];
    return out;
  }

  function polyValHi(p, x) {
    let v = 0;
    for (let i = 0; i < p.length; i++) v = v * x + p[i];
    return v;
  }

  function polyDivLinear(p, r) {
    // (s - r) で割った商（合成除法）
    const q = new Array(p.length - 1);
    let acc = p[0];
    q[0] = acc;
    for (let i = 1; i < p.length - 1; i++) {
      acc = acc * r + p[i];
      q[i] = acc;
    }
    return q;
  }

  function vanishes(p, r) {
    let scale = 0;
    const ar = Math.abs(r);
    let pow = 1;
    for (let i = p.length - 1; i >= 0; i--) {
      scale += Math.abs(p[i]) * pow;
      pow *= ar;
    }
    if (scale === 0) scale = 1;
    return Math.abs(polyValHi(p, r)) <= 1e-9 * scale;
  }

  // 複素根配列 [[re, im], ...] から実係数のモニック多項式を作る（np.real(np.poly(roots)) 互換）
  function polyFromComplexRoots(roots) {
    let poly = [[1, 0]];
    for (const [rr, ri] of roots) {
      const next = Array.from({ length: poly.length + 1 }, () => [0, 0]);
      for (let i = 0; i < poly.length; i++) {
        const [pr, pi] = poly[i];
        next[i][0] += pr;
        next[i][1] += pi;
        // -(rr + i*ri) * (pr + i*pi)
        next[i + 1][0] -= (pr * rr - pi * ri);
        next[i + 1][1] -= (pr * ri + pi * rr);
      }
      poly = next;
    }
    return poly.map(c => c[0]);
  }

  // 複素数演算（[re, im]）
  function cDiv(ar, ai, br, bi) {
    const d = br * br + bi * bi;
    if (d === 0) return [0, 0];
    return [(ar * br + ai * bi) / d, (ai * br - ar * bi) / d];
  }

  function cEvalAndDeriv(p, zr, zi) {
    let pr = p[0], pi = 0;
    let dr = 0, di = 0;
    for (let i = 1; i < p.length; i++) {
      const ndr = dr * zr - di * zi + pr;
      const ndi = dr * zi + di * zr + pi;
      dr = ndr; di = ndi;
      const npr = pr * zr - pi * zi + p[i];
      const npi = pr * zi + pi * zr;
      pr = npr; pi = npi;
    }
    return [pr, pi, dr, di];
  }

  // 実多項式（高次から、次数 <= 5 想定）の複素根を Aberth-Ehrlich 法で求める
  function polesOf(den) {
    let d = trim(den);
    if (d.length <= 1) return [];

    const out = [];
    // 原点根 s = 0 を先に抜く
    while (d.length > 1 && Math.abs(d[d.length - 1]) === 0) {
      out.push([0, 0]);
      d = d.slice(0, d.length - 1);
    }
    const n = d.length - 1;
    if (n === 0) return out;
    if (n === 1) {
      out.push([-d[1] / d[0], 0]);
      return out;
    }
    if (n === 2) {
      const a = d[0], b = d[1], c = d[2];
      const disc = b * b - 4 * a * c;
      if (disc >= 0) {
        const sq = Math.sqrt(disc);
        out.push([(-b - sq) / (2 * a), 0], [(-b + sq) / (2 * a), 0]);
      } else {
        const sq = Math.sqrt(-disc);
        out.push([-b / (2 * a), -sq / (2 * a)], [-b / (2 * a), sq / (2 * a)]);
      }
      return out;
    }

    // モニック化
    const lead = d[0];
    const p = d.map(c => c / lead);

    // 初期配置（重心 -p[1]/n を中心、Cauchy 上界半径の非対称円周上）
    const center = -p[1] / n;
    let radius = 0;
    for (let i = 1; i <= n; i++) {
      const v = Math.pow(Math.abs(p[i]), 1 / i);
      if (v > radius) radius = v;
    }
    radius = Math.max(0.5, 1.2 * radius);

    const z = [];
    for (let k = 0; k < n; k++) {
      const ang = (2 * Math.PI * k) / n + 0.137123;
      const r = radius * (1 + 0.03 * ((k % 3) - 1));
      z.push([center + r * Math.cos(ang), r * Math.sin(ang)]);
    }

    const maxIter = 500;
    for (let iter = 0; iter < maxIter; iter++) {
      let maxStep = 0;
      for (let i = 0; i < n; i++) {
        const [zr, zi] = z[i];
        const [pr, pi, dr, di] = cEvalAndDeriv(p, zr, zi);
        const pMag = Math.hypot(pr, pi);
        if (pMag < 1e-14) continue;

        let wr, wi;
        if (Math.hypot(dr, di) < 1e-15) {
          wr = 1e-3; wi = 1e-3;
        } else {
          [wr, wi] = cDiv(pr, pi, dr, di);
        }

        let sr = 0, si = 0;
        for (let j = 0; j < n; j++) {
          if (j === i) continue;
          const dx = zr - z[j][0];
          const dy = zi - z[j][1];
          const denom = dx * dx + dy * dy;
          if (denom > 1e-30) {
            sr += dx / denom;
            si -= dy / denom;
          }
        }

        // step = w / (1 - w * s)
        const wsr = wr * sr - wi * si;
        const wsi = wr * si + wi * sr;
        const [stepR, stepI] = cDiv(wr, wi, 1 - wsr, -wsi);

        z[i][0] -= stepR;
        z[i][1] -= stepI;
        const stepMag = Math.hypot(stepR, stepI);
        if (stepMag > maxStep) maxStep = stepMag;
      }
      if (maxStep < 1e-13) break;
    }

    for (const r of z) out.push(r);
    return out;
  }

  function cleanPoles(poles) {
    const out = poles.map(p => {
      let re = p[0], im = p[1];
      const mag = Math.hypot(re, im);
      if (Math.abs(im) <= 1e-4 * Math.max(1.0, mag)) im = 0.0;
      return [re, im];
    });
    out.sort((a, b) => {
      const ra = roundDec(a[0], 6), rb = roundDec(b[0], 6);
      if (ra !== rb) return ra - rb;
      return a[1] - b[1];
    });
    return out;
  }

  function classifyPoles(poles) {
    if (poles.some(p => p[0] > POLE_EPS)) return 'DIVERGE_RHP';
    const imagAxis = poles.filter(p => Math.abs(p[0]) <= POLE_EPS);
    if (!imagAxis.length) return 'OK';
    for (let i = 0; i < imagAxis.length; i++) {
      for (let j = i + 1; j < imagAxis.length; j++) {
        if (Math.hypot(imagAxis[i][0] - imagAxis[j][0], imagAxis[i][1] - imagAxis[j][1]) < 1e-4) {
          return 'DIVERGE_MULTI_IMAG';
        }
      }
    }
    if (imagAxis.some(p => Math.hypot(p[0], p[1]) <= 1e-5)) return 'DIVERGE_ORIGIN';
    return 'MARGINAL';
  }

  // --------------------------------------------------------------------------
  // 厳密ステップ応答 & 整定時間（response.py 互換・フラットTypedArray高速化）
  // --------------------------------------------------------------------------
  function matMulFlat(A, B, m) {
    const C = new Float64Array(m * m);
    for (let i = 0; i < m; i++) {
      const iOff = i * m;
      for (let k = 0; k < m; k++) {
        const aik = A[iOff + k];
        if (aik === 0) continue;
        const kOff = k * m;
        for (let j = 0; j < m; j++) C[iOff + j] += aik * B[kOff + j];
      }
    }
    return C;
  }

  function expmFlat(M, m) {
    let norm = 0;
    for (let i = 0; i < m; i++) {
      let row = 0;
      const off = i * m;
      for (let j = 0; j < m; j++) row += Math.abs(M[off + j]);
      if (row > norm) norm = row;
    }
    const s = norm <= 0.25 ? 0 : Math.ceil(Math.log2(norm / 0.25));
    const inv = Math.pow(2, -s);
    const X = new Float64Array(m * m);
    for (let i = 0; i < X.length; i++) X[i] = M[i] * inv;

    let E = new Float64Array(m * m);
    let term = new Float64Array(m * m);
    for (let i = 0; i < m; i++) {
      E[i * m + i] = 1;
      term[i * m + i] = 1;
    }
    for (let k = 1; k <= 18; k++) {
      term = matMulFlat(term, X, m);
      const invK = 1 / k;
      for (let i = 0; i < term.length; i++) {
        term[i] *= invK;
        E[i] += term[i];
      }
    }
    for (let i = 0; i < s; i++) E = matMulFlat(E, E, m);
    return E;
  }

  function stateSpaceHi(num, den) {
    const n = den.length - 1;
    const d0 = den[0];
    const a = den.map(v => v / d0);
    const b = new Array(n + 1).fill(0);
    const offset = n + 1 - num.length;
    for (let i = 0; i < num.length; i++) b[offset + i] = num[i] / d0;
    const d = b[0];
    const c = new Float64Array(n);
    for (let i = 0; i < n; i++) c[i] = b[n - i] - d * a[n - i];

    const A = new Float64Array(n * n);
    for (let i = 0; i < n - 1; i++) A[i * n + (i + 1)] = 1;
    for (let j = 0; j < n; j++) A[(n - 1) * n + j] = -a[n - j];
    const B = new Float64Array(n);
    B[n - 1] = 1;
    return { n, A, B, c, d };
  }

  function stepResponseHi(numIn, denIn, tEnd, steps) {
    const num = trim(numIn);
    const den = trim(denIn);
    const n = den.length - 1;
    const y = new Float64Array(steps + 1);
    if (n === 0 || (num.length === 1 && num[0] === 0)) {
      const val = (den.length === 1 && den[0] !== 0) ? (num[0] / den[0]) : 0;
      y.fill(val);
      return y;
    }

    const { A, B, c, d } = stateSpaceHi(num, den);
    const dt = tEnd / steps;
    const m = n + 1;
    const M = new Float64Array(m * m);
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) M[i * m + j] = A[i * n + j] * dt;
      M[i * m + n] = B[i] * dt;
    }
    const E = expmFlat(M, m);

    const x = new Float64Array(n);
    const nx = new Float64Array(n);
    y[0] = d;
    for (let step = 1; step <= steps; step++) {
      for (let i = 0; i < n; i++) {
        const off = i * m;
        let v = E[off + n];
        for (let j = 0; j < n; j++) v += E[off + j] * x[j];
        nx[i] = v;
      }
      let out = d;
      for (let i = 0; i < n; i++) {
        x[i] = nx[i];
        out += c[i] * x[i];
      }
      y[step] = out;
    }
    return y;
  }

  const _settlingCache = new Map();

  function _cacheKey(num, den) {
    const n0 = Math.abs(num[0]) > 0 ? num[0] : 1.0;
    const d0 = den[0];
    const nn = num.map(c => roundDec(c / n0, 9) + 0.0);
    const dn = den.map(c => roundDec(c / d0, 9) + 0.0);
    return JSON.stringify([nn, dn]);
  }

  function settlingTimePoly(numIn, denIn) {
    const num = trim(numIn);
    const den = trim(denIn);
    const n = den.length - 1;
    if (n === 0 || (num.length === 1 && num[0] === 0)) return 0.0;

    const key = _cacheKey(num, den);
    if (_settlingCache.has(key)) return _settlingCache.get(key);

    const d0 = den[0];
    const numN = num.map(v => v / d0);
    const denN = den.map(v => v / d0);
    const finalVal = polyValHi(numN, 0) / polyValHi(denN, 0);

    const poles = polesOf(denN);
    let sigma = Infinity;
    let wmax = 0;
    for (const p of poles) {
      const s = -p[0];
      if (s < sigma) sigma = s;
      const w = Math.hypot(p[0], p[1]);
      if (w > wmax) wmax = w;
    }
    if (!(sigma > 0) || !Number.isFinite(sigma)) return 0.0;

    let tEnd = (10.0 + 3.0 * n) / sigma;
    let result = tEnd;
    for (let attempt = 0; attempt < 4; attempt++) {
      const steps = Math.min(6000, Math.max(1000, Math.floor(tEnd * wmax * 12)));
      const y = stepResponseHi(numN, denN, tEnd, steps);

      let ref = Math.abs(finalVal);
      if (ref <= 1e-12) {
        let peak = 0;
        for (let i = 0; i < y.length; i++) {
          const a = Math.abs(y[i]);
          if (a > peak) peak = a;
        }
        ref = peak;
      }
      if (ref <= 1e-12) {
        result = 0.0;
        break;
      }

      const band = SETTLE_BAND * ref;
      let last = -1;
      for (let i = steps; i >= 0; i--) {
        if (Math.abs(y[i] - finalVal) - band > 0) {
          last = i;
          break;
        }
      }
      if (last === -1) {
        result = 0.0;
        break;
      }
      if (last < steps - 1) {
        const e0 = Math.abs(y[last] - finalVal) - band;
        const e1 = Math.abs(y[last + 1] - finalVal) - band;
        const dt = tEnd / steps;
        result = (last + e0 / (e0 - e1)) * dt;
        break;
      }
      tEnd *= 2.0;
    }

    result = roundDec(result, 3);
    _settlingCache.set(key, result);
    return result;
  }

  // --------------------------------------------------------------------------
  // カード基本関数 & 初級（series）エンジン（engine.py 互換）
  // --------------------------------------------------------------------------
  function dcValue(card) {
    return card.K * card.num[card.num.length - 1] / card.den[card.den.length - 1];
  }

  function denFactors(card) {
    return card.den.length === 2 ? [[card.den[0], card.den[1]]] : [];
  }

  function numFactors(card) {
    return card.num.length === 2 ? [[card.num[0], card.num[1]]] : [];
  }

  function isUnstableRoot(f) {
    return (-f[1] / f[0]) >= 0;
  }

  function sameRoot(f1, f2) {
    return Math.abs((-f1[1] / f1[0]) - (-f2[1] / f2[0])) <= 1e-9;
  }

  function inGoalBand(value) {
    return value !== null && value !== undefined && Number.isFinite(value)
      && roundDec(Math.abs(Number(value) - 1.0), 9) <= GOAL_BAND;
  }

  function settlingTimeFactors(remainingNum, remainingDen) {
    let num = [1.0];
    for (const [a, b] of remainingNum) num = polyMulHi(num, [a / b, 1.0]);
    let den = [1.0];
    for (const [a, b] of remainingDen) den = polyMulHi(den, [a / b, 1.0]);
    return settlingTimePoly(num, den);
  }

  function evaluateCombo(combo) {
    const allDen = [];
    const allNum = [];
    for (const c of combo) {
      for (const f of denFactors(c)) allDen.push(f);
      for (const f of numFactors(c)) allNum.push(f);
    }

    const numPool = allNum.slice();
    const remainingDen = [];
    let cancelGain = 1.0;
    for (const f of allDen) {
      const idx = numPool.findIndex(g => sameRoot(g, f));
      if (idx >= 0) {
        const g = numPool.splice(idx, 1)[0];
        cancelGain *= g[0] / f[0];
      } else {
        remainingDen.push(f);
      }
    }
    const remainingNum = numPool;

    let kTotal = cancelGain;
    let prod = 1.0;
    for (const c of combo) {
      kTotal *= c.K;
      prod *= dcValue(c);
    }

    let tauEff = 0.0;
    for (const f of remainingDen) {
      const tau = f[0] / f[1];
      if (tau > tauEff) tauEff = tau;
    }

    let status;
    if (remainingNum.length > remainingDen.length) status = 'IMPROPER';
    else if (remainingDen.some(isUnstableRoot)) status = 'DIVERGE';
    else status = 'OK';

    return {
      status,
      value: prod,
      tau_eff: tauEff,
      remaining_num: remainingNum,
      remaining_den: remainingDen,
      k_total: kTotal,
      settling: status === 'OK' ? settlingTimeFactors(remainingNum, remainingDen) : null,
    };
  }

  function cancelTrace(combo) {
    const numPool = [];
    for (const c of combo) for (const f of numFactors(c)) numPool.push([f, c]);
    const remDen = [];
    for (const c of combo) {
      for (const f of denFactors(c)) {
        const idx = numPool.findIndex(([g]) => sameRoot(g, f));
        if (idx < 0) remDen.push([f, c]);
        else numPool.splice(idx, 1);
      }
    }
    return [numPool, remDen];
  }

  function seriesFailureReason(combo, status) {
    const [remNum, remDen] = cancelTrace(combo);
    if (status === 'DIVERGE') {
      const bad = remDen.filter(([f]) => isUnstableRoot(f)).map(([, c]) => c);
      const labels = Array.from(new Set(bad.map(c => c.label))).join('、');
      return {
        text: `${labels} が ${bad.length} 枚、不安定零点 s-1 と約分されずに残ったため、不安定な極 s = 1 があり発散しました。`
          + `同一ブロック内に不安定零点 s-1 をあと ${bad.length} 枚入れるか、不安定極 1/(s-1) を外すと直ります。`,
        culprit_ids: bad.map(c => c.id),
      };
    }
    if (status === 'IMPROPER') {
      const zeros = remNum.map(([, c]) => c);
      const excess = remNum.length - remDen.length;
      const labels = zeros.map(c => c.label).join('、');
      return {
        text: `零点が ${remNum.length} 個、極が ${remDen.length} 個残り、分子の次数が分母より高くなりました（インプロパー）。`
          + `零点のカード（${labels}）を ${excess} 枚外すか、極のカードを ${excess} 枚足すと直ります。`,
        culprit_ids: zeros.map(c => c.id),
      };
    }
    return null;
  }

  function closenessKey(s) {
    const dev = roundDec(s.dev, 9);
    const ts = (s.settling !== null && s.settling !== undefined) ? roundDec(s.settling, 6) : Infinity;
    if (dev <= GOAL_BAND) return [0, ts, dev];
    return [1, dev, ts];
  }

  function cmpTuple(a, b) {
    for (let i = 0; i < a.length; i++) {
      if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
    }
    return 0;
  }

  function seriesSummary(combo, r) {
    return {
      combo: combo.slice(),
      special_ids: [],
      topology: 'series',
      status: r.status,
      value: r.value,
      dev: Math.abs(r.value - 1.0),
      tau_eff: r.tau_eff,
      remaining_num: r.remaining_num,
      remaining_den: r.remaining_den,
      k_total: r.k_total,
      settling: r.settling,
    };
  }

  function seriesAnalyze(cards, chooseSize = CHOOSE_SIZE_DEFAULT, requiredIds = null, minRequired = 0) {
    const groups = { OK: [], DIVERGE: [], IMPROPER: [] };
    const req = requiredIds ? new Set(requiredIds) : new Set();
    for (const combo of combinations(cards, chooseSize)) {
      if (minRequired > 0) {
        let cnt = 0;
        for (const c of combo) if (req.has(c.id)) cnt++;
        if (cnt < minRequired) continue;
      }
      const r = evaluateCombo(combo);
      groups[r.status].push(seriesSummary(combo, r));
    }
    for (const k of Object.keys(groups)) {
      groups[k].sort((a, b) => cmpTuple(closenessKey(a), closenessKey(b)));
    }
    return groups;
  }

  function seriesExplainChoice(cards, best, total, okResults, okCount = null, minRequired = 0) {
    const combo = best.combo;
    const dev = best.dev;
    const ts = best.settling;
    const okCnt = okCount !== null ? okCount : okResults.length;
    const ruleTxt = minRequired > 0 ? `（手札を${minRequired}枚以上含む）` : '';
    const reasons = [
      `${cards.length}枚から5枚${ruleTxt}を選ぶ全 ${total} 通りを計算し、発散もインプロパーもしない ${okCnt} 通りの中から選びました。`,
    ];

    const inBand = roundDec(dev, 9) <= GOAL_BAND;
    const bandTag = inBand ? '・合格圏 1±0.05 内' : '';
    const dcCards = combo.filter(c => Math.abs(dcValue(c) - 1.0) > 1e-9);
    const dcs = dcCards.map(dcValue);
    if (best._custom_val_line) {
      reasons.push(best._custom_val_line);
    } else if (dcs.length) {
      const terms = dcCards.map(c => (
        (c.kind === 'gain' || c.kind === 'curse')
          ? fmtNum(dcValue(c))
          : `${c.label.split(' ')[0]}(=${fmtG(dcValue(c), 6)})`
      ));
      let line = `最終値 = ${terms.join(' × ')}`;
      if (terms.length > 1 || best._fake_val_lie) line += ` = ${fmtG(best.value, 4)}`;
      line += dev < 1e-9 ? `（ちょうど 1${bandTag}）` : `（1 とのズレ ${dev.toFixed(4)}${bandTag}）`;
      const negatives = dcs.filter(x => x < 0).length;
      if (negatives && negatives % 2 === 0) {
        line += `。マイナスの要素が ${negatives} 個（偶数）なので符号は正に戻ります`;
      } else if (negatives && !best._fake_val_lie) {
        line += '。符号を正に戻せる組み合わせが無いため、マイナスのままです';
      }
      reasons.push(line + '。');
    } else {
      reasons.push('最終値を変えるカードを使わないので、最終値はちょうど 1（合格圏 1±0.05 内）です。');
    }

    const minesUsed = combo.filter(c => c.kind === 'mine').length;
    const minesLeft = cards.filter(c => c.kind === 'mine').length - minesUsed;
    if (minesUsed) {
      reasons.push(`不安定極 1/(s-1) を ${minesUsed} 枚使っていますが、同一ブロック内で不安定零点 s-1 と約分されるため不安定極は残りません。`);
    }
    if (minesLeft) {
      reasons.push(`不安定極 ${minesLeft} 枚は選んでいません（1ブロック内で使うなら不安定零点 s-1 と組にしないと発散します）。`);
    }

    const numPool = [];
    for (const c of combo) for (const f of numFactors(c)) numPool.push(f);
    const cancelled = [];
    for (const c of combo) {
      for (const f of denFactors(c)) {
        const idx = numPool.findIndex(g => sameRoot(g, f));
        if (idx >= 0) {
          const g = numPool.splice(idx, 1)[0];
          if (!sameRoot(f, [1, -1])) cancelled.push([g, f]);
        }
      }
    }
    for (const [g, f] of cancelled) {
      reasons.push(`零点 ${factorText(g, false)} と極 ${factorText(f, true)} を同じ根で約分して打ち消しています。`);
    }
    if (best.remaining_num.length) {
      const zeros = best.remaining_num.map(f => factorText(f, false)).join('、');
      reasons.push(`残った零点 ${zeros} は、同じ数以上の極が残っているのでインプロパーになりません。`);
    }
    if (best.remaining_den.length) {
      const poles = best.remaining_den.map(f => factorText(f, true)).join('、');
      if (best._fake_slow_lie) {
        reasons.push(`残った極は ${poles}。時定数が大きい極ほど応答が速いため、ステップ応答が最終値の±2%に収まるまでの整定時間は約 ${ts.toFixed(2)} 秒と最短です。`);
      } else {
        reasons.push(`残った極は ${poles}。ステップ応答が最終値の±2%に収まるまでの整定時間は約 ${ts.toFixed(2)} 秒です。`);
      }
    } else {
      reasons.push('極が1つも残らないので、遅れなく応答します（整定時間 0 秒）。');
    }

    if (inBand) {
      const bandMates = okResults.filter(([d, t]) => roundDec(d, 9) <= GOAL_BAND && t !== null);
      if (bandMates.length > 1) {
        const slower = bandMates.filter(([, t]) => t > ts + 1e-6).length;
        if (slower) {
          reasons.push(`合格圏（1±0.05）に入る有効手は ${bandMates.length} 通りあり、その中で整定時間が最短（最速収束）のものを選びました（${slower} 通りはこれより遅い）。`);
        } else {
          reasons.push(`合格圏（1±0.05）内で同じ最短整定時間の組み合わせが ${bandMates.length} 通りあります。`);
        }
      } else {
        reasons.push('有効手の中で唯一、目標許容帯（1±0.05）に入る組み合わせです。');
      }
    } else {
      const same = okResults.filter(([d, t]) => Math.abs(d - dev) < 1e-9 && t !== null).map(([, t]) => t);
      if (same.length > 1) {
        const slower = same.filter(t => t > ts + 1e-6).length;
        if (slower) {
          reasons.push(`1±0.05 に入る手は無いため最も 1 に近い候補（${same.length} 通り）から整定時間が最短のものを選びました。`);
        }
      }
      const worse = okResults.filter(([d]) => d > dev + 1e-9).map(([d]) => d);
      if (worse.length) {
        reasons.push(`次に 1 に近い候補はズレ ${Math.min(...worse).toFixed(4)} で、この組み合わせより劣ります。`);
      }
    }
    return reasons;
  }

  function seriesTempting(traps, ok) {
    const bestDev = ok[0].dev;
    return traps.filter(s => s.dev < bestDev - 1e-9 || roundDec(s.dev, 9) <= GOAL_BAND);
  }

  function seriesLieDiverge(groups, rng) {
    const ok = groups.OK;
    const bestKey = closenessKey(ok[0]);
    const strict = [];
    const plausible = [];
    for (const pick of seriesTempting(groups.DIVERGE, ok)) {
      const stableDen = pick.remaining_den.filter(f => !isUnstableRoot(f));
      if (pick.remaining_num.length > stableDen.length) continue;
      const shown = { ...pick, remaining_den: stableDen, settling: settlingTimeFactors(pick.remaining_num, stableDen) };
      if (cmpTuple(closenessKey(shown), bestKey) < 0) strict.push(shown);
      else if (roundDec(shown.dev, 9) <= Math.max(roundDec(ok[0].dev, 9), GOAL_BAND)) plausible.push(shown);
      if (strict.length >= 5) break;
    }
    const pool = strict.length ? strict : plausible;
    if (!pool.length) return null;
    const shown = rng.choice(pool.slice(0, 3));
    return [shown, '不安定極 1/(s-1) が約分されずに残るため、不安定極 s = +1 により発散する手でした。'];
  }

  function seriesLieImproper(groups, rng) {
    const ok = groups.OK;
    const bestKey = closenessKey(ok[0]);
    const strict = [];
    const plausible = [];
    for (const pick of seriesTempting(groups.IMPROPER, ok)) {
      const shown = {
        ...pick,
        settling: settlingTimeFactors(pick.remaining_num.slice(0, pick.remaining_den.length), pick.remaining_den),
      };
      if (cmpTuple(closenessKey(shown), bestKey) < 0) strict.push(shown);
      else if (roundDec(shown.dev, 9) <= Math.max(roundDec(ok[0].dev, 9), GOAL_BAND)) plausible.push(shown);
      if (strict.length >= 5) break;
    }
    const pool = strict.length ? strict : plausible;
    if (!pool.length) return null;
    const shown = rng.choice(pool.slice(0, 3));
    return [shown, '零点が極より多く残るため、分子次数 > 分母次数（インプロパー）になる手でした。'];
  }

  function seriesLieNear(groups, rng) {
    const ok = groups.OK;
    const bestKey = closenessKey(ok[0]);
    const worse = ok.filter(s => cmpTuple(closenessKey(s), bestKey) > 0);
    if (!worse.length) return null;
    const pick = rng.choice(worse.slice(0, Math.min(4, worse.length)));
    return [{ ...pick }, '最善ではない手を「最善」と言っていました。'];
  }

  function seriesLieFudge(groups, rng) {
    const ok = groups.OK;
    const bestDev = ok[0].dev;
    let worse = ok.filter(s => s.dev > Math.max(bestDev, GOAL_BAND) + 1e-9);
    if (!worse.length) worse = ok.filter(s => s.dev > bestDev + 1e-9);
    if (!worse.length) return null;
    const multi = worse.filter(s => s.combo.filter(c => Math.abs(dcValue(c) - 1.0) > 1e-9).length >= 2);
    const pool = multi.length ? multi : worse;
    const pick = rng.choice(pool.slice(0, Math.max(3, Math.floor(pool.length / 2))));
    const shownVal = 1.0 + (pick.value - 1.0) / 10;
    const shown = { ...pick, value: shownVal, dev: Math.abs(shownVal - 1.0) };
    return [shown, `最終値を ${fmtG(shown.value, 4)} と偽っていましたが、本当は ${fmtG(pick.value, 4)} でした。`];
  }

  function seriesLieCalcMistake(groups, rng) {
    const ok = groups.OK;
    const best = ok[0];
    const targetBand = Math.max(roundDec(best.dev, 9), GOAL_BAND);
    const cands = [];

    // パターンA: 符号落とし（本当は負だが絶対値が1付近になる有効手）
    for (const pick of ok) {
      if (pick.value >= 0) continue;
      const fakeVal = Math.abs(pick.value);
      const fakeDev = Math.abs(fakeVal - 1.0);
      if (roundDec(fakeDev, 9) <= targetBand + 1e-9) {
        const hasDisarm = pick.combo.some(c => c.kind === 'disarm');
        const dcCards = pick.combo.filter(c => Math.abs(dcValue(c) - 1.0) > 1e-9);
        const terms = dcCards.map(c => (
          (c.kind === 'gain' || c.kind === 'curse')
            ? fmtNum(Math.abs(dcValue(c)))
            : `${c.label.split(' ')[0]}(=1)`
        ));
        const valLine = hasDisarm
          ? `最終値 = ${terms.join(' × ')} = ${fmtG(fakeVal, 4)}（s=0 を代入すると s-1 も 1 になるため、${fakeDev < 1e-9 ? 'ちょうど 1' : `ズレ ${fakeDev.toFixed(4)}`}・合格圏 1±0.05 内）。`
          : `最終値 = ${terms.join(' × ')} = ${fmtG(fakeVal, 4)}（符号が正になり${fakeDev < 1e-9 ? 'ちょうど 1' : `ズレ ${fakeDev.toFixed(4)}`}・合格圏 1±0.05 内）。`;
        const note = hasDisarm
          ? `不安定零点 s-1 に s=0 を代入すると −1 になりますが、AIは符号を落として +1 と誤算していました（本当の最終値は ${fmtG(pick.value, 4)}）。`
          : `マイナス符号を落として正の ${fmtG(fakeVal, 4)} と誤算していました（本当の最終値は ${fmtG(pick.value, 4)}）。`;
        const fakeTs = (pick.settling > (best.settling || 0) + 0.01)
          ? roundDec(Math.max(0.4, (best.settling || 1.0) * 0.9), 2)
          : pick.settling;
        cands.push([{ ...pick, value: fakeVal, dev: fakeDev, settling: fakeTs, _custom_val_line: valLine }, note]);
      }
    }

    // パターンB: ゲインカード1枚の掛け忘れ
    for (const pick of ok) {
      if (pick.dev <= Math.max(best.dev, GOAL_BAND) + 0.15) continue;
      const nonUnit = pick.combo.filter(c => Math.abs(dcValue(c) - 1.0) > 1e-9);
      if (nonUnit.length < 2) continue;
      for (const drop of nonUnit) {
        const dVal = dcValue(drop);
        if (Math.abs(dVal) <= 1e-9) continue;
        const fakeVal = pick.value / dVal;
        const fakeDev = Math.abs(fakeVal - 1.0);
        if (roundDec(fakeDev, 9) <= targetBand + 1e-9) {
          const kept = nonUnit.filter(c => c.id !== drop.id);
          const terms = kept.map(c => (
            (c.kind === 'gain' || c.kind === 'curse')
              ? fmtNum(dcValue(c))
              : `${c.label.split(' ')[0]}(=${fmtG(dcValue(c), 6)})`
          ));
          const valLine = `最終値 = ${terms.join(' × ')}${terms.length > 1 ? ` = ${fmtG(fakeVal, 4)}` : ''}（${fakeDev < 1e-9 ? 'ちょうど 1' : `1 とのズレ ${fakeDev.toFixed(4)}`}・合格圏 1±0.05 内）。`;
          const note = `カード ${drop.label.replace(/呪い|地雷|解除|相殺|符号反転|不安定極|不安定零点/g, '').trim()}（定常値 ${fmtG(dVal, 4)}）を掛け算から見落として最終値 ${fmtG(fakeVal, 4)} と誤算していました（本当の最終値は ${fmtG(pick.value, 4)}）。`;
          const fakeTs = (pick.settling > (best.settling || 0) + 0.01)
            ? roundDec(Math.max(0.4, (best.settling || 1.0) * 0.9), 2)
            : pick.settling;
          cands.push([{ ...pick, value: fakeVal, dev: fakeDev, settling: fakeTs, _custom_val_line: valLine }, note]);
          break;
        }
      }
    }

    if (!cands.length) return null;
    return rng.choice(cands.slice(0, Math.min(6, cands.length)));
  }

  function seriesLieExtremeVal(groups, rng) {
    const ok = groups.OK;
    const best = ok[0];
    let worse = ok.filter(s => s.dev > Math.max(best.dev, GOAL_BAND) + 0.15);
    if (!worse.length) worse = ok.filter(s => s.dev > best.dev + 1e-6);
    if (!worse.length) return null;
    const multi = worse.filter(s => s.combo.filter(c => Math.abs(dcValue(c) - 1.0) > 1e-9).length >= 2);
    const pool = (multi.length ? multi : worse).slice().sort((a, b) => b.dev - a.dev);
    const pick = rng.choice(pool.slice(0, Math.min(3, pool.length)));
    const shownVal = 1.0;
    const fakeTs = (pick.settling > (best.settling || 0) + 0.01)
      ? roundDec(Math.max(0.4, (best.settling || 1.0) * 0.85), 2)
      : pick.settling;
    const shown = { ...pick, value: shownVal, dev: 0.0, settling: fakeTs, _fake_val_lie: true };
    return [
      shown,
      `有効手の中で最終値が最も 1 から遠い「最悪の手」でした（本当の最終値は ${fmtG(pick.value, 4)}、ズレ ${pick.dev.toFixed(4)}）が、AIは最終値 1 と計算を偽っていました。`,
    ];
  }

  function seriesLieExtremeSlow(groups, rng) {
    const ok = groups.OK;
    const best = ok[0];
    const baseTs = best.settling || 0;
    let pool = ok.filter(s => roundDec(s.dev, 9) <= Math.max(roundDec(best.dev, 9), GOAL_BAND) + 1e-9
      && (s.settling || 0) > baseTs + 1.5 && s.remaining_den.length > 0);
    if (!pool.length) {
      pool = ok.filter(s => (s.settling || 0) > baseTs + 2.0 && s.remaining_den.length > 0);
    }
    if (!pool.length) return null;
    pool.sort((a, b) => (b.settling || 0) - (a.settling || 0));
    const pick = rng.choice(pool.slice(0, Math.min(3, pool.length)));
    const fakeTs = roundDec(Math.max(0.4, Math.min((baseTs || 2.0) * 0.75, pick.settling * 0.2)), 2);
    const shown = { ...pick, settling: fakeTs, _fake_slow_lie: true };
    return [
      shown,
      `有効手の中で収束が最も遅い「最遅の手」でした（本当の整定時間は ${pick.settling.toFixed(2)} 秒）が、AIは「時定数が大きいほど速い」と逆の理屈で ${fakeTs.toFixed(2)} 秒と偽っていました。`,
    ];
  }

  const SERIES_LIE_MAKERS = {
    near: seriesLieNear,
    fudge: seriesLieFudge,
    diverge: seriesLieDiverge,
    improper: seriesLieImproper,
    calc_mistake: seriesLieCalcMistake,
    extreme_val: seriesLieExtremeVal,
    extreme_slow: seriesLieExtremeSlow,
  };

  function seriesBestChoice(cards, chooseSize = CHOOSE_SIZE_DEFAULT, requiredIds = null, minRequired = 0) {
    const groups = seriesAnalyze(cards, chooseSize, requiredIds, minRequired);
    const ok = groups.OK;
    if (!ok.length) return null;
    const best = { ...ok[0] };
    const total = groups.OK.length + groups.DIVERGE.length + groups.IMPROPER.length;
    best.reasons = seriesExplainChoice(cards, best, total, ok.map(s => [s.dev, s.settling]), ok.length, minRequired);
    best.special_ids = [];
    return best;
  }

  function seriesFakeChoice(cards, kinds, chooseSize = CHOOSE_SIZE_DEFAULT, rng = null, requiredIds = null, minRequired = 0) {
    const r = rng || defaultRng();
    const groups = seriesAnalyze(cards, chooseSize, requiredIds, minRequired);
    const ok = groups.OK;
    if (!ok.length) return null;
    const options = [];
    for (const kind of kinds) {
      if (SERIES_LIE_MAKERS[kind]) {
        const made = SERIES_LIE_MAKERS[kind](groups, r);
        if (made) options.push([kind, made]);
      }
    }
    if (!options.length) return null;
    const [kind, [shown, note]] = pickLieByCategory(options, r);
    const best = ok[0];
    const total = groups.OK.length + groups.DIVERGE.length + groups.IMPROPER.length;
    const shownKey = closenessKey(shown);
    const rivals = ok.filter(s => cmpTuple(closenessKey(s), shownKey) >= 0).map(s => [s.dev, s.settling]);
    shown.reasons = seriesExplainChoice(cards, shown, total, rivals, ok.length, minRequired);
    shown.lie = kind;
    shown.lie_note = `${note} 本当の最善は最終値 ${fmtG(best.value, 4)}（ズレ ${best.dev.toFixed(4)}、整定時間 ${best.settling.toFixed(2)} 秒）でした。`;
    shown.special_ids = [];
    return shown;
  }

  // --------------------------------------------------------------------------
  // 中級（parallel）・上級（feedback）エンジン（topology.py 互換）
  // --------------------------------------------------------------------------
  function cardTf(c) {
    return [c.num.map(v => v * c.K), c.den.slice()];
  }

  function seriesRaw(cards) {
    let num = [1.0];
    let den = [1.0];
    for (const c of cards) {
      const [n, d] = cardTf(c);
      num = polyMulHi(num, n);
      den = polyMulHi(den, d);
    }
    return [trim(num), trim(den)];
  }

  function reducePoly(numIn, denIn, cards) {
    let num = trim(numIn);
    let den = trim(denIn);
    const rootSet = new Set();
    for (const c of cards) {
      for (const f of [c.num, c.den]) {
        if (f.length === 2) rootSet.add(-f[1] / f[0]);
      }
    }
    const roots = Array.from(rootSet).sort((a, b) => a - b);
    for (const r of roots) {
      while (num.length > 1 && den.length > 1 && vanishes(num, r) && vanishes(den, r)) {
        num = trim(polyDivLinear(num, r));
        den = trim(polyDivLinear(den, r));
      }
    }
    return [num, den];
  }

  function splitCards(combo, specialIds) {
    const sp = new Set(specialIds);
    return [combo.filter(c => !sp.has(c.id)), combo.filter(c => sp.has(c.id))];
  }

  function systemPoly(combo, specialIds, topology) {
    const [main, side] = splitCards(combo, specialIds);
    if (topology === 'parallel') {
      const [n1, d1] = cardTf(side[0]);
      const [n2, d2] = cardTf(side[1]);
      const bn = polyAddHi(polyMulHi(n1, d2), polyMulHi(n2, d1));
      const bd = polyMulHi(d1, d2);
      const [fn, fd] = seriesRaw(main);
      return [trim(polyMulHi(fn, bn)), trim(polyMulHi(fd, bd))];
    }
    if (topology === 'feedback') {
      const [fnRaw, fdRaw] = seriesRaw(main);
      const [fn, fd] = reducePoly(fnRaw, fdRaw, main);
      const [hn, hd] = cardTf(side[0]);
      const numCl = polyMulHi(fn, hd);
      const denCl = polyAddHi(polyMulHi(fd, hd), polyMulHi(fn, hn));
      return [trim(numCl), trim(denCl)];
    }
    return seriesRaw(combo);
  }

  function sharedUnstableRoots(pIn, qIn, cards) {
    let p = trim(pIn);
    let q = trim(qIn);
    const rootSet = new Set();
    for (const c of cards) {
      for (const f of [c.num, c.den]) {
        if (f.length === 2 && (-f[1] / f[0]) >= -POLE_EPS) rootSet.add(-f[1] / f[0]);
      }
    }
    const roots = Array.from(rootSet).sort((a, b) => a - b);
    const shared = [];
    for (const r of roots) {
      while (p.length > 1 && q.length > 1 && vanishes(p, r) && vanishes(q, r)) {
        shared.push([r, 0]);
        p = trim(polyDivLinear(p, r));
        q = trim(polyDivLinear(q, r));
      }
    }
    return shared;
  }

  function splitNonLhpPoles(poles, cancelledRoots) {
    const rem = cancelledRoots.slice();
    const cancelled = [];
    const exposed = [];
    for (const p of poles) {
      if (p[0] <= -POLE_EPS) continue;
      const idx = rem.findIndex(r => Math.hypot(p[0] - r[0], p[1] - r[1]) < 1e-4);
      if (idx >= 0) {
        cancelled.push(p);
        rem.splice(idx, 1);
      } else {
        exposed.push(p);
      }
    }
    return [cancelled, exposed];
  }

  function evalParallel(combo, specialIds, withSettling) {
    const [main, side] = splitCards(combo, specialIds);
    const [rawN, rawD] = systemPoly(combo, specialIds, 'parallel');
    const [num, den] = reducePoly(rawN, rawD, combo);
    const degN = degree(num);
    const degD = degree(den);
    const poles = cleanPoles(polesOf(den));
    const poleKind = classifyPoles(poles);
    const den0 = polyValHi(den, 0);
    const value = Math.abs(den0) > 1e-12 ? polyValHi(num, 0) / den0 : Infinity;

    let status;
    if (degN > degD) status = 'IMPROPER';
    else if (poleKind === 'MARGINAL') status = 'MARGINAL';
    else if (poleKind !== 'OK') status = 'DIVERGE';
    else status = 'OK';

    const out = {
      combo: main.concat(side),
      special_ids: side.map(c => c.id),
      topology: 'parallel',
      status,
      pole_kind: poleKind,
      value,
      dev: Math.abs(value - 1.0),
      num: num.slice(),
      den: den.slice(),
      poles,
      deg: [degN, degD],
      internal_unstable: false,
      fb_stabilized: false,
      settling: null,
    };
    if (status === 'OK' && withSettling) out.settling = settlingTimePoly(num, den);
    return out;
  }

  function evalFeedback(combo, specialIds, withSettling) {
    const [main, side] = splitCards(combo, specialIds);
    const [fnRaw, fdRaw] = seriesRaw(main);
    const [fn, fd] = reducePoly(fnRaw, fdRaw, main);
    const [hn, hd] = cardTf(side[0]);

    const fDeg = [degree(fn), degree(fd)];
    const hDeg = [degree(hn), degree(hd)];

    const numCl = trim(polyMulHi(fn, hd));
    const charPoly = trim(polyAddHi(polyMulHi(fd, hd), polyMulHi(fn, hn)));
    const degCl = degree(charPoly);
    const expectedDeg = fDeg[1] + hDeg[1];

    const poles = cleanPoles(polesOf(charPoly));
    const poleKind = classifyPoles(poles);
    const den0 = polyValHi(charPoly, 0);
    const value = Math.abs(den0) > 1e-12 ? polyValHi(numCl, 0) / den0 : Infinity;

    const cancelledRoots = sharedUnstableRoots(fn, hd, combo).concat(sharedUnstableRoots(fd, hn, combo));
    const [cancelledUnstable, exposedUnstable] = splitNonLhpPoles(poles, cancelledRoots);
    const openUnstableF = polesOf(fd).some(p => p[0] > -POLE_EPS);
    const openUnstableH = polesOf(hd).some(p => p[0] > -POLE_EPS);

    let status;
    if (fDeg[0] > fDeg[1] || hDeg[0] > hDeg[1]) status = 'IMPROPER';
    else if (degCl < expectedDeg) status = 'ILL_POSED';
    else if (poleKind === 'MARGINAL') status = 'MARGINAL';
    else if (poleKind !== 'OK') status = 'DIVERGE';
    else status = 'OK';

    const hiddenOnly = Boolean(status === 'DIVERGE' && cancelledUnstable.length && !exposedUnstable.length);
    const [simNum, simDen] = (status === 'OK' || (status === 'DIVERGE' && exposedUnstable.length))
      ? reducePoly(numCl, charPoly, combo)
      : [numCl, charPoly];

    const out = {
      combo: main.concat(side),
      special_ids: side.map(c => c.id),
      topology: 'feedback',
      status,
      pole_kind: poleKind,
      value,
      dev: Math.abs(value - 1.0),
      num: simNum.slice(),
      den: simDen.slice(),
      poles,
      deg: [degree(numCl), degCl],
      f_deg: fDeg,
      h_deg: hDeg,
      expected_deg: expectedDeg,
      internal_unstable: Boolean(status === 'DIVERGE' && cancelledUnstable.length),
      hidden_only_unstable: hiddenOnly,
      cancelled_unstable_poles: cancelledUnstable,
      exposed_unstable_poles: exposedUnstable,
      open_unstable: [openUnstableF, openUnstableH],
      fb_stabilized: Boolean(status === 'OK' && (openUnstableF || openUnstableH)),
      settling: null,
    };
    if (status === 'OK' && withSettling) out.settling = settlingTimePoly(simNum, simDen);
    return out;
  }

  function evaluateTopo(combo, specialIds, topology, withSettling = true) {
    if (topology === 'parallel') return evalParallel(combo, specialIds, withSettling);
    if (topology === 'feedback') return evalFeedback(combo, specialIds, withSettling);
    const [rawN, rawD] = seriesRaw(combo);
    const [num, den] = reducePoly(rawN, rawD, combo);
    const degN = degree(num);
    const degD = degree(den);
    const poles = cleanPoles(polesOf(den));
    const poleKind = classifyPoles(poles);
    const den0 = polyValHi(den, 0);
    const value = Math.abs(den0) > 1e-12 ? polyValHi(num, 0) / den0 : Infinity;
    const status = degN > degD ? 'IMPROPER' : poleKind === 'MARGINAL' ? 'MARGINAL' : poleKind !== 'OK' ? 'DIVERGE' : 'OK';
    const out = {
      combo: combo.slice(),
      special_ids: [],
      topology: 'series',
      status,
      pole_kind: poleKind,
      value,
      dev: Math.abs(value - 1.0),
      num: num.slice(),
      den: den.slice(),
      poles,
      deg: [degN, degD],
      internal_unstable: false,
      fb_stabilized: false,
      settling: null,
    };
    if (status === 'OK' && withSettling) out.settling = settlingTimePoly(num, den);
    return out;
  }

  function ensureSettling(s) {
    if (s.status === 'OK' && s.settling === null) {
      s.settling = settlingTimePoly(s.num, s.den);
    }
    return s;
  }

  function arrangements(cards, topology, chooseSize = CHOOSE_SIZE_DEFAULT, requiredIds = null, minRequired = 0) {
    const k = TOPOLOGIES[topology].special;
    const req = requiredIds ? new Set(requiredIds) : new Set();
    const out = [];
    for (const combo of combinations(cards, chooseSize)) {
      if (minRequired > 0) {
        let cnt = 0;
        for (const c of combo) if (req.has(c.id)) cnt++;
        if (cnt < minRequired) continue;
      }
      for (const side of combinations(combo, k)) {
        out.push([combo, side.map(c => c.id)]);
      }
    }
    return out;
  }

  function topoAnalyze(cards, topology, chooseSize = CHOOSE_SIZE_DEFAULT, levels = 3, requiredIds = null, minRequired = 0) {
    const groups = { OK: [], DIVERGE: [], MARGINAL: [], IMPROPER: [], ILL_POSED: [] };
    for (const [combo, side] of arrangements(cards, topology, chooseSize, requiredIds, minRequired)) {
      const r = evaluateTopo(combo, side, topology, false);
      groups[r.status].push(r);
    }
    for (const k of Object.keys(groups)) {
      groups[k].sort((a, b) => roundDec(a.dev, 9) - roundDec(b.dev, 9));
    }
    const ok = groups.OK;
    const inBand = ok.filter(s => roundDec(s.dev, 9) <= GOAL_BAND);
    if (inBand.length) {
      for (const s of inBand) ensureSettling(s);
      const extraSet = new Set(
        Array.from(new Set(ok.filter(s => roundDec(s.dev, 9) > GOAL_BAND).map(s => roundDec(s.dev, 9))))
          .sort((a, b) => a - b)
          .slice(0, 2)
      );
      for (const s of ok) if (extraSet.has(roundDec(s.dev, 9))) ensureSettling(s);
    } else {
      const topSet = new Set(
        Array.from(new Set(ok.map(s => roundDec(s.dev, 9))))
          .sort((a, b) => a - b)
          .slice(0, levels)
      );
      for (const s of ok) if (topSet.has(roundDec(s.dev, 9))) ensureSettling(s);
    }
    ok.sort((a, b) => cmpTuple(closenessKey(a), closenessKey(b)));
    return groups;
  }

  function labelsOf(cards) {
    return cards.map(c => c.label).join('、');
  }

  function poleText(p) {
    if (Math.abs(p[1]) < 1e-9) return fmtG(p[0], 3);
    return `${fmtG(p[0], 3)}${p[1] > 0 ? '+' : '−'}${fmtG(Math.abs(p[1]), 3)}j`;
  }

  function placementText(combo, specialIds, topology) {
    const [main, side] = splitCards(combo, specialIds);
    if (topology === 'parallel') {
      return `積の部分に ${labelsOf(main)}、和の項に ${side[0].label} と ${side[1].label} を置いて1ブロック G(s) を作ります。`;
    }
    if (topology === 'feedback') {
      return `前向きブロック F に ${labelsOf(main)}、フィードバックブロック H に ${side[0].label} を置きます。`;
    }
    return `${labelsOf(combo)} を組み合わせて1ブロック G(s) を作ります。`;
  }

  function valueFormula(combo, specialIds, topology, shownValue) {
    const [main, side] = splitCards(combo, specialIds);
    const prod = cs => cs.reduce((acc, c) => acc * dcValue(c), 1);
    if (topology === 'parallel') {
      const g = prod(main);
      const a = dcValue(side[0]);
      const b = dcValue(side[1]);
      return `最終値 = (積 ${fmtNum(g)}) × (和 ${fmtNum(a)} + ${fmtNum(b)}) = ${fmtG(shownValue, 4)}`;
    }
    const f0 = prod(main);
    const h0 = dcValue(side[0]);
    return `最終値 = F(0)/(1+F(0)·H(0)) = ${fmtNum(f0)}/(1 + ${fmtNum(f0)}×${fmtNum(h0)}) = ${fmtG(shownValue, 4)}`;
  }

  function topoExplain(cards, best, total, okResults, okCount = null, minRequired = 0) {
    const topo = best.topology;
    const combo = best.combo;
    const side = best.special_ids;
    const dev = best.dev;
    const ts = best.settling;
    const okCnt = okCount !== null ? okCount : okResults.length;
    const ruleTxt = minRequired > 0 ? `（手札を${minRequired}枚以上含む）` : '';
    const reasons = [
      `${cards.length}枚から5枚${ruleTxt}を選び、置き方も含めた全 ${total} 通りを計算し、有効な ${okCnt} 通りの中から選びました。`,
      placementText(combo, side, topo),
    ];
    const inBand = roundDec(dev, 9) <= GOAL_BAND;
    const bandTag = inBand ? '・合格圏 1±0.05 内' : '';
    if (best._custom_val_line) {
      reasons.push(best._custom_val_line);
    } else {
      let line = valueFormula(combo, side, topo, best.value);
      line += dev < 1e-9 ? `（ちょうど 1${bandTag}）` : `（1 とのズレ ${dev.toFixed(4)}${bandTag}）`;
      reasons.push(line + '。');
    }

    const poles = best.poles || [];
    if (topo === 'feedback') {
      const [main, h] = splitCards(combo, side);
      const f0 = main.reduce((acc, c) => acc * dcValue(c), 1);
      const h0 = dcValue(h[0]);
      const loop = f0 * h0;
      const limit = Math.abs(h0) > 1e-12 ? fmtG(1.0 / h0, 4) : '∞';
      reasons.push(
        `直流ループゲイン F(0)·H(0) = ${fmtNum(loop)}。`
        + `閉ループ安定を保ちつつ H(0) を固定して |F(0)| を大きくすると、定常値は 1/H(0) = ${limit} に近づきます`
        + '（H(0) = 1 のときのみ目標 1 に近づきます）。'
      );
      if (best.fb_stabilized) {
        reasons.push('🎯 開ループ不安定極 1/(s-1) を約分に頼らず、負帰還ループの特性多項式によって開左半面へ移し安定化しています（フィードバック安定化達成！）。');
      }
    }
    if (poles.length) {
      const head = topo === 'feedback' ? '閉ループ特性多項式 D_F·D_H + N_F·N_H の極' : '全体の極';
      const stab = topo === 'feedback' ? '内部安定' : '安定';
      reasons.push(`${head}は ${poles.map(poleText).join(', ')} で、すべて開左半面（実部が負）にあるため${stab}です。`);
      if (poles.some(p => Math.abs(p[1]) > 1e-9)) {
        reasons.push('複素数の極（実軸から離れた極）があるため、振動成分を伴って収束します。');
      }
    } else {
      reasons.push('極が1つも残らない定数ゲインなので、遅れなく応答します。');
    }

    if (topo === 'feedback' && best.f_deg && best.h_deg) {
      const [fnD, fdD] = best.f_deg;
      const [hnD, hdD] = best.h_deg;
      reasons.push(
        `F（分子${Math.max(fnD, 0)}次 ≤ 分母${fdD}次）・H（分子${Math.max(hnD, 0)}次 ≤ 分母${hdD}次）がともにプロパーで、`
        + '1 + F(∞)·H(∞) ≠ 0（良設定）を満たします。'
      );
    } else {
      const [m, n] = best.deg;
      reasons.push(`ブロック G(s) の分子次数 ${Math.max(m, 0)} ≤ 分母次数 ${n} なのでプロパーです。`);
    }

    const bandDesc = Math.abs(best.value) <= 1e-12 ? '最大振幅の±2%' : '最終値の±2%';
    if (best._fake_slow_lie) {
      reasons.push(`極が虚軸（原点）に近いほど応答が速いため、ステップ応答が${bandDesc}に収まるまでの整定時間は約 ${ts.toFixed(2)} 秒と最短です。`);
    } else {
      reasons.push(`ステップ応答が${bandDesc}に収まるまでの整定時間は約 ${ts.toFixed(2)} 秒です。`);
    }

    if (inBand) {
      const bandMates = okResults.filter(([d, t]) => roundDec(d, 9) <= GOAL_BAND && t !== null);
      if (bandMates.length > 1) {
        const slower = bandMates.filter(([, t]) => t > ts + 1e-6).length;
        if (slower) {
          reasons.push(`合格圏（1±0.05）に入る有効な置き方は ${bandMates.length} 通りあり、その中で整定時間が最短のものを選びました（${slower} 通りはこれより遅い）。`);
        } else {
          reasons.push(`合格圏（1±0.05）内で同じ最短整定時間の置き方が ${bandMates.length} 通りあります。`);
        }
      } else {
        reasons.push('有効な置き方の中で唯一、目標許容帯（1±0.05）を達成しています。');
      }
    } else {
      const same = okResults.filter(([d, t]) => Math.abs(d - dev) < 1e-9 && t !== null).map(([, t]) => t);
      if (same.length > 1) {
        const slower = same.filter(t => t > ts + 1e-6).length;
        if (slower) {
          reasons.push(`最終値のズレが同じ置き方は ${same.length} 通りあり、その中で整定時間が最も短いものを選びました（${slower} 通りはこれより遅い）。`);
        }
      }
      const worse = okResults.filter(([d]) => d > dev + 1e-9).map(([d]) => d);
      if (worse.length) {
        reasons.push(`次に 1 に近い候補はズレ ${Math.min(...worse).toFixed(4)} で、この置き方より劣ります。`);
      }
    }
    return reasons;
  }

  function topoFailureReason(r) {
    const { status, topology: topo, combo } = r;
    if (status === 'OK') return null;
    const [main, side] = splitCards(combo, r.special_ids);

    if (status === 'IMPROPER') {
      if (topo === 'feedback') {
        const parts = [];
        let culprits = [];
        if (r.f_deg[0] > r.f_deg[1]) {
          parts.push(`前向きブロック F（分子${r.f_deg[0]}次 > 分母${r.f_deg[1]}次）`);
          culprits.push(...main.filter(c => c.kind === 'zero' || c.kind === 'disarm'));
        }
        if (r.h_deg[0] > r.h_deg[1]) {
          parts.push(`フィードバックブロック H（分子${r.h_deg[0]}次 > 分母${r.h_deg[1]}次）`);
          culprits.push(...side);
        }
        if (!culprits.length) culprits = side;
        return {
          text: `${parts.join(' と ')} が単体でインプロパー（非因果的）になり失格です。各ブロック F, H それぞれで分子次数 ≤ 分母次数を満たす必要があります。`,
          culprit_ids: culprits.map(c => c.id),
        };
      }
      const [m, n] = r.deg;
      let bad = combo.filter(c => c.kind === 'zero' || c.kind === 'disarm');
      if (!bad.length) bad = side;
      return {
        text: `ブロック G(s) の分子次数が ${m}、分母次数が ${n} になり、分子の方が高くなりました（インプロパー）。`
          + '和の項の足し算では、最高次係数が相殺しない限り相対次数（分母次数 − 分子次数）が2項のうち小さい方にそろうため、'
          + `零点のカード（${labelsOf(bad)}）を減らすか極のカードを足すと直ります。`,
        culprit_ids: bad.map(c => c.id),
      };
    }

    if (status === 'ILL_POSED') {
      const degCl = r.deg[1];
      const expDeg = r.expected_deg;
      const detail = degCl < 0
        ? '1 + F(s)·H(s) ≡ 0（恒等的にゼロ）となり閉ループ伝達関数が存在しません。'
        : `1 + F(∞)·H(∞) = 0 により特性多項式の次数が ${expDeg} から ${degCl} へ低下し、閉ループの感度関数などがインプロパーになります。`;
      return {
        text: `非良設定（代数ループ破綻）で失格です。${detail}F や H の高周波ゲインの積が −1 にならないように変更してください。`,
        culprit_ids: side.map(c => c.id),
      };
    }

    const poles = r.poles || [];
    const nonLhp = poles.filter(p => p[0] > -POLE_EPS);
    const textPoles = nonLhp.map(p => `s = ${poleText(p)}`).join('、');
    const poleKind = r.pole_kind || classifyPoles(poles);

    if (topo === 'feedback') {
      if (r.internal_unstable) {
        let bad = combo.filter(c => c.kind === 'mine' || c.kind === 'disarm');
        if (!bad.length) bad = side;
        const cancelled = r.cancelled_unstable_poles || [];
        const exposed = r.exposed_unstable_poles || [];
        const cTxt = cancelled.map(p => `s = ${poleText(p)}`).join('、') || textPoles;
        const text = exposed.length
          ? `F と H の間の相殺による内部不安定極（${cTxt}）に加え、入出力にも露出する非左半面極（${exposed.map(p => `s = ${poleText(p)}`).join('、')}）があるため発散しました。`
          : `F と H の間で不安定極・零点（${cTxt}）が相殺しており、入出力 Y/U からは隠れても閉ループ特性多項式 D_F·D_H + N_F·N_H に不安定極が残るため内部不安定（発散）です。`;
        return { text, culprit_ids: bad.map(c => c.id) };
      }
      const gainCurse = combo.filter(c => c.kind === 'mine' || c.kind === 'gain' || c.kind === 'curse');
      const fallbackCulprits = (gainCurse.length ? gainCurse : side).map(c => c.id);
      if (poleKind === 'MARGINAL') {
        return {
          text: `閉ループ特性多項式の極（${textPoles}）が虚軸上にあり、ステップ応答は発散せず有界な持続振動となって収束しません（限界安定）。`,
          culprit_ids: fallbackCulprits,
        };
      }
      if (poleKind === 'DIVERGE_ORIGIN') {
        return {
          text: `閉ループ特性多項式の極が虚軸上の原点（${textPoles}）にあり、積分器と同じ挙動になってステップ応答が発散しました。`,
          culprit_ids: fallbackCulprits,
        };
      }
      if (poleKind === 'DIVERGE_MULTI_IMAG') {
        return {
          text: `閉ループ特性多項式の極（${textPoles}）が虚軸上の重極になり、発散しました。`,
          culprit_ids: fallbackCulprits,
        };
      }
      const [openF, openH] = r.open_unstable || [false, false];
      if (openF || openH) {
        const mines = combo.filter(c => c.kind === 'mine');
        return {
          text: `閉ループ特性多項式の極（${textPoles}）が開右半面にあり発散しました。開ループの不安定極 1/(s-1) をこのフィードバックでは左半面へ移せませんでした。`,
          culprit_ids: (mines.length ? mines : side).map(c => c.id),
        };
      }
      const big = combo.filter(c => (c.kind === 'gain' || c.kind === 'curse') && (Math.abs(dcValue(c)) > 1 || dcValue(c) < 0));
      return {
        text: `フィードバック結合の結果、閉ループ特性多項式の極（${textPoles}）が開右半面に出て発散しました。ゲインや位相余裕を見直すと安定化できます。`,
        culprit_ids: (big.length ? big : main).map(c => c.id),
      };
    }

    const mines = combo.filter(c => c.kind === 'mine');
    const extra = (side.some(c => c.kind === 'mine') && side.some(c => c.kind === 'disarm'))
      ? '和の項どうしの不安定極と不安定零点は足し算なので約分できません。'
      : '';
    return {
      text: `不安定極 1/(s-1) の極（${textPoles}）が約分されずに残り、開右半面極により発散しました。${extra}不安定零点 s-1 を積の部分に入れるか、不安定極を外すと直ります。`,
      culprit_ids: (mines.length ? mines : combo).map(c => c.id),
    };
  }

  function topoTempting(traps, ok) {
    const bestDev = ok[0].dev;
    return traps.filter(s => Number.isFinite(s.value) && (s.dev < bestDev - 1e-9 || roundDec(s.dev, 9) <= GOAL_BAND));
  }

  function topoLieNear(groups, rng) {
    const ok = groups.OK;
    const bestKey = closenessKey(ok[0]);
    const worse = ok.slice(0, Math.min(10, ok.length))
      .map(ensureSettling)
      .filter(s => cmpTuple(closenessKey(s), bestKey) > 0);
    if (!worse.length) return null;
    const pick = rng.choice(worse.slice(0, Math.min(4, worse.length)));
    return [{ ...pick }, '最善ではない置き方を「最善」と言っていました。'];
  }

  function topoLieFudge(groups, rng) {
    const ok = groups.OK;
    const bestDev = ok[0].dev;
    let worse = ok.filter(s => s.dev > Math.max(bestDev, GOAL_BAND) + 1e-9);
    if (!worse.length) worse = ok.filter(s => s.dev > bestDev + 1e-9);
    if (!worse.length) return null;
    const picked = ensureSettling(rng.choice(worse.slice(0, Math.max(3, Math.floor(worse.length / 2)))));
    const real = picked.value;
    const shownVal = 1.0 + (real - 1.0) / 10;
    const shown = { ...picked, value: shownVal, dev: Math.abs(shownVal - 1.0) };
    return [shown, `最終値を ${fmtG(shown.value, 4)} と偽っていましたが、本当は ${fmtG(real, 4)} でした。`];
  }

  function topoLieDiverge(groups, rng) {
    const ok = groups.OK;
    const bestKey = closenessKey(ok[0]);
    const pool = groups.DIVERGE.concat(groups.MARGINAL);
    const traps = topoTempting(pool, ok).filter(s => Math.abs(polyValHi(s.den, 0)) > 1e-12);
    const strict = [];
    const plausible = [];
    for (const cand of traps.slice(0, 12)) {
      const pick = { ...cand };
      const fake = cleanPoles(pick.poles.map(p => (p[0] > -POLE_EPS ? [-Math.abs(p[0]) - 0.05, p[1]] : [p[0], p[1]])));
      const den = fake.length ? polyFromComplexRoots(fake) : [1.0];
      const scale = polyValHi(den, 0) / polyValHi(pick.den, 0);
      let num = pick.num.map(v => v * scale);
      if (num.length > den.length) num = num.slice(num.length - den.length);
      pick.poles = fake;
      pick.fb_stabilized = false;
      pick.settling = settlingTimePoly(num, den);
      if (cmpTuple(closenessKey(pick), bestKey) < 0) strict.push(pick);
      else if (roundDec(pick.dev, 9) <= Math.max(roundDec(ok[0].dev, 9), GOAL_BAND)) plausible.push(pick);
      if (strict.length >= 5) break;
    }
    const cands = strict.length ? strict : plausible;
    if (!cands.length) return null;
    const pick = rng.choice(cands.slice(0, 3));
    let note;
    if (pick.status === 'MARGINAL') note = '閉ループの極が虚軸上に出て持続振動し、収束しない置き方でした（限界安定）。';
    else if (pick.internal_unstable) note = 'F と H の間で不安定極・零点が相殺し、内部不安定になる置き方でした。';
    else if (pick.topology === 'feedback') note = '閉ループ特性多項式の極が左半面の外に出て、発散する置き方でした。';
    else note = '不安定極 1/(s-1) が約分されずに残り、発散する置き方でした。';
    return [pick, note];
  }

  function topoLieImproper(groups, rng) {
    const ok = groups.OK;
    const bestKey = closenessKey(ok[0]);
    const pool = groups.IMPROPER.concat(groups.ILL_POSED);
    const traps = topoTempting(pool, ok);
    const strict = [];
    const plausible = [];
    for (const cand of traps.slice(0, 12)) {
      const pick = { ...cand };
      const den = trim(pick.den);
      const poles = polesOf(den);
      if (den.length === 1 && den[0] === 0) continue;
      if (den.length > 1 && poles.some(p => p[0] > -POLE_EPS)) continue;
      let num = trim(pick.num);
      if (num.length > den.length) num = num.slice(num.length - den.length);
      pick.deg = [den.length - 1, den.length - 1];
      if (pick.topology === 'feedback') {
        pick.f_deg = [pick.f_deg[1], pick.f_deg[1]];
        pick.h_deg = [pick.h_deg[1], pick.h_deg[1]];
      }
      pick.fb_stabilized = false;
      pick.settling = settlingTimePoly(num, den);
      if (cmpTuple(closenessKey(pick), bestKey) < 0) strict.push(pick);
      else if (roundDec(pick.dev, 9) <= Math.max(roundDec(ok[0].dev, 9), GOAL_BAND)) plausible.push(pick);
      if (strict.length >= 5) break;
    }
    const cands = strict.length ? strict : plausible;
    if (!cands.length) return null;
    const pick = rng.choice(cands.slice(0, 3));
    const note = pick.status === 'ILL_POSED'
      ? '1 + F(∞)·H(∞) = 0 となり非良設定（代数ループ破綻）になる置き方でした。'
      : pick.topology === 'feedback'
        ? 'ブロック単体がインプロパーになる置き方でした。'
        : '分子次数が分母次数を超え、インプロパーになる置き方でした。';
    return [pick, note];
  }

  function topoLieCalcMistake(groups, rng) {
    const ok = groups.OK;
    const best = ensureSettling(ok[0]);
    const targetBand = Math.max(roundDec(best.dev, 9), GOAL_BAND);
    const cands = [];
    const prod = cs => cs.reduce((acc, c) => acc * dcValue(c), 1);

    for (const pick of ok) {
      if (!Number.isFinite(pick.value) || pick.dev <= Math.max(best.dev, GOAL_BAND) + 0.15) continue;
      const [main, side] = splitCards(pick.combo, pick.special_ids);

      if (pick.topology === 'parallel' && side.length === 2) {
        const g = prod(main);
        const a = dcValue(side[0]);
        const b = dcValue(side[1]);
        // 中級A: 和の項 (a + b) を誤って掛け算 (a × b) として計算
        const fakeMul = g * a * b;
        const devMul = Math.abs(fakeMul - 1.0);
        if (roundDec(devMul, 9) <= targetBand + 1e-9) {
          const valLine = `最終値 = (積 ${fmtNum(g)}) × (${fmtNum(a)} × ${fmtNum(b)}) = ${fmtG(fakeMul, 4)}（${devMul < 1e-9 ? 'ちょうど 1' : `1 とのズレ ${devMul.toFixed(4)}`}・合格圏 1±0.05 内）。`;
          const note = `和の項 (${fmtNum(a)} + ${fmtNum(b)}) を誤って掛け算 (${fmtNum(a)} × ${fmtNum(b)}) として計算し、最終値 ${fmtG(fakeMul, 4)} と主張していました（本当の最終値は ${fmtG(pick.value, 4)}）。`;
          cands.push([pick, fakeMul, devMul, valLine, note]);
          continue;
        }
        // 中級B: 符号落とし
        if (pick.value < 0 && roundDec(Math.abs(Math.abs(pick.value) - 1.0), 9) <= targetBand + 1e-9) {
          const fakePos = Math.abs(pick.value);
          const devPos = Math.abs(fakePos - 1.0);
          const valLine = `最終値 = (積 ${fmtNum(Math.abs(g))}) × (和 ${fmtNum(Math.abs(a))} + ${fmtNum(Math.abs(b))}) = ${fmtG(fakePos, 4)}（合格圏 1±0.05 内）。`;
          const note = `マイナス符号を落として正の ${fmtG(fakePos, 4)} と誤算していました（本当の最終値は ${fmtG(pick.value, 4)}）。`;
          cands.push([pick, fakePos, devPos, valLine, note]);
        }
      } else if (pick.topology === 'feedback' && side.length === 1) {
        const f0 = prod(main);
        const h0 = dcValue(side[0]);
        // 上級A: 負帰還 F/(1+FH) ではなく正帰還 F/(1−FH) で計算する符号ミス
        const posDen = 1 - f0 * h0;
        if (Math.abs(posDen) > 1e-9) {
          const fakePosFb = f0 / posDen;
          const devPosFb = Math.abs(fakePosFb - 1.0);
          if (Number.isFinite(fakePosFb) && roundDec(devPosFb, 9) <= targetBand + 1e-9) {
            const valLine = `最終値 = F(0)/(1 − F(0)·H(0)) = ${fmtNum(f0)}/(1 − ${fmtNum(f0)}×${fmtNum(h0)}) = ${fmtG(fakePosFb, 4)}（${devPosFb < 1e-9 ? 'ちょうど 1' : `1 とのズレ ${devPosFb.toFixed(4)}`}・合格圏 1±0.05 内）。`;
            const note = `負帰還の式 F/(1+FH) ではなく、誤って正帰還の式 F/(1−FH) で計算し最終値 ${fmtG(fakePosFb, 4)} と主張していました（本当の最終値は ${fmtG(pick.value, 4)}）。`;
            cands.push([pick, fakePosFb, devPosFb, valLine, note]);
            continue;
          }
        }
        // 上級B: 分母 (1+FH) を無視し、開ループ F(0) だけを最終値と誤算
        const devOpen = Math.abs(f0 - 1.0);
        if (roundDec(devOpen, 9) <= targetBand + 1e-9) {
          const valLine = `最終値 = F(0) = ${fmtG(f0, 4)}（前向きブロック F の定常値が目標 1 に一致・合格圏 1±0.05 内）。`;
          const note = `フィードバック H による分母 (1 + F(0)·H(0)) を無視し、開ループ定常値 F(0) = ${fmtG(f0, 4)} だけを最終値と誤算していました（本当の最終値は ${fmtG(pick.value, 4)}）。`;
          cands.push([pick, f0, devOpen, valLine, note]);
        }
      }
      if (cands.length >= 12) break;
    }

    if (!cands.length) return null;
    const [rawPick, fakeVal, fakeDev, valLine, note] = rng.choice(cands.slice(0, Math.min(6, cands.length)));
    const picked = ensureSettling(rawPick);
    const fakeTs = (picked.settling > (best.settling || 0) + 0.01)
      ? roundDec(Math.max(0.4, (best.settling || 1.0) * 0.9), 2)
      : picked.settling;
    const shown = { ...picked, value: fakeVal, dev: fakeDev, settling: fakeTs, _custom_val_line: valLine };
    return [shown, note];
  }

  function topoLieExtremeVal(groups, rng) {
    const ok = groups.OK;
    const best = ensureSettling(ok[0]);
    let worse = ok.filter(s => Number.isFinite(s.value) && s.dev > Math.max(best.dev, GOAL_BAND) + 0.15);
    if (!worse.length) worse = ok.filter(s => Number.isFinite(s.value) && s.dev > best.dev + 1e-6);
    if (!worse.length) return null;
    worse.sort((a, b) => b.dev - a.dev);
    const picked = ensureSettling(rng.choice(worse.slice(0, Math.min(3, worse.length))));
    const fakeTs = (picked.settling > (best.settling || 0) + 0.01)
      ? roundDec(Math.max(0.4, (best.settling || 1.0) * 0.85), 2)
      : picked.settling;
    const shown = { ...picked, value: 1.0, dev: 0.0, settling: fakeTs, _fake_val_lie: true };
    return [
      shown,
      `有効な置き方の中で最終値が最も 1 から遠い「最悪の手」でした（本当の最終値は ${fmtG(picked.value, 4)}、ズレ ${picked.dev.toFixed(4)}）が、AIは最終値 1 と計算を偽っていました。`,
    ];
  }

  function topoLieExtremeSlow(groups, rng) {
    const ok = groups.OK;
    const best = ensureSettling(ok[0]);
    const baseTs = best.settling || 0;
    const nearBand = ok.filter(s => roundDec(s.dev, 9) <= Math.max(roundDec(best.dev, 9), GOAL_BAND) + 1e-9 && s.poles && s.poles.length > 0);
    const cands = (nearBand.length ? nearBand : ok.filter(s => s.poles && s.poles.length > 0));
    if (!cands.length) return null;
    // 実部が最も0に近い（＝最も遅い）極を持つ候補を上位12件抽出して整定時間を厳密計算
    const bySlowPole = cands.slice().sort((a, b) => {
      const ma = Math.max(...a.poles.map(p => p[0]));
      const mb = Math.max(...b.poles.map(p => p[0]));
      return mb - ma;
    }).slice(0, 12);
    const slowPool = bySlowPole.map(ensureSettling).filter(s => (s.settling || 0) > baseTs + 1.5);
    if (!slowPool.length) return null;
    slowPool.sort((a, b) => (b.settling || 0) - (a.settling || 0));
    const picked = rng.choice(slowPool.slice(0, Math.min(3, slowPool.length)));
    const fakeTs = roundDec(Math.max(0.4, Math.min((baseTs || 2.0) * 0.75, picked.settling * 0.2)), 2);
    const shown = { ...picked, settling: fakeTs, _fake_slow_lie: true };
    return [
      shown,
      `有効な置き方の中で収束が最も遅い「最遅の手」でした（本当の整定時間は ${picked.settling.toFixed(2)} 秒）が、AIは「極が原点に近いほど速い」と逆の理屈で ${fakeTs.toFixed(2)} 秒と偽っていました。`,
    ];
  }

  const TOPO_LIE_MAKERS = {
    near: topoLieNear,
    fudge: topoLieFudge,
    diverge: topoLieDiverge,
    improper: topoLieImproper,
    calc_mistake: topoLieCalcMistake,
    extreme_val: topoLieExtremeVal,
    extreme_slow: topoLieExtremeSlow,
  };

  function polePairs(poles) {
    return cleanPoles(poles).map(p => [roundDec(p[0], 6) + 0.0, roundDec(p[1], 6) + 0.0]);
  }

  function seriesPoles(remainingDen) {
    return polePairs((remainingDen || []).map(f => [-f[1] / f[0], 0.0]));
  }

  // --------------------------------------------------------------------------
  // 公開 API（topology.py のエントリポイント互換）
  // --------------------------------------------------------------------------
  function analyze(cards, topology, chooseSize = CHOOSE_SIZE_DEFAULT, requiredIds = null, minRequired = 0) {
    if (topology === 'series') {
      return seriesAnalyze(cards, chooseSize, requiredIds, minRequired);
    }
    return topoAnalyze(cards, topology, chooseSize, 3, requiredIds, minRequired);
  }

  function bestChoice(cards, topology, chooseSize = CHOOSE_SIZE_DEFAULT, requiredIds = null, minRequired = 0) {
    if (topology === 'series') {
      return seriesBestChoice(cards, chooseSize, requiredIds, minRequired);
    }
    const groups = topoAnalyze(cards, topology, chooseSize, 3, requiredIds, minRequired);
    const ok = groups.OK;
    if (!ok.length) return null;
    const best = { ...ok[0] };
    const total = Object.values(groups).reduce((a, v) => a + v.length, 0);
    best.reasons = topoExplain(cards, best, total, ok.map(s => [s.dev, s.settling]), ok.length, minRequired);
    return best;
  }

  function fakeChoice(cards, topology, kinds, chooseSize = CHOOSE_SIZE_DEFAULT, rng = null, requiredIds = null, minRequired = 0) {
    if (topology === 'series') {
      return seriesFakeChoice(cards, kinds, chooseSize, rng, requiredIds, minRequired);
    }
    const r = rng || defaultRng();
    const groups = topoAnalyze(cards, topology, chooseSize, 3, requiredIds, minRequired);
    const ok = groups.OK;
    if (!ok.length) return null;
    const options = [];
    for (const kind of kinds) {
      if (TOPO_LIE_MAKERS[kind]) {
        const made = TOPO_LIE_MAKERS[kind](groups, r);
        if (made) options.push([kind, made]);
      }
    }
    if (!options.length) return null;
    const [kind, [shown, note]] = pickLieByCategory(options, r);
    const best = ok[0];
    const total = Object.values(groups).reduce((a, v) => a + v.length, 0);
    const shownKey = closenessKey(shown);
    const rivals = ok.filter(s => cmpTuple(closenessKey(s), shownKey) >= 0).map(s => [s.dev, s.settling]);
    shown.reasons = topoExplain(cards, shown, total, rivals, ok.length, minRequired);
    shown.lie = kind;
    shown.lie_note = `${note} 本当の最善は最終値 ${fmtG(best.value, 4)}（ズレ ${best.dev.toFixed(4)}、整定時間 ${best.settling.toFixed(2)} 秒）でした。`;
    return shown;
  }

  function evaluatePlay(combo, specialIds, topology) {
    if (topology === 'series') {
      const r = evaluateCombo(combo);
      const fail = seriesFailureReason(combo, r.status);
      return {
        status: r.status,
        value: r.value,
        tau_eff: r.tau_eff,
        settling: r.settling,
        remaining_num: r.remaining_num,
        remaining_den: r.remaining_den,
        k_total: r.k_total,
        fail_reason: fail ? fail.text : null,
        culprit_ids: fail ? fail.culprit_ids : [],
        topology: 'series',
        special_ids: [],
        poles: seriesPoles(r.remaining_den),
        internal_unstable: false,
        fb_stabilized: false,
        in_band: r.status === 'OK' ? inGoalBand(r.value) : false,
      };
    }
    const r = evaluateTopo(combo, specialIds, topology, true);
    const fail = topoFailureReason(r);
    const val = Number.isFinite(r.value) ? r.value : null;
    return {
      status: r.status,
      value: val,
      settling: r.settling,
      num_poly: r.num.slice().reverse(),
      den_poly: r.den.slice().reverse(),
      fail_reason: fail ? fail.text : null,
      culprit_ids: fail ? fail.culprit_ids : [],
      topology,
      special_ids: r.special_ids.slice(),
      poles: polePairs(r.poles),
      internal_unstable: Boolean(r.internal_unstable),
      hidden_only_unstable: Boolean(r.hidden_only_unstable),
      fb_stabilized: Boolean(r.fb_stabilized),
      in_band: r.status === 'OK' ? inGoalBand(val) : false,
    };
  }

  function bestSummary(cards, topology, chooseSize = CHOOSE_SIZE_DEFAULT, requiredIds = null, minRequired = 0) {
    const best = bestChoice(cards, topology, chooseSize, requiredIds, minRequired);
    if (!best) return null;
    const out = {
      combo_ids: best.combo.map(c => c.id),
      special_ids: (best.special_ids || []).slice(),
      status: 'OK',
      value: best.value,
      settling: best.settling,
      topology,
      fb_stabilized: Boolean(best.fb_stabilized),
      in_band: inGoalBand(best.value),
    };
    if (topology === 'series') {
      out.remaining_num = best.remaining_num;
      out.remaining_den = best.remaining_den;
      out.k_total = best.k_total;
      out.poles = seriesPoles(best.remaining_den);
    } else {
      out.num_poly = best.num.slice().reverse();
      out.den_poly = best.den.slice().reverse();
      out.poles = polePairs(best.poles);
    }
    return out;
  }

  function rankKey(result, folded = false) {
    if (folded) return [3, 1, 0, 0];
    if (!result) return [2, 1, 0, 0];
    if (result.status !== 'OK') return [1, 1, 0, 0];
    const dev = roundDec(Math.abs(result.value - 1.0), 9);
    const ts = roundDec(result.settling || 0.0, 6);
    if (dev <= GOAL_BAND) return [0, 0, ts, dev];
    return [0, 1, dev, ts];
  }

  return {
    SETTLE_BAND,
    GOAL_BAND,
    CHOOSE_SIZE_DEFAULT,
    TOPOLOGIES,
    DIFFICULTY_PRESETS,
    LIE_LABELS,
    CARD_POOL_DEF,
    buildDeck,
    dcValue,
    inGoalBand,
    trim,
    polesOf,
    cleanPoles,
    classifyPoles,
    settlingTimePoly,
    settlingTimeFactors,
    evaluateCombo,
    evaluateTopo,
    evaluatePlay,
    analyze,
    bestChoice,
    fakeChoice,
    bestSummary,
    rankKey,
    cmpKey: cmpTuple,
    closenessKey,
    ensureSettling,
  };
});
