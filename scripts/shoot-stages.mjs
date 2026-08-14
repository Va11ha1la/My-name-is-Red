/**
 * 三阶段实拍 + 参考图并排对照。
 *
 * ── 为什么需要这个，而不是 shoot-catalog 就够了 ──
 * `shoot-catalog` 每个技能只拍一帧（55%），判据是"画面上出现了"和
 * "互不相同"。那两条能挡住"技能没放出来"和"二十个技能一个样"，
 * 但挡不住**时间编排平淡** —— 每一帧都说得通，连起来没有起伏。
 *
 * 第三轮三十个技能被打回十三个，就是这个原因。
 *
 * 这个脚本拍 25% / 55% / 85% 三帧，和 `refs/<id>/` 下的参考图
 * 并排输出成一张 HTML。**逐帧对照**才看得出编排问题。
 *
 * 用法:
 *   node scripts/shoot-stages.mjs                # 全部技能
 *   node scripts/shoot-stages.mjs --skill bloom  # 单个
 *   node scripts/shoot-stages.mjs --skill coat,shout,slab,surge # 一组
 */

import { chromium } from "playwright";
import { mkdirSync, writeFileSync, readdirSync, existsSync } from "node:fs";
import { resolve, relative } from "node:path";

const argv = process.argv.slice(2);
const flag = (n, d) => { const i = argv.indexOf(`--${n}`); return i >= 0 && argv[i + 1] ? argv[i + 1] : d; };
const URL = `${flag("url", "http://127.0.0.1:5180")}/vfx-lab.html`;
const ONLY = flag("skill", null);

const ROOT = resolve(import.meta.dirname, "..");
const OUT = resolve(ROOT, "shots/stages");
const REFS = resolve(ROOT, "refs");
mkdirSync(OUT, { recursive: true });

/** 三个阶段。这三个点不是随便取的：
 *  25% 起手已经成形但还没到最大
 *  55% 主体最饱满 —— 技能的"证件照"
 *  85% 收尾，看得出留下了什么 */
const STAGES = [
  { at: 0.25, name: "起手" },
  { at: 0.55, name: "中段" },
  { at: 0.85, name: "收尾" },
];

const browser = await chromium.launch({
  args: ["--use-gl=angle", "--use-angle=default", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1440, height: 810 } });
const errors = [];
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text().slice(0, 160)); });
page.on("pageerror", (e) => errors.push(`pageerror: ${e.message.slice(0, 160)}`));

console.log(`打开 ${URL}`);
await page.goto(URL, { waitUntil: "networkidle", timeout: 90000 });
await page.waitForFunction(() => window.__lab?.forge, null, { timeout: 180000 });

let catalog = await page.evaluate(() => window.__lab.forge.catalog);
if (ONLY) {
  const ids = new Set(ONLY.split(",").map((id) => id.trim()).filter(Boolean));
  catalog = catalog.filter((c) => ids.has(c.id));
}
if (!catalog.length) { console.log(`没有技能匹配 --skill ${ONLY}`); await browser.close(); process.exit(1); }

const CLIP = { x: 0, y: 0, width: 1140, height: 810 };
const rows = [];

for (const s of catalog) {
  const shots = [];
  for (const st of STAGES) {
    await page.evaluate(([id, at]) => {
      window.__lab.state.skill = id;
      window.__lab.polish.select(id);
      // 实拍必须停表。短技能在截图前等待 200ms 时可能已经播完并被 loop
      // 重新施放，85% 截图实际会变成下一轮的 2%（断喝/碑压都踩中过）。
      window.__lab.state.playing = false;
      window.__lab.seekTo(window.__lab.forge.abilities.get(id).duration * at);
    }, [s.id, st.at]);
    await page.waitForTimeout(200);
    const file = `${s.id}-${Math.round(st.at * 100)}.png`;
    await page.screenshot({ path: resolve(OUT, file), clip: CLIP, timeout: 60000 });
    shots.push({ file, name: st.name, at: st.at });
  }

  /* 参考图：refs/<id>/ 下按文件名排序取前三张。
     没有参考图**不算失败** —— 存量技能是先做后补的，
     这个脚本的作用是把缺口显示出来，不是拦住构建。 */
  const dir = resolve(REFS, s.id);
  let refs = [];
  if (existsSync(dir)) {
    refs = readdirSync(dir)
      .filter((f) => /\.(png|jpe?g|webp)$/i.test(f))
      .sort()
      .slice(0, 3)
      .map((f) => relative(OUT, resolve(dir, f)).replace(/\\/g, "/"));
  }
  rows.push({ ...s, shots, refs });
  console.log(`${refs.length ? "✓" : "○"} ${s.label.padEnd(4)} 三阶段已拍${refs.length ? ` · 参考图 ${refs.length} 张` : " · 缺参考图"}`);
}

