#!/usr/bin/env bash
# Build and run the Rust cache pilot without touching the user's data folder.
set -Eeuo pipefail

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../../../.." && pwd)
cd "$ROOT"

# Fishcut's repository checks inspect the whole checkout, so keep Cargo's
# generated target outside the worktree. Callers can override this location.
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-${TMPDIR:-/tmp}/fishcut-rust-render-target}"

cargo fmt --manifest-path native/render-engine/Cargo.toml -- --check
cargo test --manifest-path native/render-engine/Cargo.toml
cargo run --release --manifest-path native/render-engine/Cargo.toml --bin fishcut-render-cache-bench
