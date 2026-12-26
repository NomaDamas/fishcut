// `discover browse`, `discover post` and `discover words` (#2837): 둘러보기 and 적어 둔 말 as text and as JSON. The daemon
// puts the list together (`GET /api/discover/browse`, one row of it at `.../row`); the command checks what was typed,
// asks and prints.

import {
	BROWSE_DAYS,
	BROWSE_LIMITS,
	BROWSE_SORTS,
	type BrowsePage,
	type BrowsePost,
	type BrowseRow,
} from "@fishcut/core/discovery/browse";
import {
	DATASET_PLATFORM_NAMES,
	DATASET_PLATFORMS,
	type DatasetPlatform,
} from "@fishcut/core/discovery/dataset";
import { CliFailure, type DaemonClient, failure } from "./client.ts";
import { day, short } from "./publish-report.ts";

type Values = Readonly<Record<string, unknown>>;

/** Options a person could take for this list's; here they would be ignored in silence. */
const NOT_OF_THE_LIST = [
	"params",
	"period",
	"style",
	"file",
	"channel",
	"tone",
	"video",
	"thumbnail",
	"tiktok-oembed",
	"offset",
	"group",
] as const;
const FILTERS = [
	"word",
	"follow",
	"q",
	"creator",
	"platform",
	"days",
	"sort",
	"limit",
] as const;

export function browseAsk(
	values: Values,
	rest: readonly string[],
): { path: string } {
	const usage = (message: string) =>
		failure("usage", message, { next: ["discover", "browse"] });
	if (rest.length)
		throw usage(
			"discover browse takes no argument: --word, --follow, --q, --creator, --platform, --days, --sort and --limit narrow it",
		);
	const extra = NOT_OF_THE_LIST.find((name) => values[name] !== undefined);
	if (extra) throw usage(`--${extra} is not an option of discover browse`);
	const oneOf = (name: string, all: readonly string[]) => {
		const value = values[name];
		if (value === undefined) return;
		if (!all.includes(String(value)))
			throw usage(`--${name} is one of: ${all.join(", ")}`);
		params.set(name, String(value));
	};
	const params = new URLSearchParams();
	const { word, follow, limit } = values;
	if (word !== undefined && follow)
		throw usage("--word and --follow are two lists: give one");
	if (follow) params.set("group", "follow");
	if (word !== undefined) {
		params.set("group", "word");
		params.set("word", String(word));
	}
	for (const name of ["q", "creator"])
		if (values[name] !== undefined) params.set(name, String(values[name]));
	oneOf("platform", DATASET_PLATFORMS);
	oneOf("days", BROWSE_DAYS.map(String));
	oneOf("sort", BROWSE_SORTS);
	if (limit !== undefined) {
		if (
			!/^[1-9]\d{0,2}$/.test(String(limit)) ||
			Number(limit) > BROWSE_LIMITS.max
		)
			throw usage(`--limit is a whole number from 1 to ${BROWSE_LIMITS.max}`);
		params.set("limit", String(limit));
	}
	const query = params.toString();
	return { path: `/api/discover/browse${query ? `?${query}` : ""}` };
}

/** The number as it is told: an 외부 관측 says whose it is, so it is not read as the service's. */
function reactionText({ reaction }: BrowseRow): string {
	if (!reaction) return "-";
	const said = `${reaction.unit} ${reaction.count}`;
	const who = short(reaction.source, 40);
	return reaction.external ? `${said} (외부 관측${who && `: ${who}`})` : said;
}

function rowLine(row: BrowseRow): string {
	return [
		row.published_at ? day(row.published_at) : "-",
		DATASET_PLATFORM_NAMES[row.platform],
		short(row.creator ?? "", 30),
		reactionText(row),
		// a title nobody gave is the link, told once
		row.title === row.url ? "" : short(row.title, 60),
		// a row without a link is told by its id
		row.url ? short(row.url, 2100) : `(${row.id})`,
		row.saved ? "보관함에 있음" : "",
	]
		.filter(Boolean)
		.join("  ");
}

