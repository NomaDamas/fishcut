// 사진과 영상 검색 contract: the recorded Openverse images, Wikimedia Commons and NASA answers and the documented Pexels,
// Pixabay and Coverr answers (providers/visual-search/fixtures) through a local fake service. No real network:
// FISHCUT_API_FAKE_ONLY=1 for the service tests, and a stub fetch for the media-host tests.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isFetchedProvenance, sourceRecordOf } from "../../document/index.ts";
import { DEFAULT_LICENSE_GROUPS } from "../../kernel/index.ts";
import sources from "../../library/sources.json" with { type: "json" };
import { apiKeySpec } from "../keys.ts";
import { listModels } from "../listing.ts";
import { licenseById } from "../media-search.ts";
import { ProviderError } from "../provider.ts";
import { createDefaultProviders } from "../setup.ts";
import {
	type FakeVisualSearch,
	startFakeVisualSearch,
} from "../test/fake-visual-search.ts";
import { CoverrProvider } from "./coverr.ts";
import { NasaImagesProvider } from "./nasa-images.ts";
import {
	OPENVERSE_IMAGES_MAX_PAGE,
	OpenverseImagesProvider,
} from "./openverse-images.ts";
import { PexelsProvider } from "./pexels.ts";
import { PIXABAY_CACHE_MS, PixabayProvider } from "./pixabay.ts";
import {
	checkVisualRequest,
	fitsOrientation,
	type VisualSearchItem,
	type VisualSearchProvider,
	type VisualSearchRequest,
} from "./search.ts";
import { commonsText, WikimediaCommonsProvider } from "./wikimedia-commons.ts";

let fake: FakeVisualSearch;
let dir: string;
const PEXELS_KEY = "px-secret-key-0123456789";
const PIXABAY_KEY = "pb-secret-key-0123456789";
const COVERR_KEY = "cv-secret-key-0123456789";
const keys =
	(values: Record<string, string>) =>
	(name: string): string | undefined =>
		values[name];
const fakeEnv = (): NodeJS.ProcessEnv => ({
	FISHCUT_API_FAKE_ONLY: "1",
	FISHCUT_API_BASE_OPENVERSE_IMAGES: fake.base,
	FISHCUT_API_BASE_WIKIMEDIA_COMMONS: fake.base,
	FISHCUT_API_BASE_PEXELS: fake.base,
	FISHCUT_API_BASE_PIXABAY: fake.base,
	FISHCUT_API_BASE_NASA_IMAGES: fake.base,
	FISHCUT_API_BASE_COVERR: fake.base,
});
const req = (over: Partial<VisualSearchRequest> = {}): VisualSearchRequest => ({
	query: "street",
	kind: "photo",
	orientation: "any",
	licenses: ["cc0", "pd", "site"],
	page: 1,
	...over,
});
const nasa = () => new NasaImagesProvider({ env: fakeEnv(), keys: keys({}) });
const coverr = (
	values: Record<string, string> = { COVERR_API_KEY: COVERR_KEY },
) => new CoverrProvider({ env: fakeEnv(), keys: keys(values) });
const openverse = () =>
	new OpenverseImagesProvider({ env: fakeEnv(), keys: keys({}) });
const commons = () =>
	new WikimediaCommonsProvider({ env: fakeEnv(), keys: keys({}) });
const pexels = (
	values: Record<string, string> = { PEXELS_API_KEY: PEXELS_KEY },
) => new PexelsProvider({ env: fakeEnv(), keys: keys(values) });
const pixabay = (
	values: Record<string, string> = { PIXABAY_API_KEY: PIXABAY_KEY },
) => new PixabayProvider({ env: fakeEnv(), keys: keys(values) });
async function code(p: Promise<unknown>): Promise<string> {
	try {
		await p;
	} catch (error) {
		if (error instanceof ProviderError) return error.code;
		throw error;
	}
	return "no error";
}
const since = (n: number) => fake.requests.slice(n);

