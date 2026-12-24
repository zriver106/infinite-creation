# -*- coding: utf-8 -*-
"""本地流式 GPU AI 超分（Real-ESRGAN / spandrel + ffmpeg 双管道，零临时 PNG）。

用法示例：
  python tools/local_upscale.py --input in.mp4 --output out.mp4 --width 1920 --height 1080 \
    --model C:/tmp_infinite_creation/tools/upscale/models/realesr-general-x4v3.pth \
    --wdn C:/tmp_infinite_creation/tools/upscale/models/realesr-general-wdn-x4v3.pth \
    --denoise 0.35 --batch 2 --tile 640 --device cuda --fp16
"""
import argparse
import json
import math
import os
import subprocess
import sys
import threading
import time

if sys.stdout:
    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except Exception:
        pass
if sys.stderr:
    try:
        sys.stderr.reconfigure(encoding="utf-8")
    except Exception:
        pass


def emit_progress(done, total, started):
    elapsed = max(1e-6, time.monotonic() - started)
    fps = done / elapsed
    prog = min(1.0, done / total) if total > 0 else 0.0
    line = json.dumps(
        {
            "progress": round(prog, 4),
            "done": int(done),
            "total": int(total),
            "fps": round(fps, 2),
        },
        ensure_ascii=False,
    )
    sys.stderr.write(line + "\n")
    sys.stderr.flush()


def probe_video(input_path):
    cmd = [
        "ffprobe",
        "-v",
        "error",
        "-select_streams",
        "v:0",
        "-show_entries",
        "stream=width,height,r_frame_rate,nb_frames,duration",
        "-show_entries",
        "format=duration",
        "-of",
        "json",
        input_path,
    ]
    out = subprocess.check_output(cmd, stderr=subprocess.PIPE)
    data = json.loads(out.decode("utf-8", errors="replace"))
    streams = data.get("streams") or []
    if not streams:
        raise RuntimeError("输入视频缺少视频流：" + input_path)
    s = streams[0]
    w = int(s.get("width") or 0)
    h = int(s.get("height") or 0)
    if w <= 0 or h <= 0:
        raise RuntimeError(f"无法读取输入视频宽高：{w}x{h}")
    fps_str = str(s.get("r_frame_rate") or "24/1").strip()
    parts = fps_str.split("/")
    try:
        num = float(parts[0])
        den = float(parts[1]) if len(parts) > 1 else 1.0
        fps_val = num / den if den > 0 else 24.0
    except Exception:
        fps_str = "24/1"
        fps_val = 24.0
    if fps_val <= 0 or not math.isfinite(fps_val):
        fps_str = "24/1"
        fps_val = 24.0
    nb = 0
    try:
        nb = int(s.get("nb_frames") or 0)
    except Exception:
        nb = 0
    dur = 0.0
    for cand in (s.get("duration"), (data.get("format") or {}).get("duration")):
        try:
            v = float(cand)
            if v > 0 and math.isfinite(v):
                dur = v
                break
        except Exception:
            pass
    if nb <= 0 and dur > 0:
        nb = max(1, int(round(dur * fps_val)))
    return {
        "width": w,
        "height": h,
        "fps_str": fps_str,
        "fps": fps_val,
        "total_frames": nb,
        "duration": dur,
    }


def read_exact(stream, n):
    buf = bytearray()
    while len(buf) < n:
        chunk = stream.read(n - len(buf))
        if not chunk:
            break
        buf.extend(chunk)
    return bytes(buf)


def drain_pipe(pipe, bucket):
    try:
        data = pipe.read()
        if data:
            bucket.append(data.decode("utf-8", errors="replace"))
    except Exception:
        pass


def load_sr_model(model_path, wdn_path, denoise, device, use_fp16):
    import torch
    import spandrel

    loader = spandrel.ModelLoader(device=torch.device("cpu"))
    desc = loader.load_from_file(model_path)
    if wdn_path and os.path.isfile(wdn_path):
        w = max(0.0, min(1.0, float(denoise)))
        if w < 1.0:
            wdn_desc = loader.load_from_file(wdn_path)
            sd_main = desc.model.state_dict()
            sd_wdn = wdn_desc.model.state_dict()
            if set(sd_main.keys()) == set(sd_wdn.keys()):
                merged = {
                    k: (w * sd_main[k] + (1.0 - w) * sd_wdn[k])
                    if sd_main[k].is_floating_point()
                    else sd_main[k]
                    for k in sd_main
                }
                desc.model.load_state_dict(merged)
            del wdn_desc
    desc.model.eval()
    desc.to(device)
    if use_fp16 and device.type == "cuda":
        desc.model.half()
    return desc


