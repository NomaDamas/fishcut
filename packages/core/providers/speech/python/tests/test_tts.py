#!/usr/bin/env python3
"""Unit tests for packages/core/providers/speech/python/tts.py. No model, network or ffmpeg needed.

    uv run --no-project --with-requirements scripts/tools/tests/requirements.txt python -m pytest -q packages/core/providers/speech/python/tests/test_tts.py
"""
import importlib.util
import json
import os
import stat
import sys
import tempfile
from pathlib import Path
from types import SimpleNamespace

SCRIPT = Path(__file__).resolve().parents[1] / "tts.py"
sys.path.insert(0, str(SCRIPT.parent))

import tts


def test_load_voice_secures_files_and_rejects_bad_names():
    with tempfile.TemporaryDirectory() as tmp:
        voice_dir = Path(tmp)
        sample = voice_dir / "sample"
        sample.mkdir()
        (sample / "ref.wav").write_bytes(b"RIFF")
        (sample / "ref.txt").write_text("sample reference", encoding="utf-8")
        args = SimpleNamespace(voice="sample", voice_dir=str(voice_dir))
        ref, ref_text = tts.load_voice(args)
        assert ref == sample / "ref.wav"
        assert ref.exists() and ref_text == "sample reference"
        assert stat.S_IMODE(sample.stat().st_mode) == 0o700
        assert stat.S_IMODE(ref.stat().st_mode) == 0o600
        assert stat.S_IMODE((sample / "ref.txt").stat().st_mode) == 0o600

        bad = SimpleNamespace(voice="../escape", voice_dir=str(voice_dir))
        try:
            tts.load_voice(bad)
            raise AssertionError("voice paths should be rejected")
        except SystemExit as exc:
            assert "invalid voice name" in str(exc)


def test_gen_one_runs_mlx_module_and_keeps_private_text_off_argv():
    with tempfile.TemporaryDirectory() as tmp:
        out_dir = Path(tmp)
        (out_dir / "seg_0001_old.wav").write_bytes(b"stale")
        ref = out_dir / "ref.wav"
        ref_text = out_dir / "ref.txt"
        ref.write_bytes(b"RIFF")
        ref_text.write_text("private reference", encoding="utf-8")
        original_run = tts.run
        original_python = tts._mlx_python
        seen = {}

        def fake_generate(cmd, **kwargs):
            payload = json.loads(kwargs["input"])
            seen.update(cmd=cmd, display=kwargs["display"], payload=payload)
            generated = Path(payload[payload.index("--output_path") + 1])
            prefix = payload[payload.index("--file_prefix") + 1]
            (generated / f"{prefix}_000.wav").write_bytes(b"fresh")

        tts.run = fake_generate
        tts._mlx_python = lambda: sys.executable
        try:
            result = tts.gen_one(
                "model",
                {"mode": "clone", "ref_audio": str(ref),
                 "ref_text_file": str(ref_text)},
                "private target text", out_dir, "seg_0001",
            )
            assert result == out_dir / "seg_0001_000.wav"
            assert result.read_bytes() == b"fresh"
            assert stat.S_IMODE(result.stat().st_mode) == 0o600
            assert "private target text" not in " ".join(seen["cmd"])
            assert "private reference" not in " ".join(seen["cmd"])
            assert "private target text" not in " ".join(seen["display"])
            assert seen["payload"][seen["payload"].index("--text") + 1] == "private target text"
            assert seen["cmd"][:2] == [sys.executable, "-c"]
            assert seen["display"][:3] == [sys.executable, "-m", "mlx_audio.tts.generate"]
        finally:
            tts.run = original_run
            tts._mlx_python = original_python


def test_missing_mlx_audio_has_actionable_error():
    original = tts.importlib.util.find_spec
    tts.importlib.util.find_spec = (
        lambda name, *args: None if name == "mlx_audio" else original(name, *args)
    )
    try:
        tts._mlx_python()
        raise AssertionError("missing mlx-audio should have an actionable error")
    except SystemExit as exc:
        assert "uv run packages/core/providers/speech/python/tts_job.py" in str(exc)
    finally:
        tts.importlib.util.find_spec = original


