"""The test set spec, the feature table and the media generator agree (no media is made, no CapCut folder is read)."""

import importlib.util
import json
import pathlib
import re
import subprocess
import sys

TESTSET = pathlib.Path(__file__).resolve().parents[1] / "testset"
REPO = pathlib.Path(__file__).resolve().parents[3]
SPEC = json.loads((TESTSET / "testset.json").read_text(encoding="utf-8"))
sys.path.insert(0, str(TESTSET))


def load(name):
    spec = importlib.util.spec_from_file_location(name.replace("-", "_"), TESTSET / f"{name}.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def table_rows():
    rows = {}
    for line in (REPO / "docs/capcut/feature-table.md").read_text(encoding="utf-8").splitlines():
        m = re.match(r"^\| `([a-z-]+)` \|", line)
        if m:
            c = [x.strip() for x in line.split("|")]
            rows[m.group(1)] = {"class": c[4], "tests": re.findall(r"`([a-z0-9-]+)`", c[6])}
    return rows


def test_every_tag_and_feature_is_known_and_the_table_column_matches():
    rows = table_rows()
    tags = {d["tag"] for d in SPEC["drafts"]}
    assert len(tags) == len(SPEC["drafts"])
    for d in SPEC["drafts"]:
        assert d["name"] == "fishcut-test-" + d["tag"]
        probe = d.get("kind") == "probe"
        assert (3 <= d["seconds"] <= 6) if probe else (10 <= d["seconds"] <= 30)
        assert d["fps"] == 30
        assert probe == d["tag"].startswith("probe-")
        if probe:
            assert d["build"] and d["compare"] and d["purpose"].endswith("?")
        assert (d["canvas"]["w"], d["canvas"]["h"]) in {(1080, 1920), (1920, 1080)}
        override = d.get("method_override", {})
        assert set(override) <= set(d["features"])
        assert d["in_app"] == sorted(f for f in d["features"] if override.get(f, SPEC["method"][f]) == "b")
        assert all(f in SPEC["method"] for f in d["features"])
        for f in d["features"]:
            assert f in rows, f"{d['tag']}: {f} is not a row of feature-table.md"
            assert d["tag"] in rows[f]["tests"], f"{f}: the table's 시험 column lacks {d['tag']}"
    for fid, row in rows.items():
        assert set(row["tests"]) <= tags, fid
        from_spec = {d["tag"] for d in SPEC["drafts"] if fid in d["features"]}
        assert set(row["tests"]) == from_spec, fid


def check_feature_rows(rows, spec):
    drafts = {draft["tag"]: draft for draft in spec["drafts"]}
    for tag, draft in drafts.items():
        for fid in draft.get("allowed_not_supported", []):
            assert fid in draft["features"], f"{tag}: undeclared feature {fid}"
    for fid, row in rows.items():
        if not row["tests"]:
            assert fid in spec["no_test_rows"], f"{fid}: no test draft and no reason"
        elif row["class"].startswith("not-supported (표본 대기:"):
            # Only the sample is missing (goal row 22): the bundle drafts stay and the row is not in the probe.
            assert "unsupported-probe" not in row["tests"], fid
        elif row["class"].startswith("not-supported"):
            for tag in row["tests"]:
                if tag == "unsupported-probe":
                    continue
                draft = drafts[tag]
                # The table names planned app edits too. AC-3 separately compares what the installed draft
                # contains with its own allowed_not_supported, never with another fixture's observations.
                assert fid in draft.get("in_app", []) or fid in draft.get("allowed_not_supported", []), (tag, fid)
        else:
            assert "unsupported-probe" not in row["tests"] or fid in {"audio-denoise", "audio-separation", "motion-tracking"}, fid
    for fid in spec["no_test_rows"]:
        assert fid in rows and not rows[fid]["tests"]


def test_every_row_has_a_test_draft_or_a_reason_and_not_supported_rows_only_in_the_probe():
    check_feature_rows(table_rows(), SPEC)


def test_unsupported_authoring_and_observations_belong_to_individual_fixtures():
    import pytest

    feature = "text-effect"
    rows = {feature: {"class": "not-supported", "tests": ["planned", "observed"]}}
    planned = {"tag": "planned", "features": [feature], "in_app": [feature]}
    observed = {"tag": "observed", "features": [feature], "allowed_not_supported": [feature]}
    check_feature_rows(rows, {"drafts": [planned, observed], "no_test_rows": {}})
    # The other fixture's observation cannot account for our own planned row.
    with pytest.raises(AssertionError, match="planned"):
        check_feature_rows(rows, {"drafts": [{**planned, "in_app": []}, observed], "no_test_rows": {}})
    # An item may be planned in-app even if no installed fixture declares an observation of it.
    check_feature_rows({feature: {**rows[feature], "tests": ["planned"]}},
                       {"drafts": [planned], "no_test_rows": {}})
    # A fixture cannot declare an observation for a feature outside its own feature list.
    with pytest.raises(AssertionError, match="observed"):
        check_feature_rows(rows, {"drafts": [planned, {**observed, "features": []}], "no_test_rows": {}})


def test_every_media_file_is_made_by_the_generator_and_the_golden_list_excludes_only_the_probe():
    outputs = set(load("make-media").OUTPUTS)
    for d in SPEC["drafts"]:
        assert set(d["media"]) <= outputs, d["tag"]
    assert set(SPEC["compare_with_golden"]) == {d["tag"] for d in SPEC["drafts"]} - {"unsupported-probe"}


def test_golden_manifest_reports_every_missing_file(tmp_path):
    gm = load("golden-manifest")
    gm.pinned_ffprobe = lambda: "unused"
    app = tmp_path / "App.app/Contents"
    app.mkdir(parents=True)
    import plistlib

    (app / "Info.plist").write_bytes(plistlib.dumps({"CFBundleShortVersionString": "0.0.1", "CFBundleVersion": "1"}))
    manifest, problems = gm.build(tmp_path / "golden", tmp_path / "drafts", tmp_path / "App.app")
    assert len(problems) == len(SPEC["compare_with_golden"])
    assert all("missing golden" in p for p in problems)
    assert manifest["capcut"] == {"version": "0.0.1", "build": "1"}


# #1332 (fc5784a73): switching the pin switches the executable even if PATH offers another ffprobe.
def test_ffprobe_uses_the_configured_program_for_every_generated_pin(tmp_path, monkeypatch):
    import pytest

    builder = load("build-drafts")
    path_probe = tmp_path / "ffprobe"
    path_probe.write_text("#!/bin/sh\nexit 93\n", encoding="utf-8")
    path_probe.chmod(0o755)
    monkeypatch.setenv("PATH", str(tmp_path))
    for number in range(1, 6):
        probe = tmp_path / f"pin {number}" / "ffprobe"
        probe.parent.mkdir()
        stream = {"codec_type": "video", "width": 144 * number, "height": 72, "duration": str(number)}
        payload = json.dumps({"streams": [stream]})
        probe.write_text(f"#!/bin/sh\nprintf '%s\\n' '{payload}'\n", encoding="utf-8")
        probe.chmod(0o755)
        monkeypatch.setenv("FISHCUT_FFPROBE", str(probe))
        assert builder.ffprobe_video(tmp_path / "synthetic.mp4") == (144 * number, 72, number, False)

    monkeypatch.delenv("FISHCUT_FFPROBE")
    with pytest.raises(SystemExit, match="FISHCUT_FFPROBE"):
        builder.ffprobe_video(tmp_path / "synthetic.mp4")

def test_builder_has_a_spec_for_every_draft_and_snaps_times_to_frames():
    b = load("build-drafts")
    assert set(b.SPECS) == {d["tag"] for d in SPEC["drafts"]}
    assert b.us(1) == 1_000_000 and b.us(1 / 3) == 333_333 and b.us(0.5) == 500_000
    for d in SPEC["drafts"]:
        w, h, ratio, _ = b.SPECS[d["tag"]]
        assert (w, h) == (d["canvas"]["w"], d["canvas"]["h"])
        assert ratio == ("9:16" if h > w else "16:9")


# The files #1509 added to the generator. Media made before #1509 lacks them, so the two tests below skip what needs
# them; any other missing file still fails. Empty this set once the media is made again with make-media.py.
NOT_YET_MADE = {"v-counter-vfr.mp4", "v-counter-hlg-prores.mov", "a-click-mono-10s.m4a"}


def test_builder_only_writes_test_named_drafts_and_every_a_clone_feature_is_built():
    """Builds into a temp folder when the snapshot and the media exist on this Mac; otherwise skips."""
    import os
    import subprocess

    b = load("build-drafts")
    if not (b.SNAPSHOT / b.SKELETON).exists() or not (b.MEDIA / "manifest.json").exists() or not os.path.exists(os.environ.get("FISHCUT_FFPROBE", "")):
        import pytest

        pytest.skip("snapshot, media or ffprobe not on this machine")
    donors = b.Donors(b.SNAPSHOT)
    expected = {d["tag"]: d for d in SPEC["drafts"]}
    made = {f["file"] for f in json.loads((b.MEDIA / "manifest.json").read_text(encoding="utf-8"))["files"]}
    for tag, (w, h, ratio, fn) in b.SPECS.items():
        rec = _Recorder(b)
        fn(rec)
        if any(media in NOT_YET_MADE - made for media, *_ in rec.calls):
            continue
        d = b.Draft(donors, tag, w, h, ratio)
        fn(d)
        d.finish()
        assert d.name.startswith(b.PREFIX)
        want = {f for f in expected[tag]["features"] if SPEC["method"].get(f, "b") in ("a", "clone")} - set(expected[tag].get("in_app", []))
        assert want <= d.used, (tag, sorted(want - d.used))
        assert d.j["duration"] > 0 and d.j["tracks"]
    assert subprocess.run(["python3", "-I", str(TESTSET / "coverage.py")], capture_output=True).returncode == 0


class _Recorder:
    """Stands in for Draft: records the source range of every video and sound call, draws nothing, reads no media."""

    def __init__(self, b):
        self.b, self.calls, self.n = b, [], 0

    def track(self, *a, **k):
        self.n += 1
        return self.n

    def video(self, trk, media, t0, dur, s0=0.0, speed=1.0, **k):
        if not media.startswith("p-"):
            self.calls.append((media, s0, dur, speed))

    def audio(self, trk, media, t0, dur, s0=0.0, speed=1.0, **k):
        self.calls.append((media, s0, dur, speed))

    def __getattr__(self, name):
        return lambda *a, **k: None


def test_every_source_range_of_every_spec_fits_its_media():
    """A 조각 that reads past the end of its file (bundle6-mix once read 12 s of a 10 s file) is refused by the core and
    draws black; no test draft may ask for it. Needs no media: the lengths are the generator's (MEDIA_SECONDS)."""
    b = load("build-drafts")
    problems = []
    for tag, (_w, _h, _r, fn) in b.SPECS.items():
        rec = _Recorder(b)
        fn(rec)
        for media, s0, dur, speed in rec.calls:
            assert media in b.MEDIA_SECONDS, f"{tag}: {media} is not a file the generator makes"
            why = b.range_problem(media, s0, dur, speed, b.MEDIA_SECONDS[media])
            if why:
                problems.append(f"{tag}: {why}")
    assert not problems, "\n".join(problems)


def test_range_problem_allows_one_frame_and_names_the_overrun():
    b = load("build-drafts")
    assert b.range_problem("v.mp4", 0, 10.03, 1, 10) is None
    assert "past the end" in b.range_problem("v-testsrc-portrait.mp4", 0, 12, 1, 10)
    assert b.range_problem("v.mp4", 4, 3, 2, 10) is None  # reads 4-10 s
    assert b.range_problem("v.mp4", 5, 3, 2, 10) is not None  # reads 5-11 s: the speed counts


def test_media_seconds_table_matches_the_generator_manifest():
    """On a Mac with the media: the table equals what make-media.py made. Otherwise skipped."""
    import pytest

    b = load("build-drafts")
    manifest = b.MEDIA / "manifest.json"
    if not manifest.exists():
        pytest.skip("media not on this machine")
    made = {f["file"]: f["seconds"] for f in json.loads(manifest.read_text(encoding="utf-8"))["files"]}
    for name, seconds in b.MEDIA_SECONDS.items():
        if name in NOT_YET_MADE - made.keys():
            continue
        assert abs(made[name] - seconds) < 0.05, name


def test_golden_manifest_marks_a_file_that_names_fishcut_as_its_maker():
    manifest = load("golden-manifest")
    assert manifest.provenance({"tags": {"encoder": "Lavf61.1.100"}})["made_by_fishcut"] is False
    assert manifest.provenance({"tags": {"comment": "made by Fishcut export"}})["made_by_fishcut"] is True


def test_the_test_set_promises_as_many_compared_drafts_as_it_lists():
    assert SPEC["expected_compare_count"] == len(SPEC["compare_with_golden"]) > 0
    assert set(SPEC["compare_with_golden"]) <= {d["tag"] for d in SPEC["drafts"]}


def test_builder_names_media_the_way_the_core_owner_does():
    """#1294: the media path rule's data is packages/core/capcut/readable-media.json, read by the builder and by the
    TypeScript owner. A draft names its media with CapCut's placeholder form and keeps the file in the draft folder."""
    b = load("build-drafts")
    rules = json.loads((REPO / "packages/core/capcut/readable-media.json").read_text(encoding="utf-8"))
    assert b.MEDIA_DIR == rules["media_dir"] == "Resources/fishcut-media"
    assert b.draft_path(f"{b.MEDIA_DIR}/a.mp4") == (
        f"##_draftpath_placeholder_{rules['placeholder_id']}_##/Resources/fishcut-media/a.mp4"
    )


def test_the_60fps_probe_reads_a_60fps_source_off_the_30fps_grid():
    """#1497: the 60 fps probe's 조각 start on 60 fps frames, A on an odd one (a time the 30 fps grid has not), at speeds
    1, 0.5 and 1.5; the draft itself stays 30 fps like every other. Needs no media."""
    b = load("build-drafts")
    rec = _Recorder(b)
    b.SPECS["probe-60fps-source"][3](rec)
    media = "v-counter-portrait-60fps.mp4"
    assert [c[0] for c in rec.calls] == [media] * 3 and b.MEDIA_FPS[media] == 60
    assert [c[3] for c in rec.calls] == [1.0, 0.5, 1.5]
    frames = [b.us(s0, 60) * 60 / 1_000_000 for _m, s0, _d, _s in rec.calls]
    assert all(abs(f - round(f)) < 1e-3 for f in frames) and round(frames[0]) % 2 == 1
    assert b.us(1 / 60, 60) == 16_667 and b.us(1 / 60) in (0, 33_333)  # the 30 fps grid has no such time
    assert next(d for d in SPEC["drafts"] if d["tag"] == "probe-60fps-source")["fps"] == 30


def test_the_phone_probe_uses_the_phone_clip_at_its_own_frame_rate():
    """#1497: the phone clip is a file the generator makes, 180 frames at 30000/1001 (6.006 s), and the probe reads it
    whole on its own frames. Needs no media."""
    b = load("build-drafts")
    m = load("make-media")
    name = f"{m.PHONE}.mov"
    assert name in m.OUTPUTS and m.PHONE_FPS == "30000/1001"
    assert abs(b.MEDIA_FPS[name] - 30000 / 1001) < 1e-9
    assert abs(b.MEDIA_SECONDS[name] - 180 * 1001 / 30000) < 1e-3
    rec = _Recorder(b)
    b.SPECS["probe-phone-clip"][3](rec)
    assert [c[0] for c in rec.calls] == [name]


def _spec(tag):
    return next(d for d in SPEC["drafts"] if d["tag"] == tag)


def test_the_vfr_probe_names_both_readings_where_they_differ():
    """#1509: the VFR clip keeps the 60 fps frames n with n mod 6 in {0, 1, 3}; the probe starts on an odd 60th, so some
    output frames fall inside a 3/60 s gap. The compare text gives the floor and the nearest frame for the frames it
    names, computed here from the same rule. Needs no media."""
    b, m = load("build-drafts"), load("make-media")
    name = f"{m.VFR}.mp4"
    assert name in m.OUTPUTS and b.MEDIA_FPS[name] == 60
    assert all(f"eq(mod(n\\,6)\\,{k})" in m.VFR_KEEP for k in (0, 1, 3))
    rec = _Recorder(b)
    b.SPECS["probe-vfr-source"][3](rec)
    (media, s0, dur, speed), = rec.calls
    assert media == name and speed == 1.0 and round(s0 * 60) == 61
    kept = [n for n in range(round(b.MEDIA_SECONDS[name] * 60)) if n % 6 in (0, 1, 3)]
    ks = (0, 1, 2, 3, 4, 5, 89)
    t60 = [61 + 2 * k for k in ks]  # output frame k at 30 fps, in 60ths of a second
    floor = [max(n for n in kept if n <= t) for t in t60]
    nearest = [min(kept, key=lambda n: (abs(n - t), n)) for t in t60]
    assert floor != nearest and len(ks) == 7 and dur * 30 > max(ks)
    text = _spec("probe-vfr-source")["compare"]
    assert ", ".join(f"f {floor[0]}" if i == 0 else str(n) for i, n in enumerate(floor)) in text
    assert ", ".join(f"f {nearest[0]}" if i == 0 else str(n) for i, n in enumerate(nearest)) in text


def test_the_hlg_probe_reads_the_10bit_hlg_clip_inside_its_length():
    """#1509: the HLG clip is ProRes 422 HQ 10-bit with its own three tags, and the probe reads it within its length."""
    b, m = load("build-drafts"), load("make-media")
    name = f"{m.HLG}.mov"
    assert name in m.OUTPUTS and m.VIDEO_COLOR[name] == "bt2020/arib-std-b67/bt2020nc"
    assert b.MEDIA_SECONDS[name] == m.HLG_SECONDS <= 3
    assert "color_primaries=bt2020:color_trc=arib-std-b67:colorspace=bt2020nc" in m.TAG_HLG
    rec = _Recorder(b)
    b.SPECS["probe-hlg-source"][3](rec)
    assert [c[0] for c in rec.calls] == [name]


def test_the_mono_probe_puts_the_mono_file_on_an_audio_track_at_volume_one():
    """#1509: one channel AAC in .m4a, on an audio track at volume 1 (the donor's volume is not inherited), so the
    level per channel only shows how mono becomes stereo."""
    b, m = load("build-drafts"), load("make-media")
    name = f"{m.MONO}.m4a"
    assert name in m.OUTPUTS and b.MEDIA_SECONDS[name] == 10.0
    calls = []
    m.ff = lambda _ff, args, out: calls.append((list(args), out))
    m.audio_jobs("ffmpeg", pathlib.Path("/m"), pathlib.Path("/b"))["audio-mono"]()
    (args, out), = calls
    assert out.name == name and args[args.index("-ac") + 1] == "1" and args[args.index("-c:a") + 1] == "aac"
    seen = []
    rec = _Recorder(b)
    rec.audio = lambda trk, media, t0, dur, s0=0.0, speed=1.0, **k: seen.append((media, k.get("volume")))
    b.SPECS["probe-mono-audio"][3](rec)
    assert seen == [(name, 1.0)]


def test_research_is_the_main_checkouts_unless_this_checkout_has_its_own(tmp_path, monkeypatch):
    b = load("build-drafts")
    main, tree = (tmp_path / name for name in ("main", "tree"))
    git = ["git", "-c", "user.name=t", "-c", "user.email=t@localhost", "-C", str(main)]
    main.mkdir()
    for args in (["init", "-q"], ["commit", "-q", "--allow-empty", "-m", "x"], ["worktree", "add", "-q", str(tree)]):
        subprocess.run(git + args, check=True, capture_output=True)
    here = tree / "scripts/capcut-proof/testset"
    here.mkdir(parents=True)
    monkeypatch.setattr(b, "HERE", here.resolve())
    assert b.research_root() == (tree / "research").resolve()  # neither has one: where a person would make it
    (main / "research").mkdir()
    assert b.research_root() == (main / "research").resolve()
    (tree / "research").mkdir()
    assert b.research_root() == (tree / "research").resolve()


def test_every_ffmpeg_video_recipe_converts_with_bt709_and_writes_three_tags(tmp_path):
    """#1509: every video make-media.py encodes with ffmpeg converts to YUV with the BT.709 matrix explicitly and then
    writes the three tags with setparams (the HLG clip writes its own three). The -color_* output options are not used:
    they leave primaries and transfer untagged, and setparams alone on an RGB source converts with BT.601."""
    m = load("make-media")
    assert m.TO_BT709.startswith("scale=out_color_matrix=bt709:out_range=tv")
    assert m.TAG_BT709 == "setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv"
    calls = []
    m.ff = lambda _ff, args, out: calls.append((list(args), pathlib.Path(out)))
    m.render_hf = lambda *a, **k: None
    for stem, (fn, _needs) in m.VIDEO_RECIPES.items():
        before = len(calls)
        fn("ffmpeg", tmp_path, tmp_path)
        encodes = [(a, o) for a, o in calls[before:] if "-c:v" in a and a[a.index("-c:v") + 1] != "copy"]
        assert encodes, stem
        want = f"{m.TO_HLG},{m.TAG_HLG}" if stem == m.HLG else m.BT709
        for args, _out in encodes:
            assert args[args.index("-vf") + 1].endswith(want), stem
            assert not {"-color_primaries", "-color_trc", "-colorspace"} & set(args), stem
        made = [o.name for _a, o in calls[before:] if o.parent == tmp_path and not o.stem.startswith(stem + ".")]
        assert made and all(n in m.OUTPUTS for n in made), (stem, made)
