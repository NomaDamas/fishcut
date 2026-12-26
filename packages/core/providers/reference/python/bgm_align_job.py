#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.12,<3.13"
# dependencies = ["numpy==2.5.4"]
#
# [tool.uv]
# exclude-newer = "2026-11-01T00:00:00Z"
# ///
"""File-in/file-out 원곡 구간 찾기 for the current provider `bgm-aligner`.

    uv run --script bgm_align_job.py <request.json> <result.json>

Finds where the sound under a reference (a TikTok edit) sits inside the original song, and how loud, how faded and how
ducked it is. Plain files in, one JSON out; this program knows nothing of the editor's files.

request: {"original": abs audio path (the downloaded original song),
          "references": [{"label": "music-stem", "file": abs audio path}, ...]   candidates, the best one wins,
          "speech": [[start_us, end_us], ...]                                    where someone speaks on the reference,
          "range_us": [start_us, end_us] | null                                  the part of the reference to place
                                                                                 (default: all of it),
          "speed_min": 0.7, "speed_max": 1.45}
result:  {"label", "method", "speed", "speed_mode", "origin_us", "ref_start_us", "ref_end_us", "original_start_us",
          "original_end_us", "original_duration_us", "score", "margin", "confidence", "runner_up": {...} | null,
          "candidates": [{"label", "score", "margin", "confidence", "method", "speed"}],
          "usage": {...}}

Speed convention: the reference plays the original at `speed` times (1.15 = faster and, as with a resampled edit,
higher), so reference time t is original time `origin + t * speed`.
Methods: `chroma-xcorr` (the same recording, found by a speed search over the chroma, with and without the pitch
following the speed) and `chroma-dtw` (a different performance of the song, a cover: subsequence DTW over the
chroma with every key shift; the speed is the average slope, the confidence is lower).
"""
import json
import math
import os
import subprocess
import sys

import numpy as np

FFMPEG = os.environ.get("FISHCUT_FFMPEG") or "FISHCUT_FFMPEG is not set"
SR = 22050
N_FFT = 4096
HOP = 256  # 11.6 ms
FRAME_S = HOP / SR
FMIN, FMAX = 65.0, 2000.0


def progress(fraction, message):
    print(json.dumps({"progress": fraction, "message": message}, ensure_ascii=False), flush=True)


def load(path):
    """Mono SR float32 samples through the pinned ffmpeg."""
    proc = subprocess.run(
        [FFMPEG, "-nostdin", "-v", "error", "-i", path, "-vn", "-ac", "1", "-ar", str(SR), "-f", "f32le", "-"],
        capture_output=True,
    )
    if proc.returncode != 0:
        sys.exit(f"[bgm_align_job] ffmpeg could not read {path}: {proc.stderr.decode(errors='replace').strip()[-200:]}")
    return np.frombuffer(proc.stdout, dtype="<f4").astype(np.float32)


_WINDOW = np.hanning(N_FFT).astype(np.float32)
_FREQS = np.fft.rfftfreq(N_FFT, 1.0 / SR)
_BIN_OK = (_FREQS >= FMIN) & (_FREQS <= FMAX)
_PITCH = np.zeros(len(_FREQS), dtype=np.int64)
_PITCH[_BIN_OK] = np.round(12 * np.log2(_FREQS[_BIN_OK] / 440.0)).astype(np.int64) % 12 + 0  # A = 0
_PITCH_MAP = np.zeros((12, len(_FREQS)), dtype=np.float32)
for _k in np.flatnonzero(_BIN_OK):
    _PITCH_MAP[_PITCH[_k], _k] = 1.0


def chroma(x):
    """(frames, 12) chroma, per frame mean-removed and unit length (silent frames stay zero)."""
    if len(x) < N_FFT:
        x = np.pad(x, (0, N_FFT - len(x)))
    n = 1 + (len(x) - N_FFT) // HOP
    out = np.zeros((n, 12), dtype=np.float32)
    batch = 512
    for a in range(0, n, batch):
        b = min(n, a + batch)
        idx = np.arange(a, b)[:, None] * HOP + np.arange(N_FFT)[None, :]
        mag = np.abs(np.fft.rfft(x[idx] * _WINDOW, axis=1)).astype(np.float32)
        out[a:b] = np.sqrt(mag) @ _PITCH_MAP.T
    return normalize(out)


