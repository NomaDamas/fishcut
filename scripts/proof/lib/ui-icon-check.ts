// UI icon check (AGENTS.md "CapCut식 화면", #1234): apps/web draws no icon by hand; icons come from react-icons (any set,
// Lucide by default). Rules (each violation names its id):
//   no-inline-svg     an `<svg` element or `createElement("svg")` in apps/web/src (.tsx). Pictures drawn from data (a
//                     curve, a waveform) are not icons: DATA_SVG names those files with how many each has and why, so
//                     a new icon in the same file still fails. The logo is a picture file (shared/ui/images), not inline.
//   no-glyph-icon     a symbol character standing in for an icon in a .tsx string or JSX text: a run of only symbols
//                     (`▶`, `‹ ◆ ›`), or a symbol set off by a space at either end of the text (`▲ 높음`, `← 돌아가기`).
//                     An element whose only child is an expression with a string that is one symbol is an icon too
//                     (`<i>{done ? "✓" : "✕"}</i>`, both branches; `{done && "✓"}`, the right of `&&`; both sides of
//                     `||` and `??`). `×`, `+` and `−` count only alone: between JSX
//                     tags (`>×<`) or as that whole string (`<button>{open ? "−" : "+"}</button>`), so `1080 × 1920`
//                     in an attribute and a sign next to a number (`{n >= 0 ? "+" : ""}{n}`) pass.
//                     Keyboard key symbols (⌘ ⇧ ⌥ ⌃ ⌫ ⏎) are text, not icons. A symbol inside a sentence
//                     (`↑↓로 이동`) is text too.
//   one-icon-module   `react-icons` imported anywhere but apps/web/src/shared/ui/icons.tsx, so every screen takes
//                     its icons, by name, from one place
//   react-icons-sets  icons.tsx importing a value from `react-icons` or `react-icons/lib` (IconBase and GenIcon draw
//                     any path, so they are hand-drawing); only `import type` from there
//   btn-class         the class word `btn` in any string outside shared/ui/Button.tsx: a className, a `class=` in
//                     markup, a variable that a className reads later, a classList call. The button look lives in
//                     Button.module.css; `btn` is only the hook Button puts on its element for a page's layout tweaks,
//                     so `<button className="btn">` alone has no look. Use Button, or buttonClass() on a link or label.
//                     Other class names that contain the letters (`btn-x`, `my-btn`) and the value of an attribute
//                     that is not a class (`data-kind="btn"`) pass.
// Comments are blanked before the search (a comment may name `<svg>` or `◆`); strings are kept.
// CLI: bun ui-icon-check.ts [--root <repo>]   Prints one `file:line rule: message` per violation; exits 1 on any.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { parseArgs } from "node:util";
import { extractImports } from "./imports.ts";

/** Files whose `<svg` elements are pictures of data, not icons: the count of `<svg` and the reason. */
export const DATA_SVG: Record<string, { count: number; why: string }> = {
	"pages/metrics/ui/PostDetail.tsx": {
		count: 1,
		why: "a post's views over its observations: the opened video's line (#2197)",
	},
	"pages/metrics/ui/SmallCurve.tsx": {
		count: 1,
		why: "what was left of a video at each second: the small curve of its row (#2865)",
	},
	"pages/metrics/ui/VideoTable.tsx": {
		count: 1,
		why: "a video's views over its readings: the 추이 line of its row (#2657)",
	},
	"pages/metrics/ui/WatchCurve.tsx": {
		count: 1,
		why: "what was left of the picked video at each second: the curve of its card (#2865)",
	},
	"pages/metrics/ui/WatchGraph.tsx": {
		count: 1,
		why: "what was left of each video at each second: the lines of the 시청 유지 graph (#2865)",
	},
	"widgets/inspector/ui/SpeedTab.tsx": {
		count: 2,
		why: "the speed curve editor and each preset's curve, drawn from its points",
	},
	"widgets/timeline/ui/KeyframeMarks.tsx": {
		count: 1,
		why: "an easing preset's curve, drawn from the easing function",
	},
	"widgets/timeline/ui/SoundEnvelope.tsx": {
		count: 1,
		why: "a sound's fade shape, drawn from its length and curve",
	},
	"widgets/timeline/ui/ValueGraph.tsx": {
		count: 2,
		why: "the value graph and each easing button's curve, drawn from keyframes",
	},
};

const ICONS_MODULE = "shared/ui/icons.tsx";
const BUTTON_MODULE = "shared/ui/Button.tsx";

export type Rule =
	| "no-inline-svg"
	| "no-glyph-icon"
	| "one-icon-module"
	| "react-icons-sets"
	| "btn-class";

export interface Violation {
	file: string;
	line: number;
	rule: Rule;
	message: string;
}

