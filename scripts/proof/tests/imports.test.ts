import { describe, expect, test } from "bun:test";
import { extractImports } from "../lib/imports.ts";

const specs = (src: string) =>
	extractImports(src).map((i) => [i.specifier, i.kind, i.line]);

describe("extractImports", () => {
	test("finds every static form, type-only ones included", () => {
		const src = [
			'import type { A } from "type-only";',
			'import B, { C } from "default-and-named";',
			'import * as D from "namespace";',
			'import "side-effect";',
			'export * from "reexport-star";',
			'export * as ns from "reexport-ns";',
			'export { e } from "reexport-named";',
			'export type { T } from "reexport-type";',
			'import F = require("import-equals");',
		].join("\n");
		expect(specs(src)).toEqual([
			["type-only", "import", 1],
			["default-and-named", "import", 2],
			["namespace", "import", 3],
			["side-effect", "side-effect", 4],
			["reexport-star", "export-from", 5],
			["reexport-ns", "export-from", 6],
			["reexport-named", "export-from", 7],
			["reexport-type", "export-from", 8],
			["import-equals", "require", 9],
		]);
	});

	test("type-only markers match Bun's runtime imports for named clauses", () => {
		const transpiler = new Bun.Transpiler({
			loader: "ts",
			tsconfig: '{"compilerOptions":{"verbatimModuleSyntax":true}}',
		});
		for (const statement of [
			'import { type A, type B as C } from "module";',
			'export { type A, type B as C } from "module";',
			'import { type A, value } from "module";',
			'export { value, type A } from "module";',
			'import { type as A } from "module";',
			'export { type as as A } from "module";',
			'import type, { type A } from "module";',
			'import {} from "module";',
			'export {} from "module";',
			'import "module";',
		]) {
			const [ref] = extractImports(statement);
			expect(ref?.specifier).toBe("module");
			expect(ref?.typeOnly === true, statement).toBe(
				transpiler.scanImports(statement).length === 0,
			);
		}
	});

	test("finds dynamic imports, requires and import types", () => {
		const src = [
			'const a = await import("dynamic");',
			'const b = require("required");',
			'type T = typeof import("type-query");',
		].join("\n");
		expect(specs(src)).toEqual([
			["dynamic", "dynamic", 1],
			["required", "require", 2],
			["type-query", "dynamic", 3],
		]);
	});

	test("handles a multi-line import and reports the line of the specifier", () => {
		const src = 'import {\n\ta,\n\tb,\n} from "multi";\n';
		expect(specs(src)).toEqual([["multi", "import", 4]]);
	});

	test("ignores comments, strings, templates and regex literals", () => {
		const src = [
			'// import a from "line-comment";',
			'/* import b from "block-comment";',
			'import c from "also-block-comment"; */',
			"const s = \"import d from 'in-string'\";",
			// biome-ignore lint/suspicious/noTemplateCurlyInString: the scanner's input is this very text
			'const t = `import e from "in-template" ${"import f from \'in-expr\'"}`;',
			'const r = /["\'`]import g from "in-regex"/;',
			'const glob = "apps/**/*.ts";',
			'import real from "the-only-one";',
		].join("\n");
		expect(specs(src)).toEqual([["the-only-one", "import", 8]]);
	});

	test("does not mistake property access for an import", () => {
		const src =
			'a.import("x"); b.require("y"); const m = import.meta.url; Array.from("abc");\n';
		expect(specs(src)).toEqual([]);
	});

	test("an apostrophe in JSX text costs one line, not the file", () => {
		const src = [
			"const a = <p>Don't</p>;",
			'import after from "still-found";',
		].join("\n");
		expect(specs(src)).toEqual([["still-found", "import", 2]]);
	});
});
