use std::io::{Read, Write};
use std::process::{Command, Stdio};

use fishcut_render_engine::{raster, RenderKey, RequestHeader, ResponseHeader, PROTOCOL_VERSION};

fn key(revision: &str) -> RenderKey {
    RenderKey {
        document_revision: revision.into(),
        plan_hash: "plan-0".into(),
        frame: 0,
        source_fingerprint: "asset-sha".into(),
        font_fingerprint: "fonts".into(),
        lut_fingerprint: "luts".into(),
        clip_fingerprint: "clips".into(),
        effect_fingerprint: "effects".into(),
        keyframe_fingerprint: "keyframes".into(),
        global_settings_fingerprint: "globals".into(),
        coverage_fingerprint: "coverage".into(),
        renderer_version: "rust-cache-v1".into(),
        draw_width: 2,
        draw_height: 2,
        fps: "30/1".into(),
        color_mode: "rgba8".into(),
        alpha_mode: "opaque".into(),
        backend: "test".into(),
    }
}

fn send(
    stdin: &mut impl Write,
    stdout: &mut impl Read,
    request_id: u64,
    op: &str,
    key: Option<RenderKey>,
    payload: &[u8],
) -> (ResponseHeader, Vec<u8>) {
    send_with_plan(stdin, stdout, request_id, op, key, payload, None, None)
}

fn send_with_plan(
    stdin: &mut impl Write,
    stdout: &mut impl Read,
    request_id: u64,
    op: &str,
    key: Option<RenderKey>,
    payload: &[u8],
    raster_plan: Option<raster::RasterPlan>,
    raster_output_path: Option<String>,
) -> (ResponseHeader, Vec<u8>) {
    let header = serde_json::to_vec(&RequestHeader {
        version: PROTOCOL_VERSION,
        request_id,
        op: op.into(),
        key,
        raster_plan,
        video_frame: None,
        raster_output_path,
    })
    .unwrap();
    stdin
        .write_all(&(header.len() as u32).to_be_bytes())
        .unwrap();
    stdin
        .write_all(&(payload.len() as u64).to_be_bytes())
        .unwrap();
    stdin.write_all(&header).unwrap();
    stdin.write_all(payload).unwrap();
    stdin.flush().unwrap();

    let mut lengths = [0u8; 12];
    stdout.read_exact(&mut lengths).unwrap();
    let header_len = u32::from_be_bytes(lengths[0..4].try_into().unwrap()) as usize;
    let payload_len = u64::from_be_bytes(lengths[4..12].try_into().unwrap()) as usize;
    let mut response_header = vec![0u8; header_len];
    stdout.read_exact(&mut response_header).unwrap();
    let mut response_payload = vec![0u8; payload_len];
    stdout.read_exact(&mut response_payload).unwrap();
    (
        serde_json::from_slice(&response_header).unwrap(),
        response_payload,
    )
}

#[test]
fn persistent_worker_reuses_a_published_frame() {
    let worker = env!("CARGO_BIN_EXE_fishcut-render-worker");
    let mut child = Command::new(worker)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut stdin = child.stdin.take().unwrap();
    let mut stdout = child.stdout.take().unwrap();
    let frame = key("revision-1");

    let (leader, empty) = send(
        &mut stdin,
        &mut stdout,
        1,
        "reserve",
        Some(frame.clone()),
        &[],
    );
    assert!(leader.ok);
    assert_eq!(leader.status, "leader");
    assert!(empty.is_empty());

    let payload = [1, 2, 3, 4];
    let (published, empty) = send(
        &mut stdin,
        &mut stdout,
        2,
        "publish",
        Some(frame.clone()),
        &payload,
    );
    assert!(published.ok);
    assert_eq!(published.status, "published");
    assert!(empty.is_empty());

    let (hit, received) = send(&mut stdin, &mut stdout, 3, "reserve", Some(frame), &[]);
    assert!(hit.ok);
    assert!(hit.cache_hit);
    assert_eq!(hit.status, "hit");
    assert_eq!(received, payload);

    drop(stdin);
    assert!(child.wait().unwrap().success());
}

#[test]
fn persistent_worker_renders_a_supported_solid_plan() {
    let worker = env!("CARGO_BIN_EXE_fishcut-render-worker");
    let mut child = Command::new(worker)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut stdin = child.stdin.take().unwrap();
    let mut stdout = child.stdout.take().unwrap();
    let plan = raster::RasterPlan {
        width: 2,
        height: 1,
        background: [0, 0, 0, 255],
        ops: vec![raster::RasterOp::SolidFill(raster::SolidFill {
            rect: raster::Rect {
                x: 1.0,
                y: 0.0,
                width: 1.0,
                height: 1.0,
            },
            matrix: [1.0, 0.0, 0.0, 1.0, 0.0, 0.0],
            color: [255, 0, 0, 255],
            opacity: 1.0,
        })],
    };
    let (rendered, payload) = send_with_plan(
        &mut stdin,
        &mut stdout,
        1,
        "render_solid",
        None,
        &[],
        Some(plan),
        None,
    );
    assert!(rendered.ok);
    assert_eq!(rendered.status, "rendered");
    assert!(!rendered.cache_hit);
    assert_eq!(payload, vec![0, 0, 0, 255, 255, 0, 0, 255]);
    drop(stdin);
    assert!(child.wait().unwrap().success());
}

