"""Reference metadata and local ASR preserve historical caches and truthful provenance."""

import importlib.util
import json
import subprocess
from pathlib import Path

import pytest

SCRIPTS = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("analyze_ref", SCRIPTS / "analyze_ref.py")
ar = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ar)

VIDEO_ID = "jb4z0HfGQ-g"
URL = f"https://www.youtube.com/shorts/{VIDEO_ID}"
COUNTS = ("view_count", "like_count", "comment_count", "channel_follower_count")
KOREAN = {
    "id": VIDEO_ID,
    "title": "한국어 제목",
    "description": "한국어 설명\n두 번째 줄",
    "channel": "한국어 채널",
    "channel_id": "UCexample",
    "uploader": "한국어 제작자",
    "upload_date": "20261026",
    "duration": 45,
    "tags": ["한국어", "레퍼런스"],
    "view_count": 69,
    "like_count": None,
    "comment_count": 4,
    "channel_follower_count": 26,
}
DEFAULT = {
    **KOREAN,
    "title": "Translated title",
    "description": "Translated description",
    "channel": "Translated channel",
    "uploader": "Translated uploader",
    "tags": ["English"],
    "view_count": 6945288,
    "like_count": 12567,
    "comment_count": 4000,
    "channel_follower_count": 263000,
}


@pytest.fixture
def cached_media(tmp_path):
    (tmp_path / "video.mp4").write_bytes(b"local fake video")
    (tmp_path / "subs.srt").write_text(
        "1\n00:00:00,000 --> 00:00:01,000\n한국어 자막\n", encoding="utf-8"
    )
    (tmp_path / "subs_kind.txt").write_text("manual", encoding="utf-8")
    return tmp_path


def mock_metadata(monkeypatch, *responses):
    calls = []

    def run(cmd):
        assert "--dump-json" in cmd, f"unexpected media request: {cmd}"
        assert len(calls) < len(responses), f"unexpected metadata request: {cmd}"
        response = responses[len(calls)]
        calls.append(cmd)
        if isinstance(response, subprocess.CompletedProcess):
            return response
        return subprocess.CompletedProcess(cmd, 0, json.dumps(response, ensure_ascii=False), "")

    monkeypatch.setattr(ar, "run", run)
    return calls


@pytest.mark.parametrize("url", [
    URL,
    f"https://youtube.com/watch?v={VIDEO_ID}&feature=share",
    f"https://m.youtube.com/shorts/{VIDEO_ID}",
])
def test_korean_text_and_exact_default_counts_are_cached(cached_media, monkeypatch, url):
    before = {p.name: p.read_bytes() for p in cached_media.iterdir()}
    calls = mock_metadata(monkeypatch, KOREAN, DEFAULT)

    meta = ar.download(url, cached_media)

    assert meta == {**KOREAN, **{key: DEFAULT[key] for key in COUNTS}}
    assert json.loads((cached_media / "meta.json").read_text(encoding="utf-8")) == meta
    assert "한국어 제목" in (cached_media / "meta.json").read_text(encoding="utf-8")
    assert calls == [
        ["yt-dlp", "--skip-download", "--dump-json", "--no-warnings",
         "--extractor-args", "youtube:lang=ko", url],
        ["yt-dlp", "--skip-download", "--dump-json", "--no-warnings", url],
    ]
    assert {name: (cached_media / name).read_bytes() for name in before} == before
    assert not list(cached_media.glob(".meta-*"))


@pytest.mark.parametrize("key", COUNTS)
@pytest.mark.parametrize("missing", [False, True], ids=["null", "absent"])
def test_missing_counts_do_not_fall_back_to_localized_values(cached_media, monkeypatch, key, missing):
    localized = {**KOREAN, key: 9}
    numeric = {**DEFAULT, key: None}
    if missing:
        del numeric[key]
    mock_metadata(monkeypatch, localized, numeric)

    meta = ar.download(URL, cached_media)

    assert meta[key] is None
    assert json.loads((cached_media / "meta.json").read_text(encoding="utf-8"))[key] is None
    assert all(meta[other] == DEFAULT[other] for other in COUNTS if other != key)


# affb88f35, 07fa1dd15: abbreviated localized numbers cannot influence any of the exact numeric fields.
@pytest.mark.parametrize("mask", range(1 << len(COUNTS)))
def test_reference_counts_are_independent_of_localized_counts(mask, cached_media, monkeypatch):
    localized = {**KOREAN}
    exact = {**DEFAULT}
    for i, key in enumerate(COUNTS):
        localized[key] = (mask + 1) * (i + 1)
        exact[key] = (0 if i % 2 == 0 else 2**54 + i) if mask & (1 << i) else None
    mock_metadata(monkeypatch, localized, exact)
    result = ar.download(URL, cached_media)
    assert result == {**localized, **{k: exact[k] for k in COUNTS}}
    assert json.loads((cached_media / "meta.json").read_text(encoding="utf-8")) == result


