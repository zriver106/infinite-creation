# Blender 白模渲染（Andy 11-28：「使用 Blender Python 自动创建墙壁、门窗、家具方块……从不同摄像机位置渲染白模」）。
# 只建墙、门窗、家具方块，不追求材质和灯光；空间结构只以白模为准。
# 用法（无界面）：blender -b --factory-startup --python blender_whitebox.py -- 几何.json 机位.json 输出目录
#   几何.json：export_geometry.py 的输出。
#   机位.json：{ "pos":[x,y], "eye":1.5, "yaw":0（罗盘角，0=北、90=东）, "pitch":-5（向下为负）, "roll":0, "lens_mm":28,
#               "ortho": null | { "scale": 米, "view": "plan|front|left|right" }, "W":1280, "H":720 }
# 输出：白模.png（Workbench 白模，带描边和腔体阴影）、深度.png（近白远黑）、深度_米.png（16 位，Z/50 米，投影用）、线稿.png（黑底白线，Freestyle）。
import bpy, bmesh, json, math, os, sys
from mathutils import Matrix, Vector, Euler

argv = sys.argv[sys.argv.index('--') + 1:]
geo = json.load(open(argv[0], encoding='utf8'))
cam_spec = json.load(open(argv[1], encoding='utf8'))
out = argv[2]; os.makedirs(out, exist_ok=True)
W, H = int(cam_spec.get('W', 1280)), int(cam_spec.get('H', 720))

# —— 清场 ——
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene

# —— 建模：同色多边形合成一个网格，各一个材质（视口色 = 母本颜色；玻璃半透明）——
groups = {}
for p in geo['polys']:
    key = (tuple(p['c']), bool(p.get('glass')))
    groups.setdefault(key, []).append(p['v'])
all_pts = []
for (col, glass), polys in groups.items():
    me = bpy.data.meshes.new('m'); bm = bmesh.new()
    for poly in polys:
        vs = [bm.verts.new(Vector(v)) for v in poly]
        all_pts.extend(poly)
        try: bm.faces.new(vs)
        except ValueError: pass
    bm.to_mesh(me); bm.free()
    mat = bpy.data.materials.new('c%02x%02x%02x%s' % (col[0], col[1], col[2], 'g' if glass else ''))
    mat.diffuse_color = (col[0] / 255, col[1] / 255, col[2] / 255, 0.35 if glass else 1.0)
    me.materials.append(mat)
    ob = bpy.data.objects.new('o', me); scene.collection.objects.link(ob)
    ob['glass'] = glass

# —— 相机 ——
cam_data = bpy.data.cameras.new('cam'); cam = bpy.data.objects.new('cam', cam_data); scene.collection.objects.link(cam); scene.camera = cam
cam_data.sensor_fit = 'HORIZONTAL'; cam_data.sensor_width = 36.0
cam_data.clip_start = 0.05; cam_data.clip_end = 500.0
ortho = cam_spec.get('ortho')
if ortho:
    cam_data.type = 'ORTHO'; cam_data.ortho_scale = float(ortho['scale'])
else:
    cam_data.lens = float(cam_spec.get('lens_mm', 28))
pos = cam_spec['pos']; eye = float(cam_spec.get('eye', 1.5))
yaw = float(cam_spec.get('yaw', 0)); pitch = float(cam_spec.get('pitch', 0)); roll = float(cam_spec.get('roll', 0) or 0)
# Blender 相机默认看 -Z：绕 X 转 90°+pitch 变成看 +Y（北），再绕 Z 转 -yaw（罗盘角顺时针）；roll 绕镜头光轴
rot = Euler((math.radians(90 + pitch), 0.0, math.radians(-yaw)), 'XYZ').to_matrix() @ Matrix.Rotation(math.radians(-roll), 3, 'Z')
cam.matrix_world = Matrix.Translation(Vector((pos[0], pos[1], eye))) @ rot.to_4x4()

scene.render.resolution_x = W; scene.render.resolution_y = H; scene.render.resolution_percentage = 100
scene.render.image_settings.file_format = 'PNG'; scene.render.image_settings.color_mode = 'RGB'
try: scene.view_settings.view_transform = 'Standard'
except Exception: pass

def eng(*names):
    for n in names:
        try:
            scene.render.engine = n; return n
        except Exception: continue
    raise RuntimeError('没有可用的渲染引擎：' + ','.join(names))

