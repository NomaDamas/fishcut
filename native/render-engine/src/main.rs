use std::io::{self, BufReader, BufWriter};
#[cfg(unix)]
use std::os::unix::net::{UnixListener, UnixStream};
#[cfg(unix)]
use std::path::Path;
#[cfg(unix)]
use std::sync::{Arc, Mutex};
#[cfg(unix)]
use std::thread;

use fishcut_render_engine::{
    read_message, write_message, FrameCache, RequestHeader, Reservation, ResponseHeader,
    PROTOCOL_VERSION,
};

const DEFAULT_CAPACITY_BYTES: usize = 256 * 1024 * 1024;

fn empty_payload() -> Vec<u8> {
    Vec::new()
}

fn response(
    request_id: u64,
    status: &str,
    cache_hit: bool,
    key: Option<&fishcut_render_engine::RenderKey>,
    cache: &FrameCache,
    error: Option<String>,
) -> ResponseHeader {
    ResponseHeader {
        version: PROTOCOL_VERSION,
        request_id,
        ok: error.is_none(),
        status: status.into(),
        cache_hit,
        document_revision: key.map(|value| value.document_revision.clone()),
        plan_hash: key.map(|value| value.plan_hash.clone()),
        renderer_version: key.map(|value| value.renderer_version.clone()),
        stats: cache.stats(),
        error,
        payload_path: None,
    }
}

fn handle(
    request: RequestHeader,
    payload: Vec<u8>,
    cache: &mut FrameCache,
) -> (ResponseHeader, Vec<u8>) {
    if request.version != PROTOCOL_VERSION {
        return (
            response(
                request.request_id,
                "protocol_error",
                false,
                None,
                cache,
                Some(format!("unsupported protocol version {}", request.version)),
            ),
            Vec::new(),
        );
    }
    let key = request.key;
    let raster_plan = request.raster_plan;
    let video_frame = request.video_frame;
    let raster_output_path = request.raster_output_path;
    match request.op.as_str() {
        "render_video" => {
            let Some(video_frame) = video_frame else {
                return (
                    response(
                        request.request_id,
                        "fallback",
                        false,
                        key.as_ref(),
                        cache,
                        Some("native video fallback: video frame request is missing".into()),
                    ),
                    empty_payload(),
                );
            };
            match fishcut_render_engine::raster::decode_video_frame(&video_frame) {
                Ok(bytes) => (
                    response(
                        request.request_id,
                        "rendered",
                        false,
                        key.as_ref(),
                        cache,
                        None,
                    ),
                    bytes,
                ),
                Err(error) => (
                    response(
                        request.request_id,
                        "fallback",
                        false,
                        key.as_ref(),
                        cache,
                        Some(error.to_string()),
                    ),
                    empty_payload(),
                ),
            }
        }
        "render_solid" => {
            let Some(plan) = raster_plan else {
                return (
                    response(
                        request.request_id,
                        "fallback",
                        false,
                        key.as_ref(),
                        cache,
                        Some("native raster fallback: raster plan is missing".into()),
                    ),
                    empty_payload(),
                );
            };
            match fishcut_render_engine::raster::render(&plan) {
                Ok(bytes) => (
                    response(
                        request.request_id,
                        "rendered",
                        false,
                        key.as_ref(),
                        cache,
                        None,
                    ),
                    bytes,
                ),
                Err(error) => (
                    response(
                        request.request_id,
                        "fallback",
                        false,
                        key.as_ref(),
                        cache,
                        Some(error.to_string()),
                    ),
                    empty_payload(),
                ),
            }
        }
        "reserve" => {
            let Some(key) = key else {
                return (
                    response(
                        request.request_id,
                        "invalid_key",
                        false,
                        None,
                        cache,
                        Some("reserve requires key".into()),
                    ),
                    Vec::new(),
                );
            };
            match cache.reserve(&key) {
                Ok(Reservation::Hit) => {
                    let bytes = cache.get(&key).unwrap_or_default();
                    (
                        response(request.request_id, "hit", true, Some(&key), cache, None),
                        bytes,
                    )
                }
                Ok(Reservation::Leader) => (
                    response(request.request_id, "leader", false, Some(&key), cache, None),
                    Vec::new(),
                ),
                Ok(Reservation::Follower) => (
                    response(
                        request.request_id,
                        "follower",
                        false,
                        Some(&key),
                        cache,
                        None,
                    ),
                    Vec::new(),
                ),
                Err(error) => (
                    response(
                        request.request_id,
                        "invalid_key",
                        false,
                        Some(&key),
                        cache,
                        Some(error.to_string()),
                    ),
                    Vec::new(),
                ),
            }
        }
        "render_solid_file" => {
            let Some(plan) = raster_plan else {
                return (
                    response(
                        request.request_id,
                        "fallback",
                        false,
                        key.as_ref(),
                        cache,
                        Some("native raster fallback: raster plan is missing".into()),
                    ),
                    empty_payload(),
                );
            };
            let Some(output_path) = raster_output_path else {
                return (
                    response(
                        request.request_id,
                        "fallback",
                        false,
                        key.as_ref(),
                        cache,
                        Some("native raster fallback: output path is missing".into()),
                    ),
                    empty_payload(),
                );
            };
            if !Path::new(&output_path).is_absolute() {
                return (
                    response(
                        request.request_id,
                        "fallback",
                        false,
                        key.as_ref(),
                        cache,
                        Some("native raster fallback: output path must be absolute".into()),
                    ),
                    empty_payload(),
                );
            }
            match fishcut_render_engine::raster::render(&plan) {
                Ok(bytes) => match std::fs::write(&output_path, bytes) {
                    Ok(()) => {
                        let mut header = response(
                            request.request_id,
                            "rendered",
                            false,
                            key.as_ref(),
                            cache,
                            None,
                        );
                        header.payload_path = Some(output_path);
                        (header, empty_payload())
                    }
                    Err(error) => (
                        response(
                            request.request_id,
                            "fallback",
                            false,
                            key.as_ref(),
                            cache,
                            Some(format!("native raster file handoff failed: {error}")),
                        ),
                        empty_payload(),
                    ),
                },
                Err(error) => (
                    response(
                        request.request_id,
                        "fallback",
                        false,
                        key.as_ref(),
                        cache,
                        Some(error.to_string()),
                    ),
                    empty_payload(),
                ),
            }
        }
        "publish" => {
            let Some(key) = key else {
                return (
                    response(
                        request.request_id,
                        "invalid_key",
                        false,
                        None,
                        cache,
                        Some("publish requires key".into()),
                    ),
                    Vec::new(),
                );
            };
            let response_key = key.clone();
            match cache.publish(key, payload) {
                Ok(()) => (
                    response(
                        request.request_id,
                        "published",
                        false,
                        Some(&response_key),
                        cache,
                        None,
                    ),
                    Vec::new(),
                ),
                Err(error) => (
                    response(
                        request.request_id,
                        "publish_failed",
                        false,
                        Some(&response_key),
                        cache,
                        Some(error.to_string()),
                    ),
                    Vec::new(),
                ),
            }
        }
        "cancel" => {
            if let Some(key) = key.as_ref() {
                cache.cancel(key);
            }
            (
                response(
                    request.request_id,
                    "cancelled",
                    false,
                    key.as_ref(),
                    cache,
                    None,
                ),
                Vec::new(),
            )
        }
        "stats" => (
            response(request.request_id, "stats", false, None, cache, None),
            Vec::new(),
        ),
        "clear" => {
            cache.clear();
            (
                response(request.request_id, "cleared", false, None, cache, None),
                Vec::new(),
            )
        }
        _ => (
            response(
                request.request_id,
                "unknown_operation",
                false,
                key.as_ref(),
                cache,
                Some(format!("unknown operation {}", request.op)),
            ),
            Vec::new(),
        ),
    }
}

