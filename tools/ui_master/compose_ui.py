# -*- coding: utf-8 -*-
"""屏幕字 UI 母版本机合成（总导 12-06 起；12-11 分版式、去背景）。

用法：python compose_ui.py <kind> <out.png> <line1> [line2 ...]
kind：
- title：全屏字卡（「一小时后」「次日」这类时间字）。深色底、白色大字，不画手机。整张不透明。
- computer：电脑显示器里的浏览器窗口（标题栏三个圆点、地址栏色块），内容区居中写字；写了失败/错误/连接的加一个转圈。
- app：手机 App 页：顶栏色块、图标圆、内容卡片（带数字的行放大）、按钮（「添加」「确认」「支付」这类行画成按钮），下面几条无字列表色块。
- phone：普通手机通知：锁屏深色渐变上一张白色通知卡片，卡片里一行一个元素。
- panel：系统光幕：半透明深青底、发光圆角框、四角折线、白色粗体字，第一行最大。
- panel_float：同 panel，裁到光幕本体（透明 PNG），出片后叠在人物镜头上用（lib/core/panel-overlay.js，12-13）。
- paper：纸面、牌子、名片（合同、单据、考勤表、价目牌）：米白纸张带细阴影，黑字，第一行加粗居中当标题，其余左对齐（12-12）。
除 title 外，画布 1920x1080 透明（PNG 带 alpha），只画屏幕或光幕本体；背景由出片时用本镜场景图垫（lib/core/ui-insert.js）。
屏幕上只写传进来的字，不另外编字（时间、App 名都不加）。只用本机字体，不联网。
"""
import sys, os, re
from PIL import Image, ImageDraw, ImageFilter, ImageFont
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..'))
from textbreak_zh import break_lines, check_breaks  # noqa: E402

W, H = 1920, 1080
# 字高下限（总导 12-12 4-13：一整句挤成小字，480p 读不出）：不低于画面高 4%；放不下就分行放大，不再缩小
MIN_TEXT = 44
COMFORT = 64   # 不折行能放下、又不小于这个字号时，优先整行不折
FONT_CANDIDATES = [r'C:\Windows\Fonts\msyhbd.ttc', r'C:\Windows\Fonts\msyh.ttc', r'C:\Windows\Fonts\simhei.ttf', r'C:\Windows\Fonts\NotoSansSC-VF.ttf']
KINDS = ('panel_float', 'info_bubble', 'title', 'computer', 'app', 'phone', 'panel', 'paper', 'lock', 'call', 'list', 'memo', 'sign', 'chat', 'chat_loc', 'location', 'chat_me', 'reminder', 'map', 'map_land')
BUTTON_RE = re.compile(r'^(添加|确认|确定|支付|付款|发送|登录|关注|同意|接受|立即|提交|取消|重试|下一步|完成)')
NUM_RE = re.compile(r'[0-9０-９]|[零〇一二两三四五六七八九十百千万亿]{2,}')
FAIL_RE = re.compile(r'失败|错误|连接|加载|网络')
MONEY_RE = re.compile(r'余额|到账|转账|金额|贷款|扣款|付款|收款|账')


def font(size, bold=True):
    for f in (FONT_CANDIDATES if bold else FONT_CANDIDATES[1:]):
        if os.path.exists(f):
            try:
                return ImageFont.truetype(f, size)
            except Exception:
                continue
    return ImageFont.load_default()


def text_w(draw, s, f):
    b = draw.textbbox((0, 0), s, font=f)
    return b[2] - b[0], b[3] - b[1]


def fit_size(draw, lines, max_w, start, min_size=28):
    min_size = max(min_size, MIN_TEXT)
    size = max(start, min_size)
    while size > min_size:
        f = font(size)
        if all(text_w(draw, ln, f)[0] <= max_w for ln in lines):
            return size
        size -= 4
    return min_size


LAST_ROWS = {}
LAST_SIZE = {}


def wrap(draw, s, f, max_w):
    """按宽度折行，规则和字幕切屏共用 tools/textbreak_zh.py（12-12：「药｜名」拆开、句号落行首、「两｜盆」拆开）：
    标点后断优先；数字、数字和量词、四字格、引号里不切；标点不落行首。最后一次折的结果记下，合成完写进 <png>.rows.json 给自动审。"""
    rows = break_lines(s, lambda t: text_w(draw, t, f)[0] <= max_w)
    LAST_ROWS[s] = rows
    LAST_SIZE[s] = int(getattr(f, 'size', 0) or 0)
    return rows


