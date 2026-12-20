// 模拟食堂 · 核心断言测试（零依赖，Node ≥18）
// 用法：node tests/run-tests.mjs   或   npm test
// 覆盖：原始数据哈希、金额观测模型、推断引擎（枚举/后验/提问/防作弊）、营养评分（规则手算例/零摄入/估算区间）。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');            // 模拟食堂/
// 原始只读数据目录：默认向上两级找「食堂」；也可用环境变量 CANTEEN_SRC 指定。找不到时只跳过原始哈希校验，其余测试照常运行。
const SRC = process.env.CANTEEN_SRC || path.resolve(ROOT, '..', '..', '食堂');
const require = createRequire(import.meta.url);
const B = require(path.join(ROOT, 'data/bundle.js'));
const E = require(path.join(ROOT, 'sim/engine.js'));
const N = require(path.join(ROOT, 'sim/nutrition.js'));
const D = require(path.join(ROOT, 'sim/detector.js'));
const DU = require(path.join(ROOT, 'sim/duel.js'));

let passed = 0; const failed = []; const asyncTests = [];
function test(name, fn) {
  try {
    const p = fn();
    if (p && typeof p.then === 'function') { asyncTests.push([name, p]); return; }
    passed++; console.log('  ✓ ' + name);
  }
  catch (e) { failed.push(name); console.log('  ✗ ' + name + '\n      ' + String(e && e.message || e).split('\n').join('\n      ')); }
}
const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;

console.log('一、原始数据完整性');
test('派生数据包记录的 6 个原始文件哈希，与仓库当前文件逐一一致（只读未改）', () => {
  if (!fs.existsSync(SRC)) { console.log('      · 跳过原始哈希校验：未找到只读数据目录（可用 CANTEEN_SRC 指向它）'); return; }
  const hashes = B.meta.sourceHashes;
  assert.equal(Object.keys(hashes).length, 6);
  for (const [rel, want] of Object.entries(hashes)) {
    const p = path.join(SRC, rel);
    assert.ok(fs.existsSync(p), '缺少原始文件 ' + rel);
    const got = crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
    assert.equal(got, want, `哈希不一致：${rel}`);
  }
});
test('菜谱规模：408 道菜，入门菜池 8 道，固定 2 份的入门组合恰好 28 个', () => {
  assert.equal(Object.keys(B.dishes).length, 408);
  assert.equal(B.pools.tutorial8.length, 8);
  assert.equal(B.pools.tutorial8.length * (B.pools.tutorial8.length - 1) / 2, 28);
  for (const d of Object.values(B.dishes)) {
    assert.ok(Number.isFinite(d.priceCents) && d.priceCents > 0, d.name + ' 价格异常');
    assert.ok(Number.isFinite(d.weight) && d.weight > 0, d.name + ' 重量异常');
  }
});

