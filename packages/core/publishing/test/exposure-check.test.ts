// The exposure check of a channel (glossary 노출 점검, #2203): the date is kept per channel, survives a reconnect's save and
// goes with the channel; only a service with items has a check.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { exposureItems } from "../exposure-check.ts";
import { Publisher } from "../publisher.ts";
import { MemoryVault } from "../vault.ts";

const dirs: string[] = [];
afterAll(() => {
	for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

function world() {
	const dir = mkdtempSync(join(tmpdir(), "fishcut-exposure-"));
	dirs.push(dir);
	const publisher = new Publisher({
		dir: join(dir, "publishing"),
		vault: new MemoryVault(),
		fetch: (() => {
			throw new Error("no network in this test");
		}) as unknown as typeof fetch,
	});
	for (const [id, platform, name] of [
		["ch_ig", "instagram", "Reels"],
		["ch_ig2", "instagram", "Other"],
		["ch_yt", "youtube", "Main"],
	] as const)
		publisher.store.saveChannel({
			id,
			platform,
			name,
			createdAt: "2026-12-16T00:00:00Z",
			defaults: { description: "Common words" },
		});
	return publisher;
}

describe("exposure check", () => {
	test("only Instagram has items, and an odd platform name has none", () => {
		expect(exposureItems("instagram").map((i) => i.id)).toEqual([
			"search-engines",
			"shares",
			"embeds",
		]);
		for (const p of ["youtube", "tiktok", "constructor", ""])
			expect(exposureItems(p)).toEqual([]);
	});

	test("keeps the time on that channel alone and leaves its other fields", () => {
		const publisher = world();
		const before = Date.now();
		const saved = publisher.checkExposure("Reels");
		expect(Date.parse(saved.exposureCheckedAt ?? "")).toBeGreaterThanOrEqual(
			before,
		);
		expect(publisher.store.channel("ch_ig")).toEqual(saved);
		expect(saved.defaults).toEqual({ description: "Common words" });
		expect(publisher.store.channel("ch_ig2")).not.toHaveProperty(
			"exposureCheckedAt",
		);
		// what the screen reads carries it
		expect(
			publisher.channels().find((c) => c.id === "ch_ig")?.exposureCheckedAt,
		).toBe(saved.exposureCheckedAt);
	});

	test("goes with the channel when the channel is removed", () => {
		const publisher = world();
		publisher.checkExposure("ch_ig");
		publisher.store.removeChannel("ch_ig");
		expect(JSON.stringify(publisher.store.state())).not.toContain(
			"exposureCheckedAt",
		);
	});

	test("an unknown channel and a service without a check are refused and change nothing", () => {
		const publisher = world();
		const before = JSON.stringify(publisher.store.state());
		expect(() => publisher.checkExposure("nope")).toThrow(/no channel/);
		expect(() => publisher.checkExposure("Main")).toThrow(/no exposure check/);
		expect(JSON.stringify(publisher.store.state())).toBe(before);
	});
});
