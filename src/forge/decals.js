/**
 * 地面痕迹与爆裂球。
 *
 * ── 为什么技能需要这两样 ──
 * 拆上游技能时数出来的层数里，这两层是"技能对世界产生了影响"的唯一证据：
 * 主体和粒子都在**空中**，只有地贴留在地上。没有它，效果结束后场地
 * 一尘不染，整个技能读成"放了个动画"而不是"这里发生过一件事"。
 *
 * 上游 Thunder 一次施法用三种地贴（ARC 电弧、SCORCH 焦痕、SHOCKWAVE 冲击环），
 * 这里做同样的事，但形状按四个技能实际需要来定。
 *
 * ── 池化 ──
 * 地贴是**大量短命对象**的典型：一次施法出十几个，1~3 秒后消失。
 * 每次 new 一个 Mesh 的话，连点技能会持续制造 GC 压力。
 * 所以固定容量的环形池，超了就覆盖最老的 —— 和粒子同一条规矩。
 */

import {
  InstancedBufferGeometry, InstancedBufferAttribute, BufferAttribute,
  Mesh, ShaderMaterial, AdditiveBlending, Color, Vector3, Sphere,
  DynamicDrawUsage, DoubleSide, IcosahedronGeometry, NormalBlending,
} from "three";
import { noiseGLSL } from "../casting/linear/shaders/lib/noise.glsl.js";
import { forgeLibGLSL } from "./shaders.js";
import { frame } from "./materials.js";

/**
 * 地贴形状。每一种对应一个具体的"地被怎么了"。
 */
export const DecalKind = Object.freeze({
  SCORCH: 0,     // 焦痕：一块烧黑的地，边缘不规则
  CRACK: 1,      // 裂纹：从中心放射的裂缝网
  SHOCKWAVE: 2,  // 冲击环：一圈向外的细环
  GLYPH: 3,      // 阵纹：带同心圆和辐条的几何图形
  FROST: 4,      // 霜膜：枝晶从落点向外爬，留下冷白薄壳
  WET: 5,        // 湿痕：不规则的薄水膜，低亮度、正常混合
  RIPPLE: 6,     // 水纹：多圈有破口的涟漪，不是规则魔法阵
});

const DECAL_FLOATS = {
  center: 3,
  color: 3,
  spawn: 1,
  life: 1,
  size: 1,
  seed: 1,
  angle: 1,
};

const _color = new Color();

const DECAL_VERTEX = /* glsl */ `
  uniform float uTime;

  attribute vec3  aCenter;
  attribute vec3  aColor;
  attribute float aSpawn;
  attribute float aLife;
  attribute float aSize;
  attribute float aSeed;
  attribute float aAngle;

  varying vec2  vUv;
  varying float vT;
  varying vec3  vColor;
  varying float vSeed;

  void main() {
    float age = uTime - aSpawn;
    float t = age / max(aLife, 1e-4);
    vT = t; vUv = uv; vColor = aColor; vSeed = aSeed;

    if (age < 0.0 || t > 1.0) {
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      return;
    }

    /* 出现时快速铺开，之后尺寸不变 —— 地贴是**烙印**，不是动画。
       让它持续放大的话读成"一个圆在扩散"，那是冲击波的活。
       （SHOCKWAVE 那种确实要扩散，它靠片元里的半径动画做，
         而不是靠几何缩放 —— 这样环的粗细不会跟着一起放大。） */
    float grow = smoothstep(0.0, 0.12, t);
    float s = aSize * grow;

    float c = cos(aAngle), sn = sin(aAngle);
    vec2 rotated = vec2(position.x * c - position.y * sn, position.x * sn + position.y * c);
    /* 贴地。y 给一个很小的正数避免 z-fighting —— 地面在 y=0，
       完全共面的话两者会闪烁，而且不同显卡表现不同。 */
    vec3 world = aCenter + vec3(rotated.x * s, 0.03, rotated.y * s);

    gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);
  }
`;

