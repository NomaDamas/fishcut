#!/usr/bin/env bash
# Benchmarks have their own lockfiles so native build tools stay out of the root workspace.
set -eu
cd "$(dirname "$0")"
for manifest in */package.json; do
    [ -f "$manifest" ] || continue
    bun install --frozen-lockfile --cwd "${manifest%/*}"
done
