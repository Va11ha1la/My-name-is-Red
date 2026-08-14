/**
 * 技能：疫种 / 引力井 / 星落
 * 设计稿在 ../CATALOG.md。
 */

import { Vector3, IcosahedronGeometry } from "three";
import {
  createShardGeometry, createRingGeometry, createStrandGeometry,
  createDiscGeometry, createTubeGeometry, createSpriteGeometry,
  withInstances, TAU,
} from "../kit.js";
import {
  createRingMaterial, createStrandMaterial, createDiscMaterial,
  createTubeMaterial, createSpriteMaterial, createShellMaterial,
} from "../glow.js";
import { createSolidMaterial } from "../solid.js";
import { seg } from "../ability.js";

const rand = (a, b) => a + Math.random() * (b - a);
const _v = new Vector3();

/* ══════════════════════════════════════════════════════════════════════
 * 疫种 · Blight Seed —— 链式 / 蚀
 *
 * 签名：蔓延是**沿地面爬**的，看得见路径。瞬间跳过去读成电。
 * 和电弧的区别：电弧瞬间跳完，疫种慢到能看清它在爬。
 * ══════════════════════════════════════════════════════════════════════ */
export const blightSeed = {
  id: "blight", label: "疫种", duration: 3.6, palette: "ash",
  aim: { shape: "line", range: 20 },
  HOPS: 4,

  build(a) {
    // 种子：剪影层
    a.seedMat = createSolidMaterial({ material: "char", charged: 0.6, seed: 29 });
    a.seed = a.solid(withInstances(
      createShardGeometry({ seed: 61, cuts: 9, cutDepth: 0.35 }), 1), a.seedMat);

    /* 根须：运动层。**贴地**爬行，每段之间有明显的时间差 ——
       那就是"看得见它在爬"。 */
    a.roots = [];
    for (let i = 0; i < blightSeed.HOPS; i += 1) {
      const m = createStrandMaterial("ash", {
        mode: 0, count: 5, width: 0.09, jitter: 0.55, spread: 0.7, sag: -0.05,
      });
      a.glow(createStrandGeometry(32, 5), m);
      a.roots.push(m);
    }

    // 腐蚀痕：残留层
    a.rotMat = createDiscMaterial("ash", { radius: 1.6, mode: 2, fill: 0.85 });
    a.rots = [];
    for (let i = 0; i <= blightSeed.HOPS; i += 1) {
      a.rots.push(a.glow(createDiscGeometry(48, 8), a.rotMat));
    }

    // 孢子保留烟状轮廓，但不再用红色加法圆点；腐蚀色留给根须和地痕。
    a.spores = createSpriteMaterial("mist", { mode: 1, count: 44, reach: 4.0, size: 0.13, rise: 2.2, shape: 0 });
    a.glow(createSpriteGeometry(44), a.spores);
    // 终点反馈改为贴地扩散环；球壳会在 NPR 下读成一颗突兀的红球。
    a.burst = createRingMaterial("ash", { reach: 1.5, thickness: 0.34, grow: 1, lift: 0.08 });
    a.burstMesh = a.glow(createRingGeometry(72), a.burst);
  },

  spawn(a) {
    a.path = [new Vector3(0, 0.12, 0)];
    let ang = 0;
    for (let i = 0; i < blightSeed.HOPS; i += 1) {
      ang += rand(-1.1, 1.1);
      const step = a.length / blightSeed.HOPS;
      const p = a.path[i];
      a.path.push(new Vector3(
        p.x + Math.sin(ang) * step * 0.6, 0.12,
        p.z + step * (0.7 + Math.cos(ang) * 0.3)));
    }
  },

  animate(a, t) {
    // 种子飞出去落在第一点
    const drop = seg(t, 0, 0.16);
    a.seed.visible = drop < 1;
    _v.set(a.path[1].x * drop, 1.4 * (1 - drop) + 0.2, a.path[1].z * drop);
    a.place(a.seed, _v, 0.3);

    /* 蔓延：**慢**。每段占一小截生命，段间还留空档。
       快了就变成电弧了。 */
    for (let i = 0; i < blightSeed.HOPS; i += 1) {
      const start = 0.18 + i * 0.19;
      const grow = seg(t, start, start + 0.17);
      const m = a.roots[i];
      m.uniforms.uFrom.value.copy(a.path[i]);
      // 根须**边爬边长**：终点随进度推进，不是一下画完
      _v.copy(a.path[i]).lerp(a.path[i + 1], grow);
      m.uniforms.uTo.value.copy(_v);
      m.uniforms.uIntensity.value = grow > 0 ? 1.2 : 0;

      const rot = a.rots[i + 1];
      rot.position.copy(a.path[i + 1]);
      rot.position.y = 0.02;
      rot.visible = grow > 0.6;
    }
    a.rots[0].position.copy(a.path[0]);
    a.rots[0].position.y = 0.02;
    a.rotMat.uniforms.u.value = seg(t, 0.16, 1);

    a.spores.uniforms.u.value = t;
    a.burstMesh.position.copy(a.path[blightSeed.HOPS]);
    a.burst.uniforms.u.value = seg(t, 0.9, 1);
    a.burstMesh.visible = t > 0.9;
  },

  focus(a, t) { return Math.min(1, seg(t, 0.18, 0.95)) * a.length; },
};

