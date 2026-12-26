// Generation 1: CapCut international 8.5.0 - 10.0.0, `new_version` 167.0.0 - 197.0.0, `version` 360000. Plain JSON, the
// timeline in `Timelines/<main_timeline_id>/draft_info.json` with a byte copy at the folder root. The files the codec
// reads and writes have one layout across these versions, so one generation covers them. The one data difference at
// 195 is the `materials.video_trackings` entry (docs/capcut/field-map.md, "CapCut 9.9.0 (new_version 195)"). 197 adds
// one field, the track's empty `track_color_tag`, carried like any field the codec does not know (the same file,
// "CapCut 10.0.0 (new_version 197)"). A new generation gets its own module and a line in `registry.ts`.
import type { DraftCodec, DraftVersion } from "./types.ts";

const MIN = 167;
const MAX = 197;

export function newVersionMajor(
	newVersion: string | undefined,
): number | undefined {
	const m = /^(\d+)(?:\.\d+)*$/.exec(newVersion ?? "");
	return m?.[1] === undefined ? undefined : Number(m[1]);
}

export const gen1: DraftCodec = {
	id: "capcut-intl-gen1",
	describes:
		"CapCut international 8.5.0-10.0.0 plain JSON drafts (new_version 167-197)",
	newVersionMajor: [MIN, MAX],
	accepts(v: DraftVersion): boolean {
		const major = newVersionMajor(v.newVersion);
		return major !== undefined && major >= MIN && major <= MAX;
	},
	knownFiles: [
		"draft_info.json",
		"draft_meta_info.json",
		"draft_virtual_store.json",
		"key_value.json",
		"timeline_layout.json",
		"Timelines/project.json",
	],
};
