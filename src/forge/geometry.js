/**
 * 四个拟物技能的程序化几何。
 *
 * ── 这一版和上一版最大的差别：几何里没有米 ──
 * 上一版我把尺寸烤进了顶点（`createRippleBandGeometry` 里直接写半径），
 * 结果是每改一次大小就要重建 buffer，而且视觉和判定各存一份尺寸、迟早漂移。
 *
 * 上游的做法是**参数空间**：顶点携带的是 `(t, side)` 或 `(t, a)` 这样的
 * 无量纲坐标，世界位置每帧在顶点着色器里算。原文写得很直白：
 *
 *   "There are no metres in here at all: `materials/LightningMaterial.js`
 *    turns that pair into a world position every frame, so one strip serves
 *    a bolt of any length, any shape and any width."
 *
 * 好处不只是省重建 —— 它逼着**尺寸只有一个来源**（uniform），
 * 判定层读同一个数，两边不可能漂移。
 *
 * ── boundingSphere 必须手写 ──
 * 顶点里全是 0..1 的参数，自动算出来的包围球半径接近 0，
 * 一转镜头整个技能就被视锥剔除掉了 —— 表现是"技能时有时无"，很难查。
 * 上游的处理是给一个大到不可能被剔除的球，能力类再关掉 frustumCulled。
 */

import {
  BufferGeometry,
  BufferAttribute,
  InstancedBufferGeometry,
  InstancedBufferAttribute,
  Sphere,
  Vector3,
} from "three";

/** 参数空间几何的统一包围球：大到永远不被剔除。 */
const HUGE = () => new Sphere(new Vector3(), 1e4);

/* ══════════════════════════════════════════════════════════════════════
 * 1. 环带 —— 崩山的冲击环
 *
 * 参数空间 `(a, band)`：a 绕一圈 0..1，band 0=内沿 1=外沿。
 *
 * ── 为什么不用 RingGeometry ──
 * 上一版用了，然后发现 **RingGeometry 的 UV 是平面投影不是极坐标** ——
 * 着色器里按 uv.x 当角度、uv.y 当半径全是错的，做出来的花纹是方向性的
 * 而不是放射的。查了很久才发现问题在几何而不在着色器。
 * 自己生成就没有这个歧义：a 就是角度，band 就是径向，写进 position 里。
 *
 * 接缝列重复一次（columns = segments + 1），让 a 真的走到 1.0。
 * 不重复的话 a 会从 0.98 跳回 0，角向噪声在那里出现一条硬缝。
 * ══════════════════════════════════════════════════════════════════════ */
export function createRingBandGeometry(segments = 192) {
  const facets = Math.max(8, Math.round(segments));
  const columns = facets + 1;                 // +1 = 接缝重复列

  const positions = new Float32Array(2 * columns * 3);
  let v = 0;
  for (let band = 0; band < 2; band += 1) {
    for (let j = 0; j < columns; j += 1) {
      positions[v++] = j / facets;            // a: 0..1 绕一圈
      positions[v++] = band;                  // band: 0 内沿 / 1 外沿
      positions[v++] = 0;
    }
  }

  const indices = new Uint16Array(facets * 6);
  let k = 0;
  for (let j = 0; j < facets; j += 1) {
    const a = j;
    const b = columns + j;
    indices[k++] = a; indices[k++] = b; indices[k++] = a + 1;
    indices[k++] = b; indices[k++] = b + 1; indices[k++] = a + 1;
  }

  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(positions, 3));
  geometry.setIndex(new BufferAttribute(indices, 1));
  geometry.boundingSphere = HUGE();
  return geometry;
}

