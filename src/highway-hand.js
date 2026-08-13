import * as THREE from "three";

/**
 * 魔神的巨手压地：从黑暗里探下来，**盖住半边赛道**，玩家往另一半躲。
 *
 * ── 为什么手要单独一个模块 ──
 * 激光和炮弹是"一个点/一条线"的判定，手是**一整块面积**，而且这块面积必须
 * 和赛道宽度严格对应 —— "占半边"不是一个视觉形容，是玩法契约：
 * 玩家看到手往左边压，就必须能确信右边一定安全。所以手掌的横向覆盖
 * 是从 ROAD_HALF 算出来的，不是摆出来好看的。
 *
 * ── 尺度对照（赛道半宽 6m）──
 *   手掌覆盖   从中线到一侧边界，横向 6m（正好半边）
 *   安全区     另外半边 6m，够一辆车带余量地穿过
 *   落点厚度   纵向 7m —— 1000km/h 下这是 25ms 的窗口，靠预警提前躲而不是反应
 *
 * ── 三段式，和激光一样的节奏 ──
 *   raise  1.1s  手从云里探出、路面出现阴影预警（阴影只在会被拍的那半边）
 *   slam   0.28s 砸下，这一段有判定
 *   hold   1.6s  手掌留在原地当障碍，然后收回
 *
 * hold 是玩家点的第二个选项（"拍完留下手掌残骸当障碍"）里的做法，
 * 这里做成默认：手拍完立刻缩回去的话，那一下太快，读不出"半边被封住"。
 */

const RAISE_TIME = 1.1;
const SLAM_TIME = 0.28;
const HOLD_TIME = 1.6;
const RETRACT_TIME = 0.7;

/** 手掌落到路面上方多高算"贴地"。留一点缝，纯零会和路面 z-fighting */
const PALM_REST_Y = 0.35;
/** 手从多高探下来 */
const PALM_START_Y = 46;

export class GiantHand {
  /**
   * @param parent   挂到哪个 Group（highway 的主 group）
   * @param opts.roadHalf   赛道半宽（米）
   * @param opts.roadCenter 赛道中心线函数 z → x
   * @param opts.roadYaw    赛道朝向函数 z → 弧度
   * @param opts.materials  复用 highway 的材质表
   * @param opts.geometries 复用 highway 的几何表
   */
  constructor(parent, { roadHalf, roadCenter, roadYaw, materials, geometries, onSlam = null }) {
    this.roadHalf = roadHalf;
    this.roadCenter = roadCenter;
    this.roadYaw = roadYaw;
    /* 砸地那一帧的回调。玩法层用它放火球 —— **特效不在这里做**：
     * 火球用的是玩家技能的 MeteorAbility（体积火拖尾那套），而那个实例
     * 归 main.js 的 casting 管，场景层拿不到也不该拿。
     * 这里只报"我砸下去了、砸在哪"，怎么演由上面决定。 */
    this.onSlam = onSlam;
    this.slamFired = false;

    this.mode = "off";       // off | raise | slam | hold | retract
    this.timer = 0;
    this.side = 1;           // +1 压右半边，-1 压左半边
    this.targetZ = 0;
    this.hit = false;

    this.group = new THREE.Group();
    this.group.name = "monster-giant-hand";
    this.group.visible = false;
    parent.add(this.group);

    /* 手的几何：临时程序化拼装。
     *
     * 真模型（public/models/bosses/asura.glb）加载完之后由 bindModel() 换成
     * 骨骼驱动的真手 —— 但**判定和尺度不变**，那些由这里的常量定义。
     * 先有能跑的玩法、再换皮，比等模型到位才开始接玩法可靠：
     * 换皮换错了一眼能看出来，玩法错了要靠实跑才发现。 */
    this.palm = new THREE.Group();
    this.group.add(this.palm);

    const palmSlab = new THREE.Mesh(geometries.box, materials.monsterInk);
    // 横向正好半边赛道，纵向 7m，厚 1.6m
    palmSlab.scale.set(roadHalf, 1.6, 7);
    palmSlab.name = "hand-palm";
    this.palm.add(palmSlab);

    // 手指：四根，从掌缘往前伸，指尖压在赛道上
    for (let i = 0; i < 4; i += 1) {
      const finger = new THREE.Mesh(geometries.box, materials.monsterInk);
      const w = roadHalf * 0.2;
      finger.scale.set(w, 1.25, 4.2 + i * 0.5);
      finger.position.set((i - 1.5) * roadHalf * 0.24, -0.1, 5.0 + i * 0.2);
      this.palm.add(finger);
      // 指甲：朱红，是这只手唯一的高亮，远远就能读出"这东西要下来了"
      const nail = new THREE.Mesh(geometries.horn, materials.monsterRed);
      nail.scale.set(w * 0.5, 1.5, w * 0.5);
      nail.rotation.x = Math.PI / 2;
      nail.position.set((i - 1.5) * roadHalf * 0.24, -0.1, 7.2 + i * 0.25);
      this.palm.add(nail);
    }

    // 前臂：往天上延伸，让"它连着云里的东西"这件事读得出来
    const forearm = new THREE.Mesh(geometries.post, materials.monsterInk);
    forearm.scale.set(roadHalf * 0.42, 34, roadHalf * 0.42);
    forearm.position.set(0, 17, -6);
    forearm.rotation.x = -0.22;
    this.palm.add(forearm);

    /* 路面预警：一块贴地的朱红半透带，**只覆盖会被拍的那半边**。
     * 这是玩家唯一的信息来源，所以它的宽度必须和手掌完全一致 ——
     * 预警比实际判定窄一点点都会让人"明明躲开了还是被打中"。 */
    this.warn = new THREE.Mesh(geometries.box, materials.laser);
    this.warn.name = "hand-warning";
    this.warn.visible = false;
    this.warn.frustumCulled = false;
    parent.add(this.warn);
  }

