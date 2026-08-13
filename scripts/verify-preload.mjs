/**
 * 开场预加载验收：揭幕之后还会不会卡。
 *
 * ── 判据是什么 ──
 * 用户的原话是「进游戏后所有特效都会先加载一遍，做动作之前也都卡一次」。
 * 那是一句关于**长帧**的抱怨，而长帧只能在时间上测 —— 截图里，一个卡了
 * 三秒的画面和一个流畅的画面长得一模一样。
 *
 * 所以这里在页面里挂一个 rAF 探针记录每一帧的间隔，然后：
 *   1. 加载画面消失**之后**才开始统计（之前的卡顿是预期的，正是我们挪进去的）
 *   2. 逐个触发那些"第一次会卡"的动作（挥刀、砸地、变车、裂变、放技能）
 *   3. 每个动作之后看最长帧
 *
 * ── 为什么阈值是 200ms ──
 * 这台机器跑的是 SwiftShader（软件光栅），基线帧就有 30~60ms，偶发 GC
 * 和场景切换会到 100ms 出头。200ms 以上就不是抖动而是**同步编译或同步
 * 加载**了 —— 修复前那些点实测是 3~30 秒，不在一个量级上，不会误判。
 *
 * 用法: node scripts/verify-preload.mjs [--url http://127.0.0.1:5176]
 */

import { chromium } from "playwright";

const argv = process.argv.slice(2);
const flag = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
};
const URL = `${flag("url", "http://127.0.0.1:5176")}/?peace=1`;
/** 单帧超过这么久就算"卡了"。见文件头。 */
const STALL_MS = 200;

let failures = 0;
const check = (label, ok, detail) => {
  if (!ok) failures += 1;
  console.log(`${ok ? "✓" : "✗"} ${label}${detail ? `  ${detail}` : ""}`);
};

const browser = await chromium.launch({
  args: ["--use-gl=angle", "--use-angle=default", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });

const IGNORE = /8765|favicon|MotionBricks|toNonIndexed|ERR_CONNECTION_REFUSED/i;
const errors = [];
page.on("console", (m) => { if (m.type() === "error" && !IGNORE.test(m.text())) errors.push(m.text()); });
page.on("pageerror", (e) => { if (!IGNORE.test(String(e))) errors.push(`pageerror: ${e.message}`); });

/* 帧探针必须在**页面脚本之前**注入，否则错过开局那几帧。
   addInitScript 在每个 document 创建时、任何页面脚本之前执行。 */
await page.addInitScript(() => {
  window.__frames = [];
  let last = performance.now();
  const tick = () => {
    const now = performance.now();
    window.__frames.push(now - last);
    last = now;
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
});

console.log(`打开 ${URL}`);
const t0 = Date.now();
await page.goto(URL, { waitUntil: "domcontentloaded", timeout: 60000 });

/* 等揭幕。预热整段现在都在加载画面里，所以这一步会明显变久 ——
   那正是这次改动想要的：把成本挪进玩家愿意等的那段时间。 */
await page.waitForFunction(
  () => document.getElementById("loading")?.classList.contains("done"),
  null,
  { timeout: 300000, polling: 500 }
);
const loadSeconds = (Date.now() - t0) / 1000;
console.log(`加载画面持续 ${loadSeconds.toFixed(1)}s（预热已并入，这里变长是预期的）`);

/* 揭幕之后技能按钮必须可用（预热确实做完了）。
 *
 * 让一帧再读：`loading.done` 是在 preload 的 then 里加的，而按钮的 disabled
 * 由主循环的 movePanel.update() 写 —— 两者之间隔着至多一帧。
 * 不等的话读到的是上一帧的状态，会误报成"预热没做完"。
 * 判据本身没放松：一帧 ≈ 16ms，真的没预热完的话要等几十秒。 */
await page.waitForTimeout(120);
const skillReady = await page.evaluate(() => {
  const b = [...document.querySelectorAll("#moves button.move")]
    .find((x) => x.querySelector(".mv-label")?.textContent.includes("Frost Lance"));
  return b ? !b.disabled : null;
});
check("揭幕时技能按钮已可用（预热确实在加载画面里做完了）", skillReady === true,
  skillReady === null ? "找不到按钮" : "");

// 揭幕后先跑几帧，让相机和场景稳定，再开始统计
await page.waitForTimeout(1200);
const mark = async () => page.evaluate(() => window.__frames.length);
const worstSince = async (from) => page.evaluate(
  (i) => Math.max(0, ...window.__frames.slice(i)), from
);

/** 触发一个动作，返回这段时间里的最长帧。 */
async function probe(label, action, settle) {
  const from = await mark();
  await action();
  await page.waitForTimeout(settle);
  const worst = await worstSince(from);
  check(`${label} 没有卡顿`, worst < STALL_MS, `最长帧 ${worst.toFixed(0)}ms（上限 ${STALL_MS}）`);
  return worst;
}

const key = (k) => () => page.keyboard.press(k);
const clickSkill = (label) => async () => {
  await page.evaluate((m) => {
    const b = [...document.querySelectorAll("#moves button.move")]
      .find((x) => x.querySelector(".mv-label")?.textContent.includes(m));
    b?.click();
  }, label);
  await page.mouse.move(760, 520, { steps: 4 });
  await page.mouse.click(760, 520);
};

console.log("");
console.log("── 逐个触发「第一次会卡」的动作 ──");
const worst = [];
// 近战：斩击弧 + 冲击环
worst.push(await probe("首次轻攻击", key("KeyJ"), 1400));
// 地面冲击波 + 气浪柱
worst.push(await probe("首次重下劈", key("Digit2"), 1600));
// 导入技能：最贵的那一类（体积材质）
worst.push(await probe("首次施法（Frost Lance）", clickSkill("Frost Lance"), 2600));
worst.push(await probe("首次施法（Cinder Fall）", clickSkill("Cinder Fall"), 2600));
// 变形（7）：以前要现拉 mecha-bike-transform-operable.glb
worst.push(await probe("首次变车", key("Digit7"), 3600));
await page.waitForTimeout(2000);
worst.push(await probe("变回人形", key("Digit7"), 3600));
await page.waitForTimeout(1500);
// 裂变（5）：以前要现拉 5.5MB 的 mecha-split.glb，这是最容易卡的一条
worst.push(await probe("首次裂变重组", key("Digit5"), 3600));

console.log("");
check("控制台无错误", errors.length === 0,
  errors.length ? `\n    ${errors.slice(0, 4).join("\n    ")}` : "");

await browser.close();
console.log("");
console.log(`揭幕后全场最长帧 ${Math.max(...worst).toFixed(0)}ms`);
if (failures) {
  console.log(`✗ ${failures} 项未通过`);
  process.exit(1);
}
console.log("✓ 预加载验收通过：揭幕之后不再有编译/加载卡顿");
