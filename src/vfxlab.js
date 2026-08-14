/**
 * 特效工作台。
 *
 * ── 为什么要单独一个页 ──
 * 在主游戏里调特效有三个绕不开的麻烦：
 *   1. 每次施法要走「加载关卡 → 揭幕 → 面板武装 → 瞄准 → 点击」，
 *      调一个参数要重复一遍，而效果只有 1~2 秒
 *   2. 效果一闪而过，**没法停在某一帧看**
 *   3. 别人在改主游戏时 vite 热更新会把页面刷掉，检查到一半就没了
 *
 * 这个页把技能从游戏里摘出来：一块地板、一盏灯、一个身高参照物。
 * 时间轴可以拖，能停在任意一帧；换技能是一次点击。
 * **独立端口**（见 package.json 的 `lab:vfx`），主游戏怎么改都不影响它。
 *
 * ── 它不测什么 ──
 * 这里不接判定、不接输入、不接冷却。技能在游戏里能不能正常武装施法，
 * 由 `scripts/shoot-forge.mjs` 走真实路径去测。两边分工明确：
 * 这个页回答"好不好看"，那个脚本回答"接线断没断"。
 */

import * as THREE from "three";
import { NprRenderer } from "./npr.js";
import { ForgeCasting } from "./forge/index.js";
import { ForgeLabPolish } from "./forge/lab-polish.js";

const view = document.getElementById("view");
const errEl = document.getElementById("err");
const hudEl = document.getElementById("hud");

const fail = (e) => {
  errEl.textContent = `${e?.message ?? e}\n${e?.stack ?? ""}`.slice(0, 600);
  console.error(e);
};
window.addEventListener("error", (e) => fail(e.error ?? e.message));
window.addEventListener("unhandledrejection", (e) => fail(e.reason));

/* ── 场景 ────────────────────────────────────────────────────────── */

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(2, devicePixelRatio));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
view.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x14100e);

const camera = new THREE.PerspectiveCamera(46, 1, 0.1, 300);

/* 灯光是这个页的**核心**：实体材质（碎石、矛刃、炭条、铁皮）要接光
   才有暗面。没有灯的话 MeshStandardMaterial 全黑，
   会被误判成"技能没放出来"。所以主光和环境都可调。 */
const key = new THREE.DirectionalLight(0xfff2e8, 2.6);
key.position.set(7, 10, 5);
key.castShadow = true;
key.shadow.mapSize.set(2048, 2048);
key.shadow.camera.left = -16; key.shadow.camera.right = 16;
key.shadow.camera.top = 16; key.shadow.camera.bottom = -16;
key.shadow.camera.far = 60;
key.shadow.bias = -0.0006;
scene.add(key);

const amb = new THREE.AmbientLight(0x4a3f38, 1.1);
scene.add(amb);
// 补一盏冷背光，让实体的暗面不会死黑 —— 全黑的暗面看不出体积
const rim = new THREE.DirectionalLight(0x8fa4c0, 0.5);
rim.position.set(-6, 4, -7);
scene.add(rim);

const floor = new THREE.Mesh(
  new THREE.PlaneGeometry(80, 80),
  new THREE.MeshStandardMaterial({ color: 0x6b625c, roughness: 1 })
);
floor.rotation.x = -Math.PI / 2;
floor.receiveShadow = true;
scene.add(floor);

const grid = new THREE.GridHelper(40, 40, 0x3a322c, 0x272220);
grid.visible = false;
scene.add(grid);

/* 身高参照物：1.8m。判断技能尺度对不对全靠它 ——
   离开参照物，"这个效果多大"在屏幕上是无法判断的。 */
const ref = new THREE.Mesh(
  new THREE.BoxGeometry(0.7, 1.8, 0.5),
  new THREE.MeshStandardMaterial({ color: 0x2a2522, roughness: 0.9 })
);
ref.position.set(-2.4, 0.9, 0);
ref.castShadow = true;
scene.add(ref);

const npr = new NprRenderer(renderer, scene, camera);
const forge = new ForgeCasting({ scene });
const polish = new ForgeLabPolish({ scene, forge });

