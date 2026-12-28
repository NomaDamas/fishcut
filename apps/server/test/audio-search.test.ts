// 소리 검색 through the daemon: sources, search, preview, the fetch job and the credit lines of the saved words. The
// providers talk to a local fake Openverse/Freesound (packages/core/providers/test/fake-audio-search.ts) and
// FISHCUT_API_FAKE_ONLY=1 refuses any other address; keys live in a memory store, never the keychain.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
	type FakeAudioSearch,
	fixture,
	startFakeAudioSearch,
	toneWav,
} from "../../../packages/core/providers/test/fake-audio-search.ts";
import { Daemon } from "../src/daemon.ts";

let root: string;
let daemon: Daemon;
let fake: FakeAudioSearch;
let projectId: string;
const ENV = [
	"FISHCUT_API_FAKE_ONLY",
	"FISHCUT_API_BASE_OPENVERSE",
	"FISHCUT_API_BASE_FREESOUND",
	"FISHCUT_API_BASE_COVERR_AUDIO",
	"FISHCUT_KEY_STORE",
	"COVERR_API_KEY",
] as const;
const previous = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
type Answer = {
	status: number;
	// biome-ignore lint/suspicious/noExplicitAny: HTTP JSON is inspected in integration assertions.
	body: any;
	headers: Headers;
	bytes: Uint8Array;
};
async function call(
	path: string,
	body?: unknown,
	headers?: Record<string, string>,
): Promise<Answer> {
	const res = await fetch(`http://localhost${path}`, {
		method: body === undefined ? "GET" : "POST",
		...(body !== undefined ? { body: JSON.stringify(body) } : {}),
		...(headers ? { headers } : {}),
		unix: daemon.socketPath,
	} as RequestInit);
	const bytes = new Uint8Array(await res.arrayBuffer());
	const type = res.headers.get("content-type") ?? "";
	return {
		status: res.status,
		headers: res.headers,
		bytes,
		body: type.includes("json")
			? JSON.parse(new TextDecoder().decode(bytes))
			: null,
	};
}
const p = (tail = "") => `/api/projects/${projectId}${tail}`;
async function run(type: string, params: object) {
	const started = await call(p("/jobs"), { type, params });
	if (started.status !== 200) return started;
	for (let n = 0; n < 30; n++) {
		const job = (await call(`/api/jobs/${started.body.job.id}?wait=2`)).body
			.job;
		if (!["queued", "running"].includes(job.status))
			return { status: 200, body: { job } };
	}
	throw new Error("fetch job timeout");
}

beforeAll(async () => {
	fake = startFakeAudioSearch();
	root = mkdtempSync("/tmp/fc-audio-search-");
	process.env.FISHCUT_API_FAKE_ONLY = "1";
	process.env.FISHCUT_API_BASE_OPENVERSE = fake.base;
	process.env.FISHCUT_API_BASE_FREESOUND = fake.base;
	process.env.FISHCUT_API_BASE_COVERR_AUDIO = fake.base;
	process.env.FISHCUT_KEY_STORE = "memory";
	delete process.env.COVERR_API_KEY;
	daemon = new Daemon({ dataDir: join(root, "data"), gitSha: "test" });
	daemon.start();
	projectId = (
		await call("/api/projects/open", {
			path: join(root, "project"),
			create: true,
			name: "audio-search",
		})
	).body.project.id;
});
afterAll(async () => {
	await daemon.stop();
	fake.stop();
	for (const k of ENV)
		if (previous[k] === undefined) delete process.env[k];
		else process.env[k] = previous[k];
	rmSync(root, { recursive: true, force: true });
});

