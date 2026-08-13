import * as THREE from "three";
import { AirScooter } from "../avatar/effects/AirScooter.js";
import { settings as avatarSettings } from "../avatar/config/settings.js";

/**
 * 空气球骑乘：沿玩家画的曲线飞过去。
 *
 * ── 复用了什么、重写了什么 ──
 * 直接用上游的：AirScooter 的球体 Shader、光、扬尘、生灭爆发、贴花。那部分是
 * 纯视觉，和骨架无关，原样搬过来就对。
 *
 * 重写的是**坐姿**。上游 SittingPose 按 Mixamo 骨名索引（Hips/LeftUpLeg/
 * HandThumb1…），还带一套手指卷曲表和把手按到膝盖上的两骨 IK。机甲是 Tripo
 * 骨架（Hip/L_Thigh/…，43 根，**没有手指骨**），那张表一根都匹配不上 ——
 * 照搬过来的结果是坐姿完全不生效，而且不报错。
 *
 * 所以这里按机甲骨名写一份**最小**的盘腿姿态：只动髋、腰、大腿、小腿。
 * 不做 IK，因为机甲的手臂在骑乘时自然垂着就够了，硬摆到膝盖上反而僵。
 *
 * ── 为什么不做成第二个 BikeTransform ──
 * 摩托是**换模型**（人形隐藏、载具显形），骑乘是**同一个角色换姿势**。
 * 两者互斥（下面有仲裁），但实现完全不同：这里全程用同一具骨架，
 * 只是把普通 locomotion 换成一个叠加的姿态。
 */

const TAU = Math.PI * 2;
const wrapAngle = (a) => THREE.MathUtils.euclideanModulo(a + Math.PI, TAU) - Math.PI;

/**
 * 球的放大倍率。
 *
 * 上游的 `walk.radius` 是 0.46m，按他们约 1.7m 的人形调的。机甲 1.8m、腿更粗，
 * 略放大一点剪影才读得出来 —— 但**只需要一点**：1.25 对应球径约 1.15m，
 * 坐上去从两腿之间和身侧露出一圈。
 *
 * 早先试过 1.9，那是在一个渲染已经坏掉（每帧 `weapon is not defined`，
 * 主循环在渲染前就中断）的画面上调的，等于蒙着眼睛改参数；渲染修好后实拍，
 * 1.9 的球糊满了半个屏幕。教训：**先确认画面是活的，再调任何视觉参数**。
 */
const BALL_SCALE = 1.25;

/**
 * 气盾在这套 NPR 下的配色。
 *
 * 上游的球是浅蓝加色薄壳（#f2fdff / #5cc8ee）。那在他们那个有天光和 HDR 的
 * 场景里很好看，搬进这里却**完全看不见** —— npr.js 的三色化只保留明显偏红的
 * 像素，其余一律去饱和；一层本来就很淡的蓝色薄壳去饱和之后落进最暗那一档，
 * 在近乎全黑的背景上就归零了。实拍确认过：球 visible=true、尺寸也对，
 * 屏幕上一个像素都没有。
 *
 * 所以改成朱红 —— 红是这套色板里被保留的那一支，而且和敌人的起手预兆、
 * 机甲的装甲同源。同时把辉光和不透明度抬上去，让它在量化后能落进亮档。
 */
const BALL_TINT = {
  inner: "#fff0ec",   // 芯：接近纸白，量化后落在最亮档
  outer: "#e0301e",   // 壳：朱红，三色化会保留它
  glow: 2.6,          // 上游 1.35 —— 抬到能穿过五级量化
  opacity: 1.0,
};

const Phase = Object.freeze({
  IDLE: "idle",
  LEAP: "leap",       // 跃向曲线起点
  RIDE: "ride",       // 坐在球上沿曲线走
  DISMOUNT: "dismount", // 下车
});

/**
 * 机甲盘腿姿态。
 *
 * ── 为什么是「世界轴 + 角度」而不是局部欧拉 ──
 * 机甲的绑定姿态是垂直站立（实测 L_Thigh→L_Calf 朝 (0.01,-0.98,-0.22)，
 * 基本就是 -Y），而每根骨的**局部**轴各不相同（腿上还夹着 ThighTwist /
 * CalfTwist 扭曲骨）。写局部欧拉等于对每根骨猜一遍它的轴指哪边 —— 猜错了
 * 姿势会往奇怪的方向拧，而且没法验证。
 *
 * 改成绕**模型空间**的固定轴转：模型系 forward=+X、up=+Y、right=+Z，
 * 于是「抬腿」永远是绕 right(+Z)、「外展」永远是绕 forward(+X)。
 * 这个约定对每根骨都成立，可以直接读懂，也可以拿 FK 量出来验。
 *
 * 盘坐的解剖学：大腿抬到接近水平并向外分开，小腿往回折并向内收。
 */
