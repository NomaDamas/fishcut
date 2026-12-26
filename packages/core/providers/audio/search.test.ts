// 소리 검색 contract: the recorded Openverse answers and the documented Freesound answer (providers/audio/fixtures)
// through a local fake service. No real network: FISHCUT_API_FAKE_ONLY=1 for the service tests, and a stub fetch for
// the media-host tests.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isFetchedProvenance, sourceRecordOf } from "../../document/index.ts";
import { ALLOWED_LICENSES } from "../../kernel/index.ts";
import sources from "../../library/sources.json" with { type: "json" };
import { apiKeySpec } from "../keys.ts";
import { listModels } from "../listing.ts";
import { licenseFromCode, licenseFromUrl } from "../media-search.ts";
import { ProviderError } from "../provider.ts";
import { createDefaultProviders } from "../setup.ts";
import {
	type FakeAudioSearch,
	startFakeAudioSearch,
} from "../test/fake-audio-search.ts";
import type { CoverrAudioProvider } from "./coverr.ts";
import { FreesoundProvider, freesoundLicense } from "./freesound.ts";
import { OPENVERSE_MAX_PAGE, OpenverseProvider } from "./openverse.ts";
import {
	type AudioSearchItem,
	type AudioSearchRequest,
	checkSearchRequest,
	DEFAULT_LICENSES,
} from "./search.ts";

let fake: FakeAudioSearch;
let dir: string;
const KEY = "fs-secret-key-0123456789";
const keys =
	(values: Record<string, string>) =>
	(name: string): string | undefined =>
		values[name];
const fakeEnv = (): NodeJS.ProcessEnv => ({
	FISHCUT_API_FAKE_ONLY: "1",
	FISHCUT_API_BASE_OPENVERSE: fake.base,
	FISHCUT_API_BASE_FREESOUND: fake.base,
});
const req = (over: Partial<AudioSearchRequest> = {}): AudioSearchRequest => ({
	query: "whoosh",
	kind: "sfx",
	licenses: ["cc0"],
	page: 1,
	...over,
});
const openverse = (values: Record<string, string> = {}) =>
	new OpenverseProvider({ env: fakeEnv(), keys: keys(values) });
const freesound = (
	values: Record<string, string> = { FREESOUND_API_KEY: KEY },
) => new FreesoundProvider({ env: fakeEnv(), keys: keys(values) });
async function code(p: Promise<unknown>): Promise<string> {
	try {
		await p;
	} catch (error) {
		if (error instanceof ProviderError) return error.code;
		throw error;
	}
	return "no error";
}

beforeAll(() => {
	fake = startFakeAudioSearch();
	dir = mkdtempSync(join(tmpdir(), "fc-audio-search-"));
});
afterAll(() => {
	fake.stop();
	rmSync(dir, { recursive: true, force: true });
});

