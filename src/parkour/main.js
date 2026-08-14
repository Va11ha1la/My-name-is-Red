/**
 * 幽灵行者跑酷关 · 独立入口。
 *
 * ── 为什么是独立页面而不是塞进主游戏 ──
 * 用户明确要求"能单独部署到其他网址，避免冲突"。这一条带来的约束比
 * "多一个 html 文件"深得多，值得写下来：
 *
 *   1. **不 import src/main.js 的任何东西。** 那个文件 3300 行，装配着战役、
 *      Boss、法术、武器库、载具、导入技能四套 casting……全部会被打进这个包。
 *      跑酷关只需要角色 + 赛道 + 四个键。
 *   2. **不 import stage.js / campaign.js。** 同理。赛道几何是自己的
 *      （src/parkour/track.js），因为形状本来就不同（一条线 vs 一间房）。
 *   3. 共用的只有**真正共用的东西**：character.js（角色和动画）、
 *      wallrun.js（墙空间推导）、npr.js（三色渲染）、highway-props 的
 *      bakeGeometry（资产归一化）。这四样每一样都是"同一个事实"，
 *      抄一份的代价是漂移。
 *
 * 结果：这个页面的 JS 和主游戏几乎不重叠，两边可以各自部署、各自迭代，
 * 改主游戏的战斗不会把这一关刷坏 —— 那正是两个工作台各占一个端口的同一条理由。
 */

import * as THREE from "three";
import { loadCharacter } from "../character.js";
import { NprRenderer } from "../npr.js";
import { buildTrack, BUILD_AHEAD, PALETTE } from "./track.js";
import { ParkourRunner, PARKOUR_RUN_CLIP } from "./runner.js";
import { ParkourCamera, RUN_STEP_CAMERA } from "./camera.js";
import { ParkourRush } from "./rush.js";
import { ParkourAudio } from "./audio.js";
import {
  courseStats, PARKOUR_SWING_CHART, PARKOUR_ENDLESS_CHART,
  PARKOUR_MAX_HP, PARKOUR_DMG_FALL, ENDLESS_WIN_DISTANCE,
} from "./chart.js";
import { CAMPAIGN_HANDOFF_KEY } from "../campaign.js";
import "../style.css";

/** 终点里程的公里显示。1.5km 这类非整数不能走 toFixed(0)（会显示成 2km）。 */
const WIN_KM = (ENDLESS_WIN_DISTANCE / 1000).toFixed(1).replace(/\.0$/, "");

const view = document.getElementById("stage");
const loadingEl = document.getElementById("loading");
const hudEl = document.getElementById("pk-hud");
const judgeEl = document.getElementById("pk-judge");
const resultEl = document.getElementById("pk-result");
const rushEl = document.getElementById("pk-rush");
const hpEl = document.getElementById("pk-hp");
const hpFillEl = hpEl?.querySelector("i");
const damageEl = document.getElementById("pk-damage");
const parkourPageParams = new URLSearchParams(location.search);
const campaignMode = parkourPageParams.get("campaign") === "1";
const campaignReturnLevel = parkourPageParams.get("returnLevel") || "l7";
let campaignReturnScheduled = false;

const fail = (e) => {
  console.error(e);
  if (loadingEl) loadingEl.textContent = `出错：${e?.message ?? e}`;
};
window.addEventListener("error", (e) => fail(e.error ?? e.message));
window.addEventListener("unhandledrejection", (e) => fail(e.reason));

/* ----------------------------------------------------------------- 渲染器 */
const renderer = new THREE.WebGLRenderer({
  antialias: true,
  powerPreference: "high-performance",
  /* preserveDrawingBuffer: WebGL 默认在合成后清空绘制缓冲，这时用 2D canvas
     读回画布会得到一整块黑（scripts/verify-parkour-shots.mjs 实测踩过）。
     开这个属性让像素校验能读回上一帧 —— 代价是每帧多一次 buffer 保留，
     对这个演示页可忽略，主游戏没开，不受影响。 */
  preserveDrawingBuffer: true,
});
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
/* 这一关**不开阴影**。实测（probe-sun.mjs）：太阳阴影框必须跟着长赛道的
   赛道每帧移动，而移动的 shadow map 在软件光栅下整幅判定为"在阴影里" ——
   全场景只剩半球光，地面读成中灰，三色板直接废了。
   静态阴影框（主游戏的做法）只覆盖 ±24m，跑 30 米外就没影子了。
   这一关的观感由雾 + 自发光 + 剪影撑，阴影本来就是最不紧要的一层。 */
