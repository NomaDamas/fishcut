import { afterAll, expect, test } from "bun:test";
import {
	existsSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
	type DiscoveryCandidate,
	type DiscoveryProvider,
	DiscoveryProviderError,
	DiscoveryRegistry,
	importedCandidate,
	normalizeDiscoveryUrl,
} from "@fishcut/core/discovery";
import { YoutubeDataApiProvider } from "@fishcut/core/discovery/youtube";
import { BUNDLED_TEMPLATES, setSkillTemplates } from "@fishcut/core/templates";
import { Daemon } from "../src/daemon.ts";
import { ReferenceDiscoveryService } from "../src/reference-discovery.ts";

const dirs: string[] = [];
const temp = () => {
	const p = mkdtempSync("/tmp/fishcut-discover-");
	dirs.push(p);
	return p;
};
afterAll(() => {
	for (const d of dirs) rmSync(d, { recursive: true, force: true });
});
const url = "https://www.youtube.com/shorts/abcdefghijk";
function registry(
	run: DiscoveryProvider["search"] = async () => [importedCandidate(url)],
) {
	return new DiscoveryRegistry().register({
		id: "fixture",
		name: "fixture",
		platforms: ["youtube"],
		available: () => true,
		limitation: "fixture",
		search: run,
	});
}
async function finish(service: ReferenceDiscoveryService, id: string) {
	for (let i = 0; i < 100 && service.search(id).status === "running"; i++)
		await Bun.sleep(5);
	return service.search(id);
}
test("canonical identity deduplicates variants; rejects hostile links", () => {
	expect(importedCandidate(url).id).toBe(
		importedCandidate("https://youtu.be/abcdefghijk?feature=share").id,
	);
	for (const bad of [
		"https://youtube.com.evil.test/shorts/abcdefghijk",
		Object.assign(new URL("https://youtube.com/shorts/abcdefghijk"), {
			username: "fixture",
		}).href,
		"file:///etc/passwd",
		"https://127.0.0.1/video/1",
		"https://vm.tiktok.com/example",
		"https://youtube.com:444/shorts/abcdefghijk",
	])
		expect(() => normalizeDiscoveryUrl(bad)).toThrow();
	expect(
		importedCandidate("https://www.instagram.com/reels/ABC_123/?x=1").url,
	).toBe("https://www.instagram.com/reel/ABC_123/");
	expect(
		importedCandidate("https://www.tiktok.com/@someone/video/123456?x=1")
			.platform,
	).toBe("tiktok");
});
test("batch validation is atomic, metrics need evidence, outlier needs baseline", () => {
	const d = temp();
	const s = new ReferenceDiscoveryService(d, registry());
	expect(() =>
		s.importMany([{ url }, { url: "https://evil.test/" }]),
	).toThrow();
	expect(s.results()).toHaveLength(0);
	expect(s.searches()).toHaveLength(0);
	expect(() => s.import({ url, metrics: { views: 9 } })).toThrow();
	const date = "2026-11-15T00:00:00Z";
	expect(() =>
		s.import({
			url,
			metrics: { outlier: 3, observed_at: date },
			evidence: { source: "manual", observed_at: date },
		}),
	).toThrow();
	const c = s.import({
		url,
		metrics: { views: 0, likes: null, observed_at: date },
		evidence: { source: "manual observation", observed_at: date },
	});
	expect(c.metrics.views).toBe(0);
	expect(c.metrics.likes).toBeNull();
	expect(c.metrics.outlier).toBeNull();
	expect(s.searches()[0]?.candidate_ids).toEqual([c.id]);
});
test("refresh preserves human notes, saved records survive daemon-store restart", async () => {
	const d = temp();
	const s = new ReferenceDiscoveryService(d, registry());
	const c = s.import({
		url,
		user_notes: "keep human judgment",
		interpretation: "hypothesis",
	});
	s.save(c.id, {});
	const search = s.start({ query: "test" });
	expect((await finish(s, search.id)).status).toBe("completed");
	const reboot = new ReferenceDiscoveryService(d, registry());
	expect(reboot.saved()[0]?.user_notes).toBe("keep human judgment");
	expect(reboot.saved()[0]?.interpretation).toBe("hypothesis");
	expect(reboot.search(search.id).candidate_ids).toEqual([c.id]);
});
test("cancellation defeats late provider results, failure is explicit, concurrency bounded", async () => {
	let release: (value: DiscoveryCandidate[]) => void = () => {};
	const s = new ReferenceDiscoveryService(
		temp(),
		registry(
			async () =>
				new Promise((r) => {
					release = r;
				}),
		),
	);
	const a = s.start({ query: "one" });
	s.start({ query: "two" });
	expect(() => s.start({ query: "three" })).toThrow();
	s.cancel(a.id);
	release([importedCandidate(url)]);
	s.stop();
	expect(s.search(a.id).status).toBe("canceled");
	expect(s.results(a.id)).toHaveLength(0);
	const fail = new ReferenceDiscoveryService(
		temp(),
		registry(async () => {
			throw new Error("public access blocked");
		}),
	);
	const b = fail.start({ query: "test" });
	expect((await finish(fail, b.id)).error).toBe("public access blocked");
});
// 스타일 붙임 and 받은 자리 (glossary, #1655): kept with the candidate, so a new search or a refresh of it must not drop them
test("style tags are shared across frames, and uninstalling a skill does not strand a tag", () => {
	const service = new ReferenceDiscoveryService(temp(), registry());
	const c = service.import({ url });
	service.save(c.id, {});
	const shared = BUNDLED_TEMPLATES.styles.find((s) => s.id === "explainer");
	if (!shared) throw new Error("Missing explainer");
	const scoped = { ...shared, frame: "canvas", frames: [] };
	try {
		setSkillTemplates({
			frames: [],
			textStyles: [],
			styles: [scoped, { ...scoped, id: "custom-demo" }],
		});
		expect(service.tag(c.id, { style: "explainer" }).styles).toContain(
			"explainer",
		);
		service.tag(c.id, { style: "custom-demo" });
	} finally {
		setSkillTemplates({ frames: [], textStyles: [], styles: [] });
	}
	expect(service.untag(c.id, { style: "custom-demo" }).styles).toEqual([
		"explainer",
	]);
});

