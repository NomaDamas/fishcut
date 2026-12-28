// The queue of card pictures (glossary 후보 썸네일, #2229) with a stand-in yt-dlp and a stand-in picture server: what it
// asks, what it refuses, how it spaces and pauses, and that no address of a picture server is ever kept or told.
import {
	afterEach,
	describe,
	expect,
	setDefaultTimeout,
	spyOn,
	test,
} from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DiscoveryThumbnailExtension } from "@fishcut/core/discovery";
import type { ThumbnailPlatform } from "@fishcut/core/discovery/thumbnail-fetch";
import {
	ThumbnailFetcher,
	type ThumbnailFetchOptions,
	type ThumbnailJob,
	type ThumbnailOutcome,
	type ThumbnailRequest,
} from "../src/thumbnail-fetcher.ts";
import {
	fakePictureServer,
	fakeYtDlp,
	JPEG,
	PNG,
	until,
	WEBP,
} from "./thumbnail-stand-ins.ts";

// a stand-in yt-dlp is a program that starts: on a loaded machine that takes more than the default 5 s now and then
setDefaultTimeout(30_000);

const TIKTOK = "https://www.tiktok.com/@fixture_a/video/7000000000000000001";
const TIKTOK_2 = "https://www.tiktok.com/@fixture_a/video/7000000000000000002";
const TIKTOK_3 = "https://www.tiktok.com/@fixture_a/video/7000000000000000003";
const INSTAGRAM = "https://www.instagram.com/reel/FixtureAAA1/";
const TT_PIC =
	"https://p16-common-sign.tiktokcdn.com/obj/fixture-a.jpg?x-sig=one";
const IG_PIC =
	"https://scontent-fix1-1.cdninstagram.com/v/fixture-b.jpg?sig=two";