renderer.shadowMap.enabled = false;
renderer.toneMapping = THREE.NoToneMapping;
view.appendChild(renderer.domElement);

const scene = new THREE.Scene();
const follow = new ParkourCamera(innerWidth / innerHeight);
const audio = new ParkourAudio();

/* ----------------------------------------------------------------- 光照
 * 抄主游戏的三盏灯（半球 + 平行 + 红色补光），因为"和其他地图风格一样"
 * 是用户的明确要求，而 NPR 的量化档位是按这个光照标定的 —— 换一套光，
 * 同样的材质会落到不同的明度档，整关的色调就跑偏了。
 *
 * **唯一的改动是阴影框跟着角色走**（见 frame 里的 sun.position 更新）：
 * 赛道几百米长，静态阴影框要么撑到 800（贴图密度低到没有阴影），
 * 要么只覆盖开头（跑出去就没影子了）。
 */
/* 光强是**实测标定的，不是抄的**：主游戏的 2.1/1.15 在这台机器的
   物理光照模型下只给地板 ~0.42× 反照率（probe-sun.mjs 实测：太阳 2.1
   直照地板像素才 (88,85,80)），整条走廊读成中灰，三色板直接废了。
   这一关不开阴影（见 renderer 的注释），光全部来自这两盏，所以
   半球提到 2.2、太阳提到 3.2 —— 地板才能量到纸白档。 */
/* 半球光**不暖**（0xffffff 而不是主游戏的 0xf2efe9）：
   实测光调亮后，暖白让石材渲染成 (200,170,165)，r−max(g,b) 越过 NPR
   的留红阈值，整面灰墙被三色化染成红色 —— "黑白红"直接破板。
   中性白让石材读回纸灰，只有真红（墙面板自发光）才留红。 */
scene.add(new THREE.HemisphereLight(0xffffff, 0x181818, 1.8));

/* 平行光：只照亮，不投影。位置跟着角色走（见 frame），
   朝 +X 斜照 —— 走廊左侧墙（玩家墙跑的那面）被照亮，右侧墙背光变暗，
   两侧墙天然分出明暗，墙跑区更跳。 */
const sun = new THREE.DirectionalLight(0xffffff, 2.6);
sun.position.set(14, 26, 16);
scene.add(sun);
scene.add(sun.target);

/* 红色补光压到 0.14：0.22 会把走廊地面整个染成暗红（红度超出 NPR
   的留红阈值），地板读出来偏红而不是纸白。0.14 只够压背光面的死黑。 */
const rim = new THREE.DirectionalLight(PALETTE.RED, 0.14);
rim.position.set(-5, 2.5, -4);
scene.add(rim);

/* ----------------------------------------------------------------- 输入
 * 四个键，每个障碍只有一个正确答案。见 runner.js 文件头。
 * 走 keydown 直接派发而不是攒到主循环里读：这一关的判定是**按下的那一刻**，
 * 攒一帧再读会引入最多 16ms 的系统性偏差，而判定窗口本身就是按毫秒算的。
 */
const KEY_ACTION = {
  ArrowUp: "jump", KeyW: "jump", Space: "jump",
  ArrowDown: "slide", KeyS: "slide",
  ArrowLeft: "wallLeft", KeyA: "wallLeft",
  ArrowRight: "wallRight", KeyD: "wallRight",
};

let runner = null;
let track = null;
let character = null;
let npr = null;
let rush = null;
const lightCenter = new THREE.Vector3();

window.addEventListener("keydown", (e) => {
  if (e.repeat) return;
  if (e.code === "KeyR") { restart(); return; }
  if (e.code === "KeyN" && npr) { npr.enabled = !npr.enabled; return; }
  if (e.code === "KeyC" && !campaignMode) {
    /* 三模式循环：无尽（默认，无参数）→ 参考（?ref=1）→ 荡链（?swing=1）。
       Reloading is intentional: each variant owns different immutable
       course geometry（无尽开头与参考逐米一致，但后续无限）。 */
    const params = new URLSearchParams(location.search);
    if (params.has("swing")) params.delete("swing");
    else if (params.has("ref")) { params.delete("ref"); params.set("swing", "1"); }
    else params.set("ref", "1");
    location.search = params.toString();
    return;
  }
  const action = KEY_ACTION[e.code];
  if (!action) return;
  e.preventDefault();
  audio.input(action);
  runner?.press(action);
});

