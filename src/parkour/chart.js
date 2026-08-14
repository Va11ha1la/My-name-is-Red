/**
 * 跑酷谱面：**一条走廊 = 一串按距离排布的障碍**。
 *
 * ── 为什么用「距离」当时间轴，而不是「拍号」 ──
 * Boss 战的谱面（src/chart.js）以拍号为轴，因为那里玩家和 Boss 都站着不动，
 * 唯一在流动的是音乐。跑酷关反过来：玩家**匀速前进**是这个玩法的定义本身，
 * 位置就是时间。用米当轴带来三个直接的好处：
 *
 *   1. 赛道几何和判定读同一个数。墙摆在 z=120 意味着判定也在 z=120 ——
 *      不需要「拍号 → 秒 → 米」两层换算，也就没有两层换算各自漂移的机会。
 *   2. 速度可以改。想让第 3 段更快只要提速，障碍的**空间**关系不变；
 *      拍号轴下提速会把所有间距一起压扁，谱面就得重写一遍。
 *   3. 校验脚本不需要跑时钟。判「两个障碍会不会撞在一起」是纯几何题，
 *      import 这个文件直接算，不用起浏览器。
 *
 * 接音乐时这一条不用推翻：Conductor 已经能回答"第 n 拍是第几秒"，
 * 乘上速度就是米。轴仍然是米，音乐只是决定了障碍摆在哪几米。
 *
 * ── 三种障碍，对应三个已经存在的动作 ──
 * 这不是设计上的巧合，是**倒过来定的**：先看 mecha.glb 里有哪些能用的 clip，
 * 再决定关卡考什么。凭空设计一个「翻越」障碍的代价是重新动捕一条动作
 * （约 10 分钟拍摄 + 整条重定向管线），而墙跑/滑铲/跳跃三条都是现成的。
 *
 *   wall   侧墙  → 墙跑（wallrun.js 整套墙空间逻辑）
 *   low    上方横梁 → 滑铲（m_slide，位移由曲线驱动）
 *   block  地面障碍 → 跳跃（m_jump，carry 让玩家保留水平控制）
 *
 * ── 幽灵行者的真正节奏是「连招」，不是「躲」 ──
 * 单个障碍摆在那里只是个考试题。好玩的是**连续**：墙跑接滑铲接跳，
 * 三个动作在两秒内咬合。所以谱面的基本单位不是障碍而是 `phrase`（乐句），
 * 每个 phrase 声明一串障碍和它们的相对间距，展开时才落到绝对距离上。
 * 这也让「把第 3 句和第 7 句换个位置」变成改一行。
 */

/* ── 赛道尺度 ──────────────────────────────────────────────────────
 *
 * 走廊宽 9 米，不是拍的：角色体半径 0.55m，墙跑贴墙 0.28m，
 * 两侧墙跑时角色中心在 ±(4.5 − 0.28) = ±4.22m。中间留出的 8.44m
 * 足够跳跃和滑铲有横向余量，又窄到两侧墙始终在画面里 ——
 * 太宽的话玩家看不见墙，墙跑就成了盲跳。
 */
