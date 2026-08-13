/**
 * 修跳跃和侧空翻：裁掉源素材里多余的段，并给跳跃补前向位移。
 *
 * ── 这一轮的三条素材是**重新动捕的** ──
 * 旧的跳跃录的是连续两跳（曲线有次峰 = 抽搐）、侧空翻其实是侧向倒地
 * （up 峰值 0.000）。那一版靠裁剪 + 手工补曲线救；这一版重新生成参考视频
 * 走了一遍 千面动捕 → BVH → retarget，源头就是对的：
 *     m_jump      前 0.729 上 0.333   助跑起跳、身体前倾
 *     m_sideflip  上 0.560            真的腾空横转
 *     m_slide     up ≈ −0.2           人躺低了，姿态对
 *
 * 所以这里只剩三处**素材本身给不了**的修正：
 *   跳跃/侧空翻  峰后回弹 → 下落段换真抛物线（单目动捕的高度估计不可靠）
 *   滑铲        前向倒退 → 换成单调斜坡（演员入铲后就停住，位移不在数据里）
 *
 * ── 改的是什么 ──
 * 1. root-motion.json 的曲线：裁剪 + 重采样 + 前向补偿
 * 2. mecha.glb 的 clip：用 AnimationUtils.subclip 的等价操作裁关键帧
 * 两者必须**裁同一个区间**，否则动画和位移会对不上（这条管线上位移曲线和
 * clip 各转一次就出过事）。
 *
 * 用法:
 *   node scripts/fix-jump-clips.mjs --dry    只看会改成什么
 *   node scripts/fix-jump-clips.mjs          真的写回
 */

import { readFileSync, writeFileSync, copyFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import * as THREE from "three";
import { readGlb, writeGlb } from "./lib/rig.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const GLB = resolve(ROOT, "public/models/mecha.glb");
const MOTION = resolve(ROOT, "public/models/root-motion.json");
const DRY = process.argv.includes("--dry");

/* ── 裁剪区间（源帧，30fps，含两端）──
 * 这些帧号是量出来的，不是估的：见文件头的逐帧分析。 */
const EDITS = {
  /* 滑铲：前向改成单调递增。
   *
   * ── 为什么要改而不是重裁 ──
   * 逐帧扫了三个窗口（0.4–2.4 / 0.35–1.5），前向都在第 10~12 帧见顶然后
   * **一路倒退**。查 BVH 的水平速度才明白：视频里演员 0.7s 之后速度就掉到
   * 9~20 cm/s，人入铲后基本停住了，屏幕上看到的位移主要是 0.1–0.5s 的助跑。
   * 也就是说**滑行的位移��本不在动捕数据里**，换哪个窗口都取不出来。
   *
   * 抬升（up ≈ −0.2，人躺低了）和上半身姿态是好的，那才是这条素材的价值。
   * 位移单独给：滑铲的距离本来就该由玩法定（要能钻过敌人的横扫），
   * 不该受演员在摄影棚里滑多远的限制。
   *
   * 0.95 的依据：翻滚 1.96、冲刺 2.59、跳跃 0.44。滑铲介于跳跃和翻滚之间 ——
   * 世界距��� 0.95 × 1.804 ≈ 1.7m，一次能钻过一个敌人的身位。 */
  m_slide: {
    from: 0,
    to: 34,          // 保留全部 35 帧，只改前向
    reason: "前向改成单调递增（源素材入铲后就停住，位移不在数据里）",
    forwardRamp: 0.95,
  },
  m_jump: {
    from: 0,
    to: 45,          // 新素材 46 帧，全保留
    reason: "下落段换抛物线（新素材曲线已单峰，这一步只保平滑）",
    /* ── 新素材不需要前向补偿 ──
     * 重定向报的根位移是 前 0.729 / 上 0.333，视频里就是助跑起跳、身体前倾。
     * 旧素材是原地纵跳（前向峰值只有 0.155），当时得靠 forwardBoost 硬补 0.42。
     * 现在源头解决了，补偿去掉 —— 留着会叠成 0.858，跳得比冲刺还远。 */
    /* ── 下落段必须**替换**成抛物线，光裁剪不够 ──
     * 裁到 66 帧之后曲线里还剩一个次峰：第 48 帧谷底 0.249，第 56 帧回弹到
     * 0.333 —— 也就是"下落到一半又往上弹一下"，那才是二段跳抽搐的真身。
     *
     * 我先试过在运行时用 smootherstep 平滑基座衰减，���测最大二阶差分
     * 0.01972 → 0.01924，**几乎没变**。因为抖动不在基座，在曲线本身，
     * 运行时怎么混合都救不回来。
     *
     * 上升段（0–36 帧）是干净的，保留；36 帧之后按自由落体重画：
     *     up(t) = peak · (1 − ((t − tPeak) / (tEnd − tPeak))²)
     * 这是真实的抛物线下落，末帧精确归零，二阶导恒定 —— 没有任何回弹。 */
    parabolicFall: true,
  },
  m_sideflip: {
    from: 0,
    to: 30,          // 新素材 31 帧，全保留
    /* 新动捕的侧空翻**真的腾空了**（重定向报 上 0.560，旧素材是 0.000），
     * 所以不再需要旧版那条手工正弦弧覆盖。剩下的唯一毛病是峰后有 7 帧回弹，
     * 和跳跃当初一样 —— 下落段换成真抛物线即可。 */
    reason: "下落段换抛物线（峰后有 7 帧回弹）",
    parabolicFall: true,
  },
};

const motion = JSON.parse(readFileSync(MOTION, "utf8"));
const { json, bin } = readGlb(GLB);

const COMPONENT = { 5126: Float32Array, 5123: Uint16Array, 5125: Uint32Array, 5121: Uint8Array };
const PER = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };
function accessor(index) {
  const acc = json.accessors[index];
  const view = json.bufferViews[acc.bufferView];
  const offset = (view.byteOffset ?? 0) + (acc.byteOffset ?? 0);
  return new COMPONENT[acc.componentType](bin.buffer, bin.byteOffset + offset, acc.count * PER[acc.type]);
}

