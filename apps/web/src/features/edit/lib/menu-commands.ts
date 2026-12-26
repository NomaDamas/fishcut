// The commands the timeline menu sends (glossary 타임라인 메뉴, #1168). Each builder returns the one command an item
// is; the CLI sends the same JSON (`fishcut apply`). File-making items (정지 화면, 거꾸로 재생, 편집점으로 나누기) are daemon
// jobs that end in one of these commands (apps/server/src/segment-media-jobs.ts).
import type { Segment } from "@fishcut/core/document";
import type { Json } from "@fishcut/core/kernel";
import type { CommandJson } from "@/shared/api";
import type { AttributesCopy, SegmentCopy } from "../model/clipboard.ts";
import { cmd } from "./commands.ts";

/** 붙여넣기: the copy on `to` (its own track by default) at `at`, as segment `id` when given. */
export function pasteCommand(
	copy: SegmentCopy,
	at: number,
	to: string = copy.track_id,
	id?: string,
): CommandJson {
	const { track_id: _t, track_type: _y, ...segment } = copy;
	return cmd("segment.paste", {
		segment: segment as unknown as Json,
		to,
		at_us: Math.max(0, Math.round(at)),
		...(id ? { id } : {}),
	});
}

export const pasteAttributesCommand = (
	copy: AttributesCopy,
	segmentId: string,
): CommandJson =>
	cmd("segment.paste_attributes", {
		segment_id: segmentId,
		props: copy.props as Json,
		...(copy.keyframes ? { keyframes: copy.keyframes as unknown as Json } : {}),
		...(copy.asset_props ? { asset_props: copy.asset_props as Json } : {}),
	});

export const setDisabledCommand = (
	segmentId: string,
	disabled: boolean,
): CommandJson =>
	cmd("segment.set_disabled", { segment_id: segmentId, disabled });

/** 좌우 반전 on or off. */
export const mirrorCommand = (segment: Segment): CommandJson =>
	cmd("segment.set_transform", {
		segment_id: segment.id,
		props: { flip_x: segment.props.flip_x !== true },
	});

/** 회전 by 90° clockwise (CapCut식 편집 > 회전), kept in -360..360 so it never grows without end. */
export function rotateCommand(segment: Segment): CommandJson {
	const now = Number(segment.props.rotation ?? 0);
	const next = (Math.round(now / 90) * 90 + 90) % 360;
	return cmd("segment.set_transform", {
		segment_id: segment.id,
		props: { rotation: next },
	});
}

export const extractAudioCommand = (segmentId: string): CommandJson =>
	cmd("segment.extract_audio", { segment_id: segmentId });

/** 틈 닫기 at `at`, or 모든 틈 닫기 without it. */
export const closeGapsCommand = (trackId: string, at?: number): CommandJson =>
	cmd("track.close_gaps", {
		track_id: trackId,
		...(at !== undefined ? { at_us: Math.round(at) } : {}),
	});

/** 조각 다듬기: the asset range the segment plays (its length follows at the same speed). */
export const trimSourceCommand = (
	segmentId: string,
	inUs: number,
	outUs: number,
): CommandJson =>
	cmd("segment.set_source", {
		segment_id: segmentId,
		in_us: Math.round(inUs),
		out_us: Math.round(outUs),
	});

/**
 * 조각 교체: the segment plays a newly imported file (its asset description from the import), one entry. A file with a
 * length plays from its start for the segment's old range length (shorter when the file is), so the range always fits.
 */
export function replaceCommands(
	segment: Segment,
	asset: { readonly [key: string]: Json },
): CommandJson[] {
	const out = [
		cmd("asset.replace", { segment_id: segment.id, asset: asset as Json }),
	];
	const props = asset.props as { readonly [key: string]: Json } | undefined;
	const length = props?.duration_us;
	if (
		typeof length === "number" &&
		(asset.kind === "video" || asset.kind === "audio")
	) {
		const want = segment.source
			? segment.source.out_us - segment.source.in_us
			: segment.duration_us;
		out.push(trimSourceCommand(segment.id, 0, Math.min(length, want)));
	}
	return out;
}
