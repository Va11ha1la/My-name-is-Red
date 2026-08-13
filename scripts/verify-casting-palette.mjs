/**
 * 调色板验收：这些颜色在**成片**里会读成红、墨还是纸？
 *
 * ── 为什么需要这一条 ──
 * 本项目的画面走黑白红三色化后端（`src/npr.js`）。那个 pass 不是滤镜，
 * 它会把 `r - max(g,b)` 不够大的像素**整个去饱和**。所以「在 settings 里填了
 * 一个好看的颜色」和「玩家看得到这个颜色」是两回事：
 *   - 上游的青蓝冰（#8adaff）红边距是负的 → 判成无彩色 → 亮度顶格 → 一片死白
 *   - 上游的棕色石头（#6b5744）红边距 0.08 → 同样判成无彩色 → 落进暗档 → 一坨黑
 * 这正是「Earth 太黑了」「冰晶全白」的成因，两者是同一个机制。
 *
 * 肉眼在 hex 上判断不了这件事（#7a1f14 够红吗？#a83a28 呢？），
 * 所以这里直接用**着色器的那套算式**复算，阈值 import 自 `npr.js` 的
 * `NPR_TONE` —— 一个源。三色化的手感哪天重调，这里的判据跟着一起变。
 *
 * ── 另外两件只有脚本能抓的事 ──
 * 1. hex 合法性。`#c2built` 这种手滑不会报错：THREE.Color 收到非法字符串
 *    只在 console 里 warn 一句，然后**静默变黑**。改了几十个颜色，
 *    靠翻页是看不出来的。
 * 2. 颜色键有没有被改名改丢。材质里 `getColor(c.colorRockCrown)` 拿到
 *    undefined 同样是静默变黑。
 *
 * 用法: node scripts/verify-casting-palette.mjs
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { settings as linear } from "../src/casting/linear/config/settings.js";
import { settings as avatar } from "../src/casting/avatar/config/settings.js";
import { NPR_TONE } from "../src/npr.js";

const HEX = /^#[0-9a-fA-F]{6}$/;

/** sRGB → 线性。three 在构造 Color 时就做了这一步，而 NPR pass 读的是线性值。 */
const toLinear = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);

/**
 * 把一个 hex 走一遍 npr.js 里的三色化判据。
 *
 * 返回的 `redness` 就是着色器里那个同名变量：1 = 完全留红，0 = 完全去饱和。
 * `tone` 是去饱和后落在哪一档（0 = 墨，1 = 纸）。
 */
function classify(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => toLinear(parseInt(hex.slice(i, i + 2), 16) / 255));
  const sat = Math.max(r, g, b) - Math.min(r, g, b);
  const margin = r - Math.max(g, b);
  const redness = sat >= NPR_TONE.satFloor
    ? Math.min(1, Math.max(0, margin * NPR_TONE.redGain))
    : 0;
  const raw = 0.299 * r + 0.587 * g + 0.114 * b;
  const lum = Math.min(1, raw * NPR_TONE.lumGain);
  return { redness, luminance: raw, tone: Math.round(lum * NPR_TONE.steps) / NPR_TONE.steps };
}

let failed = false;
const fail = (message) => { console.error(`✗ ${message}`); failed = true; };

/* ── 1. 每个颜色键都得是合法 hex，且键本身存在 ── */
const blocks = [
  ["linear.ice", linear.ice], ["linear.glacier", linear.glacier],
  ["linear.thunder", linear.thunder], ["linear.meteor", linear.meteor],
  ["linear.beam", linear.beam], ["linear.snare", linear.snare],
  ["avatar.earth", avatar.earth], ["avatar.fire", avatar.fire],
  ["avatar.water", avatar.water], ["avatar.wind", avatar.wind],
];
let scanned = 0;
for (const [name, block] of blocks) {
  for (const [key, value] of Object.entries(block ?? {})) {
    if (!/^color|Color$/.test(key) && !key.endsWith("Color")) continue;
    scanned += 1;
    if (typeof value !== "string" || !HEX.test(value)) {
      fail(`${name}.${key} 不是合法的 #rrggbb: ${JSON.stringify(value)}`);
    }
  }
}
console.log(`${failed ? "✗" : "✓"} ${scanned} 个颜色键全部是合法 hex`);

