// CapCut resource classifier on synthetic drafts (all values plainly fake). See README.md.
import { afterAll, describe, expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { inCapcutCache } from "./cache-place.ts";
import { readDraftFolder } from "./draft/draft-folder.ts";
import {
	type ClassifyOptions,
	classifyDraft,
	KNOWN_KINDS,
	RESOURCE_CLASSES,
	type ResourceRecord,
	summarize,
} from "./index.ts";
import { ADJUST_TYPES, MASK_TYPES } from "./look.ts";
import { defaultCacheRoots } from "./lut-files.ts";
import { ADJUST_NOT_DRAWN } from "./resources.ts";
import { SYNTHETIC_MEDIA, writeSyntheticDrafts } from "./synthetic-drafts.ts";
import { draftToDocument } from "./to-document.ts";

const USER = "/home/fake-user/Movies/CapCut/User Data";
const APP = "/Applications/CapCut.app/Contents";
const FONTS =
	"/home/fake-user/Library/Containers/com.lemon.lvoverseas/Data/Library/Fonts";
const present = new Set<string>([
	`${USER}/Cache/effect/111/bundle`,
	`${USER}/Resources/Lut/fake/fake.cube`,
	`${APP}/Resources/DefaultAdjustBundle/merge_all_adjust_color`,
	`${USER}/Cache/music/song.mp3`,
	`${FONTS}/Fake.ttf`,
	`${APP}/Resources/Font/SystemFont/en.ttf`,
	"/home/fake-user/Movies/clip-a.mp4",
]);
const opts: ClassifyOptions = {
	cacheRoots: [USER, APP, FONTS],
	exists: (p) => present.has(p),
};
const PH = "##_draftpath_placeholder_00000000-0000-0000-0000-000000000000_##";

const find = (rs: ResourceRecord[], kind: string, id = "", role = "item") => {
	const r = rs.find(
		(x) => x.kind === kind && x.role === role && (id === "" || x.id === id),
	);
	if (!r) throw new Error(`no record for ${kind} ${id} ${role}`);
	return r;
};

function draft(materials: Record<string, unknown[]>, tracks: unknown[] = []) {
	return { materials, tracks };
}

describe("classifyDraft", () => {
	// #1324 (b9cf721b5): each positive stabilization level needs tracking data.
	test("pathless stabilization is reported exactly for enabled video materials", () => {
		for (let count = 1; count <= 12; count++) {
			const videos = Array.from({ length: count }, (_, index) => ({
				id: `v${index}`,
				type: "video",
				stable: { stable_level: (index + count) % 4, matrix_path: "" },
			}));
			const { records } = classifyDraft(draft({ videos }), opts);
			expect(
				records
					.filter(
						(r) =>
							r.role === "stable.stable_level" && r.class === "not-supported",
					)
					.map((r) => r.id)
					.sort(),
			).toEqual(
				videos
					.filter((v) => v.stable.stable_level > 0)
					.map((v) => v.id)
					.sort(),
			);
		}
	});

	test("enabled stabilization without a saved matrix is not supported", () => {
		const { records } = classifyDraft(
			draft({
				videos: [
					{
						id: "on",
						type: "video",
						stable: { stable_level: 2, matrix_path: "" },
					},
					{
						id: "off",
						type: "video",
						stable: { stable_level: 0, matrix_path: "" },
					},
				],
			}),
			opts,
		);
		expect(find(records, "videos", "on", "stable.stable_level")).toMatchObject({
			class: "not-supported",
			feature: "smart-video",
		});
		expect(
			records.some(
				(record) => record.id === "off" && record.feature === "smart-video",
			),
		).toBe(false);
	});

	test("user files: present, missing, in the draft folder", () => {
		const d = draft({
			videos: [
				{ id: "v1", type: "video", path: "/home/fake-user/Movies/clip-a.mp4" },
				{ id: "v2", type: "video", path: "/home/fake-user/Movies/gone.mp4" },
				{ id: "v3", type: "photo", path: `${PH}/matting/x` },
				{ id: "v4", type: "video", path: "" },
			],
			audios: [{ id: "a1", type: "record", path: `${PH}/audio_record/r.aac` }],
		});
		const { records } = classifyDraft(d, opts);
		expect(find(records, "videos", "v1")).toMatchObject({
			class: "user-media",
			present: true,
			feature: "media-video",
		});
		expect(find(records, "videos", "v2")).toMatchObject({
			class: "user-media",
			present: false,
		});
		expect(find(records, "videos", "v3")).toMatchObject({
			class: "user-media",
			location: "in-draft",
			present: null,
			feature: "media-photo",
		});
		expect(find(records, "videos", "v4")).toMatchObject({
			class: "not-supported",
			reason: "video has no file path",
		});
		expect(find(records, "audios", "a1")).toMatchObject({
			class: "user-media",
			feature: "audio-record",
		});
	});

	// #1484 (34c40343b, 2b4a28bcb): media in both Mac library roots is treated alike for any normal relative name.
	test("both default User Data folders recognize generated media names, and unrelated folders keep their media", () => {
		const previous = process.env.FISHCUT_CAPCUT_CACHE_ROOTS;
		delete process.env.FISHCUT_CAPCUT_CACHE_ROOTS;
		try {
			const roots = defaultCacheRoots();
			const home = homedir();
			const libraries = [
				join(home, "Movies/CapCut/User Data"),
				join(
					home,
					"Library/Containers/com.lemon.lvoverseas/Data/Movies/CapCut/User Data",
				),
			];
			for (let i = 0; i < 12; i++) {
				const rel = `Cache/music/앨범 ${i}/track ${i + 1}.mp3`;
				for (const root of libraries)
					expect(
						inCapcutCache(join(root, rel), {
							cacheRoots: roots,
							exists: () => true,
						}),
					).toBe(true);
				expect(
					inCapcutCache(join(home, "Documents", rel), {
						cacheRoots: roots,
						exists: () => true,
					}),
				).toBe(false);
			}
		} finally {
			if (previous !== undefined)
				process.env.FISHCUT_CAPCUT_CACHE_ROOTS = previous;
		}
	});

	test("cache files: found is local-cache, missing is not-supported, a media file under another user's CapCut folder is not drawn (#1484)", () => {
		const d = draft({
			audios: [
				{
					id: "m1",
					type: "music",
					path: "/home/someone-else/Movies/CapCut/User Data/Cache/music/song.mp3",
				},
				{ id: "m2", type: "music", path: `${USER}/Cache/music/none.mp3` },
				{ id: "s1", type: "sound", path: `${USER}/Cache/music/none.mp3` },
			],
			stickers: [
				{
					id: "k1",
					path: `${USER}/Cache/artistEffect/none`,
					resource_id: "r1",
				},
				{ id: "k2", path: "", unicode: "x" },
			],
		});
		const { records } = classifyDraft(d, opts);
		// this Mac has song.mp3 under its own CapCut folder, but import opens the path as the draft writes it
		expect(find(records, "audios", "m1")).toMatchObject({
			class: "not-supported",
			feature: "music",
			present: true,
		});
		expect(find(records, "audios", "m1").reason).toContain(
			"import opens the path as written",
		);
		expect(
			find(
				classifyDraft(
					draft({
						audios: [
							{ id: "m0", type: "music", path: `${USER}/Cache/music/song.mp3` },
						],
					}),
					opts,
				).records,
				"audios",
				"m0",
			).class,
		).toBe("local-cache");
		expect(find(records, "audios", "m2")).toMatchObject({
			class: "not-supported",
			present: false,
		});
		expect(find(records, "audios", "s1").feature).toBe("sound-effect");
		expect(find(records, "stickers", "k1")).toMatchObject({
			class: "not-supported",
			feature: "sticker",
		});
		expect(find(records, "stickers", "k2").class).toBe("rendered");
	});

	// #1484 (c4d31dbcd): locating a cached copy under a different home does not make the draft's own music path playable.
	test("generated music names resolve as playable only when the imported path is available", () => {
		for (let i = 0; i < 10; i++) {
			const name = `clip ${i}.mp3`;
			const local = `${USER}/Cache/music/${name}`;
			const foreign = `/home/fake-${i}/Movies/CapCut/User Data/Cache/music/${name}`;
			const { records } = classifyDraft(
				draft({
					audios: [
						{ id: "own", type: "music", path: local },
						{ id: "another", type: "music", path: foreign },
					],
				}),
				{ ...opts, exists: (p) => p === local },
			);
			expect(find(records, "audios", "own").class).toBe("local-cache");
			expect(find(records, "audios", "another")).toMatchObject({
				class: "not-supported",
				present: true,
			});
		}
	});

	test("effects: adjust values render, LUT list needs every file, beauty is not supported", () => {
		const lut = `${USER}/Resources/Lut/fake/fake.cube;${APP}/MacOS/../Resources/DefaultAdjustBundle/merge_all_adjust_color`;
		const d = draft({
			effects: [
				{ id: "e1", type: "brightness", path: `${USER}/Cache/effect/none` },
				{ id: "e2", type: "lut", path: lut },
				{
					id: "e3",
					type: "lut",
					path: `${lut};${USER}/Resources/Lut/other.cube`,
				},
				{ id: "e4", type: "figure", path: `${USER}/Cache/effect/111/bundle` },
				{
					id: "e5",
					type: "filter",
					path: `${USER}/Cache/effect/111/bundle`,
					resource_id: "r",
				},
				{
					id: "e6",
					type: "glitch",
					path: `${USER}/Cache/effect/222`,
					resource_id: "r",
				},
				{
					id: "e7",
					type: "filter",
					path: `${USER}/Cache/effect/111/bundle`,
					algorithm_artifact_path: `${PH}/video/figure_algorithm/x`,
				},
				{
					id: "e8",
					type: "mix_mode",
					effect_id: "871339",
					resource_id: "6758325170760323597",
				},
				{
					id: "e9",
					type: "mix_mode",
					effect_id: "future",
					resource_id: "future",
				},
			],
		});
		const { records } = classifyDraft(d, opts);
		expect(find(records, "effects", "e1")).toMatchObject({
			class: "rendered",
			feature: "adjust",
		});
		expect(find(records, "effects", "e2")).toMatchObject({
			class: "local-cache",
			feature: "lut",
		});
		expect(find(records, "effects", "e3").class).toBe("not-supported");
		expect(find(records, "effects", "e4")).toMatchObject({
			class: "not-supported",
			feature: "face-beauty",
		});
		expect(find(records, "effects", "e5")).toMatchObject({
			class: "local-cache",
			feature: "filter",
		});
		expect(find(records, "effects", "e6")).toMatchObject({
			class: "not-supported",
			feature: "video-effect",
		});
		expect(
			find(records, "effects", "e7", "algorithm_artifact_path").class,
		).toBe("not-supported");
		expect(find(records, "effects", "e8")).toMatchObject({
			class: "rendered",
			feature: "blend",
		});
		expect(find(records, "effects", "e9")).toMatchObject({
			class: "not-supported",
			feature: "blend",
		});
	});

	test("color curve entries render when a channel has usable points", () => {
		const { records } = classifyDraft(
			draft({
				color_curves: [
					{
						id: "curve-ok",
						type: "color_curves",
						luma: [{ anchor: { x: 0, y: 0 } }, { anchor: { x: 1, y: 1 } }],
					},
					{ id: "curve-bad", type: "color_curves", luma: [] },
				],
			}),
			opts,
		);
		expect(find(records, "color_curves", "curve-ok")).toMatchObject({
			class: "rendered",
			feature: "color-curves",
		});
		expect(find(records, "color_curves", "curve-bad")).toMatchObject({
			class: "not-supported",
			feature: "color-curves",
		});
	});

	test("color wheel entries render when a slider has a value", () => {
		const { records } = classifyDraft(
			draft({
				primary_color_wheels: [
					{ id: "wheel-ok", type: "primary_color_wheels", lift: { red: 0.2 } },
				],
				log_color_wheels: [
					{ id: "log-ok", type: "log_color_wheels", shadow: { blue: -0.1 } },
					{ id: "log-bad", type: "log_color_wheels" },
				],
			}),
			opts,
		);
		expect(find(records, "primary_color_wheels", "wheel-ok")).toMatchObject({
			class: "rendered",
			feature: "color-wheels",
		});
		expect(find(records, "log_color_wheels", "log-ok")).toMatchObject({
			class: "rendered",
			feature: "color-wheels",
		});
		expect(find(records, "log_color_wheels", "log-bad")).toMatchObject({
			class: "not-supported",
			feature: "color-wheels",
		});
	});

	test("texts: numbers render, fonts are checked per file, content fonts are found", () => {
		const content = JSON.stringify({
			styles: [
				{ font: { path: `${FONTS}/Fake.ttf` } },
				{ font: { path: `${USER}/Cache/effect/9/gone.ttf` } },
			],
		});
		const d = draft({
			texts: [
				{
					id: "t1",
					type: "subtitle",
					font_path: `${APP}/Resources/Font/SystemFont/en.ttf`,
					content: "{}",
				},
				{ id: "t2", type: "text", font_path: `${FONTS}/Fake.ttf`, content },
			],
		});
		const { records } = classifyDraft(d, opts);
		expect(find(records, "texts", "t1")).toMatchObject({
			class: "rendered",
			feature: "caption",
		});
		expect(find(records, "texts", "t1", "font")).toMatchObject({
			class: "local-cache",
			feature: "text-font",
		});
		expect(find(records, "texts", "t2")).toMatchObject({
			class: "rendered",
			feature: "text-basic",
		});
		const fonts = records.filter((r) => r.id === "t2" && r.role === "font");
		expect(fonts.map((f) => f.class).sort()).toEqual([
			"local-cache",
			"not-supported",
		]);
	});

	test("animations: one record per animation, an empty list makes none", () => {
		const d = draft({
			material_animations: [
				{ id: "n1", animations: [] },
				{
					id: "n2",
					animations: [
						{
							id: "x1",
							type: "in",
							path: `${USER}/Cache/effect/111/bundle`,
							resource_id: "6798320778182922760",
						},
						{
							id: "x2",
							type: "out",
							path: `${USER}/Cache/effect/404`,
							resource_id: "6798320902548230669",
						},
						{ id: "x3", type: "loop", path: "", resource_id: "r" },
					],
				},
			],
		});
		const { records } = classifyDraft(d, opts);
		expect(records).toHaveLength(3);
		expect(
			find(records, "material_animations", "x1", "animation"),
		).toMatchObject({ class: "local-cache", feature: "animation-in" });
		expect(
			find(records, "material_animations", "x2", "animation"),
		).toMatchObject({ class: "not-supported", feature: "animation-out" });
		expect(
			find(records, "material_animations", "x3", "animation").feature,
		).toBe("animation-combo");
	});

	test("switches: off means rendered, on means not-supported", () => {
		const d = draft({
			realtime_denoises: [
				{ id: "d1", is_denoise: false },
				{ id: "d2", is_denoise: true },
			],
			vocal_separations: [
				{ id: "s1", choice: 0, production_path: "" },
				{ id: "s2", choice: 1, production_path: `${PH}/x` },
			],
			video_trackings: [
				{ id: "k1", enable_video_tracking: false },
				{ id: "k2", enable_video_tracking: true },
			],
			audio_effects: [{ id: "f1" }, { id: "f2", resource_id: "r" }],
			common_mask: [
				{ id: "c1", resource_type: "rectangle" },
				{
					id: "c2",
					resource_type: "text",
					path: `${USER}/Cache/effect/111/bundle`,
				},
			],
			speeds: [
				{ id: "p1", mode: 0, speed: 2, curve_speed: null },
				{ id: "p2", mode: 1, curve_speed: [1] },
			],
		});
		const { records } = classifyDraft(d, opts);
		const cls = (kind: string, id: string) => find(records, kind, id).class;
		expect([
			cls("realtime_denoises", "d1"),
			cls("realtime_denoises", "d2"),
		]).toEqual(["rendered", "not-supported"]);
		expect([
			cls("vocal_separations", "s1"),
			cls("vocal_separations", "s2"),
		]).toEqual(["rendered", "not-supported"]);
		expect([
			cls("video_trackings", "k1"),
			cls("video_trackings", "k2"),
		]).toEqual(["rendered", "not-supported"]);
		expect([cls("audio_effects", "f1"), cls("audio_effects", "f2")]).toEqual([
			"rendered",
			"not-supported",
		]);
		// a shape the import has no core mask for is not drawn, even with its bundle in the cache (#1483)
		expect([cls("common_mask", "c1"), cls("common_mask", "c2")]).toEqual([
			"rendered",
			"not-supported",
		]);
		expect([
			find(records, "speeds", "p1").feature,
			find(records, "speeds", "p2").feature,
		]).toEqual(["speed-constant", "speed-curve"]);
	});

	test("video sub-resources: AI results are not supported, inactive styles make no record", () => {
		const d = draft({
			videos: [
				{
					id: "v1",
					type: "video",
					path: "/home/fake-user/Movies/clip-a.mp4",
					matting: { flag: 1, path: `${PH}/matting/m` },
					smart_motion: {
						cache_path: `${PH}/video/smart_motion/c`,
						beats_path: "",
					},
					freeze: { source_material_path: "/home/fake-user/Movies/gone.mp4" },
					reverse_path: `${PH}/r.mp4`,
					video_mask_stroke: {
						path: `${APP}/Resources/areaLocked`,
						alpha: 0,
						size: 0,
					},
					video_mask_shadow: { path: "", alpha: 0.5 },
				},
			],
		});
		const { records } = classifyDraft(d, opts);
		expect(find(records, "videos", "v1", "matting.path").class).toBe(
			"not-supported",
		);
		expect(
			find(records, "videos", "v1", "smart_motion.cache_path").feature,
		).toBe("smart-video");
		expect(find(records, "videos", "v1", "freeze.source_path")).toMatchObject({
			class: "user-media",
			present: false,
		});
		// No 조각 uses this reverse cache.
		expect(find(records, "videos", "v1", "reverse_path").class).toBe(
			"rendered",
		);
		expect(records.some((r) => r.role === "video_mask_stroke")).toBe(false);
		expect(find(records, "videos", "v1", "video_mask_shadow").class).toBe(
			"not-supported",
		);
	});

	test("compound segment: read and drawn (#1368); inner draft items are classified with a drafts/ prefix", () => {
		const inner = draft({
			videos: [
				{ id: "iv", type: "video", path: "/home/fake-user/Movies/clip-a.mp4" },
			],
			mystery_kind: [{ id: "mq" }],
		});
		const d = draft({
			drafts: [
				{
					id: "c1",
					type: "combination",
					draft: inner,
					draft_file_path: `${PH}/subdraft/a/draft_info.json`,
				},
			],
		});
		const { records } = classifyDraft(d, opts);
		expect(find(records, "drafts", "c1")).toMatchObject({
			class: "rendered",
			feature: "compound",
		});
		expect(find(records, "drafts", "c1", "draft_file_path").class).toBe(
			"rendered",
		);
		expect(find(records, "drafts/videos", "iv").class).toBe("user-media");
		expect(find(records, "drafts/mystery_kind", "mq").reason).toBe(
			"unknown kind mystery_kind",
		);
	});

	test("an unknown kind is shown as not-supported with its name but counts as unclassified; dangling refs are counted", () => {
		const d = draft(
			{
				future_things: [{ id: "u1" }, { id: "u2" }],
				texts: [],
				not_a_list: { a: 1 } as unknown as unknown[],
				videos: [{ id: "v1", path: "/home/fake-user/Movies/clip-a.mp4" }],
			},
			[
				{
					type: "video",
					segments: [
						{ material_id: "v1", extra_material_refs: ["u1", "missing-1"] },
						{ material_id: "gone", extra_material_refs: [] },
					],
				},
			],
		);
		const r = classifyDraft(d, opts);
		const unknown = r.records.filter((x) => x.feature === "unmapped");
		expect(unknown.map((x) => x.reason).sort()).toEqual([
			"unknown kind future_things",
			"unknown kind future_things",
			"unknown kind not_a_list: not a list",
		]);
		expect(unknown.every((x) => x.class === "not-supported")).toBe(true);
		expect(r.unclassified).toBe(3);
		expect(r.dangling).toBe(2);
		expect(classifyDraft(null, opts)).toEqual({
			records: [],
			dangling: 0,
			unclassified: 0,
		});
	});

	test("summarize counts by class, kind and not-supported reason", () => {
		const d = draft({
			videos: [{ id: "v1", path: "/home/fake-user/Movies/clip-a.mp4" }],
			speeds: [{ id: "p1", mode: 0 }],
			future: [{ id: "u" }],
		});
		const s = summarize(classifyDraft(d, opts).records);
		expect(s.total).toBe(3);
		expect(s.byClass).toEqual({
			rendered: 1,
			"local-cache": 0,
			"user-media": 1,
			"not-supported": 1,
		});
		expect(s.byKind.speeds?.rendered).toBe(1);
		expect(s.notSupportedReasons["unmapped: unknown kind future"]).toBe(1);
	});
});

describe("feature table", () => {
	const table = readFileSync(
		new URL("../../../docs/capcut/feature-table.md", import.meta.url),
		"utf8",
	);
	const ids = new Set(
		[...table.matchAll(/^\| `([a-z-]+)` \|/gm)].map((m) => m[1] as string),
	);

	test("every class a row names starts with a known class", () => {
		for (const line of table
			.split("\n")
			.filter((l) => /^\| `[a-z-]+` \|/.test(l))) {
			const cls = (line.split("|")[4] ?? "").trim();
			expect(RESOURCE_CLASSES.some((c) => cls.startsWith(c))).toBe(true);
		}
	});

	test("every feature id the classifier can emit is a row of the table", () => {
		const sample = () => ({
			id: "x",
			type: "t",
			path: "",
			resource_id: "r",
			animations: [{ id: "a", type: "in" }],
			draft: { materials: {} },
		});
		const emitted = new Set<string>();
		const variants: Record<string, unknown>[] = [
			{},
			{ type: "photo" },
			{ type: "subtitle" },
			{ type: "figure" },
			{ type: "lut" },
			{ type: "filter" },
			{
				type: "mix_mode",
				effect_id: "871339",
				resource_id: "6758325170760323597",
			},
			{ type: "brightness" },
			{ type: "music" },
			{ type: "sound" },
			{ type: "record" },
			{ type: "text_to_audio" },
			{ type: "extract_music" },
			{ is_denoise: true },
			{ enable_video_tracking: true },
			{ resource_id: "r" },
			{ mode: 1 },
			{ resource_type: "text" },
			{ image: "/home/fake-user/x.png" },
			{ unicode: "u" },
			{ choice: 1 },
			{ text_curve: 1 },
			{
				matting: { path: `${PH}/m` },
				stable: { matrix_path: `${PH}/s` },
				video_algorithm: { path: `${PH}/v` },
				smart_motion: { cache_path: `${PH}/c` },
				object_locked: { cache_path: `${PH}/o` },
				surface_trackings: [1],
				reverse_path: `${PH}/r`,
				cartoon_path: `${PH}/c`,
				freeze: { source_material_path: `${PH}/f` },
				video_mask_stroke: { alpha: 1 },
				algorithm_artifact_path: `${PH}/a`,
			},
		];
		for (const kind of KNOWN_KINDS) {
			for (const v of variants) {
				for (const r of classifyDraft(
					{ materials: { [kind]: [{ ...sample(), ...v }] } },
					opts,
				).records)
					emitted.add(r.feature);
			}
		}
		for (const r of classifyDraft({ materials: { nope: [{ id: "n" }] } }, opts)
			.records)
			emitted.add(r.feature);
		expect(emitted.size).toBeGreaterThan(30);
		expect([...emitted].filter((f) => !ids.has(f))).toEqual([]);
	});

	test("a cutout that is off and a retouch at strength 0 draw nothing, so they are rendered; the same at strength > 0 or on stay not-supported", () => {
		const d = draft({
			videos: [
				{
					id: "off",
					type: "video",
					path: "/home/fake-user/Movies/clip-a.mp4",
					matting: { flag: 0, path: `${PH}/matting/m` },
				},
				{
					id: "on",
					type: "video",
					path: "/home/fake-user/Movies/clip-a.mp4",
					matting: { flag: 1, path: `${PH}/matting/m` },
				},
			],
			effects: [
				{
					id: "f0",
					type: "figure",
					value: 0,
					path: `${USER}/Cache/effect/111/bundle`,
					algorithm_artifact_path: `${PH}/video/figure_algorithm/x`,
				},
				{
					id: "f1",
					type: "figure",
					value: 1,
					path: `${USER}/Cache/effect/111/bundle`,
					algorithm_artifact_path: `${PH}/video/figure_algorithm/x`,
				},
				{
					id: "m0",
					type: "makeup_root",
					value: 0,
					path: `${USER}/Cache/effect/111/bundle`,
				},
			],
		});
		const { records } = classifyDraft(d, opts);
		expect(
			records.some((r) => r.id === "off" && r.class === "not-supported"),
		).toBe(false);
		expect(find(records, "videos", "on", "matting.path").class).toBe(
			"not-supported",
		);
		expect(records.filter((r) => r.id === "f0").map((r) => r.class)).toEqual([
			"rendered",
		]);
		expect(records.filter((r) => r.id === "m0").map((r) => r.class)).toEqual([
			"rendered",
		]);
		expect(records.filter((r) => r.id === "f1").map((r) => r.class)).toEqual([
			"not-supported",
			"not-supported",
		]);
	});

	test("baked smart motion and object lock use keyframes without analysis files; a tracking path alone is insufficient", () => {
		const k = [
			{
				time_offset: 1,
				position: { x: 0, y: 0 },
				scale: { x: 1, y: 1 },
				rotation: 0,
			},
		];
		const d = draft({
			videos: [
				{
					id: "baked",
					type: "video",
					path: "/home/fake-user/Movies/clip-a.mp4",
					smart_motion: {
						motion_enable: true,
						keyframes: k,
						cache_path: `${PH}/video/smart_motion/c`,
						beats_path: "",
					},
					object_locked: {
						locked_enable: true,
						keyframes: k,
						cache_path: `${PH}/c`,
					},
				},
				{
					id: "bare",
					type: "video",
					path: "/home/fake-user/Movies/clip-a.mp4",
					smart_motion: {
						motion_enable: true,
						keyframes: [],
						cache_path: `${PH}/video/smart_motion/c`,
						beats_path: "",
					},
					object_locked: {
						locked_enable: false,
						keyframes: k,
						cache_path: `${PH}/c`,
					},
				},
			],
			video_trackings: [
				{
					id: "t1",
					type: "video_tracking",
					enable_video_tracking: true,
					trackers: [{ data_path: `${PH}/materials/videoTracking/x` }],
				},
				{
					id: "t2",
					type: "video_tracking",
					enable_video_tracking: true,
					trackers: [],
				},
			],
		});
		const { records } = classifyDraft(d, opts);
		expect(
			records.filter((r) => r.id === "baked" && r.class === "not-supported"),
		).toEqual([]);
		expect(
			records
				.filter((r) => r.id === "bare" && r.class === "not-supported")
				.map((r) => r.role)
				.sort(),
		).toEqual(["object_locked.cache_path", "smart_motion.cache_path"]);
		expect(records.filter((r) => r.id === "t1").map((r) => r.class)).toEqual([
			"not-supported",
		]);
		// CapCut 9.9.0 saves this for every sticker: enabled, but nothing is tracked (#1881)
		expect(records.filter((r) => r.id === "t2")).toMatchObject([
			{
				class: "rendered",
				feature: "motion-tracking",
				reason: "no tracker: nothing to draw",
			},
		]);
	});
});

// #1306 (3b1f011c4), #1309 (68e7b098f): a drawable preset needs both a known mapping and a local bundle.
test("animation resource classification requires the matching slot, preset and cached resource", () => {
	const path = `${USER}/Cache/effect/111/bundle`;
	const mappings = [
		{ slot: "in", resource: "6798320778182922760" },
		{ slot: "out", resource: "6798320902548230669" },
	];
	for (const { slot, resource } of mappings) {
		for (const location of [path, "https://assets.example.invalid/fade"]) {
			for (const known of [true, false]) {
				const id = known ? resource : "fake-unmapped";
				const info = draft({
					material_animations: [
						{
							id: "group",
							animations: [
								{ id: "fade", type: slot, path: location, resource_id: id },
							],
						},
					],
				});
				const r = find(
					classifyDraft(info, opts).records,
					"material_animations",
					"fade",
					"animation",
				);
				expect(r.class).toBe(
					known && location === path ? "local-cache" : "not-supported",
				);
			}
		}
	}
});

describe("classifyDraft with a server address", () => {
	test("a path that is an https address is not-supported, not found in the cache", () => {
		const d = draft({
			video_effects: [
				{
					id: "e-url",
					type: "video_effect",
					path: "https://fake.invalid/obj/effect",
					resource_id: "fake-url-effect",
				},
			],
		});
		const { records } = classifyDraft(d, opts);
		const r = records.find((x) => x.id === "e-url");
		expect(r?.class).toBe("not-supported");
	});
});

describe("classifyDraft agrees with what import draws", () => {
	test("an animation with no core preset is not-supported even when its bundle is in the cache", () => {
		const d = draft({
			material_animations: [
				{
					id: "n1",
					animations: [
						{
							id: "blur-out",
							type: "out",
							path: `${USER}/Cache/effect/111/bundle`,
							resource_id: "7507514531212479761",
						},
					],
				},
			],
		});
		const { records } = classifyDraft(d, opts);
		expect(
			find(records, "material_animations", "blur-out", "animation"),
		).toMatchObject({ class: "not-supported", feature: "animation-out" });
	});
});

// #1483: local-cache means "in the cache and drawn". A cached kind that nothing draws is not-supported and says so.
const BUNDLE = `${USER}/Cache/effect/111/bundle`;

describe("local-cache means in the cache and drawn", () => {
	test("a cached kind that is not drawn is not-supported with the in-cache reason", () => {
		const d = draft({
			transitions: [{ id: "tr", path: BUNDLE, resource_id: "r" }],
			video_effects: [{ id: "ve", path: BUNDLE, resource_id: "r" }],
			flowers: [{ id: "fl", path: BUNDLE, resource_id: "r" }],
			text_templates: [{ id: "tt", path: BUNDLE, resource_id: "r" }],
			effects: [{ id: "gl", type: "glitch", path: BUNDLE, resource_id: "r" }],
			common_mask: [{ id: "ms", resource_type: "geometric", path: BUNDLE }],
			stickers: [
				{ id: "an", path: BUNDLE, resource_id: "r", sequence_type: true },
			],
		});
		const { records } = classifyDraft(d, opts);
		for (const [kind, id] of [
			["transitions", "tr"],
			["video_effects", "ve"],
			["flowers", "fl"],
			["text_templates", "tt"],
			["effects", "gl"],
			["common_mask", "ms"],
			["stickers", "an"],
		] as const) {
			const r = find(records, kind, id);
			expect(r).toMatchObject({
				class: "not-supported",
				location: "cache",
				present: true,
			});
			expect(r.reason).toContain("not drawn");
			expect(r.reason).toContain("in this Mac's CapCut cache");
		}
	});

	// #1483 (cd3ea40b2): availability and decodability are separate requirements for rendering a sticker.
	test("classify a generated set of cached stickers by which images can be opened", () => {
		const stickers = Array.from({ length: 4 }, (_, i) => ({
			id: `st${i}`,
			resource_id: `r${i}`,
			path: `${USER}/Cache/artistEffect/img${i}.png`,
		}));
		for (let mask = 0; mask < 16; mask++) {
			const images = new Set(
				stickers.filter((_, i) => (mask & (1 << i)) !== 0).map((s) => s.path),
			);
			const { records } = classifyDraft(draft({ stickers }), {
				...opts,
				exists: () => true,
				stillPicture: (p) => images.has(p),
			});
			for (const s of stickers)
				expect(find(records, "stickers", s.id).class).toBe(
					images.has(s.path) ? "local-cache" : "not-supported",
				);
		}
	});

	test("a cached kind that is drawn stays local-cache", () => {
		const d = draft({
			effects: [
				{
					id: "lu",
					type: "lut",
					path: `${USER}/Resources/Lut/fake/fake.cube`,
				},
				{ id: "fi", type: "filter", path: BUNDLE, resource_id: "r" },
			],
			stickers: [
				{ id: "st", path: `${USER}/Cache/music/song.mp3`, resource_id: "r" },
			],
			audios: [
				{ id: "mu", type: "music", path: `${USER}/Cache/music/song.mp3` },
			],
		});
		// the sticker file passes import's picture check (here: the fake says so for that one file)
		const { records } = classifyDraft(d, {
			...opts,
			stillPicture: (p) => p.endsWith("song.mp3"),
		});
		for (const [kind, id] of [
			["effects", "lu"],
			["effects", "fi"],
			["stickers", "st"],
			["audios", "mu"],
		] as const)
			expect(find(records, kind, id).class).toBe("local-cache");
	});

	test("a cached sticker that import cannot open as a picture, and a lookup outside User Data, are not drawn", () => {
		const d = draft({
			stickers: [{ id: "fo", path: BUNDLE, resource_id: "r" }],
			effects: [
				{
					id: "ap",
					type: "filter",
					path: `${APP}/Resources/DefaultAdjustBundle/merge_all_adjust_color`,
				},
			],
		});
		const { records } = classifyDraft(d, {
			...opts,
			stillPicture: () => false,
		});
		for (const [kind, id] of [
			["stickers", "fo"],
			["effects", "ap"],
		] as const) {
			const r = find(records, kind, id);
			expect(r).toMatchObject({ class: "not-supported", present: true });
			expect(r.reason).toContain(
				"is not drawn by Fishcut (in this Mac's CapCut cache)",
			);
		}
	});

	test("a text with a CapCut text template is drawn, its template look is not", () => {
		const d = draft({
			texts: [
				{
					id: "tx",
					type: "text",
					content: "{}",
					caption_template_info: { resource_id: "r", path: BUNDLE },
				},
			],
		});
		const { records } = classifyDraft(d, opts);
		expect(find(records, "texts", "tx")).toMatchObject({
			class: "rendered",
			feature: "text-basic",
		});
		expect(find(records, "texts", "tx", "text_template")).toMatchObject({
			class: "not-supported",
			feature: "text-templates",
			present: true,
		});
	});

	test("a native inline text effect is drawn as text, its effect bundle is not", () => {
		const d = draft({
			texts: [
				{
					id: "tx-effect",
					type: "text",
					content: JSON.stringify({
						styles: [
							{
								effectStyle: { id: "effect-id", path: BUNDLE },
							},
						],
					}),
				},
			],
		});
		const { records } = classifyDraft(d, opts);
		expect(find(records, "texts", "tx-effect")).toMatchObject({
			class: "rendered",
			feature: "text-basic",
		});
		expect(find(records, "texts", "tx-effect", "text_effect")).toMatchObject({
			class: "not-supported",
			feature: "text-effect",
			location: "cache",
			present: true,
		});
	});

	test("an emoji sticker is drawn as a glyph even when it also has a path, as import does", () => {
		const d = draft({
			stickers: [{ id: "em", path: BUNDLE, unicode: "x", resource_id: "r" }],
		});
		expect(
			find(classifyDraft(d, opts).records, "stickers", "em"),
		).toMatchObject({ class: "rendered", feature: "sticker" });
	});

	test("kinds the import does not read are not rendered", () => {
		const d = draft({
			chromas: [{ id: "c1", color: "#00FF00FF" }],
			green_screens: [{ id: "c2" }],
			color_curves: [{ id: "c3" }],
			hsl_curves: [{ id: "c4" }],
			primary_color_wheels: [{ id: "c5" }],
			log_color_wheels: [{ id: "c6" }],
			audio_pitch_shifts: [{ id: "c7" }],
			material_colors: [
				{ id: "c8", is_color_clip: true, solid_color: "#FF0000" },
				{
					id: "c9",
					is_color_clip: false,
					solid_color: "",
					gradient_colors: [],
				},
			],
			effects: [
				{ id: "a1", type: "vignette", value: 0.4 },
				{ id: "a2", type: "vignette", value: 0 },
			],
		});
		const { records } = classifyDraft(d, opts);
		for (const [kind, id] of [
			["green_screens", "c2"],
			["color_curves", "c3"],
			["hsl_curves", "c4"],
			["primary_color_wheels", "c5"],
			["log_color_wheels", "c6"],
			["audio_pitch_shifts", "c7"],
			["material_colors", "c8"],
			["effects", "a1"],
		] as const)
			expect(`${kind} ${find(records, kind, id).class}`).toBe(
				`${kind} not-supported`,
			);
		expect(find(records, "chromas", "c1")).toMatchObject({
			class: "rendered",
			feature: "chroma",
		});
		// an entry that holds nothing to draw stays rendered
		expect(find(records, "material_colors", "c9").class).toBe("rendered");
		expect(find(records, "effects", "a2").class).toBe("rendered");
	});
});

describe("classifyDraft and import cannot disagree silently", () => {
	const temp = mkdtempSync(join(tmpdir(), "capcut-resources-test-"));
	afterAll(() => rmSync(temp, { recursive: true, force: true }));
	writeSyntheticDrafts(join(temp, "src"));
	const SRC = join(temp, "src/synthetic-basic");
	const SEG_A = "5EED0010-0000-4000-8000-000000000001";
	const ENTRY = "5EEDAB00-0000-4000-8000-000000000001";
	const TIMELINES = [
		"draft_info.json",
		"Timelines/5EED0002-0000-4000-8000-000000000001/draft_info.json",
	];
	const media = (r: { path: string }) =>
		r.path.startsWith(`${SYNTHETIC_MEDIA}/`)
			? { rel: `media/${r.path.split("/").pop()}`, sha256: "a".repeat(64) }
			: undefined;
	type Info = {
		tracks: { segments: { id: string; extra_material_refs: string[] }[] }[];
		materials: { [list: string]: unknown[] };
	};
	let n = 0;
	/** The synthetic basic draft with one more entry owned by 조각 a; what import makes of 조각 a and what the classifier says. */
	const SEG_B = "5EED0010-0000-4000-8000-000000000002";
	type Extra = { id: string; list: string; entry: { [k: string]: unknown } };
	/**
	 * `entry` (id ENTRY) is owned by the 조각s `on` (조각 a by default); `before` are entries 조각 a owns ahead of it.
	 */
	function probe(
		list: string,
		entry: { [k: string]: unknown } | undefined,
		before: Extra[] = [],
		on: string[] = [SEG_A],
	) {
		const dir = join(temp, `probe-${n++}`);
		let info: Info | undefined;
		for (const rel of [
			...TIMELINES,
			"draft_meta_info.json",
			"draft_virtual_store.json",
			"key_value.json",
			"timeline_layout.json",
			"Timelines/project.json",
		]) {
			let text = readFileSync(join(SRC, rel), "utf8");
			if (entry && TIMELINES.includes(rel)) {
				const j = JSON.parse(text) as Info;
				for (const t of j.tracks)
					for (const s of t.segments) {
						if (s.id === SEG_A)
							s.extra_material_refs.push(...before.map((b) => b.id));
						if (on.includes(s.id)) s.extra_material_refs.push(ENTRY);
					}
				for (const b of before)
					j.materials[b.list] = [
						...(j.materials[b.list] ?? []),
						{ ...b.entry, id: b.id },
					];
				j.materials[list] = [
					...(j.materials[list] ?? []),
					{ ...entry, id: ENTRY },
				];
				info = j;
				text = JSON.stringify(j);
			}
			mkdirSync(join(dir, rel, ".."), { recursive: true });
			writeFileSync(join(dir, rel), text);
		}
		const { doc } = draftToDocument(readDraftFolder(dir), { media });
		const seg = doc.tracks
			.flatMap((t) => t.segments)
			.find((s) => s.id === SEG_A);
		const record = info
			? classifyDraft(info, opts).records.find(
					(r) => r.id === ENTRY && r.role === "item",
				)
			: undefined;
		return { props: JSON.stringify(seg?.props), record };
	}
	const base = probe("", undefined).props;
	const cases: [string, { [k: string]: unknown }][] = [
		...[...Object.keys(ADJUST_TYPES), ...ADJUST_NOT_DRAWN].map(
			(type) =>
				["effects", { type, value: 0.4, path: "" }] as [
					string,
					{ [k: string]: unknown },
				],
		),
		["effects", { type: "glitch", value: 0.4, path: BUNDLE }],
		[
			"effects",
			{ type: "lut", value: 0.8, path: `${USER}/Resources/Lut/fake/fake.cube` },
		],
		["effects", { type: "filter", value: 0.8, path: BUNDLE }],
		[
			"effects",
			{
				type: "lut",
				value: 0.8,
				path: `${APP}/Resources/DefaultAdjustBundle/merge_all_adjust_color`,
			},
		],
		...[...Object.keys(MASK_TYPES), "geometric"].map(
			(shape) =>
				[
					"common_mask",
					{
						resource_type: shape,
						path: BUNDLE,
						config: { width: 0.3, height: 0.3, centerX: 0.1 },
					},
				] as [string, { [k: string]: unknown }],
		),
		...[
			"transitions",
			"video_effects",
			"flowers",
			"text_templates",
			"chromas",
			"green_screens",
			"color_curves",
			"hsl_curves",
			"primary_color_wheels",
			"log_color_wheels",
			"audio_pitch_shifts",
		].map(
			(list) =>
				[
					list,
					{ path: BUNDLE, resource_id: "r", value: 0.5, intensity: 0.5 },
				] as [string, { [k: string]: unknown }],
		),
		["material_colors", { is_color_clip: true, solid_color: "#FF0000" }],
	];
	test.each(cases)(
		"%s %o: the classifier calls it drawn exactly when import changes the 조각",
		(list, entry) => {
			const { props, record } = probe(list, entry);
			expect(record).toBeDefined();
			const drawn = props !== base;
			expect({ list, entry, class: record?.class, drawn }).toEqual({
				list,
				entry,
				class: drawn
					? record?.class === "local-cache"
						? "local-cache"
						: "rendered"
					: "not-supported",
				drawn,
			});
		},
	);

	// #1483 (e7bc13bb8, d9eb0a422): draw only the first exclusively owned lookup of each clip.
	test("sharing any subset of lookup tables selects the first remaining private table", () => {
		const ids = ["a", "b", "c", "d"];
		const effects = ids.map((id, index) => ({
			id,
			type: "lut",
			value: (index + 1) / 5,
			path: `${USER}/Resources/Lut/fake/fake.cube`,
		}));
		for (let mask = 0; mask < 16; mask++) {
			const shared = ids.filter((_, index) => (mask & (1 << index)) !== 0);
			const first = ids.find((id) => !shared.includes(id));
			const d = draft({ effects }, [
				{
					segments: [
						{ id: "main", extra_material_refs: ids },
						{ id: "other", extra_material_refs: shared },
					],
				},
			]);
			const { records } = classifyDraft(d, opts);
			for (const id of ids)
				expect(find(records, "effects", id).class).toBe(
					id === first ? "local-cache" : "not-supported",
				);
		}
	});

	test("only a 조각's first colour lookup is drawn; a later one and a shared one are not-supported, as import draws", () => {
		// one table in this Mac's cache; the strength tells the entries apart
		const lut = (value: number) => ({
			type: "lut",
			value,
			path: `${USER}/Resources/Lut/fake/fake.cube`,
		});
		const FIRST = "5EEDAB00-0000-4000-8000-000000000002";
		const firstOnly = probe("effects", lut(0.8)).props;
		const later = probe("effects", lut(0.5), [
			{ id: FIRST, list: "effects", entry: lut(0.8) },
		]);
		const shared = probe("effects", lut(0.6), [], [SEG_A, SEG_B]);
		// import: the second lookup changes nothing past the first, the shared one changes nothing at all
		expect(later.props).toBe(firstOnly);
		expect(shared.props).toBe(base);
		for (const r of [later.record, shared.record]) {
			expect(r?.class).toBe("not-supported");
			expect(r?.reason).toContain("is not drawn by Fishcut");
		}
		expect(later.record?.reason).toContain(
			"more colour lookup entries are not drawn",
		);
		// a shared lookup ahead of an own one does not push the own one out of first place
		const SHARED = "5EEDAB00-0000-4000-8000-000000000003";
		const d = draft(
			{
				effects: [
					{ ...lut(0.6), id: SHARED },
					{ ...lut(0.8), id: "own" },
				],
			},
			[
				{
					segments: [
						{ id: "s1", extra_material_refs: [SHARED, "own"] },
						{ id: "s2", extra_material_refs: [SHARED] },
					],
				},
			],
		);
		const rs = classifyDraft(d, opts).records;
		expect(find(rs, "effects", "own").class).toBe("local-cache");
		expect(find(rs, "effects", SHARED).class).toBe("not-supported");
	});
});
