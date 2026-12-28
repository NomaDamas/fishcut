// groupCaptions (#1488): OCR readings -> the texts a person sees. Synthetic readings shaped like R1's lyric blocks and
// R2's overlays and footage print; the values at each rule's edge are the nearest kept and dropped readings measured
// on R1 and R2 (REMAKE_RULES.text).
import { describe, expect, test } from "bun:test";
import type { RecordCaption } from "../providers/reference/analysis-record.ts";
import { REMAKE_RULES } from "./plan.ts";
import { dropReason, groupCaptions, mainFill, wordKey } from "./text-groups.ts";

const PICTURE = { width: 1080, height: 1920 };
const RULES = REMAKE_RULES.text;

function reading(
	id: string,
	start_s: number,
	end_s: number,
	text: string,
	box: [number, number, number, number],
	over: Partial<RecordCaption> = {},
): RecordCaption {
	const lines = text.split("/");
	return {
		id,
		start_us: Math.round(start_s * 1e6),
		end_us: Math.round(end_s * 1e6),
		text,
		lines,
		kind: "subtitle",
		bbox: { x: box[0], y: box[1], w: box[2], h: box[3] },
		angle: 0,
		band: "middle",
		line_height: box[3] / lines.length,
		style: {
			fill: "#f7efeb",
			fill_name: "white",
			stroke: null,
			stroke_name: null,
			stroke_ratio: null,
			box: null,
			weight: null,
			highlight_name: null,
			multicolor: false,
		},
		anim_in: null,
		anim_out: null,
		confidence: 1,
		shot: 1,
		source: "packaging",
		...over,
	};
}

const OVERLAY: [number, number, number, number] = [0.4, 0.28, 0.2, 0.04];
const reason = (c: RecordCaption) => dropReason(c, RULES, PICTURE);

describe("noise and print in the footage are dropped with the reason", () => {
	test("no letters: a desk clock or a counter", () => {
		expect(reason(reading("a", 0, 1, "17:18", OVERLAY))).toContain(
			"no letters",
		);
		expect(reason(reading("b", 0, 1, "59.6", OVERLAY))).toContain("no letters");
	});
	test("too short: one or two letters", () => {
		expect(reason(reading("a", 0, 1, "M", OVERLAY))).toContain(
			"1 letters or digits (under 3)",
		);
		expect(reason(reading("b", 0, 1, "区", OVERLAY))).toContain("noise");
		expect(reason(reading("c", 0, 1, "K/M", OVERLAY))).toContain("noise");
	});
	test("a time of day an editor typed stays: R2 '4:58pm' has 40% letters; ':TI/3.85 01.51' 22% goes", () => {
		expect(reason(reading("a", 0, 1, "4:58pm", OVERLAY))).toBeNull();
		expect(reason(reading("b", 0, 1, ":TI/3.85 01.51", OVERLAY))).toContain(
			"mostly digits",
		);
		expect(
			reason(reading("c", 0, 1, "AN240170541368211439", OVERLAY)),
		).toContain("mostly digits");
	});
	test("confidence: R1/R2 texts from 0.975 stay, R2 misreadings up to 0.897 go", () => {
		expect(
			reason(reading("a", 0, 1, "with you", OVERLAY, { confidence: 0.975 })),
		).toBeNull();
		expect(
			reason(reading("b", 0, 1, "ntet some", OVERLAY, { confidence: 0.897 })),
		).toContain("OCR confidence 0.897");
	});
	test("one OCR reading (0.1 s) goes; two (0.2 s) stay", () => {
		expect(reason(reading("a", 3.5, 3.6, "hours", OVERLAY))).toContain(
			"one OCR reading",
		);
		expect(reason(reading("b", 1.0, 1.2, "the flowers", OVERLAY))).toBeNull();
	});
	test("tilt: R2 overlays up to 4.0 degrees stay, print on a tumbler from 4.8 goes", () => {
		expect(
			reason(reading("a", 0, 1, "5:38pm", OVERLAY, { angle: 4.0 })),
		).toBeNull();
		expect(
			reason(reading("b", 0, 1, "Pen case", OVERLAY, { angle: -4.8 })),
		).toContain("in the footage: tilted -4.8 degrees");
	});
	test("cut off at the picture edge, or running up and down: in the footage", () => {
		expect(
			reason(reading("a", 0, 1, "command", [0, 0.84, 0.075, 0.029])),
		).toContain("picture edge");
		expect(
			reason(reading("b", 0, 1, "using", [0.477, 0.896, 0.019, 0.022])),
		).toContain("up and down");
	});
});

