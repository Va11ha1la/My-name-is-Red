import * as THREE from "three";
import {
  createSlashMaterial, createRingMaterial, createPillarMaterial, advanceVfxMaterial,
} from "./vfxshaders.js";
import { GOLD_FX_LAYER, setFxLayer } from "./fxlayers.js";

/**
 * 战斗特效。四件东西：剑刃拖尾、斩击弧、冲击环、蓄力粒子。
 * 顿帧、震屏、白闪在 main.js 里做（它们要改主循环的 dt 和相机）。
 *
 * ── 刀光坐标只保留一个真相 ──
 * 正常路径由武器网格提取出的单侧刃缘提供，表面自发光和拖尾读同一组世界坐标。
 * 手骨局部轴只在武器尚未加载时兜底，不再参与已装备武器的方向判断。
 *
 * 所有特效都画在 3D 场景里，好处是会一起过 NPR 的三色量化和描边，
 * 观感和角色统一；代价是不能做纯屏幕空间的东西。
 */

const TRAIL_SAMPLES = 24;      // 拖尾保留的帧数
const BLADE_LENGTH = 0.95;     // 虚拟刀刃长度（米）
const BLADE_AXES = [
  ["+Y", new THREE.Vector3(0, 1, 0)],
  ["+X", new THREE.Vector3(1, 0, 0)],
  ["+Z", new THREE.Vector3(0, 0, 1)],
  ["-Y", new THREE.Vector3(0, -1, 0)],
  ["-X", new THREE.Vector3(-1, 0, 0)],
  ["-Z", new THREE.Vector3(0, 0, -1)],
];

const RED = new THREE.Color(0xe0301e);
const PAPER = new THREE.Color(0xf2efe9);
const DEFAULT_BLADE_FX = Object.freeze({
  edge: 0xe0301e,
  core: 0xf2efe9,
  intensity: 1,
  trailFade: 2,
  trailRoot: 0.55,
  trailAttack: 16,
  trailRelease: 16,
});

/** 招式表只存 hex 数字；特效实例在出生时把它们解析成 Three Color。 */
function resolveBladeFx(style = null) {
  return {
    edge: new THREE.Color(style?.edge ?? DEFAULT_BLADE_FX.edge),
    core: new THREE.Color(style?.core ?? DEFAULT_BLADE_FX.core),
    intensity: style?.intensity ?? DEFAULT_BLADE_FX.intensity,
    trailFade: style?.trailFade ?? DEFAULT_BLADE_FX.trailFade,
    trailRoot: style?.trailRoot ?? DEFAULT_BLADE_FX.trailRoot,
    overlay: Boolean(style?.overlay),
  };
}

/* 追踪弹每帧要算一次转向。这两个是复用的暂存量 —— 每帧每颗弹丸 new 一个
   Vector3 会让 GC 在连发时抖一下，而这一层已经有几百个粒子在跑了。 */
const _aim = new THREE.Vector3();
const _turnQ = new THREE.Quaternion();
const _turnStepQ = new THREE.Quaternion();

/** 拖尾：发光刃缘的根/尖历史位置构成的渐隐带 */
class BladeTrail {
  constructor(scene) {
    this.samples = [];
    this.axisIndex = 0;
    this.edgeColor = RED.clone();
    this.coreColor = PAPER.clone();
    this._edgeTarget = RED.clone();
    this._coreTarget = PAPER.clone();
    this.energy = 1;
    this.trailFade = DEFAULT_BLADE_FX.trailFade;
    this.trailRoot = DEFAULT_BLADE_FX.trailRoot;

    const max = TRAIL_SAMPLES;
    this.geometry = new THREE.BufferGeometry();
    this.geometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(max * 2 * 3), 3));
    this.geometry.setAttribute("color", new THREE.BufferAttribute(new Float32Array(max * 2 * 4), 4));
    const index = [];
    for (let i = 0; i < max - 1; i += 1) {
      const a = i * 2;
      index.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
    this.geometry.setIndex(index);

    this.mesh = new THREE.Mesh(
      this.geometry,
      new THREE.MeshBasicMaterial({
        vertexColors: true,
        transparent: true,
        side: THREE.DoubleSide,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      })
    );
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    scene.add(this.mesh);

    this._base = new THREE.Vector3();
    this._tip = new THREE.Vector3();
    this._axis = new THREE.Vector3();
    this._quat = new THREE.Quaternion();
  }

  get axisName() {
    return BLADE_AXES[this.axisIndex][0];
  }

  cycleAxis() {
    this.axisIndex = (this.axisIndex + 1) % BLADE_AXES.length;
    this.samples.length = 0;
    return this.axisName;
  }

  /** 换招时不硬切颜色：半拍内从上一招的余辉过渡到下一招。 */
  setStyle(style, dt) {
    if (!style) return;
    this._edgeTarget.set(style.edge ?? DEFAULT_BLADE_FX.edge);
    this._coreTarget.set(style.core ?? DEFAULT_BLADE_FX.core);
    const k = dt > 0 ? 1 - Math.exp(-18 * dt) : 1;
    this.edgeColor.lerp(this._edgeTarget, k);
    this.coreColor.lerp(this._coreTarget, k);
    this.energy += ((style.intensity ?? 1) - this.energy) * k;
    this.trailFade += ((style.trailFade ?? DEFAULT_BLADE_FX.trailFade) - this.trailFade) * k;
    this.trailRoot += ((style.trailRoot ?? DEFAULT_BLADE_FX.trailRoot) - this.trailRoot) * k;
    setFxLayer(this.mesh, style);
  }

  /**
   * strength 0 = 不画，1 = 全亮。
   *
   * ends 给了就用**真武器的刀根/刀尖**；没给才退回"从手骨局部轴猜一条虚拟刀刃"。
   * 猜那条路是没有武器网格时的权宜之计 —— 猜错刀光会从手腕横着飞出去，
   * 只能按 \ 键循环六个轴慢慢试。现在背上那把剑是真网格，刀尖是算出来的，
   * 这个开关也就只剩「武器还没加载完」这一种用途了。
   */
  update(handBone, strength, ends = null) {
    if ((!handBone && !ends) || strength <= 0.001) {
      this.samples.length = 0;
      this.mesh.visible = false;
      return;
    }

    if (ends) {
      this._base.copy(ends.base);
      this._tip.copy(ends.tip);
    } else {
      handBone.getWorldPosition(this._base);
      handBone.getWorldQuaternion(this._quat);
      this._axis.copy(BLADE_AXES[this.axisIndex][1]).applyQuaternion(this._quat).normalize();
      this._tip.copy(this._base).addScaledVector(this._axis, BLADE_LENGTH);
    }

    this.samples.unshift({ base: this._base.clone(), tip: this._tip.clone() });
    if (this.samples.length > TRAIL_SAMPLES) this.samples.pop();
    if (this.samples.length < 2) {
      this.mesh.visible = false;
      return;
    }

    const position = this.geometry.attributes.position;
    const color = this.geometry.attributes.color;
    for (let i = 0; i < this.samples.length; i += 1) {
      const s = this.samples[i];
      position.setXYZ(i * 2, s.base.x, s.base.y, s.base.z);
      position.setXYZ(i * 2 + 1, s.tip.x, s.tip.y, s.tip.z);
      // 越旧越淡；两条边都来自同一侧真实刃缘，根部压红、尖端提白
      const age = 1 - i / (this.samples.length - 1);
      const a = Math.pow(age, this.trailFade) * strength * this.energy;
      color.setXYZW(i * 2, this.edgeColor.r, this.edgeColor.g, this.edgeColor.b, a * this.trailRoot);
      color.setXYZW(i * 2 + 1, this.coreColor.r, this.coreColor.g, this.coreColor.b, a);
    }
    position.needsUpdate = true;
    color.needsUpdate = true;
    this.geometry.setDrawRange(0, (this.samples.length - 1) * 6);
    this.geometry.computeBoundingSphere();
    this.mesh.visible = true;
  }
}

/**
 * 一次性几何特效的池子：生成后自行缩放淡出。
 *
 * ── 释放必须递归 ──
 * 池子里放的**不都是 Mesh**：sigil（法术阵）spawn 的是一个 Group，
 * 里面装着两个环 + 12 根刻度条；cast 的护罩也是组合体。
 * 第一版直接写 `item.mesh.geometry.dispose()`，对 Group 来说 geometry
 * 是 undefined —— 于是法术特效一到寿命就每帧抛
 *   TypeError: Cannot read properties of undefined (reading 'dispose')
 * 而这个异常是从 requestAnimationFrame 的回调里冒出来的，**它会把那一帧
 * 剩下的所有工作全部打断**：输入处理、相机跟随、招式派发都在 vfx.update
 * 之后。表现就是"放个法术整个游戏卡死"，但 rAF 其实还在转（实测 407 帧），
 * 角色也还能被 W 推动 3.7m —— 卡住的是**帧的后半段**，不是渲染循环。
 *
 * 判据教训：这个 bug 只在特效**结束**时触发，spawn 的那一帧完全正常，
 * 所以截图和肉眼都容易错判成"法术没做完"。
 */
