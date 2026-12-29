// What a phone knows of its cards' pictures over time (#2936): on their way, there, none, and asked for again when a
// request or a file did not come. The daemon is the test's own.
import { afterAll, afterEach, beforeEach, expect, test } from "bun:test";
import type {
	PictureItem,
	ThumbnailsState,
} from "../src/entities/reference/lib/picture-requests.ts";
import { usePhonePictures } from "../src/pages/projects/model/use-phone-pictures.ts";
import { runHook, until } from "./run-hook.ts";

const AGAIN = 40;
const HELD = "instagram:FixtureCard1";
const BARE = "tiktok:7000000000000000001";
const at = (id: string) =>
	`/api/discover/candidates/${encodeURIComponent(id)}/thumbnail?f=fixture.png`;
const idle: ThumbnailsState = { available: true, pending: 0, paused: [] };

const realFetch = globalThis.fetch;
let mac: {
	asked: string[][];
	/** What it says of one card. */
	of: (id: string) => Omit<PictureItem, "id">;
	thumbnails: ThumbnailsState;
	/** Instead of an answer: no answer at all, or this code with its status. */
	fails: "lost" | { code: string; status: number } | undefined;
	/** The next request hangs until this says how it ends. */
	hangs: Promise<void> | undefined;
};
let page: ReturnType<typeof runHook<ReturnType<typeof usePhonePictures>>>;
beforeEach(() => {
	mac = {
		asked: [],
		of: (id) => ({ state: "stored", picture: at(id) }),
		thumbnails: idle,
		fails: undefined,
		hangs: undefined,
	};
	globalThis.fetch = (async (path: string, init: RequestInit) => {
		expect(path).toBe("/api/discover/thumbnails");
		const { ids, ...more } = JSON.parse(String(init.body));
		// a device that says more than the ids is refused
		expect(more).toEqual({});
		mac.asked.push(ids);
		const { fails, hangs } = mac;
		mac.hangs = undefined;
		await hangs;
		if (fails === "lost") throw new TypeError("Failed to fetch");
		if (fails)
			return Response.json(
				{ ok: false, error: { code: fails.code } },
				{ status: fails.status },
			);
		return Response.json({
			ok: true,
			items: ids.map((id: string) => ({ id, ...mac.of(id) })),
			thumbnails: mac.thumbnails,
		});
	}) as typeof fetch;
	page = runHook(() => usePhonePictures(AGAIN));
});
afterEach(() => page.end());
afterAll(() => {
	globalThis.fetch = realFetch;
});

const known = (id: string) => page.now().known.get(id);

test("the cards of a screen are asked about together, and one the Mac holds is there with its address", async () => {
	expect(known(HELD)).toBeUndefined();
	page.now().ask(HELD);
	page.now().ask(BARE);
	await until(() => typeof known(BARE) === "object", "both pictures");
	expect(mac.asked).toEqual([[HELD, BARE]]);
	expect(known(HELD)).toEqual({ url: at(HELD) });
	expect(known(BARE)).toEqual({ url: at(BARE) });
	expect(page.now().rests).toBeNull();
});

test("one the Mac has to fetch is on its way until the Mac says it is there", async () => {
	mac.of = () => ({ state: "queued" });
	page.now().ask(BARE);
	await until(() => mac.asked.length >= 3, "it is asked about again");
	expect(known(BARE)).toBe("coming");
	mac.of = (id) => ({ state: "stored", picture: at(id) });
	await until(() => known(BARE) !== "coming", "the picture");
	expect(known(BARE)).toEqual({ url: at(BARE) });
	const { length } = mac.asked;
	await Bun.sleep(AGAIN * 3);
	expect(mac.asked).toHaveLength(length);
});

test("one the Mac cannot get has none, and is not asked about again", async () => {
	for (const state of ["failed", "unavailable", "skipped", "queue_full"]) {
		mac.of = () => ({ state });
		const id = `${BARE}-${state}`;
		page.now().ask(id);
		await until(() => known(id) === "none", state);
	}
	const { length } = mac.asked;
	await Bun.sleep(AGAIN * 3);
	expect(mac.asked).toHaveLength(length);
});

