import * as THREE from "three";

/**
 * 驾驶关的离场演出：**镜头抬高 → 摩托驶远 → 没入黑暗 → 下一关**。
 *
 * ── 为什么要它 ──
 * 过渡关的职责是给爽感，而一段爽感需要**收尾**才成立 —— 跑满里程直接切黑
 * 换场景，读起来是"卡了一下"而不是"这一段结束了"。抬高的镜头把玩家从
 * 驾驶位拽出来，让他最后看一眼自己刚才在多快地跑，然后车走远、暗下来。
 *
 * ── 三段式，各自解决一个问题 ──
 *   1. LIFT   镜头从追尾机位抬起来、拉远、FOV 收窄。**车继续全速跑**，
 *             不减速 —— 减速会把"驶远"变成"停下"，那是两种完全不同的情绪。
 *   2. RECEDE 镜头**位置停住**，但视线仍然跟着车转。车沿路远去、变小，
 *             最后被雾吞掉（机道的 fogFar 是 260m，278 m/s 下 0.94 秒就到）。
 *             这一段是全片的重点，长度就按这个物理量定（见 T_RECEDE）。
 *   3. FADE   压黑。**和 2 整段重叠** —— 车还在跑的时候就开始暗，
 *             等它跑没了再暗的话中间会有一段空雾镜头（实拍过，很难看）。
 *
 * ── 为什么 RECEDE 段视线要跟，位置不跟 ──
 * 第一版把视线也冻住了（对准车前方 60 米的一个固定点），想法是"相机不再跟随
 * 才读得出他走了"。实拍出来是**车在 0.2 秒内穿过那个点、然后完全消失** ——
 * 1000 km/h 是 278 m/s，一个固定视线根本留不住它。画面剩下两秒空荡荡的路面。
 * 位置锁死 + 视线跟随才是"目送"：车沿着路一路缩小，最后融进雾里。
 * 那个"融进雾里"不需要额外做 —— highway.js 的雾本来就在那儿。
 *
 * ── 镜头为什么必须完全接管 ──
 * FollowCamera 的三个模式（跟随/追尾/环绕）都是**每帧朝目标阻尼**，
 * 而这里要的恰恰是"不再跟随"。在 FollowCamera 里加第四个模式会让那个类
 * 同时负责"跟着"和"不跟着"，是自相矛盾的职责。所以演出期间直接写
 * camera.position / quaternion，跳过 follow.update 整条链。
 *
 * ── 压黑用 DOM 而不是后处理 ──
 * NPR 链（npr.js）的最后一道是三色化，往里插一个黑场 pass 要改 composer
 * 的 pass 顺序，而黑场和渲染毫无关系。一个 position:fixed 的黑色 div
 * 盖在画布上，两行 CSS，且**永远**盖得住（后处理的黑场会被 NPR 的
 * 纸面噪声重新提亮一点点，实测压不到纯黑）。
 */

/** 三段的时长（秒）。总长 4.1s。 */
const T_LIFT = 1.5;
/* ── RECEDE 只有 1.1 秒，这是**算出来的不是拍脑袋** ──
 * 1000 km/h = 278 m/s，而机道的雾在 260 米就吃光一切（highway.js 的 fogFar）。
 * 车从镜头前跑到完全没入雾中只需要 0.94 秒。给 1.1 秒，正好看完"缩小 → 融进雾里"
 * 的全过程，多一秒就是在看一片空雾。
 * 第一版给了 2.6 秒，实拍出来后 1.7 秒画面全黑 —— 那不是"消失在黑暗里"，
 * 那是"演出结束了但没人告诉你"。 */
const T_RECEDE = 1.1;
const T_FADE = 1.5;          // 和 RECEDE 整段重叠，见 #fadeAlpha

/** 镜头抬多高、拉多远（米，相对车）。 */
const LIFT_HEIGHT = 26;
const LIFT_BACK = 34;
const LIFT_FOV = 34;         // 收窄 FOV = 长焦，压缩纵深，车显得更"远"

