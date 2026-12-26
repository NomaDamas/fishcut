// 새 판 (#2673): the daemon's folder copy, on invented files in a temporary folder. The new document alone is
// packages/core/project/edition.test.ts; the daemon with the CLI is apps/cli/test/project-edition.e2e.test.ts.
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { execFileSync } from "node:child_process";
import {
	appendFileSync,
	chmodSync,
	existsSync,
	linkSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	readlinkSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import * as fsPromises from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { CommandRunner, createDefaultCommands } from "@fishcut/core/commands";
import { createDefaultKinds } from "@fishcut/core/kinds";
import { PublishingStore } from "@fishcut/core/publishing";
import { Daemon } from "../src/daemon.ts";
import { createEdition, type EditionRequest } from "../src/edition.ts";
import { ApiError } from "../src/errors.ts";
import type { Project } from "../src/project.ts";
import { ProjectRegistry } from "../src/projects.ts";

const runner = new CommandRunner(createDefaultKinds(), createDefaultCommands());
const roots: string[] = [];
const daemons: Daemon[] = [];
const cacheRoots = process.env.FISHCUT_CAPCUT_CACHE_ROOTS;

afterEach(async () => {
	for (const daemon of daemons.splice(0)) await daemon.stop();
	process.env.FISHCUT_CAPCUT_CACHE_ROOTS = cacheRoots ?? "";
	for (const root of roots.splice(0))
		rmSync(root, { recursive: true, force: true });
});

const sha = (bytes: Uint8Array | string) =>
	new Bun.CryptoHasher("sha256").update(bytes).digest("hex");

function put(dir: string, path: string, text: string): void {
	mkdirSync(dirname(join(dir, path)), { recursive: true });
	writeFileSync(join(dir, path), text);
}

/** Every entry below `dir`: a file with its mode, time, inode and bytes, a link with what it says. */
function snapshot(dir: string, at = ""): string[] {
	return readdirSync(join(dir, at), { withFileTypes: true })
		.sort((a, b) => a.name.localeCompare(b.name))
		.flatMap((entry) => {
			const path = at ? `${at}/${entry.name}` : entry.name;
			const full = join(dir, path);
			if (entry.isSymbolicLink()) return [`${path} -> ${readlinkSync(full)}`];
			if (entry.isDirectory()) return [`${path}/`, ...snapshot(dir, path)];
			if (!entry.isFile()) return [`${path} (not a file)`];
			const s = lstatSync(full, { bigint: true });
			return [
				`${path} ${s.mode} ${s.mtimeNs} ${s.ino} ${sha(readFileSync(full))}`,
			];
		});
}

function apply(project: Project, commands: object[]): void {
	const result = project.apply({
		actor: "system",
		label: "setup",
		commands: commands as never,
	});
	if (!result.ok) throw new Error(JSON.stringify(result));
}

function addAsset(project: Project, id: string, kind: string, path: string) {
	apply(project, [
		{
			type: "asset.add",
			params: {
				id,
				kind,
				source: {
					root: "project",
					path,
					sha256: sha(readFileSync(join(project.dir, path))),
				},
				props: {
					duration_us: 1_000_000,
					...(kind === "video" ? { width: 20, height: 20 } : {}),
				},
			},
		},
	]);
}

function setup() {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "fc-edition-")));
	roots.push(root);
	const managed = join(root, "projects");
	const projects = new ProjectRegistry(runner, undefined, undefined, managed);
	const store = new PublishingStore(join(root, "publishing"));
	const open = (folder: string, name: string) =>
		projects.open(join(managed, folder), { create: true, name }).project;
	const source = open("source", "터미널 쇼츠");
	apply(source, [
		{ type: "frame.apply", params: { frame: "letterbox" } },
		{
			type: "script.set",
			params: {
				lines: [
					{ id: "l1", text: "터미널 한 줄로" },
					{ id: "l2", text: "쇼츠 만들기" },
				],
			},
		},
		{
			type: "frame.set_title",
			params: {
				frame: "letterbox",
				style: "dev-demo",
				lines: ["터미널 한 줄로", "쇼츠 만들기"],
			},
		},
	]);
	const make = (from: Project, req: Partial<EditionRequest> = {}) =>
		createEdition(projects, from, {
			publishing: store,
			runningJob: () => undefined,
			projectsRoot: managed,
			assetWorkspace: { workspaceRoot: root },
			...req,
		});
	const folders = () => readdirSync(managed).sort();
	return { root, managed, projects, store, open, source, make, folders };
}

