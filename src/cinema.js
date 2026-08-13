import * as THREE from "three";

/**
 * 电影镜头调度层。
 *
 * ── 这一层只回答一个问题：**镜头放在哪、看着谁、用多长的焦** ──
 * 不判定、不管玩家按了什么、不管音乐到第几拍。那些是上层的事。
 * 这样分的理由很实际：镜头语言要**反复调**，而每次调都要重打一遍 Boss
 * 才能看到，那就永远调不好。分出来之后可以 `?cinema=orbit` 直接预览，
 * 一秒一次迭代。
 *
 * ── 一个镜头 = 一段随时间变化的机位 ──
 * 每个 SHOT 是一个纯函数：给定 `(t, ctx)` 返回这一刻的 `{ pos, look, fov, roll }`。
 *   t    0~1，镜头自己的进度
 *   ctx  { subject, target, up, camera, seed } —— 主体、目标、原始机位
 * 纯函数意味着：可以倒放、可以跳到任意时刻截图、可以脱离游戏单测。
 *
 * ── 三个坐标基 ──
 * 所有机位都在**主体-目标连线**构成的基里表达，不用世界坐标：
 *   axis   主体 → 目标的水平单位向量（"景深方向"）
 *   side   axis 的水平垂线（"横移方向"）
 *   up     世界 Y
 * 于是 "在两人侧面 2.4 米、高 1.5 米" 这句话对任何一场战斗都成立，
 * 不必为每个场景重调。写世界坐标的镜头是一次性的，写基的镜头是语言。
 *
 * ── 跳轴（180° rule）──
 * 电影剪辑的铁律：连续镜头不能跨过主体连线，否则观众会以为两人换了位置。
 * 所以 `side` 的方向**由当前相机在哪一侧决定**（见 makeContext），
 * 不是写死的 +1/−1。这一条不做的话，每次切镜头有一半概率跳轴，
 * 而跳轴是"看着不对但说不出哪不对"的典型来源。
 */

const _v = new THREE.Vector3();
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const UP = new THREE.Vector3(0, 1, 0);

/**
 * 建一次镜头上下文。**每个镜头开拍时算一次，中途不再变** ——
 * 每帧重算的话，主体一动基就转，镜头会跟着漂，那又变回跟随镜头了。
 *
 * @param subject 主体（通常是玩家）
 * @param target  目标（通常是 Boss）。为空时用主体前方一点，让单人镜头也成立
 * @param camera  当前相机，用来定 side 的朝向（防跳轴）
 */
export function makeContext(subject, target, camera, seed = 0) {
  const sx = subject.x, sy = subject.y, sz = subject.z;
  const tx = target?.x ?? sx, tz = target?.z ?? sz + 1;
  const ty = target?.y ?? sy;

  const axis = new THREE.Vector3(tx - sx, 0, tz - sz);
  const len = axis.length();
  // 两人重叠时连线无意义，退到相机的朝向当轴 —— 不退的话会得到 NaN 机位
  if (len < 1e-3) {
    axis.set(0, 0, 1).applyQuaternion(camera.quaternion);
    axis.y = 0;
    axis.normalize();
  } else {
    axis.divideScalar(len);
  }

  const side = new THREE.Vector3(-axis.z, 0, axis.x);
  /* 防跳轴：side 取相机当前所在的那一侧。见文件头。 */
  const camSide = (camera.position.x - sx) * side.x + (camera.position.z - sz) * side.z;
  if (camSide < 0) side.negate();

  return {
    subject: new THREE.Vector3(sx, sy, sz),
    target: new THREE.Vector3(tx, ty, tz),
    mid: new THREE.Vector3((sx + tx) / 2, (sy + ty) / 2, (sz + tz) / 2),
    axis, side, up: UP,
    distance: Math.max(0.6, len),
    fromPos: camera.position.clone(),
    fromQuat: camera.quaternion.clone(),
    fromFov: camera.fov,
    seed,
  };
}

/** 从基里取一个点：origin + side*a + axis*b + up*c。所有镜头都用它。 */
function place(out, origin, ctx, a, b, c) {
  return out.copy(origin)
    .addScaledVector(ctx.side, a)
    .addScaledVector(ctx.axis, b)
    .addScaledVector(ctx.up, c);
}

