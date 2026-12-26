"""Narration voice-effect presets (#835): the catalog, the project.json checks, the regions and the
filter graph both mixers run, and the effect on real audio (FFmpeg)."""

import array
import json
import math
import os
import sys
import wave
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[7]
sys.path.insert(0, str(ROOT / "packages/core/providers/visual/hyperframes/python"))
import voice_fx  # noqa: E402

# The pinned ffmpeg/ffprobe the caller passes (the pinned build, #1114); never looked up on PATH.
FFMPEG = os.environ.get("FISHCUT_FFMPEG") or "FISHCUT_FFMPEG is not set"
FFPROBE = os.environ.get("FISHCUT_FFPROBE") or "FISHCUT_FFPROBE is not set"
NEEDS_FFMPEG = pytest.mark.skipif(not os.path.exists(FFMPEG), reason="the pinned ffmpeg (./fishcut ffmpeg build)")
SR = 48000



def catalog_file(tmp_path, presets):
    path = tmp_path / "voice-fx.json"
    path.write_text(json.dumps({"schema": voice_fx.SCHEMA, "presets": presets}), encoding="utf-8")
    return path


def good_preset(chain="highpass=f=300"):
    return {"label": {"ko": "무전기", "en": "Radio"}, "description": {"ko": "설명", "en": "text"}, "filter": chain}


# ---------------------------------------------------------------- catalog


def test_catalog_holds_radio_and_megaphone_band_limited_and_without_limiter_delay():
    # The values live in voice-fx.json; this checks the properties every preset must keep.
    catalog = voice_fx.load_catalog()
    assert {"radio", "megaphone", "room"} <= set(catalog)
    for name in ("radio", "megaphone"):
        steps = catalog[name]["filter"].split(",")
        assert steps[0].startswith("highpass=") and steps[1].startswith("lowpass="), name
    for name, preset in catalog.items():
        text = voice_fx.LABEL.sub("", preset.get("filter") or preset["graph"])
        # a limiter that does not compensate its lookahead moves the voice off the caption times (~5 ms)
        for step in text.replace(";", ",").split(","):
            if step.startswith("alimiter="):
                assert "latency=1" in step.split(":") and "level=0" in step.split(":"), name
    # the room's noise impulse response has a fixed seed, so the same input gives the same reverb
    assert "seed=" in catalog["room"]["graph"]


def test_a_graph_preset_is_renamed_inside_its_branch_and_stacks_after_a_chain():
    catalog = voice_fx.load_catalog()
    text = voice_fx.branch("megaphone+room", "[x]", "[y]", "t", catalog)
    first, *rest = text.split(";")
    assert first == f"[x]{catalog['megaphone']['filter']}[ts1]"
    room = ";".join(rest)
    assert room.startswith("[ts1]asplit[t1d][t1s];") and room.endswith("[y]")
    assert "[in]" not in room and "[out]" not in room and "[d]" not in room
    assert voice_fx.branch("radio", "[a]", "[b]", "t", catalog) == f"[a]{catalog['radio']['filter']}[b]"


@pytest.mark.parametrize("presets, message", [
    ({}, "non-empty"),
    ({"none": good_preset()}, "not 'none'"),
    ({"Radio": good_preset()}, "lowercase"),
    ({"radio": {**good_preset(), "extra": 1}}, "exactly label"),
    ({"radio": {**good_preset(), "label": {"ko": "무전기"}}}, "'ko' and 'en'"),
    ({"radio": good_preset("highpass=f=300[x];[x]lowpass")}, "one FFmpeg filter chain"),
    ({"radio": good_preset("aeval=exprs='val(0)'")}, "one FFmpeg filter chain"),
    ({"room": {**{k: v for k, v in good_preset().items() if k != "filter"}, "graph": "[in]anull[x]"}}, "from \\[in\\] to \\[out\\]"),
    ({"room": {**{k: v for k, v in good_preset().items() if k != "filter"}, "graph": "[0:a]anull[out];[in]anull[x]"}},
     "no quotes or input streams"),
    ({"room": {**good_preset(), "graph": "[in]anull[out]"}}, "one of filter or graph"),
])
def test_a_malformed_catalog_names_the_entry(tmp_path, presets, message):
    with pytest.raises(ValueError, match=message):
        voice_fx.load_catalog(catalog_file(tmp_path, presets))


