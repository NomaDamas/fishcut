// 둘러보기 and 적어 둔 말 (#2837) on a real daemon: invented candidates, searches, datasets and a project in a temporary
// data folder. No service is called (the only provider is a fake) and no real link, account or number is here.
import {
	afterAll,
	beforeAll,
	describe,
	expect,
	setSystemTime,
	test,
} from "bun:test";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
	type DiscoveryCandidate,
	type DiscoveryProvider,
	DiscoveryRegistry,
	importedCandidate,
} from "@fishcut/core/discovery";
import type { BrowsePage, BrowseRow } from "@fishcut/core/discovery/browse";
import { installDataset } from "@fishcut/core/discovery/dataset-store";
import {
	createAsset,
	createDocument,
	serializeDocument,
} from "@fishcut/core/document";
import { createDefaultKinds } from "@fishcut/core/kinds";
import { MemoryVault, Publisher } from "@fishcut/core/publishing";
import {
	syntheticManifest,
	writeSyntheticDataset,
} from "../../../packages/core/test/fixtures/reference-dataset.ts";
import { Daemon } from "../src/daemon.ts";
import { runProductionCli, runWorkspaceCli } from "../src/pi-production-cli.ts";
import { browseRoute } from "../src/reference-browse.ts";

const root = realpathSync(mkdtempSync("/tmp/fc-browse."));
const dataDir = join(root, "data");
const projectsRoot = join(root, "projects");
const store = join(dataDir, "reference-discovery.json");
const ORIGIN = "https://fishcut.example.ts.net";
const DAY = 86_400_000;
const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString();

const short = (n: number) => `fixture${String(n).padStart(4, "0")}`;
const shortUrl = (n: number) => `https://www.youtube.com/shorts/${short(n)}`;
const shortId = (n: number) => `youtube:${short(n)}`;
const TOKTOK =
	"https://www.tiktok.com/@fixture_follow/video/7000000000000000001";
const TOKTOK_ID = "tiktok:7000000000000000001";
const REEL = "https://www.instagram.com/reel/FixtureCCC3/";
const TWEET = "https://x.com/example/status/1000000000000000001";
const LINKEDIN = "https://www.linkedin.com/posts/example-made-up-7";

/** What the fake provider was asked to read again: the saved list does that for old API data, 둘러보기 must not. */
const refreshed: string[][] = [];
const provider: DiscoveryProvider = {
	id: "youtube-data-api",
	name: "Fake",
	platforms: ["youtube"],
	limitation: "a fake provider",
	available: () => true,
	search: async () => [],
	refresh: async (ids) => {
		refreshed.push([...ids]);
		throw new Error("not reachable");
	},
};

function candidate(
	url: string,
	extra: Partial<DiscoveryCandidate> = {},
	views: number | null = null,
): DiscoveryCandidate {
	const base = importedCandidate(url, ago(1));
	return {
		...base,
		metrics: {
			...base.metrics,
			views,
			observed_at: views === null ? null : ago(1),
		},
		...extra,
	};
}

/** API data read `days` ago: title and numbers are the provider's. */
const apiData = (days: number) => ({
	api_data: {
		provider: "youtube-data-api",
		fetched_at: ago(days),
		fields: ["title", "metrics"] as const,
	},
});

const search = (
	id: string,
	query: string,
	ids: string[],
	from = "youtube-data-api",
) => ({
	id,
	query,
	platform: "youtube",
	period: "all",
	provider: from,
	status: "completed",
	candidate_ids: ids,
	error: null,
	created_at: ago(1),
	completed_at: ago(1),
});

function writeStore() {
	writeFileSync(
		store,
		JSON.stringify({
			version: 1,
			candidates: [
				candidate(TOKTOK, { account: "tiktok:fixture_follow" }, 10),
				candidate(
					shortUrl(2),
					{ title: "a candle", creator: "Fixture Maker" },
					20,
				),
				candidate(
					shortUrl(3),
					{ title: "a title from the API", ...apiData(29) } as never,
					777,
				),
				candidate(shortUrl(4), { saved: true, ...apiData(25) } as never, 4),
				candidate(shortUrl(5), { saved: true, title: "kept" }, 55),
				candidate(REEL),
			],
			searches: [
				search(
					"s-import",
					"외부 후보 가져오기",
					[candidate(REEL).id],
					"external-import",
				),
				search("s-lantern", "lantern", [shortId(2), shortId(3)]),
			],
			cooldowns: {},
			accounts: [
				{
					id: "tiktok:fixture_follow",
					platform: "tiktok",
					account_id: "fixture_follow",
					name: "fixture follow",
					created_at: ago(30),
					checked_at: null,
					attempted_at: null,
					added: 0,
					error: null,
					seen: [],
				},
			],
		}),
	);
}