test("a service that refuses is named while it is left alone, and then its cards are to ask again", async () => {
	// a time that is as good as over: the phone still waits a little, as its clock may be ahead of the Mac's
	const paused = { until: new Date(Date.now() + 1).toISOString() };
	mac.of = () => ({ state: "paused", ...paused });
	mac.thumbnails = {
		...idle,
		paused: [{ platform: "instagram", reason: "rate_limited", ...paused }],
	};
	const { ask } = page.now();
	ask(HELD);
	await until(() => known(HELD) === "none", "the answer");
	expect(page.now().rests).toContain("Instagram 그림 받기를");
	await Bun.sleep(AGAIN * 3);
	expect(page.now().ask).toBe(ask);
	await until(() => page.now().ask !== ask, "the way to ask is new");
	expect(page.now().rests).toBeNull();
	expect(mac.asked).toHaveLength(1);
});

test("a request that comes to nothing says nothing of its cards, and the cards on screen are to ask again", async () => {
	page.now().ask(HELD);
	await until(() => typeof known(HELD) === "object", "the first picture");
	for (const fails of [
		"lost",
		// Tailscale was slow to say whose device it is, or the daemon stumbled
		{ code: "tailnet_unverified", status: 403 },
		{ code: "internal", status: 500 },
	] as const) {
		const id = `${BARE}-${JSON.stringify(fails)}`;
		mac.asked = [];
		mac.fails = fails;
		const before = page.now().ask;
		before(id);
		await until(() => page.now().ask !== before, "the way to ask is new");
		expect(known(id)).toBeUndefined();
		expect(known(HELD)).toEqual({ url: at(HELD) });
		mac.fails = undefined;
		page.now().ask(id);
		await until(() => typeof known(id) === "object", "the picture");
		expect(mac.asked).toEqual([[id], [id]]);
	}
});

test("a refused request leaves its cards without a picture and is not sent again", async () => {
	mac.fails = { code: "tailnet_device_not_allowed", status: 403 };
	const { ask } = page.now();
	ask(BARE);
	await until(() => known(BARE) === "none", "the refusal");
	await Bun.sleep(AGAIN * 3);
	expect(page.now().ask).toBe(ask);
	expect(mac.asked).toHaveLength(1);
});

test("a request that fails late takes nothing from what was asked after it", async () => {
	let fail = () => {};
	mac.hangs = new Promise((done) => {
		fail = done;
	});
	mac.fails = "lost";
	const before = page.now().ask;
	before(HELD);
	await until(() => mac.asked.length === 1, "the request that hangs");
	before(BARE);
	await until(() => page.now().ask !== before, "the way to ask is new");
	mac.fails = undefined;
	page.now().ask(HELD);
	await until(() => typeof known(HELD) === "object", "the picture");
	const { ask } = page.now();
	fail();
	await Bun.sleep(AGAIN * 3);
	expect(known(HELD)).toEqual({ url: at(HELD) });
	expect(page.now().ask).toBe(ask);
});

test("a picture whose file does not come is asked for again, and after three reads there is none", async () => {
	for (const read of [1, 2, 3]) {
		const { ask } = page.now();
		ask(HELD);
		await until(() => typeof known(HELD) === "object", `address ${read}`);
		// the card and the open sheet both draw it: that is one read
		page.now().lost(HELD);
		page.now().lost(HELD);
		if (read === 3) break;
		await until(() => page.now().ask !== ask, "the way to ask is new");
		expect(known(HELD)).toBe("coming");
	}
	await until(() => known(HELD) === "none", "it is given up");
	const { ask } = page.now();
	await Bun.sleep(AGAIN * 3);
	expect(page.now().ask).toBe(ask);
	expect(mac.asked).toHaveLength(3);
});
