import { describe, expect, test } from "bun:test";
import {
	createRequester,
	type PictureAnswer,
	pauseLine,
	wantsCandidatePicture,
	wantsRowPicture,
} from "../src/pages/projects/lib/picture-requests.ts";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Waits for something that should happen, for at most 4 s; the assertion that follows says what is there. */
const until = async (done: () => boolean) => {
	const deadline = Date.now() + 4_000;
	while (!done() && Date.now() < deadline) await wait(5);
};

describe("which cards ask for a picture", () => {
	const card = {
		platform: "tiktok",
		url: "https://www.tiktok.com/@a/video/1",
		thumbnail_url: null,
		preview: undefined,
	} as const;
	test("a TikTok or Instagram candidate with a link and no picture of any kind", () => {
		expect(wantsCandidatePicture(card)).toBe(true);
		expect(wantsCandidatePicture({ ...card, platform: "instagram" })).toBe(
			true,
		);
		// YouTube builds its own address; a card that has a picture, or no link, asks for nothing
		expect(wantsCandidatePicture({ ...card, platform: "youtube" })).toBe(false);
		expect(
			wantsCandidatePicture({
				...card,
				thumbnail_url: "https://i.ytimg.com/vi/abcdefghijk/hqdefault.jpg",
			}),
		).toBe(false);
		expect(
			wantsCandidatePicture({
				...card,
				preview: {
					kind: "image",
					url: "/api/discover/candidates/x/thumbnail?f=a.png",
				},
			}),
		).toBe(false);
		expect(
			wantsCandidatePicture({
				...card,
				preview: { kind: "video", url: "/api/projects/p/media/a" },
			}),
		).toBe(false);
		expect(wantsCandidatePicture({ ...card, url: "" })).toBe(false);
	});

	test("a dataset row of the same kind whose link names its own post", () => {
		const row = { platform: "tiktok", picture: null, saveable: true };
		expect(wantsRowPicture(row)).toBe(true);
		expect(wantsRowPicture({ ...row, platform: "instagram" })).toBe(true);
		expect(wantsRowPicture({ ...row, platform: "youtube" })).toBe(false);
		expect(wantsRowPicture({ ...row, platform: "reddit" })).toBe(false);
		expect(wantsRowPicture({ ...row, picture: "/api/x" })).toBe(false);
		expect(wantsRowPicture({ ...row, saveable: false })).toBe(false);
	});
});

describe("the one line when a platform is left alone", () => {
	test("nothing is said when nothing is paused or the daemon is not asked", () => {
		expect(pauseLine(null)).toBeNull();
		expect(pauseLine(undefined)).toBeNull();
		expect(pauseLine({ available: true, pending: 0, paused: [] })).toBeNull();
		// no yt-dlp: the feature is off, quietly
		expect(pauseLine({ available: false, pending: 0, paused: [] })).toBeNull();
	});

	test("it names the platform, why, the time it waits until, and what the cards look like meanwhile", () => {
		const line = pauseLine({
			available: true,
			pending: 0,
			paused: [
				{
					platform: "tiktok",
					reason: "rate_limited",
					until: "2026-12-17T03:30:00.000Z",
				},
			],
		});
		expect(line).toContain("TikTok");
		expect(line).toContain("요청이 너무 많다는 답");
		expect(line).toContain("그림 받기를");
		expect(line).toContain("까지 쉽니다");
		expect(line).toContain("미리보기 없음");
		// one line, no address, no tool's words
		expect(line).not.toContain("\n");
		expect(line).not.toContain("http");
	});
});

