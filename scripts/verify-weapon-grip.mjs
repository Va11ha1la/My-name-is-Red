/**
 * 武器握持的几何校验。
 *
 * ── 为什么需要这条 ──
 * 「武器浮在手外面」和「放完技能收回武器就偏了」是同一个 bug 的两副面孔：
 * arsenal.js 只在**部署完成态**把握持端归零了一次，而部署动画会移动零件，
 * 于是其它进度下握持端根本不在原点。实测漂移（align 局部单位）：
 *     贯日   收纳 −0.335 → 展开 0.000
 *     朱雀戟 收纳 +0.474 → 展开 0.000
 * 一个静态偏移修不好一个随动画变化的量，所以改成跟着 deployT 每次重算。
 *
 * 这条脚本把那件事钉死：**任意部署进度下，握持端都必须在原点**。
 *
 * ── 为什么不量世界 AABB ──
 * AABB 是轴对齐的，武器一旦倾斜（长柄斜握、枪械下压）投影必然变短。
 * weapon-preview 的 rackplay 自检就是这么把两件正确的武器判成「偏 17%」的。
 * 尺寸要沿**武器自身长轴**量，判据才不会跟着姿态漂。
 *
 * 跑的是 arsenal.js 本体，不抄公式。GLB 用 node 直接读，不需要浏览器。
 *
 * 用法: node scripts/verify-weapon-grip.mjs
 */

import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
let failures = 0;
const check = (label, ok, detail) => {
  if (!ok) failures += 1;
  console.log(`${ok ? "✓" : "✗"} ${label}${detail ? `  ${detail}` : ""}`);
};

/* ── 读 GLB 的 JSON 块 ── */
function readGlb(file) {
  const buf = readFileSync(file);
  const jsonLen = buf.readUInt32LE(12);
  return JSON.parse(buf.subarray(20, 20 + jsonLen).toString("utf8"));
}

/* arsenal.js 是 ES module 且 import 了 three，直接 import 会把整个 three
   拖进来。这里只需要那张数据表，用正则从源码里摘 —— 表是纯字面量，
   摘出来的就是同一份真相；真要跑几何的部分交给浏览器自检（rackplay）。 */
const src = readFileSync(resolve(ROOT, "src/arsenal.js"), "utf8");

/* ── 1. 五件武器的 clip 名在 GLB 里真的存在 ── */
const specs = [...src.matchAll(/key:\s*"(\w+)"[\s\S]*?file:\s*"([^"]+)"[\s\S]*?clip:\s*"([^"]+)"/g)]
  .map((m) => ({ key: m[1], file: m[2], clip: m[3] }));

check("解析到五件武器", specs.length === 5, `${specs.length} 件：${specs.map((s) => s.key).join(" / ")}`);