/* ── 2. 材质真正读的键必须存在 ──
 * 缺一个的话 getColor(undefined) 会静默变黑，画面上看起来像"这一层没做"。 */
const REQUIRED = {
  "avatar.earth": ["colorRock", "colorRockDark", "colorRockCrown", "lightColor"],
  "linear.ice": ["colorDeep", "colorIce", "colorRim", "colorCore"],
  "linear.glacier": ["colorGlass", "colorEdge", "colorPrismA", "colorPrismB", "colorCore", "colorTip"],
};
for (const [name, keys] of Object.entries(REQUIRED)) {
  const block = blocks.find(([n]) => n === name)?.[1];
  for (const key of keys) {
    if (typeof block?.[key] !== "string") fail(`${name}.${key} 缺失 —— 材质会拿到 undefined 并静默变黑`);
  }
}

/* `charHeight` / `charBase` 是宿主为「上黑下红」新加的，不是颜色但同样会
   静默失效：undefined 传进 uniform 会让整条渐变塌成 NaN。 */
for (const key of ["charHeight", "charBase", "emberGlow"]) {
  if (typeof avatar.earth?.[key] !== "number") fail(`avatar.earth.${key} 缺失或不是数字`);
}
console.log(`${failed ? "✗" : "✓"} 材质读取的颜色键与渐变参数齐全`);

/* ── 3. Earth：上黑下红 ──
 * 判据分两头，缺一不可 —— 只判"下面红"的话，把顶盖也调成红同样能通过，
 * 而那就不是用户要的效果了。 */
console.log("");
console.log("── Earth 上黑下红 ──");
{
  const low = classify(avatar.earth.colorRock);
  const crown = classify(avatar.earth.colorRockCrown);
  const deep = classify(avatar.earth.colorRockDark);

  const lowOk = low.redness >= 0.6;
  console.log(`${lowOk ? "✓" : "✗"} 下层 colorRock ${avatar.earth.colorRock} 红度 ${low.redness.toFixed(2)}（要 ≥0.60）`);
  if (!lowOk) failed = true;

  // 顶盖要同时满足"不留红"和"够暗"：只暗不去饱和的话会读成暗红而不是墨
  const crownOk = crown.redness <= 0.15 && crown.tone <= 0.2;
  console.log(`${crownOk ? "✓" : "✗"} 上层 colorRockCrown ${avatar.earth.colorRockCrown} 红度 ${crown.redness.toFixed(2)}（要 ≤0.15）· 明度档 ${crown.tone.toFixed(1)}（要 ≤0.2）`);
  if (!crownOk) failed = true;

  const contrast = low.redness - crown.redness;
  const contrastOk = contrast >= 0.6;
  console.log(`${contrastOk ? "✓" : "✗"} 上下红度落差 ${contrast.toFixed(2)}（要 ≥0.60，否则整体读成一个颜色）`);
  if (!contrastOk) failed = true;

  const deepOk = deep.tone < low.tone;
  console.log(`${deepOk ? "✓" : "✗"} colorRockDark 比 colorRock 暗（层理才有对比）`);
  if (!deepOk) failed = true;

  /* ── 混合后的中值亮度 ──
   * 这一条是 Earth 这次真正的坑。材质里是
   *   mix(colorRockDark, colorRock, strata * 0.6 + grain * 0.5)
   * 两个噪声的期望值让大部分表面落在 t≈0.55 —— 画面上看到的是这两个颜色
   * 的**中值**，不是 colorRock 本身。所以"colorRock 够红够亮"完全不足以
   * 保证石头不黑：第一版两个端点各自看着都行，中值亮度只有 0.111，
   * 实拍平均亮度 0.074，仍旧是用户抱怨的那个"太黑"。
   *
   * 下限取 0.16，参照物是机甲装甲的朱红（线性亮度约 0.24）—— 法术可以比
   * 角色暗一点，但不能暗一个档次。 */
  const MIX_T = 0.55;
  const lerp = (a, b, t) => a + (b - a) * t;
  const chan = (hex) => [1, 3, 5].map((i) => toLinear(parseInt(hex.slice(i, i + 2), 16) / 255));
  const [dr, dg, db] = chan(avatar.earth.colorRockDark);
  const [rr, rg, rb] = chan(avatar.earth.colorRock);
  const midLum = 0.299 * lerp(dr, rr, MIX_T) + 0.587 * lerp(dg, rg, MIX_T) + 0.114 * lerp(db, rb, MIX_T);
  const midOk = midLum >= 0.16;
  console.log(`${midOk ? "✓" : "✗"} 岩体混合中值亮度 ${midLum.toFixed(3)}（要 ≥0.16；画面上的主色是中值而非端点）`);
  if (!midOk) failed = true;
}

