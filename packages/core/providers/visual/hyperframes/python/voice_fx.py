"""Narration voice-effect presets (radio, megaphone, room) on the voice bus of either engine's mix (#835).

The presets are data: `packages/core/providers/speech/voice-fx.json` names each one with a label, a description and
either one linear FFmpeg filter chain (`filter`) or a small graph from `[in]` to `[out]` (`graph`, for
effects that mix the dry voice back in, like the room reverb). A project picks them in `project.json`:

    "voice_fx": {"preset": "radio"}                                   whole narration
    "voice_fx": {"lines": {"l07": "megaphone"}}                       only these lines
    "voice_fx": {"preset": "radio", "lines": {"l09": "none"}}        whole narration but l09
    "voice_fx": {"lines": {"l07": "megaphone+room"}}                  stacked, applied left to right

A stack names presets joined by '+'; each preset's chain lives once in the catalog.

Line ids are the `script/lines.json` ids for HyperFrames and `seg:N` (0-based sentence, as in
scenes.json times) for the FFmpeg `post` renderer. The mixers call `apply()` on the narration they
were given and keep `build/narration.wav` and the alignment inputs untouched, so captions do not move.

Each line owns the time from the middle of the pause before it to the middle of the pause after it;
the effect switches there with a short linear crossfade inside the pause. Every preset's output is
matched in loudness to the dry narration over the spans it covers, so an effected line sits at the
level of its neighbours, and the mixer then normalises the whole voice bus as before. A project
without `voice_fx` never reaches this module, so its mix is byte-identical to a mix without it.

Standard library only: the FFmpeg mixer runs on the plain interpreter.
"""

from __future__ import annotations

import difflib
import json
import os
import re
import subprocess
from pathlib import Path
from typing import Any, Iterable

CATALOG = Path(__file__).resolve().parents[6] / "packages/core/providers/speech/voice-fx.json"
SCHEMA = "fishcut/voice-fx/1"
NONE = "none"
CONFIG_KEYS = {"preset", "lines"}
# Longest crossfade at a switch between two presets (or a preset and the dry voice), seconds. It is
# centred on the middle of the pause between two lines and shrinks to the pause when the pause is shorter.
FADE = 0.03
MIN_FADE = 0.005
SR = 48000
NAME = re.compile(r"[a-z][a-z0-9-]*")
LABEL = re.compile(r"\[([a-z][a-z0-9_]*)\]")


def load_catalog(path: Path = CATALOG) -> dict[str, dict[str, Any]]:
    """The presets by name. Raises ValueError naming the first malformed entry."""
    data = json.loads(Path(path).read_text(encoding="utf-8"))
    if not isinstance(data, dict) or data.get("schema") != SCHEMA:
        raise ValueError(f"{path}: schema must be {SCHEMA!r}")
    presets = data.get("presets")
    if not isinstance(presets, dict) or not presets:
        raise ValueError(f"{path}: presets must be a non-empty object")
    for name, preset in presets.items():
        where = f"{path}: presets.{name}"
        if not NAME.fullmatch(name) or name == NONE:
            raise ValueError(f"{where}: a name is lowercase letters, digits and '-', and not '{NONE}'")
        kind = {"filter", "graph"} & set(preset) if isinstance(preset, dict) else set()
        if len(kind) != 1 or set(preset) != {"label", "description", *kind}:
            raise ValueError(f"{where}: needs exactly label, description and one of filter or graph")
        for key in ("label", "description"):
            text = preset[key]
            if not isinstance(text, dict) or set(text) != {"ko", "en"} or not all(
                isinstance(v, str) and v.strip() for v in text.values()
            ):
                raise ValueError(f"{where}.{key}: needs non-empty 'ko' and 'en' text")
        if "filter" in preset:
            chain = preset["filter"]
            # One linear chain: labels or ';' would let a preset rewire the mixer's graph.
            if not isinstance(chain, str) or not chain.strip() or any(c in chain for c in "[];'\""):
                raise ValueError(f"{where}.filter: one FFmpeg filter chain without labels, ';' or quotes")
        else:
            graph = preset["graph"]
            labels = LABEL.findall(graph) if isinstance(graph, str) else []
            if (not labels or any(c in graph for c in "'\"") or labels.count("in") != 1
                    or labels.count("out") != 1 or "[0:" in graph):
                raise ValueError(f"{where}.graph: an FFmpeg graph from [in] to [out] (each once) with "
                                 "lowercase labels and no quotes or input streams")
    return presets


