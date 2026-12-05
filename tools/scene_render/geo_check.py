# 锚点几何校验（12-05 投影法 B 版）：照片级空房间图 vs 空壳白模的线稿，看墙角线、门窗框有没有跑位。
# 站位 L01 试点：seed7 把整排窗画宽了，肉眼要对照才看得出；这里自动拦。
# 做法：空壳线稿（白线黑底，Freestyle）是「应该有的线」；锚点图做 Canny 边缘，放宽 tol 像素后，算线稿里有多少比例被锚点边缘覆盖（召回），
#       再按竖直线（墙角、窗框立柱，最能反映「画宽了、挪位了」）单算一次。两项都过才算过。
# 用法：python geo_check.py 锚点.png 线稿.png [tol_px] → 一行 JSON { ok, recall, vrecall, tol }
import json, sys
import numpy as np
import cv2


def imread(p, flags=cv2.IMREAD_COLOR):
    return cv2.imdecode(np.fromfile(p, np.uint8), flags)


def check(anchor, lines, tol=None, min_recall=0.55, min_vrecall=0.5):
    a = imread(anchor); l = imread(lines, cv2.IMREAD_GRAYSCALE)
    H, W = 720, 1280
    a = cv2.resize(a, (W, H), interpolation=cv2.INTER_AREA); l = cv2.resize(l, (W, H), interpolation=cv2.INTER_AREA)
    tol = int(tol or round(W * 0.012))
    g = cv2.GaussianBlur(cv2.cvtColor(a, cv2.COLOR_BGR2GRAY), (0, 0), 1.2)
    e = cv2.Canny(g, 40, 110) > 0
    near = cv2.dilate(e.astype(np.uint8), cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * tol + 1, 2 * tol + 1))) > 0
    want = l > 100
    if want.sum() < 200: return {'ok': True, 'recall': 1.0, 'vrecall': 1.0, 'tol': tol, 'note': '线稿太少，跳过'}
    recall = float((want & near).sum() / want.sum())
    # 竖直线：线稿做竖向开运算，只留长竖线（墙角、窗框立柱、门框）
    v = cv2.morphologyEx(want.astype(np.uint8), cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_RECT, (1, 25))) > 0
    ev = cv2.Sobel(g, cv2.CV_32F, 1, 0, ksize=3); ev = np.abs(ev) > 40
    nearv = cv2.dilate(ev.astype(np.uint8), cv2.getStructuringElement(cv2.MORPH_RECT, (2 * tol + 1, 3))) > 0
    vrecall = float((v & nearv).sum() / max(1, v.sum())) if v.sum() > 100 else 1.0
    return {'ok': bool(recall >= min_recall and vrecall >= min_vrecall), 'recall': round(recall, 3), 'vrecall': round(vrecall, 3), 'tol': tol}


if __name__ == '__main__':
    tol = int(sys.argv[3]) if len(sys.argv) > 3 else None
    print(json.dumps(check(sys.argv[1], sys.argv[2], tol), ensure_ascii=False))