test("a style tag and a download place survive a search that finds the candidate again, and a restart", async () => {
	const d = temp();
	const s = new ReferenceDiscoveryService(d, registry());
	const c = s.import({ url });
	s.save(c.id, {});
	s.tag(c.id, { style: "dev-demo" });
	expect(
		s.linkDownload(c.id, { project_dir: "/tmp/analysis", asset_id: "asset_1" }),
	).toBe(true);
	// a candidate this store does not hold is no error and records nothing
	expect(
		s.linkDownload("youtube:zzzzzzzzzzz", {
			project_dir: "/tmp/analysis",
			asset_id: "asset_9",
		}),
	).toBe(false);
	const search = s.start({ query: "test" });
	expect((await finish(s, search.id)).status).toBe("completed");
	expect(s.candidate(c.id).styles).toEqual(["dev-demo"]);
	expect(s.candidate(c.id).downloads).toMatchObject([
		{ project_dir: "/tmp/analysis", asset_id: "asset_1" },
	]);
	const reboot = new ReferenceDiscoveryService(d, registry());
	expect(reboot.styleCandidates("dev-demo").map((x) => x.id)).toEqual([c.id]);
	expect(reboot.styleCandidates("tips")).toEqual([]);
	// the same place is one record, and only the newest ten are kept
	for (let i = 0; i < 12; i++)
		reboot.linkDownload(c.id, {
			project_dir: "/tmp/analysis",
			asset_id: `asset_${i}`,
		});
	reboot.linkDownload(c.id, {
		project_dir: "/tmp/analysis",
		asset_id: "asset_11",
	});
	const kept = reboot.candidate(c.id).downloads ?? [];
	expect(kept).toHaveLength(10);
	expect(kept.at(-1)?.asset_id).toBe("asset_11");
	// an imported record again (the person's import of the same link) keeps them too
	reboot.import({ url, user_notes: "again" });
	expect(reboot.candidate(c.id).styles).toEqual(["dev-demo"]);
	expect(reboot.candidate(c.id).downloads).toHaveLength(10);
});
// 담은 때 (#2827): the time a candidate went from not saved to saved, which the 레퍼런스 보관함 orders by
test("saved_at is written when a candidate becomes saved, and only then", async () => {
	const d = temp();
	const s = new ReferenceDiscoveryService(d, registry());
	const c = s.import({ url });
	expect(c.saved_at).toBeUndefined();
	const at = s.save(c.id, {}).saved_at;
	expect(Date.parse(at ?? "")).toBeGreaterThanOrEqual(Date.parse(c.created_at));
	await Bun.sleep(5);
	// saving a saved one again, a new import of it, a search that finds it and a restart keep the time
	expect(s.save(c.id, { user_notes: "again" }).saved_at).toBe(at);
	expect(s.import({ url, user_notes: "imported" }).saved_at).toBe(at);
	const search = s.start({ query: "test" });
	expect((await finish(s, search.id)).status).toBe("completed");
	expect(s.candidate(c.id).saved_at).toBe(at);
	const reboot = new ReferenceDiscoveryService(d, registry());
	expect(reboot.candidate(c.id).saved_at).toBe(at);
	expect(reboot.unsave(c.id).saved_at).toBeUndefined();
	await Bun.sleep(5);
	expect(Date.parse(reboot.save(c.id, {}).saved_at ?? "")).toBeGreaterThan(
		Date.parse(at ?? ""),
	);
	// a time nobody can read, or one on a candidate that is not saved, is dropped when the store is read
	const path = join(d, "reference-discovery.json");
	const disk = JSON.parse(readFileSync(path, "utf8"));
	disk.candidates[0].saved_at = "yesterday";
	writeFileSync(path, JSON.stringify(disk));
	expect(
		new ReferenceDiscoveryService(d, registry()).candidate(c.id).saved_at,
	).toBeUndefined();
	disk.candidates[0].saved = false;
	disk.candidates[0].saved_at = at;
	writeFileSync(path, JSON.stringify(disk));
	expect(
		new ReferenceDiscoveryService(d, registry()).candidate(c.id).saved_at,
	).toBeUndefined();
});
test("a bad styles or downloads entry in the store file is dropped, the candidate stays", () => {
	const d = temp();
	const s = new ReferenceDiscoveryService(d, registry());
	const c = s.import({ url });
	s.save(c.id, {});
	const path = join(d, "reference-discovery.json");
	const disk = JSON.parse(readFileSync(path, "utf8"));
	disk.candidates[0].styles = ["dev-demo", 7, "dev-demo"];
	disk.candidates[0].downloads = [
		{ project_dir: "/tmp/x", asset_id: "a", linked_at: "2026-11-24T00:00:00Z" },
		{ project_dir: 1 },
		"nope",
	];
	writeFileSync(path, JSON.stringify(disk));
	const boot = new ReferenceDiscoveryService(d, registry());
	expect(boot.candidate(c.id).styles).toEqual(["dev-demo"]);
	expect(boot.candidate(c.id).downloads).toHaveLength(1);
	disk.candidates[0].styles = "dev-demo";
	disk.candidates[0].downloads = {};
	writeFileSync(path, JSON.stringify(disk));
	const bad = new ReferenceDiscoveryService(d, registry());
	expect(bad.candidate(c.id).styles).toBeUndefined();
	expect(bad.candidate(c.id).downloads).toBeUndefined();
});
test("retention bounds temporary imports and interrupted runs become failed", () => {
	const d = temp();
	const s = new ReferenceDiscoveryService(d, registry());
	for (let i = 0; i < 205; i++)
		s.import({ url: `https://www.tiktok.com/@a/video/${i}` });
	expect(s.results()).toHaveLength(200);
	expect(s.searches()).toHaveLength(50);
	const path = join(d, "reference-discovery.json");
	const disk = JSON.parse(readFileSync(path, "utf8"));
	disk.searches[0].status = "running";
	writeFileSync(path, JSON.stringify(disk));
	const boot = new ReferenceDiscoveryService(d, registry());
	expect(boot.search(disk.searches[0].id).status).toBe("failed");
});
test("real HTTP/CLI import, search, cancel and attach add only one provenance note", async () => {
	const d = temp();
	const daemon = new Daemon({
		dataDir: d,
		discoveryRegistry: registry(async (request, signal) => {
			if (request.query === "fail") throw new Error("fixture blocked");
			if (request.query === "slow")
				await new Promise<void>((_, reject) =>
					signal.addEventListener(
						"abort",
						() => reject(new Error("canceled")),
						{ once: true },
					),
				);
			return [importedCandidate(url)];
		}),
	});
	await daemon.start();
	try {
		const api = async (path: string, body?: object) => {
			const response = await fetch(`http://localhost${path}`, {
				unix: daemon.socketPath,
				method: body ? "POST" : "GET",
				...(body
					? {
							body: JSON.stringify(body),
							headers: { "Content-Type": "application/json" },
						}
					: {}),
			});
			return (await response.json()) as {
				ok: boolean;
				project: { id: string };
				candidates: DiscoveryCandidate[];
				search: { id: string; status: string };
			};
		};
		const created = await api("/api/projects/open", {
			create: true,
			path: join(d, "project"),
			name: "fixture",
		});
		expect(created.ok).toBe(true);
		const p = daemon.projects.get(created.project.id);
		const before = JSON.stringify(p.doc.tracks);
		const proc = Bun.spawn(
			[
				process.execPath,
				"apps/cli/main.ts",
				"--data-dir",
				d,
				"--keep-daemon",
				"discover",
				"import",
				url,
				"--params",
				'{"user_notes":"human"}',
				"--json",
			],
			{ cwd: process.cwd(), stdout: "pipe", stderr: "pipe" },
		);
		const stdout = await new Response(proc.stdout).text();
		expect(await proc.exited).toBe(0);
		const c = JSON.parse(stdout).candidate;
		expect(c.user_notes).toBe("human");
		await api(`/api/discover/candidates/${encodeURIComponent(c.id)}/save`, {});
		const unsave = Bun.spawn(
			[
				process.execPath,
				"apps/cli/main.ts",
				"--data-dir",
				d,
				"--keep-daemon",
				"discover",
				"unsave",
				c.id,
				"--params",
				'{"user_notes":"unsaved draft"}',
				"--json",
			],
			{ cwd: process.cwd(), stdout: "pipe", stderr: "pipe" },
		);
		const unsaved = JSON.parse(await new Response(unsave.stdout).text());
		expect(await unsave.exited).toBe(0);
		expect(unsaved.candidate.saved).toBe(false);
		expect(unsaved.candidate.user_notes).toBe("unsaved draft");
		expect((await api("/api/discover/import", [])).ok).toBe(false);
		expect((await api("/api/discover/import", { candidates: {} })).ok).toBe(
			false,
		);

		await api("/api/discover/import", {
			url,
			evidence: {
				source: "external evidence without metrics",
				observed_at: "2026-11-14T00:00:00Z",
				limitations: ["views unavailable"],
			},
		});
		const attached = await api(
			`/api/discover/candidates/${encodeURIComponent(c.id)}/attach`,
			{ project_id: p.id },
		);
		expect(attached.ok).toBe(true);
		await api(`/api/discover/candidates/${encodeURIComponent(c.id)}/attach`, {
			project_id: p.id,
		});
		expect(p.doc.notes).toHaveLength(1);
		expect(p.doc.notes?.[0]?.text).toContain(
			"external evidence without metrics",
		);
		expect(p.doc.notes?.[0]?.text).toContain("2026-11-14T00:00:00.000Z");
		expect(p.doc.notes?.[0]?.text).toContain("views unavailable");
		expect(JSON.stringify(p.doc.tracks)).toBe(before);
		expect(p.doc.assets).toHaveLength(0);
		// the same actor rule as /apply: the local socket without "actor" is the AI
		expect(p.history.entries.at(-1)?.actor).toBe("ai");
		const search = await api("/api/discover/search", {
			query: "test",
			provider: "fixture",
		});
		await finish(daemon.referenceDiscovery, search.search.id);
		expect(
			(await api(`/api/discover/results?search_id=${search.search.id}`))
				.candidates,
		).toHaveLength(1);
		expect(
			(await api(`/api/discover/searches/${search.search.id}/cancel`, {}))
				.search.status,
		).toBe("completed");
		const slow = await api("/api/discover/search", {
			query: "slow",
			provider: "fixture",
		});
		expect(daemon.activity().jobs).toBe(1);
		expect(
			(await api(`/api/discover/searches/${slow.search.id}/cancel`, {})).search
				.status,
		).toBe("canceled");
		const failed = await api("/api/discover/search", {
			query: "fail",
			provider: "fixture",
		});
		await finish(daemon.referenceDiscovery, failed.search.id);
		expect(
			(await api(`/api/discover/searches/${failed.search.id}`)).search.status,
		).toBe("failed");
		const batchFile = join(d, "candidates.json");
		writeFileSync(
			batchFile,
			JSON.stringify([
				{ url: "https://www.instagram.com/reel/fixture/", title: "reel" },
				{ url: "https://www.tiktok.com/@fixture/video/123" },
			]),
		);
		const batchProc = Bun.spawn(
			[
				process.execPath,
				"apps/cli/main.ts",
				"--data-dir",
				d,
				"--keep-daemon",
				"discover",
				"import",
				"--file",
				batchFile,
				"--json",
			],
			{ cwd: process.cwd(), stdout: "pipe", stderr: "pipe" },
		);
		const batchOutput = await new Response(batchProc.stdout).text();
		expect(await batchProc.exited).toBe(0);
		expect(JSON.parse(batchOutput).candidates).toHaveLength(2);
		expect(
			(await api("/api/discover/import", { url: "https://localhost/" })).ok,
		).toBe(false);
	} finally {
		await daemon.stop();
	}
});

