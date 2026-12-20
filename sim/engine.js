/* 模拟食堂 · 推理引擎（纯函数，无 DOM、无依赖；浏览器与 Node 共用）
 * infer(obs, ctx) 只接受：观测 obs = {amountObs, mode, weightObs, sigma|weightTolerance, weightMode}
 * 与公开上下文 ctx = {pool, allowedCounts, maxQuestions}。绝不接触点单真值。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.SimEngine = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const FLAGS = { soup: 1, rice: 2, noodle: 4, meat: 8, veg: 16, fried: 32, staple: 64, egg: 128, fruit: 256, drink: 512 };
  const ROUNDING_MODES = ['round', 'floor', 'ceil', 'tenth'];
  const ROUNDING_LABEL = { round: '四舍五入到元', floor: '向下取整到元', ceil: '向上取整到元', tenth: '精确到 0.1 元' };
  const CONFIDENT = 0.8;

  function observeAmount(totalCents, mode) {
    if (mode === 'floor') return Math.floor(totalCents / 100);
    if (mode === 'ceil') return Math.ceil(totalCents / 100);
    if (mode === 'tenth') return Math.round(totalCents / 10); // 单位：角
    return Math.round(totalCents / 100); // round
  }
  function formatAmount(amountObs, mode) {
    return mode === 'tenth' ? '¥' + (amountObs / 10).toFixed(1) : '¥' + amountObs;
  }
  function amountIntervalText(amountObs, mode) {
    const y = (c) => '¥' + (c / 100).toFixed(2);
    if (mode === 'floor') return `[${y(amountObs * 100)}, ${y((amountObs + 1) * 100)})`;
    if (mode === 'ceil') return `(${y((amountObs - 1) * 100)}, ${y(amountObs * 100)}]`;
    if (mode === 'tenth') return `[${y(amountObs * 10 - 5)}, ${y(amountObs * 10 + 5)})`;
    return `[${y(amountObs * 100 - 50)}, ${y(amountObs * 100 + 50)})`;
  }

  /* ---------- 公开上下文构造 ---------- */
  function dishObj(bundle, name, isPrimary) {
    const d = bundle.dishes[name];
    if (!d) throw new Error('未知菜品: ' + name);
    return {
      name, category: d.category, priceCents: d.priceCents, weight: d.weight,
      appearCount: d.appearCount, flags: d.flags, attrs: d.attrs, isPrimary: !!isPrimary,
      kcal: d.kcal, protein: d.protein, fat: d.fat, carb: d.carb, fiber: d.fiber,
      va: d.va, vc: d.vc, ca: d.ca, fe: d.fe, zn: d.zn, na: d.na,
    };
  }
  /** 从 bundle 构造公开上下文（菜单、餐次、楼层、限定菜池都是公开信息） */
  function makeContext(bundle, opts) {
    opts = opts || {};
    const { date, meal, floor } = opts;
    const floors = opts.floors || (floor ? [floor] : []);
    const allowedCounts = (opts.allowedCounts || [1, 2, 3, 4]).slice().sort((a, b) => a - b);
    let names = [], primary = new Set(), windows = [];
    if (opts.pool) {
      names = (typeof opts.pool === 'string' ? bundle.pools[opts.pool] : opts.pool).slice();
      for (const f of floors) {
        const mk = bundle.menus[`${date}|${meal}|${f}`];
        if (mk) mk.primary.forEach(d => primary.add(d));
      }
      if (opts.primaryFrom) {
        const mk = bundle.menus[opts.primaryFrom];
        if (mk) mk.primary.forEach(d => primary.add(d));
      }
    } else {
      const set = new Set();
      for (const f of floors) {
        const mk = bundle.menus[`${date}|${meal}|${f}`];
        if (!mk) throw new Error('没有该菜单: ' + `${date}|${meal}|${f}`);
        for (const w of mk.windows) {
          const dl = w.dishes.filter(d => !(opts.excludeFried) || !(bundle.dishes[d].category === '炸烤类' || bundle.dishes[d].attrs.fried));
          if (!dl.length) continue;
          windows.push({ name: w.name, dishes: dl });
          dl.forEach(d => { set.add(d); primary.add(mk.primary.includes(d) ? d : '__no__'); });
        }
        mk.primary.forEach(d => { if (set.has(d)) primary.add(d); });
      }
      names = [...set];
      primary = new Set([...primary].filter(d => d !== '__no__' && set.has(d)));
    }
    names = [...new Set(names)];
    const pool = names.map(n => dishObj(bundle, n, primary.has(n)));
    return {
      key: opts.key || `${date}|${meal}|${floors.join('+')}|${opts.pool ? (typeof opts.pool === 'string' ? opts.pool : 'custom') : ''}|${allowedCounts.join(',')}`,
      date, weekday: opts.weekday || (bundle.menus[`${date}|${meal}|${floors[0]}`] || {}).weekday,
      meal, floors, floorLabel: floors.join(' / '), allowedCounts, pool, windows,
      maxQuestions: opts.maxQuestions || 8, source: opts.source || 'menu',
    };
  }

  /* ---------- 组合枚举 + 金额桶 ---------- */
  const prepCache = new WeakMap();
  function prepare(ctx) {
    let prep = prepCache.get(ctx);
    if (prep) return prep;
    const pool = ctx.pool, n = pool.length;
    const counts = ctx.allowedCounts.filter(k => k >= 1 && k <= 4 && k <= n);
    const choose = (nn, k) => { let r = 1; for (let i = 1; i <= k; i++) r = r * (nn - k + i) / i; return Math.round(r); };
    const total = counts.reduce((s, k) => s + choose(n, k), 0);
    const price = new Int32Array(total), weight = new Float64Array(total), flags = new Int32Array(total);
    const cnt = new Uint8Array(total), memb = new Int16Array(total * 4).fill(-1), prior = new Float64Array(total);
    const dp = pool.map(d => 0.22 * Math.log(1 + d.appearCount) + (d.isPrimary ? 0.35 : 0));
    const dishBase = pool.map((d, i) => dp[i] + (d.attrs.veg ? 0.05 : 0));
    let t = 0;
    function emit(sel) {
      let p = 0, w = 0, fl = 0, base = 0, staples = 0;
      for (let j = 0; j < sel.length; j++) {
        const i = sel[j], d = pool[i];
        p += d.priceCents; w += d.weight; fl |= d.flags; base += dishBase[i];
        memb[t * 4 + j] = i;
        if (d.attrs.staple) staples++;
      }
      cnt[t] = sel.length; price[t] = p; weight[t] = w; flags[t] = fl;
      let lp = base;
      if (staples > 1) lp -= 1.5 * (staples - 1);
      if (fl & FLAGS.veg) lp += 0.15;
      if ((fl & FLAGS.meat) || (fl & FLAGS.egg)) lp += 0.10;
      if (fl & FLAGS.soup) lp += 0.05;
      prior[t] = lp;
      t++;
    }
    const sel = [];
    function rec(start, k) {
      if (sel.length === k) { emit(sel); return; }
      for (let i = start; i < n; i++) { sel.push(i); rec(i + 1, k); sel.pop(); }
    }
    for (const k of counts) rec(0, k);
    prep = { ctx, total, price, weight, flags, cnt, memb, prior, pool, allowedCounts: counts, bucketsByMode: {} };
    prepCache.set(ctx, prep);
    return prep;
  }
  function getBucket(prep, mode) {
    let bm = prep.bucketsByMode[mode];
    if (bm) return bm;
    bm = new Map();
    const { price, total } = prep;
    for (let i = 0; i < total; i++) {
      const k = observeAmount(price[i], mode);
      let arr = bm.get(k); if (!arr) { arr = []; bm.set(k, arr); }
      arr.push(i);
    }
    for (const [k, arr] of bm) bm.set(k, Int32Array.from(arr));
    prep.bucketsByMode[mode] = bm;
    return bm;
  }
  function comboInfo(prep, i) {
    const dishes = [];
    for (let j = 0; j < prep.cnt[i]; j++) dishes.push(prep.pool[prep.memb[i * 4 + j]].name);
    return { dishes, count: prep.cnt[i], priceCents: prep.price[i], weight: prep.weight[i] };
  }

  /* ---------- 后验与提问 ---------- */
  function entropyOf(probs) {
    let h = 0;
    for (let i = 0; i < probs.length; i++) { const p = probs[i]; if (p > 1e-300) h -= p * Math.log(p); }
    return h;
  }
  function normalizeWeights(ws) {
    let s = 0; for (let i = 0; i < ws.length; i++) s += ws[i];
    const probs = new Float64Array(ws.length);
    if (s > 0) for (let i = 0; i < ws.length; i++) probs[i] = ws[i] / s;
    return probs;
  }
  function questionDefs(state) {
    const { prep } = state, ctx = prep.ctx, n = prep.pool.length;
    const defs = [];
    const add = (key, kind, text, param) => defs.push({ key, kind, text, param });
    if (prep.allowedCounts.length > 1) {
      for (const k of prep.allowedCounts) add('count:' + k, 'count', `这盘里一共有 ${k} 份菜吗？`, k);
    }
    const flagQ = [
      ['soup', '里面有汤粥或带馅类的菜吗？'], ['rice', '里面有米饭类的菜吗？'],
      ['noodle', '里面有面、粉、米线这类主食吗？'], ['meat', '里面有荤菜吗？'],
      ['veg', '里面有素菜吗？'], ['fried', '里面有炸烤类的菜吗？'],
    ];
    for (const [f, text] of flagQ) add('flag:' + f, 'flag', text, f);
    return { defs, n };
  }
  function testPredicate(prep, i, def) {
    if (def.kind === 'count') return prep.cnt[i] === def.param;
    if (def.kind === 'flag') return (prep.flags[i] & FLAGS[def.param]) !== 0;
    if (def.kind === 'dish') {
      const c = prep.cnt[i];
      for (let j = 0; j < c; j++) if (prep.memb[i * 4 + j] === def.param) return true;
      return false;
    }
    return false;
  }
  function computeQuestions(state) {
    const m = state.idx.length;
    if (m <= 1) return [];
    const { prep } = state, probs = state.probs, H = state.entropy;
    const { defs, n } = questionDefs(state);
    // 各菜边际概率（用于选“某高概率菜是否出现”）
    const marg = new Float64Array(n);
    for (let c = 0; c < m; c++) {
      const i = state.idx[c], p = probs[c], k = prep.cnt[i];
      for (let j = 0; j < k; j++) marg[prep.memb[i * 4 + j]] += p;
    }
    for (let d = 0; d < n; d++) {
      const p = marg[d];
      if (p > 0.03 && p < 0.97) defs.push({ key: 'dish:' + prep.pool[d].name, kind: 'dish', text: `里面有「${prep.pool[d].name}」吗？`, param: d, sortKey: Math.abs(p - 0.5) });
    }
    const dishQs = defs.filter(d => d.kind === 'dish').sort((a, b) => a.sortKey - b.sortKey).slice(0, 6);
    const all = defs.filter(d => d.kind !== 'dish').concat(dishQs);
    const out = [];
    for (const def of all) {
      let py = 0, syl = 0, pn = 0, syln = 0;
      for (let c = 0; c < m; c++) {
        const p = probs[c]; if (p <= 0) continue;
        if (testPredicate(prep, state.idx[c], def)) { py += p; syl += p * Math.log(p); }
        else { pn += p; syln += p * Math.log(p); }
      }
      if (py < 0.01 || pn < 0.01) continue;
      const Hy = Math.log(py) - syl / py, Hn = Math.log(pn) - syln / pn;
      const eig = H - (py * Hy + pn * Hn);
      if (eig > 1e-5) out.push({ key: def.key, kind: def.kind, text: def.text, param: def.param, pYes: py, eig });
    }
    out.sort((a, b) => b.eig - a.eig || a.key.localeCompare(b.key));
    return out;
  }

  function buildSnapshot(state, topN) {
    topN = topN || 5;
    const { prep, probs } = state, m = state.idx.length;
    const order = Array.from({ length: m }, (_, i) => i).sort((a, b) => probs[b] - probs[a] || state.idx[a] - state.idx[b]);
    const top = order.slice(0, topN).map((c, r) => {
      const i = state.idx[c], info = comboInfo(prep, i);
      return { rank: r + 1, dishes: info.dishes, count: info.count, priceCents: info.priceCents, priceYuan: info.priceCents / 100, weight: info.weight, prob: probs[c] };
    });
    const top1 = m ? probs[order[0]] : 0;
    let eff = 0; for (let i = 0; i < m; i++) if (probs[i] >= 1e-4) eff++;
    const verdict = m === 0 ? 'empty' : (m === 1 ? 'unique' : (top1 >= CONFIDENT ? 'confident' : 'uncertain'));
    return {
      top, top1Prob: top1, candidateCount: m, effectiveCount: eff, rawCandidates: state.rawCandidates,
      entropy: state.entropy, normalizedEntropy: m > 1 ? state.entropy / Math.log(m) : 0,
      verdict, unique: m === 1, confident: verdict !== 'uncertain',
      questionCount: state.history.length, maxQuestions: state.ctx.maxQuestions,
      observed: { amountObs: state.obs.amountObs, mode: state.obs.mode, weightObs: state.obs.weightObs, sigma: state.obs.sigma },
    };
  }

  function createSession(obs, ctx) {
    const prep = prepare(ctx);
    const mode = obs.mode || 'round';
    const bucket = getBucket(prep, mode).get(obs.amountObs) || new Int32Array(0);
    const hard = obs.weightMode === 'hard' && obs.weightTolerance != null;
    const sigma = obs.sigma != null ? obs.sigma : 10;
    const tol = obs.weightTolerance != null ? obs.weightTolerance : 10;
    const rels = new Float64Array(bucket.length);
    let maxRel = -Infinity;
    for (let j = 0; j < bucket.length; j++) {
      const i = bucket[j], d = prep.weight[i] - obs.weightObs;
      if (hard) {
        if (Math.abs(d) > tol) { rels[j] = -Infinity; continue; }
        rels[j] = prep.prior[i];
      } else {
        const s = sigma > 0 ? sigma : 1e-6;
        rels[j] = prep.prior[i] - 0.5 * (d / s) * (d / s);
      }
      if (rels[j] > maxRel) maxRel = rels[j];
    }
    const idxArr = [], wArr = [];
    for (let j = 0; j < bucket.length; j++) {
      const r = rels[j];
      if (r === -Infinity || r < maxRel - 30) continue;
      idxArr.push(bucket[j]); wArr.push(Math.exp(r - maxRel));
    }
    const state = {
      obs, ctx, prep, rawCandidates: bucket.length,
      idx: Int32Array.from(idxArr), weights: Float64Array.from(wArr),
      probs: normalizeWeights(wArr), entropy: 0, asked: [], history: [], version: 0,
    };
    state.entropy = entropyOf(state.probs);

    const session = {
      obs, ctx, prep,
      snapshot(topN) { return buildSnapshot(state, topN || 5); },
      posterior(limit) {
        limit = limit || 200;
        const m = state.idx.length;
        const order = Array.from({ length: m }, (_, i) => i).sort((a, b) => state.probs[b] - state.probs[a] || state.idx[a] - state.idx[b]);
        const out = [], take = Math.min(limit, m);
        let mass = 0;
        for (let r = 0; r < take; r++) {
          const c = order[r], info = comboInfo(prep, state.idx[c]);
          out.push({ dishes: info.dishes, count: info.count, priceCents: info.priceCents, weight: info.weight, prob: state.probs[c] });
          mass += state.probs[c];
        }
        return { combos: out, total: m, coveredMass: mass };
      },
      questions() { return computeQuestions(state); },
      nextQuestion() {
        if (state.idx.length <= 1) return null;
        if (state.history.length >= (ctx.maxQuestions || 8)) return null;
        const qs = computeQuestions(state);
        return qs.length ? qs[0] : null;
      },
      ask(key, yes) {
        if (state.idx.length <= 1) return { ok: false, reason: 'resolved' };
        const def = computeQuestions(state).find(q => q.key === key);
        if (!def) return { ok: false, reason: 'stale' };
        const before = state.idx.length;
        const ni = [], nw = [];
        for (let c = 0; c < before; c++) {
          if (testPredicate(prep, state.idx[c], def) === !!yes) { ni.push(state.idx[c]); nw.push(state.weights[c]); }
        }
        if (!ni.length) return { ok: false, reason: 'contradiction', message: '这个回答与所有候选都矛盾，请核对后再答。' };
        state.idx = Int32Array.from(ni); state.weights = Float64Array.from(nw);
        state.probs = normalizeWeights(nw); state.entropy = entropyOf(state.probs);
        state.history.push({ key: def.key, text: def.text, answer: !!yes, eig: def.eig, pYes: def.pYes, before, after: state.idx.length });
        state.version++;
        return { ok: true, history: state.history[state.history.length - 1], snapshot: buildSnapshot(state, 5) };
      },
      history() { return state.history.slice(); },
      debugState() { return state; },
    };
    return session;
  }

  /** 需求接口：infer(observations, context) → 后验摘要（纯函数，不接触真值） */
  function infer(obs, ctx) {
    return createSession(obs, ctx).snapshot(5);
  }

  return {
    FLAGS, ROUNDING_MODES, ROUNDING_LABEL, CONFIDENT,
    observeAmount, formatAmount, amountIntervalText,
    makeContext, prepare, getBucket, comboInfo, createSession, infer,
    _internal: { computeQuestions, entropyOf },
  };
});