def tile_forward(desc, x, tile, tile_pad):
    import torch

    _, c, h, w = x.shape
    scale = int(getattr(desc, "scale", 4) or 4)
    if tile <= 0 or (h <= tile and w <= tile):
        return desc(x)

    out = torch.empty((x.shape[0], c, h * scale, w * scale), dtype=x.dtype, device=x.device)
    tiles_x = math.ceil(w / tile)
    tiles_y = math.ceil(h / tile)
    for y in range(tiles_y):
        for tx in range(tiles_x):
            ofs_x = tx * tile
            ofs_y = y * tile
            in_x0 = ofs_x
            in_x1 = min(ofs_x + tile, w)
            in_y0 = ofs_y
            in_y1 = min(ofs_y + tile, h)

            pad_x0 = max(in_x0 - tile_pad, 0)
            pad_x1 = min(in_x1 + tile_pad, w)
            pad_y0 = max(in_y0 - tile_pad, 0)
            pad_y1 = min(in_y1 + tile_pad, h)

            patch = x[:, :, pad_y0:pad_y1, pad_x0:pad_x1]
            sr_patch = desc(patch)

            out_x0 = in_x0 * scale
            out_x1 = in_x1 * scale
            out_y0 = in_y0 * scale
            out_y1 = in_y1 * scale

            crop_x0 = (in_x0 - pad_x0) * scale
            crop_x1 = (in_x1 - pad_x0) * scale
            crop_y0 = (in_y0 - pad_y0) * scale
            crop_y1 = (in_y1 - pad_y0) * scale

            out[:, :, out_y0:out_y1, out_x0:out_x1] = sr_patch[:, :, crop_y0:crop_y1, crop_x0:crop_x1]
    return out


def resize_cover_crop(y, target_w, target_h):
    import torch.nn.functional as F

    _, _, sr_h, sr_w = y.shape
    if sr_w == target_w and sr_h == target_h:
        return y
    ratio = max(target_w / float(sr_w), target_h / float(sr_h))
    new_w = max(target_w, int(round(sr_w * ratio)))
    new_h = max(target_h, int(round(sr_h * ratio)))
    if new_w != sr_w or new_h != sr_h:
        # antialias bicubic 在 float32 下最稳定且精度高
        orig_dtype = y.dtype
        y = F.interpolate(
            y.float(),
            size=(new_h, new_w),
            mode="bicubic",
            align_corners=False,
            antialias=True,
        )
        if orig_dtype != y.dtype:
            y = y.to(orig_dtype)
    if new_w > target_w or new_h > target_h:
        y0 = (new_h - target_h) // 2
        x0 = (new_w - target_w) // 2
        y = y[:, :, y0 : y0 + target_h, x0 : x0 + target_w]
    return y


