// Render bundle 4 (goal capcut-render row 12): CapCut 조각 animations and transitions on import and write. The
// motion rules are docs/capcut/field-map.md "조각 애니메이션"; all ids and paths below are plainly fake.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Json } from "../kernel/index.ts";
import { animationPreset } from "../kinds/segment-animation.ts";
import { animationAt } from "../planner/segment-animation.ts";
import { animationEntryOf, animationsOf } from "./animation.ts";
import { writableAnimations } from "./animation-rows.ts";
import { readDraftFolder } from "./draft/draft-folder.ts";
import { effectBundleIn, thisMacCache } from "./draft/draft-sync.ts";
import { attachEntry } from "./entries.ts";
import { documentToDraft } from "./from-document.ts";

import { SYNTHETIC_MEDIA, writeSyntheticDrafts } from "./synthetic-drafts.ts";
import { draftToDocument } from "./to-document.ts";

const FADE_IN = "6798320778182922760";
const FADE_OUT = "6798320902548230669";
const anim = (type: string, rid: string, start: number, duration: number) => ({
	id: rid,
	type,
	start,
	duration,
	resource_id: rid,
	name: "fake",
	// a draft written on another Mac: the path is looked up under this Mac's cache roots too (resources.ts)
	path: `/fake-home/Movies/CapCut/User Data/Cache/effect/${rid}/fake-folder`,
});
/** A fake cache that holds the bundles of `rids` only. */
const cacheWith = (...rids: string[]) => ({
	cacheRoots: ["/fake-cache/User Data"],
	exists: (p: string) =>
		rids.some(
			(r) => p === `/fake-cache/User Data/Cache/effect/${r}/fake-folder`,
		),
});
const CACHE = cacheWith(FADE_IN, FADE_OUT);
const entry = (...animations: object[]) =>
	({ id: "fake-entry", type: "sticker_animation", animations }) as unknown as {
		[k: string]: Json;
	};

