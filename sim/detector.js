/* 模拟食堂 · 检测端（只读两数）
 * 信息边界：本模块的唯一入口 detectFromReadings(obs, ctx, profileKey, meal, DATA)
 * 只接收检测台送来的两个读数（金额读数、重量读数）+ 公开菜单上下文 + 营养参考配置与公开数据表。
 * 它不接收、也拿不到「用户点了什么」「餐盘菜品名单」「随机盲样真值」或玩家提问记录。
 * 实验模式中，检测端在无用户提问的情况下独立给出这里返回的识别与营养反馈。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./engine.js'), require('./nutrition.js'));
  else root.SimDetector = factory(root.SimEngine, root.SimNutrition);
})(typeof self !== 'undefined' ? self : this, function (E, N) {
  'use strict';
  const EST_K = 160;
  const VERDICT_LABEL = { unique: '已唯一确定', confident: '已高置信', uncertain: '无法唯一确定' };

  function cleanCand(c) {
    return { rank: c.rank, dishes: c.dishes.slice(), count: c.count, priceCents: c.priceCents, weight: c.weight, prob: c.prob };
  }

  /**
   * 只凭两个读数做一次完整识别（不提问、不交互）。
   * obs: { amountObs, mode, weightObs, weightMode?, weightTolerance?, sigma? }
   * ctx: E.makeContext 生成的公开菜单上下文
   */
  function detectFromReadings(obs, ctx, profileKey, meal, DATA) {
    if (!obs || !ctx || !DATA) throw new Error('detectFromReadings 需要读数、公开菜单上下文与公开数据表');
    // 白名单拷贝：即使调用方不小心多传了字段（例如点单、真值），也绝不会进入推断引擎。
    const reading = { amountObs: obs.amountObs, mode: obs.mode, weightObs: obs.weightObs };
    if (obs.weightMode === 'hard') {
      reading.weightMode = 'hard';
      reading.weightTolerance = obs.weightTolerance != null ? obs.weightTolerance : obs.sigma;
      reading.sigma = reading.weightTolerance;
    } else if (obs.sigma != null) {
      reading.sigma = obs.sigma;
    }
    const session = E.createSession(reading, ctx);
    const snap = session.snapshot(5);          // 与闯关完全相同的后验引擎：金额区间过滤 × 重量似然 × 先验
    const post = session.posterior(EST_K);      // 仅取后验前 K 个候选用于营养估算
    const top1 = snap.top && snap.top.length ? cleanCand(snap.top[0]) : null;

    let nutrition;
    if (snap.verdict === 'unique' && top1) {
      // 硬区间且后验唯一：读数只容许这一种组合，交付确定营养分析（该组合必然就是过秤的餐盘）。
      nutrition = { kind: 'confirmed', result: N.evaluateConfirmed(top1.dishes.map((n) => DATA.dishes[n]), profileKey, meal) };
    } else {
      // 不能唯一确定时不编造“确定报告”，只交付未确认的估算区间。
      const est = N.evaluateEstimate(post.combos, DATA.dishes, profileKey, meal);
      nutrition = { kind: 'estimate', est };
    }

    return {
      source: 'readings-only（amountObs + weightObs + 公开菜单；不含点单/真值/盲样）',
      input: {
        amountObs: reading.amountObs, amountText: E.formatAmount(reading.amountObs, reading.mode), mode: reading.mode,
        roundingLabel: E.ROUNDING_LABEL[reading.mode],
        weightObs: reading.weightObs, weightText: reading.weightObs.toFixed(1) + ' g',
        weightModel: reading.weightMode === 'hard' ? 'hard' : 'gauss',
        weightTolerance: reading.weightMode === 'hard' ? reading.weightTolerance : null,
        sigma: reading.sigma != null ? reading.sigma : null,
      },
      recognition: {
        verdict: snap.verdict, verdictLabel: VERDICT_LABEL[snap.verdict] || snap.verdict, unique: snap.verdict === 'unique',
        top1Prob: snap.top1Prob, effectiveCount: snap.effectiveCount, rawCandidates: snap.rawCandidates,
        entropy: snap.entropy, questionCount: 0, questionsUsed: 0,
        top1, top5: snap.top.map(cleanCand),
      },
      nutrition,
    };
  }

  return { detectFromReadings, VERDICT_LABEL, EST_K };
});