def test_zero_counts_are_not_replaced_by_localized_counts(cached_media, monkeypatch):
    mock_metadata(monkeypatch, KOREAN, {**DEFAULT, **dict.fromkeys(COUNTS, 0)})

    meta = ar.download(URL, cached_media)

    assert {key: meta[key] for key in COUNTS} == dict.fromkeys(COUNTS, 0)


def test_large_counts_keep_integer_precision(cached_media, monkeypatch):
    exact = 2**53 + 1
    mock_metadata(monkeypatch, KOREAN, {**DEFAULT, **dict.fromkeys(COUNTS, exact)})

    meta = ar.download(URL, cached_media)

    assert {key: meta[key] for key in COUNTS} == dict.fromkeys(COUNTS, exact)


@pytest.mark.parametrize("path", ["reel", "reels", "p", "pixe.official.kr/reel"])
def test_instagram_keeps_single_metadata_request_and_nullable_fields(cached_media, monkeypatch, path):
    info = {
        **KOREAN,
        "id": "DeqozdtT6CS",
        "title": "Video by pixe.official.kr",
        "channel": "pixe.official.kr",
        "channel_id": None,
        "duration": None,
        "view_count": None,
        "like_count": 21622,
        "comment_count": 155,
        "channel_follower_count": None,
        "tags": None,
    }
    url = f"https://www.instagram.com/{path}/{info['id']}/?igsh=example"
    calls = mock_metadata(monkeypatch, info)

    assert ar.download(url, cached_media) == info
    assert calls == [["yt-dlp", "--skip-download", "--dump-json", "--no-warnings", url]]


@pytest.mark.parametrize("stage", [0, 1], ids=["korean", "default"])
def test_nonzero_metadata_exit_never_caches_even_valid_stdout(tmp_path, monkeypatch, stage):
    failure = subprocess.CompletedProcess([], 1, json.dumps(DEFAULT), "metadata unavailable")
    calls = mock_metadata(monkeypatch, *([KOREAN] * stage), failure)

    with pytest.raises(RuntimeError, match=r"metadata failed \(exit 1\): metadata unavailable"):
        ar.download(URL, tmp_path)

    assert len(calls) == stage + 1
    assert list(tmp_path.iterdir()) == []


@pytest.mark.parametrize("stage", [0, 1], ids=["korean", "default"])
def test_metadata_process_start_failure_never_creates_cache(tmp_path, monkeypatch, stage):
    calls = []

    def run(cmd):
        calls.append(cmd)
        if len(calls) == stage + 1:
            raise OSError("cannot launch yt-dlp")
        return subprocess.CompletedProcess(cmd, 0, json.dumps(KOREAN), "")

    monkeypatch.setattr(ar, "run", run)

    with pytest.raises(RuntimeError, match="metadata could not run: cannot launch yt-dlp"):
        ar.download(URL, tmp_path)

    assert len(calls) == stage + 1
    assert list(tmp_path.iterdir()) == []


@pytest.mark.parametrize("stage", [0, 1], ids=["korean", "default"])
@pytest.mark.parametrize("payload, message", [
    ("", "invalid JSON"),
    ('{"id":', "invalid JSON"),
    (json.dumps(KOREAN) + "\n" + json.dumps(DEFAULT), "invalid JSON"),
    ("null", "must describe one video"),
    ("[]", "must describe one video"),
    ("42", "must describe one video"),
    (json.dumps({**KOREAN, "_type": "playlist"}), "must describe one video"),
])
def test_malformed_metadata_never_creates_cache(tmp_path, monkeypatch, stage, payload, message):
    response = subprocess.CompletedProcess([], 0, payload, "")
    calls = mock_metadata(monkeypatch, *([KOREAN] * stage), response)

    with pytest.raises(RuntimeError, match=message):
        ar.download(URL, tmp_path)

    assert len(calls) == stage + 1
    assert list(tmp_path.iterdir()) == []


@pytest.mark.parametrize("stage", [0, 1], ids=["korean", "default"])
@pytest.mark.parametrize("key, value, message", [
    ("id", "differentId", "identity mismatch"),
    ("id", None, "identity mismatch"),
    ("title", None, "invalid title"),
    ("title", " ", "invalid title"),
    ("description", [], "invalid description"),
    ("channel_id", 123, "invalid channel_id"),
    ("duration", float("nan"), "invalid duration"),
    ("duration", float("inf"), "invalid duration"),
    ("duration", -1, "invalid duration"),
    ("duration", True, "invalid duration"),
    ("tags", "not a list", "invalid tags"),
    ("tags", [None], "invalid tags"),
])
def test_invalid_fields_never_create_cache(tmp_path, monkeypatch, stage, key, value, message):
    mock_metadata(monkeypatch, *([KOREAN] * stage), {**KOREAN, key: value})

    with pytest.raises(RuntimeError, match=message):
        ar.download(URL, tmp_path)

    assert list(tmp_path.iterdir()) == []


