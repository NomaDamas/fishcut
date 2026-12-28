"""Unit tests for native_speed in supertonic_job.py (#1075). No model, onnxruntime or numpy needed."""
import json
import os
import sys
import types

import pytest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import supertonic_job as job


# ba5ec96c3: the local runtime disables telemetry before loading the helper for every preset and caller setting.
@pytest.mark.parametrize("initial", ["0", "1", ""])
@pytest.mark.parametrize("preset", ["ModelA", "ModelB"])
def test_native_runtime_disables_telemetry_before_model_loading(monkeypatch, tmp_path, initial, preset):
    style = tmp_path / "voice_styles" / f"{preset}.json"
    style.parent.mkdir()
    style.write_text("{}")
    request = tmp_path / "request.json"
    request.write_text(json.dumps({"voice": {"mode": "preset", "name": preset}, "snapshot": str(tmp_path), "helper": "fake"}))
    monkeypatch.setattr(sys, "argv", ["supertonic", str(request), str(tmp_path / "result")])
    flags = ["HF_HUB_OFFLINE", "HF_HUB_DISABLE_IMPLICIT_TOKEN", "HF_HUB_DISABLE_TELEMETRY", "ORT_DISABLE_TELEMETRY"]
    for key in flags:
        monkeypatch.setenv(key, initial)
    events = []
    def disable():
        assert all(os.environ[k] == "1" for k in flags)
        events.append("disabled")
    class ModelBoundary(Exception):
        pass
    def stop(_):
        assert events == ["disabled"]
        raise ModelBoundary()
    monkeypatch.setitem(sys.modules, "onnxruntime", types.SimpleNamespace(disable_telemetry_events=disable))
    monkeypatch.setattr(job, "load_helper", stop)
    with pytest.raises(ModelBoundary):
        job.main()


def test_native_speed_follows_rate_inside_the_measured_range():
    # 85 syllables at 8.5/s leave a 10 s budget; 12 predicted seconds * 0.85 -> 1.02
    assert job.native_speed(8.5, 85, 12.0, 0) == 1.02
    # a faster target asks for a faster model, capped at 1.4 (1.6 dropped final syllables)
    assert job.native_speed(8.5, 85, 20.0, 0) == 1.4
    assert job.native_speed(8.5, 85, 100.0, 0) == job.NATIVE_SPEED_RANGE[1]
    # slower than the model keeps the old speed 1
    assert job.native_speed(8.5, 85, 6.0, 0) == 1.0


# c27fa78c1: faster requested speech cannot reduce native speed or exceed the intelligibility ceiling.
def test_native_speech_speed_is_bounded_and_nondecreasing_for_a_fixed_line():
    for syllables in (2, 11, 43, 101):
        for predicted in (0.5, 2, 5.5, 15):
            for gaps in range(3):
                speeds = [job.native_speed(rate, syllables, predicted, gaps) for rate in range(2, 21)]
                assert speeds == sorted(speeds), (syllables, predicted, gaps)
                assert all(1.0 <= s <= 1.4 for s in speeds)
                # Include a line that spans multiple unsaturated rates: constant speed would be wrong.
                if (syllables, predicted, gaps) == (43, 5.5, 0):
                    assert len(set(speeds)) > 2


def test_native_speed_subtracts_chunk_gaps_and_survives_a_tiny_budget():
    assert job.native_speed(8.5, 85, 12.0, 1) == round(0.85 * 12.0 / (10 - job.CHUNK_GAP_S), 2)
    assert job.native_speed(8.5, 2, 3.0, 2) == job.NATIVE_SPEED_RANGE[1]
