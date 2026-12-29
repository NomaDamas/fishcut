// GET /api/publishing/captions (#2865): the caption lines of the project a post was published from, on a publisher with
// saved state, invented posts and projects in a temporary folder, and who may ask a running daemon for them. No service
// is called. The rules of the lines themselves are packages/core/project/caption-lines.test.ts.
import { afterAll, describe, expect, spyOn, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	realpathSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { CommandRunner, createDefaultCommands } from "@fishcut/core/commands";
import {
	createAsset,
	createDocument,
	createSegment,
	createTrack,
	serializeDocument,
	type VideoDocument,
} from "@fishcut/core/document";
import { createDefaultKinds } from "@fishcut/core/kinds";
import {
	KeychainVault,
	MemoryVault,
	Publisher,
	PublishingStore,
} from "@fishcut/core/publishing";
import { Daemon } from "../src/daemon.ts";
import type { ApiError } from "../src/errors.ts";
import { ProjectRegistry } from "../src/projects.ts";
import { postCaptionsRoute } from "../src/publishing/post-captions.ts";

const root = realpathSync(mkdtempSync(join("/tmp", "fc-captions.")));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const kinds = createDefaultKinds();
const AT = new Date(Date.now() - 2 * 86_400_000).toISOString();

/** A 20 second video: a title over all of it and `words` on the 자막 track, a second each. */
function document(name: string, ...words: string[]): VideoDocument {
	const texts = ["title", ...words];
	const segment = (i: number, at_us: number, duration_us: number) =>
		createSegment(kinds, {
			id: `s${i}`,
			kind: "text",
			asset_id: `a${i}`,
			at_us,
			duration_us,
		});
	return {
		...createDocument({ name }),
		tracks: [
			createTrack({
				id: "t",
				type: "visual",
				layer: 1,
				segments: [segment(0, 0, 20_000_000)],
			}),
			createTrack({
				id: "c",
				type: "visual",
				layer: 2,
				name: "자막",
				segments: words.map((_, i) => segment(i + 1, i * 1_000_000, 1_000_000)),
			}),
		],
		assets: texts.map((text, i) =>
			createAsset(kinds, { id: `a${i}`, kind: "text", props: { text } }),
		),
	};
}

/** A project folder holding `content` as its document. */
function folder(name: string, content: string): string {
	const dir = join(root, "videos", name);
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, "document.json"), content);
	return dir;
}

const WORDS = folder(
	"words",
	serializeDocument(document("words", "would you", "open it?")),
);
/** As long as WORDS, with a title and no caption. */
const SILENT = folder("silent", serializeDocument(document("silent")));
const BROKEN = folder("broken", "{ not json");
const OPEN = folder(
	"open",
	serializeDocument(document("open", "as the daemon holds it")),
);

/** Instagram posts by number: the folder each was published from ("" is none) and its length. */
const POSTS = [
	[1, WORDS, 20],
	[2, WORDS, 31],
	[3, SILENT, 20],
	[4, BROKEN, 20],
	[5, join(root, "videos", "moved-away"), 20],
	[6, "", 20],
	[7, OPEN, 20],
	[8, WORDS, undefined],
	[9, SILENT, 31],
] as const;

function save(store: PublishingStore): void {
	store.saveChannel({
		id: "ig",
		platform: "instagram",
		name: "Small Harbor",
		createdAt: AT,
	});
	for (const [n, project] of POSTS)
		store.saveRecord({
			id: `record-${n}`,
			project,
			channelId: "ig",
			platform: "instagram",
			filename: "x.mp4",
			sha256: `${n}`,
			bytes: 1,
			title: `sample ${n}`,
			privacy: "public",
			postId: `v${n}`,
			url: `https://www.instagram.com/reel/v${n}/`,
			status: "complete",
			approval: "a",
			createdAt: AT,
		});
	store.saveChannelAnalysis({
		version: 1,
		channels: [
			{
				channelId: "ig",
				videos: POSTS.map(([n, , durationSeconds]) => ({
					id: `instagram:v${n}`,
					platform: "instagram" as const,
					videoId: `v${n}`,
					channelId: "ig",
					title: `sample ${n}`,
					publishedAt: AT,
					seenAt: AT,
					observations: [],
					retention: [],
					...(durationSeconds === undefined ? {} : { durationSeconds }),
				})),
				stats: [],
				errors: [],
			},
		],
		unmapped: [],
	});
}

function world() {
	const publisher = new Publisher({
		dir: join(mkdtempSync(join(root, "data.")), "publishing"),
		vault: new MemoryVault(),
	});
	save(publisher.store);
	const projects = new ProjectRegistry(
		new CommandRunner(createDefaultKinds(), createDefaultCommands()),
	);
	const ask = (posts: readonly string[], thisComputer = true) =>
		postCaptionsRoute(
			"GET",
			["api", "publishing", "captions"],
			new URLSearchParams(posts.map((post) => ["post", post])),
			publisher,
			projects,
			thisComputer,
		);
	const answer = (n: number) => ask([`instagram:v${n}`]);
	return { publisher, projects, ask, answer };
}

/** Every file and folder with its size and time. */
const tree = (dir: string): string[] =>
	readdirSync(dir, { recursive: true })
		.map(String)
		.sort()
		.map((f) => {
			const s = statSync(join(dir, f));
			return `${f} ${s.size} ${s.mtimeMs}`;
		});

const LINES = [
	{ start_seconds: 0, end_seconds: 1, text: "would you" },
	{ start_seconds: 1, end_seconds: 2, text: "open it?" },
];