const refusal = async (made: Promise<unknown>): Promise<string> => {
	try {
		await made;
		return "made";
	} catch (error) {
		if (error instanceof ApiError) return error.body.code;
		return (error as { code?: string }).code ?? String(error);
	}
};

describe("a new edition's folder", () => {
	test("the folder comes over without results, records and approvals, and nothing leads a write back", async () => {
		const { root, source, store, make } = setup();
		const dir = source.dir;
		for (const [path, text] of [
			["media/clip.mp4", "clip"],
			["exports/used.mp4", "a render used as a clip"],
			["exports/old.mp4", "an old render"],
			["review/sheet.png", "sheet"],
			["fonts/a.ttf", "font"],
			["analysis/references/r1/breakdown.json", "{}"],
			["capcut-source/draft_info.json", "{}"],
			["plan.md", "the plan"],
			["stages.json", "{}"],
			[".fishcut/exports.jsonl", "{}\n"],
			[".DS_Store", "finder"],
			["media/.incoming-1-0", "half"],
			["notes/.fishcut/daemon.lock", "1"],
			[".document.json.9.tmp", "half"],
			["edit.lock", "1"],
		] as const)
			put(dir, path, text);
		// a file of the workspace's shared store: a read-only hard link, as an imported asset is
		put(root, "object", "shared bytes");
		chmodSync(join(root, "object"), 0o444);
		linkSync(join(root, "object"), join(dir, "media/shared.bin"));
		put(root, "secret.txt", "not this project's");
		put(root, "cache/sound.mp3", "a CapCut sound");
		process.env.FISHCUT_CAPCUT_CACHE_ROOTS = join(root, "cache");
		mkdirSync(join(dir, "media/capcut-cache"));
		for (const [target, path] of [
			["clip.mp4", "media/alias.mp4"],
			[join(dir, "plan.md"), "abs.md"],
			[join(root, "cache/sound.mp3"), "media/capcut-cache/sound.mp3"],
			[join(root, "secret.txt"), "outside.txt"],
			[join(dir, "nothing"), "gone.md"],
			["exports/old.mp4", "to-a-result.mp4"],
		] as const)
			symlinkSync(target, join(dir, path));
		execFileSync("mkfifo", [join(dir, "pipe")]);
		addAsset(source, "clip", "video", "media/clip.mp4");
		addAsset(source, "used", "video", "exports/used.mp4");
		addAsset(source, "sound", "audio", "media/capcut-cache/sound.mp3");
		const words = {
			title: "제목",
			description: "설명",
			tags: ["태그"],
			pinnedComment: "고정 댓글",
		};
		store.saveCopy(source.dir, words, "first");
		store.update((s) => ({
			...s,
			selections: { [source.dir]: "a-channel" },
		}));
		const before = snapshot(dir).filter((line) => !line.startsWith("pipe"));

		const { project, report } = await make(source);

		const names = snapshot(project.dir).map((line) => line.split(" ")[0]);
		expect(names).toEqual([
			".fishcut/",
			".fishcut/daemon.lock",
			"abs.md",
			"analysis/",
			"analysis/references/",
			"analysis/references/r1/",
			"analysis/references/r1/breakdown.json",
			"capcut-source/",
			"capcut-source/draft_info.json",
			"document.json",
			"exports/",
			"exports/used.mp4",
			"fonts/",
			"fonts/a.ttf",
			"media/",
			"media/alias.mp4",
			"media/capcut-cache/",
			"media/capcut-cache/sound.mp3",
			"media/clip.mp4",
			"media/shared.bin",
			"notes/",
			"plan.md",
		]);
		expect(report).toEqual({
			of: source.dir,
			root: source.dir,
			files: 7,
			left_out_links: ["gone.md", "outside.txt", "to-a-result.mp4"],
		});
		expect(readlinkSync(join(project.dir, "abs.md"))).toBe("plan.md");
		expect(readlinkSync(join(project.dir, "media/alias.mp4"))).toBe("clip.mp4");
		expect(
			readlinkSync(join(project.dir, "media/capcut-cache/sound.mp3")),
		).toBe(join(root, "cache/sound.mp3"));

		// the document: a new video that says where it came from, with the same everything else
		expect(project.doc.name).toBe("터미널 쇼츠 새 판");
		expect(project.id).not.toBe(source.id);
		expect(project.doc.derived_from?.document_id).toBe(source.id);
		expect(project.doc.derived_from?.path).toBe(source.dir);
		for (const key of ["tracks", "assets", "script", "canvas"] as const)
			expect(project.doc[key]).toEqual(source.doc[key]);
		// a file the document names is shared with the workspace store, as an imported one is
		expect(lstatSync(join(project.dir, "media/clip.mp4")).nlink).toBe(2);

		const state = store.state();
		expect(state.copies[project.dir]).toEqual(words);
		expect(state.copyHistory[project.dir]).toBeUndefined();
		expect(state.selections[project.dir]).toBe("a-channel");
		expect(state.editions).toEqual({ [project.dir]: source.dir });

		// written in place in the copy, through a link too: the original stays as it was
		for (const path of [
			"plan.md",
			"abs.md",
			"fonts/a.ttf",
			"analysis/references/r1/breakdown.json",
		])
			writeFileSync(join(project.dir, path), "changed in the copy");
		apply(project, [
			{ type: "segment.delete", params: { segment_id: "seg_title_1" } },
		]);
		expect(snapshot(dir).filter((line) => !line.startsWith("pipe"))).toEqual(
			before,
		);
	});

	// the conversation can add such an asset with an ordinary edit, and a copied stages.json would carry the approvals
	test("an asset or a link at a file Fishcut owns brings nothing of it over", async () => {
		const { source, make } = setup();
		const dir = source.dir;
		put(dir, "stages.json", "the person's approvals");
		put(dir, "notes/stages.json", "deeper");
		put(dir, "link.json", "a draft link put there later");
		put(dir, "edit.lock", "1");
		const owned = [
			"stages.json",
			// one file with stages.json to APFS, which folds the ligature
			"\ufb06ages.json",
			"Stages.JSON",
			"notes/stages.json",
			".fishcut/history.json",
			".FISHCUT/history.json",
			"link.json",
			"edit.lock",
			"document.json",
		];
		for (const [i, path] of owned.entries())
			addAsset(source, `owned_${i}`, "video", path);
		// a path out of its own folder and back is not one a document takes
		expect(() =>
			addAsset(source, "round", "video", "notes/../stages.json"),
		).toThrow();
		symlinkSync("stages.json", join(dir, "approvals"));
		symlinkSync("../stages.json", join(dir, "notes/approvals"));

		const { project, report } = await make(source);

		expect(snapshot(project.dir).map((line) => line.split(" ")[0])).toEqual([
			".fishcut/",
			".fishcut/daemon.lock",
			"document.json",
			"notes/",
		]);
		for (const path of owned.filter((p) => !p.endsWith("document.json")))
			if (!path.toLowerCase().startsWith(".fishcut/"))
				expect(existsSync(join(project.dir, path)), path).toBe(false);
		expect(report.files).toBe(0);
		expect(report.left_out_links).toEqual(["approvals", "notes/approvals"]);
		// the assets stay in the document, and are offline in the copy
		expect(project.doc.assets).toEqual(source.doc.assets);
		expect(project.isDraft).toBe(false);
	});

	test("an edition of an edition belongs to the first video and counts on", async () => {
		const { source, store, make } = setup();
		const first = await make(source);
		const second = await make(first.project);
		expect(second.project.doc.name).toBe("터미널 쇼츠 새 판 2");
		expect(second.report.root).toBe(source.dir);
		expect(store.state().editions).toEqual({
			[first.project.dir]: source.dir,
			[second.project.dir]: source.dir,
		});
		const named = await make(source, { name: "훅 바꾼 것" });
		expect(named.project.doc.name).toBe("훅 바꾼 것");
	});

	test("refusals make no folder", async () => {
		const { root, open, source, make, folders, projects } = setup();
		const empty = open("empty", "빈 것");
		mkdirSync(join(root, "projects/draft"), { recursive: true });
		writeFileSync(
			join(root, "projects/draft/link.json"),
			JSON.stringify({
				schema: "fishcut.capcut-draft-link",
				draft: join(root, "no-draft"),
				sha256: "0".repeat(64),
			}),
		);
		const draft = projects.open(join(root, "projects/draft"), {
			create: true,
		}).project;
		const before = folders();
		const tree = snapshot(source.dir);

		expect(await refusal(make(empty))).toBe("edition_empty");
		expect(await refusal(make(draft))).toBe("edition_content_in_capcut");
		const job = { type: "speech.synthesize" };
		expect(await refusal(make(source, { runningJob: () => job }))).toBe(
			"edition_source_busy",
		);
		// a job that starts while the files are copied
		let asked = 0;
		expect(
			await refusal(
				make(source, { runningJob: () => (asked++ ? job : undefined) }),
			),
		).toBe("edition_source_busy");
		expect(
			await refusal(make(source, { into: join(source.dir, "copy") })),
		).toBe("destination_inside_source");
		expect(await refusal(make(source, { projectsRoot: source.dir }))).toBe(
			"destination_inside_source",
		);
		expect(folders()).toEqual(before);
		expect(snapshot(source.dir)).toEqual(tree);

		rmSync(source.dir, { recursive: true });
		expect(await refusal(make(source))).toBe("edition_source_missing");
		expect(folders()).toEqual(before.filter((f) => f !== "source"));
	});

	// #2726: until the person lets go, the document is a picture of a drag that may still be taken back
	test("a drag that is not let go makes no folder", async () => {
		const { source, make, folders } = setup();
		const before = folders();
		const gesture = source.beginGesture({ actor: "system", label: "끌기" });
		source.updateGesture(gesture, [
			{
				type: "segment.move",
				params: { segment_id: "seg_title_1", at_us: 5_000_000 },
			},
		] as never);

		await expect(make(source)).rejects.toMatchObject({
			status: 409,
			body: { code: "edition_source_busy", retryable: true },
		});
		expect(folders()).toEqual(before);

		source.cancelGesture(gesture);
		const { project } = await make(source);
		expect(project.doc.tracks).toEqual(source.doc.tracks);
	});

	test("a blank name is no name", async () => {
		const { source, make } = setup();
		expect((await make(source, { name: "" })).project.doc.name).toBe(
			"터미널 쇼츠 새 판",
		);
		expect((await make(source, { name: "  " })).project.doc.name).toBe(
			"터미널 쇼츠 새 판 2",
		);
	});

	test("two presses make one", async () => {
		const { source, make, folders } = setup();
		const [first, second] = await Promise.all([
			refusal(make(source)),
			refusal(make(source)),
		]);
		expect([first, second]).toEqual(["made", "edition_in_progress"]);
		expect(folders()).toHaveLength(2);
		// and the next press, after it, makes another
		expect(await refusal(make(source))).toBe("made");
	});

	test("a failure half way leaves nothing behind", async () => {
		const { root, source, store, make, folders } = setup();
		put(source.dir, "a.txt", "copied first");
		put(source.dir, "z.txt", "cannot be read");
		const tree = snapshot(source.dir);
		chmodSync(join(source.dir, "z.txt"), 0o000);
		const before = folders();
		expect(await refusal(make(source))).toBe("EACCES");
		expect(folders()).toEqual(before);
		chmodSync(join(source.dir, "z.txt"), 0o644);

		// a publishing store that cannot be read: the record is part of making it
		put(root, "publishing/state.json", "not json");
		expect(await refusal(make(source))).toBe("storage_unavailable");
		expect(folders()).toEqual(before);
		rmSync(join(root, "publishing/state.json"));
		expect(snapshot(source.dir)).toEqual(tree);
		expect(store.state().editions).toBeUndefined();
	});

	test("a file that changes while it is copied stops the copy", async () => {
		const { source, make, folders } = setup();
		put(source.dir, "plan.md", "the plan");
		const before = folders();
		const copy = fsPromises.copyFile;
		const spy = spyOn(fsPromises, "copyFile").mockImplementation(
			async (from, to, mode) => {
				await copy(from, to, mode);
				if (String(from).endsWith("plan.md")) appendFileSync(from, " and more");
			},
		);
		try {
			expect(await refusal(make(source))).toBe("edition_source_changed");
		} finally {
			spy.mockRestore();
		}
		expect(folders()).toEqual(before);
	});
});