# ---------------------------------------------------------------- project.json voice_fx


def test_a_valid_config_has_no_problems():
    assert voice_fx.config_problems(None, ["l1"]) == []
    assert voice_fx.config_problems({"preset": "radio"}, ["l1"]) == []
    assert voice_fx.config_problems({"preset": "none", "lines": {"l1": "megaphone"}}, ["l1", "l2"]) == []
    assert voice_fx.config_problems({"preset": "radio", "lines": {"l2": "none"}}, ["l1", "l2"]) == []
    # before a script exists the line ids are not checked, the preset names are
    assert voice_fx.config_problems({"lines": {"l9": "radio"}}, None) == []


def test_a_preset_typo_and_an_unknown_line_fail_with_a_hint():
    problems = voice_fx.config_problems(
        {"preset": "radoi", "lines": {"l3": "megafone+rom", "l2": "room+room", "intro": "radio"}, "mode": "x"},
        ["l1", "l2", "l3"],
    )
    options = f"use one of: {', '.join(sorted(voice_fx.load_catalog()))}, or 'none'; stack them with '+'"
    assert problems == [
        "voice_fx has unknown keys ['mode']; it takes 'preset' and 'lines'",
        f"voice_fx.preset 'radoi' is not a voice effect (did you mean 'radio'?); {options}",
        f"voice_fx.lines.l3 'megafone+rom' is not a voice effect (did you mean 'megaphone+room'?); {options}",
        f"voice_fx.lines.l2 'room+room' is not a voice effect (a preset appears twice); {options}",
        "voice_fx.lines names line 'intro' that the script does not have; lines: l1, l2, l3",
    ]
    assert voice_fx.config_problems({"lines": {"l1": "megaphone+room", "l2": "none+room"}}, ["l1", "l2"]) == [
        f"voice_fx.lines.l2 'none+room' is not a voice effect; {options}"
    ]
    with pytest.raises(ValueError, match="seg:12"):
        voice_fx.check_config({"lines": {"seg:12": "radio"}}, ["seg:0", "seg:1"], where="project.json voice_fx")
    assert voice_fx.config_problems("radio", []) and voice_fx.config_problems({"lines": ["l1"]}, ["l1"])


# ---------------------------------------------------------------- regions and weights

LINES = [("l1", 0.2, 2.0), ("l2", 2.4, 4.0), ("l3", 4.5, 6.0)]


def weights_at(regions, duration, t):
    """Each preset's weight at time t, evaluated from the FFmpeg expressions the graph uses."""
    env = {"__builtins__": {}, "clip": lambda x, lo, hi: min(max(x, lo), hi), "min": min, "t": t}
    # eval of the module's own arithmetic (numbers, t, clip, min), the same text FFmpeg evaluates
    return {p: eval(voice_fx.weight_expr(rs, duration), env)  # noqa: S307
            for p, rs in voice_fx.by_preset(regions).items()}


def test_a_whole_narration_preset_is_one_region_with_weight_one():
    regions = voice_fx.plan({"preset": "radio"}, LINES, 7.0)
    assert regions == [{"preset": "radio", "start": 0.0, "end": 7.0, "fade_in": 0.0, "fade_out": 0.0,
                        "lines": ["l1", "l2", "l3"]}]
    assert voice_fx.weight_expr(regions, 7.0) == "1"
    assert voice_fx.plan({"preset": "none"}, LINES, 7.0) == [] and voice_fx.plan(None, LINES, 7.0) == []


def test_a_line_owns_the_time_from_pause_middle_to_pause_middle():
    regions = voice_fx.plan({"lines": {"l2": "megaphone"}}, LINES, 7.0)
    assert regions == [{"preset": "megaphone", "start": 2.2, "end": 4.25, "fade_in": voice_fx.FADE, "fade_out": voice_fx.FADE,
                        "lines": ["l2"]}]
    w = lambda t: weights_at(regions, 7.0, t)["megaphone"]  # noqa: E731
    assert w(2.0) == 0 and w(2.4) == 1 and w(4.0) == 1 and w(4.3) == 0
    assert w(2.2) == pytest.approx(0.5)  # the crossfade is centred in the pause


