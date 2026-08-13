/**
 * 实体程序化几何 —— 这一版质感的来源。
 *
 * ══════════════════════════════════════════════════════════════════════
 * 为什么会有这个文���（上一版失败的根因）
 * ══════════════════════════════════════════════════════════════════════
 * 上一版四个技能全是 `ShaderMaterial` + `AdditiveBlending` + `depthWrite:false`
 * 的透明片，做出来是"纯矢量图 / 简单光效"，和上游冰晶、陨石的质感差得远。
 *
 * 我一直在着色器里调渐变想调出立体感，方向从一开始就是错的。
 * 查上游源码才看明白 —— 差别不在"程序化"，在**它到底是不是一个实体**：
 *
 *   IceMaterial.js    → new MeshStandardMaterial({ depthWrite: true })
 *   IceAbility.js     → new InstancedMesh(...); castShadow = receiveShadow = true
 *
 * 它的注释写得很直接：
 *   "Built on MeshStandardMaterial rather than a raw ShaderMaterial **so the
 *    crystals take the stage's lighting, shadows and environment probe**"
 *
 * 加法混合的东西**没有暗部**，没有暗部就没有体积，再怎么调渐变也是贴纸。
 * 上游只有电光和光束才用加法混合 —— 因为闪电本来就没有实体。
 *
 * ══════════════════════════════════════════════════════════════════════
 * 让程序化几何读成"石头"的三件事（照搬 createAsteroidGeometry）
 * ══════════════════════════════════════════════════════════════════════
 *   1. **fbm 起伏** —— 大形，让每个方向都不一样
 *   2. **平面切割** —— 用几个随机半空间去切，平面外的顶点**投影回平面上**。
 *      这留下真正的平面和硬边。上游注释说这是
 *      "the single biggest difference between this and a displaced sphere"，
 *      我完全同意：只做位移的球永远是个疙瘩球。
 *   3. **非索引 + per-face 法线** —— 棱面才会锐利。索引几何共享顶点，
 *      法线被平均掉，棱就没了。
 *
 * 位移是**顶点方向的纯函数**，所以非索引几何不会裂开 —— 重复的顶点
 * 方向相同，被移动到同一个地方。这一条是能同时做到 1 和 3 的原因。
 */

import {
  BufferGeometry,
  BufferAttribute,
  IcosahedronGeometry,
  InstancedBufferAttribute,
  Float32BufferAttribute,
} from "three";

const TAU = Math.PI * 2;

/** 确定性哈希，0..1。和上游 utils/math.js 的 hash11 同一个式子。 */
function hash11(p) {
  const s = Math.sin(p * 127.1) * 43758.5453123;
  return s - Math.floor(s);
}

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const smoothstep = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

/* ── 3D 值噪声。着色器里有 simplex，但这里必须在 CPU 上做：
      顶点着色器动不了投影阴影的侧影，也动不了法线。 ── */
function lattice(ix, iy, iz, seed) {
  return hash11(ix * 127.1 + iy * 311.7 + iz * 74.7 + seed * 19.19);
}

function valueNoise3(x, y, z, seed) {
  const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z);
  const fx = x - ix, fy = y - iy, fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const uz = fz * fz * (3 - 2 * fz);

  const c000 = lattice(ix, iy, iz, seed);
  const c100 = lattice(ix + 1, iy, iz, seed);
  const c010 = lattice(ix, iy + 1, iz, seed);
  const c110 = lattice(ix + 1, iy + 1, iz, seed);
  const c001 = lattice(ix, iy, iz + 1, seed);
  const c101 = lattice(ix + 1, iy, iz + 1, seed);
  const c011 = lattice(ix, iy + 1, iz + 1, seed);
  const c111 = lattice(ix + 1, iy + 1, iz + 1, seed);

  const x00 = c000 + (c100 - c000) * ux;
  const x10 = c010 + (c110 - c010) * ux;
  const x01 = c001 + (c101 - c001) * ux;
  const x11 = c011 + (c111 - c011) * ux;
  const y0 = x00 + (x10 - x00) * uy;
  const y1 = x01 + (x11 - x01) * uy;
  return y0 + (y1 - y0) * uz;
}

function fbmValue(x, y, z, seed, octaves) {
  let value = 0, amplitude = 0.5, frequency = 1;
  for (let i = 0; i < octaves; i += 1) {
    value += amplitude * (valueNoise3(x * frequency, y * frequency, z * frequency, seed + i * 7.7) * 2 - 1);
    frequency *= 2.03;
    amplitude *= 0.5;
  }
  return value;
}

