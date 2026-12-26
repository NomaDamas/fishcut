// 영상 버전 (#2205): which linked CapCut drafts are versions (there now, directly in a drafts folder), the order, whose
// cover counts (a copied draft carries the cover of the draft it came from), the daemon's list and pictures, and that no
// byte of a draft folder is written. The drawn picture needs the Electron binary and the pinned ffmpeg.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	statSync,
	symlinkSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { syntheticDrafts } from "@fishcut/core/capcut/synthetic-drafts";
import { createDocument, serializeDocument } from "@fishcut/core/document";
import { FFMPEG } from "@fishcut/core/ffmpeg";
import { Daemon } from "../src/daemon.ts";
import { findElectron } from "../src/export/electron.ts";
import { openDraftProject } from "../src/project.ts";
import type { ProjectVersion } from "../src/project-versions.ts";
import { remoteRoute } from "../src/remote-access.ts";
import { type RouteContext, route } from "../src/routes.ts";

let electron: string | undefined;
try {
	electron = findElectron();
} catch (e) {
	// FISHCUT_E2E_REQUIRE=1 (the Proof): a missing program fails the run instead of skipping it
	if (process.env.FISHCUT_E2E_REQUIRE === "1") throw e;
}
const canDraw = electron !== undefined && existsSync(FFMPEG);
const SLOW = 90_000;

let root: string;
let drafts: string;
let daemon: Daemon;

const jpeg = (fill: number) =>
	Buffer.concat([
		Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
		Buffer.alloc(64, fill),
	]);

/** A draft folder changed `at` seconds after a fixed time, with a cover when given. */
function draft(name: string, at: number, cover?: Buffer, dir = drafts): string {
	const path = join(dir, name);
	mkdirSync(path, { recursive: true });
	writeFileSync(join(path, "draft_info.json"), "{}");
	utimesSync(
		join(path, "draft_info.json"),
		1_700_000_000 + at,
		1_700_000_000 + at,
	);
	if (cover) writeFileSync(join(path, "draft_cover.jpg"), cover);
	return path;
}

/** Opens a project whose empty document is linked to these drafts, and returns its id. */
function video(name: string, links: readonly string[]): string {
	const dir = join(root, "videos", name);
	mkdirSync(dir, { recursive: true });
	writeFileSync(
		join(dir, "document.json"),
		serializeDocument({
			...createDocument({ name }),
			draft_links: links.map((path) => ({
				path,
				name: "linked",
				linked_at: "2026-12-16T00:00:00.000Z",
				sounds: [],
			})),
		}),
	);
	return daemon.projects.open(dir, {}).project.id;
}

// biome-ignore lint/suspicious/noExplicitAny: tests read the daemon's JSON
const json = async (path: string): Promise<any> =>
	(await fetch(`http://localhost${path}`, { unix: daemon.socketPath })).json();
const versionsOf = async (id: string): Promise<ProjectVersion[]> =>
	(await json(`/api/projects/${id}/versions`)).versions;

/** Every file of a folder with its bytes' length and time. */
const tree = (dir: string): string[] =>
	readdirSync(dir, { recursive: true })
		.map(String)
		.sort()
		.map((f) => {
			const s = statSync(join(dir, f));
			return `${f} ${s.size} ${s.mtimeMs}`;
		});

beforeAll(async () => {
	root = realpathSync(mkdtempSync(join(tmpdir(), "fcver.")));
	drafts = join(root, "CapCut", "com.lveditor.draft");
	mkdirSync(drafts, { recursive: true });
	daemon = new Daemon({ dataDir: join(root, "data"), port: 0 });
	await daemon.start();
});
afterAll(async () => {
	await daemon.stop();
	rmSync(root, { recursive: true, force: true });
});

// covers(command): video-versions
describe("which drafts are versions", () => {
	test("the linked drafts that are in the drafts folder now, the last changed first", async () => {
		const old = draft("ver-old", 1, jpeg(1));
		const recent = draft("ver-new", 9, jpeg(2));
		const work = draft("work", 5, jpeg(3), join(root, "elsewhere"));
		const gone = join(drafts, "ver-gone");
		const id = video("filter", [old, gone, work, recent]);
		const list = await versionsOf(id);
		expect(list.map((v) => v.name)).toEqual(["ver-new", "ver-old"]);
		expect(list[0]?.changed_at).toBe(new Date(1_700_000_009_000).toISOString());
		expect((await json(`/api/projects/${id}`)).project.versions).toBe(2);
		rmSync(old, { recursive: true });
		expect((await versionsOf(id)).map((v) => v.name)).toEqual(["ver-new"]);
	});

	test("a video with no linked draft has none", async () => {
		const id = video("none", []);
		expect(await versionsOf(id)).toEqual([]);
		expect((await json(`/api/projects/${id}`)).project.versions).toBe(0);
	});
});