# —— ① 白模：Workbench，材质色 + 腔体阴影 + 描边 ——
eng('BLENDER_WORKBENCH')
sh = scene.display.shading
sh.light = 'FLAT'; sh.color_type = 'MATERIAL'   # 平光：白模只看结构，不要灯光把天花板压黑
sh.show_cavity = True; sh.cavity_type = 'WORLD'; sh.show_object_outline = True; sh.object_outline_color = (0.15, 0.15, 0.15)
try: sh.show_backface_culling = False
except Exception: pass
scene.render.film_transparent = False
scene.world = bpy.data.worlds.new('w'); scene.world.color = (1, 1, 1)
scene.render.filepath = os.path.join(out, '白模.png'); bpy.ops.render.render(write_still=True)

# —— ①b 基础材质＋灯光（SM_LIT=1，站位 12-04：先上基础材质和灯光再送美术加工，让模型少发挥）：
#    EEVEE，每种母本颜色一个 Principled BSDF（玻璃半透），吊顶下按约 4 米一格放面光，环境光补暗部。输出 材质光照.png。
#    白模.png 不变（审图仍以它为结构基准）；材质光照.png 只作美术加工的输入图。
if os.environ.get('SM_LIT') == '1' and not cam_spec.get('ortho'):
    eng('BLENDER_EEVEE', 'BLENDER_EEVEE_NEXT')
    for m in list(bpy.data.materials):
        if not m.name.startswith('c'): continue
        r_, g_, b_, a_ = m.diffuse_color
        m.use_nodes = True; nt0 = m.node_tree; nt0.nodes.clear()
        bs = nt0.nodes.new('ShaderNodeBsdfPrincipled'); on = nt0.nodes.new('ShaderNodeOutputMaterial')
        lin = lambda c: c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4   # 母本颜色是 sRGB，BSDF 要线性值，不换会整体发白（酒红地毯成粉色）
        bs.inputs['Base Color'].default_value = (lin(r_), lin(g_), lin(b_), 1.0); bs.inputs['Roughness'].default_value = 0.55
        # 窗（母本窗色，12-05 起中性 206,208,210，导出时不算玻璃）在材质光照层里也按玻璃画
        if a_ < 1.0 or m.name.startswith(('caacde6', 'cced0d2')):
            # 玻璃画成深色带反光的玻璃（站位 12-04：原来透射 0.9，EEVEE 里几乎是白的，和白墙分不开，H3 把玻璃墙画成实墙、在实墙上加落地窗）
            bs.inputs['Base Color'].default_value = (0.05, 0.053, 0.056, 1.0)   # 中性深灰（12-05：原来偏深青，重画时被当成蓝墙）
            bs.inputs['Roughness'].default_value = 0.08
            try: bs.inputs['Specular IOR Level'].default_value = 0.8
            except Exception: pass
        nt0.links.new(bs.outputs['BSDF'], on.inputs['Surface'])
    R = geo.get('room') or {}
    if R and not geo.get('exterior'):
        x0, x1, y0, y1 = float(R.get('x0', 0)), float(R.get('x1', 10)), float(R.get('y0', 0)), float(R.get('y1', 10)); hh = float(R.get('h', 3)) - 0.05
        nx = max(1, round((x1 - x0) / 4)); ny = max(1, round((y1 - y0) / 4))
        for i in range(nx):
            for j in range(ny):
                ld = bpy.data.lights.new('ceil', 'AREA'); ld.size = 1.5; ld.energy = 220; ld.color = (1.0, 0.95, 0.86)
                lo = bpy.data.objects.new('ceil', ld); lo.location = (x0 + (i + 0.5) * (x1 - x0) / nx, y0 + (j + 0.5) * (y1 - y0) / ny, hh)
                scene.collection.objects.link(lo)
                # 吊顶补光（站位 12-04：灯只朝下照，吊顶在材质光照层里是黑色平板，美术加工照着画成黑顶）：同位置再放一盏朝上的弱面光
                ud = bpy.data.lights.new('ceil_up', 'AREA'); ud.size = 2.0; ud.energy = 60; ud.color = (1.0, 0.95, 0.86)
                uo = bpy.data.objects.new('ceil_up', ud); uo.location = (lo.location[0], lo.location[1], hh - 0.6); uo.rotation_euler = (math.pi, 0, 0)
                scene.collection.objects.link(uo)
    else:
        sd_ = bpy.data.lights.new('sun', 'SUN'); sd_.energy = 3.0; so = bpy.data.objects.new('sun', sd_); so.rotation_euler = (math.radians(50), 0, math.radians(30)); scene.collection.objects.link(so)
    scene.world.color = (0.55, 0.55, 0.57)
    try: scene.view_settings.view_transform = 'AgX'
    except Exception: pass
    scene.render.filepath = os.path.join(out, '材质光照.png'); bpy.ops.render.render(write_still=True)
    try: scene.view_settings.view_transform = 'Standard'
    except Exception: pass

