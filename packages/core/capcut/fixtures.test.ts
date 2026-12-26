// The committed synthetic drafts (fixtures/) are exactly what synthetic-drafts.ts makes: one source, no drift.
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { syntheticDrafts } from "./synthetic-drafts.ts";

const dir = join(import.meta.dir, "fixtures");

describe("synthetic drafts", () => {
	test("the committed folders equal the generator output (bun packages/core/capcut/synthetic-drafts.ts packages/core/capcut/fixtures)", () => {
		const made = syntheticDrafts();
		const found: Record<string, string> = {};
		for (const e of readdirSync(dir, { recursive: true, withFileTypes: true }))
			if (e.isFile()) {
				const rel = join(e.parentPath.slice(dir.length + 1), e.name);
				found[rel] = readFileSync(join(dir, rel), "utf8");
			}
		expect(Object.keys(found).sort()).toEqual(Object.keys(made).sort());
		for (const [rel, text] of Object.entries(made))
			expect(found[rel]).toBe(text);
	});
});
