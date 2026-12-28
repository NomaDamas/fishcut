# /// script
# requires-python = ">=3.11,<3.15"
# dependencies = ["numpy", "soundfile"]
#
# [tool.uv]
# exclude-newer = "2026-09-24T00:00:00Z"
# ///
"""나레이션, 음악 bed, 효과음을 한 믹스로 만든다.

    uv run packages/core/providers/visual/hyperframes/python/mix_audio.py [--project DIR] [--music synth|none|FILE]

입력: build/timeline.json, build/narration.wav, build/sfx.json(resolve_cues.py가 시각을 숫자로 바꾼 것. 없으면 효과음 없음),
      project.json의 voice_fx(선택. 나레이션 목소리 효과, 이 파일 옆 voice_fx.py),
      project.json의 music(선택. --music이 없을 때 깔 라이브러리 곡 {"bgm": id, "start": 초})
출력: build/stems/{voice,music,sfx}.wav, build/mix.wav(48kHz 24bit 스테레오), hf/assets/audio/mix.wav(16bit),
      build/audio-report.json(버스별 음량, 최종 LUFS와 true peak, 효과음 배치표)

- 점 소리는 타격점(hit)이 큐 시각에 오게 놓는다. 딱 치는 소리는 attack, 부풀어 오르는 소리는 peak
- 소리에 "skip": 초를 주면 파일 앞을 건너뛰고 그 뒤만 쓴다. 타격점, 길이, 음량, 늘이기는 모두 실제로 재생되는 소리로 잰다
- 깔기(bed) 소리에 "stretch": true를 주면 파일 전체(skip이 있으면 그 뒤 전체)를 음높이를 지키며 from~to 길이로
  늘이거나 줄인다(라이저의 꼭대기가 to에 온다). "duck": 0~1을 주면 말하는 동안 그만큼 줄인다(음악과 같은 포락선)
- voice_fx가 있으면 음성 버스에만 목소리 효과를 건 뒤 음량을 맞춘다. build/narration.wav는 그대로 둔다
- 말하는 동안 음악을 낮춘다(덕킹). 나레이션을 --voice-lufs로 맞춘 뒤 전체를 --target-lufs로 올리고,
  true peak가 -1 dBTP를 넘으면 리미터를 건다
- HyperFrames가 MP4에 넣는 AAC의 true peak도 -1 dBTP 이하가 되게 리미터 한계를 낮춘다.
  넘기면 HyperFrames가 곡 전체 음량을 내린다(#547)
- 난수는 시드를 고정해 같은 입력이면 같은 파일이 나온다
"""

import argparse
import json
import pathlib
import re
import shutil
import subprocess
import sys
import tempfile

import numpy as np
import soundfile as sf

COMMON = pathlib.Path(__file__).resolve().parent  # fit_music.py and voice_fx.py sit next to this file
sys.path.insert(0, str(COMMON))
from fit_music import clear_music_report, prepare_music  # noqa: E402
import voice_fx  # noqa: E402
import os

# The pinned ffmpeg/ffprobe the caller passes (the pinned build, #1114); never looked up on PATH.
FFMPEG = os.environ.get("FISHCUT_FFMPEG") or "FISHCUT_FFMPEG is not set"
FFPROBE = os.environ.get("FISHCUT_FFPROBE") or "FISHCUT_FFPROBE is not set"

SR = 48000
VOICE_LUFS = -16.0  # 나레이션을 맞추는 목표 음량. --voice-lufs 기본값이고 v2의 list_card_compose.py가 효과음 크기를 이 값에 맞춘다


def fail(msg):
    sys.exit(f"ERROR: {msg}")


def db(x):
    return 10 ** (x / 20)


def midi(m):
    return 440.0 * 2 ** ((m - 69) / 12)


def place(buf, x, t, gain=1.0):
    """x(모노 또는 스테레오)를 buf의 t초 위치에 더한다. 앞이 잘리면 잘린 만큼 버린다."""
    s = int(round(t * SR))
    if s >= len(buf):
        return
    if x.ndim == 1:
        x = np.stack([x, x], axis=1)
    if s < 0:
        x, s = x[-s:], 0
    e = min(len(buf), s + len(x))
    buf[s:e] += gain * x[: e - s]


def peak_norm(x, peak_db):
    return x / (np.max(np.abs(x)) + 1e-12) * db(peak_db)


def edge_fade(x, sec):
    n = len(x)
    ramp = np.minimum(
        1, np.minimum(np.arange(n), np.arange(n)[::-1]) / max(1, sec * SR)
    )
    return x * (ramp[:, None] if x.ndim == 2 else ramp)


def rms_1ms(x):
    m = x.mean(axis=1) if x.ndim == 2 else x
    n = int(0.001 * SR)
    fr = len(m) // n
    return np.sqrt(np.mean(m[: fr * n].reshape(fr, n) ** 2, axis=1))


def attack(x, within=0.15):
    """딱 치는 소리의 귀에 들리는 타격: 1ms RMS(선형 진폭)가 가장 가파르게 오르는 지점, 앞 within초 안.
    띵 계열은 수 ms 만에 거의 최대로 오른 뒤 한참 평평해서, 최댓값 위치로 맞추면 소리가 화면보다 수십 ms 먼저 난다."""
    # 앞에 무음 두 칸을 붙인다. 첫 1ms부터 최대인 소리(합성 클릭)는 파일 안에 오르는 구간이 없어서,
    # 붙이지 않으면 가장 덜 떨어지는 꼬리를 타격으로 잡는다
    r = np.concatenate([[0.0, 0.0], rms_1ms(x)[: int(within / 0.001)]])
    return max(0, int(np.argmax(r[2:] - r[:-2])) - 1) * 0.001


