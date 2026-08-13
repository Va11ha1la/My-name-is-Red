import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";

/**
 * 人形 ⇄ 可驾驶摩托（v7 一体化资产）。
 *
 * 素材：tools/mocap/models/mecha-bike-transform-operable-v7.blend
 * 部署契约：tools/mocap/MECHA_BIKE_TRANSFORM_OPERABLE_V7_DEPLOYMENT.md
 * v7 把前轮、前叉、挡泥板、车头外壳和握把挂到 BikeSteering 下，运行时只写父节点；
 * 轮胎仍分别写两个真实轮节点的 local X 滚动角。
 *
 * ── v7 相对上一代少了三件事 ──
 * 1. **不再有第二辆车。** 上一代是"变形完 → 换成独立的 bike-operable.glb"，
 *    轮子还得用 split-wheels.mjs 从车身几何里切出来。现在变形结束直接就是可驾驶的，
 *    轮子是资产自带的真实节点。mecha-bike.glb / .meta.json / .wheels.json 全部作废。
 * 2. **不再需要 −90° 偏航补偿。** v7 的车头和人形正面都是 +X，直接同步角色朝向。
 * 3. **不再靠侧车 JSON 表做可见性。** 逐对象的进出帧已经导进 GLB extras，
 *    读 object.userData 就行，不会和另一份表漂移。
 *
 * ── 三件必须由程序做的事 ──
 * 1. 可见性：glTF 没有可见性动画，文件里**故意存了两套拓扑**，不每帧同步会叠加。
 * 2. 只写四个节点：RedVehicleRoot / BikeSteering / BikeWheel_Front / BikeWheel_Rear。
 *    两个 AssemblyCarrier 是变形动画的载体，写它们会和变形抢值。
 * 3. 车变人之前先把前轮和抬头车身回正（0.24s），否则会带着歪车身折叠成人形。
 */

const CLIP_NAME = "Red_Bike_Transform_Operable_v7";
const FPS = 24;

/* 帧段（源帧，文档 §4）。subclip 的结束帧是**排除式**的，所以文档给的
 * 24,113 / 144,234 已经含了那个 +1，这里照抄不要再自己加一次。 */
const SEGMENTS = {
  robot_to_bike: { from: 24, to: 113, state: "bike" },
  bike_to_robot: { from: 144, to: 234, state: "human" },
};
const FRAME_BIKE_STABLE = 112;   // 摩托稳定态的源帧
const FRAME_HUMAN_STABLE = 233;  // 人形稳定态的源帧

const MAX_STEER = THREE.MathUtils.degToRad(32);   // 文档 §7 建议上限
const MAX_WHEELIE = THREE.MathUtils.degToRad(60);
const STEER_DAMP = 12;
const STRAIGHTEN_TIME = 0.24;                     // 60° 抬头回正后再变形，避免瞬间折回

const smoothstep = (t) => {
  const x = THREE.MathUtils.clamp(t, 0, 1);
  return x * x * (3 - 2 * x);
};

/**
 * 按源帧决定单个网格可见性（文档 §5 的 visibleAtFrame，逐字实现）。
 *
 * 四个 extras 帧属性的**有无组合**决定用哪条规则 —— 这不是三种可以合并的情况，
 * 三种模式的语义完全不同：
 *   四个都有 → 两段独立的进出区间（RedDetail_* / BikeDetail_*）
 *   缺进只有出 → 人变车时退出、车变人时重新进入（RedMorph_*）
 *   有进无出 → 进入后一直保持，反向时逐件退出（14 个车身主件 + 两个轮组）
 */
export function visibleAtFrame(object, frame) {
  if (!object.isMesh) return true;
  if (object.name === "RedBounds") return false;
  if (object.name.startsWith("RedLive_")) return frame <= 24 || frame >= 233;

  const u = object.userData ?? {};
  const a = u.robot_to_bike_entry_frame;
  const b = u.robot_to_bike_exit_frame;
  const c = u.bike_to_robot_entry_frame;
  const d = u.bike_to_robot_exit_frame;

  if (a != null && b != null && c != null && d != null) {
    return (frame >= a && frame <= b) || (frame >= c && frame <= d);
  }
  if (a == null && b != null && c != null && d == null) {
    return (frame >= 25 && frame <= b) || (frame >= c && frame <= 232);
  }
  if (a != null && b == null && c == null && d != null) {
    return frame >= a && frame <= d;
  }
  return true;
}

