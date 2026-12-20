// 无头 Chrome 端到端冒烟测试：真实点击驱动《模拟食堂》全部主流程并截图。
// 用法：node tools/smoke.mjs。仅依赖 Node 22+ 内置 WebSocket/fetch 与本机 Chrome。
// 覆盖（备菜+对抗闯关版）：三项实验「自己点单 → 检测台只送两个读数 → 检测端独立识别并直接反馈」
//              + 页面与全局作用域均无任何开发者反馈/日志/上报代码
//              + 五夜闯关「开局不计时备菜看完整公开菜单 → 盲样上秤 → 手动勾菜提交/后厨回执/机器延迟起步+抢答/异象 → 评级 → 五结局」
//              + 结局/存档迁移 + 设置 + 持久化 + 回归；全程断言不产生任何反馈或上报本地存储。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const SHOTS = path.join(ROOT, 'eval', 'shots');
fs.mkdirSync(SHOTS, { recursive: true });
for (const f of fs.readdirSync(SHOTS)) if (f.endsWith('.png')) fs.rmSync(path.join(SHOTS, f));
const require = createRequire(import.meta.url);
const DATA = require('../data/bundle.js');
const E = require('../sim/engine.js');
const D = require('../sim/detector.js');
// 冒烟脚本使用与游戏相同的公开引擎独立复算，仅作测试；不把任何真值传进检测端。
const PAGE_URL = 'file://' + path.join(ROOT, 'index.html');
const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PORT = 19223;
const SAVE_KEY = 'sim_canteen_save_v1';

if (!fs.existsSync(CHROME)) { console.error('找不到 Chrome：' + CHROME + '（可用 CHROME 环境变量指定）'); process.exit(1); }

/* ---------- 实验关的公开上下文（Node 端独立复算检测端反馈用） ---------- */
const TEST_CTX = {
  t1: { key: 't1', date: '2026-11-23', meal: '午餐', floors: ['一层'], pool: 'tutorial8', allowedCounts: [2] },
  t2: { key: 't2', date: '2026-11-23', meal: '午餐', floors: ['一层'], allowedCounts: [1, 2, 3, 4] },
  t3: { key: 't3', date: '2026-11-23', meal: '午餐', floors: ['一层', '二层', '三层'], pool: DATA.pools.lunch1Nofry.concat(DATA.pools.testExtra), allowedCounts: [1, 2, 3, 4] },
};
const NODE_CTX = {};
function nodeDetect(level, obs) {
  // 只把「两个读数 + 公开菜单上下文」交给检测端，复刻实验里的检测端输入，不传任何点单/真值。
  if (!NODE_CTX[level]) { const s = TEST_CTX[level]; NODE_CTX[level] = E.makeContext(DATA, { key: s.key, date: s.date, meal: s.meal, floors: s.floors, pool: s.pool || null, primaryFrom: `${s.date}|${s.meal}|${s.floors[0]}`, allowedCounts: s.allowedCounts }); }
  const cleanObs = JSON.parse(JSON.stringify(obs));
  return D.detectFromReadings(cleanObs, NODE_CTX[level], 'male', '午餐', DATA);
}

