"""The retained row bands of tall captures cover their image once, including narrow captures."""

import sys

import pytest

import pii_scan


# ca833146e: excessive overlap used to keep a narrow image's next band at or behind the previous one.
@pytest.mark.parametrize("width", [1, 2, 3, 50, 99, 100, 101, 199, 200, 201, 512])
def test_tiles_advance_and_partition_every_row(width):
    for height in (1, 2 * width - 1, 2 * width, 2 * width + 1, 5 * width + 3):
        # Bound work by image height so a broken loop fails before collecting unbounded duplicate bands.
        previous_trace = sys.gettrace()
        remaining = 30 * (height + 1)

        def count_steps(frame, event, arg):
            nonlocal remaining
            if frame.f_code is pii_scan.tiles.__code__ and event == "line":
                remaining -= 1
                if remaining == 0:
                    raise AssertionError(f"tiling did not finish for {width}x{height}")
            return count_steps

        try:
            sys.settrace(count_steps)
            bands = pii_scan.tiles(width, height)
        finally:
            sys.settrace(previous_trace)

        assert bands[0][0] == 0 and bands[-1][1] == height
        kept = []
        previous_start = -1
        for start, end, keep_from, keep_to in bands:
            assert previous_start < start <= keep_from < keep_to <= end <= height
            kept.extend(range(keep_from, keep_to))
            previous_start = start
        assert kept == list(range(height))
