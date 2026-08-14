import { SCENE_BY_ID } from "./scenes/index.js";

// 临时试玩保护。关闭这一处即可恢复正常扣血和败北流程；受击演出仍由 main.js 照常播放。
/**
 * 玩家无敌。**默认关**。
 *
 * ── 为什么这一行值得一段注释 ──
 * 它开着的时候，「没接住就挨打」这条链路**从来没被真正跑通过** ——
 * 单测验的是 `consumeDodge()` 的返回值，那只证明了状态机对，
 * 不证明伤害真的落到血条上。一个永远打不死的玩家没法验证战斗。
 *
 * `?god=1` 保留了这个开关：调分镜和机位时反复被打死很烦，
 * 那时开一下。但**默认必须是关的**，否则整个游戏的难度是假的。
 */
/* typeof 守卫：campaign.js 被 node 的验证脚本 import（那边没有 location），
   少了它整个模块加载就抛，而报错信息完全不指向这里。 */
export const TEMP_PLAYER_INVINCIBLE =
  typeof location !== "undefined" &&
  new URLSearchParams(location.search).get("god") === "1";

/**
 * 战役：**线性 9 个可玩关卡**。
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
 * ── 关卡结构：5 割草 + 2 过渡 + 2 Boss ──
 * 三类各司其职，见 LEVELS 的注释。
 *
 * ── 两个过渡区，各只出现一次 ──
 * 早段是炼狱机道，中段是独立的幽灵行者跑酷；原本终局前的第三段已经取消，
 * 只保留一个 pending 占位兼容旧调试链接，战役流程会自动跳过它。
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
 * 关卡表。**9 个可玩关卡 + 2 个已取消兼容占位，顺序即难度曲线。**
 *
 *   id       关卡标识，也是 ?level=id 的值
 *   kind     mob（杂鱼区）/ boss（Boss 战）/ ride（驾驶过渡）/ parkour（跑酷）
 *   scene    用哪个场景（src/scenes/*.js 的 id）
 *   name     HUD 上显示的关卡名
 *   teach    这一关**教什么**。杂鱼区存在的唯一理由，写下来是为了防止
 *            以后加关时忘了它不是"再来一场杂兵"
 *   goal     HUD 上的过关条件提示
 *   boss     true = 这一关生成 Boss。**不写就是 false** ——
 *            场景的 Boss 图鉴（boss.js 的 BOSSES）八个全部保留，
 *            调试时 ?scene=xxx 单间进入仍然会刷出来，只是不进战役流程
 *   rideDistance  驾驶关的过关里程（米）。跑满就播离场演出进下一关
 *   pending  true = 不进入可玩流程；cancelled 表示这是明确取消而非尚未完成
 *   waves/perWave/cap  控制波数、每波数量和单波上限
 *   spawnInterval       同一波敌人的生成间隔；不写默认 0.12 秒
 *
 * ── 两个 Boss 槽位是**暂定的** ──
 * 用户明确说先不选 Boss，八个全留在场景上。这里先挂两个能立刻跑起来的，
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
    teach: "平A J / 重下劈 K / 闪避 空格 · Tab 切换斜俯视",
    goal: "清空杂兵",
    /* 清场后，大红环本体启动 Schwarzschild 曲线光线黑洞。 */
    exit: {
      mode: "schwarzschild", landmark: "exit-ring", preset: "broadDisk",
      variant: "warp", action: "走入事件视界 · 下一关",
    },
    waves: 3, perWave: 8, cap: 8,
  },
  {
    id: "l2", kind: "mob", scene: "torii", name: "第二章 · 鸟居废墟",
    teach: "位移招：突进刺 I / 前冲斩 G / 侧闪 T",
    goal: "清空杂兵",
    exit: { mode: "blackhole", variant: "shiny", action: "穿过光轨 · 下一关" },
    waves: 3, perWave: 10, cap: 10,
  },

  /* ── 3：过渡①摩托。第一次给爽感，位置刻意早 ——
       前两关是"学"，这里必须先兑现一次"爽"，否则教学会读成枯燥。 ── */
  {
    id: "l3", kind: "ride", scene: "highway", name: "间章 · 炼狱机道",
    teach: "变形与驾驶 · 按 7 变形，W 油门，Shift 增压",
    goal: "驶完 10 公里",
    exit: { mode: "ride", variant: "shiny" },
    rideDistance: 10000,
  },

  /* ── 4：走廊。bridge 是 corridor 场地，绕不过去，逼玩家学防御。 ── */
  {
    id: "l4", kind: "mob", scene: "bridge", name: "第三章 · 悬空断桥",
    teach: "格挡 L / 后跃 9 —— 走廊里绕不开，只能挡",
    goal: "清空杂兵",
    exit: { mode: "fall", variant: "fire", action: "跃入炎隙 · 下一关" },
    waves: 3, perWave: 9, cap: 9,
  },

  /* ── 5：第一场 Boss。**暂定 bones（嗜骸兽）**，可换。 ── */
  {
    id: "b1", kind: "boss", scene: "bones", name: "第四章 · 巨兽骸骨战场",
    teach: "读起手、按节奏防御",
    goal: "击败 Boss",
    boss: true,
    bossDistance: 10,
    exit: { mode: "fall", variant: "cable", action: "跳入深井 · 下一关" },
    waves: 1, perWave: 3,
  },

  /* ── 6：法术。garden 是开阔场，法术的范围伤害在这里才有意义。 ── */
  {
    id: "l5", kind: "mob", scene: "garden", name: "第五章 · 枯山水石庭",
    teach: "法术：朱雀符 , / 落雷符 . / 墨盾 /",
    goal: "清空杂兵",
    exit: { mode: "blackhole", variant: "cloud", action: "踏入云眼 · 下一关" },
    waves: 4, perWave: 12, cap: 12,
  },

  /* ── 7：过渡②幽灵行者。独立页面运行，完成后带着战役状态回到 l7。 ── */
  {
    id: "l6", kind: "parkour", scene: "parkour", name: "间章 · 幽灵行者",
    teach: "跑酷：跳跃 / 滑铲 / 左右墙跑",
    goal: "穿过跑酷赛道",
  },

  /* ── 8：空中招。snowfield 开阔无遮挡，空战不会撞进柱子。 ── */
  {
    id: "l7", kind: "mob", scene: "snowfield", name: "第六章 · 雪原碑林",
    teach: "空中招：跳跃 N / 空中连斩 B / 高跃下砸 M",
    goal: "清空杂兵",
    exit: { mode: "fall", variant: "cable", action: "纵身入洞 · 下一关" },
    waves: 4, perWave: 14, cap: 14,
  },

  /* 已取消的第二场 Boss：保留 b2 兼容旧调试链接和齿轮佝专项验证，
     正常战役从雪原碑林直接进入终章。 */
  {
    /* ── 场地换成 expanse（R48 开阔场），Boss 仍是齿轮佝 ──
     * belfry 是 R14 的圆台，那是杂鱼区的尺度：两人被 autopilot 钉在
     * 直径 11m 的小圈里，占场地不到一半，冲锋和分镜都施展不开。
     * boss 字段挂在关卡上、Boss 图鉴按**场景 id** 查（bossSpecFor），
     * 所以换场地要顺带指定 bossId，否则会去找 expanse 的 Boss（没有）。 */
    id: "b2", kind: "boss", scene: "expanse", bossId: "belfry",
    name: "已取消 · 断城长台",
    pending: true,
    cancelled: true,
    teach: "慢镜头演出：踩在拍点上防御",
    goal: "击败 Boss",
    boss: true,
    bossDistance: 8.5,
    exit: { mode: "blackhole", variant: "fire", action: "穿过赤狱 · 下一关" },
    waves: 1, perWave: 4,
  },

  /* 已取消的终末机道：保留 id 兼容旧调试链接，但战役会自动跳过。 */
  {
    id: "l8", kind: "ride", scene: "highway", name: "间章 · 终末机道",
    pending: true,
    cancelled: true,
    stand: "rhythm",
    teach: "全速冲刺 · 900 km/h 以上按 Shift 抬头",
    goal: "驶完 7 公里",
    exit: { mode: "ride", variant: "shiny" },
    rideDistance: 7000,
  },

  /* ── 9：终局。altar 是唯一有完整三招的 Boss，见文件头。 ── */
  {
    id: "b3", kind: "boss", scene: "altar", name: "终章 · 环形阶梯祭坛",
    teach: "全部所学",
    goal: "击败祭主",
    boss: true,
    bossDistance: 10.5,
    exit: { mode: "blackhole", variant: "warp", action: "踏入终焉" },
    waves: 1, perWave: 5,
  },
];

