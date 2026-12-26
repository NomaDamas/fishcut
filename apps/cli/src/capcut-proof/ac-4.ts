import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { COMMANDS, isReady } from "../capcut-edit/index.ts";
import type { AcCheck } from "./types.ts";

const TESTSET = "scripts/capcut-proof/testset/testset.json";

// AC-4: docs/capcut/feature-table.md (CapCut basic operation -> draft fields -> `./fishcut capcut` command -> test)
// has a command and a passing test for every row, and the test set covers every row marked renderable.
//   command  a row names the commands that do its operation (the `명령` column). It has a command when every one of
//            them is in the registry of `./fishcut capcut --help` (apps/cli/src/capcut-edit/commands.ts) and writes
//            into CapCut's own draft fields (a command still marked `needsMapping` does not count: it refuses to
//            write). A row whose command column is `-` has nothing to operate (a resource CapCut computes on a server,
//            a value only the app shows): it is counted as exempt and passes by design; AC-3 covers what it means.
//   test     a passing test of apps/cli/test/capcut-commands*.test.ts whose name carries `[feature: <row id>]`. A skipped
//            or failing test does not count. The tests run here (`bun test ... --reporter=junit`) so the result is this
//            run's, not a remembered one.
//   render   a row classified `rendered` that has a render bundle (the last column is not `-`) needs a test draft in
//            the `시험` column (the render test set, goal row 6), because AC-2 compares what that row draws.
// The line reads `rows=N with_command=N with_test=N render_tests=N/N missing=...`; PASS only when nothing is missing.

export interface TableRow {
	readonly id: string;
	readonly cls: string;
	/** True when the command cell is exactly `-`. */
	readonly noCommand: boolean;
	readonly commands: readonly string[];
	/** Tags of the test drafts of the `시험` column (`-` and empty give none). */
	readonly testDrafts: readonly string[];
	readonly bundle: string;
}

/** The rows of the feature table: id, class, command names, test draft tags, render bundle. */
export function parseFeatureTable(text: string): TableRow[] {
	const rows: TableRow[] = [];
	for (const line of text.split("\n")) {
		if (!/^\| `[a-z0-9-]+` \|/.test(line)) continue;
		const cells = line.split("|").map((c) => c.trim());
		const commands = [...(cells[5] ?? "").matchAll(/`([^`]+)`/g)].map(
			(m) => m[1] as string,
		);
		const drafts = cells[6] ?? "";
		const ticked = [...drafts.matchAll(/`([^`]+)`/g)].map(
			(m) => m[1] as string,
		);
		rows.push({
			id: (cells[1] ?? "").replaceAll("`", ""),
			cls: cells[4] ?? "",
			noCommand: cells[5] === "-",
			commands,
			testDrafts:
				ticked.length > 0
					? ticked
					: drafts.split(/[,\s]+/).filter((t) => t !== "" && t !== "-"),
			bundle: cells[7] ?? "",
		});
	}
	return rows;
}

const unescapeXml = (s: string) =>
	s
		.replaceAll("&apos;", "'")
		.replaceAll("&quot;", '"')
		.replaceAll("&lt;", "<")
		.replaceAll("&gt;", ">")
		.replaceAll("&amp;", "&");

/** One test of the JUnit XML of `bun test`, with where it is in its file. */
export interface TestCase {
	readonly name: string;
	readonly file: string;
	readonly line: number;
	readonly assertions: number;
	readonly passed: boolean;
	/** The test failed or errored (a skipped test is neither passed nor failed). */
	readonly failed: boolean;
	/** Row ids named by `[feature: a, b]`. */
	readonly tags: readonly string[];
}

