import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { Poise, poiseDamageFor } from "./poise.js";
import { WINDOW_OPEN } from "./director.js";
import { SpringHead, springCurve } from "./springhead.js";
import { loadBossWeapon, BossWeapon } from "./bossweapon.js";
import {
  applyCombatStatus, combatAttackScale, combatMoveScale,
  initCombatStatuses, statusGlow,
} from "./combat-status.js";

/**
 * 大型 Boss「祭主」。
 *
 * 资产走的是「AI 角色资产到动捕动作管线」那一套：
 *   概念图 → 去背 → Tripo 图生 3D → Tripo animate_rig 绑定 + preset 循环动作
 *   → Mivo 生真人动作视频 → 千面动捕 → BVH → retarget-bvh.mjs 重定向
 *
 * 实测骨架 41 根，**骨骼名与角色和三个敌人逐一相同** —— 所以
 * `scripts/retarget-bvh.mjs` 的骨骼 MAP 可以直接复用，不必重写映射表。
 *
 * ── 为什么 Boss 是「有腿的人形」而不是更夸张的怪物造型 ──
 * 不是美术保守，是**绑定器只能靠找四肢来推骨架**。enemy.js 那一批踩过：
 * 无腿悬浮 / 外张甲裙 / 短桩手臂全部 `模型无法绑定骨骼`，加上完整双腿后才过。
 * 而 Boss 的动作又必须走动捕（真人视频是唯一能低成本拿到「有分量的挥击」
 * 的来源），动捕产出的是人形 BVH —— 于是「人形 + 完整四肢」是这条管线的
 * 硬约束，不是风格选择。压迫感靠**体量、比例和节奏**做，不靠减肢体。
 *
 * ── 压迫感的三个来源，全部是数值不是模型 ──
 * 1. HEIGHT 3.6m：玩家 1.8m 的整两倍。越肩镜头下 Boss 会**顶出画面上沿**，
 *    这是「大」最直接的读法 —— 比任何造型细节都有效。
 * 2. 慢而重：T_WINDUP 1.05s（小怪 0.42s）。起手慢不是弱，是**看得见**，
 *    玩家有时间恐惧；配合 2.5 倍体型，一次挥击横跨整个走位区。
 * 3. 不吃小怪那套硬直：POISE_BASE 是敌人的 6 倍，轻击连段撼动不了它。
 *    见下面 poise 一节。
 *
 * ── 「不影响骨骼的重塑」怎么做 ──
 * 基础 GLB（boss.glb）**永远不动**。外观变体走两条都不碰骨架的路：
 *   a. 骨骼非均匀缩放（scaleBones）—— 放大肩/臂/胸，改的是 bone.scale，
 *      蒙皮跟着走，动画数据完全不受影响。**当前在用的就是这条**
 *   b. 程序化外挂件（attachPlates）—— 按骨骼挂子 Mesh。代码保留，但**已停用**：
 *      第一版挂了 5 个 BoxGeometry 想拔高剪影，实拍出来是几个方块浮在身上，
 *      和写实的装甲网格不是同一种造型语言，读成穿模而不是装备。
 *      将来要挂**真实建模**的配件时这条路径还在。
 * 两者都不改骨骼名、层级和 rest TRS，所以 `scripts/check-skeletons.mjs`
 * 的骨架指纹恒定，重定向出来的 clip 永远能用。这是「重塑」不破坏动作的保证。
 */

/* 世界高度（米）。运行时按实测包围盒缩放过去，不吃任何硬编码模型尺寸 ——
   重生一次资产，写死的常量就静默过期了。
   只在图鉴没写 height 时当兜底；八个 Boss 各自写了自己的。 */
const HEIGHT = 4.7;

/* ── 躯干碰撞半径 ──
 * 玩家没法贴脸站进去。**随体型一起放大** —— 图鉴里的 height 从
 * 3.3~4.1 抬到 4.4~5.3（约 +30%，为了压迫感）之后，1.35 的半径
 * 只到放大后躯干的一半，玩家会走进 Boss 的胸腔里。
 * 1.75 ≈ 1.35 × 1.3，和体型同比例。 */
const BODY_RADIUS = 1.75;

/**
 * 攻击距离。**从重定向报告的实测手轨迹推出来，不是拍脑袋给的。**
 *
 * 第一版我按「Boss 很大所以够得远」写了 ATTACK_RANGE 4.6 / reach 6.2，
 * 实拍的结果是**它在 6 米外就起手，然后挥空**，手臂还穿进了场景的拱门。
 * 因为 6.2 是凭感觉给的，而真实臂展是可以算的：
 *
 *   retarget 报告的右手轨迹包围盒（模型单位）× modelScale 3.607 =
 *     下劈  1.84 × 3.86 × 1.08 m → 水平挥幅半径 1.07m（纵向大招，横向够不远）
 *     横扫  1.51 × 1.23 × 3.03 m → 水平挥幅半径 1.69m（真正的范围招）
 *     冲锋  0.54 × 0.36 × 0.32 m → 靠 2.91m 根位移贴身，不靠臂展
 *
 * 加上躯干半径 1.35 和巨锤约 1.8m（视频里锤柄与身高的比例），
 * 真实可及距离 ≈ 1.35 + 1.07 + 1.8 ≈ 4.2m（下劈）/ 4.8m（横扫）。
 * 起手距离要比它**小**一点，否则挥出时玩家已经走出去了。
 *
 * ⚠️ **上面这段推导是按 3.6m 的体型算的。** 后来为了压迫感把八个 Boss
 * 整体放大约 30%（height 3.3~4.1 → 4.4~5.3），于是每一项都跟着长了 ——
 * 表里的 reach 现在是推导值 ×1.3（4.2→5.5、4.8→6.2、3.6→4.7）。
 * 推导本身没变，只是代入了新的体型。
 *
 * ⚠️ **那个 1.8 现在过时了，但不要回来改这些数字。**
 * 锤子当时还只在动捕视频里，1.8 是目测的柄长/身高比。现在锤子是实际资产，
 * 长度按每个 Boss 的实测握距反推（1.75~4.14m，八个都不同）。
 * 修正发生在 `#reachOf`：把 ASSUMED_HAMMER 换成真实锤长。
 * 之所以不直接改这几个常量，是因为上面这段推导（躯干 + 挥幅 + 锤长）
 * 是它们的**出处** —— 改掉数字而留着推导，下一个人就没法验算了。
 */
/* ── 体型放大之后这两个数跟着抬 ──
 * 图鉴里的 height 从 3.3~4.1 抬到 4.4~5.3（约 +30%，为了压迫感）。
 * 上面那段推导（躯干 1.35 + 挥幅 1.07 + 锤 1.8 ≈ 4.2）里的每一项
 * 都是**按体型等比缩放的** —— 手臂长了、锤子长了、躯干宽了，
 * 所以可及距离必然跟着长。
 *
 * 不抬的话会出现和第一版**相反**的毛病：Boss 站在 3.8 米外起手，
 * 而它放大后的锤子在 3 米处就已经扫过玩家头顶了 —— 判定比视觉短，
 * 表现是「明明打到了却没伤害」，比「挥空」更让人恼火。
 *
 * ×1.3 和体型同比例。真实锤长仍由 #reachOf 按实测握距反推，
 * 那一层不受这里影响。 */
const ATTACK_RANGE = 4.9;     // 进入这个距离起手（3.8 × 1.3）
const STRIKE_RANGE = 6.8;     // 挥出时的判定上限，略大于起手距离（玩家会往前贴）

/**
 * 上面那些 reach 里假设的锤长（米）。
 *
 * 写这个常量出来，是因为**它已经不是真的了**。定 reach 的时候锤子还
 * 只存在于动捕视频里，1.8 是从视频里目测的柄长/身高比例推的。
 * 现在锤子是实际资产，长度由每个 Boss 的实测握距反推（祭主 4.05m）。
 * #reachOf 用它把假设值换成真值 —— 而不是回头去改那三条 reach，
 * 因为那些数字的推导过程（躯干半径 + 挥幅 + 锤长）记在注释里，
 * 直接改掉数字会让推导和结果对不上，下一个人没法验算。
 */
const ASSUMED_HAMMER = 1.8;

/* 节奏。每一个都比 enemy.js 的对应值慢一档 —— 这是「重」的来源。
   起手 1.05s 是刻意的：玩家必须**看得见**它要打了，才谈得上闪避的快感。
   看不见的快攻只是随机挨打。 */
/**
 * 游走时长（秒）。收完招之后绕多久再出下一招。
 *
 * ── 为什么必须有这一段 ──
 * 没有它的话，Boss 一旦突进到攻击距离就会连续出手，一个攻击循环 2.74s 里
 * 只有挥出的 0.34s 在位移（**12%**），会读成站桩连打。游走段负责在两次
 * 跨场突进之间重开距离，也给玩家留下持续跑射的呼吸。
 *
 * 0.9~2.1 秒：短于 0.9 读不出"在找角度"（像抽了一下），
 * 长于 2.1 玩家会等得不耐烦 —— 那时它就成了站桩的另一种形式。
 * 随机是必要的：固定节奏几轮之后玩家会开始数拍子而不是读动作。
 */
const STALK_MIN = 0.9;
const STALK_MAX = 2.1;

const T_SPAWN = 1.6;          // 入场演出，比小怪的 0.55 长得多
const T_WINDUP = 1.05;
const T_STRIKE = 0.34;
const T_RECOVER = 1.15;       // 收招长 = 玩家的输出窗口，Boss 战的呼吸在这里
const T_STAGGER = 0.45;
const T_DIE = 2.2;

/**
 * 韧性基数。敌人是 34，这里给 6 倍。
 *
 * 理由是**手感而不是数值平衡**：Boss 如果和小怪一样被轻击连段锁死，
 * 它再大也只是个大号沙包，压迫感当场归零。给到 6 倍之后，轻刀只能削韧性，
 * 要打断它必须用重击或完整连段换 —— 「什么时候该贪刀」重新变成一个决策。
 */
const POISE_BASE = 34 * 6;

const FLASH = 0xf2efe9;       // 受击闪白

/* ── 起手预兆 ──
 * **比敌人的 0xd42a18 暗得多，是刻意的。** 敌人 1.85m，整只泛红是干净信号；
 * Boss 4.1m、占掉半个屏幕，同样的强度会把整个画面染红，
 * 白瓷 / 墨黑 / 朱红的三色分区全糊成一片（实拍验证过）。
 * 压到三分之一亮度后，在 npr.js 的三色量化下红色仍然是被保留的那一支，
 * 远远就能看见它要出手，而装甲的黑白分区还在。 */
const WINDUP_DIM = new THREE.Color(0x5a1409);

/* ── Boss 整体提亮 ──
 * 和 enemy.js 是同一套理由和同一组数值（那边的注释写得更全）：
 * Tripo 贴图偏暗 + npr.js 五级亮度量化 → 结构细节被压进同一个最暗色阶，
 * 只剩一团黑剪影。
 *
 * ⚠️ **第一版 Boss 漏了 ALBEDO_GAIN**，只设了底光 —— 这就是它比三个杂兵
 * 更黑的直接原因：同样在暗场里，敌人的贴图被乘亮了，Boss 的没有。
 * 两条必须成对出现，少一条就会出现「有的怪看得清、有的看不清」。 */
/**
 * 贴图提亮的**默认**倍率。每个 Boss 可以在图鉴里用 `gain` 覆盖它。
 *
 * ── 为什么不能一个常量走天下 ──
 * 八个 Boss 的 albedo 平均亮度实测差了一个数量级：
 *   arena 67 / torii 36 / bones 37 / garden 29 / belfry 28 / bridge 6
 * 统一乘 2.5 的结果是 arena（那身裸露的肉色躯干，亮度 67、红偏 17.2）
 * 被推到 R≈200，npr.js 的三色量化直接把它整只归进朱红档 ——
 * 实拍出来是**一个纯红色的 Boss**，装甲分区全丢。
 * 而 bridge（亮度 6）乘 2.5 之后仍然是一团黑。
 *
 * 所以 gain 按「乘完之后落在同一档」反推：目标亮度 ~95，
 * gain = clamp(95 / 实测亮度, 1.0, 3.2)。
 * 上限 3.2 是防止极暗贴图被放大到噪点全部炸出来。
 */
const ALBEDO_GAIN = 2.5;
const AMBIENT_LIFT = new THREE.Color(0x4a453e);
/** 身体底光。setGlow 用它当「没有特效时」的基线 */
const BODY_LIFT = AMBIENT_LIFT;

