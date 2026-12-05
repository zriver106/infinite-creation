# 白模站位图（总导 12-05 C 组试验，抖音「多人对话站位一致」做法）：按本镜机位渲白模，每个有名人物一个彩色假人、头顶标名字，
# 背景人物一律灰色；只给出片模型看「谁站在哪、朝哪」，颜色只区分人，不是服装。CPU 渲染，几秒钟。
#
# 用法：python blocking_card.py 母本.json 机位.json 输出.png
# 机位.json 同 rig_render.py（first 机位 + people；people 里 role 是人物名，bg 是背景人）
import json, os, sys
from PIL import Image, ImageDraw, ImageFont
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import rig_render as RR

PALETTE = [(220, 40, 40), (40, 110, 230), (30, 170, 70), (240, 170, 20), (160, 60, 200), (20, 180, 190), (230, 100, 160), (120, 80, 40)]
BG = (150, 150, 150)


def main(mp, rp, out_png):
    M = json.load(open(mp, encoding='utf-8-sig')); R = json.load(open(rp, encoding='utf-8-sig'))
    W, H = int(R.get('W', 1280)), int(R.get('H', 720))
    spec = R.get('first') or R.get('cam')
    if not spec: raise SystemExit('机位.json 没有 first 机位')
    named = [dict(p) for p in (R.get('people') or []) if (p.get('role') or 'bg') != 'bg' and p.get('only') in (None, '', 'first')]
    bg = [dict(p) for p in (R.get('people') or []) if (p.get('role') or 'bg') == 'bg']
    order = []
    for p in named:
        if p.get('role') not in order: order.append(p.get('role'))
    ci = lambda p: PALETTE[order.index(p.get('role')) % len(PALETTE)]   # 同一人（首尾帧两条）同一个颜色
    for p in named: p['col'] = list(ci(p)); p.pop('ref', None)
    for p in bg: p['col'] = list(BG); p.pop('ref', None)
    tmp = os.path.splitext(out_png)[0] + '_tmp'
    meta = RR.render_one(M, spec, bg + named, W, H, tmp)
    img = Image.open(os.path.join(tmp, '灰模.png')).convert('RGB')
    d = ImageDraw.Draw(img)
    try: f = ImageFont.truetype('C:/Windows/Fonts/msyhbd.ttc', 26)
    except Exception: f = ImageFont.load_default()
    seen = {s['role']: s for s in meta['people_in_frame']}
    shown = []
    for p in named:
        s = seen.get(p.get('role'))
        if not s or p.get('role') in shown: continue
        x = s['u'] * W; y = (s['box'][1] * H if s.get('box') else s['v'] * H) - 34
        t = str(p.get('role'))
        tw = d.textlength(t, font=f)
        x = min(max(x, tw / 2 + 8), W - tw / 2 - 8); y = min(max(y, 4), H - 40)   # 贴边的人名也画在框里
        d.rectangle([x - tw / 2 - 6, y - 2, x + tw / 2 + 6, y + 32], fill=(255, 255, 255), outline=ci(p), width=3)
        d.text((x - tw / 2, y), t, fill=ci(p), font=f)
        shown.append(t)
    img.save(out_png)
    print(json.dumps({'ok': True, 'out': out_png, 'named_in_frame': shown, 'named_total': len(named), 'bg_in_frame': sum(1 for s in meta['people_in_frame'] if s['role'] == 'bg')}, ensure_ascii=False))


if __name__ == '__main__':
    main(*sys.argv[1:4])
