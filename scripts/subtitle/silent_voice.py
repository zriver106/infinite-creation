"""无台词镜去人声（总导 12-10）：单镜识别出成句人声时，只把那几段的人声去掉，保留环境声，再识别一遍确认。

用法：python silent_voice.py job.json   job = {"clips":[{"key","path","out"}],"model":<whisper .pt>,"language","demucs_lib","demucs_weight"}
输出：stdout 每镜一行 JSON {"key","voice",...}；有人声时把处理后的音轨写到 out（44.1k 双声道 wav）。只读原片，全程用 CPU。
办法：demucs 分出人声再减掉；没有 demucs 时用同一镜没有人声的片段补环境底。
"""
import json
import os
import re
import subprocess
import sys
import types
import wave

os.environ["CUDA_VISIBLE_DEVICES"] = ""
import numpy as np  # noqa: E402
import torch  # noqa: E402

SR = 44100
LP_MIN = -1.5        # 识别置信度：真人声实测 -0.7 / -1.0；whisper 在纯环境声上瞎编的 -3.3 / -4.5
VOCAL_DB = -45.0     # 分离出的人声响过这个才算有人声
FRAME = int(SR * 0.05)
MIN_VOICE = 10       # 一段里响着的帧数（0.5 秒）：点屏、敲击这类短促音效也会被分到人声里，不算
# 只有语气声（笑、叹气、哼）不算说话，留着
INTERJ = re.compile(r"^(?:[啊呃嗯哦喔噢呵哈嘿嘻唉哎诶欸呀哇呜哼嘶噗咳呼唔\W_]|\b(?:wo+w|o+h+|a+h+|u+h+|u+m+|h+m+|m{2,}|s*h{2,}|phew|hu+h|ha+|he+y)\b)*$", re.I)


# whisper 在非人声上常编出的话（和 audio-qa.js 的 WHISPER_HALLUCINATION 同类）
FAKE = re.compile(r"优优独播剧场|YoYo Television|字幕由.{0,12}提供|字幕志愿者|点赞|订阅|明镜|Amara|(?:谢谢|感谢)(?:观看|收看)|^\W*thank(?:s| you)\b.{0,20}$", re.I)


def load_audio(p):
    b = subprocess.run(["ffmpeg", "-v", "error", "-i", p, "-vn", "-ac", "2", "-ar", str(SR), "-f", "f32le", "-"], check=True, stdout=subprocess.PIPE).stdout
    return np.frombuffer(b, np.float32).reshape(-1, 2).T.copy()


def to16k(x):
    b = subprocess.run(["ffmpeg", "-v", "error", "-f", "f32le", "-ac", "2", "-ar", str(SR), "-i", "-", "-ac", "1", "-ar", "16000", "-f", "f32le", "-"],
                       input=x.T.astype("<f4").tobytes(), check=True, stdout=subprocess.PIPE).stdout
    return np.frombuffer(b, np.float32).copy()


def load_separator(lib, weight):
    if not (lib and weight and os.path.isdir(lib) and os.path.isfile(weight)):
        return None
    sys.path.insert(0, lib)
    for n in ("torchaudio", "lameenc"):   # demucs 只在读写文件时用到，这里不用
        sys.modules.setdefault(n, types.ModuleType(n))
    from demucs.apply import apply_model
    from demucs.states import load_model
    m = load_model(torch.load(weight, map_location="cpu", weights_only=False)).cpu().eval()   # 官方 htdemucs 权重，本机文件
    vi = m.sources.index("vocals")

    def sep(x):
        w = torch.from_numpy(x.copy()); ref = w.mean(0); mu, sd = ref.mean(), ref.std() + 1e-8
        with torch.inference_mode():
            return (apply_model(m, ((w - mu) / sd)[None], device="cpu", shifts=0, split=True, overlap=0.25)[0] * sd + mu)[vi].numpy()
    return sep


def frames_db(v):
    n = v.shape[1] // FRAME
    f = v[:, : n * FRAME].reshape(v.shape[0], n, FRAME)
    return 20 * np.log10(np.sqrt((f ** 2).mean(axis=(0, 2))) + 1e-6)


def runs(mask, gap):
    out = []
    for i in np.flatnonzero(mask):
        if out and i - out[-1][1] <= gap:
            out[-1][1] = i + 1
        else:
            out.append([i, i + 1])
    return out


def voice_runs(v):
    m = frames_db(v) > VOCAL_DB
    return [(a * FRAME / SR, b * FRAME / SR) for a, b in runs(m, 8) if m[a:b].sum() >= MIN_VOICE]


def merge(iv):
    out = []
    for a, b in sorted(iv):
        if out and a <= out[-1][1]:
            out[-1][1] = max(out[-1][1], b)
        else:
            out.append([a, b])
    return out


def find_windows(segs, dur, vocals=None, pad=0.15):
    """要去掉的时间窗（秒）。有分离结果：和识别出的话重叠的人声段；没有：识别段本身。"""
    if vocals is None:
        iv = [(s["start"], s["end"]) for s in segs]
    else:
        iv = [(a, b) for a, b in voice_runs(vocals) if any(min(b, s["end"]) - max(a, s["start"]) > 0.05 for s in segs)]
    return [[round(a, 2), round(b, 2)] for a, b in merge([(max(0.0, a - pad), min(dur, b + pad)) for a, b in iv])]