/** 单位球面上的确定性一点。 */
function sphereDir(a, b) {
  const phi = Math.acos(2 * hash11(a) - 1);
  const theta = hash11(b) * TAU;
  const sinPhi = Math.sin(phi);
  return { x: sinPhi * Math.cos(theta), y: Math.cos(phi), z: sinPhi * Math.sin(theta) };
}

/**
 * 一块碎石：被切开的、有平面切面的石头。
 *
 * 单位空间是半径 1 的球，实例矩阵直接缩放到米。`local` 读出来就是
 * "石头上的一个方向"，材质的裂缝按这个采样 —— 于是裂缝**焊在石头上**
 * 跟着翻滚，而不是在表面上游动。上游 MeteorMaterial 特别强调了这一点。
 *
 * @param seed      形状种子，同一个种子永远是同一块石头
 * @param detail    icosphere 细分，0~2（碎石只有几个像素，2 已经够）
 * @param cuts      切几刀。碎石要**多切**：新裂开的石头几乎全是平面
 * @param cutDepth  每刀切多深，× 半径
 * @param lumpiness 大形起伏
 */
export function createRubbleGeometry({
  seed = 1,
  detail = 1,
  cuts = 9,
  cutDepth = 0.34,
  lumpiness = 0.22,
  roughness = 0.14,
} = {}) {
  const geometry = new IcosahedronGeometry(1, clamp(Math.round(detail), 0, 3)).toNonIndexed();
  const array = geometry.attributes.position.array;

  /* 切面先挑好，顶点循环里只做查表 —— 每个顶点重新掷骰子的话
     同一个平面在不同顶点上位置不同，切出来是锯齿不是平面。 */
  const planes = [];
  for (let i = 0; i < Math.max(0, Math.round(cuts)); i += 1) {
    const n = sphereDir(seed * 2.3 + i * 9.1, seed * 5.7 + i * 4.3);
    // 沿自身法线的位置：1 是相切（不咬），越小削掉越多。
    // 压在 0.5 以上，一刀不至于把石头劈成两半
    n.offset = 1 - cutDepth * (0.35 + 0.9 * hash11(seed * 13.1 + i * 6.7));
    planes.push(n);
  }

  for (let i = 0; i < array.length; i += 3) {
    const x = array[i], y = array[i + 1], z = array[i + 2];

    // 1. 大形
    let radius = 1;
    radius += fbmValue(x * 1.7, y * 1.7, z * 1.7, seed, 3) * lumpiness;
    radius += fbmValue(x * 6.1, y * 6.1, z * 6.1, seed + 31.7, 2) * roughness * 0.5;
    radius = Math.max(0.35, radius);

    let px = x * radius, py = y * radius, pz = z * radius;

    // 2. 切出平面。平面外的顶点**投影回平面上** —— 这是硬边的来源
    for (const plane of planes) {
      const along = px * plane.x + py * plane.y + pz * plane.z;
      const over = along - plane.offset;
      if (over <= 0) continue;
      px -= plane.x * over;
      py -= plane.y * over;
      pz -= plane.z * over;
    }

    array[i] = px; array[i + 1] = py; array[i + 2] = pz;
  }

  geometry.attributes.position.needsUpdate = true;
  // 3. 非索引 + per-face 法线：棱面锐利
  geometry.computeVertexNormals();
  geometry.computeBoundingSphere();
  return geometry;
}

/**
 * 矛刃：一把有棱的兵器，不是一根发光管。
 *
 * ── 为什么单独写而不用 createRubbleGeometry ──
 * 碎石是各向同性的（从任何方向看都差不多），矛是**强各向异性**的：
 * 沿轴向长、横截面小，而且横截面是**多边形**不是圆 —— 棱是兵器的
 * 全部质感来源。用切割球做不出来：切出来的还是块石头。
 *
 * 剖面沿轴向变化（矛头张开→收成尖，杆几乎等粗），横截面是 `sides` 边形。
 * 每条棱都是真正的硬边，因为几何是非索引的、法线按面算。
 *
 * 单位空间：矛尾在 z=0，矛尖在 z=1，横截面半径 1。
 * 实例/网格矩阵缩放到米，所以改长短粗细不用重建几何。
 *
 * @param sides  横截面边数。4~6 读得出棱；再多就圆了
 * @param nodes  沿轴向采样数
 * @param seed   每把矛的细微差异
 */