const DECAL_FRAGMENT = /* glsl */ `
  uniform float uTime;
  uniform float uOpacity;

  varying vec2  vUv;
  varying float vT;
  varying vec3  vColor;
  varying float vSeed;

  ${noiseGLSL}
  ${forgeLibGLSL}

  void main() {
    vec2 p = vUv * 2.0 - 1.0;
    float d = length(p);
    float ang = atan(p.y, p.x);
    float mask;

  #if KIND == 0        /* SCORCH：一块烧黑的地 */
    /* 边缘用噪声啃 —— 扰的是**阈值**不是颜色。
       涂淡只会让边界模糊，扰阈值才是"烧到哪里算哪里"的不规则。 */
    float bite = forgeErode(ang * 2.0 + vSeed * 9.0, 0.26, 1.6);
    mask = 1.0 - smoothstep(0.45, 0.95, d + bite);
    // 中间比边缘黑：烧得最透的地方
    mask *= mix(1.0, 0.55, smoothstep(0.0, 0.7, d));

  #elif KIND == 1      /* CRACK：放射裂纹 */
    /* 沿角度高频、沿半径几乎不变 → 从中心射出去的线。
       反过来采样会得到同心圆。这一条是"放射"和"环形"的分水岭。 */
    float crack = snoise(vec3(ang * 6.0, d * 0.8, vSeed * 17.0)) * 0.5 + 0.5;
    crack = pow(crack, 4.0);
    float disc = 1.0 - smoothstep(0.4, 1.0, d);
    /* 裂纹**从中心向外长**：用生命进度当"长到哪了"的门限。
       一次性全部出现的话读成一张贴图，逐步生长才像裂开。 */
    float grown = smoothstep(d - 0.25, d, vT * 1.4);
    mask = crack * disc * grown;

  #elif KIND == 2      /* SHOCKWAVE：向外推的细环 */
    /* 半径由**时间**驱动而不是几何缩放：这样环的粗细恒定，
       几何缩放会让环越扩越粗，读成"一个圆环在放大"而不是"波在传"。 */
    float r = pow(vT, 0.55) * 0.92;
    float bite = forgeErode(ang * 3.0 + vSeed * 5.0, 0.05, 2.2);
    mask = 1.0 - smoothstep(0.0, 0.09, abs(d - r + bite));
    mask *= 1.0 - smoothstep(0.55, 1.0, vT);

  #elif KIND == 3      /* GLYPH：阵纹 */
    /* 同心圆 + 辐条。这是四种里唯一**几何规整**的 ——
       它代表"人为的东西"（法阵、召唤），和其它三种自然痕迹形成对比。 */
    float rings = 1.0 - smoothstep(0.0, 0.04, abs(fract(d * 3.0) - 0.5) - 0.42);
    float spokes = 1.0 - smoothstep(0.0, 0.06, abs(fract(ang * 1.9099 + vSeed) - 0.5) - 0.44);
    float outer = 1.0 - smoothstep(0.0, 0.05, abs(d - 0.88));
    float disc = 1.0 - smoothstep(0.86, 0.94, d);
    mask = max(outer, (rings * 0.55 + spokes * 0.7) * disc);
    // 转起来：阵纹是活的
    mask *= 0.65 + 0.35 * sin(vT * 9.0 + vSeed * 6.28);

  #elif KIND == 4      /* FROST：枝晶霜膜 */
    /* 霜纹要像枝晶，不像石头裂缝。主干沿六个方向生长，细枝用
       高频噪声从主干岔出去；底膜很淡，只负责把地面“冻白”。 */
    float crooked = snoise(vec3(ang * 3.6, d * 4.8, vSeed * 11.0)) * 0.055;
    float sector = abs(fract((ang + crooked) / 1.0471975512 + 0.5) - 0.5) * 2.0;
    float trunks = 1.0 - smoothstep(0.035, 0.115, sector + d * 0.075);
    float branchNoise = snoise(vec3(ang * 11.0, d * 7.5, vSeed * 13.0)) * 0.5 + 0.5;
    float branches = pow(branchNoise, 5.0)
                   * smoothstep(0.08, 0.28, d)
                   * (1.0 - smoothstep(0.48, 0.92, d));
    float grownFrost = smoothstep(d - 0.20, d, vT * 1.35);
    float frostDisc = 1.0 - smoothstep(0.58, 0.91,
      d + forgeErode(ang * 2.0 + vSeed, 0.11, 2.0));
    float broken = smoothstep(0.28, 0.72,
      snoise(vec3(ang * 5.0, d * 3.2, vSeed * 17.0)) * 0.5 + 0.5);
    mask = (trunks * (0.14 + broken * 0.20) + branches * 0.76 + frostDisc * 0.055)
         * grownFrost;

  #elif KIND == 5      /* WET：低亮、带薄边的水膜 */
    float wetBite = forgeErode(ang * 2.4 + vSeed * 5.0, 0.18, 1.8);
    float wetDisc = 1.0 - smoothstep(0.56, 0.96, d + wetBite);
    float wetEdge = 1.0 - smoothstep(0.0, 0.075, abs(d + wetBite * 0.45 - 0.78));
    float wetFlow = snoise(vec3(p * 3.2, vSeed * 2.0)) * 0.5 + 0.5;
    mask = wetDisc * (0.12 + wetFlow * 0.16) + wetEdge * 0.42;

  #else                /* RIPPLE：几圈有破口的水纹 */
    float travel = pow(vT, 0.58);
    float broken = smoothstep(0.15, 0.62,
      snoise(vec3(ang * 3.4, vSeed * 7.0, vT * 0.4)) * 0.5 + 0.5);
    float r0 = travel * 0.86;
    float r1 = max(0.0, travel - 0.18) * 0.82;
    float r2 = max(0.0, travel - 0.34) * 0.76;
    float rings = max(
      1.0 - smoothstep(0.02, 0.075, abs(d - r0)),
      max(1.0 - smoothstep(0.02, 0.064, abs(d - r1)),
          1.0 - smoothstep(0.02, 0.056, abs(d - r2))));
    mask = rings * (0.42 + broken * 0.58) * (1.0 - smoothstep(0.62, 1.0, vT));
  #endif

    if (mask < 0.015) discard;

    // 淡入快、淡出慢：痕迹是慢慢冷却的
    float fade = smoothstep(0.0, 0.08, vT) * (1.0 - smoothstep(0.45, 1.0, vT));
    gl_FragColor = vec4(vColor, mask * fade * uOpacity);
  }
`;