@pytest.mark.parametrize("stage", [0, 1], ids=["korean", "default"])
@pytest.mark.parametrize("key", COUNTS)
@pytest.mark.parametrize("value", ["4000", -1, True, 4.5, float("nan"), float("inf")])
def test_invalid_counts_are_not_coerced_or_cached(tmp_path, monkeypatch, stage, key, value):
    mock_metadata(monkeypatch, *([KOREAN] * stage), {**KOREAN, key: value})

    with pytest.raises(RuntimeError, match=f"invalid {key}"):
        ar.download(URL, tmp_path)

    assert list(tmp_path.iterdir()) == []


def test_mismatched_channel_identity_is_not_merged(tmp_path, monkeypatch):
    mock_metadata(monkeypatch, KOREAN, {**DEFAULT, "channel_id": "UCother"})

    with pytest.raises(RuntimeError, match="channel identity mismatch"):
        ar.download(URL, tmp_path)

    assert list(tmp_path.iterdir()) == []


def test_failed_second_fetch_can_be_retried_without_poisoned_cache(cached_media, monkeypatch):
    failure = subprocess.CompletedProcess([], 1, "", "unavailable")
    mock_metadata(monkeypatch, KOREAN, failure)
    with pytest.raises(RuntimeError, match="default metadata failed"):
        ar.download(URL, cached_media)
    assert not (cached_media / "meta.json").exists()

    calls = mock_metadata(monkeypatch, KOREAN, DEFAULT)
    meta = ar.download(URL, cached_media)

    assert len(calls) == 2
    assert meta["comment_count"] == 4000
    assert meta["like_count"] == 12567


def test_cache_publish_failure_leaves_no_partial_metadata(cached_media, monkeypatch):
    mock_metadata(monkeypatch, KOREAN, DEFAULT)

    def fail_replace(source, target):
        assert source.parent == cached_media
        assert target == cached_media / "meta.json"
        assert json.loads(source.read_text(encoding="utf-8"))["comment_count"] == 4000
        raise OSError("cannot publish cache")

    monkeypatch.setattr(Path, "replace", fail_replace)
    with pytest.raises(OSError, match="cannot publish cache"):
        ar.download(URL, cached_media)

    assert not (cached_media / "meta.json").exists()
    assert not list(cached_media.glob(".meta-*"))


def test_partial_cache_write_is_not_published(cached_media, monkeypatch):
    mock_metadata(monkeypatch, KOREAN, DEFAULT)

    def fail_dump(data, output, **kwargs):
        output.write('{"id":')
        raise OSError("disk full")

    monkeypatch.setattr(ar.json, "dump", fail_dump)
    with pytest.raises(OSError, match="disk full"):
        ar.download(URL, cached_media)

    assert not (cached_media / "meta.json").exists()
    assert not list(cached_media.glob(".meta-*"))


def test_existing_research_cache_is_used_without_metadata_requests(cached_media, monkeypatch):
    # Old counts are historical research data, not an invitation to refresh or rewrite.
    raw = json.dumps(KOREAN, ensure_ascii=False, indent=4) + "\n"
    (cached_media / "meta.json").write_text(raw, encoding="utf-8")
    before = {p.name: p.read_bytes() for p in cached_media.iterdir()}
    calls = mock_metadata(monkeypatch)

    assert ar.download(URL, cached_media) == KOREAN
    assert calls == []
    assert {p.name: p.read_bytes() for p in cached_media.iterdir()} == before


@pytest.mark.parametrize("automatic", [False, True], ids=["manual", "auto"])
def test_cached_metadata_keeps_video_download_and_subtitle_selection(tmp_path, monkeypatch, automatic):
    (tmp_path / "meta.json").write_text(json.dumps(KOREAN), encoding="utf-8")
    calls = []

    def run(cmd):
        assert "--dump-json" not in cmd
        calls.append(cmd)
        if "-f" in cmd:
            assert cmd[cmd.index("-f") + 1] == (
                "bv*[height<=720]+ba/b[height<=720]/bv*[width<=720]+ba/b[width<=720]"
            )
            assert cmd[cmd.index("--merge-output-format") + 1] == "mp4"
            assert cmd[cmd.index("-o") + 1] == str(tmp_path / "video.%(ext)s")
            (tmp_path / "video.mp4").write_bytes(b"local fake video")
        else:
            assert "--skip-download" in cmd
            assert cmd[cmd.index("--sub-langs") + 1] == "ko"
            assert cmd[cmd.index("--convert-subs") + 1] == "srt"
            assert cmd[cmd.index("-o") + 1] == str(tmp_path / "subs.%(ext)s")
            if "--write-auto-subs" in cmd or not automatic:
                (tmp_path / "subs.ko.srt").write_text("한국어 자막", encoding="utf-8")
        assert cmd[-1] == URL
        return subprocess.CompletedProcess(cmd, 0, "", "")

    monkeypatch.setattr(ar, "run", run)

    assert ar.download(URL, tmp_path) == KOREAN
    assert (tmp_path / "video.mp4").read_bytes() == b"local fake video"
    assert (tmp_path / "subs.srt").read_text(encoding="utf-8") == "한국어 자막"
    assert (tmp_path / "subs_kind.txt").read_text(encoding="utf-8") == ("auto" if automatic else "manual")
    assert not (tmp_path / "subs.ko.srt").exists()
    assert "--write-subs" in calls[1]
    if automatic:
        assert "--write-auto-subs" in calls[2]
    assert len(calls) == (3 if automatic else 2)


