/**
 * 22 个技能共用的零件库。
 *
 * ══════════════════════════════════════════════════════════════════════
 * 为什么是"零件"而不是 20 个独立文件
 * ══════════════════════════════════════════════════════════════════════
 * 22 个技能 × 每个 8 层 = 176 个视觉元素。一个技能一个文件的话，
 * 「贴地环」这种东西会被写 6 遍，改一次要改 6 处，迟早漂移。
 *
 * 但也**不能只有一个通用零件**然后靠参数区分 —— 那正是上一版
 * "四个技能像同一招换皮"的原因：参数不同、结构相同，眼睛看的是结构。
 *
 * 所以分界线是：**几何拓扑不同 → 不同零件；只是尺寸颜色不同 → 同一个零件**。
 * 贴地环和空中球是不同拓扑（一个是环带一个是球壳），
 * 陨雨的石头和石林的柱子是同一个拓扑（都是切割多面体），只是长宽比不同。
 *
 * ══════════════════════════════════════════════════════════════════════
 * 参数空间：几何里没有米
 * ════════════════════════��═════════════════════════════════════════════
 * 照抄上游。顶点携带的是 `(t, side)` / `(a, band)` 这种无量纲坐标，
 * 世界位置每帧在顶点着色器里算。好处不只是省重建 ——
 * 它逼着**尺寸只有一个来源**（uniform），判定层读同一个数，不可能漂移。
 */

import {
  BufferGeometry, BufferAttribute, Float32BufferAttribute,
  InstancedBufferGeometry, InstancedBufferAttribute,
  IcosahedronGeometry, Sphere, Vector3,
} from "three";

const TAU = Math.PI * 2;

/** 参数空间几何的统一包围球：大到永远不被剔除（能力类再关 frustumCulled）。 */
const HUGE = () => new Sphere(new Vector3(), 1e4);

export function hash11(p) {
  const s = Math.sin(p * 127.1) * 43758.5453123;
  return s - Math.floor(s);
}
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const smoothstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

/* ══════════════════════════════════════════════════════════════════════
 * 一、实体几何（接光、投影、有暗面 —— 质感的来源）
 * ══════════════════════════════════════════════════════════════════════ */

function lattice(ix, iy, iz, seed) {
  return hash11(ix * 127.1 + iy * 311.7 + iz * 74.7 + seed * 19.19);
}
function valueNoise3(x, y, z, seed) {
  const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z);
  const fx = x - ix, fy = y - iy, fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy), uz = fz * fz * (3 - 2 * fz);
  const c = (dx, dy, dz) => lattice(ix + dx, iy + dy, iz + dz, seed);
  const x00 = c(0,0,0) + (c(1,0,0) - c(0,0,0)) * ux;
  const x10 = c(0,1,0) + (c(1,1,0) - c(0,1,0)) * ux;
  const x01 = c(0,0,1) + (c(1,0,1) - c(0,0,1)) * ux;
  const x11 = c(0,1,1) + (c(1,1,1) - c(0,1,1)) * ux;
  const y0 = x00 + (x10 - x00) * uy, y1 = x01 + (x11 - x01) * uy;
  return y0 + (y1 - y0) * uz;
}
function fbmValue(x, y, z, seed, octaves) {
  let v = 0, a = 0.5, f = 1;
  for (let i = 0; i < octaves; i += 1) {
    v += a * (valueNoise3(x * f, y * f, z * f, seed + i * 7.7) * 2 - 1);
    f *= 2.03; a *= 0.5;
  }
  return v;
}
function sphereDir(a, b) {
  const phi = Math.acos(2 * hash11(a) - 1), theta = hash11(b) * TAU;
  const sp = Math.sin(phi);
  return { x: sp * Math.cos(theta), y: Math.cos(phi), z: sp * Math.sin(theta) };
}

/**
 * 被切开的多面体 —— 石头、冰、骨、陨石全用它。
 *
 * ── 让它读成"石头"而不是"疙瘩球"的三件事 ──
 *   1. fbm 起伏做大形
 *   2. **平面切割**：随机半空间外的顶点**投影回平面上**，得到真正的平面和硬边。
 *      上游注释说这是 "the single biggest difference between this and a
 *      displaced sphere" —— 我完全同意，只做位移永远是个疙瘩球。
 *   3. 非索引 + per-face 法线，棱才锐利
 *
 * 位移是**顶点方向的纯函数**，所以非索引不会裂开：重复顶点方向相同，被移到同一处。
 *
 * @param stretch 各轴拉伸 [x,y,z]。石柱给 [1,3.2,1]，冰晶给 [0.6,2.4,0.6]
 */