beforeAll(() => {
	fake = startFakeVisualSearch();
	dir = mkdtempSync(join(tmpdir(), "fc-visual-search-"));
});
afterAll(() => {
	fake.stop();
	rmSync(dir, { recursive: true, force: true });
});

describe("the default families hold `nc`, and only Coverr gives it", () => {
	test("every source searched with the default families, in every kind it holds: `nc` only from the Coverr API, and every Coverr item is `nc`", async () => {
		const got: [string, string][] = [];
		for (const p of [
			openverse(),
			commons(),
			pexels(),
			pixabay(),
			nasa(),
			coverr(),
		])
			for (const kind of p.kinds) {
				const page = await p.search(
					req({ kind, licenses: DEFAULT_LICENSE_GROUPS }),
					{},
				);
				for (const i of page.items) got.push([p.id, i.license.group]);
			}
		expect(new Set(got.map(([id]) => id)).size).toBe(6);
		expect(got.filter(([, g]) => g === "nc").length).toBeGreaterThan(0);
		for (const [id, group] of got)
			expect([id, group === "nc"]).toEqual([id, id === "coverr"]);
	});
});

describe("request checks and shapes", () => {
	test("kind, orientation, licenses, query and page are checked before any call", () => {
		const bad = (over: Partial<VisualSearchRequest>) => {
			try {
				checkVisualRequest(req(over));
				return "ok";
			} catch (error) {
				return (error as ProviderError).code;
			}
		};
		expect(bad({})).toBe("ok");
		expect(bad({ kind: "gif" as never })).toBe("bad_request");
		expect(bad({ orientation: "square" as never })).toBe("bad_request");
		expect(bad({ licenses: [] })).toBe("bad_request");
		expect(bad({ licenses: ["by-sa", "nc"] })).toBe("ok");
		expect(bad({ licenses: ["by-nc" as never] })).toBe("bad_request");
		expect(bad({ query: " " })).toBe("bad_request");
		expect(bad({ page: 0 })).toBe("bad_request");
	});
	test("orientation: portrait is taller or square, unknown sizes pass", () => {
		expect(fitsOrientation(1080, 1920, "portrait")).toBe(true);
		expect(fitsOrientation(1920, 1080, "portrait")).toBe(false);
		expect(fitsOrientation(1000, 1000, "landscape")).toBe(true);
		expect(fitsOrientation(null, 1080, "landscape")).toBe(true);
	});
	test("Commons metadata text: tags out, entities decoded", () => {
		expect(
			commonsText({
				value: '<a href="//commons.wikimedia.org/wiki/User:X">X &amp; Y</a>',
			}),
		).toBe("X & Y");
		expect(commonsText(undefined)).toBe("");
	});
});

