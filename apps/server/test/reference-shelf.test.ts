// 레퍼런스 보관함 (#2827) on a real daemon: invented projects, publish records and numbers in a temporary data folder.
// No service is called and no real link, account or number is here.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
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
import type { ShelfEntry } from "@fishcut/core/discovery/shelf";
import {
	createAsset,
	createDocument,
	serializeDocument,
	type VideoDocument,
} from "@fishcut/core/document";
import { createDefaultKinds } from "@fishcut/core/kinds";
import {
	MemoryVault,
	Publisher,
	type PublishRecord,
} from "@fishcut/core/publishing";
import { Daemon } from "../src/daemon.ts";
import { runProductionCli, runWorkspaceCli } from "../src/pi-production-cli.ts";
import { shelfRoute } from "../src/reference-shelf.ts";

const root = realpathSync(mkdtempSync("/tmp/fc-shelf."));
const dataDir = join(root, "data");
const projectsRoot = join(root, "projects");
const elsewhere = join(root, "elsewhere");

const SHORT = "https://www.youtube.com/shorts/aaaaaaaaaaa";
const REEL = "https://www.instagram.com/reel/Bbbbbbbbbbb/";
const TWEET = "https://x.com/example/status/1000000000000000001";
const TIKTOK = "https://www.tiktok.com/@example/video/123456";
const LINKEDIN = "https://www.linkedin.com/posts/example-made-up-7";
const FACEBOOK = "https://www.facebook.com/watch?v=123";
const REDDIT = "https://www.reddit.com/r/example/comments/abc/made_up";

const ago = (days: number) =>
	new Date(Date.now() - days * 86_400_000).toISOString();

const kinds = createDefaultKinds();
interface Made {
	dir: string;
	doc: VideoDocument;
}
function project(
	dir: string,
	name: string,
	links: readonly { url: string; title?: string; channel?: string }[],
): Made {
	mkdirSync(join(dir, "media"), { recursive: true });
	const doc: VideoDocument = {
		...createDocument({
			name,
			canvas: { width: 540, height: 960, fps: { num: 30, den: 1 } },
		}),
		assets: links.map((link, i) =>
			createAsset(kinds, {
				id: `ref${i}`,
				kind: "reference",
				source: {
					root: "project",
					path: `media/ref${i}.mp4`,
					sha256: "a".repeat(64),
				},
				props: {
					duration_us: 1_000_000,
					width: 540,
					height: 960,
					has_audio: false,
					source_url: link.url,
					...(link.title ? { title: link.title } : {}),
					...(link.channel ? { channel: link.channel } : {}),
				},
			}),
		),
	};
	writeFileSync(join(dir, "document.json"), serializeDocument(doc));
	return { dir, doc };
}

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

let daemon: Daemon;
let token = "";
let original: Made;
let edition: Made;
const savedKeyStore = process.env.FISHCUT_KEY_STORE;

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

const shelf = async () => {
	const answer = await api("/api/discover/shelf");
	expect(answer.status).toBe(200);
	return {
		text: answer.text,
		entries: answer.body.entries as ShelfEntry[],
	};
};
const entryOf = (entries: readonly ShelfEntry[], url: string) => {
	const entry = entries.find((e) => e.url === url);
	if (!entry) throw new Error(`no entry for ${url}`);
	return entry;
};