describe("CapCut animations -> core slots", () => {
	test("a bundle animations.json names becomes its core preset with CapCut's length; others stay with a note", () => {
		const r = animationsOf(
			entry(
				anim("in", FADE_IN, 0, 133_333),
				anim("out", FADE_OUT, 1_600_000, 400_000),
				anim("loop", "fake-loop", 0, 500_000),
			),
			2_000_000,
			CACHE,
		);
		expect(r.props).toEqual({
			animation_in: "fade_linear",
			animation_in_us: 133_333,
			animation_out: "fade_linear",
			animation_out_us: 400_000,
		});
		expect(r.notes).toEqual([
			"not-supported: animation motion fake-loop (fake)",
		]);
		// a resource under the wrong type is not taken for its preset
		expect(
			animationsOf(entry(anim("out", FADE_IN, 0, 1)), 1, CACHE).notes,
		).toEqual([`not-supported: animation motion ${FADE_IN} (fake)`]);
	});

	// #1306 (a1f39c270): the set of cached bundles determines which ranges draw, and the rest still round-trip.
	test("generated in and out ranges draw exactly the cached subset and all ranges survive writing", () => {
		for (let mask = 0; mask < 4; mask++) {
			const cached = [FADE_IN, FADE_OUT].filter((_, i) => mask & (1 << i));
			const cache = cacheWith(...cached);
			for (let t = 12_345; t < 200_000; t *= 2) {
				const length = 8 * t + 1;
				const original = entry(
					anim("in", FADE_IN, 0, t),
					anim("out", FADE_OUT, length - 2 * t, 2 * t),
				);
				const read = animationsOf(original, length, cache);
				expect(read.props.animation_in_us).toBe(mask & 1 ? t : undefined);
				expect(read.props.animation_out_us).toBe(mask & 2 ? 2 * t : undefined);
				expect(
					animationEntryOf(
						read.props,
						original,
						length,
						"unused",
						undefined,
						cache,
					).entry,
				).toEqual(original);
			}
		}
	});

	test("a mapped animation whose bundle is not in this Mac's cache keeps its bytes, draws no motion, and says so", () => {
		const list = entry(
			anim("in", FADE_IN, 0, 133_333),
			anim("out", FADE_OUT, 1_600_000, 400_000),
		);
		const onlyIn = animationsOf(list, 2_000_000, cacheWith(FADE_IN));
		expect(onlyIn.props).toEqual({
			animation_in: "fade_linear",
			animation_in_us: 133_333,
		});
		expect(onlyIn.notes).toEqual([
			`not-supported: animation motion ${FADE_OUT} (fake) (not in cache)`,
		]);
		// no cache roots at all: nothing counts as cached
		expect(animationsOf(list, 2_000_000, undefined).props).toEqual({});
		// the writer keeps the animation the import did not draw, even with the core's slot empty
		const w = animationEntryOf(
			onlyIn.props,
			list,
			2_000_000,
			"fake-new",
			undefined,
			cacheWith(FADE_IN),
		);
		expect(w.entry).toEqual(list);
	});

	test("the core presets: linear fades, zoom with a fade over its first or last fifth", () => {
		// linear motion, checked at a few progress points
		const seg = (props: object) =>
			({
				id: "s",
				kind: "image",
				asset_id: "a",
				at_us: 0,
				duration_us: 1_000_000,
				timing: "measured",
				props,
			}) as never;
		const fadeIn = seg({
			animation_in: "fade_linear",
			animation_in_us: 1_000_000,
		});
		for (const p of [0, 0.25, 0.5, 0.9])
			expect(animationAt(fadeIn, p * 1_000_000).opacity).toBeCloseTo(p, 6);
		const zoomIn = seg({
			animation_in: "zoom_linear",
			animation_in_us: 1_000_000,
		});
		expect(animationAt(zoomIn, 100_000).opacity).toBeCloseTo(0.5, 6);
		expect(animationAt(zoomIn, 500_000).opacity).toBeCloseTo(1, 6);
		expect(animationAt(zoomIn, 500_000).scale).toBeCloseTo(0.75, 6);
		const zoomOut = seg({
			animation_out: "zoom_linear",
			animation_out_us: 1_000_000,
		});
		expect(animationAt(zoomOut, 500_000).scale).toBeCloseTo(1.25, 6);
		expect(animationAt(zoomOut, 500_000).opacity).toBeCloseTo(1, 6);
		expect(animationAt(zoomOut, 900_000).opacity).toBeCloseTo(0.5, 6);
		expect(animationPreset("out", "fade_linear")?.ease).toEqual([0, 0, 1, 1]);
	});
});