def peak(x):
    """부풀어 오르는 소리(휙)의 타격: 1ms RMS 꼭대기."""
    return int(np.argmax(rms_1ms(x))) * 0.001


# ---------------------------------------------------------------- 합성 효과음(라이선스 걱정 없는 기본값)
def synth_sound(name, rng):
    t = lambda d: np.arange(int(d * SR)) / SR  # noqa: E731
    if name == "click":
        tt = t(0.03)
        noise = np.diff(rng.standard_normal(len(tt) + 1)) * np.exp(-tt / 0.0015) * 0.5
        return noise + np.sin(2 * np.pi * 2400 * tt) * np.exp(-tt / 0.004)
    if name == "tick":
        tt = t(0.012)
        return np.sin(2 * np.pi * 3100 * tt) * np.exp(-tt / 0.0025)
    if name == "pop":
        tt = t(0.08)
        f = 520 + 480 * np.exp(-tt / 0.012)
        return (
            np.sin(2 * np.pi * np.cumsum(f) / SR)
            * np.minimum(1, tt / 0.002)
            * np.exp(-tt / 0.03)
        )
    if name == "ding":
        # C6 한 음, 0.3초 안에 잦아드는 짧은 벨. 높고 긴 벨은 K 가중 음량이 커서 나레이션 위로 튄다
        tt = t(0.8)
        f = midi(84)
        y = sum(
            a * np.sin(2 * np.pi * f * r * tt) * np.exp(-tt / d)
            for r, a, d in ((1, 1, 0.30), (2.76, 0.3, 0.12), (5.4, 0.12, 0.06))
        )
        return y * np.minimum(1, tt / 0.002)
    if name == "thud":
        # 낮은 쿵 한 번: 90Hz에서 50Hz로 떨어지는 사인, 0.25초. 경고와 빨강 순간에 쓴다
        tt = t(0.25)
        f = 50 + 40 * np.exp(-tt / 0.03)
        return (
            np.sin(2 * np.pi * np.cumsum(f) / SR)
            * np.minimum(1, tt / 0.003)
            * np.exp(-tt / 0.07)
        )
    if name == "whoosh":
        tt = t(0.5)
        top = 0.3
        env = np.where(tt < top, (tt / top) ** 2, np.exp(-(tt - top) / 0.06))
        out = np.zeros((len(tt), 2))
        for ch in range(2):
            n = rng.standard_normal(len(tt))
            lo = np.convolve(n, np.ones(8) / 8, "same")  # 약 6kHz 위를 깎고
            out[:, ch] = (
                lo - np.convolve(lo, np.ones(64) / 64, "same")
            ) * env  # 약 750Hz 아래를 뺀다
        return out
    fail(
        f"합성 소리 '{name}'는 없습니다. 쓸 수 있는 것: click, tick, pop, ding, thud, whoosh"
    )


SYNTH_RULE = {
    "click": "attack",
    "tick": "attack",
    "pop": "attack",
    "ding": "attack",
    "thud": "attack",
    "whoosh": "peak",
}


def load_file(path, tmp):
    x, sr = sf.read(path, dtype="float64", always_2d=True)
    if sr != SR:
        out = pathlib.Path(tmp) / (pathlib.Path(path).stem + f"-{SR}.wav")
        subprocess.run(
            [FFMPEG, "-v", "error", "-y", "-i", str(path), "-ar", str(SR), str(out)],
            check=True,
        )
        x, _ = sf.read(out, dtype="float64", always_2d=True)
    if x.shape[1] == 1:
        x = np.repeat(x, 2, axis=1)
    return x[:, :2]


SKIP_FADE = 0.01  # 건너뛴 자리는 파형 중간이라 그대로 시작하면 딸깍한다


def skip_seconds(name, s):
    """sounds.<name>.skip: 파일 앞을 건너뛸 초. 없으면 0"""
    skip = s.get("skip", 0)
    if isinstance(skip, bool) or not isinstance(skip, (int, float)) or skip < 0:
        fail(f"sounds.{name}.skip은 0 이상의 초 숫자여야 합니다: {skip!r}")
    return skip


def prepare_sounds(spec, rng, tmp):
    """반환: {이름: (소리, hit 초, 규칙)}. hit는 재생되는 소리의 처음에서 잰 값이다"""
    out = {}
    for name, s in spec.items():
        if "synth" in s:
            x = synth_sound(s["synth"], rng)
            rule = s.get("hit", SYNTH_RULE[s["synth"]])
        else:
            x = load_file(s["file"], tmp)
            rule = s.get("hit", "attack")
        skip = skip_seconds(name, s)
        if skip:  # keep은 건너뛴 뒤의 길이다
            cut = int(round(skip * SR))
            if cut >= len(x):
                fail(f"sounds.{name}.skip {skip}초가 소리 길이({len(x) / SR:.3f}초)를 넘습니다")
            x = x[cut:].copy()
            n = min(len(x), int(SKIP_FADE * SR))
            x[:n] *= np.linspace(0, 1, n)[:, None] if x.ndim == 2 else np.linspace(0, 1, n)
        if (
            "keep" in s
        ):  # 앞부분만 쓴다(예: 누름과 뗌이 두 번 울리는 클릭에서 누름만). 끝 30ms는 줄여 닫는다
            x = x[: int(s["keep"] * SR)].copy()
            n = min(len(x), int(0.03 * SR))
            x[-n:] *= (
                np.linspace(1, 0, n)[:, None] if x.ndim == 2 else np.linspace(1, 0, n)
            )
        if isinstance(rule, (int, float)):
            # 초 숫자는 파일에서 잰 자리다. skip을 더하거나 바꿔도 같은 소리가 큐에 온다
            hit, rule = float(rule) - skip, "manual"
            if hit < 0:
                fail(f"sounds.{name}.hit {rule}: 타격점이 건너뛴 앞부분(skip {skip}초) 안에 있습니다")
        elif rule == "attack":
            hit = attack(x)
        elif rule == "peak":
            hit = peak(x)
        else:
            fail(
                f"sounds.{name}.hit는 attack, peak, 초 숫자 중 하나여야 합니다: {rule!r}"
            )
        out[name] = (x, hit, rule)
    return out