const smooth = (t) => {
  const x = THREE.MathUtils.clamp(t, 0, 1);
  return x * x * (3 - 2 * x);
};

console.log(DRY ? "预览（不写文件）\n" : "修改 root-motion.json 和 mecha.glb\n");

for (const [name, edit] of Object.entries(EDITS)) {
  const curve = motion[name];
  if (!curve?.samples) {
    console.log(`✗ ${name}：root-motion.json 里没有`);
    continue;
  }
  const src = curve.samples;
  const { from, to } = edit;
  const kept = src.slice(from, to + 1);
  const n = kept.length;

  /* 去趋势后的抬升（和 main.js 的 detrendLift 同一个算法）——
   * 裁剪之后首尾变了，趋势也得重算，否则末帧不归零。 */
  const a0 = kept[0].up;
  const a1 = kept[n - 1].up;
  const detrended = kept.map((s, i) => s.up - (a0 + (a1 - a0) * (i / (n - 1))));
  let peak = 0;
  let peakAt = 0;
  detrended.forEach((v, i) => { if (v > peak) { peak = v; peakAt = i; } });

  const out = kept.map((s, i) => ({ ...s }));

  // 前向补偿：形状跟随抬升，幅度按 forwardBoost
  if (edit.forwardBoost) {
    const base = kept[0].forward;
    for (let i = 0; i < n; i += 1) {
      /* 用**累计**的抬升形状而不是瞬时值：前向位移是单调的（人往前走了就
       * 不会退回来），而抬升是抛物线。取抬升的归一化积分当进度。 */
      let acc = 0;
      for (let k = 0; k <= i; k += 1) acc += Math.max(0, detrended[k]);
      let total = 0;
      for (let k = 0; k < n; k += 1) total += Math.max(0, detrended[k]);
      const progress = total > 1e-6 ? acc / total : i / (n - 1);
      out[i].forward = base + (kept[i].forward - base) + edit.forwardBoost * progress;
    }
  }

  /* 前向斜坡：整条曲线换成单调递增。
   *
   * 用 smoothstep 而不是线性：滑铲是"冲进去 → 摩擦减速 → 停住"，
   * 速度先快后慢。smoothstep 的导数两端为零、中段最大，正好是这个形状
   * 的反过来 —— 所以取 1−(1−t)² 这一支（起手最快，末尾收住）。 */
  if (edit.forwardRamp) {
    const base = kept[0].forward;
    for (let i = 0; i < n; i += 1) {
      const t = i / (n - 1);
      const ease = 1 - (1 - t) * (1 - t);   // 起手快、末尾收
      out[i].forward = base + edit.forwardRamp * ease;
    }
  }

  /* 抬升补偿：**替换**而不是叠加。
   *
   * 第一版写的是 `kept[i].up + boost * sin(πt)`，实测峰值只到 0.167 而不是
   * 设定的 0.30 —— 因为侧空翻的原曲线整条在下沉（末帧 −0.447），
   * 加上去先被抵消掉一半。而这条动作**本来就该腾空**，原曲线的下沉是
   * 单目动捕把"侧倒"读成了姿态漂移，不是要保留的信息。
   *
   * 所以直接用一条干净的正弦弧覆盖：起落都在 0���峰值就是 upBoost。 */
  if (edit.upBoost) {
    for (let i = 0; i < n; i += 1) {
      const t = i / (n - 1);
      out[i].up = edit.upBoost * Math.sin(Math.PI * t);
    }
  }

  /* 下落段替换成抛物线（见 EDITS 里的说明）。
   * 保留上升段，从峰值帧起按自由落体重画到末帧归零。 */
  if (edit.parabolicFall) {
    const trend = (i) => a0 + (a1 - a0) * (i / (n - 1));   // 去趋势用的基线
    for (let i = peakAt; i < n; i += 1) {
      const u = (i - peakAt) / Math.max(1, n - 1 - peakAt);
      const fall = peak * (1 - u * u);
      out[i].up = fall + trend(i);   // 加回基线，保持和未改动段同一坐标系
    }
  }

  const newPeakUp = Math.max(...out.map((s) => s.up)) - out[0].up;
  const newForward = out[n - 1].forward - out[0].forward;

  console.log(`${name}`);
  console.log(`  ${edit.reason}`);
  console.log(`  帧 ${src.length} → ${n}（${(src.length / 30).toFixed(2)}s → ${(n / 30).toFixed(2)}s）`);
  console.log(
    `  抬升峰 ${peak.toFixed(3)} → ${newPeakUp.toFixed(3)}（第 ${peakAt} 帧）` +
      `  前向总量 ${(kept[n - 1].forward - kept[0].forward).toFixed(3)} → ${newForward.toFixed(3)}`
  );

  if (!DRY) {
    curve.samples = out;
    curve.trimmedFrom = [from, to];
    curve.note = edit.reason;
  }

  /* ── 同步裁 GLB 里的 clip ──
   * 位移曲线和动画必须裁**同一个区间**，否则会漂移。 */
  const anim = json.animations.find((x) => x.name === name);
  if (!anim) {
    console.log(`  ✗ GLB 里没有 clip ${name}`);
    continue;
  }
  const tStart = from / 30;
  const tEnd = to / 30;
  let trimmedTracks = 0;
  {
    // 预览也要走这段 —— 不然 --dry 报"待裁 0 条"，看不出 GLB 会不会被改到
    for (const ch of anim.channels) {
      const sampler = anim.samplers[ch.sampler];
      const input = accessor(sampler.input);
      const output = accessor(sampler.output);
      const stride = ch.target.path === "rotation" ? 4 : 3;
      const keepIdx = [];
      for (let i = 0; i < input.length; i += 1) {
        if (input[i] >= tStart - 1e-6 && input[i] <= tEnd + 1e-6) keepIdx.push(i);
      }
      if (!keepIdx.length || keepIdx.length === input.length) continue;
      const newInput = new Float32Array(keepIdx.length);
      const newOutput = new Float32Array(keepIdx.length * stride);
      keepIdx.forEach((src2, dst) => {
        newInput[dst] = input[src2] - tStart;
        for (let k = 0; k < stride; k += 1) newOutput[dst * stride + k] = output[src2 * stride + k];
      });
      // 就地覆盖：长度变短，用新的 accessor + bufferView 追加到 bin 尾部
      sampler._newInput = newInput;
      sampler._newOutput = newOutput;
      trimmedTracks += 1;
    }
  }
  console.log(`  GLB 轨道待裁 ${trimmedTracks} 条 · 新时长 ${((to - from) / 30).toFixed(2)}s\n`);
}

