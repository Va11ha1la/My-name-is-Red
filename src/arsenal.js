/**
 * 武器库：五件可切换武器的数据表 + 运行时。
 *
 * ── 一件武器 = 一个 GLB + 一条部署动画 ──
 * 每件都有一条**一次性**动画，正放 = 部署、倒放 = 收回。这一点和人车变形
 * 不同：那个必须是两段独立 subclip（人变车和车变人的中间路径不一样），
 * 武器展开是可逆的机械动作，倒放就是收回，物理上说得通，也省一半资产。
 *
 * 五件的动画各不相同，但生成器是同一个（tools/mocap/scripts/build_weapon_animation.py），
 * 因为它们共享同一条硬规矩：**最终吸附前在体外校正朝向，最后只做直线位移**。
 * 不这么分，零件会一边穿进本体一边转，快完成时像麻花。
 *
 * ── CALIBRATION 全部是**看出来**的，不是算出来的 ──
 * 上一把武器的"柄在哪一端"我用三条几何判据判了两次，两次都反了，
 * 而且第二次脚本还打了"2 条判据一致 ✓" —— 一个自信的错答案比没答案更坏。
 * 那三条判据（尖更细 / 柄是圆杆 / 护手偏柄）实现都没错，是**前提不成立**。
 *
 * 所以这次的做法是：在 weapon-preview.html?arsenal 里给每件武器的主轴两端
 * 各放一颗色球（绿=正端 蓝=负端），在 **three.js 空间**里渲出来直接读。
 * 不在 Blender 里读 —— 那边和 glTF 差一次 Y-up 转换，跨空间推导正是
 * 墙跑那次两个相消符号错的来源。看到什么写什么，没有中间推导。
 *
 * 实测结论（都有截图）：
 *   千刃    主轴 Y，红缠柄+鬼面护手在 **Y 正端**，刀尖在负端
 *   朱雀戟  主轴 Y，杆尾在 **Y 正端**，月刃在负端
 *   贯日    主轴 Z，握把在 **Z 正端**，枪口在负端   ← 和刀相反，必须逐件看
 *   浮游炮 / 镇岳炮台  不握在手上，不需要柄
 */

import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { setFxLayer } from "./fxlayers.js";

/** 目标长度（米）。角色 1.8m，武器按这个尺度显得合手 */
const TARGET = { qianren: 1.62, zhuque: 2.15, guanri: 1.75, fuyou: 0.42, zhenyue: 1.25 };

/**
 * 握持姿态。**按武器类型分档**，不是所有武器一个姿势。
 *
 * ── 为什么必须分 ──
 * 之前 weaponrack.js 对三件手持武器写死同一组 `position(0,0.02,0)` +
 * 「刀身沿手骨 +Y」。刀这样握是对的，但：
 *   长柄（朱雀戟 2.15m）正握会让整根杆子从手心直直戳出去，
 *     真实握法是握在偏后处、斜过肩，所以要往柄尾退一段并压低角度；
 *   枪械（贯日）根本不是「沿手骨伸出去」，握把和枪管有夹角，
 *     正握会让枪浮在手外面斜指天 —— 那正是「好多武器都是浮空的」。
 *
 * 三个量都写在**手骨局部空间**：
 *   offset   握点相对手骨原点的偏移（米，会按父链缩放换算）
 *   tilt     绕手骨 Z 轴的俯仰（弧度，正 = 尖端抬起）
 *   roll     绕武器自身长轴的滚转（弧度），调"刀刃朝哪边"
 *
 * 数是调出来的，不是算出来的 —— 和 CALIBRATION 同一条规矩（见文件头）：
 * 姿态是美术决定，只能看着改。
 */