const AXIS_RIGHT = new THREE.Vector3(0, 0, 1);   // 绕它转 = 抬腿 / 前后俯仰
const AXIS_UP = new THREE.Vector3(0, 1, 0);      // 绕它转 = 左右摆
const AXIS_FWD = new THREE.Vector3(1, 0, 0);     // 绕它转 = 外展 / 侧倾

/**
 * [骨名, [[轴, 弧度], ...]]，按顺序在**模型空间**里依次施加。
 *
 * 符号约定（由 verify-casting-ride 的朝向判据钉死，不要凭直觉改）：
 *   绕 +Z 转**正**角 = 把朝下的骨往 +X（角色正前方）抬
 *   绕 +Y 转**正**角 = 往 +Z（角色左侧）摆
 */
const SIT_POSE = [
  // 骨盆稍微后倾，坐在坐骨上
  ["Hip", [[AXIS_RIGHT, -0.20]]],
  ["Waist", [[AXIS_RIGHT, 0.10]]],
  ["Spine01", [[AXIS_RIGHT, 0.06]]],

  /* 大腿：先绕 +Z 抬到接近水平（-Y → +X），再绕 +Y 分开。
   *
   * 注意分开的符号是**负**的：这两步是依次施加的，大腿抬起来之后它指向 +X，
   * 此时绕 +Y 转正角会把 +X 推向 -Z（右侧）。左腿要去 +Z，所以取负。
   * 这条不能靠直觉推，只能量 —— verify-casting-ride 的朝向判据就是干这个的。 */
  ["L_Thigh", [[AXIS_RIGHT, 1.30], [AXIS_UP, -0.45], [AXIS_FWD, -0.30]]],
  ["R_Thigh", [[AXIS_RIGHT, 1.30], [AXIS_UP, 0.45], [AXIS_FWD, 0.30]]],
  // 小腿往回折（抬起来的大腿再往回收），并朝身体中线内收
  ["L_Calf", [[AXIS_RIGHT, -1.95], [AXIS_UP, 0.55]]],
  ["R_Calf", [[AXIS_RIGHT, -1.95], [AXIS_UP, -0.55]]],

  // 手臂自然搭在膝上：略微前伸并外张
  ["L_Upperarm", [[AXIS_RIGHT, 0.35], [AXIS_FWD, -0.25]]],
  ["R_Upperarm", [[AXIS_RIGHT, 0.35], [AXIS_FWD, 0.25]]],
  ["L_Forearm", [[AXIS_RIGHT, 0.55]]],
  ["R_Forearm", [[AXIS_RIGHT, 0.55]]],
];

const _p = new THREE.Vector3();
const _t = new THREE.Vector3();
const _side = new THREE.Vector3();
const _q = new THREE.Quaternion();

