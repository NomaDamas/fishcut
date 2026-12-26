// captions.add_translation (glossary 이중 언어 자막, #1162): the translated words of a subtitle track's segments go on
// the second subtitle track `자막 <language>`, placed by core `translatedCaptionCommands` (the same placement as the
// job captions.translate, which sends this command with its provider's answer). It is how a person's own agent
// (Claude Code, Codex) makes 이중 언어 자막 without a translation model on this machine: it reads the cues
// (CLI `captions cues`), translates them itself and sends them back (`captions add-translation`). One command, so one
// history entry; translating again into the same language replaces the last translation.

import { newId, type VideoDocument } from "../document/index.ts";
import {
	LANGUAGE_TAG,
	type TranslatedLine,
	translatedCaptionCommands,
	translationSource,
} from "../templates/captions.ts";
import { CommandHandler } from "./command.ts";
import { dropUnusedAssets, setTrack } from "./edit.ts";
import { Params } from "./params.ts";
import { InsertSegmentCommand } from "./timeline.ts";
import { badParam, type CommandContext, notFound } from "./types.ts";

export class AddCaptionTranslationCommand extends CommandHandler {
	readonly type = "captions.add_translation";
	readonly description =
		"이중 언어 자막: put translated words of a subtitle track's segments on the track 자막 <language> at the same times, just below the source, one history entry; again into the same language replaces the last translation. Read the cues with CLI `captions cues`";
	readonly params = {
		language: "Language of the translated words (e.g. en)",
		track_id:
			"Subtitle track translated (default: the top 자막 track with words)",
		lines:
			"[{segment_id, text}]: the translated words of the source track's segments; a segment left out gets none",
	};

	run(doc: VideoDocument, p: Params, ctx: CommandContext): VideoDocument {
		const language = p.string("language");
		const trackId = p.optString("track_id");
		const raw = p.raw("lines");
		p.done();
		if (!LANGUAGE_TAG.test(language))
			badParam("language", "language must be a tag like en");
		if (!Array.isArray(raw) || raw.length === 0)
			badParam("lines", "lines must list {segment_id, text}");
		const lines: TranslatedLine[] = raw.map((l, i) => {
			const v = l as { segment_id?: unknown; text?: unknown } | null;
			if (typeof v?.segment_id !== "string" || typeof v.text !== "string")
				badParam(`lines[${i}]`, "each line is {segment_id, text}");
			return { segment_id: v.segment_id, text: v.text };
		});
		const source = translationSource(doc, trackId);
		if (!source)
			notFound(
				"track_id",
				trackId
					? `no track "${trackId}"`
					: "the document has no 자막 track with words",
			);
		const ids = new Set(source.segments.map((s) => s.id));
		const stray = lines.find((l) => !ids.has(l.segment_id));
		if (stray)
			notFound(
				"lines",
				`segment "${stray.segment_id}" is not on track "${source.id}"`,
			);
		const plan = translatedCaptionCommands(doc, source.id, lines, {
			language,
			newId,
		});
		if (plan.segmentIds.length === 0) badParam("lines", "no line has words");
		// the plan's own track handling, done in place: a reused track is emptied (it stays, with its name and layer)
		let next = doc;
		const removed = new Set(plan.removed);
		const freed: string[] = [];
		if (removed.size > 0)
			next.tracks.forEach((t, i) => {
				if (!t.segments.some((s) => removed.has(s.id))) return;
				freed.push(
					...t.segments.filter((s) => removed.has(s.id)).map((s) => s.asset_id),
				);
				next = setTrack(next, i, {
					...t,
					segments: t.segments.filter((s) => !removed.has(s.id)),
				});
			});
		const insert = new InsertSegmentCommand();
		for (const c of plan.commands) {
			if (c.type === "segment.insert")
				next = insert.run(next, new Params(c.params, "params.lines"), ctx);
			else if (c.type === "track.set") {
				const index = next.tracks.findIndex((t) => t.id === c.params.track_id);
				const track = next.tracks[index];
				if (track)
					next = setTrack(next, index, {
						...track,
						name: String(c.params.name),
					});
			}
		}
		return freed.length > 0 ? dropUnusedAssets(next, freed) : next;
	}
}
