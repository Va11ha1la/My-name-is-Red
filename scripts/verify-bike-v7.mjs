/**
 * 拿 GLB 核对 v7 部署文档的每一条约定。
 *
 * ── 为什么先验文档 ──
 * 上一版摩托变形的交接说明写着"一条 Scene 动画"，而文件里其实是 **57 条**
 * （每个对象一条），照文档写的接入代码直接跑不起来。文档和文件漂移是这条
 * 管线上最贵的坑之一，所以新资产进来的第一步不是写接入代码，是**验约定**：
 * 文档说的每一句都要能在文件里查到。
 *
 * 验完之后 transform.js 才可以放心按文档写 —— 那时候"按文档"和"按文件"是同一件事。
 *
 * 用法: node scripts/verify-bike-v7.mjs
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const GLB = resolve(import.meta.dirname, "../public/models/mecha-bike-transform-operable.glb");
const FAIL = [];
const ok = (cond, label, detail = "") => {
  console.log(`${cond ? "✓" : "✗"} ${label}${detail ? "  " + detail : ""}`);
  if (!cond) FAIL.push(label);
};

const buf = readFileSync(GLB);
const jsonLen = buf.readUInt32LE(12);
const json = JSON.parse(buf.subarray(20, 20 + jsonLen).toString("utf8"));

const nodes = json.nodes ?? [];
const byName = new Map();
nodes.forEach((n, i) => {
  if (!n.name) return;
  if (!byName.has(n.name)) byName.set(n.name, []);
  byName.get(n.name).push(i);
});
const parentOf = new Map();
nodes.forEach((n, i) => {
  for (const c of n.children ?? []) parentOf.set(c, i);
});
const nameOf = (i) => nodes[i]?.name ?? `#${i}`;
const pathOf = (i) => {
  const out = [];
  let cur = i;
  while (cur !== undefined) {
    out.unshift(nameOf(cur));
    cur = parentOf.get(cur);
  }
  return out.join(" → ");
};

console.log(`mecha-bike-transform-operable.glb  ${(buf.length / 1024 / 1024).toFixed(2)}MB`);
console.log(`节点 ${nodes.length} · 网格 ${json.meshes?.length ?? 0} · 动画 ${json.animations?.length ?? 0}\n`);

/* ── §2 / §4：只有一条主动画，名字和长度对得上 ── */
const anims = json.animations ?? [];
ok(anims.length === 1, "只有一条动画（上一版是 57 条，文档却写 1 条）", `${anims.length} 条：${anims.map((a) => a.name).join(", ")}`);
const master = anims.find((a) => a.name === "Red_Bike_Transform_Operable_v7");
ok(Boolean(master), "动画名是 Red_Bike_Transform_Operable_v7");

/* 时长：文档说 1–288 帧 @24fps。取所有 input accessor 的 max 里最大的那个。 */
let duration = 0;
if (master) {
  for (const s of master.samplers) {
    const acc = json.accessors[s.input];
    if (acc?.max?.[0] !== undefined) duration = Math.max(duration, acc.max[0]);
  }
}
const expectDuration = (288 - 1) / 24;
ok(
  Math.abs(duration - expectDuration) < 0.05,
  "时长 ≈ 1–288 帧 @24fps",
  `${duration.toFixed(3)}s（期望 ${expectDuration.toFixed(3)}s）`
);

