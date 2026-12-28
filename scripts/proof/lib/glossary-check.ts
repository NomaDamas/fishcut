// AC-12 (glossary): the words docs/glossary.md bans, found in docs, UI copy, CLI help and code identifiers.
//   bun scripts/proof/lib/glossary-check.ts [--root <dir>] [--glossary <file>] [--rules <file>] [--rows] [--max N]
// 1. Reads the one machine-readable table of the glossary, under the heading `## 검사 규칙`:
//      | 쓰지 않는 말 | 대신 쓸 말 | 범위 | 예외 |
//    쓰지 않는 말 is a literal token; 범위 a comma list of 문서, 화면 문구, CLI 도움말, 식별자; 예외 zero or more
//    `code spans`, each a regex (its matches are blanked out of the line before the search) or `path:<glob>` (that
//    file is skipped for this row). A bar inside a cell is written `\|` (GitHub Markdown), so a regex can say
//    `a\|b`. The prose column "쓰지 않는 말" of the other tables carries meaning qualifiers and is not read by this
//    program.
// 2. Which files each 범위 covers, and what is never scanned, is in scripts/proof/fixtures/glossary-rules.json.
//    문서: Markdown, without block quotes and `code spans`. 화면 문구, CLI 도움말: the string literals and JSX text of
//    the code. 식별자: every identifier of the code, split into its camelCase, snake_case, kebab-case and path parts, so
//    the token `style` finds `styleId`, `style-check`, and `styles/` only when the row's token is `styles`.
//    Hangul tokens match as words (not inside a longer Hangul word; particles may follow).
// 3. A hit on a line that also has the row's replacement is reported as `alias?`: a renamed identifier kept as an
//    alias (object key, export, CLI flag, JSON field, route), which the goal does not allow.
// 4. Keeps the glossary and the step vocabulary of the script styles (packages/core/templates/structure-vocabulary.json,
//    #1887) in step: every role and device of the file has a glossary table row whose first cell is its `term` and
//    whose 코드·파일 식별자 cell holds `role: <id>` or `devices: <id>`, and no row names an id the file lacks. A
//    difference is a problem, which fails the run like a hit. Skipped when the root has no such file.
// Prints hits as `path:line: word` on stderr and one summary line last: `0 hits` or `<n> hits (<top words>)`.
// Exit 0 when there are no hits and no problems, 1 otherwise, 2 on a tool error. --rows prints the parsed table.
import { existsSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { ToolError } from "./exec.ts";
import { trackedFiles } from "./one-editor-check.ts";

const ROOT = resolve(import.meta.dir, "../../..");
export const RULES_FILE = resolve(
	import.meta.dir,
	"../fixtures/glossary-rules.json",
);
export const HEADING = "## 검사 규칙";
export const SCOPES = ["문서", "화면 문구", "CLI 도움말", "식별자"] as const;
export type Scope = (typeof SCOPES)[number];

export interface Rule {
	word: string;
	instead: string;
	scopes: Scope[];
	/** Regexes blanked out of a line before the search. */
	except: RegExp[];
	/** Files this rule skips. */
	exceptPaths: string[];
}

export interface Rules {
	exclude: string[];
	scopes: Record<
		Scope,
		{ include: string[]; text: "markdown" | "strings" | "identifiers" }
	>;
}

export interface Hit {
	path: string;
	line: number;
	word: string;
}

/** Cells of a table row. `\|` is a literal bar inside a cell (GitHub Markdown), e.g. in a regex `a\|b`. */
export function cells(line: string): string[] {
	const t = line.trim();
	if (!t.startsWith("|")) return [];
	return t
		.replace(/^\|/, "")
		.replace(/(?<!\\)\|$/, "")
		.split(/(?<!\\)\|/)
		.map((c) => c.replace(/\\\|/g, "|").trim());
}

/** The `## 검사 규칙` table. Problems name what could not be read. */
export function parseRules(text: string): {
	rules: Rule[];
	problems: string[];
} {
	const lines = text.split("\n");
	const at = lines.findIndex((l) => l.trim() === HEADING);
	if (at < 0)
		return {
			rules: [],
			problems: [`docs/glossary.md has no "${HEADING}" table`],
		};
	const rules: Rule[] = [];
	const problems: string[] = [];
	let header: string[] | null = null;
	for (const line of lines.slice(at + 1)) {
		if (/^#{1,2} /.test(line)) break;
		const c = cells(line);
		if (c.length === 0) {
			if (header) break;
			continue;
		}
		if (!header) {
			header = c;
			const want = ["쓰지 않는 말", "대신 쓸 말", "범위", "예외"];
			if (want.some((w, i) => header?.[i] !== w))
				return {
					rules: [],
					problems: [
						`the ${HEADING} table must have the columns ${want.join(" | ")}`,
					],
				};
			continue;
		}
		if (c.every((x) => /^:?-+:?$/.test(x))) continue;
		const unquote = (s: string) => s.replace(/^`(.*)`$/, "$1").trim();
		const word = unquote(c[0] ?? "");
		const instead = unquote(c[1] ?? "");
		const scopes = (c[2] ?? "")
			.split(",")
			.map((s) => s.trim())
			.filter(Boolean);
		const bad = scopes.filter(
			(s) => !(SCOPES as readonly string[]).includes(s),
		);
		if (!word) {
			problems.push(`${HEADING}: a row without a word`);
			continue;
		}
		if (bad.length || scopes.length === 0) {
			problems.push(
				`${HEADING} row "${word}": 범위 must be from ${SCOPES.join(", ")} (got "${c[2] ?? ""}")`,
			);
			continue;
		}
		const items = [...(c[3] ?? "").matchAll(/`([^`]+)`/g)].map(
			(m) => m[1] as string,
		);
		const except: RegExp[] = [];
		const exceptPaths: string[] = [];
		for (const item of items) {
			if (item.startsWith("path:")) exceptPaths.push(item.slice(5));
			else
				try {
					except.push(new RegExp(item, "g"));
				} catch {
					problems.push(`${HEADING} row "${word}": bad regex ${item}`);
				}
		}
		rules.push({
			word,
			instead,
			scopes: scopes as Scope[],
			except,
			exceptPaths,
		});
	}
	if (!header) problems.push(`the ${HEADING} heading has no table`);
	return { rules, problems };
}

export const VOCABULARY_FILE =
	"packages/core/templates/structure-vocabulary.json";

export interface StepVocabulary {
	roles: { id: string; term: string }[];
	devices: { id: string; term: string }[];
}

/**
 * The step vocabulary against the glossary (#1887). A row names an id with a code span `role: <id>` or `devices: <id>`
 * in any cell; its first cell is the head word and must equal the file's `term`. Problems say which side is missing.
 */
export function checkStructureVocabulary(
	glossary: string,
	vocabulary: StepVocabulary,
): string[] {
	const problems: string[] = [];
	const rows = {
		role: new Map<string, string>(),
		devices: new Map<string, string>(),
	};
	for (const line of glossary.split("\n")) {
		const c = cells(line);
		if (c.length < 2) continue;
		for (const m of line.matchAll(/`(role|devices): ([a-z]+)`/g)) {
			const kind = m[1] as "role" | "devices";
			const id = m[2] as string;
			if (rows[kind].has(id))
				problems.push(
					`docs/glossary.md: \`${kind}: ${id}\` is named by two rows`,
				);
			rows[kind].set(id, c[0] ?? "");
		}
	}
	for (const [kind, words] of [
		["role", vocabulary.roles],
		["devices", vocabulary.devices],
	] as const) {
		for (const w of words) {
			const head = rows[kind].get(w.id);
			if (head === undefined)
				problems.push(
					`docs/glossary.md: no row with \`${kind}: ${w.id}\` for "${w.term}" of ${VOCABULARY_FILE}`,
				);
			else if (head !== w.term)
				problems.push(
					`docs/glossary.md: the row of \`${kind}: ${w.id}\` is "${head}", ${VOCABULARY_FILE} says "${w.term}"`,
				);
		}
		for (const id of rows[kind].keys())
			if (!words.some((w) => w.id === id))
				problems.push(
					`docs/glossary.md: \`${kind}: ${id}\` is not in ${VOCABULARY_FILE}`,
				);
	}
	return problems;
}

