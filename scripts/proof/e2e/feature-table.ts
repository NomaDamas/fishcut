// AC-5 feature-to-test table: every approved basic-edit feature (features.json) needs at least one command test
// and one UI test. A test claims a feature with a tag comment directly above it:
//
//     // covers(command): segment-split, segment-trim
//     test("split cuts one segment into two", () => { ... });
//
//     // covers(ui): segment-split
//     test("the split button splits the selected clip", async () => { ... });
//
// - `covers(command)` marks a test that runs the command layer (core, CLI, daemon API); `covers(ui)` marks a test
//   that drives the screen (the browser or Electron harness).
// - Ids are the `id` values in features.json, separated by commas or spaces; an unknown id is an error, so a typo
//   cannot leave a feature quietly uncovered.
// - The tag counts only above `test(`, `it(` or `describe(` (also `test.skipIf(...)`, `test.each(...)`) inside a
//   test file: `*.test.ts[x]`, `*.spec.ts[x]`, `*.e2e.ts[x]`. A tag above anything else is an error, and a tag
//   above `test.skip` or `test.todo` is reported but does not count.
// - Searched: apps/, packages/ and scripts/proof/e2e/scenarios/. The harness's own tests are not searched.
//
//   bun scripts/proof/e2e/feature-table.ts [--root <folder>] [--features <file>] [--json]
// Prints the table, the problems and a last summary line. Exit 0 when every feature has both, 1 when something is
// missing or a tag is wrong, 2 when features.json cannot be read.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import { E2E_DIR, REPO_ROOT } from "./tools.ts";

export type Kind = "command" | "ui";

export interface Feature {
	id: string;
	label: string;
}

export interface Claim {
	kind: Kind;
	id: string;
	file: string;
	line: number;
}

export interface Problem {
	file: string;
	line: number;
	message: string;
}

export interface FeatureRow {
	id: string;
	label: string;
	command: Claim[];
	ui: Claim[];
}

export interface TableReport {
	rows: FeatureRow[];
	problems: Problem[];
	/** Tags above test.skip / test.todo: reported, not counted. */
	skipped: Claim[];
	complete: boolean;
}

