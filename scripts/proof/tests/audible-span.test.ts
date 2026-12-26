// AC-9 audio guard (lib/audible-span.ts): the window rule on plain lists, then whole files made with ffmpeg. A
// narration cut to 1 s with silence after it (the row 54 bug) fails, and so does one cut to 1 s under a BGM bed as loud
// as the narration (loudness alone passes that one); the same narration under quiet music, 3 dB lower, or 30 ms late
// passes. Only pauses between two missed speech windows count toward the elapsed run.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { join } from "node:path";
import { FFMPEG } from "../../../packages/core/ffmpeg/index.ts";
import {
	type AudioLimits,
	bestLag,
	checkAudibleSpan,
	quietRuns,
	type SpeechWindow,
	speechWindows,
} from "../lib/audible-span.ts";
import { loadLimits } from "../lib/template-check.ts";
import { cleanTemps, sh, tempDir } from "./helpers.ts";

setDefaultTimeout(60_000);
afterAll(cleanTemps);

const L: AudioLimits = loadLimits().audio;
const H: SpeechWindow = { narration_db: -20, r2: 0.8 }; // speech, heard
const Q: SpeechWindow = { narration_db: -20, r2: 0.01 }; // speech, not heard
const P: SpeechWindow = { narration_db: -90, r2: 0 }; // pause
const round2 = (x: number) => Math.round(x * 100) / 100;

describe("AC-9 audio guard: the window rule", () => {
	test("the limits come from the data file", () => {
		expect(L).toMatchObject({
			window_s: 0.25,
			speech_floor_db: -40,
			min_r2: 0.05,
			max_quiet_run_s: 2,
			max_lag_ms: 100,
		});
	});

	test("current that carries the narration has no quiet run", () => {
		expect(quietRuns([H, H, P, H, { ...H, r2: 0.06 }], L)).toEqual({
			longestS: 0,
			atS: 0,
			speechWindows: 4,
			quietWindows: 0,
			minR2: 0.06,
		});
	});

	// 3581dca8a (#947): a run spans from the first lost speech to the last, including pauses between them.
	test("lost speech spans internal pauses and ends at the last missing speech window", () => {
		for (let mask = 0; mask < 256; mask++) {
			const speech = Array.from({ length: 8 }, (_, i) =>
				mask & (1 << i) ? Q : H,
			);
			const windows = speech.flatMap((w, i) => [
				w,
				...Array<SpeechWindow>((i + mask) % 4).fill(P),
			]);
			const pattern = windows
				.map((window) => (window === H ? "h" : window === Q ? "q" : "p"))
				.join("");
			const spans = pattern
				.split("h")
				.map((part) => part.replace(/^p+|p+$/g, "").length);
			const expected = Math.max(...spans);
			const result = quietRuns(windows, L);
			expect(result.longestS, `mask ${mask}`).toBe(expected * L.window_s);
			expect(result.speechWindows).toBe(speech.length);
			expect(result.quietWindows).toBe(speech.filter((w) => w === Q).length);
		}
	});
	test("a run longer than the limit is found, pauses do not end it", () => {
		const r = quietRuns([H, Q, Q, P, P, ...Array(9).fill(Q)], L);
		expect(r.speechWindows).toBe(12);
		expect(r.quietWindows).toBe(11);
		// windows 1..13 with the pause at 3-4 inside: 13 windows of which 11 are speech
		expect(r.atS).toBe(0.25);
		expect(r.longestS).toBe(3.25);
		expect(r.longestS).toBeGreaterThan(L.max_quiet_run_s);
	});

	test("the limit measures elapsed time between missed speech windows", () => {
		const run = quietRuns([P, Q, ...Array(7).fill(P), Q, P], L);
		expect(run.quietWindows).toBe(2);
		expect(run.atS).toBe(0.25);
		expect(run.longestS).toBe(2.25);
		expect(run.longestS).toBeGreaterThan(L.max_quiet_run_s);
	});

	test("a heard window ends a run", () => {
		expect(quietRuns([Q, Q, Q, H, Q, Q, H, H, H, H], L).longestS).toBe(0.75);
	});

	test("r2 does not depend on gain, current past its end is silent", () => {
		const n = Float32Array.from({ length: 800 }, (_, i) => Math.sin(i / 7));
		const v = n.map((x) => x * 0.1).subarray(0, 400);
		const w = speechWindows(n, v, 200, 0);
		expect(w.map((x) => round2(x.r2))).toEqual([1, 1, 0, 0]);
		expect(w[0]?.narration_db).toBeCloseTo(-3.01, 1);
	});

	test("the lag lines the files up", () => {
		const n = Float32Array.from({ length: 4000 }, (_, i) =>
			Math.sin(i / 3 + Math.sin(i / 50)),
		);
		const v = new Float32Array(4200);
		v.set(n, 120);
		expect(bestLag(n, v, 200)).toBe(120);
	});
});