def normalize(c):
    c = c - c.mean(axis=1, keepdims=True)
    norm = np.linalg.norm(c, axis=1, keepdims=True)
    quiet = norm[:, 0] < 1e-3 * max(float(norm.max()), 1e-9)
    c = c / np.maximum(norm, 1e-9)
    c[quiet] = 0.0
    return c


def stretch(c, speed):
    """Chroma of the original read `speed` times as fast: row j is the original's row j*speed (linear interpolation)."""
    n = int((len(c) - 1) / speed) + 1
    pos = np.arange(n) * speed
    lo = np.floor(pos).astype(np.int64)
    hi = np.minimum(lo + 1, len(c) - 1)
    frac = (pos - lo)[:, None].astype(np.float32)
    return normalize(c[lo] * (1 - frac) + c[hi] * frac)


def xcorr(ref, orig):
    """score[k] = mean over ref frames of dot(ref[i], orig[k + i - (len(ref)-1)]); k = 0 .. len(orig)+len(ref)-2.
    Positions outside the original read as silence, so the reference may start before or run past the song."""
    n = len(ref)
    size = 1 << int(math.ceil(math.log2(len(orig) + n)))
    fo = np.fft.rfft(orig, size, axis=0)
    fr = np.fft.rfft(ref[::-1], size, axis=0)
    full = np.fft.irfft(fo * fr, size, axis=0).sum(axis=1)
    return full[: len(orig) + n - 1] / max(float(np.count_nonzero(np.abs(ref).sum(axis=1))), 1.0)


def parabolic(y, k):
    if 0 < k < len(y) - 1:
        a, b, c = float(y[k - 1]), float(y[k]), float(y[k + 1])
        d = a - 2 * b + c
        if abs(d) > 1e-12:
            return k + 0.5 * (a - c) / d
    return float(k)


def search_xcorr(ref_c, orig_c, speeds, mode):
    """Best (score, speed, origin frames in original time) over `speeds`; plus every peak for the runner-up."""
    n = len(ref_c)
    best = None
    peaks = []  # (score, original_time_s of reference time 0, speed)
    for s in speeds:
        roll = int(round(12 * math.log2(s))) if mode == "resample" else 0
        o = stretch(orig_c, s)
        r = np.roll(ref_c, -roll, axis=1)
        score = xcorr(r, o)
        k = int(np.argmax(score))
        origin_frame = parabolic(score, k) - (n - 1)  # in stretched frames
        t0 = origin_frame * FRAME_S * s
        peaks.append((float(score[k]), t0, s, score, o))
        if best is None or score[k] > best[0]:
            best = (float(score[k]), s, t0, roll)
    return best, peaks


def runner_up(peaks, best_t0, speeds_hit):
    """Best score anywhere more than 2 s (original time) from the best placement, on any speed."""
    second = None
    for s_best, _, s, score, o in peaks:
        # original time of every offset k: (k - (n - 1)) * FRAME_S * s ; recover n from lengths
        n = len(score) - len(o) + 1
        k = np.arange(len(score))
        t0 = (k - (n - 1)) * FRAME_S * s
        far = np.abs(t0 - best_t0) > 2.0
        if not far.any():
            continue
        v = score[far]
        j = int(np.argmax(v))
        if second is None or v[j] > second[0]:
            second = (float(v[j]), float(t0[far][j]), float(s))
    return second


def confidence_of(score, margin):
    """0..1. Both the level of the best placement and its distance from the runner-up count (choruses repeat)."""
    return float(np.clip(min(score / 0.45, 1.0) * min(max(margin, 0.0) / 0.08, 1.0), 0.0, 1.0))


