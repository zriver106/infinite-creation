#!/usr/bin/env python3
"""
RIFE 24->30fps 切镜防闪保护 v2（纯确定性 CPU 检测 + 双公式映射 + 光流畸变兜底 + 原片单帧鬼影净化）。

根因修复记录：
- Bug A（切前最后 1 帧拉远/光流畸变跳闪）：rife-ncnn-vulkan 实际按 t = k * N / M 插值，
  v1 仅用 t = k * (N - 1) / (M - 1) 在长视频中后段漂移 0.08~0.19 帧，跨过整数切点边界漏换；
  且 v1 兜底只查线性混合（d_blend < 0.6 * d_min），漏掉 RIFE 光流几何扭曲（ratio = 0.90~1.17）。
- Bug B（原片自带孤立单帧烘焙鬼影）：H3 24fps 原片偶发 1 帧跨镜半透明过渡帧，
  若不标记净化会被原样保留/复制到 30fps 成片。

做法：
1. 下采样 in_dir/%08d.png（默认 160x90 RGB/HSV），计算相邻帧像素 MSE 与 RGB/HSV 直方图 L1 差，
   结合局部滑动中位数自适应阈值检出硬切对 (i, i+1)（0-based）。
2. 同步检测原片孤立单帧烘焙鬼影 ghost_in：mse(i-1, i+1) > 800 且 d0 > 200 且 d2 > 200
   且线性混合残差 d_blend / min(d0, d2) < 0.25；将 ghost_in 两侧纳入切点保护，绝不当干净替换源。
3. 第 1 步映射替换：同时计算 t_nm = k * N / M 与 t_nm1 = k * (N - 1) / (M - 1)，
   无盲区（取消 1e-4 豁免），只要 [min(t_nm, t_nm1) - 1e-3, max(t_nm, t_nm1) + 1e-3]
   跨过任一硬切 (cut_i, cut_i + 1) 或触及 ghost_in，即替换为最近的干净源帧。
4. 第 2 步兜底校验：对每个切点 k_center ± 3 内的未替换输出帧，同时执行：
   (a) 线性混合鬼影校验（覆盖 alpha ∈ [0.12, 0.88] 全区间：d_blend < 0.50 * d_min 且 d_min > max(80, s_motion * 1.5) 且 d_min > 0.014 * cut_mse）；
   (b) 光流畸变/突跳校验（到邻近干净输入帧的最小 MSE 均 > max(200, s_motion * 4) 且 d_min > 0.04 * cut_mse）。
   命中则净替换为更近的干净源帧。
5. 另覆盖同场景轴线硬切（mse >= 550 且 hd >= 0.08 且 >= 8x 局部中位数）及双帧连续烘焙溶镜/鬼影（EP30 #6 raw 121+122）。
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


def _mse(a, b):
    diff = a - b
    return float(np.mean(diff * diff))


def _blend_residual(target, a, b, alpha_lo=0.15, alpha_hi=0.85):
    delta = b - a
    denom = float(np.sum(delta * delta)) + 1e-6
    alpha = float(np.sum((target - a) * delta) / denom)
    alpha = max(alpha_lo, min(alpha_hi, alpha))
    blend = a + alpha * delta
    return _mse(target, blend), alpha


def detect_cuts(in_dir, in_files, size, mse_threshold=800.0, hist_threshold=0.35, window=6):
    n = len(in_files)
    if n < 2:
        return [], [], []

    mses = []
    hists = []
    prev_rgb, prev_hsv = _load_small(os.path.join(in_dir, in_files[0]), size)
    prev_hist = _hist_vec(prev_rgb, prev_hsv)

    for i in range(1, n):
        cur_rgb, cur_hsv = _load_small(os.path.join(in_dir, in_files[i]), size)
        cur_hist = _hist_vec(cur_rgb, cur_hsv)
        mses.append(_mse(cur_rgb, prev_rgb))
        hists.append(_hist_l1_dist(prev_hist, cur_hist))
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
                or (mse >= 550.0 and hd >= 0.08 and mse >= base * 8.0)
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

    return cuts, details, mses


def _mad_gray(a, b):
    ga = 0.299 * a[:, :, 0] + 0.587 * a[:, :, 1] + 0.114 * a[:, :, 2]
    gb = 0.299 * b[:, :, 0] + 0.587 * b[:, :, 1] + 0.114 * b[:, :, 2]
    return float(np.mean(np.abs(ga - gb)))


def detect_ghost_in(in_dir, in_files, mses, size, rgb_cache):
    """检测原片孤立单帧烘焙鬼影与贴近硬切的单帧潜空间缝合怪（如 EP6 #1 f125、EP14 #25 f136）。"""
    n = len(in_files)
    ghost_in = {}
    ghost_details = []
    if n < 3:
        return ghost_in, ghost_details

    def get_rgb(idx):
        if idx not in rgb_cache:
            rgb_cache[idx] = _load_small(os.path.join(in_dir, in_files[idx]), size)[0]
        return rgb_cache[idx]

    def _is_isolated(lo_i, hi_i, d0, d2, ratio, span):
        # 排除连续快速摇镜（相邻帧均高运动且 ratio 接近阈值）
        lo = max(0, lo_i - 6)
        hi = min(len(mses), hi_i + 7)
        neighbors = [mses[j] for j in range(lo, hi) if j < lo_i or j > hi_i]
        base = max(float(statistics.median(neighbors)) if neighbors else 0.0, 40.0)
        return (d0 >= base * 2.5 and d2 >= base * 2.5) or (ratio < 0.15 and span > 1500.0)

    def _record_ghost(i, target_idx, hit_kind, span, d0, d2, d_blend, alpha, ratio):
        ghost_in[i] = target_idx
        ghost_details.append({
            "i": i,
            "frame": i + 1,
            "target_frame": target_idx + 1,
            "kind": hit_kind,
            "span": round(span, 1),
            "d0": round(d0, 1),
            "d2": round(d2, 1),
            "d_blend": round(d_blend, 1),
            "alpha": round(alpha, 3),
            "ratio": round(ratio, 3),
        })

    # Pass 1a：孤立单帧烘焙鬼影（含 alpha ∈ [0.12, 0.88] 轻度跨切鬼影）与潜空间缝合怪
    for i in range(1, n - 1):
        if (i - 1) in ghost_in:
            continue
        if mses[i - 1] <= 80.0 or mses[i] <= 80.0:
            continue
        prev_rgb = get_rgb(i - 1)
        cur_rgb = get_rgb(i)
        next_rgb = get_rgb(i + 1)
        span = _mse(prev_rgb, next_rgb)
        if span <= 800.0:
            continue
        d0 = _mse(cur_rgb, prev_rgb)
        d2 = _mse(cur_rgb, next_rgb)
        d_min = min(d0, d2)
        if d0 <= 80.0 or d2 <= 80.0 or d_min <= 0.014 * span:
            continue
        d_blend, alpha = _blend_residual(cur_rgb, prev_rgb, next_rgb, alpha_lo=0.10, alpha_hi=0.90)
        ratio = d_blend / (d_min + 1e-6)
        hit_kind = None
        if ratio < 0.25 and (d0 > 200.0 and d2 > 200.0 or ratio < 0.15):
            if _is_isolated(i - 1, i, d0, d2, ratio, span):
                hit_kind = "linear_ghost"
        # 贴近硬切的单帧潜空间缝合怪（EP14 #25 f136：两侧外邻帧极稳 <5，本帧非线性混合但突跳夹在硬切边）
        if hit_kind is None and d0 > 200.0 and d2 > 200.0 and 2 <= i <= n - 3:
            dp = _mad_gray(prev_rgb, cur_rgb)
            dn = _mad_gray(cur_rgb, next_rgb)
            if min(dp, dn) >= 12.0 and max(dp, dn) >= 35.0:
                dp2 = _mad_gray(get_rgb(i - 2), prev_rgb)
                dn2 = _mad_gray(next_rgb, get_rgb(i + 2))
                ds = _mad_gray(prev_rgb, next_rgb)
                if dp2 < 5.0 and dn2 < 5.0 and ds >= max(dp, dn) * 0.9:
                    hit_kind = "latent_splice"
        if hit_kind:
            target_idx = (i - 1) if d0 <= d2 else (i + 1)
            _record_ghost(i, target_idx, hit_kind, span, d0, d2, d_blend, alpha, ratio)

    # Pass 1b：双帧连续烘焙溶镜/鬼影（EP30 #6 raw 121+122：alpha=0.216 后接 alpha=0.678）
    for i in range(1, n - 2):
        g1, g2 = i, i + 1
        if g1 in ghost_in and g2 in ghost_in:
            continue
        if not (g1 in ghost_in or g2 in ghost_in or mses[i] >= 350.0):
            continue
        a_idx, b_idx = i - 1, i + 2
        if a_idx in ghost_in or b_idx in ghost_in:
            continue
        a_rgb = get_rgb(a_idx)
        b_rgb = get_rgb(b_idx)
        span = _mse(a_rgb, b_rgb)
        if span <= 800.0:
            continue
        for cand in (g1, g2):
            if cand in ghost_in:
                continue
            c_rgb = get_rgb(cand)
            d0 = _mse(c_rgb, a_rgb)
            d2 = _mse(c_rgb, b_rgb)
            d_min = min(d0, d2)
            if d_min <= 80.0 or d_min <= 0.014 * span:
                continue
            d_blend, alpha = _blend_residual(c_rgb, a_rgb, b_rgb, alpha_lo=0.10, alpha_hi=0.90)
            ratio = d_blend / (d_min + 1e-6)
            if ratio < 0.20 and _is_isolated(i - 1, i + 1, d0, d2, ratio, span):
                other_ok = (g1 if cand == g2 else g2) in ghost_in
                if not other_ok:
                    o_rgb = get_rgb(g1 if cand == g2 else g2)
                    od0, od2 = _mse(o_rgb, a_rgb), _mse(o_rgb, b_rgb)
                    od_min = min(od0, od2)
                    odb, _ = _blend_residual(o_rgb, a_rgb, b_rgb, alpha_lo=0.10, alpha_hi=0.90)
                    other_ok = od_min > 80.0 and od_min > 0.014 * span and (odb / (od_min + 1e-6)) < 0.20
                if other_ok:
                    target_idx = a_idx if d0 <= d2 else b_idx
                    _record_ghost(cand, target_idx, "linear_ghost_adj", span, d0, d2, d_blend, alpha, ratio)

    return ghost_in, ghost_details


