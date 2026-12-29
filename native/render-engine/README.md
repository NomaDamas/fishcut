# Fishcut Rust render engine

This crate is the first Rust render-engine slice for issue #2558. It owns a
bounded frame cache and a persistent worker protocol. The existing Chromium
renderer remains the pixel-accurate fallback while the native rasterizer is
measured and added in later slices.

## Protocol

The worker reads and writes a length-prefixed stream. Each message is

1. a 4-byte big-endian JSON header length
2. an 8-byte big-endian raw payload length
3. a JSON header
4. a raw payload, normally RGBA8 pixels

Requests use `reserve`, `publish`, `cancel`, `stats`, and `clear`. A reserve
response is `leader` for the first request, `follower` for a duplicate in
flight request, or `hit` with the cached payload. The worker stays alive until
stdin closes, so a daemon can reuse it across preview and export requests.

Set `FISHCUT_RENDER_SOCKET=<path>` to serve the same protocol over a Unix
socket. The process owns one cache across multiple socket clients. Socket
clients can disconnect and reconnect without restarting the worker. Socket
paths must be short enough for macOS Unix socket limits and must not already
exist.

Every cache key contains the document revision, planner hash, frame index,
asset fingerprint, renderer version, draw size, pixel format, and alpha mode.
Changing the document revision clears older entries. This prevents a stale
frame from entering a newer document after an edit.

## Local checks

```sh
CARGO_TARGET_DIR="${TMPDIR:-/tmp}/fishcut-rust-render-target" cargo fmt --manifest-path native/render-engine/Cargo.toml -- --check
CARGO_TARGET_DIR="${TMPDIR:-/tmp}/fishcut-rust-render-target" cargo test --manifest-path native/render-engine/Cargo.toml
CARGO_TARGET_DIR="${TMPDIR:-/tmp}/fishcut-rust-render-target" cargo run --release --manifest-path native/render-engine/Cargo.toml --bin fishcut-render-cache-bench
```

The benchmark measures metadata cache lookup. It does not claim full-render
speedup. Cold rendering, warm frame delivery, seek, playback, and export need
separate measurements after the daemon integration and GPU backend land.
