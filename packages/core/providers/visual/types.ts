// VisualStage3d: build a 3D stage and render it as one clip per cut. The request is plain data (a 3D stage description
// in the provider's own file shape, which cuts to render, where to write); the result maps each cut to its file.
// A provider never sees the video document. The daemon (apps/server/src/stage3d-jobs.ts) turns each cut into
// one asset and one segment.

import type { Json } from "../../kernel/index.ts";
import type { ModelEntry } from "../catalog.ts";
import type { RunContext } from "../provider.ts";
// The one cut id rule, shared with the Python and shell side of the 3D path (render.sh, clips.py, kit).
import cutIdRule from "./cut-id.json" with { type: "json" };

/** Cut ids become file names and command-line values: no "/", no ".", no leading "-", at most 64 chars. */
export const CUT_ID = new RegExp(cutIdRule.pattern);

export function isCutId(id: unknown): id is string {
	return typeof id === "string" && CUT_ID.test(id);
}

export interface Stage3dRequest {
	readonly model: ModelEntry;
	/** The 3D stage in the provider's own file shape (for the Blender + Unity kit: the `./fishcut 3d render` cuts file). */
	readonly stage3d: { readonly [key: string]: Json };
	/** Cut ids to render; empty or missing = every cut. */
	readonly only?: readonly string[];
	/** Folder the clips go into (absolute). Created if missing. */
	readonly out: string;
	/** Folder the provider may keep between runs (caches, a renderer project). */
	readonly cacheDir: string;
	/** Worker-supplied runtime and approved script bytes. Never resolved from scene data. */
	readonly skillRenderer?: {
		readonly source: string;
		readonly electron: string;
		readonly entry: string;
	};
}

export interface Stage3dCut {
	readonly id: string;
	/** Absolute path of the clip. */
	readonly file: string;
	readonly frames: number;
	readonly fps: number;
	readonly w: number;
	readonly h: number;
	readonly duration_us: number;
	readonly alpha: boolean;
	readonly sha256: string;
	readonly bytes: number;
	/** Hash of what made this cut (the provider's recipe), for provenance. */
	readonly recipe: string;
}

export interface Stage3dResult {
	readonly cuts: readonly Stage3dCut[];
}

export interface VisualStage3d {
	renderStage3d(req: Stage3dRequest, ctx: RunContext): Promise<Stage3dResult>;
}

/** The cuts a 3D stage describes: id and frame count, plus the 3D stage's fps and size (no provider needed). */
export interface Stage3dOutline {
	readonly fps: number;
	readonly w: number;
	readonly h: number;
	readonly cuts: readonly { readonly id: string; readonly frames: number }[];
}

/** Reads the outline of a kit-style 3D stage ({w, h, fps, cuts: [{id, frames, ...}]}); throws on a bad shape. */
export function stage3dOutline(stage3d: unknown): Stage3dOutline {
	const s = stage3d as {
		w?: unknown;
		h?: unknown;
		fps?: unknown;
		cuts?: unknown;
	} | null;
	if (typeof s !== "object" || s === null)
		throw new Error("stage3d is not an object");
	const pos = (v: unknown, name: string): number => {
		if (typeof v !== "number" || !Number.isInteger(v) || v <= 0)
			throw new Error(`stage3d ${name} must be a positive integer`);
		return v;
	};
	const w = pos(s.w, "w");
	const h = pos(s.h, "h");
	const fps = s.fps === undefined ? 30 : pos(s.fps, "fps");
	if (!Array.isArray(s.cuts) || s.cuts.length === 0)
		throw new Error("stage3d cuts must be a non-empty list");
	const seen = new Set<string>();
	const cuts = s.cuts.map(
		(c: { id?: unknown; frames?: unknown }, i: number) => {
			if (!isCutId(c?.id))
				throw new Error(
					`stage3d cuts[${i}].id ${JSON.stringify(c?.id)} must match ${CUT_ID.source}`,
				);
			if (seen.has(c.id)) throw new Error(`stage3d cut id "${c.id}" repeats`);
			seen.add(c.id);
			return { id: c.id, frames: pos(c.frames, `cuts[${i}].frames`) };
		},
	);
	return { fps, w, h, cuts };
}

/** Length of `frames` at `fps` in microseconds. */
export function framesToUs(frames: number, fps: number): number {
	return Math.round((frames * 1_000_000) / fps);
}
