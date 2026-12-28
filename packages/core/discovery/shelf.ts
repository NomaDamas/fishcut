// 레퍼런스 보관함 (glossary, #2827): the saved candidates and the references of the person's videos as one list, each
// with the videos made from it. Nothing of it is stored: every read matches the documents, the candidates and the
// metrics again, so an edited or deleted project is never out of step. Pure: no `node:` import and no clock, the caller
// reads the files, names each project folder by its metrics key and gives the hash.

import type { PublishingMetricsRead } from "../publishing/metrics-read.ts";
import {
	metricsReport,
	type ReportVideo,
	type VideoTone,
} from "../publishing/metrics-report.ts";
import { sourceLine } from "../templates/source-video.ts";
import {
	DATASET_HOSTS,
	DATASET_PLATFORM_NAMES,
	plainHttpsUrl,
} from "./dataset.ts";
import {
	type DiscoveryCandidateView,
	type DiscoveryPreview,
	discoveryPlatformOfHost,
	instagramPostOfPath,
	isShareLink,
	normalizeDiscoveryUrl,
} from "./index.ts";

export const SHELF_PLATFORMS = [
	"youtube",
	"instagram",
	"tiktok",
	"x",
	"linkedin",
	"reddit",
	"facebook",
] as const;
export type ShelfPlatform = (typeof SHELF_PLATFORMS)[number];
export const SHELF_PLATFORM_NAMES: Record<ShelfPlatform, string> = {
	...DATASET_PLATFORM_NAMES,
	facebook: "Facebook",
};

/** `unused`: nothing was made from it. `unposted`: videos were, none posted. `posted`: at least one is posted. */
export const SHELF_STATES = ["unused", "unposted", "posted"] as const;
export type ShelfState = (typeof SHELF_STATES)[number];
export const SHELF_SORTS = ["added", "views"] as const;
export type ShelfSort = (typeof SHELF_SORTS)[number];

/** A video made from a reference: one video as the metrics count it. Numbers are absent, never 0. */
export interface MadeVideo {
	/** The metrics' `project.key`. A post a person took apart is a video of its own under the same key. */
	key: string;
	/**
	 * One post of the video (its first over every channel and all dates), only for a video the metrics count: a screen
	 * finds the video that holds this post. The metrics' `ReportVideo.key` can be another post for the screen's period.
	 */
	post?: string;
	/** An open project of that key, the one changed last. */
	project_id?: string;
	/** A posted video's title in the metrics, else the project's name. */
	title: string;
	posted: boolean;
	views?: number;
	multiple?: number;
	tone?: VideoTone;
	picture?: string;
	published_at?: string;
}

/** `candidate` of a shelf entry: the saved candidate without its downloads, which name folders of this computer. */
export type ShelfCandidate = Omit<DiscoveryCandidateView, "downloads">;

export interface ShelfEntry {
	/**
	 * The candidate id `<platform>:<video id>`; an Instagram post is `instagram:<code>` under every path, also one no
	 * candidate is made of yet. Any other link is `link:<16 hex of its sha256>`.
	 */
	id: string;
	/** Empty for a saved candidate whose video is gone. */
	url: string;
	platform: ShelfPlatform | null;
	title: string | null;
	creator: string | null;
	/**
	 * 담은 때, the earlier of the two: when a candidate was saved (`saved_at`, else `created_at`) and when the first
	 * project that holds the reference was made. Null when neither is known.
	 */
	added_at: string | null;
	candidate?: ShelfCandidate;
	/** The candidate's picture, else the first frame of the reference in the open project changed last. */
	preview?: DiscoveryPreview;
	/** Most viewed first, then those without views, then those not posted. Empty: nothing was made from it. */
	made: MadeVideo[];
}

/** A reference a project holds. The words are text from outside. */
export interface ShelfReference {
	readonly url: unknown;
	readonly title?: unknown;
	readonly channel?: unknown;
	/** The reference's own media, for an open project only. */
	readonly preview?: DiscoveryPreview;
}

