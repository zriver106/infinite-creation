# -*- coding: utf-8 -*-
"""中文断行规则（字幕切屏、UI 母版折行共用一套，12-12 总导：类 12 字幕断词和母版折行是同一类）。

没有分词库，用几条通用边界：
- 不拆词：数字中间、数字和后面的量词之间（「两｜盆」）、「一」之后、「一X不Y」「不X不Y」这类四字格内部、引号和括号里面都不切；
- 好切点：标点之后最好；其次语气词和「的了着过」之后、介词和代词之前；
- 标点不落行首（句号、逗号、右引号这些留在上一行末尾）。
字幕用 hard_split_count（按字数）；母版用 break_lines（按画面宽度，传 fits 判断一行放不放得下）。
check_breaks 给自动审用：每个断点都在标点后或好切点上才算过，否则当疑似拆词交人看。
"""

AFTER_OK = '的了着过完吧呢啊吗哦呀嘛啦么'
BEFORE_OK = '给把被跟和对向在从让叫我你他她它咱您就才都也还又再而但却可'
# 常见动作动词开头也是词界（「回家｜拿爷爷的书」，12-12 29-18 自动审当成拆词）
VERB_START = '拿回去来找买看带送接取放问打开关'
NUM = '0123456789０１２３４５６７８９零一二三四五六七八九十百千万亿两.,'
PUNCT_AFTER = '，、；：。！？…—,;:!?'
NO_LINE_START = PUNCT_AFTER + '）」』”’)]》%％'
OPEN_Q = '「“"（(《『'
CLOSE_Q = '」”"）)》』'
FOUR = (('一', '不'), ('不', '不'), ('有', '有'), ('越', '越'), ('没', '没'), ('一', '一'))
# 高频不可拆双字词（防「继｜续」「已｜经」「系｜统」等词中劈断，与 lib/core/srt-wrap.js 同口径）
NO_SPLIT_WORDS = frozenset((
    '继续', '已经', '可以', '立刻', '立即', '马上', '系统', '交易', '现在', '突然', '其实', '一定', '直接', '刚刚',
    '开始', '结束', '完成', '确定', '取消', '准备', '需要', '应该', '可能', '必须', '以为', '知道', '觉得', '明白',
    '清楚', '看见', '听到', '说话', '手机', '电脑', '方案', '老板', '同事', '公司', '东西', '问题', '事情', '时候',
    '地方', '时间', '今天', '明天', '昨天', '晚上', '中午', '上午', '下午', '刚才', '以后', '之前', '然后', '因为',
    '所以', '但是', '不过', '虽然', '如果', '只要', '只有', '还是', '或者', '而且', '并且', '不是', '没有', '不要',
    '不能', '不会', '怎么', '什么', '哪里', '这里', '那里', '自己', '大家', '别人', '一起', '一下', '一点', '一直',
    '一样', '一边', '一般', '本来', '原来', '果然', '居然', '竟然', '肯定', '当然', '确实', '实在', '真的', '完全',
    '根本', '非常', '特别', '稍微', '有点', '多少', '几个', '所有', '全部', '任何', '每个', '其他', '另外', '此外',
    '于是', '终于', '差点', '顺便', '赶紧', '连忙', '慢慢', '轻轻', '悄悄', '明明', '偏偏', '反正', '毕竟', '到底',
    '难道', '恐怕', '大概', '也许', '似乎', '好像', '简直', '幸亏', '难怪', '至少', '最多', '左右', '上下', '前后',
    '里面', '外面', '旁边', '对面', '中间', '附近', '周围', '视频', '记录', '付款', '支付', '转账', '到账', '余额',
    '银行', '金额', '价格', '金条', '金砖', '玫瑰', '海鲜', '自助', '外卖', '盖浇', '肥肠', '办公', '工位', '走廊',
    '电梯', '酒店', '餐厅', '经理', '客户', '朋友', '同学', '医生', '警察', '民警', '司机', '主管', '保镖', '保安',
    '服务', '人员', '工作', '上班', '加班', '下班', '吃饭', '喝酒', '开车', '走路', '回头', '转身', '抬头', '低头',
    '伸手', '点头', '摇头', '微笑', '冷笑', '苦笑', '尴尬', '生气', '高兴', '开心', '难过', '紧张', '害怕', '担心',
    '放心', '小心', '注意', '帮忙', '谢谢', '客气', '意思', '关系', '名字', '电话', '号码', '消息', '短信', '来电',
    '冷却', '物品', '宿主', '主人', '效劳', '激活', '打开', '关闭', '删除', '保存', '确认', '拒绝', '同意', '接受',
))


def is_cjk(ch):
    return '一' <= ch <= '鿿'


