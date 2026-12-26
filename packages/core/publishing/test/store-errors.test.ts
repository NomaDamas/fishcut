import { afterAll, describe, expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PublishingStore } from "../store.ts";

const dirs: string[] = [];
afterAll(() => {
	for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

describe("publishing store errors", () => {
	test("does not turn a damaged state file into an empty state", () => {
		const dir = mkdtempSync(join(tmpdir(), "fishcut-publishing-store-"));
		dirs.push(dir);
		const path = join(dir, "state.json");
		writeFileSync(path, "{not json");
		const store = new PublishingStore(dir);

		expect(() => store.state()).toThrow(
			/publishing data could not be read safely/,
		);
		expect(() => store.update((state) => state)).toThrow(
			/publishing data could not be read safely/,
		);
		expect(readFileSync(path, "utf8")).toBe("{not json");
	});

	test("a damaged list of pinned comment templates is a storage error, not a crash or an empty list", () => {
		for (const bad of [
			"x",
			{},
			[null],
			[{ name: 1, variants: {} }],
			[{ name: "a" }],
			[{ name: "a", variants: [] }],
		]) {
			const dir = mkdtempSync(join(tmpdir(), "fishcut-publishing-pinned-"));
			dirs.push(dir);
			writeFileSync(
				join(dir, "state.json"),
				JSON.stringify({
					version: 1,
					channels: [],
					copies: {},
					copyHistory: {},
					selections: {},
					pinnedTemplates: bad,
				}),
			);
			const store = new PublishingStore(dir);
			expect(() => store.pinnedTemplates()).toThrow(
				/publishing data could not be read safely/,
			);
		}
	});

	test("does not treat a malformed lock as a busy channel", async () => {
		const dir = mkdtempSync(join(tmpdir(), "fishcut-publishing-lock-"));
		dirs.push(dir);
		mkdirSync(join(dir, "locks"));
		writeFileSync(join(dir, "locks", "channel"), "not-a-pid");

		await expect(
			new PublishingStore(dir).withLock("channel", async () => undefined),
		).rejects.toThrow(/publishing data could not be read safely/);
	});
});