/* ══════════════════════════════════════════════════════════════════════
 * 引力井 · Gravity Well —— 领域 / 空
 *
 * 签名：**切向螺旋**。直着往里掉读成"落下"，螺旋着绞才读成"被吸"。
 * 和雷池的区别：雷池排斥，引力井吸引。
 * ══════════════════════════════════════════════════════════════════════ */
export const gravityWell = {
  id: "well", label: "引力井", duration: 2.6, palette: "arc",
  aim: { shape: "zone", range: 20, radius: 3.4 },
  REACH: 3.4,
  SUCK: 0.62,

  build(a) {
    // 螺旋流线：签名，运动层
    a.spiral = createStrandMaterial("arc", { mode: 2, count: 26, reach: gravityWell.REACH, width: 0.10, curl: 0.4 });
    a.glow(createStrandGeometry(56, 26), a.spiral, { y: 0.1 });

    /* 中心：一个**亮环**围着暗心。纯亮点读成灯泡，
       有环才有"洞"的感觉。 */
    a.eye = createRingMaterial("arc", { reach: 0.55, thickness: 0.14, wobble: 0.04, grow: 1, lift: 0, lines: 0 });
    a.eyeMesh = a.glow(createRingGeometry(96), a.eye, { y: 1.1 });

    /* 被吸的碎屑：实体。**自转**是"绞"和"吸"的区别 ——
       发光流线表达不了这一条，因为它没有朝向。 */
    a.debris = a.pool(
      [0, 1, 2].map((v) => withInstances(
        createShardGeometry({ seed: 71 + v * 8, cuts: 9, cutDepth: 0.34 }), 8)),
      createSolidMaterial({ material: "stone", charged: 0.30, seed: 31 }),
      24,
      Array.from({ length: 24 }, (_, i) => ({
        a0: (i / 24) * TAU + rand(0, 0.4),
        r0: rand(0.55, 1.0),
        h: rand(0.25, 1.4),
        size: rand(0.12, 0.30),
        spin: rand(-11, 11),
        tilt: rand(0, Math.PI),
      })));

    a.collapse = createRingMaterial("arc", { reach: gravityWell.REACH * 1.3, thickness: 0.9, grow: 0.45, lift: 0.1 });
    a.glow(createRingGeometry(128), a.collapse);
    a.mote = createSpriteMaterial("arc", { mode: 2, count: 40, reach: gravityWell.REACH, size: 0.08, rise: 2.6, shape: 1 });
    a.glow(createSpriteGeometry(40), a.mote);
  },

  animate(a, t) {
    const S = gravityWell.SUCK;
    const suck = Math.pow(seg(t, 0, S), 0.7);
    const blow = seg(t, S, 1);

    a.spiral.uniforms.u.value = suck;
    a.spiral.uniforms.uIntensity.value = 1.2 + suck * 0.9;
    a.eyeMesh.scale.setScalar(0.4 + suck * 0.8 + blow * 2.5);
    a.eye.uniforms.uIntensity.value = 1.4 + suck * 2.2 - blow * 1.0;

    a.fill(a.debris, (d) => {
      const R = gravityWell.REACH;
      let r = R * d.r0 * (1 - 0.9 * suck);
      r += blow * R * 1.6;
      // 越靠中心转得越快 —— 角动量守恒的直觉，"绞"的手感来源
      const swirl = suck * (2.8 + 2.0 * (1 - r / Math.max(R * d.r0, 1e-3)));
      const ang = d.a0 + swirl * 1.5;
      _v.set(Math.cos(ang) * r, d.h * (1 - blow * 0.5) + d.size, Math.sin(ang) * r);
      return { pos: _v, scale: d.size * (1 - blow * 0.4), spin: t * d.spin * 6,
               axis: _v.clone().set(Math.cos(d.tilt), 0.65, Math.sin(d.tilt)) };
    });

    a.collapse.uniforms.u.value = blow;
    a.mote.uniforms.u.value = suck;
  },
};

