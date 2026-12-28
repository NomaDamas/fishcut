// A CapCut cache path written under another user's folder (a draft made on another Mac): import opens media paths as
// the draft writes them, so the classifier must not call the file drawn because this Mac has it under its own folder
// (#1484). All values plainly fake; the cache is a temporary folder (FISHCUT_CAPCUT_CACHE_ROOTS), never the real one.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { syntheticDrafts } from "@fishcut/core/capcut/synthetic-drafts";
import type { VideoDocument } from "@fishcut/core/document";
import { FFMPEG } from "@fishcut/core/ffmpeg";
import { importDraft } from "../src/capcut-draft.ts";
import { makeRealMedia } from "./capcut-media-fixtures.ts";

const temp = realpathSync(mkdtempSync(join(tmpdir(), "capcut-cache-assets-")));
const saved = process.env.FISHCUT_CAPCUT_CACHE_ROOTS;
const cache = join(temp, "home/Movies/CapCut/User Data");
const music = join(cache, "Cache/music/song.wav");
const sticker = join(cache, "Cache/artistEffect/1/sticker.png");
const real = makeRealMedia(join(temp, "media-src"));

beforeAll(() => {
	process.env.FISHCUT_CAPCUT_CACHE_ROOTS = cache;
	mkdirSync(join(cache, "Cache/music"), { recursive: true });
	mkdirSync(join(cache, "Cache/artistEffect/1"), { recursive: true });
	writeFileSync(music, readFileSync(real.wav));
	const r = Bun.spawnSync([
		FFMPEG,
		"-v",
		"error",
		"-f",
		"lavfi",
		"-i",
		"color=c=red:s=32x32",
		"-frames:v",
		"1",
		"-y",
		sticker,
	]);
	if (r.exitCode !== 0) throw new Error(r.stderr.toString());
});
afterAll(() => {
	if (saved === undefined) delete process.env.FISHCUT_CAPCUT_CACHE_ROOTS;
	else process.env.FISHCUT_CAPCUT_CACHE_ROOTS = saved;
	rmSync(temp, { recursive: true, force: true });
});

let n = 0;
/** The synthetic draft with its clips on real files and its music and sticker at the given paths. */
function draftWith(musicPath: string, stickerPath: string): string {
	const src = join(temp, `src-${n++}`);
	for (const [rel, text] of Object.entries(syntheticDrafts())) {
		const file = join(src, rel);
		mkdirSync(join(file, ".."), { recursive: true });
		writeFileSync(
			file,
			text
				.replaceAll("/synthetic-media/fake-clip-1.mp4", real.mp4)
				.replaceAll("/synthetic-media/fake-clip-2.mp4", real.mp4)
				.replaceAll("/synthetic-media/fake-music.mp3", musicPath)
				.replaceAll("/fake-home/CapCut/Cache/fake-sticker", stickerPath),
			"utf8",
		);
	}
	return join(src, "synthetic-basic");
}

const MUSIC = "5EED0020-0000-4000-8000-000000000005";
const STICKER = "5EED0020-0000-4000-8000-000000000004";

describe("capcut import of a cache path from another Mac (#1484)", () => {
	test("a cache path written under another user's folder: import does not open this Mac's copy, and the classifier agrees", () => {
		const other = (p: string) =>
			p.replace(join(temp, "home"), "/fake-other-mac/home");
		const out = join(temp, "p-other-user");
		const summary = importDraft(
			draftWith(other(music), other(sticker)),
			out,
			true,
		);
		const doc = JSON.parse(
			readFileSync(join(out, "document.json"), "utf8"),
		) as VideoDocument;
		for (const id of [MUSIC, STICKER]) {
			// import: no file, so the 조각 comes in as kind capcut and draws nothing
			expect(doc.assets.find((a) => a.id === id)?.kind).toBe("capcut");
			const r = summary.resources?.records.find(
				(x) => x.id === id && x.role === "item",
			);
			expect(r?.class).toBe("not-supported");
			expect(r?.reason).toContain("import opens the path as written");
		}
	});
});