def stages(name: str) -> list[str]:
    """The presets of a stack: 'megaphone+room' -> ['megaphone', 'room']."""
    return name.split("+")


def _choices(catalog: dict[str, Any]) -> str:
    return ", ".join(sorted(catalog))


def _unknown_preset(where: str, value: Any, catalog: dict[str, Any], allow_none: bool) -> str | None:
    if isinstance(value, str) and allow_none and value == NONE:
        return None
    parts = stages(value) if isinstance(value, str) else []
    if parts and all(p in catalog for p in parts) and len(set(parts)) == len(parts):
        return None
    options = _choices(catalog) + (f", or '{NONE}'" if allow_none else "") + "; stack them with '+'"
    hint = ""
    if isinstance(value, str):
        names = [*catalog, NONE] if allow_none else list(catalog)
        fixed = [p if p in catalog else (difflib.get_close_matches(p, names, n=1) or [None])[0] for p in parts]
        if len(set(parts)) != len(parts):
            hint = " (a preset appears twice)"
        elif all(fixed) and fixed != parts:
            hint = f" (did you mean '{'+'.join(fixed)}'?)"
    return f"{where} {value!r} is not a voice effect{hint}; use one of: {options}"


def preset_problem(name: Any, catalog: dict[str, Any] | None = None, where: str = "preset") -> str | None:
    """None when `name` is a preset or a '+' stack of presets ('none' is not one)."""
    return _unknown_preset(where, name, load_catalog() if catalog is None else catalog, False)


def branch(name: str, src: str, out: str, tag: str, catalog: dict[str, Any] | None = None) -> str:
    """Filter graph text running the stack `name` from label `src` to label `out`.

    A `filter` preset is one chain; a `graph` preset has its labels renamed with `tag` so two branches
    of one mixer graph never share a label.
    """
    catalog = load_catalog() if catalog is None else catalog
    parts = stages(name)
    labels = [src, *(f"[{tag}s{i}]" for i in range(1, len(parts))), out]
    text = []
    for i, part in enumerate(parts):
        preset = catalog[part]
        a, b = labels[i], labels[i + 1]
        if "filter" in preset:
            text.append(f"{a}{preset['filter']}{b}")
        else:
            text.append(LABEL.sub(lambda m: a if m.group(1) == "in" else b if m.group(1) == "out"
                                  else f"[{tag}{i}{m.group(1)}]", preset["graph"]))
    return ";".join(text)


def config_problems(
    cfg: Any,
    line_ids: Iterable[str] | None,
    catalog: dict[str, Any] | None = None,
    where: str = "voice_fx",
) -> list[str]:
    """Problems of a project's `voice_fx`. `line_ids` None skips the line-id check (no script yet)."""
    if cfg is None:
        return []
    catalog = load_catalog() if catalog is None else catalog
    if not isinstance(cfg, dict):
        return [f"{where} must be an object like {{\"preset\": \"radio\"}} or {{\"lines\": {{\"<line id>\": \"megaphone\"}}}}"]
    problems = []
    if extra := sorted(set(cfg) - CONFIG_KEYS):
        problems.append(f"{where} has unknown keys {extra}; it takes 'preset' and 'lines'")
    if "preset" in cfg and (p := _unknown_preset(f"{where}.preset", cfg["preset"], catalog, True)):
        problems.append(p)
    lines = cfg.get("lines", {})
    if not isinstance(lines, dict):
        return problems + [f"{where}.lines must map line ids to a preset name or '{NONE}'"]
    known = None if line_ids is None else list(line_ids)
    for line, value in lines.items():
        if p := _unknown_preset(f"{where}.lines.{line}", value, catalog, True):
            problems.append(p)
        if known is not None and line not in known:
            close = difflib.get_close_matches(str(line), known, n=1)
            hint = f" (did you mean '{close[0]}'?)" if close else ""
            shown = ", ".join(known[:12]) + (", ..." if len(known) > 12 else "")
            problems.append(f"{where}.lines names line {line!r} that the script does not have{hint}; lines: {shown}")
    return problems


