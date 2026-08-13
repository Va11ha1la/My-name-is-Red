import { SCENE_BY_ID } from "./scenes/index.js";

// 临时试玩保护。关闭这一处即可恢复正常扣血和败北流程；受击演出仍由 main.js 照常播放。
export const TEMP_PLAYER_INVINCIBLE = true;

/**
 * 战役：**线性 11 关**。
 *
 * ── 这里原来是肉鸽，为什么拆掉 ──
 * 上一版是 Hades 式的房间图式：种子、洗牌袋、四选一祝福、每 5 层一座大场。
 * 那套东西本身没问题，但和这个游戏要的东西**方向相反**：
 *   · 肉鸽的乐趣来自"这一局的构筑不一样"，本作要的是"这一段演出很帅"
 *   · 随机房序意味着**任何一关都不能假设玩家已经会什么** —— 而 5 个杂鱼区
 *     的全部职责就是按顺序教技能，教学顺序被打乱等于没有教学
 *   · Boss 战要和配乐逐拍对齐（见 conductor 的计划），一首曲子配一场固定的
 *     战斗；随机遭遇下"第几拍出什么招"根本无从写起
 * 所以随机性整体退场，只保留**一处**：敌人出生点和 Boss 选招仍走种子随机
 * （见 rand），那是"同一关每次打起来不完全一样"的必要抖动，不是构筑随机。
 *
 * ── 关卡结构：5 割草 + 3 过渡 + 3 Boss ──
 * 三类各司其职，见 LEVELS 的注释。
 *
 * ── 三个过渡区里只有摩托做好了 ──
 * 设计上是「摩托 / 幽灵行者（墙跑跑酷）/ 音游 TPS」三种，各给一次不同的爽感。
 * 现在后两种只有底座没有关卡（wallrun.js 缺跑酷几何，音游缺 Conductor 和谱面），
 * 所以**三关都先跑摩托**，靠里程和路况递进（3km / 5km / 7km）。
 * 顶替关在表里用 `stand` 字段标出来 —— 临时方案不写下来就会变成永久方案。
 * 换成真玩法时改 kind/scene 两个字段，战役流程一行不用动。
 *
 * ── 这是整个工程里唯一跨场景存活的对象 ──
 * 场景本身随 buildStage 的 dispose() 一起被销毁，所以血量、进度绝对不能挂在
 * stage 上 —— 挂上去会在换关的那一帧连着房间一起消失。
 */

