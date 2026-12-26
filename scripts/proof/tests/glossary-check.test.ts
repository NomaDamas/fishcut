import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	checkStructureVocabulary,
	identifierParts,
	loadRules,
	parseRules,
	scanText,
	scopesOf,
	stringsText,
	summarize,
	VOCABULARY_FILE,
	wordRegex,
} from "../lib/glossary-check.ts";
import { cleanTemps, PROOF_DIR, REPO_ROOT, sh, tempDir } from "./helpers.ts";

afterAll(cleanTemps);

const FIX = join(PROOF_DIR, "tests/fixtures/glossary");
const GLOSSARY = readFileSync(join(FIX, "glossary.md"), "utf8");
const RULES = loadRules(join(FIX, "rules.json"));
const ROWS = parseRules(GLOSSARY).rules;

describe("AC-12 the 검사 규칙 table", () => {
	test("rows: word, replacement, scopes, regex and path exceptions; prose tables and later sections are not read", () => {
		const r = parseRules(GLOSSARY);
		expect(r.problems).toEqual([]);
		expect(
			r.rules.map((x) => [
				x.word,
				x.instead,
				x.scopes,
				x.except.map((e) => e.source),
				x.exceptPaths,
			]),
		).toEqual([
			[
				"format",
				"style",
				["식별자"],
				["DateTimeFormat"],
				["apps/server/ffprobe.ts"],
			],
			["formats", "styles", ["식별자"], [], []],
			[
				"형식",
				"대본 스타일",
				["문서", "화면 문구", "CLI 도움말"],
				["파일 형식"],
				[],
			],
			["후킹", "훅", ["문서"], [], []],
		]);
	});

	test("control: no table, wrong columns, an unknown scope are problems", () => {
		expect(parseRules("# x\n").problems).toEqual([
			'docs/glossary.md has no "## 검사 규칙" table',
		]);
		expect(
			parseRules("## 검사 규칙\n\n| 말 | 뜻 |\n|---|---|\n| a | b |\n")
				.problems[0],
		).toContain("must have the columns");
		expect(
			parseRules(
				"## 검사 규칙\n\n| 쓰지 않는 말 | 대신 쓸 말 | 범위 | 예외 |\n|---|---|---|---|\n| a | b | 코드 | |\n",
			).problems,
		).toEqual([
			'## 검사 규칙 row "a": 범위 must be from 문서, 화면 문구, CLI 도움말, 식별자 (got "코드")',
		]);
	});

	test("a bar inside a cell is written \\| (GitHub Markdown): sample, an alternation regex; control, a plain bar ends the cell", () => {
		const r = parseRules(
			"## 검사 규칙\n\n| 쓰지 않는 말 | 대신 쓸 말 | 범위 | 예외 |\n|---|---|---|---|\n| format | style | 식별자 | `(?:pixel\\|sample)Format` |\n",
		);
		expect(r.problems).toEqual([]);
		expect(r.rules[0]?.except.map((e) => e.source)).toEqual([
			"(?:pixel|sample)Format",
		]);
		expect(
			scanText(
				"apps/a.ts",
				"const a = pixelFormat; const b = sampleFormat;",
				r.rules,
				RULES,
			),
		).toEqual([]);
		expect(
			scanText("apps/a.ts", "const c = formatId;", r.rules, RULES).map(
				(h) => h.word,
			),
		).toEqual(["format"]);
		// unescaped, the bar splits the code span over two cells and no exception is read
		const cut = parseRules(
			"## 검사 규칙\n\n| 쓰지 않는 말 | 대신 쓸 말 | 범위 | 예외 |\n|---|---|---|---|\n| format | style | 식별자 | `(?:pixel|sample)Format` |\n",
		);
		expect(cut.rules[0]?.except).toEqual([]);
	});

	test("the real glossary has the table and it parses", () => {
		const r = parseRules(
			readFileSync(join(REPO_ROOT, "docs/glossary.md"), "utf8"),
		);
		expect(r.problems).toEqual([]);
		expect(r.rules.map((x) => x.word)).toContain("format");
	});
});

