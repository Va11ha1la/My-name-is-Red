/**
 * 把角色身上的动作导出成可外部处理的格式。
 *
 * ── 为什么要这个 ──
 * 动作现在全部烘在 mecha.glb 里（41 条 clip 共用一具骨架），要拿去 Blender、
 * Mixamo、动捕工具或别的 AI 处理，得先能**单独拿到每一条**。
 *
 * 导出三样东西：
 *   1. clips/<name>.glb   每条动作一个独立 GLB（骨架 + 单条动画，可直接拖进 Blender）
 *   2. clips/<name>.bvh   同一条的 BVH（动捕工具通用格式，纯文本，好改）
 *   3. manifest.json      清单：时长、帧数、根位移峰值、游戏里的用法
 *
 * BVH 是关键 —— 它是这条管线的**输入格式**（retarget-bvh.mjs 吃的就是它），
 * 所以外部改完的 BVH 可以原路灌回来，不需要新写导入器。
 *
 * ── 骨架层级怎么写进 BVH ──
 * BVH 的 HIERARCHY 段要求每根骨骼给出**相对父骨骼的 OFFSET**，而 glTF 里存的是
 * 每根骨骼的局部 TRS。绑定姿势下的局部 translation 正好就是 OFFSET，直接用。
 * 通道顺序固定 ZXY（Blender / MotionBuilder 的默认），欧拉角从四元数转。
 *
 * 用法:
 *   node scripts/export-clips.mjs                    导出全部
 *   node scripts/export-clips.mjs m_jump m_sideflip  只导出指定的
 *   node scripts/export-clips.mjs --list             只列清单不导
 *   node scripts/export-clips.mjs --glb              额外导出每条的独立 GLB（各 6MB）
 */

import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { resolve, dirname } from "node:path";
import * as THREE from "three";
import { readGlb, writeGlb } from "./lib/rig.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const GLB = resolve(ROOT, "public/models/mecha.glb");
const OUT = resolve(ROOT, "export/clips");
const MOTION = resolve(ROOT, "public/models/root-motion.json");

const args = process.argv.slice(2);
const LIST_ONLY = args.includes("--list");
const WITH_GLB = args.includes("--glb");   // 每条带网格的 GLB 有 6MB，默认不导
const only = args.filter((a) => !a.startsWith("--"));

const { json, bin } = readGlb(GLB);
const rootMotion = existsSync(MOTION) ? JSON.parse(readFileSync(MOTION, "utf8")) : {};

const COMPONENT = { 5126: Float32Array, 5123: Uint16Array, 5125: Uint32Array, 5121: Uint8Array, 5122: Int16Array, 5120: Int8Array };
const PER = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };

function accessor(index) {
  const acc = json.accessors[index];
  const view = json.bufferViews[acc.bufferView];
  const Ctor = COMPONENT[acc.componentType];
  const per = PER[acc.type];
  const offset = (view.byteOffset ?? 0) + (acc.byteOffset ?? 0);
  // byteStride 存在时数据是交错的，这里的动画数据都是紧密排列，直接切
  return new Ctor(bin.buffer, bin.byteOffset + offset, acc.count * per);
}

/* ── 骨架 ── */
const skin = json.skins?.[0];
if (!skin) throw new Error("GLB 里没有 skin");
const jointIndices = skin.joints;
const nodes = json.nodes;
const parentOf = new Map();
nodes.forEach((n, i) => { for (const c of n.children ?? []) parentOf.set(c, i); });

/** 骨骼的绑定姿势局部变换 */
function localTRS(nodeIndex) {
  const n = nodes[nodeIndex];
  if (n.matrix) {
    const m = new THREE.Matrix4().fromArray(n.matrix);
    const t = new THREE.Vector3();
    const q = new THREE.Quaternion();
    const s = new THREE.Vector3();
    m.decompose(t, q, s);
    return { t, q, s };
  }
  return {
    t: new THREE.Vector3().fromArray(n.translation ?? [0, 0, 0]),
    q: new THREE.Quaternion().fromArray(n.rotation ?? [0, 0, 0, 1]),
    s: new THREE.Vector3().fromArray(n.scale ?? [1, 1, 1]),
  };
}

