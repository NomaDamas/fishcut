import type { Json } from "@fishcut/core/kernel";

/** A document value read as a number, else `fallback`. */
export const num = <F>(value: Json | undefined, fallback: F) =>
	typeof value === "number" ? value : fallback;

/** A document value read as text, else `fallback`. */
export const str = <F>(value: Json | undefined, fallback: F) =>
	typeof value === "string" ? value : fallback;
