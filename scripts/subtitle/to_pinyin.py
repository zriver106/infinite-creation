"""交付前音轨核对：把台词和听写转成不带声调的拼音，同音字按一致比（Andy 12-14 批装 pypinyin）。
用法：stdin 一行 JSON 字符串数组；stdout 一行 JSON：每个字符串一个音节数组（非汉字逐字原样）。
没装 pypinyin 时输出 {"error": "..."}，调用方按原样只比字。
"""
import json
import sys


def main():
    try:
        from pypinyin import lazy_pinyin
    except Exception as e:  # noqa: BLE001
        print(json.dumps({"error": "pypinyin 未安装：" + str(e)}, ensure_ascii=False))
        return
    texts = json.loads(sys.stdin.buffer.read().decode("utf-8") or "[]")
    out = [lazy_pinyin(str(t), errors=lambda x: list(x)) for t in texts]
    sys.stdout.buffer.write(json.dumps(out, ensure_ascii=False).encode("utf-8"))


if __name__ == "__main__":
    main()
