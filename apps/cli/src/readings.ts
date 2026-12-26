// `readings` (glossary 읽기, 이 영상의 읽기, 내 읽기 사전, #2168): how the voice model is given the script's words. The
// editor shows the same list as 덧붙인 읽기 above the script lines and edits it the same two ways:
//   readings [show]                       per script line: the text, the spoken text, each stretch read differently
//                                         with its source (dictionary, user, project; the rule is the synthesis's `spokenText`)
//                                         and the Latin-letter words that have no reading (`unread`)
//   readings check                        the Latin-letter words of the script that no reading covers, once per word with its
//                                         lines; exit 2 when there are any (`speech synthesize` stops on the same words)
//   readings list                         the readings of this project and the user's dictionary
//   readings set <written> <spoken> [--user] [--lang ko]
//                                         this video's reading (script.set_reading, one history entry), or with --user
//                                         the user's dictionary for the language (the data folder's readings.json)
//   readings remove <written> [--user] [--lang ko]
// `speech synthesize` reads through these; only the lines whose spoken text changed are synthesized again. A Korean line
// with a Latin-letter word that has no reading does not get synthesized (#2193): the script keeps the original spelling
// of a name (Strategy, Michael Saylor) and each video's readings are the Korean the voice is given for it.
import type { VideoDocument } from "@fishcut/core/document";
import {
	mergeReadings,
	type ReadingOverride,
	readingLayerOf,
	readingSpans,
	spokenText,
	summarizeUnread,
	unreadWords,
} from "@fishcut/core/providers/readings";
import { spokenLanguageOf } from "@fishcut/core/templates";
import { type DaemonClient, failure } from "./client.ts";
import type { Output } from "./review.ts";

export interface ReadingsOptions {
	user?: boolean;
	lang?: string;
	actor?: string;
	group?: string;
	/** Opens the project (`--project`, default the current folder) and returns its API base. */
	project(): Promise<string>;
}

interface UserEntry {
	written: string;
	language: string;
	spoken: string;
}

const userOf = async (client: DaemonClient, language: string) =>
	(
		((await client.requestOk("GET", "/api/readings")).entries ??
			[]) as UserEntry[]
	)
		.filter((e) => e.language === language)
		.map((e): ReadingOverride => ({ written: e.written, spoken: e.spoken }));

export async function runReadings(
	args: readonly string[],
	o: ReadingsOptions,
	client: DaemonClient,
): Promise<Output> {
	const [sub = "show", written, spoken] = args;
	const base = await o.project();
	const doc = (await client.requestOk("GET", base)).doc as VideoDocument;
	const language = o.lang ?? spokenLanguageOf(doc);
	if (sub === "show" || sub === "list") {
		const user = await userOf(client, language);
		const project = doc.script.readings ?? [];
		if (sub === "list")
			return {
				value: { language, project, user },
				human: [
					`language ${language}`,
					`this video (${project.length}):`,
					...project.map((r) => `  ${r.written} -> ${r.spoken}`),
					`my dictionary (${user.length}):`,
					...user.map((r) => `  ${r.written} -> ${r.spoken}`),
				].join("\n"),
			};
		const overrides = { project, user };
		const dict = mergeReadings(language, overrides);
		const lines = doc.script.lines.map((l) => ({
			id: l.id,
			text: l.text,
			spoken: spokenText(l.text, language, dict),
			readings: readingSpans(l.text, language, dict).map((s) => ({
				written: s.written,
				spoken: s.spoken,
				source: readingLayerOf(s.written, language, overrides) ?? "rule",
			})),
			unread: unreadWords(l.text, language, dict).map((w) => w.written),
		}));
		return {
			value: { language, lines },
			human: [
				`language ${language}`,
				...lines.flatMap((l) => [
					`${l.id}  ${l.text}`,
					...(l.readings.length > 0
						? [
								`    ${l.spoken}`,
								...l.readings.map(
									(r) => `    ${r.written} -> ${r.spoken}  (${r.source})`,
								),
							]
						: []),
					...l.unread.map((w) => `    ${w} -> (no reading)`),
				]),
			].join("\n"),
		};
	}
	if (sub === "check") {
		const dict = mergeReadings(language, {
			project: doc.script.readings ?? [],
			user: await userOf(client, language),
		});
		const words = summarizeUnread(doc.script.lines, language, dict);
		return {
			value: {
				language,
				ok: words.length === 0,
				words: words.map((w) => ({ written: w.written, lines: [...w.lines] })),
			},
			human:
				words.length === 0
					? `language ${language}: every Latin-letter word has a reading`
					: [
							`language ${language}: ${words.length} Latin-letter word(s) have no reading`,
							...words.map((w) => `  ${w.written}  (${w.lines.join(", ")})`),
							'set each: readings set "<written>" "<spoken>"  (a word the voice may say as it is: readings set <word> <word>)',
						].join("\n"),
			code: words.length === 0 ? 0 : 2,
		};
	}
	if (sub === "set" || sub === "remove") {
		if (!written || (sub === "set" && !spoken))
			throw failure(
				"usage",
				sub === "set"
					? "readings set needs <written> <spoken>"
					: "readings remove needs <written>",
				{ next: ["readings", "--help"] },
			);
		if (o.user) {
			const a = await client.requestOk("POST", "/api/readings", {
				written,
				language,
				...(sub === "set" ? { spoken } : {}),
			});
			return {
				value: a,
				human:
					sub === "set"
						? `my dictionary (${language}): ${written} -> ${spoken}`
						: `removed ${written} from my dictionary (${language})`,
			};
		}
		const a = await client.requestOk("POST", `${base}/apply`, {
			commands: [
				{
					type: "script.set_reading",
					params: { written, ...(sub === "set" ? { spoken } : {}) },
				},
			],
			actor: o.actor ?? "ai",
			label: "읽기",
			...(o.group ? { group: o.group } : {}),
		});
		return {
			value: a,
			human:
				sub === "set"
					? `this video: ${written} -> ${spoken} (revision ${String(a.revision)})`
					: `removed ${written} from this video (revision ${String(a.revision)})`,
		};
	}
	throw failure("usage", `readings: unknown subcommand "${sub}"`, {
		next: ["--help"],
	});
}
