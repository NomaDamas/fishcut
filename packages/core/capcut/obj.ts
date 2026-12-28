// The checks of a CapCut draft's JSON that the mappings of this folder share (a leaf module: mapping.ts imports the
// mappings, so they cannot import it back).
import type { Json } from "../kernel/index.ts";

export type Obj = { [key: string]: Json };

/** A JSON object: not null, not an array. */
export function isObj(v: unknown): v is Obj {
	return typeof v === "object" && v !== null && !Array.isArray(v);
}

export function asObj(v: unknown): Obj | undefined {
	return isObj(v) ? v : undefined;
}

/** A whole number a JSON number can hold exactly, or undefined. */
export function asInt(v: unknown): number | undefined {
	return typeof v === "number" && Number.isSafeInteger(v) ? v : undefined;
}

/** A finite number, or the fallback (undefined when none is given). */
export function num(v: unknown): number | undefined;
export function num(v: unknown, fallback: number): number;
export function num(v: unknown, fallback?: number): number | undefined {
	return typeof v === "number" && Number.isFinite(v) ? v : fallback;
}
