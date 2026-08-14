/**
 * 技能 11–15：霜暴 / 光矛 / 潮啸 / 骨牙 / 水牢
 * 设计稿在 ../CATALOG.md。
 */

import { Vector3, IcosahedronGeometry } from "three";
import {
  createShardGeometry, createTaperGeometry, createRingGeometry,
  createStrandGeometry, createDiscGeometry, createTubeGeometry,
  createSpriteGeometry, withInstances, hash11, TAU,
} from "../kit.js";
import {
  createRingMaterial, createStrandMaterial, createDiscMaterial,
  createTubeMaterial, createSpriteMaterial, createShellMaterial,
} from "../glow.js";
import { createSolidMaterial, setCharge } from "../solid.js";
import { seg } from "../ability.js";

const rand = (a, b) => a + Math.random() * (b - a);
const _v = new Vector3();
const _axis = new Vector3();


/* ══════════════════════════════════════════════════════════════════════
 * 12 光矛 · Lumen Spear —— 直线 / 光
 *
 * 签名：**瞬发 + 贯穿**。它没有飞行过程 —— 出现时就已经打到底了。
 * 和贯的区别：贯是实体（有重量、会插在地上），光矛是纯光（不投影、不留痕）。
 * ══════════════════════════════════════════════════════════════════════ */
export const lumenSpear = {
  id: "lumen", label: "光矛", duration: 0.8, palette: "arc",
  aim: { shape: "line", range: 20 },

  build(a) {
    // 主光柱：等粗，两端略收。**不能有折角** —— 会拐的光束就成了闪电
    a.beam = createTubeMaterial("arc", { mode: 0, length: 1, radius: 0.32 });
    a.beamMesh = a.glow(createTubeGeometry(64, 18), a.beam, { y: 1.2 });
    // 外层辉光：更粗更淡
    a.halo = createTubeMaterial("arc", { mode: 0, length: 1, radius: 0.9 });
    a.halo.uniforms.uIntensity.value = 0.35;
    a.haloMesh = a.glow(createTubeGeometry(40, 14), a.halo, { y: 1.2 });

    /* 被吸入的光丝：沿光柱**向内**收。用焰舌模式但很细很短，
       密集排在光柱周围。 */
    a.threads = createStrandMaterial("arc", { mode: 1, count: 22, reach: 1.4, width: 0.05, curl: 0.7 });
    a.threadMesh = a.glow(createStrandGeometry(14, 22), a.threads, { y: 1.2 });

    a.muzzle = createRingMaterial("arc", { reach: 2.2, thickness: 0.45, grow: 0.4, lift: 1.2 });
    a.glow(createRingGeometry(96), a.muzzle);
    a.end = createShellMaterial("arc", { radius: 1.3, displace: 0.25, rim: 1.5 });
    a.endMesh = a.glow(new IcosahedronGeometry(1, 4), a.end);
  },

  spawn(a) {
    a.beam.uniforms.uLength.value = a.length;
    a.halo.uniforms.uLength.value = a.length;
  },

  animate(a, t) {
    /* 瞬发：0.12 之内拉满，之后是余辉。
       给"飞行"过程的话就变成贯了。 */
    const on = seg(t, 0, 0.10);
    const decay = 1 - seg(t, 0.28, 1);
    a.beam.uniforms.uIntensity.value = 2.2 * on * decay;
    a.halo.uniforms.uIntensity.value = 0.5 * on * decay;
    a.threads.uniforms.uIntensity.value = 1.2 * on * decay;
    a.threadMesh.position.z = a.length * 0.45;
    a.muzzle.uniforms.u.value = seg(t, 0, 0.35);
    a.endMesh.position.set(0, 1.2, a.length);
    a.end.uniforms.u.value = seg(t, 0.05, 0.75);
    a.endMesh.visible = t > 0.05;
  },

  focus(a) { return a.length; },   // 瞬间打到底
};

/* ══════════════════════════════════════════════════════════════════════
 * 13 潮啸 · Tide Roar —— 扇形 / 水
 *
 * 签名：浪头的**卷曲**。直着推出去的水读成墙，卷起来才是浪。
 * 和焚风的区别：焚风向上飘（热气上升），潮啸向下砸（水有重量）。
 * ══════════════════════════════════════════════════════════════════════ */
