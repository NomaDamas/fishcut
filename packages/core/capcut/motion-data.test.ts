// Smart motion, object lock and motion tracking drawn as keyframe columns (motion-data.ts). The rules are hypotheses
// (docs/capcut/field-map.md); these tests state them with plainly fake numbers and check the codec round trip.
import { afterAll, describe, expect, test } from "bun:test";
import {
	cpSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Segment, VideoDocument } from "../document/index.ts";
import { evaluateKeyframes } from "../planner/keyframes.ts";
import { documentToDraft, draftToDocument } from "./document.ts";
import { readDraftFolder, writeDraftFolder } from "./draft/draft-folder.ts";
import {
	bakedMotions,
	composeMotions,
	isIdleTracking,
	type Placed,
	resolveTracking,
} from "./motion-data.ts";
import { SYNTHETIC_MEDIA, writeSyntheticDrafts } from "./synthetic-drafts.ts";

const temp = mkdtempSync(join(tmpdir(), "capcut-motion-data-test-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));
writeSyntheticDrafts(join(temp, "src"));
const media = (r: { path: string }) =>
	r.path.startsWith(`${SYNTHETIC_MEDIA}/`)
		? { rel: `media/${r.path.split("/").pop()}`, sha256: "a".repeat(64) }
		: undefined;
const SEG_A = "5EED0010-0000-4000-8000-000000000001";
const MAT_A = "5EED0020-0000-4000-8000-000000000001";
const rest: Placed = { x: 0, y: 0, scale_x: 1, scale_y: 1, rotation: 0 };
const key = (t: number, x: number, y: number, s: number, rot: number) => ({
	time_offset: t,
	position: { x, y },
	scale: { x: s, y: s },
	rotation: rot,
});
const near = (a: number, b: number, d = 1e-9) => Math.abs(a - b) <= d;

describe("baked motion (smart motion, object lock)", () => {
	const video = {
		smart_motion: {
			motion_enable: true,
			keyframes: [
				key(1_500_000, 0.1, 0.2, 1.2, 3),
				key(2_500_000, -0.1, 0, 1.4, 5),
			],
		},
	};
	// the 조각 plays source 1 s .. 4 s at speed 1: a source time t is 조각 time t - 1 s
	const frame = { source: { start: 1_000_000, speed: 1 } };

	test("time_offset is a source time; position is added (CapCut y up, the core's y down), scale multiplies, rotation adds", () => {
		const motions = bakedMotions(video, frame);
		expect(motions).toHaveLength(1);
		const cols = composeMotions(
			{},
			{ ...rest, x: 0.5, scale_x: 2, scale_y: 2, rotation: 10 },
			3_000_000,
			motions,
		);
		if (typeof cols === "string") throw new Error(cols);
		const at = (p: string, t: number) => evaluateKeyframes(cols[p] ?? [], t);
		expect(near(at("x", 500_000), 0.6)).toBe(true);
		expect(near(at("y", 500_000), -0.2)).toBe(true);
		expect(near(at("scale_x", 500_000), 2.4)).toBe(true);
		expect(near(at("rotation", 500_000), 13)).toBe(true);
		// halfway between the two keys the move is linear
		expect(near(at("x", 1_000_000), 0.5)).toBe(true);
		expect(near(at("scale_y", 1_000_000), 2 * 1.3)).toBe(true);
	});

	test("outside the first and last key there is no motion", () => {
		const cols = composeMotions(
			{},
			rest,
			3_000_000,
			bakedMotions(video, frame),
		);
		if (typeof cols === "string") throw new Error(cols);
		for (const t of [0, 100_000, 1_600_000, 3_000_000]) {
			expect(near(evaluateKeyframes(cols.x ?? [], t), 0)).toBe(true);
			expect(near(evaluateKeyframes(cols.scale_x ?? [], t), 1)).toBe(true);
		}
	});

	test("the 조각's own keyframes are the base the motion lies on", () => {
		const own = {
			x: [
				{ at_us: 0, value: 0, interp: "linear" as const },
				{ at_us: 3_000_000, value: 3, interp: "linear" as const },
			],
		};
		const cols = composeMotions(
			own,
			rest,
			3_000_000,
			bakedMotions(video, frame),
		);
		if (typeof cols === "string") throw new Error(cols);
		// own x at 0.5 s is 0.5, the motion adds 0.1
		expect(near(evaluateKeyframes(cols.x ?? [], 500_000), 0.6, 1e-9)).toBe(
			true,
		);
		// own x at 2 s is 2 and the motion is over
		expect(near(evaluateKeyframes(cols.x ?? [], 2_000_000), 2, 1e-9)).toBe(
			true,
		);
	});

	test("a motion that is off, or has no keyframes, draws nothing; a value out of range is refused", () => {
		expect(
			bakedMotions(
				{
					smart_motion: {
						motion_enable: false,
						keyframes: [key(0, 1, 1, 1, 0)],
					},
				},
				frame,
			),
		).toEqual([]);
		expect(
			bakedMotions(
				{ object_locked: { locked_enable: true, keyframes: [] } },
				frame,
			),
		).toEqual([]);
		const big = bakedMotions(
			{
				smart_motion: {
					motion_enable: true,
					keyframes: [key(1_500_000, 50, 0, 1, 0)],
				},
			},
			frame,
		);
		expect(composeMotions({}, rest, 3_000_000, big)).toBe(
			"a value out of range",
		);
	});
});

describe("motion tracking", () => {
	// a tracked 1080x1080 video on a 1080x1920 canvas (contain-fit: shown 1080 wide, 1080 high), a follower from 0
	const info = (enableScale: boolean) => ({
		canvas_config: { width: 1080, height: 1920 },
		materials: {
			videos: [{ id: "mv", type: "video", width: 1080, height: 1080 }],
			texts: [{ id: "follower-text", content: '{"text":"test"}' }],
			video_trackings: [
				{
					enable_video_tracking: true,
					enable_scale: enableScale,
					trackers: [
						{
							src_segment_id: "follower",
							target_segment_id: "target",
							data_path:
								"##_draftpath_placeholder_x_##/materials/videoTracking/t1",
						},
					],
				},
			],
		},
		tracks: [
			{
				segments: [
					{
						id: "target",
						material_id: "mv",
						source_timerange: { start: 10_000_000, duration: 4_000_000 },
						target_timerange: { start: 1_000_000, duration: 2_000_000 },
						clip: { scale: { x: 1, y: 1 } },
					},
					{
						id: "follower",
						material_id: "follower-text",
						source_timerange: null,
						target_timerange: { start: 1_000_000, duration: 2_000_000 },
					},
				],
			},
		],
	});
	const box = (pts: number, cx: number, cy: number, w: number) => ({
		pts,
		left: cx - w / 2,
		right: cx + w / 2,
		top: cy - 0.05,
		bottom: cy + 0.05,
		angle: 0,
		status: 1,
	});
	const data = {
		baseline: [box(11_000_000, 0, 0, 0.2)],
		data: [
			box(10_000_000, 0.4, 0.5, 0.1),
			box(11_000_000, 0.5, 0.5, 0.1),
			box(12_000_000, 0.6, 0.3, 0.2),
		],
	};
	const read = (rel: string) =>
		rel === "materials/videoTracking/t1/data.json" ? data : undefined;

	test("the follower moves by the box centre's travel since the baseline, through the tracked video's shown size; the time goes through the tracked video's speed", () => {
		const m = resolveTracking({
			info: info(false),
			readJson: read,
		}).followers.get("follower")?.[0];
		expect(m).toBeDefined();
		// the target plays source 10 s .. 14 s over 2 s (speed 2) from 1 s on the timeline; the follower starts at 1 s:
		// pts 10 s is its time 0, pts 11 s is 0.5 s, pts 12 s is 1 s
		expect(m?.times).toEqual([0, 500_000, 1_000_000]);
		// shown 1080x1080 on 1080x1920 half canvases: 2 * dU * 1 horizontally, 2 * dV * (1080 / 1920) vertically
		expect(near(m?.at(0).dx ?? 9, -0.2)).toBe(true);
		expect(near(m?.at(500_000).dx ?? 9, 0)).toBe(true);
		expect(near(m?.at(1_000_000).dx ?? 9, 0.2)).toBe(true);
		// the box rose by 0.2 of the video height: CapCut's y is up
		expect(near(m?.at(1_000_000).dy ?? 9, 2 * 0.2 * (1080 / 1920))).toBe(true);
		expect(m?.at(1_000_000).sx).toBe(1);
		// outside the data: no motion
		expect(m?.at(1_500_000)).toEqual({ dx: 0, dy: 0, sx: 1, sy: 1, rot: 0 });
	});

	test("enable_scale scales the follower by the box width ratio; off tracking and missing data make no motion", () => {
		const m = resolveTracking({
			info: info(true),
			readJson: read,
		}).followers.get("follower")?.[0];
		expect(near(m?.at(1_000_000).sx ?? 9, 2)).toBe(true);
		const off = info(false);
		(
			off.materials.video_trackings[0] as { enable_video_tracking: boolean }
		).enable_video_tracking = false;
		expect(resolveTracking({ info: off, readJson: read }).followers.size).toBe(
			0,
		);
		expect(
			resolveTracking({ info: info(false), readJson: () => undefined })
				.followers.size,
		).toBe(0);
	});

	test("CapCut 9.9.0's sticker entry (enabled, `trackers: []`) follows nothing and reports nothing; a real tracker next to it still moves its follower (#1881)", () => {
		const sample = info(false);
		const real = sample.materials.video_trackings[0];
		if (!real) throw new Error("missing synthetic tracking entry");
		// what 9.9.0 saves for a plain sticker: the v3 entry, enabled, with an empty `trackers`
		const sticker = {
			type: "video_tracking",
			version: "v3",
			enable_video_tracking: true,
			enable_scale: false,
			enable_relative_distance: false,
			tracking_time_range: 0,
			trackers: [],
			track_covert_keyframe: false,
		};
		sample.materials.video_trackings.push(sticker as unknown as typeof real);
		for (const readJson of [read, undefined]) {
			const result = resolveTracking({ info: sample, readJson });
			expect([...result.incomplete]).not.toContain(sticker);
		}
		const withFiles = resolveTracking({ info: sample, readJson: read });
		expect(withFiles.followers.has("follower")).toBe(true);
		expect(withFiles.incomplete.size).toBe(0);
		// only the sticker entry: nothing is followed and nothing is incomplete, even without a way to read files
		const alone = info(false);
		alone.materials.video_trackings = [sticker as unknown as typeof real];
		const none = resolveTracking({ info: alone, readJson: undefined });
		expect(none.followers.size).toBe(0);
		expect(none.incomplete.size).toBe(0);
		// an enabled entry with no `trackers` list at all is no sample's shape and stays reported
		expect(isIdleTracking(sticker)).toBe(true);
		expect(isIdleTracking({ enable_video_tracking: true })).toBe(false);
		alone.materials.video_trackings = [
			{ enable_video_tracking: true } as unknown as typeof real,
		];
		expect(
			resolveTracking({ info: alone, readJson: read }).incomplete.size,
		).toBe(1);
	});

	test("uses available siblings, reports unusable boxes, and never reads inactive or unlinked trackers", () => {
		const sample = info(false);
		const active = sample.materials.video_trackings[0];
		if (!active) throw new Error("missing synthetic tracking entry");
		active.trackers.push(
			{
				src_segment_id: "other-follower",
				target_segment_id: "target",
				data_path: "materials/videoTracking/b",
			},
			{
				src_segment_id: "unlinked",
				target_segment_id: "target",
				data_path: "materials/videoTracking/unlinked",
			},
		);
		sample.tracks[0]?.segments.push({
			id: "other-follower",
			material_id: "follower-text",
			source_timerange: null,
			target_timerange: { start: 1_000_000, duration: 200_000 },
		});
		sample.materials.video_trackings.push({
			...active,
			enable_video_tracking: false,
		});
		const reads: string[] = [];
		const result = resolveTracking({
			info: sample,
			readJson: (path) => {
				reads.push(path);
				if (path.endsWith("/b/data.json")) {
					return {
						data: [
							box(13_000_000, 0.4, 0.5, 0.1), // outside this follower's time window
							{ ...box(10_000_000, 0.4, 0.5, 0.1), bottom: 0 }, // inverted bounds
						],
					};
				}
				return read(path);
			},
		});
		expect(reads).toEqual([
			"materials/videoTracking/t1/data.json",
			"materials/videoTracking/b/data.json",
		]);
		expect([...result.followers.keys()]).toEqual(["follower"]);
		expect([...result.incomplete]).toEqual([active]);
	});

	// #1464 (c9496d942), #1475 (c51128ae8), #1881 (de64f93c2).
	test("each available tracking range contributes one motion and only missing ranges make an entry incomplete", () => {
		for (let available = 0; available < 16; available++) {
			const sample = info(false);
			const active = sample.materials.video_trackings[0];
			if (!active) throw new Error("missing tracking fixture");
			active.trackers = Array.from({ length: 4 }, (_, i) => ({
				src_segment_id: "follower",
				target_segment_id: "target",
				data_path: `materials/videoTracking/r${i}`,
			}));
			const idle = { ...active, trackers: [] };
			const split = available % 4;
			sample.materials.video_trackings = [
				...Array.from({ length: split }, () => ({ ...idle })),
				active,
				...Array.from({ length: 3 - split }, () => ({ ...idle })),
			];
			const expected: number[] = [];
			const byPath = new Map<string, typeof data>();
			for (let i = 0; i < 4; i++) {
				if (!(available & (1 << i))) continue;
				const start = 10_000_000 + i * 800_000;
				const first = box(start, 0.3, 0.5, 0.2);
				byPath.set(`materials/videoTracking/r${i}/data.json`, {
					baseline: [first],
					data: [first, box(start + 100_000, 0.4, 0.5, 0.2)],
				});
				expected.push(i * 400_000); // source plays at 2x
			}
			const result = resolveTracking({
				info: sample,
				readJson: (path) => byPath.get(path),
			});
			expect(
				(result.followers.get("follower") ?? [])
					.map((motion) => motion.from)
					.sort((a, b) => a - b),
			).toEqual(expected);
			expect([...result.incomplete]).toEqual(available === 15 ? [] : [active]);
		}
	});

	// #1475 (c51128ae8): the importer and writer must use every range of a tracked caption.
	test("generated disjoint tracking intervals all move the caption and round-trip without synthesized keyframes", () => {
		const caption = "5EED0010-0000-4000-8000-000000000003";
		for (let count = 1; count <= 4; count++) {
			const dir = join(temp, `tracking-roundtrip-${count}`);
			cpSync(join(temp, "src/synthetic-basic"), dir, { recursive: true });
			const trackers = Array.from({ length: count }, (_, i) => ({
				src_segment_id: caption,
				target_segment_id: SEG_A,
				data_path: `materials/videoTracking/fixture-${i}`,
			}));
			for (const path of [
				"draft_info.json",
				"Timelines/5EED0002-0000-4000-8000-000000000001/draft_info.json",
			]) {
				const file = join(dir, path);
				const raw = JSON.parse(readFileSync(file, "utf8"));
				raw.materials.video_trackings = [
					{
						id: "FA4E0000-0000-4000-8000-000000000005",
						enable_video_tracking: true,
						trackers,
					},
				];
				writeFileSync(file, JSON.stringify(raw));
			}
			for (const [i, t] of trackers.entries()) {
				const first = 1_600_000 + i * 400_000;
				const firstBox = box(first, 0.4, 0.5, 0.1);
				mkdirSync(join(dir, t.data_path), { recursive: true });
				writeFileSync(
					join(dir, t.data_path, "data.json"),
					JSON.stringify({
						baseline: [firstBox],
						data: [firstBox, box(first + 100_000, 0.5, 0.5, 0.1)],
					}),
				);
			}
			const draft = readDraftFolder(dir);
			const { doc } = draftToDocument(draft, { media });
			const clip = doc.tracks
				.flatMap((t) => t.segments)
				.find((s) => s.id === caption);
			const x = clip?.keyframes?.x;
			if (!x) throw new Error("tracked caption has no position column");
			for (let i = 0; i < count; i++) {
				const start = 100_000 + i * 400_000;
				expect(evaluateKeyframes(x, start + 100_000)).toBeGreaterThan(
					evaluateKeyframes(x, start),
				);
			}
			expect(documentToDraft(doc, draft).files).toEqual(draft.files);
		}
	});

	test("keeps multiple non-overlapping tracker ranges for one follower", () => {
		const sample = info(false);
		const active = sample.materials.video_trackings[0];
		if (!active) throw new Error("missing synthetic tracking entry");
		active.trackers.push({
			src_segment_id: "follower",
			target_segment_id: "target",
			data_path: "materials/videoTracking/t2",
		});
		const result = resolveTracking({
			info: sample,
			readJson: (path) => {
				if (path.endsWith("/t2/data.json"))
					return {
						baseline: [box(12_000_000, 0, 0, 0.2)],
						data: [
							box(12_000_000, 0.7, 0.5, 0.1),
							box(13_000_000, 0.8, 0.5, 0.1),
						],
					};
				return read(path);
			},
		});
		const motions = result.followers.get("follower");
		expect(motions).toHaveLength(2);
		expect(motions?.[0]?.from).toBe(0);
		expect(motions?.[1]?.from).toBe(1_000_000);
		expect(motions?.[1]?.at(1_000_000).dx).toBe(0);
		expect(motions?.[1]?.at(1_500_000).dx).toBeCloseTo(0.2);
	});

	test("does not report a tracker that starts at the follower's exact end", () => {
		const sample = info(false);
		const active = sample.materials.video_trackings[0];
		if (!active) throw new Error("missing synthetic tracking entry");
		active.trackers[0] = {
			src_segment_id: "follower",
			target_segment_id: "target",
			data_path: "materials/videoTracking/end",
		};
		const result = resolveTracking({
			info: sample,
			readJson: (path) =>
				path.endsWith("/end/data.json")
					? {
							baseline: [box(14_000_000, 0, 0, 0.2)],
							data: [box(14_000_000, 0.8, 0.5, 0.1)],
						}
					: undefined,
		});
		expect(result.followers.has("follower")).toBe(false);
		expect([...result.incomplete]).toEqual([active]);
	});
});

describe("a draft with smart motion", () => {
	let n = 0;
	function withMotion(): string {
		const dir = join(temp, `sm-${n++}`);
		cpSync(join(temp, "src/synthetic-basic"), dir, { recursive: true });
		for (const rel of [
			"draft_info.json",
			"Timelines/5EED0002-0000-4000-8000-000000000001/draft_info.json",
		]) {
			const j = JSON.parse(readFileSync(join(dir, rel), "utf8")) as {
				materials: { videos: { id: string; [k: string]: unknown }[] };
			};
			const v = j.materials.videos.find((x) => x.id === MAT_A);
			if (v)
				v.smart_motion = {
					motion_enable: true,
					keyframes: [
						key(1_500_000, 0.1, 0.2, 1.2, 3),
						key(2_500_000, -0.1, 0, 1.4, 5),
					],
					cache_path: "",
					beats_path: "",
				};
			writeFileSync(join(dir, rel), JSON.stringify(j));
		}
		return dir;
	}
	const load = (dir: string) => {
		const draft = readDraftFolder(dir);
		const { doc } = draftToDocument(draft, { media });
		return { draft, doc: JSON.parse(JSON.stringify(doc)) as VideoDocument };
	};
	const segA = (doc: VideoDocument) =>
		doc.tracks
			.flatMap((t) => t.segments)
			.find((s) => s.id === SEG_A) as Segment;

	test("the import draws the baked move as keyframe columns and the plan moves with it [feature: smart-video]", () => {
		const { doc } = load(withMotion());
		const s = segA(doc);
		const at = (p: string, t: number) =>
			evaluateKeyframes(s.keyframes?.[p] ?? [], t);
		expect(
			near(at("scale_x", 500_000), (s.props.scale_x as number) * 1.2, 1e-6),
		).toBe(true);
		expect(
			near(at("scale_x", 2_000_000), s.props.scale_x as number, 1e-6),
		).toBe(true);
		expect(
			near(at("rotation", 1_000_000) - (s.props.rotation as number), 4, 1e-6),
		).toBe(true);
	});

	test("an unchanged draft round trips byte for byte; an edit of the move's keyframes is refused", () => {
		const dir = withMotion();
		const { draft, doc } = load(dir);
		const out = documentToDraft(doc, draft);
		const to = join(temp, `sm-out-${n++}`);
		writeDraftFolder(out, to);
		for (const rel of [
			"draft_info.json",
			"Timelines/5EED0002-0000-4000-8000-000000000001/draft_info.json",
		])
			expect(readFileSync(join(to, rel), "utf8")).toBe(
				readFileSync(join(dir, rel), "utf8"),
			);
		const edited: VideoDocument = {
			...doc,
			tracks: doc.tracks.map((t) => ({
				...t,
				segments: t.segments.map((s) =>
					s.id === SEG_A
						? {
								...s,
								keyframes: {
									...s.keyframes,
									x: [{ at_us: 0, value: 0.3, interp: "linear" as const }],
								},
							}
						: s,
				),
			})),
		};
		expect(() => documentToDraft(edited, draft)).toThrow(/smart motion/);
	});
});