const row = (
	id: string,
	url: string | null,
	extra: Record<string, unknown> = {},
) => ({
	id,
	platform: id.split(":")[0],
	url,
	author: null,
	community: null,
	text: "",
	published_at: "2026-01-02",
	seconds: null,
	vertical: null,
	metrics: {
		views: null,
		likes: null,
		comments: null,
		shares: null,
		upvotes: null,
		followers: null,
	},
	rank: null,
	reading: null,
	beats: [],
	...extra,
});
const numbers = (extra: Record<string, number>) => ({
	views: null,
	likes: null,
	comments: null,
	shares: null,
	upvotes: null,
	followers: null,
	...extra,
});

/** Every file under `dir` with its bytes' hash: a read changes none. */
function fingerprint(dir: string): Record<string, string> {
	const out: Record<string, string> = {};
	const walk = (at: string) => {
		for (const name of readdirSync(at).sort()) {
			const path = join(at, name);
			const stat = statSync(path, { throwIfNoEntry: false });
			if (!stat) continue;
			if (stat.isDirectory()) walk(path);
			else if (stat.isFile())
				out[path] = new Bun.CryptoHasher("sha256")
					.update(readFileSync(path))
					.digest("hex");
		}
	};
	walk(dir);
	return out;
}

const start = async () => {
	const next = new Daemon({
		dataDir,
		projectsRoot,
		socket: join(root, "d.sock"),
		publicUrl: ORIGIN,
		gitSha: "test",
		channelSync: { auto: false },
		discoveryRegistry: new DiscoveryRegistry().register(provider),
	});
	await next.start();
	return next;
};

let daemon: Daemon;
let token = "";
const savedKeyStore = process.env.FISHCUT_KEY_STORE;
const realFetch = globalThis.fetch;
/** Requests that left the daemon: everything but this test's own calls to it. */
const outbound: string[] = [];

async function api(path: string, body?: object) {
	const response = await fetch(`http://localhost${path}`, {
		unix: daemon.socketPath,
		method: body ? "POST" : "GET",
		...(body
			? {
					body: JSON.stringify(body),
					headers: { "content-type": "application/json" },
				}
			: {}),
	});
	const text = await response.text();
	return { status: response.status, text, body: JSON.parse(text) };
}

async function browse(query = ""): Promise<BrowsePage & { text: string }> {
	const answer = await api(`/api/discover/browse${query}`);
	expect(answer.status).toBe(200);
	return { ...(answer.body as BrowsePage), text: answer.text };
}
const rowOf = (rows: readonly BrowseRow[], id: string) => {
	const found = rows.find((r) => r.id === id);
	if (!found) throw new Error(`no row ${id}`);
	return found;
};