def center_text(d, cx, y, s, f, fill):
    tw, _ = text_w(d, s, f)
    b = d.textbbox((0, 0), s, font=f)
    d.text((cx - tw // 2 - b[0], y - b[1]), s, font=f, fill=fill)


def rows_in_box(d, lines, max_w, max_h, start, min_size=28, gap=1.4):
    """一行一个元素：先试不折行（字号不小于 COMFORT）；放不下就分行，取高度放得下的最大字号，不低于 MIN_TEXT。返回 (字号, 折行后的行)。"""
    min_size = max(min_size, MIN_TEXT)
    start = max(start, min_size)
    one = fit_size(d, lines, max_w, start, max(min_size, min(COMFORT, start)))
    if all(text_w(d, ln, font(one))[0] <= max_w for ln in lines) and int(one * gap) * len(lines) <= max_h:
        f = font(one)
        return one, [r for ln in lines for r in wrap(d, ln, f, max_w)]
    # 取高度放得下、断点又不拆词的最大字号；都拆词就取高度放得下的最大字号
    size = start; fit = None
    while size >= min_size:
        rows = [r for ln in lines for r in wrap(d, ln, font(size), max_w)]
        if int(size * gap) * len(rows) <= max_h:
            if fit is None:
                fit = size
            if not any(check_breaks(wrap(d, ln, font(size), max_w)) for ln in lines):
                fit = size; break
        size -= 4
    size = fit if fit is not None else min_size
    f = font(size)
    return size, [r for ln in lines for r in wrap(d, ln, f, max_w)]


def canvas():
    return Image.new('RGBA', (W, H), (0, 0, 0, 0))


def phone_body(img, top, bottom):
    """透明画布中间一部竖放手机（黑边框），返回屏幕矩形。屏幕是上下渐变。"""
    d = ImageDraw.Draw(img)
    pw, ph = 540, 1020
    x0, y0 = (W - pw) // 2, (H - ph) // 2
    sh = Image.new('RGBA', (W, H), (0, 0, 0, 0))
    ImageDraw.Draw(sh).rounded_rectangle([x0 + 10, y0 + 16, x0 + pw + 10, y0 + ph + 16], radius=72, fill=(0, 0, 0, 150))
    img.alpha_composite(sh.filter(ImageFilter.GaussianBlur(18)))
    d.rounded_rectangle([x0, y0, x0 + pw, y0 + ph], radius=72, fill=(16, 16, 18, 255), outline=(70, 70, 76, 255), width=3)
    sx0, sy0, sx1, sy1 = x0 + 20, y0 + 20, x0 + pw - 20, y0 + ph - 20
    grad = Image.new('RGBA', (sx1 - sx0, sy1 - sy0))
    gd = ImageDraw.Draw(grad)
    for yy in range(sy1 - sy0):
        t = yy / max(1, sy1 - sy0 - 1)
        gd.line([(0, yy), (sx1 - sx0, yy)], fill=tuple(int(a + (b - a) * t) for a, b in zip(top, bottom)) + (255,))
    mask = Image.new('L', grad.size, 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, grad.size[0] - 1, grad.size[1] - 1], radius=54, fill=255)
    img.paste(grad, (sx0, sy0), mask)
    d.rounded_rectangle([W // 2 - 60, sy0 + 16, W // 2 + 60, sy0 + 46], radius=15, fill=(10, 10, 12, 255))
    return sx0, sy0, sx1, sy1


def status_icons(d, sx0, sy0, sx1, color):
    """状态栏只画信号和电量图形，不写时间（不另外编字）。"""
    for i in range(4):
        h = 8 + i * 5
        d.rectangle([sx0 + 40 + i * 10, sy0 + 46 - h, sx0 + 46 + i * 10, sy0 + 46], fill=color)
    d.rounded_rectangle([sx1 - 92, sy0 + 28, sx1 - 44, sy0 + 48], radius=5, outline=color, width=3)
    d.rectangle([sx1 - 88, sy0 + 32, sx1 - 56, sy0 + 44], fill=color)


def title(lines, out):
    img = Image.new('RGBA', (W, H), (12, 12, 14, 255))
    v = Image.new('L', (W, H), 0)
    ImageDraw.Draw(v).ellipse([-300, -260, W + 300, H + 260], fill=255)
    v = v.filter(ImageFilter.GaussianBlur(180))
    img = Image.composite(Image.new('RGBA', (W, H), (30, 30, 34, 255)), img, v)
    d = ImageDraw.Draw(img)
    size, rows = rows_in_box(d, lines, W - 400, H - 300, 150, 48, 1.5)
    f = font(size)
    lh = int(size * 1.5)
    y = (H - lh * len(rows)) // 2 + int(size * 0.2)
    for r in rows:
        center_text(d, W // 2, y, r, f, (240, 240, 236, 255))
        y += lh
    img.save(out)


def computer(lines, out):
    img = canvas()
    d = ImageDraw.Draw(img)
    mw, mh = 1440, 840
    x0, y0 = (W - mw) // 2, 40
    d.polygon([(W // 2 - 70, y0 + mh), (W // 2 + 70, y0 + mh), (W // 2 + 100, H - 70), (W // 2 - 100, H - 70)], fill=(52, 54, 58, 255))
    d.rounded_rectangle([W // 2 - 260, H - 76, W // 2 + 260, H - 44], radius=14, fill=(64, 66, 70, 255))
    d.rounded_rectangle([x0, y0, x0 + mw, y0 + mh], radius=22, fill=(20, 21, 24, 255), outline=(80, 82, 88, 255), width=3)
    sx0, sy0, sx1, sy1 = x0 + 26, y0 + 26, x0 + mw - 26, y0 + mh - 26
    d.rectangle([sx0, sy0, sx1, sy1], fill=(244, 245, 247, 255))
    # 浏览器窗口：标题栏 + 三个圆点 + 标签页 + 地址栏色块（都不写字）
    d.rectangle([sx0, sy0, sx1, sy0 + 92], fill=(222, 224, 228, 255))
    for i, c in enumerate([(236, 95, 87), (245, 190, 79), (98, 197, 85)]):
        d.ellipse([sx0 + 24 + i * 34, sy0 + 18, sx0 + 46 + i * 34, sy0 + 40], fill=c + (255,))
    d.rounded_rectangle([sx0 + 150, sy0 + 10, sx0 + 420, sy0 + 46], radius=10, fill=(244, 245, 247, 255))
    d.rounded_rectangle([sx0 + 24, sy0 + 54, sx1 - 24, sy0 + 84], radius=15, fill=(250, 250, 252, 255), outline=(200, 202, 208, 255), width=2)
    cx = (sx0 + sx1) // 2
    area_top = sy0 + 92
    spin = any(FAIL_RE.search(x) for x in lines)
    size, rows = rows_in_box(d, lines, (sx1 - sx0) - 240, (sy1 - area_top) - (260 if spin else 120), 96, 36, 1.45)
    f = font(size)
    lh = int(size * 1.45)
    y = area_top + ((sy1 - area_top) - (lh * len(rows) + (170 if spin else 0))) // 2
    if spin:
        r = 56
        d.ellipse([cx - r, y, cx + r, y + 2 * r], outline=(214, 216, 222, 255), width=12)
        d.arc([cx - r, y, cx + r, y + 2 * r], start=-90, end=40, fill=(66, 133, 244, 255), width=12)
        y += 170
    for i, rr in enumerate(rows):
        center_text(d, cx, y, rr, f, (40, 42, 48, 255) if i == 0 else (90, 94, 102, 255))
        y += lh
    img.save(out)


def app_rows(d, body, big, bsz, ssz, max_w):
    rows = []
    for ln in body:
        sz = bsz if (ln in big or not big) else ssz
        f = font(sz)
        rows += [(r, f, sz, ln in big) for r in wrap(d, ln, f, max_w)]
    return rows


def app(lines, out):
    img = canvas()
    sx0, sy0, sx1, sy1 = phone_body(img, (246, 247, 249), (238, 240, 243))
    d = ImageDraw.Draw(img)
    status_icons(d, sx0, sy0, sx1, (40, 40, 44, 255))
    money = any(MONEY_RE.search(x) for x in lines)
    accent = (214, 64, 52, 255) if money else (7, 193, 96, 255)
    # 顶栏：返回箭头 + 主题色块（不写 App 名）
    d.rectangle([sx0, sy0 + 64, sx1, sy0 + 150], fill=accent)
    d.line([(sx0 + 40, sy0 + 107), (sx0 + 58, sy0 + 89)], fill=(255, 255, 255, 255), width=6)
    d.line([(sx0 + 40, sy0 + 107), (sx0 + 58, sy0 + 125)], fill=(255, 255, 255, 255), width=6)
    cx = (sx0 + sx1) // 2
    buttons = [x for x in lines if BUTTON_RE.search(x)]
    body = [x for x in lines if x not in buttons]
    # 头像 / 图标：灰色圆＋人形（钱的页面画成方形卡片图标）；不画五官
    ay = sy0 + 190
    if money:
        d.rounded_rectangle([cx - 70, ay + 14, cx + 70, ay + 110], radius=14, fill=accent)
        d.rectangle([cx - 70, ay + 38, cx + 70, ay + 56], fill=(120, 30, 24, 255))
    else:
        d.ellipse([cx - 64, ay, cx + 64, ay + 128], fill=(206, 210, 216, 255))
        d.ellipse([cx - 24, ay + 26, cx + 24, ay + 74], fill=(240, 242, 245, 255))
        d.pieslice([cx - 46, ay + 78, cx + 46, ay + 170], start=180, end=360, fill=(240, 242, 245, 255))
    top = ay + 160
    btn_h = 96
    bottom = sy1 - 60 - len(buttons) * (btn_h + 24) - 150
    max_w = (sx1 - sx0) - 110
    d.rounded_rectangle([sx0 + 30, top, sx1 - 30, bottom], radius=28, fill=(255, 255, 255, 255))
    if body:
        big = [x for x in body if NUM_RE.search(x)]
        bsz = fit_size(d, big or body, max_w, 76, 32)   # 没有数字行时所有行同一字号：按最长那行定（12-12「谁开车捎我一｜个」只按第一行定字号）
        ssz = min(bsz, fit_size(d, [x for x in body if x not in big] or [''], max_w, 52, 28))
        rows = app_rows(d, body, big, bsz, ssz, max_w)
        while sum(int(sz * 1.5) for _, _, sz, _ in rows) > (bottom - top - 40) and bsz > MIN_TEXT:
            bsz -= 4; ssz = min(ssz, bsz)
            rows = app_rows(d, body, big, bsz, ssz, max_w)
        heights = [int(sz * 1.5) for _, _, sz, _ in rows]
        y = top + ((bottom - top) - sum(heights)) // 2
        for (r, f, sz, isbig), h in zip(rows, heights):
            center_text(d, cx, y + int(sz * 0.2), r, f, (24, 24, 28, 255) if isbig or not big else (110, 114, 122, 255))
            y += h
    y = bottom + 40
    for b in buttons:
        d.rounded_rectangle([sx0 + 50, y, sx1 - 50, y + btn_h], radius=20, fill=accent)
        sz = fit_size(d, [b], (sx1 - sx0) - 160, 50, 28)
        center_text(d, cx, y + (btn_h - sz) // 2, b, font(sz), (255, 255, 255, 255))
        y += btn_h + 24
    # 无字列表色块
    for i in range(3):
        yy = y + 10 + i * 46
        if yy + 26 > sy1 - 30:
            break
        d.rounded_rectangle([sx0 + 50, yy, sx0 + 110, yy + 26], radius=6, fill=(218, 221, 226, 255))
        d.rounded_rectangle([sx0 + 130, yy, sx1 - 70 - i * 60, yy + 26], radius=6, fill=(226, 229, 233, 255))
    img.save(out)


def phone(lines, out):
    img = canvas()
    sx0, sy0, sx1, sy1 = phone_body(img, (38, 52, 78), (18, 22, 34))
    d = ImageDraw.Draw(img)
    status_icons(d, sx0, sy0, sx1, (235, 238, 245, 255))
    cx = (sx0 + sx1) // 2
    size, rows = rows_in_box(d, lines, (sx1 - sx0) - 130, (sy1 - sy0) - 360, 72, 30, 1.4)
    f = font(size)
    lh = int(size * 1.4)
    ch = lh * len(rows) + 120
    ct = sy0 + max(170, ((sy1 - sy0) - ch) // 2)
    card = [sx0 + 30, ct, sx1 - 30, ct + ch]
    d.rounded_rectangle(card, radius=30, fill=(248, 248, 250, 245))
    d.rounded_rectangle([card[0] + 26, card[1] + 22, card[0] + 66, card[1] + 62], radius=10, fill=(52, 120, 246, 255))
    y = card[1] + 82
    for r in rows:
        center_text(d, cx, y, r, f, (22, 22, 26, 255))
        y += lh
    img.save(out)


def lock(lines, out):
    """锁屏：第一行大字居中在屏幕上部（时间、日期、或锁屏上要看见的那行字），其余行小一号在下面。没有通知卡。"""
    img = canvas()
    sx0, sy0, sx1, sy1 = phone_body(img, (52, 70, 104), (26, 30, 46))
    d = ImageDraw.Draw(img)
    status_icons(d, sx0, sy0, sx1, (235, 238, 245, 255))
    cx = (sx0 + sx1) // 2
    big, rest = lines[0], lines[1:]
    size, rows = rows_in_box(d, [big], (sx1 - sx0) - 90, 300, 150, 44, 1.2)
    f = font(size)
    lh = int(size * 1.2)
    y = sy0 + 170
    for r in rows:
        center_text(d, cx, y, r, f, (246, 246, 248, 255))
        y += lh
    if rest:
        s2, rows2 = rows_in_box(d, rest, (sx1 - sx0) - 120, (sy1 - y) - 120, 44, 26, 1.4)
        f2 = font(s2)
        y += 30
        for r in rows2:
            center_text(d, cx, y, r, f2, (225, 228, 236, 255))
            y += int(s2 * 1.4)
    d.rounded_rectangle([cx - 70, sy1 - 34, cx + 70, sy1 - 26], radius=4, fill=(235, 238, 245, 200))
    img.save(out)


def call(lines, out):
    """全屏来电：来电人名字大字在上，第二行（如有）小字；下方左红挂断、右绿接听两个圆钮，钮里只画听筒图形不写字。"""
    img = canvas()
    sx0, sy0, sx1, sy1 = phone_body(img, (40, 44, 52), (16, 18, 22))
    d = ImageDraw.Draw(img)
    status_icons(d, sx0, sy0, sx1, (235, 238, 245, 255))
    cx = (sx0 + sx1) // 2
    size, rows = rows_in_box(d, lines[:1], (sx1 - sx0) - 100, 260, 96, 36, 1.25)
    f = font(size)
    y = sy0 + 200
    for r in rows:
        center_text(d, cx, y, r, f, (246, 246, 248, 255))
        y += int(size * 1.25)
    if len(lines) > 1:
        s2, rows2 = rows_in_box(d, lines[1:], (sx1 - sx0) - 120, 200, 40, 26, 1.4)
        f2 = font(s2)
        y += 16
        for r in rows2:
            center_text(d, cx, y, r, f2, (200, 204, 212, 255))
            y += int(s2 * 1.4)
    by = sy1 - 190
    for bx, col, rot in ((sx0 + 120, (235, 64, 52, 255), True), (sx1 - 120, (52, 199, 89, 255), False)):
        d.ellipse([bx - 52, by - 52, bx + 52, by + 52], fill=col)
        # 听筒：一段粗弧
        box = [bx - 26, by - 20, bx + 26, by + 26] if not rot else [bx - 26, by - 26, bx + 26, by + 20]
        d.arc(box, 200 if not rot else 20, 340 if not rot else 160, fill=(255, 255, 255, 255), width=12)
    img.save(out)


def listpage(lines, out):
    """App 列表页（外卖、商品、订单列表）：一行一个条目。必见的那一条画成实条目——左侧方形图（纯色块，不画字），
    右侧第一行名称、金额行用红色；上下各几条无字的占位条目。顶栏只有主题色和返回箭头，不写 App 名。"""
    img = canvas()
    sx0, sy0, sx1, sy1 = phone_body(img, (246, 247, 249), (238, 240, 243))
    d = ImageDraw.Draw(img)
    status_icons(d, sx0, sy0, sx1, (40, 40, 44, 255))
    accent = (255, 196, 0, 255)
    d.rectangle([sx0, sy0 + 64, sx1, sy0 + 150], fill=accent)
    d.line([(sx0 + 40, sy0 + 107), (sx0 + 58, sy0 + 89)], fill=(40, 40, 44, 255), width=6)
    d.line([(sx0 + 40, sy0 + 107), (sx0 + 58, sy0 + 125)], fill=(40, 40, 44, 255), width=6)
    price = re.compile(r'[¥￥$]\s*[0-9]|[0-9][0-9.,]*\s*元')
    money = [x for x in lines if price.search(x)]
    names = [x for x in lines if x not in money]
    rh, gap = 190, 18
    x0, x1 = sx0 + 24, sx1 - 24
    pic = 140
    tx = x0 + 24 + pic + 26
    max_w = x1 - 24 - tx
    def blank(y):
        d.rounded_rectangle([x0, y, x1, y + rh], radius=20, fill=(255, 255, 255, 255))
        d.rounded_rectangle([x0 + 24, y + 25, x0 + 24 + pic, y + 25 + pic], radius=16, fill=(222, 225, 230, 255))
        d.rounded_rectangle([tx, y + 40, x1 - 80, y + 70], radius=8, fill=(226, 229, 233, 255))
        d.rounded_rectangle([tx, y + 110, tx + 120, y + 140], radius=8, fill=(236, 214, 210, 255))
    y = sy0 + 176
    blank(y)
    y += rh + gap
    # 实条目：比占位条目高，按字数自动加高
    nsz = fit_size(d, names or [''], max_w, 52, 30) if names else 0
    nrows = []
    for ln in names:
        nrows += wrap(d, ln, font(nsz), max_w)
    msz = fit_size(d, money or [''], max_w, 64, 30) if money else 0
    mrows = []
    for ln in money:
        mrows += wrap(d, ln, font(msz), max_w)
    h = max(rh + 40, 50 + len(nrows) * int(nsz * 1.35) + len(mrows) * int(msz * 1.3) + 40)
    d.rounded_rectangle([x0 - 6, y - 6, x1 + 6, y + h + 6], radius=24, fill=(255, 238, 200, 255))
    d.rounded_rectangle([x0, y, x1, y + h], radius=20, fill=(255, 255, 255, 255))
    d.rounded_rectangle([x0 + 24, y + (h - pic) // 2, x0 + 24 + pic, y + (h + pic) // 2], radius=16, fill=(214, 150, 92, 255))
    ty = y + 34
    for r in nrows:
        d.text((tx, ty), r, font=font(nsz), fill=(24, 24, 28, 255))
        ty += int(nsz * 1.35)
    ty += 10
    for r in mrows:
        d.text((tx, ty), r, font=font(msz), fill=(226, 52, 40, 255))
        ty += int(msz * 1.3)
    y += h + gap
    while y + rh < sy1 - 40:
        blank(y)
        y += rh + gap
    img.save(out)


SYS_TIP_RE = re.compile(r'邀请你?加入|加入了群聊|撤回了|拍了拍|以上是打招呼|已添加|你已添加')


def chat_frame(img):
    """聊天 App 对话界面外壳：浅灰聊天底，顶栏返回箭头加一条无字占位（不写对方名字、App 名），底部输入栏占位。返回 (d, 屏幕矩形, 内容区上沿, 内容区下沿)。"""
    sx0, sy0, sx1, sy1 = phone_body(img, (237, 237, 237), (237, 237, 237))
    d = ImageDraw.Draw(img)
    status_icons(d, sx0, sy0, sx1, (40, 40, 44, 255))
    d.rectangle([sx0, sy0 + 64, sx1, sy0 + 150], fill=(246, 246, 246, 255))
    d.line([(sx0, sy0 + 150), (sx1, sy0 + 150)], fill=(220, 220, 222, 255), width=2)
    d.line([(sx0 + 40, sy0 + 107), (sx0 + 58, sy0 + 89)], fill=(40, 40, 44, 255), width=6)
    d.line([(sx0 + 40, sy0 + 107), (sx0 + 58, sy0 + 125)], fill=(40, 40, 44, 255), width=6)
    cx = (sx0 + sx1) // 2
    d.rounded_rectangle([cx - 70, sy0 + 96, cx + 70, sy0 + 118], radius=8, fill=(214, 214, 218, 255))
    d.rectangle([sx0, sy1 - 110, sx1, sy1], fill=(246, 246, 246, 255))
    d.rounded_rectangle([sx0 + 30, sy1 - 92, sx1 - 100, sy1 - 40], radius=12, fill=(255, 255, 255, 255))
    d.ellipse([sx1 - 82, sy1 - 90, sx1 - 34, sy1 - 42], outline=(150, 150, 156, 255), width=4)
    return d, (sx0, sy0, sx1, sy1), sy0 + 180, sy1 - 130


def chat_avatar(d, x, y):
    d.rounded_rectangle([x, y, x + 64, y + 64], radius=10, fill=(198, 202, 210, 255))
    d.ellipse([x + 20, y + 12, x + 44, y + 36], fill=(236, 238, 242, 255))
    d.pieslice([x + 10, y + 38, x + 54, y + 82], start=180, end=360, fill=(236, 238, 242, 255))


def loc_card(d, x, y, w, text=None):
    """位置卡片：上半地图缩略图（浅色街区、道路、红色定位针），下半一行地点名；text 为空时地点名画成无字占位。返回卡片底边。"""
    mh = int(w * 0.5)
    d.rounded_rectangle([x, y, x + w, y + mh + 110], radius=14, fill=(255, 255, 255, 255))
    d.rectangle([x + 2, y + 2, x + w - 2, y + mh], fill=(226, 236, 224, 255))
    for k in range(1, 4):
        d.line([(x + k * w // 4, y + 2), (x + k * w // 4 - 30, y + mh)], fill=(250, 250, 246, 255), width=8)
    d.line([(x + 2, y + mh // 2), (x + w - 2, y + mh // 2 + 20)], fill=(250, 250, 246, 255), width=12)
    px, py = x + w // 2, y + mh // 2 - 8
    d.ellipse([px - 20, py - 46, px + 20, py - 6], fill=(226, 60, 48, 255))
    d.polygon([(px - 14, py - 16), (px + 14, py - 16), (px, py + 10)], fill=(226, 60, 48, 255))
    d.ellipse([px - 7, py - 33, px + 7, py - 19], fill=(255, 255, 255, 255))
    ty = y + mh + 20
    if text:
        size, rows = rows_in_box(d, [text], w - 40, 90, 56, MIN_TEXT, 1.25)
        f = font(size)
        for r in rows:
            b = d.textbbox((0, 0), r, font=f)
            d.text((x + 20 - b[0], ty - b[1]), r, font=f, fill=(24, 24, 28, 255)); ty += int(size * 1.25)
        return max(y + mh + 110, ty + 16)
    d.rounded_rectangle([x + 20, ty + 10, x + int(w * 0.7), ty + 42], radius=8, fill=(214, 214, 218, 255))
    d.rounded_rectangle([x + 20, ty + 56, x + int(w * 0.45), ty + 78], radius=8, fill=(228, 228, 232, 255))
    return y + mh + 110


CLAUSE_RE = re.compile(r'[^，。；！？、,.!?;]+[，。；！？、,.!?;]*')


def clause_rows(d, line, max_w, start):
    """聊天气泡的折行：先按标点切成小句，一行装得下几句就装几句，一句装不下再拆；
    从 start 往下试字号，取断点都合规的最大字号（不低于字高下限）；都不合规退回 rows_in_box。"""
    parts = CLAUSE_RE.findall(line) or [line]
    clean = None
    for size in range(max(start, MIN_TEXT), MIN_TEXT - 1, -4):
        f = font(size)
        rows, cur, split = [], '', False
        for p in parts:
            if text_w(d, cur + p, f)[0] <= max_w:
                cur += p; continue
            if cur:
                rows.append(cur)
            cur = p
            if text_w(d, cur, f)[0] > max_w:
                sub = wrap(d, cur, f, max_w); rows += sub[:-1]; cur = sub[-1]; split = True
        if cur:
            rows.append(cur)
        if check_breaks(rows):
            continue
        if not split:   # 小句都没拆开：就用这个字号
            clean = (size, rows); break
        if clean is None or len(rows) < len(clean[1]):   # 都得拆句：取行数最少的（同样行数取大字号）
            clean = (size, rows)
    if clean:
        LAST_ROWS[line] = clean[1]; LAST_SIZE[line] = clean[0]
        return clean
    return rows_in_box(d, [line], max_w, 600, start, MIN_TEXT, 1.35)


def bubble(d, x, y, max_w, line, start=56):
    """对方发来的一条文字气泡（白底、左侧小尖角），字深色。返回气泡底边。"""
    size, rows = clause_rows(d, line, max_w - 36, start)
    f = font(size)
    tw = max(text_w(d, r, f)[0] for r in rows)
    h = int(size * 1.35) * len(rows) + 36
    d.rounded_rectangle([x, y, x + tw + 36, y + h], radius=14, fill=(255, 255, 255, 255))
    d.polygon([(x, y + 26), (x - 14, y + 36), (x, y + 46)], fill=(255, 255, 255, 255))
    ty = y + 18
    for r in rows:
        b = d.textbbox((0, 0), r, font=f)
        d.text((x + 18 - b[0], ty - b[1]), r, font=f, fill=(24, 24, 28, 255)); ty += int(size * 1.35)
    return y + h


def chat(lines, out, card=False):
    """聊天 App 对话界面（12-12 12-44/46：要聊天对话，被画成资料页）：必见的字是对方新发来的文字气泡，在最下面；
    上面一条更早的气泡画成无字占位；card=True 时气泡上方是一张位置卡（地点名占位）。"""
    # 放不下就先去掉上面的占位气泡，再把字号往下调（不低于字高下限）
    for start, ph in ((56, True), (56, False), (52, False), (48, False), (44, False)):
        img = canvas()
        end = draw_chat(img, lines, card, start, ph or card)
        if end is not None:
            break
    img.save(out)


def draw_chat(img, lines, card, start, placeholder):
    d, (sx0, sy0, sx1, sy1), top, bottom = chat_frame(img)
    ax, bx = sx0 + 18, sx0 + 96
    max_w = (sx1 - 12) - bx
    y = top
    if not placeholder:
        pass
    elif card:
        chat_avatar(d, ax, y); y = loc_card(d, bx, y, max_w - 40) + 30
    else:
        chat_avatar(d, ax, y)
        d.rounded_rectangle([bx, y, bx + int(max_w * 0.6), y + 64], radius=14, fill=(255, 255, 255, 255))
        d.rounded_rectangle([bx + 22, y + 22, bx + int(max_w * 0.6) - 22, y + 42], radius=8, fill=(222, 222, 226, 255))
        y += 94
    for ln in lines:
        if SYS_TIP_RE.search(ln):   # 群聊邀请、撤回、拍一拍这类系统提示：居中灰底小条，不是谁发的气泡（13-2）
            size, rows = rows_in_box(d, [ln], (sx1 - sx0) - 80, 400, min(48, start), MIN_TEXT, 1.3)
            f = font(size); h = int(size * 1.3) * len(rows) + 24
            tw = max(text_w(d, r, f)[0] for r in rows)
            cx = (sx0 + sx1) // 2
            d.rounded_rectangle([cx - tw // 2 - 20, y, cx + tw // 2 + 20, y + h], radius=10, fill=(218, 218, 222, 255))
            ty = y + 12
            for r in rows:
                center_text(d, cx, ty, r, f, (60, 60, 66, 255)); ty += int(size * 1.3)
            y += h + 30
            continue
        chat_avatar(d, ax, y); y = bubble(d, bx, y, max_w, ln, start) + 30
    return y if y - 30 <= bottom or start <= MIN_TEXT else None


def bubble_me(d, x1, y, max_w, line, start=56):
    """自己发出的一条文字气泡（绿底、右侧小尖角，右边是自己的头像），x1 是气泡右边。返回气泡底边。"""
    size, rows = clause_rows(d, line, max_w - 36, start)
    f = font(size)
    tw = max(text_w(d, r, f)[0] for r in rows)
    h = int(size * 1.35) * len(rows) + 36
    x0 = x1 - tw - 36
    d.rounded_rectangle([x0, y, x1, y + h], radius=14, fill=(149, 236, 105, 255))
    d.polygon([(x1, y + 26), (x1 + 14, y + 36), (x1, y + 46)], fill=(149, 236, 105, 255))
    ty = y + 18
    for r in rows:
        b = d.textbbox((0, 0), r, font=f)
        d.text((x0 + 18 - b[0], ty - b[1]), r, font=f, fill=(24, 24, 28, 255)); ty += int(size * 1.35)
    return y + h


def chat_me(lines, out):
    """聊天对话界面里自己刚发出的消息（12-12 15-5：要右侧自己的气泡，被画成左侧带头像的对方消息）：
    上面一条对方的无字占位气泡，最下面是自己发出的绿色气泡，靠右、头像在右。"""
    for start in (56, 52, 48, 44):
        img = canvas()
        d, (sx0, sy0, sx1, sy1), top, bottom = chat_frame(img)
        ax_r = sx1 - 18 - 64
        bx1 = ax_r - 18
        max_w = bx1 - (sx0 + 40)
        y = top
        chat_avatar(d, sx0 + 18, y)
        d.rounded_rectangle([sx0 + 96, y, sx0 + 96 + int(max_w * 0.55), y + 64], radius=14, fill=(255, 255, 255, 255))
        d.rounded_rectangle([sx0 + 118, y + 22, sx0 + 74 + int(max_w * 0.55), y + 42], radius=8, fill=(222, 222, 226, 255))
        y += 94
        for ln in lines:
            chat_avatar(d, ax_r, y); y = bubble_me(d, bx1, y, max_w, ln, start) + 30
        if y - 30 <= bottom:
            break
    img.save(out)


def alarm_icon(d, cx, cy, r, color):
    """闹钟小图标：圆表盘、两根指针、顶上两只铃耳。"""
    d.ellipse([cx - r, cy - r, cx + r, cy + r], outline=color, width=max(3, r // 6))
    d.line([(cx, cy), (cx, cy - int(r * 0.55))], fill=color, width=max(3, r // 7))
    d.line([(cx, cy), (cx + int(r * 0.45), cy)], fill=color, width=max(3, r // 7))
    d.pieslice([cx - r - 6, cy - r - 10, cx - r + 22, cy - r + 18], start=180, end=270, fill=color)
    d.pieslice([cx + r - 22, cy - r - 10, cx + r + 6, cy - r + 18], start=270, end=360, fill=color)


def reminder(lines, out):
    """提醒事项 App（12-12 15-15：被画成绿色顶栏的聊天页）：白底列表，顶部一行无字标题占位；
    刚建的那条提醒在第一行：左边圆形勾选框，必见的字（时间和事项同一行）黑色大字，右边一个橙色闹钟图标；下面几条无字占位行。"""
    img = canvas()
    sx0, sy0, sx1, sy1 = phone_body(img, (255, 255, 255), (250, 250, 252))
    d = ImageDraw.Draw(img)
    status_icons(d, sx0, sy0, sx1, (40, 40, 44, 255))
    d.rounded_rectangle([sx0 + 40, sy0 + 100, sx0 + 260, sy0 + 150], radius=10, fill=(255, 149, 0, 255))
    y = sy0 + 210
    icon_r = 26
    tx = sx0 + 76
    max_w = (sx1 - 24 - icon_r * 2 - 16) - tx
    text = ' '.join(lines)
    one = fit_size(d, [text], max_w, 60, MIN_TEXT)   # 时间和事项同一行：放得下就整行，不折
    if text_w(d, text, font(one))[0] <= max_w:
        size, rows = one, wrap(d, text, font(one), max_w)
    else:
        size, rows = rows_in_box(d, [text], max_w, 260, 60, MIN_TEXT, 1.3)
    f = font(size)
    h = max(int(size * 1.3) * len(rows), icon_r * 2) + 40
    d.ellipse([sx0 + 24, y + h // 2 - 18, sx0 + 60, y + h // 2 + 18], outline=(255, 149, 0, 255), width=4)
    ty = y + (h - int(size * 1.3) * len(rows)) // 2
    for r in rows:
        b = d.textbbox((0, 0), r, font=f)
        d.text((tx - b[0], ty - b[1]), r, font=f, fill=(24, 24, 28, 255)); ty += int(size * 1.3)
    alarm_icon(d, sx1 - 24 - icon_r, y + h // 2, icon_r, (255, 149, 0, 255))
    y += h
    d.line([(tx, y), (sx1, y)], fill=(226, 226, 230, 255), width=2)
    for i in range(4):
        yy = y + 40 + i * 110
        if yy + 44 > sy1 - 40:
            break
        d.ellipse([sx0 + 24, yy + 4, sx0 + 60, yy + 40], outline=(200, 200, 206, 255), width=4)
        d.rounded_rectangle([tx, yy + 10, sx1 - 120 - i * 40, yy + 36], radius=8, fill=(228, 228, 232, 255))
        d.line([(tx, yy + 76), (sx1, yy + 76)], fill=(236, 236, 240, 255), width=2)
    img.save(out)


def land_body(img):
    """透明画布中间一部横放手机（黑边框），返回屏幕矩形。"""
    d = ImageDraw.Draw(img)
    pw, ph = 1500, 740
    x0, y0 = (W - pw) // 2, (H - ph) // 2
    sh = Image.new('RGBA', (W, H), (0, 0, 0, 0))
    ImageDraw.Draw(sh).rounded_rectangle([x0 + 10, y0 + 16, x0 + pw + 10, y0 + ph + 16], radius=72, fill=(0, 0, 0, 150))
    img.alpha_composite(sh.filter(ImageFilter.GaussianBlur(18)))
    d.rounded_rectangle([x0, y0, x0 + pw, y0 + ph], radius=72, fill=(16, 16, 18, 255), outline=(70, 70, 76, 255), width=3)
    return x0 + 36, y0 + 24, x0 + pw - 36, y0 + ph - 24


def map_page(lines, out, land=False):
    """导航 App（12-12 15-24：被画成通用 App 页中间一张白卡）：整屏浅色地图（街区色块、白色道路），
    一条蓝色规划路线，前方一段标成堵车红色，路线起点一个蓝色箭头；必见的字（时间、剩余里程这类）写在屏幕上方一角的白色信息栏里。"""
    img = canvas()
    if land:
        sx0, sy0, sx1, sy1 = land_body(img)
    else:
        sx0, sy0, sx1, sy1 = phone_body(img, (236, 240, 232), (236, 240, 232))
    d = ImageDraw.Draw(img)
    d.rounded_rectangle([sx0, sy0, sx1, sy1], radius=48, fill=(236, 240, 232, 255))
    w, h = sx1 - sx0, sy1 - sy0
    for k in range(1, 6):
        d.line([(sx0 + k * w // 6, sy0), (sx0 + k * w // 6 - 60, sy1)], fill=(255, 255, 255, 255), width=14)
    for k in range(1, 4):
        d.line([(sx0, sy0 + k * h // 4), (sx1, sy0 + k * h // 4 + 40)], fill=(255, 255, 255, 255), width=14)
    for k in range(5):
        bx, by = sx0 + 40 + (k * 197) % max(1, w - 160), sy0 + 60 + (k * 131) % max(1, h - 160)
        d.rounded_rectangle([bx, by, bx + 90, by + 60], radius=8, fill=(214, 226, 208, 255))
    pts = [(sx0 + int(w * 0.2), sy1 - int(h * 0.15)), (sx0 + int(w * 0.35), sy0 + int(h * 0.62)), (sx0 + int(w * 0.6), sy0 + int(h * 0.55)), (sx0 + int(w * 0.78), sy0 + int(h * 0.3))]
    d.line(pts[:2], fill=(46, 125, 246, 255), width=22)
    d.line(pts[1:3], fill=(226, 52, 48, 255), width=22)
    d.line(pts[2:], fill=(46, 125, 246, 255), width=22)
    ax, ay = pts[0]
    d.polygon([(ax, ay - 34), (ax - 24, ay + 22), (ax, ay + 10), (ax + 24, ay + 22)], fill=(46, 125, 246, 255), outline=(255, 255, 255, 255))
    text = ' '.join(lines)
    bw = int(w * (0.42 if land else 0.8))
    size, rows = rows_in_box(d, [text], bw - 60, int(h * 0.3), 64, MIN_TEXT, 1.25)
    f = font(size)
    bh = int(size * 1.25) * len(rows) + 44
    bx0, by0 = sx0 + 30, sy0 + 30
    d.rounded_rectangle([bx0, by0, bx0 + bw, by0 + bh], radius=18, fill=(255, 255, 255, 245))
    ty = by0 + 22
    for r in rows:
        b = d.textbbox((0, 0), r, font=f)
        d.text((bx0 + 30 - b[0], ty - b[1]), r, font=f, fill=(24, 24, 28, 255)); ty += int(size * 1.25)
    img.save(out)


def location(lines, out):
    """聊天 App 对话界面里对方发来的一张位置卡片：上半地图缩略图和定位针，下半一行地点名（必见的字）。"""
    img = canvas()
    d, (sx0, sy0, sx1, sy1), top, bottom = chat_frame(img)
    ax, bx = sx0 + 24, sx0 + 106
    w = (sx1 - 30) - bx
    y = top
    chat_avatar(d, ax, y)
    d.rounded_rectangle([bx, y, bx + int(w * 0.55), y + 64], radius=14, fill=(255, 255, 255, 255))
    d.rounded_rectangle([bx + 22, y + 22, bx + int(w * 0.55) - 22, y + 42], radius=8, fill=(222, 222, 226, 255))
    y += 94
    chat_avatar(d, ax, y)
    loc_card(d, bx, y, w, ' '.join(lines))
    img.save(out)


def memo(lines, out):
    """手机备忘录：浅暖色页面，顶栏只有返回箭头；上面几条已有的条目画成无字占位条，必见的字是最新的一条，
    左对齐深色大字，下面接一根光标。不写 App 名、不写日期（12-12 30-21 备忘录被画成通知卡）。"""
    img = canvas()
    sx0, sy0, sx1, sy1 = phone_body(img, (252, 250, 243), (246, 243, 233))
    d = ImageDraw.Draw(img)
    status_icons(d, sx0, sy0, sx1, (40, 40, 44, 255))
    amber = (232, 170, 30, 255)
    d.line([(sx0 + 40, sy0 + 110), (sx0 + 58, sy0 + 92)], fill=amber, width=6)
    d.line([(sx0 + 40, sy0 + 110), (sx0 + 58, sy0 + 128)], fill=amber, width=6)
    x0, x1 = sx0 + 44, sx1 - 44
    y = sy0 + 180
    for wfrac in (0.62, 0.48):
        d.rounded_rectangle([x0, y, x0 + int((x1 - x0) * wfrac), y + 30], radius=8, fill=(224, 220, 208, 255))
        y += 62
        d.line([(x0, y), (x1, y)], fill=(232, 228, 216, 255), width=2)
        y += 30
    y += 10
    size, rows = rows_in_box(d, lines, x1 - x0, (sy1 - y) - 120, 64, 30, 1.4)
    f = font(size)
    for r in rows:
        b = d.textbbox((0, 0), r, font=f)
        d.text((x0 - b[0], y - b[1]), r, font=f, fill=(28, 28, 30, 255))
        y += int(size * 1.4)
    d.rectangle([x0, y - int(size * 0.2), x0 + 4, y + int(size * 0.9)], fill=amber)
    img.save(out)


def sign(lines, out):
    """招牌、价目牌、菜单牌、门牌（总导 12-12 4-30：价目牌被画成白纸卡浮在虚化背景上）：深色店招底板、木色外框和内金线，
    底下两条支脚（立牌）；字用米金色，价格那行用亮黄、更大。四周透明，出片垫本镜场景图。"""
    img = canvas()
    bx0, by0, bx1, by1 = 420, 120, W - 420, H - 240
    sh = Image.new('RGBA', (W, H), (0, 0, 0, 0))
    ImageDraw.Draw(sh).rounded_rectangle([bx0 + 12, by0 + 16, bx1 + 12, by1 + 16], radius=18, fill=(0, 0, 0, 130))
    img.alpha_composite(sh.filter(ImageFilter.GaussianBlur(16)))
    d = ImageDraw.Draw(img)
    for lx in (bx0 + 120, bx1 - 140):
        d.rectangle([lx, by1 - 10, lx + 20, H - 70], fill=(92, 60, 36, 255))
    d.rounded_rectangle([bx0, by0, bx1, by1], radius=18, fill=(112, 74, 44, 255))
    d.rounded_rectangle([bx0 + 22, by0 + 22, bx1 - 22, by1 - 22], radius=10, fill=(122, 24, 28, 255))
    d.rounded_rectangle([bx0 + 40, by0 + 40, bx1 - 40, by1 - 40], radius=8, outline=(214, 178, 96, 255), width=4)
    price = re.compile(r'[¥￥$]\s*[0-9]|[0-9][0-9.,]*\s*元')
    max_w = (bx1 - bx0) - 200
    money = [x for x in lines if price.search(x)]
    other = [x for x in lines if x not in money]
    box_h = (by1 - by0) - 160
    osz, orows = rows_in_box(d, other, max_w, box_h // (2 if money else 1), 96, MIN_TEXT, 1.35) if other else (0, [])
    msz, mrows = rows_in_box(d, money, max_w, box_h - int(osz * 1.35) * len(orows), 150, MIN_TEXT, 1.25) if money else (0, [])
    total = int(osz * 1.35) * len(orows) + int(msz * 1.25) * len(mrows) + (30 if orows and mrows else 0)
    y = by0 + ((by1 - by0) - total) // 2
    for r in orows:
        center_text(d, W // 2, y, r, font(osz), (240, 222, 178, 255)); y += int(osz * 1.35)
    if orows and mrows:
        y += 30
    for r in mrows:
        center_text(d, W // 2, y, r, font(msz), (255, 214, 64, 255)); y += int(msz * 1.25)
    img.save(out)


def paper(lines, out):
    img = canvas()
    bx0, by0, bx1, by1 = 360, 90, W - 360, H - 90
    sh = Image.new('RGBA', (W, H), (0, 0, 0, 0))
    ImageDraw.Draw(sh).rectangle([bx0 + 14, by0 + 18, bx1 + 14, by1 + 18], fill=(0, 0, 0, 120))
    img.alpha_composite(sh.filter(ImageFilter.GaussianBlur(16)))
    d = ImageDraw.Draw(img)
    d.rectangle([bx0, by0, bx1, by1], fill=(246, 243, 234, 255), outline=(210, 205, 192, 255), width=2)
    max_w = (bx1 - bx0) - 200
    rest = lines[1:]
    tsz, trows = rows_in_box(d, lines[:1], max_w, ((by1 - by0) - 160) // (2 if rest else 1), 96, MIN_TEXT, 1.5)
    rsz, rows = rows_in_box(d, rest, max_w, (by1 - by0) - 160 - int(tsz * 1.5) * len(trows), min(tsz, 64), MIN_TEXT, 1.6) if rest else (0, [])
    trows = wrap(d, lines[0], font(tsz), max_w)
    total = int(tsz * 1.5) * len(trows) + (int(tsz * 0.6) if rows else 0) + int(rsz * 1.6) * len(rows)
    y = by0 + max(80, ((by1 - by0) - total) // 2)
    for r in trows:
        center_text(d, W // 2, y, r, font(tsz), (24, 24, 26, 255)); y += int(tsz * 1.5)
    if rows:
        y += int(tsz * 0.6)
        d.line([bx0 + 100, y - int(tsz * 0.35), bx1 - 100, y - int(tsz * 0.35)], fill=(120, 116, 106, 255), width=2)
        f = font(rsz)
        for r in rows:
            b = d.textbbox((0, 0), r, font=f)
            d.text((bx0 + 100 - b[0], y - b[1]), r, font=f, fill=(30, 30, 32, 255)); y += int(rsz * 1.6)
    img.save(out)


def panel(lines, out):
    img = canvas()
    bx0, by0, bx1, by1 = 300, 120, W - 300, H - 120
    glow = Image.new('RGBA', (W, H), (0, 0, 0, 0))
    ImageDraw.Draw(glow).rounded_rectangle([bx0, by0, bx1, by1], radius=40, outline=(80, 230, 230, 200), width=22)
    img.alpha_composite(glow.filter(ImageFilter.GaussianBlur(22)))
    body = Image.new('RGBA', (W, H), (0, 0, 0, 0))
    ImageDraw.Draw(body).rounded_rectangle([bx0, by0, bx1, by1], radius=40, fill=(16, 58, 66, 205), outline=(150, 250, 250, 255), width=4)
    img.alpha_composite(body)
    d = ImageDraw.Draw(img)
    for (cx, cy, sx, sy) in [(bx0 + 30, by0 + 30, 1, 1), (bx1 - 30, by0 + 30, -1, 1), (bx0 + 30, by1 - 30, 1, -1), (bx1 - 30, by1 - 30, -1, -1)]:
        d.line([cx, cy, cx + sx * 90, cy], fill=(150, 250, 250, 255), width=4)
        d.line([cx, cy, cx, cy + sy * 60], fill=(150, 250, 250, 255), width=4)
    max_w = (bx1 - bx0) - 180
    max_h = (by1 - by0) - 120
    fsz = fit_size(d, lines[:1], max_w, 110, 40)
    rsz = min(fsz, fit_size(d, lines[1:] or [''], max_w, 64, 28))
    while True:
        rows = [(r, font(fsz), fsz) for r in wrap(d, lines[0], font(fsz), max_w)]
        for ln in lines[1:]:
            rows += [(r, font(rsz), rsz) for r in wrap(d, ln, font(rsz), max_w)]
        heights = [int(sz * 1.45) for _, _, sz in rows]
        if sum(heights) <= max_h or rsz <= 24:
            break
        fsz = max(rsz, fsz - 6); rsz -= 4
    ty = by0 + ((by1 - by0) - sum(heights)) // 2
    for (r, f, sz), h in zip(rows, heights):
        center_text(d, W // 2, ty + int(sz * 0.2), r, f, (245, 255, 255, 255))
        ty += h
    img.save(out)


def panel_float(lines, out):
    """叠在人物镜头上的光幕卡片：字号固定（标题 100 粗体、正文 96 常规体），不缩字；每行最多 10 字、最多 3 行由调用方拆块（12-13 总导：长句拆块依次浮现，不缩字号）。"""
    PW, PAD = 1120, 70
    # 可点的选项（12-17）：「@btn:字」画成并排按钮，「@btn*:字」是按下亮起的那个；按钮跟正文同在一块光幕里
    btns = [(x.split(':', 1)[1], x.startswith('@btn*:')) for x in lines if x.startswith(('@btn:', '@btn*:'))]
    lines = [x for x in lines if not x.startswith(('@btn:', '@btn*:'))]
    BH, GAP = (150, 36) if btns else (0, 0)
    # 12-15：正文常规体 96（原粗体 66）。480p 下光幕只有约 350 像素宽，粗体小字「圆」「黄」的内部笔画糊在一起，看着像「圓」「黃」
    tf, bf = font(100), font(96, bold=False)
    rows = ([(lines[0], tf, 100)] if lines else []) + [(ln, bf, 96) for ln in lines[1:]]
    if len(lines) == 1:
        rows = [(lines[0], bf if len(lines[0]) > 8 else tf, 96 if len(lines[0]) > 8 else 100)]
    heights = [int(sz * 1.5) for _, _, sz in rows]
    PH = sum(heights) + 2 * PAD + (BH + (GAP if rows else 0))
    img = Image.new('RGBA', (PW + 80, PH + 80), (0, 0, 0, 0))
    bx0, by0, bx1, by1 = 40, 40, 40 + PW, 40 + PH
    glow = Image.new('RGBA', img.size, (0, 0, 0, 0))
    ImageDraw.Draw(glow).rounded_rectangle([bx0, by0, bx1, by1], radius=34, outline=(80, 230, 230, 200), width=16)
    img.alpha_composite(glow.filter(ImageFilter.GaussianBlur(14)))
    body = Image.new('RGBA', img.size, (0, 0, 0, 0))
    ImageDraw.Draw(body).rounded_rectangle([bx0, by0, bx1, by1], radius=34, fill=(16, 58, 66, 215), outline=(150, 250, 250, 255), width=4)
    img.alpha_composite(body)
    d = ImageDraw.Draw(img)
    for (cx, cy, sx, sy) in [(bx0 + 22, by0 + 22, 1, 1), (bx1 - 22, by0 + 22, -1, 1), (bx0 + 22, by1 - 22, 1, -1), (bx1 - 22, by1 - 22, -1, -1)]:
        d.line([cx, cy, cx + sx * 70, cy], fill=(150, 250, 250, 255), width=4)
        d.line([cx, cy, cx, cy + sy * 46], fill=(150, 250, 250, 255), width=4)
    ty = by0 + PAD
    cx = (bx0 + bx1) // 2
    for (r, f, sz), h in zip(rows, heights):
        center_text(d, cx, ty + int(sz * 0.15), r, f, (245, 255, 255, 255))
        ty += h
    if btns:
        ty += GAP if rows else 0
        bw = (PW - 2 * PAD + 40 - GAP * (len(btns) - 1)) // len(btns)
        for k, (t, lit) in enumerate(btns):
            x0 = bx0 + PAD - 20 + k * (bw + GAP)
            box = [x0, ty, x0 + bw, ty + BH]
            if lit:
                halo = Image.new('RGBA', img.size, (0, 0, 0, 0))
                ImageDraw.Draw(halo).rounded_rectangle([x0 - 8, ty - 8, x0 + bw + 8, ty + BH + 8], radius=34, fill=(150, 255, 250, 255))
                img.alpha_composite(halo.filter(ImageFilter.GaussianBlur(18)))
            face = Image.new('RGBA', img.size, (0, 0, 0, 0))
            ImageDraw.Draw(face).rounded_rectangle(box, radius=28, fill=(205, 255, 250, 255) if lit else (34, 128, 140, 245), outline=(255, 255, 255, 255) if lit else (170, 255, 250, 255), width=6)
            img.alpha_composite(face)
            sz = 92
            while sz > 48 and ImageDraw.Draw(img).textlength(t, font=font(sz, bold=False)) > bw - 40:
                sz -= 4
            center_text(ImageDraw.Draw(img), x0 + bw // 2, ty + (BH - int(sz * 0.92)) // 2, t, font(sz, bold=False), (8, 44, 52, 255) if lit else (250, 255, 255, 255))
    img.save(out)


def info_bubble(lines, out):
    """轻量侧边信息气泡卡（透明底磨砂深灰圆角卡片，明显区别于系统青蓝全息光幕）：用于手机/电子秤/单据等非系统【必见】侧边叠字。"""
    PW, PAD = 860, 44
    ACCENT_W = 14
    joined = ' '.join(lines)
    if re.search(r'来电', joined):
        accent = (42, 204, 114, 255)
    elif re.search(r'[¥￥$]|元|到账|转账|付款|支付|扣款|余额', joined):
        accent = (242, 178, 52, 255)
    elif re.search(r'^\s*\d{1,2}:\d{2}\s*$', lines[0] if lines else ''):
        accent = (88, 168, 248, 255)
    else:
        accent = (148, 194, 232, 255)
    # 字体：单行或含数字主行用 84 粗体，辅助行用 68 常规体；按最大宽度复用 textbreak_zh 折行防劈词
    max_w = PW - 2 * PAD - ACCENT_W - 26
    probe = ImageDraw.Draw(Image.new('RGBA', (16, 16), (0, 0, 0, 0)))
    rows = []
    for idx, ln in enumerate(lines):
        is_main = (idx == 0) or bool(re.search(r'[¥￥$]\s*\d|\d+(?:\.\d+)?\s*(?:g|克|元|%|％)|\d{1,2}:\d{2}', ln))
        sz = 84 if (len(lines) == 1 or is_main) else 68
        f = font(sz, bold=is_main)
        while sz > 52 and len(wrap(probe, ln, f, max_w)) > 2:
            sz -= 6
            f = font(sz, bold=is_main)
        for r in wrap(probe, ln, f, max_w):
            rows.append((r, f, sz, is_main))
    heights = [int(sz * 1.38) for _, _, sz, _ in rows]
    PH = max(120, sum(heights) + 2 * PAD)
    img = Image.new('RGBA', (PW + 48, PH + 48), (0, 0, 0, 0))
    bx0, by0, bx1, by1 = 24, 24, 24 + PW, 24 + PH
    sh = Image.new('RGBA', img.size, (0, 0, 0, 0))
    ImageDraw.Draw(sh).rounded_rectangle([bx0 + 4, by0 + 8, bx1 + 4, by1 + 8], radius=30, fill=(0, 0, 0, 120))
    img.alpha_composite(sh.filter(ImageFilter.GaussianBlur(10)))
    body = Image.new('RGBA', img.size, (0, 0, 0, 0))
    ImageDraw.Draw(body).rounded_rectangle([bx0, by0, bx1, by1], radius=30, fill=(22, 26, 34, 224), outline=(255, 255, 255, 80), width=3)
    img.alpha_composite(body)
    d = ImageDraw.Draw(img)
    # 左侧竖向主题色条（非全息发光，简洁现代信息卡片）
    d.rounded_rectangle([bx0 + 18, by0 + 22, bx0 + 18 + ACCENT_W, by1 - 22], radius=7, fill=accent)
    tx = bx0 + 18 + ACCENT_W + 24
    ty = by0 + (PH - sum(heights)) // 2
    for (r, f, sz, is_main), h in zip(rows, heights):
        b = d.textbbox((0, 0), r, font=f)
        fill = (255, 255, 255, 255) if is_main else (220, 226, 236, 255)
        d.text((tx - b[0], ty + int(sz * 0.1) - b[1]), r, font=f, fill=fill)
        ty += h
    img.save(out)


if __name__ == '__main__':
    kind, out = sys.argv[1], sys.argv[2]
    lines = [x for x in sys.argv[3:] if x.strip()]
    if not lines:
        sys.exit('没有要写的字')
    if kind not in KINDS:
        sys.exit('kind 只能是 ' + ' / '.join(KINDS))
    os.makedirs(os.path.dirname(os.path.abspath(out)), exist_ok=True)
    {'panel_float': panel_float, 'info_bubble': info_bubble, 'title': title, 'computer': computer, 'app': app, 'phone': phone, 'panel': panel, 'paper': paper, 'lock': lock, 'call': call, 'list': listpage, 'memo': memo, 'sign': sign, 'chat': chat, 'chat_loc': lambda l, o: chat(l, o, card=True), 'location': location, 'chat_me': chat_me, 'reminder': reminder, 'map': map_page, 'map_land': lambda l, o: map_page(l, o, land=True)}[kind](lines, out)
    import json
    with open(out + '.rows.json', 'w', encoding='utf-8') as fh:
        json.dump([{'line': ln, 'rows': LAST_ROWS.get(ln, [ln]), 'size': LAST_SIZE.get(ln, 0), 'canvas_h': H} for ln in lines], fh, ensure_ascii=False)
    print(out)