def test_voice_symlinks_are_rejected_without_chmod_outside_store():
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        store = root / "voices"
        store.mkdir()
        outside = root / "outside"
        outside.mkdir()
        outside_ref = outside / "ref.wav"
        outside_ref.write_bytes(b"RIFF")
        outside_ref.chmod(0o644)
        outside_text = outside / "ref.txt"
        outside_text.write_text("outside", encoding="utf-8")
        outside_text.chmod(0o644)

        linked_voice = store / "linked"
        linked_voice.symlink_to(outside, target_is_directory=True)
        try:
            tts.load_voice(SimpleNamespace(voice="linked", voice_dir=str(store)))
            raise AssertionError("voice directory symlink should be rejected")
        except SystemExit as exc:
            assert "unsafe voice symlink" in str(exc)

        for filename, target in (("ref.wav", outside_ref), ("ref.txt", outside_text)):
            voice = store / f"linked-{filename[-3:]}"
            voice.mkdir()
            (voice / "ref.wav").write_bytes(b"RIFF")
            (voice / "ref.txt").write_text("local", encoding="utf-8")
            (voice / filename).unlink()
            (voice / filename).symlink_to(target)
            try:
                tts.load_voice(
                    SimpleNamespace(voice=voice.name, voice_dir=str(store))
                )
                raise AssertionError(f"{filename} symlink should be rejected")
            except SystemExit as exc:
                assert "unsafe voice symlink" in str(exc)

        assert stat.S_IMODE(outside_ref.stat().st_mode) == 0o644
        assert stat.S_IMODE(outside_text.stat().st_mode) == 0o644


def _restore_env(saved):
    for key, value in saved.items():
        if value is None:
            os.environ.pop(key, None)
        else:
            os.environ[key] = value


def test_ffmpeg_is_the_pinned_one_the_caller_passes():
    saved = {key: os.environ.get(key) for key in ("FISHCUT_FFMPEG", "PATH")}
    try:
        os.environ["FISHCUT_FFMPEG"] = "/pinned/bin/ffmpeg"
        os.environ["PATH"] = "/opt/homebrew/bin:/usr/bin:/bin"
        spec = importlib.util.spec_from_file_location("tts_pinned", SCRIPT)
        loaded = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(loaded)
        assert loaded.FFMPEG == "/pinned/bin/ffmpeg"
    finally:
        _restore_env(saved)


def test_tts_job_finds_what_it_calls_in_tts():
    spec = importlib.util.spec_from_file_location("tts_job", SCRIPT.parent / "tts_job.py")
    job = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(job)
    loaded = job.load_tts()
    for name in ("runtime_source", "gen_one", "lang_key", "MLX_LANG_CODES"):
        assert hasattr(loaded, name), name


if __name__ == "__main__":
    for name, test in list(globals().items()):
        if name.startswith("test_") and callable(test):
            test()
    print("tts self-check: pass")


def test_qwen3_generation_says_which_tuning_flags_it_ignores(capsys):
    extra = ["--lang_code", "korean", "--speed", "1.3", "--duration_multiplier", "0.75", "--top_p", "0.8"]
    model = "mlx-community/Qwen3-TTS-12Hz-1.7B-CustomVoice-bf16"
    assert tts.ignored_generation_flags(model, extra) == ["--speed", "--duration-multiplier"]
    assert tts.ignored_generation_flags(model, ["--ddpm_steps", "30"]) == ["--ddpm-steps"]
    assert tts.ignored_generation_flags(model, ["--top_p", "0.8", "--join_audio"]) == []
    assert tts.ignored_generation_flags("mlx-community/other-tts", extra) == []
    with tempfile.TemporaryDirectory() as tmp:
        out_dir = Path(tmp)
        original_run, original_python = tts.run, tts._mlx_python
        seen = []

        def fake_generate(cmd, **kwargs):
            payload = json.loads(kwargs["input"])
            seen.append(payload)
            prefix = payload[payload.index("--file_prefix") + 1]
            (Path(payload[payload.index("--output_path") + 1]) / f"{prefix}_000.wav").write_bytes(b"take")

        tts.run, tts._mlx_python = fake_generate, lambda: sys.executable
        tts._warned_ignored.clear()
        try:
            for prefix in ("seg_0001", "seg_0002"):
                tts.gen_one(model, {"mode": "preset", "preset_voice": "sohee"}, "문장입니다.", out_dir, prefix,
                            extra=extra)
        finally:
            tts.run, tts._mlx_python = original_run, original_python
            tts._warned_ignored.clear()
    err = capsys.readouterr().err
    # Warned once per run, and the flags still reach mlx-audio unchanged.
    assert err.count("Qwen3-TTS ignores --speed, --duration-multiplier") == 1
    assert all(payload[-len(extra):] == extra for payload in seen)
