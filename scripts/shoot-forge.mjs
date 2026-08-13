/**
 * 自研技能实拍：四个技能在真浏览器里的编译与画面。
 *
 * ── 只有这一条能发现的问题 ──
 * node 里跑的验证没有 GL 上下文，**GLSL 写错它一个都发现不了**。
 * ShaderMaterial 是懒编译的，错误会在第一次绘制那一帧由 three 打成 console
 * 错误然后**继续跑**，症状是"技能放了但什么都看不见"，不是异常。
 *
 * 判据四条，都硬：
 *   1. 控制台零 shader / WebGL 错误
 *   2. 每个技能施法后画面确实变了（编译失败的材质会被跳过，画面纹丝不动）
 *   3. 四个技能的画面**互不相同** —— 防的是"四个技能其实是同一个效果"
 *   4. 指纹只统计**相对基线变化的像素** —— 不减基线的话指纹描述的主要是
 *      竞技场地面和机甲，那两样在四张图里完全一样，四个技能的指纹会被拉到
 *      几乎重合（上一版实测红 37.1% vs 36.1%，差 1 个百分点），
 *      "四个效果不一样"这条判据就变成了在比较背景
 *
 * 用法: node scripts/shoot-forge.mjs [--url http://127.0.0.1:5176]
 */

import { chromium } from "playwright";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { decodePng } from "./lib/png.mjs";

const argv = process.argv.slice(2);
const flag = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
};
const URL = `${flag("url", "http://127.0.0.1:5176")}/?peace=1`;
const OUT = resolve(import.meta.dirname, "../shots/forge");
mkdirSync(OUT, { recursive: true });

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
const shaderErrors = [];
const record = (t) => {
  if (IGNORE.test(t)) return;
  if (/shader|WebGLProgram|GLSL|compile/i.test(t)) shaderErrors.push(t);
  errors.push(t);
};
page.on("console", (m) => { if (m.type() === "error") record(m.text()); });
page.on("pageerror", (e) => record(`pageerror: ${e.message}`));

console.log(`打开 ${URL}`);
await page.goto(URL, { waitUntil: "domcontentloaded", timeout: 60000 });
await page.waitForFunction(
  () => document.getElementById("loading")?.classList.contains("done"),
  null, { timeout: 340000, polling: 1000 }
);
console.log("揭幕完成");
// H 收面板，免得统计到 DOM 的颜色
await page.keyboard.press("KeyH");
await page.waitForTimeout(900);

const CLIP = { x: 0, y: 92, width: 1280, height: 628 };
const grab = async (name) => {
  await page.screenshot({ path: resolve(OUT, `${name}.png`), timeout: 90000 });
  return decodePng(await page.screenshot({ clip: CLIP, timeout: 90000 }));
};

/** 两帧之间有多少像素明显不同。 */
function changedPct(a, b) {
  let changed = 0;
  const n = a.width * a.height;
  for (let i = 0; i < n * 4; i += 4) {
    const d = Math.abs(a.data[i] - b.data[i])
            + Math.abs(a.data[i + 1] - b.data[i + 1])
            + Math.abs(a.data[i + 2] - b.data[i + 2]);
    if (d > 30) changed += 1;
  }
  return (changed / n) * 100;
}

/**
 * 画面的粗指纹：把屏幕切成 8×6 格，记录每格的平均亮度、红度和覆盖率。
 * 逐像素比会被噪声和相位差干扰，分块统计抓的是**构图**，
 * 那才是四个效果该不同的地方。
 */
function fingerprint(shot, base) {
  const { width, height, data } = shot;
  const gx = 8, gy = 6;
  const out = [];
  for (let cy = 0; cy < gy; cy += 1) {
    for (let cx = 0; cx < gx; cx += 1) {
      let lum = 0, red = 0, n = 0;
      const x0 = Math.floor(cx * width / gx), x1 = Math.floor((cx + 1) * width / gx);
      const y0 = Math.floor(cy * height / gy), y1 = Math.floor((cy + 1) * height / gy);
      for (let y = y0; y < y1; y += 2) {
        for (let x = x0; x < x1; x += 2) {
          const i = (y * width + x) * 4;
          // 只统计相对基线变了的像素 —— 见文件头的第 4 条
          const d = Math.abs(data[i] - base.data[i])
                  + Math.abs(data[i + 1] - base.data[i + 1])
                  + Math.abs(data[i + 2] - base.data[i + 2]);
          if (d <= 30) continue;
          const r = data[i] / 255, g = data[i + 1] / 255, b = data[i + 2] / 255;
          lum += 0.299 * r + 0.587 * g + 0.114 * b;
          red += Math.max(0, r - Math.max(g, b));
          n += 1;
        }
      }
      // 没变化的格子记 0：那本身就是构图信息（这个技能没碰到这一块）
      out.push(n ? lum / n : 0, n ? red / n : 0, n / 400);
    }
  }
  return out;
}

