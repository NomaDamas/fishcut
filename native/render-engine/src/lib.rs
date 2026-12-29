//! Correctness-first cache kernel for the persistent Fishcut render worker.
//!
//! Rasterization stays behind the existing Chromium fallback until the cache
//! protocol proves that revisions, plan hashes, and pixel payloads cannot mix.

use std::collections::{HashMap, HashSet, VecDeque};
use std::io::{self, Read, Write};

use serde::{Deserialize, Deserializer, Serialize};

pub mod raster;

pub const PROTOCOL_VERSION: u16 = 1;
pub const MAX_HEADER_BYTES: usize = 1 << 20;
pub const MAX_PAYLOAD_BYTES: usize = 256 << 20;

/// Identity of a rendered frame. Every field that can change pixel meaning is
/// part of the key so a warm frame cannot leak across document revisions.
#[derive(Clone, Debug, Eq, Hash, PartialEq, Serialize)]
pub struct RenderKey {
    pub document_revision: String,
    pub plan_hash: String,
    pub frame: u32,
    pub source_fingerprint: String,
    pub font_fingerprint: String,
    pub lut_fingerprint: String,
    pub clip_fingerprint: String,
    pub effect_fingerprint: String,
    pub keyframe_fingerprint: String,
    pub global_settings_fingerprint: String,
    pub coverage_fingerprint: String,
    pub renderer_version: String,
    pub draw_width: u32,
    pub draw_height: u32,
    pub fps: String,
    pub color_mode: String,
    pub alpha_mode: String,
    pub backend: String,
}

impl<'de> Deserialize<'de> for RenderKey {
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: Deserializer<'de>,
    {
        let value = serde_json::Value::deserialize(deserializer)?;
        let object = value
            .as_object()
            .ok_or_else(|| serde::de::Error::custom("render key must be an object"))?;
        fn string(
            object: &serde_json::Map<String, serde_json::Value>,
            canonical: &str,
            legacy: Option<&str>,
            default: Option<&str>,
        ) -> Option<String> {
            object
                .get(canonical)
                .or_else(|| legacy.and_then(|name| object.get(name)))
                .and_then(serde_json::Value::as_str)
                .map(str::to_owned)
                .or_else(|| default.map(str::to_owned))
        }
        fn number(
            object: &serde_json::Map<String, serde_json::Value>,
            canonical: &str,
            legacy: &str,
        ) -> Option<u32> {
            object
                .get(canonical)
                .or_else(|| object.get(legacy))
                .and_then(serde_json::Value::as_u64)
                .and_then(|value| u32::try_from(value).ok())
        }
        let alpha_mode = string(object, "alpha_mode", None, None).or_else(|| {
            object
                .get("alpha")
                .and_then(serde_json::Value::as_bool)
                .map(|alpha| if alpha { "alpha" } else { "opaque" }.into())
        });
        Ok(Self {
            document_revision: string(object, "document_revision", None, None)
                .ok_or_else(|| serde::de::Error::missing_field("document_revision"))?,
            plan_hash: string(object, "plan_hash", None, None)
                .ok_or_else(|| serde::de::Error::missing_field("plan_hash"))?,
            frame: number(object, "frame", "frame")
                .ok_or_else(|| serde::de::Error::missing_field("frame"))?,
            source_fingerprint: string(
                object,
                "source_fingerprint",
                Some("asset_fingerprint"),
                None,
            )
            .ok_or_else(|| serde::de::Error::missing_field("source_fingerprint"))?,
            font_fingerprint: string(object, "font_fingerprint", None, Some("none"))
                .ok_or_else(|| serde::de::Error::missing_field("font_fingerprint"))?,
            lut_fingerprint: string(object, "lut_fingerprint", None, Some("none"))
                .ok_or_else(|| serde::de::Error::missing_field("lut_fingerprint"))?,
            clip_fingerprint: string(object, "clip_fingerprint", None, Some("none"))
                .ok_or_else(|| serde::de::Error::missing_field("clip_fingerprint"))?,
            effect_fingerprint: string(object, "effect_fingerprint", None, Some("none"))
                .ok_or_else(|| serde::de::Error::missing_field("effect_fingerprint"))?,
            keyframe_fingerprint: string(object, "keyframe_fingerprint", None, Some("none"))
                .ok_or_else(|| serde::de::Error::missing_field("keyframe_fingerprint"))?,
            global_settings_fingerprint: string(
                object,
                "global_settings_fingerprint",
                None,
                Some("none"),
            )
            .ok_or_else(|| serde::de::Error::missing_field("global_settings_fingerprint"))?,
            coverage_fingerprint: string(object, "coverage_fingerprint", None, Some("none"))
                .ok_or_else(|| serde::de::Error::missing_field("coverage_fingerprint"))?,
            renderer_version: string(object, "renderer_version", None, Some("legacy"))
                .ok_or_else(|| serde::de::Error::missing_field("renderer_version"))?,
            draw_width: number(object, "draw_width", "width")
                .ok_or_else(|| serde::de::Error::missing_field("draw_width"))?,
            draw_height: number(object, "draw_height", "height")
                .ok_or_else(|| serde::de::Error::missing_field("draw_height"))?,
            fps: string(object, "fps", None, Some("unknown"))
                .ok_or_else(|| serde::de::Error::missing_field("fps"))?,
            color_mode: string(object, "color_mode", Some("pixel_format"), Some("rgba8"))
                .ok_or_else(|| serde::de::Error::missing_field("color_mode"))?,
            alpha_mode: alpha_mode.unwrap_or_else(|| "opaque".into()),
            backend: string(object, "backend", None, Some("legacy"))
                .ok_or_else(|| serde::de::Error::missing_field("backend"))?,
        })
    }
}