/* ══════════════════════════════════════════════════════════════════════
 * 2. 纺锤管 —— 贯的矛身
 *
 * 参数空间 `(t, a)`：t 0=矛尾 1=矛尖，a 绕横截面一圈。
 *
 * ── 为什么是管不是 ribbon ──
 * 上游对光束的判断同样适用：矛这么粗必须**有横截面**。绕着它转的时候
 * 侧影要正确地鼓起来，远壁要透过近壁叠加。ribbon 这两样都假不出来。
 *
 * 上一版的笔画用 ribbon，然后发现笔画躺在地面上时宽度方向和视线共线，
 * 被压成 1px。管没有这个问题 —— 它从任何角度看都有厚度，这是拓扑
 * 决定的，不是靠 billboard 补救的。
 * ══════════════════════════════════════════════════════════════════════ */
export function createSpindleGeometry(nodes = 72, sides = 20) {
  const steps = Math.max(2, Math.round(nodes));
  const facets = Math.max(3, Math.round(sides));
  const columns = facets + 1;

  const positions = new Float32Array(steps * columns * 3);
  let v = 0;
  for (let i = 0; i < steps; i += 1) {
    const t = i / (steps - 1);
    for (let j = 0; j < columns; j += 1) {
      positions[v++] = t;
      positions[v++] = j / facets;
      positions[v++] = 0;
    }
  }

  const indices = new Uint16Array((steps - 1) * facets * 6);
  let k = 0;
  for (let i = 0; i < steps - 1; i += 1) {
    for (let j = 0; j < facets; j += 1) {
      const a = i * columns + j;
      const b = a + columns;
      indices[k++] = a; indices[k++] = b; indices[k++] = a + 1;
      indices[k++] = b; indices[k++] = b + 1; indices[k++] = a + 1;
    }
  }

  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(positions, 3));
  geometry.setIndex(new BufferAttribute(indices, 1));
  geometry.boundingSphere = HUGE();
  return geometry;
}

/* ══════════════════════════════════════════════════════════════════════
 * 3. 约束环组 —— 贯聚能时套在中心的两个正交环
 *
 * 实例化：一个实例是一个环，`aRing` 是它的序号，着色器据此决定它的
 * 朝向（正交摆放）和相位。
 *
 * 参数空间 `(a, band)` 和环带一样，但这里是**竖着**摆的细环。
 * ══════════════════════════════════════════════════════════════════════ */
export function createBraceRingGeometry(rings = 3, segments = 64) {
  const count = Math.max(1, Math.round(rings));
  const facets = Math.max(6, Math.round(segments));
  const columns = facets + 1;

  const positions = new Float32Array(2 * columns * 3);
  let v = 0;
  for (let band = 0; band < 2; band += 1) {
    for (let j = 0; j < columns; j += 1) {
      positions[v++] = j / facets;
      positions[v++] = band;
      positions[v++] = 0;
    }
  }

  const indices = new Uint16Array(facets * 6);
  let k = 0;
  for (let j = 0; j < facets; j += 1) {
    const a = j;
    const b = columns + j;
    indices[k++] = a; indices[k++] = b; indices[k++] = a + 1;
    indices[k++] = b; indices[k++] = b + 1; indices[k++] = a + 1;
  }

  const ringIndex = new Float32Array(count);
  for (let i = 0; i < count; i += 1) ringIndex[i] = i;

  const geometry = new InstancedBufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(positions, 3));
  geometry.setAttribute("aRing", new InstancedBufferAttribute(ringIndex, 1));
  geometry.setIndex(new BufferAttribute(indices, 1));
  geometry.instanceCount = count;
  geometry.boundingSphere = HUGE();
  return geometry;
}

/* ══════════════════════════════════════════════════════════════════════
 * 4. 焰舌束 —— 烬的火焰体
 *
 * 实例化：一个实例是一条焰舌。参数空间 `(t, side)`，t 0=根 1=梢。
 *
 * ── 为什么是很多条而不是一个球 ──
 * 设计稿里那条：「不能有规则的对称 —— 火焰的每一片舌头都得不一样长」。
 * 一个位移球做不到这件事：位移是连续的，它只会得到一个疙瘩球。
 * 每条舌头是独立实例，长度、弯曲、生灭时刻各自随机，才有"每片都不同"。
 *
 * 用 ribbon 而不是管：焰舌很细，而且它**朝各个方向**发散，
 * 总有一部分正对镜头 —— 那部分靠 billboard 面向镜头，这是 ribbon 的强项。
 * （矛只有一个方向，所以那边用管。选哪个取决于形状怎么朝向镜头。）
 * ══════════════════════════════════════════════════════════════════════ */