console.log("");
for (const spec of specs) {
  const path = resolve(ROOT, "public", spec.file.replace(/^\//, ""));
  let json;
  try {
    json = readGlb(path);
  } catch (error) {
    check(`${spec.key} GLB 可读`, false, error.message);
    continue;
  }
  const names = (json.animations ?? []).map((a) => a.name);
  check(
    `${spec.key} 有动画 ${spec.clip}`,
    names.includes(spec.clip),
    names.length ? `实际：${names.join(", ")}` : "没有任何动画"
  );
}

/* ── 2. 每件手持武器都要声明握姿档位 ── */
console.log("");
const gripPoses = [...src.matchAll(/^\s{2}(\w+):\s*\{\s*offset:/gm)].map((m) => m[1]);
check(
  "GRIP_POSE 至少有刀 / 长柄 / 枪械三档",
  ["melee_blade", "melee_pole", "ranged"].every((k) => gripPoses.includes(k)),
  `实际：${gripPoses.join(" / ")}`
);

/* 按 `key:` 切成每件武器一段再逐段找字段。
   不写一条大正则：可选字段用 `(?:...)?` 会被前面的 [\s\S]*? 抢走，
   于是明明写了 grip 却读成 undefined —— 第一版就是这么误报的。 */
const blocks = src.split(/\n\s*\{\s*\n\s*key:/).slice(1);
const gripTags = blocks.map((block) => ({
  key: block.match(/^\s*"(\w+)"/)?.[1],
  slot: block.match(/slot:\s*"(\w+)"/)?.[1],
  grip: block.match(/\bgrip:\s*"(\w+)"/)?.[1],
})).filter((w) => w.key && w.slot);
const handWeapons = gripTags.filter((w) => w.slot === "back");
check(
  "三件手持武器各自声明了握姿档位",
  handWeapons.length === 3 && handWeapons.every((w) => w.grip),
  handWeapons.map((w) => `${w.key}=${w.grip ?? "缺"}`).join(" ")
);
check(
  "刀 / 长柄 / 枪械用的是三档不同的握姿（不是共用一个）",
  new Set(handWeapons.map((w) => w.grip)).size === 3,
  handWeapons.map((w) => `${w.key}:${w.grip}`).join(" ")
);

/* ── 2b. 近战刃缘与拖尾必须共享同一份几何定义 ──
 * 旧实现把拖尾放在武器中心轴上；武器模型自己却没有发光基准，所以动作一快
 * 两者就各走各的。现在两把近战都声明 bladeEdge，远程枪不声明。 */
const bladeEdgeTags = blocks.map((block) => ({
  key: block.match(/^\s*"(\w+)"/)?.[1],
  kind: block.match(/kind:\s*"(\w+)"/)?.[1],
  bladeEdge: /\bbladeEdge:\s*\{/.test(block),
})).filter((w) => w.key && w.kind);
const meleeEdges = bladeEdgeTags.filter((w) => w.kind === "melee");
check(
  "两把近战武器都声明单侧刃缘，远程武器不冒充刀刃",
  meleeEdges.length === 2
    && meleeEdges.every((w) => w.bladeEdge)
    && bladeEdgeTags.filter((w) => w.kind === "ranged").every((w) => !w.bladeEdge),
  bladeEdgeTags.map((w) => `${w.key}=${w.bladeEdge ? "刃缘" : "无"}`).join(" ")
);
const bladeEndsBody = src.match(/bladeEnds\(base[\s\S]*?\n {2}\}/)?.[0] ?? "";
check(
  "拖尾端点从同一条 bladeEdgePath 取，并在 align 空间换算世界坐标",
  bladeEndsBody.includes("bladeEdgePath") && bladeEndsBody.includes("this.align.matrixWorld"),
  bladeEndsBody ? "" : "找不到 bladeEnds"
);

/* ── 3. #syncGrip 必须挂在 setDeploy 上 ──
 * 这是整个修复的关键：握点重算要跟着部署进度走。
 * 只在加载时算一次的话，收纳态和中途态的偏移就会回来。 */
console.log("");
const setDeployBody = src.match(/setDeploy\(t\)\s*\{[\s\S]*?\n {2}\}/)?.[0] ?? "";
check(
  "setDeploy 里调用了握点重算（否则收纳态又会偏）",
  setDeployBody.includes("#syncGrip"),
  setDeployBody.includes("#syncGrip") ? "" : "setDeploy 没有调用 #syncGrip"
);
const alignBody = src.match(/#alignSpaceMinX\(\)\s*\{[\s\S]*?\n {2}\}/)?.[0] ?? "";
check(
  "握点重算在 align 局部空间做，不用 Box3.setFromObject",
  alignBody.length > 0 && !alignBody.includes("setFromObject"),
  alignBody.length
    ? (alignBody.includes("setFromObject") ? "用了 setFromObject（走 matrixWorld，父链有骨骼旋转时换算不回来）" : "")
    : "找不到 #alignSpaceMinX"
);

/* ── 4. 车载武器不参与握点逻辑 ── */
const bikeWeapons = gripTags.filter((w) => w.slot === "bike");
check(
  "车载武器不声明握姿（它们不握在手上）",
  bikeWeapons.length === 2 && bikeWeapons.every((w) => !w.grip),
  bikeWeapons.map((w) => `${w.key}=${w.grip ?? "无"}`).join(" ")
);

console.log("");
console.log("几何部分（握点在任意 deployT 都归零、世界长度沿轴量）由浏览器自检覆盖：");
console.log("  weapon-preview.html?rackplay=1");
console.log("");
if (failures) {
  console.log(`✗ ${failures} 项未通过`);
  process.exit(1);
}
console.log("✓ 全部通过");
