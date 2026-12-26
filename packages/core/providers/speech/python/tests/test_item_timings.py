"""Offline regression coverage; all ASR calls are mocked."""

import importlib.util
import io
import json
import sys
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from unittest.mock import patch


SCRIPT = Path(__file__).resolve().parents[1] / "item_timings.py"
SPEC = importlib.util.spec_from_file_location("item_timings", SCRIPT)
item_timings = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(item_timings)


def word(text, start=0.0, end=0.5):
    return {"word": text, "start": start, "end": end}


class ItemTimingsTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.audio = self.root / "assets" / "audio" / "narration.wav"
        self.audio.parent.mkdir(parents=True)
        self.audio.write_bytes(b"audio must remain unchanged; ASR is mocked")
        self.align = self.root / "align" / "narration.json"
        self.timings = self.audio.parent / "timings.json"
        self.items = self.root / "items.json"
        self.out = self.root / "item_timings.json"
        self.save(self.align, {"segments": [{"words": [word("hello")]}]})
        self.save(self.timings, {"segments": [{"start": 0.0, "end": 5.0}]})
        self.save(self.items, [{"seg": 0, "parts": ["hello"]}])
        self.out.write_bytes(b"previous approved output\n")

    def save(self, path, data):
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")

    def invoke(self, *, align=None, default_align=False, generate=None, lang=None):
        argv = [
            "item_timings.py",
            "--audio", str(self.audio),
            "--timings", str(self.timings),
            "--items", str(self.items),
            "--out", str(self.out),
        ]
        if not default_align:
            argv.extend(["--align", str(align or self.align)])
        if lang is not None:
            argv.extend(["--lang", lang])
        stdout, stderr = io.StringIO(), io.StringIO()
        code = 0
        with (
            patch.object(sys, "argv", argv),
            patch.object(item_timings.subprocess, "run", side_effect=generate) as asr,
            redirect_stdout(stdout),
            redirect_stderr(stderr),
        ):
            try:
                item_timings.main()
            except SystemExit as exc:
                code = exc.code
        return code, stdout.getvalue(), stderr.getvalue(), asr

    def assert_rejected(self, message):
        paths = (self.audio, self.align, self.timings, self.items, self.out)
        before = {path: path.read_bytes() for path in paths}
        code, stdout, stderr, asr = self.invoke()
        self.assertEqual(code, 2)
        self.assertEqual(stdout, "")
        self.assertIn(message, stderr)
        self.assertNotIn("Traceback", stderr)
        asr.assert_not_called()
        self.assertEqual({path: path.read_bytes() for path in paths}, before)
        return stderr

    def test_historical_runs_report_actual_length_and_preserve_cached_files(self):
        for token, count in (("다루가", 74), ("The", 223)):
            with self.subTest(token=token, count=count):
                words = [word(token, i / 10, (i + 1) / 10) for i in range(count)]
                self.save(self.align, {"segments": [{"words": words}]})
                stderr = self.assert_rejected(f"repeated {count} consecutive times")
                self.assertIn(str(self.align), stderr)
                self.assertIn(repr(item_timings.norm(token)), stderr)
                self.assertIn("first usable word time 0-0.1s", stderr)
                self.assertIn("full narration", stderr)
                self.assertIn("isolated review folder", stderr)
                self.assertIn("listen to the source", stderr)
                self.assertLess(len(stderr), len(str(self.align)) + 600)

    # c5242422d: segment boundaries and punctuation alone cannot disguise a loop or turn ordinary speech into one.
    def test_alignment_repetition_is_independent_of_segment_partition(self):
        for count in range(1, 14):
            for width in range(1, count + 1):
                with self.subTest(count=count, width=width):
                    tokens = []
                    for i in range(count):
                        tokens.extend([word("Hello!" if i % 2 else "HELLO", i, i + 0.5), {"word": "..."}])
                    segments = [{"words": tokens[start:start + width]} for start in range(0, len(tokens), width)]
                    self.save(self.align, {"segments": segments})
                    if count >= 8:
                        with self.assertRaisesRegex(item_timings.InputError, f"repeated {count} consecutive"):
                            item_timings.words_of(self.align)
                    else:
                        self.assertEqual(item_timings.words_of(self.align), tokens[::2])

    # 7cda3a3ee: an exact later word wins over any number of earlier near-matching prefixes.
    def test_item_uses_exact_match_after_a_run_of_prefixes(self):
        for token in ("재부팅", "restart", "다시"):
            for count in range(1, 9):
                with self.subTest(token=token, count=count):
                    words = [word("first", 0.0, 0.1)]
                    words += [word(token + "x", i, i + 0.1) for i in range(1, count + 1)]
                    words.append(word(token, count + 1, count + 1.1))
                    self.save(self.timings, {"segments": [{"start": 0, "end": count + 2}]})
                    self.save(self.items, [{"seg": 0, "parts": ["first", token]}])
                    rows = item_timings.rows_of(words, self.timings, self.items)
                    self.assertEqual((rows[0]["end"], rows[1]["start"], rows[1]["word"]), (count + 1, count + 1, token))

    # 1da6820fe: omitted optional fields stay valid and interpreting a repeated item key never depends on order.
    def test_optional_fields_do_not_change_item_identity(self):
        fields = {"end": 2.0, "seg": 0, "text": "sample", "word": "word"}
        for mask in range(1 << len(fields)):
            with self.subTest(mask=mask):
                a = {"key": "a", "start": 1, **{k: v for i, (k, v) in enumerate(fields.items()) if mask & (1 << i)}}
                b = {"key": "b", "start": 0}
                for rows in ([a, b], [b, a]):
                    self.assertEqual(item_timings.validate_item_timing_rows(rows), {"a": a, "b": b})
                    with self.assertRaisesRegex(item_timings.InputError, "duplicate item key"):
                        item_timings.validate_item_timing_rows([*rows, {**a, "start": 0}])

    def test_case_and_punctuation_do_not_break_runs_across_segments(self):
        variants = ["The", "THE!", "the,", "(The)", "the", "THE", "The?", "the."]
        segments = [{"words": [word("before", 0.0, 0.1)]}]
        for i, token in enumerate(variants):
            segments.extend([
                {"words": [word(token, 1.0 + i / 10, 1.1 + i / 10)]},
                {"words": [{"word": "..."}, {"word": "!"}, {"word": ""}]},
                {"words": []},
            ])
        segments.append({"words": [word("after", 3.0, 3.5)]})
        self.save(self.align, {"segments": segments})
        stderr = self.assert_rejected("repeated 8 consecutive times")
        self.assertIn("normalized token 'the'", stderr)
        self.assertIn("first usable word time 1-1.1s", stderr)

    def test_threshold_seven_allowed_eight_rejected(self):
        for count in (7, 8):
            with self.subTest(count=count):
                words = [word("hello", i / 10, (i + 1) / 10) for i in range(count)]
                self.save(self.align, {"segments": [{"words": words}]})
                if count == 8:
                    self.assert_rejected("threshold 8")
                else:
                    self.assertEqual(item_timings.words_of(self.align), words)
                    code, _, stderr, asr = self.invoke()
                    self.assertEqual((code, stderr), (0, ""))
                    asr.assert_not_called()
                    self.assertEqual(json.loads(self.out.read_text())[0]["word"], "hello")

    def test_ordinary_repetitions_and_different_words_are_unchanged(self):
        tokens = ["yes", "yes", "no", "no", "no"] + ["the", "other"] * 30
        tokens += ["the"] * 7 + ["different"] + ["the"] * 7
        words = [word(token, i / 100, (i + 1) / 100) for i, token in enumerate(tokens)]
        self.save(self.align, {"segments": [{"words": words}]})
        self.assertEqual(item_timings.words_of(self.align), words)
        code, _, stderr, asr = self.invoke()
        self.assertEqual((code, stderr), (0, ""))
        asr.assert_not_called()

    def test_untimed_and_invalid_time_words_cannot_hide_repetition(self):
        for timing in (
            {},
            {"end": 1.0},
            {"start": None},
            {"start": 0.0},
            {"start": "0", "end": "1"},
            {"start": True, "end": 1.0},
            {"start": float("nan"), "end": float("inf")},
            {"start": 2.0, "end": 1.0},
        ):
            with self.subTest(timing=timing):
                words = [{"word": "다루가", **timing} for _ in range(74)]
                self.save(self.align, {"segments": [{"words": words}]})
                stderr = self.assert_rejected("repeated 74 consecutive times")
                self.assertIn("no usable word time", stderr)

    def test_missing_time_in_middle_is_counted_and_valid_time_reported(self):
        words = [{"word": "THE"}] * 3 + [word("the", 1.25, 1.5)]
        words += [{"word": "the", "start": None}] * 4
        self.save(self.align, {"segments": [{"words": words[:4]}, {"words": words[4:]}]})
        stderr = self.assert_rejected("repeated 8 consecutive times")
        self.assertIn("first usable word time 1.25-1.5s", stderr)

    def test_untimed_nonrepeated_words_keep_existing_filter_behavior(self):
        timed = [word("hello")]
        words = [{"word": "untimed"}, *timed, {"word": "other", "end": 1.0}]
        self.save(self.align, {"segments": [{"words": words}, {}]})
        self.assertEqual(item_timings.words_of(self.align), timed)

    def test_repetition_diagnostic_is_bounded_and_precedes_item_parsing(self):
        token = "a" * 10000
        words = [word(token)] * 223
        self.save(self.align, {"segments": [{"words": words}]})
        self.items.write_text("not JSON", encoding="utf-8")
        stderr = self.assert_rejected("repeated 223 consecutive times")
        self.assertNotIn(token, stderr)
        self.assertIn("a" * 80 + "...", stderr)
        self.assertLess(len(stderr), len(str(self.align)) + 700)

    def test_empty_and_malformed_alignment_fail_cleanly(self):
        cases = (
            None, [], {}, {"segments": None}, {"segments": {}},
            {"segments": []}, {"segments": [None]}, {"segments": [{}]},
            {"segments": [{"words": None}]}, {"segments": [{"words": {}}]},
            {"segments": [{"words": []}]}, {"segments": [{"words": [None]}]},
            {"segments": [{"words": ["hello"]}]},
            {"segments": [{"words": [{"start": 0, "end": 1}]}]},
            {"segments": [{"words": [{"word": 42}]}]},
            {"segments": [{"words": [{"word": "untimed"}]}]},
        )
        for data in cases:
            with self.subTest(data=data):
                self.save(self.align, data)
                self.assert_rejected(str(self.align))

    def test_invalid_json_and_utf8_fail_without_source_echo(self):
        for path in (self.align, self.timings, self.items):
            original = path.read_bytes()
            for content in (b"", b"private-input-not-json", b"\xff"):
                with self.subTest(path=path.name, content=content):
                    path.write_bytes(content)
                    stderr = self.assert_rejected(str(path))
                    self.assertNotIn("private-input-not-json", stderr)
            path.write_bytes(original)

    def test_unusable_word_times_fail_cleanly(self):
        for start, end in (
            (None, 1), (True, 1), (0, False), ("0", 1), (0, None),
            (float("nan"), 1), (0, float("inf")), (-1, 1), (2, 1), (10 ** 400, 10 ** 400),
        ):
            with self.subTest(start=start, end=end):
                self.save(self.align, {"segments": [{"words": [word("hello", start, end)]}]})
                self.assert_rejected("finite nonnegative start/end times")
        self.save(self.align, {"segments": [{"words": [{"word": "hello", "start": 0}]}]})
        self.assert_rejected("finite nonnegative start/end times")

    def test_invalid_item_and_needed_segment_shapes_fail_cleanly(self):
        cases = (
            None, {}, [None], [{}], [{"seg": True, "parts": ["hello"]}],
            [{"seg": -1, "parts": ["hello"]}], [{"seg": 1, "parts": ["hello"]}],
            [{"seg": 0}], [{"seg": 0, "parts": "hello"}],
            [{"seg": 0, "parts": [None]}], [{"seg": 0, "parts": [""]}],
            [{"seg": 0, "parts": ["hello"], "keys": "hello"}],
            [{"seg": 0, "parts": ["hello"], "keys": []}],
            [{"seg": 0, "parts": ["hello"], "match": "hello"}],
            [{"seg": 0, "parts": ["hello"], "match": [12]}],
            [{"seg": 0, "parts": ["hello"], "match": [None, None]}],
        )
        original = self.items.read_bytes()
        for data in cases:
            with self.subTest(items=data):
                self.save(self.items, data)
                self.assert_rejected(str(self.items))
        self.items.write_bytes(original)
        for data in (
            None, [], {}, {"segments": {}}, {"segments": [None]},
            {"segments": [{"start": 0}]}, {"segments": [{"start": True, "end": 2}]},
            {"segments": [{"start": 0, "end": float("nan")}]},
            {"segments": [{"start": 2, "end": 1}]},
        ):
            with self.subTest(timings=data):
                self.save(self.timings, data)
                self.assert_rejected(str(self.timings))

    def test_matching_failure_keeps_existing_output(self):
        self.save(self.items, [{"seg": 0, "parts": ["hello", "missing"]}])
        self.assert_rejected("no aligned word for 'missing'")

    def test_late_item_failure_cannot_publish_partial_rows(self):
        self.save(self.items, [
            {"seg": 0, "parts": ["hello"]},
            {"seg": 0, "parts": ["hello", "missing"]},
        ])
        self.assert_rejected("no aligned word for 'missing'")

    def test_unencodable_output_is_rejected_before_opening_existing_output(self):
        data = [{"seg": 0, "parts": ["hello"], "keys": [chr(0xD800)]}]
        self.items.write_text(json.dumps(data), encoding="utf-8")
        self.assert_rejected("cannot serialize item timings")

    def test_rejected_alignment_does_not_create_missing_output(self):
        self.out = self.root / "not-published.json"
        self.save(self.align, {"segments": []})
        before = self.align.read_bytes()
        code, stdout, stderr, asr = self.invoke()
        self.assertEqual((code, stdout), (2, ""))
        self.assertIn("no words with usable", stderr)
        asr.assert_not_called()
        self.assertFalse(self.out.exists())
        self.assertEqual(self.align.read_bytes(), before)

    def test_valid_output_bytes_and_matching_semantics_are_unchanged(self):
        self.save(self.align, {"segments": [{"words": [
            word("excluded", 0.0, 0.5),
            word("KT-X", 0.8004, 1.5996),
            word("로또", 1.50049, 1.8),
            word("홈텍스", 2.2504, 2.5),
            word("MIT", 3.00049, 3.5),
            word("다음", 3.8, 4.2),
        ]}]})
        self.save(self.timings, {"segments": [
            {"start": 1.0, "end": 4.0}, {"start": 4.0, "end": 5.0},
        ]})
        self.save(self.items, [
            {"seg": 0, "parts": ["첫 항목", "로또", "홈택스", "엠아이티"],
             "keys": ["ktx", "lotto", "hometax", "mit"],
             "match": [None, None, None, "MIT"]},
            {"seg": 1, "parts": ["다음 문장"], "match": []},
        ])
        inputs = (self.audio, self.align, self.timings, self.items)
        before = {path: path.read_bytes() for path in inputs}
        code, stdout, stderr, asr = self.invoke(default_align=True)
        self.assertEqual((code, stderr), (0, ""))
        asr.assert_not_called()
        expected = (
            '[\n {\n  "seg": 0,\n  "text": "첫 항목",\n  "key": "ktx",\n'
            '  "start": 0.8,\n  "end": 1.5,\n  "word": "KT-X"\n },\n'
            ' {\n  "seg": 0,\n  "text": "로또",\n  "key": "lotto",\n'
            '  "start": 1.5,\n  "end": 2.25,\n  "word": "로또"\n },\n'
            ' {\n  "seg": 0,\n  "text": "홈택스",\n  "key": "hometax",\n'
            '  "start": 2.25,\n  "end": 3.0,\n  "word": "홈텍스"\n },\n'
            ' {\n  "seg": 0,\n  "text": "엠아이티",\n  "key": "mit",\n'
            '  "start": 3.0,\n  "end": 4.0,\n  "word": "MIT"\n },\n'
            ' {\n  "seg": 1,\n  "text": "다음 문장",\n  "key": "다음 문장",\n'
            '  "start": 3.8,\n  "end": 5.0,\n  "word": "다음"\n }\n]'
        ).encode("utf-8")
        self.assertEqual(self.out.read_bytes(), expected)
        self.assertEqual({path: path.read_bytes() for path in inputs}, before)
        self.assertIn("(aligned: MIT)", stdout)

    def test_exact_word_wins_over_an_earlier_longer_word_with_the_same_start(self):
        # cve-2026-98432-short seg 9: "업데이트했다면 꼭 재부팅하세요 재부팅 전에는 ..." (#663)
        self.save(self.align, {"segments": [{"words": [
            word("업데이트했다면", 0.0, 0.8),
            word("꼭", 0.9, 1.0),
            word("재부팅하세요", 1.1, 1.9),
            word("재부팅", 2.2, 2.6),
            word("전에는", 2.6, 3.0),
            word("홈텍스", 3.2, 3.6),
        ]}]})
        self.save(self.items, [
            {"seg": 0, "parts": ["업데이트했다면 꼭 재부팅하세요", "재부팅 전에는", "홈택스"],
             "keys": ["update", "reboot", "hometax"], "match": [None, "재부팅", None]},
        ])
        code, stdout, stderr, asr = self.invoke()
        self.assertEqual((code, stderr), (0, ""))
        rows = json.loads(self.out.read_text(encoding="utf-8"))
        self.assertEqual(
            [(r["key"], r["start"], r["word"]) for r in rows],
            [("update", 0.0, "업데이트했다면"), ("reboot", 2.2, "재부팅"),
             ("hometax", 3.2, "홈텍스")],
        )

    # 8d546391d, 515bc5cd1: every uncached alignment uses the pinned model and window; replay of its cache is offline.
    def test_pinned_alignment_window_and_cache_reuse_for_local_audio(self):
        for lang in ("en", "ko"):
            for stem in ("line", "두 번째 줄", "take.01"):
                with self.subTest(lang=lang, stem=stem):
                    audio = self.root / f"{stem}.wav"
                    align = self.root / lang / f"{stem}.json"
                    def generate(cmd, *, check):
                        self.assertTrue(check)
                        self.assertEqual(cmd[:8], ["uvx", "--python", "3.12", "--exclude-newer",
                                                   "2026-08-15T18:31:37Z", "--from", "whispermlx==3.13.1", "whispermlx"])
                        self.assertEqual(cmd[8], str(audio))
                        self.assertEqual(cmd[cmd.index("--language") + 1], lang)
                        self.assertEqual(cmd[cmd.index("--chunk_size") + 1], "15")
                        align.write_bytes(b"{}")
                    with patch.object(item_timings.subprocess, "run", side_effect=generate) as process:
                        item_timings.ensure_align(audio, align, lang)
                        item_timings.ensure_align(audio, align, lang)
                    self.assertEqual(process.call_count, 1)

    def test_generated_alignment_uses_exact_pinned_command_then_reuses_cache(self):
        align = self.root / "review" / "custom-name.json"
        raw = b'{"segments":[{"words":[{"word":"hello","start":0.0,"end":0.5}]}]}\n'

        def generate(command, *, check):
            (align.parent / self.audio.with_suffix(".json").name).write_bytes(raw)

        code, _, stderr, asr = self.invoke(align=align, generate=generate)
        self.assertEqual((code, stderr), (0, ""))
        asr.assert_called_once_with([
            "uvx", "--python", "3.12", "--exclude-newer", "2026-08-15T18:31:37Z",
            "--from", "whispermlx==3.13.1", "whispermlx", str(self.audio),
            "--language", "ko", "--model", "large-v3-turbo", "--chunk_size", "15",
            "--output_format", "json", "--output_dir", str(align.parent),
            "--print_progress", "False",
        ], check=True)
        self.assertEqual(align.read_bytes(), raw)
        output = self.out.read_bytes()
        code, _, stderr, asr = self.invoke(align=align)
        self.assertEqual((code, stderr), (0, ""))
        asr.assert_not_called()
        self.assertEqual(self.out.read_bytes(), output)
        self.assertEqual(align.read_bytes(), raw)

    def test_invalid_generated_alignment_preserved_and_rechecked_without_retry(self):
        for name, data, message in (
            ("repeat", {"segments": [{"words": [word("The")] * 223}]}, "repeated 223"),
            ("empty", {"segments": []}, "no words with usable"),
        ):
            with self.subTest(name=name):
                align = self.root / name / "narration.json"
                raw = json.dumps(data).encode("utf-8")
                output = self.out.read_bytes()

                def generate(command, *, check):
                    align.write_bytes(raw)

                code, stdout, stderr, asr = self.invoke(
                    align=align, generate=generate, lang="en"
                )
                self.assertEqual((code, stdout), (2, ""))
                self.assertIn(message, stderr)
                asr.assert_called_once()
                command = asr.call_args.args[0]
                self.assertEqual(command[command.index("--language") + 1], "en")
                # the one run used the default window; a bad result is not retried with another size
                self.assertEqual(command.count("--chunk_size"), 1)
                self.assertEqual(command[command.index("--chunk_size") + 1], "15")
                self.assertEqual(align.read_bytes(), raw)
                self.assertEqual(self.out.read_bytes(), output)
                code, _, stderr, asr = self.invoke(align=align)
                self.assertEqual(code, 2)
                self.assertIn(message, stderr)
                asr.assert_not_called()
                self.assertEqual(align.read_bytes(), raw)
                self.assertEqual(self.out.read_bytes(), output)


if __name__ == "__main__":
    unittest.main()