describe("asking for the cards on screen", () => {
	function setup(
		answer: (ids: string[]) => PictureAnswer | Promise<PictureAnswer>,
		options: { now?: () => number; batch?: number } = {},
	) {
		const sent: string[][] = [];
		const answers: PictureAnswer[] = [];
		const requester = createRequester({
			send: async (ids) => {
				sent.push(ids);
				return await answer(ids);
			},
			onAnswer: (a) => answers.push(a),
			delayMs: 5,
			pollMs: 25,
			batch: 3,
			...options,
		});
		return { requester, sent, answers };
	}
	const stored = (ids: string[]): PictureAnswer => ({
		items: ids.map((id) => ({ id, state: "stored" })),
		thumbnails: { available: true, pending: 0, paused: [] },
	});

	test("cards that come on screen together are one request, and a card is asked once", async () => {
		const { requester, sent } = setup(stored);
		for (const id of ["a", "b", "a", "c", "b"]) requester.ask(id);
		await wait(40);
		expect(sent).toEqual([["a", "b", "c"]]);
		requester.ask("a");
		requester.ask("d");
		await wait(40);
		expect(sent).toEqual([["a", "b", "c"], ["d"]]);
		requester.stop();
	});

	test("more than a batch goes in batches", async () => {
		const { requester, sent } = setup(stored);
		for (const id of ["a", "b", "c", "d", "e"]) requester.ask(id);
		// the second batch's timer starts when the first one ran, so a fixed wait can end between the two
		await until(() => sent.length >= 2);
		// and no third one follows
		await wait(20);
		expect(sent).toEqual([
			["a", "b", "c"],
			["d", "e"],
		]);
		requester.stop();
	});

	test("a card the daemon queued is asked about again until it is stored, and the answer says so", async () => {
		let round = 0;
		const { requester, sent, answers } = setup((ids) => {
			round++;
			return {
				items: ids.map((id) =>
					round < 3
						? { id, state: "queued" }
						: { id, state: "stored", picture: `/api/p/${id}` },
				),
			};
		});
		requester.ask("a");
		await until(() => answers.some((a) => a.items[0]?.state === "stored"));
		expect(sent.length).toBeGreaterThanOrEqual(3);
		expect(sent.every((s) => s.join() === "a")).toBe(true);
		expect(answers.at(-1)?.items).toEqual([
			{ id: "a", state: "stored", picture: "/api/p/a" },
		]);
		// once stored it is not asked about any more
		const count = sent.length;
		await wait(80);
		expect(sent).toHaveLength(count);
		requester.stop();
	});

	test("when more cards wait than a batch holds, each of them is asked about in its turn", async () => {
		const { requester, sent } = setup((ids) => ({
			items: ids.map((id) => ({ id, state: "queued" })),
		}));
		for (const id of ["a", "b", "c", "d", "e"]) requester.ask(id);
		await until(() => sent.length >= 5);
		requester.stop();
		// the first two brought the five; "d" and "e" are not left behind the three that came before them
		expect(new Set(sent.slice(2).flat())).toEqual(
			new Set(["a", "b", "c", "d", "e"]),
		);
	});

	test("a card the daemon will not fetch is not asked again; one on a paused platform is, after the pause", async () => {
		let clock = 1_000_000;
		const { requester, sent } = setup(
			(ids) => ({
				items: ids.map((id) =>
					id === "failed"
						? { id, state: "failed", reason: "tool_failed" }
						: id === "paused"
							? {
									id,
									state: "paused",
									until: new Date(clock + 3_600_000).toISOString(),
								}
							: id === "full"
								? { id, state: "queue_full" }
								: { id, state: "skipped" },
				),
			}),
			{ now: () => clock, batch: 10 },
		);
		for (const id of ["failed", "paused", "full", "skipped"]) requester.ask(id);
		await wait(40);
		expect(sent).toHaveLength(1);
		for (const id of ["failed", "paused", "full", "skipped"]) requester.ask(id);
		await wait(40);
		expect(sent).toHaveLength(1);
		// half an hour on: still paused. An hour on: asked again; a full queue is tried again sooner
		clock += 1_800_000;
		requester.ask("paused");
		requester.ask("full");
		await wait(40);
		expect(sent.at(-1)).toEqual(["full"]);
		clock += 1_800_001;
		requester.ask("paused");
		await wait(40);
		expect(sent.at(-1)).toEqual(["paused"]);
		requester.stop();
	});

	test("a request that did not get an answer leaves the card free to be asked again", async () => {
		let fail = true;
		const { requester, sent } = setup((ids) => {
			if (fail) throw new Error("the daemon did not answer");
			return stored(ids);
		});
		requester.ask("a");
		await wait(40);
		expect(sent).toHaveLength(1);
		fail = false;
		requester.ask("a");
		await wait(40);
		expect(sent).toHaveLength(2);
		requester.stop();
	});

	test("after stop nothing is asked", async () => {
		const { requester, sent } = setup(stored);
		requester.ask("a");
		requester.stop();
		requester.ask("b");
		await wait(40);
		expect(sent).toEqual([]);
	});
});