def align_xcorr(ref_x, orig_x, smin, smax):
    ref_c = chroma(ref_x)
    orig_c = chroma(orig_x)
    coarse = np.round(np.arange(smin, smax + 1e-9, 0.02), 4)
    best = None
    for mode in ("resample", "tempo"):
        got, peaks = search_xcorr(ref_c, orig_c, coarse, mode)
        if best is None or got[0] > best[0][0]:
            best = (got, peaks, mode)
    (score, s, t0, roll), peaks, mode = best
    # finer speed grid around the coarse winner
    fine = np.round(np.arange(max(smin, s - 0.03), min(smax, s + 0.03) + 1e-9, 0.002), 4)
    got, fine_peaks = search_xcorr(ref_c, orig_c, fine, mode)
    if got[0] >= score:
        score, s, t0, roll = got
    second = runner_up(peaks + fine_peaks, t0, None)
    margin = score - (second[0] if second else 0.0)
    return {
        "method": "chroma-xcorr",
        "speed_mode": mode,
        "speed": round(float(s), 4),
        "origin_s": float(t0),
        "score": round(score, 4),
        "margin": round(margin, 4),
        "confidence": round(confidence_of(score, margin), 4),
        "pitch_shift_semitones": int(roll) if mode == "resample" else 0,
        "runner_up": None if second is None else {"score": round(second[0], 4), "original_s": round(second[1], 3), "speed": second[2]},
    }


def dtw_subsequence(ref_c, orig_c):
    """Subsequence DTW (steps (1,1), (1,2), (2,1): slope 0.5..2) of ref rows against orig rows.
    Returns (mean cost per ref row for every end column, the start column of each of those paths)."""
    cost = 1.0 - ref_c @ orig_c.T  # (n, m), cosine distance (a silent row costs 1)
    n, m = cost.shape
    big = 1e9
    acc = np.full((n, m), big, dtype=np.float64)
    start = np.zeros((n, m), dtype=np.int64)
    acc[0] = cost[0]
    start[0] = np.arange(m)

    def shifted(a, s, k):
        out_a = np.full(m, big)
        out_s = np.zeros(m, dtype=np.int64)
        if m > k:
            out_a[k:] = a[:-k]
            out_s[k:] = s[:-k]
        return out_a, out_s

    for i in range(1, n):
        best, src = shifted(acc[i - 1], start[i - 1], 1)
        a2, s2 = shifted(acc[i - 1], start[i - 1], 2)
        take = a2 < best
        best, src = np.where(take, a2, best), np.where(take, s2, src)
        if i >= 2:
            a3, s3 = shifted(acc[i - 2], start[i - 2], 1)
            take = a3 < best
            best, src = np.where(take, a3, best), np.where(take, s3, src)
        acc[i] = best + cost[i]
        start[i] = src
    return acc[-1] / n, start[-1]


def coarse_chroma(c, group):
    n = len(c) // group
    if n == 0:
        return c[:1]
    return normalize(c[: n * group].reshape(n, group, 12).mean(axis=1))


def align_dtw(ref_xs, orig_x, smin=0.7, smax=1.45):
    """A cover: DTW on a coarse chroma (about 0.19 s per row) for every key shift, over every reference sound at once
    (a placement's cost is the mean of what each sound costs near it). Several sounds vote, because a cover keeps the
    melody (the vocals) and changes the rest."""
    group = 16
    step = group * FRAME_S
    oc = coarse_chroma(chroma(orig_x), group)
    rcs = [coarse_chroma(chroma(x), group) for x in ref_xs]
    reach = max(1, int(round(1.5 / step)))
    best = None  # (cost, shift, end, [starts])
    table = []  # (cost, shift, end)
    for shift in range(12):
        per = [dtw_subsequence(np.roll(rc, shift, axis=1), oc) for rc in rcs]
        local = []
        for cost_end, _ in per:
            # the cheapest path ending within 1.5 s of each column
            padded = np.pad(cost_end, reach, constant_values=1e9)
            window = np.lib.stride_tricks.sliding_window_view(padded, 2 * reach + 1)
            local.append(window.min(axis=1))
        total = np.mean(local, axis=0)
        end = int(np.argmin(total))
        table.append((float(total[end]), shift, end))
        if best is None or total[end] < best[0]:
            starts = []
            for cost_end, st in per:
                lo, hi = max(0, end - reach), min(len(cost_end), end + reach + 1)
                starts.append(int(st[lo + int(np.argmin(cost_end[lo:hi]))]))
            best = (float(total[end]), shift, end, starts)
    cost, shift, end, starts = best
    table.sort()
    far = [t for t in table if t[1] != shift and abs(t[2] - end) * step > 5.0]
    # a second placement under the same key, far in time, is the repeat of the melody that makes covers ambiguous
    margin = (far[0][0] - cost) if far else 0.02
    start = int(np.median(starts))
    ref_dur = len(rcs[0]) * step
    orig_len = (end + 1 - start) * step
    implausible = not (smin <= orig_len / ref_dur <= smax) if ref_dur > 0 else False
    score = 1.0 - cost
    return {
        "method": "chroma-dtw",
        "speed_mode": "tempo",
        "speed": round(float(orig_len / ref_dur) if ref_dur > 0 else 1.0, 4),
        "origin_s": float(start * step),
        "score": round(score, 4),
        "margin": round(max(margin, 0.0), 4),
        # a cover never matches frame by frame: its confidence stays under 0.28 on purpose, so it is never "exact" and never reaches `candidate`
        "confidence": round((0.1 if implausible else 1.0) * 0.28 * confidence_of(score / 0.7, margin * 2.0), 4),
        "pitch_shift_semitones": int(((-shift + 6) % 12) - 6),
        "runner_up": None if not far else {"score": round(1.0 - far[0][0], 4), "original_s": round((far[0][2] + 1) * step - orig_len, 3), "speed": 1.0},
    }