impl RenderKey {
    pub fn validate(&self) -> Result<(), CacheError> {
        for (name, value) in [
            ("document_revision", &self.document_revision),
            ("plan_hash", &self.plan_hash),
            ("source_fingerprint", &self.source_fingerprint),
            ("font_fingerprint", &self.font_fingerprint),
            ("lut_fingerprint", &self.lut_fingerprint),
            ("clip_fingerprint", &self.clip_fingerprint),
            ("effect_fingerprint", &self.effect_fingerprint),
            ("keyframe_fingerprint", &self.keyframe_fingerprint),
            (
                "global_settings_fingerprint",
                &self.global_settings_fingerprint,
            ),
            ("coverage_fingerprint", &self.coverage_fingerprint),
            ("renderer_version", &self.renderer_version),
            ("fps", &self.fps),
            ("color_mode", &self.color_mode),
            ("alpha_mode", &self.alpha_mode),
            ("backend", &self.backend),
        ] {
            if value.trim().is_empty() {
                return Err(CacheError::InvalidKey(format!("{name} is empty")));
            }
        }
        if self.draw_width == 0 || self.draw_height == 0 {
            return Err(CacheError::InvalidKey(
                "width and height must be positive".into(),
            ));
        }
        Ok(())
    }
}

#[derive(Debug, Eq, PartialEq)]
pub enum CacheError {
    InvalidKey(String),
    Oversized { bytes: usize, capacity: usize },
    FrameTooLarge(usize),
    Protocol(String),
}

impl std::fmt::Display for CacheError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::InvalidKey(message) => write!(f, "invalid render key: {message}"),
            Self::Oversized { bytes, capacity } => {
                write!(
                    f,
                    "frame is {bytes} bytes, cache capacity is {capacity} bytes"
                )
            }
            Self::FrameTooLarge(bytes) => write!(f, "frame payload is too large: {bytes} bytes"),
            Self::Protocol(message) => write!(f, "protocol error: {message}"),
        }
    }
}

impl std::error::Error for CacheError {}

#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
pub struct CacheStats {
    pub hits: u64,
    pub misses: u64,
    pub puts: u64,
    pub evictions: u64,
    pub bytes: usize,
    pub entries: usize,
    pub in_flight: usize,
}

struct CacheEntry {
    bytes: Vec<u8>,
}

#[derive(Debug, Eq, PartialEq)]
pub enum Reservation {
    Hit,
    Leader,
    Follower,
}

/// Bounded LRU cache with explicit revision advancement and single-flight
/// reservations. It is independent of the renderer backend.
pub struct FrameCache {
    capacity_bytes: usize,
    bytes: usize,
    current_revision: Option<String>,
    entries: HashMap<RenderKey, CacheEntry>,
    lru: VecDeque<RenderKey>,
    in_flight: HashSet<RenderKey>,
    stats: CacheStats,
}

impl FrameCache {
    pub fn new(capacity_bytes: usize) -> Self {
        Self {
            capacity_bytes,
            bytes: 0,
            current_revision: None,
            entries: HashMap::new(),
            lru: VecDeque::new(),
            in_flight: HashSet::new(),
            stats: CacheStats::default(),
        }
    }

    pub fn reserve(&mut self, key: &RenderKey) -> Result<Reservation, CacheError> {
        key.validate()?;
        self.use_revision(&key.document_revision);
        if self.entries.contains_key(key) {
            self.touch(key);
            self.stats.hits += 1;
            return Ok(Reservation::Hit);
        }
        self.stats.misses += 1;
        if self.in_flight.contains(key) {
            return Ok(Reservation::Follower);
        }
        self.in_flight.insert(key.clone());
        Ok(Reservation::Leader)
    }