function walk(dir: string, out: string[]): string[] {
	for (const name of readdirSync(dir)) {
		if (name === "node_modules") continue;
		const path = join(dir, name);
		if (statSync(path).isDirectory()) walk(path, out);
		else if (/\.(tsx?|jsx?)$/.test(name)) out.push(path);
	}
	return out;
}

const lineOf = (text: string, index: number) =>
	text.slice(0, index).split("\n").length;

/** The source with every comment replaced by spaces (newlines kept, so indexes and lines stay). Strings and
 * templates are skipped whole, so `"https://…"` is not a comment; a `'` or `"` string ends at a newline, so a quote
 * in JSX text (`Don't`) costs one line at most. A JSX comment `{/* … *\/}` is a block comment. */
export function blankComments(src: string): string {
	const out = src.split("");
	const blank = (from: number, to: number) => {
		for (let k = from; k < to; k++) if (out[k] !== "\n") out[k] = " ";
	};
	const n = src.length;
	const skipQuoted = (start: number, quote: string) => {
		let j = start + 1;
		while (j < n) {
			const c = src[j];
			if (c === "\\") j += 2;
			else if (c === quote) return j + 1;
			else if (c === "\n" && quote !== "`") return j;
			else j++;
		}
		return n;
	};
	let i = 0;
	while (i < n) {
		const c = src[i];
		const next = src[i + 1];
		if (c === "/" && next === "/") {
			const end = src.indexOf("\n", i);
			const stop = end === -1 ? n : end;
			blank(i, stop);
			i = stop;
		} else if (c === "/" && next === "*") {
			const end = src.indexOf("*/", i + 2);
			const stop = end === -1 ? n : end + 2;
			blank(i, stop);
			i = stop;
		} else if (c === '"' || c === "'" || c === "`") i = skipQuoted(i, c);
		else i++;
	}
	return out.join("");
}