beforeAll(async () => {
	process.env.FISHCUT_KEY_STORE = "memory";
	mkdirSync(projectsRoot, { recursive: true });
	original = project(join(projectsRoot, "a"), "original video", [
		{ url: SHORT, title: "a made-up short", channel: "a made-up channel" },
		{ url: "https://twitter.com/example/status/1000000000000000001?s=20" },
	]);
	edition = project(join(projectsRoot, "a-edition"), "the edition", []);
	const removed = project(join(projectsRoot, "removed"), "taken off", [
		{ url: REEL },
	]);
	project(join(projectsRoot, "draft"), "not posted", [{ url: REEL }]);
	const analysis = project(join(projectsRoot, "analysis"), "analysis", [
		{ url: TIKTOK },
	]);
	const withheld = project(join(elsewhere, "withheld"), "withheld channel", [
		{ url: SHORT },
	]);
	const kept = project(join(elsewhere, "kept"), "disconnected channel", [
		{ url: FACEBOOK },
	]);
	const failed = project(join(elsewhere, "failed"), "a failed send", [
		{ url: REDDIT },
	]);
	project(join(elsewhere, "unrecorded"), "not on the list", [
		{ url: LINKEDIN },
	]);
	mkdirSync(join(elsewhere, "broken"), { recursive: true });
	writeFileSync(join(elsewhere, "broken", "document.json"), "{ not json");

	// publish records and channels, written before the daemon starts
	const publisher = new Publisher({
		dir: join(dataDir, "publishing"),
		vault: new MemoryVault(),
	});
	const channel = (id: string, platform: "instagram" | "youtube") => ({
		id,
		platform,
		name: `channel ${id}`,
		account: { id: `account-${id}`, title: `account ${id}` },
		createdAt: ago(100),
	});
	for (const c of [
		channel("ig", "instagram"),
		channel("yt-off", "youtube"),
		channel("gone", "instagram"),
	])
		publisher.store.saveChannel(c);
	const post = (
		id: string,
		folder: string,
		extra: Partial<PublishRecord> = {},
		views?: number,
	) => {
		publisher.store.saveRecord({
			id,
			project: folder,
			channelId: "ig",
			platform: "instagram",
			filename: "x.mp4",
			sha256: id,
			bytes: 1,
			title: `post ${id}`,
			privacy: "public",
			postId: `p-${id}`,
			status: "complete",
			approval: "a",
			createdAt: ago(10),
			...extra,
		});
		if (views !== undefined)
			publisher.store.saveSnapshot({
				recordId: id,
				platform: extra.platform ?? "instagram",
				fetchedAt: ago(1),
				values: { views },
				gaps: [],
			});
	};
	post(
		"original",
		original.dir,
		{ title: "first upload", createdAt: ago(12) },
		100,
	);
	post("again", edition.dir, { title: "the better upload" }, 140);
	post("private", removed.dir, { privacy: "private" }, 3);
	post(
		"withheld",
		withheld.dir,
		{ channelId: "yt-off", platform: "youtube" },
		7,
	);
	post("disconnected", kept.dir, { channelId: "gone" }, 5);
	post("failed", failed.dir, { status: "failed", postId: "p-none" });
	post("missing", join(elsewhere, "missing"), {}, 1);
	post("broken", join(elsewhere, "broken"), {}, 1);
	publisher.store.recordEdition(original.dir, edition.dir);
	const gone = publisher.store.findChannel("gone");
	if (!gone) throw new Error("no channel");
	publisher.store.preserveChannelData(gone);
	publisher.store.removeChannel("gone");

	writeFileSync(
		join(dataDir, "project-analysis.json"),
		JSON.stringify({
			schema: "fishcut.project-analysis",
			projects: [
				{
					id: analysis.doc.id,
					path: analysis.dir,
					url: TIKTOK,
					video_id: "tiktok:123456",
					skill: null,
				},
			],
		}),
	);

	daemon = new Daemon({
		dataDir,
		projectsRoot,
		socket: join(root, "d.sock"),
		publicUrl: "https://fishcut.example.ts.net",
		gitSha: "test",
		channelSync: { auto: false },
	});
	await daemon.start();
	token = JSON.parse(readFileSync(join(dataDir, "daemon.json"), "utf8")).token;
	const open = daemon.projects.list().find((p) => p.dir === removed.dir);
	if (!open) throw new Error("the project was not opened at start");
	expect((await api(`/api/projects/${open.id}/close`, {})).status).toBe(200);

	// a saved candidate with a download place: the answer must not carry the folder
	const imported = await api("/api/discover/import", {
		url: SHORT,
		user_notes: "first cut at 0.8s",
	});
	const id = encodeURIComponent(imported.body.candidate.id);
	expect((await api(`/api/discover/candidates/${id}/save`, {})).status).toBe(
		200,
	);
	const linked = await api("/api/discover/link", { project: original.dir });
	expect(linked.body.linked).toHaveLength(1);
});

afterAll(async () => {
	await daemon.stop();
	rmSync(root, { recursive: true, force: true });
	if (savedKeyStore === undefined) delete process.env.FISHCUT_KEY_STORE;
	else process.env.FISHCUT_KEY_STORE = savedKeyStore;
});