    pub fn get(&mut self, key: &RenderKey) -> Option<Vec<u8>> {
        if !self.entries.contains_key(key) {
            return None;
        }
        self.touch(key);
        self.entries.get(key).map(|entry| entry.bytes.clone())
    }

    pub fn contains(&mut self, key: &RenderKey) -> bool {
        if !self.entries.contains_key(key) {
            return false;
        }
        self.touch(key);
        self.stats.hits += 1;
        true
    }

    pub fn publish(&mut self, key: RenderKey, bytes: Vec<u8>) -> Result<(), CacheError> {
        key.validate()?;
        if bytes.len() > MAX_PAYLOAD_BYTES {
            self.in_flight.remove(&key);
            return Err(CacheError::FrameTooLarge(bytes.len()));
        }
        if bytes.len() > self.capacity_bytes {
            self.in_flight.remove(&key);
            return Err(CacheError::Oversized {
                bytes: bytes.len(),
                capacity: self.capacity_bytes,
            });
        }
        self.use_revision(&key.document_revision);
        if let Some(previous) = self.entries.remove(&key) {
            self.bytes -= previous.bytes.len();
            self.remove_from_lru(&key);
        }
        while self.bytes + bytes.len() > self.capacity_bytes {
            let Some(oldest) = self.lru.pop_front() else {
                break;
            };
            if let Some(entry) = self.entries.remove(&oldest) {
                self.bytes -= entry.bytes.len();
                self.stats.evictions += 1;
            }
        }
        self.bytes += bytes.len();
        self.entries.insert(key.clone(), CacheEntry { bytes });
        self.lru.push_back(key.clone());
        self.in_flight.remove(&key);
        self.stats.puts += 1;
        Ok(())
    }

    pub fn cancel(&mut self, key: &RenderKey) {
        self.in_flight.remove(key);
    }

    pub fn clear(&mut self) {
        self.entries.clear();
        self.lru.clear();
        self.in_flight.clear();
        self.bytes = 0;
        self.current_revision = None;
    }

    pub fn stats(&self) -> CacheStats {
        CacheStats {
            bytes: self.bytes,
            entries: self.entries.len(),
            in_flight: self.in_flight.len(),
            ..self.stats
        }
    }

    fn use_revision(&mut self, revision: &str) {
        if self.current_revision.as_deref() == Some(revision) {
            return;
        }
        self.current_revision = Some(revision.to_owned());
        self.entries.clear();
        self.lru.clear();
        self.in_flight.clear();
        self.bytes = 0;
    }

    fn touch(&mut self, key: &RenderKey) {
        self.remove_from_lru(key);
        self.lru.push_back(key.clone());
    }

    fn remove_from_lru(&mut self, key: &RenderKey) {
        if let Some(index) = self.lru.iter().position(|candidate| candidate == key) {
            self.lru.remove(index);
        }
    }
}

#[derive(Debug, Deserialize, Serialize)]
pub struct RequestHeader {
    pub version: u16,
    pub request_id: u64,
    pub op: String,
    pub key: Option<RenderKey>,
    #[serde(default)]
    pub raster_plan: Option<raster::RasterPlan>,
    #[serde(default)]
    pub video_frame: Option<raster::VideoFrameRequest>,
    #[serde(default)]
    pub raster_output_path: Option<String>,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct ResponseHeader {
    pub version: u16,
    pub request_id: u64,
    pub ok: bool,
    pub status: String,
    pub cache_hit: bool,
    pub document_revision: Option<String>,
    pub plan_hash: Option<String>,
    pub renderer_version: Option<String>,
    pub stats: CacheStats,
    pub error: Option<String>,
    #[serde(default)]
    pub payload_path: Option<String>,
}

/// A length-prefixed message: u32 header bytes, u64 payload bytes, JSON header,
/// raw payload. Raw RGBA avoids base64 and leaves room for shared memory later.
pub fn read_message<R: Read>(reader: &mut R) -> io::Result<Option<(RequestHeader, Vec<u8>)>> {
    let mut lengths = [0u8; 12];
    match reader.read_exact(&mut lengths) {
        Ok(()) => {}
        Err(error) if error.kind() == io::ErrorKind::UnexpectedEof => return Ok(None),
        Err(error) => return Err(error),
    }
    let header_len = u32::from_be_bytes(lengths[0..4].try_into().unwrap()) as usize;
    let payload_len = u64::from_be_bytes(lengths[4..12].try_into().unwrap()) as usize;
    if header_len == 0 || header_len > MAX_HEADER_BYTES {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            CacheError::Protocol(format!("invalid header length {header_len}")),
        ));
    }
    if payload_len > MAX_PAYLOAD_BYTES {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            CacheError::FrameTooLarge(payload_len),
        ));
    }
    let mut header = vec![0u8; header_len];
    reader.read_exact(&mut header)?;
    let mut payload = vec![0u8; payload_len];
    reader.read_exact(&mut payload)?;
    let header = serde_json::from_slice(&header).map_err(|error| {
        io::Error::new(
            io::ErrorKind::InvalidData,
            CacheError::Protocol(error.to_string()),
        )
    })?;
    Ok(Some((header, payload)))
}