test("external enrichment preserves notes, invalid outlier is rejected, partial warnings persist", async () => {
	const dir = temp();
	const service = new ReferenceDiscoveryService(
		dir,
		registry(async () => ({
			candidates: [importedCandidate(url)],
			warnings: ["Access stopped after first channel"],
		})),
	);
	const c = service.import({ url, user_notes: "keep" });
	expect(
		service.import({ url, title: "real title", creator: "real creator" }).title,
	).toBe("real title");
	const observed = "2026-11-15T00:00:00Z";
	expect(() =>
		service.import({
			url,
			metrics: {
				views: 10,
				outlier: 999,
				outlier_definition: "views / median",
				observed_at: observed,
				baseline: { sample_size: 3, median_views: 10, observed_at: observed },
			},
			evidence: { source: "external", observed_at: observed },
		}),
	).toThrow();
	const enriched = service.import({
		url,
		metrics: { views: 10, observed_at: observed },
		evidence: { source: "external", observed_at: observed },
	});
	expect(enriched.title).toBe("real title");
	expect(enriched.creator).toBe("real creator");
	expect(enriched.user_notes).toBe("keep");
	service.save(c.id, {});
	const search = service.start({ query: "partial" });
	expect((await finish(service, search.id)).warnings).toEqual([
		"Access stopped after first channel",
	]);
	expect(
		new ReferenceDiscoveryService(dir, registry()).search(search.id).warnings,
	).toEqual(["Access stopped after first channel"]);
});

