// Tests of the AC-5 feature-to-test table checker (e2e/feature-table.ts) on small temp trees.
import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
	checkFeatureTable,
	formatTable,
	loadFeatures,
	summaryLine,
} from "../e2e/feature-table.ts";
import { cleanTemps, REPO_ROOT, sh, tempDir, writeFiles } from "./helpers.ts";

afterAll(cleanTemps);

const CLI = join(REPO_ROOT, "scripts/proof/e2e/feature-table.ts");

function features(ids: string[]): string {
	return JSON.stringify({
		features: ids.map((id) => ({ id, label: id })),
	});
}

/** A tree with the given files and a features file; returns the folder and the features path. */
function tree(ids: string[], files: Record<string, string>) {
	const root = tempDir("fishcutft.");
	writeFiles(root, { "features.json": features(ids) });
	for (const [path, text] of Object.entries(files)) {
		const dir = join(root, path.split("/").slice(0, -1).join("/"));
		writeFiles(dir, { [path.split("/").at(-1) ?? path]: text });
	}
	return { root, featuresFile: join(root, "features.json") };
}

describe("approved feature list", () => {
	test("features.json holds the approved basic-edit list with unique kebab-case ids", () => {
		const list = loadFeatures();
		expect(list.length).toBeGreaterThanOrEqual(20);
		for (const id of [
			"segment-split",
			"segment-trim",
			"segment-move",
			"segment-delete",
			"layer-order",
			"keyframes",
			"export-mp4",
			"undo-drag-one-entry",
			"undo-ai-turn-one-entry",
			"ai-edit-undoable-in-ui",
		])
			expect(list.map((f) => f.id)).toContain(id);
		expect(new Set(list.map((f) => f.id)).size).toBe(list.length);
	});

	test("a features file with a duplicate or non-kebab id is rejected", () => {
		const dup = tree(["a", "a"], {});
		expect(() => loadFeatures(dup.featuresFile)).toThrow(
			/duplicate feature id a/,
		);
		const bad = tree(["Not_Kebab"], {});
		expect(() => loadFeatures(bad.featuresFile)).toThrow(/not kebab-case/);
	});
});

