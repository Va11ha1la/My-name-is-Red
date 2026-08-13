/**
 * 动作工作台。
 *
 * ── 为什么和特效页分开 ──
 * 两者要看的东西完全不同：特效看的是**一两秒内的形状变化**，
 * 动作看的是**逐帧的姿态和骨骼**。硬塞进一个页面的话，面板会变成
 * 一堆互不相干的开关，而且换模型和换技能的加载路径也不一样。
 *
 * 更重要的是**解耦开发**：改动作的人不该被特效的编译错误挡住，反之亦然。
 * 这也是它们各占一个端口的原因（见 package.json 的 `lab:motion`）。
 *
 * ── 为什么不用 src/character.js ──
 * 那一层带着玩法：意图、根位移、地面高度、速度倍率、朝向修正。
 * 预览只需要"加载 GLB、列出 clip、播其中一条"，走 Character 的话
 * 每次都要先构造一堆玩法状态才能看一眼动作。这里直接用 AnimationMixer。
 *
 * 但**朝向修正要保留** —— 模型的 forward 是 +X（见 character.js 的实测注释），
 * 不转的话预览里角色永远是侧对镜头，看不清正面动作。
 */

import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { NprRenderer } from "./npr.js";

const view = document.getElementById("view");
const errEl = document.getElementById("err");
const hudEl = document.getElementById("hud");
const loadingEl = document.getElementById("loading");

const fail = (e) => {
  errEl.textContent = `${e?.message ?? e}\n${e?.stack ?? ""}`.slice(0, 600);
  console.error(e);
};
window.addEventListener("error", (e) => fail(e.error ?? e.message));
window.addEventListener("unhandledrejection", (e) => fail(e.reason));

/* ── 可预览的模型 ────────────────────────────────────────────────── */

/* 名字取自 src/boss.js 的 BOSSES 表和 src/enemy.js 的 KINDS。
   这里**手写一份**而不是 import 那两张表：它们各自挂着玩法数据
   （血量、韧性、招式表、场景绑定），预览只需要"名字 + 文件"。
   import 会把整条玩法链路拖进这个页面，编译一慢就失去了独立的意义。 */
const ACTORS = [
  { group: "玩家", id: "mecha", label: "机甲", url: "/models/mecha.glb" },

  { group: "Boss", id: "boss", label: "祭主", url: "/models/boss.glb" },
  { group: "Boss", id: "belfry", label: "齿轮佝", url: "/models/boss-belfry.glb" },
  { group: "Boss", id: "torii", label: "枝骸神主", url: "/models/boss-torii.glb" },
  { group: "Boss", id: "bridge", label: "悬链行者", url: "/models/boss-bridge.glb" },
  { group: "Boss", id: "snowfield", label: "冻碑尸", url: "/models/boss-snowfield.glb" },
  { group: "Boss", id: "bones", label: "嗜骸兽", url: "/models/boss-bones.glb" },

  { group: "小怪", id: "terracotta", label: "甲士俑", url: "/models/enemies/terracotta.glb" },
  { group: "小怪", id: "guardian", label: "镇墓将", url: "/models/enemies/guardian.glb" },
  { group: "小怪", id: "stele", label: "碑灵", url: "/models/enemies/stele.glb" },
];

/* ── 场景 ────────────────────────────────────────────────────────── */

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(2, devicePixelRatio));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
view.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x14100e);
const camera = new THREE.PerspectiveCamera(42, 1, 0.05, 200);

const key = new THREE.DirectionalLight(0xfff2e8, 2.4);
key.position.set(4, 7, 5);
key.castShadow = true;
key.shadow.mapSize.set(2048, 2048);
key.shadow.camera.left = -6; key.shadow.camera.right = 6;
key.shadow.camera.top = 8; key.shadow.camera.bottom = -2;
key.shadow.bias = -0.0006;
scene.add(key);
scene.add(new THREE.AmbientLight(0x4a3f38, 1.2));
const rimLight = new THREE.DirectionalLight(0x8fa4c0, 0.6);
rimLight.position.set(-5, 3, -6);
scene.add(rimLight);

const floor = new THREE.Mesh(
  new THREE.PlaneGeometry(40, 40),
  new THREE.MeshStandardMaterial({ color: 0x6b625c, roughness: 1 })
);
floor.rotation.x = -Math.PI / 2;
floor.receiveShadow = true;
scene.add(floor);

const grid = new THREE.GridHelper(20, 40, 0x3a322c, 0x272220);
scene.add(grid);

