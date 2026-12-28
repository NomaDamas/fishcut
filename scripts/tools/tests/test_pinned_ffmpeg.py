"""The guidance a tool run by hand prints when the pinned ffmpeg and ffprobe are not in the environment (#2300)."""

import pathlib
import sys

import pytest

SCRIPTS = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SCRIPTS))
import pii_scan
import pinned_ffmpeg as pf

ENV_SH = SCRIPTS.parents[1] / "scripts" / "ffmpeg" / "env.sh"
UNSET_FFMPEG, UNSET_FFPROBE = "FISHCUT_FFMPEG is not set", "FISHCUT_FFPROBE is not set"


def program(path):
    path.write_text("#!/bin/sh\n")
    path.chmod(0o755)
    return str(path)


def test_env_sh_is_named_by_an_existing_absolute_path():
    assert pf.ENV_SH.is_absolute() and pf.ENV_SH == ENV_SH and ENV_SH.is_file()


def test_executable_paths_are_accepted(tmp_path):
    assert pf.problem(program(tmp_path / "ffmpeg"), program(tmp_path / "ffprobe")) == ""


def test_unset_variables_are_named_and_sourcing_is_the_whole_guidance(tmp_path):
    both = pf.problem(UNSET_FFMPEG, UNSET_FFPROBE)
    assert both.startswith(f"{UNSET_FFMPEG}; {UNSET_FFPROBE}; run `. ")
    assert "unset FISHCUT" not in both and "`./fishcut ffmpeg build`" in both
    only_probe = pf.problem(program(tmp_path / "ffmpeg"), UNSET_FFPROBE)
    assert only_probe.startswith(f"{UNSET_FFPROBE}; ") and "FISHCUT_FFMPEG" not in only_probe


@pytest.mark.parametrize("kind", ["missing", "directory", "not-executable", "bare-name"])
def test_a_set_value_that_is_not_an_executable_path_is_not_called_unset(tmp_path, kind):
    plain = tmp_path / "plain"
    plain.write_text("not a program")
    bad = {"missing": str(tmp_path / "nowhere" / "ffmpeg"), "directory": str(tmp_path),
           "not-executable": str(plain), "bare-name": "ffmpeg"}[kind]
    message = pf.problem(bad, program(tmp_path / "ffprobe"))
    assert message.startswith(f"FISHCUT_FFMPEG is not the path of an executable file ({bad}); ")
    assert "is not set" not in message
    # Wrong but set: env.sh does nothing while both are set, so the guidance unsets them first.
    assert f"`unset FISHCUT_FFMPEG FISHCUT_FFPROBE; . {ENV_SH}`" in message


def test_a_path_with_spaces_is_quoted(tmp_path):
    spaced = tmp_path / "a checkout" / "env.sh"
    assert f"`. '{spaced}'`" in pf.hint(reset=False, env_sh=spaced)
    assert f"`unset FISHCUT_FFMPEG FISHCUT_FFPROBE; . '{spaced}'`" in pf.hint(reset=True, env_sh=spaced)


@pytest.mark.parametrize("state", ["unset", "missing"])
def test_pii_scan_names_the_wrong_variable_instead_of_a_garbled_path(monkeypatch, tmp_path, capsys, state):
    monkeypatch.setattr(pii_scan.sys, "platform", "darwin")
    ffmpeg = UNSET_FFMPEG if state == "unset" else str(tmp_path / "nowhere" / "ffmpeg")
    monkeypatch.setattr(pii_scan, "FFMPEG", ffmpeg)
    monkeypatch.setattr(pii_scan, "FFPROBE", program(tmp_path / "ffprobe"))
    assert pii_scan.main([str(tmp_path / "capture.png")]) == 2
    err = capsys.readouterr().err
    assert err.startswith("pii_scan: FISHCUT_FFMPEG is not ")
    assert "is not there" not in err and "not set is" not in err
    assert ("is not set;" in err) == (state == "unset")