/** 一种地贴的池子。 */
class DecalPool {
  constructor(kind, capacity = 64) {
    this.capacity = capacity;
    this.cursor = 0;

    const geometry = new InstancedBufferGeometry();
    geometry.setAttribute("position", new BufferAttribute(new Float32Array([
      -1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0,
    ]), 3));
    geometry.setAttribute("uv", new BufferAttribute(new Float32Array([
      0, 0, 1, 0, 1, 1, 0, 1,
    ]), 2));
    geometry.setIndex(new BufferAttribute(new Uint16Array([0, 1, 2, 0, 2, 3]), 1));

    this.data = {};
    for (const [key, size] of Object.entries(DECAL_FLOATS)) {
      const array = new Float32Array(capacity * size);
      const attr = new InstancedBufferAttribute(array, size).setUsage(DynamicDrawUsage);
      this.data[key] = array;
      geometry.setAttribute(`a${key[0].toUpperCase()}${key.slice(1)}`, attr);
    }
    this.data.life.fill(0);
    geometry.instanceCount = capacity;
    geometry.boundingSphere = new Sphere(new Vector3(), 1e4);
    this.attributes = geometry.attributes;
    this.geometry = geometry;

    this.material = new ShaderMaterial({
      defines: { KIND: kind },
      uniforms: { uTime: frame.uTime, uOpacity: { value: 1 } },
      vertexShader: DECAL_VERTEX,
      fragmentShader: DECAL_FRAGMENT,
      transparent: true,
      depthWrite: false,
      blending: kind === DecalKind.FROST || kind === DecalKind.WET
        ? NormalBlending : AdditiveBlending,
      side: DoubleSide,
    });

    this.mesh = new Mesh(geometry, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    this._dirty = false;
    this._latestDeath = -Infinity;
  }

  spawn(position, o = {}) {
    const s = this.cursor;
    this.cursor = (this.cursor + 1) % this.capacity;
    const d = this.data;
    const color = o.color instanceof Color ? o.color : _color.set(o.color ?? 0xd8321e);

    d.center[s * 3] = position.x;
    d.center[s * 3 + 1] = position.y ?? 0;
    d.center[s * 3 + 2] = position.z;
    d.color[s * 3] = color.r;
    d.color[s * 3 + 1] = color.g;
    d.color[s * 3 + 2] = color.b;
    d.spawn[s] = o.time ?? frame.uTime.value;
    d.life[s] = o.life ?? 1.6;
    d.size[s] = o.size ?? 1.4;
    d.seed[s] = Math.random() * 20;
    d.angle[s] = o.angle ?? Math.random() * Math.PI * 2;
    this._latestDeath = Math.max(this._latestDeath, d.spawn[s] + d.life[s]);
    this.mesh.visible = true;
    this._dirty = true;
  }

  flush() {
    if (this._dirty) {
      for (const key of Object.keys(DECAL_FLOATS)) {
        this.attributes[`a${key[0].toUpperCase()}${key.slice(1)}`].needsUpdate = true;
      }
      this._dirty = false;
    }
    if (this.mesh.visible && frame.uTime.value > this._latestDeath + 1e-4) {
      this.mesh.visible = false;
    }
  }

  reset() {
    this.data.life.fill(0);
    this._latestDeath = -Infinity;
    this.mesh.visible = false;
    this._dirty = true;
  }
  dispose() { this.geometry.dispose(); this.material.dispose(); }
}

/** 四种地贴的登记处。 */
export class DecalSystem {
  constructor(scene) {
    this.scene = scene;
    this.pools = new Map();
    for (const [name, kind] of Object.entries(DecalKind)) {
      const pool = new DecalPool(kind, name === "CRACK" ? 96 : 64);
      scene.add(pool.mesh);
      this.pools.set(kind, pool);
    }
  }

