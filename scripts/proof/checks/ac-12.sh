#!/usr/bin/env bash
# AC-12 (glossary): 0 hits of the rows of the `## 검사 규칙` table in docs/glossary.md (쓰지 않는 말, 대신 쓸 말,
# 범위, 예외) in docs, UI copy (apps/web), CLI help (apps/cli, ./fishcut) and code identifiers (apps/, packages/,
# scripts/, .agents/skills/), excluding quoted sources and the glossary itself; a hit
# on a line that also has the replacement is flagged `alias?` (no compatibility aliases).
# The checker is scripts/proof/lib/glossary-check.ts (runnable on its own); which files each 범위 covers is in
# scripts/proof/fixtures/glossary-rules.json. Hits go to stderr as `path:line: word`.
cd "$FISHCUT_PROOF_ROOT" || exit 2
bun scripts/proof/lib/glossary-check.ts --max 200
