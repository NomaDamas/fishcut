//! Small deterministic pixel backend for the native render seam.
//!
//! The kernel accepts clear, solid rectangles, project-local images, and
//! simple project-local video layers. Text, LUTs, masks, blend modes, and
//! other media effects remain explicit fallback cases until each operation
//! has a pixel comparison proof.

use std::fmt;

use serde::{Deserialize, Deserializer, Serialize};
use std::path::Path;
use std::process::Command;

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
pub struct Rect {
    pub x: f32,
    pub y: f32,
    pub width: f32,
    pub height: f32,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
pub struct SolidFill {
    pub rect: Rect,
    /// Canvas2D-compatible affine matrix `[a, b, c, d, e, f]`.
    pub matrix: [f32; 6],
    pub color: [u8; 4],
    pub opacity: f32,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub struct ImageLayer {
    pub path: String,
    pub rect: Rect,
    pub matrix: [f32; 6],
    pub opacity: f32,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub struct VideoLayer {
    pub path: String,
    pub timestamp_us: u64,
    /// Decode at the untransformed destination size before applying `matrix`.
    pub width: u32,
    pub height: u32,
    pub rect: Rect,
    pub matrix: [f32; 6],
    pub opacity: f32,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub struct VideoFrameRequest {
    pub path: String,
    pub timestamp_us: u64,
    pub width: u32,
    pub height: u32,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub enum RasterOp {
    SolidFill(SolidFill),
    Image(ImageLayer),
    Video(VideoLayer),
    Unsupported { kind: String },
}

#[derive(Deserialize)]
#[serde(tag = "kind")]
enum TypescriptRasterOp {
    #[serde(rename = "solid")]
    Solid {
        rect: Rect,
        matrix: [f32; 6],
        color: [u8; 4],
        opacity: f32,
    },
    #[serde(rename = "image")]
    Image {
        path: String,
        rect: Rect,
        matrix: [f32; 6],
        opacity: f32,
    },
    #[serde(rename = "video")]
    Video {
        path: String,
        timestamp_us: u64,
        width: u32,
        height: u32,
        rect: Rect,
        matrix: [f32; 6],
        opacity: f32,
    },
    #[serde(rename = "unsupported")]
    Unsupported { reason: String },
}

#[derive(Deserialize)]
enum ExternalRasterOp {
    SolidFill(SolidFill),
    Image(ImageLayer),
    Video(VideoLayer),
    Unsupported { kind: String },
}

#[derive(Deserialize)]
#[serde(untagged)]
enum RasterOpWire {
    Typescript(TypescriptRasterOp),
    External(ExternalRasterOp),
}

impl<'de> Deserialize<'de> for RasterOp {
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: Deserializer<'de>,
    {
        match RasterOpWire::deserialize(deserializer)? {
            RasterOpWire::External(ExternalRasterOp::SolidFill(fill)) => Ok(Self::SolidFill(fill)),
            RasterOpWire::External(ExternalRasterOp::Image(image)) => Ok(Self::Image(image)),
            RasterOpWire::External(ExternalRasterOp::Video(video)) => Ok(Self::Video(video)),
            RasterOpWire::External(ExternalRasterOp::Unsupported { kind }) => {
                Ok(Self::Unsupported { kind })
            }
            RasterOpWire::Typescript(wire) => match wire {
                TypescriptRasterOp::Solid {
                    rect,
                    matrix,
                    color,
                    opacity,
                } => Ok(Self::SolidFill(SolidFill {
                    rect,
                    matrix,
                    color,
                    opacity,
                })),
                TypescriptRasterOp::Image {
                    path,
                    rect,
                    matrix,
                    opacity,
                } => Ok(Self::Image(ImageLayer {
                    path,
                    rect,
                    matrix,
                    opacity,
                })),
                TypescriptRasterOp::Video {
                    path,
                    timestamp_us,
                    width,
                    height,
                    rect,
                    matrix,
                    opacity,
                } => Ok(Self::Video(VideoLayer {
                    path,
                    timestamp_us,
                    width,
                    height,
                    rect,
                    matrix,
                    opacity,
                })),
                TypescriptRasterOp::Unsupported { reason } => {
                    Ok(Self::Unsupported { kind: reason })
                }
            },
        }
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub struct RasterPlan {
    pub width: u32,
    pub height: u32,
    pub background: [u8; 4],
    pub ops: Vec<RasterOp>,
}

#[derive(Debug, PartialEq)]
pub enum RasterError {
    InvalidSize,
    NonFinite,
    SingularMatrix,
    Unsupported { kind: String },
}

impl fmt::Display for RasterError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidSize => write!(f, "raster plan size must be positive"),
            Self::NonFinite => write!(f, "raster plan contains a non-finite value"),
            Self::SingularMatrix => write!(f, "solid fill matrix is singular"),
            Self::Unsupported { kind } => write!(f, "native raster fallback: unsupported {kind}"),
        }
    }
}

impl std::error::Error for RasterError {}

pub fn decode_video_frame(request: &VideoFrameRequest) -> Result<Vec<u8>, RasterError> {
    if !Path::new(&request.path).is_absolute() || !Path::new(&request.path).is_file() {
        return Err(RasterError::Unsupported {
            kind: "video source is not a readable absolute file".into(),
        });
    }
    let bytes = request
        .width
        .checked_mul(request.height)
        .and_then(|pixels| pixels.checked_mul(4))
        .ok_or(RasterError::InvalidSize)? as usize;
    if bytes == 0 || bytes > crate::MAX_PAYLOAD_BYTES {
        return Err(RasterError::InvalidSize);
    }
    let ffmpeg = std::env::var_os("FISHCUT_FFMPEG").unwrap_or_else(|| "ffmpeg".into());
    let timestamp = format!("{:.6}", request.timestamp_us as f64 / 1_000_000.0);
    let scale = format!("scale={}:{}:flags=bilinear", request.width, request.height);
    let output = Command::new(ffmpeg)
        .args([
            "-hide_banner",
            "-loglevel",
            "error",
            "-i",
            &request.path,
            "-ss",
            &timestamp,
            "-frames:v",
            "1",
            "-vf",
            &scale,
            "-f",
            "rawvideo",
            "-pix_fmt",
            "rgba",
            "pipe:1",
        ])
        .output()
        .map_err(|error| RasterError::Unsupported {
            kind: format!("ffmpeg unavailable: {error}"),
        })?;
    if !output.status.success() {
        return Err(RasterError::Unsupported {
            kind: format!(
                "ffmpeg video decode failed: {}",
                String::from_utf8_lossy(&output.stderr).trim()
            ),
        });
    }
    if output.stdout.len() != bytes {
        return Err(RasterError::Unsupported {
            kind: format!(
                "ffmpeg returned {} bytes, expected {bytes}",
                output.stdout.len()
            ),
        });
    }
    Ok(output.stdout)
}

pub fn render(plan: &RasterPlan) -> Result<Vec<u8>, RasterError> {
    if plan.width == 0 || plan.height == 0 {
        return Err(RasterError::InvalidSize);
    }
    let pixels = plan
        .width
        .checked_mul(plan.height)
        .and_then(|size| size.checked_mul(4))
        .ok_or(RasterError::InvalidSize)? as usize;
    let mut output = Vec::with_capacity(pixels);
    for _ in 0..plan.width.saturating_mul(plan.height) {
        output.extend_from_slice(&plan.background);
    }
    for op in &plan.ops {
        match op {
            RasterOp::SolidFill(fill) => draw_fill(&mut output, plan.width, plan.height, *fill)?,
            RasterOp::Image(image) => draw_image(&mut output, plan.width, plan.height, image)?,
            RasterOp::Video(video) => draw_video(&mut output, plan.width, plan.height, video)?,
            RasterOp::Unsupported { kind } => {
                return Err(RasterError::Unsupported { kind: kind.clone() });
            }
        }
    }
    Ok(output)
}

fn draw_image(
    output: &mut [u8],
    width: u32,
    height: u32,
    image: &ImageLayer,
) -> Result<(), RasterError> {
    if image.path.trim().is_empty() {
        return Err(RasterError::Unsupported {
            kind: "image path is empty".into(),
        });
    }
    let decoded = image::open(&image.path)
        .map_err(|error| RasterError::Unsupported {
            kind: format!("image decode failed: {error}"),
        })?
        .to_rgba8();
    let source_width = decoded.width();
    let source_height = decoded.height();
    if source_width == 0 || source_height == 0 {
        return Ok(());
    }
    draw_rgba_layer(
        output,
        width,
        height,
        image.rect,
        image.matrix,
        image.opacity,
        source_width,
        source_height,
        decoded.as_raw(),
    )
}

fn draw_video(
    output: &mut [u8],
    width: u32,
    height: u32,
    video: &VideoLayer,
) -> Result<(), RasterError> {
    if video.width == 0 || video.height == 0 {
        return Err(RasterError::InvalidSize);
    }
    let decoded = decode_video_frame(&VideoFrameRequest {
        path: video.path.clone(),
        timestamp_us: video.timestamp_us,
        width: video.width,
        height: video.height,
    })?;
    draw_rgba_layer(
        output,
        width,
        height,
        video.rect,
        video.matrix,
        video.opacity,
        video.width,
        video.height,
        &decoded,
    )
}

fn draw_rgba_layer(
    output: &mut [u8],
    width: u32,
    height: u32,
    rect: Rect,
    matrix: [f32; 6],
    opacity: f32,
    source_width: u32,
    source_height: u32,
    source_bytes: &[u8],
) -> Result<(), RasterError> {
    let expected = source_width
        .checked_mul(source_height)
        .and_then(|pixels| pixels.checked_mul(4))
        .ok_or(RasterError::InvalidSize)? as usize;
    if source_bytes.len() != expected {
        return Err(RasterError::Unsupported {
            kind: format!(
                "rgba layer returned {} bytes, expected {expected}",
                source_bytes.len()
            ),
        });
    }
    let values = [
        rect.x,
        rect.y,
        rect.width,
        rect.height,
        matrix[0],
        matrix[1],
        matrix[2],
        matrix[3],
        matrix[4],
        matrix[5],
        opacity,
    ];
    if values.iter().any(|value| !value.is_finite()) {
        return Err(RasterError::NonFinite);
    }
    if rect.width <= 0.0 || rect.height <= 0.0 || opacity <= 0.0 {
        return Ok(());
    }
    let [a, b, c, d, e, f] = matrix;
    let determinant = a * d - b * c;
    if determinant.abs() <= f32::EPSILON {
        return Err(RasterError::SingularMatrix);
    }
    let corners = [
        transform(rect.x, rect.y, matrix),
        transform(rect.x + rect.width, rect.y, matrix),
        transform(rect.x, rect.y + rect.height, matrix),
        transform(rect.x + rect.width, rect.y + rect.height, matrix),
    ];
    let min_x = corners
        .iter()
        .map(|point| point.0)
        .fold(f32::INFINITY, f32::min);
    let max_x = corners
        .iter()
        .map(|point| point.0)
        .fold(f32::NEG_INFINITY, f32::max);
    let min_y = corners
        .iter()
        .map(|point| point.1)
        .fold(f32::INFINITY, f32::min);
    let max_y = corners
        .iter()
        .map(|point| point.1)
        .fold(f32::NEG_INFINITY, f32::max);
    let start_x = min_x.floor().max(0.0) as u32;
    let end_x = max_x.ceil().min(width as f32).max(0.0) as u32;
    let start_y = min_y.floor().max(0.0) as u32;
    let end_y = max_y.ceil().min(height as f32).max(0.0) as u32;
    let inverse = [
        d / determinant,
        -b / determinant,
        -c / determinant,
        a / determinant,
        (c * f - d * e) / determinant,
        (b * e - a * f) / determinant,
    ];
    for y in start_y..end_y {
        for x in start_x..end_x {
            let local = transform(x as f32 + 0.5, y as f32 + 0.5, inverse);
            if local.0 < rect.x
                || local.0 >= rect.x + rect.width
                || local.1 < rect.y
                || local.1 >= rect.y + rect.height
            {
                continue;
            }
            let u = ((local.0 - rect.x) / rect.width * source_width as f32)
                .floor()
                .clamp(0.0, source_width as f32 - 1.0) as u32;
            let v = ((local.1 - rect.y) / rect.height * source_height as f32)
                .floor()
                .clamp(0.0, source_height as f32 - 1.0) as u32;
            let source_index = ((v * source_width + u) * 4) as usize;
            let source = [
                source_bytes[source_index],
                source_bytes[source_index + 1],
                source_bytes[source_index + 2],
                source_bytes[source_index + 3],
            ];
            let index = ((y * width + x) * 4) as usize;
            source_over(&mut output[index..index + 4], source, opacity);
        }
    }
    Ok(())
}

fn draw_fill(
    output: &mut [u8],
    width: u32,
    height: u32,
    fill: SolidFill,
) -> Result<(), RasterError> {
    let values = [
        fill.rect.x,
        fill.rect.y,
        fill.rect.width,
        fill.rect.height,
        fill.matrix[0],
        fill.matrix[1],
        fill.matrix[2],
        fill.matrix[3],
        fill.matrix[4],
        fill.matrix[5],
        fill.opacity,
    ];
    if values.iter().any(|value| !value.is_finite()) {
        return Err(RasterError::NonFinite);
    }
    if fill.rect.width <= 0.0 || fill.rect.height <= 0.0 || fill.opacity <= 0.0 {
        return Ok(());
    }
    let [a, b, c, d, e, f] = fill.matrix;
    let determinant = a * d - b * c;
    if determinant.abs() <= f32::EPSILON {
        return Err(RasterError::SingularMatrix);
    }
    let corners = [
        transform(fill.rect.x, fill.rect.y, fill.matrix),
        transform(fill.rect.x + fill.rect.width, fill.rect.y, fill.matrix),
        transform(fill.rect.x, fill.rect.y + fill.rect.height, fill.matrix),
        transform(
            fill.rect.x + fill.rect.width,
            fill.rect.y + fill.rect.height,
            fill.matrix,
        ),
    ];
    let min_x = corners
        .iter()
        .map(|point| point.0)
        .fold(f32::INFINITY, f32::min);
    let max_x = corners
        .iter()
        .map(|point| point.0)
        .fold(f32::NEG_INFINITY, f32::max);
    let min_y = corners
        .iter()
        .map(|point| point.1)
        .fold(f32::INFINITY, f32::min);
    let max_y = corners
        .iter()
        .map(|point| point.1)
        .fold(f32::NEG_INFINITY, f32::max);
    let start_x = min_x.floor().max(0.0) as u32;
    let end_x = max_x.ceil().min(width as f32).max(0.0) as u32;
    let start_y = min_y.floor().max(0.0) as u32;
    let end_y = max_y.ceil().min(height as f32).max(0.0) as u32;
    if start_x >= end_x || start_y >= end_y {
        return Ok(());
    }
    let inverse = [
        d / determinant,
        -b / determinant,
        -c / determinant,
        a / determinant,
        (c * f - d * e) / determinant,
        (b * e - a * f) / determinant,
    ];
    for y in start_y..end_y {
        for x in start_x..end_x {
            let local = transform(x as f32 + 0.5, y as f32 + 0.5, inverse);
            if local.0 < fill.rect.x
                || local.0 >= fill.rect.x + fill.rect.width
                || local.1 < fill.rect.y
                || local.1 >= fill.rect.y + fill.rect.height
            {
                continue;
            }
            let index = ((y * width + x) * 4) as usize;
            source_over(&mut output[index..index + 4], fill.color, fill.opacity);
        }
    }
    Ok(())
}

fn transform(x: f32, y: f32, matrix: [f32; 6]) -> (f32, f32) {
    (
        matrix[0] * x + matrix[2] * y + matrix[4],
        matrix[1] * x + matrix[3] * y + matrix[5],
    )
}

fn source_over(destination: &mut [u8], source: [u8; 4], opacity: f32) {
    let source_alpha = (source[3] as f32 / 255.0) * opacity.clamp(0.0, 1.0);
    let destination_alpha = destination[3] as f32 / 255.0;
    let output_alpha = source_alpha + destination_alpha * (1.0 - source_alpha);
    if output_alpha <= f32::EPSILON {
        destination.fill(0);
        return;
    }
    for channel in 0..3 {
        let source_value = source[channel] as f32 / 255.0;
        let destination_value = destination[channel] as f32 / 255.0;
        let value = (source_value * source_alpha
            + destination_value * destination_alpha * (1.0 - source_alpha))
            / output_alpha;
        destination[channel] = (value.clamp(0.0, 1.0) * 255.0).round() as u8;
    }
    destination[3] = (output_alpha.clamp(0.0, 1.0) * 255.0).round() as u8;
}

#[cfg(test)]
mod tests {
    use super::*;

    fn identity() -> [f32; 6] {
        [1.0, 0.0, 0.0, 1.0, 0.0, 0.0]
    }

    #[test]
    fn clear_and_opaque_fill_match_rgba_pixels() {
        let plan = RasterPlan {
            width: 3,
            height: 2,
            background: [8, 16, 24, 255],
            ops: vec![RasterOp::SolidFill(SolidFill {
                rect: Rect {
                    x: 1.0,
                    y: 0.0,
                    width: 2.0,
                    height: 1.0,
                },
                matrix: identity(),
                color: [240, 32, 16, 255],
                opacity: 1.0,
            })],
        };
        assert_eq!(
            render(&plan).unwrap(),
            vec![
                8, 16, 24, 255, 240, 32, 16, 255, 240, 32, 16, 255, 8, 16, 24, 255, 8, 16, 24, 255,
                8, 16, 24, 255,
            ]
        );
    }

    #[test]
    fn source_over_opacity_is_deterministic() {
        let plan = RasterPlan {
            width: 1,
            height: 1,
            background: [0, 0, 255, 255],
            ops: vec![RasterOp::SolidFill(SolidFill {
                rect: Rect {
                    x: 0.0,
                    y: 0.0,
                    width: 1.0,
                    height: 1.0,
                },
                matrix: identity(),
                color: [255, 0, 0, 255],
                opacity: 0.5,
            })],
        };
        assert_eq!(render(&plan).unwrap(), vec![128, 0, 128, 255]);
    }

    #[test]
    fn affine_fill_hits_transformed_pixel_centres() {
        let plan = RasterPlan {
            width: 4,
            height: 4,
            background: [0, 0, 0, 255],
            ops: vec![RasterOp::SolidFill(SolidFill {
                rect: Rect {
                    x: 0.0,
                    y: 0.0,
                    width: 2.0,
                    height: 1.0,
                },
                matrix: [1.0, 0.0, 0.0, 1.0, 1.0, 2.0],
                color: [255, 255, 255, 255],
                opacity: 1.0,
            })],
        };
        let pixels = render(&plan).unwrap();
        assert_eq!(&pixels[(2 * 4 + 1) * 4..(2 * 4 + 3) * 4], &[255; 8]);
    }

    #[test]
    fn unsupported_operation_returns_explicit_fallback_reason() {
        let error = render(&RasterPlan {
            width: 1,
            height: 1,
            background: [0, 0, 0, 0],
            ops: vec![RasterOp::Unsupported {
                kind: "text".into(),
            }],
        })
        .unwrap_err();
        assert_eq!(
            error,
            RasterError::Unsupported {
                kind: "text".into()
            }
        );
        assert_eq!(
            error.to_string(),
            "native raster fallback: unsupported text"
        );
    }

    #[test]
    fn typescript_raster_plan_wire_is_accepted() {
        let plan: RasterPlan = serde_json::from_str(
            r#"{
                "width": 1,
                "height": 1,
                "background": [0, 0, 0, 255],
                "ops": [{
                    "kind": "solid",
                    "rect": {"x": 0, "y": 0, "width": 1, "height": 1},
                    "matrix": [1, 0, 0, 1, 0, 0],
                    "color": [255, 0, 0, 255],
                    "opacity": 1
                }]
            }"#,
        )
        .unwrap();
        assert_eq!(render(&plan).unwrap(), vec![255, 0, 0, 255]);
    }

    #[test]
    fn png_image_layer_decodes_and_composites_exact_pixels() {
        let path = std::env::temp_dir().join(format!(
            "fishcut-native-image-{}-{}.png",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let image = image::RgbaImage::from_raw(2, 1, vec![255, 0, 0, 255, 0, 255, 0, 255]).unwrap();
        image.save(&path).unwrap();
        let plan = RasterPlan {
            width: 2,
            height: 1,
            background: [0, 0, 0, 255],
            ops: vec![RasterOp::Image(ImageLayer {
                path: path.to_string_lossy().into_owned(),
                rect: Rect {
                    x: 0.0,
                    y: 0.0,
                    width: 2.0,
                    height: 1.0,
                },
                matrix: [1.0, 0.0, 0.0, 1.0, 0.0, 0.0],
                opacity: 1.0,
            })],
        };
        assert_eq!(render(&plan).unwrap(), vec![255, 0, 0, 255, 0, 255, 0, 255]);
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn ffmpeg_video_frame_decodes_to_bounded_rgba() {
        let ffmpeg = std::env::var_os("FISHCUT_FFMPEG").unwrap_or_else(|| "ffmpeg".into());
        if Command::new(&ffmpeg).arg("-version").output().is_err() {
            return;
        }
        let path = std::env::temp_dir().join(format!(
            "fishcut-native-video-{}-{}.mp4",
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
        let bytes = decode_video_frame(&VideoFrameRequest {
            path: path.to_string_lossy().into_owned(),
            timestamp_us: 0,
            width: 2,
            height: 2,
        })
        .unwrap();
        assert_eq!(bytes.len(), 16);
        assert!(bytes
            .chunks_exact(4)
            .all(|pixel| pixel[0] > 200 && pixel[1] < 80));
        let rendered = render(&RasterPlan {
            width: 2,
            height: 2,
            background: [0, 0, 0, 255],
            ops: vec![RasterOp::Video(VideoLayer {
                path: path.to_string_lossy().into_owned(),
                timestamp_us: 0,
                width: 2,
                height: 2,
                rect: Rect {
                    x: 0.0,
                    y: 0.0,
                    width: 2.0,
                    height: 2.0,
                },
                matrix: identity(),
                opacity: 1.0,
            })],
        })
        .unwrap();
        assert_eq!(rendered, bytes);
        let _ = std::fs::remove_file(path);
    }
}