export function createFlameTongueGeometry(nodes = 24, tongues = 28) {
  const steps = Math.max(2, Math.round(nodes));
  const count = Math.max(1, Math.round(tongues));

  const positions = new Float32Array(steps * 2 * 3);
  for (let i = 0; i < steps; i += 1) {
    const t = i / (steps - 1);
    const o = i * 6;
    positions[o + 0] = t; positions[o + 1] = -1;
    positions[o + 3] = t; positions[o + 4] = 1;
  }

  const indices = new Uint16Array((steps - 1) * 6);
  for (let i = 0; i < steps - 1; i += 1) {
    const a = i * 2;
    const o = i * 6;
    indices[o + 0] = a;     indices[o + 1] = a + 1; indices[o + 2] = a + 2;
    indices[o + 3] = a + 1; indices[o + 4] = a + 3; indices[o + 5] = a + 2;
  }

  const tongueIndex = new Float32Array(count);
  for (let i = 0; i < count; i += 1) tongueIndex[i] = i;

  const geometry = new InstancedBufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(positions, 3));
  geometry.setAttribute("aTongue", new InstancedBufferAttribute(tongueIndex, 1));
  geometry.setIndex(new BufferAttribute(indices, 1));
  geometry.instanceCount = count;
  geometry.boundingSphere = HUGE();
  return geometry;
}

/* ══════════════════════════════════════════════════════════════════════
 * 5. 螺旋束 —— 卷的绞入流线
 *
 * 和焰舌同一个拓扑（实例化 ribbon），但语义不同：t 是**沿流线**的位置，
 * 着色器把它铺成一条向心的螺旋。
 *
 * 单独开一个函数而不是复用焰舌，是因为节点数差一个量级：
 * 螺旋要绕好几圈，节点太少会变成折线；焰舌很短，给多了纯浪费。
 * 参数不同到这个程度就该是两个函数，否则调用点全是魔法数字。
 * ══════════════════════════════════════════════════════════════════════ */
export function createSpiralStrandGeometry(nodes = 64, strands = 22) {
  return createFlameTongueGeometry(nodes, strands);
}

/* ══════════════════════════════════════════════════════════════════════
 * 6. 星芒 —— 卷炸开那一帧的四长四短
 *
 * 实例化：一个实例是一道芒。参数空间 `(t, side)`，t 0=心 1=尖。
 *
 * 芒的长短由着色器按 `aSpike % 4` 决定（0 号最长，正交的四道），
 * 这样"四长四短"是**结构**保证的，不是随机出来的 ——
 * 随机的话有时会连着两道长的，星芒就散了。
 * ══════════════════════════════════════════════════════════════════════ */
export function createStarburstGeometry(spikes = 8, nodes = 8) {
  const steps = Math.max(2, Math.round(nodes));
  const count = Math.max(1, Math.round(spikes));

  const positions = new Float32Array(steps * 2 * 3);
  for (let i = 0; i < steps; i += 1) {
    const t = i / (steps - 1);
    const o = i * 6;
    positions[o + 0] = t; positions[o + 1] = -1;
    positions[o + 3] = t; positions[o + 4] = 1;
  }

  const indices = new Uint16Array((steps - 1) * 6);
  for (let i = 0; i < steps - 1; i += 1) {
    const a = i * 2;
    const o = i * 6;
    indices[o + 0] = a;     indices[o + 1] = a + 1; indices[o + 2] = a + 2;
    indices[o + 3] = a + 1; indices[o + 4] = a + 3; indices[o + 5] = a + 2;
  }

  const spikeIndex = new Float32Array(count);
  for (let i = 0; i < count; i += 1) spikeIndex[i] = i;

  const geometry = new InstancedBufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(positions, 3));
  geometry.setAttribute("aSpike", new InstancedBufferAttribute(spikeIndex, 1));
  geometry.setIndex(new BufferAttribute(indices, 1));
  geometry.instanceCount = count;
  geometry.boundingSphere = HUGE();
  return geometry;
}