export class CastingRide {
  /**
   * @param character 当前 Character
   * @param casting   ImportedCasting（借它的粒子/灯/贴花/爆发服务）
   * @param hooks     { onLand, onDismount, canRide }
   */
  constructor(character, casting, hooks = {}) {
    this.character = character;
    this.casting = casting;
    this.hooks = hooks;

    /* AirScooter 要一个 ctx，字段和上游 AbilityManager 给能力类的那套一样。
       这里把 avatar 侧的服务借给它 —— 用 avatar 的而不是 linear 的，
       因为 AirScooter 的 import 路径本来就指向 avatar/particles。 */
    this.scooter = new AirScooter({
      scene: casting.scene,
      particles: casting.avatarParticles,
      lights: casting.avatarLights,
      decals: casting.avatarDecals,
      bursts: casting.avatarBursts,
      shake: casting.shake,
    });
    /* 放大球网格的**几何体**，不碰它的 transform。
     *
     * AirScooter 每帧同时重写 mesh 的 position（世界坐标）和 scale（按
     * settings.walk.radius 算），所以外面任何对 transform 的改动都会被覆盖，
     * 而套一层缩放容器又会把它写的世界坐标当局部坐标再乘一遍，球会飞走。
     *
     * 几何体是这条链上唯一没人每帧改的东西：把单位球的顶点直接缩到目标半径，
     * 上游的 scale 就在这个更大的基准上工作，位置逻辑一行都不用动。
     *
     * 打标记防重复：geometry.scale 是**就地**改顶点的，重建一次 CastingRide
     * 就再乘一遍，球会越长越大。AirScooter 每个实例都 new 自己的 SphereGeometry，
     * 所以标记跟着实例走是安全的。 */
    const ballGeometry = this.scooter.mesh.geometry;
    if (!ballGeometry.userData.hostScaled) {
      ballGeometry.scale(BALL_SCALE, BALL_SCALE, BALL_SCALE);
      ballGeometry.userData.hostScaled = BALL_SCALE;
    }

    casting.scene.add(this.scooter.group);

    this.phase = Phase.IDLE;
    this.curve = null;
    this.length = 0;
    this.distance = 0;
    this.speed = 0;
    /** 坐姿权重 0..1，用来和普通动画交叉淡化 */
    this.poseWeight = 0;

    this._from = new THREE.Vector3();
    this._target = new THREE.Vector3();
    this._anchor = new THREE.Vector3();
    this._exit = new THREE.Vector3();
    this._leapTime = 0;
    this._leapDuration = 0;
    this._rideTime = 0;
    this._dismountTime = 0;
    this._yaw = 0;
    this._lean = 0;

    /* 姿态目标四元数按骨预先算好，每帧只做 slerp。
     *
     * 表里的轴是**模型空间**的，而骨骼的 quaternion 是相对父骨的，所以要
     * 先把旋转搬进父空间：qLocal = inv(qParentWorld) * qWorld * qParentWorld
     * 作用在 rest 上。等价写法是把轴本身变换到父空间再绕它转 —— 这里用后者，
     * 少一次求逆而且读得懂。 */
    character.model.updateMatrixWorld(true);
    this._targets = [];
    for (const [name, ops] of SIT_POSE) {
      const bone = character.bones.get(name);
      if (!bone) continue;

      // 父骨的世界旋转的逆：把模型空间的轴带进这根骨的父空间
      const parentWorld = new THREE.Quaternion();
      (bone.parent ?? character.model).getWorldQuaternion(parentWorld);
      const toParent = parentWorld.clone().invert();

      const target = bone.quaternion.clone();
      for (const [axis, radians] of ops) {
        const localAxis = axis.clone().applyQuaternion(toParent).normalize();
        target.premultiply(new THREE.Quaternion().setFromAxisAngle(localAxis, radians));
      }
      this._targets.push({ bone, target });
    }
    if (this._targets.length === 0) {
      console.warn("[ride] 一根姿态骨都没匹配上 —— 坐姿会失效，检查骨名");
    }
  }

  get active() {
    return this.phase !== Phase.IDLE;
  }

  /**
   * 球的实际半径。
   *
   * `c.radius` 是上游写给 mesh.scale 的值，而几何体已经被预先放大过
   * BALL_SCALE 倍，所以屏幕上的真实半径是两者的乘积。高度计算必须用这个 ——
   * 用 c.radius 的话球会有一半埋在地里，人也会陷进球里。
   */
  get ballRadius() {
    return avatarSettings.walk.radius * BALL_SCALE;
  }

  /** 球心离地高度 */
  get ballHeight() {
    return this.ballRadius + avatarSettings.walk.hover;
  }

  /**
   * 座位高度。
   *
   * 上游是「球顶再减去陷进去的一点」，那对他们那个坐姿很紧凑的人形是对的。
   * 机甲盘坐时腿收得没那么拢、髋也宽，按那个高度坐上去球会**整个藏在身体下面**
   * ——实拍确认过：球在画、位置和尺寸都对，但从默认的俯视机位看，
   * 躯干和两条小腿把它盖得一个像素都不剩。
   *
   * 所以让机甲坐得更深一点（陷进球里 0.62 而不是上游的 0.34），
   * 球的上半部分就从两腿之间和身侧露出来了，剪影读得到。
   */
  get seatHeight() {
    const MECHA_SEAT_SINK = 0.62;
    return this.ballHeight + this.ballRadius * (1 - MECHA_SEAT_SINK);
  }