/* ── 4. 冰晶类：不全白，但也不能整根变红 ──
 * 「加点红」是加在**发光和厚处**上，边缘和本体仍要浅 —— 全红的话就不是
 * 冰了，而且和 Cinder Fall 撞色。所以两头都卡。 */
console.log("");
console.log("── 冰晶类 加红但仍是冰 ──");
const ICE_CHECKS = [
  { name: "Frost Lance", block: linear.ice, hot: ["colorCore", "colorDeep"], cold: ["colorRim"], body: "colorIce" },
  { name: "Glacial Crown", block: linear.glacier, hot: ["colorCore", "colorPrismA"], cold: ["colorEdge", "colorTip"], body: "colorPrismB" },
];
for (const { name, block, hot, cold, body } of ICE_CHECKS) {
  for (const key of hot) {
    const c = classify(block[key]);
    const ok = c.redness >= 0.4;
    console.log(`${ok ? "✓" : "✗"} ${name} ${key} ${block[key]} 红度 ${c.redness.toFixed(2)}（要 ≥0.40，这是"加点红"的着力点）`);
    if (!ok) failed = true;
  }
  for (const key of cold) {
    const c = classify(block[key]);
    const ok = c.tone >= 0.8;
    console.log(`${ok ? "✓" : "✗"} ${name} ${key} ${block[key]} 明度档 ${c.tone.toFixed(1)}（要 ≥0.8，剪影要留白）`);
    if (!ok) failed = true;
  }
  const b = classify(block[body]);
  const bodyOk = b.tone >= 0.6;
  console.log(`${bodyOk ? "✓" : "✗"} ${name} ${body} ${block[body]} 明度档 ${b.tone.toFixed(1)}（要 ≥0.6，本体还得是浅色才像冰）`);
  if (!bodyOk) failed = true;
}

/* ── 5. 粒子渐变不能整条都是白 ──
 * 四段渐变里中间两段（B/C）占了粒子大半生命，它们决定"这团东西是什么颜色"。
 * 上游那几条全是青白，改完必须真的有红度进去。 */
console.log("");
console.log("── 粒子渐变中段 ──");
const GRADIENTS = [
  ["ice", linear.ice, ["Mist", "Shard", "Sparkle"]],
  ["glacier", linear.glacier, ["Mist", "Shard", "Glitter", "Snow"]],
];
for (const [name, block, families] of GRADIENTS) {
  for (const family of families) {
    const mid = [`color${family}B`, `color${family}C`].map((k) => classify(block[k]).redness);
    const best = Math.max(...mid);
    const ok = best >= 0.4;
    console.log(`${ok ? "✓" : "✗"} ${name} ${family} 中段最高红度 ${best.toFixed(2)}（要 ≥0.40）`);
    if (!ok) failed = true;
  }
}

/* ── 6. 不要和已有的红撞成一片 ──
 * 机甲装甲、NPR 的 uRed 都在朱红附近。技能如果**整块**都落在同一个红上，
 * 打起来会分不清哪是角色哪是法术。所以要求每个技能至少留一处高明度的白。 */
console.log("");
{
  const anchors = [
    ["Frost Lance", linear.ice.colorRim], ["Glacial Crown", linear.glacier.colorEdge],
    ["Earth", avatar.earth.colorRockCrown],
  ];
  for (const [name, hex] of anchors) {
    const c = classify(hex);
    const ok = c.redness <= 0.35;
    console.log(`${ok ? "✓" : "✗"} ${name} 保留了非红的锚点 ${hex}（红度 ${c.redness.toFixed(2)} ≤0.35）`);
    if (!ok) failed = true;
  }
}