describe("feature table", () => {
	const both = `
// covers(command): split, trim
test("split and trim in the command layer", () => {});
`;
	const ui = `
// covers(ui): split
test("split from the screen", async () => {});
/* covers(ui): trim */
it("trim from the screen", async () => {});
`;

	test("every feature with a command test and a UI test: complete", () => {
		const t = tree(["split", "trim"], {
			"packages/core/commands/split.test.ts": both,
			"apps/web/e2e/edit.e2e.ts": ui,
		});
		const report = checkFeatureTable(t);
		expect(report.problems).toEqual([]);
		expect(report.complete).toBe(true);
		expect(
			report.rows.map((r) => [r.id, r.command.length, r.ui.length]),
		).toEqual([
			["split", 1, 1],
			["trim", 1, 1],
		]);
		expect(summaryLine(report)).toBe(
			"feature table: 2 of 2 features have both a command test and a UI test",
		);
	});

	test("a tag above describe counts, and a feature may be covered from several files", () => {
		const t = tree(["move"], {
			"packages/core/a.test.ts": `// covers(command): move\ndescribe("move", () => {});\n`,
			"apps/cli/b.test.ts": `// covers(command): move\ntest("again", () => {});\n`,
			"apps/web/a.e2e.ts": `// covers(ui): move\ntest("y", () => {});\n`,
		});
		const r = checkFeatureTable(t);
		expect(r.complete).toBe(true);
		expect(r.rows[0]?.command.map((c) => c.file)).toEqual([
			"apps/cli/b.test.ts",
			"packages/core/a.test.ts",
		]);
	});

	test("a feature missing its UI test, or its command test, is listed and the check fails", async () => {
		const t = tree(["split", "trim"], {
			"packages/core/a.test.ts": `// covers(command): split\ntest("x", () => {});\n`,
			"apps/web/a.e2e.ts": `// covers(ui): trim\ntest("y", () => {});\n`,
		});
		const r = checkFeatureTable(t);
		expect(r.complete).toBe(false);
		const lines = formatTable(r);
		expect(lines.some((l) => /^split\s+ok \(1\)\s+MISSING$/.test(l))).toBe(
			true,
		);
		expect(lines.some((l) => /^trim\s+MISSING\s+ok \(1\)$/.test(l))).toBe(true);
		expect(lines.at(-1)).toBe(
			"feature table: 0 of 2 features have both a command test and a UI test (missing command: 1, missing ui: 1)",
		);
		const cli = await sh([
			"bun",
			CLI,
			"--root",
			t.root,
			"--features",
			t.featuresFile,
		]);
		expect(cli.code).toBe(1);
		expect(cli.stdout.trim().split("\n").at(-1)).toBe(lines.at(-1));
	});

	test("the CLI exits 0 on a complete tree and prints the counts as JSON on request", async () => {
		const t = tree(["split"], {
			"packages/core/a.test.ts": `// covers(command): split\ntest("x", () => {});\n`,
			"apps/web/a.e2e.ts": `// covers(ui): split\ntest("y", () => {});\n`,
		});
		const args = ["--root", t.root, "--features", t.featuresFile];
		const text = await sh(["bun", CLI, ...args]);
		expect(text.code).toBe(0);
		expect(text.stdout).toMatch(/^split\s+ok \(1\)\s+ok \(1\)$/m);
		const json = await sh(["bun", CLI, ...args, "--json"]);
		expect(json.code).toBe(0);
		const parsed = JSON.parse(json.stdout);
		expect(parsed.complete).toBe(true);
		expect(parsed.rows[0].command[0]).toEqual({
			kind: "command",
			id: "split",
			file: "packages/core/a.test.ts",
			line: 1,
		});
	});

	test("a typo in a feature id is an error, not a quiet gap", () => {
		const t = tree(["split"], {
			"packages/core/a.test.ts": `// covers(command): spilt\ntest("x", () => {});\n`,
		});
		const r = checkFeatureTable(t);
		expect(r.problems).toEqual([
			{
				file: "packages/core/a.test.ts",
				line: 1,
				message: "unknown feature id 'spilt' (not in features.json)",
			},
		]);
		expect(r.complete).toBe(false);
	});

	test("malformed tags and tags above something that is not a test are errors", () => {
		const t = tree(["split"], {
			"packages/core/a.test.ts": [
				"// covers: split",
				'test("no kind", () => {});',
				"// covers(cmd): split",
				'test("wrong kind", () => {});',
				"// covers(command): split",
				"const helper = 1;",
				'test("tag is two lines up", () => {});',
				"// covers(command): split",
				"",
				"// an ordinary comment between the tag and its test is fine",
				'test("counted", () => {});',
				"",
			].join("\n"),
		});
		const r = checkFeatureTable(t);
		expect(r.problems.map((p) => [p.line, p.message])).toEqual([
			[1, expect.stringContaining("malformed tag")],
			[3, expect.stringContaining("malformed tag")],
			[5, "the tag is not directly above a test (test, it or describe)"],
		]);
		expect(r.rows[0]?.command.map((c) => c.line)).toEqual([8]);
	});

	test("a tag above test.skip or test.todo is reported and does not count; skipIf and each do", () => {
		const t = tree(["split", "trim", "move"], {
			"packages/core/a.test.ts": [
				"// covers(command): split",
				'test.skip("later", () => {});',
				"// covers(command): trim",
				'test.todo("someday");',
				"// covers(command): move",
				'test.skipIf(process.platform === "win32")("works", () => {});',
				"",
			].join("\n"),
		});
		const r = checkFeatureTable(t);
		expect(r.skipped.map((c) => c.id)).toEqual(["split", "trim"]);
		expect(r.rows.map((x) => x.command.length)).toEqual([0, 0, 1]);
		expect(
			formatTable(r).some((l) =>
				l.startsWith("skipped packages/core/a.test.ts:1:"),
			),
		).toBe(true);
	});

	test("tags count only in test files under the searched folders", () => {
		const t = tree(["split"], {
			"packages/core/commands/split.ts": `// covers(command): split\ntest("not a test file", () => {});\n`,
			"packages/core/node_modules/dep/x.test.ts": `// covers(command): split\ntest("vendored", () => {});\n`,
			"scripts/proof/tests/y.test.ts": `// covers(ui): split\ntest("the harness's own test", () => {});\n`,
			"apps/web/z.spec.ts": `// covers(ui): split\ntest("spec file", () => {});\n`,
		});
		const r = checkFeatureTable(t);
		expect(r.rows[0]?.command).toEqual([]);
		expect(r.rows[0]?.ui.map((c) => c.file)).toEqual(["apps/web/z.spec.ts"]);
	});

	test("on the real tree the CLI lists every approved feature and ends with the summary line", async () => {
		const r = await sh(["bun", CLI]);
		const lines = r.stdout.trim().split("\n");
		for (const f of loadFeatures())
			expect(lines.some((l) => l.startsWith(`${f.id} `))).toBe(true);
		expect(lines.at(-1)).toMatch(
			/^feature table: \d+ of \d+ features have both a command test and a UI test/,
		);
		// exit code and the summary agree: 0 only when nothing is missing and no tag is wrong
		const complete = !/\(missing|tag problems/.test(lines.at(-1) ?? "");
		expect(r.code).toBe(complete ? 0 : 1);
	});
});
