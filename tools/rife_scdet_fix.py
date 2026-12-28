#!/usr/bin/env python3
"""
RIFE 24->30fps 切镜防闪保护（纯确定性 CPU 检测 + 跨切镜输出帧净替换）。

根因：rife-ncnn-vulkan 无切镜检测，按 t = k * (N - 1) / (M - 1) 跨硬切 (i, i+1)
强行光流融帧，导致镜头硬切与镜内子镜硬切出现 1-2 帧融脸/鬼影闪屏。

做法：
1. 将 in_dir/%08d.png 下采样到 width x height RGB，计算相邻帧像素 MSE 与 RGB/HSV 直方图 L1 差，
   结合局部滑动中位数自适应阈值检出硬切对 (i, i+1)（0-based）。
2. 对输出 out_dir/%08d.png（M 帧，k = 0..M-1），按 t = k * (N - 1) / (M - 1)：
   若 floor(t) 命中硬切且 1e-4 < frac < 1 - 1e-4，直接用干净输入帧覆盖输出帧
   （frac < 0.5 复制 in[i]，frac >= 0.5 复制 in[i+1]）。
3. 兜底鬼影校验：对每个硬切附近的输出帧（含 k-1, k, k+1 边界），若其到 in[i] 与 in[i+1]
   均差极大而到两者线性混合明显更近，同样替换成更近的干净输入帧。
"""
import argparse
import json
import math
import os
import shutil
import statistics
import sys

import numpy as np
from PIL import Image


def _list_pngs(directory):
    files = [
        f for f in os.listdir(directory)
        if f.lower().endswith(".png") and os.path.isfile(os.path.join(directory, f))
    ]
    files.sort()
    return files


def _load_small(path, size):
    with Image.open(path) as im:
        rgb = im.convert("RGB").resize(size, Image.Resampling.BILINEAR)
        hsv = rgb.convert("HSV")
        return np.asarray(rgb, dtype=np.float32), np.asarray(hsv, dtype=np.uint8)


def _hist_vec(rgb_f32, hsv_u8):
    parts = []
    rgb_u8 = np.clip(rgb_f32, 0, 255).astype(np.uint8)
    total = float(rgb_u8.shape[0] * rgb_u8.shape[1]) or 1.0
    for c in range(3):
        h = np.bincount(rgb_u8[:, :, c].ravel() >> 4, minlength=16).astype(np.float32) / total
        parts.append(h)
    for c in range(3):
        h = np.bincount(hsv_u8[:, :, c].ravel() >> 4, minlength=16).astype(np.float32) / total
        parts.append(h)
    return np.concatenate(parts)


def _hist_l1_dist(h0, h1):
    # 6 个通道各自的直方图 L1 距离之和的一半（每通道范围 [0, 1]），取通道均值
    return float(np.abs(h0 - h1).sum() / (2.0 * 6.0))


def detect_cuts(in_dir, in_files, size, mse_threshold=800.0, hist_threshold=0.35, window=6):
    n = len(in_files)
    if n < 2:
        return [], []

    mses = []
    hists = []
    prev_rgb, prev_hsv = _load_small(os.path.join(in_dir, in_files[0]), size)
    prev_hist = _hist_vec(prev_rgb, prev_hsv)

    for i in range(1, n):
        cur_rgb, cur_hsv = _load_small(os.path.join(in_dir, in_files[i]), size)
        cur_hist = _hist_vec(cur_rgb, cur_hsv)
        diff = cur_rgb - prev_rgb
        mse = float(np.mean(diff * diff))
        hd = _hist_l1_dist(prev_hist, cur_hist)
        mses.append(mse)
        hists.append(hd)
        prev_rgb, prev_hist = cur_rgb, cur_hist

    cuts = []
    details = []
    num_pairs = len(mses)
    for i in range(num_pairs):
        mse = mses[i]
        hd = hists[i]
        if num_pairs <= 2:
            is_cut = (mse >= 1800.0) or (mse >= mse_threshold and hd >= 0.25)
            local_med = 0.0
        else:
            lo = max(0, i - window)
            hi = min(num_pairs, i + window + 1)
            neighbors = [mses[j] for j in range(lo, hi) if j != i]
            local_med = float(statistics.median(neighbors)) if neighbors else 0.0
            base = max(local_med, 40.0)
            is_cut = (
                (mse >= mse_threshold and mse >= base * 3.5)
                or (mse >= 450.0 and hd >= hist_threshold and mse >= base * 3.0)
                or (mse >= 3000.0 and hd >= 0.20 and mse >= base * 2.0)
                or (mse >= 5000.0 and mse >= base * 1.8)
            )
        if is_cut:
            cuts.append(i)
            details.append({
                "i": i,
                "from_frame": i + 1,
                "to_frame": i + 2,
                "mse": round(mse, 1),
                "hist_diff": round(hd, 3),
                "local_med": round(local_med, 1),
            })

    return cuts, details


