import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CommandRunner, createDefaultCommands } from "@fishcut/core/commands";
import { createDefaultKinds } from "@fishcut/core/kinds";
import { HISTORY_FILE } from "../src/project.ts";
import { ProjectRegistry } from "../src/projects.ts";

const roots: string[] = [];
afterEach(() => {
	for (const dir of roots.splice(0))
		rmSync(dir, { recursive: true, force: true });
});
function workspace() {
	const root = mkdtempSync(join(tmpdir(), "fishcut-project-recovery-"));
	roots.push(root);
	return {
		root,
		registry: new ProjectRegistry(
			new CommandRunner(createDefaultKinds(), createDefaultCommands()),
			undefined,
			undefined,
			root,
		),
	};
}
const rename = (name: string) => ({
	commands: { type: "document.set_name", params: { name } },
	actor: "human" as const,
	label: name,
});

// cf2cbb7d4, 73e29fcc8: reopen after a write boundary preserves the document on disk, and only the matching history is replayable.
test("reopening at each possible document/history checkpoint either restores matching undo or leaves the saved document alone", () => {
	const { root, registry } = workspace();
	try {
		const folder = join(root, "managed");
		const { project } = registry.open(folder, {
			create: true,
			name: "initial",
		});
		const snapshots: { name: string; document: string; history: string }[] = [];
		for (let revision = 1; revision <= 4; revision++) {
			const name = `edit-${revision}`;
			expect(project.apply(rename(name)).ok).toBe(true);
			snapshots.push({
				name,
				document: readFileSync(join(folder, "document.json"), "utf8"),
				history: readFileSync(join(folder, HISTORY_FILE), "utf8"),
			});
		}
		registry.close(project.id);
		for (const [i, doc] of snapshots.entries())
			for (const [j, hist] of snapshots.entries()) {
				writeFileSync(join(folder, "document.json"), doc.document);
				writeFileSync(join(folder, HISTORY_FILE), hist.history);
				const reopened = registry.open(folder).project;
				expect(reopened.doc.name).toBe(doc.name);
				expect(readFileSync(join(folder, "document.json"), "utf8")).toBe(
					doc.document,
				);
				if (i === j) {
					expect(reopened.undo().map((e) => e.label)).toEqual([doc.name]);
					expect(reopened.redo().map((e) => e.label)).toEqual([doc.name]);
					expect(reopened.doc.name).toBe(doc.name);
				} else {
					expect(reopened.summary()).toMatchObject({
						history_warning: expect.any(String),
					});
					expect(reopened.undo()).toEqual([]);
					expect(reopened.redo()).toEqual([]);
					expect(reopened.doc.name).toBe(doc.name);
				}
				registry.close(reopened.id);
			}
	} finally {
		registry.closeAll();
	}
});

test("a valid latest document cannot restore an invalid earlier undo snapshot", () => {
	const { root, registry } = workspace();
	const folder = join(root, "broken-undo");
	try {
		const { project } = registry.open(folder, { create: true, name: "before" });
		expect(project.apply(rename("after")).ok).toBe(true);
		registry.close(project.id);
		const file = join(folder, HISTORY_FILE);
		const saved = JSON.parse(readFileSync(file, "utf8"));
		saved.nodes[saved.snapshots[saved.undo[0].before].root].version = "broken";
		writeFileSync(file, JSON.stringify(saved));
		const reopened = registry.open(folder).project;
		expect(reopened.summary()).toMatchObject({
			history_warning: expect.any(String),
		});
		expect(reopened.doc.name).toBe("after");
		expect(reopened.undo()).toEqual([]);
	} finally {
		registry.closeAll();
	}
});

// #558, e4b9cd1f3, 6eaba44cf: revisiting a project after editing another must recover its own document and undo history.
test("editing alternating projects and reopening them restores each project's own sequence", () => {
	const { root, registry } = workspace();
	try {
		const model = new Map<string, string[]>();
		for (const name of ["one", "two", "three"]) {
			registry.open(join(root, name), { create: true, name });
			model.set(name, [name]);
		}
		const projects = [...model.keys()];
		for (let sequence = 0; sequence < 9; sequence++) {
			for (const index of [Math.floor(sequence / 3), sequence % 3]) {
				const name = projects[index] as string;
				const prior = model.get(name) as string[];
				const { project } = registry.open(join(root, name));
				expect(project.doc.name).toBe(prior.at(-1) as string);
				const value = `${name}-edit-${prior.length}`;
				expect(project.apply(rename(value)).ok).toBe(true);
				prior.push(value);
			}
			registry.closeAll();
		}
		for (const [name, edits] of model) {
			const { project } = registry.open(join(root, name));
			expect(project.doc.name).toBe(edits.at(-1) as string);
			for (const expected of edits.slice(0, -1).reverse()) {
				expect(project.undo()).toHaveLength(1);
				expect(project.doc.name).toBe(expected);
			}
		}
	} finally {
		registry.closeAll();
	}
});

// V1 de595a0b3: an edit based on an earlier document cannot replace a newer edit, including after closing and reopening it.
test("a stale base cannot change document bytes or history after intervening edits or a restart", () => {
	const { root, registry } = workspace();
	try {
		for (let count = 1; count <= 5; count++) {
			const folder = join(root, `history-${count}`);
			const { project } = registry.open(folder, {
				create: true,
				name: "start",
			});
			const bases = [project.baseRevision];
			for (let n = 0; n < count; n++) {
				expect(project.apply(rename(`name-${n}`)).ok).toBe(true);
				bases.push(project.baseRevision);
			}
			for (const reopen of [false, true]) {
				if (reopen) registry.close(project.id);
				const current = registry.open(folder).project;
				const path = join(folder, "document.json");
				const bytes = readFileSync(path, "utf8");
				const history = readFileSync(join(folder, HISTORY_FILE), "utf8");
				for (const base of bases.filter((b) => b !== current.baseRevision)) {
					expect(() =>
						current.apply({ ...rename("stale"), baseRevision: base }),
					).toThrow();
					expect(readFileSync(path, "utf8")).toBe(bytes);
					expect(readFileSync(join(folder, HISTORY_FILE), "utf8")).toBe(
						history,
					);
					expect(current.doc.name).toBe(`name-${count - 1}`);
				}
			}
		}
	} finally {
		registry.closeAll();
	}
});
