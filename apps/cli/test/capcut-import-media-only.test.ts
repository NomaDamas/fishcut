// A draft is untrusted input (#1321): import copies a file only when it is media. Plainly fake secrets, crafted paths.
import { afterAll, describe, expect, test } from "bun:test";
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	symlinkSync,
	truncateSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { entriesOf, segmentOfEntry } from "@fishcut/core/capcut/entries";
import { syntheticDrafts } from "@fishcut/core/capcut/synthetic-drafts";
import { FFMPEG } from "@fishcut/core/ffmpeg";
import { PNG } from "pngjs";

import { run } from "../src/cli.ts";
import { makeRealMedia } from "./capcut-media-fixtures.ts";

const temp = mkdtempSync(join(tmpdir(), "capcut-media-only-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));

const SECRET = "private fixture contents";
const outside = join(temp, "outside");
mkdirSync(outside);
writeFileSync(join(outside, "id_fake.pem"), `${SECRET}\n`);
writeFileSync(join(outside, "notes.txt"), `${SECRET}\n`);
writeFileSync(
	join(outside, "disguised.mp4"),
	`${SECRET} this is text, not a video\n`,
);
writeFileSync(
	join(outside, "disguised.png"),
	`${SECRET} this is text, not a picture\n`,
);

makeRealMedia(outside);

let n = 0;
/** A synthetic draft whose three media paths are `clip1`, `clip2`, `music` (as the draft names them). */
function draftWith(
	paths: { clip1: string; clip2: string; music: string },
	setup: (dir: string) => void = () => {},
): string {
	const root = join(temp, `d${n++}`);
	for (const [rel, text] of Object.entries(syntheticDrafts())) {
		const file = join(root, rel);
		mkdirSync(join(file, ".."), { recursive: true });
		writeFileSync(
			file,
			text
				.replaceAll("/synthetic-media/fake-clip-1.mp4", paths.clip1)
				.replaceAll("/synthetic-media/fake-clip-2.mp4", paths.clip2)
				.replaceAll("/synthetic-media/fake-music.mp3", paths.music),
			"utf8",
		);
	}
	const dir = join(root, "synthetic-basic");
	setup(dir);
	return dir;
}

async function cli(args: string[]) {
	const out: string[] = [];
	const err: string[] = [];
	const code = await run(args, {
		out: (t) => out.push(t),
		err: (t) => err.push(t),
		stdin: async () => "",
		cwd: temp,
	});
	return { code, out: out.join("\n"), err: err.join("\n") };
}

function importIt(draft: string) {
	const project = join(temp, `p${n++}`);
	return cli(["capcut", "import", draft, "--out", project, "--json"]).then(
		(r) => ({
			...r,
			project,
			json: JSON.parse(r.out) as {
				mediaPresent: number;
				mediaRejected: number;
				byKind: Record<string, number>;
				skipped: { id: string; reason: string }[];
				notDrawn: { id: string; what: string }[];
			},
		}),
	);
}

/** No file of the project holds the secret. */
function expectNoSecret(project: string): void {
	for (const e of readdirSync(project, {
		recursive: true,
		withFileTypes: true,
	}))
		if (e.isFile())
			expect(readFileSync(join(e.parentPath, e.name)).includes(SECRET)).toBe(
				false,
			);
}

const good = {
	clip1: join(outside, "real.mp4"),
	clip2: join(outside, "real.mp4"),
	music: join(outside, "real.wav"),
};

describe("import copies media only", () => {
	// cb0d9e9ea: ordinary text notes in an otherwise valid handoff never become media.
	// Generate which typed slots use real media and count each accepted and declined entry.
	test("generated mixtures of media and production notes import just the actual media entries", async () => {
		const notes = join(outside, "production-notes.txt");
		writeFileSync(notes, "shot list");
		for (let mask = 0; mask < 8; mask++) {
			const selected = Object.fromEntries(
				Object.entries(good).map(([key, path], i) => [
					key,
					(mask & (1 << i)) !== 0 ? path : notes,
				]),
			) as typeof good;
			const imported = await importIt(draftWith(selected));
			expect(imported.code).toBe(0);
			const count = Object.values(selected).filter((p) => p === notes).length;
			expect(imported.json.mediaRejected).toBe(count);
			expect(imported.json.mediaPresent).toBe(3 - count);
		}
	});
	test("real media is still imported (video, audio) and nothing is rejected", async () => {
		const r = await importIt(draftWith(good));
		expect(r.code).toBe(0);
		expect(r.json).toMatchObject({ mediaPresent: 3, mediaRejected: 0 });
		expect(r.json.byKind.video).toBe(2);
		expect(r.json.byKind.audio).toBe(1);
		expect(readdirSync(join(r.project, "media"))).toHaveLength(2);
	});

	test("a video over 2 GB is copied and hashed by streaming (#1328)", async () => {
		const big = join(outside, "big-sparse.mp4");
		copyFileSync(good.clip1, big);
		truncateSync(big, 3 * 1024 ** 3); // sparse: holes after the movie
		const r = await importIt(draftWith({ ...good, clip1: big }));
		expect(r.code).toBe(0);
		expect(r.json).toMatchObject({ mediaPresent: 3, mediaRejected: 0 });
		const sizes = readdirSync(join(r.project, "media")).map(
			(f) => statSync(join(r.project, "media", f)).size,
		);
		expect(sizes).toContain(3 * 1024 ** 3);
	}, 120_000);

	test("an alpha .mov (ProRes 4444) is imported with has_alpha, and a plain video without it (#1328)", async () => {
		const mov = join(outside, "alpha-clip.mov");
		const r0 = Bun.spawnSync([
			FFMPEG,
			"-v",
			"error",
			"-f",
			"lavfi",
			"-i",
			"color=c=red:s=64x64:d=0.5:r=10,format=rgba,geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='if(lt(X,32),0,255)'",
			"-c:v",
			"prores_ks",
			"-profile:v",
			"4444",
			"-pix_fmt",
			"yuva444p10le",
			"-y",
			mov,
		]);
		expect(r0.exitCode).toBe(0);
		const r = await importIt(draftWith({ ...good, clip1: mov }));
		expect(r.code).toBe(0);
		expect(r.json).toMatchObject({ mediaPresent: 3, mediaRejected: 0 });
		const doc = JSON.parse(
			readFileSync(join(r.project, "document.json"), "utf8"),
		) as {
			assets: {
				kind: string;
				source?: { path: string };
				props: { has_alpha?: boolean };
			}[];
		};
		const videos = doc.assets.filter((a) => a.kind === "video");
		expect(
			videos.find((a) => a.source?.path.endsWith("alpha-clip.mov"))?.props
				.has_alpha,
		).toBe(true);
		expect(
			videos.find((a) => a.source?.path.endsWith("real.mp4"))?.props.has_alpha,
		).toBeFalsy();
	});

	test("a fake key file and a text file are not copied: extension is not media", async () => {
		const r = await importIt(
			draftWith({
				...good,
				clip1: join(outside, "id_fake.pem"),
				music: join(outside, "notes.txt"),
			}),
		);
		expect(r.json.mediaRejected).toBe(2);
		expect(r.json.skipped.map((s) => s.reason).join(" ")).toContain(
			"not-supported: media rejected extension .pem is not a media type",
		);
		expectNoSecret(r.project);
	});

	test("a text file named .mp4 or .png is rejected by its content, and the copy is deleted", async () => {
		const r = await importIt(
			draftWith({
				...good,
				clip1: join(outside, "disguised.mp4"),
				clip2: join(outside, "disguised.png"),
			}),
		);
		expect(r.json.mediaRejected).toBe(2);
		const reasons = r.json.skipped.map((s) => s.reason).join(" ");
		expect(reasons).toContain("media rejected ffprobe cannot read it as media");
		expectNoSecret(r.project);
		expect(
			readdirSync(join(r.project, "media")).filter((f) => f.startsWith(".")),
		).toEqual([]);
	});

	test("a .. escape from the draft folder is rejected", async () => {
		const ph =
			"##_draftpath_placeholder_00000000-0000-4000-8000-000000000000_##";
		const r = await importIt(
			draftWith({
				...good,
				clip1: `${ph}/../../outside/real.mp4`,
				clip2: "../../outside/real.mp4",
			}),
		);
		expect(r.json.mediaRejected).toBe(2);
		expect(r.json.skipped.map((s) => s.reason).join(" ")).toContain(
			"leaves the draft folder (..)",
		);
	});

	test("a symbolic link inside the draft folder stops the import before anything is copied", async () => {
		const ph =
			"##_draftpath_placeholder_00000000-0000-4000-8000-000000000000_##";
		const project = join(temp, `p${n++}`);
		const draft = draftWith({ ...good, clip1: `${ph}/link.mp4` }, (dir) =>
			symlinkSync(join(outside, "real.mp4"), join(dir, "link.mp4")),
		);
		const r = await cli(["capcut", "import", draft, "--out", project]);
		expect(r.code).not.toBe(0);
		expect(r.err + r.out).toContain("symbolic link in draft folder");
		expect(existsSync(join(project, "media"))).toBe(false);
	});

	test("locateMedia also refuses a link that appears after the folder was read (defence in depth)", async () => {
		const { locateMedia } = await import("@fishcut/core/capcut/media-check");
		const dir = draftWith(good);
		symlinkSync(join(outside, "real.mp4"), join(dir, "late-link.mp4"));
		symlinkSync(outside, join(dir, "late-dir"));
		const ph =
			"##_draftpath_placeholder_00000000-0000-4000-8000-000000000000_##";
		expect(locateMedia(`${ph}/late-link.mp4`, dir)).toEqual({
			status: "rejected",
			why: "path leaves the draft folder (symbolic link)",
		});
		expect(locateMedia(`${ph}/late-dir/real.mp4`, dir)).toEqual({
			status: "rejected",
			why: "path leaves the draft folder (symbolic link)",
		});
		expect(locateMedia(`${ph}/no-such.mp4`, dir)).toEqual({
			status: "missing",
		});
	});

	test("an absolute path to a link whose target is not media is rejected by the target's extension", async () => {
		const link = join(outside, "looks-ok.mp4");
		symlinkSync(join(outside, "notes.txt"), link);
		const r = await importIt(draftWith({ ...good, clip1: link }));
		expect(r.json.mediaRejected).toBe(1);
		expectNoSecret(r.project);
	});

	test("a media file inside the draft folder is imported", async () => {
		const ph =
			"##_draftpath_placeholder_00000000-0000-4000-8000-000000000000_##";
		const r = await importIt(
			draftWith({ ...good, clip1: `${ph}/clip.mp4` }, (dir) =>
				writeFileSync(
					join(dir, "clip.mp4"),
					readFileSync(join(outside, "real.mp4")),
				),
			),
		);
		expect(r.json.mediaRejected).toBe(0);
		expect(r.json.byKind.video).toBe(2);
	});

	test("the text output lists what was skipped", async () => {
		const draft = draftWith({ ...good, clip1: join(outside, "id_fake.pem") });
		const r = await cli([
			"capcut",
			"import",
			draft,
			"--out",
			join(temp, `p${n++}`),
		]);
		expect(r.out).toContain("media_rejected=1");
		expect(r.out).toMatch(
			/not drawn \S+: not-supported: media rejected extension \.pem/,
		);
	});

	test("capcut resources reports the same reason", async () => {
		const draft = draftWith({
			...good,
			clip1: join(outside, "disguised.mp4"),
			clip2: join(outside, "id_fake.pem"),
		});
		const r = await cli(["capcut", "resources", draft]);
		expect(r.out).toContain("media rejected ffprobe cannot read it as media");
		expect(r.out).toContain(
			"media rejected extension .pem is not a media type",
		);
		expect(r.out).toMatch(/not-supported .*media rejected/);
	});
});

describe("writes do not follow the draft's paths", () => {
	test("write refuses a draft whose file list holds a path that leaves the folder", async () => {
		const { readDraftFolder, writeDraftFolder, DraftWriteRefused } =
			await import("@fishcut/core/capcut/draft-folder");
		const draft = readDraftFolder(draftWith(good));
		const evil = {
			...draft,
			files: [
				...draft.files,
				{
					kind: "raw" as const,
					path: "../escape.txt",
					source: join(outside, "notes.txt"),
					bytes: 1,
				},
			],
		};
		expect(() =>
			writeDraftFolder(evil, join(temp, "fishcut-test-evil")),
		).toThrow(DraftWriteRefused);
		expect(existsSync(join(temp, "escape.txt"))).toBe(false);
		expect(existsSync(join(temp, "fishcut-test-evil"))).toBe(false);
	});

	test("a symbolic link inside a draft folder is refused when the folder is read", async () => {
		const { readDraftFolder } = await import(
			"@fishcut/core/capcut/draft-folder"
		);
		const dir = draftWith(good, (d) =>
			symlinkSync(join(outside, "notes.txt"), join(d, "sneaky.json")),
		);
		expect(() => readDraftFolder(dir)).toThrow(/symbolic link/);
	});
});

describe("a cache picture named .image is sniffed, not refused by its name (#1309)", () => {
	const png = Buffer.from(
		"iVBORw0KGgoAAAANSUhEUgAAAAQAAAADCAYAAAC09K7GAAAAFklEQVR4nGP8z8Dwn4EIwESMolGFgwMAAKZfAgkLPaM3AAAAAElFTkSuQmCC",
		"base64",
	);
	writeFileSync(join(outside, "cache-pic.image"), png);
	writeFileSync(join(outside, "cache-text.image"), `${SECRET} not a picture\n`);
	/** The first video entry becomes a photo entry that points at `file`. */
	const asPhoto =
		(file: string, type = "photo") =>
		(dir: string) => {
			for (const rel of [
				"draft_info.json",
				"Timelines/5EED0002-0000-4000-8000-000000000001/draft_info.json",
			]) {
				const p = join(dir, rel);
				if (!existsSync(p)) continue;
				const j = JSON.parse(readFileSync(p, "utf8"));
				const v = entriesOf(j, "videos")[0] as Record<string, unknown>;
				v.type = type;
				v.path = file;
				v.width = 4;
				v.height = 3;
				writeFileSync(p, JSON.stringify(j), "utf8");
			}
		};

	// #1309 (68e7b098f): valid generated PNGs keep their bytes and regain their native extension after import.
	test("generated cache images import as byte-identical PNG pictures independent of their dimensions", async () => {
		for (let side = 2; side <= 8; side *= 2) {
			const name = `pixels-${side}`;
			const file = join(outside, `${name}.image`);
			const png = new PNG({ width: side, height: side + 1 });
			for (let i = 0; i < png.data.length; i++) png.data[i] = (i * 37) % 256;
			const bytes = PNG.sync.write(png);
			writeFileSync(file, bytes);
			const r = await importIt(draftWith(good, asPhoto(file)));
			expect(r.code).toBe(0);
			expect(r.json.mediaRejected).toBe(0);
			const files = readdirSync(join(r.project, "media")).filter((f) =>
				f.endsWith(`-${name}.png`),
			);
			expect(files).toHaveLength(1);
			expect(
				readFileSync(join(r.project, "media", files[0] as string)).equals(
					bytes,
				),
			).toBe(true);
		}
	});

	test("a PNG inside a .image file is imported as a picture and the copy takes the .png extension", async () => {
		const r = await importIt(
			draftWith(good, asPhoto(join(outside, "cache-pic.image"))),
		);
		expect(r.code).toBe(0);
		expect(r.json.mediaRejected).toBe(0);
		const files = readdirSync(join(r.project, "media"));
		expect(files.some((f) => f.endsWith("-cache-pic.png"))).toBe(true);
		expect(files.some((f) => f.endsWith(".image"))).toBe(false);
	});

	test("a .image file that holds no picture is still refused, and nothing of it is copied", async () => {
		const r = await importIt(
			draftWith(good, asPhoto(join(outside, "cache-text.image"))),
		);
		expect(r.json.skipped.map((x) => x.reason).join("\n")).toContain(
			"content is not a picture",
		);
		expectNoSecret(r.project);
	});

	test("a .image file named as a video is refused", async () => {
		const r = await importIt(
			draftWith(good, asPhoto(join(outside, "cache-pic.image"), "video")),
		);
		expect(r.json.skipped.map((x) => x.reason).join("\n")).toContain(
			"a .image file is a picture only",
		);
	});
});

describe("import says what it does not draw (#1309)", () => {
	// #1309, 68e7b098f. Human and JSON output identify each omitted item, including the independently missing media.
	test("plain output and JSON give the same diagnostics for every subset of missing media", async () => {
		for (let mask = 0; mask < 8; mask++) {
			const keys = ["clip1", "clip2", "music"] as const;
			const paths = { ...good };
			for (const [i, k] of keys.entries())
				if (mask & (1 << i))
					paths[k] = join(
						outside,
						`absent-${k}.${k === "music" ? "wav" : "mp4"}`,
					);
			const draft = draftWith(paths);
			const result = await importIt(draft);
			expect(result.code, result.err).toBe(0);
			const reasons = result.json.notDrawn;
			expect(reasons.some((n) => n.what.includes("stickers"))).toBe(true);
			const absent = keys.filter((_, i) => mask & (1 << i));
			const native = JSON.parse(
				readFileSync(join(draft, "draft_info.json"), "utf8"),
			);
			const omitted = [
				...entriesOf(native, "videos"),
				...entriesOf(native, "audios"),
			]
				.filter((entry) => absent.some((k) => paths[k] === entry.path))
				.map((entry) => {
					const id = segmentOfEntry(native, entry.id)?.id;
					if (typeof id !== "string")
						throw new Error("missing fixture segment ID");
					return id;
				})
				.sort();
			expect(omitted).toHaveLength(absent.length);
			expect(
				reasons
					.filter((n) => n.what === "media missing or unusable")
					.map((n) => n.id)
					.sort(),
				JSON.stringify(reasons),
			).toEqual(omitted);
			if (mask === 0)
				expect(reasons.some((n) => n.what.includes("animation motion"))).toBe(
					true,
				);
			const answer = await cli([
				"capcut",
				"import",
				draft,
				"--out",
				join(temp, `p${n++}`),
			]);
			expect(answer.code, answer.err).toBe(0);
			const lines = answer.out
				.split("\n")
				.map((line) => line.trim())
				.filter((line) => line.startsWith("not drawn "));
			expect(lines.sort()).toEqual(
				reasons.map((n) => `not drawn ${n.id}: ${n.what}`).sort(),
			);
		}
	});
});