/* 触屏：屏幕分四象限，对应四个键。手机上这一关完全可玩 ——
   四个键本来就是为了能塞进触屏才定的（见 runner.js 文件头）。 */
view.addEventListener("pointerdown", (e) => {
  if (e.pointerType === "mouse") return;
  const x = e.clientX / innerWidth;
  const y = e.clientY / innerHeight;
  const action = x < 0.28 ? "wallLeft"
    : x > 0.72 ? "wallRight"
      : y < 0.5 ? "jump" : "slide";
  audio.input(action);
  runner?.press(action);
});

/* ----------------------------------------------------------------- HUD */
let judgeTimer = 0;

function showJudge(text, cls) {
  if (!judgeEl) return;
  judgeEl.textContent = text;
  judgeEl.className = cls;
  judgeTimer = 0.55;
}

let damageTimer = 0;
let lastHp = -1;

function updateHud() {
  if (!hudEl || !runner) return;
  /* 血条（无尽模式）。低血变红闪 —— 和主游戏同一条视觉语言。 */
  if (hpEl) {
    hpEl.style.display = runner.endless ? "" : "none";
    if (runner.endless) {
      if (runner.hp !== lastHp) {
        lastHp = runner.hp;
        const ratio = Math.max(0, runner.hp / PARKOUR_MAX_HP);
        if (hpFillEl) hpFillEl.style.width = `${(ratio * 100).toFixed(1)}%`;
        hpEl.classList.toggle("low", ratio > 0 && ratio < 0.3);
      }
    }
  }
  if (runner.endless) {
    /* 无尽没有进度条 —— 距离就是进度，ENDLESS_WIN_DISTANCE 是终点线。
       终点写成一位小数：1.5km 用 toFixed(0) 会被四舍五入成 "2km"。 */
    const km = runner.distance >= 1000
      ? `${(runner.distance / 1000).toFixed(2)}km` : `${Math.round(runner.distance)}m`;
    hudEl.innerHTML =
      `距离 <b>${km}</b><b style="opacity:.45">/${WIN_KM}km</b>` +
      ` · 速度 <b>${runner.speed.toFixed(0)}</b> · 连击 <b>${runner.combo}</b>` +
      ` · 完美 <b>${runner.perfect}</b> · 漏 <b>${runner.missed}</b>`;
    return;
  }
  const pct = Math.round(runner.progress * 100);
  hudEl.innerHTML =
    `<b>${pct}%</b> · 连击 <b>${runner.combo}</b>` +
    ` · 完美 <b>${runner.perfect}</b> · 漏 <b>${runner.missed}</b>`;
}

function showResult() {
  if (!resultEl || !runner) return;
  const s = runner.summary;
  if (campaignMode) {
    resultEl.innerHTML =
      `<h2>${s.rank}</h2>` +
      `<p>完美 ${s.perfect} · 良 ${s.good} · 漏 ${s.missed} / ${s.total}</p>` +
      `<p>最高连击 ${s.bestCombo}</p>` +
      `<p class="hint">跑酷完成 · 正在返回战役</p>`;
    resultEl.classList.add("on");
    return;
  }
  if (runner.endless) {
    /* 无尽结算：跑满 ENDLESS_WIN_DISTANCE 过关，或 HP 归零死亡（R 重来）。 */
    if (s.victory) {
      resultEl.innerHTML =
        `<h2 style="color:#f2efe9">过关</h2>` +
        `<p>${WIN_KM}km 达成 · 剩余 <b>${s.hp}</b> HP</p>` +
        `<p>完美 ${s.perfect} · 良 ${s.good} · 漏 ${s.missed}</p>` +
        `<p>最高连击 ${s.bestCombo}</p>` +
        `<p class="hint">按 <kbd>R</kbd> 再来一局</p>`;
    } else {
      resultEl.innerHTML =
        `<h2>死亡</h2>` +
        `<p>距离 <b>${Math.round(s.distance)}m</b> / ${ENDLESS_WIN_DISTANCE}m</p>` +
        `<p>完美 ${s.perfect} · 良 ${s.good} · 漏 ${s.missed}</p>` +
        `<p>最高连击 ${s.bestCombo}</p>` +
        `<p class="hint">按 <kbd>R</kbd> 重来</p>`;
    }
    resultEl.classList.add("on");
    return;
  }
  resultEl.innerHTML =
    `<h2>${s.rank}</h2>` +
    `<p>完美 ${s.perfect} · 良 ${s.good} · 漏 ${s.missed} / ${s.total}</p>` +
    `<p>最高连击 ${s.bestCombo}</p>` +
    `<p class="hint">按 <kbd>R</kbd> 重跑</p>`;
  resultEl.classList.add("on");
}

