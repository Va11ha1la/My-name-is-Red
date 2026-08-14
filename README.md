# 机甲动作游戏 · 技术底座

## 🎮 [点击这里直接游玩公网版 →](https://my-name-is-red.pages.dev)

**推荐入口：** [打开《我的名字叫红》](https://my-name-is-red.pages.dev)

- 不需要公司内网，拿到链接后直接点击即可进入。
- 首次进入会加载约 200 MB 的模型、音频和特效资源，请等待预加载完成。
- 更新后如果浏览器仍显示旧版本，请按 `Ctrl + F5` 强制刷新。
- [跑酷地图](https://my-name-is-red.pages.dev/parkour) · [VFX 特效工作台](https://my-name-is-red.pages.dev/vfx-lab) · [动作工作台](https://my-name-is-red.pages.dev/motion-lab) · [武器预览](https://my-name-is-red.pages.dev/weapon-preview)

真骨骼蒙皮 + 动作混合 + 第三人称控制的完整 H5 动作游戏。当前包含线性战役、
杂兵与 Boss 战、摩托竞速、跑酷间章、技能树、战斗音效和多套技能特效工作台。

## 运行

```powershell
npm install
npm run dev
```

默认开发地址由 Vite 输出；本项目当前常用端口为 `http://127.0.0.1:5199/`。

环境要求：Node.js `20.19+` 或 `22.12+`，并安装 Git LFS。首次克隆后执行：

```powershell
git lfs install
git lfs pull
npm ci
```

## 部署

### 公网游玩链接（Cloudflare Pages）

当前线上地址：<https://my-name-is-red.pages.dev>

不受公司内网限制，任何人打开链接即可游玩。选它是因为免费方案里只有它能完整装下
本项目：单文件上限 25 MiB（本项目最大的 `mecha-bike-transform-operable.glb` 为
11 MB），总体积和访问流量都不设上限。相比之下 Netlify、Vercel 的免费额度是每月
100 GB 流量 —— 首次进入要拉约 200 MB 资源，折算下来只够五百人次。GitHub Pages
则不解析 Git LFS，模型会变成文本指针，游戏直接白屏。

更新线上版本：

```powershell
npm run build
npx wrangler pages deploy dist --project-name=my-name-is-red --branch=main
```

首次执行前需要 `npx wrangler login` 完成浏览器授权。每次部署都会生成一个带哈希
前缀的预览地址（形如 `https://<hash>.my-name-is-red.pages.dev`），而
`my-name-is-red.pages.dev` 始终指向 `main` 分支的最新一次部署。

`public/robots.txt` 屏蔽了搜索引擎抓取，所以链接不会被搜到，但**拿到链接的人都能
打开** —— 静态托管没有服务端校验，免费版也无法给 `pages.dev` 设访问密码。需要真正
的访问控制时，得换成带鉴权的托管方式。

部署前请确认 `dist/` 中没有超过 25 MiB 的文件，否则该文件会被平台拒绝：

```powershell
Get-ChildItem -Recurse dist -File | Where-Object Length -gt 26214400
```

### 公司内网临时试玩

在一台公司网络内可访问的电脑上构建并启动静态预览服务：

```powershell
npm ci
npm run build
npm run preview -- --host 0.0.0.0 --port 5199
```

同事访问 `http://<这台电脑的内网 IP>:5199/` 即可游玩。若访问不到，检查系统防火墙
是否允许 TCP 5199 端口。该方式适合试玩，终端关闭后链接会失效。

### 正式静态部署

```powershell
git lfs install
git clone <仓库地址>
cd <仓库目录>
git lfs pull
npm ci
npm run build
```

把生成的 `dist/` 整个目录发布到 Nginx、Apache、对象存储静态站点或公司内部静态托管。
服务器必须保留目录结构，并正确返回 `.glb`、`.mp3`、`.json`、`.js` 和 `.css` 文件。

项目中的模型、音频以及跑酷交接使用根路径（例如 `/models/...`、`/audio/...`、
`/parkour.html`），因此完整战役应部署在域名根目录，而不是 `/game/` 之类的子目录。
主游戏和 `parkour.html` 也应保持同源，否则浏览器的 `sessionStorage` 无法带回战役进度。

最小 Nginx 配置示例：

```nginx
server {
    listen 80;
    server_name _;
    root /srv/my-name-is-red/dist;
    index index.html;

    location / {
        try_files $uri $uri/ =404;
    }

    location ~* \.(js|css|glb|mp3|png|json)$ {
        expires 1h;
        add_header Cache-Control "public";
        try_files $uri =404;
    }
}
```

部署完成后重点检查：首页能结束预加载、普通战斗可进入、摩托关有专属 BGM 与引擎声、
`/parkour.html` 能打开并在结算后返回主战役。

如只需要单独发布跑酷关，可运行 `npm run build:parkour` 并发布 `dist-parkour/`；
完整战役不要使用这种拆分方式。

### MotionBricks 实时动作（实验）

另开一个终端启动本地推理桥：

```powershell
python -m pip install -r tools/motionbricks_bridge/requirements.txt
npm run motionbricks
```

第一次启动会从 `nvidia/GEAR-SONIC` 下载约 774 MB 的 `planner_sonic.onnx` 到
Hugging Face 用户缓存，不会放进前端产物。前端连接 `127.0.0.1:8765`；服务未启动时
会自动继续使用原有 GLB 动画。

## 操作

| 键 | 作用 |
|---|---|
| `W A S D` | 相机相对移动 |
| `Shift` | 疾跑 |
| 鼠标拖拽 / 触屏滑动 | 转视角 |
| `1`–`5` | 逐条试播 clip（idle / walk / run / slash / hurt） |
| `N` | NPR 后处理开关 |
| `B` | 骨架可视化 |
| `H` | 隐藏调试面板与提示 |
| `M` | 启用/停用 MotionBricks 实时姿态 |
| 按住 `Z / X / C / V / F / Q` | 僵尸 / 拳击 / 蹲行 / 潜行 / 受伤 / 惊恐风格 |
| `[` `]` | 微调模型朝向修正（见下） |

## 资产来源

角色是 Mivo 全链路产出的：

1. 参考图 → `image.nano-banana` 生成 A-pose 全身图（去掉武器、四肢摊开，否则图生 3D 会把剑和手臂焊成一块）
2. `tool.remove-background` 抠成透明底
3. `model3d.tripo` P1 图生 3D，20000 面
4. `tool.tripo-animation` 自动绑骨 —— **41 根骨，Tripo 自有命名，无指骨**

动作集是对同一个基础模型跑 5 次 `animate_rig` 得到的，因为骨架完全一致
（`scripts/check-skeletons.mjs` 逐骨比对过骨骼名、父子关系、rest 变换），
所以 clip 可以直接合并，**不需要 retarget**。

```powershell
node scripts/check-skeletons.mjs   # 骨架一致性（合并的前置条件）
node scripts/merge-clips.mjs       # 合并 5 条 clip → public/models/mecha.glb
node scripts/validate-glb.mjs      # 结构校验：偏移 / count / 时间轴 / 根位移
```

## 已知事项

- **模型朝向**：Tripo 输出的 forward 不保证是 -Z。若角色背对移动方向，用 `[` `]`
  现场校准，把 `character.modelYawOffset` 的值写回 `character.js` 的初始值。
- **clip 无根位移**（已校验），位移完全由代码驱动，两者不会打架。
- **预设动作带长起手和收势**：`slash` 6.6s、`hurt` 13.9s、`idle` 15.4s。当战斗动作用
  必须裁剪 —— 播放时调试面板的 `shot` 行会显示 `time/duration`，据此定区间，
  再用 `THREE.AnimationUtils.subclip` 在 `Animator.addClip` 之前切。
- **动作源是 24fps**（Tripo 预设），不是 30。
- **手指不会动**：骨架到 `Hand` 就结束了。千面动捕捕到的 40 根指骨数据因此无处可落。
- **NPR 的深度边缘**是最可能出问题的一环（依赖 EffectComposer 两个 buffer 共享
  DepthTexture）。看着不对就按 `N` 关掉，模型和动画本身不受影响。

## 结构

```
src/main.js         装配与主循环
src/character.js    模型加载、尺度归一化、移动积分、setIntent 接口
src/animator.js     locomotion 三档速度混合 + 一次性动作轨道
src/controller.js   键盘 / 鼠标拖拽 / 触屏摇杆
src/camera.js       第三人称越肩跟随
src/npr.js          黑白红后处理（三色化 + 五级量化 + 深度描边 + 纸噪）
src/debug.js        调试浮层
```

玩法层接入点是 `character.setIntent({ move, run, action })` 与
`character.setOverlay(fn)`（在 mixer 采样之后叠加骨骼旋转，用于二次夸张）。

### 幽灵行者跑酷关（独立页面 `parkour.html`）

独立部署的墙跑跑酷关，代码在 `src/parkour/`，dev 入口 `npm run lab:parkour`
（:5182），构建 `npm run build:parkour` → `dist-parkour/`，校验
`npm run parkour`（无头判定）、`npm run parkour:endless`（浏览器级无尽校验，
需先起 dev）+ `node scripts/verify-parkour-shots.mjs`（像素）。

**默认是无尽模式**：先完整跑完 276m 参考关卡（教学 + 逐帧还原视频，约 19.3 秒），
之后无缝续上程序生成段。规则（2026-08-14 用户拍板）：

- **血条**：HP 100，只扣不回 —— good 扣 3、miss/掉坑各扣 20、perfect 不回血；
  受伤后 1.2s 无敌（角色闪烁 + 整屏红闪 + 镜头打击）；HP 归零死亡，`R` 重来
- **跑到 1km 过关**；速度 14m/s 每 500m +1、封顶 20；休止从 20m 收到 10m 下限
- 墙-墙净距 ≥ 离墙落地距离 + 2m（先落地再进下一面墙，不会悬空撞上下一面）
- 生成是**确定性**的（固定种子）：R 重开跑的是同一条赛道，成绩可比

`C` 键循环三模式：无尽 → 参考（`?ref=1`）→ 荡链变体（`?swing=1`）。
无尽段的实现：`chart.js` 的 `createEndlessGenerator` 按乐句池规则生成谱面，
`track.js` 按 96m 分块随玩家推进建/收几何，判定层（距离轴 + course 数组）不变。

动作手感（2026-08-14）：滑铲 = 旧版动捕 m_slide **4.5×**（前摇约 0.3s；
跳跃滞空时除 ↓ 外不能切换动作，按 ↓ 是快速落地技巧）；墙跑 = m_wallrun
**6.25×** 循环（2.5× 实测"慢到爆炸"再乘 2.5）+ 按墙侧倾斜 30°（phantom
碰撞面按 `WALL_FOOT_OFFSET` 外退，脚底贴墙）；掉坑下落 = pk_vault。

摩托车过渡关同步接入血条：撞路障扣血（手 28 / 炮弹 18 / 激光 12），HP 归零
走败北流程（Enter 重打本关），HUD 骑车时也显示 HP。

## 关卡结构：线性 9 个可玩关卡

关卡表在 `src/campaign.js`，**顺序即难度曲线**。三类各司其职：

| 类型 | 数量 | 职责 |
|---|---|---|
| 杂鱼区 `mob` | 5 | 割草升级 —— 每关的 `teach` 字段写明这一关教哪几个键 |
| 驾驶过渡 `ride` | 1 | 炼狱机道，跑满里程后播离场演出 |
| 跑酷过渡 `parkour` | 1 | 幽灵行者，抵达终点后带着战役状态返回下一关 |
| Boss 战 `boss` | 2 | 电影级演出 |

```
node scripts/verify-campaign.mjs    # 关卡跳转、Boss 只在 Boss 关刷、自由模式
node scripts/verify-ride-outro.mjs  # 驾驶关的里程与离场演出
```

调试入口：

- `?level=b1` —— 从战役的某一关开始（id 见 `LEVELS`）
- `?scene=arena` —— **自由模式**，不走战役流程：八个 Boss 都会刷、
  `Alt+,` 翻到下一场景、`Alt+.` 回上一场景，打完不跳关。这是看资产用的
- 战役中 `Alt+,` 跳到下一可玩关，`Alt+.` 回上一可玩关；装载和入场走路期间也会记住按键
- `?seed=123` —— 只影响敌人站位和 Boss 选招，**不影响关卡顺序**

### 两个过渡区，各只出现一次

当前流程只保留前段的炼狱机道，并把中段改成幽灵行者跑酷。跑酷作为独立页面
运行，完成后会保留战役种子、成长与解锁状态并进入雪原碑林。原本终局前的
第三段驾驶关已取消；`l8` 只作为 `pending/cancelled` 占位兼容旧调试链接，
正常战役会从雪原碑林直接进入终章；第二场 Boss `b2` 仅保留旧调试链接。

- **炼狱机道**：`l3`，唯一的飙车关
- **幽灵行者**：`l6`，墙跑、滑铲、翻越组成的限长跑酷关

### 上一版是肉鸽，为什么拆掉

种子、洗牌袋、四选一祝福、每 5 层大场那套东西本身没问题，但和这个游戏
要的东西方向相反：随机房序意味着**任何一关都不能假设玩家已经会什么**，
而 5 个杂鱼区的全部职责就是按顺序教技能；Boss 战又要和配乐逐拍对齐，
随机遭遇下「第几拍出什么招」无从写起。旧实现存档在
`backup/run.js.roguelike-removed`。

## 电影镜头调度

分三层，**职责严格分开**——这是能把镜头调好的前提：

| 层 | 文件 | 管什么 |
|---|---|---|
| 镜头语言 | `src/cinema.js` | 机位放哪、看着谁、多长焦。**纯函数** |
| 触发时机 | `src/director.js` | 什么时候拍、判定分档、时间倍率 |
| 锁定跟随 | `src/camera.js` | Boss 战常锁敌人的第三人称机位 |
| 自动走位 | `src/autopilot.js` | 前后自动维持交战距离，左右留给玩家 |
| 驾驶离场 | `src/rideoutro.js` | 摩托关专用的抬镜→驶远→压黑 |

八个镜头（`SHOTS`）：贴脸擦身 `brush`、怼脸急推 `crash`、低角仰拍 `lowAngle`、
半圈环绕 `arc`、甩镜 `whipPan`、高位俯拍 `overhead`、过肩对峙 `overShoulder`、
弹簧咬击 `springBite`（齿轮佝专属）。

**四个触发点**，两类：

| 触发 | 镜头 | 谁触发的 |
|---|---|---|
| 完美防御 | `brush` | 玩家按对了 —— **奖励** |
| 完美防御 · 咬击 | `springBite` | 同上，招式专属 |
| 完美防御 · 冲锋 | `crash` | 同上，招式专属 |
| Boss 入场 | `lowAngle` | 战斗流程 —— **叙事** |
| Boss 被击杀 | `arc` | 同上 |

奖励类不该被叙事类抢掉（入场镜头不打断正在放的判定演出），唯一例外是击杀 ——
Boss 都死了，正在放的躲闪演出已经没有意义。

```
npm run cinema     # 几何体检：不穿地 / 不跳轴 / 构图在框内 / 无突变
npm run director   # 判定状态机 + 事件分镜（入场/击杀）
npm run lockon     # 浏览器实测：锁定 15 秒不丢目标、自动走位真的在绕
npm run damage     # 浏览器实测：没接住就掉血 → 掉光就败北
npm run shots      # 看片：每个镜头拍 4 张到 shots/cinema/
```

### Boss 战的镜头和走位

用户的要求是「移动全自动，玩家只管左右和闪避；镜头一直瞄着敌人」。两条分别落在：

**锁定**（`camera.setLock`）—— yaw 由「玩家→Boss」的方位角驱动，但**不是硬锁**：
鼠标仍能在 ±31° 内偏移（余光）。完全剥夺视角控制会晕，而且绕后时画面会疯狂旋转。
注视点落在两人连线上（偏向 Boss 0.34），两个人才都在画面里；距离和俯仰随
`spec.height` 变 —— 4.4m 和 5.3m 的 Boss 不该用同一个取景。

**自动走位**（`autopilot.js`）—— 前后自动，左右手动。这个分法不是随手切的：

| 招式 | 形状 | 怎么躲 |
|---|---|---|
| 下劈 `slam` | 窄扇形 | 站侧面 |
| 咬击 `bite` | 一条直线 | 站侧面 |
| 横扫 `sweep` | 宽扇形 | 只能后撤（而后撤是自动的） |

「往哪边绕」是玩家的决策，「离多远」不是。把不构成决策的那一半交给系统。

### 两个实测出来的坑

**1. 同一个事实存两份 = 谁也不动的平衡点。** 第一版 autopilot 写死理想距离
4.3 米，实测两人稳定在 **9.5 米**外互相看着 —— Boss 的起手距离是按自己的锤长
反推的（放大后约 7 米），它走到 7 米就停，而 autopilot 想去 4.3。现在只有一份：
Boss 说了算（`boss.engageRange`），autopilot 按比例贴上去。

**2. 不等加载揭幕的验证脚本会给出假报告。** `verify-lockon` 第一版漏了这一步，
量到的是加载画面背后那个还没开始跑的世界：Boss 在场、锁定已开，断言全部"通过"，
而截图是一张「准备战斗特效…」的黑屏 —— **一份 20/20 的假报告**。
加载期间预热占满帧，自动走位推不动，位置跨度自然接近 0。补上揭幕判据之后，
同一个指标从 1.85m 变成 4.37m。

无头验证跑在软件光栅上，五步预热的超时上限加起来 450 秒，所以有 `?nowarm=1`
（**只给验证脚本用**，真机上开会让首次使用每个特效都顿一下）。

### 关于无敌开关

`TEMP_PLAYER_INVINCIBLE` 曾经默认开着，于是「没接住就挨打」这条链路**从来没被
真正跑通过** —— 单测验的是 `consumeDodge()` 的返回值，那只证明状态机对，
不证明伤害真的落到血条上。现在默认关，`?god=1` 保留开关（调分镜时反复被打死很烦）。
`npm run damage` 实测了整条链路：站着不动 100 → 76，miss 计入统计，血掉光进败北态。

调镜头的循环是 **`Alt+1..7` 预览 → 改数 → 刷新**，或 `?cinema=brush` 进场直接放。
一秒一次迭代 —— 这正是 `cinema.js` 从 `director.js` 拆出来的全部理由。

### 三条硬规矩（都是实拍打出来的）

1. **机位写在「主体-目标连线」的基里，不写世界坐标。** 于是「在两人侧面
   2.4 米」这句话对任何一场战斗都成立。写世界坐标的镜头是一次性的。
2. **构图距离要算，不能写死。** `fitDistance()` 从跨度和视角反解。写死 2.4 米时，
   两人相距 4 米（正是 Boss 的攻击距离）玩家会**整个出画**（实测 0/25 帧在框内）。
   而且要同时按「横向跨度」和「Boss 身高 3.6 米」算两次取大的——
   点在框内不等于人在框内。
3. **跳轴由 `crossesAxis` 显式豁免。** `side` 的方向由开拍时相机在哪一侧决定
   （`makeContext`），不写死 ±1。环绕和俯拍天生跨轴，声明豁免；其余一律不许跨。

### 慢放和顿帧是两回事

顿帧（`show.stop`）把 dt **归零**，画面冻住——那是打击感，0.05 秒的「卡肉」。
慢镜头让画面**继续走但变慢**——那是分镜，1 秒多的「看清楚」。
混成一个东西的话，慢镜头会看起来像卡顿。倍率由**镜头自己**声明
（`SHOTS[].timeScale`），因为慢放是镜头语言的一部分，不是外挂的效果。

## 齿轮佝的弹簧头（第二场 Boss · `?level=b2`）

概念图（`tools/mocap/bosses/belfry-front.png`）里最抢眼的是那截**分节弹簧颈**——
面具挂在弹簧上从胸腔正面横伸出来，背后一枚巨齿轮。这是八个 Boss 里唯一有
独特机械结构的，所以它的战斗围绕弹簧设计。

```
npm run spring        # 曲线形状 / 骨骼不累加 / 压缩不穿模 / 招式表
npm run shots:spring  # 看片：压缩 → 弹出 → 回弹拍到 shots/spring/
```

### 弹簧为什么必须是程序化的

真人没有这个部位——动捕拍不到，重定向也补不出来（BVH 里 Neck 只有旋转，
没有「伸长」这个通道）。但骨架里**有**这几根骨头（`NeckTwist01/02` + `Head`），
而三条攻击 clip 只写了它们的 rotation。于是伸缩走**位移和缩放**这两个
clip 从不碰的通道，叠在动捕之上，两者永不打架。

这和 `scaleBones` 是同一条路子，区别只是那个静态、这个每帧在动。

### 弹簧就是这场战斗的预警

弹簧天生带压缩 → 蓄力 → 弹出 → 回弹四段，正好是起手、预警、命中、收招。
别的 Boss 靠动画节奏传达这四段，齿轮佝**在身体上直接画出来**——
玩家看到脖子在缩，就知道要弹了。这是「预警长在敌人身上而不是屏幕上」的
最好例子。

两招共用同一条 `b_sweep` 动作，读起来却完全不同：

| | 形状 | 怎么躲 |
|---|---|---|
| 横扫 `sweep` | 130° 宽扇形 | 只能后撤，站侧面没用 |
| 咬击 `bite` | 24° 一条直线 | 站侧面完全安全 |

**距离本身是招式的预告**：远了咬（弹簧要有压缩空间），近了横扫。

### 两个实测出来的数（不是推的）

1. **颈链生长方向 100% 纯 +Y**（`node scripts/probe-neck-axis.mjs`）。
2. **前倾符号只能实拍定。** rest pose 是纯 +Y，绕 X 正负转出来的两个方向
   对称，数据上分不出哪个朝前：

   ```
   PITCH = +1.36  → 前 −0.804  上 −1.544   头朝后下方，扎进地里
   PITCH = −1.22  → 前 +2.212  上 +0.684   头朝前上方  ← 对
   ```

   `shoot-spring.mjs` 每一步都打印「头相对颈根」的前/上分量，就是为了量这个。

### 压缩要按比例，不能减绝对量

第一版写 `rest.y + t * SHARE[i]`，压到底时头骨的 y 变成 **−0.047**——
缩到了颈根后面，头穿进胸腔。一节 0.04 的骨头减掉 0.45 当然会变成负数。
按比例缩（`rest.y * shrink`）就永远不会翻过去。

## 尚未实现

- **Conductor（音乐时钟）** —— 已写好 `src/conductor.js` + `src/chart.js`，
  但**没有接进主循环**（还没有曲子）。接进来时只需把 `boss.js` 里
  `onWindow()` 的触发时机从「起手进度 62%」换成「离命中拍还有多久」，
  `director.js` 和 `cinema.js` 一行都不用改——那正是分层的目的
- **还有两个镜头没挂触发点** —— `whipPan` / `overhead` / `overShoulder`
  做好了但没用上。候选时机：阶段转换、Boss 破防、玩家连续三次 perfect
- **齿轮佝的专属动作** —— 咬击目前借用 `b_sweep` 的躯干动作，弹簧头承担
  全部辨识度。要更好的话得按 `09-新增一个招式.md` 拍一段「猛地前扑咬」
  的真人视频重新动捕（约 10 分钟一个动作）
- BVH retarget 管线（`tools/mocap/out/ref-full.bvh` 已就位，映射表见计划文档）
- 足部锁定 IK