def place(result, ref_dur_s, range_us, orig_dur_s):
    """The part `range_us` of the reference as a stretch of the original (clipped to the song)."""
    s = result["speed"]
    r0 = (range_us[0] / 1e6) if range_us else 0.0
    r1 = (range_us[1] / 1e6) if range_us else ref_dur_s
    o0 = result["origin_s"] + r0 * s
    o1 = result["origin_s"] + r1 * s
    if o0 < 0:
        r0 += -o0 / s
        o0 = 0.0
    if o1 > orig_dur_s:
        r1 -= (o1 - orig_dur_s) / s
        o1 = orig_dur_s
    return r0, r1, o0, o1


def rms_db(x, a, b):
    seg = x[max(0, int(a * SR)): max(0, int(b * SR))]
    if len(seg) == 0:
        return None
    v = float(np.sqrt(np.mean(np.square(seg, dtype=np.float64))))
    return 20 * math.log10(max(v, 1e-6))


def usage_curve(ref_x, orig_x, placement, speed, speech, step=0.25):
    """Level, fades and ducking of the reference sound against the original it was cut from.
    delta(t) = reference level - original level over the same stretch, in dB, one value per `step` seconds."""
    r0, r1, o0, _ = placement
    t = r0
    times, ref_db, orig_db = [], [], []
    while t + step <= r1 + 1e-9:
        a = rms_db(ref_x, t, t + step)
        b = rms_db(orig_x, o0 + (t - r0) * speed, o0 + (t - r0 + step) * speed)
        times.append(t)
        ref_db.append(a)
        orig_db.append(b)
        t += step
    ok = [i for i in range(len(times)) if ref_db[i] is not None and orig_db[i] is not None and orig_db[i] > -50 and ref_db[i] > -60]
    if not ok:
        return {"basis": "none", "gain_db": None, "fade_in_us": None, "fade_out_us": None, "ducking": [], "curve": []}
    delta = {i: ref_db[i] - orig_db[i] for i in ok}

    def inside_speech(i):
        a, b = times[i], times[i] + step
        return any(s0 / 1e6 < b and s1 / 1e6 > a for s0, s1 in speech)

    quiet = [delta[i] for i in ok if not inside_speech(i)] or list(delta.values())
    gain = float(np.median(quiet))
    # fades: from each end, until the level is within 3 dB of the steady gain
    fade_in = 0.0
    for i in ok:
        if delta[i] >= gain - 3.0:
            fade_in = times[i] - r0
            break
    fade_out = 0.0
    for i in reversed(ok):
        if delta[i] >= gain - 3.0:
            fade_out = (r1 - (times[i] + step))
            break
    # ducking: stretches of speech where the bed sits lower than its own steady level
    ducking = []
    for s0, s1 in speech:
        if s1 / 1e6 <= r0 or s0 / 1e6 >= r1:
            continue
        inner = [delta[i] for i in ok if times[i] >= s0 / 1e6 - 1e-6 and times[i] + step <= s1 / 1e6 + 1e-6]
        if len(inner) >= 2:
            ducking.append({"start_us": int(s0), "end_us": int(s1), "delta_db": round(float(np.median(inner)) - gain, 2)})
    dips = [d["delta_db"] for d in ducking]
    return {
        "basis": "reference level minus the original's level over the same stretch",
        "gain_db": round(gain, 2),
        "fade_in_us": int(round(max(fade_in, 0.0) * 1e6)),
        "fade_out_us": int(round(max(fade_out, 0.0) * 1e6)),
        "ducking": ducking,
        "ducking_db": round(float(np.median(dips)), 2) if dips else 0.0,
        "reference_level_db": round(float(np.median([ref_db[i] for i in ok])), 2),
        "step_us": int(step * 1e6),
        "curve": [round(delta[i], 2) if i in delta else None for i in range(len(times))],
    }