/** A project the shelf reads: an open one, or one a publish record names. */
export interface ShelfProject {
	/** The metrics key of its video (a 새 판 has the key of the first folder of its line). */
	readonly key: string;
	/** Only while the daemon has it open. */
	readonly id?: string | undefined;
	readonly name: string;
	readonly made_at: string | null;
	/** When its document last changed, in ms. */
	readonly changed_at: number;
	readonly references: readonly ShelfReference[];
}

export interface ShelfInput {
	/** The saved candidates as `discover saved` answers them. */
	readonly saved: readonly DiscoveryCandidateView[];
	readonly projects: readonly ShelfProject[];
	/** The metrics answer of what is stored, with its pictures. */
	readonly metrics: PublishingMetricsRead;
	/** The keys a publish ended for, also where the metrics show nothing of it (a withheld or disconnected channel). */
	readonly published: ReadonlySet<string>;
	readonly now: number;
	/** SHA-256 of a text, in hex. */
	readonly hash: (text: string) => string;
}

/** Hosts of the services besides the three with video pages, and the host their links are told with. */
const SERVICE_HOSTS: readonly {
	platform: ShelfPlatform;
	host: string;
	hosts: readonly string[];
}[] = [
	{
		platform: "x",
		host: "x.com",
		hosts: [...DATASET_HOSTS.x, "mobile.x.com", "mobile.twitter.com"],
	},
	{
		platform: "linkedin",
		host: "www.linkedin.com",
		hosts: DATASET_HOSTS.linkedin,
	},
	{
		platform: "reddit",
		host: "www.reddit.com",
		hosts: [...DATASET_HOSTS.reddit, "new.reddit.com"],
	},
	{
		platform: "facebook",
		host: "www.facebook.com",
		hosts: [
			"facebook.com",
			"www.facebook.com",
			"m.facebook.com",
			"web.facebook.com",
		],
	},
];
const VIDEO_SERVICE_HOSTS = {
	youtube: "www.youtube.com",
	instagram: "www.instagram.com",
	tiktok: "www.tiktok.com",
} as const;
/** The query names that tell a page of a service apart; every other one of a known service is tracking. */
const PAGE_QUERY: Partial<Record<ShelfPlatform, readonly string[]>> = {
	youtube: ["v", "list"],
	facebook: ["v", "story_fbid", "fbid", "id"],
};
/** Tracking names dropped from a link of an unknown host, where any other name may tell the page. */
const TRACKING =
	/^(utm_.*|fbclid|gclid|dclid|msclkid|yclid|igsh|igshid|mc_cid|mc_eid|ref_src|ref_url)$/i;
const X_POST =
	/^\/(?:i\/web|([A-Za-z0-9_]+))\/status(?:es)?\/(\d+)(?:\/(?:photo|video)\/\d+)?$/;

/** What a link is: `id` is the same for every spelling of one page, `url` is the link to show. */
export interface ShelfLink {
	id: string;
	url: string;
	platform: ShelfPlatform | null;
}

/**
 * A video page is its candidate, however it is spelled. Any other https link without user information or port is kept
 * too, without its tracking values; a share link is not (it stands for one share and can tell who shared it).
 * Undefined for everything else. Never throws.
 */