def _clean_source(idx, n, ghost_in):
    """确保替换源帧绝不是原片鬼影帧。"""
    idx = max(0, min(n - 1, int(idx)))
    if idx not in ghost_in:
        return idx
    tgt = ghost_in[idx]
    if tgt not in ghost_in:
        return max(0, min(n - 1, int(tgt)))
    for step in range(1, n):
        if idx - step >= 0 and (idx - step) not in ghost_in:
            return idx - step
        if idx + step < n and (idx + step) not in ghost_in:
            return idx + step
    return idx


def fix_rife_cuts(
    in_dir,
    out_dir,
    width=160,
    height=90,
    mse_threshold=800.0,
    hist_threshold=0.35,
    eps=1e-3,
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
            "cuts_replaced": 0,
            "ghost_in": [],
            "ghost_in_cleaned": 0,
            "replaced": [],
            "ghost_replaced": [],
            "total_replaced": 0,
        }

    size = (width, height)
    cuts, cut_details, mses = detect_cuts(in_dir, in_files, size, mse_threshold=mse_threshold, hist_threshold=hist_threshold)
    rgb_cache = {}
    ghost_in, ghost_details = detect_ghost_in(in_dir, in_files, mses, size, rgb_cache)

    # 把原片孤立鬼影帧两侧都纳入硬切保护集合，避免 RIFE 从鬼影帧插出更多污染帧
    cut_set = set(cuts)
    for g_idx in ghost_in:
        if g_idx - 1 >= 0:
            cut_set.add(g_idx - 1)
        if g_idx <= n - 2:
            cut_set.add(g_idx)
    all_cuts = sorted(cut_set)

    def get_in_rgb(idx):
        if idx not in rgb_cache:
            rgb_cache[idx] = _load_small(os.path.join(in_dir, in_files[idx]), size)[0]
        return rgb_cache[idx]

    replaced = []
    replaced_k = set()
    protected_cuts = set()
    cleaned_ghost_in = set()

    # 第 1 步：双公式（t_nm = k * N / M 与 t_nm1 = k * (N - 1) / (M - 1)）无盲区净替换
    for k in range(m):
        t_nm = (k * n) / m
        t_nm1 = (k * (n - 1)) / (m - 1)
        t_lo = min(t_nm, t_nm1) - eps
        t_hi = max(t_nm, t_nm1) + eps
        i_lo = max(0, int(math.floor(t_lo)))
        i_hi = min(n - 2, int(math.floor(t_hi)))

        hit_cut = None
        for ci in range(i_lo, i_hi + 1):
            if ci in cut_set:
                hit_cut = ci
                break
        if hit_cut is None:
            continue

        # 鬼影两侧优先直接映射到干净前/后帧，其余按 RIFE 主公式 t_nm 就近选干净端点
        if hit_cut in ghost_in:
            src_idx = _clean_source(hit_cut if t_nm < hit_cut + 0.5 else hit_cut + 1, n, ghost_in)
            cleaned_ghost_in.add(hit_cut)
        elif (hit_cut + 1) in ghost_in:
            g_idx = hit_cut + 1
            src_idx = _clean_source(hit_cut if t_nm < hit_cut + 0.5 else g_idx, n, ghost_in)
            cleaned_ghost_in.add(g_idx)
        else:
            raw_src = hit_cut if t_nm < hit_cut + 0.5 else hit_cut + 1
            src_idx = _clean_source(raw_src, n, ghost_in)
        if (hit_cut + 1) in ghost_in:
            cleaned_ghost_in.add(hit_cut + 1)

        if not dry_run:
            shutil.copyfile(os.path.join(in_dir, in_files[src_idx]), os.path.join(out_dir, out_files[k]))
        replaced_k.add(k)
        protected_cuts.add(hit_cut)
        replaced.append({
            "k": k,
            "out_frame": k + 1,
            "cut_i": hit_cut,
            "t_nm": round(t_nm, 4),
            "t_nm1": round(t_nm1, 4),
            "src_frame": src_idx + 1,
        })

    # 第 2 步：硬切附近二次兜底（线性混合鬼影 + 光流扭曲/拉远跳闪）
    ghost_replaced = []
    for i in all_cuts:
        k_center = int(round(((i + 0.5) * m) / n))
        cand_ks = sorted({
            k for k in range(k_center - 3, k_center + 4)
            if 0 < k < m - 1 and k not in replaced_k
        })
        if not cand_ks:
            continue

        left_idx = _clean_source(i, n, ghost_in)
        right_idx = _clean_source(i + 1, n, ghost_in)
        in0 = get_in_rgb(left_idx)
        in1 = get_in_rgb(right_idx)
        cut_mse = _mse(in0, in1)
        if cut_mse < 450.0:
            continue

        prev_idx = _clean_source(max(0, left_idx - 1), n, ghost_in)
        next_idx = _clean_source(min(n - 1, right_idx + 1), n, ghost_in)
        s_motion = max(_mse(in0, get_in_rgb(prev_idx)), _mse(in1, get_in_rgb(next_idx)), 40.0)
        warp_floor = max(200.0, s_motion * 4.0)

        for k in cand_ks:
            out_rgb = _load_small(os.path.join(out_dir, out_files[k]), size)[0]
            d0 = _mse(out_rgb, in0)
            d1 = _mse(out_rgb, in1)
            d_min = min(d0, d1)
            d_blend, alpha = _blend_residual(out_rgb, in0, in1, alpha_lo=0.12, alpha_hi=0.88)
            # 覆盖 alpha ∈ [0.12, 0.88] 全区间（0.12^2 = 0.0144），消除原 0.12*cut_mse 漏检 15%–34.6% 轻度跨切鬼影的数学盲区
            linear_floor = max(80.0, s_motion * 1.5)
            is_linear_ghost = d_min > linear_floor and d_min > 0.014 * cut_mse and d_blend < d_min * 0.50

            is_flow_warp = False
            min_neigh = d_min
            if not is_linear_ghost and d_min > 0.04 * cut_mse and d_min > warp_floor:
                t_est = (k * n) / m
                near_lo = max(0, int(math.floor(t_est)) - 1)
                near_hi = min(n - 1, int(math.ceil(t_est)) + 1)
                for j in range(near_lo, near_hi + 1):
                    if j in ghost_in:
                        continue
                    dj = _mse(out_rgb, get_in_rgb(j))
                    if dj < min_neigh:
                        min_neigh = dj
                is_flow_warp = min_neigh > warp_floor

            if is_linear_ghost or is_flow_warp:
                src_idx = left_idx if d0 <= d1 else right_idx
                if not dry_run:
                    shutil.copyfile(os.path.join(in_dir, in_files[src_idx]), os.path.join(out_dir, out_files[k]))
                replaced_k.add(k)
                protected_cuts.add(i)
                ghost_replaced.append({
                    "k": k,
                    "out_frame": k + 1,
                    "cut_i": i,
                    "kind": "linear_ghost" if is_linear_ghost else "flow_warp",
                    "d0": round(d0, 1),
                    "d1": round(d1, 1),
                    "d_blend": round(d_blend, 1),
                    "min_neigh": round(min_neigh, 1),
                    "alpha": round(alpha, 3),
                    "src_frame": src_idx + 1,
                })

    return {
        "ok": True,
        "in_frames": n,
        "out_frames": m,
        "cuts": cut_details,
        "cuts_protected": len(all_cuts),
        "cuts_replaced": len(protected_cuts),
        "ghost_in": ghost_details,
        "ghost_in_cleaned": len(cleaned_ghost_in),
        "replaced": replaced,
        "ghost_replaced": ghost_replaced,
        "total_replaced": len(replaced) + len(ghost_replaced),
    }


def main():
    parser = argparse.ArgumentParser(description="RIFE cross-cut frame protection v2")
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
