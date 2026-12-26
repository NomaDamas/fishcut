import { expect, test } from "bun:test";
import {
	canonicalJson,
	parseJson,
	serializeJson,
	unsafeNumbers,
} from "./json-lossless.ts";

test("equivalent decimal spellings preserve the exact value beyond binary64 precision", () => {
	const spellings = [
		"9007199254740993",
		"9007199254740993.0",
		"90071992547409930e-1",
	];
	for (const literal of spellings) {
		const tree = parseJson(literal);
		expect(serializeJson(tree)).toBe(literal);
		expect(canonicalJson(tree)).toBe(
			canonicalJson(parseJson(spellings[0] as string)),
		);
		expect(unsafeNumbers(tree.root)).toEqual([literal]);
	}
	const canonical = (s: string) => canonicalJson(parseJson(s));
	expect(canonical("9007199254740993.0")).not.toBe(
		canonical("9007199254740992.0"),
	);
	expect(canonical("0.10000000000000000001")).not.toBe(canonical("0.1"));
	expect(unsafeNumbers(parseJson("0.1").root)).toEqual([]);
	expect(unsafeNumbers(parseJson("1e-999").root)).toEqual(["1e-999"]);
	expect(canonical("-0.0e9999")).toBe("0");
	expect(canonical("1e9999999")).toBe(canonical("10e9999998"));
});

test("a scalar at depth 512 prints unchanged and the next level reports the depth limit", () => {
	const nested = (depth: number) => `${"[".repeat(depth)}0${"]".repeat(depth)}`;
	expect(serializeJson(parseJson(nested(512)))).toBe(nested(512));
	expect(() => parseJson(nested(513))).toThrow(
		"nesting too deep at offset 513",
	);
});