def fix_rife_cuts(
    in_dir,
    out_dir,
    width=160,
    height=90,
    mse_threshold=800.0,
    hist_threshold=0.35,
    eps=1e-4,
    dry_run=False,
):
    in_files = _list_pngs(in_dir)
    out_files = _list_pngs(out_dir)
    n = len(in_files)
    m = len(out_files)
    if n < 2 or m < 2:
        return {
            "ok": True,
            "in_frames": n,
            "out_frames": m,
            "cuts": [],
            "cuts_protected": 0,
            "replaced": [],
            "ghost_replaced": [],
            "total_replaced": 0,
        }

    size = (width, height)
    cuts, cut_details = detect_cuts(in_dir, in_files, size, mse_threshold=mse_threshold, hist_threshold=hist_threshold)
    cut_set = set(cuts)
    replaced = []
    replaced_k = set()
    protected_cuts = set()

    # 第 1 步：按 RIFE 精确公式 t = k * (N - 1) / (M - 1) 替换跨切输出帧
    for k in range(m):
        t = k * (n - 1) / (m - 1)
        i = int(math.floor(t))
        if i >= n - 1:
            i = n - 2
        frac = t - i
        if i in cut_set and eps < frac < 1.0 - eps:
            src_idx = i if frac < 0.5 else i + 1
            if not dry_run:
                shutil.copyfile(os.path.join(in_dir, in_files[src_idx]), os.path.join(out_dir, out_files[k]))
            replaced_k.add(k)
            protected_cuts.add(i)
            replaced.append({
                "k": k,
                "out_frame": k + 1,
                "cut_i": i,
                "frac": round(frac, 4),
                "src_frame": src_idx + 1,
            })

    # 第 2 步：硬切附近鬼影兜底校验（防极少数浮点舍入或边界融帧漏网）
    ghost_replaced = []
    rgb_cache = {}

    def get_in_rgb(idx):
        if idx not in rgb_cache:
            rgb_cache[idx] = _load_small(os.path.join(in_dir, in_files[idx]), size)[0]
        return rgb_cache[idx]

    for i in cuts:
        k_center = int(round((i + 0.5) * (m - 1) / (n - 1)))
        cand_ks = sorted({
            k for k in (k_center - 1, k_center, k_center + 1)
            if 0 < k < m - 1 and k not in replaced_k
        })
        if not cand_ks:
            continue
        in0 = get_in_rgb(i)
        in1 = get_in_rgb(i + 1)
        delta = in1 - in0
        denom = float(np.sum(delta * delta)) + 1e-6
        cut_mse = float(np.mean(delta * delta))
        if cut_mse < 450.0:
            continue
        for k in cand_ks:
            out_rgb = _load_small(os.path.join(out_dir, out_files[k]), size)[0]
            diff0 = out_rgb - in0
            diff1 = out_rgb - in1
            d0 = float(np.mean(diff0 * diff0))
            d1 = float(np.mean(diff1 * diff1))
            d_min = min(d0, d1)
            if d_min <= 150.0 or d_min <= 0.12 * cut_mse:
                continue
            alpha = float(np.sum(diff0 * delta) / denom)
            alpha = max(0.15, min(0.85, alpha))
            blend = in0 + alpha * delta
            diff_b = out_rgb - blend
            d_blend = float(np.mean(diff_b * diff_b))
            if d_blend < d_min * 0.60:
                src_idx = i if d0 <= d1 else i + 1
                if not dry_run:
                    shutil.copyfile(os.path.join(in_dir, in_files[src_idx]), os.path.join(out_dir, out_files[k]))
                replaced_k.add(k)
                protected_cuts.add(i)
                ghost_replaced.append({
                    "k": k,
                    "out_frame": k + 1,
                    "cut_i": i,
                    "d0": round(d0, 1),
                    "d1": round(d1, 1),
                    "d_blend": round(d_blend, 1),
                    "alpha": round(alpha, 3),
                    "src_frame": src_idx + 1,
                })

    return {
        "ok": True,
        "in_frames": n,
        "out_frames": m,
        "cuts": cut_details,
        "cuts_protected": len(cuts),
        "cuts_replaced": len(protected_cuts),
        "replaced": replaced,
        "ghost_replaced": ghost_replaced,
        "total_replaced": len(replaced) + len(ghost_replaced),
    }


def main():
    parser = argparse.ArgumentParser(description="RIFE cross-cut frame protection")
    parser.add_argument("--in-dir", required=True, help="Input 24fps PNG frames directory")
    parser.add_argument("--out-dir", required=True, help="Output 30fps RIFE PNG frames directory")
    parser.add_argument("--width", type=int, default=160)
    parser.add_argument("--height", type=int, default=90)
    parser.add_argument("--mse-threshold", type=float, default=800.0)
    parser.add_argument("--hist-threshold", type=float, default=0.35)
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()

    if not os.path.isdir(args.in_dir):
        print(f"in-dir not found: {args.in_dir}", file=sys.stderr)
        return 2
    if not os.path.isdir(args.out_dir):
        print(f"out-dir not found: {args.out_dir}", file=sys.stderr)
        return 2

    res = fix_rife_cuts(
        args.in_dir,
        args.out_dir,
        width=args.width,
        height=args.height,
        mse_threshold=args.mse_threshold,
        hist_threshold=args.hist_threshold,
        dry_run=args.dry_run,
    )
    sys.stdout.buffer.write((json.dumps(res, ensure_ascii=False) + "\n").encode("utf-8"))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