describe("AC-12 the step vocabulary of the script styles (#1887)", () => {
	const vocabulary = {
		roles: [
			{ id: "topic", term: "주제 제시" },
			{ id: "cta", term: "CTA" },
		],
		devices: [{ id: "hook", term: "훅" }],
	};
	const head = "| 단어 | 뜻 | 코드·파일 식별자 |\n|---|---|---|\n";
	const table = (...rows: string[]) => head + rows.join("\n");

	test("the real glossary and the real vocabulary agree", () => {
		expect(
			checkStructureVocabulary(
				readFileSync(join(REPO_ROOT, "docs/glossary.md"), "utf8"),
				JSON.parse(readFileSync(join(REPO_ROOT, VOCABULARY_FILE), "utf8")),
			),
		).toEqual([]);
	});

	test("sample: a row for every id with the same head word is clean, wherever the row is", () => {
		expect(
			checkStructureVocabulary(
				table(
					"| 주제 제시 | x | 역할 `role: topic` |",
					"| CTA | x | 단계 역할 `role: cta`, `cta` 묶음 |",
				) +
					"\n\n" +
					table("| 훅 | x | 단계 장치 `devices: hook` |"),
				vocabulary,
			),
		).toEqual([]);
	});

	test("control: a missing row, a different head word, an id the file lacks and a twice named id are problems", () => {
		const problems = checkStructureVocabulary(
			table(
				"| 주제 | x | `role: topic` |",
				"| 닫기 | x | `role: coda` |",
				"| 훅 | x | `devices: hook` |",
				"| 훅 | x | `devices: hook` |",
			),
			vocabulary,
		);
		expect(problems).toEqual([
			`docs/glossary.md: \`devices: hook\` is named by two rows`,
			`docs/glossary.md: the row of \`role: topic\` is "주제", ${VOCABULARY_FILE} says "주제 제시"`,
			`docs/glossary.md: no row with \`role: cta\` for "CTA" of ${VOCABULARY_FILE}`,
			`docs/glossary.md: \`role: coda\` is not in ${VOCABULARY_FILE}`,
		]);
		// a code span outside a table row is prose, not a row
		expect(
			checkStructureVocabulary(
				"`role: topic` is the first role\n" +
					table(
						"| 주제 제시 | x | `role: topic` |",
						"| CTA | x | `role: cta` |",
						"| 훅 | x | `devices: hook` |",
					),
				vocabulary,
			),
		).toEqual([]);
	});
});

describe("AC-12 matching: sample lines hit, control lines do not", () => {
	test("identifier parts split camelCase, PascalCase, snake, kebab and paths", () => {
		expect(
			identifierParts(
				"const formatId = FormatCheck(x.format_name, 'formats/dev-demo.json', HTTPFormat)",
			),
		).toEqual([
			"const",
			"format",
			"id",
			"format",
			"check",
			"x",
			"format",
			"name",
			"formats",
			"dev",
			"demo",
			"json",
			"http",
			"format",
		]);
	});

	test("strings text: string literals and JSX text only", () => {
		expect(stringsText('const a = b("형식 검사"); <p>형식 고르기</p>')).toBe(
			"형식 검사  형식 고르기",
		);
	});

	const sample: [string, string, string[]][] = [
		["apps/server/a.ts", "export function formatOf(doc) {", ["format"]],
		["apps/server/a.ts", "const id = 'format-check';", ["format"]],
		[
			"apps/server/a.ts",
			'import x from "../templates/formats/dev-demo.json";',
			["formats"],
		],
		["apps/server/a.ts", "const styleId = doc.formatId;", ["format alias?"]],
		["apps/server/a.ts", "export { styles as formats };", ["formats alias?"]],
		["apps/web/src/a.tsx", "<p>형식 검사</p>", ["형식"]],
		["apps/cli/src/cli.ts", 'help: "형식을 고른다",', ["형식"]],
		["docs/a.md", "후킹 문장과 형식 검사", ["후킹", "형식"]],
	];
	for (const [path, line, want] of sample)
		test(`sample: ${path} ${line}`, () => {
			expect(
				scanText(path, line, ROWS, RULES)
					.map((h) => h.word)
					.sort(),
			).toEqual(want.sort());
		});

	const control: [string, string][] = [
		["apps/server/a.ts", "const f = new Intl.DateTimeFormat('ko');"], // regex exception
		["apps/server/ffprobe.ts", "const d = json.format.duration;"], // path exception
		["apps/server/a.ts", "const informative = performance.now();"], // not a whole part
		["apps/web/src/a.tsx", "<p>파일 형식은 mp4</p>"], // the glossary's allowed phrase
		["apps/web/src/a.tsx", "const 형식 = 1; // 형식"], // not a string: not UI copy (Hangul is not an identifier part)
		["docs/a.md", "형식적인 절차"], // a longer Hangul word
		["docs/a.md", "> 사용자 원문: 형식 검사"], // quoted history
		["docs/a.md", "코드 이름 `formatOf`와 `형식`"], // code spans
		["docs/glossary.md", "형식"], // excluded file
		["research/a.md", "후킹"], // excluded folder
	];
	for (const [path, line] of control)
		test(`control: ${path} ${line}`, () => {
			expect(scanText(path, line, ROWS, RULES)).toEqual([]);
		});

	test("Hangul words match as words with particles; Latin words are whole words", () => {
		const re = wordRegex("형식");
		expect("형식을 바꾼다".match(re)).toEqual(["형식"]);
		expect("형식화".match(re)).toBeNull();
		expect("비형식".match(re)).toBeNull();
		expect("Format it".match(wordRegex("format"))).toEqual(["Format"]);
		expect("formats".match(wordRegex("format"))).toBeNull();
	});

	test("scopes follow the rules file; excluded paths have none", () => {
		expect(scopesOf("apps/web/src/a.tsx", RULES)).toEqual([
			"화면 문구",
			"식별자",
		]);
		expect(scopesOf("docs/a.md", RULES)).toEqual(["문서"]);
		expect(scopesOf("docs/glossary.md", RULES)).toEqual([]);
	});

	test("summary: `0 hits`, or the count with the top words; a table problem comes first", () => {
		expect(summarize([], [])).toBe("0 hits");
		expect(
			summarize(
				[
					{ path: "a.md", line: 1, word: "형식" },
					{ path: "a.md", line: 2, word: "형식" },
					{ path: "b.ts", line: 1, word: "format" },
				],
				[],
			),
		).toBe("3 hits (형식 2, format 1) in 2 files");
		expect(summarize([], ["docs/glossary.md has no x table"])).toBe(
			"docs/glossary.md has no x table; 0 hits",
		);
	});
});