const SVG_TAG =
	/<svg\b|\bcreateElement(?:NS)?\(\s*(?:[^,()]+,\s*)?["'`]svg["'`]/g;

/** Indexes of each `<svg` element or `createElement("svg")` in comment-free source. */
export function svgTags(code: string): number[] {
	return [...code.matchAll(SVG_TAG)].map((m) => m.index ?? 0);
}

/** Key symbols shown as keyboard text (shortcut labels), never icons. */
const KEY_SYMBOLS = new Set([..."⌘⇧⌥⌃⌫⌦⏎⎋⇥"]);

/** A character that draws a picture: arrows, geometric shapes, dingbats, misc symbols and technical signs, and the
 * single ones the old screens used (‹ › « » ⊘ ⦸ ⋯). */
function isSymbol(ch: string): boolean {
	if (KEY_SYMBOLS.has(ch)) return false;
	const cp = ch.codePointAt(0) ?? 0;
	return (
		(cp >= 0x2190 && cp <= 0x21ff) || // arrows ← → ↑ ↓ ↺ ↗
		(cp >= 0x2300 && cp <= 0x23ff) || // technical ⌄ ⏵ ⏸
		(cp >= 0x25a0 && cp <= 0x25ff) || // geometric shapes ▶ ◆ ▲ ▼ ▦ ◎
		(cp >= 0x2600 && cp <= 0x27bf) || // misc symbols and dingbats ♪ ★ ✓ ✗
		(cp >= 0x2b00 && cp <= 0x2bff) || // arrows and shapes ⬆ ⭐
		(cp >= 0x2160 && cp <= 0x216f) || // roman numerals as pause bars Ⅱ
		(cp >= 0x1f300 && cp <= 0x1faff) || // pictographs
		[0x2039, 0x203a, 0xab, 0xbb, 0x2298, 0x29b8, 0x22ef].includes(cp)
	);
}

/** Signs that are text next to a number or between sizes: an icon only when they stand alone (see below). */
const STRICT = new Set(["×", "+", "−"]);
const DELIMS = new Set([">", "<", "{", "}", '"', "'", "`"]);
const TEXT_OPENS = new Set([">", "}", '"', "'", "`"]);

/** Code point ranges [open, close] of each JSX expression `{…}` that is an element's only child: `>` (not `=>`)
 * before it and `<` after it, blanks aside. Strings inside are skipped while matching the braces. */
function soleExpressions(chars: string[]): [number, number][] {
	const out: [number, number][] = [];
	const blank = (c: string | undefined) => c !== undefined && /\s/.test(c);
	for (let k = 0; k < chars.length; k++) {
		if (chars[k] !== "{") continue;
		let a = k - 1;
		while (blank(chars[a])) a--;
		if (chars[a] !== ">" || chars[a - 1] === "=") continue;
		let depth = 0;
		let quote = "";
		let b = k;
		for (; b < chars.length; b++) {
			const c = chars[b];
			if (quote) {
				if (c === "\\") b++;
				else if (c === quote) quote = "";
			} else if (c === '"' || c === "'" || c === "`") quote = c;
			else if (c === "{") depth++;
			else if (c === "}" && --depth === 0) break;
		}
		let after = b + 1;
		while (blank(chars[after])) after++;
		if (chars[after] === "<") out.push([k, b]);
	}
	return out;
}

/** The string literals of `chars[lo..hi]` (an expression) that are what it shows: the whole expression, a branch
 * of a ternary (nested ternaries too), the right of `&&`, either side of `||` and `??`; never the condition, the left
 * of `&&`, a comparison, an argument or an operand of `+`.
 * Each as the code point index of its opening quote. A statement (`;`, a function body) shows nothing. */
function shownStrings(chars: string[], lo: number, hi: number): number[] {
	const blank = (c: string | undefined) => c !== undefined && /\s/.test(c);
	while (lo <= hi && blank(chars[lo])) lo++;
	while (hi >= lo && blank(chars[hi])) hi--;
	if (lo > hi) return [];
	const head = chars.slice(lo, lo + 7).join("");
	if (/^(return|const|let|var|if|throw)\b/.test(head)) return [];
	// one pass at depth 0: the close of the bracket opened at lo, the first `?` and its `:`, any `;`
	const close: number[] = [];
	let quote = "";
	let depth = 0;
	let question = -1;
	let colon = -1;
	let nested = 0;
	let wrapped = -1;
	// depth-0 `||` and `??` (either side shows), `&&` (its right shows): the index of the operator's first char
	const ors: number[] = [];
	const ands: number[] = [];
	for (let k = lo; k <= hi; k++) {
		const c = chars[k] ?? "";
		if (quote) {
			if (c === "\\") k++;
			else if (c === quote) {
				quote = "";
				if (depth === 0) close.push(k);
			}
			continue;
		}
		if (c === '"' || c === "'" || c === "`") quote = c;
		else if (c === "(" || c === "[" || c === "{") depth++;
		else if (c === ")" || c === "]" || c === "}") {
			depth--;
			if (depth === 0 && chars[lo] === "(" && wrapped === -1) wrapped = k;
		} else if (depth === 0 && c === ";") return [];
		else if (depth === 0 && (c === "|" || c === "&") && chars[k + 1] === c) {
			(c === "|" ? ors : ands).push(k);
			k++;
		} else if (depth === 0 && c === "?") {
			if (chars[k + 1] === "?") {
				if (chars[k + 2] !== "=") ors.push(k);
				k++;
				continue;
			}
			if (chars[k + 1] === "." && !/\d/.test(chars[k + 2] ?? "")) continue;
			if (question === -1) question = k;
			else nested++;
		} else if (depth === 0 && c === ":" && question !== -1) {
			if (nested > 0) nested--;
			else if (colon === -1) colon = k;
		}
	}
	if (wrapped === hi) return shownStrings(chars, lo + 1, hi - 1);
	const q = chars[lo];
	if (
		(q === '"' || q === "'" || q === "`") &&
		close.length === 1 &&
		close[0] === hi
	)
		return [lo];
	if (question === -1 && ors.length > 0)
		return [lo - 2, ...ors, hi + 1].flatMap((at, i, cut) =>
			i === 0 ? [] : shownStrings(chars, (cut[i - 1] ?? 0) + 2, at - 1),
		);
	if (question === -1 && ands.length > 0)
		return shownStrings(chars, (ands.at(-1) ?? 0) + 2, hi);
	if (question === -1 || colon === -1) return [];
	return [
		...shownStrings(chars, question + 1, colon - 1),
		...shownStrings(chars, colon + 1, hi),
	];
}

/** UTF-16 indexes of symbols that stand in for icons in comment-free .tsx source (see no-glyph-icon above). */
export function glyphIcons(code: string): number[] {
	const found: number[] = [];
	const chars = [...code];
	const at: number[] = []; // code point index -> UTF-16 index
	let u = 0;
	for (const ch of chars) {
		at.push(u);
		u += ch.length;
	}
	// opening quotes of the strings an element's only expression shows
	const shown = new Set(
		soleExpressions(chars).flatMap(([open, close]) =>
			shownStrings(chars, open + 1, close - 1),
		),
	);
	for (let k = 0; k < chars.length; k++) {
		const ch = chars[k] ?? "";
		const strict = STRICT.has(ch);
		if (!strict && !isSymbol(ch)) continue;
		let a = k - 1;
		while (a >= 0 && !DELIMS.has(chars[a] ?? "")) a--;
		let b = k + 1;
		while (b < chars.length && !DELIMS.has(chars[b] ?? "")) b++;
		const left = chars[a] ?? "";
		const right = chars[b] ?? "";
		const run = chars
			.slice(a + 1, b)
			.join("")
			.trim();
		if (strict) {
			const tagged = left === ">" && right === "<";
			const quoted =
				(left === '"' || left === "'" || left === "`") &&
				right === left &&
				shown.has(a);
			if (run === ch && (tagged || quoted)) found.push(at[k] ?? 0);
			continue;
		}
		// only text that opens on a tag, an expression's end or a quote; `a < b` in code is not text
		if (!TEXT_OPENS.has(left)) continue;
		const visible = [...run].filter((c) => !/\s/.test(c));
		const onlySymbols = visible.length > 0 && visible.every(isSymbol);
		const words = run.split(/\s+/);
		const edge = words[0] === ch || words[words.length - 1] === ch;
		if (onlySymbols || (words.length > 1 && edge)) found.push(at[k] ?? 0);
	}
	return found;
}

const BTN_WORD = /(?<![\w-])btn(?![\w-])/;

const STRING = /"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`/g;

/** UTF-16 indexes of each string with the class word `btn` in comment-free source, unless the string is the value
 * of a JSX attribute that is not a class (`data-kind="btn"`: the name, `=` and the quote with no space between, as
 * Biome writes an attribute; `const kind = "btn"` is an assignment and counts). */
export function btnClasses(code: string): number[] {
	const found: number[] = [];
	for (const m of code.matchAll(STRING)) {
		if (!BTN_WORD.test(m[0].slice(1, -1))) continue;
		const at = m.index ?? 0;
		const attr = /\s([\w-]+)=$/.exec(code.slice(Math.max(0, at - 80), at));
		if (attr && attr[1] !== "className" && attr[1] !== "class") continue;
		found.push(at);
	}
	return found;
}

export function checkTree(root: string): {
	files: number;
	violations: Violation[];
} {
	const src = join(root, "apps/web/src");
	if (!existsSync(src)) return { files: 0, violations: [] };
	const files = walk(src, []);
	const violations: Violation[] = [];
	for (const path of files) {
		const rel = relative(src, path).split(sep).join("/");
		const shown = `apps/web/src/${rel}`;
		const text = readFileSync(path, "utf8");
		if (rel.endsWith(".tsx") || rel.endsWith(".jsx")) {
			const code = blankComments(text);
			const tags = svgTags(code);
			const allowed = DATA_SVG[rel];
			if (tags.length > 0 && (!allowed || allowed.count !== tags.length))
				for (const at of tags)
					violations.push({
						file: shown,
						line: lineOf(text, at),
						rule: "no-inline-svg",
						message: allowed
							? `${tags.length} <svg> here, ${allowed.count} allowed (${allowed.why}); an icon comes from shared/ui/icons.tsx`
							: "an inline <svg>; take the icon from shared/ui/icons.tsx (react-icons)",
					});
			for (const at of glyphIcons(code))
				violations.push({
					file: shown,
					line: lineOf(text, at),
					rule: "no-glyph-icon",
					message: `"${String.fromCodePoint(text.codePointAt(at) ?? 32)}" draws an icon with a character; take a named icon from shared/ui/icons.tsx`,
				});
		}
		if (rel !== BUTTON_MODULE && /\.[jt]sx?$/.test(rel))
			for (const at of btnClasses(blankComments(text)))
				violations.push({
					file: shown,
					line: lineOf(text, at),
					rule: "btn-class",
					message:
						"the class btn has no look outside Button; use Button, or buttonClass() on a link or label",
				});
		for (const imp of extractImports(text)) {
			const spec = imp.specifier;
			if (spec !== "react-icons" && !spec.startsWith("react-icons/")) continue;
			if (rel !== ICONS_MODULE)
				violations.push({
					file: shown,
					line: imp.line,
					rule: "one-icon-module",
					message: `imports ${spec}; use the named icons of shared/ui/icons.tsx`,
				});
			else if (
				(spec === "react-icons" || spec.startsWith("react-icons/lib")) &&
				!imp.typeOnly
			)
				violations.push({
					file: shown,
					line: imp.line,
					rule: "react-icons-sets",
					message: `imports values from ${spec}; take icons from a set (react-icons/lu, react-icons/si, ...), only types from here`,
				});
		}
	}
	return { files: files.length, violations };
}

if (import.meta.main) {
	const { values } = parseArgs({
		args: Bun.argv.slice(2),
		options: { root: { type: "string" } },
	});
	const root = values.root ?? join(import.meta.dir, "../../..");
	const { files, violations } = checkTree(root);
	for (const v of violations)
		console.log(`${v.file}:${v.line} ${v.rule}: ${v.message}`);
	if (violations.length > 0) process.exit(1);
	console.log(`ui icons ok: ${files} files`);
}