def stretch(x, seconds, tmp):
    """x 전체를 음높이를 지키며 seconds 길이로 늘이거나 줄인다(ffmpeg atempo, 한 단계는 0.5~2배). 끝 10ms는 닫는다."""
    n = int(round(seconds * SR))
    factor = len(x) / SR / seconds
    steps = []
    while factor < 0.5:
        steps.append(0.5)
        factor /= 0.5
    while factor > 2.0:
        steps.append(2.0)
        factor /= 2.0
    steps.append(factor)
    src, out = pathlib.Path(tmp) / "stretch-in.wav", pathlib.Path(tmp) / "stretch-out.wav"
    sf.write(src, x, SR, subtype="FLOAT")
    subprocess.run([FFMPEG, "-v", "error", "-y", "-i", str(src), "-af",
                    ",".join(f"atempo={f:.6f}" for f in steps), "-ar", str(SR), "-c:a", "pcm_f32le", str(out)],
                   check=True)
    y, _ = sf.read(out, dtype="float64", always_2d=True)
    y = np.pad(y, ((0, max(0, n - len(y))), (0, 0)))[:n]
    close = min(n, int(0.01 * SR))
    y[n - close:] *= np.linspace(1, 0, close)[:, None]
    return y


def typing_segments(x, need, count):
    """키보드 소리 파일에서 타건이 촘촘한 구간 count개의 시작(초). 10ms RMS가 6dB 넘게 뛰는 프레임을 타건으로 센다."""
    mono = x.mean(axis=1)
    n = int(0.01 * SR)
    fr = len(mono) // n
    rms = np.sqrt(np.mean(mono[: fr * n].reshape(fr, n) ** 2, axis=1) + 1e-12)
    on = np.maximum(0, np.diff(20 * np.log10(rms), prepend=-120)) > 6
    win = int(need / 0.01)
    if win >= fr:
        fail(
            f"타이핑 소리 파일({fr * 0.01:.1f}초)이 가장 긴 타이핑 구간({need:.1f}초)보다 짧습니다. 더 긴 파일을 쓰세요"
        )
    score = np.convolve(on.astype(float), np.ones(win), "valid")
    picks = []
    for i in np.argsort(-score, kind="stable"):
        if all(abs(i - p) > win for p in picks):
            picks.append(int(i))
        if len(picks) == count:
            break
    if len(picks) < count:
        fail(
            f"타이핑 소리 파일에서 겹치지 않는 구간을 {count}개 찾지 못했습니다. 더 긴 파일을 쓰거나 타이핑 이벤트를 줄이세요"
        )
    return [p * 0.01 for p in picks]


def span_row(ev, kind, level, note, **extra):
    """The mix log row of an event that covers from..to (typing, bed, ticks). Extra keys come last."""
    return {
        "sound": ev["sound"],
        "kind": kind,
        "rule": None,
        "hit": ev["from"],
        "start": ev["from"],
        "to": ev["to"],
        "db": level,
        "note": note,
        **extra,
    }


