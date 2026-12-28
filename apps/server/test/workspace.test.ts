import { describe, expect, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	statSync,
	symlinkSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { CommandRunner, createDefaultCommands } from "@fishcut/core/commands";
import { publishingDir } from "@fishcut/core/data-folder";
import { createDocument, serializeDocument } from "@fishcut/core/document";
import { createDefaultKinds } from "@fishcut/core/kinds";
import {
	EXPORT_RECORDS,
	projectExports,
	projectOutputFolder,
} from "@fishcut/core/protocol/output-folder";
import { PublishingStore } from "@fishcut/core/publishing";
import {
	WorkspaceLock,
	WorkspaceRunningError,
} from "@fishcut/core/workspace-lock";
import { Daemon } from "../src/daemon.ts";
import { placeImported } from "../src/import-file.ts";
import { HISTORY_FILE } from "../src/project.ts";
import { ProjectRegistry } from "../src/projects.ts";
import { publishFile } from "../src/publishing/publishing.ts";

const temp = () => mkdtempSync(join("/tmp", "fishcut-workspace-test."));

const runner = () =>
	new CommandRunner(createDefaultKinds(), createDefaultCommands());

describe("workspace ownership", () => {
	test("one workspace lock rejects a second daemon even with another data folder", () => {
		const root = temp();
		const first = new WorkspaceLock(root);
		const second = new WorkspaceLock(root);
		try {
			first.acquire();
			expect(() => second.acquire()).toThrow(WorkspaceRunningError);
		} finally {
			second.release();
			first.release();
			rmSync(root, { recursive: true, force: true });
		}
	});

	test("process exit releases the workspace while the lock file remains", async () => {
		const root = temp();
		const child = Bun.spawn(
			[
				process.execPath,
				"-e",
				'import {WorkspaceLock} from "@fishcut/core/workspace-lock"; const lock=new WorkspaceLock(process.argv[1]);lock.acquire();console.log("locked");await Bun.sleep(60000);',
				root,
			],
			{ cwd: import.meta.dir, stdout: "pipe", stderr: "pipe" },
		);
		const lock = new WorkspaceLock(root);
		try {
			const first = await child.stdout.getReader().read();
			if (first.done) throw new Error(await new Response(child.stderr).text());
			expect(new TextDecoder().decode(first.value)).toContain("locked");
			expect(() => lock.acquire()).toThrow(WorkspaceRunningError);
			child.kill("SIGKILL");
			await child.exited;
			expect(existsSync(join(root, "workspace.lock"))).toBe(true);
			lock.acquire();
		} finally {
			child.kill();
			await child.exited;
			lock.release();
			rmSync(root, { recursive: true, force: true });
		}
	});

	test("the registry discovers every project folder at workspace startup", () => {
		const root = temp();
		try {
			for (const name of ["a", "b"]) {
				const dir = join(root, name);
				mkdirSync(dir, { recursive: true });
				writeFileSync(
					join(dir, "document.json"),
					serializeDocument(createDocument({ name })),
				);
			}
			const registry = new ProjectRegistry(runner());
			expect(registry.openAll(root)).toBe(2);
			expect(registry.list().map((p) => p.doc.name)).toEqual(["a", "b"]);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	test("ordinary managed projects recover undo and redo after a daemon restart", async () => {
		const root = temp();
		const options = {
			dataDir: join(root, "workspace"),
			projectsRoot: join(root, "projects"),
			gitSha: "test",
		};
		let daemon = new Daemon(options);
		try {
			daemon.start();
			const { project } = daemon.projects.open(
				join(options.projectsRoot, "managed"),
				{ create: true, name: "initial" },
			);
			const { project: outside } = daemon.projects.open(join(root, "outside"), {
				create: true,
				name: "outside",
			});
			for (const name of ["one", "two"]) {
				const edit = {
					commands: { type: "document.set_name", params: { name } },
					actor: "human" as const,
					label: name,
				};
				expect(project.apply(edit).ok).toBe(true);
				expect(outside.apply(edit).ok).toBe(true);
			}
			expect(project.undo().map((e) => e.label)).toEqual(["two"]);
			expect(existsSync(join(project.dir, HISTORY_FILE))).toBe(true);
			expect(existsSync(join(outside.dir, HISTORY_FILE))).toBe(false);
			await daemon.stop();

			daemon = new Daemon(options);
			daemon.start();
			const reopened = daemon.projects.get(project.id);
			expect(reopened.revision).toBe(0);
			expect(reopened.doc.name).toBe("one");
			expect(reopened.redo().map((e) => e.label)).toEqual(["two"]);
			expect(reopened.doc.name).toBe("two");
			expect(reopened.undo().map((e) => e.label)).toEqual(["two"]);
			expect(reopened.undo().map((e) => e.label)).toEqual(["one"]);
			expect(reopened.doc.name).toBe("initial");
			expect(daemon.projects.open(outside.dir).project.undo()).toEqual([]);
		} finally {
			await daemon.stop();
			rmSync(root, { recursive: true, force: true });
		}
	});

	// 1132cb1bc: a saved edit cursor and its completed export records must resolve after a CLI adoption.
	test("adopted undo and redo stacks replay from every saved cursor while export records keep their bytes", () => {
		for (let cursor = 0; cursor <= 3; cursor++) {
			const root = realpathSync(temp());
			const from = join(root, "old");
			const workspace = join(root, ".fishcut");
			const projects = join(workspace, "projects");
			const source = join(from, "demo");
			const target = join(projects, "demo");
			const env = {
				...process.env,
				HOME: root,
				FISHCUT_DATA_DIR: workspace,
				FISHCUT_PROJECTS_DIR: projects,
				FISHCUT_OUTPUT_DIR: join(root, "renders"),
				FISHCUT_SOCKET: join(workspace, "daemon.sock"),
			};
			const before = new ProjectRegistry(runner(), undefined, undefined, from);
			const after = new ProjectRegistry(
				runner(),
				undefined,
				undefined,
				projects,
			);
			try {
				const { project } = before.open(source, {
					create: true,
					name: "revision-0",
				});
				for (let n = 1; n <= 3; n++) {
					const name = `revision-${n}`;
					expect(
						project.apply({
							commands: { type: "document.set_name", params: { name } },
							actor: "human",
							label: name,
						}).ok,
					).toBe(true);
				}
				for (let n = 3; n > cursor; n--) project.undo();
				before.closeAll();
				const history = readFileSync(join(source, HISTORY_FILE));
				const basename = "finished.mp4";
				const bytes = Buffer.from(`render-${cursor}`);
				const old = join(source, "exports");
				mkdirSync(old, { recursive: true });
				writeFileSync(join(old, basename), bytes);
				writeFileSync(join(old, "wip.partial-7.mp4"), "not complete");
				const records = `${JSON.stringify({
					path: `exports/${basename}`,
					bytes: bytes.length,
					created_at: new Date().toISOString(),
					document_hash: "a".repeat(64),
				})}\n`;
				writeFileSync(join(source, EXPORT_RECORDS), records);
				const run = Bun.spawnSync(
					[
						process.execPath,
						join(import.meta.dir, "../../cli/main.ts"),
						"workspace",
						"adopt",
						"--from",
						from,
						"--apply",
						"--json",
					],
					{ env, timeout: 15_000 },
				);
				expect(
					run.exitCode,
					run.stdout.toString() + run.stderr.toString(),
				).toBe(0);
				expect(JSON.parse(run.stdout.toString()).projects[0].status).toBe(
					"moved",
				);
				expect(readFileSync(join(target, HISTORY_FILE))).toEqual(history);
				expect(readFileSync(join(target, EXPORT_RECORDS), "utf8")).toBe(
					records,
				);
				const completed = projectExports(target, env, root);
				expect(completed.map((v) => v.path)).toEqual([
					join(projectOutputFolder(target, "renders", env), basename),
				]);
				const [output] = completed;
				if (!output) throw new Error("adopted export is missing");
				expect(readFileSync(output.path)).toEqual(bytes);
				const reopened = after.open(target).project;
				expect(reopened.doc.name).toBe(`revision-${cursor}`);
				for (let n = cursor + 1; n <= 3; n++) {
					expect(reopened.redo().map((e) => e.label)).toEqual([
						`revision-${n}`,
					]);
					expect(reopened.doc.name).toBe(`revision-${n}`);
				}
				for (let n = 3; n >= 1; n--) {
					expect(reopened.undo().map((e) => e.label)).toEqual([
						`revision-${n}`,
					]);
					expect(reopened.doc.name).toBe(`revision-${n - 1}`);
				}
			} finally {
				before.closeAll();
				after.closeAll();
				rmSync(root, { recursive: true, force: true });
			}
		}
	});

	test("an unreadable history file does not hide a managed project at startup", () => {
		const root = temp();
		const registry = new ProjectRegistry(runner(), undefined, undefined, root);
		try {
			const { project } = registry.open(join(root, "managed"), {
				create: true,
				name: "managed",
			});
			registry.close(project.id);
			mkdirSync(join(project.dir, HISTORY_FILE));
			expect(registry.openAll(root)).toBe(1);
			const reopened = registry.get(project.id);
			expect(reopened.doc.name).toBe("managed");
			expect(reopened.summary()).toMatchObject({
				history_warning: expect.stringContaining("could not be read"),
			});
			expect(reopened.undo()).toEqual([]);
		} finally {
			registry.closeAll();
			rmSync(root, { recursive: true, force: true });
		}
	});

	test("normal project imports share one content-addressed workspace object", async () => {
		const root = temp();
		try {
			const projects = join(root, "projects");
			const a = join(projects, "a", "media", "imported");
			const b = join(projects, "b", "media", "imported");
			mkdirSync(a, { recursive: true });
			mkdirSync(b, { recursive: true });
			const first = join(a, ".first.tmp");
			const second = join(b, ".second.tmp");
			writeFileSync(first, Buffer.from("same bytes"));
			writeFileSync(second, Buffer.from("same bytes"));
			const left = await placeImported(
				join(projects, "a"),
				"clip.mp4",
				first,
				undefined,
				{ workspaceRoot: root },
			);
			const right = await placeImported(
				join(projects, "b"),
				"clip.mp4",
				second,
				undefined,
				{ workspaceRoot: root },
			);
			const object = join(root, "assets", "objects", left.hashed.sha256);
			expect(statSync(left.file).ino).toBe(statSync(right.file).ino);
			expect(statSync(left.file).ino).toBe(statSync(object).ino);
			expect(left.rel).toBe("media/imported/clip.mp4");
			expect(right.rel).toBe("media/imported/clip.mp4");
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	test.each([
		"default",
		"custom workspace",
		"custom projects",
		"explicit output",
		"automated fixture",
	])("adopted project is publishable immediately with %s", (mode) => {
		const home = realpathSync(temp());
		const workspace = join(
			home,
			mode === "custom workspace" ? "isolated" : ".fishcut",
		);
		const projects =
			mode === "custom projects"
				? join(home, "videos")
				: join(workspace, "projects");
		const project = join(projects, "demo");
		const movies = join(home, "Movies", "Fishcut");
		const source = mode === "default" ? movies : join(home, "old");
		const outputRoot = mode === "explicit output" ? join(home, "renders") : "";
		const external = mode === "custom workspace" || mode === "custom projects";
		const folder = external
			? `demo~${new Bun.CryptoHasher("sha256").update(project).digest("hex").slice(0, 16)}`
			: "demo";
		const localExports = join(project, "exports");
		const centralRenders = join(outputRoot || movies, folder, "renders");
		const fixture = mode === "automated fixture";
		const expected = fixture ? localExports : centralRenders;
		const socket = join(workspace, "daemon.sock");
		const env: NodeJS.ProcessEnv = {
			...process.env,
			HOME: home,
			FISHCUT_DATA_DIR: workspace,
			FISHCUT_SOCKET: socket,
			FISHCUT_HOST: "127.0.0.1",
			FISHCUT_PORT: "0",
			FISHCUT_PUBLIC_URL: "",
			FISHCUT_CHANNEL_SYNC: "off",
			FISHCUT_API_FAKE_ONLY: "1",
		};
		delete env.FISHCUT_EXIT_WITH_PID;
		delete env.FISHCUT_OUTPUT_DIR;
		delete env.FISHCUT_PROJECTS_DIR;
		if (fixture) env.FISHCUT_EXIT_WITH_PID = String(process.pid);
		if (outputRoot) env.FISHCUT_OUTPUT_DIR = outputRoot;
		if (mode === "custom projects") env.FISHCUT_PROJECTS_DIR = projects;
		const cli = (...args: string[]) => {
			const result = Bun.spawnSync(
				[
					process.execPath,
					join(import.meta.dir, "../../cli/main.ts"),
					...args,
					"--json",
				],
				{ env, timeout: 15_000 },
			);
			expect(
				result.exitCode,
				result.stdout.toString() + result.stderr.toString(),
			).toBe(0);
			return JSON.parse(result.stdout.toString());
		};
		try {
			const original = join(source, "demo", "exports", "demo.mp4");
			mkdirSync(join(source, "demo", "exports"), { recursive: true });
			writeFileSync(
				join(source, "demo", "document.json"),
				serializeDocument(createDocument({ name: "demo" })),
			);
			const render = "fixture render";
			writeFileSync(original, render);
			// d59166ed0: a saved handoff and a render may share a basename. Each server review must resolve its own bytes.
			const handoff = `approved publish copy for ${mode}`;
			const oldPublish = join(source, "demo", "publish");
			mkdirSync(oldPublish);
			writeFileSync(join(oldPublish, "demo.mp4"), handoff);
			writeFileSync(
				join(source, "demo", "exports", "demo.partial-7.mp4"),
				"unfinished render",
			);
			for (const apply of [false, true]) {
				const result = cli(
					"workspace",
					"adopt",
					...(mode === "default" ? [] : ["--from", source]),
					...(apply ? ["--apply"] : []),
				);
				expect(result.projects).toMatchObject([
					{ outputs: expected, status: apply ? "moved" : "ready" },
				]);
				if (!apply) {
					expect(existsSync(original)).toBe(true);
					expect(existsSync(project)).toBe(false);
				}
			}
			const other = fixture ? centralRenders : localExports;
			mkdirSync(other, { recursive: true });
			writeFileSync(join(other, "other.mp4"), "newer file in another folder");
			new PublishingStore(publishingDir(workspace)).saveChannel({
				id: "fixture",
				platform: "youtube",
				name: "Fixture",
				createdAt: new Date().toISOString(),
			});
			const probe = cli("--project", project, "show");
			expect(probe.project.output_path).toBe(expected);
			// Automated fixtures intentionally share one exports folder for every kind; the colliding handoff gets a suffix.
			const handoffName = fixture ? "demo-2.mp4" : "demo.mp4";
			if (fixture) {
				utimesSync(join(expected, "demo.mp4"), 2, 2);
				utimesSync(join(expected, handoffName), 1, 1);
			}
			const selections = [
				[undefined, render],
				[{ folder: "renders", name: "demo.mp4" }, render],
				[{ folder: "publish", name: handoffName }, handoff],
			] as const;
			for (const [result_file, contents] of selections) {
				const review = cli(
					"--project",
					project,
					"publish",
					"review",
					"fixture",
					"--params",
					JSON.stringify({ title: "demo", result_file }),
					"--wait",
				);
				expect(review.job.status).toBe("done");
				expect(review.job.result.file).toMatchObject({
					name: result_file?.name ?? "demo.mp4",
					bytes: Buffer.byteLength(contents),
					sha256: new Bun.CryptoHasher("sha256").update(contents).digest("hex"),
				});
			}
		} finally {
			try {
				if (existsSync(socket)) cli("stop");
			} finally {
				rmSync(home, { recursive: true, force: true });
			}
		}
	});

	test("publish selects completed files inside the assigned result or project folder", () => {
		const root = temp();
		const previousOutput = process.env.FISHCUT_OUTPUT_DIR;
		try {
			process.env.FISHCUT_OUTPUT_DIR = join(root, "Movies", "Fishcut");
			const project = { dir: join(root, "projects", "short") };
			mkdirSync(project.dir, { recursive: true });
			const output = projectOutputFolder(project.dir, "renders");
			mkdirSync(output, { recursive: true });
			const file = join(output, "short.mp4");
			writeFileSync(file, "finished");
			const handOff = projectOutputFolder(project.dir, "publish");
			mkdirSync(handOff, { recursive: true });
			const copy = join(handOff, "short.mp4");
			writeFileSync(copy, "imported file with the same name");
			const unfinished = "short.partial-123.mp4";
			writeFileSync(join(output, unfinished), "in progress");
			const local = join(project.dir, "source.mp4");
			writeFileSync(local, "source");
			symlinkSync(local, join(output, "linked.mp4"));
			const outside = join(root, "outside.mp4");
			writeFileSync(outside, "outside the project and result folders");
			symlinkSync(outside, join(output, "shortcut.mp4"));
			mkdirSync(join(output, "folder.mp4"));
			expect(publishFile(project, {})).toBe(realpathSync(file));
			expect(
				publishFile(project, {
					result_file: { folder: "renders", name: "short.mp4" },
				}),
			).toBe(realpathSync(file));
			expect(
				publishFile(project, {
					result_file: { folder: "publish", name: "short.mp4" },
				}),
			).toBe(realpathSync(copy));
			expect(publishFile(project, { file: "source.mp4" })).toBe(
				realpathSync(local),
			);
			for (const name of [
				unfinished,
				"linked.mp4",
				"shortcut.mp4",
				"folder.mp4",
				"../source.mp4",
				local,
				outside,
			]) {
				expect(() =>
					publishFile(project, { result_file: { folder: "renders", name } }),
				).toThrow();
			}
			expect(() =>
				publishFile(project, {
					file: "source.mp4",
					result_file: { folder: "renders", name: "short.mp4" },
				}),
			).toThrow();
			for (const rawFile of [file, outside])
				expect(() => publishFile(project, { file: rawFile })).toThrow(
					"portable path inside the project",
				);
		} finally {
			if (previousOutput === undefined) delete process.env.FISHCUT_OUTPUT_DIR;
			else process.env.FISHCUT_OUTPUT_DIR = previousOutput;
			rmSync(root, { recursive: true, force: true });
		}
	});
});