test("unsave frees full saved capacity, preserves drafts and starts temporary retention", () => {
	const dir = temp();
	const observed = new Date(Date.now() - 10 * 86400000).toISOString();
	const rows = Array.from({ length: 1000 }, (_, i) => ({
		...importedCandidate(
			`https://www.tiktok.com/@fixture/video/${i}`,
			observed,
		),
		saved: true,
		user_notes: "original",
		interpretation: "hypothesis",
	}));
	writeFileSync(
		join(dir, "reference-discovery.json"),
		JSON.stringify({ version: 1, candidates: rows, searches: [] }),
	);
	const service = new ReferenceDiscoveryService(dir, registry());
	const extra = service.import({ url });
	expect(() => service.save(extra.id, {})).toThrow();
	const released = service.unsave("tiktok:0", { user_notes: "draft" });
	expect(released.saved).toBe(false);
	expect(released.user_notes).toBe("draft");
	expect(released.interpretation).toBe("hypothesis");
	expect(Date.parse(released.updated_at)).toBeGreaterThan(Date.now() - 1000);
	expect(service.results().some((c) => c.id === released.id)).toBe(true);
	expect(service.saved()).toHaveLength(999);
	expect(service.save(extra.id, {}).saved).toBe(true);
	const reboot = new ReferenceDiscoveryService(dir, registry());
	expect(reboot.candidate(released.id).user_notes).toBe("draft");
	const disk = JSON.parse(
		readFileSync(join(dir, "reference-discovery.json"), "utf8"),
	);
	disk.candidates.find(
		(c: DiscoveryCandidate) => c.id === released.id,
	).updated_at = observed;
	writeFileSync(join(dir, "reference-discovery.json"), JSON.stringify(disk));
	expect(() =>
		new ReferenceDiscoveryService(dir, registry()).candidate(released.id),
	).toThrow();
});

