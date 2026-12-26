// The first-frame reading of a cut (readPrevizScan): which person, which objects, which hands. 프리비즈 reads the person
// from it (previz-motion.ts `previzCutKind`) and the remake reads it as live-action evidence (remake/evidence.ts).
import { describe, expect, test } from "bun:test";
import { PREVIZ_RULES, type PrevizDetection } from "./previz.ts";
import { readPrevizScan } from "./previz-desk.ts";

const det = (
	label: string,
	box: [number, number, number, number],
	conf = 0.8,
	color: string | null = null,
): PrevizDetection => ({ label, conf, box, color });

const read = (boxes: PrevizDetection[], personEvidence = false) =>
	readPrevizScan({ boxes }, PREVIZ_RULES, 9 / 16, personEvidence);

describe("first-frame reading", () => {
	// 1fdf486ca (#1468): a whole person inside the frame stays full-size across positions and detector confidence.
	test("the full-body classification follows the top of the person box independently of horizontal position and confidence", () => {
		for (const x of [0.06, 0.13, 0.24, 0.36]) {
			for (const y of [0.1, 0.17, 0.23]) {
				for (const confidence of [0.5, 0.77, 0.98]) {
					const spec = read([
						det("person", [x, y, x + 0.39, y + 0.6], confidence),
					]);
					expect(spec.person, JSON.stringify({ x, y, confidence })).toBe(
						y >= 0.15 ? "full" : "behind",
					);
					expect(spec.hands).toHaveLength(0);
				}
			}
		}
	});
	test("objects on a desk: a surface, three objects, no person", () => {
		const spec = read([
			det("laptop", [0.05, 0.1, 0.5, 0.4]),
			det("keyboard", [0.3, 0.6, 0.75, 0.75]),
			det("cup", [0.72, 0.3, 0.88, 0.5], 0.7, "#336699"),
		]);
		expect(spec.surface).toBe("desk");
		expect(spec.person).toBe("none");
		expect(spec.objects.map((o) => o.kind).sort()).toEqual([
			"cup",
			"keyboard",
			"laptop",
		]);
		expect(spec.objects.find((o) => o.kind === "cup")?.color).toBe("#336699");
	});

	test("a person who fills the picture is a close-up", () => {
		const spec = read(
			[det("person", [0, 0.02, 1, 1]), det("cup", [0.4, 0.7, 0.5, 0.8], 0.5)],
			true,
		);
		expect(spec.person).toBe("closeup");
	});

	test("a tall person beside the desk sits behind it; a whole person in the picture is full", () => {
		expect(
			read([
				det("person", [0.4, 0.1, 1, 0.9]),
				det("book", [0, 0.7, 0.5, 0.85]),
			]).person,
		).toBe("behind");
		expect(
			read([
				det("person", [0.05, 0.25, 0.45, 0.85]),
				det("laptop", [0.72, 0.36, 0.9, 0.5]),
			]).person,
		).toBe("full");
	});

	test("an arm cropped by the frame with no face seen is a hand, not a person", () => {
		const boxes = [
			det("laptop", [0, 0, 0.5, 0.55], 0.9),
			det("person", [0.29, 0.22, 1, 1], 0.56),
			det("person", [0.61, 0.87, 1, 1], 0.54),
		];
		const spec = read(boxes);
		expect(spec.person).toBe("none");
		expect(spec.hands.length).toBeGreaterThan(0);
		// the same box with a measured face is a person to frame
		expect(read([det("person", [0.2, 0.02, 1, 1], 0.9)], true).person).toBe(
			"closeup",
		);
	});

	test("lamp, pen holder, lantern and notebook become their own kinds; a tablet wins over the laptop it overlaps", () => {
		const spec = read([
			det("desk lamp", [0.1, 0, 0.6, 0.6], 0.57),
			det("pen holder", [0.46, 0.5, 0.6, 0.67], 0.28),
			det("lantern", [0.62, 0.45, 0.8, 0.65], 0.2),
			det("notebook", [0.3, 0.8, 0.55, 0.95], 0.3),
			det("laptop", [0.55, 0.6, 0.97, 0.97], 0.9),
			det("tablet", [0.55, 0.6, 0.97, 0.97], 0.7),
		]);
		expect(spec.objects.map((o) => o.kind).sort()).toEqual([
			"lamp",
			"lantern",
			"notebook",
			"pen_holder",
			"tablet",
		]);
	});

	test("duplicate boxes of one thing collapse and a wide phone is a tablet", () => {
		// 1fdf486ca (#1468): a specific tablet beats the generic laptop in either detection order and across scores.
		for (const confidence of [0.2, 0.32, 0.77, 0.98]) {
			for (const x of [0.12, 0.25, 0.42]) {
				const box: [number, number, number, number] = [x, 0.32, x + 0.31, 0.61];
				const pair = [det("tablet", box, confidence), det("laptop", box, 0.95)];
				for (const inputs of [pair, pair.toReversed()])
					expect(read(inputs).objects.map((o) => o.kind)).toEqual(["tablet"]);
			}
		}
		const spec = read([
			det("book", [0, 0.3, 0.5, 0.7], 0.9),
			det("book", [0.02, 0.32, 0.48, 0.68], 0.3),
			det("cell phone", [0.1, 0.1, 0.7, 0.3], 0.6),
			det("cup", [0.9, 0.9, 0.95, 0.95], 0.1),
		]);
		expect(spec.objects.map((o) => o.kind)).toEqual(["book", "tablet"]);
	});

	test("nothing found: no surface, no person", () => {
		const spec = read([]);
		expect(spec.surface).toBe("none");
		expect(spec.person).toBe("none");
		expect(spec.objects).toEqual([]);
	});
});
