// Invented channels and videos for the 지표 screen, as GET /api/publishing/metrics would answer them. Every name, title
// and number is made up here; `now` fixes the dates, so the same `now` gives the same answer. It holds what the screen
// has to draw: the three services, one video posted to several channels, a video under a day old, one whose views were
// not read, private, unlisted and unknown posts, a channel with fewer than four videos and one whose numbers are withheld.
import {
	buildPublishingMetricsRead,
	type ChannelAnalysis,
	type MetricSnapshot,
	type PublishingMetricsRead,
} from "../../../packages/core/publishing/index.ts";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

type Platform = "youtube" | "instagram" | "tiktok";
export const CHANNELS = [
	{ id: "ig-a", platform: "instagram", name: "Paper Studio" },
	{ id: "yt-a", platform: "youtube", name: "Harbor Clips" },
	{ id: "tt-a", platform: "tiktok", name: "Harbor Shorts" },
	{ id: "ig-b", platform: "instagram", name: "Paper Studio Lab" },
	{ id: "yt-old", platform: "youtube", name: "Old Harbor" },
] as const;

const TITLES = [
	"종이배 접는 법",
	"커피를 30초 만에 내리기",
	"책상 정리 전과 후",
	"비 오는 날의 골목",
	"고무줄 하나로 여는 병뚜껑",
	"One pan breakfast",
	"창가 화분 물 주기",
	"새벽 시장 한 바퀴",
	"연필 깎는 소리",
	"How to fold a map",
	"자전거 체인 감기",
	"얼음이 녹는 1분",
];

