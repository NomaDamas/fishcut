import { ac1 } from "./ac-1.ts";
import { ac2 } from "./ac-2.ts";
import { ac3 } from "./ac-3.ts";
import { ac4 } from "./ac-4.ts";
import { ac5 } from "./ac-5.ts";
import { ac6 } from "./ac-6.ts";
import type { AcEntry } from "./types.ts";

/**
 * Every Proof item. A row that builds a feature replaces its own entry's `check` (one file per item); no row touches
 * another item's file. Order is the order of the report lines.
 */
export const REGISTRY: readonly AcEntry[] = [
	{ id: 1, title: "draft import/write round trip", check: ac1 },
	{ id: 2, title: "render equals the CapCut golden", check: ac2 },
	{ id: 3, title: "resource classification", check: ac3 },
	{
		id: 4,
		title: "feature table has a command and a test per row",
		check: ac4,
	},
	{ id: 5, title: "HyperFrames and three.js clip insertion", check: ac5 },
	{
		id: 6,
		title: "check, check, Python suites, export render tests, proof",
		check: ac6,
	},
];
