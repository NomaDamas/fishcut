// `capcut insert` on a synthetic draft with small clips made by the pinned ffmpeg (all values plainly fake).
// Tests that prove the feature-table row carry `[feature: generated-clip]` (AC-4 reads the names).
import "./capcut-edit-env.ts";
import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addedEntries } from "@fishcut/core/capcut/draft-sample";
import { syntheticDrafts } from "@fishcut/core/capcut/synthetic-drafts";
import { FFMPEG, ffmpegMissing } from "@fishcut/core/ffmpeg";
import { probeClip } from "../src/capcut-edit/insert.ts";
import { run } from "../src/cli.ts";

const have = ffmpegMissing() === undefined;
const maybe = have ? test : test.skip;
const temp = mkdtempSync(join(tmpdir(), "capcut-insert-cli-test-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));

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
const clips = join(temp, "clips");
mkdirSync(clips);
if (have) {
	const gen = [
		"-f",
		"lavfi",
		"-i",
		"color=c=0xff0000@0.5:s=320x180:r=30:d=2,format=rgba",
	];
	ff([
		...gen,
		"-c:v",
		"prores_ks",
		"-profile:v",
		"4444",
		"-pix_fmt",
		"yuva444p10le",
		join(clips, "alpha.mov"),
	]);
	ff([
		...gen,
		"-c:v",
		"libvpx-vp9",
		"-pix_fmt",
		"yuva420p",
		join(clips, "alpha.webm"),
	]);
	ff([
		"-f",
		"lavfi",
		"-i",
		"color=c=blue:s=320x180:r=30:d=3",
		"-c:v",
		"libx264",
		"-pix_fmt",
		"yuv420p",
		join(clips, "plain.mp4"),
	]);
	// stored 320x180 with a display matrix of a quarter turn (ffmpeg's display_rotation, counterclockwise; #1882)
	ff([
		"-display_rotation",
		"90",
		"-i",
		join(clips, "plain.mp4"),
		"-c",
		"copy",
		join(clips, "turned.mp4"),
	]);
}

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

describe("insert", () => {
	maybe(
		"a plain mp4 goes onto a new track at the given time; the draft carries the clip [feature: generated-clip]",
		async () => {
			const out = fresh("plain");
			const r = await cli([
				"insert",
				basic,
				"--clip",
				join(clips, "plain.mp4"),
				"--at",
				"1s",
				"--out",
				out,
				"--json",
			]);
			expect(r.err).toBe("");
			const j = JSON.parse(r.out) as {
				verified: boolean;
				mode: string;
				files: string[];
			};
			expect(j).toMatchObject({ verified: true, mode: "new" });
			const shown = await show(out);
			const added = shown.tracks
				.flatMap((t) => t.segments)
				.filter((s) => s.name?.startsWith("plain-"));
			expect(added).toHaveLength(1);
			expect(added[0]).toMatchObject({
				kind: "video",
				at_us: 1_000_000,
				duration_us: 3_000_000,
			});
			const copied = readdirSync(join(out, "Resources/fishcut-clips"));
			expect(copied).toHaveLength(1);
			expect(readFileSync(join(out, "draft_info.json"), "utf8")).toContain(
				`_##/Resources/fishcut-clips/${copied[0] as string}`,
			);
			// the source draft is untouched
			expect((await show(basic)).tracks).toHaveLength(5);
		},
	);

	// 660e31321: a multiple of a half turn keeps encoded dimensions; odd quarter turns swap them.
	maybe(
		"displayed dimensions follow generated quarter turns in source metadata",
		() => {
			for (let quarter = -3; quarter <= 3; quarter++) {
				const path = join(clips, `turn-${quarter}.mp4`);
				ff([
					"-display_rotation",
					String(90 * quarter),
					"-i",
					join(clips, "plain.mp4"),
					"-c",
					"copy",
					path,
				]);
				expect(probeClip(path)).toMatchObject(
					quarter % 2 === 0
						? { width: 320, height: 180 }
						: { width: 180, height: 320 },
				);
			}
		},
	);
	maybe(
		"a clip stored sideways with a display matrix is read and recorded at its shown size (#1882)",
		async () => {
			const turned = join(clips, "turned.mp4");
			expect(probeClip(turned)).toMatchObject({ width: 180, height: 320 });
			expect(probeClip(join(clips, "plain.mp4"))).toMatchObject({
				width: 320,
				height: 180,
			});
			const out = fresh("turned");
			const r = await cli([
				"insert",
				basic,
				"--clip",
				turned,
				"--at",
				"0s",
				"--out",
				out,
			]);
			expect(r.code).toBe(0);
			const video = addedEntries(
				readFileSync(join(out, "draft_info.json"), "utf8"),
			).videos.find((v) => String(v.name).startsWith("turned-"));
			expect(video).toMatchObject({ type: "video", width: 180, height: 320 });
		},
	);

	maybe(
		"--range and --duration choose the part of the clip that plays",
		async () => {
			const a = fresh("range");
			await cli([
				"insert",
				basic,
				"--clip",
				join(clips, "plain.mp4"),
				"--at",
				"0s",
				"--range",
				"500ms-2s",
				"--out",
				a,
			]);
			const seg = (await show(a)).tracks
				.flatMap((t) => t.segments)
				.find((s) => s.name?.startsWith("plain-"));
			expect(seg?.duration_us).toBe(1_500_000);
			const b = fresh("dur");
			await cli([
				"insert",
				basic,
				"--clip",
				join(clips, "plain.mp4"),
				"--at",
				"0s",
				"--duration",
				"1s",
				"--out",
				b,
			]);
			expect(
				(await show(b)).tracks
					.flatMap((t) => t.segments)
					.find((s) => s.name?.startsWith("plain-"))?.duration_us,
			).toBe(1_000_000);
			const bad = await cli([
				"insert",
				basic,
				"--clip",
				join(clips, "plain.mp4"),
				"--at",
				"0s",
				"--range",
				"1s-9s",
				"--out",
				fresh("bad"),
			]);
			expect(bad.code).toBe(1);
		},
	);

	maybe(
		"alpha: a ProRes 4444 mov stays as it is, a VP9 alpha webm becomes ProRes 4444 with alpha",
		async () => {
			expect(probeClip(join(clips, "alpha.webm")).hasAlpha).toBe(true);
			const mov = fresh("mov");
			await cli([
				"insert",
				basic,
				"--clip",
				join(clips, "alpha.mov"),
				"--at",
				"2s",
				"--out",
				mov,
			]);
			const movFile = join(
				mov,
				"Resources/fishcut-clips",
				readdirSync(join(mov, "Resources/fishcut-clips"))[0] as string,
			);
			expect(probeClip(movFile)).toMatchObject({
				hasAlpha: true,
				codec: "prores",
			});
			const web = fresh("webm");
			const r = await cli([
				"insert",
				basic,
				"--clip",
				join(clips, "alpha.webm"),
				"--at",
				"2s",
				"--out",
				web,
			]);
			expect(r.out).toContain("converted for CapCut");
			const f = readdirSync(join(web, "Resources/fishcut-clips"))[0] as string;
			expect(f.endsWith(".mov")).toBe(true);
			expect(probeClip(join(web, "Resources/fishcut-clips", f))).toMatchObject({
				hasAlpha: true,
				codec: "prores",
			});
			// the video entry of the draft says nothing about alpha: the file does
			expect(readFileSync(join(web, "draft_info.json"), "utf8")).not.toContain(
				"alpha.webm",
			);
		},
	);

	maybe(
		"an existing video track takes the clip; on the main track the editor's magnet makes room (#1370)",
		async () => {
			const main = (await show(basic)).tracks[0];
			const ok = fresh("track");
			const r = await cli([
				"insert",
				basic,
				"--clip",
				join(clips, "plain.mp4"),
				"--at",
				"5s",
				"--duration",
				"1s",
				"--track",
				main?.id ?? "",
				"--out",
				ok,
			]);
			expect(r.code).toBe(0);
			expect(
				(await show(ok)).tracks.find((t) => t.id === main?.id)?.segments,
			).toHaveLength(3);
			// 1s is inside the first 조각: with the magnet on, the clip goes in at the nearest 조각 edge (0s) and every
			// 조각 after it moves later by its length (the editor's segment.insert), instead of the overlap of before
			const pushed = fresh("magnet");
			const r2 = await cli([
				"insert",
				basic,
				"--clip",
				join(clips, "plain.mp4"),
				"--at",
				"1s",
				"--duration",
				"1s",
				"--track",
				main?.id ?? "",
				"--out",
				pushed,
			]);
			expect(r2.code).toBe(0);
			const before = main?.segments ?? [];
			const after =
				(await show(pushed)).tracks.find((t) => t.id === main?.id)?.segments ??
				[];
			expect(after).toHaveLength(before.length + 1);
			const added = after.find((x) => x.name?.startsWith("plain-"));
			expect(added).toMatchObject({ at_us: 0, duration_us: 1_000_000 });
			for (const old of before)
				expect(after.find((x) => x.id === old.id)?.at_us).toBe(
					old.at_us + 1_000_000,
				);
		},
	);

	maybe(
		"in one history: @N is the track capcut show lists there, and a new picture track draws where CapCut draws it (#1370)",
		async () => {
			const d = join(temp, "drafts", `fishcut-test-reuse-${n++}`);
			cpSync(basic, d, { recursive: true });
			const put = await cli([
				"insert",
				d,
				"--clip",
				join(clips, "plain.mp4"),
				"--at",
				"0s",
				"--duration",
				"1s",
				"--json",
			]);
			expect(put.code).toBe(0);
			// the new video track is where CapCut puts one (after the last video track), and nothing about the draw
			// order lands in fishcut.json: the history draws it like CapCut does
			expect(
				(JSON.parse(put.out) as { warnings: string[] }).warnings.join(" "),
			).not.toContain("fishcut.json");
			const shown = await show(d);
			const at = shown.tracks.findIndex((t) =>
				t.segments.some((x) => x.name?.startsWith("plain-")),
			);
			const added = shown.tracks[at]?.segments.find((x) =>
				x.name?.startsWith("plain-"),
			) as { id: string };
			// @N as capcut show numbers the tracks
			const again = await cli([
				"insert",
				d,
				"--clip",
				join(clips, "plain.mp4"),
				"--at",
				"2s",
				"--duration",
				"1s",
				"--track",
				`@${at}`,
			]);
			expect(again.err).toBe("");
			expect(again.code).toBe(0);
			expect((await show(d)).tracks[at]?.segments).toHaveLength(2);
			expect(added.id).toBeDefined();
		},
		60_000, // edits of a draft: more than bun's 5 s default
	);

	maybe(
		"in one history: a clip put in by an earlier edit can be frozen (its file is in the new entry's seed) (#1370)",
		async () => {
			const d = join(temp, "drafts", `fishcut-test-freeze-${n++}`);
			cpSync(basic, d, { recursive: true });
			const put = await cli([
				"insert",
				d,
				"--clip",
				join(clips, "plain.mp4"),
				"--at",
				"0s",
				"--duration",
				"1s",
			]);
			expect(put.code).toBe(0);
			const added = (await show(d)).tracks
				.flatMap((t) => t.segments)
				.find((x) => x.name?.startsWith("plain-")) as { id: string };
			const frozen = await cli([
				"segment",
				"freeze",
				d,
				"--segment",
				added.id,
				"--at",
				"500ms",
				"--duration",
				"1s",
			]);
			expect(frozen.err).toBe("");
			expect(frozen.code).toBe(0);
		},
		60_000, // two edits of a draft and a frame cut with ffmpeg: more than bun's 5 s default
	);

	maybe(
		"--dry-run writes nothing; --in-place backs the draft up and refuses an open draft",
		async () => {
			const before = readdirSync(temp).length;
			const dry = await cli([
				"insert",
				basic,
				"--clip",
				join(clips, "plain.mp4"),
				"--at",
				"1s",
				"--dry-run",
				"--out",
				fresh("dry"),
			]);
			expect(dry.code).toBe(0);
			expect(dry.out).toContain("add    segment");
			expect(readdirSync(temp).length).toBe(before);

			const user = join(temp, "user", "my-draft");
			cpSync(basic, user, { recursive: true });
			const noFlag = await cli([
				"insert",
				user,
				"--clip",
				join(clips, "plain.mp4"),
				"--at",
				"1s",
			]);
			expect(noFlag.code).toBe(1);
			writeFileSync(join(user, ".locked"), "");
			const locked = await cli([
				"insert",
				user,
				"--clip",
				join(clips, "plain.mp4"),
				"--at",
				"1s",
				"--in-place",
			]);
			expect(locked.code).toBe(1);
			expect(locked.err).toContain(".locked");
			rmSync(join(user, ".locked"));
			const ok = await cli([
				"insert",
				user,
				"--clip",
				join(clips, "plain.mp4"),
				"--at",
				"1s",
				"--in-place",
				"--json",
			]);
			expect(ok.code).toBe(0);
			const j = JSON.parse(ok.out) as { backup: string };
			expect(existsSync(j.backup)).toBe(true);
			expect((await show(user)).tracks).toHaveLength(6);
			expect((await show(j.backup)).tracks).toHaveLength(5);
		},
	);

	test("usage: one source, a time with a unit, and --three needs a page that loads three.js", async () => {
		const out = fresh("usage");
		expect(
			(await cli(["insert", basic, "--at", "1s", "--out", out])).code,
		).toBe(1);
		expect(
			(
				await cli([
					"insert",
					basic,
					"--clip",
					"x.mp4",
					"--hf",
					"y",
					"--at",
					"1s",
					"--out",
					out,
				])
			).code,
		).toBe(1);
		expect(
			(
				await cli([
					"insert",
					basic,
					"--clip",
					"x.mp4",
					"--at",
					"1",
					"--out",
					out,
				])
			).err,
		).toContain("unit");
		const dir = join(temp, "no-three");
		mkdirSync(dir);
		writeFileSync(join(dir, "index.html"), "<html><body>plain</body></html>");
		const r = await cli([
			"insert",
			basic,
			"--three",
			dir,
			"--at",
			"1s",
			"--out",
			out,
		]);
		expect(r.code).toBe(1);
		expect(r.err).toContain("three.js");
		expect(existsSync(out)).toBe(false);
	});

	test("--hf --in-place refuses a draft CapCut has open before it renders anything", async () => {
		const user = join(temp, "user-hf", "my-draft");
		cpSync(basic, user, { recursive: true });
		writeFileSync(join(user, ".locked"), "");
		// a composition folder without index.html: the render would fail at once, so the refusal must come first
		const dir = join(temp, "hf-not-rendered");
		mkdirSync(dir);
		// #1417 (8e6e0ae58): the draft-open preflight precedes rendering for every requested insertion.
		const before = readFileSync(join(user, "draft_info.json"));
		for (const [at, duration] of [
			["0s", "250ms"],
			["1s", "2s"],
			["2.5s", "750ms"],
		] as const) {
			const r = await cli([
				"insert",
				user,
				"--hf",
				dir,
				"--at",
				at,
				"--duration",
				duration,
				"--in-place",
			]);
			expect(r.code).toBe(1);
			expect(r.err).toContain(".locked");
			expect(r.err).not.toContain("index.html");
			expect(readFileSync(join(user, "draft_info.json"))).toEqual(before);
		}
	});
});
