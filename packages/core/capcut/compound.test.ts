// A CapCut compound 조각 (`materials.drafts`, `type: combination`) on the synthetic draft in the samples' shape
// (synthetic-compound, all values plainly fake, #1368): the import makes a 복합 조각 whose inner timeline is the entry's
// draft, the draft writes back byte for byte, an edit of the outer 조각 writes like a video 조각, and what cannot be
// written yet (a new compound 조각) is refused with the reason from unmapped.ts.
import { afterAll, describe, expect, test } from "bun:test";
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
import { CommandRunner, createDefaultCommands } from "../commands/index.ts";
import {
	COMPOUND_KIND,
	type VideoDocument,
	validateDocument,
} from "../document/index.ts";
import type { Json } from "../kernel/index.ts";
import { createDefaultKinds } from "../kinds/index.ts";
import { layoutBlock, Planner } from "../planner/index.ts";
import {
	DraftWriteUnsupported,
	documentToDraft,
	draftToDocument,
} from "./document.ts";
import {
	type DraftFolder,
	readDraftFolder,
	readDraftJsonFile,
	writeDraftFolder,
} from "./draft/draft-folder.ts";
import { serializeJson } from "./json-lossless.ts";
import { classifyDraft } from "./resources.ts";
import {
	COMPOUND_IDS,
	SYNTHETIC_MEDIA,
	writeSyntheticDrafts,
} from "./synthetic-drafts.ts";
import {
	COMPOUND_DRAWN,
	COMPOUND_LOOK_NOT_DRAWN,
	COMPOUND_NOT_READ,
	COMPOUND_PICTURE,
	COMPOUND_UNMAPPED,
} from "./unmapped.ts";

