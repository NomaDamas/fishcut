// 자막 안전 영역 (#2302): `style check` compares the box each subtitle chunk draws (the renderer's own layout: line widths,
// the outline's outer half, the background panel, the chunk's x, y, scale and rotation) with the platform margins in
// safe-zones.json, one warning per platform. The tests lay text out with the same HarfBuzz layouter the daemon uses
// (library Pretendard) and work the expected edge out from the layouter's line width by hand, so a change of the
// planner's box shows here. The margins come from safe-zones.json, never from numbers written in this file.
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
	type Command,
	CommandRunner,
	createDefaultCommands,
} from "../commands/index.ts";
import { createDocument, type VideoDocument } from "../document/index.ts";
import { createDefaultKinds } from "../kinds/index.ts";
import { createHarfBuzzLayouter } from "../planner/harfbuzz.ts";
import type { TextLayouter, TextRequest } from "../planner/text-layout.ts";
import {
	checkStyle,
	findFrame,
	findPreset,
	findStyle,
	type StyleCheckItem,
} from "./index.ts";
import zones from "./safe-zones.json" with { type: "json" };

const runner = new CommandRunner(createDefaultKinds(), createDefaultCommands());
const US = 1_000_000;
const FONTS = join(import.meta.dir, "../library/fonts");

const layout: TextLayouter = createHarfBuzzLayouter(
	await Promise.all(
		[
			["Regular", 400],
			["SemiBold", 600],
			["ExtraBold", 800],
		].map(async ([name, weight]) => ({
			family: "Pretendard",
			weight: weight as number,
			data: await Bun.file(join(FONTS, `Pretendard-${name}.otf`)).arrayBuffer(),
		})),
	),
);

const must = <T>(v: T | undefined): T => {
	if (v === undefined) throw new Error("missing");
	return v;
};

const PLATFORMS = Object.entries(zones.community.platforms);
const margins = (key: string) =>
	must(Object.entries(zones.community.platforms).find(([k]) => k === key))[1]
		.margins;

function apply(
	doc: VideoDocument,
	commands: Command | Command[],
): VideoDocument {
	const r = runner.apply(doc, commands, { actor: "ai" });
	if (!r.ok) throw new Error(JSON.stringify(r.errors, null, 1));
	return r.doc;
}

const frame = must(findFrame("fullscreen"));
const style = must(findStyle("explainer"));
const preset = must(findPreset("fullscreen.subtitle")).props;
const base = (): VideoDocument =>
	apply(createDocument({ name: "safe-zone" }), {
		type: "frame.apply",
		params: { frame: "fullscreen", style: "explainer" },
	});

/** A fullscreen-preset chunk `id`, shown for 1 s from `at`; `props` overrides the asset (font, outline, background), `seg` the segment. */
function chunk(
	id: string,
	text: string,
	seg: Record<string, number | boolean> = {},
	props: Record<string, unknown> = {},
): Command {
	return {
		type: "segment.add",
		params: {
			track_id: "trk_subtitle",
			id,
			at_us: 3 * US,
			duration_us: US,
			asset: {
				id: `asset_${id}`,
				kind: "text",
				props: { ...preset, text, ...props } as never,
			},
			props: { x: 0, y: 0.416667, ...seg },
		},
	};
}

/** The width of the chunk's single line under the preset's font, from the layouter alone. */
function lineWidth(text: string, props: Record<string, unknown> = {}): number {
	const p = { ...preset, ...props } as Record<string, number | string>;
	const size = Number(p.font_size);
	const request: TextRequest = {
		text,
		family: String(p.font_family),
		weight: Number(p.font_weight),
		size,
		lineHeight: Number(p.line_height) * size,
		letterSpacing: Number(p.letter_spacing) * size,
		maxWidth: Number(p.max_width) * 1080,
	};
	const block = layout(request);
	expect(block.lines).toHaveLength(1);
	return block.widths[0] as number;
}

// made-up lines: LONG is about 860 px wide at the preset (past every platform margin of a centred line), OTHER about 780 px
const LONG = "하늘 아래 모든 바람이 불어와요";
const OTHER = "새벽에 도착한 편지가 열렸다";
const SHORT = "짧은 자막";

function items(doc: VideoDocument): Map<string, StyleCheckItem> {
	return new Map(
		checkStyle(doc, style, frame, { text: layout })
			.checks.filter((c) => c.id.startsWith("subtitle_safe_zone_"))
			.map((c) => [c.id, c]),
	);
}
const item = (doc: VideoDocument, platform: string) =>
	must(items(doc).get(`subtitle_safe_zone_${platform}`));
/** The overshoot an item's value names, whichever side it is. */
function worstOver(it: StyleCheckItem): number {
	const m = /(오른쪽|왼쪽|위|아래) (-?[\d.]+)px/.exec(String(it.value));
	if (!m) throw new Error(`no side in ${it.value}`);
	return Number(m[2]);
}
/** The pixels past the edge that an item's value names, for its side word. */
function over(it: StyleCheckItem, side: string): number {
	const m = new RegExp(`${side} (-?[\\d.]+)px`).exec(String(it.value));
	if (!m) throw new Error(`no ${side} in ${it.value}`);
	return Number(m[1]);
}

