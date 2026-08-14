/**
 * 非球体几何 —— 替换掉滥用的球壳。
 *
 * ══════════════════════════════════════════════════════════════════════
 * 为什么写这个文件
 * ════════════��═════════════════════════════════════════════════════════
 * 上一版 20 个技能里用了 **16 个** `IcosahedronGeometry` 当爆裂球、
 * 护罩、水牢、命中闪光。球是最省事的"这里有个东西"的表达，
 * 但它也是**剪影最没有信息量**的形状：从任何角度看都一样，
 * 所以十几个技能的高潮帧全长得像。
 *
 * 球不是不能用 —— 爆裂球、水牢确实该是球。问题是**只有**球。
 * 这个文件补上其它拓扑，让剪影能承担辨识度。
 *
 * ══════════════════════════════════════════════════════════════════════
 * 判断该用哪个拓扑：看它**怎么朝向镜头**
 * ══════════════════════════════════════════════════════════════════════
 *   只有一个方向（光柱、矛）      → 管：绕着看侧影要正确地鼓
 *   向各方向发散（焰舌、电弧）    → ribbon + billboard：总有部分正对镜头
 *   绕一个轴（涡、环、锁链）      → 环面/螺旋：轴向是它的全部信息
 *   贴在一个面上（鳞、羽、花瓣）  → 片列：厚度接近 0，靠排布成形
 *   从一点长出（晶簇、刺球）      → 放射簇：每根有自己的朝向
 */

import {
  BufferGeometry, Float32BufferAttribute, Sphere, Vector3,
} from "three";
import { hash11, TAU } from "./kit.js";

const HUGE = () => new Sphere(new Vector3(), 1e4);

/** 建一个非索引几何（per-face 法线，棱面锐利）。 */
function build(positions) {
  const g = new BufferGeometry();
  g.setAttribute("position", new Float32BufferAttribute(positions, 3));
  g.computeVertexNormals();
  g.computeBoundingSphere();
  return g;
}

/* ══════════════════════════════════════════════════════════════════════
 * 1. 环面 —— 光环、锁环、涡环、冲击圈的**实体**版
 *
 * 和 `createRingGeometry`（参数空间的贴地环带）不同：那个是平的发光片，
 * 这个是**有截面的实体**，会接光投影、能从侧面看出厚度。
 *
 * @param twist 截面绕主轴的扭转圈数。>0 时得到麻花环 —— 锁链和绳索
 *              靠这个和普通圆环区分开。
 * ══════════════════════════════════════════════════════════════════════ */
export function createTorusGeometry({
  major = 32, minor = 8, tube = 0.22, twist = 0, seed = 1, lumps = 0,
} = {}) {
  const M = Math.max(6, Math.round(major));
  const N = Math.max(3, Math.round(minor));
  const pos = [];

  const point = (i, j) => {
    const u = (i / M) * TAU;
    const v = (j / N) * TAU + twist * u;
    // 主环半径的起伏：0 时是完美圆环，>0 时像一条被握过的绳
    const R = 1 + (lumps ? Math.sin(u * 3 + seed) * lumps * 0.5
                        + Math.sin(u * 7 + seed * 2.3) * lumps * 0.3 : 0);
    const r = tube * (1 + (lumps ? Math.sin(u * 5 + seed * 1.7) * lumps * 0.4 : 0));
    const cx = Math.cos(u) * R, cz = Math.sin(u) * R;
    return [
      cx + Math.cos(u) * Math.cos(v) * r,
      Math.sin(v) * r,
      cz + Math.sin(u) * Math.cos(v) * r,
    ];
  };

  for (let i = 0; i < M; i += 1) {
    for (let j = 0; j < N; j += 1) {
      const a = point(i, j), b = point(i + 1, j);
      const c = point(i + 1, j + 1), d = point(i, j + 1);
      pos.push(...a, ...b, ...c, ...a, ...c, ...d);
    }
  }
  return build(pos);
}

/* ══════════════════════════════════════════════════════════════════════
 * 2. 螺旋管 —— 钻头、龙卷、绞索、蛇形
 *
 * 沿一条螺旋线扫掠的管。和"螺旋流线"（发光 ribbon）的区别是
 * 它是**实体**，有粗细、会遮挡、能投影。
 *
 * @param turns 绕几圈　@param taper 末端收细的程度
 * ══════════════════════════════════════════════════════════════════════ */
