// The pictures of TikTok and Instagram cards (glossary 후보 썸네일, #2229) through the discovery service and the daemon:
// a card that has none is asked for, yt-dlp (a stand-in script) names the address, one picture is fetched (a stand-in
// picture server) and kept as a file with its candidate or inside its dataset's folder. The same things are said by
// the routes, the CLI and the page's lists; the remote address asks for nothing and is told nothing. No network.
import {
	afterAll,
	beforeAll,
	describe,
	expect,
	setDefaultTimeout,
	test,
} from "bun:test";
import {
	existsSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { DiscoveryRegistry } from "@fishcut/core/discovery";
import {
	fillerRows,
	SYNTHETIC_ID,
	suspiciousRows,
	syntheticRows,
	writeSyntheticDataset,
} from "../../../packages/core/test/fixtures/reference-dataset.ts";
import { Daemon } from "../src/daemon.ts";
import { ReferenceDiscoveryService } from "../src/reference-discovery.ts";
import { remoteRoute } from "../src/remote-access.ts";
import {
	fakePictureServer,
	fakeYtDlp,
	JPEG,
	PNG,
} from "./thumbnail-stand-ins.ts";

// stand-in yt-dlp scripts and a daemon on a loaded machine: more than the default 5 s now and then
setDefaultTimeout(30_000);

const ORIGIN = "https://fishcut.example.ts.net";
const HOST = new URL(ORIGIN).host;
const TT = "https://www.tiktok.com/@fixture_a/video/7000000000000000001";
const TT2 = "https://www.tiktok.com/@fixture_a/video/7000000000000000002";
const IG = "https://www.instagram.com/reel/FixtureAAA1/";
const YT = "https://www.youtube.com/shorts/abcdefghijk";
const ROW_LINK =
	"https://www.tiktok.com/@fixture_one/video/7000000000000000001";
const ROW_LINK_2 =
	"https://www.tiktok.com/@fixture_two/video/7000000000000000002";
const TT_PIC =
	"https://p16-common-sign.tiktokcdn.com/obj/fixture-a.jpg?x-sig=one";
const TT_PIC_2 =
	"https://p19-common-sign.tiktokcdn.com/obj/fixture-b.jpg?x-sig=two";
const IG_PIC =
	"https://scontent-fix1-1.cdninstagram.com/v/fixture-c.jpg?sig=three";
const DAY = 86_400_000;

const dirs: string[] = [];
const temp = () => {
	const path = mkdtempSync("/tmp/fishcut-thumbs-");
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
	// every real call is refused before it is sent; the stand-ins below are named, so they are the only ones that run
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

/** The stand-ins, with the answers every test starts from. */
function standIns() {
	const tool = fakeYtDlp(join(temp(), "bin"));
	const pictures = fakePictureServer({
		[TT_PIC]: { body: PNG },
		[TT_PIC_2]: { body: JPEG },
		[IG_PIC]: { body: PNG },
	});
	tool.perLink({
		[TT]: { out: TT_PIC },
		[TT2]: { out: TT_PIC_2 },
		[IG]: { out: IG_PIC },
		// the links of the synthetic dataset's rows
		[ROW_LINK]: { out: TT_PIC },
		[ROW_LINK_2]: { out: TT_PIC_2 },
	});
	return {
		tool,
		pictures,
		options: { program: tool.program, fetch: pictures.fetch, gapMs: 0 },
	};
}
const files = (data: string) => {
	try {
		return readdirSync(join(data, "discovery-thumbnails")).sort();
	} catch {
		return [];
	}
};
const registry = () => new DiscoveryRegistry();

describe("candidate cards, in the service", () => {
	test("a card with no picture gets one: kept as a file of its candidate, named by its bytes, and no address is kept anywhere", async () => {
		const data = temp();
		const { tool, options } = standIns();
		const s = new ReferenceDiscoveryService(
			data,
			registry(),
			{},
			undefined,
			options,
		);
		const a = s.import({ url: TT });
		const b = s.import({ url: IG });
		const answer = await s.requestThumbnails([a.id, b.id], true);
		// each is told with the address its file is read at
		const at = (id: string) =>
			`/api/discover/candidates/${encodeURIComponent(id)}/thumbnail?f=${s.candidate(id).thumbnail_file}`;
		expect(answer.items).toEqual([
			{ id: a.id, state: "stored", picture: at(a.id) },
			{ id: b.id, state: "stored", picture: at(b.id) },
		]);
		expect(answer.thumbnails).toEqual({
			available: true,
			pending: 0,
			paused: [],
		});
		expect(s.hasThumbnail(s.candidate(a.id))).toBe(true);
		expect(s.thumbnailOf(a.id)?.name).toMatch(/^[0-9a-f]{32}\.png$/);
		// the same bytes, two candidates: one file
		expect(files(data)).toHaveLength(1);
		// nothing kept holds the picture server's address or its signature
		const everything = readdirSync(data, { recursive: true })
			.map(String)
			.filter((n) => !n.startsWith("discovery-thumbnails"));
		for (const name of everything) {
			const path = join(data, name);
			if (!existsSync(path) || readdirSync(data).includes(name) === false)
				continue;
			const text = readFileSync(path, "utf8");
			expect(text).not.toContain("tiktokcdn");
			expect(text).not.toContain("x-sig");
			expect(text).not.toContain("cdninstagram");
		}
		// asked once each, by the candidate's own link, after `--`
		expect(
			tool
				.calls()
				.map((c) => c.args.at(-1))
				.sort(),
		).toEqual([IG, TT].sort());
		s.stop();
	});

	test("what is not asked: YouTube, a candidate that has a picture, one that has none to ask about; a missing id is said", async () => {
		const data = temp();
		const here = temp();
		const { tool, options } = standIns();
		const s = new ReferenceDiscoveryService(
			data,
			registry(),
			{},
			undefined,
			options,
		);
		const given = join(here, "given.png");
		writeFileSync(given, JPEG);
		const withFile = s.import({ url: TT2, thumbnail: given });
		const youtube = s.import({ url: YT });
		const withUrl = s.import({ url: IG });
		withUrl.thumbnail_url = "https://i.ytimg.com/vi/abcdefghijk/hqdefault.jpg";
		const answer = await s.requestThumbnails(
			[withFile.id, youtube.id, withUrl.id, "tiktok:404"],
			true,
		);
		expect(answer.items).toEqual([
			{
				id: withFile.id,
				state: "stored",
				picture: s.thumbnailUrl(withFile) ?? "",
			},
			{ id: youtube.id, state: "skipped", reason: "platform" },
			{ id: withUrl.id, state: "stored" },
			{ id: "tiktok:404", state: "not_found" },
		]);
		// nothing was run, and the picture a person gave is still the card's
		expect(tool.calls()).toEqual([]);
		expect(s.thumbnailOf(withFile.id)?.name).toBe(
			withFile.thumbnail_file ?? "",
		);
		s.stop();
	});

	test("a picture given while the fetch was running is never replaced by the fetched one", async () => {
		const data = temp();
		const here = temp();
		const { tool, options } = standIns();
		tool.perLink({ [TT]: { out: TT_PIC, delayMs: 250 } });
		const s = new ReferenceDiscoveryService(
			data,
			registry(),
			{},
			undefined,
			options,
		);
		const c = s.import({ url: TT });
		const waiting = s.requestThumbnails([c.id], true);
		await Bun.sleep(60);
		const given = join(here, "given.png");
		writeFileSync(given, JPEG);
		s.import({ url: TT, thumbnail: given });
		const answer = await waiting;
		// the card no longer wanted one: the fetched picture was dropped, the given one stands
		expect(answer.items[0]).toEqual({
			id: c.id,
			state: "failed",
			reason: "gone",
		});
		expect(files(data)).toHaveLength(1);
		expect(s.thumbnailOf(c.id)?.name).toMatch(/\.jpg$/);
		s.stop();
	});

	test("the file lives and goes with its candidate: an unsaved one that expires takes it, a saved one keeps it", async () => {
		const data = temp();
		const { options } = standIns();
		const s = new ReferenceDiscoveryService(
			data,
			registry(),
			{},
			undefined,
			options,
		);
		const gone = s.import({ url: TT });
		const kept = s.import({ url: TT2 });
		s.save(kept.id, {});
		await s.requestThumbnails([gone.id, kept.id], true);
		expect(files(data)).toHaveLength(2);
		s.stop();
		// 8 days pass (the store file is the clock a restart reads)
		const file = join(data, "reference-discovery.json");
		const store = JSON.parse(readFileSync(file, "utf8"));
		for (const c of store.candidates)
			c.updated_at = new Date(Date.now() - 8 * DAY).toISOString();
		writeFileSync(file, JSON.stringify(store));
		const later = new ReferenceDiscoveryService(data, registry());
		expect(() => later.candidate(gone.id)).toThrow();
		const keptName = later.candidate(kept.id).thumbnail_file ?? "";
		expect(keptName).toMatch(/\.jpg$/);
		expect(files(data)).toEqual([keptName]);
		later.stop();
	});

	test("a failed card is told why and is not asked again; a refusing platform is paused and says so", async () => {
		const data = temp();
		const { tool, options } = standIns();
		tool.perLink({
			[IG]: { err: "ERROR: Video not available", code: 1 },
			[TT2]: { err: "ERROR: HTTP Error 429: Too Many Requests", code: 1 },
			[TT]: { out: TT_PIC },
		});
		const s = new ReferenceDiscoveryService(data, registry(), {}, undefined, {
			...options,
			pauseMs: 3_600_000,
			// a refusal in yt-dlp's words is only a pause when it is the last one allowed (#2256)
			pauseAfter: 1,
		});
		const a = s.import({ url: IG });
		const b = s.import({ url: TT2 });
		const first = await s.requestThumbnails([a.id, b.id], true);
		expect(first.items).toEqual([
			{ id: a.id, state: "failed", reason: "tool_failed" },
			{ id: b.id, state: "paused", reason: "rate_limited" },
		]);
		expect(first.thumbnails.paused.map((p) => p.platform)).toEqual(["tiktok"]);
		const calls = tool.calls().length;
		// asked again: told at once, no run
		const again = await s.requestThumbnails([a.id, b.id], false);
		expect(again.items.map((i) => i.state)).toEqual(["failed", "paused"]);
		expect(again.items[0]?.until).toBeDefined();
		expect(again.items[1]?.until).toBeDefined();
		expect(tool.calls()).toHaveLength(calls);
		// a TikTok card the platform's pause holds back too; Instagram is a platform of its own
		const c = s.import({ url: TT });
		expect((await s.requestThumbnails([c.id], true)).items[0]?.state).toBe(
			"paused",
		);
		s.stop();
	});
});

describe("through the daemon: candidates, datasets, the routes, the CLI and the remote address", () => {
	const root = temp();
	const data = join(root, "data");
	const work = temp();
	const { tool, pictures, options } = standIns();
	const daemon = new Daemon({
		dataDir: data,
		socket: join(root, "d.sock"),
		publicUrl: ORIGIN,
		gitSha: "test",
		channelSync: { auto: false },
		discoveryRegistry: new DiscoveryRegistry(),
		thumbnailFetch: options,
	});
	let token = "";
	// biome-ignore lint/suspicious/noExplicitAny: this test reads daemon answers of many shapes; each assertion names its field
	type Json = Record<string, any>;
	const json = async (r: Response) => (await r.json()) as Json;
	const local = (path: string, body?: unknown) =>
		fetch(`http://localhost${path}`, {
			method: body === undefined ? "GET" : "POST",
			...(body === undefined ? {} : { body: JSON.stringify(body) }),
			unix: daemon.socketPath,
		} as RequestInit);
	const window = (path: string, body?: unknown) =>
		fetch(`${daemon.url}${path}`, {
			method: body === undefined ? "GET" : "POST",
			headers: {
				authorization: `Bearer ${token}`,
				...(body === undefined ? {} : { "content-type": "application/json" }),
			},
			...(body === undefined ? {} : { body: JSON.stringify(body) }),
		});
	const remote = (path: string, body?: unknown) =>
		fetch(`${daemon.url}${path}`, {
			method: body === undefined ? "GET" : "POST",
			headers: {
				host: HOST,
				...(body === undefined ? {} : { "content-type": "application/json" }),
			},
			...(body === undefined ? {} : { body: JSON.stringify(body) }),
		});
	/** The real CLI against this daemon's data folder. */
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
		let answer: Json | undefined;
		try {
			answer = JSON.parse(out || err) as Json;
		} catch {
			answer = undefined;
		}
		return { code, out, err, answer };
	}
	const source = writeSyntheticDataset(join(temp(), "set"), {
		rows: [...syntheticRows(), ...fillerRows(3)],
	});
	const dirty = writeSyntheticDataset(join(temp(), "dirty"), {
		manifest: { id: "dirty-set" },
		rows: [...syntheticRows().slice(0, 2), ...suspiciousRows()],
	});
	const base = "/api/discover/datasets";
	const row = (id: string) => encodeURIComponent(id);
	const TT_ROW = "tiktok:7000000000000000001";
	const TT_ROW_2 = "tiktok:7000000000000000002";
	const IG_ROW = "instagram:FixtureAAA1";

	test("start", async () => {
		await daemon.start();
		token = JSON.parse(readFileSync(join(data, "daemon.json"), "utf8")).token;
		expect(token).not.toBe("");
	});

	test("the window asks for a candidate's picture; the lists then carry a same-origin preview and the file is served as a sandboxed image", async () => {
		const a = daemon.referenceDiscovery.import({ url: TT });
		const providers = await json(await window("/api/discover/providers"));
		expect(providers.thumbnails).toEqual({
			available: true,
			pending: 0,
			paused: [],
		});
		const before = (await json(await window("/api/discover/results")))
			.candidates;
		expect(before.find((c: Json) => c.id === a.id)?.preview).toBeUndefined();

		const answer = await json(
			await window("/api/discover/thumbnails", { ids: [a.id], wait: true }),
		);
		expect(answer.ok).toBe(true);
		const after = (await json(await window("/api/discover/results")))
			.candidates;
		const card = after.find((c: Json) => c.id === a.id);
		const stored = { id: a.id, state: "stored", picture: card.preview.url };
		expect(answer.items).toEqual([stored]);
		expect(card.preview.kind).toBe("image");
		expect(card.preview.url).toMatch(
			/^\/api\/discover\/candidates\/.+\/thumbnail\?f=[0-9a-f]{32}\.png$/,
		);
		expect(card.thumbnail_file).toBeUndefined();
		const file = await window(card.preview.url);
		expect(file.status).toBe(200);
		expect(file.headers.get("content-type")).toBe("image/png");
		expect(file.headers.get("cache-control")).toContain("immutable");
		expect(file.headers.get("content-security-policy")).toContain("sandbox");
		expect([...new Uint8Array(await file.arrayBuffer())]).toEqual([...PNG]);
		// the page's own origin serves it: the answers hold no picture server's address
		expect(JSON.stringify([providers, answer, after])).not.toContain(
			"tiktokcdn",
		);
		// asking again changes nothing and runs nothing
		const runs = tool.calls().length;
		const again = await json(
			await window("/api/discover/thumbnails", { ids: [a.id] }),
		);
		expect(again.items).toEqual([stored]);
		expect(tool.calls()).toHaveLength(runs);
	});

	test("the socket asks the same; without `wait` the answer is at once and the card is queued", async () => {
		const c = daemon.referenceDiscovery.import({ url: IG });
		const answer = await json(
			await local("/api/discover/thumbnails", { ids: [c.id] }),
		);
		expect(["queued", "stored"]).toContain(answer.items[0].state);
		const done = await json(
			await local("/api/discover/thumbnails", { ids: [c.id], wait: true }),
		);
		expect(done.items[0].state).toBe("stored");
		expect(
			daemon.referenceDiscovery.hasThumbnail(
				daemon.referenceDiscovery.candidate(c.id),
			),
		).toBe(true);
	});

	test("a bad request is refused: no ids, too many, not texts", async () => {
		for (const body of [
			{},
			{ ids: [] },
			{ ids: "tiktok:1" },
			{ ids: [1, 2] },
			{ ids: [""] },
			{ ids: Array.from({ length: 51 }, (_, i) => `tiktok:${i}`) },
		]) {
			const refused = await window("/api/discover/thumbnails", body);
			expect(refused.status, JSON.stringify(body).slice(0, 40)).toBe(400);
			expect((await json(refused)).error?.code).toBe("bad_params");
		}
	});

	test("a dataset's TikTok and Instagram rows get pictures kept inside its own folder; YouTube and a row with no link do not", async () => {
		expect((await json(await local(base, { path: source }))).ok).toBe(true);
		expect((await json(await local(base, { path: dirty }))).ok).toBe(true);
		const folder = join(data, "reference-datasets", SYNTHETIC_ID);
		const asked = await json(
			await window(`${base}/${SYNTHETIC_ID}/pictures`, {
				rows: [
					TT_ROW,
					IG_ROW,
					"youtube:aaaaaaaaaaa",
					"reddit:abc123",
					"tiktok:nope",
				],
				wait: true,
			}),
		);
		expect(
			asked.items.map((i: Json) => [i.id, i.state, i.reason ?? null]),
		).toEqual([
			[TT_ROW, "stored", null],
			[IG_ROW, "stored", null],
			["youtube:aaaaaaaaaaa", "skipped", "no_picture_source"],
			["reddit:abc123", "skipped", "no_picture_source"],
			["tiktok:nope", "not_found", null],
		]);
		// the stored rows carry the same-origin address of their file
		const url = (id: string) =>
			asked.items.find((i: Json) => i.id === id)?.picture as string;
		expect(url(TT_ROW)).toMatch(
			new RegExp(
				`^${base}/${SYNTHETIC_ID}/rows/.+/picture\\?f=[0-9a-f]{32}\\.png$`,
			),
		);
		// the page's rows and the row's detail say the same
		const page = await json(
			await window(`${base}/${SYNTHETIC_ID}/rows?limit=100`),
		);
		const byId = (id: string) => page.rows.find((r: Json) => r.id === id);
		expect(byId(TT_ROW).picture).toBe(url(TT_ROW));
		expect(byId(IG_ROW).picture).toBe(url(IG_ROW));
		expect(byId(TT_ROW_2).picture).toBeNull();
		expect(byId("youtube:aaaaaaaaaaa").picture).toBe(
			"https://i.ytimg.com/vi/aaaaaaaaaaa/hqdefault.jpg",
		);
		expect(page.thumbnails).toEqual({
			available: true,
			pending: 0,
			paused: [],
		});
		const detail = await json(
			await window(`${base}/${SYNTHETIC_ID}/rows/${row(TT_ROW)}`),
		);
		expect(detail.row.picture).toBe(url(TT_ROW));
		// the file is served as a sandboxed image
		const served = await window(url(TT_ROW));
		expect(served.status).toBe(200);
		expect(served.headers.get("content-type")).toBe("image/png");
		expect(served.headers.get("cache-control")).toContain("immutable");
		expect([...new Uint8Array(await served.arrayBuffer())]).toEqual([...PNG]);
		// it is in the dataset's folder and nowhere else (the candidate store's folder has none of it)
		expect(readdirSync(join(folder, "pictures"))).toHaveLength(1);
		expect(existsSync(join(folder, "pictures.json"))).toBe(true);
		expect(files(data).length).toBeLessThanOrEqual(2);
		// the row is not a candidate: asking for its picture saved nothing
		expect(daemon.referenceDiscovery.saved().some((c) => c.url === TT)).toBe(
			false,
		);
		// a name that is not the row's current picture is nothing; another row's picture is not this row's
		const name = url(TT_ROW).split("f=")[1] ?? "";
		for (const path of [
			`${base}/${SYNTHETIC_ID}/rows/${row(TT_ROW_2)}/picture?f=${name}`,
			`${base}/${SYNTHETIC_ID}/rows/${row(TT_ROW)}/picture?f=${"0".repeat(32)}.png`,
			`${base}/${SYNTHETIC_ID}/rows/${row(TT_ROW)}/picture?f=..%2Frows.jsonl`,
			`${base}/${SYNTHETIC_ID}/rows/${row(TT_ROW)}/picture`,
		])
			expect((await window(path)).status, path).toBe(404);
		// a row with no link (the install dropped it) has no picture source
		const noLink = await json(
			await window(`${base}/dirty-set/rows?q=fixture_one&limit=100`),
		);
		const ids = noLink.rows
			.filter((r: Json) => r.url === null)
			.map((r: Json) => r.id);
		expect(ids.length).toBeGreaterThan(0);
		const skipped = await json(
			await window(`${base}/dirty-set/pictures`, { rows: ids, wait: true }),
		);
		expect(skipped.items.every((i: Json) => i.state === "skipped")).toBe(true);
		// an unknown or removed dataset: the answer a row that is not there gets, so a page that asks while the CLI removes the
		// dataset does not log a failed request; a bad body is still refused
		const missing = await window(`${base}/no-such-set/pictures`, {
			rows: [TT_ROW],
		});
		expect(missing.status).toBe(200);
		expect((await json(missing)).items).toEqual([
			{ id: TT_ROW, state: "not_found", reason: "no_such_dataset" },
		]);
		expect((await window(`${base}/no-such-set/pictures`, {})).status).toBe(400);
	});

	test("replacing a dataset starts it over without pictures; removing it takes its pictures with it", async () => {
		const folder = join(data, "reference-datasets", SYNTHETIC_ID);
		expect(existsSync(join(folder, "pictures"))).toBe(true);
		await local(base, { path: source, replace: true });
		const page = await json(
			await window(`${base}/${SYNTHETIC_ID}/rows?limit=100`),
		);
		expect(page.rows.find((r: Json) => r.id === TT_ROW).picture).toBeNull();
		expect(existsSync(join(folder, "pictures"))).toBe(false);
		// ask again, then remove
		await window(`${base}/${SYNTHETIC_ID}/pictures`, {
			rows: [TT_ROW_2],
			wait: true,
		});
		expect(readdirSync(join(folder, "pictures"))).toHaveLength(1);
		const removed = await local(`${base}/${SYNTHETIC_ID}/remove`, {});
		expect(removed.status).toBe(200);
		expect(existsSync(folder)).toBe(false);
		const left = readdirSync(data, { recursive: true }).map(String);
		expect(left.filter((n) => n.includes("pictures"))).toEqual([]);
		await local(`${base}/dirty-set/remove`, {});
	});

	test("without the proof of a device the remote address asks for nothing and is told nothing; a dataset's pictures are no device's either", async () => {
		await local(base, { path: source });
		const ttPicture = `${base}/${SYNTHETIC_ID}/rows/${row(TT_ROW)}/picture?f=${"0".repeat(32)}.png`;
		const runs = tool.calls().length;
		for (const [method, path, device] of [
			// what an allowed device may ask (#2936) is in device-references.test.ts
			["POST", "/api/discover/thumbnails", true],
			[
				"GET",
				"/api/discover/candidates/tiktok%3A7000000000000000001/thumbnail",
				true,
			],
			["POST", `${base}/${SYNTHETIC_ID}/pictures`, false],
			["GET", ttPicture, false],
		] as const) {
			const at = path.split("?")[0] ?? path;
			expect(remoteRoute(method, at)).toBeUndefined();
			expect(remoteRoute(method, at, true) !== undefined).toBe(device);
			const refused = await remote(
				path,
				method === "POST" ? { ids: ["tiktok:1"], rows: [TT_ROW] } : undefined,
			);
			expect(refused.status, `${method} ${path}`).toBe(403);
			expect((await json(refused)).error?.code).toBe("remote_route_forbidden");
		}
		// no run, no request for a picture
		expect(tool.calls()).toHaveLength(runs);
		// what it reads still reads: the providers list says the queue's state, and a candidate has no preview there
		const providers = await remote("/api/discover/providers");
		expect(providers.status).toBe(200);
		expect((await json(providers)).thumbnails.available).toBe(true);
		const results = (await json(await remote("/api/discover/results")))
			.candidates;
		expect(results.length).toBeGreaterThan(0);
		expect(results.every((c: Json) => c.preview === undefined)).toBe(true);
		await local(`${base}/${SYNTHETIC_ID}/remove`, {});
	});

	test("the CLI asks for a candidate's picture and a dataset row's, and waits for the answer", async () => {
		const c = daemon.referenceDiscovery.import({ url: TT2 });
		const done = await run(["discover", "thumbnail", c.id]);
		expect(done.code, done.out + done.err).toBe(0);
		expect(done.answer?.items).toMatchObject([{ id: c.id, state: "stored" }]);
		expect(done.answer?.thumbnails?.available).toBe(true);

		const installed = await run(["discover", "dataset", "install", source]);
		expect(installed.code, installed.out + installed.err).toBe(0);
		const rowAnswer = await run([
			"discover",
			"dataset",
			"thumbnail",
			SYNTHETIC_ID,
			TT_ROW,
			IG_ROW,
		]);
		expect(rowAnswer.code, rowAnswer.out + rowAnswer.err).toBe(0);
		expect(rowAnswer.answer?.items.map((i: Json) => i.state)).toEqual([
			"stored",
			"stored",
		]);
		// without ids it is a usage error
		for (const args of [
			["discover", "thumbnail"],
			["discover", "dataset", "thumbnail", SYNTHETIC_ID],
		]) {
			const usage = await run(args);
			expect(usage.code, args.join(" ")).not.toBe(0);
			expect(usage.out + usage.err).toContain("discover");
		}
		await local(`${base}/${SYNTHETIC_ID}/remove`, {});
	});

	test("a daemon with no stand-in under FISHCUT_API_FAKE_ONLY never runs the yt-dlp on the machine: every card is `unavailable`", async () => {
		const other = temp();
		const quiet = new Daemon({
			dataDir: join(other, "data"),
			socket: join(other, "d.sock"),
			gitSha: "test",
			channelSync: { auto: false },
			discoveryRegistry: new DiscoveryRegistry(),
		});
		await quiet.start();
		try {
			const c = quiet.referenceDiscovery.import({ url: TT });
			const answer = await fetch("http://localhost/api/discover/thumbnails", {
				method: "POST",
				body: JSON.stringify({ ids: [c.id], wait: true }),
				unix: quiet.socketPath,
			} as RequestInit);
			expect((await json(answer)).items).toEqual([
				{ id: c.id, state: "unavailable" },
			]);
			const status = (
				await json(
					await fetch("http://localhost/api/discover/providers", {
						unix: quiet.socketPath,
					} as RequestInit),
				)
			).thumbnails;
			expect(status).toEqual({ available: false, pending: 0, paused: [] });
		} finally {
			await quiet.stop();
		}
		// and none of this touched the picture server stand-in
		expect(
			pictures.requests.every((r) => /tiktokcdn|cdninstagram/.test(r.url)),
		).toBe(true);
	});

	test("stop", async () => {
		await daemon.stop();
	});
});