const easeInOut = (t) => t * t * (3 - 2 * t);
const easeOut = (t) => 1 - (1 - t) ** 3;

/**
 * 双人构图：要把相隔 `span` 米的两个人都收进 `fov` 度的画面，
 * 机位得离连线多远。
 *
 * ── 为什么必须算而不是写死 ──
 * 第一版 brush 写死"侧向 2.4 米"。实测：两人相距 1.6 米时构图正好，
 * 相距 4 米时**玩家整个出画**（实测 0/25 帧在框内），相距 9 米时两头都没了。
 * 而 Boss 的攻击距离是 3.6~4.8 米 —— 正好落在最糟的那一档。
 *
 * 三角关系：机位在连线中垂线上距离 d 处，两人各在 ±span/2，
 * 那么每个人偏离画面中心的角度是 atan((span/2)/d)。要它小于半视角，
 * 反解得 d = (span/2) / tan(halfFov)。
 *
 * `fill` 是留白系数：0.75 表示只用掉 75% 的视角，边上留一圈余量 ——
 * 顶满的构图里人物贴着画框，读起来很局促，而且角色本身有体积
 * （Boss 高 3.6 米），点在框内不等于人在框内。
 *
 * 用**垂直**半视角算而不是水平：宽屏下垂直更窄，按窄的那一边算才保险。
 * 玩家把窗口拉成竖条时构图仍然成立。
 */
function fitDistance(span, fovDeg, fill = 0.75) {
  const half = THREE.MathUtils.degToRad(fovDeg * 0.5) * fill;
  return (span * 0.5) / Math.tan(half);
}

/**
 * ── 镜头库 ──
 *
 * 每条：{ name, duration, timeScale, frames, shoot(t, ctx, out) }
 *   duration   真实秒数
 *   timeScale  这个镜头期间的游戏时间倍率。**镜头自己决定慢不慢** ——
 *              慢放是镜头语言的一部分，不是外挂在上面的效果
 *   frames     构图意图：`both` = 两个人都要在画面里，`target` = 只保证目标。
 *              **必须写出来** —— 仰拍 Boss 时玩家在镜头后面是对的，
 *              而贴脸擦身时玩家出框就是错的。不声明的话验证脚本只能
 *              用同一把尺子量所有镜头，然后把正确的仰拍判成不合格
 *   shoot      纯函数，写进 out = { pos, look, fov, roll }
 *
 * 命名用电影术语，因为它们本来就是电影语言：
 *   whipPan   甩镜
 *   dolly     推轨
 *   arc       环绕
 *   crash     怼脸急推
 *   lowAngle  仰拍
 *   overhead  俯拍
 */