def run_self_check(args):
    import torch
    import spandrel

    if not args.model or not os.path.isfile(args.model):
        raise SystemExit("模型文件不存在：" + str(args.model))
    if args.wdn and not os.path.isfile(args.wdn):
        raise SystemExit("降噪权重文件不存在：" + str(args.wdn))
    info = {
        "ok": True,
        "torch": getattr(torch, "__version__", ""),
        "spandrel": getattr(spandrel, "__version__", ""),
        "model": os.path.abspath(args.model),
        "model_bytes": os.path.getsize(args.model),
        "wdn": os.path.abspath(args.wdn) if args.wdn else "",
    }
    sys.stdout.write(json.dumps(info, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def main():
    ap = argparse.ArgumentParser(description="IC 本地流式 AI 超分（Real-ESRGAN / spandrel）")
    ap.add_argument("--input", default="", help="源视频路径")
    ap.add_argument("--output", default="", help="输出视频路径")
    ap.add_argument("--width", type=int, default=0, help="目标宽（如 1920 / 2560）")
    ap.add_argument("--height", type=int, default=0, help="目标高（如 1080 / 1440）")
    ap.add_argument("--model", required=True, help="主模型权重 .pth 路径")
    ap.add_argument("--wdn", default="", help="可选 wdn 降噪配套权重 .pth 路径")
    ap.add_argument("--denoise", type=float, default=0.35, help="DNI 降噪强度 0..1（仅配 wdn 时生效）")
    ap.add_argument("--batch", type=int, default=2, help="批大小")
    ap.add_argument("--tile", type=int, default=512, help="分块大小（0=整帧）")
    ap.add_argument("--tile-pad", type=int, default=16, help="分块重叠像素")
    ap.add_argument("--device", default="cuda", choices=["cuda", "cpu"], help="推理设备")
    ap.add_argument("--fp16", action="store_true", help="CUDA 下启用半精度 FP16")
    ap.add_argument("--crf", type=int, default=18, help="libx264 CRF")
    ap.add_argument("--preset", default="medium", help="libx264 preset")
    ap.add_argument("--self-check", action="store_true", help="仅做环境与权重自检，不碰 GPU")
    args = ap.parse_args()

    if args.self_check:
        run_self_check(args)
        return

    if not args.input or not os.path.isfile(args.input):
        raise SystemExit("输入文件不存在：" + str(args.input))
    if not args.output:
        raise SystemExit("缺少 --output")
    if args.width <= 0 or args.height <= 0:
        raise SystemExit(f"目标分辨率无效：{args.width}x{args.height}")
    if not os.path.isfile(args.model):
        raise SystemExit("模型文件不存在：" + str(args.model))

    import numpy as np
    import torch

    if args.device == "cuda" and not torch.cuda.is_available():
        raise SystemExit("指定了 --device cuda，但当前 PyTorch 未检测到可用 CUDA 设备")
    device = torch.device(args.device)
    use_fp16 = bool(args.fp16 and device.type == "cuda")
    batch_size = max(1, int(args.batch))
    tile_size = max(0, int(args.tile))
    tile_pad = max(0, int(args.tile_pad))

    meta = probe_video(args.input)
    in_w = meta["width"]
    in_h = meta["height"]
    fps_str = meta["fps_str"]
    total_frames = meta["total_frames"]
    frame_bytes = in_w * in_h * 3

    out_dir = os.path.dirname(os.path.abspath(args.output))
    if out_dir:
        os.makedirs(out_dir, exist_ok=True)

    desc = load_sr_model(args.model, args.wdn, args.denoise, device, use_fp16)

    dec_cmd = [
        "ffmpeg",
        "-hide_banner",
        "-loglevel",
        "error",
        "-i",
        args.input,
        "-f",
        "rawvideo",
        "-pix_fmt",
        "rgb24",
        "-fps_mode",
        "passthrough",
        "pipe:1",
    ]
    enc_cmd = [
        "ffmpeg",
        "-hide_banner",
        "-loglevel",
        "error",
        "-y",
        "-f",
        "rawvideo",
        "-pix_fmt",
        "rgb24",
        "-s",
        f"{args.width}x{args.height}",
        "-r",
        fps_str,
        "-i",
        "pipe:0",
        "-i",
        args.input,
        "-map",
        "0:v:0",
        "-map",
        "1:a?",
        "-c:v",
        "libx264",
        "-crf",
        str(args.crf),
        "-preset",
        str(args.preset),
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "copy",
        "-movflags",
        "+faststart",
        args.output,
    ]

    creationflags = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0
    dec = subprocess.Popen(
        dec_cmd,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        bufsize=frame_bytes * 2,
        creationflags=creationflags,
    )
    enc = subprocess.Popen(
        enc_cmd,
        stdin=subprocess.PIPE,
        stderr=subprocess.PIPE,
        bufsize=args.width * args.height * 3 * 2,
        creationflags=creationflags,
    )
    dec_err_bucket = []
    enc_err_bucket = []
    t_dec = threading.Thread(target=drain_pipe, args=(dec.stderr, dec_err_bucket), daemon=True)
    t_enc = threading.Thread(target=drain_pipe, args=(enc.stderr, enc_err_bucket), daemon=True)
    t_dec.start()
    t_enc.start()

    started = time.monotonic()
    last_emit = 0.0
    done = 0
    batch_buf = []

    def process_batch(frames):
        nonlocal done, last_emit
        arr = np.stack(frames, axis=0)  # (B, H, W, 3) uint8
        ten = torch.from_numpy(arr).permute(0, 3, 1, 2).contiguous()
        ten = ten.to(device=device, dtype=torch.float16 if use_fp16 else torch.float32)
        ten.mul_(1.0 / 255.0)
        with torch.inference_mode():
            sr = tile_forward(desc, ten, tile_size, tile_pad)
            sr = resize_cover_crop(sr, args.width, args.height)
            out_u8 = (sr.clamp_(0.0, 1.0).mul_(255.0).add_(0.5)).to(torch.uint8)
            out_np = out_u8.permute(0, 2, 3, 1).contiguous().cpu().numpy()
        enc.stdin.write(out_np.tobytes())
        done += len(frames)
        now = time.monotonic()
        if now - last_emit >= 1.0 or (total_frames > 0 and done >= total_frames):
            emit_progress(done, max(total_frames, done), started)
            last_emit = now

    try:
        emit_progress(0, total_frames, started)
        while True:
            raw = read_exact(dec.stdout, frame_bytes)
            if not raw:
                break
            if len(raw) < frame_bytes:
                break
            frame = np.frombuffer(raw, dtype=np.uint8).reshape((in_h, in_w, 3)).copy()
            batch_buf.append(frame)
            if len(batch_buf) >= batch_size:
                process_batch(batch_buf)
                batch_buf.clear()
        if batch_buf:
            process_batch(batch_buf)
            batch_buf.clear()
        if enc.stdin:
            enc.stdin.close()
        dec_rc = dec.wait()
        enc_rc = enc.wait()
        t_dec.join(timeout=5)
        t_enc.join(timeout=5)
        if dec_rc != 0:
            raise RuntimeError("ffmpeg 解码失败：" + "".join(dec_err_bucket).strip()[-400:])
        if enc_rc != 0:
            raise RuntimeError("ffmpeg 编码失败：" + "".join(enc_err_bucket).strip()[-400:])
        if done <= 0:
            raise RuntimeError("输入视频未解码出任何帧")
        emit_progress(done, done, started)
    except Exception:
        for p in (dec, enc):
            try:
                p.kill()
            except Exception:
                pass
        raise
    finally:
        if device.type == "cuda":
            try:
                torch.cuda.empty_cache()
            except Exception:
                pass


if __name__ == "__main__":
    main()
