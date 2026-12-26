// The remake Proof harness: metric functions on synthetic data, reference fixtures, and wiring with injected runners.
// No tool, daemon or reference media is started.
import { afterAll, describe, expect, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FFMPEG } from "@fishcut/core/ffmpeg";
import { runProof } from "../src/capcut-proof/run.ts";
import type { AnalysisRecord } from "../src/remake-proof/analysis.ts";
import {
	placementChain,
	placementStem,
	speedOf,
} from "../src/remake-proof/audio.ts";
import { ac1, ac3, ac4, pinProblem } from "../src/remake-proof/checks.ts";
import type {
	BuiltRemake,
	RemakeSettings,
	RemakeSummary,
} from "../src/remake-proof/context.ts";
import {
	colourDistance,
	inventoryCuts,
	laggedCorrelation,
	lowBandCorrelation,
	matchTimes,
	normaliseText,
	pearson,
	scoreText,
	textCoverage,
} from "../src/remake-proof/metrics.ts";
import {
	type ManifestRef,
	sha256File,
	verifyRef,
} from "../src/remake-proof/refs.ts";
import { remakeRegistry } from "../src/remake-proof/registry.ts";
import { insertDraft } from "../src/remake-proof/stub.ts";
import { PROVISIONAL } from "../src/remake-proof/thresholds.ts";

