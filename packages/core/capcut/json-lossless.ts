// Lossless JSON for CapCut drafts (goal capcut-render, row 5). `serializeJson(parseJson(text)) === text` for every
// JSON text accepted by the parser (values up to depth 512, root at 0): the tree keeps the exact spelling of every number and string (1.0 vs 1, exponents, -0, \u escapes,
// escaped slashes), the key order, duplicate keys, and every whitespace run. Pure: no node APIs.

export interface JsonNum {
	readonly t: "num";
	raw: string;
	pre: string;
}
export interface JsonStr {
	readonly t: "str";
	/** The literal with its quotes, exactly as written. */
	raw: string;
	pre: string;
}
export interface JsonLit {
	readonly t: "lit";
	raw: "true" | "false" | "null";
	pre: string;
}
export interface JsonMember {
	/** The key literal with its quotes, exactly as written. */
	key: string;
	/** Whitespace before the key, before the colon, and after the value (before `,` or `}`). */
	kpre: string;
	cpre: string;
	post: string;
	value: JsonNode;
}
export interface JsonObj {
	readonly t: "obj";
	pre: string;
	members: JsonMember[];
	/** Whitespace inside `{}` when empty. */
	empty: string;
}
export interface JsonElem {
	post: string;
	value: JsonNode;
}
export interface JsonArr {
	readonly t: "arr";
	pre: string;
	items: JsonElem[];
	empty: string;
}
export type JsonNode = JsonNum | JsonStr | JsonLit | JsonObj | JsonArr;

export interface JsonDoc {
	root: JsonNode;
	/** Whitespace after the root value (the trailing newline, if any). */
	tail: string;
}

export class JsonParseError extends Error {
	constructor(
		message: string,
		readonly offset: number,
	) {
		super(`${message} at offset ${offset}`);
	}
}

const WS = /[ \t\n\r]*/y;
const NUM = /-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/y;

class Reader {
	pos = 0;
	constructor(readonly s: string) {}

	ws(): string {
		WS.lastIndex = this.pos;
		const m = WS.exec(this.s);
		const out = m ? m[0] : "";
		this.pos += out.length;
		return out;
	}

	fail(what: string): never {
		throw new JsonParseError(what, this.pos);
	}

	/** A string literal with its quotes, validated (no raw control characters, legal escapes only). */
	str(what: string): string {
		const s = this.s;
		const start = this.pos;
		if (s[start] !== '"') this.fail(`expected ${what}`);
		let i = start + 1;
		for (;;) {
			const c = s.charCodeAt(i);
			if (Number.isNaN(c)) this.fail("unterminated string");
			if (c === 0x22) break;
			if (c < 0x20) this.fail("control character in string");
			if (c === 0x5c) {
				const e = s[i + 1];
				if (e !== undefined && '"\\/bfnrt'.includes(e)) i += 2;
				else if (e === "u" && /^[0-9a-fA-F]{4}$/.test(s.slice(i + 2, i + 6)))
					i += 6;
				else {
					this.pos = i;
					this.fail("bad escape");
				}
			} else i++;
		}
		this.pos = i + 1;
		return s.slice(start, this.pos);
	}

	take(re: RegExp, what: string): string {
		re.lastIndex = this.pos;
		const m = re.exec(this.s);
		if (!m) this.fail(`expected ${what}`);
		this.pos += m[0].length;
		return m[0];
	}

	value(depth: number): JsonNode {
		if (depth > 512) this.fail("nesting too deep");
		const pre = this.ws();
		const c = this.s[this.pos];
		if (c === "{") return this.object(pre, depth);
		if (c === "[") return this.array(pre, depth);
		if (c === '"') return { t: "str", raw: this.str("string"), pre };
		if (c === "t" || c === "f" || c === "n") {
			for (const lit of ["true", "false", "null"] as const)
				if (this.s.startsWith(lit, this.pos)) {
					this.pos += lit.length;
					return { t: "lit", raw: lit, pre };
				}
			this.fail("unexpected token");
		}
		if (c === "-" || (c !== undefined && c >= "0" && c <= "9"))
			return { t: "num", raw: this.take(NUM, "number"), pre };
		return this.fail(c === undefined ? "unexpected end" : "unexpected token");
	}

	object(pre: string, depth: number): JsonObj {
		this.pos++;
		const members: JsonMember[] = [];
		const first = this.ws();
		if (this.s[this.pos] === "}") {
			this.pos++;
			return { t: "obj", pre, members, empty: first };
		}
		let kpre = first;
		for (;;) {
			const key = this.str("object key");
			const cpre = this.ws();
			if (this.s[this.pos] !== ":") this.fail("expected ':'");
			this.pos++;
			const value = this.value(depth + 1);
			const post = this.ws();
			members.push({ key, kpre, cpre, post, value });
			const c = this.s[this.pos];
			this.pos++;
			if (c === "}") return { t: "obj", pre, members, empty: "" };
			if (c !== ",") {
				this.pos--;
				this.fail("expected ',' or '}'");
			}
			kpre = this.ws();
		}
	}

	array(pre: string, depth: number): JsonArr {
		this.pos++;
		const items: JsonElem[] = [];
		const save = this.pos;
		const first = this.ws();
		if (this.s[this.pos] === "]") {
			this.pos++;
			return { t: "arr", pre, items, empty: first };
		}
		this.pos = save;
		for (;;) {
			const value = this.value(depth + 1);
			const post = this.ws();
			items.push({ value, post });
			const c = this.s[this.pos];
			this.pos++;
			if (c === "]") return { t: "arr", pre, items, empty: "" };
			if (c !== ",") {
				this.pos--;
				this.fail("expected ',' or ']'");
			}
		}
	}
}

