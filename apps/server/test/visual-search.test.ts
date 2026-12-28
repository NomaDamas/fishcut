// 사진과 영상 검색 through the daemon: sources, search, the still and the moving preview, the fetch job and the credit
// lines of the saved words. The providers talk to a local fake Openverse images / Wikimedia Commons / Pexels / Pixabay
// (packages/core/providers/test/fake-visual-search.ts) and FISHCUT_API_FAKE_ONLY=1 refuses any other address; keys
// live in a memory store or a test environment variable, never the keychain.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { FFMPEG } from "@fishcut/core/ffmpeg";
import {
	type FakeVisualSearch,
	startFakeVisualSearch,
} from "../../../packages/core/providers/test/fake-visual-search.ts";
import { Daemon } from "../src/daemon.ts";

let root: string;
let daemon: Daemon;
let fake: FakeVisualSearch;
let projectId: string;
const PEXELS_KEY = "test-pexels-key";
const ENV = [
	"FISHCUT_API_FAKE_ONLY",
	"FISHCUT_API_BASE_OPENVERSE_IMAGES",
	"FISHCUT_API_BASE_WIKIMEDIA_COMMONS",
	"FISHCUT_API_BASE_PEXELS",
	"FISHCUT_API_BASE_PIXABAY",
	"FISHCUT_API_BASE_NASA_IMAGES",
	"FISHCUT_API_BASE_COVERR",
	"FISHCUT_KEY_STORE",
	"PEXELS_API_KEY",
	"PIXABAY_API_KEY",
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
/** A real file made with ffmpeg, so the fetch job's probe sees a picture or a video. */
function make(name: string, args: string[]): Uint8Array {
	const out = join(root, name);
	const r = Bun.spawnSync([FFMPEG, "-v", "error", "-y", ...args, out]);
	if (r.exitCode !== 0) throw new Error(`ffmpeg ${name}: ${r.stderr}`);
	return new Uint8Array(readFileSync(out));
}

beforeAll(async () => {
	fake = startFakeVisualSearch();
	root = mkdtempSync("/tmp/fc-visual-search-");
	fake.files = {
		image: make("still.png", [
			"-f",
			"lavfi",
			"-i",
			"color=c=red:s=48x64",
			"-frames:v",
			"1",
		]),
		video: make("clip.mp4", [
			"-f",
			"lavfi",
			"-i",
			"color=c=blue:s=64x96:d=1:r=10",
			"-pix_fmt",
			"yuv420p",
		]),
	};
	process.env.FISHCUT_API_FAKE_ONLY = "1";
	for (const id of [
		"OPENVERSE_IMAGES",
		"WIKIMEDIA_COMMONS",
		"PEXELS",
		"PIXABAY",
		"NASA_IMAGES",
		"COVERR",
	])
		process.env[`FISHCUT_API_BASE_${id}`] = fake.base;
	process.env.FISHCUT_KEY_STORE = "memory";
	process.env.PEXELS_API_KEY = PEXELS_KEY;
	delete process.env.PIXABAY_API_KEY;
	delete process.env.COVERR_API_KEY;
	daemon = new Daemon({ dataDir: join(root, "data"), gitSha: "test" });
	daemon.start();
	projectId = (
		await call("/api/projects/open", {
			path: join(root, "project"),
			create: true,
			name: "visual-search",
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
	test("sources: the keyless ones come first and are the default; keyed ones name their key, the key page and the home link", async () => {
		const got = await call("/api/visual-search/sources");
		expect(got.status).toBe(200);
		expect(got.body.sources.map((s: { id: string }) => s.id)).toEqual([
			"openverse-images",
			"wikimedia-commons",
			"nasa-images",
			"pexels",
			"pixabay",
			"coverr",
		]);
		const byId = Object.fromEntries(
			got.body.sources.map((s: { id: string }) => [s.id, s]),
		);
		expect(byId["openverse-images"]).toMatchObject({
			default: true,
			key_required: false,
			key_present: false,
			key_names: [],
			signup_url: null,
			home_url: "https://openverse.org/",
			kinds: ["photo", "illustration"],
		});
		expect(byId.pexels).toMatchObject({
			default: false,
			key_required: true,
			key_present: true,
			key_names: ["PEXELS_API_KEY"],
			signup_url: "https://www.pexels.com/api/",
			home_url: "https://www.pexels.com/",
			kinds: ["photo", "video"],
		});
		expect(byId.pixabay).toMatchObject({
			key_present: false,
			signup_url: "https://pixabay.com/api/docs/",
			kinds: ["photo", "illustration", "video"],
		});
		expect(byId["nasa-images"]).toMatchObject({
			default: true,
			key_required: false,
			key_names: [],
			home_url: "https://images.nasa.gov/",
			kinds: ["photo", "video"],
		});
		// the Coverr API (decided 2026-11-16): off until the person's key; the key is asked for by mail
		expect(byId.coverr).toMatchObject({
			key_required: true,
			key_present: false,
			key_names: ["COVERR_API_KEY"],
			signup_url: "https://api.coverr.co/docs/auth/",
			home_url: "https://coverr.co/",
			kinds: ["video"],
			brand_logo: true,
		});
		expect(byId.pexels.brand_logo).toBe(false);
		const models = await call("/api/models?capability=visual_search");
		const state = Object.fromEntries(
			models.body.models.map((m: { provider: string; state: string }) => [
				m.provider,
				m.state,
			]),
		);
		expect(state).toEqual({
			"openverse-images": "configured",
			"wikimedia-commons": "configured",
			pexels: "configured",
			pixabay: "key_missing",
			"nasa-images": "configured",
			coverr: "key_missing",
		});
	});

	// covers(command): visual-search
	test("search: every allowed family by default, the daemon's preview paths, no source file addresses", async () => {
		const got = await call("/api/visual-search?q=street");
		expect(got.status).toBe(200);
		expect(got.body.source).toBe("openverse-images");
		expect(got.body.licenses).toEqual([
			"cc0",
			"pd",
			"by",
			"by-sa",
			"site",
			"nc",
		]);
		const item = got.body.items[0];
		expect(item).toMatchObject({
			source: "openverse-images",
			media: "image",
			license_id: "CC0-1.0",
			license_credit: "optional",
			license_commercial: true,
			license_condition: null,
			preview: `/api/visual-search/preview/openverse-images/${item.id}`,
			preview_video: null,
		});
		expect(JSON.stringify(got.body)).not.toContain("/media/");
		expect(item.media_url).toBeUndefined();
		const video = await call(
			"/api/visual-search?q=street&source=pexels&kind=video&orientation=portrait",
		);
		expect(video.body.items[0]).toMatchObject({
			id: "video-900000041",
			media: "video",
			preview_video: "/api/visual-search/preview-video/pexels/video-900000041",
		});
		// CC BY-SA states its condition; NASA its credit
		const sa = await call(
			"/api/visual-search?q=street&source=wikimedia-commons&licenses=by-sa",
		);
		expect(sa.body.items[0]).toMatchObject({
			license_id: "CC-BY-SA-4.0",
			license_credit: "required",
			license_commercial: true,
			license_condition: "동일조건변경허락(CC BY-SA)",
		});
		const nasa = await call("/api/visual-search?q=earth&source=nasa-images");
		expect(nasa.body.items[0]).toMatchObject({
			id: "PIA00342",
			license_id: "LicenseRef-NASA-Media",
			license_condition: "NASA 제공, NASA가 보증하지 않음",
		});
	});

	test("search refuses NC (but the Coverr API's) and ND, unknown kinds, shapes and sources, and a missing key, before calling anyone", async () => {
		const before = fake.requests.length;
		for (const [path, status, code] of [
			["/api/visual-search?q=a&licenses=by-nc-sa", 400, "bad_params"],
			["/api/visual-search?q=a&source=coverr&kind=video", 400, "key_missing"],
			["/api/visual-search?q=a&licenses=by-nc", 400, "bad_params"],
			["/api/visual-search?q=a&kind=gif", 400, "bad_params"],
			["/api/visual-search?q=a&orientation=square", 400, "bad_params"],
			["/api/visual-search?q=a&source=unsplash", 404, "unknown_source"],
			["/api/visual-search?q=a&source=pixabay", 400, "key_missing"],
			["/api/visual-search?q=", 400, "bad_request"],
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

	test("Coverr logo: read by the daemon from the source's address, served as an SVG image in both colors; other sources and variants refused", async () => {
		const n = fake.requests.length;
		for (const variant of ["white", "dark"]) {
			const got = await call(`/api/visual-search/brand/coverr/${variant}`);
			expect(got.status).toBe(200);
			expect(got.headers.get("content-type")).toBe("image/svg+xml");
			expect(got.headers.get("x-content-type-options")).toBe("nosniff");
			expect(new TextDecoder().decode(got.bytes)).toContain("<svg");
		}
		await call("/api/visual-search/brand/coverr/white");
		expect(fake.requests.slice(n).map((r) => r.path)).toEqual([
			"/coverr-public/logos/logo-white.svg",
			"/coverr-public/logos/logo-dark.svg",
		]);
		for (const [path, status, code] of [
			["/api/visual-search/brand/coverr/red", 400, "bad_params"],
			["/api/visual-search/brand/pexels/white", 404, "no_brand_logo"],
			["/api/visual-search/brand/nope/white", 404, "unknown_source"],
		] as const) {
			const got = await call(path);
			expect([path, got.status, got.body.error.code]).toEqual([
				path,
				status,
				code,
			]);
		}
	});

	test("previews: the still and the moving preview are streamed by the daemon, kept for a while, Range works", async () => {
		const items = (
			await call("/api/visual-search?q=street&source=pexels&kind=video")
		).body.items;
		const v = items[0];
		const media = () =>
			fake.requests.filter((r) => r.path.startsWith("/media/")).length;
		const before = media();
		const still = await call(v.preview);
		expect(still.status).toBe(200);
		expect(still.headers.get("content-type")).toBe("image/png");
		const moving = await call(v.preview_video);
		expect(moving.headers.get("content-type")).toBe("video/mp4");
		const part = await call(v.preview_video, undefined, { range: "bytes=0-3" });
		expect(part.status).toBe(206);
		expect(part.headers.get("content-range")).toBe(
			`bytes 0-3/${moving.bytes.length}`,
		);
		expect(media()).toBe(before + 2);
		const unknown = await call("/api/visual-search/preview/pexels/photo-999");
		expect(unknown.body.error.code).toBe("search_again");
	});
});

describe("visual_search.fetch", () => {
	// covers(command): visual-search
	test("a picture becomes an image asset with its 출처 기록 in one system entry; its credit line is optional", async () => {
		const item = (await call("/api/visual-search?q=street")).body.items[0];
		const before = (await call(p())).body.doc;
		const job = (
			await run("visual_search.fetch", {
				source: "openverse-images",
				id: item.id,
			})
		).body.job;
		expect(job.status).toBe("done");
		expect(job.result.entry.actor).toBe("system");
		expect(job.result.entry.label).toBe("받은 사진");
		expect(job.result.default_duration_us).toBeGreaterThan(0);
		const doc = (await call(p())).body.doc;
		expect(doc.tracks).toEqual(before.tracks);
		const asset = doc.assets.find(
			(a: { id: string }) => a.id === job.result.asset_id,
		);
		expect(asset.kind).toBe("image");
		expect([asset.props.width, asset.props.height]).toEqual([48, 64]);
		expect(asset.source.path).toMatch(
			/^media\/imported\/openverse-images-[^/]+\.png$/,
		);
		expect(existsSync(join(root, "project", asset.source.path))).toBe(true);
		expect(asset.provenance.params).toMatchObject({
			source: "openverse-images",
			source_id: item.id,
			source_url: item.source_url,
			license_id: "CC0-1.0",
			via: "stocksnap",
		});
		const inserted = await call(p("/apply"), {
			commands: [
				{
					type: "segment.insert",
					params: {
						asset_id: asset.id,
						at_us: 0,
						duration_us: job.result.default_duration_us,
					},
				},
			],
			label: "insert fetched picture",
		});
		expect(inserted.status).toBe(200);
		const copy = await call(p("/publishing/copy"));
		expect(copy.body.credits.required).toEqual([]);
		expect(copy.body.credits.optional.length).toBe(1);
	}, 30000);

	test("a Pexels video becomes a video asset with its length; a file that is not what the search said is refused", async () => {
		const v = (
			await call("/api/visual-search?q=street&source=pexels&kind=video")
		).body.items[0];
		const job = (
			await run("visual_search.fetch", { source: "pexels", id: v.id })
		).body.job;
		expect(job.status).toBe("done");
		expect(job.result.entry.label).toBe("받은 영상");
		const asset = (await call(p())).body.doc.assets.find(
			(a: { id: string }) => a.id === job.result.asset_id,
		);
		expect(asset.kind).toBe("video");
		expect(asset.props.duration_us).toBeGreaterThan(0);
		expect(asset.provenance.params).toMatchObject({
			source: "pexels",
			license_id: "LicenseRef-Pexels",
			author: "Example Videographer",
		});

		const photo = (await call("/api/visual-search?q=street&source=pexels")).body
			.items[0];
		const assets = (await call(p())).body.doc.assets.length;
		const saved = fake.files.image;
		fake.files.image = fake.files.video;
		try {
			const wrong = (
				await run("visual_search.fetch", { source: "pexels", id: photo.id })
			).body.job;
			expect(wrong.status).toBe("failed");
			expect(JSON.stringify(wrong.error)).toContain("bad_result");
		} finally {
			fake.files.image = saved;
		}
		expect((await call(p())).body.doc.assets.length).toBe(assets);
	}, 30000);

	test("an item not in the recent results is looked up by id; bad params are refused", async () => {
		const looked = (
			await run("visual_search.fetch", {
				source: "pexels",
				id: "photo-900000032",
			})
		).body.job;
		expect(looked.status).toBe("done");
		const missing = (
			await run("visual_search.fetch", { source: "pexels", id: "photo-42" })
		).body.job;
		expect(missing.status).toBe("failed");
		expect(JSON.stringify(missing.error)).toContain("not_found");
		for (const params of [
			{ source: "pexels" },
			{ source: "pexels", id: "a/b" },
			{ source: "pexels", id: "photo-1", sha256: "0".repeat(64) },
		]) {
			const got = await call(p("/jobs"), {
				type: "visual_search.fetch",
				params,
			});
			expect(got.status).toBe(400);
		}
		const unknown = await call(p("/jobs"), {
			type: "visual_search.fetch",
			params: { source: "unsplash", id: "1" },
		});
		expect(unknown.status).toBe(404);
	}, 30000);
});
