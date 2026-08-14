/**
 * 朱脉技能树。
 *
 * 单页星图谱 + 右侧 NPR 角色与技能数值。
 * 8 分支极坐标展开，严格扇区隔离，连线绝不交叉。
 * 颜色只用墨 / 纸 / 朱红。
 *
 * 全部技能开局开放；佛龛只消费朱红强化威力、冷却与范围。
 * J 二连斩、K 重下劈合并在中央「本源」节点升级。
 */

import * as THREE from "three";
import { loadCharacter } from "./character.js";
import { NprRenderer } from "./npr.js";
import { performanceCommandDisplay } from "./performance-commands.js";

export const INNATE_SKILLS = Object.freeze(["light", "chopX"]);
const MAX_SKILL_LEVEL = 5;

/** 永远不进树：移动、拔刀、变形、开火、调试受击。 */
const NEVER_TREE = new Set([
  "toggleHold",
  "jump",
  "wallrun",
  "dodge",
  "slide",
  "morph",
  "fire",
  "hit",
  "downed",
  "getup",
]);

const BRANCHES = Object.freeze([
  { id: "melee", label: "近战", angle: -90 },
  { id: "spell", label: "符咒", angle: -45 },
  { id: "shift", label: "位移", angle: 0 },
  { id: "guard", label: "守势", angle: 45 },
  { id: "form", label: "形态", angle: 90 },
  { id: "air", label: "空中", angle: 135 },
  { id: "import", label: "舶来", angle: 180 },
  { id: "forge", label: "自研", angle: -135 },
]);

