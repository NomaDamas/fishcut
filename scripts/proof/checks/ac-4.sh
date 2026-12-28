#!/usr/bin/env bash
# AC-4: a clip moved in the web UI and then undone returns the document to its starting hash, and an AI edit made
# through the CLI (two batches, one --group) is undone by one click in the UI. Real headless Chromium against a
# daemon serving the freshly built web app; hashes are of the daemon's document (e2e/document-hash.ts).
# Details and per-step screenshots: scripts/proof/e2e/ac-4.ts, $FISHCUT_PROOF_WORK/out. The last stdout line is the
# summary; the two lines before it are `PASS|FAIL AC-4 drag-undo` and `PASS|FAIL AC-4 ai-undo`.
cd "$FISHCUT_PROOF_ROOT" || exit 2
FISHCUT_E2E_REQUIRE=1 bun scripts/proof/e2e/ac-4.ts --work "$FISHCUT_PROOF_WORK" --out "${FISHCUT_AC4_OUT:-$FISHCUT_PROOF_WORK/out}"
