// The CLI when `lsof` gives no answer (#1416): unknown is not "nobody" and not "CapCut has it open" either. A PATH
// without `lsof` stands for a Mac where it is missing.
import "./capcut-edit-env.ts";
import { afterAll, describe, expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { syntheticDrafts } from "@fishcut/core/capcut/synthetic-drafts";
import { run } from "../src/cli.ts";

const temp = mkdtempSync(join(tmpdir(), "capcut-open-unknown-test-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));

const media = join(temp, "media-src");
mkdirSync(media);
for (const f of ["fake-clip-1.mp4", "fake-clip-2.mp4", "fake-music.mp3"])
	writeFileSync(join(media, f), `fake bytes of ${f}`);
for (const [rel, text] of Object.entries(syntheticDrafts())) {
	const file = join(temp, "src", rel);
	mkdirSync(join(file, ".."), { recursive: true });
	writeFileSync(file, text.replaceAll("/synthetic-media", media), "utf8");
}
const draft = join(temp, "src", "synthetic-basic");
const SEGMENT = "5EED0010-0000-4000-8000-000000000001";
const noLsof = join(temp, "empty-bin");
mkdirSync(noLsof);

async function cliWithoutLsof(args: string[]) {
	const out: string[] = [];
	const err: string[] = [];
	const old = process.env.PATH;
	process.env.PATH = noLsof;
	try {
		const code = await run(["capcut", ...args], {
			out: (t) => out.push(t),
			err: (t) => err.push(t),
			stdin: async () => "",
			cwd: temp,
		});
		return { code, out: out.join("\n"), err: err.join("\n") };
	} finally {
		process.env.PATH = old;
	}
}

const snapshot = (dir: string) =>
	readdirSync(dir, { recursive: true, encoding: "utf8" })
		.sort()
		.map((f) => {
			try {
				return [f, readFileSync(join(dir, f), "utf8")];
			} catch {
				return [f, null];
			}
		});

describe("capcut edits when lsof gives no answer (#1416)", () => {
	test("an in-place edit is refused as not checked (retryable), not as open in CapCut, and nothing is written", async () => {
		const before = snapshot(draft);
		// #1416 (30cf9eab5): independent edit commands get the same retryable unknown state.
		for (const [verb, ...args] of [
			["delete"],
			["move", "--at", "1s"],
			["speed", "--speed", "2"],
		]) {
			const r = await cliWithoutLsof([
				"segment",
				verb as string,
				draft,
				"--segment",
				SEGMENT,
				...args,
				"--in-place",
			]);
			expect(r.code).toBe(1);
			expect(r.err).toContain(
				"could not check whether CapCut has the draft open",
			);
			expect(r.err).toContain("nothing was written");
			expect(r.err).not.toContain("refusing to edit a draft CapCut has open");
			expect(r.err).toContain("retryable: yes");
			expect(snapshot(draft)).toEqual(before);
		}
	});

	test("capcut show says the open state is unknown, not open", async () => {
		const json = await cliWithoutLsof(["show", draft, "--json"]);
		expect(json.code).toBe(0);
		expect(JSON.parse(json.out).open_in_capcut).toBeNull();
		const text = await cliWithoutLsof(["show", draft]);
		expect(text.out).not.toContain("[open in CapCut]");
		expect(text.out).toContain("[open in CapCut: unknown]");
	});
});