export function createHelixGeometry({
  turns = 3, steps = 96, sides = 6, radius = 0.5, tube = 0.12,
  height = 2, taper = 0.75, seed = 1,
} = {}) {
  const S = Math.max(8, Math.round(steps));
  const N = Math.max(3, Math.round(sides));
  const pos = [];

  /* 螺旋线上的一点。半径**随高度收缩** —— 等半径的螺旋读成弹簧，
     收缩的才读成钻头或龙卷。 */
  const spine = (t) => {
    const a = t * turns * TAU;
    const r = radius * (1 - t * taper);
    return new Vector3(Math.cos(a) * r, t * height, Math.sin(a) * r);
  };

  const ring = (t) => {
    const p = spine(t);
    const p2 = spine(Math.min(1, t + 0.01));
    const tan = p2.clone().sub(p).normalize();
    // 任取一个不与切线平行的向量做参考
    const ref = Math.abs(tan.y) > 0.9 ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0);
    const n1 = new Vector3().crossVectors(tan, ref).normalize();
    const n2 = new Vector3().crossVectors(tan, n1);
    const rr = tube * (1 - t * taper * 0.8) * (1 + (hash11(seed + t * 13) - 0.5) * 0.25);
    const out = [];
    for (let j = 0; j < N; j += 1) {
      const a = (j / N) * TAU;
      out.push([
        p.x + (n1.x * Math.cos(a) + n2.x * Math.sin(a)) * rr,
        p.y + (n1.y * Math.cos(a) + n2.y * Math.sin(a)) * rr,
        p.z + (n1.z * Math.cos(a) + n2.z * Math.sin(a)) * rr,
      ]);
    }
    return out;
  };

  let prev = ring(0);
  for (let i = 1; i <= S; i += 1) {
    const cur = ring(i / S);
    for (let j = 0; j < N; j += 1) {
      const k = (j + 1) % N;
      pos.push(...prev[j], ...prev[k], ...cur[j]);
      pos.push(...prev[k], ...cur[k], ...cur[j]);
    }
    prev = cur;
  }
  return build(pos);
}

/* ══════════════════════════════════════════════════════════════════════
 * 3. 晶簇 —— 从一点长出的一丛尖锥
 *
 * 上游冰晶是**一根**，靠 InstancedMesh 摆成一片。
 * 这个是把一丛焊成**一个**几何：适合"从地上长出一簇"这种整体，
 * 因为每根的相对位置是设计好的，不是随机撒的。
 * ══════════════════════════════════════════════════════════════════════ */
export function createClusterGeometry({
  spikes = 7, sides = 5, seed = 1, spread = 0.55, minLen = 0.45,
} = {}) {
  const K = Math.max(2, Math.round(spikes));
  const N = Math.max(3, Math.round(sides));
  const pos = [];

  for (let s = 0; s < K; s += 1) {
    /* 方向：黄金角铺开，但**压向上方** —— 晶簇是从地面长的，
       朝下的尖看不见还占面数。 */
    const theta = s * 2.39996 + seed;
    const phi = Math.acos(1 - (s + 0.5) / K * spread);
    const dir = new Vector3(
      Math.sin(phi) * Math.cos(theta),
      Math.cos(phi) * 0.85 + 0.15,
      Math.sin(phi) * Math.sin(theta)).normalize();

    const len = minLen + hash11(seed * 3.1 + s * 7.7) * (1 - minLen);
    const base = dir.clone().multiplyScalar(0.12);
    const tip = dir.clone().multiplyScalar(len);
    const rad = 0.06 + hash11(seed * 5.3 + s * 2.1) * 0.07;

    const ref = Math.abs(dir.y) > 0.9 ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0);
    const n1 = new Vector3().crossVectors(dir, ref).normalize();
    const n2 = new Vector3().crossVectors(dir, n1);

    const ring = [];
    for (let j = 0; j < N; j += 1) {
      const a = (j / N) * TAU + hash11(seed + s * 11 + j) * 0.3;
      ring.push([
        base.x + (n1.x * Math.cos(a) + n2.x * Math.sin(a)) * rad,
        base.y + (n1.y * Math.cos(a) + n2.y * Math.sin(a)) * rad,
        base.z + (n1.z * Math.cos(a) + n2.z * Math.sin(a)) * rad,
      ]);
    }
    // 侧面收到尖 + 底面封口
    for (let j = 0; j < N; j += 1) {
      const k = (j + 1) % N;
      pos.push(...ring[j], ...ring[k], tip.x, tip.y, tip.z);
      pos.push(0, 0, 0, ...ring[k], ...ring[j]);
    }
  }
  return build(pos);
}