/* ----------------------------------------------------------------- 装配 */
async function boot() {
  loadingEl.textContent = "加载赛道…";
  /* 音乐和赛道/角色并行下载；隐藏加载幕前等它完成，第一次操作只做解锁。 */
  const audioReady = audio.prime();
  const pageParams = parkourPageParams;
  const swingVariant = pageParams.has("swing");
  /* 默认无尽；?ref=1 回到纯参考版（逐帧还原视频），?swing=1 是荡链变体。 */
  const refVariant = campaignMode || pageParams.has("ref");
  const endlessMode = !swingVariant && !refVariant;
  document.body.classList.toggle("capture", pageParams.has("capture"));
  const jumpHint = document.getElementById("pk-jump-hint");
  if (swingVariant && jumpHint) {
    jumpHint.innerHTML = "<kbd>↑</kbd>/<kbd>W</kbd>/<kbd>空格</kbd> 跳 / 抓链 —— 过<b>路障与断口</b>";
  }
  const modeHint = document.getElementById("pk-mode-hint");
  if (modeHint) modeHint.innerHTML = campaignMode
    ? "战役跑酷 · 抵达终点后自动返回"
    : swingVariant
    ? "<kbd>C</kbd> 无尽 / 参考"
    : refVariant
      ? "<kbd>C</kbd> 荡链 / 无尽"
      : "<kbd>C</kbd> 参考 / 荡链";
  track = await buildTrack(scene, {
    chart: swingVariant ? PARKOUR_SWING_CHART : endlessMode ? PARKOUR_ENDLESS_CHART : undefined,
    onProgress: (p) => { loadingEl.textContent = `加载赛道… ${Math.round(p * 100)}%`; },
  });
  rush = new ParkourRush(scene, track, rushEl);
  console.info(
    `[parkour] 赛道 ${track.total.toFixed(0)}m · 障碍`,
    JSON.stringify(courseStats(track.course).byType),
    "· 装饰", JSON.stringify(track.propCounts())
  );

  loadingEl.textContent = "加载角色…";
  character = await loadCharacter("/models/mecha.glb", (p) => {
    loadingEl.textContent = `加载角色… ${Math.round(p * 100)}%`;
  });
  /* Keep exactly the locomotion used by the normal scene. Parkour-specific
     clips are reserved for walls, slides, vaults, climbs and swings. */
  character.animator?.setLocomotionSource?.("run", PARKOUR_RUN_CLIP);
  scene.add(character.root);

  npr = new NprRenderer(renderer, scene, follow.camera);
  runner = new ParkourRunner(track, character);

  await audioReady;
  loadingEl.style.display = "none";
  requestAnimationFrame(frame);
}

function restart() {
  if (!track) return;
  character?.animator?.stopOneShot?.(0);
  runner = new ParkourRunner(track, character);
  follow.reset();
  rush?.reset();
  resultEl?.classList.remove("on");
  /* 无尽重开：脚步声相位与里程碑回到起点；几何块由下一帧 ensureTo
     检测到距离回退后全量重建（course 确定性 → 跑的是同一条赛道）。 */
  runStepPhase = 0;
  lastMilestone = 0;
  lastHp = -1;
  damageTimer = 0;
  if (damageEl) damageEl.style.setProperty("--dmg", "0");
  if (character) {
    character.position.set(0, 0, 0);
    character.setRoll?.(0);
    character.setRootLift?.(0);
  }
}

/* ----------------------------------------------------------------- 主循环 */
const clock = new THREE.Clock();
let elapsed = 0;
let runStepPhase = 0;
let lastRunStep = -1;
let lastMilestone = 0;

