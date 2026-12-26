// Import specifiers of a TypeScript/JavaScript source, with their line numbers.
// A small lexer instead of regexes on the raw text, so an import inside a comment, a string or a template
// literal is not an import. Type-only imports count: `import type` still couples the two sides.
// It is not a parser. A regex literal or a quote in JSX text can hide the rest of that line, never more.

export type ImportKind =
	| "import"
	| "export-from"
	| "side-effect"
	| "dynamic"
	| "require";

export interface ImportRef {
	specifier: string;
	line: number;
	kind: ImportKind;
	/** The whole clause is erased at build time (including named lists containing only type specifiers). */
	typeOnly?: boolean;
	/** `import ... with { type: "macro" }`: Bun runs it at build time and inlines the result; it is never bundled. */
	macro?: boolean;
}

type TokenType = "ident" | "punct" | "string" | "other";

interface Token {
	type: TokenType;
	value: string;
	line: number;
}

const REGEX_AFTER_IDENT = new Set([
	"return",
	"typeof",
	"instanceof",
	"in",
	"of",
	"new",
	"delete",
	"void",
	"throw",
	"case",
	"do",
	"else",
	"yield",
	"await",
]);

const isIdentChar = (c: string) => /[\w$]/.test(c) || c.charCodeAt(0) > 127;

export function tokenize(src: string): Token[] {
	const tokens: Token[] = [];
	let i = 0;
	let line = 1;
	const n = src.length;

	// Index after the closing quote; a string ends at a newline too, so a stray quote costs one line.
	const skipString = (start: number, quote: string): number => {
		let j = start + 1;
		while (j < n) {
			const c = src[j];
			if (c === "\\") j += 2;
			else if (c === quote) return j + 1;
			else if (c === "\n") return j;
			else j++;
		}
		return n;
	};
	const skipBlockComment = (start: number): number => {
		const end = src.indexOf("*/", start + 2);
		return end === -1 ? n : end + 2;
	};
	const skipExpression = (start: number): number => {
		let depth = 1;
		let j = start;
		while (j < n && depth > 0) {
			const c = src[j];
			if (c === "{") depth++;
			else if (c === "}") depth--;
			else if (c === '"' || c === "'") j = skipString(j, c) - 1;
			else if (c === "`") j = skipTemplate(j) - 1;
			else if (c === "/" && src[j + 1] === "*") j = skipBlockComment(j) - 1;
			j++;
		}
		return j;
	};
	const skipTemplate = (start: number): number => {
		let j = start + 1;
		while (j < n) {
			const c = src[j];
			if (c === "\\") j += 2;
			else if (c === "`") return j + 1;
			else if (c === "$" && src[j + 1] === "{") j = skipExpression(j + 2);
			else j++;
		}
		return n;
	};
	const countLines = (from: number, to: number) => {
		for (let k = from; k < to; k++) if (src[k] === "\n") line++;
	};
	const regexAllowed = (): boolean => {
		const last = tokens[tokens.length - 1];
		if (!last) return true;
		if (last.type === "ident") return REGEX_AFTER_IDENT.has(last.value);
		if (last.type === "punct") return ![")", "]", "}"].includes(last.value);
		return false;
	};

	while (i < n) {
		const c = src[i] as string;
		if (c === "\n") {
			line++;
			i++;
		} else if (/\s/.test(c)) {
			i++;
		} else if (c === "/" && src[i + 1] === "/") {
			while (i < n && src[i] !== "\n") i++;
		} else if (c === "/" && src[i + 1] === "*") {
			const end = skipBlockComment(i);
			countLines(i, end);
			i = end;
		} else if (c === '"' || c === "'") {
			const end = skipString(i, c);
			const closed = src[end - 1] === c && end - 1 > i;
			tokens.push({
				type: "string",
				value: src.slice(i + 1, closed ? end - 1 : end),
				line,
			});
			i = end;
		} else if (c === "`") {
			const end = skipTemplate(i);
			tokens.push({ type: "other", value: "`", line });
			countLines(i, end);
			i = end;
		} else if (c === "/" && regexAllowed()) {
			let j = i + 1;
			let inClass = false;
			while (j < n && src[j] !== "\n") {
				const d = src[j];
				if (d === "\\") j++;
				else if (d === "[") inClass = true;
				else if (d === "]") inClass = false;
				else if (d === "/" && !inClass) break;
				j++;
			}
			j++;
			while (j < n && isIdentChar(src[j] as string)) j++;
			tokens.push({ type: "other", value: "/re/", line });
			i = Math.min(j, n);
		} else if (isIdentChar(c)) {
			let j = i + 1;
			while (
				j < n &&
				(isIdentChar(src[j] as string) || (/\d/.test(c) && src[j] === "."))
			)
				j++;
			tokens.push({
				type: /\d/.test(c) ? "other" : "ident",
				value: src.slice(i, j),
				line,
			});
			i = j;
		} else {
			tokens.push({ type: "punct", value: c, line });
			i++;
		}
	}
	return tokens;
}