describe("licenses are mapped explicitly; NC, ND and unknown never pass", () => {
	test("the Public Domain Mark is allowed (2026-11-15 widening, #1257)", () => {
		expect(licenseFromCode("pdm", "1.0")).toEqual({
			id: "LicenseRef-PDM-1.0",
			group: "pd",
			label: "Public Domain Mark 1.0",
			url: "https://creativecommons.org/publicdomain/mark/1.0/",
			credit: "optional",
			commercial: true,
		});
		expect(
			licenseFromUrl("https://creativecommons.org/publicdomain/mark/1.0/")?.id,
		).toBe("LicenseRef-PDM-1.0");
		expect(licenseFromCode("pdm", "2.0")).toBeUndefined();
	});
	test("Creative Commons codes", () => {
		expect(licenseFromCode("cc0", "1.0")?.id).toBe("CC0-1.0");
		expect(licenseFromCode("CC0", null)?.id).toBe("CC0-1.0");
		expect(licenseFromCode("by", "4.0")).toEqual({
			group: "by",
			id: "CC-BY-4.0",
			url: "https://creativecommons.org/licenses/by/4.0/",
			label: "CC BY 4.0",
			credit: "required",
			commercial: true,
		});
		expect(licenseFromCode("BY", "3.0")?.id).toBe("CC-BY-3.0");
		// CC BY-SA is allowed since 2026-11-15; its credit line states the share-alike condition
		expect(licenseFromCode("by-sa", "4.0")).toEqual({
			group: "by-sa",
			id: "CC-BY-SA-4.0",
			url: "https://creativecommons.org/licenses/by-sa/4.0/",
			label: "CC BY-SA 4.0",
			credit: "required",
			commercial: true,
			condition: "동일조건변경허락(CC BY-SA)",
		});
		for (const [c, v] of [
			["by-nc", "4.0"],
			["by-nd", "4.0"],
			["by-sa", "5.0"],
			["by-nc-sa", "3.0"],
			["by-nc-nd", "3.0"],
			["sampling+", "1.0"],
			["nc-sampling+", "1.0"],
			["cc0", "2.0"],
			["by", "5.0"],
			["by", ""],
			["", "4.0"],
		])
			expect(licenseFromCode(c as string, v)).toBeUndefined();
	});
	test("deed URLs: unported CC0, the Public Domain Mark, CC BY and CC BY-SA only", () => {
		expect(
			licenseFromUrl("http://creativecommons.org/publicdomain/zero/1.0/")?.id,
		).toBe("CC0-1.0");
		expect(
			licenseFromUrl("https://creativecommons.org/licenses/by/4.0/deed.ko")?.id,
		).toBe("CC-BY-4.0");
		expect(
			licenseFromUrl("https://creativecommons.org/licenses/by/3.0/legalcode")
				?.id,
		).toBe("CC-BY-3.0");
		expect(
			licenseFromUrl("https://creativecommons.org/licenses/by-sa/4.0/deed.en")
				?.id,
		).toBe("CC-BY-SA-4.0");
		for (const url of [
			"https://creativecommons.org/licenses/by-nc/4.0/",
			"https://creativecommons.org/licenses/by-nd/4.0/",
			"https://creativecommons.org/licenses/by-sa/3.0/de/",
			"https://creativecommons.org/licenses/by/3.0/us/",
			"https://creativecommons.org/licenses/sampling+/1.0/",
			"https://example.com/licenses/by/4.0/",
			"not a url",
		])
			expect(licenseFromUrl(url)).toBeUndefined();
	});
	test("Freesound names: CC0 by name, Attribution only with a versioned URL", () => {
		expect(freesoundLicense("Creative Commons 0")?.id).toBe("CC0-1.0");
		expect(freesoundLicense("Attribution")).toBeUndefined();
		expect(freesoundLicense("Attribution NonCommercial")).toBeUndefined();
		expect(
			freesoundLicense("http://creativecommons.org/licenses/by-nc/3.0/"),
		).toBeUndefined();
		expect(freesoundLicense(42)).toBeUndefined();
	});
	test("a request asks for cc0 and/or by, a sane query and page", () => {
		expect(() => checkSearchRequest(req())).not.toThrow();
		for (const bad of [
			req({ query: " " }),
			req({ query: "x".repeat(201) }),
			req({ licenses: [] }),
			req({ licenses: ["by-nc" as "by"] }),
			req({ page: 0 }),
			req({ page: 1.5 }),
			req({ kind: "voice" as "sfx" }),
		])
			expect(() => checkSearchRequest(bad)).toThrow(ProviderError);
	});
});