export const SHOTS = {
  /**
   * 弹簧咬击的专属分镜（齿轮佝）。
   *
   * ── 为什么这一招要单独一个镜头 ──
   * 它的看点和别的招式**在空间上不是一回事**：下劈和横扫的看点在
   * Boss 的躯干（一个大东西挥过来），而咬击的看点是**一颗头沿着
   * 一条弹簧飞过来** —— 那是一条 2.2 米长的直线运动，而且起点在
   * Boss 胸前、终点在玩家脸上。
   *
   * 所以机位压在**这条线的侧面**，几乎和地面平行：弹簧的伸长在画面里
   * 是一道横贯的轨迹，观众看到的是"距离在缩短"。用贴脸擦身那个机位
   * （对准两人中点）会把这条线压成一个点。
   */
  springBite: {
    name: "弹簧咬击",
    duration: 1.05,
    timeScale: 0.14,
    frames: "both",
    shoot(t, ctx, out) {
      const fov = 42;
      /* 侧距按两人间距算，但**下限比 brush 高**（3.2 vs 2.6）：
         弹簧全伸时头会探到两人之间，机位太近会被那颗头糊住画面。 */
      const need = Math.max(3.2, fitDistance(ctx.distance, fov, 0.7));
      /* 沿轴缓缓横移（−0.9 → +0.5）：镜头顺着弹簧伸出的方向轻推，
         强化"它正在够过来"。完全不动会让这条线读成静止的杆子。 */
      const along = THREE.MathUtils.lerp(-0.9, 0.5, easeInOut(t));
      /* 高度压到 1.15 米（低于玩家胸口）—— 略微仰视，
         让弹簧的弧线在画面里往上扬，比平视更有攻击性。 */
      place(out.pos, ctx.mid, ctx, need, along, 1.15);
      /* 看点在两人中点偏 Boss 一侧、偏高一点 —— 那正是弹簧划过的地方。 */
      out.look.copy(ctx.mid).addScaledVector(ctx.axis, ctx.distance * 0.12);
      out.look.y = ctx.subject.y + 1.65;
      out.fov = fov;
      out.roll = 0;
    },
  },

  /**
   * 贴脸擦身。**这是"贴着攻击躲过去"那一下的标准镜头。**
   *
   * 机位在连线侧面、齐胸高，长焦压缩纵深。为什么是侧面而不是过肩：
   * 擦身的看点是"两个人有多近"，过肩把这个距离压在深度方向上，读不出来。
   * 侧面才能同时看见两个人**和他们之间那道缝**。
   */
  brush: {
    name: "贴脸擦身",
    duration: 1.15,
    timeScale: 0.12,
    frames: "both",
    shoot(t, ctx, out) {
      /* 焦距固定在长焦（38°）—— 那是这个镜头的**性格**，压缩纵深让两个人
         看起来贴得更近。构图靠**退多远**来配，不靠改焦距：变焦会改变
         空间感，而这里要的正是恒定的压缩感。 */
      const fov = 38;
      /* 侧距由构图算出来，不写死。见 fitDistance —— 写死 2.4 米时，
         两人相距 4 米（正是 Boss 的攻击距离）玩家会整个出画。

         ── 取「横向跨度」和「Boss 身高」两者所需距离的**较大者** ──
         fitDistance 只管把两个**点**收进画面，而 Boss 是 3.6 米高的
         实体。实拍第一版：两人相距 4 米时算出侧距 3.5 米，两个点确实
         都在框内，但 Boss 的手臂占掉了半个画面 —— 点在框内不等于人在框内。
         按 4.2 米（Boss 身高加余量）再算一次竖直方向所需的距离，取大的。
         下限 2.6 米：再近就穿进角色模型里了。 */
      const forSpan = fitDistance(ctx.distance, fov);
      const forHeight = fitDistance(4.2, fov, 0.82);
      const need = Math.max(2.6, forSpan, forHeight);
      // 微微推近，让画面"活着"。完全不动会读成静帧
      const side = THREE.MathUtils.lerp(need * 1.06, need, easeOut(t));
      place(out.pos, ctx.mid, ctx, side, -0.35, 1.55);
      out.look.copy(ctx.mid).setY(ctx.subject.y + 1.12);
      out.fov = fov;
      out.roll = 0;
    },
  },

  /**
   * 怼脸急推。Boss 冲过来那一下用。
   *
   * 从远处**沿轴**快速推近到 Boss 面门。急推是最直接的"它来了"，
   * 而且因为沿轴推进，Boss 会在画面里迅速放大 —— 那个放大本身就是压迫感。
   */
  crash: {
    name: "怼脸急推",
    duration: 0.85,
    timeScale: 0.18,
    /* **只保证目标在画面里。** 急推的看点是 Boss 迎面压过来，
       玩家在镜头后面（甚至就是镜头）是对的 —— 这是主观镜头的语法。
       要求两人同框会把它变成一个平淡的双人中景。 */
    frames: "target",
    shoot(t, ctx, out) {
      const k = easeOut(t);
      /* 推到**目标身前 1.6 米**处停下。终点按目标算而不是按主体算 ——
         按主体算的话（第一版：lerp(-3.2, distance-1.4)），两人相距 9 米时
         这一推要走 12 米，0.85 秒里就是 14 m/s 的镜头速度，实测峰值 37 m/s，
         那不叫急推那叫瞬移。
         起点也按目标算：恒定推进 4.2 米，所以**任何距离下速度都一样**。 */
      const from = -4.2, to = -1.6;
      const along = ctx.distance + THREE.MathUtils.lerp(from, to, k);
      place(out.pos, ctx.subject, ctx, 0.42, along, 1.62);
      out.look.copy(ctx.target).setY(ctx.target.y + 1.9);
      out.fov = THREE.MathUtils.lerp(52, 34, k);   // 变焦配合位移，推得更"狠"
      out.roll = 0;
    },
  },

  /**
   * 低角度仰拍。Boss 起手那一下用 —— 3.6 米的东西从下往上看才显得大。
   *
   * 机位压到 0.35 米（膝盖以下），这是"巨物"最有效的读法：
   * 观众的视点低于对手，天然产生弱势感。
   */
  lowAngle: {
    name: "低角仰拍",
    duration: 0.9,
    timeScale: 0.25,
    /* **只保证 Boss 在画面里。** 仰拍的全部目的是让 3.6 米的东西显得大，
       而"大"是靠它占满画面读出来的 —— 玩家同框只会把它衬小。 */
    frames: "target",
    shoot(t, ctx, out) {
      const k = easeInOut(t);
      /* 机位贴在**目标前方**，不是主体旁边。
         第一版从主体算，两人相距 9 米时镜头在 9 米外仰拍，
         那不是仰拍是远景 —— 仰角只有几度，一点压迫感都没有。
         贴着目标算，仰角恒定，任何距离下都成立。

         ── 退到 4 米而不是 2 米 ──
         实拍第一版（back 2.0~2.6、高 0.35）出来**整张几乎全黑**：
         Boss 高 3.6 米，在 2 米外仰拍等于把镜头怼进它的剪影里，
         画面被一整片黑色躯干填满。要看见"巨物压过来"这件事，
         得退到能看全它的距离 —— 4 米开外，仰角约 40°，
         Boss 从画面下沿一直顶到上沿，那才是仰拍该有的样子。

         ── 高度抬到 0.8 米 ──
         0.35 米（膝盖以下）在有地台的场景里会插进地面，
         而且低到那个程度画面里全是地板。0.8 米仍然远低于 Boss 的
         3.6 米，仰视关系成立，又不至于贴地。 */
      const back = THREE.MathUtils.lerp(4.6, 3.8, k);
      const a = THREE.MathUtils.lerp(1.6, 1.0, k);
      place(out.pos, ctx.target, ctx, a, -back, 0.8);
      /* 看**胸口偏上**（2.2 米）而不是头顶：看头顶会把身体压到画面下半，
         而"大"是靠身体的体量读出来的，不是靠脸。 */
      out.look.copy(ctx.target).setY(ctx.target.y + 2.2);
      out.fov = THREE.MathUtils.lerp(56, 50, k);
      out.roll = 0;
    },
  },

  /**
   * 环绕。收招/胜利那一下用，把场地和两个人的相对位置交代清楚。
   *
   * 半圈而不是整圈：整圈要 3 秒以上，那时玩家已经想继续打了。
   */
  arc: {
    name: "半圈环绕",
    duration: 1.4,
    timeScale: 0.4,
    frames: "both",
    /* **环绕天生跨轴** —— 绕过去就是要看另一侧，这是它的定义。
       所以豁免跳轴检查。跳轴规则约束的是"切换镜头"，而连续的环绕
       运动本身会带着观众过去，观众不会迷失方向。 */
    crossesAxis: true,
    shoot(t, ctx, out) {
      const k = easeInOut(t);
      /* 转多少角度**随半径反比缩放**，保持切向速度恒定。
         固定转 99° 的话，半径 3.2 米时镜头走 5.5 米（4 m/s，从容），
         半径 11 米时走 19 米（14 m/s，甩飞了）—— 实测峰值 30 m/s。
         环绕的观感取决于**画面里景物滑过的速度**，而那正比于弧长，
         不是角度。所以恒定的应该是弧长。 */
      // 半径按构图算，理由同 brush：写死的话贴身和远距都会崩
      const r = Math.max(3.2, fitDistance(ctx.distance, 44, 0.72));
      const arcLen = 5.6;                  // 目标弧长（米），从 r=3.2 那一档定的
      const angle = k * Math.min(Math.PI * 0.55, arcLen / r);
      /* 绕的是**中点**，绕轴是世界 Y。在基里表达就是
         side 和 axis 的线性组合随角度旋转。 */
      place(out.pos, ctx.mid, ctx,
        Math.cos(angle) * r, Math.sin(angle) * r - 0.6,
        1.75 + Math.sin(k * Math.PI) * 0.35);
      out.look.copy(ctx.mid).setY(ctx.mid.y + 1.0);
      out.fov = 44;
      out.roll = 0;
    },
  },

  /**
   * 甩镜。两个主体之间快速摇过去 —— 从玩家甩到 Boss。
   *
   * **机位几乎不动，只转朝向。** 这是甩镜和推轨的根本区别：
   * 甩镜保留观众的空间感（我还站在原地），推轨改变它。
   * 中段带一点滚转（roll），那是手持甩镜的固有特征，加了才"像拍的"。
   */
  whipPan: {
    name: "甩镜",
    duration: 0.55,
    timeScale: 0.3,
    frames: "both",
    shoot(t, ctx, out) {
      place(out.pos, ctx.subject, ctx, 1.5, -2.2, 1.6);
      /* 看点从主体甩到目标。**用 easeInOut 而不是线性** ——
         真实的甩镜是加速再减速，匀速甩看起来像机械臂。 */
      const k = easeInOut(t);
      out.look.lerpVectors(
        _v.copy(ctx.subject).setY(ctx.subject.y + 1.3),
        ctx.target.clone().setY(ctx.target.y + 1.7),
        k
      );
      out.fov = 50;
      // 中段滚转最大，两端归零：sin 曲线正好
      out.roll = Math.sin(t * Math.PI) * 0.055;
      return out;
    },
  },

  /**
   * 俯拍。开场/结束交代场地用。
   *
   * 高度 14 米、俯角约 55°。比这更高会看不清人，更低则交代不了场地。
   */
  overhead: {
    name: "高位俯拍",
    duration: 1.6,
    timeScale: 0.6,
    frames: "both",
    /* 俯拍从一侧平移到另一侧，会跨过连线。和环绕同理：
       这是运动本身带着观众过去，不是硬切，不算跳轴。 */
    crossesAxis: true,
    shoot(t, ctx, out) {
      const k = easeInOut(t);
      place(out.pos, ctx.mid, ctx,
        THREE.MathUtils.lerp(1.5, -1.5, k), -7.5, 14);
      /* 看**人的高度**而不是脚下的地面点。ctx.mid 的 y 是两人脚底的
         平均值，在台阶上会是负的相对高度 —— 镜头于是稍稍偏低看向地面，
         人物被推到画面上沿。抬一米到胸口高度。 */
      out.look.copy(ctx.mid).setY(ctx.mid.y + 1.0);
      out.fov = 42;
      out.roll = 0;
    },
  },

  /**
   * 过肩。对峙那一刻用 —— 从玩家肩后看 Boss，是最标准的"面对面"构图。
   *
   * 和游戏里默认的跟随镜头很像，区别是**更近、更低、更长焦**，
   * 而且不跟随（固定机位）。这三条加起来把"日常"变成"这一刻"。
   */
  overShoulder: {
    name: "过肩对峙",
    duration: 1.0,
    timeScale: 0.5,
    /* 过肩只保证**对面那个人**在画面里。玩家的肩膀是前景框，
       他本人的胸口在镜头后面 —— 那正是过肩的构图。 */
    frames: "target",
    shoot(t, ctx, out) {
      const k = easeOut(t);
      place(out.pos, ctx.subject, ctx,
        0.62, THREE.MathUtils.lerp(-2.0, -1.55, k), 1.66);
      out.look.copy(ctx.target).setY(ctx.target.y + 1.85);
      out.fov = THREE.MathUtils.lerp(44, 39, k);
      out.roll = 0;
    },
  },
};

