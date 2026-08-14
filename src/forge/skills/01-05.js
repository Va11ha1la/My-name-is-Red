/**
 * 技能 01–05：陨雨 / 贯 / 焚风 / 石林 / 荆锁
 *
 * 设计稿在 ../CATALOG.md，每个技能的"签名"和"它不是什么"写在那里。
 * 这个文件只写**怎么实现那份设计**，不重复设计理由。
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
import { seg, clamp01 } from "../ability.js";

const rand = (a, b) => a + Math.random() * (b - a);
const _v = new Vector3();
const _axis = new Vector3();
const _scaleV = new Vector3();



/* ══════════════════════════════════════════════════════════════════════
 * 04 石林 · Stone Grove —— 召唤 / 土
 *
 * 签名：**依次**顶起而不是同时。那个时间差是"这一招在推进"的读感来源。
 * ══════════════════════════════════════════════════════════════════════ */
export const stoneGrove = {
  id: "grove", label: "石林", duration: 2.2, palette: "bone",
  aim: { shape: "line", range: 20 },

  build(a) {
    /* 石柱：粗。细的读成骨刺，那是 14 的活。
       用 taper 几何但剖面改成"柱"—— 几乎等粗，顶端斜切。 */
    const pillarProfile = (t) => (t < 0.92 ? 0.85 + 0.15 * Math.sin(t * 6) : 0.85 * (1 - (t - 0.92) / 0.08));
    a.pillars = a.pool(
      [0, 1, 2].map((v) => withInstances(
        createTaperGeometry({ sides: 6, nodes: 14, seed: 11 + v * 7, profile: pillarProfile, jitter: 0.3 }), 4)),
      createSolidMaterial({ material: "stone", charged: 0.45, seed: 9 }),
      10,
      Array.from({ length: 10 }, (_, i) => ({
        // 沿瞄准方向排开，左右交错
        z: (i / 10) * 0.95 + 0.05,
        x: (i % 2 === 0 ? 1 : -1) * rand(0.4, 1.5),
        delay: i * 0.055,
        h: rand(1.6, 3.2),
        r: rand(0.35, 0.62),
        lean: rand(-0.16, 0.16),
      })));

    a.crack = createDiscMaterial("bone", { radius: 1.2, mode: 0 });
    a.cracks = [];
    for (let i = 0; i < 10; i += 1) a.cracks.push(a.glow(createDiscGeometry(32, 4), a.crack));

    a.dust = createSpriteMaterial("mist", { mode: 1, count: 26, reach: 3.6, size: 0.28, rise: 1.8, shape: 0 });
    a.glow(createSpriteGeometry(26), a.dust);
  },

  animate(a, t) {
    a.fill(a.pillars, (d, i) => {
      const up = seg(t, d.delay, d.delay + 0.30);
      if (up <= 0) return null;
      // 顶起：先冲后缓，末段轻微回落（撞到顶）
      const e = up < 0.8 ? Math.pow(up / 0.8, 0.55) * 1.06 : 1.06 - (up - 0.8) / 0.2 * 0.06;
      const h = d.h * e;
      /* 立起来：绕 **X 轴** -90°，把 +Z（几何的"上"）转到 +Y。
         scale 用 h —— 几何是单位长的，柱高全靠缩放给。 */
      _v.set(d.x, 0, d.z * a.length);
      const c = a.cracks[i];
      if (c) { c.position.set(d.x, 0.03, d.z * a.length); c.scale.setScalar(d.r * 3); }
      _axis.set(1, 0, d.lean * 2).normalize();
      return { pos: _v, scale: _scaleV.set(d.r, d.r, h), spin: -Math.PI / 2, axis: _axis };
    });
    a.crack.uniforms.u.value = seg(t, 0, 0.8);
    a.dust.uniforms.u.value = t;
  },
};

/* ══════════════════════════════════════════════════════════════════════
 * 05 荆锁 · Thorn Chain —— 缠绕 / 木
 *
 * 签名：刺**朝内** + **收紧**这个动作。缠而不收读成装饰。
 * ══════════════════════════════════════════════════════════════════════ */
export const thornChain = {
  id: "thorn", label: "荆锁", duration: 2.4, palette: "bone",
  aim: { shape: "zone", range: 20, radius: 2.2 },

  build(a) {
    // 藤：strand 的藤模式，uCurl 当收紧量
    a.vine = createStrandMaterial("bone", { mode: 3, count: 9, reach: 2.0, width: 0.13, curl: 0 });
    a.glow(createStrandGeometry(40, 9), a.vine);

    /* 倒刺：实体，**朝内**。这是签名，所以位置由藤的公式算出来
       再往圆心偏 —— 不是随便撒在藤附近。 */
    a.thorns = a.pool(
      [0, 1].map((v) => withInstances(
        createTaperGeometry({ sides: 4, nodes: 8, seed: 21 + v * 5,
          profile: (t) => (1 - t) * 0.55 + 0.03 }), 12)),
      createSolidMaterial({ material: "bone", charged: 0.35, seed: 13 }),
      22,
      Array.from({ length: 22 }, (_, i) => ({
        strand: i % 9,
        t: 0.15 + (i / 22) * 0.8,
        size: rand(0.16, 0.30),
        roll: rand(0, TAU),
      })));

    a.mark = createDiscMaterial("bone", { radius: 2.4, mode: 1 });
    a.glow(createDiscGeometry(64, 4), a.mark);
    a.snap = createRingMaterial("porcelain", { reach: 2.6, thickness: 0.4, grow: 0.4, lift: 0.9 });
    a.glow(createRingGeometry(96), a.snap);
  },

  animate(a, t) {
    /* 收紧：0.35 之后开始，到 0.7 收到最紧。
       用 pow 让它**越到后面越急** —— 匀速收读不出"勒紧"。 */
    const grip = Math.pow(seg(t, 0.35, 0.72), 1.5);
    a.vine.uniforms.uCurl.value = grip;
    a.vine.uniforms.uIntensity.value = 1 + grip * 0.8;

    const REACH = 2.0;
    a.fill(a.thorns, (d) => {
      const grown = seg(t, 0.1 + d.t * 0.25, 0.5 + d.t * 0.25);
      if (grown <= 0) return null;
      // 和藤的公式一致：藤在哪，刺就在哪
      const r = REACH * (1 - grip * 0.72) * (1 - d.t * 0.55);
      const ang = (d.strand / 9) * TAU + hash11(d.strand * 7.31) * 0.5 + d.t * 5.5;
      _v.set(Math.cos(ang) * r, d.t * REACH * 1.15, Math.sin(ang) * r);
      // 朝内：绕 Y 转到指向圆心
      return { pos: _v, scale: d.size * grown, spin: ang + Math.PI / 2,
               axis: _v.clone().set(0, 1, 0) };
    });

    a.mark.uniforms.u.value = seg(t, 0, 0.4);
    a.snap.uniforms.u.value = seg(t, 0.68, 0.95);   // 收到极致那一下的闪光
  },
};

export const BATCH_1 = [stoneGrove, thornChain];