/** Every test of the report (passed or not), read from the attributes of its `<testcase>`. */
export function parseJunit(junit: string): TestCase[] {
	const out: TestCase[] = [];
	for (const m of junit.matchAll(
		/<testcase\b([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase>)/g,
	)) {
		const attrs = m[1] ?? "";
		const attr = (n: string) =>
			new RegExp(`\\b${n}="([^"]*)"`).exec(attrs)?.[1] ?? "";
		const body = m[2] ?? "";
		const tag = /\[feature:\s*([^\]]+)\]/.exec(unescapeXml(attr("name")));
		out.push({
			name: unescapeXml(attr("name")),
			file: attr("file"),
			line: Number(attr("line")) || 0,
			assertions: Number(attr("assertions")) || 0,
			passed: !/<(skipped|failure|error)\b/.test(body),
			failed: /<(failure|error)\b/.test(body),
			tags: tag ? (tag[1] as string).split(/[,\s]+/).filter(Boolean) : [],
		});
	}
	return out;
}

/** Row ids named by `[feature: a, b]` in the names of the tests that passed (JUnit XML of `bun test`). */
export function passedFeatureTags(junit: string): Set<string> {
	return new Set(
		parseJunit(junit)
			.filter((t) => t.passed)
			.flatMap((t) => t.tags),
	);
}

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Whether source text runs the command: `"segment", "split"` as arguments, or the words `segment split` in a string. */
export function runsCommand(source: string, command: string): boolean {
	const words = command.split(/\s+/).filter(Boolean).map(escapeRegExp);
	if (words.length === 0) return false;
	const q = `["'\`]`;
	const asArgs = new RegExp(words.map((w) => `${q}${w}${q}`).join(`\\s*,\\s*`));
	const asText = new RegExp(`${q}[^"'\`]*\\b${words.join("\\s+")}\\b`);
	return asArgs.test(source) || asText.test(source);
}

/**
 * The body of one test: from the end of its title to just above the next test of the same file. `line` is the line
 * bun's JUnit report gives, the line of the title string. The title and anything above it (comments) never count,
 * so a test only counts when its code runs the command, not when its name says so.
 */
export function bodyOf(
	source: string,
	line: number,
	nextLine: number | undefined,
): string {
	const lines = source.split("\n");
	const at = Math.max(0, line - 1);
	const to =
		nextLine === undefined ? lines.length : Math.max(at + 1, nextLine - 3);
	const titleLine = lines[at] ?? "";
	return [afterTitle(titleLine), ...lines.slice(at + 1, to)].join("\n");
}

/** What follows the string literal holding `[feature: ...]` on the title line; nothing when it cannot be found. */
function afterTitle(titleLine: string): string {
	const tag = titleLine.indexOf("[feature:");
	if (tag < 0) return "";
	const open = Math.max(
		titleLine.lastIndexOf('"', tag),
		titleLine.lastIndexOf("'", tag),
		titleLine.lastIndexOf("`", tag),
	);
	if (open < 0) return "";
	const quote = titleLine[open] as string;
	for (let i = tag; i < titleLine.length; i++)
		if (titleLine[i] === quote && titleLine[i - 1] !== "\\")
			return titleLine.slice(i + 1);
	return "";
}

export interface CommandInfo {
	readonly ready: boolean;
	readonly features: readonly string[];
}

export interface RowVerdict {
	readonly id: string;
	readonly exempt: boolean;
	readonly commands: readonly string[];
	readonly missingCommands: readonly string[];
	readonly hasCommand: boolean;
	readonly hasTest: boolean;
	/** The row has a render bundle, so a test draft that is compared with a golden is required. */
	readonly needsRenderTest: boolean;
	readonly hasRenderTest: boolean;
}

export interface TableVerdict {
	readonly rows: readonly RowVerdict[];
	readonly withCommand: number;
	readonly withTest: number;
	readonly exempt: number;
	readonly renderRequired: number;
	readonly renderCovered: number;
	/** `id[command,test,render-test]` per row that lacks something. */
	readonly missing: readonly string[];
	readonly lacking: {
		readonly command: number;
		readonly test: number;
		readonly renderTest: number;
	};
}

