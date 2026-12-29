"""无台词镜去人声（总导 12-10）：单镜识别出成句人声时，只把那几段的人声去掉，保留环境声，再识别一遍确认。

用法：python silent_voice.py job.json   job = {"clips":[{"key","path","out"}],"model":<whisper .pt>,"language","demucs_lib","demucs_weight",
      "second":{"python","script","model","language"}}   second=第二个识别（second_asr.py），两个都听出成句的话才去；没有就一律不去
输出：stdout 每镜一行 JSON {"key","voice",...}；有人声时把处理后的音轨写到 out（44.1k 双声道 wav）。只读原片，全程用 CPU。
办法：demucs 分出人声再减掉；没有 demucs 时用同一镜没有人声的片段补环境底。
"""
import json
import os
import re
import subprocess
import sys
import tempfile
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
INTERJ = re.compile(r"^(?:[啊呃嗯哦喔噢呵哈嘿嘻唉哎诶欸呀哇呜哼嘶噗咳呼唔噓嘘\W_]|\b(?:wo+w|o+h+|a+h+|u+h+|u+m+|h+m+|m{2,}|s*h{2,}|phew|sigh|gasp|hu+h|ha+|he+y)\b)*$", re.I)
EXCL_DB = -20.0      # 分离人声峰值响过此值的明确多音节惊呼（如「哎呀」「哇哦」）交由双模型复核，防漏掉响亮幻觉喊叫（EP15 #29）
EXCL_CHARS = r"[哎唉诶欸哇啊哦喔噢呀哟塞豁]"
EXCL_ONLY = re.compile(r"^" + EXCL_CHARS + r"[\W_" + EXCL_CHARS[1:-1] + r"]*$")


def peak_db_of(v):
    if v is None or v.shape[1] < FRAME:
        return None
    return float(frames_db(v).max())


def is_loud_excl(text, peak_db):
    if peak_db is None or peak_db <= EXCL_DB:
        return False
    t = str(text or "")
    return bool(EXCL_ONLY.match(t)) and len(set(re.findall(EXCL_CHARS, t))) >= 2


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


def pad_windows(iv, dur, pad=0.15):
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


def drop_loops(segs):
    """同一句话按固定间隔重复 3 次以上：whisper 在没有人声的地方打转编出来的，整串不要（第8章第5镜每 2 秒一句「我可以做的」）。"""
    norm = lambda t: re.sub(r"\W+", "", t).lower()  # noqa: E731
    out = []; i = 0
    while i < len(segs):
        j = i + 1; step = None
        while j < len(segs) and norm(segs[j]["text"]) == norm(segs[i]["text"]):
            d = segs[j]["start"] - segs[j - 1]["start"]
            if step is not None and abs(d - step) > 0.15:
                break
            step = d; j += 1
        if j - i < 3:
            out += segs[i:j]
        i = j
    return out


def cut(x, a, b, pad=0.15):
    return x[:, max(0, int((a - pad) * SR)):int((b + pad) * SR)]


def is_speech(segs, peak_db=None):
    return any(
        s["lp"] >= LP_MIN
        and not FAKE.search(s["text"])
        and (not INTERJ.match(s["text"]) or is_loud_excl(s["text"], peak_db))
        for s in drop_loops(segs)
    )


def write_wav(p, y):
    with wave.open(p, "wb") as h:
        h.setnchannels(2); h.setsampwidth(2); h.setframerate(SR)
        h.writeframes((np.clip(y.T, -1, 1) * 32767).astype("<i2").tobytes())


def make_second(o):
    """第二个识别：在它自己的 python 里跑。传几段声音，返回每段的识别结果。"""
    if not (o and o.get("model") and os.path.isdir(o["model"])):
        return None

    def second(parts):
        with tempfile.TemporaryDirectory(prefix="ic-second-") as d:
            fs = [os.path.join(d, "%d.wav" % i) for i in range(len(parts))]
            for f, y in zip(fs, parts):
                write_wav(f, y)
            env = {k: v for k, v in os.environ.items() if k not in ("PYTHONHOME", "PYTHONPATH", "VIRTUAL_ENV")}
            r = subprocess.run([o["python"], o["script"], o["model"], o.get("language") or "zh"] + fs, capture_output=True, env=env, timeout=900)
            if r.returncode:
                raise RuntimeError("第二个识别没跑起来：" + r.stderr.decode("utf8", "ignore")[-200:])
            got = {z["i"]: z["segments"] for z in map(json.loads, r.stdout.decode("utf8").splitlines())}
            return [got[i] for i in range(len(parts))]
    return second


