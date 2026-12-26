// `./fishcut capcut ... --out` from a draft CapCut has open (#1503): the copy does not get CapCut's `.locked`, so it
// is not judged open and a later in-place edit of it is not refused. Synthetic draft; no CapCut involved.
import "./capcut-edit-env.ts";
import { afterAll, describe, expect, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { syntheticDrafts } from "@fishcut/core/capcut/synthetic-drafts";
import { run } from "../src/cli.ts";

const temp = mkdtempSync(join(tmpdir(), "capcut-locked-copy-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));
const src = join(temp, "src");
for (const [rel, text] of Object.entries(syntheticDrafts())) {
	const file = join(src, rel);
	mkdirSync(join(file, ".."), { recursive: true });
	writeFileSync(file, text, "utf8");
}
const basic = join(src, "synthetic-basic");
const CAPTION = "5EED0010-0000-4000-8000-000000000003";

async function cli(args: string[]) {
	const out: string[] = [];
	const err: string[] = [];
	const code = await run(["capcut", ...args], {
		out: (t) => out.push(t),
		err: (t) => err.push(t),
		stdin: async () => "",
		cwd: temp,
	});
	return { code, out: out.join("\n"), err: err.join("\n") };
}

describe("--out copy of a draft CapCut has open (#1503)", () => {
	test("the copy has no .locked and its in-place edit is not refused", async () => {
		writeFileSync(join(basic, ".locked"), "");
		const copy = join(temp, "fishcut-test-copy");
		const made = await cli([
			"segment",
			"move",
			basic,
			"--segment",
			CAPTION,
			"--at",
			"1s",
			"--out",
			copy,
			"--json",
		]);
		expect(made.err).toBe("");
		expect(made.code).toBe(0);
		expect(existsSync(join(copy, ".locked"))).toBe(false);
		expect(existsSync(join(basic, ".locked"))).toBe(true);
		const again = await cli([
			"segment",
			"move",
			copy,
			"--segment",
			CAPTION,
			"--at",
			"2s",
			"--in-place",
			"--json",
		]);
		expect(again.err).toBe("");
		expect(again.code).toBe(0);
		expect(existsSync(join(copy, ".locked"))).toBe(false);
	}, 60_000);
});