function frame() {
  requestAnimationFrame(frame);
  /* dt 夹上限：切到别的标签页再切回来时，第一帧的 dt 会是几秒，
     角色会瞬移几十米（正好跳过一整段谱面）。0.05 和主游戏同值。 */
  const dt = Math.min(0.05, clock.getDelta());
  elapsed += dt;

  /* 谱面与几何按需推进（无尽模式），放在 runner 更新之前 ——
     下一帧判定要读的障碍必须已经存在。 */
  if (track && runner) track.ensureTo(runner.distance + BUILD_AHEAD);

  /* Keep sound, camera and the 0.60s two-step skeleton cycle on one clock.
     Updating the index even during actions prevents a delayed fake footstep
     from firing when a vault or slide happens to end between contacts.
     无尽速度递进时相位按 speed/14 缩放，20m/s 下脚步声同样不漏拍。 */
  if (runner) runStepPhase += dt * (runner.speed / 14);
  const runStepIndex = Math.floor(runStepPhase / RUN_STEP_CAMERA.period);
  if (runner?.pose === "run" && runStepIndex !== lastRunStep) {
    audio.step(1, runStepIndex % 2 === 0 ? -1 : 1);
  }
  lastRunStep = runStepIndex;

  if (runner && !runner.finished) {
    const poseBefore = runner.pose;
    const events = runner.update(dt);
    if (events.judged) {
      const g = events.judged.grade;
      showJudge(g === "perfect" ? "PERFECT" : g === "good" ? "GOOD" : "OK", `pk-${g}`);
      audio.judge(g);
      follow.kick(g === "perfect" ? 0.52 : g === "good" ? 0.38 : 0.24);
      rush?.burst(g === "perfect" ? 0.72 : 0.48);
    }
    if (events.missed) {
      showJudge("MISS", "pk-miss");
      audio.miss();
      follow.punch(0.5);
    }
    if (events.damaged) {
      /* 受伤：整屏红闪 + 镜头打击（打击感）+ 无敌期角色闪烁。
         闪烁在下面的 frame 统一做（按 runner.invincible 驱动）。 */
      damageTimer = 0.32;
      const heavy = events.damaged.amount >= PARKOUR_DMG_FALL - 1;
      follow.punch(heavy ? 1.1 : 0.62);
      showJudge(`-${events.damaged.amount}`, "pk-miss");
    }
    if (events.fell) follow.punch(1.2);
    if (events.finished) {
      showResult();
      if (campaignMode && !campaignReturnScheduled) {
        campaignReturnScheduled = true;
        try {
          const raw = sessionStorage.getItem(CAMPAIGN_HANDOFF_KEY);
          const payload = raw ? JSON.parse(raw) : { version: 1, returnLevel: campaignReturnLevel };
          const result = runner.summary;
          payload.parkour = {
            rank: result.rank,
            bestCombo: result.bestCombo,
            perfect: result.perfect,
            good: result.good,
            missed: result.missed,
            total: result.total,
          };
          sessionStorage.setItem(CAMPAIGN_HANDOFF_KEY, JSON.stringify(payload));
        } catch (error) {
          console.warn("[parkour] 跑酷成绩无法写回战役", error);
        }
        setTimeout(() => {
          const query = new URLSearchParams({
            resumeCampaign: "1",
            level: campaignReturnLevel,
            nowarm: "1",
          });
          location.replace(`/?${query}`);
        }, 1800);
      }
    }

    /* 无尽里程碑：每 500m 弹一次字 + 速度线爆发，把长跑切成可读的段落。 */
    if (runner.endless && runner.distance >= lastMilestone + 500) {
      lastMilestone = Math.floor(runner.distance / 500) * 500;
      showJudge(`${lastMilestone}m`, "pk-good");
      follow.kick(0.6);
      rush?.burst(0.8);
    }

    /* 动作起手和落地各有一次不同的冲量：起手向前吸，落地轻抖并回弹。
       之前只有 MISS 会抖，按对键反而毫无反馈，正是“软绵绵”的一半来源。 */
    if (runner.pose !== poseBefore) {
      if (runner.pose === "wall") {
        follow.kick(0.9);
        rush?.burst(1);
      } else if (runner.pose === "wallExit") {
        follow.kick(0.66);
        follow.punch(0.12);
        rush?.burst(0.72);
      } else if (runner.pose === "swing") {
        follow.kick(1.05);
        rush?.burst(1.15);
      } else if (runner.pose === "jump" || runner.pose === "slide") {
        follow.kick(0.42);
        rush?.burst(0.58);
      } else if (runner.pose === "run" && ["jump", "slide", "swing", "wall", "wallExit"].includes(poseBefore)) {
        follow.kick(0.48);
        follow.punch(0.2);
        rush?.burst(0.45);
        audio.land(poseBefore === "wall" || poseBefore === "wallExit" || poseBefore === "swing" ? 1 : 0.72);
      }
    }
    updateHud();
  }

  if (runner) follow.update(runner, dt, elapsed);
  if (runner) rush?.update(runner, dt, follow);

  /* 灯跟着角色走，保持恒定光照方向（不开阴影，见 renderer 的注释）。
     **target 也要跟** —— 只挪灯不挪目标的话，方向会随距离逐渐变平。 */
  if (runner) {
    const z = runner.distance;
    track?.routePoint?.(0, 0, z, lightCenter) ?? lightCenter.set(0, 0, z);
    sun.position.set(lightCenter.x + 14, lightCenter.y + 26, lightCenter.z + 10);
    sun.target.position.copy(lightCenter);
    sun.target.updateMatrixWorld();
  }

  track?.animate(elapsed, runner?.distance ?? 0);

  /* 受伤红闪（快速衰减）与无敌期闪烁：闪的是角色模型，1 秒内明灭 8 次，
     读成"刚被打了一下、现在无敌"。 */
  if (damageTimer > 0) {
    damageTimer -= dt;
    if (damageEl) damageEl.style.setProperty("--dmg", Math.min(1, damageTimer / 0.32).toFixed(3));
  }
  if (runner?.endless && character) {
    character.visible = runner.invincible > 0 ? Math.floor(elapsed * 8) % 2 === 0 : true;
  }

  if (judgeTimer > 0) {
    judgeTimer -= dt;
    if (judgeTimer <= 0 && judgeEl) judgeEl.className = "";
  }

  npr?.render(elapsed);
}