beforeAll(async () => {
	process.env.FISHCUT_KEY_STORE = "memory";
	mkdirSync(projectsRoot, { recursive: true });
	mkdirSync(dataDir, { recursive: true });
	writeStore();
	await installDataset(
		dataDir,
		writeSyntheticDataset(join(root, "set"), {
			manifest: { id: "fixture-browse" },
			rows: [
				row(TOKTOK_ID, TOKTOK, { metrics: numbers({ views: 999_999 }) }),
				row(shortId(5), shortUrl(5), { metrics: numbers({ views: 30 }) }),
				row("x:1000000000000000001", TWEET, {
					text: "a made-up post\nwith a second line",
					metrics: numbers({ likes: 5 }),
					reading: {
						why: "words of the source's reading",
						hook: "story",
						niche: "beauty",
						topics: ["a-topic-of-the-reading"],
					},
				}),
				row("linkedin:fixture-7", LINKEDIN),
				row(shortId(3), shortUrl(3), {
					text: "dataset words of it",
					metrics: numbers({ views: 31 }),
				}),
				row("reddit:fixture1", null, {
					community: "r/fixture",
					text: "소금빵 굽기",
					metrics: numbers({ upvotes: 9 }),
				}),
			],
		}),
	);
	// a dataset whose manifest reads and whose rows are gone: it alone is left out
	const broken = join(dataDir, "reference-datasets", "fixture-broken");
	mkdirSync(broken, { recursive: true });
	writeFileSync(
		join(broken, "manifest.json"),
		JSON.stringify(syntheticManifest({ id: "fixture-broken", count: 1 })),
	);

	const kinds = createDefaultKinds();
	const made = (dir: string, link: string) => {
		mkdirSync(join(dir, "media"), { recursive: true });
		writeFileSync(
			join(dir, "document.json"),
			serializeDocument({
				...createDocument({
					name: "made from a post",
					canvas: { width: 540, height: 960, fps: { num: 30, den: 1 } },
				}),
				assets: [
					createAsset(kinds, {
						id: "ref0",
						kind: "reference",
						source: {
							root: "project",
							path: "media/ref0.mp4",
							sha256: "a".repeat(64),
						},
						props: {
							duration_us: 1_000_000,
							width: 540,
							height: 960,
							has_audio: false,
							source_url: link,
						},
					}),
				],
			}),
		);
		return dir;
	};
	made(join(projectsRoot, "made"), TWEET);
	// one taken off the list: not open, read through the publish record that names its folder
	const closed = made(join(root, "elsewhere", "closed"), LINKEDIN);
	const publisher = new Publisher({
		dir: join(dataDir, "publishing"),
		vault: new MemoryVault(),
	});
	publisher.store.saveChannel({
		id: "ig",
		platform: "instagram",
		name: "channel ig",
		account: { id: "account-ig", title: "account ig" },
		createdAt: ago(100),
	});
	publisher.store.saveRecord({
		id: "posted",
		project: closed,
		channelId: "ig",
		platform: "instagram",
		filename: "x.mp4",
		sha256: "posted",
		bytes: 1,
		title: "a made-up post",
		privacy: "public",
		postId: "p-posted",
		status: "complete",
		approval: "a",
		createdAt: ago(10),
	});

	globalThis.fetch = Object.assign(
		(input: Parameters<typeof fetch>[0], init?: RequestInit) => {
			const url = String(input instanceof Request ? input.url : input);
			const own =
				(init as { unix?: string } | undefined)?.unix !== undefined ||
				url.startsWith("http://127.0.0.1") ||
				url.startsWith("http://localhost");
			if (!own) outbound.push(url);
			return realFetch(input, init);
		},
		realFetch,
	);
	daemon = await start();
	token = JSON.parse(readFileSync(join(dataDir, "daemon.json"), "utf8")).token;
});

afterAll(async () => {
	setSystemTime();
	globalThis.fetch = realFetch;
	await daemon.stop();
	rmSync(root, { recursive: true, force: true });
	if (savedKeyStore === undefined) delete process.env.FISHCUT_KEY_STORE;
	else process.env.FISHCUT_KEY_STORE = savedKeyStore;
});

