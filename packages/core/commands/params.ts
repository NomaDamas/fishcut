// Typed reads of untrusted command params. Every read names its path so errors point at the bad field,
// and `done()` rejects params the command does not know (same rule as the document: no unknown fields).
import type { Json } from "../kernel/index.ts";
import { fail } from "./types.ts";

export type JsonObject = { readonly [key: string]: Json };

export function isObject(value: unknown): value is JsonObject {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

export class Params {
	readonly #values: JsonObject;
	readonly #path: string;
	readonly #read = new Set<string>();

	constructor(value: unknown, path = "params") {
		if (value !== undefined && !isObject(value))
			fail("bad_params", path, "params must be an object");
		this.#values = (value as JsonObject | undefined) ?? {};
		this.#path = path;
	}

	#at(key: string): string {
		return `${this.#path}.${key}`;
	}

	has(key: string): boolean {
		return Object.hasOwn(this.#values, key);
	}

	#get(key: string): Json | undefined {
		this.#read.add(key);
		return this.has(key) ? this.#values[key] : undefined;
	}

	#opt<T>(key: string, read: () => T): T | undefined {
		this.#read.add(key);
		return this.has(key) ? read() : undefined;
	}

	#required(key: string): Json {
		const v = this.#get(key);
		if (v === undefined)
			fail("bad_params", this.#at(key), `${key} is required`);
		return v;
	}

	string(key: string): string {
		const v = this.#required(key);
		if (typeof v !== "string" || v === "")
			fail("bad_params", this.#at(key), `${key} must be a non-empty string`);
		return v;
	}

	optString(key: string): string | undefined {
		return this.#opt(key, () => this.string(key));
	}

	/** Any string, empty allowed (text content). */
	text(key: string): string {
		const v = this.#required(key);
		if (typeof v !== "string")
			fail("bad_params", this.#at(key), `${key} must be a string`);
		return v;
	}

	int(key: string): number {
		const v = this.#required(key);
		if (typeof v !== "number" || !Number.isSafeInteger(v))
			fail("bad_params", this.#at(key), `${key} must be an integer`);
		return v;
	}

	optInt(key: string): number | undefined {
		return this.#opt(key, () => this.int(key));
	}

	number(key: string): number {
		const v = this.#required(key);
		if (typeof v !== "number" || !Number.isFinite(v))
			fail("bad_params", this.#at(key), `${key} must be a finite number`);
		return v;
	}

	optBoolean(key: string): boolean | undefined {
		if (!this.has(key)) return this.#opt(key, () => undefined);
		const v = this.#get(key);
		if (typeof v !== "boolean")
			fail("bad_params", this.#at(key), `${key} must be true or false`);
		return v;
	}

	oneOf<T extends string>(key: string, values: readonly T[]): T {
		const v = this.string(key);
		if (!(values as readonly string[]).includes(v))
			fail(
				"bad_params",
				this.#at(key),
				`${key} must be one of ${values.join(", ")}`,
			);
		return v as T;
	}

	optOneOf<T extends string>(key: string, values: readonly T[]): T | undefined {
		return this.#opt(key, () => this.oneOf(key, values));
	}

	object(key: string): JsonObject {
		const v = this.#required(key);
		if (!isObject(v))
			fail("bad_params", this.#at(key), `${key} must be an object`);
		return v;
	}

	optObject(key: string): JsonObject | undefined {
		return this.#opt(key, () => this.object(key));
	}

	/** Nested reader for an object param. */
	nested(key: string): Params {
		return new Params(this.object(key), this.#at(key));
	}

	optNested(key: string): Params | undefined {
		return this.#opt(key, () => this.nested(key));
	}

	/** Raw JSON value (validated later by the document check). */
	raw(key: string): Json | undefined {
		return this.#get(key);
	}

	/** Reject keys that were never read. Call after the last read. */
	done(): void {
		for (const key of Object.keys(this.#values))
			if (!this.#read.has(key))
				fail("bad_params", this.#at(key), `unknown param "${key}"`);
	}
}
