// `discover shelf` (#2827) as a chat reads it. `publicBody` drops the keys it does not know and every link, and the model
// could then name neither a reference nor a video made from it. This builds the answer anew from what a chat needs:
// ids, links of public pages, numbers, and other people's words cleaned; no picture, preview or address of this
// computer. Too long, it drops whole references, then videos of the one left, and says how many of how many are told.

import type { Json } from "@fishcut/core/kernel";

/** The characters one answer may hold, as for `publish report`. */
export const SHELF_ANSWER_CHARS = 15_000;
const PLAIN_ID = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,159}$/;
/** A script style's id, which may be in any script. */
const NAME = /^[\p{L}\p{N}_][\p{L}\p{N}_.-]{0,159}$/u;

type Obj = Record<string, unknown>;
type Told = Record<string, Json>;
export type Clean = (text: string, limit: number) => string;

export const record = (v: unknown): v is Obj =>
	typeof v === "object" && v !== null && !Array.isArray(v);
export const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
export const id = (v: unknown) =>
	typeof v === "string" && PLAIN_ID.test(v) ? v : undefined;
export const number = (v: unknown) =>
	typeof v === "number" && Number.isFinite(v) ? v : undefined;
export const time = (v: unknown) =>
	typeof v === "string" && /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(v) ? v : undefined;
export const words = (v: unknown, limit: number, clean: Clean) =>
	typeof v === "string" && v.trim() !== "" ? clean(v, limit) : undefined;
export const defined = (o: Record<string, Json | undefined>): Told =>
	Object.fromEntries(
		Object.entries(o).filter(([, value]) => value !== undefined),
	) as Told;

/** The daemon's link of a service is without tracking values already; an unknown host's query may hold a key. */
export function address(url: unknown, platform: unknown): string | undefined {
	if (typeof url !== "string" || !url.startsWith("https://")) return;
	if (typeof platform === "string") return url.slice(0, 600);
	try {
		const { host, pathname } = new URL(url);
		return `https://${host}${pathname}`.slice(0, 600);
	} catch {
		return;
	}
}

const videoOf = (video: Obj, clean: Clean): Told =>
	defined({
		title: words(video.title, 200, clean),
		posted: video.posted === true,
		views: number(video.views),
		multiple: number(video.multiple),
		tone: id(video.tone),
		published_at: time(video.published_at),
		post: id(video.post),
		project_id: id(video.project_id),
	});

function referenceOf(entry: Obj, clean: Clean): Told {
	const candidate = record(entry.candidate) ? entry.candidate : undefined;
	const styles = list(candidate?.styles).filter(
		(style): style is string => typeof style === "string" && NAME.test(style),
	);
	return defined({
		id: id(entry.id),
		url: address(entry.url, entry.platform),
		platform: id(entry.platform),
		title: words(entry.title, 200, clean),
		creator: words(entry.creator, 100, clean),
		added_at: time(entry.added_at),
		saved: candidate ? true : undefined,
		notes: words(candidate?.user_notes, 600, clean),
		styles: styles.length ? styles : undefined,
		made: list(entry.made)
			.filter(record)
			.map((video) => videoOf(video, clean)),
	});
}

const size = (value: unknown) => JSON.stringify(value).length;

export function shelfChatAnswer(body: Obj, clean: Clean): Json {
	const entries = list(body.entries)
		.filter(record)
		.map((entry) => referenceOf(entry, clean));
	const answer: Told = defined({
		ok: body.ok === true,
		total: number(body.total),
		shown: entries.length,
		entries,
	});
	while (entries.length > 1 && size(answer) > SHELF_ANSWER_CHARS) {
		entries.pop();
		answer.shown = entries.length;
		answer.cut =
			"Shortened to fit: entries shows the first of total references. Ask with --state or --platform for the others.";
	}
	const only = entries[0];
	if (only && size(answer) > SHELF_ANSWER_CHARS) {
		const made = only.made as Json[];
		only.made_total = made.length;
		answer.cut =
			"Shortened to fit: made holds the first of made_total videos made from this reference.";
		while (made.length && size(answer) > SHELF_ANSWER_CHARS) made.pop();
	}
	return answer;
}
