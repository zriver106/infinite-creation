# 场景多视角统一调色（总导 11-28 定，多视角流程默认最后一步）：按参考图（通常是主视角）的墙面白平衡，给同一场景的其余几张校色。
# 只改颜色（每个通道乘一个增益），不动任何内容和几何。
# 墙面像素：画面上中部（纵向 12%–60%、横向 10%–90%）里亮、低饱和、又不是灯的像素，取中位色。
# 用法：python 场景多视角统一调色.py 参考图 输出目录 图1 图2 ...
#   输出文件名同原名；参考图本身也照样输出一份（增益为 1）。每张的增益记在 输出目录/调色记录.json。
import json, os, sys
import numpy as np
from PIL import Image


def wall_color(im):
    a = np.asarray(im.convert('RGB')).astype(np.float32)
    H, W, _ = a.shape
    r = a[int(H * 0.12):int(H * 0.60), int(W * 0.10):int(W * 0.90)].reshape(-1, 3)
    mx = r.max(axis=1); mn = r.min(axis=1)
    lum = r.mean(axis=1); sat = (mx - mn) / np.maximum(mx, 1)
    sel = r[(lum > 150) & (lum < 245) & (sat < 0.25)]
    if len(sel) < 500: sel = r[(lum > 120) & (lum < 250)]
    return np.median(sel, axis=0)


def main(ref, out, *imgs):
    os.makedirs(out, exist_ok=True)
    target = wall_color(Image.open(ref))
    log = {'reference': ref, 'target_wall_rgb': [round(float(v), 1) for v in target], 'images': {}}
    for p in (ref,) + imgs:
        im = Image.open(p).convert('RGB')
        src = wall_color(im)
        gain = target / np.maximum(src, 1)
        gain = np.clip(gain / gain.mean(), 0.8, 1.25)   # 只校色温（三通道增益归一，不改整体亮度），限在 ±25% 以内
        a = np.clip(np.asarray(im).astype(np.float32) * gain, 0, 255).astype(np.uint8)
        dst = os.path.join(out, os.path.basename(p))
        Image.fromarray(a).save(dst)
        log['images'][os.path.basename(p)] = {'wall_rgb_before': [round(float(v), 1) for v in src], 'gain': [round(float(v), 3) for v in gain]}
        print(os.path.basename(p), 'gain', [round(float(v), 3) for v in gain])
    json.dump(log, open(os.path.join(out, '调色记录.json'), 'w', encoding='utf8'), ensure_ascii=False, indent=1)


if __name__ == '__main__':
    main(*sys.argv[1:])