const temp = mkdtempSync(join(tmpdir(), "capcut-compound-test-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));
writeSyntheticDrafts(join(temp, "src"));
const kinds = createDefaultKinds();
const runner = new CommandRunner(kinds, createDefaultCommands());
const TIMELINE =
	"Timelines/5EED0002-0000-4000-8000-000000000001/draft_info.json";

const media = (r: { path: string }) =>
	r.path.startsWith(`${SYNTHETIC_MEDIA}/`)
		? { rel: `media/${r.path.split("/").pop()}`, sha256: "a".repeat(64) }
		: undefined;

function load(dir = join(temp, "src", "synthetic-compound")) {
	const draft = readDraftFolder(dir);
	const r = draftToDocument(draft, { media });
	return {
		draft,
		report: r.report,
		doc: JSON.parse(JSON.stringify(r.doc)) as VideoDocument,
	};
}

/** synthetic-compound with `change` applied to both timeline files. */
let n = 0;
function variant(change: (info: { [k: string]: Json }) => void): string {
	const root = join(temp, `variant-${n++}`);
	writeSyntheticDrafts(root);
	const dir = join(root, "synthetic-compound");
	for (const rel of ["draft_info.json", TIMELINE]) {
		const file = join(dir, rel);
		const info = JSON.parse(readFileSync(file, "utf8"));
		change(info);
		writeFileSync(file, JSON.stringify(info));
	}
	return dir;
}

function written(doc: VideoDocument, draft: DraftFolder) {
	const out = documentToDraft(doc, draft);
	const dir = join(temp, `out-${n++}`);
	writeDraftFolder(out, dir);
	return {
		dir,
		info: JSON.parse(readFileSync(join(dir, draft.timelinePath), "utf8")),
		changed: out.files.filter(
			(f) =>
				f.kind === "json" &&
				(!existsSync(join(draft.root, f.path)) ||
					serializeJson(f.doc) !==
						readFileSync(join(draft.root, f.path), "utf8")),
		).length,
	};
}

function apply(
	doc: VideoDocument,
	type: string,
	params: { [k: string]: Json },
) {
	const r = runner.apply(doc, { type, params }, { actor: "human" });
	if (!r.ok) throw new Error(`${type}: ${JSON.stringify(r.errors)}`);
	return r.doc;
}

describe("import", () => {
	test("a compound reads tracking boxes from the outer folder and moves the supported follower", () => {
		const trackingId = "5EEDFF00-0000-4000-8000-000000000666";
		const assetId = "5EEDFF00-0000-4000-8000-000000000667";
		const trackingFolder = "materials/videoTracking/nested-tracking";
		const box = {
			pts: 1_000_000,
			left: 0.1,
			right: 0.2,
			top: 0.1,
			bottom: 0.2,
		};
		const stickers: (Record<string, Json> | undefined)[] = [
			undefined,
			{ unicode: "★" },
			{ path: `${SYNTHETIC_MEDIA}/sticker.png` },
			{ path: `${SYNTHETIC_MEDIA}/animated-sticker`, sequence_type: true },
		];
		for (const sticker of stickers) {
			const dir = variant((info) => {
				const outer = info.materials as {
					drafts: {
						draft: {
							materials: Record<string, Json>;
							tracks: { segments: { id: string; material_id: string }[] }[];
						};
					}[];
				};
				const inner = outer.drafts[0]?.draft;
				if (!inner)
					throw new Error("synthetic compound is missing its inner draft");
				const follower = inner.tracks
					.flatMap((t) => t.segments)
					.find((s) => s.id === COMPOUND_IDS.innerText);
				if (!follower)
					throw new Error("synthetic compound is missing its text segment");
				if (sticker) {
					follower.material_id = assetId;
					inner.materials.stickers = [{ id: assetId, ...sticker }];
				}
				inner.materials.video_trackings = [
					{
						id: trackingId,
						enable_video_tracking: true,
						trackers: [
							{
								src_segment_id: follower.id,
								target_segment_id: COMPOUND_IDS.innerA,
								data_path: trackingFolder,
							},
						],
					},
				];
			});
			const folder = join(dir, trackingFolder);
			mkdirSync(folder, { recursive: true });
			writeFileSync(
				join(folder, "data.json"),
				JSON.stringify({
					data: [box, { ...box, pts: 1_500_000, left: 0.3, right: 0.4 }],
				}),
			);
			const input = readDraftFolder(dir);
			const { doc, report } = draftToDocument(input, {
				media: (r) => {
					const file = media(r);
					return file && r.kind === "photo"
						? { ...file, width: 50, height: 50 }
						: file;
				},
			});
			const compound = doc.assets.find(
				(asset) => asset.id === COMPOUND_IDS.picture,
			);
			const follower = compound?.timeline?.tracks
				.flatMap((t) => t.segments)
				.find((s) => s.id === COMPOUND_IDS.innerText);
			expect(follower).toBeDefined();
			const info = JSON.parse(
				readFileSync(join(dir, input.timelinePath), "utf8"),
			);
			const record = classifyDraft(info, {
				cacheRoots: [],
				exists: () => false,
				readDraftJson: (relative) => readDraftJsonFile(dir, relative),
			}).records.find((row) => row.id === trackingId);
			expect(record?.kind).toBe("drafts/video_trackings");
			if (sticker?.sequence_type) {
				expect(record?.class).toBe("not-supported");
				expect(follower?.keyframes?.x).toBeUndefined();
				expect(report.undrawn.some((row) => row.id === trackingId)).toBe(true);
			} else {
				expect(record?.class).toBe("rendered");
				expect(
					follower?.keyframes?.x?.find((key) => key.at_us === 500_000)?.value,
				).toBeCloseTo(0.4, 4);
				expect(report.undrawn.some((row) => row.id === trackingId)).toBe(false);
			}
		}
	});

	test("the compound 조각 becomes a 복합 조각 whose inner timeline is the entry's draft", () => {
		const { doc, report } = load();
		expect(validateDocument(doc, kinds)).toEqual([]);
		const outer = doc.tracks[0]?.segments[0];
		expect(outer).toMatchObject({
			id: COMPOUND_IDS.outer,
			kind: COMPOUND_KIND,
			asset_id: COMPOUND_IDS.picture,
			at_us: 0,
			duration_us: 1_500_000,
			source: { in_us: 500_000, out_us: 3_500_000 },
		});
		expect(outer?.props).toMatchObject({ x: 0.5, scale_x: 0.5, scale_y: 0.5 });
		const asset = doc.assets.find((a) => a.id === COMPOUND_IDS.picture);
		expect(asset?.props).toMatchObject({
			duration_us: 4_000_000,
			width: 640,
			height: 360,
		});
		const inner = asset?.timeline?.tracks.flatMap((t) =>
			t.segments.map((s) => [t.type, s.kind, s.id, s.at_us, s.duration_us]),
		);
		expect(inner).toEqual([
			["visual", "video", COMPOUND_IDS.innerA, 0, 2_000_000],
			["visual", "video", COMPOUND_IDS.innerB, 2_000_000, 2_000_000],
			["visual", "text", COMPOUND_IDS.innerText, 1_000_000, 2_000_000],
			["audio", "audio", COMPOUND_IDS.innerSound, 0, 4_000_000],
		]);
		// the inner music's fades come in as they are
		const music = asset?.timeline?.tracks
			.flatMap((t) => t.segments)
			.find((x) => x.id === COMPOUND_IDS.innerSound);
		expect([music?.props.fade_in_us, music?.props.fade_out_us]).toEqual([
			1_000_000, 500_000,
		]);
		// the drafts entry rides with the outer 조각, whole, as the reference copy the writer writes back
		const owned = outer?.capcut?.owned_entries as { list: string }[];
		expect(owned[0]?.list).toBe("drafts");
		expect(report.capcutKind).toEqual([]);
		expect(report.mediaPresent).toBe(3);
	});

	// #1368 (884d8a8c0): the outer source interval selects which inner clip is drawn at each timeline time.
	test("generated times on both sides of an inner cut choose the matching source segment", () => {
		const { doc } = load();
		const planner = new Planner(doc, {
			text: (r) =>
				layoutBlock(r, (t) => r.size * Array.from(t).length, {
					ascent: r.size,
					descent: 0,
				}),
		});
		for (let frame = 0; frame < 45; frame += 3) {
			const time = (frame * 1_000_000) / 30;
			const inner = 500_000 + 2 * time;
			const video = planner.frame(frame).ops.find((o) => o.kind === "video");
			const wanted =
				inner < 2_000_000 ? COMPOUND_IDS.innerA : COMPOUND_IDS.innerB;
			expect(video?.segment_id).toBe(`${COMPOUND_IDS.outer}/${wanted}`);
		}
	});

	test("the planner draws the inner 조각 at the mapped inner time (inner 0.5 s + 2 x outer time)", () => {
		const { doc } = load();
		const plan = new Planner(doc, {
			text: (r) =>
				layoutBlock(r, (t) => r.size * Array.from(t).length, {
					ascent: r.size,
					descent: 0,
				}),
		}).frame(15);
		const video = plan.ops.find((o) => o.kind === "video");
		expect(video?.segment_id).toBe(
			`${COMPOUND_IDS.outer}/${COMPOUND_IDS.innerA}`,
		);
		expect(video && "source_us" in video ? video.source_us : -1).toBe(
			1_500_000,
		);
	});

	test("the classifier calls the entry rendered and lists the inner resources with the drafts/ prefix", () => {
		const info = JSON.parse(
			readFileSync(join(temp, "src", "synthetic-compound", TIMELINE), "utf8"),
		);
		const { records } = classifyDraft(info, {
			cacheRoots: [],
			exists: () => false,
		});
		const c = records.filter((r) => r.feature === "compound");
		expect(c.map((r) => [r.kind, r.role, r.class])).toEqual([
			["videos", "item", "rendered"],
			["drafts", "item", "rendered"],
			["drafts", "draft_file_path", "rendered"],
		]);
		expect(c[0]?.reason).toBe(COMPOUND_PICTURE);
		expect(c[1]?.reason).toBe(COMPOUND_DRAWN);
		expect(records.some((r) => r.kind === "drafts/videos")).toBe(true);
		expect(records.filter((r) => r.class === "not-supported")).toEqual([]);
	});

	test("a background fill on the compound 조각 keeps it kind capcut with the reason; so does an inner draft that repeats an outer id", () => {
		const cropped = load(
			variant((info) => {
				const c = (info.materials as { canvases: { [k: string]: Json }[] })
					.canvases[0] as { [k: string]: Json };
				c.color = "#FF0000FF";
			}),
		);
		expect(cropped.report.capcutKind.map((c) => c.id)).toEqual([
			COMPOUND_IDS.outer,
		]);
		expect(cropped.report.capcutKind[0]?.reason).toStartWith(
			`${COMPOUND_LOOK_NOT_DRAWN} (backdrop`,
		);
		// the inner assets of a compound that stayed kind capcut are not left behind
		expect(cropped.doc.assets.map((a) => a.kind)).toEqual(["capcut"]);
		const clash = load(
			variant((info) => {
				const entry = (info.materials as { drafts: { [k: string]: Json }[] })
					.drafts[0] as { draft: { tracks: { id: string }[] } };
				(entry.draft.tracks[0] as { id: string }).id = (
					info.tracks as { id: string }[]
				)[0]?.id as string;
			}),
		);
		expect(clash.report.capcutKind[0]?.reason).toStartWith(
			`${COMPOUND_NOT_READ}: the inner draft repeats the id`,
		);
	});
});

describe("one verdict: the classifier, the import and the writer agree (unmapped.ts compoundVerdict)", () => {
	const SEG = COMPOUND_IDS.outer;
	type Info = { [k: string]: Json } & {
		materials: { [list: string]: { [k: string]: Json }[] };
		tracks: { id: string; segments: { [k: string]: Json }[] }[];
	};
	const outerSeg = (info: Info) =>
		info.tracks[0]?.segments[0] as { [k: string]: Json };
	const addRef = (info: Info, list: string, entry: { [k: string]: Json }) => {
		info.materials[list] = [...(info.materials[list] ?? []), entry];
		(outerSeg(info).extra_material_refs as string[]).push(entry.id as string);
	};
	const cases: [string, ((info: Info) => void) | undefined, string][] = [
		["as made", undefined, "drawn"],
		[
			"a background colour",
			(info) => {
				(info.materials.canvases?.[0] as { [k: string]: Json }).color =
					"#FF0000FF";
			},
			`${COMPOUND_LOOK_NOT_DRAWN} (backdrop, backdrop_color)`,
		],
		[
			"an inner draft that repeats an outer id",
			(info) => {
				const entry = info.materials.drafts?.[0] as {
					draft: { tracks: { id: string }[] };
				};
				(entry.draft.tracks[0] as { id: string }).id = info.tracks[0]
					?.id as string;
			},
			`${COMPOUND_NOT_READ}: the inner draft repeats the id ${"5EED0050-0000-4000-8000-000000000101"}`,
		],
		[
			"a drafts entry that is not a combination",
			(info) => {
				(info.materials.drafts?.[0] as { [k: string]: Json }).type = "other";
			},
			`${COMPOUND_NOT_READ}: the drafts entry is not a combination that holds a draft`,
		],
		[
			"an inner draft without an id",
			(info) => {
				const entry = info.materials.drafts?.[0] as {
					draft: { [k: string]: Json };
				};
				delete entry.draft.id;
			},
			`${COMPOUND_NOT_READ}: draft has no id`,
		],
		[
			"an inner draft with duplicate 조각 ids",
			(info) => {
				const entry = info.materials.drafts?.[0] as {
					draft: { tracks: { segments: { id: string }[] }[] };
				};
				const segments = entry.draft.tracks[0]?.segments;
				if (!segments?.[1]) throw new Error("fixture has no second 조각");
				segments[1].id = COMPOUND_IDS.innerA;
			},
			`${COMPOUND_NOT_READ}: the inner draft repeats the id ${COMPOUND_IDS.innerA}`,
		],
		[
			"an empty source range on the outer 조각",
			(info) => {
				outerSeg(info).source_timerange = { start: 500_000, duration: 0 };
			},
			`${COMPOUND_NOT_READ}: the 조각 has no usable source_timerange`,
		],
		[
			"a fade on the outer 조각",
			(info) =>
				addRef(info, "audio_fades", {
					id: "5EED0061-0000-4000-8000-000000000301",
					type: "audio_fade",
					fade_type: 0,
					fade_in_duration: 500000,
					fade_out_duration: 0,
				}),
			`${COMPOUND_LOOK_NOT_DRAWN} (fade_in_us)`,
		],
		[
			"a left-right balance on the outer 조각",
			(info) =>
				addRef(info, "audio_pannings", {
					id: "5EED0062-0000-4000-8000-000000000301",
					type: "audio_panning",
					enable_panning: true,
					panning_value: -0.5,
				}),
			`${COMPOUND_LOOK_NOT_DRAWN} (pan)`,
		],
		[
			"a reversed outer 조각",
			(info) => {
				outerSeg(info).reverse = true;
			},
			`${COMPOUND_LOOK_NOT_DRAWN} (reverse)`,
		],
		[
			"a picture entry of no size",
			(info) => {
				(info.materials.videos?.[0] as { [k: string]: Json }).width = 0;
			},
			`${COMPOUND_NOT_READ}: the picture entry's size or duration is not positive`,
		],
	];
	// #1368 (884d8a8c0), #1309 (ce55ec33f): a compound with nonzero balance on its outer clip cannot draw that balance.
	test("compound import and classification agree across both directions of a generated pan", () => {
		for (let step = -5; step <= 5; step++) {
			if (step === 0) continue;
			const dir = variant((raw) =>
				addRef(raw as Info, "audio_pannings", {
					id: "5EED0062-0000-4000-8000-000000000301",
					type: "audio_panning",
					enable_panning: true,
					panning_value: step / 5,
				}),
			);
			const records = classifyDraft(
				JSON.parse(readFileSync(join(dir, TIMELINE), "utf8")),
				{ cacheRoots: [], exists: () => false },
			).records.filter((r) => r.feature === "compound");
			const { doc, report } = load(dir);
			const reason = `${COMPOUND_LOOK_NOT_DRAWN} (pan)`;
			expect(doc.tracks[0]?.segments[0]?.kind).toBe("capcut");
			expect(report.capcutKind.find((c) => c.id === SEG)?.reason).toBe(reason);
			expect(records.map((r) => [r.class, r.reason])).toEqual(
				Array.from({ length: 3 }, () => ["not-supported", reason]),
			);
		}
	});

	for (const [name, change, expected] of cases)
		test(name, () => {
			const dir = change
				? variant(change as (info: { [k: string]: Json }) => void)
				: join(temp, "src", "synthetic-compound");
			const info = JSON.parse(readFileSync(join(dir, TIMELINE), "utf8"));
			const records = classifyDraft(info, {
				cacheRoots: [],
				exists: () => false,
			}).records.filter((r) => r.feature === "compound");
			const { doc, report } = load(dir);
			const kind = doc.tracks[0]?.segments[0]?.kind;
			if (expected === "drawn") {
				expect(records.map((r) => r.class)).toEqual([
					"rendered",
					"rendered",
					"rendered",
				]);
				expect(kind).toBe(COMPOUND_KIND);
				return;
			}
			expect(records.map((r) => [r.class, r.reason])).toEqual([
				["not-supported", expected],
				["not-supported", expected],
				["not-supported", expected],
			]);
			expect(kind).toBe("capcut");
			expect(report.capcutKind.find((c) => c.id === SEG)?.reason).toBe(
				expected,
			);
			// nothing of the inner draft is reported or kept for a compound that stayed kind capcut
			expect(
				report.undrawn.some((u) =>
					u.id.startsWith("5EED0010-0000-4000-8000-0000000002"),
				),
			).toBe(false);
			expect(doc.assets.map((a) => a.kind)).toEqual(["capcut"]);
		});
});

describe("write", () => {
	// #1368 (884d8a8c0): editing the outer interval must never rewrite its nested draft or change its playback speed.
	test("trimming an imported compound applies its source-clock mapping and preserves every nested field", () => {
		const { draft, doc } = load();
		const original = JSON.parse(
			readFileSync(join(draft.root, draft.timelinePath), "utf8"),
		).materials.drafts;
		for (let i = 1; i <= 9; i++) {
			const duration = 100_000 * i;
			const changed = apply(doc, "segment.trim", {
				segment_id: COMPOUND_IDS.outer,
				edge: "end",
				to_us: duration,
			});
			const { info } = written(changed, draft);
			const outer = info.tracks[0].segments[0];
			expect(outer.target_timerange).toEqual({ start: 0, duration });
			expect(outer.source_timerange).toEqual({
				start: 500_000,
				duration: duration * 2,
			});
			expect(info.materials.drafts).toEqual(original);
		}
	});

	test("an unedited import writes every file back byte for byte", () => {
		const { draft, doc } = load();
		expect(written(doc, draft).changed).toBe(0);
	});

	test("trimming the outer 조각 and setting its opacity and volume write its own fields like a video 조각; the inner draft stays", () => {
		const { draft, doc } = load();
		let next = apply(doc, "segment.trim", {
			segment_id: COMPOUND_IDS.outer,
			edge: "end",
			to_us: 1_200_000,
		});
		next = apply(next, "segment.set_transform", {
			segment_id: COMPOUND_IDS.outer,
			props: { opacity: 0.5 },
		});
		next = apply(next, "segment.set_audio", {
			segment_id: COMPOUND_IDS.outer,
			props: { volume: 0.25 },
		});
		const w = written(next, draft);
		const seg = w.info.tracks[0].segments[0];
		expect(seg.target_timerange).toEqual({ start: 0, duration: 1_200_000 });
		expect(seg.source_timerange).toEqual({
			start: 500_000,
			duration: 2_400_000,
		});
		expect(seg.clip.alpha).toBe(0.5);
		expect(seg.volume).toBe(0.25);
		const before = JSON.parse(
			readFileSync(join(draft.root, draft.timelinePath), "utf8"),
		).materials.drafts[0];
		expect(w.info.materials.drafts[0]).toEqual(before);
		// it reads back as the same compound 조각
		const again = draftToDocument(readDraftFolder(w.dir), { media }).doc;
		expect(again.tracks[0]?.segments[0]).toMatchObject({
			kind: COMPOUND_KIND,
			duration_us: 1_200_000,
			source: { in_us: 500_000, out_us: 2_900_000 },
		});
		expect(again.tracks[0]?.segments[0]?.props.opacity).toBe(0.5);
	});

	test("a fade cannot be put on the outer 조각, and an inner asset cannot be changed: the writer would lose them", () => {
		const { doc } = load();
		const fade = runner.apply(
			doc,
			{
				type: "segment.set_audio",
				params: {
					segment_id: COMPOUND_IDS.outer,
					props: { fade_in_us: 500_000 },
				},
			},
			{ actor: "human" },
		);
		expect(fade.ok ? "" : fade.errors[0]?.message).toBe(
			"a compound segment has no fade_in_us",
		);
		const inner = runner.apply(
			doc,
			{
				type: "asset.refresh_props",
				params: {
					asset_id: "5EED0020-0000-4000-8000-000000000201",
					props: { width: 360, height: 640 },
				},
			},
			{ actor: "human" },
		);
		expect(inner.ok ? "" : inner.errors[0]?.code).toBe("conflict");
	});

	// #1368, 884d8a8c0. Only an existing outer entry can be written. Splitting or copying creates a new one with no native donor.
	test("new compound pieces from a split or a paste are refused at every tested position", () => {
		const { draft, doc } = load();
		const original = doc.tracks
			.flatMap((t) => t.segments)
			.find((s) => s.id === COMPOUND_IDS.outer);
		if (!original) throw Error("missing compound segment");
		const { kind, asset_id, duration_us, source, props, capcut } = original;
		if (!source || !capcut) throw Error("missing native source and fields");
		const bytes = readFileSync(join(draft.root, draft.timelinePath));
		for (const at of [1, 250_000, 750_000, 1_499_999]) {
			const edits = [
				apply(doc, "segment.split", { segment_id: original.id, at_us: at }),
				apply(doc, "segment.paste", {
					segment: {
						kind,
						asset_id,
						duration_us,
						source: { ...source },
						props,
						capcut: { ...capcut },
					},
					at_us: at,
					to: "overlay",
					id: `copy-${at}`,
				}),
			];
			for (const edited of edits) {
				const added = edited.tracks
					.flatMap((t) => t.segments)
					.find((s) => s.kind === COMPOUND_KIND && s.id !== original.id);
				if (!added) throw Error("the edit did not add a compound segment");
				let causes: readonly string[] = [];
				try {
					documentToDraft(edited, draft);
				} catch (e) {
					if (!(e instanceof DraftWriteUnsupported)) throw e;
					causes = e.causes;
				}
				expect(causes).toContain(`${added.id}: ${COMPOUND_UNMAPPED}`);
				expect(readFileSync(join(draft.root, draft.timelinePath))).toEqual(
					bytes,
				);
			}
		}
	});
});
