// `capcut loudness` on synthetic drafts whose sound 조각 are sines of a known level (everything plainly fake but the
// tone files, which are real). The expected values come from the amplitudes: a sine with the same samples on both
// channels reads about its peak in dBFS, so 0.1 reads -20, volume 0.5 takes 6.02 dB off, and two in-phase 0.8 sines
// sum to 1.6 (+4.08 dBFS). The tolerance is 0.3 dB unless a line says otherwise.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	type SyntheticSound,
	syntheticSoundDraft,
} from "@fishcut/core/capcut/synthetic-drafts";
import { FFMPEG } from "@fishcut/core/ffmpeg";
import type {
	LoudnessReport,
	SegmentLoudness,
} from "../src/capcut-loudness.ts";
import { run } from "../src/cli.ts";

const temp = mkdtempSync(join(tmpdir(), "capcut-loudness-test-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));

const US = 1_000_000;
// 984.375 Hz: 1024 samples (the mixer's grain hop) are 21 whole periods, so a 2x stretch that keeps the pitch lines
// the overlapping grains up and does not cancel them
const HZ = 984.375;

function tone(file: string, amp: number, seconds: number): string {
	const path = join(temp, file);
	const expr = `${amp}*sin(2*PI*${HZ}*t)`;
	const made = Bun.spawnSync([
		FFMPEG,
		"-hide_banner",
		"-v",
		"error",
		"-y",
		"-f",
		"lavfi",
		"-i",
		`aevalsrc=${expr}|${expr}:s=48000:d=${seconds}`,
		"-c:a",
		"pcm_f32le",
		path,
	]);
	if (made.exitCode !== 0) throw new Error(made.stderr.toString());
	return path;
}

function writeDraft(
	name: string,
	sounds: readonly SyntheticSound[],
	extras?: Parameters<typeof syntheticSoundDraft>[2],
): string {
	for (const [rel, text] of Object.entries(
		syntheticSoundDraft(name, sounds, extras),
	)) {
		const file = join(temp, "drafts", rel);
		mkdirSync(join(file, ".."), { recursive: true });
		writeFileSync(file, text, "utf8");
	}
	return join(temp, "drafts", name);
}

function snapshot(dir: string): Record<string, string> {
	const out: Record<string, string> = {};
	const walk = (d: string) => {
		for (const e of readdirSync(d, { withFileTypes: true })) {
			const p = join(d, e.name);
			if (e.isDirectory()) walk(p);
			else out[p] = `${statSync(p).mtimeMs}:${readFileSync(p, "utf8")}`;
		}
	};
	walk(dir);
	return out;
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
	return { code, out, err };
}

async function loudness(draft: string): Promise<LoudnessReport> {
	const { code, out } = await cli(["capcut", "loudness", draft, "--json"]);
	expect(code).toBe(0);
	return JSON.parse(out.join(""));
}

const at = (r: LoudnessReport, us: number): SegmentLoudness =>
	r.segments.find((s) => s.at_us === us) as SegmentLoudness;

let quiet: LoudnessReport;
let quietDraft: string;
let quietBefore: Record<string, string>;
let hot: LoudnessReport;
let short: LoudnessReport;
let edges: LoudnessReport;

beforeAll(async () => {
	const tone20 = tone("tone-20.wav", 0.1, 8);
	const hot08 = tone("tone-hot.wav", 0.8, 3);
	const noAudio = join(temp, "no-audio.mp4");
	const made = Bun.spawnSync([
		FFMPEG,
		"-hide_banner",
		"-v",
		"error",
		"-y",
		"-f",
		"lavfi",
		"-i",
		"color=black:size=64x64:rate=10:d=2",
		"-pix_fmt",
		"yuv420p",
		noAudio,
	]);
	if (made.exitCode !== 0) throw new Error(made.stderr.toString());
	quietDraft = writeDraft("quiet", [
		// A: volume 1, speed 1
		{ file: tone20, track: 0, at_us: 1 * US, duration_us: 3 * US },
		// B: half volume, twice the speed (6 s of the file in 3 s), pitch kept
		{
			file: tone20,
			track: 0,
			at_us: 6 * US,
			duration_us: 3 * US,
			speed: 2,
			volume: 0.5,
		},
		// volume 0: nothing to hear
		{ file: tone20, track: 0, at_us: 10 * US, duration_us: 1 * US, volume: 0 },
		// an "audio" file with no audio stream
		{ file: noAudio, track: 1, at_us: 12 * US, duration_us: 1 * US },
	]);
	quietBefore = snapshot(quietDraft);
	quiet = await loudness(quietDraft);
	short = await loudness(
		writeDraft("short", [
			// shorter than a momentary window (400 ms)
			{ file: tone20, track: 0, at_us: 1 * US, duration_us: 0.2 * US },
		]),
	);
	hot = await loudness(
		writeDraft("hot", [
			{ file: hot08, track: 0, at_us: 1 * US, duration_us: 2 * US },
			{ file: hot08, track: 1, at_us: 1 * US, duration_us: 2 * US },
		]),
	);
	// digital silence, a sound whose file is gone, and a sticker (a folder as its media)
	const stickerFolder = join(temp, "sticker-folder");
	mkdirSync(stickerFolder);
	const edgesDraft = writeDraft(
		"edges",
		[
			{
				file: tone("tone-silence.wav", 0, 2),
				track: 0,
				at_us: 1 * US,
				duration_us: 2 * US,
			},
			{ file: tone20, track: 0, at_us: 4 * US, duration_us: 1 * US },
			{
				file: join(temp, "gone.wav"),
				track: 1,
				at_us: 6 * US,
				duration_us: 1 * US,
			},
		],
		{ stickers: [{ path: stickerFolder, at_us: 8 * US, duration_us: 1 * US }] },
	);
	edges = await loudness(edgesDraft);
});

describe("capcut loudness", () => {
	test("each 조각 is read alone at its level: volume and speed change the reading as they change the sound", () => {
		const a = at(quiet, 1 * US);
		expect(a.state).toBe("sounding");
		expect(a.volume_db).toBe(0);
		expect(a.speed).toBe(1);
		expect(a.integrated_lufs).toBeCloseTo(-20, 1);
		expect(a.momentary_max_lufs).toBeCloseTo(-20, 0);
		expect(a.true_peak_dbtp).toBeCloseTo(-20, 0);
		const b = at(quiet, 6 * US);
		expect(b.state).toBe("sounding");
		expect(b.volume_db).toBeCloseTo(-6, 1);
		expect(b.speed).toBe(2);
		expect(b.stretched).toBe(true);
		expect(b.integrated_lufs).toBeCloseTo(-26, 0);
		expect(b.momentary_max_lufs).toBeCloseTo(-26, 0);
		expect(b.true_peak_dbtp).toBeCloseTo(-26, 0);
	});

	test("the whole mix is the sum of the 조각: integrated loudness of -20 for 3 s and -26 for 3 s, the louder peak, a range", () => {
		// mean power of the two 3 s halves: -20 + 10 log10((1 + 0.251) / 2) = -22.04 LUFS (both are over the relative gate)
		expect(quiet.mix.integrated_lufs).toBeCloseTo(-22.04, 0);
		expect(quiet.mix.true_peak_dbtp).toBeCloseTo(-20, 0);
		expect(quiet.mix.momentary_max_lufs).toBeCloseTo(-20, 0);
		expect(quiet.mix.loudness_range_lu).toBeGreaterThan(4);
		// one audio track holds both: it reads as the whole mix does
		expect(quiet.tracks).toHaveLength(1);
		expect(quiet.tracks[0]).toMatchObject({
			index: 1,
			type: "audio",
			segments: 2,
		});
		expect(quiet.tracks[0]?.integrated_lufs).toBe(quiet.mix.integrated_lufs);
		expect(quiet.asset_kinds).toHaveLength(1);
		expect(quiet.asset_kinds[0]).toMatchObject({
			asset_kind: "audio",
			segments: 2,
		});
	});

	test("a 조각 shorter than a momentary window reads lower than the same sound held longer, and says so; its peak is exact", () => {
		const clip = at(short, 1 * US);
		expect(clip.state).toBe("sounding");
		expect(clip.true_peak_dbtp).toBeCloseTo(-20, 0);
		// 0.2 s of -20 LUFS in a 0.4 s window: 3 dB down; the window edges move it a little (0.6 dB)
		expect(clip.momentary_max_lufs).toBeGreaterThan(-23.6);
		expect(clip.momentary_max_lufs).toBeLessThan(-22.4);
		expect(short.notes.join("\n")).toContain("shorter than 400 ms");
	});

	test("a 조각 that cannot sound is marked, with its reason, and has no reading", () => {
		const zero = at(quiet, 10 * US);
		expect(zero.state).toBe("volume_zero");
		expect(zero.volume_db).toBeNull();
		expect(zero.integrated_lufs).toBeNull();
		expect(zero.true_peak_dbtp).toBeNull();
		const none = at(quiet, 12 * US);
		expect(none.state).toBe("no_audio_stream");
		expect(none.true_peak_dbtp).toBeNull();
		expect(quiet.counts).toEqual({
			sounding: 2,
			volume_zero: 1,
			no_audio_stream: 1,
		});
	});

	test("the loudest and the quietest 조각 are listed, by momentary maximum", () => {
		expect(quiet.loudest[0]).toBe(at(quiet, 1 * US).id);
		expect(quiet.quietest[0]).toBe(at(quiet, 6 * US).id);
	});

	test("the sum is not limited: two in-phase 0.8 sines reach +4.1 dBTP, and each alone reads -1.9", () => {
		expect(hot.mix.true_peak_dbtp).toBeCloseTo(4.08, 0);
		for (const s of hot.segments)
			expect(s.true_peak_dbtp).toBeCloseTo(-1.94, 0);
		expect(hot.notes.join("\n")).toContain("over 0 dBFS");
	});

	test("it says the numbers come from a rebuilt mix, not from a CapCut export", async () => {
		expect(quiet.measured).toBe("rebuilt_mix");
		expect(quiet.method).toContain("not a CapCut export measurement");
		const { code, out } = await cli(["capcut", "loudness", quietDraft]);
		expect(code).toBe(0);
		const text = out.join("\n");
		expect(text).toContain(
			"NOTE: rebuilt mix, not a CapCut export measurement",
		);
		expect(text).toContain("whole mix");
		expect(text).toContain("volume_zero");
		expect(text).toContain("no_audio_stream");
	});

	test("digital silence is `silent`; a sound whose file is gone is `unmeasured`; a sticker is neither", () => {
		const silent = at(edges, 1 * US);
		expect(silent.state).toBe("silent");
		expect(silent.true_peak_dbtp).toBeNull();
		expect(silent.integrated_lufs).toBeNull();
		expect(edges.counts).toEqual({ sounding: 1, silent: 1 });
		expect(edges.unmeasured).toHaveLength(1);
		expect(edges.unmeasured[0]).toMatchObject({
			at_us: 6 * US,
			duration_us: 1 * US,
		});
		expect(edges.notes.join("\n")).toContain("media is missing or refused");
	});

	test("the draft is not changed", async () => {
		await cli(["capcut", "loudness", quietDraft, "--json"]);
		expect(snapshot(quietDraft)).toEqual(quietBefore);
	});

	test("a draft_info.json path works, and a missing draft or another file is refused", async () => {
		const viaFile = await cli([
			"capcut",
			"loudness",
			join(quietDraft, "draft_info.json"),
			"--json",
		]);
		expect(viaFile.code).toBe(0);
		expect(JSON.parse(viaFile.out.join("")).segments).toHaveLength(4);
		const missing = await cli([
			"capcut",
			"loudness",
			join(temp, "nope"),
			"--json",
		]);
		expect(missing.code).not.toBe(0);
		expect(missing.out.join("") + missing.err.join("")).toContain("not_found");
		const other = await cli([
			"capcut",
			"loudness",
			join(temp, "tone-20.wav"),
			"--json",
		]);
		expect(other.code).not.toBe(0);
		expect(other.out.join("") + other.err.join("")).toContain("usage");
		const flag = await cli([
			"capcut",
			"loudness",
			quietDraft,
			"--out",
			join(temp, "x"),
		]);
		expect(flag.code).not.toBe(0);
	});
});