def test_neighbouring_lines_merge_and_none_cuts_a_whole_preset():
    regions = voice_fx.plan({"preset": "radio", "lines": {"l3": "none"}}, LINES, 7.0)
    assert [(r["preset"], r["start"], r["end"], r["lines"]) for r in regions] == [
        ("radio", 0.0, 4.25, ["l1", "l2"])
    ]
    mixed = voice_fx.plan({"preset": "radio", "lines": {"l2": "megaphone"}}, LINES, 7.0)
    assert [(r["preset"], r["lines"]) for r in mixed] == [("radio", ["l1"]), ("megaphone", ["l2"]), ("radio", ["l3"])]
    # across every switch the weights add to 1 (dry gets 1 - sum), never more
    for k in range(0, 701):
        total = sum(weights_at(mixed, 7.0, k / 100).values())
        assert total == pytest.approx(1.0)


def test_the_crossfade_shrinks_to_a_short_pause():
    regions = voice_fx.plan({"lines": {"b": "radio"}}, [("a", 0.0, 1.0), ("b", 1.01, 2.0), ("c", 2.0, 3.0)], 3.0)
    assert regions[0]["fade_in"] == pytest.approx(0.01) and regions[0]["fade_out"] == voice_fx.MIN_FADE


def test_the_graph_splits_the_dry_voice_and_one_branch_per_preset():
    regions = voice_fx.plan({"preset": "radio", "lines": {"l2": "megaphone"}}, LINES, 7.0)
    graph = voice_fx.voice_graph(regions, 7.0, {"radio": -3.5, "megaphone": 1.25})
    chains = voice_fx.load_catalog()
    assert graph.startswith("[0:a]aresample=48000,asplit=3[vfx0][vfx1][vfx2];[vfx0]aeval=exprs='val(ch)*(1-(")
    assert f";[vfx1]{chains['megaphone']['filter']}[vfxc1];[vfxc1]volume=1.250dB,aeval=" in graph
    assert f";[vfx2]{chains['radio']['filter']}[vfxc2];[vfxc2]volume=-3.500dB,aeval=" in graph
    assert graph.endswith("[vfxdry][vfxw1][vfxw2]amix=inputs=3:duration=first:dropout_transition=0:normalize=0[voice]")
    whole = voice_fx.voice_graph(voice_fx.plan({"preset": "radio"}, LINES, 7.0), 7.0, {})
    assert "aeval=exprs='val(ch)*(1-((1)))'" in whole and "volume=0.000dB,aeval=exprs='val(ch)*(1)'" in whole


# ---------------------------------------------------------------- real audio