export class RideOutro {
  /**
   * @param overlay 压黑用的 DOM 元素（main.js 建好传进来）
   */
  constructor(overlay) {
    this.overlay = overlay;
    this.active = false;
    this.time = 0;
    /* 演出开始那一刻的机位。**必须存下来** —— 抬升是从"当前在哪"插值到
       "抬起来之后在哪"，而当前机位取决于玩家跑到哪、多快，每次都不同。 */
    this._fromPos = new THREE.Vector3();
    this._fromQuat = new THREE.Quaternion();
    this._fromFov = 52;
    /* 抬起后的**固定**机位。RECEDE 段镜头停在这里不动，所以它必须在
       LIFT 结束时就算好并冻住 —— 每帧重算的话镜头会跟着车飘，
       那就又变成跟随了。 */
    this._holdPos = new THREE.Vector3();
    this._holdLookAt = new THREE.Vector3();
    this._back = new THREE.Vector3();
    this._desired = new THREE.Vector3();
    this._locked = false;
    this._matrix = new THREE.Matrix4();
    this._quat = new THREE.Quaternion();
    this._done = false;
  }

  get total() {
    return T_LIFT + T_RECEDE + T_FADE;
  }

  /**
   * 起演出。
   *
   * @param camera   当前相机（读它现在的位姿当起点）
   * @param bikePos  车的当前位置
   * @param bikeYaw  车头朝向（罗盘角，0 = +Z）
   */
  begin(camera, bikePos, bikeYaw) {
    if (this.active) return;
    this.active = true;
    this._done = false;
    this.time = 0;
    this._locked = false;
    this._fromPos.copy(camera.position);
    this._fromQuat.copy(camera.quaternion);
    this._fromFov = camera.fov;
    /* 相机相对车的**滞后量**，在抬升段每帧重算（见 update 的 #desiredLift）。
       演出开始时车头朝哪，抬起来的机位就在它正后上方 —— 用车头朝向而不是
       相机朝向算"后方"，因为演出开始时相机可能还因为转弯偏着，
       拿它算会让抬起来的机位歪在路边。 */
    this._back.set(Math.sin(bikeYaw), 0, Math.cos(bikeYaw)).multiplyScalar(-1);
    this._holdLookAt.copy(bikePos);

    this.overlay.style.opacity = "0";
    this.overlay.style.display = "block";
  }

