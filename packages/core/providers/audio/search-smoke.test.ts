// Live Openverse: one search and one fetch against the real service (free, no key). Skipped unless
// FISHCUT_AUDIO_SEARCH_SMOKE=1; it uses 2 of the anonymous limit's 20 calls a minute.
//   FISHCUT_AUDIO_SEARCH_SMOKE=1 bun test packages/core/providers/audio/search-smoke.test.ts
import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OpenverseProvider } from "./openverse.ts";

const live = process.env.FISHCUT_AUDIO_SEARCH_SMOKE === "1";

test.skipIf(!live)(
	"openverse: a CC0 sound effect search and a fetch of the first result",
	async () => {
		const p = new OpenverseProvider({ env: {}, keys: () => undefined });
		const page = await p.search(
			{ query: "whoosh", kind: "sfx", licenses: ["cc0"], page: 1 },
			{},
		);
		expect(page.items.length).toBeGreaterThan(0);
		expect(page.items.every((i) => i.license.id === "CC0-1.0")).toBe(true);
		const item = page.items[0];
		if (!item) throw new Error("no result");
		const dir = mkdtempSync(join(tmpdir(), "fc-openverse-smoke-"));
		try {
			const got = await p.fetch(item, join(dir, "audio.bin"), { workDir: dir });
			expect(got.bytes).toBeGreaterThan(1000);
			expect(readFileSync(got.path).length).toBe(got.bytes);
			expect(got.record.license_id).toBe("CC0-1.0");
			console.log(
				JSON.stringify({
					total: page.total,
					items: page.items.length,
					dropped: page.dropped,
					first: { ...got.record, bytes: got.bytes },
				}),
			);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	},
	60_000,
);