console.log('二、观测模型与推断引擎');
test('金额读数：四种取整模式在边界上的行为', () => {
  assert.equal(E.observeAmount(1200, 'round'), 12);
  assert.equal(E.observeAmount(1249, 'round'), 12);
  assert.equal(E.observeAmount(1250, 'round'), 13); // 四舍五入到元
  assert.equal(E.observeAmount(1299, 'floor'), 12);
  assert.equal(E.observeAmount(1200, 'floor'), 12);
  assert.equal(E.observeAmount(1200, 'ceil'), 12);
  assert.equal(E.observeAmount(1201, 'ceil'), 13);
  assert.equal(E.observeAmount(1250, 'tenth'), 125); // 单位：角 → ¥12.5
  assert.equal(E.formatAmount(125, 'tenth'), '¥12.5');
  assert.equal(E.formatAmount(12, 'round'), '¥12');
});
test('组合枚举量正确：全楼层午餐一层 1–4 份无重复 = C(n,1)+C(n,2)+C(n,3)+C(n,4)', () => {
  const ctx = E.makeContext(B, { date: '2026-11-23', meal: '午餐', floors: ['一层'], allowedCounts: [1, 2, 3, 4], maxQuestions: 8 });
  const prep = E.prepare(ctx); const n = ctx.pool.length;
  const C = (k) => { let r = 1; for (let i = 1; i <= k; i++) r = r * (n - i + 1) / i; return Math.round(r); };
  assert.equal(prep.total, C(1) + C(2) + C(3) + C(4));
  assert.equal(n, 43);
  // 每份组合里菜不重复、份数在允许集合内、总价=各菜单价之和
  for (const i of [0, 1, 17, 500, prep.total - 1]) {
    const info = E.comboInfo(prep, i);
    assert.equal(new Set(info.dishes).size, info.dishes.length);
    assert.ok(ctx.allowedCounts.includes(info.count));
    assert.equal(info.priceCents, info.dishes.reduce((s, d) => s + B.dishes[d].priceCents, 0));
    assert.equal(info.weight, info.dishes.reduce((s, d) => s + B.dishes[d].weight, 0));
  }
});
test('后验归一：概率非负、严格降序，完整后验质量之和为 1', () => {
  const ctx = E.makeContext(B, { date: '2026-11-23', meal: '午餐', floors: ['一层'], allowedCounts: [1, 2, 3, 4], maxQuestions: 8 });
  const prep = E.prepare(ctx); const truth = 1234; const info = E.comboInfo(prep, truth);
  const obs = { amountObs: E.observeAmount(info.priceCents, 'round'), mode: 'round', weightObs: info.weight + 3.2, sigma: 10 };
  const s = E.createSession(obs, ctx); const all = s.posterior(1e9);
  assert.equal(all.total, s.debugState().idx.length);
  assert.ok(all.total > 0 && all.combos.length === all.total);
  assert.ok(near(all.coveredMass, 1, 1e-9), '质量之和 ' + all.coveredMass);
  for (let i = 0; i < all.combos.length; i++) {
    assert.ok(all.combos[i].prob > 0);
    if (i) assert.ok(all.combos[i - 1].prob >= all.combos[i].prob, '概率未降序');
  }
  // 所有后验候选都满足同一金额读数
  for (const c of all.combos.slice(0, 50)) assert.equal(E.observeAmount(c.priceCents, 'round'), obs.amountObs);
  const snap = E.infer(obs, ctx);
  assert.ok(snap.top1Prob > 0 && snap.top1Prob <= 1);
  assert.equal(snap.unique, snap.top.length === 1);
  assert.equal(snap.verdict, snap.top1Prob >= E.CONFIDENT ? 'confident' : 'uncertain');
});
test('真值只影响读数与回答：同一份观测，用不同真值去生成读数不会改变引擎输出', () => {
  const ctx = E.makeContext(B, { date: '2026-11-23', meal: '午餐', floors: ['一层'], allowedCounts: [1, 2, 3, 4], maxQuestions: 8 });
  const prep = E.prepare(ctx);
  // 找两个“同金额区间、不同菜”的真值组合，用完全相同的 obs 调 infer，结果必须一致（infer 只有两个入参）
  let a = -1, b = -1;
  for (let i = 0; i < prep.total && b < 0; i++) {
    const ai = E.comboInfo(prep, i);
    for (let j = i + 1; j < prep.total; j++) {
      const bj = E.comboInfo(prep, j);
      if (bj.priceCents !== ai.priceCents || bj.dishes.join('|') === ai.dishes.join('|')) continue;
      if (Math.abs(bj.weight - ai.weight) < 30) { a = i; b = j; break; }
    }
  }
  assert.ok(a >= 0 && b >= 0, '未找到同桶不同菜的两个组合');
  const ia = E.comboInfo(prep, a), ib = E.comboInfo(prep, b);
  const obs = { amountObs: E.observeAmount(ia.priceCents, 'round'), mode: 'round', weightObs: ia.weight, sigma: 10 };
  // infer 的函数元数与入参固定：不可能看见真值
  assert.equal(E.infer.length, 2);
  const s1 = JSON.stringify(E.infer(obs, ctx));
  const s2 = JSON.stringify(E.infer(obs, JSON.parse(JSON.stringify(ctx))));
  assert.equal(s1, s2);
  assert.notEqual(ia.dishes.join('|'), ib.dishes.join('|'));
  assert.equal(E.observeAmount(ib.priceCents, 'round'), obs.amountObs);
  // 真值索引 a 在金额桶中且似然非零 → 后验支持里必须包含它（观测与真值自洽）
  const bucket = E.getBucket(prep, 'round').get(obs.amountObs);
  assert.ok(bucket.includes(a));
  const sess = E.createSession(obs, ctx);
  assert.ok(sess.snapshot(5).top1Prob > 0);
});
test('硬区间似然与高斯噪声：σ 越小后验越集中；入门关硬区间只保留误差 ±10g 内候选', () => {
  const tctx = E.makeContext(B, { pool: 'tutorial8', allowedCounts: [2], maxQuestions: 4, key: 'u-test' });
  const prep = E.prepare(tctx); const idx = 5; const info = E.comboInfo(prep, idx);
  const hard = E.infer({ amountObs: E.observeAmount(info.priceCents, 'round'), mode: 'round', weightObs: info.weight, weightMode: 'hard', weightTolerance: 10 }, tctx);
  assert.ok(hard.top.length >= 1);
  for (const c of hard.top) assert.ok(Math.abs(c.weight - info.weight) <= 10);
  assert.ok(hard.top.some((c) => c.dishes.slice().sort().join('|') === info.dishes.slice().sort().join('|')), '真值必须仍在后验支持中');
  const ctx = E.makeContext(B, { date: '2026-11-23', meal: '午餐', floors: ['一层'], allowedCounts: [1, 2, 3, 4], maxQuestions: 8 });
  const p2 = E.prepare(ctx); const info2 = E.comboInfo(p2, 77); const amt = E.observeAmount(info2.priceCents, 'round');
  const sharp = E.infer({ amountObs: amt, mode: 'round', weightObs: info2.weight, sigma: 2 }, ctx);
  const blur = E.infer({ amountObs: amt, mode: 'round', weightObs: info2.weight, sigma: 30 }, ctx);
  assert.ok(sharp.entropy < blur.entropy, `σ=2 熵 ${sharp.entropy} 应小于 σ=30 熵 ${blur.entropy}`);
});
test('主动提问：每次回答后重新归一、已问过的问题不再重复、已确定/矛盾时正确拒绝', () => {
  // 小池子里容易用几次回答走到唯一
  const ctx = E.makeContext(B, { date: '2026-11-23', meal: '午餐', floors: ['一层'], allowedCounts: [2], maxQuestions: 10 });
  const prep = E.prepare(ctx); const truthIdx = 3; const info = E.comboInfo(prep, truthIdx);
  const sess = E.createSession({ amountObs: E.observeAmount(info.priceCents, 'round'), mode: 'round', weightObs: info.weight + 0.4, sigma: 10 }, ctx);
  let asked = 0; const seen = new Set();
  // 用“真值是否满足候选集合多数分支”的启发式回答；每次回答都验证归一
  while (asked < 10) {
    const snap = sess.snapshot(5); if (snap.unique) break;
    const q = sess.nextQuestion(); if (!q) break;
    assert.ok(!seen.has(q.key), '重复提问 ' + q.key); seen.add(q.key);
    const before = sess.debugState().idx.length;
    const res = sess.ask(q.key, q.pYes >= 0.5);
    assert.ok(res.ok, '提问失败：' + JSON.stringify(res));
    assert.equal(res.history.before, before);
    assert.ok(res.history.after >= 1 && res.history.after < before, '回答后候选应严格减少');
    const all = sess.posterior(1e9);
    assert.ok(near(all.coveredMass, 1, 1e-9), '回答后质量未归一：' + all.coveredMass);
    assert.equal(res.snapshot.questionCount, asked + 1);
    asked++;
    if (res.snapshot.unique) { assert.equal(sess.ask(q.key, true).ok, false); }
  }
  assert.ok(sess.history().length >= 1);
  assert.equal(sess.ask('不存在的题', true).ok, false);
});

