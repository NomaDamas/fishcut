// CapCut cache files a draft uses as media (a still sticker image, music): `capcut import` marks them as CapCut cache
// resources, reads them where they are instead of copying them, and the project bundle leaves them out (#1484). The
// classifier agrees with what import opens (a cache path written under another user's folder is not drawn). Only a
// path under a cache root counts: a file of the draft's own at a path that merely holds `/User Data/` or
// `.app/Contents/` is the person's media, and a link in the cache that points outside it is copied, not linked. All
// values plainly fake; the cache is a temporary folder (FISHCUT_CAPCUT_CACHE_ROOTS), never the real one.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readlinkSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CAPCUT_CACHE_PROVIDER } from "@fishcut/core/capcut";
import { syntheticDrafts } from "@fishcut/core/capcut/synthetic-drafts";
import { CommandRunner, createDefaultCommands } from "@fishcut/core/commands";
import type { VideoDocument } from "@fishcut/core/document";
import { FFMPEG, ffmpegCache } from "@fishcut/core/ffmpeg";
import { History } from "@fishcut/core/history";
import type { Json } from "@fishcut/core/kernel";
import { createDefaultKinds } from "@fishcut/core/kinds";
import { planBundle } from "@fishcut/core/project";
import { importDraft, writeDraft } from "../src/capcut-draft.ts";
import { makeRealMedia } from "./capcut-media-fixtures.ts";
import { cli } from "./helpers.ts";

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

// 72a1b200d: classify each asset independently. The same two files can live under the
// cache or a user folder, and changing one location must not change the other's exportability.
test("generated cache and local placements agree across import, file links and bundle membership", () => {
	for (let mask = 0; mask < 4; mask++) {
		const fromCache = (bit: number) => (mask & (1 << bit)) !== 0;
		const ma = join(fromCache(0) ? cache : temp, `mix-${mask}`, "music.wav");
		const st = join(fromCache(1) ? cache : temp, `mix-${mask}`, "sticker.png");
		placeAt(ma, st);
		const got = imported(`mix-out-${mask}`, ma, st);
		for (const [i, id] of [MUSIC, STICKER].entries()) {
			expect(
				got.asset(id)?.provenance?.provider === CAPCUT_CACHE_PROVIDER,
			).toBe(fromCache(i));
			expect(got.linked(id)).toBe(fromCache(i));
			expect(
				got.plan.files.some((f) => f.sha256 === got.asset(id)?.source?.sha256),
			).toBe(!fromCache(i));
		}
		const roundTripped = writeDraft(
			join(temp, `mix-out-${mask}`),
			join(temp, `mix-written-${mask}`),
		);
		const sidecar = join(roundTripped.draft, "fishcut.json");
		const extensions = existsSync(sidecar)
			? JSON.parse(readFileSync(sidecar, "utf8"))
			: {};
		expect(extensions.assets).toBeUndefined();
		const done = importDraft(
			roundTripped.draft,
			join(temp, `mix-reopened-${mask}`),
			true,
		);
		for (const [i, id] of [MUSIC, STICKER].entries()) {
			const item = done.resources?.records.find(
				(row) => row.role === "item" && row.id === id,
			);
			expect(item?.class).toBe(fromCache(i) ? "local-cache" : "user-media");
		}
	}
});
describe("capcut import of CapCut cache media (#1484)", () => {
	test("music and a still sticker from the cache are marked, read where they are, and left out of the bundle", () => {
		const out = join(temp, "p-cache");
		// a render's import: it also classifies the draft's resources
		const summary = importDraft(draftWith(music, sticker), out, true);
		const doc = JSON.parse(
			readFileSync(join(out, "document.json"), "utf8"),
		) as VideoDocument;
		const asset = (id: string) => doc.assets.find((a) => a.id === id);
		for (const [id, file] of [
			[MUSIC, music],
			[STICKER, sticker],
		] as const) {
			const a = asset(id);
			expect(a?.source?.root).toBe("project");
			expect(a?.provenance?.provider).toBe(CAPCUT_CACHE_PROVIDER);
			// a link to the cache file, not a copy of CapCut's bytes in the project
			const at = join(out, a?.source?.path ?? "");
			expect(lstatSync(at).isSymbolicLink()).toBe(true);
			expect(readlinkSync(at)).toBe(file);
		}
		// the user's own clip is a copy and carries no mark
		const clip = asset("5EED0020-0000-4000-8000-000000000001");
		expect(clip?.provenance).toBeUndefined();
		expect(
			lstatSync(join(out, clip?.source?.path ?? "")).isSymbolicLink(),
		).toBe(false);
		// the bundle carries the clip, not the cache files
		const plan = planBundle(doc);
		expect(plan.left_out.map((l) => [l.asset_id, l.reason]).sort()).toEqual([
			[STICKER, "capcut-cache"],
			[MUSIC, "capcut-cache"],
		]);
		expect(plan.files.map((f) => f.sha256)).toEqual([
			clip?.source?.sha256 as string,
		]);
		// both are drawn, and the classifier says so
		expect(asset(STICKER)?.kind).toBe("image");
		expect(asset(MUSIC)?.kind).toBe("audio");
		const cls = (id: string) =>
			summary.resources?.records.find((r) => r.id === id && r.role === "item")
				?.class;
		expect([cls(MUSIC), cls(STICKER)]).toEqual(["local-cache", "local-cache"]);
		// one rule: every media record the classifier calls local-cache is a marked asset, and no other asset is
		const marked = doc.assets
			.filter((a) => a.provenance?.provider === CAPCUT_CACHE_PROVIDER)
			.map((a) => a.id)
			.sort();
		const cached = [
			...new Set(
				(summary.resources?.records ?? [])
					.filter((r) => r.role === "item" && r.class === "local-cache")
					.map((r) => r.id)
					.filter((id) => asset(id)?.source !== undefined),
			),
		].sort();
		expect(marked).toEqual(cached);
		// the mark is not written into the draft's fishcut.json (import makes it again from the draft path); a write
		// to another folder may still keep the document id there
		const plain = join(temp, "p-plain");
		importDraft(draftWith(music, sticker), plain);
		const written = writeDraft(plain, join(temp, "written-cache"));
		const ns = join(written.draft, "fishcut.json");
		const kept = existsSync(ns) ? JSON.parse(readFileSync(ns, "utf8")) : {};
		expect(kept.assets).toBeUndefined();
	});
});

