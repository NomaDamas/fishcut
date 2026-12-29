// 시청 유지율 곡선 as numbers (watch-curve.ts), with curves drawn through corners whose values are computed by hand.
import { describe, expect, test } from "bun:test";
import type { ChannelMetricVideo } from "../metrics-read.ts";
import {
	biggestDrops,
	curveOfVideo,
	curvePool,
	leftAt,
	leftAtEnd,
	leftAtEndOf,
	usualLeftAt,
	usualLine,
	usualReachesSecond,
	type WatchCurve,
	watchCurveOf,
} from "../watch-curve.ts";

type Corner = readonly [second: number, left: number];
type Stored = ChannelMetricVideo["retention"][number];

const READ = "2026-12-20T00:00:00.000Z";
/** A stored curve through these corners, of a video of `seconds`. */
const through = (
	seconds: number,
	corners: readonly Corner[],
	fetchedAt = READ,
): Stored => ({
	fetchedAt,
	points: corners.map(([second, left]) => ({
		elapsed: second / seconds,
		ratio: left / 100,
	})),
});

type Given = {
	platform?: ChannelMetricVideo["platform"];
	views?: number | undefined;
	seconds?: number | undefined;
	curves?: readonly Stored[];
};
function post(id: string, given: Given = {}): ChannelMetricVideo {
	const { platform = "youtube" } = given;
	const views = "views" in given ? given.views : 1000;
	const seconds = "seconds" in given ? given.seconds : 100;
	return {
		id: `${platform}:${id}`,
		platform,
		videoId: id,
		channelId: "channel",
		title: id,
		publishedAt: READ,
		seenAt: READ,
		visibility: "public",
		observations: [],
		latestValues: views === undefined ? {} : { views },
		retention: given.curves ?? [
			through(100, [
				[1, 99],
				[100, 50],
			]),
		],
		...(seconds === undefined ? {} : { durationSeconds: seconds }),
	};
}

let videos = 0;
/** The curve of one video of `seconds` through these corners, a video of its own. */
function curve(seconds: number, corners: readonly Corner[]): WatchCurve {
	const read = watchCurveOf([
		post(`c${videos++}`, { seconds, curves: [through(seconds, corners)] }),
	]);
	if ("none" in read) throw new Error(read.none);
	return read;
}
const flat = (seconds: number, left = 100): WatchCurve =>
	curve(seconds, [
		[0, left],
		[seconds, left],
	]);
const four = (make: () => WatchCurve): WatchCurve[] => [
	make(),
	make(),
	make(),
	make(),
];

describe("one curve", () => {
	const line = curve(100, [
		[1, 99.5],
		[100, 50],
	]);

	test("a second is read on the line between the two points around it", () => {
		expect(leftAt(line, 1)).toBeCloseTo(99.5);
		expect(leftAt(line, 10)).toBeCloseTo(95);
		expect(leftAt(line, 10.5)).toBeCloseTo(94.75);
		expect(leftAt(line, 100)).toBeCloseTo(50);
	});
	test("before the first point it is the first, past the last there is none", () => {
		expect(leftAt(line, 0)).toBeCloseTo(99.5);
		expect(leftAt(line, 100.5)).toBeUndefined();
	});
	test("a point is read by its elapsed, not by its place in the list", () => {
		const gaps = curve(10, [
			[1, 90],
			[5, 50],
			[10, 40],
		]);
		expect(leftAt(gaps, 3)).toBeCloseTo(70);
		expect(leftAt(gaps, 7.5)).toBeCloseTo(45);
	});
	test("replays count, so it can be above 100", () => {
		expect(leftAt(flat(10, 150), 5)).toBeCloseTo(150);
	});
	test("a curve that ends a hundredth further back than the last one reported has no 끝까지 남음", () => {
		const corners = [
			[1, 99],
			[98, 52],
		] as const;
		expect(leftAtEnd(curve(100, corners))).toBeUndefined();
		expect(
			leftAtEndOf([post("a", { curves: [through(100, corners)] })]),
		).toBeUndefined();
	});
	test("끝까지 남음 is the last value of a curve that reaches the end only", () => {
		expect(leftAtEnd(line)).toBeCloseTo(50);
		const stopped = curve(50, [
			[1, 99],
			[44, 56],
		]);
		expect(leftAt(stopped, 44)).toBeCloseTo(56);
		expect(leftAt(stopped, 44.1)).toBeUndefined();
		expect(leftAtEnd(stopped)).toBeUndefined();
		expect(
			leftAtEnd(
				curve(100, [
					[1, 99],
					[99, 51],
				]),
			),
		).toBeCloseTo(51);
	});
});

