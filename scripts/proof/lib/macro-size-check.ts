// Macro file size check (#2142, from #2127): a source file with an `import ... with { type: "macro" }` stays under
// MACRO_FILE_MAX_BYTES.
//
// Why: with Bun 1.4.5, when a module loaded as a macro imports another file that has its own macro import, Bun
// transpiles that file with the macro import stripped and stores the result in its global runtime transpiler cache,
// keyed by the content hash. Every checkout that later reads the same content then runs the stripped copy and fails
// with `ReferenceError: templateData is not defined` (#2127). Bun does not write files under 4096 bytes to that
// cache, so a small file that holds only the macro call is immune (packages/core/templates/data-macro.ts, #2128).
//
// Scope: .ts .tsx .js .jsx .mjs .cjs under apps/, packages/ and scripts/ (node_modules, dist and .git skipped). The
// macro import is read with the import lexer of check-deps (lib/imports.ts), so a macro import named in a comment,
// a string or a template literal does not count.
// CLI: bun macro-size-check.ts [--root <repo>]   Prints one `file:line macro-file-size: message` per violation; exits 1.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { parseArgs } from "node:util";
import { extractImports } from "./imports.ts";

/**
 * The size at which Bun starts writing a transpiled file to its runtime transpiler cache.
 * Measured on Bun 1.4.5 (#2127): a 4090-byte file stayed out of the cache, a 4096-byte file was cached and poisoned.
 * Re-measure this on every Bun upgrade (the `packageManager` pin in package.json); the nested-macro test in
 * packages/core/templates/registry.test.ts is the way to see whether the limit moved.
 */
export const MACRO_FILE_MAX_BYTES = 4096;

const SOURCE_DIRS = ["apps", "packages", "scripts"];
const SKIP_DIRS = new Set(["node_modules", "dist", ".git"]);
const SOURCE_FILE = /\.(?:[cm]?[jt]s|[jt]sx)$/;

export interface Violation {
	file: string;
	line: number;
	bytes: number;
	message: string;
}

function walk(dir: string, out: string[]): string[] {
	for (const name of readdirSync(dir)) {
		if (SKIP_DIRS.has(name)) continue;
		const path = join(dir, name);
		const stat = statSync(path);
		if (stat.isDirectory()) walk(path, out);
		else if (stat.isFile() && SOURCE_FILE.test(name)) out.push(path);
	}
	return out;
}

export function checkTree(root: string): {
	files: number;
	macroFiles: number;
	violations: Violation[];
} {
	const files: string[] = [];
	for (const dir of SOURCE_DIRS) {
		const path = join(root, dir);
		if (existsSync(path)) walk(path, files);
	}
	const violations: Violation[] = [];
	let macroFiles = 0;
	for (const path of files.sort()) {
		const bytes = readFileSync(path);
		// Cheap filter before the lexer: a macro import always spells the word.
		if (!bytes.includes("macro")) continue;
		const macro = extractImports(bytes.toString("utf8")).find((r) => r.macro);
		if (!macro) continue;
		macroFiles++;
		if (bytes.length < MACRO_FILE_MAX_BYTES) continue;
		const file = relative(root, path).split(sep).join("/");
		violations.push({
			file,
			line: macro.line,
			bytes: bytes.length,
			message:
				`has a macro import (\`with { type: "macro" }\`) and is ${bytes.length} bytes, at or over the ` +
				`${MACRO_FILE_MAX_BYTES}-byte limit. Bun's shared transpiler cache stores a file this size with the macro ` +
				"import stripped, and later checkouts read it as a broken module (ReferenceError). Move the macro call into " +
				"a file under the limit that holds only the macro import and its call, like packages/core/templates/" +
				"data-macro.ts, and import that file (#2127)",
		});
	}
	return { files: files.length, macroFiles, violations };
}

if (import.meta.main) {
	const { values } = parseArgs({
		args: Bun.argv.slice(2),
		options: { root: { type: "string" } },
	});
	const root = values.root ?? join(import.meta.dir, "../../..");
	const { files, macroFiles, violations } = checkTree(root);
	for (const v of violations)
		console.log(`${v.file}:${v.line} macro-file-size: ${v.message}`);
	if (violations.length > 0) process.exit(1);
	console.log(
		`macro files ok: ${macroFiles} of ${files} files have a macro import, each under ${MACRO_FILE_MAX_BYTES} bytes`,
	);
}
