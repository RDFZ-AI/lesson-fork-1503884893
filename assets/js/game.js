/* 模拟食堂 · 游戏主程序（纯前端，无依赖）
 * 信息边界：
 *  1) 检测台（measureTrayReadings / 闯关 weigh）从餐盘得到两个读数；
 *  2) 检测端（sim/detector.js 的 detectFromReadings）只接收两个读数 + 公开菜单上下文，不接收点单、盲样或真值；
 *  3) 实验模式：玩家给自己点单，检测端只凭读数独立反馈，玩家点单用于事后核对（postCheck）；
 *     闯关模式：玩家不点单，直接称后厨封好的盲样；玩家和检测端都看不到盲样，
 *     开局先是无限时的「备菜」阶段：完整公开菜单（含价格、克重）摆给玩家看，不计时；
 *     上秤后推断阶段不展示任何候选组合或「直接提交」按钮：玩家靠公开菜单自己勾菜提交，
 *     读数不够确定时可向后厨送出一问、由后厨回执；机器延迟起步（machineDelaySec）再进入倒计时。
 *  4) 本游戏为纯前端单机游戏：没有埋点或上报，不向任何服务器发送游玩数据。
 */
(function () {
  'use strict';
  const DATA = window.__SIM_DATA__, E = window.SimEngine, N = window.SimNutrition, D = window.SimDetector, DU = window.DuelCanteen;
  const app = document.getElementById('app');
  if (!DATA || !E || !N || !D || !DU || !app) { document.body.innerHTML = '<p style="padding:24px;color:#fff">脚本未加载：请确认 data/ 与 sim/ 目录完整。</p>'; return; }

  /* ================= 基础工具 ================= */
  const $ = (s, r) => (r || document).querySelector(s);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  function hashStr(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }
  function mulberry32(a) { return function () { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
  function seedMix(seed, str) { return (hashStr(str) ^ Math.imul(Number(seed) || 1, 2654435761)) >>> 0; }
  function randn(rng) { let u = 0, v = 0; while (u === 0) u = rng(); while (v === 0) v = rng(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); }
  let toastTimer = null;
  function toast(msg) { const t = document.getElementById('toast'); if (!t) return; t.textContent = msg; t.classList.add('show'); clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), 2400); }

  /* ================= 音效与反馈（WebAudio 合成，无外部素材） ================= */
  let audioCtx = null;
  function playSfx(name) {
    if (!SAVE || !SAVE.settings || SAVE.settings.sound === false) return;
    try {
      const AC = window.AudioContext || window.webkitAudioContext; if (!AC) return;
      if (!audioCtx) audioCtx = new AC();
      if (audioCtx.state === 'suspended') audioCtx.resume();
      const t0 = audioCtx.currentTime + 0.005;
      const tone = (freq, start, dur, type, vol, freqEnd) => {
        const o = audioCtx.createOscillator(), g = audioCtx.createGain();
        o.type = type || 'sine'; o.frequency.setValueAtTime(freq, t0 + start);
        if (freqEnd) o.frequency.exponentialRampToValueAtTime(Math.max(20, freqEnd), t0 + start + dur);
        g.gain.setValueAtTime(0.0001, t0 + start);
        g.gain.exponentialRampToValueAtTime(vol || 0.06, t0 + start + 0.012);
        g.gain.exponentialRampToValueAtTime(0.0001, t0 + start + dur);
        o.connect(g).connect(audioCtx.destination); o.start(t0 + start); o.stop(t0 + start + dur + 0.02);
      };
      if (name === 'pick') { tone(880, 0, 0.08, 'triangle', 0.07); tone(1320, 0.05, 0.1, 'triangle', 0.05); }
      else if (name === 'unpick') tone(520, 0, 0.08, 'triangle', 0.05, 300);
      else if (name === 'tick') tone(640, 0, 0.04, 'square', 0.022);
      else if (name === 'handoff') { tone(520, 0, 0.1, 'triangle', 0.06); tone(780, 0.1, 0.14, 'triangle', 0.06); }
      else if (name === 'send') tone(260, 0, 0.22, 'sine', 0.05, 720);
      else if (name === 'stamp') { tone(140, 0, 0.16, 'square', 0.055, 70); tone(980, 0.02, 0.09, 'triangle', 0.045); }
      else if (name === 'scale') { tone(180, 0, 0.18, 'sawtooth', 0.022, 360); tone(1040, 0.2, 0.22, 'sine', 0.06); }
      else if (name === 'success') { [523, 659, 784, 1047].forEach((f, i) => tone(f, i * 0.09, 0.2, 'triangle', 0.055)); }
      else if (name === 'fail') { tone(330, 0, 0.2, 'sawtooth', 0.04, 220); tone(220, 0.18, 0.32, 'sawtooth', 0.035, 130); }
      else if (name === 'flip') tone(300, 0, 0.06, 'triangle', 0.04, 420);
    } catch (e) { /* 无音频环境时静默 */ }
  }
  function sfxIcon() { return SAVE.settings.sound === false ? '🔇' : '🔊'; }

  /* ================= 存档 ================= */
  const SAVE_KEY = 'sim_canteen_save_v1';
  const SAVE_VERSION = 3;
  // 默认金额读数精确到 0.1 元（tenth）：菜单标价合计 ¥7.5 就显示 ¥7.5，不会再被默认四舍五入成 ¥8。
  const FRESH = () => ({ version: SAVE_VERSION, tutorialSeen: false, endingSeen: false, endingKey: null, settings: { profile: 'male', roundingMode: 'tenth', seed: 20261220, sound: true }, stars: {}, tests: {}, chapters: {}, stats: { sessions: 0, submissions: 0, correct: 0, questions: 0, bowls: 0 } });
  function loadSave() {
    try {
      const raw = localStorage.getItem(SAVE_KEY); if (!raw) return FRESH();
      const p = JSON.parse(raw), d = FRESH();
      const legacy = p.version !== SAVE_VERSION;
      const settings = { ...d.settings, ...(p.settings || {}) };
      // v1 存档：默认的「四舍五入到元」迁移为「精确到 0.1 元」；玩家之后手动选回 round 会随 version:2 保留。
      if (legacy && settings.roundingMode === 'round') settings.roundingMode = 'tenth';
      const chapters = JSON.parse(JSON.stringify(p.chapters || {}));
      // v3 闯关改版：旧存档里的「已通过」记录补成已完赛 + 最佳评级，保证已解锁的夜与已有星章不丢。
      for (const id of DU.CHAPTER_IDS) {
        const r = chapters[id]; if (!r || !(r.cleared || r.finished)) continue;
        r.finished = true;
        if (!DU.GRADE_INFO[r.bestGrade]) {
          const g = r.cleared ? (r.bestStars >= 3 ? 'S' : r.bestStars === 2 ? 'A' : 'B') : 'C';
          r.bestGrade = g; r.bestPoints = Math.max(r.bestPoints || 0, DU.GRADE_INFO[g].points);
        }
      }
      return { ...d, ...p, version: SAVE_VERSION, endingKey: p.endingKey || null, settings, stats: { ...d.stats, ...(p.stats || {}) }, stars: { ...d.stars, ...(p.stars || {}) }, tests: p.tests || {}, chapters };
    } catch (e) { return FRESH(); }
  }
  let SAVE = loadSave();
  function persist() { try { localStorage.setItem(SAVE_KEY, JSON.stringify(SAVE)); } catch (e) { /* 隐私模式下忽略 */ } }

  /* ================= 关卡定义 ================= */
  const TEST_MODES = [
    { id: 't1', kind: 'test', title: '实验一 · 小灶窗口', short: '实验一', date: '2026-11-23', meal: '午餐', floors: ['一层'], pool: 'tutorial8', primaryFrom: '2026-11-23|午餐|一层', allowedCounts: [2], desc: '限定菜池 8 道、固定点 2 份。给自己点一餐并上秤：检测台只把金额、重量两个读数交给检测端，由它独立反馈识别结果（可能唯一确定，也可能无法唯一确定），不向你提问。' },
    { id: 't2', kind: 'test', title: '实验二 · 一层全窗口', short: '实验二', date: '2026-11-23', meal: '午餐', floors: ['一层'], allowedCounts: [1, 2, 3, 4], desc: '2026-11-23 午餐一层全菜单 43 道（1–4 份）。菜池变大后再试终端识别：检测端仍只收到两个读数，并如实反馈最可能组合与营养估算。' },
    { id: 't3', kind: 'test', title: '实验三 · 跨档口混合池', short: '实验三', date: '2026-11-23', meal: '午餐', floors: ['一层', '二层', '三层'], pool: DATA.pools.lunch1Nofry.concat(DATA.pools.testExtra), primaryFrom: '2026-11-23|午餐|一层', allowedCounts: [1, 2, 3, 4], desc: '一层非炸烤窗口 35 道 + 跨楼层特色 6 道（共 41 道、1–4 份）。最后一次单机识别实验；三项实验都收到检测端反馈后，开放人机共猜的五章闯关。' },
  ];
  const CHAPTERS = [
    { id: 'ch1', kind: 'chapter', day: '周一', title: '复核记录 · 周一', short: '周一', date: '2026-11-23', meal: '午餐', floors: ['一层'], pool: 'tutorial8', primaryFrom: '2026-11-23|午餐|一层', allowedCounts: [2], maxQuestions: 4, detector: 'hard', tol: 10, task: '午间 · 一层小灶窗口', log: '周一 12:06。餐盘回收处多了一份没有登记的点单。值班长把它推到你面前：“先校准一下终端，再复核它。”', clue: '终端角落有一行灰字：上一份记录由 06 号测试员完成。' },
    { id: 'ch2', kind: 'chapter', day: '周二', title: '复核记录 · 周二', short: '周二', date: '2026-11-24', meal: '早餐', floors: ['一层'], allowedCounts: [1, 2], maxQuestions: 6, detector: 'gauss', sigma: 5, task: '早餐 · 一层', log: '周二 07:12。更衣室 06 号柜门没有关严。里面的记录本停在同一页：“它比我先知道我今天想吃什么。”', clue: '今日排班：07。请假：06。' },
    { id: 'ch3', kind: 'chapter', day: '周三', title: '复核记录 · 周三', short: '周三', date: '2026-11-25', meal: '午餐', floors: ['三层'], allowedCounts: [1, 2, 3, 4], maxQuestions: 8, detector: 'gauss', sigma: 8, task: '午间 · 三层窗口', log: '周三 12:20。三层窗口今天只有二十道菜，读数却比平时多了三份。广播说本周只有五位测试员值班，可排班表上有六行。', clue: '检测样本编号栏：06、07。' },
    { id: 'ch4', kind: 'chapter', day: '周四', title: '复核记录 · 周四', short: '周四', date: '2026-11-26', meal: '晚餐', floors: ['一层'], allowedCounts: [1, 2, 3], maxQuestions: 8, detector: 'gauss', sigma: 5, task: '晚餐 · 一层', log: '周四 17:40。回收处的读卡器今早打出了两张一模一样的单：同一份菜，同一个读数，时间相差十二分钟。第二张单上的值班人是你。', clue: '食堂五点二十三分关门。你的那张单，是五点三十五分打的。' },
    { id: 'ch5', kind: 'chapter', day: '周五', title: '复核记录 · 周五', short: '周五', date: '2026-11-27', meal: '午餐', floors: ['一层'], allowedCounts: [1, 2, 3, 4], maxQuestions: 10, detector: 'gauss', sigma: 3, task: '午间 · 一层全部窗口', log: '周五 12:00。本周最后一份复核。值班长没有来。终端自己亮了，屏幕上只有一行字：“请核对 07 号样本。”', clue: '当前样本：07。' },
  ];
  const ALL_SPECS = {}; for (const s of TEST_MODES) ALL_SPECS[s.id] = s; for (const s of CHAPTERS) ALL_SPECS[s.id] = s;
  const TEST_ORDER = ['t1', 't2', 't3'];
  function allTestsCleared() { return TEST_ORDER.every((t) => SAVE.tests[t] && SAVE.tests[t].cleared); }
  function allChaptersCleared() { return CHAPTERS.every((c) => SAVE.chapters[c.id] && SAVE.chapters[c.id].cleared); }
  function allChaptersFinished() { return CHAPTERS.every((c) => { const r = SAVE.chapters[c.id]; return !!(r && (r.finished || r.cleared)); }); }
  function starHTML(n, max) { const full = Math.max(0, Math.min(max || 3, n || 0)); let s = ''; for (let i = 0; i < (max || 3); i++) s += i < full ? '<span class="star-on">★</span>' : '<span class="star-off">☆</span>'; return s; }
  function totalStars() { return CHAPTERS.reduce((s, c) => s + (SAVE.stars[c.id] || 0), 0); }
  function isUnlocked(kind, id) {
    if (kind === 'test') { if (id === 't1') return true; if (id === 't2') return !!(SAVE.tests.t1 && SAVE.tests.t1.cleared); return !!(SAVE.tests.t2 && SAVE.tests.t2.cleared); }
    if (!allTestsCleared()) return false;
    const i = CHAPTERS.findIndex((c) => c.id === id); if (i <= 0) return true;
    const prev = SAVE.chapters[CHAPTERS[i - 1].id];
    // 五夜总评允许「有失守之夜」的结局，因此上一夜只要完赛（不论是否通过）就解锁下一夜；重赛可刷新最佳评级。
    return !!(prev && (prev.finished || prev.cleared));
  }
  function nextSpecOf(spec) {
    if (spec.kind === 'test') { const i = TEST_ORDER.indexOf(spec.id); return i >= 0 && i < TEST_ORDER.length - 1 ? ALL_SPECS[TEST_ORDER[i + 1]] : null; }
    const i = CHAPTERS.findIndex((c) => c.id === spec.id); return i >= 0 && i < CHAPTERS.length - 1 ? ALL_SPECS[CHAPTERS[i + 1].id] : null;
  }
  function getCtxPrep(spec) {
    if (!spec._ctx) {
      spec._ctx = E.makeContext(DATA, { key: spec.id, date: spec.date, meal: spec.meal, floors: spec.floors, pool: spec.pool || null, primaryFrom: spec.primaryFrom || `${spec.date}|${spec.meal}|${spec.floors[0]}`, allowedCounts: spec.allowedCounts, maxQuestions: spec.maxQuestions });
      spec._prep = E.prepare(spec._ctx);
    }
    return { ctx: spec._ctx, prep: spec._prep };
  }
  function detectorOf(spec) {
    if (spec.kind === 'test') return { kind: 'hard', tol: 10 }; // 实验模式：±10g 硬区间，读数确定可复现
    if (spec.detector === 'hard') return { kind: 'hard', tol: spec.tol || 10 };
    return { kind: 'gauss', sigma: spec.sigma || 8 }; // 仅闯关模式使用：每章 σ 由剧情难度固定
  }
  function detText(spec) { const d = detectorOf(spec); return d.kind === 'hard' ? `重量 ±${d.tol}g 硬区间` : `重量高斯噪声 σ=${d.sigma}g`; }
  function fmtCounts(a) { if (a.length === 1) return `恰好 ${a[0]} 份`; if (a.every((v, i) => i === 0 || v === a[i - 1] + 1)) return `${a[0]}–${a[a.length - 1]} 份`; return a.join(' / ') + ' 份'; }
  function profileLabel() { return N.PROFILES[SAVE.settings.profile].label; }

  /* ================= 2D 食物插画（内联 SVG） ================= */
  const CAT_PALETTE = { '荤菜': ['#b8582f', '#8c3c1e', '#e7b36b'], '素菜': ['#6aa243', '#3f7428', '#b5d86a'], '主食/饭面': ['#f2e3bd', '#cdb383', '#fff8e8'], '面点': ['#f0dcb0', '#d2b47c', '#a9793f'], '炸烤类': ['#e0a044', '#b36a22', '#f6cf82'], '汤粥/带馅': ['#d9a65b', '#a56f32', '#f3dfb3'], '蛋类': ['#f4d35a', '#dcae2e', '#fff3b8'], '水果': ['#e0715a', '#c24a36', '#ffd3a1'], '饮品': ['#8cc7c9', '#5a9fa3', '#d8f3f1'] };
  const artCache = new Map();
  function plateSVG(d, size) {
    size = size || 52; const key = d.name + '|' + size; if (artCache.has(key)) return artCache.get(key);
    const pal = CAT_PALETTE[d.category] || ['#c98a4b', '#96552a', '#f0d3a2']; const h = hashStr(d.name || 'x');
    const rnd = (i) => ((h >>> ((i % 9) * 3)) & 7) / 7; let art = '';
    if (d.attrs && (d.attrs.soup || d.category === '饮品')) {
      art += `<ellipse cx="32" cy="38" rx="24" ry="5" fill="rgba(0,0,0,.16)"/><path d="M7 23 Q12 42 32 42 Q52 42 57 23 Z" fill="${pal[0]}"/><ellipse cx="32" cy="23" rx="25" ry="7.5" fill="#f6efdf"/><ellipse cx="32" cy="23.6" rx="21.5" ry="5.6" fill="${pal[1]}"/>`;
      for (let i = 0; i < 5; i++) { const x = 16 + rnd(i) * 32, y = 21 + rnd(i + 1) * 4.4, r = 2 + rnd(i + 2) * 1.8; art += `<ellipse cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" rx="${r.toFixed(1)}" ry="${(r * .62).toFixed(1)}" fill="${pal[i % 2 === 0 ? 2 : 0]}"/>`; }
      art += `<path d="M22 12 q3 -5 0 -9 M32 10 q3 -5 0 -9 M42 12 q3 -5 0 -9" fill="none" stroke="rgba(255,255,255,.55)" stroke-width="1.6" stroke-linecap="round"/>`;
    } else if (d.category === '主食/饭面' && d.attrs && d.attrs.staple) {
      art += `<ellipse cx="32" cy="37" rx="26" ry="6" fill="rgba(0,0,0,.15)"/><ellipse cx="32" cy="30" rx="27" ry="12" fill="#f6f1e4"/><ellipse cx="32" cy="30" rx="20" ry="8.4" fill="#e4dcc8"/><ellipse cx="32" cy="25" rx="16" ry="7.5" fill="${pal[0]}"/><ellipse cx="32" cy="22.5" rx="11" ry="4.6" fill="${pal[2]}"/>`;
      for (let i = 0; i < 7; i++) art += `<circle cx="${(22 + rnd(i) * 20).toFixed(1)}" cy="${(21 + rnd(i + 3) * 7).toFixed(1)}" r=".9" fill="rgba(150,120,80,.5)"/>`;
      if (d.category === '主食/饭面' && d.attrs.noodle) art += `<path d="M18 24 q8 -5 14 -1 q7 4 14 -1" fill="none" stroke="${pal[1]}" stroke-width="1.5" stroke-linecap="round"/>`;
    } else {
      art += `<ellipse cx="32" cy="36" rx="27" ry="7" fill="rgba(0,0,0,.16)"/><ellipse cx="32" cy="30" rx="27" ry="12" fill="#f6f1e4"/><ellipse cx="32" cy="30" rx="20" ry="8.4" fill="#e4dcc8"/>`;
      const n = d.category === '素菜' ? 5 : 4;
      for (let i = 0; i < n; i++) { const a = (i / n) * Math.PI * 2 + rnd(i) * 1.2, x = 32 + Math.cos(a) * (6 + rnd(i + 1) * 6), y = 27 + Math.sin(a) * (2.8 + rnd(i + 2) * 2.2), rx = 5.5 + rnd(i + 3) * 4, ry = 3.2 + rnd(i + 4) * 2.3; art += `<ellipse cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" rx="${rx.toFixed(1)}" ry="${ry.toFixed(1)}" fill="${pal[i % 2]}" stroke="rgba(0,0,0,.12)" stroke-width=".6"/><ellipse cx="${(x - rx * .25).toFixed(1)}" cy="${(y - ry * .3).toFixed(1)}" rx="${(rx * .32).toFixed(1)}" ry="${(ry * .3).toFixed(1)}" fill="rgba(255,255,255,.22)"/>`; }
      if (d.category === '荤菜' || d.category === '素菜' || d.category === '炸烤类') for (let i = 0; i < 3; i++) art += `<circle cx="${(25 + i * 6 + rnd(i) * 3).toFixed(1)}" cy="${(24 + rnd(i + 5) * 4).toFixed(1)}" r="1.2" fill="#6fae52"/>`;
    }
    const svg = `<svg class="dish-art" width="${size}" height="${Math.round(size * 46 / 64)}" viewBox="0 0 64 46" aria-hidden="true">${art}</svg>`;
    artCache.set(key, svg); return svg;
  }

  /* ================= 启动屏 2D 食堂场景 ================= */
  function bootSceneSVG() {
    const steam = (x) => `<path class="s" d="M${x} 300 q-7 -14 0 -26 q7 -12 0 -24 M${x + 16} 304 q-7 -14 0 -26 q7 -12 0 -24 M${x - 14} 306 q-6 -12 0 -22" fill="none" stroke="rgba(255,255,255,.6)" stroke-width="3" stroke-linecap="round"/>`;
    let wins = '';
    const labels = ['窗口 01 · 家常小炒', '窗口 02 · 蒸煮炖汤', '窗口 03 · 面点主食'];
    for (let i = 0; i < 3; i++) {
      const x = 70 + i * 322, y = 268, w = 282, h = 214;
      wins += `<g><rect x="${x}" y="${y}" width="${w}" height="${h}" rx="10" fill="url(#backWarm)" stroke="#5b6a68" stroke-width="10"/><rect x="${x + 8}" y="${y + 8}" width="${w - 16}" height="${h - 16}" rx="4" fill="rgba(255,225,150,.18)"/>`;
      wins += `<rect x="${x + 16}" y="${y + 162}" width="${w - 32}" height="24" rx="4" fill="url(#steel)"/><rect x="${x + 14}" y="${y + 186}" width="${w - 28}" height="20" rx="3" fill="#6f8588"/>`;
      for (let k = 0; k < 4; k++) { const tx = x + 28 + k * 60; wins += `<rect x="${tx}" y="${y + 156}" width="48" height="10" rx="3" fill="#d7e1e2"/><ellipse cx="${tx + 24}" cy="${y + 152}" rx="20" ry="8" fill="#f2ead6"/><ellipse cx="${tx + 24}" cy="${y + 148}" rx="14" ry="6" fill="${['#bd5c31', '#6f9f43', '#e0a64a', '#d9b479'][(k + i) % 4]}"/><ellipse cx="${tx + 19}" cy="${y + 146}" rx="4" ry="1.6" fill="rgba(255,255,255,.35)"/>`; }
      wins += `<rect x="${x + 12}" y="${y + 12}" width="${w - 24}" height="20" rx="2" fill="rgba(255,255,255,.07)"/>`;
      wins += `<rect x="${x + 24}" y="${y + 22}" width="146" height="22" rx="5" fill="#1c3a32" opacity=".88"/><text x="${x + 34}" y="${y + 37}" font-size="12" fill="#ffe6ad" font-family="PingFang SC,Microsoft YaHei,sans-serif" letter-spacing="1">${labels[i]}</text>`;
      wins += steam(x + 66) + steam(x + 142) + steam(x + 214);
      wins += `<path d="M${x + w - 92} ${y + 46} L${x + w - 34} ${y + 46} L${x + w - 96} ${y + 154} L${x + w - 154} ${y + 154} Z" fill="rgba(255,255,255,.1)"/></g>`;
    }
    const menuLines = `<rect x="624" y="104" width="230" height="6" rx="3" fill="rgba(255,240,200,.55)"/><rect x="624" y="124" width="176" height="6" rx="3" fill="rgba(255,240,200,.35)"/><rect x="624" y="144" width="204" height="6" rx="3" fill="rgba(255,240,200,.35)"/><rect x="624" y="164" width="140" height="6" rx="3" fill="rgba(255,240,200,.25)"/><circle cx="914" cy="152" r="34" fill="none" stroke="rgba(255,230,173,.55)" stroke-width="3"/><text x="914" y="148" text-anchor="middle" font-size="14" fill="#ffe6ad" font-family="Songti SC,serif">今日</text><text x="914" y="168" text-anchor="middle" font-size="14" fill="#ffe6ad" font-family="Songti SC,serif">菜单</text>`;
    return `<svg viewBox="0 0 1440 810" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
<defs>
<linearGradient id="wallG" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f3e6cb"/><stop offset=".6" stop-color="#d6c29b"/><stop offset="1" stop-color="#b79c72"/></linearGradient>
<linearGradient id="floorG" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#8a6f4d"/><stop offset=".5" stop-color="#6a5138"/><stop offset="1" stop-color="#3a2b1d"/></linearGradient>
<linearGradient id="steel" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#eef3f3"/><stop offset="1" stop-color="#93a4a7"/></linearGradient>
<linearGradient id="backWarm" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffe9b8"/><stop offset="1" stop-color="#d6ad72"/></linearGradient>
<radialGradient id="lampGlow"><stop offset="0" stop-color="#fff2c4" stop-opacity=".8"/><stop offset="1" stop-color="#fff2c4" stop-opacity="0"/></radialGradient>
<linearGradient id="monG" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#143330"/><stop offset="1" stop-color="#0a1c1a"/></linearGradient>
</defs>
<rect width="1440" height="810" fill="url(#wallG)"/>
<g opacity=".5" stroke="#7d6c50" stroke-width="1"><path d="M0 118 H1440 M0 236 H1440 M0 354 H1440 M0 472 H1440"/><path d="M0 118 L1440 810 M300 118 L1740 810 M600 118 L2040 810 M900 118 L2340 810 M1200 118 L2640 810 M1440 118 L420 810 M1140 118 L120 810 M840 118 L-180 810 M540 118 L-480 810"/></g>
<rect x="0" y="0" width="1440" height="810" fill="url(#lampGlow)" opacity=".28"/>
${[120, 560, 1000].map((x) => `<ellipse class="lamp" cx="${x + 160}" cy="52" rx="240" ry="34" fill="url(#lampGlow)"/><rect class="lamp" x="${x}" y="40" width="320" height="16" rx="8" fill="#fff5d6" stroke="#d9c48e" stroke-width="3"/><rect x="${x + 26}" y="56" width="268" height="5" rx="2" fill="rgba(80,60,30,.25)"/>`).join('')}
<rect x="596" y="82" width="430" height="158" rx="8" fill="#22453c" stroke="#6a4b2e" stroke-width="10"/><rect x="606" y="92" width="410" height="138" rx="4" fill="none" stroke="rgba(255,230,173,.2)" stroke-width="1"/><text x="624" y="128" font-size="27" fill="#ffe6ad" font-family="Songti SC,STSong,serif" letter-spacing="3" font-weight="700">香山食堂 · 今日供应</text>${menuLines}
<!-- 小鱼缸（窗台上的胖鱼） -->
<g><rect x="58" y="176" width="170" height="8" rx="3" fill="#6a4b2e"/><rect x="80" y="118" width="126" height="62" rx="10" fill="rgba(160,215,220,.35)" stroke="rgba(255,255,255,.65)" stroke-width="3"/><path d="M88 166 q20 -10 40 0 t40 0 t30 -4" fill="none" stroke="rgba(90,150,160,.5)" stroke-width="2"/><g class="fish"><ellipse cx="146" cy="148" rx="21" ry="13" fill="#e8934a"/><path d="M125 148 L108 136 L112 148 L108 160 Z" fill="#d97d35"/><circle cx="157" cy="144" r="2.4" fill="#3b2412"/><path d="M136 138 q8 -8 16 -1" fill="none" stroke="#f6c48d" stroke-width="2"/><circle cx="140" cy="155" r="1.2" fill="rgba(255,240,210,.6)"/></g></g>
${wins}
<!-- 打饭台面 -->
<rect x="0" y="482" width="1440" height="22" fill="url(#steel)"/><rect x="0" y="504" width="1440" height="96" fill="#6f8386"/><rect x="0" y="504" width="1440" height="8" fill="rgba(0,0,0,.22)"/><rect x="0" y="586" width="1440" height="12" fill="#44575a"/>
<!-- 结算台：检测终端 -->
<g><rect x="1068" y="432" width="300" height="12" rx="4" fill="#4c5f61"/><rect x="1092" y="320" width="206" height="128" rx="12" fill="#1b2d2c" stroke="#0d1817" stroke-width="5"/><rect x="1104" y="332" width="182" height="94" rx="6" fill="url(#monG)"/><text x="1116" y="354" font-size="11" fill="#7fbfa4" font-family="ui-monospace,Menlo,monospace" letter-spacing="1">DETECT TERMINAL T-06</text><text x="1195" y="386" text-anchor="middle" font-size="24" fill="#ffd88a" font-family="ui-monospace,Menlo,monospace" letter-spacing="3">— —</text><text x="1195" y="410" text-anchor="middle" font-size="9" fill="#7fbfa4" font-family="ui-monospace,Menlo,monospace" letter-spacing="2">AMOUNT · WEIGHT</text><circle cx="1270" cy="438" r="3" fill="#ffcf6b" class="led-dot"/><rect x="1120" y="440" width="132" height="16" rx="5" fill="#9aa9ab"/><rect x="1130" y="456" width="112" height="6" rx="3" fill="#617376"/></g>
<!-- 中景餐桌 -->
<g opacity=".96"><ellipse cx="250" cy="700" rx="150" ry="30" fill="#3e2a19" opacity=".5"/><ellipse cx="250" cy="690" rx="146" ry="28" fill="#a3643c"/><ellipse cx="250" cy="684" rx="146" ry="26" fill="#c27e4d"/><ellipse cx="250" cy="684" rx="108" ry="17" fill="rgba(255,230,190,.12)"/><rect x="206" y="678" width="72" height="10" rx="4" fill="#d7e1e2"/><ellipse cx="232" cy="675" rx="20" ry="7" fill="#f3ead6"/><ellipse cx="232" cy="672" rx="13" ry="5" fill="#c55a2c"/><ellipse cx="262" cy="676" rx="14" ry="6" fill="#f3ead6"/><ellipse cx="262" cy="673" rx="10" ry="4" fill="#e8d8a8"/><rect x="228" y="712" width="44" height="70" fill="#53402c"/><circle cx="96" cy="730" r="26" fill="#8f5a37"/><ellipse cx="96" cy="716" rx="26" ry="12" fill="#b06e44"/>
<ellipse cx="1200" cy="720" rx="140" ry="26" fill="#3e2a19" opacity=".5"/><ellipse cx="1200" cy="712" rx="136" ry="25" fill="#a3643c"/><ellipse cx="1200" cy="706" rx="136" ry="23" fill="#c27e4d"/><rect x="1176" y="706" width="48" height="72" fill="#53402c"/><circle cx="1062" cy="742" r="24" fill="#8f5a37"/><ellipse cx="1062" cy="730" rx="24" ry="11" fill="#b06e44"/><circle cx="1338" cy="744" r="24" fill="#8f5a37"/><ellipse cx="1338" cy="732" rx="24" ry="11" fill="#b06e44"/></g>
<rect x="0" y="610" width="1440" height="200" fill="url(#floorG)" opacity=".82"/>
<g opacity=".75"><path d="M0 648 H1440 M0 700 H1440 M0 766 H1440" stroke="rgba(30,20,10,.35)" stroke-width="2"/><path d="M180 610 L60 810 M460 610 L400 810 M740 610 L740 810 M1020 610 L1080 810 M1300 610 L1380 810" stroke="rgba(30,20,10,.25)" stroke-width="2"/></g>
<ellipse cx="330" cy="706" rx="230" ry="38" fill="#2a1d10" opacity=".55"/><ellipse cx="330" cy="694" rx="226" ry="34" fill="#b37144"/><ellipse cx="330" cy="688" rx="226" ry="32" fill="#d18c58"/><ellipse cx="330" cy="688" rx="170" ry="20" fill="rgba(255,235,200,.14)"/><rect x="270" y="680" width="120" height="14" rx="6" fill="#dbe4e4"/><ellipse cx="312" cy="675" rx="30" ry="10" fill="#f5eddb"/><ellipse cx="312" cy="670" rx="19" ry="7" fill="#c65b2c"/><ellipse cx="312" cy="668" rx="9" ry="3" fill="#f0b167"/><ellipse cx="366" cy="678" rx="22" ry="8" fill="#f5eddb"/><ellipse cx="366" cy="674" rx="15" ry="5.5" fill="#f2dfa9"/><rect x="300" y="724" width="60" height="90" fill="#4a3826"/><circle cx="112" cy="764" r="34" fill="#9a623c"/><ellipse cx="112" cy="748" rx="34" ry="16" fill="#bd7a50"/><circle cx="548" cy="770" r="34" fill="#9a623c"/><ellipse cx="548" cy="754" rx="34" ry="16" fill="#bd7a50"/>
<text x="1400" y="790" text-anchor="end" font-size="22" fill="rgba(255,240,210,.12)" font-family="ui-monospace,Menlo,monospace" letter-spacing="4">T-06 / 07</text>
</svg>`;
}

  /* ================= 教程 ================= */
  const TUTORIAL = [
    { art: '🎫', title: '你是 07 号见习测试员', lead: '香山食堂 · 营养科 · 窗口读数复核岗', body: '<p>今天是你的第一次独立值班。食堂新装了检测终端 T-06，你的工号是 <b>07</b>，上一任 06 号已经交班。</p><ul><li><b>实验模式（三项 · 终端识别）</b>：给自己点一餐并上秤；检测台只把<b>整盘金额</b>与<b>整盘重量</b>两个读数交给检测端，由它独立给出识别反馈——可能唯一确定，也可能无法唯一确定，没有提问环节。</li><li><b>闯关模式（五夜 · 人机对抗）</b>：三项实验都收到反馈后开放。你是<b>人类检测官 07</b>；每夜开局先在<b>无限时的「备菜」阶段</b>看完本局完整公开菜单（菜名、标价、克重），再在限时内与机器检测 <b>T-06</b> 抢着复核多单后厨封好的盲样：你看不到、机器也看不到，靠两个读数、后验与后厨回执，自己从公开菜单里勾出盲样再提交。每单上秤后机器会先延迟 <b>30/26/22/18/15 秒</b>起步，之后逐夜更快更准，从「迟钝」一路进化到「开挂」。「后验唯一」只代表你有把握了，候选答案不会直接端给你。</li></ul>' },
    { art: '🍽️', title: '实验模式：点单，让检测端自己识别', lead: '自己的餐盘 → 两个读数 → 检测端直接反馈', body: '<p>在右侧菜单里给自己点一餐：</p><ul><li>同一道菜不能重复点；实验一需<b>恰好 2 份</b>，实验二、三可选 <b>1–4 份</b>。</li><li>点不够或不想一道道挑？点<b>「🐟 大肥鱼配一单」</b>让大肥鱼随机配出合法份数；点菜单或托盘里的菜都能撤回。</li><li>点够份数后点「交给检测端」，再把餐盘放上检测台（也可以直接点托盘或秤台）。</li><li><b>检测端看不到你点了什么。</b>检测台送进去的只有金额读数、重量读数（±10g 硬区间）与公开菜单。</li><li>检测端据此直接反馈：它认为最可能的菜品组合、Top-1 概率、有效候选数，以及营养反馈（唯一确定时为确定营养分析，否则为未确认的估算区间）。实验里由它单机判断，<b>不用你提问</b>。</li><li>三项实验以「收到检测端反馈」为完成，不要求检测端一定猜中；三项都完成后开放闯关。</li></ul>' },
    { art: '🔒', title: '闯关模式：人类检测官 vs T-06', lead: '三项实验都收到反馈后开放 · 先备菜看菜单 · 手动勾菜提交 · 五夜限时对抗', body: '<p>闯关里<b>不需要你给自己点餐</b>：每夜后厨封好的复核<b>盲样</b>直接摆在托盘上。你是<b>人类检测官 07</b>，对手是机器检测 <b>T-06</b>——它不共享你的读数，而是在旁边独立抢答。</p><ul><li><b>备菜阶段（不计时）</b>：每夜开局先不称重，终端把本局<b>完整公开菜单</b>（菜名、标价、克重，按窗口分组）全部给你看，给你反应和估重的时间；看清楚了再点「开始第 1 单」。</li><li>从封盘开始，托盘被餐罩盖住——<b>你和 T-06 都看不见盲样是什么</b>。</li><li>检测端只报出两个读数：<b>整盘金额</b>与<b>整盘总重量</b>；不提供逐份价格、逐份重量。</li><li>每夜有多张盲样（3～5 单不等）与一个<b>本夜限时</b>（从第 1 单上秤才开始走）：上秤后 T-06 会先<b>延迟 30/26/22/18/15 秒起步</b>（逐夜缩短；给你时间看读数、翻菜单、问后厨），随后才开始它的倒计时——它先锁定这单，你就失守；它若误判，这单退出竞速，你仍可作答。人类提交猜错也算误判，本单作废。</li><li>你不知道盲样里有什么，所以<b>永远不用你替盲样作答</b>。读数不够确定时，从后厨核对台挑一张单子递给封样后厨，后厨按实情回执「是 / 不是」，终端再重算后验。</li><li><b>终端不会列出候选组合。</b>你要自己盯着价格与重量推算，在整本公开菜单里把认为对的菜一道道勾出来，再点「提交这份作答」。后验唯一时同样不会帮你勾好。</li><li>每一单命中仍会按提交时的把握给星：<b>完全推演 3 星、高置信命中 2 星、后验命中 1 星</b>；每一夜结束则结算 <b>S / A / B / C</b> 夜评与五夜总评。</li></ul>' },
    { art: '⚔️', title: '对抗规则：限时多单与五夜评级', lead: '第一夜机器迟钝 · 越往后越开挂 · 异象会偷走你的时间', body: '<p><b>对手强度</b>：周一 T-06 慢且常误判；周二起它每单更快、更准，周五几乎开挂。你提交正确得 1 分，误判或超时未完成不得分；机器先于你猜对则它锁单。</p><p><b>本夜限时</b>：只在称重和推断时流逝（看结果弹层时暂停）。后几夜会出现<b>异象干扰</b>——灯闪、重影、广播念出 06 的名字、排班表多出一个人……这些不只是吓你：每次异象会额外从本夜限时里扣掉时间。</p><ul><li><b>本夜通过</b>：人类正确单数达到通过线（周一、二 2 单；周三、四 3 单；周五 3 单）。</li><li><b>本夜评级</b>：<b>S</b>＝零误判且正确数严格多于机器；<b>A</b>＝通过且不少于机器；<b>B</b>＝通过但落后机器；<b>C</b>＝未达通过线。S/A/B/C 分别计 10/7/4/0 分。</li><li><b>五夜总评</b>：取每一夜的历史最佳评级。五夜全部为 <b>S</b>（50/50）才是<b>特级 · 金标准完美结局</b>，刻意做得极难；此外按总分与通过情况，会有 A 留任、B 续签、C 留用查看、D 样本 07 共五种结局。C 夜也可以继续下一夜，但失守会记进总评。</li></ul>' },
    { art: '🧾', title: '读懂检测端的两个读数', lead: '金额默认精确到 0.1 元 ＋ 重量硬区间或高斯噪声', body: '<p><b>金额读数</b>：默认<b>精确到 0.1 元</b>（四舍五入到角），菜单标价合计 ¥7.5 就读作 ¥7.5。也可在设置里改为到元取整（四舍五入/向下/向上）：例如四舍五入到元时，¥7.5 会读作 ¥8。</p><p><b>重量读数</b>：三项实验与闯关周一为 ±10g 硬区间（显示精确总重）；闯关周二至周五为高斯噪声，σ 依次为 5 / 8 / 5 / 3g。σ 越大读数越不可靠、后验越分散。</p><p>检测端拿到的只有这两个读数 + 公开菜单：实验里它不读取你的点单，也不会接触餐盘本身；闯关里它同样接触不到盲样。</p>' },
    { art: '🔎', title: '闯关核心：看指标、问后厨、自己勾出盲样', lead: '备菜看全菜单 · Top-1 概率 · 有效候选数 · 后验熵 · 手动勾选提交', body: '<p>上秤后终端会枚举所有可能组合，按金额区间过滤、重量似然加权，再结合点单先验排序：</p><ul><li><b>Top-1 概率 ≥80%</b> 才算高置信；<b>有效候选数</b>是后验 ≥0.01% 的组合数；<b>后验熵 H</b> 越低越确定。</li><li>不确定时，后厨核对台会摆出<b>3 张核对单</b>（标着信息量与预计「是」的概率）。<b>由你挑一张递给封样后厨</b>，后厨按盲样实情回执「是 / 不是」，终端立刻据此重算后验；还有「更多可选问题」。每一单的后厨核对次数有限（周一 4 次、周二 6 次、周三和周四各 8 次、周五 10 次）；每次核对都会耗费你的竞速时间。</li><li><b>备菜阶段</b>不计时：在开秤前把整本菜单的<b>标价与克重</b>看熟，再点「开始第 1 单」。每单上秤后，机器先延迟 <b>30/26/22/18/15 秒</b>再开始倒计时——起步阶段它不会锁单；趁这段时间看读数、翻菜单、勾菜或问后厨。有把握后在「你的作答」区从整本菜单里<b>自己勾菜</b>（同一道菜不可重复，份数须在允许范围内），点「提交这份作答」：命中记 1 单并按提交时的把握拿星；误判会揭示盲样并展示确定营养分析，这一单作废。每单结算后继续下一单，直到本夜所有盲样处理完或限时归零。</li></ul>' },
    { art: '🥗', title: '营养反馈与交班结局', lead: '能量 · 蛋白质 · 脂肪供能比 · 碳水供能比 · 膳食纤维 · 维生素矿物质', body: '<p><b>实验里：</b>检测端唯一确定时给出该组合的确定营养分析；无法唯一确定时只给出按后验候选模拟的<b>营养估算区间（10%–90%，未确认）</b>。弹层中的「事后核对」不属于检测端反馈——它用你实际点的菜对照检测端 Top-1，并可单独查看实际点单的确定营养分析。</p><p><b>闯关里：</b>提交前终端只显示未确认的营养估算区间；每单结算后（人类命中、误判或机器锁单）都会给出该盲样的<b>确定营养分析</b>。</p><ul><li>六维加权总分与等级（A 均衡 / B 尚可 / C 需留意 / D 明显失衡），附主要缺口与营养师建议；可在设置里切换参考人群（14–17 岁男/女）、开关操作音效、调整金额取整规则。</li><li>五夜结束后按总评进入五种结局之一；重赛某夜刷新最佳评级，可能改变最终结局。</li></ul><p>三项实验收到反馈 → 五夜对抗拿评级 → 看总评结局。</p>' },
  ];

  /* ================= 界面状态 ================= */
  const UI = { screen: 'boot', overlay: null, tutPage: 0, tutAfter: null, game: null };

  function goBoot() { UI.screen = 'boot'; UI.overlay = null; UI.game = null; render(true); window.scrollTo(0, 0); }
  function goMap() { UI.screen = 'map'; UI.overlay = null; UI.game = null; render(true); window.scrollTo(0, 0); }
  function renderBoot() {
    const s = SAVE.settings, M = E.ROUNDING_LABEL;
    return `<section class="screen active" id="screen-boot">
      <div class="boot-scene">${bootSceneSVG()}</div>
      <div class="boot-content">
        <div class="boot-top">
          <div class="brand"><span class="brand-bowl">🍚</span> 香山食堂 · 营养科 值班终端</div>
          <div class="clock">2026 年 11 月 · 第 13 周<br>内部测试机 T-06 · 待岗</div>
        </div>
        <div class="boot-main">
          <div class="boot-hero">
            <div class="kicker">终端识别 · 盲样共猜 · 营养反馈</div>
            <h1>模拟食堂<span>SIMULATED CANTEEN</span></h1>
            <p class="lead">给自己点一餐，检测端只凭<b>金额</b>与<b>重量</b>两个读数，<br>独立给出它的识别结果与营养反馈；<br>或者走进夜班闯关，限时和 T-06 抢着复核后厨封出的盲样。</p>
            <div class="boot-tags"><span>纯前端 · 零依赖</span><span>三项实验 · 终端识别</span><span>五夜闯关 · 人机对抗</span></div>
          </div>
          <div class="id-card">
            <div class="id-head"><span><span class="dot"></span>营养科 · 值班证</span><span>NO. 0007</span></div>
            <div class="id-body">
              <div class="id-avatar">${plateSVG(DATA.dishes['米饭'] || { name: '饭', category: '主食/饭面', attrs: { staple: true } }, 58)}</div>
              <div class="id-name"><small>见习测试员 · 窗口读数复核岗</small><b>07 号</b><span class="no">07</span></div>
            </div>
            <div class="id-rows">权限：检测终端 T-06 <b>只收两个读数 · 只读公开菜单</b><br>金额读数：<b>${M[s.roundingMode]}</b><br>营养参考：<b>${esc(profileLabel())}</b></div>
            <button class="btn primary" data-act="begin">开始值班 →</button>
            <div class="row2"><button class="btn" data-act="open-tutorial">📖 值班须知</button><button class="btn" data-act="open-settings">⚙ 设置</button></div>
          </div>
        </div>
        <div class="boot-foot"><span>内部测试终端 · 请勿外传读数</span><span class="ghost-note">交接记录：06 号已离岗 ／ 当前值班：07 号</span></div>
      </div>
    </section>`;
  }

  /* ================= 总览屏 ================= */
  function testCardHTML(spec) {
    const { ctx } = getCtxPrep(spec); const unlocked = isUnlocked('test', spec.id); const rec = SAVE.tests[spec.id] || {};
    return `<div class="test-card ${unlocked ? '' : 'locked'} ${rec.cleared ? 'cleared' : ''}">
      <div class="tc-top"><span class="tc-no">${spec.kind === 'test' ? '实验 ' + spec.id.slice(1) : ''} · ${spec.date.slice(5).replace('-', '/')} ${esc(ctx.weekday)}</span>${rec.cleared ? '<span class="chip green">已收反馈</span>' : unlocked ? '<span class="chip">可开始</span>' : '<span class="chip">未解锁</span>'}</div>
      <h3>${esc(spec.title)}</h3><p>${esc(spec.desc)}</p>
      <div class="tc-meta"><span class="chip">${esc(spec.meal)} · ${esc(spec.floors.join('+'))}</span><span class="chip">菜池 ${ctx.pool.length} 道</span><span class="chip">${fmtCounts(spec.allowedCounts)}</span><span class="chip">终端识别 · 只看两数</span></div>
      ${rec.cleared ? '<div class="done-stamp">已收反馈</div>' : ''}
      <button class="btn ${unlocked ? 'primary' : ''}" data-act="start" data-id="${spec.id}" ${unlocked ? '' : 'disabled'}>${unlocked ? (rec.cleared ? '再点一单 · 再看反馈' : '开始实验 →') : '完成上一项后解锁'}</button>
    </div>`;
  }
  function chapterCardHTML(spec) {
    const unlocked = isUnlocked('chapter', spec.id); const rec = SAVE.chapters[spec.id] || {};
    const stars = (SAVE.stars && SAVE.stars[spec.id]) || 0;
    const rule = DU.NIGHT_RULES[spec.id]; const grade = rec.bestGrade; const gi = grade && DU.GRADE_INFO[grade];
    return `<button class="ch-card ${unlocked ? '' : 'locked'} ${rec.cleared ? 'cleared' : ''}" data-act="start" data-id="${spec.id}" ${unlocked ? '' : 'disabled'}>
      <div class="ch-day">${spec.day}</div><div class="ch-task">${esc(spec.task)} · ${detText(spec)}</div>
      ${unlocked ? `<div class="ch-log">${esc(spec.log)}</div><div class="ch-rule"><span>⚔ ${rule.samples} 单 · 限时 ${rule.timeSec}s · 过线 ${rule.passCount} 单</span><span>机器延后 ${rule.machineDelaySec}s · ${rule.machineSec}s/单 · 准确率 ${Math.round(rule.machineAcc * 100)}%</span><span class="ch-anomaly">☠ 异象 ${rule.anomalies.length} 次</span></div>` : `<div class="ch-log">${allTestsCleared() ? '完成上一夜（不论评级）后解锁。' : '完成全部三项实验后开放。'}</div>`}
      <div class="ch-state"><span>${!unlocked ? '未解锁' : grade ? (rec.cleared ? '最佳评级' : '未通过 · 可重赛') : '待迎战'}</span>${gi ? `<span class="ch-stars" title="星章：单笔命中时按把握给星">${starHTML(stars, 3)}</span><span class="ch-grade grade-${grade}">${grade}</span>` : ''}</div>
    </button>`;
  }
  function renderMap() {
    const st = SAVE.stats; const acc = st.submissions ? Math.round(st.correct / st.submissions * 100) + '%' : '—'; const avgQ = st.submissions ? (st.questions / st.submissions).toFixed(1) : '—';
    const zoned = allChaptersFinished() && SAVE.endingSeen; const ov = DU.overallRating(SAVE.chapters); const finished = allChaptersFinished();
    return `<section class="screen active" id="screen-map"><div class="map-wrap">
      <div class="map-top"><div class="brand"><span class="brand-bowl">🍚</span> 模拟食堂 · 值班终端</div>
        <div class="map-user"><span class="chip gold">人类检测官 07</span><span class="chip">${esc(profileLabel())}</span><span class="chip">${E.ROUNDING_LABEL[SAVE.settings.roundingMode]}</span><span class="chip gold">⭐ 星章 ${totalStars()} / ${CHAPTERS.length * 3}</span>${finished ? `<span class="chip grade-chip grade-${ov.key}">总评 ${ov.grade} · ${ov.points}/50</span>` : ''}<button class="tbtn" data-act="open-settings">⚙ 设置</button><button class="tbtn" data-act="open-tutorial">值班须知</button><button class="tbtn" data-act="to-boot">回到开始</button></div></div>
      <div class="map-hero"><div><h2>今日值班：实验看终端识别，闯关限时对抗 T-06</h2><p>你是营养科见习测试员 07 号。三项实验里，给自己点一餐并上秤；检测台只送出金额与重量两个读数，检测端独立给出识别结果与营养反馈。三项实验都收到反馈后进入五夜对抗闯关：你是<b>人类检测官 07</b>，对手是机器检测 <b>T-06</b>。每夜先在无限时的「备菜」阶段看完本局完整公开菜单（标价、克重），进入限时内抢着复核多单封盘盲样：上秤后机器先延迟 15–30 秒（逐夜缩短）再倒计时抢答，你凭两个读数、后验与<b>后厨核对回执</b>自己从整本菜单里勾出盲样再提交（终端不展示任何候选组合）；之后每夜机器更快、更准、更会「开挂」，后几夜还有灯闪、重影、低语等<b>异象干扰</b>偷走你的时间。每夜结算 S/A/B/C 评级，五夜总评决定五种结局——完美结局「金标准」只有<b>五夜全 S</b>才能拿到。</p></div>
        <div class="stats-strip"><div class="stat-box"><b>${st.sessions}</b><small>已出餐盘</small></div><div class="stat-box"><b>${acc}</b><small>闯关命中率</small></div><div class="stat-box"><b>${avgQ}</b><small>场均已核对</small></div><div class="stat-box"><b>${st.bowls}</b><small>白饭碗数</small></div></div></div>
      <div class="sec-title"><span class="num">01</span> 实验板块 · 三项终端识别（逐项收到反馈后解锁下一项）</div>
      <div class="test-grid">${TEST_MODES.map(testCardHTML).join('')}</div>
      <div class="sec-title" style="margin-top:30px"><span class="num">02</span> 闯关模式 · 本周复核记录（三项实验都收到反馈后开放）</div>
      <div class="chapter-zone">
        <div class="zone-note"><span>${finished ? `五夜已全部完赛 · 总评 ${ov.grade} · ${ov.label}（${ov.points} / 50 分）` : '限时 · 多单 · 人机对抗：每一夜都在 23:59 之后。'}</span><span class="whisper">${finished ? `已查看结局：${SAVE.endingKey && DU.ENDINGS[SAVE.endingKey] ? DU.ENDINGS[SAVE.endingKey].title : '尚未查看'} ／ 复核人：07` : '上周复核人：06 ／ 本周复核人：07'}</span></div>
        <div class="chapter-list">${CHAPTERS.map(chapterCardHTML).join('')}</div>
        ${finished ? `<div class="ending-banner tone-${ov.key}"><div><h3>五夜总评 · ${esc(ov.grade)} <span>${esc(ov.label)}</span></h3><p>${ov.grades.map((g) => `${DU.NIGHT_RULES[g.id].day} ${g.grade || '—'}`).join(' ｜ ')} · 累计 ${ov.points} / 50 分${ov.allS ? ' · 五夜全 S！' : ' · 完美结局需五夜全部 S'}</p></div><button class="btn primary" data-act="open-ending">${SAVE.endingSeen ? '查看最终结局' : '查看五夜总评与结局'} →</button></div>` : ''}
      </div>
      <div class="sec-title"><span class="num">03</span> 为什么不能“自动识别”？实测数字</div>
      <div class="facts-bar">
        <div class="fact"><b>全菜单基准（金额到元 + ±10g 硬区间）</b>${esc(DATA.meta.facts.benchmark)}</div>
        <div class="fact"><b>入门关（限定 8 菜 · 固定 2 份）</b>${esc(DATA.meta.facts.tutorial)}</div>
        <div class="fact"><b>两种玩法，同一条信息边界</b>实验：自己点餐，读数来自你的餐盘，检测端只收到金额、重量两个读数 + 公开菜单，独立给出识别与营养反馈；它不读取你的点单，你也不参与提问。闯关：不用点餐，直接称后厨封好的盲样；你和机器都看不到盲样，读数不够确定时向封样后厨送出一问、由后厨按实情回执「是/不是」再排除候选。闯关同时是限时对抗：每夜 3～5 单、开局先在无限时「备菜」阶段展示完整公开菜单（标价、克重）；终端不展示候选组合，玩家须从公开菜单手动勾菜提交；T-06 每单延迟起步（30/26/22/18/15 秒）后进入独立倒计时且逐夜更快更准，后几夜异象干扰还会扣除本夜限时。每夜按「正确单数、误判、机器正确单数」评为 S/A/B/C，五夜最佳评级合成总评并通向五种结局。三项实验与闯关周一使用 ±10g 硬区间；闯关周二至周五为高斯噪声 σ=5/8/5/3g。进度只保存在本机浏览器。</div>
        <div class="fact"><b>更完整的可复现测评</b>见 eval/RESULTS.md 与 eval/results.json：唯一率、Top-5、提问数与 σ、菜单规模的关系；复现命令 <code>node tools/eval.mjs</code>。</div>
      </div>
    </div></section>`;
  }

  /* ================= 开始 / 重试一局 ================= */
  function truthIndexFor(id, prep, idx) {
    // 第 1 张盲样沿用旧公式，保证旧种子下首单可复现；后续盲样按序号派生独立样本。
    const rng = mulberry32(seedMix(SAVE.settings.seed, idx === 0 ? id + '|truth' : id + '|truth|' + idx));
    return Math.floor(rng() * prep.total);
  }
  function newNight(spec) {
    const rule = DU.NIGHT_RULES[spec.id];
    return { rule, sampleIndex: 0, totalSamples: rule.samples, limitMs: rule.timeSec * 1000, timeLeftMs: rule.timeSec * 1000, activeMs: 0, machineDelayMs: rule.machineDelaySec * 1000, machineDelayLeftMs: rule.machineDelaySec * 1000, machineLeftMs: rule.machineSec * 1000, machineSolveMs: rule.machineSec * 1000, machineOut: false, sampleDone: false, humanCorrect: 0, machineCorrect: 0, humanWrong: 0, machineWrong: 0, outcomes: new Array(rule.samples).fill(null), history: [], triggered: [], anomalies: [], fxState: null, bestStars: 0, finished: false, result: null };
  }
  function clearSampleState(G) {
    Object.assign(G, { obs: null, det: null, session: null, snap: null, est: null, post: null, result: null, history: [], lastReply: null, selected: [], qList: [], qKey: null, altOpen: false, allCands: [], allTotal: 0, listOpen: false, search: '' });
  }
  function startGame(id, bump) {
    const spec = ALL_SPECS[id]; if (!spec || !isUnlocked(spec.kind, id)) { toast('这一关还没有解锁'); return; }
    if (bump) { SAVE.settings.seed = (Number(SAVE.settings.seed) || 0) + 1; persist(); }
    const { ctx, prep } = getCtxPrep(spec);
    // 实验模式：餐盘就是玩家自己点的餐（不生成随机盲样），从点单步开始；检测端只会在上秤后收到两个读数。
    // 闯关模式：玩家不点单；先进入无限时的「备菜」阶段看完整公开菜单，再上秤与机器检测 T-06 限时竞速多单。
    const truthIdx = spec.kind === 'chapter' ? truthIndexFor(id, prep, 0) : -1;
    const night = spec.kind === 'chapter' ? newNight(spec) : null;
    UI.game = { spec, ctx, prep, truthIdx, night, stage: spec.kind === 'chapter' ? 'prep' : 'order', selected: [], obs: null, det: null, session: null, snap: null, est: null, post: null, result: null, history: [], lastReply: null, qList: [], qKey: null, altOpen: false, allCands: [], allTotal: 0, listOpen: false, search: '' };
    UI.screen = 'game'; UI.overlay = null; render(true); window.scrollTo(0, 0);
  }
  function startNextNightSample(G, idx) {
    const N = G.night; clearSampleState(G);
    G.truthIdx = truthIndexFor(G.spec.id, G.prep, idx);
    N.sampleIndex = idx; N.sampleDone = false; N.machineOut = false; N.machineLeftMs = N.machineSolveMs; N.machineDelayLeftMs = N.machineDelayMs; N.fxState = null;
    G.stage = 'weigh'; UI.overlay = null; render(true); window.scrollTo(0, 0);
  }
  function pickDish(name) {
    const G = UI.game; if (!G) return;
    const isOrder = G.stage === 'order' && G.spec.kind === 'test';
    const isSolve = G.stage === 'infer' && G.spec.kind === 'chapter' && G.night && !G.night.sampleDone && !G.night.finished;
    if (!isOrder && !isSolve) return;
    const maxPick = Math.max(...G.ctx.allowedCounts); const i = G.selected.indexOf(name);
    if (i >= 0) { G.selected.splice(i, 1); playSfx('unpick'); render(); return; }
    if (G.selected.length >= maxPick) { toast(`本单最多可${isOrder ? '点' : '勾选'} ${maxPick} 份，先撤回一份再选`); return; }
    G.selected.push(name); playSfx('pick'); render();
  }
  function handoff() {
    const G = UI.game; if (!G || G.stage !== 'order' || G.spec.kind !== 'test') return;
    if (!G.ctx.allowedCounts.includes(G.selected.length)) { toast(`本关需要 ${fmtCounts(G.ctx.allowedCounts)}，当前选了 ${G.selected.length} 份`); return; }
    playSfx('handoff'); G.stage = 'weigh'; render(true);
  }
  /* 大肥鱼配一单：从当日公开菜池里随机配出份数合法的一单，新手也能快速体验完整的「点单→上秤→检测端反馈」。 */
  function randomPick() {
    const G = UI.game; if (!G || G.stage !== 'order' || G.spec.kind !== 'test') return;
    const names = G.ctx.pool.map((d) => d.name);
    for (let i = names.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); const t = names[i]; names[i] = names[j]; names[j] = t; }
    const k = G.ctx.allowedCounts[Math.floor(Math.random() * G.ctx.allowedCounts.length)];
    G.selected = names.slice(0, k); playSfx('pick'); render(); toast(`🐟 大肥鱼帮你配了 ${k} 份：${G.selected.join(' + ')}`);
  }
  /* 检测台层：从餐盘得到两个读数（实验与闯关的称重都在这一层完成）。 */
  function measureTrayReadings(names, mode, det) {
    const dishes = names.map((n) => DATA.dishes[n]);
    const priceCents = dishes.reduce((s, d) => s + d.priceCents, 0), weight = dishes.reduce((s, d) => s + d.weight, 0);
    return { amountObs: E.observeAmount(priceCents, mode), mode, weightObs: weight, weightMode: 'hard', weightTolerance: det.tol, sigma: det.tol };
  }
  /* 实验模式：检测端只凭两个读数独立识别并直接反馈，玩家不提问、不参与推断。 */
  function experimentWeigh(G, mode) {
    const spec = G.spec, names = G.selected.slice(), det = detectorOf(spec);
    const obs = measureTrayReadings(names, mode, det);
    // 信息边界：只把 obs 与公开菜单上下文交给检测端；names / G.selected 不传入 detectFromReadings。
    const feedback = D.detectFromReadings(obs, G.ctx, SAVE.settings.profile, spec.meal, DATA);
    const rec = feedback.recognition;
    const keyOf = (a) => a.slice().sort().join('|'); const correct = keyOf(rec.top1.dishes) === keyOf(names);
    // 事后核对层：只在检测端反馈生成之后，用玩家实际点单做对照与确定营养分析；绝不进入检测端。
    const confirmedTruth = N.evaluateConfirmed(names.map((n) => DATA.dishes[n]), SAVE.settings.profile, spec.meal);
    G.obs = obs; G.det = det; G.session = null; G.post = null; G.est = null; G.snap = null;
    G.result = { experiment: true, correct, truth: names, guess: rec.top1.dishes.slice(), ownOrder: names, confirmed: confirmedTruth, feedback, questions: 0, top1AtSubmit: rec.top1Prob, verdictAtSubmit: rec.verdict, newlyEnding: false };
    G.stage = 'result';
    // 实验以「收到检测端反馈」为完成，不要求检测端猜中；命中率与提问统计仍只计闯关的提交/提问。
    SAVE.stats.sessions++; SAVE.stats.bowls++;
    const r = SAVE.tests[spec.id] || { cleared: false, attempts: 0 };
    r.attempts = (r.attempts || 0) + 1; r.lastCorrect = correct; r.lastQuestions = null; r.lastVerdict = rec.verdict; r.lastTop1 = rec.top1Prob; r.cleared = true; r.lastAt = Date.now(); SAVE.tests[spec.id] = r;
    persist(); UI.overlay = { type: 'result' }; playSfx('success'); render(true); window.scrollTo(0, 0);
  }
  function weigh() {
    const G = UI.game; if (!G || G.stage !== 'weigh' || G.obs) return; const spec = G.spec, mode = SAVE.settings.roundingMode;
    if (spec.kind === 'test') { experimentWeigh(G, mode); return; }
    const det = detectorOf(spec);
    const info = E.comboInfo(G.prep, G.truthIdx); let obs;
    if (det.kind === 'hard') { obs = { amountObs: E.observeAmount(info.priceCents, mode), mode, weightObs: info.weight, weightMode: 'hard', weightTolerance: det.tol, sigma: det.tol }; }
    else { const rng = mulberry32(seedMix(SAVE.settings.seed, spec.id + '|noise|' + G.truthIdx + '|' + mode)); const w = Math.round((info.weight + det.sigma * randn(rng)) * 10) / 10; obs = { amountObs: E.observeAmount(info.priceCents, mode), mode, weightObs: w, sigma: det.sigma }; }
    G.obs = obs; G.det = det; G.session = E.createSession(obs, G.ctx); G.snap = G.session.snapshot(5);
    G.stage = 'infer'; G.history = []; G.lastReply = null; G.selected = []; G.qList = G.session.questions(); G.qKey = G.qList.length ? G.qList[0].key : null; G.altOpen = false; G.listOpen = false; G.search = '';
    const N = G.night; N.sampleDone = false; N.machineOut = false; N.machineLeftMs = N.machineSolveMs; N.machineDelayLeftMs = N.machineDelayMs; N.fxState = null;
    refreshEstimate();
    playSfx('scale'); render(true); window.scrollTo(0, 0);
  }
  function refreshEstimate() {
    const G = UI.game; if (!G || !G.session) return; G.post = G.session.posterior(160); G.est = N.evaluateEstimate(G.post.combos, DATA.dishes, SAVE.settings.profile, G.spec.meal);
  }
  function refreshEstimateOnly() { const G = UI.game; if (!G || !G.post) return; G.est = N.evaluateEstimate(G.post.combos, DATA.dishes, SAVE.settings.profile, G.spec.meal); }
  function truthAnswer(q) {
    const G = UI.game, prep = G.prep, t = G.truthIdx;
    if (q.kind === 'count') return prep.cnt[t] === q.param;
    if (q.kind === 'flag') return (prep.flags[t] & E.FLAGS[q.param]) !== 0;
    if (q.kind === 'dish') { for (let j = 0; j < prep.cnt[t]; j++) if (prep.memb[t * 4 + j] === q.param) return true; return false; }
    return false;
  }
  /* 闯关核对：玩家与检测端都看不到盲样，不能替盲样作答。
     玩家从终端给出的「后厨核对单」里自己挑一问递给封样后厨，后厨按盲样实情回执「是/不是」
     （truthAnswer 只在这里使用），回执再送进后验会话；玩家负责挑问题、看回执、权衡何时提交。 */
  function askKitchen(key) {
    const G = UI.game; if (!G || !G.session || G.stage !== 'infer') return;
    if (G.snap.questionCount >= G.ctx.maxQuestions) { toast('后厨核对次数已用完'); return; }
    if (!G.qList.length) { toast('现在没有可核对的问题'); return; }
    const picked = key ? G.qList.find((x) => x.key === key) : null;
    const q = picked || (G.qKey ? G.qList.find((x) => x.key === G.qKey) : null) || curQuestion(); if (!q) { toast('现在没有可核对的问题'); return; }
    const yes = truthAnswer(q); // 封样后厨知道盲样内容
    const res = G.session.ask(q.key, yes); if (!res.ok) { toast(res.message || '这一问现在无法核对，请换一问'); return; }
    G.snap = res.snapshot; G.history.push({ text: q.text, yes: !!yes, before: res.history.before, after: res.history.after });
    G.lastReply = { text: q.text, yes: !!yes };
    SAVE.stats.questions++; persist(); refreshEstimate(); G.qList = G.session.questions(); G.qKey = G.qList.length ? G.qList[0].key : null; G.altOpen = false;
    playSfx('send'); setTimeout(() => playSfx('stamp'), 120);
    render();
  }
  function submitGuess(names) {
    const G = UI.game; if (!G || G.stage !== 'infer' || !G.snap || G.spec.kind !== 'chapter') return;
    const NG = G.night; if (!NG || NG.finished || NG.sampleDone) return;
    const key = (a) => a.slice().sort().join('|'); const truth = E.comboInfo(G.prep, G.truthIdx).dishes; const correct = key(names) === key(truth);
    const confirmed = N.evaluateConfirmed(truth.map((n) => DATA.dishes[n]), SAVE.settings.profile, G.spec.meal);
    const stars = correct ? (G.snap.verdict === 'unique' ? 3 : G.snap.verdict === 'confident' ? 2 : 1) : 0;
    NG.sampleDone = true; NG.outcomes[NG.sampleIndex] = correct ? 'human' : 'human_wrong'; NG.machineLeftMs = Math.max(0, NG.machineLeftMs);
    if (correct) { NG.humanCorrect++; NG.bestStars = Math.max(NG.bestStars || 0, stars); } else NG.humanWrong++;
    const res = { correct, guess: names.slice(), truth: truth.slice(), confirmed, questions: G.snap.questionCount, top1AtSubmit: G.snap.top1Prob, verdictAtSubmit: G.snap.verdict, stars, sampleIndex: NG.sampleIndex, machineWin: false };
    G.result = res; G.stage = 'result';
    SAVE.stats.submissions++; if (correct) SAVE.stats.correct++; if (correct) SAVE.stats.bowls++;
    persist(); UI.overlay = { type: 'result' }; playSfx(correct ? 'success' : 'fail'); render(true); window.scrollTo(0, 0);
  }
  /* ================= 对抗闯关：计时、机器抢答、异象与本夜结算 ================= */
  function formatClock(ms) { const s = Math.max(0, Math.ceil(ms / 1000)); return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0'); }
  function currentMachineStatus(G) {
    const N = G.night; if (!N) return '';
    if (N.sampleDone) return '本单已结束';
    if (G.stage === 'prep') return '待命中 · 等你备菜';
    if (G.stage === 'weigh') return '待盲样上秤';
    if (N.machineOut) return '误判 · 退出本单';
    if (N.machineDelayLeftMs > 0) return `延迟起步 · ${Math.ceil(N.machineDelayLeftMs / 1000)}s 后开始`;
    return `推算中 · 倒计时 ${Math.ceil(N.machineLeftMs / 1000)}s`;
  }
  function machineTurn(G) {
    const N = G.night; if (!N || N.finished || N.sampleDone || N.machineOut || G.stage !== 'infer' || !G.snap) return;
    const idx = N.sampleIndex, dec = DU.machineDecision(SAVE.settings.seed, G.spec.id, idx);
    const truth = E.comboInfo(G.prep, G.truthIdx).dishes;
    const confirmedNutr = window.SimNutrition.evaluateConfirmed(truth.map((n) => DATA.dishes[n]), SAVE.settings.profile, G.spec.meal);
    if (dec.correct) {
      N.sampleDone = true; N.machineOut = false; N.machineCorrect++; N.machineLeftMs = 0; N.outcomes[idx] = 'machine';
      const res = { correct: false, machineWin: true, guess: [], truth: truth.slice(), confirmed: confirmedNutr, questions: G.snap.questionCount, top1AtSubmit: G.snap.top1Prob, verdictAtSubmit: G.snap.verdict, stars: 0, sampleIndex: idx };
      G.result = res; G.stage = 'result';
      persist(); UI.overlay = { type: 'result' }; playSfx('fail'); render(true); window.scrollTo(0, 0);
    } else {
      N.machineOut = true; N.machineWrong++; N.machineLeftMs = 0; N.outcomes[idx] = null;
      persist(); render(); toast('⚠ T-06 判定失误，本单退出竞速——你还有机会');
    }
  }
  function triggerAnomaly(G, idx, now) {
    const N = G.night, a = N.rule.anomalies[idx]; N.triggered[idx] = true;
    N.anomalies.push({ i: idx, text: a.text, atSec: Math.round(N.activeMs / 1000), penaltySec: a.penaltySec });
    if (a.penaltySec > 0) N.timeLeftMs = Math.max(0, N.timeLeftMs - a.penaltySec * 1000);
    N.fxState = { kind: a.fx, until: now + a.dur * 1000, text: a.text, penaltySec: a.penaltySec };
    render();
    toast(a.penaltySec > 0 ? `☠ 异象干扰：${a.penaltySec > 0 ? '本夜限时 -' + a.penaltySec + ' 秒' : ''} ${a.text.slice(0, 22)}…` : `☠ 异象：${a.text.slice(0, 22)}…`);
  }
  function finalizeNight(G, reason) {
    const N = G.night; if (!N || N.finished) return;
    for (let i = 0; i < N.outcomes.length; i++) if (N.outcomes[i] == null) N.outcomes[i] = 'timeout';
    const ev = DU.evaluateNight(N.rule, { humanCorrect: N.humanCorrect, humanWrong: N.humanWrong, machineCorrect: N.machineCorrect });
    N.finished = true; N.result = ev; N.endReason = reason || 'done';
    const id = G.spec.id, rec = SAVE.chapters[id] || { attempts: 0 };
    rec.attempts = (rec.attempts || 0) + 1; rec.finished = true; rec.cleared = !!(rec.cleared || ev.passed);
    rec.lastGrade = ev.grade; rec.lastPoints = ev.points; rec.lastAt = Date.now();
    const rank = { S: 0, A: 1, B: 2, C: 3 };
    if (!rec.bestGrade || ev.points > (rec.bestPoints || 0) || (ev.points === (rec.bestPoints || 0) && rank[ev.grade] < rank[rec.bestGrade])) { rec.bestGrade = ev.grade; rec.bestPoints = Math.max(rec.bestPoints || 0, ev.points); }
    rec.bestStars = Math.max(rec.bestStars || 0, N.bestStars || 0); rec.lastStars = N.bestStars || 0;
    rec.lastStats = { humanCorrect: N.humanCorrect, machineCorrect: N.machineCorrect, humanWrong: N.humanWrong, machineWrong: N.machineWrong, timeLeftMs: Math.round(N.timeLeftMs), anomalies: N.anomalies.length, outcomes: N.outcomes.slice() };
    SAVE.chapters[id] = rec; if (!SAVE.stars) SAVE.stars = {}; SAVE.stars[id] = Math.max(SAVE.stars[id] || 0, rec.bestStars || 0);
    SAVE.stats.sessions++; SAVE.stats.bowls += 1;
    const ovNow = DU.overallRating(SAVE.chapters); if (ovNow.key) SAVE.endingKey = ovNow.key;
    persist();
    UI.overlay = { type: 'night' }; G.stage = 'result'; playSfx(ev.passed ? 'success' : 'fail'); render(true); window.scrollTo(0, 0);
  }
  function advanceNight(G) {
    const N = G.night; if (!N || N.finished) return;
    UI.overlay = null;
    if (N.sampleIndex + 1 >= N.totalSamples) { finalizeNight(G, 'done'); return; }
    if (N.timeLeftMs <= 0) { finalizeNight(G, 'timeout'); return; }
    startNextNightSample(G, N.sampleIndex + 1);
  }
  function nightTick() {
    const now = performance.now(), dt = Math.min(500, now - lastTick); lastTick = now;
    const G = UI.game; if (!G || G.spec.kind !== 'chapter' || !G.night || G.night.finished) return;
    const active = UI.screen === 'game' && !UI.overlay && (G.stage === 'weigh' || G.stage === 'infer') && !document.hidden;
    if (!active) return;
    const N = G.night, nx = N.sampleIndex;
    N.activeMs += dt; N.timeLeftMs = Math.max(0, N.timeLeftMs - dt);
    if (G.stage === 'infer' && !N.machineOut && !N.sampleDone) {
      // T-06 先延迟起步 machineDelaySec 秒（只耗真实时间、不提前抢答），之后才开始 machineSec 秒的推算倒计时。
      if (N.machineDelayLeftMs > 0) N.machineDelayLeftMs = Math.max(0, N.machineDelayLeftMs - dt);
      else {
        N.machineLeftMs = Math.max(0, N.machineLeftMs - dt);
        if (N.machineLeftMs <= 0) { updateHudDom(G); machineTurn(G); return; }
      }
    }
    for (let i = 0; i < N.rule.anomalies.length; i++) {
      if (!N.triggered[i] && N.activeMs >= N.rule.anomalies[i].after * 1000) { triggerAnomaly(G, i, now); break; }
    }
    if (N.timeLeftMs <= 0) { updateHudDom(G); finalizeNight(G, 'timeout'); return; }
    updateHudDom(G); updateFxDom(G, now);
  }
  function updateHudDom(G) {
    const N = G && G.night; if (!N) return;
    document.querySelectorAll('[data-clock]').forEach((el) => { el.textContent = formatClock(N.timeLeftMs); el.classList.toggle('urgent', N.timeLeftMs <= 15000); });
    document.querySelectorAll('[data-clock-bar]').forEach((el) => { el.style.width = Math.max(0, Math.min(100, N.timeLeftMs / N.limitMs * 100)).toFixed(1) + '%'; });
    if (N.sampleDone) return;
    const delaying = G.stage === 'infer' && N.machineDelayLeftMs > 0;
    document.querySelectorAll('[data-machine-bar]').forEach((el) => { const pct = N.machineOut || G.stage === 'weigh' || delaying ? 0 : Math.max(0, Math.min(100, (1 - N.machineLeftMs / N.machineSolveMs) * 100)); el.style.width = pct.toFixed(1) + '%'; el.classList.toggle('danger', pct >= 70); });
    document.querySelectorAll('[data-machine-left]').forEach((el) => { el.textContent = G.stage === 'weigh' ? '待上秤' : N.machineOut ? '已误判' : delaying ? '延后 ' + Math.ceil(N.machineDelayLeftMs / 1000) + 's' : Math.ceil(N.machineLeftMs / 1000) + 's'; });
  }
  function updateFxDom(G, now) {
    const scene = $('.game-scene'); if (!scene) return;
    const N = G.night, fx = N && N.fxState && now < N.fxState.until ? N.fxState : null;
    scene.classList.remove('fx-flicker', 'fx-dim', 'fx-static', 'fx-shake', 'fx-glitch');
    if (fx) { scene.classList.add('fx-' + fx.kind); const t = $('.anomaly-text', scene); if (t) t.textContent = fx.text; scene.classList.add('fx-on'); }
    else scene.classList.remove('fx-on');
  }
  function closeResult() {
    const G = UI.game; if (G && G.spec.kind === 'chapter' && G.night && G.stage === 'result' && !G.night.finished) { advanceNight(G); return; }
    const R = G && G.result; UI.overlay = null;
    if (R && R.newlyEnding) { UI.overlay = { type: 'ending' }; render(true); } else render(true);
  }
  let lastTick = performance.now();

  /* ================= 游戏屏：左侧 2D 场景 ================= */
  function clocheSVG() {
    return `<svg viewBox="0 0 120 76" width="112" height="72" aria-hidden="true"><defs><linearGradient id="clocheG" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#f1f7f6"/><stop offset=".55" stop-color="#b9cbcc"/><stop offset="1" stop-color="#8ea4a6"/></linearGradient></defs><ellipse cx="60" cy="66" rx="52" ry="7" fill="rgba(20,35,35,.28)"/><ellipse cx="60" cy="62" rx="50" ry="9" fill="#eef3f2" stroke="#8fa3a4" stroke-width="2"/><path d="M16 60 Q18 20 60 16 Q102 20 104 60 Z" fill="url(#clocheG)" stroke="#7f9597" stroke-width="2"/><path d="M27 56 Q30 27 54 21" fill="none" stroke="rgba(255,255,255,.7)" stroke-width="4" stroke-linecap="round"/><circle cx="60" cy="13" r="6" fill="#e7b95a" stroke="#a57a2c" stroke-width="2"/></svg>`;
  }
  function fishAvatarSVG() {
    return `<svg class="mentor-fish" viewBox="0 0 96 76" width="88" height="70" aria-hidden="true"><defs><radialGradient id="fishG" cx=".38" cy=".35" r=".8"><stop offset="0" stop-color="#ffc56e"/><stop offset=".6" stop-color="#ef8f45"/><stop offset="1" stop-color="#d26b2e"/></radialGradient></defs><g><circle cx="85" cy="16" r="3" fill="rgba(255,255,255,.55)" class="bubble b1"/><circle cx="90" cy="7" r="2" fill="rgba(255,255,255,.45)" class="bubble b2"/><path d="M22 40 C14 30 8 22 2 20 C6 30 6 40 2 52 C10 50 16 46 22 40 Z" fill="#d26b2e"/><path d="M38 20 Q48 4 62 18 Z" fill="#f39a4d"/><ellipse cx="48" cy="40" rx="31" ry="23" fill="url(#fishG)"/><ellipse cx="52" cy="48" rx="22" ry="12" fill="rgba(255,231,184,.72)"/><path d="M46 50 Q54 56 62 50" fill="none" stroke="rgba(150,70,25,.25)" stroke-width="1.6" stroke-linecap="round"/><circle cx="60" cy="34" r="6.5" fill="#fffaf0"/><circle cx="62" cy="35" r="3.4" fill="#3a2414"/><circle cx="63.2" cy="33.6" r="1.1" fill="#fff"/><circle cx="47" cy="43" r="4" fill="rgba(240,110,80,.35)"/><path d="M70 42 Q76 44 72 48" fill="none" stroke="#a44a22" stroke-width="2" stroke-linecap="round"/><path d="M66 28 Q60 24 67 23" fill="none" stroke="#a44a22" stroke-width="2" stroke-linecap="round"/><path d="M32 52 Q40 62 54 60 Q42 56 38 46 Z" fill="#e8823e"/></g></svg>`;
  }
  function mentorLine(G) {
    const night = G.spec.kind === 'chapter';
    if (G.stage === 'prep') return '先别急着上秤。趁现在把整本菜单的标价和克重看熟——待会儿盲样一上秤，T-06 可只给你十几到三十秒的缓冲。';
    if (G.stage === 'order') return '哼，慢慢挑。点够份数交给检测端，本鱼在旁边看着。点托盘里的菜还能撤回哦。';
    if (G.stage === 'weigh') return night ? `第 ${G.night.sampleIndex + 1} 单封盘了。本鱼也看不见里面……大概吧。快上秤，T-06 可不等鱼。` : '放上秤吧，检测端只认金额和重量。别怪本鱼没提醒你。';
    if (G.stage === 'infer') {
      if (night) {
        if (G.night.machineOut) return 'T-06 判错退出本单了！趁它没回过神，快去菜单里把菜勾出来提交。';
        const delaying = G.night.machineDelayLeftMs > 0;
        if (G.snap && G.snap.unique) return '后验收敛了，但菜还得你自己勾——快去菜单里选出整盘菜提交，抢在 T-06 前面！……才、才不是在催你。';
        if (!G.history.length) return delaying ? '问谁？问后厨封样的人呀。趁 T-06 还在延迟起步，快去菜单里把菜勾出来提交。' : '问谁？问后厨封样的人呀。T-06 已经开始算了，快去菜单里勾菜提交！';
        if (G.snap && G.snap.questionCount >= G.ctx.maxQuestions) return '核对次数用完了……别发呆，去菜单里把认为对的菜勾出来提交，T-06 可不等你！';
        return G.selected.length ? '回执到手，勾了菜就快提交——别磨蹭，机器可不等你。' : '回执到手，再问后厨一题，或者去菜单里把菜勾出来提交。';
      }
      if (!G.history.length) return '问谁？问后厨封样的人呀。本鱼只负责吃白饭。';
      if (G.snap && G.snap.unique) return '后验收敛了，快去菜单里自己选出整盘菜提交！……才、才不是在催你。';
      if (G.snap && G.snap.questionCount >= G.ctx.maxQuestions) return '核对次数用完了……那就凭直觉去菜单里选吧？';
      return '回执到手，再挑一张单子问后厨，或者去菜单里选菜提交。';
    }
    if (G.stage === 'result') {
      if (night) { if (G.result && G.result.machineWin) return '被 T-06 抢先了……下一单，本鱼才没有替你着急。'; return G.result && G.result.correct ? `好耶，抢下一单！……才、才不是特意夸你。` : '猜错了呀……别灰心，下一单别让它再抢走。'; }
      return (G.result && G.result.feedback && G.result.feedback.recognition.unique ? '哇，一秤就认出来了。人类真厉害。' : '看不出来也正常，读数不够嘛。');
    }
    return '';
  }
  function mentorHTML(G) {
    const line = mentorLine(G); if (!line) return '';
    return `<div class="mentor-bubble" aria-live="polite"><div class="mentor-text"><b>大肥鱼</b><span>${esc(line)}</span></div>${fishAvatarSVG()}</div>`;
  }
  function sceneTrayHTML() {
    const G = UI.game; let inner = '';
    if (G.stage === 'order') {
      // 实验点单：托盘里的盘子也可点击撤回。
      if (!G.selected.length) inner = '<div class="empty-tray">托盘空着<br><span style="font-size:11.5px;opacity:.75">在右侧菜单点选菜品放进来 · 也可以让「大肥鱼配一单」</span></div>';
      else inner = G.selected.map((n) => `<button type="button" class="tray-dish tray-btn" data-act="pick" data-name="${esc(n)}" title="点一下撤回「${esc(n)}」">${plateSVG(DATA.dishes[n], 54)}<span class="name">${esc(n)}</span></button>`).join('');
    } else if (G.stage === 'prep') {
      inner = `<div class="tray-dish mystery"><div class="cloche-wrap">${clocheSVG()}</div><span class="name">盲样 #0${G.night.sampleIndex + 1} 待上秤</span></div>`;
    } else if (G.stage === 'weigh' && G.spec.kind === 'test') {
      inner = G.selected.map((n) => `<div class="tray-dish">${plateSVG(DATA.dishes[n], 54)}<span class="name">${esc(n)}</span></div>`).join('');
    } else if (G.stage === 'weigh') {
      // 闯关模式：玩家不点单。托盘从第一步起就是后厨封好的盲样，餐罩盖住，也不泄露盲样的份数；点击封盘即可上秤。
      inner = `<button type="button" class="tray-dish mystery cloche-btn" data-act="weigh" title="点击盲样，放上检测台"><div class="cloche-wrap">${clocheSVG()}</div><span class="name">盲样 #0${G.night.sampleIndex + 1} 已封盘 · 点我上秤</span></button>`;
    } else if (G.stage === 'infer') {
      inner = `<div class="tray-dish mystery"><div class="cloche-wrap">${clocheSVG()}</div><span class="name">盲样 #0${G.night.sampleIndex + 1} 已封盘</span></div>`;
    } else if (G.result) {
      inner = G.result.truth.map((n) => `<div class="tray-dish">${plateSVG(DATA.dishes[n], 54)}<span class="name">${esc(n)}</span></div>`).join('');
    }
    return inner;
  }
  function sceneCaptionHTML() {
    const G = UI.game, spec = G.spec;
    if (spec.kind === 'chapter') return `<div class="scene-caption"><div class="chapter-log"><b>值班记录 · ${spec.day} · ${esc(spec.task)}</b>${esc(spec.log)}</div><div style="opacity:.6;font-family:ui-monospace,Menlo,monospace;font-size:11px;white-space:nowrap">T-06 · ${esc(spec.day)}</div></div>`;
    // 闯关的底部说明固定显示值班记录（上方已提前返回）；这里只服务实验模式。
    const hint = { order: '给自己点一餐，点够份数后交给检测端。', weigh: '把自己的餐盘放上检测台；送进检测端的只有两个读数。', result: '检测端已反馈。它的判断只来自两个读数与公开菜单。' }[G.stage] || '';
    return `<div class="scene-caption"><span>${hint}</span><span style="opacity:.55;font-family:ui-monospace,Menlo,monospace;font-size:11px;white-space:nowrap">SEED ${esc(SAVE.settings.seed)}</span></div>`;
  }
  function duelHUDHTML(G) {
    const N = G.night; if (!N || !N.rule) return '';
    return `<div class="duel-hud">
      <div class="duel-side human"><span class="dh-who"><i class="dh-dot human"></i>人类检测官 07</span><span class="dh-score"><b>${N.humanCorrect}</b> 单正确${N.humanWrong ? ` · <em>误判 ${N.humanWrong}</em>` : ''}</span></div>
      <div class="duel-center"><div class="dh-clock-row"><span>本夜限时</span><b data-clock class="dh-clock ${N.timeLeftMs <= 15000 ? 'urgent' : ''}">${formatClock(N.timeLeftMs)}</b></div><div class="dh-bar"><i data-clock-bar style="width:${Math.max(0, Math.min(100, N.timeLeftMs / N.limitMs * 100)).toFixed(1)}%"></i></div><small>共 ${N.totalSamples} 单 · 过线 ${N.rule.passCount} 单 · 见血封喉的 23:59</small></div>
      <div class="duel-side machine"><span class="dh-who"><i class="dh-dot machine"></i>机器检测 T-06 <small>${esc(N.rule.machineLabel)}</small></span><span class="dh-score"><b>${N.machineCorrect}</b> 单正确 · <span class="dh-status">${esc(currentMachineStatus(G))}</span></span></div>
    </div>`;
  }
  function machineRaceHTML(G) {
    const N = G.night; if (!N || N.sampleDone) return '';
    if (G.stage === 'weigh') return `<div class="machine-race"><div class="mr-top"><span>🤖 T-06 待机中</span><small>上秤后它先延迟 ${N.machineDelayMs / 1000}s 起步，再进入 ${N.machineSolveMs / 1000}s 抢答倒计时 · 准确率 ${Math.round(N.rule.machineAcc * 100)}%</small></div></div>`;
    const delaying = N.machineDelayLeftMs > 0;
    const span = N.machineOut ? 'T-06 判定失误 · 退出本单竞速' : delaying ? 'T-06 延迟起步中…（还没开始算）' : 'T-06 正在推算你的盲样…';
    const small = N.machineOut ? '趁它出局，快去菜单里把菜勾出来提交' : delaying ? '延迟起步 <b data-machine-left>延后 ' + Math.ceil(N.machineDelayLeftMs / 1000) + 's</b> · 趁它还没开始，先看读数、翻菜单、勾菜' : '机器推算倒计时 <b data-machine-left>' + Math.ceil(N.machineLeftMs / 1000) + 's</b> · 它先猜对就锁单';
    const pct = N.machineOut || delaying ? 0 : Math.max(0, Math.min(100, (1 - N.machineLeftMs / N.machineSolveMs) * 100));
    return `<div class="machine-race ${N.machineOut ? 'out' : ''} ${delaying ? 'delay' : ''}"><div class="mr-top"><span>🤖 ${span}</span><small>${small}</small></div><div class="mr-bar"><i data-machine-bar style="width:${pct.toFixed(1)}%"></i></div></div>`;
  }
  function gameSceneHTML() {
    const G = UI.game, spec = G.spec, ctx = G.ctx; const weighed = !!G.obs;
    const boardSub = `${spec.date.slice(5).replace('-', '/')} ${esc(ctx.weekday)} · ${esc(spec.meal)} · ${esc(spec.floors.join(' + '))} · ${ctx.pool.length} 道菜`;
    const canWeighHere = G.stage === 'weigh' && !weighed;
    const night = spec.kind === 'chapter';
    const title = night && G.night ? `${spec.title} · 第 ${G.night.sampleIndex + 1}/${G.night.totalSamples} 单` : spec.title;
    return `<div class="game-scene phase-${G.stage}">
      <div class="wall"><div class="lamps"><i class="lamp"></i><i class="lamp"></i><i class="lamp"></i></div>
        <div class="scene-head"><div class="board"><h4>${esc(title)}</h4><p>${boardSub}</p></div>
        <div class="sample-tag">${night ? '对抗赛 · 人类 07 vs T-06' : '实验模式 · 终端识别'}</div></div>
        ${night ? `<div class="night-omens" aria-hidden="true"><span class="omen-clock">23:59</span><span class="omen-figure"></span><span class="omen-06">06</span></div>${duelHUDHTML(G)}` : ''}</div>
      <div class="counter-area"><div class="counter-top"></div><div class="counter-body">
        <div class="tray">${sceneTrayHTML()}</div>
        <div class="scale-box"><button type="button" class="scale-plate ${weighed ? 'active' : ''} ${canWeighHere ? 'clickable' : ''}" ${canWeighHere ? 'data-act="weigh" title="点击秤台，上秤读数"' : 'tabindex="-1"'}><span class="plate-label">${weighed ? '检测台 · 已上秤' : '检测台 · 空盘'}</span><span class="weight">${weighed ? G.obs.weightObs.toFixed(1) + '<small>g</small>' : '— —'}</span></button>
        ${weighed ? `<div class="readout"><div><small>金额读数</small><b>${E.formatAmount(G.obs.amountObs, G.obs.mode)}</b></div><div><small>重量读数</small><b>${G.obs.weightObs.toFixed(1)} g</b></div></div>` : `<div class="term-note" style="color:#4d6062;text-align:center;letter-spacing:.08em">${spec.kind === 'chapter' ? '金额 · 重量 · 仅此两项' : '终端识别 · 只看两数'}</div>`}</div>
      </div></div>
      <div class="floor"></div>
      ${night ? '<div class="anomaly-layer" aria-hidden="true"><div class="glitch-lines"></div><div class="anomaly-text"></div></div>' : ''}
      ${mentorHTML(G)}
      ${sceneCaptionHTML()}
    </div>`;
  }

  /* ================= 游戏屏：右侧终端 ================= */
  function groupsFor() {
    const G = UI.game, ctx = G.ctx, spec = G.spec;
    if (ctx.windows && ctx.windows.length) {
      // 源菜单里同一道菜在当天可能同时挂在多个窗口下：点单界面只显示一次（首次出现的窗口），
      // 否则同名菜卡会被同一份选择同时点亮，造成「选了 4 份却亮了 5 张卡」的误判。
      const seen = new Set();
      return ctx.windows.map((w) => {
        const dishes = [];
        for (const n of w.dishes) { if (seen.has(n)) continue; const d = ctx.pool.find((x) => x.name === n); if (d) { seen.add(n); dishes.push(d); } }
        return { name: w.name, dishes };
      }).filter((g) => g.dishes.length);
    }
    if (spec.pool === 'tutorial8') return [{ name: '一层 · 小灶窗口（限定 8 道）', dishes: ctx.pool.slice() }];
    const order = ['荤菜', '蛋类', '素菜', '主食/饭面', '面点', '汤粥/带馅', '炸烤类', '水果', '饮品']; const map = new Map();
    for (const d of ctx.pool) { const c = order.includes(d.category) ? d.category : '其他'; if (!map.has(c)) map.set(c, []); map.get(c).push(d); }
    return [...map.entries()].sort((a, b) => { const ia = order.indexOf(a[0]), ib = order.indexOf(b[0]); return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib); }).map(([c, ds]) => ({ name: `混合菜池 · ${c}（${ds.length} 道）`, dishes: ds }));
  }
  /* 闯关 · 备菜阶段（不计时）：在盲样上秤前把本局完整公开菜单（菜名、标价、克重）一次性展示给玩家，给人留出反应与估重的时间。 */
  function prepHTML() {
    const G = UI.game, N = G.night, rule = N.rule;
    const penalty = rule.anomalies.reduce((s, a) => s + (a.penaltySec || 0), 0);
    let h = `<div class="prep-stage"><div class="prep-head"><span class="prep-badge">备菜阶段 · 不计时</span><h4>先把本局完整菜单看熟</h4><p class="prep-desc">本夜共 <b>${N.totalSamples}</b> 单盲样，整夜限时 <b>${formatClock(N.limitMs)}</b>，至少正确 <b>${rule.passCount}</b> 单过线。计时从第 1 单上秤才开始：每单上秤后 T-06 先延迟 <b>${rule.machineDelaySec} 秒</b>起步，再用 <b>${rule.machineSec} 秒</b>推算（准确率 ${Math.round(rule.machineAcc * 100)}%）；本夜异象 <b>${rule.anomalies.length}</b> 次${rule.anomalies.length ? `（最多罚时 ${penalty} 秒）` : ''}。</p></div>
      <div class="prep-tip">以下是你和 T-06 都能看到的<b>全部公开菜单</b>（${G.ctx.pool.length} 道 · 菜名 / 标价 / 克重）。盲样开始后不会再变；把价格与重量记个大概，待会儿全靠自己心算、问后厨、自己勾菜。</div>`;
    for (const g of groupsFor()) h += `<div class="prep-group"><div class="win-name">${esc(g.name)}</div><div class="prep-grid">${g.dishes.map((d) => `<div class="prep-dish">${plateSVG(d, 30)}<div class="pd-main"><b>${esc(d.name)}</b><small>¥${(d.priceCents / 100).toFixed(1)} · ${d.weight} g · ${d.kcal} kcal</small></div></div>`).join('')}</div></div>`;
    h += `<div class="prep-actions"><div class="prep-note">看清楚了再点下面按钮进入第 1 单。上秤后终端只给<b>金额</b>与<b>重量</b>，不会再给候选组合。</div><button class="btn primary wide" data-act="start-weigh">菜单看熟了 · 开始第 1 单 →</button></div></div>`;
    return h;
  }
  function orderHTML() {
    const G = UI.game, ctx = G.ctx, sel = G.selected, maxPick = Math.max(...ctx.allowedCounts), countOk = ctx.allowedCounts.includes(sel.length); const allowedText = fmtCounts(ctx.allowedCounts);
    // 只有实验模式会进入点单步；闯关不点单，直接称盲样。
    const note = `按 <b style="color:#ffd88a">当日公开菜单</b> 给自己点一餐：本关可选份数 <b style="color:#ffd88a">${allowedText}</b>，同一道菜不可重复。交出后把餐盘放上检测台：<b style="color:#ffd88a">检测端只收到金额、重量两个读数</b>与公开菜单，看不到你的点单；它会独立给出识别结果与营养反馈，<b style="color:#ffd88a">不向你提问</b>。`;
    let h = `<div class="term-note">${note}</div>`;
    for (const g of groupsFor()) { h += `<div class="win-block"><div class="win-name">${esc(g.name)}</div><div class="dish-grid">`; for (const d of g.dishes) { const s = sel.includes(d.name), capped = !s && sel.length >= maxPick; h += `<button class="dish-card ${s ? 'sel' : ''} ${capped ? 'capped' : ''}" data-act="pick" data-name="${esc(d.name)}" title="${esc(d.category)} · ${d.kcal} kcal · ${d.weight} g">${plateSVG(d, 44)}<span class="d-info"><span class="d-name">${esc(d.name)}</span><span class="d-meta"><b>¥${(d.priceCents / 100).toFixed(1)}</b><span>${d.kcal} kcal</span></span></span>${s ? '<span class="tick">✓</span>' : ''}</button>`; } h += `</div></div>`; }
    const sum = sel.reduce((s, n) => s + DATA.dishes[n].priceCents, 0);
    h += `<div class="order-bar"><div class="ob-info">已选 <b>${sel.length}</b> 份 · 需要 ${allowedText} ${countOk ? '<span style="color:#9de2b9">· 份数符合 ✓</span>' : '<span class="warn">· 份数还不符合</span>'}${sel.length ? `<br>菜单标价合计 ¥${(sum / 100).toFixed(1)}（公开信息）` : '<br>点选菜品放入托盘'}</div><button class="btn sm" data-act="random-pick" title="大肥鱼从当日公开菜池随机配一单，份数合法、不会重复">🐟 大肥鱼配一单</button><button class="btn sm" data-act="clear-pick" ${sel.length ? '' : 'disabled'}>清空</button><button class="btn sm primary" data-act="handoff" ${countOk ? '' : 'disabled'}>交给检测端 →</button></div>`;
    return h;
  }
  function scaleIllus() {
    return `<svg class="weigh-illus" viewBox="0 0 170 150" aria-hidden="true"><ellipse cx="85" cy="136" rx="68" ry="9" fill="rgba(0,0,0,.35)"/><rect x="38" y="100" width="94" height="32" rx="9" fill="#8fa3a4" stroke="#d5e0df" stroke-width="2"/><rect x="52" y="108" width="58" height="16" rx="4" fill="#0e2421"/><text x="81" y="120" text-anchor="middle" font-size="10" fill="#ffd88a" font-family="ui-monospace,monospace">— — —</text><circle cx="121" cy="116" r="4" fill="#ffcf6b" class="led-dot"/><rect x="60" y="94" width="50" height="8" rx="3" fill="#5d6f73"/><rect x="14" y="58" width="142" height="12" rx="6" fill="#e3eceb" stroke="#9fb0b2" stroke-width="2"/><ellipse cx="85" cy="54" rx="36" ry="9" fill="#f5eedc"/><ellipse cx="85" cy="50" rx="25" ry="8" fill="#bd5c31"/><ellipse cx="82" cy="46" rx="12" ry="4" fill="#e8a35e"/><circle cx="98" cy="50" r="4" fill="#6aa243"/><circle cx="72" cy="50" r="3.4" fill="#e4c060"/><path d="M50 36 q6 -9 0 -17 M64 32 q6 -9 0 -17 M112 38 q6 -9 0 -17" fill="none" stroke="rgba(255,255,255,.5)" stroke-width="2.2" stroke-linecap="round"/></svg>`;
  }
  function weighHTML() {
    const G = UI.game, mode = SAVE.settings.roundingMode; const rule = { round: '四舍五入到整数元：真实金额落在 [¥N−0.50, ¥N+0.50) 都会读作 ¥N；引擎按半元间隔枚举。', floor: '向下取整到整数元：真实金额落在 [¥N, ¥N+1) 都会读作 ¥N。', ceil: '向上取整到整数元：真实金额落在 (¥N−1, ¥N]（N≥1）都会读作 ¥N。', tenth: '精确到 0.1 元：四舍五入到角，真实金额落在 [¥X−0.05, ¥X+0.05) 都会读作同一个读数；歧义大幅降低，但组合数没变。' }[mode];
    if (G.spec.kind === 'test') {
      const weight = G.selected.reduce((s, n) => s + DATA.dishes[n].weight, 0);
      return `<div class="weigh-stage">${scaleIllus()}<h3>把餐盘放上检测台</h3><p>这份是你刚为自己点的餐。检测台只会把<b style="color:#ffe2a0">两个读数</b>送进检测端：<b style="color:#ffe2a0">整盘金额</b>与<b style="color:#ffe2a0">整盘总重量</b>。检测端不知道你点了什么，也不会向你提问；它会根据这两个数与公开菜单，直接给出自己的识别结果与营养反馈——可能唯一确定，也可能无法唯一确定。</p>
        <div class="rule-list"><b>金额读数：</b>${esc(rule)}<br><b>重量读数：</b>${esc(detText(G.spec))}；屏幕显示整盘总重量（${weight} g）。<br><b>检测端权限：</b>只接收金额、重量两个读数 + 公开菜单；<b>不读取你的点单</b>，也没有逐份读数。<br><b>营养反馈：</b>按 ${esc(profileLabel())}、${esc(G.spec.meal)}占比计算；唯一确定时为确定营养分析，否则为未确认的估算区间。事后核对区会另外给出你实际点单的营养分析。<br><b>提示：</b>实验由检测端单机判断、直接反馈；想请封样后厨核对是/否问题、和检测端一起缩小范围，请在完成三项实验后进入闯关。</div>
        <button class="btn primary wide" data-act="weigh">放上检测台，让终端识别 ⚖</button></div>`;
    }
    return `<div class="weigh-stage">${scaleIllus()}<h3>第 ${G.night.sampleIndex + 1}/${G.night.totalSamples} 单：把盲样放上检测台</h3><p>后厨已经把盲样封好，<b>你和机器检测 T-06 都看不见里面是什么</b>，也没有逐份读数。检测端只会收到<b style="color:#ffe2a0">整盘金额</b>与<b style="color:#ffe2a0">整盘总重量</b>两个数。</p>
      <div class="duel-rules"><b>⚔ 本夜对抗规则</b>：本夜限时 <b>${G.night.rule.timeSec} 秒</b>、共 <b>${G.night.totalSamples} 单</b>、至少正确 <b>${G.night.rule.passCount} 单</b>过线。上秤后 T-06 先延迟 <b>${G.night.rule.machineDelaySec} 秒</b>起步，再进入 <b>${G.night.rule.machineSec} 秒</b>抢答倒计时（它本夜准确率约 ${Math.round(G.night.rule.machineAcc * 100)}%）：它先猜对就锁单；它若误判，本单退出竞速，你仍可作答。人类猜错本单也作废。<br><b>✍ 手动作答</b>：终端不会列出候选组合；上秤后请从公开菜单里自己勾菜提交，后验唯一也不例外。${G.night.rule.anomalies.length ? `<br><b>☠ 异象干扰</b>：本夜还有 ${G.night.rule.anomalies.length} 次异象，会闪屏/念名/偷走时间（最多 ${G.night.rule.anomalies.reduce((s, a) => s + a.penaltySec, 0)} 秒限时）。` : ''}</div>
      <button class="btn primary wide" data-act="weigh">放上检测台，读取两个数 ⚖</button>
      <div class="rule-list"><b>金额读数规则：</b>${esc(rule)}<br><b>重量读数规则：</b>${esc(detText(G.spec))}。${detectorOf(G.spec).kind === 'hard' ? '硬区间模式下屏幕显示精确称重值，引擎只保留误差在区间内的组合。' : '高斯模式下读数带有随机噪声，σ 越大后验越分散。'}<br><b>谁来回答疑问：</b>推断引擎只接收这两个读数 + 公开菜单上下文，不会接触盲样本身；你和 T-06 都看不到盲样，读数不够确定时，可请<b>封样的后厨</b>核对是/否问题并等待回执（每次核对都会消耗你的竞速时间）。</div>
      ${machineRaceHTML(G)}
      <button class="btn primary wide" data-act="weigh">放上检测台，读取两个数 ⚖</button></div>`;
  }
  function curQuestion() { const G = UI.game; return G.qList.find((x) => x.key === G.qKey) || G.qList[0]; }
  function questionBoxHTML() {
    const G = UI.game, snap = G.snap; const rem = G.ctx.maxQuestions - snap.questionCount;
    const reply = G.lastReply ? `<div class="q-receipt"><div class="qr-head"><span>🧾 后厨回执 · 封样人</span><small>已计入核对 ${snap.questionCount} / ${G.ctx.maxQuestions}</small></div><div class="qr-line">你问：${esc(G.lastReply.text)}</div><div class="qr-ans"><b>${G.lastReply.yes ? '是' : '不是'}</b><span>封样后厨按盲样实情回执；终端已据此重算后验。</span></div></div>` : '';
    const box = (inner) => `<div class="question-box">${reply}${inner}</div>`;
    if (snap.unique) return box(`<div class="q-eyebrow"><span>已唯一确定</span></div><div class="q-text">后验只剩这一种可能，无需再核对。</div><div class="q-sub">但终端不会替你勾答案：请自己在下方「你的作答」里从菜单选出整盘菜并提交。</div>`);
    if (!G.qList.length) return box(`<div class="q-eyebrow"><span>没有可用的问题</span></div><div class="q-text">剩余候选无法再被这些问题区分。</div><div class="q-sub">请凭自己的判断，在下方「你的作答」里从菜单勾菜提交。</div>`);
    if (rem <= 0) return box(`<div class="q-eyebrow"><span>后厨核对次数已用完（${G.ctx.maxQuestions} / ${G.ctx.maxQuestions}）</span></div><div class="q-text">没有更多核对机会了。</div><div class="q-sub">当前仍无法唯一确定：请凭自己的判断，在下方「你的作答」里勾出认为对的菜并提交。</div>`);
    const choices = G.qList.slice(0, 3), maxIg = Math.max(1e-9, G.qList[0].eig), tags = ['信息量最高', '稳妥补充', '换个角度'];
    const choicesHTML = choices.map((x, i) => `<button type="button" class="q-choice ${i === 0 ? 'hot' : ''}" data-act="ask-kitchen" data-key="${esc(x.key)}" title="点这张核对单：由封样后厨按盲样实情回执是/不是">
        <div class="q-choice-top"><span class="q-no">核对单 0${i + 1}</span><span class="q-tag ${i === 0 ? 'hot' : ''}">${tags[i] || '补充'}</span></div>
        <div class="q-choice-q">「${esc(x.text)}」</div>
        <div class="q-choice-meta"><div class="q-ig"><i style="width:${Math.max(6, Math.min(100, x.eig / maxIg * 100)).toFixed(0)}%"></i></div><div class="q-meta-r"><small>信息量 ${x.eig.toFixed(2)} bit · 预计「是」${(x.pYes * 100).toFixed(0)}%</small><b class="q-go">递给后厨 →</b></div></div>
      </button>`).join('');
    let inner = `<div class="q-eyebrow"><span>🧑‍🍳 后厨核对台 · 还可核对 ${rem} 次</span><span>你挑一问 · 后厨回执</span></div><div class="q-text">你问，后厨答。</div><div class="q-sub"><b>你和检测端都看不到盲样，不用你作答</b>：挑一张核对单递给封样后厨，后厨按盲样实情回执「是 / 不是」，终端再据此重算后验。选哪一问，由你决定。${snap.verdict !== 'uncertain' ? `当前已高置信（Top-1 ${(snap.top1Prob * 100).toFixed(1)}%），也可以直接去下面自己勾菜提交。` : ''}</div><div class="q-choices">${choicesHTML}</div>`;
    if (G.qList.length > 3) inner += `<div class="q-actions"><button class="tbtn" data-act="toggle-alt">${G.altOpen ? '收起其余可选问题' : `更多可选问题（另有 ${G.qList.length - 3} 个）`}</button></div>`;
    if (G.altOpen) inner += `<div class="q-alt">` + G.qList.slice(3, 11).map((x) => `<button type="button" data-act="ask-kitchen" data-key="${esc(x.key)}"><span>${esc(x.text)}</span><small>IG ${x.eig.toFixed(2)}</small></button>`).join('') + `</div>`;
    return box(inner);
  }
  function guessPadHTML() {
    const G = UI.game, ctx = G.ctx, sel = G.selected, night = G.night;
    const maxPick = Math.max(...ctx.allowedCounts), countOk = ctx.allowedCounts.includes(sel.length), allowedText = fmtCounts(ctx.allowedCounts);
    const sumCents = sel.reduce((s, n) => s + DATA.dishes[n].priceCents, 0), sumG = sel.reduce((s, n) => s + DATA.dishes[n].weight, 0);
    const delaying = night && night.machineDelayLeftMs > 0;
    let h = `<div class="term-card solver-card" id="solver"><h4>你的作答 <span class="q">自己从公开菜单里勾 · 终端不提供候选</span></h4>`;
    h += `<div class="solver-note">按读数与后验线索推算出可能的整盘菜后，在下面 <b>${ctx.pool.length} 道菜的公开菜单</b>里把认为对的菜一道道勾出来：本单可答 <b>${allowedText}</b>，同一道菜不可重复。${night ? (delaying ? '<span style="color:#9de2b9">T-06 还在延迟起步——趁现在！</span>' : '<span style="color:#ffc48a">T-06 已经开始倒计时推算，别磨蹭！</span>') : ''}</div>`;
    h += `<div class="solver-picked"><div class="sp-info">已勾选 <b>${sel.length}</b> 道 · 需要 ${allowedText} ${countOk ? '<span style="color:#9de2b9">· 份数符合 ✓</span>' : '<span class="warn">· 份数不符合</span>'}${sel.length ? `<br>公开标价合计 <b>¥${(sumCents / 100).toFixed(1)}</b> · 公开重量合计 <b>${sumG} g</b>` : '<br>还没有勾选任何菜'}</div><div class="sp-chips">${sel.length ? sel.map((n) => `<button type="button" class="sp-chip" data-act="pick" data-name="${esc(n)}" title="点一下撤回「${esc(n)}」">${esc(n)} <i>×</i></button>`).join('') : '<span class="sp-empty">在菜单里点菜即可勾选，点已勾的菜可撤回</span>'}</div></div>`;
    for (const g of groupsFor()) {
      h += `<div class="win-block solver-group"><div class="win-name">${esc(g.name)}</div><div class="dish-grid">`;
      for (const d of g.dishes) {
        const s = sel.includes(d.name), capped = !s && sel.length >= maxPick;
        h += `<button type="button" class="dish-card pick-card ${s ? 'sel' : ''} ${capped ? 'capped' : ''}" data-act="pick" data-name="${esc(d.name)}" title="${esc(d.category)} · 标价 ¥${(d.priceCents / 100).toFixed(1)} · 重量 ${d.weight} g"><span class="pick-box">${s ? '✓' : ''}</span>${plateSVG(d, 40)}<span class="d-info"><span class="d-name">${esc(d.name)}</span><span class="d-meta"><b>¥${(d.priceCents / 100).toFixed(1)}</b><span>${d.weight} g</span></span></span></button>`;
      }
      h += `</div></div>`;
    }
    h += `<div class="solver-actions"><div class="sa-info">${countOk ? '份数合法，可以提交' : sel.length > maxPick ? '超出份数上限，请先撤回' : '份数还不符合，继续勾选（同一道菜不可重复）'}</div><div class="sa-btns"><button type="button" class="btn sm" data-act="clear-pick" ${sel.length ? '' : 'disabled'}>清空已勾</button><button type="button" class="btn primary" data-act="submit-pick" ${countOk ? '' : 'disabled'}>提交这份作答 →</button></div></div></div>`;
    return h;
  }
  function inferHTML() {
    const G = UI.game, snap = G.snap, mode = G.obs.mode;
    G.qList = G.session.questions(); if (!G.qList.some((x) => x.key === G.qKey)) G.qKey = G.qList.length ? G.qList[0].key : null;
    const vc = { unique: '已唯一确定', confident: '高置信', uncertain: '无法唯一确定' }[snap.verdict];
    let h = '';
    if (G.night) h += machineRaceHTML(G);
    h += `<div class="term-card"><h4>检测端读数 <span class="q">仅此两项</span></h4><div class="readout-panel"><div class="ro"><small>整盘金额</small><b>${E.formatAmount(G.obs.amountObs, mode)}</b></div><div class="ro"><small>整盘重量</small><b>${G.obs.weightObs.toFixed(1)}<small>g</small></b></div></div><div class="term-note" style="margin-top:8px">金额：${E.ROUNDING_LABEL[mode]}｜重量似然：${detText(G.spec)}</div></div>`;
    h += `<div class="term-card"><h4>后验摘要 <span class="q">不展示候选组合 · 后厨核对 ${snap.questionCount} / ${G.ctx.maxQuestions}</span></h4><div class="verdict-row"><span class="verdict ${snap.verdict}">${vc}</span><span class="term-note">金额区间过滤 × 重量似然 × 先验</span></div><div class="metric-grid"><div class="metric"><b>${(snap.top1Prob * 100).toFixed(1)}%</b><small>Top-1 概率</small></div><div class="metric"><b>${snap.effectiveCount}</b><small>有效候选数</small></div><div class="metric"><b>${snap.rawCandidates}</b><small>同金额组合</small></div><div class="metric"><b>${snap.entropy.toFixed(2)}</b><small>后验熵 H</small></div></div></div>`;
    // 终端不再展示任何候选组合，也不提供「直接提交」按钮：玩家必须自己从公开菜单勾菜作答。
    h += questionBoxHTML();
    h += guessPadHTML();
    if (G.history.length) { const shown = G.history.slice(-6), base = G.history.length - shown.length; h += `<div class="term-card"><h4>🧾 后厨回执夹 <span class="q">${G.history.length} 张</span></h4><div class="history-list">${shown.map((x, i) => `<div class="hrow"><span class="h-no">${String(base + i + 1).padStart(2, '0')}</span><div class="h-body"><div class="h-q">${esc(x.text)}</div><div class="h-after">候选 <span class="h-flow">${x.before} → <b>${x.after}</b></span></div></div><span class="ans ${x.yes ? 'y' : 'n'}">${x.yes ? '是' : '不是'}</span></div>`).join('')}</div></div>`; }
    if (G.est && !G.est.empty) h += `<div class="mini-est"><b>营养估算（未确认）</b>　六维总分区间 <span class="big">${G.est.score.lo}–${G.est.score.hi}</span>（均值 ${G.est.score.mean.toFixed(1)}）<br>能量区间 ${G.est.kcal.lo}–${G.est.kcal.hi} kcal；由后验前 ${G.est.nCombos} 个组合逐份模拟、取 10%–90% 分位。确认后才显示确定值。</div>`;
    return h;
  }
  function nextButtonHTML(correct) {
    const G = UI.game; const next = nextSpecOf(G.spec);
    if (!correct) return '';
    if (G.spec.kind === 'chapter' && G.night) {
      const N = G.night;
      if (N.sampleIndex + 1 >= N.totalSamples || N.timeLeftMs <= 0) return `<button class="btn primary wide" data-act="show-night">本夜已结束 · 查看本夜评级 →</button>`;
      return `<button class="btn primary wide" data-act="next-sample">继续下一单（第 ${N.sampleIndex + 2} / ${N.totalSamples} 单）→</button>`;
    }
    if (next && isUnlocked(next.kind, next.id)) return `<button class="btn primary wide" data-act="next">继续下一份 · ${esc(next.short || next.title)} →</button>`;
    if (G.spec.kind === 'test' && allTestsCleared()) return `<button class="btn primary wide" data-act="to-map">三项实验完成 · 去总览进入闯关 →</button>`;
    return '';
  }
  function resultTermHTML() {
    const G = UI.game, R = G.result, spec = G.spec;
    if (R.experiment) {
      const fb = R.feedback, rec = fb.recognition, nut = fb.nutrition, vc = D.VERDICT_LABEL[rec.verdict] || rec.verdict;
      let h = `<div class="term-card"><h4>检测端反馈 <span class="q">仅由两个读数推出</span></h4><div class="verdict-row"><span class="verdict ${rec.verdict}">${esc(vc)}</span></div><p class="scene-sub" style="margin-top:9px">读数输入：金额 <b>${esc(fb.input.amountText)}</b> · 重量 <b>${esc(fb.input.weightText)}</b><br>检测端只收到这两个读数 + 公开菜单，<b>不读取你的点单</b>。<br>Top-1 判断：<b>${rec.top1.dishes.map(esc).join(' + ')}</b>（${(rec.top1Prob * 100).toFixed(1)}%）<br>有效候选 <b>${rec.effectiveCount}</b> · 后验熵 <b>${rec.entropy.toFixed(2)}</b> bit${rec.unique ? '' : '<br><span style="opacity:.75">读数不足以唯一确定：以上只是检测端认为最可能的组合。</span>'}</p></div>`;
      if (nut.kind === 'confirmed') h += `<div class="mini-est"><b>营养反馈 · 确定</b>　识别组合：<span class="big">${nut.result.score} 分 · ${nut.result.grade} 级</span><br>后验唯一：读数只容许这一种组合，即过秤餐盘。</div>`;
      else { const e = nut.est; h += `<div class="mini-est"><b>营养反馈 · 估算（未确认）</b>${e && !e.empty ? `　六维总分区间 <span class="big">${e.score.lo}–${e.score.hi}</span>（均值 ${e.score.mean.toFixed(1)}）<br>能量区间 ${e.kcal.lo}–${e.kcal.hi} kcal；由后验前 ${e.nCombos} 个组合模拟、取 10%–90% 分位。` : '　候选为空，无法估算。'}<br>这不是确定值：检测端没有唯一识别出整盘菜。</div>`; }
      h += `<div class="term-note" style="border-top:1px dashed rgba(216,240,217,.14);padding-top:9px">事后核对（不参与检测端推断）：你实际点了 <b>${R.truth.map(esc).join(' + ')}</b>；检测端 Top-1 ${R.correct ? '与你的点单一致 ✓' : '与你的点单不一致 ✗'}。${nut.kind === 'estimate' ? '实际点单的确定营养分析可单独查看。' : ''}</div>`;
      h += `<div style="display:flex;flex-direction:column;gap:8px"><button class="btn primary wide" data-act="open-result">📋 查看检测端反馈</button>${nut.kind === 'estimate' ? '<button class="btn sm wide" data-act="open-truth">🧾 查看我实际点单的营养分析</button>' : ''}${nextButtonHTML(true)}<div style="display:flex;gap:8px"><button class="btn sm green" style="flex:1" data-act="retry">再点一单</button><button class="btn sm" style="flex:1" data-act="to-map">返回总览</button></div></div>`;
      return h;
    }
    if (spec.kind === 'chapter' && G.night) {
      const NG = G.night, label = R.machineWin ? '⏱ T-06 抢先锁定 · 本单失守' : R.correct ? '✓ 本单命中 · 人类得分' : '✗ 本单误判 · 不得分';
      let h = `<div class="term-card"><h4>本单竞速结果 <span class="q">第 ${NG.sampleIndex + 1} / ${NG.totalSamples} 单</span></h4><div class="verdict-row"><span class="verdict ${R.correct ? 'confident' : 'uncertain'}">${label}</span></div>`;
      if (R.machineWin) h += `<p class="scene-sub" style="margin-top:9px">你还没来得及提交，T-06 就按它自己的判断锁定了这一单。<br>后厨封盘盲样：<b>${R.truth.map(esc).join(' + ')}</b></p>`;
      else h += `<p class="scene-sub" style="margin-top:9px">你的提交：<b>${R.guess.map(esc).join(' + ')}</b><br>后厨封盘盲样：<b>${R.truth.map(esc).join(' + ')}</b></p><p class="scene-sub" style="margin-top:6px">共请后厨核对 <b>${R.questions}</b> 次；当前夜评：人类 <b>${NG.humanCorrect}</b> 单 · T-06 <b>${NG.machineCorrect}</b> 单。</p>`;
      h += `</div>`;
      if (R.correct) { const st = R.stars || 1, why = st === 3 ? '完全推演 · 后验唯一时自己勾选提交' : st === 2 ? '高置信命中 · 提交时 Top-1 已 ≥80%' : '后验命中 · 在不确定时抢在机器前从菜单里勾出了盲样'; h += `<div class="star-award"><span class="star-icos">${starHTML(st, 3)}</span><div><b>本单获得 ${st} / 3 星</b><small>${why}。本夜取最高星章计入总览。</small></div></div>`; }
      h += `<div class="mini-est"><b>确定营养分析已生成</b><br>本单盲样：<span class="big">${R.confirmed.score} 分 · ${R.confirmed.grade} 级</span><br>查看六维细项、缺口与营养师建议。</div>`;
      h += `<div style="display:flex;flex-direction:column;gap:8px"><button class="btn primary wide" data-act="open-result">📋 查看本单营养报告</button>${nextButtonHTML(true)}<button class="btn sm" data-act="to-map">返回总览</button></div>`;
      return h;
    }
    let h = `<div class="term-card"><h4>复核结果</h4></div>`;
    return h;
  }
  function terminalHTML() {
    const G = UI.game, spec = G.spec, night = spec.kind === 'chapter';
    const steps = night ? ['备菜', '上秤', '推断', '结果'] : ['点单', '上秤', '结果'];
    const idx = night ? { prep: 0, weigh: 1, infer: 2, result: 3 }[G.stage] : { order: 0, weigh: 1, result: 2 }[G.stage];
    const head = `<div class="term-head"><div class="term-title"><span class="led"></span> 检测终端 T-06${night ? ' · 对抗模式' : ' · 识别模式'}</div><div class="th-actions"><button class="tbtn" data-act="to-map">总览</button><button class="tbtn" data-act="open-settings">设置</button></div></div>`;
    let sub = '';
    if (night) sub = `复核任务：${esc(spec.task)}<div class="term-note">读数：${E.ROUNDING_LABEL[SAVE.settings.roundingMode]}｜${detText(spec)}｜种子 ${esc(SAVE.settings.seed)}</div>`;
    else sub = `${esc(spec.desc)}<div class="term-note">读数：${E.ROUNDING_LABEL[SAVE.settings.roundingMode]}｜${detText(spec)}｜菜池 ${G.ctx.pool.length} 道 · ${fmtCounts(G.ctx.allowedCounts)}</div>`;
    let body = `<div class="steps">${steps.map((s, i) => `<div class="step ${i === idx ? 'on' : i < idx ? 'done' : ''}">${i + 1} ${s}</div>`).join('')}</div>`;
    if (night && G.night) body += `<div class="duel-strip"><span>第 <b>${G.night.sampleIndex + 1}</b> / ${G.night.totalSamples} 单</span><span>剩余 <b data-clock class="${G.night.timeLeftMs <= 15000 ? 'urgent' : ''}">${formatClock(G.night.timeLeftMs)}</b></span><span>人类 <b>${G.night.humanCorrect}</b> · T-06 <b>${G.night.machineCorrect}</b></span></div>`;
    body += `<div><div class="scene-title">${esc(spec.title)}${night && G.night ? ` <span class="title-sub">· 第 ${G.night.sampleIndex + 1}/${G.night.totalSamples} 单</span>` : ''}</div><div class="scene-sub">${sub}</div></div>`;
    if (G.stage === 'prep') body += prepHTML(); else if (G.stage === 'order') body += orderHTML(); else if (G.stage === 'weigh') body += weighHTML(); else if (G.stage === 'infer') body += inferHTML(); else body += resultTermHTML();
    if (night && G.stage !== 'result') body += `<div class="term-note" style="opacity:.62;border-top:1px dashed rgba(216,240,217,.14);padding-top:9px">🔖 ${esc(spec.clue)}</div>`;
    return `<aside class="terminal">${head}<div class="term-body">${body}</div></aside>`;
  }
  function renderGame() {
    const G = UI.game; if (!G) return '';
    return `<section class="screen active" id="screen-game"><div class="game-grid ${G.spec.kind === 'chapter' ? 'night' : ''}">${gameSceneHTML()}${terminalHTML()}</div></section>`;
  }

  /* ================= 营养分析卡 ================= */
  function dimClass(s) { return s >= 85 ? '' : s >= 60 ? 'mid' : 'low'; }
  function nutriConfirmedBody(res, truthNames) {
    const meal = res.mealLabel, ratio = Math.round(res.ratio * 100);
    let h = `<div class="nutri-top"><div class="score-ring" style="--p:${Math.max(0, Math.min(100, res.score))};--c:${res.score >= 85 ? '#2f6d54' : res.score >= 70 ? '#5b8a3f' : res.score >= 60 ? '#c38a2c' : '#b04a2e'}"><div><b>${res.score}</b><small>营养总分 / 100</small></div></div>
      <div class="nutri-head"><span class="grade-badge g-${res.grade}">等级 ${res.grade} · ${res.score >= 85 ? '均衡' : res.score >= 70 ? '尚可' : res.score >= 60 ? '需留意' : '明显失衡'}</span><h3>${esc(meal)} · 确定营养分析</h3><div class="dish-chips">${truthNames.map((n) => `<span class="dish-chip truth">${plateSVG(DATA.dishes[n], 26)}${esc(n)}<small>¥${(DATA.dishes[n].priceCents / 100).toFixed(1)}</small></span>`).join('')}</div></div></div>`;
    h += `<div class="dims">`;
    for (const d of res.dims) {
      let dnote = `${d.text} · ${d.note}`;
      if (d.key === 'vm' && d.subs) dnote += `｜${d.subs.map((s) => `${s.label} ${Math.round(s.actual)}/${Math.round(s.target)}${s.unit}`).join('，')}`;
      h += `<div class="dim-row"><div class="dl">${d.label}<small>权重 ${Math.round(d.weight * 100)}%</small></div><div class="bar"><i class="${dimClass(d.score)}" style="width:${Math.max(2, Math.min(100, d.score)).toFixed(1)}%"></i></div><div class="dv">${Math.round(d.score)} 分</div><div class="dnote">${esc(dnote)}</div></div>`;
    }
    h += `</div>`;
    const gaps = (res.gaps || []).filter((g) => g.dim !== 'none').slice(0, 6);
    h += `<div class="nutri-sec"><h4>主要缺口（按相对影响排序）</h4><div class="gap-chips">${gaps.length ? gaps.map((g) => `<span class="gap-chip">${esc(g.gapText)}</span>`).join('') : '<span class="gap-chip ok">六维均在适宜范围</span>'}</div></div>`;
    h += `<div class="nutri-sec"><h4>营养师建议</h4><ul class="advice-list">${(res.advice || []).map((a) => `<li>${esc(a)}</li>`).join('')}</ul></div>`;
    h += `<p class="fine">评分规则：能量 25% · 蛋白质 25% · 脂肪供能比 15% · 碳水供能比 10% · 膳食纤维 10% · 维生素·矿物质 15%。目标量 = 14–17 岁${esc(res.profile.label.split('·').pop().trim())}全日参考摄入量 × ${esc(meal)}占比 ${ratio}%；营养数据按 web/data/nutrition.json 每份含量累加，评分规则复刻 docs/营养评分规则.md。</p>`;
    return h;
  }
  function fmtDimVal(d) { const v = d.value || d; if (d.key === 'energy') return `${Math.round(v.mean)} kcal`; if (d.key === 'protein' || d.key === 'fiber') return `${v.mean.toFixed(1)} g`; if (d.key === 'fat' || d.key === 'carb') return `${v.mean.toFixed(1)}%`; if (d.key === 'vm') return `${(v.mean * 100).toFixed(0)}%`; return ''; }
  function nutriEstimateBody(est) {
    if (est.empty) return `<p class="fine">${esc(est.advice[0])}</p>`;
    let h = `<div class="est-banner"><b>尚未确认点单 —— 以下是估算区间，不是确定值。</b><br>把后验中概率最高的 ${est.nCombos} 个候选组合（覆盖 ${(est.coveredMass * 100).toFixed(1)}% 的后验质量）逐一当作真值做六维评分，再取加权均值与 10%–90% 分位区间。</div>`;
    h += `<div class="range-grid"><div class="range-card"><small>六维总分 · 10%–90% 区间</small><div class="range-num">${est.score.lo} – ${est.score.hi}</div><div class="rsub">均值 ${est.score.mean.toFixed(1)} 分（约 ${est.score.grade} 级）；区间越宽，说明点单越不确定。</div></div><div class="range-card"><small>能量 · 10%–90% 区间</small><div class="range-num">${est.kcal.lo} – ${est.kcal.hi}</div><div class="rsub">单位 kcal；加权均值 ${Math.round(est.kcal.mean)} kcal。</div></div></div>`;
    h += `<div class="est-dims">`;
    for (const d of est.dims) {
      const lo = Math.max(0, Math.min(100, d.score.lo)), hi = Math.max(0, Math.min(100, d.score.hi)), mean = Math.max(0, Math.min(100, d.score.mean));
      h += `<div class="est-dim"><div class="el"><b>${d.label}</b><small>均值 ${fmtDimVal(d)}</small></div><div class="range-bar" title="分数 10%–90% 区间"><span class="band" style="left:${lo.toFixed(1)}%;width:${Math.max(1.5, hi - lo).toFixed(1)}%"></span><span class="mean" style="left:${mean.toFixed(1)}%"></span></div><div class="em">${Math.round(d.score.mean)} 分<br><small>[${Math.round(d.score.lo)}–${Math.round(d.score.hi)}]</small></div></div>`;
    }
    h += `</div>`;
    const gaps = (est.gaps || []).filter((g) => g.dim !== 'none').slice(0, 5);
    h += `<div class="nutri-sec"><h4>按候选均值看，可能存在的缺口</h4><div class="gap-chips">${gaps.length ? gaps.map((g) => `<span class="gap-chip">${esc(g.gapText)}</span>`).join('') : '<span class="gap-chip ok">均值结构较均衡</span>'}</div></div>`;
    h += `<div class="nutri-sec"><h4>给不确定点单的建议（按均值，可能与你实际那份不同）</h4><ul class="advice-list">${est.advice.map((a) => `<li>${esc(a)}</li>`).join('')}</ul></div>`;
    return h;
  }

  /* ================= 弹层：结果 / 结局 / 教程 / 设置 ================= */
  function resultModalHTML() {
    const G = UI.game, R = G.result, spec = G.spec; const next = nextSpecOf(spec); const showNext = (R.experiment || R.correct) && next && isUnlocked(next.kind, next.id);
    let h = `<div class="modal"><button class="modal-close" data-act="result-close" aria-label="关闭">×</button>`;
    if (R.experiment) {
      const fb = R.feedback, rec = fb.recognition, nut = fb.nutrition;
      h += `<h3 class="m-title">${rec.unique ? '✅ 检测端识别完成 · 反馈已生成' : '🔎 检测端已反馈 · 无法唯一确定'}</h3><p class="m-sub">「${esc(spec.title)}」已上秤。送进检测端的只有两个读数：<b>${esc(fb.input.amountText)}</b> 与 <b>${esc(fb.input.weightText)}</b>，加上公开菜单。以下是检测端独立给出的反馈。</p>`;
      h += `<div class="machine-box"><h4>检测端识别反馈 · 未使用你的点单</h4><div class="verdict-row"><span class="verdict ${rec.verdict}">${esc(D.VERDICT_LABEL[rec.verdict] || rec.verdict)}</span><span class="fine">Top-1 概率 ${(rec.top1Prob * 100).toFixed(1)}% · 有效候选 ${rec.effectiveCount} · 后验熵 ${rec.entropy.toFixed(2)} bit</span></div><p class="scene-sub" style="margin:8px 0 4px;color:var(--ink2)">读数只允许检测端给出以下判断；${rec.unique ? '后验只剩唯一组合，因此这一组合就是过秤的餐盘。' : '读数不足以唯一确定，它只给出最可能组合与营养估算区间——这不是确定值，也不一定等于你的点单。'}</p>`;
      for (const c of rec.top5) h += `<div class="cand-mini"><span>${c.rank}. <b>${c.dishes.map(esc).join(' + ')}</b> <small style="opacity:.65">${c.count} 份 · ¥${(c.priceCents / 100).toFixed(1)} · ${c.weight} g</small></span><b>${(c.prob * 100).toFixed(1)}%</b></div>`;
      h += `</div>`;
      if (nut.kind === 'confirmed') h += `<div class="nutri">${nutriConfirmedBody(nut.result, rec.top1.dishes)}</div>`;
      else h += `<div class="nutri-feedback"><h4 class="nf-title">检测端营养反馈 · 估算（未确认）</h4><div class="nutri">${nutriEstimateBody(nut.est)}</div></div>`;
      h += `<div class="postcheck"><b>事后核对 · 仅给你看（不属于检测端反馈）</b><br>你实际点了：<b>${R.truth.map(esc).join(' + ')}</b>。检测端 Top-1 ${R.correct ? '与你的点单一致 ✓' : '与你的点单不一致 ✗'}。${nut.kind === 'estimate' ? '它没有看到你的点单，所以只能给出上面的最可能组合与估算区间；你实际那一餐的确定营养分析由核对层单独计算。' : ''}</div>`;
      h += `<div class="m-actions">`;
      if (nut.kind === 'estimate') h += `<button class="btn" data-act="open-truth">查看我实际点单的营养分析</button>`;
      if (showNext) h += `<button class="btn" data-act="to-map">返回总览</button><button class="btn primary" data-act="next">继续下一项 →</button>`;
      else h += `<button class="btn" data-act="retry">再点一单</button><button class="btn primary" data-act="to-map">返回值班总览</button>`;
      h += `</div></div>`; return h;
    }
    if (spec.kind === 'chapter' && G.night) {
      const NG = G.night, idx = NG.sampleIndex, unfinished = !NG.finished && NG.timeLeftMs > 0 && idx + 1 < NG.totalSamples;
      const whySt = R.stars === 3 ? '完全推演：后验唯一后自己从菜单勾出答案再提交，把答案锁死。' : R.stars === 2 ? '高置信命中：提交时 Top-1 概率已 ≥80%。' : '后验命中：在还不确定时，抢在机器前从菜单里勾出了盲样并提交。';
      if (R.machineWin) {
        h += `<h3 class="m-title">⏱ T-06 抢先锁定 · 本单失守</h3><p class="m-sub">第 ${idx + 1} / ${NG.totalSamples} 单还没等你提交，T-06 的倒计时先归零并按它自己的判断锁定了这一单。后厨封盘记录：<b>${R.truth.map(esc).join(' + ')}</b>。下面是这份盲样的<b>确定营养分析</b>。</p>`;
      } else if (R.correct) {
        h += `<h3 class="m-title">✅ 本单命中 · 抢在 T-06 前面</h3><p class="m-sub">第 ${idx + 1} / ${NG.totalSamples} 单：你在 <b>${R.questions}</b> 次后厨核对后提交了「${R.guess.map(esc).join(' + ')}」，后厨记录是「${R.truth.map(esc).join(' + ')}」。下面是这一份的<b>确定营养分析</b>。</p>`;
      } else {
        h += `<h3 class="m-title">🔎 本单误判 · 不得分</h3><p class="m-sub">第 ${idx + 1} / ${NG.totalSamples} 单：你提交的是「${R.guess.map(esc).join(' + ')}」，后厨记录是「${R.truth.map(esc).join(' + ')}」。本单作废，但夜还长——下面是实际盲样的<b>确定营养分析</b>。</p>`;
      }
      if (R.correct) h += `<div class="star-award"><span class="star-icos">${starHTML(R.stars || 1, 3)}</span><div><b>本单获得 ${R.stars || 1} / 3 星</b><small>${whySt} 本夜取最高星章计入总览。</small></div></div>`;
      h += `<p class="fine" style="opacity:.78;margin-top:-4px">本次复核对象是后厨封出的盲样「${R.truth.map(esc).join(' + ')}」；营养分析只针对这份盲样。</p><div class="nutri">${R.correct ? `<p class="fine" style="opacity:.72">复核编号 0007-${esc(spec.day)}-${String(idx + 1).padStart(2, '0')} · 复核人 07 · 复核方式：双读数共猜 · 手动勾选作答 · 后厨回执 · 限时对抗</p>` : ''}${nutriConfirmedBody(R.confirmed, R.truth)}</div>`;
      h += `<div class="m-actions">`;
      if (NG.finished) h += `<button class="btn" data-act="to-map">返回总览</button><button class="btn primary" data-act="show-night">查看本夜评级 →</button>`;
      else if (unfinished) h += `<button class="btn" data-act="to-map">返回总览</button><button class="btn primary" data-act="result-close">继续下一单（第 ${idx + 2} 单）→</button>`;
      else h += `<button class="btn" data-act="to-map">返回总览</button><button class="btn primary" data-act="finish-night">${NG.timeLeftMs <= 0 ? '时间到' : '本夜已结束'} · 查看本夜评级 →</button>`;
      h += `</div></div>`; return h;
    }
    if (R.correct) h += `<h3 class="m-title">✅ 复核一致 · 通过</h3><p class="m-sub">「${esc(spec.title)}」已归档。你在 <b>${R.questions}</b> 次后厨核对后提交了「${R.guess.map(esc).join(' + ')}」。下面是这一份的<b>确定营养分析</b>。</p>`;
    else h += `<h3 class="m-title">🔎 复核不符 · 未通过</h3><p class="m-sub">你提交的是：<b>${R.guess.map(esc).join(' + ')}</b>；后厨记录是：<b>${R.truth.map(esc).join(' + ')}</b>。下面是实际那一份的<b>确定营养分析</b>——先看看差在哪里，再换一份样本重试。</p>`;
    if (R.correct) { const st = R.stars || 1, why = st === 3 ? '完全推演：后验唯一后再提交，把答案锁死。' : st === 2 ? '高置信命中：提交时 Top-1 概率已 ≥80%。' : '后验命中：在还不确定时，凭判断从菜单里勾出了盲样。下次等后验更确定再交，能拿更多星。'; h += `<div class="star-award"><span class="star-icos">${starHTML(st, 3)}</span><div><b>本章获得 ${st} / 3 星</b><small>${why}</small></div></div>`; }
    h += `<p class="fine" style="opacity:.78;margin-top:-4px">本次复核对象是后厨封出的盲样「${R.truth.map(esc).join(' + ')}」；下面的营养分析只针对这份盲样。</p>`;
    h += `<div class="nutri">${R.correct ? `<p class="fine" style="opacity:.72">复核编号 0007-${esc(spec.day)} · 复核人 07 · 复核方式：双读数共猜 · 后厨回执</p>` : ''}${nutriConfirmedBody(R.confirmed, R.truth)}</div>`;
    h += `<div class="m-actions">`;
    if (R.newlyEnding) h += `<button class="btn primary" data-act="result-close">合上记录本 →</button>`;
    else if (showNext) h += `<button class="btn" data-act="to-map">返回总览</button><button class="btn primary" data-act="next">继续下一份 →</button>`;
    else if (R.correct) h += `<button class="btn" data-act="retry">再复核一次</button><button class="btn primary" data-act="to-map">返回值班总览</button>`;
    else h += `<button class="btn" data-act="to-map">返回总览</button><button class="btn primary" data-act="retry">换一份样本重试</button>`;
    h += `</div></div>`; return h;
  }
  function truthModalHTML() {
    const G = UI.game, R = G && G.result; if (!R || !R.experiment) return '';
    return `<div class="modal"><button class="modal-close" data-act="result-close" aria-label="关闭">×</button><h3 class="m-title">🧾 事后核对 · 你实际点单的营养分析</h3><p class="m-sub">这份确定营养分析来自你实际点的「${R.truth.map(esc).join(' + ')}」，由核对层计算；<b>不是检测端从读数里识别出的反馈</b>（检测端只收到金额与重量两个读数）。</p><div class="nutri">${nutriConfirmedBody(R.confirmed, R.truth)}</div><div class="m-actions"><button class="btn" data-act="open-result">← 返回检测端反馈</button><button class="btn primary" data-act="result-close">关闭</button></div></div>`;
  }
  function nightReportHTML() {
    const G = UI.game, N = G && G.night, ev = N && N.result; if (!G || !N || !N.finished || !ev) return '';
    const spec = G.spec, ov = DU.overallRating(SAVE.chapters), gi = DU.GRADE_INFO[ev.grade];
    const nextSpec = nextSpecOf(spec);
    const rows = N.outcomes.map((o, i) => {
      let label = '超时未核', cls = 'timeout';
      if (o === 'human') { label = '人类命中'; cls = 'human'; }
      else if (o === 'human_wrong') { label = '人类误判'; cls = 'wrong'; }
      else if (o === 'machine') { label = 'T-06 锁定'; cls = 'machine'; }
      const truth = o === 'timeout' ? '' : E.comboInfo(G.prep, truthIndexFor(spec.id, G.prep, i)).dishes.map(esc).join(' + ');
      return `<div class="nr-row"><span class="nr-idx">第 ${i + 1} 单</span><span class="nr-badge ${cls}">${label}</span><span class="nr-truth">${truth || '封样未启，未留下判定'}</span></div>`;
    }).join('');
    const usedSec = (N.activeMs / 1000).toFixed(1);
    let h = `<div class="modal night-report"><div class="nr-kicker">${esc(spec.day)}夜结算 · 终端自动归档${N.endReason === 'timeout' ? ' · 时限已耗尽' : ''}</div>
      <div class="nr-head"><div class="nr-grade ng-${ev.grade}"><b>${ev.grade}</b><small>${Math.round(ev.points)} / 10 分</small></div><div><h3 class="m-title" style="margin:0">本夜评级 · ${esc(ev.label)}</h3><p class="m-sub" style="margin:6px 0 0">${esc(ev.desc)}</p></div></div>
      <div class="nr-stats"><div><b>${N.humanCorrect}<small> / ${N.totalSamples}</small></b><span>人类正确</span></div><div><b>${N.machineCorrect}<small> / ${N.totalSamples}</small></b><span>T-06 正确</span></div><div><b>${N.humanWrong}</b><span>人类误判</span></div><div><b>${N.machineWrong}</b><span>T-06 误判退出</span></div><div><b>${usedSec}s</b><span>本夜用时</span></div><div><b>${formatClock(N.timeLeftMs)}</b><span>剩余限时</span></div><div><b>${N.anomalies.length}</b><span>异象触发</span></div><div><b>${N.rule.machineLabel.split(' · ')[0]}</b><span>本夜对手</span></div></div>
      <div class="nr-rows"><h4>逐单复盘</h4>${rows}</div>`;
    if (N.anomalies.length) h += `<div class="nr-anomalies"><b>☠ 本夜异象记录</b>${N.anomalies.map((a) => `<div><span>${formatClock(a.atSec * 1000).replace('00:', '')} · ${a.penaltySec ? `-${a.penaltySec}s` : '无罚时'}</span>${esc(a.text)}</div>`).join('')}</div>`;
    h += `<div class="nr-overall"><b>五夜总评：${esc(ov.grade)} · ${esc(ov.label)}</b><span>${ov.grades.map((g, i) => `第${i + 1}夜 <em class="ng-${g.grade || 'x'}">${g.grade || '—'}</em>`).join(' ')}</span><span>累计 ${ov.points} / 50 分 · 已过线 ${ov.passedNights} / 5 夜</span>${ev.grade === 'S' ? '<small>S 级要求：零误判，且正确单数严格超过 T-06。前一夜的对手，下一夜会更强。</small>' : `<small>C 级不扣后续解锁；想拿更高评级可重赛本夜（取最高评级）。</small>`}</div>`;
    h += `<div class="m-actions">`;
    if (ev.grade !== 'S') h += `<button class="btn" data-act="retry">重赛本夜（换种子）</button>`;
    if (ov.allFinished) h += `<button class="btn" data-act="to-map">返回总览</button><button class="btn primary" data-act="open-ending">查看五夜总评与结局 →</button>`;
    else if (nextSpec) h += `<button class="btn" data-act="to-map">返回总览</button><button class="btn primary" data-act="next">继续下一夜 · ${esc(nextSpec.title)} →</button>`;
    else h += `<button class="btn primary" data-act="to-map">返回总览</button>`;
    h += `</div></div>`; return h;
  }
  function endingHTML() {
    const ov = DU.overallRating(SAVE.chapters), E = ov.key ? DU.ENDINGS[ov.key] : null;
    if (!E) {
      return `<div class="modal narrow"><button class="modal-close" data-act="close-overlay" aria-label="关闭">×</button><h3 class="m-title">交班记录尚未生成</h3><p class="m-sub">五夜全部结算后，终端才会打印总评与结局。当前已结算 ${ov.finishedCount} / 5 夜。</p><div class="m-actions"><button class="btn primary" data-act="close-overlay">返回总览</button></div></div>`;
    }
    return `<div class="modal ending-modal"><div class="ending tone-${ov.key}">
      <div class="e-kicker">${esc(E.kicker)} · 五夜总评 ${esc(E.grade)}</div><h2>${esc(E.title)}</h2>
      <div class="e-grades">${ov.grades.map((g, i) => `<span class="eg-item"><small>${['周一', '周二', '周三', '周四', '周五'][i]}</small><b class="ng-${g.grade || 'x'}">${g.grade || '—'}</b></span>`).join('')}<span class="eg-total"><small>总评</small><b>${ov.points} / 50</b></span></div>
      ${E.paragraphs.map((p, i) => `<p class="${i === 1 || i === E.paragraphs.length - 1 ? 'hi' : ''}">${esc(p)}</p>`).join('')}
      <p class="small">${esc(E.small)}</p>
      <p class="small" style="opacity:.65">${ov.key === 'perfect' ? '完美结局达成率：五夜全部 S。你做到了几乎不可能的事。' : '提示：五夜全部取得 S 评级（零误判且每夜正确单数严格超过 T-06），才会出现隐藏的完美结局「金标准」。'}</p>
      <div class="m-actions" style="justify-content:flex-start"><button class="btn primary" data-act="ending-close">合上记录本 · 返回总览</button></div>
    </div></div>`;
  }
  function tutorialHTML() {
    const i = Math.max(0, Math.min(TUTORIAL.length - 1, UI.tutPage || 0)), pg = TUTORIAL[i], last = i === TUTORIAL.length - 1;
    return `<div class="modal narrow"><button class="modal-close" data-act="tut-close" aria-label="关闭">×</button><h3 class="m-title">值班须知</h3><p class="m-sub">给 07 号见习测试员的上岗教程 · 共 ${TUTORIAL.length} 页 · 之后可在总览右上角重看</p>
      <div class="tut-hero"><div class="tut-art" style="font-size:46px">${pg.art}</div><div><b>${pg.title}</b><p>${pg.lead}</p></div></div>
      <div class="tut-body">${pg.body}</div>
      <div class="tut-dots">${TUTORIAL.map((_, k) => `<i class="${k === i ? 'on' : ''}"></i>`).join('')}</div>
      <div class="tut-nav"><button class="btn sm" data-act="tut-prev" ${i === 0 ? 'disabled' : ''}>← 上一页</button><span class="fine">${i + 1} / ${TUTORIAL.length}</span>${last ? `<button class="btn primary" data-act="tut-done">我明白了，开始值班 →</button>` : `<button class="btn primary" data-act="tut-next">下一页 →</button>`}</div></div>`;
  }
  function settingsHTML() {
    const s = SAVE.settings;
    return `<div class="modal narrow"><button class="modal-close" data-act="close-overlay" aria-label="关闭">×</button><h3 class="m-title">检测设置</h3><p class="m-sub">这些参数决定读数与评分口径。固定种子时，同一关的后厨盲样（闯关）与重量噪声可复现；改动会在下一次上秤时生效。实验与闯关周一的重量读数为 ±10g 硬区间，闯关周二至周五使用各章固定 σ。</p>
      <div class="set-grid">
        <div class="set-row"><div class="sl"><b>营养参考人群</b><small>决定单餐目标量与六维评分（14–17 岁，早 25% / 午 35% / 晚 35%）。切换后当前营养报告与估算立即按新人群重算。</small></div><div class="set-ctrl"><div class="seg"><button data-act="set-profile" data-v="male" class="${s.profile === 'male' ? 'on' : ''}">男</button><button data-act="set-profile" data-v="female" class="${s.profile === 'female' ? 'on' : ''}">女</button></div></div></div>
        <div class="set-row"><div class="sl"><b>金额读数取整规则</b><small>默认精确到 0.1 元：标价合计 ¥7.5 就读作 ¥7.5。也可改为到元取整（四舍五入/向下/向上），例如四舍五入到元时 ¥7.5 读作 ¥8。检测端只收到按此规则称出的金额读数。</small></div><div class="set-ctrl"><select data-setting="roundingMode">${E.ROUNDING_MODES.map((m) => `<option value="${m}" ${s.roundingMode === m ? 'selected' : ''}>${E.ROUNDING_LABEL[m]}</option>`).join('')}</select></div></div>
        <div class="set-row"><div class="sl"><b>随机种子</b><small>同一个种子 + 同一关 = 同一份后厨盲样（闯关）与同一个重量噪声。点「换一份样本再试」会自动把种子 +1。</small></div><div class="set-ctrl"><input type="number" value="${esc(s.seed)}" data-setting="seed" aria-label="随机种子"><button class="tbtn" style="background:rgba(47,93,80,.12);border-color:rgba(47,93,80,.3);color:var(--green3)" data-act="dice-seed">🎲 换种子</button></div></div>
        <div class="set-row"><div class="sl"><b>操作音效</b><small>点菜、上秤、递核对单、收后厨回执、提交与开营养报告时有合成提示音（纯 WebAudio 合成，没有外部音频文件）。不影响读数、反馈或评分，随时可开关。</small></div><div class="set-ctrl"><button class="btn sm ${s.sound !== false ? 'primary' : ''}" data-act="toggle-sound">${sfxIcon()} ${s.sound !== false ? '音效：开' : '音效：关'}</button></div></div>
      </div>
      <p class="fine" style="margin-top:12px">说明：三项实验与闯关周一使用 ±10g 硬区间；闯关周二至周五使用各章固定的高斯噪声 σ（5 / 8 / 5 / 3g），只影响检测端读数与推断似然。对抗闯关每单开局先在无限时的「备菜」里看完整菜单；机器强度（延迟起步 30/26/22/18/15 秒、倒计时与准确率）、本夜限时、异象干扰与后厨核对次数均按夜固定。进度只保存在本机浏览器；本游戏为纯前端单机游戏，不记录也不向任何服务器发送游玩数据。</p>
      <div class="m-actions"><button class="btn" data-act="reset-save" style="background:rgba(176,74,46,.12);color:#8a3520">清空值班记录</button><button class="btn primary" data-act="close-overlay">完成</button></div></div>`;
  }
  function overlayHTML() {
    const o = UI.overlay; if (!o) return ''; let inner = '';
    if (o.type === 'tutorial') inner = tutorialHTML(); else if (o.type === 'settings') inner = settingsHTML(); else if (o.type === 'result') inner = resultModalHTML(); else if (o.type === 'ending') inner = endingHTML(); else if (o.type === 'truth') inner = truthModalHTML(); else if (o.type === 'night') inner = nightReportHTML();
    return inner ? `<div class="overlay" id="overlay">${inner}</div>` : '';
  }
  function render(resetScroll) {
    const prev = $('.term-body'); const prevTop = prev ? prev.scrollTop : 0;
    let html = '';
    if (UI.screen === 'boot') html = renderBoot(); else if (UI.screen === 'map') html = renderMap(); else if (UI.screen === 'game') html = renderGame();
    html += overlayHTML();
    app.innerHTML = html + '<div id="toast" class="toast"></div>';
    if (UI.screen === 'game' && !resetScroll) { const nb = $('.term-body'); if (nb) nb.scrollTop = prevTop; }
  }

  /* ================= 事件分发 ================= */
  function onClick(e) {
    const el = e.target.closest('[data-act]'); if (!el || el.disabled) return; const act = el.dataset.act; const G = UI.game;
    if (['toggle-alt', 'open-result', 'open-truth', 'open-settings', 'result-close', 'close-overlay', 'show-night', 'finish-night', 'next-sample'].includes(act)) playSfx('tick');
    switch (act) {
      case 'begin':
        if (!SAVE.tutorialSeen) { UI.tutPage = 0; UI.tutAfter = 'map'; UI.overlay = { type: 'tutorial' }; render(true); }
        else goMap();
        break;
      case 'open-tutorial':
        UI.tutPage = 0; UI.tutAfter = null; UI.overlay = { type: 'tutorial' }; render(true); break;
      case 'tut-prev': UI.tutPage = Math.max(0, (UI.tutPage || 0) - 1); render(true); break;
      case 'tut-next': UI.tutPage = Math.min(TUTORIAL.length - 1, (UI.tutPage || 0) + 1); render(true); break;
      case 'tut-close': UI.overlay = null; UI.tutAfter = null; render(true); break;
      case 'tut-done': {
        SAVE.tutorialSeen = true; persist(); const after = UI.tutAfter; UI.overlay = null; UI.tutAfter = null;
        if (after === 'map') { UI.screen = 'map'; UI.game = null; render(true); window.scrollTo(0, 0); } else render(true);
        break;
      }
      case 'open-settings': UI.overlay = { type: 'settings' }; render(true); break;
      case 'open-truth': if (G) { UI.overlay = { type: 'truth' }; render(true); } break;
      case 'close-overlay': UI.overlay = null; render(true); break;
      case 'set-profile': {
        SAVE.settings.profile = el.dataset.v === 'female' ? 'female' : 'male'; persist();
        const gg = UI.game;
        if (gg && gg.spec.kind === 'chapter' && gg.stage === 'infer') refreshEstimateOnly();
        if (gg && gg.result) {
          gg.result.confirmed = N.evaluateConfirmed(gg.result.truth.map((n) => DATA.dishes[n]), SAVE.settings.profile, gg.spec.meal);
          if (gg.result.experiment) {
            // 只凭检测台读数重新生成检测端反馈；实际点单的营养分析由核对层单独更新。
            const fbNew = D.detectFromReadings(gg.obs, gg.ctx, SAVE.settings.profile, gg.spec.meal, DATA);
            gg.result.feedback = fbNew;
          }
        }
        render(true); break;
      }
      case 'dice-seed':
        SAVE.settings.seed = Math.floor(Math.random() * 900000) + 100000; persist(); render(true); break;
      case 'reset-save':
        if (window.confirm('确定清空全部值班记录、解锁进度与统计吗？')) { SAVE = FRESH(); persist(); UI.overlay = null; UI.game = null; UI.screen = 'boot'; render(true); window.scrollTo(0, 0); }
        break;
      case 'to-boot': goBoot(); break;
      case 'to-map': goMap(); break;
      case 'start': startGame(el.dataset.id, false); break;
      case 'pick': if (G) pickDish(el.dataset.name); break;
      case 'random-pick': randomPick(); break;
      case 'clear-pick': if (G) { G.selected = []; playSfx('unpick'); render(); } break;
      case 'handoff': handoff(); break;
      case 'weigh': weigh(); break;
      case 'start-weigh':
        if (G && G.spec.kind === 'chapter' && G.night && G.stage === 'prep') { playSfx('handoff'); G.stage = 'weigh'; render(true); window.scrollTo(0, 0); }
        break;
      case 'toggle-alt': if (G) { G.altOpen = !G.altOpen; render(); } break;
      case 'pick-q': if (G) { G.qKey = el.dataset.key; G.altOpen = true; render(); } break;
      case 'ask-kitchen': if (G) askKitchen(el.dataset.key); break;
      case 'toggle-sound': SAVE.settings.sound = !(SAVE.settings.sound !== false); persist(); playSfx('tick'); render(true); toast(SAVE.settings.sound ? '操作音效已开启' : '操作音效已关闭'); break;
      case 'submit-pick': {
        if (!G || G.stage !== 'infer' || G.spec.kind !== 'chapter') break;
        if (!G.selected.length) { toast('还没有勾选任何菜：请在下面菜单里选出你认为的整盘菜'); break; }
        if (!G.ctx.allowedCounts.includes(G.selected.length)) { toast(`本单需要 ${fmtCounts(G.ctx.allowedCounts)}，当前勾了 ${G.selected.length} 道`); break; }
        submitGuess(G.selected.slice());
        break;
      }
      case 'open-result': if (G) { UI.overlay = { type: 'result' }; render(true); } break;
      case 'result-close': closeResult(); break;
      case 'next-sample': if (G && G.night && G.stage === 'result' && !G.night.finished) closeResult(); break;
      case 'finish-night': if (G && G.night) { playSfx('tick'); if (G.night.finished) { UI.overlay = { type: 'night' }; render(true); } else finalizeNight(G, G.night.timeLeftMs <= 0 ? 'timeout' : 'done'); } break;
      case 'show-night': if (G && G.night && G.night.finished) { UI.overlay = { type: 'night' }; render(true); } break;
      case 'retry': if (G) { const id = G.spec.id; UI.overlay = null; startGame(id, true); } break;
      case 'next': { if (G) { const nx = nextSpecOf(G.spec); if (nx && isUnlocked(nx.kind, nx.id)) { UI.overlay = null; startGame(nx.id, false); } else toast('下一关尚未解锁'); } break; }
      case 'open-ending': {
        if (SAVE.endingKey) { if (!SAVE.endingSeen) SAVE.endingSeen = true; persist(); }
        UI.overlay = { type: 'ending' }; render(true); break;
      }
      case 'ending-close': UI.overlay = null; goMap(); break;
      default: break;
    }
  }
  document.addEventListener('click', onClick);
  document.addEventListener('change', (e) => {
    const t = e.target; if (!t || !t.matches || !t.matches('[data-setting]')) return; const key = t.dataset.setting;
    if (key === 'roundingMode') { if (E.ROUNDING_MODES.includes(t.value)) SAVE.settings.roundingMode = t.value; }
    else if (key === 'seed') { SAVE.settings.seed = Math.max(0, Math.round(Number(t.value) || 0)); }
    persist(); render(true);
  });

  /* ================= 启动 ================= */
  render(true);
  // 对抗闯关计时器：只在闯关现场（无弹层、页面可见、称重/推断阶段）推进限时；同时驱动机器抢答、异象与自动结算。
  setInterval(() => { try { nightTick(); } catch (e) { /* 计时器不能因单次渲染异常而中断 */ } }, 120);
  // 只读调试句柄（冒烟测试用）：save 返回存档快照，game 返回当前对局的关键状态快照；均不可写回。
  window.SimCanteen = {
    get save() { return JSON.parse(JSON.stringify(SAVE)); },
    get game() { const g = UI.game; if (!g) return null; return JSON.parse(JSON.stringify({ id: g.spec.id, kind: g.spec.kind, stage: g.stage, truthIdx: g.truthIdx, selected: g.selected, result: g.result, hasSession: !!g.session, hasPost: !!g.post, obs: g.obs, history: g.history, lastReply: g.lastReply, qKey: g.qKey, qList: g.qList ? g.qList.map((x) => ({ key: x.key, text: x.text, eig: x.eig, pYes: x.pYes })) : [], snap: g.snap ? { verdict: g.snap.verdict, top1Prob: g.snap.top1Prob, questionCount: g.snap.questionCount, unique: !!g.snap.unique, effectiveCount: g.snap.effectiveCount } : null, night: g.night ? { ruleId: g.night.rule.id, sampleIndex: g.night.sampleIndex, totalSamples: g.night.totalSamples, timeLeftMs: g.night.timeLeftMs, activeMs: g.night.activeMs, machineDelayMs: g.night.machineDelayMs, machineDelayLeftMs: g.night.machineDelayLeftMs, machineLeftMs: g.night.machineLeftMs, machineSolveMs: g.night.machineSolveMs, machineOut: g.night.machineOut, sampleDone: g.night.sampleDone, humanCorrect: g.night.humanCorrect, machineCorrect: g.night.machineCorrect, humanWrong: g.night.humanWrong, machineWrong: g.night.machineWrong, outcomes: g.night.outcomes, anomalies: g.night.anomalies, finished: g.night.finished, result: g.night.result, timeSec: g.night.rule.timeSec, machineSec: g.night.rule.machineSec, machineDelaySec: g.night.rule.machineDelaySec, machineAcc: g.night.rule.machineAcc, passCount: g.night.rule.passCount, machineLabel: g.night.rule.machineLabel } : null })); },
    get fx() { return { stars: SAVE.stars || {}, sound: SAVE.settings.sound !== false }; },
    startGame, goMap, goBoot,
  };
})();
