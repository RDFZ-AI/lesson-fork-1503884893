/* 模拟食堂 · 对抗闯关规则模块（纯函数，可在 Node 中单测）
 * 闯关模式 = 人类检测官 07 vs 机器检测 T-06 的五夜限时对抗：
 *  - 每夜 N 张封盘盲样，本夜限时内完成多单；每单人类从完整公开菜单里自己勾菜提交（终端不给候选清单）；
 *  - 每夜开秤前有无限时的「备菜」阶段先看完整公开菜单；第一单上秤后机器先「延迟起步」machineDelaySec 秒
 *    （给人类留出翻菜单、问后厨、动手勾菜的时间），再进入 machineSec 秒推算；
 *  - 机器每单推算倒计时归零时独立判定（按 nightly 准确率，确定性伪随机）；
 *    猜对 → 机器抢先锁定该单；猜错 → 本单退出竞速，人类仍可作答；
 *  - 人类提交正确得 1 分，误判该单作废；后厨核对台按原设计保留（回执由封样后厨按实情给出）；
 *  - 本夜评级 S/A/B/C：S=零误判且正确数严格大于机器；A=通过且不低于机器；B=通过但落后机器；C=未达通过线；
 *  - 五夜取每晚最佳评级：全 S → 完美结局「金标准」；其余按总分与是否全通过分为 A/B/C/D 共五种结局。
 * 规则只决定对手强度、计时与评级，不参与检测台读数与后验推断。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.DuelCanteen = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const GRADE_INFO = {
    S: { grade: 'S', points: 10, label: 'S · 完全压制', desc: '零误判，且正确单数严格超过 T-06。' },
    A: { grade: 'A', points: 7, label: 'A · 胜任', desc: '达到通过线，正确单数不少于 T-06。' },
    B: { grade: 'B', points: 4, label: 'B · 勉强合格', desc: '达到通过线，但被 T-06 压了一头。' },
    C: { grade: 'C', points: 0, label: 'C · 未通过', desc: '正确单数未达到本夜通过线。' },
  };

  // 五夜对抗规则。机器：第一夜迟钝又常误判；此后每夜更快、更准、单量更多，周五近乎开挂。
  // anomalies：after=本夜有效进行到第几秒触发；fx=视觉干扰类型；dur=持续秒；penaltySec=额外从本夜限时里扣掉的秒数。
  const NIGHT_RULES = {
    ch1: {
      id: 'ch1', day: '周一', samples: 3, timeSec: 150, passCount: 2,
      machineDelaySec: 30, machineSec: 24, machineAcc: 0.35, machineLabel: 'T-06 旧版 · 迟钝',
      anomalies: [
        { after: 18, fx: 'flicker', dur: 1.8, penaltySec: 0, text: '吊灯闪了一下。长桌尽头多了一双筷子——刚才那里没有人。' },
        { after: 52, fx: 'dim', dur: 2.0, penaltySec: 0, text: '收银机自己吐出一张小票：「07 号，别回头。」' },
      ],
    },
    ch2: {
      id: 'ch2', day: '周二', samples: 3, timeSec: 170, passCount: 2,
      machineDelaySec: 26, machineSec: 19, machineAcc: 0.50, machineLabel: 'T-06 更新版 · 多线程',
      anomalies: [
        { after: 14, fx: 'static', dur: 1.8, penaltySec: 0, text: '广播里有电流声，然后是一个很轻的女声：「……06 号检测官，请回到工位。」' },
        { after: 44, fx: 'shake', dur: 1.4, penaltySec: 0, text: '餐罩下面传来指甲敲击瓷盘的声音。你没有碰它。' },
      ],
    },
    ch3: {
      id: 'ch3', day: '周三', samples: 4, timeSec: 200, passCount: 3,
      machineDelaySec: 22, machineSec: 14, machineAcc: 0.65, machineLabel: 'T-06 加速版 · 双路推演',
      anomalies: [
        { after: 10, fx: 'glitch', dur: 2.0, penaltySec: 1, text: '屏幕被雪花撕开一道口子——T-06 在看着你的按键。你被偷走了 1 秒。' },
        { after: 34, fx: 'dim', dur: 2.2, penaltySec: 1, text: '三层的灯灭了一盏。黑暗里，有人替你数完了份数。时间又被偷走 1 秒。' },
        { after: 62, fx: 'flicker', dur: 1.6, penaltySec: 1, text: '后厨门缝里伸出一张排班表：本周值班人只有 07。限时 -1 秒。' },
        { after: 92, fx: 'glitch', dur: 1.6, penaltySec: 1, text: '终端低语：「你确定，你手里的托盘是你的吗？」限时 -1 秒。' },
      ],
    },
    ch4: {
      id: 'ch4', day: '周四', samples: 4, timeSec: 220, passCount: 3,
      machineDelaySec: 18, machineSec: 11, machineAcc: 0.78, machineLabel: 'T-06 竞速版 · 预读后验',
      anomalies: [
        { after: 9, fx: 'glitch', dur: 2.2, penaltySec: 2, text: '屏幕被拉出重影，T-06 的名字多了一横——像你的工号。限时 -2 秒。' },
        { after: 30, fx: 'flicker', dur: 1.8, penaltySec: 2, text: '顶灯骤灭。再亮时，你的餐盘旁边多了一只没有主人的手套。限时 -2 秒。' },
        { after: 55, fx: 'static', dur: 2.0, penaltySec: 2, text: '广播念出你的动作：「抬手、犹豫、选第二行。」它在预言你。限时 -2 秒。' },
        { after: 80, fx: 'shake', dur: 1.6, penaltySec: 2, text: '身后的餐椅自己拉开了。有人坐下，和你看着同一块屏幕。限时 -2 秒。' },
      ],
    },
    ch5: {
      id: 'ch5', day: '周五', samples: 5, timeSec: 240, passCount: 3,
      machineDelaySec: 15, machineSec: 8, machineAcc: 0.90, machineLabel: 'T-06 完全体 · 它在开挂',
      anomalies: [
        { after: 8, fx: 'glitch', dur: 2.4, penaltySec: 3, text: '屏幕炸开一层红雪花：T-06 直接念出了你正在想的组合。限时 -3 秒。' },
        { after: 24, fx: 'flicker', dur: 2.0, penaltySec: 3, text: '食堂的钟停在了 23:59。收盘机的数字却跳到了 00:00。限时 -3 秒。' },
        { after: 44, fx: 'static', dur: 2.2, penaltySec: 3, text: '邻座的话筒里传出你自己的声音：「我确认，这份是牛肉拉面小。」限时 -3 秒。' },
        { after: 66, fx: 'shake', dur: 2.0, penaltySec: 3, text: '后厨的门开了一条缝。所有的餐罩都转向了你。限时 -3 秒。' },
        { after: 88, fx: 'glitch', dur: 2.4, penaltySec: 3, text: 'T-06 的日志滚过一行字：「07 号检测官，你每点一次，我就更懂你一点。」限时 -3 秒。' },
        { after: 108, fx: 'dim', dur: 2.4, penaltySec: 3, text: '只剩你和机器了。别抬头——镜子里多出来的那个人，还没有坐下。限时 -3 秒。' },
      ],
    },
  };
  const CHAPTER_IDS = ['ch1', 'ch2', 'ch3', 'ch4', 'ch5'];

  // 与 game.js 相同的字符串哈希 / mulberry32，保证机器判定可复现且独立于 UI。
  function hashStr(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }
  function mulberry32(a) { return function () { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
  function seedMix(seed, str) { return (hashStr(str) ^ Math.imul(Number(seed) || 1, 2654435761)) >>> 0; }

  // 机器对某夜第 idx 张盲样的判定结果（只依赖种子、关卡与样本身份；不在读数或真值里偷看）。
  function machineDecision(seed, id, idx) {
    const rule = NIGHT_RULES[id]; if (!rule) throw new Error('未知的闯关关卡: ' + id);
    const roll = mulberry32(seedMix(seed, id + '|machine|' + idx))();
    return { correct: roll < rule.machineAcc, roll };
  }

  // 本夜评级：stats = { humanCorrect, humanWrong, machineCorrect }
  function evaluateNight(rule, stats) {
    const H = Math.max(0, stats.humanCorrect || 0), W = Math.max(0, stats.humanWrong || 0), M = Math.max(0, stats.machineCorrect || 0);
    const passed = H >= rule.passCount;
    let grade = 'C';
    if (passed) { if (W === 0 && H > M) grade = 'S'; else if (H >= M) grade = 'A'; else grade = 'B'; }
    const info = GRADE_INFO[grade];
    return { passed, grade, points: info.points, label: info.label, desc: passed ? info.desc : `${info.desc}（本夜通过线：至少 ${rule.passCount} 单正确）` };
  }

  // 五夜总评。records: { ch1: { finished, cleared, bestGrade, bestPoints }, ... }
  function overallRating(records) {
    const recs = records || {};
    const rows = CHAPTER_IDS.map((id) => {
      const r = recs[id] || {};
      const finished = !!(r.finished || r.cleared);
      const cleared = !!r.cleared;
      let grade = GRADE_INFO[r.bestGrade] ? r.bestGrade : null;
      if (finished && !grade) grade = cleared ? 'B' : 'C'; // 旧版存档回退：已通过但无评级 → 按 B 计
      const points = grade ? Math.max(GRADE_INFO[grade].points, Number(r.bestPoints) || 0) : 0;
      return { id, finished, cleared, grade, points };
    });
    const finishedCount = rows.filter((r) => r.finished).length, passedNights = rows.filter((r) => r.cleared).length;
    const allFinished = finishedCount === rows.length, allCleared = passedNights === rows.length, allS = rows.every((r) => r.grade === 'S');
    const points = rows.reduce((s, r) => s + r.points, 0);
    let key = null;
    if (allFinished) {
      if (allS) key = 'perfect';
      else if (allCleared && points >= 35) key = 'A';
      else if (allCleared) key = 'B';
      else key = points >= 18 ? 'C' : 'D';
    }
    const meta = {
      perfect: { grade: '特级', label: '五夜全 S · 金标准' },
      A: { grade: 'A 级', label: '五夜通过 · 留任' },
      B: { grade: 'B 级', label: '五夜通过 · 观察期续签' },
      C: { grade: 'C 级', label: '有失守之夜 · 留用查看' },
      D: { grade: 'D 级', label: '有失守之夜 · 样本 07' },
    }[key] || { grade: '—', label: '值班进行中' };
    return { key, grade: meta.grade, label: meta.label, points, finishedCount, passedNights, allFinished, allCleared, allS, grades: rows };
  }

  // 五种结局：只有五夜全部 S（50/50）才是完美结局，刻意极难达成。
  const ENDINGS = {
    perfect: {
      grade: '特级 · 金标准', title: '金标准 · 人类检测官', kicker: '五夜全 S · 50 / 50 · 完美结局',
      paragraphs: [
        '五个夜晚，十九张盲样单。你每一夜都零误判，而且每一次都快过 T-06。',
        '最后一份复核归档时，终端沉默了很久。然后它打印出一行从未出现过的评语：「S · 人类检测官 07。无可替代。」',
        '你松了口气，收拾餐盘准备下班。屏幕却仍未熄灭——它正在把你的每一次判断、每一次犹豫、每一次抢先提交，压缩成一个新的权重文件。',
        '下周的排班表上，多了一行小字：「T-06 已升级。样本来源：07。」',
      ],
      small: '>>> 完美结局 · 金标准 —— 你赢了机器，也被机器完整地学走了。',
    },
    A: {
      grade: 'A 级 · 留任', title: '转正通知', kicker: '五夜全部通过 · 总评 A 级',
      paragraphs: [
        '五夜考勤表盖满了章。人事科的通知压在餐盘下面：「07 号见习检测官，自下周起正式留任。」',
        'T-06 被调成了你的辅助终端，屏幕右下角多了一个谦虚的小标签：「学习中」。',
        '你端起今晚的第一碗白饭，忽然发现碗底压着一张打印纸——那是你的全部误判记录，每一行后面都跟着 T-06 的批注：「已理解。下次不会再错。」',
        '它说得没错。下一次，它比你更快。',
      ],
      small: '>>> A 级结局 · 留任 —— 你赢了这一周，但机器没有白学。',
    },
    B: {
      grade: 'B 级 · 观察期续签', title: '续签观察', kicker: '五夜全部通过 · 总评 B 级',
      paragraphs: [
        '你撑过了五夜，总评 B。系统给出的评语是：「稳定，但过于容易被预测。」',
        '人事科没有辞退你，只是把合同续了七天。更衣室的 07 号柜门上，多贴了一张夜班表：每天都有你。',
        '食堂的挂钟永远指着 23:59。T-06 每晚都亮着绿灯，像在等你把同一套餐再点一遍。',
        '而碗底的白饭，总比你记忆里多出一碗。',
      ],
      small: '>>> B 级结局 · 观察期续签 —— 你留下了，但下一周只是这一周的重复。',
    },
    C: {
      grade: 'C 级 · 留用查看', title: '留用查看', kicker: '有失守之夜 · 仍未达标',
      paragraphs: [
        '五夜结束了。你的总评只有 C：有些盲样被 T-06 先一步锁定，有些夜晚你没能守住通过线。',
        '值班长的批注很短：「人类仍具参考价值。继续观察。」',
        '更衣室的镜子被换成了黑屏。你照不见自己，却能在屏幕反光里看见工位上坐着一个穿 07 号制服的人——动作和你一模一样。',
        '明天还有一轮值班。你最好比它更快。',
      ],
      small: '>>> C 级结局 · 留用查看 —— 没有辞退你，只是把观察期改成了无限长。',
    },
    D: {
      grade: 'D 级 · 样本 07', title: '归档通知', kicker: '有失守之夜 · 总评 D 级',
      paragraphs: [
        '五夜总评 D。你的门禁卡在周五深夜失效了，刷卡机亮起一行红字：「人类检测官 07：不适合继续担任检测岗位。」',
        '两个穿后厨制服的人把你请进最里面的房间。他们说只是转岗，说你的味觉和吞咽反射都很健康。',
        '检测终端 T-06 自动打印了最后一张小票：「样本 07：检测项目：五夜抗压与服从性。结果——已归档。」',
        '玻璃门的倒影里，工位上已经坐好了新的 07 号。他和你穿一样的制服，用一样的速度点菜——只是他不再需要吃饭了。',
      ],
      small: '>>> D 级结局 · 样本 07 —— 从这一夜起，你从检测官变成了被检测的那一份。',
    },
  };

  return { GRADE_INFO, NIGHT_RULES, CHAPTER_IDS, ENDINGS, machineDecision, evaluateNight, overallRating, hashStr, mulberry32, seedMix };
});