describe("GET /api/publishing/captions", () => {
	test("gives a post's caption lines with their seconds, by its id or its address", () => {
		const { ask } = world();
		for (const post of ["instagram:v1", "https://www.instagram.com/reel/v1/"])
			expect(ask([post])).toEqual({
				ok: true,
				post: "instagram:v1",
				lines: LINES,
				project_seconds: 20,
			});
	});

	test("tells the reasons for no lines apart", () => {
		const { answer } = world();
		for (const [n, none] of [
			[2, "length_differs"],
			[3, "no_text_segments"],
			[4, "project_unreadable"],
			[5, "project_unreadable"],
			[6, "not_published_from_a_fishcut_project"],
			[8, "post_length_unknown"],
			[9, "length_differs"],
		] as const)
			expect(answer(n)).toEqual({
				ok: true,
				post: `instagram:v${n}`,
				none,
				...(none === "no_text_segments" ? { project_seconds: 20 } : {}),
			});
	});

	// the metrics model reads every record, observation and analysis row: a screen asks for each card
	test("builds the metrics once for one post", () => {
		const { publisher, answer } = world();
		const built = spyOn(publisher.store, "channelAnalysis");
		expect(answer(1)).toMatchObject({ lines: LINES });
		expect(built).toHaveBeenCalledTimes(1);
		built.mockRestore();
	});

	test("opens no project, writes nothing and names no folder", () => {
		const { projects, answer } = world();
		const before = tree(join(root, "videos"));
		const got = POSTS.map(([n]) => answer(n));
		expect(projects.list()).toEqual([]);
		expect(tree(join(root, "videos"))).toEqual(before);
		expect(JSON.stringify(got)).not.toContain(root);
	});

	test("reads an open project's document as it is in the daemon", () => {
		const { projects, answer } = world();
		projects.open(OPEN, {});
		writeFileSync(
			join(OPEN, "document.json"),
			serializeDocument(document("open", "changed behind the daemon")),
		);
		expect(answer(7)).toMatchObject({
			lines: [{ text: "as the daemon holds it" }],
		});
		expect(projects.list()).toHaveLength(1);
	});

	test("is this computer's only, and needs one post that the metrics hold", () => {
		const { ask } = world();
		const status = (run: () => unknown) => {
			try {
				run();
			} catch (error) {
				return `${(error as ApiError).status} ${(error as ApiError).body.code}`;
			}
			return "not refused";
		};
		expect(status(() => ask(["instagram:v1"], false))).toBe(
			"403 remote_route_forbidden",
		);
		expect(status(() => ask([]))).toBe("400 bad_params");
		expect(status(() => ask(["instagram:v1", "instagram:v2"]))).toBe(
			"400 bad_params",
		);
		expect(status(() => ask(["instagram:v99"]))).toBe("404 no_post");
	});
});

test("a running daemon gives the lines to the socket and a window of this computer, and to no other caller", async () => {
	const origin = "https://fishcut.example.ts.net";
	const home = mkdtempSync(join(root, "d."));
	const web = join(home, "web");
	mkdirSync(web);
	writeFileSync(join(web, "index.html"), "<!doctype html>");
	const daemon = new Daemon({
		dataDir: join(home, "data"),
		projectsRoot: join(home, "projects"),
		socket: join(home, "s"),
		webDir: web,
		publicUrl: origin,
		gitSha: "test",
		channelSync: { auto: false },
	});
	// the daemon looks for each channel's token: none, without asking this computer's keychain
	const vault = [
		spyOn(KeychainVault.prototype, "get").mockReturnValue(undefined),
		spyOn(KeychainVault.prototype, "has").mockReturnValue(false),
		spyOn(KeychainVault.prototype, "hasAsync").mockResolvedValue(false),
	];
	daemon.start();
	try {
		save(new PublishingStore(join(daemon.dataDir, "publishing")));
		const launched = await fetch(daemon.launchUrl, { redirect: "manual" });
		const cookie = launched.headers.get("set-cookie")?.split(";")[0] ?? "";
		const path = "/api/publishing/captions?post=instagram%3Av1";
		const ask = async (url: string, init: RequestInit & { unix?: string }) => {
			const res = await fetch(url, init);
			const text = await res.text();
			expect(text).not.toContain(root);
			const body = JSON.parse(text) as {
				lines?: unknown;
				error?: { code: string };
			};
			return [res.status, body.lines ?? body.error?.code];
		};
		const fromWindow = (more: Record<string, string> = {}) =>
			ask(`${daemon.url}${path}`, {
				headers: { cookie, origin: daemon.url, ...more },
			});
		expect(
			await ask(`http://localhost${path}`, { unix: daemon.socketPath }),
		).toEqual([200, LINES]);
		expect(await fromWindow()).toEqual([200, LINES]);
		// a proxy on the loopback address, as a phone's or a forwarder's request would come
		expect(await fromWindow({ "x-forwarded-for": "100.64.0.2" })).toEqual([
			403,
			"remote_route_forbidden",
		]);
		// the remote address, with and without the name Tailscale Serve puts on a tailnet user's request
		const headers = { host: new URL(origin).host, origin };
		for (const who of [
			new Headers(headers),
			new Headers({ ...headers, "tailscale-user-login": "a@example.com" }),
		])
			expect(await ask(`${daemon.url}${path}`, { headers: who })).toEqual([
				403,
				"remote_route_forbidden",
			]);
	} finally {
		await daemon.stop();
		for (const spy of vault) spy.mockRestore();
	}
}, 30_000);