console.log('三、营养评分（docs/营养评分规则.md）');
test('规则 §6 手算示例：高二男生全日 → 77.87 取整 78 分、B 级；各维分数复现', () => {
  const totals = { kcal: 2100, protein: 55, fat: 82, carb: 273, fiber: 12, va: 400, vc: 60, ca: 500, fe: 9, zn: 7, na: 0 };
  const r = N.analyze(totals, 'male', '全天');
  assert.equal(r.targets.energy, 2500); assert.equal(r.targets.protein, 75); assert.equal(r.targets.fiber, 30);
  const dim = Object.fromEntries(r.dims.map((d) => [d.key, d.score]));
  assert.ok(near(r.fatPct, 82 * 9 / 2100 * 100, 1e-9) && near(r.carbPct, 52.0, 1e-9));
  assert.ok(near(r.vmRatio, 0.5465, 5e-4), 'VM 达标率 ' + r.vmRatio);
  assert.ok(near(dim.energy, 88.0, 1e-9), 'E ' + dim.energy);
  assert.ok(near(dim.protein, 81.48, 0.01), 'P ' + dim.protein);
  assert.ok(near(dim.fat, 79.43, 0.01), 'F ' + dim.fat);
  assert.equal(dim.carb, 100);
  assert.ok(near(dim.fiber, 44.44, 0.01), 'Fib ' + dim.fiber);
  assert.ok(near(dim.vm, 60.72, 0.01), 'VM ' + dim.vm);
  // 规则文档手算时把中间量四舍五入到 1–2 位小数写成 77.87；实现用未舍入的维度分加权得到 77.835，
  // 两者四舍五入到整数都是 78 分。这里允许中间舍入带来的 ±0.08 差异，同时严格校验最终等级。
  assert.ok(Math.abs(r.rawScore - 77.87) < 0.08, 'raw ' + r.rawScore);
  assert.equal(r.score, 78); assert.equal(r.grade, 'B');
  const rec = N.recommend(totals, 'male', '全天');
  assert.equal(rec.gaps[0].dim, 'fiber'); assert.ok(near(rec.gaps[0].relative, 0.6, 1e-9));
  // 脂肪供能比 35.14% → 超出区间 5.14 个百分点 ÷ 区间宽度 10 = 0.514（排第 2）；其后是 VM 小项
  assert.equal(rec.gaps[1].dim, 'fat'); assert.ok(near(rec.gaps[1].relative, (35.142857142857146 - 30) / 10, 1e-9));
  assert.equal(rec.gaps[2].dim, 'vm.va');
  assert.equal(rec.gaps[3].dim, 'vm.ca'); assert.ok(near(rec.gaps[3].relative, 0.5, 1e-9));
  assert.ok(rec.gaps.some((g) => g.dim === 'protein' && near(g.relative, 20 / 75, 1e-9)));
  assert.ok(rec.gaps.some((g) => g.dim === 'energy' && near(g.relative, 400 / 2500, 1e-9)));
});
test('边界：摄入全 0 不出现 NaN/除零，六维全部 0 分、总分 0、D 级', () => {
  const r = N.analyze(N.emptyTotals(), 'male', '午餐');
  assert.ok(Number.isFinite(r.rawScore) && Number.isFinite(r.fatPct) && Number.isFinite(r.carbPct));
  for (const d of r.dims) { assert.ok(Number.isFinite(d.score), d.key + ' 非有限'); assert.equal(d.score, 0, d.key + ' 应为 0 分'); }
  assert.equal(r.score, 0); assert.equal(r.grade, 'D');
  const rec = N.recommend(N.emptyTotals(), 'male', '午餐');
  assert.ok(rec.gaps.length > 0 && rec.advice.length > 0);
  assert.ok(!rec.gaps.some((g) => g.dim === 'fat' || g.dim === 'carb'), '零摄入不应给供能比缺口');
});
test('边界：六项刚好达到 90% 且供能比落在适宜区间 → 六维满分 100 分、A 级', () => {
  const t = N.targets('female', '晚餐').t;
  const kcal = t.energy * 0.9;
  const totals = { kcal, protein: t.protein * 0.9, fat: kcal * 0.25 / 9, carb: kcal * 0.575 / 4, fiber: t.fiber * 0.9, va: t.va * 0.9, vc: t.vc * 0.9, ca: t.ca * 0.9, fe: t.fe * 0.9, zn: t.zn * 0.9, na: 0 };
  const r = N.analyze(totals, 'female', '晚餐');
  for (const d of r.dims) assert.equal(Math.round(d.score), 100, d.key + ' 应满分，实得 ' + d.score);
  assert.equal(r.score, 100); assert.equal(r.grade, 'A');
});
test('性别目标与区间型边界：女性目标低于男性；能量超出 ±10% 线性扣分；脂肪/碳水越界扣分', () => {
  assert.ok(N.targets('female', '午餐').t.energy < N.targets('male', '午餐').t.energy);
  const t = N.targets('male', '午餐').t;
  const base = { kcal: t.energy, protein: t.protein, fat: t.energy * 0.25 / 9, carb: t.energy * 0.575 / 4, fiber: t.fiber, va: t.va, vc: t.vc, ca: t.ca, fe: t.fe, zn: t.zn, na: 0 };
  const ok = N.analyze(base, 'male', '午餐'); assert.equal(ok.score, 100);
  const high = N.analyze({ ...base, kcal: t.energy * 1.3 }, 'male', '午餐');
  assert.ok(near(high.dims[0].score, 60, 1e-9), 'E ' + high.dims[0].score);
  const fatty = N.analyze({ ...base, fat: base.fat * 2 }, 'male', '午餐'); // 脂肪克数翻倍：供能比 25% → 约 50% → 100-4×20=20 分
  const fd = fatty.dims.find((d) => d.key === 'fat'); assert.ok(near(fd.value, 50, 0.5) && near(fd.score, 100 - 4 * (fd.value - 30), 1e-6) && fd.score < 60, 'F ' + fd.value + ' → ' + fd.score);
});
test('基于后验的营养估算：区间满足 lo ≤ mean ≤ hi、无候选时诚实返回空', () => {
  const ctx = E.makeContext(B, { date: '2026-11-23', meal: '午餐', floors: ['一层'], allowedCounts: [1, 2, 3, 4], maxQuestions: 8 });
  const prep = E.prepare(ctx); const info = E.comboInfo(prep, 50);
  const obs = { amountObs: E.observeAmount(info.priceCents, 'round'), mode: 'round', weightObs: info.weight, sigma: 10 };
  const sess = E.createSession(obs, ctx); const post = sess.posterior(60);
  const est = N.evaluateEstimate(post.combos, B.dishes, 'male', '午餐');
  assert.equal(est.empty, false); assert.equal(est.nCombos, post.combos.length); assert.ok(est.coveredMass > 0.9 && est.coveredMass <= 1 + 1e-9, 'coverage ' + est.coveredMass);
  assert.ok(est.kcal.lo <= Math.round(est.kcal.mean) + 1 && est.kcal.mean <= est.kcal.hi + 1);
  assert.ok(est.score.lo <= est.score.hi && est.score.mean >= 0 && est.score.mean <= 100);
  for (const d of est.dims) {
    assert.ok(d.score.lo <= d.score.mean + 1e-9 && d.score.mean <= d.score.hi + 1e-9, d.key + ' 分数区间异常');
    assert.ok(d.value.lo <= d.value.mean + 1e-9 && d.value.mean <= d.value.hi + 1e-9, d.key + ' 数值区间异常');
  }
  assert.ok(Array.isArray(est.gaps) && est.advice.length > 0);
  const empty = N.evaluateEstimate([], B.dishes, 'male', '午餐');
  assert.equal(empty.empty, true);
});
test('已确认营养卡：真实盲样菜品 → 六维总分、缺口与建议完整', () => {
  const names = ['清蒸鱼', '清汤汆丸子']; // 2026-11-23 入门窗口
  const res = N.evaluateConfirmed(names.map((n) => B.dishes[n]), 'male', '午餐');
  assert.equal(res.type, 'confirmed'); assert.equal(res.dims.length, 6);
  assert.ok(res.score >= 0 && res.score <= 100 && ['A', 'B', 'C', 'D'].includes(res.grade));
  assert.ok(res.gaps.length >= 1 && res.advice.length >= 1);
  assert.ok(res.dims.every((d) => Number.isFinite(d.score) && d.score >= 0 && d.score <= 100));
  assert.ok(res.gaps.every((g) => typeof g.gapText === 'string' && g.gapText.length > 0));
});
test('检测端只读两数：白名单隔离点单/真值，唯一时确定营养、不唯一时只给估算', () => {
  const ctx = E.makeContext(B, { date: '2026-11-23', meal: '午餐', floors: ['一层'], pool: 'tutorial8', allowedCounts: [2] });
  const prep = E.prepare(ctx); let uni = null;
  for (let i = 0; i < prep.total; i++) {
    const info = E.comboInfo(prep, i); const obs = { amountObs: E.observeAmount(info.priceCents, 'round'), mode: 'round', weightObs: info.weight, weightMode: 'hard', weightTolerance: 10 };
    if (E.createSession(obs, ctx).snapshot(5).verdict === 'unique') { uni = { obs, info }; break; }
  }
  assert.ok(uni, '入门菜池应存在硬区间可唯一确定的样本');
  const polluted = { ...uni.obs, userOrder: ['米饭小'], truth: ['假菜'], selected: ['x'], dishes: ['y'] };
  const f1 = D.detectFromReadings(uni.obs, ctx, 'male', '午餐', B), f2 = D.detectFromReadings(polluted, ctx, 'male', '午餐', B);
  assert.deepEqual(f2, f1, '多塞点单/真值字段不得改变检测端输出');
  assert.ok(f1.source.includes('不含点单'));
  assert.deepEqual(Object.keys(f1.input).sort(), ['amountObs', 'amountText', 'mode', 'roundingLabel', 'sigma', 'weightModel', 'weightObs', 'weightText', 'weightTolerance'].sort());
  assert.equal(f1.recognition.questionCount, 0); assert.equal(f1.recognition.unique, true); assert.equal(f1.nutrition.kind, 'confirmed');
  assert.equal(f1.recognition.top1.dishes.slice().sort().join('|'), uni.info.dishes.slice().sort().join('|'));
  assert.equal(f1.input.weightObs, uni.info.weight); assert.equal(f1.input.amountObs, uni.obs.amountObs);
  const est = D.detectFromReadings({ amountObs: 14, mode: 'round', weightObs: 270, weightMode: 'hard', weightTolerance: 10 }, ctx, 'male', '午餐', B);
  assert.equal(est.recognition.unique, false); assert.equal(est.nutrition.kind, 'estimate');
  assert.ok(est.nutrition.est.score.lo <= est.nutrition.est.score.mean && est.nutrition.est.score.mean <= est.nutrition.est.score.hi);
});

