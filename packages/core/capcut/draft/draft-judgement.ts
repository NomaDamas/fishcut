// The one judgement of a draft write (#1482): does the write put a value CapCut cannot read into the draft? The
// daemon's commit guard calls it for every write of a draft project, and the CLI's preview and `--dry-run` call the
// same function, so the screen and the CLI are refused for the same edits.
//
// It compares the draft's fishcut.json before and after the write, leaf by leaf (each key of `props`, each column of
// `keyframes`, every other field whole), and keeps the leaves of settings (namespace.ts FIELD_ROLES: a value a person
// sets on a track, a 조각 or an asset, not a record Fishcut keeps) that the write adds or changes. A leaf that
// disappears, or a 조각 prop set to its neutral value (NEUTRAL_SEGMENT_PROPS), is never counted: turning a leftover
// off always writes.
//   - CapCut's own files do not change and some setting leaf is gained: a change is refused; a replay (undo, redo, a
//     job's result) is let through with a warning. That is this judgement only: the codec write before it
//     (`draftOfDocument` in `syncDraft`) can still refuse a replay with `draft_unsupported`, for example while the
//     document holds a 조각 without CapCut fields (#1561).
//   - CapCut's own files change and some setting leaf is gained too: written with a warning.
import { toJs } from "../json-lossless.ts";
import {
	fieldRole,
	isNamespace,
	jsonEquals,
	NAMESPACE_FILE,
	type Namespace,
	NEUTRAL_SEGMENT_PROPS,
} from "../namespace.ts";
import { isObj, type Obj } from "../obj.ts";
import type { DraftFolder } from "./draft-folder.ts";

/** `change`: a person's or an agent's edit (apply, amend, a drag's commit). `replay`: undo, redo, a job's result. */
export type DraftWriteReason = "change" | "replay";

export interface DraftJudgement {
	/** Setting leaves of fishcut.json the write adds or changes, as `<node> <field>[.<key>]`. */
	readonly gained: readonly string[];
	/** Why the write must not happen; set only for a `change`. */
	readonly refused?: string;
	/**
	 * The refused leaves by node, for a screen that names them with its own labels (#1534); set with `refused` when
	 * every gained leaf belongs to a track, a 조각 or an asset.
	 */
	readonly fields?: readonly DraftField[];
	readonly warnings: readonly string[];
}

/** One gained setting of a node: `field` is the bare name (`exposure` of `props.exposure`, `volume` of `keyframes.volume`). */
export interface DraftField {
	readonly owner: "track" | "segment" | "asset";
	readonly id: string;
	readonly field: string;
	/** The leaf is the field's keyframes, not its plain value. */
	readonly keyframes?: true;
}

export interface JudgedWrite {
	/** The draft as it is on disk. */
	readonly donor: DraftFolder;
	/** The draft the writer made. */
	readonly out: DraftFolder;
	/** Paths in the draft the write changes: JSON files that differ and files copied in. */
	readonly changed: readonly string[];
	readonly reason: DraftWriteReason;
}

const LISTED = 8;

export const CANVAS_RATIO_WARNING =
	"canvas_config.ratio is not rewritten (the writer changes width and height only); CapCut may still show the old ratio label";

export function judgeDraftWrite(w: JudgedWrite): DraftJudgement {
	const before = namespaceIn(w.donor),
		after = namespaceIn(w.out);
	const leaves = gainedLeaves(before, after);
	const gained = leaves.map((l) => l.label);
	const warnings: string[] = [];
	if (canvasSizeChanged(w.donor, w.out)) warnings.push(CANVAS_RATIO_WARNING);
	if (gained.length === 0) return { gained, warnings };
	const list = listed(gained);
	if (w.changed.some((p) => p !== NAMESPACE_FILE)) {
		warnings.push(
			`${NAMESPACE_FILE} also changes: part of this edit is a Fishcut-only value that CapCut ignores (${list})`,
		);
		return { gained, warnings };
	}
	if (w.reason === "replay") {
		warnings.push(
			`only ${NAMESPACE_FILE} changes (Fishcut-only values CapCut ignores: ${list}): CapCut shows nothing of this step`,
		);
		return { gained, warnings };
	}
	const fields = leaves.every((l) => l.node !== undefined)
		? leaves.map((l) => l.node as DraftField)
		: undefined;
	return {
		gained,
		refused: `the edit would change only ${NAMESPACE_FILE} (Fishcut-only values CapCut ignores: ${list}), not CapCut's own files. Nothing was written${keyframesWayOut(leaves)}`,
		...(fields !== undefined ? { fields } : {}),
		warnings,
	};
}

/**
 * A column of keyframes the draft already keeps only in fishcut.json cannot be edited, but removing it whole is a
 * removal, which is always written: say so (#1534, a volume keyframe deleted from several).
 */