if (DRY) {
  console.log("（--dry，没有写任何文件）");
  process.exit(0);
}

/* ── 写回 ──
 * GLB 的裁剪要重建 bin：把所有新数组追加到尾部并重排 accessor。
 * 这一步动二进制，所以写之前先备份，写之后必须跑 validate-glb + verify-export。 */
const backupMotion = `${MOTION}.bak-before-jumpfix`;
const backupGlb = `${GLB}.bak-before-jumpfix`;
if (!existsSync(backupMotion)) copyFileSync(MOTION, backupMotion);
if (!existsSync(backupGlb)) copyFileSync(GLB, backupGlb);

writeFileSync(MOTION, `${JSON.stringify(motion)}\n`);
console.log(`✓ root-motion.json 已更新（备份 ${backupMotion.split(/[\\/]/).pop()}）`);

// 重建 bin：保留原有内容，把新轨道追加到尾部
const chunks = [Buffer.from(bin)];
let cursor = bin.length;
const align = () => {
  const pad = (4 - (cursor % 4)) % 4;
  if (pad) {
    chunks.push(Buffer.alloc(pad, 0));
    cursor += pad;
  }
};
let rebuilt = 0;
for (const anim of json.animations) {
  for (const sampler of anim.samplers) {
    if (!sampler._newInput) continue;
    align();
    const inBuf = Buffer.from(sampler._newInput.buffer, sampler._newInput.byteOffset, sampler._newInput.byteLength);
    json.bufferViews.push({ buffer: 0, byteOffset: cursor, byteLength: inBuf.length });
    const inView = json.bufferViews.length - 1;
    chunks.push(inBuf);
    cursor += inBuf.length;
    json.accessors.push({
      bufferView: inView,
      componentType: 5126,
      count: sampler._newInput.length,
      type: "SCALAR",
      min: [sampler._newInput[0]],
      max: [sampler._newInput[sampler._newInput.length - 1]],
    });
    sampler.input = json.accessors.length - 1;

    align();
    const outBuf = Buffer.from(sampler._newOutput.buffer, sampler._newOutput.byteOffset, sampler._newOutput.byteLength);
    json.bufferViews.push({ buffer: 0, byteOffset: cursor, byteLength: outBuf.length });
    const outView = json.bufferViews.length - 1;
    chunks.push(outBuf);
    cursor += outBuf.length;
    const per = sampler._newOutput.length / sampler._newInput.length;
    json.accessors.push({
      bufferView: outView,
      componentType: 5126,
      count: sampler._newInput.length,
      type: per === 4 ? "VEC4" : "VEC3",
    });
    sampler.output = json.accessors.length - 1;
    delete sampler._newInput;
    delete sampler._newOutput;
    rebuilt += 1;
  }
}
const newBin = Buffer.concat(chunks);
json.buffers = [{ byteLength: newBin.length }];
writeGlb(GLB, json, newBin);
console.log(`✓ mecha.glb 已更新（重建 ${rebuilt} 条轨道，备份 ${backupGlb.split(/[\\/]/).pop()}）`);
console.log("\n必须跑：node scripts/validate-glb.mjs && node scripts/export-clips.mjs && node scripts/verify-export.mjs");