const fpDistance = (a, b) =>
  Math.sqrt(a.reduce((s, v, i) => s + (v - b[i]) ** 2, 0) / a.length);

const armByLabel = (label) => page.evaluate((m) => {
  const btn = [...document.querySelectorAll("#moves button.move")]
    .find((b) => b.querySelector(".mv-label")?.textContent.includes(m));
  if (!btn) return "missing";
  if (btn.disabled) return "disabled";
  btn.click();
  return "ok";
}, label);

/** 场上活着的自研技能。区分"没放出来"和"放了但看不见"。 */
const forgeActive = () => page.evaluate(() =>
  (window.__dbg?.forge ?? []).map((a) => a.id));

const baseline = await grab("00-baseline");

/* settle 是**按各自的节奏**定的，不是统一值：
   - 崩山 0.95s，环冲到最远大约在 60%，取 0.55s
   - 贯 1.25s，聚能占前 28%，矛飞到中段大约 0.75s
   - 烬 2.2s，展开完成在 40% 左右，取 0.9s
   - 卷 1.7s，炸开在 55%，星芒窗口很窄，必须刚好卡在那一下 → 1.05s
   统一给一个值的话，卷会拍到炸完之后，星芒（它的签名）拍不到。 */
const SKILLS = [
  { id: "shock", label: "Shock Ring", aim: [640, 470], settle: 550 },
  { id: "pierce", label: "Pierce Lance", aim: [980, 450], settle: 750 },
  { id: "ember", label: "Ember Burst", aim: [760, 505], settle: 900 },
  { id: "rend", label: "Rend Vortex", aim: [640, 480], settle: 1050 },
];

const prints = new Map();
for (const skill of SKILLS) {
  console.log("");
  console.log(`── ${skill.label} ──`);

  // 等场上清空，免得上一个的余波混进这一个的读数
  for (let i = 0; i < 40; i += 1) {
    if ((await forgeActive()).length === 0) break;
    await page.waitForTimeout(250);
  }

  const armed = await armByLabel(skill.label);
  check(`${skill.label} 面板按钮可武装`, armed === "ok", armed);
  if (armed !== "ok") continue;

  await page.mouse.move(skill.aim[0], skill.aim[1], { steps: 6 });
  await page.waitForTimeout(200);
  await page.mouse.click(skill.aim[0], skill.aim[1]);

  /* 出手在施法动作的 45% 处，不是按下那一刻 —— 轮询等它真的 spawn。 */
  let live = false;
  for (let i = 0; i < 45; i += 1) {
    if ((await forgeActive()).includes(skill.id)) { live = true; break; }
    await page.waitForTimeout(150);
  }
  check(`${skill.label} 确实放出来了`, live, live ? "" : "等了 6.75s 没等到实例");
  if (!live) continue;

  await page.waitForTimeout(skill.settle);
  const shot = await grab(`${skill.id}`);
  const change = changedPct(baseline, shot);
  check(`${skill.label} 画面上确实出现了`, change > 0.8, `变化 ${change.toFixed(1)}% 屏`);
  prints.set(skill.id, fingerprint(shot, baseline));
}

/* ── 四个技能长得不一样 ──
 * 阈值 0.02：同一个效果的两次施法（种子不同）距离约 0.005，
 * 不同效果之间应该在 0.03 以上，中间有一个数量级的空隙。 */
console.log("");
console.log("── 四个效果互不相同 ──");
{
  const ids = [...prints.keys()];
  let worst = { pair: "", d: Infinity };
  for (let i = 0; i < ids.length; i += 1) {
    for (let j = i + 1; j < ids.length; j += 1) {
      const d = fpDistance(prints.get(ids[i]), prints.get(ids[j]));
      if (d < worst.d) worst = { pair: `${ids[i]} vs ${ids[j]}`, d };
    }
  }
  if (ids.length >= 2) {
    check("任意两个技能的画面都有明显差异", worst.d > 0.02,
      `最接近的一对 ${worst.pair} 距离 ${worst.d.toFixed(4)}`);
  } else {
    check("至少放出两个技能才能比较", false, `只有 ${ids.length} 个`);
  }
}

console.log("");
check("零 shader 编译错误", shaderErrors.length === 0,
  shaderErrors.length ? `\n    ${shaderErrors.slice(0, 4).join("\n    ")}` : "");
check("零其它控制台错误", errors.length === 0,
  errors.length ? `\n    ${errors.slice(0, 4).join("\n    ")}` : "");

await browser.close();
console.log("");
console.log(`截图 → ${OUT}`);
if (failures) {
  console.log(`✗ ${failures} 项未通过`);
  process.exit(1);
}
console.log("✓ 自研技能实拍通过");