export function createShardGeometry({
  seed = 1, detail = 1, cuts = 9, cutDepth = 0.34,
  lumpiness = 0.22, roughness = 0.14, stretch = [1, 1, 1],
} = {}) {
  const geometry = new IcosahedronGeometry(1, clamp(Math.round(detail), 0, 3)).toNonIndexed();
  const arr = geometry.attributes.position.array;

  /* 切面先挑好，顶点循环里只做查表 —— 每个顶点重新掷骰子的话，
     同一个平面在不同顶点上位置不同，切出来是锯齿不是平面。 */
  const planes = [];
  for (let i = 0; i < Math.max(0, Math.round(cuts)); i += 1) {
    const n = sphereDir(seed * 2.3 + i * 9.1, seed * 5.7 + i * 4.3);
    n.offset = 1 - cutDepth * (0.35 + 0.9 * hash11(seed * 13.1 + i * 6.7));
    planes.push(n);
  }

  for (let i = 0; i < arr.length; i += 3) {
    const x = arr[i], y = arr[i + 1], z = arr[i + 2];
    let radius = 1;
    radius += fbmValue(x * 1.7, y * 1.7, z * 1.7, seed, 3) * lumpiness;
    radius += fbmValue(x * 6.1, y * 6.1, z * 6.1, seed + 31.7, 2) * roughness * 0.5;
    radius = Math.max(0.35, radius);

    let px = x * radius, py = y * radius, pz = z * radius;
    for (const p of planes) {
      const over = px * p.x + py * p.y + pz * p.z - p.offset;
      if (over <= 0) continue;
      px -= p.x * over; py -= p.y * over; pz -= p.z * over;
    }
    arr[i] = px * stretch[0]; arr[i + 1] = py * stretch[1]; arr[i + 2] = pz * stretch[2];
  }

  geometry.attributes.position.needsUpdate = true;
  geometry.computeVertexNormals();
  geometry.computeBoundingSphere();
  return geometry;
}

/**
 * 锥形多棱体 —— 矛、刺、牙、柱、尖锥。
 *
 * ── 为什么不用 createShardGeometry 拉长 ──
 * 拉长的球在两端仍然是**圆头**。矛、牙、刺的全部识别度都在**尖**上。
 * 而且这里的横截面是多边形，棱是连续的直线 —— 那是兵器和骨的质感来源。
 *
 * 单位空间：底在 z=0，尖在 z=1，横截面半径 1。缩放到米靠 mesh.scale。
 *
 * @param profile 剖面函数 t→半径(0..1)。默认是"杆+刃"的不对称形状
 *
 * ── 剖面别用 sin ──
 * 我在这里错过三次：`pow(sin(t*PI), 0.62)` 是个**对称椭球**，
 * 无论怎么调系数剪影永远是水滴。矛必须**不对称**：
 * 前段短促张开成刃，后段是几乎等粗的杆。剪影不对时先看函数形状。
 */