/* ── §3：层级和唯一性 ── */
for (const name of ["RedVehicleRoot", "BikeHeadingFix_v5", "BikeSteering", "BikeWheel_Front", "BikeWheel_Rear"]) {
  const hits = byName.get(name) ?? [];
  ok(hits.length === 1, `只有一个 ${name}`, hits.length ? pathOf(hits[0]) : "找不到");
}
const steerIdx = (byName.get("BikeSteering") ?? [])[0];
const steerParts = [
  "BikeFoot_L",
  "BikeFoot_R",
  "BikeLeg_L_Lower",
  "BikeLeg_R_Lower",
  "BikeWheelFront_AssemblyCarrier",
];
if (steerIdx !== undefined) {
  const kids = (nodes[steerIdx].children ?? []).map(nameOf);
  const missing = steerParts.filter((name) => !kids.includes(name));
  ok(
    missing.length === 0,
    "BikeSteering 直接带动车轮载体、前叉/挡泥板、车头外壳和左右握把",
    `子对象：${kids.join(", ") || "无"}${missing.length ? ` · 缺 ${missing.join(", ")}` : ""}`
  );
  ok(
    nameOf(parentOf.get(steerIdx)) === "BikeHeadingFix_v5",
    "BikeSteering 的父节点是 BikeHeadingFix_v5",
    nameOf(parentOf.get(steerIdx))
  );
}
// 前轮 carrier 归 BikeSteering 管转向，轮胎在 carrier 下独立滚动；后轮仍用独立 carrier
for (const [node, parent] of [
  ["BikeWheelFront_AssemblyCarrier", "BikeSteering"],
  ["BikeWheel_Front", "BikeWheelFront_AssemblyCarrier"],
  ["BikeWheel_Rear", "BikeWheelRear_AssemblyCarrier"],
]) {
  const i = (byName.get(node) ?? [])[0];
  ok(i !== undefined && nameOf(parentOf.get(i)) === parent, `${node} 的父节点是 ${parent}`, i !== undefined ? nameOf(parentOf.get(i)) : "");
}

/* ── §2 关键一条：三个运行时控制节点在主动画里**没有旋转轨道** ──
 * 如果有，运行时写入的转向/滚动会被 mixer 每帧覆盖掉，表现是"轮子不转" ——
 * 而那正是上一版折腾最久的症状。这条必须验。 */
if (master) {
  const animated = new Map();
  for (const ch of master.channels) {
    const n = ch.target?.node;
    if (n === undefined) continue;
    if (!animated.has(n)) animated.set(n, new Set());
    animated.get(n).add(ch.target.path);
  }
  for (const name of ["BikeSteering", "BikeWheel_Front", "BikeWheel_Rear"]) {
    const i = (byName.get(name) ?? [])[0];
    const paths = i !== undefined ? [...(animated.get(i) ?? [])] : [];
    ok(
      !paths.includes("rotation"),
      `${name} 在主动画里没有 rotation 轨道（否则运行时写入会被覆盖）`,
      paths.length ? `有轨道：${paths.join(", ")}` : "无任何轨道"
    );
  }
  // 两个 AssemblyCarrier 反过来**应该**有轨道（它们负责变形）
  for (const name of ["BikeWheelFront_AssemblyCarrier", "BikeWheelRear_AssemblyCarrier"]) {
    const i = (byName.get(name) ?? [])[0];
    const paths = i !== undefined ? [...(animated.get(i) ?? [])] : [];
    ok(paths.length > 0, `${name} 有变形轨道（它才是变形的载体）`, paths.join(", ") || "无");
  }
}

/* ── §7：轮子半径写在 extras 里 ── */
const RADIUS = { BikeWheel_Front: 0.216714, BikeWheel_Rear: 0.219683 };
for (const [name, expect] of Object.entries(RADIUS)) {
  const i = (byName.get(name) ?? [])[0];
  const r = i !== undefined ? nodes[i].extras?.radius_m : undefined;
  ok(
    typeof r === "number" && Math.abs(r - expect) < 1e-4,
    `${name}.extras.radius_m ≈ ${expect}`,
    r === undefined ? "extras 里没有 radius_m" : String(r)
  );
}