export class BikeTransform {
  constructor(scene) {
    this.scene = scene;
    this.root = new THREE.Group();
    this.root.name = "transform-root";
    this.root.visible = false;
    scene.add(this.root);

    this.loaded = false;
    this.loading = null;
    this.state = "human";        // 'human' | 'bike'
    this.playing = null;         // 'toBike' | 'toHuman' | null
    this.onFinish = null;
    this.speed = 1.35;           // 原速偏慢，收紧一点
    this.segments = {};
    this.steerAngle = 0;
    this.wheelieAngle = 0;
    this.straighten = 0;         // >0 表示正在回正车身和前轮，等它归零才开始反向变形
    this.pendingHuman = false;
  }

  load(url = "/models/mecha-bike-transform-operable.glb") {
    if (this.loaded) return Promise.resolve(true);
    if (this.loading) return this.loading;
    this.loading = new Promise((res, rej) => new GLTFLoader().load(url, res, undefined, rej))
      .then((gltf) => {
        this.#build(gltf);
        this.loaded = true;
        return true;
      })
      .catch((error) => {
        console.warn("[transform] 加载失败，变形不可用:", error);
        return false;
      });
    return this.loading;
  }

  #build(gltf) {
    this.model = gltf.scene;
    /* root → wheeliePivot → wheelieBody → tilt → model。
     * wheeliePivot 以后轮接地点为支点抬车头；wheelieBody 用反向位移抵消支点偏移，
     * 因此 0° 时模型的局部变换完全不变。tilt 再在内层专管左右压弯。
     * v7 的车头是局部 +X；实测向左压弯需要绕车头轴转负角。
     * BikeVehicle 的 lean 正值表示向左压，所以写 rotation.x = −lean。 */
    this.wheeliePivot = new THREE.Group();
    this.wheeliePivot.name = "transform-wheelie-pivot";
    this.wheelieBody = new THREE.Group();
    this.wheelieBody.name = "transform-wheelie-body";
    this.tilt = new THREE.Group();
    this.tilt.name = "transform-tilt";
    this.root.add(this.wheeliePivot);
    this.wheeliePivot.add(this.wheelieBody);
    this.wheelieBody.add(this.tilt);
    this.tilt.add(this.model);
    this.model.traverse((o) => {
      if (o.isMesh) {
        o.castShadow = true;
        o.frustumCulled = false;   // 碎件会飞出包围盒，剔除会闪
      }
    });

    const master = gltf.animations.find((c) => c.name === CLIP_NAME);
    if (!master) {
      throw new Error(`GLB 里没有动画 ${CLIP_NAME}（有：${gltf.animations.map((a) => a.name).join(", ")}）`);
    }
    this.mixer = new THREE.AnimationMixer(this.model);
    for (const [name, seg] of Object.entries(SEGMENTS)) {
      const clip = THREE.AnimationUtils.subclip(master, name, seg.from, seg.to, FPS);
      const action = this.mixer.clipAction(clip);
      action.setLoop(THREE.LoopOnce, 1);
      action.clampWhenFinished = true;
      /* duration 取 clip 自己的值，**不要**用 (to-from)/fps 重算。
       * GLB 时间轴是 float32，重算值会比实际长 1e-7 秒，于是 progress 永远
       * 卡在 0.99999996、状态机永远不置完成 —— 上一代就是这样"变成车之后
       * 再也变不回人"。同一个数算两遍必出事。 */
      this.segments[name] = { action, clip, spec: seg, duration: clip.duration };
    }

    /* 运行时只控制这四个节点（文档 §3）。找不到就是资产不对，直接报出来 ——
     * 静默降级会让"轮子不转"这种问题查半天。 */
    this.vehicleRoot = this.model.getObjectByName("RedVehicleRoot");
    this.steering = this.model.getObjectByName("BikeSteering");
    this.frontWheel = this.model.getObjectByName("BikeWheel_Front");
    this.rearWheel = this.model.getObjectByName("BikeWheel_Rear");
    const missing = ["RedVehicleRoot", "BikeSteering", "BikeWheel_Front", "BikeWheel_Rear"].filter(
      (n, i) => ![this.vehicleRoot, this.steering, this.frontWheel, this.rearWheel][i]
    );
    if (missing.length) console.warn(`[transform] 缺控制节点：${missing.join(", ")}`);