/**
 * 招式表。
 *
 * clip 名对应重定向进 GLB 的动作名（tools/mocap/boss/ 那三段动捕）。
 * 缺 clip 时退回 idle —— 动作没接完也能跑通战斗逻辑，不至于整个 Boss 打不开。
 *
 *   reach/half  命中判定。**reach 来自实测手轨迹**（见 ATTACK_RANGE 的注释），
 *               不是凭「Boss 大所以够得远」给的。half 是水平半角。
 *   damage      玩家满血 100，所以下劈 28 意味着「四下必死」
 *   windup      覆盖默认起手时长，慢招更慢
 *
 * 三招的形状刻意分开，让「站哪」变成一个决策：
 *   slam   窄而近（half 60°）—— 站侧面能躲，正面硬吃
 *   sweep  宽而远（half 130°）—— 半圆扫，只能后撤或跳，站侧面没用
 *   charge 窄但带 2.9m 推进 —— 距离拉不开，逼玩家横向绕
 */
export const MOVES = {
  // 下劈：1.35 躯干 + 1.07 挥幅 + 1.8 锤 ≈ 4.2
  slam: { clip: "b_slam", reach: 5.5, half: Math.PI / 3, damage: 28, windup: 1.05, shake: 1.0 },
  // 横扫：1.35 + 1.69 + 1.8 ≈ 4.8，扫幅 3.03m 所以半角给到 130°
  sweep: { clip: "b_sweep", reach: 6.2, half: Math.PI * 0.72, damage: 22, windup: 0.85, shake: 0.8 },
  /**
   * ── 冲锋。**位移不走动捕曲线，走程序化冲刺** ──
   *
   * 原来这一招查的是 b_charge 的根位移曲线，实测把数字打出来之后
   * 才发现它根本不是一次冲锋：
   *
   *   b_charge 曲线：2.83 秒里前进 0.562 模型单位 × 3.6 = **2.0 米**
   *   峰值速度 0.29 模型单位/s × 3.6 = **1.04 m/s**
   *
   * 也就是说所谓的「冲锋」比它自己走路（speed 2.2 m/s）还慢一半，
   * 而且是匀速蹭过去的 —— 那段动捕拍的是「演员往前走几步抡一下」，
   * 从来就不是扑击。把它开放给所有 Boss（上一轮做的事）因此毫无效果：
   * 用户说的「甚至不会突进」不是没触发，是**触发了也看不出来**。
   *
   * 动捕拿不到扑击（真人扑不出 4 米高怪物的加速度），所以这一招的位移
   * 由 `dash` 程序化生成，动画照播 b_charge / 自己的普攻。
   * 这和 springhead.js 是同一条思路：**动捕给不了的东西就别等它**。
   *
   *   gap      冲到距离玩家多远处停下。3.2m ≈ 攻击距离，收招后正好能接下一招
   *   min/max  单次冲刺的位移区间。太短读不出冲刺，太长会飞出场地
   *   speed    巡航速度 m/s。玩家跑速 2.65，这里给 5 倍多一点 ——
   *            再快就读成瞬移（画面上少了「它正在逼近」的那一段）
   *   sweep    true = 整段冲刺**每帧判定**，不是挥出那一刻判一次。
   *            见 strike 分支：不这样的话远距离冲锋永远打不中
   */
  charge: {
    clip: "b_charge", reach: 4.7, half: Math.PI / 2.6, damage: 24,
    windup: 0.7, shake: 0.9,
    dash: { gap: 3.2, min: 4.5, max: 17, speed: 14.5, sweep: true },
  },

  /**
   * ── 弹簧咬击（齿轮佝专属）──
   *
   * 借 b_sweep 的躯干动作（那是它唯一烘了的攻击 clip），但真正的攻击
   * 由**弹簧头**完成：脖子压缩蓄力，然后把面具弹射出去咬。
   *
   * 三个数都和别的招不一样，各有理由：
   *   reach 5.6   比横扫(4.8)还远 —— 弹簧全伸时头探出约 3.3 米，
   *               这是它够得最远的一招。远也是它的**弱点**：
   *               弹出的一瞬间脖子完全拉直，那是玩家的输出窗口
   *   half 0.42   极窄（24°）—— 弹射是一条直线，不是扇形。
   *               站侧面就完全安全，这让"往哪躲"有了明确答案
   *   windup 1.25 最长的起手。压缩要看得见 —— 弹簧缩紧的整个过程
   *               就是预警本身（用户要的"敌人招式预警的感觉"）
   */
  bite: {
    clip: "b_sweep", reach: 7.3, half: 0.42, damage: 26, windup: 1.25, shake: 0.95,
    spring: true,
  },
};

const MOVE_KEYS = Object.keys(MOVES);

/* 把键写回招式对象自己身上。
   下游（director.js 按招式挑分镜）拿到的是招式**对象**，要判断"这是哪一招"
   只能靠它。写回来而不是让下游维护一张反查表 —— 那会变成第二份清单，
   加一招忘一处就不一致（这条管线上翻过好几次车）。 */
for (const key of MOVE_KEYS) MOVES[key].key = key;

/** clip 名 → 招式键。图鉴里的 `attack` 写的是 clip 名，查招式参数要用它反推。 */
const MOVE_BY_CLIP = Object.fromEntries(MOVE_KEYS.map((k) => [MOVES[k].clip, k]));

/* ------------------------------------------------------------- 资产模板 */

/* 模板缓存：场景 id → Promise<模板>。
   **必须是 Map** —— 8 个场景各一个 Boss，共用一个变量会让第二间
   拿到第一间的模型（而且不报错，只是长得不对）。 */
const templates = new Map();
let loader = null;

/**
 * 模型的朝向修正：把它的 forward 轴旋到世界 +Z。
 *
 * **必须实测，不能照抄。** 角色、三个敌人和 Boss 是五次独立的图生 3D +
 * 自动绑定，forward 轴没有任何理由一致 —— 敌人那批实测是
 * −93.2° / −99.4° / −99.2°，三个各不相同。Boss 实测 −90.5°。
 * 照抄常量正是「斜着走、右边朝前」这个 bug 的由来。
 *
 * 判据用解剖学基准，不依赖任何轴约定：**脚趾必在脚的前方**。
 * 和 scripts/diagnose-rig.mjs 同一套推导，那边给人看、这边给代码用。
 */
function forwardYawOffset(root) {
  const bones = new Map();
  root.traverse((o) => {
    if (o.isBone) bones.set(o.name, o);
  });
  const foot = bones.get("L_Foot");
  const toe = bones.get("L_ToeBase");
  if (!foot || !toe) {
    console.warn("[boss] 找不到 L_Foot / L_ToeBase，朝向不做修正");
    return 0;
  }
  root.updateWorldMatrix(true, true);
  const a = foot.getWorldPosition(new THREE.Vector3());
  const b = toe.getWorldPosition(new THREE.Vector3());
  const forward = b.sub(a);
  // 只看水平分量：脚趾比脚踝低，竖直分量是噪声
  return -Math.atan2(forward.x, forward.z);
}

/**
 * 招式的根位移曲线（retarget-bvh.mjs 烘出的 boss-root-motion.json）。
 *
 * ── 为什么必须有它 ──
 * 重定向把根位移**从 clip 里剥出来**存进 JSON，clip 本身是原地播的。
 * 不消费这条曲线，冲锋就是「原地踏步 2.8 秒」——动画里腿在大步推进、
 * 人却不动，正是管线文档里说的「脚在地上打滑」的镜像版本。
 *
 * ── Boss 的消费方式比玩家简单得多 ──
 * 玩家那套（main.js 的 stepRootMotion）要处理去趋势、峰值门槛、
 * 以及「位移期间压不压制移动输入」—— 因为玩家有输入要协调。
 * Boss 没有输入，招式一旦起手就是承诺，直接按曲线推进即可。
 *
 * ⚠️ 曲线存的是**模型单位**，用到世界里必须 × modelScale。
 * 漏掉这一步位移只有动画步幅的 1/3.6，脚会打滑 —— 管线文档把这条
 * 列为「动作看起来很丑」最常见的真因。
 */
let rootMotion = {};
fetch("/models/boss-root-motion.json")
  .then((r) => (r.ok ? r.json() : {}))
  .then((data) => { rootMotion = data ?? {}; })
  .catch(() => { rootMotion = {}; });

/**
 * 按场景 id 加载 Boss 模板。
 *
 * 模板缓存是 **Map**（原来是单个变量）—— 8 个场景各一个 Boss，
 * 共用一个 template 变量会让第二间的 Boss 拿到第一间的模型。
 *
 * 缓存存的是 **Promise**：同一个场景连续进两次时，第二次直接复用
 * 在飞的那个请求，不会重复下载 5MB。
 */
export function loadBoss(sceneId = "altar") {
  const spec = BOSSES[sceneId];
  if (!spec) return Promise.resolve(null);
  if (templates.has(sceneId)) return templates.get(sceneId);

  loader ??= new GLTFLoader();
  /* 武器和本体**并行加载**。串行的话第二个请求要等第一个解完，
     而两者互不依赖 —— Boss 入场演出有 1.6s，足够两个都到位。
     武器加载失败时 loadBossWeapon 返回 null，Boss 照常出场（空手），
     不会因为一把锤子加载不出来就整个 Boss 打不开。 */
  const promise = Promise.all([
    loader.loadAsync(`/models/${spec.file}`),
    loadBossWeapon(sceneId),
  ])
    .then(([gltf, weaponTemplate]) => {
      const root = gltf.scene;
      root.updateWorldMatrix(true, true);
      const box = new THREE.Box3().setFromObject(root);
      const size = box.getSize(new THREE.Vector3());
      // 每个 Boss 有自己的目标高度，不再共用一个 HEIGHT 常量
      const scale = size.y > 1e-4 ? spec.height / size.y : 1;

      /* 缩放和居中放在**外层容器**上，不动 root 自己的变换 ——
         root 上挂着骨架的绑定姿态，改它会让蒙皮和骨骼错位。 */
      const holder = new THREE.Group();
      root.scale.setScalar(scale);
      root.updateWorldMatrix(true, true);
      const scaled = new THREE.Box3().setFromObject(root);
      const center = scaled.getCenter(new THREE.Vector3());
      root.position.x -= center.x;
      root.position.z -= center.z;
      root.position.y -= scaled.min.y;
      holder.add(root);

      holder.traverse((o) => {
        if (!o.isMesh && !o.isSkinnedMesh) return;
        o.castShadow = true;
        o.receiveShadow = true;
        // 压掉高光：Tripo 的 metalness 常偏高，两盏灯的场景里会烧出死白
        o.material.metalness = Math.min(o.material.metalness ?? 0, 0.1);
        o.material.roughness = Math.max(o.material.roughness ?? 0.8, 0.75);
        /* 贴图偏暗，用 baseColor 当乘子抬进中间调（见 ALBEDO_GAIN）。
           **模板阶段就要做** —— 实例的 material.clone() 是从这里复制的，
           放在实例里做会在 Boss 重生时重复相乘。 */
        o.material.color.multiplyScalar(spec.gain ?? ALBEDO_GAIN);
      });

      /* clip 按名字建索引。**不能按下标取** —— 合并顺序不保证，
         缺一条时按下标会静默拿到别的动作。 */
      const clips = {};
      for (const clip of gltf.animations ?? []) clips[clip.name] = clip;
      if (!clips.idle) console.warn(`[boss] ${spec.file} 没有 idle clip`);

      /* modelScale 必须传出去：根位移曲线存的是模型单位，
         用到世界里要乘它。**不能在消费端写死 3.607** ——
         重生一次资产包围盒就变了，写死的常量会静默过期。 */
      return {
        spec, holder, clips, rawSize: size, modelScale: scale,
        /* Foot/toe bones reveal the rig's travel axis, but two generated meshes
           were skinned facing 180 degrees away from that axis. Keep the measured
           rig correction and make the asset-level facing correction explicit. */
        yawOffset: forwardYawOffset(root) + (spec.meshFacingOffset ?? 0),
        weaponTemplate,
      };
    })
    .catch((error) => {
      console.error(`[boss] ${spec.file} 加载失败：`, error);
      return null;
    });

  templates.set(sceneId, promise);
  return promise;
}

/* --------------------------------------------------- 不影响骨骼的重塑 */

