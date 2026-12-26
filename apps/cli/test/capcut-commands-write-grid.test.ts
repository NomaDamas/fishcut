// #1521: CapCut writes that name a track refuse an overlap, put times on the draft's frame grid, keep `segment speed`
// on the grid, and write the outline thickness to both of CapCut's fields (all values plainly fake).
import "./capcut-edit-env.ts";
import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { entriesOf } from "@fishcut/core/capcut/entries";
import { syntheticDrafts } from "@fishcut/core/capcut/synthetic-drafts";
import { parseContent } from "@fishcut/core/capcut/text";
import { FFMPEG, ffmpegMissing } from "@fishcut/core/ffmpeg";
import { run } from "../src/cli.ts";

const have = ffmpegMissing() === undefined;
const maybe = have ? test : test.skip;
const temp = mkdtempSync(join(tmpdir(), "capcut-write-grid-test-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));
process.env.FISHCUT_CAPCUT_READABLE_ROOTS = temp;

const src = join(temp, "src");
const mediaDir = join(temp, "media-src");
mkdirSync(mediaDir);
for (const f of ["fake-clip-1.mp4", "fake-clip-2.mp4", "fake-music.mp3"])
	writeFileSync(join(mediaDir, f), `fake bytes of ${f}`);
for (const [rel, text] of Object.entries(syntheticDrafts())) {
	const file = join(src, rel);
	mkdirSync(join(file, ".."), { recursive: true });
	writeFileSync(file, text.replaceAll("/synthetic-media", mediaDir), "utf8");
}
const basic = join(src, "synthetic-basic");
const movie = join(temp, "movie.mp4");
const sound = join(temp, "sound.wav");
if (have) {
	const r = spawnSync(
		FFMPEG,
		[
			"-y",
			"-v",
			"error",
			"-f",
			"lavfi",
			"-i",
			"color=c=green:s=320x180:r=30:d=4",
			"-c:v",
			"libx264",
			"-pix_fmt",
			"yuv420p",
			movie,
		],
		{ encoding: "utf8" },
	);
	if (r.status !== 0) throw new Error(r.stderr);
	const w = spawnSync(
		FFMPEG,
		[
			"-y",
			"-v",
			"error",
			"-f",
			"lavfi",
			"-i",
			"sine=frequency=440:duration=3",
			sound,
		],
		{ encoding: "utf8" },
	);
	if (w.status !== 0) throw new Error(w.stderr);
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
		}[];
	}[];
}
const show = async (d: string) =>
	JSON.parse((await cli(["show", d, "--json"])).out) as Shown;
const segments = (s: Shown) => s.tracks.flatMap((t) => t.segments);

/** `asset add` of the test movie into `draft`; returns the written draft, the id of the new 조각 and its track. */
async function addMovie(draft: string, flags: string[]) {
	const out = fresh("grid");
	const before = new Set(segments(await show(draft)).map((s) => s.id));
	const r = await cli([
		"asset",
		"add",
		draft,
		"--video",
		movie,
		...flags,
		"--out",
		out,
		"--json",
	]);
	if (r.code !== 0) return { r, out, seg: undefined, track: undefined };
	const shown = await show(out);
	const track = shown.tracks.find((t) =>
		t.segments.some((s) => !before.has(s.id)),
	);
	const seg = track?.segments.find((s) => !before.has(s.id));
	return { r, out, seg, track: track?.id };
}