function mulberry32(seed) {
  return function () {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * 关卡表。**11 关，顺序即难度曲线。**
 *
 *   id       关卡标识，也是 ?level=id 的值
 *   kind     mob（杂鱼区）/ boss（Boss 战）/ ride（驾驶过渡）
 *   scene    用哪个场景（src/scenes/*.js 的 id）
 *   name     HUD 上显示的关卡名
 *   teach    这一关**教什么**。杂鱼区存在的唯一理由，写下来是为了防止
 *            以后加关时忘了它不是"再来一场杂兵"
 *   goal     HUD 上的过关条件提示
 *   boss     true = 这一关生成 Boss。**不写就是 false** ——
 *            场景的 Boss 图鉴（boss.js 的 BOSSES）八个全部保留，
 *            调试时 ?scene=xxx 单间进入仍然会刷出来，只是不进战役流程
 *   rideDistance  驾驶关的过关里程（米）。跑满就播离场演出进下一关
 *   stand    这一关**顶替的是哪一关**。三个过渡区里只有摩托做好了，
 *            另外两个（幽灵行者、音游 TPS）先由摩托顶着 —— 写下来是因为
 *            "临时方案"不记下来就会变成永久方案
 *   waves/perWave/stats  覆盖 encounter() 的默认推导，不写就按关序自动给
 *
 * ── 三个 Boss 槽位是**暂定的** ──
 * 用户明确说先不选 Boss，八个全留在场景上。这里先挂三个能立刻跑起来的，
 * 换 Boss 只需改 scene 字段一行。
 * 终局放 altar（祭主）不是随手挑的：boss.js 的 pickMove 里
 * `if (this.spec !== BOSSES.altar) return only ?? MOVES.slam` ——
 * **只有祭主烘了完整三招**（slam/sweep/charge），其余七个 GLB 里各只有一条。
 * 要给别的 Boss 当终局，得先给它补动作，否则终局战只有一个招式循环。
 */
export const LEVELS = [
  /* ── 1~2：最基础的两关。没有法术、没有空中招，就是站着打。 ── */
  {
    id: "l1", kind: "mob", scene: "arena", name: "第一章 · 圆形竞技场",
    teach: "轻击连段 J / 重击 K / 闪避 空格",
    goal: "清空杂兵",
    waves: 2, perWave: 4,
  },
  {
    id: "l2", kind: "mob", scene: "torii", name: "第二章 · 鸟居废墟",
    teach: "位移招：突进刺 I / 前冲斩 G / 侧闪 T",
    goal: "清空杂兵",
    waves: 2, perWave: 5,
  },

  /* ── 3：过渡①摩托。第一次给爽感，位置刻意早 ——
       前两关是"学"，这里必须先兑现一次"爽"，否则教学会读成枯燥。 ── */
  {
    id: "l3", kind: "ride", scene: "highway", name: "间章 · 炼狱机道",
    teach: "变形与驾驶 · 按 7 变形，W 油门，Shift 增压",
    goal: "驶完 3 公里",
    rideDistance: 3000,
  },

  /* ── 4：走廊。bridge 是 corridor 场地，绕不过去，逼玩家学防御。 ── */
  {
    id: "l4", kind: "mob", scene: "bridge", name: "第三章 · 悬空断桥",
    teach: "格挡 L / 后跃 9 —— 走廊里绕不开，只能挡",
    goal: "清空杂兵",
    waves: 2, perWave: 4,
  },

  /* ── 5：第一场 Boss。**暂定 bones（嗜骸兽）**，可换。 ── */
  {
    id: "b1", kind: "boss", scene: "bones", name: "第四章 · 巨兽骸骨战场",
    teach: "读起手、按节奏防御",
    goal: "击败 Boss",
    boss: true,
    waves: 1, perWave: 3,
  },

  /* ── 6：法术。garden 是开阔场，法术的范围伤害在这里才有意义。 ── */
  {
    id: "l5", kind: "mob", scene: "garden", name: "第五章 · 枯山水石庭",
    teach: "法术：朱雀符 , / 落雷符 . / 墨盾 /",
    goal: "清空杂兵",
    waves: 3, perWave: 5,
  },

  /* ── 7：过渡②。**设计上是幽灵行者（墙跑跑酷），现在由摩托顶替。**
       wallrun.js 的底座已经成立，缺的是跑酷关卡几何 —— 那是一整套
       新的场景装配（连续的墙面、可落脚的平台、失败重来点），不是小工程。
       在它做出来之前这一关跑摩托：里程比第一段长（玩家已经会开了），
       路况靠 highway 自己的 hazard 撑难度。
       换成真跑酷时只改 kind/scene 两个字段，流程不用动。 ── */
  {
    id: "l6", kind: "ride", scene: "highway", name: "间章 · 长夜疾驰",
    stand: "parkour",              // 顶替的是哪一关，见文件头
    teach: "长途驾驶 · 躲开路障与炮击",
    goal: "驶完 5 公里",
    rideDistance: 5000,
  },

  /* ── 8：空中招。snowfield 开阔无遮挡，空战不会撞进柱子。 ── */
  {
    id: "l7", kind: "mob", scene: "snowfield", name: "第六章 · 雪原碑林",
    teach: "空中招：跳跃 N / 空中连斩 B / 高跃下砸 M",
    goal: "清空杂兵",
    waves: 3, perWave: 6,
  },

  /* ── 9：第二场 Boss。**暂定 belfry（齿轮佝）**，可换。 ── */
  {
    id: "b2", kind: "boss", scene: "belfry", name: "第七章 · 钟楼齿轮平台",
    teach: "慢镜头演出：踩在拍点上防御",
    goal: "击败 Boss",
    boss: true,
    waves: 1, perWave: 4,
  },

  /* ── 10：过渡③。**设计上是音游 TPS，现在由摩托顶替。**
       武器切换（weaponrack）和弹道（fireShot）都在，缺的是 Conductor
       和谱面 —— 而 Conductor 正是 Boss 战也要的那块地基，做完它这一关
       才谈得上"跟拍换弹"。在那之前跑摩托：这是终局前最后一段，里程最长，
       职责是把速度感推到顶再交给终章。 ── */
  {
    id: "l8", kind: "ride", scene: "highway", name: "间章 · 终末机道",
    stand: "rhythm",
    teach: "全速冲刺 · 900 km/h 以上按 Shift 抬头",
    goal: "驶完 7 公里",
    rideDistance: 7000,
  },

  /* ── 11：终局。altar 是唯一有完整三招的 Boss，见文件头。 ── */
  {
    id: "b3", kind: "boss", scene: "altar", name: "终章 · 环形阶梯祭坛",
    teach: "全部所学",
    goal: "击败祭主",
    boss: true,
    waves: 1, perWave: 5,
  },
];

export const LEVEL_BY_ID = Object.fromEntries(LEVELS.map((l) => [l.id, l]));

/** 实际可玩的关数（pending 的不算）。HUD 的「x / y」用它，否则会显示永远到不了的分母。 */
export const PLAYABLE_COUNT = LEVELS.filter((l) => !l.pending).length;

export class Campaign {
  /**
   * @param seed  随机基数。**只影响敌人出生点和 Boss 选招**，不影响关卡顺序 ——
   *              顺序是写死的，这正是线性化的意义。
   *              每关用 seed ^ 关序重新起一条流，所以单关可复现，
   *              而且不会因为上一关打了多久而漂移（肉鸽那版会）。
   */
  constructor(seed = 0x9ed10) {
    this.seed = seed >>> 0;
    this.index = 0;
    this.reset();
  }

  reset() {
    this.maxHp = 100;
    this.hp = 100;
    this.invincible = TEMP_PLAYER_INVINCIBLE;
    /* ── power / reach / haste 保留，但**恒定** ──
     * 肉鸽版里这三个是祝福加上去的。线性版没有祝福，但这三个字段不删：
     *   1. main.js 有 8 处把它们传给 enemies.strike / castingDamage，
     *      删掉等于改 8 个调用点，换来的只是少三个字段
     *   2. 线性游戏一样需要按章节调玩家强度 —— 以后要给某一章加成，
     *      就是在 enter() 里读关卡的覆盖值，改一处
     * 现在全部是中性值，等于没有加成。 */
    this.power = 1;
    this.haste = 0;
    this.reach = 0;
    this.dead = false;
    this.cleared = false;      // 整个战役通关
    /* 驾驶关的里程（米）。**累加的是每帧真实位移**，不是 speed×time ——
       撞了障碍物掉速、被推回路肩都该反映在里程上，用速度积分会把
       "撞得七荤八素但时间过去了"也算成前进。 */
    this.rideDistance = 0;
    this.#seedLevel();
  }

  #seedLevel() {
    /* 每关一条独立的随机流。用 index 参与混淆而不是接着上一关往下取 ——
       接着取的话，这一关的敌人站位会取决于上一关涌了几波，
       等于"打得快/慢"会改变下一关的布局，调数值时无法复现。 */
    this.rand = mulberry32((this.seed ^ (0x9e3779b9 * (this.index + 1))) >>> 0);
  }

  get level() {
    return LEVELS[this.index] ?? null;
  }

  /** 当前关用哪个场景。pending 关没有场景，返回 null。 */
  get sceneId() {
    return this.level?.scene ?? null;
  }

  /** 这一关是第几关（跳过 pending 之后的计数），给 HUD 用。 */
  get displayIndex() {
    let n = 0;
    for (let i = 0; i <= this.index && i < LEVELS.length; i += 1) {
      if (!LEVELS[i].pending) n += 1;
    }
    return n;
  }

  /**
   * 进入某一关。**血量在这里回满。**
   *
   * 线性关卡不做血量损耗累积：那是肉鸽的张力来源（"带着 30 血进下一间"），
   * 而本作明确要"不要太难、主打爽"。每关满血开始，难度靠关卡本身给。
   */
  enter(index) {
    this.index = Math.max(0, Math.min(LEVELS.length - 1, index));
    this.hp = this.maxHp;
    this.dead = false;
    this.rideDistance = 0;
    this.#seedLevel();
    return this.level;
  }

  /** 驾驶关：推进里程，返回是否刚好跑满（只在跨过终点的那一帧返回 true）。 */
  addRideDistance(meters) {
    const goal = this.level?.rideDistance ?? 0;
    if (!goal || this.rideDistance >= goal) return false;
    this.rideDistance += meters;
    return this.rideDistance >= goal;
  }

  /** 驾驶关的完成度 0~1。HUD 的进度条用它。 */
  get rideProgress() {
    const goal = this.level?.rideDistance ?? 0;
    return goal ? Math.min(1, this.rideDistance / goal) : 0;
  }

  /** 按 id 跳关（?level=b1 调试入口）。找不到返回 null 且不改变状态。 */
  enterById(id) {
    const i = LEVELS.findIndex((l) => l.id === id);
    if (i < 0) return null;
    return this.enter(i);
  }

  /**
   * 过关，进入下一关。
   *
   * pending 的关（幽灵行者、音游 TPS）自动跳过并在控制台说明 ——
   * 这样关卡表已经写着最终设计，而战役今天就能从头打到尾。
   *
   * @returns 下一关；整个战役打完返回 null（并置 cleared）。
   */
  advance() {
    let next = this.index + 1;
    while (next < LEVELS.length && LEVELS[next].pending) {
      console.info(`[campaign] 跳过未实现的「${LEVELS[next].name}」（${LEVELS[next].kind}）`);
      next += 1;
    }
    if (next >= LEVELS.length) {
      this.cleared = true;
      return null;
    }
    return this.enter(next);
  }

  /**
   * 败北重来。**重来的是当前这一关，不是整个战役。**
   *
   * 这是线性化最重要的一条语义变化：肉鸽版的 restart() 换种子重开一整局，
   * 而线性关卡的失败代价只该是"这一关重打"。
   */
  retry() {
    return this.enter(this.index);
  }

  /** 从头开始整个战役（通关之后或调试用）。 */
  restart() {
    this.cleared = false;
    return this.enter(0);
  }

  hurt(amount) {
    if (this.invincible) return false;
    this.hp = Math.max(0, this.hp - amount);
    if (this.hp <= 0) this.dead = true;
    return this.dead;
  }

  /**
   * 这一关的遭遇：几波、每波几个、敌人多硬。
   *
   * 数值按**关序**推，不再按肉鸽的 depth —— 两者的区别是：depth 无上限
   * （打得越深越离谱），关序有 11 个格子，曲线是能一眼看完并手调的。
   * 关卡表里写了 waves/perWave 就用写的，那才是"这一关该是什么样"的答案；
   * 没写才按关序推。
   *
   * 速度必须夹在「玩家步行」和「玩家疾跑」之间（1.9 / 5.4 m/s）：
   * 比步行慢就能走着甩掉，追不上人；比疾跑快就永远甩不掉，只能站桩换血。
   * 夹在中间，风筝才是一个真实的选项。
   */
  encounter() {
    const level = this.level;
    if (!level || level.kind === "ride" || level.pending) return null;
    /* ── Boss 关**没有杂兵** ──
     * 上一版（肉鸽）的想法是"压力来自要躲 Boss 大招同时不能被小怪缠住"。
     * 那在肉鸽里成立，在这里不成立：Boss 战的全部职责是**演出**，
     * 而演出要求镜头锁在 Boss 身上、玩家的注意力也锁在 Boss 身上。
     * 三只甲士俑在旁边啃你，慢镜头分镜就无从谈起 —— 玩家的眼睛在别处。
     *
     * 返回 null 会让 enemies.begin 整个跳过，但 Boss 仍然生成
     * （main.js 里 Boss 的生成条件是 level.boss，不再看 plan）。 */
    if (level.kind === "boss") return null;
    // n 从 1 起算，和 HUD 的关序一致；数值曲线按它铺
    const n = this.index + 1;
    const stats = {
      hp: Math.round(26 + n * 6),
      damage: Math.round(7 + n * 1.2),
      speed: Math.min(4.2, Math.max(2.4, 2.5 + n * 0.05)),
      ...(level.stats ?? {}),
    };
    return {
      waves: level.waves ?? Math.min(3, 1 + Math.floor(n / 4)),
      perWave: level.perWave ?? Math.max(2, Math.min(10, 2 + Math.round(n * 0.5))),
      cap: level.cap ?? 10,
      /* 出哪些敌人仍然按**场地形状**给，理由和肉鸽版一样：
         26×5.5 的桥面天生是走廊（绕不后），r22 的雪原天生是开阔场。
         镇墓将（慢、硬、长射程）在走廊里最难缠，甲士俑（轻快成群）
         是开阔场的主力。这张表是免费拿到的玩法差异，没有理由丢掉。 */
      kinds: level.kinds ?? KINDS_BY_ROLE[SCENE_BY_ID[level.scene]?.role] ?? DEFAULT_KINDS,
      stats,
    };
  }

  /**
   * Boss 数值。
   *
   * 血量按「玩家要打多久」倒推，不是拍脑袋：轻击一刀约 12 伤害（hitSpecFor
   * 从 arc/shake 推出来的），一套连段约 40。
   *
   * ── 三场 Boss 的血量是**手写的**，不是公式 ──
   * 肉鸽版按 depth 给公式是因为层数无上限。三场就三个数，直接写出来
   * 反而看得见曲线：第一场要短（玩家还在学读招），终局要长（演出要铺开）。
   *
   * damage 是**倍率**不是绝对值：招式表 MOVES 里每招自带基础伤害
   * （下劈 28），这里只做整体调节。
   */
  bossStats() {
    const level = this.level;
    const slot = LEVELS.filter((l) => l.boss).findIndex((l) => l === level);
    // 第 1/2/3 场：约 14 / 20 / 28 套连段
    const hp = [560, 800, 1120][slot] ?? 800;
    const damage = [1.0, 1.1, 1.2][slot] ?? 1.0;
    return {
      hp: level?.bossHp ?? hp,
      damage: level?.bossDamage ?? damage,
      // 夹在玩家步行(1.9)和疾跑(5.4)之间，理由同 encounter：风筝要是个真选项
      speed: 2.4 + slot * 0.25,
    };
  }
}

/* 场地形状 → 出哪些敌人。原来在 ROLES 表里，那张表其余字段（cap/hp/spd/waves）
   已经被关卡表接管，只剩这一项还是"场地固有属性"而不是"关卡设计"，所以留下。 */
const DEFAULT_KINDS = ["terracotta", "guardian", "stele"];
const KINDS_BY_ROLE = {
  standard: DEFAULT_KINDS,
  cover: ["terracotta", "stele"],
  corridor: ["guardian", "stele"],
  open: ["terracotta", "stele"],
  grand: ["guardian", "stele"],
};