const isP = (t: Token | undefined, v: string) =>
	t?.type === "punct" && t.value === v;
const isId = (t: Token | undefined, v: string) =>
	t?.type === "ident" && t.value === v;

/** From `from` after an import/export clause: the specifier, or undefined when the clause is not one. */
function fromClause(
	t: Token[],
	start: number,
):
	| { specifier: string; line: number; macro: boolean; typeOnly: boolean }
	| undefined {
	for (let j = start; j < t.length; j++) {
		const tok = t[j];
		if (isId(tok, "from") && t[j + 1]?.type === "string") {
			const s = t[j + 1] as Token;
			const macro =
				isId(t[j + 2], "with") &&
				isP(t[j + 3], "{") &&
				isId(t[j + 4], "type") &&
				isP(t[j + 5], ":") &&
				t[j + 6]?.type === "string" &&
				t[j + 6]?.value === "macro";
			return {
				specifier: s.value,
				line: s.line,
				macro,
				typeOnly: isTypeClause(t, start, j),
			};
		}
		const allowed =
			tok?.type === "ident" ||
			isP(tok, ",") ||
			isP(tok, "*") ||
			isP(tok, "{") ||
			isP(tok, "}");
		if (!allowed) return undefined;
	}
	return undefined;
}

// Ask the runtime compiler about named clauses containing `type`: it can be a modifier
// or a value binding (e.g. `import { type as T }`). Keep value bindings in the
// isolated statement even though their uses in the original file are absent here.
const clauseTranspiler = new Bun.Transpiler({
	loader: "ts",
	tsconfig: '{"compilerOptions":{"verbatimModuleSyntax":true}}',
});
function isTypeClause(t: Token[], start: number, end: number): boolean {
	if (isId(t[start], "type")) return end > start + 1 && !isP(t[start + 1], ",");
	if (!isP(t[start], "{")) return false;
	const clause = t.slice(start, end);
	if (!clause.some((token) => isId(token, "type"))) return false;
	const statement = [
		t[start - 1]?.value,
		...clause.map((token) => token.value),
		'from "module"',
	].join(" ");
	return clauseTranspiler.scanImports(statement).length === 0;
}

export function extractImports(src: string): ImportRef[] {
	const t = tokenize(src);
	const refs: ImportRef[] = [];
	for (let i = 0; i < t.length; i++) {
		const tok = t[i] as Token;
		if (tok.type !== "ident") continue;
		const next = t[i + 1];
		const prev = t[i - 1];
		if (isP(prev, ".")) continue; // a.import, a.require, import.meta
		if (tok.value === "import") {
			if (next?.type === "string") {
				refs.push({
					specifier: next.value,
					line: next.line,
					kind: "side-effect",
				});
			} else if (isP(next, "(") && t[i + 2]?.type === "string") {
				refs.push({
					specifier: (t[i + 2] as Token).value,
					line: (t[i + 2] as Token).line,
					kind: "dynamic",
				});
			} else {
				const found = fromClause(t, i + 1);
				if (found) refs.push({ ...found, kind: "import" });
			}
		} else if (tok.value === "export") {
			const found = fromClause(t, i + 1);
			if (found)
				refs.push({
					...found,
					kind: "export-from",
				});
		} else if (
			tok.value === "require" &&
			isP(next, "(") &&
			t[i + 2]?.type === "string"
		) {
			refs.push({
				specifier: (t[i + 2] as Token).value,
				line: (t[i + 2] as Token).line,
				kind: "require",
			});
		}
	}
	return refs;
}
