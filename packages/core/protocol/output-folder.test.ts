import { describe, expect, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	realpathSync,
	rmSync,
	symlinkSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import {
	EXPORT_RECORDS,
	ensureOutputDirectory,
	existingOutputDirectory,
	latestProjectExport,
	outputRoot,
	projectOutputFolder,
	workspaceProjectOutput,
} from "./output-folder.ts";

const record = (file: string, bytes: number, at: number) =>
	JSON.stringify({
		path: file,
		bytes,
		created_at: new Date(at * 1000).toISOString(),
		document_hash: "a".repeat(64),
	});

describe("workspace output folders", () => {
	test("canonical projects have named folders for renders, covers and publishing", () => {
		const home = "/h/me";
		const project = "/h/me/.fishcut/projects/demo";
		expect(outputRoot({}, home)).toBe("/h/me/Movies/Fishcut");
		for (const kind of ["renders", "covers", "publish"] as const)
			expect(projectOutputFolder(project, kind, {}, home)).toBe(
				join(home, "Movies/Fishcut/demo", kind),
			);
		expect(
			projectOutputFolder(
				project,
				"renders",
				{ FISHCUT_OUTPUT_DIR: "~/results" },
				home,
			),
		).toBe("/h/me/results/demo/renders");
	});

	test("custom roots and explicit project folders with the same name have separate stable output paths", () => {
		const home = "/h/me";
		const env = { FISHCUT_PROJECTS_DIR: "/custom/projects" };
		const first = projectOutputFolder(
			"/custom/projects/demo",
			"renders",
			env,
			home,
		);
		expect(first).toMatch(
			/^\/h\/me\/Movies\/Fishcut\/demo~[0-9a-f]{16}\/renders$/,
		);
		for (const root of ["/other/demo", "/h/me/.fishcut/projects/demo"])
			expect(projectOutputFolder(root, "renders", env, home)).not.toBe(first);
		const reservedName = basename(dirname(first));
		expect(
			projectOutputFolder(
				join(home, ".fishcut/projects", reservedName),
				"renders",
				env,
				home,
			),
		).not.toBe(first);
		expect(
			projectOutputFolder(
				"/custom/projects/demo",
				"renders",
				{ FISHCUT_OUTPUT_DIR: "~/results" },
				home,
			),
		).toBe(first.replace("Movies/Fishcut", "results"));
		expect(
			projectOutputFolder(
				"/custom/projects/demo",
				"renders",
				{ FISHCUT_EXIT_WITH_PID: "invalid" },
				home,
			),
		).toBe(first);
	});

	test("only an isolated test daemon defaults to its fixture's exports folder", () => {
		const env = { FISHCUT_EXIT_WITH_PID: "42" };
		for (const kind of ["renders", "publish", "covers"] as const)
			expect(projectOutputFolder("/automated/demo", kind, env, "/h/me")).toBe(
				"/automated/demo/exports",
			);
		expect(
			projectOutputFolder(
				"/automated/demo",
				"renders",
				{ ...env, FISHCUT_OUTPUT_DIR: "/test-results" },
				"/h/me",
			),
		).toMatch(/^\/test-results\/demo~[0-9a-f]{16}\/renders$/);
	});

	test("opening through a symlink and planning adoption before creation resolve the same output name", () => {
		const root = mkdtempSync(join(tmpdir(), "fc-results-alias."));
		try {
			const home = join(root, "home");
			const projects = join(home, ".fishcut/projects");
			mkdirSync(projects, { recursive: true });
			symlinkSync(projects, join(root, "alias"), "dir");
			const target = join(projects, "demo");
			const alias = join(root, "alias", "demo");
			const results = join(home, "Movies/Fishcut");
			expect(workspaceProjectOutput(alias, results, home)).toBe(
				join(results, "demo"),
			);
			mkdirSync(target);
			expect(projectOutputFolder(alias, "covers", {}, home)).toBe(
				join(results, "demo/covers"),
			);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	test("only completed regular MP4 files qualify for the default publish and its stage gate", () => {
		const project = mkdtempSync(join(tmpdir(), "fc-results-selection."));
		const previous = process.env.FISHCUT_OUTPUT_DIR;
		try {
			process.env.FISHCUT_OUTPUT_DIR = join(project, "results");
			const dir = ensureOutputDirectory(projectOutputFolder(project));
			for (const name of [
				"visible.mp4",
				"only.partial-123.mp4",
				"only.partial-123.mp4.remux.mp4",
				".hidden.mp4",
			])
				writeFileSync(join(dir, name), name);
			symlinkSync(join(dir, "visible.mp4"), join(dir, "link.mp4"));
			writeFileSync(join(dir, "placeholder.mp4"), "");
			mkdirSync(join(dir, "a-directory.mp4"));
			utimesSync(join(dir, "visible.mp4"), 1, 1);
			expect(latestProjectExport(project)).toEqual({
				path: join(dir, "visible.mp4"),
				mtime_ms: 1000,
			});
			writeFileSync(join(dir, "ready.MP4"), "ready");
			expect(latestProjectExport(project)?.path).toBe(join(dir, "ready.MP4"));
		} finally {
			if (previous === undefined) delete process.env.FISHCUT_OUTPUT_DIR;
			else process.env.FISHCUT_OUTPUT_DIR = previous;
			rmSync(project, { recursive: true, force: true });
		}
	});

	test("only the configured root may point to another directory", () => {
		const temp = mkdtempSync(join(tmpdir(), "fc-results-root."));
		try {
			const root = join(temp, "root"),
				chosen = join(temp, "chosen"),
				other = join(temp, "other");
			mkdirSync(root);
			mkdirSync(other);
			symlinkSync(root, chosen, "dir");
			const renders = join(chosen, "demo", "renders");
			const output = ensureOutputDirectory(renders);
			expect(existingOutputDirectory(join(root, "demo/renders"))).toBe(output);
			symlinkSync(other, join(root, "foreign"), "dir");
			const publish = join(chosen, "foreign", "publish");
			expect(() => ensureOutputDirectory(publish)).toThrow();
			expect(existingOutputDirectory(publish)).toBeUndefined();
			symlinkSync(other, join(root, "demo", "covers"), "dir");
			expect(() =>
				ensureOutputDirectory(join(chosen, "demo", "covers")),
			).toThrow();
		} finally {
			rmSync(temp, { recursive: true, force: true });
		}
	});

	test("a project finds its recorded completed flat results without moving files or mixing same-name projects", () => {
		const home = realpathSync(mkdtempSync(join(tmpdir(), "fc-flat-exports.")));
		try {
			const first = join(home, ".fishcut", "projects", "demo");
			const second = join(home, "elsewhere", "demo");
			const output = join(home, "Movies", "Fishcut");
			const alias = join(home, "chosen-root");
			const flat = join(output, "demo");
			mkdirSync(flat, { recursive: true });
			symlinkSync(output, alias, "dir");
			const env = { FISHCUT_OUTPUT_DIR: alias };
			for (const project of [first, second])
				mkdirSync(join(project, ".fishcut"), { recursive: true });
			for (const [name, timestamp] of [
				["first.mp4", 1],
				["second.mp4", 2],
				["unrecorded.mp4", 3],
				["replaced.mp4", 4],
				["different-size.mp4", 5],
				["work.partial-12.mp4", 6],
				[".hidden.mp4", 7],
				["empty.mp4", 8],
			] as const) {
				writeFileSync(join(flat, name), name === "empty.mp4" ? "" : "one");
				utimesSync(join(flat, name), timestamp, timestamp);
			}
			symlinkSync(join(flat, "second.mp4"), join(flat, "link.mp4"));
			mkdirSync(join(flat, "directory.mp4"));
			const firstLog = join(first, EXPORT_RECORDS);
			writeFileSync(
				firstLog,
				[
					record(join(flat, "first.mp4"), 3, 1),
					record(join(flat, "replaced.mp4"), 3, 1),
					record(join(flat, "different-size.mp4"), 3, 5),
					record(join(flat, "different-size.mp4"), 4, 6),
					...[
						"link.mp4",
						"directory.mp4",
						"work.partial-12.mp4",
						".hidden.mp4",
						"empty.mp4",
					].map((name) => record(join(flat, name), 3, 10)),
					record(join(home, "other", "second.mp4"), 3, 10),
					"{incomplete",
				].join("\n"),
			);
			writeFileSync(
				join(second, EXPORT_RECORDS),
				record(join(alias, "demo", "second.mp4"), 3, 2),
			);
			const before = readdirSync(flat);
			expect(latestProjectExport(first, env, home)).toEqual({
				path: join(flat, "first.mp4"),
				mtime_ms: 1000,
			});
			expect(latestProjectExport(first, {}, home)?.path).toBe(
				join(flat, "first.mp4"),
			);
			expect(latestProjectExport(second, env, home)?.path).toBe(
				join(flat, "second.mp4"),
			);
			expect(latestProjectExport(second, {}, home)).toBeNull();
			expect(readdirSync(flat)).toEqual(before);
			expect(existsSync(projectOutputFolder(first, "renders", env, home))).toBe(
				false,
			);
			const current = join(
				ensureOutputDirectory(projectOutputFolder(first, "renders", env, home)),
				"first.mp4",
			);
			writeFileSync(current, "a new render");
			expect(latestProjectExport(first, env, home)?.path).toBe(current);
			const third = join(home, "other", "demo");
			mkdirSync(third, { recursive: true });
			symlinkSync(join(first, ".fishcut"), join(third, ".fishcut"), "dir");
			expect(latestProjectExport(third, env, home)).toBeNull();
		} finally {
			rmSync(home, { recursive: true, force: true });
		}
	});

	// fb691f63a, 1132cb1bc: custom-workspace renders recorded by older versions remain selectable by timestamp.
	test("the newest verified legacy render wins for any subset and record order", () => {
		const home = realpathSync(
			mkdtempSync(join(tmpdir(), "fc-results-subsets.")),
		);
		try {
			const workspace = join(home, "workspace");
			const project = join(workspace, "projects", "short");
			const exports = join(project, "exports");
			mkdirSync(exports, { recursive: true });
			mkdirSync(join(project, ".fishcut"));
			const files = Array.from({ length: 4 }, (_, i) => {
				const name = `clip-${i}.mp4`;
				const path = join(exports, name);
				writeFileSync(path, "clip");
				utimesSync(path, i + 1, i + 1);
				return { path, line: record(`exports/${name}`, 4, i + 1) };
			});
			for (let mask = 0; mask < 1 << files.length; mask++) {
				const selected = files.filter((_, i) => mask & (1 << i));
				const rows = selected.map((file) => file.line);
				for (const order of [rows, rows.toReversed()]) {
					writeFileSync(join(project, EXPORT_RECORDS), order.join("\n"));
					expect(
						latestProjectExport(project, { FISHCUT_DATA_DIR: workspace }, home)
							?.path,
						`mask ${mask}`,
					).toBe(selected.at(-1)?.path);
				}
			}
		} finally {
			rmSync(home, { recursive: true, force: true });
		}
	});

	test.each(["workspace", "projects"])(
		"a custom %s keeps its recorded project-relative render and writes new renders centrally",
		(kind) => {
			const home = realpathSync(
				mkdtempSync(join(tmpdir(), "fc-local-exports.")),
			);
			try {
				const workspace = join(home, "custom");
				const projects =
					kind === "workspace"
						? join(workspace, "projects")
						: join(home, "videos");
				const project = join(projects, "demo");
				const env =
					kind === "workspace"
						? { FISHCUT_DATA_DIR: workspace }
						: { FISHCUT_PROJECTS_DIR: projects };
				const local = join(project, "exports");
				mkdirSync(local, { recursive: true });
				mkdirSync(join(project, ".fishcut"));
				for (const [name, at] of [
					["video.mp4", 1],
					["unrecorded.mp4", 2],
				] as const) {
					writeFileSync(join(local, name), "old");
					utimesSync(join(local, name), at, at);
				}
				symlinkSync(join(local, "unrecorded.mp4"), join(local, "link.mp4"));
				const currentDir = projectOutputFolder(project, "renders", env, home);
				expect(dirname(dirname(currentDir))).toBe(
					join(home, "Movies", "Fishcut"),
				);
				expect(basename(currentDir)).toBe("renders");
				expect(latestProjectExport(project, env, home)).toBeNull();
				writeFileSync(
					join(project, EXPORT_RECORDS),
					[
						record("exports/video.mp4", 3, 1),
						record("exports/link.mp4", 3, 2),
						record(join(local, "unrecorded.mp4"), 3, 2),
						record("other/unrecorded.mp4", 3, 2),
					].join("\n"),
				);
				expect(latestProjectExport(project, env, home)?.path).toBe(
					join(local, "video.mp4"),
				);
				expect(
					latestProjectExport(
						project,
						{ ...env, FISHCUT_OUTPUT_DIR: join(home, "out") },
						home,
					),
				).toBeNull();
				const fixture = { ...env, FISHCUT_EXIT_WITH_PID: "42" };
				expect(projectOutputFolder(project, "renders", fixture, home)).toBe(
					local,
				);
				expect(latestProjectExport(project, fixture, home)?.path).toBe(
					join(local, "unrecorded.mp4"),
				);
				expect(existsSync(currentDir)).toBe(false);
				const current = join(ensureOutputDirectory(currentDir), "new.mp4");
				writeFileSync(current, "new");
				expect(latestProjectExport(project, env, home)?.path).toBe(current);
			} finally {
				rmSync(home, { recursive: true, force: true });
			}
		},
	);
});
