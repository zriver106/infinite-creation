# 首尾帧控制（手册 13 号 / 临时规则「首尾帧控制审图」，总导 11-28）：按一镜的首尾机位，从场景母本渲染透视灰模 + 真深度 + 线稿。
# 空间模式把灰模作为语义布局；深度/线稿仅供检查或旧结构控制模式。人形占位随身体 yaw 连续旋转，仅表达粗朝向，
# 仅显式orientation可分别旋转上身/头鼻；gaze为语义，不画眼球或证明眼神。
# 未声明头向仍为中性随体占位；可选背景前伸小臂不是剧情动作，不验证关节膝足自然性。
#
# 用法：python rig_render.py 母本.json 机位.json 输出目录
# 机位.json（朝向一律用母本的罗盘角：0=北、90=东；坐标：米，X 东、Y 北、Z 上）：
#   { "first": {"pos":[x,y], "eye":1.4, "yaw":160, "pitch":-6, "lens_mm":28},
#     "last":  {...},                       # 可省（只出首帧）
#     "W":1280, "H":720,
#     "people": [{"x":..,"y":..,"yaw":0,"pose":"sit|stand","role":"lead|bg|<人物名>","col":[r,g,b],"arms":true,"only":"first|last"}]
#               # 省略 = 母本座位全部坐满（L01 类 workstations 或 seats 表）；only 表示只在首帧或只在尾帧出现
#   }
# 输出：<输出目录>/<first|last>/{灰模,深度,线稿}.png，以及 meta.json（每个占位在画面里的位置，审图核人数用）。
import json, math, os, sys
import numpy as np
from PIL import Image
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import scene_master as SM
import scene_struct as SS
from scene_struct import box

SHIRT = (205, 203, 198); SKIN = (225, 190, 160); HAIR = (30, 30, 30); PANTS = (35, 40, 70)


def math_deg(compass):
    """罗盘角（0=北、90=东）→ 渲染器角（东=0、北=90）。"""
    return 90.0 - float(compass)


def person_box(x, y, compass, x0, y0, z0, x1, y1, z1, colors):
    """Person-local box: +X anatomical right, +Y forward, Z world height.

    Rotate once about the unchanged floor/seat anchor. Keep furniture's shared
    axis-aligned box untouched; face colors rotate with their geometry too.
    """
    a = math.radians(float(compass)); c, s = math.cos(a), math.sin(a)
    return [([(x + c * px + s * py, y - s * px + c * py, pz)
              for px, py, pz in vertices], color)
            for vertices, color in box(x0, y0, z0, x1, y1, z1, colors)]


def orientation_yaws(compass, orientation=None):
    o = orientation or {}
    return o.get('torso_yaw', compass), o.get('head_yaw', o.get('torso_yaw', compass))


def seated(x, y, compass, col, arms=True, posed_sides=(), orientation=None):
    def part(*args): return person_box(x, y, compass, *args)
    torso_yaw, head_yaw = orientation_yaws(compass, orientation)
    def torso(*args): return person_box(x, y, torso_yaw, *args)
    def head(*args): return person_box(x, y, head_yaw, *args)
    f = part(-0.2, -0.2, 0.45, 0.2, 0.2, 0.62, {'side': (60, 60, 70)})
    f += torso(-0.21, -0.18, 0.62, 0.21, 0.08, 1.12, {'side': col})
    f += head(-0.1, -0.11, 1.14, 0.1, 0.11, 1.38, {'side': SKIN, 's': HAIR, 'top': HAIR})
    # 朝向线索：方块头前后对称，深度/线稿看不出脸朝哪，所以要鼻子和前伸小臂
    f += head(-0.025, 0.105, 1.2, 0.025, 0.155, 1.27, {'side': SKIN})
    if arms:   # 主角不加：躯干框＋小臂在线稿里像一台显示器
        for sgn in (-1, 1):
            sx = -0.17 * sgn
            if ('left' if sx < 0 else 'right') in posed_sides: continue
            f += torso(sx - 0.05, -0.10, 0.74, sx + 0.05, 0.42, 0.84, {'side': col})
    return f


