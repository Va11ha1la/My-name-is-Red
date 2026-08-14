import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { Animator } from "./animator.js";

/**
 * 机甲角色。
 *
 * 尺度归一化是这里最要紧的一步：Tripo 出的模型只有约 0.8 单位高，
 * 直接用会让所有速度/重力参数失去物理意义。加载后按包围盒把它缩放到
 * TARGET_HEIGHT，之后世界单位就等于米。
 *
 * 对外只暴露 setIntent()：玩法层（战斗、AI）只写意图，不碰渲染和骨骼。
 */

const TARGET_HEIGHT = 1.8;   // 米
const WALK_SPEED = 1.9;      // m/s，locomotion 混合的 0.5 档
const RUN_SPEED = 5.4;       // m/s，1.0 档
const ACCEL = 18;            // m/s²
const DECEL = 22;
const TURN_SPEED = 12;       // rad/s 阻尼系数

function dampAngle(current, target, speed, dt) {
  let delta = ((target - current + Math.PI) % (Math.PI * 2)) - Math.PI;
  if (delta < -Math.PI) delta += Math.PI * 2;
  return current + delta * (1 - Math.exp(-speed * dt));
}

export class Character {
  constructor(gltf) {
    // root 是我们移动的容器；model 是缩放后的 gltf 场景，两层分开，
    // 免得缩放污染位移。
    this.root = new THREE.Group();
    this.root.name = "mecha-root";
    this.model = gltf.scene;

    this.#normalizeScale();
    this.root.add(this.model);

    this.bones = new Map();
    this.skinnedMeshes = [];
    this.model.traverse((o) => {
      if (o.isBone) this.bones.set(o.name, o);
      if (o.isSkinnedMesh) {
        o.castShadow = true;
        o.receiveShadow = true;
        this.skinnedMeshes.push(o);
        for (const bone of o.skeleton.bones) this.bones.set(bone.name, bone);
      }
    });

    this.animator = new Animator(this.model, gltf.animations);

    this.position = this.root.position;
    this.velocity = new THREE.Vector3();
    this.yaw = 0;
    // 模型朝向修正。实测（scripts/diagnose-rig.mjs）：
    //   L_Foot → L_ToeBase 主轴 +X  → 模型 forward 是 +X
    //   L_Thigh → R_Thigh  主轴 +Z  → 右向 +Z，故左侧是 -Z
    // 默认镜头在 -Z 看向 +Z，正好对着角色左侧面，所以要把 +X 转到 +Z。
    // 实测值 -91.8°，1.8° 的偏差来自尖脚内扣，真实设计轴是 ±X，取 -90°。
    this.modelYawOffset = -Math.PI / 2;
    // 调试期可用 [ ] 微调

    this.intent = { move: new THREE.Vector2(), run: false };
    this.overlay = null;

    /* 移速倍率。玩法层（campaign 的 haste）唯一允许改的运动参数 ——
       WALK/RUN_SPEED 是常量，因为 locomotion 混合的档位（0.5 / 1.0）
       是按它们标定的；改倍率而不是改常量，混合曲线就不会失准。 */
    this.speedScale = 1;

    /* 竖直位置由两个**绝对值**相加得出，不是增量累加：
     *   airLift  动捕曲线给的腾空高度（跃击、侧空翻）
     *   groundY  脚下地面的高度（阶梯场景才非零）
     * 分开存是必须的 —— 如果让场景每帧往 position.y 上加地面高度，
     * 而 setRootLift 又会把 y 整个覆盖掉，两边就会互相打架并累积漂移。 */
    this.airLift = 0;
    this.groundY = 0;

    this._desired = new THREE.Vector3();
  }

  /** 按包围盒高度把模型缩到 TARGET_HEIGHT，并把脚底对齐到 y=0。 */
  #normalizeScale() {
    this.model.updateWorldMatrix(true, true);
    const box = new THREE.Box3().setFromObject(this.model);
    const height = box.max.y - box.min.y;
    this.rawHeight = height;
    const scale = height > 1e-4 ? TARGET_HEIGHT / height : 1;
    this.model.scale.setScalar(scale);
    this.modelScale = scale;