describe("GET /api/discover/browse", () => {
	test("a read changes no file and asks no service", async () => {
		const before = fingerprint(root);
		await browse();
		expect(fingerprint(root)).toEqual(before);
		expect(refreshed).toEqual([]);
		expect(outbound).toEqual([]);
	});

	test("followed accounts, kept searches and datasets as one list, the followed first", async () => {
		const found = await browse("?limit=100");
		// the saved candidate no search holds and no dataset has is not here
		expect(found.rows.map((r) => r.id).sort()).toEqual(
			[
				TOKTOK_ID,
				shortId(2),
				shortId(3),
				shortId(5),
				"instagram:FixtureCCC3",
				found.rows.find((r) => r.url === TWEET)?.id as string,
				found.rows.find((r) => r.url === LINKEDIN)?.id as string,
				"dataset:fixture-browse:reddit:fixture1",
			].sort(),
		);
		// the reference of a closed project is in the shelf too
		expect(found.rows.find((r) => r.url === LINKEDIN)?.saved).toBe(true);
		expect([found.total, found.first, found.rows[0]?.id]).toEqual([
			8,
			1,
			TOKTOK_ID,
		]);
		expect(rowOf(found.rows, TOKTOK_ID)).toMatchObject({
			reaction: {
				count: 10,
				unit: "views",
				external: true,
				source: "external-import",
			},
			first: { follow: true },
			saved: false,
			dataset: { id: "fixture-browse", row: TOKTOK_ID },
		});
		expect(rowOf(found.rows, shortId(5))).toMatchObject({
			title: "kept",
			saved: true,
			reaction: { count: 55, unit: "views" },
		});
		const tweet = found.rows.find((r) => r.url === TWEET);
		expect([tweet?.id.startsWith("link:"), tweet?.saved, tweet?.video]).toEqual(
			[true, true, false],
		);
		expect(found.platforms).toEqual([
			{ id: "tiktok", count: 1 },
			{ id: "youtube", count: 3 },
			{ id: "instagram", count: 1 },
			{ id: "x", count: 1 },
			{ id: "reddit", count: 1 },
			{ id: "linkedin", count: 1 },
		]);
		// the record an import leaves is no search of anyone's: its words find nothing
		const imported = encodeURIComponent("외부 후보 가져오기");
		expect((await browse(`?q=${imported}`)).total).toBe(0);
		// no folder of this computer is told
		expect(found.text).not.toContain(root);
		expect(found.text).not.toContain(root.replace("/private", ""));
	});

	test("an unknown value is a 400", async () => {
		for (const query of [
			"?group=word&word=absent",
			"?sort=rank",
			"?days=1",
			"?limit=1000",
		]) {
			const answer = await api(`/api/discover/browse${query}`);
			expect([query, answer.status, answer.body.error?.code]).toEqual([
				query,
				400,
				"bad_params",
			]);
		}
	});

	test("this computer's window reads it; another device and the remote address do not", async () => {
		const ask = async (path: string, headers: Record<string, string>) => {
			const response = await fetch(`${daemon.url}${path}`, {
				method: path.endsWith("remove") ? "POST" : "GET",
				headers,
				...(path.endsWith("remove") ? { body: '{"text":"x"}' } : {}),
			});
			const body = (await response.json()) as { error?: { code: string } };
			return [response.status, body.error?.code];
		};
		const window = {
			authorization: `Bearer ${token}`,
			"content-type": "application/json",
		};
		for (const path of [
			`/api/discover/browse/row?id=${encodeURIComponent(TOKTOK_ID)}`,
			"/api/discover/browse",
			"/api/discover/words",
			"/api/discover/words/remove",
		]) {
			expect(await ask(path, window)).toEqual([200, undefined]);
			for (const headers of <Record<string, string>[]>[
				{ ...window, "x-forwarded-for": "100.64.0.2" },
				{ ...window, host: "fishcut.example.ts.net" },
				{
					host: "fishcut.example.ts.net",
					"tailscale-user-login": "owner@example.com",
				},
			])
				expect(await ask(path, headers)).toEqual([
					403,
					"remote_route_forbidden",
				]);
		}
	});

	test("the route refuses by itself too, before it reads anything", async () => {
		for (const [method, path] of [
			["GET", "api/discover/browse"],
			["GET", "api/discover/browse/row"],
			["GET", "api/discover/words"],
			["POST", "api/discover/words"],
			["POST", "api/discover/words/remove"],
		] as const)
			for (const from of [
				{ socket: false, remote: true, thisComputer: false },
				{ socket: false, remote: false, thisComputer: false },
			])
				await expect(
					browseRoute(
						method,
						path.split("/"),
						new URL(`http://localhost/${path}`),
						async () => ({ text: "x" }),
						{} as never,
						from,
					),
				).rejects.toMatchObject({
					body: { code: "remote_route_forbidden" },
				});
	});
});

describe("GET /api/discover/browse/row", () => {
	const one = (id: string) =>
		api(`/api/discover/browse/row?id=${encodeURIComponent(id)}`);

	test("reads one row of the list with its whole text, and neither writes nor calls out", async () => {
		const { rows } = await browse("?limit=100");
		const tweet = rows.find((r) => r.url === TWEET);
		expect(tweet?.id).toMatch(/^link:[0-9a-f]{16}$/);
		const before = fingerprint(root);
		// a followed account's, a kept search's, a dataset's by its link's hash and one without a link
		for (const id of [
			TOKTOK_ID,
			shortId(2),
			tweet?.id as string,
			"dataset:fixture-browse:reddit:fixture1",
		]) {
			const answer = await one(id);
			expect([id, answer.status]).toEqual([id, 200]);
			const { ok, text, ...row } = answer.body;
			expect(row).toEqual(rowOf(rows, id));
		}
		expect((await one(tweet?.id as string)).body.text).toBe(
			"a made-up post\nwith a second line",
		);
		expect(
			(await one("dataset:fixture-browse:reddit:fixture1")).body.text,
		).toBe("소금빵 굽기");
		const read = (await one(tweet?.id as string)).text;
		expect(read).not.toContain("source's reading");
		expect(read).not.toContain("a-topic-of-the-reading");
		expect(read).not.toContain(root.replace("/private", ""));
		expect(fingerprint(root)).toEqual(before);
		expect(refreshed).toEqual([]);
		expect(outbound).toEqual([]);
	});

	test("an id the list does not have is a 404 that says why; no id is a 400", async () => {
		// the last one is a saved candidate no search holds and no dataset has
		for (const id of [
			"youtube:fixture9999",
			"link:0000000000000000",
			shortId(4),
		]) {
			const answer = await one(id);
			expect([id, answer.status, answer.body.error?.code]).toEqual([
				id,
				404,
				"not_found",
			]);
			expect(answer.body.error?.message).toContain("discover browse");
		}
		for (const query of ["", "?id="]) {
			const answer = await api(`/api/discover/browse/row${query}`);
			expect([answer.status, answer.body.error?.code]).toEqual([
				400,
				"bad_params",
			]);
		}
	});
});