/** Put a copy of the cache music and sticker at these two paths (folders made). */
function placeAt(musicAt: string, stickerAt: string): void {
	mkdirSync(join(musicAt, ".."), { recursive: true });
	mkdirSync(join(stickerAt, ".."), { recursive: true });
	writeFileSync(musicAt, readFileSync(music));
	writeFileSync(stickerAt, readFileSync(sticker));
}

/** Import a draft whose music and sticker are at these paths (as a render does, so the classifier runs too). */
function imported(name: string, musicAt: string, stickerAt: string) {
	const out = join(temp, name);
	const summary = importDraft(draftWith(musicAt, stickerAt), out, true);
	const doc = JSON.parse(
		readFileSync(join(out, "document.json"), "utf8"),
	) as VideoDocument;
	const asset = (id: string) => doc.assets.find((a) => a.id === id);
	const cls = (id: string) =>
		summary.resources?.records.find((r) => r.id === id && r.role === "item")
			?.class;
	const linked = (id: string) =>
		lstatSync(join(out, asset(id)?.source?.path ?? "")).isSymbolicLink();
	return { doc, asset, cls, linked, plan: planBundle(doc) };
}

describe("only a path under a cache root is CapCut's (#1484)", () => {
	for (const [label, folder] of [
		[
			"(a) a file at a path holding /User Data/ outside every cache root",
			"downloads/User Data/Cache",
		],
		[
			"(b) a file inside another app's .app/Contents/",
			"Other.app/Contents/Resources",
		],
	] as const) {
		test(`${label}: the person's media, copied, unmarked, in the bundle`, () => {
			const musicAt = join(temp, folder, "song.wav");
			const stickerAt = join(temp, folder, "sticker.png");
			placeAt(musicAt, stickerAt);
			const r = imported(`p-${label.slice(1, 2)}`, musicAt, stickerAt);
			for (const id of [MUSIC, STICKER]) {
				expect(r.asset(id)?.source?.root).toBe("project");
				expect(r.asset(id)?.provenance).toBeUndefined();
				expect(r.linked(id)).toBe(false);
				expect(r.cls(id)).toBe("user-media");
			}
			expect(r.plan.left_out).toEqual([]);
			expect(r.plan.files.map((f) => f.sha256)).toContain(
				r.asset(MUSIC)?.source?.sha256 as string,
			);
			expect(r.plan.files.map((f) => f.sha256)).toContain(
				r.asset(STICKER)?.source?.sha256 as string,
			);
		});
	}

	test("(c) a link inside a cache root that points outside it: marked, copied (not linked), left out of the bundle", () => {
		const outside = join(temp, "outside");
		placeAt(join(outside, "song.wav"), join(outside, "sticker.png"));
		const musicAt = join(cache, "Cache/music/pointing-out.wav");
		const stickerAt = join(cache, "Cache/artistEffect/1/pointing-out.png");
		symlinkSync(join(outside, "song.wav"), musicAt);
		symlinkSync(join(outside, "sticker.png"), stickerAt);
		const r = imported("p-c", musicAt, stickerAt);
		for (const id of [MUSIC, STICKER]) {
			expect(r.asset(id)?.provenance?.provider).toBe(CAPCUT_CACHE_PROVIDER);
			expect(r.linked(id)).toBe(false);
			expect(r.cls(id)).toBe("local-cache");
		}
		expect(r.plan.left_out.map((l) => l.reason)).toEqual([
			"capcut-cache",
			"capcut-cache",
		]);
	});

	test("(d) a real file under a cache root: marked, linked, left out of the bundle", () => {
		const r = imported("p-d", music, sticker);
		for (const id of [MUSIC, STICKER]) {
			expect(r.asset(id)?.provenance?.provider).toBe(CAPCUT_CACHE_PROVIDER);
			expect(r.linked(id)).toBe(true);
			expect(r.cls(id)).toBe("local-cache");
		}
		expect(r.plan.left_out.map((l) => l.reason)).toEqual([
			"capcut-cache",
			"capcut-cache",
		]);
	});

	test("asset.replace drops an unused marked asset from the document (as CapCut's library audio is not in its media bin); undo brings it back", () => {
		const r = imported("p-undo", music, sticker);
		const kinds = createDefaultKinds();
		const history = new History(
			new CommandRunner(kinds, createDefaultCommands()),
			r.doc,
		);
		const seg = r.doc.tracks
			.flatMap((t) => t.segments)
			.find((x) => x.asset_id === MUSIC);
		const { provenance: _p, ...mine } = r.asset(MUSIC) as unknown as {
			[k: string]: Json;
		};
		history.apply(
			{
				type: "asset.replace",
				params: {
					segment_id: seg?.id as string,
					asset: { ...mine, id: "my-music" } as Json,
				},
			},
			{ actor: "human", label: "Replace music" },
		);
		expect(history.doc.assets.some((a) => a.id === MUSIC)).toBe(false);
		history.undo();
		const back = history.doc.assets.find((a) => a.id === MUSIC);
		expect(back?.provenance?.provider).toBe(CAPCUT_CACHE_PROVIDER);
		expect(
			history.doc.tracks
				.flatMap((t) => t.segments)
				.find((x) => x.id === seg?.id)?.asset_id,
		).toBe(MUSIC);
	});
});