describe("AC-9 audio guard: files", () => {
	const dir = tempDir("fishcutpt.audible.");
	const f = (name: string) => join(dir, name);
	// speech stand-in: a wavering tone gated on 0.8 s, off 0.2 s (pauses between lines), 8 s
	const speech =
		"aevalsrc='0.3*sin(2*PI*(300+200*sin(2*PI*0.7*t))*t)*lt(mod(t\\,1)\\,0.8)':s=48000:d=8";
	const bed = (gain: number) =>
		`aevalsrc='${gain}*sin(2*PI*110*t)*(0.6+0.4*sin(2*PI*2*t))':s=48000:d=8`;
	const make = async (name: string, filter: string) => {
		const r = await sh([
			FFMPEG,
			"-hide_banner",
			"-v",
			"error",
			"-y",
			"-filter_complex",
			filter,
			"-c:a",
			"pcm_s16le",
			f(name),
		]);
		expect(r.stderr).toBe("");
		expect(r.code).toBe(0);
	};
	const check = (current: string) =>
		checkAudibleSpan(f(current), f("narration.wav"), L);

	test("narration cut to 1 s with silence after it fails", async () => {
		await make("narration.wav", speech);
		await make("cut.wav", `${speech},atrim=0:1,apad=whole_dur=8`);
		const r = await check("cut.wav");
		expect(r.ok).toBe(false);
		expect(r.run.atS).toBe(1);
		expect(r.run.longestS).toBeGreaterThan(6);
		expect(r.line).toContain("longest run");
	});

	test("narration cut to 1 s under a bed as loud as the narration fails", async () => {
		await make(
			"cut-bed.wav",
			`${speech},atrim=0:1,apad=whole_dur=8[a];${bed(0.3)}[b];[a][b]amix=inputs=2:normalize=0`,
		);
		const r = await check("cut-bed.wav");
		expect(r.ok).toBe(false);
		expect(r.run.atS).toBe(1);
	});

	test("narration under quiet music passes", async () => {
		await make(
			"mixed.wav",
			`${speech}[a];${bed(0.06)}[b];[a][b]amix=inputs=2:normalize=0`,
		);
		const r = await check("mixed.wav");
		expect(r.run.quietWindows).toBe(0);
		expect(r.ok).toBe(true);
	});

	test("narration 3 dB lower passes", async () => {
		await make("lower.wav", `${speech},volume=-3dB`);
		const r = await check("lower.wav");
		expect(r.ok).toBe(true);
		expect(r.run.quietWindows).toBe(0);
	});

	test("narration 30 ms late passes, the lag finds it", async () => {
		await make("late.wav", `${speech},adelay=30`);
		const r = await check("late.wav");
		expect(r.lagMs).toBe(30);
		expect(r.ok).toBe(true);
	});

	test("silent narration file cannot be judged", async () => {
		await make("silence.wav", "anullsrc=r=48000:cl=mono,atrim=0:4");
		const r = await checkAudibleSpan(f("narration.wav"), f("silence.wav"), L);
		expect(r.ok).toBe(false);
		expect(r.line).toContain("no speech window");
	});
});
