// The default file name of an export or a bundle never replaces a file of another document state, even when the
// revision counter (in memory, 0 after a reopen) comes back to the same number (#947 row 62).
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { CommandRunner, createDefaultCommands } from "@fishcut/core/commands";
import { hashDocument } from "@fishcut/core/document";
import { createDefaultKinds } from "@fishcut/core/kinds";
import { exportBundle } from "../src/bundle.ts";
import { Project } from "../src/project.ts";

const dirs: string[] = [];
afterEach(() => {
	for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const runner = () =>
	new CommandRunner(createDefaultKinds(), createDefaultCommands());

describe("bundle after a restart", () => {
	test("bundle at r1, reopen (r0), edit to r1 with another document, bundle: the first file is intact", async () => {
		const d = mkdtempSync(join("/tmp", "fc-name."));
		dirs.push(d);
		const edit = (p: Project, name: string) =>
			p.apply({
				commands: [{ type: "track.add", params: { id: name, type: "visual" } }],
				actor: "ai",
				label: name,
			});
		const first = Project.open(d, runner(), { create: true, name: "restart" });
		expect(edit(first, "trk_a").ok).toBe(true);
		expect(first.revision).toBe(1);
		const b1 = await exportBundle(first);
		const bytes1 = readFileSync(b1.path);
		// the same state again keeps its name (and overwrites itself)
		expect((await exportBundle(first)).path).toBe(b1.path);
		first.close();

		const second = Project.open(d, runner());
		expect(second.revision).toBe(0);
		expect(edit(second, "trk_b").ok).toBe(true);
		expect(second.revision).toBe(1);
		const b2 = await exportBundle(second);
		expect(b2.revision).toBe(1);
		expect(b2.document_hash).toBe(hashDocument(second.doc));
		expect(b2.document_hash).not.toBe(b1.document_hash);
		expect(b2.path).not.toBe(b1.path);
		expect(b2.path).toContain(`-r1-${b2.document_hash.slice(0, 8)}`);
		expect(existsSync(b1.path)).toBe(true);
		expect(readFileSync(b1.path).equals(bytes1)).toBe(true);
		second.close();
	});
});