addEventListener("resize", () => {
  renderer.setSize(innerWidth, innerHeight);
  follow.resize(innerWidth / innerHeight);
  npr?.setSize(innerWidth, innerHeight);
});

/* 调试抓手。和主游戏同一条理由：「判定对不对」是**时间上**的量，
   截图证明不了 —— 一张静止的图里"判过了"和"没判"长得一模一样。 */
if (import.meta.env.DEV || new URLSearchParams(location.search).has("debug")) {
  window.__parkour = {
    get runner() { return runner; },
    get track() { return track; },
    get camera() { return follow; },
    get audio() { return audio.snapshot(); },
  };
  /* 场景和 THREE 也给无头脚本留口子（检查网格、采样几何）。 */
  window.__scene = scene;
  window.__THREE = THREE;
  /* 浏览器自动盲测运行在隔离脚本上下文，不能直接读取上面的页面对象。
     用 postMessage 留一条只在 debug 查询下存在的窄通道，允许跳到某个障碍
     前、同步 cursor、模拟一次真实按键；正式构建不带 debug 时不会注册。 */
  const applyDebugCommand = (command) => {
    if (!command || !runner) return;
    if (Number.isFinite(command.distance)) runner.distance = command.distance;
    if (Number.isInteger(command.cursor)) runner.cursor = command.cursor;
    if (typeof command.paused === "boolean") runner.paused = command.paused;
    if (typeof command.press === "string") runner.press(command.press);
  };
  addEventListener("message", (event) => applyDebugCommand(event.data?.__parkourDebug));
  /* 隔离浏览器上下文可能屏蔽 window.postMessage；DOM 属性和事件仍共享。 */
  document.addEventListener("parkour-debug-command", () => {
    try {
      applyDebugCommand(JSON.parse(document.documentElement.dataset.parkourDebugCommand ?? "null"));
    } catch { /* 调试输入格式错误时忽略，不污染游戏循环。 */ }
  });
  const debugCommandInput = document.createElement("input");
  debugCommandInput.id = "parkour-debug-command";
  debugCommandInput.setAttribute("aria-label", "parkour debug command");
  debugCommandInput.style.cssText = "position:fixed;left:-10000px;top:0;width:1px;height:1px;opacity:0";
  debugCommandInput.addEventListener("input", () => {
    try { applyDebugCommand(JSON.parse(debugCommandInput.value)); } catch { /* debug only */ }
  });
  document.body.appendChild(debugCommandInput);
}

addEventListener("pagehide", () => audio.dispose(), { once: true });

boot().catch(fail);