def sfx_bus(spec, n_samples, rng, tmp, speech=None):
    """speech: 말소리 포락선(speech_env). "duck"을 준 깔기 소리가 쓴다"""
    bus = np.zeros((n_samples, 2))
    log = []
    sounds = prepare_sounds(spec.get("sounds", {}), rng, tmp)
    events = spec.get("events", [])
    # 같은 키보드 파일을 쓰는 타이핑 이벤트는 서로 다른 구간을 받는다
    typing = {}
    for ev in events:
        if ev.get("mode") == "typing":
            typing.setdefault(ev["sound"], []).append(ev)
    offsets = {}
    for name, evs in typing.items():
        need = max(e["to"] - e["from"] for e in evs) + 0.1
        for e, off in zip(evs, typing_segments(sounds[name][0], need, len(evs))):
            offsets[id(e)] = off
    for n, ev in enumerate(events):
        x, hit, rule = sounds[ev["sound"]]
        level = ev.get("db", -18)
        note = ev.get("note", "")
        mode = ev.get("mode", "point" if "at" in ev else None)
        if mode == "point":
            place(bus, peak_norm(x, level), ev["at"] - hit)
            log.append(
                {
                    "sound": ev["sound"],
                    "kind": "point",
                    "rule": rule,
                    "hit": round(ev["at"], 3),
                    "start": round(ev["at"] - hit, 3),
                    "db": level,
                    "note": note,
                }
            )
        elif mode == "typing":
            off = offsets[id(ev)]
            seg = x[int(off * SR) : int((off + ev["to"] - ev["from"] + 0.08) * SR)]
            place(bus, peak_norm(edge_fade(seg, 0.03), level), ev["from"])
            log.append(span_row(ev, "typing", level, note, source_offset=round(off, 2)))
        elif mode == "bed":
            off = ev.get("offset", 0.0)
            span = ev["to"] - ev["from"]
            if ev.get("stretch") and span <= 0:
                fail(f"events[{n}]: 늘이는 소리는 to({ev['to']})가 from({ev['from']})보다 뒤여야 합니다")
            if ev.get("stretch"):
                # skip 뒤의 소리 전체가 구간을 채운다. offset은 쓰지 않는다. 끝 10ms만 닫는다
                seg = stretch(x, span, tmp)
            else:
                seg = x[int(off * SR) : int((off + span) * SR)]
                if len(seg) < span * SR * 0.95:
                    fail(
                        f"events[{n}]: '{ev['sound']}' 파일이 offset {off}초부터 {span:.2f}초를 채우지 못합니다"
                    )
                seg = edge_fade(seg, 0.05)
            duck = float(ev.get("duck", 0))
            if not 0 <= duck <= 1:
                fail(f"events[{n}]: duck은 0~1이어야 합니다: {duck}")
            if duck:
                a = int(round(ev["from"] * SR))
                env = speech[a : a + len(seg)] if speech is not None else np.zeros(0)
                env = np.pad(env, (0, len(seg) - len(env)))
                seg = seg * (1 - duck * env)[:, None]
            place(bus, peak_norm(seg, level), ev["from"])
            row = span_row(ev, "bed", level, note)
            if ev.get("stretch"):
                row["stretch"] = round(span / (len(x) / SR), 3)
            if duck:
                row["duck"] = duck
            log.append(row)
        elif mode == "ticks":
            count = int(ev.get("count", 12))
            y = peak_norm(x, level)
            for k in range(count):
                p = (k + 1) / (count + 1)
                # 감속하는 카운터에 맞춰 앞은 촘촘하고 뒤로 갈수록 성기게(ease out의 역함수 근사)
                q = 1 - (1 - p) ** 0.5 if ev.get("ease", "out") == "out" else p
                place(bus, y, ev["from"] + (ev["to"] - ev["from"]) * q - hit)
            log.append(span_row(ev, "ticks", level, note, count=count))
        else:
            fail(
                f"events[{n}]: mode는 point(at), typing, bed, ticks(from, to) 중 하나여야 합니다: {mode!r}"
            )
    for row in log:
        skip = skip_seconds(row["sound"], spec["sounds"][row["sound"]])
        if skip:
            row["skip"] = skip
            if "source_offset" in row:  # 파일에서 잰 자리
                row["source_offset"] = round(row["source_offset"] + skip, 2)
    return bus, sorted(log, key=lambda r: r["start"])


# ---------------------------------------------------------------- 음악 bed(코드로 합성)
BARS = [  # (패드 보이싱, 베이스 루트) 한 마디 = 4박. 밝지만 들뜨지 않은 설명 영상용 진행
    ([50, 57, 60, 65], 38),  # Dm7
    ([46, 53, 57, 62], 34),  # Bbmaj7
    ([53, 57, 60, 67], 41),  # F(add9)
    ([48, 55, 60, 64], 36),  # C
]
FINAL = ([53, 57, 60, 64, 67], 29)  # Fmaj9, 락업 화음


def saw(f, t, partials=6):
    y = np.zeros_like(t)
    for n in range(1, partials + 1):
        if f * n > 9000:
            break
        y += np.sin(2 * np.pi * f * n * t) * (1 / n) * np.exp(-(n - 1) / 2.2)
    return y


def pad_chord(notes, dur, attack_s=0.35, release=0.6):
    n = int((dur + release) * SR)
    t = np.arange(n) / SR
    env = np.minimum(1, t / attack_s) * np.where(
        t < dur, 1.0, np.exp(-(t - dur) / (release / 3))
    )
    out = np.zeros((n, 2))
    for i, m in enumerate(notes):
        f = midi(m)
        for side, cents in ((0, -6), (1, 6)):
            out[:, side] += saw(f * 2 ** (cents / 1200), t + 0.013 * i) * env
    return out / len(notes)


def kick(rng):
    t = np.arange(int(0.45 * SR)) / SR
    f = 46 + 120 * np.exp(-t / 0.03)
    y = np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-t / 0.2)
    return y + rng.standard_normal(len(t)) * np.exp(-t / 0.002) * 0.25


def hat(rng):
    t = np.arange(int(0.08 * SR)) / SR
    x = np.diff(np.diff(rng.standard_normal(len(t)), prepend=0), prepend=0)  # 고역 강조
    return x * np.exp(-t / 0.018) * 0.35


def pluck(f, dur=0.3, decay=0.11):
    t = np.arange(int(dur * SR)) / SR
    y = np.sin(2 * np.pi * f * t) + 0.25 * np.sin(4 * np.pi * f * t)
    return y * np.minimum(1, t / 0.004) * np.exp(-t / decay)


def bass(f, dur=0.24):
    t = np.arange(int(dur * SR)) / SR
    y = (
        np.sin(2 * np.pi * f * t)
        + 0.35 * np.sin(4 * np.pi * f * t)
        + 0.12 * np.sin(6 * np.pi * f * t)
    )
    return y * np.minimum(1, t / 0.006) * np.exp(-t / 0.16)