fn main() -> io::Result<()> {
    let capacity = std::env::var("FISHCUT_RENDER_CACHE_BYTES")
        .ok()
        .and_then(|value| value.parse().ok())
        .unwrap_or(DEFAULT_CAPACITY_BYTES);
    let stdin = io::stdin();
    let stdout = io::stdout();
    #[cfg(unix)]
    if let Some(socket_path) = std::env::var_os("FISHCUT_RENDER_SOCKET") {
        return serve_socket(Path::new(&socket_path), capacity);
    }

    let mut input = BufReader::new(stdin.lock());
    let mut output = BufWriter::new(stdout.lock());
    let mut cache = FrameCache::new(capacity);
    while let Some((request, payload)) = read_message(&mut input)? {
        let (header, response_payload) = handle(request, payload, &mut cache);
        write_message(&mut output, &header, &response_payload)?;
    }
    Ok(())
}

#[cfg(unix)]
fn serve_socket(path: &Path, capacity: usize) -> io::Result<()> {
    if path.exists() {
        return Err(io::Error::new(
            io::ErrorKind::AlreadyExists,
            format!("render worker socket already exists: {}", path.display()),
        ));
    }
    let listener = UnixListener::bind(path)?;
    let cache = Arc::new(Mutex::new(FrameCache::new(capacity)));
    let result = (|| {
        for stream in listener.incoming() {
            let stream = stream?;
            let cache = Arc::clone(&cache);
            thread::spawn(move || {
                let _ = handle_socket_client(stream, cache);
            });
        }
        Ok(())
    })();
    let _ = std::fs::remove_file(path);
    result
}

#[cfg(unix)]
fn handle_socket_client(stream: UnixStream, cache: Arc<Mutex<FrameCache>>) -> io::Result<()> {
    let reader = stream.try_clone()?;
    let mut input = BufReader::new(reader);
    let mut output = BufWriter::new(stream);
    while let Some((request, payload)) = read_message(&mut input)? {
        let (header, response_payload) = {
            let mut cache = cache
                .lock()
                .map_err(|_| io::Error::other("render worker cache lock poisoned"))?;
            handle(request, payload, &mut cache)
        };
        write_message(&mut output, &header, &response_payload)?;
    }
    Ok(())
}