def check_config(cfg: Any, line_ids: Iterable[str] | None, catalog: dict[str, Any] | None = None,
                 where: str = "voice_fx") -> None:
    """Raises ValueError listing every problem of `cfg`."""
    if problems := config_problems(cfg, line_ids, catalog, where):
        raise ValueError("\n".join(problems))


def plan(cfg: Any, lines: Iterable[tuple[str, float, float]], duration: float) -> list[dict[str, Any]]:
    """The effected regions of the narration: [{"preset", "start", "end", "fade_in", "fade_out", "lines"}].

    `lines` are (id, speech start, speech end) in seconds. A line owns the time from the middle of
    the pause before it to the middle of the pause after it (the first line from 0, the last to
    `duration`); neighbouring lines with the same preset form one region. Dry lines make no region,
    so an empty list means the mix is the dry narration. `cfg` must already pass `check_config`.
    """
    if not cfg:
        return []
    default = cfg.get("preset") or NONE
    overrides = cfg.get("lines") or {}
    rows = sorted(lines, key=lambda r: (r[1], r[2]))
    if not rows:
        return []
    cuts, fades = [0.0], [0.0]
    for (_, _, end), (_, start, _) in zip(rows, rows[1:]):
        cuts.append((end + start) / 2)
        fades.append(min(FADE, max(MIN_FADE, start - end)))
    cuts.append(float(duration))
    fades.append(0.0)
    regions: list[dict[str, Any]] = []
    for i, (line, _, _) in enumerate(rows):
        preset = overrides.get(line, default)
        prev = regions[-1] if regions else None
        if preset != NONE and prev and prev["preset"] == preset and prev["end"] == cuts[i]:
            prev.update(end=cuts[i + 1], fade_out=fades[i + 1])
            prev["lines"].append(line)
        elif preset != NONE:
            regions.append({"preset": preset, "start": cuts[i], "end": cuts[i + 1],
                            "fade_in": fades[i], "fade_out": fades[i + 1], "lines": [line]})
    return regions


def _num(x: float) -> str:
    return f"{x:.6f}".rstrip("0").rstrip(".") or "0"


def weight_expr(regions: Iterable[dict[str, Any]], duration: float) -> str:
    """An FFmpeg expression of `t`: 1 inside the regions, 0 outside, linear ramps centred on the cuts."""
    terms = []
    for r in regions:
        ramps = []
        if r["start"] > 0:
            ramps.append(f"(t-{_num(r['start'])})/{_num(r['fade_in'])}+0.5")
        if r["end"] < duration:
            ramps.append(f"({_num(r['end'])}-t)/{_num(r['fade_out'])}+0.5")
        if not ramps:
            terms.append("1")
        elif len(ramps) == 1:
            terms.append(f"clip({ramps[0]},0,1)")
        else:
            terms.append(f"clip(min({ramps[0]},{ramps[1]}),0,1)")
    return "+".join(terms) or "0"


def by_preset(regions: Iterable[dict[str, Any]]) -> dict[str, list[dict[str, Any]]]:
    out: dict[str, list[dict[str, Any]]] = {}
    for r in regions:
        out.setdefault(r["preset"], []).append(r)
    return dict(sorted(out.items()))


