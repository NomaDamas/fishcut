// Live keyless sources of 사진과 영상 검색: one search and one fetch against the real Openverse images, Wikimedia
// Commons and NASA Images (free, no key). Skipped unless FISHCUT_VISUAL_SEARCH_SMOKE=1; it makes 9 calls in all.
// Pexels, Pixabay and Coverr need the person's own key and are not part of this smoke.
//   FISHCUT_VISUAL_SEARCH_SMOKE=1 bun test packages/core/providers/visual-search/search-smoke.test.ts
import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NasaImagesProvider } from "./nasa-images.ts";
import { OpenverseImagesProvider } from "./openverse-images.ts";
import type { VisualSearchProvider, VisualSearchRequest } from "./search.ts";
import { WikimediaCommonsProvider } from "./wikimedia-commons.ts";

const live = process.env.FISHCUT_VISUAL_SEARCH_SMOKE === "1";

async function searchAndFetch(
	p: VisualSearchProvider,
	req: VisualSearchRequest,
): Promise<void> {
	const page = await p.search(req, {});
	expect(page.items.length).toBeGreaterThan(0);
	const item = page.items[0];
	if (!item) throw new Error("no result");
	const dir = mkdtempSync(join(tmpdir(), `fc-${p.id}-smoke-`));
	try {
		const still = await p.preview(item, "still", {});
		expect(still.bytes.length).toBeGreaterThan(100);
		const got = await p.fetch(item, join(dir, "media.bin"), { workDir: dir });
		expect(got.bytes).toBeGreaterThan(1000);
		expect(readFileSync(got.path).length).toBe(got.bytes);
		expect(got.record.license_id).toBe(item.license.id);
		console.log(
			JSON.stringify({
				source: p.id,
				total: page.total,
				items: page.items.length,
				dropped: page.dropped,
				first: {
					...got.record,
					type: got.type,
					bytes: got.bytes,
					still: still.bytes.length,
				},
			}),
		);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

test.skipIf(!live)(
	"openverse images: a CC0 and public domain photo search, its still and a fetch of the first result",
	() =>
		searchAndFetch(
			new OpenverseImagesProvider({ env: {}, keys: () => undefined }),
			{
				query: "street",
				kind: "photo",
				orientation: "any",
				licenses: ["cc0", "pd", "site"],
				page: 1,
			},
		),
	60_000,
);

test.skipIf(!live)(
	"wikimedia commons: a CC0 or CC BY video search, its still and a fetch of the first result",
	() =>
		searchAndFetch(
			new WikimediaCommonsProvider({ env: {}, keys: () => undefined }),
			{
				query: "ocean",
				kind: "video",
				orientation: "any",
				licenses: ["cc0", "pd", "by"],
				page: 1,
			},
		),
	120_000,
);

test.skipIf(!live)(
	"wikimedia commons: a CC BY-SA photo search, its still and a fetch of the first result",
	() =>
		searchAndFetch(
			new WikimediaCommonsProvider({ env: {}, keys: () => undefined }),
			{
				query: "street",
				kind: "photo",
				orientation: "any",
				licenses: ["by-sa"],
				page: 1,
			},
		),
	120_000,
);

test.skipIf(!live)(
	"nasa images: a photo search, its still and a fetch of the first result; a video search and its preview",
	async () => {
		const p = new NasaImagesProvider({ env: {}, keys: () => undefined });
		await searchAndFetch(p, {
			query: "earth",
			kind: "photo",
			orientation: "any",
			licenses: ["pd"],
			page: 1,
		});
		const videos = await p.search(
			{
				query: "earth",
				kind: "video",
				orientation: "any",
				licenses: ["pd"],
				page: 1,
			},
			{},
		);
		const first = videos.items[0];
		if (!first) throw new Error("no NASA video");
		const moving = await p.preview(first, "video", {});
		expect(moving.bytes.length).toBeGreaterThan(1000);
		console.log(
			JSON.stringify({
				source: p.id,
				video: first.id,
				items: videos.items.length,
				preview_bytes: moving.bytes.length,
			}),
		);
	},
	120_000,
);
