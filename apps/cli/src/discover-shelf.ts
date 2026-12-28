// `discover shelf` (#2827): the 레퍼런스 보관함 as text and as JSON. The daemon matches the list (`GET /api/discover/shelf`);
// the command keeps a state or a service of it, orders it and cuts it. It judges nothing of its own.

import {
	filterShelf,
	type MadeVideo,
	SHELF_PLATFORM_NAMES,
	SHELF_PLATFORMS,
	SHELF_SORTS,
	SHELF_STATES,
	type ShelfEntry,
	type ShelfPlatform,
	type ShelfSort,
	type ShelfState,
} from "@fishcut/core/discovery/shelf";
import { CliFailure, type DaemonClient, failure } from "./client.ts";
import { day, short } from "./publish-report.ts";

/** References listed unless `--limit` says otherwise. */
export const SHELF_LIMIT = 20;
/** Options a person could take for a filter of this list; here they would be ignored in silence. */
const NOT_OF_THE_SHELF = [
	"params",
	"period",
	"style",
	"file",
	"channel",
	"days",
	"tone",
	"video",
	"thumbnail",
	"tiktok-oembed",
] as const;

export interface ShelfQuestion {
	readonly state?: ShelfState;
	readonly platform?: ShelfPlatform;
	readonly sort: ShelfSort;
	readonly limit: number;
}

export interface ShelfAnswer {
	ok: true;
	/** How many references match, and how many of them are listed. */
	total: number;
	shown: number;
	entries: ShelfEntry[];
}

const usage = (message: string) =>
	failure("usage", message, { next: ["discover", "shelf"] });

/** The typed options and arguments, checked before the daemon is asked. */
export function shelfQuestion(
	values: Readonly<Record<string, unknown>>,
	rest: readonly string[],
): ShelfQuestion {
	if (rest.length)
		throw usage(
			"discover shelf takes no argument: --state, --sort, --platform and --limit narrow it",
		);
	const extra = NOT_OF_THE_SHELF.find((name) => values[name] !== undefined);
	if (extra) throw usage(`--${extra} is not an option of discover shelf`);
	const oneOf = <T extends string>(
		name: string,
		all: readonly T[],
		said: string,
	): T | undefined => {
		const value = values[name];
		if (value === undefined) return undefined;
		const found = all.find((one) => one === value);
		if (!found) throw usage(`--${name} is ${said}`);
		return found;
	};
	const state = oneOf("state", SHELF_STATES, "unused, unposted or posted");
	const sort = oneOf("sort", SHELF_SORTS, "added or views");
	const platform = oneOf(
		"platform",
		SHELF_PLATFORMS,
		`one of: ${SHELF_PLATFORMS.join(", ")}`,
	);
	const { limit } = values;
	if (limit !== undefined && !/^[1-9]\d{0,3}$/.test(String(limit)))
		throw usage("--limit is a whole number from 1");
	return {
		...(state ? { state } : {}),
		...(platform ? { platform } : {}),
		sort: sort ?? "added",
		limit: limit === undefined ? SHELF_LIMIT : Number(limit),
	};
}

export function shelfAnswer(
	entries: readonly ShelfEntry[],
	question: ShelfQuestion,
): ShelfAnswer {
	const kept = filterShelf(entries, question);
	const listed = kept.slice(0, question.limit);
	return {
		ok: true,
		total: kept.length,
		shown: listed.length,
		entries: listed,
	};
}

function madeLine(video: MadeVideo): string {
	const said = video.posted ? `views ${video.views ?? "?"}` : "아직 안 올림";
	// the Korean words are as wide on a terminal as the column the numbers are padded to
	return `  ${video.posted ? said.padEnd(12) : said}  ${short(video.title, 60)}`;
}

function entryLine(entry: ShelfEntry): string {
	return [
		entry.added_at ? day(entry.added_at) : "-",
		entry.platform ? SHELF_PLATFORM_NAMES[entry.platform] : "",
		short(entry.creator ?? "", 30),
		short(entry.title ?? "", 60),
		// a saved candidate whose video is gone has no link left, and its id is what the other commands take
		entry.url ? short(entry.url, 2100) : `(${entry.id})`,
	]
		.filter(Boolean)
		.join("  ");
}

/** The answer as a person reads it in a terminal. */
export function shelfText(
	answer: ShelfAnswer,
	question: ShelfQuestion,
): string {
	return [
		[
			"References",
			...(question.state ? [`state ${question.state}`] : []),
			...(question.platform ? [SHELF_PLATFORM_NAMES[question.platform]] : []),
			question.sort === "views" ? "most views first" : "newest added first",
		].join(", "),
		...answer.entries.flatMap((entry) => [
			entryLine(entry),
			...entry.made.map(madeLine),
		]),
		answer.shown < answer.total
			? `showing ${answer.shown} of ${answer.total} references (--limit N for more)`
			: `${answer.total} references`,
	].join("\n");
}

export async function runDiscoverShelf(
	values: Readonly<Record<string, unknown>>,
	rest: readonly string[],
	client: DaemonClient,
): Promise<{ value: ShelfAnswer; human: string }> {
	const question = shelfQuestion(values, rest);
	const answer = await client.request("GET", "/api/discover/shelf");
	if (!answer.ok) throw new CliFailure(answer.error);
	const value = shelfAnswer(
		(answer as unknown as { entries: ShelfEntry[] }).entries,
		question,
	);
	return { value, human: shelfText(value, question) };
}