describe("Openverse images: no key, listed sites only, allowed licenses only", () => {
	test("the request names the sites, the license codes, the category and the shape; results map", async () => {
		const n = fake.requests.length;
		const page = await openverse().search(req({ orientation: "portrait" }), {});
		const sent = since(n);
		expect(sent.length).toBe(1);
		const q = sent[0]?.query as URLSearchParams;
		expect(sent[0]?.path).toBe("/v1/images/");
		expect(q.get("license")).toBe("cc0,pdm");
		expect(q.get("category")).toBe("photograph");
		expect(q.get("aspect_ratio")).toBe("tall");
		expect(q.get("page_size")).toBe("20");
		expect(q.get("mature")).toBe("false");
		expect(q.get("source")?.split(",")).not.toContain("flickr");
		expect(q.get("source")?.split(",")).not.toContain("nasa");
		// Commons is searched directly, so Openverse is not asked for its copy
		expect(q.get("source")?.split(",")).not.toContain("wikimedia");
		expect(sent[0]?.headers.get("authorization")).toBeNull();
		// the fake answers every shape; the provider keeps only the portrait one
		expect(page.items.map((i) => [i.width, i.height])).toEqual([[3072, 3840]]);
		expect(page.dropped).toBe(3);
		const item = page.items[0] as VisualSearchItem;
		expect(item.license.id).toBe("CC0-1.0");
		expect(item.media).toBe("image");
		expect(item.via).toBe("stocksnap");
		expect(item.preview_url).toBe(`${fake.base}/v1/images/${item.id}/thumb/`);
		expect(item.preview_video_url).toBeNull();
		expect(item.file_type).toBe("jpg");
	});
	test("a kind, a family or a page it does not hold makes no call", async () => {
		const n = fake.requests.length;
		expect(
			(await openverse().search(req({ kind: "video" }), {})).items,
		).toEqual([]);
		expect(
			(await openverse().search(req({ licenses: ["site"] }), {})).items,
		).toEqual([]);
		expect(since(n).length).toBe(0);
		expect(
			await code(
				openverse().search(req({ page: OPENVERSE_IMAGES_MAX_PAGE + 1 }), {}),
			),
		).toBe("bad_request");
		const ill = await openverse().search(req({ kind: "illustration" }), {});
		expect(since(n)[0]?.query.get("category")).toBe(
			"illustration,digitized_artwork",
		);
		expect(ill.items.length).toBe(4);
	});
	test("lookup by id, fetch writes the file with its 출처 기록", async () => {
		const p = openverse();
		const item = await p.lookup("22222222-2222-4222-8222-000000000003", {});
		expect(item?.title).toBeTruthy();
		expect(
			await p.lookup("00000000-0000-4000-8000-000000000000", {}),
		).toBeUndefined();
		expect(await code(p.lookup("not-a-uuid", {}))).toBe("bad_request");
		const still = await p.preview(item as VisualSearchItem, "still", {});
		expect(still.type).toBe("image/png");
		expect(await code(p.preview(item as VisualSearchItem, "video", {}))).toBe(
			"not_found",
		);
		const out = join(dir, "ov.bin");
		const got = await p.fetch(item as VisualSearchItem, out, { workDir: dir });
		expect(readFileSync(out).length).toBe(got.bytes);
		expect(got.type).toBe("image/png");
		const record = sourceRecordOf({
			provenance: {
				provider: "openverse-images",
				recipe_hash: "x",
				params: got.record as never,
			},
		} as never);
		expect(record?.license_id).toBe("CC0-1.0");
		expect(
			isFetchedProvenance({
				provider: "x",
				recipe_hash: "x",
				params: got.record as never,
			}),
		).toBe(true);
	});
});

