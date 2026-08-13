# Vendored Casting Sources

This directory contains auditable source snapshots used by the game integration.

- `linear/`: LinearAbiltyCastingThreeJS at `f9ba4f91bfa1506b98f5f3cf801b80a975d7dd1a`
- `avatar/`: AvatarCastingAbilitiesThreeJS at `4f8bb5a03bdb4992fa5c4f6433d724efece00c34`

Only ability runtime code and its direct visual/input dependencies are included. Upstream app shells, renderers, post-processing pipelines, editors, HUDs, environments, characters, loaders, and world demos are intentionally excluded.

Project-specific integration belongs in `bridge/`. Compatibility edits inside the snapshots should be limited to the current render layer, depth sampling, and disabling unsupported distortion-only proxies.

## 已做的兼容改动

按「改得越少越好」的顺序，每一条都对应一个实测到的失败：

1. **图层** (`*/core/Layers.js`)：上游把 VFX 放 layer 1，本项目相机只渲染 layer 0 —— 原样搬过来技能完全不可见。全部映射到 0。
2. **深度采样** (`*/shaders/lib/common.glsl.js` 及三个体积材质)：上游的软粒子和体积裁剪要读「不透明场景的深度预 pass」，本项目**没有**这个 pass。把 npr 的 depthTexture 绑上去会让 WebGL 报 `Feedback loop`（实测每帧 220 次，绘制结果未定义），所以用 `HOST_HAS_SCENE_DEPTH` 守卫掉：默认不做深度淡入、不做射线裁剪。宿主哪天补了预 pass，定义这个宏即可恢复。
3. **画线投影上限** (`avatar/input/PathDrawer.js`)：`intersectPlane` 是解析求交、不受 `raycaster.far` 限制。本项目的第三人称相机能压得很低，射线擦着地平线会解出几百米外的交点 —— 实测抓到过一条 1090m 的「路径」。加了 60m 上限。
4. **调色板改红** (`*/config/settings.js`，另加 `avatar/materials/RockMaterial.js` 的上黑下红渐变与底部余烬)：上游是青蓝的冰和棕绿的土，而本项目的成片走黑白红三色化（`src/npr.js`）—— 那个 pass 只保留 `r - max(g,b)` 够大的像素，其余按亮度去饱和。青蓝的红边距是**负的**、棕色只有 0.08，两者都会被判成无彩色，于是冰糊成一片死白、土压进暗档变成一坨黑。判据和取值理由见 `scripts/verify-casting-palette.mjs`。

   **换色时最容易翻的车**：亮度权重里绿是 0.587、红只有 0.299，把一个青蓝换成同样饱和度的红，亮度会掉 50~70%。要匹配的是上游的**亮度**而不是饱和度 —— 所以 settings 里那些红看着偏粉是对的，NPR 后面会把留红的像素重新拉回朱红。验收脚本里那条「亮度不低于上游」就是为这个立的。

5. **预热只编译技能自己** (`bridge/ImportedCasting.js` 的 `_compile`)：`renderer.compileAsync(scene, camera)` 会轮询**整个场景**每个材质的 `program.isReady()`，而近战特效的寿命只有 0.2~0.6 秒 —— 玩家在预热期间挥一刀，那些材质会在轮询名单里被 dispose，下一轮取到 `currentProgram === undefined` 抛异常（unhandled rejection）。改成只遍历技能自己的 group。

## 开场预加载

「第一次做某个动作会卡一下」在这个项目里有**四种**互不相干的成因，而它们在画面上长得一模一样。全部挪进了 `main.js` 的 `preload()`（加载画面揭幕之前）：

| 成因 | 症状 | 怎么查 |
|---|---|---|
| 着色器懒编译 | 首次施法/挥刀顿一下 | `renderer.info.programs.length` 在动作前后涨了 |
| 贴图懒上传 | program 一个没涨仍然卡 | profile 里 `texSubImage2D` 占大头 |
| 资源懒加载 | 首次变车/裂变卡 | 网络面板有新请求 |
| AudioContext 懒建 | 首次任意带音效的动作卡 | profile 里 `#ensureContext` 占大头（实测 1408ms） |

**只看 program 计数会得出错误结论**：实测第一次变车 program 一个没涨、仍然卡 310ms，529ms 全在贴图上传。`compileAsync` 建 program，`initTexture` 才推贴图。

三个反复踩到的坑：

1. **`compileAsync` 编的是哪一份变体**。three 把输出色彩空间写进 program 的 cacheKey：直出画布是 `srgb`，渲进 render target 是 `srgb-linear`。这个游戏走 NPR 后处理（每帧渲进 composer 的 target），所以预热时必须 `setRenderTarget(composer.renderTarget1)` 再编，否则编出来的是游戏一帧都用不上的另一份 —— 预热"成功"，第一次挥刀照样卡 1763ms，而两个新 key 和已有的**只差一个字段**。
2. **`compileAsync` 轮询期间 scene 不能变**。它拿到材质清单后用 `setTimeout` 反复查 `program.isReady()`。期间任何一个材质被 dispose（一次性特效到寿命）或任何新对象挂进场景（懒加载模型刚好加载完），就会取到 `currentProgram === undefined` 抛 TypeError。**关键**：异常在 `setTimeout` 里，不在 Promise 链上 —— `.catch()` 拦不住，而那个 Promise 既不 resolve 也不 reject，`await` 它的人永远醒不过来。实测表现是加载画面永远停在某一句，游戏根本进不去。所以 `Vfx.warmup` 期间冻结特效回收、`preload()` 期间把懒加载容器摘出场景，且每一步都套超时兜底。
3. **`compile(scene, camera, targetScene)` 的灯光取自第三个参数**。收窄材质范围时若不传真实场景，灯光数为 0，编出来是零光变体，等于白编。

## 排查经验

浏览器验收时**先确认画面是活的**（`console` 零 pageerror + 截一张基线图），再判断任何视觉问题。主循环若在渲染前抛异常，画面会停在上一帧，此时所有"效果不可见"的结论都是假的 —— 这条管线上已经为此浪费过一轮：一个 `weapon is not defined` 让十几次截图全是黑屏，而当时正在"调"气盾球的大小。

同理，`#debug` 面板在骑乘 / 墙跑这类接管位移的分支下不刷新，读它会得到陈旧坐标。要判断位移，直接读 `mecha-root` 的 `position`。
