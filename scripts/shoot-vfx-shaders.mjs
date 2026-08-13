/**
 * 程序化近战特效的**编译**验收 + 实拍。
 *
 * ── 只有这一条能发现的问题 ──
 * 斩击弧 / 冲击环 / 气浪柱现在是自己写的 ShaderMaterial。ShaderMaterial 是
 * 懒编译的：不画到屏幕上就不编译。GLSL 里一个拼写错误在 node 里、在
 * verify-vfx-shaders.mjs 里、甚至在游戏加载时都不会报错 —— 它只在真的要画
 * 的那一帧炸，而 three.js 把编译失败打成 console 错误后**继续跑**，
 * 症状是"这个特效不见了"，不是异常。
 *
 * 所以判据两条，都硬：
 *   1. 控制台零 shader / WebGL 错误
 *   2. 放招式后画面确实变了（编译失败的材质会被跳过，画面纹丝不动）
 *
 * 用法: node scripts/shoot-vfx-shaders.mjs [--url http://127.0.0.1:5176]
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
const OUT = resolve(import.meta.dirname, "../shots/vfx");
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
/* shader 相关的错误单独收一份：three.js 编译失败时会打一大段带
   "THREE.WebGLProgram" 的日志，混在普通错误里容易被一句"有 12 条错误"盖过去。 */
const shaderErrors = [];
const record = (text) => {
  if (IGNORE.test(text)) return;
  if (/shader|WebGLProgram|GLSL|compile/i.test(text)) shaderErrors.push(text);
  errors.push(text);
};
page.on("console", (m) => { if (m.type() === "error") record(m.text()); });
page.on("pageerror", (e) => record(`pageerror: ${e.message}`));

console.log(`打开 ${URL}`);
await page.goto(URL, { waitUntil: "domcontentloaded", timeout: 60000 });
await page.waitForFunction(
  () => document.getElementById("loading")?.classList.contains("done"),
  null,
  { timeout: 120000 }
);
await page.waitForTimeout(1500);
// H 收起面板，免得统计到 DOM 的颜色
await page.keyboard.press("KeyH");
await page.waitForTimeout(400);

const CLIP = { x: 0, y: 92, width: 1280, height: 628 };
/* 超时给到 90s：这些 ShaderMaterial 是**第一次绘制时**才编译的，
   而软件光栅（SwiftShader）下编译一个带 fbm/ridged 的片元着色器要好几秒。
   默认的 30s 会在第一发招式上直接超时 —— 那是慢，不是挂。 */
const grab = async (name) => {
  await page.screenshot({ path: resolve(OUT, `${name}.png`), timeout: 90000 });
  return decodePng(await page.screenshot({ clip: CLIP, timeout: 90000 }));
};

/** 两帧之间有多少像素明显不同 —— 特效有没有真的画出来。 */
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

const baseline = await grab("00-baseline");

/**
 * 按一次键，在特效最盛的时刻抓一帧。
 *
 * 招式有起手，按下去那一刻画面还没东西 —— `delay` 是等到出手。
 * 这些值偏保守（宁可晚一点抓到消散中的特效，也别早到什么都没有）。
 */
async function fire({ name, label, key, delay, minChange }) {
  console.log("");
  console.log(`── ${label} ──`);
  await page.keyboard.press(key);
  await page.waitForTimeout(delay);
  const shot = await grab(name);
  const change = changedPct(baseline, shot);
  check(`${label} 画面上确实出现了`, change >= minChange,
    `变化 ${change.toFixed(1)}% 屏（要 ≥${minChange}%）`);
  // 等招式完全收手再放下一个，否则下一发会被硬直吞掉
  await page.waitForTimeout(1600);
}

/* 挑的是三个特效各自的代表招式：
     J 轻攻击   → slash（斩击弧）+ impact（冲击环）
     O 回旋斩   → sweepArc（用斩击弧材质）
     2 重下劈   → groundBurst（地面冲击波 + 气浪柱） */
await fire({ name: "01-light", label: "轻攻击（斩击弧 + 冲击环）", key: "KeyJ", delay: 260, minChange: 1.0 });
await fire({ name: "02-spin", label: "回旋斩（横扫弧）", key: "KeyO", delay: 380, minChange: 1.0 });
await fire({ name: "03-chop", label: "重下劈（地面冲击波 + 气浪柱）", key: "Digit2", delay: 620, minChange: 1.5 });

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
console.log("✓ 程序化特效实拍通过");