describe("적어 둔 말", () => {
	test("added at the end once, removed, and counted as a button", async () => {
		expect((await api("/api/discover/words")).body).toMatchObject({
			words: [],
		});
		// an old store file has no such field, and reading leaves it that way
		expect(JSON.parse(readFileSync(store, "utf8"))).not.toHaveProperty("words");
		expect(
			(await api("/api/discover/words", { text: "  Lantern " })).body,
		).toMatchObject({ words: ["Lantern"] });
		expect(
			(await api("/api/discover/words", { text: "소금빵" })).body,
		).toMatchObject({ words: ["Lantern", "소금빵"] });
		expect(
			(await api("/api/discover/words", { text: "lantern" })).body,
		).toMatchObject({ words: ["Lantern", "소금빵"] });
		expect(
			(await api("/api/discover/words", { text: "지울 말" })).body.words,
		).toHaveLength(3);
		expect(
			(await api("/api/discover/words/remove", { text: "지울  말" })).body,
		).toMatchObject({ words: ["Lantern", "소금빵"] });
		expect(
			(await api("/api/discover/words/remove", { text: "absent" })).body,
		).toMatchObject({ words: ["Lantern", "소금빵"] });
		for (const [body, code] of [
			[{}, "bad_params"],
			[{ text: 3 }, "bad_params"],
			[{ text: "" }, "bad_params"],
			[{ text: "가".repeat(41) }, "bad_params"],
		] as const) {
			const answer = await api("/api/discover/words", body);
			expect([answer.status, answer.body.error?.code]).toEqual([400, code]);
		}

		const found = await browse();
		expect(found.groups.words).toEqual([
			{ word: "Lantern", count: 2 },
			{ word: "소금빵", count: 1 },
		]);
		const lantern = await browse("?group=word&word=lantern");
		expect(lantern.rows.map((r) => r.id).sort()).toEqual([
			shortId(2),
			shortId(3),
		]);
		expect(found.first).toBe(4);
		expect(JSON.parse(readFileSync(store, "utf8"))).toMatchObject({
			version: 1,
			words: ["Lantern", "소금빵"],
		});
	});

	test("they stay over a restart of the daemon", async () => {
		await daemon.stop();
		daemon = await start();
		token = JSON.parse(
			readFileSync(join(dataDir, "daemon.json"), "utf8"),
		).token;
		expect((await api("/api/discover/words")).body).toMatchObject({
			words: ["Lantern", "소금빵"],
		});
	});

	test("twenty at most", async () => {
		for (let i = 0; i < 18; i++)
			expect(
				(await api("/api/discover/words", { text: `filler ${i}` })).status,
			).toBe(200);
		const full = await api("/api/discover/words", { text: "one more" });
		expect([full.status, full.body.error?.code]).toEqual([409, "words_full"]);
		for (let i = 0; i < 18; i++)
			await api("/api/discover/words/remove", { text: `filler ${i}` });
		expect((await api("/api/discover/words")).body.words).toHaveLength(2);
	});
});