export function createBladeGeometry({ sides = 5, nodes = 26, seed = 1 } = {}) {
  const facets = Math.max(3, Math.round(sides));
  const steps = Math.max(3, Math.round(nodes));

  /* 剖面：矛头 + 长杆。
     ── 上一版在这里错了三次 ──
     原来写 `pow(sin(t*PI), 0.62)`，那是个**对称椭球**（两端归零、中间最粗），
     无论调多长多细，剪影永远是水滴。矛必须是**不对称**的：
     前段短促张开成刃，后段是几乎等粗的杆。
     教训：剪影不对时先看函数形状，别急着调系数。 */
  const profile = (t) => {
    // 刃：0.68~0.90 张开到最粗，然后收成尖
    const head = smoothstep(0.62, 0.86, t) * (1 - smoothstep(0.86, 1.0, t));
    // 杆：从尾部缓升，几乎等粗
    let shaft = 0.30 + 0.22 * smoothstep(0, 0.62, t);
    shaft *= smoothstep(0, 0.08, t);          // 尾部收一点，不是平截面
    return Math.max(shaft, head);
  };

  // 横截面各棱的角度：抖一次、所有截面共用 —— 不共用的话棱会拧成螺旋
  const angles = [];
  for (let i = 0; i < facets; i += 1) {
    const jitter = (hash11(seed * 3.13 + i * 7.7) - 0.5) * (TAU / facets) * 0.35;
    angles.push((i / facets) * TAU + jitter);
  }

  const rings = [];
  for (let i = 0; i < steps; i += 1) {
    const t = i / (steps - 1);
    const r = profile(t);
    rings.push(angles.map((ang, j) => {
      // 每条棱略有粗细差：完全规整的多面体读成 CG 模型
      const wobble = 1 + (hash11(seed * 11.1 + j * 3.9) - 0.5) * 0.18;
      return [Math.cos(ang) * r * wobble, Math.sin(ang) * r * wobble, t];
    }));
  }

  const positions = [];
  const push = (p) => positions.push(p[0], p[1], p[2]);

  for (let i = 0; i < steps - 1; i += 1) {
    const lower = rings[i], upper = rings[i + 1];
    for (let j = 0; j < facets; j += 1) {
      const k = (j + 1) % facets;
      push(lower[j]); push(lower[k]); push(upper[j]);
      push(lower[k]); push(upper[k]); push(upper[j]);
    }
  }
  // 矛尖收成一个点，矛尾封口
  const tip = [0, 0, 1];
  const tail = [0, 0, 0];
  const top = rings[steps - 1], base = rings[0];
  for (let j = 0; j < facets; j += 1) {
    const k = (j + 1) % facets;
    push(top[j]); push(top[k]); push(tip);
    push(tail); push(base[k]); push(base[j]);
  }

  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new Float32BufferAttribute(positions, 3));
  geometry.computeVertexNormals();
  geometry.computeBoundingSphere();
  return geometry;
}

/**
 * 一片薄板：被撕开的铁皮 / 崩裂的薄片。
 *
 * ── 为什么不能用 createRubbleGeometry 缩扁 ──
 * 把石头在一个轴上压扁得到的是"压扁的石头"，边缘仍然是钝的。
 * 铁皮的关键是**边缘薄如刀**、正反两面几乎平行、轮廓被撕成锯齿。
 * 这三条都是拓扑决定的，缩放做不出来。
 *
 * 做法：在平面上生成一个不规则多边形轮廓（被撕的边），
 * 然后挤出很薄的厚度。轮廓的半径按角度随机跳变 —— 撕裂口是尖的，
 * 不是圆滑的，所以用**分段常数 + 突变**而不是平滑噪声。
 *
 * 单位空间：xy 平面上半径约 1，厚度沿 z 约 0.06。
 *
 * @param sides 轮廓的顶点数。5~9 读得出"被撕开"，再多就圆了
 */
export function createShardPlateGeometry({ sides = 7, seed = 1, thickness = 0.06 } = {}) {
  const n = Math.max(3, Math.round(sides));
  const half = thickness * 0.5;

  /* 轮廓：半径大幅跳变。0.45~1.0 的范围是关键 ——
     变化小于 2 倍的话读成"有点不圆的圆片"，不是撕裂。 */
  const rim = [];
  for (let i = 0; i < n; i += 1) {
    const ang = (i / n) * TAU + (hash11(seed * 5.7 + i * 3.1) - 0.5) * (TAU / n) * 0.7;
    const r = 0.45 + hash11(seed * 9.3 + i * 7.7) * 0.55;
    rim.push([Math.cos(ang) * r, Math.sin(ang) * r]);
  }

  const positions = [];
  const push = (x, y, z) => positions.push(x, y, z);

  // 正反两面
  for (let i = 0; i < n; i += 1) {
    const j = (i + 1) % n;
    // 正面（+z）
    push(0, 0, half);
    push(rim[i][0], rim[i][1], half);
    push(rim[j][0], rim[j][1], half);
    // 背面（-z），绕向相反
    push(0, 0, -half);
    push(rim[j][0], rim[j][1], -half);
    push(rim[i][0], rim[i][1], -half);
  }
  // 侧壁：薄，但必须有 —— 没有侧壁的话侧看会消失，读成闪烁
  for (let i = 0; i < n; i += 1) {
    const j = (i + 1) % n;
    push(rim[i][0], rim[i][1], half);
    push(rim[i][0], rim[i][1], -half);
    push(rim[j][0], rim[j][1], half);

    push(rim[j][0], rim[j][1], half);
    push(rim[i][0], rim[i][1], -half);
    push(rim[j][0], rim[j][1], -half);
  }

  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new Float32BufferAttribute(positions, 3));
  geometry.computeVertexNormals();
  geometry.computeBoundingSphere();
  return geometry;
}