class Burst {
  constructor(scene) {
    this.scene = scene;
    this.items = [];
    /* 冻结：暂停回收，但不暂停动画推进。
     * 只在着色器预热期间开 —— compileAsync 会异步轮询材质的编译状态，
     * 期间材质被 dispose 会让它抛在 setTimeout 里、Promise 永不落地。
     * 详见 Vfx.warmup 的注释。 */
    this.frozen = false;
  }

  spawn(mesh, life, animate) {
    this.scene.add(mesh);
    this.items.push({ mesh, life, age: 0, animate });
  }

  /** 递归释放：Group 自己没有 geometry/material，要往下走到每个 Mesh */
  static release(object) {
    object.traverse((node) => {
      if (node.geometry) node.geometry.dispose();
      const material = node.material;
      if (!material) return;
      // 多材质网格的 material 是数组
      if (Array.isArray(material)) for (const m of material) m.dispose();
      else material.dispose();
    });
  }

  update(dt) {
    for (let i = this.items.length - 1; i >= 0; i -= 1) {
      const item = this.items[i];
      item.age += dt;
      const t = item.age / item.life;
      if (t >= 1) {
        // 预热期间只是不回收，寿命照走 —— 解冻后这一帧就会全部清掉
        if (this.frozen) continue;
        this.scene.remove(item.mesh);
        Burst.release(item.mesh);
        this.items.splice(i, 1);
        continue;
      }
      /* 单个特效的动画回调抛异常**不能**掀翻整帧。
       * 这些回调假设了自己的层级结构（m.children[2] 之类），换个资产或
       * 改个组合就可能越界 —— 而它们是纯视觉的，坏了应该是"少一个特效"，
       * 不该是"游戏卡死"。上面那条注释里的事故正是这样放大的。 */
      try {
        item.animate(item.mesh, t);
      } catch (error) {
        console.warn("[vfx] 特效动画出错，已丢弃该特效:", error);
        // 预热期间同样不能丢：材质正被 compileAsync 轮询着（见 Vfx.warmup）
        if (this.frozen) continue;
        this.scene.remove(item.mesh);
        Burst.release(item.mesh);
        this.items.splice(i, 1);
      }
    }
  }

  clear() {
    for (const item of this.items) {
      this.scene.remove(item.mesh);
      Burst.release(item.mesh);
    }
    this.items.length = 0;
  }
}

/**
 * 溅射粒子池：火花、碎屑、尘土都用它。
 *
 * ── 为什么用一个 Points 而不是一堆小网格 ──
 * 一次落地砸地要吐 40~60 个碎屑，每个都建 geometry+material 再 dispose 会
 * 在最需要流畅的那一帧触发 GC。这里是**定长池 + 环形游标**：内存恒定，
 * 溢出就覆盖最老的粒子（视觉上完全看不出来，因为最老的已经淡透了）。
 *
 * ── 淡出靠颜色而不是 opacity ──
 * PointsMaterial 没有逐点 alpha。但这里是 AdditiveBlending，**黑色就等于透明**，
 * 所以逐点 color 从亮色衰减到黑就是淡出，一个 vertexColors 就够了，
 * 不需要自定义 shader。
 */
class Sparks {
  constructor(scene, { count = 200, size = 0.055, gravity = -9.0 } = {}) {
    this.count = count;
    this.gravity = gravity;
    const geometry = new THREE.BufferGeometry();
    this.position = new THREE.BufferAttribute(new Float32Array(count * 3), 3);
    this.color = new THREE.BufferAttribute(new Float32Array(count * 3), 3);
    geometry.setAttribute("position", this.position);
    geometry.setAttribute("color", this.color);
    this.points = new THREE.Points(
      geometry,
      new THREE.PointsMaterial({
        size,
        vertexColors: true,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      })
    );
    this.points.frustumCulled = false;
    scene.add(this.points);

    // 每个槽位的运动状态。life<=0 表示空闲（颜色已经是黑的，画了也看不见）
    this.slots = [];
    for (let i = 0; i < count; i += 1) {
      this.slots.push({ vx: 0, vy: 0, vz: 0, age: 0, life: 0, drag: 2, r: 0, g: 0, b: 0 });
    }
    this.cursor = 0;
    this.active = 0;
  }

  /**
   * @param origin  发射点（世界系）
   * @param dir     主方向；null = 全向球状散开
   * @param opts    n 数量 / speed 初速 / spread 偏离主方向的随机量 / life 秒
   *                / color THREE.Color / gravity 覆盖重力
   */
  emit(origin, dir, { n = 20, speed = 4, spread = 1, life = 0.5, color = PAPER } = {}) {
    for (let k = 0; k < n; k += 1) {
      const i = this.cursor;
      this.cursor = (this.cursor + 1) % this.count;
      const slot = this.slots[i];
      // 随机方向 + 主方向偏置。dir 为空就是纯球状
      const rx = Math.random() * 2 - 1;
      const ry = Math.random() * 2 - 1;
      const rz = Math.random() * 2 - 1;
      const len = Math.hypot(rx, ry, rz) || 1;
      const s = speed * (0.45 + Math.random() * 0.9);
      slot.vx = (rx / len) * s * spread + (dir ? dir.x * s : 0);
      slot.vy = (ry / len) * s * spread + (dir ? dir.y * s : 0);
      slot.vz = (rz / len) * s * spread + (dir ? dir.z * s : 0);
      slot.age = 0;
      slot.life = life * (0.7 + Math.random() * 0.6);
      slot.drag = 1.4 + Math.random() * 2.2;
      slot.r = color.r;
      slot.g = color.g;
      slot.b = color.b;
      this.position.setXYZ(i, origin.x, origin.y, origin.z);
      this.color.setXYZ(i, color.r, color.g, color.b);
    }
    this.active = Math.max(this.active, 1);
  }

  update(dt) {
    if (dt <= 0) return;
    let live = 0;
    for (let i = 0; i < this.count; i += 1) {
      const slot = this.slots[i];
      if (slot.life <= 0) continue;
      slot.age += dt;
      if (slot.age >= slot.life) {
        slot.life = 0;
        this.color.setXYZ(i, 0, 0, 0);   // 加法混合下黑 = 不可见
        continue;
      }
      live += 1;
      const k = Math.exp(-slot.drag * dt);
      slot.vx *= k;
      slot.vz *= k;
      slot.vy = slot.vy * k + this.gravity * dt;
      const x = this.position.getX(i) + slot.vx * dt;
      let y = this.position.getY(i) + slot.vy * dt;
      const z = this.position.getZ(i) + slot.vz * dt;
      // 落到地面就贴着地滑一下，比直接穿下去更像碎屑
      if (y < 0.01) {
        y = 0.01;
        slot.vy *= -0.25;
      }
      this.position.setXYZ(i, x, y, z);
      const fade = 1 - slot.age / slot.life;
      const a = fade * fade;
      this.color.setXYZ(i, slot.r * a, slot.g * a, slot.b * a);
    }
    this.position.needsUpdate = true;
    this.color.needsUpdate = true;
    this.active = live;
  }

  clear() {
    for (let i = 0; i < this.count; i += 1) {
      this.slots[i].life = 0;
      this.color.setXYZ(i, 0, 0, 0);
    }
    this.color.needsUpdate = true;
  }
}

/**
 * 残影：位移招式留在身后的几个姿势快照。
 *
 * ── 实现的关键点，也是唯一一个容易做错的地方 ──
 * 快照不能靠 clone 骨架 —— `Skeleton.clone()` 复用的是**同一批 Bone 对象**，
 * 所以克隆体会跟着活体一起动，根本冻不住。
 *
 * 真正冻住的做法是拦掉 `skeleton.update()`：three.js 每帧在 projectObject 里
 * 调它，把 boneWorld·boneInverse 写进 boneMatrices。把它换成空函数，再在
 * 拍快照那一刻手动 `boneMatrices.set(源.boneMatrices)`，姿势就定在那一帧。
 * 代价只有一个 Float32Array 拷贝（41 骨 × 16 float），比克隆网格便宜几个数量级。
 *
 * ── 为什么 ghost 必须挂在场景根上、且用 AttachedBindMode ──
 * three.js 的蒙皮公式是
 *     world = matrixWorld · bindMatrixInverse · Σ w·(boneWorld·boneInverse) · bindMatrix · v
 * 而 AttachedBindMode 每帧令 bindMatrixInverse = matrixWorld⁻¹，两者相消 ——
 * 也就是说蒙皮结果**只由骨骼世界矩阵决定，和网格自身的变换无关**
 * （这正是当初「按 5 没反应」那个坑的成因）。ghost 挂在根上（matrixWorld = I）
 * 并沿用源网格的 bindMatrix，渲染出来就和角色当时严丝合缝，一个像素都不用调。
 * 换成 DetachedBindMode 反而会多出一个 bindMatrix⁻¹，位置就飞了。
 */