def bad_cut(chars, i):
    """在 chars[i] 和 chars[i+1] 之间切是否会拆词。"""
    a, b = chars[i], chars[i + 1]
    if a + b in NO_SPLIT_WORDS:
        return True
    if a in NUM and b in NUM:
        return True
    if a in NUM and a not in '.,' and is_cjk(b) and b not in PUNCT_AFTER and b not in BEFORE_OK and b not in AFTER_OK:
        return True                                  # 数字和量词、单位之间（两盆、三点、八百万元）；后面是代词介词、语气词的不算
    if a in '块元毛角点' and b in NUM:
        return True                                  # 「块五」「点五」这类金额、小数读法
    if a == '一':
        return True
    if is_cjk(a) and a == b:
        return True                                  # 叠字是一个词（爷爷、妈妈、刚刚、慢慢），12-12 29-18「拿爷｜爷」
    if i >= 1 and chars[i - 1] in NUM and a in ':：' and b in NUM:
        return True                                  # 时刻「10:00」冒号后不切（12-12 15-15「10:｜00」）
    if a in NUM and b in ':：' and i + 2 < len(chars) and chars[i + 2] in NUM:
        return True
    for j in range(max(0, i - 2), i + 1):
        if j + 3 < len(chars) and j < i + 1 <= j + 3 and (chars[j], chars[j + 2]) in FOUR:
            return True
    depth = 0
    for c in chars[:i + 1]:
        if c in OPEN_Q:
            depth += 1
        elif c in CLOSE_Q:
            depth = max(0, depth - 1)
    return depth > 0


def good_cut(chars, i):
    """切在 chars[i] 后面是好切点：标点后，或语气词之后、介词代词之前。"""
    a, b = chars[i], chars[i + 1]
    # 空格本身就是词界（12-12 15-2「到账 ｜1,000,000.00元」标签和金额之间断，被当成拆词）
    return (a in PUNCT_AFTER or a in CLOSE_Q or a in AFTER_OK or b in BEFORE_OK or a.isspace() or b.isspace()
            or (b in VERB_START and is_cjk(a) and a != b and a not in NUM))


def _legal(chars, i):
    return chars[i + 1] not in NO_LINE_START and not bad_cut(chars, i)


def break_lines(text, fits):
    """按宽度折行。fits(s) 判断 s 一行放不放得下。返回行列表。"""
    s = str(text or '')
    if not s or fits(s):
        return [s] if s else []
    out = []
    chars = list(s)
    while chars and not fits(''.join(chars)):
        # 这一行最多放几个字
        cap = 0
        while cap < len(chars) and fits(''.join(chars[:cap + 1])):
            cap += 1
        cap = max(cap, 1)
        n_lines = -(-len(chars) // cap)
        ideal = len(chars) / n_lines
        best, best_score = -1, None
        for relax in (0, 1, 2):          # 0 全守；1 放开拆词（不放开行首标点）；2 都放开
            for i in range(cap - 1, -1, -1):
                if i + 1 >= len(chars):
                    continue
                if len(chars) - (i + 1) > cap * (n_lines - 1) and relax == 0:
                    continue                 # 剩下的放不进最少行数，不为好切点多折一行
                if relax < 2 and chars[i + 1] in NO_LINE_START:
                    continue
                if relax < 1 and bad_cut(chars, i):
                    continue
                score = abs((i + 1) - ideal)
                if chars[i] in PUNCT_AFTER or chars[i] in CLOSE_Q or chars[i].isspace():
                    score -= cap
                elif good_cut(chars, i):
                    score -= 3
                if best_score is None or score < best_score:
                    best, best_score = i, score
            if best >= 0:
                break
        if best < 0:
            best = cap - 1
        out.append(''.join(chars[:best + 1]))
        chars = chars[best + 1:]
    if chars:
        out.append(''.join(chars))
    return out


def check_breaks(lines):
    """自动审用：折好的几行里，每个断点都要在标点后或好切点上，下一行不能以标点开头。
    返回问题列表（空 = 过）。"""
    probs = []
    rows = [str(x) for x in lines if str(x).strip()]
    for k in range(len(rows) - 1):
        a, b = rows[k], rows[k + 1]
        chars = list(a + b)
        i = len(a) - 1
        if b[:1] in NO_LINE_START:
            probs.append('第%d行开头是标点「%s」' % (k + 2, b[:1]))
        elif bad_cut(chars, i):
            probs.append('「%s｜%s」拆开了词' % (a[-2:], b[:2]))
        elif not good_cut(chars, i):
            probs.append('「%s｜%s」不是在标点后断的，疑似拆词' % (a[-2:], b[:2]))
    return probs
