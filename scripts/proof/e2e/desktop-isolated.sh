#!/usr/bin/env bash
# Launch a packaged Fishcut app with a throwaway workspace.
#
# Usage:
#   bash scripts/proof/e2e/desktop-isolated.sh /path/to/fishcut.app
#
# The app is invoked directly instead of through Finder or `open -a`, so the
# workspace variables reach Electron's main process. The temporary daemon and
# its projects, outputs, and keychain service are removed or stopped when the
# app exits.
set -Eeuo pipefail

if [ "$#" -lt 1 ]; then
	printf 'usage: %s /path/to/fishcut.app [app arguments...]\n' "$0" >&2
	exit 2
fi

APP="$1"
shift
if [ ! -d "$APP" ]; then
	printf 'desktop-isolated: app bundle does not exist: %s\n' "$APP" >&2
	exit 2
fi

APP="$(cd "$APP" && pwd -P)"
PROGRAM="$APP/Contents/Resources/fishcut"
EXECUTABLE="$APP/Contents/MacOS/fishcut"
if [ ! -x "$EXECUTABLE" ]; then
	printf 'desktop-isolated: app executable is missing: %s\n' "$EXECUTABLE" >&2
	exit 2
fi
if [ ! -x "$PROGRAM/bin/bun" ] || [ ! -f "$PROGRAM/apps/cli/main.ts" ]; then
	printf 'desktop-isolated: app program folder is incomplete: %s\n' "$PROGRAM" >&2
	exit 2
fi

RUN_DIR="$(mktemp -d "${TMPDIR:-/tmp}/fishcut-desktop-test.XXXXXX")"
DATA_DIR="$RUN_DIR/data"
SOCKET="$RUN_DIR/daemon.sock"
PROJECTS_DIR="$RUN_DIR/projects"
OUTPUT_DIR="$RUN_DIR/output"
mkdir -p "$DATA_DIR" "$PROJECTS_DIR" "$OUTPUT_DIR"

cleanup() {
	local status=$?
	trap - EXIT INT TERM
	FISHCUT_DATA_DIR="$DATA_DIR" \
	FISHCUT_SOCKET="$SOCKET" \
		"$PROGRAM/bin/bun" "$PROGRAM/apps/cli/main.ts" stop --no-start >/dev/null 2>&1 || true
	/bin/rm -rf "$RUN_DIR"
	exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

export FISHCUT_TEST_APP=1
export FISHCUT_DATA_DIR="$DATA_DIR"
export FISHCUT_SOCKET="$SOCKET"
export FISHCUT_PROJECTS_DIR="$PROJECTS_DIR"
export FISHCUT_OUTPUT_DIR="$OUTPUT_DIR"
export FISHCUT_KEYCHAIN_SERVICE="fishcut-test-$$"
export FISHCUT_EXIT_WITH_PID="$$"

"$EXECUTABLE" "$@"
