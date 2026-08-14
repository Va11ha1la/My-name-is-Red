/**
 * 自研 GPU 粒子引擎。
 *
 * ══════════════════════════════════════════════════════════════════════
 * 为什么必须有它
 * ══════════════════════════════════════════════════════════════════════
 * 拆上游技能的时候数出来的差距是**量级上的**：
 *
 *   Thunder（落雷） 666 行  4 套粒子 + 爆裂球 + 3 种地贴 + 灯 + 震屏 + 白闪
 *   Meteor（陨石）  1081 行 4 套粒子 + 同上
 *   我的崩山        ~90 行  0 套粒子 + 0
 *
 * 一个技能"精细"不是因为主体几何多复杂，是因为**层数多**：主体只是最外面
 * 那一层，火星、烟、碎屑、余烬各是一层，地面还有裂纹和焦痕。
 * 我之前只做了主体，所以看着就是"几个石头"。
 *
 * ══════════════════════════════════════════════════════════════════════
 * 手法（学上游，代码自己写）
 * ══════════════════════════════════════════════════════════════════════
 * 1. **CPU 只写发射数据，不做每帧模拟。**
 *    位置 = 起点 + 速度积分 + 重力 + 湍流，全部在顶点着色器里按 age 求值。
 *    CPU 每帧遍历几千个粒子的话，主线程直接就废了。
 *
 * 2. **环形缓冲当池子。**
 *    发射超过容量就覆盖最老的槽位。玩家连点技能时这正是想要的行为 ——
 *    不分配、不 GC、旧粒子自然被挤掉。
 *
 * 3. **死粒子推出裁剪体。**
 *    `gl_Position = vec4(2,2,2,1)` 让 GPU 在光栅化前整个丢弃这个三角形，
 *    比在片元里 discard 便宜得多。
 *
 * 4. **形状全是程序化的**，没有贴图。用 `defines` 在编译期选分支，
 *    运行期零开销。
 *
 * ── 和上游 ParticleEngine 的关系 ──
 * 手法是学的，代码是新写的，不 import 它任何东西。
 * 形状表也不同：上游是 SOFT/SMOKE/STREAK/LEAF/CHIP/RING，
 * 这里按四个技能实际需要的来（多了 SHARD 碎瓷和 RUNE 符纹，去掉了 LEAF）。
 */

import {
  InstancedBufferGeometry, InstancedBufferAttribute, BufferAttribute,
  Mesh, ShaderMaterial, AdditiveBlending, NormalBlending,
  Color, Vector3, Sphere, DynamicDrawUsage, DoubleSide,
} from "three";
import { noiseGLSL } from "../casting/linear/shaders/lib/noise.glsl.js";
import { frame } from "./materials.js";

/**
 * 粒子剪影。全部程序化 —— 没有精灵图。
 *
 * 每一种都对应一个**具体的物理东西**，不是"几种好看的形状"：
 * 形状表长胖的方式就是加"以后可能用得上"的项，然后它们永远用不上。
 */
export const Shape = Object.freeze({
  EMBER: 0,   // 圆而软，边缘羽化 —— 余烬、火星、尘
  SMOKE: 1,   // fbm 啃过边的团 —— 烟
  STREAK: 2,  // 沿速度拉长的条 —— 火花、溅射
  SHARD: 3,   // 带尖角的碎片 —— 碎瓷、碎石、铁屑
  RUNE: 4,    // 方形带缺口的符纹 —— 召唤、符文类技能专用
  RING: 5,    // 细环 —— 小冲击波
});

/* 每个粒子的属性。分开成多个 attribute 而不是打包进一个大 buffer：
   发射时只需要写其中几个（比如颜色不变时不用碰 aColor），
   打包的话每次都要整块上传。 */
const FLOATS = {
  start: 3,     // 出生位置
  velocity: 3,  // 初速
  color: 3,
  spawn: 1,     // 出生时刻（秒）
  life: 1,      // 寿命（秒）
  size: 1,
  seed: 1,
  spin: 1,
};

const _color = new Color();
const _vec = new Vector3();