function keyframesWayOut(leaves: readonly Leaf[]): string {
	const kept = leaves.filter((l) => l.keptKeyframes && l.node !== undefined);
	if (kept.length === 0) return "";
	const names = [...new Set(kept.map((l) => l.node?.field))].join(", ");
	return `. These ${names} keyframes are kept only in ${NAMESPACE_FILE}: to change them, delete all ${names} keyframes of that 조각 instead (a removal is always written)`;
}

function listed(leaves: readonly string[]): string {
	const head = leaves.slice(0, LISTED).join(", ");
	return leaves.length > LISTED
		? `${head} and ${leaves.length - LISTED} more`
		: head;
}

/** The draft's fishcut.json; undefined when there is none or it is not one this code reads (the writer refuses those). */
export function namespaceIn(draft: DraftFolder): Namespace | undefined {
	const f = draft.files.find((x) => x.path === NAMESPACE_FILE);
	if (f?.kind !== "json") return undefined;
	const v = toJs(f.doc.root);
	return isNamespace(v) ? v : undefined;
}

const NODE_NAME: { [section: string]: string } = {
	tracks: "track",
	segments: "조각",
	assets: "asset",
};
const OWNER: { [section: string]: DraftField["owner"] } = {
	tracks: "track",
	segments: "segment",
	assets: "asset",
};

interface Leaf {
	/** `<node> <field>[.<key>]`, as `gained` lists it. */
	readonly label: string;
	/** Undefined for a leaf of the document, of the ids or of an unknown section. */
	readonly node?: DraftField;
	/** A keyframes column the draft already had, changed. */
	readonly keptKeyframes?: true;
}

function gainedLeaves(
	before: Namespace | undefined,
	after: Namespace | undefined,
): Leaf[] {
	const out: Leaf[] = [];
	if (!after) return out;
	const was = before as { [section: string]: unknown } | undefined;
	for (const [section, value] of Object.entries(after)) {
		if (section === "schema" || section === "version") continue;
		const prev = was?.[section];
		if (section === "document" || section === "ids") {
			if (isObj(value))
				nodeLeaves(
					section,
					section,
					value,
					isObj(prev) ? prev : undefined,
					out,
				);
		} else if (section in NODE_NAME) {
			if (!isObj(value)) continue;
			for (const [id, data] of Object.entries(value)) {
				if (!isObj(data)) continue;
				const p = isObj(prev) ? prev[id] : undefined;
				const label = `${NODE_NAME[section]} ${id}`;
				nodeLeaves(section, label, data, isObj(p) ? p : undefined, out, id);
			}
		} else if (!jsonEquals(prev, value)) out.push({ label: section }); // unknown section: whole, a setting (fail closed)
	}
	return out;
}

function nodeLeaves(
	section: string,
	label: string,
	data: Obj,
	prev: Obj | undefined,
	out: Leaf[],
	id?: string,
): void {
	const owner = OWNER[section];
	const node = (field: string, keyframes = false): DraftField | undefined =>
		owner === undefined || id === undefined
			? undefined
			: {
					owner,
					id,
					field,
					...(keyframes ? { keyframes: true as const } : {}),
				};
	for (const [field, value] of Object.entries(data)) {
		if (fieldRole(section, field) === "record") continue;
		const p = prev?.[field];
		if ((field === "props" || field === "keyframes") && isObj(value)) {
			const old = isObj(p) ? p : undefined;
			for (const [k, v] of Object.entries(value)) {
				if (jsonEquals(v, old?.[k])) continue;
				// a value that draws as the field absent: turning a setting off, a removal
				if (
					section === "segments" &&
					field === "props" &&
					k in NEUTRAL_SEGMENT_PROPS &&
					jsonEquals(v, NEUTRAL_SEGMENT_PROPS[k])
				)
					continue;
				const keyframes = field === "keyframes";
				const n = node(k, keyframes);
				out.push({
					label: `${label} ${field}.${k}`,
					...(n !== undefined ? { node: n } : {}),
					...(keyframes && old?.[k] !== undefined
						? { keptKeyframes: true as const }
						: {}),
				});
			}
		} else if (!jsonEquals(value, p)) {
			const n = node(field);
			out.push({
				label: `${label} ${field}`,
				...(n !== undefined ? { node: n } : {}),
			});
		}
	}
}

/** The canvas width or height changes: the writer keeps `canvas_config.ratio`, so CapCut may show the old label. */
function canvasSizeChanged(donor: DraftFolder, out: DraftFolder): boolean {
	const size = (d: DraftFolder) => {
		const f = d.files.find((x) => x.path === donor.timelinePath);
		if (f?.kind !== "json") return undefined;
		const info = toJs(f.doc.root);
		const c = isObj(info) ? info.canvas_config : undefined;
		return isObj(c) ? [c.width, c.height] : undefined;
	};
	const was = size(donor);
	const now = size(out);
	return was !== undefined && now !== undefined && !jsonEquals(was, now);
}