/* 22 个技能的清单。从 forge.catalog 出，不从 casting/bridge/skills.js 读 ——
   那张表是**玩法**注册表（冷却、判定、面板绑定），预览���只关心"有哪些技能"。
   从那边读会把整条玩法链路拖进这个页面，编译一慢就失去了独立的意义。 */
const CATALOG = forge.catalog;

/* ── 相机控制 ────────────────────────────────────────────────────── */

const orbit = { yaw: 0.42, pitch: 0.34, dist: 11, target: new THREE.Vector3(0, 1.1, 0) };
let dragging = false;
let lastX = 0, lastY = 0;

renderer.domElement.addEventListener("pointerdown", (e) => {
  dragging = true; lastX = e.clientX; lastY = e.clientY;
  renderer.domElement.setPointerCapture(e.pointerId);
});
renderer.domElement.addEventListener("pointermove", (e) => {
  if (!dragging) return;
  orbit.yaw -= (e.clientX - lastX) * 0.006;
  orbit.pitch = Math.max(-0.2, Math.min(1.4, orbit.pitch + (e.clientY - lastY) * 0.005));
  lastX = e.clientX; lastY = e.clientY;
  setCam("free");
});
addEventListener("pointerup", () => { dragging = false; });
renderer.domElement.addEventListener("wheel", (e) => {
  e.preventDefault();
  orbit.dist = Math.max(3, Math.min(26, orbit.dist * (1 + Math.sign(e.deltaY) * 0.09)));
  distEl.value = String(Math.round(orbit.dist * 10));
  distVal.textContent = orbit.dist.toFixed(1);
}, { passive: false });

function applyCamera() {
  const cp = Math.cos(orbit.pitch), sp = Math.sin(orbit.pitch);
  camera.position.set(
    orbit.target.x + Math.sin(orbit.yaw) * cp * orbit.dist,
    orbit.target.y + sp * orbit.dist,
    orbit.target.z + Math.cos(orbit.yaw) * cp * orbit.dist
  );
  camera.lookAt(orbit.target);
}

const CAM_PRESETS = {
  side:  { yaw: 1.5708, pitch: 0.14 },
  front: { yaw: 0, pitch: 0.20 },
  top:   { yaw: 0.42, pitch: 1.15 },
  orbit: { yaw: 0.42, pitch: 0.34 },
};
let camMode = "orbit";
function setCam(mode) {
  camMode = mode;
  const p = CAM_PRESETS[mode];
  if (p) { orbit.yaw = p.yaw; orbit.pitch = p.pitch; }
  for (const b of document.querySelectorAll("[data-cam]")) {
    b.classList.toggle("on", b.dataset.cam === mode);
  }
}

/* ── 播放状态 ────────────────────────────────────────────────────── */

const requestedSkill = new URLSearchParams(location.search).get("skill");
const initialSkill = CATALOG.some((item) => item.id === requestedSkill)
  ? requestedSkill
  : (CATALOG.find((item) => item.id === "pool")?.id ?? CATALOG[0].id);

const state = {
  skill: initialSkill,
  playing: true,
  loop: true,
  rate: 1,
  clock: 0,        // 当前技能的生命秒数
  castDist: 8,
  autoFrame: true,
};

const origin = new THREE.Vector3(0, 0, 0);
/* 直线技能**横掠画面**，不朝镜头深处飞。
   相机在斜后方，沿 -Z 就是飞向远处，屏幕上越飞越小最后是个点 ——
   我一度以为是"矛没射出去"，其实是视角问题。 */
const lineDir = new THREE.Vector3(1, 0, 0.25).normalize();
const zoneDir = new THREE.Vector3(0, 0, -1);
const dirFor = (id) =>
  (CATALOG.find((c) => c.id === id)?.aim?.shape === "line" ? lineDir : zoneDir);

function cast() {
  forge.clear();
  polish.reset();
  state.clock = 0;
  forge.cast(state.skill, origin, dirFor(state.skill), state.castDist);
  if (state.autoFrame) frameSkill();
}

