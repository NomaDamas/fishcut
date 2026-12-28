// Project bundle plan and manifest (#673), language version and language check (#682). The daemon's file side and
// the CLI flow are apps/server/test/bundle-stems.test.ts and apps/cli/test/project-bundle.e2e.test.ts.
import { describe, expect, test } from "bun:test";
import {
	type Command,
	CommandRunner,
	createDefaultCommands,
} from "../commands/index.ts";
import {
	createAsset,
	createDocument,
	createTrack,
	findSegment,
	hashDocument,
	type VideoDocument,
	validateDocument,
} from "../document/index.ts";
import { createDefaultKinds } from "../kinds/index.ts";
import { compoundDocument } from "../test/fixtures/compound-document.ts";
import {
	BUNDLE_RULES,
	BUNDLE_SCHEMA,
	type BundleError,
	deriveLanguageVersion,
	excludeRule,
	foreignScripts,
	type LanguageVersionError,
	languageCheck,
	planBundle,
	readManifest,
	VERSION_LANGUAGES,
} from "./index.ts";

const kinds = createDefaultKinds();
const runner = new CommandRunner(kinds, createDefaultCommands());
const sha = (c: string) => c.repeat(64);

function apply(doc: VideoDocument, commands: Command[]): VideoDocument {
	const r = runner.apply(doc, commands, { actor: "ai" });
	if (!r.ok) throw new Error(JSON.stringify(r.errors, null, 1));
	return r.doc;
}

/** A Korean letterbox short: title, a screen picture bound to the lines, narration, one subtitle, measured words. */
function koreanShort(): VideoDocument {
	let doc = createDocument({ name: "터미널 쇼츠" });
	doc = apply(doc, [
		{ type: "frame.apply", params: { frame: "letterbox" } },
		{
			type: "script.set",
			params: {
				lines: [
					{ id: "l1", text: "터미널 한 줄로 쇼츠 만들기" },
					{ id: "l2", text: "명령 몇 개면 끝남" },
				],
			},
		},
		{
			type: "frame.set_title",
			params: {
				frame: "letterbox",
				style: "dev-demo",
				lines: ["터미널 한 줄로", "쇼츠 만들기"],
			},
		},
		{
			type: "segment.add",
			params: {
				track_id: "trk_screen",
				id: "seg_screen",
				at_us: 0,
				duration_us: 3_000_000,
				asset: {
					id: "asset_screen",
					kind: "image",
					name: "s2.png",
					source: { root: "project", path: "media/s2.png", sha256: sha("a") },
					props: { width: 1080, height: 900 },
				},
			},
		},
		{
			type: "segment.set_anchors",
			params: {
				segment_id: "seg_screen",
				start: { word_id: "l2.w1", edge: "start" },
				end: { word_id: "l2.w3", edge: "end" },
			},
		},
		{
			type: "segment.add",
			params: {
				track_id: "trk_narration",
				id: "seg_voice",
				at_us: 0,
				duration_us: 4_000_000,
				source: { in_us: 0, out_us: 4_000_000 },
				asset: {
					id: "asset_voice",
					kind: "audio",
					source: {
						root: "project",
						path: "media/voice.wav",
						sha256: sha("b"),
					},
					provenance: {
						provider: "fake",
						recipe_hash: sha("c"),
						params: { language: "ko" },
					},
					props: { duration_us: 4_000_000 },
				},
			},
		},
		{
			type: "segment.add",
			params: {
				track_id: "trk_subtitle",
				id: "seg_sub",
				at_us: 1_000_000,
				duration_us: 1_000_000,
				asset: {
					id: "asset_sub",
					kind: "text",
					props: { text: "명령 몇 개면" },
				},
			},
		},
		{
			type: "script.set_word_times",
			params: {
				times: [
					{ word_id: "l1.w1", start_us: 0, end_us: 300_000 },
					{ word_id: "l2.w1", start_us: 1_000_000, end_us: 1_300_000 },
					{ word_id: "l2.w3", start_us: 1_600_000, end_us: 2_000_000 },
				],
			},
		},
		{
			type: "note.add",
			params: { text: "자막 오타", at_us: 1_000_000 },
		},
		{
			type: "asset.add",
			params: {
				id: "ref1",
				kind: "reference",
				name: "ref.mp4",
				source: { root: "project", path: "media/ref.mp4", sha256: sha("e") },
				props: { duration_us: 3_000_000, width: 1080, height: 1920 },
			},
		},
		{
			type: "note.add",
			params: {
				id: "rn1",
				text: "편집점",
				at_us: 500_000,
				reference_id: "ref1",
			},
		},
	]);
	return doc;
}