export const FEATURES_FILE = join(E2E_DIR, "features.json");
export const TEST_ROOTS = ["apps", "packages", "scripts/proof/e2e/scenarios"];
const SKIP_DIRS = new Set(["node_modules", ".git", "dist", ".run"]);
const TEST_FILE = /\.(test|spec|e2e)\.tsx?$/;
const COMMENT_LINE = /^\s*(\/\/|\/\*|\*)/;
const TAG_START = /^\s*(?:\/\/|\/\*+|\*)\s*covers(?=[(:])(.*)$/;
const TAG_BODY = /^\((command|ui)\):\s*(.+?)\s*(?:\*\/)?\s*$/;
const TEST_CALL = /^\s*(test|it|describe)(\.(\w+))?\s*[(.]/;

export function loadFeatures(file = FEATURES_FILE): Feature[] {
	const data = JSON.parse(readFileSync(file, "utf8")) as {
		features?: Feature[];
	};
	const features = data.features;
	if (!Array.isArray(features) || features.length === 0)
		throw new Error(`${file}: "features" must be a non-empty array`);
	const seen = new Set<string>();
	for (const f of features) {
		if (!/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/.test(f.id ?? ""))
			throw new Error(`${file}: feature id '${f.id}' is not kebab-case`);
		if (seen.has(f.id))
			throw new Error(`${file}: duplicate feature id ${f.id}`);
		seen.add(f.id);
	}
	return features;
}

function walk(dir: string, out: string[]): void {
	if (!existsSync(dir)) return;
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		if (entry.isDirectory()) {
			if (!SKIP_DIRS.has(entry.name)) walk(join(dir, entry.name), out);
		} else if (TEST_FILE.test(entry.name)) {
			out.push(join(dir, entry.name));
		}
	}
}

export function checkFeatureTable(
	options: { root?: string; featuresFile?: string; testRoots?: string[] } = {},
): TableReport {
	const root = resolve(options.root ?? REPO_ROOT);
	const features = loadFeatures(options.featuresFile);
	const known = new Set(features.map((f) => f.id));
	const rows = new Map<string, FeatureRow>(
		features.map((f) => [f.id, { ...f, command: [], ui: [] }]),
	);
	const problems: Problem[] = [];
	const skipped: Claim[] = [];

	const files: string[] = [];
	for (const dir of options.testRoots ?? TEST_ROOTS)
		walk(join(root, dir), files);
	files.sort();

	for (const path of files) {
		const file = relative(root, path);
		const lines = readFileSync(path, "utf8").split("\n");
		for (const [index, text] of lines.entries()) {
			const start = TAG_START.exec(text);
			if (!start) continue;
			const line = index + 1;
			const body = TAG_BODY.exec((start[1] ?? "").trim());
			if (!body) {
				problems.push({
					file,
					line,
					message:
						"malformed tag; write `// covers(command): feature-id` or `// covers(ui): feature-id`",
				});
				continue;
			}
			const kind = body[1] as Kind;
			const ids = (body[2] ?? "").split(/[\s,]+/).filter(Boolean);

			// the first line below that is not blank and not a comment (other tags may be stacked)
			let next = index + 1;
			while (
				next < lines.length &&
				((lines[next] ?? "").trim() === "" ||
					COMMENT_LINE.test(lines[next] ?? ""))
			)
				next++;
			const call = TEST_CALL.exec(lines[next] ?? "");
			const unusable = !call
				? "the tag is not directly above a test (test, it or describe)"
				: call[3] === "skip" || call[3] === "todo"
					? "skip"
					: null;

			for (const id of ids) {
				if (!known.has(id)) {
					problems.push({
						file,
						line,
						message: `unknown feature id '${id}' (not in features.json)`,
					});
					continue;
				}
				const claim: Claim = { kind, id, file, line };
				if (unusable === "skip") skipped.push(claim);
				else if (unusable) problems.push({ file, line, message: unusable });
				else rows.get(id)?.[kind].push(claim);
			}
		}
	}

	const list = [...rows.values()];
	const complete =
		problems.length === 0 &&
		list.every((row) => row.command.length > 0 && row.ui.length > 0);
	return { rows: list, problems, skipped, complete };
}

export function summaryLine(report: TableReport): string {
	const total = report.rows.length;
	const both = report.rows.filter(
		(r) => r.command.length > 0 && r.ui.length > 0,
	).length;
	const noCommand = report.rows.filter((r) => r.command.length === 0).length;
	const noUi = report.rows.filter((r) => r.ui.length === 0).length;
	const base = `feature table: ${both} of ${total} features have both a command test and a UI test`;
	const notes: string[] = [];
	if (noCommand || noUi)
		notes.push(`missing command: ${noCommand}, missing ui: ${noUi}`);
	if (report.problems.length)
		notes.push(`tag problems: ${report.problems.length}`);
	return notes.length ? `${base} (${notes.join("; ")})` : base;
}

/** The table, then the problems, then the summary line last. */
export function formatTable(report: TableReport): string[] {
	const width = Math.max(...report.rows.map((r) => r.id.length), 7);
	const cell = (claims: Claim[]) =>
		claims.length ? `ok (${claims.length})` : "MISSING";
	const lines = [`${"feature".padEnd(width)}  command   ui`];
	for (const row of report.rows)
		lines.push(
			`${row.id.padEnd(width)}  ${cell(row.command).padEnd(8)}  ${cell(row.ui)}`,
		);
	for (const p of report.problems)
		lines.push(`problem ${p.file}:${p.line}: ${p.message}`);
	for (const c of report.skipped)
		lines.push(
			`skipped ${c.file}:${c.line}: covers(${c.kind}) ${c.id} sits above a skipped test and does not count`,
		);
	lines.push(summaryLine(report));
	return lines;
}

if (import.meta.main) {
	const { values } = parseArgs({
		args: Bun.argv.slice(2),
		options: {
			root: { type: "string" },
			features: { type: "string" },
			json: { type: "boolean" },
		},
	});
	let report: TableReport;
	try {
		report = checkFeatureTable({
			root: values.root,
			featuresFile: values.features,
		});
	} catch (error) {
		console.error((error as Error).message);
		process.exit(2);
	}
	if (values.json) {
		console.log(JSON.stringify({ ...report, summary: summaryLine(report) }));
	} else {
		for (const line of formatTable(report)) console.log(line);
	}
	process.exit(report.complete ? 0 : 1);
}