/* ══════════════════════════════════════════════════════════════════════
 * 4. 鳞列 / 羽列 —— 一排叠瓦状的薄片
 *
 * 每片是独立平面（法线在片内是常数），所以**边界是硬的** ——
 * 这是鳞和羽的全部质感来源，圆滑过渡会读成布。
 * ══════════════════════════════════════════════════════════════════════ */
export function createScaleRowGeometry({
  rows = 5, cols = 7, seed = 1, overlap = 0.45, curve = 0.35,
} = {}) {
  const R = Math.max(1, Math.round(rows));
  const C = Math.max(2, Math.round(cols));
  const pos = [];

  for (let r = 0; r < R; r += 1) {
    const v = r / R;
    // 每排交错半格 —— 对齐的话读成砖墙不是鳞
    const shift = (r % 2) * 0.5;
    for (let c = 0; c < C; c += 1) {
      const u = (c + shift) / C - 0.5;
      const w = 0.5 / C * (1 + overlap);
      const h = 1.0 / R * (1 + overlap);
      // 沿排列方向弯曲：鳞覆在一个曲面上
      const bend = (x) => Math.pow(x * 2, 2) * curve;
      const y0 = v, y1 = v + h;
      const lift = 0.06 * (1 + hash11(seed + r * 13 + c * 7));
      // 一片 = 两个三角形，尖端朝 +y
      const a = [u - w, y0 - 0.5, -bend(u) - lift];
      const b = [u + w, y0 - 0.5, -bend(u) - lift];
      const t = [u, y1 - 0.5, -bend(u)];
      pos.push(...a, ...b, ...t);
    }
  }
  return build(pos);
}

/* ══════════════════════════════════════════════════════════════════════
 * 5. 涡卷 —— 浪头、卷云、螺壳
 *
 * 一条向内收的螺旋**带**（不是管）。它的签名是**卷进去看得见内壁** ——
 * 这是"浪"和"墙"的区别。
 * ══════════════════════════════════════════════════════════════════════ */
export function createScrollGeometry({
  turns = 1.6, steps = 72, width = 1.4, r0 = 1.0, r1 = 0.12, seed = 1,
  planar = false,
} = {}) {
  const S = Math.max(8, Math.round(steps));
  const pos = [];

  const at = (t, side) => {
    const a = t * turns * TAU;
    const r = r0 + (r1 - r0) * t;
    // 带宽随收进去而变窄，且带子本身在竖直方向倾斜
    const w = width * (1 - t * 0.55) * 0.5;
    const lean = t * 0.6;
    const wob = (hash11(seed + t * 17) - 0.5) * 0.06;
    if (planar) {
      // 月牙卷面：宽度沿曲线所在平面展开，正面能读出一整块浪/冰面。
      // 旧版宽度沿 Y 展开，竖起来后只剩几条侧边，容易读成传送门。
      const rr = Math.max(0.02, r + side * w);
      return [Math.cos(a) * rr, lean * 0.16 + wob, Math.sin(a) * rr];
    }
    return [
      Math.cos(a) * r,
      side * w + lean + wob,
      Math.sin(a) * r,
    ];
  };

  for (let i = 0; i < S; i += 1) {
    const t0 = i / S, t1 = (i + 1) / S;
    const a = at(t0, -1), b = at(t0, 1), c = at(t1, 1), d = at(t1, -1);
    pos.push(...a, ...b, ...c, ...a, ...c, ...d);
  }
  return build(pos);
}