describe("Wikimedia Commons: no key, files with no allowed license never shown", () => {
	test("photos: only allowed licenses, author text without HTML, the API names Fishcut", async () => {
		const n = fake.requests.length;
		const page = await commons().search(
			req({ licenses: ["cc0", "pd", "by"] }),
			{},
		);
		const sent = since(n)[0];
		expect(sent?.query.get("gsrsearch")).toBe("street filetype:bitmap");
		expect(sent?.query.get("gsrlimit")).toBe("20");
		expect(sent?.headers.get("user-agent")).toContain("Fishcut");
		expect(page.items.map((i) => i.license.id)).toEqual([
			"CC-BY-4.0",
			"CC-BY-4.0",
		]);
		expect(page.dropped).toBe(3);
		for (const i of page.items) {
			expect(i.author).not.toContain("<");
			expect(i.source_url).toStartWith(
				"https://commons.wikimedia.org/wiki/File:",
			);
			expect(i.preview_url).toStartWith(
				`${fake.base}/media/thumb.wikimedia.org/`,
			);
		}
		const portrait = await commons().search(
			req({ licenses: ["cc0", "pd", "by"], orientation: "portrait" }),
			{},
		);
		expect(
			portrait.items.map((i) => i.height && i.width && i.height > i.width),
		).toEqual([true]);
	});
	test("CC0 and public domain only: none in the photo answer; CC BY-SA when asked (2026-11-15)", async () => {
		expect((await commons().search(req(), {})).items).toEqual([]);
		const sa = await commons().search(req({ licenses: ["by-sa"] }), {});
		expect(sa.items.map((i) => [i.license.id, i.license.condition])).toEqual([
			["CC-BY-SA-4.0", "동일조건변경허락(CC BY-SA)"],
			["CC-BY-SA-4.0", "동일조건변경허락(CC BY-SA)"],
		]);
	});
	test("videos: webm with an allowed license; Ogg and CC BY-SA dropped", async () => {
		const page = await commons().search(
			req({ kind: "video", licenses: ["cc0", "by"] }),
			{},
		);
		expect(page.items.map((i) => [i.license.id, i.media, i.file_type])).toEqual(
			[
				["CC0-1.0", "video", "webm"],
				["CC-BY-3.0", "video", "webm"],
			],
		);
		expect(page.items[0]?.duration_ms).toBeGreaterThan(0);
	});
	test("illustrations and site-only requests make no call; no match is an empty page; lookup by page id", async () => {
		const n = fake.requests.length;
		expect(
			(await commons().search(req({ kind: "illustration" }), {})).items,
		).toEqual([]);
		expect(
			(await commons().search(req({ licenses: ["site"] }), {})).items,
		).toEqual([]);
		expect(since(n).length).toBe(0);
		expect(
			(
				await commons().search(
					req({ query: "nothing here", licenses: ["by"] }),
					{},
				)
			).items,
		).toEqual([]);
		const item = await commons().lookup("900000022", {});
		expect(item?.license.id).toBe("CC0-1.0");
		expect(await commons().lookup("1", {})).toBeUndefined();
		expect(await code(commons().lookup("File:x.jpg", {}))).toBe("bad_request");
	});
});

describe("Pexels: the person's key in the header, Pexels License, photos and videos", () => {
	test("no key: refused before any call", async () => {
		const n = fake.requests.length;
		expect(await code(pexels({}).search(req(), {}))).toBe("key_missing");
		expect(since(n).length).toBe(0);
	});
	test("photos: the key only in Authorization, results map, odd entries dropped", async () => {
		const n = fake.requests.length;
		const page = await pexels().search(req({ orientation: "portrait" }), {});
		const sent = since(n)[0];
		expect(sent?.path).toBe("/v1/search");
		expect(sent?.headers.get("authorization")).toBe(PEXELS_KEY);
		expect(sent?.query.get("orientation")).toBe("portrait");
		expect(sent?.query.get("per_page")).toBe("20");
		expect(page.items.map((i) => i.id)).toEqual([
			"photo-900000031",
			"photo-900000032",
		]);
		expect(page.page_count).toBe(50);
		const first = page.items[0] as VisualSearchItem;
		expect(first.license).toEqual(licenseById("LicenseRef-Pexels") as never);
		expect(first.author).toBe("Example Photographer");
		expect(first.attribution_text).toContain("is used under Pexels License");
		expect(first.preview_only).toBe(false);
		const any = await pexels().search(req(), {});
		const untitled = any.items.find((i) => i.id === "photo-900000033");
		expect([untitled?.title, untitled?.author]).toEqual([
			"Pexels photo 900000033",
			"Pexels",
		]);
	});
	test("videos: the largest mp4 up to 1920 on the video host, the smallest as the moving preview", async () => {
		const page = await pexels().search(req({ kind: "video" }), {});
		expect(page.items.map((i) => i.id)).toEqual([
			"video-900000041",
			"video-900000042",
		]);
		const v = page.items[0] as VisualSearchItem;
		expect([v.width, v.height, v.duration_ms]).toEqual([1080, 1920, 12000]);
		expect(v.media_url).toContain("hd_1080_1920");
		expect(v.preview_video_url).toContain("sd_540_960");
		expect(v.media_url).not.toContain("vimeo");
		expect(v.media).toBe("video");
		const moving = await pexels().preview(v, "video", {});
		expect(moving.type).toBe("video/mp4");
	});
	test("CC-only requests and illustrations make no call; lookup by kind and number", async () => {
		const n = fake.requests.length;
		expect(
			(await pexels().search(req({ licenses: ["cc0", "by"] }), {})).items,
		).toEqual([]);
		expect(
			(await pexels().search(req({ kind: "illustration" }), {})).items,
		).toEqual([]);
		expect(since(n).length).toBe(0);
		expect((await pexels().lookup("photo-900000032", {}))?.author).toBe(
			"Second Photographer",
		);
		expect((await pexels().lookup("video-900000042", {}))?.kind).toBe("video");
		expect(await pexels().lookup("photo-42", {})).toBeUndefined();
		expect(await code(pexels().lookup("42", {}))).toBe("bad_request");
	});
	test("a rejected key is key_rejected and no message carries the key", async () => {
		fake.fail = { status: 401 };
		try {
			const p = pexels();
			let message = "";
			try {
				await p.search(req(), {});
			} catch (error) {
				message = (error as ProviderError).message;
				expect((error as ProviderError).code).toBe("key_rejected");
			}
			expect(message).not.toContain(PEXELS_KEY);
		} finally {
			fake.fail = undefined;
		}
	});
});