def bell(f, dur=1.6):
    t = np.arange(int(dur * SR)) / SR
    y = sum(
        a * np.sin(2 * np.pi * f * r * t) * np.exp(-t / d)
        for r, a, d in ((1, 1, 0.9), (2.76, 0.35, 0.35), (5.4, 0.15, 0.18))
    )
    return y * np.minimum(1, t / 0.003)


def synth_music(n_samples, beat, end, duration, rng):
    """박자마다 킥과 하이햇, 8분음표 베이스와 아르페지오, 마디마다 패드. 락업(end)에서 끝 화음과 벨."""
    pad, drums, low, arp = (np.zeros((n_samples, 2)) for _ in range(4))
    bar_len = 4 * beat
    K, H = kick(rng), hat(rng)
    for b in range(int(np.ceil(end / bar_len))):
        t0 = b * bar_len
        notes, root = BARS[b % 4]
        place(
            pad,
            pad_chord(
                notes, min(bar_len, end - t0) + 0.05, attack_s=0.05 if b == 0 else 0.35
            ),
            t0,
        )
        for k in range(8):
            t = t0 + k * beat / 2
            if t >= end - 1e-6:
                break
            if k % 2 == 0:
                place(drums, K, t, 0.9)
            else:
                pan = np.array([0.8, 1.0]) if k % 4 == 1 else np.array([1.0, 0.8])
                place(drums, np.stack([H, H], 1) * pan, t, 0.55)
            place(low, bass(midi(root)), t, 0.8 if k % 2 == 0 else 0.55)
            place(arp, pluck(midi(notes[[1, 2, 3, 2][k % 4]] + 12)), t, 0.5)
    notes, root = FINAL
    place(
        pad,
        pad_chord(notes, max(0.3, duration - end - 0.6), attack_s=0.02, release=0.55)
        * 1.3,
        end,
    )
    place(low, bass(midi(root), dur=1.4) * 1.2, end)
    place(drums, kick(rng), end, 0.9)
    for i, m in enumerate([72, 76, 79]):
        place(arp, bell(midi(m)), end + 0.012 * i, 0.35)
    # 킥에 맞춘 사이드체인: 패드와 베이스가 박마다 숨 쉬어 박자가 들린다
    duck = np.ones(n_samples)
    for k in range(int(end / beat) + 1):
        s = int(k * beat * SR)
        e = min(n_samples, s + int(0.22 * SR))
        tt = np.arange(max(0, e - s)) / SR
        duck[s:e] = np.minimum(duck[s:e], 1 - 0.45 * np.exp(-tt / 0.07))
    pad *= duck[:, None]
    low *= duck[:, None]
    return pad * db(-19) + drums * db(-15) + low * db(-17) + arp * db(-27)


# ---------------------------------------------------------------- 측정과 믹스
def measure(path):
    """ffmpeg ebur128: (통합 LUFS, true peak dBFS)."""
    err = subprocess.run(
        [
            FFMPEG,
            "-hide_banner",
            "-nostats",
            "-i",
            str(path),
            "-af",
            "ebur128=peak=true",
            "-f",
            "null",
            "-",
        ],
        capture_output=True,
        text=True,
    ).stderr
    summary = err[err.rfind("Summary:") :]
    i = re.search(r"I:\s+(-?[\d.]+|-inf) LUFS", summary)
    tp = re.search(r"Peak:\s+(-?[\d.]+|-inf) dBFS", summary)
    if not i or not tp:
        fail(f"{path} 음량을 재지 못했습니다(ffmpeg ebur128 출력 없음)")
    return float(i.group(1)), float(tp.group(1))


# HyperFrames delivery path for the page's mix.wav: AAC 192k trimmed to the video frame count. Whenever that
# AAC's true peak is above -1 dBTP, 0.8.64 attenuated the whole track to -1.5 dBTP; 0.9.16 (#868) first runs a
# -3 dBTP true-peak limiter on the source and falls back to whole-track cuts. AAC can add ~1.5 dB of overshoot,
# so a mix limited to -1.6 dBFS sample peak can still trip the guard and come out of the MP4 quieter than
# mix.wav (#547).
DELIVERY_TRUE_PEAK = -1.0
# Stop 0.1 dB under the guard: ebur128 prints one decimal and the page reads the 16-bit copy.
DELIVERY_STOP = DELIVERY_TRUE_PEAK - 0.1
LIMIT_DB = -1.6
# AAC overshoot does not fall monotonically with the ceiling, so step down in small fixed steps and
# keep the first (highest, loudest) ceiling that passes. Eight steps reach -3.2 dB.
LIMIT_STEP = 0.2
LIMIT_STEPS = 8


def limit(src, dst, limit_db):
    subprocess.run(
        [
            FFMPEG,
            "-v",
            "error",
            "-y",
            "-i",
            str(src),
            "-af",
            f"alimiter=limit={limit_db:.2f}dB:attack=2:release=60:level=disabled",
            "-c:a",
            "pcm_s24le",
            str(dst),
        ],
        check=True,
    )


