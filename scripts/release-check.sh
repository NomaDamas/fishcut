#!/usr/bin/env bash
# Release check (#237): from a fresh checkout and an empty data folder, only `./fishcut`:
# letterbox + dev-demo project -> script, fake speech, subtitles, export mp4 -> ffprobe 1080x1920 with audio ->
# stop the daemon, start it again, reopen the project -> the same document hash, and a second export of the
# same length.
#
# Usage: bash scripts/release-check.sh [<checkout>] [<log>]
#   <checkout>  the tree to check (default: this repository). Run it on a fresh clone with `bun install --frozen-lockfile`
#               done, and again on the `./fishcut export-public` candidate.
#   <log>       where the run log goes (default: <work>/release-check.log)
# The data folder is a new temp folder (never ~/.fishcut), the speech provider is the fake one (no paid API, no
# personal voice, no model download), and nothing is uploaded. The daemon is stopped when the script ends.
# Last line: "release-check: PASS ..." or "release-check: FAIL ...". Exit 0 only on PASS.
set -uo pipefail
root=$(cd "${1:-$(dirname "$0")/..}" && pwd)
. "$root/scripts/ffmpeg/env.sh" # the pinned ffmpeg of the checkout under test (packages/core/ffmpeg)
work=$(mktemp -d "${TMPDIR:-/tmp}/release-check.XXXXXX")
log=${2:-$work/release-check.log}
data="$work/data"
mkdir -p "$data/projects"
cd "$root" || exit 2
fishcut="$root/fishcut"
say() { echo "$*" | tee -a "$log"; }
fail() { say "release-check: FAIL $*"; exit 1; }
stop_daemon() {
    bun apps/cli/main.ts --data-dir "$data" --no-start stop >/dev/null 2>&1 || true
    if [ -f "$data/daemon.json" ]; then
        pid=$(jq -r '.pid // empty' "$data/daemon.json" 2>/dev/null)
        [ -n "$pid" ] && kill "$pid" 2>/dev/null || true
    fi
}
trap stop_daemon EXIT

: >"$log"
say "release-check: host $(hostname -s), $(uname -s) $(uname -m), bun $(bun --version), ffprobe $("$FISHCUT_FFPROBE" -version | head -n 1 | cut -d' ' -f3)"
say "release-check: checkout $root ($(git rev-parse --short HEAD 2>/dev/null || echo 'not a git checkout')), work $work"
for f in fishcut scripts/proof/fixtures/dev-demo/build.sh packages/core/providers/test/fake-speech.ts; do
    [ -e "$f" ] || fail "$f is missing from the checkout"
done

export FISHCUT_PROVIDER_MODULES="$root/packages/core/providers/test/fake-speech.ts"
export FISHCUT_PROJECTS_DIR="$data/projects"
export FISHCUT_OUTPUT_DIR="$work/results"
export FISHCUT_SOCKET="$data/daemon.sock"
export FISHCUT_DATA_DIR="$data"
pcli() { "$fishcut" --data-dir "$data" --project "$project" "$@"; }
project="$work/project"

say "release-check: 1. start the daemon on the empty data folder (./fishcut --data-dir <new> health)"
"$fishcut" --data-dir "$data" health >>"$log" 2>&1 || fail "./fishcut health did not start the daemon"

say "release-check: 2. build letterbox + dev-demo (create, script, fake speech, subtitles, style check)"
DEV_DEMO_TTS=fake DEV_DEMO_CLI="$fishcut" bash scripts/proof/fixtures/dev-demo/build.sh "$project" >>"$log" 2>&1 ||
    { tail -n 12 "$log"; fail "build.sh failed: $(grep -v '^[[:space:]]*$' "$log" | tail -n 1 | cut -c1-140)"; }

probe() { # <mp4> -> "WxH audio=<n> duration=<s>"
    "$FISHCUT_FFPROBE" -v error -show_entries stream=codec_type,width,height:format=duration -of json "$1" |
        jq -r '"\([.streams[] | select(.codec_type=="video")][0] | "\(.width)x\(.height)") audio=\([.streams[] | select(.codec_type=="audio")] | length) duration=\(.format.duration | tonumber | . * 100 | round / 100)"'
}
export_mp4() { # <name> -> prints the mp4 path
    local out path
    out=$(pcli export --skip-stage-check --wait --json) || { echo "$out" >&2; return 1; }
    path=$(jq -r '.job.result.path // .job.result.out // .job.result.file // empty' <<<"$out")
    [ -n "$path" ] || { echo "no output path in: $(jq -c '.job.result' <<<"$out")" >&2; return 1; }
    case "$path" in /*) ;; *) path="$project/$path" ;; esac
    echo "$path"
}
# The revision is an in-memory edit counter of the open project (apps/server/src/project.ts #revision): it is 0 again
# after a reopen. So the check compares the document hash and only logs the revision.
dochash() { # -> sha256 of the sorted document
    pcli show --doc --json | jq -S -c '.doc' | shasum -a 256 | cut -d' ' -f1
}
revision() { pcli show --json | jq -r '.project.revision'; }

say "release-check: 3. export"
mp4a=$(export_mp4) || fail "export failed"
pa=$(probe "$mp4a")
say "release-check: first export $pa"
case "$pa" in "1080x1920 audio=1 "*) ;; *) fail "first export is not 1080x1920 with audio: $pa" ;; esac
before=$(dochash) || fail "could not read the document"
say "release-check: before restart: revision $(revision), document sha256 $before"

say "release-check: 4. stop the daemon, start it again, reopen the same project"
bun apps/cli/main.ts --data-dir "$data" --no-start stop >>"$log" 2>&1 || fail "stop failed"
[ ! -S "$data/daemon.sock" ] || sleep 1
"$fishcut" --data-dir "$data" health >>"$log" 2>&1 || fail "the daemon did not start again"
after=$(dochash) || fail "could not reopen the project after the restart"
say "release-check: after restart:  revision $(revision), document sha256 $after"
[ "$before" = "$after" ] || fail "the document hash changed across the restart ($before -> $after)"

say "release-check: 5. export again"
mp4b=$(export_mp4) || fail "second export failed"
pb=$(probe "$mp4b")
say "release-check: second export $pb"
da=${pa##*duration=}; db=${pb##*duration=}
awk -v a="$da" -v b="$db" 'BEGIN { d = a - b; if (d < 0) d = -d; exit !(d <= 0.05) }' ||
    fail "the second export has a different length ($da s vs $db s)"
case "$pb" in "1080x1920 audio=1 "*) ;; *) fail "second export is not 1080x1920 with audio: $pb" ;; esac

say "release-check: PASS 1080x1920 with audio, ${da}s, document sha256 ${after:0:12} unchanged by a daemon restart, re-export ${db}s ($(uname -m))"