const npr = new NprRenderer(renderer, scene, camera);

/* ── 当前演员 ────────────────────────────────────────────────────── */

const loader = new GLTFLoader();
const cache = new Map();

const actor = {
  root: null,
  mixer: null,
  action: null,
  clips: [],
  clip: null,
  skeleton: null,
  height: 1.8,
};

const state = { playing: true, loop: true, rate: 1, time: 0 };

/** 按包围盒把模型缩到 1.8m 并把脚底压到 y=0。预览要的是可比的尺度。 */
function normalize(model) {
  model.updateWorldMatrix(true, true);
  const box = new THREE.Box3().setFromObject(model);
  const h = box.max.y - box.min.y;
  const s = h > 1e-4 ? 1.8 / h : 1;
  model.scale.setScalar(s);
  model.updateWorldMatrix(true, true);
  const scaled = new THREE.Box3().setFromObject(model);
  model.position.y -= scaled.min.y;
  return 1.8;
}

async function loadActor(entry) {
  loadingEl.style.display = "grid";
  loadingEl.textContent = `载入 ${entry.label}…`;
  try {
    let gltf = cache.get(entry.url);
    if (!gltf) {
      gltf = await loader.loadAsync(entry.url);
      cache.set(entry.url, gltf);
    }

    if (actor.root) scene.remove(actor.root);
    if (actor.skeleton) { scene.remove(actor.skeleton); actor.skeleton = null; }

    /* 每次都克隆：同一个 gltf.scene 被两个 mixer 驱动会互相打架，
       而 cache 存的是原始 gltf —— 换回来时要的是干净的一份。 */
    const model = cloneSkinned(gltf.scene);
    const root = new THREE.Group();
    /* 朝向修正：模型 forward 是 +X（character.js 有实测记录），
       转 -90° 让它面对默认镜头，否则预览里永远是侧面。 */
    root.rotation.y = -Math.PI / 2;
    root.add(model);
    actor.height = normalize(model);
    model.traverse((o) => {
      if (o.isMesh || o.isSkinnedMesh) { o.castShadow = true; o.receiveShadow = true; }
    });
    scene.add(root);

    actor.root = root;
    actor.mixer = new THREE.AnimationMixer(model);
    actor.clips = gltf.animations.slice().sort((a, b) => a.name.localeCompare(b.name));

    const bones = new THREE.SkeletonHelper(model);
    bones.visible = bonesBtn.classList.contains("on");
    scene.add(bones);
    actor.skeleton = bones;

    renderClipList();
    if (actor.clips.length) playClip(actor.clips[0].name);
    else { actor.clip = null; actor.action = null; }
    loadingEl.style.display = "none";
  } catch (e) {
    loadingEl.textContent = `载入失败：${e.message}`;
    fail(e);
  }
}

/** 克隆一棵带蒙皮的树。SkeletonUtils 的最小实现 —— 只处理这里需要的情况。 */
function cloneSkinned(source) {
  const clone = source.clone(true);
  const boneMap = new Map();
  source.traverse((o) => { if (o.isBone) boneMap.set(o.name, o); });
  const cloneBones = new Map();
  clone.traverse((o) => { if (o.isBone) cloneBones.set(o.name, o); });

  clone.traverse((node) => {
    if (!node.isSkinnedMesh) return;
    const original = [];
    source.traverse((o) => { if (o.isSkinnedMesh && o.name === node.name) original.push(o); });
    const src = original[0];
    if (!src) return;
    const bones = src.skeleton.bones.map((b) => cloneBones.get(b.name) ?? b);
    node.bind(new THREE.Skeleton(bones, src.skeleton.boneInverses), node.bindMatrix);
  });
  return clone;
}

function playClip(name) {
  const clip = actor.clips.find((c) => c.name === name);
  if (!clip || !actor.mixer) return;
  actor.mixer.stopAllAction();
  const action = actor.mixer.clipAction(clip);
  action.reset();
  action.setLoop(state.loop ? THREE.LoopRepeat : THREE.LoopOnce, Infinity);
  action.clampWhenFinished = true;
  action.play();
  actor.action = action;
  actor.clip = clip;
  state.time = 0;
  for (const b of clipsEl.children) b.classList.toggle("on", b.dataset.clip === name);
}

/** 跳到片段的某一秒。mixer 的时间是权威，直接写它。 */
function seekTo(seconds) {
  if (!actor.action || !actor.clip) return;
  state.time = Math.max(0, Math.min(actor.clip.duration, seconds));
  actor.action.time = state.time;
  actor.mixer.update(0);
}

