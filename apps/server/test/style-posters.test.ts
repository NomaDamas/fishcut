// The example posters of the script styles (#774): every style has one, small, fresh against its inputs.
import { describe, expect, test } from "bun:test";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import {
	hashInputs,
	inputsHash,
	loadStamps,
	NON_PICTURE_STYLE_FIELDS,
	POSTER_DIR,
	pairOf,
	pictureInputs,
	posterProblems,
	styleFiles,
} from "../../../scripts/proof/lib/style-posters.ts";

const styleDir = join(
	import.meta.dir,
	"../../../packages/core/templates/styles",
);
// covers(command): style-poster
describe("style posters", () => {
	test("every style has a fresh poster and no extra stamp", () => {
		expect(posterProblems()).toEqual([]);
	});

	test("each poster is a small JPEG of a fixture pair that exists", () => {
		const stamps = loadStamps();
		for (const style of styleFiles()) {
			const file = join(POSTER_DIR, `${style.id}.jpg`);
			const head = readFileSync(file).subarray(0, 3);
			expect([...head]).toEqual([0xff, 0xd8, 0xff]);
			expect(statSync(file).size).toBeLessThan(40_000);
			expect(stamps.posters[style.id]?.pair).toBe(pairOf(style)?.id as string);
		}
	});

	test("the stamp follows the inputs: another style or frame gives another hash", () => {
		const [a, b] = styleFiles();
		if (!a || !b) throw new Error("need two styles");
		expect(inputsHash(a)).not.toBe(inputsHash(b));
		expect(inputsHash(a)).toBe(inputsHash(a));
	});

	// The poster stamps of the styles were made from the raw style files, before `card_summary` existed. The hash drops
	// that line and nothing else, so every stamp must still match byte for byte (not just "no problem found").
	test("a style's hash is what its stamp was made from: the stamps recorded without the card line still match (#1732)", () => {
		const stamps = loadStamps();
		for (const style of styleFiles()) {
			expect(inputsHash(style)).toBe(
				stamps.posters[style.id]?.inputs_sha256 as string,
			);
			const text = readFileSync(join(styleDir, `${style.id}.json`), "utf8");
			const seen = pictureInputs(text);
			// exactly the one line is gone, and nothing named in NON_PICTURE_STYLE_FIELDS is left
			expect(text.split("\n").length - seen.split("\n").length).toBe(
				NON_PICTURE_STYLE_FIELDS.length,
			);
			for (const key of NON_PICTURE_STYLE_FIELDS)
				expect(seen).not.toContain(`"${key}"`);
			// a file that never had the fields is returned untouched, so its hash is the raw file's hash
			expect(pictureInputs(seen)).toBe(seen);
		}
	});

	test("changing only the card line keeps the hash; changing any other field changes it (#1732)", () => {
		const [style] = styleFiles();
		if (!style) throw new Error("need a style");
		const text = readFileSync(join(styleDir, `${style.id}.json`), "utf8");
		const hash = (style: string) =>
			hashInputs({ style, frame: "{}", pair: null });
		const base = hash(text);
		// the card line, edited in place
		const edited = text.replace(
			/("card_summary":\s*)"[^"\n]*"/,
			'$1"전혀 다른 카드 문구"',
		);
		expect(edited).not.toBe(text);
		expect(hash(edited)).toBe(base);
		// every other top-level field: the same file written again with that one value changed
		const whole = JSON.parse(text) as Record<string, unknown>;
		const again = (o: Record<string, unknown>) =>
			`${JSON.stringify(o, null, "\t")}\n`;
		const baseAgain = hash(again(whole));
		expect(hash(again({ ...whole, card_summary: "또 다른 문구" }))).toBe(
			baseAgain,
		);
		const others = Object.keys(whole).filter(
			(k) => !(NON_PICTURE_STYLE_FIELDS as readonly string[]).includes(k),
		);
		expect(others.length).toBeGreaterThan(3);
		for (const key of others)
			expect(hash(again({ ...whole, [key]: { changed: key } }))).not.toBe(
				baseAgain,
			);
		// the frame text and the fixture pair still count
		expect(hashInputs({ style: text, frame: "{ }", pair: null })).not.toBe(
			hashInputs({ style: text, frame: "{}", pair: null }),
		);
		expect(
			hashInputs({ style: text, frame: "{}", pair: { id: "x" } }),
		).not.toBe(base);
	});

	test("the field is found by its exact key, not by a substring", () => {
		const file = (...lines: string[]) => `{\n${lines.join(",\n")}\n}\n`;
		const card = '\t"card_summary": "c"';
		const frame = '\t"frame": "f"';
		// a longer key, and a value that mentions the key, stay
		const note = '\t"card_summary_note": "n"';
		expect(pictureInputs(file(card, note, frame))).toBe(file(note, frame));
		const mention = '\t"summary": "see \\"card_summary\\": here"';
		expect(pictureInputs(file(mention, card, frame))).toBe(
			file(mention, frame),
		);
		// a same-named key that is not top-level is not a style field
		const nested = file('\t"rules": {\n\t\t"card_summary": "x"\n\t}', frame);
		expect(pictureInputs(nested)).toBe(nested);
		// what would cut the wrong text is refused: a nested key above the top-level one, a value over several lines,
		// the last field of the file (it leaves a comma behind)
		const refused = "one whole top-level line";
		expect(() =>
			pictureInputs(
				file('\t"rules": {\n\t\t"card_summary": "x"\n\t}', card, frame),
			),
		).toThrow(refused);
		expect(() =>
			pictureInputs(file('\t"card_summary": [\n\t\t"a"\n\t]', frame)),
		).toThrow(refused);
		expect(() => pictureInputs(file(frame, card))).toThrow(refused);
		// the named constant is the one list
		expect([...NON_PICTURE_STYLE_FIELDS]).toEqual(["card_summary"]);
	});
});