export const SHOT_KEYS = Object.keys(SHOTS);

/**
 * 镜头播放机。
 *
 * ── 职责边界 ──
 * 只负责"按 SHOTS 里的定义把相机摆到位"，以及**进出的过渡**。
 * 什么时候放哪个镜头是上层决定的。
 *
 * ── 进出过渡为什么必须有 ──
 * 直接切到分镜机位是硬切，而硬切在这种第三人称游戏里读起来像 bug
 * （玩家会以为镜头飞了）。所以头尾各留一小段和跟随机位的插值。
 * 出的时候**不插值回起点** —— 起点是一秒前的机位，那时局面还没发生，
 * 回到那里等于把镜头拽回过去。改成把控制权交还给 follow，
 * 它本来就在每帧朝目标阻尼，交还即可自然归位。
 */
const BLEND_IN = 0.16;    // 占镜头时长的比例
const BLEND_OUT = 0.22;

export class CinemaCamera {
  constructor() {
    this.shot = null;
    this.ctx = null;
    this.time = 0;
    this.duration = 0;
    this._out = {
      pos: new THREE.Vector3(),
      look: new THREE.Vector3(),
      fov: 45,
      roll: 0,
    };
    this._pos = new THREE.Vector3();
    this._look = new THREE.Vector3();
    /** 上一次镜头的名字，调试面板和验证脚本读它 */
    this.lastShot = null;
  }