    /* v7 车头总成：只写 BikeSteering，本组子节点由父子层级同步转向。
     * 不直接写这些子节点，否则会覆盖它们在主动画里的变形轨道。 */
    const steeringParts = [
      "BikeFoot_L",
      "BikeFoot_R",
      "BikeLeg_L_Lower",
      "BikeLeg_R_Lower",
      "BikeWheelFront_AssemblyCarrier",
    ];
    this.steeringAssembly = steeringParts.map((name) => this.model.getObjectByName(name));
    const steeringMissing = steeringParts.filter((_, i) => !this.steeringAssembly[i]);
    const steeringDetached = this.steeringAssembly
      .filter(Boolean)
      .filter((part) => part.parent !== this.steering)
      .map((part) => part.name);
    if (steeringMissing.length || steeringDetached.length) {
      console.warn(
        `[transform] v7 车头总成不符：缺 ${steeringMissing.join(", ") || "无"} · ` +
          `未挂在 BikeSteering 下 ${steeringDetached.join(", ") || "无"}`
      );
    }

    /* 轮子半径从 extras 读，**不要写死**。文档给的 0.216714 / 0.219683 只是
     * 当前版本的值；读 userData 的话换一版资产不用改代码，而且前后轮不同半径
     * 自然就分开算了。 */
    this.frontRadius = this.frontWheel?.userData?.radius_m ?? 0.2167;
    this.rearRadius = this.rearWheel?.userData?.radius_m ?? 0.2197;

    /* 后轮接地点是抬头支点。节点位置要从后轮局部系换到 model 的局部系；
     * 轮心高度再减去轮半径得到胎面接地点。变形动画会移动后轮，所以进入
     * 摩托稳定态时还会再同步一次，不能只信 GLB 的默认帧。 */
    this.#syncWheeliePivot();

