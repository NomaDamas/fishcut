// Writes a plain JSON value as a lossless tree, spelled like a donor tree where the value did not change: an unchanged
// subtree comes out as the donor's own nodes (so its bytes are the original's), a changed one keeps the donor's key
// order and number spelling where it can. Pure: no node APIs.
import {
	decodeString,
	encodeString,
	type JsonArr,
	type JsonMember,
	type JsonNode,
	type JsonObj,
	member,
} from "./json-lossless.ts";

export type Plain =
	| null
	| boolean
	| number
	| string
	| readonly Plain[]
	| { readonly [key: string]: Plain };

/** Donor nodes for new array elements or objects (a split half spells like the 조각 it came from). */
export type DonorHints = WeakMap<object, JsonNode>;

function isRecord(v: unknown): v is { readonly [key: string]: Plain } {
	return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Whether the tree and the value say the same thing (numbers by value, objects by keys, last duplicate key wins). */
export function nodeEquals(n: JsonNode, v: unknown): boolean {
	switch (n.t) {
		case "num":
			// -0 and 0 are equal here: a document saved as JSON loses the sign, the donor spelling brings it back
			return typeof v === "number" && Number(n.raw) === v;
		case "str":
			return typeof v === "string" && decodeString(n.raw) === v;
		case "lit":
			return n.raw === "null" ? v === null : v === (n.raw === "true");
		case "arr": {
			if (!Array.isArray(v) || v.length !== n.items.length) return false;
			return n.items.every((e, i) => nodeEquals(e.value, v[i]));
		}
		case "obj": {
			if (!isRecord(v)) return false;
			const last = new Map<string, JsonNode>();
			for (const m of n.members) last.set(decodeString(m.key), m.value);
			const keys = Object.keys(v);
			if (keys.length !== last.size) return false;
			for (const k of keys) {
				const d = last.get(k);
				if (d === undefined || !nodeEquals(d, v[k])) return false;
			}
			return true;
		}
	}
}

function numberRaw(v: number, donor: JsonNode | undefined): string {
	if (Object.is(v, -0)) return "-0";
	const s = String(v);
	// a float field stays a float: 2 over a donor "1.0" is "2.0"
	if (
		Number.isInteger(v) &&
		donor?.t === "num" &&
		/^-?[0-9]+\.[0-9]+$/.test(donor.raw) &&
		!/e/i.test(s)
	)
		return `${s}.0`;
	return s;
}

function elementKey(n: JsonNode): string | undefined {
	if (n.t !== "obj") return undefined;
	const id = member(n, "id")?.value;
	return id?.t === "str" ? decodeString(id.raw) : undefined;
}

function spellArray(
	v: readonly Plain[],
	d: JsonArr | undefined,
	hints: DonorHints,
	pre: string,
): JsonArr {
	const byId = new Map<string, JsonNode>();
	if (d)
		for (const e of d.items) {
			const k = elementKey(e.value);
			if (k !== undefined) byId.set(k, e.value);
		}
	const items = v.map((x, i) => {
		let donor: JsonNode | undefined;
		if (isRecord(x) && typeof x.id === "string")
			donor = byId.get(x.id) ?? d?.items[i]?.value; // a copy with a new id spells like its neighbour
		else donor = d?.items[i]?.value;
		if (isRecord(x)) donor = hints.get(x) ?? donor;
		return {
			post: d?.items[i]?.post ?? "",
			value: spell(
				x,
				donor,
				hints,
				i === 0 ? "" : (d?.items[i]?.value.pre ?? ""),
			),
		};
	});
	return { t: "arr", pre, items, empty: d?.empty ?? "" };
}

function spellObject(
	v: { readonly [key: string]: Plain },
	d: JsonObj | undefined,
	hints: DonorHints,
	pre: string,
): JsonObj {
	const done = new Set<string>();
	const members: JsonMember[] = [];
	const add = (key: string, dm: JsonMember | undefined) => {
		done.add(key);
		const value = v[key] as Plain;
		members.push({
			key: dm?.key ?? encodeString(key),
			kpre: dm?.kpre ?? "",
			cpre: dm?.cpre ?? "",
			post: dm?.post ?? "",
			value: spell(value, dm?.value, hints, dm?.value.pre ?? ""),
		});
	};
	if (d)
		for (const m of d.members) {
			const k = decodeString(m.key);
			if (!done.has(k) && Object.hasOwn(v, k)) add(k, member(d, k));
		}
	for (const k of Object.keys(v)) if (!done.has(k)) add(k, undefined);
	return { t: "obj", pre, members, empty: d?.empty ?? "" };
}

/** `v` as a tree, spelled like `donor` wherever the value is the same. `pre` is the whitespace before the value. */
export function spell(
	v: Plain,
	donor: JsonNode | undefined,
	hints: DonorHints = new WeakMap(),
	pre = donor?.pre ?? "",
): JsonNode {
	if (donor && nodeEquals(donor, v))
		return donor.pre === pre ? donor : ({ ...donor, pre } as JsonNode);
	if (v === null) return { t: "lit", raw: "null", pre };
	if (typeof v === "boolean")
		return { t: "lit", raw: v ? "true" : "false", pre };
	if (typeof v === "number") {
		if (!Number.isFinite(v))
			throw new Error(`cannot write ${String(v)} as JSON`);
		return { t: "num", raw: numberRaw(v, donor), pre };
	}
	if (typeof v === "string") return { t: "str", raw: encodeString(v), pre };
	if (Array.isArray(v))
		return spellArray(v, donor?.t === "arr" ? donor : undefined, hints, pre);
	return spellObject(
		v as { readonly [key: string]: Plain },
		donor?.t === "obj" ? donor : undefined,
		hints,
		pre,
	);
}
