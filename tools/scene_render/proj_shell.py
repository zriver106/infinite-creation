# 投影壳（12-05 场景图改投影法，总导定 d）：把已验收锚点图按白模几何投影到目标机位，
# 墙、地、顶这层「壳」直接取锚点像素（各机位同一份外观，按原理一致）；家具和锚点没拍到的地方留给模型重画。
# 用法：python proj_shell.py 任务.json
#   任务.json：{ "W":1280, "H":720, "room":{x0,y0,x1,y1,h}, "exterior":false,
#               "target": { "cam":{pos,eye,yaw,pitch,lens_mm}, "z":"深度_米.png", "white":"白模.png" },
#               "anchors": [ { "id":"A_1", "cam":{...}, "z":"…_z.png", "img":"…png" } ],
#               "out_init":"起图.png", "out_mask":"遮罩.png", "erode":5 }
# 输出（stdout 一行 JSON）：{ ok, shell_share, shell_covered, uncovered_shell, walls_uncovered:[...], kept }
#   起图：壳像素取投影；其余取白模去色（中性灰，玻璃这类深色材质不再把颜色带进重画，12-05 蓝墙）
#   遮罩：白 = 要重画（家具 + 锚点没拍到的地方），黑 = 保留投影
import json, math, sys
import numpy as np
import cv2

ZMAX = 50.0


def imread(p, flags=cv2.IMREAD_COLOR):
    a = np.fromfile(p, np.uint8)
    return cv2.imdecode(a, flags)


def imwrite(p, img):
    ok, buf = cv2.imencode('.png', img)
    if not ok: raise RuntimeError('写不出 ' + p)
    buf.tofile(p)


def R_of(c):
    a = math.radians(90 + float(c.get('pitch', 0) or 0)); g = math.radians(-float(c.get('yaw', 0) or 0)); r = math.radians(-float(c.get('roll', 0) or 0))
    Rx = np.array([[1, 0, 0], [0, math.cos(a), -math.sin(a)], [0, math.sin(a), math.cos(a)]])
    Rz = np.array([[math.cos(g), -math.sin(g), 0], [math.sin(g), math.cos(g), 0], [0, 0, 1]])
    Rr = np.array([[math.cos(r), -math.sin(r), 0], [math.sin(r), math.cos(r), 0], [0, 0, 1]])
    return Rz @ Rx @ Rr


def C_of(c): return np.array([float(c['pos'][0]), float(c['pos'][1]), float(c.get('eye', 1.5))])


def load_z(p, W, H):
    z = imread(p, cv2.IMREAD_UNCHANGED)
    if z is None: raise RuntimeError('深度图读不出：' + p)
    if z.ndim == 3: z = z[..., 0]
    z = cv2.resize(z, (W, H), interpolation=cv2.INTER_NEAREST).astype(np.float32) / 65535.0 * ZMAX
    z[z >= ZMAX - 0.05] = 1e4
    return z


def world_of(cam, z, W, H):
    f = float(cam.get('lens_mm', 28)) / 36.0 * W
    uu, vv = np.meshgrid(np.arange(W) + 0.5, np.arange(H) + 0.5)
    P = np.stack([(uu - W / 2) / f * z, -(vv - H / 2) / f * z, -z], -1).reshape(-1, 3)
    return (R_of(cam) @ P.T).T + C_of(cam), (z < 1e3).reshape(-1)


def project(Wp, cam, W, H):
    f = float(cam.get('lens_mm', 28)) / 36.0 * W
    Pc = (R_of(cam).T @ (Wp - C_of(cam)).T).T
    za = -Pc[:, 2]
    with np.errstate(divide='ignore', invalid='ignore'):
        u = Pc[:, 0] / za * f + W / 2; v = -Pc[:, 1] / za * f + H / 2
    return u, v, za


def shell_mask(Wp, room, e=0.06):
    x, y, z = Wp[:, 0], Wp[:, 1], Wp[:, 2]
    h = float(room.get('h', 3.0))
    return (np.abs(x - room['x0']) < e) | (np.abs(x - room['x1']) < e) | (np.abs(y - room['y0']) < e) | (np.abs(y - room['y1']) < e) | (z < e) | (np.abs(z - h) < e)


def which_walls(Wp, room, e=0.06):
    names = []
    x, y, z = Wp[:, 0], Wp[:, 1], Wp[:, 2]; h = float(room.get('h', 3.0))
    for name, m in (('西墙', np.abs(x - room['x0']) < e), ('东墙', np.abs(x - room['x1']) < e), ('南墙', np.abs(y - room['y0']) < e),
                    ('北墙', np.abs(y - room['y1']) < e), ('地面', z < e), ('吊顶', np.abs(z - h) < e)):
        if m.sum() > 0: names.append((name, int(m.sum())))
    return [n for n, _ in sorted(names, key=lambda t: -t[1])]


