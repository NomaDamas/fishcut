#!/usr/bin/env bash
# AC-6: the command and daemon boundary can create, edit, undo and reopen a project.
cd "$FISHCUT_PROOF_ROOT" || exit 2
bun test apps/cli/test/cli-daemon.e2e.test.ts