/**
 * 自动取景：把镜头对准技能的**整体范围**，而不是它的判定焦点。
 *
 * ── 为什么不能只看 position ──
 * `position` 是判定焦点（矛尖、波前），不是视觉中心。直线技能的
 * 焦点在远端，对准它的话起手段全在画面外 —— 实拍里电弧只拍到半截，
 * 我一度以为是"弧没生成"。
 *
 * 取的是**起点到终点的中点**，距离按跨度定 —— 这样长技能自动拉远。
 */
function frameSkill() {
  const a = forge.abilities.get(state.skill);
  if (!a) return;
  const line = a.spec.aim?.shape === "line";
  const span = line ? state.castDist : (a.spec.aim?.radius ?? 3) * 2;
  const d = dirFor(state.skill);
  // 直线技能对准中点，区域技能对准落点
  const cx = line ? d.x * span * 0.5 : 0;
  const cz = line ? d.z * span * 0.5 : 0;
  orbit.target.set(cx, 1.2, cz);
  orbit.dist = Math.max(6, Math.min(26, span * 1.15 + 4));
  /* 惰性查 DOM：frameSkill 会在初始的 selectSkill 里被调到，
     那时下面的 bind() 还没跑，直接引用 distEl 会抛
     "Cannot access before initialization" —— 而整个模块随之停摆，
     页面白屏。这类初始化顺序问题在模块顶层执行的代码里很常见。 */
  const el = document.getElementById("dist");
  const out = document.getElementById("distval");
  if (el) el.value = String(Math.round(orbit.dist * 10));
  if (out) out.textContent = orbit.dist.toFixed(1);
}

/** 从零重新推进到指定秒数。拖时间轴时用 —— 效果的状态依赖累积更新。 */
function seekTo(seconds) {
  forge.clear();
  polish.reset();
  forge.cast(state.skill, origin, dirFor(state.skill), state.castDist);
  state.clock = 0;
  const step = 1 / 120;
  let guard = 0;
  while (state.clock < seconds && guard++ < 4000) {
    state.clock += step;
    forge.update(step, { time: state.clock });
    polish.update(step, {
      time: state.clock,
      ability: forge.abilities.get(state.skill),
    });
    if (!forge.active.length) break;
  }
}

const duration = () => forge.abilities.get(state.skill)?.duration ?? 1;

/* ── 面板 ────────────────────────────────────────────────────────── */

const skillsEl = document.getElementById("skills");
const paramsEl = document.getElementById("params");
const paramCountEl = document.getElementById("paramcount");
const paramResetBtn = document.getElementById("param-reset");
const paramCopyBtn = document.getElementById("param-copy");
const polishBtn = document.getElementById("polish");
const polishScopeEl = document.getElementById("polish-scope");
const polishControls = [...document.querySelectorAll(".polish-control")];
const PARAM_STORE = "mecha.vfx-lab.params.v1";

const readParamStore = () => {
  try { return JSON.parse(localStorage.getItem(PARAM_STORE) || "{}"); }
  catch { return {}; }
};
const writeParamStore = (store) => {
  try { localStorage.setItem(PARAM_STORE, JSON.stringify(store)); }
  catch { /* 隐私模式禁用存储不该影响工作台 */ }
};
const restoreParams = (ability) => {
  const saved = readParamStore()[ability.id];
  if (saved) ability.setParams(saved);
};
const persistParams = (ability) => {
  const store = readParamStore();
  store[ability.id] = { ...ability.p };
  writeParamStore(store);
};
const formatParam = (value, def) => {
  const step = Math.abs(Number(def.step) || 1);
  const decimals = step >= 1 ? 0 : Math.min(3, Math.max(1, Math.ceil(-Math.log10(step))));
  return `${Number(value).toFixed(decimals)}${def.unit ? ` ${def.unit}` : ""}`;
};