def voice_graph(regions: list[dict[str, Any]], duration: float, gains: dict[str, float],
                catalog: dict[str, Any] | None = None, src: str = "[0:a]", out: str = "[voice]") -> str:
    """The filter graph from the dry narration `src` to the effected voice `out` (48 kHz).

    The dry branch keeps the voice outside the regions (weight 1 - sum of the preset weights); each
    preset branch runs its chain over the whole narration, takes its loudness-matching gain (dB) and
    keeps only its regions. Weights of neighbouring regions add to 1 across every crossfade.
    """
    catalog = load_catalog() if catalog is None else catalog
    groups = by_preset(regions)
    weights = {p: weight_expr(rs, duration) for p, rs in groups.items()}
    names = list(groups)
    split = "".join(f"[vfx{i}]" for i in range(len(names) + 1))
    parts = [f"{src}aresample={SR},asplit={len(names) + 1}{split}"]
    total = "+".join(f"({w})" for w in weights.values())
    parts.append(f"[vfx0]aeval=exprs='val(ch)*(1-({total}))':c=same[vfxdry]")
    for i, name in enumerate(names, 1):
        parts.append(branch(name, f"[vfx{i}]", f"[vfxc{i}]", f"vfxb{i}", catalog))
        parts.append(
            f"[vfxc{i}]volume={gains.get(name, 0.0):.3f}dB,"
            f"aeval=exprs='val(ch)*({weights[name]})':c=same[vfxw{i}]"
        )
    inputs = "[vfxdry]" + "".join(f"[vfxw{i}]" for i in range(1, len(names) + 1))
    parts.append(f"{inputs}amix=inputs={len(names) + 1}:duration=first:dropout_transition=0:normalize=0{out}")
    return ";".join(parts)


def _ffmpeg() -> str:
    """The pinned ffmpeg the caller passes (the pinned build, #1114); never looked up on PATH."""
    tool = os.environ.get("FISHCUT_FFMPEG")
    if not tool:
        raise RuntimeError("FISHCUT_FFMPEG is not set; run this through fishcut (the pinned build, #1114)")
    return tool


def integrated_lufs(src: Path, graph: str = "[0:a]anull[m]") -> float:
    """Integrated loudness (ffmpeg ebur128) of `src` through `graph`, which ends in label [m].
    -70 when nothing is loud enough."""
    err = subprocess.run(
        [_ffmpeg(), "-nostdin", "-hide_banner", "-nostats", "-i", str(src), "-filter_complex",
         f"{graph};[m]ebur128[mo]", "-map", "[mo]", "-f", "null", "-"],
        capture_output=True, text=True, check=True,
    ).stderr
    m = re.search(r"I:\s+(-?[\d.]+|-inf) LUFS", err[err.rfind("Summary:"):])
    if not m:
        raise RuntimeError(f"could not measure the loudness of {src}")
    return max(-70.0, float(m.group(1)))


def match_gains(src: Path, regions: list[dict[str, Any]], duration: float,
                catalog: dict[str, Any] | None = None) -> dict[str, float]:
    """dB per preset that brings its output to the dry loudness over the spans it covers.

    Spans too short or too quiet for a gated loudness (under about 0.4 s) keep 0 dB.
    """
    catalog = load_catalog() if catalog is None else catalog
    gains = {}
    for name, rs in by_preset(regions).items():
        mask = f"aeval=exprs='val(ch)*({weight_expr(rs, duration)})':c=same[m]"
        dry = integrated_lufs(src, f"[0:a]aresample={SR},{mask}")
        wet = integrated_lufs(src, f"[0:a]aresample={SR}[a];{branch(name, '[a]', '[b]', 'g', catalog)};[b]{mask}")
        gains[name] = 0.0 if dry <= -69.9 or wet <= -69.9 else round(dry - wet, 3)
    return gains


def apply(src: Path, dst: Path, regions: list[dict[str, Any]], duration: float,
          catalog: dict[str, Any] | None = None) -> dict[str, Any]:
    """Write the effected narration (48 kHz, 32-bit float WAV) to `dst`. Returns the report rows."""
    catalog = load_catalog() if catalog is None else catalog
    gains = match_gains(Path(src), regions, duration, catalog)
    graph = voice_graph(regions, duration, gains, catalog)
    subprocess.run(
        [_ffmpeg(), "-nostdin", "-v", "error", "-y", "-i", str(src), "-filter_complex", graph,
         "-map", "[voice]", "-c:a", "pcm_f32le", str(dst)],
        check=True,
    )
    return {
        "gain_db": gains,
        "regions": [{"preset": r["preset"], "start": round(r["start"], 3), "end": round(r["end"], 3),
                     "lines": list(r["lines"])} for r in regions],
    }


def project_config(project: Path) -> Any:
    """The `voice_fx` of `project/project.json`, or None."""
    path = Path(project) / "project.json"
    if not path.is_file():
        return None
    return json.loads(path.read_text(encoding="utf-8")).get("voice_fx")
