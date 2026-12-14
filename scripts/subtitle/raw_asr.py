"""交付前音轨核对专用的原始识别（总导 12-04，EP1–30 审查 P11）。

只给 lib/core/audio-qa.js 比对用：输出 whisper 原始分段（不对齐剧本），找重复、缺句、分镜外的人声。
**不得用来出字幕**——字幕仍只走 transcribe.py（强制剧本对齐，字以 dialogue 为准）。
用法：python raw_asr.py audio.wav --model <.pt> [--language zh] [--device cpu|cuda]
输出：stdout 一行 JSON {"segments":[{"start":秒,"end":秒,"text":"…"}]}；失败时非 0 退出并在 stderr 写原因。
"""
import argparse
import json
import sys


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("audio")
    ap.add_argument("--model", required=True)
    ap.add_argument("--language", default="auto")
    ap.add_argument("--device", default="")
    # 本剧专有名词（人名、地名、系统用语），只放词不放台词（总导 12-14：唐知夏听成唐之下）
    ap.add_argument("--prompt", default="")
    a = ap.parse_args()
    import whisper
    kw = {"device": a.device} if a.device in ("cpu", "cuda") else {}
    model = whisper.load_model(a.model, **kw)
    # 静音、底噪段不让上一段文字带着往下编（12-13 9-6：7 秒无台词镜听出 28 秒外语乱语）
    tk = {"verbose": None, "condition_on_previous_text": False}
    if a.language and a.language != "auto":
        tk["language"] = a.language
    if a.prompt:
        tk["initial_prompt"] = a.prompt
    if a.device == "cpu":
        tk["fp16"] = False
    result = model.transcribe(a.audio, **tk)
    segs = result.get("segments") if isinstance(result, dict) else list(result)
    out = []
    for s in segs or []:
        t = str(s.get("text", "")).strip()
        # whisper 自己的判定：没人声的概率高且置信低、或重复成串（压缩比高），是编出来的字
        nsp = float(s.get("no_speech_prob", 0) or 0); lp = float(s.get("avg_logprob", 0) or 0); cr = float(s.get("compression_ratio", 0) or 0)
        if (nsp > 0.6 and lp < -1.0) or cr > 2.4 or lp < -1.5:
            continue
        if t and float(s["end"]) > float(s["start"]):
            out.append({"start": round(float(s["start"]), 2), "end": round(float(s["end"]), 2), "text": t})
    sys.stdout.write(json.dumps({"segments": out}, ensure_ascii=False) + "\n")


if __name__ == "__main__":
    try:
        main()
    except Exception as e:  # noqa: BLE001
        sys.stderr.write("raw_asr 失败：%s\n" % e)
        sys.exit(1)
