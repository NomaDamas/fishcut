// 둘러보기 (glossary, #2837): what was already received as one list: the candidates of the followed accounts and of the
// kept searches, and the rows of the installed datasets. One post is one row under the shelf's id, the candidate's
// values first. Pure: no `node:` import and no clock; the caller reads the stores and gives the hash and the time.

import { sourceLine } from "../templates/source-video.ts";
import {
	DATASET_PLATFORMS,
	type DatasetIndex,
	type DatasetMetrics,
	type DatasetPlatform,
	type DatasetRow,
	datasetPicture,
	datasetRowSummary,
} from "./dataset.ts";
import { numbersSource } from "./follow.ts";
import {
	type DiscoveryCandidateView,
	type DiscoveryPreview,
	discoveryIdOfUrl,
} from "./index.ts";
import { shelfLink } from "./shelf.ts";

export const BROWSE_GROUPS = ["all", "follow", "word"] as const;
export type BrowseGroup = (typeof BROWSE_GROUPS)[number];
export const BROWSE_SORTS = ["reaction", "newest"] as const;
export type BrowseSort = (typeof BROWSE_SORTS)[number];
export const BROWSE_DAYS = [7, 30, 90] as const;
/** `words` also bounds the bit mask a post keeps its saved words in. */
export const BROWSE_LIMITS = {
	page: 24,
	max: 100,
	words: 20,
	word: 40,
	text: 200,
} as const;

export class BrowseError extends Error {
	constructor(
		readonly code: "bad_params" | "words_full",
		message: string,
	) {
		super(message);
	}
}

export interface BrowseReaction {
	count: number;
	unit: "views" | "upvotes" | "likes";
	observed_at: string;
	/** True for an 외부 관측: not a number a service gave (`numbersSource`; every dataset's is one). */
	external: boolean;
	/** The provider's id, or the name the external observation gives itself. */
	source: string;
}
type NumbersSource = Pick<BrowseReaction, "external" | "source">;

export interface BrowseRow {
	/** The shelf's id of the link; a dataset row without one is `dataset:<dataset>:<row>`. */
	id: string;
	platform: DatasetPlatform;
	url: string | null;
	/** The account or the community. */
	creator: string | null;
	/** A video's title, a post's first words. */
	title: string;
	published_at: string | null;
	/** Null when nobody saw a number, never 0. */
	reaction: BrowseReaction | null;
	preview?: DiscoveryPreview;
	/** Why it comes first; absent when neither is so. */
	first?: { follow?: true; words?: string[] };
	/** It is in the 레퍼런스 보관함. */
	saved: boolean;
	/** The daemon holds a candidate under this id: saving it needs no dataset. */
	candidate?: true;
	/** The dataset row it came from, for saving it and asking for its picture. */
	dataset?: { id: string; row: string };
	/** 영상 분석 opens this link. */
	video: boolean;
}

/**
 * What an id of 둘러보기 may hold: `<platform>:<source id>`, `link:<hex>` or `dataset:<dataset>:<row>`. Only such an id
 * goes into words a model reads and into `discover post`: a candidate's is text a store file holds.
 */
export const BROWSE_ID = /^[a-z]+:[\w.:-]{1,200}$/;

/** One row read by its id: the row with the whole body a dataset holds. A candidate holds none, so its is empty. */
export interface BrowsePost extends BrowseRow {
	text: string;
}

export interface BrowsePage {
	rows: BrowseRow[];
	offset: number;
	limit: number;
	/** After filtering. The first `first` are of the followed accounts and the saved words. */
	total: number;
	first: number;
	/** What each button would show, the other filters as they are. */
	groups: {
		all: number;
		follow: number;
		words: { word: string; count: number }[];
	};
	platforms: { id: DatasetPlatform; count: number }[];
}

export interface BrowseQuery {
	group: BrowseGroup;
	/** One of the saved words, with `group` `word`. */
	word: string | null;
	q: string | null;
	creator: string | null;
	platform: DatasetPlatform | null;
	days: number | null;
	sort: BrowseSort;
	offset: number;
	limit: number;
}

export interface BrowseCandidate {
	/** As it may be answered now: API data past its 30 days already cleared. */
	candidate: DiscoveryCandidateView;
	/** A followed account read it, or a kept search holds it. Else it is listed only as a dataset's post. */
	gathered: boolean;
	follow: boolean;
	/** The words of the kept searches that hold it. */
	queries: readonly string[];
}

