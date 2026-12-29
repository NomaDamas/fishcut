// The 지표 page's routes (GET /api/publishing/metrics, .../metrics/channels/:id; #1216) on a publisher with saved state and an
// in-memory token vault: what a disconnected channel leaves out (#336), public-only totals (#901), the one-channel answer and
// its 404. No service is called.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CommandRunner, createDefaultCommands } from "@fishcut/core/commands";
import { createDefaultKinds } from "@fishcut/core/kinds";
import {
	MemoryVault,
	type MetricSnapshot,
	Publisher,
	type PublishingMetricsRead,
	type PublishRecord,
	readMetricsCopy,
	savedFromCopy,
	tokenAccount,
} from "@fishcut/core/publishing";
import { channelMetricVideos } from "@fishcut/core/publishing/metrics-read";
import { createEdition } from "../src/edition.ts";
import type { ApiError } from "../src/errors.ts";
import type { Project } from "../src/project.ts";
import { ProjectRegistry } from "../src/projects.ts";
import {
	publishingRoute,
	publishingView,
} from "../src/publishing/publishing.ts";

const dirs: string[] = [];
afterAll(() => {
	for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

// recent: the 30-day rule deletes YouTube data older than that when the routes read (#1233)
const AT = new Date(Date.now() - 2 * 86_400_000).toISOString();
const FETCHED = new Date(Date.now() - 86_400_000).toISOString();
const record = (
	id: string,
	channelId: string,
	extra: Partial<PublishRecord> = {},
): PublishRecord => ({
	id,
	project: "/p",
	channelId,
	platform: "youtube",
	filename: "x.mp4",
	sha256: id,
	bytes: 1,
	title: `video ${id}`,
	privacy: "public",
	postId: `post-${id}`,
	status: "complete",
	approval: "a",
	createdAt: AT,
	...extra,
});
const snap = (
	recordId: string,
	values: MetricSnapshot["values"],
): MetricSnapshot => ({
	recordId,
	platform: "youtube",
	fetchedAt: FETCHED,
	values,
	gaps: [],
});

function publisher(): Publisher {
	const dir = mkdtempSync(join(tmpdir(), "fishcut-metrics-routes-"));
	dirs.push(dir);
	const vault = new MemoryVault();
	const p = new Publisher({ dir: join(dir, "publishing"), vault });
	for (const [id, platform] of [
		["yt", "youtube"],
		["yt-off", "youtube"],
		["ig", "instagram"],
	] as const)
		p.store.saveChannel({ id, platform, name: id, createdAt: AT });
	// only "yt" keeps a token: "yt-off" lost it, "ig" is not YouTube
	vault.set(
		tokenAccount("yt"),
		JSON.stringify({ platform: "youtube", channelId: "yt", refreshToken: "x" }),
	);
	for (const r of [
		record("pub", "yt"),
		record("priv", "yt", { privacy: "private" }),
		record("off", "yt-off"),
		record("gram", "ig", { platform: "instagram" }),
		record("gone", "removed-channel"),
	])
		p.store.saveRecord(r);
	p.store.saveSnapshot(snap("pub", { views: 60, retentionPercent: 60 }));
	p.store.saveSnapshot(snap("priv", { views: 50, retentionPercent: 50 }));
	p.store.saveSnapshot(snap("off", { views: 7 }));
	p.store.saveSnapshot(snap("gone", { views: 9 }));
	p.store.saveChannelAnalysis({
		version: 1,
		importedAt: AT,
		channels: ["yt", "yt-off", "removed-channel"].map((channelId) => ({
			channelId,
			videos: [],
			stats: [{ fetchedAt: AT, followers: 1 }],
			errors: [],
		})),
		unmapped: [],
	});
	return p;
}

const get = async (p: Publisher, path: string, local = false) =>
	(await publishingRoute(
		"GET",
		path.split("/").filter(Boolean),
		async () => ({}),
		p,
		local,
	)) as unknown as PublishingMetricsRead;

describe("GET /api/publishing/metrics?curves=newest (#2865)", () => {
	const curve = (fetchedAt: string, ratio: number) => ({
		fetchedAt,
		points: [{ elapsed: 1, ratio }],
	});
	const stored = () => {
		const p = publisher();
		p.store.saveChannelAnalysis({
			version: 1,
			channels: [
				{
					channelId: "yt",
					videos: [
						{
							id: "youtube:short",
							platform: "youtube",
							videoId: "short",
							channelId: "yt",
							title: "short",
							publishedAt: AT,
							seenAt: AT,
							observations: [],
							retention: [curve(AT, 0.4), curve(FETCHED, 0.5)],
						},
					],
					stats: [],
					errors: [],
				},
			],
			unmapped: [],
		});
		return p;
	};
	const read = async (path: string, query = "") =>
		(await publishingRoute(
			"GET",
			path.split("/").filter(Boolean),
			async () => ({}),
			stored(),
			false,
			new URLSearchParams(query),
		)) as unknown as PublishingMetricsRead;
	const curves = (answer: PublishingMetricsRead) =>
		answer.channel_analysis?.channels[0]?.videos[0]?.retention;
	const paths = [
		"/api/publishing/metrics",
		"/api/publishing/metrics/channels/yt",
	];

	test("every stored curve by default, the newest alone when asked", async () => {
		for (const path of paths) {
			expect(curves(await read(path))).toEqual([
				curve(AT, 0.4),
				curve(FETCHED, 0.5),
			]);
			expect(curves(await read(path, "curves=newest"))).toEqual([
				curve(FETCHED, 0.5),
			]);
		}
	});

	test("another value is refused", async () => {
		for (const query of ["curves=all", "curves="])
			for (const path of paths) {
				const error = await read(path, query).then(
					() => undefined,
					(e) => e as ApiError,
				);
				expect([error?.status, error?.body.code]).toEqual([400, "bad_params"]);
			}
	});
});

describe("GET /api/publishing/metrics", () => {
	// #2792: the screen and the CLI read the mark off this answer, so what a sync stored has to be in it
	test("carries the posts gone from a channel, and they read as `removed`", async () => {
		const p = publisher();
		p.store.updateChannelAnalysis("yt", (current) => ({
			...(current as NonNullable<typeof current>),
			missingPosts: ["post-pub"],
		}));
		const model = await get(p, "/api/publishing/metrics");
		const [channel] = model.channels;
		if (!channel) throw new Error("no channel");
		const posts = channelMetricVideos(
			channel,
			model.channel_analysis?.channels[0],
		);
		expect(posts.map((post) => [post.videoId, post.removed]).sort()).toEqual([
			["post-priv", undefined],
			["post-pub", true],
		]);
	});

	test("answers on the port: channels, records and analysis without a disconnected channel's numbers", async () => {
		const model = await get(publisher(), "/api/publishing/metrics");
		expect(model.schema).toBe("fishcut-publishing-metrics/1");
		expect(model.channels.map((c) => [c.id, c.connected, c.withheld])).toEqual([
			["yt", true, false],
			["yt-off", false, true],
			["ig", false, false],
		]);
		expect(model.records.map((r) => r.recordId).sort()).toEqual([
			"gram",
			"priv",
			"pub",
		]);
		expect(model.channel_analysis?.channels.map((c) => c.channelId)).toEqual([
			"yt",
		]);
		// public posts only, counts only
		const yt = model.channels[0];
		expect(yt?.summary).toEqual({
			views: 60,
			postedVideos: 1,
			notPublic: 1,
			observedAt: FETCHED,
		});
		expect(yt?.records.map((r) => [r.recordId, r.title])).toEqual([
			["priv", "video priv"],
			["pub", "video pub"],
		]);
		expect(JSON.stringify(model)).not.toContain("refreshToken");
	});

	test("one channel, and 404 for one that is not there (a removed channel too)", async () => {
		const p = publisher();
		const one = await get(p, "/api/publishing/metrics/channels/yt");
		expect(one.channels.map((c) => c.id)).toEqual(["yt"]);
		expect(one.records.map((r) => r.recordId)).toEqual(["priv", "pub"]);
		expect(one.channel_analysis?.channels.map((c) => c.channelId)).toEqual([
			"yt",
		]);
		const off = await get(p, "/api/publishing/metrics/channels/yt-off");
		expect(off.channels[0]?.withheld).toBe(true);
		expect(off.channels[0]?.name).toBe("YouTube");
		expect(off.records).toEqual([]);
		expect(off.channel_analysis?.channels).toEqual([]);
		for (const id of ["removed-channel", "nope"]) {
			const err = await get(p, `/api/publishing/metrics/channels/${id}`).catch(
				(e: ApiError) => e,
			);
			expect((err as ApiError).status).toBe(404);
			expect((err as ApiError).body.code).toBe("no_channel");
		}
	});

	test("a record names its project by a key, and by its id while that project is open, never by its folder", async () => {
		const p = publisher();
		p.store.saveRecord(
			record("elsewhere", "yt", { project: "/videos/second" }),
		);
		p.store.saveRecord(record("loose", "yt", { project: "" }));
		const read = async (path: string) =>
			(await publishingRoute(
				"GET",
				path.split("/").filter(Boolean),
				async () => ({}),
				p,
				false,
				new URLSearchParams(),
				() => [{ dir: "/videos/second", id: "doc-second" }],
			)) as unknown as PublishingMetricsRead;
		for (const path of [
			"/api/publishing/metrics",
			"/api/publishing/metrics/channels/yt",
		]) {
			const answer = await read(path);
			const project = (id: string) =>
				answer.records.find((r) => r.recordId === id)?.project;
			expect(project("pub")).toEqual({
				key: expect.stringMatching(/^[0-9a-f]{16}$/),
			});
			// one folder, one key
			expect(project("priv")).toEqual(project("pub"));
			expect(project("elsewhere")).toEqual({
				key: expect.stringMatching(/^[0-9a-f]{16}$/),
				id: "doc-second",
			});
			expect(project("elsewhere")?.key).not.toBe(project("pub")?.key);
			expect(project("loose")).toBeUndefined();
			const text = JSON.stringify(answer);
			expect(text).not.toContain("/videos/second");
			expect(text).not.toContain('"/p"');
		}
	});

	test("a record says its project is gone when the folder holds no Fishcut document, to this computer only (#2793)", async () => {
		const p = publisher();
		const root = mkdtempSync(join(tmpdir(), "fishcut-metrics-missing-"));
		dirs.push(root);
		const here = join(root, "here");
		const bare = join(root, "bare");
		const gone = join(root, "gone");
		mkdirSync(here);
		writeFileSync(join(here, "document.json"), "{}");
		mkdirSync(bare);
		for (const [id, project] of [
			["kept", here],
			["bare", bare],
			["away", gone],
		] as const)
			p.store.saveRecord(record(id, "yt", { project }));
		// a project that is still open can have lost its folder
		const read = async (path: string, thisComputer: boolean) =>
			(await publishingRoute(
				"GET",
				path.split("/").filter(Boolean),
				async () => ({}),
				p,
				false,
				new URLSearchParams(),
				() => [{ dir: gone, id: "doc-gone" }],
				thisComputer,
			)) as unknown as PublishingMetricsRead;
		const key = expect.stringMatching(/^[0-9a-f]{16}$/);
		for (const path of [
			"/api/publishing/metrics",
			"/api/publishing/metrics/channels/yt",
		]) {
			const answer = await read(path, true);
			const project = (id: string) =>
				answer.records.find((r) => r.recordId === id)?.project;
			expect(project("kept")).toEqual({ key });
			expect(project("bare")).toEqual({ key, missing: true });
			expect(project("away")).toEqual({ key, id: "doc-gone", missing: true });
			expect(JSON.stringify(answer)).not.toContain(root);
			// another device of the tailnet reads the numbers and is told nothing of this computer's folders
			const far = await read(path, false);
			expect(far.records.map((r) => r.recordId)).toContain("away");
			expect(JSON.stringify(far)).not.toContain('"missing"');
		}
		// a copy of the answer, restored: nothing about a folder is stored
		const copy = JSON.stringify(await read("/api/publishing/metrics", true));
		const saved = savedFromCopy(readMetricsCopy(copy, "yt"), "yt");
		expect(saved.records.map((r) => r.record.id)).toContain("away");
		expect(saved.records.map((r) => r.record.project)).toEqual(
			saved.records.map(() => ""),
		);
		expect(JSON.stringify(saved)).not.toContain('"missing"');
	});

	test("the records of a video and its editions name one key, also when the first folder is gone (#2686)", async () => {
		const p = publisher();
		const root = mkdtempSync(join(tmpdir(), "fishcut-metrics-editions-"));
		dirs.push(root);
		const registry = new ProjectRegistry(
			new CommandRunner(createDefaultKinds(), createDefaultCommands()),
		);
		try {
			const open = (name: string): Project =>
				registry.open(join(root, name), { create: true, name }).project;
			const first = open("first");
			const edit = first.apply({
				actor: "system",
				label: "setup",
				commands: [
					{
						type: "text.insert_combo",
						params: { combo_id: "combo.headline", at_us: 0 },
					},
				],
			});
			expect(edit.ok).toBe(true);
			const edition = async (of: Project) =>
				(
					await createEdition(registry, of, {
						publishing: p.store,
						runningJob: () => undefined,
						projectsRoot: join(root, "editions"),
					})
				).project;
			const second = await edition(first);
			const third = await edition(second);
			// an upload records the folder of the project it sends (`project.dir`)
			for (const [id, project] of [
				["first", first],
				["second", second],
				["third", third],
				["other", open("other")],
			] as const)
				p.store.saveRecord(record(id, "yt", { project: project.dir }));
			registry.close(first.id);
			rmSync(first.dir, { recursive: true });

			const answer = (await publishingRoute(
				"GET",
				["api", "publishing", "metrics"],
				async () => ({}),
				p,
				false,
				new URLSearchParams(),
				() => registry.list(),
			)) as unknown as PublishingMetricsRead;
			const project = (id: string) =>
				answer.records.find((r) => r.recordId === id)?.project;
			const key = project("first")?.key ?? "";
			expect(key).toMatch(/^[0-9a-f]{16}$/);
			// each record keeps the id of its own folder's open project
			expect(project("first")).toEqual({ key });
			expect(project("second")).toEqual({ key, id: second.id });
			expect(project("third")).toEqual({ key, id: third.id });
			expect(project("other")?.key).not.toBe(key);
			expect(JSON.stringify(answer)).not.toContain(root);
		} finally {
			registry.closeAll();
		}
	});

	test("the publishing state answer does not carry the channel analysis", () => {
		const view = publishingView(publisher()) as Record<string, unknown>;
		expect(Object.keys(view)).not.toContain("channel_analysis");
	});

	test("GET /api/publishing: a removed YouTube channel's records and metrics are deleted, and YouTube metrics older than 30 days are not shown (#1233)", () => {
		const p = publisher();
		p.store.saveSnapshot({
			...snap("pub", { views: 1 }),
			fetchedAt: new Date(Date.now() - 40 * 86_400_000).toISOString(),
		});
		const view = publishingView(p) as unknown as {
			records: { id: string }[];
			metrics: Record<string, { fetchedAt: string }[]>;
		};
		expect(view.records.map((r) => r.id)).not.toContain("gone");
		expect(Object.keys(view.metrics)).not.toContain("gone");
		expect(view.metrics.pub?.map((s) => s.fetchedAt)).toEqual([FETCHED]);
	});
});
