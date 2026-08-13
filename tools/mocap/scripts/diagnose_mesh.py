"""诊断网格几何，找出自动权重（骨骼热扩散）失败的原因。

Blender invocation:
  blender --background --python tools/mocap/scripts/diagnose_mesh.py -- <model.glb>

热扩散要在网格表面上解一个扩散方程，遇到下面这些会整体放弃（而且不报错，
只是让所有权重变成 0）：
  · 非流形边（一条边被 3 个以上面共用，或只被 1 个面用）
  · 松散顶点 / 松散边（不属于任何面）
  · 零面积面
  · 多个互不连通的壳（外壳把骨架包住时，内部壳解不出来）

实测 7 个 Boss 里 4 个热扩散覆盖率是 0.0%，所以必须知道到底卡在哪一条 ——
「换个绑定模式试试」是猜，量出来才是判据。
"""

import sys

import bpy
import bmesh


def argv_after_ddash():
    if "--" not in sys.argv:
        raise SystemExit("用法: blender -b -P diagnose_mesh.py -- model.glb")
    return sys.argv[sys.argv.index("--") + 1:]


args = argv_after_ddash()
path = args[0]

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=path)

meshes = [o for o in bpy.data.objects if o.type == "MESH"]
print(f"[diag] {path}")
print(f"[diag] 网格对象 {len(meshes)} 个")

for m in meshes:
    bm = bmesh.new()
    bm.from_mesh(m.data)
    bm.verts.ensure_lookup_table()
    bm.edges.ensure_lookup_table()
    bm.faces.ensure_lookup_table()

    nonmanifold = sum(1 for e in bm.edges if not e.is_manifold)
    wire = sum(1 for e in bm.edges if e.is_wire)
    loose_v = sum(1 for v in bm.verts if not v.link_edges)
    zero_area = sum(1 for f in bm.faces if f.calc_area() < 1e-12)

    # 连通壳数：并查集数一遍
    parent = list(range(len(bm.verts)))

    def find(x):
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    for e in bm.edges:
        a, b = find(e.verts[0].index), find(e.verts[1].index)
        if a != b:
            parent[a] = b
    shells = len({find(i) for i in range(len(bm.verts))})

    print(f"[diag] {m.name}: 顶点 {len(bm.verts)} 边 {len(bm.edges)} 面 {len(bm.faces)}")
    print(f"[diag]   非流形边 {nonmanifold}")
    print(f"[diag]   线框边(不属于任何面) {wire}")
    print(f"[diag]   松散顶点 {loose_v}")
    print(f"[diag]   零面积面 {zero_area}")
    print(f"[diag]   连通壳 {shells}")
    bm.free()
