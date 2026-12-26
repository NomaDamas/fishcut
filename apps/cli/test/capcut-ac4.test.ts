// AC-4 of the capcut Proof: the feature table is read, the registry and the passing tests are matched to its rows.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	ac4,
	type JudgeInputs,
	judgeTable,
	parseFeatureTable,
	parseJunit,
	passedFeatureTags,
	summaryLine,
} from "../src/capcut-proof/ac-4.ts";
import type { Runner } from "../src/capcut-proof/types.ts";

const TABLE = `| id | CapCut 기능 | 초안 필드 | 분류 | 명령 | 시험 | 렌더 묶음 |
|---|---|---|---|---|---|---|
| \`timing\` | 나누기 | \`segment\` | rendered | \`segment split\`, \`segment move\` | - | 1 |
| \`opacity\` | 불투명도 | \`clip.alpha\` | rendered | \`segment opacity\` | t-opacity | 1 |
| \`face\` | 얼굴 | \`effects\` | not-supported | - | - | 5 |
| \`meta\` | 표시 | \`marks\` | rendered (그릴 것 없음) | - | - | - |
`;

const tc = (
	name: string,
	line: number,
	body = "",
	assertions = 3,
	file = "apps/cli/test/capcut-commands.test.ts",
) =>
	`<testcase name="${name}" classname="a" file="${file}" line="${line}" assertions="${assertions}"${body === "" ? " />" : `>${body}</testcase>`}`;

const JUNIT = `<testsuites><testsuite>
${tc("split works [feature: timing]", 10)}
${tc("opacity works [feature: opacity]", 20, "<skipped />")}
${tc("broken [feature: face]", 30, "<failure message='x' />")}
${tc("it&apos;s tagged twice [feature: meta, canvas-ratio]", 40)}
${tc("no tag", 50)}
</testsuite></testsuites>`;

/** The test file those cases point at: what each test runs, by line. */
const SOURCE = [
	...Array.from({ length: 9 }, () => ""),
	'test("split works [feature: timing]", () => { cli(["segment", "split", "d"]); });',
	...Array.from({ length: 29 }, () => ""),
	'test("it\'s tagged twice [feature: meta, canvas-ratio]", () => { expect(1).toBe(1); });',
	...Array.from({ length: 20 }, () => ""),
].join("\n");

const info = (features: string[], ready = true) => ({ ready, features });
const inputs = (
	commands: Record<string, { ready: boolean; features: string[] }>,
	over: Partial<JudgeInputs> = {},
): JudgeInputs => ({
	commands: new Map(Object.entries(commands)),
	tests: parseJunit(JUNIT),
	source: () => SOURCE,
	goldenDrafts: new Set(["t-timing", "t-opacity"]),
	noTestRows: new Set(),
	...over,
});