describe("the default families and a family a source does not hold (#1257)", () => {
	test("the default holds `nc`, yet only the Coverr API can give an `nc` license: no other id is `nc`, and no sound license reader yields one", () => {
		expect(
			Object.entries(ALLOWED_LICENSES)
				.filter(([, l]) => l.group === "nc")
				.map(([id]) => id),
		).toEqual(["LicenseRef-Coverr-API"]);
		for (const [id, l] of Object.entries(ALLOWED_LICENSES))
			expect([id, l.commercial]).toEqual([id, l.group !== "nc"]);
		const nc = ["by-nc", "by-nc-sa", "by-nc-nd", "by-nd", "nc"];
		for (const code of nc)
			for (const v of ["", "1.0", "2.0", "3.0", "4.0"])
				expect(licenseFromCode(code, v)).toBeUndefined();
		for (const code of ["cc0", "pdm", "by", "by-sa"])
			for (const v of ["1.0", "2.0", "3.0", "4.0"])
				expect(licenseFromCode(code, v)?.group ?? "none").not.toBe("nc");
		for (const deed of nc) {
			const url = `https://creativecommons.org/licenses/${deed}/4.0/`;
			expect(licenseFromUrl(url)).toBeUndefined();
			expect(freesoundLicense(url)).toBeUndefined();
		}
	});

	test("by default every allowed family (2026-11-15): Openverse asks cc0, pdm, by and by-sa, and keeps a PDM item", async () => {
		expect(DEFAULT_LICENSES).toEqual([
			"cc0",
			"pd",
			"by",
			"by-sa",
			"site",
			"nc",
		]);
		fake.extra.openverse = [
			{
				id: "00000000-0000-4000-8000-0000000000aa",
				title: "marked",
				foreign_landing_url:
					"https://commons.wikimedia.org/w/index.php?curid=1",
				url: "https://upload.wikimedia.org/wikipedia/commons/a/aa/x.ogg",
				creator: "a",
				source: "wikimedia_audio",
				license: "pdm",
				license_version: "1.0",
				duration: 1000,
			},
		];
		try {
			const page = await openverse().search(
				req({ licenses: DEFAULT_LICENSES }),
				{},
			);
			expect(fake.requests.at(-1)?.query.get("license")).toBe(
				"cc0,pdm,by,by-sa",
			);
			expect(page.items.at(-1)?.license.id).toBe("LicenseRef-PDM-1.0");
		} finally {
			fake.extra.openverse = [];
		}
	});
	test("a request for only families a source does not hold calls nothing and finds nothing", async () => {
		const before = fake.requests.length;
		for (const p of [openverse(), freesound()]) {
			const page = await p.search(req({ licenses: ["site"] }), {});
			expect(page.items).toEqual([]);
		}
		expect(
			(await freesound().search(req({ licenses: ["pd"] }), {})).items,
		).toEqual([]);
		expect(fake.requests.length).toBe(before);
	});
	test("a family outside the rule is refused before any call", async () => {
		const error = await openverse()
			.search(req({ licenses: ["by-nc" as never] }), {})
			.catch((e: unknown) => e);
		expect((error as ProviderError).code).toBe("bad_request");
	});
});

