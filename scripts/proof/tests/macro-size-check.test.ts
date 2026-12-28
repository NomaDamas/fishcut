import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { checkTree, MACRO_FILE_MAX_BYTES } from "../lib/macro-size-check.ts";
import { cleanTemps, REPO_ROOT, sh, tempDir } from "./helpers.ts";

afterAll(cleanTemps);

const MACRO_IMPORT = `import { read } from "./read.ts" with { type: "macro" };\n`;

/** A source of exactly `bytes` bytes: `head`, then padding comment lines of plain ASCII. */
function sized(head: string, bytes: number): string {
	const pad = bytes - head.length;
	if (pad < 0) throw new Error("head is longer than the size asked for");
	return head + "/".repeat(pad);
}

const tree = (files: Record<string, string>) => {
	const root = tempDir("fishcutmacro.");
	for (const [p, text] of Object.entries(files)) {
		const path = join(root, p);
		mkdirSync(dirname(path), { recursive: true });
		writeFileSync(path, text);
	}
	return root;
};
const brief = (root: string) =>
	checkTree(root).violations.map((v) => `${v.file}:${v.line} ${v.bytes}`);

describe("macro file size", () => {
	test("the limit is the 4096 bytes measured on Bun 1.4.5", () => {
		expect(MACRO_FILE_MAX_BYTES).toBe(4096);
	});

	test("the real tree passes and still has a macro file to guard", () => {
		const result = checkTree(REPO_ROOT);
		expect(result.violations).toEqual([]);
		expect(result.macroFiles).toBeGreaterThan(0);
	});

	test("a macro file one byte under the limit passes", () => {
		const root = tree({
			"packages/core/x/small.ts": sized(
				`${MACRO_IMPORT}export const v = read();\n// `,
				MACRO_FILE_MAX_BYTES - 1,
			),
		});
		expect(brief(root)).toEqual([]);
		expect(checkTree(root).macroFiles).toBe(1);
	});

	test("a macro file at the limit fails with its name, size, limit and #2127", () => {
		const root = tree({
			"packages/core/x/big.ts": sized(
				`// header\n${MACRO_IMPORT}export const v = read();\n// `,
				MACRO_FILE_MAX_BYTES,
			),
		});
		const { violations } = checkTree(root);
		expect(brief(root)).toEqual([
			`packages/core/x/big.ts:2 ${MACRO_FILE_MAX_BYTES}`,
		]);
		expect(violations[0]?.message).toContain(`${MACRO_FILE_MAX_BYTES} bytes`);
		expect(violations[0]?.message).toContain("#2127");
	});

	test("size is counted in bytes, not characters", () => {
		const head = `${MACRO_IMPORT}export const v = read();\n// `;
		// A Korean syllable is 3 bytes in UTF-8: 1366 of them cost 4098 bytes in 1366 characters.
		const root = tree({
			"apps/web/korean.ts": head + "가".repeat(1366),
			"apps/web/ascii.ts": sized(head, MACRO_FILE_MAX_BYTES - 1),
		});
		expect(brief(root)).toEqual([
			`apps/web/korean.ts:1 ${Buffer.byteLength(head + "가".repeat(1366))}`,
		]);
	});

	test("a big file without a macro import passes, and so do mentions in comments, strings and templates", () => {
		const big = (text: string) => sized(text, MACRO_FILE_MAX_BYTES * 3);
		const root = tree({
			"apps/web/plain.ts": big(`export const v = 1;\n// `),
			"apps/web/comment.ts": big(
				`// import { read } from "./read.ts" with { type: "macro" };\n// `,
			),
			"apps/web/string.ts": big(
				`export const s = 'import { r } from "./r.ts" with { type: "macro" }';\n// `,
			),
			"apps/web/template.ts": big(
				'export const t = `\nimport { r } from "./r.ts" with { type: "macro" };\n`;\n// ',
			),
			"apps/web/other-attribute.ts": big(
				`import data from "./d.json" with { type: "json" };\n// `,
			),
		});
		expect(brief(root)).toEqual([]);
		expect(checkTree(root).macroFiles).toBe(0);
	});

	test("every source extension and every source folder is read; node_modules, dist and other folders are not", () => {
		const text = sized(`${MACRO_IMPORT}// `, MACRO_FILE_MAX_BYTES + 10);
		const root = tree({
			"apps/a.tsx": text,
			"packages/b.js": text,
			"scripts/c.mjs": text,
			"scripts/proof/d.cts": text,
			"apps/node_modules/dep/e.ts": text,
			"apps/web/dist/f.js": text,
			"docs/g.ts": text,
			"apps/h.md": text,
		});
		expect(brief(root).map((s) => s.split(":")[0])).toEqual([
			"apps/a.tsx",
			"packages/b.js",
			"scripts/c.mjs",
			"scripts/proof/d.cts",
		]);
	});

	test("the CLI prints the violation and exits 1; a clean tree exits 0", async () => {
		const bad = tree({
			"packages/core/x/big.ts": sized(
				`${MACRO_IMPORT}// `,
				MACRO_FILE_MAX_BYTES + 1,
			),
		});
		const ran = await sh([
			"bun",
			"scripts/proof/lib/macro-size-check.ts",
			"--root",
			bad,
		]);
		expect(ran.code).toBe(1);
		expect(ran.stdout).toContain("packages/core/x/big.ts:1 macro-file-size:");
		expect(ran.stdout).toContain("#2127");

		const ok = await sh(["bun", "scripts/proof/lib/macro-size-check.ts"]);
		expect(ok.code).toBe(0);
		expect(ok.stdout).toContain("macro files ok");
	});
});