export function createTaperGeometry({
  sides = 5, nodes = 26, seed = 1, profile = null, jitter = 0.18,
} = {}) {
  const facets = Math.max(3, Math.round(sides));
  const steps = Math.max(3, Math.round(nodes));
  const shape = profile ?? ((t) => {
    const head = smoothstep(0.62, 0.86, t) * (1 - smoothstep(0.86, 1.0, t));
    let shaft = 0.30 + 0.22 * smoothstep(0, 0.62, t);
    shaft *= smoothstep(0, 0.08, t);
    return Math.max(shaft, head);
  });

  // 棱角度抖一次、所有截面共用 —— 不共用的话棱会拧成螺旋
  const angles = [];
  for (let i = 0; i < facets; i += 1) {
    angles.push((i / facets) * TAU + (hash11(seed * 3.13 + i * 7.7) - 0.5) * (TAU / facets) * 0.35);
  }

  const rings = [];
  for (let i = 0; i < steps; i += 1) {
    const t = i / (steps - 1), r = shape(t);
    rings.push(angles.map((ang, j) => {
      const w = 1 + (hash11(seed * 11.1 + j * 3.9) - 0.5) * jitter;
      return [Math.cos(ang) * r * w, Math.sin(ang) * r * w, t];
    }));
  }

  const pos = [];
  const push = (p) => pos.push(p[0], p[1], p[2]);
  for (let i = 0; i < steps - 1; i += 1) {
    const lo = rings[i], hi = rings[i + 1];
    for (let j = 0; j < facets; j += 1) {
      const k = (j + 1) % facets;
      push(lo[j]); push(lo[k]); push(hi[j]);
      push(lo[k]); push(hi[k]); push(hi[j]);
    }
  }
  const tip = [0, 0, 1], tail = [0, 0, 0];
  const top = rings[steps - 1], base = rings[0];
  for (let j = 0; j < facets; j += 1) {
    const k = (j + 1) % facets;
    push(top[j]); push(top[k]); push(tip);
    push(tail); push(base[k]); push(base[j]);
  }

  const g = new BufferGeometry();
  g.setAttribute("position", new Float32BufferAttribute(pos, 3));
  g.computeVertexNormals();
  g.computeBoundingSphere();
  return g;
}

/**
 * 折面片 —— 纸鸢、符、鳞、羽。
 *
 * ── 签名：硬折痕 ──
 * 纸是平面拼成的，**不能有一处曲面** —— 有曲面就读成布或叶子。
 * 所以这里每一片都是独立的平面三角形，法线在片内是常数。
 */
export function createFoldedGeometry({ folds = 5, seed = 1, spread = 0.55 } = {}) {
  const n = Math.max(2, Math.round(folds));
  const pos = [];
  // 沿中脊左右各 n 片，每片一个独立平面（不共享法线）
  for (let i = 0; i < n; i += 1) {
    const t0 = i / n, t1 = (i + 1) / n;
    // 折角交替，形成锯齿状的折面
    const lift0 = (i % 2 === 0 ? 1 : -1) * spread * (1 - t0) * (0.6 + hash11(seed + i) * 0.6);
    const lift1 = ((i + 1) % 2 === 0 ? 1 : -1) * spread * (1 - t1) * (0.6 + hash11(seed + i + 1) * 0.6);
    const w0 = (1 - t0 * 0.75) * 0.5, w1 = (1 - t1 * 0.75) * 0.5;
    for (const s of [1, -1]) {
      pos.push(0, 0, t0 * 2 - 1);
      pos.push(s * w0, lift0, t0 * 2 - 1);
      pos.push(s * w1, lift1, t1 * 2 - 1);
      pos.push(0, 0, t0 * 2 - 1);
      pos.push(s * w1, lift1, t1 * 2 - 1);
      pos.push(0, 0, t1 * 2 - 1);
    }
  }
  const g = new BufferGeometry();
  g.setAttribute("position", new Float32BufferAttribute(pos, 3));
  g.computeVertexNormals();
  g.computeBoundingSphere();
  return g;
}

/** 给实体几何挂实例属性。aSeed 让每块的裂缝不同，aHeat 让每块各自冷却。 */
export function withInstances(geometry, count) {
  const n = Math.max(1, Math.round(count));
  const seeds = new Float32Array(n), heat = new Float32Array(n);
  for (let i = 0; i < n; i += 1) { seeds[i] = hash11(i * 12.9898) * 100; heat[i] = 1; }
  geometry.setAttribute("aSeed", new InstancedBufferAttribute(seeds, 1));
  geometry.setAttribute("aHeat", new InstancedBufferAttribute(heat, 1));
  return geometry;
}

/* ══════════════════════════════════════════════════════════════════════
 * 二、参数空间几何（发光层 —— 环、带、束、壳）
 * ══════════════════════════════════════════════════════════════════════ */

/**
 * 环带 `(a, band)`：a 绕一圈，band 0=内沿 1=外沿。
 *
 * ── 为什么不用 RingGeometry ──
 * 它的 UV 是**平面投影不是极坐标** —— 按 uv.x 当角度会得到方向性花纹
 * 而不是放射的。自己生成就没这个歧义。
 *
 * 接缝列重复一次（columns = segments+1），让 a 真的走到 1.0，
 * 否则角向噪声在 0.98→0 处有一条硬缝。
 */