/* ── 面板 ────────────────────────────────────────────────────────── */

/* 12 个模型要按类型分组 —— 平铺成一片按钮的话，
   找一个特定的 Boss 要扫视整块区域，而分组之后是"先定类型再选个体"。 */
const actorsEl = document.getElementById("actors");
const allActorButtons = [];
for (const group of ["玩家", "Boss", "小怪"]) {
  const members = ACTORS.filter((a) => a.group === group);
  if (!members.length) continue;

  const title = document.createElement("div");
  title.className = "grouplabel";
  title.textContent = `${group} · ${members.length}`;
  actorsEl.appendChild(title);

  const row = document.createElement("div");
  row.className = "row";
  for (const a of members) {
    const b = document.createElement("button");
    b.textContent = a.label;
    b.dataset.actor = a.id;
    b.onclick = () => {
      for (const x of allActorButtons) x.classList.toggle("on", x.dataset.actor === a.id);
      loadActor(a);
    };
    row.appendChild(b);
    allActorButtons.push(b);
  }
  actorsEl.appendChild(row);
}
allActorButtons[0].classList.add("on");

const clipsEl = document.getElementById("clips");
const searchEl = document.getElementById("search");
searchEl.oninput = renderClipList;

function renderClipList() {
  const q = searchEl.value.trim().toLowerCase();
  clipsEl.textContent = "";
  const list = actor.clips.filter((c) => !q || c.name.toLowerCase().includes(q));
  if (!list.length) {
    const p = document.createElement("div");
    p.className = "hint";
    p.style.padding = "8px";
    p.textContent = actor.clips.length ? "没有匹配的 clip" : "这个模型没有动画";
    clipsEl.appendChild(p);
    return;
  }
  for (const c of list) {
    const b = document.createElement("button");
    b.dataset.clip = c.name;
    b.innerHTML = `${c.name}<i>${c.duration.toFixed(2)}s</i>`;
    b.classList.toggle("on", actor.clip?.name === c.name);
    b.onclick = () => playClip(c.name);
    clipsEl.appendChild(b);
  }
}