describe("language version (#682)", () => {
	test("does not take the source's draft links (#1533)", () => {
		const source: VideoDocument = {
			...koreanShort(),
			draft_links: [
				{
					path: "/fake/drafts/fake-draft",
					name: "fake-draft",
					linked_at: "2026-11-19T10:00:00.000Z",
					sounds: [],
				},
			],
		};
		const { doc } = deriveLanguageVersion(source, runner, {
			language: "en",
			source: { path: "/videos/ko", revision: 7 },
			sourceLanguage: "ko",
		});
		expect(doc.draft_links).toBeUndefined();
		expect(validateDocument(doc, kinds)).toEqual([]);
	});

	test("keeps the frame, pictures, title and bindings; empties narration, subtitles, word times and notes; records the source", () => {
		const source = koreanShort();
		const { doc, report } = deriveLanguageVersion(source, runner, {
			language: "en",
			source: { path: "/videos/ko", revision: 7 },
			sourceLanguage: "ko",
		});
		expect(validateDocument(doc, kinds)).toEqual([]);
		expect(doc.id).not.toBe(source.id);
		expect(doc.name).toBe("터미널 쇼츠 (en)");
		expect(doc.language).toBe("en");
		expect(doc.derived_from).toEqual({
			document_id: source.id,
			path: "/videos/ko",
			revision: 7,
			document_hash: hashDocument(source),
			language: "ko",
		});
		expect(report.removed).toEqual({
			narration: ["seg_voice"],
			subtitles: ["seg_sub"],
		});
		expect([...report.dropped_assets].sort()).toEqual([
			"asset_sub",
			"asset_voice",
		]);
		// the timeline note goes; the reference and its note (#904) stay
		expect(report.dropped_notes).toBe(1);
		expect(doc.notes?.map((n) => n.id)).toEqual(["rn1"]);
		expect(doc.assets.some((a) => a.id === "ref1")).toBe(true);
		expect(report.cleared_word_times).toBe(3);
		expect(
			doc.script.lines.flatMap((l) => l.words).some((w) => "start_us" in w),
		).toBe(false);
		const screen = findSegment(doc, "seg_screen")?.segment;
		expect(screen?.timing).toBe("estimated");
		expect(screen?.anchors?.start?.word_id).toBe("l2.w1");
		// tracks stay (the frame), the source is untouched
		expect(doc.tracks.map((t) => t.id)).toEqual(source.tracks.map((t) => t.id));
		expect(findSegment(source, "seg_voice")).toBeDefined();
		// the check names the Korean lines and titles, and the picture to look at
		expect(report.check.ok).toBe(false);
		expect(report.check.items.filter((i) => i.kind === "line")).toEqual([
			{
				kind: "line",
				id: "l1",
				text: "터미널 한 줄로 쇼츠 만들기",
				scripts: ["Hangul"],
			},
			{
				kind: "line",
				id: "l2",
				text: "명령 몇 개면 끝남",
				scripts: ["Hangul"],
			},
		]);
		expect(
			report.check.items.filter((i) => i.kind === "text").length,
		).toBeGreaterThan(0);
		expect(report.check.items.at(-1)).toMatchObject({
			kind: "picture",
			id: "seg_screen",
			text: "s2.png",
		});
	});

	// 3d238df54 (#904), 1330921a3 (#1533): a new language version keeps reference notes and leaves behind the source's draft links.
	test("every mix of timeline and reference notes is partitioned by its owner when deriving a language version", () => {
		const base = koreanShort();
		const link = {
			path: "/fixtures/draft",
			name: "draft",
			linked_at: "2026-11-19T10:00:00.000Z",
			sounds: [],
		};
		for (let mask = 0; mask < 16; mask++) {
			const commands: Command[] = Array.from({ length: 4 }, (_, i) => ({
				type: "note.add",
				params: {
					id: `n_${i}`,
					text: `note ${i}`,
					at_us: (i + 1) * 1000,
					...(mask & (1 << i) ? { reference_id: "ref1" } : {}),
				},
			}));
			const source = {
				...apply(base, commands),
				draft_links: Array.from({ length: (mask % 3) + 1 }, (_, i) => ({
					...link,
					path: link.path + i,
				})),
			};
			const saved = hashDocument(source);
			const { doc, report } = deriveLanguageVersion(source, runner, {
				language: "en",
				sourceLanguage: "ko",
				source: { path: "/fixtures/source", revision: mask },
			});
			const expected =
				source.notes?.filter((note) => note.reference_id !== undefined) ?? [];
			expect(doc.notes, `mask ${mask}`).toEqual(expected);
			expect(doc.assets.find((asset) => asset.id === "ref1")).toEqual(
				source.assets.find((asset) => asset.id === "ref1"),
			);
			expect(report.dropped_notes).toBe(
				(source.notes?.length ?? 0) - expected.length,
			);
			expect(doc.draft_links).toBeUndefined();
			expect(hashDocument(source)).toBe(saved);
		}
	});

	test("the translated script binds the kept segments again and the check passes once the titles are translated", () => {
		const { doc } = deriveLanguageVersion(koreanShort(), runner, {
			language: "en",
			source: { path: "/videos/ko", revision: 7 },
			sourceLanguage: "ko",
		});
		let en = apply(doc, [
			{
				type: "script.set",
				params: {
					lines: [
						{ id: "l1", text: "Shorts from one terminal line" },
						{ id: "l2", text: "a few commands and done" },
					],
				},
			},
			{
				type: "frame.set_title",
				params: {
					frame: "letterbox",
					style: "dev-demo",
					lines: ["Shorts from", "one terminal line"],
				},
			},
		]);
		const screen = findSegment(en, "seg_screen")?.segment;
		// the third of four words (index 2 of 3) is the fourth of five (index round(2 / 3 * 4) = 3)
		expect(screen?.anchors?.end?.word_id).toBe("l2.w4");
		en = apply(en, [{ type: "script.estimate", params: {} }]);
		const check = languageCheck(en, "en");
		expect(check.ok).toBe(true);
		expect(check.items.map((i) => i.kind)).toEqual(["picture"]);
	});

	test("languages: same as the source, without speech rules, or not a code are refused", () => {
		const source = koreanShort();
		const opts = { source: { path: "/v", revision: 1 }, sourceLanguage: "ko" };
		expect(VERSION_LANGUAGES).toEqual(["ko", "en"]);
		const code = (language: string) => {
			try {
				deriveLanguageVersion(source, runner, { ...opts, language });
				return "ok";
			} catch (error) {
				return (error as LanguageVersionError).code;
			}
		};
		expect(code("ko")).toBe("same_language");
		expect(code("fr")).toBe("language_unsupported");
		expect(code("English")).toBe("language_unsupported");
	});

	test("letters of another script: Korean allows Latin and Han, English only Latin", () => {
		expect(foreignScripts("GPU 발열 漢字", ["Hangul", "Latin", "Han"])).toEqual(
			[],
		);
		expect(foreignScripts("GPU 발열 漢字 ありがとう", ["Latin"])).toEqual([
			"Hangul",
			"Han",
			"Hiragana",
		]);
		expect(foreignScripts("11:17 — ok!", ["Latin"])).toEqual([]);
	});
});

