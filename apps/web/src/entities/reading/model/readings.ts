// 읽기 (glossary, #2168) as the editor sees it: the readings a script is read through (the project's own over 내 읽기 사전
// over readings.json), the stretches of a line that are read differently (`readingSpans`, the synthesis's own rule),
// and the user's dictionary as the daemon keeps it. The editor draws what core computes and sends the same commands
// the CLI does (`script.set_reading`, `POST /api/readings`).
import type { ScriptReading, VideoDocument } from "@fishcut/core/document";
import {
	mergeReadings,
	type ReadingOverride,
	type ReadingSpan,
	readingLayerOf,
	readingSpans,
	spokenText,
	type UnreadWord,
	unreadWords,
} from "@fishcut/core/providers/readings";
import { spokenLanguageOf } from "@fishcut/core/templates";
import { useEffect, useMemo } from "react";
import { daemon, type UserReading } from "@/shared/api";
import { Store } from "@/shared/lib/store.ts";
import { useStore } from "@/shared/lib/use-store.ts";

/** 내 읽기 사전 as the daemon last said it; `null` until the first answer. */
export const userReadings = new Store<readonly UserReading[] | null>(null);

let loading: Promise<void> | undefined;

/** Reads 내 읽기 사전 once; a failed read leaves it empty (the annotation then shows the project's and the dictionary's). */
export function loadUserReadings(): Promise<void> {
	loading ??= daemon
		.userReadings()
		.then((entries) => userReadings.set(entries))
		.catch(() => userReadings.set([]));
	return loading;
}

/** Sets (or, with `spoken` undefined, removes) a reading of 내 읽기 사전. */
export async function setUserReading(
	language: string,
	written: string,
	spoken: string | undefined,
): Promise<void> {
	userReadings.set(
		await daemon.setUserReading({
			written,
			language,
			...(spoken !== undefined ? { spoken } : {}),
		}),
	);
}

export type ReadingScope = "project" | "user";

/**
 * Where a reading may be set from: "이 영상에만" (a document command, which the remote address may send) and "사전에 추가"
 * (`POST /api/readings`, which the daemon takes on the Mac only, so the remote address does not offer it). The scope the
 * editor starts on is the layer the word is read from (a word of 내 읽기 사전 starts on it where it can be changed).
 */
export function readingScopes(input: {
	remote: boolean;
	canProject: boolean;
	layer: "project" | "user" | "dictionary" | undefined;
}): { scopes: ReadingScope[]; initial: ReadingScope } {
	const scopes: ReadingScope[] = [];
	if (input.canProject) scopes.push("project");
	if (!input.remote) scopes.push("user");
	const initial =
		input.layer === "user" && scopes.includes("user")
			? "user"
			: (scopes[0] ?? "project");
	return { scopes, initial };
}

export type ReadingLayer = "project" | "user" | "dictionary";

export interface ScriptReadings {
	/** The language the script is read in (the narration job's default). */
	readonly language: string;
	/** The stretches of `text` that are read differently. */
	spansOf(text: string): ReadingSpan[];
	/** What the voice model is given for `text`. */
	spokenOf(text: string): string;
	/** The Latin-letter words of `text` that no reading covers: a Korean voice would be given them as letters (#2193). */
	unreadOf(text: string): UnreadWord[];
	/** Which layer a written form is read from, if a layer names it (a number rule names none). */
	layerOf(written: string): ReadingLayer | undefined;
	/** This video's readings. */
	readonly project: readonly ScriptReading[];
	/** My dictionary's readings of this language. */
	readonly user: readonly ReadingOverride[];
}

/**
 * The readings of a document's script (the project's and mine over readings.json). The dictionary is built once per
 * change of either layer; `spansOf` and `spokenOf` are the same `readingSpans` and `spokenText` the synthesis uses.
 */
export function useScriptReadings(
	doc: Pick<VideoDocument, "language" | "style" | "script">,
): ScriptReadings {
	const mine = useStore(userReadings);
	useEffect(() => {
		void loadUserReadings();
	}, []);
	const language = spokenLanguageOf(doc);
	const project = doc.script.readings;
	return useMemo(() => {
		const projectList = project ?? [];
		const user = (mine ?? [])
			.filter((e) => e.language === language)
			.map((e) => ({ written: e.written, spoken: e.spoken }));
		const overrides = { project: projectList, user };
		const dictionary = mergeReadings(language, overrides);
		return {
			language,
			spansOf: (text) => readingSpans(text, language, dictionary),
			spokenOf: (text) => spokenText(text, language, dictionary),
			unreadOf: (text) => unreadWords(text, language, dictionary),
			layerOf: (written) => readingLayerOf(written, language, overrides),
			project: projectList,
			user,
		};
	}, [language, project, mine]);
}
