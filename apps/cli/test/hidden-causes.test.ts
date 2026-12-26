// #2224: files the CLI reads beside the one it was given. One that is damaged is told; one that is not there is not.
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { kitLookup } from "../src/capcut-edit/provenance.ts";
import { siblingInfoFacts } from "../src/reference.ts";
import { runSkillInstall } from "../src/skill-install.ts";
import { cleanup, tempDir } from "./helpers.ts";

const root = tempDir("fc-hidden.");
afterAll(() => cleanup(root));

test("a damaged info file next to a reference is told, and a missing one is not", () => {
	const told: string[] = [];
	const file = join(root, "clip.mp4");
	expect(siblingInfoFacts(file, (line) => told.push(line))).toBeUndefined();
	expect(told).toEqual([]);
	writeFileSync(join(root, "clip.info.json"), "{");
	expect(siblingInfoFacts(file, (line) => told.push(line))).toBeUndefined();
	expect(told).toHaveLength(1);
	expect(told[0]).toContain("clip.info.json cannot be read");
	expect(told[0]).toEndWith("(SyntaxError)");
});

test("a sound kit's list that cannot be read is told, and no kit is not", () => {
	const told: string[] = [];
	const kit = (path: string) =>
		kitLookup({ FISHCUT_LOCAL_SOUNDS: path }, root, (line) => told.push(line))(
			"a",
		);
	expect(kit(join(root, "none.jsonl"))).toBeUndefined();
	expect(told).toEqual([]);
	mkdirSync(join(root, "folder.jsonl"));
	expect(kit(join(root, "folder.jsonl"))).toBeUndefined();
	expect(told).toHaveLength(1);
	expect(told[0]).toEndWith("(EISDIR)");
});

test("skills install: a folder that cannot be read is not a folder that is not there", async () => {
	symlinkSync(join(root, "loop-b"), join(root, "loop-a"));
	symlinkSync(join(root, "loop-a"), join(root, "loop-b"));
	const why = (target: string) =>
		runSkillInstall(target, (input) => join(root, input), {} as never).then(
			() => undefined,
			(error: { error: { code: string; message: string } }) => error.error,
		);
	expect(await why("none")).toMatchObject({
		code: "not_found",
		message: "Folder not found: none",
	});
	expect(await why("loop-a")).toMatchObject({
		code: "not_found",
		message: "Folder cannot be read: loop-a (ELOOP)",
	});
});
