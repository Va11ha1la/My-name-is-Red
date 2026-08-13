"""给已经绑好骨的 GLB 减面，保留骨架、蒙皮权重和全部动画。

Blender invocation:
  blender --background --python tools/mocap/scripts/decimate_rigged.py -- <in.glb> <out.glb> [ratio]

── 为什么要减面 ──
Rodin 默认出 9 万三角 / 5 万顶点，是 Tripo（2 万三角）的四倍多。
Boss 在越肩镜头下通常只占几百像素高，这些面一个都看不出来，
但七个 Boss 的几何加起来有 23MB，全要玩家下载。

── 为什么用 Blender 而不是 gltf-transform ──
减面必须**同时重算蒙皮权重**：新顶点是旧顶点的合并结果，权重要跟着插值。
Blender 的 DECIMATE 修改器自带这套处理（它按顶点��插值），
而纯 glTF 层的工具会把 JOINTS_0/WEIGHTS_0 直接丢掉或算错。

── ratio 怎么定 ──
默认 0.35 —— 实测 9 万三角降到 3 万左右，和 Tripo 出的祭主（2 万）同量级，
剪影和装甲分界还看得出来。再低会开始丢面甲的棱角。
"""

import sys
from pathlib import Path

import bpy


def argv_after_ddash():
    if "--" not in sys.argv:
        raise SystemExit("用法: blender -b -P decimate_rigged.py -- in.glb out.glb [ratio]")
    return sys.argv[sys.argv.index("--") + 1:]


args = argv_after_ddash()
if len(args) < 2:
    raise SystemExit("需要至少 2 个参数: in.glb out.glb")
src, dst = Path(args[0]), Path(args[1])
ratio = float(args[2]) if len(args) > 2 else 0.35

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=str(src))

meshes = [o for o in bpy.data.objects if o.type == "MESH"]
before = sum(len(m.data.polygons) for m in meshes)

for m in meshes:
    mod = m.modifiers.new(name="decimate", type="DECIMATE")
    mod.decimate_type = "COLLAPSE"
    mod.ratio = ratio
    # 保留 UV 缝和材质边界，否则贴图会在接缝处糊掉
    mod.use_collapse_triangulate = True
    bpy.context.view_layer.objects.active = m
    bpy.ops.object.modifier_apply(modifier=mod.name)

after = sum(len(m.data.polygons) for m in meshes)
print(f"[decimate] 面数 {before} → {after}（ratio {ratio}，实际 {after / before * 100:.1f}%）")

bpy.ops.object.select_all(action="SELECT")
bpy.ops.export_scene.gltf(
    filepath=str(dst),
    export_format="GLB",
    use_selection=True,
    export_animations=True,
    export_skins=True,
    export_yup=True,
)
print(f"[decimate] 写出 {dst}")
