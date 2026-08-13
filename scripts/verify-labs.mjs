/**
 * 两个工作台的冒烟验证。
 *
 * ── 为什么需要 ──
 * 工作台是给人看的工具，但它自己也会坏：模型路径写错、clip 列表空、
 * 着色器编译失败、面板按钮绑错。这些在 HTTP 200 之后才发生，
 * curl 一个 200 说明不了任何事。
 *
 * 三条判据：
 *   1. 页面零控制台错误（着色器编译失败会在这里出现）
 *   2. 关键 UI 真的渲染出来了（技能按钮 / clip 列表非空）
 *   3. 画面上确实有东西（渲染成功，不是一块黑）
 *
 * 用法: node scripts/verify-labs.mjs
 */

import { chromium } from "playwright";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { decodePng } from "./lib/png.mjs";

const OUT = resolve(import.meta.dirname, "../shots/labs");
mkdirSync(OUT, { recursive: true });

let failures = 0;
const check = (label, ok, detail) => {
  if (!ok) failures += 1;
  console.log(`${ok ? "✓" : "✗"} ${label}${detail ? `  ${detail}` : ""}`);
};

const browser = await chromium.launch({
  args: ["--use-gl=angle", "--use-angle=default", "--enable-unsafe-swiftshader"],
});

/** 画面上非背景色的像素占比。渲染失败时是纯背景色。 */
function litPct(shot) {
  const { width, height, data } = shot;
  let lit = 0, n = 0;
  for (let y = 0; y < height; y += 3) {
    for (let x = 0; x < width; x += 3) {
      const i = (y * width + x) * 4;
      // 背景是 #14100e，明显亮于它的算"画出来了"
      if (data[i] + data[i + 1] + data[i + 2] > 120) lit += 1;
      n += 1;
    }
  }
  return (lit / n) * 100;
}

async function probe({ name, url, waitFor, uiCheck, label }) {
  console.log("");
  console.log(`── ${label} ──`);
  const page = await browser.newPage({ viewport: { width: 1440, height: 810 } });
  const errors = [];
  const IGNORE = /favicon|ERR_CONNECTION_REFUSED|8765/i;
  page.on("console", (m) => { if (m.type() === "error" && !IGNORE.test(m.text())) errors.push(m.text()); });
  page.on("pageerror", (e) => { if (!IGNORE.test(e.message)) errors.push(`pageerror: ${e.message}`); });

  try {
    await page.goto(url, { waitUntil: "networkidle", timeout: 90000 });
    await page.waitForFunction(waitFor, null, { timeout: 180000, polling: 500 });
    check(`${label} 初始化完成`, true);
  } catch (e) {
    check(`${label} 初始化完成`, false, e.message.split("\n")[0]);
    await page.close();
    return;
  }

  // 面板上的错误框：页面自己捕获的异常会写在这里
  const panelErr = (await page.textContent("#err"))?.trim();
  check(`${label} 页面无自捕获异常`, !panelErr, panelErr?.slice(0, 120));

  const ui = await page.evaluate(uiCheck);
  check(`${label} ${ui.what}`, ui.ok, ui.detail);

  await page.waitForTimeout(1200);
  await page.screenshot({ path: resolve(OUT, `${name}.png`), timeout: 60000 });
  const shot = decodePng(await page.screenshot({
    clip: { x: 0, y: 0, width: 1140, height: 810 }, timeout: 60000,
  }));
  const lit = litPct(shot);
  check(`${label} 画面上确实渲染了东西`, lit > 2, `亮像素 ${lit.toFixed(1)}%`);

  check(`${label} 零控制台错误`, errors.length === 0, errors.slice(0, 2).join(" | "));
  await page.close();
}

await probe({
  name: "vfx-lab",
  label: "特效工作台",
  url: "http://127.0.0.1:5180/vfx-lab.html",
  waitFor: () => window.__lab?.forge != null,
  uiCheck: () => {
    /* 按钮数要和 catalog **一致**，不写死数字 ——
       写死的话每加一个技能这条就会误报，然后被改成"至少 N 个"，
       那就再也发现不了"某个技能没进面板"这个真问题。 */
    const n = document.querySelectorAll("#skills button").length;
    const want = window.__lab.forge.catalog.length;
    return { what: "技能按钮和清单一致", ok: n === want && n > 0, detail: `面板 ${n} / 清单 ${want}` };
  },
});

await probe({
  name: "motion-lab",
  label: "动作工作台",
  url: "http://127.0.0.1:5181/motion-lab.html",
  // 模型是异步加载的，等到 clip 列表真的有内容
  waitFor: () => (window.__lab?.actor?.clips?.length ?? 0) > 0,
  uiCheck: () => {
    const clips = window.__lab.actor.clips.length;
    const actors = document.querySelectorAll("#actors button").length;
    return {
      what: "模型与 clip 列表已加载",
      ok: clips > 0 && actors >= 3,
      detail: `${actors} 个模型 / ${clips} 条动作`,
    };
  },
});

await browser.close();
console.log("");
console.log(`截图 → ${OUT}`);
if (failures) { console.log(`✗ ${failures} 项未通过`); process.exit(1); }
console.log("✓ 两个工作台都正常");
