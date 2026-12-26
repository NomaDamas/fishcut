import { describe, expect, test } from "bun:test";
import type { Props, Segment } from "../document/index.ts";
import { audioDocument, RATE, sine } from "../test/fixtures/audio-document.ts";
import {
	integratedLoudness,
	withMeasuredLoudness,
	withRelativeLoudness,
} from "./loudness.ts";
import { Planner } from "./planner.ts";

describe("audio ducking", () => {
	test("lowers only target segments during a narration window", () => {
		const doc = audioDocument([
			{ id: "voice", at_us: 0, duration_us: 4_000_000 },
			{ id: "bgm", at_us: 0, duration_us: 4_000_000 },
		]);
		const planner = new Planner(doc, {
			ducking: {
				target_segment_ids: ["bgm"],
				windows: [
					{
						start_us: 1_000_000,
						end_us: 2_000_000,
						duck_db: -6,
						attack_us: 0,
						release_us: 0,
					},
				],
			},
		});
		const voices = planner.audioBlock(0, RATE * 4, RATE).voices;
		const bgm = voices.filter((voice) => voice.segment_id === "bgm");
		const voice = voices.filter((item) => item.segment_id === "voice");
		const lowered = 10 ** (-6 / 20);

		expect(bgm[0]?.gain_from).toBe(1);
		expect(bgm[1]?.gain_from).toBeCloseTo(lowered, 9);
		expect(
			bgm.some(
				(item) => item.gain_from === lowered && item.gain_to === lowered,
			),
		).toBe(true);
		expect(
			bgm.some((item) => item.gain_from === lowered && item.gain_to === 1),
		).toBe(true);
		expect(
			voice.every((item) => item.gain_from === 1 && item.gain_to === 1),
		).toBe(true);
	});

	test("attack and release ramp the target gain without changing the document", () => {
		const doc = audioDocument([
			{ id: "bgm", at_us: 0, duration_us: 3_000_000 },
		]);
		const planner = new Planner(doc, {
			ducking: {
				target_segment_ids: ["bgm"],
				windows: [
					{
						start_us: 1_000_000,
						end_us: 2_000_000,
						duck_db: -6,
						attack_us: 500_000,
						release_us: 500_000,
					},
				],
			},
		});
		const voices = planner.audioBlock(0, RATE * 3, RATE).voices;
		const bgm = voices.filter((voice) => voice.segment_id === "bgm");

		expect(
			bgm.some((voice) => voice.gain_from > 0.9 && voice.gain_to < 0.9),
		).toBe(true);
		expect(
			bgm.some((voice) => voice.gain_from < 0.6 && voice.gain_to > 0.6),
		).toBe(true);
		expect(planner.document).toBe(doc);
	});

	test("matches BGM loudness to the measured narration before the relative offset", () => {
		const doc = audioDocument([
			{ id: "voice", at_us: 0, duration_us: 4_000_000 },
			{ id: "bgm", at_us: 0, duration_us: 4_000_000, props: { volume: 1 } },
		]);
		const pcm = new Map([
			["voice-pcm", sine(4, 440, 0.5)],
			["bgm-pcm", sine(4, 220, 0.5)],
		]);
		const next = withRelativeLoudness(doc, (id) => pcm.get(id), {
			reference_segment_ids: ["voice"],
			target_segment_ids: ["bgm"],
			bgm_below_voice_db: 14,
			windows: [],
		});
		const bgm = next.tracks
			.flatMap((track) => track.segments)
			.find((s) => s.id === "bgm");
		const voiceLufs = integratedLoudness(
			pcm.get("voice-pcm")?.channels ?? [],
			RATE,
		) as number;
		expect(bgm?.props.loudness_target_lufs).toBeCloseTo(voiceLufs - 14, 6);
	});

	test("measures BGM against the level the narration is brought to, not its raw level (#1391)", () => {
		// 545d8b9d0 (#1391): an explicit narration target takes precedence over every stored source level; the BGM remains the requested distance below it.
		for (const source of [-35, -21, -10]) {
			for (const target of [undefined, -22, -16, -12]) {
				const document = audioDocument([
					{
						id: "voice",
						at_us: 0,
						duration_us: 2_000_000,
						props: {
							loudness_source_lufs: source,
							...(target === undefined ? {} : { loudness_target_lufs: target }),
						},
					},
					{ id: "bgm", at_us: 0, duration_us: 2_000_000, props: { volume: 1 } },
				]);
				for (const gap of [3, 9, 14, 21]) {
					const result = withRelativeLoudness(document, () => undefined, {
						reference_segment_ids: ["voice"],
						target_segment_ids: ["bgm"],
						bgm_below_voice_db: gap,
						windows: [],
					});
					const music = result.tracks
						.flatMap((t) => t.segments)
						.find((s) => s.id === "bgm");
					expect(
						music?.props.loudness_target_lufs,
						JSON.stringify({ source, target, gap }),
					).toBe((target ?? source) - gap);
				}
			}
		}
		const doc = audioDocument([
			{
				id: "voice",
				at_us: 0,
				duration_us: 4_000_000,
				props: { loudness_target_lufs: -16 },
			},
			{ id: "bgm", at_us: 0, duration_us: 4_000_000, props: { volume: 1 } },
		]);
		const pcm = new Map([
			["voice-pcm", sine(4, 440, 0.05)],
			["bgm-pcm", sine(4, 220, 0.5)],
		]);
		const policy = {
			reference_segment_ids: ["voice"],
			target_segment_ids: ["bgm"],
			bgm_below_voice_db: 14,
			windows: [],
		};
		const bgmOf = (d: typeof doc) =>
			d.tracks.flatMap((t) => t.segments).find((s) => s.id === "bgm");
		// raw voice is far below -16, yet the music lies 14 dB under the -16 the voice is raised to
		expect(
			bgmOf(withRelativeLoudness(doc, (id) => pcm.get(id), policy))?.props
				.loudness_target_lufs,
		).toBeCloseTo(-30, 6);
		// a stored measurement stands for the file, so no decoded buffer is needed
		const stored = audioDocument([
			{
				id: "voice",
				at_us: 0,
				duration_us: 4_000_000,
				props: { loudness_source_lufs: -21.4 },
			},
			{ id: "bgm", at_us: 0, duration_us: 4_000_000, props: { volume: 1 } },
		]);
		expect(
			bgmOf(withRelativeLoudness(stored, () => undefined, policy))?.props
				.loudness_target_lufs,
		).toBeCloseTo(-35.4, 6);
	});

	describe("music in several pieces of one file", () => {
		// 4 s of music: a quiet first second, then louder
		const music = sine(4, 220, 0.5);
		for (const channel of music.channels)
			for (let i = 0; i < RATE; i++) channel[i] = (channel[i] as number) * 0.05;
		const pcm = new Map([
			["voice-pcm", sine(4, 440, 0.5)],
			["bgm-pcm", music],
		]);
		const loudness = (from: number, to: number) =>
			integratedLoudness(
				music.channels.map((c) => c.subarray(from * RATE, to * RATE)),
				RATE,
			) as number;

		/** The audio props the pieces are levelled with, laid one after another; `source` is in and out in the file, us. */
		const levelled = (
			...pieces: { source: readonly [number, number]; props?: Props }[]
		) => {
			const length = pieces.reduce((n, p) => n + p.source[1] - p.source[0], 0);
			const doc = audioDocument([
				{ id: "voice", at_us: 0, duration_us: length },
				{ id: "bgm", at_us: 0, duration_us: 4_000_000 },
			]);
			let at_us = 0;
			const laid = (piece: Segment) =>
				pieces.map(({ source: [in_us, out_us], props }, i) => {
					const duration_us = out_us - in_us;
					at_us += duration_us;
					return {
						...piece,
						id: `bgm.${i}`,
						at_us: at_us - duration_us,
						duration_us,
						source: { in_us, out_us },
						props: { ...piece.props, ...props },
					};
				});
			return withMeasuredLoudness(
				withRelativeLoudness(
					{
						...doc,
						tracks: doc.tracks.map((t) => ({
							...t,
							segments: t.segments.flatMap((s) =>
								s.id === "bgm" ? laid(s) : [s],
							),
						})),
					},
					(id) => pcm.get(id),
					{
						reference_segment_ids: ["voice"],
						target_segment_ids: pieces.map((_, i) => `bgm.${i}`),
						bgm_below_voice_db: 14,
						windows: [],
					},
				),
				(id) => pcm.get(id),
			)
				.tracks.flatMap((t) => t.segments)
				.filter((s) => s.id.startsWith("bgm"))
				.map((s) => s.props);
		};

		test("laid again and again it plays at one level, whatever the last piece plays (#2812)", () => {
			// the second time only its first 300 ms (shorter than one 400 ms block, so it has no loudness of its own) or
			// its quiet first second
			for (const last of [300_000, 1_000_000]) {
				const [first, second] = levelled(
					{ source: [0, 4_000_000] },
					{ source: [0, last] },
				);
				expect(first?.loudness_source_lufs).toBeCloseTo(loudness(0, 4), 6);
				expect(second?.loudness_source_lufs).toBe(
					first?.loudness_source_lufs as number,
				);
				expect(second?.loudness_target_lufs).toBe(
					first?.loudness_target_lufs as number,
				);
				// a level a person set on a piece is theirs
				const [, own] = levelled(
					{ source: [0, 4_000_000] },
					{
						source: [0, last],
						props: { loudness_target_lufs: -40, loudness_source_lufs: -12 },
					},
				);
				expect(own?.loudness_target_lufs).toBe(-40);
				expect(own?.loudness_source_lufs).toBe(-12);
			}
		});

		test("cut by hand, each piece keeps a measurement of its own (#2812)", () => {
			const [quiet, loud] = levelled(
				{ source: [0, 1_000_000] },
				{ source: [1_000_000, 4_000_000] },
			);
			expect(quiet?.loudness_source_lufs).toBeCloseTo(loudness(0, 1), 6);
			expect(loud?.loudness_source_lufs).toBeCloseTo(loudness(1, 4), 6);
		});
	});
});