def envelope(n, wins, fade=0.03):
    g = np.zeros(n, np.float32); k = int(fade * SR)
    for a, b in wins:
        i, j = int(a * SR), min(n, int(b * SR))
        w = np.ones(j - i, np.float32); m = min(k, (j - i) // 2)
        if m:
            r = np.linspace(0, 1, m, dtype=np.float32)
            if i > 0:
                w[:m] = r
            if j < n:
                w[-m:] = r[::-1]
        g[i:j] = np.maximum(g[i:j], w)
    return g


def ambience_bed(x, wins, need=0.6, xf=0.05):
    """同一镜里最长的一段没有人声的声音，首尾淡接铺满整镜；找不到返回 None。"""
    n = x.shape[1]; cur = 0; free = []
    for a, b in wins + [[n / SR, n / SR]]:
        free.append((cur, int(a * SR))); cur = int(b * SR)
    i, j = max(free, key=lambda r: r[1] - r[0])
    if j - i < need * SR:
        return None
    src = x[:, i:j]; k = int(xf * SR); hop = src.shape[1] - k
    r = np.linspace(0, 1, k, dtype=np.float32); win = np.ones(src.shape[1], np.float32); win[:k] = np.sqrt(r); win[-k:] = np.sqrt(1 - r)
    bed = np.zeros((2, n + src.shape[1] + hop), np.float32)
    for p in range(0, n + k, hop):
        bed[:, p:p + src.shape[1]] += src * win
    return bed[:, k:k + n]


def confirm(v, wins, asr):
    """只听分离出的人声再识别一次：是一句话才去；叹气、喘气、笑声留着。返回 (要去的窗, 有没有拿不准的)。"""
    keep = []; unsure = False
    for a, b in wins:
        t = [s["text"] for s in asr(v[:, max(0, int((a - 0.15) * SR)):int((b + 0.15) * SR)]) if s["lp"] >= LP_MIN and not INTERJ.match(s["text"])]
        if any(not FAKE.search(z) for z in t):
            keep.append([a, b])
        elif t:
            unsure = True
    return keep, unsure


def process(x, asr, sep):
    """返回 (报告, 处理后的音轨或 None)。asr(x) → [{start,end,text,lp}]，sep(x) → 人声或 None。"""
    dur = x.shape[1] / SR
    speech = lambda a: [s for s in asr(a) if s["lp"] >= LP_MIN and s["start"] < dur - 0.05 and not INTERJ.match(s["text"])]  # noqa: E731
    v = sep(x) if sep else None
    if v is not None and not voice_runs(v):
        return {"voice": False, "separated": True}, None
    segs = speech(x); wins = find_windows(segs, dur, v) if segs else []
    unsure = False
    if v is not None and wins:
        wins, unsure = confirm(v, wins, asr)
    if not wins:
        return {"voice": False, "separated": v is not None, **({"unsure": True} if unsure else {})}, None
    g = envelope(x.shape[1], wins)
    rep = {"voice": True, "separated": v is not None, "heard": segs, "removed": wins}
    if v is not None:
        rep["method"] = "demucs 分离人声"; y = x - v * g
    else:
        bed = ambience_bed(x, wins)
        if bed is None:
            return {**rep, "method": "", "clean": False, "note": "没有人声分离，同一镜里也没有够长的环境声可补"}, None
        rep["method"] = "同镜环境声补底"; y = x * (1 - g) + bed * g
    left = speech(y)
    if v is not None and left:   # 再分一次：识别出的地方确实还有人声才算没去干净
        v2 = sep(y); ok = confirm(v2, find_windows(left, dur, v2), asr)[0]
        left = [s for s in left if any(min(b, s["end"]) > max(a, s["start"]) for a, b in ok)]
    rep["after"] = left; rep["clean"] = not left
    return rep, y


def main():
    sys.stdout.reconfigure(encoding="utf-8")
    with open(sys.argv[1], encoding="utf-8") as f:
        job = json.load(f)
    torch.set_num_threads(max(1, min(6, (os.cpu_count() or 4) // 2)))
    note = ""
    try:
        sep = load_separator(job.get("demucs_lib"), job.get("demucs_weight"))
    except Exception as e:  # noqa: BLE001
        sep = None; note = "人声分离起不来，改用环境声补底：%s" % e
    model = None

    def asr(x):
        nonlocal model
        if model is None:
            import whisper
            model = whisper.load_model(job["model"], device="cpu")
        kw = {} if job.get("language") in (None, "", "auto") else {"language": job["language"]}
        r = model.transcribe(to16k(x), fp16=False, verbose=None, temperature=0.0, condition_on_previous_text=False, **kw)   # 固定温度：同一条片每次结果一样
        return [{"start": round(float(s["start"]), 2), "end": round(float(s["end"]), 2), "text": s["text"].strip(), "lp": round(float(s["avg_logprob"]), 2)} for s in r["segments"] if s["text"].strip()]

    for c in job["clips"]:
        try:
            rep, y = process(load_audio(c["path"]), asr, sep)
            if y is not None:
                with wave.open(c["out"], "wb") as h:
                    h.setnchannels(2); h.setsampwidth(2); h.setframerate(SR)
                    h.writeframes((np.clip(y.T, -1, 1) * 32767).astype("<i2").tobytes())
            if note:
                rep["note"] = (rep.get("note", "") + " " + note).strip()
        except Exception as e:  # noqa: BLE001
            rep = {"error": str(e)[-300:]}
        print(json.dumps({"key": c["key"], **rep}, ensure_ascii=False), flush=True)


if __name__ == "__main__":
    main()