export const LEVEL_BY_ID = Object.fromEntries(LEVELS.map((l) => [l.id, l]));

/** 实际可玩的关数（pending 的不算）。HUD 的「x / y」用它，否则会显示永远到不了的分母。 */
export const PLAYABLE_COUNT = LEVELS.filter((l) => !l.pending).length;

/** 主游戏 ↔ 跑酷页交接。两边必须用同一把钥匙，改一处即可。 */
export const CAMPAIGN_HANDOFF_KEY = "mecha:campaign:parkour-handoff:v1";

/** 跑酷评级换成 0~1，给终章加权用。没有 F —— 跑酷关本身就不惩罚失败。 */
const PARKOUR_RANK_WEIGHT = Object.freeze({ S: 1, A: 0.86, B: 0.68, C: 0.42 });

/** 单关踩点连击记分上限。再高也按这个封顶，避免某一关刷到离谱把总分撑爆。 */
const COMBO_CAP = 48;

/**
 * 终章加权分。三块各司其职，缺一块就按 0 算（跳关 / 交接丢了也有分，只是那一块空）。
 *
 *   朱律连击 55%  每关最高连击，封顶 48
 *   幽灵行者 25%  评级为主，完美率和最高连击垫一点
 *   炼狱机道 20%  通关剩余血量比例
 *
 * 满分 100000。显示用整数，铺满屏幕时位数稳定。
 */
