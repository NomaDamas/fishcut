use std::time::Instant;

use fishcut_render_engine::raster::{render, RasterOp, RasterPlan, Rect, SolidFill};

fn main() {
    let iterations = std::env::var("FISHCUT_RASTER_ITERATIONS")
        .ok()
        .and_then(|value| value.parse().ok())
        .unwrap_or(10);
    let plan = RasterPlan {
        width: 1920,
        height: 1080,
        background: [16, 18, 24, 255],
        ops: vec![
            RasterOp::SolidFill(SolidFill {
                rect: Rect {
                    x: 80.0,
                    y: 120.0,
                    width: 640.0,
                    height: 420.0,
                },
                matrix: [1.0, 0.0, 0.0, 1.0, 0.0, 0.0],
                color: [240, 80, 40, 220],
                opacity: 0.9,
            }),
            RasterOp::SolidFill(SolidFill {
                rect: Rect {
                    x: 540.0,
                    y: 360.0,
                    width: 880.0,
                    height: 520.0,
                },
                matrix: [0.94, 0.18, -0.18, 0.94, 0.0, 0.0],
                color: [32, 160, 240, 190],
                opacity: 0.75,
            }),
        ],
    };
    let started = Instant::now();
    let mut bytes = 0usize;
    for _ in 0..iterations {
        bytes += render(&plan)
            .expect("raster plan should be supported")
            .len();
    }
    let elapsed = started.elapsed();
    println!(
        "rust-raster solid iterations={iterations} bytes={bytes} elapsed_ms={:.3} per_frame_ms={:.3} fps={:.1}",
        elapsed.as_secs_f64() * 1000.0,
        elapsed.as_secs_f64() * 1000.0 / iterations as f64,
        iterations as f64 / elapsed.as_secs_f64().max(f64::MIN_POSITIVE),
    );
}