export const TRACK = Object.freeze({
  width: 9,               // 走廊内宽（米）
  /* 普通跑段在参考片里是宽阔屋顶，不是 9m 碰撞走廊的可视边界。
     玩法横向范围仍保持 9m；只把可见平台和低护缘外扩，墙跑断口处仍由
     ±4.5m 的真实墙面收窄。这样空间会按“开放平台 → 局部墙缝 → 开放平台”
     呼吸，而不是从头到尾两堵墙夹着跑。 */
  visualWidth: 13.5,
  wallHeight: 7.2,        // 侧墙高。要高过墙跑抬升（1.35m）非常多，才有压迫感
  wallThickness: 0.9,
  /** 玩家中心贴住左/右墙时的 x。= ±(width/2 − standoff) */
  wallX: Object.freeze([-4.22, 4.22]),

  /* ── 可墙跑段的朱红贴面 ──
   *
   * 一段**贴墙的薄片**（面板凸出墙面 0.06m），玩家就贴在它的墙面上跑。
   *
   * 第一版是 0.5m 厚的凸出块，实拍（像素校验）发现：从走廊正面看过去，
   * 玩家真正要跑的那个长面（16m × 4.6m）和视线平行，完全看不到 ——
   * 眼前只有 0.5m 厚的端面，占画面 1%，高速下读不出"这里是墙跑区"。
   * 幽灵行者里能看清，是因为红色画在**墙本身**的长面上。
   *
   * 所以改成薄片贴面：红色直接画在墙上，从正面看就是墙上的一段红。
   * 玩家跑的那一面由 phantom 碰撞体给（见 track.js 里 colliders 的说明），
   * 位置 = 墙面内表面 + 墙跑 standoff —— 脚正好踩在红面上。
   */
  panelThickness: 0.06,

  /* ── 坑相对墙段两端的内缩（米）──
   *
   * 坑**比墙段短一点**，两头各留 0.25m 的地板。这是一次真实 bug 的产物：
   *
   * 第一版反过来，坑比墙段**长** 0.6m（想着"让边缘和红墙起点对齐"）。
   * 于是玩家在 z=139.77 就上了墙，而墙段的碰撞体只覆盖 140~156 ——
   * WallRunner 的 #pastEnd 判「跑过了这一面的尽头」当场成立，
   * 墙跑在第一帧就结束，人直接掉进坑里。**每一段墙都掉一次。**
   *
   * 正确的关系是：上墙点必须落在墙段的 z 范围**之内**，而坑要比上墙点
   * 再晚一点开始。所以 fireLead 取 0（跨过 o.start 就贴墙），
   * 坑再往里缩 pitInset：
   *
   *     o.start ≤ 上墙点 < 坑起点 = o.start + pitInset
   *
   * 这条由 verify-parkour.mjs 直接断言 —— 数分散在两个文件里，
   * 靠人记住它们的关系是迟早要出事的（已经出过一次了）。
   *
   * 内缩不会让墙跑变成可选：坑仍有 15.5m，而一次跳跃只有 12m 行程且
   * 中段才够高，贴地跑过去是不可能的（反证判据验的正是这一条）。
   */
  pitInset: 0.25,
});

/* ── 障碍规格 ──────────────────────────────────────────────────────
 *
 * `clearance` 是**这个障碍要求玩家做什么**的物理表达，判定直接读它，
 * 不读障碍类型。这样加第四种障碍时判定不用改：
 *
 *   low.clearance   = 0.95m —— 横梁底面高度。角色站立 1.8m 过不去，
 *                     滑铲时的碰撞高度（0.7m）能过
 *   block.clearance = 1.05m —— 障碍顶面高度。跳跃峰值 1.6m 能过
 *
 * 两个数都**故意留了余量**（滑铲 0.25m、跳跃 0.55m）。零余量的判定
 * 会让玩家在"明明按对了"的情况下失败，那是最坏的一种难度。
 *
 * ── 低梁和路障都横跨整条走廊，没有"绕过去"这个选项 ──
 * 第一版给了三条车道，想着"跳过去或者从旁边绕都行"。那是错的：
 * 这一关是 3D 版音游（用户原话），而音游的每个音符**只有一个正确答案**。
 * 留下横向绕行的余地，滑铲和跳跃就双双退化成可选项 —— 玩家会发现
 * 一直贴着边跑最省事，两个动作一次都不用按，整关只剩墙跑。
 * 横向自由度留给墙跑（左右两面墙本来就是两个不同的答案），
 * 上下自由度留给这两个：**每个障碍只对应一个键**。
 */
export const OBSTACLE = Object.freeze({
  wall: Object.freeze({
    kind: "wall",
    action: "wallrun",
    /** 一段侧墙的默认长度（米）。墙跑速度 15.8m/s 下约 1 秒。 */
    length: 16,
    label: "侧墙",
  }),
  low: Object.freeze({
    kind: "low",
    action: "slide",
    clearance: 0.95,      // 横梁底面离地高度
    depth: 1.6,           // 沿赛道方向的厚度
    label: "低梁",
  }),
  block: Object.freeze({
    kind: "block",
    action: "jump",
    clearance: 1.05,      // 障碍顶面高度
    depth: 1.4,
    label: "路障",
  }),
  swing: Object.freeze({
    kind: "swing",
    action: "jump",
    /* 抓链到脱手的前进距离。14m/s 下约 1.1 秒，足够读清完整摆幅，
       又不会把高速段拖成悬停。 */
    length: 15.4,
    label: "荡链断口",
  }),
});

/**
 * 一个乐句：一串障碍 + 它们相对句首的距离。
 *
 * `gap` 是**上一个障碍结束到这一个开始**的净距离（米），不是中心距 ——
 * 中心距会随障碍长度变化，写谱面的人得心算减法。净距离直接对应
 * "玩家有多少米可以喘气"，那才是设计时真正在想的量。
 */
function phrase(name, items) {
  return { name, items };
}

