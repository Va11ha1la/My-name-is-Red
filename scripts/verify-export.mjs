/**
 * 验导出的 BVH 能被本项目的解析器读回，且姿态和 GLB 里的原始 clip 一致。
 *
 * ── 为什么必须往返验 ──
 * 导出格式最容易出的错是"文件长得像 BVH、但语义错了"：欧拉角顺序反了、
 * 角度用了弧度、OFFSET 写成世界坐标而不是相对父骨骼。这些错误**文件本身
 * 完全合法**，工具能打开，只是骨骼姿势全乱 —— 肉眼看导出的文本发现不了。
 *
 * 唯一可靠的判据是**往返**：BVH 解析回来跑 FK，和直接从 GLB 采样的
 * 骨骼世界坐标比。误差小就说明这条 BVH 真的携带了同一套姿态。
 *
 * 这条管线上已经有先例：诊断脚本自己抄了一份 FK，两边漂移之后诊断结论
 * 悄悄变成假的。所以这里用的是 lib/bvh.mjs —— 和 retarget-bvh.mjs 同一份代码，
 * 也就是将来真正灌回时会用的那一份。
 *
 * 用法: node scripts/verify-export.mjs [clip 名...]
 */

import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import * as THREE from "three";
import { parseBvh, bvhForward } from "./lib/bvh.mjs";
import { readGlb } from "./lib/rig.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const DIR = resolve(ROOT, "export/clips");
const GLB = resolve(ROOT, "public/models/mecha.glb");

const manifest = JSON.parse(readFileSync(resolve(DIR, "manifest.json"), "utf8"));
const only = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const targets = manifest.clips.filter((c) => !only.length || only.includes(c.name));

const { json, bin } = readGlb(GLB);
const COMPONENT = { 5126: Float32Array, 5123: Uint16Array, 5125: Uint32Array, 5121: Uint8Array };
const PER = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };
function accessor(index) {
  const acc = json.accessors[index];
  const view = json.bufferViews[acc.bufferView];
  const Ctor = COMPONENT[acc.componentType];
  const offset = (view.byteOffset ?? 0) + (acc.byteOffset ?? 0);
  return new Ctor(bin.buffer, bin.byteOffset + offset, acc.count * PER[acc.type]);
}

const nodes = json.nodes;
const skin = json.skins[0];
const jointSet = new Set(skin.joints);
const parentOf = new Map();
nodes.forEach((n, i) => { for (const c of n.children ?? []) parentOf.set(c, i); });
const byName = new Map();
for (const j of skin.joints) byName.set(nodes[j].name, j);

function bindTRS(i) {
  const n = nodes[i];
  return {
    t: new THREE.Vector3().fromArray(n.translation ?? [0, 0, 0]),
    q: new THREE.Quaternion().fromArray(n.rotation ?? [0, 0, 0, 1]),
    s: new THREE.Vector3().fromArray(n.scale ?? [1, 1, 1]),
  };
}

/** 从 GLB 的 clip 在时刻 t 采样，返回每根骨骼的世界矩阵 */
function glbPose(anim, time) {
  const tracks = new Map();
  for (const ch of anim.channels) {
    const node = ch.target?.node;
    if (node === undefined) continue;
    const s = anim.samplers[ch.sampler];
    if (!tracks.has(node)) tracks.set(node, {});
    tracks.get(node)[ch.target.path] = { input: accessor(s.input), output: accessor(s.output) };
  }
  const sample = (track, kind) => {
    if (!track) return null;
    const { input, output } = track;
    let i = 0;
    while (i < input.length - 1 && input[i + 1] < time) i += 1;
    const j = Math.min(input.length - 1, i + 1);
    const a = input[i];
    const b = input[j];
    const u = b > a ? (time - a) / (b - a) : 0;
    if (kind === "rotation") {
      const qa = new THREE.Quaternion(output[i * 4], output[i * 4 + 1], output[i * 4 + 2], output[i * 4 + 3]);
      const qb = new THREE.Quaternion(output[j * 4], output[j * 4 + 1], output[j * 4 + 2], output[j * 4 + 3]);
      return qa.slerp(qb, u);
    }
    return new THREE.Vector3(
      output[i * 3] + (output[j * 3] - output[i * 3]) * u,
      output[i * 3 + 1] + (output[j * 3 + 1] - output[i * 3 + 1]) * u,
      output[i * 3 + 2] + (output[j * 3 + 2] - output[i * 3 + 2]) * u
    );
  };
  const world = new Map();
  const walk = (i, parentMatrix) => {
    const bind = bindTRS(i);
    const track = tracks.get(i);
    const t = sample(track?.translation, "translation") ?? bind.t;
    const q = sample(track?.rotation, "rotation") ?? bind.q;
    const s = sample(track?.scale, "scale") ?? bind.s;
    const local = new THREE.Matrix4().compose(t, q, s);
    const m = new THREE.Matrix4().multiplyMatrices(parentMatrix, local);
    world.set(nodes[i].name, new THREE.Vector3().setFromMatrixPosition(m));
    for (const c of nodes[i].children ?? []) if (jointSet.has(c)) walk(c, m);
  };
  const rootJoint = skin.joints.find((j) => !jointSet.has(parentOf.get(j)));
  walk(rootJoint, new THREE.Matrix4());
  return world;
}