class Afterimage {
  constructor(scene, slots = 4) {
    this.scene = scene;
    this.slotCount = slots;
    this.ghosts = [];
    this.ready = false;
    this.cursor = 0;
    this._cool = 0;
    this._last = null;      // 上一张残影拍摄时的角色位置
  }

  /** 绑定源角色。只做一次；源只有 1 个蒙皮网格，所以开销就是 slots 个 draw call */
  bind(skinnedMeshes) {
    if (this.ready || !skinnedMeshes?.length) return;
    for (let s = 0; s < this.slotCount; s += 1) {
      const group = [];
      for (const src of skinnedMeshes) {
        const material = new THREE.MeshBasicMaterial({
          color: RED,
          transparent: true,
          opacity: 0,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
          // material 可能是数组（多材质网格），取第一个的 side 就够
          side: (Array.isArray(src.material) ? src.material[0] : src.material)?.side ?? THREE.FrontSide,
        });
        const ghost = new THREE.SkinnedMesh(src.geometry, material);
        ghost.frustumCulled = false;
        ghost.castShadow = false;
        ghost.receiveShadow = false;
        ghost.visible = false;
        // 冻结骨架：见文件里那段说明
        const frozen = new THREE.Skeleton(src.skeleton.bones, src.skeleton.boneInverses);
        frozen.update = () => {};
        ghost.bind(frozen, src.bindMatrix);
        this.scene.add(ghost);
        group.push({ ghost, frozen, src });
      }
      this.ghosts.push({ parts: group, age: 0, life: 0 });
    }
    this.ready = true;
  }

  /** 拍一帧快照。interval 控制间隔，避免每帧都拍（那样残影会糊成一团） */
  snap(life = 0.26) {
    if (!this.ready) return;
    const slot = this.ghosts[this.cursor];
    this.cursor = (this.cursor + 1) % this.ghosts.length;
    for (const part of slot.parts) {
      /* 只拷「真正有骨头的那一段」，不能整个数组 set 过去。
       *
       * boneTexture 是懒创建的，而 computeBoneTexture() 会把 boneMatrices
       * **换成一个补齐到方形纹理的更大数组**：41 根骨头是 41×16 = 656 个 float，
       * 补到 16×16×4 就变成 1024 个。源网格每帧都在渲染，早就被补齐了；
       * ghost 在第一次拍快照之前一直 visible=false，从没被渲染过，
       * 于是它那份还是 656 —— 1024 往 656 里 set 直接抛 RangeError。
       * （合成骨架的单测抓不到这个：两边都没进过渲染器，都没补齐。）
       *
       * 补齐部分是尾部填充，前 n 个 float 的语义两边一致，所以截断拷是精确的。 */
      const from = part.src.skeleton.boneMatrices;
      const into = part.frozen.boneMatrices;
      const n = Math.min(from.length, into.length);
      into.set(n === from.length ? from : from.subarray(0, n));
      if (part.frozen.boneTexture) part.frozen.boneTexture.needsUpdate = true;
      part.ghost.visible = true;
    }
    slot.age = 0;
    slot.life = life;
  }

  /**
   * on = 这一帧要不要留残影。
   *
   * ── 为什么按**距离**拍，不按时间拍 ──
   * 第一版是每 0.05 秒拍一张，结果高跃下砸整个糊成一团红：那条招式 2.56 秒
   * 只走 1.19 米，0.05 秒间隔等于每张残影只差 2 厘米，四张几乎完全重叠。
   * 加法混合下重叠不产生「拖影」，只产生「更亮」—— 角色被自己的残影洗白了。
   *
   * 残影表达的是「刚才在那儿」，所以判据必须是**空间**的：位置移动够远才拍。
   * 慢招式自然一张都不拍（本来也不需要），冲刺这种快招式自然拍满。
   * 时间间隔只留作下限，防止一帧移动特别大时连拍两张。
   */
  emit(on, dt, { minStep = 0.34, interval = 0.03, life = 0.22, at = null } = {}) {
    if (!on || !at) {
      this._cool = 0;
      this._last = null;
      return;
    }
    this._cool -= dt;
    if (this._cool > 0) return;
    if (this._last && this._last.distanceToSquared(at) < minStep * minStep) return;
    this._last = (this._last ?? new THREE.Vector3()).copy(at);
    this.snap(life);
    this._cool = interval;
  }

  update(dt) {
    if (!this.ready || dt <= 0) return;
    for (const slot of this.ghosts) {
      if (slot.life <= 0) continue;
      slot.age += dt;
      const t = slot.age / slot.life;
      if (t >= 1) {
        slot.life = 0;
        for (const part of slot.parts) part.ghost.visible = false;
        continue;
      }
      /* 0.45 → 0.26 → 0.20，两轮都是看无头截图定的。
       * 0.45 时四层叠起来把角色洗成一团红（连机甲的黑白配色都看不出来）；
       * 0.26 在前冲斩那种快招式上仍然偏重，因为残影和本体有重叠。
       * 配合 minStep 0.34（残影之间至少隔 34cm，明显落在身后）才干净。 */
      const opacity = (1 - t) * 0.2;
      for (const part of slot.parts) part.ghost.material.opacity = opacity;
    }
  }

  clear() {
    for (const slot of this.ghosts) {
      slot.life = 0;
      for (const part of slot.parts) part.ghost.visible = false;
    }
    this._cool = 0;
  }
}

/**
 * 飞行弹（法术投射物）。
 *
 * ── 这是这套特效里第一个「会动、有寿命、会到点结算」的东西 ──
 * 之前所有特效都是「在某个位置放一下就完」，纯演出、不影响玩法。飞行弹不一样：
 * 它飞出去、到点炸开，而**炸开的那一刻要结算伤害**。所以它必须把结算回调
 * 交给玩法层，而不是自己去摸敌人 —— 特效层一旦开始读写玩法状态，
 * 就变成了第二个玩法层，两边的判定规则必然漂移。
 *
 * 所以约定是：飞行弹只负责「飞到哪、什么时候到」，到点调 onArrive(position)，
 * 伤害、顿帧、震屏全部由 main.js 那一侧决定。
 *
 * ── 会不会穿墙 ──
 * 会。这里刻意不做碰撞：射程只有 9 米，场地里的柱子稀疏，
 * 为一个演出物件引一套射线检测不值得。真需要时在 onArrive 那侧补。
 */
class Projectiles {
  constructor(scene, sparks) {
    this.scene = scene;
    this.sparks = sparks;
    this.items = [];
    this._v = new THREE.Vector3();
  }

