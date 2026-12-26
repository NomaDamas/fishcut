// Document hash helper for AC-4: "a clip moved in the web UI and then undone returns the document to a hash equal
// to the starting one". The harness hashes the document it reads from the daemon, so the check does not depend on
// how a daemon reports its own hash.
import { createHash } from "node:crypto";

/** JSON with object keys sorted, so two documents with the same content hash the same. */
export function canonicalJson(value: unknown): string {
	return JSON.stringify(sortKeys(value));
}

function sortKeys(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(sortKeys);
	if (value !== null && typeof value === "object") {
		const out: Record<string, unknown> = {};
		for (const key of Object.keys(value).sort()) {
			out[key] = sortKeys((value as Record<string, unknown>)[key]);
		}
		return out;
	}
	return value;
}

export interface HashOptions {
	/** Keys dropped at every depth before hashing: revision counters, timestamps, anything that is not content. */
	omitKeys?: string[];
}

export function hashDocument(
	value: unknown,
	options: HashOptions = {},
): string {
	const omit = new Set(options.omitKeys ?? []);
	const strip = (node: unknown): unknown => {
		if (Array.isArray(node)) return node.map(strip);
		if (node !== null && typeof node === "object") {
			return Object.fromEntries(
				Object.entries(node)
					.filter(([key]) => !omit.has(key))
					.map(([key, child]) => [key, strip(child)]),
			);
		}
		return node;
	};
	return createHash("sha256")
		.update(canonicalJson(omit.size ? strip(value) : value))
		.digest("hex");
}

/** Reads the document through `read` and hashes it. */
export async function readHash(
	read: () => Promise<unknown>,
	options: HashOptions = {},
): Promise<string> {
	return hashDocument(await read(), options);
}

const short = (hash: string) => hash.slice(0, 12);

export function assertHashEqual(
	before: string,
	after: string,
	what: string,
): void {
	if (before !== after)
		throw new Error(
			`${what}: document hash ${short(after)} differs from the starting ${short(before)}`,
		);
}

export function assertHashChanged(
	before: string,
	after: string,
	what: string,
): void {
	if (before === after)
		throw new Error(
			`${what}: document hash ${short(after)} did not change from the starting hash`,
		);
}
