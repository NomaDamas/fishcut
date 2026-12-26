// `capcut resources`, `capcut import` and `capcut write` with a swap folder a stopped write left beside the draft
// (#1478): the path is named in plain output (`warning:` lines) and --json (`warnings`), the exit code and result do
// not change, and without one nothing is printed. `capcut render` is in capcut-leftover-render.e2e.test.ts.
// All values plainly fake.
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
import { basename, dirname, join } from "node:path";
import { syntheticDrafts } from "@fishcut/core/capcut/synthetic-drafts";
import { run } from "../src/cli.ts";

const temp = mkdtempSync(join(tmpdir(), "capcut-leftover-commands-test-"));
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
/** A swap folder of a gone process (macOS gives no process an id above 99998) beside `draft`. */
function leaveBeside(draft: string, suffix = "deadbeef"): string {
	const left = join(
		dirname(draft),
		`.${basename(draft)}.fishcut-old-99999-${suffix}`,
	);
	mkdirSync(left);
	writeFileSync(join(left, "draft_info.json"), "{}");
	return left;
}
/** A copy of the synthetic draft in a folder of its own, with a leftover beside it unless `clean`. */
function fresh(clean = false): { draft: string; leftover: string | undefined } {
	const draft = join(temp, `p${n++}`, "fishcut-test-left");
	cpSync(join(temp, "src", "synthetic-basic"), draft, { recursive: true });
	return { draft, leftover: clean ? undefined : leaveBeside(draft) };
}
const warnsOf = (out: string) =>
	(JSON.parse(out) as { warnings?: string[] }).warnings;

describe("resources, import and write name a leftover swap folder (#1478)", () => {
	// #1478 (f790af2e8, f78be1f01): every diagnostic command lists every current leftover without consuming it.
	test("generated leftover sets are preserved and reported by show, resources and import", async () => {
		for (const count of [0, 1, 3]) {
			const { draft } = fresh(true);
			const expected = Array.from({ length: count }, (_, i) =>
				leaveBeside(draft, i.toString(16).padStart(8, "0")),
			);
			for (const args of [
				["show", draft],
				["resources", draft],
				["import", draft, "--out", join(temp, `proj${n++}`)],
			]) {
				const result = await capcut([...args, "--json"]);
				const warnings = warnsOf(result.out) ?? [];
				for (const folder of expected) {
					expect(warnings.filter((w) => w.includes(folder))).toHaveLength(1);
					expect(existsSync(folder)).toBe(true);
				}
				expect(warnings.filter((w) => w.includes("fishcut-old-"))).toHaveLength(
					count,
				);
			}
		}
	}, 30_000);

	test("resources: plain and --json; the exit code is the command's own", async () => {
		const { draft, leftover } = fresh();
		const plain = await capcut(["resources", draft]);
		const json = await capcut(["resources", draft, "--json"]);
		const clean = await capcut(["resources", fresh(true).draft, "--json"]);
		expect(plain.code).toBe(clean.code);
		expect(json.code).toBe(clean.code);
		expect(plain.out).toContain(`warning: ${leftover}`);
		expect(warnsOf(json.out)).toEqual([
			expect.stringContaining(leftover as string),
		]);
		expect(warnsOf(clean.out)).toEqual([]);
		expect(existsSync(leftover as string)).toBe(true);
	});

	test("import: plain and --json, exit 0; none without a leftover", async () => {
		const { draft, leftover } = fresh();
		const plain = await capcut([
			"import",
			draft,
			"--out",
			join(temp, `proj${n++}`),
		]);
		expect(plain.code).toBe(0);
		expect(plain.out).toContain(`warning: ${leftover}`);
		const json = await capcut([
			"import",
			draft,
			"--out",
			join(temp, `proj${n++}`),
			"--json",
		]);
		expect(json.code).toBe(0);
		expect(warnsOf(json.out)).toEqual([
			expect.stringContaining(leftover as string),
		]);
		const clean = await capcut([
			"import",
			fresh(true).draft,
			"--out",
			join(temp, `proj${n++}`),
		]);
		expect(clean.code).toBe(0);
		expect(clean.out).not.toContain("warning:");
	});

	test("write: the folder it wrote, after the write; none without a leftover", async () => {
		const { draft } = fresh(true);
		const project = join(temp, `proj${n++}`);
		expect((await capcut(["import", draft, "--out", project])).code).toBe(0);
		// a swap folder already beside the place the new draft goes
		// #1478 (f790af2e8): all leftover sibling paths survive the write and appear exactly once on its answer.
		for (const count of [2, 4]) {
			const target = join(temp, `multiple-${n++}`, "fishcut-test-written");
			mkdirSync(dirname(target), { recursive: true });
			const expected = Array.from({ length: count }, (_, i) =>
				leaveBeside(target, i.toString(16).padStart(8, "0")),
			);
			const result = await capcut([
				"write",
				project,
				"--out",
				target,
				"--json",
			]);
			expect(result.code).toBe(0);
			const found = warnsOf(result.out) ?? [];
			expect(found).toHaveLength(count);
			for (const folder of expected) {
				expect(found.filter((w) => w.includes(folder))).toHaveLength(1);
				expect(existsSync(folder)).toBe(true);
			}
		}
		const target = join(temp, `w${n++}`, "fishcut-test-written");
		mkdirSync(join(target, ".."), { recursive: true });
		const left = leaveBeside(target);
		const plain = await capcut(["write", project, "--out", target]);
		expect(plain.code).toBe(0);
		expect(plain.out).toContain(`warning: ${left}`);
		const second = join(temp, `w${n++}`, "fishcut-test-written");
		mkdirSync(join(second, ".."), { recursive: true });
		const left2 = leaveBeside(second);
		const json = await capcut(["write", project, "--out", second, "--json"]);
		expect(json.code).toBe(0);
		expect(warnsOf(json.out)).toEqual([expect.stringContaining(left2)]);
		const other = join(temp, `w${n++}`, "fishcut-test-written");
		const clean = await capcut(["write", project, "--out", other, "--json"]);
		expect(clean.code).toBe(0);
		expect(warnsOf(clean.out)).toEqual([]);
		expect(existsSync(left)).toBe(true);
	});
});