describe("table and test report", () => {
	test("rows are read with their commands, class, test draft and bundle", () => {
		const rows = parseFeatureTable(TABLE);
		expect(rows.map((r) => r.id)).toEqual([
			"timing",
			"opacity",
			"face",
			"meta",
		]);
		expect(rows[0]?.commands).toEqual(["segment split", "segment move"]);
		expect(rows[2]?.commands).toEqual([]);
		expect(rows[2]?.noCommand).toBe(true);
		expect(rows[1]).toMatchObject({ testDrafts: ["t-opacity"], bundle: "1" });
	});

	test("only passing tests count; a skipped or failing test does not", () => {
		expect([...passedFeatureTags(JUNIT)].sort()).toEqual([
			"canvas-ratio",
			"meta",
			"timing",
		]);
	});

	test("a row needs every command ready and a passing test that runs it; exempt rows pass; rendered rows need a compared test draft", () => {
		const rows = parseFeatureTable(TABLE);
		const v = judgeTable(
			rows,
			inputs({
				"segment split": info(["timing"]),
				"segment move": info(["timing"], false),
			}),
		);
		expect(v.missing).toEqual([
			"timing[command,render-test]",
			"opacity[command,test]",
		]);
		expect(v.exempt).toBe(2);
		expect(v.renderRequired).toBe(2);
		expect(v.renderCovered).toBe(1);
	});

	test("a complete table passes, and a tagged test that never runs the row's command does not count", () => {
		const table = parseFeatureTable(
			TABLE.replace("| - | 1 |\n| `opacity`", "| t-timing | 1 |\n| `opacity`"),
		);
		const commands = {
			"segment split": info(["timing"]),
			"segment move": info(["timing"]),
			"segment opacity": info(["opacity"]),
		};
		const tests = parseJunit(
			JUNIT.replace("<skipped />", "").replace("<failure message='x' />", ""),
		);
		// opacity's test is at line 20, where the fake file has nothing: it exercises no command
		expect(judgeTable(table, inputs(commands, { tests })).missing).toEqual([
			"opacity[test]",
		]);
		const lines = SOURCE.split("\n");
		lines[19] =
			'test("opacity works [feature: opacity]", () => { cli(["segment", "opacity", "d"]); });';
		const ok = judgeTable(
			table,
			inputs(commands, { tests, source: () => lines.join("\n") }),
		);
		expect(ok.missing).toEqual([]);
		expect(summaryLine(ok)).toBe(
			"rows=4 with_command=4 with_test=4 render_tests=2/2 exempt=2",
		);
	});

	test("a test with no assertion, or a command that does not list the row, gives no command or test", () => {
		const table = parseFeatureTable(TABLE).slice(0, 1);
		const empty = parseJunit(
			JUNIT.replace('line="10" assertions="3"', 'line="10" assertions="0"'),
		);
		const v = judgeTable(
			table,
			inputs(
				{
					"segment split": info(["timing"]),
					"segment move": info(["timing"]),
				},
				{ tests: empty },
			),
		);
		expect(v.rows[0]?.hasTest).toBe(false);
		const other = judgeTable(
			table,
			inputs({
				"segment split": info(["opacity"]),
				"segment move": info(["opacity"]),
			}),
		);
		expect(other.rows[0]?.hasCommand).toBe(false);
	});

	test("`-` exempts only a row that has nothing to operate; any other row without a command lacks one", () => {
		const table = parseFeatureTable(
			`${TABLE}| \`ghost\` | x | y | rendered | - | - | - |\n| \`blank\` | x | y | rendered | later | - | - |\n`,
		);
		const v = judgeTable(table, inputs({}));
		expect(v.rows.find((r) => r.id === "ghost")?.exempt).toBe(false);
		expect(v.missing).toContain("ghost[command,test]");
		expect(v.missing).toContain("blank[command,test]");
	});

	// caaa0c4fb: changing a title, a preceding comment, or the source line must not change
	// whether this passing test actually called the command from its feature row.
	test("generated proof test locations count the command only inside its body", () => {
		const table = parseFeatureTable(TABLE).slice(1, 2);
		for (const line of [2, 5, 17])
			for (const titleMentions of [true, false])
				for (const bodyCalls of [true, false]) {
					const title = `${titleMentions ? "segment opacity" : "check"} [feature: opacity]`;
					const body = bodyCalls
						? 'cli(["segment","opacity","d"]);'
						: "expect(1).toBe(1);";
					const source = [
						...Array.from({ length: line - 2 }, () => ""),
						"// segment opacity",
						`test("${title}", () => { ${body} });`,
					].join("\n");
					const tests = parseJunit(
						`<testsuites><testsuite>${tc(title, line)}</testsuite></testsuites>`,
					);
					const judge = judgeTable(
						table,
						inputs(
							{ "segment opacity": info(["opacity"]) },
							{ tests, source: () => source },
						),
					);
					expect(judge.rows[0]?.hasTest).toBe(bodyCalls);
				}
	});
	test("the command in the test title or a comment above it does not count; only the body that runs it does", () => {
		const table = parseFeatureTable(TABLE).slice(1, 2);
		const commands = { "segment opacity": info(["opacity"]) };
		const tests = parseJunit(JUNIT.replace("<skipped />", ""));
		const at20 = (...rows: string[]) => {
			const lines = SOURCE.split("\n");
			lines.splice(20 - rows.length, rows.length, ...rows);
			return lines.join("\n");
		};
		const judge = (source: string) =>
			judgeTable(table, inputs(commands, { tests, source: () => source }))
				.rows[0]?.hasTest;
		// the title names the command, the body never calls it
		expect(
			judge(
				at20(
					'test("segment opacity works [feature: opacity]", () => { expect(1).toBe(1); });',
				),
			),
		).toBe(false);
		// a comment just above the test names it the other way
		expect(
			judge(
				at20(
					'// cli(["segment", "opacity", "d"])',
					'test("works [feature: opacity]", () => { expect(1).toBe(1); });',
				),
			),
		).toBe(false);
		// a title the formatter put on its own line (bun reports the title's line): the body decides
		const ownLine = (body: string) => {
			const lines = SOURCE.split("\n");
			lines.splice(
				18,
				3,
				"test(",
				'\t"segment opacity works [feature: opacity]",',
				`\t() => { ${body} },`,
			);
			return lines.join("\n");
		};
		expect(judge(ownLine("expect(1).toBe(1);"))).toBe(false);
		expect(judge(ownLine('cli(["segment", "opacity", "d"]);'))).toBe(true);
	});

	test("a rendered row whose test draft is not compared with a golden lacks a render test", () => {
		const table = parseFeatureTable(TABLE).slice(1, 2);
		const v = judgeTable(
			table,
			inputs(
				{ "segment opacity": info(["opacity"]) },
				{ goldenDrafts: new Set() },
			),
		);
		expect(v.rows[0]?.hasRenderTest).toBe(false);
	});

	test("the line names the counts and the first rows that lack something", () => {
		const v = judgeTable(parseFeatureTable(TABLE), inputs({}));
		expect(summaryLine(v)).toContain(
			"missing=2 rows (command=2 test=2 render_test=1)",
		);
	});
});