/* ── 乐句库 ────────────────────────────────────────────────────────
 *
 * 命名按**玩家要按什么**，不按障碍长什么样。看谱面时读到 `slideJump`
 * 立刻知道这一句考什么；读 `beamThenBlock` 还得先想一遍。
 */
const PHRASES = {
  /* 单发。每种障碍第一次出现时用，让玩家看清楚它长什么样。 */
  wallLeft: phrase("单墙·左", [{ type: "wall", side: -1, gap: 0 }]),
  wallRight: phrase("单墙·右", [{ type: "wall", side: 1, gap: 0 }]),
  /* 相机朝 +Z 时世界 +X 投到屏幕左侧，因此这里显式写屏幕语义，
     不复用历史命名相反的 wallLeft/wallRight。 */
  referenceWallScreenLeft: phrase("参考片·屏幕左墙", [
    { type: "wall", side: 1, gap: 0, exitStyle: "dismount" },
  ]),
  referenceWallScreenRight: phrase("参考片·屏幕右墙", [
    { type: "wall", side: -1, gap: 0, exitStyle: "dismount" },
  ]),
  slide: phrase("单滑铲", [{ type: "low", gap: 0 }]),
  jump: phrase("单跳", [{ type: "block", gap: 0 }]),
  /* 参考首段不是跨一只薄箱，而是攀上一块约半秒可站立的宽平台。
     6.3m ÷ 14m/s ≈ 0.45s，正好覆盖接触、上台和从后沿落下的完整镜头。 */
  referenceClimb: phrase("参考片·攀越宽台", [
    { type: "block", gap: 0, length: 6.3 },
  ]),
  swing: phrase("抓链摆荡", [{ type: "swing", gap: 0 }]),

  /* 双发同类。间距故意给足（14m ≈ 1.2 秒），是"再来一次"不是"连招"。 */
  slideSlide: phrase("双滑铲", [
    { type: "low", gap: 0 },
    { type: "low", gap: 14 },
  ]),
  jumpJump: phrase("双跳", [
    { type: "block", gap: 0 },
    { type: "block", gap: 14 },
  ]),

  /* ── 连招 ──
   * 8~10m 的净距离 ≈ 0.7~0.9 秒。刚好够一个动作收招接下一个起手，
   * 快到有连打的爽感，慢到不会让人觉得"这根本反应不过来"。 */
  slideJump: phrase("滑铲→跳", [
    { type: "low", gap: 0 },
    { type: "block", gap: 9 },
  ]),
  jumpSlide: phrase("跳→滑铲", [
    { type: "block", gap: 0 },
    { type: "low", gap: 9 },
  ]),
  /* 墙跑落地紧接滑铲。gap 从**墙的末端**算起 —— 墙跑结束时角色还在
     侧墙一侧，需要一点距离归位，所以给 10m 而不是 8m。 */
  wallSlide: phrase("墙跑→滑铲", [
    { type: "wall", side: -1, gap: 0 },
    { type: "low", gap: 10 },
  ]),
  wallJump: phrase("墙跑→跳", [
    { type: "wall", side: 1, gap: 0 },
    { type: "block", gap: 10 },
  ]),

  /* ── 左右交替墙跑 ──
   * 两面墙错开摆。**墙-墙净距必须 ≥ 离墙落地距离**（dropTime×speed ≈ 10.6m
   * 在 14m/s 下）：6m 版玩家还在横翻滞空就撞上下一面墙的判定，读起来是
   * "根本没落地"（用户实测反馈）。13m 让玩家完整落地、跑一两步再上墙。 */
  zigzag: phrase("交替墙跑", [
    { type: "wall", side: -1, gap: 0, length: 13 },
    { type: "wall", side: 1, gap: 13, length: 13 },
  ]),
  zigzagLong: phrase("交替墙跑·三段", [
    { type: "wall", side: -1, gap: 0, length: 12 },
    { type: "wall", side: 1, gap: 13, length: 12 },
    { type: "wall", side: -1, gap: 13, length: 12 },
  ]),
  referenceTransferLong: phrase("参考片·三段墙转移", [
    /* 按七面墙单独编号：第 3→4 面墙触发点相距 35m，墙体间净空 23m；
       第 4→5 面墙仍保留 35m 触发间距，避免连续换墙挤成一团。 */
    { type: "wall", side: 1, gap: 0, length: 12, exitStyle: "flip" },
    { type: "wall", side: 1, gap: 23, length: 12, exitStyle: "flip" },
    { type: "wall", side: -1, gap: 23, length: 12, exitStyle: "flip" },
  ]),
  /* 荡链变体把链子放进同一段 23m 左右墙转移空档，不再额外拉长关卡。 */
  referenceTransferLongSwing: phrase("参考片·三段墙转移（荡链）", [
    { type: "wall", side: 1, gap: 0, length: 12, exitStyle: "flip" },
    { type: "wall", side: 1, gap: 23, length: 12, exitStyle: "flip" },
    { type: "swing", gap: 4 },
    { type: "wall", side: -1, gap: 3.6, length: 12, exitStyle: "flip" },
  ]),
  referenceTransferFinal: phrase("参考片·末段双墙", [
    /* 按七面墙单独编号：第 6→7 面墙保留 12m 净空（19m 触发间距），
       第二面末墙仍在 18.8s 切入并一直跑到参考片结束。 */
    { type: "wall", side: -1, gap: 0, length: 7, exitStyle: "flip", cameraStyle: "heroSide" },
    { type: "wall", side: 1, gap: 12, length: 12.5 },
  ]),

  /* ── 三连 ──
   * 高潮段用。三个不同动作连着来，是这个玩法能给出的最高强度。 */
  triple: phrase("墙跑→滑铲→跳", [
    { type: "wall", side: -1, gap: 0, length: 13 },
    { type: "low", gap: 10 },
    { type: "block", gap: 9 },
  ]),
  tripleAlt: phrase("跳→墙跑→滑铲", [
    { type: "block", gap: 0 },
    { type: "wall", side: 1, gap: 9, length: 13 },
    { type: "low", gap: 10 },
  ]),
};