describe("Pixabay: the key in the query, answers kept 24 hours, files downloaded", () => {
	test("pictures: key only as the query parameter, image type and shape sent, plain-http pages dropped", async () => {
		const n = fake.requests.length;
		const page = await pixabay().search(
			req({ orientation: "portrait", query: "street one" }),
			{},
		);
		const sent = since(n)[0];
		expect(sent?.path).toBe("/api/");
		expect(sent?.query.get("key")).toBe(PIXABAY_KEY);
		expect(sent?.headers.get("authorization")).toBeNull();
		expect(sent?.query.get("image_type")).toBe("photo");
		expect(sent?.query.get("orientation")).toBe("vertical");
		expect(sent?.query.get("safesearch")).toBe("true");
		// the fake answers both hits; the landscape illustration is dropped by shape, the plain-http one by its page
		expect(page.items.map((i) => i.id)).toEqual(["image-900000051"]);
		const item = page.items[0] as VisualSearchItem;
		expect(item.license.id).toBe("LicenseRef-Pixabay");
		expect(item.author_url).toBe(
			"https://pixabay.com/users/Example_User-1050/",
		);
		expect(item.preview_only).toBe(true);
		expect(JSON.stringify(page)).not.toContain(PIXABAY_KEY);
	});
	test("the same request within 24 hours is answered from memory, without a call", async () => {
		const p = pixabay();
		const n = fake.requests.length;
		await p.search(req({ query: "cached twice" }), {});
		await p.search(req({ query: "cached twice" }), {});
		expect(since(n).length).toBe(1);
		expect(PIXABAY_CACHE_MS).toBe(24 * 60 * 60 * 1000);
	});
	test("videos: the largest size with a file, the smallest as the moving preview; lookup", async () => {
		const page = await pixabay().search(
			req({ kind: "video", query: "rain" }),
			{},
		);
		expect(page.items.map((i) => [i.id, i.width, i.height])).toEqual([
			["video-900000061", 1080, 1920],
			["video-900000062", 1920, 1080],
		]);
		expect(page.items[0]?.preview_video_url).toContain("900000061-tiny.mp4");
		expect(page.items[1]?.media_url).toContain("900000062-medium.mp4");
		expect((await pixabay().lookup("image-900000052", {}))?.kind).toBe(
			"illustration",
		);
		expect((await pixabay().lookup("video-900000061", {}))?.media).toBe(
			"video",
		);
		expect(await code(pixabay().lookup("photo-1", {}))).toBe("bad_request");
	});
	test("no key: refused before any call", async () => {
		const n = fake.requests.length;
		expect(await code(pixabay({}).search(req({ query: "nokey" }), {}))).toBe(
			"key_missing",
		);
		expect(since(n).length).toBe(0);
	});
});