const NODE_DEFS = Object.freeze([
  { id: "slashX", label: "疾横斩", branch: "melee", tier: 1, cost: 1, key: "1",
    desc: "侧身快斩，补平A之间的空档。",
    stats: { 段数: "1", 伤害: "1.05", 顿帧: "0.05s", 键位: "1" } },
  { id: "spin", label: "回旋斩", branch: "melee", tier: 2, cost: 1, parent: "slashX", key: "O",
    desc: "两段回旋，扫开贴身的一圈。",
    stats: { 段数: "2", 伤害: "1.35", 顿帧: "0.06s", 键位: "O" } },
  { id: "flurry", label: "极速连刺", branch: "melee", tier: 2, cost: 1, parent: "slashX", key: "3",
    desc: "原地四连突刺，压着人往前捅。",
    stats: { 段数: "4", 伤害: "0.70", 顿帧: "0.04s", 键位: "3" } },
  { id: "kick", label: "回旋踢", branch: "melee", tier: 3, cost: 1, parent: "spin", key: ";",
    desc: "一记踢开，给下一刀让出空位。",
    stats: { 段数: "1", 伤害: "1.20", 顿帧: "0.09s", 键位: ";" } },
  { id: "launch", label: "上挑斩", branch: "melee", tier: 3, cost: 1, parent: "flurry", key: "8",
    desc: "从低位撩上天，接空中连斩。",
    stats: { 段数: "1", 伤害: "1.45", 顿帧: "0.09s", 键位: "8" } },

  { id: "lunge", label: "突进刺", branch: "shift", tier: 1, cost: 1, key: "I",
    desc: "侧身弓步突刺，最短的贴脸距离。",
    stats: { 段数: "1", 伤害: "1.20", 前冲: "0.6m", 键位: "I" } },
  { id: "dash", label: "前冲斩", branch: "shift", tier: 2, cost: 1, parent: "lunge", key: "G",
    desc: "带着残影冲过去，刀跟着人走。",
    stats: { 段数: "1", 伤害: "1.30", 顿帧: "0.08s", 键位: "G" } },
  { id: "triple", label: "三连刺", branch: "shift", tier: 2, cost: 1, parent: "lunge", key: "Y",
    desc: "边进边刺三下。",
    stats: { 段数: "3", 伤害: "0.85", 顿帧: "0.05s", 键位: "Y" } },
  { id: "roll", label: "前滚翻", branch: "shift", tier: 1, cost: 1, key: "R",
    desc: "翻过横扫，落地还能接刀。",
    stats: { 段数: "—", 伤害: "—", 无敌: "翻滚中", 键位: "R" } },
  { id: "sidestep", label: "侧闪", branch: "shift", tier: 2, cost: 1, parent: "roll", key: "T",
    desc: "横向让开一条身位。",
    stats: { 段数: "—", 伤害: "—", 位移: "侧向", 键位: "T" } },
  { id: "sideflip", label: "侧空翻", branch: "shift", tier: 3, cost: 1, parent: "sidestep", key: "4",
    desc: "带着无敌翻过一整段。",
    stats: { 段数: "—", 伤害: "—", 横移: "5.2m", 键位: "4" } },
  { id: "backdash", label: "后跃拉开", branch: "shift", tier: 2, cost: 1, parent: "roll", key: "9",
    desc: "往后跳开，给重下劈让距离。",
    stats: { 段数: "—", 伤害: "—", 位移: "0.56m", 键位: "9" } },
  { id: "leap", label: "跃击", branch: "shift", tier: 3, cost: 1, parent: "dash", key: "E",
    desc: "跳起来砸下去。",
    stats: { 段数: "1", 伤害: "1.80", 顿帧: "0.12s", 键位: "E" } },

  { id: "aircombo", label: "空中连斩", branch: "air", tier: 1, cost: 1, key: "B",
    desc: "腾空两记横斩。",
    stats: { 段数: "2", 伤害: "1.30", 腾空: "1.2m", 键位: "B" } },
  { id: "plunge", label: "高跃下砸", branch: "air", tier: 2, cost: 1, parent: "aircombo", key: "M",
    desc: "从最高点把刀钉进地里。",
    stats: { 段数: "1", 伤害: "2.40", 顿帧: "0.17s", 键位: "M" } },

  { id: "guard", label: "格挡", branch: "guard", tier: 1, cost: 1, key: "L",
    desc: "抬刀接下这一下。",
    stats: { 段数: "—", 伤害: "—", 格挡: "抬刀", 键位: "L" } },

  { id: "spellCast", label: "朱雀符", branch: "spell", tier: 1, cost: 1, key: ",",
    desc: "一枚追踪符纸。",
    stats: { 段数: "1", 伤害: "1.10", 射程: "14m", 键位: "," } },
  { id: "spellBolt", label: "落雷符", branch: "spell", tier: 2, cost: 1, parent: "spellCast", key: ".",
    desc: "前方三道朱红落雷。",
    stats: { 段数: "3", 伤害: "1.35", 索敌: "12m", 键位: "." } },
  { id: "spellWard", label: "墨盾", branch: "spell", tier: 2, cost: 1, parent: "spellCast", key: "/",
    desc: "结印后短暂无敌。",
    stats: { 段数: "—", 伤害: "—", 无敌: "1.5s", 键位: "/" } },

  { id: "burst", label: "蓄力爆发", branch: "form", tier: 1, cost: 2, key: "P",
    desc: "全场最重的一记。",
    stats: { 段数: "1", 伤害: "2.20", 顿帧: "0.14s", 键位: "P" } },
  { id: "vortex", label: "裂变重组", branch: "form", tier: 2, cost: 2, parent: "burst", key: "5",
    desc: "解体、旋涡、再凝成人形。",
    stats: { 段数: "—", 伤害: "范围", 演出: "解体", 键位: "5" } },
  { id: "shatter", label: "千刃碎裂", branch: "form", tier: 2, cost: 1, parent: "burst", key: "6",
    desc: "千刃化作环身碎片。",
    stats: { 段数: "1", 伤害: "2.00", 条件: "千刃", 键位: "6" } },
]);

const INNATE_CARD = Object.freeze({
  id: "origin",
  label: "本源",
  desc: "开局即有。JJ 是轻击二连斩，KK 是重下劈；强化本源会同时提升两招。",
  stats: { 随身: "二连斩 / 重下劈", 键位: "JJ / KK", 强化消耗: "1 点" },
});