export interface JudgeInputs {
	/** Every command of the registry by name. */
	readonly commands: ReadonlyMap<string, CommandInfo>;
	/** Every test of the run (passed or not). */
	readonly tests: readonly TestCase[];
	/** The text of a test file. */
	readonly source: (file: string) => string;
	/** Tags of the test drafts that are compared with a CapCut golden (testset.json). */
	readonly goldenDrafts: ReadonlySet<string>;
	/** Row ids testset.json gives a reason for having no test draft (`no_test_rows`). */
	readonly noTestRows: ReadonlySet<string>;
}

/** The rows that are exempt from command and test: nothing to operate, and the class says why. */
export const isExempt = (r: TableRow): boolean =>
	r.noCommand &&
	(r.cls.startsWith("not-supported") || r.cls.includes("그릴 것 없음"));

export function judgeTable(
	table: readonly TableRow[],
	inputs: JudgeInputs,
): TableVerdict {
	const byFile = new Map<string, number[]>();
	for (const t of inputs.tests)
		byFile.set(t.file, [...(byFile.get(t.file) ?? []), t.line]);
	const exercises = (t: TestCase, commands: readonly string[]): boolean => {
		const lines = (byFile.get(t.file) ?? []).filter((l) => l > t.line);
		const next = lines.length > 0 ? Math.min(...lines) : undefined;
		const body = bodyOf(inputs.source(t.file), t.line, next);
		return commands.some((c) => runsCommand(body, c));
	};
	const rows: RowVerdict[] = table.map((r) => {
		const exempt = isExempt(r);
		const missingCommands = exempt
			? []
			: r.commands.length === 0
				? ["(no command named)"]
				: r.commands.filter((c) => inputs.commands.get(c)?.ready !== true);
		// a ready command that does not list this row among its `features` is not this row's command
		const names = r.commands.filter((c) =>
			inputs.commands.get(c)?.features.includes(r.id),
		);
		const hasCommand =
			exempt || (missingCommands.length === 0 && names.length > 0);
		const needsRenderTest =
			!r.cls.startsWith("not-supported") &&
			r.bundle !== "-" &&
			!inputs.noTestRows.has(r.id);
		return {
			id: r.id,
			exempt,
			commands: r.commands,
			missingCommands,
			hasCommand,
			hasTest:
				exempt ||
				inputs.tests.some(
					(t) =>
						t.passed &&
						t.assertions > 0 &&
						t.tags.includes(r.id) &&
						exercises(t, names),
				),
			needsRenderTest,
			hasRenderTest:
				!needsRenderTest ||
				(r.testDrafts.length > 0 &&
					r.testDrafts.every((d) => inputs.goldenDrafts.has(d))),
		};
	});
	const missing = rows.flatMap((r) => {
		const lacks = [
			...(r.hasCommand ? [] : ["command"]),
			...(r.hasTest ? [] : ["test"]),
			...(r.hasRenderTest ? [] : ["render-test"]),
		];
		return lacks.length === 0 ? [] : [`${r.id}[${lacks.join(",")}]`];
	});
	return {
		rows,
		withCommand: rows.filter((r) => r.hasCommand).length,
		withTest: rows.filter((r) => r.hasTest).length,
		exempt: rows.filter((r) => r.exempt).length,
		renderRequired: rows.filter((r) => r.needsRenderTest).length,
		renderCovered: rows.filter((r) => r.needsRenderTest && r.hasRenderTest)
			.length,
		missing,
		lacking: {
			command: rows.filter((r) => !r.hasCommand).length,
			test: rows.filter((r) => !r.hasTest).length,
			renderTest: rows.filter((r) => !r.hasRenderTest).length,
		},
	};
}

export function summaryLine(v: TableVerdict): string {
	const head = `rows=${v.rows.length} with_command=${v.withCommand} with_test=${v.withTest} render_tests=${v.renderCovered}/${v.renderRequired} exempt=${v.exempt}`;
	if (v.missing.length === 0) return head;
	const shown = v.missing.slice(0, 6).join(" ");
	const more =
		v.missing.length > 6
			? ` ... +${v.missing.length - 6} more (ac-4.json)`
			: "";
	return `${head} missing=${v.missing.length} rows (command=${v.lacking.command} test=${v.lacking.test} render_test=${v.lacking.renderTest}): ${shown}${more}`;
}

