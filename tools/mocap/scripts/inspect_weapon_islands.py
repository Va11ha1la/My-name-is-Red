"""
查武器 GLB 的连通域（松散拓扑岛）分布，决定「拆片」该用哪种方式。

── 为什么先查 ──
split_mecha.py 之所以能按连通域拆，是因为那具机甲**本来就是几千个互不相连的
硬表面岛**，而且有骨骼权重可以把岛归类。图生 3D 出来的武器两个前提都不一定成立：
可能是一整块封闭网格（连通域 = 1，没得拆），也可能碎成几千片（拆了没语义）。

所以先数一遍，再决定：
    连通域少而大  → 按主轴切片（几何切割）
    连通域多而杂  → 按空间聚类归并成若干部件
    刚好几块      → 直接一域一件

用法: blender --background --python inspect_weapon_islands.py -- <glb1> <glb2> ...
"""

import bpy
import bmesh
import json
import sys
from collections import defaultdict
from mathutils import Vector

paths = sys.argv[sys.argv.index("--") + 1:]
report = []

for path in paths:
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=path)
    scene = bpy.context.scene
    meshes = [o for o in scene.objects if o.type == "MESH"]
    entry = {"file": path.replace("\\", "/").split("/")[-1], "objects": len(meshes), "islands": []}

    for obj in meshes:
        bm = bmesh.new()
        bm.from_mesh(obj.data)
        bm.verts.ensure_lookup_table()

        # 并查集找松散岛
        parent = list(range(len(bm.verts)))

        def find(i):
            while parent[i] != i:
                parent[i] = parent[parent[i]]
                i = parent[i]
            return i

        for edge in bm.edges:
            a, b = find(edge.verts[0].index), find(edge.verts[1].index)
            if a != b:
                parent[b] = a

        groups = defaultdict(list)
        for v in bm.verts:
            groups[find(v.index)].append(v.co.copy())

        islands = []
        for root, coords in groups.items():
            lo = Vector((min(c.x for c in coords), min(c.y for c in coords), min(c.z for c in coords)))
            hi = Vector((max(c.x for c in coords), max(c.y for c in coords), max(c.z for c in coords)))
            size = hi - lo
            islands.append({
                "verts": len(coords),
                "size": [round(size.x, 4), round(size.y, 4), round(size.z, 4)],
                "center": [round((lo.x + hi.x) / 2, 4), round((lo.y + hi.y) / 2, 4), round((lo.z + hi.z) / 2, 4)],
            })
        islands.sort(key=lambda i: -i["verts"])
        bm.free()

        entry["islands"].append({
            "object": obj.name,
            "total_verts": len(obj.data.vertices),
            "total_tris": sum(len(p.vertices) - 2 for p in obj.data.polygons),
            "island_count": len(islands),
            "top": islands[:8],
        })

    report.append(entry)
    top = entry["islands"][0]
    print(f"[islands] {entry['file']}: {top['island_count']} 个连通域 · {top['total_verts']} 顶点 · {top['total_tris']} 三角")
    for isl in top["top"][:6]:
        print(f"    {isl['verts']:>7} 顶点  尺寸 {isl['size']}  中心 {isl['center']}")

print("WEAPON_ISLANDS_BEGIN")
print(json.dumps(report, ensure_ascii=False, indent=2)[:4000])
print("WEAPON_ISLANDS_END")