test('对抗闯关规则：对手逐夜更快更准更开挂，第一夜确实较弱', () => {
  const ids = DU.CHAPTER_IDS; assert.equal(ids.length, 5);
  for (let i = 1; i < ids.length; i++) {
    const a = DU.NIGHT_RULES[ids[i - 1]], b = DU.NIGHT_RULES[ids[i]];
    assert.ok(b.machineSec < a.machineSec, `${a.id}→${b.id} 机器倒计时应变短`);
    assert.ok(b.machineAcc > a.machineAcc, `${a.id}→${b.id} 机器准确率应提高`);
  }
  const r1 = DU.NIGHT_RULES.ch1, r5 = DU.NIGHT_RULES.ch5;
  assert.equal(r1.machineSec, 24); assert.equal(r1.machineAcc, 0.35);
  assert.equal(r5.machineSec, 8); assert.equal(r5.machineAcc, 0.90);
  // 机器并非上秤即刻开算：每夜先延迟起步数秒，给人类手动作答留出窗口
  assert.deepEqual(ids.map((id) => DU.NIGHT_RULES[id].machineDelaySec), [30, 26, 22, 18, 15]);
  assert.ok(ids.every((id) => DU.NIGHT_RULES[id].machineDelaySec >= 15), '每夜机器都应延迟至少 15 秒起步');
  assert.deepEqual(ids.map((id) => DU.NIGHT_RULES[id].samples), [3, 3, 4, 4, 5]);
  assert.deepEqual(ids.map((id) => DU.NIGHT_RULES[id].passCount), [2, 2, 3, 3, 3]);
  // 异象逐夜变多，后几夜会偷走时间
  assert.deepEqual(ids.map((id) => DU.NIGHT_RULES[id].anomalies.length), [2, 2, 4, 4, 6]);
  assert.deepEqual(ids.map((id) => DU.NIGHT_RULES[id].anomalies.reduce((s, a) => s + a.penaltySec, 0)), [0, 0, 4, 8, 18]);
  assert.ok(r5.anomalies.every((a) => a.text.length > 0 && a.dur > 0));
});