  /**
   * @param track 追踪目标的**取位函数** `() => Vector3 | null`，不是敌人对象。
   *
   * 传函数而不是传目标，是为了守住这一层的边界：特效层不认识"敌人"，
   * 它只会问"我现在该往哪飞"。玩法层想换目标、想让目标失效（死亡、出界）
   * 都在它自己那边决定，返回 null 就退化成直线弹。反过来把 enemy 对象塞
   * 进来的话，这里迟早要判断 alive / state，那就是第二个玩法层了。
   */
  spawn({ position, direction, speed = 16, range = 9, color = RED, scale = 1, onArrive = null,
          track = null, turnRate = 0, hitRadius = 0 }) {
    /* 武器枪口会瞄准敌人胸口，方向必须保留 Y 分量。旧实现统一 setY(0)，
       导致枪模朝胸口、子弹却贴着地面水平飞；普通法术本来传入的就是平面
       方向，所以保留三维分量不会改变它们。 */
    const dir = direction.clone().normalize();
    const group = new THREE.Group();
    // 核心：一个小多面体，加法混合下就是一团亮
    const core = new THREE.Mesh(
      new THREE.IcosahedronGeometry(0.16 * scale, 0),
      new THREE.MeshBasicMaterial({ color: PAPER, transparent: true, opacity: 0.95, depthWrite: false, blending: THREE.AdditiveBlending })
    );
    group.add(core);
    // 外壳：更大更淡的红，给核心一个体积
    const shell = new THREE.Mesh(
      new THREE.IcosahedronGeometry(0.32 * scale, 0),
      new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.4, depthWrite: false, blending: THREE.AdditiveBlending })
    );
    group.add(shell);
    group.position.copy(position);
    group.frustumCulled = false;
    this.scene.add(group);
    this.items.push({
      group, core, shell, dir, speed, travelled: 0, range, color, scale, onArrive, spin: 0,
      track, turnRate, hitRadius,
    });
  }

  update(dt) {
    if (dt <= 0) return;
    for (let i = this.items.length - 1; i >= 0; i -= 1) {
      const p = this.items[i];
      const step = p.speed * dt;

      /* ── 追踪 ──
       * 每帧朝目标**转有限的角度**，不是直接把 dir 指过去。瞬间对准的话
       * 弹道会变成一条折线，而且必中 —— 那就不是"跟踪弹"而是"锁定射线"，
       * 玩家侧移躲不掉，看起来也不像飞行物。
       * turnRate 是弧度/秒，配上速度就决定了最小转弯半径，也就决定了
       * "贴脸的敌人反而会被绕过去"这种应该存在的手感。 */
      if (p.track && p.turnRate > 0) {
        const goal = p.track();
        if (goal) {
          _aim.copy(goal).sub(p.group.position);
          if (_aim.lengthSq() > 1e-6) {
            _aim.normalize();
            const cos = Math.min(1, Math.max(-1, p.dir.dot(_aim)));
            const maxTurn = p.turnRate * dt;
            const angle = Math.acos(cos);
            if (angle <= maxTurn) p.dir.copy(_aim);
            else {
              /* 三维限角转向。只绕 Y 轴会再次把高度瞄准丢掉；从当前方向到
                 目标方向构造旋转，再只走 maxTurn/angle 这一小段。 */
              _turnQ.setFromUnitVectors(p.dir, _aim);
              _turnStepQ.identity().slerp(_turnQ, maxTurn / angle);
              p.dir.applyQuaternion(_turnStepQ).normalize();
            }
          }
        }
      }

      p.travelled += step;
      p.group.position.addScaledVector(p.dir, step);
      p.spin += dt * 9;
      p.core.rotation.set(p.spin, p.spin * 0.7, 0);
      p.shell.rotation.set(-p.spin * 0.5, p.spin * 0.3, 0);
      // 拖尾：每帧沿路撒一点火花，比再做一套 ribbon 便宜得多
      this.sparks.emit(p.group.position, this._v.copy(p.dir).negate(), {
        n: 2, speed: 1.6, spread: 0.5, life: 0.26, color: p.color,
      });
      /* 追踪弹除了"飞够射程"还有第二个终止条件：够近了就炸。
         少了这一条，弹丸会绕着目标转圈直到射程耗尽 —— 转弯半径大于零，
         所以它永远追不上一个站在原地的目标，只会一圈圈地绕。 */
      let arrived = p.travelled >= p.range;
      if (!arrived && p.track && p.hitRadius > 0) {
        const goal = p.track();
        if (goal) {
          const dx = goal.x - p.group.position.x;
          const dy = goal.y - p.group.position.y;
          const dz = goal.z - p.group.position.z;
          if (dx * dx + dy * dy + dz * dz <= p.hitRadius * p.hitRadius) arrived = true;
        }
      }
      if (arrived) {
        const at = p.group.position.clone();
        this.#dispose(i);
        p.onArrive?.(at);
      }
    }
  }

  #dispose(i) {
    const p = this.items[i];
    this.scene.remove(p.group);
    p.core.geometry.dispose();
    p.core.material.dispose();
    p.shell.geometry.dispose();
    p.shell.material.dispose();
    this.items.splice(i, 1);
  }

  clear() {
    for (let i = this.items.length - 1; i >= 0; i -= 1) this.#dispose(i);
  }
}

