// `captions` (glossary 이중 언어 자막, #1162): the agent path to a second subtitle track in another language, for a
// machine with no translation model. The person's own agent (Claude Code, Codex) reads the cues, translates them
// itself and sends them back; the daemon places them with the same command the job uses.
//   captions cues [--track T]                         the subtitles to translate: segment id, time, words
//   captions add-translation --lang L [--track T] [--file F | stdin]
//                                                     [{segment_id, text}] -> captions.add_translation, one history entry
//   captions translate --lang L [--track T] [--wait]  = job captions.translate (needs a translation provider)

import type { VideoDocument } from "@fishcut/core/document";
import type { Json } from "@fishcut/core/kernel";
import { safeExternalText } from "@fishcut/core/providers";
import { translationCues, translationSource } from "@fishcut/core/templates";
import { type DaemonClient, failure } from "./client.ts";
import type { Output } from "./review.ts";

export interface CaptionOptions {
	lang?: string;
	track?: string;
	actor?: string;
	group?: string;
	/** The translated lines, read from --file or stdin. */
	input(): Promise<string>;
}

const seconds = (us: number) => (us / 1e6).toFixed(2);

export async function runCaptions(
	args: readonly string[],
	o: CaptionOptions,
	client: DaemonClient,
	base: string,
): Promise<
	Output | { job: { type: string; params: { [key: string]: Json } } }
> {
	const [sub] = args;
	if (sub === "cues") {
		const doc = (await client.requestOk("GET", base)).doc as VideoDocument;
		const track = translationSource(doc, o.track);
		if (!track)
			throw failure(
				"not_found",
				o.track
					? `no track "${o.track}"`
					: "the document has no 자막 track with words",
				{ next: ["show", "--doc"] },
			);
		const cues = translationCues(doc, track);
		return {
			value: {
				ok: true,
				track_id: track.id,
				language: doc.language ?? null,
				cues,
				next: 'captions add-translation --lang <language> (stdin: [{"segment_id": ..., "text": ...}])',
			},
			human: [
				`track ${track.id} (${cues.length} subtitles${doc.language ? `, ${doc.language}` : ""})`,
				...cues.map(
					(c) =>
						`${c.segment_id}  ${seconds(c.start_us)}-${seconds(c.end_us)}  ${c.text.replaceAll("\n", " / ")}`,
				),
			].join("\n"),
		};
	}
	if (sub === "add-translation") {
		if (!o.lang)
			throw failure("usage", "captions add-translation needs --lang", {
				next: ["captions", "cues"],
			});
		let parsed: unknown;
		try {
			parsed = JSON.parse(await o.input());
		} catch (error) {
			throw failure(
				"bad_json",
				`the translation is not JSON (${safeExternalText(error)}): give [{"segment_id": ..., "text": ...}]`,
				{ next: ["captions", "cues", "--json"] },
			);
		}
		const lines =
			typeof parsed === "object" &&
			parsed !== null &&
			!Array.isArray(parsed) &&
			"lines" in parsed
				? (parsed as { lines: unknown }).lines
				: parsed;
		const a = await client.requestOk("POST", `${base}/apply`, {
			commands: [
				{
					type: "captions.add_translation",
					params: {
						language: o.lang,
						...(o.track ? { track_id: o.track } : {}),
						lines: lines as Json,
					},
				},
			],
			actor: o.actor ?? "ai",
			label: "이중 언어 자막",
			...(o.group ? { group: o.group } : {}),
		});
		return {
			value: a,
			human: `put the ${o.lang} subtitles on 자막 ${o.lang} (revision ${String(a.revision)}); undo takes them back`,
		};
	}
	if (sub === "translate") {
		if (!o.lang)
			throw failure("usage", "captions translate needs --lang", {
				next: ["captions", "cues"],
			});
		return {
			job: {
				type: "captions.translate",
				params: {
					language: o.lang,
					...(o.track ? { track_id: o.track } : {}),
				},
			},
		};
	}
	throw failure(
		"usage",
		`captions: ${sub ? `unknown subcommand "${sub}"` : "needs cues, add-translation or translate"}`,
		{ next: ["--help"] },
	);
}