def run(req):
    orig_x = load(req["original"])
    if len(orig_x) < SR:
        sys.exit("[bgm_align_job] the original is shorter than a second")
    smin = float(req.get("speed_min", 0.7))
    smax = float(req.get("speed_max", 1.45))
    refs = req["references"]
    candidates = []
    best = None
    audio = []
    for idx, ref in enumerate(refs):
        progress(0.05 + 0.5 * idx / len(refs), f"{ref['label']} 맞추는 중")
        x = load(ref["file"])
        if len(x) < SR:
            continue
        audio.append((ref["label"], x))
        got = align_xcorr(x, orig_x, smin, smax)
        candidates.append({"label": ref["label"], "method": got["method"], "score": got["score"], "margin": got["margin"],
                           "confidence": got["confidence"], "speed": got["speed"]})
        if best is None or got["confidence"] > best[0]["confidence"]:
            best = (got, ref["label"], x)
    if best is None:
        sys.exit("[bgm_align_job] no reference audio to place")
    if best[0]["confidence"] < 0.6:
        progress(0.6, "다른 연주(커버) 맞추는 중")
        dtw = align_dtw([x for _, x in audio], orig_x, smin, smax)
        label = "+".join(l for l, _ in audio)
        candidates.append({"label": label, "method": dtw["method"], "score": dtw["score"], "margin": dtw["margin"],
                           "confidence": dtw["confidence"], "speed": dtw["speed"]})
        if best[0]["score"] < 0.5 or dtw["confidence"] > best[0]["confidence"]:
            level = next((a for a in audio if a[0] == "mix"), None) or max(audio, key=lambda a: len(a[1]))
            best = (dtw, level[0], level[1])
    got, label, ref_x = best
    ref_dur = len(ref_x) / SR
    orig_dur = len(orig_x) / SR
    rng = req.get("range_us")
    r0, r1, o0, o1 = place(got, ref_dur, rng, orig_dur)
    progress(0.85, "음량 곡선 재는 중")
    speech = [(int(a), int(b)) for a, b in req.get("speech", [])]
    usage = usage_curve(ref_x, orig_x, (r0, r1, o0, o1), got["speed"], speech)
    return {
        "label": label,
        "method": got["method"],
        "speed": got["speed"],
        "speed_mode": got["speed_mode"],
        "pitch_shift_semitones": got["pitch_shift_semitones"],
        "origin_us": int(round(got["origin_s"] * 1e6)),
        "ref_start_us": int(round(r0 * 1e6)),
        "ref_end_us": int(round(r1 * 1e6)),
        "original_start_us": int(round(o0 * 1e6)),
        "original_end_us": int(round(o1 * 1e6)),
        "original_duration_us": int(round(orig_dur * 1e6)),
        "score": got["score"],
        "margin": got["margin"],
        "confidence": got["confidence"],
        "runner_up": got.get("runner_up"),
        "candidates": candidates,
        "usage": usage,
    }


def main():
    request_path, result_path = sys.argv[1], sys.argv[2]
    with open(request_path, encoding="utf-8") as f:
        req = json.load(f)
    result = run(req)
    with open(result_path, "w", encoding="utf-8") as f:
        json.dump(result, f, ensure_ascii=False)
    progress(1.0, "끝")


if __name__ == "__main__":
    main()