def delivery_true_peak(path, tmp, seconds):
    """True peak (dBTP) of the AAC HyperFrames would mux: the 16-bit page copy through its two AAC encodes."""
    page, first, second = tmp / "delivery.wav", tmp / "delivery-1.m4a", tmp / "delivery-2.m4a"
    dur = f"{seconds:.6f}"
    for args in (
        ["-i", str(path), "-c:a", "pcm_s16le", str(page)],
        ["-i", str(page), "-c:a", "aac", "-b:a", "192k", str(first)],
        ["-i", str(first), "-af", f"atrim=duration={dur},asetpts=PTS-STARTPTS",
         "-t", dur, "-c:a", "aac", "-b:a", "192k", str(second)],
    ):
        subprocess.run([FFMPEG, "-v", "error", "-y", *args], check=True)
    return measure(second)[1]


def deliver(src, final, tp, tmp, seconds):
    """Write final from src so mix.wav and the AAC HyperFrames muxes both stay at or under -1 dBTP.

    Returns (limit_db or None, delivered true peak, steps). The limiter only shaves peaks, so loudness
    barely moves, unlike HyperFrames' fallback that turns the whole track down.
    """
    limit_db = LIMIT_DB if tp > DELIVERY_TRUE_PEAK else None
    if limit_db is None:
        shutil.copyfile(src, final)
    else:
        limit(src, final, limit_db)
    steps = 0
    dtp = delivery_true_peak(final, tmp, seconds)
    while dtp > DELIVERY_STOP and steps < LIMIT_STEPS:
        steps += 1
        if limit_db is None:
            # An unlimited mix starts from its own sample peak, never above the usual ceiling.
            x, _ = sf.read(src, dtype="float64")
            limit_db = min(LIMIT_DB, 20 * np.log10(np.max(np.abs(x)) + 1e-12))
        limit_db -= LIMIT_STEP
        limit(src, final, limit_db)
        dtp = delivery_true_peak(final, tmp, seconds)
    return limit_db, dtp, steps


def speech_env(voice, n_samples):
    """말소리 포락선 0~1: 20ms RMS가 -38 dB를 넘으면 말하는 중. 어택 40ms, 릴리스 300ms로 펌핑 없이 따라간다."""
    n = int(0.02 * SR)
    fr = len(voice) // n
    rms = np.sqrt(np.mean(voice[: fr * n].reshape(fr, n) ** 2, axis=1) + 1e-12)
    on = (20 * np.log10(rms) > -38).astype(float)
    env = np.zeros_like(on)
    a, r = 1 - np.exp(-0.02 / 0.04), 1 - np.exp(-0.02 / 0.3)
    for i in range(len(on)):
        prev = env[i - 1] if i else 0
        env[i] = prev + (a if on[i] > prev else r) * (on[i] - prev)
    full = np.repeat(env, n)
    return (
        full[:n_samples]
        if len(full) >= n_samples
        else np.pad(full, (0, n_samples - len(full)))
    )


def write(path, x, subtype="PCM_24"):
    sf.write(path, x.astype(np.float32), SR, subtype=subtype)


def fx_plan(project, tl, duration):
    """project.json의 voice_fx를 build/timeline.json의 줄 발화 구간에 놓는다. 없으면 빈 목록.
    프리셋 이름 오타나 없는 줄 id는 믹스 전에 멈춘다."""
    try:
        cfg = voice_fx.project_config(project)
        if cfg is None:
            return []
        lines = tl.get("lines", [])
        voice_fx.check_config(
            cfg, [ln["id"] for ln in lines], where="project.json voice_fx"
        )
    except (OSError, ValueError) as exc:
        fail(str(exc))
    return voice_fx.plan(
        cfg, [(ln["id"], ln["speech_start"], ln["speech_end"]) for ln in lines], duration
    )


ROOT = pathlib.Path(__file__).resolve().parents[6]
MUSIC_FADE_IN = 0.1  # 곡 중간에서 시작하면 첫 샘플이 바로 커서 AAC 첫 프레임 true peak가 튄다(what-if-autorag, #845)


def profile_target_lufs(profile):
    policy_file = ROOT / "packages" / "core" / "templates" / "audio-mix.json"
    try:
        policy = json.loads(policy_file.read_text(encoding="utf-8"))
        target = policy["profiles"][profile]["target_lufs"]
        if isinstance(target, bool) or not isinstance(target, (int, float)):
            raise ValueError
        return float(target)
    except (OSError, KeyError, TypeError, ValueError) as exc:
        raise RuntimeError(
            f"오디오 믹스 프로필 {profile}의 target_lufs를 {policy_file}에서 읽을 수 없습니다"
        ) from exc


DEFAULT_TARGET_LUFS = profile_target_lufs("energetic")


def load_addons():
    """packages/core/addons/addons.py: the addon lookup the daemon's index.ts has, from the same addons.json."""
    addons_dir = str(pathlib.Path(__file__).resolve().parents[4] / "addons")  # packages/core/addons
    if addons_dir not in sys.path:
        sys.path.insert(0, addons_dir)
    import addons  # noqa: E402

    return addons


def install_audio_pack():
    """공용 소리 묶음을 받는 명령. 앱이면 `fishcut library install`, 체크아웃이면 `./fishcut library install`
    (앱의 터미널 명령은 앱 메뉴 「터미널 명령 설치…」로 만든다, #2278)."""
    return load_addons().install_command("audio-pack", ROOT)


