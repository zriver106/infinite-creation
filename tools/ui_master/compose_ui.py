# -*- coding: utf-8 -*-
"""屏幕字 UI 母版本机合成（总导 12-06：must_see_kind=screen 的段，系统自己合成 UI 母版，不等出图）。

用法：python compose_ui.py <kind: phone|panel> <out.png> <line1> [line2 ...]
- 画面一律 16:9 横版 1920x1080（插入镜直接铺满全屏）。
- phone：深色虚化背景 + 竖屏手机（黑边框、白底屏幕、顶部状态栏），屏幕里大字一行一个元素。
- panel：照项目「系统·光幕A版」的版式——深青色底、发光圆角框、四角装饰，白色粗体字，第一行最大。
只用本机字体（微软雅黑粗体 / 黑体），不联网。
"""
import sys, os
from PIL import Image, ImageDraw, ImageFilter, ImageFont

W, H = 1920, 1080
FONT_CANDIDATES = [r'C:\Windows\Fonts\msyhbd.ttc', r'C:\Windows\Fonts\msyh.ttc', r'C:\Windows\Fonts\simhei.ttf', r'C:\Windows\Fonts\NotoSansSC-VF.ttf']


def font(size):
    for f in FONT_CANDIDATES:
        if os.path.exists(f):
            try:
                return ImageFont.truetype(f, size)
            except Exception:
                continue
    return ImageFont.load_default()


def text_w(draw, s, f):
    b = draw.textbbox((0, 0), s, font=f)
    return b[2] - b[0], b[3] - b[1]


def fit_size(draw, lines, max_w, start, min_size=36):
    size = start
    while size > min_size:
        f = font(size)
        if all(text_w(draw, ln, f)[0] <= max_w for ln in lines):
            return size
        size -= 4
    return min_size


def wrap(draw, s, f, max_w):
    out, cur = [], ''
    for ch in s:
        if text_w(draw, cur + ch, f)[0] > max_w and cur:
            out.append(cur); cur = ch
        else:
            cur += ch
    if cur:
        out.append(cur)
    return out


def phone(lines, out):
    bg = Image.new('RGB', (W, H), (38, 34, 30))
    d = ImageDraw.Draw(bg)
    # 背景：暖色虚化（像办公室桌面），不出现文字
    for i in range(12):
        x = (i * 173) % W; y = (i * 97) % H
        d.ellipse([x - 160, y - 160, x + 160, y + 160], fill=(70 + i * 5, 58 + i * 3, 46))
    bg = bg.filter(ImageFilter.GaussianBlur(60))
    d = ImageDraw.Draw(bg)
    pw, ph = 560, 1000
    x0, y0 = (W - pw) // 2, (H - ph) // 2 + 20
    d.rounded_rectangle([x0, y0, x0 + pw, y0 + ph], radius=70, fill=(18, 18, 20))
    sx0, sy0, sx1, sy1 = x0 + 22, y0 + 22, x0 + pw - 22, y0 + ph - 22
    d.rounded_rectangle([sx0, sy0, sx1, sy1], radius=52, fill=(250, 250, 250))
    # 状态栏（时间在左上，信号电量在右上）
    sf = font(28)
    d.text((sx0 + 40, sy0 + 24), lines[0] if lines and len(lines[0]) <= 5 and ':' in lines[0] else '', font=sf, fill=(30, 30, 30))
    d.rounded_rectangle([sx1 - 90, sy0 + 32, sx1 - 40, sy0 + 52], radius=5, outline=(30, 30, 30), width=3)
    # 正文：大字一行一个元素，居中
    max_w = (sx1 - sx0) - 80
    size = fit_size(d, lines, max_w, 96)
    f = font(size)
    rows = []
    for ln in lines:
        rows += wrap(d, ln, f, max_w)
    lh = int(size * 1.35)
    ty = sy0 + (sy1 - sy0 - lh * len(rows)) // 2
    for r in rows:
        tw, _ = text_w(d, r, f)
        d.text((sx0 + (sx1 - sx0 - tw) // 2, ty), r, font=f, fill=(20, 20, 20))
        ty += lh
    bg.save(out)


def panel(lines, out):
    bg = Image.new('RGB', (W, H), (10, 24, 30))
    glow = Image.new('RGB', (W, H), (0, 0, 0))
    g = ImageDraw.Draw(glow)
    bx0, by0, bx1, by1 = 360, 150, W - 360, H - 150
    g.rounded_rectangle([bx0, by0, bx1, by1], radius=40, outline=(80, 230, 230), width=18)
    glow = glow.filter(ImageFilter.GaussianBlur(22))
    bg = Image.blend(bg, glow, 0.55)
    d = ImageDraw.Draw(bg)
    d.rounded_rectangle([bx0, by0, bx1, by1], radius=40, fill=(20, 52, 60), outline=(150, 250, 250), width=4)
    for (cx, cy, sx, sy) in [(bx0 + 30, by0 + 30, 1, 1), (bx1 - 30, by0 + 30, -1, 1), (bx0 + 30, by1 - 30, 1, -1), (bx1 - 30, by1 - 30, -1, -1)]:
        d.line([cx, cy, cx + sx * 90, cy], fill=(150, 250, 250), width=4)
        d.line([cx, cy, cx, cy + sy * 60], fill=(150, 250, 250), width=4)
    max_w = (bx1 - bx0) - 160
    first = font(fit_size(d, lines[:1], max_w, 120))
    rest_size = fit_size(d, lines[1:] or [''], max_w, 64)
    rest = font(rest_size)
    rows = [(ln, first) for ln in wrap(d, lines[0], first, max_w)] if lines else []
    for ln in lines[1:]:
        rows += [(r, rest) for r in wrap(d, ln, rest, max_w)]
    heights = [int((f.size if hasattr(f, 'size') else 60) * 1.45) for _, f in rows]
    ty = by0 + (by1 - by0 - sum(heights)) // 2
    for (r, f), h in zip(rows, heights):
        tw, _ = text_w(d, r, f)
        d.text(((W - tw) // 2, ty), r, font=f, fill=(245, 255, 255))
        ty += h
    bg.save(out)


if __name__ == '__main__':
    kind, out = sys.argv[1], sys.argv[2]
    lines = [x for x in sys.argv[3:] if x.strip()]
    if not lines:
        sys.exit('没有要写的字')
    os.makedirs(os.path.dirname(os.path.abspath(out)), exist_ok=True)
    (panel if kind == 'panel' else phone)(lines, out)
    print(out)
