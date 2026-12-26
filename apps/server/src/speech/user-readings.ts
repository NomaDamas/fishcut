// 내 읽기 사전 (glossary, #2168): the readings a person sets for every video, over the repository's reading dictionary
// (`packages/core/providers/speech/readings.json`, domain data this repository owns and the installed app cannot
// write). One JSON file in the daemon data folder, `<data>/readings.json`, with the entries of the repository file's
// shape (written, language, spoken); the screen, the CLI and the narration job read this one store. It is not in
// any project's undo history: a change here reaches every video the next time its narration is made.
//   GET  /api/readings   {entries: [{written, language, spoken}]}
//   POST /api/readings   {written, language, spoken?}: sets the reading (the same written form and language is replaced);
//                        without spoken it removes it. The answer is the whole list.
import {
	existsSync,
	mkdirSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import {
	checkReadingOverrides,
	type ReadingOverride,
	writtenKey,
} from "@fishcut/core/providers/readings";
import { badParams } from "../errors.ts";

export const USER_READINGS_SCHEMA = "fishcut.user-readings";
const LANGUAGE = /^[a-z]{2,3}$/;

export interface UserReading {
	readonly written: string;
	readonly language: string;
	readonly spoken: string;
}

type Body = { readonly [key: string]: unknown };

export class UserReadingStore {
	readonly file: string;

	constructor(dataDir: string) {
		this.file = join(dataDir, "readings.json");
	}

	list(): UserReading[] {
		if (!existsSync(this.file)) return [];
		try {
			const raw = JSON.parse(readFileSync(this.file, "utf8")) as {
				schema?: unknown;
				entries?: unknown;
			};
			if (raw.schema !== USER_READINGS_SCHEMA || !Array.isArray(raw.entries))
				return [];
			return raw.entries.filter(
				(e): e is UserReading =>
					typeof e === "object" &&
					e !== null &&
					typeof (e as UserReading).written === "string" &&
					typeof (e as UserReading).spoken === "string" &&
					LANGUAGE.test(String((e as UserReading).language)),
			);
		} catch {
			// a file someone broke by hand is left alone and counts as empty
			return [];
		}
	}

	/** The user's readings of one language, in the shape the dictionary merge takes. */
	of(language: string): ReadingOverride[] {
		return this.list()
			.filter((e) => e.language === language)
			.map((e) => ({ written: e.written, spoken: e.spoken }));
	}

	set(body: Body): UserReading[] {
		for (const key of Object.keys(body))
			if (!["written", "language", "spoken"].includes(key))
				throw badParams(`unknown field "${key}"`);
		const language = String(body.language ?? "");
		if (!LANGUAGE.test(language))
			throw badParams("language must be a code like ko");
		const checked = checkReadingOverrides(
			[
				{
					written: body.written,
					spoken: body.spoken === undefined ? "-" : body.spoken,
				},
			],
			"reading",
		);
		if (!checked.ok) throw badParams(checked.message);
		const written = checked.list[0]?.written ?? "";
		const spoken =
			body.spoken === undefined ? undefined : checked.list[0]?.spoken;
		const key = writtenKey(written);
		const rest = this.list().filter(
			(e) => !(e.language === language && writtenKey(e.written) === key),
		);
		const next =
			spoken === undefined ? rest : [...rest, { written, language, spoken }];
		this.#write(next);
		return next;
	}

	#write(entries: readonly UserReading[]): void {
		mkdirSync(dirname(this.file), { recursive: true });
		if (entries.length === 0) {
			rmSync(this.file, { force: true });
			return;
		}
		const tmp = `${this.file}.${process.pid}.tmp`;
		writeFileSync(
			tmp,
			`${JSON.stringify({ schema: USER_READINGS_SCHEMA, entries }, null, "\t")}\n`,
		);
		renameSync(tmp, this.file);
	}
}

/** Answers the 내 읽기 사전 routes; undefined when the path is not one of them. */
export async function userReadingRoute(
	method: string,
	parts: readonly string[],
	body: () => Promise<Body>,
	store: UserReadingStore,
): Promise<{ [key: string]: unknown } | undefined> {
	if (parts[0] !== "api" || parts[1] !== "readings" || parts.length !== 2)
		return undefined;
	if (method === "GET") return { entries: store.list() };
	if (method === "POST") return { entries: store.set(await body()) };
	return undefined;
}
