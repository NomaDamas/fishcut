import { expect, test } from "bun:test";
import { CommandRunner, createDefaultCommands } from "../commands/index.ts";
import type { Keyframe, Segment, VideoDocument } from "../document/index.ts";
import { createDefaultKinds } from "../kinds/index.ts";
import { audioDocument, RATE } from "../test/fixtures/audio-document.ts";
import { mixBlock, type PcmBuffer } from "./audio.ts";
import { Planner } from "./planner.ts";

const edge = 1000;
const source = { in_us: 50000, out_us: 1050000 };
const base = audioDocument([
	{
		id: "clip",
		at_us: edge,
		duration_us: 1000000,
		in_us: source.in_us,
	},
]);
function docWithCurve(
	keys: readonly Keyframe[],
	range = source,
	keepPitch: boolean | null = false,
): VideoDocument {
	return {
		...base,
		tracks: base.tracks.map((t) => ({
			...t,
			segments: t.segments.map((s) => ({
				...s,
				source: range,
				props:
					keepPitch === null ? s.props : { ...s.props, keep_pitch: keepPitch },
				keyframes: { speed: keys },
			})),
		})),
	};
}
const sharp: readonly Keyframe[] = [
	{ at_us: 0, value: 50, interp: "linear" },
	{ at_us: 1000, value: 1, interp: "hold" },
	{ at_us: 999000, value: 1, interp: "linear" },
	{ at_us: 1000000, value: 50, interp: "linear" },
];
function mixed(
	doc: VideoDocument,
	pcm: PcmBuffer,
	from: number,
	to: number,
	block: number,
): Float32Array {
	const planner = new Planner(doc);
	const result = new Float32Array(to - from);
	for (let pos = from; pos < to; pos += block) {
		const plan = planner.audioBlock(pos, Math.min(block, to - pos), RATE);
		result.set(mixBlock(plan, () => pcm, 1)[0] as Float32Array, pos - from);
	}
	return result;
}
const runner = new CommandRunner(createDefaultKinds(), createDefaultCommands());
function split(
	doc: VideoDocument,
	id: string,
	at_us: number,
	new_id: string,
): VideoDocument {
	const result = runner.apply(doc, {
		type: "segment.split",
		params: { segment_id: id, at_us, new_id },
	});
	if (!result.ok) throw Error(JSON.stringify(result.errors));
	return result.doc;
}
function noise(
	range: { in_us: number; out_us: number },
	sample_rate: number,
): PcmBuffer {
	const ch = new Float32Array(sample_rate * 2);
	ch.fill(0.71, 0, Math.ceil((range.in_us * sample_rate) / 1e6));
	ch.fill(-0.87, Math.ceil((range.out_us * sample_rate) / 1e6));
	return { sample_rate, channels: [ch] };
}

test.each([[null], [false]] as const)(
	"the first and last off-grid curve cells stay within the trim with keep_pitch=%s",
	(keepPitch) => {
		const doc = docWithCurve(sharp, source, keepPitch);
		const first = (edge * RATE) / 1e6,
			last = first + RATE;
		const voice = new Planner(doc).audioBlock(0, 128).voices[0];
		expect(voice?.source_us).toBe(source.in_us);
		const divided = split(
			split(doc, "clip", edge + 340, "mid"),
			"mid",
			edge + 999300,
			"last",
		);
		for (const sampleRate of [RATE, 44100]) {
			const outside = noise(source, sampleRate);
			const tone = {
				sample_rate: sampleRate,
				channels: [
					Float32Array.from(
						outside.channels[0] as Float32Array,
						(_, i) => Math.sin(i / 7) * 0.5,
					),
				],
			};
			for (const [a, b] of [
				[first - 2, first + 151],
				[last - 151, last + 2],
			] as const) {
				const expected = mixed(doc, tone, a, b, 257);
				expect(expected.some((x) => x !== 0)).toBe(true);
				for (const block of [17, 128, 257]) {
					expect(mixed(doc, outside, a, b, block).every((x) => x === 0)).toBe(
						true,
					);
					expect(
						mixed(divided, outside, a, b, block).every((x) => x === 0),
					).toBe(true);
					expect(mixed(divided, tone, a, b, block)).toEqual(expected);
				}
			}
		}
	},
);