WHISPER_RESULT = {
    "segments": [
        {"start": 0.125, "end": 2.75, "text": "  Hello\n world.  "},
        {"start": 12.375, "end": 14.5, "text": "다음\t문장입니다."},
    ],
    "language": "en",
}
TRANSCRIPT = [(0.125, 2.75, "Hello world."), (12.375, 14.5, "다음 문장입니다.")]


def mock_whispermlx(monkeypatch, payload=None, *, write_output=True, exit_code=0):
    calls = []
    if payload is None:
        payload = json.dumps(WHISPER_RESULT, ensure_ascii=False)

    def run(cmd):
        assert cmd[:len(ar.WHISPERMLX)] == ar.WHISPERMLX
        calls.append(cmd)
        work = Path(cmd[cmd.index("--output_dir") + 1])
        video = Path(cmd[len(ar.WHISPERMLX)])
        assert work.is_dir()
        assert not (work.parent / "stt.json").exists()
        assert not (work.parent / "stt.whispermlx.json").exists()
        if write_output:
            (work / f"{video.stem}.json").write_text(payload, encoding="utf-8")
        return subprocess.CompletedProcess(cmd, exit_code, "private stdout", "token=private-stderr")

    monkeypatch.setattr(ar, "run", run)
    return calls


def forbid_subprocess(cmd):
    raise AssertionError(f"cached reference must not start a subprocess: {cmd}")


@pytest.mark.parametrize("lang", ["auto", "ko", "en"])
def test_whole_audio_transcription_uses_pinned_command_and_selected_language(
    cached_media, monkeypatch, lang
):
    before = {p.name: p.read_bytes() for p in cached_media.iterdir()}
    calls = mock_whispermlx(monkeypatch)

    lines, source = ar.transcribe(cached_media / "video.mp4", cached_media, 45, lang)

    assert lines == TRANSCRIPT
    assert source.startswith("new whispermlx==3.13.1 large-v3-turbo transcription")
    assert f"language={lang}" in source
    assert len(calls) == 1
    cmd = calls[0]
    assert cmd[:8] == [
        "uvx", "--python", "3.12", "--exclude-newer", "2026-08-15T18:31:37Z",
        "--from", "whispermlx==3.13.1", "whispermlx",
    ]
    assert cmd[8] == str(cached_media / "video.mp4")
    assert cmd[cmd.index("--model") + 1] == "large-v3-turbo"
    assert cmd[cmd.index("--output_format") + 1] == "json"
    assert "--no_align" in cmd
    assert "--chunk_size" not in cmd
    if lang == "auto":
        assert "--language" not in cmd
    else:
        assert cmd[cmd.index("--language") + 1] == lang
    cache = json.loads((cached_media / "stt.whispermlx.json").read_text(encoding="utf-8"))
    assert cache == {
        "command": ar.WHISPERMLX, "model": ar.ASR_MODEL, "language": lang,
        "lines": [list(line) for line in TRANSCRIPT],
    }
    assert not (cached_media / "stt.json").exists()
    assert {p.name for p in cached_media.iterdir()} == {*before, "stt.whispermlx.json"}
    assert {name: (cached_media / name).read_bytes() for name in before} == before


@pytest.mark.parametrize("lang", ["auto", "ko", "en"])
def test_historical_transcript_is_immutable_and_never_relabeled(cached_media, monkeypatch, lang):
    raw = json.dumps(TRANSCRIPT, ensure_ascii=False, indent=4) + "\n"
    (cached_media / "stt.json").write_text(raw, encoding="utf-8")
    # Historical research wins even when another ASR cache also exists.
    (cached_media / "stt.whispermlx.json").write_text("unrelated cached research", encoding="utf-8")
    before = {p.name: p.read_bytes() for p in cached_media.iterdir()}
    monkeypatch.setattr(ar, "run", forbid_subprocess)

    lines, source = ar.transcribe(cached_media / "video.mp4", cached_media, 45, lang)

    assert lines == TRANSCRIPT
    assert "cached historical stt.json" in source
    assert "not retranscribed" in source
    assert "ASR/language not recorded" in source
    assert "whispermlx" not in source
    assert {p.name: p.read_bytes() for p in cached_media.iterdir()} == before