export const tideRoar = {
  id: "tide", label: "潮啸", duration: 2.0, palette: "water",
  aim: { shape: "line", range: 20 },

  build(a) {
    /* 浪体：用 strand 的螺旋模式做**卷曲**的浪头 ——
       螺旋在竖直面上就是卷浪。这是签名。 */
    a.crest = createStrandMaterial("water", { mode: 2, count: 20, reach: 2.6, width: 0.5, curl: 0.5 });
    a.crestMesh = a.glow(createStrandGeometry(36, 20), a.crest, { y: 0.6 });
    a.crestMesh.rotation.x = -Math.PI / 2;   // 螺旋立起来 = 卷浪

    // 浪墙本体：一层半透壳
    a.body = createShellMaterial("water", { radius: 1, displace: 0.3, rim: 0.9 });
    a.bodyMesh = a.glow(new IcosahedronGeometry(1, 4), a.body, { y: 1.0 });

    // 白沫：浪头顶端碎成的点
    a.foam = createSpriteMaterial("water", { mode: 1, count: 50, reach: 3.0, size: 0.16, rise: 2.0, shape: 1 });
    a.glow(createSpriteGeometry(50), a.foam, { y: 1.2 });
    // 水滴：**向下落** —— 水有重量，这是和焚风最直接的区别
    a.drops = createSpriteMaterial("water", { mode: 2, count: 40, reach: 3.6, size: 0.09, rise: 2.8, shape: 2 });
    a.glow(createSpriteGeometry(40), a.drops);

    a.wet = createDiscMaterial("water", { radius: 4.0, mode: 0 });
    a.glow(createDiscGeometry(96, 12), a.wet);
  },

  animate(a, t) {
    /* 推出去然后**塌下来** —— 水有重量。
       0→0.55 推进，0.55→1 塌落。 */
    const push = seg(t, 0, 0.55);
    const fall = seg(t, 0.55, 1);
    const z = push * a.length * 0.52;

    a.crestMesh.position.set(0, 0.6 + (1 - fall) * 0.9, z);
    a.crest.uniforms.u.value = push;
    a.crest.uniforms.uIntensity.value = 1.4 * (1 - fall * 0.7);

    a.bodyMesh.position.set(0, 1.0 - fall * 0.55, z * 0.75);
    a.bodyMesh.scale.set(2.6, 1.4 * (1 - fall * 0.6), 1.6);
    a.body.uniforms.uIntensity.value = 1.1 * (1 - fall * 0.8);

    a.foam.uniforms.u.value = t;
    a.drops.uniforms.u.value = seg(t, 0.35, 1);
    a.wet.uniforms.u.value = seg(t, 0.4, 1);
  },

  focus(a, t) { return seg(t, 0, 0.55) * a.length * 0.52; },
};

/* ══════════════════════════════════════════════════════════════════════
 * 14 骨牙 · Bone Fangs —— 召唤 / 骨
 *
 * 签名：**成对合拢**。单排刺读成陷阱，两排合拢才是"咬"。
 * 和石林的区别：石林是粗柱（阻挡感），骨牙是细而尖且有弧度（穿刺感）。
 * ══════════════════════════════════════════════════════════════════════ */
export const boneFangs = {
  id: "fang", label: "骨牙", duration: 1.6, palette: "bone",
  aim: { shape: "zone", range: 20, radius: 2.6 },

  build(a) {
    /* 牙：细、尖、有弧度。直的读成栅栏。
       弧度靠 profile 里的偏移做不出来（那是半径），所以在摆放时给倾角。 */
    const fangProfile = (t) => Math.pow(1 - t, 1.4) * 0.5 + 0.02;
    a.fangs = a.pool(
      [0, 1].map((v) => withInstances(
        createTaperGeometry({ sides: 4, nodes: 12, seed: 51 + v * 6, profile: fangProfile, jitter: 0.22 }), 9)),
      createSolidMaterial({ material: "bone", charged: 0.28, seed: 23 }),
      18,
      Array.from({ length: 18 }, (_, i) => {
        const side = i < 9 ? -1 : 1;          // 成对：左右各九颗
        const k = i % 9;
        return {
          side,
          x: side * 1.5,
          z: (k / 8 - 0.5) * 3.4,
          h: rand(1.1, 1.9),
          delay: k * 0.03,
          lean: side * rand(0.5, 0.8),        // 朝内倾 —— "咬"的方向
        };
      }));

    a.split = createDiscMaterial("bone", { radius: 2.8, mode: 0 });
    a.glow(createDiscGeometry(96, 10), a.split);
    a.chips = createSpriteMaterial("bone", { mode: 1, count: 34, reach: 2.6, size: 0.12, rise: 1.8, shape: 1 });
    a.glow(createSpriteGeometry(34), a.chips);
    a.snap = createRingMaterial("porcelain", { reach: 2.2, thickness: 0.5, grow: 0.5, lift: 0.5 });
    a.glow(createRingGeometry(96), a.snap);
  },

  animate(a, t) {
    const rise = seg(t, 0, 0.42);
    /* 合拢：0.42→0.62。这一下是签名，所以用 pow 让它**很急** ——
       慢慢合拢读成花开。 */
    const bite = Math.pow(seg(t, 0.42, 0.62), 0.5);

    a.fill(a.fangs, (d) => {
      const up = seg(rise, d.delay, d.delay + 0.5);
      if (up <= 0) return null;
      const h = d.h * Math.pow(up, 0.6);
      // 合拢时两排向中间挤
      const x = d.x * (1 - bite * 0.72);
      /* ── 立起来：绕 **X 轴** 转 -90° ──
       * 几何沿 +Z 从底(0)到尖(1)，要让尖朝上(+Y)就得绕 X 转。
       * 我第一版写的是绕 Z 转，那是把 +Z 转到 ±X —— 牙**躺在地上**
       * 摊成一片，实拍里像一堆倒下的三角旗。
       * 朝内倾用 lean 叠在同一次旋转上，方向由 side 决定。 */
      _v.set(x, h * 0.5, d.z);
      _axis.set(1, 0, d.side * 0.55).normalize();
      return { pos: _v, scale: h, spin: -Math.PI / 2 + d.lean * (1 - bite * 0.4),
               axis: _axis };
    });

    a.split.uniforms.u.value = seg(t, 0, 0.7);
    a.chips.uniforms.u.value = t;
    a.snap.uniforms.u.value = seg(t, 0.42, 0.8);
  },
};

