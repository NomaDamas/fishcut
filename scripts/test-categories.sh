#!/usr/bin/env bash
# Run Fishcut tests by product area so local and cloud logs show what was checked.
set -uo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.." || exit 2

usage() {
    cat <<'USAGE'
Usage: bash scripts/test-categories.sh [--cloud|--portable] [--category NAME] [--list]

Categories: core, server, web, cli, desktop, auth-relay, proof-tools, e2e, native

--cloud and --portable skip e2e and native categories. Use --category to run one area.
USAGE
}

mode="local"
only=""
list_only=false
while (($# > 0)); do
    case "$1" in
        --cloud|--portable) mode="portable" ;;
        --category)
            shift
            if (($# == 0)); then
                printf 'missing value for --category\n' >&2
                exit 2
            fi
            only="$1"
            ;;
        --list) list_only=true ;;
        --help|-h) usage; exit 0 ;;
        *) printf 'unknown option: %s\n' "$1" >&2; usage >&2; exit 2 ;;
    esac
    shift
done

workers="${FISHCUT_TEST_WORKERS:-6}"
timeout="${FISHCUT_TEST_TIMEOUT_MS:-20000}"
category_names=(core server web cli desktop auth-relay proof-tools e2e native)

find_tests() {
    find "$1" -type f \( \
        -name '*.test.ts' -o -name '*.test.tsx' -o \
        -name '*.e2e.test.ts' -o -name '*.e2e.test.tsx' -o \
        -name '*.native.test.ts' -o -name '*.native.test.tsx' \
    \) -print | sort
}

find_unit_tests() {
    find_tests "$1" | awk '!/\.e2e\.test\.(ts|tsx)$/ && !/\.native\.test\.(ts|tsx)$/ { print }'
}

category_files() {
    case "$1" in
        core) find_unit_tests packages/core ;;
        server) find_unit_tests apps/server/test ;;
        web) find_unit_tests apps/web/test ;;
        cli) find_unit_tests apps/cli/test ;;
        desktop) find_unit_tests apps/desktop/test ;;
        auth-relay) find_unit_tests apps/auth-relay/test ;;
        proof-tools) find_unit_tests scripts/proof; find_unit_tests scripts/tools ;;
        e2e) find_tests packages apps scripts/proof scripts/tools | awk '/\.e2e\.test\.(ts|tsx)$/ { print }' ;;
        native) find_tests packages apps scripts/proof scripts/tools | awk '/\.native\.test\.(ts|tsx)$/ { print }' ;;
        *) return 1 ;;
    esac
}

selected=("${category_names[@]}")
if [[ -n "$only" ]]; then
    selected=("$only")
fi

printf 'Fishcut test categories\n'
printf 'mode=%s workers=%s timeout=%sms\n' "$mode" "$workers" "$timeout"
total_files=0
for category in "${selected[@]}"; do
    if [[ "$mode" == "portable" && ( "$category" == e2e || "$category" == native ) ]]; then
        printf '[%s] SKIP cloud/portable environment\n' "$category"
        continue
    fi
    files=()
    while IFS= read -r file; do
        files[${#files[@]}]="$file"
    done < <(category_files "$category")
    if ((${#files[@]} == 0)); then
        printf '[%s] SKIP no test files\n' "$category"
        continue
    fi
    total_files=$((total_files + ${#files[@]}))
    printf '[%s] %d test files\n' "$category" "${#files[@]}"
    if [[ "$list_only" == true ]]; then
        printf '  %s\n' "${files[@]}"
    fi
done

[[ "$list_only" == true ]] && exit 0

failed=0
ran=0
for category in "${selected[@]}"; do
    if [[ "$mode" == "portable" && ( "$category" == e2e || "$category" == native ) ]]; then
        continue
    fi
    files=()
    while IFS= read -r file; do
        files[${#files[@]}]="$file"
    done < <(category_files "$category")
    ((${#files[@]} > 0)) || continue
    ran=$((ran + 1))
    printf '\n[%d/%d] START %s (%d files)\n' "$ran" "${#selected[@]}" "$category" "${#files[@]}"
    start=$SECONDS
    if [[ "$category" == e2e || "$category" == native ]]; then
        bun test --isolate --parallel="${FISHCUT_E2E_WORKERS:-2}" --timeout=180000 "${files[@]}"
    else
        bun test --parallel="$workers" --timeout="$timeout" "${files[@]}"
    fi
    code=$?
    if ((code == 0)); then
        printf '[%d/%d] PASS %s (%ss)\n' "$ran" "${#selected[@]}" "$category" "$((SECONDS - start))"
    else
        printf '[%d/%d] FAIL %s (exit %d, %ss)\n' "$ran" "${#selected[@]}" "$category" "$code" "$((SECONDS - start))"
        failed=1
    fi
done

printf '\nCategory summary: %d files across %d categories\n' "$total_files" "$ran"
exit "$failed"