#[test]
fn persistent_worker_writes_a_solid_plan_to_an_absolute_file() {
    let path = std::env::temp_dir().join(format!(
        "fishcut-worker-file-{}-{}.rgba",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    let worker = env!("CARGO_BIN_EXE_fishcut-render-worker");
    let mut child = Command::new(worker)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut stdin = child.stdin.take().unwrap();
    let mut stdout = child.stdout.take().unwrap();
    let plan = raster::RasterPlan {
        width: 2,
        height: 1,
        background: [0, 0, 0, 255],
        ops: vec![raster::RasterOp::SolidFill(raster::SolidFill {
            rect: raster::Rect {
                x: 1.0,
                y: 0.0,
                width: 1.0,
                height: 1.0,
            },
            matrix: [1.0, 0.0, 0.0, 1.0, 0.0, 0.0],
            color: [255, 0, 0, 255],
            opacity: 1.0,
        })],
    };
    let (rendered, payload) = send_with_plan(
        &mut stdin,
        &mut stdout,
        1,
        "render_solid_file",
        None,
        &[],
        Some(plan),
        Some(path.to_string_lossy().into_owned()),
    );
    assert!(rendered.ok);
    assert_eq!(rendered.status, "rendered");
    assert_eq!(
        rendered.payload_path,
        Some(path.to_string_lossy().into_owned())
    );
    assert!(payload.is_empty());
    assert_eq!(
        std::fs::read(&path).unwrap(),
        vec![0, 0, 0, 255, 255, 0, 0, 255]
    );
    drop(stdin);
    assert!(child.wait().unwrap().success());
    let _ = std::fs::remove_file(path);
}

#[test]
fn persistent_worker_renders_a_png_image_plan() {
    let path = std::env::temp_dir().join(format!(
        "fishcut-worker-image-{}-{}.png",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    let image = image::RgbaImage::from_raw(2, 1, vec![255, 0, 0, 255, 0, 255, 0, 255]).unwrap();
    image.save(&path).unwrap();
    let worker = env!("CARGO_BIN_EXE_fishcut-render-worker");
    let mut child = Command::new(worker)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut stdin = child.stdin.take().unwrap();
    let mut stdout = child.stdout.take().unwrap();
    let plan = raster::RasterPlan {
        width: 2,
        height: 1,
        background: [0, 0, 0, 255],
        ops: vec![raster::RasterOp::Image(raster::ImageLayer {
            path: path.to_string_lossy().into_owned(),
            rect: raster::Rect {
                x: 0.0,
                y: 0.0,
                width: 2.0,
                height: 1.0,
            },
            matrix: [1.0, 0.0, 0.0, 1.0, 0.0, 0.0],
            opacity: 1.0,
        })],
    };
    let (rendered, payload) = send_with_plan(
        &mut stdin,
        &mut stdout,
        1,
        "render_solid",
        None,
        &[],
        Some(plan),
        None,
    );
    assert!(rendered.ok);
    assert_eq!(rendered.status, "rendered");
    assert_eq!(payload, vec![255, 0, 0, 255, 0, 255, 0, 255]);
    drop(stdin);
    assert!(child.wait().unwrap().success());
    let _ = std::fs::remove_file(path);
}

#[test]
fn persistent_worker_renders_a_video_plan() {
    let ffmpeg = std::env::var_os("FISHCUT_FFMPEG").unwrap_or_else(|| "ffmpeg".into());
    if Command::new(&ffmpeg).arg("-version").output().is_err() {
        return;
    }
    let path = std::env::temp_dir().join(format!(
        "fishcut-worker-video-{}-{}.mp4",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    let status = Command::new(&ffmpeg)
        .args([
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "lavfi",
            "-i",
            "color=c=red:s=2x2:d=0.2:r=1",
            "-frames:v",
            "1",
            "-pix_fmt",
            "yuv444p",
            "-y",
            path.to_str().unwrap(),
        ])
        .status()
        .unwrap();
    assert!(status.success());
    let worker = env!("CARGO_BIN_EXE_fishcut-render-worker");
    let mut child = Command::new(worker)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut stdin = child.stdin.take().unwrap();
    let mut stdout = child.stdout.take().unwrap();
    let plan = raster::RasterPlan {
        width: 2,
        height: 2,
        background: [0, 0, 0, 255],
        ops: vec![raster::RasterOp::Video(raster::VideoLayer {
            path: path.to_string_lossy().into_owned(),
            timestamp_us: 0,
            width: 2,
            height: 2,
            rect: raster::Rect {
                x: 0.0,
                y: 0.0,
                width: 2.0,
                height: 2.0,
            },
            matrix: [1.0, 0.0, 0.0, 1.0, 0.0, 0.0],
            opacity: 1.0,
        })],
    };
    let (rendered, payload) = send_with_plan(
        &mut stdin,
        &mut stdout,
        1,
        "render_solid",
        None,
        &[],
        Some(plan),
        None,
    );
    assert!(rendered.ok);
    assert_eq!(rendered.status, "rendered");
    assert!(payload
        .chunks_exact(4)
        .all(|pixel| pixel[0] > 200 && pixel[1] < 80));
    drop(stdin);
    assert!(child.wait().unwrap().success());
    let _ = std::fs::remove_file(path);
}