describe("which curve a video has", () => {
	const at = (day: number) => `2026-12-${day}T00:00:00.000Z`;

	test("it says the post, its channel, when it was read and the length", () => {
		expect(watchCurveOf([post("a", { seconds: 10 })])).toMatchObject({
			postId: "youtube:a",
			channelId: "channel",
			readAt: READ,
			seconds: 10,
			points: [{ second: 0.1 }, { second: 10 }],
		});
	});
	test("the newest curve that has points, not the newest entry", () => {
		const read = watchCurveOf([
			post("a", {
				curves: [
					through(100, [[100, 80]], at(10)),
					through(100, [[100, 70]], at(12)),
					through(100, [], at(20)),
				],
			}),
		]) as WatchCurve;
		expect(read.readAt).toBe(at(12));
		expect(leftAt(read, 100)).toBeCloseTo(70);
	});
	const why = (...posts: ChannelMetricVideo[]) => {
		const read = watchCurveOf(posts);
		return "none" in read ? read.none : read.postId;
	};
	test("끝까지 남음 alone is read from the point furthest into the video", () => {
		const unordered: Stored = {
			fetchedAt: READ,
			points: [
				{ elapsed: 1, ratio: 0.3 },
				{ elapsed: 0.5, ratio: 0.7 },
			],
		};
		const posts = [post("a", { curves: [unordered] })];
		expect(leftAtEndOf(posts)).toBeCloseTo(30);
		expect(
			(watchCurveOf(posts) as WatchCurve).points.map((p) => p.second),
		).toEqual([50, 100]);
		expect(leftAtEndOf([post("a", { curves: [] })])).toBeUndefined();
	});
	test("no YouTube post", () => {
		expect(why(post("i", { platform: "instagram" }))).toBe("no_youtube_post");
		expect(why()).toBe("no_youtube_post");
	});
	test("at least 100 views", () => {
		expect(why(post("a", { views: 99 }))).toBe("too_few_views");
		expect(why(post("a", { views: 100 }))).toBe("youtube:a");
	});
	test("at most 180 seconds, and a length that is known", () => {
		expect(why(post("a", { seconds: 180 }))).toBe("youtube:a");
		expect(why(post("a", { seconds: 181 }))).toBe("too_long");
		expect(why(post("a", { seconds: 0 }))).toBe("not_read");
		expect(why(post("a", { seconds: undefined }))).toBe("not_read");
	});
	test("not read yet: no curve with points, or views no reading gave", () => {
		expect(why(post("a", { curves: [] }))).toBe("not_read");
		expect(why(post("a", { curves: [through(100, [])] }))).toBe("not_read");
		expect(why(post("a", { views: undefined }))).toBe("not_read");
	});
	test("the most viewed YouTube post that has one, and no other service's", () => {
		const most = post("most", { views: 900 });
		const less = post("less", { views: 500 });
		const bare = post("bare", { views: 5000, curves: [] });
		const tiktok = post("t", { platform: "tiktok", views: 9000 });
		expect(why(less, most, tiktok)).toBe("youtube:most");
		expect(why(tiktok, bare, less)).toBe("youtube:less");
	});
	test("with no drawable post the reason is the most viewed one's", () => {
		expect(
			why(post("a", { views: 50 }), post("b", { views: 800, seconds: 200 })),
		).toBe("too_long");
	});
	test("the pool is one curve a video, of the videos that have one", () => {
		expect(
			curvePool([
				{ posts: [post("a"), post("a2", { views: 5 })] },
				{ posts: [post("i", { platform: "instagram" })] },
				{ posts: [post("b")] },
			]).map((c) => c.postId),
		).toEqual(["youtube:a", "youtube:b"]);
	});
});

describe("평소 at a second", () => {
	const four10s = [10, 20, 30, 40].map((left) => flat(10, left));

	test("is the median of at least four curves", () => {
		expect(usualLeftAt(four10s.slice(1), 5)).toBeUndefined();
		expect(usualLeftAt(four10s, 5)).toBeCloseTo(25);
	});
	test("counts the curves that reach that second", () => {
		const pool = [...four10s, flat(4, 100)];
		expect(usualLeftAt(pool, 3)).toBeCloseTo(30);
		expect(usualLeftAt(pool, 5)).toBeCloseTo(25);
		expect(usualLeftAt(pool, 11)).toBeUndefined();
	});
	test("the line goes on while four curves reach", () => {
		const line = usualLine([2, 3, 4, 5].map((s) => flat(s, 60)));
		expect(line.map((p) => p.second)).toEqual([0, 0.5, 1, 1.5, 2]);
		expect(line[0]?.left).toBeCloseTo(60);
		expect(
			usualLine(
				[2, 3, 4, 5].map((s) => flat(s)),
				1,
			),
		).toHaveLength(3);
		expect(usualLine([])).toEqual([]);
	});
});