// 关节树的根：父节点不在关节集合里的那个
const jointSet = new Set(jointIndices);
const roots = jointIndices.filter((j) => !jointSet.has(parentOf.get(j)));
if (roots.length !== 1) {
  console.warn(`[export] 关节树有 ${roots.length} 个根：${roots.map((r) => nodes[r].name).join(", ")}`);
}
const skeletonRoot = roots[0];

const clips = json.animations ?? [];
const manifest = [];

console.log(`mecha.glb · 骨骼 ${jointIndices.length} 根 · 动画 ${clips.length} 条\n`);

/* ── 每条 clip 的采样 ── */
function sampleClip(anim) {
  // 每根骨骼的通道
  const tracks = new Map();   // nodeIndex -> { translation, rotation, scale }
  let maxTime = 0;
  for (const ch of anim.channels) {
    const node = ch.target?.node;
    if (node === undefined) continue;
    const sampler = anim.samplers[ch.sampler];
    const input = accessor(sampler.input);
    const output = accessor(sampler.output);
    maxTime = Math.max(maxTime, input[input.length - 1]);
    if (!tracks.has(node)) tracks.set(node, {});
    tracks.get(node)[ch.target.path] = { input, output };
  }
  return { tracks, duration: maxTime };
}

/** 在给定时刻线性/球面插值取值 */
function sampleAt(track, time, kind) {
  if (!track) return null;
  const { input, output } = track;
  const n = input.length;
  let i = 0;
  while (i < n - 1 && input[i + 1] < time) i += 1;
  const t0 = input[i];
  const t1 = input[Math.min(n - 1, i + 1)];
  const alpha = t1 > t0 ? (time - t0) / (t1 - t0) : 0;
  const stride = kind === "rotation" ? 4 : 3;
  const a = i * stride;
  const b = Math.min(n - 1, i + 1) * stride;
  if (kind === "rotation") {
    const qa = new THREE.Quaternion(output[a], output[a + 1], output[a + 2], output[a + 3]);
    const qb = new THREE.Quaternion(output[b], output[b + 1], output[b + 2], output[b + 3]);
    return qa.slerp(qb, alpha);
  }
  return new THREE.Vector3(
    output[a] + (output[b] - output[a]) * alpha,
    output[a + 1] + (output[b + 1] - output[a + 1]) * alpha,
    output[a + 2] + (output[b + 2] - output[a + 2]) * alpha
  );
}

/* ── BVH 输出 ── */
const FPS = 30;