@pytest.mark.parametrize("lang", ["auto", "ko", "en"])
def test_whispermlx_cache_skips_subprocess_and_retains_requested_mode(cached_media, monkeypatch, lang):
    mock_whispermlx(monkeypatch)
    ar.transcribe(cached_media / "video.mp4", cached_media, 45, lang)
    before = {p.name: p.read_bytes() for p in cached_media.iterdir()}
    monkeypatch.setattr(ar, "run", forbid_subprocess)

    lines, source = ar.transcribe(cached_media / "video.mp4", cached_media, 45, lang)
    default_lines, default_source = ar.transcribe(cached_media / "video.mp4", cached_media, 45)

    assert lines == default_lines == TRANSCRIPT
    assert source == default_source
    assert source.startswith("cached whispermlx==3.13.1")
    assert f"language={lang}" in source
    assert {p.name: p.read_bytes() for p in cached_media.iterdir()} == before


@pytest.mark.parametrize("metadata, end, accepted", [
    (47, 47, True), (46, 46, True), (None, 47, False),
    (48, 48, False), (47, 47.001, False), (46.9, 46.9, False),
    (True, 47, False), (float("nan"), 47, False),
])
def test_historical_metadata_rounding_never_changes_cache_bytes(
    cached_media, monkeypatch, metadata, end, accepted
):
    (cached_media / "meta.json").write_text(json.dumps({"duration": metadata}), encoding="utf-8")
    rows = [[0, 20, "앞 문장"], [20, end, "끝 문장"]]
    (cached_media / "stt.json").write_text(json.dumps(rows), encoding="utf-8")
    before = {p.name: p.read_bytes() for p in cached_media.iterdir()}
    monkeypatch.setattr(ar, "run", forbid_subprocess)
    if accepted:
        lines, _ = ar.transcribe(cached_media / "video.mp4", cached_media, 46.054)
        assert lines[-1] == (20, min(end, 46.054), "끝 문장")
    else:
        with pytest.raises(RuntimeError, match="invalid timestamps"):
            ar.transcribe(cached_media / "video.mp4", cached_media, 46.054)
    assert {p.name: p.read_bytes() for p in cached_media.iterdir()} == before


@pytest.mark.parametrize("rows", [
    [[0, 47, "앞"], [46, 47, "겹침"]],
    [[0, 20, "앞"], [19, 47, "겹침"]],
    [[20, 47, "뒤"], [0, 20, "앞"]],
    [[0, 20, "앞"], [46.1, 47, "영상 밖"]],
])
def test_historical_rounded_end_does_not_hide_invalid_order(cached_media, monkeypatch, rows):
    (cached_media / "meta.json").write_text('{"duration":47}', encoding="utf-8")
    (cached_media / "stt.json").write_text(json.dumps(rows), encoding="utf-8")
    before = {p.name: p.read_bytes() for p in cached_media.iterdir()}
    monkeypatch.setattr(ar, "run", forbid_subprocess)
    with pytest.raises(RuntimeError, match="invalid timestamps"):
        ar.transcribe(cached_media / "video.mp4", cached_media, 46.054)
    assert {p.name: p.read_bytes() for p in cached_media.iterdir()} == before


# 803b127c4: historical whole-second metadata may pad the last segment, but a read never alters cached bytes.
@pytest.mark.parametrize("seconds", [1, 17, 180])
@pytest.mark.parametrize("fraction", [0.001, 0.125, 0.5, 0.999])
def test_rounded_historical_audio_endpoint_is_clipped_on_read(seconds, fraction, cached_media, monkeypatch):
    duration = seconds + fraction
    rounded_up = seconds + 1
    (cached_media / "meta.json").write_text(json.dumps({"duration": rounded_up}))
    cache = cached_media / "stt.json"
    raw = json.dumps([[0, seconds, "one"], [seconds, rounded_up, "two"]]).encode()
    cache.write_bytes(raw)
    monkeypatch.setattr(ar, "run", forbid_subprocess)
    lines, _ = ar.transcribe(cached_media / "video.mp4", cached_media, duration)
    assert lines == [(0, seconds, "one"), (seconds, duration, "two")]
    assert cache.read_bytes() == raw


@pytest.mark.parametrize("cached_lang, requested", [("ko", "en"), ("en", "ko"), ("auto", "ko")])
def test_different_explicit_language_does_not_overwrite_cache(
    cached_media, monkeypatch, cached_lang, requested
):
    mock_whispermlx(monkeypatch)
    ar.transcribe(cached_media / "video.mp4", cached_media, 45, cached_lang)
    before = {p.name: p.read_bytes() for p in cached_media.iterdir()}
    monkeypatch.setattr(ar, "run", forbid_subprocess)

    with pytest.raises(RuntimeError, match="language differs from --lang; use a new --out"):
        ar.transcribe(cached_media / "video.mp4", cached_media, 45, requested)

    assert {p.name: p.read_bytes() for p in cached_media.iterdir()} == before