export function createRingGeometry(segments = 192) {
  const f = Math.max(8, Math.round(segments)), cols = f + 1;
  const pos = new Float32Array(2 * cols * 3);
  let v = 0;
  for (let band = 0; band < 2; band += 1) {
    for (let j = 0; j < cols; j += 1) { pos[v++] = j / f; pos[v++] = band; pos[v++] = 0; }
  }
  const idx = new Uint16Array(f * 6);
  let k = 0;
  for (let j = 0; j < f; j += 1) {
    const a = j, b = cols + j;
    idx[k++] = a; idx[k++] = b; idx[k++] = a + 1;
    idx[k++] = b; idx[k++] = b + 1; idx[k++] = a + 1;
  }
  const g = new BufferGeometry();
  g.setAttribute("position", new BufferAttribute(pos, 3));
  g.setIndex(new BufferAttribute(idx, 1));
  g.boundingSphere = HUGE();
  return g;
}

/**
 * 实例化 ribbon `(t, side)` —— 电弧、藤、流线、拖尾、焰舌。
 *
 * 一个实例是一条。着色器从 `aStrand` 推出它的种子、在扇形里的位置和宽度。
 * **世界空间 billboard**（宽度 = 切线 × 视线）保证任何角度都有厚度。
 */
export function createStrandGeometry(nodes = 48, strands = 16) {
  const steps = Math.max(2, Math.round(nodes)), n = Math.max(1, Math.round(strands));
  const pos = new Float32Array(steps * 2 * 3);
  for (let i = 0; i < steps; i += 1) {
    const t = i / (steps - 1), o = i * 6;
    pos[o] = t; pos[o + 1] = -1;
    pos[o + 3] = t; pos[o + 4] = 1;
  }
  const idx = new Uint16Array((steps - 1) * 6);
  for (let i = 0; i < steps - 1; i += 1) {
    const a = i * 2, o = i * 6;
    idx[o] = a; idx[o + 1] = a + 1; idx[o + 2] = a + 2;
    idx[o + 3] = a + 1; idx[o + 4] = a + 3; idx[o + 5] = a + 2;
  }
  const si = new Float32Array(n);
  for (let i = 0; i < n; i += 1) si[i] = i;
  const g = new InstancedBufferGeometry();
  g.setAttribute("position", new BufferAttribute(pos, 3));
  g.setAttribute("aStrand", new InstancedBufferAttribute(si, 1));
  g.setIndex(new BufferAttribute(idx, 1));
  g.instanceCount = n;
  g.boundingSphere = HUGE();
  return g;
}

/**
 * 管 `(t, a)` —— 光柱、水浪体、矛的发光壳。
 *
 * ── 什么时候用管、什么时候用 ribbon ──
 * 取决于**形状怎么朝向镜头**。只有一个方向的（光柱）用管：
 * 绕着它转时侧影要正确地鼓起来，远壁要透过近壁叠加，ribbon 假不出来。
 * 向各个方向发散的（焰舌、电弧）用 ribbon：总有一部分正对镜头，
 * 那部分靠 billboard 面向镜头。
 */
export function createTubeGeometry(nodes = 72, sides = 20) {
  const steps = Math.max(2, Math.round(nodes)), f = Math.max(3, Math.round(sides)), cols = f + 1;
  const pos = new Float32Array(steps * cols * 3);
  let v = 0;
  for (let i = 0; i < steps; i += 1) {
    const t = i / (steps - 1);
    for (let j = 0; j < cols; j += 1) { pos[v++] = t; pos[v++] = j / f; pos[v++] = 0; }
  }
  const idx = new Uint16Array((steps - 1) * f * 6);
  let k = 0;
  for (let i = 0; i < steps - 1; i += 1) {
    for (let j = 0; j < f; j += 1) {
      const a = i * cols + j, b = a + cols;
      idx[k++] = a; idx[k++] = b; idx[k++] = a + 1;
      idx[k++] = b; idx[k++] = b + 1; idx[k++] = a + 1;
    }
  }
  const g = new BufferGeometry();
  g.setAttribute("position", new BufferAttribute(pos, 3));
  g.setIndex(new BufferAttribute(idx, 1));
  g.boundingSphere = HUGE();
  return g;
}

