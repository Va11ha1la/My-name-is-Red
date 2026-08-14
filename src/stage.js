import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";

/**
 * 通用场景装配器。
 *
 * 一个场景 = 一份数据（`src/scenes/*.js` 的 spec），这里只负责把它变成
 * three.js 对象 + 碰撞体。8 个场景共用这一份代码 —— 复制 8 份 arena.js
 * 是这条管线上最容易犯的错，因为「同一份内容两处维护必然漂移」。
 *
 * 资产来自「概念图 → 单体图 → Tripo 图生 3D」这条路，完整工作流见
 * `0工作流整理/场景资产从概念图到可玩场景.md`。
 *
 * ── 三条贯穿所有场景的取舍 ──
 *
 * 1. **地面从不生成。** 圆盘、方庭、长条桥面、阶梯都是程序化几何：
 *    精确尺寸、干净 UV、一行碰撞。图生 3D 只会给 UV 一团的壳。
 *
 * 2. **缩放在运行时按包围盒重算**，不吃 measure-props.mjs 打印的常量。
 *    那份常量是给人看的判据；让代码依赖它，重生一次资产就静默错位。
 *
 * 3. **丢掉生成的 albedo。** npr.js 把非红像素量化成五级墨/纸，
 *    Tripo 烘的贴图整体偏暗，乘上基色会让件读成深灰而地面是纸白，
 *    三色板直接破了。表面细节由几何的深度边缘给。
 */

/* 三色板。RED 与 npr.js 的 uRed 同值，保证走三色化的留红分支。 */
export const PALETTE = {
  STONE: 0xd8d3ca,     // 纸白石材，比地面 0xdad5cc 略深，件能从地面上读出来
  RED: 0xe0301e,
  BONE: 0xe8e4dc,      // 骨头，比石材再白一点
  /* 概念图里的「黑」物件在引擎里**不能真用黑**。
     scene.background 是 0x0a0a0a，纯黑件会被量化到最暗档、和背景糊在一起。
     用中灰：npr.js 的 q = floor(lum*5+0.5)/5，这个亮度稳定落在 0.4~0.6 档，
     读出来是中灰，和背景分得开。 */
  /* 实测反复调过：0x565248 太暗 —— 背光面只吃到半球光的地面色 0x1a1a1a，
     lum 落进最暗档被量化成墨色，整根碑读成纯黑，和背景糊在一起。
     0x9a9488 的背光面才稳定落在第二、三档，读出来是中灰。 */
  DARK: 0x9a9488,
  IRON: 0x8f8a80,      // 铁件，介于石与暗之间
};

const rad = (deg) => (deg * Math.PI) / 180;