describe("a chat on this computer", () => {
	test("reads the list and the words through the CLI, and changes no word", async () => {
		const savedDataDir = process.env.FISHCUT_DATA_DIR;
		// the CLI the chat starts must not look at the developer's own data folder
		process.env.FISHCUT_DATA_DIR = dataDir;
		try {
			const got = (await runWorkspaceCli(daemon.socketPath, [
				"discover",
				"browse",
				"--word",
				"lantern",
			])) as unknown as { ok: boolean; total: number; rows: BrowseRow[] };
			expect([got.ok, got.total]).toEqual([true, 2]);
			expect(got.rows.map((r) => r.id).sort()).toEqual([
				shortId(2),
				shortId(3),
			]);
			const said = JSON.stringify(got);
			expect(said).not.toContain(root.replace("/private", ""));
			expect(said).not.toContain("preview");
			expect(said).not.toContain("/api/");
			expect(
				await runWorkspaceCli(daemon.socketPath, ["discover", "words"]),
			).toEqual({ ok: true, words: ["Lantern", "소금빵"] });
			for (const argv of [
				["discover", "words", "add", "kettle"],
				["discover", "words", "remove", "Lantern"],
			])
				expect(await runWorkspaceCli(daemon.socketPath, argv)).toMatchObject({
					ok: false,
				});
			expect((await api("/api/discover/words")).body.words).toEqual([
				"Lantern",
				"소금빵",
			]);

			// one post whole, by an id of the list
			const listed = (await runWorkspaceCli(daemon.socketPath, [
				"discover",
				"browse",
				"--platform",
				"x",
			])) as unknown as { rows: BrowseRow[] };
			const post = (await runWorkspaceCli(daemon.socketPath, [
				"discover",
				"post",
				listed.rows[0]?.id as string,
			])) as unknown as { ok: boolean; post: BrowseRow & { text: string } };
			expect([post.ok, post.post.id, post.post.text]).toEqual([
				true,
				listed.rows[0]?.id as string,
				"a made-up post\nwith a second line",
			]);
			expect(JSON.stringify(post)).not.toContain("a-topic-of-the-reading");
			expect(
				await runWorkspaceCli(daemon.socketPath, [
					"discover",
					"post",
					"youtube:fixture9999",
				]),
			).toMatchObject({ ok: false });

			// a video's own conversation has it too
			const open = daemon.projects.list()[0];
			if (!open) throw new Error("no project is open");
			const own = (await runProductionCli(
				open,
				daemon.socketPath,
				["discover", "browse", "--follow"],
				undefined,
				undefined,
				undefined,
				true,
			)) as unknown as { ok: boolean; total: number };
			expect([own.ok, own.total]).toEqual([true, 1]);
		} finally {
			if (savedDataDir === undefined) delete process.env.FISHCUT_DATA_DIR;
			else process.env.FISHCUT_DATA_DIR = savedDataDir;
		}
	}, 60_000);
});

// last: the clock moves on and the daemon's own reads then write
describe("API data past its 30 days", () => {
	test("is not answered, and the read still changes nothing", async () => {
		expect(rowOf((await browse("?limit=100")).rows, shortId(3))).toMatchObject({
			title: "a title from the API",
			reaction: { count: 777, external: false, source: "youtube-data-api" },
		});
		setSystemTime(new Date(Date.now() + 2 * DAY));
		try {
			const before = fingerprint(dataDir);
			const found = await browse("?limit=100");
			const aged = rowOf(found.rows, shortId(3));
			// the dataset's number takes the place of the API's, and says whose it is
			expect(aged.reaction).toMatchObject({
				count: 31,
				external: true,
				source: "Fixture Source",
			});
			expect(aged.title).toBe("dataset words of it");
			expect(found.text).not.toContain("a title from the API");
			expect(fingerprint(dataDir)).toEqual(before);
			expect(readFileSync(store, "utf8")).toContain("a title from the API");
			expect(refreshed).toEqual([]);
			expect(outbound).toEqual([]);
			// the same store through the saved list: it clears the data, writes and reads old data again
			expect((await api("/api/discover/saved")).status).toBe(200);
			expect(readFileSync(store, "utf8")).not.toContain("a title from the API");
			expect(refreshed).toEqual([[short(4)]]);
		} finally {
			setSystemTime();
		}
	});

	test("the temporary candidates past their week are gone from the answer", async () => {
		setSystemTime(new Date(Date.now() + 30 * DAY));
		try {
			const before = fingerprint(dataDir);
			const found = await browse("?limit=100");
			// the searches and their candidates have expired; the followed account's and the datasets' stay
			expect(found.rows.map((r) => r.id)).not.toContain(shortId(2));
			expect(found.rows.map((r) => r.id)).toContain(TOKTOK_ID);
			expect(fingerprint(dataDir)).toEqual(before);
			expect(existsSync(store)).toBe(true);
		} finally {
			setSystemTime();
		}
	});
});