describe("routes", () => {
	test("sources: Openverse needs no key and is the default; Freesound names its key and where to get it", async () => {
		const got = await call("/api/audio-search/sources");
		expect(got.status).toBe(200);
		const byId = Object.fromEntries(
			got.body.sources.map((s: { id: string }) => [s.id, s]),
		);
		expect(byId.openverse).toMatchObject({
			default: true,
			key_required: false,
			key_present: false,
			key_names: ["OPENVERSE_CLIENT_ID", "OPENVERSE_CLIENT_SECRET"],
			signup_url: "https://api.openverse.org/v1/#tag/auth/operation/register",
			terms_url: "https://docs.openverse.org/terms_of_service.html",
		});
		expect(byId.freesound).toMatchObject({
			default: false,
			key_required: true,
			key_present: false,
			key_names: ["FREESOUND_API_KEY"],
			signup_url: "https://freesound.org/apiv2/apply/",
		});
		// Coverr music (#1270): the same key as the Coverr videos, off until it is saved, and its terms ask for its logo
		expect(byId["coverr-audio"]).toMatchObject({
			default: false,
			key_required: true,
			key_present: false,
			key_names: ["COVERR_API_KEY"],
			signup_url: "https://api.coverr.co/docs/auth/",
			brand_logo: true,
		});
		expect(byId.openverse.brand_logo).toBe(false);
		const models = await call("/api/models?capability=audio_search");
		const state = Object.fromEntries(
			models.body.models.map((m: { provider: string; state: string }) => [
				m.provider,
				m.state,
			]),
		);
		expect(state).toEqual({
			openverse: "configured",
			freesound: "key_missing",
			"coverr-audio": "key_missing",
		});
	});

	test("Coverr logo: read by the daemon from the source's address, served as an image in both colors; other sources and variants refused", async () => {
		const n = fake.requests.length;
		for (const variant of ["white", "dark"]) {
			const got = await call(`/api/audio-search/brand/coverr-audio/${variant}`);
			expect(got.status).toBe(200);
			expect(got.headers.get("content-type")).toBe("image/svg+xml");
			expect(new TextDecoder().decode(got.bytes)).toContain("<svg");
		}
		// the second read of each color came from the daemon's short cache
		await call("/api/audio-search/brand/coverr-audio/white");
		expect(fake.requests.slice(n).map((r) => r.path)).toEqual([
			"/coverr-public/logos/logo-white.svg",
			"/coverr-public/logos/logo-dark.svg",
		]);
		const refused = [
			["/api/audio-search/brand/coverr-audio/red", 400, "bad_params"],
			["/api/audio-search/brand/openverse/white", 404, "no_brand_logo"],
			["/api/audio-search/brand/jamendo/white", 404, "unknown_source"],
		] as const;
		for (const [path, status, code] of refused) {
			const got = await call(path);
			expect([path, got.status, got.body.error.code]).toEqual([
				path,
				status,
				code,
			]);
		}
	});

	test("Coverr music: a key is needed; with one, a search answers non-commercial music tracks and the preview streams through the daemon", async () => {
		const none = await call("/api/audio-search?q=ambient&source=coverr-audio");
		expect([none.status, none.body.error.code]).toEqual([400, "key_missing"]);
		process.env.COVERR_API_KEY = "test-coverr-key";
		try {
			const got = await call(
				"/api/audio-search?q=ambient&source=coverr-audio&kind=bgm",
			);
			expect(got.status).toBe(200);
			expect(
				got.body.items.map((i: { id: string; license_group: string }) => [
					i.id,
					i.license_group,
				]),
			).toEqual([
				["gpIAc9b7pk", "nc"],
				["Qm3xT8vLd2", "nc"],
			]);
			expect(got.body.items[0].license_condition).toBe("비상업 이용만");
			expect(JSON.stringify(got.body)).not.toContain("storage.coverr.co");
			const heard = await call(got.body.items[0].preview);
			expect(heard.headers.get("content-type")).toBe("audio/wav");
			// effects only: Coverr holds music, so nothing is asked of it
			const n = fake.requests.length;
			const sfx = await call(
				"/api/audio-search?q=ambient&source=coverr-audio&kind=sfx",
			);
			expect(sfx.body.items).toEqual([]);
			expect(fake.requests.length).toBe(n);
		} finally {
			delete process.env.COVERR_API_KEY;
		}
	});

	test("search: every allowed family by default (2026-11-15), only CC0 when asked, no source file addresses in the answer", async () => {
		const got = await call("/api/audio-search?q=whoosh&kind=sfx");
		expect(got.status).toBe(200);
		expect(got.body.source).toBe("openverse");
		expect(got.body.licenses).toEqual([
			"cc0",
			"pd",
			"by",
			"by-sa",
			"site",
			"nc",
		]);
		expect(fake.requests.at(-1)?.query.get("license")).toBe("cc0,pdm,by,by-sa");
		expect(
			got.body.items.map((i: { license_id: string }) => i.license_id),
		).toEqual(["CC0-1.0", "CC0-1.0", "CC0-1.0", "CC-BY-4.0"]);
		const item = got.body.items[0];
		expect(item).toMatchObject({
			source: "openverse",
			title: "Deep Whoosh #1",
			license_label: "CC0 1.0",
			license_credit: "optional",
			license_commercial: true,
			license_condition: null,
			preview: `/api/audio-search/preview/openverse/${item.id}`,
		});
		expect(got.body.items[3]).toMatchObject({
			license_group: "by",
			license_credit: "required",
		});
		expect(JSON.stringify(got.body)).not.toContain("/media/");
		expect(item.media_url).toBeUndefined();
		const cc0 = await call("/api/audio-search?q=whoosh&kind=sfx&licenses=cc0");
		expect(fake.requests.at(-1)?.query.get("license")).toBe("cc0");
		expect(
			cc0.body.items.map((i: { license_id: string }) => i.license_id),
		).toEqual(["CC0-1.0", "CC0-1.0", "CC0-1.0"]);
	});

	test("search refuses NC/ND licenses, unknown sources and a missing key before calling anyone", async () => {
		const before = fake.requests.length;
		for (const [path, status, code] of [
			["/api/audio-search?q=a&licenses=by-nc", 400, "bad_params"],
			["/api/audio-search?q=a&licenses=cc0,by-nd", 400, "bad_params"],
			["/api/audio-search?q=a&licenses=by-nc-sa", 400, "bad_params"],
			["/api/audio-search?q=a&kind=voice", 400, "bad_params"],
			["/api/audio-search?q=a&source=jamendo", 404, "unknown_source"],
			["/api/audio-search?q=a&source=freesound", 400, "key_missing"],
			["/api/audio-search?q=", 400, "bad_request"],
		] as const) {
			const got = await call(path);
			expect([path, got.status, got.body.error.code]).toEqual([
				path,
				status,
				code,
			]);
		}
		expect(fake.requests.length).toBe(before);
	});

	test("preview: streamed by the daemon, kept for a while, Range works, unknown results refused", async () => {
		const item = (await call("/api/audio-search?q=whoosh&kind=sfx")).body
			.items[1];
		const media = () =>
			fake.requests.filter((r) => r.path.startsWith("/media/")).length;
		const before = media();
		const got = await call(item.preview);
		expect(got.status).toBe(200);
		expect(got.headers.get("content-type")).toBe("audio/wav");
		expect(new TextDecoder().decode(got.bytes.subarray(0, 4))).toBe("RIFF");
		const again = await call(item.preview, undefined, { range: "bytes=0-3" });
		expect(again.status).toBe(206);
		expect(again.headers.get("content-range")).toBe(
			`bytes 0-3/${got.bytes.length}`,
		);
		expect(new TextDecoder().decode(again.bytes)).toBe("RIFF");
		expect(media()).toBe(before + 1);
		const unknown = await call(
			"/api/audio-search/preview/openverse/00000000-0000-4000-8000-000000000000",
		);
		expect(unknown.status).toBe(404);
		expect(unknown.body.error.code).toBe("search_again");
	});
});

