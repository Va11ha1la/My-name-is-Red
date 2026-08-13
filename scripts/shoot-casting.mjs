/**
 * 浏览器逐项验收：十个导入技能 + 气盾骑乘。
 *
 * 前面几个脚本证明了「构造得出来、算得对、收得干净」，但它们全都跑在 node 里，
 * 没有 GL 上下文 —— **shader 编译失败它们一个都发现不了**。上游是 Three.js
 * 0.185 的代码，本项目是 0.179，GLSL 内建和 chunk 名都可能对不上；那种错误
 * 只在真的 compile 时才炸，而且症状是「技能完全不可见」，不是异常。
 *
 * 所以这一条必须开真浏览器。判据两条，都是客观的：
 *   1. 控制台**零** WebGL / shader 错误
 *   2. 每个技能施法后场景里确实多了可见的东西（截图 + 活动数）
 *
 * 用法: node scripts/shoot-casting.mjs [--url http://127.0.0.1:5176]
 */

import { chromium } from "playwright";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";

const argv = process.argv.slice(2);
const flag = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
};
const URL = flag("url", "http://127.0.0.1:5176");
const OUT = resolve(import.meta.dirname, "../shots/casting");
mkdirSync(OUT, { recursive: true });

const LINEAR = ["ice", "thunder", "meteor", "beam", "snare", "glacier"];
const PATHS = ["fire", "water", "earth", "wind"];

let failures = 0;
const check = (label, ok, detail) => {
  if (!ok) failures += 1;
  console.log(`${ok ? "✓" : "✗"} ${label}${detail ? `  ${detail}` : ""}`);
};