describe("project bundle plan (#673)", () => {
	const base = createDocument({ name: "bundle" });
	const doc: VideoDocument = {
		...base,
		assets: [
			createAsset(kinds, {
				id: "a1",
				kind: "image",
				name: "s1.png",
				source: { root: "project", path: "media/s1.png", sha256: sha("1") },
				props: { width: 10, height: 10 },
			}),
			createAsset(kinds, {
				id: "a2",
				kind: "image",
				name: "copy.png",
				source: {
					root: "project",
					path: "media/copy.png",
					sha256: sha("1"),
					bytes: 9,
				},
				props: { width: 10, height: 10 },
			}),
			createAsset(kinds, {
				id: "chime",
				kind: "audio",
				name: "sfx_026-chime.wav",
				source: { root: "project", path: "media/chime.wav", sha256: sha("2") },
				props: { duration_us: 1_000_000 },
			}),
			createAsset(kinds, {
				id: "outside",
				kind: "video",
				name: "clip.mp4",
				source: { root: "bench", path: "clip.mp4", sha256: sha("3") },
				props: { duration_us: 1_000_000, width: 10, height: 10 },
			}),
			createAsset(kinds, { id: "t", kind: "text", props: { text: "x" } }),
		],
	};

	test("one file per sha256 for project assets; library sounds and other roots stay out with their rule", () => {
		const plan = planBundle(doc);
		expect(plan.files).toEqual([
			{
				sha256: sha("1"),
				assets: [
					{ id: "a1", path: "media/s1.png" },
					{ id: "a2", path: "media/copy.png" },
				],
			},
		]);
		expect(plan.left_out).toEqual([
			{
				asset_id: "chime",
				name: "sfx_026-chime.wav",
				root: "project",
				path: "media/chime.wav",
				sha256: sha("2"),
				reason: "library-audio",
				library_id: "sfx_026",
			},
			{
				asset_id: "outside",
				name: "clip.mp4",
				root: "bench",
				path: "clip.mp4",
				sha256: sha("3"),
				reason: "other-roots",
			},
		]);
		// every reason is a rule of the one rules file
		const ids = BUNDLE_RULES.exclude.map((r) => r.id);
		for (const l of plan.left_out) expect(ids).toContain(l.reason);
	});

	test("a CapCut cache file (provenance capcut.cache) stays out with its rule and the import's hint (#1484)", () => {
		const cached = createAsset(kinds, {
			id: "music",
			kind: "audio",
			name: "song.wav",
			source: {
				root: "project",
				path: "media/capcut-cache/song.wav",
				sha256: sha("4"),
			},
			provenance: { provider: "capcut.cache", recipe_hash: sha("4") },
			props: { duration_us: 1_000_000 },
		});
		const plan = planBundle({ ...doc, assets: [...doc.assets, cached] });
		expect(plan.left_out.find((l) => l.asset_id === "music")?.reason).toBe(
			"capcut-cache",
		);
		expect(plan.files.map((f) => f.sha256)).not.toContain(sha("4"));
		expect(excludeRule("capcut-cache")?.relink_hint).toContain(
			"CapCut's cache",
		);
	});

	test("the manifest is checked before anything is written", () => {
		const good = {
			schema: BUNDLE_SCHEMA,
			version: 1,
			document_id: base.id,
			document_version: 3,
			name: "x",
			document_hash: sha("d"),
			files: [{ sha256: sha("1"), bytes: 1, assets: [] }],
			left_out: [],
		};
		expect(readManifest(good).document_hash).toBe(sha("d"));
		const code = (value: unknown) => {
			try {
				readManifest(value);
				return "ok";
			} catch (error) {
				return (error as BundleError).code;
			}
		};
		expect(code({ ...good, version: 2 })).toBe("bundle_version");
		expect(code({ ...good, schema: "zip" })).toBe("bundle_invalid");
		expect(code({ ...good, files: [{ sha256: "x" }] })).toBe("bundle_invalid");
		expect(code([])).toBe("bundle_invalid");
	});
});