/* ══════════════════════════════════════════════════════════════════════
 * 15 水牢 · Water Prison —— 缠绕 / 水
 *
 * 签名：壳内的**环流**。静止的水球读成玻璃球，流起来才是活的。
 * 和荆锁的区别：荆锁是多条独立的线收紧，水牢是一个整体的壳包住。
 * ══════════════════════════════════════════════════════════════════════ */
export const waterPrison = {
  id: "prison", label: "水牢", duration: 3.0, palette: "water",
  aim: { shape: "zone", range: 20, radius: 1.6 },

  build(a) {
    // 水壳：半透 —— 看不见里面的人就不知道困住了谁
    a.shell = createShellMaterial("water", { radius: 1.5, displace: 0.16, rim: 1.6 });
    a.shellMesh = a.glow(new IcosahedronGeometry(1, 4), a.shell, { y: 1.5 });

    /* 内部环流：螺旋模式，半径固定在壳内。
       这是签名 —— 没有它就是个玻璃球。 */
    a.flow = createStrandMaterial("water", { mode: 2, count: 16, reach: 1.35, width: 0.09, curl: 0.4 });
    a.flowMesh = a.glow(createStrandGeometry(40, 16), a.flow, { y: 1.5 });

    // 气泡：被困在里面
    a.bubbles = createSpriteMaterial("water", { mode: 1, count: 26, reach: 1.2, size: 0.09, rise: 2.4, shape: 0 });
    a.glow(createSpriteGeometry(26), a.bubbles, { y: 0.7 });

    // 表面涟漪：一圈圈水平环
    a.rings = [];
    for (let i = 0; i < 3; i += 1) {
      const m = createRingMaterial("water", { reach: 1.5, thickness: 0.16, wobble: 0.06, grow: 1, lift: 0, lines: 0 });
      a.rings.push(a.glow(createRingGeometry(64), m, { y: 0.7 + i * 0.75 }));
    }

    a.pool = createDiscMaterial("water", { radius: 2.2, mode: 0 });
    a.glow(createDiscGeometry(64, 8), a.pool);
  },

  animate(a, t) {
    const on = seg(t, 0, 0.16) * (1 - seg(t, 0.8, 1));
    a.shell.uniforms.uIntensity.value = 1.2 * on;
    a.shellMesh.scale.setScalar(0.85 + 0.15 * on + Math.sin(t * 5) * 0.03);

    /* 环流：u 一直推进，靠取模循环 —— 环流不该停。
       停下来的水牢读成"结束了"，但它还在困着人。 */
    a.flow.uniforms.u.value = (t * 1.8) % 1;
    a.flow.uniforms.uIntensity.value = 1.3 * on;

    a.bubbles.uniforms.u.value = t;
    a.rings.forEach((r, i) => {
      const s = 0.75 + Math.sin(t * 3 + i * 2.1) * 0.18;
      r.scale.setScalar(s);
      r.material.uniforms.uIntensity.value = 0.9 * on;
    });
    a.pool.uniforms.u.value = seg(t, 0, 0.9);
  },
};

export const BATCH_3 = [lumenSpear, tideRoar, boneFangs, waterPrison];