/**
 * 关卡谱面：乐句序列 + 每句之间的休止。
 *
 * `rest` 是句与句之间的净距离（米）。**必须显式写**，理由和 Boss 谱面
 * 的 pause 一样：没有留白的关卡不是难，是没得玩。这里的留白还多一层
 * 意义 —— 跑酷关的爽感有一半来自"高速通过空旷走廊"本身，全程塞满障碍
 * 反而把那段爽感挤掉了。
 *
 * 三段式结构和 Boss 谱面对齐（教学 → 推进 → 高潮），但**递进的是密度
 * 不是速度**：速度由 runner 恒定给，因为跑酷关的速度是这个玩法的
 * 承诺，中途变速会让玩家已经建立的距离感失效。
 */
export const PARKOUR_CHART = {
  id: "ghostwalker",
  name: "间章 · 幽灵行者",
  /**
   * 前进速度（m/s）。**恒定**，见上。
   *
   * 14 是从三个约束夹出来的：
   *   · 要明显快过地面疾跑（5.4），否则这一关和普通场景没有区别
   *   · 墙跑速度 15.8 不能比它慢（慢了会读成"贴墙时卡了一下"）
   *   · 障碍反应时间 = 最紧的间距 6m ÷ 14 = 0.43 秒，
   *     略长于人的视觉反应（0.2~0.3 秒）—— 紧张但做得到
   */
  speed: 14,
  /** 起跑前的空走廊（米）。让玩家先看清楚自己在哪、镜头稳下来再开始考试。 */
  /* 10fps 并排帧显示首个宽墙的动作窗口是约 0.8–1.7s；旧版 22.2m 把
     中心放在 1.59s，整段晚约 0.34s。把首障中心前移到 1.25s，并把同样
     4.7m 补进其后的休止，因此第一段墙跑及全部后续时间点不漂。 */
  runIn: 14.0,
  /** 参考片在第二面末墙仍保持腾空墙跑直至切镜，终点不再强加落地空跑。 */
  runOut: 0,

  sequence: [
    /* ── 教学段：每种障碍单独出现两次，中间留足 ──
     * 顺序是**跳 → 滑铲 → 墙跑**，按"玩家已经会的程度"排：
     * 跳跃是所有动作游戏的通用语，滑铲要教一次，墙跑是这一关的新东西。 */
  { phrase: "referenceClimb", rest: 18.9, motion: "climb" },
  { phrase: "referenceWallScreenLeft", rest: 20.8 },
    { phrase: "referenceWallScreenRight", rest: 16.9 },
    { phrase: "jump", rest: 8.7 },
    /* 第 7 段右墙后至少留出完整离墙恢复距离，再进入可见低梁。 */
    { phrase: "referenceTransferLong", rest: 10.6 },
    /* 这里仍使用贴身膝滑/爆发动作；但强制滑铲不能只有不可读的地面提示，
       track 会同时画出明确低梁，避免玩家在空地上无缘无故 Miss。 */
    /* 低梁随右墙后移 6m；从这段空跑扣回 6m，之后翻台与末段双墙不漂。 */
    { phrase: "slide", rest: 8.0, motion: "dash" },

    /* ── 推进段：开始组合，休止收到 20m 上下 ── */
    /* 收紧第 6→7 面墙时只后移第一面末墙，第二面末墙和终点不漂移。 */
    { phrase: "jump", rest: 21.9 },
    { phrase: "referenceTransferFinal", rest: 0 },

    /* 参考片在最后一面墙上切镜；终点保持墙跑姿态，不额外补落地空跑。 */
  ],
};

