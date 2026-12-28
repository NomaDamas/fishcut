import { expect, test } from "bun:test";
import type { VideoDocument } from "../document/index.ts";
import { audioDocument, RATE } from "../test/fixtures/audio-document.ts";
import { Planner } from "./planner.ts";
import * as speed from "./speed.ts";

function fixture(duration = 2_000_000, curved = true): VideoDocument {
	const d = audioDocument([{ id: "a", at_us: 11, duration_us: duration }]);
	return {
		...d,
		tracks: d.tracks.map((t) => ({
			...t,
			segments: t.segments.map((s) => ({
				...s,
				...(curved
					? {
							keyframes: {
								speed: [
									{ at_us: 0, value: 0.5, interp: "linear" as const },
									{ at_us: duration, value: 1.5, interp: "linear" as const },
								],
							},
						}
					: {}),
			})),
		})),
	};
}
function activity(p: Planner, start: number, length: number) {
	return p.audioActivity(start, length);
}
test("hour-long speed curve activity is bounded by gain bends, not the sample grid", () => {
	const p = new Planner(fixture(3_600_000_000));
	expect(activity(p, 0, 3_600 * RATE + 1)).toEqual([
		{ segment_id: "a", from: 1, to: 3_600 * RATE + 1 },
	]);
});
test("activity follows hold, fades, sample boundaries and the clipped block origin", () => {
	const d = fixture();
	const doc = {
		...d,
		tracks: d.tracks.map((t) => ({
			...t,
			segments: t.segments.map((s) => ({
				...s,
				props: { ...s.props, fade_in_us: 500_000, fade_out_us: 500_000 },
				keyframes: {
					...s.keyframes,
					volume: [
						{ at_us: 0, value: 0, interp: "hold" as const },
						{ at_us: 1_000_000, value: 1, interp: "hold" as const },
					],
				},
			})),
		})),
	};
	const p = new Planner(doc);
	const spans = activity(p, 24_000, 72_001);
	expect(spans).toEqual([
		{ segment_id: "a", from: 24_001, to: 48_001 },
		{ segment_id: "a", from: 48_001, to: 72_001 },
	]);
	// Rendering retains the fine speed pieces; metadata never exposes an approximate voice.
	expect(p.audioBlock(24_000, 72_001).voices.length).toBeGreaterThan(100);
	for (const s of spans)
		expect(Object.keys(s).sort()).toEqual(["from", "segment_id", "to"]);
});
test("activity uses the same silent and disabled exclusions as mixing", () => {
	for (const change of ["muted", "disabled", "volume"]) {
		const d = fixture();
		const doc = {
			...d,
			tracks: d.tracks.map((t) => ({
				...t,
				muted: change === "muted",
				segments: t.segments.map((s) => ({
					...s,
					disabled: change === "disabled" ? (true as const) : undefined,
					props: { ...s.props, volume: change === "volume" ? 0 : 1 },
				})),
			})),
		};
		const p = new Planner(doc);
		expect(activity(p, 0, RATE * 3)).toEqual([]);
		expect(p.audioBlock(0, RATE * 3).voices).toEqual([]);
	}
});
test("source-time inverse preserves the linear mapping and roundtrips curved boundaries", () => {
	const inverse = speed.localTimeAtSource;
	for (const curved of [false, true]) {
		const s = fixture(2_000_000, curved).tracks[0]?.segments[0];
		if (!s) throw Error("fixture");
		for (const t of [
			0, 1, 20.833333333, 100_000, 1_049_000, 1_999_999, 2_000_000,
		])
			expect(
				Math.abs(inverse(s, speed.sourceTimeExact(s, t)) - t),
			).toBeLessThan(0.001);
		expect(inverse(s, -1)).toBe(0);
		expect(inverse(s, 3_000_000)).toBe(s.duration_us);
	}
});

// #1188, 48c09547b. A linear-ramp speed v(t)=a+(b-a)t/D has a known integral, normalized to the source length.
test("subtitle source instants map back to their timeline positions under generated speed ramps", () => {
	for (const duration of [1_000_000, 2_000_000, 5_000_000]) {
		const base = fixture(duration).tracks[0]?.segments[0];
		if (!base) throw new Error("missing segment");
		for (const first of [0.5, 1, 2]) {
			for (const last of [0.5, 1.5, 3]) {
				const sourceIn = 122_345;
				const sourceLength = Math.round((duration * (first + last)) / 2);
				const segment = {
					...base,
					source: { in_us: sourceIn, out_us: sourceIn + sourceLength },
					keyframes: {
						speed: [
							{ at_us: 0, value: first, interp: "linear" as const },
							{ at_us: duration, value: last, interp: "linear" as const },
						],
					},
				};
				for (let tick = 0; tick <= 12; tick++) {
					const t = (duration * tick) / 12;
					const source =
						sourceIn + first * t + ((last - first) * t * t) / (2 * duration);
					expect(
						Math.abs(speed.localTimeAtSource(segment, source) - t),
						JSON.stringify({ duration, first, last, t }),
					).toBeLessThan(1_000_000 / RATE); // Within one audio sample of the analytic integral.
				}
			}
		}
	}
});

test("curve inverse agrees with an independent integral and linear sources keep exact arithmetic", () => {
	const curved = fixture().tracks[0]?.segments[0];
	if (!curved) throw Error("fixture");
	// v(t)=0.5+0.5t => source(t)=0.5t+0.25t² for seconds t in [0,2].
	for (const sourceSeconds of [0.8, 0.9]) {
		const expected = (Math.sqrt(1 + 4 * sourceSeconds) - 1) * 1e6;
		expect(
			Math.abs(speed.localTimeAtSource(curved, sourceSeconds * 1e6) - expected),
		).toBeLessThan(1);
	}
	const linear = {
		...curved,
		keyframes: undefined,
		source: { in_us: 100_000, out_us: 3_000_000 },
	};
	for (const source of [100_000, 123_457, 800_000, 2_999_999])
		expect(speed.localTimeAtSource(linear, source)).toBe(
			(source - 100_000) / ((3_000_000 - 100_000) / linear.duration_us),
		);
});

test("metadata stays coarse while the 120-second curve mix follows its finer sample grid", () => {
	const d = fixture(120_000_000);
	const doc = {
		...d,
		tracks: d.tracks.map((t) => ({
			...t,
			segments: t.segments.map((s) => ({ ...s, at_us: 0 })),
		})),
	};
	const p = new Planner(doc);
	expect(p.audioActivity(0, 120 * RATE)).toEqual([
		{ segment_id: "a", from: 0, to: 120 * RATE },
	]);
	expect(p.audioBlock(0, 120 * RATE).voices).toHaveLength((120 * RATE) / 128);
});
