// #1812: the projects a daemon has open are kept in the data folder (`open-projects.json`), so the next daemon opens
// them again: also the ones outside the projects folder, which only a person's `open` ever brought in. A removal from
// the list (목록에서 빼기, `POST /api/projects/:id/close`) takes the project out of the file; a daemon that stops does
// not. A folder that cannot be opened is skipped with one log line and is not remembered again.
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { createDocument, serializeDocument } from "@fishcut/core/document";
import { Daemon } from "../src/daemon.ts";
import { OPEN_PROJECTS_FILE } from "../src/open-projects.ts";

const roots: string[] = [];
const daemons: Daemon[] = [];
afterEach(async () => {
	for (const d of daemons.splice(0)) await d.stop();
	for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

function root(): string {
	// /tmp is /private/tmp on macOS: the daemon names projects by their physical path
	const r = realpathSync(mkdtempSync(join("/tmp", "fc-open.")));
	roots.push(r);
	return r;
}

function launch(r: string): Daemon {
	const daemon = new Daemon({
		dataDir: join(r, "data"),
		projectsRoot: join(r, "projects"),
		gitSha: "test",
	});
	daemons.push(daemon);
	daemon.start();
	return daemon;
}

const file = (r: string) => join(r, "data", OPEN_PROJECTS_FILE);
const listed = (r: string): string[] =>
	(
		JSON.parse(readFileSync(file(r), "utf8")) as {
			projects: { path: string }[];
		}
	).projects.map((p) => p.path);

const removedOf = (r: string): string[] =>
	(JSON.parse(readFileSync(file(r), "utf8")) as { removed: string[] }).removed;

describe("open projects survive a restart", () => {
	// 9fd104744, 1db3a50f2: every open/close history for a managed or external folder
	// has the same observable result as its final action, including after two restarts.
	test("restarts preserve the modeled membership of generated open and close histories", async () => {
		const r = root();
		let daemon = launch(r);
		const expected = new Set<string>();
		for (const parent of [r, join(r, "projects")]) {
			for (let mask = 0; mask < 8; mask++) {
				const path = join(parent, `sequence-${mask}`);
				const { project } = daemon.projects.open(path, { create: true });
				expected.add(path);
				for (let step = 0; step < 3; step++) {
					if ((mask & (1 << step)) !== 0) {
						daemon.projects.open(path);
						expected.add(path);
					} else if (expected.delete(path)) {
						daemon.projects.close(project.id);
					}
				}
			}
		}
		for (let restart = 0; restart < 2; restart++) {
			await daemon.stop();
			expect(listed(r).sort()).toEqual([...expected].sort());
			daemon = launch(r);
			expect(
				daemon.projects
					.list()
					.map((p) => p.dir)
					.sort(),
			).toEqual([...expected].sort());
		}
	});

	test("projects outside the projects folder are open again, with their order and last-opened time", async () => {
		const r = root();
		const first = launch(r);
		const a = first.projects.open(join(r, "outside-a"), { create: true });
		const b = first.projects.open(join(r, "outside-b"), { create: true });
		const m = first.projects.open(join(r, "projects", "managed"), {
			create: true,
		});
		// opened again later: it is the newest now, and the file says so
		await Bun.sleep(5);
		first.projects.open(a.project.dir);
		expect(statSync(file(r)).mode & 0o777).toBe(0o600);
		const before = new Map(
			first.projects.list().map((p) => [p.id, p.openedAt.toISOString()]),
		);
		await first.stop();
		// the shutdown closed every project in memory and left the list as it was
		expect(listed(r).sort()).toEqual(
			[a.project.dir, b.project.dir, m.project.dir].sort(),
		);

		const second = launch(r);
		const open = second.projects.list();
		expect(open.map((p) => p.id).sort()).toEqual(
			[a.project.id, b.project.id, m.project.id].sort(),
		);
		for (const p of open)
			expect(p.openedAt.toISOString()).toBe(before.get(p.id) as string);
	});

	test("a removed project stays removed; only the explicit close takes it out of the list", async () => {
		const r = root();
		const first = launch(r);
		const keep = first.projects.open(join(r, "keep"), { create: true });
		const drop = first.projects.open(join(r, "drop"), { create: true });
		first.projects.close(drop.project.id);
		expect(listed(r)).toEqual([keep.project.dir]);
		await first.stop();
		expect(listed(r)).toEqual([keep.project.dir]);

		const second = launch(r);
		expect(second.projects.list().map((p) => p.dir)).toEqual([
			keep.project.dir,
		]);
		expect(() => second.projects.get(drop.project.id)).toThrow();
	});

	test("a project inside the projects folder that was removed stays removed; opening that folder again brings it back; a new folder is still found", async () => {
		const r = root();
		const first = launch(r);
		const inside = (name: string) => join(r, "projects", name);
		const keep = first.projects.open(inside("keep"), { create: true });
		const drop = first.projects.open(inside("drop"), { create: true });
		first.projects.close(drop.project.id);
		await first.stop();
		// a project put into the folder while no daemon runs (an adoption, a copy) is not a removed one
		const fresh = inside("fresh");
		mkdirSync(fresh, { recursive: true });
		writeFileSync(
			join(fresh, "document.json"),
			serializeDocument(createDocument({ name: "fresh" })),
		);

		const second = launch(r);
		expect(
			second.projects
				.list()
				.map((p) => p.dir)
				.sort(),
		).toEqual([keep.project.dir, fresh].sort());
		// the person opens the removed folder again ("기존 폴더 열기"): it is an ordinary project again
		second.projects.open(drop.project.dir);
		await second.stop();
		const third = launch(r);
		expect(
			third.projects
				.list()
				.map((p) => p.dir)
				.sort(),
		).toEqual([keep.project.dir, drop.project.dir, fresh].sort());
	});

	test("a removed folder that is gone is forgotten", async () => {
		const r = root();
		const first = launch(r);
		const { project } = first.projects.open(join(r, "projects", "drop"), {
			create: true,
		});
		first.projects.close(project.id);
		await first.stop();
		expect(removedOf(r)).toEqual([project.dir]);
		rmSync(project.dir, { recursive: true, force: true });
		launch(r);
		expect(removedOf(r)).toEqual([]);
	});

	test("a folder that is gone, or has no document, is skipped with a log line and the daemon starts", async () => {
		const r = root();
		const first = launch(r);
		const keep = first.projects.open(join(r, "keep"), { create: true });
		const gone = first.projects.open(join(r, "gone"), { create: true });
		const empty = first.projects.open(join(r, "empty"), { create: true });
		await first.stop();
		rmSync(gone.project.dir, { recursive: true, force: true });
		rmSync(join(empty.project.dir, "document.json"));

		const log = spyOn(console, "error").mockImplementation(() => {});
		try {
			const second = launch(r);
			expect(second.projects.list().map((p) => p.dir)).toEqual([
				keep.project.dir,
			]);
			const lines = log.mock.calls.filter((c) =>
				String(c[0]).includes("project could not be opened at startup"),
			);
			const paths = lines.map((c) => (c[1] as { path: string }).path);
			expect(paths.sort()).toEqual(
				[gone.project.dir, empty.project.dir].sort(),
			);
		} finally {
			log.mockRestore();
		}
		// the list now names what is open
		expect(listed(r)).toEqual([keep.project.dir]);
	});

	test("an unreadable list does not stop the daemon: the projects folder is still scanned", async () => {
		const r = root();
		const first = launch(r);
		const managed = first.projects.open(join(r, "projects", "managed"), {
			create: true,
		});
		await first.stop();
		writeFileSync(file(r), "{not json");

		const log = spyOn(console, "error").mockImplementation(() => {});
		try {
			const second = launch(r);
			expect(second.projects.list().map((p) => p.dir)).toEqual([
				managed.project.dir,
			]);
			expect(
				log.mock.calls.some((c) => String(c[0]).includes(OPEN_PROJECTS_FILE)),
			).toBe(true);
		} finally {
			log.mockRestore();
		}
	});

	test("a list that cannot be written does not fail an open", () => {
		const r = root();
		mkdirSync(file(r), { recursive: true });
		const log = spyOn(console, "error").mockImplementation(() => {});
		try {
			const daemon = launch(r);
			const { project } = daemon.projects.open(join(r, "p"), { create: true });
			expect(daemon.projects.get(project.id)).toBe(project);
			expect(existsSync(project.dir)).toBe(true);
			expect(
				log.mock.calls.some((c) => String(c[0]).includes(OPEN_PROJECTS_FILE)),
			).toBe(true);
		} finally {
			log.mockRestore();
		}
	});
});