export const GRIP_POSE = {
  /* 刀：正握，柄贴手心。原来的姿态本来就对，保持。 */
  melee_blade: { offset: [0, 0.02, 0], tilt: 0, roll: 0 },
  /* 长柄：折叠态也比刀长，待机时把尖端抬到腰线以上，避免杆尾/刃端插地。
     略向手外侧移，防止折叠月刃穿进大腿护甲。 */
  melee_pole: { offset: [0.035, 0.08, 0.09], tilt: 0.46, roll: -0.08 },
  /* 枪械：握把贴手心、枪管略微下压指向前方。
     枪不该沿手骨轴伸出去，那样会斜指天。 */
  ranged: { offset: [0.015, 0.01, 0.015], tilt: -0.30, roll: 0.12 },
};

/** 武器 → 用哪一档握姿。没写就按 kind 回退。 */
function gripPoseFor(spec) {
  if (spec.grip && GRIP_POSE[spec.grip]) return GRIP_POSE[spec.grip];
  if (spec.kind === "ranged") return GRIP_POSE.ranged;
  return GRIP_POSE.melee_blade;
}

/**
 * 五件武器。
 *
 *   slot     back = 背在背上握在手里 · bike = 摩托形态的挂载武器
 *   axis     主轴（three.js 空间，实测）
 *   gripEnd  握持端在主轴的正端还是负端（实测，见文件头）
 *   clip     GLB 里那条唯一动画的名字（verify-weapons.mjs 核对过）
 *   deploy   部署动画的语义标签，给 UI 和调试用
 *   ranged   远程武器：有弹道，不走近战扇形判定
 */
export const ARSENAL = [
  {
    key: "qianren",
    label: "千刃",
    kind: "melee",
    slot: "back",
    file: "/models/weapons/qianren.glb",
    clip: "Qianren_Shatter",
    deploy: "碎裂重组",
    axis: "Y",
    gripEnd: +1,
    grip: "melee_blade",
    length: TARGET.qianren,
    /* 单侧刃缘。from/to 是从握点到武器末端的归一化区间；side=-1 选刀身
     * 局部 -Y 那一边。刃光和拖尾共用这份几何事实，不能各猜一次。 */
    bladeEdge: { from: 0.08, to: 0.985, side: -1 },
    /* 碎裂是"打出去再回来"的招式演出，不是常驻姿态：
     * 动画首尾都是完整的刀，中段才是散开的。所以它的 deployTime 是
     * **一次性播放**的时长，播完回到握持态，而不是停在末帧。 */
    oneShot: true,
    reach: 1.15,
    damage: 1.25,
  },
  {
    key: "zhuque",
    label: "朱雀戟",
    kind: "melee",
    slot: "back",
    file: "/models/weapons/zhuque.glb",
    clip: "Zhuque_Unfold",
    deploy: "折叠展开",
    axis: "Y",
    gripEnd: +1,
    grip: "melee_pole",
    length: TARGET.zhuque,
    /* 长柄本身不发光，只让末端月刃的外侧刃口亮。 */
    bladeEdge: { from: 0.72, to: 0.995, side: -1 },
    oneShot: false,
    // 长柄：够得远、挥得慢
    reach: 1.55,
    damage: 1.1,
  },
  {
    key: "guanri",
    label: "贯日",
    kind: "ranged",
    slot: "back",
    file: "/models/weapons/guanri.glb",
    clip: "Guanri_Slide",
    deploy: "枪管滑出",
    axis: "Z",
    gripEnd: +1,      // 握把在 Z 正端 —— 和两把近战相反，实测
    grip: "ranged",
    length: TARGET.guanri,
    oneShot: false,
    ranged: { speed: 46, life: 1.1, damage: 9, cooldown: 0.32, spread: 0.012 },
  },
  {
    key: "fuyou",
    label: "浮游炮",
    kind: "drone",
    slot: "bike",
    file: "/models/weapons/fuyou.glb",
    clip: "Fuyou_Assemble",
    deploy: "组装升起",
    axis: "Z",
    gripEnd: 0,
    length: TARGET.fuyou,
    oneShot: false,
    count: 4,          // 四门，绕车环绕
    ranged: { speed: 34, life: 1.4, damage: 6, cooldown: 0.5, spread: 0.05 },
  },
  {
    key: "zhenyue",
    label: "镇岳炮台",
    kind: "turret",
    slot: "bike",
    file: "/models/weapons/zhenyue.glb",
    clip: "Zhenyue_Deploy",
    deploy: "折叠架设",
    axis: "Z",
    gripEnd: 0,
    length: TARGET.zhenyue,
    oneShot: false,
    ranged: { speed: 28, life: 1.8, damage: 22, cooldown: 1.15, spread: 0 },
  },
];

