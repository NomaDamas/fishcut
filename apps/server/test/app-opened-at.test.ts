// #2656: the home's 이어서 만들기 줄 (and the phone's home) puts first the videos a person opened in the app. The daemon
// tells that from where the request came in: a window (its session cookie) and the page on the remote address are a
// person; the Unix socket (the CLI, the terminal chat, the daemon's own production tools) and a program with the daemon
// token are not. The time is `app_opened_at`, apart from `opened_at`, which every open still moves; it stays in
// `open-projects.json`, and a daemon that starts again only puts it back.
import { afterEach, describe, expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import { syntheticDrafts } from "@fishcut/core/capcut/synthetic-drafts";
import { createDocument, serializeDocument } from "@fishcut/core/document";
import { AgentPermissions } from "../src/agent-gate.ts";
import { Daemon } from "../src/daemon.ts";
import { OPEN_PROJECTS_FILE } from "../src/open-projects.ts";
import { type RouteContext, route } from "../src/routes.ts";
import type { TailnetGrant } from "../src/tailnet-devices.ts";

const ORIGIN = "https://fishcut.example.ts.net";

const roots: string[] = [];
const daemons: Daemon[] = [];
afterEach(async () => {
	for (const d of daemons.splice(0)) await d.stop();
	for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

function root(): string {
	// /tmp is /private/tmp on macOS: the daemon names projects by their physical path
	const r = realpathSync(mkdtempSync(join("/tmp", "fc-app.")));
	roots.push(r);
	return r;
}

function launch(r: string): Daemon {
	mkdirSync(join(r, "web"), { recursive: true });
	writeFileSync(join(r, "web", "index.html"), "<!doctype html>");
	const daemon = new Daemon({
		dataDir: join(r, "data"),
		projectsRoot: join(r, "projects"),
		socket: join(r, "d.sock"),
		webDir: join(r, "web"),
		publicUrl: ORIGIN,
		gitSha: "test",
		channelSync: { auto: false },
	});
	daemons.push(daemon);
	daemon.start();
	return daemon;
}

interface Summary {
	id: string;
	path: string;
	opened_at: string;
	app_opened_at?: string;
}

// biome-ignore lint/suspicious/noExplicitAny: tests read the daemon's JSON
async function answer(res: Response): Promise<any> {
	const body = await res.json();
	if (!res.ok) throw new Error(`${res.status} ${JSON.stringify(body)}`);
	return body;
}

const post = (body: unknown, headers: Record<string, string>): RequestInit => ({
	method: "POST",
	headers: { "content-type": "application/json", ...headers },
	body: JSON.stringify(body),
});

/** The four ways a request reaches the daemon. */
async function callers(daemon: Daemon) {
	const socket = (path: string, body?: unknown) =>
		fetch(`http://localhost${path}`, {
			unix: daemon.socketPath,
			...(body === undefined ? {} : post(body, {})),
		}).then(answer);
	const launched = await fetch(daemon.launchUrl, { redirect: "manual" });
	const cookie = launched.headers.get("set-cookie")?.split(";")[0] ?? "";
	const headers = { cookie, origin: daemon.url };
	const window = (path: string, body?: unknown) =>
		fetch(
			`${daemon.url}${path}`,
			body === undefined ? { headers } : post(body, headers),
		).then(answer);
	const token = JSON.parse(
		readFileSync(join(daemon.dataDir, "daemon.json"), "utf8"),
	).token;
	const program = (path: string, body: unknown) =>
		fetch(
			`${daemon.url}${path}`,
			post(body, { authorization: `Bearer ${token}` }),
		).then(answer);
	/** The page on the remote address, the way Tailscale Serve hands its request to the port; no credential. */
	const remote = (path: string, body: unknown) =>
		fetch(
			`${daemon.url}${path}`,
			post(body, { host: new URL(ORIGIN).host, origin: ORIGIN }),
		).then(answer);
	return { socket, window, program, remote, headers };
}

/** Every open project's summary by folder name, as the list gives it. */
async function listed(
	socket: (path: string) => Promise<{ projects: Summary[] }>,
): Promise<Map<string, Summary>> {
	const { projects } = await socket("/api/projects");
	return new Map(projects.map((p) => [p.path.split("/").at(-1) ?? "", p]));
}

const appTimes = (rows: Map<string, Summary>) =>
	new Map([...rows].map(([name, p]) => [name, p.app_opened_at]));

const file = (r: string) => join(r, "data", OPEN_PROJECTS_FILE);
const kept = (r: string) =>
	JSON.parse(readFileSync(file(r), "utf8")) as {
		projects: { path: string; opened_at: string; app_opened_at?: string }[];
	};

/** Makes the folders through the socket, as `fishcut create` does. */
async function cliProjects(
	r: string,
	socket: (path: string, body: unknown) => Promise<unknown>,
	names: readonly string[],
) {
	for (const name of names)
		await socket("/api/projects/open", {
			path: join(r, "projects", name),
			create: true,
			name,
		});
}

describe("app_opened_at (#2656)", () => {
	test("a window and the remote page count; the CLI and a program with the daemon token do not", async () => {
		const r = root();
		const daemon = launch(r);
		const { socket, window, program, remote } = await callers(daemon);
		const names = ["by-cli", "by-program", "by-window", "by-phone"];
		await cliProjects(r, socket, names);
		const path = (name: string) => join(r, "projects", name);
		for (const p of (await listed(socket)).values())
			expect(p.app_opened_at).toBeUndefined();

		const before = Date.now();
		await window("/api/projects/open", { path: path("by-window") });
		await remote("/api/projects/open", { path: path("by-phone") });
		await program("/api/projects/open", { path: path("by-program") });
		await socket("/api/projects/open", { path: path("by-cli") });

		const rows = await listed(socket);
		for (const name of ["by-window", "by-phone"]) {
			const at = Date.parse(rows.get(name)?.app_opened_at ?? "");
			expect(at, name).toBeGreaterThanOrEqual(before);
		}
		for (const name of ["by-cli", "by-program"]) {
			expect(rows.get(name)?.app_opened_at, name).toBeUndefined();
			// it was still an open: 모든 영상 reads this one and does not change
			expect(
				Date.parse(rows.get(name)?.opened_at ?? ""),
				name,
			).toBeGreaterThanOrEqual(before);
		}
		// a later open from the CLI keeps what the person did
		const person = rows.get("by-window")?.app_opened_at;
		await Bun.sleep(5);
		await socket("/api/projects/open", { path: path("by-window") });
		expect((await listed(socket)).get("by-window")?.app_opened_at).toBe(person);
	});

	test("a new video, a 분석 project and a bundle count when the window makes them, not when the CLI does", async () => {
		const r = root();
		const daemon = launch(r);
		const { socket, window, headers } = await callers(daemon);
		const made = async (
			call: (path: string, body: unknown) => Promise<{ project: Summary }>,
			path: string,
			body: unknown,
		) => (await call(path, body)).project;
		const fromWindow = [
			await made(window, "/api/projects/open", { create: true }),
			await made(window, "/api/projects", { name: "window-route" }),
			await made(window, "/api/projects", {
				analysis: { url: "https://youtu.be/AAAAAAAAAAA" },
			}),
		];
		const fromCli = [
			await made(socket, "/api/projects/open", { create: true, name: "cli" }),
			await made(socket, "/api/projects", { name: "cli-route" }),
			await made(socket, "/api/projects", {
				analysis: { url: "https://youtu.be/BBBBBBBBBBB" },
			}),
		];
		const bundle = join(r, "one.fishcut");
		await socket(`/api/projects/${fromCli[0]?.id}/bundle`, { out: bundle });
		// a bundle is the same document, so the project it came from leaves the list first
		await socket(`/api/projects/${fromCli[0]?.id}/close`, {});
		const imported = await fetch(`${daemon.url}/api/bundles/import`, {
			method: "POST",
			headers: { ...headers, "content-type": "application/octet-stream" },
			body: readFileSync(bundle),
		}).then(answer);
		fromWindow.push(imported.project);
		for (const p of fromWindow) expect(p.app_opened_at, p.path).toBeString();
		for (const p of fromCli) expect(p.app_opened_at, p.path).toBeUndefined();
		// pressing the same link again takes the person back to its 분석 project, which is an open
		const again = await made(window, "/api/projects", {
			analysis: { url: "https://youtu.be/BBBBBBBBBBB" },
		});
		expect(again.id).toBe(fromCli[2]?.id as string);
		expect(again.app_opened_at).toBeString();
	});

	test("a new edition counts when the window makes it, not when the CLI does (#2673)", async () => {
		const r = root();
		const daemon = launch(r);
		const { socket, window } = await callers(daemon);
		const source: Summary = (await socket("/api/projects", { name: "video" }))
			.project;
		await socket(`/api/projects/${source.id}/apply`, {
			commands: [
				{
					type: "text.insert_combo",
					params: { combo_id: "combo.headline", at_us: 0 },
				},
			],
		});
		const edition = async (
			call: (path: string, body: unknown) => Promise<{ project: Summary }>,
		) => (await call(`/api/projects/${source.id}/edition`, {})).project;
		expect((await edition(socket)).app_opened_at).toBeUndefined();
		expect((await edition(window)).app_opened_at).toBeString();
		// making an edition of a video is not opening that video
		const rows = [...(await listed(socket)).values()];
		expect(rows.find((p) => p.id === source.id)?.app_opened_at).toBeUndefined();
		expect(rows.filter((p) => p.app_opened_at)).toHaveLength(1);
	});

	test("the next daemon puts the times back and stamps none", async () => {
		const r = root();
		const first = launch(r);
		const a = await callers(first);
		await cliProjects(r, a.socket, ["one", "two", "never"]);
		await a.window("/api/projects/open", { path: join(r, "projects", "one") });
		await Bun.sleep(5);
		await a.window("/api/projects/open", { path: join(r, "projects", "two") });
		const before = appTimes(await listed(a.socket));
		expect(kept(r).projects.filter((p) => p.app_opened_at)).toHaveLength(2);
		await first.stop();

		const second = launch(r);
		const b = await callers(second);
		const after = await listed(b.socket);
		expect(appTimes(after)).toEqual(before);
		// and the list written at this start still says them
		expect(
			Object.fromEntries(
				kept(r).projects.map((p) => [
					p.path.split("/").at(-1),
					p.app_opened_at,
				]),
			),
		).toEqual(Object.fromEntries(before));
		expect("app_opened_at" in (after.get("never") as Summary)).toBe(false);
	});

	test("a list from before the field reads as it did", async () => {
		const r = root();
		const dirs = ["old-a", "old-b"].map((name) => {
			const dir = join(r, "elsewhere", name);
			mkdirSync(dir, { recursive: true });
			writeFileSync(
				join(dir, "document.json"),
				serializeDocument(createDocument({ name })),
			);
			return dir;
		});
		mkdirSync(join(r, "data"), { recursive: true, mode: 0o700 });
		const entries = dirs.map((path, i) => ({
			path,
			opened_at: `2026-12-0${i + 1}T00:00:00.000Z`,
		}));
		writeFileSync(
			file(r),
			JSON.stringify({
				schema: "fishcut.open-projects",
				projects: entries,
				removed: [],
			}),
		);
		const { socket } = await callers(launch(r));
		const rows = await listed(socket);
		expect([...rows.values()].map((p) => [p.path, p.opened_at])).toEqual(
			entries.map((e) => [e.path, e.opened_at]),
		);
		for (const p of rows.values()) expect("app_opened_at" in p).toBe(false);
		expect(kept(r).projects).toEqual(entries);
	});

	test("a version opened in the window counts the video, also after a restart", async () => {
		const r = root();
		const draft = join(r, "CapCut", "com.lveditor.draft", "version-a");
		for (const [rel, text] of Object.entries(syntheticDrafts())) {
			if (!rel.startsWith("synthetic-basic/")) continue;
			const target = join(draft, rel.slice("synthetic-basic/".length));
			mkdirSync(join(target, ".."), { recursive: true });
			writeFileSync(target, text);
		}
		const dir = join(r, "projects", "video");
		mkdirSync(dir, { recursive: true });
		writeFileSync(
			join(dir, "document.json"),
			serializeDocument({
				...createDocument({ name: "video" }),
				draft_links: [
					{
						path: draft,
						name: "linked",
						linked_at: "2026-12-16T00:00:00.000Z",
						sounds: [],
					},
				],
			}),
		);
		const first = launch(r);
		const a = await callers(first);
		const video = (await listed(a.socket)).get("video") as Summary;
		const { versions } = await a.socket(`/api/projects/${video.id}/versions`);
		const open = `/api/projects/${video.id}/versions/${versions[0].id}/open`;
		await a.socket(open, {});
		expect(
			(await listed(a.socket)).get("video")?.app_opened_at,
		).toBeUndefined();
		const version = (await a.window(open, {})).project as Summary;
		expect(version.app_opened_at).toBeString();
		const time = (await listed(a.socket)).get("video")?.app_opened_at;
		expect(time).toBe(version.app_opened_at as string);
		await first.stop();

		const b = await callers(launch(r));
		expect((await listed(b.socket)).get("video")?.app_opened_at).toBe(
			time as string,
		);
	});

	test("a project Pi makes counts when a window or a phone asked for it, not the terminal chat", async () => {
		const r = root();
		const daemon = launch(r);
		const permissions = new AgentPermissions(daemon.dataDir);
		/** A turn that makes one project, as the model would with `project_create`. */
		const ctx = {
			projects: daemon.projects,
			jobs: { dataDir: daemon.dataDir },
			projectsRoot: () => join(r, "projects"),
			agent: () => ({
				// what a caller on this computer is told beside the answer (#2572)
				permissions,
				ownsTurn: () => false,
				prompt: async (
					_id: string,
					prompt: { text: string },
					tools: ToolDefinition[],
				) => {
					const create = tools.find((t) => t.name === "project_create");
					await create?.execute(
						"call",
						{ name: prompt.text },
						undefined,
						undefined,
						undefined as never,
					);
					return { messages: [], running: false, models: [] };
				},
			}),
		} as unknown as RouteContext;
		const ask = async (
			text: string,
			...how: [
				local: boolean,
				remote: boolean,
				thisComputer: boolean,
				grant?: TailnetGrant,
			]
		) => {
			// a phone's conversation is one it started: the default one is this Mac's (#2520)
			const url =
				"http://127.0.0.1/api/agent/workspace/prompt?conversation=00000000-0000-4000-8000-000000000000";
			const res = await route(
				new Request(url, post({ text }, {})),
				ctx,
				...how,
			);
			expect(res.status).toBe(200);
		};
		// a tailnet device the Mac allowed, as daemon.ts hands its request on
		const grant = {
			access: new AbortController().signal,
			check: () => {},
		} as unknown as TailnetGrant;
		await ask("from-terminal", true, false, true);
		await ask("from-window", false, false, true);
		await ask("from-tailnet-phone", false, true, false, grant);
		const rows = daemon.projects.list();
		const byName = (name: string) => rows.find((p) => p.doc.name === name);
		expect(byName("from-terminal")?.appOpenedAt).toBeUndefined();
		expect(byName("from-window")?.appOpenedAt).toBeInstanceOf(Date);
		expect(byName("from-tailnet-phone")?.appOpenedAt).toBeInstanceOf(Date);
		expect(
			kept(r).projects.filter((p) => p.app_opened_at !== undefined),
		).toHaveLength(2);
	});
});