export function shelfLink(
	input: unknown,
	hash: (text: string) => string,
): ShelfLink | undefined {
	try {
		const page = normalizeDiscoveryUrl(input);
		return {
			id: `${page.platform}:${page.source_id}`,
			url: page.url,
			platform: page.platform,
		};
	} catch {}
	const url = plainHttpsUrl(input);
	if (!url || isShareLink(input)) return undefined;
	const host = url.hostname.toLowerCase().replace(/\.$/, "");
	const service = SERVICE_HOSTS.find((s) => s.hosts.includes(host));
	const video = discoveryPlatformOfHost(host);
	// the paths of a post that no candidate is made of yet are still that post
	const instagram =
		video === "instagram" || host === "m.instagram.com"
			? instagramPostOfPath(url.pathname)
			: undefined;
	if (instagram)
		return {
			id: `instagram:${instagram.code}`,
			url: `https://www.instagram.com/${instagram.reel ? "reel" : "p"}/${instagram.code}/`,
			platform: "instagram",
		};
	const platform = service?.platform ?? video ?? null;
	// youtu.be and vm-like hosts keep their own name: their paths mean nothing on the main host
	url.hostname =
		service?.host ??
		(video && host !== "youtu.be" ? VIDEO_SERVICE_HOSTS[video] : host);
	const kept = platform && (PAGE_QUERY[platform] ?? []);
	for (const name of [...url.searchParams.keys()])
		if (kept ? !kept.includes(name) : TRACKING.test(name))
			url.searchParams.delete(name);
	if (platform) url.hash = "";
	url.pathname = url.pathname.replace(/(?!^)\/+$/, "");
	let shown = url.href;
	let identity = shown;
	const post = platform === "x" ? X_POST.exec(url.pathname) : null;
	if (post) {
		shown = `https://x.com/${post[1] ?? "i"}/status/${post[2]}`;
		identity = `https://x.com/i/status/${post[2]}`;
	}
	return {
		id: `link:${hash(identity).slice(0, 16)}`,
		url: shown,
		platform,
	};
}

/** The earlier of two ISO times; a missing one does not count. */
const earlier = (a: string | null, b: string | null): string | null =>
	a === null || (b !== null && b < a) ? b : a;

/** One entry while it is collected, with the metrics keys of the videos that hold it. */
type Collected = Omit<ShelfEntry, "made"> & { keys: Set<string> };

function collect({ saved, projects, hash }: ShelfInput): Collected[] {
	const entries = new Map<string, Collected>();
	for (const candidate of saved) {
		const { downloads: _folders, ...kept } = candidate;
		entries.set(candidate.id, {
			id: candidate.id,
			url: shelfLink(candidate.url, hash)?.url ?? "",
			platform: candidate.platform,
			// a title nobody gave is the link itself
			title:
				candidate.title === candidate.url
					? null
					: (sourceLine(candidate.title) ?? null),
			creator: sourceLine(candidate.creator) ?? null,
			added_at: candidate.saved_at ?? candidate.created_at ?? null,
			candidate: kept,
			...(candidate.preview ? { preview: candidate.preview } : {}),
			keys: new Set(),
		});
	}
	// the reference's frame in the project changed last
	const frames = new Map<string, { preview: DiscoveryPreview; at: number }>();
	// the first project that holds a reference gives its words first; one without a time comes last
	const oldestFirst = [...projects].sort(
		(a, b) =>
			(a.made_at ?? "9").localeCompare(b.made_at ?? "9") ||
			a.key.localeCompare(b.key),
	);
	for (const project of oldestFirst)
		for (const reference of project.references) {
			const link = shelfLink(reference.url, hash);
			if (!link) continue;
			let entry = entries.get(link.id);
			if (!entry) {
				entry = {
					...link,
					title: null,
					creator: null,
					added_at: null,
					keys: new Set(),
				};
				entries.set(link.id, entry);
			}
			entry.keys.add(project.key);
			entry.added_at = earlier(entry.added_at, project.made_at);
			entry.title ??= sourceLine(reference.title) ?? null;
			entry.creator ??= sourceLine(reference.channel) ?? null;
			const at = frames.get(link.id)?.at ?? Number.NEGATIVE_INFINITY;
			if (reference.preview && project.changed_at > at)
				frames.set(link.id, {
					preview: reference.preview,
					at: project.changed_at,
				});
		}
	for (const [id, entry] of entries) {
		const frame = frames.get(id)?.preview;
		if (frame) entry.preview ??= frame;
	}
	return [...entries.values()];
}

/** Most viewed first, then posted without views, then not posted; the newest first within each. */
function madeOrder(a: MadeVideo, b: MadeVideo): number {
	const rank = (v: MadeVideo) => (v.views !== undefined ? 0 : v.posted ? 1 : 2);
	return (
		rank(a) - rank(b) ||
		(b.views ?? 0) - (a.views ?? 0) ||
		(b.published_at ?? "").localeCompare(a.published_at ?? "")
	);
}

