use std::time::{Duration, Instant};

use fishcut_render_engine::{FrameCache, RenderKey, Reservation};

fn key(frame: u32) -> RenderKey {
    RenderKey {
        document_revision: "bench-document-revision".into(),
        plan_hash: format!("plan-{frame}"),
        frame,
        source_fingerprint: "asset-fingerprint".into(),
        font_fingerprint: "fonts".into(),
        lut_fingerprint: "luts".into(),
        clip_fingerprint: "clips".into(),
        effect_fingerprint: "effects".into(),
        keyframe_fingerprint: "keyframes".into(),
        global_settings_fingerprint: "globals".into(),
        coverage_fingerprint: "coverage".into(),
        renderer_version: "rust-cache-v1".into(),
        draw_width: 1920,
        draw_height: 1080,
        fps: "30/1".into(),
        color_mode: "rgba8".into(),
        alpha_mode: "opaque".into(),
        backend: "test".into(),
    }
}

fn main() {
    let iterations = std::env::var("FISHCUT_RENDER_CACHE_ITERATIONS")
        .ok()
        .and_then(|value| value.parse().ok())
        .unwrap_or(100_000);
    let mut cache = FrameCache::new(64 * 1024 * 1024);
    let frame = key(0);
    let payload = vec![127u8; 1920 * 1080 * 4];
    assert_eq!(cache.reserve(&frame).unwrap(), Reservation::Leader);
    cache.publish(frame.clone(), payload).unwrap();

    let started = Instant::now();
    let mut hits = 0u64;
    for _ in 0..iterations {
        if cache.contains(&frame) {
            hits += 1;
        }
    }
    let elapsed = started.elapsed();
    let per_lookup = elapsed.as_secs_f64() / iterations as f64;
    let speedup_vs_1ms = 0.001 / per_lookup.max(f64::MIN_POSITIVE);
    println!(
        "rust-cache metadata_hit iterations={iterations} hits={hits} elapsed_ms={:.3} p50_us={:.3} speedup_vs_1ms={:.1}x stats={}",
        elapsed.as_secs_f64() * 1000.0,
        per_lookup * 1_000_000.0,
        speedup_vs_1ms,
        serde_json::to_string(&cache.stats()).unwrap(),
    );
    assert!(elapsed < Duration::from_secs(10));
}
