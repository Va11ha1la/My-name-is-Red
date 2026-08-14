import * as THREE from "three";

/**
 * 地面搓招提示。
 *
 * 战斗里时不时在玩家附近的地面上淡淡浮出一条**他还没用过**的按键组合，
 * 亮一下再化掉。它替代不了 H 指令谱，作用是"让玩家知道还有这一招存在" ——
 * 全技能开局开放之后，没被提过的招在整局里根本不会被想起来。
 *
 * ── 三条设计约束 ──
 *  1. **只提没用过的**。用过一次的招不再出现在提示里，否则常用的 JJ/KK 会
 *     霸占提示位，真正没被发现的招永远轮不到。
 *  2. **不抢视线**。贴地、低透明度、短命，且永远落在角色**身后侧**的扇区 ——
 *     正前方是玩家看敌人的地方，压字上去就成了干扰。
 *  3. **不遮判定**。纯 Basic 材质、depthWrite: false、不投影，和 groundScar
 *     同一套贴地做法。
 */

const TEX_W = 512;
const TEX_H = 168;

/** 把一条搓招（"JKP"）画成一张贴地纹理。字之间留大间距，贴地看着才不糊。 */
function commandTexture(keys, label) {
  const canvas = document.createElement("canvas");
  canvas.width = TEX_W;
  canvas.height = TEX_H;
  const ctx = canvas.getContext("2d");

  ctx.textAlign = "center";
  ctx.textBaseline = "middle";

  /* 按键：亮朱红 + 外发光。地面是浅色石台，纯 #e0301e 压上去偏暗；
     加一层同色 shadowBlur 相当于自发光，贴地看才"亮得起来"。 */
  ctx.font = "900 96px 'Cascadia Mono', Consolas, monospace";
  const spacing = 104;
  const startX = TEX_W / 2 - ((keys.length - 1) * spacing) / 2;
  ctx.shadowColor = "rgba(255, 96, 68, 0.95)";
  ctx.shadowBlur = 26;
  ctx.fillStyle = "#ff6a4d";
  for (let i = 0; i < keys.length; i += 1) {
    // 描两遍：第二遍叠上去把中心推到接近纯白，边缘保留朱红辉光
    ctx.fillText(keys[i], startX + i * spacing, 64);
  }
  ctx.shadowBlur = 10;
  ctx.fillStyle = "#fff0ea";
  for (let i = 0; i < keys.length; i += 1) {
    ctx.fillText(keys[i], startX + i * spacing, 64);
  }

  // 招名：纸白小字压在下面，让玩家知道这串键是干嘛的
  ctx.shadowColor = "rgba(0, 0, 0, 0.9)";
  ctx.shadowBlur = 8;
  ctx.fillStyle = "#f7f4ee";
  ctx.font = "700 40px 'Songti SC', 'SimSun', serif";
  ctx.fillText(label, TEX_W / 2, 136);
  ctx.shadowBlur = 0;

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

export class ComboGroundHints {
  /**
   * @param scene       挂载的场景
   * @param commands    全部搓招（performance-commands 的 PERFORMANCE_COMMANDS）
   * @param opts.isUsable  (command) => bool，过滤掉未解锁 / 不可用的招
   */
  constructor(scene, commands, { isUsable = () => true } = {}) {
    this.scene = scene;
    this.commands = commands;
    this.isUsable = isUsable;
    /** 已经用过的招（targetId）。用过就永远不再提示。 */
    this.used = new Set();
    /** 已经提示过的招：一轮里先把没提过的走一遍，走完才允许重复。 */
    this.shown = new Set();
    this.active = [];
    /** 纹理按 targetId 缓存 —— 同一条招反复提示不该反复建 canvas。 */
    this.textures = new Map();
    this.timer = 4;
    this.enabled = true;
  }

  /** 玩家真的放出了这一招：从提示池里永久摘掉。 */
  markUsed(targetId) {
    if (!targetId) return;
    this.used.add(targetId);
  }

  #pick() {
    const pool = this.commands.filter((command) =>
      !this.used.has(command.targetId) && this.isUsable(command));
    if (!pool.length) return null;
    // 先补没提过的；全提过一轮后清空重来，保证轮换而不是永远随机撞同几条
    let fresh = pool.filter((command) => !this.shown.has(command.targetId));
    if (!fresh.length) {
      this.shown.clear();
      fresh = pool;
    }
    const pick = fresh[Math.floor(Math.random() * fresh.length)];
    this.shown.add(pick.targetId);
    return pick;
  }

  #texture(command) {
    let texture = this.textures.get(command.targetId);
    if (!texture) {
      texture = commandTexture(command.display ?? command.keys, command.label);
      this.textures.set(command.targetId, texture);
    }
    return texture;
  }

  #spawn(command, at, yaw) {
    /* 加色混合：地面提示要"亮"，普通 alpha 混合在浅色石台上永远是灰的 ——
       它把纸白往地板色里掺，越亮的地板越糊。Additive 是往上加光，
       和 vfx 里其它贴地特效同一套做法。 */
    const material = new THREE.MeshBasicMaterial({
      map: this.#texture(command),
      transparent: true,
      opacity: 0,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(3.9, 1.28), material);
    mesh.rotation.x = -Math.PI / 2;
    /* 字朝向角色当前朝向 —— 贴地文字最怕的就是"倒着的"，
       跟着 yaw 转一次就永远是正的。 */
    mesh.rotation.z = -yaw;
    mesh.position.copy(at);
    mesh.renderOrder = 2;
    mesh.frustumCulled = false;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    this.scene.add(mesh);
    // 淡入 → 停留 → 淡出，全程低透明度：提示，不是公告
    this.active.push({ mesh, material, age: 0, life: 3.4 });
  }

  /**
   * @param dt        帧长
   * @param position  角色位置
   * @param yaw       角色朝向
   * @param allowed   本帧是否允许新弹提示（战斗中且没在演出里）
   */
  update(dt, position, yaw = 0, allowed = true) {
    for (let i = this.active.length - 1; i >= 0; i -= 1) {
      const item = this.active[i];
      item.age += dt;
      const t = item.age / item.life;
      if (t >= 1) {
        this.scene.remove(item.mesh);
        item.mesh.geometry.dispose();
        item.material.dispose();   // 贴图是共享缓存，这里不能 dispose
        this.active.splice(i, 1);
        continue;
      }
      /* 0→0.14 淡入，0.78→1 淡出。峰值 0.34 → 0.85（用户："要更亮一点"）：
         仍是淡入淡出的短暂提示，但在场时必须看得清，否则等于没有。
         中段再叠一次很慢的呼吸，让它在地上是"活的"而不是一块贴纸。 */
      const fade = t < 0.14 ? t / 0.14 : t > 0.78 ? 1 - (t - 0.78) / 0.22 : 1;
      const breathe = 0.9 + 0.1 * Math.sin(item.age * 3.1);
      item.material.opacity = fade * 0.85 * breathe;
    }

    if (!this.enabled || !allowed || !position) return;
    this.timer -= dt;
    if (this.timer > 0) return;
    // 6–11 秒来一条。太密会变成满地字，太疏就等于没有
    this.timer = 6 + Math.random() * 5;
    if (this.active.length >= 2) return;

    const command = this.#pick();
    if (!command) return;

    /* 落点：角色**身后侧**的扇区，2.6–4.2m。正前方留给敌人 ——
       战斗中往前看的时候地上压一行字，读起来是干扰而不是提示。 */
    const back = yaw + Math.PI;
    const angle = back + (Math.random() - 0.5) * 1.9;
    const distance = 2.6 + Math.random() * 1.6;
    const at = new THREE.Vector3(
      position.x + Math.sin(angle) * distance,
      0.015,
      position.z + Math.cos(angle) * distance,
    );
    this.#spawn(command, at, yaw);
  }

  clear() {
    for (const item of this.active) {
      this.scene.remove(item.mesh);
      item.mesh.geometry.dispose();
      item.material.dispose();
    }
    this.active.length = 0;
  }

  dispose() {
    this.clear();
    for (const texture of this.textures.values()) texture.dispose();
    this.textures.clear();
  }
}