def run(job):
    W, H = int(job.get('W', 1280)), int(job.get('H', 720))
    t = job['target']; room = job.get('room') or {}
    zt = load_z(t['z'], W, H)
    Wp, valid = world_of(t['cam'], zt, W, H)
    white = imread(t['white']); white = cv2.resize(white, (W, H))
    gray = cv2.cvtColor(cv2.cvtColor(white, cv2.COLOR_BGR2GRAY), cv2.COLOR_GRAY2BGR)
    init = gray.copy()
    sm = (shell_mask(Wp, room) & valid) if (room and not job.get('exterior')) else np.zeros(H * W, bool)
    filled = np.zeros(H * W, bool); out = np.zeros((H * W, 3), np.float32)
    ct = t['cam']
    def score(a):
        ca = a['cam']; d = float(np.linalg.norm(C_of(ca) - C_of(ct))); dy = abs(((float(ca.get('yaw', 0)) - float(ct.get('yaw', 0))) + 180) % 360 - 180)
        return d + dy / 30.0
    for a in sorted(job.get('anchors') or [], key=score):
        za_img = load_z(a['z'], W, H); im = imread(a['img'])
        if im is None: continue
        im = cv2.resize(im, (W, H), interpolation=cv2.INTER_AREA).astype(np.float32)
        u, v, za = project(Wp, a['cam'], W, H)
        ok = sm & ~filled & (za > 0.05) & (u >= 0) & (u < W - 1) & (v >= 0) & (v < H - 1)
        ui = np.clip(u, 0, W - 1).astype(int); vi = np.clip(v, 0, H - 1).astype(int)
        ok &= np.abs(za_img[vi, ui] - za) < (0.02 * za + 0.04)
        idx = np.where(ok)[0]
        if not len(idx): continue
        uf = u[idx]; vf = v[idx]; x0 = np.floor(uf).astype(int); y0 = np.floor(vf).astype(int)
        ax = (uf - x0)[:, None]; ay = (vf - y0)[:, None]; x1 = np.minimum(x0 + 1, W - 1); y1 = np.minimum(y0 + 1, H - 1)
        out[idx] = im[y0, x0] * (1 - ax) * (1 - ay) + im[y0, x1] * ax * (1 - ay) + im[y1, x0] * (1 - ax) * ay + im[y1, x1] * ax * ay
        filled[idx] = True
    keep = filled.reshape(H, W)
    k = int(job.get('erode', 5))
    if k > 1: keep = cv2.erode(keep.astype(np.uint8), np.ones((k, k), np.uint8)).astype(bool)
    init[keep] = out.reshape(H, W, 3).astype(np.uint8)[keep]
    imwrite(job['out_init'], init)
    imwrite(job['out_mask'], (~keep).astype(np.uint8) * 255)
    shell = sm.reshape(H, W)
    unc = shell & ~filled.reshape(H, W)
    walls = which_walls(Wp[unc.reshape(-1)], room) if unc.any() and room else []
    return {'ok': True, 'shell_share': round(float(shell.mean()), 4), 'shell_covered': round(float((shell & filled.reshape(H, W)).sum() / max(1, shell.sum())), 4),
            'uncovered_shell': round(float(unc.mean()), 4), 'walls_uncovered': walls, 'kept': round(float(keep.mean()), 4)}


def paste(job):
    # 重画后把壳像素原样贴回（羽化约 3 像素），保证各机位的墙地顶一模一样：{ paste:{ gen, init, mask, out } }
    p = job['paste']; init = imread(p['init']); H, W = init.shape[:2]
    gen = cv2.resize(imread(p['gen']), (W, H), interpolation=cv2.INTER_AREA)
    m = cv2.resize(imread(p['mask'], cv2.IMREAD_GRAYSCALE), (W, H)).astype(np.float32) / 255.0
    # 只往壳那侧羽化：重画区里一律用重画结果（12-05 站位：双向羽化把白模的浅灰带进家具边缘，成了白色剪影描边）
    m = np.maximum(m, cv2.GaussianBlur(m, (0, 0), 3.0))[..., None]
    out = gen.astype(np.float32) * m + init.astype(np.float32) * (1 - m)
    imwrite(p['out'], np.clip(out, 0, 255).astype(np.uint8))
    return {'ok': True, 'pasted': True}


