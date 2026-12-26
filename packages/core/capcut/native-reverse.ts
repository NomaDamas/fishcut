// 거꾸로 재생 the way CapCut writes it (#1554): the video's own entry with `reverse_path`, a reversed copy of the whole
// source, and the 조각's window still counted from that copy's start (reverse.ts reads it back). The CLI's
// `capcut segment reverse` and the daemon's `media.reverse` on a draft project ask the same conditions here before any
// file is made, and give the 조각 the same asset.
import { REVERSE_PROVIDER } from "../commands/segment-tools.ts";
import {
	type Asset,
	type CapcutFields,
	type Locator,
	originParams,
	type Segment,
	type VideoDocument,
} from "../document/index.ts";
import type { Json } from "../kernel/index.ts";
import { derivedId } from "./ids.ts";
import { draftPath, MEDIA_DIR } from "./readable-media.ts";
import { hasUnmappedSpeed } from "./speed-curve.ts";

/** Why a 조각 cannot be reversed natively: not a video file entry, already reversed, or outside the conditions. */
export interface ReverseRefusal {
	readonly refused: "not_native_video" | "already_reversed" | "conditions";
	readonly message: string;
}

/** The 조각 a native reverse works on, with its asset, CapCut entry and the entry's file as the draft names it. */
export interface ReverseTarget {
	readonly segment: Segment;
	readonly asset: Asset;
	readonly raw: CapcutFields;
	readonly source: NonNullable<Segment["source"]>;
	/** Length of the whole source file. */
	readonly duration: number;
	readonly path: string;
}

/** The message of a 조각 outside the conditions (the document's facts). */
export const REVERSE_CONDITIONS =
	"native reverse currently needs a silent opaque video at 1x without a speed curve";

/**
 * Whether the document lets `segment` be reversed the way CapCut stores it. Silent means the asset's file has no
 * sound stream (`has_audio: false`), not a muted 조각: CapCut's reversed copy has no sound of its own.
 */
export function nativeReverseTarget(
	doc: VideoDocument,
	segment: Segment,
): ReverseTarget | ReverseRefusal {
	const asset = doc.assets.find((item) => item.id === segment.asset_id);
	const raw = asset?.capcut;
	const source = segment.source;
	const duration = asset?.props.duration_us;
	if (
		segment.kind !== "video" ||
		!source ||
		!asset ||
		!raw ||
		raw.list !== "videos" ||
		typeof raw.path !== "string" ||
		typeof duration !== "number"
	)
		return {
			refused: "not_native_video",
			message: "거꾸로 재생 needs a video 조각 with a local source",
		};
	if (
		segment.capcut?.reverse === true ||
		asset.provenance?.provider === REVERSE_PROVIDER
	)
		return {
			refused: "already_reversed",
			message: "this 조각 is already reversed",
		};
	const failed =
		asset.props.has_audio !== false
			? "its file has sound (a muted 조각 still has it)"
			: asset.props.has_alpha
				? "its file has alpha"
				: raw.reverse_intensifies_path
					? "its entry has a reversed intensified file"
					: segment.keyframes?.speed || hasUnmappedSpeed(doc, segment)
						? "it has a speed curve"
						: Math.abs(source.out_us - source.in_us - segment.duration_us) > 1
							? "it does not play at 1x"
							: source.out_us > duration
								? "it plays past the end of its file"
								: undefined;
	if (failed !== undefined)
		return {
			refused: "conditions",
			message: `${REVERSE_CONDITIONS}: ${failed}`,
		};
	return { segment, asset, raw, source, duration, path: raw.path };
}

/** What a probe of a video file says, as far as the reverse conditions ask. */
export interface ReverseFileFacts {
	readonly hasAudio: boolean;
	readonly hasAlpha: boolean;
	/** The video stream's frame count (`nb_frames`); NaN when the file does not say. */
	readonly frames: number;
	/** `r_frame_rate`; undefined when there is no video stream. */
	readonly frameRate: string | undefined;
	readonly durationUs: number;
}

/**
 * Why the source file itself cannot be reversed natively: it has sound or alpha, its frame count is not known, or its
 * length is not the asset's (more than `slackUs` apart, one frame of the canvas).
 */
export function reverseSourceRefusal(
	file: ReverseFileFacts,
	assetDurationUs: number,
	slackUs: number,
): string | undefined {
	const failed = file.hasAudio
		? "the file has a sound stream"
		: file.hasAlpha
			? "the file has alpha"
			: !Number.isSafeInteger(file.frames) || file.frames <= 0
				? "the file does not say its frame count"
				: !file.frameRate
					? "the file has no frame rate"
					: Math.abs(file.durationUs - assetDurationUs) > slackUs
						? "the file is not as long as the asset"
						: undefined;
	return failed === undefined
		? undefined
		: `the input needs a silent opaque video with a known full-source frame count and matching length: ${failed}`;
}

/** Whether Fishcut can make the reversed copy itself (pinned ffmpeg): 8-bit SDR yuv420p only. */
export function autoReversible(stream: {
	readonly pix_fmt?: string | undefined;
	readonly color_transfer?: string | undefined;
}): boolean {
	return (
		stream.pix_fmt === "yuv420p" &&
		stream.color_transfer !== "smpte2084" &&
		stream.color_transfer !== "arib-std-b67"
	);
}

/** Where the reversed copy goes inside the draft. */
export function reverseCopyRel(sha256: string): string {
	return `${MEDIA_DIR}/${sha256.slice(0, 16)}-reverse.mp4`;
}

/**
 * The asset `segment.reverse` gives the 조각: the original entry with `reverse_path` naming the copy at `rel`, the
 * original's props (the copy is the whole source), and the reversal's provenance. Its id follows the 조각 and the copy,
 * so the same reversal gives the same id.
 */
export function nativeReverseAsset(
	target: ReverseTarget,
	copy: {
		readonly sha256: string;
		readonly rel: string;
		readonly source: Locator;
	},
): { readonly [k: string]: Json } {
	const { segment, asset, raw, duration } = target;
	return {
		id: derivedId("reverse", segment.id, copy.sha256),
		kind: "video",
		...(asset.name ? { name: asset.name } : {}),
		source: { ...copy.source } as unknown as Json,
		props: asset.props as Json,
		capcut: { ...raw, reverse_path: draftPath(copy.rel) } as Json,
		provenance: {
			provider: REVERSE_PROVIDER,
			recipe_hash: copy.sha256,
			params: {
				asset_id: asset.id,
				in_us: 0,
				out_us: duration,
				...originParams(asset),
			},
		},
	};
}
