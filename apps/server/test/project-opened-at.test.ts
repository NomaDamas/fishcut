// The start window's 마지막으로 연 시각 (#1733): a project is stamped when the daemon opens it and again when any client
// opens the same folder again, and the summary carries it as `opened_at` (an ISO time). The list keeps the order the
// projects were first opened in, so the time is the only thing that says which was opened last.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CommandRunner, createDefaultCommands } from "@fishcut/core/commands";
import { createDefaultKinds } from "@fishcut/core/kinds";
import { ProjectRegistry } from "../src/projects.ts";

const dirs: string[] = [];
afterEach(() => {
	for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const registry = () =>
	new ProjectRegistry(
		new CommandRunner(createDefaultKinds(), createDefaultCommands()),
	);
const folder = (name: string) => {
	const root = mkdtempSync(join(tmpdir(), "fc-opened."));
	dirs.push(root);
	return join(root, name);
};
const later = () => Bun.sleep(8);

describe("opened_at", () => {
	test("a new project is stamped now and the summary says it as an ISO time", () => {
		const before = Date.now();
		const reg = registry();
		const { project } = reg.open(folder("a"), { create: true, name: "a" });
		expect(project.openedAt.getTime()).toBeGreaterThanOrEqual(before);
		const summary = project.summary() as { opened_at: string };
		expect(summary.opened_at).toBe(project.openedAt.toISOString());
		project.close();
	});

	test("opening an open project again is an open: it is stamped again and keeps its place in the list", async () => {
		const reg = registry();
		const a = reg.open(folder("a"), { create: true, name: "a" }).project;
		await later();
		const b = reg.open(folder("b"), { create: true, name: "b" }).project;
		expect(b.openedAt.getTime()).toBeGreaterThan(a.openedAt.getTime());
		await later();
		const again = reg.open(a.dir);
		expect(again.opened).toBe(false);
		expect(again.project).toBe(a);
		expect(a.openedAt.getTime()).toBeGreaterThan(b.openedAt.getTime());
		// the list order is the order of the first open; only the time moved
		expect(reg.list().map((p) => p.id)).toEqual([a.id, b.id]);
		reg.closeAll();
	});

	test("a refused open (create over an open project) does not stamp it", async () => {
		const reg = registry();
		const dir = folder("a");
		const a = reg.open(dir, { create: true, name: "a" }).project;
		const stamped = a.openedAt.getTime();
		await later();
		expect(() => reg.open(dir, { create: true })).toThrow();
		expect(a.openedAt.getTime()).toBe(stamped);
		reg.closeAll();
	});
});
