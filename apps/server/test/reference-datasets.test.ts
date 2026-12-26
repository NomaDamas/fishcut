// Reference datasets through the daemon (glossary 레퍼런스 데이터셋, #2215): the socket installs and removes, the Mac's window
// browses, the remote address gets nothing, a row becomes a saved candidate through the usual import, and the CLI says the
// same things. Everything is synthetic (packages/core/test/fixtures/reference-dataset.ts); no network.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { DiscoveryRegistry } from "@fishcut/core/discovery";
import type {
	DatasetPage,
	DatasetRowDetail,
} from "@fishcut/core/discovery/dataset";
import {
	fillerRows,
	SYNTHETIC_ID,
	suspiciousRows,
	syntheticRows,
	writeSyntheticDataset,
} from "../../../packages/core/test/fixtures/reference-dataset.ts";
import { Daemon } from "../src/daemon.ts";
import { ReferenceDatasets } from "../src/reference-datasets.ts";
import { remoteRoute } from "../src/remote-access.ts";

const ORIGIN = "https://fishcut.example.ts.net";
const HOST = new URL(ORIGIN).host;
const dirs: string[] = [];
const temp = () => {
	const path = mkdtempSync("/tmp/fishcut-dataset-");
	dirs.push(path);
	return path;
};
afterAll(() => {
	for (const d of dirs) rmSync(d, { recursive: true, force: true });
});
const saved = {
	key: process.env.FISHCUT_KEY_STORE,
	fake: process.env.FISHCUT_API_FAKE_ONLY,
};
beforeAll(() => {
	process.env.FISHCUT_KEY_STORE = "memory";
	process.env.FISHCUT_API_FAKE_ONLY = "1";
});
afterAll(() => {
	for (const [name, value] of [
		["FISHCUT_KEY_STORE", saved.key],
		["FISHCUT_API_FAKE_ONLY", saved.fake],
	] as const)
		if (value === undefined) delete process.env[name];
		else process.env[name] = value;
});

type Answer = {
	ok: boolean;
	error?: { code: string; message: string };
	datasets?: { id: string; count: number }[];
	dataset?: { id: string; name: string; count: number };
	report?: {
		read: number;
		kept: number;
		refused: Record<string, number>;
		links_dropped: number;
	};
	removed?: string;
	row?: DatasetRowDetail;
	candidate?: {
		id: string;
		saved: boolean;
		title: string;
		url: string;
		metrics: { views: number | null; observed_at: string | null };
		evidence: { source: string; observed_at: string; limitations: string[] };
	};
	candidates?: { id: string }[];
} & Partial<DatasetPage>;