/**
 * 一根炭条：烧剩的木料。
 *
 * ── 为什么木炭不能用碎石那套 ──
 * 木头有**纹理方向**：它沿纤维裂开，所以碎块是长条的、截面是多边形的，
 * 而不是各向同性的块。这一条只能靠几何表达 —— 材质里做不出"长条"。
 *
 * 单位空间：沿 z 长 1，横��面半径约 0.15。
 */
export function createCharStickGeometry({ sides = 5, seed = 1, nodes = 5 } = {}) {
  const facets = Math.max(3, Math.round(sides));
  const steps = Math.max(2, Math.round(nodes));

  // 各棱角度抖一次共用：不共用的话棱会拧成螺旋
  const angles = [];
  for (let i = 0; i < facets; i += 1) {
    angles.push((i / facets) * TAU + (hash11(seed * 3.7 + i * 5.3) - 0.5) * 0.5);
  }

  const rings = [];
  for (let i = 0; i < steps; i += 1) {
    const t = i / (steps - 1);
    /* 沿长度的粗细起伏。木炭是**不规则的柱**，两端被烧断所以更细，
       中间有节。用低频随机而不是平滑函数 —— 烧断的口子是突然的。 */
    const taper = 0.55 + 0.45 * Math.sin(t * Math.PI);
    const knot = 0.75 + hash11(seed * 11.1 + i * 4.9) * 0.5;
    rings.push(angles.map((ang) => {
      const r = 0.15 * taper * knot;
      return [Math.cos(ang) * r, Math.sin(ang) * r, t - 0.5];
    }));
  }

  const positions = [];
  const push = (p) => positions.push(p[0], p[1], p[2]);
  for (let i = 0; i < steps - 1; i += 1) {
    for (let j = 0; j < facets; j += 1) {
      const k = (j + 1) % facets;
      push(rings[i][j]); push(rings[i][k]); push(rings[i + 1][j]);
      push(rings[i][k]); push(rings[i + 1][k]); push(rings[i + 1][j]);
    }
  }
  // 两端封口：烧断的截面
  const capA = [0, 0, -0.5], capB = [0, 0, 0.5];
  for (let j = 0; j < facets; j += 1) {
    const k = (j + 1) % facets;
    push(capA); push(rings[0][k]); push(rings[0][j]);
    push(capB); push(rings[steps - 1][j]); push(rings[steps - 1][k]);
  }

  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new Float32BufferAttribute(positions, 3));
  geometry.computeVertexNormals();
  geometry.computeBoundingSphere();
  return geometry;
}

/**
 * 给一个实体几何挂上实例属性。
 *
 * 上游那两个材质都写着 "this material is only ever used on an InstancedMesh"，
 * 因为 `aSeed` / `aHeat` 是**每实例**的输入：
 *   aSeed 让每块石头的裂缝网络不同（不同的话一堆石头长得一模一样）
 *   aHeat 让每块石头**各自冷却**（统一冷却的话整堆同时熄灭，很假）
 *
 * @param geometry 已经建好的实体几何（会被就地修改）
 * @param count    实例数
 */
export function attachInstanceAttributes(geometry, count) {
  const n = Math.max(1, Math.round(count));
  const seeds = new Float32Array(n);
  const heat = new Float32Array(n);
  for (let i = 0; i < n; i += 1) {
    seeds[i] = hash11(i * 12.9898) * 100;
    heat[i] = 1;
  }
  geometry.setAttribute("aSeed", new InstancedBufferAttribute(seeds, 1));
  geometry.setAttribute("aHeat", new InstancedBufferAttribute(heat, 1));
  return geometry;
}

export { hash11 };