function polar(cx, cy, angleDeg, radius) {
  const a = (angleDeg * Math.PI) / 180;
  return { x: cx + Math.cos(a) * radius, y: cy + Math.sin(a) * radius };
}

function layoutConstellation(extraSkills = []) {
  const cx = 500;
  const cy = 420;
  const placed = [];
  const branchMap = new Map(BRANCHES.map((b) => [b.id, b]));

  const byBranch = new Map();
  for (const def of NODE_DEFS) {
    if (!byBranch.has(def.branch)) byBranch.set(def.branch, []);
    byBranch.get(def.branch).push(def);
  }

  for (const branch of BRANCHES) {
    const list = byBranch.get(branch.id) ?? [];
    const tiers = new Map();
    for (const node of list) {
      if (!tiers.has(node.tier)) tiers.set(node.tier, []);
      tiers.get(node.tier).push(node);
    }
    for (const [tier, group] of tiers) {
      const r = 130 + (tier - 1) * 85;
      const spread = Math.min(24, 8 + group.length * 5);
      group.forEach((node, i) => {
        const offset = (i - (group.length - 1) / 2) * spread;
        const pos = polar(cx, cy, branch.angle + offset, r);
        placed.push({ ...node, ...pos, kind: "core" });
      });
    }
  }

  /* 导入与自研技能：在各自扇区内以紧合的极坐标环展开，严禁角度过大溢出到邻枝 */
  const layoutExtras = (list, branchId) => {
    const b = branchMap.get(branchId);
    if (!b) return;
    const perRow = 4;
    list.forEach((skill, i) => {
      const row = Math.floor(i / perRow);
      const col = i % perRow;
      const countInRow = Math.min(perRow, list.length - row * perRow);
      const spread = 7.5; // 控制在 ±12° 扇区以内
      const offset = (col - (countInRow - 1) / 2) * spread;
      const r = 145 + row * 68;
      const pos = polar(cx, cy, b.angle + offset, r);
      placed.push({
        id: skill.id,
        label: skill.label,
        branch: branchId,
        tier: row + 1,
        cost: 1,
        parent: row === 0 ? null : list[i - perRow]?.id ?? null,
        desc: skill.desc,
        kind: "cast",
        stats: {
          形态: skill.selfCentered ? "自身" : skill.shape === "zone" ? "落点" : "直线",
          射程: skill.range ? `${skill.range}m` : "—",
          冷却: skill.cooldown ? `${skill.cooldown}s` : "—",
          消耗: "1 点",
        },
        ...pos,
      });
    });
  };

  layoutExtras(extraSkills.filter((s) => s.branch === "import"), "import");
  layoutExtras(extraSkills.filter((s) => s.branch === "forge"), "forge");

  return { cx, cy, nodes: placed, branches: BRANCHES };
}

export function isTreeMove(moveId) {
  if (!moveId) return false;
  if (NEVER_TREE.has(moveId)) return false;
  if (INNATE_SKILLS.includes(moveId)) return false;
  if (moveId.startsWith("arm_")) return false;
  return true;
}