def confirm(v, wins, asr):
    """每段分离出的人声单独识别：是一句话（或响亮多音节惊呼）才去；轻叹、喘气、笑声留着。返回 (要去的窗, 听到的话, 有没有拿不准的)。"""
    keep = []; heard = []; unsure = False
    for a, b in wins:
        clip = cut(v, a, b, 0)
        pk = peak_db_of(clip)
        segs = drop_loops(asr(clip))
        t = [s for s in segs if s["lp"] >= LP_MIN and (not INTERJ.match(s["text"]) or is_loud_excl(s["text"], pk))]
        if is_speech(segs, pk):
            keep.append([a, b]); heard += [{**s, "start": round(a + s["start"], 2), "end": round(min(b, a + s["end"]), 2)} for s in t]
        elif t:
            unsure = True
    return keep, heard, unsure


def process(x, asr, sep, second=None):
    """返回 (报告, 处理后的音轨或 None)。asr(x) → [{start,end,text,lp}]，sep(x) → 人声或 None，second([x…]) → 每段的识别结果。

    有人声分离：只认分离出的人声段，不看整镜识别——整镜识别会把叹气、音效编成话，也会让编的话盖住真人声。
    """
    dur = x.shape[1] / SR; unsure = False
    v = sep(x) if sep else None
    if v is not None:
        wins, segs, unsure = confirm(v, pad_windows(voice_runs(v), dur), asr)
    else:
        segs = [s for s in drop_loops(asr(x)) if s["start"] < dur - 0.05 and is_speech([s])]
        wins = pad_windows([(s["start"], s["end"]) for s in segs], dur)
    if not wins:
        return {"voice": False, "separated": v is not None, **({"unsure": True} if unsure else {})}, None
    # 第二个识别也听出成句的话才去；只有一个听到、或第二个起不来，都留原音、写进报告
    one = []; err = ""
    try:
        if second is None:
            raise RuntimeError("第二个识别没装")
        parts = [cut(v if v is not None else x, a, b, 0) for a, b in wins]
        pks = [peak_db_of(p) if v is not None else None for p in parts]
        got = second(parts)
        one = [{"at": w, "second": " ".join(s["text"] for s in t)} for w, t, pk in zip(wins, got, pks) if not is_speech(t, pk)]
        wins = [w for w, t, pk in zip(wins, got, pks) if is_speech(t, pk)]
    except Exception as e:  # noqa: BLE001
        err = str(e)[-300:]; wins, one = [], [{"at": w} for w in wins]
    if not wins:
        return {"voice": False, "separated": v is not None, "unsure": True, "heard": segs, "one_model": one,
                "note": err or "只有一个识别听到人声，保留原音", **({"retry": True} if err else {})}, None
    g = envelope(x.shape[1], wins)
    rep = {"voice": True, "separated": v is not None, "heard": segs, "removed": wins, **({"one_model": one} if one else {})}
    if v is not None:
        rep["method"] = "demucs 分离人声"; y = x - v * g
        v2 = sep(y); left = confirm(v2, pad_windows(voice_runs(v2), dur), asr)[1]   # 再分一次，看还剩不剩话
        left = [s for s in left if any(min(b, s["end"]) > max(a, s["start"]) for a, b in wins)]
    else:
        bed = ambience_bed(x, wins)
        if bed is None:
            return {**rep, "method": "", "clean": False, "note": "没有人声分离，同一镜里也没有够长的环境声可补"}, None
        rep["method"] = "同镜环境声补底"; y = x * (1 - g) + bed * g
        left = [s for s in drop_loops(asr(y)) if s["start"] < dur - 0.05 and is_speech([s])]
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

    second = make_second(job.get("second"))
    for c in job["clips"]:
        try:
            rep, y = process(load_audio(c["path"]), asr, sep, second)
            if y is not None:
                write_wav(c["out"], y)
            if note:
                rep["note"] = (rep.get("note", "") + " " + note).strip()
        except Exception as e:  # noqa: BLE001
            rep = {"error": str(e)[-300:]}
        print(json.dumps({"key": c["key"], **rep}, ensure_ascii=False), flush=True)


if __name__ == "__main__":
    main()