/** A small seeded generator (mulberry32), so a run is the same every time. */
function random(seed: number): () => number {
	let a = seed >>> 0;
	return () => {
		a = (a + 0x6d2b79f5) >>> 0;
		let t = Math.imul(a ^ (a >>> 15), 1 | a);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

type Post = {
	channel: (typeof CHANNELS)[number]["id"];
	id: string;
	title: string;
	/** Hours before `now`. */
	age: number;
	/** Undefined: not read. */
	views: number | undefined;
	privacy?: "public" | "private" | "unlisted";
	/** No privacy recorded. */
	unknown?: boolean;
};

function posts(): Post[] {
	const next = random(7);
	const list: Post[] = [];
	let n = 0;
	const add = (post: Omit<Post, "id">) =>
		list.push({ id: `post-${String(++n).padStart(3, "0")}`, ...post });
	const platformOf = (id: string) =>
		CHANNELS.find((c) => c.id === id)?.platform as Platform;
	// days before now with a post: dense in the last week, thinner further back
	const days = [
		1, 1, 2, 2, 3, 5, 5, 6, 8, 9, 9, 11, 12, 14, 15, 17, 19, 20, 22, 23, 25, 27,
		30, 33, 36, 40, 43, 47, 51, 55, 58, 62, 66, 71, 76, 80, 85, 89, 95, 101,
		108, 115,
	];
	days.forEach((day, i) => {
		const title = `${TITLES[i % TITLES.length]} ${Math.floor(i / TITLES.length) + 1}편`;
		// most views sit around the usual, a few far over or under it
		const spread = next();
		const base =
			spread > 0.9
				? 20000 + next() * 90000
				: spread < 0.12
					? 60 + next() * 300
					: 900 + next() * 2400;
		const where =
			i % 3 === 0
				? (["ig-a", "yt-a", "tt-a"] as const).slice(0, i % 2 ? 2 : 3)
				: ([
						(["ig-a", "yt-a", "ig-a", "yt-a"] as const)[i % 4] ?? "ig-a",
					] as const);
		where.forEach((channel, k) => {
			const share = platformOf(channel) === "tiktok" ? 0.4 : 1;
			add({
				channel,
				title: k ? `${title} #shorts` : title,
				age: day * 24 + (i % 5) + k,
				views: Math.round((base / where.length) * share * (0.7 + next())),
			});
		});
	});
	for (const [i, day] of [4, 13, 45].entries())
		add({
			channel: "ig-b",
			title: `실험실 메모 ${i + 1}`,
			age: day * 24 + 2,
			views: Math.round(200 + next() * 500),
		});
	add({ channel: "ig-a", title: "방금 올린 영상", age: 5, views: 140 });
	add({
		channel: "yt-a",
		title: "숫자를 아직 못 읽은 영상",
		age: 80,
		views: undefined,
	});
	add({
		channel: "yt-a",
		title: "비공개 시험본",
		age: 50,
		views: 12,
		privacy: "private",
	});
	add({
		channel: "yt-a",
		title: "링크로만 보는 영상",
		age: 200,
		views: 48,
		privacy: "unlisted",
	});
	add({
		channel: "yt-a",
		title: "예전에 가져온 영상",
		age: 300,
		views: 1700,
		unknown: true,
	});
	return list;
}

/** What the service of a post gives for it. */
function values(
	platform: Platform,
	views: number,
	next: () => number,
): MetricSnapshot["values"] {
	const part = (from: number, to: number) =>
		Math.round(views * (from + next() * (to - from)));
	const common = {
		views,
		likes: part(0.02, 0.08),
		comments: part(0.001, 0.008),
		shares: part(0.001, 0.02),
	};
	const watch = Math.round((3 + next() * 14) * 10) / 10;
	if (platform === "youtube")
		return {
			...common,
			avgWatchSeconds: watch,
			retentionPercent: Math.round((35 + next() * 50) * 10) / 10,
			subscribersGained: part(0, 0.004),
		};
	if (platform === "tiktok") return common;
	return {
		...common,
		reach: part(0.6, 0.9),
		saves: part(0.001, 0.01),
		skipRate: Math.round((30 + next() * 45) * 10) / 10,
		avgWatchSeconds: watch,
		follows: part(0, 0.003),
	};
}

export function metricsFixture(now = Date.now()): PublishingMetricsRead {
	const at = (hoursAgo: number) =>
		new Date(now - hoursAgo * HOUR).toISOString();
	const next = random(11);
	const all = posts();
	const videos = (channelId: string): ChannelAnalysis["videos"] =>
		all
			.filter((post) => post.channel === channelId)
			.map((post) => {
				const platform = CHANNELS.find((c) => c.id === channelId)
					?.platform as Platform;
				const recordId = `${platform}:${post.id}`;
				const last =
					post.views === undefined ? {} : values(platform, post.views, next);
				// readings from just after posting to now, the views growing
				const observations = [0.35, 0.7, 0.9, 1].map((grown, i) => ({
					recordId,
					platform,
					fetchedAt: at((post.age * (3 - i)) / 3),
					values:
						post.views === undefined
							? {}
							: { ...last, views: Math.round(post.views * grown) },
					gaps: [],
				}));
				return {
					id: recordId,
					platform,
					videoId: post.id,
					channelId,
					title: post.title,
					url: `https://example.com/v/${post.id}`,
					publishedAt: at(post.age),
					seenAt: at(0),
					...(post.unknown ? {} : { privacyStatus: post.privacy ?? "public" }),
					observations,
					retention: [],
				};
			});
	const followers = (from: number, gain: number) =>
		[100, 30, 8, 1].map((days, i) => ({
			fetchedAt: new Date(now - days * DAY).toISOString(),
			followers: from + Math.round((gain * i) / 3),
		}));
	const stats: Record<string, ChannelAnalysis["stats"]> = {
		"ig-a": followers(4200, 610),
		"yt-a": followers(1300, 240),
		"tt-a": followers(380, 55),
		"ig-b": followers(90, 4),
	};
	const model = buildPublishingMetricsRead(
		CHANNELS.map((channel) => ({
			...channel,
			createdAt: at(400 * 24),
			connected: channel.id !== "yt-old",
		})),
		[],
		{},
		{
			version: 1,
			channels: CHANNELS.map((channel) => ({
				channelId: channel.id,
				videos: videos(channel.id),
				stats: stats[channel.id] ?? [],
				errors: [],
			})),
			unmapped: [],
		},
	);
	// the daemon puts the picture's address on each video
	for (const channel of model.channel_analysis?.channels ?? [])
		for (const video of channel.videos)
			Object.assign(video, {
				picture: `/api/publishing/pictures/${video.videoId}.svg`,
			});
	return model;
}

/** A curve through these corners: the percent left at each second. */
export type Corners = readonly (readonly [second: number, left: number])[];

/** A video's made-up length and curve: a quick loss at the start, a slow one after it, and in some a fall later on. */
function madeUpCurve(next: () => number): {
	seconds: number;
	corners: Corners;
} {
	const seconds = Math.round(16 + next() * 34);
	const held = 62 + next() * 34;
	const end = held * (0.35 + next() * 0.4);
	const fall = Math.round(6 + next() * (seconds - 10));
	const lost = next() < 0.4 ? 8 + next() * 14 : 0;
	const at = (second: number) =>
		held + ((end - held) * (second - 3)) / (seconds - 3);
	return {
		seconds,
		corners: [
			[0, 104 + next() * 22],
			[3, held],
			[fall, at(fall)],
			[fall + 2, at(fall + 2) - lost],
			[seconds, Math.max(4, end - lost)],
		],
	};
}

/**
 * The same answer with what YouTube Analytics adds to its videos (#2865): a length, a curve of a hundred points where the
 * video has the views for one, and the two numbers 초반 넘김 is made of. `given` sets the curve of a post by its number's id
 * (`post-004`), through the corners alone.
 */
export function withCurves(
	answer: PublishingMetricsRead,
	given: Record<string, { seconds: number; corners: Corners }> = {},
): PublishingMetricsRead {
	const next = random(23);
	for (const channel of answer.channel_analysis?.channels ?? [])
		for (const video of channel.videos) {
			if (video.platform !== "youtube") continue;
			const own = given[video.videoId];
			const { seconds, corners } = own ?? madeUpCurve(next);
			const newest = video.observations.at(-1);
			const views = newest?.values.views ?? 0;
			const left = (second: number) => {
				const at = corners.findIndex(([s]) => s >= second);
				const [to, high] = corners[at] ?? corners.at(-1) ?? [0, 0];
				const [from, low] = corners[at - 1] ?? [0, high];
				return to === from
					? high
					: low + ((high - low) * (second - from)) / (to - from);
			};
			if (newest && views)
				Object.assign(newest.values, {
					reportedViews: views,
					engagedViews: Math.round(views * (0.5 + next() * 0.35)),
				});
			Object.assign(video, {
				durationSeconds: seconds,
				retention:
					views < 100
						? []
						: [
								{
									fetchedAt: video.seenAt,
									points: Array.from({ length: 100 }, (_, i) => ({
										elapsed: (i + 1) / 100,
										ratio: left(((i + 1) / 100) * seconds) / 100,
									})),
								},
							],
			});
		}
	return answer;
}

/** A made-up 9:16 picture for a picture address: two colours and a shape, from the post's number. */
export function pictureSvg(path: string): string {
	const n = Number(path.match(/post-(\d+)/)?.[1] ?? 0);
	// the same title posted to several channels looks much alike
	const hue = (n * 47) % 360;
	return `<svg xmlns="http://www.w3.org/2000/svg" width="180" height="320" viewBox="0 0 180 320"><rect width="180" height="320" fill="hsl(${hue} 45% 38%)"/><circle cx="${50 + ((n * 31) % 80)}" cy="${80 + ((n * 53) % 140)}" r="52" fill="hsl(${(hue + 70) % 360} 60% 62%)"/><rect y="236" width="180" height="84" fill="hsl(${(hue + 200) % 360} 30% 24%)"/></svg>`;
}

/** The sync state that goes with the answer: every channel read a little while ago, nothing running. */
export function syncFixture(now = Date.now()) {
	const at = new Date(now - 20 * 60 * 1000).toISOString();
	return {
		channels: CHANNELS.filter((c) => c.id !== "yt-old").map((channel) => ({
			channelId: channel.id,
			platform: channel.platform,
			name: channel.name,
			attemptedAt: at,
			syncedAt: at,
			listed: 20,
			added: 0,
			errors: [],
			counts: null,
			nextAutoAt: new Date(now + 6 * HOUR).toISOString(),
		})),
		running: [],
		timer: true,
		interval_ms: 6 * HOUR,
		retry_ms: HOUR,
	};
}