test("evidence-only imports and reimports preserve source/time/limitations with unknown metrics", () => {
	const service = new ReferenceDiscoveryService(temp(), registry());
	const c = service.import({
		url,
		evidence: {
			source: "own research",
			observed_at: "2026-11-14T00:00:00Z",
			limitations: ["views unavailable"],
		},
	});
	expect(c.metrics.views).toBeNull();
	expect(c.evidence.source).toBe("own research");
	expect(c.evidence.observed_at).toBe("2026-11-14T00:00:00.000Z");
	expect(c.evidence.limitations).toContain("views unavailable");
	service.save(c.id, { user_notes: "keep" });
	const updated = service.import({
		url,
		evidence: {
			source: "second observation",
			observed_at: "2026-11-15T00:00:00Z",
			limitations: ["still unavailable"],
		},
	});
	expect(updated.evidence.source).toBe("second observation");
	expect(updated.evidence.limitations).toContain("still unavailable");
	expect(updated.metrics.views).toBeNull();
	expect(updated.user_notes).toBe("keep");
	expect(() =>
		service.import({ url, evidence: { source: "missing time" } }),
	).toThrow();
	expect(() =>
		service.import({
			url,
			metrics: { views: 10, observed_at: "2026-11-15T00:00:00Z" },
		}),
	).toThrow();
});

/** A provider that marks what it returns as API data, like the YouTube Data API provider. */
function apiRow(views: number, at = new Date().toISOString()) {
	const c = importedCandidate(url, at);
	c.title = "API title";
	c.creator = "API channel";
	c.thumbnail_url = "https://i.ytimg.com/vi/abcdefghijk/hqdefault.jpg";
	c.metrics = { ...c.metrics, views, observed_at: at };
	c.evidence = {
		source: "api-fixture:videos.list",
		observed_at: at,
		short_form: "unknown",
		limitations: ["api fixture"],
	};
	c.api_data = {
		provider: "api-fixture",
		fetched_at: at,
		fields: [
			"title",
			"creator",
			"duration_s",
			"published_at",
			"thumbnail_url",
			"metrics",
		],
	};
	return c;
}
function apiRegistry(options: Partial<DiscoveryProvider> = {}) {
	return new DiscoveryRegistry().register({
		id: "api-fixture",
		name: "API fixture",
		platforms: ["youtube"],
		available: () => true,
		limitation: "fixture",
		search: async () => [apiRow(5)],
		...options,
	});
}

