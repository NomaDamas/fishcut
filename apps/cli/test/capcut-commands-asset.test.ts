// `capcut asset add`, `music add`, `sfx add` and `beats set` on a synthetic draft with small files made by the pinned ffmpeg
// (all values plainly fake). Each written draft is shown again (the 조각 must come back as a drawable kind, not as
// `capcut`) and round-tripped (AC-1 style: changed=0, lost_fields=0). Tests that prove a feature-table row carry
// `[feature: <id>]` (AC-4 reads the names).
import "./capcut-edit-env.ts";
import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	statSync,
	symlinkSync,
	truncateSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addedEntries } from "@fishcut/core/capcut/draft-sample";
import { syntheticDrafts } from "@fishcut/core/capcut/synthetic-drafts";
import { FFMPEG, ffmpegMissing } from "@fishcut/core/ffmpeg";
import { roundTripAll } from "../src/capcut-roundtrip.ts";
import { run } from "../src/cli.ts";

const have = ffmpegMissing() === undefined;
const maybe = have ? test : test.skip;
const temp = mkdtempSync(join(tmpdir(), "capcut-asset-cli-test-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));
// the test folder stands for ~/Movies: CapCut reads a file here in place (readable-media.ts)
process.env.FISHCUT_CAPCUT_READABLE_ROOTS = temp;
const inDraft = (out: string, stored: unknown): string =>
	join(out, String(stored).replace(/^##_draftpath_placeholder_[^#]+_##\//, ""));

const mediaDir = join(temp, "media-src");
mkdirSync(mediaDir);
for (const f of ["fake-clip-1.mp4", "fake-clip-2.mp4", "fake-music.mp3"])
	writeFileSync(join(mediaDir, f), `fake bytes of ${f}`);
const src = join(temp, "src");
for (const [rel, text] of Object.entries(syntheticDrafts())) {
	const file = join(src, rel);
	mkdirSync(join(file, ".."), { recursive: true });
	writeFileSync(file, text.replaceAll("/synthetic-media", mediaDir), "utf8");
}
const basic = join(src, "synthetic-basic");

function ff(args: string[]) {
	const r = spawnSync(FFMPEG, ["-y", "-v", "error", ...args], {
		encoding: "utf8",
	});
	if (r.status !== 0) throw new Error(r.stderr);
}
const files = join(temp, "files");
mkdirSync(files);
const F = {
	video: join(files, "movie.mp4"),
	silent: join(files, "silent.mp4"),
	photo: join(files, "picture.png"),
	sound: join(files, "sound.wav"),
	voice: join(files, "voice.wav"),
	music: join(files, "tune.wav"),
	effect: join(files, "ding.wav"),
	notMedia: join(files, "note.txt"),
};
if (have) {
	ff([
		"-f",
		"lavfi",
		"-i",
		"color=c=green:s=320x180:r=30:d=3",
		"-f",
		"lavfi",
		"-i",
		"sine=frequency=440:duration=3",
		"-c:v",
		"libx264",
		"-pix_fmt",
		"yuv420p",
		"-c:a",
		"aac",
		"-shortest",
		F.video,
	]);
	ff([
		"-f",
		"lavfi",
		"-i",
		"color=c=red:s=160x90:r=30:d=1",
		"-c:v",
		"libx264",
		"-pix_fmt",
		"yuv420p",
		F.silent,
	]);
	ff(["-f", "lavfi", "-i", "color=c=blue:s=64x48", "-frames:v", "1", F.photo]);
	const stored = join(files, "stored.mp4");
	ff([
		"-f",
		"lavfi",
		"-i",
		"color=c=green:s=64x36:r=30:d=1",
		"-c:v",
		"libx264",
		"-pix_fmt",
		"yuv420p",
		stored,
	]);
	for (const [file, hz, sec] of [
		[F.sound, 330, 2],
		[F.voice, 220, 1.5],
		[F.music, 550, 4],
		[F.effect, 880, 0.5],
	] as const)
		ff(["-f", "lavfi", "-i", `sine=frequency=${hz}:duration=${sec}`, file]);
}
writeFileSync(F.notMedia, "not media");

async function cli(args: string[]) {
	const out: string[] = [];
	const err: string[] = [];
	const code = await run(["capcut", ...args], {
		out: (t) => out.push(t),
		err: (t) => err.push(t),
		stdin: async () => "",
		cwd: temp,
	});
	return { code, out: out.join("\n"), err: err.join("\n") };
}
let n = 0;
const fresh = (l: string) => join(temp, `${l}-${n++}`);
interface Shown {
	tracks: {
		id: string;
		type: string;
		segments: {
			id: string;
			kind: string;
			at_us: number;
			duration_us: number;
			name?: string;
		}[];
	}[];
}
async function show(draft: string): Promise<Shown> {
	return JSON.parse((await cli(["show", draft, "--json"])).out) as Shown;
}
const infoOf = (draft: string) =>
	addedEntries(readFileSync(join(draft, "draft_info.json"), "utf8"));
const segmentsOf = (s: Shown) => s.tracks.flatMap((t) => t.segments);

/** AC-1 style: the written draft goes through the reader and the core stage and comes back the same. */
function roundTrips(draft: string): void {
	const dir = fresh("rt");
	mkdirSync(dir);
	symlinkSync(draft, join(dir, "d"));
	const totals = roundTripAll(dir, "core");
	expect(totals).toMatchObject({
		drafts: 1,
		changed: 0,
		lostFields: 0,
		errors: 0,
	});
}

async function add(
	verb: string,
	flags: string[],
	label: string,
): Promise<{ out: string; json: { verified: boolean; mode: string } }> {
	const out = fresh(label);
	const r = await cli([
		...verb.split(" "),
		basic,
		...flags,
		"--out",
		out,
		"--json",
	]);
	expect(r.err).toBe("");
	expect(r.code).toBe(0);
	return { out, json: JSON.parse(r.out) };
}

describe("asset add", () => {
	maybe(
		"--video puts a video 조각 on a new video track; the draft keeps the file's own path [feature: media-video]",
		async () => {
			const { out, json } = await add(
				"asset add",
				["--video", F.video, "--at", "1s"],
				"video",
			);
			expect(json).toMatchObject({ verified: true, mode: "new" });
			const seg = segmentsOf(await show(out)).find(
				(s) => s.name === "movie.mp4",
			);
			expect(seg).toMatchObject({ kind: "video", at_us: 1_000_000 });
			expect(seg?.duration_us).toBeGreaterThan(2_900_000);
			const e = infoOf(out);
			const video = e.videos.find((v) => v.name === "movie.mp4");
			expect(video).toMatchObject({
				type: "video",
				path: F.video,
				width: 320,
				height: 180,
				has_audio: true,
			});
			// no copy by default: nothing was added to the draft folder
			expect(existsSync(join(out, "Resources/fishcut-media"))).toBe(false);
			roundTrips(out);
			// the source draft is untouched
			expect((await show(basic)).tracks).toHaveLength(5);
		},
	);

	maybe(
		"--video of a clip stored sideways with a display matrix records the shown size, as CapCut does (#1882)",
		async () => {
			// 660e31321: the stored width and height survive a CapCut round trip for every equivalent rotation.
			for (let quarter = -3; quarter <= 3; quarter++) {
				const name = `rotated-${quarter}.mp4`;
				const file = join(files, name);
				ff([
					"-display_rotation",
					String(90 * quarter),
					"-i",
					join(files, "stored.mp4"),
					"-c",
					"copy",
					file,
				]);
				const width = quarter % 2 === 0 ? 64 : 36;
				const height = quarter % 2 === 0 ? 36 : 64;
				const { out, json } = await add(
					"asset add",
					["--video", file, "--at", "0s"],
					"turned",
				);
				expect(json).toMatchObject({ verified: true, mode: "new" });
				expect(infoOf(out).videos.find((v) => v.name === name)).toMatchObject({
					type: "video",
					width,
					height,
				});
				roundTrips(out);
			}
		},
	);

	maybe(
		"a file CapCut cannot read in place (outside ~/Movies) is copied into the draft without --copy [feature: media-video]",
		async () => {
			const prev = process.env.FISHCUT_CAPCUT_READABLE_ROOTS;
			process.env.FISHCUT_CAPCUT_READABLE_ROOTS = join(temp, "not-a-folder");
			try {
				const { out } = await add(
					"asset add",
					["--video", F.silent, "--at", "0s"],
					"sandbox-copy",
				);
				const video = infoOf(out).videos.find((v) => v.name === "silent.mp4");
				expect(String(video?.path)).toMatch(
					/^##_draftpath_placeholder_[0-9A-F-]{36}_##\/Resources\/fishcut-media\/silent-[0-9a-f]{8}\.mp4$/,
				);
				expect(existsSync(inDraft(out, video?.path))).toBe(true);
				roundTrips(out);
			} finally {
				process.env.FISHCUT_CAPCUT_READABLE_ROOTS = prev as string;
			}
		},
	);

	maybe(
		"--copy puts the file into the draft and the draft names that copy [feature: media-video]",
		async () => {
			const { out } = await add(
				"asset add",
				["--video", F.silent, "--at", "0s", "--copy"],
				"copy",
			);
			const video = infoOf(out).videos.find((v) => v.name === "silent.mp4");
			expect(String(video?.path)).toMatch(
				/^##_draftpath_placeholder_[0-9A-F-]{36}_##\/Resources\/fishcut-media\/silent-[0-9a-f]{8}\.mp4$/,
			);
			expect(existsSync(inDraft(out, video?.path))).toBe(true);
			expect(video?.has_audio).toBe(false);
			expect(
				segmentsOf(await show(out)).find((s) => s.name === "silent.mp4")?.kind,
			).toBe("video");
			roundTrips(out);
		},
	);

	maybe(
		"--photo makes a picture 조각 that plays 5s by default, or --duration [feature: media-photo]",
		async () => {
			const a = await add(
				"asset add",
				["--photo", F.photo, "--at", "0s"],
				"photo",
			);
			const seg = segmentsOf(await show(a.out)).find(
				(s) => s.name === "picture.png",
			);
			expect(seg).toMatchObject({ kind: "image", duration_us: 5_000_000 });
			const photo = infoOf(a.out).videos.find((v) => v.type === "photo");
			expect(photo).toMatchObject({
				path: F.photo,
				width: 64,
				height: 48,
				has_audio: false,
				duration: 10_800_000_000,
			});
			roundTrips(a.out);
			const b = await add(
				"asset add",
				["--photo", F.photo, "--at", "2s", "--duration", "1500ms"],
				"photo2",
			);
			expect(
				segmentsOf(await show(b.out)).find((s) => s.name === "picture.png")
					?.duration_us,
			).toBe(1_500_000);
		},
	);

	maybe(
		"--audio puts a sound on a new audio track at the end and the 조각 draws as audio [feature: audio-media]",
		async () => {
			const { out, json } = await add(
				"asset add",
				["--audio", F.sound, "--at", "500ms", "--range", "0s-1s"],
				"audio",
			);
			expect(json.verified).toBe(true);
			const shown = await show(out);
			const seg = segmentsOf(shown).find((s) => s.name === "sound.wav");
			expect(seg).toMatchObject({
				kind: "audio",
				at_us: 500_000,
				duration_us: 1_000_000,
			});
			const tracks = shown.tracks;
			expect(tracks[tracks.length - 1]?.type).toBe("audio");
			const e = infoOf(out);
			expect(e.audios.find((a) => a.name === "sound.wav")).toMatchObject({
				type: "extract_music",
				category_name: "local",
				path: F.sound,
			});
			// CapCut's five entries of an audio 조각, and no picture fields
			expect(e.audioSegments.at(-1)).toEqual({
				clip: null,
				refLists: [
					"speeds",
					"placeholder_infos",
					"beats",
					"sound_channel_mappings",
					"vocal_separations",
				],
			});
			roundTrips(out);
		},
	);

	maybe(
		"--track puts a second sound on the same audio track; an overlap is refused [feature: audio-media]",
		async () => {
			const first = await add(
				"asset add",
				["--audio", F.sound, "--at", "0s"],
				"t1",
			);
			const trackId = (await show(first.out)).tracks.find((t) =>
				t.segments.some((x) => x.name === "sound.wav"),
			)?.id as string;
			const second = fresh("t2");
			const ok = await cli([
				"asset",
				"add",
				first.out,
				"--audio",
				F.voice,
				"--at",
				"3s",
				"--track",
				trackId,
				"--out",
				second,
				"--json",
			]);
			expect(ok.err).toBe("");
			const shown = await show(second);
			expect(shown.tracks.find((t) => t.id === trackId)?.segments).toHaveLength(
				2,
			);
			roundTrips(second);
			const bad = await cli([
				"asset",
				"add",
				first.out,
				"--audio",
				F.voice,
				"--at",
				"1s",
				"--track",
				trackId,
				"--out",
				fresh("t3"),
			]);
			expect(bad.code).not.toBe(0);
			expect(bad.err).toContain("overlap");
		},
	);

	maybe(
		"--extract puts the sound of a video file on an audio track [feature: audio-extract]",
		async () => {
			const { out } = await add(
				"asset add",
				["--extract", F.video, "--at", "0s"],
				"extract",
			);
			const shown = await show(out);
			const seg = segmentsOf(shown).find(
				(s) => s.name === "movie.mp4" && s.kind === "audio",
			);
			expect(seg).toBeDefined();
			expect(seg?.duration_us).toBeGreaterThan(2_900_000);
			expect(
				infoOf(out).audios.find((a) => a.name === "movie.mp4"),
			).toMatchObject({ type: "extract_music", path: F.video });
			roundTrips(out);
			// a file with no sound is refused
			const bad = await cli([
				"asset",
				"add",
				basic,
				"--extract",
				F.silent,
				"--at",
				"0s",
				"--out",
				fresh("x"),
			]);
			expect(bad.code).not.toBe(0);
			expect(bad.err).toContain("no sound");
		},
	);

	maybe(
		"--record copies the recording into the draft's audio_record folder, as CapCut keeps it [feature: audio-record]",
		async () => {
			const { out } = await add(
				"asset add",
				["--record", F.voice, "--at", "0s"],
				"record",
			);
			const audio = infoOf(out).audios.find((a) => a.type === "record");
			expect(String(audio?.path)).toMatch(
				/^##_draftpath_placeholder_[0-9A-F-]+_##\/audio_record\/voice-[0-9a-f]{8}\.wav$/,
			);
			const rel = String(audio?.path).replace(
				/^##_draftpath_placeholder_[^#]+_##\//,
				"",
			);
			expect(existsSync(join(out, rel))).toBe(true);
			expect(
				segmentsOf(await show(out)).find((s) => s.name === "voice.wav")?.kind,
			).toBe("audio");
			roundTrips(out);
		},
	);

	maybe(
		"--speech adds an existing speech file under CapCut's textReading folder; nothing is synthesised [feature: audio-tts]",
		async () => {
			const { out } = await add(
				"asset add",
				["--speech", F.voice, "--at", "1s", "--name", "narration"],
				"speech",
			);
			const audio = infoOf(out).audios.find((a) => a.type === "text_to_audio");
			expect(audio?.name).toBe("narration");
			expect(String(audio?.path)).toContain("_##/textReading/voice-");
			const rel = String(audio?.path).replace(
				/^##_draftpath_placeholder_[^#]+_##\//,
				"",
			);
			expect(existsSync(join(out, rel))).toBe(true);
			expect(
				segmentsOf(await show(out)).find((s) => s.name === "narration")?.kind,
			).toBe("audio");
			roundTrips(out);
		},
	);

	maybe(
		"a file that is not media, a second source and a missing --at are refused",
		async () => {
			const t = (flags: string[]) =>
				cli(["asset", "add", basic, ...flags, "--out", fresh("bad")]);
			expect((await t(["--video", F.notMedia, "--at", "0s"])).err).toContain(
				"cannot read",
			);
			expect(
				(await t(["--video", F.video, "--photo", F.photo, "--at", "0s"])).err,
			).toContain("exactly one");
			expect((await t(["--video", F.video])).err).toContain("--at");
			expect(
				(await t(["--video", join(files, "gone.mp4"), "--at", "0s"])).err,
			).toContain("is not a file");
			expect(
				(await t(["--audio", F.sound, "--at", "0s", "--range", "0s-9s"])).err,
			).toContain("not inside the file");
		},
	);

	maybe(
		"--dry-run writes nothing and the draft length follows a 조각 that ends later",
		async () => {
			const out = fresh("dry");
			const r = await cli([
				"asset",
				"add",
				basic,
				"--audio",
				F.music,
				"--at",
				"20s",
				"--out",
				out,
				"--dry-run",
				"--json",
			]);
			expect(JSON.parse(r.out)).toMatchObject({
				dry_run: true,
				verified: false,
			});
			expect(existsSync(out)).toBe(false);
			const real = await add(
				"asset add",
				["--audio", F.music, "--at", "20s"],
				"late",
			);
			const info = JSON.parse(
				readFileSync(join(real.out, "draft_info.json"), "utf8"),
			) as {
				duration: number;
			};
			expect(info.duration).toBeGreaterThanOrEqual(24_000_000);
		},
	);
});

describe("music add and sfx add", () => {
	maybe(
		"music add writes CapCut's music entry type on an audio track [feature: music]",
		async () => {
			const { out } = await add(
				"music add",
				["--file", F.music, "--at", "0s", "--name", "tune"],
				"music",
			);
			expect(infoOf(out).audios.find((a) => a.name === "tune")).toMatchObject({
				type: "music",
				path: F.music,
			});
			const seg = segmentsOf(await show(out)).find((s) => s.name === "tune");
			expect(seg).toMatchObject({ kind: "audio", duration_us: 4_000_000 });
			roundTrips(out);
		},
	);

	maybe(
		"sfx add writes CapCut's sound entry type [feature: sound-effect]",
		async () => {
			const { out } = await add(
				"sfx add",
				["--file", F.effect, "--at", "1s"],
				"sfx",
			);
			expect(
				infoOf(out).audios.find((a) => a.name === "ding.wav"),
			).toMatchObject({
				type: "sound",
				path: F.effect,
			});
			expect(
				segmentsOf(await show(out)).find((s) => s.name === "ding.wav"),
			).toMatchObject({ kind: "audio", duration_us: 500_000 });
			roundTrips(out);
		},
	);

	maybe("they take --file only", async () => {
		const bad = await cli([
			"music",
			"add",
			basic,
			"--audio",
			F.music,
			"--at",
			"0s",
			"--out",
			fresh("m"),
		]);
		expect(bad.err).toContain("--file");
	});
});

describe("beats set", () => {
	maybe(
		"turns the automatic beat marks of an audio 조각 on and off; the draft still round-trips [feature: beats]",
		async () => {
			const made = await add(
				"music add",
				["--file", F.music, "--at", "0s", "--name", "tune"],
				"beat-src",
			);
			const id = segmentsOf(await show(made.out)).find((s) => s.name === "tune")
				?.id as string;
			expect(infoOf(made.out).beats).toEqual([false]);
			const on = fresh("beat-on");
			const r = await cli([
				"beats",
				"set",
				made.out,
				"--segment",
				id,
				"--ai",
				"on",
				"--out",
				on,
				"--json",
			]);
			expect(r.err).toBe("");
			expect(JSON.parse(r.out)).toMatchObject({
				changed: true,
				verified: true,
			});
			expect(infoOf(on).beats).toEqual([true]);
			roundTrips(on);
			const off = fresh("beat-off");
			await cli([
				"beats",
				"set",
				on,
				"--segment",
				id,
				"--ai",
				"off",
				"--out",
				off,
			]);
			expect(infoOf(off).beats).toEqual([false]);
			// already on: nothing to change
			const same = await cli([
				"beats",
				"set",
				on,
				"--segment",
				id,
				"--ai",
				"on",
				"--out",
				fresh("x"),
				"--json",
			]);
			expect(JSON.parse(same.out)).toMatchObject({ changed: false });
		},
	);

	maybe("a 조각 that is not audio is refused", async () => {
		const seg = segmentsOf(await show(basic)).find(
			(s) => s.kind === "video",
		) as { id: string };
		const bad = await cli([
			"beats",
			"set",
			basic,
			"--segment",
			seg.id,
			"--ai",
			"on",
			"--out",
			fresh("b"),
		]);
		expect(bad.code).not.toBe(0);
		expect(bad.err).toContain("not audio");
	});
});

describe("a file over 2 GiB", () => {
	// f5edede6d: exercise both sides of the streaming reader's chunk boundary and
	// a sparse WAV one byte above the 2 GiB whole-buffer ceiling.
	const block = 4 * 1024 * 1024;
	for (const bytes of [block - 1, block, block + 1, 2 ** 31 + 1]) {
		maybe(
			`--copy preserves all ${bytes} bytes of a generated sparse WAV [feature: audio-media]`,
			async () => {
				const big = join(files, "big.wav");
				// A real WAV header followed by sparse silence.
				const rate = 8000;
				const head = Buffer.alloc(44);
				head.write("RIFF", 0);
				head.writeUInt32LE(0xffffffff, 4);
				head.write("WAVEfmt ", 8);
				head.writeUInt32LE(16, 16);
				head.writeUInt16LE(1, 20);
				head.writeUInt16LE(1, 22);
				head.writeUInt32LE(rate, 24);
				head.writeUInt32LE(rate, 28);
				head.writeUInt16LE(1, 32);
				head.writeUInt16LE(8, 34);
				head.write("data", 36);
				head.writeUInt32LE(0xffffffff, 40);
				writeFileSync(big, head);
				truncateSync(big, bytes);
				const { out } = await add(
					"asset add",
					["--audio", big, "--at", "0s", "--range", "0s-2s", "--copy"],
					"big",
				);
				const audio = infoOf(out).audios.find((a) => a.name === "big.wav");
				expect(existsSync(inDraft(out, audio?.path))).toBe(true);
				expect(statSync(inDraft(out, audio?.path)).size).toBe(bytes);
			},
			120_000,
		);
	}
});