/**
 * 骨骼非均匀缩放。**这是「重塑」的第一条路，改的是 bone.scale。**
 *
 * 为什么这不影响动画：clip 写的是骨骼的**旋转**和 Hip 的**平移**，不写 scale，
 * 所以缩放和动画作用在互不相干的通道上，两者叠加而不是覆盖。
 * 骨骼名、层级、rest 平移全都没动，`check-skeletons.mjs` 的骨架指纹恒定。
 *
 * ⚠️ **前提是 clip 里真的没有 scale 轨道，这一条必须验，不能假设。**
 * Tripo 的 preset 动作（idle/walk）每根骨骼都带一条 scale 轨道，42 条，
 * 值全是 1 —— AnimationMixer 每帧把它们采样回骨骼，手写的缩放下一帧就被
 * 覆盖成 1。表现是「重塑代码跑了但完全没效果」，且不报任何错。
 * 实测踩过：验证脚本报「缩放骨骼 0 根」，而��挂件（Object3D 子节点，
 * mixer 不碰）好端端地生效了 —— 这个对比正是定位到 scale 轨道的线索。
 *
 * 解法在源头：`scripts/strip-scale-tracks.mjs` 剥掉恒等 scale 轨道
 * （只删恒等的，真带缩放动画的留下）。重定向产出的 clip 本来就不写 scale。
 *
 * ⚠️ 缩放会**沿骨链向下传递** —— 放大 L_Upperarm，前臂和手会跟着变大。
 * 想只加粗上臂就得在子骨上乘回去。这里刻意不做补偿：Boss 就该整条手臂都粗。
 *
 * @param spec  { 骨骼名: number | [x, y, z] }
 */
export function scaleBones(root, spec) {
  const bones = new Map();
  root.traverse((o) => {
    if (o.isBone) bones.set(o.name, o);
  });
  for (const [name, value] of Object.entries(spec)) {
    const bone = bones.get(name);
    if (!bone) {
      console.warn(`[boss] scaleBones: 找不到骨骼 ${name}`);
      continue;
    }
    if (Array.isArray(value)) bone.scale.set(value[0], value[1], value[2]);
    else bone.scale.setScalar(value);
  }
}

/**
 * 按骨骼挂程序化外挂件。**这是「重塑」的第二条路。**
 *
 * 纯 Object3D 子节点，播动画时跟着父骨走。同样不碰骨架本身。
 * 用它加肩甲、犄角、背刺这类**剪影增量** —— 剪影才是「压迫感」在
 * npr.js 三色量化下唯一留得住的信息，贴图细节全会被压掉。
 *
 * @param spec  [{ bone, geometry, material, position?, rotation?, scale? }]
 * @returns 挂上去的节点数组，dispose 时要收
 */
export function attachPlates(root, spec) {
  const bones = new Map();
  root.traverse((o) => {
    if (o.isBone) bones.set(o.name, o);
  });
  const attached = [];
  for (const item of spec) {
    const bone = bones.get(item.bone);
    if (!bone) {
      console.warn(`[boss] attachPlates: 找不到骨骼 ${item.bone}`);
      continue;
    }
    const mesh = new THREE.Mesh(item.geometry, item.material);
    if (item.position) mesh.position.fromArray(item.position);
    if (item.rotation) mesh.rotation.fromArray(item.rotation);
    if (item.scale) {
      if (Array.isArray(item.scale)) mesh.scale.fromArray(item.scale);
      else mesh.scale.setScalar(item.scale);
    }
    mesh.castShadow = true;
    // 蒙皮父骨变形后包围盒不准，会在屏幕边缘闪现消失
    mesh.frustumCulled = false;
    bone.add(mesh);
    attached.push(mesh);
  }
  return attached;
}

/* ----------------------------------------------------- 祭主的重塑配置 */

/**
 * 骨骼缩放。**这就是「压迫感」真正的来源，不是 HEIGHT 那个常量。**
 *
 * 实拍验收发现的问题：单纯把模型缩到 3.6m（玩家的两倍），越肩镜头下
 * 它读起来只是「稍高一点的杂兵」—— 因为**人形比例被完整保留了**，
 * 透视一压，观众读到的是「一个正常人站得比较远」而不是「一个巨物」。
 *
 * 巨物感来自**比例失衡**，不来自尺寸：肩比头宽得多、手臂比腿长、
 * 躯干厚。这是巨人题材的通用做法（想想《进击的巨人》和魂系的大型敌人）。
 * 所以这里刻意做非等比缩放，让它不再是「放大的人」。
 *
 * ⚠️ 缩放沿骨链向下传递 —— 放大 Spine02 时头和双臂会一起变大，
 * 所以头部要在子骨上乘回去（否则头会跟着涨成气球，反而削弱肩宽的对比）。
 */
const RESHAPE_BONES = {
  /* 肩：横向 ×1.5，这是剪影最关键的一笔。
     [x,y,z] 里哪个轴是「横向」取决于骨骼的局部朝向，锁骨的局部 X 沿骨长
     （指向肩外侧），所以放大 X 就是把肩推得更宽。 */
  L_Clavicle: [1.5, 1.25, 1.25],
  R_Clavicle: [1.5, 1.25, 1.25],
  // 上臂加粗：和宽肩配套，细手臂配宽肩会读成「穿了垫肩的瘦子」
  L_Upperarm: 1.18,
  R_Upperarm: 1.18,
  // 胸廓加厚
  Spine02: [1.18, 1.1, 1.22],
  /* 头**缩回去**。Spine02 和锁骨的放大会沿骨链传到头上，不补偿的话
     头会跟着涨大，肩宽的对比就白做了。小头是巨物感的经典手法。 */
  Head: 0.72,
  // 大腿加粗：撑住上半身的体量，否则读成头重脚轻
  L_Thigh: [1.14, 1.0, 1.14],
  R_Thigh: [1.14, 1.0, 1.14],
};

/* ------------------------------------------------------------ Boss 图鉴 */

/**
 * 每个场景一个 Boss。key 就是 `src/scenes/*.js` 的 id。
 *
 * ── 为什么体态差异靠 reshape 而不是靠动作 ──
 * 8 个 Boss 共用同一套 idle/walk 动捕（两组：佝偻型 / 僵直型），
 * 每个 Boss 各拍一套是 16 段视频 + 16 次动捕，成本高得不成比例。
 * 而**骨骼缩放会把动画一起扭掉** —— 同一条佝偻 walk 挂在
 * 「长臂垂地」和「上重下轻」两套骨骼比例上，出来的步态完全不同。
 * 这是 scaleBones 最划算的用法：一份动作 × N 套比例 = N 种体态。
 *
 * ── clips 字段 ──
 * 指明这个 Boss 用哪一组循环动作。动捕产物按组命名，重定向时写进各自的 GLB：
 *   hunch  佝偻型：驼背、前倾、拖行  —— 兽性/畸变类
 *   stiff  僵直型：不打弯、歪头、踉行 —— 尸体/石化/机械类
 *
 * ── attack ──
 * 普攻复用祭主已有的三条动捕（骨架同构，直接重定向到各自 GLB）。
 * 挑哪一条按体型选：宽厚的用下劈，细长的用横扫，中等的用冲锋。
 */
export const BOSSES = {
  altar: {
    name: "祭主", file: "boss.glb", height: 4.7,
    clips: "hunch", attack: "b_slam",
    reshape: RESHAPE_BONES,
  },
  /* ⚠️ arena（斨刑伶）和 garden（石胎）的 Boss 已删除 —— 2026-08-13 用户要求。
     资产文件（boss-arena.glb / boss-garden.glb / hammer-arena.glb / hammer-garden.glb）
     都保留着，随时可以加回来；删的只是图鉴条目，让这两个场景不出 Boss。
     战役（campaign.js）的 Boss 关是 bones / belfry / altar，不受影响。 */
  belfry: {
    /* 齿轮佝：驼背匠人 + **弹簧头**。
     *
     * 概念图（tools/mocap/bosses/belfry-front.png）里最抢眼的是那截
     * **分节弹簧颈** —— 面具挂在弹簧上从胸腔正面横伸出来，背后一枚巨齿轮。
     * 这是八个 Boss 里唯一有独特机械结构的，所以它的战斗围绕弹簧设���：
     * 压缩蓄力 → 弹射咬击 → 阻尼回弹（见 src/springhead.js）。
     *
     * spring: true 打开弹簧头。**只有它有** —— 别的 Boss 的骨架里
     * 虽然也有 NeckTwist01/02，但概念图上没有弹簧，伸出去只会读成穿模。
     */
    name: "齿轮佝", file: "boss-belfry.glb", height: 4.4,
    clips: "hunch", attack: "b_sweep",
    gain: 3.20,
    meshFacingOffset: Math.PI,
    spring: true,
    reshape: {
      Spine01: [1.25, 1.15, 1.3], Spine02: [1.3, 1.1, 1.35],
      L_Clavicle: [1.3, 1.2, 1.2], R_Clavicle: [1.45, 1.3, 1.3], // 右肩更高更宽 = 歪斜
      R_Upperarm: 1.25, L_Upperarm: 1.05,                         // 左右臂不对称
      /* 头**不缩小**（其余 Boss 都缩到 0.7~0.9 换取"巨物"读法）。
         齿轮佝的头是一张面具挂在弹簧梢上，缩小之后弹出来看不见，
         而那正是这场戏要玩家盯着的东西。 */
      Head: 1.0,
      L_Thigh: 1.05, R_Thigh: 1.05,
    },
  },
  torii: {
    /* 枝骸神主：枝状细长。四肢拉长压细，是八个里最"瘦"的剪影。 */
    name: "枝骸神主", file: "boss-torii.glb", height: 5.0,
    clips: "stiff", attack: "b_sweep",
    gain: 2.62,
    reshape: {
      L_Upperarm: [1.5, 0.72, 0.72], R_Upperarm: [1.5, 0.72, 0.72],
      L_Forearm: [1.6, 0.7, 0.7], R_Forearm: [1.6, 0.7, 0.7],
      Spine02: [0.86, 1.15, 0.86],
      Head: 0.9,
      L_Thigh: [1.25, 0.8, 0.8], R_Thigh: [1.25, 0.8, 0.8],
      L_Calf: [1.3, 0.78, 0.78], R_Calf: [1.3, 0.78, 0.78],
    },
  },
  bridge: {
    /* 悬链行者：极瘦长前倾。走廊场景，只能正面来，所以做得最高最窄。 */
    name: "悬链行者", file: "boss-bridge.glb", height: 5.3,
    clips: "stiff", attack: "b_charge",
    gain: 3.20,
    reshape: {
      L_Upperarm: [1.45, 0.75, 0.75], R_Upperarm: [1.45, 0.75, 0.75],
      L_Forearm: [1.5, 0.72, 0.72], R_Forearm: [1.5, 0.72, 0.72],
      Spine01: [0.85, 1.2, 0.85], Spine02: [0.85, 1.2, 0.85],
      Head: 0.85,
      L_Calf: [1.35, 0.8, 0.8], R_Calf: [1.35, 0.8, 0.8],
    },
  },
  snowfield: {
    /* 冻碑尸：僵直歪斜。左右极不对称，配僵直动作组读起来像关节冻住了。 */
    name: "冻碑尸", file: "boss-snowfield.glb", height: 4.8,
    clips: "stiff", attack: "b_sweep",
    gain: 2.67,
    reshape: {
      L_Clavicle: [1.35, 1.3, 1.3], R_Clavicle: [1.05, 0.9, 0.9],  // 左高右塌
      L_Upperarm: 1.2, R_Upperarm: 0.95,
      Spine02: [1.1, 1.15, 1.1],
      NeckTwist01: [1.35, 1.0, 1.0],   // 脖子拉长，配歪头动作
      Head: 0.86,
      L_Thigh: [1.1, 1.05, 1.1], R_Thigh: [1.1, 1.05, 1.1],
    },
  },
  bones: {
    /* 嗜骸兽：最兽性的一个。长臂垂到脚踝 + 厚胸 + 短腿，配佝偻动作
       读起来像四足动物勉强站起来走。 */
    name: "嗜骸兽", file: "boss-bones.glb", height: 4.6,
    clips: "hunch", attack: "b_charge",
    gain: 2.55,
    meshFacingOffset: Math.PI,
    reshape: {
      L_Upperarm: [1.55, 1.15, 1.15], R_Upperarm: [1.55, 1.15, 1.15],
      L_Forearm: [1.6, 1.1, 1.1], R_Forearm: [1.6, 1.1, 1.1],
      L_Hand: 1.3, R_Hand: 1.3,
      Spine01: [1.25, 1.1, 1.3], Spine02: [1.3, 1.05, 1.35],
      L_Clavicle: [1.4, 1.25, 1.25], R_Clavicle: [1.4, 1.25, 1.25],
      Head: 0.75,
      L_Thigh: [1.15, 0.82, 1.15], R_Thigh: [1.15, 0.82, 1.15],
      L_Calf: [1.1, 0.8, 1.1], R_Calf: [1.1, 0.8, 1.1],
    },
  },
};