describe("subtitle_safe_zone_*", () => {
	test("one warning item per platform of safe-zones.json, with its label and limits", () => {
		const doc = apply(base(), chunk("s1", SHORT));
		const got = items(doc);
		expect([...got.keys()]).toEqual(
			PLATFORMS.map(([k]) => `subtitle_safe_zone_${k}`),
		);
		for (const [key, platform] of PLATFORMS) {
			const it = must(got.get(`subtitle_safe_zone_${key}`));
			const m = platform.margins;
			expect(it.level).toBe("warn");
			expect(it.ok).toBe(true);
			expect(it.limit).toBe(
				`x ${m.left}~${1080 - m.right}, y ${m.top}~${1920 - m.bottom}`,
			);
			expect(it.message).toContain(platform.label);
			expect(it.value).toContain("자막 덩어리 1개 모두 안쪽");
		}
	});

	test("the check is skipped when the caller gives no layouter (a test, a page)", () => {
		const doc = apply(base(), chunk("s1", LONG));
		const without = checkStyle(doc, style, frame);
		expect(
			without.checks.some((c) => c.id.startsWith("subtitle_safe_zone")),
		).toBe(false);
		// and the other items are the same with or without it
		const withText = checkStyle(doc, style, frame, { text: layout });
		expect(
			withText.checks.filter((c) => !c.id.startsWith("subtitle_safe_zone")),
		).toEqual([...without.checks]);
	});

	test("a centred line is measured from the layouter's width plus the outline's outer half", () => {
		const w = lineWidth(LONG);
		const half = Number(preset.stroke_width) / 2;
		const doc = apply(base(), chunk("s1", LONG));
		for (const [key, platform] of PLATFORMS) {
			const edge = 540 + w / 2 + half;
			const it = item(doc, key);
			const past = edge - (1080 - platform.margins.right);
			expect(it.ok).toBe(past <= 0);
			if (past > 0) expect(over(it, "오른쪽")).toBeCloseTo(past, 1);
		}
		// two platforms that both cross differ by the difference of their right margins
		const crossing = PLATFORMS.filter(
			([, p]) => 540 + w / 2 + half - (1080 - p.margins.right) > 0,
		);
		expect(crossing.length).toBeGreaterThan(1);
		const [first, ...rest] = crossing;
		for (const [key, p] of rest)
			expect(
				over(item(doc, must(first)[0]), "오른쪽") -
					over(item(doc, key), "오른쪽"),
			).toBeCloseTo(must(first)[1].margins.right - p.margins.right, 1);
		expect(item(doc, "youtube").value).toBe(
			`자막 덩어리 1개 중 1개가 넘음, 가장 많이 넘은 값 오른쪽 ${(540 + w / 2 + half - (1080 - margins("youtube").right)).toFixed(1)}px(s1, 3.00초)`,
		);
	});

	test("the chunk's x moves the box: 50 px to the left takes 50 px off the right overshoot and puts it on the left", () => {
		const w = lineWidth(LONG);
		const half = Number(preset.stroke_width) / 2;
		const at0 = apply(base(), chunk("s1", LONG));
		const shifted = apply(base(), chunk("s1", LONG, { x: -0.092593 }));
		const yt = margins("youtube");
		const move = 0.092593 * 540;
		const right = 540 + w / 2 + half - (1080 - yt.right);
		expect(over(item(at0, "youtube"), "오른쪽")).toBeCloseTo(right, 1);
		// a centred line is as far from the right limit as it is from the left one only by chance: the worst side
		// of the moved chunk is whichever of the two is farther out
		const left = yt.left - (540 - move - w / 2 - half);
		const worst = Math.max(right - move, left);
		expect(worstOver(item(shifted, "youtube"))).toBeCloseTo(worst, 1);
		// moved far enough, the left edge is the one that is named
		const far = apply(base(), chunk("s1", LONG, { x: -0.5 }));
		expect(String(item(far, "youtube").value)).toContain("왼쪽");
		expect(over(item(far, "youtube"), "왼쪽")).toBeCloseTo(
			yt.left - (540 - 540 * 0.5 - w / 2 - half),
			1,
		);
	});

	test("the chunk's y moves the box: below the bottom margin names 아래, above the top margin names 위", () => {
		const lh = Number(preset.line_height) * Number(preset.font_size);
		const half = Number(preset.stroke_width) / 2;
		const yt = margins("youtube");
		// centre at y 1700 and y 100 on the 1920 canvas
		const low = apply(base(), chunk("s1", SHORT, { y: 1700 / 960 - 1 }));
		const lowItem = item(low, "youtube");
		expect(lowItem.ok).toBe(false);
		expect(over(lowItem, "아래")).toBeCloseTo(
			1700 + lh / 2 + half - (1920 - yt.bottom),
			1,
		);
		const high = apply(base(), chunk("s1", SHORT, { y: 100 / 960 - 1 }));
		expect(over(item(high, "youtube"), "위")).toBeCloseTo(
			yt.top - (100 - lh / 2 - half),
			1,
		);
	});

	test("scale and the outline width change the box; a bare outline-less text is measured by its line alone", () => {
		const w = lineWidth(LONG);
		const half = Number(preset.stroke_width) / 2;
		const scaled = apply(
			base(),
			chunk("s1", LONG, { scale_x: 1.2, scale_y: 1.2 }),
		);
		const yt = margins("youtube");
		expect(over(item(scaled, "youtube"), "오른쪽")).toBeCloseTo(
			540 + 1.2 * (w / 2 + half) - (1080 - yt.right),
			1,
		);
		const bare = apply(base(), chunk("s1", LONG, {}, { stroke_width: 0 }));
		expect(over(item(bare, "youtube"), "오른쪽")).toBeCloseTo(
			540 + w / 2 - (1080 - yt.right),
			1,
		);
		// the outline is 7 px wide, its outer half 3.5 px
		expect(
			over(item(apply(base(), chunk("s1", LONG)), "youtube"), "오른쪽") -
				over(item(bare, "youtube"), "오른쪽"),
		).toBeCloseTo(3.5, 1);
	});

	test("a background panel counts: the box grows by its padding on both sides", () => {
		const w = lineWidth(LONG, { stroke_width: 0 });
		const panel = apply(
			base(),
			chunk(
				"s1",
				LONG,
				{},
				{ stroke_width: 0, background: "#000000", background_pad_x: 22 },
			),
		);
		const yt = margins("youtube");
		expect(over(item(panel, "youtube"), "오른쪽")).toBeCloseTo(
			540 + w / 2 + 22 - (1080 - yt.right),
			1,
		);
	});

	test("the count and the worst chunk: only the chunks past the margin are counted, the widest one is named", () => {
		const doc = apply(base(), [
			chunk("s1", SHORT),
			{
				...chunk("s2", LONG),
				params: { ...chunk("s2", LONG).params, at_us: 5 * US },
			},
			{
				...chunk("s3", OTHER),
				params: {
					...chunk("s3", OTHER).params,
					at_us: 7 * US,
				},
			},
		]);
		const it = item(doc, "youtube");
		expect(it.ok).toBe(false);
		expect(String(it.value)).toMatch(
			/^자막 덩어리 3개 중 2개가 넘음, 가장 많이 넘은 값 오른쪽 [\d.]+px\(s[23], [\d.]+초\)$/,
		);
		const w2 = lineWidth(LONG);
		const w3 = lineWidth(OTHER);
		const worst = w3 > w2 ? "s3" : "s2";
		expect(String(it.value)).toContain(`(${worst}, `);
	});

	test("a hidden track and a disabled chunk are not drawn, so they are not judged", () => {
		const doc = apply(base(), chunk("s1", LONG));
		const hidden: VideoDocument = {
			...doc,
			tracks: doc.tracks.map((t) =>
				t.id === "trk_subtitle" ? { ...t, hidden: true } : t,
			),
		};
		expect(items(hidden).size).toBe(0);
		const disabled: VideoDocument = {
			...doc,
			tracks: doc.tracks.map((t) =>
				t.id === "trk_subtitle"
					? {
							...t,
							segments: t.segments.map((s) => ({ ...s, disabled: true })),
						}
					: t,
			),
		};
		expect(items(disabled).size).toBe(0);
	});

	test("a document without subtitles, or on another canvas shape, has no item", () => {
		expect(items(base()).size).toBe(0);
		const doc = apply(base(), chunk("s1", LONG));
		const wide: VideoDocument = {
			...doc,
			canvas: { ...doc.canvas, width: 1920, height: 1080 },
		};
		expect(items(wide).size).toBe(0);
	});

	test("a font the layouter does not have gives a failed item per platform and never throws", () => {
		const doc = apply(
			base(),
			chunk("s1", LONG, {}, { font_family: "Nonexistent" }),
		);
		const report = checkStyle(doc, style, frame, { text: layout });
		const got = report.checks.filter((c) =>
			c.id.startsWith("subtitle_safe_zone_"),
		);
		expect(got.map((c) => c.id)).toEqual(
			PLATFORMS.map(([k]) => `subtitle_safe_zone_${k}`),
		);
		for (const c of got) {
			expect(c.ok).toBe(false);
			expect(c.level).toBe("warn");
			expect(String(c.value)).toStartWith("재지 못함(");
			expect(String(c.value)).toContain("Nonexistent");
		}
		// a warning: it does not turn a passing report into a failing one
		const without = checkStyle(doc, style, frame);
		expect(report.ok).toBe(without.ok);
	});
});

describe("the default fullscreen box and the report", () => {
	test("a full-width default chunk warns but does not fail the report", () => {
		const long = "가".repeat(14);
		const doc = apply(base(), chunk("s1", long));
		const report = checkStyle(doc, style, frame, { text: layout });
		const yt = must(
			report.checks.find((c) => c.id === "subtitle_safe_zone_youtube"),
		);
		expect(yt.ok).toBe(false);
		expect(report.ok).toBe(checkStyle(doc, style, frame).ok);
	});
});
