// 派生数据构建：只读原表 → data/bundle.js（浏览器 file:// 可直接读取）
// 用法：node tools/build_data.mjs
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'); // 本项目根目录（st/模拟食堂）
const SRC = process.env.CANTEEN_SRC || '/Users/hefan/Desktop/食堂';            // 原始数据所在仓库（只读）
const OUT_DIR = path.join(ROOT, 'data');
const RAW_FILES = [
  'data/dishes.csv', 'data/dish_price.csv', 'data/dish_window.csv',
  'data/menu_20261123-20261127.json', 'web/data/nutrition.json', 'data/dish_list.csv',
];

function parseCSV(text) {
  const rows = []; let row = []; let cur = ''; let q = false;
  const s = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === '"') { if (s[i + 1] === '"') { cur += '"'; i++; } else q = false; }
      else cur += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(cur); cur = ''; }
    else if (c === '\n') { row.push(cur); cur = ''; rows.push(row); row = []; }
    else if (c !== '\r') cur += c;
  }
  if (cur.length || row.length) { row.push(cur); rows.push(row); }
  const header = rows.shift();
  return rows.filter(r => r.length > 1).map(r => Object.fromEntries(header.map((h, i) => [h.trim(), (r[i] ?? '').trim()])));
}

const sha256 = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const hashes = Object.fromEntries(RAW_FILES.map(f => [f, sha256(path.join(SRC, f))]));

const dishesRows = parseCSV(fs.readFileSync(path.join(SRC, 'data/dishes.csv'), 'utf8'));
const priceRows = parseCSV(fs.readFileSync(path.join(SRC, 'data/dish_price.csv'), 'utf8'));
const winRows = parseCSV(fs.readFileSync(path.join(SRC, 'data/dish_window.csv'), 'utf8'));
const menu = JSON.parse(fs.readFileSync(path.join(SRC, 'data/menu_20261123-20261127.json'), 'utf8'));

const FLAGS = { soup: 1, rice: 2, noodle: 4, meat: 8, veg: 16, fried: 32, staple: 64, egg: 128, fruit: 256, drink: 512 };
function dishAttrs(name, category) {
  const staple = category === '主食/饭面';
  const rice = staple && /饭|米线/.test(name);
  const noodle = staple && !rice;
  return {
    soup: category === '汤粥/带馅', rice, noodle, meat: category === '荤菜', veg: category === '素菜',
    fried: category === '炸烤类', staple, egg: category === '蛋类', fruit: category === '水果', drink: category === '饮品',
  };
}
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };

const dishes = {};
for (const r of dishesRows) {
  const attrs = dishAttrs(r.dish, r.category);
  let flags = 0; for (const k of Object.keys(FLAGS)) if (attrs[k]) flags |= FLAGS[k];
  dishes[r.dish] = {
    name: r.dish, category: r.category,
    weight: num(r.portion_g), appearCount: num(r.appear_count),
    kcal: num(r.kcal_portion), protein: num(r.protein_g_portion), fat: num(r.fat_g_portion),
    carb: num(r.carb_g_portion), fiber: num(r.fiber_g_portion),
    va: num(r.va_ug_100g) * num(r.portion_g) / 100, vc: num(r.vc_mg_100g) * num(r.portion_g) / 100,
    ca: num(r.calcium_mg_100g) * num(r.portion_g) / 100, fe: num(r.iron_mg_100g) * num(r.portion_g) / 100,
    zn: num(r.zinc_mg_100g) * num(r.portion_g) / 100, na: num(r.sodium_mg_100g) * num(r.portion_g) / 100,
    flags, attrs,
  };
}
for (const r of priceRows) {
  if (!dishes[r.dish]) throw new Error('价格表中有未知菜品: ' + r.dish);
  dishes[r.dish].priceCents = Math.round(num(r.price) * 100);
  dishes[r.dish].priceYuan = num(r.price);
}

// 源表勘误（只在派生层修正，不改只读原始文件）：
// dish_price.csv 中「牛肉拉面小」¥4.0 比「牛肉拉面大」¥3.5 还贵，属于大小份价格录入颠倒。
// 通用规则：同一菜品同时存在「小 / 大」两档，且小份价格高于大份时，交换两档价格并记入 meta.priceFixes。
const priceFixes = [];
for (const name of Object.keys(dishes)) {
  if (!name.endsWith('小')) continue;
  const big = name.slice(0, -1) + '大';
  if (dishes[big] && dishes[name].priceCents > dishes[big].priceCents) {
    const smallCents = dishes[name].priceCents, bigCents = dishes[big].priceCents;
    dishes[name].priceCents = bigCents; dishes[name].priceYuan = bigCents / 100;
    dishes[big].priceCents = smallCents; dishes[big].priceYuan = smallCents / 100;
    priceFixes.push({
      small: name, big,
      reason: '源表小份标价高于大份，判定为大小份价格录入颠倒；派生时交换两档价格',
      before: { [name]: smallCents / 100, [big]: bigCents / 100 },
      after: { [name]: bigCents / 100, [big]: smallCents / 100 },
    });
  }
}