class Portrait {
  constructor(canvas) {
    this.canvas = canvas;
    this.alive = true;
    this.ready = false;
    this.yaw = 0.42;

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: "high-performance",
    });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.renderer.setSize(canvas.clientWidth || 300, canvas.clientHeight || 320, false);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x0a0a0a);

    // 视角调退：保证 1.8 米全貌（从脚底到机头）完美显示在小视口中央
    this.camera = new THREE.PerspectiveCamera(30, (canvas.clientWidth || 300) / (canvas.clientHeight || 320), 0.08, 20);
    this.camera.position.set(0, 0.92, 3.8);
    this.camera.lookAt(0, 0.9, 0);

    this.scene.add(new THREE.HemisphereLight(0xf2efe9, 0x1a1a1a, 1.15));
    const sun = new THREE.DirectionalLight(0xffffff, 2.1);
    sun.position.set(18, 30, 14);
    this.scene.add(sun);
    const rim = new THREE.DirectionalLight(0xe0301e, 0.35);
    rim.position.set(-5, 2.5, -4);
    this.scene.add(rim);

    // 完全同款 NPR 水墨后处理渲染器（五级量化 + 深度边缘描边 + 纸面噪点）
    this.npr = new NprRenderer(this.renderer, this.scene, this.camera);

    this.resize();
    loadCharacter("/models/mecha.glb")
      .then((character) => {
        if (!this.alive) return;
        this.character = character;
        character.position.set(0, 0, 0);
        character.yaw = this.yaw;
        character.root.rotation.y = this.yaw + character.modelYawOffset;
        this.scene.add(character.root);
        this.ready = true;
      })
      .catch(() => {
        this.ready = false;
      });
  }

  resize() {
    const box = this.canvas.parentElement;
    const width = Math.max(160, box?.clientWidth ?? 300);
    const height = Math.max(180, box?.clientHeight ?? 320);
    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.npr.setSize(width, height);
  }

  update(dt, time = performance.now() / 1000) {
    if (!this.ready || !this.character) return;
    this.yaw += dt * 0.22;
    this.character.yaw = this.yaw;
    this.character.root.rotation.y = this.yaw + this.character.modelYawOffset;
    this.character.animator.setLocomotion(0);
    this.character.animator.update(dt);
    this.npr.render(time);
  }

  dispose() {
    this.alive = false;
    this.ready = false;
    this.renderer.dispose();
  }
}

export class SkillTree {
  /**
   * @param root  #skill-tree
   * @param run   Campaign
   * @param extras { import: [], forge: [] }
   */
  constructor(root, run, extras = {}) {
    this.root = root;
    this.run = run;
    this.layout = layoutConstellation([
      ...(extras.import ?? []).map((s) => ({ ...s, branch: "import" })),
      ...(extras.forge ?? []).map((s) => ({ ...s, branch: "forge" })),
    ]);
    this.nodeById = new Map(this.layout.nodes.map((n) => [n.id, n]));
    this.run.registerSkills?.(["origin", ...this.layout.nodes.map((node) => node.id)]);
    this.open = false;
    this.hoverId = "origin";
    this.flash = "";
    this.onChange = null;
    this.portrait = null;
    this.#render();
  }

  isUnlocked(id) {
    if (!id || !isTreeMove(id)) return true;
    return this.run.isUnlocked(id);
  }

  canUpgrade(id) {
    const node = this.nodeById.get(id);
    if (id === "origin") return this.run.canUpgradeSkill?.("origin", { maxLevel: MAX_SKILL_LEVEL }) ?? false;
    if (!node) return false;
    return this.run.canUpgradeSkill?.(id, { cost: node.cost, maxLevel: MAX_SKILL_LEVEL }) ?? false;
  }

  upgrade(id) {
    const node = id === "origin" ? INNATE_CARD : this.nodeById.get(id);
    if (!node || !this.canUpgrade(id)) return false;
    const cost = id === "origin" ? 1 : node.cost;
    if (!this.run.upgradeSkill?.(id, { cost, maxLevel: MAX_SKILL_LEVEL })) return false;
    this.flash = `${node.label} 强化至 Lv.${this.run.skillLevel(id)}`;
    this.#paint();
    this.onChange?.();
    return true;
  }

  grantDebugXp() {
    const gained = this.run.gainXp(this.run.xpNeed());
    this.flash = gained > 0 ? `调试 · 朱脉升至第 ${this.run.xpLevel} 脉` : "调试 · 朱红已入账";
    this.#paint();
    return gained;
  }

  unlockAll() {
    this.run.registerSkills?.(["origin", ...this.layout.nodes.map((node) => node.id)]);
    this.flash = "全部技能已开放 · 佛龛只强化属性";
    this.#paint();
    this.onChange?.();
  }

  toggle() {
    this.open = !this.open;
    this.root.classList.toggle("on", this.open);
    if (this.open) {
      this.#ensurePortrait();
      this.#paint();
    }
    return this.open;
  }

