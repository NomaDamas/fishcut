// Compatibility oracle for the 64-bit hash used by preview plans and existing proofs.
import { expect, test } from "bun:test";
import { hashPlan } from "./planner.ts";

function bigintReference(value: unknown): string {
	const text = JSON.stringify(value, (_key, v) =>
		v && typeof v === "object" && !Array.isArray(v)
			? Object.fromEntries(
					Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
				)
			: v,
	);
	let hash = 0xcbf29ce484222325n;
	for (let i = 0; i < text.length; i++)
		hash =
			((hash ^ BigInt(text.charCodeAt(i))) * 0x100000001b3n) &
			0xffffffffffffffffn;
	return hash.toString(16).padStart(16, "0");
}

test("hashPlan remains byte-for-byte compatible with the independent BigInt UTF-16 oracle", () => {
	const cases: unknown[] = [
		null,
		true,
		false,
		0,
		-0,
		Number.MAX_SAFE_INTEGER,
		{ z: 1, a: 2 },
		{ a: 2, z: 1 },
		[],
		[undefined, NaN, Infinity],
		{ text: "한글 자막 👋🏽 café", glyphs: [{ x: 0.001, opacity: 0.5 }] },
		"\ud800",
		"\udfff",
		"\u0000\u007f",
		{ text: "가😀a".repeat(5000) },
	];
	let seed = 0x12345678;
	const next = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0);
	for (let i = 0; i < 1000; i++) {
		const text = String.fromCharCode(
			...Array.from({ length: 30 }, () => next() & 0xffff),
		);
		cases.push({
			z: next() / 4294967296,
			frame: i,
			a: [text, { opacity: next() / 4294967296, x: next() - 2147483648 }],
			optional: undefined,
		});
	}
	for (const value of cases)
		expect(hashPlan(value)).toBe(bigintReference(value));
});
test("hashPlan preserves canonical key order, mutation sensitivity and JSON rejection behavior", () => {
	expect(hashPlan({ z: 2, a: { y: 1, x: 0 } })).toBe(
		hashPlan({ a: { x: 0, y: 1 }, z: 2 }),
	);
	expect(hashPlan({ frame: 1, text: "한글" })).not.toBe(
		hashPlan({ frame: 2, text: "한글" }),
	);
	expect(() => hashPlan(1n)).toThrow();
	const cycle: { self?: unknown } = {};
	cycle.self = cycle;
	expect(() => hashPlan(cycle)).toThrow();
});
