import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { bakeGeometry } from "../highway-props.mjs";
import { WALLRUN_DEFAULTS } from "../wallrun.js";
import {
  TRACK, buildCourse, courseLength, pitsOf, PARKOUR_CHART, createEndlessGenerator,
} from "./chart.js";
import { routePoint, sampleRoute } from "./route.js";

/**
 * 幽灵行者赛道的几何装配。
 *
 * ── 和 stage.js 的分工 ──
 * stage.js 装配的是**一间房**：圆盘地面、绕圈摆件、一圈边界。它的每个接口
 * （edgeAnchor / resolve / groundHeightAt）都假设"场地是有限的、玩家在中间绕"。
 * 跑酷关是**一条线**：800 米长、9 米宽、只往一个方向走。硬套那套接口的话，
 * 半径、bearing、exits 全部失去意义，而真正需要的东西（按距离查障碍）
 * 一个都没有。所以这里另起一份 —— 不是重复，是形状本来就不同。
 *
 * 共用的是**下面这些**，一个都没有另抄：
 *   · bakeGeometry     props 的归一化（从 highway-props.mjs 导出）
 *   · buildCourse      障碍清单（从 chart.js）
 *   · WallRunner       墙空间那套推导（runner.js 里用）
 *
 * ── 三色板和八个场景严格一致 ──
 * 用户要求"和其他地图风格一样"。所以骨白 / 墨黑 / 朱红三色直接抄
 * stage.js 的 PALETTE 值，**不新调**：新调一次就等于这条走廊自成一派，
 * 玩家会觉得是另一个游戏的关卡。同样地，Tripo 的 albedo 照旧剥掉
 * （见 stage.js 文件头第 3 条），颜色全在引擎里给。
 *
 * ── 为什么全部走 InstancedMesh ──
 * 276 米的走廊上有 200 多件装饰（锁链、肋骨、碑、碎石）。一件一个 Mesh
 * 就是 300+ draw call，而这一关是**高速**的，掉帧直接毁掉整个玩法。
 * 实测这些 props 全是单网格单材质，正好能压进实例化。
 *
 * ── 无尽模式：按 96m 分块装配 ──
 * 有限赛道在启动时一次性建完；无尽赛道不能这样做（里程没有上限）。
 * 所以几何按块建 / 按块收：ensureTo(distance) 先把谱面续到 distance 之后，
 * 再补建前方缺失的块、回收远在身后的块。块与块之间天然无缝 ——
 * 所有片都按里程采样同一条 routePoint，边界两边的片取的是同一个采样点。
 * 判定（runner）和几何读同一个在长的 course 数组，"墙摆在哪/判在哪"
 * 在生成段同样不可能漂移。
 */

/* ── 三色板。数值抄自 stage.js 的 PALETTE，含义见那边的注释 ────────
 * 不 import 是因为 stage.js 会连带把 GLTFLoader、地面装配、碰撞体一整套
 * 拉进这个页面 —— 那正是独立部署要避免的（见 parkour.html 的说明）。
 * 数值一致由 verify-parkour.mjs 断言，不靠人记。 */
export const PALETTE = Object.freeze({
  STONE: 0xd8d3ca,
  RED: 0xe0301e,
  BONE: 0xe8e4dc,
  DARK: 0x9a9488,
  IRON: 0x8f8a80,
  /* 走廊地面比场景地面**略暗一档**。理由是速度：高速下纸白地面会
     和纸白的墙糊成一片，玩家读不出自己在往前走。压暗一点，
     地面上的横向缝线才能读成掠过的速度线。 */
  FLOOR: 0xcfcac1,
  VOID: 0x0a0a0a,
});

/* 滑铲低梁必须从黑色背景里跳出来；骨白主体负责轮廓，朱红面负责提示动作。 */
export const LOW_GATE_BODY_COLOR = PALETTE.BONE;

/* Reference upper structures are high floating side slabs, not a continuous
   roof. Keep at least 4m of clear sky around the route centre and put every
   underside above 7.8m; lower slabs merge in perspective into a dark ceiling. */
export const OVERHEAD_SLABS = Object.freeze([
  { start: 0, end: 19, x: -8.2, width: 8.2, y: 8.6, height: 1.40 },
  { start: 27, end: 44, x: 7.5, width: 7.0, y: 9.8, height: 1.35 },
  { start: 53, end: 72, x: -7.6, width: 7.2, y: 9.5, height: 1.05 },
  { start: 82, end: 101, x: 7.9, width: 7.6, y: 10.2, height: 1.45 },
  { start: 108, end: 126, x: -7.5, width: 6.8, y: 9.0, height: 1.20 },
  { start: 134, end: 153, x: 7.6, width: 7.0, y: 9.9, height: 1.10 },
  { start: 164, end: 184, x: -8.0, width: 7.8, y: 9.6, height: 1.40 },
  { start: 193, end: 213, x: 7.5, width: 6.8, y: 10.1, height: 1.20 },
  { start: 221, end: 241, x: -7.8, width: 7.4, y: 10.6, height: 1.15 },
  { start: 250, end: 274, x: 7.9, width: 7.6, y: 10.6, height: 1.10 },
]);

/* Reference architecture is not a single deck with occasional roofs. Long
   side terraces overlap at three heights, so their edges sweep past at
   different screen speeds. These remain outside the 13.5m visible platform
   and never participate in collision; they provide parallax, not gameplay. */
export const ELEVATED_MASSES = Object.freeze([
  { start: 0, end: 34, side: 1, inset: 1.0, width: 5.6, y: 4.4, height: 0.85 },
  { start: 3, end: 29, side: 1, inset: 2.0, width: 4.4, y: 7.4, height: 0.90 },
  { start: 12, end: 43, side: -1, inset: 1.7, width: 4.8, y: 10.3, height: 1.05 },
  { start: 36, end: 70, side: -1, inset: 0.9, width: 6.2, y: 4.9, height: 0.80 },
  { start: 46, end: 81, side: 1, inset: 1.6, width: 5.0, y: 8.5, height: 1.10 },
  { start: 67, end: 105, side: 1, inset: 0.8, width: 6.0, y: 3.9, height: 0.75 },
  { start: 77, end: 111, side: -1, inset: 1.4, width: 5.3, y: 7.2, height: 0.95 },
  { start: 96, end: 133, side: -1, inset: 2.0, width: 4.6, y: 10.8, height: 1.05 },
  { start: 116, end: 154, side: 1, inset: 0.9, width: 6.1, y: 5.1, height: 0.90 },
  { start: 132, end: 166, side: -1, inset: 1.7, width: 4.9, y: 8.8, height: 1.00 },
  { start: 151, end: 191, side: -1, inset: 0.8, width: 6.3, y: 3.8, height: 0.75 },
  { start: 167, end: 203, side: 1, inset: 1.3, width: 5.5, y: 7.1, height: 0.90 },
  { start: 188, end: 225, side: 1, inset: 2.0, width: 4.7, y: 10.5, height: 1.15 },
  { start: 208, end: 245, side: -1, inset: 0.9, width: 6.0, y: 5.3, height: 0.85 },
  { start: 225, end: 261, side: 1, inset: 0.8, width: 6.2, y: 4.0, height: 0.80 },
  { start: 240, end: 276, side: -1, inset: 1.5, width: 5.2, y: 8.2, height: 1.00 },
  { start: 251, end: 276, side: 1, inset: 2.1, width: 4.5, y: 11.1, height: 1.10 },
]);

/* 装饰件。复用八个场景的资产，一件不新生成 —— 用户要的正是"和其他地图
   一样的那种锁链啊骨架啊"，那些件本来就在 public/models/props 里。

   每 96m 块的容量按最密节奏上浮取整（链 22m 网格 + 钟摆链；肋骨 30m 网格
   + 滑铲骨门；碑 45m；碎石 26m；幡 96m 一块）。装满是静默丢件 ——
   这条管线上踩过这个坑，容量不够会在装配末尾直接说出来。 */