describe("NASA Images: no key, NASA media guidelines, marked copyrights dropped", () => {
	test("photos: the canonical file and its size, NASA's credit, a copyright-marked item dropped", async () => {
		const n = fake.requests.length;
		const page = await nasa().search(req({ licenses: ["pd"] }), {});
		const sent = since(n)[0];
		expect(sent?.path).toBe("/search");
		expect(sent?.query.get("media_type")).toBe("image");
		expect(sent?.query.get("q")).toBe("street");
		expect(page.items.map((i) => [i.id, i.width, i.height])).toEqual([
			["PIA00342", 1700, 2164],
			["PIA00123", 800, 800],
			["PIA00122", 800, 800],
		]);
		// the fourth item names "© Example Studio" as its photographer
		expect(page.dropped).toBe(1);
		const first = page.items[0] as VisualSearchItem;
		expect(first.license.id).toBe("LicenseRef-NASA-Media");
		expect(first.license.condition).toBe("NASA 제공, NASA가 보증하지 않음");
		expect(first.source_url).toBe("https://images.nasa.gov/details/PIA00342");
		expect(first.media_url).toEndWith("/PIA00342~orig.jpg");
		const portrait = await nasa().search(
			req({ licenses: ["pd"], orientation: "portrait" }),
			{},
		);
		expect(portrait.items.map((i) => i.id)).toEqual([
			"PIA00342",
			"PIA00123",
			"PIA00122",
		]);
	});
	test("videos: the medium mp4 and the preview mp4 next to the still; lookup by NASA id; no pd, no call", async () => {
		const page = await nasa().search(
			req({ kind: "video", licenses: ["pd"] }),
			{},
		);
		expect(page.items.map((i) => [i.id, i.media, i.file_type])).toEqual([
			["GSFC_20140421_EarthOrbit_m11525", "video", "mp4"],
			["Seeing Earth as Only NASA Can", "video", "mp4"],
		]);
		expect(page.items[1]?.media_url).toEndWith(
			"/Seeing%20Earth%20as%20Only%20NASA%20Can~medium.mp4",
		);
		expect(page.items[1]?.preview_video_url).toEndWith("~preview.mp4");
		expect((await nasa().lookup("PIA00342", {}))?.kind).toBe("photo");
		expect(
			(await nasa().lookup("Seeing Earth as Only NASA Can", {}))?.kind,
		).toBe("video");
		expect(await nasa().lookup("PIA99999", {})).toBeUndefined();
		const n = fake.requests.length;
		expect(
			(await nasa().search(req({ licenses: ["cc0", "site"] }), {})).items,
		).toEqual([]);
		expect(
			(await nasa().search(req({ kind: "illustration" }), {})).items,
		).toEqual([]);
		expect(since(n).length).toBe(0);
	});
});

describe("Coverr: the person's key in x-api-key, the API's non-commercial license, videos only", () => {
	test("no key: refused before any call; without the nc family, no call", async () => {
		const n = fake.requests.length;
		expect(
			await code(
				coverr({}).search(req({ kind: "video", licenses: ["nc"] }), {}),
			),
		).toBe("key_missing");
		expect((await coverr().search(req({ kind: "video" }), {})).items).toEqual(
			[],
		);
		expect(
			(await coverr().search(req({ licenses: ["nc"] }), {})).items,
		).toEqual([]);
		expect(since(n).length).toBe(0);
	});
	test("videos: the key only in x-api-key, pages counted from 0, the non-commercial license on every item", async () => {
		const n = fake.requests.length;
		const page = await coverr().search(
			req({ kind: "video", licenses: ["nc"], page: 2 }),
			{},
		);
		const sent = since(n)[0];
		expect(sent?.path).toBe("/videos");
		expect(sent?.headers.get("x-api-key")).toBe(COVERR_KEY);
		expect(sent?.query.get("page")).toBe("1");
		expect(sent?.query.get("urls")).toBe("true");
		expect(sent?.query.toString()).not.toContain(COVERR_KEY);
		expect(
			page.items.map((i) => [i.id, i.width, i.height, i.duration_ms]),
		).toEqual([
			["S1YbPl1N1b", 1080, 1920, 11625],
			["S1YbPl1N2a", 2048, 1152, 8200],
		]);
		for (const i of page.items) {
			expect(i.license.id).toBe("LicenseRef-Coverr-API");
			expect(i.license.commercial).toBe(false);
			expect(i.license.condition).toBe("비상업 이용만");
			expect(i.author).toBe("Coverr");
			expect(i.source_url).toBe(`https://coverr.co/videos/${i.id}`);
			expect(i.preview_video_url).toContain("/preview.mp4");
		}
		const portrait = await coverr().search(
			req({ kind: "video", licenses: ["nc"], orientation: "portrait" }),
			{},
		);
		expect(portrait.items.map((i) => i.id)).toEqual(["S1YbPl1N1b"]);
		expect((await coverr().lookup("S1YbPl1N2a", {}))?.title).toBe(
			"Cutting Wood With an Electric Saw",
		);
		expect(await coverr().lookup("nothing0", {})).toBeUndefined();
		expect(await code(coverr().lookup("../x", {}))).toBe("bad_request");
	});
});

