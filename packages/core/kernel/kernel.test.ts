import { describe, expect, test } from "bun:test";
import {
	ALLOWED_LICENSES,
	canonicalJson,
	defined,
	hasHidden,
	isPortablePath,
	LICENSE_GROUPS,
	licenseGroupOf,
	licenseInfoOf,
	plainLine,
	STAGE3D_MODULE_KINDS,
	stripUnseen,
	truthy,
} from "./index.ts";

describe("canonicalJson", () => {
	test("sorts keys at every depth and writes compact JSON (the bytes a document hash is made of)", () => {
		const value = {
			b: [3, { z: 1, a: [{ y: null, x: "é" }] }],
			a: 1.5,
			c: "한글",
			d: { 2: 1, 10: 2, a: true },
		};
		expect(canonicalJson(value)).toBe(
			'{"a":1.5,"b":[3,{"a":[{"x":"é","y":null}],"z":1}],"c":"한글","d":{"2":1,"10":2,"a":true}}',
		);
		expect(
			new Bun.CryptoHasher("sha256").update(canonicalJson(value)).digest("hex"),
		).toBe("f9b0a4ab82ecfb72fed78f41039856305b0ddd682b0fe5a742eabc7b39568595");
	});

	test("the same value in another key order gives the same bytes", () => {
		expect(canonicalJson({ a: 1, b: { c: 2, d: 3 } })).toBe(
			canonicalJson({ b: { d: 3, c: 2 }, a: 1 }),
		);
	});
});

describe("isPortablePath", () => {
	test("accepts relative paths inside the folder", () => {
		for (const p of ["a", "a/b.mp4", "media/clip 1.mov", "a.b/c"])
			expect(isPortablePath(p)).toBe(true);
	});

	test("rejects roots, drive letters, backslashes and empty, `.` or `..` parts", () => {
		for (const p of ["", "/a", "C:/a", "a\\b", "a//b", "./a", "a/../b", "a/"])
			expect(isPortablePath(p)).toBe(false);
	});
});

describe("allowed licenses", () => {
	test("every license names a group of LICENSE_GROUPS, and the lookups agree with the table", () => {
		for (const [id, info] of Object.entries(ALLOWED_LICENSES)) {
			expect(info.id).toBe(id);
			expect(LICENSE_GROUPS).toContain(info.group);
			expect(licenseInfoOf(id)).toBe(info);
			expect(licenseGroupOf(id)).toBe(info.group);
		}
	});

	test("an id outside the table is never allowed, also a name Object.prototype owns", () => {
		expect(licenseInfoOf("CC-BY-NC-4.0")).toBeUndefined();
		expect(licenseInfoOf("constructor")).toBeUndefined();
		expect(licenseGroupOf("toString")).toBeUndefined();
	});

	test("the Coverr API's license is the only non-commercial one", () => {
		const nc = Object.values(ALLOWED_LICENSES).filter((l) => !l.commercial);
		expect(nc.map((l) => l.id)).toEqual(["LicenseRef-Coverr-API"]);
	});
});

describe("3D kit module kinds", () => {
	test("five kinds in the order the kit lists them", () => {
		expect([...STAGE3D_MODULE_KINDS]).toEqual([
			"stage",
			"camera",
			"motion",
			"look",
			"prop",
		]);
	});
});

describe("defined and truthy", () => {
	const values = { z: 0, a: "", u: undefined, n: null, f: false, k: "v" };

	test("defined leaves out only the undefined keys and keeps the order", () => {
		expect(JSON.stringify(defined(values))).toBe(
			'{"z":0,"a":"","n":null,"f":false,"k":"v"}',
		);
		expect("u" in defined(values)).toBe(false);
	});

	test("truthy leaves out every falsy value", () => {
		expect(Object.keys(truthy(values))).toEqual(["k"]);
	});
});

describe("characters that are not drawn", () => {
	// a grapheme joiner, a variation selector, one of its supplement, a Hangul filler, a zero width space
	const unseen = ["\u034f", "\ufe0f", "\u{e0100}", "\u3164", "\u200b"];

	test("are found and taken out, also inside a word", () => {
		for (const c of unseen) {
			expect(hasHidden(`every${c}one`), c.codePointAt(0)?.toString(16)).toBe(
				true,
			);
			expect(stripUnseen(`every${c}one`)).toBe("everyone");
			expect(plainLine(` every${c}one `)).toBe("everyone");
		}
	});

	test("control characters and line breaks become spaces in a plain line", () => {
		expect(hasHidden("one\ntwo")).toBe(true);
		expect(plainLine("one\ntwo\u2028three\u0007")).toBe("one two three");
		expect(hasHidden("한 줄의 글, plain words 123")).toBe(false);
	});
});
