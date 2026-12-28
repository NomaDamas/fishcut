// A `capcut import` project whose music and still sticker are CapCut cache files (#1484), through real daemons, each
// with its own temporary data folder: the daemon reads the linked cache file in place (the media route answers its
// bytes), the bundle export leaves both files out with reason `capcut-cache` and carries only the person's own clip,
// and an import in another data folder reports them by sha256 with the rule's hint. The cache is a temporary folder
// (FISHCUT_CAPCUT_CACHE_ROOTS), never the real one; all values plainly fake.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { syntheticDrafts } from "@fishcut/core/capcut/synthetic-drafts";
import { FFMPEG } from "@fishcut/core/ffmpeg";
import { importDraft } from "../src/capcut-draft.ts";
import { makeRealMedia } from "./capcut-media-fixtures.ts";
import {
	cleanup,
	cli,
	type RunningDaemon,
	startDaemon,
	tempDir,
} from "./helpers.ts";

const sha256 = (bytes: Uint8Array) =>
	new Bun.CryptoHasher("sha256").update(bytes).digest("hex");

const MUSIC = "5EED0020-0000-4000-8000-000000000005";
const STICKER = "5EED0020-0000-4000-8000-000000000004";
const CLIP = "5EED0020-0000-4000-8000-000000000001";

let root: string;
let a: RunningDaemon;
let b: RunningDaemon;
let saved: string | undefined;
let music: string;
let sticker: string;

beforeAll(async () => {
	root = realpathSync(tempDir("fc-cache-bundle."));
	saved = process.env.FISHCUT_CAPCUT_CACHE_ROOTS;
	const cache = join(root, "home/Movies/CapCut/User Data");
	process.env.FISHCUT_CAPCUT_CACHE_ROOTS = cache;
	music = join(cache, "Cache/music/song.wav");
	sticker = join(cache, "Cache/artistEffect/1/sticker.png");
	mkdirSync(join(cache, "Cache/music"), { recursive: true });
	mkdirSync(join(cache, "Cache/artistEffect/1"), { recursive: true });
	const real = makeRealMedia(join(root, "media-src"));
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
	const src = join(root, "src");
	for (const [rel, text] of Object.entries(syntheticDrafts())) {
		const file = join(src, rel);
		mkdirSync(join(file, ".."), { recursive: true });
		writeFileSync(
			file,
			text
				.replaceAll("/synthetic-media/fake-clip-1.mp4", real.mp4)
				.replaceAll("/synthetic-media/fake-clip-2.mp4", real.mp4)
				.replaceAll("/synthetic-media/fake-music.mp3", music)
				.replaceAll("/fake-home/CapCut/Cache/fake-sticker", sticker),
			"utf8",
		);
	}
	importDraft(join(src, "synthetic-basic"), join(root, "a/imported"));
	[a, b] = await Promise.all([
		startDaemon(join(root, "a")),
		startDaemon(join(root, "b")),
	]);
});

afterAll(async () => {
	await Promise.all([a?.stop(), b?.stop()]);
	if (saved === undefined) delete process.env.FISHCUT_CAPCUT_CACHE_ROOTS;
	else process.env.FISHCUT_CAPCUT_CACHE_ROOTS = saved;
	cleanup(root);
});

describe("CapCut cache files in a project bundle (#1484)", () => {
	test("read in place by the daemon, left out of the bundle, reported by sha256 on import", async () => {
		const project = join(root, "a/imported");
		const opened = await cli(a.dataDir, ["open", project, "--json"]);
		if (opened.code !== 0) console.error(opened.stdout, opened.stderr);
		expect(opened.code).toBe(0);
		const id = opened.json.project.id as string;

		// the daemon serves the cache file through the project's link
		const got = await fetch(`${a.url}/api/projects/${id}/media/${STICKER}`, {
			headers: { authorization: `Bearer ${a.token}` },
		});
		expect(got.status).toBe(200);
		expect(sha256(new Uint8Array(await got.arrayBuffer()))).toBe(
			sha256(readFileSync(sticker)),
		);

		const out = await cli(a.dataDir, [
			"--project",
			project,
			"bundle",
			"export",
			"--json",
		]);
		if (out.code !== 0) console.error(out.stdout, out.stderr);
		expect(out.code).toBe(0);
		const bundle = out.json.bundle;
		const left = (
			bundle.left_out as { asset_id: string; reason: string }[]
		).map((l) => [l.asset_id, l.reason]);
		expect(left).toContainEqual([MUSIC, "capcut-cache"]);
		expect(left).toContainEqual([STICKER, "capcut-cache"]);
		expect(left.some(([asset]) => asset === CLIP)).toBe(false);
		// CapCut's bytes are not in the bundle file; the clip's are
		const tar = readFileSync(bundle.path).toString("latin1");
		for (const file of [music, sticker])
			expect(tar).not.toContain(`files/${sha256(readFileSync(file))}`);
		const doc = JSON.parse(
			readFileSync(join(project, "document.json"), "utf8"),
		);
		const clip = doc.assets.find((x: { id: string }) => x.id === CLIP);
		expect(tar).toContain(`files/${clip.source.sha256}`);

		const into = join(root, "b/imported");
		const imported = await cli(b.dataDir, [
			"bundle",
			"import",
			bundle.path,
			"--into",
			into,
			"--json",
		]);
		if (imported.code !== 0) console.error(imported.stdout, imported.stderr);
		expect(imported.code).toBe(0);
		const missing = imported.json.bundle.missing as {
			asset_id: string;
			reason: string;
			sha256: string;
			relink: string;
		}[];
		for (const [asset, file] of [
			[MUSIC, music],
			[STICKER, sticker],
		] as const) {
			const m = missing.find((x) => x.asset_id === asset);
			expect(m?.reason).toBe("capcut-cache");
			expect(m?.sha256).toBe(sha256(readFileSync(file)));
			expect(m?.relink).toContain("CapCut's cache");
		}
	});
});