/* ══════════════════════════════════════════════════════════════════════
 * 6. 链节 —— 锁链的一环，可以串起来
 *
 * 一个扁的椭圆环。相邻两节**互相垂直**（真实锁链就是这样），
 * 调用方摆放时交替旋转 90°。
 * ══════════════════════════════════════════════════════════════════════ */
export function createLinkGeometry({ major = 20, minor = 6, tube = 0.13, stretch = 1.7 } = {}) {
  const M = Math.max(8, Math.round(major));
  const N = Math.max(3, Math.round(minor));
  const pos = [];
  const point = (i, j) => {
    const u = (i / M) * TAU;
    const v = (j / N) * TAU;
    // 椭圆：长轴拉伸，这是"链节"而不是"圆环"的来源
    const cx = Math.cos(u), cz = Math.sin(u) * stretch;
    return [
      cx + Math.cos(u) * Math.cos(v) * tube,
      Math.sin(v) * tube,
      cz + Math.sin(u) * Math.cos(v) * tube * stretch,
    ];
  };
  for (let i = 0; i < M; i += 1) {
    for (let j = 0; j < N; j += 1) {
      const a = point(i, j), b = point(i + 1, j);
      const c = point(i + 1, j + 1), d = point(i, j + 1);
      pos.push(...a, ...b, ...c, ...a, ...c, ...d);
    }
  }
  return build(pos);
}

/* ══════════════════════════════════════════════════════════════════════
 * 7. 花瓣冠 —— 一圈向外翻的瓣
 *
 * 和晶簇的区别：瓣是**面**（宽而薄），簇是**锥**（细而尖）。
 * 用在"绽开"这个动作上 —— 绽开必须有面积，尖锥绽不开。
 * ══════════════════════════════════════════════════════════════════════ */
export function createPetalCrownGeometry({
  petals = 6, seed = 1, lean = 0.5, len = 1, ribs = 3,
} = {}) {
  const K = Math.max(3, Math.round(petals));
  const pos = [];
  for (let p = 0; p < K; p += 1) {
    const a = (p / K) * TAU + hash11(seed + p) * 0.12;
    const ca = Math.cos(a), sa = Math.sin(a);
    const L = len * (0.8 + hash11(seed * 3 + p) * 0.4);
    /* 每瓣由几段构成，越往外越窄越翻 ——
       单段的话是三角形，读成尖刺不是花瓣。 */
    for (let r = 0; r < ribs; r += 1) {
      const t0 = r / ribs, t1 = (r + 1) / ribs;
      const w0 = (1 - t0 * 0.8) * 0.28, w1 = (1 - t1 * 0.8) * 0.28;
      const y0 = Math.sin(t0 * Math.PI * 0.6) * lean * L;
      const y1 = Math.sin(t1 * Math.PI * 0.6) * lean * L;
      const r0 = t0 * L, r1v = t1 * L;
      const P = (rad, wid, y) => [
        ca * rad - sa * wid, y, sa * rad + ca * wid,
      ];
      const A = P(r0, -w0, y0), B = P(r0, w0, y0);
      const C = P(r1v, w1, y1), D = P(r1v, -w1, y1);
      pos.push(...A, ...B, ...C, ...A, ...C, ...D);
    }
  }
  return build(pos);
}

/* ══════════════════════════════════════════════════════════════════════
 * 8. 楔阵 —— 从地面斜插出来的一排板
 *
 * 石林用的是柱（各向同性），这个是**板**（有正反面）。
 * 板的侧影随视角剧烈变化 —— 正面看是墙，侧面看是线，
 * 这个变化本身就是信息。
 * ══════════════════════════════════════════════════════════════════════ */
export function createWedgeGeometry({ seed = 1, thick = 0.16, skew = 0.35 } = {}) {
  const t = thick * 0.5;
  const s = skew;
  const wob = (i) => (hash11(seed + i) - 0.5) * 0.12;
  // 底面四点 → 顶部收窄且斜切
  const b0 = [-0.5 + wob(1), 0, -t], b1 = [0.5 + wob(2), 0, -t];
  const b2 = [0.5 + wob(3), 0, t], b3 = [-0.5 + wob(4), 0, t];
  const t0 = [-0.3 + s + wob(5), 1, -t * 0.6], t1 = [0.34 + s + wob(6), 1, -t * 0.6];
  const t2 = [0.34 + s + wob(7), 1, t * 0.6], t3 = [-0.3 + s + wob(8), 1, t * 0.6];
  const quad = (a, b, c, d) => [...a, ...b, ...c, ...a, ...c, ...d];
  return build([
    ...quad(b0, b1, t1, t0),   // 前
    ...quad(b2, b3, t3, t2),   // 后
    ...quad(b1, b2, t2, t1),   // 右
    ...quad(b3, b0, t0, t3),   // 左
    ...quad(t0, t1, t2, t3),   // 顶
  ]);
}