def standing(x, y, compass, col, posed_sides=(), orientation=None):
    def part(*args): return person_box(x, y, compass, *args)
    torso_yaw, head_yaw = orientation_yaws(compass, orientation)
    def torso(*args): return person_box(x, y, torso_yaw, *args)
    def head(*args): return person_box(x, y, head_yaw, *args)
    f = []
    for sgn in (-1, 1):
        lx = -0.1 * sgn
        f += part(lx - 0.08, -0.08, 0, lx + 0.08, 0.08, 0.92, {'side': PANTS})
    f += torso(-0.22, -0.14, 0.92, 0.22, 0.14, 1.5, {'side': col})
    for sgn in (-1, 1):
        ax = -0.27 * sgn
        if ('left' if ax < 0 else 'right') in posed_sides: continue
        f += torso(ax - 0.05, -0.05, 0.85, ax + 0.05, 0.05, 1.45, {'side': col})
    f += head(-0.1, -0.11, 1.52, 0.1, 0.11, 1.76, {'side': SKIN, 's': HAIR, 'top': HAIR})
    f += head(-0.025, 0.105, 1.6, 0.025, 0.155, 1.67, {'side': SKIN})
    return f


def default_people(M):
    """母本座位全部坐满。L01 类（workstations.rows/cols，seating_rule 朝北）或 seats 表（at + yaw，罗盘角）。"""
    out = []
    ws = M.get('workstations')
    if ws and ws.get('rows') and ws.get('cols'):
        yaw = float(ws.get('yaw', 0) or 0)
        for r in ws['rows']:
            for c in ws['cols']:
                out.append({'x': c['x'], 'y': r.get('chair_y', r['y'] - 0.8), 'yaw': yaw, 'pose': 'sit', 'role': 'bg'})
    for s in M.get('seats') or []:
        at = s.get('at')
        if isinstance(at, (list, tuple)) and len(at) >= 2:
            out.append({'x': float(at[0]), 'y': float(at[1]), 'yaw': float(s.get('yaw') or 0), 'pose': 'sit', 'role': 'bg', 'seat': s.get('id'), 'table': s.get('table')})
    return out


def people_for_frame(M, R, which):
    """Filter endpoints before resolving overlaps. Named conflicts remain visible for review."""
    active = [p for p in (R.get('people') or []) if p.get('only') in (None, '', which)]
    named = [p for p in active if (p.get('role') or 'bg') != 'bg']
    bg = [p for p in active if (p.get('role') or 'bg') == 'bg']
    if R.get('bg_from_master', True): bg += default_people(M)

    def same_seat(a, b):
        return bool(a.get('seat') and a.get('seat') == b.get('seat'))

    kept = []
    for p in bg:
        # A standing actor at their chair must not overlap a seated background proxy.
        if any(same_seat(p, q) or math.hypot(p['x'] - q['x'], p['y'] - q['y']) <= 0.45 for q in named): continue
        if any(same_seat(p, q) or math.hypot(p['x'] - q['x'], p['y'] - q['y']) <= 0.01 for q in kept): continue
        kept.append(p)
    return kept + named


def ref_colors(ref):
    """从人物定妆图取上衣 / 裤子颜色（图中间竖条的上段、下段取中位色）：灰模占位按人上色，
    出图时底图里就是「这个位置穿这身」，避免两个人物参考对调服装（试点第 3、4、18 镜）。"""
    try:
        im = Image.open(ref).convert('RGB'); W, H = im.size
        a = np.asarray(im.crop((int(W * 0.42), int(H * 0.32), int(W * 0.58), int(H * 0.52)))).reshape(-1, 3)
        b = np.asarray(im.crop((int(W * 0.44), int(H * 0.60), int(W * 0.56), int(H * 0.78)))).reshape(-1, 3)
        top = tuple(int(v) for v in np.median(a, axis=0)); bottom = tuple(int(v) for v in np.median(b, axis=0))
        return top, bottom
    except Exception:
        return None, None


