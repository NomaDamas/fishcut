// `publish report` (#2685), `publish join | apart | regroup` (#2686) and `publish channel` (#2290) as a chat reads them. `publicBody` keeps only the
// keys it knows and cuts lists and text without saying so, and a chat would then tell wrong numbers or name wrong posts.
// This keeps the answer's shape, keeps a post's id whole and its address as a public post page, and when it is too long
// drops whole videos, readings, words on the picture or posts and says how many of how many are left.

import {
	discoveryPlatformOfHost,
	isShareLink,
	normalizeDiscoveryUrl,
} from "@fishcut/core/discovery";
import type { Json } from "@fishcut/core/kernel";

/** The characters one answer may hold, as `publicBody` counts for the other commands. */
export const REPORT_ANSWER_CHARS = 15_000;
/** A post's `platform:videoId`, and a Fishcut channel's id. */
const PLAIN_ID = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,159}$/;
/** The keys whose text is such an id; `not_counted` is a list of them in the answer of `publish join`. */
const ID_KEYS = new Set([
	"id",
	"channel_id",
	"not_counted",
	"post_id",
	"same_as",
]);

type Obj = Record<string, unknown>;
const record = (v: unknown): v is Obj =>
	typeof v === "object" && v !== null && !Array.isArray(v);

/** A post's page on a video service, without what follows its path; nothing else is an address a chat is given. */
function postAddress(value: string): string | undefined {
	try {
		return normalizeDiscoveryUrl(value).url;
	} catch {
		try {
			const url = new URL(value);
			if (
				url.protocol !== "https:" ||
				url.username ||
				url.password ||
				url.port ||
				!discoveryPlatformOfHost(url.hostname) ||
				// a share link can name who shared it
				isShareLink(value)
			)
				return;
			return `https://${url.hostname}${url.pathname}`;
		} catch {
			return;
		}
	}
}

type Clean = (text: string, limit: number) => string;

function cleaned(value: unknown, key: string, clean: Clean): Json | undefined {
	if (typeof value === "string") {
		if (key === "url") return postAddress(value);
		if (ID_KEYS.has(key) && PLAIN_ID.test(value)) return value;
		return clean(value, key === "title" ? 200 : 600);
	}
	if (Array.isArray(value))
		return value.flatMap((item) => cleaned(item, key, clean) ?? []);
	if (record(value)) {
		const result: Record<string, Json> = {};
		for (const [name, inner] of Object.entries(value)) {
			const kept = cleaned(inner, name, clean);
			if (kept !== undefined) result[name] = kept;
		}
		return result;
	}
	return typeof value === "number" || typeof value === "boolean" ? value : null;
}

const size = (value: unknown) => JSON.stringify(value).length;

/** Drops videos from the end of the lists until the answer fits; `shown` then counts what is left. */
function cutVideos(answer: Obj): void {
	// the posts that count in no number go first
	for (const name of ["not_counted", "videos"]) {
		const page = answer[name];
		if (!record(page) || !Array.isArray(page.list)) continue;
		while (page.list.length && size(answer) > REPORT_ANSWER_CHARS) {
			page.list.pop();
			page.shown = page.list.length;
			answer.cut =
				"Shortened to fit: each list says how many of its total it shows. Ask with --channel, --days or --tone for the others.";
		}
	}
}

/** Keeps the newest readings of each post until the answer fits, and says how many each had. */
function cutReadings(video: Obj, answer: Obj): void {
	const posts = (Array.isArray(video.posts) ? video.posts : []).filter(record);
	const kept = posts.map((post) =>
		Array.isArray(post.observations) ? post.observations : [],
	);
	let most = Math.max(0, ...kept.map((readings) => readings.length));
	while (most > 0 && size(answer) > REPORT_ANSWER_CHARS) {
		most = Math.floor(most / 2);
		posts.forEach((post, i) => {
			const readings = kept[i] ?? [];
			post.observations = readings.slice(Math.max(0, readings.length - most));
			post.observations_total = readings.length;
		});
		answer.cut =
			"Shortened to fit: each post shows its newest readings of observations_total.";
	}
}

/**
 * Keeps the first lines of each post's words on the picture (#2876) until the answer fits, and counts the ones left out.
 * After the readings: the words are what a question about a video asks for, and they are capped already.
 */
function cutWords(video: Obj, answer: Obj): void {
	const words = (Array.isArray(video.posts) ? video.posts : [])
		.filter(record)
		.map((post) => post.picture_words)
		.filter(record);
	const lines = (of: Obj) => (Array.isArray(of.lines) ? of.lines : []);
	let most = Math.max(0, ...words.map((w) => lines(w).length));
	while (most > 0 && size(answer) > REPORT_ANSWER_CHARS) {
		most = Math.floor(most / 2);
		for (const w of words) {
			const more = lines(w).length - most;
			if (more <= 0) continue;
			w.lines = lines(w).slice(0, most);
			w.left_out = Number(w.left_out ?? 0) + more;
		}
	}
}

export function publishReportAnswer(body: Obj, clean: Clean): Json {
	const answer = cleaned(body, "", clean) as Obj;
	if (size(answer) > REPORT_ANSWER_CHARS) {
		if (record(answer.video)) {
			cutReadings(answer.video, answer);
			cutWords(answer.video, answer);
		} else cutVideos(answer);
	}
	return answer as Json;
}

/**
 * The answer of `publish channel` (#2290). Not `suggested`, the channel the screen shows first: the agent picks by what
 * each channel says of itself, or asks.
 */
export function videoChannelAnswer(body: Obj, clean: Clean): Json {
	const { suggested: _, ...answer } = body;
	return cleaned(answer, "", clean) as Json;
}

/** The answer of `publish join | apart | regroup`: the posts of one video (#2686). */
export function publishVideosAnswer(body: Obj, clean: Clean): Json {
	const answer = cleaned(body, "", clean) as Obj;
	const posts = Array.isArray(answer.posts) ? answer.posts : [];
	const total = posts.length;
	while (posts.length && size(answer) > REPORT_ANSWER_CHARS) {
		posts.pop();
		answer.cut = `Shortened to fit: posts shows ${posts.length} of ${total} posts of this video.`;
	}
	return answer as Json;
}