/** 参数变化后跑一帧 dt=0：时间冻结，但姿态与 uniform 立即重算。 */
function refreshParamFrame() {
  if (forge.abilities.get(state.skill)?.isActive) {
    forge.update(0, { time: state.clock });
    polish.update(0, {
      time: state.clock,
      ability: forge.abilities.get(state.skill),
    });
  }
}

function updatePolishScope() {
  const supported = polish.supports(state.skill);
  polishScopeEl.textContent = supported ? polish.labelFor(state.skill) : "暂未覆盖";
  polishScopeEl.classList.toggle("ready", supported);
  for (const control of polishControls) control.disabled = !supported;
  polishBtn.disabled = !supported;
  polishBtn.classList.toggle("on", supported && polish.enabled);
  polishBtn.textContent = polish.enabled ? "增强开启 · 点击看原版" : "原版 · 点击看增强";
}

const POLISH_UI = Object.freeze({
  light: { input: "polish-light", output: "polish-light-val", suffix: "×" },
  particles: { input: "polish-particles", output: "polish-particles-val", suffix: "×" },
  texture: { input: "polish-texture", output: "polish-texture-val", suffix: "×" },
  pulseRate: { input: "polish-pulse", output: "polish-pulse-val", suffix: " Hz" },
});

function syncPolishControls(id) {
  const values = polish.valuesFor(id) ?? polish.defaultsFor(id);
  if (!values) return;
  for (const [key, ui] of Object.entries(POLISH_UI)) {
    const value = Number(values[key]);
    const input = document.getElementById(ui.input);
    const output = document.getElementById(ui.output);
    if (!Number.isFinite(value) || !input || !output) continue;
    input.value = String(Math.round(value * 100));
    output.textContent = `${value.toFixed(2)}${ui.suffix}`;
  }
}

function renderParamPanel() {
  const ability = forge.abilities.get(state.skill);
  paramsEl.replaceChildren();
  const entries = ability ? Object.entries(ability.paramSpec) : [];
  paramCountEl.textContent = entries.length ? `${entries.length} 项` : "";
  paramResetBtn.disabled = !entries.length;
  paramCopyBtn.disabled = !entries.length;

  if (!entries.length) {
    const empty = document.createElement("div");
    empty.className = "param-empty";
    empty.textContent = "这个存量技能还没有暴露实时参数。";
    paramsEl.appendChild(empty);
    return;
  }

  const groups = new Map();
  for (const [key, def] of entries) {
    const name = def.group ?? "参数";
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push([key, def]);
  }

  for (const [groupName, fields] of groups) {
    const group = document.createElement("section");
    group.className = "param-group";
    const title = document.createElement("h3");
    title.textContent = groupName;
    group.appendChild(title);

    for (const [key, def] of fields) {
      const label = document.createElement("label");
      label.className = "field";
      const caption = document.createElement("span");
      const name = document.createElement("span");
      const value = document.createElement("b");
      name.textContent = def.label ?? key;
      value.textContent = formatParam(ability.p[key], def);
      caption.append(name, value);

      const input = document.createElement("input");
      input.type = "range";
      input.min = String(def.min);
      input.max = String(def.max);
      input.step = String(def.step ?? 0.01);
      input.value = String(ability.p[key]);
      input.dataset.param = key;
      input.oninput = () => {
        ability.setParam(key, input.value);
        value.textContent = formatParam(ability.p[key], def);
        persistParams(ability);
        refreshParamFrame();
      };

      label.append(caption, input);
      group.appendChild(label);
    }
    paramsEl.appendChild(group);
  }
}

for (const s of CATALOG) {
  const b = document.createElement("button");
  const label = polish.supports(s.id)
    ? `${s.label} · ${s.id === "pool" ? "样例" : "增强"}`
    : s.label;
  b.textContent = s.paramCount ? `${label} (${s.paramCount})` : label;
  b.dataset.skill = s.id;
  b.title = `${s.id} · ${s.duration}s · ${s.aim?.shape ?? "?"}`;
  b.onclick = () => selectSkill(s.id);
  skillsEl.appendChild(b);
}
function selectSkill(id) {
  state.skill = id;
  polish.select(id);
  for (const b of skillsEl.children) b.classList.toggle("on", b.dataset.skill === id);
  restoreParams(forge.abilities.get(id));
  renderParamPanel();
  syncPolishControls(id);
  updatePolishScope();
  cast();
}
selectSkill(initialSkill);