/* 锁链交互保留为独立变体，不再占用参考片 13.7~14.8 秒的贴地爆发段。
 * 默认 ghostwalker 谱面只负责逐段还原视频；加 ?swing=1 可进入同长度的
 * 荡链变体，用于继续验证用户点名的抓链玩法，而不污染参考盲测。 */
export const PARKOUR_SWING_CHART = {
  ...PARKOUR_CHART,
  id: "ghostwalker-swing",
  name: "间章 · 幽灵行者（荡链变体）",
  sequence: PARKOUR_CHART.sequence.flatMap((step) => {
    /* 35m 左右墙触发间距内部正好容纳 15.4m 荡链，变体与默认路线等长。 */
    if (step.phrase === "referenceTransferLong") {
      return [{ ...step, phrase: "referenceTransferLongSwing" }];
    }
    return [{ ...step }];
  }),
};

/**
 * 把一串乐句 items 落到绝对距离上并压入清单。
 *
 * buildCourse 与无尽生成器共用这一份展开逻辑 —— 障碍字段的形状**只能有
 * 一个实现**（这条管线上最贵的坑全是"同一个事实两处实现然后各自漂移"）。
 *
 * 每条障碍：
 *   start / end   沿赛道方向的起止（米，z 轴）
 *   type          wall / low / block
 *   side          wall 专用：−1 左墙，+1 右墙。low / block 恒为 0（横跨全宽）
 *   x             横向中心（米）。几何和判定都读它
 *   action        玩家该按什么（判定读这个，不读 type）
 *   clearance     低梁底面 / 路障顶面的高度（米）
 *   phrase        属于哪个乐句（调试和 HUD 用）
 *
 * @returns 展开后的末端距离（下一个乐句的句首游标）
 */
function pushItems(items, phraseName, cursor, out, motion = null) {
  /* 句内游标。第一件的 gap 是 0（句首），之后每件的 gap 从**上一件的
     末端**算起 —— 见 phrase() 的说明。 */
  let head = cursor;
  for (const item of items) {
    const spec = OBSTACLE[item.type];
    if (!spec) {
      console.warn(`[parkour] 未知障碍类型：${item.type}`);
      continue;
    }
    const start = head + (item.gap ?? 0);
    const length = item.length ?? spec.length ?? spec.depth;
    const end = start + length;

    out.push({
      type: spec.kind,
      action: spec.action,
      phrase: phraseName,
      start,
      end,
      length,
      /* 沿赛道方向的厚度。低梁和路障用（几何画多厚、判定的纵深范围），
         墙用 length。**必须在展开时带上** —— track.js 的几何直接读它，
         漏了就是 BoxGeometry(…, undefined)，box 变成 NaN 包络，
         浏览器控制台刷一排 computeBoundingSphere NaN（实测踩过）。 */
      /* 首次攀越显式给了 6.3m 平台纵深；不能仍画成 OBSTACLE.block 的
         1.4m 薄片，否则角色刚露头就从后沿穿出。 */
      depth: item.length ?? spec.depth ?? spec.length ?? 1,
      side: item.side ?? 0,
      /* 横向位置。墙贴走廊内壁；低梁和路障横跨全宽，中心恒在 0。
         墙的 x 是**墙面中心**（内壁 + 半厚），不是玩家贴墙的位置 ——
         玩家那个位置是 TRACK.wallX，由 wallrun 的 standoff 决定。 */
      x: spec.kind === "wall"
        ? (item.side ?? -1) * (TRACK.width / 2 + TRACK.wallThickness / 2)
        : 0,
      clearance: spec.clearance ?? 0,
      label: spec.label,
      /* 同一种跳跃判定可以有不同镜头动作：首段是较长攀越，后两段是
         领膝、展臂、团身的快速跨台跳。玩法仍只要求 ↑，差别属于演出。 */
      motion: item.motion ?? motion ?? null,
      /* 单墙普通蹬离与连续换墙横翻是两种镜头语言。参考前两段不倒置，
         三连转移和末段第一墙才使用贴镜横翻。 */
      exitStyle: item.exitStyle ?? "dismount",
      /* 末段第一墙使用参考片的侧向英雄镜头：先让墙面成为整幅背景，
         再在蹬离时甩回贴身追拍。它不能污染前面的三段换墙。 */
      cameraStyle: item.cameraStyle ?? null,
    });
    head = end;
  }
  return head;
}

