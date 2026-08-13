import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import * as THREE from "three";
import { readGlb, buildRig, forwardKinematics } from "./lib/rig.mjs";

const glbPath = resolve(import.meta.dirname, "../public/models/mecha.glb");
const motionPath = resolve(import.meta.dirname, "../public/models/root-motion.json");
const required = ["ext_cast1", "ext_cast2", "ext_cast3"];
const expected = {
  ext_cast1: { min: 1.35, max: 1.55 },
  ext_cast2: { min: 0.95, max: 1.12 },
  ext_cast3: { min: 3.15, max: 3.38 },
};

const state = readGlb(glbPath);
const animations = new Map((state.json.animations ?? []).map((animation) => [animation.name, animation]));
let failed = false;

for (const name of required) {
  const animation = animations.get(name);
  if (!animation) {
    console.error(`✗ ${name}: GLB 中不存在`);
    failed = true;
    continue;
  }
  const inputs = animation.samplers.map((sampler) => state.json.accessors[sampler.input]);
  const duration = Math.max(...inputs.map((accessor) => accessor.max?.[0] ?? 0));
  const channels = animation.channels.length;
  const ok = duration >= expected[name].min && duration <= expected[name].max && channels >= 20;
  console.log(`${ok ? "✓" : "✗"} ${name}: ${duration.toFixed(3)}s · ${channels} channels`);
  if (!ok) failed = true;
}

let motion = {};
try {
  motion = JSON.parse(readFileSync(motionPath, "utf8"));
} catch (error) {
  console.error(`✗ 无法读取 root-motion.json: ${error.message}`);
  failed = true;
}
for (const name of required) {
  const entry = motion[name];
  const ok = entry?.fps === 60 && Array.isArray(entry.samples) && entry.samples.length >= 50;
  console.log(`${ok ? "✓" : "✗"} ${name} root motion: ${entry?.samples?.length ?? 0} samples @ ${entry?.fps ?? 0}fps`);
  if (!ok) failed = true;
}

/* ── 施法方向 ──
 * retarget 默认按「起手身体朝向」对齐，那是为挥剑定的规矩（触发时不能扭一下）。
 * 施法动作的起手是拧身蓄力，身体朝一边、手推另一边 —— 直接用那条规矩的话
 * 法术会明显朝侧前方飞（实测偏 64° / 38° / 46°），import 脚本里的 YAW_FIX
 * 就是为此存在的。
 *
 * 这里量发力帧的「肩→腕」水平朝向来复验。**必须留着**：动作是重新导入的，
 * 而"偏了多少度"肉眼很难判断，只有算出来才知道补偿值还对不对。 */
const rig = buildRig(state.json);
const angles = [];
for (const name of required) {
  const animation = animations.get(name);
  if (!animation) continue;

  const readOutput = (samplerIndex) => {
    const accessor = state.json.accessors[animation.samplers[samplerIndex].output];
    const view = state.json.bufferViews[accessor.bufferView];
    const offset = (view.byteOffset ?? 0) + (accessor.byteOffset ?? 0);
    return new Float32Array(state.bin.buffer, state.bin.byteOffset + offset, accessor.count * 4);
  };

  const pose = new Map();
  for (const channel of animation.channels) {
    if (channel.target.path !== "rotation") continue;
    const out = readOutput(channel.sampler);
    const frame = Math.floor((out.length / 4) * 0.45);   // 发力点附近
    pose.set(
      state.json.nodes[channel.target.node].name,
      new THREE.Quaternion(out[frame * 4], out[frame * 4 + 1], out[frame * 4 + 2], out[frame * 4 + 3])
    );
  }

  const fk = forwardKinematics(rig, { q: pose, t: new Map() });
  const shoulder = fk.get("R_Upperarm")?.position;
  const wrist = fk.get("R_Hand")?.position;
  if (!shoulder || !wrist) {
    console.error(`✗ ${name}: 缺少手臂骨，量不出施法方向`);
    failed = true;
    continue;
  }
  const dir = wrist.clone().sub(shoulder);
  dir.y = 0;
  dir.normalize();
  // 模型系 forward=+X right=+Z，所以正角 = 偏左
  const deg = THREE.MathUtils.radToDeg(Math.atan2(-dir.z, dir.x));
  const ok = Math.abs(deg) <= 20;
  console.log(`${ok ? "✓" : "✗"} ${name} 出手方向 ${deg.toFixed(1)}°（0 = 正前，容差 ±20）`);
  if (!ok) failed = true;
  angles.push(deg);
}

if (failed) process.exit(1);
console.log(`casting animation verification passed（出手偏差最大 ${Math.max(...angles.map(Math.abs)).toFixed(1)}°）`);