/* ══════════════════════════════════════════════════════════════════════
 * 星落 · Star Fall —— 蓄力 / 光
 *
 * 签名：蓄力阶段的**光柱** —— 从天上那点垂下来一道细光标记落点。
 * 它必须**垂直**，那是"天罚"的姿态。
 * ══════════════════════════════════════════════════════════════════════ */
export const starFall = {
  id: "star", label: "星落", duration: 3.2, palette: "arc",
  aim: { shape: "zone", range: 20, radius: 3.2 },
  CHARGE: 0.62,

  build(a) {
    // 天上的亮点：照明层
    a.spark = createShellMaterial("arc", { radius: 1, displace: 0.2, rim: 1.6 });
    a.sparkMesh = a.glow(new IcosahedronGeometry(1, 4), a.spark);

    /* 垂落标记光柱：签名。**很细** —— 粗了就成了光矛。
       它的作用是标记落点，不是伤害。 */
    a.mark = createTubeMaterial("arc", { mode: 0, length: 14, radius: 0.10 });
    a.markMesh = a.glow(createTubeGeometry(24, 10), a.mark);
    a.markMesh.rotation.x = Math.PI / 2;   // 立起来

    a.warn = createDiscMaterial("arc", { radius: 3.2, mode: 1 });
    a.glow(createDiscGeometry(64, 6), a.warn);

    // 下落的星体：剪影层
    a.starMat = createSolidMaterial({ material: "iron", charged: 1.0, seed: 37 });
    a.star = a.solid(withInstances(
      createShardGeometry({ seed: 83, cuts: 12, cutDepth: 0.22, lumpiness: 0.18 }), 1), a.starMat);
    a.tail = createStrandMaterial("arc", { mode: 1, count: 18, reach: 2.2, width: 0.2, curl: 0.3 });
    a.tailMesh = a.glow(createStrandGeometry(18, 18), a.tail);

    /* 落地光柱环：一圈**竖直**的光柱。
       这是"天罚落下"的余韵，也是和普通爆炸的区别。 */
    a.pillars = [];
    for (let i = 0; i < 12; i += 1) {
      const m = createTubeMaterial("arc", { mode: 0, length: 3.5, radius: 0.16 });
      const mesh = a.glow(createTubeGeometry(12, 8), m);
      mesh.rotation.x = -Math.PI / 2;
      const ang = (i / 12) * TAU;
      mesh.position.set(Math.cos(ang) * 2.6, 0, Math.sin(ang) * 2.6);
      a.pillars.push({ m, mesh });
    }

    a.blast = createRingMaterial("arc", { reach: 4.6, thickness: 1.2, grow: 0.42, lift: 0.1 });
    a.glow(createRingGeometry(128), a.blast);
    a.scorch = createDiscMaterial("arc", { radius: 3.6, mode: 0 });
    a.glow(createDiscGeometry(96, 12), a.scorch);
  },

  animate(a, t) {
    const C = starFall.CHARGE;
    const charge = seg(t, 0, C);
    const fall = seg(t, C, C + 0.16);
    const after = seg(t, C + 0.13, 1);

    // 蓄力：天上的点越来越亮越来越大
    a.sparkMesh.visible = fall < 1;
    a.sparkMesh.position.set(0, 14, 0);
    a.sparkMesh.scale.setScalar(0.3 + charge * 1.1);
    a.spark.uniforms.uIntensity.value = 0.8 + charge * 2.4;

    a.markMesh.position.set(0, 7, 0);
    a.mark.uniforms.uIntensity.value = charge * 1.3 * (1 - fall);
    a.warn.uniforms.u.value = charge * 0.9;

    // 垂直砸下
    a.star.visible = fall > 0 && fall < 1;
    _v.set(0, 14 * (1 - fall) + 0.4, 0);
    a.place(a.star, _v, 0.55);
    a.tailMesh.position.copy(_v);
    a.tailMesh.visible = fall > 0 && fall < 1;

    // 落地
    a.pillars.forEach(({ m, mesh }, i) => {
      const up = seg(after, i * 0.012, 0.35 + i * 0.012);
      mesh.scale.set(1, 1, up);
      m.uniforms.uIntensity.value = 1.8 * up * (1 - seg(after, 0.4, 1));
    });
    a.blast.uniforms.u.value = after;
    a.scorch.uniforms.u.value = after;
  },
};

export const BATCH_4 = [blightSeed, gravityWell, starFall];