paramResetBtn.onclick = () => {
  const ability = forge.abilities.get(state.skill);
  if (!ability?.paramCount) return;
  ability.resetParams();
  const store = readParamStore();
  delete store[ability.id];
  writeParamStore(store);
  renderParamPanel();
  refreshParamFrame();
};

paramCopyBtn.onclick = async () => {
  const ability = forge.abilities.get(state.skill);
  if (!ability?.paramCount) return;
  const payload = JSON.stringify({ id: ability.id, params: ability.p }, null, 2);
  try {
    await navigator.clipboard.writeText(payload);
    paramCopyBtn.textContent = "已复制";
    setTimeout(() => { paramCopyBtn.textContent = "复制 JSON"; }, 900);
  } catch (e) { fail(e); }
};

polishBtn.onclick = () => {
  polish.setEnabled(!polish.enabled);
  updatePolishScope();
  // A/B 必须从同一帧重算，否则关掉增强后仍会看到刚才留下的粒子与地贴。
  seekTo(state.clock);
};

const timeline = document.getElementById("timeline");
const tval = document.getElementById("tval");
const tphase = document.getElementById("tphase");
timeline.oninput = () => {
  state.playing = false;
  playBtn.classList.remove("on");
  playBtn.textContent = "播放";
  seekTo((Number(timeline.value) / 1000) * duration());
};

const playBtn = document.getElementById("play");
playBtn.classList.add("on");
playBtn.textContent = "暂停";
playBtn.onclick = () => {
  state.playing = !state.playing;
  playBtn.classList.toggle("on", state.playing);
  playBtn.textContent = state.playing ? "暂停" : "播放";
};

const loopBtn = document.getElementById("loop");
loopBtn.onclick = () => { state.loop = !state.loop; loopBtn.classList.toggle("on", state.loop); };
document.getElementById("replay").onclick = () => { cast(); state.playing = true;
  playBtn.classList.add("on"); playBtn.textContent = "暂停"; };

const bind = (id, valId, fmt, apply) => {
  const el = document.getElementById(id);
  const out = document.getElementById(valId);
  const run = () => { const v = Number(el.value); out.textContent = fmt(v); apply(v); };
  el.oninput = run;
  run();
  return el;
};

bind("rate", "rateval", (v) => `${(v / 100).toFixed(2)}×`, (v) => { state.rate = v / 100; });
bind("polish-light", "polish-light-val", (v) => `${(v / 100).toFixed(2)}×`, (v) => {
  polish.configure({ light: v / 100 });
  refreshParamFrame();
});
bind("polish-particles", "polish-particles-val", (v) => `${(v / 100).toFixed(2)}×`, (v) => {
  polish.configure({ particles: v / 100 });
});
bind("polish-texture", "polish-texture-val", (v) => `${(v / 100).toFixed(2)}×`, (v) => {
  polish.configure({ texture: v / 100 });
  refreshParamFrame();
});
bind("polish-pulse", "polish-pulse-val", (v) => `${(v / 100).toFixed(2)} Hz`, (v) => {
  polish.configure({ pulseRate: v / 100 });
  refreshParamFrame();
});
const distEl = document.getElementById("dist");
const distVal = document.getElementById("distval");
bind("dist", "distval", (v) => (v / 10).toFixed(1), (v) => { orbit.dist = v / 10; });
bind("castdist", "castval", (v) => `${(v / 10).toFixed(1)} m`, (v) => {
  state.castDist = v / 10;
  cast();
});
bind("key", "keyval", (v) => (v / 100).toFixed(1), (v) => { key.intensity = v / 100; });
bind("amb", "ambval", (v) => (v / 100).toFixed(1), (v) => { amb.intensity = v / 100; });

