/**
 * 20 个技能的批量实拍。
 *
 * ── 判据 ──
 * 1. 零 shader 编译错误（node 里的验证发现不了 GLSL 错误 ——
 *    ShaderMaterial 是懒编译的，错误在第一次绘制时打成 console 错误然后**继续跑**，
 *    症状是"技能放了但什么都看不见"，不是异常）
 * 2. 每个技能画面上确实出现了
 * 3. 任意两个技能的**构图**都不同（防"20 个技能其实是同一个效果"）
 * 4. NPR 下不是一片黑（这一版专门要解决的问题）
 *
 * 用��: node scripts/shoot-catalog.mjs [--url http://127.0.0.1:5180]
 */

import { chromium } from "playwright";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { decodePng } from "./lib/png.mjs";

const argv = process.argv.slice(2);
const flag = (n, d) => { const i = argv.indexOf(`--${n}`); return i >= 0 && argv[i + 1] ? argv[i + 1] : d; };
const URL = `${flag("url", "http://127.0.0.1:5180")}/vfx-lab.html`;
const OUT = resolve(import.meta.dirname, "../shots/catalog");
mkdirSync(OUT, { recursive: true });

let failures = 0;
const check = (label, ok, detail) => {
  if (!ok) failures += 1;
  console.log(`${ok ? "✓" : "✗"} ${label}${detail ? `  ${detail}` : ""}`);
};

const browser = await chromium.launch({
  args: ["--use-gl=angle", "--use-angle=default", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1440, height: 810 } });

const IGNORE = /favicon|ERR_CONNECTION_REFUSED|8765/i;
const errors = [], shaderErrors = [];
const record = (t) => {
  if (IGNORE.test(t)) return;
  if (/shader|WebGLProgram|GLSL|compile/i.test(t)) shaderErrors.push(t);
  errors.push(t);
};
page.on("console", (m) => { if (m.type() === "error") record(m.text()); });
page.on("pageerror", (e) => record(`pageerror: ${e.message}`));

console.log(`打开 ${URL}`);
await page.goto(URL, { waitUntil: "networkidle", timeout: 90000 });
await page.waitForFunction(() => window.__lab?.forge, null, { timeout: 180000 });

const catalog = await page.evaluate(() => window.__lab.forge.catalog);
console.log(`清单 ${catalog.length} 个技能\n`);

// 只截渲染区，避开右侧面板（面板的红色会污染统计）
const CLIP = { x: 0, y: 0, width: 1140, height: 810 };

/** 画面统计：亮度分布 + 红占比 + 构图指纹。 */
function stats(shot, base) {
  const { width, height, data } = shot;
  const gx = 6, gy = 4;
  const fp = [];
  let lit = 0, red = 0, n = 0, sumLum = 0, shadow = 0, body = 0;

  for (let cy = 0; cy < gy; cy += 1) {
    for (let cx = 0; cx < gx; cx += 1) {
      let cl = 0, cr = 0, cn = 0;
      const x0 = Math.floor(cx * width / gx), x1 = Math.floor((cx + 1) * width / gx);
      const y0 = Math.floor(cy * height / gy), y1 = Math.floor((cy + 1) * height / gy);
      for (let y = y0; y < y1; y += 3) {
        for (let x = x0; x < x1; x += 3) {
          const i = (y * width + x) * 4;
          /* **只统计相对基线变了的像素。** 不减基线的话指纹描述的主要是
             地板和参照物 —— 那些在 20 张图里完全一样，
             "技能互不相同"这条判据就变成了在比较背景。 */
          const d = Math.abs(data[i] - base.data[i]) + Math.abs(data[i + 1] - base.data[i + 1])
                  + Math.abs(data[i + 2] - base.data[i + 2]);
          if (d <= 30) continue;
          const r = data[i] / 255, g = data[i + 1] / 255, b = data[i + 2] / 255;
          const l = 0.299 * r + 0.587 * g + 0.114 * b;
          // 构图指纹仍然统计**所有**变化像素 —— 阴影也是构图的一部分
          cl += l; cr += Math.max(0, r - Math.max(g, b)); cn += 1;

          /* ── 亮度只统计"变亮"的像素 ──
           * 技能会**投影**，阴影是变暗的像素。把它们算进平均亮度，
           * 屏占比小、投影大的技能（骨牙 41% 的变化像素是阴影）会被
           * 判成"太暗"，而它本体其实很亮。
           * 我为此在配色和自发光上白改了两轮 —— 度量错了的时候，
           * 改被测对象永远没有效果。 */
          const lb = (0.299 * base.data[i] + 0.587 * base.data[i + 1] + 0.114 * base.data[i + 2]) / 255;
          if (l <= lb) { shadow += 1; n += 1; continue; }
          sumLum += l; if (l > 0.5) lit += 1;
          if (r - Math.max(g, b) > 0.15) red += 1;
          n += 1; body += 1;
        }
      }
      fp.push(cn ? cl / cn : 0, cn ? cr / cn : 0, cn / 600);
    }
  }
  return {
    fp,
    changed: n,
    /** 技能**本体**（变亮的像素）的平均亮度。阴影不参与，理由见上。 */
    avgLum: body ? sumLum / body : 0,
    litPct: body ? (lit / body) * 100 : 0,
    redPct: body ? (red / body) * 100 : 0,
    shadowPct: n ? (shadow / n) * 100 : 0,
  };
}
const dist = (a, b) => Math.sqrt(a.reduce((s, v, i) => s + (v - b[i]) ** 2, 0) / a.length);

