// The CLI entry must hand every byte of a large answer to a pipe before it exits (a pipe takes 64 KiB at a time;
// an exit right after the write cut `capcut resources --json | wc -c` at 65536).
import { afterAll, expect, test } from "bun:test";
import {
	closeSync,
	cpSync,
	mkdirSync,
	mkdtempSync,
	openSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { entriesOf } from "@fishcut/core/capcut/entries";
import { syntheticDrafts } from "@fishcut/core/capcut/synthetic-drafts";

const temp = mkdtempSync(join(tmpdir(), "cli-pipe-test-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));
const src = join(temp, "src");
for (const [rel, text] of Object.entries(syntheticDrafts())) {
	const file = join(src, rel);
	mkdirSync(join(file, ".."), { recursive: true });
	writeFileSync(file, text.replaceAll("/synthetic-media", join(temp, "m")));
}
const main = join(import.meta.dir, "..", "main.ts");

// #1309 (68e7b098f): complete bytes and JSON must survive any pipe buffer boundary.
for (const count of [32, 512, 12_000]) {
	test(`the CLI writes all ${count} generated sticker records to a pipe`, async () => {
		const draft = join(temp, `large-${count}`);
		cpSync(join(src, "synthetic-basic"), draft, { recursive: true });
		for (const rel of [
			"draft_info.json",
			"Timelines/5EED0002-0000-4000-8000-000000000001/draft_info.json",
		]) {
			const p = join(draft, rel);
			const json = JSON.parse(readFileSync(p, "utf8"));
			const stickers = entriesOf(json, "stickers");
			for (let i = 0; i < count; i++)
				stickers.push({
					id: `5EEDF000-0000-4000-8000-${String(i).padStart(12, "0")}`,
					type: "sticker",
					resource_id: `fake-resource-${i}`,
					path: `/fake-home/CapCut/Cache/fake-sticker-${i}`,
				});
			writeFileSync(p, JSON.stringify(json));
		}
		const args = [
			process.execPath,
			main,
			"capcut",
			"resources",
			draft,
			"--json",
		];
		const reference = join(temp, `reference-${count}.json`);
		const fd = openSync(reference, "w");
		try {
			expect(Bun.spawnSync(args, { stdout: fd, stderr: "pipe" }).exitCode).toBe(
				0,
			);
		} finally {
			closeSync(fd);
		}
		const expected = readFileSync(reference);
		if (count === 12_000) expect(expected.length).toBeGreaterThan(1_000_000);
		const child = Bun.spawn(args, { stdout: "pipe", stderr: "pipe" });
		// Hold the largest producer until its pipe has filled, keeping the slow-reader regression.
		if (count === 12_000) await Bun.sleep(1500);
		const actual = Buffer.from(await new Response(child.stdout).arrayBuffer());
		expect(await child.exited).toBe(0);
		expect(actual.equals(expected)).toBe(true);
		expect(() => JSON.parse(actual.toString("utf8"))).not.toThrow();
	}, 60_000);
}
