// text.insert_combo (glossary 글자 조합, #1162): a combo's texts go on the timeline together, each on a new 글자 track
// above the others (a combo's texts overlap in time, so they cannot share a track), as ONE command and so one
// history entry and one undo. Each layer is placed the way the editor's 글자 button places a text
// (segment.insert to a new overlay track), with the combo's look: a text style preset under the layer's own props.
// The texts of one placement share `combo_group` and number themselves with `combo_paragraph` (1 is the combo's first
// layer), so the editor shows them as that placement's 단락 (the inspector's 글자 조합 sub-tab).

import { newId, type VideoDocument } from "../document/index.ts";
import type { Json } from "../kernel/index.ts";
import { frameAtUs, frameStartUs } from "../planner/time.ts";
import { TEXT_TRACK_NAME } from "../templates/captions.ts";
import {
	findCombo,
	findPreset,
	round6,
	TEXT_COMBOS,
} from "../templates/index.ts";
import { CommandHandler } from "./command.ts";
import { setTrack } from "./edit.ts";
import { Params } from "./params.ts";
import { InsertSegmentCommand } from "./timeline.ts";
import { badParam, type CommandContext, notFound } from "./types.ts";

export class InsertTextComboCommand extends CommandHandler {
	readonly type = "text.insert_combo";
	readonly description =
		"Put a text combo (글자 조합: several texts placed together, packages/core/templates/text-combos) on the timeline: each text on a new 글자 track above the others, at the combo's offsets from x, y; one history entry";
	readonly params = {
		combo_id: `Text combo id (${TEXT_COMBOS.map((c) => c.id).join(", ")})`,
		at_us: "Start of the combo on the timeline",
		duration_us: "Length (default: the combo's duration_us)",
		x: "Centre of the combo, -1..1 (default 0)",
		y: "Centre of the combo, -1..1, down is positive (default 0)",
		texts:
			"Words for the layers in order, bottom first; a missing or empty one keeps the combo's sample words",
		segment_ids:
			"Ids for the new segments, one per layer in order (default: made up); the caller can then select the first",
	};

	run(doc: VideoDocument, p: Params, ctx: CommandContext): VideoDocument {
		const id = p.string("combo_id");
		const at = p.int("at_us");
		const length = p.optInt("duration_us");
		const x = p.has("x") ? p.number("x") : 0;
		const y = p.has("y") ? p.number("y") : 0;
		const texts = p.raw("texts");
		const ids = p.raw("segment_ids");
		p.done();
		const combo = findCombo(id);
		if (!combo)
			notFound(
				"combo_id",
				`text combo "${id}" does not exist (${TEXT_COMBOS.map((c) => c.id).join(", ")})`,
			);
		if (
			texts !== undefined &&
			(!Array.isArray(texts) || texts.some((t) => typeof t !== "string"))
		)
			badParam("texts", "texts must be a list of words");
		if (
			ids !== undefined &&
			(!Array.isArray(ids) ||
				ids.length !== combo.layers.length ||
				ids.some((t) => typeof t !== "string" || t === ""))
		)
			badParam(
				"segment_ids",
				`segment_ids must be ${combo.layers.length} ids, one per text of combo "${id}"`,
			);
		const segmentIds = (ids ?? []) as string[];
		const group = newId("combo");
		const words = (texts ?? []) as string[];
		if (words.length > combo.layers.length)
			badParam(
				"texts",
				`combo "${id}" has ${combo.layers.length} texts, not ${words.length}`,
			);
		const fps = doc.canvas.fps;
		const snap = (us: number) => frameStartUs(frameAtUs(us, fps), fps);
		const start = snap(Math.max(0, at));
		const end = snap(start + (length ?? combo.duration_us));
		if (end <= start) badParam("duration_us", "the combo needs a length");
		const insert = new InsertSegmentCommand();
		let next = doc;
		combo.layers.forEach((layer, i) => {
			const from = snap(start + (layer.start_us ?? 0));
			if (from >= end)
				badParam(
					"duration_us",
					`text ${i + 1} of combo "${id}" starts after the combo ends`,
				);
			const preset = layer.preset ? findPreset(layer.preset) : undefined;
			const trackId = newId("trk");
			const props: { [key: string]: Json } = {
				...(preset ? { ...preset.props, style_preset: preset.id } : {}),
				...layer.props,
				text: words[i] || layer.text,
				combo_id: combo.id,
				combo_group: group,
				combo_paragraph: i + 1,
			};
			next = insert.run(
				next,
				new Params(
					{
						to: "new_overlay",
						new_track_id: trackId,
						...(segmentIds[i] ? { id: segmentIds[i] } : {}),
						asset: {
							id: newId("asset"),
							kind: "text",
							name: TEXT_TRACK_NAME,
							props,
						},
						at_us: from,
						duration_us: end - from,
						props: {
							...layer.segment,
							x: round6(x + (layer.dx ?? 0)),
							y: round6(y + (layer.dy ?? 0)),
						},
					},
					`params.layers[${i}]`,
				),
				ctx,
			);
			const index = next.tracks.findIndex((t) => t.id === trackId);
			const track = next.tracks[index];
			if (track)
				next = setTrack(next, index, { ...track, name: TEXT_TRACK_NAME });
		});
		return next;
	}
}