// #2726: publish records, a line of editions and a person's 완료 are found by the folder's path. A new folder at a path they
// name would start out published or done, so the daemon takes the next number.
describe("a new folder takes no path the records name", () => {
	function setupDaemon() {
		const root = realpathSync(mkdtempSync(join("/tmp", "fc-names.")));
		roots.push(root);
		mkdirSync(join(root, "web"));
		writeFileSync(join(root, "web/index.html"), "<!doctype html>");
		const managed = join(root, "projects");
		const daemon = new Daemon({
			dataDir: join(root, "data"),
			projectsRoot: managed,
			socket: join(root, "d.sock"),
			webDir: join(root, "web"),
			gitSha: "test",
			channelSync: { auto: false },
		});
		daemons.push(daemon);
		daemon.start();
		const post = async (path: string, body: unknown = {}) => {
			const response = await fetch(`http://localhost${path}`, {
				unix: daemon.socketPath,
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify(body),
			});
			// biome-ignore lint/suspicious/noExplicitAny: tests read the daemon's JSON
			const answer = (await response.json()) as any;
			if (!response.ok)
				throw new Error(`${response.status} ${JSON.stringify(answer)}`);
			return answer;
		};
		/** A new project of this name, its folder left empty of everything the records know. */
		const create = async (
			name: string,
		): Promise<{ id: string; path: string }> =>
			(await post("/api/projects", { name })).project;
		/** 목록에서 빼기 and the folder gone: what is left of it is what the records say. */
		const drop = async (project: { id: string; path: string }) => {
			await post(`/api/projects/${project.id}/close`);
			rmSync(project.path, { recursive: true });
		};
		const publish = (project: string) =>
			daemon.publisher.store.saveRecord({
				id: crypto.randomUUID(),
				project,
				channelId: "a-channel",
				platform: "youtube",
				filename: "a.mp4",
				sha256: "0".repeat(64),
				bytes: 1,
				title: "합성 게시물",
				privacy: "public",
				status: "complete",
				approval: "a",
				createdAt: new Date().toISOString(),
			});
		return { root, managed, daemon, post, create, drop, publish };
	}

	test("a publish record, a 완료 mark and either side of an edition hold their path", async () => {
		const { daemon, post, create, drop, publish } = setupDaemon();

		const published = await create("published");
		publish(published.path);
		await drop(published);
		expect((await create("published")).path).toBe(`${published.path}-2`);

		const marked = await create("marked");
		await post(`/api/projects/${marked.id}/done`, { state: "done" });
		await drop(marked);
		const again = await create("marked");
		expect(again.path).toBe(`${marked.path}-2`);
		// a path spelled in another case is the same folder to APFS
		await drop(again);
		expect((await create("Marked")).path.toLowerCase()).toBe(
			`${marked.path}-2`.toLowerCase(),
		);

		// the edition's path (a key of `editions`), then the first video's (a value)
		const source = await create("line");
		await post(`/api/projects/${source.id}/apply`, {
			commands: [
				{
					type: "text.insert_combo",
					params: { combo_id: "combo.headline", at_us: 0 },
				},
			],
		});
		const made = (await post(`/api/projects/${source.id}/edition`)).project;
		await drop(made);
		const next = (await post(`/api/projects/${source.id}/edition`)).project;
		expect(next.path).toBe(`${made.path}-2`);
		await drop(source);
		expect((await create("line")).path).toBe(`${source.path}-2`);
		expect(daemon.publisher.store.state().editions).toBeDefined();

		// the records of a disconnected channel, which come back with it (#2770)
		const kept = await create("kept");
		publish(kept.path);
		daemon.publisher.store.preserveChannelData({
			id: "a-channel",
			platform: "youtube",
			name: "합성 채널",
			account: { id: "account-1", title: "합성 계정" },
			createdAt: new Date().toISOString(),
		});
		expect(daemon.publisher.store.records()).toEqual([]);
		await drop(kept);
		expect((await create("kept")).path).toBe(`${kept.path}-2`);
	});

	// a file can be read and still not say what it should: what names no folder is passed over, not the whole list
	test("records that name no folder leave a project to be made", async () => {
		const { root, create, publish } = setupDaemon();
		publish("/nowhere");
		put(
			root,
			"data/publishing/records/no-project.json",
			JSON.stringify({ createdAt: new Date().toISOString() }),
		);
		put(
			root,
			"data/publishing/state.json",
			JSON.stringify({
				version: 1,
				channels: [],
				copies: {},
				copyHistory: {},
				selections: {},
				editions: { "/nowhere": 1 },
			}),
		);
		put(root, "data/publishing/preserved/youtube-damaged.json", "not json");
		expect((await create("still made")).path).toContain("still-made");
	});

	test("records that cannot be read leave a project to be made", async () => {
		const { root, create, publish } = setupDaemon();
		publish("/nowhere");
		put(root, "data/publishing/records/damaged.json", "not json");
		put(root, "data/publishing/state.json", "not json");
		put(root, "data/project-done.json", "not json");
		expect((await create("still made")).path).toContain("still-made");
	});
});
