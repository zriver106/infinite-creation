# -*- coding: utf-8 -*-
"""UI 母版自动审（12-12 总导：人工审母版是无人值守的卡点）。

用法：python -X utf8 auto_review.py <母版.png> <line1> [line2 ...]
输出一行 JSON：{"ok": bool, "ocr": [...], "rows": [...], "problems": [...]}
两项都过才 ok：
1. 逐字比对：Windows 自带 OCR（ocr_win.ps1，zh-Hans-CN）认出来的字，去掉空白和标点后，和要上屏的字完全一致
   （图标认成的零星字符、不在原文里的行不算；原文里有、图上认不出或认错的字都算不过）。
2. 折行：合成时写下的 <png>.rows.json 里每个断点都过 tools/textbreak_zh.py 的 check_breaks
   （标点不落行首、不拆数字和量词、不在标点或好切点以外的地方断）。
任何一步出错（OCR 不可用、没有 rows.json）都算不过，交人工审。
"""
import sys, os, json, re, subprocess, tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, '..'))
from textbreak_zh import check_breaks  # noqa: E402

PUNCT = re.compile(r'[\s　，、；：。！？…—,;:!?.·「」『』“”"\'‘’（）()《》【】\[\]~～\-]')


def norm(s):
    s = str(s or '')
    s = s.translate({ord(a): ord(b) for a, b in zip('０１２３４５６７８９', '0123456789')})
    return PUNCT.sub('', s)


def ocr(png):
    fd, out = tempfile.mkstemp(suffix='.txt'); os.close(fd)
    try:
        subprocess.run(['powershell', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', os.path.join(HERE, 'ocr_win.ps1'), '-Image', png, '-Out', out],
                       check=True, capture_output=True, timeout=60)
        with open(out, encoding='utf-8') as fh:
            return [x for x in fh.read().splitlines() if x.strip()]
    finally:
        try: os.remove(out)
        except OSError: pass


def review(png, lines, ocr_lines=None, rows=None):
    problems = []
    want = ''.join(norm(x) for x in lines)
    try:
        got_lines = ocr(png) if ocr_lines is None else ocr_lines
    except Exception as e:  # noqa: BLE001
        return {'ok': False, 'ocr': [], 'rows': [], 'problems': ['OCR 没跑成：' + str(e)[:120]]}
    kept = [norm(x) for x in got_lines if norm(x) and norm(x) in want]
    got = ''.join(kept)
    if got != want:
        problems.append('屏幕字和原文对不上：认出「%s」，应为「%s」' % (got, want))
    if rows is None:
        try:
            with open(png + '.rows.json', encoding='utf-8') as fh:
                rows = json.load(fh)
        except Exception:  # noqa: BLE001
            rows = None
    if rows is None:
        problems.append('没有合成折行记录（rows.json），查不了折行')
    else:
        for r in rows:
            for p in check_breaks(r.get('rows') or []):
                problems.append('折行：' + p)
    return {'ok': not problems, 'ocr': got_lines, 'rows': rows or [], 'problems': problems}


if __name__ == '__main__':
    png = sys.argv[1]
    lines = [x for x in sys.argv[2:] if x.strip()]
    print(json.dumps(review(png, lines), ensure_ascii=False))