const nprBtn = document.getElementById("npr");
nprBtn.onclick = () => { npr.enabled = !npr.enabled; nprBtn.classList.toggle("on", npr.enabled); };
const shadowBtn = document.getElementById("shadow");
shadowBtn.onclick = () => {
  renderer.shadowMap.enabled = !renderer.shadowMap.enabled;
  shadowBtn.classList.toggle("on", renderer.shadowMap.enabled);
  scene.traverse((n) => { if (n.isMesh) n.material.needsUpdate = true; });
};
const gridBtn = document.getElementById("grid");
gridBtn.onclick = () => { grid.visible = !grid.visible; gridBtn.classList.toggle("on", grid.visible); };
for (const b of document.querySelectorAll("[data-cam]")) b.onclick = () => setCam(b.dataset.cam);

addEventListener("keydown", (e) => {
  if (e.code === "Space") { e.preventDefault(); playBtn.click(); }
  else if (e.code === "KeyR") document.getElementById("replay").click();
  else if (e.code === "ArrowRight") { state.playing = false; playBtn.classList.remove("on");
    playBtn.textContent = "播放"; seekTo(Math.min(duration(), state.clock + 1 / 30)); }
  else if (e.code === "ArrowLeft") { state.playing = false; playBtn.classList.remove("on");
    playBtn.textContent = "播放"; seekTo(Math.max(0, state.clock - 1 / 30)); }
  else if (e.code >= "Digit1" && e.code <= "Digit4") {
    const i = Number(e.code.slice(5)) - 1;
    if (CATALOG[i]) selectSkill(CATALOG[i].id);
  }
});

/* ── 主循环 ──────────────────────────────────────────────────────── */

function resize() {
  const w = view.clientWidth, h = view.clientHeight;
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  renderer.setSize(w, h, false);
  npr.setSize(w, h);
  const pixelRatio = renderer.getPixelRatio();
  forge.setViewport(w, h, pixelRatio);
  polish.setViewport(w, h, pixelRatio);
}
addEventListener("resize", resize);
resize();

let last = performance.now();
function frame(now) {
  requestAnimationFrame(frame);
  const raw = Math.min(0.05, (now - last) / 1000);
  last = now;

  if (state.playing) {
    const dt = raw * state.rate;
    state.clock += dt;
    forge.update(dt, { time: state.clock });
    polish.update(dt, {
      time: state.clock,
      ability: forge.abilities.get(state.skill),
    });
    if (!forge.active.length) {
      if (state.loop) cast();
      else { state.playing = false; playBtn.classList.remove("on"); playBtn.textContent = "播放"; }
    }
  }

  if (camMode === "orbit" && !dragging) orbit.yaw += raw * 0.16;
  applyCamera();

  const a = forge.abilities.get(state.skill);
  const u = a?.isActive ? a.u : 0;
  const rawU = a?.isActive ? (a.rawU ?? u) : 0;
  const polishStats = polish.stats();
  if (state.playing) timeline.value = String(Math.round(rawU * 1000));
  tval.textContent = `${Math.round(rawU * 100)}%`;
  tphase.textContent = a?.isActive ? `${a.phase} · 演出 ${Math.round(u * 100)}%` : "idle";

  hudEl.innerHTML =
    `<b>${state.skill}</b> · ${state.clock.toFixed(2)}s / ${duration().toFixed(2)}s<br>` +
    `场上 <b>${forge.active.length}</b> · 绘制 <b>${renderer.info.render.calls}</b> · ` +
    `三角 <b>${renderer.info.render.triangles.toLocaleString()}</b><br>` +
    `对齐层 <b>${polishStats.active ? "on" : "off"}</b> · 粒子 <b>${polishStats.liveParticles}</b> · ` +
    `局部光 <b>${polishStats.lightIntensity.toFixed(1)}</b>`;

  npr.render(state.clock);
}
requestAnimationFrame(frame);

// 调试出口：在控制台里可以直接摸内部对象
window.__lab = { forge, scene, camera, renderer, npr, state, cast, seekTo,
  polish, renderParamPanel, refreshParamFrame };