    console.info(
      `[transform] v7 就绪：一条动画 ${master.duration.toFixed(2)}s → 片段 ${Object.keys(this.segments).join(" / ")}` +
        ` · 轮半径 前 ${this.frontRadius.toFixed(4)}m 后 ${this.rearRadius.toFixed(4)}m`
    );
    // 必须立刻同步一次，否则两套拓扑会同时显示（文档 §5）
    this.#applyVisibility(1);
  }

  /** 按后轮当前求值姿势，把抬头支点同步到胎面接地点 */
  #syncWheeliePivot() {
    if (!this.rearWheel || !this.model) return;
    this.model.updateMatrixWorld(true);
    this.rearWheel.updateMatrixWorld(true);
    const inverseModel = this.model.matrixWorld.clone().invert();
    const rearInModel = inverseModel.multiply(this.rearWheel.matrixWorld);
    const rearContact = new THREE.Vector3().setFromMatrixPosition(rearInModel);
    rearContact.y -= this.rearRadius;
    this.wheeliePivot.position.copy(rearContact);
    this.wheelieBody.position.copy(rearContact).multiplyScalar(-1);
  }

  /** 按源帧同步整棵树的可见性 */
  #applyVisibility(sourceFrame) {
    this.model.traverse((o) => {
      if (o.isMesh) o.visible = visibleAtFrame(o, sourceFrame);
    });
    this.frame = sourceFrame;
  }

  /**
   * 触发变形。dir = 'toBike' | 'toHuman'。
   * 车变人要先回正前轮，所以它可能只是**排队**，等回正完成再真正开始。
   */
  trigger(character, dir) {
    if (!this.loaded || this.playing || this.straighten > 0) return false;
    const name = dir === "toBike" ? "robot_to_bike" : "bike_to_robot";
    const seg = this.segments[name];
    if (!seg) return false;
    const wantFrom = dir === "toBike" ? "human" : "bike";
    if (this.state !== wantFrom) return false;

    if (dir === "toHuman" && (Math.abs(this.steerAngle) > 1e-3 || Math.abs(this.wheelieAngle) > 1e-3)) {
      // 反向变形前先用 0.15s 把前轮和抬起的车身一起回正
      this.straighten = STRAIGHTEN_TIME;
      this.pendingHuman = true;
      return true;
    }
    return this.#begin(character, dir);
  }

  #begin(character, dir) {
    const name = dir === "toBike" ? "robot_to_bike" : "bike_to_robot";
    const seg = this.segments[name];
    // 容器对齐到角色。两个 GLB 的人形原始高度一致，所以同一个缩放就能对上
    this.root.position.copy(character.root.position);
    this.root.scale.setScalar(character.modelScale);
    /* v7 的车头和人形正面都是 +X，所以**直接同步角色的朝向**，
     * 不再有上一代那个 −90° 补偿（上一代车头朝 −Z）。 */
    this.root.rotation.y = character.root.rotation.y;
    this.playing = dir;
    this.current = seg;
    for (const other of Object.values(this.segments)) other.action.stop();
    seg.action.reset();
    seg.action.timeScale = this.speed;
    seg.action.play();
    this.mixer.setTime(0);
    this.#applyVisibility(seg.spec.from + 1);
    this.root.visible = true;
    return true;
  }

  /** 推进。返回 true 表示变形还在进行（调用方要压住驾驶输入和角色控制） */
  update(dt, character) {
    if (!this.loaded) return false;

    // 回正前轮阶段：还没开始播变形，但已经算"忙"
    if (this.straighten > 0) {
      this.straighten = Math.max(0, this.straighten - dt);
      const k = this.straighten / STRAIGHTEN_TIME;
      this.steerAngle = this.steerAngle * smoothstep(k);
      this.wheelieAngle = this.wheelieAngle * smoothstep(k);
      if (this.steering) this.steering.rotation.z = this.steerAngle;
      if (this.wheeliePivot) this.wheeliePivot.rotation.z = this.wheelieAngle;
      if (this.straighten === 0 && this.pendingHuman) {
        this.pendingHuman = false;
        this.steerAngle = 0;
        this.wheelieAngle = 0;
        if (this.steering) this.steering.rotation.z = 0;
        if (this.wheeliePivot) this.wheeliePivot.rotation.z = 0;
        this.#begin(character, "toHuman");
      }
      return true;
    }

    if (!this.playing) return false;

    const seg = this.current;
    this.mixer.update(dt);
    const local = seg.action.time;
    const progress = THREE.MathUtils.clamp(local / seg.duration, 0, 1);
    // 三条里任意一条成立就算完成 —— 只看 progress 会踩 float32 那个坑
    const finished = progress >= 1 || seg.action.paused || local >= seg.duration - 1e-5;

    // 片段内时间换算回主动画源帧（文档 §5）
    this.#applyVisibility(Math.round(seg.spec.from + local * FPS));
    // 压弯和抬头角在变形过程里收回 0
    const settle = 1 - smoothstep(progress);
    this.tilt.rotation.x *= settle;
    this.wheelieAngle *= settle;
    if (this.wheeliePivot) this.wheeliePivot.rotation.z = this.wheelieAngle;

    if (finished) {
      this.state = seg.spec.state;
      const done = this.playing;
      this.playing = null;
      if (this.state === "bike") {
        // 保留末帧姿态，不要跳回第 1 帧（文档 §6）
        this.#applyVisibility(FRAME_BIKE_STABLE);
        this.model.updateMatrixWorld(true);
        this.#syncWheeliePivot();
      } else {
        this.#applyVisibility(FRAME_HUMAN_STABLE);
        this.root.visible = false;
        this.tilt.rotation.x = 0;
        this.steerAngle = 0;
        this.wheelieAngle = 0;
        if (this.steering) this.steering.rotation.z = 0;
        if (this.wheeliePivot) this.wheeliePivot.rotation.z = 0;
      }
      if (this.onFinish) this.onFinish(this.state, done);
      return false;
    }
    return true;
  }

  /**
   * 摩托状态下由载具控制器驱动（文档 §7）。
   *
   * @param position 世界位置
   * @param yaw      朝向（和角色的 root.rotation.y 同源）
   * @param lean     压弯角，正 = 向左压
   * @param speed    带符号速度（m/s），正 = 前进
   * @param steerInput 转向输入 −1~1
   * @param wheelie  抬头比例 0~1
   */
  drive(position, yaw, lean, speed, steerInput, wheelie, dt) {
    if (this.state !== "bike" || this.playing || !this.loaded) return;
    const wheelieAmount = THREE.MathUtils.clamp(wheelie ?? 0, 0, 1);
    const inWheelie = wheelieAmount > 0.001;
    this.root.position.copy(position);
    this.root.rotation.y = yaw;
    // 抬头时只让整车改变航向，不再做压弯和车头摆动。
    this.tilt.rotation.x = inWheelie ? 0 : -lean;
    // 摩托前向是局部 +X；绕局部 +Z 旋转正角会把车头抬向 +Y。
    this.wheelieAngle = MAX_WHEELIE * wheelieAmount;
    if (this.wheeliePivot) this.wheeliePivot.rotation.z = this.wheelieAngle;

    /* 转向：只写 BikeSteering，前轮、前叉、挡泥板、外壳和握把由 v7 层级同步转动。
     *
     * 符号是**实测**的：资产的局部 Z 与输入相反，D/+1 右转必须写负 Z。
     * v7 文档里的示例写的是正号，但 v7 只换了转向层级和枢轴，
     * 没有翻转 BikeHeadingFix 的朝向 —— 照文档抄正号会让车头反着打。
     * 这一条以现场表现为准，不以文档示例为准。 */
    const target = inWheelie ? 0 : -MAX_STEER * THREE.MathUtils.clamp(steerInput, -1, 1);
    this.steerAngle = inWheelie ? 0 : THREE.MathUtils.damp(this.steerAngle, target, STEER_DAMP, dt);
    if (this.steering) this.steering.rotation.z = this.steerAngle;

    /* 轮胎滚动：**行驶距离 ÷ 各自半径**，前后轮分别算。
     * 上一代是"一个半径给所有轮子"，前后轮半径差 1.4% 时看不出来，
     * 但这里资产直接给了两个值，没有理由不用对的。
     * 这个 root 的缩放是 character.modelScale（1.804），而 radius_m 是模型
     * 局部空间的量 —— 距离也要换回局部空间，所以要除掉缩放。 */
    const localDistance = (speed * dt) / Math.max(1e-6, this.root.scale.x);
    if (this.frontWheel) this.frontWheel.rotation.x -= localDistance / this.frontRadius;
    if (this.rearWheel) this.rearWheel.rotation.x -= localDistance / this.rearRadius;
  }

  /**
   * 后轮的**接地点**世界坐标，写进 out。拿不到就返回 null。
   *
   * 给火痕用。不能直接用车身 position：那是车的原点，在两轮之间且离地
   * 有一截，痕迹会浮空并且落在车身正下方而不是后轮下方。
   * 从��实的后轮节点取世界位置，再沿世界竖直减去轮半径×缩放 —— 轮半径是
   * 模型局部空间的量，所以要乘回 root 的缩放。
   */
  rearContact(out) {
    if (!this.rearWheel || this.state !== "bike") return null;
    /* **必须从 root 往下刷**，不能只刷 rearWheel。
       `Object3D.updateMatrixWorld(true)` 的 true 是「强制更新**子孙**」，
       它不会回头去重算祖先 —— 而后轮的祖先链是
       root → wheeliePivot → wheelieBody → tilt → model → …，
       drive() 刚刚才改完这一整条链的 position/rotation。
       只刷叶子的话，拿到的是**上一帧**的世界矩阵：实测火痕头部落在
       后轮后方 4~6 米，画面上就是「火从车屁股后一截才开始烧」。 */
    this.root.updateMatrixWorld(true);
    out.setFromMatrixPosition(this.rearWheel.matrixWorld);
    out.y -= this.rearRadius * this.root.scale.x;
    return out;
  }

  get phase() {
    if (!this.playing) {
      if (this.straighten > 0) return "回正车身";
      return this.state === "bike" ? "摩托形态" : "";
    }
    const frame = this.frame ?? 0;
    return `${this.playing === "toBike" ? "折叠中" : "展开中"} ${frame}`;
  }

  get progress() {
    if (!this.playing) return 0;
    return THREE.MathUtils.clamp(this.current.action.time / this.current.duration, 0, 1);
  }
}