const dirs: string[] = [];
const fetchers: ThumbnailFetcher[] = [];
afterEach(() => {
	for (const f of fetchers.splice(0)) f.stop();
	for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function setup(options: Partial<ThumbnailFetchOptions> = {}) {
	const dir = mkdtempSync(join(tmpdir(), "fishcut-thumbs."));
	dirs.push(dir);
	const tool = fakeYtDlp(join(dir, "bin"));
	const pictures = fakePictureServer();
	const clock = { now: Date.now() };
	const fetcher = new ThumbnailFetcher({
		program: tool.program,
		fetch: pictures.fetch,
		gapMs: 0,
		now: () => clock.now,
		...options,
	});
	fetchers.push(fetcher);
	const stored: {
		key: string;
		bytes: Uint8Array;
		extension: DiscoveryThumbnailExtension;
	}[] = [];
	const job = (
		key: string,
		platform: ThumbnailPlatform,
		link: string,
		keep: ThumbnailJob["store"] = (bytes, extension) => {
			stored.push({ key, bytes, extension });
			return true;
		},
	): ThumbnailJob => ({ key, platform, link, store: keep });
	return { dir, tool, pictures, clock, fetcher, stored, job };
}

async function outcome(asked: ThumbnailRequest): Promise<ThumbnailOutcome> {
	if (asked.state !== "queued") throw new Error(`not queued: ${asked.state}`);
	return await asked.done;
}

describe("one card's picture", () => {
	test("yt-dlp names the address, the picture is fetched and kept, and what was asked is exactly that", async () => {
		const { tool, pictures, fetcher, stored, job } = setup();
		tool.always({ out: TT_PIC });
		pictures.set(TT_PIC, { body: PNG });
		const done = await outcome(fetcher.request(job("a", "tiktok", TIKTOK)));
		expect(done).toEqual({ state: "stored" });
		expect(stored).toHaveLength(1);
		expect(stored[0]?.extension).toBe("png");
		expect([...(stored[0]?.bytes ?? [])]).toEqual([...PNG]);
		// yt-dlp: the one command, the link last after `--`
		const calls = tool.calls();
		expect(calls).toHaveLength(1);
		expect(calls[0]?.args).toEqual([
			"--ignore-config",
			"--no-playlist",
			"--skip-download",
			"--print",
			"thumbnail",
			"--",
			TIKTOK,
		]);
		// the picture server: one plain GET, no redirect followed by the daemon, no credentials, no cookie
		expect(pictures.requests).toHaveLength(1);
		const sent = pictures.requests[0];
		expect(sent?.url).toBe(TT_PIC);
		expect(sent?.init.method).toBe("GET");
		expect(sent?.init.redirect).toBe("manual");
		expect(sent?.init.credentials).toBe("omit");
		const headers = new Headers(sent?.init.headers);
		expect(headers.get("cookie")).toBeNull();
		expect(headers.get("authorization")).toBeNull();
	});

	test("JPEG and WebP are pictures too, by their first bytes", async () => {
		const { tool, pictures, fetcher, stored, job } = setup();
		tool.perLink({
			[TIKTOK]: { out: TT_PIC },
			[INSTAGRAM]: { out: IG_PIC },
		});
		pictures.set(TT_PIC, { body: JPEG });
		pictures.set(IG_PIC, { body: WEBP });
		expect(await outcome(fetcher.request(job("a", "tiktok", TIKTOK)))).toEqual({
			state: "stored",
		});
		expect(
			await outcome(fetcher.request(job("b", "instagram", INSTAGRAM))),
		).toEqual({ state: "stored" });
		expect(stored.map((s) => s.extension)).toEqual(["jpg", "webp"]);
	});

	test("the address is never kept, told or logged: no outcome, status or answer holds it", async () => {
		const { tool, pictures, fetcher, job } = setup();
		tool.always({ out: TT_PIC });
		pictures.set(TT_PIC, { status: 404 });
		const done = await outcome(fetcher.request(job("a", "tiktok", TIKTOK)));
		const told = JSON.stringify([
			done,
			fetcher.status(),
			fetcher.refusal("a", "tiktok"),
		]);
		expect(told).not.toContain("tiktokcdn");
		expect(told).not.toContain("x-sig");
	});
});

describe("a link that is not a page of the job's platform (#2287)", () => {
	test("never reaches yt-dlp: a host on the network, another platform's page, a port, a user name", async () => {
		const { tool, pictures, fetcher, stored, job } = setup();
		tool.always({ out: TT_PIC });
		pictures.set(TT_PIC, { body: PNG });
		const links = [
			["lan", "tiktok", "https://192.168.0.1/x"],
			["loopback", "instagram", "https://127.0.0.1/reel/FixtureAAA1/"],
			["internal", "tiktok", "https://metadata.internal/@fixture_a/video/1"],
			["other platform", "tiktok", INSTAGRAM],
			[
				"port",
				"tiktok",
				TIKTOK.replace("www.tiktok.com", "www.tiktok.com:8443"),
			],
			[
				"user name",
				"tiktok",
				TIKTOK.replace("www.tiktok.com", "fixture:@www.tiktok.com"),
			],
		] as const;
		for (const [key, platform, link] of links)
			expect(await outcome(fetcher.request(job(key, platform, link)))).toEqual({
				state: "failed",
				reason: "bad_link",
			});
		expect(tool.calls()).toHaveLength(0);
		expect(pictures.requests).toHaveLength(0);
		expect(stored).toHaveLength(0);
		// the platform is not paused by it: the next card's own link is asked as before
		expect(await outcome(fetcher.request(job("ok", "tiktok", TIKTOK)))).toEqual(
			{
				state: "stored",
			},
		);
		expect(tool.calls().map((c) => c.args.at(-1))).toEqual([TIKTOK]);
	});

	test("with a sync's address, the address is still used, and a bad link is not tried when it has expired", async () => {
		const { tool, pictures, fetcher } = setup();
		const old = `${IG_PIC}&old=1`;
		pictures.set(IG_PIC, { body: JPEG });
		pictures.set(old, { status: 403 });
		tool.always({ out: IG_PIC });
		const ask = (key: string, address: string) =>
			fetcher.request({
				key,
				platform: "instagram",
				address: new URL(address),
				link: "https://192.168.0.1/x",
				store: () => true,
			});
		expect(await outcome(ask("fresh", IG_PIC))).toEqual({ state: "stored" });
		expect(await outcome(ask("expired", old))).toEqual({
			state: "failed",
			reason: "bad_link",
		});
		expect(tool.calls()).toHaveLength(0);
	});
});

describe("a picture address a sync already has (#2197)", () => {
	test("it is fetched first, without yt-dlp", async () => {
		const { tool, pictures, fetcher, stored } = setup();
		pictures.set(IG_PIC, { body: JPEG });
		const done = await outcome(
			fetcher.request({
				key: "post",
				platform: "instagram",
				address: new URL(IG_PIC),
				link: INSTAGRAM,
				store: (bytes, extension) => {
					stored.push({ key: "post", bytes, extension });
					return true;
				},
			}),
		);
		expect(done).toEqual({ state: "stored" });
		expect(stored.map((s) => s.extension)).toEqual(["jpg"]);
		expect(tool.calls()).toHaveLength(0);
	});

	test("an expired one (403) goes on to yt-dlp and pauses nothing", async () => {
		const { tool, pictures, fetcher, stored } = setup({ pauseAfter: 1 });
		const old = `${IG_PIC}&old=1`;
		pictures.set(old, { status: 403 });
		pictures.set(IG_PIC, { body: PNG });
		tool.always({ out: IG_PIC });
		const keep = (bytes: Uint8Array, extension: "png" | "jpg" | "webp") => {
			stored.push({ key: "post", bytes, extension });
			return true;
		};
		const done = await outcome(
			fetcher.request({
				key: "post",
				platform: "instagram",
				address: new URL(old),
				link: INSTAGRAM,
				store: keep,
			}),
		);
		expect(done).toEqual({ state: "stored" });
		expect(tool.calls()).toHaveLength(1);
		expect(fetcher.status().paused).toEqual([]);
		// without a link, the expired address is the item's own failure
		const alone = await outcome(
			fetcher.request({
				key: "alone",
				platform: "instagram",
				address: new URL(old),
				store: keep,
			}),
		);
		expect(alone).toEqual({ state: "failed", reason: "fetch_failed" });
		expect(fetcher.status().paused).toEqual([]);
	});

	test("with no yt-dlp, a job with an address still runs; one without is unavailable", async () => {
		const { pictures, fetcher, stored } = setup({
			program: undefined,
			env: { PATH: "" },
		});
		pictures.set(TT_PIC, { body: PNG });
		const keep = (bytes: Uint8Array, extension: "png" | "jpg" | "webp") => {
			stored.push({ key: "t", bytes, extension });
			return true;
		};
		expect(
			await outcome(
				fetcher.request({
					key: "t",
					platform: "tiktok",
					address: new URL(TT_PIC),
					store: keep,
				}),
			),
		).toEqual({ state: "stored" });
		expect(
			fetcher.request({
				key: "u",
				platform: "tiktok",
				link: TIKTOK,
				store: keep,
			}).state,
		).toBe("unavailable");
	});
});

describe("what yt-dlp may name", () => {
	test("NA, nothing, another host, http and another platform's host are refused before any fetch", async () => {
		const { tool, pictures, fetcher, job } = setup();
		const cases: [string, string | undefined, string][] = [
			["na", "NA", "no_address"],
			["empty", "", "no_address"],
			["other", "https://evil.example/a.jpg", "bad_address"],
			["http", "http://p16.tiktokcdn.com/a.jpg", "bad_address"],
			[
				"lookalike",
				"https://p16.tiktokcdn.com.evil.example/a.jpg",
				"bad_address",
			],
			["instagram's", "https://scontent.cdninstagram.com/a.jpg", "bad_address"],
		];
		for (const [key, out, reason] of cases) {
			tool.always({ out });
			const done = await outcome(fetcher.request(job(key, "tiktok", TIKTOK)));
			expect(done, key).toEqual({
				state: "failed",
				reason,
			} as ThumbnailOutcome);
		}
		expect(pictures.requests).toHaveLength(0);
	});

	test("a yt-dlp that fails is the card's failure; one that says 429 or login or 403 is a refusal that pauses the platform when it is the last one allowed", async () => {
		const { tool, fetcher, job } = setup({ pauseMs: 60_000, pauseAfter: 1 });
		tool.always({ err: "ERROR: [TikTok] 1: Video not available", code: 1 });
		expect(await outcome(fetcher.request(job("a", "tiktok", TIKTOK)))).toEqual({
			state: "failed",
			reason: "tool_failed",
		});
		expect(fetcher.status().paused).toEqual([]);
		tool.always({ err: "ERROR: HTTP Error 429: Too Many Requests", code: 1 });
		expect(
			await outcome(fetcher.request(job("b", "tiktok", TIKTOK_2))),
		).toEqual({
			state: "paused",
			reason: "rate_limited",
		});
		tool.always({
			err: "Requested content is not available, rate-limit reached or login required",
			code: 1,
		});
		expect(
			await outcome(fetcher.request(job("c", "instagram", INSTAGRAM))),
		).toEqual({ state: "paused", reason: "rate_limited" });
		expect(
			fetcher
				.status()
				.paused.map((p) => p.platform)
				.sort(),
		).toEqual(["instagram", "tiktok"]);
	});

	test("a yt-dlp that does not finish is stopped and is the card's failure", async () => {
		const { tool, fetcher, job } = setup({ runMs: 250 });
		tool.always({ out: TT_PIC, delayMs: 5000 });
		const at = Date.now();
		expect(await outcome(fetcher.request(job("a", "tiktok", TIKTOK)))).toEqual({
			state: "failed",
			reason: "timeout",
		});
		expect(Date.now() - at).toBeLessThan(4000);
	});
});

describe("the picture fetch", () => {
	test("a redirect inside the same host is followed; to another host, a plain page or with no place, it is not", async () => {
		const { tool, pictures, fetcher, stored, job } = setup();
		tool.always({ out: TT_PIC });
		// inside the host: followed once
		pictures.set(TT_PIC, {
			status: 302,
			headers: {
				location: "https://p16-common-sign.tiktokcdn.com/obj/moved.jpg",
			},
		});
		pictures.set("https://p16-common-sign.tiktokcdn.com/obj/moved.jpg", {
			body: PNG,
		});
		expect(await outcome(fetcher.request(job("a", "tiktok", TIKTOK)))).toEqual({
			state: "stored",
		});
		expect(stored).toHaveLength(1);
		expect(pictures.requests).toHaveLength(2);

		// to another host of the same suffix: not followed (only the first request goes out)
		pictures.requests.length = 0;
		pictures.set(TT_PIC, {
			status: 301,
			headers: { location: "https://p19-other.tiktokcdn.com/obj/a.jpg" },
		});
		pictures.set("https://p19-other.tiktokcdn.com/obj/a.jpg", { body: PNG });
		expect(
			await outcome(fetcher.request(job("b", "tiktok", TIKTOK_2))),
		).toEqual({
			state: "failed",
			reason: "redirect_refused",
		});
		expect(pictures.requests.map((r) => r.url)).toEqual([TT_PIC]);

		// to a host outside the platform's picture hosts, to http, to nowhere
		for (const [key, location] of [
			["c", "https://evil.example/a.jpg"],
			["d", "http://p16-common-sign.tiktokcdn.com/obj/a.jpg"],
			["e", undefined],
		] as const) {
			pictures.requests.length = 0;
			pictures.set(TT_PIC, {
				status: 302,
				headers: location ? { location } : {},
			});
			expect(
				await outcome(fetcher.request(job(key, "tiktok", `${TIKTOK}?${key}`))),
			).toEqual({ state: "failed", reason: "redirect_refused" });
			expect(pictures.requests).toHaveLength(1);
		}
		expect(stored).toHaveLength(1);
	});

	test("a chain of redirects ends after a few, a refusal never loops", async () => {
		const { tool, pictures, fetcher, job } = setup();
		tool.always({ out: TT_PIC });
		const hop = (n: number) =>
			`https://p16-common-sign.tiktokcdn.com/obj/hop-${n}.jpg`;
		pictures.set(TT_PIC, { status: 302, headers: { location: hop(1) } });
		for (let i = 1; i < 10; i++)
			pictures.set(hop(i), { status: 302, headers: { location: hop(i + 1) } });
		expect(await outcome(fetcher.request(job("a", "tiktok", TIKTOK)))).toEqual({
			state: "failed",
			reason: "redirect_refused",
		});
		expect(pictures.requests.length).toBeLessThanOrEqual(3);
	});

	test("what is not a picture, an empty body and a picture over 5 MB are refused; 5 MB itself is not", async () => {
		const { tool, pictures, fetcher, stored, job } = setup();
		tool.always({ out: TT_PIC });
		const MAX = 5 * 1024 * 1024;
		const sized = (n: number) => {
			const bytes = new Uint8Array(n);
			bytes.set(PNG);
			return bytes;
		};
		const cases: [string, Parameters<typeof pictures.set>[1], string][] = [
			["html", { body: "<html>login</html>" }, "not_a_picture"],
			["empty", { body: new Uint8Array(0) }, "not_a_picture"],
			[
				"svg",
				{ body: "<svg xmlns='http://www.w3.org/2000/svg'/>" },
				"not_a_picture",
			],
			// said in the header: not even read
			[
				"declared",
				{ body: PNG, headers: { "content-length": String(MAX + 1) } },
				"too_large",
			],
			// not said: counted as it arrives
			["streamed", { endless: true }, "too_large"],
			["one over", { body: sized(MAX + 1) }, "too_large"],
		];
		for (const [key, reply, reason] of cases) {
			pictures.set(TT_PIC, reply);
			const done = await outcome(fetcher.request(job(key, "tiktok", TIKTOK)));
			expect(done, key).toEqual({
				state: "failed",
				reason,
			} as ThumbnailOutcome);
		}
		expect(stored).toHaveLength(0);
		pictures.set(TT_PIC, { body: sized(MAX) });
		expect(
			await outcome(fetcher.request(job("max", "tiktok", TIKTOK))),
		).toEqual({
			state: "stored",
		});
		expect(stored[0]?.bytes.byteLength).toBe(MAX);
	});

	test("a server error is the picture's failure; 429 and 403 are the platform's refusal; a dead connection is a failure", async () => {
		const { tool, pictures, fetcher, job } = setup({ pauseMs: 60_000 });
		tool.always({ out: TT_PIC });
		pictures.set(TT_PIC, { status: 404 });
		expect(await outcome(fetcher.request(job("a", "tiktok", TIKTOK)))).toEqual({
			state: "failed",
			reason: "fetch_failed",
		});
		pictures.set(TT_PIC, { status: 403 });
		expect(
			await outcome(fetcher.request(job("b", "tiktok", TIKTOK_2))),
		).toEqual({
			state: "paused",
			reason: "blocked",
		});
		// a fresh queue for the dead connection
		const other = setup({
			fetch: async () => {
				throw new Error("connection reset");
			},
		});
		other.tool.always({ out: TT_PIC });
		expect(
			await outcome(other.fetcher.request(other.job("c", "tiktok", TIKTOK))),
		).toEqual({ state: "failed", reason: "fetch_failed" });
	});
});

describe("how it keeps its distance", () => {
	test("one run at a time per platform, with a gap after each; the two platforms do not wait for each other", async () => {
		const { tool, pictures, fetcher, job } = setup({ gapMs: 220 });
		tool.always({ out: TT_PIC, delayMs: 40 });
		pictures.set(TT_PIC, { body: PNG });
		const jobs = [TIKTOK, TIKTOK_2, TIKTOK_3].map((link, i) =>
			fetcher.request(job(`t${i}`, "tiktok", link)),
		);
		const other = fetcher.request(job("i", "instagram", INSTAGRAM));
		expect(fetcher.busy).toBe(4);
		await Promise.all([...jobs, other].map((r) => outcome(r)));
		const calls = tool.calls();
		const byLink = (link: string) => calls.find((c) => c.args.at(-1) === link);
		const [t0 = 0, t1 = 0, t2 = 0] = [TIKTOK, TIKTOK_2, TIKTOK_3].map(
			(l) => byLink(l)?.at ?? 0,
		);
		const i = byLink(INSTAGRAM)?.at ?? 0;
		// tiktok: in order, each at least the gap after the one before it began (it ran 40 ms plus the gap)
		expect(t1 - t0).toBeGreaterThanOrEqual(220);
		expect(t2 - t1).toBeGreaterThanOrEqual(220);
		// instagram did not wait for the tiktok line: it started before the second tiktok run
		expect(i).toBeLessThan(t1);
		expect(fetcher.busy).toBe(0);
	});

	test("asking for the same card twice while it waits is one run", async () => {
		const { tool, pictures, fetcher, job } = setup({ gapMs: 0 });
		tool.always({ out: TT_PIC, delayMs: 60 });
		pictures.set(TT_PIC, { body: PNG });
		const first = fetcher.request(job("same", "tiktok", TIKTOK));
		const second = fetcher.request(job("same", "tiktok", TIKTOK));
		expect(fetcher.pending("same")).toBe(true);
		expect(await outcome(first)).toEqual({ state: "stored" });
		expect(await outcome(second)).toEqual({ state: "stored" });
		expect(tool.calls()).toHaveLength(1);
		expect(fetcher.pending("same")).toBe(false);
	});

	test("a card that failed is not asked again for a day, then it is", async () => {
		const { tool, clock, fetcher, job } = setup({ failureMs: 24 * 3_600_000 });
		tool.always({ err: "ERROR: Video not available", code: 1 });
		const first = await outcome(fetcher.request(job("a", "tiktok", TIKTOK)));
		expect(first).toEqual({ state: "failed", reason: "tool_failed" });
		expect(tool.calls()).toHaveLength(1);
		// within the day: told at once, nothing runs
		clock.now += 23 * 3_600_000;
		const again = fetcher.request(job("a", "tiktok", TIKTOK));
		expect(again.state).toBe("failed");
		expect(
			again.state === "failed" &&
				Date.parse(again.until) - clock.now > 0 &&
				Date.parse(again.until) - clock.now <= 3_600_000,
		).toBe(true);
		expect(tool.calls()).toHaveLength(1);
		// another card is not held back by it
		expect(fetcher.request(job("b", "tiktok", TIKTOK_2)).state).toBe("queued");
		await until(() => fetcher.busy === 0, "the other card to finish");
		// after the day: asked again
		clock.now += 2 * 3_600_000;
		const later = fetcher.request(job("a", "tiktok", TIKTOK));
		expect(later.state).toBe("queued");
		await outcome(later);
		expect(tool.calls().filter((c) => c.args.at(-1) === TIKTOK)).toHaveLength(
			2,
		);
	});

	test("a platform that refuses is left alone for an hour: every waiting card answers paused, nothing runs, the other platform goes on", async () => {
		const { tool, pictures, clock, fetcher, job } = setup({
			gapMs: 0,
			pauseMs: 3_600_000,
			pauseAfter: 1,
		});
		tool.perLink(
			{
				[TIKTOK]: {
					err: "ERROR: HTTP Error 429: Too Many Requests",
					code: 1,
					delayMs: 80,
				},
				[INSTAGRAM]: { out: IG_PIC },
			},
			{ out: TT_PIC },
		);
		pictures.set(TT_PIC, { body: PNG });
		pictures.set(IG_PIC, { body: PNG });
		const first = fetcher.request(job("a", "tiktok", TIKTOK));
		const waiting = [
			fetcher.request(job("b", "tiktok", TIKTOK_2)),
			fetcher.request(job("c", "tiktok", TIKTOK_3)),
		];
		expect(await outcome(first)).toEqual({
			state: "paused",
			reason: "rate_limited",
		});
		for (const w of waiting)
			expect(await outcome(w)).toEqual({
				state: "paused",
				reason: "rate_limited",
			});
		// only the refused run ever started
		expect(tool.calls()).toHaveLength(1);
		const status = fetcher.status();
		expect(status.paused).toHaveLength(1);
		expect(status.paused[0]?.platform).toBe("tiktok");
		expect(status.paused[0]?.reason).toBe("rate_limited");
		expect(Date.parse(status.paused[0]?.until ?? "") - clock.now).toBe(
			3_600_000,
		);
		// a new ask is turned away at once, with the time it is left alone until
		const turned = fetcher.request(job("d", "tiktok", TIKTOK_2));
		expect(turned.state).toBe("paused");
		expect(tool.calls()).toHaveLength(1);
		// the other platform is not paused
		expect(
			await outcome(fetcher.request(job("i", "instagram", INSTAGRAM))),
		).toEqual({ state: "stored" });
		// an hour later it is asked again
		clock.now += 3_600_001;
		expect(fetcher.status().paused).toEqual([]);
		const later = fetcher.request(job("e", "tiktok", TIKTOK_2));
		expect(later.state).toBe("queued");
		await outcome(later);
		expect(tool.calls()).toHaveLength(3);
	});

	describe("a refusal judged from yt-dlp's words (#2256)", () => {
		const LOGIN =
			"ERROR: [Instagram] x: Instagram sent an empty media response. Check if this post is accessible in your browser without being logged-in. If it is not, use --cookies-from-browser or --cookies for the authentication.";
		const IG = (n: number) => `https://www.instagram.com/reel/FixtureB${n}/`;
		const refuse = { err: LOGIN, code: 1 };
		const fine = { out: IG_PIC };

		test("one refusal fails only that card for an hour; the lane goes on and the next card is stored", async () => {
			const { tool, pictures, clock, fetcher, stored, job } = setup({
				pauseMs: 3_600_000,
			});
			tool.perLink({ [IG(1)]: refuse }, fine);
			pictures.set(IG_PIC, { body: PNG });
			expect(
				await outcome(fetcher.request(job("a", "instagram", IG(1)))),
			).toEqual({ state: "failed", reason: "login_required" });
			expect(fetcher.status().paused).toEqual([]);
			// held back for the pause time (1 h), not the 24 h of a link's own failure; the code is the refusal's
			const held = fetcher.refusal("a", "instagram");
			expect(held).toEqual({
				state: "failed",
				reason: "login_required",
				until: new Date(clock.now + 3_600_000).toISOString(),
			});
			expect(
				await outcome(fetcher.request(job("b", "instagram", IG(2)))),
			).toEqual({ state: "stored" });
			expect(stored.map((s) => s.key)).toEqual(["b"]);
			// after the hour the same card is asked again, and a second try can succeed
			clock.now += 3_600_001;
			tool.perLink({}, fine);
			expect(
				await outcome(fetcher.request(job("a", "instagram", IG(1)))),
			).toEqual({ state: "stored" });
		});

		test("three in a row pause the platform for pauseMs, the waiting cards go with it, the other platform runs", async () => {
			const { tool, pictures, clock, fetcher, job } = setup({
				pauseMs: 3_600_000,
			});
			pictures.set(IG_PIC, { body: PNG });
			pictures.set(TT_PIC, { body: PNG });
			tool.perLink({ [TIKTOK]: { out: TT_PIC } }, refuse);
			const asked = [1, 2, 3, 4, 5].map((n) =>
				fetcher.request(job(`k${n}`, "instagram", IG(n))),
			);
			const done = await Promise.all(asked.map((a) => outcome(a)));
			expect(done.map((d) => d.state)).toEqual([
				"failed",
				"failed",
				"paused",
				"paused",
				"paused",
			]);
			expect(done[2]).toEqual({ state: "paused", reason: "login_required" });
			// the card that came third was the one that paused; the fourth and fifth never ran
			expect(tool.calls()).toHaveLength(3);
			const status = fetcher.status();
			expect(status.paused).toHaveLength(1);
			expect(status.paused[0]?.platform).toBe("instagram");
			expect(Date.parse(status.paused[0]?.until ?? "") - clock.now).toBe(
				3_600_000,
			);
			expect(fetcher.request(job("z", "instagram", IG(6))).state).toBe(
				"paused",
			);
			expect(
				await outcome(fetcher.request(job("t", "tiktok", TIKTOK))),
			).toEqual({ state: "stored" });
			// after the pause the count starts again: two more refusals do not pause
			clock.now += 3_600_001;
			for (const n of [7, 8]) {
				expect(
					await outcome(fetcher.request(job(`m${n}`, "instagram", IG(n)))),
				).toEqual({ state: "failed", reason: "login_required" });
			}
			expect(fetcher.status().paused).toEqual([]);
		});

		test("a picture kept in between clears the count: refusal, stored, refusal, refusal does not pause", async () => {
			const { tool, pictures, fetcher, job } = setup();
			pictures.set(IG_PIC, { body: PNG });
			tool.perLink({ [IG(2)]: fine }, refuse);
			const states: string[] = [];
			for (const n of [1, 2, 3, 4]) {
				const done = await outcome(
					fetcher.request(job(`k${n}`, "instagram", IG(n))),
				);
				states.push(done.state);
			}
			expect(states).toEqual(["failed", "stored", "failed", "failed"]);
			expect(fetcher.status().paused).toEqual([]);
			// a third refusal since the picture does pause
			expect(
				await outcome(fetcher.request(job("k5", "instagram", IG(5)))),
			).toEqual({ state: "paused", reason: "login_required" });
		});

		test("a link's own failure neither adds nor clears the count", async () => {
			const { tool, fetcher, job } = setup();
			tool.perLink(
				{
					[IG(2)]: {
						err: "ERROR: [Instagram] x: Video not available",
						code: 1,
					},
					[IG(4)]: { out: "NA" },
				},
				refuse,
			);
			const states: string[] = [];
			for (const n of [1, 2, 3, 4, 5]) {
				const done = await outcome(
					fetcher.request(job(`k${n}`, "instagram", IG(n))),
				);
				states.push(`${done.state}:${"reason" in done ? done.reason : ""}`);
			}
			// refusal, own failure, refusal, own failure, refusal: the third refusal pauses
			expect(states).toEqual([
				"failed:login_required",
				"failed:tool_failed",
				"failed:login_required",
				"failed:no_address",
				"paused:login_required",
			]);
		});

		test("pauseAfter is an option: two are enough when it says two", async () => {
			const { tool, fetcher, job } = setup({ pauseAfter: 2 });
			tool.always(refuse);
			expect(
				await outcome(fetcher.request(job("a", "instagram", IG(1)))),
			).toEqual({ state: "failed", reason: "login_required" });
			expect(
				await outcome(fetcher.request(job("b", "instagram", IG(2)))),
			).toEqual({ state: "paused", reason: "login_required" });
		});

		test("a picture server's own 429 pauses at once, with no count", async () => {
			const { tool, pictures, fetcher, job } = setup();
			tool.always({ out: IG_PIC });
			pictures.set(IG_PIC, { status: 429 });
			expect(
				await outcome(fetcher.request(job("a", "instagram", IG(1)))),
			).toEqual({ state: "paused", reason: "rate_limited" });
			expect(fetcher.status().paused.map((p) => p.platform)).toEqual([
				"instagram",
			]);
		});
	});

	test("a queue past its limit turns cards away instead of growing", async () => {
		const { tool, fetcher, job } = setup({ maxQueue: 2, gapMs: 0 });
		tool.always({ out: TT_PIC, delayMs: 200 });
		const asked = [1, 2, 3, 4].map((n) =>
			fetcher.request(job(`k${n}`, "tiktok", `${TIKTOK}?n=${n}`)),
		);
		// the first runs at once, two wait, the fourth does not fit
		expect(asked.map((a) => a.state)).toEqual([
			"queued",
			"queued",
			"queued",
			"queue_full",
		]);
		fetcher.stop();
	});
});

describe("when there is nothing to run", () => {
	test("under FISHCUT_API_FAKE_ONLY=1 the yt-dlp on PATH is never run; only a stand-in a test names is", async () => {
		const { tool, pictures, dir, job } = setup();
		const env = { FISHCUT_API_FAKE_ONLY: "1" };
		// no stand-in named: off, and the yt-dlp that is really on this machine's PATH is not started
		const off = new ThumbnailFetcher({ env, fetch: pictures.fetch });
		fetchers.push(off);
		expect(off.available).toBe(false);
		expect(off.request(job("a", "tiktok", TIKTOK)).state).toBe("unavailable");
		expect(off.status()).toEqual({ available: false, pending: 0, paused: [] });
		// a stand-in is allowed; without a fetch stand-in the picture fetch is refused (no network)
		tool.always({ out: TT_PIC });
		const half = new ThumbnailFetcher({ env, program: tool.program, gapMs: 0 });
		fetchers.push(half);
		expect(half.available).toBe(true);
		expect(await outcome(half.request(job("b", "tiktok", TIKTOK)))).toEqual({
			state: "failed",
			reason: "fetch_failed",
		});
		expect(dir.length).toBeGreaterThan(0);
	});

	test("with no yt-dlp anywhere the feature is off, quietly", async () => {
		const empty = mkdtempSync(join(tmpdir(), "fishcut-nopath."));
		dirs.push(empty);
		const f = new ThumbnailFetcher({ env: { PATH: empty } });
		fetchers.push(f);
		expect(f.available).toBe(false);
		const asked: ThumbnailJob = {
			key: "a",
			platform: "tiktok",
			link: TIKTOK,
			store: () => true,
		};
		expect(f.request(asked).state).toBe("unavailable");
		expect(f.status()).toEqual({ available: false, pending: 0, paused: [] });
		expect(f.busy).toBe(0);
		// and with a folder that has one on its PATH it is on
		const { tool } = setup();
		const on = new ThumbnailFetcher({
			env: { PATH: join(tool.program, "..") },
		});
		fetchers.push(on);
		expect(on.available).toBe(true);
	});

	test("a picture that is not wanted any more is not kept and is not remembered as a failure; a store that throws is a failure", async () => {
		const { tool, pictures, fetcher, job } = setup();
		tool.always({ out: TT_PIC });
		pictures.set(TT_PIC, { body: PNG });
		const gone = await outcome(
			fetcher.request(job("a", "tiktok", TIKTOK, () => false)),
		);
		expect(gone).toEqual({ state: "failed", reason: "gone" });
		// not held against the card: it is asked again at once
		expect(fetcher.refusal("a", "tiktok")).toBeUndefined();
		const broken = await outcome(
			fetcher.request(
				job("b", "tiktok", TIKTOK_2, () => {
					throw new Error("disk full");
				}),
			),
		);
		expect(broken).toEqual({ state: "failed", reason: "store_failed" });
		expect(fetcher.refusal("b", "tiktok")?.state).toBe("failed");
	});

	test("stop ends waiting cards and refuses new ones", async () => {
		const { tool, fetcher, job } = setup({ gapMs: 0 });
		tool.always({ out: TT_PIC, delayMs: 300 });
		const running = fetcher.request(job("a", "tiktok", TIKTOK));
		const waiting = fetcher.request(job("b", "tiktok", TIKTOK_2));
		expect(fetcher.busy).toBe(2);
		fetcher.stop();
		expect(await outcome(waiting)).toEqual({ state: "unavailable" });
		await outcome(running);
		expect(fetcher.request(job("c", "tiktok", TIKTOK_3)).state).toBe(
			"unavailable",
		);
		await until(() => fetcher.busy === 0, "the stopped queue to be idle");
	});
});

test("why a picture did not come is in the daemon's log, without an address; the card is told the code only", async () => {
	const { tool, pictures, fetcher, job } = setup();
	const log = spyOn(console, "error").mockImplementation(() => {});
	try {
		tool.always({ out: TT_PIC });
		pictures.set(TT_PIC, { body: PNG });
		const full = job("a", "tiktok", TIKTOK, () => {
			throw Object.assign(new Error("ENOSPC: no space left"), {
				code: "ENOSPC",
			});
		});
		expect(await outcome(fetcher.request(full))).toEqual({
			state: "failed",
			reason: "store_failed",
		});
		tool.always({
			err: `ERROR: unsupported ${TT_PIC} token=SECRETVALUE`,
			code: 1,
		});
		expect(
			await outcome(fetcher.request(job("b", "tiktok", TIKTOK_2))),
		).toEqual({ state: "failed", reason: "tool_failed" });
		const lines = log.mock.calls.map((c) => String(c[0]));
		expect(lines).toHaveLength(2);
		expect(lines[0]).toContain("store_failed: ENOSPC");
		expect(lines[1]).toContain("yt-dlp exit 1: ERROR: unsupported <link>");
		for (const line of lines) {
			expect(line).not.toContain("tiktokcdn");
			expect(line).not.toContain("SECRETVALUE");
		}
	} finally {
		log.mockRestore();
	}
});