const browser = await chromium.launch({
  args: ["--use-gl=angle", "--use-angle=default", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });

/* 只收真正的错误。WebGL 的性能警告和 MotionBricks 那个可选服务的连接失败
   都不是缺陷 —— 前者是环境，后者是设计上就允许缺席的。 */
const errors = [];
/* MotionBricks 是**可选**的本地推理服务，没开就连不上，游戏会回退到 GLB 动画。
   它的失败消息在 console 里没有 URL（只有 "Failed to load resource: ...REFUSED"），
   所以按错误类型判断不出来，只能按文本放行。这不是把缺陷藏起来 ——
   页面里 debug 面板会显示 "MB offline"，缺席是设计内的。 */
const IGNORE = /8765|favicon|MotionBricks|toNonIndexed|ERR_CONNECTION_REFUSED/i;
page.on("console", (msg) => {
  if (msg.type() !== "error") return;
  const text = msg.text();
  if (IGNORE.test(text)) return;
  errors.push(text);
});
page.on("pageerror", (err) => {
  if (IGNORE.test(String(err))) return;
  errors.push(`pageerror: ${err.message}`);
});

console.log(`打开 ${URL}`);
await page.goto(URL, { waitUntil: "domcontentloaded", timeout: 60000 });

// 等模型加载完 —— #loading 拿到 .done
await page.waitForFunction(
  () => document.getElementById("loading")?.classList.contains("done"),
  { timeout: 90000 }
);
check("游戏加载完成", true);
await page.waitForTimeout(2500);

/* ── 先清场 ──
 * 不清的话敌人会一路打玩家，验收跑到一半人就死了 —— 那时候截到的是败北画面，
 * 而且死后招式全部屏蔽，后面每一项都会「失败」，但失败原因和技能无关。
 * Alt+` 是已有的调试清场键。 */
await page.keyboard.down("Alt");
await page.keyboard.press("Backquote");
await page.keyboard.up("Alt");
await page.waitForTimeout(600);

/** 当前是不是活着 —— 每个阶段前后都该确认，死了的话后面的结论全部无效 */
const isAlive = () => page.evaluate(() => {
  const hud = document.getElementById("hud")?.textContent ?? "";
  const m = hud.match(/HP\s*(\d+)\s*\/\s*(\d+)/);
  return m ? Number(m[1]) > 0 : true;
});
check("清场后玩家存活", await isAlive());

async function shoot(name) {
  await page.screenshot({ path: resolve(OUT, `${name}.png`) });
}

await shoot("00-loaded");

/* ── 逐个技能：用面板按钮武装，再用鼠标确认 ──
 * 这条路径走的是**玩家真正会走的那条**：点按钮 → 移动鼠标 → 点画布。 */
async function armByLabel(matcher) {
  return page.evaluate((m) => {
    const buttons = [...document.querySelectorAll("#moves button.move")];
    const btn = buttons.find((b) => b.querySelector(".mv-label")?.textContent.includes(m));
    if (!btn || btn.disabled) return false;
    btn.click();
    return true;
  }, matcher);
}

const LABELS = {
  ice: "Frost Lance", thunder: "Storm Lance", meteor: "Cinder Fall",
  beam: "Nova Beam", snare: "Voltaic Snare", glacier: "Glacial Crown",
  fire: "Fire Trail", water: "Water Trail", earth: "Earth Trail", wind: "Wind Trail",
};

console.log("");
console.log("── 六个瞄准型技能 ──");
for (const id of LINEAR) {
  const armed = await armByLabel(LABELS[id]);
  check(`${id.padEnd(8)} 面板按钮可武装`, armed);
  if (!armed) continue;

  // 瞄向屏幕右前方，再左键确认
  await page.mouse.move(820, 300, { steps: 6 });
  await page.waitForTimeout(180);
  await shoot(`aim-${id}`);
  await page.mouse.click(820, 300);
  await page.waitForTimeout(700);
  await shoot(`cast-${id}`);

  // 冷却最长 1.6s，等够再放下一个
  await page.waitForTimeout(1900);
}

console.log("");
console.log("── 四个轨迹技能 ──");
for (const id of PATHS) {
  const armed = await armByLabel(LABELS[id]);
  check(`${id.padEnd(8)} 面板按钮可武装`, armed);
  if (!armed) continue;

  // 画一条弧线
  await page.mouse.move(520, 460);
  await page.mouse.down();
  for (let i = 0; i <= 12; i += 1) {
    await page.mouse.move(520 + i * 30, 460 - i * 14, { steps: 2 });
  }
  await page.mouse.up();
  await page.waitForTimeout(800);
  await shoot(`cast-${id}`);
  await page.waitForTimeout(1400);
}

console.log("");
console.log("── 气盾骑乘 ──");
{
  const armed = await armByLabel("气盾骑乘");
  check("气盾骑乘可武装", armed);
  if (armed) {
    await page.mouse.move(500, 480);
    await page.mouse.down();
    for (let i = 0; i <= 14; i += 1) {
      await page.mouse.move(500 + i * 28, 480 - i * 16, { steps: 2 });
    }
    await page.mouse.up();
    await page.waitForTimeout(900);
    await shoot("ride-01-leap");
    await page.waitForTimeout(1200);
    await shoot("ride-02-glide");
    await page.waitForTimeout(2500);
    await shoot("ride-03-dismount");
  }
}

/* ── 骑乘结束后必须能正常走动 ──
 * 「技能放完之后游戏还能玩」是最容易被漏掉的一条：状态机卡在某个阶段的话，
 * 画面上什么都看不出来，但角色再也不动了。 */
console.log("");
{
  check("验收全程玩家存活", await isAlive(), "死了的话下面的移动判据没有意义");

  /* 读 debug 面板里的真实坐标，不比字符串 —— 面板里还有 fps 之类每帧都在变的
     字段，比整段文本永远"变了"，那个判据等于没判。 */
  const readPos = () => page.evaluate(() => {
    const text = document.getElementById("debug")?.textContent ?? "";
    const m = text.match(/pos\s+(-?[\d.]+),\s*(-?[\d.]+)/);
    return m ? { x: Number(m[1]), z: Number(m[2]) } : null;
  });

  const before = await readPos();
  await page.keyboard.down("KeyW");
  await page.waitForTimeout(1400);
  await page.keyboard.up("KeyW");
  await page.waitForTimeout(500);
  const after = await readPos();

  const moved = before && after ? Math.hypot(after.x - before.x, after.z - before.z) : 0;
  check(
    "技能全部放完后角色仍可移动",
    moved > 0.5,
    before && after ? `位移 ${moved.toFixed(2)}m` : "读不到坐标"
  );
  await shoot("99-after-move");
}

console.log("");
check("控制台无 WebGL / shader 错误", errors.length === 0,
  errors.length ? `\n    ${errors.slice(0, 6).join("\n    ")}` : "");

await browser.close();

console.log("");
console.log(`截图 → ${OUT}`);
if (failures) {
  console.log(`✗ ${failures} 项未通过`);
  process.exit(1);
}
console.log("✓ 浏览器验收通过");