// 每个 餐次|楼层|星期 的主窗口菜集合
const primaryMap = {};
for (const r of winRows) {
  if (String(r.is_primary) !== '1') continue;
  for (const wd of String(r.days_on_menu).split('|')) {
    const k = `${r.meal}|${r.floor}|${wd}`;
    (primaryMap[k] = primaryMap[k] || new Set()).add(r.dish);
  }
}

const days = menu.meals[0].dates;
const weekdays = menu.meals[0].days;
const menus = {};
for (const m of menu.meals) {
  for (let di = 0; di < days.length; di++) {
    const date = days[di], wd = weekdays[di];
    const windows = [];
    const set = new Set();
    for (const w of m.windows) {
      const list = (w.dishes_by_day[wd] || []).slice();
      windows.push({ name: w.window, id: w.window_id, dishes: list });
      list.forEach(d => set.add(d));
    }
    for (const d of set) if (!dishes[d]) throw new Error('菜单中有未知菜品: ' + d);
    const key = `${date}|${m.meal}|${m.floor}`;
    menus[key] = {
      key, date, weekday: wd, meal: m.meal, floor: m.floor,
      windows, dishes: [...set],
      primary: [...(primaryMap[`${m.meal}|${m.floor}|${wd}`] || [])].filter(d => set.has(d)),
    };
  }
}

// 教学/测试用派生菜池（全部取自真实菜单，仅做子集，不修改原数据）
const lunch1 = menus['2026-11-23|午餐|一层'];
const friedWindowDishes = new Set();
for (const w of lunch1.windows) if (w.name === '炸食一号') w.dishes.forEach(d => friedWindowDishes.add(d));
const lunch1Nofry = lunch1.dishes.filter(d => !friedWindowDishes.has(d) && dishes[d].category !== '炸烤类' && !dishes[d].attrs.fried);
const testExtra = ['扬州狮子头', '酸菜鱼', '咖喱鸡肉饭', '牛肉面', '黑椒鳕鱼', '番茄焗饭'];
for (const d of testExtra) if (!dishes[d]) throw new Error('跨楼层菜池缺失: ' + d);
const tutorial8 = ['牛肉拉面小', '炒方便面', '清蒸鱼', '水饺', '秘制鸭翅根', '薯香梅花丁', '香菇菜心', '清汤汆丸子'];
for (const d of tutorial8) if (!lunch1Nofry.includes(d)) throw new Error('入门菜池缺失: ' + d);

const bundle = {
  meta: {
    title: '模拟食堂 · 食秤复核员', week: menu.menu_week, days, weekdays,
    generatedBy: 'tools/build_data.mjs（只读派生，不改原表；价格倒挂的源表勘误见 priceFixes）', sourceHashes: hashes,
    priceFixes,
    facts: {
      benchmark: '全楼层当日菜单枚举1~4道不重复菜，金额取整到元+重量±10g：唯一率0.00%~0.36%，平均候选48~1641个；金额精确到0.1元时唯一率仍仅0.06%~5.7%。',
      tutorial: '限定8道菜、固定点2道、取整到元+±10g：唯一率42.9%，平均候选2.0个。',
    },
  },
  dishes, menus,
  pools: { tutorial8, lunch1Nofry, testExtra, testCross: [...lunch1Nofry, ...testExtra] },
};
fs.mkdirSync(OUT_DIR, { recursive: true });
const out = '/* 自动生成，请勿手改；运行 node tools/build_data.mjs 重新生成 */\n' +
  'globalThis.__SIM_DATA__ = ' + JSON.stringify(bundle) + ';\n' +
  "if (typeof module !== 'undefined' && module.exports) module.exports = globalThis.__SIM_DATA__;\n";
fs.writeFileSync(path.join(OUT_DIR, 'bundle.js'), out);
console.log('bundle.js', (out.length / 1024).toFixed(0) + 'KB', 'dishes', Object.keys(dishes).length,
  'menus', Object.keys(menus).length, 'lunch1Nofry', lunch1Nofry.length, 'testCross', bundle.pools.testCross.length);
console.log('tutorial8', tutorial8.length, 'extra', testExtra.length);
if (priceFixes.length) console.log('priceFixes', JSON.stringify(priceFixes));
