#!/usr/bin/env bash
# AC-2: the compositor bench for the picked candidate (PICKED in scripts/proof/bench/compositor/bench.ts)
# meets every threshold: 4-split + animated text at 30 fps, seek <= 100 ms, preview vs export within the
# measured tolerance, Korean layout vs the Chrome reference, alpha composite vs ffmpeg.
# The last stdout line is the summary with the numbers; the runner prefixes PASS/FAIL AC-2.
# proof: heavy
cd "$FISHCUT_PROOF_ROOT" || exit 2
bench=scripts/proof/bench/compositor
if [ ! -d "$bench/node_modules" ]; then
    bun install --frozen-lockfile --cwd "$bench" >&2 || { echo "bench dependencies failed to install ($bench)"; exit 1; }
fi
# The bench uses the one Electron install (apps/desktop/electron); fail with its install command when missing.
tools_out=$(bun scripts/proof/e2e/tools.ts 2>&1 || true)
printf '%s\n' "$tools_out" | grep -q '^ok   electron' || {
	echo "Electron binary missing; install it with the command tools.ts prints (ELECTRON_INSTALL_HINT in apps/desktop/electron/locations.ts):"
	printf '%s\n' "$tools_out" | grep -A1 -i '^MISS electron' || true
	exit 1
}
bun "$bench/bench.ts" --picked --out "$FISHCUT_PROOF_WORK/compositor-report.json"
code=$?
if [ "$code" -eq 2 ]; then echo "compositor bench crashed (see stderr)"; fi
# Real-time playback is sensitive to other CPU load; record it next to a failure (RESULTS.md, 부하 민감도).
if [ "$code" -ne 0 ]; then echo "load average: $(sysctl -n vm.loadavg)" >&2; fi
exit "$code"
