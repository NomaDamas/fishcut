// A letterbox video of 10 s with an enlarged region, shared by the tests of segment.set_enlarged and the title rule
// (../../commands/enlarged.test.ts) and by the template data and style check tests (../../templates/enlarged.test.ts).
import type { Command } from "../../commands/index.ts";
import { createDocument, type VideoDocument } from "../../document/index.ts";
import { apply, SCRIPT } from "./letterbox-document.ts";

export const US = 1_000_000;
export const SHA = "a".repeat(64);
export const TITLE = ["터미널 하나로 끝내는", "영상 편집"];

/** `[id, at, duration]` of every piece on a title track. */
export const pieces = (doc: VideoDocument, track = "trk_title_1") =>
	(doc.tracks.find((t) => t.id === track)?.segments ?? []).map(
		(s): [string, number, number] => [s.id, s.at_us, s.duration_us],
	);

export const picture = (id: string, width: number, height: number) => ({
	id: `asset_${id}`,
	kind: "image",
	source: { root: "project", path: `media/${id}.png`, sha256: SHA },
	props: { width, height },
});

export const screenAdd = (
	id: string,
	at: number,
	duration: number,
	width = 1080,
	height = 1470,
	track = "trk_screen",
): Command => ({
	type: "segment.add",
	params: {
		track_id: track,
		id,
		at_us: at,
		duration_us: duration,
		asset: picture(id, width, height),
	},
});

export const voice = (length: number): Command => ({
	type: "segment.add",
	params: {
		track_id: "trk_narration",
		id: "seg_voice",
		at_us: 0,
		duration_us: length,
		asset: {
			id: "asset_voice",
			kind: "placeholder",
			props: { for_kind: "audio" },
			provenance: { provider: "import", recipe_hash: "b".repeat(64) },
		},
	},
});

/**
 * A letterbox video of 10 s: the title lines, a 10 s narration and three screen pictures in a row (0-4 s, 4-7 s,
 * 7-10 s). The middle one is 1080x1470, the shape of the enlarged region.
 */
export function scene(): VideoDocument {
	return apply(
		apply(createDocument({ name: "enlarged" }), [
			{
				type: "frame.apply",
				params: { frame: "letterbox", style: "dev-demo" },
			},
			{ type: "script.set", params: { lines: SCRIPT } },
		]),
		[
			voice(10 * US),
			{
				type: "frame.set_title",
				params: { frame: "letterbox", style: "dev-demo", lines: TITLE },
			},
			screenAdd("seg_a", 0, 4 * US, 1200, 800),
			screenAdd("seg_b", 4 * US, 3 * US),
			screenAdd("seg_c", 7 * US, 3 * US, 1200, 800),
		],
	);
}

export const enlarge = (id: string, on = true): Command => ({
	type: "segment.set_enlarged",
	params: { segment_id: id, enlarged: on },
});
