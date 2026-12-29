#![cfg(unix)]

use std::io::{Read, Write};
use std::os::unix::net::UnixStream;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::thread;
use std::time::Duration;

use fishcut_render_engine::{RenderKey, RequestHeader, ResponseHeader, PROTOCOL_VERSION};

fn key(revision: &str) -> RenderKey {
    RenderKey {
        document_revision: revision.into(),
        plan_hash: "socket-plan".into(),
        frame: 1,
        source_fingerprint: "socket-source".into(),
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

fn exchange(
    stream: &mut UnixStream,
    request_id: u64,
    op: &str,
    key: RenderKey,
    payload: &[u8],
) -> (ResponseHeader, Vec<u8>) {
    let header = serde_json::to_vec(&RequestHeader {
        version: PROTOCOL_VERSION,
        request_id,
        op: op.into(),
        key: Some(key),
        raster_plan: None,
        video_frame: None,
        raster_output_path: None,
    })
    .unwrap();
    stream
        .write_all(&(header.len() as u32).to_be_bytes())
        .unwrap();
    stream
        .write_all(&(payload.len() as u64).to_be_bytes())
        .unwrap();
    stream.write_all(&header).unwrap();
    stream.write_all(payload).unwrap();
    stream.flush().unwrap();
    let mut lengths = [0u8; 12];
    stream.read_exact(&mut lengths).unwrap();
    let header_len = u32::from_be_bytes(lengths[0..4].try_into().unwrap()) as usize;
    let payload_len = u64::from_be_bytes(lengths[4..12].try_into().unwrap()) as usize;
    let mut response_header = vec![0u8; header_len];
    stream.read_exact(&mut response_header).unwrap();
    let mut response_payload = vec![0u8; payload_len];
    stream.read_exact(&mut response_payload).unwrap();
    (
        serde_json::from_slice(&response_header).unwrap(),
        response_payload,
    )
}

fn connect(path: &PathBuf) -> UnixStream {
    for _ in 0..100 {
        if let Ok(stream) = UnixStream::connect(path) {
            return stream;
        }
        thread::sleep(Duration::from_millis(10));
    }
    panic!(
        "render worker socket did not become ready: {}",
        path.display()
    );
}

#[test]
fn typescript_key_fields_deserialize_without_identity_loss() {
    let key: RenderKey = serde_json::from_value(serde_json::json!({
        "document_revision": "ts-revision",
        "plan_hash": "ts-plan",
        "frame": 4,
        "source_fingerprint": "ts-source",
        "draw_width": 1920,
        "draw_height": 1080,
        "fps": "30/1",
        "color_mode": "bt709-rgba8",
        "alpha_mode": "opaque",
        "renderer_version": "rust-v1",
        "backend": "metal"
    }))
    .unwrap();
    key.validate().unwrap();
    assert_eq!(key.source_fingerprint, "ts-source");
    assert_eq!(key.draw_width, 1920);
    assert_eq!(key.draw_height, 1080);
    assert_eq!(key.fps, "30/1");
    assert_eq!(key.color_mode, "bt709-rgba8");
    assert_eq!(key.alpha_mode, "opaque");
    assert_eq!(key.backend, "metal");
}

#[test]
fn legacy_key_aliases_are_normalized() {
    let key: RenderKey = serde_json::from_value(serde_json::json!({
        "document_revision": "legacy-revision",
        "plan_hash": "legacy-plan",
        "frame": 1,
        "asset_fingerprint": "legacy-source",
        "width": 2,
        "height": 2,
        "pixel_format": "rgba8",
        "alpha": true
    }))
    .unwrap();
    assert_eq!(key.source_fingerprint, "legacy-source");
    assert_eq!(key.draw_width, 2);
    assert_eq!(key.draw_height, 2);
    assert_eq!(key.alpha_mode, "alpha");
    assert_eq!(key.backend, "legacy");
}

#[test]
fn one_socket_worker_reuses_cache_across_clients() {
    let temp_root = if std::path::Path::new("/private/tmp").exists() {
        std::path::PathBuf::from("/private/tmp")
    } else {
        std::env::temp_dir()
    };
    let socket = temp_root.join(format!(
        "fishcut-render-socket-test-{}-{}.sock",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    let worker = env!("CARGO_BIN_EXE_fishcut-render-worker");
    let mut child = Command::new(worker)
        .env("FISHCUT_RENDER_SOCKET", &socket)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();

    let frame = key("socket-revision");
    let mut first = connect(&socket);
    let (leader, _) = exchange(&mut first, 1, "reserve", frame.clone(), &[]);
    assert_eq!(leader.status, "leader");
    let payload = [8, 7, 6, 5];
    let (published, _) = exchange(&mut first, 2, "publish", frame.clone(), &payload);
    assert_eq!(published.status, "published");
    drop(first);

    let mut second = connect(&socket);
    let (hit, received) = exchange(&mut second, 3, "reserve", frame, &[]);
    assert!(hit.cache_hit);
    assert_eq!(hit.status, "hit");
    assert_eq!(received, payload);
    drop(second);

    child.kill().unwrap();
    let _ = child.wait();
    let _ = std::fs::remove_file(socket);
}
