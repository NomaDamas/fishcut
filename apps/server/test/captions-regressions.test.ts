import { describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import {
	type CommandInput,
	CommandRunner,
	createDefaultCommands,
} from "@fishcut/core/commands";
import type { VideoDocument } from "@fishcut/core/document";
import type { Json } from "@fishcut/core/kernel";
import {
	ModelCatalog,
	ProviderRegistry,
	type ProviderSet,
} from "@fishcut/core/providers";
import { FakeTranslateProvider } from "../../../packages/core/providers/test/fake-translate.ts";
import {
	kinds,
	sampleDocument,
} from "../../../packages/core/test/fixtures/sample-document.ts";
import {
	captionsGenerateJob,
	captionsTranslateJob,
} from "../src/captions-jobs.ts";
import { captionsTranslateWorker } from "../src/captions-work.ts";
import type { Job } from "../src/jobs.ts";
import type { Project } from "../src/project.ts";

const runner = new CommandRunner(kinds, createDefaultCommands());
const dir = resolve(import.meta.dir, "..");
const file = resolve(dir, "README.md"); // Existence only: fake provider, no media decoding.
const providers = {
	catalog: { pick: () => ({ id: "fake", served_by: "fake" }) },
	registry: { require: () => {} },
} as unknown as ProviderSet;
function edit(
	doc: VideoDocument,
	type: string,
	params: { [key: string]: Json },
): VideoDocument {
	const result = runner.apply(doc, { type, params });
	if (!result.ok) throw Error(JSON.stringify(result.errors));
	return result.doc;
}
function project(doc: VideoDocument) {
	const state = {
		doc,
		dir,
		edits: 0,
		apply({ commands }: { commands: CommandInput }) {
			const result = runner.apply(state.doc, commands);
			if (result.ok) {
				state.doc = result.doc;
				state.edits++;
			}
			return result;
		},
	};
	return { state, target: state as unknown as Project };
}
test("caption validation reports the requested or document language when no default model exists", () => {
	const { target } = project({ ...sampleDocument(), language: "en" });
	const job = captionsGenerateJob({
		catalog: new ModelCatalog(),
		registry: new ProviderRegistry(),
	});
	const prepare = (params: Record<string, Json>) =>
		job.prepare(target, params, { local: true });
	expect(() => prepare({})).toThrow("no default alignment model for en");
	expect(() => prepare({ language: "ko" })).toThrow(
		"no default alignment model for ko",
	);
	expect(() => prepare({ model: 1, unexpected: true })).toThrow(
		'unknown param "unexpected"',
	);
});

function videoDoc(): VideoDocument {
	const base = sampleDocument();
	const asset = base.assets.find((a) => a.id === "asset_clip");
	const track = base.tracks[0];
	const segment = track?.segments[0];
	if (!asset?.source || !track || !segment)
		throw Error("missing fixture video");
	return {
		...base,
		slots: [],
		assets: [{ ...asset, source: { ...asset.source, path: "README.md" } }],
		tracks: [
			{
				...track,
				segments: [{ ...segment, source: { in_us: 0, out_us: 2_000_000 } }],
			},
		],
	};
}
const params = { model: "fake" };
const request = { local: true };
const heard = {
	heard: [
		{ file, words: [{ text: "hello", start_us: 100_000, end_us: 500_000 }] },
	],
};
function captionTexts(doc: VideoDocument) {
	return doc.tracks
		.filter((t) => t.name === "자막")
		.flatMap((t) => t.segments)
		.map((s) => doc.assets.find((a) => a.id === s.asset_id)?.props.text);
}
describe("automatic captions use the audible timeline", () => {
	// f2e0cabc0, 9ed283a3e (#1716): correct the onset on the source file before subtracting the trim and adding its timeline placement.
	test("measured and unmeasured pauses land on the correct caption frame after source trims and timeline moves", () => {
		const d = videoDoc();
		const track = d.tracks[0];
		const segment = track?.segments[0];
		if (!track || !segment) throw Error("missing fixture segment");
		const pauseEnd = 1_000_000;
		for (const trim of [0, 400_000]) {
			for (const placement of [0, 3_200_000]) {
				for (const delta of [-240_000, -200_000, 40_000, 200_000, 240_000]) {
					for (const measured of [false, true]) {
						const doc = {
							...d,
							canvas: { ...d.canvas, fps: { num: 25, den: 1 } },
							tracks: [
								{
									...track,
									segments: [
										{
											...segment,
											at_us: placement,
											duration_us: 2_000_000,
											source: { in_us: trim, out_us: trim + 2_000_000 },
										},
									],
								},
							],
						};
						const p = project(doc);
						const from = pauseEnd + delta;
						const result = captionsGenerateJob(providers)
							.prepare(p.target, params, request)
							.finish(
								p.target,
								{
									heard: [
										{
											file,
											words: [
												{ text: "word", start_us: from, end_us: 1_600_000 },
											],
											...(measured
												? { pauses: [{ start_us: 600_000, end_us: pauseEnd }] }
												: {}),
										},
									],
								},
								{} as Job,
							);
						const moves = measured && Math.abs(delta) <= 200_000;
						const cue = p.state.doc.tracks.find((t) => t.name === "자막")
							?.segments[0];
						const expectedStart = placement + (moves ? pauseEnd : from) - trim;
						expect(cue?.at_us).toBe(expectedStart);
						expect(cue?.duration_us).toBe(
							placement + 1_600_000 - trim - expectedStart,
						);
						expect(result).toMatchObject({
							heard_words: 1,
							starts_moved: Number(moves),
							pauses_measured: Number(measured),
						});
					}
				}
			}
		}
	});

	test.each(["disabled", "volume"])(
		"%s source alone is nothing_to_hear",
		(mode) => {
			let doc = videoDoc();
			doc =
				mode === "disabled"
					? edit(doc, "segment.set_disabled", {
							segment_id: "seg_clip_a",
							disabled: true,
						})
					: edit(doc, "segment.set_audio", {
							segment_id: "seg_clip_a",
							props: { volume: 0 },
						});
			expect(() =>
				captionsGenerateJob(providers).prepare(
					project(doc).target,
					params,
					request,
				),
			).toThrow("no recorded video or audio");
		},
	);
	test("extract audio maps each heard word once", () => {
		const p = project(
			edit(videoDoc(), "segment.extract_audio", { segment_id: "seg_clip_a" }),
		);
		const prepared = captionsGenerateJob(providers).prepare(
			p.target,
			params,
			request,
		);
		prepared.finish(p.target, heard, {} as Job);
		expect(captionTexts(p.state.doc)).toEqual(["hello"]);
		expect(p.state.edits).toBe(1);
	});
	// 9ed283a3e: the same job applies the character limit and chosen look to every cue.
	test("caption limits and style survive job completion for every generated word group", () => {
		const words = ["a", "bb", "ccc", "dddd", "ee", "f"];
		for (const max_chars of [2, 4, 7, 12]) {
			for (const color of ["#42CC77", "#BB4422"]) {
				const p = project(videoDoc());
				const look = {
					color,
					font_size: 42,
					stroke_color: "#000000",
					stroke_width: 3,
					x: 0.15,
					y: 0.3,
				};
				captionsGenerateJob(providers)
					.prepare(p.target, { ...params, max_chars, look }, request)
					.finish(
						p.target,
						{
							heard: [
								{
									file,
									words: words.map((text, i) => ({
										text,
										start_us: 100_000 + i * 160_000,
										end_us: 200_000 + i * 160_000,
									})),
								},
							],
						},
						{} as Job,
					);
				const captions = p.state.doc.tracks
					.filter((track) => track.name === "자막")
					.flatMap((track) => track.segments);
				const tokens: string[] = [];
				for (const seg of captions) {
					const props = p.state.doc.assets.find(
						(asset) => asset.id === seg.asset_id,
					)?.props;
					expect(props).toMatchObject({
						color,
						font_size: 42,
						stroke_color: "#000000",
						stroke_width: 3,
					});
					expect(seg.props).toMatchObject({ x: 0.15, y: 0.3 });
					const line = String(props?.text).replace(/\s+/gu, " ").trim();
					const parts = line.split(" ");
					expect(line.length <= max_chars || parts.length === 1).toBe(true);
					tokens.push(...parts);
				}
				expect(tokens).toEqual(words);
			}
		}
	});
	// 9ed283a3e (#1716): adjacent words that fit form one cue. Its character
	// budget includes the separating space and punctuation, in Unicode code points.
	test("a caption joins at the exact code-point limit and starts on the spoken frame", () => {
		const base = videoDoc();
		const doc = {
			...base,
			canvas: { ...base.canvas, fps: { num: 25, den: 1 } },
		};
		for (const [left, right] of [
			["가,", "𐐷"],
			["A🍀", "끝"],
			["e\u0301", "3,"],
		] as const) {
			const joined = `${left} ${right}`;
			const size = Array.from(joined).length;
			for (const limit of [1, size - 1, size, size + 1]) {
				for (const measured of [false, true]) {
					const p = project(doc);
					const raw = {
						file,
						words: [
							{ text: left, start_us: 281_000, end_us: 371_000 },
							{ text: "…", start_us: 378_000, end_us: 390_000 },
							{ text: right, start_us: 441_000, end_us: 681_000 },
						],
						...(measured
							? { pauses: [{ start_us: 10_000, end_us: 202_000 }] }
							: {}),
					};
					const result = captionsGenerateJob(providers)
						.prepare(p.target, { ...params, max_chars: limit }, request)
						.finish(p.target, { heard: [raw] }, {} as Job);
					// At 25 fps these off-grid times fall in frames starting at
					// 200/280, 440, and 680 ms. A split holds through the short gap.
					const start = measured ? 200_000 : 280_000;
					const expected =
						limit >= size
							? [[joined, start, 680_000]]
							: [
									[left, start, 440_000],
									[right, 440_000, 680_000],
								];
					const cues = p.state.doc.tracks
						.filter((t) => t.name === "자막")
						.flatMap((t) => t.segments)
						.map((cue) => [
							p.state.doc.assets.find((a) => a.id === cue.asset_id)?.props.text,
							cue.at_us,
							cue.at_us + cue.duration_us,
						]);
					expect(cues).toEqual(expected);
					expect(result).toMatchObject({
						captions: expected.length,
						starts_moved: Number(measured),
						pauses_measured: Number(measured),
					});
				}
			}
		}
	});

	// 9ed283a3e (#1716): the outline needs both fields. A later generation must
	// preserve earlier captions and the defaults its own settings omit.
	test("later caption generation preserves earlier style for every subset of look fields", () => {
		const job = captionsGenerateJob(providers);
		for (let mask = 0; mask < 64; mask++) {
			const p = project(videoDoc());
			const word = (text: string, start: number) => ({
				heard: [
					{ file, words: [{ text, start_us: start, end_us: start + 200_000 }] },
				],
			});
			const generate = (
				text: string,
				start: number,
				look?: Record<string, Json>,
			) =>
				job
					.prepare(p.target, { ...params, ...(look ? { look } : {}) }, request)
					.finish(p.target, word(text, start), {} as Job);
			const cueFor = (text: string) => {
				const asset = p.state.doc.assets.find((a) => a.props.text === text);
				const cue = p.state.doc.tracks
					.flatMap((t) => t.segments)
					.find((s) => s.asset_id === asset?.id);
				if (!asset || !cue) throw new Error(`missing caption ${text}`);
				return { asset: asset.props, segment: cue.props };
			};
			generate("first", 200_000);
			const original = structuredClone(cueFor("first"));
			const ink = {
				...(mask & 1 ? { color: "#24BC8C" } : {}),
				...(mask & 2 ? { font_size: 37.5 } : {}),
				...(mask & 4 ? { stroke_color: "#8D23B4" } : {}),
				...(mask & 8 ? { stroke_width: 2.75 } : {}),
			};
			const place = {
				...(mask & 16 ? { x: -0.375 } : {}),
				...(mask & 32 ? { y: 0 } : {}),
			};
			if ("stroke_color" in ink !== "stroke_width" in ink) {
				expect(() =>
					job.prepare(
						p.target,
						{ ...params, look: { ...ink, ...place } },
						request,
					),
				).toThrow("stroke_color and params.look.stroke_width go together");
				expect(cueFor("first")).toEqual(original);
				expect(p.state.edits).toBe(1);
				continue;
			}
			generate("second", 800_000, { ...ink, ...place });
			expect(cueFor("first")).toEqual(original);
			expect(cueFor("second")).toEqual({
				asset: { ...original.asset, text: "second", ...ink },
				segment: { ...original.segment, ...place },
			});
			expect(p.state.edits).toBe(2);
		}
	});
	test("track_ids (#1716): an asset that plays on a chosen and an unchosen track is heard only through the chosen one", () => {
		const d = videoDoc();
		const track = d.tracks[0];
		const s = track?.segments[0];
		if (!track || !s) throw Error("missing fixture segment");
		// the same clip again on a second picture track, 5 s later
		const copy = {
			...track,
			id: "trk_copy",
			main: undefined,
			layer: (track.layer ?? 0) + 1,
			segments: [{ ...s, id: "seg_copy", at_us: s.at_us + 5_000_000 }],
		};
		const doc = { ...d, tracks: [track, copy] };
		const texts = (trackIds?: string[]) => {
			const p = project(doc);
			captionsGenerateJob(providers)
				.prepare(
					p.target,
					trackIds ? { ...params, track_ids: trackIds } : params,
					request,
				)
				.finish(p.target, heard, {} as Job);
			return p.state.doc.tracks
				.filter((t) => t.name === "자막")
				.flatMap((t) => t.segments)
				.map((x) => x.at_us);
		};
		const both = texts();
		expect(both).toHaveLength(2);
		expect(texts(["trk_copy"])).toEqual(both.slice(1));
		expect(texts([track.id])).toEqual(both.slice(0, 1));
	});
	// b5b518bb5, 9ed283a3e: one source file may be placed on several tracks.
	// Each selected placement hears its own copy of a word, while file and pause totals stay per file.
	test("caption counts follow generated selections of shared-file clips", () => {
		const d = videoDoc();
		const base = d.tracks[0];
		const source = base?.segments[0];
		const asset = d.assets[0];
		if (!asset || !base || !source) throw new Error("missing fixture segment");
		const shared = Array.from({ length: 3 }, (_, i) => ({
			...asset,
			id: `asset-${i}`,
		}));
		const tracks = shared.map((a, i) => ({
			...base,
			id: `track-${i}`,
			main: undefined,
			layer: i,
			segments: [
				{ ...source, id: `clip-${i}`, asset_id: a.id, at_us: 5_000_000 * i },
			],
		}));
		for (let mask = 1; mask < 1 << tracks.length; mask++) {
			const ids = tracks
				.filter((_, i) => (mask & (1 << i)) !== 0)
				.map((t) => t.id);
			const p = project({ ...d, assets: shared, tracks });
			const result = captionsGenerateJob(providers)
				.prepare(p.target, { ...params, track_ids: ids }, request)
				.finish(
					p.target,
					{
						heard: [
							{
								file,
								words: [
									{ text: "kept", start_us: 950_000, end_us: 1_500_000 },
									{ text: "out", start_us: 3_000_000, end_us: 3_500_000 },
								],
								pauses: [
									{ start_us: 400_000, end_us: 900_000 },
									{ start_us: 2_500_000, end_us: 2_900_000 },
								],
							},
						],
					},
					{} as Job,
				);
			expect(result).toMatchObject({
				files: 1,
				pauses_measured: 1,
				heard_words: ids.length,
				starts_moved: ids.length,
			});
		}
	});
	test("files and starts_moved (#1716): two entries of one file are one file heard; a start moved where the timeline does not play the file is not counted", () => {
		const d = videoDoc();
		const track = d.tracks[0];
		const s = track?.segments[0];
		const asset = d.assets[0];
		if (!track || !s || !asset) throw Error("missing fixture segment");
		// a draft gives each 조각 its own entry: a second asset with the same file, played on a second track
		const doc = {
			...d,
			assets: [asset, { ...asset, id: "asset_clip_copy" }],
			tracks: [
				track,
				{
					...track,
					id: "trk_copy",
					main: undefined,
					layer: (track.layer ?? 0) + 1,
					segments: [
						{
							...s,
							id: "seg_copy",
							asset_id: "asset_clip_copy",
							at_us: s.at_us + 5_000_000,
						},
					],
				},
			],
		};
		// both 조각 play 0-2 s of the file; the pause at 2.5-2.9 s moves "later", which no 조각 plays
		const p = project(doc);
		const result = captionsGenerateJob(providers)
			.prepare(p.target, params, request)
			.finish(
				p.target,
				{
					heard: [
						{
							file,
							words: [
								{ text: "hello", start_us: 100_000, end_us: 500_000 },
								{ text: "later", start_us: 3_000_000, end_us: 3_500_000 },
							],
							pauses: [{ start_us: 2_500_000, end_us: 2_900_000 }],
						},
					],
				},
				{} as Job,
			) as { [key: string]: unknown };
		expect(result).toMatchObject({
			files: 1,
			pauses_measured: 1,
			starts_moved: 0,
			heard_words: 2,
		});
	});
	test("disabling a source while pending excludes its words at finish", () => {
		const p = project(videoDoc());
		const prepared = captionsGenerateJob(providers).prepare(
			p.target,
			params,
			request,
		);
		p.state.doc = edit(p.state.doc, "segment.set_disabled", {
			segment_id: "seg_clip_a",
			disabled: true,
		});
		prepared.finish(p.target, heard, {} as Job);
		expect(captionTexts(p.state.doc)).toEqual([]);
		expect(p.state.edits).toBe(0);
	});
	test("zero stored gain with audible keyframes still transcribes, silent spans do not", () => {
		const d = videoDoc();
		const track = d.tracks[0];
		const s = track?.segments[0];
		if (!track || !s) throw Error("missing fixture segment");
		const doc = {
			...d,
			tracks: [
				{
					...track,
					segments: [
						{
							...s,
							props: { ...s.props, volume: 0 },
							keyframes: {
								volume: [
									{ at_us: 0, value: 0, interp: "hold" as const },
									{ at_us: 1_000_000, value: 1, interp: "hold" as const },
								],
							},
						},
					],
				},
			],
		};
		const p = project(doc);
		const prepared = captionsGenerateJob(providers).prepare(
			p.target,
			params,
			request,
		);
		prepared.finish(
			p.target,
			{
				heard: [
					{
						file,
						words: [
							...(heard.heard[0]?.words ?? []),
							{ text: "audible", start_us: 1_100_000, end_us: 1_500_000 },
						],
					},
				],
			},
			{} as Job,
		);
		expect(captionTexts(p.state.doc)).toEqual(["audible"]);
	});
});
function translation() {
	let doc = { ...sampleDocument(), language: "en" };
	doc = edit(doc, "text.set_content", {
		segment_id: "seg_title",
		text: "Buy now",
	}) as typeof doc;
	const p = project(doc);
	const prepared = captionsTranslateJob(providers).prepare(
		p.target,
		{ language: "ko", track_id: "trk_text", model: "fake" },
		request,
	);
	return { p, prepared };
}
describe("translation source consistency", () => {
	const sparse = ["첫째", "둘째", "셋째"];
	delete sparse[1];
	test.each([
		{ kind: "short", texts: ["첫째", "셋째"], error: "2 lines for 3" },
		{ kind: "sparse", texts: sparse, error: "line 2 must be a string" },
	])(
		"the worker rejects a $kind translation for three captions",
		async ({ texts, error }) => {
			const dataDir = mkdtempSync(resolve(tmpdir(), "fishcut-translation-"));
			const original = process.env.FISHCUT_PROVIDER_MODULES;
			const fake = spyOn(
				FakeTranslateProvider.prototype,
				"translate",
			).mockResolvedValue({ texts });
			try {
				process.env.FISHCUT_PROVIDER_MODULES = resolve(
					import.meta.dir,
					"../../../packages/core/providers/test/fake-translate.ts",
				);
				await expect(
					captionsTranslateWorker.run(
						{
							provider: "fake-translate",
							model: "fake-translate-model",
							texts: ["first", "second", "third"],
							to: "ko",
						},
						{
							dataDir,
							jobId: "test",
							signal: new AbortController().signal,
							notice() {},
							progress() {},
						},
					),
				).rejects.toThrow(error);
			} finally {
				fake.mockRestore();
				if (original === undefined) delete process.env.FISHCUT_PROVIDER_MODULES;
				else process.env.FISHCUT_PROVIDER_MODULES = original;
				rmSync(dataDir, { recursive: true, force: true });
			}
		},
	);
	test("changed source text refuses the stale result without edits", () => {
		const { p, prepared } = translation();
		p.state.doc = edit(p.state.doc, "text.set_content", {
			segment_id: "seg_title",
			text: "Do not buy",
		});
		expect(() =>
			prepared.finish(p.target, { texts: ["지금 사세요"] }, {} as Job),
		).toThrow("stale");
		expect(p.state.edits).toBe(0);
	});
	test("timing-only edits keep a valid translation at the current timing", () => {
		const { p, prepared } = translation();
		const d = p.state.doc;
		p.state.doc = {
			...d,
			tracks: d.tracks.map((t) => ({
				...t,
				segments: t.segments.map((s) =>
					s.id === "seg_title" ? { ...s, at_us: 1_000_000 } : s,
				),
			})),
		};
		prepared.finish(p.target, { texts: ["지금 사세요"] }, {} as Job);
		expect(
			p.state.doc.tracks.find((t) => t.name === "자막 ko")?.segments[0]?.at_us,
		).toBe(1_000_000);
		expect(p.state.edits).toBe(1);
	});
});

test("curved-speed source words are mapped before the current audible-span filter", () => {
	const d = videoDoc();
	const doc = {
		...d,
		tracks: d.tracks.map((t) => ({
			...t,
			segments: t.segments.map((s) => ({
				...s,
				keyframes: {
					speed: [
						{ at_us: 0, value: 0.5, interp: "linear" as const },
						{ at_us: 2_000_000, value: 1.5, interp: "linear" as const },
					],
					volume: [
						{ at_us: 0, value: 0, interp: "hold" as const },
						{ at_us: 1_000_000, value: 1, interp: "hold" as const },
					],
				},
			})),
		})),
	};
	const p = project(doc);
	const prepared = captionsGenerateJob(providers).prepare(
		p.target,
		params,
		request,
	);
	prepared.finish(
		p.target,
		{
			heard: [
				{
					file,
					words: [{ text: "audible", start_us: 800_000, end_us: 900_000 }],
				},
			],
		},
		{} as Job,
	);
	expect(captionTexts(p.state.doc)).toEqual(["audible"]);
	const subtitle = p.state.doc.tracks.find((t) => t.name === "자막")
		?.segments[0];
	expect(subtitle?.at_us).toBeGreaterThanOrEqual(1_000_000);
	expect(subtitle?.at_us).toBeLessThan(1_100_000);
});