describe("openverse", () => {
	test("searches without a key: the request shape and the recorded answer", async () => {
		fake.requests.length = 0;
		const page = await openverse().search(req(), {});
		const sent = fake.requests.at(-1);
		expect(sent?.path).toBe("/v1/audio/");
		expect(sent?.query.get("q")).toBe("whoosh");
		expect(sent?.query.get("license")).toBe("cc0");
		expect(sent?.query.get("source")).toBe("freesound,wikimedia_audio");
		expect(sent?.query.get("length")).toBe("shortest");
		expect(sent?.query.get("page_size")).toBe("20");
		expect(sent?.query.get("mature")).toBe("false");
		expect(sent?.headers.get("authorization")).toBeNull();
		expect(sent?.headers.get("user-agent")).toContain("Fishcut");
		// the recorded answer holds three CC0 items and one CC BY item: CC BY was not asked for
		expect(page.items.map((i) => i.license.id)).toEqual([
			"CC0-1.0",
			"CC0-1.0",
			"CC0-1.0",
		]);
		expect(page.dropped).toBe(1);
		expect(page.page_count).toBeLessThanOrEqual(OPENVERSE_MAX_PAGE);
		const first = page.items[0] as AudioSearchItem;
		expect(first).toMatchObject({
			source: "openverse",
			id: "11111111-1111-4111-8111-000000000001",
			title: "Deep Whoosh #1",
			author: "fixture_one",
			author_url: "https://freesound.org/people/fixture_one",
			duration_ms: 3155,
			source_url: "https://freesound.org/people/fixture_one/sounds/900000001",
			via: "freesound",
			preview_only: true,
			kind: "sfx",
		});
		expect(
			first.media_url.startsWith(`${fake.base}/media/cdn.freesound.org/`),
		).toBe(true);
		expect(first.attribution_text).toBe(
			'"Deep Whoosh #1" by fixture_one is marked with CC0 1.0 (https://creativecommons.org/publicdomain/zero/1.0/). Source: https://freesound.org/people/fixture_one/sounds/900000001',
		);
	});

	test("CC BY only when asked; odd labels, other licenses, Jamendo, speech and mature results are dropped", async () => {
		const base = (fixtureItem: Record<string, unknown>) => ({
			id: "00000000-0000-4000-8000-000000000000",
			title: "x",
			foreign_landing_url: "https://freesound.org/people/a/sounds/1",
			url: "https://cdn.freesound.org/previews/1/1-hq.mp3",
			creator: "a",
			source: "freesound",
			license_version: "4.0",
			duration: 1000,
			...fixtureItem,
		});
		fake.extra.openverse = [
			base({ license: "by-nc" }),
			base({ license: "by-nd" }),
			base({ license: "by-sa" }),
			base({ license: "by-nc-nd", license_version: "3.0" }),
			base({ license: "pdm", license_version: "1.0" }),
			base({ license: "sampling+", license_version: "1.0" }),
			base({ license: "cc0", license_version: "2.0" }),
			base({ license: "unknown" }),
			base({ license: "by", source: "jamendo" }),
			base({ license: "cc0", source: "constructor" }),
			base({ license: "by", category: "pronunciation" }),
			base({ license: "by", mature: true }),
			base({ license: "by", creator: "" }),
			base({ license: "BY", id: "00000000-0000-4000-8000-000000000001" }),
		];
		try {
			const page = await openverse().search(
				req({ licenses: ["cc0", "by"] }),
				{},
			);
			expect(fake.requests.at(-1)?.query.get("license")).toBe("cc0,by");
			expect(page.items.map((i) => i.license.id)).toEqual([
				"CC0-1.0",
				"CC0-1.0",
				"CC0-1.0",
				"CC-BY-4.0",
				"CC-BY-4.0",
			]);
			expect(page.items.at(-1)?.id).toBe(
				"00000000-0000-4000-8000-000000000001",
			);
			expect(page.dropped).toBe(13);
		} finally {
			fake.extra.openverse = [];
		}
	});

	test("BGM asks for 30 s to 10 min and reads Wikimedia Commons items", async () => {
		const page = await openverse().search(
			req({ kind: "bgm", query: "piano", licenses: ["cc0", "by"] }),
			{},
		);
		expect(fake.requests.at(-1)?.query.get("length")).toBe("short,medium");
		expect(
			page.items.map((i) => [i.via, i.license.id, i.preview_only]),
		).toEqual([
			["wikimedia_audio", "CC0-1.0", false],
			["wikimedia_audio", "CC-BY-3.0", false],
		]);
		expect(
			page.items[1]?.media_url.startsWith(
				`${fake.base}/media/upload.wikimedia.org/`,
			),
		).toBe(true);
	});

	test("registered credentials: one token call, the token on search only, never on media", async () => {
		fake.requests.length = 0;
		const p = openverse({
			OPENVERSE_CLIENT_ID: "cid",
			OPENVERSE_CLIENT_SECRET: "csecret-0123456789",
		});
		const page = await p.search(req(), {});
		await p.search(req({ page: 2 }), {});
		const tokenCalls = fake.requests.filter(
			(r) => r.path === "/v1/auth_tokens/token/",
		);
		expect(tokenCalls.length).toBe(1);
		const form = new URLSearchParams(tokenCalls[0]?.body);
		expect(form.get("grant_type")).toBe("client_credentials");
		expect(form.get("client_id")).toBe("cid");
		expect(form.get("client_secret")).toBe("csecret-0123456789");
		const searches = fake.requests.filter((r) => r.path === "/v1/audio/");
		expect(searches.map((r) => r.headers.get("authorization"))).toEqual([
			"Bearer test-ov-token",
			"Bearer test-ov-token",
		]);
		await p.preview(page.items[0] as AudioSearchItem, {});
		const media = fake.requests.filter((r) => r.path.startsWith("/media/"));
		expect(media.length).toBe(1);
		expect(media[0]?.headers.get("authorization")).toBeNull();
	});

	test("the page limit, failures and the fake-only guard", async () => {
		expect(
			await code(openverse().search(req({ page: OPENVERSE_MAX_PAGE + 1 }), {})),
		).toBe("bad_request");
		fake.fail = { status: 429, headers: { "retry-after": "30" } };
		try {
			const error = await openverse()
				.search(req(), {})
				.catch((e) => e);
			expect(error).toBeInstanceOf(ProviderError);
			expect(error.code).toBe("rate_limited");
			expect(error.retryable).toBe(true);
			expect(error.retryAfter).toBe("30");
			fake.fail = { status: 503 };
			expect(await code(openverse().search(req(), {}))).toBe("unreachable");
			fake.fail = { status: 401 };
			expect(await code(openverse().search(req(), {}))).toBe("key_rejected");
			fake.fail = undefined;
			// the file host limits calls on its own and says when to come back too (#2801)
			const item = (await openverse().search(req(), {})).items[0];
			fake.mediaFail = {
				status: 429,
				times: 1,
				headers: { "retry-after": "7" },
			};
			const limited = await openverse()
				.preview(item as AudioSearchItem, {})
				.catch((e) => e);
			expect(limited).toMatchObject({
				code: "rate_limited",
				retryable: true,
				retryAfter: "7",
			});
			fake.mediaFail = { status: 404, times: 1 };
			expect(await code(openverse().preview(item as AudioSearchItem, {}))).toBe(
				"bad_result",
			);
		} finally {
			fake.fail = undefined;
			fake.mediaFail = undefined;
		}
		const real = new OpenverseProvider({
			env: { FISHCUT_API_FAKE_ONLY: "1" },
			keys: keys({}),
		});
		expect(await code(real.search(req(), {}))).toBe("real_call_blocked");
	});

	test("works with no key: listed as configured, the default source", () => {
		const set = createDefaultProviders();
		const rows = listModels(set).filter((m) => m.capability === "audio_search");
		const openverseRow = rows.find((m) => m.provider === "openverse");
		expect(openverseRow?.runs).toBe("api");
		expect(new OpenverseProvider({ keys: keys({}) }).keyRequired).toBe(false);
		expect(rows.map((m) => m.provider).sort()).toEqual([
			"coverr-audio",
			"freesound",
			"openverse",
		]);
	});
});