/** 固定种子的随机。场景装饰每次刷新必须长一样 —— 布局不该是随机的。 */
function mulberry32(seed) {
  return function () {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 实例的世界位置：支持极坐标（bearing/radius）和直角坐标（x/z）两种写法。
 *  bearing 0 = +Z（默认镜头方向，场地正面），顺时针增大，90 = +X（右）。
 *  方庭和长条桥面用直角坐标自然得多，圆场地用极坐标自然得多，所以两种都留。 */
export function instancePosition(item) {
  if (item.x !== undefined || item.z !== undefined) {
    return new THREE.Vector3(item.x ?? 0, 0, item.z ?? 0);
  }
  const b = rad(item.bearing ?? 0);
  const r = item.radius ?? 0;
  return new THREE.Vector3(Math.sin(b) * r, 0, Math.cos(b) * r);
}

/**
 * 实例绕 Y 的朝向。
 *   center  宽面朝场心 —— 断墙当掩体、鸟居当门框，都要正对中央
 *   tangent 盘面沿切向 —— 红环、破旗这类薄片背景件，正对玩家
 *   raw     直接用 yaw（默认）
 * yaw 在前两种模式下是叠加的微调量，不是绝对角。
 */
export function orientYaw(item) {
  const base = rad(item.bearing ?? 0);
  const tweak = item.yaw ?? 0;
  if (item.orient === "center") return base + Math.PI + tweak;
  if (item.orient === "tangent") return base + Math.PI / 2 + tweak;
  return tweak;
}

/* ------------------------------------------------------------------ 地面 */

/**
 * 地面的水平边界与高度查询。
 * 每种地面都要回答两个问题：玩家能走到哪（clamp）、脚该在多高（heightAt）。
 */
function makeGroundLogic(ground) {
  const margin = ground.margin ?? 0.9;

  switch (ground.kind) {
    case "rect": {
      const hx = ground.halfX;
      const hz = ground.halfZ;
      return {
        clamp(position, bodyRadius) {
          const lx = hx - margin - bodyRadius;
          const lz = hz - margin - bodyRadius;
          position.x = THREE.MathUtils.clamp(position.x, -lx, lx);
          position.z = THREE.MathUtils.clamp(position.z, -lz, lz);
        },
        heightAt: () => 0,
      };
    }

    case "steppedDisc": {
      // steps 由外到内，每层给 radius（该层外缘）和 height（该层台面高度）
      const steps = [...ground.steps].sort((a, b) => b.radius - a.radius);
      return {
        clamp(position, bodyRadius) {
          const limit = ground.radius - margin - bodyRadius;
          const dist = Math.hypot(position.x, position.z);
          if (dist > limit && dist > 1e-5) {
            const k = limit / dist;
            position.x *= k;
            position.z *= k;
          }
        },
        heightAt(x, z) {
          const dist = Math.hypot(x, z);
          // 从外往内找第一个「还没进去」的层，进不去就用更内层的高度
          let height = steps[0]?.height ?? 0;
          for (const step of steps) {
            if (dist <= step.radius) height = step.height;
          }
          return height;
        },
      };
    }

    case "disc":
    case "plain":
    default: {
      return {
        clamp(position, bodyRadius) {
          const limit = ground.radius - margin - bodyRadius;
          const dist = Math.hypot(position.x, position.z);
          if (dist > limit && dist > 1e-5) {
            const k = limit / dist;
            position.x *= k;
            position.z *= k;
          }
        },
        heightAt: () => 0,
      };
    }
  }
}

/** 地面装饰线。全部走 LineSegments —— WebGL 线宽恒为 1px，正好当细缝。 */
function buildGroundLines(ground, group) {
  const decor = ground.decor;
  if (!decor || decor.kind === "none") return;

  const rand = mulberry32(decor.seed ?? 0x5eed);
  const points = [];
  const y = 0.004;

  if (decor.kind === "radial") {
    // 放射裂缝。也是「原地转身」唯一的朝向参照（原来 GridHelper 干这活）
    const focus = decor.focus ?? { x: 0, z: 0 };
    const count = decor.count ?? 26;
    for (let i = 0; i < count; i += 1) {
      const angle = (i / count) * Math.PI * 2 + rand() * 0.16;
      const reach = ground.radius * (0.35 + rand() * 0.6);
      let x = focus.x;
      let z = focus.z;
      for (let s = 1; s <= 3; s += 1) {
        const r = (reach * s) / 3;
        const jitter = (rand() - 0.5) * 0.5;
        const nx = focus.x + Math.sin(angle + jitter * 0.12) * r;
        const nz = focus.z + Math.cos(angle + jitter * 0.12) * r;
        points.push(x, y, z, nx, y, nz);
        x = nx;
        z = nz;
      }
    }
  } else if (decor.kind === "tiles") {
    // 石板拼缝 / 桥面横缝
    const step = decor.step ?? 2.2;
    const hx = ground.halfX ?? ground.radius;
    const hz = ground.halfZ ?? ground.radius;
    for (let x = -hx; x <= hx + 1e-6; x += step) {
      points.push(x, y, -hz, x, y, hz);
    }
    for (let z = -hz; z <= hz + 1e-6; z += step) {
      points.push(-hx, y, z, hx, y, z);
    }
  } else if (decor.kind === "sandRings") {
    // 枯山水的耙纹：绕每块石头的同心圆
    for (const center of decor.centers ?? []) {
      const rings = decor.rings ?? 5;
      for (let i = 1; i <= rings; i += 1) {
        const r = (center.r ?? 1.2) + i * (decor.spacing ?? 0.42);
        const segments = 64;
        for (let s = 0; s < segments; s += 1) {
          const a0 = (s / segments) * Math.PI * 2;
          const a1 = ((s + 1) / segments) * Math.PI * 2;
          points.push(
            center.x + Math.sin(a0) * r, y, center.z + Math.cos(a0) * r,
            center.x + Math.sin(a1) * r, y, center.z + Math.cos(a1) * r
          );
        }
      }
    }
  } else if (decor.kind === "scatter") {
    // 雪面风纹 / 盐滩龟裂：散布的折线
    const count = decor.count ?? 18;
    const span = decor.span ?? ground.radius;
    for (let i = 0; i < count; i += 1) {
      let x = (rand() - 0.5) * span * 2;
      let z = (rand() - 0.5) * span * 2;
      let angle = rand() * Math.PI * 2;
      for (let s = 0; s < 4; s += 1) {
        angle += (rand() - 0.5) * 1.1;
        const len = 1.2 + rand() * 3.2;
        const nx = x + Math.sin(angle) * len;
        const nz = z + Math.cos(angle) * len;
        points.push(x, y, z, nx, y, nz);
        x = nx;
        z = nz;
      }
    }
  }

  if (!points.length) return;
  const lines = new THREE.LineSegments(
    new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute(points, 3)),
    new THREE.LineBasicMaterial({
      color: decor.color ?? 0x0a0a0a,
      transparent: true,
      opacity: decor.opacity ?? 0.7,
    })
  );
  group.add(lines);

  /* 主裂缝：窄面片才有厚度感，1px 线在概念图那种粗缝上读不出来。
     宽度必须小 —— 第一版 0.16m 宽、过圆心的整条，实拍是横穿场地的大黑 X，
     把放射细线全压住了。 */
  const mainMat = new THREE.MeshBasicMaterial({ color: decor.color ?? 0x0a0a0a });
  for (const crack of decor.mainCracks ?? []) {
    const length = crack.length;
    const strip = new THREE.Mesh(new THREE.PlaneGeometry(crack.width ?? 0.055, length), mainMat);
    strip.rotation.x = -Math.PI / 2;
    strip.rotation.z = crack.angle;
    const from = crack.from ?? decor.focus ?? { x: 0, z: 0 };
    // 面片中心对齐，往外推半条长度，才是「从起点裂出去」
    strip.position.set(
      from.x + Math.sin(crack.angle) * (length / 2),
      0.006,
      from.z + Math.cos(crack.angle) * (length / 2)
    );
    group.add(strip);
  }
}

function buildGround(ground, group) {
  const material = new THREE.MeshStandardMaterial({
    color: ground.color ?? 0xdad5cc,
    roughness: 0.95,
    metalness: 0,
  });
  const thickness = ground.thickness ?? 1.2;

  if (ground.kind === "rect") {
    const deck = new THREE.Mesh(
      new THREE.BoxGeometry(ground.halfX * 2, thickness, ground.halfZ * 2),
      material
    );
    deck.position.y = -thickness / 2;
    deck.receiveShadow = true;
    deck.castShadow = true;
    group.add(deck);
  } else if (ground.kind === "steppedDisc") {
    /* 下沉式阶梯：**每一级必须是环，不能是实心圆柱。**
       第一版由外到内堆实心圆柱，最外那个（半径 16、顶面 1.8m）是个实心盘，
       把整个中心填满了 —— 中心台面在它内部 1.8m 处，角色直接埋在石头里，
       画面上只剩一条地平线。布局校验查不出这个，它只查平面布局不查几何体。

       正确做法：每级画一个平环当台面 + 一圈立面当踏面，
       最内一级才是完整圆盘。 */
    const steps = [...ground.steps].sort((a, b) => b.radius - a.radius);
    for (let i = 0; i < steps.length; i += 1) {
      const outerR = steps[i].radius;
      const innerR = steps[i + 1]?.radius ?? 0;
      const h = steps[i].height;

      const top = new THREE.Mesh(
        innerR > 0
          ? new THREE.RingGeometry(innerR, outerR, 72)
          : new THREE.CircleGeometry(outerR, 72),
        material
      );
      top.rotation.x = -Math.PI / 2;
      top.position.y = h;
      top.receiveShadow = true;
      group.add(top);

      // 踏面立墙：从这一级降到下一级。两面都要可见 —— 从坑里往外看是内表面
      const nextH = steps[i + 1]?.height ?? h;
      const rise = h - nextH;
      if (innerR > 0 && rise > 1e-4) {
        const riser = new THREE.Mesh(
          new THREE.CylinderGeometry(innerR, innerR, rise, 72, 1, true),
          new THREE.MeshStandardMaterial({
            color: ground.color ?? 0xdad5cc,
            roughness: 0.95,
            metalness: 0,
            side: THREE.DoubleSide,
          })
        );
        riser.position.y = nextH + rise / 2;
        riser.receiveShadow = true;
        riser.castShadow = true;
        group.add(riser);
      }
    }

    // 最外一圈的外裙，给整座祭坛一个可见的厚度
    const skirtTop = steps[0].height;
    const skirt = new THREE.Mesh(
      new THREE.CylinderGeometry(steps[0].radius, steps[0].radius, thickness + skirtTop, 72, 1, true),
      material
    );
    skirt.position.y = skirtTop - (thickness + skirtTop) / 2;
    skirt.castShadow = true;
    group.add(skirt);
  } else if (ground.kind === "plain") {
    const deck = new THREE.Mesh(new THREE.CircleGeometry(ground.radius * 1.6, 96), material);
    deck.rotation.x = -Math.PI / 2;
    deck.receiveShadow = true;
    group.add(deck);
  } else {
    const deck = new THREE.Mesh(
      new THREE.CylinderGeometry(ground.radius, ground.radius * 1.03, thickness, 72),
      material
    );
    deck.position.y = -thickness / 2;
    deck.receiveShadow = true;
    deck.castShadow = true;
    group.add(deck);
  }

  /* 外圈暗墙。开阔场地（雪原、盐滩）没有天然边界，而且**地平线会是一条硬直线**，
     镜头一转就露馅。一圈暗色筒壁同时解决这两件事：给玩家一个视觉边界，
     并把地平线藏掉。 */
  if (ground.wall) {
    const wall = new THREE.Mesh(
      new THREE.CylinderGeometry(
        ground.wall.radius ?? ground.radius * 1.5,
        ground.wall.radius ?? ground.radius * 1.5,
        ground.wall.height ?? 26,
        72,
        1,
        true
      ),
      new THREE.MeshStandardMaterial({
        color: ground.wall.color ?? 0x121212,
        roughness: 1,
        metalness: 0,
        side: THREE.BackSide,
      })
    );
    wall.position.y = (ground.wall.height ?? 26) / 2 - 1;
    group.add(wall);
  }

  buildGroundLines(ground, group);
}

/* ------------------------------------------------------------------ 场景件 */

/**
 * 把一件资产做成「基准维 = 1 米、底面贴 y=0、水平居中」的模板。
 * 之后实例只要 scale.setScalar(目标尺寸) 就是准的。
 */
function makeTemplate(source, spec) {
  const inner = source;
  if (spec.squashZ && spec.squashZ !== 1) inner.scale.z *= spec.squashZ;

  inner.updateWorldMatrix(true, true);
  let box = new THREE.Box3().setFromObject(inner);
  const size = box.getSize(new THREE.Vector3());

  const basisValue = spec.basis === "width" ? Math.max(size.x, size.z) : size.y;
  const unit = basisValue > 1e-6 ? 1 / basisValue : 1;
  inner.scale.multiplyScalar(unit);

  inner.updateWorldMatrix(true, true);
  box = new THREE.Box3().setFromObject(inner);
  const center = box.getCenter(new THREE.Vector3());
  inner.position.x -= center.x;
  inner.position.z -= center.z;
  inner.position.y -= box.min.y;

  inner.traverse((o) => {
    if (!o.isMesh) return;
    o.castShadow = true;
    o.receiveShadow = true;
    o.material = o.material.clone();
    o.material.map = null;      // 见文件头第 3 条
    o.material.color = new THREE.Color(spec.color ?? PALETTE.STONE);
    o.material.metalness = 0;
    o.material.roughness = 0.95;
  });

  inner.updateWorldMatrix(true, true);
  const template = new THREE.Group();
  template.add(inner);
  template.userData.unitSize = new THREE.Box3().setFromObject(inner).getSize(new THREE.Vector3());
  return template;
}

/** 不需要建模的背景件：正对相机的扁圆（月亮、红日）。 */
function makeBillboard(item) {
  const mesh = new THREE.Mesh(
    new THREE.CircleGeometry(0.5, 64),
    new THREE.MeshBasicMaterial({ color: item.color ?? PALETTE.BONE })
  );
  mesh.userData.billboard = true;
  return mesh;
}

/* ------------------------------------------------------------------ 装配 */

/**
 * 装配一个场景。
 *
 * 返回值就是这一间房对外的全部接口：
 *   resolve(pos, r)           水平推出障碍并夹进边界（玩家和敌人共用）
 *   groundHeightAt(pos, dt)   带平滑的高度，**只给玩家**（平滑状态只有一份）
 *   groundHeightRaw(x, z)     无平滑的高度，给敌人和门
 *   edgeAnchor(bearing)       地面边缘朝向场心的锚点，门摆在这里
 *   faceCamera(camera)        背景圆面转向相机
 */
export async function buildStage(threeScene, spec, onProgress) {
  const group = new THREE.Group();
  group.name = `stage:${spec.id}`;
  threeScene.add(group);

  buildGround(spec.ground, group);

  /* 加载这个场景用到的资产。同一个 glb 在多个场景里复用，
     所以 key 是 spec 里的名字，file 才是文件名。 */
  const loader = new GLTFLoader();
  const names = Object.keys(spec.props ?? {});
  let done = 0;
  const sources = await Promise.all(
    names.map((name) =>
      loader.loadAsync(`/models/props/${spec.props[name].file}`).then((gltf) => {
        done += 1;
        onProgress?.(done / names.length);
        return gltf.scene;
      })
    )
  );

  const templates = {};
  names.forEach((name, i) => {
    templates[name] = makeTemplate(sources[i], spec.props[name]);
  });

  const colliders = [];
  const billboards = [];
  /* 可被玩法系统引用的场景地标。出口、镜头和特效必须挂在同一个实际资产上，
     不能再各自凭 bearing 猜一个“差不多”的位置。 */
  const landmarks = new Map();
  /* 会摆动的件。spec 里写 sway 就进这个表，每帧由 animate() 重算旋转。
     悬挂物（钟、铁链、布幔）静止不动时最出戏 —— 它们**明显**该受重力和风，
     一动不动等于告诉玩家「这是贴在空气里的画」。 */
  const swayers = [];

  /* 地面逻辑必须在摆件**之前**建好：件要坐在脚下那一级台面上，不是坐在 y=0。
     第一版把它建在循环之后、只用来做碰撞，于是阶梯场景里外圈的件全被埋进
     台阶里 —— 火盆架埋了 1.8m 只剩碗口，看着像张小红桌子。
     平地场景 heightAt 恒为 0，所以这个 bug 被前七个场景整整掩盖了七次。 */
  const logic = makeGroundLogic(spec.ground);

  for (const item of spec.instances ?? []) {
    const position = instancePosition(item);
    const size = item.size ?? 1;
    // 脚下那一级台面的高度。平地场景恒为 0。
    const floorY = logic.heightAt(position.x, position.z);

    /* ---- 不建模的背景件：正对相机的扁圆（月亮、红日） ---- */
    if (item.shape === "disc") {
      const mesh = makeBillboard(item);
      mesh.scale.setScalar(size);
      mesh.position.copy(position);
      mesh.position.y = floorY + (item.height ?? size * 0.4);
      group.add(mesh);
      billboards.push(mesh);
      continue;
    }

    /* ---- 贴地嵌入的平面圆（祭坛石、地面上的洞）。
           完全贴平、不做碰撞，所以允许出现在战斗区中央。 ---- */
    if (item.shape === "inlay") {
      /* 用**扁圆柱**而不是零厚度的圆面。
         第一版是一张贴地的平面，实机看是一坨没有边缘的红色，和角色的小腿糊在
         一起，读起来像地上一片漆而不是一块石头。给 0.14m 厚度就有了边和顶面，
         剪影立刻变成「嵌进地里的石板」。 */
      const thick = item.thickness ?? 0.14;
      const mesh = new THREE.Mesh(
        new THREE.CylinderGeometry(size / 2, size / 2, thick, 64),
        new THREE.MeshStandardMaterial({
          color: item.color ?? PALETTE.RED,
          roughness: 0.95,
          metalness: 0,
        })
      );
      mesh.position.copy(position);
      mesh.position.y = floorY + thick / 2;
      mesh.receiveShadow = true;
      group.add(mesh);
      continue;
    }

    const template = templates[item.prop];
    if (!template) continue;
    const unit = template.userData.unitSize;

    /* ---- 放倒的件（倒柱、倒钟）：绕 X 转 90°，长轴从局部 Y 变成局部 Z ---- */
    if (item.lay) {
      const holder = new THREE.Group();
      const instance = template.clone(true);
      instance.scale.setScalar(size);
      instance.rotation.x = Math.PI / 2;
      holder.add(instance);

      const r = (Math.max(unit.x, unit.z) * size) / 2;
      holder.position.copy(position);
      // 躺下后竖直只剩半径，抬起来才不埋进地面；再叠上脚下那一级台面的高度
      holder.position.y = floorY + r - (item.sink ?? 0);
      holder.rotation.y = item.yaw ?? 0;
      group.add(holder);

      if (item.collider !== "none") {
        colliders.push({
          kind: "box",
          x: position.x,
          z: position.z,
          hx: r,
          hz: size / 2,
          yaw: item.yaw ?? 0,
          object: holder,
        });
      }
      continue;
    }

    /* ---- 常规站立件 ---- */
    const instance = template.clone(true);
    instance.scale.setScalar(size);
    instance.position.copy(position);
    instance.rotation.y = orientYaw(item);
    if (item.tilt) instance.rotation.z = item.tilt;
    if (item.pitch) instance.rotation.x = item.pitch;

    /* 竖直位置分三部分叠加：
         floorY   脚下那一级台面的高度（平地为 0）
         contact  倾斜补偿
         lift/sink 显式抬起／埋入

       contact 是必须的：模板的底面对齐在 y=0，绕 Z 倾斜是**绕底面中心**转，
       一侧会翘起来。12.5m 宽的肋骨转 0.3 rad 就抬起约 6.5×sin(0.3)≈1.9m ——
       实际画面里就是「骨头浮在半空」。
       不去推公式，直接量倾斜后的包围盒：min.y 低多少就抬多少，
       任何旋转组合都成立。 */
    let contact = 0;
    if (item.tilt || item.pitch) {
      instance.position.y = 0;
      instance.updateWorldMatrix(true, true);
      contact = -new THREE.Box3().setFromObject(instance).min.y;
    }
    // sink 埋进地里，lift 抬到空中（悬吊的钟）。两者是同一个自由度的两个方向。
    instance.position.y = floorY + contact + (item.lift ?? 0) - (item.sink ?? 0);

    if (item.backdrop) {
      // 台面外的背景件不投影 —— 进阴影框会把它撑到几十米，远处件反而丢阴影
      instance.traverse((o) => {
        if (o.isMesh) o.castShadow = false;
      });
    }
    group.add(instance);

    if (item.landmark) {
      instance.updateWorldMatrix(true, true);
      const bounds = new THREE.Box3().setFromObject(instance);
      landmarks.set(item.landmark, {
        name: item.landmark,
        object: instance,
        position: bounds.getCenter(new THREE.Vector3()),
        boundsSize: bounds.getSize(new THREE.Vector3()),
        quaternion: instance.getWorldQuaternion(new THREE.Quaternion()),
        bearing: item.bearing ?? 0,
        portalDiameter: item.portalDiameter ?? Math.min(bounds.max.y - bounds.min.y, size * 0.72),
        planeAxis: item.planeAxis ?? "z",
      });
    }

    /* ── 摆动 ──
     * spec 里写 `sway: { amp, speed }` 就会每帧摆。记下**基准旋转**，
     * 摆动是叠加在它之上的偏移 —— 直接写 rotation 会把 orient/tilt/pitch
     * 算出来的朝向冲掉，钟会自己转到一个莫名其妙的角度。
     *
     * 相位用 swayers 的下标错开：一排铁链同频摆动比不摆还假。
     */
    if (item.sway) {
      swayers.push({
        object: instance,
        baseX: instance.rotation.x,
        baseZ: instance.rotation.z,
        amp: item.sway.amp ?? 0.05,
        speed: item.sway.speed ?? 1,
        phase: swayers.length * 1.37,
        // lash = 铁链那种不规则抽甩，swing = 钟摆那种规则往复
        lash: item.sway.kind === "lash",
      });
    }

    // overhead：悬在头顶上的件（吊着的钟）。不做碰撞 —— 玩家从它下面走过。
    // 和 backdrop 的区别是它仍然投影，那道影子是它「真的悬在场上」的唯一证据。
    if (item.collider === "none" || item.backdrop || item.overhead) continue;

    const yaw = instance.rotation.y;
    if (item.collider === "posts") {
      /* 门框类（鸟居、拱门）：玩家能从中间穿过去，碰撞必须是两根柱子而不是一个盒。
         拿盒子挡门是最容易犯的错，表现是「明明看见门开着却撞上空气」。

         两根柱子沿**较宽的那个水平轴**分开，而哪个轴宽必须实测：
         鸟居实测 X 0.2520 / Z 0.9590 —— 门洞是朝 ±X 开的，宽轴是 Z。
         第一版想当然按 X 放柱子，两根柱子会叠在门洞正中，把门堵死。 */
      const wideIsZ = unit.z > unit.x;
      const span = (wideIsZ ? unit.z : unit.x) * size;
      const offset = (item.postOffset ?? 0.38) * span;
      const r = (item.postRadius ?? 0.07) * span;
      // 局部 X → 世界 (cos, −sin)；局部 Z → 世界 (sin, cos)
      const dir = wideIsZ
        ? { x: Math.sin(yaw), z: Math.cos(yaw) }
        : { x: Math.cos(yaw), z: -Math.sin(yaw) };
      for (const sign of [-1, 1]) {
        colliders.push({
          kind: "cylinder",
          x: position.x + dir.x * offset * sign,
          z: position.z + dir.z * offset * sign,
          r,
          object: instance,
        });
      }
    } else if (item.collider === "box") {
      colliders.push({
        kind: "box",
        x: position.x,
        z: position.z,
        hx: (unit.x * size) / 2,
        hz: (unit.z * size) / 2,
        yaw,
        object: instance,
      });
    } else {
      // 默认圆柱。shrink 用于边缘零散的件（碎石堆按包围盒会挡出一圈空气墙）
      const r = (Math.max(unit.x, unit.z) * size * (item.shrink ?? 1)) / 2;
      colliders.push({
        kind: "cylinder", x: position.x, z: position.z, r, object: instance,
      });
    }
  }

  /* 地面高度做平滑：阶梯地面上直接吸附会在层与层之间跳。
     状态存在闭包里，不写回角色 —— 角色只接收最终的绝对高度。 */
  let smoothGroundY = logic.heightAt(0, 0);

  /**
   * 水平推出。只处理 XZ，竖直交给 groundHeightAt。
   * 先推出障碍，再夹进边界 —— 顺序不能反，否则会被障碍推出场地。
   */
  function resolve(position, bodyRadius = 0.55) {
    for (const c of colliders) {
      if (c.kind === "cylinder") {
        const dx = position.x - c.x;
        const dz = position.z - c.z;
        const dist = Math.hypot(dx, dz);
        const min = c.r + bodyRadius;
        if (dist < min && dist > 1e-5) {
          const push = (min - dist) / dist;
          position.x += dx * push;
          position.z += dz * push;
        } else if (dist <= 1e-5) {
          position.x += min;
        }
        continue;
      }

      // box：转进局部空间算穿透，再按穿透最浅的轴推出
      const cos = Math.cos(-c.yaw);
      const sin = Math.sin(-c.yaw);
      const dx = position.x - c.x;
      const dz = position.z - c.z;
      const lx = dx * cos - dz * sin;
      const lz = dx * sin + dz * cos;

      const ox = c.hx + bodyRadius - Math.abs(lx);
      const oz = c.hz + bodyRadius - Math.abs(lz);
      if (ox <= 0 || oz <= 0) continue;

      let px = 0;
      let pz = 0;
      if (ox < oz) px = Math.sign(lx || 1) * ox;
      else pz = Math.sign(lz || 1) * oz;

      const bx = Math.cos(c.yaw);
      const bz = Math.sin(c.yaw);
      position.x += px * bx - pz * bz;
      position.z += px * bz + pz * bx;
    }

    logic.clamp(position, bodyRadius);
  }

  /** 脚下的地面高度（米，绝对值）。平地场景恒为 0，行为和没有这套东西时一致。 */
  function groundHeightAt(position, dt = 1 / 60) {
    const target = logic.heightAt(position.x, position.z);
    smoothGroundY += (target - smoothGroundY) * (1 - Math.exp(-18 * dt));
    return smoothGroundY;
  }

  /**
   * 无平滑的地面高度查询。
   *
   * **敌人和门必须走这一个，不能走 groundHeightAt。** 后者的平滑状态
   * （smoothGroundY）存在闭包里、只有一份，任何第二个调用者都会把玩家的
   * 高度插值搅乱 —— 表现是玩家在阶梯上抽搐。平滑只对「一个持续移动的主体」
   * 有意义，一次性查询本来也不需要它。
   */
  function groundHeightRaw(x, z) {
    return logic.heightAt(x, z);
  }

  /** 返回克隆后的地标位姿，调用者可以安全修改而不污染场景资产。 */
  function landmark(name) {
    const value = landmarks.get(name);
    if (!value) return null;
    return {
      ...value,
      position: value.position.clone(),
      boundsSize: value.boundsSize.clone(),
      quaternion: value.quaternion.clone(),
    };
  }

  /**
   * 地面边缘上的一个锚点，朝向场心。门摆在这里。
   *
   * inset 默认 0.6，比玩家的边界钳制（margin + bodyRadius 0.55）略松一点点，
   * 所以玩家能真的走到门中心 —— 走进门就是触发条件，走不到就永远打不开。
   */
  function edgeAnchor(bearing, inset = 0.6) {
    const b = rad(bearing);
    const sx = Math.sin(b);
    const sz = Math.cos(b);
    const margin = spec.ground.margin ?? 0.9;
    let t;
    if (spec.ground.kind === "rect") {
      // 从原点沿 bearing 打一条射线，看先撞到哪条边
      const hx = spec.ground.halfX - margin - inset;
      const hz = spec.ground.halfZ - margin - inset;
      t = Math.min(
        Math.abs(sx) > 1e-6 ? hx / Math.abs(sx) : Infinity,
        Math.abs(sz) > 1e-6 ? hz / Math.abs(sz) : Infinity
      );
    } else {
      t = spec.ground.radius - margin - inset;
    }
    const x = sx * t;
    const z = sz * t;
    // yaw + π：门框正面朝场心，玩家从场内走过来看到的是正面
    return { x, y: logic.heightAt(x, z), z, yaw: b + Math.PI };
  }

  /** 背景圆面朝向相机。只转 yaw —— 让它跟着俯仰会露出「贴片」感。 */
  function faceCamera(camera) {
    for (const mesh of billboards) {
      mesh.rotation.y = Math.atan2(
        camera.position.x - mesh.position.x,
        camera.position.z - mesh.position.z
      );
    }
  }

  /* 镜头绝不能为了躲一块石头瞬移。真正挡住玩家的场景件改为柔和淡出：
     射线使用实际网格高度，不再把半人高碎石当成直通天空的二维墙。 */
  const occlusionRay = new THREE.Raycaster();
  const occlusionTarget = new THREE.Vector3();
  const occlusionDirection = new THREE.Vector3();
  const fadedRoots = new Map();
  let occludedCount = 0;

  function prepareFadeRoot(root) {
    let entry = fadedRoots.get(root);
    if (entry) return entry;
    const materials = [];
    root.traverse((node) => {
      if (!node.isMesh || !node.material) return;
      const source = Array.isArray(node.material) ? node.material : [node.material];
      const cloned = source.map((material) => material.clone());
      node.material = Array.isArray(node.material) ? cloned : cloned[0];
      for (const material of cloned) {
        materials.push({
          material,
          opacity: material.opacity,
          transparent: material.transparent,
          depthWrite: material.depthWrite,
        });
      }
    });
    entry = { amount: 0, materials };
    fadedRoots.set(root, entry);
    return entry;
  }

  function fadeOccluders(camera, playerPosition, dt = 1 / 60) {
    if (!camera || !playerPosition) return 0;
    occlusionTarget.copy(playerPosition);
    occlusionTarget.y += 1.05;
    occlusionDirection.copy(occlusionTarget).sub(camera.position);
    const distance = occlusionDirection.length();
    if (distance < 0.5) return 0;
    occlusionDirection.multiplyScalar(1 / distance);
    occlusionRay.set(camera.position, occlusionDirection);
    occlusionRay.near = 0.15;
    occlusionRay.far = Math.max(0.2, distance - 0.35);

    const hitRoots = new Set();
    const checked = new Set();
    for (const collider of colliders) {
      const root = collider.object;
      if (!root || checked.has(root)) continue;
      checked.add(root);
      if (occlusionRay.intersectObject(root, true).length) hitRoots.add(root);
    }
    occludedCount = hitRoots.size;

    const roots = new Set([...fadedRoots.keys(), ...hitRoots]);
    const k = 1 - Math.exp(-12 * Math.min(0.05, Math.max(0, dt)));
    for (const root of roots) {
      const entry = prepareFadeRoot(root);
      const target = hitRoots.has(root) ? 1 : 0;
      entry.amount += (target - entry.amount) * k;
      if (!target && entry.amount < 0.002) entry.amount = 0;
      for (const base of entry.materials) {
        const opacity = THREE.MathUtils.lerp(base.opacity, Math.min(base.opacity, 0.12), entry.amount);
        const transparent = base.transparent || entry.amount > 0.002;
        if (base.material.transparent !== transparent) {
          base.material.transparent = transparent;
          base.material.needsUpdate = true;
        }
        base.material.opacity = opacity;
        base.material.depthWrite = entry.amount < 0.05 ? base.depthWrite : false;
      }
    }
    return occludedCount;
  }

  /**
   * 悬挂件的摆动。每帧调用，time 由调用方给（秒）。
   *
   * **time 必须从外面传**，不在这里读 performance.now()：那样这一层就
   * 无法被无头脚本驱动到确定的时刻，也就没法写「它到底动没动」的判据。
   * 敌人动画那次的教训 —— 截图分不出「在摆」和「焊死」。
   */
  function animate(time) {
    for (const s of swayers) {
      const t = time * s.speed + s.phase;
      if (s.lash) {
        // 两个频率相乘 = 不规则的抽甩。单一正弦读起来像钟摆，不像链子
        const crack = Math.sin(t) * Math.sin(t * 2.7 + s.phase);
        s.object.rotation.z = s.baseZ + crack * s.amp;
        s.object.rotation.x = s.baseX + Math.sin(t * 1.6 + 0.5) * s.amp * 0.6;
      } else {
        s.object.rotation.z = s.baseZ + Math.sin(t) * s.amp;
        s.object.rotation.x = s.baseX + Math.sin(t * 0.73 + 1.1) * s.amp * 0.45;
      }
    }
  }

  function dispose() {
    threeScene.remove(group);
    group.traverse((o) => {
      if (o.isMesh || o.isLineSegments) {
        o.geometry?.dispose();
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        for (const m of mats) m?.dispose();
      }
    });
  }

  return {
    spec, group, colliders,
    resolve, groundHeightAt, groundHeightRaw, edgeAnchor, landmark,
    faceCamera, fadeOccluders, animate, dispose,
    get occludedCount() { return occludedCount; },
    swayCount: swayers.length,
  };
}