const VERTEX = /* glsl */ `
  uniform float uTime;
  uniform vec3  uGravity;
  uniform float uDrag;
  uniform float uTurbulence;
  uniform float uSizeIn;      // 前多少比例的生命用来长大
  uniform float uSizeOut;     // 后多少比例用来缩小
  uniform float uEndSize;     // 末期尺寸相对初始的倍率

  attribute vec3  aStart;
  attribute vec3  aVelocity;
  attribute vec3  aColor;
  attribute float aSpawn;
  attribute float aLife;
  attribute float aSize;
  attribute float aSeed;
  attribute float aSpin;

  varying float vT;
  varying vec2  vUv;
  varying vec3  vColor;
  varying float vSeed;

  ${noiseGLSL}

  void main() {
    float age = uTime - aSpawn;
    float t = age / max(aLife, 1e-4);
    vT = t;
    vUv = uv;
    vColor = aColor;
    vSeed = aSeed;

    /* 死粒子推出裁剪体：GPU 在光栅化**之前**丢掉整个三角形。
       在片元里 discard 的话，这些像素仍然走完了顶点和光栅阶段。 */
    if (age < 0.0 || t > 1.0) {
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      return;
    }

    /* ── 运动积分 ──
     * 带阻力的解析解：v(t) = v0·e^(-kt)，位移是它的积分。
     * 用解析式而不是每帧累加，是因为**粒子没有状态** ——
     * 给定 age 就能算出位置，所以可以随便跳帧、暂停、倒放。
     * 每帧累加的话必须存回 buffer，那就变成 CPU 模拟了。 */
    float k = max(uDrag, 1e-4);
    float travel = (1.0 - exp(-k * age)) / k;
    vec3 pos = aStart + aVelocity * travel + 0.5 * uGravity * age * age;

    /* 湍流：低频噪声推歪轨迹。乘 age 让它随时间累积 ——
       不乘的话粒子只是在原轨迹上抖动，读成"抖"而不是"被吹偏"。 */
    if (uTurbulence > 0.001) {
      vec3 wobble = vec3(
        snoise(vec3(aStart.xz * 0.6, age * 0.7 + aSeed * 13.0)),
        snoise(vec3(aStart.zy * 0.6, age * 0.9 + aSeed * 27.0)),
        snoise(vec3(aStart.xy * 0.6, age * 0.8 + aSeed * 41.0))
      );
      pos += wobble * uTurbulence * age * 0.6;
    }

    /* ── 尺寸曲线：先长大再缩小 ──
     * 恒定尺寸的粒子会**突然出现又突然消失**，非常假。
     * 出生时从 0 长到满，末期缩到 uEndSize。烟要变大（uEndSize > 1），
     * 火星要缩没（uEndSize < 1）—— 这一个 uniform 就区分了两种物质。 */
    float grow = smoothstep(0.0, max(uSizeIn, 1e-4), t);
    float shrink = mix(1.0, uEndSize, smoothstep(1.0 - max(uSizeOut, 1e-4), 1.0, t));
    float size = aSize * grow * shrink;

    vec4 mv = viewMatrix * vec4(pos, 1.0);

  #ifdef USE_STRETCH
    /* 沿速度拉长。火花必须这样 —— 一颗高速飞行的火星在视网膜上
       本来就是一条线，画成圆点会读成"飘着的球"。
       在**视图空间**做：世界空间拉伸会在正对镜头时退化成一个点。 */
    vec3 velView = (viewMatrix * vec4(aVelocity, 0.0)).xyz;
    float speed = length(velView);
    vec2 dir = speed > 1e-4 ? normalize(velView.xy) : vec2(0.0, 1.0);
    vec2 side = vec2(-dir.y, dir.x);
    float stretch = 1.0 + min(3.5, speed * 0.16);
    mv.xy += (dir * position.y * stretch + side * position.x) * size;
  #else
    // 公告板 + 自转
    float rot = aSpin * age + aSeed * 6.2831;
    float cr = cos(rot), sr = sin(rot);
    vec2 local = vec2(
      position.x * cr - position.y * sr,
      position.x * sr + position.y * cr
    );
    mv.xy += local * size;
  #endif

    gl_Position = projectionMatrix * mv;
  }
`;

