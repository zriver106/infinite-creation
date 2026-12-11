"""第二个识别（faster-whisper large-v3，本机已有的模型，不下载）：和字幕用的 turbo 互相印证，两个都听出话才算有人声。

用法：python second_asr.py <模型目录> <语言|auto> a.wav b.mp4 ...   每个文件一行 JSON {"i","segments":[{start,end,text,lp}]}。用 CPU。
"""
import json
import os
import subprocess
import sys

os.environ["CUDA_VISIBLE_DEVICES"] = ""
os.environ["HF_HUB_OFFLINE"] = "1"


def load(p):   # 直接喂数组：faster-whisper 自带的解码依赖 PyAV 版本，本机对不上
    import numpy as np
    b = subprocess.run(["ffmpeg", "-v", "error", "-i", p, "-vn", "-ac", "1", "-ar", "16000", "-f", "f32le", "-"], check=True, stdout=subprocess.PIPE).stdout
    return np.frombuffer(b, np.float32)


def main():
    sys.stdout.reconfigure(encoding="utf-8")
    from faster_whisper import WhisperModel
    m = WhisperModel(sys.argv[1], device="cpu", compute_type="int8", cpu_threads=max(1, min(8, (os.cpu_count() or 4) // 2)), local_files_only=True)
    lang = None if sys.argv[2] in ("", "auto") else sys.argv[2]
    for i, p in enumerate(sys.argv[3:]):
        seg, _ = m.transcribe(load(p), language=lang, temperature=0.0, condition_on_previous_text=False)
        print(json.dumps({"i": i, "segments": [{"start": round(s.start, 2), "end": round(s.end, 2), "text": s.text.strip(), "lp": round(s.avg_logprob, 2)} for s in seg if s.text.strip()]}, ensure_ascii=False), flush=True)


if __name__ == "__main__":
    main()