describe("audio_search.fetch", () => {
	test("adds an audio asset with its 출처 기록 in one system entry; its credit line follows its segment", async () => {
		const item = (
			await call("/api/audio-search?q=whoosh&kind=sfx&licenses=cc0,by")
		).body.items.at(-1);
		expect(item.license_id).toBe("CC-BY-4.0");
		const before = (await call(p())).body.doc;
		const job = (
			await run("audio_search.fetch", { source: "openverse", id: item.id })
		).body.job;
		expect(job.status).toBe("done");
		expect(job.result.entry.actor).toBe("system");
		expect(job.result.entry.label).toBe("받은 소리");
		const doc = (await call(p())).body.doc;
		expect(doc.tracks).toEqual(before.tracks);
		const asset = doc.assets.find(
			(a: { id: string }) => a.id === job.result.asset_id,
		);
		expect(asset.kind).toBe("audio");
		expect(asset.name).toBe(item.title);
		expect(asset.props.duration_us).toBeGreaterThan(0);
		expect(asset.source.path).toMatch(
			/^media\/imported\/openverse-[^/]+\.wav$/,
		);
		expect(existsSync(join(root, "project", asset.source.path))).toBe(true);
		expect(asset.provenance.provider).toBe("openverse");
		expect(asset.provenance.job_id).toBe(job.id);
		expect(asset.provenance.recipe_hash).toMatch(/^[0-9a-f]{64}$/);
		expect(asset.provenance.params).toMatchObject({
			source: "openverse",
			source_id: item.id,
			source_url: item.source_url,
			title: item.title,
			author: item.author,
			author_url: item.author_url,
			license_id: "CC-BY-4.0",
			license_url: "https://creativecommons.org/licenses/by/4.0/",
			attribution_text: item.attribution_text,
			via: "freesound",
			preview_only: true,
		});
		expect(Number.isNaN(Date.parse(asset.provenance.params.fetched_at))).toBe(
			false,
		);

		// placed on the timeline, then taken off again: the asset stays and its credit line goes (the bin rule for fetched files is in packages/core/publishing/credits.test.ts)
		const inserted = await call(p("/apply"), {
			commands: [
				{
					type: "segment.insert",
					params: {
						asset_id: asset.id,
						at_us: 0,
						duration_us: asset.props.duration_us,
					},
				},
			],
			label: "insert fetched",
		});
		expect(inserted.status).toBe(200);
		const placed = (await call(p())).body.doc;
		const segment = placed.tracks
			.flatMap(
				(t: { segments: { id: string; asset_id: string }[] }) => t.segments,
			)
			.find((s: { asset_id: string }) => s.asset_id === asset.id);

		// 출처 표기: the CC BY line is required, made from the asset
		const copy = await call(p("/publishing/copy"));
		expect(copy.body.credits.required).toEqual([
			`"${item.title}", ${item.author}, CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/), ${item.source_url}`,
		]);
		expect(copy.body.credits.optional).toEqual([]);

		const removed = await call(p("/apply"), {
			commands: [
				{ type: "segment.delete", params: { segment_id: segment.id } },
			],
			label: "remove fetched",
		});
		expect(removed.status).toBe(200);
		const after = (await call(p())).body.doc;
		expect(after.assets.some((a: { id: string }) => a.id === asset.id)).toBe(
			true,
		);
		expect((await call(p("/publishing/copy"))).body.credits.required).toEqual(
			[],
		);
	}, 30000);

	test("a pinned item by source and id: fetched with the sha256 it must have, refused on a mismatch", async () => {
		const id = "8c2bd8e0-0000-0000-0000-000000000000";
		// the Wikimedia music fixture item is never searched in this file, so the worker looks it up
		const bgm = (
			fixture("openverse-audio-search-bgm.json").results as { id: string }[]
		)[0]?.id as string;
		const wav = createHash("sha256").update(toneWav()).digest("hex");
		const before = (await call(p())).body.doc.assets.length;
		const wrong = (
			await run("audio_search.fetch", {
				source: "openverse",
				id: bgm,
				sha256: "0".repeat(64),
			})
		).body.job;
		expect(wrong.status).toBe("failed");
		expect(JSON.stringify(wrong.error)).toContain("sha256_mismatch");
		expect((await call(p())).body.doc.assets.length).toBe(before);
		const pinned = (
			await run("audio_search.fetch", {
				source: "openverse",
				id: bgm,
				sha256: wav,
			})
		).body.job;
		expect(pinned.status).toBe("done");
		const asset = (await call(p())).body.doc.assets.find(
			(a: { id: string }) => a.id === pinned.result.asset_id,
		);
		expect(asset.source.sha256).toBe(wav);
		expect(asset.provenance.params).toMatchObject({
			source_id: bgm,
			via: "wikimedia_audio",
			license_id: "CC0-1.0",
		});
		const missing = (
			await run("audio_search.fetch", { source: "openverse", id })
		).body.job;
		expect(missing.status).toBe("failed");
		expect(JSON.stringify(missing.error)).toContain("not_found");
	}, 30000);

	test("refuses bad params and unknown sources before any work", async () => {
		for (const params of [
			{ source: "openverse", id: "x", media_url: "https://evil.example/a.mp3" },
			{ source: "openverse", id: "../x" },
			{ source: "openverse", id: "x", sha256: "ABC" },
		]) {
			const got = await call(p("/jobs"), {
				type: "audio_search.fetch",
				params,
			});
			expect(got.status).toBe(400);
		}
		const source = await call(p("/jobs"), {
			type: "audio_search.fetch",
			params: { source: "jamendo", id: "x" },
		});
		expect(source.status).toBe(404);
	});
});