function writeBvh(anim, path) {
  const { tracks, duration } = sampleClip(anim);
  const frames = Math.max(2, Math.round(duration * FPS) + 1);

  /* ── 谁需要 position 通道：**所有带 translation 轨道的骨骼** ──
   *
   * 第一版只给根骨骼写了三个 position 通道（BVH 最常见的形态）。但这套
   * clip 里 `Hip` 也有 translation 轨道 —— 它的动画平移在 BVH 里无处安放，
   * FK 只能拿 OFFSET（绑定值）顶替，于是整条腿恒定偏 133.78mm。
   *
   * 定位方式值得记：一开始比的是**世界坐标**，看到 Root→Hip→Thigh→Calf→Foot
   * 全都差 134mm，像是"上游某处错了往下传"，于是连着猜了五轮变换公式
   * （Euler order 两次、静止旋转搬运两次、根 OFFSET 一次）全错。
   * 改成比**局部 TRS** 之后一眼就看出来：旋转全部 ≤0.03°（浮点噪声），
   * 只有 Hip 一根的位置差 134mm。世界坐标会把上游误差带给所有下游，
   * 局部值不会 —— **查链式误差要比局部量，不要比世界量**。 */
  const needsPosition = new Set();
  for (const [node, track] of tracks) {
    if (track.translation) needsPosition.add(node);
  }

  // HIERARCHY：OFFSET 用绑定姿势的局部 translation（BVH 就是这个语义）
  const lines = [];
  const channelOrder = [];   // 采样时按同样的顺序写 MOTION 行

  const emit = (nodeIndex, depth, isRoot) => {
    const pad = "  ".repeat(depth);
    const name = (nodes[nodeIndex].name ?? `joint${nodeIndex}`).replace(/\s+/g, "_");
    const { t } = localTRS(nodeIndex);
    const kids = (nodes[nodeIndex].children ?? []).filter((c) => jointSet.has(c));

    /* OFFSET 直接用 glTF 的局部 translation，**不做任何静止旋转搬运**。
     *
     * ── 这一条是量出来的，不是推的 ──
     * 中途我怀疑"BVH 的 OFFSET 放不下骨骼的静止旋转"（这具骨架 41 根里
     * 确实有 20 根带非零绑定旋转），于是把父的静止旋转烘进 OFFSET、
     * 又从通道角度里除掉 —— 偏差从 41cm 涨到 107cm，方向完全错。
     *
     * scripts/probe-bvh-convention.mjs 用一具两根骨骼的玩具骨架量了
     * lib/bvh.mjs 的 FK 语义，三条判据全过，是标准 BVH：
     *     世界 = 父世界 · T(offset) · R(channels)
     * 而 glTF 是   世界 = 父世界 · T(t) · R(q)
     * 逐骨骼对应就是 offset = t、channels = q，没有第三项。 */
    /* ── 有 position 通道的骨骼，OFFSET 必须写 0 ──
     * BVH 的 FK 是 `局部位移 = OFFSET + position 通道`（两者**相加**，
     * 见 lib/bvh.mjs 的 bvhLocalQuaternion）。两边都写平移会被算两遍 ——
     * 实测 Root 的 Z 正好差一倍（−0.0072 → −0.0145）。
     * 没有 position 通道的骨骼，OFFSET 是它唯一的平移来源，照写绑定值。 */
    const hasPosition = isRoot || needsPosition.has(nodeIndex);
    lines.push(`${pad}${isRoot ? "ROOT" : "JOINT"} ${name}`);
    lines.push(`${pad}{`);
    const off = hasPosition ? { x: 0, y: 0, z: 0 } : t;
    lines.push(`${pad}  OFFSET ${off.x.toFixed(6)} ${off.y.toFixed(6)} ${off.z.toFixed(6)}`);
    // 根骨骼总是给 position（BVH 要求），其余按有没有 translation 轨道决定
    const withPosition = isRoot || needsPosition.has(nodeIndex);
    if (withPosition) {
      lines.push(`${pad}  CHANNELS 6 Xposition Yposition Zposition Zrotation Xrotation Yrotation`);
    } else {
      lines.push(`${pad}  CHANNELS 3 Zrotation Xrotation Yrotation`);
    }
    channelOrder.push({ node: nodeIndex, position: withPosition });
    for (const kid of kids) emit(kid, depth + 1, false);
    if (!kids.length) {
      /* 末端必须有 End Site，否则很多工具读不进去。
       * 长度用一个沿骨骼 +Y 的小段 —— glTF 里叶子骨骼没有子节点可以量，
       * 这个值只影响显示，不影响动画数据。 */
      lines.push(`${pad}  End Site`);
      lines.push(`${pad}  {`);
      lines.push(`${pad}    OFFSET 0.000000 0.050000 0.000000`);
      lines.push(`${pad}  }`);
    }
    lines.push(`${pad}}`);
  };

  lines.push("HIERARCHY");
  emit(skeletonRoot, 0, true);
  lines.push("MOTION");
  lines.push(`Frames: ${frames}`);
  lines.push(`Frame Time: ${(1 / FPS).toFixed(8)}`);

  const euler = new THREE.Euler();
  for (let f = 0; f < frames; f += 1) {
    const time = (f / (frames - 1)) * duration;
    const row = [];
    for (const { node, position } of channelOrder) {
      const track = tracks.get(node);
      const bind = localTRS(node);
      if (position) {
        const t = sampleAt(track?.translation, time, "translation") ?? bind.t;
        row.push(t.x.toFixed(5), t.y.toFixed(5), t.z.toFixed(5));
      }
      /* 通道角度 = 骨骼的完整局部旋转。没有动画轨道的骨骼用**绑定旋转**填 ——
       * 这具骨架 41 根里有 20 根绑定旋转非零，漏填就会差出几十厘米。 */
      const q = sampleAt(track?.rotation, time, "rotation") ?? bind.q;
      /* 通道顺序 Zrotation Xrotation Yrotation ↔ three.js Euler order "ZXY"。
       *
       * ── 这个是**穷举出来的**，不是推导的 ──
       * 我先按名字对应写 "ZXY"，往返验证 41cm 偏差；又按"内旋约定顺序相反"
       * 推成 "YXZ"，偏差反而涨到 121cm。两套约定名字像、含义拧，
       * 推两次错两次（墙跑那次也是这样：两个相消的符号错）。
       * scripts/probe-euler-order.mjs 把六种顺序全试了一遍：
       *   ZXY 误差 0.000000°，其余五种全部 > 163°
       * 结论毫无歧义 —— **可枚举的小空间就该枚举，不要推导**。
       * （所以偏差的真因不在这里，见下面 OFFSET 那段。） */
      euler.setFromQuaternion(q, "ZXY");
      row.push(
        THREE.MathUtils.radToDeg(euler.z).toFixed(4),
        THREE.MathUtils.radToDeg(euler.x).toFixed(4),
        THREE.MathUtils.radToDeg(euler.y).toFixed(4)
      );
    }
    lines.push(row.join(" "));
  }

  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${lines.join("\n")}\n`);
  return { frames, duration, channels: channelOrder.length };
}

/* ── 单条 GLB 输出 ──
 * 复制整份 json，只保留一条动画。网格和骨架照搬，所以拖进 Blender 就是
 * 完整可播的角色 —— 比只给 BVH 直观得多（BVH 没有网格，只有骨架线）。
 *
 * 代价是每个 6MB（网格 + 贴图各带一份），41 条就是 242MB。
 * 所以默认**不导 GLB**，要的话加 --glb。BVH 才是这条管线的输入格式
 * （retarget-bvh.mjs 吃的就是它），也是外部处理真正需要的那个。 */
function writeSingleClipGlb(anim, path) {
  const copy = JSON.parse(JSON.stringify(json));
  copy.animations = [JSON.parse(JSON.stringify(anim))];
  mkdirSync(dirname(path), { recursive: true });
  writeGlb(path, copy, bin);
  return readFileSync(path).length;
}

/* ── 主流程 ── */
const targets = clips.filter((c) => !only.length || only.includes(c.name));
if (!targets.length) {
  console.log(`没有匹配的动画。可用的有：\n  ${clips.map((c) => c.name).join(", ")}`);
  process.exit(1);
}

for (const anim of targets) {
  const { duration } = sampleClip(anim);
  const motion = rootMotion[anim.name];
  let peakForward = 0;
  let peakUp = 0;
  let peakLateral = 0;
  if (motion?.samples) {
    for (const s of motion.samples) {
      peakForward = Math.max(peakForward, Math.abs(s.forward ?? 0));
      peakUp = Math.max(peakUp, Math.abs(s.up ?? 0));
      peakLateral = Math.max(peakLateral, Math.abs(s.lateral ?? 0));
    }
  }

  const entry = {
    name: anim.name,
    duration: Number(duration.toFixed(4)),
    frames30: Math.round(duration * FPS) + 1,
    channelCount: anim.channels.length,
    rootMotion: motion
      ? { peakForward: +peakForward.toFixed(4), peakUp: +peakUp.toFixed(4), peakLateral: +peakLateral.toFixed(4) }
      : null,
  };

  if (!LIST_ONLY) {
    const bvh = writeBvh(anim, resolve(OUT, `${anim.name}.bvh`));
    entry.bvhFrames = bvh.frames;
    if (WITH_GLB) entry.glbBytes = writeSingleClipGlb(anim, resolve(OUT, `${anim.name}.glb`));
  }
  manifest.push(entry);

  console.log(
    `  ${anim.name.padEnd(16)} ${duration.toFixed(2)}s · ${String(entry.frames30).padStart(3)} 帧 · ${anim.channels.length} 通道` +
      (motion ? `  位移 前${peakForward.toFixed(2)} 上${peakUp.toFixed(2)} 侧${peakLateral.toFixed(2)}` : "  (无位移曲线)")
  );
}

if (!LIST_ONLY) {
  mkdirSync(OUT, { recursive: true });
  writeFileSync(
    resolve(OUT, "manifest.json"),
    `${JSON.stringify({
      source: "public/models/mecha.glb",
      exportedAt: null,
      fps: FPS,
      boneCount: jointIndices.length,
      bones: jointIndices.map((j) => nodes[j].name),
      note: "BVH 可用 scripts/retarget-bvh.mjs 原路灌回；GLB 每个含骨架+网格+单条动画",
      clips: manifest,
    }, null, 2)}\n`
  );
  console.log(`\n✓ 导出到 export/clips/（${manifest.length} 条 BVH${WITH_GLB ? " + GLB" : ""}）`);
  console.log(`  清单：export/clips/manifest.json`);
} else {
  console.log(`\n共 ${manifest.length} 条`);
}
