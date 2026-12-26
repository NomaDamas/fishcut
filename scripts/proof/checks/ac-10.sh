#!/usr/bin/env bash
# AC-10: the canonical document, command and history modules pass their focused tests.
cd "$FISHCUT_PROOF_ROOT" || exit 2
bun test packages/core/document packages/core/commands packages/core/history