describe("through the daemon", () => {
	const root = temp();
	const data = join(root, "data");
	const daemon = new Daemon({
		dataDir: data,
		socket: join(root, "d.sock"),
		publicUrl: ORIGIN,
		gitSha: "test",
		channelSync: { auto: false },
		discoveryRegistry: new DiscoveryRegistry(),
	});
	let token = "";
	// the clean one, which most tests browse, and one whose lines the install must repair or skip
	const source = writeSyntheticDataset(join(temp(), "set"), {
		rows: [...syntheticRows(), ...fillerRows(30)],
	});
	const DIRTY = "dirty-set";
	const dirty = writeSyntheticDataset(join(temp(), "dirty"), {
		manifest: { id: DIRTY },
		rows: [...syntheticRows().slice(0, 2), ...suspiciousRows()],
	});
	const json = async (r: Response) => (await r.json()) as Answer;
	/** The CLI's way in: the Unix socket. */
	const local = (path: string, body?: unknown) =>
		fetch(`http://localhost${path}`, {
			method: body === undefined ? "GET" : "POST",
			...(body === undefined ? {} : { body: JSON.stringify(body) }),
			unix: daemon.socketPath,
		} as RequestInit);
	/** The Mac's window: the port, the loopback Host and the daemon's token. */
	const window = (path: string, body?: unknown) =>
		fetch(`${daemon.url}${path}`, {
			method: body === undefined ? "GET" : "POST",
			headers: {
				authorization: `Bearer ${token}`,
				...(body === undefined ? {} : { "content-type": "application/json" }),
			},
			...(body === undefined ? {} : { body: JSON.stringify(body) }),
		});
	/** The remote address, as Tailscale Serve hands a request to the port: the public Host and no credential. */
	const remote = (path: string, body?: unknown) =>
		fetch(`${daemon.url}${path}`, {
			method: body === undefined ? "GET" : "POST",
			headers: {
				host: HOST,
				...(body === undefined ? {} : { "content-type": "application/json" }),
			},
			...(body === undefined ? {} : { body: JSON.stringify(body) }),
		});
	const base = "/api/discover/datasets";
	const rows = (query = "") => `${base}/${SYNTHETIC_ID}/rows${query}`;
	const everything = () =>
		readdirSync(data, { recursive: true }).map(String).sort();

	test("start", async () => {
		await daemon.start();
		token = JSON.parse(readFileSync(join(data, "daemon.json"), "utf8")).token;
		expect(token).not.toBe("");
		expect((await json(await local(base))).datasets).toEqual([]);
	});

	test("the socket installs a folder: the answer says what was kept and skipped, and nothing touches the candidate store", async () => {
		const answer = await json(await local(base, { path: source }));
		expect(answer.ok).toBe(true);
		expect(answer.dataset).toMatchObject({ id: SYNTHETIC_ID, count: 9 + 30 });
		expect(answer.report).toMatchObject({
			read: 9 + 30,
			kept: 9 + 30,
			refused: {},
			links_dropped: 0,
		});
		// the dataset is a store of its own: the discovery store was not even made
		expect(existsSync(join(data, "reference-discovery.json"))).toBe(false);
		// the same id again is refused unless asked to replace
		const again = await local(base, { path: source });
		expect(again.status).toBe(409);
		expect((await json(again)).error?.code).toBe("dataset_exists");
		expect((await local(base, { path: source, replace: true })).status).toBe(
			200,
		);
		// bad requests
		for (const [body, status, code] of [
			[{}, 400, "bad_params"],
			[{ path: "relative/folder" }, 400, "path_not_absolute"],
			[{ path: join(root, "nowhere") }, 400, "dataset_bad_path"],
			[{ path: source, replace: "yes" }, 400, "bad_params"],
		] as const) {
			const refused = await local(base, body);
			expect(refused.status).toBe(status);
			expect((await json(refused)).error?.code).toBe(code);
		}
	});

	test("lines the install cannot trust are repaired or skipped, and the page never gets them", async () => {
		const answer = await json(await local(base, { path: dirty }));
		expect(answer.dataset).toMatchObject({ id: DIRTY, count: 2 + 5 });
		expect(answer.report).toMatchObject({
			read: 2 + 8,
			kept: 2 + 5,
			refused: { bad_id: 2, bad_platform: 1 },
			links_dropped: 4,
		});
		const page = await json(
			await window(`${base}/${DIRTY}/rows?q=fixture_one&limit=100`),
		);
		expect(page.total).toBe(1 + 5);
		// a row whose link did not pass keeps its data and has no link, so it cannot be opened or saved
		const noLink = page.rows?.filter((r) => r.url === null) ?? [];
		expect(noLink.length).toBe(4);
		expect(
			noLink.every((r) => !r.saveable && r.metrics.views === 1_000_000),
		).toBe(true);
		const refused = await window(
			`${base}/${DIRTY}/rows/${encodeURIComponent("tiktok:7200000000000000001")}/candidate`,
			{},
		);
		expect(refused.status).toBe(422);
		await local(`${base}/${DIRTY}/remove`, {});
		expect((await json(await window(base))).datasets?.map((d) => d.id)).toEqual(
			[SYNTHETIC_ID],
		);
	});

	test("the list reads manifests only: no row is in memory until a query asks", async () => {
		const answer = await json(await window(base));
		expect(answer.datasets?.map((d) => d.id)).toEqual([SYNTHETIC_ID]);
		expect(daemon.referenceDiscovery.datasets.isLoaded(SYNTHETIC_ID)).toBe(
			false,
		);
		await window(rows("?limit=1"));
		expect(daemon.referenceDiscovery.datasets.isLoaded(SYNTHETIC_ID)).toBe(
			true,
		);
	});

	test("the Mac's window browses, but it may not install or remove: a folder is read or deleted only on the socket", async () => {
		const before = everything();
		for (const [path, body] of [
			[base, { path: source, replace: true }],
			[`${base}/${SYNTHETIC_ID}/remove`, {}],
		] as const) {
			const refused = await window(path, body);
			expect(refused.status).toBe(403);
			expect((await json(refused)).error?.code).toBe("socket_only");
		}
		expect(everything()).toEqual(before);
		// reading and saving are the window's
		expect((await window(rows("?limit=1"))).status).toBe(200);
	});

	test("the remote address is refused every dataset route, a read too, and none is on its list", async () => {
		for (const [method, path] of [
			["GET", base],
			["GET", rows()],
			["GET", `${rows()}/${encodeURIComponent("tiktok:7000000000000000001")}`],
			[
				"POST",
				`${rows()}/${encodeURIComponent("tiktok:7000000000000000001")}/candidate`,
			],
			["POST", base],
			["POST", `${base}/${SYNTHETIC_ID}/remove`],
			// the pictures of TikTok and Instagram rows (#2229): asking for one and reading one
			["POST", `${base}/${SYNTHETIC_ID}/pictures`],
			[
				"GET",
				`${rows()}/${encodeURIComponent("tiktok:7000000000000000001")}/picture?f=${"0".repeat(32)}.png`,
			],
		] as const) {
			expect(remoteRoute(method, path.split("?")[0] ?? path)).toBeUndefined();
			expect(remoteRoute(method, path, true)).toBeUndefined();
			const refused = await remote(path, method === "POST" ? {} : undefined);
			expect(refused.status, `${method} ${path}`).toBe(403);
			expect((await json(refused)).error?.code).toBe("remote_route_forbidden");
		}
		expect(daemon.referenceDiscovery.saved()).toEqual([]);
	});

	test("a query: filters, the source's labels, text, period from the observation day, sort, paging and the counts", async () => {
		const page = async (query: string) => {
			const r = await window(rows(`?${query}`));
			expect(r.status, query).toBe(200);
			return json(r);
		};
		const total = 9 + 30;
		const all = await page("limit=100");
		expect(all.total).toBe(total);
		expect(all.dataset?.name).toBe("합성 게시물 묶음 가");
		expect(all.facets?.platform.find((f) => f.value === "tiktok")?.count).toBe(
			2 + 30,
		);
		expect((await page("platform=youtube")).rows?.map((r) => r.id)).toEqual([
			"youtube:aaaaaaaaaaa",
			"youtube:bbbbbbbbbbb",
		]);
		expect((await page("platform=youtube")).rows?.[0]?.picture).toBe(
			"https://i.ytimg.com/vi/aaaaaaaaaaa/hqdefault.jpg",
		);
		expect((await page("niche=beauty&hook=story")).total).toBe(2);
		expect((await page("role=cta")).rows?.map((r) => r.id)).toEqual([
			"tiktok:7000000000000000001",
		]);
		expect((await page("device=twist")).rows?.map((r) => r.id)).toEqual([
			"youtube:aaaaaaaaaaa",
		]);
		expect((await page("q=적금")).rows?.map((r) => r.id)).toEqual([
			"tiktok:7000000000000000002",
		]);
		expect((await page("period=week&platform=tiktok&q=화장품")).total).toBe(1);
		// 30 filler rows are of 2026-10-15: out of a month counted from 2026-12-08
		expect((await page("period=month&platform=tiktok")).total).toBe(2);
		// pages tile the order without a gap or a repeat
		const whole =
			(await page("sort=views&limit=100")).rows?.map((r) => r.id) ?? [];
		const tiles = (
			await Promise.all(
				[0, 10, 20, 30, 40].map((o) => page(`sort=views&limit=10&offset=${o}`)),
			)
		).flatMap((p) => p.rows?.map((r) => r.id) ?? []);
		expect(tiles).toEqual(whole);
		expect((await page("limit=10&offset=30")).rows?.length).toBe(9);
		// a request that names something unknown is a 400, not an empty page
		for (const query of [
			"platform=mastodon",
			"role=banana",
			"limit=500",
			"sort=random",
		]) {
			const refused = await window(rows(`?${query}`));
			expect(refused.status, query).toBe(400);
			expect((await json(refused)).error?.code).toBe("dataset_bad_query");
		}
		const missing = await window(`${base}/nothing/rows`);
		expect(missing.status).toBe(404);
		expect((await json(missing)).error?.code).toBe("dataset_not_found");
		expect((await window(`${base}/%E0%A4%A/rows`)).status).toBe(400);
	});

	test("a row whole: the source's reading and beats with the rule mapping, the link the install kept", async () => {
		const one = await json(
			await window(
				`${rows()}/${encodeURIComponent("tiktok:7000000000000000001")}`,
			),
		);
		expect(one.row?.reading).toMatchObject({
			why: "첫 문장이 질문이라 멈춘다",
			hook: "story",
			niche: "beauty",
		});
		expect(one.row?.beats.map((b) => [b.label, b.role, b.devices])).toEqual([
			["Hook", "topic", ["hook"]],
			["Body", "payload", []],
			["Outro", "cta", ["loop"]],
		]);
		expect(one.row?.saveable).toBe(true);
		expect(one.dataset?.id).toBe(SYNTHETIC_ID);
		const missing = await window(`${rows()}/${encodeURIComponent("tiktok:1")}`);
		expect(missing.status).toBe(404);
	});

	test("save as a candidate: the usual import, saved, an external observation with the source's name and day", async () => {
		const id = "tiktok:7000000000000000001";
		const r = await window(`${rows()}/${encodeURIComponent(id)}/candidate`, {});
		expect(r.status).toBe(200);
		const { candidate } = await json(r);
		expect(candidate).toMatchObject({
			id,
			saved: true,
			url: "https://www.tiktok.com/@fixture_one/video/7000000000000000001",
			title: "합성 틱톡 글 하나. 화장품 이야기",
			metrics: { views: 1_000_000, observed_at: "2026-12-08T13:50:00.000Z" },
		});
		expect(candidate?.evidence.source).toBe(
			"Fixture Source (레퍼런스 데이터셋 fixture-set-a)",
		);
		expect(candidate?.evidence.observed_at).toBe("2026-12-08T13:50:00.000Z");
		expect(candidate?.evidence.limitations).toContain(
			"Fishcut이 확인하지 않은 값",
		);
		expect(candidate?.evidence.limitations).toContain(
			"본문은 출처가 200자에서 자른 값이다",
		);
		// it is on the saved list; saving it again changes nothing (one candidate)
		expect(
			(await json(await window("/api/discover/saved"))).candidates?.map(
				(c) => c.id,
			),
		).toEqual([id]);
		expect(
			(await window(`${rows()}/${encodeURIComponent(id)}/candidate`, {}))
				.status,
		).toBe(200);
		expect(daemon.referenceDiscovery.saved().length).toBe(1);
		// a YouTube row and an Instagram reel too
		for (const other of ["youtube:aaaaaaaaaaa", "instagram:FixtureAAA1"])
			expect(
				(await window(`${rows()}/${encodeURIComponent(other)}/candidate`, {}))
					.status,
			).toBe(200);
		expect(daemon.referenceDiscovery.saved().length).toBe(3);
		// X, Reddit, LinkedIn and an Instagram post are not saved (a row whose link was dropped is refused too, above): nothing is made
		for (const refused of [
			"x:1700000000000000001",
			"reddit:abc123",
			"linkedin:fixture-post-1",
			"instagram:FixtureBBB2",
		]) {
			const answer = await window(
				`${rows()}/${encodeURIComponent(refused)}/candidate`,
				{},
			);
			expect(answer.status, refused).toBe(422);
			expect((await json(answer)).error?.code).toBe("dataset_not_saveable");
		}
		expect(daemon.referenceDiscovery.saved().length).toBe(3);
	});

	test("remove is the socket's: the dataset goes, the candidates saved from it stay", async () => {
		const gone = await json(await local(`${base}/${SYNTHETIC_ID}/remove`, {}));
		expect(gone.removed).toBe(SYNTHETIC_ID);
		expect((await json(await window(base))).datasets).toEqual([]);
		expect(daemon.referenceDiscovery.datasets.isLoaded(SYNTHETIC_ID)).toBe(
			false,
		);
		expect((await window(rows())).status).toBe(404);
		expect((await local(`${base}/${SYNTHETIC_ID}/remove`, {})).status).toBe(
			404,
		);
		expect(daemon.referenceDiscovery.saved().length).toBe(3);
		expect(
			everything().filter(
				(p) => p.startsWith("reference-datasets/") && p.split("/").length > 1,
			),
		).toEqual([]);
	});

	test("stop", async () => {
		await daemon.stop();
	});
});

