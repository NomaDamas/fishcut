// `./fishcut capcut` commands on a draft with a swap folder a stopped write left beside it (#1478): every command that
// opens the draft warns with the folder's path, in plain output and in --json `warnings`, and nothing else changes.
// All values plainly fake.
import "./capcut-edit-env.ts";
import { afterAll, describe, expect, test } from "bun:test";
import {
	cpSync,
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

const SLOW = 60_000;
const temp = mkdtempSync(join(tmpdir(), "capcut-leftover-cli-test-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));

const media = join(temp, "media");
mkdirSync(media);
for (const f of ["fake-clip-1.mp4", "fake-clip-2.mp4", "fake-music.mp3"])
	writeFileSync(join(media, f), `fake bytes of ${f}`);
for (const [rel, text] of Object.entries(syntheticDrafts())) {
	const file = join(temp, "src", rel);
	mkdirSync(join(file, ".."), { recursive: true });
	writeFileSync(file, text.replaceAll("/synthetic-media", media), "utf8");
}
const SEGMENT = "5EED0010-0000-4000-8000-000000000001";

async function capcut(args: string[]) {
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

let n = 0;
/** A fishcut-test-* copy of the synthetic draft (edited in place without flags) and, unless `clean`, a leftover. */
function fresh(clean = false): { draft: string; leftover: string } {
	const parent = join(temp, `p${n++}`);
	const draft = join(parent, "fishcut-test-left");
	cpSync(join(temp, "src", "synthetic-basic"), draft, { recursive: true });
	// macOS gives no process an id above 99998: the write that made it is gone
	const leftover = join(
		parent,
		".fishcut-test-left.fishcut-old-99999-deadbeef",
	);
	if (!clean) {
		mkdirSync(leftover);
		writeFileSync(join(leftover, "draft_info.json"), "{}");
	}
	return { draft, leftover };
}

const warnsOf = (out: string) =>
	(JSON.parse(out) as { warnings?: string[] }).warnings ?? [];

describe("a swap folder a stopped write left is reported, never touched (#1478)", () => {
	test(
		"show: a warning with the path, plain and --json; exit 0",
		async () => {
			const { draft, leftover } = fresh();
			const plain = await capcut(["show", draft]);
			expect(plain.code).toBe(0);
			expect(plain.out).toContain(`warning: ${leftover}`);
			const json = await capcut(["show", draft, "--json"]);
			expect(json.code).toBe(0);
			expect(warnsOf(json.out)).toEqual([expect.stringContaining(leftover)]);
			expect(warnsOf(json.out)[0]).toContain("never deletes");
			expect(existsSync(leftover)).toBe(true);
		},
		SLOW,
	);

	test(
		"an edit, an edit with nothing to change, and undo warn too; the edit is written as before",
		async () => {
			const { draft, leftover } = fresh();
			const del = await capcut([
				"segment",
				"delete",
				draft,
				"--segment",
				SEGMENT,
				"--json",
			]);
			expect(del.code).toBe(0);
			expect(JSON.parse(del.out)).toMatchObject({ ok: true, changed: true });
			expect(warnsOf(del.out)).toEqual([expect.stringContaining(leftover)]);
			const same = await capcut([
				"track",
				"set",
				draft,
				"--track",
				"@0",
				"--magnet",
				"on",
			]);
			expect(same.code).toBe(0);
			expect(same.out).toContain("nothing to change");
			expect(same.out).toContain(`warning: ${leftover}`);
			const undo = await capcut(["undo", draft]);
			expect(undo.code).toBe(0);
			expect(undo.out).toContain(`warning: ${leftover}`);
			expect(existsSync(leftover)).toBe(true);
		},
		SLOW,
	);

	test(
		"no leftover: no warning",
		async () => {
			const { draft } = fresh(true);
			expect(warnsOf((await capcut(["show", draft, "--json"])).out)).toEqual(
				[],
			);
			const del = await capcut([
				"segment",
				"delete",
				draft,
				"--segment",
				SEGMENT,
				"--json",
			]);
			expect(warnsOf(del.out)).toEqual([]);
		},
		SLOW,
	);
});
