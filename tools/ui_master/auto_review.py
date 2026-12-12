# -*- coding: utf-8 -*-
"""UI 母版自动审的折行一项（本机规则，不靠模型）。

用法：python -X utf8 auto_review.py <母版.png>
读合成时写下的 <png>.rows.json，每个断点过 tools/textbreak_zh.py 的 check_breaks
（和字幕同一套断行规则：标点不落行首、不拆数字和量词、不在标点或好切点以外的地方断）。
输出一行 JSON：{"ok": bool, "rows": [...], "problems": [...]}；没有 rows.json 算不过（旧版合成的母版交人工）。
屏幕字逐字对、版式承载物两项走 IC 看图通道（lib/agent/ui-master-autoreview.js），不在这里。
"""
import sys, os, json

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, '..'))
from textbreak_zh import check_breaks  # noqa: E402


def review(png, rows=None):
    problems = []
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
            problems.extend(check_breaks(r.get('rows') or []))
            # 字高（总导 12-12 4-13）：不低于画面高 4%，480p 成片才读得出
            sz, ch = int(r.get('size') or 0), int(r.get('canvas_h') or 1080)
            if sz and sz < ch * 0.04:
                problems.append('字太小：「%s」字高 %d 像素，低于画面高 4%%（%d），480p 成片约 %d 像素读不出' % (str(r.get('line', ''))[:20], sz, round(ch * 0.04), round(sz * 480 / ch)))
    return {'ok': not problems, 'rows': rows or [], 'problems': problems}


if __name__ == '__main__':
    print(json.dumps(review(sys.argv[1]), ensure_ascii=False))