export function loadRules(file = RULES_FILE): Rules {
	return JSON.parse(readFileSync(file, "utf8")) as Rules;
}

function escapeRe(s: string): string {
	return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const PARTICLES =
	"은|는|이|가|을|를|의|에|에서|에게|으로|로|과|와|도|만|이나|나|부터|까지|마다|이다|입니다|처럼|보다|라고|이라|란|라는|이라는|들";

/** A word in running text: Hangul not inside a longer Hangul word (particles allowed), Latin as a whole word. */
export function wordRegex(word: string): RegExp {
	const w = escapeRe(word);
	if (/[가-힣]/.test(word))
		return new RegExp(
			`(?<![가-힣])${w}(?=$|[^가-힣]|(?:${PARTICLES})(?![가-힣]))`,
			"g",
		);
	return new RegExp(`(?<![A-Za-z0-9_])${w}(?![A-Za-z0-9_])`, "gi");
}

/** camelCase, PascalCase, snake_case, kebab-case and path parts of every identifier on a line, lower-cased. */
export function identifierParts(line: string): string[] {
	const parts: string[] = [];
	for (const m of line.matchAll(/[A-Za-z0-9_$-]+/g))
		for (const piece of (m[0] as string).split(/[_$-]+/))
			for (const p of piece.match(/[A-Z]+(?![a-z])|[A-Z]?[a-z]+|\d+/g) ?? [])
				parts.push(p.toLowerCase());
	return parts;
}

/** Markdown: block quotes are quoted sources, `code spans` are identifiers. */
export function markdownText(line: string): string {
	if (/^\s*>/.test(line)) return "";
	return line.replace(/`[^`]*`/g, (m) => " ".repeat(m.length));
}

/** String literal contents and JSX text of a code line (the words a person reads). */
export function stringsText(line: string): string {
	const out: string[] = [];
	for (const m of line.matchAll(
		/"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|`((?:[^`\\]|\\.)*)`/g,
	))
		out.push(m[1] ?? m[2] ?? m[3] ?? "");
	for (const m of line.matchAll(/>([^<>{}"'`]*[^\s<>{}"'`][^<>{}"'`]*)</g))
		out.push(m[1] ?? "");
	return out.join("  ");
}

function globMatch(path: string, globs: string[]): boolean {
	return globs.some((g) => new Bun.Glob(g).match(path));
}

/** Scopes whose files include this path. */
export function scopesOf(path: string, rules: Rules): Scope[] {
	if (globMatch(path, rules.exclude)) return [];
	return SCOPES.filter((s) => globMatch(path, rules.scopes[s].include));
}

function blank(text: string, res: RegExp[]): string {
	let t = text;
	for (const re of res) {
		re.lastIndex = 0;
		t = t.replace(re, (m) => " ".repeat(m.length));
	}
	return t;
}

/** Hits of the glossary rules on one file's text. */
export function scanText(
	path: string,
	text: string,
	glossary: Rule[],
	rules: Rules,
): Hit[] {
	const scopes = scopesOf(path, rules);
	if (scopes.length === 0) return [];
	const hits: Hit[] = [];
	const seen = new Set<string>();
	const lines = text.split("\n");
	for (const r of glossary) {
		if (r.exceptPaths.length && globMatch(path, r.exceptPaths)) continue;
		const active = r.scopes.filter((s) => scopes.includes(s));
		if (active.length === 0) continue;
		const word = wordRegex(r.word);
		const token = r.word.toLowerCase();
		const insteadToken = r.instead.toLowerCase();
		lines.forEach((raw, i) => {
			let count = 0;
			let alias = false;
			for (const s of active) {
				const kind = rules.scopes[s].text;
				const textOf =
					kind === "markdown"
						? markdownText(raw)
						: kind === "strings"
							? stringsText(raw)
							: raw;
				const t = blank(textOf, r.except);
				if (!t.trim()) continue;
				let n = 0;
				if (kind === "identifiers") {
					const parts = identifierParts(t);
					n = parts.filter((p) => p === token).length;
					if (n && insteadToken) alias ||= parts.includes(insteadToken);
				} else {
					word.lastIndex = 0;
					n = [...t.matchAll(word)].length;
					if (n && r.instead) alias ||= wordRegex(r.instead).test(t);
				}
				count = Math.max(count, n);
			}
			for (let k = 0; k < count; k++) {
				const key = `${i}:${r.word}:${k}`;
				if (seen.has(key)) continue;
				seen.add(key);
				hits.push({
					path,
					line: i + 1,
					word: alias ? `${r.word} alias?` : r.word,
				});
			}
		});
	}
	return hits.sort((a, b) => a.line - b.line);
}

export async function scanTree(
	root: string,
	glossary: Rule[],
	rules: Rules,
): Promise<{ hits: Hit[]; files: number }> {
	const hits: Hit[] = [];
	let files = 0;
	for (const path of await trackedFiles(root)) {
		if (scopesOf(path, rules).length === 0) continue;
		const file = join(root, path);
		if (!existsSync(file) || !statSync(file).isFile()) continue;
		if (statSync(file).size > 4 * 1024 * 1024) continue;
		const text = readFileSync(file, "utf8");
		if (text.includes("\u0000")) continue;
		files++;
		hits.push(...scanText(path, text, glossary, rules));
	}
	return { hits, files };
}

export function topWords(hits: Hit[], n = 5): string {
	const counts = new Map<string, number>();
	for (const h of hits) counts.set(h.word, (counts.get(h.word) ?? 0) + 1);
	return [...counts]
		.sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
		.slice(0, n)
		.map(([w, c]) => `${w} ${c}`)
		.join(", ");
}

export function summarize(hits: Hit[], problems: string[]): string {
	const parts: string[] = [];
	if (problems.length > 0) parts.push(`${problems[0]}`);
	parts.push(
		hits.length === 0
			? "0 hits"
			: `${hits.length} hits (${topWords(hits)}) in ${new Set(hits.map((h) => h.path)).size} files`,
	);
	return parts.join("; ");
}

if (import.meta.main) {
	try {
		const { values } = parseArgs({
			args: Bun.argv.slice(2),
			options: {
				root: { type: "string" },
				glossary: { type: "string" },
				rules: { type: "string" },
				rows: { type: "boolean" },
				max: { type: "string" },
			},
		});
		const root = values.root ? resolve(values.root) : ROOT;
		const glossaryFile = values.glossary
			? resolve(values.glossary)
			: join(root, "docs/glossary.md");
		if (!existsSync(glossaryFile))
			throw new ToolError(`no glossary at ${glossaryFile}`);
		const glossaryText = readFileSync(glossaryFile, "utf8");
		const parsed = parseRules(glossaryText);
		const rules = loadRules(values.rules ? resolve(values.rules) : RULES_FILE);
		if (values.rows) {
			for (const r of parsed.rules)
				console.log(
					`${r.word}\t-> ${r.instead}\t${r.scopes.join(", ")}\t${[...r.except.map((e) => e.source), ...r.exceptPaths.map((p) => `path:${p}`)].join(" ")}`,
				);
			for (const p of parsed.problems) console.log(`problem: ${p}`);
			process.exit(parsed.problems.length ? 1 : 0);
		}
		const vocabularyFile = join(root, VOCABULARY_FILE);
		if (existsSync(vocabularyFile))
			parsed.problems.push(
				...checkStructureVocabulary(
					glossaryText,
					JSON.parse(readFileSync(vocabularyFile, "utf8")) as StepVocabulary,
				),
			);
		const { hits, files } = await scanTree(root, parsed.rules, rules);
		const max = Number(values.max ?? 300);
		for (const h of hits.slice(0, max))
			console.error(`${h.path}:${h.line}: ${h.word}`);
		if (hits.length > max)
			console.error(`... ${hits.length - max} more (--max N)`);
		for (const p of parsed.problems) console.error(`problem: ${p}`);
		console.error(
			`scanned ${files} files with ${parsed.rules.length} rules of ${HEADING}`,
		);
		console.log(summarize(hits, parsed.problems));
		process.exit(hits.length === 0 && parsed.problems.length === 0 ? 0 : 1);
	} catch (e) {
		console.error(e instanceof Error ? (e.stack ?? e.message) : String(e));
		console.log(
			`AC-12 glossary check could not run: ${e instanceof Error ? e.message : String(e)}`,
		);
		process.exit(2);
	}
}
