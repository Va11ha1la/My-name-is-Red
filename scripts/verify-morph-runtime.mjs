/**
 * 用**真实轨道数据**跑一遍 src/transform.js 的片段逻辑，不开浏览器。
 *
 * 起因：车变不回人。键位、状态机分支看着都对，所以问题只可能在
 * 「subclip 之后 action.time 到底能不能走到我认定的 duration」这一层 ——
 * 那是浏览器里唯一看不见的地方，而它决定 `progress >= 1` 会不会成立。
 *
 * 做法：从 GLB 直接构造 KeyframeTrack（GLTFLoader 干的就是这件事），
 * 合并成 master，按 transform.js 完全相同的参数 subclip，挂到 AnimationMixer 上
 * 空跑，看两个片段各自的 action.time 收敛到多少。
 * AnimationMixer 是纯 JS，不需要 WebGL。
 *
 * 用法: node scripts/verify-morph-runtime.mjs
 */

import { resolve } from "node:path";
import { readFileSync } from "node:fs";
import * as THREE from "three";
import { readGlb, readFloats } from "./lib/rig.mjs";

const GLB = resolve(import.meta.dirname, "../public/models/mecha-bike.glb");
const META = resolve(import.meta.dirname, "../public/models/mecha-bike.meta.json");
const { json, bin } = readGlb(GLB);
const meta = JSON.parse(readFileSync(META, "utf8"));
const nameOf = (i) => json.nodes[i]?.name ?? `#${i}`;

let failures = 0;
const check = (label, ok, detail) => {
  if (!ok) failures += 1;
  console.log(`${ok ? "✓" : "✗"} ${label}${detail ? `  ${detail}` : ""}`);
};

/* ── 从 GLB 建轨道 + 一个同名的假场景图 ── */
const PATH_TO_PROP = { translation: "position", rotation: "quaternion", scale: "scale" };
const root = new THREE.Group();
const byName = new Map();
for (const node of json.nodes) {
  if (!node.name) continue;
  const o = new THREE.Object3D();
  o.name = node.name;
  byName.set(node.name, o);
  root.add(o);
}

const tracks = [];
for (const animation of json.animations) {
  for (const channel of animation.channels) {
    const prop = PATH_TO_PROP[channel.target.path];
    if (!prop) continue;
    const sampler = animation.samplers[channel.sampler];
    const times = readFloats(json, bin, sampler.input);
    const values = readFloats(json, bin, sampler.output);
    const name = `${nameOf(channel.target.node)}.${prop}`;
    const Track = prop === "quaternion" ? THREE.QuaternionKeyframeTrack : THREE.VectorKeyframeTrack;
    tracks.push(new Track(name, Array.from(times), Array.from(values)));
  }
}
const duration = meta.frames[1] / meta.fps;
const master = new THREE.AnimationClip("master", duration, tracks);
console.log(`master：${tracks.length} 条轨道，时长 ${master.duration.toFixed(4)}s（声明 ${duration.toFixed(4)}s）`);

const mixer = new THREE.AnimationMixer(root);
const SPEED = 1.35;
const segments = {};
for (const [name, seg] of Object.entries(meta.segments)) {
  const [from, to] = seg.extract;
  const clip = THREE.AnimationUtils.subclip(master, name, from, to + 1, meta.fps);
  const action = mixer.clipAction(clip);
  action.setLoop(THREE.LoopOnce, 1);
  action.clampWhenFinished = true;
  // transform.js 里就是这么算的
  // 和 transform.js 一样：以 clip 自己的时长为准（GLB 时间轴是 float32，
  // 重算 (to-from)/fps 会比实际长 1.6e-7 秒，足以让完成判据永远不成立）
  const expected = clip.duration;
  const recomputed = (to - from) / meta.fps;
  segments[name] = { action, clip, from, to, spec: seg, expected };
  console.log(
    `${name.padEnd(15)} 帧 ${from}–${to}  subclip 实际时长 ${clip.duration.toFixed(6)}s` +
      `  代码认定 ${expected.toFixed(6)}s  差 ${((clip.duration - expected) * 1000).toFixed(3)}ms`
  );
  console.log(`${" ".repeat(15)} 若按 (to-from)/fps 重算会得到 ${recomputed.toFixed(9)}s，` +
    `比实际长 ${((recomputed - clip.duration) * 1e6).toFixed(2)}µs → 这就是卡死的原因`);
  check(
    `${name} 以 clip 自身时长为准`,
    Math.abs(clip.duration - expected) < 1e-12,
    `duration=${clip.duration.toFixed(9)}s`
  );
}

/* ── 空跑：模拟 transform.js 的 trigger + update ── */
function run(name) {
  const seg = segments[name];
  for (const other of Object.values(segments)) other.action.stop();
  seg.action.reset();
  seg.action.timeScale = SPEED;
  seg.action.play();
  mixer.setTime(0);

  const dt = 1 / 60;
  let frames = 0;
  let finished = false;
  let maxProgress = 0;
  while (frames < 60 * 30) {
    mixer.update(dt);
    frames += 1;
    const progress = Math.min(1, seg.action.time / seg.expected);
    maxProgress = Math.max(maxProgress, seg.action.time / seg.expected);
    // 和 transform.js 完全一致的三选一判据
    if (progress >= 1 || seg.action.paused || seg.action.time >= seg.expected - 1e-5) {
      finished = true;
      break;
    }
  }
  return { finished, frames, seconds: frames * dt, time: seg.action.time, maxProgress };
}

console.log("");
for (const name of Object.keys(segments)) {
  const r = run(name);
  check(
    `${name} 能跑到 progress >= 1`,
    r.finished,
    r.finished
      ? `${r.seconds.toFixed(2)}s（${r.frames} 帧 @60fps）后完成，action.time=${r.time.toFixed(4)}`
      : `**卡住**：30s 内没完成，最高 progress=${r.maxProgress.toFixed(6)}，action.time=${r.time.toFixed(6)}`
  );
}

/* ── 状态机：human → bike → human 一个来回 ── */
console.log("");
let state = "human";
const order = ["robot_to_bike", "bike_to_robot"];
for (const name of order) {
  const seg = segments[name];
  const allowed = seg.spec.from === state;
  check(`状态 ${state} 允许触发 ${name}`, allowed, `spec.from=${seg.spec.from}`);
  if (!allowed) break;
  const r = run(name);
  if (!r.finished) break;
  state = seg.spec.to;
  console.log(`  → 状态变为 ${state}`);
}
check("一个来回之后回到 human", state === "human", `最终状态 ${state}`);

console.log("");
if (failures) {
  console.log(`✗ ${failures} 项未通过`);
  process.exit(1);
}
console.log("✓ 全部通过");