test("language check reports only played inner clips on the outer time of a compound", () => {
	const make = (source?: { in_us: number; out_us: number }) => {
		const doc = compoundDocument({ source });
		return {
			...doc,
			assets: doc.assets.map((a) =>
				a.kind === "text" ? { ...a, props: { ...a.props, text: "한국어" } } : a,
			),
		};
	};
	const original = make();
	const result = languageCheck(original, "en");
	const hidden = {
		...original,
		tracks: original.tracks.map((t) => ({ ...t, hidden: true })),
	};
	expect(languageCheck(hidden, "en")).toEqual(result);
	expect(result.ok).toBe(false);
	expect(result.items.map((item) => [item.kind, item.id, item.at_us])).toEqual([
		["text", "outer/inner-t", 250_000],
		["picture", "outer/inner-a", 0],
		["picture", "outer/inner-b", 750_000],
	]);
	const trimmed = languageCheck(make({ in_us: 0, out_us: 750_000 }), "en");
	expect(trimmed.ok).toBe(true);
	expect(trimmed.items.map((item) => item.id)).toEqual(["outer/inner-a"]);
});

test("language derivation removes nested speech and its slot while keeping the source intact", () => {
	const base = compoundDocument();
	const source: VideoDocument = {
		...base,
		assets: base.assets.map((a) =>
			a.kind === "audio"
				? {
						...a,
						provenance: {
							provider: "speech-test",
							recipe_hash: sha("f"),
							params: { language: "ko" },
						},
					}
				: a,
		),
		slots: [
			{
				id: "voice-slot",
				instruction: "replace audio",
				required: false,
				targets: [{ segment_id: "inner-s", field: "asset" }],
			},
		],
	};
	expect(validateDocument(source, kinds)).toEqual([]);
	const before = hashDocument(source);
	const options = {
		language: "en",
		sourceLanguage: "ko",
		source: { path: "/synthetic", revision: 1 },
	};
	const result = deriveLanguageVersion(source, runner, options);
	expect(validateDocument(result.doc, kinds)).toEqual([]);
	expect(result.report.removed.narration).toEqual(["inner-s"]);
	expect(result.report.dropped_assets).toContain("asset-inner-sound");
	expect(result.doc.slots).toEqual([]);
	expect(
		result.doc.assets
			.find((a) => a.timeline)
			?.timeline?.tracks.flatMap((t) => t.segments.map((s) => s.id)),
	).not.toContain("inner-s");
	expect(hashDocument(source)).toBe(before);
	const donor = {
		...source,
		assets: source.assets.map((a) => (a.timeline ? { ...a, capcut: {} } : a)),
	};
	expect(() => deriveLanguageVersion(donor, runner, options)).toThrow(
		/read-only CapCut subdraft/,
	);
});