test('机器判定：只依赖种子/关卡/样本序号，可复现且准确率逐夜逼近设定', () => {
  const a = DU.machineDecision(20261220, 'ch1', 0), b = DU.machineDecision(20261220, 'ch1', 0);
  assert.deepEqual(a, b); assert.equal(typeof a.correct, 'boolean'); assert.ok(a.roll >= 0 && a.roll < 1);
  assert.notEqual(DU.machineDecision(20261220, 'ch1', 0).roll, DU.machineDecision(20261220, 'ch1', 1).roll, '同夜不同样本的机器判定应独立');
  const rate = (id) => { let c = 0; const n = 1200; for (let s = 1; s <= n; s++) if (DU.machineDecision(s * 7919, id, s % 5).correct) c++; return c / n; };
  const r1 = rate('ch1'), r3 = rate('ch3'), r5 = rate('ch5');
  assert.ok(r1 > 0.28 && r1 < 0.42, `ch1 实测准确率 ${r1} 应接近 0.35`);
  assert.ok(r3 > 0.58 && r3 < 0.72, `ch3 实测准确率 ${r3} 应接近 0.65`);
  assert.ok(r5 > 0.86 && r5 < 0.94, `ch5 实测准确率 ${r5} 应接近 0.90`);
  assert.ok(r1 < r3 && r3 < r5);
});