describe("readings of one block become one text", () => {
	// db24a00a5 (#1488): repeated observations of one caption produce one visible block, with the union of their times.
	test("duplicating an OCR block across successive observations preserves its lines and accounts for every reading", () => {
		for (let count = 2; count <= 8; count++) {
			for (const start of [0, 1, 17]) {
				const observations = Array.from({ length: count }, (_, i) =>
					reading(
						`read${i}`,
						start + i * 0.3,
						start + (i + 1) * 0.3,
						"one block",
						OVERLAY,
					),
				);
				const { groups, dropped } = groupCaptions(observations, RULES, PICTURE);
				expect(dropped).toEqual([]);
				expect(groups).toHaveLength(1);
				expect(groups[0]).toMatchObject({
					members: observations.map((o) => o.id),
					lines: ["one block"],
					start_us: start * 1_000_000,
					end_us: Math.round((start + count * 0.3) * 1_000_000),
				});
			}
		}
	});
	// R1 0.0-4.1 s: a two-row block read whole and its second row read alone; the next block overlaps by one step
	const r1Start = [
		reading(
			"text_001",
			1.0,
			2.6,
			"you can ask/the flowers",
			[0.168, 0.508, 0.234, 0.061],
		),
		reading("text_002", 1.0, 1.2, "the flowers", [0.17, 0.538, 0.229, 0.03]),
		reading(
			"text_003",
			2.5,
			4.1,
			"I sit for/hours",
			[0.17, 0.504, 0.227, 0.068],
		),
	];
	test("a reading that is part of another at the same place and time joins it, adding nothing", () => {
		const { groups, dropped } = groupCaptions(r1Start, RULES, PICTURE);
		expect(dropped).toEqual([]);
		expect(groups.map((g) => [g.id, g.members, g.lines])).toEqual([
			["text_001", ["text_001", "text_002"], ["you can ask", "the flowers"]],
			["text_003", ["text_003"], ["I sit for", "hours"]],
		]);
	});
	test("two blocks that overlap by one OCR step stay two texts", () => {
		const { groups } = groupCaptions(r1Start, RULES, PICTURE);
		expect(groups).toHaveLength(2);
		expect(groups[0]?.end_us).toBe(2_600_000);
		expect(groups[1]?.start_us).toBe(2_500_000);
	});
	test("rows read apart join top to bottom, over the union of their times and boxes", () => {
		// R1 34.0 s: "moonlight" (lower row) read before "meet me in the"
		const { groups } = groupCaptions(
			[
				reading(
					"text_025",
					34.0,
					36.1,
					"moonlight",
					[0.196, 0.53, 0.293, 0.053],
				),
				reading(
					"text_026",
					34.5,
					36.4,
					"meet me in the",
					[0.153, 0.498, 0.375, 0.037],
				),
			],
			RULES,
			PICTURE,
		);
		expect(groups).toHaveLength(1);
		const g = groups[0] as (typeof groups)[number];
		expect(g.lines).toEqual(["meet me in the", "moonlight"]);
		expect(g.text).toBe("meet me in the/moonlight");
		expect([g.start_us, g.end_us]).toEqual([34_000_000, 36_400_000]);
		expect(g.bbox?.x).toBeCloseTo(0.153, 6);
		expect(g.bbox?.y).toBeCloseTo(0.498, 6);
		expect(g.bbox?.h).toBeCloseTo(0.583 - 0.498, 6);
		// the row pitch of the joined box, not one reading's own line height
		expect(g.line_height).toBeCloseTo((0.583 - 0.498) / 2, 6);
	});
	test("the same block read again right after continues one text (R1 40.0-44.6 s)", () => {
		const { groups } = groupCaptions(
			[
				reading(
					"text_030",
					40.0,
					40.7,
					"I'm so in love",
					[0.156, 0.496, 0.339, 0.038],
				),
				reading("text_031", 40.0, 40.6, "with you", [0.205, 0.53, 0.243, 0.05]),
				reading(
					"text_032",
					40.8,
					44.6,
					"I'm so in love/with you",
					[0.154, 0.495, 0.342, 0.084],
				),
				reading(
					"text_033",
					42.0,
					42.7,
					"with you",
					[0.203, 0.531, 0.247, 0.048],
				),
			],
			RULES,
			PICTURE,
		);
		expect(groups.map((g) => [g.members, g.lines])).toEqual([
			[
				["text_030", "text_031", "text_032", "text_033"],
				["I'm so in love", "with you"],
			],
		]);
		expect([groups[0]?.start_us, groups[0]?.end_us]).toEqual([
			40_000_000, 44_600_000,
		]);
	});
	test("the same words far apart in time are two texts", () => {
		const { groups } = groupCaptions(
			[
				reading("a", 1, 2, "pretty little baby", OVERLAY),
				reading("b", 3, 4, "pretty little baby", OVERLAY),
			],
			RULES,
			PICTURE,
		);
		expect(groups).toHaveLength(2);
	});
	test("two texts at the same time in different places stay two", () => {
		const { groups } = groupCaptions(
			[
				reading("a", 1, 2, "a title up top", [0.3, 0.1, 0.4, 0.04]),
				reading("b", 1, 2, "a line down low", [0.3, 0.7, 0.4, 0.04]),
			],
			RULES,
			PICTURE,
		);
		expect(groups).toHaveLength(2);
	});
	test("every reading is in one text or dropped, once", () => {
		const input = [
			...r1Start,
			reading("w", 27, 27.1, "W", [0.457, 0.778, 0.042, 0.022]),
		];
		const { groups, dropped } = groupCaptions(input, RULES, PICTURE);
		const ids = [
			...groups.flatMap((g) => g.members),
			...dropped.map((d) => d.id),
		];
		expect(ids.sort()).toEqual(input.map((c) => c.id).sort());
	});
});