/* ══════════════════════════════════════════════════════════════════════
 * 7. 贴地圆盘 —— 崩山和卷的地面辉光
 *
 * 参数空间 `(a, r)`：a 绕一圈，r 0=心 1=缘。中心是一个退化点。
 *
 * 用它而不是 PlaneGeometry：地面效果是**放射状**的（裂纹从中心向外），
 * 极坐标网格让着色器直接拿到 r 和 a，不用从 xz 反算 —— 反算要 atan，
 * 而 atan 在 ±π 那条线上有接缝，裂纹会在那里断开。
 * ══════════════════════════════════════════════════════════════════════ */
export function createGroundDiscGeometry(segments = 96, rings = 12) {
  const facets = Math.max(8, Math.round(segments));
  const bands = Math.max(2, Math.round(rings));
  const columns = facets + 1;

  const positions = new Float32Array((bands + 1) * columns * 3);
  let v = 0;
  for (let i = 0; i <= bands; i += 1) {
    const r = i / bands;
    for (let j = 0; j < columns; j += 1) {
      positions[v++] = j / facets;
      positions[v++] = r;
      positions[v++] = 0;
    }
  }

  const indices = new Uint16Array(bands * facets * 6);
  let k = 0;
  for (let i = 0; i < bands; i += 1) {
    for (let j = 0; j < facets; j += 1) {
      const a = i * columns + j;
      const b = a + columns;
      indices[k++] = a; indices[k++] = b; indices[k++] = a + 1;
      indices[k++] = b; indices[k++] = b + 1; indices[k++] = a + 1;
    }
  }

  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(positions, 3));
  geometry.setIndex(new BufferAttribute(indices, 1));
  geometry.boundingSphere = HUGE();
  return geometry;
}

/* ══════════════════════════════════════════════════════════════════════
 * 8. 碎块 —— 崩山环后飞出去的石片
 *
 * 实例化的四面体片。一个实例是一块，着色器按 `aChunk` 决定它的初速方向、
 * 自转和大小。
 *
 * ── 为什么不用粒子系统的 CHIP ──
 * 用了会更省事，但碎块要**沿半径向外**并且落在环后面 —— 那是和环带
 * **共用同一条半径曲线**的运动。走粒子系统的话速度在 spawn 时固定，
 * 环的曲线一改（比如调 uReach）碎块就跟不上了，两者会分家。
 * 这里让它们读同一个 uniform，改一个数两边一起动。
 * ══════════════════════════════════════════════════════════════════════ */
export function createChunkGeometry(chunks = 24) {
  const count = Math.max(1, Math.round(chunks));

  /* 一块 = 一个压扁的四面体。四个面朝向不同，转起来有明暗变化 ——
     用 quad 的话转到侧面会消失，读成闪烁。 */
  const v0 = [0, 0.5, 0], v1 = [-0.5, -0.3, 0.35];
  const v2 = [0.5, -0.3, 0.35], v3 = [0, -0.3, -0.5];
  const tri = [v0, v1, v2, v0, v2, v3, v0, v3, v1, v1, v3, v2];
  const positions = new Float32Array(tri.length * 3);
  tri.forEach((p, i) => { positions[i * 3] = p[0]; positions[i * 3 + 1] = p[1]; positions[i * 3 + 2] = p[2]; });

  const chunkIndex = new Float32Array(count);
  for (let i = 0; i < count; i += 1) chunkIndex[i] = i;

  const geometry = new InstancedBufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(positions, 3));
  geometry.setAttribute("aChunk", new InstancedBufferAttribute(chunkIndex, 1));
  geometry.instanceCount = count;
  geometry.boundingSphere = HUGE();
  return geometry;
}