/** Parses strict JSON text (no BOM, no comments, no NaN) into a tree that prints back byte for byte. */
export function parseJson(text: string): JsonDoc {
	const r = new Reader(text);
	const root = r.value(0);
	const tail = r.ws();
	if (r.pos !== text.length) r.fail("trailing characters");
	return { root, tail };
}

function emit(n: JsonNode, out: string[]): void {
	out.push(n.pre);
	switch (n.t) {
		case "num":
		case "str":
		case "lit":
			out.push(n.raw);
			return;
		case "obj":
			out.push("{");
			if (n.members.length === 0) out.push(n.empty);
			n.members.forEach((m, i) => {
				if (i > 0) out.push(",");
				out.push(m.kpre, m.key, m.cpre, ":");
				emit(m.value, out);
				out.push(m.post);
			});
			out.push("}");
			return;
		case "arr":
			out.push("[");
			if (n.items.length === 0) out.push(n.empty);
			n.items.forEach((e, i) => {
				if (i > 0) out.push(",");
				emit(e.value, out);
				out.push(e.post);
			});
			out.push("]");
			return;
	}
}

export function serializeJson(doc: JsonDoc): string {
	const out: string[] = [];
	emit(doc.root, out);
	out.push(doc.tail);
	return out.join("");
}

/** The decoded value of a string literal (`raw` with its quotes). */
export function decodeString(raw: string): string {
	return JSON.parse(raw) as string;
}

/** A string literal for `value`, the way `JSON.stringify` spells it. */
export function encodeString(value: string): string {
	return JSON.stringify(value);
}

/** The member of an object by decoded key (the last one when a key repeats, like `JSON.parse`). */
export function member(obj: JsonObj, key: string): JsonMember | undefined {
	for (let i = obj.members.length - 1; i >= 0; i--) {
		const m = obj.members[i];
		if (m && (m.key === `"${key}"` || decodeString(m.key) === key)) return m;
	}
	return undefined;
}

/** Sets a string member in place; the surrounding spelling of the file stays. Returns false when the key is absent. */
export function setStringMember(
	obj: JsonObj,
	key: string,
	value: string,
): boolean {
	const m = member(obj, key);
	if (m?.value.t !== "str") return false;
	m.value.raw = encodeString(value);
	return true;
}

/** Plain JS value (numbers as `Number`; use `unsafeNumbers` to find the ones that lose digits). */
export function toJs(n: JsonNode): unknown {
	switch (n.t) {
		case "num":
			return Number(n.raw);
		case "str":
			return decodeString(n.raw);
		case "lit":
			return n.raw === "null" ? null : n.raw === "true";
		case "arr":
			return n.items.map((e) => toJs(e.value));
		case "obj":
			return Object.fromEntries(
				n.members.map((m) => [decodeString(m.key), toJs(m.value)]),
			);
	}
}

/** Exact decimal value normalized as a signed coefficient and power of ten. Never expands exponents. */
function decimalKey(raw: string): string {
	const [mantissa = "", exponent] = raw.toLowerCase().split("e");
	const [whole = "", fraction = ""] = mantissa.replace(/^-/, "").split(".");
	const digits = (whole + fraction).replace(/^0+/, "");
	if (!digits) return "0";
	let end = digits.length;
	while (digits.charCodeAt(end - 1) === 48) end--;
	const coefficient = digits.slice(0, end);
	const power =
		BigInt(exponent ?? "0") +
		BigInt(digits.length - coefficient.length - fraction.length);
	return (
		(raw.startsWith("-") ? "-" : "") +
		coefficient +
		(power === 0n ? "" : `e${power}`)
	);
}

/** Report unsafe integers and decimals that lose significant digits in a Number -> text round trip. */
export function unsafeNumbers(n: JsonNode, into: string[] = []): string[] {
	switch (n.t) {
		case "num": {
			const v = Number(n.raw);
			if (
				!Number.isFinite(v) ||
				(Number.isInteger(v) && !Number.isSafeInteger(v)) ||
				decimalKey(String(v)) !== decimalKey(n.raw)
			)
				into.push(n.raw);
			return into;
		}
		case "arr":
			for (const e of n.items) unsafeNumbers(e.value, into);
			return into;
		case "obj":
			for (const m of n.members) unsafeNumbers(m.value, into);
			return into;
		default:
			return into;
	}
}

function canon(n: JsonNode): string {
	switch (n.t) {
		case "num": {
			const exact = decimalKey(n.raw);
			const number = Number(n.raw);
			// Preserve the usual shortest display when it represents the exact decimal value.
			return Number.isFinite(number) && decimalKey(String(number)) === exact
				? String(number)
				: exact;
		}
		case "str":
			return JSON.stringify(decodeString(n.raw));
		case "lit":
			return n.raw;
		case "arr":
			return `[${n.items.map((e) => canon(e.value)).join(",")}]`;
		case "obj": {
			const seen = new Map<string, string>();
			for (const m of n.members) seen.set(decodeString(m.key), canon(m.value));
			return `{${[...seen.keys()]
				.sort()
				.map((k) => `${JSON.stringify(k)}:${seen.get(k)}`)
				.join(",")}}`;
		}
	}
}

/**
 * Canonical form: keys sorted, whitespace and number/string spelling dropped (equal values compare equal), duplicate
 * keys collapsed to the last. Two drafts that differ only in layout have the same canonical text.
 */
export function canonicalJson(doc: JsonDoc): string {
	return canon(doc.root);
}