// 7c2ac2398 (#1211): native YouTube searches hydrate unique video ids in one batch using the configured key.
test("empty and duplicate discovery results cost only the native calls needed for their unique videos", async () => {
	for (const count of [0, 1, 3, 7]) {
		const ids = Array.from({ length: count }, (_, i) =>
			String(i).padStart(11, "a"),
		);
		const paths: string[] = [];
		const keys: (string | null)[] = [];
		const batches: string[][] = [];
		const native = new YoutubeDataApiProvider({
			baseUrl: "http://localhost/youtube/v3",
			env: { FISHCUT_API_FAKE_ONLY: "1" } as NodeJS.ProcessEnv,
			keys: () => "local-fixture",
			fetch: (async (input: unknown) => {
				const endpoint = new URL(String(input));
				paths.push(endpoint.pathname);
				keys.push(endpoint.searchParams.get("key"));
				if (endpoint.pathname.endsWith("/search"))
					return Response.json({
						items: [...ids, ...ids].map((id) => ({
							id: { kind: "youtube#video", videoId: id },
							snippet: { title: id },
						})),
					});
				batches.push((endpoint.searchParams.get("id") ?? "").split(","));
				return Response.json({
					items: ids.toReversed().map((id) => ({
						id,
						snippet: { title: id },
						statistics: { viewCount: "17" },
						contentDetails: { duration: "PT30S" },
					})),
				});
			}) as typeof fetch,
		});
		const service = new ReferenceDiscoveryService(
			temp(),
			new DiscoveryRegistry().register(native),
		);
		try {
			const job = service.start({ query: "fixture", limit: 20 });
			expect((await finish(service, job.id)).status).toBe("completed");
			expect(keys).toEqual(Array(paths.length).fill("local-fixture"));
			expect(batches).toEqual(count ? [ids] : []);
			expect(paths).toEqual(
				count
					? ["/youtube/v3/search", "/youtube/v3/videos"]
					: ["/youtube/v3/search"],
			);
			for (const id of ids)
				expect(service.candidate(`youtube:${id}`).metrics.views).toBe(17);
		} finally {
			service.stop();
		}
	}
});
// 45ae7837a (#1650): rediscovery by another provider must preserve the original API ownership and expiry clock.
test("other providers rediscovering a video preserve its original API fields and retention timestamp", async () => {
	for (const daysOld of [0, 3, 10, 29]) {
		const stamp = new Date(Date.now() - daysOld * 86_400_000).toISOString();
		const providers = apiRegistry({
			search: async () => {
				const row = apiRow(50, stamp);
				const discovered = new Date().toISOString();
				return [{ ...row, created_at: discovered, updated_at: discovered }];
			},
		});
		for (const id of ["feed-a", "feed-b"]) {
			providers.register({
				id,
				name: id,
				platforms: ["youtube"],
				available: () => true,
				limitation: "fixture",
				search: async () => [importedCandidate(url)],
			});
		}
		const s = new ReferenceDiscoveryService(temp(), providers);
		try {
			const fill = s.start({ query: "fixture", provider: "api-fixture" });
			expect((await finish(s, fill.id)).status).toBe("completed");
			const before = s.candidate("youtube:abcdefghijk");
			const marker = structuredClone(before.api_data);
			expect(marker?.fetched_at).toBe(stamp);
			for (const provider of ["feed-a", "feed-b"]) {
				const read = s.start({ query: "fixture", provider });
				expect((await finish(s, read.id)).status).toBe("completed");
				const after = s.candidate("youtube:abcdefghijk");
				expect(after.api_data).toEqual(marker);
				expect(after.metrics.views).toBe(50);
			}
		} finally {
			s.stop();
		}
	}
});
// 247f6a2e5, 7c2ac2398 (#1211): API and external evidence stay coherent through interleaved observations of the same candidate.
test("the last native observation and last imported observation each retain their own metrics and title", async () => {
	for (const importedFirst of [true, false]) {
		const service = new ReferenceDiscoveryService(temp(), apiRegistry());
		const at = new Date().toISOString();
		const observe = (n: number) =>
			service.import({
				url,
				title: `import-${n}`,
				metrics: { views: n, observed_at: at },
				evidence: { source: `source-${n}`, observed_at: at },
			});
		if (importedFirst) observe(0);
		const run = service.start({ query: "fixture" });
		expect((await finish(service, run.id)).status).toBe("completed");
		for (const n of [1, 7, 50, 500]) {
			const candidate = observe(n);
			expect(candidate.title).toBe("API title");
			expect(candidate.metrics.views).toBe(5);
			expect(candidate.external?.metrics.views).toBe(n);
			expect(candidate.external?.evidence.source).toBe(`source-${n}`);
			expect(candidate.external?.details?.title).toBe(`import-${n}`);
		}
	}
});
test("#merge: a native search keeps an agent's observation apart (external), never mixed into the API numbers", async () => {
	const dir = temp();
	const s = new ReferenceDiscoveryService(dir, apiRegistry());
	const at = "2026-11-14T00:00:00.000Z";
	s.import({
		url,
		metrics: {
			views: 1200,
			outlier: 12,
			outlier_definition: "views / channel median",
			observed_at: at,
			baseline: { sample_size: 30, median_views: 100, observed_at: at },
		},
		evidence: { source: "agent", observed_at: at, limitations: ["agent"] },
		creator: "Agent channel name",
		user_notes: "keep",
	});
	s.save(`youtube:abcdefghijk`, {});
	const run = s.start({ query: "test" });
	expect((await finish(s, run.id)).status).toBe("completed");
	const c = s.candidate("youtube:abcdefghijk");
	// the API numbers are the candidate's metrics; the agent's observation is whole in `external`
	expect(c.metrics.views).toBe(5);
	expect(c.metrics.outlier).toBeNull();
	expect(c.evidence.source).toBe("api-fixture:videos.list");
	expect(c.external?.metrics.views).toBe(1200);
	expect(c.external?.metrics.outlier).toBe(12);
	expect(c.external?.metrics.baseline?.median_views).toBe(100);
	expect(c.external?.evidence.source).toBe("agent");
	expect(c.external?.evidence.limitations).toContain("agent");
	expect(c.user_notes).toBe("keep");
	expect(c.saved).toBe(true);
	// the search result shows the API fields; the agent's channel name is kept apart with its observation
	expect(c.creator).toBe("API channel");
	expect(c.title).toBe("API title");
	expect(c.external?.details?.creator).toBe("Agent channel name");
	expect(c.external?.details?.title).toBeUndefined();
	expect(c.api_data?.fields).toContain("creator");
	expect(c.api_data?.fields).toContain("metrics");
	// an agent observation imported later also goes beside the API numbers
	const later = s.import({
		url,
		metrics: { views: 1300, observed_at: at },
		evidence: { source: "agent second look", observed_at: at },
	});
	expect(later.metrics.views).toBe(5);
	expect(later.external?.metrics.views).toBe(1300);
	expect(later.api_data?.fields).toContain("metrics");
	// a title an agent gives for an API-filled field is kept apart too, not shown in place of the API title
	const titled = s.import({ url, title: "Agent title" });
	expect(titled.title).toBe("API title");
	expect(titled.external?.details?.title).toBe("Agent title");
	expect(titled.external?.metrics.views).toBe(1300);
	// a candidate the provider itself observed takes the newer observation
	let views = 10;
	const own = new ReferenceDiscoveryService(
		temp(),
		apiRegistry({
			minIntervalMs: 0,
			search: async () => [apiRow(++views)],
		}),
	);
	expect((await finish(own, own.start({ query: "a" }).id)).status).toBe(
		"completed",
	);
	expect(own.candidate(c.id).metrics.views).toBe(11);
	expect((await finish(own, own.start({ query: "b" }).id)).status).toBe(
		"completed",
	);
	expect(own.candidate(c.id).metrics.views).toBe(12);
});

test("a corrupt or unknown-version store is moved aside and the daemon still starts", async () => {
	for (const content of ["{not json", JSON.stringify({ version: 2 })]) {
		const dir = temp();
		const file = join(dir, "reference-discovery.json");
		writeFileSync(file, content);
		const s = new ReferenceDiscoveryService(dir, registry());
		expect(s.storeError?.moved_to).toContain(
			"reference-discovery.json.corrupt-",
		);
		expect(readFileSync(s.storeError?.moved_to ?? "", "utf8")).toBe(content);
		expect(existsSync(file)).toBe(false);
		expect(s.saved()).toHaveLength(0);
		s.import({ url });
		expect(existsSync(file)).toBe(true);
		s.stop();
	}
	const dir = temp();
	writeFileSync(join(dir, "reference-discovery.json"), "[]");
	const daemon = new Daemon({ dataDir: dir, discoveryRegistry: registry() });
	await daemon.start();
	try {
		const r = await fetch("http://localhost/api/discover/providers", {
			unix: daemon.socketPath,
		});
		const body = (await r.json()) as {
			ok: boolean;
			store_error: { moved_to: string } | null;
		};
		expect(body.ok).toBe(true);
		expect(body.store_error?.moved_to).toContain(".corrupt-");
		expect(
			readdirSync(dir).some((f) =>
				f.startsWith("reference-discovery.json.corrupt-"),
			),
		).toBe(true);
	} finally {
		await daemon.stop();
	}
});