def limb_segment(a, b, radius, color):
    """Coarse oriented cuboid; no fingers or camera-dependent hand swap."""
    a = np.asarray(a, float); b = np.asarray(b, float); axis = b - a
    axis /= np.linalg.norm(axis)
    cross = np.array([0., 0., 1.]) if abs(axis[2]) < .9 else np.array([1., 0., 0.])
    u = np.cross(axis, cross); u = u / np.linalg.norm(u) * radius
    v = np.cross(axis, u)
    vertices = [tuple(p + su * u + sv * v) for p in (a, b) for su, sv in ((-1,-1), (1,-1), (1,1), (-1,1))]
    return [([vertices[i] for i in face], color) for face in ((0,1,2,3), (4,7,6,5), (0,4,5,1), (1,5,6,2), (2,6,7,3), (3,7,4,0))]


def person_faces(p, contacts=()):
    col = tuple(p.get('col') or SHIRT)
    pants = None
    if p.get('ref') and not p.get('col'):
        top, bottom = ref_colors(p['ref'])
        if top: col = top
        pants = bottom
    if p.get('pose') == 'stand':
        global PANTS
        keep = PANTS
        if pants: PANTS = pants
        try: faces = standing(p['x'], p['y'], p.get('yaw', 0), col, [a['side'] for a in contacts], p.get('orientation'))
        finally: PANTS = keep
    else:
        faces = seated(p['x'], p['y'], p.get('yaw', 0), col, arms=p.get('arms', (p.get('role') or 'bg') == 'bg'), posed_sides=[a['side'] for a in contacts], orientation=p.get('orientation'))
    for a in contacts:
        j = a['world']
        faces += limb_segment(j['shoulder'], j['elbow'], .045, col)
        faces += limb_segment(j['elbow'], j['wrist'], .035, col)
        # Small palm proxy at the declared surface, never a finger/skin model.
        w = np.asarray(j['wrist']); d = w - np.asarray(j['elbow']); d /= np.linalg.norm(d)
        faces += limb_segment(w - d * .035, w + d * .015, .025, SKIN)
    return faces