describe("glossary-check.ts on a sample repository and its control", () => {
	async function repo(files: Record<string, string>): Promise<string> {
		const dir = tempDir();
		for (const [path, text] of Object.entries(files)) {
			mkdirSync(join(dir, path, ".."), { recursive: true });
			writeFileSync(join(dir, path), text);
		}
		mkdirSync(join(dir, "docs"), { recursive: true });
		writeFileSync(join(dir, "docs/glossary.md"), GLOSSARY);
		await sh(["git", "-C", dir, "init", "-q"]);
		return dir;
	}
	const run = (root: string) =>
		sh([
			"bun",
			join(PROOF_DIR, "lib/glossary-check.ts"),
			"--root",
			root,
			"--rules",
			join(FIX, "rules.json"),
		]);

	test("sample: hits are printed as path:line: word and the run exits 1", async () => {
		const root = await repo({
			"README.md": "첫 줄\n후킹 문장\n",
			"apps/web/src/a.tsx": 'export const formatLabel = "형식";\n',
			"research/old.md": "후킹\n",
		});
		const r = await run(root);
		expect(r.code).toBe(1);
		expect(r.stderr).toContain("README.md:2: 후킹");
		expect(r.stderr).toContain("apps/web/src/a.tsx:1: format");
		expect(r.stderr).toContain("apps/web/src/a.tsx:1: 형식");
		expect(r.stderr).not.toContain("research/");
		expect(r.stdout.trim()).toBe(
			"3 hits (format 1, 형식 1, 후킹 1) in 2 files",
		);
	});

	test("control: a tree that uses the replacements prints `0 hits` and exits 0", async () => {
		const root = await repo({
			"README.md": "훅 문장, 파일 형식은 mp4\n",
			"apps/web/src/a.tsx": 'export const styleLabel = "대본 스타일";\n',
		});
		const r = await run(root);
		expect(r.stdout.trim()).toBe("0 hits");
		expect(r.code).toBe(0);
	});

	test("control: a glossary without the 검사 규칙 table fails even with no hits", async () => {
		const root = await repo({ "README.md": "훅\n" });
		writeFileSync(join(root, "docs/glossary.md"), "# 단어장\n");
		const r = await run(root);
		expect(r.code).toBe(1);
		expect(r.stdout.trim()).toBe(
			'docs/glossary.md has no "## 검사 규칙" table; 0 hits',
		);
	});
});