describe("the default cache roots (#1484)", () => {
	test("(e) a path the sandboxed app writes through its container is under a default root: marked, linked, left out, local-cache", async () => {
		// a temporary HOME with CapCut's folder and the container's Movies link to ~/Movies, as the app has it; no
		// FISHCUT_CAPCUT_CACHE_ROOTS, so the CLI uses defaultCacheRoots()
		const home = join(temp, "e-home");
		const data = join(home, "Movies/CapCut/User Data");
		placeAt(
			join(data, "Cache/music/song.wav"),
			join(data, "Cache/artistEffect/1/sticker.png"),
		);
		const container = join(
			home,
			"Library/Containers/com.lemon.lvoverseas/Data",
		);
		mkdirSync(container, { recursive: true });
		symlinkSync("../../../../Movies", join(container, "Movies"));
		const alias = join(container, "Movies/CapCut/User Data");
		const draft = draftWith(
			join(alias, "Cache/music/song.wav"),
			join(alias, "Cache/artistEffect/1/sticker.png"),
		);
		const out = join(temp, "p-e");
		// the pinned ffmpeg stays where this run's HOME keeps it
		const env = {
			HOME: home,
			FISHCUT_CAPCUT_CACHE_ROOTS: "",
			FISHCUT_FFMPEG_CACHE: ffmpegCache(),
		};
		const made = await cli(
			join(temp, "e-data"),
			["capcut", "import", draft, "--out", out, "--json"],
			{ env },
		);
		if (made.code !== 0) console.error(made.stdout, made.stderr);
		expect(made.code).toBe(0);
		const doc = JSON.parse(
			readFileSync(join(out, "document.json"), "utf8"),
		) as VideoDocument;
		for (const id of [MUSIC, STICKER]) {
			const a = doc.assets.find((x) => x.id === id);
			expect(a?.provenance?.provider).toBe(CAPCUT_CACHE_PROVIDER);
			expect(lstatSync(join(out, a?.source?.path ?? "")).isSymbolicLink()).toBe(
				true,
			);
		}
		expect(planBundle(doc).left_out.map((l) => l.reason)).toEqual([
			"capcut-cache",
			"capcut-cache",
		]);
		const classes = await cli(
			join(temp, "e-data"),
			["capcut", "resources", draft, "--json"],
			{ env },
		);
		const records = (
			classes.json as { records: { id: string; role: string; class: string }[] }
		).records;
		for (const id of [MUSIC, STICKER])
			expect(records.find((r) => r.id === id && r.role === "item")?.class).toBe(
				"local-cache",
			);
	});
});