def whitecheck(job):
    # 重画区里的大块白斑（12-05 站位：L02 机位图家具后面整块发白，审图没拦住）：{ white:{ img, mask, out_mask, min_frac } }
    # 白＝三通道都很亮且几乎没颜色；只看重画区（壳是投影来的）；开运算去掉细碎高光，按连通块面积算
    p = job['white']; im = imread(p['img']); H, W = im.shape[:2]
    m = cv2.resize(imread(p['mask'], cv2.IMREAD_GRAYSCALE), (W, H)) > 127
    lo = im.min(axis=2).astype(np.int16); hi = im.max(axis=2).astype(np.int16)
    w = (lo >= int(p.get('level', 236))) & ((hi - lo) <= 18) & m
    w = cv2.morphologyEx(w.astype(np.uint8), cv2.MORPH_OPEN, np.ones((7, 7), np.uint8))
    n, lab, st, _ = cv2.connectedComponentsWithStats(w, 8)
    lap = cv2.Laplacian(cv2.cvtColor(im, cv2.COLOR_BGR2GRAY).astype(np.float32), cv2.CV_32F)
    min_px = float(p.get('min_frac', 0.006)) * W * H
    keep = np.zeros((H, W), np.uint8); blobs = []
    for i in range(1, n):
        x, y, bw, bh, area = [int(v) for v in st[i]]
        if y <= 2 and bh < 0.06 * H: continue   # 贴着顶边的扁条是吊顶灯带的光，不算
        if area < min_px: continue
        # 没画出东西的白斑：一半以上接近纯白、几乎没有纹理；白墙、灯板、磨砂玻璃都有纹理或不到纯白（L01 已验收图试过不误报）
        sel = lab[y:y + bh, x:x + bw] == i
        if float((lo[y:y + bh, x:x + bw][sel] >= 250).mean()) < float(p.get('pure_frac', 0.4)): continue
        if float(np.abs(lap[y:y + bh, x:x + bw][sel]).mean()) > float(p.get('max_tex', 1.6)): continue
        if True:
            keep[lab == i] = 255; blobs.append([int(st[i, 0]), int(st[i, 1]), int(st[i, 2]), int(st[i, 3])])
    if blobs and p.get('out_mask'):
        imwrite(p['out_mask'], cv2.dilate(keep, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (31, 31))))
    return {'ok': True, 'white_frac': round(float((keep > 0).mean()), 4), 'blobs': blobs}


def blank(job):
    # 家具区只给位置、不给形状（12-05 站位：H3 照着白模方块描就出 CG 积木感）：
    # { blank:{ init, mask, out_cond, out_mask, dilate, feather } }。遮罩膨胀一圈＋羽化当重画区；
    # 起图里这块用周围壳像素填平（inpaint）再糊开，H3 看不到方块轮廓，只知道这里要放家具
    p = job['blank']; init = imread(p['init']); H, W = init.shape[:2]
    m = cv2.resize(imread(p['mask'], cv2.IMREAD_GRAYSCALE), (W, H)) > 127
    d = int(p.get('dilate', 12)); f = float(p.get('feather', 10))
    md = cv2.dilate(m.astype(np.uint8), cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * d + 1, 2 * d + 1))) > 0
    small = cv2.resize(init, (W // 4, H // 4), interpolation=cv2.INTER_AREA)
    ms = cv2.resize(md.astype(np.uint8) * 255, (W // 4, H // 4), interpolation=cv2.INTER_NEAREST)
    fill = cv2.resize(cv2.inpaint(small, ms, 9, cv2.INPAINT_TELEA), (W, H), interpolation=cv2.INTER_CUBIC)
    fill = cv2.GaussianBlur(fill, (0, 0), 12)
    # 近处家具（离机位 near 米以内，12-05 站位：越过自己显示器拍的那台就是这一镜的内容）：保留粗形状——起图留白模灰块但糊掉边线，
    # 重画强度降到 near_level（DifferentialDiffusion 按像素降噪），保住远近和遮挡；远处照旧只给位置
    near = np.zeros((H, W), bool)
    if p.get('depth'):
        z = load_z(p['depth'], W, H)
        near = m & (z < float(p.get('near', 2.5)))
    keep = cv2.GaussianBlur(init, (0, 0), float(p.get('near_blur', 3)))
    nsoft = cv2.GaussianBlur(near.astype(np.float32), (0, 0), f)[..., None]
    fill = keep.astype(np.float32) * nsoft + fill.astype(np.float32) * (1 - nsoft)
    soft = cv2.GaussianBlur(md.astype(np.float32), (0, 0), f)[..., None]
    cond = fill * soft + init.astype(np.float32) * (1 - soft)
    # 两遍：out_mask 只含远处（满降噪只给位置），out_mask_near 只含近处（第二遍低降噪保形状）
    far = soft[..., 0] * (1 - nsoft[..., 0])
    imwrite(p['out_cond'], np.clip(cond, 0, 255).astype(np.uint8))
    imwrite(p['out_mask'], np.clip((far if near.any() else soft[..., 0]) * 255, 0, 255).astype(np.uint8))
    if p.get('out_mask_near'): imwrite(p['out_mask_near'], np.clip(nsoft[..., 0] * soft[..., 0] * 255, 0, 255).astype(np.uint8))
    return {'ok': True, 'blank': round(float(md.mean()), 4), 'near': round(float(near.mean()), 4)}


if __name__ == '__main__':
    job = json.load(open(sys.argv[1], encoding='utf-8-sig'))
    print(json.dumps(paste(job) if job.get('paste') else whitecheck(job) if job.get('white') else blank(job) if job.get('blank') else run(job), ensure_ascii=False))