@pytest.mark.parametrize("failure", ["start", "decode", "exit", "no-output"])
def test_transcription_process_failure_removes_temporary_output_and_hides_stderr(
    cached_media, monkeypatch, failure
):
    before = {p.name: p.read_bytes() for p in cached_media.iterdir()}
    calls = mock_whispermlx(
        monkeypatch, write_output=failure != "no-output", exit_code=17 if failure == "exit" else 0
    )
    if failure in ("start", "decode"):
        def fail_start(cmd):
            calls.append(cmd)
            if failure == "decode":
                raise UnicodeError("token=private-process-output")
            raise OSError("token=private-start-error")

        monkeypatch.setattr(ar, "run", fail_start)
    message = {
        "start": "whispermlx could not run",
        "decode": "whispermlx could not run",
        "exit": r"whispermlx transcription failed \(exit 17\)",
        "no-output": "whispermlx produced no JSON output",
    }[failure]

    with pytest.raises(RuntimeError, match=message) as error:
        ar.transcribe(cached_media / "video.mp4", cached_media, 45, "en")

    assert "private" not in str(error.value)
    assert len(calls) == 1
    assert {p.name: p.read_bytes() for p in cached_media.iterdir()} == before


@pytest.mark.parametrize("payload, message", [
    ("", "invalid JSON"),
    ('{"segments":', "invalid JSON"),
    (json.dumps(WHISPER_RESULT) + json.dumps(WHISPER_RESULT), "invalid JSON"),
    ("null", "invalid segments"),
    ("[]", "invalid segments"),
    ('{"segments":null}', "invalid segments"),
    ('{"segments":{}}', "invalid segments"),
    ('{"segments":[null]}', "invalid segments"),
    ('{"segments":[{}]}', "invalid timestamps"),
    ('{"segments":[]}', "no transcript segments"),
])
def test_invalid_transcription_json_never_publishes_cache(cached_media, monkeypatch, payload, message):
    before = {p.name: p.read_bytes() for p in cached_media.iterdir()}
    mock_whispermlx(monkeypatch, payload)

    with pytest.raises(RuntimeError, match=message):
        ar.transcribe(cached_media / "video.mp4", cached_media, 45)

    assert {p.name: p.read_bytes() for p in cached_media.iterdir()} == before


@pytest.mark.parametrize("field, value", [
    ("start", -0.1), ("start", True), ("start", "0"), ("start", None),
    ("start", float("nan")), ("start", float("inf")), ("start", 14.5),
    ("end", False), ("end", "2"), ("end", None), ("end", -1),
    ("end", float("nan")), ("end", float("inf")), ("end", 46), ("end", 12.375),
    ("text", None), ("text", []), ("text", 7), ("text", ""), ("text", " \n\t "),
])
def test_invalid_segment_after_valid_speech_never_partially_caches(
    cached_media, monkeypatch, field, value
):
    before = {p.name: p.read_bytes() for p in cached_media.iterdir()}
    segments = [WHISPER_RESULT["segments"][0], {**WHISPER_RESULT["segments"][1], field: value}]
    mock_whispermlx(monkeypatch, json.dumps({"segments": segments}))

    with pytest.raises(RuntimeError, match="invalid (timestamps|text)"):
        ar.transcribe(cached_media / "video.mp4", cached_media, 45)

    assert {p.name: p.read_bytes() for p in cached_media.iterdir()} == before


@pytest.mark.parametrize("segments", [
    list(reversed(WHISPER_RESULT["segments"])),
    [WHISPER_RESULT["segments"][0], {**WHISPER_RESULT["segments"][1], "start": 2.5}],
])
def test_out_of_order_or_overlapping_segments_fail(cached_media, monkeypatch, segments):
    before = {p.name: p.read_bytes() for p in cached_media.iterdir()}
    mock_whispermlx(monkeypatch, json.dumps({"segments": segments}))

    with pytest.raises(RuntimeError, match="invalid timestamps"):
        ar.transcribe(cached_media / "video.mp4", cached_media, 45)

    assert {p.name: p.read_bytes() for p in cached_media.iterdir()} == before


def test_rounded_final_segment_is_clamped_to_media_duration(cached_media, monkeypatch):
    mock_whispermlx(monkeypatch, json.dumps({"segments": [{"start": 0, "end": 45.004, "text": "끝"}]}))

    lines, _ = ar.transcribe(cached_media / "video.mp4", cached_media, 45)

    assert lines == [(0, 45, "끝")]