/* ══════════════════════════════════════════════════════════════════════
 * 9. 破片 —— 薄而不规则的碎片（玻璃、瓷、冰凌）
 *
 * 和 `createShardGeometry`（切割球）的区别：那个是**块**，这个是**片**。
 * 片有正反面、边缘极薄，半透材质下能看到透光 —— 破碎感的来源。
 * ══════════════════════════════════════════════════════════════════════ */
export function createSliverGeometry({ seed = 1, corners = 5, thick = 0.05 } = {}) {
  const K = Math.max(3, Math.round(corners));
  const rim = [];
  for (let i = 0; i < K; i += 1) {
    const a = (i / K) * TAU + (hash11(seed + i * 3.1) - 0.5) * 0.9;
    const r = 0.35 + hash11(seed * 2.7 + i) * 0.65;
    rim.push([Math.cos(a) * r, Math.sin(a) * r]);
  }
  const pos = [];
  const t = thick * 0.5;
  for (let i = 0; i < K; i += 1) {
    const j = (i + 1) % K;
    const [x0, y0] = rim[i], [x1, y1] = rim[j];
    // 正反面
    pos.push(0, 0, t, x0, y0, t, x1, y1, t);
    pos.push(0, 0, -t, x1, y1, -t, x0, y0, -t);
    // 侧棱：薄，但必须有 —— 零厚度的片从侧面看会消失
    pos.push(x0, y0, t, x0, y0, -t, x1, y1, t);
    pos.push(x0, y0, -t, x1, y1, -t, x1, y1, t);
  }
  return build(pos);
}

/* ══════════════════════════════════════════════════════════════════════
 * 10. 丝网 —— 一张有孔的网（蛛网、裂纹面、结界）
 *
 * 由**线**构成而不是面：每条线是一根细长的四边形带。
 * 网的信息全在拓扑（哪里连、哪里断），所以用径向 + 环向两组线。
 * ══════════════════════════════════════════════════════════════════════ */
export function createWebGeometry({ spokes = 10, rings = 4, seed = 1, wire = 0.02 } = {}) {
  const K = Math.max(3, Math.round(spokes));
  const R = Math.max(1, Math.round(rings));
  const pos = [];
  const w = wire;

  // 每条线画成一个窄带（两个三角形）
  const strand = (ax, az, bx, bz) => {
    const dx = bx - ax, dz = bz - az;
    const len = Math.hypot(dx, dz) || 1;
    const nx = -dz / len * w, nz = dx / len * w;
    pos.push(ax - nx, 0, az - nz, ax + nx, 0, az + nz, bx + nx, 0, bz + nz);
    pos.push(ax - nx, 0, az - nz, bx + nx, 0, bz + nz, bx - nx, 0, bz - nz);
  };

  const radAt = (i, r) => {
    const a = (i / K) * TAU;
    // 每个节点略微不齐 —— 完美对称的网读成 UI 图标
    const rr = r * (1 + (hash11(seed + i * 5.3 + r * 11) - 0.5) * 0.18);
    return [Math.cos(a) * rr, Math.sin(a) * rr];
  };

  for (let i = 0; i < K; i += 1) {
    // 辐条
    const [ox, oz] = radAt(i, 1);
    strand(0, 0, ox, oz);
    // 环向：相邻辐条之间连线，越往外越松（真蛛网就是这样）
    for (let r = 1; r <= R; r += 1) {
      const rr = r / R;
      const [ax, az] = radAt(i, rr);
      const [bx, bz] = radAt((i + 1) % K, rr);
      strand(ax, az, bx, bz);
    }
  }
  const g = build(pos);
  g.boundingSphere = HUGE();
  return g;
}