/* ── 7. 亮度不能比上游掉太多 ──
 *
 * 这一条是整个脚本里最要紧的。青→红的换色**天然会变暗**：亮度权重里
 * 绿是 0.587、红只有 0.299，把一个青蓝换成同样饱和度的红，亮度掉一半以上。
 * 这正是「Earth 太黑了」的机制，而第一版改冰的时候我又原样犯了一遍 ——
 * 挑了饱和的深红，实拍出来是一团发闷的暗红。
 *
 * 正确做法是**匹配上游的亮度而不是上游的饱和度**：留红的像素后面会被
 * NPR 重新拉回朱红，所以这里填的颜色看着偏粉是对的。
 *
 * 基准值是上游快照里的原始 hex，写死在这里当对照物。 */
console.log("");
console.log("── 亮度不低于上游（青→红最容易在这里翻车）──");
{
  const UPSTREAM = [
    ["ice.colorIce", "#8adaff", linear.ice.colorIce],
    ["ice.colorDeep", "#3e737a", linear.ice.colorDeep],
    ["ice.colorCore", "#638797", linear.ice.colorCore],
    ["ice.colorFrostEdge", "#79b6dd", linear.ice.colorFrostEdge],
    ["ice.colorMistC", "#a9e4ff", linear.ice.colorMistC],
    ["ice.colorShardC", "#a9e4ff", linear.ice.colorShardC],
    ["ice.lightColor", "#7fd4ff", linear.ice.lightColor],
    ["glacier.colorPrismA", "#57f0ff", linear.glacier.colorPrismA],
    ["glacier.colorPrismB", "#8f9bff", linear.glacier.colorPrismB],
    ["glacier.colorCore", "#a8f4ff", linear.glacier.colorCore],
    ["glacier.colorField", "#a7e6ff", linear.glacier.colorField],
    ["glacier.colorVeil", "#8cd2ff", linear.glacier.colorVeil],
    ["glacier.colorSnowC", "#a7e6ff", linear.glacier.colorSnowC],
    ["glacier.lightColor", "#8ee8ff", linear.glacier.lightColor],
  ];
  let worst = { name: "", drop: 0 };
  for (const [name, before, after] of UPSTREAM) {
    const a = classify(before).luminance;
    const b = classify(after).luminance;
    const drop = (b - a) / a;
    if (drop < worst.drop) worst = { name, drop };
    if (drop < -0.25) {
      fail(`${name} 亮度比上游低 ${(-drop * 100).toFixed(0)}%（${before} ${a.toFixed(3)} → ${after} ${b.toFixed(3)}，上限 25%）`);
    }
  }
  if (worst.drop === 0) console.log("✓ 14 项换色全部不低于上游亮度");
  else console.log(`${worst.drop >= -0.25 ? "✓" : "✗"} 14 项换色最大降幅 ${(-worst.drop * 100).toFixed(0)}%（${worst.name}，上限 25%）`);
}

/* ── 8. 着色器模板不能被插值写坏 ──
 * npr.js 现在把 NPR_TONE 插进 GLSL。`steps` 是整数 5，直接插进去会变成
 * GLSL 的 int 字面量而和 float 运算冲突，整个 pass 编译失败 —— 症状是
 * 画面完全没有后处理，而不是报错。这里静态查一遍。 */
console.log("");
{
  const source = readFileSync(resolve(import.meta.dirname, "../src/npr.js"), "utf8");
  const inlined = source.match(/float steps = ([^;]+);/)?.[1] ?? "";
  const ok = /\$\{f\(/.test(inlined);
  console.log(`${ok ? "✓" : "✗"} npr.js 的阈值经 f() 转成 GLSL float 字面量`);
  if (!ok) failed = true;

  for (const [key, value] of Object.entries(NPR_TONE)) {
    if (typeof value !== "number" || !Number.isFinite(value)) fail(`NPR_TONE.${key} 不是有限数字`);
  }
}

console.log("");
if (failed) {
  console.log("✗ 调色板验收未通过");
  process.exit(1);
}
console.log("✓ casting palette verification passed");