const grab = async (name) => {
  await page.screenshot({ path: resolve(OUT, `${name}.png`), clip: CLIP, timeout: 60000 });
  return decodePng(await page.screenshot({ clip: CLIP, timeout: 60000 }));
};

// 基线：没有技能时的画面
await page.evaluate(() => { window.__lab.forge.clear(); window.__lab.state.playing = false; });
await page.waitForTimeout(500);
const baseline = await grab("00-baseline");

const prints = new Map();
const dark = [];

for (const s of catalog) {
  /* ── 取三帧里最亮的那一帧，不是固定的 55% ──
   * 原来固定拍 55%，判据是"那时主体和余波都在"。这对 2 秒以上的技能
   * 成立，但对**短技能**不成立：拂尘只有 1.1 秒，55% 已经是扫完之后
   * 的余韵，实测均亮 0.23，而它在 30% 时是 0.35、峰值 0.89 —— 完全合格。
   *
   * 我为此调了四轮（丝的宽度、柄的粗细、材质 floor、补了一整层空气痕），
   * 数字从 0.17 只走到 0.18。**判据错的时候，改被测对象永远没有效果** ——
   * 这是同一个教训的第二次（第一次是把投影算进了平均亮度）。
   *
   * 现在拍 35% / 55% / 75% 三帧取最亮的：技能的"证件照"应该是它
   * 最饱满的那一刻，而不是时间轴上某个固定百分比。 */
  let st = null;
  let shot = null;
  for (const at of [0.35, 0.55, 0.75]) {
    await page.evaluate(([id, frac]) => {
      window.__lab.state.skill = id;
      window.__lab.seekTo(window.__lab.forge.abilities.get(id).duration * frac);
    }, [s.id, at]);
    await page.waitForTimeout(200);
    const shotAt = decodePng(await page.screenshot({ clip: CLIP, timeout: 60000 }));
    const stAt = stats(shotAt, baseline);
    if (!st || stAt.avgLum > st.avgLum) { st = stAt; shot = shotAt; }
  }
  // 把选中的那一帧存盘（上面的循环只在内存里比）
  await page.screenshot({ path: resolve(OUT, `${s.id}.png`), clip: CLIP, timeout: 60000 });
  prints.set(s.id, st.fp);

  const ok = st.changed > 400;
  check(`${s.label.padEnd(4)} 画面上出现了`, ok,
    `${st.changed} px · 本体均亮 ${st.avgLum.toFixed(2)} · 亮 ${st.litPct.toFixed(0)}% · 红 ${st.redPct.toFixed(0)}% · 影 ${st.shadowPct.toFixed(0)}%`);
  // 这一版的核心目标：不能一片黑
  if (ok && st.avgLum < 0.22) dark.push(`${s.label}(${st.avgLum.toFixed(2)})`);
}

console.log("");
check("没有技能暗到看不清", dark.length === 0, dark.length ? dark.join(" ") : "");

console.log("");
console.log("── 技能之间互不相同 ──");
{
  const ids = [...prints.keys()];
  const pairs = [];
  for (let i = 0; i < ids.length; i += 1) {
    for (let j = i + 1; j < ids.length; j += 1) {
      pairs.push({ pair: `${ids[i]}/${ids[j]}`, d: dist(prints.get(ids[i]), prints.get(ids[j])) });
    }
  }
  pairs.sort((a, b) => a.d - b.d);
  check("任意两个技能构图有明显差异", pairs[0].d > 0.02,
    `最接近的三对 ${pairs.slice(0, 3).map((p) => `${p.pair}=${p.d.toFixed(3)}`).join("  ")}`);
}

console.log("");
check("零 shader 编译错误", shaderErrors.length === 0, shaderErrors.slice(0, 3).join("\n    "));
check("零其它控制台错误", errors.length === 0, errors.slice(0, 3).join("\n    "));

await browser.close();
console.log(`\n截图 → ${OUT}`);
if (failures) { console.log(`✗ ${failures} 项未通过`); process.exit(1); }
console.log("✓ 20 个技能实拍通过");