@pytest.mark.parametrize("overshoot, accepted", [(0.029, True), (0.032, True), (0.033, False)])
def test_vad_frame_end_is_bounded_by_its_receptive_field(cached_media, monkeypatch, overshoot, accepted):
    # Real 46.054s reference: the pinned VAD reports its last frame centre at 46.083s.
    duration = 46.054
    mock_whispermlx(monkeypatch, json.dumps({"segments": [
        {"start": 0.031, "end": 16.265, "text": "앞 문장"},
        {"start": 16.265, "end": duration + overshoot, "text": "끝 문장"},
    ]}))
    if accepted:
        lines, _ = ar.transcribe(cached_media / "video.mp4", cached_media, duration)
        assert lines[-1] == (16.265, duration, "끝 문장")
    else:
        with pytest.raises(RuntimeError, match="invalid timestamps"):
            ar.transcribe(cached_media / "video.mp4", cached_media, duration)
        assert not (cached_media / "stt.whispermlx.json").exists()


@pytest.mark.parametrize("stage", ["write", "publish"])
def test_transcript_cache_is_atomic_and_failed_writes_are_cleaned(cached_media, monkeypatch, stage):
    before = {p.name: p.read_bytes() for p in cached_media.iterdir()}
    mock_whispermlx(monkeypatch)

    if stage == "write":
        def fail_dump(data, output, **kwargs):
            output.write('{"command":')
            raise OSError("disk full")

        monkeypatch.setattr(ar.json, "dump", fail_dump)
    else:
        def fail_replace(source, target):
            assert source.parent.parent == cached_media
            assert target == cached_media / "stt.whispermlx.json"
            assert not target.exists()
            data = json.loads(source.read_text(encoding="utf-8"))
            assert data["lines"] == [list(line) for line in TRANSCRIPT]
            assert data["language"] == "auto"
            raise OSError("cannot publish cache")

        monkeypatch.setattr(Path, "replace", fail_replace)

    with pytest.raises(OSError, match="disk full|cannot publish cache"):
        ar.transcribe(cached_media / "video.mp4", cached_media, 45)

    assert {p.name: p.read_bytes() for p in cached_media.iterdir()} == before


@pytest.mark.parametrize("filename, payload, message", [
    ("stt.json", "{", "valid JSON"),
    ("stt.json", "[]", "no transcript segments"),
    ("stt.json", "[{}]", "invalid segment"),
    ("stt.json", "[null]", "invalid segment"),
    ("stt.json", '[[0,1]]', "invalid segment"),
    ("stt.json", '[[0,1," "]]', "invalid text"),
    ("stt.whispermlx.json", "{", "valid JSON"),
    ("stt.whispermlx.json", json.dumps(TRANSCRIPT), "invalid ASR provenance"),
    ("stt.whispermlx.json", json.dumps({
        "command": ar.WHISPERMLX, "model": ar.ASR_MODEL, "language": "auto", "lines": []
    }), "no transcript segments"),
])
def test_invalid_existing_transcript_is_not_overwritten_or_retranscribed(
    cached_media, monkeypatch, filename, payload, message
):
    (cached_media / filename).write_text(payload, encoding="utf-8")
    if filename == "stt.json":
        (cached_media / "meta.json").write_text('{"duration":45}', encoding="utf-8")
        other_cache = {
            "command": ar.WHISPERMLX, "model": ar.ASR_MODEL,
            "language": "auto", "lines": TRANSCRIPT,
        }
        (cached_media / "stt.whispermlx.json").write_text(json.dumps(other_cache), encoding="utf-8")
    before = {p.name: p.read_bytes() for p in cached_media.iterdir()}
    monkeypatch.setattr(ar, "run", forbid_subprocess)

    with pytest.raises(RuntimeError, match=message):
        ar.transcribe(cached_media / "video.mp4", cached_media, 45)

    assert {p.name: p.read_bytes() for p in cached_media.iterdir()} == before


@pytest.mark.parametrize("duration", [0, -1, True, "45", float("nan"), float("inf")])
def test_invalid_duration_fails_before_subprocess(cached_media, monkeypatch, duration):
    monkeypatch.setattr(ar, "run", forbid_subprocess)

    with pytest.raises(ValueError, match="duration must be finite and positive"):
        ar.transcribe(cached_media / "video.mp4", cached_media, duration)


def test_unknown_language_fails_before_subprocess(cached_media, monkeypatch):
    monkeypatch.setattr(ar, "run", forbid_subprocess)

    with pytest.raises(ValueError, match="language must be auto, ko or en"):
        ar.transcribe(cached_media / "video.mp4", cached_media, 45, "unknown")


@pytest.mark.parametrize("lang, subtitle_languages", [("en", "en"), ("auto", "ko,en")])
def test_reference_language_selects_supplementary_captions(tmp_path, monkeypatch, lang, subtitle_languages):
    (tmp_path / "meta.json").write_text(json.dumps(KOREAN), encoding="utf-8")
    (tmp_path / "video.mp4").write_bytes(b"local fake video")
    calls = []

    def run(cmd):
        calls.append(cmd)
        assert "--write-subs" in cmd
        assert cmd[cmd.index("--sub-langs") + 1] == subtitle_languages
        (tmp_path / "subs.en.srt").write_text("English captions", encoding="utf-8")
        return subprocess.CompletedProcess(cmd, 0, "", "")

    monkeypatch.setattr(ar, "run", run)

    assert ar.download(URL, tmp_path, lang) == KOREAN
    assert len(calls) == 1
    assert (tmp_path / "subs.srt").read_text(encoding="utf-8") == "English captions"