/**
 * 把谱面展开成一条**按绝对距离排好序**的障碍清单。
 *
 * 这是赛道几何、判定、校验脚本共同的唯一事实来源 —— 三者读同一个数组，
 * 所以"墙摆在哪"和"墙判在哪"不可能漂移。
 */
export function buildCourse(chart = PARKOUR_CHART) {
  const out = [];
  let cursor = chart.runIn ?? 0;

  for (const step of chart.sequence) {
    const p = PHRASES[step.phrase];
    if (!p) {
      console.warn(`[parkour] 谱面引用了不存在的乐句：${step.phrase}`);
      continue;
    }
    cursor = pushItems(p.items, p.name, cursor, out, step.motion ?? null)
      + (step.rest ?? 20);
  }

  out.sort((a, b) => a.start - b.start);
  return out;
}

/**
 * 每段可墙跑的墙下面那个坑。
 *
 * ── 为什么坑要挖 ──
 * 地板连着的话，玩家完全可以贴着地面直接跑过墙段，墙跑就退化成可选项 ——
 * 和车道那个问题一模一样（见 TRACK.lanes 被删掉的说明）。
 * 一个不按也能过的动作，等于这一关没有这个动作。
 *
 * ── 为什么是一个函数而不是各算各的 ──
 * 三个地方要用：几何（挖地板）、判定（判掉落）、校验（验一致）。
 * 各写一遍的话，"看着有地板但掉下去了"这种最难查的错迟早会出现。
 * 这条管线上最贵的几个坑全是同一个事实两处实现。
 */
export function pitsOf(course) {
  return course
    .filter((o) => o.type === "wall" || o.type === "swing")
    .map((o) => ({ start: o.start + TRACK.pitInset, end: o.end - TRACK.pitInset }))
    .sort((a, b) => a.start - b.start);
}

/** 赛道总长（米）：最后一个障碍的末端 + 收尾段。 */
export function courseLength(course, chart = PARKOUR_CHART) {
  const last = course.length ? course[course.length - 1].end : (chart.runIn ?? 0);
  return last + (chart.runOut ?? 0);
}

/**
 * 障碍统计。HUD 上的"总共几个障碍"和校验脚本的判据都读它。
 * 顺手把每种数一遍 —— 谱面改动后"是不是三种都还在"是一眼能看出的问题。
 */
export function courseStats(course) {
  const byType = { wall: 0, low: 0, block: 0, swing: 0 };
  for (const o of course) byType[o.type] = (byType[o.type] ?? 0) + 1;
  return { total: course.length, byType };
}

/* ═══════════════════════════════════════════════════ 无尽模式 ═══════
 *
 * ── 规则（用户确认的三条）──
 *   1. 结束 = 失误上限制：掉坑 / 漏判累计 3 次结算本局。
 *   2. 默认无尽：先完整跑完 276m 参考关卡（教学 + 还原视频，约 19.3 秒），
 *      之后无缝续上程序生成段，永不结束。
 *   3. 速度 + 密度双递进：速度 14m/s 每 500m +1、封顶 20；
 *      休止从 20m 收到 10m 下限，连招占比随里程升高。
 *
 * ── 为什么生成是**确定性**的 ──
 * 和装饰件同一条规矩：玩家 R 重开跑的是**同一条**赛道，成绩可比。
 * 选乐句用固定种子 RNG，全部约束由纯函数从 distance 推导，
 * 因此 verify 可以在无头环境里把整段生成结果断言出来。
 */

/** 无尽模式的谱面。sequence 与参考版完全相同 —— 开场 276m 逐米一致，
 *  只加 endless 标记和生成参数。 */
export const PARKOUR_ENDLESS_CHART = Object.freeze({
  ...PARKOUR_CHART,
  id: "ghostwalker-endless",
  name: "间章 · 幽灵行者 · 无尽",
  endless: true,
  runOut: 0,
});