  spawn(kind, position, options) {
    this.pools.get(kind)?.spawn(position, options);
  }

  flush() { for (const p of this.pools.values()) p.flush(); }
  reset() { for (const p of this.pools.values()) p.reset(); }
  dispose() {
    for (const p of this.pools.values()) { this.scene.remove(p.mesh); p.dispose(); }
    this.pools.clear();
  }
}

/* ══════════════════════════════════════════════════════════════════════
 * 爆裂球
 *
 * 一个被噪声鼓包的球，快速膨胀然后消散。
 *
 * ── 为什么它不能省 ──
 * 爆炸的第一帧需要一个**有体积的东西**填满画面。只有粒子的话，
 * 爆炸看起来是"一堆碎片从一个点飞出来"，中间是空的 ——
 * 而真实的爆炸中心是不透明的。这一层就是那个中心。
 *
 * 用 IcosahedronGeometry 而不是自己生成：这里要的就是一个球，
 * 表面细节全靠着色器的噪声位移。自己写一遍球体三角化没有任何收益。
 * ══════════════════════════════════════════════════════════════════════ */

const BURST_VERTEX = /* glsl */ `
  uniform float uTime;
  uniform float uAge;      // 0..1
  uniform float uSeed;
  uniform float uDisplace;

  varying vec3  vNormalW;
  varying vec3  vViewDir;
  varying float vDisp;

  ${noiseGLSL}

  void main() {
    /* 鼓包随时间**向外滚动**：np 里减去 uTime 那一项。
       不滚的话表面凹凸是静止的，读成一个有纹理的球而不是翻腾的火。 */
    vec3 np = normal * (1.7 + uAge * 1.5) + vec3(uSeed * 13.0) - vec3(0.0, uTime * 0.8, 0.0);
    float n = fbm4(np) * 0.62 + ridged(np * 1.3, 4) * 0.38;
    vDisp = n;

    // 膨胀曲线：前段极快。匀速膨胀读成"一个球在放大"，不是"炸开"
    float grow = pow(clamp(uAge, 0.0, 1.0), 0.4);
    float amount = uDisplace * (0.35 + uAge * 0.95);
    vec3 pos = normal * grow + normal * n * amount;

    vec4 world = modelMatrix * vec4(pos, 1.0);
    vNormalW = normalize(mat3(modelMatrix) * normal);
    vViewDir = cameraPosition - world.xyz;
    gl_Position = projectionMatrix * viewMatrix * world;
  }
`;

const BURST_FRAGMENT = /* glsl */ `
  uniform float uAge;
  uniform float uSeed;
  uniform float uOpacity;
  uniform vec3  uColorCore;
  uniform vec3  uColorEdge;

  varying vec3  vNormalW;
  varying vec3  vViewDir;
  varying float vDisp;

  ${noiseGLSL}
  ${forgeLibGLSL}

  void main() {
    vec3 N = normalize(vNormalW);
    vec3 V = normalize(vViewDir);
    float ndv = clamp(dot(N, V), 0.0, 1.0);

    /* 边缘最亮 —— 这是**关键**。中心亮的球读成一个发光的球体，
       边缘亮才读成"一层薄壳"，也就是爆炸的火焰外沿。 */
    float rim = pow(1.0 - ndv, 1.7);

    // 鼓包的凸起处更热
    float heat = clamp(vDisp * 0.5 + 0.5, 0.0, 1.0);
    float t = (0.30 + 0.70 * heat) * (0.35 + 0.85 * rim);

    /* 消散：噪声阈值抠洞，越到后面洞越大。
       整体降透明度的话是"变淡"，抠洞才是"散开"。 */
    float erode = fbm3(N * 3.4 + uSeed * 7.0) * 0.5 + 0.5;
    t *= 1.0 - smoothstep(erode * 0.55, erode * 0.55 + 0.45, uAge);

    if (t < 0.02) discard;

    vec3 color = mix(uColorEdge, uColorCore, heat * rim);
    gl_FragColor = vec4(color, clamp(t, 0.0, 1.0) * uOpacity);
  }
`;

/**
 * 爆裂球的池子。
 *
 * 每个球一个 Mesh（而不是实例化）：数量很少（同时最多 4~6 个），
 * 而且每个的 uniform 完全不同（半径、颜色、相位）。
 * 实例化反而要把这些塞进 attribute，代码更复杂而收益为零。
 */
export class BurstSystem {
  constructor(scene, capacity = 6) {
    this.scene = scene;
    this.slots = [];
    const geometry = new IcosahedronGeometry(1, 3);
    for (let i = 0; i < capacity; i += 1) {
      const material = new ShaderMaterial({
        uniforms: {
          uTime: frame.uTime,
          uAge: { value: 1 },
          uSeed: { value: i * 7.3 },
          uDisplace: { value: 0.34 },
          uOpacity: { value: 1 },
          uColorCore: { value: new Color("#ffd9c4") },
          uColorEdge: { value: new Color("#c8321c") },
        },
        vertexShader: BURST_VERTEX,
        fragmentShader: BURST_FRAGMENT,
        transparent: true,
        depthWrite: false,
        blending: AdditiveBlending,
        side: DoubleSide,
      });
      const mesh = new Mesh(geometry, material);
      mesh.frustumCulled = false;
      mesh.visible = false;
      scene.add(mesh);
      this.slots.push({ mesh, material, age: 0, life: 1, active: false });
    }
    this.geometry = geometry;
    this.cursor = 0;
  }

