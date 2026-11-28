# 平面图标门窗（总导 11-28：大堂平面图看不出门窗，牡丹厅看不出西窗）：按母本 openings 在正交平面图上画——窗：蓝色粗线；门：棕色粗线；旁边小字写名字（不写编号、尺寸）。
# 平面图来自 run_whitebox.py 的「平面图」正交机位：中心 = 房间中心，ortho_scale = max(宽, 深×16/9)×1.08，横向铺满 1280 像素，上北下南。
# 用法：python plan_marks.py 母本.json 平面图.png 输出.png
import json, re, sys
from PIL import Image, ImageDraw, ImageFont

mp, src, out = sys.argv[1:4]
M = json.load(open(mp, encoding='utf-8-sig')); R = M['room']
im = Image.open(src).convert('RGB'); W, H = im.size
w, d = R['x1'] - R['x0'], R['y1'] - R['y0']
scale = max(w, d * 16 / 9) * 1.08
cx, cy = (R['x0'] + R['x1']) / 2, (R['y0'] + R['y1']) / 2
px = lambda x, y: (W / 2 + (x - cx) / scale * W, H / 2 - (y - cy) / scale * W)
dr = ImageDraw.Draw(im)
try: f = ImageFont.truetype('C:/Windows/Fonts/msyh.ttc', 15)
except Exception: f = ImageFont.load_default()
clean = lambda n: re.sub(r'[（(][^）)]*[）)]|\d+(\.\d+)?', '', str(n or '')).strip()
for o in M.get('openings', []):
    side = o.get('side'); a, b = float(o.get('from', 0)), float(o.get('to', 0))
    win = o.get('kind') == 'window' or '窗' in str(o.get('name', '')) or '幕墙' in str(o.get('name', ''))
    if side in ('north', 'south'):
        y = R['y1'] if side == 'north' else R['y0']; p0, p1 = px(a, y), px(b, y)
    elif side in ('east', 'west'):
        x = R['x1'] if side == 'east' else R['x0']; p0, p1 = px(x, a), px(x, b)
    else:
        continue
    col = (40, 110, 220) if win else (150, 90, 40)
    dr.line([p0, p1], fill=col, width=7)
    mx, my = (p0[0] + p1[0]) / 2, (p0[1] + p1[1]) / 2
    off = {'north': (0, -14), 'south': (0, 14), 'east': (12, 0), 'west': (-12, 0)}[side]
    anchor = {'north': 'mb', 'south': 'mt', 'east': 'lm', 'west': 'rm'}[side]
    dr.text((mx + off[0], my + off[1]), clean(o.get('name')) or ('窗' if win else '门'), fill=col, font=f, anchor=anchor)
# 沿墙的通高玻璃幕墙（母本记成固定物、不在 openings 里）：同样画成蓝线
for it in M.get('items', []):
    b = it.get('box')
    if not ('幕墙' in str(it.get('name', '')) and b and len(b) >= 6): continue
    x0, x1, y0, y1 = min(b[0], b[3]), max(b[0], b[3]), min(b[1], b[4]), max(b[1], b[4])
    if y1 - y0 < 1.0: p0, p1 = px(x0, (y0 + y1) / 2), px(x1, (y0 + y1) / 2)
    elif x1 - x0 < 1.0: p0, p1 = px((x0 + x1) / 2, y0), px((x0 + x1) / 2, y1)
    else: continue
    dr.line([p0, p1], fill=(40, 110, 220), width=5)
im.save(out)
print('ok', out)
