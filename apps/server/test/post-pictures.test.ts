// The pictures of the person's own posts on the 지표 page (glossary 게시물 그림, #2197): which posts are asked for, where the
// file goes, what the metrics read says, the route, and that a post no channel lists loses its file.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
	ChannelAnalysisState,
	PublishingMetricsRead,
} from "@fishcut/core/publishing";
import { PostPictures } from "../src/publishing/post-pictures.ts";
import type { ThumbnailJob } from "../src/thumbnail-fetcher.ts";
import { JPEG } from "./thumbnail-stand-ins.ts";

const dirs: string[] = [];
afterEach(() => {
	for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const video = (
	platform: "youtube" | "instagram" | "tiktok",
	videoId: string,
	extra: Record<string, unknown> = {},
) => ({
	id: `${platform}:${videoId}`,
	platform,
	videoId,
	channelId: "c",
	title: videoId,
	publishedAt: `2026-12-0${videoId.length % 9}T00:00:00.000Z`,
	seenAt: "2026-12-10T00:00:00.000Z",
	retention: [],
	observations: [],
	...extra,
});

const IG_PIC = "https://scontent-fix1-1.cdninstagram.com/v/fixture.jpg?sig=a";
const analysis = (videos: ReturnType<typeof video>[]) =>
	({
		version: 1,
		channels: [{ channelId: "c", videos, stats: [], errors: [] }],
		unmapped: [],
	}) as unknown as ChannelAnalysisState;

function setup() {
	const dir = mkdtempSync(join(tmpdir(), "fishcut-post-pictures."));
	dirs.push(dir);
	const jobs: ThumbnailJob[] = [];
	const pictures = new PostPictures(dir, {
		request: (job) => {
			jobs.push(job);
			return { state: "unavailable" };
		},
	});
	return { dir, jobs, pictures };
}

describe("post pictures", () => {
	test("Instagram and TikTok posts are asked for with the sync's address and the link; YouTube and posts with neither are not", () => {
		const { jobs, pictures } = setup();
		pictures.fill(
			analysis([
				video("instagram", "a", {
					thumbnailUrl: IG_PIC,
					url: "https://www.instagram.com/reel/A/",
				}),
				video("tiktok", "bb", { url: "https://www.tiktok.com/@x/video/1" }),
				video("instagram", "ccc", {
					thumbnailUrl: "https://evil.example/a.jpg",
				}),
				video("youtube", "dddd", {
					thumbnailUrl: "https://i.ytimg.com/vi/x/hq.jpg",
				}),
			]),
			"c",
		);
		expect(jobs.map((j) => [j.platform, j.address?.href, j.link])).toEqual([
			["tiktok", undefined, "https://www.tiktok.com/@x/video/1"],
			["instagram", IG_PIC, "https://www.instagram.com/reel/A/"],
		]);
	});

	test("the stored link goes to the queue only as the post's own platform page, normalized; any other https link never does (#2287)", () => {
		const { jobs, pictures } = setup();
		pictures.fill(
			analysis([
				// a restored backup only checks that the link starts with https://
				video("tiktok", "a", { url: "https://192.168.0.1/x" }),
				video("instagram", "bb", { url: "https://127.0.0.1/reel/A/" }),
				video("tiktok", "ccc", { url: "https://www.instagram.com/reel/A/" }),
				video("tiktok", "dddd", {
					url: "https://www.tiktok.com:8443/@x/video/1",
				}),
				// with the sync's address, the post is still asked for, without the link
				video("instagram", "eeeee", {
					thumbnailUrl: IG_PIC,
					url: "https://intranet.example/reel/B/",
				}),
				// the platform's own page is rewritten the way the other callers give it
				video("tiktok", "ffffff", {
					url: "https://m.tiktok.com/@x/video/2?is_from_webapp=1",
				}),
			]),
			"c",
		);
		expect(jobs.map((j) => [j.platform, j.address?.href, j.link])).toEqual([
			["tiktok", undefined, "https://www.tiktok.com/@x/video/2"],
			["instagram", IG_PIC, undefined],
		]);
	});

	test("a kept picture is a file the metrics read points at, served by its route; a second fill does not ask again", async () => {
		const { dir, jobs, pictures } = setup();
		const state = analysis([video("instagram", "a", { thumbnailUrl: IG_PIC })]);
		pictures.fill(state, "c");
		expect(jobs[0]?.store(JPEG, "jpg")).toBe(true);
		const files = readdirSync(join(dir, "publishing", "pictures"));
		expect(files).toHaveLength(1);
		pictures.fill(state, "c");
		expect(jobs).toHaveLength(1);
		const model = {
			channel_analysis: {
				channels: [
					{
						channelId: "c",
						videos: [
							{ ...video("instagram", "a"), visibility: "public" },
							{ ...video("youtube", "abcdefghijk"), visibility: "public" },
							{ ...video("youtube", "privateVid1"), visibility: "private" },
							{ ...video("tiktok", "none"), visibility: "public" },
						],
						stats: [],
						errors: [],
					},
				],
				unmapped: [],
			},
		} as unknown as PublishingMetricsRead;
		const shown = pictures
			.withPictures(model)
			.channel_analysis?.channels[0]?.videos.map((v) => v.picture);
		expect(shown).toEqual([
			`/api/publishing/pictures/${files[0]}`,
			"https://i.ytimg.com/vi/abcdefghijk/hqdefault.jpg",
			undefined,
			undefined,
		]);
		const res = pictures.route(
			new Request(`http://x/api/publishing/pictures/${files[0]}`),
			["api", "publishing", "pictures", files[0] ?? ""],
		);
		expect(res?.status).toBe(200);
		expect([...new Uint8Array(await (res as Response).arrayBuffer())]).toEqual([
			...JPEG,
		]);
		for (const bad of ["../x.jpg", "abc.jpg", `${"0".repeat(32)}.jpg`])
			expect(() =>
				pictures.route(new Request("http://x/"), [
					"api",
					"publishing",
					"pictures",
					bad,
				]),
			).toThrow();
	});

	test("a post no channel lists loses its picture; an unread analysis deletes nothing", () => {
		const { dir, jobs, pictures } = setup();
		pictures.fill(
			analysis([
				video("instagram", "a", { thumbnailUrl: IG_PIC }),
				video("instagram", "bb", { thumbnailUrl: IG_PIC }),
			]),
			"c",
		);
		for (const job of jobs) job.store(JPEG, "jpg");
		const folder = join(dir, "publishing", "pictures");
		pictures.sweep(null);
		expect(readdirSync(folder)).toHaveLength(2);
		pictures.sweep(analysis([video("instagram", "a")]));
		expect(readdirSync(folder)).toHaveLength(1);
		expect(existsSync(folder)).toBe(true);
	});
});