describe("the picture", () => {
	const get = (path: string) =>
		fetch(`http://localhost${path}`, { unix: daemon.socketPath });

	test("a cover of its own is served as it is, and is the card's picture of an empty document", async () => {
		const cover = jpeg(7);
		const id = video("own", [
			draft("own-a", 2, cover),
			draft("own-b", 1, jpeg(8)),
		]);
		const [a, b] = await versionsOf(id);
		expect([a?.picture, b?.picture]).toEqual(["cover", "cover"]);
		const r = await get(a?.picture_url ?? "");
		expect(r.headers.get("content-type")).toBe("image/jpeg");
		expect(Buffer.from(await r.arrayBuffer()).equals(cover)).toBe(true);
		const card = await get(`/api/projects/${id}/poster`);
		expect(Buffer.from(await card.arrayBuffer()).equals(cover)).toBe(true);
	});

	test("a cover another version also has, or none, is not shown; a draft that cannot be read has no picture", async () => {
		const id = video("copied", [
			draft("cp-a", 4, jpeg(5)),
			draft("cp-b", 3, jpeg(5)),
			draft("cp-c", 2, jpeg(6)),
			draft("cp-d", 1),
		]);
		const list = await versionsOf(id);
		expect(list.map((v) => v.picture)).toEqual([
			"drawn",
			"drawn",
			"cover",
			"drawn",
		]);
		const r = await get(list[0]?.picture_url ?? "");
		expect(r.status).toBe(200);
		expect(await r.json()).toMatchObject({
			poster: false,
			reason: "unreadable",
		});
	});

	test("a cover that is a link, or no JPEG, is not served", async () => {
		const secret = join(root, "secret.jpg");
		writeFileSync(secret, jpeg(9));
		const linked = draft("link-a", 2);
		symlinkSync(secret, join(linked, "draft_cover.jpg"));
		const id = video("link", [
			linked,
			draft("text-b", 1, Buffer.from("not a picture")),
		]);
		const list = await versionsOf(id);
		expect(list.map((v) => v.picture)).toEqual(["drawn", "drawn"]);
		for (const v of list)
			expect((await get(v.picture_url)).headers.get("content-type")).toContain(
				"json",
			);
	});

	test("the remote address gets neither the list nor a picture, also not as the card's picture", async () => {
		const id = video("remote", [draft("remote-a", 1, jpeg(3))]);
		const [v] = await versionsOf(id);
		for (const path of [
			`/api/projects/${id}/versions`,
			new URL(v?.picture_url ?? "", "http://x").pathname,
		])
			expect(remoteRoute("GET", path)).toBeUndefined();
		const r = await route(
			new Request(`http://localhost/api/projects/${id}/poster`),
			{
				projects: daemon.projects,
				posters: daemon.posters,
				versions: daemon.versions,
				postPictures: daemon.postPictures,
				jobs: daemon.jobs,
			} as unknown as RouteContext,
			false,
			true,
		);
		expect(await r.json()).toMatchObject({ poster: false, reason: "empty" });
	});

	test("a version of another video is not found", async () => {
		const mine = video("mine", [draft("mine-a", 1, jpeg(1))]);
		const other = video("other", [draft("other-a", 1, jpeg(2))]);
		const [v] = await versionsOf(other);
		expect(
			(await get(`/api/projects/${mine}/versions/${v?.id}/picture`)).status,
		).toBe(404);
	});

	test.skipIf(!canDraw)(
		"a draft with no cover is drawn, and drawn again after it changed; nothing is written in its folder",
		async () => {
			const media = join(root, "draft-media");
			mkdirSync(media, { recursive: true });
			const clip = join(media, "fake-clip-1.mp4");
			const made = Bun.spawnSync([
				FFMPEG,
				"-v",
				"error",
				"-y",
				"-f",
				"lavfi",
				"-i",
				"testsrc2=size=270x480:rate=30:duration=20,format=yuv420p",
				"-c:v",
				"libx264",
				"-bf",
				"0",
				clip,
			]);
			expect(made.exitCode).toBe(0);
			cpSync(clip, join(media, "fake-clip-2.mp4"));
			writeFileSync(join(media, "fake-music.mp3"), "fake bytes");
			const path = join(drafts, "drawn-a");
			for (const [rel, text] of Object.entries(syntheticDrafts())) {
				if (!rel.startsWith("synthetic-basic/")) continue;
				const file = join(path, rel.slice("synthetic-basic/".length));
				mkdirSync(join(file, ".."), { recursive: true });
				writeFileSync(file, text.replaceAll("/synthetic-media", media));
			}
			rmSync(join(path, "draft_cover.jpg"), { force: true });
			const before = tree(path);
			const id = video("drawn", [path]);
			const draw = async () => {
				const url = (await versionsOf(id))[0]?.picture_url ?? "";
				for (let i = 0; i < 300; i++) {
					const r = await get(url);
					if (r.status !== 202) return { url, r };
					await Bun.sleep(200);
				}
				throw new Error("the picture was never drawn");
			};
			const first = await draw();
			expect(first.r.headers.get("content-type")).toBe("image/jpeg");
			expect(tree(path)).toEqual(before);
			const info = join(path, "draft_info.json");
			writeFileSync(info, `${readFileSync(info, "utf8")}\n`);
			const second = await draw();
			expect(second.url).not.toBe(first.url);
			expect(second.r.headers.get("content-type")).toBe("image/jpeg");
		},
		SLOW,
	);
});