/** 这个场景有没有 Boss。8 个场景全都有，highway 没有。 */
export function bossSpecFor(sceneId) {
  return BOSSES[sceneId] ?? null;
}

/**
 * 程序化外挂件。剪影增量 —— npr.js 的五级量化会压掉贴图细节，
 * **只有剪影留得住**，所以加的东西必须改变轮廓，不能只是"加个花纹"。
 *
 * 三样，都呼应 altar 场景（下沉阶梯祭坛 + 中心仪式石板 + 朱红）：
 *   1. 肩上的祭坛石板 —— 直接把场景母题扛在身上，一眼认出「这是这间的主人」
 *   2. 背后的高礼冠/碑 —— 拔高剪影，越肩镜头下会顶出画面
 *   3. 胸前的朱红祭印 —— 唯一的暖色重音，也是攻击预兆泛红的落点
 *
 * 几何和材质在这里建一次，Boss 实例持有并负责 dispose。
 */
function buildPlateSpec() {
  const stone = new THREE.MeshStandardMaterial({
    color: 0xd8d3ca,       // PALETTE.STONE，和场景祭坛同材质语言
    roughness: 0.9,
    metalness: 0.05,
  });
  const dark = new THREE.MeshStandardMaterial({
    color: 0x2a2724,
    roughness: 0.85,
    metalness: 0.08,
  });
  /* 朱红祭印。**两块各自一份材质，不共享** —— setWindupGlow 改的是
     material.emissive，共享的话没问题，但 dispose 时会被收两次。
     isSigil 标记让 setWindupGlow 认出「哪些是预兆该烧的」，
     石板和背碑不参与发光。 */
  const sigil = () => {
    const m = new THREE.MeshStandardMaterial({
      color: 0xe0301e,       // PALETTE.RED
      roughness: 0.7,
      metalness: 0.0,
      emissive: new THREE.Color(0x4a0f08),   // 自发光，暗场里也读得到
    });
    m.userData.isSigil = true;
    return m;
  };

  /* 尺寸是**模型单位**（骨骼空间），不是米。模型原始高 0.998，
     运行时整体缩到 3.6m —— 所以这里 0.1 约等于世界里的 0.36 米。 */
  return [
    // 肩石板：两侧各一块，厚重方板，斜压在肩上
    { bone: "L_Clavicle", geometry: new THREE.BoxGeometry(0.16, 0.045, 0.20), material: stone,
      position: [0.10, 0.035, 0], rotation: [0, 0, 0.22] },
    { bone: "R_Clavicle", geometry: new THREE.BoxGeometry(0.16, 0.045, 0.20), material: stone,
      position: [0.10, 0.035, 0], rotation: [0, 0, -0.22] },

    /* 背碑：从背后斜插出来的石碑，拔高剪影。
       挂在 Spine02 上而不是 Head —— 挂头上会跟着看向哪转，读成帽子；
       挂脊椎上它是"背着的东西"，转身时才会甩，那才是重量感。 */
    { bone: "Spine02", geometry: new THREE.BoxGeometry(0.055, 0.42, 0.13), material: dark,
      position: [-0.02, 0.16, -0.075], rotation: [-0.18, 0, 0] },
    // 碑顶的朱红印记，是剪影最高点的重音
    { bone: "Spine02", geometry: new THREE.BoxGeometry(0.07, 0.07, 0.02), material: sigil(),
      position: [-0.02, 0.35, -0.13], rotation: [-0.18, 0, 0] },

    // 胸前祭印
    { bone: "Spine02", geometry: new THREE.BoxGeometry(0.10, 0.10, 0.02), material: sigil(),
      position: [0.02, 0.10, 0.085] },
  ];
}

/* --------------------------------------------------------------- Boss */

export class Boss {
  /**
   * @param template loadBoss 的产物
   * @param stats    { hp, damage } —— 由 run.js 按深度给
   */
  constructor(template, stats) {
    /* 同一时刻场上只有一个 Boss，所以不需要 SkeletonUtils.clone
       （那是给多实例用的），直接用模板本身，省一次 27k 顶点的克隆。
       换房时旧 Boss 会被 dispose、新的从**另一个** sceneId 的模板建，
       两者不共用 holder，所以这样是安全的。 */
    this.group = template.holder;
    // 验证脚本靠这个名字在场景里找到它（scripts/verify-boss.mjs）
    this.group.name = "boss";
    /* 这个 Boss 的图鉴条目（体型、重塑、用哪条普攻）。
       reshape 和 attack 都从它取，不再读模块级常量 —— 那样 8 个 Boss
       会全部长成祭主的比例。 */
    this.spec = template.spec ?? BOSSES.altar;

    this.mats = [];
    this.group.traverse((o) => {
      if (!o.isMesh && !o.isSkinnedMesh) return;
      o.material = o.material.clone();
      o.material.emissive = AMBIENT_LIFT.clone();
      this.mats.push(o.material);
      o.frustumCulled = false;
    });

    this.mixer = new THREE.AnimationMixer(this.group);
    this.actions = {};
    for (const [name, clip] of Object.entries(template.clips ?? {})) {
      const action = this.mixer.clipAction(clip);
      // 招式和受击是一次性的，停在末帧由状态机切回去
      if (name !== "idle" && name !== "walk") {
        action.setLoop(THREE.LoopOnce);
        action.clampWhenFinished = true;
      }
      this.actions[name] = action;
    }

    /* ── 重塑。必须在建 mixer 之后、播动画之前 ──
       两者都不碰骨骼名、层级和 rest TRS，所以 check-skeletons.mjs 的
       骨架指纹恒定，重定向出来的 clip 永远能用。这是「重塑不破坏动作」的保证。

       顺序上放在 play() 之前只是为了第一帧就是重塑后的样子；
       实际上骨骼缩放和动画作用在**互不相干的通道**上（clip 只写 rotation
       和 Hip 的 translation，从不写 scale），先后其实都对。 */
    scaleBones(this.group, this.spec.reshape ?? {});
    /* ── 外挂件已移除 ──
       原本挂了 5 个 BoxGeometry（肩石板 / 背碑 / 祭印）想拔高剪影，
       实拍的结果是**几个莫名其妙的方块浮在身上** —— 盒子和角色本身
       写实的装甲网格完全不是同一种造型语言，读起来像穿模，不像装备。
       体量改由骨骼缩放（RESHAPE_BONES）单独承担，那条路径不产生新几何，
       放大的是模型自己的形状，永远不会有异物感。
       attachPlates / buildPlateSpec 保留着，将来要挂**真实建模**的
       配件（而不是程序化盒子）时还能用。 */
    this.plates = [];

    /* ── 巨锤 ──
       三条攻击动捕全是真人抡大锤拍的（tools/mocap/strip/*.jpg），
       空手播出来不是"挥空"，是双手保持着握柄的姿势、中间却什么都没有。
       挂在 **holder 下面**而不是场景里：换房时 main.js 移除 holder，
       锤子跟着走，不会有一把锤留在空场上。 */
    this.weapon = template.weaponTemplate
      ? new BossWeapon(
          template.weaponTemplate,
          this.group,
          this.spec.height,
          /* 双手最大跨度（世界米）。**必须实测，不能按身高猜** ——
             锤长由它反推；第一版拿人类比例（身高 ×0.52）算，
             结果祭主的锤只有 1.84m 而双手跨度 2.68m，
             右手直接伸到锤头外面（t=1.55）。 */
          this.#measureHandSpan()
        )
      : null;
    if (this.weapon) this.group.add(this.weapon.root);

    /* ── 弹簧头（只有齿轮佝有）──
     * 必须在 scaleBones 之后建：它要记下骨骼的**静止位置**当伸长基准，
     * 而 scaleBones 会改父骨的 scale，间接改变子骨的世界位置。
     * 建早了记到的是缩放前的基准，弹出去会偏。
     *
     * 复用 Boss 自己的第一个材质 —— 不新建：新建的材质在 npr.js 的
     * 三色量化下会被归到别的档，弹簧和身体不同色（那条教训在
     * boss.js 的 ALBEDO_GAIN 一节记过）。 */
    this.spring = this.spec.spring
      ? new SpringHead(this.group, template.modelScale ?? 1)
      : null;
    if (this.spring?.ok) {
      this.spring.build(this.mats[0]);
      console.info(`[spring] ${this.spec.name} 弹簧头就绪`);
    }

    /* 弹簧的平滑状态。**必须存起来**：#stepSpring 用阻尼跟随，
       而阻尼要知道"上一帧到哪了"。 */
    this._springValue = 0;
    this._springDt = 1 / 60;
    /** 这一次收招的总时长。收招长度是动态的（见 recover 分支），
        弹簧的回弹段要拿它当分母，用常量会让长招式的脖子僵在半路。 */
    this.recoverTotal = T_RECOVER;
    /** 游走剩余时间。>0 时进了射程也不出手，先绕（见 chase 的 stalk 分支）。
        入场后先给一段，免得一落地就贴脸开大。 */
    this.stalk = STALK_MIN;
    this.stalkDir = 1;

    /* 世界空间攻击预兆：不是 UI 箭头，而是长在 Boss 脚下的攻击轴。
       直线招是窄长走廊，横扫是扁宽扇面近似；起手越靠后越亮，挥出即灭。
       玩家因此能在看动作的同时读到“往哪躲”，而不是只看到整个模型发红。 */
    this.telegraph = this.#buildTelegraph();

    this.motion = null;
    this.play("idle", 0);

    this.yawOffset = template.yawOffset ?? 0;
    this.modelScale = template.modelScale ?? 1;
    /* 招式根位移的状态。招式起手时记下起点和朝向，
       之后每帧按动画进度采样曲线、从起点重新推算位置 ——
       **不是每帧累加增量**：累加会把浮点误差攒起来，而且被打断时
       没法干净地停下。从起点重算是幂等的。 */
    this.moveOrigin = new THREE.Vector3();
    this.moveYaw = 0;
    this.moveTime = 0;
    /* 冲刺状态（见 MOVES.charge / #stepDash）。dashLen 为 0 表示
       「这一招不是冲刺」，#stepDash 据此退回动捕曲线。 */
    this.dashLen = 0;
    this.dashDone = false;
    this.dashHit = false;
    /* 冲锋不是孤立的一招：靠近后会接一记近战，形成
       「远距压缩 → 贴身追击 → 拉开」的完整攻击句子。 */
    this.comboMove = null;
    this.lastMeleeKey = null;
    this.attackSerial = 0;
    /* 战役 Boss 可以由 chart.js 接管出招。自由看模型仍走原来的距离 AI，
       所以这是实例开关，不能写成模块常量。 */
    this.chartControlled = false;
    /* 当前这一招是否由谱面发起。它一直保留到收招结束，
       用来关掉冲锋的随机追击：谱面已经写了下一个重音，不能再插一招。 */
    this.scriptedMove = false;

    this.maxHp = stats.hp;
    this.hp = stats.hp;
    this.damageScale = stats.damage ?? 1;
    this.speed = stats.speed ?? 2.2;
    this.poise = new Poise(POISE_BASE);

    /* EnemyField.strike() 读它来算命中半径。杂兵是 0.5，Boss 3.6 米高、
       碰撞体 1.35 —— 用杂兵的半径判定会出现「刀明明砍在它身上却不掉血」。 */
    this.bodyRadius = BODY_RADIUS;

    this.position = new THREE.Vector3();
    this.yaw = 0;
    this.state = "spawn";
    this.timer = T_SPAWN;
    this.move = null;         // 当前招式（MOVES 的一项）
    this.struck = false;      // 本次挥击是否已经结算过伤害
    this.flash = 0;
    this.push = new THREE.Vector3();
    this.bodyHeight = this.spec.height ?? 3.6;
    this.lastPoiseBreak = false;
    this.castHits = new Map();
    initCombatStatuses(this);
    // plates 在上面 attachPlates 时就赋好了，这里**不能**再置空 ——
    // 置空等于把挂件从 dispose 名单里抹掉，换房时几何和材质全泄漏
  }

  get alive() {
    return this.state !== "dying" && this.state !== "dead";
  }

  applyStatus(status) {
    return applyCombatStatus(this, status, { boss: true });
  }