describe("core slots -> the 조각's material_animations entry", () => {
	const base = entry(
		anim("in", FADE_IN, 0, 133_333),
		anim("out", FADE_OUT, 1_600_001, 399_999),
	);
	const props = {
		animation_in: "fade_linear",
		animation_in_us: 133_333,
		animation_out: "fade_linear",
		animation_out_us: 399_999,
	};

	test("unchanged slots keep the entry as it is (CapCut's out end may sit 1 µs off)", () => {
		const w = animationEntryOf(
			props,
			base,
			2_000_000,
			"fake-new",
			undefined,
			CACHE,
		);
		expect(w.refused).toBeUndefined();
		expect(w.entry).toEqual(base);
	});

	test("a new 조각 length moves the out animation's start; a removed slot takes its animation off", () => {
		const w = animationEntryOf(
			props,
			base,
			1_500_000,
			"fake-new",
			undefined,
			CACHE,
		);
		const list = (w.entry?.animations ?? []) as {
			type: string;
			start: number;
		}[];
		expect(list.map((a) => [a.type, a.start])).toEqual([
			["in", 0],
			["out", 1_100_001],
		]);
		const off = animationEntryOf(
			{ animation_in: "fade_linear", animation_in_us: 133_333 },
			base,
			2_000_000,
			"fake-new",
			undefined,
			CACHE,
		);
		expect(
			((off.entry?.animations ?? []) as { type: string }[]).map((a) => a.type),
		).toEqual(["in"]);
	});

	test("a new animation needs a named CapCut twin and its bundle in the cache", () => {
		const made = animationEntryOf(
			{ animation_in: "fade_linear", animation_in_us: 300_000 },
			undefined,
			2_000_000,
			"fake-new",
			(rid) => (rid === FADE_IN ? "/fake-cache/effect/fake" : undefined),
			CACHE,
		);
		expect(made.entry).toMatchObject({
			id: "fake-new",
			type: "sticker_animation",
			animations: [
				{
					type: "in",
					resource_id: FADE_IN,
					start: 0,
					duration: 300_000,
					path: "/fake-cache/effect/fake",
				},
			],
		});
		expect(
			animationEntryOf(
				{ animation_in: "fade_linear" },
				undefined,
				1,
				"x",
				() => undefined,
				CACHE,
			).refused,
		).toMatch(/not in this Mac's CapCut cache/);
		expect(
			animationEntryOf(
				{ animation_out: "fade_linear" },
				undefined,
				1,
				"x",
				() => "/p",
				CACHE,
			).refused,
		).toMatch(/name .* is not known/);
		expect(
			animationEntryOf(
				{ animation_in: "grow" },
				undefined,
				1,
				"x",
				() => "/p",
				CACHE,
			).refused,
		).toMatch(/has no CapCut animation/);
	});
});

// #1304 (b52f92f18): read and write a text's animations with the same cache; uncached entries remain opaque.
test("unchanged text animations preserve their exact entry across generated cache subsets", () => {
	const temp = mkdtempSync(join(tmpdir(), "capcut-text-animation-copy-"));
	try {
		writeSyntheticDrafts(temp);
		const dir = join(temp, "synthetic-basic");
		const textId = "5EED0010-0000-4000-8000-000000000003";
		for (const rel of [
			"draft_info.json",
			"Timelines/5EED0002-0000-4000-8000-000000000001/draft_info.json",
		]) {
			const path = join(dir, rel);
			const raw = JSON.parse(readFileSync(path, "utf8"));
			attachEntry(raw, textId, "material_animations", {
				...entry(
					anim("in", FADE_IN, 0, 147321),
					anim("out", FADE_OUT, 1_700_000, 300_000),
				),
				id: "5EED0090-0000-4000-8000-0000000000A1",
			});
			writeFileSync(path, JSON.stringify(raw));
		}
		const draft = readDraftFolder(dir);
		const media = (r: { path: string }) => ({
			rel: `media/${r.path.split("/").at(-1)}`,
			sha256: "a".repeat(64),
		});
		for (let mask = 0; mask < 4; mask++) {
			const cache = cacheWith(
				...[FADE_IN, FADE_OUT].filter((_, i) => mask & (1 << i)),
			);
			const { doc } = draftToDocument(draft, { media, cache });
			const textSegment = doc.tracks
				.flatMap((t) => t.segments)
				.find((s) => s.id === textId);
			expect(textSegment?.props.animation_in_us).toBe(
				mask & 1 ? 147321 : undefined,
			);
			expect(textSegment?.props.animation_out_us).toBe(
				mask & 2 ? 300000 : undefined,
			);
			expect(documentToDraft(doc, draft, { cache }).files).toEqual(draft.files);
		}
	} finally {
		rmSync(temp, { recursive: true, force: true });
	}
});

describe("transitions on import", () => {
	const temp = mkdtempSync(join(tmpdir(), "capcut-transition-test-"));
	afterAll(() => rmSync(temp, { recursive: true, force: true }));

	test("a transition stays in the draft and is reported not-supported", () => {
		writeSyntheticDrafts(join(temp, "src"));
		const dir = join(temp, "src", "synthetic-basic");
		for (const rel of [
			"draft_info.json",
			"Timelines/5EED0002-0000-4000-8000-000000000001/draft_info.json",
		]) {
			const file = join(dir, rel);
			const info = JSON.parse(readFileSync(file, "utf8"));
			info.materials.transitions = [
				{
					id: "5EED00A0-0000-4000-8000-000000000001",
					type: "transition",
					name: "fake dissolve",
					resource_id: "fake-transition",
					duration: 500_000,
					is_overlap: true,
				},
			];
			info.tracks[0].segments[0].extra_material_refs.push(
				"5EED00A0-0000-4000-8000-000000000001",
			);
			writeFileSync(file, JSON.stringify(info));
		}
		const media = (r: { path: string }) =>
			r.path.startsWith(SYNTHETIC_MEDIA)
				? { rel: `media/${r.path.split("/").pop()}`, sha256: "a".repeat(64) }
				: undefined;
		const { report } = draftToDocument(readDraftFolder(dir), {
			media,
		} as never);
		expect(report.undrawn.map((u) => u.what)).toContain(
			"not-supported: transition fake-transition (fake dissolve) (no core transition yet)",
		);
	});
});

describe("a server address is not a bundle in this Mac's cache", () => {
	test("an animation whose path is an https address is not drawn, even where nothing says the file is missing", () => {
		const url = {
			id: FADE_IN,
			type: "in",
			start: 0,
			duration: 500_000,
			resource_id: FADE_IN,
			name: "fake",
			path: "https://fake.invalid/obj/anim",
		};
		const r = animationsOf(entry(url), 2_000_000, {
			cacheRoots: ["/fake-cache/User Data"],
			exists: () => false,
		});
		expect(r.props).toEqual({});
		expect(r.notes.length).toBe(1);
	});
});

// Text in-animations goal reference-remake row 16 (#1455): bundles this Mac's CapCut downloaded by applying them to a
// text in a throwaway draft. No CapCut file is committed: the tests read this Mac's cache and skip when a bundle is
// absent (a CI machine or another user's Mac has no such cache).
const TEXT_IN = [
	{ id: "7210980292243231233", name: "타자기", preset: "type_on" },
	{ id: "6763470111253729803", name: "밀기 U", preset: "rise" },
	{ id: "6724921985282871816", name: "밀기 D", preset: "drop" },
	{ id: "7403255792146584081", name: "밀기 L", preset: "from_right" },
	{ id: "6724920136056181256", name: "밀기 R", preset: "from_left" },
	{ id: "7648937452383587604", name: "팝 인", preset: "pop" },
] as const;

describe("text in-animations from this Mac's CapCut cache", () => {
	const bundleOf = effectBundleIn();
	for (const a of TEXT_IN) {
		const cached = bundleOf(a.id) !== undefined;
		const t = cached ? test : test.skip;
		// skipped: the CapCut cache of this Mac has no bundle <id> (CapCut never downloaded it here)
		t(
			`${a.name} (${a.id}) writes onto a text and reads back as ${a.preset}`,
			() => {
				const w = animationEntryOf(
					{ animation_in: a.preset, animation_in_us: 400_000 },
					undefined,
					2_000_000,
					"fake-new",
					bundleOf,
					thisMacCache(),
					"text",
				);
				expect(w.refused).toBeUndefined();
				const list = (w.entry?.animations ?? []) as unknown as {
					[k: string]: Json;
				}[];
				expect(list.length).toBe(1);
				expect(list[0]).toMatchObject({
					type: "in",
					resource_id: a.id,
					name: a.name,
					duration: 400_000,
					material_type: "sticker",
				});
				const back = animationsOf(w.entry as never, 2_000_000, thisMacCache());
				expect(back.props).toEqual({
					animation_in: a.preset,
					animation_in_us: 400_000,
				});
				expect(back.notes).toEqual([]);
			},
		);
	}
	test("writableAnimations lists what the cache holds", () => {
		const got = writableAnimations(bundleOf).in;
		for (const a of TEXT_IN)
			expect(got.has(a.preset)).toBe(bundleOf(a.id) !== undefined);
	});
});