describe("the check itself", () => {
	const temp = mkdtempSync(join(tmpdir(), "capcut-ac4-test-"));
	afterAll(() => rmSync(temp, { recursive: true, force: true }));
	const root = join(temp, "repo");
	mkdirSync(join(root, "docs/capcut"), { recursive: true });
	mkdirSync(join(root, "apps/cli/test"), { recursive: true });
	writeFileSync(join(root, "docs/capcut/feature-table.md"), TABLE);
	const ctx = (run: Runner) => ({
		root,
		runDir: temp,
		run,
		skipProof: false,
	});

	test("fails with the reason when there is no test file", async () => {
		const r = await ac4(
			ctx(async () => ({
				code: 0,
				stdout: "",
				stderr: "",
				timedOut: false,
				ms: 1,
			})),
		);
		expect(r.pass).toBe(false);
		expect(r.summary).toContain("no apps/cli/test/capcut-commands*.test.ts");
	});

	test("fails when the tests did not run (no report), and says why", async () => {
		writeFileSync(join(root, "apps/cli/test/capcut-commands.test.ts"), "");
		const r = await ac4(
			ctx(async () => ({
				code: 1,
				stdout: "",
				stderr: "boom\nsecond line",
				timedOut: false,
				ms: 1,
			})),
		);
		expect(r.pass).toBe(false);
		expect(r.summary).toContain("did not run (exit 1)");
		expect(r.summary).toContain("second line");
	});

	test("reads the report the runner wrote", async () => {
		const r = await ac4(
			ctx(async (command) => {
				const out = command.find((c) => c.startsWith("--reporter-outfile="));
				writeFileSync((out as string).split("=")[1] as string, JUNIT);
				return { code: 0, stdout: "", stderr: "", timedOut: false, ms: 1 };
			}),
		);
		expect(r.pass).toBe(false);
		// the failing test of the report fails AC-4 whatever row it belongs to
		expect(r.summary).toContain("1 command tests failed");
	});
});