  interruptByStatus(kind, duration) {
    if (!this.alive || this.state === "dying" || this.state === "dead") return;
    if (kind === "shock" && this.state !== "strike") {
      this.state = "stagger";
      this.scriptedMove = false;
      this.comboMove = null;
      this.timer = Math.max(this.timer, Math.min(0.4, duration));
      this.play("hurt", 0);
    }
  }

  applyForce(direction, strength) {
    if (!this.alive || !direction || !(strength > 0)) return;
    const resisted = strength * 0.12;
    this.push.x += direction.x * resisted;
    this.push.z += direction.z * resisted;
  }

  applyPoiseDamage(amount) {
    if (!this.alive || !(amount > 0)) return false;
    const broke = this.poise.hit(amount);
    if (broke && this.state !== "strike" && this.state !== "windup") {
      this.state = "stagger";
      this.scriptedMove = false;
      this.comboMove = null;
      this.timer = T_STAGGER;
      this.play("hurt", 0);
    }
    return broke;
  }

  /** 血量百分比，HUD 的 Boss 血条读它 */
  get hpRatio() {
    return this.maxHp > 0 ? Math.max(0, this.hp / this.maxHp) : 0;
  }

  /**
   * 受击。返回 true 表示这一下打死了。
   *
   * 和小怪的区别只有一个：**strike 段和 windup 段都打不断**。
   * 小怪是 windup 可以被打断的，Boss 不行 —— 起手就是承诺，
   * 玩家看到起手之后要做的是躲，不是抢刀。这条是 Boss 战节奏的地基。
   */
  hurt(amount, fromX, fromZ, poiseDamage) {
    if (!this.alive) return false;
    this.hp -= amount;
    this.flash = 0.1;

    const broke = this.poise.hit(poiseDamage ?? amount * 0.5);
    this.lastPoiseBreak = broke;
    const dx = this.position.x - fromX;
    const dz = this.position.z - fromZ;
    const len = Math.hypot(dx, dz) || 1;
    /* 击退比小怪小一个量级：3.6 米的东西被一刀推开 1.6 米会很滑稽，
       而且会把它推出攻击距离，等于玩家用轻刀就能无限风筝。 */
    const knock = broke ? 0.35 : 0.08;
    this.push.x += (dx / len) * knock;
    this.push.z += (dz / len) * knock;

    if (this.hp <= 0) {
      this.state = "dying";
      this.scriptedMove = false;
      this.comboMove = null;
      this.timer = T_DIE;
      this.play("hurt", 0);
      return true;
    }

    // 起手和挥出都收不回来 —— 见方法头
    if (broke && this.state !== "strike" && this.state !== "windup") {
      this.state = "stagger";
      this.scriptedMove = false;
      this.comboMove = null;
      this.timer = T_STAGGER;
      this.play("hurt", 0);
    }
    return false;
  }

  /**
   * 切动作。同一个动作重复调用直接返回 ——
   * 每帧 reset() 会让动画永远停在第一帧，状态机驱动动画最常见的坑。
   */
  /**
   * 逻辑动作名 → 这个 Boss 实际该播的 clip。
   *
   * 八个 Boss 共用同一批循环动作，但分两组风格（见 BOSSES 的 clips 字段）：
   *   hunch  驼背前倾、拖行   → idle_hunch / walk_hunch
   *   stiff  僵直歪斜、踉行   → idle_stiff / walk_stiff
   *
   * **不在状态机里散着判**：update 里有 6 处 play("idle"/"walk")，
   * 每处各写一遍 `spec.clips === "hunch" ? ... : ...` 迟早会漏掉一处，
   * 表现是「这个 Boss 待机是夸张的、但走路突然变回标准人形」。
   * 统一在这里翻译，状态机继续用逻辑名。
   *
   * 找不到夸张版时回落到 Tripo 的 preset idle/walk —— 资产还没接完时
   * 至少能跑，不会静默播不存在的 clip。
   */
  /**
   * 这个 Boss 抡锤时的**典型双手间距**（世界米，取中位数）。锤长按它定。
   *
   * ── 为什么必须在运行时量，而不是离线量 GLB ──
   * 骨骼缩放（reshape）就在几行之前刚刚生效，而它**改变了肢体长度**：
   * 嗜骸兽的 L_Forearm 是 [1.6, 1.1, 1.1]，前臂拉长 60%，双手能拉开的
   * 距离跟着变。离线量 GLB 拿到的是 reshape 之前的数，和实际不符 ——
   * 而且每个 Boss 错得不一样，是最难查的那种偏差。
   *
   * ── 采**所有** clip，不只是攻击 ──
   * 第一版只采攻击 clip，理由是"idle/walk 双手垂在身侧、和握柄无关"。
   * 那个理由是错的：**锤子是一直握着的**，idle 和 walk 的时候也在手里。
   * 斨刑伶就栽在这儿 —— 按攻击 clip 算出 1.73m 的锤，一到 idle_hunch
   * （佝偻姿势双手撑得很开）左手就滑到 t=−0.35，脱到柄尾后面去了。
   * 判据能抓到它，是因为验证脚本刚好在 idle 那一帧采到。
   *
   * ── 为什么取中位数而不是最大值 ──
   * 第一版取最大值，祭主量出 3.34m，除以 GRIP_FRACTION 得到一把 **6.07m**
   * 的锤 —— 比 Boss 本人（3.6m）还高一截，锤头直接戳进地里。
   * 因为最大值出现在横扫的极限帧：那一瞬间双臂完全展开、两手几乎成一条
   * 直线，那不是"握姿"，是动作的极端。用它定尺寸等于让锤子迁就一帧。
   *
   * 中位数才是"这套动作里手通常离多远"。极限帧会让手滑到柄外一点点，
   * 而柄的后 65% 这个判据本来就留了余量。
   *
   * ── 代价 ──
   * 采 24 帧 × 每帧一次 mixer.update + 世界矩阵更新。只在构造时跑一次，
   * 之后再不碰。实测远快于加载 GLB 本身。
   */
  #measureHandSpan() {
    const bones = new Map();
    this.group.traverse((o) => {
      if (o.isBone) bones.set(o.name, o);
    });
    const lh = bones.get("L_Hand");
    const rh = bones.get("R_Hand");
    if (!lh || !rh) return 0;

    /* 这个 Boss 会播到的所有 clip：普攻 + 它那一组 idle/walk。
       锤子在这些动作里全都握在手上，所以全都要能容纳。 */
    const group = this.spec.clips;
    const clipNames = [
      ...(this.spec === BOSSES.altar ? MOVE_KEYS.map((k) => MOVES[k].clip) : [this.spec.attack]),
      ...(group ? [`idle_${group}`, `walk_${group}`] : []),
      "idle",
      "walk",
    ];

    const a = new THREE.Vector3();
    const b = new THREE.Vector3();
    const spans = [];

    for (const name of clipNames) {
      const action = this.actions[name];
      if (!action) continue;
      const duration = action.getClip().duration;
      if (!(duration > 0)) continue;

      /* ⚠️ **必须 play()。**
         只写 `enabled = true; setEffectiveWeight(1)` 是不够的 ——
         AnimationMixer.update() 只遍历**已激活**的 action（play() 才激活），
         没激活的那条根本不参与求值。表现是：24 帧采样全部读到同一个
         rest 姿态，而 rest 是 A-pose、双臂张开，量出来 3.59m
         （祭主真实抡锤握距只有 1.5m 左右）。锤长按它反推就是 6.5m，
         比 Boss 本人还高，锤头戳进地里。
         而且这个 bug 不会报错、不会返回 0，它返回一个**看起来合理的数**。

         用 play() 之后要自己 stop()，否则这条招式 clip 会一直挂在
         mixer 上，Boss 一出场就在播攻击动作。 */
      action.reset();
      action.setEffectiveWeight(1).play();
      for (let i = 0; i < 24; i += 1) {
        action.time = (i / 24) * duration;
        this.mixer.update(0);
        this.group.updateWorldMatrix(false, true);
        lh.getWorldPosition(a);
        rh.getWorldPosition(b);
        spans.push(a.distanceTo(b));
      }
      action.stop();
    }