export interface BrowseDataset {
	index: DatasetIndex;
	/** The address of the picture stored for a row, or null. */
	picture(rowId: string): string | null;
}

export interface BrowseInput {
	candidates: readonly BrowseCandidate[];
	datasets: readonly BrowseDataset[];
	/** The saved words. */
	words: readonly string[];
	/** The shelf's ids of the references the person's videos hold. */
	references: ReadonlySet<string>;
	/** SHA-256 of a text, in hex. */
	hash: (text: string) => string;
	now: number;
}

const DAY_MS = 86_400_000;

/** Two texts that differ only in case, composition or runs of space are one. */
const normal = (text: string): string =>
	text.normalize("NFC").toLowerCase().replace(/\s+/gu, " ").trim();
const termsOf = (text: string): string[] =>
	normal(text).split(" ").filter(Boolean);
/** A search's words as they compare with a saved word: a tag's `#` does not tell them apart. */
const asSearch = (text: string): string => normal(text).replace(/^# ?/, "");

const WORD_CHARACTER = /[\p{Script=Latin}\p{N}]/u;
/** A Latin or number term matches only where a word starts (`cut`, not `haircut`); any other, Hangul too, anywhere. */
function holds(text: string, term: string): boolean {
	if (!WORD_CHARACTER.test(term.charAt(0))) return text.includes(term);
	for (let at = text.indexOf(term); at !== -1; at = text.indexOf(term, at + 1))
		if (at === 0 || !WORD_CHARACTER.test(text.charAt(at - 1))) return true;
	return false;
}
const holdsAll = (text: string, terms: readonly string[]): boolean =>
	terms.every((term) => holds(text, term));

/** A saved word as it is kept: one line of at most 40 characters, or undefined. */
export function browseWord(value: unknown): string | undefined {
	const word = sourceLine(value)?.replace(/\s+/gu, " ").normalize("NFC");
	return word && Array.from(word).length <= BROWSE_LIMITS.word
		? word
		: undefined;
}

/** The saved words of a stored value: what does not read is dropped, the rest kept. */
export function readBrowseWords(value: unknown): string[] {
	const words = new Map<string, string>();
	for (const item of Array.isArray(value) ? value : []) {
		const word = browseWord(item);
		if (word && !words.has(normal(word))) words.set(normal(word), word);
	}
	return [...words.values()].slice(0, BROWSE_LIMITS.words);
}

export function withWord(words: readonly string[], text: unknown): string[] {
	const word = browseWord(text);
	if (!word)
		throw new BrowseError(
			"bad_params",
			`a word is 1 to ${BROWSE_LIMITS.word} characters`,
		);
	if (words.some((kept) => normal(kept) === normal(word))) return [...words];
	if (words.length >= BROWSE_LIMITS.words)
		throw new BrowseError(
			"words_full",
			`at most ${BROWSE_LIMITS.words} words are kept; remove one first`,
		);
	return [...words, word];
}

export function withoutWord(words: readonly string[], text: string): string[] {
	const gone = normal(text);
	return words.filter((word) => normal(word) !== gone);
}

function wrong(message: string): never {
	throw new BrowseError("bad_params", message);
}

/** The query of a request, checked. An empty value counts as absent; an unknown one is refused. */
export function browseQuery(
	params: URLSearchParams,
	words: readonly string[],
): BrowseQuery {
	const get = (key: string) => params.get(key)?.trim() || undefined;
	const one = <T extends string>(
		key: string,
		list: readonly T[],
	): T | undefined => {
		const value = get(key);
		if (value === undefined) return undefined;
		return (list as readonly string[]).includes(value)
			? (value as T)
			: wrong(`${key} must be one of ${list.join(", ")}`);
	};
	const whole = (key: string, fallback: number, min: number, max: number) => {
		const value = get(key);
		if (value === undefined) return fallback;
		const n = Number(value);
		return Number.isInteger(n) && n >= min && n <= max
			? n
			: wrong(`${key} must be a whole number from ${min} to ${max}`);
	};
	const line = (key: string) => {
		const value = get(key);
		if (value !== undefined && value.length > BROWSE_LIMITS.text)
			wrong(`${key} is at most ${BROWSE_LIMITS.text} characters`);
		return value ?? null;
	};
	const group = one("group", BROWSE_GROUPS) ?? "all";
	const asked = get("word");
	if (group !== "word" && asked !== undefined)
		wrong("word goes with group=word");
	const word =
		group === "word"
			? (words.find((kept) => normal(kept) === normal(asked ?? "")) ??
				wrong("group=word takes one of the saved words as word"))
			: null;
	const days = one("days", BROWSE_DAYS.map(String));
	return {
		group,
		word,
		q: line("q"),
		creator: line("creator"),
		platform: one("platform", DATASET_PLATFORMS) ?? null,
		days: days === undefined ? null : Number(days),
		sort: one("sort", BROWSE_SORTS) ?? "reaction",
		offset: whole("offset", 0, 0, 10_000_000),
		limit: whole("limit", BROWSE_LIMITS.page, 1, BROWSE_LIMITS.max),
	};
}

/** One post as the filters and the order need it. */
interface Item {
	id: string;
	platform: DatasetPlatform;
	publishedMs: number | null;
	reaction: BrowseReaction | null;
	/** `normal` of what it can be found by. */
	text: string;
	creators: readonly string[];
	/** Bit i: the saved word i is its. */
	words: number;
	follow: boolean;
	queries?: ReadonlySet<string>;
	candidate?: DiscoveryCandidateView;
	data?: { dataset: string; row: DatasetRow; url: string | null };
}

/**
 * Views, else upvotes, else likes. One observation: the count, the time it was seen and who saw it stay together.
 */
function reactionOf(
	metrics: Partial<Pick<DatasetMetrics, "views" | "upvotes" | "likes">>,
	observed_at: string,
	seen: NumbersSource,
): BrowseReaction | null {
	for (const unit of ["views", "upvotes", "likes"] as const) {
		const count = metrics[unit];
		if (typeof count === "number") return { count, unit, observed_at, ...seen };
	}
	return null;
}

function candidateReaction(
	candidate: DiscoveryCandidateView,
): BrowseReaction | null {
	const { metrics, evidence, external } = candidate;
	// what an observation names itself is text from outside
	const named = ({ external, source }: NumbersSource): NumbersSource => ({
		external,
		source: sourceLine(source) ?? "",
	});
	return (
		reactionOf(
			metrics,
			metrics.observed_at ?? evidence.observed_at,
			named(numbersSource(candidate)),
		) ??
		(external
			? reactionOf(
					external.metrics,
					external.metrics.observed_at ?? external.evidence.observed_at,
					named({ external: true, source: external.evidence.source }),
				)
			: null)
	);
}

/** Bit i for each of `words` (given as its terms) that `text` holds. */
const wordsIn = (text: string, words: readonly (readonly string[])[]): number =>
	words.reduce(
		(mask, terms, i) => (holdsAll(text, terms) ? mask | (1 << i) : mask),
		0,
	);

// A dataset has tens of thousands of rows: what does not depend on the request is read once per loaded index (and goes
// with it), and which saved words each row holds once per list of words.
const rowsRead = new WeakMap<DatasetIndex, { words: string; items: Item[] }>();

function rowItems(
	index: DatasetIndex,
	words: readonly (readonly string[])[],
	hash: BrowseInput["hash"],
): readonly Item[] {
	let read = rowsRead.get(index);
	if (!read) {
		const { id, source } = index.manifest;
		const seen = { external: true, source: sourceLine(source.name) ?? "" };
		read = {
			words: JSON.stringify([]),
			items: index.rows.map((row, i) => {
				const link = row.url === null ? undefined : shelfLink(row.url, hash);
				return {
					id: link?.id ?? `dataset:${id}:${row.id}`,
					platform: row.platform,
					publishedMs: index.published[i] ?? null,
					reaction: reactionOf(row.metrics, source.collected_at, seen),
					text: normal(
						`${row.text} ${row.author ?? ""} ${row.community ?? ""}`,
					),
					creators: [row.author, row.community].flatMap((name) =>
						name ? [normal(name)] : [],
					),
					words: 0,
					follow: false,
					data: { dataset: id, row, url: link?.url ?? row.url },
				};
			}),
		};
		rowsRead.set(index, read);
	}
	const key = JSON.stringify(words);
	if (read.words !== key) {
		for (const item of read.items) item.words = wordsIn(item.text, words);
		read.words = key;
	}
	return read.items;
}

/** A candidate as a post, without its saved words: those are told after a dataset's text is added. */
function candidateItem({ candidate, follow, queries }: BrowseCandidate): Item {
	// a title nobody gave is the link itself
	const title = candidate.title === candidate.url ? "" : candidate.title;
	const creator = candidate.creator ?? "";
	return {
		id: candidate.id,
		platform: candidate.platform,
		publishedMs: Date.parse(candidate.published_at ?? "") || null,
		reaction: candidateReaction(candidate),
		text: normal(`${title} ${creator}`),
		creators: creator ? [normal(creator)] : [],
		words: 0,
		follow,
		queries: new Set(queries.map(asSearch)),
		candidate,
	};
}

/** The candidate's values first; the dataset row fills what it lacks and adds its words. */
const withRow = (own: Item, from: Item): Item => ({
	...own,
	publishedMs: own.publishedMs ?? from.publishedMs,
	reaction: own.reaction ?? from.reaction,
	text: `${own.text} ${from.text}`,
	creators: [...own.creators, ...from.creators],
	...(from.data ? { data: from.data } : {}),
});

const collectedAt = ({ index }: BrowseDataset) =>
	Date.parse(index.manifest.source.collected_at);
const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Every post once. Of two datasets with one post the one collected later gives the row. */
function gather(
	input: BrowseInput,
	words: readonly (readonly string[])[],
): Item[] {
	const candidates = new Map(
		input.candidates.map((c) => [c.candidate.id, candidateItem(c)]),
	);
	const posts = new Map<string, Item>();
	const newestFirst = [...input.datasets].sort(
		(a, b) =>
			collectedAt(b) - collectedAt(a) ||
			byText(a.index.manifest.id, b.index.manifest.id),
	);
	for (const set of newestFirst)
		for (const item of rowItems(set.index, words, input.hash)) {
			if (posts.has(item.id)) continue;
			const own = candidates.get(item.id);
			posts.set(item.id, own ? withRow(own, item) : item);
		}
	for (const { candidate, gathered } of input.candidates) {
		const own = candidates.get(candidate.id);
		if (gathered && own && !posts.has(own.id)) posts.set(own.id, own);
	}
	const searched = input.words.map(asSearch);
	for (const item of posts.values())
		if (item.candidate)
			item.words = searched.reduce(
				(mask, word, i) => (item.queries?.has(word) ? mask | (1 << i) : mask),
				wordsIn(item.text, words),
			);
	return [...posts.values()];
}

const newestOrder = (items: Item[]): Item[] =>
	items.sort(
		(a, b) =>
			(b.publishedMs ?? Number.NEGATIVE_INFINITY) -
				(a.publishedMs ?? Number.NEGATIVE_INFINITY) || byText(a.id, b.id),
	);

/**
 * The services count in different sizes, so each is ranked by itself and the ranks are interleaved: a post's place is
 * (rank + 0.5) / the number of its service. One without a number comes last and is not counted.
 */
function reactionOrder(items: readonly Item[]): Item[] {
	const services = new Map<DatasetPlatform, { item: Item; count: number }[]>();
	const unknown: Item[] = [];
	for (const item of items) {
		if (!item.reaction) {
			unknown.push(item);
			continue;
		}
		const list = services.get(item.platform);
		const entry = { item, count: item.reaction.count };
		if (list) list.push(entry);
		else services.set(item.platform, [entry]);
	}
	const placed: { item: Item; place: number }[] = [];
	for (const list of services.values()) {
		list.sort((a, b) => b.count - a.count || byText(a.item.id, b.item.id));
		for (const [rank, { item }] of list.entries())
			placed.push({ item, place: (rank + 0.5) / list.length });
	}
	placed.sort((a, b) => a.place - b.place || byText(a.item.id, b.item.id));
	return [
		...placed.map((p) => p.item),
		...unknown.sort((a, b) => byText(a.id, b.id)),
	];
}

function browseRow(
	item: Item,
	input: Pick<BrowseInput, "words" | "references">,
	pictures: ReadonlyMap<string, BrowseDataset["picture"]>,
): BrowseRow {
	const { candidate, data } = item;
	const url = candidate?.url || data?.url || null;
	const titled =
		candidate && candidate.title !== candidate.url
			? sourceLine(candidate.title)
			: undefined;
	const given = candidate?.thumbnail_url
		? { kind: "image" as const, url: candidate.thumbnail_url }
		: candidate?.preview;
	const stored = data
		? (datasetPicture(data.row) ??
			pictures.get(data.dataset)?.(data.row.id) ??
			null)
		: null;
	const preview =
		given ?? (stored ? { kind: "image" as const, url: stored } : undefined);
	const words = input.words.filter((_, i) => item.words & (1 << i));
	return {
		id: item.id,
		platform: item.platform,
		url,
		creator:
			sourceLine(candidate?.creator) ??
			sourceLine(data?.row.author) ??
			sourceLine(data?.row.community) ??
			null,
		title: titled ?? (data ? datasetRowSummary(data.row).snippet : (url ?? "")),
		published_at: candidate?.published_at ?? data?.row.published_at ?? null,
		reaction: item.reaction,
		...(preview ? { preview } : {}),
		...(item.follow || words.length
			? {
					first: {
						...(item.follow ? { follow: true as const } : {}),
						...(words.length ? { words } : {}),
					},
				}
			: {}),
		saved: candidate?.saved === true || input.references.has(item.id),
		...(candidate ? { candidate: true as const } : {}),
		...(data ? { dataset: { id: data.dataset, row: data.row.id } } : {}),
		video: url !== null && discoveryIdOfUrl(url) !== undefined,
	};
}

/**
 * A candidate alone as a row, without why it comes first: a screen draws a search's own results with it, which the list
 * does not tell apart from the rest.
 */
export const candidateRow = (candidate: DiscoveryCandidateView): BrowseRow =>
	browseRow(
		candidateItem({ candidate, gathered: true, follow: false, queries: [] }),
		{ words: [], references: new Set() },
		new Map(),
	);

const picturesOf = ({ datasets }: BrowseInput) =>
	new Map(datasets.map((set) => [set.index.manifest.id, set.picture]));

/**
 * The row of this id, or undefined when the list does not have it (whatever the filters). The source's reading of a
 * dataset row is not part of it.
 */
export function browsePost(
	input: BrowseInput,
	id: string,
): BrowsePost | undefined {
	const item = gather(input, input.words.map(termsOf)).find((p) => p.id === id);
	return (
		item && {
			...browseRow(item, input, picturesOf(input)),
			text: item.data?.row.text ?? "",
		}
	);
}

/**
 * One page. `query` comes from `browseQuery` with the same words as `input`. The page and every button's number are
 * told by the same tests, so a button shows what its number says.
 */
export function browsePage(input: BrowseInput, query: BrowseQuery): BrowsePage {
	const posts = gather(input, input.words.map(termsOf));
	const terms = query.q === null ? [] : termsOf(query.q);
	const searched = query.q === null ? null : asSearch(query.q);
	const creator = query.creator === null ? null : normal(query.creator);
	// whole days (UTC) back from today, as a dataset counts from its own day: a date without a time is a day
	const since =
		query.days === null
			? null
			: (Math.floor(input.now / DAY_MS) - query.days) * DAY_MS;
	const wordBit =
		query.word === null ? 0 : 1 << input.words.indexOf(query.word);
	const passes = (item: Item) =>
		(since === null ||
			(item.publishedMs !== null && item.publishedMs >= since)) &&
		(creator === null || item.creators.includes(creator)) &&
		(searched === null ||
			holdsAll(item.text, terms) ||
			item.queries?.has(searched) === true);
	const inGroup = (item: Item) =>
		query.group === "all" ||
		(query.group === "follow" ? item.follow : (item.words & wordBit) !== 0);

	const services = new Map<DatasetPlatform, number>();
	const groups = {
		all: 0,
		follow: 0,
		words: input.words.map((word) => ({ word, count: 0 })),
	};
	const shown: Item[] = [];
	for (const item of posts) {
		const before = services.get(item.platform) ?? 0;
		services.set(item.platform, before);
		if (!passes(item)) continue;
		const grouped = inGroup(item);
		// a service button counts without the service filter, a group button with it
		if (grouped) services.set(item.platform, before + 1);
		if (query.platform !== null && item.platform !== query.platform) continue;
		groups.all++;
		if (item.follow) groups.follow++;
		if (item.words)
			for (const [i, group] of groups.words.entries())
				if (item.words & (1 << i)) group.count++;
		if (grouped) shown.push(item);
	}

	const isFirst = (item: Item) => item.follow || item.words !== 0;
	const front = query.group === "all" ? shown.filter(isFirst) : shown;
	const rest =
		query.group === "all" ? shown.filter((item) => !isFirst(item)) : [];
	const order = query.sort === "newest" ? newestOrder : reactionOrder;
	const ordered = [...order(front), ...order(rest)];
	const pictures = picturesOf(input);
	return {
		rows: ordered
			.slice(query.offset, query.offset + query.limit)
			.map((item) => browseRow(item, input, pictures)),
		offset: query.offset,
		limit: query.limit,
		total: ordered.length,
		first: front.length,
		groups,
		platforms: DATASET_PLATFORMS.flatMap((id) => {
			const count = services.get(id);
			return count === undefined ? [] : [{ id, count }];
		}),
	};
}