def render_one(M, cam_spec, people, W, H, out, contacts=(), orientations=()):
    os.makedirs(out, exist_ok=True)
    GL = {SM.C['glass'], SM.C['office_glass'], SM.C['acrylic'], SM.C['glass_counter']}
    sh, fc = SM.build(M, skip_wall=None, ceiling=True)
    for p in people: fc += person_faces(p, [a for a in contacts if a['role'] == p.get('role')])
    hfov = math.degrees(2 * math.atan(18.0 / float(cam_spec.get('lens_mm', 28))))
    pos = cam_spec['pos']
    cam = SS.Cam((pos[0], pos[1], cam_spec.get('eye', 1.45)), math_deg(cam_spec['yaw']), cam_spec.get('pitch', -6), W, H, hfov_deg=hfov, roll_deg=float(cam_spec.get('roll', 0) or 0))
    img = SS.raster(cam, sh, [x for x in fc if x[1] not in GL], transparent=[x for x in fc if x[1] in GL])
    zb = SS.LAST['zb']; ok = np.isfinite(zb); d = np.zeros(zb.shape, np.float32)
    if ok.any():
        lo, hi = np.percentile(zb[ok], 1), np.percentile(zb[ok], 99)
        d[ok] = 1.0 - np.clip((zb[ok] - lo) / max(1e-6, hi - lo), 0, 1)   # 近白远黑
    img.save(os.path.join(out, '灰模.png'))
    Image.fromarray((d * 255).astype(np.uint8)).convert('RGB').save(os.path.join(out, '深度.png'))
    Image.fromarray(np.where(SS.LAST['edge'], 255, 0).astype(np.uint8)).convert('RGB').save(os.path.join(out, '线稿.png'))
    # 每个占位头部中心投到画面：在不在画里、在左还是在右（审图核人数、核左右用）
    seen = []
    for p in people:
        z = 1.7 if p.get('pose') == 'stand' else 1.26
        c = cam.to_cam((p['x'], p['y'], z))
        if c[2] <= 0.05: continue
        u, v = cam.proj(c)
        if 0 <= u < W and 0 <= v < H:
            # 占位在画面里的外框（0–1）：剧中人物分步局部重画时当遮罩
            top = 1.8 if p.get('pose') == 'stand' else 1.42
            us, vs = [], []
            for dx in (-0.32, 0.32):
                for dy in (-0.32, 0.32):
                    for z in (0.0, top):
                        cc = cam.to_cam((p['x'] + dx, p['y'] + dy, z))
                        if cc[2] <= 0.05: continue
                        a, b = cam.proj(cc); us.append(a); vs.append(b)
            box = [max(0.0, min(us) / W), max(0.0, min(vs) / H), min(1.0, max(us) / W), min(1.0, max(vs) / H)] if us else None
            seen.append({'role': p.get('role', 'bg'), 'x': p['x'], 'y': p['y'], 'u': round(u / W, 3), 'v': round(v / H, 3), 'dist': round(c[2], 2),
                         'box': [round(t, 3) for t in box] if box else None})
    arm_evidence = []
    for a in contacts:
        projected = {}
        for name, world in a['world'].items():
            c = cam.to_cam(world)
            uv = cam.proj(c) if c[2] > .05 else None
            inside = bool(uv is not None and 0 <= uv[0] < W and 0 <= uv[1] < H)
            visible = inside and float(c[2]) <= float(zb[int(uv[1]), int(uv[0])]) + .08
            projected[name] = {'uv': [round(float(uv[0]) / W, 5), round(float(uv[1]) / H, 5)] if uv is not None else None,
                               'depth': round(float(c[2]), 5), 'in_frame': inside, 'proxy_depth_visible': bool(visible)}
        arm_evidence.append({**a, 'screen': projected})
    orientation_evidence = []
    for o in orientations:
        p = next(p for p in people if p.get('role') == o['role'])
        screen = {}
        for label, height in (('base', .5), ('torso', 1.15 if p.get('pose') == 'stand' else .9), ('head', 1.64 if p.get('pose') == 'stand' else 1.26)):
            a = math.radians(o[label + '_yaw'])
            origin = (p['x'], p['y'], height)
            tip = (p['x'] + .2 * math.sin(a), p['y'] + .2 * math.cos(a), height)
            points = [cam.to_cam(v) for v in (origin, tip)]
            screen[label] = {'world_origin': list(origin), 'world_tip': list(tip),
                             'uv': [[round(float(v)/n, 5) for v, n in zip(cam.proj(c), (W,H))] if c[2] > .05 else None for c in points]}
        orientation_evidence.append({**o, 'screen': screen})
    return {'size': [W, H], 'people_in_frame': seen, 'arm_contacts': arm_evidence, 'orientations': orientation_evidence}


def main(mp, rp, out):
    M = json.load(open(mp, encoding='utf-8-sig')); R = json.load(open(rp, encoding='utf-8-sig'))
    W, H = int(R.get('W', 1280)), int(R.get('H', 720))
    meta = {}
    for which in ('first', 'last'):
        spec = R.get(which)
        if not spec: continue
        ppl = people_for_frame(M, R, which)
        meta[which] = render_one(M, spec, ppl, W, H, os.path.join(out, which), R.get('resolved_arm_contacts', {}).get(which, []), R.get('resolved_orientations', {}).get(which, []))
    json.dump(meta, open(os.path.join(out, 'meta.json'), 'w', encoding='utf8'), ensure_ascii=False, indent=1)
    print(json.dumps({'ok': True, 'views': list(meta.keys()), 'people': {k: len(v['people_in_frame']) for k, v in meta.items()}}, ensure_ascii=False))


if __name__ == '__main__':
    main(*sys.argv[1:4])