def music_choice(project, given):
    """(음악, 곡에서 건너뛸 초). --music이 있으면 그것, 없으면 project.json의 music, 둘 다 없으면 synth.
    project.json의 music은 {"bgm": "<라이브러리 id>", "start": 초}이고 packages/core/library/audio/index.jsonl로 파일을 찾는다.
    파일은 데몬과 같은 순서로 찾는다: 데이터 폴더의 공용 소리 묶음 애드온, 그다음 색인 옆(packages/core/addons/addons.py)."""
    if given is not None:
        return given, 0.0
    try:
        cfg = json.loads((project / "project.json").read_text(encoding="utf-8"))
    except FileNotFoundError:
        return "synth", 0.0
    except (OSError, ValueError) as exc:
        fail(f"project.json을 읽지 못했습니다: {exc}")
    music = cfg.get("music") if isinstance(cfg, dict) else None
    if music is None:
        return "synth", 0.0
    start = music.get("start", 0) if isinstance(music, dict) else None
    if (not isinstance(music, dict) or not isinstance(music.get("bgm"), str)
            or isinstance(start, bool) or not isinstance(start, (int, float)) or start < 0):
        fail('project.json music는 {"bgm": "bgm_034", "start": 1.3} 꼴이어야 합니다')
    audio = ROOT / "packages" / "core" / "library" / "audio"
    index = audio / "index.jsonl"
    rows = [json.loads(ln) for ln in index.read_text(encoding="utf-8").splitlines() if ln.strip()] if index.is_file() else []
    row = next((r for r in rows if r.get("id") == music["bgm"]), None)
    if row is None:
        fail(f"project.json music.bgm {music['bgm']}가 packages/core/library/audio/index.jsonl에 없습니다. "
             f"{install_audio_pack()}로 받거나 music을 지우고 --music으로 고르세요")
    addons = load_addons()

    path = addons.library_audio_file(audio, str(row.get("path", "")))
    if path is None:
        where = addons.audio_pack_dir(audio) or ROOT / "packages" / "core" / "library"
        fail(f"{music['bgm']} 파일이 없습니다({where}). {install_audio_pack()}로 받으세요")
    return str(path), float(start)