describe("a joined text's look and animations", () => {
	const brown = (c: RecordCaption): RecordCaption => ({
		...c,
		style: { ...c.style, fill: "#5c4d4a" },
	});
	test("the fill is the reading closest to the reference's main text colour (R1 reads white lyrics brown on hair)", () => {
		const { groups } = groupCaptions(
			[
				brown(
					reading(
						"text_012",
						17.5,
						19.5,
						"both of us/are young",
						[0.205, 0.501, 0.238, 0.075],
					),
				),
				reading(
					"text_013",
					17.5,
					19.3,
					"are young",
					[0.207, 0.542, 0.233, 0.035],
				),
				reading("other", 20, 23, "puppy love must", OVERLAY),
			],
			RULES,
			PICTURE,
		);
		expect(groups[0]?.members).toEqual(["text_012", "text_013"]);
		expect(groups[0]?.style.fill).toBe("#f7efeb");
	});
	test("the main colour is the one the most on-screen time agrees with", () => {
		const a = reading("a", 0, 5, "white text", OVERLAY);
		const b = brown(reading("b", 5, 6, "brown text", OVERLAY));
		expect(mainFill([a, b], RULES.fill_tolerance)).toBe("#f7efeb");
	});
	test("the entrance is the earliest reading's, the exit the latest one's", () => {
		const { groups } = groupCaptions(
			[
				reading(
					"text_008",
					8.5,
					14.6,
					"pretty little baby, I'm/so in love with you",
					[0.096, 0.504, 0.439, 0.071],
					{ anim_in: { kind: "type-on", raw: "reveal" } },
				),
				// read again mid-way with a fade: not how the text arrives
				reading(
					"text_009",
					11.5,
					14.6,
					"pretty little baby, I'm",
					[0.099, 0.505, 0.436, 0.037],
					{
						anim_in: { kind: "fade", raw: "fade" },
						anim_out: { kind: "fade", raw: "fade_out" },
					},
				),
			],
			RULES,
			PICTURE,
		);
		expect(groups).toHaveLength(1);
		expect(groups[0]?.anim_in?.kind).toBe("type-on");
		expect(groups[0]?.anim_out?.kind).toBe("fade");
	});
});

test("wordKey ignores spaces, case and punctuation", () => {
	expect(wordKey("Lock in")).toBe(wordKey("Lockin"));
	expect(wordKey("I'm so in love")).toBe("imsoinlove");
});
