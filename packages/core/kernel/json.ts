// JSON values and their canonical form. Any module may use these; none of them knows the video document.

export type Json =
	| null
	| boolean
	| number
	| string
	| readonly Json[]
	| { readonly [key: string]: Json };

export function sortKeys(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(sortKeys);
	if (typeof value === "object" && value !== null) {
		const out: Record<string, unknown> = {};
		for (const key of Object.keys(value).sort())
			out[key] = sortKeys((value as Record<string, unknown>)[key]);
		return out;
	}
	return value;
}

/** Compact, key-sorted JSON. The input for hashes. */
export function canonicalJson(value: unknown): string {
	return JSON.stringify(sortKeys(value));
}
