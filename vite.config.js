import { resolve } from "node:path";
import { defineConfig } from "vite";

/**
 * 多页入口：游戏本体 + 资产预览页。
 *
 * 加预览页是因为**没法在游戏里看资产**：图生 3D 出来的模型好不好，
 * 只有渲出来才知道，而游戏本体有加载顺序、玩法状态、当前还有一个
 * 未完成的敌人重构挡着。资产管线需要一个和玩法无关的独立观察窗口，
 * 这样"模型本身有问题"和"接线有问题"能分开定位。
 *
 * 之前一直没有 vite.config —— 默认单入口。加了这个文件之后
 * index.html 仍然是默认入口，行为不变。
 *
 * ── 跑酷关是**独立部署**的，走另一条构建 ──
 * 用户要求它能单独发到另一个网址、不和主游戏冲突。所以它不在下面的
 * input 里，而是 `npm run build:parkour` 单独产出到 `dist-parkour/`。
 * 混在同一次构建里的话，两边共享 assets/ 目录和 chunk 命名，
 * 单独部署时要么带上整个主游戏的产物，要么手工挑文件 —— 后者迟早漏。
 * 配置见下面的 parkourConfig。
 */
export default defineConfig(({ mode }) => {
  if (mode === "parkour") return parkourConfig();

  return {
    build: {
      rollupOptions: {
        input: {
          main: resolve(import.meta.dirname, "index.html"),
          weapon: resolve(import.meta.dirname, "weapon-preview.html"),
          /* 两个工作台。**各自一个端口跑**（见 package.json 的 lab:vfx / lab:motion）——
             在主游戏端口上开的话，别人改主游戏时 vite 热更新会把正在检查的
             页面刷掉，检查到一半就没了。构建入口仍然列在这里，
             这样它们跟着一起产出，可以直接扔到静态服务器上给别人看。 */
          vfxlab: resolve(import.meta.dirname, "vfx-lab.html"),
          motionlab: resolve(import.meta.dirname, "motion-lab.html"),
          /* 跑酷关也列在主构建里，这样 dist/parkour.html 能跟着主游戏一起
             上线（想要"一个站点两个页面"时用这个）。
             要**独立域名**时改用 build:parkour，见文件头。两种都留着，
             因为这两种部署方式的取舍不同，不该由构建脚本替人做决定。 */
          parkour: resolve(import.meta.dirname, "parkour.html"),
        },
      },
    },
  };
});

/**
 * 跑酷关的独立构建。
 *
 * 三处和主构建不同，每一处都是"能单独扔到一个网址上"的必要条件：
 *
 *   outDir     单独的 dist-parkour/，不和主游戏的产物混在一起
 *   base       "./" 相对路径 —— 这样它放在域名根目录、子目录、
 *              还是对象存储的任意前缀下都能跑。绝对路径的产物换个
 *              子目录就白屏，而"部署到哪个路径"往往不是写代码时能知道的
 *   input      只有 parkour.html 一个入口
 *
 * **模型仍然从 public/ 走。** 跑酷关用到 mecha.glb（6MB）和五个 props
 * （约 8MB），而 public/models 整个有 147MB —— 直接 copy 会把八个 Boss、
 * 摩托、武器库全带上。所以这里把 publicDir 关掉，由 scripts/pack-parkour.mjs
 * 只挑用到的那几个文件。见那个脚本的说明。
 */
function parkourConfig() {
  return {
    base: "./",
    publicDir: false,
    build: {
      outDir: "dist-parkour",
      emptyOutDir: true,
      rollupOptions: {
        input: { parkour: resolve(import.meta.dirname, "parkour.html") },
      },
    },
  };
}