pub fn write_message<W: Write>(
    writer: &mut W,
    header: &ResponseHeader,
    payload: &[u8],
) -> io::Result<()> {
    if payload.len() > MAX_PAYLOAD_BYTES {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            CacheError::FrameTooLarge(payload.len()),
        ));
    }
    let header = serde_json::to_vec(header).map_err(|error| {
        io::Error::new(
            io::ErrorKind::InvalidData,
            CacheError::Protocol(error.to_string()),
        )
    })?;
    if header.len() > MAX_HEADER_BYTES {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            CacheError::Protocol("response header is too large".into()),
        ));
    }
    writer.write_all(&(header.len() as u32).to_be_bytes())?;
    writer.write_all(&(payload.len() as u64).to_be_bytes())?;
    writer.write_all(&header)?;
    writer.write_all(payload)?;
    writer.flush()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn key(revision: &str, frame: u32) -> RenderKey {
        RenderKey {
            document_revision: revision.into(),
            plan_hash: format!("plan-{frame}"),
            frame,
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

    #[test]
    fn reserve_publish_and_hit_preserve_payload() {
        let mut cache = FrameCache::new(64);
        let frame = key("rev-1", 0);
        assert_eq!(cache.reserve(&frame).unwrap(), Reservation::Leader);
        cache.publish(frame.clone(), vec![1, 2, 3, 4]).unwrap();
        assert_eq!(cache.reserve(&frame).unwrap(), Reservation::Hit);
        assert_eq!(cache.get(&frame), Some(vec![1, 2, 3, 4]));
        assert_eq!(cache.stats().hits, 1);
        assert_eq!(cache.stats().puts, 1);
    }

    #[test]
    fn duplicate_miss_is_single_flight() {
        let mut cache = FrameCache::new(64);
        let frame = key("rev-1", 0);
        assert_eq!(cache.reserve(&frame).unwrap(), Reservation::Leader);
        assert_eq!(cache.reserve(&frame).unwrap(), Reservation::Follower);
        assert_eq!(cache.stats().in_flight, 1);
        cache.cancel(&frame);
        assert_eq!(cache.stats().in_flight, 0);
    }

    #[test]
    fn advancing_revision_discards_old_frames() {
        let mut cache = FrameCache::new(64);
        let old = key("rev-1", 0);
        cache.reserve(&old).unwrap();
        cache.publish(old.clone(), vec![1]).unwrap();
        let new = key("rev-2", 0);
        assert_eq!(cache.reserve(&new).unwrap(), Reservation::Leader);
        assert!(!cache.contains(&old));
        assert_eq!(cache.stats().bytes, 0);
    }

    #[test]
    fn lru_evicts_oldest_payload() {
        let mut cache = FrameCache::new(5);
        let first = key("rev-1", 0);
        let second = key("rev-1", 1);
        cache.reserve(&first).unwrap();
        cache.publish(first.clone(), vec![1, 2, 3]).unwrap();
        cache.reserve(&second).unwrap();
        cache.publish(second.clone(), vec![4, 5, 6]).unwrap();
        assert!(!cache.contains(&first));
        assert!(cache.contains(&second));
        assert_eq!(cache.stats().evictions, 1);
    }

    #[test]
    fn framing_round_trips_raw_payload() {
        let header = RequestHeader {
            version: PROTOCOL_VERSION,
            request_id: 7,
            op: "publish".into(),
            key: Some(key("rev-1", 3)),
            raster_plan: None,
            video_frame: None,
            raster_output_path: None,
        };
        let encoded = serde_json::to_vec(&header).unwrap();
        let mut bytes = Vec::new();
        bytes.extend_from_slice(&(encoded.len() as u32).to_be_bytes());
        bytes.extend_from_slice(&(4u64).to_be_bytes());
        bytes.extend_from_slice(&encoded);
        bytes.extend_from_slice(&[9, 8, 7, 6]);
        let parsed = read_message(&mut bytes.as_slice()).unwrap().unwrap();
        assert_eq!(parsed.0.request_id, 7);
        assert_eq!(parsed.1, vec![9, 8, 7, 6]);
    }
}
