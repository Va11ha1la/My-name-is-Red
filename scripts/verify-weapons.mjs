/**
 * 验武器 GLB 是否符合接入约定。
 *
 * ── 为什么必须验 ──
 * 上一代摩托变形的交接说明写着"一条 Scene 动画"，文件里其实是 **57 条**
 * （每个对象一条），照文档写的接入代码直接跑不起来。这次的武器动画是
 * `export_animation_mode="SCENE"` 导出的，理论上会合成一条 —— 但"理论上"
 * 正是上次翻车的地方。导出参数写对了不等于文件里就是对的，要拿文件核。
 *
 * 判据（每件武器）：
 *   1. 恰好一条动画，名字 = 约定的 clip 名
 *   2. 时长 = (帧数-1)/24，容差 0.05s
 *   3. 部件数 = 拆分时的件数（少一件就是导出漏了隐藏对象）
 *   4. 每个部件都有 translation 轨道（没有的话它在动画里是死的）
 *   5. 第 1 帧和最后一帧的部件位置**不同**（否则动画是空的）
 *   6. 三角面在预算内
 *
 * 判据 5 是这里最要紧的一条：前四条全过、动画却是一潭死水，这种情况
 * 只有把采样值读出来比一比才发现得了。
 *
 * 用法: node scripts/verify-weapons.mjs
 */

import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";

const DIR = resolve(import.meta.dirname, "../public/models/weapons");
const SPEC = [
  { file: "qianren.glb", clip: "Qianren_Shatter", parts: 20, frames: 56, budget: 62000 },
  { file: "zhuque.glb", clip: "Zhuque_Unfold", parts: 9, frames: 40, budget: 62000 },
  { file: "guanri.glb", clip: "Guanri_Slide", parts: 8, frames: 44, budget: 62000 },
  { file: "fuyou.glb", clip: "Fuyou_Assemble", parts: 7, frames: 52, budget: 42000 },
  { file: "zhenyue.glb", clip: "Zhenyue_Deploy", parts: 9, frames: 52, budget: 62000 },
];

const FAIL = [];
const ok = (cond, label, detail = "") => {
  console.log(`  ${cond ? "✓" : "✗"} ${label}${detail ? "  " + detail : ""}`);
  if (!cond) FAIL.push(label);
};

/** 解 GLB：JSON chunk + BIN chunk */
function readGlb(path) {
  const buf = readFileSync(path);
  if (buf.readUInt32LE(0) !== 0x46546c67) throw new Error("不是 GLB");
  const jsonLen = buf.readUInt32LE(12);
  const json = JSON.parse(buf.subarray(20, 20 + jsonLen).toString("utf8"));
  const binStart = 20 + jsonLen + 8;
  return { json, bin: buf.subarray(binStart), bytes: buf.length };
}

const COMPONENT = { 5126: Float32Array, 5123: Uint16Array, 5125: Uint32Array, 5121: Uint8Array };
function readAccessor(json, bin, index) {
  const acc = json.accessors[index];
  const view = json.bufferViews[acc.bufferView];
  const Ctor = COMPONENT[acc.componentType];
  const per = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 }[acc.type];
  const offset = (view.byteOffset ?? 0) + (acc.byteOffset ?? 0);
  return new Ctor(bin.buffer, bin.byteOffset + offset, acc.count * per);
}

for (const spec of SPEC) {
  const path = resolve(DIR, spec.file);
  console.log(`\n${spec.file}`);
  if (!existsSync(path)) {
    ok(false, `${spec.file} 存在`);
    continue;
  }
  const { json, bin, bytes } = readGlb(path);
  const nodes = json.nodes ?? [];
  const anims = json.animations ?? [];
  const meshNodes = nodes.filter((n) => n.mesh !== undefined);

  console.log(
    `  ${(bytes / 1024 / 1024).toFixed(2)}MB · 节点 ${nodes.length} · 网格节点 ${meshNodes.length} · 动画 ${anims.length}`
  );

  ok(anims.length === 1, "恰好一条动画（上一代资产在这里是 57 条）", `${anims.length} 条：${anims.map((a) => a.name).join(", ")}`);
  const master = anims[0];
  ok(master?.name === spec.clip, `动画名是 ${spec.clip}`, master?.name ?? "无");

  let duration = 0;
  if (master) {
    for (const s of master.samplers) {
      const acc = json.accessors[s.input];
      if (acc?.max?.[0] !== undefined) duration = Math.max(duration, acc.max[0]);
    }
  }
  const expect = (spec.frames - 1) / 24;
  ok(Math.abs(duration - expect) < 0.05, `时长 ≈ 1–${spec.frames} 帧 @24fps`, `${duration.toFixed(3)}s（期望 ${expect.toFixed(3)}s）`);

  ok(meshNodes.length === spec.parts, `部件数 = ${spec.parts}`, `${meshNodes.length} 个`);

  // 每个网格节点都要有 translation 轨道
  const animated = new Map();
  for (const ch of master?.channels ?? []) {
    const n = ch.target?.node;
    if (n === undefined) continue;
    if (!animated.has(n)) animated.set(n, new Map());
    animated.get(n).set(ch.target.path, ch.sampler);
  }
  const meshIdx = nodes.map((n, i) => (n.mesh !== undefined ? i : -1)).filter((i) => i >= 0);
  const missing = meshIdx.filter((i) => !animated.get(i)?.has("translation"));
  ok(missing.length === 0, "每个部件都有 translation 轨道", missing.length ? `缺：${missing.map((i) => nodes[i].name).join(", ")}` : "");

  /* 判据 5：动画不是一潭死水。
   *
   * ── 第一版这条判据是错的 ──
   * 我原本比"首尾帧位置是否不同"，千刃实测 0.000m 判成不符 —— 但它的动画
   * 明明是好的（渲染图里碎裂清清楚楚）。原因是**碎裂本来就首尾同态**：
   * 完整刀 → 炸开 → 合回完整刀，最后一帧当然等于第一帧。
   * 展开类动画（戟/枪/炮）首尾不同，碎裂类首尾相同，用同一条判据必然误判其一。
   *
   * 正确的判据是「**任一采样点**偏离起始位置足够远」—— 它对两类都成立，
   * 而且真正想验的就是这件事：轨道里到底有没有内容。 */
  let maxMove = 0;
  let moverName = "";
  for (const i of meshIdx) {
    const sampler = animated.get(i)?.get("translation");
    if (sampler === undefined) continue;
    const out = readAccessor(json, bin, master.samplers[sampler].output);
    if (out.length < 6) continue;
    for (let k = 3; k < out.length; k += 3) {
      const d = Math.hypot(out[k] - out[0], out[k + 1] - out[1], out[k + 2] - out[2]);
      if (d > maxMove) {
        maxMove = d;
        moverName = nodes[i].name;
      }
    }
  }
  ok(maxMove > 0.02, "轨道里确实有位移（动画不是空的）", `峰值偏移 ${maxMove.toFixed(3)}m（${moverName}）`);

  let tris = 0;
  for (const n of meshNodes) {
    for (const prim of json.meshes[n.mesh].primitives) {
      const count =
        prim.indices !== undefined
          ? json.accessors[prim.indices].count
          : json.accessors[prim.attributes.POSITION].count;
      tris += count / 3;
    }
  }
  ok(tris <= spec.budget, `三角面 ≤ ${spec.budget}`, `${Math.round(tris)}`);
}

console.log(
  FAIL.length ? `\n✗ ${FAIL.length} 条不符：${FAIL.join(" / ")}` : "\n✓ 五件武器全部符合接入约定"
);
process.exit(FAIL.length ? 1 : 0);