describe("the longest video a curve is drawn for", () => {
	test("is in the 평소 line to its last second", () => {
		expect(
			usualLine(
				four(() => flat(180)),
				1,
			).at(-1),
		).toEqual({ second: 180, left: 100 });
	});
});

describe("평소보다 많이 나간 곳", () => {
	/** A video of `seconds` that loses `points` evenly from `second` to two seconds later, and nothing else. */
	const step = (seconds: number, second: number, points: number) =>
		curve(seconds, [
			[0, 100],
			[second, 100],
			[second + 2, 100 - points],
			...(second + 2 < seconds
				? ([[seconds, 100 - points]] as const)
				: ([] as const)),
		]);
	const places = (drops: ReturnType<typeof biggestDrops>) =>
		drops.map((d) => [
			d.from,
			d.to,
			Math.round(d.lost * 10) / 10,
			Math.round(d.usual * 10) / 10,
		]);

	test("the two seconds where more left than the pool loses there, once", () => {
		// the windows a second before and after lose half as much and start too near to be told again
		expect(
			places(
				biggestDrops(
					step(30, 10, 20),
					four(() => flat(30)),
				),
			),
		).toEqual([[10, 12, 20, 0]]);
	});
	test("what the pool loses there too is not told", () => {
		expect(
			biggestDrops(
				step(30, 10, 20),
				four(() => step(30, 10, 20)),
			),
		).toEqual([]);
	});
	test("at least 4 points, and at least 3 more than expected", () => {
		const still = four(() => flat(30));
		const some = four(() => step(30, 10, 2));
		expect(places(biggestDrops(step(30, 10, 4), still))).toEqual([
			[10, 12, 4, 0],
		]);
		expect(biggestDrops(step(30, 10, 3.9), still)).toEqual([]);
		expect(places(biggestDrops(step(30, 10, 5), some))).toEqual([
			[10, 12, 5, 2],
		]);
		expect(biggestDrops(step(30, 10, 4.9), some)).toEqual([]);
	});
	test("the three largest in time order, the earlier of a tie first", () => {
		const falls = curve(100, [
			[0, 100],
			[10, 100],
			[12, 90],
			[20, 90],
			[22, 80],
			[40, 80],
			[42, 60],
			[60, 60],
			[62, 50],
			[100, 50],
		]);
		expect(
			places(
				biggestDrops(
					falls,
					four(() => flat(100)),
				),
			),
		).toEqual([
			[10, 12, 10, 0],
			[20, 22, 10, 0],
			[40, 42, 20, 0],
		]);
	});
	test("two places can start two seconds apart", () => {
		const fall = curve(30, [
			[0, 100],
			[10, 100],
			[14, 80],
			[30, 80],
		]);
		expect(
			places(
				biggestDrops(
					fall,
					four(() => flat(30)),
				),
			),
		).toEqual([
			[10, 12, 10, 0],
			[12, 14, 10, 0],
		]);
	});
	// the pool holds the video too: what it lost itself is not what other videos lose there
	test("a video is not set beside itself, at the same seconds or at the end", () => {
		const fall = step(30, 10, 20);
		const others = [0, 0, 10, 10].map((points) => step(30, 10, points));
		expect(places(biggestDrops(fall, [fall, ...others]))).toEqual([
			[10, 12, 20, 5],
		]);
		expect(biggestDrops(fall, [fall, ...others.slice(1)])).toEqual([]);

		// past the others' length, only their endings are compared
		const ending = step(30, 28, 30);
		const shorter = [10, 10, 30, 30].map((points) => step(20, 18, points));
		expect(places(biggestDrops(ending, [ending, ...shorter]))).toEqual([
			[28, 30, 30, 20],
		]);
	});
	test("nor beside another post of itself that the pool's curve is of", () => {
		const dropping = through(30, [
			[0, 100],
			[10, 100],
			[12, 80],
			[30, 80],
		]);
		const of = (id: string, views: number, stored = dropping) =>
			post(id, { views, seconds: 30, curves: [stored] });
		const still = through(30, [
			[0, 100],
			[30, 100],
		]);
		const pool = curvePool([
			// one video posted twice: the pool's curve is the older, more viewed post's
			{ posts: [of("old", 900), of("new", 500)] },
			...["a", "b", "d"].map((id) => ({ posts: [of(id, 1000, still)] })),
		]);
		const shown = watchCurveOf([of("new", 500)]) as WatchCurve;
		// three other videos are too few
		expect(biggestDrops(shown, pool)).toEqual([]);
	});
	test("a place with no expected value is not judged", () => {
		const three = four(() => flat(30)).slice(1);
		expect(biggestDrops(step(30, 10, 20), three)).toEqual([]);
		expect(biggestDrops(step(30, 28, 30), three)).toEqual([]);
	});
	test("a drop at the end that the pool's videos have at their own end is usual", () => {
		// the pool's videos are longer: at 8 to 10 seconds they lose nothing, at their own end 20
		const pool = four(() => step(20, 18, 20));
		expect(biggestDrops(step(10, 8, 20), pool)).toEqual([]);
	});
	test("past the pool's videos, its last two seconds are what is expected at the end", () => {
		const pool = four(() => step(20, 18, 20));
		expect(places(biggestDrops(step(30, 28, 30), pool))).toEqual([
			[28, 30, 30, 20],
		]);
	});
	test("a length a hair short of the last window still has it", () => {
		expect(
			places(
				biggestDrops(
					curve(11.995, [
						[0, 100],
						[10, 100],
						[11.995, 60],
					]),
					four(() => flat(20)),
				),
			),
		).toEqual([[10, 11.995, 40, 0]]);
	});
	test("a curve that stops early has no places past its last point", () => {
		const stopped = curve(30, [
			[0, 100],
			[20, 100],
			[22, 60],
		]);
		expect(
			places(
				biggestDrops(
					stopped,
					four(() => flat(30)),
				),
			),
		).toEqual([[20, 22, 40, 0]]);
	});
	test("how far it could compare is told where that is short of the end", () => {
		const long = flat(30);
		const reach = (pool: readonly WatchCurve[]) =>
			usualReachesSecond(long, pool);
		expect(reach(four(() => flat(12.5)))).toBe(12);
		expect(reach(four(() => flat(30)))).toBeUndefined();
		// the last windows are compared with how the others end
		expect(reach(four(() => flat(29.5)))).toBeUndefined();
		// three others, and the video itself in the pool
		expect(reach([long, ...four(() => flat(30)).slice(1)])).toBe(0);
		// a curve that stops early is compared as far as it goes
		const stopped = curve(30, [
			[0, 100],
			[10, 90],
		]);
		expect(
			usualReachesSecond(
				stopped,
				four(() => flat(12)),
			),
		).toBeUndefined();
	});
	test("a video shorter than two seconds has none", () => {
		expect(
			biggestDrops(
				curve(1.5, [
					[0, 100],
					[1.5, 20],
				]),
				four(() => flat(30)),
			),
		).toEqual([]);
	});
});