  /** 压黑的不透明度。**最后 T_FADE 秒**，和 RECEDE 的尾巴重叠。 */
  #fadeAlpha() {
    const start = this.total - T_FADE;
    if (this.time <= start) return 0;
    const t = (this.time - start) / T_FADE;
    /* 三次方而不是线性：前段慢、后段快。线性压黑会让人在中途就
       "看不清但还没黑"，那一段最难看。 */
    return Math.min(1, t * t * t);
  }

  /**
   * 推进演出。**用 realDt 而不是 dt** —— 顿帧不该冻住离场演出，
   * 那是玩法层的手感工具，和分镜无关。
   *
   * @returns true 表示演出刚刚放完（只在结束那一帧返回一次）
   */
  update(realDt, camera, bikePos) {
    if (!this.active) return false;
    this.time += realDt;

    if (this.time < T_LIFT) {
      /* ── 抬升段：镜头**跟着车**升起来，不是升到一个固定坐标 ──
       *
       * 第一版把目标机位在 begin() 里就算死了（车当时位置的后上方）。
       * 实拍出来抬升段结束时画面全黑：1000 km/h 是 278 m/s，1.5 秒的抬升
       * 期间车跑出 417 米，而机道的雾在 260 米就吃光一切（highway.js 的
       * fogFar）—— 镜头留在原地，对着一片雾，车早就没影了。
       *
       * 所以抬升的目标位置每帧按**车的当前位置**重算，镜头一路跟着爬升。
       * 冻结发生在抬升结束的那一刻（下面的分支），那时车就在画面里，
       * 接着才谈得上"目送它远去"。 */
      const k = THREE.MathUtils.smootherstep(this.time / T_LIFT, 0, 1);
      this._desired.copy(bikePos).addScaledVector(this._back, LIFT_BACK);
      this._desired.y = bikePos.y + LIFT_HEIGHT;
      camera.position.copy(this._fromPos).lerp(this._desired, k);
      /* 视线也跟着车。抬升期间车在画面里一路后退（相机爬升比车慢），
         这本身就是"抽离"的读法。 */
      this._holdLookAt.lerp(bikePos, 1 - Math.exp(-6 * realDt));
      this._matrix.lookAt(camera.position, this._holdLookAt, camera.up);
      this._quat.setFromRotationMatrix(this._matrix);
      camera.quaternion.slerpQuaternions(this._fromQuat, this._quat, k);
      camera.fov = THREE.MathUtils.lerp(this._fromFov, LIFT_FOV, k);
      camera.updateProjectionMatrix();
    } else {
      /* 抬升结束：**位置冻住，视线跟着车**。
       *
       * 位置不动是"我站在这儿看着他走"，视线跟随是"目送"。少了后者，
       * 278 m/s 的车零点二秒就穿出画面，剩下两秒空镜（实拍过，见文件头）。
       *
       * 视线用阻尼而不是硬跟：硬跟的话车横向切过画面时镜头会猛地一甩。
       * 阻尼系数给得小（3），读起来是"目光慢慢追过去"而不是"锁定"。 */
      if (!this._locked) {
        /* **在这一刻才冻结机位**，用的是抬升结束时相机的实际位置 ——
           而不是 begin() 时预估的那个点。车此刻就在画面里，
           接下来它自己跑远、缩小、被雾吞掉。 */
        this._locked = true;
        this._holdPos.copy(camera.position);
        camera.fov = LIFT_FOV;
        camera.updateProjectionMatrix();
      }
      camera.position.copy(this._holdPos);
      this._holdLookAt.lerp(bikePos, 1 - Math.exp(-3 * realDt));
      camera.lookAt(this._holdLookAt);
    }

    this.overlay.style.opacity = String(this.#fadeAlpha());

    if (this.time >= this.total && !this._done) {
      this._done = true;
      return true;
    }
    return false;
  }

  /**
   * 演出放完，**保持全黑**等下一关装好。
   *
   * 和 end() 的区别是这一条不揭幕：演出结束 → hold（全黑）→ loadScene 异步
   * 装配 → 装好了 reveal。少了 hold 这一档，主循环下一帧就会发现
   * active 仍是 true 而 time 已经超了，继续空转演出逻辑；
   * 而直接 end() 又会在旧场景上把黑场撤掉，闪一下再进新场景。
   */
  hold() {
    this.active = false;
    this._locked = false;
    this.time = 0;
    this.overlay.style.opacity = "1";
    this.overlay.style.display = "block";
  }

  /** 收场：演出被打断（玩家死了、调试换场景）时调，立刻恢复正常画面。 */
  end() {
    this.active = false;
    this._locked = false;
    this.time = 0;
    this.overlay.style.transition = "";
    this.overlay.style.opacity = "0";
    this.overlay.style.display = "none";
  }

  /**
   * 揭幕：下一关装好之后把黑场淡掉。
   *
   * **和 end() 分开**是因为顺序很重要：演出放完 → 保持全黑 → 换场景
   * （异步，几百毫秒到几秒）→ 装好了才揭幕。演出一结束就 end() 的话，
   * 玩家会看到旧场景闪一下、白一下、再进新场景。
   */
  reveal(duration = 0.6) {
    this.active = false;
    this._locked = false;
    this.time = 0;
    this.overlay.style.transition = `opacity ${duration}s ease-out`;
    this.overlay.style.opacity = "0";
    setTimeout(() => {
      this.overlay.style.display = "none";
      this.overlay.style.transition = "";
    }, duration * 1000);
  }

  /** 演出期间要不要屏蔽输入和玩法。 */
  get playing() {
    return this.active;
  }
}