describe("the rows are kept in memory only while they are asked for", () => {
	test("they are read on the first query, shared by requests that overlap, and let go when nobody asks", async () => {
		const data = temp();
		const store = new ReferenceDatasets(data, { idleMs: 60 });
		await store.install({ path: writeSyntheticDataset(join(temp(), "set")) });
		expect(store.isLoaded(SYNTHETIC_ID)).toBe(false);
		const [a, b] = await Promise.all([
			store.query(SYNTHETIC_ID, { limit: 3 }),
			store.query(SYNTHETIC_ID, { limit: 5 }),
		]);
		expect([a.rows.length, b.rows.length]).toEqual([3, 5]);
		expect(store.isLoaded(SYNTHETIC_ID)).toBe(true);
		await Bun.sleep(200);
		expect(store.isLoaded(SYNTHETIC_ID)).toBe(false);
		// asked again, it is read again
		expect((await store.query(SYNTHETIC_ID, { limit: 1 })).total).toBe(
			syntheticRows().length,
		);
		store.stop();
		expect(store.isLoaded(SYNTHETIC_ID)).toBe(false);
	});
});

describe("the CLI says the same things", () => {
	const root = temp();
	const data = join(root, "data");
	const work = temp();
	const daemon = new Daemon({
		dataDir: data,
		socket: join(root, "d.sock"),
		gitSha: "test",
		channelSync: { auto: false },
		discoveryRegistry: new DiscoveryRegistry(),
	});
	/** The real CLI against this daemon's data folder; relative paths are read against `work`. */
	async function run(args: string[]) {
		const proc = Bun.spawn(
			[
				process.execPath,
				resolve(import.meta.dir, "../../cli/main.ts"),
				"--data-dir",
				data,
				"--socket",
				daemon.socketPath,
				"--keep-daemon",
				...args,
				"--json",
			],
			{ cwd: work, stdout: "pipe", stderr: "pipe" },
		);
		const [out, err, code] = await Promise.all([
			new Response(proc.stdout).text(),
			new Response(proc.stderr).text(),
			proc.exited,
		]);
		let answer: Answer | undefined;
		try {
			answer = JSON.parse(out || err) as Answer;
		} catch {
			answer = undefined;
		}
		return { code, out, err, answer };
	}

	test("install takes a folder against the folder the CLI runs in; list, search, show, save and remove follow", async () => {
		await daemon.start();
		writeSyntheticDataset(join(work, "posts"), {
			rows: [...syntheticRows(), ...fillerRows(12)],
		});
		const installed = await run(["discover", "dataset", "install", "posts"]);
		expect(installed.code, installed.out + installed.err).toBe(0);
		expect(installed.answer?.dataset?.id).toBe(SYNTHETIC_ID);
		expect(installed.answer?.report?.kept).toBe(9 + 12);
		// the id is taken: a second install needs --params replace
		const taken = await run(["discover", "dataset", "install", "posts"]);
		expect(taken.code).not.toBe(0);
		expect(taken.out + taken.err).toContain("dataset_exists");
		const replaced = await run([
			"discover",
			"dataset",
			"install",
			"./posts",
			"--params",
			'{"replace":true}',
		]);
		expect(replaced.code, replaced.out + replaced.err).toBe(0);

		const listed = await run(["discover", "dataset", "list"]);
		expect(listed.answer?.datasets?.map((d) => d.id)).toEqual([SYNTHETIC_ID]);

		// text as the third word, the platform and period as flags, the rest in --params
		const found = await run([
			"discover",
			"dataset",
			"search",
			SYNTHETIC_ID,
			"화장품",
			"--platform",
			"tiktok",
			"--period",
			"week",
			"--limit",
			"5",
		]);
		expect(found.code, found.out + found.err).toBe(0);
		expect(found.answer?.rows?.map((r) => r.id)).toEqual([
			"tiktok:7000000000000000001",
		]);
		const sorted = await run([
			"discover",
			"dataset",
			"search",
			SYNTHETIC_ID,
			"--params",
			'{"niche":"tech","sort":"views","limit":1}',
		]);
		expect(sorted.answer?.rows?.map((r) => r.id)).toEqual([
			"youtube:aaaaaaaaaaa",
		]);
		expect(sorted.answer?.total).toBe(3);
		const reddit = await run([
			"discover",
			"dataset",
			"search",
			SYNTHETIC_ID,
			"--platform",
			"reddit",
		]);
		expect(reddit.answer?.rows?.map((r) => r.id)).toEqual(["reddit:abc123"]);
		// the three flags together; a page of 50 is fine here (the 1 to 20 of `discover search` is not this command's)
		const together = await run([
			"discover",
			"dataset",
			"search",
			SYNTHETIC_ID,
			"--platform",
			"reddit",
			"--limit",
			"50",
			"--period",
			"year",
		]);
		expect(together.code, together.out + together.err).toBe(0);
		expect(together.answer?.rows?.map((r) => r.id)).toEqual(["reddit:abc123"]);
		expect(together.answer?.limit).toBe(50);
		const tooMany = await run([
			"discover",
			"dataset",
			"search",
			SYNTHETIC_ID,
			"--limit",
			"101",
		]);
		expect(tooMany.code).not.toBe(0);
		expect(tooMany.out + tooMany.err).toContain("dataset_bad_query");
		const bad = await run([
			"discover",
			"dataset",
			"search",
			SYNTHETIC_ID,
			"--platform",
			"mastodon",
		]);
		expect(bad.code).not.toBe(0);
		expect(bad.out + bad.err).toContain("dataset_bad_query");

		const shown = await run([
			"discover",
			"dataset",
			"show",
			SYNTHETIC_ID,
			"youtube:aaaaaaaaaaa",
		]);
		expect(shown.answer?.row?.reading?.hook).toBe("shock");
		expect(shown.answer?.row?.picture).toBe(
			"https://i.ytimg.com/vi/aaaaaaaaaaa/hqdefault.jpg",
		);

		const savedRow = await run([
			"discover",
			"dataset",
			"save",
			SYNTHETIC_ID,
			"tiktok:7000000000000000002",
		]);
		expect(savedRow.code, savedRow.out + savedRow.err).toBe(0);
		expect(savedRow.answer?.candidate?.saved).toBe(true);
		const candidates = await run(["discover", "saved"]);
		expect(candidates.answer?.candidates?.map((c) => c.id)).toEqual([
			"tiktok:7000000000000000002",
		]);
		const notSaveable = await run([
			"discover",
			"dataset",
			"save",
			SYNTHETIC_ID,
			"x:1700000000000000001",
		]);
		expect(notSaveable.code).not.toBe(0);
		expect(notSaveable.out + notSaveable.err).toContain("dataset_not_saveable");

		const usage = await run(["discover", "dataset", "install"]);
		expect(usage.code).not.toBe(0);
		expect(usage.out + usage.err).toContain("discover dataset:");

		const removed = await run(["discover", "dataset", "remove", SYNTHETIC_ID]);
		expect(removed.answer?.removed).toBe(SYNTHETIC_ID);
		expect(
			(await run(["discover", "dataset", "list"])).answer?.datasets,
		).toEqual([]);
		// the candidate saved from a row stays
		expect((await run(["discover", "saved"])).answer?.candidates?.length).toBe(
			1,
		);
		expect(existsSync(join(data, "reference-datasets", SYNTHETIC_ID))).toBe(
			false,
		);
		mkdirSync(join(work, "unused"), { recursive: true });
		await daemon.stop();
	}, 30_000); // starts the daemon and runs the CLI eight times: 5 s is too short on a loaded machine
});