const PROPS = {
  chain: { file: "chain.glb", basis: "height", capacity: 20, color: "RED" },
  rib: { file: "rib.glb", basis: "height", capacity: 20, color: "BONE" },
  stele: { file: "stele.glb", basis: "height", capacity: 6, color: "STONE" },
  rubble: { file: "rubble.glb", basis: "width", capacity: 8, color: "BONE" },
  banner: { file: "banner.glb", basis: "height", capacity: 3, color: "RED" },
};

/* 作者段（参考赛道 0–276m）与生成段的分界 = courseLength（由 verify ①
   锁着）。分界两边的装饰都沿用同一条绝对里程网格，节奏跨过分界不断。 */
const AUTHORED_REGION_END = 276;

export const INTERACTIVE_CHAIN_FX = Object.freeze({
  handBaseHeight: 2.15,
  length: 9.8,
});
export const CHAIN_THICKNESS_SCALE = 0.38;

export const LOW_GATE_WARNING_FACE = Object.freeze({
  height: 0.72,
  depth: 0.06,
  lead: 0.045,
});

/* 快速翻台不能只靠水平顶缘提示：追尾镜头会把水平红条压成一根细线，
   墨灰主体又会融进地面。正面警示片竖直朝向来路，保证触发判定之前
   玩家已经能把它读成“需要跳”的实体障碍。 */
export const VAULT_WARNING_FACE = Object.freeze({
  height: 0.62,
  depth: 0.06,
  lead: 0.045,
});

/* bakeGeometry normalizes props with their bottom at y=0. Hanging props need
   the opposite convention: the top link is the pivot and the mesh extends
   down local -Y. Keeping this transform named makes the contact convention
   independently testable instead of hiding it in an instance matrix. */
export function pivotChainGeometry(baked) {
  if (!baked?.geometry) return baked;
  baked.geometry.translate(0, -1, 0);
  baked.geometry.computeBoundingBox();
  return baked;
}

export function interactiveChainPose(anchor, distance) {
  const span = Math.max(0.001, anchor.end - anchor.start);
  const p = THREE.MathUtils.clamp((distance - anchor.start) / span, 0, 1);
  const handHeight = INTERACTIVE_CHAIN_FX.handBaseHeight
    + Math.sin(Math.PI * p) * 2.45;
  const vertical = Math.max(0.25, anchor.y - handHeight);
  const longitudinal = distance - anchor.z;
  return {
    p,
    handHeight,
    vertical,
    longitudinal,
    reach: Math.hypot(vertical, longitudinal),
    /* A local point down the chain has z = -vertical*tan(angle). */
    angle: Math.atan2(-longitudinal, vertical),
  };
}