export function scoreCampaign(records = {}) {
  const playable = LEVELS.filter((level) => !level.pending);
  let comboSum = 0;
  let comboRooms = 0;
  const combos = [];
  for (const level of playable) {
    if (level.kind !== "mob" && level.kind !== "boss") continue;
    comboRooms += 1;
    const combo = Math.max(0, Math.floor(records[level.id]?.combo ?? 0));
    comboSum += combo;
    combos.push({ id: level.id, name: level.name, combo });
  }
  const comboNorm = comboRooms
    ? combos.reduce((sum, row) => sum + Math.min(COMBO_CAP, row.combo), 0) / (comboRooms * COMBO_CAP)
    : 0;

  const parkourLevel = playable.find((level) => level.kind === "parkour");
  const parkour = parkourLevel ? records[parkourLevel.id] : null;
  const parkourRank = parkour?.rank ?? "—";
  let parkourNorm = 0;
  if (parkour) {
    const rankVal = PARKOUR_RANK_WEIGHT[parkour.rank] ?? 0.5;
    const total = Math.max(0, parkour.total ?? 0);
    const accuracy = total > 0 ? Math.max(0, parkour.perfect ?? 0) / total : 0;
    const chain = Math.min(1, Math.max(0, parkour.bestCombo ?? 0) / 24);
    parkourNorm = rankVal * 0.6 + accuracy * 0.25 + chain * 0.15;
  }

  const rideLevel = playable.find((level) => level.kind === "ride");
  const ride = rideLevel ? records[rideLevel.id] : null;
  const rideHp = Math.max(0, ride?.rideHp ?? 0);
  const rideMaxHp = Math.max(0, ride?.rideMaxHp ?? 0);
  const rideNorm = rideMaxHp > 0 ? Math.max(0, Math.min(1, rideHp / rideMaxHp)) : 0;

  const weighted = comboNorm * 0.55 + parkourNorm * 0.25 + rideNorm * 0.2;
  const score = Math.round(Math.max(0, Math.min(1, weighted)) * 100000);

  return {
    score,
    comboNorm,
    parkourNorm,
    rideNorm,
    comboSum,
    combos,
    parkourRank,
    parkourBest: Math.max(0, parkour?.bestCombo ?? 0),
    rideHp,
    rideMaxHp,
  };
}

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
    /* 当前版本全部技能开局可用。技能谱构造完成后会把完整 id 表登记进来；
       这张注册表跨 restart/跑酷交接保留，确保旧存档也不会重新锁招。 */
    this.availableSkills = new Set();
    this.reset();
  }

  reset() {
    // 200 滴血（2026-08-15 用户拍板）。敌人伤害没动，等于整体容错翻倍。
    this.maxHp = 200;
    this.hp = 200;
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
    /* 朱红经验。击杀凝聚成属性强化点；技能本身从开局就全部开放。 */
    this.xp = 0;
    this.xpLevel = 1;
    this.skillPoints = 0;
    this.unlocked = new Set(this.availableSkills);
    this.skillRanks = new Map();
    /* 驾驶关的里程（米）。**累加的是每帧真实位移**，不是 speed×time ——
       撞了障碍物掉速、被推回路肩都该反映在里程上，用速度积分会把
       "撞得七荤八素但时间过去了"也算成前进。 */
    this.rideDistance = 0;
    /* 每关一份过关记录。终章加权分只读这里，不读 HUD 瞬时值。 */
    this.records = {};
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
    this.cleared = false;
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

  /** State passed through the standalone parkour page. Scene objects are
   * intentionally excluded; the destination scene rebuilds them normally. */
  snapshot() {
    return {
      version: 1,
      seed: this.seed,
      maxHp: this.maxHp,
      power: this.power,
      haste: this.haste,
      reach: this.reach,
      xp: this.xp,
      xpLevel: this.xpLevel,
      skillPoints: this.skillPoints,
      unlocked: [...this.unlocked],
      skillRanks: Object.fromEntries(this.skillRanks),
      records: { ...this.records },
    };
  }

  /** Resume after a standalone interlude at a concrete campaign level. */
  restore(snapshot, levelId) {
    if (!snapshot || snapshot.version !== 1 || !levelId) return null;
    const index = LEVELS.findIndex((level) => level.id === levelId && !level.pending);
    if (index < 0) return null;
    if (Number.isFinite(snapshot.seed)) this.seed = snapshot.seed >>> 0;
    this.enter(index);
    if (Number.isFinite(snapshot.maxHp)) this.maxHp = Math.max(1, snapshot.maxHp);
    if (Number.isFinite(snapshot.power)) this.power = snapshot.power;
    if (Number.isFinite(snapshot.haste)) this.haste = snapshot.haste;
    if (Number.isFinite(snapshot.reach)) this.reach = snapshot.reach;
    if (Number.isFinite(snapshot.xp)) this.xp = Math.max(0, snapshot.xp);
    if (Number.isFinite(snapshot.xpLevel)) this.xpLevel = Math.max(1, Math.floor(snapshot.xpLevel));
    if (Number.isFinite(snapshot.skillPoints)) this.skillPoints = Math.max(0, Math.floor(snapshot.skillPoints));
    this.unlocked = new Set(Array.isArray(snapshot.unlocked) ? snapshot.unlocked : []);
    for (const id of this.availableSkills) this.unlocked.add(id);
    this.skillRanks = new Map(
      Object.entries(snapshot.skillRanks ?? {})
        .filter(([, rank]) => Number.isFinite(rank) && rank > 0)
        .map(([id, rank]) => [id, Math.max(0, Math.floor(rank))]),
    );
    this.hp = this.maxHp;
    this.dead = false;
    this.records = snapshot.records && typeof snapshot.records === "object"
      ? { ...snapshot.records }
      : {};
    return this.level;
  }

  /**
   * 记下当前关（或指定关）的过关成绩。
   * 重打同一关会覆盖；别的关的记录不动。
   */
  recordLevel(id, data = {}) {
    const level = LEVEL_BY_ID[id];
    if (!level || level.pending) return null;
    const next = { id, kind: level.kind, name: level.name, ...data };
    this.records = { ...this.records, [id]: next };
    return next;
  }

  recordCurrent(data = {}) {
    return this.level ? this.recordLevel(this.level.id, data) : null;
  }

  /** 跑酷页带回的结算。记在幽灵行者那一关上，不是记在返回后的下一关。 */
  recordParkour(summary = {}) {
    const parkour = LEVELS.find((level) => level.kind === "parkour" && !level.pending);
    if (!parkour) return null;
    return this.recordLevel(parkour.id, {
      rank: summary.rank ?? "C",
      bestCombo: Math.max(0, Math.floor(summary.bestCombo ?? 0)),
      perfect: Math.max(0, Math.floor(summary.perfect ?? 0)),
      good: Math.max(0, Math.floor(summary.good ?? 0)),
      missed: Math.max(0, Math.floor(summary.missed ?? 0)),
      total: Math.max(0, Math.floor(summary.total ?? 0)),
    });
  }

  clearance() {
    return scoreCampaign(this.records);
  }

  /**
   * 过关，进入下一关。
   *
   * pending 的关自动跳过并在控制台说明 ——
   * 这样关卡表已经写着最终设计，而战役今天就能从头打到尾。
   *
   * @param record 过关时写入的本关成绩（连击 / 赛车残血）。跑酷不走这条。
   * @returns 下一关；整个战役打完返回 null（并置 cleared）。
   */
  advance(record = null) {
    if (record) this.recordCurrent(record);
    let next = this.index + 1;
    while (next < LEVELS.length && LEVELS[next].pending) {
      const skipped = LEVELS[next];
      console.info(
        skipped.cancelled
          ? `[campaign] 跳过已取消关卡「${skipped.name}」`
          : `[campaign] 跳过未实现的「${skipped.name}」（${skipped.kind}）`,
      );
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
    const id = this.level?.id;
    if (id && this.records[id]) {
      const next = { ...this.records };
      delete next[id];
      this.records = next;
    }
    return this.enter(this.index);
  }

  /** 从头开始整个战役（通关之后或调试用）。朱红与强化等级一起清掉。 */
  restart() {
    this.cleared = false;
    this.records = {};
    this.xp = 0;
    this.xpLevel = 1;
    this.skillPoints = 0;
    this.unlocked = new Set(this.availableSkills);
    this.skillRanks = new Map();
    return this.enter(0);
  }

  /** 升到下一脉所需朱红。前几级要快，后面再拉长。 */
  xpNeed(level = this.xpLevel) {
    return Math.round(36 + (level - 1) * 22);
  }

  xpState() {
    const need = this.xpNeed();
    const prev = this.xpLevel === 1 ? 0 : this.xpNeed(this.xpLevel - 1);
    /* 累计经验，into 是本脉已经填进去的那一段。 */
    let floor = 0;
    for (let i = 1; i < this.xpLevel; i += 1) floor += this.xpNeed(i);
    const into = Math.max(0, this.xp - floor);
    return { need, into: Math.min(need, into), next: floor + need, prev };
  }

  gainXp(amount) {
    if (!(amount > 0)) return 0;
    this.xp += amount;
    let gained = 0;
    while (this.xp >= this.xpState().next) {
      this.xpLevel += 1;
      this.skillPoints += 1;
      gained += 1;
    }
    return gained;
  }

  isUnlocked(id) {
    return this.availableSkills.has(id) || this.unlocked.has(id);
  }

  /** 登记正式技能表，并立即开放。重复调用是幂等的，供旧存档恢复后补齐。 */
  registerSkills(ids = []) {
    for (const id of ids) {
      if (!id) continue;
      this.availableSkills.add(id);
      this.unlocked.add(id);
    }
    return this.availableSkills.size;
  }

  skillRank(id) {
    return Math.max(0, Math.floor(this.skillRanks.get(id) ?? 0));
  }

  skillLevel(id) {
    return 1 + this.skillRank(id);
  }

  canUpgradeSkill(id, { cost = 1, maxLevel = 5 } = {}) {
    return Boolean(
      id && this.isUnlocked(id)
      && this.skillPoints >= cost
      && this.skillLevel(id) < maxLevel
    );
  }

  upgradeSkill(id, { cost = 1, maxLevel = 5 } = {}) {
    if (!this.canUpgradeSkill(id, { cost, maxLevel })) return false;
    this.skillPoints -= cost;
    this.skillRanks.set(id, this.skillRank(id) + 1);
    return true;
  }

  /** 每级统一强化威力、冷却与判定范围；佛龛卡片展示的就是这三项。 */
  skillDamageMultiplier(id) {
    return 1 + this.skillRank(id) * 0.10;
  }

  skillCooldownMultiplier(id) {
    return Math.max(0.72, 1 - this.skillRank(id) * 0.05);
  }

  skillReachBonus(id) {
    return this.skillRank(id) * 0.12;
  }

  spendPoint(cost, id) {
    if (this.unlocked.has(id) || this.skillPoints < cost) return false;
    this.skillPoints -= cost;
    this.unlocked.add(id);
    return true;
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
    if (!level || level.kind === "ride" || level.kind === "parkour" || level.pending) return null;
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
      cap: level.cap ?? 14,
      spawnInterval: level.spawnInterval ?? 0.12,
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
   * ── 三个 Boss 配置槽位的血量是**手写的**，不是公式 ──
   * 中间槽保留给已取消的 b2 专项调试，因此终局仍沿用第三档数值。直接写出来
   * 看得见曲线：第一场要短（玩家还在学读招），终局要长（演出要铺开）。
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