describe("Coverr download ping (#1270)", () => {
	const item = async () =>
		(await coverr().search(req({ kind: "video", licenses: ["nc"] }), {}))
			.items[0] as VisualSearchItem;
	const pings = (n: number) => since(n).filter((r) => r.method === "PATCH");

	test("one PATCH with the key after a save; none for a search, a lookup or a preview", async () => {
		const p = coverr();
		const n = fake.requests.length;
		const found = await item();
		await p.lookup(found.id, {});
		await p.preview(found, "still", {});
		expect(pings(n).length).toBe(0);
		const got = await p.fetch(found, join(dir, "coverr.mp4"), { workDir: dir });
		expect(got.record.license_id).toBe("LicenseRef-Coverr-API");
		const sent = pings(n);
		expect(sent.length).toBe(1);
		expect(sent[0]?.path).toBe(`/videos/${found.id}/stats/downloads`);
		expect(sent[0]?.headers.get("x-api-key")).toBe(COVERR_KEY);
	});

	test("a failed ping does not fail the save", async () => {
		const p = coverr();
		const found = await item();
		fake.fail = { status: 500 };
		try {
			const n = fake.requests.length;
			const got = await p.fetch(found, join(dir, "coverr2.mp4"), {
				workDir: dir,
			});
			expect(got.bytes).toBeGreaterThan(0);
			expect(pings(n).length).toBe(1);
		} finally {
			fake.fail = undefined;
		}
	});
});