test("two placements of one compound, library-only media, mixed slot targets and reference notes survive derivation", () => {
	const base = compoundDocument();
	const compound = base.assets.find((a) => a.timeline);
	const voice = base.assets.find((a) => a.kind === "audio");
	const outerTrack = base.tracks[0];
	const outer = outerTrack?.segments[0];
	const sound = compound?.timeline?.tracks.find((t) => t.type === "audio")
		?.segments[0];
	if (!compound || !voice || !outerTrack || !outer || !sound)
		throw new Error("compound fixture missing media");
	const unused = {
		...compound,
		id: "unplaced-compound",
		capcut: { label: "untouched" },
		timeline: {
			tracks: [
				createTrack({
					id: "unplaced-track",
					type: "audio",
					segments: [{ ...sound, id: "unplaced-sound" }],
				}),
			],
		},
	};
	const reference = createAsset(kinds, {
		id: "ref",
		kind: "reference",
		source: { root: "project", path: "media/ref.mp4", sha256: sha("e") },
		props: { duration_us: 10, width: 10, height: 10 },
	});
	const source: VideoDocument = {
		...base,
		tracks: [
			{
				...outerTrack,
				segments: [outer, { ...outer, id: "outer2", at_us: outer.duration_us }],
			},
		],
		assets: [
			...base.assets.map((a) =>
				a === voice
					? {
							...a,
							provenance: {
								provider: "speech",
								recipe_hash: sha("f"),
								params: { language: "ko" },
							},
						}
					: a,
			),
			unused,
			reference,
		],
		notes: [
			{
				id: "reference-note",
				at_us: 1,
				text: "original metadata",
				author: "human",
				status: "open",
				reference_id: "ref",
			},
			{
				id: "timeline-note",
				at_us: 0,
				text: "source timeline",
				author: "human",
				status: "open",
			},
		],
		slots: [
			{
				id: "two-targets",
				instruction: "replace",
				required: true,
				targets: [
					{ segment_id: sound.id, field: "asset" },
					{ segment_id: "inner-t", field: "asset" },
				],
			},
		],
	};
	expect(validateDocument(source, kinds)).toEqual([]);
	const result = deriveLanguageVersion(source, runner, {
		language: "en",
		sourceLanguage: "ko",
		source: { path: "/synthetic", revision: 1 },
	});
	expect(validateDocument(result.doc, kinds)).toEqual([]);
	expect(result.report.removed.narration).toEqual([sound.id]);
	expect(result.doc.tracks[0]?.segments.map((s) => s.asset_id)).toEqual([
		compound.id,
		compound.id,
	]);
	expect(result.doc.assets.find((a) => a.id === unused.id)).toEqual(unused);
	expect(result.doc.assets.find((a) => a.id === voice.id)).toEqual(
		source.assets.find((a) => a.id === voice.id),
	);
	expect(result.doc.assets.find((a) => a.id === reference.id)).toEqual(
		reference,
	);
	expect(result.doc.notes).toEqual(
		source.notes?.filter((n) => n.reference_id !== undefined) ?? [],
	);
	expect(result.doc.slots).toEqual([
		{
			id: "two-targets",
			instruction: "replace",
			required: true,
			targets: [{ segment_id: "inner-t", field: "asset" }],
		},
	]);
});

test("a legacy reference with only one recorded stem keeps that path in the bundle plan", () => {
	const path = "media/stems/run/vocals.wav";
	const doc = apply(createDocument({ name: "legacy stem" }), [
		{
			type: "asset.add",
			params: {
				id: "ref",
				kind: "reference",
				source: { root: "project", path: "media/ref.mp4", sha256: sha("d") },
				props: { duration_us: 100, width: 20, height: 20, vocals_path: path },
			},
		},
	]);
	expect(planBundle(doc).stems).toEqual([{ id: "ref", path }]);
});
