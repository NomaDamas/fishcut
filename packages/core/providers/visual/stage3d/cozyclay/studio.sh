#!/usr/bin/env bash
# Start a CozyClay studio with its editor tab in headless Chrome, so `cclay live` commands have a scene to work on
# (packages/core/providers/visual/stage3d/README.md). The studio is installed once with pnpm into a cache folder, telemetry off.
# Usage: packages/core/providers/visual/stage3d/cozyclay/studio.sh start|stop|status
#   start prints the `export CCLAY=...` line that cc.py and capture.sh need.
#   One studio per Mac: the editor tab always joins the live hub on 127.0.0.1:5184 (CozyClay builds that address in),
#   so a hub someone else runs there is refused rather than shared; another session's scene is never driven.
#   STUDIO_PORT (5180) serves the editor, DEVTOOLS_PORT (9333) is the editor tab's Chrome, for screen recordings of
#   the studio. COZYCLAY_VERSION picks the release (default: the VERSION file next to this script, which the CozyClay
#   provider reads too), COZYCLAY_HOME the cache (~/.cache/shorts/cozyclay-<version>).
set -euo pipefail
version="${COZYCLAY_VERSION:-$(tr -d '[:space:]' <"$(dirname "$0")/VERSION")}"
home="${COZYCLAY_HOME:-${XDG_CACHE_HOME:-$HOME/.cache}/shorts/cozyclay-$version}"
studio_port="${STUDIO_PORT:-5180}"
live_port=5184
devtools_port="${DEVTOOLS_PORT:-9333}"
url="http://127.0.0.1:$studio_port/app/"
chrome="${CHROME:-/Applications/Google Chrome.app/Contents/MacOS/Google Chrome}"
cclay="$home/node_modules/.bin/cclay"
run="$home/run"

mine() { [ -f "$run/$1.pid" ] && kill -0 "$(cat "$run/$1.pid")" 2>/dev/null; }
taken() { lsof -nP -iTCP:"$1" -sTCP:LISTEN >/dev/null 2>&1; }
stop_one() {
    if mine "$1"; then kill "$(cat "$run/$1.pid")"; fi
    /bin/rm -f -- "$run/$1.pid"
}

case "${1:-}" in
start)
    mkdir -p "$run"
    if [ ! -x "$cclay" ]; then
        (cd "$home" && pnpm add "cozyclay@$version" >"$home/install.log" 2>&1) || true
        [ -x "$cclay" ] || { echo "pnpm add cozyclay@$version failed ($home/install.log)" >&2; exit 1; }
    fi
    if ! mine studio; then
        for p in "$studio_port" "$live_port"; do
            taken "$p" && { echo "port $p is in use: another CozyClay studio or program (lsof -nP -iTCP:$p -sTCP:LISTEN)" >&2; exit 1; }
        done
        COZYCLAY_TELEMETRY=0 nohup "$home/node_modules/.bin/cozyclay" --port "$studio_port" \
            --no-star --no-open --no-update-check >"$run/studio.log" 2>&1 &
        echo $! >"$run/studio.pid"
        for _ in $(seq 60); do curl -fs -o /dev/null "$url" && break; sleep 0.5; done
        curl -fs -o /dev/null "$url" || { echo "studio did not come up ($run/studio.log)" >&2; exit 1; }
    fi
    if ! mine chrome; then
        taken "$devtools_port" && { echo "port $devtools_port is in use; pick DEVTOOLS_PORT" >&2; exit 1; }
        [ -x "$chrome" ] || { echo "Chrome not found at $chrome (set CHROME)" >&2; exit 1; }
        nohup "$chrome" --headless=new --remote-debugging-port="$devtools_port" --user-data-dir="$run/chrome" \
            --window-size=1280,900 --no-first-run --no-default-browser-check "$url" >"$run/chrome.log" 2>&1 &
        echo $! >"$run/chrome.pid"
    fi
    for _ in $(seq 60); do
        if "$cclay" live status --wait >/dev/null 2>&1; then
            echo "export CCLAY=$cclay"
            exit 0
        fi
        sleep 1
    done
    echo "CozyClay live hub did not become ready ($run/studio.log)" >&2
    exit 1
    ;;
stop)
    stop_one chrome
    stop_one studio
    ;;
status)
    if mine studio; then "$cclay" live status; else echo "no studio started by this script"; fi
    ;;
*)
    sed -n '2,10p' "$0" >&2; exit 2 ;;
esac