describe("a named track refuses an overlap (#1521)", () => {
	maybe(
		"--track <id> that would overlap names the 조각 and the amount; --track new still opens a track",
		async () => {
			const a = await addMovie(basic, ["--at", "40s", "--range", "0s-2s"]);
			expect(a.seg).toMatchObject({ at_us: 40_000_000 });
			const trackCount = (await show(a.out)).tracks.length;
			// #1521 (6043211e3): every interior offset overlaps by the remainder of the two-second segment.
			for (const frames of [3, 9, 15, 30, 45, 57]) {
				const milliseconds = 40000 + (frames * 1000) / 30;
				const b = await addMovie(a.out, [
					"--at",
					`${milliseconds}ms`,
					"--range",
					"0s-2s",
					"--track",
					a.track as string,
				]);
				expect(b.r.code).toBe(1);
				const text = b.r.out + b.r.err;
				expect(text).toContain(a.seg?.id as string);
				expect(text).toContain(`${((60 - frames) * 1_000_000) / 30} us`);
				expect(existsSync(b.out)).toBe(false);
			}
			// no --track / --track new: a track of its own, as before
			const c = await addMovie(a.out, [
				"--at",
				"41s",
				"--range",
				"0s-2s",
				"--track",
				"new",
			]);
			expect((await show(c.out)).tracks).toHaveLength(trackCount + 1);
		},
		30_000,
	);

	maybe(
		"a few ms over the previous end snaps onto the grid and fits (CapCut had moved the end to 6.2 s)",
		async () => {
			const a = await addMovie(basic, ["--at", "4200ms", "--range", "0s-2s"]);
			expect(a.seg).toMatchObject({ at_us: 4_200_000, duration_us: 2_000_000 });
			const trackCount = (await show(a.out)).tracks.length;
			const b = await addMovie(a.out, [
				"--at",
				"6188ms",
				"--range",
				"0s-1s",
				"--track",
				a.track as string,
			]);
			expect(b.r.code).toBe(0);
			expect(b.seg).toMatchObject({ at_us: 6_200_000 });
			expect(b.track).toBe(a.track);
			expect((await show(b.out)).tracks).toHaveLength(trackCount);
			expect(b.r.out).toContain("6188000 us");
		},
	);
});

describe("times go onto the draft's frame grid (#1521)", () => {
	maybe(
		"a start and a length off the 30 fps grid are written on it, the shift is in the result and the speed stays 1x",
		async () => {
			const a = await addMovie(basic, [
				"--at",
				"6188ms",
				"--range",
				"300ms-2060ms",
			]);
			expect(a.seg).toMatchObject({
				at_us: 6_200_000,
				duration_us: 1_766_666,
			});
			const json = JSON.parse(a.r.out) as { warnings: string[] };
			expect(json.warnings.join("\n")).toContain("6200000 us (+12ms)");
			expect(json.warnings.join("\n")).toContain("1766666 us");
			const info = JSON.parse(
				readFileSync(join(a.out, "draft_info.json"), "utf8"),
			);
			const seg = info.tracks
				.flatMap((t: { segments: unknown[] }) => t.segments)
				.find((s: { id: string }) => s.id === a.seg?.id);
			expect(seg.target_timerange).toEqual({
				start: 6_200_000,
				duration: 1_766_666,
			});
			expect(seg.source_timerange).toEqual({
				start: 300_000,
				duration: 1_766_666,
			});
			expect(seg.speed).toBe(1);
		},
	);

	maybe(
		"a time on the grid is not reported or moved; a sound is not snapped",
		async () => {
			const a = await addMovie(basic, ["--at", "6200ms", "--range", "0s-2s"]);
			expect(a.seg).toMatchObject({ at_us: 6_200_000, duration_us: 2_000_000 });
			expect(JSON.parse(a.r.out).warnings.join("\n")).not.toContain(
				"frame grid",
			);
			const out = fresh("audio");
			const r = await cli([
				"asset",
				"add",
				basic,
				"--audio",
				sound,
				"--at",
				"6188ms",
				"--range",
				"0s-1s",
				"--out",
				out,
			]);
			expect(r.code).toBe(0);
			const audio = segments(await show(out)).find(
				(s) => s.kind === "audio" && s.at_us === 6_188_000,
			);
			expect(audio).toBeDefined();
		},
	);

	test("segment move of a text 조각 lands on the grid and reports the shift", async () => {
		const made = fresh("text-move");
		const add = await cli([
			"text",
			"add",
			basic,
			"--text",
			"Fake words",
			"--at",
			"1s",
			"--duration",
			"2s",
			"--out",
			made,
		]);
		expect(add.code).toBe(0);
		const was = new Set(segments(await show(basic)).map((s) => s.id));
		const seg = segments(await show(made)).find(
			(s) => s.kind === "text" && !was.has(s.id),
		) as { id: string };
		// #1521 (6043211e3): the start is the nearest 30 fps boundary in integer microseconds.
		for (const ms of [1049, 1133, 1188, 1220, 1299]) {
			const expected = Math.floor(
				(Math.round((ms * 30) / 1000) * 1_000_000) / 30,
			);
			const out = fresh("move");
			const r = await cli([
				"segment",
				"move",
				made,
				"--segment",
				seg.id,
				"--at",
				`${ms}ms`,
				"--out",
				out,
				"--json",
			]);
			expect(r.code).toBe(0);
			expect(
				segments(await show(out)).find((s) => s.id === seg.id)?.at_us,
			).toBe(expected);
			expect(JSON.parse(r.out).warnings.join(" ")).toContain(`${ms * 1000} us`);
		}
	});

	maybe(
		"segment speed keeps the end on the grid: no length past the plan, and the next add on the track fits (#1521 repro A)",
		async () => {
			const a = await addMovie(basic, [
				"--at",
				"6188ms",
				"--range",
				"300ms-2060ms",
			]);
			const out = fresh("speed");
			const r = await cli([
				"segment",
				"speed",
				a.out,
				"--segment",
				a.seg?.id as string,
				"--speed",
				"1.5",
				"--out",
				out,
				"--json",
			]);
			expect(r.err).toBe("");
			const sped = segments(await show(out)).find((s) => s.id === a.seg?.id);
			// 1.7667 s / 1.5 = 1.17778 s -> 35 frames = 1166666 us; the end is 7366666 us, a frame boundary
			expect(sped).toMatchObject({ at_us: 6_200_000, duration_us: 1_166_666 });
			const info = JSON.parse(
				readFileSync(join(out, "draft_info.json"), "utf8"),
			);
			const seg = info.tracks
				.flatMap((t: { segments: unknown[] }) => t.segments)
				.find((s: { id: string }) => s.id === a.seg?.id);
			expect(seg.speed).toBeCloseTo(1.5, 6);
			const trackCount = (await show(out)).tracks.length;
			const next = await addMovie(out, [
				"--at",
				"7361ms",
				"--range",
				"0s-1s",
				"--track",
				a.track as string,
			]);
			expect(next.r.code).toBe(0);
			expect(next.track).toBe(a.track);
			expect(next.seg).toMatchObject({ at_us: 7_366_666 });
			expect((await show(next.out)).tracks).toHaveLength(trackCount);
		},
	);
});

