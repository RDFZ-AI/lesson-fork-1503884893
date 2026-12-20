/* 模拟食堂 · 营养评分（复刻 docs/营养评分规则.md；六维：能量 25% / 蛋白 25% / 脂肪 15% / 碳水 10% / 纤维 10% / 维生素·矿物质 15%） */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.SimNutrition = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const PROFILES = {
    male: { label: '14–17 岁 · 男', energy: 2500, protein: 75, fiber: 30, va: 820, vc: 100, ca: 1000, fe: 16, zn: 11.5 },
    female: { label: '14–17 岁 · 女', energy: 2000, protein: 60, fiber: 25, va: 700, vc: 100, ca: 1000, fe: 18, zn: 10.5 },
  };
  const MEAL_RATIO = { 早餐: 0.25, 午餐: 0.35, 晚餐: 0.35, 全天: 1 };
  const MEAL_LABEL = { 早餐: '早餐', 午餐: '午餐', 晚餐: '晚餐', 全天: '全天' };
  const mealRatio = (meal) => MEAL_RATIO[meal] || 0.35;
  const VM = [
    { key: 'va', label: '维生素 A', unit: 'μg', w: 0.20, advice: '维生素 A 不足：可加蛋类、深绿叶菜或橙黄色蔬果。' },
    { key: 'vc', label: '维生素 C', unit: 'mg', w: 0.20, advice: '维生素 C 不足：可加一份新鲜蔬菜或水果。' },
    { key: 'ca', label: '钙', unit: 'mg', w: 0.25, advice: '钙不足：可加豆制品、奶类或深绿色叶菜。' },
    { key: 'fe', label: '铁', unit: 'mg', w: 0.20, advice: '铁不足：可加红肉、动物血/肝或深色蔬菜。' },
    { key: 'zn', label: '锌', unit: 'mg', w: 0.15, advice: '锌不足：可加海产、瘦肉或坚果。' },
  ];
  const DIM_WEIGHT = { energy: 0.25, protein: 0.25, fat: 0.15, carb: 0.10, fiber: 0.10, vm: 0.15 };
  const DIM_LABEL = { energy: '能量', protein: '蛋白质', fat: '脂肪供能比', carb: '碳水供能比', fiber: '膳食纤维', vm: '维生素·矿物质' };
  const FIELDS = ['kcal', 'protein', 'fat', 'carb', 'fiber', 'va', 'vc', 'ca', 'fe', 'zn', 'na'];
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const round1 = (v) => Math.round(v * 10) / 10;
  const round2 = (v) => Math.round(v * 100) / 100;

  function emptyTotals() {
    const t = {}; for (const f of FIELDS) t[f] = 0; return t;
  }
  function sumDishes(dishes) {
    const t = emptyTotals();
    for (const d of dishes) for (const f of FIELDS) t[f] += d[f] || 0;
    return t;
  }
  function targets(profileKey, meal) {
    const p = PROFILES[profileKey] || PROFILES.male, r = mealRatio(meal);
    const t = {}; for (const k of ['energy', 'protein', 'fiber', 'va', 'vc', 'ca', 'fe', 'zn']) t[k] = p[k] * r;
    return { profile: p, ratio: r, t };
  }
  const fillScore = (x, T) => { const r = T > 0 ? x / T : 1; return r >= 0.9 ? 100 : clamp(100 * r / 0.9, 0, 100); };

  /** 逐维评分：返回 0–100 的原始分与六维加权总分（四舍五入到整数） */
  function analyze(totals, profileKey, meal) {
    const T = totals || emptyTotals();
    const { profile, t } = targets(profileKey, meal);
    const energy = round2(T.kcal);
    const energyWanted = t.energy;
    const devE = energyWanted > 0 ? Math.abs(energy - energyWanted) / energyWanted : 0;
    const sE = devE <= 0.1 ? 100 : clamp(100 - 200 * (devE - 0.1), 0, 100);
    const sP = fillScore(T.protein, t.protein);
    const fatPct = T.kcal > 0 ? T.fat * 9 / T.kcal * 100 : 0;
    const carbPct = T.kcal > 0 ? T.carb * 4 / T.kcal * 100 : 0;
    // 规则 §7：摄入为 0 时不出现 NaN/除零，各维得分直接 0（供能比此时没有意义，不按 0% 给分）。
    const sF = T.kcal > 0 ? clamp(100 - 4 * Math.max(0, 20 - fatPct, fatPct - 30), 0, 100) : 0;
    const sC = T.kcal > 0 ? clamp(100 - 4 * Math.max(0, 50 - carbPct, carbPct - 65), 0, 100) : 0;
    const sFib = fillScore(T.fiber, t.fiber);
    const subs = VM.map(m => { const ratio = t[m.key] > 0 ? T[m.key] / t[m.key] : 1; return { key: m.key, label: m.label, unit: m.unit, w: m.w, ratio, positiveGap: Math.max(0, 1 - ratio), score: fillScore(T[m.key], t[m.key]), target: t[m.key], actual: T[m.key] }; });
    const vmRatio = subs.reduce((s, x) => s + x.w * x.ratio, 0);
    const sVM = vmRatio >= 0.9 ? 100 : clamp(100 * vmRatio / 0.9, 0, 100);
    const raw = DIM_WEIGHT.energy * sE + DIM_WEIGHT.protein * sP + DIM_WEIGHT.fat * sF + DIM_WEIGHT.carb * sC + DIM_WEIGHT.fiber * sFib + DIM_WEIGHT.vm * sVM;
    const score = Math.round(raw);
    const grade = score >= 85 ? 'A' : score >= 70 ? 'B' : score >= 60 ? 'C' : 'D';
    const dims = [
      { key: 'energy', label: DIM_LABEL.energy, weight: DIM_WEIGHT.energy, score: round2(sE), value: T.kcal, target: t.energy, unit: 'kcal', text: `${Math.round(T.kcal)} / ${Math.round(t.energy)} kcal`, note: devE <= 0.1 ? '在 ±10% 区间内' : `${T.kcal < t.energy ? '偏低' : '偏高'} ${(devE * 100).toFixed(1)}%` },
      { key: 'protein', label: DIM_LABEL.protein, weight: DIM_WEIGHT.protein, score: round2(sP), value: T.protein, target: t.protein, unit: 'g', text: `${round1(T.protein)} / ${round1(t.protein)} g`, note: `达标率 ${(T.protein / t.protein * 100).toFixed(0)}%` },
      { key: 'fat', label: DIM_LABEL.fat, weight: DIM_WEIGHT.fat, score: round2(sF), value: fatPct, target: [20, 30], unit: '%', text: `${fatPct.toFixed(1)}%（适宜 20–30%）`, note: sF >= 100 ? '在适宜区间内' : `${fatPct < 20 ? '偏低' : '偏高'} ${Math.abs(fatPct - (fatPct < 20 ? 20 : 30)).toFixed(1)} 个百分点` },
      { key: 'carb', label: DIM_LABEL.carb, weight: DIM_WEIGHT.carb, score: round2(sC), value: carbPct, target: [50, 65], unit: '%', text: `${carbPct.toFixed(1)}%（适宜 50–65%）`, note: sC >= 100 ? '在适宜区间内' : `${carbPct < 50 ? '偏低' : '偏高'} ${Math.abs(carbPct - (carbPct < 50 ? 50 : 65)).toFixed(1)} 个百分点` },
      { key: 'fiber', label: DIM_LABEL.fiber, weight: DIM_WEIGHT.fiber, score: round2(sFib), value: T.fiber, target: t.fiber, unit: 'g', text: `${round1(T.fiber)} / ${round1(t.fiber)} g`, note: `达标率 ${(T.fiber / t.fiber * 100).toFixed(0)}%` },
      { key: 'vm', label: DIM_LABEL.vm, weight: DIM_WEIGHT.vm, score: round2(sVM), value: vmRatio, target: 0.9, unit: '达标率', text: `综合达标率 ${(vmRatio * 100).toFixed(0)}%`, note: `满分线 90%`, subs },
    ];
    return { type: 'confirmed', profileKey, meal, mealLabel: MEAL_LABEL[meal] || meal, ratio: mealRatio(meal), totals: { ...T }, score, rawScore: raw, grade, dims, vmRatio, subs, fatPct, carbPct, targets: t, profile };
  }

  /** 根据实际摄入给出缺口与建议（按相对影响排序，最多 6 条） */
  function recommend(totals, profileKey, meal) {
    const res = analyze(totals, profileKey, meal);
    const { t, profile } = targets(profileKey, meal);
    const T = totals;
    const gaps = [];
    const dE = T.kcal - t.energy;
    if (Math.abs(dE) / t.energy > 0.1) gaps.push({ dim: 'energy', relative: Math.abs(dE) / t.energy, gapText: `能量 ${dE > 0 ? '+' : '−'}${Math.round(Math.abs(dE))} kcal`, level: dE < 0 ? '不足' : '超标', advice: dE < 0 ? `能量偏低 ${Math.round(-dE)} kcal：可加一份主食（米饭/面点）或一份荤菜。` : `能量偏高 ${Math.round(dE)} kcal：下一餐选清淡些，少选油炸与甜饮。` });
    const dP = t.protein - T.protein;
    if (dP > 0.1 * t.protein) gaps.push({ dim: 'protein', relative: dP / t.protein, gapText: `蛋白质缺口 ${round1(dP)} g`, level: '不足', advice: `蛋白质缺口 ${round1(dP)} g：优先加鱼、蛋、瘦肉、豆制品或奶类。` });
    const fatPct = T.kcal > 0 ? T.fat * 9 / T.kcal * 100 : 0;
    if (T.kcal > 0 && (fatPct > 30 || fatPct < 20)) {
      const high = fatPct > 30;
      gaps.push({ dim: 'fat', relative: high ? (fatPct - 30) / 10 : (20 - fatPct) / 10, gapText: `脂肪供能比 ${high ? '+' : '−'}${Math.abs(fatPct - 25).toFixed(1)} 个百分点（相对 25%）`, level: high ? '超标' : '不足', advice: high ? '脂肪供能比偏高：少选油炸、肥肉和重油菜，换成清蒸、炖煮、白灼。' : '脂肪供能比偏低：可适量加坚果、奶类等优质脂肪。' });
    }
    const carbPct = T.kcal > 0 ? T.carb * 4 / T.kcal * 100 : 0;
    if (T.kcal > 0 && (carbPct > 65 || carbPct < 50)) {
      const high = carbPct > 65;
      gaps.push({ dim: 'carb', relative: high ? (carbPct - 65) / 15 : (50 - carbPct) / 15, gapText: `碳水供能比 ${high ? '+' : '−'}${Math.abs(carbPct - 57.5).toFixed(1)} 个百分点（相对 57.5%）`, level: high ? '超标' : '不足', advice: high ? '碳水供能比偏高：少点一份精制主食，多配一份蔬菜。' : '碳水供能比偏低：适当补充主食（米饭/面点/杂粮）。' });
    }
    const dFib = t.fiber - T.fiber;
    if (dFib > 0.1 * t.fiber) gaps.push({ dim: 'fiber', relative: dFib / t.fiber, gapText: `膳食纤维缺口 ${round1(dFib)} g`, level: '不足', advice: `膳食纤维缺口 ${round1(dFib)} g：加一份深色蔬菜、菌菇或粗粮。` });
    for (const sub of res.subs) {
      if (sub.positiveGap > 0.1) {
        const m = VM.find(v => v.key === sub.key);
        gaps.push({ dim: 'vm.' + sub.key, relative: sub.positiveGap, gapText: `${sub.label}${/[A-Za-z]$/.test(sub.label) ? ' ' : ''}缺口 ${round1(t[sub.key] - T[sub.key])} ${sub.unit}`, level: '不足', advice: m.advice });
      }
    }
    gaps.sort((a, b) => b.relative - a.relative);
    const advice = gaps.length ? gaps.slice(0, 6).map(g => g.advice) : ['这一餐六维结构比较均衡，继续保持！'];
    if (!gaps.length) gaps.push({ dim: 'none', relative: 0, gapText: '无明显缺口', level: '良好', advice: advice[0] });
    return { gaps, advice, res };
  }

  function evaluateConfirmed(dishes, profileKey, meal) {
    const totals = sumDishes(dishes);
    const rec = recommend(totals, profileKey, meal);
    return { ...rec.res, gaps: rec.gaps, advice: rec.advice };
  }

  /* ---------- 不确定时的估算：对后验组合逐一模拟，取 10%~90% 分位区间 ---------- */
  function quantile(pairs, q) {
    // pairs: [[value, weight], ...] 已按 value 升序
    let total = 0; for (const p of pairs) total += p[1];
    if (total <= 0) return pairs.length ? pairs[0][0] : 0;
    const need = q * total; let acc = 0;
    for (const p of pairs) { acc += p[1]; if (acc >= need) return p[0]; }
    return pairs[pairs.length - 1][0];
  }
  function statsOf(pairs) {
    // pairs: [[value, weight], ...]
    let sw = 0, sv = 0; for (const p of pairs) { sw += p[1]; sv += p[1] * p[0]; }
    const sorted = pairs.slice().sort((a, b) => a[0] - b[0]);
    return { mean: sw > 0 ? sv / sw : 0, lo: quantile(sorted, 0.1), hi: quantile(sorted, 0.9) };
  }
  /** combos: [{dishes:[菜名], prob}]（后验列表）；dishMap: 以菜名取营养字段的对象表 */
  function evaluateEstimate(combos, dishMap, profileKey, meal, opts) {
    opts = opts || {};
    const usable = combos.filter(c => c.prob > 0 && c.dishes.every(n => dishMap[n]));
    let sumW = 0; for (const c of usable) sumW += c.prob;
    if (!usable.length || sumW <= 0) return { type: 'estimate', empty: true, advice: ['没有可用的候选组合，无法估算。'], gaps: [] };
    const kcalPairs = [], scorePairs = [], meanTotals = emptyTotals();
    const dimPairs = {}; const dimLabels = {};
    for (const c of usable) {
      const w = c.prob / sumW;
      const totals = sumDishes(c.dishes.map(n => dishMap[n]));
      for (const f of FIELDS) meanTotals[f] += totals[f] * w;
      const res = analyze(totals, profileKey, meal);
      kcalPairs.push([totals.kcal, w]); scorePairs.push([res.score, w]);
      for (const d of res.dims) {
        if (!dimPairs[d.key]) { dimPairs[d.key] = { value: [], score: [] }; dimLabels[d.key] = { label: d.label, unit: d.unit }; }
        dimPairs[d.key].value.push([d.value, w]); dimPairs[d.key].score.push([d.score, w]);
      }
    }
    const kcal = statsOf(kcalPairs), score = statsOf(scorePairs);
    const dims = Object.keys(dimPairs).map(k => ({ key: k, label: dimLabels[k].label, unit: dimLabels[k].unit, value: statsOf(dimPairs[k].value), score: statsOf(dimPairs[k].score) }));
    const rec = recommend(meanTotals, profileKey, meal);
    return {
      type: 'estimate', empty: false, profileKey, meal, mealLabel: MEAL_LABEL[meal],
      nCombos: usable.length, coveredMass: sumW,
      kcal: { mean: round1(kcal.mean), lo: Math.round(kcal.lo), hi: Math.round(kcal.hi) },
      score: { mean: round1(score.mean), lo: Math.round(score.lo), hi: Math.round(score.hi), roundedMean: Math.round(score.mean), grade: score.mean >= 85 ? 'A' : score.mean >= 70 ? 'B' : score.mean >= 60 ? 'C' : 'D' },
      dims, totalsMean: meanTotals, gaps: rec.gaps, advice: rec.advice,
    };
  }

  return { PROFILES, MEAL_RATIO, MEAL_LABEL, VM, DIM_WEIGHT, DIM_LABEL, FIELDS, emptyTotals, sumDishes, targets, analyze, recommend, evaluateConfirmed, evaluateEstimate, _quantile: quantile, _statsOf: statsOf };
});
