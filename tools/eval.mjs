// 可复现评测脚本：node tools/eval.mjs [--quick]
// 输出：eval/results.json、eval/RESULTS.md，并在终端打印摘要。
// 评测只把「玩家真值组合」用于造观测与判分；infer 引擎本身仍然只接收观测+公开上下文。
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';
const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bundle = require(path.join(ROOT, 'data/bundle.js'));
const E = require(path.join(ROOT, 'sim/engine.js'));
const QUICK = process.argv.includes('--quick');
const SIGMAS = QUICK ? [1, 10] : [1, 3, 5, 10, 20];
const SAMPLE_PER_MENU = QUICK ? 8 : 24;
const MAXQ = 6;

function mulberry32(a) { return function () { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
function randn(rng) { let u = 0, v = 0; while (u === 0) u = rng(); while (v === 0) v = rng(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); }
const r1 = (x) => Math.round(x * 10) / 10, r3 = (x) => Math.round(x * 1000) / 1000, pct = (x) => Math.round(x * 10000) / 100; // 百分数保留两位
const fmtBytes = (n) => (n / 1024).toFixed(1) + ' KB';

/** 精确枚举基准：对每个真实组合，候选 = 同桶 且 |W差| ≤ tol。返回精确汇总。 */
function exactHard(prep, mode, tol) {
  const buckets = E.getBucket(prep, mode);
  let N = prep.total, unique = 0, sumCand = 0, sumBucket = 0, maxCand = 0, trials = 0;
  for (const arr of buckets.values()) {
    const L = arr.length;
    sumBucket += L * L;
    if (L === 1) { unique += 1; sumCand += 1; trials += 1; continue; }
    const order = Array.from(arr).sort((a, b) => prep.weight[a] - prep.weight[b]);
    let lo = 0, hi = 0;
    for (let k = 0; k < L; k++) {
      const w = prep.weight[order[k]];
      while (prep.weight[order[lo]] < w - tol - 1e-9) lo++;
      if (hi < k) hi = k;
      while (hi + 1 < L && prep.weight[order[hi + 1]] <= w + tol + 1e-9) hi++;
      const c = hi - lo + 1;
      if (c === 1) unique++;
      sumCand += c; if (c > maxCand) maxCand = c; trials++;
    }
  }
  return { totalCombos: N, trials, uniqueCount: unique, uniqueRate: unique / trials, uniquePct: pct(unique / trials), meanCandidates: r3(sumCand / trials), maxCandidates: maxCand, amountOnlyMeanBucket: r3(sumBucket / trials) };
}

function answerOf(prep, tIdx, q) {
  if (q.kind === 'count') return prep.cnt[tIdx] === q.param;
  if (q.kind === 'flag') return (prep.flags[tIdx] & E.FLAGS[q.param]) !== 0;
  if (q.kind === 'dish') { for (let j = 0; j < prep.cnt[tIdx]; j++) if (prep.memb[tIdx * 4 + j] === q.param) return true; return false; }
  return false;
}
function truthKey(prep, tIdx) {
  const names = []; for (let j = 0; j < prep.cnt[tIdx]; j++) names.push(prep.pool[prep.memb[tIdx * 4 + j]].name);
  return names.sort().join('+');
}
function comboKey(c) { return c.dishes.slice().sort().join('+'); }

/** 单个真值样本：从头像/提问/判分一条龙（含可选随机提问对照） */
function simulate(prep, tIdx, obs, opts) {
  opts = opts || {};
  const truth = truthKey(prep, tIdx);
  const s = E.createSession(obs, prep.ctx);
  let snap = s.snapshot(5);
  const start = { top1: snap.top1Prob, top5Hit: snap.top.some(c => comboKey(c) === truth), effective: snap.effectiveCount, raw: snap.rawCandidates, verdict: snap.verdict };
  let questions = 0;
  const strategy = opts.strategy || 'eig';
  while (snap.verdict === 'uncertain' && questions < MAXQ) {
    let q;
    if (strategy === 'eig') q = s.nextQuestion();
    else {
      const qs = s.questions(); if (!qs.length) break;
      const pos = Math.min(qs.length - 1, Math.floor(opts.rng() * Math.min(qs.length, 8)));
      q = qs[pos];
    }
    if (!q) break;
    const ans = answerOf(prep, tIdx, q);
    const out = s.ask(q.key, ans);
    if (!out.ok) break;
    questions++; snap = out.snapshot;
  }
  return { start, questions, final: { verdict: snap.verdict, top1: snap.top1Prob, top5Hit: snap.top.some(c => comboKey(c) === truth), unique: snap.unique, correctUnique: snap.unique && comboKey(snap.top[0]) === truth, effective: snap.effectiveCount, candidateCount: snap.candidateCount }, top1CorrectAtStart: snap.top[0] ? comboKey(snap.top[0]) === truth : false };
}
function summarize(sims) {
  const n = sims.length;
  const avg = (f) => r3(sims.reduce((s, x) => s + f(x), 0) / n);
  const pc = (f) => pct(sims.filter(f).length / n);
  return {
    samples: n,
    startUniquePct: pc(x => x.start.verdict === 'unique'), startConfidentPct: pc(x => x.start.verdict !== 'uncertain'),
    startTop1ProbMean: avg(x => x.start.top1), startTop5HitPct: pc(x => x.start.top5Hit), startMeanEffective: avg(x => x.start.effective), startMeanRaw: avg(x => x.start.raw),
    avgQuestions: avg(x => x.questions), finalConfidentPct: pc(x => x.final.verdict !== 'uncertain'), finalUniquePct: pc(x => x.final.unique),
    finalTop5HitPct: pc(x => x.final.top5Hit), uniqueClaims: sims.filter(x => x.final.unique).length, uniqueCorrect: sims.filter(x => x.final.correctUnique).length,
    finalMeanEffective: avg(x => x.final.effective),
  };
}
function pickEven(n, k) { k = Math.min(k, n); const out = []; for (let i = 0; i < k; i++) out.push(Math.floor((i + 0.5) * n / k)); return out; }

// ---------- 1. 全菜单精确基准 ----------
const menuKeys = Object.keys(bundle.menus);
const menuRows = []; const agg = { round: {}, tenth: {} };
const sigAgg = {}; for (const sg of SIGMAS) sigAgg[sg] = { n: 0, top1: 0, top5: 0, eff: 0, raw: 0, startConf: 0, qSum: 0, qN: 0, finConf: 0, finHit: 0, uniq: 0, uniqOk: 0 };
const randAgg = { n: 0, qN: 0, qSum: 0, finConf: 0, finHit: 0 };
let seed = 20261220;
const tStart = Date.now();
menuKeys.forEach((key, mi) => {
  const m = bundle.menus[key]; const [date, meal, floor] = key.split('|');
  const ctx = E.makeContext(bundle, { date, meal, floor: [floor], allowedCounts: [1, 2, 3, 4], maxQuestions: MAXQ });
  const prep = E.prepare(ctx);
  const hardRound = exactHard(prep, 'round', 10);
  const hardTenth = exactHard(prep, 'tenth', 10);
  for (const [mode, tol, h] of [['round', 10, hardRound], ['tenth', 10, hardTenth]]) {
    const a = agg[mode];
    if (!a.trials) { Object.assign(a, { menus: 0, totalCombos: 0, trials: 0, uniqueCount: 0, meanCandidates: 0, maxCandidates: 0, byMeal: {} }); }
    a.menus++; a.totalCombos += h.totalCombos; a.trials += h.trials; a.uniqueCount += h.uniqueCount; a.meanCandidates += h.meanCandidates; a.maxCandidates = Math.max(a.maxCandidates, h.maxCandidates);
  }
  const sampleIdx = pickEven(prep.total, SAMPLE_PER_MENU);
  const gauss = {};
  for (const sg of SIGMAS) {
    const rng = mulberry32(seed + mi * 101 + sg * 7);
    const sims = [];
    for (const ti of sampleIdx) {
      const noise = sg > 0 ? sg * randn(rng) : 0;
      const obs = { amountObs: E.observeAmount(prep.price[ti], 'round'), mode: 'round', weightObs: prep.weight[ti] + noise, sigma: sg };
      const sim = simulate(prep, ti, obs);
      sims.push(sim);
      const A = sigAgg[sg];
      A.n++; A.top1 += sim.start.top1; A.top5 += sim.start.top5Hit ? 1 : 0; A.eff += sim.start.effective; A.raw += sim.start.raw; A.startConf += sim.start.verdict !== 'uncertain' ? 1 : 0;
      if (sim.questions > 0) { A.qSum += sim.questions; A.qN++; }
      A.finConf += sim.final.verdict !== 'uncertain' ? 1 : 0; A.finHit += sim.final.top5Hit ? 1 : 0; if (sim.final.unique) { A.uniq++; A.uniqOk += sim.final.correctUnique ? 1 : 0; }
    }
    gauss[sg] = summarize(sims);
    if (sg === 10 && !QUICK) {
      const rngR = mulberry32(seed + mi * 131 + 999);
      for (const ti of sampleIdx.slice(0, Math.min(12, sampleIdx.length))) {
        const noise = sg * randn(rngR);
        const obs = { amountObs: E.observeAmount(prep.price[ti], 'round'), mode: 'round', weightObs: prep.weight[ti] + noise, sigma: sg };
        const sim = simulate(prep, ti, obs, { strategy: 'random', rng: rngR });
        randAgg.n++; if (sim.questions > 0) { randAgg.qSum += sim.questions; randAgg.qN++; } randAgg.finConf += sim.final.verdict !== 'uncertain' ? 1 : 0; randAgg.finHit += sim.final.top5Hit ? 1 : 0;
      }
    }
  }
  const row = { key, date, meal, floor, dishes: prep.pool.length, combos: prep.total, exactRoundHard10: hardRound, exactTenthHard10: hardTenth, sampleGauss: gauss };
  menuRows.push(row);
  console.log(`[${String(mi + 1).padStart(2)}/25] ${key}  菜${prep.pool.length} 组合${prep.total}  hard±10g唯一率 ${hardRound.uniquePct}% 均值候选 ${hardRound.meanCandidates}  σ10唯一率 ${gauss[10] ? gauss[10].startUniquePct : '-'}% 平均有效候选 ${gauss[10] ? gauss[10].startMeanEffective : '-'} (${Date.now() - tStart}ms)`);
});
function finishAgg(mode) {
  const a = agg[mode];
  const byMeal = {};
  for (const row of menuRows) { const k = row.meal + '·' + row.floor; const h = mode === 'round' ? row.exactRoundHard10 : row.exactTenthHard10; if (!byMeal[k]) byMeal[k] = { trials: 0, unique: 0, sumCand: 0, menus: 0 }; const b = byMeal[k]; b.menus++; b.trials += h.trials; b.unique += h.uniqueCount; b.sumCand += h.meanCandidates * h.trials; }
  for (const k of Object.keys(byMeal)) { const b = byMeal[k]; b.uniquePct = pct(b.unique / b.trials); b.meanCandidates = r3(b.sumCand / b.trials); delete b.sumCand; }
  return { menus: a.menus, totalCombos: a.totalCombos, trials: a.trials, uniqueCount: a.uniqueCount, uniquePct: pct(a.uniqueCount / a.trials), meanCandidates: r3(a.meanCandidates / a.menus), maxCandidates: a.maxCandidates, byMeal };
}
const aggRound = finishAgg('round'), aggTenth = finishAgg('tenth');
function finishSig() {
  const out = {};
  for (const sg of SIGMAS) {
    const A = sigAgg[sg];
    out[sg] = { samples: A.n, startTop1ProbMean: r3(A.top1 / A.n), startTop5HitPct: pct(A.top5 / A.n), startMeanEffective: r3(A.eff / A.n), startMeanRaw: r3(A.raw / A.n), startConfidentPct: pct(A.startConf / A.n), avgQuestionsWhenNeeded: A.qN ? r3(A.qSum / A.qN) : 0, questionsNeededSamples: A.qN, finalConfidentPct: pct(A.finConf / A.n), finalTop5HitPct: pct(A.finHit / A.n), finalUniquePct: pct(A.uniq / A.n), uniqueClaims: A.uniq, uniquePrecisionPct: A.uniq ? pct(A.uniqOk / A.uniq) : null };
  }
  return out;
}
const gaussSummary = finishSig();

// ---------- 2. 入门关（8 菜 · 固定 2 份） ----------
const tctx = E.makeContext(bundle, { date: '2026-11-23', meal: '午餐', floor: '一层', pool: 'tutorial8', allowedCounts: [2], maxQuestions: 4 });
const tprep = E.prepare(tctx);
const tutorial = { dishes: tctx.pool.length, combos: tprep.total, exactRoundHard10: exactHard(tprep, 'round', 10), exactTenthHard10: exactHard(tprep, 'tenth', 10), gauss: {} };
for (const sg of [0.5, 1, 2, 3, 5, 10]) {
  const rng = mulberry32(777 + Math.round(sg * 10));
  const sims = [];
  for (let ti = 0; ti < tprep.total; ti++) {
    const noise = sg * randn(rng);
    sims.push(simulate(tprep, ti, { amountObs: E.observeAmount(tprep.price[ti], 'round'), mode: 'round', weightObs: tprep.weight[ti] + noise, sigma: sg }));
  }
  tutorial.gauss[sg] = summarize(sims);
}
// 逐菜池：一层午餐非炸烤 35 道
const nrCtx = E.makeContext(bundle, { date: '2026-11-23', meal: '午餐', floor: '一层', pool: 'lunch1Nofry', primaryFrom: '2026-11-23|午餐|一层', allowedCounts: [1, 2, 3, 4], maxQuestions: MAXQ });
const nrPrep = E.prepare(nrCtx);
const nofry = { dishes: nrCtx.pool.length, combos: nrPrep.total, exactRoundHard10: exactHard(nrPrep, 'round', 10) };
{ const rng = mulberry32(4242); const sims = []; for (const ti of pickEven(nrPrep.total, 60)) { const sim = simulate(nrPrep, ti, { amountObs: E.observeAmount(nrPrep.price[ti], 'round'), mode: 'round', weightObs: nrPrep.weight[ti] + 10 * randn(rng), sigma: 10 }); sims.push(sim); } nofry.gauss10 = summarize(sims); }

const results = {
  meta: { script: 'tools/eval.mjs', deterministic: true, note: '所有随机噪声由固定种子 mulberry32 生成；样本为均匀等距抽样。infer 只接收观测与公开上下文。', sigmas: SIGMAS, samplePerMenu: SAMPLE_PER_MENU, maxQuestions: MAXQ, quick: QUICK },
  rawFacts: bundle.meta.facts,
  fullMenus: { aggregate: { roundHard10: aggRound, tenthHard10: aggTenth, gaussBySigma: gaussSummary, randomBaselineSigma10: { ...randAgg, avgQuestionsWhenNeeded: randAgg.qN ? r3(randAgg.qSum / randAgg.qN) : 0, finalConfidentPct: pct(randAgg.finConf / randAgg.n), finalTop5HitPct: pct(randAgg.finHit / randAgg.n) } }, perMenu: menuRows },
  tutorial, nofry,
};
fs.mkdirSync(path.join(ROOT, 'eval'), { recursive: true });
fs.writeFileSync(path.join(ROOT, 'eval/results.json'), JSON.stringify(results, (k, v) => (typeof v === 'number' && !Number.isFinite(v)) ? null : v, 1));

// ---------- 3. 生成 RESULTS.md ----------
const L = [];
L.push('# 评测结果（eval/results.json 的可读版本）', '', `> 由 \`node tools/eval.mjs${QUICK ? ' --quick' : ''}\` 自动生成；固定随机种子，可复现。`, '');
L.push('## 1. 全菜单精确枚举：金额到元 + 重量 ±10g 硬区间', '', '| 模式 | 菜单数 | 组合总数 | 真值试验数 | 唯一确定率 | 平均候选数 | 单次最多候选 |', '|---|---|---|---|---|---|---|');
L.push(`| 四舍五入到元 | ${aggRound.menus} | ${aggRound.totalCombos} | ${aggRound.trials} | ${aggRound.uniquePct}% | ${aggRound.meanCandidates} | ${aggRound.maxCandidates} |`);
L.push(`| 精确到 0.1 元 | ${aggTenth.menus} | ${aggTenth.totalCombos} | ${aggTenth.trials} | ${aggTenth.uniquePct}% | ${aggTenth.meanCandidates} | ${aggTenth.maxCandidates} |`, '');
L.push('按餐次·楼层（四舍五入到元）：', '', '| 餐次·楼层 | 菜单数 | 唯一确定率 | 平均候选数 |', '|---|---|---|---|');
for (const [k, v] of Object.entries(aggRound.byMeal)) L.push(`| ${k} | ${v.menus} | ${v.uniquePct}% | ${v.meanCandidates} |`);
L.push('', '## 2. 全菜单抽样：重量高斯噪声与自适应提问（最多 6 问）', '', '| σ(g) | 样本 | 起始Top1概率均值 | 起始Top5命中 | 起始平均有效候选 | 初始自信率 | 需提问样本数 | 需提问时平均问数 | 提问后自信率 | 提问后Top5命中 | 唯一率 | 唯一判定正确率 |', '|---|---|---|---|---|---|---|---|---|---|---|---|---|');
for (const sg of SIGMAS) { const G = gaussSummary[sg]; L.push(`| ${sg} | ${G.samples} | ${G.startTop1ProbMean} | ${G.startTop5HitPct}% | ${G.startMeanEffective} | ${G.startConfidentPct}% | ${G.questionsNeededSamples} | ${G.avgQuestionsWhenNeeded} | ${G.finalConfidentPct}% | ${G.finalTop5HitPct}% | ${G.finalUniquePct}% | ${G.uniquePrecisionPct == null ? '—' : G.uniquePrecisionPct + '%'} |`); }
const R = results.fullMenus.aggregate.randomBaselineSigma10;
if (R.n) L.push('', `**对照（σ=10g）**：同一批抽样真值改用「随机选可问问题」策略：${R.n} 个样本，需提问者平均 ${R.avgQuestionsWhenNeeded} 问，最终自信率 ${R.finalConfidentPct}%，Top5 命中率 ${R.finalTop5HitPct}%；而按信息增益选问：需提问时平均 ${gaussSummary[10].avgQuestionsWhenNeeded} 问，最终自信率 ${gaussSummary[10].finalConfidentPct}%，Top5 命中率 ${gaussSummary[10].finalTop5HitPct}%。`);
L.push('', '> 注：「自信」= Top-1 概率 ≥ 80%；「唯一」= 后验只剩 1 个组合；「有效候选」= 后验概率 ≥ 0.01% 的组合数。Top-1 概率还受权重先验影响，唯一定位并不等于自动识别成功。', '');
L.push('## 3. 入门关（8 菜 · 固定 2 份 · 2026-11-23 午餐一层）', '', `组合数 ${tutorial.combos}；硬约束（到元 + ±10g）唯一率 **${tutorial.exactRoundHard10.uniquePct}%**（${tutorial.exactRoundHard10.uniqueCount}/${tutorial.exactRoundHard10.trials}），平均候选 ${tutorial.exactRoundHard10.meanCandidates}，最多 ${tutorial.exactRoundHard10.maxCandidates}；精确到 0.1 元唯一率 ${tutorial.exactTenthHard10.uniquePct}%。`, '');
L.push('| σ(g) | 样本数 | 起始唯一率 | 起始自信率 | 提问后唯一率 | 提问后自信率 | 提问后Top5命中 | 平均提问数 |', '|---|---|---|---|---|---|---|---|');
for (const sg of Object.keys(tutorial.gauss)) { const G = tutorial.gauss[sg]; L.push(`| ${sg} | ${G.samples} | ${G.startUniquePct}% | ${G.startConfidentPct}% | ${G.finalUniquePct}% | ${G.finalConfidentPct}% | ${G.finalTop5HitPct}% | ${G.avgQuestions} |`); }
L.push('', `**非炸烤菜池（2026-11-23 午餐一层 ${nofry.dishes} 道）**：组合 ${nofry.combos}，硬约束唯一率 ${nofry.exactRoundHard10.uniquePct}%，平均候选 ${nofry.exactRoundHard10.meanCandidates}；σ=10g 抽样 Top1 均值 ${nofry.gauss10.startTop1ProbMean}、提问后自信率 ${nofry.gauss10.finalConfidentPct}%。`, '');
L.push('## 4. 逐菜单明细', '', '| 菜单 | 菜数 | 组合数 | 硬约束唯一率 | 平均候选 | σ10 起始Top1均值 | σ10 平均有效候选 | σ10 提问后自信率 |', '|---|---|---|---|---|---|---|---|');
for (const r of menuRows) { const g = r.sampleGauss[10] || r.sampleGauss[Math.max(...SIGMAS)]; L.push(`| ${r.key} | ${r.dishes} | ${r.combos} | ${r.exactRoundHard10.uniquePct}% | ${r.exactRoundHard10.meanCandidates} | ${g ? g.startTop1ProbMean : '—'} | ${g ? g.startMeanEffective : '—'} | ${g ? g.finalConfidentPct + '%' : '—'} |`); }
L.push('', '## 5. 如何复现', '', '```bash', 'cd 模拟食堂', 'node tools/eval.mjs          # 完整测评', 'node tools/eval.mjs --quick  # 快速版（样本更少）', '```', '');
fs.writeFileSync(path.join(ROOT, 'eval/RESULTS.md'), L.join('\n'));

console.log('\n===== 汇总 =====');
console.log(`硬约束（到元+±10g）全菜单：唯一率 ${aggRound.uniquePct}%，平均候选 ${aggRound.meanCandidates}，最多 ${aggRound.maxCandidates}`);
console.log(`硬约束（0.1元+±10g）全菜单：唯一率 ${aggTenth.uniquePct}%，平均候选 ${aggTenth.meanCandidates}`);
for (const sg of SIGMAS) { const G = gaussSummary[sg]; console.log(`σ=${sg}g 抽样：起始Top1均值 ${G.startTop1ProbMean}  Top5命中 ${G.startTop5HitPct}%  平均有效候选 ${G.startMeanEffective}  需提问平均问数 ${G.avgQuestionsWhenNeeded}  提问后自信率 ${G.finalConfidentPct}%  Top5命中 ${G.finalTop5HitPct}%  唯一率 ${G.finalUniquePct}%`); }
if (R.n) console.log(`随机提问对照(σ=10)：需提问平均问数 ${R.avgQuestionsWhenNeeded}，自信率 ${R.finalConfidentPct}%，Top5命中 ${R.finalTop5HitPct}%`);
console.log(`入门关：硬约束唯一率 ${tutorial.exactRoundHard10.uniquePct}%（${tutorial.exactRoundHard10.uniqueCount}/${tutorial.exactRoundHard10.trials}），平均候选 ${tutorial.exactRoundHard10.meanCandidates}；σ=10 提问后唯一率 ${tutorial.gauss[10].finalUniquePct}%`);
console.log(`非炸烤池：唯一率 ${nofry.exactRoundHard10.uniquePct}%，平均候选 ${nofry.exactRoundHard10.meanCandidates}`);
console.log(`总耗时 ${((Date.now() - tStart) / 1000).toFixed(1)}s；输出 eval/results.json、eval/RESULTS.md`);