const TEST_FILE = /^capcut-commands.*\.test\.ts$/;

export const ac4: AcCheck = async ({ root, runDir, run }) => {
	const tablePath = join(root, "docs/capcut/feature-table.md");
	if (!existsSync(tablePath))
		return { pass: false, summary: `${tablePath} does not exist` };
	const table = parseFeatureTable(readFileSync(tablePath, "utf8"));
	if (table.length === 0)
		return { pass: false, summary: "docs/capcut/feature-table.md has no rows" };

	const testDir = join(root, "apps/cli/test");
	const files = existsSync(testDir)
		? readdirSync(testDir)
				.filter((f) => TEST_FILE.test(f))
				.sort()
				.map((f) => `apps/cli/test/${f}`)
		: [];
	const report = join(runDir, "ac-4-junit.xml");
	let tests: TestCase[] = [];
	let ran = "";
	if (files.length === 0) ran = "no apps/cli/test/capcut-commands*.test.ts";
	else {
		const r = await run(
			[
				"bun",
				"test",
				...files,
				"--reporter=junit",
				`--reporter-outfile=${report}`,
			],
			{ cwd: root, timeoutMs: 300_000 },
		);
		if (!existsSync(report))
			ran = `the command tests did not run (exit ${r.code}${r.timedOut ? ", timed out" : ""}): ${r.stderr.trim().split("\n").slice(-2).join(" | ")}`;
		else {
			tests = parseJunit(readFileSync(report, "utf8"));
			const failed = tests.filter((t) => t.failed);
			// a failing command test fails AC-4 whatever row it belongs to; so does a run that ended badly
			if (failed.length > 0)
				ran = `${failed.length} command tests failed (${failed
					.slice(0, 3)
					.map((t) => t.name.slice(0, 60))
					.join(" | ")})`;
			else if (r.code !== 0 || r.timedOut)
				ran = `the command tests ended with exit ${r.code}${r.timedOut ? " (timed out)" : ""}`;
			else if (tests.length === 0) ran = "the command tests report no test";
		}
	}
	const registry = new Map<string, CommandInfo>(
		COMMANDS.map((c) => [c.name, { ready: isReady(c), features: c.features }]),
	);
	const goldenDrafts = new Set<string>();
	const noTestRows = new Set<string>();
	try {
		const spec = JSON.parse(readFileSync(join(root, TESTSET), "utf8")) as {
			compare_with_golden: string[];
			no_test_rows?: Record<string, string>;
		};
		for (const t of spec.compare_with_golden) goldenDrafts.add(t);
		for (const id of Object.keys(spec.no_test_rows ?? {})) noTestRows.add(id);
	} catch {
		ran = ran || `${TESTSET} is not readable`;
	}
	const sources = new Map<string, string>();
	const verdict = judgeTable(table, {
		commands: registry,
		tests,
		goldenDrafts,
		noTestRows,
		source: (file) => {
			let text = sources.get(file);
			if (text === undefined) {
				const path = join(root, file);
				text = existsSync(path) ? readFileSync(path, "utf8") : "";
				sources.set(file, text);
			}
			return text;
		},
	});
	const summary = ran
		? `${ran}; ${summaryLine(verdict)}`
		: summaryLine(verdict);
	return {
		pass: ran === "" && verdict.missing.length === 0,
		summary,
		detail: {
			verdict,
			registry: COMMANDS.map((c) => ({
				name: c.name,
				features: c.features,
				ready: isReady(c),
				needsMapping: c.needsMapping ?? null,
			})),
			passed_features: [
				...new Set(tests.filter((t) => t.passed).flatMap((t) => t.tags)),
			].sort(),
			test_files: files,
		},
	};
};