test("trimmed interpolation taps on fractional PCM sample edges are zero-extended", () => {
	const range = { in_us: 50010, out_us: 300010 };
	const doc = docWithCurve(
		[
			{ at_us: 0, value: 1, interp: "linear" },
			{ at_us: 1000000, value: 1, interp: "linear" },
		],
		range,
	);
	const outside = noise(range, RATE);
	const samples = mixed(doc, outside, 0, 48130, 257);
	expect(samples.every((x) => x === 0)).toBe(true);
});

test.each([[null], [false]] as const)(
	"an inward trim, a disabled sibling and an independent curve each bound the audible window with keep_pitch=%s",
	(keepPitch) => {
		const root = docWithCurve(sharp, source, keepPitch);
		const splitDoc = split(
			split(root, "clip", edge + 1123, "mid"),
			"mid",
			edge + 998810,
			"tail",
		);
		const tr = splitDoc.tracks[0];
		if (!tr) throw Error("missing track");
		const middle = tr.segments.find((s) => s.id === "mid");
		if (!middle?.source) throw Error("missing middle");
		const keep = (segments: readonly Segment[]): VideoDocument => ({
			...splitDoc,
			tracks: [{ ...tr, segments }],
		});
		const neighbors = tr.segments.filter((s) => s !== middle);
		const isolated = keep([middle]);
		const disabled = keep([
			middle,
			...neighbors.map((s) => ({ ...s, disabled: true as const })),
		]);
		const altered = keep([
			middle,
			...neighbors.map((s) => {
				const { source_clock: _clock, ...rest } = s;
				return {
					...rest,
					keyframes: {
						speed: [{ at_us: 0, value: 3, interp: "hold" as const }],
					},
				};
			}),
		]);
		for (const d of [isolated, disabled, altered]) {
			const p = new Planner(d);
			const first = Math.ceil((middle.at_us * RATE) / 1e6),
				last = Math.ceil(((middle.at_us + middle.duration_us) * RATE) / 1e6);
			const outside = noise(middle.source, RATE);
			for (const [a, b] of [
				[first, first + 150],
				[last - 150, last],
			] as const) {
				const window = p
					.audioBlock(a, b - a)
					.voices.find((v) => v.segment_id === "mid")?.source_window;
				expect(window).toEqual(middle.source);
				expect(mixed(d, outside, a, b, 47).every((x) => x === 0)).toBe(true);
			}
		}
	},
);

test("a dense track of split clips resolves the shared window once across many blocks", () => {
	const count = 2048,
		duration = 1000 * count;
	const doc = docWithCurve([{ at_us: 0, value: 1, interp: "hold" }], {
		in_us: 0,
		out_us: duration,
	});
	const tr = doc.tracks[0],
		seed = tr?.segments[0];
	if (!tr || !seed) throw new Error("missing fixture");
	const clock = {
		source: { in_us: 0, out_us: duration },
		duration_us: duration,
		speed: seed.keyframes?.speed,
	};
	let scans = 0;
	const parts = Array.from(
		{ length: count },
		(_, i): Segment => ({
			...seed,
			id: `part-${i}`,
			at_us: i * 1000,
			duration_us: 1000,
			source: { in_us: i * 1000, out_us: (i + 1) * 1000 },
			source_clock: { ...clock, offset_us: i * 1000 },
		}),
	);
	const segments = new Proxy(parts, {
		get(target, key, receiver) {
			if (key === Symbol.iterator) scans++;
			return Reflect.get(target, key, receiver);
		},
	});
	const planner = new Planner({ ...doc, tracks: [{ ...tr, segments }] });
	const before = scans;
	expect(planner.audioBlock(0, 32).voices[0]?.source_window).toEqual(
		clock.source,
	);
	const built = scans;
	expect(built - before).toBeLessThanOrEqual(1);
	for (let i = 1; i < 512; i++) planner.audioBlock(i * 48, 32);
	expect(scans).toBe(built);
});