    // 缩放后重算，把脚底压到 0
    this.model.updateWorldMatrix(true, true);
    const scaled = new THREE.Box3().setFromObject(this.model);
    this.model.position.y -= scaled.min.y;
  }

  /** 玩法层唯一入口。move 是相机相对的 [-1,1] 平面向量。 */
  setIntent({ move, run, action } = {}) {
    if (move) this.intent.move.copy(move);
    this.intent.run = Boolean(run);
    if (action) this.animator.play(action);
  }

  /** 程序化骨骼叠加。fn(bones, ctx) 在 mixer 采样之后调用。 */
  setOverlay(fn) {
    this.overlay = fn;
  }

  /**
   * 根位移驱动。冲刺、跃击、翻滚这类动作的位移是动作的一部分，
   * 由动捕提取的曲线驱动角色实际位置，而不是烘进网格。
   *
   * delta 是**角色本地系**的增量（前/侧/上），这里按当前朝向旋到世界系。
   * 位移期间要压制普通移动，否则玩家推摇杆会和冲刺叠加成瞬移。
   */
  applyRootMotion(delta) {
    if (!delta) return;
    const sin = Math.sin(this.yaw);
    const cos = Math.cos(this.yaw);
    // 曲线是**模型单位**（模型原始高约 1.0），世界单位是米（角色高 1.8），
    // 所以必须乘 modelScale。少了这一步，位移只有动画自身步幅的 1/1.8，
    // 脚在地上打滑 —— 那才是「前冲斩太丑」的主因，不是动作本身难看。
    const k = this.modelScale;
    // 本地 forward 对应世界 (sin, 0, cos)；本地 right 对应 (-cos, 0, sin)
    this.position.x += (delta.forward * sin - delta.lateral * cos) * k;
    this.position.z += (delta.forward * cos + delta.lateral * sin) * k;
    this.velocity.set(0, 0, 0);
    this.rootMotionActive = true;
  }

  /**
   * 沿当前朝向平移（**米**，不是模型单位）。攻击前压用。
   *
   * 刻意**不走** applyRootMotion：那个函数会清零速度并置 rootMotionActive，
   * 于是这一帧的移动输入被整段压制 —— 冲刺需要这个（否则推摇杆会和冲刺叠成瞬移），
   * 但前压不需要。前压是「挥这一刀顺势往前蹭一点」，玩家应该同时还能操控，
   * 一旦钉住，跑动中打一刀就会当场刹车，那正是「小气」的手感来源。
   */
  nudgeForward(meters) {
    if (!meters) return;
    this.position.x += Math.sin(this.yaw) * meters;
    this.position.z += Math.cos(this.yaw) * meters;
  }

  /**
   * 腾空高度（模型单位，绝对值而非增量）。
   *
   * 没有重力和碰撞系统，所以跃击的抛物线直接由动捕曲线给，落地时归零。
   * 用绝对值不用增量：增量会累积浮点误差，一次没归零角色就永远飘着。
   * 夹到 ≥0 —— 曲线末尾常有几厘米的负值（单目动捕的高度估计不可靠），
   * 那点负值会让角色陷进地面。
   */
  setRootLift(up) {
    this.airLift = Math.max(0, (up ?? 0) * this.modelScale);
    this.position.y = this.airLift + this.groundY;
  }

  /**
   * 脚下地面的高度（米，绝对值）。由场景的 groundHeightAt 每帧驱动。
   * 平地场景恒为 0，行为和没有这套东西时完全一致。
   */
  setGroundHeight(y) {
    this.groundY = y;
    this.position.y = this.airLift + this.groundY;
  }

  /**
   * 绕角色**自身前向**的滚转（墙跑用）。
   *
   * 为什么改 model.rotation.x 而不是 root：模型的局部前向是 +X
   * （实测见 modelYawOffset 那段注释），绕局部 X 转就是滚转。root 那一层的
   * rotation.y 每帧都被朝向覆盖，塞不进第二个轴。
   *
   * 滚转中心是模型原点，而原点在**脚底**（#normalizeScale 把脚压到了 y=0），
   * 所以转起来是身体以脚为轴甩出去 —— 墙跑要的正是这个：脚留在墙面上，
   * 身体横过来伸向外侧。
   */
  setRoll(radians) {
    this.model.rotation.x = radians ?? 0;
  }

  /**
   * 只推进动画，不动位移 —— 位移已经被别人接管了。
   *
   * 两个调用方：根位移招式（冲刺那类，曲线驱动位置）和墙跑（贴墙逻辑驱动位置）。
   * 抽成方法是因为这段以前只在 update() 里内联着，墙跑要复用它；
   * 复制第二份的话，哪天改了 overlay 的调用时机就会有一份忘改。
   */
  updateFrozen(dt) {
    this.root.rotation.y = this.yaw + this.modelYawOffset;
    this.animator.setLocomotion(0);
    this.animator.update(dt);
    if (this.overlay) this.overlay(this.bones, { dt, speed: 0, blend: 0 });
    this.speed = 0;
    this.blend = 0;
  }

  /**
   * 关卡建立镜头里的纯动画步行。位置由 LevelArrival 的精确步线驱动，这里只负责
   * walk 混合、朝向与程序化叠加，避免用普通输入控制器再次积分位置造成滑步。
   */
  updateCinematicWalk(dt) {
    this.root.rotation.y = this.yaw + this.modelYawOffset;
    this.animator.setLocomotionRate(1);
    this.animator.setLocomotion(0.5);
    this.animator.update(dt);
    if (this.overlay) this.overlay(this.bones, { dt, speed: WALK_SPEED, blend: 0.5 });
    this.speed = WALK_SPEED;
    this.blend = 0.5;
  }

  update(dt, cameraYaw) {
    // 根位移期间不接受移动输入 —— 否则推摇杆会和冲刺叠加成瞬移
    if (this.rootMotionActive) {
      this.rootMotionActive = false;
      this.updateFrozen(dt);
      return;
    }

    const input = this.intent.move;
    const mag = Math.min(1, input.length());

    // 输入是相机相对的：绕相机 yaw 旋到世界系
    this._desired.set(0, 0, 0);
    if (mag > 1e-3) {
      const sin = Math.sin(cameraYaw);
      const cos = Math.cos(cameraYaw);
      // 前向 f = (sin, 0, cos)；右向 r = (-fz, 0, fx) = (-cos, 0, sin)
      // desired = input.y * f + input.x * r
      const x = input.y * sin - input.x * cos;
      const z = input.y * cos + input.x * sin;
      this._desired.set(x, 0, z).normalize();
    }

    const walkSpeed = WALK_SPEED * this.speedScale;
    const runSpeed = RUN_SPEED * this.speedScale;
    const topSpeed = this.intent.run ? runSpeed : walkSpeed;
    const target = this._desired.clone().multiplyScalar(topSpeed * mag);
    /* 最高速度提高后同步增强起步/刹停，否则只是终极速度变快，前几步仍显得拖。 */
    const responseScale = Math.max(1, this.speedScale);
    const rate = (mag > 1e-3 ? ACCEL : DECEL) * responseScale;
    this.velocity.x += (target.x - this.velocity.x) * Math.min(1, rate * dt);
    this.velocity.z += (target.z - this.velocity.z) * Math.min(1, rate * dt);

    this.position.x += this.velocity.x * dt;
    this.position.z += this.velocity.z * dt;

    const speed = Math.hypot(this.velocity.x, this.velocity.z);
    if (speed > 0.08) {
      this.yaw = dampAngle(this.yaw, Math.atan2(this.velocity.x, this.velocity.z), TURN_SPEED, dt);
    }
    this.root.rotation.y = this.yaw + this.modelYawOffset;

    // 速度 → locomotion 混合。倍率后的 walk/run 上限仍分别落在 0.5 / 1.0。
    let blend;
    if (speed <= walkSpeed) blend = (speed / walkSpeed) * 0.5;
    else blend = 0.5 + Math.min(1, (speed - walkSpeed) / (runSpeed - walkSpeed)) * 0.5;
    /* 位移和步频使用同一倍率，提速后脚步不会在地面上滑。 */
    this.animator.setLocomotionRate(this.speedScale);
    this.animator.setLocomotion(blend);

    this.animator.update(dt);

    // 叠加层必须在 mixer 之后，否则会被下一帧采样覆盖
    if (this.overlay) this.overlay(this.bones, { dt, speed, blend });

    this.speed = speed;
    this.blend = blend;
  }
}

export function loadCharacter(url, onProgress) {
  const loader = new GLTFLoader();
  return new Promise((resolve, reject) => {
    loader.load(
      url,
      (gltf) => resolve(new Character(gltf)),
      (event) => {
        if (onProgress && event.total) onProgress(event.loaded / event.total);
      },
      reject
    );
  });
}