describe("text style --outline-width writes both CapCut fields (#1521)", () => {
	test("strokes[].width and the entry's border_width are the same number", async () => {
		const made = fresh("text");
		const add = await cli([
			"text",
			"add",
			basic,
			"--text",
			"Outline probe",
			"--at",
			"1s",
			"--duration",
			"2s",
			"--out",
			made,
		]);
		expect(add.code).toBe(0);
		const was = new Set(segments(await show(basic)).map((s) => s.id));
		const seg = segments(await show(made)).find(
			(s) => s.kind === "text" && !was.has(s.id),
		) as { id: string };
		// #1521 (6043211e3): both native representations must carry the requested width.
		for (const width of [0.02, 0.04, 0.12, 0.18]) {
			const out = fresh("outline");
			const r = await cli([
				"text",
				"style",
				made,
				"--segment",
				seg.id,
				"--outline-color",
				"#000000",
				"--outline-width",
				String(width),
				"--out",
				out,
				"--json",
			]);
			expect(r.err).toBe("");
			const info = JSON.parse(
				readFileSync(join(out, "draft_info.json"), "utf8"),
			);
			const mat = entriesOf(info, "texts").find((m) =>
				(m.content as string).includes("Outline probe"),
			) as Record<string, unknown>;
			const content = parseContent(mat.content) as unknown as {
				styles: { strokes: { width: number }[] }[];
			};
			expect(content.styles[0]?.strokes[0]?.width).toBeCloseTo(width, 6);
			expect(mat.border_width).toBe(content.styles[0]?.strokes[0]?.width);
		}
	});
});
