"""Pure-Python measurements behind `./fishcut compare --json` (no numpy; the tools carry no dependencies).

Formulas (the tool only measures; thresholds are chosen elsewhere, from measurement):

- normalisation before SSIM (`fishcut_tools.py` `normalise_chain`): both files are brought to one reference, limited-range
  (tv) bt709 yuv420p at a's frame rate, so a CapCut export and a Fishcut render are compared as pictures and not as
  encodings. Each file's range (`color_range`, `yuvj*` pix_fmt means pc) and matrix (`color_space`: bt709, bt601 for
  bt470bg/smpte170m, smpte240m, bt2020) are read with ffprobe; an untagged file is taken as tv and bt709 and `assumed`
  in the report says which of the two was a guess. The matrix and range are undone to full-range RGB (gbrp, bicubic,
  accurate rounding, full chroma interpolation) and redone to bt709 tv, once and the same way for both sides. Primaries
  and transfer are read and reported but not resampled (both sides are SDR, they are labels here; HDR is not handled).
  Time is aligned by timestamps, not by frame index: the `fps` filter with round=down puts every frame of the file on
  a's grid, so each reference time takes the nearest frame at or before it (29.97 against 30 fps repeats or drops a
  frame now and then and never changes the playback speed). `normalise.frames_a/frames_b` are the counts on that grid.
- frame SSIM: ffmpeg `ssim` filter, the `All` value of every frame pair (of the normalised frames). mean, 5th percentile (linear interpolation
  between the two nearest ranks), minimum and the worst frames are taken over those values.
- sound, per channel: both files are decoded to two channels (CHANNELS) at SAMPLE_RATE Hz (f32), a mono file by putting
  its one channel on both at full level and a file with more channels by ffmpeg's stereo downmix, and each measure
  below compares a channel with the same channel of the other file. The report's `audio.correlation`,
  `audio.spectral.lsd_db` and `audio.loudness.diff_lu` are the worst channel's (lowest correlation, largest distance,
  largest |diff|); `audio.channels[]` holds every channel's values. A swap of left and right, or one wrong channel,
  is no longer averaged away by a mono mix.
- the floor (measured 2026-11-19, docs/capcut/thresholds.md): a spectrum bin quieter than SPECTRAL_FLOOR_DBFS counts
  as silence. A bin's level is 20 * log10(2 * |A_k|) dBFS (a full-scale sine reads 0), and a bin below the floor is
  read as the floor, so a difference that stays under the floor is no difference. The floor is a bin level, not an
  RMS: a tone keeps its amplitude in one bin and stays above it down to about -90 dBFS, while broadband noise spreads
  over all bins and reads as silence up to about SILENT_RMS (-70.7 dBFS). For the correlation a channel is
  silent when its RMS is below SILENT_RMS: the RMS of white noise whose spectrum bins average the floor.
- waveform correlation: each channel pair, cut to the shorter one, compared from time 0 (aligned means no shift is
  applied) with the Pearson correlation
      r = sum((x - mx) * (y - my)) / sqrt(sum((x - mx)^2) * sum((y - my)^2))
  Both silent -> 1.0, one silent -> 0.0. `best_lag_ms` is the shift of b (positive: b plays earlier than a; within
  +-LAG_MAX_MS, on the signals averaged down by LAG_DECIMATE) with the highest correlation, for the channel with the
  lowest correlation; it only explains a low lag-0 value.
- spectral distance (log-spectral distance, LSD): STFT with a Hann window of STFT_SIZE samples and STFT_HOP hop;
      LSD = mean over frames of sqrt(mean over bins k of (20 * log10(max(|A_k|, f) / max(|B_k|, f)))^2)   [dB]
  with |A_k| the magnitude of the window-sum-normalised spectrum (full scale sine = 0.5) and f the floor
  (10^(SPECTRAL_FLOOR_DBFS / 20) / 2). 0 dB means the spectra are identical above the floor.
- integrated loudness: EBU R128 (ffmpeg `ebur128` filter, `I:` of the summary, LUFS). `a_lufs` and `b_lufs` are the
  whole files; `diff_lu` (b - a in LU) is per channel, each channel measured as a mono signal.
"""

from __future__ import annotations

import cmath
import math
import operator
from array import array

SAMPLE_RATE = 16000
LAG_MAX_MS = 100
LAG_DECIMATE = 8
STFT_SIZE = 512
STFT_HOP = 256
CHANNELS = 2
SPECTRAL_FLOOR_DBFS = -90.0
WORST_FRAMES = 5

_WINDOW = [0.5 - 0.5 * math.cos(2 * math.pi * i / STFT_SIZE) for i in range(STFT_SIZE)]
# the magnitude f a bin is never read below, on the |A_k| scale where a full-scale sine reads 0.5
_FLOOR = 10 ** (SPECTRAL_FLOOR_DBFS / 20) / 2
# white noise of RMS s has bins of mean square (2 s)^2 * sum(w^2) / sum(w)^2 on the 2|A_k| scale: invert it at the floor
SILENT_RMS = 10 ** (SPECTRAL_FLOOR_DBFS / 20) / math.sqrt(4 * sum(w * w for w in _WINDOW) / sum(_WINDOW) ** 2)


def percentile(values: list[float], pct: float) -> float:
    """Linear interpolation between closest ranks (the numpy default)."""
    ordered = sorted(values)
    position = (len(ordered) - 1) * pct / 100
    low = math.floor(position)
    high = min(low + 1, len(ordered) - 1)
    return ordered[low] + (ordered[high] - ordered[low]) * (position - low)