test("quota refusal cools the provider down daemon-wide (and across a restart); searches keep a minimum gap", async () => {
	const dir = temp();
	const until = Date.now() + 3_600_000;
	let calls = 0;
	const reg = () =>
		apiRegistry({
			minIntervalMs: 0,
			search: async () => {
				calls++;
				throw new DiscoveryProviderError("quota_exceeded", "quota", until);
			},
		});
	const s = new ReferenceDiscoveryService(dir, reg());
	expect((await finish(s, s.start({ query: "q" }).id)).status).toBe("failed");
	const refused = (() => {
		try {
			s.start({ query: "again" });
		} catch (e) {
			return e as {
				status: number;
				body: { code: string; details: { retry_at: string } };
			};
		}
	})();
	expect(refused?.status).toBe(429);
	expect(refused?.body.code).toBe("discovery_quota");
	expect(Date.parse(refused?.body.details.retry_at ?? "")).toBe(until);
	expect(s.providers()[0]?.state).toBe("cooldown");
	expect(calls).toBe(1);
	s.stop();
	const reboot = new ReferenceDiscoveryService(dir, reg());
	expect(reboot.providers()[0]?.state).toBe("cooldown");
	expect(() => reboot.start({ query: "again" })).toThrow(/try again in/);
	reboot.stop();
	const gap = new ReferenceDiscoveryService(
		temp(),
		apiRegistry({ minIntervalMs: 60_000 }),
	);
	await finish(gap, gap.start({ query: "one" }).id);
	expect(() => gap.start({ query: "two" })).toThrow(/Wait/);
	gap.stop();
});

test("without the key the search is refused with the key name and import still works", () => {
	const s = new ReferenceDiscoveryService(
		temp(),
		apiRegistry({ available: () => false, keyName: "YOUTUBE_DATA_API_KEY" }),
	);
	expect(s.providers()[0]).toMatchObject({
		state: "key_missing",
		key_name: "YOUTUBE_DATA_API_KEY",
		available: false,
	});
	expect(() => s.start({ query: "q" })).toThrow(/YOUTUBE_DATA_API_KEY/);
	expect(s.import({ url }).id).toBe("youtube:abcdefghijk");
	s.stop();
});

test("API data older than 30 days is deleted; saved rows are refreshed on view before that; attach notes hold no API data", async () => {
	const dir = temp();
	const old = new Date(Date.now() - 31 * 86400000).toISOString();
	const aging = new Date(Date.now() - 21 * 86400000).toISOString();
	const stale = { ...apiRow(99, old), saved: true, user_notes: "mine" };
	const due = {
		...apiRow(50, aging),
		id: "youtube:bcdefghijkl",
		source_id: "bcdefghijkl",
		url: "https://www.youtube.com/watch?v=bcdefghijkl",
		saved: true,
	};
	const gone = {
		...apiRow(7, aging),
		user_notes: "my note on the vanished video",
		id: "youtube:cdefghijklm",
		source_id: "cdefghijklm",
		url: "https://www.youtube.com/watch?v=cdefghijklm",
		saved: true,
	};
	const file = join(dir, "reference-discovery.json");
	writeFileSync(
		file,
		JSON.stringify({
			version: 1,
			candidates: [stale, due, gone],
			searches: [],
		}),
	);
	let refreshed: readonly string[] = [];
	const s = new ReferenceDiscoveryService(
		dir,
		apiRegistry({
			refresh: async (ids) => {
				refreshed = ids;
				const row = apiRow(51);
				return [
					{
						...row,
						id: "youtube:bcdefghijkl",
						source_id: "bcdefghijkl",
						url: "https://www.youtube.com/watch?v=bcdefghijkl",
					},
				];
			},
		}),
	);
	const cleared = s.candidate(stale.id);
	expect(cleared.title).toBe(cleared.url);
	expect(cleared.creator).toBeNull();
	expect(cleared.thumbnail_url).toBeNull();
	expect(cleared.metrics.views).toBeNull();
	expect(cleared.api_data).toBeUndefined();
	expect(cleared.user_notes).toBe("mine");
	expect(cleared.evidence.limitations.join(" ")).toContain("30일");
	s.saved();
	for (let i = 0; i < 100 && !refreshed.length; i++) await Bun.sleep(5);
	await Bun.sleep(20);
	expect([...refreshed].sort()).toEqual(["bcdefghijkl", "cdefghijklm"]);
	expect(s.candidate(due.id).metrics.views).toBe(51);
	expect(
		Date.now() - Date.parse(s.candidate(due.id).api_data?.fetched_at ?? ""),
	).toBeLessThan(60_000);
	// a saved video the API no longer returns loses its link and id; the person's note stays
	expect(() => s.candidate(gone.id)).toThrow();
	const left = s
		.saved()
		.find((c) => c.user_notes === "my note on the vanished video");
	expect(left?.url).toBe("");
	expect(left?.id).toStartWith("youtube:removed-");
	expect(left?.metrics.views).toBeNull();
	expect(left?.api_data).toBeUndefined();
	expect(JSON.stringify(left)).not.toContain("cdefghijklm");
	expect(readFileSync(file, "utf8")).not.toContain("cdefghijklm");
	// the stale one only lost its API fields: the link of a video that may still exist stays
	expect(s.candidate(stale.id).url).toBe(stale.url);
	const disk = JSON.parse(readFileSync(file, "utf8")) as {
		candidates: DiscoveryCandidate[];
	};
	expect(disk.candidates.find((c) => c.id === stale.id)?.creator).toBeNull();
	s.stop();

	const daemon = new Daemon({
		dataDir: temp(),
		discoveryRegistry: apiRegistry(),
	});
	await daemon.start();
	try {
		const call = async (path: string, body: object) =>
			(await (
				await fetch(`http://localhost${path}`, {
					unix: daemon.socketPath,
					method: "POST",
					body: JSON.stringify(body),
					headers: { "Content-Type": "application/json" },
				})
			).json()) as { project: { id: string } };
		const created = await call("/api/projects/open", {
			create: true,
			path: join(temp(), "project"),
			name: "fixture",
		});
		const search = daemon.referenceDiscovery.start({ query: "api" });
		await finish(daemon.referenceDiscovery, search.id);
		await call(
			`/api/discover/candidates/${encodeURIComponent("youtube:abcdefghijk")}/attach`,
			{
				project_id: created.project.id,
				actor: "human",
			},
		);
		const p = daemon.projects.get(created.project.id);
		const note = p.doc.notes?.[0]?.text ?? "";
		expect(note).toContain(url);
		expect(note).not.toContain("API title");
		expect(note).not.toContain("조회수");
		expect(p.history.entries.at(-1)?.actor).toBe("human");
	} finally {
		await daemon.stop();
	}
});