describe("the curve of a video of which a list shows some posts", () => {
	const of = (
		shown: readonly ChannelMetricVideo[],
		all: readonly ChannelMetricVideo[],
	) => {
		const read = curveOfVideo(shown, all);
		return "none" in read ? read.none : [read.postId, read.channelId];
	};
	const elsewhere = { ...post("other", { views: 9000 }), channelId: "second" };
	const reel = post("reel", { platform: "instagram" });

	test("a shown YouTube post is used, whatever another channel's has", () => {
		const mine = post("mine", { views: 500 });
		expect(of([mine], [mine, elsewhere])).toEqual(["youtube:mine", "channel"]);
	});
	test("with none shown on YouTube, the video's YouTube post", () => {
		expect(of([reel], [reel, elsewhere])).toEqual(["youtube:other", "second"]);
	});
	test("a video that is not on YouTube says so", () => {
		expect(of([reel], [reel])).toBe("no_youtube_post");
	});
	test("a shown YouTube post that cannot be drawn says why", () => {
		for (const [given, why] of [
			[{ views: 50 }, "too_few_views"],
			[{ seconds: 200 }, "too_long"],
			[{ curves: [] }, "not_read"],
		] as const) {
			const shown = post("shown", given);
			expect(of([shown], [shown, elsewhere])).toBe(why);
		}
	});
});