export { gripPoseFor };

export const BY_KEY = new Map(ARSENAL.map((w) => [w.key, w]));
export const HAND_WEAPONS = ARSENAL.filter((w) => w.slot === "back");
export const BIKE_WEAPONS = ARSENAL.filter((w) => w.slot === "bike");

const AXIS_VEC = {
  X: new THREE.Vector3(1, 0, 0),
  Y: new THREE.Vector3(0, 1, 0),
  Z: new THREE.Vector3(0, 0, 1),
};

// 每帧复用的临时量：握点同步在 update 循环里跑，不能每帧 new
const _mA = new THREE.Matrix4();
const _mB = new THREE.Matrix4();
const _v = new THREE.Vector3();

/**
 * 一件已加载的武器。
 *
 * 层级：socket（挂骨骼/车上） → align（摆正+缩放） → model（GLB 原样）
 * align 负责把「实测主轴 + 握持端」转成统一约定：**握持端在原点、指向 +X**。
 * 这样上层完全不用关心某件武器原本躺在哪个轴上。
 */
export class ArsenalPiece {
  constructor(spec) {
    this.spec = spec;
    this.loaded = false;
    this.root = new THREE.Group();
    this.root.name = `weapon-${spec.key}`;
    this.align = new THREE.Group();
    this.align.name = "align";
    this.root.add(this.align);
    this.mixer = null;
    this.action = null;
    this.clip = null;
    this.deployT = 0;       // 0 = 收纳，1 = 完全部署
    this.playing = false;
    this.bladeGlow = 0;
    this.bladeGlowUniform = { value: 0 };
    this.bladeGlowMeshes = [];
    this.bladeGlowMaterial = null;
    this.bladeGlowGain = 1;
    this._bladeOuterTarget = new THREE.Color(0xe0301e);
    this._bladeCoreTarget = new THREE.Color(0xfff4e8);
    this.bladeEdgePath = null;
    this.bladeLight = null;
  }

  async load(loader = new GLTFLoader()) {
    if (this.loaded) return true;
    try {
      const gltf = await loader.loadAsync(this.spec.file);
      this.#build(gltf);
      this.loaded = true;
      return true;
    } catch (error) {
      console.warn(`[arsenal] ${this.spec.key} 加载失败：`, error);
      return false;
    }
  }

  #build(gltf) {
    this.model = gltf.scene;
    this.model.traverse((o) => {
      if (!o.isMesh) return;
      o.castShadow = true;
      o.receiveShadow = false;
      // 部件在动画里会飞出原包围盒，剔除会闪
      o.frustumCulled = false;
      /* Rodin 的 metalness 常在 0.8 以上，而这套场景只有两盏灯 ——
       * 高金属度没有环境反射可采，读出来就是一块死黑。实拍确认过：
       * 千刃背在背上时刀身的分段刀片和朱红缝全被压没了。
       * enemy.js 对 Tripo 的贴图做过同一件事（那边是压高光防死白），
       * 判据一样：**贴图要保留，只压材质参数**。改 color 会把整张图染色。 */
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      for (const m of mats) {
        if (!m) continue;
        m.metalness = Math.min(m.metalness ?? 0, 0.12);
        m.roughness = Math.max(m.roughness ?? 0.8, 0.55);
        /* 朱红缝要在三色量化里活下来。NPR 保留"明显偏红"的像素，
         * 而 Rodin 烘的红偏暗、过不了那个阈值 —— 给一点自发光把它顶上去。
         * 用 emissiveMap = map 而不是纯色：只有贴图里本来就红的地方才亮。 */
        if (m.emissive && m.map && !m.emissiveMap) {
          m.emissiveMap = m.map;
          m.emissive.setHex(0x442018);
          m.emissiveIntensity = 0.55;
        }
        m.needsUpdate = true;
      }
    });