  get active() {
    return this.mode !== "off";
  }

  /** 手掌中心相对赛道中线的横向偏移：压哪半边就偏到那半边的中点 */
  #lateralOffset() {
    return this.side * this.roadHalf * 0.5;
  }

  /**
   * 触发一次拍击。
   * @param playerZ 玩家当前 z
   * @param side    +1 压右半边 / −1 压左半边
   * @param lead    提前量（米）：手落在玩家前方多远
   */
  begin(playerZ, side, lead = 120) {
    this.mode = "raise";
    this.timer = RAISE_TIME;
    this.side = side >= 0 ? 1 : -1;
    this.targetZ = playerZ + lead;
    this.hit = false;
    this.slamFired = false;
    this.group.visible = true;
    this.warn.visible = true;
  }

  /**
   * 推进 + 命中判定。
   *
   * @returns {null | {hit:true, type:"hand", pushX:number}}
   */
  update(dt, previous, current) {
    if (this.mode === "off") return null;
    this.timer -= dt;

    const laneX = this.roadCenter(this.targetZ) + this.#lateralOffset();
    const yaw = this.roadYaw(this.targetZ);

    // 预警带贴地，覆盖被拍的那半边
    this.warn.position.set(laneX, 0.09, this.targetZ);
    this.warn.rotation.y = yaw;
    this.warn.scale.set(this.roadHalf, 0.05, 7);

    let y = PALM_START_Y;
    let opacity = 0.18;

    if (this.mode === "raise") {
      // 手在云里酝酿：缓慢下探到 60%，预警带同步变亮
      const t = 1 - Math.max(0, this.timer) / RAISE_TIME;
      y = PALM_START_Y - (PALM_START_Y - 14) * (t * t);
      opacity = 0.18 + t * 0.35;
      if (this.timer <= 0) {
        this.mode = "slam";
        this.timer = SLAM_TIME;
      }
    } else if (this.mode === "slam") {
      /* 砸下：**加速**下落，不是线性。
       * 线性下落读起来像电梯，而这一下要砸出重量。 */
      const t = 1 - Math.max(0, this.timer) / SLAM_TIME;
      y = 14 - (14 - PALM_REST_Y) * (t * t);
      opacity = 0.62;
      /* 触地那一帧喷火球。判据是"手掌已经压到接近路面"而不是"计时器到零" ——
       * 计时器到零时手其实已经停住了，那时才喷火慢半拍。 */
      if (!this.slamFired && y <= PALM_REST_Y + 2.5) {
        this.slamFired = true;
        this.onSlam?.({ x: laneX, z: this.targetZ, side: this.side });
      }
      if (this.timer <= 0) {
        this.mode = "hold";
        this.timer = HOLD_TIME;
        y = PALM_REST_Y;
      }
    } else if (this.mode === "hold") {
      y = PALM_REST_Y;
      opacity = 0.5;
      if (this.timer <= 0) {
        this.mode = "retract";
        this.timer = RETRACT_TIME;
      }
    } else if (this.mode === "retract") {
      const t = 1 - Math.max(0, this.timer) / RETRACT_TIME;
      y = PALM_REST_Y + (PALM_START_Y - PALM_REST_Y) * (t * t);
      opacity = 0.5 * (1 - t);
      if (this.timer <= 0) {
        this.mode = "off";
        this.group.visible = false;
        this.warn.visible = false;
        return null;
      }
    }

    this.palm.position.set(laneX, y, this.targetZ);
    this.palm.rotation.y = yaw;
    this.warn.material.opacity = opacity;

    /* ── 判定 ──
     * 手掌贴地期间（slam 尾段 + hold），玩家横向落在被拍的那半边就中。
     *
     * 用**扫掠**判纵向：1000km/h 下每帧走 4.6m，而手掌纵深只有 7m ——
     * 只测"这一帧玩家在不在手掌里"会漏掉一半的穿越。和炮弹那边同一个道理。
     */
    const solid = this.mode === "hold" || (this.mode === "slam" && this.timer <= SLAM_TIME * 0.35);
    if (solid && !this.hit) {
      const halfDepth = 3.5;
      const oldGap = previous.z - this.targetZ;
      const newGap = current.z - this.targetZ;
      const crossed = (oldGap <= halfDepth && newGap >= -halfDepth)
        || (Math.abs(newGap) <= halfDepth);
      if (crossed) {
        // 横向：手掌从赛道中线覆盖到这一侧的边界
        const centerX = this.roadCenter(current.z);
        const offset = current.x - centerX;
        const inside = this.side > 0 ? offset > -0.4 : offset < 0.4;
        if (inside) {
          this.hit = true;
          // 把玩家推向安全的那半边
          return { hit: true, type: "hand", pushX: this.side > 0 ? -2.2 : 2.2 };
        }
      }
    }
    return null;
  }

  /** 玩家应该往哪边躲（给 HUD / 调试用） */
  get safeSide() {
    return -this.side;
  }
}