const FRAGMENT = /* glsl */ `
  uniform float uOpacity;
  uniform float uFadeIn;
  uniform float uFadeOut;

  varying float vT;
  varying vec2  vUv;
  varying vec3  vColor;
  varying float vSeed;

  ${noiseGLSL}

  void main() {
    vec2 p = vUv * 2.0 - 1.0;
    float d = length(p);
    float mask;

  #if SHAPE == 0        /* EMBER：圆而软 */
    mask = 1.0 - smoothstep(0.35, 1.0, d);
    mask *= mask;

  #elif SHAPE == 1      /* SMOKE：fbm 啃过边的团 */
    float n = fbm3(vec3(p * 1.7, vSeed * 9.0 + vT * 0.8)) * 0.5 + 0.5;
    mask = 1.0 - smoothstep(0.25 + n * 0.35, 1.0, d);

  #elif SHAPE == 2      /* STREAK：中间实两头虚的条 */
    float across = 1.0 - smoothstep(0.0, 0.9, abs(p.x));
    float along = 1.0 - smoothstep(0.2, 1.0, abs(p.y));
    mask = across * along;

  #elif SHAPE == 3      /* SHARD：带尖角的碎片 */
    /* 三角形的三条边界。用角度而不是距离 —— 距离场做出来的是圆角，
       碎片必须有**尖角**，那是"它是碎的"的全部来源。 */
    float ang = atan(p.y, p.x) + vSeed * 6.2831;
    float poly = cos(floor(0.5 + ang / 2.094) * 2.094 - ang) * d;
    mask = 1.0 - smoothstep(0.42, 0.52, poly);

  #elif SHAPE == 4      /* RUNE：方形带缺口的符纹 */
    vec2 q = abs(p);
    float box = 1.0 - smoothstep(0.62, 0.72, max(q.x, q.y));
    float hole = smoothstep(0.28, 0.38, max(q.x, q.y));
    /* 缺口：按种子在四条边里挖掉一条，让每个符纹都不一样。
       全一样的话一片符文读成印刷品。 */
    float notch = step(0.55, abs(sin(vSeed * 31.0 + floor(atan(p.y, p.x) * 0.64))));
    mask = box * hole * mix(0.35, 1.0, notch);

  #else                 /* RING：细环 */
    mask = 1.0 - smoothstep(0.0, 0.16, abs(d - 0.72));
  #endif

    if (mask < 0.01) discard;

    // 淡入淡出。两端都要有，否则粒子会"啪"地出现或消失
    float fade = smoothstep(0.0, max(uFadeIn, 1e-4), vT)
               * (1.0 - smoothstep(1.0 - max(uFadeOut, 1e-4), 1.0, vT));

    gl_FragColor = vec4(vColor, mask * fade * uOpacity);
  }
`;

/**
 * 一套粒子。一种形状 + 一组物理参数 = 一套。
 *
 * 分成多套而不是一套通吃：火星要拉长、烟要变大、碎屑要自转，
 * 这些是**编译期的 define** 和不同的混合模式，塞进一套的话
 * 要么每个粒子多带一堆开关，要么着色器里全是分支。
 */