/* ---------- 闯关盲样真值（Node 端按与游戏相同的种子规则独立计算，仅测试脚本知道） ---------- */
const SPECS = {
  ch1: { id: 'ch1', date: '2026-11-23', meal: '午餐', floors: ['一层'], pool: 'tutorial8', allowed: [2], maxQ: 4 },
  ch2: { id: 'ch2', date: '2026-11-24', meal: '早餐', floors: ['一层'], allowed: [1, 2], maxQ: 6 },
  ch3: { id: 'ch3', date: '2026-11-25', meal: '午餐', floors: ['三层'], allowed: [1, 2, 3, 4], maxQ: 8 },
  ch4: { id: 'ch4', date: '2026-11-26', meal: '晚餐', floors: ['一层'], allowed: [1, 2, 3], maxQ: 8 },
  ch5: { id: 'ch5', date: '2026-11-27', meal: '午餐', floors: ['一层'], allowed: [1, 2, 3, 4], maxQ: 10 },
};
function hashStr(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }
function mulberry32(a) { return function () { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
const seedMix = (seed, str) => (hashStr(str) ^ Math.imul(Number(seed) || 1, 2654435761)) >>> 0;
function truthOf(id, seed = 20261220, idx = 0) {
  const s = SPECS[id];
  const ctx = E.makeContext(DATA, { key: s.id, date: s.date, meal: s.meal, floors: s.floors, pool: s.pool || null, primaryFrom: `${s.date}|${s.meal}|${s.floors[0]}`, allowedCounts: s.allowed, maxQuestions: s.maxQ });
  const prep = E.prepare(ctx); const rng = mulberry32(seedMix(seed, idx === 0 ? id + '|truth' : id + '|truth|' + idx)); const ti = Math.floor(rng() * prep.total); const info = E.comboInfo(prep, ti);
  return { names: info.dishes, priceCents: info.priceCents, weight: info.weight, prep, ti, ctx };
}

/* ---------- Chrome / CDP ---------- */
const userDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sim-canteen-chrome-'));
const chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${userDir}`, '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--hide-scrollbars', '--allow-file-access-from-files', '--window-size=1440,900', 'about:blank'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ws, seq = 0; const pending = new Map(); const listeners = new Map(); const errors = [];
function send(method, params = {}) { return new Promise((res, rej) => { const id = ++seq; pending.set(id, { res, rej }); ws.send(JSON.stringify({ id, method, params })); }); }
function waitEvent(method, timeout = 15000) { return new Promise((res, rej) => { const t = setTimeout(() => rej(new Error('事件超时 ' + method)), timeout); const fn = (p) => { clearTimeout(t); res(p); }; if (!listeners.has(method)) listeners.set(method, []); listeners.get(method).push(fn); }); }
async function evalJS(expression) {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error('页面脚本异常: ' + (r.exceptionDetails.exception?.description || JSON.stringify(r.exceptionDetails)).slice(0, 600));
  return r.result.value;
}
async function navigate(url) { const p = waitEvent('Page.loadEventFired'); await send('Page.navigate', { url }); await p; await sleep(120); }
async function click(sel) {
  const r = await evalJS(`(()=>{const el=document.querySelector(${JSON.stringify(sel)}); if(!el) return 'MISSING'; if(el.disabled) return 'DISABLED'; el.click(); return 'OK';})()`);
  if (r !== 'OK') throw new Error(`点击失败 ${sel}: ${r}`);
  await sleep(60);
}
async function viewport(w, h) { await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false }); await sleep(90); }
async function shot(name, w = 1440, h = 900) {
  await viewport(w, h);
  await evalJS(`(()=>{const o=document.querySelector('#overlay'); if(o) o.scrollTop=0; window.scrollTo(0,0); return 1;})()`);
  await sleep(60);
  const { data } = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(SHOTS, name), Buffer.from(data, 'base64'));
  await viewport(1440, 900);
  console.log('  shot', name);
}
function check(cond, msg) { if (!cond) throw new Error('断言失败: ' + msg); }
const ok = (msg) => console.log('✓ ' + msg);
// Chrome 与 Node 的 V8 在 Math.log2 等浮点末位上可能有 1 ULP 差异（如后验熵末位），只对数值做容差比较，其余逐字段严格相等。
function deepClose(a, b, eps = 1e-9) {
  if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) <= eps * Math.max(1, Math.abs(a), Math.abs(b));
  if (Array.isArray(a) || Array.isArray(b)) { if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false; return a.every((x, i) => deepClose(x, b[i], eps)); }
  if (a && b && typeof a === 'object' && typeof b === 'object') { const ka = Object.keys(a), kb = Object.keys(b); if (ka.length !== kb.length) return false; return ka.every((k) => Object.prototype.hasOwnProperty.call(b, k) && deepClose(a[k], b[k], eps)); }
  return a === b;
}

/* ---------- 游戏步骤辅助 ---------- */
async function pickNames(names) {
  for (const n of names) await click(`.dish-card[data-name="${n}"]`);
  const c = await evalJS(`document.querySelectorAll('.dish-card.sel').length`);
  check(c === names.length, `点单选中数 ${c} != ${names.length}`);
}
async function handoffAndWeigh() { await click('[data-act="handoff"]'); await sleep(80); await click('[data-act="weigh"]'); await sleep(200); }
function answerForText(text, truth) {
  if (text.includes('「')) { const m = text.match(/「(.+?)」/); return truth.names.includes(m ? m[1] : ''); }
  const cm = text.match(/一共有\s*(\d+)\s*份菜/); if (cm) return truth.prep.cnt[truth.ti] === Number(cm[1]);
  const map = { '汤粥': 'soup', '米饭': 'rice', '面、粉': 'noodle', '荤菜': 'meat', '素菜': 'veg', '炸烤': 'fried' };
  for (const [k, f] of Object.entries(map)) if (text.includes(k)) return (truth.prep.flags[truth.ti] & E.FLAGS[f]) !== 0;
  throw new Error('无法识别问题：' + text);
}
async function answerLoop(truth, maxSteps) {
  for (let step = 0; step < maxSteps; step++) {
    const s = await evalJS(`(()=>{const v=document.querySelector('.verdict'); const qb=document.querySelector('.question-box'); const card=document.querySelector('.question-box .q-choice'); const cards=[...document.querySelectorAll('.question-box .q-choice')]; const q=card?card.querySelector('.q-choice-q'):null; const btns=[...document.querySelectorAll('.question-box .q-actions button')]; return {verdict:v?v.textContent:'', q:q?q.textContent.replace(/^「|」$/g,''):'', cards:cards.length, hot:!!(card&&card.classList.contains('hot')), keys:cards.map(c=>c.dataset.key), hasAsk:!!document.querySelector('.question-box [data-act="ask-kitchen"]'), hasAlt:!!document.querySelector('.question-box [data-act="toggle-alt"]'), oldAnswer:!!document.querySelector('[data-act="answer"]'), btns:btns.map(b=>b.textContent.trim()), qboxTxt:qb?qb.innerText:''};})()`);
    check(!s.oldAnswer && !s.btns.some((t) => t === '是' || t === '不是'), '闯关不应出现让玩家替盲样作答的「是/不是」按钮：' + JSON.stringify(s.btns));
    if (s.verdict.includes('已唯一确定')) return { verdict: 'unique', asked: step };
    if (!s.hasAsk) { if (s.hasAlt) { await click('.question-box [data-act="toggle-alt"]'); continue; } return { verdict: s.verdict, asked: step, note: s.q }; }
    check(s.cards >= 1 && s.cards <= 3 && s.hot && s.keys.every(Boolean), '后厨核对台应摆出 1~3 张可点击核对单，首张为「信息量最高」：' + JSON.stringify({ cards: s.cards, hot: s.hot, keys: s.keys }));
    check(s.qboxTxt.includes('后厨核对台') && s.qboxTxt.includes('不用你作答') && s.qboxTxt.includes('选哪一问，由你决定') && s.qboxTxt.includes('递给后厨') && s.qboxTxt.includes('信息量'), '后厨核对台应说明「后厨回执、玩家挑题」并展示信息量：' + s.qboxTxt.slice(0, 200));
    const expectYes = answerForText(s.q, truth);
    await click('.question-box .q-choice'); await sleep(120);
    const r = await evalJS(`(()=>{const G=window.SimCanteen.game; const qb=document.querySelector('.question-box .q-receipt'); const ansEl=qb&&qb.querySelector('.qr-ans b'); return {receipt:qb?qb.innerText:'', ans:ansEl?ansEl.textContent:'', stamp:ansEl?getComputedStyle(ansEl).animationName:'', hist:G.history||[], lastReply:G.lastReply||null};})()`);
    const last = r.hist[r.hist.length - 1];
    check(r.receipt.includes('后厨回执') && r.receipt.includes(s.q) && r.ans === (expectYes ? '是' : '不是') && r.stamp.includes('stampIn') && r.lastReply && r.lastReply.yes === expectYes && r.lastReply.text === s.q && last && last.yes === expectYes && last.text === s.q, '点核对单后回执/盖章动效与预期不符：' + JSON.stringify({ q: s.q, expectYes, ans: r.ans, stamp: r.stamp, lastReply: r.lastReply, receipt: r.receipt.slice(0, 160) }));
  }
  return { verdict: 'max-steps', asked: maxSteps };
}
/* 手动作答：终端不展示任何候选组合；测试脚本像玩家一样，从公开菜单里逐道勾出盲样再提交。 */
async function pickSolution(names, label) {
  const ui = await evalJS(`(()=>{const G=window.SimCanteen.game; return {solver:!!document.querySelector('.solver-card'), cards:document.querySelectorAll('.solver-card .pick-card').length, leaks:document.querySelectorAll('.cand, [data-act="submit-cand"], #cand-search, .allcands, .post-board').length, text:document.querySelector('.term-body').innerText};})()`);
  check(ui.solver && ui.cards >= 1 && ui.leaks === 0, label + '：推断页未呈现公开菜单手动作答区，或仍残留旧候选/直接提交入口 ' + JSON.stringify({ cards: ui.cards, leaks: ui.leaks }).slice(0, 260));
  check(!ui.text.includes('最可能的整盘组合') && !ui.text.includes('Top 5') && !ui.text.includes('就是这份') && !ui.text.includes('查找全部候选') && !ui.text.includes('后验 Top'), label + '：终端仍泄露后验候选列表文案');
  for (const n of names) await click(`.solver-card .pick-card[data-name="${n}"]`);
  const selState = await evalJS(`(()=>{const G=window.SimCanteen.game; const b=document.querySelector('.solver-card [data-act="submit-pick"]'); return {sel:G.selected.slice(), on:document.querySelectorAll('.solver-card .pick-card.sel').length, chips:[...document.querySelectorAll('.solver-card .sp-chip')].map(x=>x.dataset.name), info:document.querySelector('.solver-card .sp-info').innerText, disabled:!!b&&b.disabled};})()`);
  check(selState.sel.slice().sort().join('+') === names.slice().sort().join('+') && selState.on === names.length && selState.chips.slice().sort().join('+') === names.slice().sort().join('+') && !selState.disabled && selState.info.includes(`已勾选 ${names.length} 道`) && selState.info.includes('份数符合 ✓'), label + '：从公开菜单勾选后作答状态异常 ' + JSON.stringify(selState).slice(0, 320));
  await click('.solver-card [data-act="submit-pick"]'); await sleep(220);
  const passed = await evalJS(`(()=>{const o=document.querySelector('#overlay'); const t=o&&o.querySelector('.m-title'); return !!document.querySelector('.verdict.confident') && !!o && !!o.querySelector('.star-award') && !!t && t.textContent.includes('本单命中');})()`);
  check(passed, label + '：从公开菜单勾选真值并提交后未显示「本单命中」结果');
}

/* ---------- 实验模式结果读取 / 断言 ---------- */
async function readResult() {
  return await evalJS(`(()=>{const G=window.SimCanteen.game; const o=document.querySelector('#overlay'); const R=G&&G.result; return {stage:G&&G.stage, experiment:R&&R.experiment, correct:R&&R.correct, truth:R&&R.truth, guess:R&&R.guess, ownOrder:R&&R.ownOrder, confirmedScore:R&&R.confirmed&&R.confirmed.score, confirmedGrade:R&&R.confirmed&&R.confirmed.grade, q:R&&R.questions, hasSession:!!(G&&G.hasSession), hasPost:!!(G&&G.hasPost), qbox:!!document.querySelector('.question-box'), steps:document.querySelectorAll('.term-body .steps .step').length, termTitle:(document.querySelector('.term-title')||{}).textContent||'', mTitle:o&&o.querySelector('.m-title')?o.querySelector('.m-title').textContent:'', overlayTxt:o?o.innerText:'', machineTxt:o&&o.querySelector('.machine-box')?o.querySelector('.machine-box').innerText:'', postTxt:o&&o.querySelector('.postcheck')?o.querySelector('.postcheck').innerText:'', nutriTop:!!(o&&o.querySelector('.nutri-top')), estBanner:!!(o&&o.querySelector('.est-banner')), hasOpenTruth:!!(o&&o.querySelector('[data-act="open-truth"]')), feedback:R&&R.feedback, obs:G&&G.obs};})()`);
}
function checkExperiment(label, d, level, names, weightExpected) {
  check(d.stage === 'result' && d.experiment === true && d.q === 0, label + '：实验未直接进入检测端反馈结果 ' + JSON.stringify({ stage: d.stage, experiment: d.experiment, q: d.q }).slice(0, 260));
  check(d.ownOrder.join('+') === names.join('+') && d.truth.join('+') === names.join('+'), label + '：存档里的实际点单异常');
  check(d.termTitle.includes('识别模式') && !d.termTitle.includes('复核模式') && d.steps === 3, label + '：实验终端应为识别模式、三步、无提问：' + JSON.stringify({ termTitle: d.termTitle, steps: d.steps }));
  check(!d.hasSession && !d.hasPost && !d.qbox, label + '：实验不应建后验会话、提问框或闯关式推断：' + JSON.stringify({ hasSession: d.hasSession, hasPost: d.hasPost, qbox: d.qbox }));
  const fb = d.feedback; check(fb && typeof fb.source === 'string' && fb.source.includes('readings-only') && fb.source.includes('不含点单'), label + '：检测端反馈来源标记异常');
  const priceCents = names.reduce((s, n) => s + DATA.dishes[n].priceCents, 0), weight = names.reduce((s, n) => s + DATA.dishes[n].weight, 0);
  // 默认金额读数：精确到 0.1 元（tenth 模式下 amountObs 以「角」为单位的整数，如 144 显示 ¥14.4）。
  const expAmount = E.observeAmount(priceCents, 'tenth');
  const expAmountText = '¥' + (priceCents / 100).toFixed(1);
  check(d.obs && d.obs.amountObs === expAmount && d.obs.weightObs === weight && d.obs.mode === 'tenth' && d.obs.weightMode === 'hard' && d.obs.weightTolerance === 10, label + '：上秤读数异常');
  check(fb.input && fb.input.amountObs === expAmount && fb.input.amountText === expAmountText && fb.input.weightObs === weight && fb.input.weightText === weight.toFixed(1) + ' g' && fb.input.weightModel === 'hard' && fb.input.weightTolerance === 10, label + '：检测端输入的只有金额/重量两数，但字段异常');
  check(fb.recognition && fb.recognition.top1 && Array.isArray(fb.recognition.top5) && fb.recognition.top5.length >= 1 && typeof fb.recognition.top1Prob === 'number', label + '：识别反馈结构异常');
  check(typeof weightExpected !== 'number' || weight === weightExpected, label + '：称重与菜单克重不一致');
  // 独立复算：Node 端只用 G.obs 两个读数 + 公开菜单上下文重建检测端输出，必须与浏览器里的机器反馈逐字段一致。
  const nfb = nodeDetect(level, d.obs);
  check(deepClose(nfb.input, fb.input), label + '：检测端输入字段与 Node 仅读数复算不一致');
  if (!deepClose(nfb.recognition, fb.recognition)) {
    const diffs = []; for (const k of Object.keys(fb.recognition)) if (!deepClose(fb.recognition[k], nfb.recognition[k])) diffs.push(k + ' browser=' + JSON.stringify(fb.recognition[k]) + ' node=' + JSON.stringify(nfb.recognition[k]));
    throw new Error(label + '：浏览器反馈与 Node 仅用两读数的独立复算不一致（识别）：' + diffs.join(' ; ').slice(0, 900));
  }
  check(nfb.nutrition.kind === fb.nutrition.kind, label + '：营养反馈类型不一致');
  if (fb.nutrition.kind === 'confirmed') {
    const a = fb.nutrition.result, b = nfb.nutrition.result;
    check(a.score === b.score && a.grade === b.grade && a.score === d.confirmedScore && a.grade === d.confirmedGrade, label + '：确定营养反馈与 Node 独立复算不一致');
    check(fb.recognition.unique === true, label + '：非唯一识别却给了确定营养反馈');
  } else {
    const a = fb.nutrition.est, b = nfb.nutrition.est;
    check(fb.nutrition.kind === 'estimate' && fb.recognition.unique === false, label + '：唯一识别却只给了估算');
    check(a && b && deepClose({ score: a.score, kcal: a.kcal, nCombos: a.nCombos }, { score: b.score, kcal: b.kcal, nCombos: b.nCombos }), label + '：估算区间与 Node 独立复算不一致' + JSON.stringify({ browser: a && { score: a.score, kcal: a.kcal, nCombos: a.nCombos }, node: { score: b.score, kcal: b.kcal, nCombos: b.nCombos } }).slice(0, 500));
    check(typeof d.confirmedScore === 'number', label + '：事后核对的实际点单营养未计算');
  }
  const topNames = fb.recognition.top1.dishes, hit = topNames.slice().sort().join('|') === names.slice().sort().join('|');
  check(d.correct === hit && d.guess.join('+') === topNames.join('+'), label + '：事后核对是否命中判断异常');
  const wantTitle = fb.recognition.unique ? '检测端识别完成 · 反馈已生成' : '检测端已反馈 · 无法唯一确定';
  check(d.mTitle.includes(wantTitle), label + '：结果弹层标题不符合检测端实际判定：' + d.mTitle);
  check(d.overlayTxt.includes('检测端识别反馈 · 未使用你的点单') && d.overlayTxt.includes('事后核对 · 仅给你看（不属于检测端反馈）') && d.machineTxt.includes('Top-1 概率'), label + '：反馈弹层缺少检测端反馈/事后核对分区');
  check(d.postTxt.includes('你实际点了') && d.postTxt.includes(names.join(' + ')) && d.postTxt.includes(hit ? '一致 ✓' : '不一致 ✗'), label + '：事后核对未正确对比检测端 Top-1 与实际点单');
  if (fb.nutrition.kind === 'confirmed') check(d.nutriTop && d.overlayTxt.includes('确定营养分析') && !d.hasOpenTruth, label + '：唯一确定时应展示确定营养分析');
  else check(!d.nutriTop && d.estBanner && d.overlayTxt.includes('估算（未确认）') && d.overlayTxt.includes('尚未确认点单') && d.hasOpenTruth, label + '：非唯一时应只展示估算区间，并提供实际点单营养事后核对入口');
}

/* ---------- 主流程 ---------- */
let failed = null;
try {
  await sleep(300);
  let ver = null; for (let i = 0; i < 60 && !ver; i++) { try { const r = await fetch(`http://127.0.0.1:${PORT}/json/version`); if (r.ok) ver = await r.json(); } catch { /* 等待 Chrome 启动 */ } if (!ver) await sleep(200); }
  if (!ver) throw new Error('Chrome 调试端口未就绪');
  const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json(); const target = list.find((t) => t.type === 'page');
  ws = new WebSocket(target.webSocketDebuggerUrl); await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) { const p = pending.get(msg.id); pending.delete(msg.id); msg.error ? p.rej(new Error(JSON.stringify(msg.error))) : p.res(msg.result); return; }
    if (msg.method === 'Runtime.exceptionThrown') errors.push('EXCEPTION: ' + (msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text));
    else if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') errors.push('CONSOLE.ERROR: ' + msg.params.args.map((a) => a.value ?? a.description).join(' '));
    else if (msg.method === 'Log.entryAdded' && msg.params.entry.level === 'error') errors.push('LOG.ERROR: ' + msg.params.entry.text);
    if (listeners.has(msg.method)) { const arr = listeners.get(msg.method); listeners.delete(msg.method); for (const fn of arr) fn(msg.params); }
  };
  await send('Page.enable'); await send('Runtime.enable'); await send('Log.enable'); await viewport(1440, 900);
  await navigate(PAGE_URL);
  const clearAll = `(async()=>{localStorage.clear(); return 1;})()`;
  await evalJS(clearAll); await navigate(PAGE_URL);

  /* A. 启动屏 + 教程 + 总览 */
  check(await evalJS(`!!document.querySelector('#screen-boot') && document.querySelectorAll('.boot-scene svg *').length > 40`), '启动屏或 2D 场景未渲染');
  check((await evalJS(`document.title`)).includes('模拟食堂'), '标题不对');
  const fresh = await evalJS(`window.SimCanteen.save`);
  check(fresh.version === 3 && fresh.settings.roundingMode === 'tenth', '全新存档应 version 3 且默认精确到 0.1 元（tenth）：' + JSON.stringify({ version: fresh.version, roundingMode: fresh.settings.roundingMode }));
  await shot('01-boot.png'); ok('启动屏 2D 场景渲染');
  await click('[data-act="begin"]'); await sleep(120);
  const tut1 = await evalJS(`document.querySelector('#overlay .modal') ? document.body.innerText : ''`);
  check(tut1.includes('值班须知') && (tut1.includes('07 号见习测试员') || tut1.includes('见习测试员')), '首次开始未弹出教程或缺少身份说明');
  await shot('02-tutorial-1.png');
  let tutPages = 1; let shotExp = false, shotCh = false; let tutAll = tut1;
  for (let i = 0; i < 12; i++) {
    const nx = await evalJS(`!!document.querySelector('#overlay [data-act="tut-next"]')`); if (!nx) break;
    await click('#overlay [data-act="tut-next"]'); tutPages++;
    const ptxt = await evalJS(`document.querySelector('#overlay .modal').innerText`); tutAll += '\n' + ptxt;
    if (!shotExp && ptxt.includes('实验模式：点单')) { await shot('03-tutorial-experiment.png'); shotExp = true; }
    if (!shotCh && ptxt.includes('闯关模式：人类检测官 vs T-06')) { await shot('03-tutorial-chapter.png'); shotCh = true; }
  }
  check(tutPages === 7 && shotExp && shotCh, '教程页数或页面内容异常 ' + tutPages);
  await shot('03-tutorial-last.png');
  check(tutAll.includes('终端识别') && tutAll.includes('两个读数') && tutAll.includes('盲样') && tutAll.includes('人类检测官 07') && tutAll.includes('T-06') && tutAll.includes('不需要你给自己点餐') && tutAll.includes('精确到 0.1 元') && tutAll.includes('¥7.5 就读作 ¥7.5') && tutAll.includes('异象') && tutAll.includes('S / A / B / C') && tutAll.includes('金标准') && tutAll.includes('后厨回执'), '教程未讲清实验终端识别、对抗闯关（限时/机器/异象/后厨回执/评级）或默认金额读数口径');
  await click('#overlay [data-act="tut-done"]'); await sleep(150);
  check(await evalJS(`!!document.querySelector('#screen-map')`), '教程结束后未进入总览');
  const m0 = await evalJS(`(()=>{const st=(id)=>{const b=document.querySelector('[data-act="start"][data-id="'+id+'"]'); if(!b) return 'missing'; const card=b.closest('.test-card,.ch-card'); return card.classList.contains('locked')?'locked':'open';}; return {t1:st('t1'),t2:st('t2'),t3:st('t3'),ch1:st('ch1'),ch2:st('ch2')};})()`);
  check(m0.t1 === 'open' && m0.t2 === 'locked' && m0.t3 === 'locked' && m0.ch1 === 'locked', '初始解锁状态异常 ' + JSON.stringify(m0));
  const mapTxt = await evalJS(`document.querySelector('#screen-map').innerText`);
  check(mapTxt.includes('终端识别') && mapTxt.includes('盲样') && mapTxt.includes('已出餐盘') && mapTxt.includes('闯关命中率') && mapTxt.includes('人类检测官 07') && mapTxt.includes('T-06') && mapTxt.includes('金标准'), '总览未说明实验/闯关对抗规则');
  await shot('04-map-start.png'); ok(`教程 ${tutPages} 页（含身份、实验终端识别与对抗闯关规则/评级/异象说明）；总览解锁链正确`);

  /* B. 实验一 · 自己点单 2 份 → 上秤 → 检测台只送两个读数 → 检测端直接给识别+营养反馈 */
  await click('[data-act="start"][data-id="t1"]'); await sleep(160);
  check(await evalJS(`!!document.querySelector('#screen-game') && document.querySelectorAll('.dish-card').length === 8`), '实验一点单界面异常');
  const t1d = await evalJS(`({steps:document.querySelectorAll('.term-body .steps .step').length, title:document.querySelector('.term-title').textContent, body:document.querySelector('.term-body').innerText})`);
  check(t1d.steps === 3 && t1d.title.includes('识别模式') && t1d.body.includes('两个读数') && t1d.body.includes('不向你提问'), '实验一未按「自己点单 → 检测端只收两个读数 → 直接反馈」呈现：' + JSON.stringify({ steps: t1d.steps, title: t1d.title }));
  // 互动化：大肥鱼吐槽气泡 + 大肥鱼配一单 + 点托盘菜撤回
  const t1int = await evalJS(`(()=>{const mb=document.querySelector('.mentor-bubble'); return {bubble:!!mb, txt:mb?mb.innerText:'', fish:!!document.querySelector('.mentor-bubble .mentor-fish'), hasRandom:!!document.querySelector('.order-bar [data-act="random-pick"]')};})()`);
  check(t1int.bubble && t1int.fish && t1int.txt.includes('大肥鱼') && t1int.txt.length > 16 && t1int.hasRandom, '点单场景缺少大肥鱼互动气泡或「大肥鱼配一单」按钮：' + JSON.stringify(t1int));
  await click('.order-bar [data-act="random-pick"]'); await sleep(120);
  const rp = await evalJS(`(()=>{const G=window.SimCanteen.game; return {sel:G.selected.slice(), cards:[...document.querySelectorAll('.dish-card.sel')].map(e=>e.dataset.name), tray:[...document.querySelectorAll('.tray-btn')].map(e=>e.dataset.name), pool:${JSON.stringify(DATA.pools.tutorial8)}, toast:(document.getElementById('toast')||{}).textContent||''};})()`);
  check(rp.sel.length === 2 && new Set(rp.sel).size === 2 && rp.sel.every((n) => rp.pool.includes(n)) && rp.cards.length === 2 && rp.tray.length === 2 && rp.tray.every((n) => rp.sel.includes(n)) && rp.toast.includes('大肥鱼帮你配了'), '「大肥鱼配一单」应随机选出 2 份不重复的公开菜并同步到菜单勾选/托盘：' + JSON.stringify(rp));
  await click(`.tray-btn[data-name="${rp.sel[0]}"]`); await sleep(90);
  const rpUn = await evalJS(`(()=>{const G=window.SimCanteen.game; return {sel:G.selected.slice(), cards:document.querySelectorAll('.dish-card.sel').length, tray:document.querySelectorAll('.tray-btn').length};})()`);
  check(rpUn.sel.length === 1 && !rpUn.sel.includes(rp.sel[0]) && rpUn.cards === 1 && rpUn.tray === 1, '点击托盘里的菜应能撤回该菜并同步菜单/托盘：' + JSON.stringify({ before: rp.sel, after: rpUn }));
  await click('.order-bar [data-act="clear-pick"]'); await sleep(80);
  check(await evalJS(`window.SimCanteen.game.selected.length === 0 && document.querySelectorAll('.dish-card.sel').length === 0 && document.querySelectorAll('.tray-btn').length === 0`), '清空按钮未清空已选菜品');
  ok('互动：大肥鱼气泡/大肥鱼配一单（合法随机 2 份不重复）/点托盘菜撤回/清空 均正常');
  const T1names = ['清蒸鱼', '炒方便面'];
  await pickNames(T1names); await sleep(60); await shot('05-order-t1.png');
  await click('[data-act="handoff"]'); await sleep(100);
  const w1txt = await evalJS(`document.querySelector('.term-body').innerText`);
  check(w1txt.includes('把餐盘放上检测台') && w1txt.includes('两个读数') && w1txt.includes('检测端不知道你点了什么') && w1txt.includes('不会向你提问') && w1txt.includes('直接给出自己的识别结果与营养反馈'), '实验一上秤页文案未说明信息边界');
  await shot('06-weigh-t1.png');
  await click('[data-act="weigh"]'); await sleep(240);
  const d1 = await readResult();
  checkExperiment('实验一', d1, 't1', T1names);
  const s1 = await evalJS(`window.SimCanteen.save`);
  check(s1.tests.t1 && s1.tests.t1.cleared && s1.tests.t1.attempts === 1 && s1.stats.sessions === 1 && s1.stats.bowls === 1 && s1.stats.submissions === 0 && s1.stats.correct === 0 && s1.stats.questions === 0, '实验一存档统计异常 ' + JSON.stringify(s1.stats));
  await shot('07-t1-feedback-modal.png', 1440, 1750);
  if (d1.feedback.nutrition.kind === 'estimate') {
    await click('#overlay [data-act="open-truth"]'); await sleep(140);
    const t1truth = await evalJS(`(()=>{const o=document.querySelector('#overlay'); return {txt:o?o.innerText:'', nutri:!!(o&&o.querySelector('.nutri-top'))};})()`);
    check(t1truth.nutri && t1truth.txt.includes('事后核对 · 你实际点单的营养分析') && t1truth.txt.includes(T1names[0]) && t1truth.txt.includes('不是检测端从读数里识别出的反馈'), '实验一事后核对（实际点单确定营养）弹层异常');
    await shot('07b-t1-truth-modal.png', 1440, 1500);
    await click('#overlay [data-act="open-result"]'); await sleep(120);
    check(await evalJS(`!!document.querySelector('#overlay .machine-box')`), '事后核对弹层未能返回检测端反馈');
  }
  await click('#overlay [data-act="result-close"]'); await sleep(100); await shot('08-t1-result.png');
  check(await evalJS(`!!document.querySelector('.term-body [data-act="open-result"]') && !!document.querySelector('.term-body [data-act="next"]')`), '实验一关闭弹层后终端缺少查看反馈/继续入口');
  await click('.term-body [data-act="open-result"]'); await sleep(100);
  check(await evalJS(`!!document.querySelector('#overlay .machine-box')`), '终端「查看检测端反馈」未能重新打开反馈弹层');
  await click('#overlay [data-act="next"]'); await sleep(180);
  ok(`实验一（识别模式）：给自己点「${T1names.join(' + ')}」→ 上秤 → 检测端仅凭两读数独立反馈（${d1.feedback.recognition.verdictLabel}，Top-1「${d1.feedback.recognition.top1.dishes.join(' + ')}」，营养反馈类型 ${d1.feedback.nutrition.kind}）；Node 独立复算逐字段一致；机器反馈日志已生成`);

  /* C. 实验二 · 自己点单 4 份 → 检测端直接反馈；验证反馈分区与营养估算；「再点一单」会换种子 */
  const t2info = await evalJS(`({n:document.querySelectorAll('.dish-card').length, names:[...document.querySelectorAll('.dish-card')].slice(0,4).map(e=>e.dataset.name), steps:document.querySelectorAll('.steps .step').length, title:document.querySelector('.term-title').textContent})`);
  check(t2info.n > 8 && t2info.steps === 3 && t2info.title.includes('识别模式'), '实验二界面异常');
  const T2names = t2info.names; check(T2names.length === 4, '实验二取点单样失败');
  await pickNames(T2names); await shot('09-t2-order.png');
  await handoffAndWeigh();
  const d2 = await readResult();
  checkExperiment('实验二', d2, 't2', T2names);
  const s2 = await evalJS(`window.SimCanteen.save`);
  check(s2.tests.t2 && s2.tests.t2.cleared && s2.tests.t2.attempts === 1 && s2.stats.sessions === 2 && s2.stats.bowls === 2 && s2.stats.submissions === 0 && s2.stats.questions === 0 && s2.stats.correct === 0, '实验二存档统计异常 ' + JSON.stringify(s2.stats));
  await shot('10-t2-feedback-modal.png', 1440, 1750);
  if (d2.feedback.nutrition.kind === 'estimate') {
    await click('#overlay [data-act="open-truth"]'); await sleep(140);
    const t2truth = await evalJS(`(()=>{const o=document.querySelector('#overlay'); return {txt:o?o.innerText:'', nutri:!!(o&&o.querySelector('.nutri-top'))};})()`);
    check(t2truth.nutri && t2truth.txt.includes('事后核对 · 你实际点单的营养分析') && t2truth.txt.includes(T2names[0]) && /等级 [A-E]/.test(t2truth.txt), '实验二事后核对（实际点单确定营养）弹层异常');
    await shot('10b-t2-truth-modal.png', 1440, 1500);
    await click('#overlay [data-act="open-result"]'); await sleep(120);
  }
  await click('#overlay [data-act="result-close"]'); await sleep(100);
  await click('.term-body [data-act="retry"]'); await sleep(160);
  const r2 = await evalJS(`(()=>{const G=window.SimCanteen.game; return {stage:G.stage, seed:window.SimCanteen.save.settings.seed, hasResult:!!G.result, sel:document.querySelectorAll('.dish-card.sel').length, overlay:!!document.querySelector('#overlay'), id:G.id};})()`);
  check(r2.stage === 'order' && r2.seed === 20261221 && r2.hasResult === false && r2.sel === 0 && r2.id === 't2' && r2.overlay === false, '实验二「再点一单」异常 ' + JSON.stringify(r2));
  await click('.term-head [data-act="to-map"]'); await sleep(140);
  const m1 = await evalJS(`({t3Locked: document.querySelector('[data-act="start"][data-id="t3"]').closest('.test-card').classList.contains('locked'), ch1Locked: document.querySelector('.ch-card[data-id="ch1"]').classList.contains('locked')})`);
  check(m1.t3Locked === false && m1.ch1Locked === true, '实验二收到反馈后解锁状态异常 ' + JSON.stringify(m1));
  ok(`实验二（识别模式）：4 份「${T2names.join(' + ')}」→ 检测端直接反馈（${d2.feedback.recognition.verdictLabel}，Top-1 概率 ${(d2.feedback.recognition.top1Prob * 100).toFixed(1)}%，${d2.feedback.nutrition.kind === 'estimate' ? '营养估算区间' : '确定营养分析'}）；自己点单的确定营养 ${d2.confirmedScore} 分 ${d2.confirmedGrade} 级；「再点一单」换种子正常；实验三已解锁、闯关仍锁定`);

  /* D. 实验三 · 全窗口跨档口菜池的终端识别；通过后解锁闯关 */
  await click('[data-act="start"][data-id="t3"]'); await sleep(200);
  const T3names = await evalJS(`[...document.querySelectorAll('.dish-card')].slice(0,3).map(e=>e.dataset.name)`); check(T3names.length === 3, '实验三取点单样失败');
  await pickNames(T3names); await handoffAndWeigh();
  const d3 = await readResult();
  checkExperiment('实验三', d3, 't3', T3names);
  const s3 = await evalJS(`window.SimCanteen.save`);
  check(s3.tests.t3 && s3.tests.t3.cleared && s3.tests.t3.attempts === 1 && s3.stats.sessions === 3 && s3.stats.bowls === 3 && s3.stats.submissions === 0 && s3.stats.correct === 0 && s3.stats.questions === 0, '实验三存档统计异常 ' + JSON.stringify(s3.stats));
  await shot('11-t3-feedback-modal.png', 1440, 1750);
  await click('#overlay [data-act="result-close"]'); await sleep(100); await shot('12-t3-result.png');
  await click('.term-body [data-act="to-map"]'); await sleep(160);
  const m2 = await evalJS(`(()=>{const ck=(id)=>{const b=document.querySelector('.ch-card'+'[data-id="'+id+'"]'); return b ? (b.disabled || b.classList.contains('locked') ? 'locked' : 'open') : 'missing';}; return {ch1:ck('ch1'),ch2:ck('ch2'),ch5:ck('ch5'),tests:document.querySelectorAll('.test-card.cleared').length};})()`);
  check(m2.ch1 === 'open' && m2.ch2 === 'locked' && m2.ch5 === 'locked' && m2.tests === 3, '三项实验收到反馈后的章节解锁异常 ' + JSON.stringify(m2));
  await shot('13-map-tests-cleared.png');
  ok(`实验三（识别模式）：3 份「${T3names.join(' + ')}」→ 检测端直接反馈（${d3.feedback.recognition.verdictLabel}，${d3.feedback.nutrition.kind}）；三项实验全程无后验会话/提问/提交；全部收到反馈后仅解锁周一`);

  /* D2. 页面、全局作用域与本地存储均没有任何开发者反馈/日志/上报残留 */
  const noDev = await evalJS(`(()=>{const map=[...document.querySelectorAll('#screen-map button')].map(b=>(b.dataset.act||'')+':'+b.textContent.trim()); document.querySelector('#screen-map [data-act="open-settings"]').click(); const o=document.querySelector('#overlay'); const setTxt=o?o.innerText:''; const setBtns=o?[...o.querySelectorAll('button')].map(b=>b.dataset.act||''):[]; return {mapDev:!!document.querySelector('[data-act="open-dev"]'), mapTxt:document.querySelector('#screen-map').innerText, map, setHasLogBtn:!!(o&&o.querySelector('[data-act="open-dev"]')), setTxt, setBtns};})()`);
  check(!noDev.mapDev && !noDev.map.some((s) => s.startsWith('open-dev')) && !noDev.mapTxt.includes('开发者反馈') && !noDev.mapTxt.includes('反馈日志') && !noDev.setHasLogBtn && !noDev.setBtns.includes('open-dev') && !noDev.setTxt.includes('机器反馈日志') && !noDev.setTxt.includes('开发者反馈') && !noDev.setTxt.includes('反馈日志'), '页面内不应再出现开发者反馈按钮/面板或日志说明：' + JSON.stringify({ map: noDev.map, setBtns: noDev.setBtns, setTxt: noDev.setTxt.slice(0, 180) }));
  await click('#overlay [data-act="close-overlay"]'); await sleep(100);
  const noLog = await evalJS(`(()=>{const C=window.SimCanteen; const keys=Object.keys(localStorage); return {hasReporter:typeof window.SimReporter!=='undefined', hasFeedback:!!(C&&C.feedback), hasReports:!!(C&&C.reports), hasDevBtn:!!document.querySelector('[data-act="open-dev"]'), keys};})()`);
  check(!noLog.hasReporter && !noLog.hasFeedback && !noLog.hasReports && !noLog.hasDevBtn && !noLog.keys.some((k) => k.startsWith('sim_canteen_feedback') || k.startsWith('sim_canteen_report') || k.startsWith('sim_canteen_player')), '页面或全局仍残留开发者反馈/上报模块或本地存储键：' + JSON.stringify(noLog));
  ok('页面内无任何开发者反馈/导出/日志入口，window 与 SimCanteen 上也没有反馈/上报模块；三项实验完成只写入本地游戏进度，localStorage 无任何日志或上报键');

  /* E. 对抗闯关 · 周一（不点单，直接称盲样）：默认规则 3 单 · 人类全对 → S 评级 */
  const ch1Card = await evalJS(`(()=>{const c=document.querySelector('.ch-card[data-id="ch1"]'); return c?c.innerText:'';})()`);
  check(ch1Card.includes('3 单') && ch1Card.includes('限时 150s') && ch1Card.includes('过线 2 单') && ch1Card.includes('机器延后 30s') && ch1Card.includes('24s/单') && ch1Card.includes('准确率 35%') && ch1Card.includes('异象 2 次'), '总览周一卡片未展示对抗规则/机器延迟起步/异象次数：' + ch1Card.slice(0, 240));
  const C1s = [0, 1, 2].map((i) => truthOf('ch1', 20261221, i));
  await click('.ch-card[data-id="ch1"]'); await sleep(180);
  const c0 = await evalJS(`(()=>{const G=window.SimCanteen.game; const hud=document.querySelector('.duel-hud'); return {stage:G.stage, selected:G.selected, hasResult:!!G.result, hasSession:!!G.hasSession, dishCards:document.querySelectorAll('.dish-card').length, orderBar:!!document.querySelector('.order-bar'), night:!!document.querySelector('.game-grid.night'), title:document.querySelector('.term-body .scene-title').textContent, tag:(document.querySelector('.sample-tag')||{}).textContent||'', steps:[...document.querySelectorAll('.term-body .steps .step')].map(e=>e.textContent.trim()), hud:hud?hud.innerText:'', omen:!!document.querySelector('.night-omens'), fx:!!document.querySelector('.anomaly-layer'), scene:document.querySelector('.game-scene').innerText, txt:document.querySelector('.term-body').innerText, n:window.SimCanteen.game.night};})()`);
  check(c0.night && c0.title.includes('复核记录 · 周一') && c0.title.includes('第 1/3 单') && c0.tag.includes('对抗赛 · 人类 07 vs T-06') && c0.omen && c0.fx, '闯关周一的对抗主题/单号/夜氛围标记缺失：' + JSON.stringify({ title: c0.title, tag: c0.tag, omen: c0.omen, fx: c0.fx }));
  check(c0.stage === 'prep' && c0.hasResult === false && c0.hasSession === false && c0.dishCards === 0 && c0.orderBar === false && c0.selected.length === 0, '闯关周一开局应先进入不计时的备菜阶段：' + JSON.stringify({ stage: c0.stage, dishCards: c0.dishCards, orderBar: c0.orderBar, selected: c0.selected }));
  check(c0.steps.length === 4 && c0.steps[0].includes('备菜') && c0.steps[1].includes('上秤') && c0.steps[2].includes('推断') && c0.steps[3].includes('结果') && !c0.txt.includes('交给检测端'), '闯关周一应为四步「备菜→上秤→推断→结果」：' + JSON.stringify(c0.steps));
  check(c0.hud.includes('人类检测官 07') && c0.hud.includes('机器检测 T-06') && c0.hud.includes('本夜限时') && c0.hud.includes('共 3 单 · 过线 2 单') && c0.hud.includes('待命中'), '对抗 HUD 在备菜阶段应显示机器待命且不计时：' + c0.hud.slice(0, 200));
  const prep0 = await evalJS(`(()=>{const G=window.SimCanteen.game; const items=[...document.querySelectorAll('.prep-dish')]; const txt=document.querySelector('.term-body').innerText; const t1=G.night.timeLeftMs; return new Promise((res)=>setTimeout(()=>{const t2=window.SimCanteen.game.night.timeLeftMs; res({count:items.length, txt, sample:items.slice(0,3).map(e=>e.innerText), t1, t2, title:G.night.title, stage:G.stage, hasKcal:t1>=0});},450));})()`);
  check(prep0.count === 8 && prep0.sample.every((s) => s.includes('¥') && s.includes(' g') && s.includes('kcal')) && prep0.txt.includes('备菜阶段 · 不计时') && prep0.txt.includes('全部公开菜单') && prep0.txt.includes('8 道') && prep0.txt.includes('30 秒') && prep0.txt.includes('24 秒') && prep0.txt.includes('准确率 35%') && prep0.txt.includes('本夜异象 2 次') && prep0.txt.includes('开始第 1 单') && !prep0.txt.includes('最可能的整盘组合') && !prep0.txt.includes('你的作答'), '闯关周一备菜阶段应展示完整公开菜单（标价/克重/热量）、机器延迟 30 秒等规则且未开始作答：' + prep0.txt.slice(0, 260).replace(/\n+/g, ' / '));
  check(prep0.stage === 'prep' && prep0.t1 === prep0.t2 && prep0.t1 === 150000, '备菜阶段不应消耗本夜限时（应保持 150000ms 不变）：' + JSON.stringify({ t1: prep0.t1, t2: prep0.t2, stage: prep0.stage }));
  await shot('13b-ch1-prep-night.png', 1440, 1380);
  await click('[data-act="start-weigh"]'); await sleep(180);
  const cw1 = await evalJS(`(()=>{const G=window.SimCanteen.game; const txt=document.querySelector('.term-body').innerText; const scene=document.querySelector('.game-scene').innerText; const hud=document.querySelector('.duel-hud').innerText; return {stage:G.stage, scene, txt, hud, hasSession:!!G.hasSession, hasResult:!!G.result, dishCards:document.querySelectorAll('.dish-card').length, orderBar:!!document.querySelector('.order-bar'), n:window.SimCanteen.game.night};})()`);
  check(cw1.stage === 'weigh' && cw1.hasResult === false && cw1.hasSession === false && cw1.dishCards === 0 && cw1.orderBar === false, '备菜结束点击开始第 1 单后应直接进入盲样上秤：' + JSON.stringify({ stage: cw1.stage }));
  const c0miss = [['scene:封盘', cw1.scene.includes('已封盘')], ['scene:点我上秤', cw1.scene.includes('点我上秤')], ['txt:把盲样放上检测台', cw1.txt.includes('把盲样放上检测台')], ['txt:读取两个数', cw1.txt.includes('读取两个数')], ['txt:不会接触盲样', cw1.txt.includes('不会接触盲样')], ['txt:封样的后厨', cw1.txt.includes('封样的后厨')], ['txt:都看不见', cw1.txt.includes('你和机器检测 T-06 都看不见')], ['txt:硬区间', cw1.txt.includes('硬区间')], ['txt:无你为自己', !cw1.txt.includes('你为自己')], ['txt:30 秒', cw1.txt.includes('30 秒')]].filter((x) => !x[1]).map((x) => x[0]);
  check(c0miss.length === 0, '闯关周一上秤页未按「不点单、盲样封盘、封样后厨回执、硬区间、延迟 30 秒」呈现；缺少：' + c0miss.join('、') + ' ｜文本尾部：' + cw1.txt.slice(-420).replace(/\n+/g, ' / '));
  check(cw1.hud.includes('待盲样上秤') && cw1.hud.includes('旧版 · 迟钝') && cw1.hud.includes('机器检测 T-06') && cw1.txt.includes('T-06 待机中') && cw1.txt.includes('延迟 30s 起步') && cw1.txt.includes('准确率 35%'), '上秤页对抗 HUD / 终端机器待机信息异常：' + cw1.hud.slice(0, 240) + '｜' + cw1.txt.slice(-260));
  check(cw1.n.ruleId === 'ch1' && cw1.n.totalSamples === 3 && cw1.n.machineSolveMs === 24000 && cw1.n.machineDelayMs === 30000 && cw1.n.timeSec === 150 && cw1.n.timeLeftMs > 140000 && cw1.n.timeLeftMs <= 150000, '周一夜间限时/机器延迟起步/倒计时初始值异常：' + JSON.stringify({ ruleId: cw1.n.ruleId, total: cw1.n.totalSamples, m: cw1.n.machineSolveMs, delay: cw1.n.machineDelayMs, timeSec: cw1.n.timeSec, left: cw1.n.timeLeftMs }));
  await shot('14-ch1-weigh-night.png');
  let totalQ1 = 0, lastStars1 = 0;
  for (let k = 0; k < 3; k++) {
    const T = C1s[k];
    if (k > 0) {
      const st = await evalJS(`(()=>{const G=window.SimCanteen.game; return {stage:G.stage, idx:G.night.sampleIndex, overlay:!!document.querySelector('#overlay'), title:document.querySelector('.term-body .scene-title').textContent, scene:document.querySelector('.game-scene').innerText};})()`);
      check(st.stage === 'weigh' && st.idx === k && !st.overlay && st.title.includes(`第 ${k + 1}/3 单`) && st.scene.includes('已封盘'), `周一第 ${k + 1} 单未进入上秤：` + JSON.stringify(st));
    }
    await click('[data-act="weigh"]'); await sleep(240);
    const ci = await evalJS(`(()=>{const G=window.SimCanteen.game; const o=document.querySelector('#overlay'); const sb=document.querySelector('.solver-card [data-act="submit-pick"]'); return {stage:G.stage, truthIdx:G.truthIdx, selected:G.selected, hasSession:!!G.hasSession, hasPost:!!G.hasPost, hasResult:!!G.result, overlay:!!o, verdict:(document.querySelector('.verdict')||{}).textContent||'', qbox:!!document.querySelector('.question-box'), solver:!!document.querySelector('.solver-card'), pickCards:document.querySelectorAll('.solver-card .pick-card').length, solverGroups:document.querySelectorAll('.solver-card .solver-group').length, leaks:document.querySelectorAll('.cand, [data-act="submit-cand"], #cand-search, .allcands, .post-board').length, submitDisabled:!sb||sb.disabled, cardsHaveKcal:document.querySelector('.solver-card')?document.querySelector('.solver-card').innerText.includes('kcal'):true, scene:document.querySelector('.game-scene').innerText, txt:document.querySelector('.term-body').innerText, obsAmount:G.obs&&G.obs.amountObs, obsWeight:G.obs&&G.obs.weightObs, obsMode:G.obs&&G.obs.mode, obsDirect:G.obs&&G.obs.direct, n:window.SimCanteen.game.night};})()`);
    check(ci.stage === 'infer' && ci.hasSession && ci.hasPost && ci.hasResult === false && ci.overlay === false && ci.n.machineLeftMs > 15000, `周一第 ${k + 1} 单上秤后未进入后验/机器竞速：` + JSON.stringify({ stage: ci.stage, machineLeftMs: ci.n && ci.n.machineLeftMs }));
    check(ci.truthIdx === T.ti, `周一第 ${k + 1} 单盲样真值与 Node 独立推算不一致: ` + ci.truthIdx + ' vs ' + T.ti);
    check(ci.scene.includes('已封盘') && ci.scene.includes('对抗赛 · 人类 07 vs T-06') && !T.names.some((n) => ci.scene.includes(n)) && !ci.obsDirect && ci.obsMode === 'tenth' && ci.selected.length === 0 && ci.obsWeight === T.weight && ci.obsAmount === E.observeAmount(T.priceCents, 'tenth'), `周一第 ${k + 1} 单推断阶段场景、默认金额读数或盲样隐藏异常：` + JSON.stringify({ scene: ci.scene.slice(0, 120), obsDirect: ci.obsDirect, obsWeight: ci.obsWeight, wExp: T.weight, amount: ci.obsAmount, aExp: E.observeAmount(T.priceCents, 'tenth') }));
    check(ci.solver && ci.pickCards === 8 && ci.solverGroups >= 1 && ci.leaks === 0 && ci.submitDisabled && ci.cardsHaveKcal === false && ci.qbox === true, `周一第 ${k + 1} 单推断页应只给「公开菜单手动作答区」（完整 8 道菜、无任何候选组合/直接提交、未勾选时不能提交、不显示热量）：` + JSON.stringify({ solver: ci.solver, pickCards: ci.pickCards, leaks: ci.leaks, submitDisabled: ci.submitDisabled, cardsHaveKcal: ci.cardsHaveKcal }).slice(0, 320));
    check(ci.txt.includes('T-06 延迟起步中') && ci.txt.includes('还没开始算') && ci.txt.includes('你的作答') && ci.txt.includes('自己从公开菜单里勾') && (ci.txt.includes('延后 30s') || ci.txt.includes('约 30 秒')) && !ci.txt.includes('最可能的整盘组合') && !ci.txt.includes('Top 5') && !ci.txt.includes('就是这份') && !ci.txt.includes('查找全部候选'), `周一第 ${k + 1} 单终端文案应说明机器延迟起步（约 30 秒）并引导手动勾菜，且不出现旧候选列表：` + ci.txt.slice(0, 300).replace(/\n+/g, ' / '));
    check(ci.n.machineDelayMs === 30000 && ci.n.machineLeftMs === 24000 && ci.n.machineDelayLeftMs > 0 && ci.n.machineDelayLeftMs <= 30000, `周一第 ${k + 1} 单上秤后机器应先处于延迟起步态（不提前扣抢答倒计时）：` + JSON.stringify({ delayMs: ci.n.machineDelayMs, delayLeft: ci.n.machineDelayLeftMs, machineLeft: ci.n.machineLeftMs }));
    check(ci.verdict.includes('已唯一确定') || ci.verdict.includes('无法唯一确定') || ci.verdict.includes('高置信'), '闯关周一缺少后验确定性状态：' + ci.verdict);
    if (k === 0) {
      const q0 = await evalJS(`(()=>{const qb=document.querySelector('.question-box'); const btns=[...document.querySelectorAll('.question-box .q-actions button')].map(b=>b.textContent.trim()); return {txt:qb?qb.innerText:'', oldAnswer:!!document.querySelector('[data-act="answer"]'), btns};})()`);
      check(q0.txt.length > 0 && !q0.oldAnswer && !q0.btns.some((t) => t === '是' || t === '不是') && !q0.txt.includes('请如实回答') && !q0.txt.includes('作答后'), '闯关推断不应出现让玩家代答盲样的「是/不是」按钮或提示：' + JSON.stringify(q0));
      await shot('15-ch1-infer-night.png');
      // 机器延迟起步：等待片刻后，只消耗延迟时间，抢答倒计时保持满格；手动勾菜支持点菜撤回与再次勾选。
      const delayA = await evalJS(`(()=>{const G=window.SimCanteen.game; const N=G.night; return {delayLeft:N.machineDelayLeftMs, machineLeft:N.machineLeftMs, hudLeft:(document.querySelector('.machine-race [data-machine-left]')||{}).textContent||'', note:(document.querySelector('.solver-note')||{}).innerText||''};})()`);
      await sleep(1300);
      const delayB = await evalJS(`(()=>{const G=window.SimCanteen.game; const N=G.night; return {delayLeft:N.machineDelayLeftMs, machineLeft:N.machineLeftMs, hudLeft:(document.querySelector('.machine-race [data-machine-left]')||{}).textContent||'', note:(document.querySelector('.solver-note')||{}).innerText||''};})()`);
      check(delayA.hudLeft.includes('延后') && delayA.note.includes('T-06 还在延迟起步') && delayB.delayLeft <= delayA.delayLeft - 800 && delayB.machineLeft === delayA.machineLeft && delayB.machineLeft === 24000 && delayB.hudLeft.includes('延后'), '机器应只消耗延迟起步时间：' + JSON.stringify({ delayA, delayB }).slice(0, 320));
      await click('.solver-card .pick-card[data-name="清蒸鱼"]');
      const pickS1 = await evalJS(`(()=>{const G=window.SimCanteen.game; const b=document.querySelector('.solver-card [data-act="submit-pick"]'); return {sel:G.selected.slice(), chips:[...document.querySelectorAll('.solver-card .sp-chip')].map(x=>x.dataset.name), disabled:b?b.disabled:null, info:(document.querySelector('.solver-card .sp-info')||{}).innerText||'', barChip:document.querySelectorAll('.solver-card .pick-card.sel').length};})()`);
      check(pickS1.sel.join('+') === '清蒸鱼' && pickS1.chips.join('+') === '清蒸鱼' && pickS1.barChip === 1 && pickS1.disabled === true && pickS1.info.includes('已勾选') && pickS1.info.includes('1') && pickS1.info.includes('份数不符合'), '手动作答区：勾 1 道时（本单需要 2 份）应显示已勾选 1 道且禁止提交：' + JSON.stringify(pickS1).slice(0, 260));
      await click('.solver-card .sp-chip[data-name="清蒸鱼"]');
      const pickS2 = await evalJS(`(()=>{const G=window.SimCanteen.game; const b=document.querySelector('.solver-card [data-act="submit-pick"]'); return {sel:G.selected.slice(), chips:document.querySelectorAll('.solver-card .sp-chip').length, selCards:document.querySelectorAll('.solver-card .pick-card.sel').length, disabled:b?b.disabled:null, empty:(document.querySelector('.solver-card .sp-empty')||{}).textContent||''};})()`);
      check(pickS2.sel.length === 0 && pickS2.chips === 0 && pickS2.selCards === 0 && pickS2.disabled === true && pickS2.empty.includes('在菜单里点菜即可勾选'), '手动作答区：点已勾菜签应能撤回，清空后不能提交：' + JSON.stringify(pickS2).slice(0, 260));
      ok('闯关周一第 1 单：机器延迟起步 30s（期间不计抢答倒计时），终端无任何候选/直接提交；玩家从 8 道公开菜单里手动勾菜、可撤回，份数不符时禁止提交');
    }
    const ans = await answerLoop(T, 4);
    totalQ1 += ans.asked;
    if (k === 0 && ans.asked > 0) await shot('16-ch1-after-questions.png');
    await pickSolution(T.names, `周一第 ${k + 1} 单`);
    const r = await evalJS(`(()=>{const G=window.SimCanteen.game; const N=G.night; const o=document.querySelector('#overlay'); return {stage:G.stage, idx:N.sampleIndex, sampleDone:N.sampleDone, outcome:N.outcomes[N.sampleIndex], hc:N.humanCorrect, hw:N.humanWrong, mc:N.machineCorrect, truth:G.result&&G.result.truth, guess:G.result&&G.result.guess, stars:G.result&&G.result.stars, machineWin:!!(G.result&&G.result.machineWin), mTitle:o&&o.querySelector('.m-title')?o.querySelector('.m-title').textContent:'', award:!!(o&&o.querySelector('.star-award')), txt:o?o.innerText:''};})()`);
    check(r.stage === 'result' && r.idx === k && r.sampleDone && r.outcome === 'human' && r.hc === k + 1 && r.hw === 0 && !r.machineWin && r.truth.join('+') === T.names.join('+') && r.guess.join('+') === T.names.join('+') && r.mTitle.includes('本单命中') && r.award && typeof r.stars === 'number' && r.stars >= 1 && r.stars <= 3 && !r.txt.includes('你为自己点的'), `周一第 ${k + 1} 单命中结果异常：` + JSON.stringify({ stage: r.stage, outcome: r.outcome, mTitle: r.mTitle, stars: r.stars }).slice(0, 300));
    lastStars1 = Math.max(lastStars1, r.stars);
    if (k === 0) await shot('17-ch1-modal-night.png', 1440, 1500);
    if (k < 2) { await click('#overlay .m-actions [data-act="result-close"]'); await sleep(180); }
  }
  const fin1 = await evalJS(`(()=>{const o=document.querySelector('#overlay'); return {hasFinish:!!(o&&o.querySelector('[data-act="finish-night"]')), txt:o?o.innerText:''};})()`);
  check(fin1.hasFinish && fin1.txt.includes('本夜已结束'), '周一最后一单结算后缺少「查看本夜评级」入口：' + fin1.txt.slice(-120));
  await click('#overlay [data-act="finish-night"]'); await sleep(220);
  const nr = await evalJS(`(()=>{const o=document.querySelector('#overlay'); const rep=o&&o.querySelector('.night-report'); const G=window.SimCanteen.game; const N=G.night; return {hasRep:!!rep, grade:N.result&&N.result.grade, points:N.result&&N.result.points, txt:rep?rep.innerText:'', rows:rep?rep.querySelectorAll('.nr-row').length:0, badges:[...rep.querySelectorAll('.nr-row .nr-badge')].map(e=>e.textContent.trim()), gradeCls:rep&&rep.querySelector('.nr-grade')?rep.querySelector('.nr-grade').className:'', stats:rep&&rep.querySelector('.nr-stats')?rep.querySelector('.nr-stats').innerText:'', overall:rep&&rep.querySelector('.nr-overall')?rep.querySelector('.nr-overall').innerText:'', hasEnding:!!(rep&&rep.querySelector('[data-act="open-ending"]')), hasNext:!!(rep&&rep.querySelector('[data-act="next"]')), finished:N.finished, snap:window.SimCanteen.save};})()`);
  check(nr.hasRep && nr.finished && nr.grade === 'S' && nr.points === 10 && nr.rows === 3 && nr.badges.length === 3 && nr.badges.every((b) => b === '人类命中') && nr.gradeCls.includes('ng-S') && nr.txt.includes('本夜评级') && nr.stats.includes('人类正确') && nr.stats.includes('T-06 正确') && nr.overall.includes('五夜总评') && !nr.hasEnding && nr.hasNext, '周一夜间评级弹层异常：' + JSON.stringify({ grade: nr.grade, points: nr.points, rows: nr.rows, badges: nr.badges, gradeCls: nr.gradeCls, hasEnding: nr.hasEnding, hasNext: nr.hasNext }).slice(0, 400));
  await shot('18-ch1-night-report.png', 1440, 1500);
  const s4 = nr.snap;
  check(s4.version === 3 && s4.chapters.ch1 && s4.chapters.ch1.finished === true && s4.chapters.ch1.cleared === true && s4.chapters.ch1.attempts === 1 && s4.chapters.ch1.bestGrade === 'S' && s4.chapters.ch1.bestPoints === 10 && s4.chapters.ch1.lastGrade === 'S' && s4.stars.ch1 === lastStars1 && s4.endingSeen === false && s4.endingKey == null && s4.stats.sessions === 4 && s4.stats.submissions === 3 && s4.stats.correct === 3 && s4.stats.questions === totalQ1, '周一结算后存档异常：' + JSON.stringify({ ver: s4.version, rec: s4.chapters.ch1, stars: s4.stars, stats: s4.stats }).slice(0, 420));
  await click('#overlay [data-act="to-map"]'); await sleep(180);
  const m3 = await evalJS(`(()=>{const ck=(id)=>{const b=document.querySelector('.ch-card'+'[data-id="'+id+'"]'); return b ? (b.disabled || b.classList.contains('locked') ? 'locked' : 'open') : 'missing';}; const c1=document.querySelector('.ch-card[data-id="ch1"]'); return {ch1:ck('ch1'),ch2:ck('ch2'),ch3:ck('ch3'),grade:c1?c1.querySelector('.ch-grade')?c1.querySelector('.ch-grade').textContent:'':'', stars:c1?c1.querySelectorAll('.ch-stars .star-on').length:0, top:document.querySelector('.map-top')?document.querySelector('.map-top').innerText:''};})()`);
  check(m3.ch2 === 'open' && m3.ch3 === 'locked' && m3.grade === 'S' && m3.stars === lastStars1 && m3.top.includes('人类检测官 07') && m3.top.includes('星章') && m3.top.includes('/ 15'), '周一夜结算后总览解锁/评级/星章展示异常：' + JSON.stringify(m3).slice(0, 300));
  await shot('19-map-after-ch1.png'); ok(`对抗闯关周一：默认规则 3 单/限时 150s/机器延后 30s 起步·24s·35% → 先在不计时的备菜阶段看完整 8 道公开菜单 → 开始后直接称 3 张封盘盲样 → 每单由玩家从公开菜单手动勾出盲样再提交、抢在 T-06 前命中（后厨核对共 ${totalQ1} 次）→ 本夜评级 S（10/10 分、3 单人类命中）→ 解锁周二；总览展示 S 级与星章；全程不产生任何反馈日志`);

  /* F. 注入前四夜全 S，真实游玩第五章五单 → 五夜全 S → 完美结局「金标准」 */
  const base = { version: 3, tutorialSeen: true, endingSeen: false, endingKey: null, settings: { profile: 'male', roundingMode: 'tenth', seed: 20261220, sound: true }, tests: { t1: { cleared: true }, t2: { cleared: true }, t3: { cleared: true } }, chapters: { ch1: { finished: true, cleared: true, bestGrade: 'S', bestPoints: 10, bestStars: 3 }, ch2: { finished: true, cleared: true, bestGrade: 'S', bestPoints: 10, bestStars: 3 }, ch3: { finished: true, cleared: true, bestGrade: 'S', bestPoints: 10, bestStars: 3 }, ch4: { finished: true, cleared: true, bestGrade: 'S', bestPoints: 10, bestStars: 3 } }, stars: { ch1: 3, ch2: 3, ch3: 3, ch4: 3 }, stats: { sessions: 3, submissions: 3, correct: 3, questions: 0, bowls: 4 } };
  await evalJS(`localStorage.setItem(${JSON.stringify(SAVE_KEY)}, ${JSON.stringify(JSON.stringify(base))}); 1`); await navigate(PAGE_URL);
  await click('[data-act="begin"]'); await sleep(140);
  // 冒烟按真值作答，为了在第五章连续 5 单稳定跑完，临时把对手调成「完全放水 + 不触发异象」；对抗机制另见后续 G 节与单测。
  const ch5Orig = await evalJS(`(()=>{const R=window.DuelCanteen.NIGHT_RULES.ch5; window.__origCh5={machineAcc:R.machineAcc,machineSec:R.machineSec,machineDelaySec:R.machineDelaySec,timeSec:R.timeSec,anomalies:R.anomalies.slice()}; R.machineAcc=0; R.machineSec=999; R.machineDelaySec=0; R.timeSec=600; R.anomalies=[]; return window.__origCh5;})()`);
  check(ch5Orig.machineAcc === 0.9 && ch5Orig.machineSec === 8 && ch5Orig.machineDelaySec === 15 && ch5Orig.timeSec === 240 && ch5Orig.anomalies.length === 6, '恢复用原始第五章规则异常（应为 8s 抢答 · 延迟 15s · 限时 240s · 6 次异象）：' + JSON.stringify(ch5Orig).slice(0, 220));
  const C5s = [0, 1, 2, 3, 4].map((i) => truthOf('ch5', 20261220, i));
  await click('.ch-card[data-id="ch5"]'); await sleep(180);
  const C5 = C5s[0]; check(C5.names.length >= 1 && C5.names.length <= 4, 'ch5 盲样组合份数异常');
  const prep5 = await evalJS(`(()=>{const G=window.SimCanteen.game; const items=[...document.querySelectorAll('.prep-dish')]; const txt=document.querySelector('.term-body').innerText; const idx=items.findIndex(e=>e.innerText.includes('牛肉拉面小')); return {stage:G.stage, count:items.length, noodle:idx>=0?items[idx].innerText:'', txt, hasOrderBar:!!document.querySelector('.order-bar'), timeLeft:G.night.timeLeftMs, limit:600000, delay:G.night.machineDelayMs};})()`);
  check(prep5.stage === 'prep' && prep5.count === 42 && prep5.noodle.includes('牛肉拉面小') && prep5.noodle.includes('¥3.5') && prep5.noodle.includes('200 g') && !prep5.hasOrderBar && prep5.timeLeft === prep5.limit && prep5.txt.includes('备菜阶段 · 不计时') && prep5.txt.includes('全部公开菜单') && prep5.txt.includes('42 道') && prep5.timeLeft === 600000 && prep5.delay === 0, '第五章开局应先进入不计时的备菜阶段并展示完整 42 道公开菜单：' + JSON.stringify({ stage: prep5.stage, count: prep5.count, timeLeft: prep5.timeLeft }).slice(0, 260));
  await click('[data-act="start-weigh"]'); await sleep(180);
  const cw5 = await evalJS(`(()=>{const G=window.SimCanteen.game; const hud=document.querySelector('.duel-hud'); return {stage:G.stage, selected:G.selected, hasResult:!!G.result, hasPost:!!G.hasPost, hasSession:!!G.hasSession, steps:document.querySelectorAll('.term-body .steps .step').length, title:document.querySelector('.term-body .scene-title').textContent, scene:document.querySelector('.game-scene').innerText, txt:document.querySelector('.term-body').innerText, dishCards:document.querySelectorAll('.dish-card').length, orderBar:!!document.querySelector('.order-bar'), hud:hud?hud.innerText:'', n:window.SimCanteen.game.night};})()`);
  check(cw5.stage === 'weigh' && cw5.selected.length === 0 && cw5.dishCards === 0 && cw5.orderBar === false && !cw5.hasResult && !cw5.hasPost && !cw5.hasSession && cw5.steps === 4 && cw5.title.includes('第 1/5 单') && cw5.hud.includes('共 5 单 · 过线 3 单') && cw5.n.totalSamples === 5 && cw5.n.timeLeftMs > 590000 && cw5.n.machineSolveMs === 999000 && cw5.n.machineDelayMs === 0, '备菜结束开始第 1 单后应进入盲样上秤（四步进度、不点单、无后验会话）：' + JSON.stringify({ stage: cw5.stage, steps: cw5.steps, title: cw5.title, n: { total: cw5.n.totalSamples, left: cw5.n.timeLeftMs, m: cw5.n.machineSolveMs, delay: cw5.n.machineDelayMs } }));
  check(cw5.title.includes('复核记录 · 周五') && cw5.scene.includes('已封盘') && !C5.names.some((n) => cw5.scene.includes(n)) && cw5.txt.includes('把盲样放上检测台') && cw5.txt.includes('读取两个数') && !cw5.txt.includes('你为自己') && !cw5.txt.includes('未必等于'), '第五章上秤页盲样封盘或文案异常');
  await shot('20-ch5-weigh-night.png');
  let totalAsked5 = 0;
  for (let k = 0; k < 5; k++) {
    const T = C5s[k];
    if (k > 0) {
      const st = await evalJS(`(()=>{const G=window.SimCanteen.game; return {stage:G.stage, idx:G.night.sampleIndex, overlay:!!document.querySelector('#overlay'), title:document.querySelector('.term-body .scene-title').textContent, scene:document.querySelector('.game-scene').innerText, hc:G.night.humanCorrect};})()`);
      check(st.stage === 'weigh' && st.idx === k && !st.overlay && st.title.includes(`第 ${k + 1}/5 单`) && st.scene.includes('已封盘') && st.hc === k, `周五第 ${k + 1} 单未进入上秤：` + JSON.stringify(st));
    }
    await click('[data-act="weigh"]'); await sleep(240);
    const c5obs = await evalJS(`(()=>{const G=window.SimCanteen.game; return {stage:G.stage, obs:G.obs, truthIdx:G.truthIdx, hasSession:!!G.hasSession, hasResult:!!G.result, overlay:!!document.querySelector('#overlay'), n:window.SimCanteen.game.night};})()`);
    check(c5obs.stage === 'infer' && c5obs.hasSession && !c5obs.hasResult && c5obs.overlay === false && c5obs.truthIdx === T.ti && c5obs.obs && c5obs.obs.mode === 'tenth' && c5obs.obs.amountObs === E.observeAmount(T.priceCents, 'tenth') && typeof c5obs.obs.weightObs === 'number' && Number.isFinite(c5obs.obs.weightObs) && c5obs.n.machineLeftMs > 900000, `第五章第 ${k + 1} 单上秤读数/状态异常：` + JSON.stringify({ stage: c5obs.stage, truthIdx: c5obs.truthIdx, ti: T.ti, obs: c5obs.obs, m: c5obs.n && c5obs.n.machineLeftMs }));
    let pickedFirst = 0, chosen5 = null;
    if (k === 0) {
      const solver5 = await evalJS(`(()=>{const el=document.querySelector('.solver-card'); const b=document.querySelector('.solver-card [data-act="submit-pick"]'); const cards=[...document.querySelectorAll('.solver-card .pick-card')]; const txt=el?el.innerText:''; return {exists:!!el, cards:cards.length, groups:document.querySelectorAll('.solver-card .solver-group').length, leaks:document.querySelectorAll('.cand, [data-act="submit-cand"], #cand-search, .allcands, .post-board').length, submitDisabled:!b||b.disabled, hasKcal:txt.includes('kcal'), txt:txt.slice(0, 260), solverSpans:document.querySelectorAll('#solver .sp-chip').length, termTxt:document.querySelector('.term-body').innerText};})()`);
      check(solver5.exists && solver5.cards === 42 && solver5.groups >= 1 && solver5.leaks === 0 && solver5.submitDisabled && !solver5.hasKcal, '第五章手动作答区应把 42 道公开菜单逐菜列为可勾选项（不显示热量），且无候选组合/直接提交入口：' + JSON.stringify(solver5).slice(0, 360));
      check(solver5.txt.includes('你的作答') && solver5.txt.includes('自己从公开菜单里勾') && solver5.txt.includes('不提供候选') && solver5.txt.includes('42 道菜') && !solver5.termTxt.includes('最可能的整盘组合') && !solver5.termTxt.includes('Top 5') && !solver5.termTxt.includes('就是这份') && !solver5.termTxt.includes('查找全部候选') && !solver5.termTxt.includes('按名称或窗口搜索'), '第五章终端不应再展示任何后验候选组合或全文搜索，只保留手动作答区：' + solver5.txt.slice(0, 240).replace(/\n+/g, ' / '));
      const q5 = await evalJS(`(()=>{const qb=document.querySelector('.question-box'); const cards=[...document.querySelectorAll('.question-box .q-choice')]; const btns=[...document.querySelectorAll('.question-box .q-actions button')].map(b=>b.textContent.trim()); return {txt:qb?qb.innerText:'', cards:cards.length, hot:cards[0]?cards[0].classList.contains('hot'):false, keys:cards.map(c=>c.dataset.key), hasAlt:!!document.querySelector('.question-box [data-act="toggle-alt"]'), oldAnswer:!!document.querySelector('[data-act="answer"]'), btns};})()`);
      check(q5.cards >= 2 && q5.cards <= 3 && q5.hot && q5.keys.every(Boolean) && q5.hasAlt && q5.txt.includes('后厨核对台') && q5.txt.includes('不用你作答') && q5.txt.includes('选哪一问，由你决定') && q5.txt.includes('递给后厨') && q5.txt.includes('信息量') && !q5.oldAnswer && !q5.btns.some((t) => t === '是' || t === '不是'), '第五章推断初始应由后厨核对台摆出 2~3 张可选核对单（首张标信息量最高），不出现玩家作答按钮：' + JSON.stringify(q5).slice(0, 500));
      await shot('20b-ch5-question-night.png', 1440, 1380);
      const scrolled = await evalJS(`(()=>{const tb=document.querySelector('.term-body'); const sc=document.querySelector('.solver-card'); tb.scrollTop=Math.max(0, sc.offsetTop-10); return {top:tb.scrollTop, cardTop:sc.offsetTop, cards:document.querySelectorAll('.solver-card .pick-card').length};})()`);
      check(scrolled.top > 120 && scrolled.cards === 42, '第五章终端的后厨核对台下方应紧接手动作答菜单（可滚动到 42 道菜）');
      await sleep(120);
      await shot('20d-ch5-solver-menu.png', 1440, 1380);
      await evalJS(`(()=>{document.querySelector('.term-body').scrollTop=0; return 1;})()`);
      chosen5 = await evalJS(`(()=>{const cs=[...document.querySelectorAll('.question-box .q-choice')]; const c=cs[1]; return c ? {key:c.dataset.key, text:c.querySelector('.q-choice-q').textContent.replace(/^「|」$/g,''), hot:c.classList.contains('hot')} : null;})()`);
      check(chosen5 && chosen5.hot === false && chosen5.key !== q5.keys[0], '第五章核对台应至少有两张可选核对单');
      await click('.q-choices .q-choice:nth-child(2)'); await sleep(140);
      const pick5 = await evalJS(`(()=>{const G=window.SimCanteen.game; const qb=document.querySelector('.question-box .q-receipt'); return {last:G.lastReply, hist:G.history.slice(), qKey:G.qKey, qListLen:G.qList.length, receipt:qb?qb.innerText:''};})()`);
      check(pick5.last && pick5.last.text === chosen5.text && pick5.hist.length === 1 && pick5.hist[0].text === chosen5.text && pick5.receipt.includes('后厨回执') && pick5.receipt.includes(chosen5.text), '玩家自选第二张核对单后未按该单回执：' + JSON.stringify({ chosen5, last: pick5.last, hist: pick5.hist, receipt: pick5.receipt.slice(0, 160) }));
      ok('第五章互动：玩家绕过推荐，自选核对单「' + chosen5.text + '」递给后厨 → 回执按题回答并盖章');
      await shot('20c-ch5-chosen-card-receipt.png', 1440, 1380);
      pickedFirst = 1;
    }
    const ans = await answerLoop(T, 10);
    const askedThis = pickedFirst + ans.asked; totalAsked5 += askedThis;
    await pickSolution(T.names, `周五第 ${k + 1} 单`);
    const r = await evalJS(`(()=>{const G=window.SimCanteen.game; const N=G.night; const o=document.querySelector('#overlay'); return {stage:G.stage, idx:N.sampleIndex, sampleDone:N.sampleDone, finished:N.finished, total:N.totalSamples, outcome:N.outcomes[N.sampleIndex], hc:N.humanCorrect, mc:N.machineCorrect, hw:N.humanWrong, truth:G.result&&G.result.truth, guess:G.result&&G.result.guess, stars:G.result&&G.result.stars, machineWin:!!(G.result&&G.result.machineWin), mTitle:o&&o.querySelector('.m-title')?o.querySelector('.m-title').textContent:'', award:!!(o&&o.querySelector('.star-award')), nutri:!!(o&&o.querySelector('.nutri-top')), txt:o?o.innerText:'', finishBtn:!!(o&&o.querySelector('[data-act="finish-night"]')), nextBtn:!!(o&&o.querySelector('.m-actions [data-act="result-close"]')), btns:[...document.querySelectorAll('#overlay button')].map(b=>(b.dataset.act||'')+':'+b.textContent.trim())};})()`);
    check(r.stage === 'result' && r.idx === k && r.sampleDone && r.outcome === 'human' && r.hc === k + 1 && r.hw === 0 && r.mc === 0 && !r.machineWin && r.truth.join('+') === T.names.join('+') && r.guess.join('+') === T.names.join('+') && r.mTitle.includes('本单命中') && r.award && r.nutri && r.txt.includes('确定营养分析') && !r.txt.includes('你为自己点的'), `第五章第 ${k + 1} 单结果异常：` + JSON.stringify({ stage: r.stage, outcome: r.outcome, mTitle: r.mTitle, hc: r.hc, mc: r.mc }).slice(0, 300));
    if (k === 0) {
      await shot('22-ch5-result-card.png', 1440, 1200);
    }
    if (k < 4) {
      check(r.nextBtn && !r.finishBtn, `第五章第 ${k + 1} 单应显示继续下一单按钮`);
      await click('#overlay .m-actions [data-act="result-close"]'); await sleep(180);
    } else {
      check(r.finishBtn && !r.nextBtn, '第五章最后一单应显示「本夜已结束 · 查看本夜评级」按钮：' + JSON.stringify({ idx: r.idx, total: r.total, finished: r.finished, sampleDone: r.sampleDone, btns: r.btns }));
    }
  }
  await click('#overlay [data-act="finish-night"]'); await sleep(220);
  const fNr = await evalJS(`(()=>{const o=document.querySelector('#overlay'); const rep=o&&o.querySelector('.night-report'); const G=window.SimCanteen.game; const N=G.night; return {hasRep:!!rep, grade:N.result&&N.result.grade, points:N.result&&N.result.points, txt:rep?rep.innerText:'', gradeCls:rep&&rep.querySelector('.nr-grade')?rep.querySelector('.nr-grade').className:'', rows:rep?rep.querySelectorAll('.nr-row').length:0, overall:rep&&rep.querySelector('.nr-overall')?rep.querySelector('.nr-overall').innerText:'', hasEnding:!!(rep&&rep.querySelector('[data-act="open-ending"]')), snap:window.SimCanteen.save};})()`);
  check(fNr.hasRep && fNr.grade === 'S' && fNr.points === 10 && fNr.rows === 5 && fNr.gradeCls.includes('ng-S') && fNr.overall.includes('五夜总评') && fNr.overall.includes('五夜全 S') && fNr.overall.includes('50 / 50') && fNr.hasEnding && fNr.snap.chapters.ch5 && fNr.snap.chapters.ch5.bestGrade === 'S' && fNr.snap.chapters.ch5.cleared === true && fNr.snap.endingKey === 'perfect' && fNr.snap.endingSeen === false, '第五章夜间评级/五夜总评异常：' + JSON.stringify({ grade: fNr.grade, pts: fNr.points, rows: fNr.rows, hasEnding: fNr.hasEnding, key: fNr.snap.endingKey, seen: fNr.snap.endingSeen, ch5: fNr.snap.chapters.ch5, overall: fNr.overall }).slice(0, 420));
  await shot('24-ch5-night-report.png', 1440, 1500);
  await click('#overlay [data-act="open-ending"]'); await sleep(180);
  const endInfo = await evalJS(`(()=>{const el=document.querySelector('#overlay .ending'); return {cls:el?el.className:'', txt:el?el.innerText:'', grades:[...document.querySelectorAll('#overlay .eg-item')].map(e=>e.innerText).join('|'), hasClose:!!document.querySelector('#overlay [data-act="ending-close"]')};})()`);
  check(endInfo.cls.includes('tone-perfect') && endInfo.txt.includes('金标准 · 人类检测官') && endInfo.txt.includes('五夜全 S') && endInfo.txt.includes('50 / 50') && endInfo.txt.includes('T-06 已升级') && endInfo.txt.includes('样本来源：07') && endInfo.hasClose, '完美结局「金标准」未按五夜全 S 触发：' + JSON.stringify({ cls: endInfo.cls, txt: endInfo.txt.slice(0, 200) }));
  await shot('25-ending-perfect.png', 1440, 1700);
  await click('#overlay [data-act="ending-close"]'); await sleep(160);
  const afterEnd = await evalJS(`(()=>{const s=JSON.parse(localStorage.getItem(${JSON.stringify(SAVE_KEY)})); const banner=document.querySelector('#screen-map .ending-banner'); return {endingSeen:s.endingSeen, endingKey:s.endingKey, ch5:s.chapters.ch5, stats:s.stats, banner:banner?banner.innerText:'', top:document.querySelector('.map-top').innerText, grade:s.chapters.ch5&&s.chapters.ch5.bestGrade};})()`);
  check(afterEnd.endingSeen === true && afterEnd.endingKey === 'perfect' && afterEnd.grade === 'S' && afterEnd.ch5.cleared === true && afterEnd.stats.sessions === 4 && afterEnd.stats.submissions === 8 && afterEnd.stats.correct === 8 && afterEnd.banner.includes('五夜总评') && afterEnd.banner.includes('特级') && afterEnd.banner.includes('五夜全 S') && afterEnd.top.includes('总评'), '完美结局通关状态未持久化或总览横幅异常：' + JSON.stringify(afterEnd).slice(0, 420));
  await shot('26-map-perfect.png');
  ok(`对抗闯关第五章：5 单·限时 600s（冒烟临时调弱机器）→ 不点单直接称 5 张封盘盲样 → 终端不列任何候选/直接提交，每单从 42 道公开菜单手动勾出盲样再提交 → 首单玩家自选核对单并逐条核验后厨回执（全夜共 ${totalAsked5} 次）→ 5 单全命中且零误判、机器 0 分 → 第五章 S（10/10）→ 五夜全 S 触发完美结局「金标准」；endingSeen/endingKey 已持久化；全程不产生任何反馈/上报记录`);
  // 恢复 ch5 原始规则（避免影响后续设置弹层/刷新/地图展示中的默认文案）
  await evalJS(`(()=>{const R=window.DuelCanteen.NIGHT_RULES.ch5; const o=window.__origCh5; R.machineAcc=o.machineAcc; R.machineSec=o.machineSec; R.machineDelaySec=o.machineDelaySec; R.timeSec=o.timeSec; R.anomalies=o.anomalies; return 1;})()`);

  /* G. 设置弹层（保留人群/取整/音效/种子；无任何开发者反馈入口） */
  await click('#screen-map [data-act="open-settings"]'); await sleep(120);
  const setInfo = await evalJS(`({seed:!!document.querySelector('#overlay [data-setting="seed"]'), sigma:!!document.querySelector('#overlay [data-setting="sigma"]'), rounding: document.querySelector('#overlay [data-setting="roundingMode"]') ? document.querySelector('#overlay [data-setting="roundingMode"]').value : null, txt:document.querySelector('#overlay .modal')?document.querySelector('#overlay .modal').innerText:''})`);
  check(setInfo.seed && !setInfo.sigma && setInfo.rounding === 'tenth' && setInfo.txt.includes('默认精确到 0.1 元') && setInfo.txt.includes('¥7.5 就读作 ¥7.5') && setInfo.txt.includes('¥7.5 读作 ¥8') && !setInfo.txt.includes('开发者反馈') && !setInfo.txt.includes('反馈日志') && !setInfo.txt.includes('匿名接收地址') && setInfo.txt.includes('闯关周二至周五') && setInfo.txt.includes('备菜') && setInfo.txt.includes('30/26/22/18/15') && setInfo.txt.includes('不记录也不向任何服务器发送游玩数据'), '设置弹层内容异常：' + JSON.stringify({ seed: setInfo.seed, sigma: setInfo.sigma, rounding: setInfo.rounding }));
  await shot('27-settings.png');
  await evalJS(`(()=>{const el=document.querySelector('#overlay [data-setting="roundingMode"]'); el.value='round'; el.dispatchEvent(new Event('change',{bubbles:true})); return 1;})()`); await sleep(100);
  check(await evalJS(`window.SimCanteen.save.settings.roundingMode === 'round'`), '设置切换到「四舍五入到元」失败');
  await evalJS(`(()=>{const el=document.querySelector('#overlay [data-setting="roundingMode"]'); el.value='tenth'; el.dispatchEvent(new Event('change',{bubbles:true})); return 1;})()`); await sleep(100);
  check(await evalJS(`window.SimCanteen.save.settings.roundingMode === 'tenth'`), '设置切回「精确到 0.1 元」失败');
  await click('#overlay [data-act="set-profile"][data-v="female"]'); await sleep(100);
  check(await evalJS(`window.SimCanteen.save.settings.profile === 'female' && !!document.querySelector('#overlay .set-row')`), '设置切换参考人群失败');
  await click('#overlay [data-act="set-profile"][data-v="male"]'); await sleep(100);
  check(await evalJS(`window.SimCanteen.save.settings.profile === 'male'`), '设置切回男性失败');
  // 操作音效开关：默认开 → 点击关闭 → 再点击开启，按钮文案与存档同步
  const snd0 = await evalJS(`(()=>{const s=window.SimCanteen.save.settings; const b=document.querySelector('#overlay [data-act="toggle-sound"]'); return {sound:s.sound, txt:b?b.innerText:''};})()`);
  check(snd0.sound === true && snd0.txt.includes('音效：开') && snd0.txt.includes('🔊'), '设置默认操作音效状态或按钮文案异常：' + JSON.stringify(snd0));
  await click('#overlay [data-act="toggle-sound"]'); await sleep(110);
  const snd1 = await evalJS(`(()=>{const s=window.SimCanteen.save.settings; const b=document.querySelector('#overlay [data-act="toggle-sound"]'); return {sound:s.sound, txt:b?b.innerText:''};})()`);
  check(snd1.sound === false && snd1.txt.includes('音效：关') && snd1.txt.includes('🔇'), '关闭操作音效后存档或按钮未同步：' + JSON.stringify(snd1));
  await click('#overlay [data-act="toggle-sound"]'); await sleep(110);
  const snd2 = await evalJS(`(()=>{const s=window.SimCanteen.save.settings; const b=document.querySelector('#overlay [data-act="toggle-sound"]'); return {sound:s.sound, txt:b?b.innerText:''};})()`);
  check(snd2.sound === true && snd2.txt.includes('音效：开') && snd2.txt.includes('🔊'), '重新开启操作音效后存档或按钮未同步：' + JSON.stringify(snd2));
  await click('#overlay [data-act="close-overlay"]'); await sleep(100);
  /* H. 刷新持久化 + 无任何反馈/上报残留 */
  await navigate(PAGE_URL);
  check(await evalJS(`!!document.querySelector('#screen-boot')`), '刷新后未回到启动屏');
  await click('[data-act="begin"]'); await sleep(140);
  const m4 = await evalJS(`(()=>{const s=window.SimCanteen.save; const C=window.SimCanteen; const keys=Object.keys(localStorage); return {ending:s.endingSeen, key:s.endingKey, cleared:s.chapters.ch5&&s.chapters.ch5.cleared, sessions:s.stats.sessions, correct:s.stats.correct, hasReporter:typeof window.SimReporter!=='undefined', hasFeedback:!!C.feedback, hasReports:!!C.reports, hasDevBtn:!!document.querySelector('[data-act="open-dev"]'), keys, feedbackKeys:keys.filter(k=>k.startsWith('sim_canteen_feedback')||k.startsWith('sim_canteen_report')||k.startsWith('sim_canteen_player'))};})()`);
  check(m4.ending && m4.key === 'perfect' && m4.cleared && m4.sessions === 4 && m4.correct === 8 && !m4.hasReporter && !m4.hasFeedback && !m4.hasReports && !m4.hasDevBtn && m4.feedbackKeys.length === 0, '刷新后完美结局进度丢失或仍残留反馈/上报模块：' + JSON.stringify(m4).slice(0, 420));
  await shot('28-after-reload.png');
  ok('刷新后完美结局进度（endingSeen / endingKey / 五夜通关 / 统计）完整保留；页面、SimCanteen 与 localStorage 均无任何反馈日志、上报模块或上报队列残留');

  /* I. 回归：旧存档迁移（取整设置）+ 拉面大小份价格勘误与 ¥7.5 读数 */
  const legacy = { tutorialSeen: true, endingSeen: true, settings: { profile: 'male', roundingMode: 'round', seed: 20261220 }, tests: { t1: { cleared: true }, t2: { cleared: true }, t3: { cleared: true } }, chapters: { ch1: { cleared: true }, ch2: { cleared: true }, ch3: { cleared: true }, ch4: { cleared: true }, ch5: { cleared: true } }, stats: { sessions: 3, submissions: 2, correct: 2, questions: 0, bowls: 5 } };
  await evalJS(`localStorage.setItem(${JSON.stringify(SAVE_KEY)}, ${JSON.stringify(JSON.stringify(legacy))}); 1`); await navigate(PAGE_URL);
  await click('[data-act="begin"]'); await sleep(160);
  const mig1 = await evalJS(`(()=>{const s=window.SimCanteen.save; return {version:s.version, rounding:s.settings.roundingMode, screen:!!document.querySelector('#screen-map')};})()`);
  check(mig1.version === 3 && mig1.rounding === 'tenth' && mig1.screen === true, '旧版存档未迁移为 version 3 + 精确到 0.1 元：' + JSON.stringify(mig1));
  await click('#screen-map [data-act="open-settings"]'); await sleep(100);
  await evalJS(`(()=>{const el=document.querySelector('#overlay [data-setting="roundingMode"]'); el.value='round'; el.dispatchEvent(new Event('change',{bubbles:true})); return 1;})()`); await sleep(100);
  const mig2 = await evalJS(`(()=>{const raw=JSON.parse(localStorage.getItem(${JSON.stringify(SAVE_KEY)})); return {version:raw.version, rounding:raw.settings.roundingMode, mem:window.SimCanteen.save.settings.roundingMode};})()`);
  check(mig2.version === 3 && mig2.rounding === 'round' && mig2.mem === 'round', '手动选回四舍五入到元后未按 version 3 持久化：' + JSON.stringify(mig2));
  await click('#overlay [data-act="close-overlay"]'); await sleep(100);
  await navigate(PAGE_URL); await click('[data-act="begin"]'); await sleep(160);
  const mig3 = await evalJS(`({version:window.SimCanteen.save.version, rounding:window.SimCanteen.save.settings.roundingMode})`);
  check(mig3.version === 3 && mig3.rounding === 'round', '手动选择的四舍五入到元在刷新后被错误迁移：' + JSON.stringify(mig3));
  await click('#screen-map [data-act="open-settings"]'); await sleep(100);
  await evalJS(`(()=>{const el=document.querySelector('#overlay [data-setting="roundingMode"]'); el.value='tenth'; el.dispatchEvent(new Event('change',{bubbles:true})); return 1;})()`); await sleep(100);
  await click('#overlay [data-act="close-overlay"]'); await sleep(100);
  check(await evalJS(`window.SimCanteen.save.settings.roundingMode === 'tenth'`), '未切回精确到 0.1 元');
  ok('旧版存档（roundingMode=round）加载后自动迁移为 version 3 + tenth；玩家手动选回 round 则按 version 3 保留、刷新不再被覆盖');

  await click('[data-act="start"][data-id="t2"]'); await sleep(200);
  await pickNames(['牛肉拉面小', '牛肉拉面大']); await sleep(80);
  const nod = await evalJS(`(()=>{const G=window.SimCanteen.game; const txt=(n)=>{const c=document.querySelector('.dish-card[data-name="'+n+'"]'); return c?c.innerText:'';}; const bar=document.querySelector('.order-bar'); return {sel:G.selected.slice(), smallCard:txt('牛肉拉面小'), bigCard:txt('牛肉拉面大'), bar:bar?bar.innerText:'', mode:G.obs?G.obs.mode:null};})()`);
  check(nod.sel.join('+') === '牛肉拉面小+牛肉拉面大' && nod.smallCard.includes('¥3.5') && nod.bigCard.includes('¥4.0') && !nod.smallCard.includes('¥4.0') && !nod.bigCard.includes('¥3.5') && nod.bar.includes('已选 2 份') && nod.bar.includes('菜单标价合计 ¥7.5'), '拉面大小份标价展示或合计异常：' + JSON.stringify(nod).slice(0, 360));
  await handoffAndWeigh();
  const dN = await readResult();
  check(dN.stage === 'result' && dN.experiment === true && dN.obs && dN.obs.mode === 'tenth' && dN.obs.amountObs === 75 && dN.obs.weightObs === 400, '拉面回归上秤读数异常：' + JSON.stringify(dN.obs));
  check(dN.feedback && dN.feedback.input && dN.feedback.input.amountText === '¥7.5' && dN.feedback.input.amountObs === 75 && dN.feedback.input.mode === 'tenth' && dN.feedback.input.weightText === '400.0 g' && dN.overlayTxt.includes('¥7.5'), '拉面回归检测端反馈金额读数不是 ¥7.5：' + JSON.stringify(dN.feedback && dN.feedback.input));
  const nfbN = nodeDetect('t2', dN.obs);
  check(deepClose(nfbN.input, dN.feedback.input) && deepClose(nfbN.recognition, dN.feedback.recognition) && nfbN.nutrition.kind === dN.feedback.nutrition.kind && (nfbN.nutrition.kind !== 'confirmed' || nfbN.nutrition.result.score === dN.feedback.nutrition.result.score), '拉面回归：浏览器检测端反馈与 Node 仅读数复算不一致');
  const metaN = await evalJS(`(()=>{const D=window.__SIM_DATA__; const a=D.dishes['牛肉拉面小'], b=D.dishes['牛肉拉面大']; return {sp:a.priceCents, bp:b.priceCents, fixes:D.meta.priceFixes};})()`);
  check(metaN.sp === 350 && metaN.bp === 400 && Array.isArray(metaN.fixes) && metaN.fixes.some((f) => f.small === '牛肉拉面小' && f.big === '牛肉拉面大' && f.before['牛肉拉面小'] === 4 && f.after['牛肉拉面小'] === 3.5), '数据层拉面价格勘误未生效：' + JSON.stringify(metaN).slice(0, 260));
  await shot('28-noodle-7.5-feedback.png', 1440, 1750);
  await click('#overlay [data-act="result-close"]'); await sleep(100);
  ok('拉面回归：菜单卡「牛肉拉面小 ¥3.5 / 牛肉拉面大 ¥4.0」，合计 ¥7.5 → 上秤读数 ¥7.5（amountObs=75，mode=tenth），重量 400.0g；检测端仅凭两数反馈且与 Node 独立复算一致；meta.priceFixes 已记录勘误');

  check(errors.length === 0, '控制台报错：\n' + errors.join('\n'));
  ok('全程控制台 0 个错误/异常；截图输出到 eval/shots/');
} catch (e) {
  failed = e;
  console.error('\n✗ 冒烟测试失败：' + (e && e.stack || e));
  try { if (errors.length) console.error('已收集的控制台错误：\n' + errors.join('\n')); const { data } = await send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(SHOTS, 'FAIL.png'), Buffer.from(data, 'base64')); } catch { /* 清理阶段忽略 */ }
} finally {
  try { if (ws) { ws.onclose = null; ws.close(); } } catch { /* 忽略 */ }
  try { chrome.kill('SIGKILL'); } catch { /* 忽略 */ }
  await sleep(350);
  try { fs.rmSync(userDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 120 }); } catch { /* 忽略临时目录清理失败 */ }
  process.exit(failed ? 1 : 0);
}
