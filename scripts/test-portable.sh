#!/usr/bin/env bash
# The tests that need no media tools and nothing only a Mac has: what the Ubuntu check of a pull request runs.
# Run from a fresh checkout with the root Bun workspace installed.
#   bash scripts/test-portable.sh             all of them
#   bash scripts/test-portable.sh --changed   only the test files changed since origin/main (scripts/premerge.sh)
set -euo pipefail
cd "$(dirname "$0")/.."

# Ubuntu has no pinned FFmpeg. Hide the one of a Mac too, so that a test that needs it fails there first (#2918).
export FISHCUT_FFMPEG_CACHE=/nonexistent

# New core and server tests run here by default. Existing files below exercise
# native tools; new native-only files use *.native.test.*. The macOS suite
# runs both groups.
native_tests=(
    # The job or its fixture generates, probes or renders real media.
    apps/server/test/audio-search.test.ts
    apps/server/test/capcut-draft-captions.test.ts
    apps/server/test/capcut-draft-job-results.test.ts
    apps/server/test/capcut-draft-one-rule.test.ts
    apps/server/test/capcut-draft-pool-unchanged.test.ts
    apps/server/test/codex-image.test.ts
    apps/server/test/default-sounds.test.ts
    apps/server/test/derived-media.test.ts
    apps/server/test/device-references.test.ts
    apps/server/test/discovery-thumbnails.test.ts
    apps/server/test/edit-routes.test.ts
    apps/server/test/export-alpha-stacked.test.ts
    apps/server/test/export-failure-cause.test.ts
    apps/server/test/export-large-range.test.ts
    apps/server/test/export-parts.test.ts
    apps/server/test/failure-causes.test.ts
    apps/server/test/generation.test.ts
    apps/server/test/giphy-production.test.ts
    apps/server/test/grok-image.test.ts
    apps/server/test/job-lifecycle.test.ts
    apps/server/test/media-io.test.ts
    apps/server/test/media-sound-route.test.ts
    apps/server/test/output-collisions.test.ts
    apps/server/test/paid-cost.test.ts
    apps/server/test/phone-pairing.test.ts
    apps/server/test/pi-production-cli.test.ts
    apps/server/test/prompt-files.test.ts
    apps/server/test/provider-discovery.test.ts
    apps/server/test/readings.test.ts
    apps/server/test/remote-access.test.ts
    apps/server/test/rotation.test.ts
    apps/server/test/segment-media-jobs.test.ts
    apps/server/test/speech-sample.test.ts
    apps/server/test/starter-sounds.test.ts
    apps/server/test/style-references.test.ts
    apps/server/test/template-source-references.test.ts
    apps/server/test/video-edit-work.test.ts
    apps/server/test/visual-search.test.ts
    apps/server/test/voice-presets.test.ts
    apps/server/test/waveform.test.ts
    packages/core/ffmpeg/audio.test.ts
    packages/core/providers/image/grok.test.ts
    packages/core/providers/speech/recorded-onsets.test.ts
    packages/core/providers/speech/speech.test.ts
    packages/core/providers/speech/supertonic.test.ts
    packages/core/providers/visual/composition.test.ts
    packages/core/providers/visual/manim.test.ts
    packages/core/test/compositor/mp4-edit-time.property.test.ts
    packages/core/test/compositor/range-reader.test.ts
    packages/core/test/compositor/webcodecs-source.test.ts
    # The FFmpeg build script calls macOS plutil and BSD stat.
    packages/core/ffmpeg/build-script.test.ts
    packages/core/ffmpeg/callers.test.ts
    # Publishing, and the posts a chat or a screen reads, go through the macOS Keychain.
    apps/server/test/pi-edition.test.ts
    apps/server/test/post-in-talk.test.ts
    apps/server/test/reference-shelf.test.ts
    apps/server/test/workspace.test.ts
    # The agent's shell commands run without a question only inside the macOS sandbox.
    apps/server/test/pi-autonomy-harness.test.ts
    apps/server/test/pi-local-full-mode.test.ts
    # The Mac file system reads another case or Unicode form of a name as the same file.
    apps/server/test/project-edition.test.ts
    # Asking for the administrator password runs osascript.
    apps/desktop/test/terminal-command.test.ts
)
ignore=(--path-ignore-patterns='**/*.e2e.test.*' --path-ignore-patterns='**/*.native.test.*')
for file in "${native_tests[@]}"; do
    if [[ ! -f "$file" ]]; then
        printf 'Stale test path in scripts/test-portable.sh: %s\n' "$file" >&2
        exit 1
    fi
    ignore+=(--path-ignore-patterns="**/$file")
done

tests=(packages apps/server apps/auth-relay apps/web/test apps/desktop/test
    apps/cli/test/{capcut-ac2,capcut-proof-vacuous,stage}.test.ts
    scripts/proof/tests/{check-deps,runner}.test.ts scripts/tools)
if [[ "${1:-}" == --changed ]]; then
    changed=()
    while IFS= read -r file; do
        if [[ "$file" == *.test.ts || "$file" == *.test.tsx ]]; then changed+=("$file"); fi
    done < <(git diff --name-only --diff-filter=d origin/main...HEAD -- "${tests[@]}")
    if [[ "${#changed[@]}" -eq 0 ]]; then
        echo "No portable test file changed."
        exit 0
    fi
    tests=("${changed[@]}")
    ignore+=(--pass-with-no-tests) # every one of them may be in the list above
fi

# Several files at a time, with the time limit of `bun run test`: the hosted check has 15 minutes for all its steps.
bun test --parallel="${FISHCUT_TEST_WORKERS:-4}" --timeout=20000 "${ignore[@]}" "${tests[@]}" || {
    echo "FAIL a test that needs FFmpeg, the keychain or anything else only a Mac has: name its file *.native.test.*, or add it to native_tests in scripts/test-portable.sh"
    exit 1
}
