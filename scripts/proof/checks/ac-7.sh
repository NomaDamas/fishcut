#!/usr/bin/env bash
# AC-7 (automated part): a person's path with only the UI, from a new letterbox project to an exported mp4
# (scripts/proof/e2e/ui-short.ts: script, title + card, screen pictures, narration with real speech, align,
# subtitles, music, style check, preview play, export; a screenshot per step), then the Electron app launch smoke
# (apps/desktop/test/desktop.e2e.test.ts: the desktop window opens the editor on the daemon).
# The filled review checklist and the user's hands-on confirmation stay with the person (goal row F14); the
# summary line says so. FISHCUT_AC7_TTS=fake uses the test speech providers instead of the local models.
# proof: heavy
cd "$FISHCUT_PROOF_ROOT" || exit 2
out=${FISHCUT_AC7_OUT:-$FISHCUT_PROOF_WORK/out}
if ! bun scripts/proof/e2e/ui-short.ts --tts "${FISHCUT_AC7_TTS:-real}" --work "$FISHCUT_PROOF_WORK" --out "$out" >"$FISHCUT_PROOF_WORK/ui.log" 2>&1; then
    tail -n 12 "$FISHCUT_PROOF_WORK/ui.log" >&2
    echo "UI-only short failed: $(grep -v '^[[:space:]]*$' "$FISHCUT_PROOF_WORK/ui.log" | tail -n 1)"
    exit 1
fi
summary=$(grep -v '^[[:space:]]*$' "$FISHCUT_PROOF_WORK/ui.log" | tail -n 1)
if ! FISHCUT_E2E_REQUIRE=1 bun test apps/desktop/test/desktop.e2e.test.ts >"$FISHCUT_PROOF_WORK/desktop.log" 2>&1; then
    tail -n 12 "$FISHCUT_PROOF_WORK/desktop.log" >&2
    echo "the Electron launch smoke failed (see $FISHCUT_PROOF_WORK/desktop.log)"
    exit 1
fi
echo "$summary; Electron window opens the editor; user hands-on confirmation pending (F14)"