/* BVH 的 FK **直接用 lib/bvh.mjs 的 bvhForward**，不自己写。
 *
 * 第一版我照着 parseBvh 的输出猜了一份 walk()，猜错了数据结构（joints 是
 * 扁平数组不是树，没有 root/children 字段）当场崩掉。但真正的问题不是崩 ——
 * 是"验证脚本自己抄一份 FK"这个做法本身：两边一旦漂移，验证结论会在毫无
 * 提示的情况下变成假的。lib/bvh.mjs 的文件头就记着这条教训。
 *
 * 用同一份 FK 还有个附带好处：将来 retarget-bvh.mjs 灌回时走的就是它，
 * 这里验过就是真的验过。 */

let fail = 0;
console.log(`往返验证 ${targets.length} 条（BVH 解析 → FK ↔ GLB 采样）\n`);

for (const clip of targets) {
  const bvhPath = resolve(DIR, `${clip.name}.bvh`);
  if (!existsSync(bvhPath)) {
    console.log(`  ✗ ${clip.name}  BVH 不存在`);
    fail += 1;
    continue;
  }
  const anim = json.animations.find((a) => a.name === clip.name);
  let bvh;
  try {
    bvh = parseBvh(bvhPath);
  } catch (error) {
    console.log(`  ✗ ${clip.name}  BVH 解析失败：${error.message}`);
    fail += 1;
    continue;
  }

  // 抽三帧比：开头、中间、结尾
  const frames = bvh.frames.length;
  let worst = 0;
  let worstBone = "";
  for (const f of [0, Math.floor(frames / 2), frames - 1]) {
    const time = (f / (frames - 1)) * clip.duration;
    const a = glbPose(anim, time);
    const b = bvhForward(bvh, bvh.frames[f]);
    for (const [name, pa] of a) {
      const entry = b.get(name);
      if (!entry) continue;
      const d = pa.distanceTo(entry.position);
      if (d > worst) {
        worst = d;
        worstBone = name;
      }
    }
  }
  /* 容差 1mm（模型单位，角色原始高约 1.0）。
   * 欧拉角往返有浮点误差，但量级在 1e-6；1e-3 能抓住真正的语义错误
   * （角度顺序反了会差好几厘米甚至完全错位），又不会被浮点噪声误报。 */
  const ok = worst < 1e-3;
  if (!ok) fail += 1;
  console.log(
    `  ${ok ? "✓" : "✗"} ${clip.name.padEnd(16)} ${frames} 帧 · 最大偏差 ${(worst * 1000).toFixed(3)}mm` +
      (worst > 1e-4 ? `（${worstBone}）` : "")
  );
}

console.log(
  fail
    ? `\n✗ ${fail} 条往返不一致 —— 导出的 BVH 语义有问题，不要拿去处理`
    : `\n✓ 全部往返一致：BVH 携带的姿态和 GLB 里的原始 clip 相同，可以安全外部处理再灌回`
);
process.exit(fail ? 1 : 0);