describe("freesound", () => {
	test("no key: refused before any request, the key named", async () => {
		fake.requests.length = 0;
		const error = await freesound({})
			.search(req(), {})
			.catch((e) => e);
		expect(error.code).toBe("key_missing");
		expect(error.message).toContain("FREESOUND_API_KEY");
		expect(fake.requests.length).toBe(0);
		expect(
			await new FreesoundProvider({ keys: keys({}) }).available(),
		).toMatchObject({ ok: false });
	});

	test("token auth on the search, the license filter, preview-quality files without the key", async () => {
		fake.requests.length = 0;
		const p = freesound();
		const page = await p.search(req({ licenses: ["cc0", "by"] }), {});
		const sent = fake.requests.at(-1);
		expect(sent?.path).toBe("/apiv2/search/");
		expect(sent?.headers.get("authorization")).toBe(`Token ${KEY}`);
		expect(sent?.query.get("filter")).toBe(
			'(license:"Creative Commons 0" OR license:"Attribution") AND duration:[0 TO 30]',
		);
		expect(sent?.query.get("fields")).toBe(
			"id,name,username,license,duration,previews,url,type",
		);
		expect(page.items.map((i) => i.license.id)).toEqual([
			"CC0-1.0",
			"CC0-1.0",
			"CC0-1.0",
			"CC-BY-4.0",
		]);
		const first = page.items[0] as AudioSearchItem;
		expect(first).toMatchObject({
			source: "freesound",
			id: "900000001",
			title: "Deep Whoosh #1",
			author: "fixture_one",
			author_url: "https://freesound.org/people/fixture_one/",
			duration_ms: 3155,
			source_url: "https://freesound.org/people/fixture_one/sounds/900000001/",
			preview_only: true,
			via: null,
		});
		expect(first.preview_url).toContain("-lq.mp3");
		expect(first.media_url).toContain("-hq.mp3");
		const out = join(dir, "freesound.bin");
		const got = await p.fetch(first, out, { workDir: dir });
		expect(got.bytes).toBe(readFileSync(out).length);
		const media = fake.requests.filter((r) => r.path.startsWith("/media/"));
		expect(media.at(-1)?.headers.get("authorization")).toBeNull();
		expect(JSON.stringify(got)).not.toContain(KEY);
		const cc0Only = await p.search(req({ kind: "bgm" }), {});
		expect(fake.requests.at(-1)?.query.get("filter")).toBe(
			'license:"Creative Commons 0" AND duration:[30 TO 600]',
		);
		expect(cc0Only.items.every((i) => i.license.group === "cc0")).toBe(true);
	});

	test("NC, an unversioned Attribution and broken rows are dropped", async () => {
		const row = (over: Record<string, unknown>) => ({
			id: 9,
			name: "n",
			username: "u",
			license: "https://creativecommons.org/licenses/by/4.0/",
			duration: 1,
			previews: {
				"preview-hq-mp3": "https://cdn.freesound.org/previews/0/9-hq.mp3",
			},
			url: "https://freesound.org/people/u/sounds/9/",
			...over,
		});
		fake.extra.freesound = [
			row({ license: "http://creativecommons.org/licenses/by-nc/3.0/" }),
			row({ license: "Attribution" }),
			row({ license: "Attribution NonCommercial" }),
			row({ id: "9" }),
			row({ username: "" }),
			row({ previews: {} }),
			row({ url: "http://freesound.org/people/u/sounds/9/" }),
			row({}),
		];
		try {
			const page = await freesound().search(req({ licenses: ["by"] }), {});
			expect(page.items.map((i) => i.id)).toEqual(["900000004", "9"]);
			expect(page.dropped).toBe(10);
		} finally {
			fake.extra.freesound = [];
		}
	});

	test("the key never shows in errors", async () => {
		fake.fail = { status: 401 };
		try {
			const error = await freesound()
				.search(req(), {})
				.catch((e) => e);
			expect(error.code).toBe("key_rejected");
			expect(String(error.message)).not.toContain(KEY);
		} finally {
			fake.fail = undefined;
		}
	});
});