const temp = mkdtempSync(join(tmpdir(), "remake-proof-test-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));

const noise = (n: number, seed = 1) => {
	let x = seed;
	return Float32Array.from({ length: n }, () => {
		x = (x * 1664525 + 1013904223) % 4294967296;
		return x / 4294967296 - 0.5;
	});
};

describe("audio correlation", () => {
	test("identical signals correlate to 1 at lag 0", () => {
		const a = noise(2000);
		expect(pearson(a, a)).toBeCloseTo(1, 6);
		const r = laggedCorrelation(a, a, 50);
		expect(r.lag).toBe(0);
		expect(r.corr).toBeCloseTo(1, 6);
	});
	test("a late copy is found at its lag, and a copy outside the window is not", () => {
		const a = noise(4000);
		const late = new Float32Array(4000);
		late.set(a.subarray(0, 4000 - 30), 30);
		const r = laggedCorrelation(a, late, 50);
		expect(r.lag).toBe(30);
		expect(r.corr).toBeGreaterThan(0.95);
		const far = new Float32Array(4000);
		far.set(a.subarray(0, 4000 - 800), 800);
		expect(laggedCorrelation(a, far, 50).corr).toBeLessThan(0.2);
	});
	test("flat or unrelated signals do not correlate", () => {
		expect(pearson(new Float32Array(100), noise(100))).toBe(0);
		expect(Math.abs(pearson(noise(5000, 1), noise(5000, 7)))).toBeLessThan(0.1);
	});
});

describe("low band outside the sound effects", () => {
	const rate = 4000;
	const tone = (hz: number, seconds: number, phase = 0) =>
		Float32Array.from({ length: rate * seconds }, (_, i) =>
			Math.sin(2 * Math.PI * hz * (i / rate) + phase),
		);
	const o = { rate, k: 16, skip: [] as [number, number][], maxLagMs: 50 };
	test("the same music scores high and another music scores low", () => {
		const music = tone(40, 4);
		expect(lowBandCorrelation(music, music, o)).toBeGreaterThan(0.99);
		expect(lowBandCorrelation(music, tone(70, 4), o)).toBeLessThan(0.2);
	});
	test("a loud effect that only one sound has does not count", () => {
		const music = tone(40, 4);
		const withEffect = Float32Array.from(music);
		for (let i = 2 * rate; i < 2.2 * rate; i++) withEffect[i] = 30;
		const plain = lowBandCorrelation(music, withEffect, o);
		const skipped = lowBandCorrelation(music, withEffect, {
			...o,
			skip: [[1.9, 2.3]],
		});
		expect(plain).toBeLessThan(0.5);
		expect(skipped).toBeGreaterThan(0.95);
	});
});

describe("planned audio of a 조각", () => {
	const part = {
		id: "a",
		at_us: 1_500_000,
		duration_us: 10_000_000,
		source_in_us: 30_000_000,
		role: "bgm" as const,
		name: "",
		file: "/x.mp3",
	};
	// 0ccea2fd9 (#1531), 683813d88 (#1462): integer sample offsets are independent of playback speed, volume and fades.
	test("placement starts at the first render-rate sample at or after the requested time for every speed", () => {
		for (const at of [0, 21, 104, 499, 501, 1501, 100_499]) {
			for (const speed of [0.75, 1, 1.25]) {
				for (const volume of [0, 0.5, 1]) {
					const p = {
						...part,
						at_us: at,
						source_out_us: part.source_in_us + part.duration_us * speed,
						volume,
						fade_in_us: 100_000,
						fade_out_us: 500_000,
					};
					const chain = placementChain(p, 0);
					const samples = Math.ceil((at * 48000) / 1e6);
					expect(chain).toContain(`adelay=${samples}S|${samples}S`);
					expect(speedOf(p)).toBe(speed);
					expect(chain.includes("asetrate=")).toBe(speed !== 1);
					expect(chain.includes("volume=")).toBe(volume !== 1);
					if (volume !== 1) expect(chain).toContain(`volume=${volume}`);
					expect(chain).toContain("afade=t=in:st=0:d=0.1");
					expect(chain).toContain("afade=t=out:st=9.5:d=0.5");
				}
			}
		}
	});
	// 05125fa89, 752bc3a7d (#1444): the mix bounds both duration and samples before the runner starts, using the pinned ffmpeg.
	test("every finite placement mix supplies both output limits to the pinned program", async () => {
		for (const seconds of [0.01, 0.125, 0.75, 1.001, 12.5]) {
			const output = join(temp, `bounded-${seconds}.f32`);
			let calls = 0;
			await placementStem(
				{
					run: async (cmd) => {
						calls++;
						expect(cmd[0]).toBe(FFMPEG);
						expect(cmd[cmd.indexOf("-t") + 1]).toBe(String(seconds));
						expect(cmd[cmd.indexOf("-frames:a") + 1]).toBe(
							String(Math.round(seconds * 4000)),
						);
						writeFileSync(output, new Uint8Array(4));
						return { code: 0, stdout: "", stderr: "", timedOut: false, ms: 0 };
					},
					env: { PATH: "/unused" },
					cwd: temp,
				},
				[part],
				output,
				seconds,
			);
			expect(calls).toBe(1);
		}
	});
	test("the speed is the source length over the length", () => {
		expect(speedOf(part)).toBe(1);
		expect(speedOf({ ...part, source_out_us: 39_000_000 })).toBeCloseTo(0.9);
	});
	test("a part at speed 1 is only cut and delayed", () => {
		const f = placementChain(part, 0);
		expect(f).toContain("atrim=start=30:duration=10");
		expect(f).toContain("aresample=48000,adelay=72000S|72000S,aresample=4000");
		expect(f).not.toContain("asetrate");
		expect(f).not.toContain("volume=");
		expect(f).not.toContain("afade");
	});
	test("a slowed part reads speed times its length of source and resamples", () => {
		const f = placementChain(
			{
				...part,
				source_out_us: 39_000_000,
				volume: 0.228,
				fade_in_us: 750_000,
				fade_out_us: 2_000_000,
			},
			2,
		);
		expect(f).toContain("[2:a]atrim=start=30:duration=9");
		expect(f).toContain("asetrate=43200");
		expect(f).toContain("volume=0.228");
		expect(f).toContain("afade=t=in:st=0:d=0.75");
		expect(f).toContain("afade=t=out:st=8:d=2");
		expect(f.endsWith("[a2]")).toBe(true);
	});
});

describe("planned audio of overlapping sounds (#1531)", () => {
	test("a start is placed to the sample, not to the millisecond", async () => {
		// Two copies of a 1 kHz tone 0.5 ms apart are in antiphase and cancel; a whole-ms delay (1 ms) would put them
		// in phase and double the tone, which is how R2's overlapping dings fell out of step with the render.
		const tone = join(temp, "tone-1k.wav");
		const made = Bun.spawnSync([
			FFMPEG,
			"-v",
			"error",
			"-y",
			"-f",
			"lavfi",
			"-i",
			"sine=frequency=1000:duration=1:sample_rate=48000",
			tone,
		]);
		expect(made.exitCode).toBe(0);
		const io = {
			run: async (cmd: readonly string[]) => {
				const r = Bun.spawnSync([...cmd]);
				return {
					code: r.exitCode,
					stdout: r.stdout.toString(),
					stderr: r.stderr.toString(),
					timedOut: false,
					ms: 0,
				};
			},
			env: {},
			cwd: temp,
		};
		const part = (at_us: number) => ({
			id: String(at_us),
			at_us,
			duration_us: 1_000_000,
			source_in_us: 0,
			role: "sfx" as const,
			name: "",
			file: tone,
		});
		const rms = (a: Float32Array, from: number, to: number) => {
			let q = 0;
			for (let i = from; i < to; i++) q += (a[i] as number) ** 2;
			return Math.sqrt(q / (to - from));
		};
		const one = await placementStem(
			io,
			[part(100_000)],
			join(temp, "one.f32"),
			2,
		);
		const two = await placementStem(
			io,
			[part(100_000), part(100_500)],
			join(temp, "two.f32"),
			2,
		);
		const span: [number, number] = [4000 * 0.3, 4000 * 1];
		expect(rms(one, ...span)).toBeGreaterThan(0.05);
		expect(rms(two, ...span)).toBeLessThan(0.01);
	});
});

describe("planned audio of a 44.1 kHz source (#1531)", () => {
	test("the start is in seconds whatever the source rate", async () => {
		const tone = join(temp, "tone-44k.wav");
		const made = Bun.spawnSync([
			FFMPEG,
			"-v",
			"error",
			"-y",
			"-f",
			"lavfi",
			"-i",
			"sine=frequency=1000:duration=1:sample_rate=44100",
			tone,
		]);
		expect(made.exitCode).toBe(0);
		const io = {
			run: async (cmd: readonly string[]) => {
				const r = Bun.spawnSync([...cmd]);
				return {
					code: r.exitCode,
					stdout: r.stdout.toString(),
					stderr: r.stderr.toString(),
					timedOut: false,
					ms: 0,
				};
			},
			env: {},
			cwd: temp,
		};
		const heard = await placementStem(
			io,
			[
				{
					id: "a",
					at_us: 1_000_000,
					duration_us: 1_000_000,
					source_in_us: 0,
					role: "sfx" as const,
					name: "",
					file: tone,
				},
			],
			join(temp, "44k.f32"),
			3,
		);
		const rms = (from: number, to: number) => {
			let q = 0;
			for (let i = from * 4000; i < to * 4000; i++)
				q += (heard[i] as number) ** 2;
			return Math.sqrt(q / ((to - from) * 4000));
		};
		expect(rms(0, 0.98)).toBeLessThan(0.005);
		expect(rms(1.1, 1.9)).toBeGreaterThan(0.05);
	});
});

describe("sound effect matching", () => {
	test("one to one within the tolerance; a shifted event is missing", () => {
		const ok = matchTimes([100_000, 500_000], [110_000, 490_000], 50_000);
		expect(ok.missing).toEqual([]);
		expect(ok.extra).toEqual([]);
		expect(ok.maxErrorUs).toBe(10_000);
		const shifted = matchTimes([100_000, 500_000], [110_000, 700_000], 50_000);
		expect(shifted.missing).toEqual([1]);
		expect(shifted.extra).toEqual([1]);
	});
	test("a single placed sound cannot serve two events", () => {
		const m = matchTimes([100_000, 120_000], [110_000], 50_000);
		expect(m.matches).toHaveLength(1);
		expect(m.missing).toHaveLength(1);
	});
	test("no events is not a pass by itself (the caller requires events > 0)", () => {
		expect(matchTimes([], [1], 50_000).matches).toHaveLength(0);
	});
});

describe("text scoring", () => {
	const tol = { frame_us: 33_333, frames: 1, position: 0.05, colour: 12 };
	const cap = {
		start_us: 1_000_000,
		end_us: 2_000_000,
		text: "you can ask/the flowers",
		centre: { x: 0.3, y: 0.5 },
		fill: "#f6f0f0",
		stroke: null,
		anim_in: "type-on",
	};
	const good = {
		at_us: 1_010_000,
		duration_us: 1_000_000,
		text: "you can ask\nthe flowers",
		x: -0.4,
		y: 0,
		colour: "#f6f0f0",
		stroke_width: 0,
		anim_in: "rise",
	};
	test("a matching text 조각 passes every criterion", () => {
		const s = scoreText([cap], [good], tol);
		expect([
			s.matched,
			s.time_ok,
			s.position_ok,
			s.colour_ok,
			s.anim_ok,
		]).toEqual([1, 1, 1, 1, 1]);
	});
	test("each broken property fails its own criterion", () => {
		expect(scoreText([cap], [], tol).matched).toBe(0);
		expect(scoreText([cap], [{ ...good, at_us: 1_100_000 }], tol).time_ok).toBe(
			0,
		);
		expect(scoreText([cap], [{ ...good, x: 0.5 }], tol).position_ok).toBe(0);
		expect(
			scoreText([cap], [{ ...good, colour: "#ff0000" }], tol).colour_ok,
		).toBe(0);
		expect(scoreText([cap], [{ ...good, anim_in: null }], tol).anim_ok).toBe(0);
		expect(
			scoreText([{ ...cap, stroke: "#000000" }], [good], tol).stroke_ok,
		).toBe(0);
	});
	test("a caption without a box, colour or animation checks nothing for them", () => {
		const s = scoreText(
			[{ ...cap, centre: null, fill: null, anim_in: null }],
			[good],
			tol,
		);
		expect([s.position_checked, s.colour_checked, s.anim_checked]).toEqual([
			0, 0, 0,
		]);
	});
	test("every OCR reading is in one text 조각 or dropped with a reason (#1488)", () => {
		const ids = ["t1", "t2", "t3", "t4"];
		const texts = [{ caption_id: "t1", caption_ids: ["t1", "t2"] }];
		const ok = textCoverage(ids, texts, [
			{
				what: "text",
				id: "t3",
				reason: "noise: 1 letters or digits (under 3)",
			},
			{ what: "text", id: "t4", reason: "in the footage: tilted 12 degrees" },
		]);
		expect([ok.readings, ok.in_texts, ok.dropped]).toEqual([4, 2, 2]);
		expect([ok.unaccounted, ok.twice]).toEqual([[], []]);
		// a reading dropped without a reason, or another kind of skip, is lost
		const lost = textCoverage(ids, texts, [
			{ what: "text", id: "t3", reason: " " },
			{ what: "sfx", id: "t4", reason: "no sound" },
		]);
		expect(lost.unaccounted).toEqual(["t3", "t4"]);
		// held and dropped at once
		const twice = textCoverage(["t1", "t2"], texts, [
			{ what: "text", id: "t2", reason: "noise" },
		]);
		expect(twice.twice).toEqual(["t2"]);
		// an old summary without caption_ids holds only the first reading
		expect(
			textCoverage(["t1", "t2"], [{ caption_id: "t1" }], []).unaccounted,
		).toEqual(["t2"]);
	});
	test("helpers", () => {
		expect(normaliseText("A b/C")).toBe("abc");
		expect(colourDistance("#000000", "#000000")).toBe(0);
		expect(colourDistance("#000000", "nope")).toBe(Number.POSITIVE_INFINITY);
	});
});

describe("clip inventory", () => {
	test("a cut is wrong when its method differs from the rule's or it says no reason; anything else is a placeholder", () => {
		const inv = inventoryCuts([
			{ index: 1, method: "previz", expected: "previz", explained: true },
			{ index: 2, method: "harness", expected: "harness", explained: true },
			{ index: 3, method: "harness", expected: "previz", explained: true },
			{ index: 4, method: "stub", expected: "harness", explained: true },
			// a method file's choice: either method, as long as it says why
			{ index: 5, method: "previz", expected: null, explained: true },
			{ index: 6, method: "harness", expected: null, explained: false },
		]);
		expect(inv.placeholders).toEqual([4]);
		expect(inv.wrong_method).toEqual([3, 6]);
		expect(inv.counts).toEqual({ previz: 2, harness: 3, stub: 1 });
	});
});

describe("reference fixtures", () => {
	const file = join(temp, "r1", "download.mp4");
	mkdirSync(join(temp, "r1"), { recursive: true });
	writeFileSync(file, "pretend video");
	const ref: ManifestRef = {
		id: "R1",
		file: "r1/download.mp4",
		sha256: sha256File(file),
		duration_s: 1,
		width: 1,
		height: 1,
		fps: 30,
	};
	test("a matching file is used; a missing or changed one is a clear problem", () => {
		expect(verifyRef(ref, temp).ok).toBe(true);
		const missing = verifyRef({ ...ref, file: "r9/none.mp4" }, temp);
		expect(missing.ok).toBe(false);
		expect(!missing.ok && missing.problem).toContain("FISHCUT_REMAKE_REFS_DIR");
		const changed = verifyRef({ ...ref, sha256: "0".repeat(64) }, temp);
		expect(!changed.ok && changed.problem).toContain("sha256 differs");
	});
});

// ---- wiring ---------------------------------------------------------------------------------------------------

const record = {
	schema: "fishcut.analysis-record",
	source: { duration_us: 3_000_000, width: 576, height: 1024, fps: 30 },
	shots: [
		{ production: { kind: "live_action" } },
		{ production: { kind: "cg_3d" } },
	],
	captions: [
		{
			start_us: 500_000,
			end_us: 1_500_000,
			text: "hi",
			bbox: { x: 0.4, y: 0.4, w: 0.2, h: 0.2 },
			style: { fill: "#ffffff", stroke: null },
			anim_in: null,
		},
	],
	sfx: [{ at_us: 100_000, duration_us: 100_000, type: "pop" }],
	music: { segments: [{ start_us: 0, end_us: 3_000_000 }] },
} as unknown as AnalysisRecord;

const summary = (method: string): RemakeSummary => ({
	schema: "fishcut.remake-summary",
	remake: "stub",
	reference: "R1",
	bgm: [],
	sfx: [],
	cuts: [
		{ index: 1, start_us: 0, end_us: 1, method },
		{ index: 2, start_us: 1, end_us: 2, method: "harness" },
	],
});

const built = (method: string): BuiltRemake => ({
	ref: {
		id: "R1",
		file: "x",
		sha256: "",
		duration_s: 3,
		width: 576,
		height: 1024,
		fps: 30,
	},
	media: "x",
	analysis: { record, from: "test", bundle: undefined },
	draft: join(temp, "fishcut-test-remake-r1-run"),
	summary: summary(method),
	dir: temp,
});

const ok = async () => ({
	code: 0,
	stdout: "",
	stderr: "",
	timedOut: false,
	ms: 1,
});
const settings = (
	over: Partial<RemakeSettings> & { method?: string } = {},
): RemakeSettings => ({
	root: temp,
	runDir: temp,
	run: ok,
	env: {},
	refsDir: temp,
	refs: [
		{
			id: "R1",
			file: "x",
			sha256: "",
			duration_s: 3,
			width: 576,
			height: 1024,
			fps: 30,
		},
	],
	stub: true,
	calibrate: false,
	skipProof: true,
	thresholdsFile: join(temp, "none", "thresholds.json"),
	heavy: [],
	build: async () => built(over.method ?? "harness"),
	...over,
});

describe("proof wiring", () => {
	test("AC-4 passes with harness and previz cuts, fails on a stub placeholder and says so", async () => {
		const good = await ac4(settings({ method: "previz" }))({} as never);
		expect(good.pass).toBe(true);
		expect(good.summary).toContain("remake=stub");
		const bad = await ac4(settings({ method: "stub" }))({} as never);
		expect(bad.pass).toBe(false);
		expect(bad.summary).toContain("1 placeholder clips");
	});
	test("AC-4 judges the method by the remake rule and its decider, not the raw production.kind (#1441)", async () => {
		const shots = [
			// 판독 said live action although the first guess was cg_3d: previz by review
			{
				production: { kind: "live_action", origin: null, decided_by: "agent" },
			},
			// no kind known: previz by default (treated as footage)
			{ production: { kind: null, origin: null, decided_by: null } },
			// a person's method file put this cg_3d cut on previz
			{
				production: {
					kind: "cg_3d",
					origin: null,
					decided_by: "deterministic",
				},
			},
		];
		const run = (
			cuts: RemakeSummary["cuts"],
		): ReturnType<ReturnType<typeof ac4>> =>
			ac4(
				settings({
					build: async () => ({
						...built("previz"),
						analysis: {
							record: { ...record, shots } as unknown as AnalysisRecord,
							from: "test",
							bundle: undefined,
						},
						summary: { ...summary("previz"), cuts },
					}),
				}),
			)({} as never);
		const cut = (
			index: number,
			method: string,
			decided_by: string,
			reason = "why",
		) => ({
			index,
			start_us: index - 1,
			end_us: index,
			method,
			filled: true,
			decided_by,
			reason,
		});
		const good = await run([
			cut(1, "previz", "review"),
			cut(2, "previz", "default"),
			cut(3, "previz", "method-file"),
		]);
		expect(good.pass, good.summary).toBe(true);
		// 425291ba9 (#1441): every explicit method choice needs its own reason; automatic and reviewed shots must agree with their own decider.
		for (const manual of ["previz", "harness"]) {
			for (const reason of ["", "editor selected this method"]) {
				for (const reviewed of ["default", "review"]) {
					for (const automatic of ["harness", "previz"]) {
						const report = await run([
							cut(1, "previz", reviewed),
							cut(2, automatic, "default"),
							cut(3, manual, "method-file", reason),
						]);
						const wrongChoices =
							Number(reviewed !== "review") +
							Number(automatic !== "previz") +
							Number(!reason);
						expect(report.pass).toBe(wrongChoices === 0);
						if (wrongChoices)
							expect(report.summary).toContain(
								`${wrongChoices} cuts use a method the remake rule`,
							);
					}
				}
			}
		}
		// the old raw-kind rule would have called cut 2 and cut 3 wrong (null and cg_3d meant harness)
		const wrong = await run([
			cut(1, "harness", "review"),
			cut(2, "harness", "review"),
			cut(3, "previz", "method-file", ""),
		]);
		expect(wrong.pass).toBe(false);
		expect(wrong.summary).toContain("3 cuts use a method the remake rule");
		// an unfilled cut stays a placeholder whatever its method
		const unfilled = await run([
			{ ...cut(1, "previz", "review"), filled: false },
			cut(2, "previz", "default"),
			cut(3, "previz", "method-file"),
		]);
		expect(unfilled.pass).toBe(false);
		expect(unfilled.summary).toContain("1 placeholder clips");
	});
	test("AC-4 applies the summary's detector evidence to a cg_3d cut the transcode left in doubt (#1461)", async () => {
		const shots = [
			{
				production: {
					kind: "cg_3d",
					origin: "rendered",
					decided_by: "deterministic",
					noise_erased: true,
				},
			},
		];
		const run = (cuts: RemakeSummary["cuts"]) =>
			ac4(
				settings({
					build: async () => ({
						...built("previz"),
						analysis: {
							record: { ...record, shots } as unknown as AnalysisRecord,
							from: "test",
							bundle: undefined,
						},
						summary: { ...summary("previz"), cuts },
					}),
				}),
			)({} as never);
		const cut = (method: string, evidence: unknown) => ({
			index: 1,
			start_us: 0,
			end_us: 1,
			method,
			filled: true,
			decided_by: "evidence",
			reason: "why",
			evidence: evidence as never,
		});
		const desk = {
			person: "none",
			person_conf: null,
			hands: 1,
			hand_conf: 0.7,
			objects: 3,
			object_conf: 0.9,
			kinds: ["laptop"],
			detector: "rtdetr",
		};
		expect((await run([cut("previz", desk)])).pass).toBe(true);
		// harness for a desk the detector saw is wrong; previz with no evidence recorded proves nothing
		expect((await run([cut("harness", desk)])).pass).toBe(false);
		const none = await run([cut("previz", null)]);
		expect(none.pass).toBe(false);
		expect(none.summary).toContain("no detector evidence");
	});
	test("AC-2 and AC-3 fail with a missing thresholds file, never pass", async () => {
		const r = await ac3(settings())({} as never);
		expect(r.pass).toBe(false);
		expect(r.summary).toContain("thresholds.json is missing");
	});
	test("a build problem (missing media) is the item's FAIL line", async () => {
		const r = await ac4(
			settings({
				build: async () => ({ problem: "R1 media missing: /nowhere" }),
			}),
		)({} as never);
		expect(r.pass).toBe(false);
		expect(r.summary).toContain("R1 media missing");
	});
	test("AC-1 reads show and the import through the runner and compares the write-back", async () => {
		const show = (segments: number) =>
			JSON.stringify({
				name: "d",
				canvas: { width: 576, height: 1024, fps: { num: 30, den: 1 } },
				tracks: [
					{
						type: "visual",
						segments: Array.from({ length: segments }, (_, i) => ({
							id: `t${i}`,
							kind: "text",
							at_us: 0,
							duration_us: 1,
							props: { x: 0, y: 0 },
							text: "hi",
						})),
					},
				],
			});
		const make = (writeBackSegments: number) =>
			(async (command: readonly string[]) => {
				const verb = command[2];
				if (verb === "show")
					return {
						code: 0,
						stdout: show(
							command[3]?.endsWith("roundtrip") ? writeBackSegments : 1,
						),
						stderr: "",
						timedOut: false,
						ms: 1,
					};
				if (verb === "import") {
					const out = command[command.indexOf("--out") + 1] as string;
					mkdirSync(out, { recursive: true });
					writeFileSync(
						join(out, "document.json"),
						JSON.stringify({
							assets: [
								{
									id: "a",
									kind: "text",
									props: { text: "hi", color: "#ffffff", stroke_width: 0 },
								},
							],
							tracks: [{ segments: [{ id: "t0", asset_id: "a" }] }],
						}),
					);
					return {
						code: 0,
						stdout: JSON.stringify({ segments: 1, byKind: { text: 1 } }),
						stderr: "",
						timedOut: false,
						ms: 1,
					};
				}
				return { code: 0, stdout: "{}", stderr: "", timedOut: false, ms: 1 };
			}) as RemakeSettings["run"];
		const same = await ac1(settings({ run: make(1) }))({} as never);
		expect(same.pass).toBe(true);
		expect(same.summary).toContain("reimport=same");
		const differs = await ac1(settings({ run: make(2) }))({} as never);
		expect(differs.pass).toBe(false);
		expect(differs.summary).toContain("re-import differs");
	});
	test("the report folder follows the dir name and the stamp name; one file per item", async () => {
		const report = await runProof({
			root: temp,
			only: [4],
			registry: remakeRegistry(settings({ method: "previz" })),
			dirName: ".remake-proof",
			stampName: "20260101T000000Z",
		});
		expect(report.run_dir).toBe(
			join(temp, ".remake-proof", "20260101T000000Z"),
		);
		expect(existsSync(join(report.run_dir, "report.json"))).toBe(true);
		expect(existsSync(join(report.run_dir, "ac-4.json"))).toBe(true);
		expect(report.results[0]?.line).toStartWith("PASS AC-4 remake=stub");
	});
	test("the stub puts the draft after the two command words", () => {
		expect(insertDraft(["text", "add", "--text=x"], "/d")).toEqual([
			"text",
			"add",
			"/d",
			"--text=x",
		]);
		expect(PROVISIONAL.sfx_tol_ms).toBe(50);
	});

	test("a command draft needs its original-song audio pinned; a stub needs none", () => {
		expect(
			pinProblem(settings({ stub: true }), built("harness")),
		).toBeUndefined();
		const b = built("harness");
		const file = join(temp, "song.wav");
		writeFileSync(file, "song");
		const withSong = {
			...b,
			summary: {
				...b.summary,
				remake: "command" as const,
				bgm: [{ file, at_us: 0, source: "s", license: "l", score: 1 }],
			},
		};
		expect(
			pinProblem(settings({ stub: false, root: temp }), withSong),
		).toContain("not pinned");
	});
});