test('本夜评级 S/A/B/C：零误判+严格胜过机器才 S，过线是前提', () => {
  const rule = DU.NIGHT_RULES.ch1; // passCount = 2
  assert.equal(DU.evaluateNight(rule, { humanCorrect: 2, humanWrong: 0, machineCorrect: 1 }).grade, 'S');
  assert.equal(DU.evaluateNight(rule, { humanCorrect: 3, humanWrong: 0, machineCorrect: 1 }).grade, 'S');
  assert.equal(DU.evaluateNight(rule, { humanCorrect: 2, humanWrong: 0, machineCorrect: 2 }).grade, 'A', '人类与机器持平不能拿 S');
  assert.equal(DU.evaluateNight(rule, { humanCorrect: 2, humanWrong: 1, machineCorrect: 0 }).grade, 'A', '有误判但通过且不低于机器 => A');
  assert.equal(DU.evaluateNight(rule, { humanCorrect: 2, humanWrong: 1, machineCorrect: 3 }).grade, 'B');
  assert.equal(DU.evaluateNight(rule, { humanCorrect: 1, humanWrong: 0, machineCorrect: 0 }).grade, 'C', '正确数低于通过线即 C');
  assert.equal(DU.evaluateNight(rule, { humanCorrect: 0, humanWrong: 0, machineCorrect: 0 }).grade, 'C');
  const pts = ['S', 'A', 'B', 'C'].map((g) => DU.GRADE_INFO[g].points); assert.deepEqual(pts, [10, 7, 4, 0]);
});

