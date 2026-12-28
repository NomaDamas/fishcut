"""The repository check must run the Python suites requested on the command line."""

import subprocess
import sys
import unittest
from contextlib import redirect_stderr, redirect_stdout
from io import StringIO
from unittest.mock import patch

from scripts.tools import fishcut_tools as cli


class CheckSuitesTest(unittest.TestCase):
    def assert_rejected(self, options, message):
        error_output = StringIO()
        with (
            patch.object(sys, "argv", ["fishcut", "check", *options]),
            patch.object(cli, "forbidden_problems", side_effect=AssertionError("static checks started")),
            redirect_stderr(error_output), self.assertRaises(SystemExit) as error,
        ):
            cli.main()
        self.assertEqual(error.exception.code, 2)
        self.assertIn(message, error_output.getvalue())

    def test_filter_requires_suites(self):
        self.assert_rejected(["--only", "stage3d"], "--only requires --suites")

    def test_unknown_filter_is_rejected(self):
        self.assert_rejected(["--suites", "--only", "stage3dd"], "no suite matches")

    def test_empty_filter_is_rejected(self):
        self.assert_rejected(["--suites", "--only", ""], "no suite matches")

    def assert_suites_run(self, options, expected):
        suites = [("speech", ["speech"]), ("visual/image", ["image"]), ("visual/video", ["video"])]
        static_checks = ("forbidden_problems", "doc_link_problems", "doc_map_problems", "decision_log_problems",
                         "export_reference_problems", "export_content_problems", "kit_problems", "notices_problems")
        with (
            patch.object(sys, "argv", ["fishcut", "check", *options]),
            patch.object(cli, "SUITES", suites),
            patch.multiple(cli, **dict.fromkeys(static_checks, lambda: [])),
            patch.object(subprocess, "run", return_value=subprocess.CompletedProcess([], 0, "", "")) as run,
            redirect_stdout(StringIO()),
        ):
            self.assertEqual(cli.main(), 0)
        self.assertEqual([call.args[0][-1] for call in run.call_args_list], expected)

    def test_default_runs_no_python_suite(self):
        self.assert_suites_run([], [])

    def test_suites_runs_every_suite(self):
        self.assert_suites_run(["--suites"], ["speech", "image", "video"])

    def test_capcut_proof_suite_uses_the_shared_pytest_runner(self):
        self.assertIn(
            ("scripts/capcut-proof", ["-m", "pytest", "-q", "scripts/capcut-proof/tests"]),
            cli.SUITES,
        )

    def test_filter_runs_all_matching_suites_in_order(self):
        self.assert_suites_run(["--suites", "--only", "visual/"], ["image", "video"])