export class ParticleSet {
  /**
   * @param name      调试用名字
   * @param capacity  同时最多几个粒子
   * @param shape     Shape.*
   * @param additive  加法混合（发光物）还是正常混合（烟、碎屑）
   * @param stretch   是否沿速度拉长
   */
  constructor({
    name, capacity = 1200, shape = Shape.EMBER,
    additive = true, stretch = false,
  }) {
    this.name = name;
    this.capacity = capacity;
    this.cursor = 0;

    const geometry = new InstancedBufferGeometry();
    geometry.setAttribute("position", new BufferAttribute(new Float32Array([
      -0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0,
    ]), 3));
    geometry.setAttribute("uv", new BufferAttribute(new Float32Array([
      0, 0, 1, 0, 1, 1, 0, 1,
    ]), 2));
    geometry.setIndex(new BufferAttribute(new Uint16Array([0, 1, 2, 0, 2, 3]), 1));

    this.data = {};
    for (const [key, itemSize] of Object.entries(FLOATS)) {
      const array = new Float32Array(capacity * itemSize);
      const attribute = new InstancedBufferAttribute(array, itemSize).setUsage(DynamicDrawUsage);
      this.data[key] = array;
      geometry.setAttribute(`a${key[0].toUpperCase()}${key.slice(1)}`, attribute);
    }
    this.attributes = geometry.attributes;
    // 全部从"已死"开始
    this.data.life.fill(0);
    geometry.instanceCount = capacity;
    // 位置在顶点着色器里算，几何自己的包围球没有意义
    geometry.boundingSphere = new Sphere(new Vector3(), 1e4);

    const defines = { SHAPE: shape };
    if (stretch) defines.USE_STRETCH = "";

    this.material = new ShaderMaterial({
      defines,
      uniforms: {
        uTime: frame.uTime,
        uGravity: { value: new Vector3(0, -9.8, 0) },
        uDrag: { value: 1.2 },
        uTurbulence: { value: 0 },
        uSizeIn: { value: 0.12 },
        uSizeOut: { value: 0.45 },
        uEndSize: { value: 0.3 },
        uOpacity: { value: 1 },
        uFadeIn: { value: 0.06 },
        uFadeOut: { value: 0.4 },
      },
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      transparent: true,
      depthWrite: false,
      blending: additive ? AdditiveBlending : NormalBlending,
      side: DoubleSide,
    });

    this.mesh = new Mesh(geometry, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.name = `Particles:${name}`;
    this.mesh.visible = false;
    this.geometry = geometry;
    this._dirty = false;
    this._latestDeath = -Infinity;
  }

  get uniforms() {
    return this.material.uniforms;
  }

  /**
   * 发射一批粒子。
   *
   * ── 只写数据，不做模拟 ──
   * 这里唯一做的事是往环形缓冲里填几个数。粒子之后怎么飞、
   * 怎么变大变小、怎么淡出，全部由 GPU 按 age 求值。
   *
   * @param count 发几个
   * @param o.position 发射点
   * @param o.radius   在发射点周围多大范围内随机散布
   * @param o.direction 主方向（单位向量）
   * @param o.speed / o.speedVar
   * @param o.spread   张角，0 = 一束，1 = 半球，2 = 全向
   * @param o.size / o.sizeVar
   * @param o.life / o.lifeVar
   * @param o.spin     自转角速度
   * @param o.color    THREE.Color 或 hex
   * @param o.time     当前时刻（秒）
   */
  emit(count, o) {
    const n = Math.max(0, Math.round(count));
    if (!n) return;
    const d = this.data;
    const time = o.time ?? frame.uTime.value;
    const dir = o.direction ?? _vec.set(0, 1, 0);
    const color = o.color instanceof Color ? o.color : _color.set(o.color ?? 0xffffff);
    const spread = o.spread ?? 0.6;

    for (let i = 0; i < n; i += 1) {
      const s = this.cursor;
      this.cursor = (this.cursor + 1) % this.capacity;

      /* 出生点：在发射点周围一个球里随机。
         全部从同一个点出发的话，粒子会呈现出明显的放射星形 ——
         那是"从一个点喷出"，而爆炸是"从一团体积里出来"。 */
      const r = (o.radius ?? 0) * Math.cbrt(Math.random());
      const ct = 2 * Math.random() - 1;
      const st = Math.sqrt(Math.max(0, 1 - ct * ct));
      const ph = Math.random() * Math.PI * 2;
      d.start[s * 3] = o.position.x + st * Math.cos(ph) * r;
      d.start[s * 3 + 1] = o.position.y + ct * r;
      d.start[s * 3 + 2] = o.position.z + st * Math.sin(ph) * r;

      /* 速度方向：主方向 + 随机偏移。
         spread 直接当偏移量的幅度 —— 2.0 时随机项压过主方向，
         自然就变成全向发射，不需要为"全向"单开一条分支。 */
      const vx = dir.x + (Math.random() * 2 - 1) * spread;
      const vy = dir.y + (Math.random() * 2 - 1) * spread;
      const vz = dir.z + (Math.random() * 2 - 1) * spread;
      const len = Math.hypot(vx, vy, vz) || 1;
      const speed = (o.speed ?? 4) * (1 + (Math.random() * 2 - 1) * (o.speedVar ?? 0.4));
      d.velocity[s * 3] = (vx / len) * speed;
      d.velocity[s * 3 + 1] = (vy / len) * speed;
      d.velocity[s * 3 + 2] = (vz / len) * speed;

      d.color[s * 3] = color.r;
      d.color[s * 3 + 1] = color.g;
      d.color[s * 3 + 2] = color.b;

      d.spawn[s] = time;
      d.life[s] = Math.max(0.05, (o.life ?? 1) * (1 + (Math.random() * 2 - 1) * (o.lifeVar ?? 0.4)));
      d.size[s] = Math.max(0.005, (o.size ?? 0.2) * (1 + (Math.random() * 2 - 1) * (o.sizeVar ?? 0.5)));
      d.seed[s] = Math.random();
      d.spin[s] = (o.spin ?? 0) * (Math.random() * 2 - 1);
      this._latestDeath = Math.max(this._latestDeath, d.spawn[s] + d.life[s]);
    }
    this.mesh.visible = true;
    this._dirty = true;
  }

  /**
   * 把改动的数据推到 GPU。每帧调一次。
   *
   * ── 为什么不在 emit 里直接标记 ──
   * 一帧里可能发射十几次（四个技能各几套）。每次 emit 都设
   * needsUpdate 的话，three 会为同一个 buffer 重复上传。
   * 攒到帧末统一上传一次。
   */
  flush() {
    if (this._dirty) {
      for (const key of Object.keys(FLOATS)) this.attributes[`a${key[0].toUpperCase()}${key.slice(1)}`].needsUpdate = true;
      this._dirty = false;
    }
    // 死粒子已经由顶点着色器推出裁剪体；寿命全部结束后再把整个 mesh
    // 隐藏，连空 draw call 和实例顶点提交也一起省掉。
    if (this.mesh.visible && frame.uTime.value > this._latestDeath + 1e-4) {
      this.mesh.visible = false;
    }
  }

  /** 活着的粒子数。调试面板用。 */
  countLive(time) {
    const { spawn, life } = this.data;
    let live = 0;
    for (let i = 0; i < this.capacity; i += 1) {
      const age = time - spawn[i];
      if (age >= 0 && age <= life[i]) live += 1;
    }
    return live;
  }

  reset() {
    this.data.life.fill(0);
    this._latestDeath = -Infinity;
    this.mesh.visible = false;
    this._dirty = true;
  }

  dispose() {
    this.geometry.dispose();
    this.material.dispose();
  }
}

/**
 * 粒子系统的登记处。
 *
 * 技能通过 `get(name, options)` 拿一套 —— 同名的复用同一套。
 * 这一条很重要：崩山和卷都要"碎屑"，共用一套的话是**一次 draw call**，
 * 各建一套就是两次，而且容量各分一半、更容易被挤爆。
 */
export class ParticleEngine {
  constructor(scene) {
    this.scene = scene;
    this.sets = new Map();
  }

  get(name, options = {}) {
    let set = this.sets.get(name);
    if (!set) {
      set = new ParticleSet({ name, ...options });
      this.scene.add(set.mesh);
      this.sets.set(name, set);
    }
    return set;
  }

  flush() {
    for (const set of this.sets.values()) set.flush();
  }

  reset() {
    for (const set of this.sets.values()) set.reset();
  }

  countLive(time) {
    let n = 0;
    for (const set of this.sets.values()) n += set.countLive(time);
    return n;
  }

  dispose() {
    for (const set of this.sets.values()) {
      this.scene.remove(set.mesh);
      set.dispose();
    }
    this.sets.clear();
  }
}