test('五夜总评与五种结局：只有五夜全 S 才触发完美结局', () => {
  const mk = (grades, clearedFlags) => { const o = {}; grades.forEach((g, i) => { const id = DU.CHAPTER_IDS[i]; const passed = clearedFlags ? clearedFlags[i] : g !== 'C'; o[id] = { finished: true, cleared: passed, bestGrade: g, bestPoints: DU.GRADE_INFO[g].points }; }); return o; };
  const ovS = DU.overallRating(mk(['S', 'S', 'S', 'S', 'S'])); assert.equal(ovS.key, 'perfect'); assert.equal(ovS.points, 50); assert.equal(ovS.allS, true);
  const ovA = DU.overallRating(mk(['S', 'S', 'S', 'S', 'A'])); assert.equal(ovA.key, 'A'); assert.equal(ovA.points, 47);
  const ovA2 = DU.overallRating(mk(['A', 'A', 'A', 'A', 'A'])); assert.equal(ovA2.key, 'A'); assert.equal(ovA2.points, 35);
  const ovB = DU.overallRating(mk(['A', 'A', 'A', 'A', 'B'])); assert.equal(ovB.key, 'B'); assert.equal(ovB.points, 32);
  // 有一夜 C 即便其他全 S 也不完美：总分 40 且非全通过 => C
  const ovC1 = DU.overallRating(mk(['S', 'S', 'S', 'S', 'C'])); assert.equal(ovC1.key, 'C'); assert.equal(ovC1.points, 40);
  const ovC2 = DU.overallRating(mk(['S', 'S', 'S', 'C', 'C'])); assert.equal(ovC2.key, 'C'); assert.equal(ovC2.points, 30);
  const ovC3 = DU.overallRating(mk(['A', 'B', 'C', 'C', 'C'])); assert.equal(ovC3.key, 'D'); assert.equal(ovC3.points, 11);
  const ovD = DU.overallRating(mk(['C', 'C', 'C', 'C', 'C'])); assert.equal(ovD.key, 'D'); assert.equal(ovD.points, 0);
  const ovPartial = DU.overallRating(mk(['S', 'S', 'S', 'S', 'S']).ch1 ? { ch1: { finished: true, cleared: true, bestGrade: 'S', bestPoints: 10 } } : {}); assert.equal(ovPartial.key, null); assert.equal(ovPartial.finishedCount, 1);
  // 旧版存档（无评级、有 cleared）回退为 B，不崩溃且计入总分
  const legacy = DU.overallRating({ ch1: { cleared: true }, ch2: { cleared: true, finished: true }, ch3: { finished: true, cleared: true }, ch4: { finished: true, cleared: true }, ch5: { finished: true, cleared: false } });
  assert.equal(legacy.points, 16); assert.equal(legacy.key, 'D'); assert.deepEqual(legacy.grades.map((g) => g.grade), ['B', 'B', 'B', 'B', 'C']);
  assert.deepEqual(Object.keys(DU.ENDINGS).sort(), ['A', 'B', 'C', 'D', 'perfect']);
  for (const k of Object.keys(DU.ENDINGS)) { const e = DU.ENDINGS[k]; assert.ok(e.title && e.kicker && e.small && e.paragraphs.length >= 3); }
});