    const inner = new THREE.Group();
    inner.name = "oriented";
    inner.add(this.model);
    this.align.add(inner);
    this.oriented = inner;

    /* 摆正：把「握持端 → 另一端」这个方向转到 +X。
     * gripEnd = +1 表示握持端在主轴正端，那么"从握持端指向刀尖"就是主轴**负**方向。 */
    const axis = AXIS_VEC[this.spec.axis];
    const fromGrip = axis.clone().multiplyScalar(this.spec.gripEnd >= 0 ? -1 : 1);
    if (this.spec.gripEnd !== 0) {
      inner.quaternion.setFromUnitVectors(fromGrip, AXIS_VEC.X);
    }

    // 量实际包围盒（动画摆在第 1 帧的状态）来定缩放和握点偏移
    this.model.updateWorldMatrix(true, true);
    const box = new THREE.Box3().setFromObject(this.model);
    const size = box.getSize(new THREE.Vector3());
    const rawLength = Math.max(size.x, size.y, size.z);
    this.rawLength = rawLength;

    const clip = gltf.animations.find((c) => c.name === this.spec.clip) ?? gltf.animations[0];
    if (!clip) {
      console.warn(`[arsenal] ${this.spec.key} 没有动画（期望 ${this.spec.clip}）`);
    } else {
      if (clip.name !== this.spec.clip) {
        console.warn(`[arsenal] ${this.spec.key} 动画名是 ${clip.name}，期望 ${this.spec.clip}`);
      }
      this.clip = clip;
      this.mixer = new THREE.AnimationMixer(this.model);
      const action = this.mixer.clipAction(clip);
      action.setLoop(THREE.LoopOnce, 1);
      action.clampWhenFinished = true;
      action.play();
      action.paused = true;
      action.time = 0;
      this.mixer.update(0);
      this.action = action;
    }