def tone_lines(path):
    """Three 'lines' of 100 Hz + 1 kHz + 6 kHz at 0.2-1.2, 1.6-2.6, 3.0-4.0 s; 4.4 s, 16-bit mono."""
    n = int(4.4 * SR)
    data = array.array("h", [0] * n)
    for a, b in ((0.2, 1.2), (1.6, 2.6), (3.0, 4.0)):
        for i in range(int(a * SR), int(b * SR)):
            t = i / SR
            data[i] = int(6000 * (math.sin(2 * math.pi * 100 * t) + math.sin(2 * math.pi * 1000 * t)
                                  + math.sin(2 * math.pi * 6000 * t)))
    with wave.open(str(path), "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(SR)
        w.writeframes(data.tobytes())
    return [x / 32768 for x in data]


def read_float_wav(path):
    raw = Path(path).read_bytes()
    at = 12
    while raw[at:at + 4] != b"data":
        at += 8 + int.from_bytes(raw[at + 4:at + 8], "little")
    size = int.from_bytes(raw[at + 4:at + 8], "little")
    return array.array("f", raw[at + 8:at + 8 + size]).tolist()


def band_level(x, freq):
    """Amplitude of one frequency in x (Goertzel)."""
    k = 2 * math.cos(2 * math.pi * freq / SR)
    s1 = s2 = 0.0
    for v in x:
        s1, s2 = v + k * s1 - s2, s1
    return math.sqrt(max(0.0, s1 * s1 + s2 * s2 - k * s1 * s2)) / len(x) * 2


@NEEDS_FFMPEG
def test_a_line_effect_band_limits_that_line_and_leaves_the_others_bit_exact(tmp_path):
    dry = tone_lines(tmp_path / "narration.wav")
    lines = [("l1", 0.2, 1.2), ("l2", 1.6, 2.6), ("l3", 3.0, 4.0)]
    regions = voice_fx.plan({"lines": {"l2": "radio"}}, lines, 4.4)
    report = voice_fx.apply(tmp_path / "narration.wav", tmp_path / "voice.wav", regions, 4.4)
    out = read_float_wav(tmp_path / "voice.wav")
    assert len(out) == len(dry)
    assert report["regions"] == [{"preset": "radio", "start": 1.4, "end": 2.8, "lines": ["l2"]}]
    # outside the region and its crossfade the voice is the narration, sample for sample
    for a, b in ((0, int(1.38 * SR)), (int(2.82 * SR), len(dry))):
        assert out[a:b] == pytest.approx(dry[a:b], abs=0)
    span = slice(int(1.8 * SR), int(2.4 * SR))
    before, after = dry[span], out[span]
    low, mid, high = (band_level(after, f) / band_level(before, f) for f in (100, 1000, 6000))
    # against the 1 kHz band (the loudness match lifts the whole line): 100 Hz about -20 dB, 6 kHz about -10 dB
    assert low / mid < 0.15 and high / mid < 0.4, (low, mid, high)
    # the effect keeps the line on its caption times: no limiter delay
    lead = next(i for i, v in enumerate(out[int(1.5 * SR):]) if abs(v) > 0.01)
    assert abs(lead - int(0.1 * SR)) < 48, lead


@NEEDS_FFMPEG
def test_a_stacked_room_reverb_is_deterministic_on_time_and_leaves_the_other_lines_alone(tmp_path):
    dry = tone_lines(tmp_path / "narration.wav")
    lines = [("l1", 0.2, 1.2), ("l2", 1.6, 2.6), ("l3", 3.0, 4.0)]
    regions = voice_fx.plan({"lines": {"l2": "megaphone+room"}}, lines, 4.4)
    report = voice_fx.apply(tmp_path / "narration.wav", tmp_path / "a.wav", regions, 4.4)
    voice_fx.apply(tmp_path / "narration.wav", tmp_path / "b.wav", regions, 4.4)
    assert (tmp_path / "a.wav").read_bytes() == (tmp_path / "b.wav").read_bytes()  # fixed-seed IR
    assert report["regions"][0]["preset"] == "megaphone+room" and set(report["gain_db"]) == {"megaphone+room"}
    out = read_float_wav(tmp_path / "a.wav")
    assert len(out) == len(dry)
    for a, b in ((0, int(1.38 * SR)), (int(2.82 * SR), len(dry))):
        assert out[a:b] == pytest.approx(dry[a:b], abs=0)
    # the line starts on its caption time: the direct sound is not delayed by the reverb or limiter
    lead = next(i for i, v in enumerate(out[int(1.5 * SR):]) if abs(v) > 0.01)
    assert abs(lead - int(0.1 * SR)) < 48, lead
    # and the room rings on after the line ends, inside the line's own region (up to the pause middle)
    plain = voice_fx.plan({"lines": {"l2": "megaphone"}}, lines, 4.4)
    voice_fx.apply(tmp_path / "narration.wav", tmp_path / "c.wav", plain, 4.4)
    tail = slice(int(2.62 * SR), int(2.75 * SR))
    energy = lambda x: sum(v * v for v in x[tail])  # noqa: E731
    assert energy(out) > 10 * energy(read_float_wav(tmp_path / "c.wav")), (energy(out),)


@NEEDS_FFMPEG
def test_each_preset_is_matched_to_the_dry_loudness_of_its_lines(tmp_path):
    tone_lines(tmp_path / "narration.wav")
    lines = [("l1", 0.2, 1.2), ("l2", 1.6, 2.6), ("l3", 3.0, 4.0)]
    regions = voice_fx.plan({"preset": "megaphone"}, lines, 4.4)
    report = voice_fx.apply(tmp_path / "narration.wav", tmp_path / "voice.wav", regions, 4.4)
    dry = voice_fx.integrated_lufs(tmp_path / "narration.wav")
    wet = voice_fx.integrated_lufs(tmp_path / "voice.wav")
    assert abs(wet - dry) < 0.5, (dry, wet, report)