/* ── 输出对照页 ──
 * 生成 HTML 而不是拼一张大图：HTML 里可以点开看原图，
 * 而且加参考图之后重跑就自动出现，不用改脚本。 */
const html = `<!doctype html>
<meta charset="utf-8">
<title>技能三阶段对照</title>
<style>
  body { margin:0; background:#0d0b0a; color:#e8e2da;
    font:13px/1.6 "PingFang SC","Microsoft YaHei",system-ui,sans-serif; padding:20px 24px; }
  h1 { font-size:17px; margin:0 0 4px; }
  .sub { color:#8b8178; font-size:12px; margin-bottom:22px; }
  .skill { margin-bottom:34px; border-top:1px solid #2e2823; padding-top:14px; }
  .skill h2 { font-size:14px; margin:0 0 10px; }
  .skill h2 small { color:#8b8178; font-weight:400; margin-left:8px; font-size:11px; }
  .grid { display:grid; grid-template-columns:repeat(3,1fr); gap:10px; }
  figure { margin:0; }
  figure img { width:100%; display:block; border:1px solid #2e2823; border-radius:3px; background:#000; }
  figcaption { color:#8b8178; font-size:11px; margin-top:4px; }
  .refs { margin-top:10px; }
  .refs .grid img { border-color:#4d3a2a; }
  .missing { color:#7c736b; font-size:11px; padding:10px 12px;
    border:1px dashed #3a322c; border-radius:3px; margin-top:10px; }
  .missing code { color:#d8a08a; }
</style>
<h1>技能三阶段对照</h1>
<div class="sub">
  上排＝实拍（25% / 55% / 85%），下排＝参考图。逐帧对照，看的是<b>时间编排</b>不是单帧好看。<br>
  参考图放到 <code>refs/&lt;技能id&gt;/</code>，按 <code>01- 02- 03-</code> 命名即可自动出现。
</div>
${rows.map((r) => `
<div class="skill">
  <h2>${r.label}<small>${r.id} · ${r.duration}s · ${r.aim?.shape ?? "?"}</small></h2>
  <div class="grid">
    ${r.shots.map((s) => `<figure><img src="${s.file}"><figcaption>${s.name} ${Math.round(s.at * 100)}%</figcaption></figure>`).join("")}
  </div>
  ${r.refs.length
    ? `<div class="refs"><div class="grid">${r.refs.map((f, i) =>
        `<figure><img src="${f}"><figcaption>参考 ${i + 1}</figcaption></figure>`).join("")}</div></div>`
    : `<div class="missing">缺参考图 —— 放到 <code>refs/${r.id}/</code>，
        用 <code>refkit.py</code> 采集（见 src/forge/WORKFLOW.md）</div>`}
</div>`).join("")}
`;
writeFileSync(resolve(OUT, "index.html"), html, "utf8");

await browser.close();
console.log("");
if (errors.length) console.log(`⚠ 控制台有 ${errors.length} 条错误：${errors[0]}`);
console.log(`对照页 → ${resolve(OUT, "index.html")}`);
const missing = rows.filter((r) => !r.refs.length).length;
if (missing) console.log(`○ ${missing}/${rows.length} 个技能还没有参考图`);
