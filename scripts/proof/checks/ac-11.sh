#!/usr/bin/env bash
# AC-11 (one editor): the tree has one editor and `./fishcut` drives the current CLI.
#   1. no `editor/` directory
#   2. no reference to the reference editors in the Markdown files of scripts/proof/fixtures/reference-editor-refs.json
#      (lib/one-editor-check.ts refs)
#   3. `./fishcut <command> --help` = `bun apps/cli/main.ts <command> --help` (lib/one-editor-check.ts help)
#   4. the AC-3 flow through `./fishcut`: fixtures/dev-demo/build.sh with DEV_DEMO_CLI=./fishcut and the fake
#      speech provider, against a daemon that `./fishcut` starts on a data folder of its own (so the fake provider
#      module is loaded; the runner's daemon is not used). It must end with `style check` passing.
# All four run; the summary names how many failed and the first reason.
# For the tests: FISHCUT_AC11_FISHCUT names another executable in place of ./fishcut (parts 3 and 4), and
# FISHCUT_AC11_PARTS picks parts ("dir refs help flow" is the default and the Proof); a partial run says so in its summary.
# proof: heavy
cd "$FISHCUT_PROOF_ROOT" || exit 2
work=${FISHCUT_PROOF_WORK:?}
fishcut=$FISHCUT_PROOF_ROOT/fishcut
parts=" dir refs help flow "
if [ "${FISHCUT_PROOF_FINAL:-0}" != 1 ]; then
    fishcut=${FISHCUT_AC11_FISHCUT:-$fishcut}
    parts=" ${FISHCUT_AC11_PARTS:-dir refs help flow} "
    for part in $parts; do
        case "$part" in dir|refs|help|flow) ;; *) echo "unknown AC-11 part: $part"; exit 2 ;; esac
    done
fi
partial=""
[ "$parts" = " dir refs help flow " ] || partial=" (partial run:${parts% })"
problems=()
ran=0
note() { echo "ac-11: $*" >&2; }
want() { case "$parts" in *" $1 "*) ran=$((ran + 1)); return 0 ;; *) return 1 ;; esac; }

# 1. no editor/ directory
if want dir; then
    if [ -d editor ]; then
        problems+=("the reference editor folder editor/ still exists ($(git ls-files editor | wc -l | tr -d ' ') tracked files)")
    fi
    note "editor/: $([ -d editor ] && echo present || echo absent)"
fi

# 2. references
if want refs; then
    refs=$(bun scripts/proof/lib/one-editor-check.ts refs --max 40 2>"$work/refs.log")
    code=$?
    note "references: $refs (list: $work/refs.log)"
    head -n 40 "$work/refs.log" >&2
    [ "$code" -eq 0 ] || problems+=("$refs")
fi

# 3. help texts
if want help; then
    helps=$(bun scripts/proof/lib/one-editor-check.ts help --fishcut "$fishcut" 2>"$work/help.log")
    code=$?
    note "help: $helps"
    cat "$work/help.log" >&2
    [ "$code" -eq 0 ] || problems+=("$helps")
fi

# 4. the AC-3 flow (fake speech) through ./fishcut, on a daemon ./fishcut starts for this check
if want flow; then
    data="$FISHCUT_PROOF_TMP/ac11"
    mkdir -p "$data/projects"
    stop_daemon() {
        bun apps/cli/main.ts --data-dir "$data" --no-start stop >/dev/null 2>&1 || true
        if [ -f "$data/daemon.json" ]; then
            pid=$(jq -r '.pid // empty' "$data/daemon.json" 2>/dev/null)
            [ -n "$pid" ] && kill "$pid" 2>/dev/null || true
        fi
    }
    trap stop_daemon EXIT
    export FISHCUT_PROVIDER_MODULES="$FISHCUT_PROOF_ROOT/packages/core/providers/test/fake-speech.ts"
    export FISHCUT_PROJECTS_DIR="$data/projects"
    export FISHCUT_OUTPUT_DIR="$data/results"
    if "$fishcut" --data-dir "$data" health >"$work/flow.log" 2>&1; then
        if FISHCUT_SOCKET="$data/daemon.sock" FISHCUT_DATA_DIR="$data" DEV_DEMO_TTS=fake DEV_DEMO_CLI="$fishcut" \
            bash scripts/proof/fixtures/dev-demo/build.sh "$work/dev-demo" >>"$work/flow.log" 2>&1; then
            note "the AC-3 flow through ./fishcut passed style check"
        else
            tail -n 15 "$work/flow.log" >&2
            problems+=("the AC-3 flow (fake speech) through ./fishcut failed: $(grep -v '^[[:space:]]*$' "$work/flow.log" | tail -n 1 | cut -c1-120)")
        fi
    else
        tail -n 5 "$work/flow.log" >&2
        problems+=("./fishcut --data-dir <dir> health did not start the current daemon: $(grep -v '^[[:space:]]*$' "$work/flow.log" | tail -n 1 | cut -c1-120)")
    fi
fi

if [ "$ran" -eq 0 ]; then echo "AC-11 selected no checks"; exit 2; fi
if [ "${#problems[@]}" -eq 0 ]; then
    if [ -n "$partial" ]; then echo "one editor: passed $ran/$ran selected checks$partial"; exit 0; fi
    echo "one editor: no editor/, 0 references to the reference editors, ./fishcut help = current CLI help, AC-3 flow (fake speech) through ./fishcut passed style check"
    exit 0
fi
for p in "${problems[@]}"; do note "problem: $p"; done
echo "${#problems[@]}/$ran parts fail$partial; first: ${problems[0]}"
exit 1