    /* 不需要恢复姿态：调用点在 play("idle") **之前**，
       之后那一句会把动作重新摆好。放在 play 之后就得存/恢复了。 */
    if (!spans.length) return 0;
    spans.sort((x, y) => x - y);
    const median = spans[Math.floor(spans.length / 2)];
    /* 把分布打出来。**中位数 ≈ 最小值 ≈ 最大值 就是没采到动画的信号** ——
       上面那个 play() 的坑正是这样：24 帧全是同一个 rest 姿态，
       三个数完全相同，而单看中位数是看不出来的。 */
    console.info(
      `[boss] ${this.spec.name} 握距采样 ${spans.length} 帧：` +
        `min ${spans[0].toFixed(2)} / 中位 ${median.toFixed(2)} / max ${spans[spans.length - 1].toFixed(2)}`
    );
    return median;
  }

  #resolveClip(name) {
    const group = this.spec.clips;
    if (group && (name === "idle" || name === "walk")) {
      const styled = `${name}_${group}`;
      if (this.actions[styled]) return styled;
    }
    /* ── 攻击 clip 缺失时退回**这个 Boss 自己的普攻**，不是退回 idle ──
     *
     * 现在所有 Boss 都能出冲锋（见 pickMove），但只有祭主烘了 b_charge。
     * 不管这一条的话，其余七个冲锋时会退到 idle —— 表现是**站着的姿势
     * 滑过来 2.5 米**，比不冲锋更糟。
     *
     * 退到 spec.attack 之后观感是「边挥自己那一招边扑过来」，
     * 位移由 root-motion 曲线驱动、和播哪条 clip 无关，所以这样是成立的。 */
    if (!this.actions[name] && name.startsWith("b_") && this.spec.attack) {
      if (this.actions[this.spec.attack]) return this.spec.attack;
    }
    return name;
    /* ⚠️ 注意这里**只换动画，不换位移曲线**。
       招式的根位移查的是 `move.clip`（原名 b_charge），不是这里返回的
       替身 —— 所以七个没有冲锋动作的 Boss 仍然吃到完整的 2.5m 推进。
       这是有意的：位移是玩法（够不够得到玩家），动画是观感。
       两者同源反而会让「有没有那条 clip」决定 Boss 能冲多远。 */
  }

  /**
   * 这一招实际够多远。
   *
   * ── 为什么不能直接用 MOVES 里的 reach ──
   * 那些数是按「巨锤约 1.8m」算的（见 ATTACK_RANGE 的注释，当时锤子还
   * 只存在于动捕视频里，1.8 是从视频里目测的柄长与身高比例）。
   * 现在锤子是真的了，而且**每个 Boss 的锤长不一样** —— 它由该 Boss 的
   * 实测握距反推（bossweapon.js 的 GRIP_ANCHOR），祭主是 4.05m。
   * 继续用 1.8 会让判定比看到的短两米：玩家明明被锤头扫到却不掉血。
   *
   * 所以把那 1.8 换成真实锤长。弹簧咬击不吃这个修正 —— 它够远靠的是
   * 脖子伸长，和手里拿什么无关。
   */
  #reachOf(move) {
    const base = move?.reach ?? STRIKE_RANGE;
    if (!move || move.spring || !this.weapon) return base;
    return base - ASSUMED_HAMMER + this.weapon.length;
  }

  /**
   * 起手距离。**必须跟着锤长一起变。**
   *
   * ATTACK_RANGE 3.8 和那些 reach 是配套定的（起手要比够得到的距离
   * 稍小一点，否则挥出时玩家已经走出去了）。锤子变长之后只改 reach
   * 不改这个，Boss 会明明够得着却还往前走 —— 一路走到 3.8m，
   * 也就是**走进玩家怀里再抡**，那既不合理也让走位失去意义。
   *
   * 保持原来的比例：起手距离 / 下劈距离 = 3.8 / 4.2 ≈ 0.905。
   */
  #attackRange() {
    if (!this.weapon) return ATTACK_RANGE;
    return this.#reachOf(MOVES.slam) * (ATTACK_RANGE / MOVES.slam.reach);
  }

  /**
   * 这个 Boss 的实际起手距离（米）。**自动走位要读它**。
   *
   * ── 为什么必须暴露出来 ──
   * autopilot 第一版把理想交战距离写成常量 4.3。实测下来两个人稳定在
   * **9.5 米**外互相看着 —— 因为 Boss 的起手距离是按它自己的锤长反推的
   * （#attackRange，放大后约 7 米），它走到 7 米就停下不再靠近，
   * 而玩家退到 4.3 米……不对，是玩家**永远到不了** 4.3：Boss 停在 7 米，
   * 玩家想维持 4.3 就得主动贴上去，可 autopilot 的径向逻辑是
   * 「比理想远就靠近」—— 它确实在靠近，但 Boss 同时在后退式地站桩，
   * 两者叠加出一个谁也不动的平衡点。
   *
   * 根子��于**两个模块各自持有一份「该站多远」**，而那本来是同一个事实。
   * 现在只有一份：Boss 说了算，autopilot 读它。
   */
  get engageRange() {
    return this.#attackRange();
  }

  /** 谱面只在追逐/等待态能发起新招，不打断挥出或收招。 */
  get readyForScript() {
    return this.chartControlled && this.alive && this.state === "chase";
  }

  /**
   * 让谱面发起一招。`windup` 是音频时钟算出的“离重音还有几秒”。
   * `native` 表示使用这只 Boss 图鉴里的专属普攻，避免谱面复制图鉴清单。
   */
  startScriptedMove(moveKey, windup) {
    if (!this.readyForScript) return false;
    let move = moveKey === "native"
      ? MOVES[MOVE_BY_CLIP[this.spec.attack]]
      : MOVES[moveKey];
    if (moveKey === "bite" && !this.spec.spring) {
      move = MOVES[MOVE_BY_CLIP[this.spec.attack]];
    }
    if (!move) return false;
    this.stalk = 0;
    this.comboMove = null;
    this.#beginMove(move, { windup, scripted: true });
    return true;
  }

  play(name, fade = 0.22) {
    name = this.#resolveClip(name);
    const action = this.actions[name];
    /* 缺 clip 时退回 idle：动捕还没接完也要能跑通战斗逻辑。
       **必须判 name !== "idle"**，否则 idle 自己也缺失时会无限递归
       （play("idle") → 找不到 → play("idle") → …）—— 直接爆栈，
       而且现场看起来像「Boss 一加载就整个卡死」，很难联想到是这里。 */
    if (!action) {
      if (name === "idle" || this.motion === "idle") return;
      return this.play("idle", fade);
    }
    if (this.motion === name) return;

    const previous = this.motion ? this.actions[this.motion] : null;
    action.reset();
    action.setEffectiveWeight(1).play();
    if (previous && fade > 0) previous.crossFadeTo(action, fade, false);
    else if (previous) previous.stop();

    this.motion = name;
    this.group.userData.motion = name;
  }

  /**
   * 受击闪白：**整只**烧白。挨打的反馈必须覆盖全身，一闪即过，
   * 不会久到破坏配色。
   */
  setGlow(hex) {
    for (const m of this.mats) m.emissive.setHex(hex).add(AMBIENT_LIFT);
  }

  /**
   * 每帧把 emissive 定到该有的值。**受击闪白和起手预兆合并在这一处**，
   * 因为它们写的是同一个通道 —— 分成两个方法各写一次的话，
   * 后调用的那个会把前一个覆盖掉，表现是「起手时挨打不闪白」
   * 或者「闪白期间预兆消失」，取决于调用顺序。优先级明确写出来：
   * 受击 > 预兆 > 底光。
   */
  /**
   * 弹簧头每帧的伸长量。
   *
   * ── 伸长跟的是**招式进度**，不是时间 ──
   * 一次咬击横跨 windup(1.25s) → strike(0.34s) → recover(1.15s) 三个状态，
   * 而弹簧曲线是一条从 0 到 1 的连续曲线。所以要把三段的时间拼成一个进度：
   *
   *   压缩段 = windup 的进度         → 曲线 0 ~ 0.55
   *   弹出段 = strike 的进度         → 曲线 0.55 ~ 0.7
   *   回弹段 = recover 的进度        → 曲线 0.7 ~ 1
   *
   * 三段各自归一化再映射，而不是用一个全局计时器 —— 因为收招时长是
   * **动态的**（要够根位移曲线走完，见 recover 分支），全局计时器会漂。
   *
   * 不是咬击的时候（走路、待机、别的招）弹���缓缓回到 0：
   * 直接置 0 会让脖子在切状态那一帧「啪」地弹回去。
   */
  #stepSpring() {
    if (!this.spring?.ok) return;

    /* 调试锁定：看片脚本用它把弹簧钉在某个伸长量上（scripts/shoot-spring.mjs）。
       不锁的话每帧都会被状态机拉回 0 —— 而等 Boss 自己起手在软件光栅下
       要好几分钟，还撞不准阶段。 */
    if (this.springHold != null) {
      this._springValue = this.springHold;
      this.spring.apply(this.springHold);
      return;
    }

    let want = 0;
    if (this.move?.spring) {
      const total = this.windupTotal || 1;
      if (this.state === "windup") {
        // 起手 = 压缩段。timer 从满递减，所以进度是 1 − timer/total
        want = springCurve(0.55 * (1 - this.timer / total));
      } else if (this.state === "strike") {
        want = springCurve(0.55 + 0.15 * (1 - this.timer / T_STRIKE));
      } else if (this.state === "recover") {
        /* 收招时长是动态的（见 recover 分支的 Math.max），所以拿
           recoverTotal 当分母而不是 T_RECOVER —— 用常量的话根位移长的
           招式会在弹簧还没回弹完时就切到 chase，脖子僵在半伸状态。 */
        const rt = this.recoverTotal || T_RECOVER;
        want = springCurve(0.7 + 0.3 * (1 - this.timer / rt));
      }
    }

    /* 阻尼跟随而不是直接赋值：状态切换那一帧曲线是跳变的
       （比如被打断时从 −1 直接回 0），直接赋值会「啪」一下。
       35 的系数在 60fps 下约 3 帧收敛，快到看不出延迟，
       又足够吃掉跳变。 */
    const k = 1 - Math.exp(-35 * this._springDt);
    this._springValue += (want - this._springValue) * k;
    this.spring.apply(this._springValue);
  }

  #syncEmissive() {
    if (this.flash > 0) {
      this.setGlow(FLASH);
    } else if (this.state === "windup") {
      /* ── 起手红光**随逼近而增亮**，这是玩家唯一能读到的提示 ──
       * 用户明确要"敌人招式预警的感觉"而不是屏幕上弹按键图标。
       * 恒定亮度只能读出"它要打了"，读不出"就是现在"—— 而后者才是
       * 按下去的时机。所以从底光渐变到 WINDUP_DIM，再往上超一档。
       *
       * 曲线是二次的（和 director.tell 同一条理由）：线性均匀变亮，
       * 玩家读不到那一下"陡然亮起"。 */
      const p = this.windupTotal > 0
        ? Math.max(0, Math.min(1, 1 - this.timer / this.windupTotal))
        : 1;
      const k = p * p;
      for (const m of this.mats) {
        m.emissive.copy(BODY_LIFT).lerp(WINDUP_DIM, Math.min(1, k * 1.35));
      }
    } else {
      const glow = statusGlow(this);
      if (glow) this.setGlow(glow);
      else for (const m of this.mats) m.emissive.copy(BODY_LIFT);
    }
  }

  /**
   * 挑下一招。
   *
   * 按距离选，不是纯随机：远了用冲锋贴上来，近了在下劈和横扫之间挑。
   * 「Boss 会针对你的站位换招」是压迫感的一部分 —— 纯随机读起来像在抽卡。
   */
  pickMove(distance, rand) {
    /* 只有祭主有全部三招（它是第一个做完的，动捕素材是为它拍的）。
       其余七个每人一条普攻 —— 你要的是「idle / walk / 普通攻击就够」，
       所以这里先按 spec.attack 取那一条。
       **不能退回 MOVES.slam 当默认**：Boss 的 GLB 里只烘了自己那一条，
       取别的会 play() 到不存在的 clip，退化成播 idle 挥空。 */
    /* ── 齿轮佝：横扫 ⇄ 弹簧咬击 ──
     * 它**有两招**（其余六个只有一条普攻），因为两招共用同一条 b_sweep
     * 动作 —— 咬击的躯干动作就是横扫，真正不同的是弹簧头（springhead.js）。
     * 免费拿到一招，而且这一招读起来和横扫完全不同：
     *   横扫  宽扇形，站侧面没用，只能后撤
     *   咬击  一条直线，站侧面完全安全
     * 于是"往哪躲"每次都要重新判断，而判断的依据是**脖子有没有在压缩**。
     * 这就是这场 Boss 战的全部玩法。
     *
     * 近了咬（弹簧探不了那么近，压缩空间不够）—— 反过来：
     * 远了才咬，近了横扫。距离本身成了招式的预告。 */
    /* ── 远了就冲，**所有 Boss 都能冲** ──
     *
     * 这一支原来只给祭主，别的 Boss 拿不到 —— 实测的后果是
     * 「怪也就会在中间定住不动，甚至不会突进」（用户原话）。
     * 量出来的数字更难看：
     *   横扫/咬击的根位移 0.26m，冲锋 2.51m
     *   一个攻击循环 2.74s 里只有挥出那 0.34s 在动 = **12%**
     * 也就是说 88% 的时间两个人在互相看着。
     *
     * 冲锋能给所有 Boss 用的关键在于：**它不需要专属 clip**。
     * 位移由 root-motion 曲线驱动，动作播哪一条无所谓 ——
     * 没有 b_charge 就用自己那条普攻，观感是「边挥边扑过来」，
     * 那正是要的东西。 */
    if (distance > this.#attackRange() * 1.15) return MOVES.charge;

    if (this.spec.spring) {
      return distance > this.#attackRange() * 0.72 ? MOVES.bite : MOVES.sweep;
    }

    const only = MOVES[MOVE_BY_CLIP[this.spec.attack]];
    if (this.spec !== BOSSES.altar) return only ?? MOVES.slam;

    // 祭主：按距离选，远了冲锋贴上来，近了在下劈和横扫之间挑
    if (distance > this.#attackRange()) return MOVES.charge;
    /* 祭主的两记近战交替，不允许连续抽到同一招。纯随机经常连出三次
       同一动作，玩家看到的是 AI 卡住，不是不可预测。 */
    return this.lastMeleeKey === "slam" ? MOVES.sweep : MOVES.slam;
  }

  #buildTelegraph() {
    const group = new THREE.Group();
    group.name = "boss-attack-telegraph";
    const material = new THREE.MeshBasicMaterial({
      color: 0xe0301e,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
    });
    const line = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), material);
    line.rotation.x = -Math.PI / 2;
    line.position.y = 0.035;
    group.add(line);
    group.visible = false;
    this.group.add(group);
    this._telegraphMesh = line;
    this._telegraphMaterial = material;
    return group;
  }

  #stepTelegraph() {
    const group = this.telegraph;
    const mesh = this._telegraphMesh;
    const mat = this._telegraphMaterial;
    if (!group || !mesh || !mat) return;
    const active = this.alive && this.state === "windup" && this.move;
    group.visible = Boolean(active);
    this.group.userData.telegraphVisible = Boolean(active);
    if (!active) {
      mat.opacity = 0;
      this.group.userData.telegraphOpacity = 0;
      this.group.userData.telegraphWidth = 0;
      this.group.userData.telegraphLength = 0;
      return;
    }
    const p = this.windupTotal > 0
      ? THREE.MathUtils.clamp(1 - this.timer / this.windupTotal, 0, 1)
      : 1;
    const dash = Boolean(this.move?.dash || this.move?.spring || this.move?.key === "slam");
    const length = this.move?.dash
      ? Math.max(8, Math.min(18, this.dashLen || this.move?.dash?.max || 17))
      : Math.max(4.5, this.#reachOf(this.move));
    const width = dash ? Math.max(0.65, this.bodyRadius * 0.72)
      : Math.max(2.8, length * Math.sin(this.move?.half ?? 0.8) * 1.35);
    /* telegraph 挂在 boss.group 下，因此这里必须是局部坐标；group 自己已经
       带着 Boss 的世界位置和 yaw。重复写世界坐标会把它平移/旋转两遍。 */
    group.position.set(0, 0, 0);
    group.rotation.y = -this.yawOffset;
    mesh.position.z = length * 0.5;
    mesh.scale.set(width, length, 1);
    mat.opacity = (0.07 + p * p * 0.34) * (0.84 + Math.sin(p * 18) * 0.16);
    this.group.userData.telegraphOpacity = mat.opacity;
    this.group.userData.telegraphWidth = width;
    this.group.userData.telegraphLength = length;
  }

  /** 统一进入起手。远距冲锋和近距普攻必须走同一套初始化。 */
  #beginMove(move, { windup = null, scripted = false } = {}) {
    this.move = move;
    this.state = "windup";
    const baseWindup = this.move.windup ?? T_WINDUP;
    this.timer = Number.isFinite(windup) ? Math.max(0.24, windup) : baseWindup;
    this.windupTotal = this.timer;
    this.scriptedMove = scripted;
    this.windowOpened = false;
    this.struck = false;
    this.play(this.move.clip);
    /* 谱面起手的动作进度会在 update() 里按音频时钟直接定位。
       这里先把旧的步速恢复成 1，防止同一 action 继承 walk 或上一招的速度。 */
    const action = this.actions[this.motion];
    if (action) action.timeScale = 1;
    this.moveOrigin.copy(this.position);
    this.moveYaw = this.yaw;
    this.moveTime = 0;
    this.attackSerial += 1;
    this.group.userData.scriptStrikeSerial = null;
    this.group.userData.scriptStrikeErrorSeconds = null;
    if (move?.key !== "charge") this.lastMeleeKey = move?.key ?? null;
  }

  /**
   * @param onWindow 起手推进到防御窗口时调一次：(move, secondsToImpact)。
   *                 演出层（director.js）拿它开窗口。可以不传。
   */
  update(dt, target, stage, rand, onStrike, onWindow, scriptTimeToHit = null) {
    if (!this.alive && this.state === "dead") return;

    this.mixer.update(dt);
    // 弹簧的阻尼要知道这一帧多长。dt 为 0（顿帧）时不推进，和动画一致
    this._springDt = dt;
    const syncScriptedWindup = this.scriptedMove && this.state === "windup"
      && Number.isFinite(scriptTimeToHit);
    if (syncScriptedWindup) {
      /* 起手直接读 Conductor 的剩余时间，不读慢镜头缩放过的 dt。
         否则防御窗一开，director 把画面放慢到 0.82，Boss 也会跟着慢，
         最终音乐已经到拍线、锤子还在半空。 */
      this.timer = Math.max(0, scriptTimeToHit);
      const baseWindup = this.move?.windup ?? T_WINDUP;
      const progress = this.windupTotal > 0
        ? THREE.MathUtils.clamp(1 - this.timer / this.windupTotal, 0, 1)
        : 1;
      const action = this.actions[this.motion];
      if (action) {
        action.time = Math.min(action.getClip().duration, baseWindup * progress);
        /* 单写 action.time 不会立刻重算骨骼；0 步进只求值，不推进时间。 */
        this.mixer.update(0);
      }
    } else {
      this.timer -= dt;
    }
    this.flash = Math.max(0, this.flash - dt);
    this.poise.update(dt);

    /* 击退衰减。
       招式期间**必须同时推 moveOrigin** —— #stepRootMotion 是从 moveOrigin
       重算位置的，只推 position 的话下一帧就被算回去，表现是
       「Boss 冲锋时怎么打都推不动」。推基准点才能让两者叠加。 */
    const px = this.push.x * dt;
    const pz = this.push.z * dt;
    this.position.x += px;
    this.position.z += pz;
    this.moveOrigin.x += px;
    this.moveOrigin.z += pz;
    this.push.multiplyScalar(Math.max(0, 1 - dt * 6));

    const dx = target.x - this.position.x;
    const dz = target.z - this.position.z;
    const distance = Math.hypot(dx, dz);
    const toTarget = Math.atan2(dx, dz);

    switch (this.state) {
      case "spawn":
        if (this.timer <= 0) {
          this.state = "chase";
          this.play("idle");
        }
        break;

      case "chase": {
        // 转向有速度上限：3.6 米的东西瞬间转身会读成瞬移
        this.yaw = turnToward(this.yaw, toTarget, dt * 2.2);
        const attackRange = this.#attackRange();
        if (this.stalk > 0) {
          /* ── 远距也要先游走，再突进 ──
           * 旧顺序先判断 distance > attackRange，于是 stalk 在远处根本不减；
           * 更致命的是 Boss 必须一路走进普通攻击圈后才会 pickMove，
           * `distance > attackRange * 1.15 → charge` 成了永远到不了的死分支。
           *
           * 现在收招后先横移蓄势 0.9~2.1s：近处纯切向，远处带少量逼近。
           * 这段是玩家持续跑射的窗口，也是镜头建立远景的时间。 */
          this.stalk -= dt;
          const step = this.speed * combatMoveScale(this) * 0.72 * dt;
          const inward = distance > attackRange * 1.35 ? 0.24 : 0;
          this.position.x += Math.cos(this.yaw) * step * this.stalkDir
            + Math.sin(this.yaw) * step * inward;
          this.position.z += -Math.sin(this.yaw) * step * this.stalkDir
            + Math.cos(this.yaw) * step * inward;
          this.play("walk");
          this.#syncWalkRate();
        } else if (this.chartControlled) {
          /* 等谱面的空拍也保持交战姿态：太远就小幅逼近，进入射程后横移。
             这一支只管走位，绝不自己 #beginMove，出招权只留给 chart.js。 */
          const inward = distance > attackRange * 1.02 ? 0.62
            : distance < attackRange * 0.68 ? -0.26 : 0;
          const side = inward === 0 ? this.stalkDir * 0.34 : this.stalkDir * 0.16;
          const step = this.speed * combatMoveScale(this) * 0.62 * dt;
          this.position.x += (Math.sin(this.yaw) * inward + Math.cos(this.yaw) * side) * step;
          this.position.z += (Math.cos(this.yaw) * inward - Math.sin(this.yaw) * side) * step;
          this.play("walk");
          this.#syncWalkRate();
        } else if (distance > attackRange * 1.35) {
          /* 真正从远处起冲。不能等走进 attackRange 再 pickMove —— 到那时
             已经没有突进空间了，之前“有 charge 代码但实机从不突进”就在这里。 */
          this.#beginMove(MOVES.charge);
        } else if (distance > attackRange) {
          const step = this.speed * combatMoveScale(this) * dt;
          this.position.x += Math.sin(this.yaw) * step;
          this.position.z += Math.cos(this.yaw) * step;
          this.play("walk");
          this.#syncWalkRate();
        } else {
          this.#beginMove(this.pickMove(distance, rand));
        }
        break;
      }

      case "windup":
        if (combatAttackScale(this) <= 0) {
          this.state = "stagger";
          this.scriptedMove = false;
          this.comboMove = null;
          this.timer = Math.max(0.18, this.statuses.get("silence")?.time ?? this.statuses.get("shock")?.time ?? 0.18);
          this.play("hurt", 0);
          break;
        }
        // 起手期间仍然缓慢转向：玩家绕后不该完全免疫
        this.yaw = turnToward(this.yaw, toTarget, dt * 0.9);
        /* 起手段还没开始位移，所以基准朝向跟着转 ——
           **不同步的话**冲锋会朝着「按下起手那一瞬间」的方向冲，
           而模型已经转向玩家了，表现是「面朝你、却斜着冲过去」。 */
        this.moveYaw = this.yaw;
        this.moveOrigin.copy(this.position);
        /* ── 防御窗口 ──
         * 起手推进到 WINDOW_OPEN（62%）时通知一次演出层。**只通知一次** ——
         * windowOpened 闩住，否则每帧都会重开窗口、把倒计时刷回满，
         * 玩家永远按不出 perfect（那一档要的正是"剩余时间很短时按下"）。
         *
         * 这里传的是**剩余秒数**，不是进度 —— 演出层要的是"还有多久挨打"，
         * 而那个量将来会由拍点给出（见 director.js 文件头）。
         * 换成音乐驱动时只有这一处调用要改。 */
        if (!this.windowOpened && this.windupTotal > 0
            && this.timer <= this.windupTotal * (1 - WINDOW_OPEN)) {
          this.windowOpened = true;
          onWindow?.(this.move, this.timer + T_STRIKE * 0.5);
        }
        if (this.timer <= 0) {
          /* 实机校验读这两个值：它们记录“真正从 windup 进 strike”那一帧
             离谱面重音还差几秒。比外部每 16ms 轮询 state 更可靠，后者可能采到
             strike 中段，把采样延迟误报成音乐偏移。 */
          this.group.userData.scriptStrikeSerial = this.scriptedMove ? this.attackSerial : null;
          this.group.userData.scriptStrikeErrorSeconds = this.scriptedMove
            && Number.isFinite(scriptTimeToHit) ? scriptTimeToHit : null;
          this.state = "strike";
          this.timer = T_STRIKE;
          this.moveTime = 0;   // 位移从挥出这一刻开始计时
          /* ── 冲刺距离在**这一刻**锁定 ──
           * 必须是现在：起手段 Boss 还在转向对准玩家，而冲刺是一条直线，
           * 早锁会冲向玩家一秒前站的地方。晚锁（每帧重算）则变成追踪导弹，
           * 玩家横向绕怎么都甩不掉 —— 那既不公平也不好看。
           * 锁在挥出这一帧：方向已经对准，之后玩家有整段冲刺的时间躲开，
           * 而「看它冲过来、往侧面让」正是这一招要的玩法。 */
          const dash = this.move?.dash;
          if (dash) {
            this.dashLen = THREE.MathUtils.clamp(
              distance - dash.gap, dash.min, dash.max);
            this.dashDone = false;
            this.dashHit = false;
          } else {
            this.dashLen = 0;
          }
        }
        break;

      case "strike":
        // 挥出段开始吃根位移：冲锋的推进就发生在这里
        this.moveTime += dt;
        this.#stepRootMotion();
        /* ── 冲刺是**扫掠判定**，不是那一帧判一次 ──
         * 别的招式在挥出瞬间判一次是对的：锤子扫过去就那一下。
         * 但冲刺要横跨十几米，命中发生在**途中撞上玩家的那一刻**。
         * 沿用「struck 闩住只判一次」的话，起跳那一帧玩家还在 15 米外，
         * 判定必然落空，然后它穿过玩家冲到终点 —— 一个撞不到人的冲撞。
         * 所以整段每帧测一次，撞到就结算并**立刻收招**（撞上了就该停）。 */
        if (this.move?.dash?.sweep && !this.dashHit) {
          const hitR = this.bodyRadius + 0.9;   // 躯干半径 + 玩家半径余量
          if (distance <= hitR) {
            this.dashHit = true;
            onStrike?.(Math.round((this.move.damage ?? 20) * this.damageScale), this.move);
            /* 撞上了就停在这，别继续穿过去。
               把 dashLen 改成**已经走过的距离** —— #stepDash 取
               min(dashLen, travelled)，于是下一帧起位置就钉在撞击点。
               只置 dashDone 是不够的：那只让状态机退出 strike，
               位移仍然会在 recover 段继续走完剩下的路。 */
            this.dashLen = Math.hypot(
              this.position.x - this.moveOrigin.x,
              this.position.z - this.moveOrigin.z);
            this.dashDone = true;
          }
        }
        if (!this.struck && !this.move?.dash) {
          this.struck = true;
          const half = this.move?.half ?? Math.PI / 3;
          /* ── 弹簧咬击的判定上限**不受 STRIKE_RANGE 约束** ──
           * 那个 5.2 米的闸门是给臂展类招式立的（防止「6 米外起手然后
           * 挥空」，见 ATTACK_RANGE 的注释）。弹簧咬击够得远不是数值虚标，
           * 是脖子真的伸出去了 —— 玩家在画面上看得见那颗头飞过来。
           * 拿臂展的闸门去卡它，会出现「头明明咬到了却没伤害」。 */
          const cap = this.move?.spring ? (this.move.reach ?? STRIKE_RANGE) : STRIKE_RANGE;
          const reach = Math.min(this.#reachOf(this.move), cap);
          const delta = Math.abs(angleDelta(this.yaw, toTarget));
          if (distance <= reach && delta <= half) {
            onStrike?.(Math.round((this.move?.damage ?? 20) * this.damageScale), this.move);
          }
        }
        /* ── 冲刺**跑完才收招**，不看 timer ──
         * T_STRIKE 是 0.34 秒，而一次 17 米的冲刺要 1.4 秒。
         * 按 timer 退出的话，位移会被切到 recover 段继续走 ——
         * 那一段是玩家的输出窗口，Boss 却还在全速飞行，读起来是
         * 「它一边硬直一边撞过来」。冲刺跑完（或撞上人）才算挥完。 */
        if (this.move?.dash ? this.dashDone : this.timer <= 0) {
          this.state = "recover";
          /* 收招至少要够把根位移曲线走完，否则位移会被截断
             （比如 b_charge 曲线 2.8s，而 strike 只有 0.34s）。取「曲线剩余」
             和 T_RECOVER 的较大者。
             **冲刺不吃这一条** —— 它的位移已经在 strike 段跑完了，
             再按曲线延长收招只会让它多僵住两秒。 */
          if (this.move?.dash) {
            this.timer = T_RECOVER;
          } else {
            const curve = rootMotion[this.move?.clip];
            const total = curve?.samples?.length ? curve.samples.length / (curve.fps ?? 30) : 0;
            this.timer = Math.max(T_RECOVER, total - this.moveTime);
          }
          // 弹簧的回弹段拿它当分母（收招长度是动态的，见 #stepSpring）
          this.recoverTotal = this.timer;
          /* 跨场冲锋负责把距离压缩，近战负责兑现压缩后的威胁。
             齿轮佝命中后接横扫、被横向躲开后接直线弹簧咬，玩家能从
             冲锋结果预读下一招；祭主则让下劈/横扫交替。 */
          if (this.move?.key === "charge" && !this.scriptedMove) {
            const after = Math.hypot(target.x - this.position.x, target.z - this.position.z);
            if (after <= this.#attackRange() * 1.5) {
              if (this.spec.spring) {
                /* 齿轮佝不能永远循环“冲锋→同一条直线咬击”。横切躲掉一次
                   冲锋后，下一轮分别用直线 bite 与宽 sweep 交替兑现压力：
                   前者逼横移，后者惩罚一直往同一侧跑，玩家才需要读招。 */
                this.comboMove = this.lastMeleeKey === "bite" ? MOVES.sweep : MOVES.bite;
              } else if (this.spec === BOSSES.altar) {
                this.comboMove = this.lastMeleeKey === "slam" ? MOVES.sweep : MOVES.slam;
              } else {
                this.comboMove = MOVES[MOVE_BY_CLIP[this.spec.attack]] ?? MOVES.slam;
              }
            } else {
              this.comboMove = null;
            }
            /* 冲锋自己的动作在 strike 段已经完整跑完，接招时不需要再僵
               1.15 秒。原值会让疾跑玩家在收势期间横移六米，把已选好的
               追击招在 recover 末尾又取消。短顿一下读出惯性，然后立刻起手。 */
            if (this.comboMove) {
              this.timer = Math.min(this.timer, 0.32);
              this.recoverTotal = this.timer;
            }
          }
        }
        break;

      case "recover":
        /* 收招段**必须继续推进**。曲线在挥出段还没走完（b_charge 85 帧 ≈ 2.8s，
           而 strike 只有 0.34s），停在这里位移会卡在半路；
           更糟的是下一帧 chase 分支接管位置，Boss 会瞬移回起点。
           冲刺在 strike 段就跑完了（dashDone），#stepDash 会把它钉在终点，
           所以这里照调无妨。 */
        this.moveTime += dt;
        this.#stepRootMotion();
        if (this.timer <= 0) {
          const followup = this.scriptedMove ? null : this.comboMove;
          this.comboMove = null;
          this.scriptedMove = false;
          if (followup && distance <= this.#attackRange() * 2.2) {
            /* 不插 idle、不插随机游走：冲锋收势直接接近战起手。
               仍然完整经过 windup，所以招式有预警，也保留闪避窗口。 */
            this.#beginMove(followup);
            break;
          }
          this.state = "chase";
          this.play("idle");
          /* 收招结束 → 游走一段再出下一招。**每次换边** ——
             总往一个方向绕会读成"它在跑圈"，换边才像在找角度。
             时长带随机：固定节奏几轮之后玩家会开始数拍子。 */
          this.stalk = STALK_MIN + rand() * (STALK_MAX - STALK_MIN);
          this.stalkDir = rand() < 0.5 ? -1 : 1;
        }
        break;

      case "stagger":
        if (this.timer <= 0) {
          this.state = "chase";
          this.play("idle");
        }
        break;

      case "dying":
        if (this.timer <= 0) this.state = "dead";
        break;
    }

    // 受击闪白 + 起手预兆 + 底光，合并在一处按优先级定（见 #syncEmissive）
    this.#syncEmissive();
    /* ── 弹簧头 ──
     * **必须在这里**，也就是 mixer.update() 之后。mixer 每帧把骨骼的
     * position 采样回 clip 里的值，在它之前写伸长会被立刻覆盖 ——
     * 不报错、看起来就是「弹簧代码没效果」。
     * （同款坑在文件头记过：手写的 bone.scale 被 preset 动作的
     *   恒等 scale 轨道吃掉。） */
    this.#stepSpring();

    /* 复用场景的碰撞与地面，于是免费获得「被柱子挡住」「站在阶梯上」。
       groundHeightRaw 必须是**无平滑**的那个版本 —— groundHeightAt 的
       平滑状态存在闭包里，给 Boss 调用会污染玩家的高度。 */
    const beforeX = this.position.x;
    const beforeZ = this.position.z;
    stage?.resolve(this.position, BODY_RADIUS);
    /* 碰撞的修正量也要吸收进 moveOrigin，理由同击退：不吸收的话
       冲锋撞墙时，resolve 每帧把它推出来、根位移每帧又把它算回墙里，
       两者对冲，Boss 会贴着墙高频抖动。 */
    this.moveOrigin.x += this.position.x - beforeX;
    this.moveOrigin.z += this.position.z - beforeZ;
    this.position.y = stage?.groundHeightRaw(this.position.x, this.position.z) ?? 0;

    this.group.position.copy(this.position);
    this.group.rotation.y = this.yaw + this.yawOffset;
    this.#stepTelegraph();

    /* 巨锤跟手。**必须在这里，不能更早** —— 它读的是两只手的世界坐标，
       而世界坐标要等 mixer 摆完骨骼、且 group 的位移和旋转都写完之后
       才是这一帧的真值。放在 mixer.update 后面但 group.position 前面，
       锤子会稳定地落后一帧（Boss 走动时看得出来锤在拖）。 */
    this.group.updateWorldMatrix(false, true);
    this.weapon?.update();

    // 验证脚本从这里读状态机（scripts/verify-boss.mjs）
    this.group.userData.state = this.state;
    this.group.userData.hpRatio = this.hpRatio;
    /* 也把图鉴里的目标数值暴露出去。判据**不能写死 3.6** ——
       八个 Boss 的 height 各不相同（3.3~4.1），拿一个常量去比会把
       正确的 arena(3.4) 判成「压迫感不够」。 */
    this.group.userData.targetHeight = this.spec.height;
    this.group.userData.bossName = this.spec.name;
  }

  /**
   * 按招式进度推进根位移。
   *
   * 从**起点重算**而不是每帧累加：累加会攒浮点误差，而且招式被打断时
   * 没法干净停下。重算是幂等的 —— 同一个 t 调用多少次结果都一样。
   *
   * 曲线的 forward/lateral 是**模型自身坐标系**的前/侧，所以要按招式
   * 起手那一刻的朝向旋到世界系。用起手朝向而不是当前朝向：招式播到一半
   * Boss 不该再转向（起手就是承诺），拿当前朝向会让位移跟着镜头漂。
   */
  /**
   * 让走路动画的播放速度匹配实际移动速度，否则脚打滑。
   *
   * ── 数字 ──
   * 动捕出的 walk 自身步幅是 0.40~0.43 模型单位 / 1.63s，
   * 乘 modelScale（3.3~4.1）后是 **0.8~1.1 m/s**；
   * 而 run.bossStats() 给的移动速度是 **2.0~3.4 m/s** —— 快了 2~3 倍。
   * 不修的话 Boss 是「以三倍速滑行、腿慢悠悠地迈」，
   * 这正是管线文档说的「动作看起来很丑」最常见的真因。
   *
   * ── 为什么改 timeScale 而不是改移动速度 ──
   * 移动速度是**玩法参数**（要夹在玩家步行 1.9 和疾跑 5.4 之间，
   * 风筝才是个真选项），不能为了动画去改它。
   * 而 timeScale 同时缩放动画和它自身的步幅，接触关系不变 ——
   * 文档里「要改快慢改 timeScale」说的就是这件事。
   *
   * 夹在 [0.6, 2.6]：低于 0.6 会慢得像卡帧，高于 2.6 腿会糊成一片，
   * 那时宁可让它滑一点。
   */
  #syncWalkRate() {
    const action = this.actions[this.motion];
    if (!action) return;
    const curve = rootMotion[this.motion];
    const samples = curve?.samples;
    if (!samples?.length) return;

    const fps = curve.fps ?? 30;
    const last = samples[samples.length - 1];
    const stride = Math.hypot(last.forward ?? 0, last.lateral ?? 0) * this.modelScale;
    const duration = samples.length / fps;
    if (stride < 1e-4 || duration < 1e-4) return;

    const animSpeed = stride / duration;      // 动画自身的世界步速 m/s
    action.timeScale = THREE.MathUtils.clamp(this.speed / animSpeed, 0.6, 2.6);
  }

  /**
   * 冲刺位移。**程序化，不查动捕曲线** —— 理由见 MOVES.charge。
   *
   * ── 为什么是「距离 → 时间」而不是「时间 → 距离」──
   * 动捕曲线是一条固定长度的轨迹：不管玩家在 5 米还是 18 米外，
   * 它都只走那 2 米。而冲锋的语义是「**冲到玩家跟��**」，位移量
   * 必须由开打那一刻的距离决定。
   * 所以 windup 结束时锁定一个 dashLen，然后按恒定速度走完它。
   *
   * ── 速度曲线：先加速，后段吃满 ──
   * 匀速冲刺读起来像被拖着走（那正是原来那条曲线的毛病）。
   * 前 22% 用二次加速，之后满速 —— 起步那一下的加速度才是「扑」的观感。
   */
  #stepDash() {
    const d = this.move?.dash;
    if (!d || !this.dashLen) return false;
    /* 加速段占的距离比例。整段用 ease-in 的话末端会拖，
       而末端正是要命中的那一下，必须干脆。 */
    const RAMP = 0.22;
    const total = this.dashLen;
    const cruise = d.speed;
    /* 加速段：平均速度是巡航的一半，所以走完 RAMP 段耗时加倍。 */
    const rampLen = total * RAMP;
    const rampTime = (rampLen * 2) / cruise;
    let travelled;
    if (this.moveTime <= rampTime) {
      const k = rampTime > 0 ? this.moveTime / rampTime : 1;
      travelled = rampLen * k * k;
    } else {
      travelled = rampLen + (this.moveTime - rampTime) * cruise;
    }
    this.dashDone = travelled >= total;
    const f = Math.min(total, travelled);
    this.position.x = this.moveOrigin.x + Math.sin(this.moveYaw) * f;
    this.position.z = this.moveOrigin.z + Math.cos(this.moveYaw) * f;
    return true;
  }

  #stepRootMotion() {
    // 冲刺自己算位移，不查曲线
    if (this.#stepDash()) return;

    const curve = rootMotion[this.move?.clip];
    if (!curve?.samples?.length) return;

    const fps = curve.fps ?? 30;
    const i = Math.min(curve.samples.length - 1, Math.floor(this.moveTime * fps));
    const s = curve.samples[i];
    if (!s) return;

    // 模型单位 → 世界米。漏掉这一步位移只有动画步幅的 1/3.6，脚会打滑
    const k = this.modelScale;
    const f = (s.forward ?? 0) * k;
    const l = (s.lateral ?? 0) * k;

    // 按起手朝向把「前/侧」旋到世界系
    const sin = Math.sin(this.moveYaw);
    const cos = Math.cos(this.moveYaw);
    this.position.x = this.moveOrigin.x + sin * f + cos * l;
    this.position.z = this.moveOrigin.z + cos * f - sin * l;
  }

  dispose() {
    this.mixer?.stopAllAction();
    this.weapon?.dispose();
    this.weapon = null;
    /* 弹簧圈是挂在骨骼父节点下的独立网格，不在 mats 里 ——
       不单独 dispose 的话，换关时几何和材质会漏。 */
    this.spring?.dispose();
    this.spring = null;
    if (this.telegraph) {
      this.telegraph.parent?.remove(this.telegraph);
      this._telegraphMesh?.geometry?.dispose();
      this._telegraphMaterial?.dispose();
      this.telegraph = null;
    }
    for (const m of this.mats) m.dispose();
    for (const p of this.plates) {
      p.parent?.remove(p);
      p.geometry?.dispose();
      p.material?.dispose();
    }
    this.plates.length = 0;
  }
}

/** 角度差，归一化到 (−π, π] */
function angleDelta(from, to) {
  let d = to - from;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}

/** 带速度上限的转向 */
function turnToward(from, to, maxStep) {
  const d = angleDelta(from, to);
  return from + THREE.MathUtils.clamp(d, -maxStep, maxStep);
}