/** 固定种子的随机。装饰布局每次刷新必须长一样 —— 和 stage.js 同一条规矩。 */
function mulberry32(seed) {
  return function () {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* 分块参数。BUILD_AHEAD 必须大于雾远端 190（障碍在进入判定前早就看得见），
   BUILD_BEHIND 大于雾近端 40（回收永远发生在看不见的地方）。 */
const CHUNK_SIZE = 96;
export const BUILD_AHEAD = 220;
const BUILD_BEHIND = 60;

/* 墙跑 30° 倾斜的脚贴墙补偿（用户点名：脚要放在墙上）。
 * m_wallrun 里髋→脚底距离实测 r ≈ 0.49m；倾斜 θ 后脚朝墙伸 r×sinθ。
 * phantom 碰撞面比旧版多外退这段距离，角色中心离墙 r×sin30° ≈ 0.24m，
 * 30° 下脚底正好落在墙面（±4.5）上。verify ② 的实贴位置断言读同一常量。 */
export const WALL_FOOT_OFFSET = 0.24;

/* 作者段中央钟摆链的位置表（参考赛道的装饰节奏）。只保留参考赛道
   276m 之内的：旧表后半段（306+）都在赛道终点之后，分块化后不再存在。 */
const AUTHORED_CHAIN_GATES = [126, 212];

/** 沿绝对里程网格取点：z = offset + k·spacing，从 ≥ from 的第一格开始。 */
function forSpacing(from, to, spacing, offset, fn) {
  const first = offset + Math.max(0, Math.ceil((from - offset) / spacing)) * spacing;
  for (let z = first; z < to; z += spacing) fn(z);
}

/**
 * 装配赛道。
 *
 * @returns 赛道对象。对外接口：
 *   group       three.js 根节点
 *   course      障碍清单（无尽模式是**在长的**数组，判定和几何读同一份）
 *   colliders   getter —— 活跃块的侧墙碰撞体并集，喂给 WallRunner
 *   ensureTo(d) 谱面与几何的按需推进（主循环每帧调用）
 *   animate(t)  悬挂件的摆动
 */
export async function buildTrack(threeScene, { chart = PARKOUR_CHART, onProgress } = {}) {
  const endless = !!chart.endless;
  const group = new THREE.Group();
  group.name = "parkour-track";
  threeScene.add(group);

  const generator = endless ? createEndlessGenerator(chart) : null;
  const course = generator?.course ?? buildCourse(chart);
  const finiteTotal = courseLength(course, chart);
  let pits = pitsOf(course);
  let total = finiteTotal;

  /* 背景和雾。**雾是必须的，不是装饰** —— 长直走廊一眼望到底时，
     远端的墙会收敛成一个点，玩家读不出距离；而且几百米外的几何仍在
     绘制。雾同时解决观感和开销。近端 40m 保证障碍在进入判定前早就看得见
     （14m/s 下有 2.8 秒预读）。 */
  const previousBackground = threeScene.background;
  const previousFog = threeScene.fog;
  threeScene.background = new THREE.Color(PALETTE.VOID);
  threeScene.fog = new THREE.Fog(PALETTE.VOID, 40, 190);

  const materials = {
    floor: new THREE.MeshStandardMaterial({ color: PALETTE.FLOOR, roughness: 0.95, metalness: 0 }),
    wall: new THREE.MeshStandardMaterial({ color: PALETTE.STONE, roughness: 0.92, metalness: 0 }),
    /* 远景塔体和悬板只是空间剪影，不参与判定。MeshStandardMaterial 的背光
       侧面在墨黑背景上会彻底消失（尤其是镜头右侧悬板的 -X 面）；使用同一
       三色板里的 DARK 做无光照暗面，让左右两侧的轮廓具有一致可读性。 */
    structure: new THREE.MeshBasicMaterial({ color: PALETTE.DARK }),
    /* 可墙跑的那几段墙用**朱红**。这是整条赛道最重要的一处可读性设计：
       玩家必须在 2 秒外就分辨出"这段能墙跑"和"这只是走廊的墙"。
       靠形状区分是不够的（高速下剪影都一样），三色板里红色本来就是
       "重音"的语义，用在这里最省解释成本。
       emissive 用**红本身**而不是暗红：NPR 的红色输出是 uRed×(0.45+0.75q)，
       q 是亮度量化档 —— 面板若被阴影压暗，q 掉到低档，红就读成暗褐，
       高速下和墨色分不开（像素校验实测：面板中心读 (90,10,7)，r<130
       直接不算红）。自发光把输出亮度抬满，红才真的是红。 */
    wallRun: new THREE.MeshStandardMaterial({
      color: PALETTE.RED, roughness: 0.55, metalness: 0.15,
      /* 强自发光。**1.4 是实测出来的，不是拍的**：面板在走廊左侧，背光面
         只吃到半球光（约 0.26 辐照），NPR 的红色输出 = uRed×(0.45+0.75q)，
         q 是亮度量化档 —— 0.6 的发光强度下 q 落在 0.2~0.4 档，
         画面上的红只有 (142,5,2)，高速下读不出"这里是墙跑区"。
         1.4 把输出顶到 uRed×1.2 ≈ (255,51,32)，才是真正跳出来的朱红。 */
      emissive: PALETTE.RED, emissiveIntensity: 1.4,
    }),
    beam: new THREE.MeshStandardMaterial({ color: LOW_GATE_BODY_COLOR, roughness: 0.86, metalness: 0.05 }),
    block: new THREE.MeshStandardMaterial({ color: PALETTE.STONE, roughness: 0.88, metalness: 0.05 }),
    /* 障碍上的朱红警示条。低梁和路障的主体是墨灰（和墙区分开），
       但**必须**有一道红：墨灰在墨黑背景前，远处几乎读不出来。 */
    warn: new THREE.MeshBasicMaterial({ color: PALETTE.RED }),
  };

  /* ── 曲线路线的几何工具 ──
   * 所有玩法仍在局部 (x,distance) 中判定，只有画出来时经过 routePoint。
   * 盒子按 3.5m 切片并实例化：足够顺滑，又不会把两侧墙变成 500 个 draw call。 */
  const routeFrame = {};
  const routeDummy = new THREE.Object3D();
  const routePosition = new THREE.Vector3();

  function sliced(start, end, step, make) {
    for (let a = start; a < end - 1e-6; a += step) {
      const b = Math.min(end, a + step);
      make(a, b);
    }
  }

  function addRouteBoxes(name, pieces, material, target) {
    const mesh = new THREE.InstancedMesh(
      new THREE.BoxGeometry(1, 1, 1), material, Math.max(1, pieces.length)
    );
    mesh.name = name;
    mesh.count = pieces.length;
    mesh.frustumCulled = false;
    for (let i = 0; i < pieces.length; i += 1) {
      const p = pieces[i];
      const mid = (p.start + p.end) * 0.5;
      const len = p.end - p.start;
      sampleRoute(mid, routeFrame);
      routePoint(p.localX ?? 0, p.localY ?? 0, mid, routePosition, routeFrame);
      routeDummy.position.copy(routePosition);
      routeDummy.rotation.set(p.pitch === false ? 0 : -routeFrame.pitch, routeFrame.yaw, 0, "YXZ");
      routeDummy.scale.set(p.width, p.height, len + (p.overlap ?? 0.12));
      routeDummy.updateMatrix();
      mesh.setMatrixAt(i, routeDummy.matrix);
    }
    mesh.instanceMatrix.needsUpdate = true;
    target.add(mesh);
    return mesh;
  }

  /* ── 分块状态 ──
   * chunks 按块起点索引，覆盖率始终是连续区间 [builtFrom, builtTo)：
   * 块只会从**前端**被回收（身后），所以"洞"只会出现在前端 ——
   * 调试脚本把 runner 往回瞬移时（shots 采样），按需把前端缺失的块补建回来。 */
  const chunks = new Map();
  let builtFrom = Infinity;
  let builtTo = 0;

  /* ── 装饰资源 ──
   * 加载失败不致命：少几根链子不该让整条赛道起不来（和 highway-props 同一条规矩）。
   * 几何 bake 一次、所有块共享 —— 每块只新建 InstancedMesh 实例。 */
  const loader = new GLTFLoader();
  const names = Object.keys(PROPS);
  let done = 0;
  const baked = await Promise.all(
    names.map((name) =>
      loader.loadAsync(`/models/props/${PROPS[name].file}`)
        .then((gltf) => {
          done += 1;
          onProgress?.(done / names.length);
          const prop = bakeGeometry(gltf.scene, PROPS[name].basis);
          return name === "chain" ? pivotChainGeometry(prop) : prop;
        })
        .catch((error) => {
          console.error(`[parkour] ${PROPS[name].file} 加载失败：`, error);
          done += 1;
          onProgress?.(done / names.length);
          return null;
        })
    )
  );

  const propMaterials = {};
  names.forEach((name, i) => {
    if (!baked[i]) return;
    const spec = PROPS[name];
    const materialKey = `${name}:${spec.color}`;
    if (!propMaterials[materialKey]) {
      propMaterials[materialKey] = new THREE.MeshStandardMaterial({
        color: PALETTE[spec.color],
        roughness: 0.9,
        metalness: 0,
        /* 真正可抓的链和背景链共用实例层；给链层一档自发光，保证黑色开放
           天空前仍能看清链环轮廓和双手接触点。 */
        emissive: name === "chain" ? PALETTE.RED : 0x000000,
        emissiveIntensity: name === "chain" ? 0.72 : 0,
      });
    }
  });

  /* 装饰件累计放置数（propCounts 用）。块会回收，但这个数只增不减，
     是"整条赛道放了多少件"的体检口径。 */
  const everPlaced = Object.fromEntries(names.map((n) => [n, 0]));

  /* 作者段装饰的 RNG 与状态。R 重开全量重建时**重置** ——
     "每次刷新长一样"这条规矩在重开后仍然成立。 */
  let authoredRand = mulberry32(0x9a17);
  let steleSide = 1;
  const chainGates = [];

  /* 装饰避开障碍：装饰摆在障碍的 z 上会挡住玩家要读的东西，
     那是最糟的一种视觉噪音。所以每个候选位置先查一遍 course。 */
  const occupied = course.map((o) => [o.start - 3, o.end + 3]);
  const clearAt = (z) => !occupied.some(([a, b]) => z >= a && z <= b);

  const dummy = new THREE.Object3D();
  const propFrame = {};
  const propPosition = new THREE.Vector3();
  const hx = TRACK.width / 2;

  /** 写一个块的全部装饰实例矩阵（放置完立即写一次 + animate 每帧重写）。 */
  function renderChunkLayers(chunk, time, distance) {
    for (const [, slot] of chunk.layers) {
      for (let i = 0; i < slot.anchors.length; i += 1) {
        const a = slot.anchors[i];
        sampleRoute(a.z, propFrame);
        routePoint(a.x, a.y, a.z, propPosition, propFrame);
        dummy.position.copy(propPosition);
        dummy.rotation.set(0, propFrame.yaw + a.yaw, a.tilt);
        /* Chain length and ring section are independent. Uniformly scaling a
           ten-metre chain made every link nearly a metre wide and hid the
           runner at the grab point. Other props keep their scalar sizing. */
        if (a.type === "chain") {
          dummy.scale.set(
            a.size * CHAIN_THICKNESS_SCALE,
            a.size,
            a.size * CHAIN_THICKNESS_SCALE
          );
        } else {
          dummy.scale.setScalar(a.size);
        }
        if (a.sway) {
          const t = time * 1.1 + a.phase;
          if (a.gate) {
            const proximity = 1 - THREE.MathUtils.clamp(Math.abs(distance - a.z) / 34, 0, 1);
            const amplitude = a.sway * (0.4 + 0.6 * proximity);
            dummy.rotation.x = Math.sin(time * 1.85 + a.phase) * amplitude;
            dummy.rotation.z = a.tilt + Math.sin(time * 0.9 + a.phase) * 0.08;
          } else if (a.lash) {
            // 两个频率相乘 = 不规则的抽甩。单一正弦读起来像钟摆，不像链子
            dummy.rotation.z = a.tilt + Math.sin(t) * Math.sin(t * 2.7 + a.phase) * a.sway;
            dummy.rotation.x = Math.sin(t * 1.6 + 0.5) * a.sway * 0.6;
          } else {
            dummy.rotation.z = a.tilt + Math.sin(t) * a.sway;
            dummy.rotation.x = Math.sin(t * 0.73 + 1.1) * a.sway * 0.45;
          }
        }
        if (a.interactive) {
          const pose = interactiveChainPose(a, distance);
          dummy.rotation.x = pose.angle;
          dummy.rotation.z = Math.sin(pose.p * Math.PI) * 0.04;
        }
        dummy.updateMatrix();
        slot.mesh.setMatrixAt(i, dummy.matrix);
      }
      slot.mesh.count = slot.anchors.length;
      slot.mesh.instanceMatrix.needsUpdate = true;
    }
  }

  function disposeChunk(chunk) {
    if (chunk.disposed) return;
    chunk.disposed = true;
    chunk.group.traverse((o) => {
      if (o.isMesh || o.isLineSegments || o.isInstancedMesh) o.geometry?.dispose();
    });
    group.remove(chunk.group);
  }

  /** 作者段装饰（z < 276）。网格、参数、RNG 序列与旧版单次装配完全一致。 */
  function placeAuthoredDeco(chunk, s, e, anchor) {
    /* 悬吊铁链：从走廊顶部垂下，成对挂在两侧。**这是最贴近概念图的一件**
       （断桥那关的朱红铁链），也是用户点名要的。 */
    forSpacing(s, Math.min(e, finiteTotal - 20), 22, 26, (z) => {
      if (!clearAt(z)) return;
      for (const side of [-1, 1]) {
        anchor("chain", side * (hx - 0.6), TRACK.wallHeight - 0.4, z + authoredRand() * 3,
          5.5 + authoredRand() * 3, { lash: true, sway: 0.14 + authoredRand() * 0.09 });
      }
    });

    /* 中央钟摆链：不再只是贴墙背景，而是在段落留白处从跑道上空大幅扫过。
       它们不另加按键判定（避免随机摆相破坏音游谱面），但会在玩家接近时把
       摆幅推到 35~45°，成为每一大段之间的视觉“拍点”。 */
    for (const z of AUTHORED_CHAIN_GATES) {
      if (z < s || z >= e) continue;
      if (!clearAt(z)) continue;
      if (anchor("chain", 0, TRACK.wallHeight + 0.7, z, 6.6,
        { gate: true, lash: true, sway: 0.78 })) if (!chainGates.includes(z)) chainGates.push(z);
    }

    /* 正式玩法链：位置直接来自 course，和判定、断桥共享同一事实源。
       链顶固定在横梁上，摆角由角色 distance 映射，确保抓取、人物弧线和链体
       不会各播各的。 */
    for (const o of course.filter((item) => item.type === "swing" && item.start >= s && item.start < e)) {
      const pivotZ = o.start + o.length * 0.5;
      if (anchor("chain", 0, TRACK.wallHeight + 0.9, pivotZ, INTERACTIVE_CHAIN_FX.length, {
        gate: true, interactive: true, start: o.start, end: o.end,
      })) if (!chainGates.includes(pivotZ)) chainGates.push(pivotZ);
    }

    /* 肋骨：从走廊外侧向内拱，跨在头顶之上。骨白，在墨黑背景前读得最干净。
       tilt 全部取负 —— 和 bones.js 同一条实测结论：orient tangent 下
       局部 −X 指向场外，rotation.z 为正会把顶端往外掀。 */
    forSpacing(s, Math.min(e, finiteTotal - 24), 30, 40, (z) => {
      if (!clearAt(z)) return;
      const ribZ = z + authoredRand() * 4;
      /* Leave the terminal hero orbit open. Earlier ribs remain the scene's
         recurring architecture; the final pair sat exactly behind the flip
         and read as a foreground collision instead of usable parallax. */
      if (ribZ > 214) return;
      for (const side of [-1, 1]) {
        anchor("rib", side * (hx + 1.6), 0, ribZ,
          4.2 + authoredRand() * 1.2, { yaw: Math.PI / 2, tilt: -0.26 * side });
      }
    });

    /* 石碑：立在墙外，一侧交替。给走廊一点纵深上的节奏。 */
    forSpacing(s, Math.min(e, finiteTotal - 30), 45, 58, (z) => {
      if (!clearAt(z)) return;
      anchor("stele", steleSide * (hx + 2.6), 0, z, 4.2 + authoredRand() * 1.4,
        { yaw: authoredRand() * 0.6 - 0.3 });
      steleSide = -steleSide;
    });

    /* 碎骨堆：贴着墙根，压住墙和地面的接缝。 */
    forSpacing(s, Math.min(e, finiteTotal - 18), 26, 34, (z) => {
      if (!clearAt(z)) return;
      const side = authoredRand() > 0.5 ? 1 : -1;
      anchor("rubble", side * (hx - 0.9), 0, z + authoredRand() * 5,
        1.8 + authoredRand() * 1.2, { yaw: authoredRand() * 3 });
    });

    /* 朱红破幡：挂在高处，是走廊里唯一会飘的红色。数量刻意少 ——
       红色在这条赛道上已经被"可墙跑段"占用了，破幡多了会稀释那个信号。 */
    forSpacing(s, Math.min(e, finiteTotal - 40), 96, 92, (z) => {
      if (!clearAt(z)) return;
      const side = authoredRand() > 0.5 ? 1 : -1;
      anchor("banner", side * (hx - 0.5), TRACK.wallHeight - 1.2, z,
        3.6 + authoredRand(), { yaw: Math.PI / 2, sway: 0.1 });
    });
  }

  /** 生成段装饰（z ≥ 276）。沿用作者段同一条绝对网格与参数区间，
   *  随机量按**块索引**给种子 —— 块独立重建/回收时布局仍然逐次一致。 */
  function placeGeneratedDeco(chunk, s, e, anchor) {
    const genRand = mulberry32(0x66ea ^ Math.imul(chunk.start, 0x9e3779b9));

    forSpacing(s, e - 20, 22, 26, (z) => {
      if (!clearAt(z)) return;
      for (const side of [-1, 1]) {
        anchor("chain", side * (hx - 0.6), TRACK.wallHeight - 0.4, z + genRand() * 3,
          5.5 + genRand() * 3, { lash: true, sway: 0.14 + genRand() * 0.09 });
      }
    });

    /* 每块一条中央钟摆链：生成段没有谱面"拍点"可对齐，用块中点的钟摆
       把大段之间的留白读成节奏。 */
    if (clearAt(s + 48)) {
      anchor("chain", 0, TRACK.wallHeight + 0.7, s + 48, 6.6,
        { gate: true, lash: true, sway: 0.78 });
    }

    forSpacing(s, e - 24, 30, 40, (z) => {
      if (!clearAt(z)) return;
      const ribZ = z + genRand() * 4;
      for (const side of [-1, 1]) {
        anchor("rib", side * (hx + 1.6), 0, ribZ,
          4.2 + genRand() * 1.2, { yaw: Math.PI / 2, tilt: -0.26 * side });
      }
    });

    forSpacing(s, e - 30, 45, 58, (z) => {
      if (!clearAt(z)) return;
      const side = genRand() > 0.5 ? 1 : -1;
      anchor("stele", side * (hx + 2.6), 0, z, 4.2 + genRand() * 1.4,
        { yaw: genRand() * 0.6 - 0.3 });
    });

    forSpacing(s, e - 18, 26, 34, (z) => {
      if (!clearAt(z)) return;
      const side = genRand() > 0.5 ? 1 : -1;
      anchor("rubble", side * (hx - 0.9), 0, z + genRand() * 5,
        1.8 + genRand() * 1.2, { yaw: genRand() * 3 });
    });

    forSpacing(s, e - 40, 96, 92, (z) => {
      if (!clearAt(z)) return;
      const side = genRand() > 0.5 ? 1 : -1;
      anchor("banner", side * (hx - 0.5), TRACK.wallHeight - 1.2, z,
        3.6 + genRand(), { yaw: Math.PI / 2, sway: 0.1 });
    });
  }

  /** 生成段结构剪影（悬板 / 三层高架 / 塔体），参数区间抄作者段常数。 */
  function placeGeneratedStructure(structurePieces, chunk, s, horizon) {
    const genRand = mulberry32(0x5eed ^ Math.imul(chunk.start, 0x9e3779b9));
    /* 悬板：左右交替跨半幅跑道，底面 >5m 不封顶。 */
    for (let i = 0; i < 3; i += 1) {
      const width = 6.8 + genRand() * 1.0;
      const side = (i + Math.floor(chunk.start / CHUNK_SIZE)) % 2 === 0 ? 1 : -1;
      const a = s + i * 32 + genRand() * 6;
      const b = Math.min(horizon, a + 18 + genRand() * 10);
      if (b <= a) continue;
      const x = side * (7.4 + genRand() * 0.8);
      const y = 8.6 + genRand() * 2.0;
      sliced(a, b, 3.5, (p1, p2) => structurePieces.push({
        start: p1, end: p2, width, height: 1.05 + genRand() * 0.4,
        localX: x, localY: y,
      }));
    }
    /* 高架块：三层高度覆盖低中高视差。 */
    for (let i = 0; i < 5; i += 1) {
      const width = 4.4 + genRand() * 1.8;
      const side = genRand() > 0.5 ? 1 : -1;
      const a = s + i * 19 + genRand() * 8;
      const b = Math.min(horizon, a + 12 + genRand() * 18);
      if (b <= a) continue;
      sliced(a, b, 3.5, (p1, p2) => structurePieces.push({
        start: p1, end: p2, width, height: 0.75 + genRand() * 0.35,
        localX: side * (TRACK.visualWidth / 2 + 0.9 + genRand() * 1.1 + width / 2),
        localY: 3.9 + genRand() * 7.2,
      }));
    }
    /* 塔体：每块一座左右交替，和作者段同一外退 1.1m 的规矩。 */
    const side = Math.floor(chunk.start / CHUNK_SIZE) % 2 === 0 ? 1 : -1;
    const tz = s + 48 + (genRand() - 0.5) * 20;
    const depth = 12 + genRand() * 4;
    const width = 5.2 + genRand() * 1.2;
    const height = 5.6 + genRand() * 2.2;
    sliced(Math.max(s, tz - depth * 0.5), Math.min(horizon, tz + depth * 0.5), 3.5,
      (a, b) => structurePieces.push({
        start: a, end: b, width, height,
        localX: side * (TRACK.visualWidth / 2 + width / 2 + 1.1),
        localY: height * 0.5 - 0.25,
      }));
  }

  /** 装配一个 96m 块。 */
  function buildChunk(start) {
    /* 先推进覆盖游标：有限赛道在终点之后的空块也要让 build 循环终止。 */
    builtTo = Math.max(builtTo, start + CHUNK_SIZE);
    const end = start + CHUNK_SIZE;
    /* 有限赛道只建到终点；无尽建满整块（course 已由 ensureTo 按需扩展）。 */
    const horizon = endless ? end : Math.min(end, total);
    if (horizon <= start) return;

    const chunk = {
      start, end: horizon,
      group: new THREE.Group(),
      meshes: [],
      layers: new Map(),
      colliders: [],
      disposed: false,
    };
    chunk.group.name = `parkour-chunk-${start}`;
    group.add(chunk.group);
    chunks.set(start, chunk);
    builtFrom = Math.min(builtFrom, start);

    /* 障碍按 **start 所在块**归属：引导条/警示面前伸 12m、heroSide 红片后伸
       7m 都画在所属块里 —— 块回收时它们已远在镜头后（≥44m），不产生弹跳。 */
    const obstacles = course.filter((o) => o.start >= start && o.start < horizon);
    /* 坑窗口：墙最长 16m，跨块坑的地板/峡谷裁剪要看相邻块。 */
    const rangePits = pits.filter((p) => p.end >= start - 1e-6 && p.start <= horizon + 1e-6);

    /* ── 地板（坑上挖空）──
     * 不做高度变化：跑酷关的纵向自由度全部给跳跃和滑铲，地面再起伏的话，
     * 玩家分不清"我在跳"还是"地面抬起来了"。
     * 坑的位置由 chart.js 的 pitsOf 算 —— 判定（runner）和校验读的是同一个
     * 函数。各算各的话，"看着有地板但掉下去了"这种最难查的错迟早出现。 */
    const decks = [];
    let cut = start;
    for (const pit of rangePits) {
      if (pit.start > cut) decks.push({ start: cut, end: Math.min(horizon, pit.start) });
      cut = Math.max(cut, pit.end);
    }
    if (cut < horizon) decks.push({ start: cut, end: horizon });

    const floorPieces = [];
    for (const deck of decks) {
      sliced(deck.start, deck.end, 3.5, (a, b) => {
        floorPieces.push({
          start: a, end: b, width: TRACK.visualWidth, height: 1.2,
          localX: 0, localY: -0.6,
        });
      });
    }
    const floorMesh = addRouteBoxes("parkour-route-floor", floorPieces, materials.floor, chunk.group);
    floorMesh.receiveShadow = true;
    chunk.meshes.push(floorMesh);

    /* 断口不是“世界消失成纯黑”。参考片里即使角色离开主平台，下面仍能看见
       峡谷底、低层桥面和两侧块体；那些实体参照正是高度与速度的来源。
       玩法上这些 z 仍由 hasFloorAt 判为不可站立，低层只负责视觉连续性。 */
    const canyonPieces = [];
    for (const pit of rangePits) {
      sliced(Math.max(start, pit.start), Math.min(horizon, pit.end), 3.5, (a, b) => {
        canyonPieces.push({
          start: a, end: b, width: TRACK.width * 1.45, height: 1.1,
          localX: 0, localY: -4.65,
        });
      });
    }
    const canyonMesh = addRouteBoxes("parkour-route-canyon-floor", canyonPieces, materials.wall, chunk.group);
    canyonMesh.receiveShadow = true;
    chunk.meshes.push(canyonMesh);

    /* ── 结构剪影 ── */
    const structurePieces = [];
    if (start < AUTHORED_REGION_END) {
      const structureTo = Math.min(horizon, AUTHORED_REGION_END);
      const towers = [
        /* 起跑 0–2s 在参考里是开阔屋顶，只由上方悬板压住天际。旧版 z=10 的
           近塔从第一帧就占掉右半屏，和首个宽墙叠成室内入口，因此移除。 */
        { z: 55, side: 1, depth: 15, width: 6.0, height: 6.8 },
        { z: 101, side: -1, depth: 13, width: 5.2, height: 7.6 },
        { z: 124, side: 1, depth: 12, width: 5.8, height: 5.6 },
        { z: 181, side: -1, depth: 14, width: 6.4, height: 7.2 },
        { z: 211, side: 1, depth: 13, width: 5.4, height: 6.2 },
        { z: 246, side: -1, depth: 14, width: 6.2, height: 7.8 },
      ];
      for (const t of towers) {
        const a = Math.max(start, t.z - t.depth * 0.5);
        const b = Math.min(structureTo, t.z + t.depth * 0.5);
        if (b <= a) continue;
        sliced(a, b, 3.5, (p1, p2) => structurePieces.push({
          start: p1, end: p2, width: t.width, height: t.height,
          /* 旧式 0.42×width 把塔体内沿压进跑道约 0.4m，整条路线因此读成
             连续高墙走廊。参考片的外侧体块和屋顶之间有明确天缝：让内沿始终
             离可见平台边缘 1.1m，保留体量但不再冒充可跑墙面。 */
          localX: t.side * (TRACK.visualWidth / 2 + t.width / 2 + 1.1),
          localY: t.height * 0.5 - 0.25,
        }));
      }
      /* 参考片从 0 秒起几乎每个开放跑段上方都有断裂的悬空楼板。 */
      for (const slab of OVERHEAD_SLABS) {
        sliced(Math.max(start, slab.start), Math.min(structureTo, slab.end), 3.5, (a, b) => {
          structurePieces.push({
            start: a, end: b, width: slab.width, height: slab.height,
            localX: slab.x, localY: slab.y,
          });
        });
      }
      for (const mass of ELEVATED_MASSES) {
        sliced(Math.max(start, mass.start), Math.min(structureTo, mass.end), 3.5, (a, b) => {
          structurePieces.push({
            start: a, end: b, width: mass.width, height: mass.height,
            localX: mass.side * (TRACK.visualWidth / 2 + mass.inset + mass.width / 2),
            localY: mass.y,
          });
        });
      }
    }
    if (endless && horizon > AUTHORED_REGION_END) {
      placeGeneratedStructure(structurePieces, chunk, Math.max(start, AUTHORED_REGION_END), horizon);
    }
    if (structurePieces.length) {
      const structureMesh = addRouteBoxes(
        "parkour-route-reference-masses", structurePieces, materials.structure, chunk.group
      );
      structureMesh.castShadow = true;
      structureMesh.receiveShadow = true;
      chunk.meshes.push(structureMesh);
    }

    /* ── 地面横缝 ──
       每 4 米一道。**这是速度的主要读法**：高速下地面本身是均匀的一片，
       没有参照物时玩家感觉不到自己在动（这条在赛车游戏里是常识）。
       走 LineSegments —— WebGL 线宽恒为 1px，正好当细缝，和 stage.js 一致。
       半开区间 [start, horizon)：块边界处的缝只画一次。 */
    const seamPoints = [];
    const overPit = (z) => pits.some((p) => z >= p.start && z <= p.end);
    const seamA = new THREE.Vector3();
    const seamB = new THREE.Vector3();
    for (let z = start; z < horizon; z += 4) {
      if (overPit(z)) continue;      // 坑上没有地板，缝线画过去会浮在虚空里
      routePoint(-hx, 0.005, z, seamA);
      routePoint(hx, 0.005, z, seamB);
      seamPoints.push(seamA.x, seamA.y, seamA.z, seamB.x, seamB.y, seamB.z);
    }
    /* 有限赛道的终点缝：旧版在 z=total 有一道收尾线，保留。 */
    if (!endless && total >= start && total < horizon && !overPit(total)) {
      routePoint(-hx, 0.005, total, seamA);
      routePoint(hx, 0.005, total, seamB);
      seamPoints.push(seamA.x, seamA.y, seamA.z, seamB.x, seamB.y, seamB.z);
    }
    /* 两条纵向边线。横缝给"走了多远"，边线给"走廊有多宽"——
       缺了边线，靠近侧墙时会失去横向的参照。逐段画，同样跳过坑。 */
    for (const deck of decks) {
      sliced(deck.start, deck.end, 3.5, (a, b) => {
        for (const side of [-1, 1]) {
          const x = side * (hx - 0.35);
          routePoint(x, 0.005, a, seamA);
          routePoint(x, 0.005, b, seamB);
          seamPoints.push(seamA.x, seamA.y, seamA.z, seamB.x, seamB.y, seamB.z);
        }
      });
    }
    const seamMesh = new THREE.LineSegments(
      new THREE.BufferGeometry().setAttribute(
        "position", new THREE.Float32BufferAttribute(seamPoints, 3)
      ),
      new THREE.LineBasicMaterial({ color: 0x0a0a0a, transparent: true, opacity: 0.42 })
    );
    chunk.group.add(seamMesh);
    chunk.meshes.push(seamMesh);

    /* ── 开放平台与局部墙面 ──
       参考片不是两堵连续高墙夹成的管道：普通跑段是开放平台，只有需要墙跑的
       地方才竖起大体量墙面。这里因此只保留低矮护缘，并在谱面的墙段局部升高。 */
    const wallPieces = [];
    for (const deck of decks) {
      for (const side of [-1, 1]) sliced(deck.start, deck.end, 3.5, (a, b) => {
        wallPieces.push({
          start: a, end: b, width: TRACK.wallThickness, height: 0.62,
          localX: side * (TRACK.visualWidth / 2 + TRACK.wallThickness / 2),
          localY: 0.31,
        });
      });
    }
    for (const o of obstacles.filter((item) => item.type === "wall")) {
      /* 高墙只覆盖动作本身和短促的起/落脚预读。旧版前伸 7m 会让相邻墙段
         在 9–12s 连成不间断隧道，参考片却能清楚看到每次墙侧之间的开放缝。 */
      const visibleTail = o.cameraStyle === "heroSide" ? 7.0 : 1.0;
      sliced(Math.max(0, o.start - 2.0), o.end + visibleTail, 2.8, (a, b) => {
        wallPieces.push({
          start: a, end: b, width: TRACK.wallThickness, height: TRACK.wallHeight,
          localX: o.side * (TRACK.width / 2 + TRACK.wallThickness / 2),
          localY: TRACK.wallHeight / 2,
        });
      });
    }
    const wallMesh = addRouteBoxes("parkour-route-walls", wallPieces, materials.wall, chunk.group);
    wallMesh.castShadow = true;
    wallMesh.receiveShadow = true;
    chunk.meshes.push(wallMesh);

    /* ── 障碍 ──
     * 每个障碍的几何**位置直接读 course**，不另算 —— 判定读的是同一个数组。
     * 这是这个模块最重要的一条：几何和判定不可能漂移，因为它们是同一份数据。 */
    const wallPanelPieces = [];

    for (const o of obstacles) {
      if (o.type === "wall") {
        /* ── 可墙跑段：一段**贴墙的朱红薄片** ──
         *
         * 为什么是贴墙薄片而不是凸出块：见 TRACK.panelThickness 的注释。
         * 玩家跑的面（墙的长面）和视线平行，凸出块从正面看只有 0.5m 的
         * 端面 —— 而薄片把红色画在墙上，从正面看就是墙面上的一段红。
         * 0.06m 的厚度只是为了防止和墙 z-fighting，肉眼几乎无感。 */
        const wallFace = o.side * (TRACK.width / 2);       // 墙面内表面 x = ±4.5
        const panelX = o.side * (TRACK.width / 2 - TRACK.panelThickness / 2);
        /* 高度 4.6m、底面抬到 0.5m。墙跑时角色抬升到 1.35m，贴墙的脚在
           1.35m 一带 —— 红面必须把那个高度整个包住，否则会出现
           "脚踩在红面下面的灰墙上"的画面。 */
        const panelEnd = o.cameraStyle === "heroSide" ? o.end + 7.0 : o.end;
        sliced(o.start, panelEnd, 2.2, (a, b) => {
          wallPanelPieces.push({
            start: a, end: b, width: TRACK.panelThickness, height: 4.6,
            localX: panelX, localY: 0.5 + 4.6 / 2, overlap: 0.06,
          });
        });

        /* 弯道会遮住侧墙的近端，所以在真正的墙跑段前铺一条低矮朱红引导带。
           它不是可跑墙面，只负责提前告诉玩家“下一段在这边”；输入本来就能
           提前缓存，视觉提示和判定窗口因此保持一致。 */
        sliced(Math.max(0, o.start - 12), o.start, 2.2, (a, b) => {
          wallPanelPieces.push({
            start: a, end: b, width: TRACK.panelThickness + 0.015, height: 0.62,
            localX: panelX - o.side * 0.012, localY: 1.05, overlap: 0.06,
          });
        });
        /* 三道贴地短条从跑道中线逐渐指向目标墙。即便侧墙被弯角挡住，
           玩家也能先在正前方读到红色和方向，不会到了坑口才突然看见墙。 */
        for (let cue = 0; cue < 3; cue += 1) {
          const a = o.start - 7 + cue * 2.15;
          wallPanelPieces.push({
            start: a, end: a + 0.52, width: 3.4, height: 0.075,
            localX: o.side * (0.95 + cue * 0.48), localY: 0.055, overlap: 0,
          });
        }

        /* ── phantom 碰撞体 ──
         * 玩家贴墙的位置由它决定，它**没有几何**（红片是贴墙的薄片）。
         *
         * WallRunner 的契约：把角色推到 (最近的面 + standoff)，角色始终在
         * **走廊中心侧**抱着盒子 —— 它永远不会绕到盒子的墙外那一侧。
         * 所以要让脚踩在墙面上（x = ±4.5），盒子面向走廊的那个面必须
         * **沉到墙面之后 standoff**：
         *
         *     面 = side×(墙面 + standoff)   → 角色 = 面 − side×standoff = 墙面
         *
         * standoff 直接读 wallrun 的默认值，不另写一份。
         */
        /* **wallFace 已经带符号**（上面一行：o.side × 半宽）。
           所以这里只加 side×standoff，不能再乘一次 o.side ——
           第一版乘了，符号被翻回去：左墙（side=−1）的面算成 +4.22，
           碰撞体跑到右墙，墙跑按 ← 却奔向右边（用户报的"左右相反"）。
           WALL_FOOT_OFFSET 是 30° 倾斜的脚贴墙补偿（见常量注释）：
           面多外退一段，角色中心离墙 r×sin30°，脚底正好踩在墙面上。 */
        const faceX = wallFace + o.side * (WALLRUN_DEFAULTS.standoff + WALL_FOOT_OFFSET);
        chunk.colliders.push({
          kind: "box",
          x: faceX + o.side * 0.05,         // 盒子中心 = 面向走廊的面 + 半宽（朝墙外）
          z: o.start + o.length / 2,
          hx: 0.05,
          hz: o.length / 2,
          yaw: 0,
        });
        continue;
      }

      /* 荡链段本体是断开的桥面，坑已经由 pitsOf(course) 挖好；可见几何是
         后面资源层里那根和玩法进度同步的链，不能再误画成翻越台。 */
      if (o.type === "swing") continue;

      if (o.type === "low") {
        /* 膝滑爆发先用贴地红条做节奏预告，再落到下面真实的低梁几何。
           旧版在这里 continue，导致强制判定存在、实体障碍却完全没画出来。 */
        if (o.motion === "dash") {
          for (let cue = 0; cue < 3; cue += 1) {
            const a = o.start - 5.0 + cue * 1.65;
            wallPanelPieces.push({
              start: a, end: a + 0.42, width: TRACK.visualWidth * 0.62,
              height: 0.055, localX: 0, localY: 0.04, overlap: 0,
            });
          }
        }
        /* 低梁：横跨全宽的横梁，底面在 clearance 高度。
           梁本身从 clearance 一直长到墙顶 —— 只做一根细梁的话，
           玩家会以为可以从上面跳过去（而实际判定是"必须滑铲"）。
           几何要把"只能从下面过"这件事说清楚。 */
        const height = TRACK.wallHeight - o.clearance;
        const beam = new THREE.Mesh(
          new THREE.BoxGeometry(TRACK.width, height, o.depth),
          materials.beam
        );
        const mid = o.start + o.depth / 2;
        sampleRoute(mid, routeFrame);
        routePoint(0, o.clearance + height / 2, mid, beam.position, routeFrame);
        beam.rotation.set(-routeFrame.pitch, routeFrame.yaw, 0, "YXZ");
        beam.castShadow = true;
        beam.receiveShadow = true;
        chunk.group.add(beam);
        chunk.meshes.push(beam);

        /* 底缘的朱红警示条。玩家要读的是**底面在哪**（那决定他能不能过），
           所以红条贴在底缘，不是贴在梁中间。 */
        const strip = new THREE.Mesh(
          new THREE.BoxGeometry(TRACK.width + 0.02, 0.22, o.depth + 0.02),
          materials.warn
        );
        routePoint(0, o.clearance + 0.11, mid, strip.position, routeFrame);
        strip.rotation.set(-routeFrame.pitch, routeFrame.yaw, 0, "YXZ");
        chunk.group.add(strip);
        chunk.meshes.push(strip);

        /* 水平底缘在追尾透视里仍会被压成细线；再加一块正对来路的竖直
           朱红横梁面，明确显示“上方封死、从 0.95m 缝隙滑过去”。 */
        const gateFace = new THREE.Mesh(
          new THREE.BoxGeometry(
            TRACK.width + 0.02,
            LOW_GATE_WARNING_FACE.height,
            LOW_GATE_WARNING_FACE.depth
          ),
          materials.warn
        );
        const faceDistance = o.start - LOW_GATE_WARNING_FACE.lead;
        routePoint(
          0,
          o.clearance + LOW_GATE_WARNING_FACE.height * 0.5,
          faceDistance,
          gateFace.position,
          routeFrame
        );
        gateFace.rotation.set(-routeFrame.pitch, routeFrame.yaw, 0, "YXZ");
        gateFace.name = "parkour-low-gate-warning-face";
        chunk.group.add(gateFace);
        chunk.meshes.push(gateFace);
        continue;
      }

      /* 逐帧重看参考 0.8–1.3s 后确认：首个攀越点不是中线小箱，而是几乎
         横贯整幅屋顶的矮墙，角色必须正面收膝上台。旧版 28% 宽度在远景只剩
         一只小盒子，也让 pk_climb 看起来像普通跳。首台扩到 92%，后两次
         快速翻越保持 82%，以宽度差表达“攀上墙沿”与“跨过台沿”。 */
      const blockWidth = TRACK.width * (o.motion === "climb" ? 0.92 : 0.82);
      const blockDepth = o.depth;
      const block = new THREE.Mesh(
        new THREE.BoxGeometry(blockWidth, o.clearance, blockDepth),
        materials.block
      );
      const mid = o.start + o.depth / 2;
      sampleRoute(mid, routeFrame);
      routePoint(0, o.clearance / 2, mid, block.position, routeFrame);
      block.rotation.set(-routeFrame.pitch, routeFrame.yaw, 0, "YXZ");
      block.castShadow = true;
      block.receiveShadow = true;
      chunk.group.add(block);
      chunk.meshes.push(block);

      // 顶缘红条。同上：玩家要读的是顶面在哪
      const cap = new THREE.Mesh(
        new THREE.BoxGeometry(blockWidth + 0.02, 0.22, blockDepth + 0.02),
        materials.warn
      );
      routePoint(0, o.clearance - 0.11, mid, cap.position, routeFrame);
      cap.rotation.set(-routeFrame.pitch, routeFrame.yaw, 0, "YXZ");
      chunk.group.add(cap);
      chunk.meshes.push(cap);

      /* 正对玩家的朱红警示面。旧版只有上面的水平 cap，从追尾视角几乎
         完全侧立不可见，造成“空地上突然判 Miss”的假象。 */
      const warningFace = new THREE.Mesh(
        new THREE.BoxGeometry(blockWidth + 0.02, VAULT_WARNING_FACE.height, VAULT_WARNING_FACE.depth),
        materials.warn
      );
      const faceDistance = o.start - VAULT_WARNING_FACE.lead;
      routePoint(0, o.clearance * 0.52, faceDistance, warningFace.position, routeFrame);
      warningFace.rotation.set(-routeFrame.pitch, routeFrame.yaw, 0, "YXZ");
      warningFace.name = "parkour-vault-warning-face";
      chunk.group.add(warningFace);
      chunk.meshes.push(warningFace);
    }

    if (wallPanelPieces.length) {
      const wallPanelMesh = addRouteBoxes("parkour-route-wall-panels", wallPanelPieces, materials.wallRun, chunk.group);
      wallPanelMesh.castShadow = true;
      wallPanelMesh.receiveShadow = true;
      chunk.meshes.push(wallPanelMesh);
    }

    /* ── 装饰 ── */
    const layers = new Map();
    names.forEach((name, i) => {
      if (!baked[i]) return;
      const spec = PROPS[name];
      const mesh = new THREE.InstancedMesh(
        baked[i].geometry, propMaterials[`${name}:${spec.color}`], spec.capacity
      );
      mesh.name = `parkour-prop-${name}`;
      mesh.count = 0;
      /* 不投影。理由和 highway-props 完全一样：阴影框按整条赛道撑开时，
         贴图密度低到一根链子只占几个 texel，糊开就是地上一团墨渍。
         这些件全部悬在头顶或贴在墙外，本来也不该在跑道正中留影子。 */
      mesh.castShadow = false;
      mesh.receiveShadow = false;
      // 赛道很长，静态包围球会让整层在远端被误剔除
      mesh.frustumCulled = false;
      chunk.group.add(mesh);
      chunk.meshes.push(mesh);
      layers.set(name, { mesh, anchors: [], capacity: spec.capacity });
    });
    chunk.layers = layers;

    /** 记一个装饰挂点。超出容量直接丢（并在装配末尾报一次总数，见下）。 */
    const anchor = (name, x, y, z, size, opts = {}) => {
      const slot = layers.get(name);
      if (!slot || slot.anchors.length >= slot.capacity) return false;
      slot.anchors.push({
        type: name,
        x, y, z, size,
        yaw: opts.yaw ?? 0,
        tilt: opts.tilt ?? 0,
        phase: slot.anchors.length * 1.37,
        sway: opts.sway ?? 0,
        lash: opts.lash ?? false,
        gate: opts.gate ?? false,
        interactive: opts.interactive ?? false,
        start: opts.start,
        end: opts.end,
      });
      everPlaced[name] += 1;
      return true;
    };

    const decoTo = Math.min(horizon, AUTHORED_REGION_END);
    if (start < decoTo) placeAuthoredDeco(chunk, start, decoTo, anchor);
    if (endless && horizon > AUTHORED_REGION_END) {
      placeGeneratedDeco(chunk, Math.max(start, AUTHORED_REGION_END), horizon, anchor);
    }

    /* 滑铲骨门（作者段与生成段共用）：每个滑铲点前用一对内扣肋骨收成
       “骨门”。障碍不再是凭空悬着的灰盒，而是从场景资产长出来的一段压迫隧道。 */
    for (const o of obstacles.filter((item) => item.type === "low" && item.motion !== "dash")) {
      for (const side of [-1, 1]) {
        anchor("rib", side * (hx + 0.45), 0, o.start - 2.4,
          4.8, { yaw: Math.PI / 2, tilt: -0.43 * side });
      }
    }

    /* 容量体检。**装满了就是丢件了** —— 静默丢弃是这条管线上踩过的坑，
       所以在这里直接说出来，而不是等谁某天发现"后半段没装饰"。 */
    for (const [name, slot] of layers) {
      if (slot.anchors.length >= slot.capacity) {
        console.warn(`[parkour] 块 ${start} 的 ${name} 装饰已达容量上限 ${slot.capacity}，后面的会被丢掉`);
      }
    }

    /* 先写一次矩阵：否则实例在下一帧 animate 之前全部是单位阵（挤在原点）。 */
    renderChunkLayers(chunk, 0, 0);
  }

  /**
   * 谱面与几何的按需推进。主循环每帧调用，参数传 runner.distance + BUILD_AHEAD。
   */
  function ensureTo(distance) {
    if (endless) {
      /* 谱面先续到 geometry 之后 —— 块内障碍几何（引导条、红片）只会
         引用 course 里已存在的障碍。 */
      generator.ensureTo(distance + CHUNK_SIZE);
      pits = pitsOf(course);
      total = course.length ? course[course.length - 1].end + (chart.runOut ?? 0) : finiteTotal;
    }

    /* 参数 distance 是**建到哪**（= runner.distance + BUILD_AHEAD），
       回收阈值要按 runner 里程算，所以先扣回 BUILD_AHEAD。
       第一版忘了扣：启动 ensureTo(220) 就把 0–96m 的块当"身后"收掉了，
       起跑段整块消失，屏幕全黑。 */
    const runnerDistance = distance - BUILD_AHEAD;

    /* ── 回收 ── */
    for (const [start, chunk] of chunks) {
      if (!chunk.disposed && chunk.end < runnerDistance - BUILD_BEHIND) {
        disposeChunk(chunk);
        chunks.delete(start);
      }
    }
    if (chunks.size === 0) {
      /* 全部回收（R 重开或大回退）：从头重建。作者段装饰的 RNG 一起重置，
         保证"每次刷新长一样"这条规矩在重开后仍然成立。 */
      builtFrom = Infinity;
      builtTo = 0;
      authoredRand = mulberry32(0x9a17);
      steleSide = 1;
    } else {
      builtFrom = Math.min(...chunks.keys());
    }

    /* ── 前端补洞：runner 往回瞬移（shots 采样 / 调试）时，已回收的
       前端块按需重建。作者段装饰的 RNG 已走到中段，补建块的抖动会和
       首建时不同 —— 这是调试路径，正常游玩永远只往前走；R 重开走
       上面的全清分支，重开后的赛道与上次逐件一致。 */
    const neededLow = Math.max(0,
      Math.floor((runnerDistance - BUILD_BEHIND - CHUNK_SIZE) / CHUNK_SIZE) * CHUNK_SIZE);
    /* builtFrom 为 Infinity = 刚才全清、从 0 重建（上面已把 builtTo 归 0，
       由下面的向前建循环负责）；这里只补"存活区间前端"的洞。 */
    while (Number.isFinite(builtFrom) && builtFrom > neededLow) {
      buildChunk(builtFrom - CHUNK_SIZE);
    }

    /* ── 向前建 ── */
    while (builtTo < distance) {
      buildChunk(builtTo);
    }
  }

  /* 启动即建到需要的位置：有限赛道一次建完（和旧版一致），无尽只建前 220m。 */
  ensureTo(endless ? BUILD_AHEAD : finiteTotal + BUILD_AHEAD);

  /**
   * 悬挂件的摆动。每帧调用。
   *
   * time **必须从外面传**，不在这里读 performance.now()：那样这一层就
   * 无法被无头脚本驱动到确定的时刻，也就没法写"它到底动没动"的判据。
   * 这条和 stage.js 的 animate() 是同一句话，同一个教训。
   */
  function animate(time, distance = 0) {
    for (const chunk of chunks.values()) {
      if (chunk.disposed) continue;
      renderChunkLayers(chunk, time, distance);
    }
  }

  /**
   * 水平边界。跑酷关**没有障碍推出** —— 低梁和路障的判定是高度比较，
   * 侧墙的碰撞由 WallRunner 自己处理。这里只夹横向，防止玩家跑出走廊。
   */
  function clampLateral(position, bodyRadius = 0.55) {
    const limit = TRACK.width / 2 - bodyRadius;
    position.x = THREE.MathUtils.clamp(position.x, -limit, limit);
  }

  /**
   * 这个 z 处脚下有没有地板。**墙跑段的坑就是靠它判失败的** ——
   * 玩家没在墙上、又走到坑上方，就是掉下去。
   *
   * 单独一个函数而不是在 runner 里现算：坑的位置是**几何**决定的
   * （由 course 里的墙段派生），判定必须读同一份，否则会出现
   * "看着有地板但掉下去了"这种最难查的错。
   */
  function hasFloorAt(z) {
    return !pits.some((p) => z >= p.start && z <= p.end);
  }

  function activeColliders() {
    const out = [];
    for (const chunk of chunks.values()) {
      if (!chunk.disposed) out.push(...chunk.colliders);
    }
    return out;
  }

  function dispose() {
    for (const chunk of chunks.values()) disposeChunk(chunk);
    chunks.clear();
    threeScene.remove(group);
    threeScene.background = previousBackground;
    threeScene.fog = previousFog;
    for (const m of Object.values(materials)) m.dispose();
    for (const m of Object.values(propMaterials)) m.dispose();
  }

  /** 诊断用：每类装饰累计放了几件（含已回收的块）。 */
  function propCounts() {
    return { ...everPlaced };
  }

  return {
    group, course, chart,
    get colliders() { return activeColliders(); },
    get total() { return total; },
    get pits() { return pits; },
    ensureTo, animate, clampLateral, hasFloorAt, dispose, propCounts,
    routePoint, sampleRoute, chainGates,
  };
}
