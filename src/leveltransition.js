import * as THREE from "three";
import { createShadertoyTransitions } from "./shadertoytransitions.js";

/*
 * 关卡之间的统一转场控制器。
 *
 * 视觉不再是一张“参考风格”的共用近似 shader：每个 variant 都是它对应的
 * ShaderToy 原始算法，独立材质、独立分辨率预算。canvas 放在 DOM 最上层，
 * 因而能跨过旧场景 dispose / 新场景异步 build 之间的空档。
 */

const smoother = (x) => {
  const t = THREE.MathUtils.clamp(x, 0, 1);
  return t * t * t * (t * (t * 6 - 15) + 10);
};

export class LevelTransition {
  constructor(host) {
    this.host = host;
    this.element = document.createElement("section");
    this.element.id = "level-transition";
    this.element.setAttribute("aria-live", "polite");
    this.element.setAttribute("aria-hidden", "true");
    this.element.innerHTML =
      `<canvas aria-hidden="true"></canvas>` +
      `<div class="transition-card">` +
        `<span data-transition-kicker>AREA CLEARED</span>` +
        `<strong data-transition-title>正在穿过裂隙</strong>` +
        `<i></i>` +
        `<small data-transition-note>重构场景坐标</small>` +
      `</div>`;
    host.append(this.element);

    this.canvas = this.element.querySelector("canvas");
    this.card = this.element.querySelector(".transition-card");
    this.kicker = this.element.querySelector("[data-transition-kicker]");
    this.title = this.element.querySelector("[data-transition-title]");
    this.note = this.element.querySelector("[data-transition-note]");

    this.renderer = new THREE.WebGLRenderer({
      canvas: this.canvas,
      alpha: false,
      antialias: false,
      powerPreference: "high-performance",
    });
    this.renderer.setPixelRatio(1);
    this.renderer.setClearColor(0x000000, 1);
    this.automated = typeof navigator !== "undefined" &&
      (navigator.webdriver || /HeadlessChrome/i.test(navigator.userAgent));

    this.scene = new THREE.Scene();
    this.camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.effects = createShadertoyTransitions();
    this.activeName = "warp";
    this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.effects.warp.material);
    this.scene.add(this.mesh);

    this.width = innerWidth;
    this.height = innerHeight;
    this.phase = "idle"; // idle | waiting | closing | hold | opening
    this.cover = 0;
    this.phaseTime = 0;
    this.delay = 0;
    this.closeDuration = 1.9;
    this.openDuration = 1.35;
    this.holdDuration = 1.35;
    this.pendingReveal = false;
    this.onCovered = null;
    this.coveredCalled = false;
    this.exit = null;