/** The page as a person reads it in a terminal. */
export function browseText(page: BrowsePage, values: Values): string {
	const { word, follow, q, creator, platform, days, sort } = values;
	const heading = [
		"Posts",
		...(follow ? ["followed accounts"] : []),
		...(word !== undefined ? [`saved word ${word}`] : []),
		...(q !== undefined ? [`search ${q}`] : []),
		...(creator !== undefined ? [`by ${creator}`] : []),
		...(platform ? [DATASET_PLATFORM_NAMES[platform as DatasetPlatform]] : []),
		...(days !== undefined ? [`last ${days} days`] : []),
		sort === "newest" ? "newest first" : "most reaction first",
	].join(", ");
	const cut = page.rows.length < page.total;
	const count = cut
		? `showing ${page.rows.length} of ${page.total} posts`
		: `${page.total} posts`;
	const first =
		page.first > 0 && page.first < page.total
			? `, the first ${page.first} from followed accounts and saved words`
			: "";
	const more = cut ? ` (--limit N, at most ${BROWSE_LIMITS.max})` : "";
	return [
		short(heading, 500),
		...page.rows.map(rowLine),
		`${count}${first}${more}`,
	].join("\n");
}

export function postAsk(
	values: Values,
	rest: readonly string[],
): { path: string } {
	const usage = (message: string) =>
		failure("usage", message, { next: ["discover", "browse"] });
	const extra = [...NOT_OF_THE_LIST, ...FILTERS].find(
		(name) => values[name] !== undefined,
	);
	if (extra) throw usage(`--${extra} is not an option of discover post`);
	const [id, ...more] = rest;
	if (!id || more.length)
		throw usage("discover post <id> takes one id of discover browse");
	return {
		path: `/api/discover/browse/row?${new URLSearchParams({ id })}`,
	};
}

/** The row's line as the list prints it, then its whole text. */
export function postText(post: BrowsePost): string {
	return [rowLine(post), ...(post.text ? [post.text] : [])].join("\n\n");
}

export function wordsAsk(
	values: Values,
	rest: readonly string[],
): {
	method: "GET" | "POST";
	path: string;
	body?: { text: string };
} {
	const usage = (message: string) =>
		failure("usage", message, { next: ["discover", "words"] });
	const extra = [...NOT_OF_THE_LIST, ...FILTERS].find(
		(name) => values[name] !== undefined,
	);
	if (extra) throw usage(`--${extra} is not an option of discover words`);
	const [verb, text, ...more] = rest;
	if (verb === undefined) return { method: "GET", path: "/api/discover/words" };
	if (
		(verb !== "add" && verb !== "remove") ||
		text === undefined ||
		more.length
	)
		throw usage(
			"discover words, discover words add <word> or discover words remove <word> (quote a word with spaces)",
		);
	return {
		method: "POST",
		path: `/api/discover/words${verb === "remove" ? "/remove" : ""}`,
		body: { text },
	};
}

export const wordsText = (words: readonly string[]): string =>
	words.length
		? words.map((word) => short(word, 100)).join("\n")
		: "no saved words";

export async function runDiscoverBrowse(
	values: Values,
	rest: readonly string[],
	client: DaemonClient,
): Promise<{ value: unknown; human: string }> {
	const answer = await client.request("GET", browseAsk(values, rest).path);
	if (!answer.ok) throw new CliFailure(answer.error);
	return {
		value: answer,
		human: browseText(answer as unknown as BrowsePage, values),
	};
}

export async function runDiscoverPost(
	values: Values,
	rest: readonly string[],
	client: DaemonClient,
): Promise<{ value: unknown; human: string }> {
	const answer = await client.request("GET", postAsk(values, rest).path);
	if (!answer.ok) throw new CliFailure(answer.error);
	return {
		value: answer,
		human: postText(answer as unknown as BrowsePost),
	};
}

export async function runDiscoverWords(
	values: Values,
	rest: readonly string[],
	client: DaemonClient,
): Promise<{ value: unknown; human: string }> {
	const ask = wordsAsk(values, rest);
	const answer = await client.request(ask.method, ask.path, ask.body);
	if (!answer.ok) throw new CliFailure(answer.error);
	return {
		value: answer,
		human: wordsText((answer as unknown as { words: string[] }).words),
	};
}