def ssim_summary(values: list[float]) -> dict:
    worst = sorted(range(len(values)), key=lambda i: (values[i], i))[:WORST_FRAMES]
    return {"frames_compared": len(values), "mean": sum(values) / len(values), "p5": percentile(values, 5),
            "min": min(values), "worst": [{"frame": i, "ssim": values[i]} for i in worst]}


def decode_f32(raw: bytes) -> array:
    samples = array("f")
    samples.frombytes(raw[: len(raw) - len(raw) % 4])
    return samples


def split_channels(samples: array, channels: int) -> list[array]:
    """Interleaved samples -> one array per channel."""
    return [array("f", samples[c::channels]) for c in range(channels)]


def worst_channel(values: list[dict]) -> dict:
    """The report's channel-free values: each the worst over the channels (see the module text)."""
    corr = min(values, key=lambda c: c["correlation"])
    lsd = [c["spectral"]["lsd_db"] for c in values if c["spectral"]["lsd_db"] is not None]
    diffs = [c["loudness"]["diff_lu"] for c in values]
    return {
        "correlation": corr["correlation"],
        "best_lag_ms": corr["best_lag_ms"], "correlation_at_best_lag": corr["correlation_at_best_lag"],
        "spectral": {"lsd_db": max(lsd) if len(lsd) == len(values) else None,
                     "frames": min(c["spectral"]["frames"] for c in values)},
        "diff_lu": None if None in diffs else max(diffs, key=abs),
    }


def pearson(x: array, y: array) -> float:
    n = min(len(x), len(y))
    if n == 0:
        return 0.0
    x, y = x[:n], y[:n]
    mx, my = sum(x) / n, sum(y) / n
    xs, ys = [v - mx for v in x], [v - my for v in y]
    sxx, syy = sum(map(operator.mul, xs, xs)), sum(map(operator.mul, ys, ys))
    quiet = n * SILENT_RMS * SILENT_RMS
    if sxx < quiet and syy < quiet:
        return 1.0
    if sxx < quiet or syy < quiet:
        return 0.0
    return sum(map(operator.mul, xs, ys)) / math.sqrt(sxx * syy)


def _decimate(x: array, factor: int) -> list[float]:
    return [sum(x[i:i + factor]) / factor for i in range(0, len(x) - factor + 1, factor)]


def best_lag(x: array, y: array) -> dict:
    """Shift of y in ms with the highest correlation: positive when y[t] = x[t + lag] (y plays earlier), negative when later."""
    rate = SAMPLE_RATE / LAG_DECIMATE
    xs, ys = _decimate(x, LAG_DECIMATE), _decimate(y, LAG_DECIMATE)
    reach = int(rate * LAG_MAX_MS / 1000)
    best = (-2.0, 0)
    for lag in range(-reach, reach + 1):
        a, b = (xs[max(lag, 0):], ys[max(-lag, 0):])
        n = min(len(a), len(b))
        if n < 8:
            continue
        a, b = a[:n], b[:n]
        ma, mb = sum(a) / n, sum(b) / n
        a, b = [v - ma for v in a], [v - mb for v in b]
        saa, sbb = sum(map(operator.mul, a, a)), sum(map(operator.mul, b, b))
        if saa < 1e-12 or sbb < 1e-12:
            continue
        r = sum(map(operator.mul, a, b)) / math.sqrt(saa * sbb)
        if r > best[0]:
            best = (r, lag)
    if best[0] < -1:
        return {"best_lag_ms": 0.0, "correlation_at_best_lag": None}
    return {"best_lag_ms": best[1] / rate * 1000, "correlation_at_best_lag": best[0]}


def _fft(z: list[complex]) -> list[complex]:
    """Iterative radix-2 FFT; len(z) is a power of two."""
    n = len(z)
    z = z[:]
    j = 0
    for i in range(1, n):
        bit = n >> 1
        while j & bit:
            j ^= bit
            bit >>= 1
        j ^= bit
        if i < j:
            z[i], z[j] = z[j], z[i]
    size = 2
    while size <= n:
        step = [cmath.exp(-2j * math.pi * k / size) for k in range(size // 2)]
        half = size // 2
        for start in range(0, n, size):
            for k in range(half):
                u, v = z[start + k], z[start + k + half] * step[k]
                z[start + k], z[start + k + half] = u + v, u - v
        size *= 2
    return z


def spectral_distance(x: array, y: array) -> dict:
    """Log-spectral distance in dB (see the module text). Both signals go through one complex FFT per frame."""
    n = min(len(x), len(y))
    size, hop = STFT_SIZE, STFT_HOP
    window = _WINDOW
    norm = 1 / sum(window)
    total, frames = 0.0, 0
    for start in range(0, n - size + 1, hop):
        z = _fft([complex(x[start + i] * window[i], y[start + i] * window[i]) for i in range(size)])
        acc = 0.0
        for k in range(size // 2 + 1):
            zk, zc = z[k], z[(size - k) % size].conjugate()
            ma = abs((zk + zc) / 2) * norm
            mb = abs((zk - zc) / 2) * norm
            d = 20 * math.log10(max(ma, _FLOOR) / max(mb, _FLOOR))
            acc += d * d
        total += math.sqrt(acc / (size // 2 + 1))
        frames += 1
    return {"lsd_db": total / frames if frames else None, "frames": frames}


def parse_ebur128(stderr: str) -> float | None:
    """Integrated loudness (LUFS) from the ebur128 summary; None when the track is silent (-inf)."""
    summary = stderr.rsplit("Integrated loudness:", 1)
    if len(summary) != 2:
        raise RuntimeError("ebur128 printed no summary")
    line = next((part for part in summary[1].splitlines() if part.strip().startswith("I:")), "")
    value = line.split()[1] if len(line.split()) > 1 else ""
    if value in ("-inf", "inf"):
        return None
    return float(value)
