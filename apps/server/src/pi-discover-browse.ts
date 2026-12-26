// `discover browse`, `discover post` and `discover words` (#2837) as a chat reads them, built anew like `discover shelf`'s answer
// (pi-discover-shelf.ts): ids, links of public pages, numbers, and other people's words cleaned; no picture or address
// of this computer. Too long, it drops whole posts from the end and says how many of how many are told.

import { DATASET_LIMITS } from "@fishcut/core/discovery/dataset";
import type { Json } from "@fishcut/core/kernel";
import {
	address,
	type Clean,
	defined,
	id,
	list,
	number,
	record,
	time,
	words,
} from "./pi-discover-shelf.ts";

/** The characters one answer may hold, as for `publish report`. */
export const BROWSE_ANSWER_CHARS = 15_000;

type Obj = Record<string, unknown>;

const day = (v: unknown) =>
	typeof v === "string" && /^\d{4}-\d\d-\d\d$/.test(v) ? v : time(v);
const saidWords = (v: unknown, clean: Clean) =>
	list(v).flatMap((word) => words(word, 60, clean) ?? []);

function postOf(row: Obj, clean: Clean): Json {
	const reaction = record(row.reaction) ? row.reaction : undefined;
	const first = record(row.first) ? row.first : undefined;
	const dataset = record(row.dataset) ? row.dataset : undefined;
	const rowId = id(row.id);
	return defined({
		id: rowId,
		platform: id(row.platform),
		// a row with no shelf id has a link the shelf does not keep: its query is dropped like an unknown host's
		url: address(row.url, rowId?.startsWith("dataset:") ? null : row.platform),
		creator: words(row.creator, 100, clean),
		// a title nobody gave is the link itself
		title: row.title === row.url ? undefined : words(row.title, 200, clean),
		published_at: day(row.published_at),
		reaction: reaction
			? defined({
					count: number(reaction.count),
					unit: id(reaction.unit),
					observed_at: day(reaction.observed_at),
					// one that does not say is not read as a service's number
					external: reaction.external !== false,
					source: words(reaction.source, 100, clean),
				})
			: null,
		first: first
			? defined({
					follow: first.follow === true ? true : undefined,
					words: first.words ? saidWords(first.words, clean) : undefined,
				})
			: undefined,
		saved: row.saved === true,
		video: row.video === true,
		dataset: dataset
			? defined({ id: id(dataset.id), row: id(dataset.row) })
			: undefined,
	});
}

export function browseChatAnswer(body: Obj, clean: Clean): Json {
	const rows = list(body.rows)
		.filter(record)
		.map((row) => postOf(row, clean));
	const groups = record(body.groups) ? body.groups : {};
	const answer = defined({
		ok: body.ok === true,
		total: number(body.total),
		first: number(body.first),
		shown: rows.length,
		groups: defined({
			all: number(groups.all),
			follow: number(groups.follow),
			words: list(groups.words)
				.filter(record)
				.map((group) =>
					defined({
						word: words(group.word, 60, clean),
						count: number(group.count),
					}),
				),
		}),
		platforms: list(body.platforms)
			.filter(record)
			.map((p) => defined({ id: id(p.id), count: number(p.count) })),
		rows,
	});
	while (
		rows.length > 1 &&
		JSON.stringify(answer).length > BROWSE_ANSWER_CHARS
	) {
		rows.pop();
		answer.shown = rows.length;
		answer.cut =
			"Shortened to fit: rows shows the first of total posts. Narrow it with --word, --follow, --q, --creator, --platform or --days for the others.";
	}
	return answer;
}

/** One post with its text, the text cut from the end when the answer would be too long. */
export function postChatAnswer(body: Obj, clean: Clean): Json {
	const post = postOf(body, clean) as Record<string, Json>;
	const text =
		typeof body.text === "string" ? clean(body.text, DATASET_LIMITS.text) : "";
	post.text = text;
	const answer: Record<string, Json> = { ok: body.ok === true, post };
	let kept = text.length;
	let over = JSON.stringify(answer).length - BROWSE_ANSWER_CHARS;
	while (over > 0 && kept > 0) {
		answer.cut = "Shortened to fit: text holds only the start of the post.";
		kept = Math.max(0, kept - over - 100);
		post.text = text.slice(0, kept);
		over = JSON.stringify(answer).length - BROWSE_ANSWER_CHARS;
	}
	return answer;
}

export const wordsChatAnswer = (body: Obj, clean: Clean): Json => ({
	ok: body.ok === true,
	words: saidWords(body.words, clean),
});