const timeline = document.getElementById("timeline");
const tval = document.getElementById("tval");
const tframe = document.getElementById("tframe");
timeline.oninput = () => {
  state.playing = false;
  playBtn.classList.remove("on");
  playBtn.textContent = "播放";
  if (actor.clip) seekTo((Number(timeline.value) / 1000) * actor.clip.duration);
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
loopBtn.onclick = () => {
  state.loop = !state.loop;
  loopBtn.classList.toggle("on", state.loop);
  if (actor.clip) playClip(actor.clip.name);
};
document.getElementById("replay").onclick = () => {
  if (actor.clip) playClip(actor.clip.name);
  state.playing = true;
  playBtn.classList.add("on"); playBtn.textContent = "暂停";
};

const bind = (id, valId, fmt, apply) => {
  const el = document.getElementById(id);
  const out = document.getElementById(valId);
  const run = () => { const v = Number(el.value); out.textContent = fmt(v); apply(v); };
  el.oninput = run; run(); return el;
};
bind("rate", "rateval", (v) => `${(v / 100).toFixed(2)}×`, (v) => { state.rate = v / 100; });

const orbit = { yaw: 0.3, pitch: 0.16, dist: 4.5, target: new THREE.Vector3(0, 0.95, 0) };
const distEl = bind("dist", "distval", (v) => (v / 10).toFixed(1), (v) => { orbit.dist = v / 10; });

const nprBtn = document.getElementById("npr");
nprBtn.onclick = () => { npr.enabled = !npr.enabled; nprBtn.classList.toggle("on", npr.enabled); };
const bonesBtn = document.getElementById("bones");
bonesBtn.onclick = () => {
  bonesBtn.classList.toggle("on");
  if (actor.skeleton) actor.skeleton.visible = bonesBtn.classList.contains("on");
};
const gridBtn = document.getElementById("grid");
gridBtn.onclick = () => { grid.visible = !grid.visible; gridBtn.classList.toggle("on", grid.visible); };

const CAM_PRESETS = {
  side:  { yaw: 1.5708, pitch: 0.06 },
  front: { yaw: 0, pitch: 0.08 },
  top:   { yaw: 0.3, pitch: 1.1 },
  orbit: { yaw: 0.3, pitch: 0.16 },
};
let camMode = "orbit";
function setCam(mode) {
  camMode = mode;
  const p = CAM_PRESETS[mode];
  if (p) { orbit.yaw = p.yaw; orbit.pitch = p.pitch; }
  for (const b of document.querySelectorAll("[data-cam]")) b.classList.toggle("on", b.dataset.cam === mode);
}
for (const b of document.querySelectorAll("[data-cam]")) b.onclick = () => setCam(b.dataset.cam);

let dragging = false, lastX = 0, lastY = 0;
renderer.domElement.addEventListener("pointerdown", (e) => {
  dragging = true; lastX = e.clientX; lastY = e.clientY;
  renderer.domElement.setPointerCapture(e.pointerId);
});
renderer.domElement.addEventListener("pointermove", (e) => {
  if (!dragging) return;
  orbit.yaw -= (e.clientX - lastX) * 0.006;
  orbit.pitch = Math.max(-0.3, Math.min(1.35, orbit.pitch + (e.clientY - lastY) * 0.005));
  lastX = e.clientX; lastY = e.clientY;
  camMode = "free";
  for (const b of document.querySelectorAll("[data-cam]")) b.classList.remove("on");
});
addEventListener("pointerup", () => { dragging = false; });
renderer.domElement.addEventListener("wheel", (e) => {
  e.preventDefault();
  orbit.dist = Math.max(1.2, Math.min(14, orbit.dist * (1 + Math.sign(e.deltaY) * 0.09)));
  distEl.value = String(Math.round(orbit.dist * 10));
  document.getElementById("distval").textContent = orbit.dist.toFixed(1);
}, { passive: false });

addEventListener("keydown", (e) => {
  if (e.target === searchEl) return;
  const idx = actor.clips.findIndex((c) => c.name === actor.clip?.name);
  if (e.code === "Space") { e.preventDefault(); playBtn.click(); }
  else if (e.code === "KeyR") document.getElementById("replay").click();
  else if (e.code === "ArrowRight") { state.playing = false; playBtn.classList.remove("on");
    playBtn.textContent = "播放"; seekTo(state.time + 1 / 30); }
  else if (e.code === "ArrowLeft") { state.playing = false; playBtn.classList.remove("on");
    playBtn.textContent = "播放"; seekTo(state.time - 1 / 30); }
  else if (e.code === "ArrowDown" && idx >= 0 && actor.clips[idx + 1]) playClip(actor.clips[idx + 1].name);
  else if (e.code === "ArrowUp" && idx > 0) playClip(actor.clips[idx - 1].name);
});

/* ── 主循环 ──────────────────────────────────────────────────────── */

function resize() {
  const w = view.clientWidth, h = view.clientHeight;
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  renderer.setSize(w, h, false);
  npr.setSize(w, h);
}
addEventListener("resize", resize);
resize();

let last = performance.now();
function frame(now) {
  requestAnimationFrame(frame);
  const raw = Math.min(0.05, (now - last) / 1000);
  last = now;

  if (state.playing && actor.mixer && actor.clip) {
    actor.mixer.update(raw * state.rate);
    state.time = actor.action?.time ?? 0;
  }

  if (camMode === "orbit" && !dragging) orbit.yaw += raw * 0.2;
  const cp = Math.cos(orbit.pitch), sp = Math.sin(orbit.pitch);
  camera.position.set(
    orbit.target.x + Math.sin(orbit.yaw) * cp * orbit.dist,
    orbit.target.y + sp * orbit.dist,
    orbit.target.z + Math.cos(orbit.yaw) * cp * orbit.dist
  );
  camera.lookAt(orbit.target);

  if (actor.clip) {
    const u = actor.clip.duration > 0 ? (state.time % actor.clip.duration) / actor.clip.duration : 0;
    if (state.playing) timeline.value = String(Math.round(u * 1000));
    tval.textContent = `${Math.round(u * 100)}%`;
    tframe.textContent = `${state.time.toFixed(2)}s / ${actor.clip.duration.toFixed(2)}s`;
  }

  hudEl.innerHTML = actor.clip
    ? `<b>${actor.clip.name}</b><br>clip 数 <b>${actor.clips.length}</b> · ` +
      `骨骼 <b>${actor.skeleton?.bones?.length ?? 0}</b> · 三角 <b>${renderer.info.render.triangles.toLocaleString()}</b>`
    : "";

  npr.render(now / 1000);
}
requestAnimationFrame(frame);

loadActor(ACTORS[0]);
window.__lab = { actor, scene, camera, renderer, npr, state, playClip, seekTo };