    /* 握点归零：摆正之后，握持端应该落在 align 的原点。
     * 转完之后握持端在局部 −X 或 +X 的极值处，直接把它平移回 0。
     * 不做这一步，武器会以"中点"挂在手上，看起来像抓着刀身中间。 */
    /* rawLength 和握点都必须在**部署完成态**量，不是第 1 帧。
     *
     * ── 第一版在这里量错了 ──
     * 加载后动画停在第 1 帧，而第 1 帧是**收纳态**：朱雀戟各节压缩到 22%，
     * 量出来只有 0.603m，于是为了凑 2.15m 被放大 3.57 倍 —— 展开之后就是
     * 一根 7.7m 的杆子戳出屏幕。浮游炮同理（第 1 帧是压扁堆叠）。
     *
     * "武器多长"这件事只有在完全展开时才有定义。所以先把动画推到末帧、
     * 量完再推回第 1 帧。两行代码，但少了它整个缩放体系都是错的。 */
    const restore = this.action ? this.action.time : 0;
    if (this.action && this.clip) {
      this.action.time = this.clip.duration;
      this.mixer.update(0);
    }
    inner.updateWorldMatrix(true, true);
    let finalBox = new THREE.Box3().setFromObject(inner);
    // 握点归零：摆正后 +X 是刀尖方向，所以握持端是 min.x。
    // 不做这一步，武器会以中点挂在手上，看起来像抓着刀身中间。
    if (this.spec.gripEnd !== 0) {
      inner.position.x -= finalBox.min.x;
      inner.updateWorldMatrix(true, true);
      finalBox = new THREE.Box3().setFromObject(inner);
    }
    const finalSize = finalBox.getSize(new THREE.Vector3());
    /* 手持武器摆正过（握持端→原点、指向 +X），所以长度就是 x 跨度。
     * 车载武器 gripEnd = 0 不摆正 —— 它们是一坨立体的东西，"长度"该取
     * 最大维。对 fuyou 取 x 会读到 0.969 而真实尺寸是 1.897，缩放差一倍。 */
    this.rawLength = this.spec.gripEnd !== 0
      ? finalSize.x
      : Math.max(finalSize.x, finalSize.y, finalSize.z);
    /* 上面这次归零只是**基准**，不是终值 —— 见 #syncGrip。
     * 部署动画会移动零件，所以「握持端在哪」每一帧都不一样。 */
    this.gripBaseX = inner.position.x;
    /* 必须在部署完成态提取刃缘：朱雀戟收纳时各节叠在一起，拿那一帧算轮廓
     * 会把发光带画到杆身上。提取结果写回每个真实网格的顶点属性，所以零件
     * 后续移动/碎裂时光仍然跟着零件走。 */
    this.#buildBladeEdge();
    if (this.action) {
      this.action.time = restore;
      this.mixer.update(0);
    }
    this.#syncGrip();
    console.info(
      `[arsenal] ${this.spec.key} 部署态 ${finalSize.x.toFixed(3)}×${finalSize.y.toFixed(3)}×${finalSize.z.toFixed(3)}` +
        ` · 取尺 ${this.rawLength.toFixed(3)} → 目标 ${this.spec.length}m` +
        `（缩放 ×${(this.spec.length / Math.max(1e-6, this.rawLength)).toFixed(3)}）`
    );
  }

  /**
   * 部署进度。to = 1 展开 / 0 收回；瞬时写，不做阻尼（阻尼交给调用方）。
   * 这条动画是可逆的：正放展开、倒放收回（见文件头）。
   */
  setDeploy(t) {
    this.deployT = THREE.MathUtils.clamp(t, 0, 1);
    if (!this.action || !this.clip) return;
    this.action.time = this.deployT * this.clip.duration;
    this.mixer.update(0);
    this.#syncGrip();
  }

  /**
   * 把握持端重新钉回 align 原点。
   *
   * ── 为什么必须跟着 deploy 走，而不是加载时算一次 ──
   * #build 里只在**部署完成态**归零了一次。但部署动画会移动零件，于是
   * 其它进度下握持端根本不在原点。实测漂移（align 局部单位）：
   *     贯日   收纳 −0.335 → 展开 0.000
   *     朱雀戟 收纳 +0.474 → 展开 0.000
   *     千刃   碎裂中段 −0.301（首尾都是 −0.004）
   * 这正是「武器浮在手外面」和「放完技能收回武器就偏了」的来源 ——
   * 一个静态偏移修不好一个随动画变化的量。
   *
   * 只在 gripEnd ≠ 0 时做：车载武器不握在手上，没有握点可言。
   */
  #syncGrip() {
    if (this.spec.gripEnd === 0 || !this.oriented) return;
    // 先归位到基准，量出来的才是「相对基准偏了多少」
    this.oriented.position.x = this.gripBaseX ?? 0;
    const minX = this.#alignSpaceMinX();
    if (minX === null) return;
    this.oriented.position.x -= minX;
  }

  /**
   * 整个武器在 **align 局部空间**里的最小 X。
   *
   * ── 为什么不用 Box3.setFromObject ──
   * 那个走 matrixWorld，量到的是**世界**盒。武器挂在手骨上，父链带着骨骼
   * 旋转和 ×1.804 的模型归一化缩放；世界盒的 min.x 和局部 min.x 之间差的是
   * 一次**旋转**，不是一个缩放系数，除不掉。所以这里自己把几何盒变换到
   * align 空间再取极值 —— 挂在哪、怎么转都不影响结果。
   */
  #alignSpaceMinX() {
    this.align.updateWorldMatrix(true, true);
    const toAlign = _mA.copy(this.align.matrixWorld).invert();
    let min = Infinity;
    this.oriented.traverse((o) => {
      if (!o.isMesh || !o.geometry || o.userData.weaponBladeGlow) return;
      if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
      const bb = o.geometry.boundingBox;
      if (!bb) return;
      const m = _mB.multiplyMatrices(toAlign, o.matrixWorld);
      /* 八个角全试：矩阵带旋转时只变换 min/max 两个点是错的 ——
         旋转后盒子在 X 轴上的极值可能来自任意一角。 */
      for (let i = 0; i < 8; i += 1) {
        _v.set(
          i & 1 ? bb.max.x : bb.min.x,
          i & 2 ? bb.max.y : bb.min.y,
          i & 4 ? bb.max.z : bb.min.z
        ).applyMatrix4(m);
        if (_v.x < min) min = _v.x;
      }
    });
    return Number.isFinite(min) ? min : null;
  }

  /** 缩放到目标长度。parentScale = 父骨骼链的世界缩放，要除掉 */
  applyScale(parentScale = 1) {
    const k = this.spec.length / Math.max(1e-6, this.rawLength ?? 1);
    this.align.scale.setScalar(k / Math.max(1e-6, parentScale));
    return k;
  }

  /**
   * 从部署完成态的真实网格提取一侧刃缘。
   *
   * 武器先被统一成「握点在 align 原点、尖端沿 +X」，所以沿 X 分箱，取每箱
   * 指定一侧的 Y 极值就是刃缘轮廓。顶点离轮廓越近，bladeEdgeGlow 权重越高。
   * 这比画一根笔直的假线可靠：朱雀戟是弯月刃，千刃又由 20 个活动零件组成。
   */
  #buildBladeEdge() {
    const edge = this.spec.bladeEdge;
    if (!edge || !this.oriented || !this.rawLength) return;

    this.align.updateWorldMatrix(true, true);
    const toAlign = this.align.matrixWorld.clone().invert();
    const meshes = [];
    const bins = 72;
    const minY = new Float32Array(bins).fill(Infinity);
    const maxY = new Float32Array(bins).fill(-Infinity);
    const minZ = new Float32Array(bins).fill(Infinity);
    const maxZ = new Float32Array(bins).fill(-Infinity);
    const p = new THREE.Vector3();

    this.oriented.traverse((mesh) => {
      if (!mesh.isMesh || !mesh.geometry?.attributes?.position || mesh.userData.weaponBladeGlow) return;
      const toLocal = new THREE.Matrix4().multiplyMatrices(toAlign, mesh.matrixWorld);
      const position = mesh.geometry.attributes.position;
      const points = new Float32Array(position.count * 3);
      for (let i = 0; i < position.count; i += 1) {
        p.fromBufferAttribute(position, i).applyMatrix4(toLocal);
        points[i * 3] = p.x;
        points[i * 3 + 1] = p.y;
        points[i * 3 + 2] = p.z;
        const t = THREE.MathUtils.clamp(p.x / this.rawLength, 0, 0.999999);
        const bin = Math.floor(t * bins);
        minY[bin] = Math.min(minY[bin], p.y);
        maxY[bin] = Math.max(maxY[bin], p.y);
        minZ[bin] = Math.min(minZ[bin], p.z);
        maxZ[bin] = Math.max(maxZ[bin], p.z);
      }
      meshes.push({ mesh, points });
    });
    if (!meshes.length) return;

    /* 有些窄分箱正好落在零件缝里。用最近的有效箱补齐，避免刃光在机械分段处
     * 断一格；真实的零件间隙仍然会保留，因为那里本来就没有三角面。 */
    for (let i = 0; i < bins; i += 1) {
      if (Number.isFinite(minY[i])) continue;
      let nearest = -1;
      for (let d = 1; d < bins; d += 1) {
        if (i - d >= 0 && Number.isFinite(minY[i - d])) { nearest = i - d; break; }
        if (i + d < bins && Number.isFinite(minY[i + d])) { nearest = i + d; break; }
      }
      if (nearest < 0) continue;
      minY[i] = minY[nearest];
      maxY[i] = maxY[nearest];
      minZ[i] = minZ[nearest];
      maxZ[i] = maxZ[nearest];
    }

    const material = new THREE.ShaderMaterial({
      name: `${this.spec.key}-blade-edge-glow`,
      uniforms: {
        uIntensity: this.bladeGlowUniform,
        uOuter: { value: new THREE.Color(0xe0301e) },
        uCore: { value: new THREE.Color(0xfff4e8) },
      },
      vertexShader: /* glsl */ `
        attribute float bladeEdgeGlow;
        varying float vBladeEdgeGlow;
        void main() {
          vBladeEdgeGlow = bladeEdgeGlow;
          vec3 lifted = position + normal * 0.0015;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(lifted, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uIntensity;
        uniform vec3 uOuter;
        uniform vec3 uCore;
        varying float vBladeEdgeGlow;
        void main() {
          float edge = smoothstep(0.02, 1.0, vBladeEdgeGlow);
          float alpha = edge * uIntensity;
          if (alpha < 0.004) discard;
          vec3 color = mix(uOuter * 1.25, uCore * 2.4, pow(edge, 3.0));
          gl_FragColor = vec4(color, alpha);
        }
      `,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      depthTest: true,
      side: THREE.DoubleSide,
      toneMapped: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
    });
    this.bladeGlowMaterial = material;

    const from = THREE.MathUtils.clamp(edge.from ?? 0, 0, 1);
    const to = THREE.MathUtils.clamp(edge.to ?? 1, from, 1);
    const side = edge.side >= 0 ? 1 : -1;
    const fade = Math.min(0.035, Math.max(0.008, (to - from) * 0.12));
    for (const { mesh, points } of meshes) {
      const geometry = mesh.geometry.clone();
      const glow = new Float32Array(geometry.attributes.position.count);
      let peak = 0;
      for (let i = 0; i < glow.length; i += 1) {
        const x = points[i * 3];
        const y = points[i * 3 + 1];
        const t = x / this.rawLength;
        if (t < from || t > to) continue;
        const bin = THREE.MathUtils.clamp(Math.floor(t * bins), 0, bins - 1);
        const width = Math.max(1e-5, maxY[bin] - minY[bin]);
        const distance = side > 0 ? maxY[bin] - y : y - minY[bin];
        const band = Math.max(this.rawLength * 0.0035, width * 0.18);
        const rim = THREE.MathUtils.clamp(1 - distance / band, 0, 1);
        const startFade = THREE.MathUtils.smoothstep(t, from, from + fade);
        const endFade = 1 - THREE.MathUtils.smoothstep(t, to - fade, to);
        glow[i] = Math.pow(rim, 1.35) * startFade * endFade;
        peak = Math.max(peak, glow[i]);
      }
      if (peak < 0.05) continue;
      geometry.setAttribute("bladeEdgeGlow", new THREE.BufferAttribute(glow, 1));
      mesh.geometry = geometry;
      const halo = new THREE.Mesh(geometry, material);
      halo.name = `${mesh.name || "part"}-blade-edge-glow`;
      halo.userData.weaponBladeGlow = true;
      halo.castShadow = false;
      halo.receiveShadow = false;
      halo.frustumCulled = false;
      halo.renderOrder = (mesh.renderOrder ?? 0) + 2;
      halo.visible = false;
      halo.raycast = () => {};
      mesh.add(halo);
      this.bladeGlowMeshes.push(halo);
    }

    /* 拖尾取样也从这条刃缘来，不再用武器中心轴。路径存的是 align 局部坐标，
     * 所以父骨、握姿、角色朝向怎么动，世界坐标都由同一条 matrixWorld 给出。 */
    this.bladeEdgePath = [];
    const pathSamples = 9;
    for (let i = 0; i < pathSamples; i += 1) {
      const t = THREE.MathUtils.lerp(from + fade, to - fade, i / (pathSamples - 1));
      const bin = THREE.MathUtils.clamp(Math.floor(t * bins), 0, bins - 1);
      const y = side > 0 ? maxY[bin] : minY[bin];
      const z = (minZ[bin] + maxZ[bin]) * 0.5;
      this.bladeEdgePath.push(new THREE.Vector3(t * this.rawLength, y, z));
    }

    /* 不放 PointLight：它会把地面/装甲也染成技能色。刃缘和拖尾本身用加法材质
       足够亮，颜色必须停留在特效上，不能泄漏到世界材质。 */
  }

  /** 只在真正握到手里时点亮；阻尼让出鞘/收刀没有一帧硬闪。 */
  setBladeHeld(on, dt = 1 / 60, style = null) {
    if (!this.spec.bladeEdge) return;
    const target = on ? 1 : 0;
    const k = dt > 0 ? 1 - Math.exp(-20 * dt) : 1;
    const colorK = dt > 0 ? 1 - Math.exp(-14 * dt) : 1;
    if (style && this.bladeGlowMaterial) {
      this._bladeOuterTarget.set(style.edge ?? 0xe0301e);
      this._bladeCoreTarget.set(style.core ?? 0xfff4e8);
      this.bladeGlowMaterial.uniforms.uOuter.value.lerp(this._bladeOuterTarget, colorK);
      this.bladeGlowMaterial.uniforms.uCore.value.lerp(this._bladeCoreTarget, colorK);
      this.bladeGlowGain += ((style.intensity ?? 1) - this.bladeGlowGain) * colorK;
      for (const mesh of this.bladeGlowMeshes) setFxLayer(mesh, style);
      setFxLayer(this.bladeLight, style);
    }
    this.bladeGlow += (target - this.bladeGlow) * k;
    if (Math.abs(this.bladeGlow - target) < 1e-3) this.bladeGlow = target;
    this.bladeGlowUniform.value = this.bladeGlow * this.bladeGlowGain;
    const visible = this.bladeGlow > 0.004;
    for (const mesh of this.bladeGlowMeshes) mesh.visible = visible;
    if (this.bladeLight) {
      this.bladeLight.visible = visible;
      if (this.bladeGlowMaterial) {
        this.bladeLight.color.copy(this.bladeGlowMaterial.uniforms.uOuter.value);
      }
      this.bladeLight.intensity = 2.6 * this.bladeGlow * this.bladeGlow * this.bladeGlowGain;
    }
  }

  /** 刀刃两端的世界坐标，给刀光拖尾。优先使用实际提取出的单侧刃缘。 */
  bladeEnds(base = new THREE.Vector3(), tip = new THREE.Vector3()) {
    if (!this.loaded || !this.align) return null;
    this.align.updateWorldMatrix(true, false);
    if (this.bladeEdgePath?.length >= 2) {
      base.copy(this.bladeEdgePath[0]).applyMatrix4(this.align.matrixWorld);
      tip.copy(this.bladeEdgePath[this.bladeEdgePath.length - 1]).applyMatrix4(this.align.matrixWorld);
      return { base, tip };
    }
    base.set(0, 0, 0).applyMatrix4(this.align.matrixWorld);
    tip.set(this.rawLength ?? 1, 0, 0).applyMatrix4(this.align.matrixWorld);
    return { base, tip };
  }

  get visible() {
    return this.root.visible;
  }

  set visible(on) {
    this.root.visible = on;
  }
}