# —— ② 深度：EEVEE + 覆盖材质（相机 Z 深度 → 近白远黑，按场景包围盒到相机的距离归一）——
cp = Vector((pos[0], pos[1], eye)); fwd = (rot @ Vector((0, 0, -1))).normalized()
ds = [max(0.0, (Vector(p) - cp).dot(fwd)) for p in all_pts[::3]] or [1.0, 10.0]
sd = sorted(ds); near = max(0.05, sd[int(len(sd) * 0.01)] if len(sd) > 100 else sd[0]); far = max(near + 0.5, sd[int(len(sd) * 0.99) - 1] if len(sd) > 10 else sd[-1])
dm = bpy.data.materials.new('depth'); dm.use_nodes = True; nt = dm.node_tree; nt.nodes.clear()
camd = nt.nodes.new('ShaderNodeCameraData'); mr = nt.nodes.new('ShaderNodeMapRange'); em = nt.nodes.new('ShaderNodeEmission'); outn = nt.nodes.new('ShaderNodeOutputMaterial')
mr.inputs['From Min'].default_value = near; mr.inputs['From Max'].default_value = far
mr.inputs['To Min'].default_value = 1.0; mr.inputs['To Max'].default_value = 0.0; mr.clamp = True
nt.links.new(camd.outputs['View Z Depth'], mr.inputs['Value']); nt.links.new(mr.outputs['Result'], em.inputs['Color']); nt.links.new(em.outputs['Emission'], outn.inputs['Surface'])
eng('BLENDER_EEVEE', 'BLENDER_EEVEE_NEXT')
scene.world.color = (0, 0, 0)
vl = scene.view_layers[0]; vl.material_override = dm
for o in scene.objects:   # 深度图里玻璃按实面算
    pass
scene.render.filepath = os.path.join(out, '深度.png'); bpy.ops.render.render(write_still=True)

# —— ②b 米制深度（投影壳用，12-05 场景图改投影法）：相机 Z 深度 / 50 米，16 位灰度、不做色彩变换；50 米以外当没有 ——
if not ortho:
    zm = bpy.data.materials.new('zmetric'); zm.use_nodes = True; zt = zm.node_tree; zt.nodes.clear()
    zc = zt.nodes.new('ShaderNodeCameraData'); zd = zt.nodes.new('ShaderNodeMath'); zd.operation = 'DIVIDE'; zd.inputs[1].default_value = 50.0
    ze = zt.nodes.new('ShaderNodeEmission'); zo = zt.nodes.new('ShaderNodeOutputMaterial')
    zt.links.new(zc.outputs['View Z Depth'], zd.inputs[0]); zt.links.new(zd.outputs[0], ze.inputs['Color']); zt.links.new(ze.outputs['Emission'], zo.inputs['Surface'])
    vl.material_override = zm; scene.world.color = (1, 1, 1)
    _vt = scene.view_settings.view_transform; _ff = scene.render.image_settings.file_format
    try: scene.view_settings.view_transform = 'Raw'
    except Exception: pass
    try: scene.display_settings.display_device = 'None'
    except Exception: pass
    scene.render.image_settings.color_mode = 'BW'; scene.render.image_settings.color_depth = '16'
    scene.render.filepath = os.path.join(out, '深度_米.png'); bpy.ops.render.render(write_still=True)
    scene.render.image_settings.color_depth = '8'; scene.render.image_settings.color_mode = 'RGB'
    try: scene.display_settings.display_device = 'sRGB'
    except Exception: pass
    try: scene.view_settings.view_transform = _vt
    except Exception: pass
    scene.world.color = (0, 0, 0)

# —— ③ 线稿：EEVEE 全黑覆盖材质 + Freestyle 白线 ——
bm_ = bpy.data.materials.new('black'); bm_.use_nodes = True; n2 = bm_.node_tree; n2.nodes.clear()
e2 = n2.nodes.new('ShaderNodeEmission'); e2.inputs['Color'].default_value = (0, 0, 0, 1); o2 = n2.nodes.new('ShaderNodeOutputMaterial'); n2.links.new(e2.outputs['Emission'], o2.inputs['Surface'])
vl.material_override = bm_
scene.render.use_freestyle = True
fs = vl.freestyle_settings; fs.crease_angle = math.radians(140)
ls = fs.linesets[0] if len(fs.linesets) else fs.linesets.new('lines')
ls.select_by_visibility = True; ls.visibility = 'VISIBLE'
ls.select_silhouette = True; ls.select_border = True; ls.select_crease = True
lstyle = ls.linestyle or bpy.data.linestyles.new('white')
ls.linestyle = lstyle; lstyle.color = (1, 1, 1); lstyle.thickness = 1.5
scene.render.filepath = os.path.join(out, '线稿.png'); bpy.ops.render.render(write_still=True)
print(json.dumps({'ok': True, 'out': out, 'near': round(near, 2), 'far': round(far, 2)}))