    this._lookMatrix = new THREE.Matrix4();
    this._lookQuat = new THREE.Quaternion();
    this._cameraTarget = new THREE.Vector3();
    this._cameraLook = new THREE.Vector3();
    this.resize(innerWidth, innerHeight);
    this.#setCover(0);
  }

  #setEffect(name = "warp") {
    this.activeName = this.effects[name] ? name : "warp";
    this.mesh.material = this.effects[this.activeName].material;
    this.resize(this.width, this.height);
  }

  resize(width, height) {
    this.width = Math.max(2, width);
    this.height = Math.max(2, height);
    const authoredScale = this.effects[this.activeName]?.scale ?? 0.72;
    const scale = this.automated ? Math.min(authoredScale, 0.20) : authoredScale;
    const w = Math.max(2, Math.round(this.width * scale));
    const h = Math.max(2, Math.round(this.height * scale));
    this.renderer.setSize(w, h, false);
    const uniforms = this.mesh.material.uniforms;
    uniforms.iResolution.value.set(w, h, 1);
  }

  /** 在加载幕内逐一编译五套独立程序，避免第一次切到某章时现编。 */
  async prewarm() {
    const previous = this.activeName;
    for (const name of Object.keys(this.effects)) {
      this.#setEffect(name);
      await this.renderer.compileAsync(this.scene, this.camera);
      // compileAsync 只建 program；真正画一帧把 uniform/target 路径也走通。
      this.effects[name].material.uniforms.iTime.value = 0;
      this.renderer.render(this.scene, this.camera);
    }
    this.#setEffect(previous);
  }

  #setCover(value) {
    this.cover = THREE.MathUtils.clamp(value, 0, 1);
    // 保留原 shader 的完整画面，遮盖/揭幕只由合成层透明度负责。
    this.canvas.style.opacity = String(this.cover);
    this.card.style.opacity = String(smoother((this.cover - 0.36) / 0.44));
  }

  #show({ kicker, title, note, variant }) {
    this.kicker.textContent = kicker || "AREA CLEARED";
    this.title.textContent = title || "正在穿过裂隙";
    this.note.textContent = note || "重构场景坐标";
    this.#setEffect(variant);
    this.element.classList.add("on");
    this.element.setAttribute("aria-hidden", "false");
  }

  beginScreen({
    kicker = "AREA CLEARED",
    title = "正在穿过裂隙",
    note = "重构场景坐标",
    variant = "warp",
    delay = 0,
    closeDuration = 1.9,
    openDuration = 1.35,
    holdDuration = 1.35,
    onCovered = null,
  } = {}) {
    if (this.phase !== "idle" && this.phase !== "opening") return false;
    this.#show({ kicker, title, note, variant });
    this.phase = delay > 0 ? "waiting" : "closing";
    this.phaseTime = 0;
    this.delay = Math.max(0, delay);
    this.closeDuration = Math.max(0.25, closeDuration);
    this.openDuration = Math.max(0.25, openDuration);
    this.holdDuration = Math.max(0, holdDuration);
    this.pendingReveal = false;
    this.#setCover(0);
    this.onCovered = onCovered;
    this.coveredCalled = false;
    this.onAudioDuck?.("out", this.closeDuration + this.delay);
    return true;
  }

  beginPortal({ character, camera, portal, fromTitle, toTitle, onCovered }) {
    if (!character || !camera || !portal || this.exit ||
        (this.phase !== "idle" && this.phase !== "opening")) return false;
    const startPos = character.position.clone();
    const target = portal.position.clone();
    const floorDrop = portal.mode === "fall";
    if (floorDrop) target.y -= 8.5;

    this.exit = {
      character,
      camera,
      portal,
      time: 0,
      duration: floorDrop ? 3.75 : 3.35,
      startPos,
      target,
      startScale: character.root.scale.clone(),
      startRotation: character.root.rotation.clone(),
      startCameraPos: camera.position.clone(),
      startCameraQuat: camera.quaternion.clone(),
      startFov: camera.fov,
      worldReleased: false,
    };

    character.velocity.set(0, 0, 0);
    this.beginScreen({
      kicker: floorDrop ? "DESCENT // AREA CLEARED" : "EVENT HORIZON // AREA CLEARED",
      title: toTitle || "下一章",
      note: floorDrop ? "跟随目标下坠 · 重建空间" : "穿过事件视界 · 重建空间",
      variant: portal.variant || "warp",
      delay: floorDrop ? 1.05 : 0.9,
      closeDuration: floorDrop ? 2.15 : 1.95,
      openDuration: 1.45,
      holdDuration: floorDrop ? 1.75 : 1.5,
      onCovered,
    });
    return true;
  }

  #releaseWorldActor() {
    const e = this.exit;
    if (!e || e.worldReleased) return;
    e.worldReleased = true;
    e.character.root.scale.copy(e.startScale);
    e.character.root.rotation.copy(e.startRotation);
    e.camera.fov = e.startFov;
    e.camera.updateProjectionMatrix();
  }

  #updateExit(dt) {
    if (!this.exit) return;
    const e = this.exit;
    if (e.worldReleased) return;
    e.time += dt;
    const p = THREE.MathUtils.clamp(e.time / e.duration, 0, 1);
    const k = smoother(p);
    const { character, camera, portal } = e;

    if (portal.mode === "fall") {
      character.position.lerpVectors(e.startPos, e.target, k);
      character.root.scale.copy(e.startScale).multiplyScalar(THREE.MathUtils.lerp(1, 0.38, k));
      character.root.rotation.y = e.startRotation.y + k * Math.PI * 1.35;
      character.root.rotation.z = e.startRotation.z + k * 0.48;

      this._cameraTarget.set(portal.position.x, portal.position.y + 1.45, portal.position.z + 0.55);
      camera.position.lerpVectors(e.startCameraPos, this._cameraTarget, smoother(Math.min(1, p * 1.18)));
      this._cameraLook.copy(character.position).add(new THREE.Vector3(0, 0.65, 0));
      this._lookMatrix.lookAt(camera.position, this._cameraLook, camera.up);
      this._lookQuat.setFromRotationMatrix(this._lookMatrix);
      camera.quaternion.slerpQuaternions(e.startCameraQuat, this._lookQuat, k);
      camera.rotateZ(Math.sin(p * Math.PI) * 0.18);
      camera.fov = THREE.MathUtils.lerp(e.startFov, 76, k);
    } else {
      character.position.lerpVectors(e.startPos, e.target, k);
      character.root.scale.copy(e.startScale).multiplyScalar(Math.max(0.055, 1 - k * 0.945));
      character.root.rotation.y = e.startRotation.y + k * Math.PI * 2.2;

      const approach = new THREE.Vector3().subVectors(portal.position, e.startCameraPos).normalize();
      this._cameraTarget.copy(portal.position).addScaledVector(approach, -0.48);
      this._cameraTarget.y += 0.22;
      camera.position.lerpVectors(e.startCameraPos, this._cameraTarget, smoother(Math.min(1, p * 1.08)));
      this._cameraLook.copy(portal.position);
      this._lookMatrix.lookAt(camera.position, this._cameraLook, camera.up);
      this._lookQuat.setFromRotationMatrix(this._lookMatrix);
      camera.quaternion.slerpQuaternions(e.startCameraQuat, this._lookQuat, k);
      camera.fov = THREE.MathUtils.lerp(e.startFov, 38, k);
    }
    camera.updateProjectionMatrix();
  }

  update(dt, time) {
    this.#updateExit(dt);
    this.mesh.material.uniforms.iTime.value = time;

    if (this.phase === "waiting") {
      this.phaseTime += dt;
      if (this.phaseTime >= this.delay) {
        this.phase = "closing";
        this.phaseTime = 0;
      }
    } else if (this.phase === "closing") {
      this.phaseTime += dt;
      this.#setCover(smoother(this.phaseTime / this.closeDuration));
      if (this.phaseTime >= this.closeDuration) {
        this.#setCover(1);
        this.phase = "hold";
        this.phaseTime = 0;
      }
    } else if (this.phase === "opening") {
      this.phaseTime += dt;
      this.#setCover(1 - smoother(this.phaseTime / this.openDuration));
      if (this.phaseTime >= this.openDuration) {
        this.#setCover(0);
        this.phase = "idle";
        this.element.classList.remove("on");
        this.element.setAttribute("aria-hidden", "true");
        this.#resetExit();
      }
    } else if (this.phase === "hold") {
      this.phaseTime += dt;
      if (this.pendingReveal && this.phaseTime >= this.holdDuration) this.#startOpening();
    }

    if (this.phase === "hold" && !this.coveredCalled) {
      this.#releaseWorldActor();
      this.coveredCalled = true;
      this.onCovered?.();
    }

    if (this.phase !== "idle") {
      this.element.classList.toggle("holding", this.phase === "hold");
      this.renderer.render(this.scene, this.camera);
    }
  }

  reveal() {
    if (this.phase === "idle") return;
    if (this.phase === "hold" && this.phaseTime < this.holdDuration) {
      this.pendingReveal = true;
      return;
    }
    this.#startOpening();
  }

  #startOpening() {
    this.pendingReveal = false;
    this.phase = "opening";
    this.phaseTime = 0;
    this.#setCover(Math.max(this.cover, 1));
    this.element.classList.remove("holding");
    this.onAudioDuck?.("in", this.openDuration);
  }

  cancel() {
    this.#resetExit();
    this.phase = "idle";
    this.phaseTime = 0;
    this.#setCover(0);
    this.onCovered = null;
    this.element.classList.remove("on", "holding");
    this.element.setAttribute("aria-hidden", "true");
  }

  #resetExit() {
    if (this.exit) this.#releaseWorldActor();
    this.exit = null;
  }

  get portalPlaying() { return Boolean(this.exit); }
  get cinematic() { return this.phase !== "idle"; }
  get visible() { return this.phase !== "idle"; }
}