describe("lookup by id (a pinned list)", () => {
	test("openverse: one item by its id under the same license rule; unknown is undefined, a bad id is refused", async () => {
		const id = "11111111-1111-4111-8111-000000000001";
		const item = await openverse().lookup(id, {});
		expect(fake.requests.at(-1)?.path).toBe(`/v1/audio/${id}/`);
		expect(item).toMatchObject({
			source: "openverse",
			id,
			license: { id: "CC0-1.0" },
			via: "freesound",
		});
		expect(
			await openverse().lookup("00000000-0000-4000-8000-00000000ffff", {}),
		).toBeUndefined();
		expect(await code(openverse().lookup("../v1/audio", {}))).toBe(
			"bad_request",
		);
	});
	test("freesound: by id with the key in the header", async () => {
		const item = await freesound().lookup("900000004", {});
		const sent = fake.requests.at(-1);
		expect(sent?.path).toBe("/apiv2/sounds/900000004/");
		expect(sent?.headers.get("authorization")).toBe(`Token ${KEY}`);
		expect(item?.license.id).toBe("CC-BY-4.0");
		expect(await freesound().lookup("999", {})).toBeUndefined();
		expect(await code(freesound().lookup("1/../2", {}))).toBe("bad_request");
	});
});

describe("fetching", () => {
	test("writes the file and the 출처 기록 a document keeps", async () => {
		const p = openverse();
		const item = (await p.search(req(), {})).items[0] as AudioSearchItem;
		const out = join(dir, "openverse.bin");
		const got = await p.fetch(item, out, { workDir: dir });
		expect(got.path).toBe(out);
		expect(readFileSync(out).subarray(0, 4).toString()).toBe("RIFF");
		expect(got.record).toMatchObject({
			source: "openverse",
			source_id: item.id,
			source_url: item.source_url,
			title: "Deep Whoosh #1",
			author: "fixture_one",
			author_url: "https://freesound.org/people/fixture_one",
			license_id: "CC0-1.0",
			license_url: "https://creativecommons.org/publicdomain/zero/1.0/",
			attribution_text: item.attribution_text,
			via: "freesound",
			preview_only: true,
		});
		expect(Number.isNaN(Date.parse(got.record.fetched_at))).toBe(false);
		const provenance = {
			provider: "openverse",
			recipe_hash: "0".repeat(64),
			params: { ...got.record },
		};
		expect(isFetchedProvenance(provenance)).toBe(true);
		expect(
			sourceRecordOf({ id: "a", kind: "audio", provenance, props: {} }),
		).toEqual(got.record);
	});

	test("refuses an item of another source or a license that is not allowed", async () => {
		const p = openverse();
		const item = (await p.search(req(), {})).items[0] as AudioSearchItem;
		expect(
			await code(
				p.fetch({ ...item, source: "freesound" }, join(dir, "x"), {
					workDir: dir,
				}),
			),
		).toBe("bad_request");
		expect(
			await code(
				p.fetch(
					{
						...item,
						license: {
							group: "by",
							id: "CC-BY-NC-4.0",
							url: "https://creativecommons.org/licenses/by-nc/4.0/",
							label: "CC BY-NC 4.0",
							credit: "required",
							commercial: false,
						},
					},
					join(dir, "x"),
					{ workDir: dir },
				),
			),
		).toBe("license_refused");
	});

	test("media comes only from the source's own hosts over https, with no key and no redirects", async () => {
		const seen: { url: string; init: RequestInit | undefined }[] = [];
		const stub = (async (url: string | URL | Request, init?: RequestInit) => {
			seen.push({ url: String(url), init });
			return new Response(new Uint8Array([1, 2, 3]), {
				headers: { "content-type": "audio/mpeg" },
			});
		}) as typeof fetch;
		const p = new FreesoundProvider({
			env: {},
			keys: keys({ FREESOUND_API_KEY: KEY }),
			fetch: stub,
		});
		const item: AudioSearchItem = {
			source: "freesound",
			id: "1",
			title: "t",
			author: "a",
			author_url: null,
			duration_ms: 1000,
			license: licenseFromCode("cc0", "1.0") as AudioSearchItem["license"],
			attribution_text: "x",
			source_url: "https://freesound.org/people/a/sounds/1/",
			preview_url: "https://cdn.freesound.org/previews/0/1-lq.mp3",
			media_url: "https://cdn.freesound.org/previews/0/1-hq.mp3",
			preview_only: true,
			via: null,
			kind: "sfx",
			file_type: "mp3",
		};
		const got = await p.preview(item, {});
		expect(got.type).toBe("audio/mpeg");
		expect(seen[0]?.init?.redirect).toBe("error");
		expect(JSON.stringify(seen[0]?.init?.headers ?? {})).not.toContain(KEY);
		// a file address with a user name and password in it, built from parts
		const withUserInfo = new URL("https://cdn.freesound.org/x.mp3");
		withUserInfo.username = "user";
		withUserInfo.password = "pw";
		for (const bad of [
			"https://evil.example/1.mp3",
			"http://cdn.freesound.org/previews/0/1-lq.mp3",
			withUserInfo.href,
			"https://freesound.org/apiv2/sounds/1/download/",
		])
			expect(await code(p.preview({ ...item, preview_url: bad }, {}))).toBe(
				"bad_result",
			);
		const ov = new OpenverseProvider({ env: {}, keys: keys({}), fetch: stub });
		const ovItem = { ...item, source: "openverse", via: "wikimedia_audio" };
		expect(
			await code(
				ov.preview(
					{ ...ovItem, preview_url: "https://upload.wikimedia.org/a.ogg" },
					{},
				),
			),
		).toBe("no error");
		// a host is allowed only for its own site: a Freesound file is not read for a Wikimedia item
		expect(await code(ov.preview(ovItem, {}))).toBe("bad_result");
		expect(seen.length).toBe(2);
	});
});

// 받는 곳의 목록(packages/core/library/sources.json, #1224)이 검색 출처를 따로 적으므로 두 곳이 어긋나지 않게 본다
test("every sound search source in sources.json is a registered provider with the same key rule and signup page", () => {
	const set = createDefaultProviders();
	const api = sources.sources.filter(
		(x) => x.kind === "api" && x.media.includes("audio"),
	);
	expect(api.map((x) => x.provider).sort()).toEqual(
		set.registry
			.forCapability("audio_search")
			.map((x) => x.id)
			.sort(),
	);
	for (const entry of api) {
		const p = set.registry.get(entry.provider as string) as
			| OpenverseProvider
			| FreesoundProvider
			| CoverrAudioProvider;
		expect([entry.provider, entry.key_required]).toEqual([
			entry.provider,
			p.keyRequired,
		]);
		if (p.keyRequired) expect(entry.key_name).toBe(p.keyName);
		expect(entry.key_signup_url).toBe(apiKeySpec(p.keyNames[0] as string)?.url);
	}
});