describe("opening a version in the editor (#2216)", () => {
	const open = (id: string, version: string) =>
		fetch(`http://localhost/api/projects/${id}/versions/${version}/open`, {
			unix: daemon.socketPath,
			method: "POST",
			headers: { "content-type": "application/json" },
			body: "{}",
		});

	test("the draft opens as its draft project, the same one again, and no byte of its folder is written", async () => {
		const path = join(drafts, "open-a");
		for (const [rel, text] of Object.entries(syntheticDrafts())) {
			if (!rel.startsWith("synthetic-basic/")) continue;
			const file = join(path, rel.slice("synthetic-basic/".length));
			mkdirSync(join(file, ".."), { recursive: true });
			writeFileSync(file, text);
		}
		const id = video("open", [path]);
		const before = tree(path);
		const version = (await versionsOf(id))[0]?.id ?? "";
		const first = await (await open(id, version)).json();
		expect(first).toMatchObject({
			opened: true,
			project: { draft_project: true, version_id: version },
		});
		expect((await json(`/api/projects/${id}`)).project.version_ids).toEqual([
			version,
		]);
		const again = await (await open(id, version)).json();
		expect(again).toMatchObject({
			opened: false,
			started: false,
			project: { id: first.project.id },
		});
		expect(tree(path)).toEqual(before);
	});

	test("a draft that cannot be read, and a version of another video, are refused", async () => {
		const id = video("open-bad", [draft("open-bad-a", 1)]);
		const other = video("open-other", [draft("open-other-a", 1)]);
		const mine = (await versionsOf(id))[0]?.id ?? "";
		expect((await open(id, mine)).status).toBeGreaterThanOrEqual(400);
		expect((await open(other, mine)).status).toBe(404);
		expect(
			remoteRoute("POST", `/api/projects/${id}/versions/${mine}/open`),
		).toBeUndefined();
		// not remote, but not this computer either (a proxy header on the loopback address)
		const proxied = await route(
			new Request(`http://localhost/api/projects/${id}/versions/${mine}/open`, {
				method: "POST",
				body: "{}",
			}),
			{
				projects: daemon.projects,
				versions: daemon.versions,
				postPictures: daemon.postPictures,
				jobs: daemon.jobs,
			} as unknown as RouteContext,
			false,
			false,
			false,
		);
		expect(proxied.status).toBe(403);
	});
});