  /**
   * 开始骑乘。太短的线不给骑（和上游一致）。
   * @returns {boolean} 是否成功起跳
   */
  begin(curve) {
    if (this.hooks.canRide && !this.hooks.canRide()) return false;
    const length = curve.getLength();
    if (length < 1.5) return false;
    /* 上限：按 5 m/s 算，60m 是 12 秒 —— 已经比任何一间房都长了。
       再长的线要么是玩家乱画，要么是投影解出了远处的假交点（PathDrawer 那边
       已经夹过一次，这里是第二道）。骑上去的话玩家会失控十几秒，
       期间打不了也躲不开，读起来像卡死。 */
    if (length > 60) return false;

    this.scooter.cancel();
    this.curve = curve;
    this.length = length;
    this.distance = 0;
    this.speed = 0;
    this._rideTime = 0;

    this._from.copy(this.character.position);
    curve.getPointAt(0, this._target).setY(this.seatHeight);

    const c = avatarSettings.walk;
    const reach = _p.copy(this._target).setY(0).distanceTo(_t.copy(this._from).setY(0));
    this.phase = Phase.LEAP;
    this._leapTime = 0;
    this._leapDuration = THREE.MathUtils.clamp(reach / Math.max(0.5, c.jumpSpeed), c.jumpMin, c.jumpMax);
    this._yaw = this.character.yaw;
    return true;
  }

  /** 中断：立刻站回地面。受击、变形、换房都走这里。 */
  cancel() {
    if (!this.active) return;
    this.scooter.cancel();
    this.phase = Phase.IDLE;
    this.curve = null;
    this.poseWeight = 0;
    this.character.setRootLift(0);
    this.character.setRoll(0);
  }

  /* ------------------------------------------------------------------ */

  update(dt) {
    if (dt > 0) {
      if (this.phase === Phase.LEAP) this._updateLeap(dt);
      else if (this.phase === Phase.RIDE) this._updateRide(dt);
      else if (this.phase === Phase.DISMOUNT) this._updateDismount(dt);
    }

    /* 球的动画在下车之后还要继续（它在原地散开），所以放在 phase 判断之外。
       只有在 RIDE 阶段它才跟着人走。 */
    if (this.scooter.active) {
      if (this.phase === Phase.RIDE) {
        this._anchor.set(this.character.position.x, this.ballHeight, this.character.position.z);
      }
      _side.set(Math.cos(this._yaw), 0, -Math.sin(this._yaw));
      this.scooter.update(dt, this._anchor, _side, this.distance, this.speed);
      // scooter.update 内部会 sync() 一次，把颜色刷回上游那套浅蓝，
      // 所以重新上色必须在它**之后**（见 BALL_TINT 的说明）
      this._tintBall();
    }
  }

  /** 把气盾改成这套 NPR 认得出来的朱红。见 BALL_TINT。 */
  _tintBall() {
    const u = this.scooter.material.uniforms;
    u.uColorInner.value.set(BALL_TINT.inner);
    u.uColorOuter.value.set(BALL_TINT.outer);
    u.uGlow.value = BALL_TINT.glow;
    u.uOpacity.value = BALL_TINT.opacity;
  }

  /**
   * 把坐姿叠加到骨骼上。**必须在 mixer 之后调**，否则下一帧采样会覆盖掉 ——
   * 和 character.overlay 是同一条规矩。
   */
  applyPose() {
    if (this.poseWeight <= 0.001) return;
    for (const { bone, target } of this._targets) {
      bone.quaternion.slerp(target, this.poseWeight);
    }
  }

  /* ---------------------------------------------------------- 跃起 */

  _updateLeap(dt) {
    const c = avatarSettings.walk;
    this._leapTime += dt;
    const t = THREE.MathUtils.clamp(this._leapTime / Math.max(0.05, this._leapDuration), 0, 1);

    // 水平近似线性（这是跳，不是缓动），高度是过两端的抛物线
    _p.lerpVectors(this._from, this._target, t);
    _p.y += c.jumpHeight * 4 * t * (1 - t);
    this.character.root.position.copy(_p);

    // 起跳朝目标，落地时转到曲线自己的方向 —— 落下去就已经对准了
    _t.copy(this._target).sub(this._from).setY(0);
    let want = _t.lengthSq() > 1e-4 ? Math.atan2(_t.x, _t.z) : this._yaw;
    if (this.curve) {
      this.curve.getTangentAt(0, _t).setY(0);
      if (_t.lengthSq() > 1e-6) want += wrapAngle(Math.atan2(_t.x, _t.z) - want) * (t * t);
    }
    this._turnTo(want, dt, 0.0005);

    // 空中把腿收起来，落地时姿势已经到位
    if (t >= c.tuck) {
      this.poseWeight = Math.min(1, this.poseWeight + dt / Math.max(0.05, c.poseBlend));
    }

    if (t < 1) return;

    this.character.root.position.copy(this._target);
    this._anchor.set(this._target.x, this.ballHeight, this._target.z);
    this.scooter.spawn(this._anchor);
    this.phase = Phase.RIDE;
    this._rideTime = 0;
    this.distance = 0;
    this.speed = 0;
    this.hooks.onLand?.();
  }