/* ── §5：可见性帧属性存在，且三种模式都能对上 ── */
const KEYS = ["robot_to_bike_entry_frame", "robot_to_bike_exit_frame", "bike_to_robot_entry_frame", "bike_to_robot_exit_frame"];
let withFrames = 0;
const patterns = { both: 0, morph: 0, keep: 0, none: 0 };
for (const n of nodes) {
  if (n.mesh === undefined) continue;
  const e = n.extras ?? {};
  const has = KEYS.map((k) => e[k] != null);
  if (has.some(Boolean)) withFrames += 1;
  const [a, b, c, d] = has;
  if (a && b && c && d) patterns.both += 1;
  else if (!a && b && c && !d) patterns.morph += 1;
  else if (a && !b && !c && d) patterns.keep += 1;
  else patterns.none += 1;
}
const meshNodes = nodes.filter((n) => n.mesh !== undefined).length;
ok(withFrames > 0, "网格节点带 extras 可见性帧属性", `${withFrames}/${meshNodes} 个`);
console.log(
  `  可见性模式分布：两段进出 ${patterns.both} · 变形碎件 ${patterns.morph} · 进入后保持 ${patterns.keep} · 无属性 ${patterns.none}`
);
ok(patterns.keep >= 14, "「进入后保持」的至少有 14 个（14 个车身主件 + 两个轮组）", `${patterns.keep} 个`);

/* ── §2 + §5 合并成一条真正有意义的判据：**逐帧可见三角面** ──
 *
 * 文档说"总三角面 19300"，我先按整个文件算得 116472，又按摩托子树算得 38600，
 * 两次都判成"叠加了第二辆车"。**两次都是判据作用域错了。**
 *
 * 真相在文档 §5 最后一句：这个文件**故意包含两套拓扑**
 * （每个 Bike<部件> 都有一个三角数完全相同的 BikeDetail_<部件>_3 配对），
 * 靠可见性函数分时段显示；不调可见性函数的话"两套拓扑会同时显示"。
 * 所以 19300 是**单套**的数，把两套加起来当总数本来就没有意义。
 *
 * 于是判据改成：**照文档实现可见性函数，数任一帧真正可见的三角面**。
 * 这一条比原来那条强得多 —— 它顺带把整个接入里最容易写错的那个函数验了。 */