test("after the 30-day clear a new search brings the API numbers back; a corrupt copy older than 30 days is deleted", async () => {
	const dir = temp();
	const file = join(dir, "reference-discovery.json");
	const s = new ReferenceDiscoveryService(
		dir,
		apiRegistry({ minIntervalMs: 0 }),
	);
	await finish(s, s.start({ query: "a" }).id);
	expect(s.candidate("youtube:abcdefghijk").metrics.views).toBe(5);
	s.stop();
	const disk = JSON.parse(readFileSync(file, "utf8"));
	disk.candidates[0].api_data.fetched_at = new Date(
		Date.now() - 31 * 86400000,
	).toISOString();
	disk.candidates[0].updated_at = new Date().toISOString();
	writeFileSync(file, JSON.stringify(disk));
	const old = `${file}.corrupt-${new Date(Date.now() - 31 * 86400000).toISOString().replace(/[:.]/g, "-")}`;
	const young = `${file}.corrupt-${new Date().toISOString().replace(/[:.]/g, "-")}`;
	writeFileSync(old, "{old");
	writeFileSync(young, "{young");
	const reboot = new ReferenceDiscoveryService(
		dir,
		apiRegistry({ minIntervalMs: 0 }),
	);
	const cleared = reboot.candidate("youtube:abcdefghijk");
	expect(cleared.metrics.views).toBeNull();
	expect(cleared.evidence.source).toBe("api-fixture:cleared");
	await finish(reboot, reboot.start({ query: "b" }).id);
	const back = reboot.candidate("youtube:abcdefghijk");
	expect(back.metrics.views).toBe(5);
	expect(back.api_data?.fields).toContain("metrics");
	expect(back.external).toBeUndefined();
	expect(existsSync(old)).toBe(false);
	expect(existsSync(young)).toBe(true);
	reboot.stop();
});

test("after the 30-day clear the external observation is the only one; a new import replaces it (no second 외부 관측)", async () => {
	const dir = temp();
	const file = join(dir, "reference-discovery.json");
	const at = "2026-11-14T00:00:00.000Z";
	const s = new ReferenceDiscoveryService(
		dir,
		apiRegistry({ minIntervalMs: 0 }),
	);
	s.import({
		url,
		creator: "Agent channel",
		metrics: { views: 1200, observed_at: at },
		evidence: { source: "agent", observed_at: at },
	});
	await finish(s, s.start({ query: "a" }).id);
	expect(s.candidate("youtube:abcdefghijk").external?.metrics.views).toBe(1200);
	s.stop();
	const disk = JSON.parse(readFileSync(file, "utf8"));
	disk.candidates[0].api_data.fetched_at = new Date(
		Date.now() - 31 * 86400000,
	).toISOString();
	writeFileSync(file, JSON.stringify(disk));
	const reboot = new ReferenceDiscoveryService(dir, apiRegistry());
	const cleared = reboot.candidate("youtube:abcdefghijk");
	expect(cleared.external).toBeUndefined();
	expect(cleared.metrics.views).toBe(1200);
	expect(cleared.evidence.source).toBe("agent");
	expect(cleared.creator).toBe("Agent channel");
	expect(cleared.title).toBe(cleared.url);
	const next = reboot.import({
		url,
		metrics: { views: 1500, observed_at: "2026-11-15T00:00:00Z" },
		evidence: { source: "agent", observed_at: "2026-11-15T00:00:00Z" },
	});
	expect(next.metrics.views).toBe(1500);
	expect(next.external).toBeUndefined();
	reboot.stop();
});