  get playing() {
    return Boolean(this.shot);
  }

  /** 这一刻的游戏时间倍率。没在放镜头就是 1。 */
  get timeScale() {
    return this.shot?.timeScale ?? 1;
  }

  /** 镜头进度 0~1。 */
  get progress() {
    return this.duration > 0 ? Math.min(1, this.time / this.duration) : 0;
  }

  /**
   * 开拍。
   *
   * @param key     SHOTS 的键
   * @param camera  相机（读当前位姿当过渡起点）
   * @param subject 主体
   * @param target  目标，可空
   * @param scale   时长倍率。同一个镜头可以放快放慢，不必复制一份定义
   */
  play(key, camera, subject, target = null, scale = 1) {
    const shot = SHOTS[key];
    if (!shot || !camera) return false;
    this.shot = shot;
    this.lastShot = key;
    this.ctx = makeContext(subject, target, camera);
    this.time = 0;
    this.duration = shot.duration * Math.max(0.2, scale);
    return true;
  }

  /**
   * 推进一帧。**用 realDt** —— 镜头自己的时间轴不能被它自己的慢放影响，
   * 否则会变成一个越放越慢、永远放不完的无穷级数。
   *
   * @returns true 表示镜头刚好放完（只在结束那一帧返回一次）
   */
  update(realDt, camera) {
    if (!this.shot || !camera) return false;
    this.time += realDt;
    const p = this.progress;

    this.shot.shoot(p, this.ctx, this._out);
    this._pos.copy(this._out.pos);
    this._look.copy(this._out.look);
    let fov = this._out.fov;

    /* 入场过渡：从玩家原来的机位插到分镜机位。
       出场**不做位置插值**（见类注释），只把 fov 拉回默认，
       位置由下一帧的 follow.update 自己阻尼过去。 */
    if (p < BLEND_IN) {
      const k = easeInOut(p / BLEND_IN);
      this._pos.lerpVectors(this.ctx.fromPos, this._out.pos, k);
      fov = THREE.MathUtils.lerp(this.ctx.fromFov, this._out.fov, k);
      camera.position.copy(this._pos);
      _m.lookAt(this._pos, this._look, UP);
      _q.setFromRotationMatrix(_m);
      camera.quaternion.slerpQuaternions(this.ctx.fromQuat, _q, k);
    } else {
      if (p > 1 - BLEND_OUT) {
        const k = (p - (1 - BLEND_OUT)) / BLEND_OUT;
        fov = THREE.MathUtils.lerp(this._out.fov, 52, k);
      }
      camera.position.copy(this._pos);
      camera.lookAt(this._look);
      if (this._out.roll) camera.rotateZ(this._out.roll);
    }

    camera.fov = fov;
    camera.updateProjectionMatrix();

    if (this.time >= this.duration) {
      this.shot = null;
      this.ctx = null;
      this.time = 0;
      return true;
    }
    return false;
  }

  stop() {
    this.shot = null;
    this.ctx = null;
    this.time = 0;
  }

  get label() {
    if (!this.shot) return "跟随";
    return `${this.shot.name} ${(this.progress * 100) | 0}% ×${this.shot.timeScale}`;
  }
}