/** The videos made from the references of each key set, as the metrics count videos. */
function videosMade({ projects, metrics, published, now }: ShelfInput) {
	const report = metricsReport(metrics, { now });
	const postKeys = (video: Pick<ReportVideo, "posts">) =>
		video.posts.flatMap((post) => post.project?.key ?? []);
	const posted = new Set([
		...published,
		...[...report.videos, ...report.uncounted].flatMap(postKeys),
	]);
	// the projects of each key, the one changed last first
	const lines = new Map<string, ShelfProject[]>();
	for (const project of [...projects].sort(
		(a, b) => b.changed_at - a.changed_at,
	))
		lines.set(project.key, [...(lines.get(project.key) ?? []), project]);
	const named = (key: string, title: unknown) => {
		const line = lines.get(key) ?? [];
		const open = line.find((p) => p.id !== undefined);
		return {
			key,
			...(open?.id !== undefined ? { project_id: open.id } : {}),
			title: sourceLine(title) ?? sourceLine((open ?? line[0])?.name) ?? "",
		};
	};
	return (keys: ReadonlySet<string>): MadeVideo[] => {
		const made: MadeVideo[] = [];
		const covered = new Set<string>();
		for (const video of report.videos) {
			const own = postKeys(video).filter((key) => keys.has(key));
			const best = video.project?.key;
			// one title or a person's link can put two projects in one video: it is told by one that holds the reference
			const key = best !== undefined && keys.has(best) ? best : own[0];
			if (key === undefined) continue;
			for (const k of own) covered.add(k);
			const views = video.values.views?.value;
			made.push({
				...named(key, video.title),
				post: video.key,
				posted: true,
				...(views === undefined ? {} : { views }),
				...(video.multiple === undefined ? {} : { multiple: video.multiple }),
				tone: video.tone,
				...(video.picture === undefined ? {} : { picture: video.picture }),
				published_at: video.publishedAt,
			});
		}
		for (const key of keys) {
			if (covered.has(key)) continue;
			const uncounted = report.uncounted.find((video) =>
				postKeys(video).includes(key),
			);
			made.push({ ...named(key, uncounted?.title), posted: posted.has(key) });
		}
		return made.sort(madeOrder);
	};
}

/** The shelf, the newest added first. */
export function shelfEntries(input: ShelfInput): ShelfEntry[] {
	const made = videosMade(input);
	return collect(input)
		.map(({ keys, ...entry }) => ({
			...entry,
			made: made(keys),
		}))
		.sort(
			(a, b) =>
				(b.added_at ?? "").localeCompare(a.added_at ?? "") ||
				a.id.localeCompare(b.id),
		);
}

export const shelfStateOf = (entry: Pick<ShelfEntry, "made">): ShelfState =>
	entry.made.length === 0
		? "unused"
		: entry.made.some((video) => video.posted)
			? "posted"
			: "unposted";

/** The largest views of the videos made from it; undefined when none has views. */
const topViews = (entry: ShelfEntry) =>
	entry.made.reduce<number | undefined>(
		(top, video) =>
			video.views !== undefined && (top === undefined || video.views > top)
				? video.views
				: top,
		undefined,
	);

/** The entries of one state and service, in the order asked: `entries` comes newest added first. */
export function filterShelf(
	entries: readonly ShelfEntry[],
	filter: {
		state?: ShelfState | undefined;
		sort?: ShelfSort | undefined;
		platform?: ShelfPlatform | undefined;
	},
): ShelfEntry[] {
	const kept = entries.filter(
		(entry) =>
			(filter.state === undefined || shelfStateOf(entry) === filter.state) &&
			(filter.platform === undefined || entry.platform === filter.platform),
	);
	return filter.sort === "views"
		? kept.sort((a, b) => (topViews(b) ?? -1) - (topViews(a) ?? -1))
		: kept;
}