describe("one card for one video (#2250)", () => {
	const summary = async (id: string) =>
		(await json(`/api/projects/${id}`)).project;
	/** A project as `capcut import` leaves it: the draft's name, and the copy of the draft that names its folder. */
	const imported = (dir: string, from: string, name: string) => {
		const path = join(root, "imports", dir);
		mkdirSync(join(path, "capcut-source"), { recursive: true });
		writeFileSync(
			join(path, "document.json"),
			serializeDocument(createDocument({ name })),
		);
		writeFileSync(
			join(path, "capcut-source", "draft_meta_info.json"),
			JSON.stringify({ draft_fold_path: from }),
		);
		return { path, id: daemon.projects.open(path, {}).project.id };
	};

	test("a project imported from a draft is that version; a renamed one, or one from elsewhere, is not", async () => {
		const from = draft("imp-a", 1);
		const id = video("imports", [from]);
		const version = (await versionsOf(id))[0]?.id;
		expect((await summary(imported("same", from, "imp-a").id)).version_id).toBe(
			version as string,
		);
		for (const other of [
			imported("renamed", from, "my own video"),
			imported("elsewhere", join(root, "elsewhere", "imp-a"), "imp-a"),
			imported("no-path", "", "imp-a"),
		])
			expect((await summary(other.id)).version_id).toBeUndefined();
	});

	const post = async (path: string, body: unknown = {}) =>
		(
			await fetch(`http://localhost${path}`, {
				unix: daemon.socketPath,
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify(body),
			})
		).json() as Promise<{ project: { id: string }; opened?: boolean }>;

	// #2726: a 새 판 carries its source's capcut-source/ with it, which names the draft the source was imported from
	test("a 새 판 given the draft's name is a video of its own", async () => {
		const from = draft("ed-a", 1);
		const id = video("editions", [from]);
		const version = (await versionsOf(id))[0]?.id ?? "";
		const source = imported("ed-source", from, "ed-a");
		await post(`/api/projects/${source.id}/apply`, {
			commands: [
				{
					type: "text.insert_combo",
					params: { combo_id: "combo.headline", at_us: 0 },
				},
			],
		});
		const edition = (
			await post(`/api/projects/${source.id}/edition`, { name: "ed-a" })
		).project;

		expect((await summary(edition.id)).version_id).toBeUndefined();
		expect((await summary(source.id)).version_id).toBe(version);
		// the version opens the imported project, not the edition that changed after it
		expect(
			await post(`/api/projects/${id}/versions/${version}/open`),
		).toMatchObject({ project: { id: source.id } });
	});

	// `capcut write` keeps derived_from in the draft and `capcut import` puts it back: such a project is still imported
	test("an imported project that says what it was derived from is still that version", async () => {
		const from = draft("rt-a", 1);
		const id = video("round-trip", [from]);
		const version = (await versionsOf(id))[0]?.id ?? "";
		const copy = imported("rt-copy", from, "rt-a");
		await post(`/api/projects/${copy.id}/close`);
		writeFileSync(
			join(copy.path, "document.json"),
			serializeDocument({
				...createDocument({ name: "rt-a" }),
				derived_from: {
					document_id: "00000000-0000-4000-8000-000000000000",
					path: join(root, "videos", "source"),
					revision: 1,
					document_hash: "0".repeat(64),
				},
			}),
		);
		const reopened = daemon.projects.open(copy.path, {}).project.id;
		expect((await summary(reopened)).version_id).toBe(version);
	});

	test("a video with an empty document names its newest version; one with no version does not", async () => {
		const id = video("newest", [draft("nw-a", 1), draft("nw-b", 5)]);
		const [first] = await versionsOf(id);
		expect(first?.name).toBe("nw-b");
		expect((await summary(id)).newest_version).toBe(first?.id);
		expect(
			(await summary(video("newest-none", []))).newest_version,
		).toBeUndefined();
	});

	test("opening a version gives the imported project when it changed after the draft, and the draft when that did", async () => {
		const from = draft("copy-a", 1);
		const id = video("copies", [from]);
		const version = (await versionsOf(id))[0]?.id ?? "";
		const copy = imported("copy", from, "copy-a");
		const open = () =>
			fetch(`http://localhost/api/projects/${id}/versions/${version}/open`, {
				unix: daemon.socketPath,
				method: "POST",
				headers: { "content-type": "application/json" },
				body: "{}",
			});
		expect(await (await open()).json()).toMatchObject({
			opened: false,
			project: { id: copy.id },
		});
		const later = Date.now() / 1000 + 60;
		utimesSync(join(from, "draft_info.json"), later, later);
		// the draft is an empty timeline: that it is refused shows the draft is what opens now
		expect((await open()).status).toBeGreaterThanOrEqual(400);
	});

	test("a draft project outside the drafts folder is a working copy, one inside is not", async () => {
		const whole = (dir: string) => {
			for (const [rel, text] of Object.entries(syntheticDrafts())) {
				if (!rel.startsWith("synthetic-basic/")) continue;
				const file = join(dir, rel.slice("synthetic-basic/".length));
				mkdirSync(join(file, ".."), { recursive: true });
				writeFileSync(file, text);
			}
			return dir;
		};
		for (const [dir, copy] of [
			[join(root, "agent", "base"), true],
			[join(drafts, "wc-b"), undefined],
		] as const) {
			const { project } = await openDraftProject(
				daemon.projects,
				daemon.dataDir,
				{ draft: whole(dir), source: dir },
			);
			expect((await summary(project.id)).work_copy).toBe(copy as true);
		}
	});
});