test("media comes only from each source's own hosts over https, with no key and no redirects", async () => {
	const seen: { url: string; init: RequestInit | undefined }[] = [];
	const stub = (async (url: string | URL | Request, init?: RequestInit) => {
		seen.push({ url: String(url), init });
		return new Response(new Uint8Array([1, 2, 3]), {
			headers: { "content-type": "image/jpeg" },
		});
	}) as typeof fetch;
	const item: VisualSearchItem = {
		source: "pexels",
		id: "photo-1",
		title: "t",
		author: "a",
		author_url: null,
		license: licenseById("LicenseRef-Pexels") as VisualSearchItem["license"],
		attribution_text: "x",
		source_url: "https://www.pexels.com/photo/x-1/",
		preview_url: "https://images.pexels.com/photos/1/x.jpeg?h=350",
		media_url: "https://images.pexels.com/photos/1/x.jpeg",
		preview_only: false,
		via: null,
		media: "image",
		kind: "photo",
		width: 10,
		height: 20,
		duration_ms: null,
		file_type: "jpeg",
		preview_video_url: null,
	};
	const p: VisualSearchProvider = new PexelsProvider({
		env: {},
		keys: keys({ PEXELS_API_KEY: PEXELS_KEY }),
		fetch: stub,
	});
	expect((await p.preview(item, "still", {})).type).toBe("image/jpeg");
	expect(seen[0]?.init?.redirect).toBe("error");
	expect(JSON.stringify(seen[0]?.init?.headers ?? {})).not.toContain(
		PEXELS_KEY,
	);
	for (const bad of [
		"https://evil.example/1.jpg",
		"http://images.pexels.com/photos/1/x.jpeg",
		"https://videos.pexels.com/video-files/1/x.mp4",
		"https://api.pexels.com/v1/photos/1",
	])
		expect(
			await code(p.preview({ ...item, preview_url: bad }, "still", {})),
		).toBe("bad_result");
	// a license that is not allowed is never fetched, whoever hands the item over
	expect(
		await code(
			p.fetch(
				{
					...item,
					license: { ...item.license, id: "CC-BY-NC-4.0", group: "by" },
				},
				join(dir, "x.bin"),
				{ workDir: dir },
			),
		),
	).toBe("license_refused");
	const ov = new OpenverseImagesProvider({
		env: {},
		keys: keys({}),
		fetch: stub,
	});
	const ovItem = {
		...item,
		source: "openverse-images",
		id: "22222222-2222-4222-8222-000000000001",
		via: "stocksnap",
	};
	expect(
		await code(
			ov.preview(
				{ ...ovItem, preview_url: "https://cdn.stocksnap.io/a.jpg" },
				"still",
				{},
			),
		),
	).toBe("no error");
	expect(
		await code(
			ov.preview(
				{
					...ovItem,
					preview_url: `https://api.openverse.org/v1/images/${ovItem.id}/thumb/`,
				},
				"still",
				{},
			),
		),
	).toBe("no error");
	// a host is allowed only for its own site
	expect(
		await code(
			ov.preview(
				{ ...ovItem, preview_url: "https://upload.wikimedia.org/a.jpg" },
				"still",
				{},
			),
		),
	).toBe("bad_result");
	const px = new PixabayProvider({
		env: {},
		keys: keys({ PIXABAY_API_KEY: PIXABAY_KEY }),
		fetch: stub,
	});
	const pxItem = {
		...item,
		source: "pixabay",
		id: "image-1",
		license: licenseById("LicenseRef-Pixabay") as VisualSearchItem["license"],
	};
	expect(
		await code(
			px.preview(
				{ ...pxItem, preview_url: "https://pixabay.com/get/a_640.jpg" },
				"still",
				{},
			),
		),
	).toBe("no error");
	expect(JSON.stringify(seen.map((s) => s.url))).not.toContain(PIXABAY_KEY);
});

// 받는 곳의 목록(packages/core/library/sources.json, #1258)이 검색 출처를 따로 적으므로 두 곳이 어긋나지 않게 본다
test("every picture and video search source in sources.json is a registered provider with the same key rule and key page", () => {
	const set = createDefaultProviders();
	const api = sources.sources.filter(
		(x) =>
			x.kind === "api" &&
			(x.media.includes("image") || x.media.includes("video")),
	);
	expect(api.map((x) => x.provider).sort()).toEqual(
		set.registry
			.forCapability("visual_search")
			.map((x) => x.id)
			.sort(),
	);
	for (const entry of api) {
		const p = set.registry.get(
			entry.provider as string,
		) as VisualSearchProvider;
		expect([entry.provider, entry.key_required]).toEqual([
			entry.provider,
			p.keyRequired,
		]);
		if (p.keyRequired) {
			expect(entry.key_name).toBe(p.keyName);
			expect(entry.key_signup_url).toBe(apiKeySpec(p.keyName)?.url);
		} else expect(p.keyNames).toEqual([]);
		const media = new Set<string>(
			p.kinds.map((k) => (k === "video" ? "video" : "image")),
		);
		expect([...media].sort()).toEqual([...(entry.media as string[])].sort());
	}
	const listed = listModels(set).filter(
		(m) => m.capability === "visual_search",
	);
	expect(listed.map((m) => m.provider).sort()).toEqual(
		api.map((x) => x.provider ?? "").sort(),
	);
});