export class Vfx {
  constructor(scene) {
    this.scene = scene;
    this.trail = new BladeTrail(scene);
    this.burst = new Burst(scene);
    this.trailStrength = 0;
    /* 两套粒子而不是一套：PointsMaterial 的 size 是逐材质的，
     * 火花（细、快、几乎不受重力）和碎屑（粗、慢、明显下落）尺寸差 3 倍，
     * 混在一个池子里只能二选一。两个池子 = 两个 draw call，值。 */
    this.sparks = new Sparks(scene, { count: 220, size: 0.05, gravity: -6 });
    this.chunks = new Sparks(scene, { count: 120, size: 0.14, gravity: -14 });
    /* 金色粒子单独一池，避免把共享 Points 整体切到专层后，正在场上的红色
       粒子也跟着变成“后处理外”的对象。 */
    this.goldSparks = new Sparks(scene, { count: 150, size: 0.05, gravity: -6 });
    this.goldChunks = new Sparks(scene, { count: 80, size: 0.14, gravity: -14 });
    this.goldSparks.points.layers.set(GOLD_FX_LAYER);
    this.goldChunks.points.layers.set(GOLD_FX_LAYER);
    this.afterimage = new Afterimage(scene, 4);
    // 飞行弹要往 sparks 里撒拖尾，所以必须在它之后建
    this.projectiles = new Projectiles(scene, this.sparks);

    // 蓄力粒子：向手部收束的点云
    const count = 90;
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(count * 3), 3));
    this.chargeSeeds = [];
    for (let i = 0; i < count; i += 1) {
      this.chargeSeeds.push({
        dir: new THREE.Vector3().randomDirection(),
        radius: 0.5 + Math.random() * 0.9,
        speed: 0.6 + Math.random() * 1.1,
        phase: Math.random(),
      });
    }
    this.charge = new THREE.Points(
      geometry,
      new THREE.PointsMaterial({
        color: 0xe0301e,
        size: 0.045,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      })
    );
    this.charge.frustumCulled = false;
    this.charge.visible = false;
    scene.add(this.charge);
    this.chargeLevel = 0;
    this.chargeGain = 1;
    this._chargeTime = 0;
  }

  /**
   * 斩击弧：沿挥击方向张开的月牙。
   *
   * ── 为什么用程序化材质而不是 MeshBasicMaterial ──
   * 原来是一整片同色同透明度的环，靠缩放 + 淡出做动画。三色化后端会把这样
   * 一片判成一整块纯色，边缘就是几何体的硬边 —— 读起来是"一个半透明的环"，
   * 不是"一道斩击"。现在刃口由噪声啃出缺口、有内薄外厚的刃形、前缘一条
   * 热边，而且每次挥击的 seed 不同，同一招连挥两下不会长得一模一样。
   * 环的段数也从 24 提到 48：形状现在由着色器给，几何体只需要足够细的
   * 采样面，段数低了噪声会被顶点插值抹平。
   */
  slash(position, direction, size = 1, style = null) {
    const fx = resolveBladeFx(style);
    const geometry = new THREE.RingGeometry(size * 0.5, size * 1.02, 48, 1, 0, Math.PI * 0.85);
    const material = createSlashMaterial(Math.random() * 100, {
      inner: size * 0.5, outer: size * 1.02, color: fx.edge, hotColor: fx.core,
    });
    const mesh = new THREE.Mesh(geometry, material);
    setFxLayer(mesh, fx);
    mesh.position.copy(position);
    mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), direction.clone().normalize());
    this.burst.spawn(mesh, 0.24, (m, t) => {
      m.scale.setScalar(1 + t * 0.7);
      advanceVfxMaterial(m.material, t, fx.intensity);
    });
  }

  /** 命中冲击：水平扩散环 + 竖直闪环 */
  impact(position, strength = 1, style = null) {
    const fx = resolveBladeFx(style);
    for (const horizontal of [true, false]) {
      /* 环体现在由着色器沿角度打断，所以这里给的是一个**够宽**的环带
         （0.06→0.14 那种细环没有径向空间放"外缘锐、内缘拖尾"）。 */
      const geometry = new THREE.RingGeometry(0.05, 0.16, 56);
      const mesh = new THREE.Mesh(
        geometry,
        createRingMaterial(Math.random() * 100, {
          hot: !horizontal, inner: 0.05, outer: 0.16, color: fx.edge, hotColor: fx.core,
        })
      );
      setFxLayer(mesh, fx);
      mesh.position.copy(position);
      if (horizontal) mesh.rotation.x = -Math.PI / 2;
      this.burst.spawn(mesh, horizontal ? 0.3 : 0.18, (m, t) => {
        m.scale.setScalar(1 + t * (horizontal ? 9 : 6) * strength);
        advanceVfxMaterial(m.material, t, 0.9 * fx.intensity);
      });
    }
    // 火花 + 碎屑。环是「冲击波」，粒子才是「打到东西了」
    (fx.overlay ? this.goldSparks : this.sparks).emit(position, null, {
      n: Math.round(14 + strength * 26),
      speed: 3.4 + strength * 4.5,
      life: 0.36,
      color: fx.core,
    });
    (fx.overlay ? this.goldChunks : this.chunks).emit(position, null, {
      n: Math.round(3 + strength * 9),
      speed: 2.2 + strength * 3,
      life: 0.62,
      color: fx.edge,
    });
  }

  /**
   * 落地 / 砸地冲击：地面上的冲击波列 + 向外掀起的碎屑。
   *
   * 三道环**错开出生时间**（0 / 0.05 / 0.11 秒），读起来是一列往外推的波，
   * 而不是一个同心圆同时张开 —— 后者看着像个光圈，前者才像地面被砸了。
   */
  groundBurst(position, strength = 1, style = null) {
    const fx = resolveBladeFx(style);
    const ground = position.clone();
    ground.y = 0.02;
    /* grow 乘的是 **√strength** 而不是 strength。
     * 第一版直接乘，高跃下砸（strength 2.3）的最外圈半径冲到约 20 米 ——
     * 场地半径才 14 米，从贴地机位看整圈糊满上半屏，什么都看不见了。
     * 冲击波是往面上铺开的，能量按面积衰减，半径本来就该走平方根；
     * 顺便让 strength 调大时增长收敛，不会再一乘就爆。 */
    const k = Math.sqrt(Math.max(0.05, strength));
    const waves = [
      { delay: 0, r0: 0.12, grow: 3.0, life: 0.42, hot: true, opacity: 0.95 },
      { delay: 0.05, r0: 0.2, grow: 4.6, life: 0.5, hot: false, opacity: 0.8 },
      { delay: 0.11, r0: 0.3, grow: 6.4, life: 0.6, hot: false, opacity: 0.45 },
    ];
    for (const wave of waves) {
      const inner = wave.r0 * k;
      /* 环带比原来宽（1.35 → 1.9 倍）：着色器要在径向上放"外缘锐、内缘拖尾"，
         细环没有那个空间。段数同理从 40 提到 64 —— 沿角度打断的噪声
         采样点不够会被顶点插值抹平。 */
      const geometry = new THREE.RingGeometry(inner, inner * 1.9, 64);
      const mesh = new THREE.Mesh(
        geometry,
        createRingMaterial(Math.random() * 100, {
          hot: wave.hot, inner, outer: inner * 1.9, color: fx.edge, hotColor: fx.core,
        })
      );
      setFxLayer(mesh, fx);
      mesh.position.copy(ground);
      mesh.rotation.x = -Math.PI / 2;
      this.burst.spawn(mesh, wave.delay + wave.life, (m, t) => {
        const total = wave.delay + wave.life;
        const local = (t * total - wave.delay) / wave.life;
        if (local < 0) {
          advanceVfxMaterial(m.material, 0, 0);   // 还没到出生时间：整片透明
          return;
        }
        // 外扩用 sqrt：起手快、末尾慢，是冲击波该有的减速感
        m.scale.setScalar(1 + Math.sqrt(local) * wave.grow * k);
        advanceVfxMaterial(m.material, local, wave.opacity * fx.intensity);
      });
    }
    // 竖直的一柱冲击：贴着落点往上窜的气浪，交代「力从下往上顶」
    const column = new THREE.Mesh(
      new THREE.CylinderGeometry(0.24 * k, 0.42 * k, 1.5 * k, 28, 1, true),
      createPillarMaterial(Math.random() * 100, { color: fx.edge, hotColor: fx.core })
    );
    setFxLayer(column, fx);
    column.position.copy(ground);
    this.burst.spawn(column, 0.3, (m, t) => {
      m.position.y = 0.02 + t * 1.0 * k;
      m.scale.set(1 + t * 0.8, 1 - t * 0.5, 1 + t * 0.8);
      advanceVfxMaterial(m.material, t, 0.75 * fx.intensity);
    });

    // 掀起的土石：贴地向外斜飞
    (fx.overlay ? this.goldChunks : this.chunks).emit(ground, new THREE.Vector3(0, 0.55, 0), {
      n: Math.round(10 + strength * 16),
      speed: 3 + strength * 3.5,
      spread: 1.5,
      life: 0.8,
      color: fx.edge,
    });
    (fx.overlay ? this.goldSparks : this.sparks).emit(ground, new THREE.Vector3(0, 0.35, 0), {
      n: Math.round(16 + strength * 22),
      speed: 4 + strength * 5,
      spread: 1.7,
      life: 0.45,
      color: fx.core,
    });
  }

  /**
   * 冲刺速度线：沿运动方向拉长的细条，往身后掠过。
   * 纯 3D 的，所以会跟着过 NPR 的量化和描边，和角色是同一套画风
   * （屏幕空间的速度线做不到这点，那种一眼就是贴在镜头上的）。
   */
  rushLines(position, direction, strength = 1, style = null) {
    const fx = resolveBladeFx(style);
    const dir = direction.clone().setY(0);
    if (dir.lengthSq() < 1e-6) return;
    dir.normalize();
    const quat = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
    const n = Math.round(3 + strength * 3);
    for (let i = 0; i < n; i += 1) {
      const length = 0.9 + Math.random() * 1.5 * strength;
      const geometry = new THREE.PlaneGeometry(0.022 + Math.random() * 0.03, length);
      const mesh = new THREE.Mesh(
        geometry,
        new THREE.MeshBasicMaterial({
          color: Math.random() < 0.35 ? fx.edge : fx.core,
          transparent: true,
          opacity: 0,
          side: THREE.DoubleSide,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
        })
      );
      setFxLayer(mesh, fx);
      // 在角色周围一个扁圆柱里随机撒点，不要正好穿过身体
      const angle = Math.random() * Math.PI * 2;
      const radius = 0.35 + Math.random() * 0.75;
      mesh.position.set(
        position.x + Math.cos(angle) * radius,
        0.25 + Math.random() * 1.5,
        position.z + Math.sin(angle) * radius
      );
      mesh.quaternion.copy(quat);
      const back = dir.clone().multiplyScalar(-(4 + Math.random() * 5));
      this.burst.spawn(mesh, 0.16 + Math.random() * 0.12, (m, t) => {
        m.position.x += back.x * 0.016;
        m.position.z += back.z * 0.016;
        m.material.opacity = Math.sin(Math.PI * t) * 0.85 * fx.intensity;
      });
    }
  }

  /* ═══════════════════════════════════════════════════════════════════
   * 招式特效原语。
   *
   * 下面这些是给 COMBAT 表里的 `fx` 事件列表用的 —— 一条招式写
   * `fx: [{ at: 0.7, kind: "pillar", scale: 2 }]`，到那个进度就放这个效果。
   * 做成「事件 + 原语」而不是给每个招式加一堆字段，是因为特效组合是**数据**：
   * 想让重下劈也来一发光柱，改一行数据就行，不用碰任何代码。
   *
   * ── 一条硬约束：半径别超过 2.8 米 ──
   * 第三人称相机在角色身后约 4 米。任何**包住相机**的几何（环、柱、大月牙）
   * 都是加法混合 + DoubleSide 的，相机一进到里面就是满屏纯红，什么都看不见。
   * 蓄力爆发第一版的环扫半径给到 4.5 米、光柱外鞘 2 米粗，实测整屏红掉。
   * 所以原语的默认尺寸都压在 2.8 米以内，招式表里的 scale 也别往上堆 ——
   * 「壮观」是靠竖直高度和层次做的，不是靠把半径拉到相机脸上。
   * ═══════════════════════════════════════════════════════════════════ */

  /**
   * 冲击光柱：从地面拔起的一根光柱 + 柱顶炸开的环。
   * 「磅礴」几乎全靠竖直尺度 —— 横向的环再大也只是铺开，竖直的东西才压得住人。
   */
  pillar(position, strength = 1, style = null) {
    const fx = resolveBladeFx(style);
    const ground = position.clone();
    ground.y = 0.02;
    const height = 5.5 * strength;
    const radius = 0.34 * strength;

    /* 柱体：从零高度窜到全高，同时收细，读起来是「拔」出来而不是「长」出来。
       材质换成程序化的火舌 —— 原来是一根等宽的半透明圆筒，在三色化下就是
       一个纯色柱面，边缘是几何体的硬边。现在沿高度方向的 ridged 噪声把它
       撕成几条上窜的舌，顶端消散。环向段数 24 → 36，否则噪声会被插值抹平。 */
    const column = new THREE.Mesh(
      new THREE.CylinderGeometry(radius * 0.55, radius, height, 36, 1, true),
      createPillarMaterial(Math.random() * 100, { color: fx.edge, hotColor: fx.core })
    );
    setFxLayer(column, fx);
    column.position.copy(ground);
    this.burst.spawn(column, 0.34, (m, t) => {
      const grow = Math.min(1, t * 2.6);
      m.scale.set(1 - t * 0.55, grow, 1 - t * 0.55);
      m.position.y = 0.02 + (height * grow) / 2;
      advanceVfxMaterial(m.material, t * t, 0.9 * fx.intensity);
    });

    // 外层红鞘：比柱体粗、淡、慢，给光柱一个体积
    const sheath = new THREE.Mesh(
      new THREE.CylinderGeometry(radius * 1.25, radius * 1.5, height * 0.8, 28, 1, true),
      createPillarMaterial(Math.random() * 100, { color: fx.edge, hotColor: fx.core })
    );
    setFxLayer(sheath, fx);
    sheath.position.copy(ground);
    this.burst.spawn(sheath, 0.5, (m, t) => {
      const grow = Math.min(1, t * 2);
      m.scale.set(1 + t * 0.2, grow, 1 + t * 0.2);
      m.position.y = 0.02 + (height * 0.8 * grow) / 2;
      // 0.5 → 0.32：外鞘要能看出体积，但不能把它身后的场景整个盖掉
      advanceVfxMaterial(m.material, t, 0.32 * fx.intensity);
    });

    // 柱顶炸环 + 顺着柱子往上喷的火花
    const cap = new THREE.Mesh(
      new THREE.RingGeometry(radius * 0.7, radius * 1.6, 48),
      createRingMaterial(Math.random() * 100, {
        hot: true, inner: radius * 0.7, outer: radius * 1.6,
        color: fx.edge, hotColor: fx.core,
      })
    );
    setFxLayer(cap, fx);
    cap.rotation.x = -Math.PI / 2;
    this.burst.spawn(cap, 0.38, (m, t) => {
      m.position.set(ground.x, 0.02 + height * Math.min(1, t * 2.4), ground.z);
      m.scale.setScalar(1 + t * 5 * strength);
      advanceVfxMaterial(m.material, t, 0.8 * fx.intensity);
    });
    (fx.overlay ? this.goldSparks : this.sparks).emit(ground, new THREE.Vector3(0, 3.4, 0), {
      n: Math.round(22 + strength * 20), speed: 5 + strength * 4,
      spread: 0.5, life: 0.6, color: fx.core,
    });
  }

  /**
   * 环形横扫：绕角色转一圈的月牙。回旋斩那种「一圈扫过去」用它。
   *
   * 做法是生成一小段扇形，然后在生命期里**绕 Y 轴转满一圈** ——
   * 直接生成一个整环没有"扫"的动势，读起来只是一个圈在变大。
   */
  sweepArc(position, {
    radius = 1.7, y = 0.95, turns = 1, strength = 1, style = null,
  } = {}) {
    const fx = resolveBladeFx(style);
    const span = Math.PI * 0.5;
    /* 用斩击弧那套材质而不是冲击环的：这是一道**刃**在扫，不是一圈波在推。
       两者的着色器差别正在这里 —— 刃有内薄外厚的截面和一条前缘热边，
       环是外缘锐、内缘拖尾。用错的话回旋斩看起来会像地上冒了个光圈。 */
    const mesh = new THREE.Mesh(
      new THREE.RingGeometry(radius * 0.5, radius, 40, 1, 0, span),
      createSlashMaterial(Math.random() * 100, {
        inner: radius * 0.5, outer: radius, color: fx.edge, hotColor: fx.core,
      })
    );
    setFxLayer(mesh, fx);
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.set(position.x, position.y + y, position.z);
    this.burst.spawn(mesh, 0.3, (m, t) => {
      m.rotation.z = -t * Math.PI * 2 * turns;
      m.scale.setScalar((0.7 + t * 0.55) * strength);
      // sin 包络：扫到中途最亮，两头淡 —— 这是"扫过去"而不是"出现再消失"
      advanceVfxMaterial(m.material, t, Math.sin(Math.PI * t) * 0.95 * fx.intensity);
    });
    // 扫过的地方甩出火花，沿切线飞
    const angle = Math.random() * Math.PI * 2;
    (fx.overlay ? this.goldSparks : this.sparks).emit(
      new THREE.Vector3(position.x + Math.cos(angle) * radius, position.y + y, position.z + Math.sin(angle) * radius),
      null,
      { n: Math.round(10 + strength * 12), speed: 4.5, life: 0.32, color: fx.core }
    );
  }

  /**
   * 向内收束：蓄力用。粒子从外圈往中心冲，再配一个收缩的环。
   * 蓄力的观感全在「往里收」—— 往外扩的粒子读起来是释放，不是积蓄。
   */
  converge(position, { radius = 2.6, strength = 1, style = null } = {}) {
    const fx = resolveBladeFx(style);
    const center = position.clone();
    center.y += 0.9;
    const n = Math.round(26 + strength * 18);
    for (let i = 0; i < n; i += 1) {
      const angle = (i / n) * Math.PI * 2 + Math.random() * 0.3;
      const r = radius * (0.7 + Math.random() * 0.5);
      const from = new THREE.Vector3(
        center.x + Math.cos(angle) * r,
        0.1 + Math.random() * 1.7,
        center.z + Math.sin(angle) * r
      );
      // 初速直接指向中心：Sparks 的 drag 会让它减速，正好像被吸住
      const dir = center.clone().sub(from).normalize();
      (fx.overlay ? this.goldSparks : this.sparks).emit(
        from, dir, { n: 1, speed: 6.5, spread: 0.05, life: 0.42, color: fx.edge }
      );
    }
    // 收缩环：从大到小，和粒子同向
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(radius * 0.92, radius, 40),
      new THREE.MeshBasicMaterial({
        color: fx.edge, transparent: true, opacity: 0,
        side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending,
      })
    );
    setFxLayer(ring, fx);
    ring.rotation.x = -Math.PI / 2;
    ring.position.set(position.x, position.y + 0.06, position.z);
    this.burst.spawn(ring, 0.45, (m, t) => {
      m.scale.setScalar(1 - t * 0.82);
      m.material.opacity = t * (1 - t) * 3.2 * fx.intensity;
    });
  }

  /**
   * 大斩击面：沿挥击方向张开的巨大月牙，竖着立在角色前方。
   * slash() 那个小月牙是贴在手上的，这个是「这一刀劈开了空间」的尺度。
   */
  crescent(position, direction, strength = 1, tilt = 0, style = null) {
    const fx = resolveBladeFx(style);
    const dir = direction.clone().setY(0);
    if (dir.lengthSq() < 1e-6) return;
    dir.normalize();
    // 基准 1.2：招式表里最大的 scale 是 2.3，1.2×2.3 = 2.76m，正好卡在相机距离内
    const size = 1.2 * strength;
    const mesh = new THREE.Mesh(
      new THREE.RingGeometry(size * 0.62, size, 40, 1, Math.PI * 0.08, Math.PI * 0.84),
      createSlashMaterial(Math.random() * 100, {
        inner: size * 0.62, outer: size, color: fx.edge, hotColor: fx.core,
      })
    );
    setFxLayer(mesh, fx);
    // 月牙面法线朝挥击方向，再绕该方向倾一个角度（0 = 竖直劈，±π/2 = 横扫）
    mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), dir);
    mesh.rotateZ(tilt);
    mesh.position.set(
      position.x + dir.x * 1.15,
      position.y + 1.0,
      position.z + dir.z * 1.15
    );
    this.burst.spawn(mesh, 0.26, (m, t) => {
      m.scale.set(1 + t * 0.9, 1 + t * 0.35, 1);
      advanceVfxMaterial(m.material, t, 0.95 * fx.intensity);
    });
  }

  /**
   * 地面刻痕：沿运动方向铺一条深色带子，冲刺过后留下的痕。
   * 这个是**减法**的 —— 用正常混合的暗色而不是加法的亮色，
   * 加法混合在浅色地面上根本压不出"刻痕"的感觉，只会更亮。
   */
  groundScar(position, direction, { length = 3.4, width = 0.5 } = {}) {
    const dir = direction.clone().setY(0);
    if (dir.lengthSq() < 1e-6) return;
    dir.normalize();
    const mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(width, length),
      new THREE.MeshBasicMaterial({
        color: 0x120c0a, transparent: true, opacity: 0, depthWrite: false,
      })
    );
    mesh.rotation.x = -Math.PI / 2;
    mesh.rotation.z = -Math.atan2(dir.x, dir.z);
    mesh.position.set(position.x - dir.x * length * 0.4, 0.012, position.z - dir.z * length * 0.4);
    this.burst.spawn(mesh, 0.9, (m, t) => {
      m.material.opacity = (1 - t) * 0.5;
    });
  }

  /** 前向火花锥：连刺那种「一下一下往前扎」的即时反馈 */
  sparkCone(position, direction, strength = 1, style = null) {
    const fx = resolveBladeFx(style);
    const dir = direction.clone().setY(0.12).normalize();
    (fx.overlay ? this.goldSparks : this.sparks).emit(position, dir, {
      n: Math.round(12 + strength * 14), speed: 7 + strength * 4,
      spread: 0.28, life: 0.24, color: fx.core,
    });
    (fx.overlay ? this.goldChunks : this.chunks).emit(position, dir, {
      n: Math.round(2 + strength * 4), speed: 4.5, spread: 0.4, life: 0.4, color: fx.edge,
    });
  }

  /* ═══════════════════════════════════════════════════════════════════
   * 法术特效。
   *
   * 美术方向刻意选了**符咒 / 水墨**而不是常见的火球闪电：
   * 这套渲染是三色量化 + 描边的水墨 NPR，朱红和墨黑本来就是它的语言。
   * 一团橙黄色的火焰在这里会立刻显得是外来的贴图，而一枚朱红符印
   * 只用现有的两个颜色就能成立，还不用加任何纹理资源。
   * ═══════════════════════════════════════════════════════════════════ */

  /**
   * 符阵：地面上旋转的双环 + 放射刻度。施法起手和范围技都用它。
   * 两环**反向**旋转 —— 同向转看着像一个圆盘在滑，反向才有"阵在运转"的感觉。
   */
  sigil(position, { radius = 1.9, life = 0.75, spin = 1.6, color = RED } = {}) {
    const group = new THREE.Group();
    const mk = (inner, outer, segments) =>
      new THREE.Mesh(
        new THREE.RingGeometry(inner, outer, segments),
        new THREE.MeshBasicMaterial({
          color, transparent: true, opacity: 0, side: THREE.DoubleSide,
          depthWrite: false, blending: THREE.AdditiveBlending,
        })
      );
    const outerRing = mk(radius * 0.92, radius, 64);
    const innerRing = mk(radius * 0.5, radius * 0.56, 48);
    group.add(outerRing, innerRing);

    // 放射刻度：12 根细条，撑在两环之间
    const ticks = new THREE.Group();
    for (let i = 0; i < 12; i += 1) {
      const angle = (i / 12) * Math.PI * 2;
      const tick = new THREE.Mesh(
        new THREE.PlaneGeometry(0.045, radius * 0.32),
        new THREE.MeshBasicMaterial({
          color: PAPER, transparent: true, opacity: 0, side: THREE.DoubleSide,
          depthWrite: false, blending: THREE.AdditiveBlending,
        })
      );
      tick.position.set(Math.cos(angle) * radius * 0.74, 0, Math.sin(angle) * radius * 0.74);
      tick.rotation.set(-Math.PI / 2, 0, -angle);
      ticks.add(tick);
    }
    group.add(ticks);
    group.rotation.x = -Math.PI / 2;
    group.position.set(position.x, position.y + 0.03, position.z);
    group.frustumCulled = false;
    this.burst.spawn(group, life, (m, t) => {
      // 起手快速张开、末尾快速收掉；中段稳定运转
      const open = Math.min(1, t * 5);
      const fade = t < 0.75 ? 1 : 1 - (t - 0.75) / 0.25;
      m.scale.setScalar(0.35 + open * 0.65);
      m.children[0].rotation.z = t * spin * Math.PI * 2;
      m.children[1].rotation.z = -t * spin * Math.PI * 2 * 1.6;   // 反向
      m.children[2].rotation.z = t * spin * Math.PI * 0.8;
      for (const child of m.children) {
        if (child.material) child.material.opacity = fade * 0.9;
        for (const leaf of child.children ?? []) {
          if (leaf.material) leaf.material.opacity = fade * 0.75;
        }
      }
    });
  }

  /**
   * 闪雷：从空中劈到地面的折线。
   *
   * 用**两片十字交叉**的折线带，而不是一片：单片在侧对着相机时会瘦成一条线，
   * 十字交叉从任何角度看都有厚度。这比做billboard（每帧转向相机）简单得多，
   * 而且不需要把相机传进特效层。
   */
  bolt(position, { height = 7, width = 0.3, segments = 9, life = 0.22 } = {}) {
    const jitter = [];
    for (let i = 0; i <= segments; i += 1) {
      const t = i / segments;
      // 两端收窄、中段抖得厉害，读起来才像放电而不是折纸
      const amp = Math.sin(Math.PI * t) * width * 3.2;
      jitter.push({ t, dx: (Math.random() * 2 - 1) * amp, dz: (Math.random() * 2 - 1) * amp });
    }
    for (const axis of [0, Math.PI / 2]) {
      const positions = [];
      for (const j of jitter) {
        const y = height * (1 - j.t);
        const px = j.dx;
        const pz = j.dz;
        // 沿这一片的展开方向给出带宽
        const w = width * (0.35 + Math.sin(Math.PI * j.t) * 0.9);
        positions.push(px - w, y, pz, px + w, y, pz);
      }
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
      const index = [];
      for (let i = 0; i < segments; i += 1) {
        const a = i * 2;
        index.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
      }
      geometry.setIndex(index);
      const mesh = new THREE.Mesh(
        geometry,
        new THREE.MeshBasicMaterial({
          color: PAPER, transparent: true, opacity: 0, side: THREE.DoubleSide,
          depthWrite: false, blending: THREE.AdditiveBlending,
        })
      );
      mesh.position.set(position.x, 0.02, position.z);
      mesh.rotation.y = axis;
      mesh.frustumCulled = false;
      this.burst.spawn(mesh, life, (m, t) => {
        // 闪两下：亮—暗—更亮—灭，比单纯淡出像放电
        m.material.opacity = (1 - t) * (t < 0.35 ? 1 : 0.55 + Math.sin(t * 22) * 0.45);
      });
    }
    // 落点：地面冲击 + 向上溅的火花
    this.groundBurst(position, 1.1);
  }

  /**
   * 护盾：罩在角色身上的多面体壳 + 脚下符环。
   * 用 IcosahedronGeometry 的**线框**：实体壳会把角色挡住，
   * 而线框既能读出"有个罩子"，又看得见里面的人。
   */
  ward(position, { radius = 1.35, life = 1.0 } = {}) {
    const shell = new THREE.Mesh(
      new THREE.IcosahedronGeometry(radius, 1),
      new THREE.MeshBasicMaterial({
        color: PAPER, transparent: true, opacity: 0, wireframe: true,
        depthWrite: false, blending: THREE.AdditiveBlending,
      })
    );
    shell.position.set(position.x, position.y + 0.95, position.z);
    shell.frustumCulled = false;
    this.burst.spawn(shell, life, (m, t) => {
      const pop = Math.min(1, t * 6);                 // 快速张开
      m.scale.setScalar(0.4 + pop * 0.6 + Math.sin(t * 18) * 0.02);
      m.rotation.y = t * 1.4;
      m.rotation.x = t * 0.6;
      m.material.opacity = (t < 0.6 ? 0.55 : 0.55 * (1 - (t - 0.6) / 0.4)) * pop;
    });
    this.sigil(position, { radius: radius * 1.25, life: life * 0.85, spin: 1.1 });
  }

  /**
   * 施法投射物。onArrive(位置) 由玩法层给，特效层不碰伤害。
   *
   * `track` 是取位函数 `() => Vector3 | null`（不是敌人对象），配合
   * `turnRate`（弧度/秒）和 `hitRadius`（多近算命中）构成追踪弹。
   * 不传就是原来的直线弹，武器弹道走的就是那条路径。
   */
  cast(position, direction, {
    speed = 16, range = 9, scale = 1, onArrive = null,
    track = null, turnRate = 0, hitRadius = 0, muzzle = false,
  } = {}) {
    const from = position.clone();
    /* 法术传进来的是角色脚下，需要抬到胸口；枪械传进来的已经是真枪口世界坐标，
       再抬 1.05m 会让弹丸从头顶飞出去。 */
    if (!muzzle) from.y += 1.05;
    from.addScaledVector(direction, 0.5);
    this.projectiles.spawn({
      position: from, direction, speed, range, scale, onArrive, track, turnRate, hitRadius,
    });
    // 出手的推掌爆点
    this.sparkCone(from, direction, scale * 1.2);
  }

  /** 残影绑定。角色加载完调一次 */
  bindAfterimage(skinnedMeshes) {
    this.afterimage.bind(skinnedMeshes);
  }

  /** on = 这一帧要不要留残影。at 是角色当前世界位置（按距离拍，见 Afterimage.emit） */
  setGhost(on, dt, at, opts) {
    this.afterimage.emit(on, dt, { ...opts, at });
  }

  /** 拖尾亮度。攻击时给 1，平时给 0，中间由这里做阻尼 */
  setTrail(target, dt, style = null) {
    this.trail.setStyle(style, dt);
    const rate = target > this.trailStrength
      ? style?.trailAttack ?? DEFAULT_BLADE_FX.trailAttack
      : style?.trailRelease ?? DEFAULT_BLADE_FX.trailRelease;
    const k = 1 - Math.exp(-rate * dt);
    this.trailStrength += (target - this.trailStrength) * k;
  }

  setCharge(level, style = null) {
    this.chargeLevel = level;
    if (style) {
      this.charge.material.color.set(style.edge ?? DEFAULT_BLADE_FX.edge);
      this.chargeGain = style.intensity ?? 1;
      setFxLayer(this.charge, style);
    }
  }

  update(dt, handBone, bladeEnds = null) {
    this.trail.update(handBone, this.trailStrength, bladeEnds);
    this.burst.update(dt);
    this.sparks.update(dt);
    this.chunks.update(dt);
    this.goldSparks.update(dt);
    this.goldChunks.update(dt);
    this.afterimage.update(dt);
    this.projectiles.update(dt);

    // 蓄力粒子
    if (this.chargeLevel > 0.01 && handBone) {
      this._chargeTime += dt;
      const center = handBone.getWorldPosition(new THREE.Vector3());
      const position = this.charge.geometry.attributes.position;
      for (let i = 0; i < this.chargeSeeds.length; i += 1) {
        const seed = this.chargeSeeds[i];
        // 收束进度循环：从外向内，到中心后重生
        const p = (this._chargeTime * seed.speed + seed.phase) % 1;
        const radius = seed.radius * (1 - p) * this.chargeLevel;
        position.setXYZ(
          i,
          center.x + seed.dir.x * radius,
          center.y + seed.dir.y * radius,
          center.z + seed.dir.z * radius
        );
      }
      position.needsUpdate = true;
      this.charge.material.opacity = this.chargeLevel * this.chargeGain;
      this.charge.visible = true;
    } else {
      this.charge.visible = false;
    }
  }

  clear() {
    this.burst.clear();
    this.sparks.clear();
    this.chunks.clear();
    this.goldSparks.clear();
    this.goldChunks.clear();
    this.afterimage.clear();
    this.projectiles.clear();
    this.trail.samples.length = 0;
    this.trail.mesh.visible = false;
  }

  /**
   * 预热：把所有会用到自定义着色器的特效各放一个，编译完再收掉。
   *
   * ── 为什么需要 ──
   * 斩击弧 / 冲击环 / 气浪柱现在是 ShaderMaterial，而 ShaderMaterial 是
   * **第一次绘制时**才编译的。不预热的话第一次挥刀、第一次砸地各要在那一帧
   * 同步编译一次 —— 表现就是"打第一下顿一下"，和导入技能那次是同一个病。
   *
   * ── 为什么埋在地下 ──
   * 和 ImportedCasting.warmup 同一个手法：放在 y = -400，编译真的发生了，
   * 但玩家一帧都看不到。放在原点的话加载完那一瞬间会闪一片红。
   *
   * ── 为什么每种只放一个 ──
   * 程序变体是按 **cacheKey**（着色器源码 + defines）去重的，同一个
   * `createSlashMaterial` 造出来的十个实例源码完全一样，编译一次就够。
   * seed 是 uniform，不进 cacheKey。
   *
   * @param {THREE.WebGLRenderer} renderer
   * @param {THREE.Camera} camera
   * @param {?THREE.WebGLRenderTarget} target 编译时绑定的渲染目标。
   *   **必须传**游戏真正渲染到的那个：three 把输出色彩空间写进 program 的
   *   cacheKey（直出画布 `srgb`、渲到 target `srgb-linear`），不绑的话编出来
   *   的是游戏一帧都用不上的另一份变体 —— 预热"成功"但第一次挥刀照样卡。
   */
  async warmup(renderer, camera, target = null, { signal = null } = {}) {
    if (signal?.aborted) return;
    const buried = new THREE.Vector3(0, -400, 0);
    const dir = new THREE.Vector3(0, 0, 1);
    const revealed = [];
    const clearWarmup = () => {
      this.burst.frozen = false;
      for (const mesh of revealed) mesh.visible = false;
      this.clear();
    };
    signal?.addEventListener("abort", clearWarmup, { once: true });

    this.slash(buried, dir, 1);
    this.impact(buried, 1);
    this.groundBurst(buried, 1);
    this.pillar(buried, 1);
    this.sweepArc(buried, { radius: 1.6 });
    this.crescent(buried, dir, 1);
    this.sigil(buried, {});
    this.ward(buried, {});
    this.rushLines(buried, dir, 1);
    this.cast(buried, dir, { range: 1 });
    // 先推进一帧：有些特效的 animate 里才第一次写 uniform
    this.burst.update(1 / 60);

    /* 刀光拖尾和残影**不是 spawn 出来的**，是由 update 驱动的常驻网格 ——
     * 光 spawn 一圈特效碰不到它们，它们的 program 会留到第一次挥刀时现编。
     * 实测就是这两个：揭幕后 98 个 program，第一次轻攻击 +2，那一帧卡 1763ms。
     *
     * 这里让它们**可见**一帧。compile 走的是 traverse（收材质，不看
     * visible），但 traverseVisible（收灯光）和实际渲染都看，而
     * MeshBasicMaterial 的 program 里带雾、带贴图组合这些 defines，
     * 只有真的进过一次渲染管线才保证编的是要用的那份。 */
    const reveal = (mesh) => {
      if (!mesh || mesh.visible) return;
      mesh.visible = true;
      revealed.push(mesh);
    };
    reveal(this.trail.mesh);
    /* 残影槽的结构是 `{ parts, age, life }`，`parts` 才是数组。
       之前写成直接遍历 slot，抛 "group is not iterable" —— 而这个异常发生在
       预热里，被 preload 的 cap() 吞成一条 warning，**近战特效整段没预热**。
       症状是首次挥刀又开始卡，但控制台只有一行不起眼的警告。 */
    for (const slot of this.afterimage.ghosts ?? []) {
      for (const part of slot.parts ?? []) reveal(part.ghost);
    }

    /* ── 这段期间**绝对不能**让特效被回收 ──
     * three 的 compileAsync 拿到一份材质清单后，用 setTimeout 反复轮询
     * 每个材质的 `program.isReady()`。这些特效寿命只有 0.2~0.6 秒，而主循环
     * 每帧都在 vfx.update() 里回收过期的 —— 材质一旦 dispose，
     * `materialProperties.currentProgram` 变成 undefined，下一次轮询就抛
     *   TypeError: Cannot read properties of undefined (reading 'isReady')
     *
     * 这个异常是从 **setTimeout 回调**里冒出来的，不在 Promise 的执行链上，
     * 所以 `.catch()` 拦不住它，而那个 Promise **永远不会 resolve 也不会
     * reject** —— await 它的调用方就此挂死。实测表现是加载画面永远停在
     * "准备战斗特效…"。这比"预热失败"严重得多：一个本该只影响手感的优化，
     * 变成了游戏根本进不去。
     *
     * 所以在编译期间把回收关掉。用标志而不是"编译完再 spawn"，是因为
     * 必须先 spawn 才有材质可编译 —— 这两件事没法调换顺序。 */
    this.burst.frozen = true;
    try {
      if (signal?.aborted) return;
      /* 直接编译整个场景。这里**不需要**像 ImportedCasting 那样收窄范围：
         特效全部挂在主场景下（Vfx 构造时拿到的就是它），而收窄的那个理由
         （compile 从 targetScene 取灯光，探针组没灯会编出零光变体）在这里
         反而要求用整个场景。 */
      if (renderer?.compileAsync) {
        /* **只编译特效自己的东西**，不要整个场景。
         * 全场景编译在软件光栅下要几十秒，而这些特效只占其中一小部分 ——
         * 更糟的是它会和 preload 里其它几步重复编译同一批材质，超时之后
         * 那个被放弃的轮询还在跑，撞上 dispose 就抛 TypeError 把整页搞挂。
         * 灯光仍然从真实场景取（第三个参数），否则编出零光变体。 */
        const probe = new THREE.Group();
        probe.children = [
          this.burst.items.map((i) => i.mesh),
          this.trail.mesh,
          this.sparks.points, this.chunks.points, this.charge,
          ...this.afterimage.ghosts.flatMap((s) => (s.parts ?? []).map((p) => p.ghost)),
        ].flat().filter(Boolean);
        const previousTarget = renderer.getRenderTarget?.() ?? null;
        renderer.setRenderTarget(target);           // 见形参 target 的说明
        const done = renderer.compileAsync(probe, camera, this.scene);
        renderer.setRenderTarget(previousTarget);   // 只需要在**发起**时绑上
        try { await done; } finally {
          probe.children = [];
          renderer.setRenderTarget(previousTarget);
        }
      }
    } finally {
      signal?.removeEventListener("abort", clearWarmup);
      /* abort 回调已在超时当下复位。迟到的 compileAsync 不得再隐藏或清理
         共享网格，否则会干扰揭幕后真正的近战特效。 */
      if (!signal?.aborted) clearWarmup();
    }
  }
}