  show() {
    if (this.open) return true;
    this.open = true;
    this.root.classList.add("on");
    this.#ensurePortrait();
    this.#paint();
    return true;
  }

  close() {
    if (!this.open) return;
    this.open = false;
    this.root.classList.remove("on");
  }

  tick(dt) {
    if (!this.open || !this.portrait) return;
    this.portrait.update(dt);
  }

  #ensurePortrait() {
    if (this.portrait) {
      this.portrait.resize();
      return;
    }
    const canvas = this.root.querySelector(".st-portrait canvas");
    if (!canvas) return;
    this.portrait = new Portrait(canvas);
  }

  #render() {
    const { cx, cy, nodes, branches } = this.layout;
    const lines = nodes
      .filter((n) => n.parent && this.nodeById.has(n.parent))
      .map((n) => {
        const p = this.nodeById.get(n.parent);
        return `<line data-edge="${n.id}" x1="${p.x}" y1="${p.y}" x2="${n.x}" y2="${n.y}" />`;
      })
      .join("");
    const originEdges = nodes
      .filter((n) => !n.parent)
      .map((n) => `<line data-edge="${n.id}" x1="${cx}" y1="${cy}" x2="${n.x}" y2="${n.y}" class="faint" />`)
      .join("");
    const seals = nodes
      .map((n) => `
        <g class="st-node" data-id="${n.id}" transform="translate(${n.x} ${n.y})">
          <circle class="st-ring" r="18" />
          <circle class="st-core" r="11" />
          <text class="st-glyph" text-anchor="middle" dy="4">${n.label.slice(0, 1)}</text>
          <text class="st-caption" text-anchor="middle" y="30">${n.label}</text>
        </g>`)
      .join("");
    const labels = branches
      .map((b) => {
        const p = polar(cx, cy, b.angle, 88);
        return `<text class="st-branch" x="${p.x}" y="${p.y}" text-anchor="middle" dy="4">${b.label}</text>`;
      })
      .join("");

    this.root.innerHTML = `
      <div class="st-veil"></div>
      <div class="st-frame">
        <header class="st-head">
          <span>朱脉</span>
          <strong>技能谱</strong>
          <small>全技能已开放 · 点击节点强化 · Esc 关闭</small>
        </header>
        <div class="st-body">
          <section class="st-stage">
            <svg class="st-map" viewBox="0 0 1000 840" aria-label="朱脉技能树">
              <defs>
                <radialGradient id="st-glow" cx="50%" cy="50%" r="50%">
                  <stop offset="0%" stop-color="#e0301e" stop-opacity="0.22" />
                  <stop offset="70%" stop-color="#e0301e" stop-opacity="0.04" />
                  <stop offset="100%" stop-color="#0a0a0a" stop-opacity="0" />
                </radialGradient>
              </defs>
              <circle class="st-orbit" cx="${cx}" cy="${cy}" r="130" />
              <circle class="st-orbit" cx="${cx}" cy="${cy}" r="215" />
              <circle class="st-orbit" cx="${cx}" cy="${cy}" r="300" />
              <circle class="st-orbit faint" cx="${cx}" cy="${cy}" r="385" />
              <circle cx="${cx}" cy="${cy}" r="240" fill="url(#st-glow)" />
              <g class="st-edges">${originEdges}${lines}</g>
              ${labels}
              <g class="st-origin" data-origin="1" transform="translate(${cx} ${cy})">
                <circle r="42" />
                <circle r="26" />
                <text text-anchor="middle" dy="-1">本源</text>
                <text class="st-sub" text-anchor="middle" dy="15">JJ / KK</text>
              </g>
              ${seals}
            </svg>
          </section>
          <aside class="st-dossier">
            <div class="st-portrait">
              <canvas></canvas>
              <em>红</em>
            </div>
            <div class="st-card">
              <div class="st-card-kicker">本源</div>
              <h3>本源</h3>
              <p>开局即有。JJ 是轻击二连斩，KK 是重下劈。</p>
              <dl class="st-stats"></dl>
              <button type="button" class="st-unlock">强化属性</button>
            </div>
          </aside>
        </div>
        <footer class="st-foot">
          <div class="st-xp"><i></i></div>
          <div class="st-meta"></div>
        </footer>
      </div>
    `;

    this.map = this.root.querySelector(".st-map");
    this.card = this.root.querySelector(".st-card");
    this.unlockBtn = this.root.querySelector(".st-unlock");
    this.xpBar = this.root.querySelector(".st-xp > i");
    this.meta = this.root.querySelector(".st-meta");
    this.root.querySelector(".st-veil").addEventListener("click", () => this.close());
    this.unlockBtn.addEventListener("click", () => {
      if (this.hoverId) this.upgrade(this.hoverId);
    });
    this.map.addEventListener("click", (event) => {
      const origin = event.target.closest("[data-origin]");
      if (origin) {
        this.hoverId = "origin";
        this.#paint();
        return;
      }
      const node = event.target.closest("[data-id]");
      if (!node) return;
      this.hoverId = node.dataset.id;
      this.#paint();
    });
    this.#paint();
  }

  #paint() {
    const { next, into, need } = this.run.xpState();
    this.xpBar.style.width = `${(into / need) * 100}%`;
    this.meta.innerHTML =
      `<b>第 ${this.run.xpLevel} 脉</b>` +
      `<span>朱红 ${Math.floor(this.run.xp)}</span>` +
      `<span>强化点 ${this.run.skillPoints}</span>` +
      `<span>距下一脉 ${Math.ceil(next - this.run.xp)}</span>` +
      (this.flash ? `<em>${this.flash}</em>` : "");

    for (const node of this.layout.nodes) {
      const el = this.map.querySelector(`[data-id="${node.id}"]`);
      const edge = this.map.querySelector(`[data-edge="${node.id}"]`);
      const owned = this.run.isUnlocked(node.id);
      const ready = this.canUpgrade(node.id);
      const maxed = this.run.skillLevel(node.id) >= MAX_SKILL_LEVEL;
      el?.classList.toggle("owned", owned);
      el?.classList.toggle("ready", ready);
      el?.classList.toggle("locked", !owned && !ready);
      el?.classList.toggle("maxed", maxed);
      el?.classList.toggle("focus", this.hoverId === node.id);
      edge?.classList.toggle("owned", owned);
      edge?.classList.toggle("ready", ready);
    }

    const origin = this.hoverId === "origin" || !this.nodeById.has(this.hoverId);
    const node = origin ? INNATE_CARD : this.nodeById.get(this.hoverId);
    const skillId = origin ? "origin" : node.id;
    const owned = this.run.isUnlocked(skillId);
    const ready = this.canUpgrade(skillId);
    const level = this.run.skillLevel(skillId);
    const rank = this.run.skillRank(skillId);
    const maxed = level >= MAX_SKILL_LEVEL;
    const command = origin
      ? "JJ / KK"
      : performanceCommandDisplay(skillId, owned);

    this.card.querySelector(".st-card-kicker").textContent = owned
      ? `已解锁 · Lv.${level}`
      : "未解锁";
    this.card.querySelector("h3").textContent = node.label;
    this.card.querySelector("p").textContent = owned
      ? node.desc
      : `${node.desc}按键在解锁前显示为 ???。`;
    const stats = {
      ...(node.stats ?? {}),
      键位: command,
      等级: `Lv.${level} / ${MAX_SKILL_LEVEL}`,
      威力加成: `+${rank * 10}%`,
      冷却缩减: `-${rank * 5}%`,
      范围加成: `+${(rank * 0.12).toFixed(2)}m`,
    };
    this.card.querySelector(".st-stats").innerHTML = Object.entries(stats)
      .map(([key, value]) => `<div><dt>${key}</dt><dd>${value}</dd></div>`)
      .join("");
    this.unlockBtn.disabled = !ready;
    this.unlockBtn.textContent = maxed
      ? "已满级"
      : ready
        ? `强化属性 · ${origin ? 1 : node.cost} 点`
        : "强化点不足";
  }

  refresh() {
    if (this.open) this.#paint();
  }
}