/** 速度递进：14m/s 起步，每 500m +1，封顶 20。 */
export const ENDLESS_SPEED = Object.freeze({ base: 14, every: 500, step: 1, max: 20 });

/** 休止递进：参考赛道终点（276m）处 20m，线性收到 1800m 处 10m，之后恒定。 */
export const ENDLESS_REST = Object.freeze({ from: 276, to: 1800, start: 20, floor: 10 });

/** 跑酷血条。判定在 runner 里执行，数值在这里声明（2026-08-14 用户拍板）：
 *  · 只扣不回：good 扣 3、miss / 掉坑各扣 20 —— "good 少扣一点"；
 *    perfect 不回血（用户原话"perfect 不会回血"）
 *  · 受伤后 PARKOUR_INVINCIBLE 秒无敌 + 闪烁，期间不吃第二次伤害
 *  · HP 归零死亡重来；跑到 ENDLESS_WIN_DISTANCE 过关 */
export const PARKOUR_MAX_HP = 100;
export const PARKOUR_DMG_GOOD = 3;
export const PARKOUR_DMG_MISS = 20;
export const PARKOUR_DMG_FALL = 20;
export const PARKOUR_INVINCIBLE = 1.2;
/** 无尽模式的目标里程：跑 1.5km 过关。 */
export const ENDLESS_WIN_DISTANCE = 1500;
/** 离墙落地时长（秒）。生成器用它保证墙-墙净距 ≥ 落地距离 + 2m 余量。
 *  数值与 runner 的 PARKOUR_WALLRUN.dropTime 同源，由 verify ⑧ 断言一致。 */
export const ENDLESS_WALL_RECOVERY_SECONDS = 0.76;

/** 反应时间底线。0.25s 是 ① 谱面组同一套标准（低于它 = "看到也来不及"）。
 *  折成米随速度放大：20m/s 时 5m，仍低于 zigzag 内部的 6m 连招间距。 */
export const ENDLESS_REACT_FLOOR = Object.freeze({ meters: 3.5, seconds: 0.25 });

/** 无尽评级档：只按距离。1.5km 即满分线，与 ENDLESS_WIN_DISTANCE 同源。 */
export function endlessRank(distance) {
  if (distance >= ENDLESS_WIN_DISTANCE) return "S";
  if (distance >= ENDLESS_WIN_DISTANCE * 0.7) return "A";
  if (distance >= ENDLESS_WIN_DISTANCE * 0.4) return "B";
  return "C";
}

/** 当前里程的前进速度（m/s）。参考段（<500m）恒为 14，之后每 500m +1。 */
export function endlessSpeed(distance) {
  const steps = Math.floor(Math.max(0, distance) / ENDLESS_SPEED.every);
  return Math.min(ENDLESS_SPEED.max, ENDLESS_SPEED.base + steps * ENDLESS_SPEED.step);
}

/** 当前里程的句间休止（米）。 */
export function endlessRest(distance) {
  const t = Math.min(1, Math.max(0,
    (distance - ENDLESS_REST.from) / (ENDLESS_REST.to - ENDLESS_REST.from)));
  return ENDLESS_REST.start + (ENDLESS_REST.floor - ENDLESS_REST.start) * t;
}

/* 固定种子 RNG —— 和 track.js / rush.js 各自的 mulberry32 同一条规矩：
   生成结果必须逐次刷新一致。 */