  spawn(position, o = {}) {
    const slot = this.slots[this.cursor];
    this.cursor = (this.cursor + 1) % this.slots.length;

    slot.mesh.position.copy(position);
    slot.mesh.scale.setScalar(o.radius ?? 1.6);
    slot.mesh.visible = true;
    slot.age = 0;
    slot.life = o.life ?? 0.7;
    slot.active = true;

    const u = slot.material.uniforms;
    u.uAge.value = 0;
    u.uSeed.value = Math.random() * 40;
    u.uDisplace.value = o.displace ?? 0.34;
    u.uOpacity.value = o.opacity ?? 1;
    if (o.core) u.uColorCore.value.set(o.core);
    if (o.edge) u.uColorEdge.value.set(o.edge);
  }

  update(dt) {
    for (const slot of this.slots) {
      if (!slot.active) continue;
      slot.age += dt;
      const t = slot.age / slot.life;
      if (t >= 1) { slot.active = false; slot.mesh.visible = false; continue; }
      slot.material.uniforms.uAge.value = t;
    }
  }

  reset() {
    for (const slot of this.slots) { slot.active = false; slot.mesh.visible = false; }
  }

  dispose() {
    for (const slot of this.slots) { this.scene.remove(slot.mesh); slot.material.dispose(); }
    this.geometry.dispose();
    this.slots.length = 0;
  }
}