/**
 * 击杀掉落的朱红。先停一拍，再飞向玩家。
 * 用实体小球而不是屏幕数字：它要和场景一起过 NPR 的朱红。
 */
export class VermilionDrops {
  constructor(scene) {
    this.scene = scene;
    this.items = [];
    this.coreGeometry = new THREE.SphereGeometry(0.095, 12, 10);
    this.ringGeometry = new THREE.TorusGeometry(0.16, 0.011, 5, 28);
    this.trailGeometry = new THREE.SphereGeometry(0.025, 6, 4);
    this.coreMaterial = new THREE.MeshBasicMaterial({
      color: 0xe0301e,
      transparent: true,
      opacity: 0.98,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      toneMapped: false,
    });
    this.hotMaterial = new THREE.MeshBasicMaterial({
      color: 0xffeee6,
      transparent: true,
      opacity: 0.92,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      toneMapped: false,
    });
    this.ringMaterial = new THREE.MeshBasicMaterial({
      color: 0xe0301e,
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      toneMapped: false,
    });
    this.trailMaterial = new THREE.MeshBasicMaterial({
      color: 0xe0301e,
      transparent: true,
      opacity: 0.46,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      toneMapped: false,
    });

    /* Sprite 光晕用一张 64px 的程序化径向纹理。比 PointLight 便宜得多：
       十几个敌人同屏可能同时飞出 30 颗球，给每颗挂灯会让阴影和光照成本爆炸。 */
    const canvas = document.createElement("canvas");
    canvas.width = 64;
    canvas.height = 64;
    const ctx = canvas.getContext("2d");
    const gradient = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
    gradient.addColorStop(0, "rgba(255,238,230,1)");
    gradient.addColorStop(0.13, "rgba(224,48,30,0.94)");
    gradient.addColorStop(0.42, "rgba(224,48,30,0.34)");
    gradient.addColorStop(1, "rgba(224,48,30,0)");
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, 64, 64);
    this.glowTexture = new THREE.CanvasTexture(canvas);
    this.glowTexture.colorSpace = THREE.SRGBColorSpace;
    this.glowMaterial = new THREE.SpriteMaterial({
      map: this.glowTexture,
      color: 0xe0301e,
      transparent: true,
      opacity: 0.82,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      toneMapped: false,
    });
  }

  spawn(position, amount = 10, { grade = null, bonus = 0 } = {}) {
    const count = amount >= 80 ? 6 : amount >= 24 ? 4 : amount > 0 ? 3 : 2;
    const share = amount / count;
    for (let i = 0; i < count; i += 1) {
      const group = new THREE.Group();
      group.name = "vermilion-orb";
      group.position.copy(position);
      group.position.y += 0.72 + Math.random() * 0.42;

      const core = new THREE.Mesh(this.coreGeometry, this.coreMaterial);
      const hot = new THREE.Mesh(this.coreGeometry, this.hotMaterial);
      hot.scale.setScalar(0.38);
      const halo = new THREE.Sprite(this.glowMaterial);
      halo.scale.set(0.58, 0.58, 0.58);
      const ring = new THREE.Mesh(this.ringGeometry, this.ringMaterial);
      ring.rotation.x = Math.PI * (0.18 + Math.random() * 0.22);
      const ringB = new THREE.Mesh(this.ringGeometry, this.ringMaterial);
      ringB.scale.setScalar(0.73);
      ringB.rotation.set(Math.PI * 0.62, Math.random() * Math.PI, 0);
      group.add(halo, core, hot, ring, ringB);

      const trail = [];
      const history = [];
      for (let j = 0; j < 4; j += 1) {
        const mote = new THREE.Mesh(this.trailGeometry, this.trailMaterial);
        mote.scale.setScalar(1 - j * 0.17);
        group.add(mote);
        trail.push(mote);
        history.push(group.position.clone());
      }

      this.scene.add(group);
      this.items.push({
        group,
        core,
        halo,
        ring,
        ringB,
        trail,
        history,
        amount: share,
        grade,
        bonus: bonus / count,
        age: 0,
        wait: 0.24 + i * 0.045,
        vx: (Math.random() - 0.5) * 3,
        vy: 3.5 + Math.random() * 1.9,
        vz: (Math.random() - 0.5) * 3,
        spin: (Math.random() < 0.5 ? -1 : 1) * (2.2 + Math.random() * 2.4),
      });
    }
  }

  update(dt, playerPos, onCollect) {
    if (dt <= 0) return;
    for (let i = this.items.length - 1; i >= 0; i -= 1) {
      const orb = this.items[i];
      orb.age += dt;
      if (orb.age < orb.wait) {
        orb.group.position.x += orb.vx * dt;
        orb.group.position.y += orb.vy * dt;
        orb.group.position.z += orb.vz * dt;
        orb.vy -= 7 * dt;
        orb.vx *= Math.exp(-dt * 1.6);
        orb.vz *= Math.exp(-dt * 1.6);
      } else {
        /* 吸到胸口，而不是脚边。最后半米再加速并缩小，读起来像被身体吞入，
           不是球滚到角色脚下突然消失。 */
        const dx = playerPos.x - orb.group.position.x;
        const dy = playerPos.y + 1.36 - orb.group.position.y;
        const dz = playerPos.z - orb.group.position.z;
        const dist = Math.hypot(dx, dy, dz) || 1;
        const speed = 10 + (orb.age - orb.wait) * 11 + Math.max(0, 2.4 - dist) * 7;
        const step = Math.min(dist, speed * dt);
        orb.group.position.x += (dx / dist) * step;
        orb.group.position.y += (dy / dist) * step;
        orb.group.position.z += (dz / dist) * step;
        const close = THREE.MathUtils.clamp(dist / 1.3, 0.28, 1);
        orb.group.scale.setScalar(close * (0.92 + Math.sin(orb.age * 17) * 0.08));
        if (dist < 0.34 || orb.age > 3.35) {
          onCollect?.(orb.amount, { grade: orb.grade, bonus: orb.bonus });
          this.scene.remove(orb.group);
          this.items.splice(i, 1);
          continue;
        }
      }

      orb.ring.rotation.z += orb.spin * dt;
      orb.ringB.rotation.z -= orb.spin * 0.72 * dt;
      orb.halo.scale.setScalar(0.5 + Math.sin(orb.age * 12 + i) * 0.075);
      orb.core.scale.setScalar(0.9 + Math.sin(orb.age * 16 + i * 0.7) * 0.13);

      /* 四点拖尾留在世界空间，再换回 group 局部坐标。它让高速回吸有方向，
         同时只复用四个小球，不每帧创建粒子。 */
      orb.history.unshift(orb.group.position.clone());
      orb.history.length = orb.trail.length + 1;
      for (let j = 0; j < orb.trail.length; j += 1) {
        const sample = orb.history[Math.min(orb.history.length - 1, j + 1)];
        orb.trail[j].position.copy(sample).sub(orb.group.position);
      }
      if (orb.age > 3.35) {
        onCollect?.(orb.amount, { grade: orb.grade, bonus: orb.bonus });
        this.scene.remove(orb.group);
        this.items.splice(i, 1);
      }
    }
  }

  clear() {
    for (const orb of this.items) this.scene.remove(orb.group);
    this.items.length = 0;
  }

  dispose() {
    this.clear();
    this.coreGeometry.dispose();
    this.ringGeometry.dispose();
    this.trailGeometry.dispose();
    this.coreMaterial.dispose();
    this.hotMaterial.dispose();
    this.ringMaterial.dispose();
    this.trailMaterial.dispose();
    this.glowMaterial.dispose();
    this.glowTexture.dispose();
  }
}