@pytest.mark.parametrize("output", ["", "N/A", "token=private-duration", "nan", "inf", "0", "-1"])
def test_invalid_probed_duration_fails_without_echoing_output(tmp_path, monkeypatch, output):
    monkeypatch.setattr(ar, "run", lambda cmd: subprocess.CompletedProcess(cmd, 0, output, ""))

    with pytest.raises(RuntimeError, match="invalid reference duration") as error:
        ar.probe_duration(tmp_path / "video.mp4")

    assert "private" not in str(error.value)


@pytest.mark.parametrize("start_failure", [False, True])
def test_probed_duration_process_failure_is_not_used(tmp_path, monkeypatch, start_failure):
    def run(cmd):
        if start_failure:
            raise OSError("token=private-start-error")
        return subprocess.CompletedProcess(cmd, 2, "45", "token=private-stderr")

    monkeypatch.setattr(ar, "run", run)

    with pytest.raises(RuntimeError, match="ffprobe") as error:
        ar.probe_duration(tmp_path / "video.mp4")

    assert "private" not in str(error.value)


def test_probed_duration_keeps_subsecond_precision(tmp_path, monkeypatch):
    monkeypatch.setattr(ar, "run", lambda cmd: subprocess.CompletedProcess(cmd, 0, "45.6789\n", ""))

    assert ar.probe_duration(tmp_path / "video.mp4") == 45.6789


@pytest.mark.parametrize("historical", [False, True])
def test_analyze_reports_new_or_cached_provenance_without_mutating_history(tmp_path, monkeypatch, historical):
    directory = tmp_path / VIDEO_ID
    directory.mkdir()
    # A rounded metadata duration must not reject a valid final ASR segment.
    (directory / "meta.json").write_text(json.dumps({**KOREAN, "duration": 14}), encoding="utf-8")
    (directory / "video.mp4").write_bytes(b"local fake video")
    (directory / "subs.srt").write_text("captions", encoding="utf-8")
    if historical:
        (directory / "stt.json").write_text(json.dumps(TRANSCRIPT), encoding="utf-8")
        monkeypatch.setattr(ar, "run", forbid_subprocess)
    else:
        mock_whispermlx(monkeypatch)
    before = {p.name: p.read_bytes() for p in directory.iterdir()}
    monkeypatch.setattr(ar, "probe_duration", lambda video: 14.5)
    monkeypatch.setattr(ar, "cuts", lambda video, duration: [0, duration])
    monkeypatch.setattr(ar, "sheet", lambda *args, **kwargs: None)

    stats = ar.analyze(URL, tmp_path, "en")

    expected = "cached historical stt.json" if historical else "new whispermlx"
    assert stats["transcript_source"].startswith(expected)
    assert stats["duration"] == 14.5
    assert stats["first_line"] == "Hello world."
    transcript = (directory / "transcript.md").read_text(encoding="utf-8")
    assert stats["transcript_source"] in transcript
    assert "apple-stt" not in transcript
    if historical:
        assert "whispermlx" not in transcript
    else:
        assert "language=en" in transcript
    saved_stats = json.loads((directory / "stats.json").read_text(encoding="utf-8"))
    assert saved_stats["transcript_source"] == stats["transcript_source"]
    assert {name: (directory / name).read_bytes() for name in before} == before

    monkeypatch.setattr(ar, "run", forbid_subprocess)
    cached_stats = ar.analyze(URL, tmp_path, "en")
    assert cached_stats["transcript_source"].startswith(
        "cached historical stt.json" if historical else "cached whispermlx"
    )


@pytest.mark.parametrize("option, expected", [(None, "auto"), ("ko", "ko"), ("en", "en")])
def test_cli_forwards_reference_language_to_analysis(tmp_path, monkeypatch, capsys, option, expected):
    arguments = ["analyze_ref.py", "--out", str(tmp_path)]
    if option is not None:
        arguments.extend(["--lang", option])
    arguments.append(URL)
    monkeypatch.setattr(ar.sys, "argv", arguments)
    calls = []

    def analyze(url, root, lang):
        calls.append((url, root, lang))
        return {"id": VIDEO_ID, "transcript_source": "cached historical stt.json"}

    monkeypatch.setattr(ar, "analyze", analyze)

    ar.main()

    assert calls == [(URL, tmp_path, expected)]
    assert json.loads(capsys.readouterr().err)["id"] == VIDEO_ID