function mulberry32(seed) {
  return function () {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* ── 乐句池分三档 ──
 * 只用非 reference 前缀的乐句：dash / climb 的镜头动作和参考时间点绑定，
 * 生成段一律用普通滑铲/翻台。swing 同理（荡链是独立变体的机制）。
 *
 * 权重表注释里的百分比是目标占比；表本身是累积抽签的权重。 */
const ENDLESS_POOLS = [
  /* 参考赛道（276m）刚结束：单发为主，让玩家在密度开始收紧前
     把三种动作再熟悉一遍。 */
  { from: 276, table: [
    ["jump", 3], ["slide", 3], ["wallLeft", 3], ["wallRight", 3],
    ["slideJump", 2], ["jumpSlide", 1], ["wallSlide", 2], ["wallJump", 1],
    ["zigzag", 2],
  ] },
  /* 推进：二连为主，交替墙跑与三连开始出现。 */
  { from: 900, table: [
    ["jump", 1], ["slide", 1],
    ["slideJump", 2], ["jumpSlide", 2], ["wallSlide", 2], ["wallJump", 2],
    ["zigzag", 4], ["zigzagLong", 3],
    ["triple", 3],
  ] },
  /* 高潮：连墙与三连占一半以上。 */
  { from: 1600, table: [
    ["zigzagLong", 4], ["triple", 4], ["tripleAlt", 3],
    ["slideJump", 2], ["jumpSlide", 1], ["wallSlide", 2], ["wallJump", 1],
    ["slideSlide", 1], ["jumpJump", 1],
    ["jump", 1],
  ] },
];

function pickEndlessPhrase(distance, rand) {
  let table = ENDLESS_POOLS[0].table;
  for (let i = ENDLESS_POOLS.length - 1; i >= 0; i -= 1) {
    if (distance >= ENDLESS_POOLS[i].from) { table = ENDLESS_POOLS[i].table; break; }
  }
  const total = table.reduce((sum, [, w]) => sum + w, 0);
  let roll = rand() * total;
  for (const [name, w] of table) {
    roll -= w;
    if (roll <= 0) return PHRASES[name];
  }
  return PHRASES[table[table.length - 1][0]];
}

/** 整句镜像翻边。乐句内部本就左右交替，首墙镜像后必为反侧 ——
 *  交界处永远不会再出现同侧墙，就不需要按 dropTime×speed 拉休止，
 *  密度递进才保得住。 */
function mirroredItems(items) {
  return items.map((item) =>
    (item.type === "wall" && item.side) ? { ...item, side: -item.side } : { ...item });
}

/**
 * 无尽生成器：从参考谱面末尾（276m）起按需续接障碍。
 *
 * 判定（runner）和几何（track）读的是**同一个在长的数组**（course getter），
 * 所以"墙摆在哪"和"墙判在哪"在生成段同样不可能漂移。
 *
 * @param seed 固定种子。R 重开跑的是同一条赛道，成绩可比。
 */
export function createEndlessGenerator(chart = PARKOUR_ENDLESS_CHART, seed = 0x66ea) {
  const rand = mulberry32(seed);
  const course = buildCourse(chart);
  let head = course.length ? course[course.length - 1].end : (chart.runIn ?? 0);
  let lastWallSide = [...course].reverse().find((o) => o.type === "wall")?.side ?? 0;

  function ensureTo(distance) {
    while (head < distance) {
      const phrase = pickEndlessPhrase(head, rand);
      let items = phrase.items;
      /* 交界墙同侧 → 整句镜像。镜像后首墙必反侧（乐句内部左右交替）。 */
      const firstWall = items.find((item) => item.type === "wall");
      if (firstWall && firstWall.side === lastWallSide) items = mirroredItems(items);

      let rest = endlessRest(head);
      const reactFloor = Math.max(
        ENDLESS_REACT_FLOOR.meters,
        ENDLESS_REACT_FLOOR.seconds * endlessSpeed(head)
      );
      if (rest < reactFloor) rest = reactFloor;

      /* ── 墙-墙净距下限 ──
       * 任何一面墙与它**前面**的墙/墙句之间的净距必须 ≥ 离墙落地距离
       * （dropTime×该墙处的速度）+ 2m。用户实测 6m 版本"人还没落地
       * 下一面墙就来了"；下限按**每面墙自己的里程**算（20m/s 时 17.2m），
       * 逐件推进时用绝对位置反解，跨 500m 速度档边界也不会少垫。 */
      const last = course[course.length - 1];
      let previousWasWall = last?.type === "wall";
      let position = head + rest;
      const padded = [];
      for (const item of items) {
        const gap = item.gap ?? 0;
        let useGap = gap;
        if (item.type === "wall" && (gap > 0 || previousWasWall)) {
          /* 下限按**这面墙自己的起点**（position + gap）的速度档算：
             起终点跨 500m 档界时，用上一面墙的尾端速度会少垫一档。 */
          const floor = ENDLESS_WALL_RECOVERY_SECONDS * endlessSpeed(position + gap) + 2;
          if (useGap < floor) useGap = floor;
        }
        position += useGap;
        padded.push(useGap === gap ? item : { ...item, gap: useGap });
        previousWasWall = item.type === "wall";
        /* 位置推进到这件结束后，再垫下一件的 gap 时读到的是下一面墙的真实速度档。 */
        if (item.type === "wall") position += (item.length ?? OBSTACLE.wall.length);
      }
      items = padded;

      head = pushItems(items, phrase.name, head + rest, course);
      const walls = items.filter((item) => item.type === "wall");
      if (walls.length) lastWallSide = walls[walls.length - 1].side;
    }
  }

  return {
    get course() { return course; },
    get head() { return head; },
    ensureTo,
  };
}