describe("GET /api/discover/shelf", () => {
	// first, so that what the very first read writes is seen too. Nothing here is old enough for the 30-day rule to drop
	test("a read changes no file of the data folder or of a project", async () => {
		const before = fingerprint(root);
		expect(Object.keys(before).length).toBeGreaterThan(20);
		await shelf();
		expect(fingerprint(root)).toEqual(before);
	});

	test("the saved candidate and the references of open and recorded projects, with what was made", async () => {
		const { entries } = await shelf();
		// the analysis project, the unrecorded folder, and the folders that are gone or broken give nothing
		expect(entries.map((e) => e.url).sort()).toEqual(
			[SHORT, REEL, TWEET, FACEBOOK, REDDIT].sort(),
		);

		const short = entryOf(entries, SHORT);
		expect(short).toMatchObject({
			id: "youtube:aaaaaaaaaaa",
			platform: "youtube",
			title: "a made-up short",
			creator: "a made-up channel",
		});
		expect(short.candidate?.user_notes).toBe("first cut at 0.8s");
		expect(short.candidate).not.toHaveProperty("downloads");
		// the earlier of the save (just now) and the folder of the first project
		expect(short.added_at).toBe(statSync(original.dir).birthtime.toISOString());
		const openOriginal = daemon.projects
			.list()
			.find((p) => p.dir === original.dir);
		const openEdition = daemon.projects
			.list()
			.find((p) => p.dir === edition.dir);
		expect(short.preview).toEqual({
			kind: "video",
			url: `/api/projects/${openOriginal?.id}/media/ref0`,
		});
		// the 새 판 and its original are one video, the two numbers added
		expect(short.made).toHaveLength(2);
		expect(short.made[0]).toMatchObject({
			title: "the better upload",
			posted: true,
			views: 240,
			// the video's id is its first post's
			post: "instagram:p-original",
		});
		expect([openOriginal?.id, openEdition?.id]).toContain(
			short.made[0]?.project_id as string,
		);
		// only on a channel whose numbers are withheld: posted, no number, the project's name, no id (not open)
		expect(short.made[1]).toEqual({
			key: short.made[1]?.key as string,
			title: "withheld channel",
			posted: true,
		});
		expect(short.made[1]?.key).not.toBe(short.made[0]?.key);

		// the two spellings of the X link are one, and the same video was made from both references
		const tweet = entryOf(entries, TWEET);
		expect(tweet.platform).toBe("x");
		expect(tweet.id).toMatch(/^link:[0-9a-f]{16}$/);
		expect(tweet.made.map((m) => m.views)).toEqual([240]);
		expect(tweet.made[0]?.key).toBe(short.made[0]?.key as string);

		// taken off the list: still read through its record; private only. The open one is not posted.
		const reel = entryOf(entries, REEL);
		expect(reel.made).toEqual([
			{ key: reel.made[0]?.key as string, title: "post private", posted: true },
			{
				key: reel.made[1]?.key as string,
				project_id: expect.any(String),
				title: "not posted",
				posted: false,
			},
		]);

		// a disconnected channel's kept record still says it was posted; a failed send does not
		expect(entryOf(entries, FACEBOOK).made).toEqual([
			{
				key: expect.any(String),
				title: "disconnected channel",
				posted: true,
			},
		]);
		expect(entryOf(entries, REDDIT).made).toEqual([
			{ key: expect.any(String), title: "a failed send", posted: false },
		]);
	});

	test("no folder path is anywhere in the answer", async () => {
		const { text } = await shelf();
		expect(text).not.toContain(root);
		expect(text).not.toContain(root.replace("/private", ""));
		expect(text).not.toContain("project_dir");
		// what would put one there is in the store
		expect((await api("/api/discover/saved")).text).toContain(original.dir);
	});

	test("a chat on this computer reads it through the CLI, with nothing of this computer's folders", async () => {
		const savedDataDir = process.env.FISHCUT_DATA_DIR;
		// the CLI the chat starts must not look at the developer's own data folder
		process.env.FISHCUT_DATA_DIR = dataDir;
		try {
			const got = (await runWorkspaceCli(daemon.socketPath, [
				"discover",
				"shelf",
				"--platform",
				"youtube",
			])) as unknown as { ok: boolean; total: number; entries: ShelfEntry[] };
			expect([got.ok, got.total]).toEqual([true, 1]);
			expect(got.entries[0]).toMatchObject({
				url: SHORT,
				title: "a made-up short",
				notes: "first cut at 0.8s",
				made: [{ views: 240 }, { title: "withheld channel" }],
			});
			const said = JSON.stringify(got);
			expect(said).not.toContain(root.replace("/private", ""));
			expect(said).not.toContain("preview");
			expect(said).not.toContain("/api/");

			// a video's own conversation has it too: the CLI is then given that project
			const open = daemon.projects.list().find((p) => p.dir === original.dir);
			if (!open) throw new Error("the original is not open");
			const own = (await runProductionCli(
				open,
				daemon.socketPath,
				["discover", "shelf", "--state", "posted"],
				undefined,
				undefined,
				undefined,
				true,
			)) as unknown as { ok: boolean; total: number };
			expect([own.ok, own.total]).toEqual([true, 4]);
		} finally {
			if (savedDataDir === undefined) delete process.env.FISHCUT_DATA_DIR;
			else process.env.FISHCUT_DATA_DIR = savedDataDir;
		}
	}, 60_000);

	test("this computer's window reads it; another device and the remote address do not", async () => {
		const ask = async (headers: Record<string, string>) => {
			const response = await fetch(`${daemon.url}/api/discover/shelf`, {
				headers,
			});
			const body = (await response.json()) as { error?: { code: string } };
			return [response.status, body.error?.code];
		};
		const window = { authorization: `Bearer ${token}` };
		expect(await ask(window)).toEqual([200, undefined]);
		for (const headers of <Record<string, string>[]>[
			{ ...window, "x-forwarded-for": "100.64.0.2" },
			{ ...window, host: "fishcut.example.ts.net" },
			{
				host: "fishcut.example.ts.net",
				"tailscale-user-login": "owner@example.com",
			},
		])
			expect(await ask(headers)).toEqual([403, "remote_route_forbidden"]);
	});

	test("the route refuses by itself too, before it reads anything", () => {
		for (const from of [
			{ socket: false, remote: true, thisComputer: false },
			{ socket: false, remote: false, thisComputer: false },
		])
			expect(() =>
				shelfRoute(
					"GET",
					["api", "discover", "shelf"],
					undefined as never,
					from,
				),
			).toThrow(/not available on the remote address/);
		expect(
			shelfRoute("GET", ["api", "discover", "saved"], undefined as never, {
				socket: true,
				remote: false,
				thisComputer: true,
			}),
		).toBeUndefined();
	});
});