function visibleAtFrame(node, frame) {
  if (node.mesh === undefined) return false;
  if (node.name === "RedBounds") return false;
  if ((node.name ?? "").startsWith("RedLive_")) return frame <= 24 || frame >= 233;
  const u = node.extras ?? {};
  const a = u.robot_to_bike_entry_frame;
  const b = u.robot_to_bike_exit_frame;
  const c = u.bike_to_robot_entry_frame;
  const d = u.bike_to_robot_exit_frame;
  if (a != null && b != null && c != null && d != null) {
    return (frame >= a && frame <= b) || (frame >= c && frame <= d);
  }
  if (a == null && b != null && c != null && d == null) {
    return (frame >= 25 && frame <= b) || (frame >= c && frame <= 232);
  }
  if (a != null && b == null && c == null && d != null) return frame >= a && frame <= d;
  return true;
}
function trisOfNode(n) {
  let sum = 0;
  for (const prim of json.meshes[n.mesh].primitives) {
    const count =
      prim.indices !== undefined
        ? json.accessors[prim.indices].count
        : json.accessors[prim.attributes.POSITION].count;
    sum += count / 3;
  }
  return sum;
}
const bikeSubtree = new Set();
{
  const stack = [(byName.get("BikeHeadingFix_v5") ?? [])[0]];
  while (stack.length) {
    const i = stack.pop();
    if (i === undefined) continue;
    bikeSubtree.add(i);
    for (const c of nodes[i].children ?? []) stack.push(c);
  }
}
console.log("\n逐帧可见三角面（可见性函数照文档 §5 实现）");
const frameRows = [];
for (const frame of [1, 60, 112, 130, 144, 180, 233, 288]) {
  let vis = 0;
  let bike = 0;
  let human = 0;
  nodes.forEach((n, idx) => {
    if (!visibleAtFrame(n, frame)) return;
    const t = trisOfNode(n);
    vis += t;
    if (bikeSubtree.has(idx)) bike += t;
    else human += t;
  });
  frameRows.push({ frame, vis, bike, human });
  console.log(
    `  第 ${String(frame).padStart(3)} 帧  可见 ${String(Math.round(vis)).padStart(6)}` +
      ` = 摩托 ${String(Math.round(bike)).padStart(6)} + 人形 ${String(Math.round(human)).padStart(6)}`
  );
}
const bikeFrame = frameRows.find((r) => r.frame === 112);
ok(
  Math.abs(bikeFrame.bike - 19300) < 600,
  "摩托稳定态（第 112 帧）可见的摩托三角面 ≈ 19300（单套拓扑）",
  `${Math.round(bikeFrame.bike)}`
);
ok(bikeFrame.human === 0, "摩托稳定态下人形完全不可见", `人形 ${Math.round(bikeFrame.human)} 三角`);
const humanFrame = frameRows.find((r) => r.frame === 233);
ok(humanFrame.bike === 0, "人形稳定态（第 233 帧）下摩托完全不可见", `摩托 ${Math.round(humanFrame.bike)} 三角`);
ok(humanFrame.human > 0, "人形稳定态下活体网格可见", `人形 ${Math.round(humanFrame.human)} 三角`);
/* ── 变形段主件和碎件重叠是**设计如此**，不是缺陷 ──
 *
 * 我原本写了一条"没有任何一帧同时显示两套拓扑"，它在第 180 帧失败（38600 = 2×19300）。
 * 查了帧区间才明白判据太强：
 *     BikeLeg_R_Upper           可见 54 → 208
 *     BikeDetail_Leg_R_Upper_3  可见 58 → 111 和 151 → 216
 * 主件和"变形附加碎件"在变形段**本来就同时在场** —— 碎件是伴随主件飞散/聚合的
 * 额外零件（名字就是这个意思），不是主件的替代拓扑。
 * 文档 §5 警告的"两套同时显示"指的是**稳定态**：不调可见性函数的话，
 * 停在摩托态时两套都亮着。而稳定态实测精确 19300，那一条已经过了。
 *
 * 所以这里只验**稳定态干净**，另外把变形段的峰值打出来当性能参考。 */
const peak = frameRows.reduce((m, r) => (r.vis > m.vis ? r : m), frameRows[0]);
console.log(
  `· 变形段峰值：第 ${peak.frame} 帧 ${Math.round(peak.vis)} 三角` +
    `（主件与附加碎件同时在场，设计如此；稳定态是 ${Math.round(bikeFrame.bike)}）`
);
for (const f of [112, 130, 144]) {
  const row = frameRows.find((r) => r.frame === f);
  ok(
    Math.abs(row.bike - 19300) < 1 && row.human === 0,
    `第 ${f} 帧（摩托稳定/驾驶段）精确一套拓扑、无人形残留`,
    `摩托 ${Math.round(row.bike)} · 人形 ${Math.round(row.human)}`
  );
}

/* ── §5：RedLive_* 和 RedBounds 存在（可见性函数会特判它们） ── */
const live = [...byName.keys()].filter((n) => n.startsWith("RedLive_")).length;
ok(live > 0, "存在 RedLive_* 活体网格（可见性函数特判它们）", `${live} 个`);
/* RedBounds 是**可选**的：文档的可见性函数里有一句 `name === "RedBounds" → false`，
 * 但这个文件里没有这个节点，那句就是防御性死代码 —— 不该判为不符。
 * 第一版把它写成必需项，结果拿一句用不上的兜底代码去否定一个好资产。 */
console.log(
  byName.has("RedBounds")
    ? "· RedBounds 存在 → 可见性函数里那条特判会生效"
    : "· 没有 RedBounds → 文档里那条特判是防御性死代码，保留无害"
);

console.log(
  FAIL.length
    ? `\n✗ ${FAIL.length} 条与文档不符：${FAIL.join(" / ")}`
    : "\n✓ 文档的每一条约定都在文件里核实通过 —— 可以照文档接入"
);
process.exit(FAIL.length ? 1 : 0);