test('闯关作答界面：终端不列候选不出直接提交，玩家在公开菜单手动勾菜；机器延迟起步', () => {
  const gameSrc = fs.readFileSync(path.join(ROOT, 'assets/js/game.js'), 'utf8');
  const sliceFn = (name, endMarker) => { const a = gameSrc.indexOf(`function ${name}(`); const b = gameSrc.indexOf(endMarker, a + 10); assert.ok(a >= 0 && b > a, `应能找到 ${name}`); return gameSrc.slice(a, b); };
  const inferSrc = sliceFn('inferHTML', '\n  function nextButtonHTML');
  assert.ok(!inferSrc.includes('posterior('), '推断页不应再列出后验候选组合');
  assert.ok(!inferSrc.includes('allCandsHTML') && !inferSrc.includes('cand-row') && !inferSrc.includes('submit-cand') && !inferSrc.includes('toggle-all'), '推断页不应出现候选列表或直接提交入口');
  assert.ok(inferSrc.includes('guessPadHTML()'), '推断页应渲染手动作答区');
  assert.ok(!gameSrc.includes('function allCandsHTML'), '旧的候选列表渲染函数应已移除');
  const padSrc = sliceFn('guessPadHTML', '\n  function inferHTML');
  assert.ok(padSrc.includes('data-act="pick"') && padSrc.includes('data-act="submit-pick"') && padSrc.includes('for (const g of groupsFor())'), '作答区应把整本公开菜单逐菜列为可勾选项并提交');
  assert.ok(!padSrc.includes('kcal') && !padSrc.includes('posterior') && !padSrc.includes('top5'), '手动作答区不得泄露后验候选或营养热量的额外线索');
  assert.ok(gameSrc.includes("case 'submit-pick':") && !gameSrc.includes("case 'submit-cand':") && !gameSrc.includes("case 'toggle-all':"), '事件只保留手动作答提交');
  assert.ok(/nightTick[\s\S]*?machineDelayLeftMs\s*=\s*Math\.max\(0,\s*N\.machineDelayLeftMs - dt\)/.test(gameSrc.slice(gameSrc.indexOf('function nightTick'), gameSrc.indexOf('function updateHudDom'))), '机器倒计时开始前应先消耗延迟起步时间');
  const dlg = sliceFn('resultModalHTML', '\n  function truthModalHTML');
  assert.ok(dlg.includes('手动勾选作答'), '结果报告复核方式应写明手动勾选作答');
});

test('备菜阶段：开局不计时先看完整菜单；页面与代码不含任何开发者反馈、本机日志或上报模块', () => {
  const gameSrc = fs.readFileSync(path.join(ROOT, 'assets/js/game.js'), 'utf8');
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  assert.ok(gameSrc.includes("stage: spec.kind === 'chapter' ? 'prep' : 'order'"), '闯关开局应处于 prep 备菜阶段');
  assert.ok(gameSrc.includes('function prepHTML()') && gameSrc.includes('备菜阶段 · 不计时') && gameSrc.includes("data-act=\"start-weigh\""), '应渲染不计时的备菜页与开始第 1 单按钮');
  const prepSrc = gameSrc.slice(gameSrc.indexOf('function prepHTML()'), gameSrc.indexOf('function orderHTML()'));
  assert.ok(prepSrc.includes('groupsFor()') && prepSrc.includes('priceCents') && prepSrc.includes('d.weight') && prepSrc.includes('d.kcal'), '备菜页应展示完整公开菜单的标价、克重与热量');
  assert.ok(!/data-act="open-dev"|data-act="dev-/.test(gameSrc), '页面模板不应再出现开发者反馈/导出按钮');
  assert.ok(!/开发者反馈|反馈日志/.test(gameSrc), '游戏代码不应展示开发者反馈入口或日志说明');
  for (const bad of ['SimReporter', 'emitReport', 'sim_canteen_feedback', 'sim_canteen_report', 'newFeedbackEntry', 'updateFeedbackEntry', 'feedbackCSV', 'feedbackId', 'readingsInputOf', 'feedbackFromSnap']) assert.ok(!gameSrc.includes(bad), 'game.js 不应残留日志/上报代码：' + bad);
  assert.ok(!html.includes('reporter.js') && !html.includes('config.js'), 'index.html 不应加载任何上报脚本或配置');
  for (const f of ['sim/reporter.js', 'assets/js/config.js', 'tools/collector.mjs']) assert.ok(!fs.existsSync(path.join(ROOT, f)), '不应存在上报/收集文件：' + f);
});

(async () => {
  for (const [name, p] of asyncTests.splice(0)) {
    try { await p; passed++; console.log('  ✓ ' + name); }
    catch (e) { failed.push(name); console.log('  ✗ ' + name + '\n      ' + String(e && e.message || e).split('\n').join('\n      ')); }
  }
  console.log(`\n${passed} 项通过，${failed.length} 项失败`);
  if (failed.length) { console.log('失败：' + failed.join('；')); process.exit(1); }
})();