def main():
    ap = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    ap.add_argument(
        "--project", default=".", help="쇼츠 프로젝트 폴더(기본: 현재 폴더)"
    )
    ap.add_argument(
        "--music",
        default=None,
        help="synth(코드로 합성), none, 또는 음악 파일 경로. 없으면 project.json의 music, 그것도 없으면 synth",
    )
    ap.add_argument(
        "--music-lufs",
        type=float,
        default=-24.0,
        help="음악 파일을 덕킹 전 이 음량으로 맞춘다",
    )
    ap.add_argument("--voice-lufs", type=float, default=VOICE_LUFS)
    ap.add_argument(
        "--target-lufs",
        type=float,
        default=DEFAULT_TARGET_LUFS,
        help="최종 믹스 통합 음량(쇼츠, 릴스 정규화 기준)",
    )
    ap.add_argument(
        "--duck",
        type=float,
        default=0.55,
        help="말하는 동안 음악에 곱할 값은 1 - duck(0.55면 약 -7dB)",
    )
    ap.add_argument("--seed", type=int, default=1, help="합성 소리 난수 시드")
    a = ap.parse_args()
    project = pathlib.Path(a.project).resolve()
    build = project / "build"
    for p, step in (
        (build / "timeline.json", "list_card_compose.py"),
        (build / "narration.wav", "list_card_compose.py"),
    ):
        if not p.exists():
            fail(f"{p}가 없습니다. {step}를 먼저 돌리세요")
    if (project / "script" / "sfx.json").exists() and not (build / "sfx.json").exists():
        fail(
            "script/sfx.json이 있는데 build/sfx.json이 없습니다. resolve_cues.py를 먼저 돌리세요"
        )
    tl = json.loads((build / "timeline.json").read_text())
    n_samples = int(round(tl["duration"] * SR))
    fx_regions = fx_plan(project, tl, n_samples / SR)
    a.music, music_start = music_choice(project, a.music)
    end = next(
        (s["start"] for s in tl["scenes"] if s["id"] == "end"), tl["narration_end"]
    )
    spec = (
        json.loads((build / "sfx.json").read_text())
        if (build / "sfx.json").exists()
        else {}
    )
    (build / "stems").mkdir(parents=True, exist_ok=True)

    with tempfile.TemporaryDirectory(dir=build) as tmp:
        tmp = pathlib.Path(tmp)
        voice, sr = sf.read(build / "narration.wav", dtype="float64")
        if voice.ndim == 2:
            voice = voice.mean(axis=1)
        if sr != SR:
            fail(
                f"narration.wav가 {sr}Hz입니다. 48kHz 파일을 쓰세요"
            )
        voice = np.pad(voice, (0, max(0, n_samples - len(voice))))[:n_samples]
        fx_report = None
        if fx_regions:
            # 효과를 먼저 걸고 아래에서 음량을 맞춘다. 덕킹(speech_env)도 효과 뒤 목소리를 따른다
            write(tmp / "voice-dry.wav", voice, subtype="FLOAT")
            fx_report = voice_fx.apply(
                tmp / "voice-dry.wav", tmp / "voice-fx.wav", fx_regions, n_samples / SR
            )
            voice, _ = sf.read(tmp / "voice-fx.wav", dtype="float64")
            if voice.ndim == 2:
                voice = voice.mean(axis=1)
            voice = np.pad(voice, (0, max(0, n_samples - len(voice))))[:n_samples]
        write(tmp / "voice.wav", np.stack([voice, voice], 1))
        vi, _ = measure(tmp / "voice.wav")
        voice *= db(a.voice_lufs - vi)
        v2 = np.stack([voice, voice], 1)

        music_fit = None
        if a.music == "synth":
            music = synth_music(
                n_samples,
                tl["beat"],
                end,
                tl["duration"],
                np.random.default_rng(a.seed),
            )
        elif a.music == "none":
            music = np.zeros((n_samples, 2))
        else:
            src = pathlib.Path(a.music).expanduser()
            if not src.exists():
                fail(f"음악 파일이 없습니다: {src}")
            try:
                music_fit = prepare_music(src, tl["duration"], build, start=music_start,
                                          narration=build / "narration.wav")
            except (OSError, ValueError) as exc:
                fail(str(exc))
            music = load_file(pathlib.Path(music_fit["path"]), tmp)
            # 길이가 충분하면 fit_music은 원곡을 그대로 돌려주고 start만 알린다(맞춘 곡은 이미 start부터다)
            skip = int(round(music_fit.get("start", 0) * SR))
            music = music[skip:][:n_samples]
            if skip:
                fade_in = min(len(music), int(MUSIC_FADE_IN * SR))
                music[:fade_in] *= np.linspace(0, 1, fade_in)[:, None]
            music = np.pad(music, ((0, n_samples - len(music)), (0, 0)))
            write(tmp / "music-raw.wav", music)
            mi, _ = measure(tmp / "music-raw.wav")
            music *= db(a.music_lufs - mi)
        speech = speech_env(voice, n_samples)
        music = music * (1 - a.duck * speech)[:, None]
        # 곡 끝에는 페이드아웃을 걸지 않는다(.agents/skills/fishcut/references/audio-mix.md). 이 80 ms는 곡을 자르는 자리의 클릭만 막는다
        tail = int(0.08 * SR)
        music[-tail:] *= np.linspace(1, 0, tail)[:, None]
        fx, log = sfx_bus(spec, n_samples, np.random.default_rng(a.seed + 1), tmp, speech)

        mix = v2 + music + fx
        write(tmp / "mix-pre.wav", mix)
        i0, _ = measure(tmp / "mix-pre.wav")
        mix *= db(a.target_lufs - i0)
        write(tmp / "mix-gain.wav", mix)
        i1, tp1 = measure(tmp / "mix-gain.wav")
        final = build / "mix.wav"
        # 목표 -1 dBTP보다 0.6dB 낮게 잡는다. 리미터는 샘플 피크를 보므로 true peak가 조금 넘친다.
        # MP4에 들어갈 AAC가 -1 dBTP를 넘으면 한계를 더 낮춘다
        limit_db, dtp, steps = deliver(
            tmp / "mix-gain.wav", final, tp1, tmp, n_samples / SR
        )
        limited = limit_db is not None
        fi, ftp = measure(final)
        stems = {"voice": v2, "music": music, "sfx": fx}
        stem_lufs = {}
        for k, v in stems.items():
            write(build / "stems" / f"{k}.wav", v)
            stem_lufs[k] = (
                measure(build / "stems" / f"{k}.wav")[0] if np.any(v) else None
            )

    out = project / "hf" / "assets" / "audio"
    out.mkdir(parents=True, exist_ok=True)
    subprocess.run(
        [
            FFMPEG,
            "-v",
            "error",
            "-y",
            "-i",
            str(final),
            "-c:a",
            "pcm_s16le",
            str(out / "mix.wav"),
        ],
        check=True,
    )
    rep = {
        "targets": {
            "voice_lufs": a.voice_lufs,
            "mix_lufs": a.target_lufs,
            "true_peak_max": -1.0,
        },
        "music": a.music,
        "music_fit": music_fit,
        "voice_lufs": round(stem_lufs["voice"], 1),
        "music_lufs": None
        if stem_lufs["music"] is None
        else round(stem_lufs["music"], 1),
        "sfx_lufs": None if stem_lufs["sfx"] is None else round(stem_lufs["sfx"], 1),
        "pre_mix_lufs": round(i0, 1),
        "after_gain": {"lufs": round(i1, 1), "true_peak": round(tp1, 1)},
        "final": {"lufs": round(fi, 1), "true_peak": round(ftp, 1), "limiter": limited},
        # HyperFrames가 MP4에 넣을 AAC를 같은 방식으로 인코딩해 잰 값(#547)
        "delivery": {
            "true_peak": round(dtp, 1),
            "limit_db": None if limit_db is None else round(limit_db, 2),
            "steps": steps,
        },
        "sfx": log,
    }
    if fx_report is not None:
        rep["voice_fx"] = fx_report
    (build / "audio-report.json").write_text(
        json.dumps(rep, ensure_ascii=False, indent=1)
    )
    if music_fit is None:
        clear_music_report(build)
    print(json.dumps({k: v for k, v in rep.items() if k != "sfx"}, ensure_ascii=False))
    for r in log:
        print(f"  {r['start']:6.2f}  {r['kind']:6s} {r['sound']:12s} {r['note']}")
    if ftp > -1.0 or abs(fi - a.target_lufs) > 1.0:
        print(
            f"WARN: 최종 {fi:.1f} LUFS, {ftp:.1f} dBTP. 목표는 {a.target_lufs} LUFS, -1 dBTP 이하",
            file=sys.stderr,
        )
    if dtp > DELIVERY_TRUE_PEAK:
        print(
            f"WARN: MP4용 AAC true peak {dtp:.1f} dBTP. HyperFrames가 전체 음량을 내립니다",
            file=sys.stderr,
        )


if __name__ == "__main__":
    main()