/**
 * 极坐标圆盘 `(a, r)` —— 地面裂纹、焦痕、霜壳、预警圈。
 *
 * 用它而不是 PlaneGeometry：地面效果是**放射状**的，
 * 极坐标网格让着色器直接拿到 r 和 a。从 xz 反算要 atan，
 * 而 atan 在 ±π 那条线上有接缝，裂纹会在那里断开。
 */
export function createDiscGeometry(segments = 96, rings = 12) {
  const f = Math.max(8, Math.round(segments)), bands = Math.max(2, Math.round(rings)), cols = f + 1;
  const pos = new Float32Array((bands + 1) * cols * 3);
  let v = 0;
  for (let i = 0; i <= bands; i += 1) {
    const r = i / bands;
    for (let j = 0; j < cols; j += 1) { pos[v++] = j / f; pos[v++] = r; pos[v++] = 0; }
  }
  const idx = new Uint16Array(bands * f * 6);
  let k = 0;
  for (let i = 0; i < bands; i += 1) {
    for (let j = 0; j < f; j += 1) {
      const a = i * cols + j, b = a + cols;
      idx[k++] = a; idx[k++] = b; idx[k++] = a + 1;
      idx[k++] = b; idx[k++] = b + 1; idx[k++] = a + 1;
    }
  }
  const g = new BufferGeometry();
  g.setAttribute("position", new BufferAttribute(pos, 3));
  g.setIndex(new BufferAttribute(idx, 1));
  g.boundingSphere = HUGE();
  return g;
}

/** 实例化点云 `(quad corner)` —— 蜂群、孢子、火星、气泡。 */
export function createSpriteGeometry(count = 64) {
  const n = Math.max(1, Math.round(count));
  const pos = new Float32Array([-1,-1,0, 1,-1,0, 1,1,0, -1,-1,0, 1,1,0, -1,1,0]);
  const si = new Float32Array(n);
  for (let i = 0; i < n; i += 1) si[i] = i;
  const g = new InstancedBufferGeometry();
  g.setAttribute("position", new BufferAttribute(pos, 3));
  g.setAttribute("aIndex", new InstancedBufferAttribute(si, 1));
  g.instanceCount = n;
  g.boundingSphere = HUGE();
  return g;
}


/**
 * 环形竖带 `(t, side)`：开放的雾幕 / 薄纱 / 流体层。
 *
 * 与球壳的区别是拓扑：它没有闭合体积，横向宽度和纵向长度分开，
 * 所以能沿地面铺开而不会被读成球或护罩。shader 负责把 t 解释为
 * 完整环向角度、把 side 解释为上下边；这里仅携带归一化参数。
 */
export function createVeilGeometry(nodes = 48, sides = 2) {
  const steps = Math.max(2, Math.round(nodes));
  const strips = Math.max(1, Math.round(sides));
  const pos = new Float32Array(steps * 2 * 3);
  for (let i = 0; i < steps; i += 1) {
    const t = i / (steps - 1), o = i * 6;
    pos[o] = t; pos[o + 1] = -1;
    pos[o + 3] = t; pos[o + 4] = 1;
  }
  const idx = new Uint16Array((steps - 1) * 6);
  for (let i = 0; i < steps - 1; i += 1) {
    const a = i * 2, o = i * 6;
    idx[o] = a; idx[o + 1] = a + 1; idx[o + 2] = a + 2;
    idx[o + 3] = a + 1; idx[o + 4] = a + 3; idx[o + 5] = a + 2;
  }
  const g = new InstancedBufferGeometry();
  g.setAttribute("position", new BufferAttribute(pos, 3));
  g.setIndex(new BufferAttribute(idx, 1));
  const si = new Float32Array(strips);
  for (let i = 0; i < strips; i += 1) si[i] = i;
  g.setAttribute("aVeil", new InstancedBufferAttribute(si, 1));
  g.instanceCount = strips;
  g.boundingSphere = HUGE();
  return g;
}

export { TAU, clamp, smoothstep };
