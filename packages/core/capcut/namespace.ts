// The `fishcut` namespace file of a CapCut draft folder (goal capcut-render row 5 part B): Fishcut data that has no
// CapCut field. It is a separate file next to draft_info.json, never inside it, so a draft that was only read and
// written is byte-equal to its source and CapCut never has to keep keys it does not know. The file exists only when
// some Fishcut-only value differs from what an import would fill in.
//
//   fishcut.json  {schema, version, document?, ids?, tracks?, segments?, assets?}   keys sorted, 2-space indent
//
//   document   the Fishcut-only fields of the document: id (when not the one derived from the draft), frame, style, template_snapshot,
//              slots, script, notes, guides, grid, language, derived_from, and `assets`: assets no CapCut material stands for
//              (references, ...), whole
//   ids        core node id -> CapCut id, for nodes the core named (`seg_...`) that the writer gave a new uppercase UUID
//   tracks     by CapCut id: muted, hidden, locked, layer, main (`null` = the derived main mark was removed)
//   segments   by CapCut id: props (the whole prop object without the CapCut-mapped ones), timing, anchors, keyframes,
//              edited, disabled, stage3d_cut, source_clock (original mapping bound to native timing fields)
//   assets     by CapCut id: props (without the CapCut-mapped ones), provenance
//
// Which core field is Fishcut-only is the complement of docs/capcut/field-map.md (no second list).
import type { Json } from "../kernel/index.ts";

export const NAMESPACE_FILE = "fishcut.json";
export const NAMESPACE_SCHEMA = "fishcut.capcut-namespace";
export const NAMESPACE_VERSION = 1;

export type NodeData = { [field: string]: Json };

export interface Namespace {
	schema: typeof NAMESPACE_SCHEMA;
	version: typeof NAMESPACE_VERSION;
	document?: { [field: string]: Json };
	ids?: { [coreId: string]: string };
	tracks?: { [id: string]: NodeData };
	segments?: { [id: string]: NodeData };
	assets?: { [id: string]: NodeData };
}

/**
 * What a recorded field is (#1482). A `record` is something Fishcut keeps about the draft (the script, notes, which
 * words a 조각 hangs on, where an asset came from); writing it never needs CapCut. A `setting` is a value of a track, a
 * 조각 or an asset that a person sets in the editor: it is an edit of the timeline whether or not it changes a frame,
 * so a draft write that would put it only into this file is refused (draft-judgement.ts). A field this table does not
 * name counts as a `setting` (fail closed), so a new field the writer starts to record is refused on a draft until
 * someone decides what it is.
 */
export type FieldRole = "record" | "setting";

export const FIELD_ROLES: {
	readonly [section in Exclude<keyof Namespace, "schema" | "version">]:
		| FieldRole
		| { readonly [field: string]: FieldRole };
} = {
	document: {
		id: "record",
		frame: "record",
		style: "record",
		template_snapshot: "record",
		slots: "record",
		script: "record",
		notes: "record",
		guides: "record",
		grid: "record",
		language: "record",
		derived_from: "record",
		assets: "record",
	},
	ids: "record",
	tracks: {
		muted: "setting",
		hidden: "setting",
		locked: "setting",
		layer: "setting",
		main: "setting",
	},
	segments: {
		props: "setting",
		keyframes: "setting",
		source_clock: "setting",
		disabled: "setting",
		timing: "record",
		anchors: "record",
		edited: "record",
		stage3d_cut: "record",
	},
	assets: { props: "setting", provenance: "record" },
};

/**
 * 조각 settings whose value here draws and sounds exactly as the field being absent (#1482). The screen's or the
 * CLI's "off" for these stores the value instead of clearing the field (반복 배치 없음, 모션 블러 0, `audio pan --pan 0`),
 * so the judgement counts setting one as a removal. Each entry is proven by namespace-roles.test.ts: the plan with the
 * value equals the plan without the field. None goes in without that proof.
 */
export const NEUTRAL_SEGMENT_PROPS: { readonly [prop: string]: Json } = {
	repeat_mode: "none",
	motion_blur: 0,
	pan: 0,
};

/** The role of `field` in `section`; `setting` for anything the table does not name. */
export function fieldRole(section: string, field: string): FieldRole {
	const roles = (FIELD_ROLES as { [s: string]: unknown })[section];
	if (roles === "record" || roles === "setting") return roles;
	if (typeof roles === "object" && roles !== null)
		return (roles as { [f: string]: FieldRole })[field] ?? "setting";
	return "setting";
}

export function emptyNamespace(): Namespace {
	return { schema: NAMESPACE_SCHEMA, version: NAMESPACE_VERSION };
}

export function isNamespace(v: unknown): v is Namespace {
	return (
		typeof v === "object" &&
		v !== null &&
		(v as Namespace).schema === NAMESPACE_SCHEMA &&
		(v as Namespace).version === NAMESPACE_VERSION
	);
}

/** True when nothing Fishcut-only is recorded: the writer then writes no file. */
export function isEmptyNamespace(ns: Namespace): boolean {
	const has = (o: object | undefined) =>
		o !== undefined && Object.keys(o).length > 0;
	return !(
		has(ns.document) ||
		has(ns.ids) ||
		has(ns.tracks) ||
		has(ns.segments) ||
		has(ns.assets)
	);
}

function sortKeys(v: unknown): unknown {
	if (Array.isArray(v)) return v.map(sortKeys);
	if (typeof v === "object" && v !== null)
		return Object.fromEntries(
			Object.entries(v)
				.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
				.map(([k, x]) => [k, sortKeys(x)]),
		);
	return v;
}

export function serializeNamespace(ns: Namespace): string {
	return `${JSON.stringify(sortKeys(ns), null, 2)}\n`;
}

/** Values that are equal as JSON (key order does not matter). */
export function jsonEquals(a: unknown, b: unknown): boolean {
	return JSON.stringify(sortKeys(a)) === JSON.stringify(sortKeys(b));
}
