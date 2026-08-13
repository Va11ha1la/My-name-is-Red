"""量一个 GLB 在 Blender 里的网格宽轴和骨架宽轴，用来定位朝向不一致。

用法: blender -b -P tools/mocap/scripts/probe_axes.py -- model.glb
"""
import sys
import bpy
from mathutils import Vector

args = sys.argv[sys.argv.index("--") + 1:]
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=args[0])

meshes = [o for o in bpy.data.objects if o.type == "MESH"]
arms = [o for o in bpy.data.objects if o.type == "ARMATURE"]

lo = Vector((1e9, 1e9, 1e9)); hi = Vector((-1e9, -1e9, -1e9))
for m in meshes:
    for c in m.bound_box:
        p = m.matrix_world @ Vector(c)
        lo.x, lo.y, lo.z = min(lo.x, p.x), min(lo.y, p.y), min(lo.z, p.z)
        hi.x, hi.y, hi.z = max(hi.x, p.x), max(hi.y, p.y), max(hi.z, p.z)
s = hi - lo
print(f"[axes] 网格包围盒 X {s.x:.3f}  Y {s.y:.3f}  Z {s.z:.3f}")
print(f"[axes] 网格水平宽轴 = {'X' if s.x > s.y else 'Y'}")

for a in arms:
    bones = {b.name: b for b in a.data.bones}
    lt, rt = bones.get("L_Thigh"), bones.get("R_Thigh")
    ft, toe = bones.get("L_Foot"), bones.get("L_ToeBase")
    if lt and rt:
        d = (a.matrix_world @ rt.head_local) - (a.matrix_world @ lt.head_local)
        print(f"[axes] 骨架 L_Thigh→R_Thigh = ({d.x:.3f}, {d.y:.3f}, {d.z:.3f})  主轴 {'X' if abs(d.x)>abs(d.y) else 'Y'}")
    if ft and toe:
        d = (a.matrix_world @ toe.head_local) - (a.matrix_world @ ft.head_local)
        print(f"[axes] 骨架 L_Foot→L_ToeBase = ({d.x:.3f}, {d.y:.3f}, {d.z:.3f})  主轴 {'X' if abs(d.x)>abs(d.y) else 'Y'}")