  /* ---------------------------------------------------------- 骑行 */

  _updateRide(dt) {
    const c = avatarSettings.walk;
    this._rideTime += dt;
    this.poseWeight = Math.min(1, this.poseWeight + dt / Math.max(0.05, c.poseBlend));

    // 起步加速，末段刹车。刹车不能到 0，否则会渐近永远走不完
    const remaining = Math.max(0, this.length - this.distance);
    const rampIn = THREE.MathUtils.clamp(this._rideTime / Math.max(0.01, c.accel), 0, 1);
    const brakeDistance = Math.max(0.05, c.speed * c.brake);
    const rampOut = THREE.MathUtils.lerp(0.22, 1, THREE.MathUtils.clamp(remaining / brakeDistance, 0, 1));
    this.speed = c.speed * rampIn * rampOut;
    this.distance += this.speed * dt;

    const u = THREE.MathUtils.clamp(this.distance / this.length, 0, 1);
    this.curve.getPointAt(u, _p);
    this.curve.getTangentAt(u, _t).setY(0);

    const heading = _t.lengthSq() > 1e-6 ? Math.atan2(_t.x, _t.z) : this._yaw;
    const turn = this._turnTo(heading, dt, c.turnDamping);

    const bob = Math.sin(this._rideTime * c.bobRate * TAU) * c.bob
      * THREE.MathUtils.clamp(this.speed / Math.max(0.5, c.speed), 0, 1);
    this.character.root.position.set(_p.x, this.seatHeight + bob, _p.z);

    // 压弯。左转（turn 为正）压左肩 = 绕前向轴负向滚
    const rate = Math.max(0.05, c.leanRate);
    const targetLean = -THREE.MathUtils.clamp(turn / rate, -1, 1) * c.lean * THREE.MathUtils.DEG2RAD;
    this._lean += (targetLean - this._lean) * (1 - Math.pow(c.leanDamping, dt));
    this.character.setRoll(this._lean);

    if (this.distance >= this.length - 1e-4) {
      this.phase = Phase.DISMOUNT;
      this._dismountTime = 0;
      this._exit.copy(this.character.position);
      this.scooter.release();
    }
  }

  /* ---------------------------------------------------------- 下车 */

  _updateDismount(dt) {
    const c = avatarSettings.walk;
    this._dismountTime += dt;
    const t = THREE.MathUtils.clamp(this._dismountTime / Math.max(0.05, c.dismountTime), 0, 1);
    const e = 1 - Math.pow(1 - t, 3);

    // 往前踏一步，球在脚下散开
    _t.set(Math.sin(this._yaw), 0, Math.cos(this._yaw));
    _p.copy(this._exit).addScaledVector(_t, e * 0.45);
    _p.y = THREE.MathUtils.lerp(this._exit.y, 0, e);
    this.character.root.position.copy(_p);

    this.poseWeight = Math.max(0, 1 - e);
    this._lean *= 1 - e;
    this.character.setRoll(this._lean);

    if (t < 1) return;

    this.phase = Phase.IDLE;
    this.curve = null;
    this.poseWeight = 0;
    this._lean = 0;
    this.character.setRoll(0);
    this.character.setRootLift(0);
    this.hooks.onDismount?.();
  }

  /** 把朝向摆向 target，返回这一帧实际用掉的角速度 */
  _turnTo(target, dt, rate) {
    const delta = wrapAngle(target - this._yaw);
    const step = delta * (1 - Math.pow(rate, dt));
    this._yaw += step;
    this.character.yaw = this._yaw;
    return step / Math.max(dt, 1e-4);
  }

  dispose() {
    this.cancel();
    this.scooter.dispose();
    this.casting.scene.remove(this.scooter.group);
  }
}

export { Phase as RidePhase, SIT_POSE };
