// The commands of 안내선 and 미리보기 격자 (glossary, #2595, document/guides.ts). A list with no lines and a document with
// no grid are stored as no field (one form per value).
import {
	GRID_COUNT_MAX,
	GRID_PRESETS,
	GRID_SQUARE_MIN,
	type GridMargin,
	GUIDE_AXES,
	GUIDE_NAME_MAX,
	GUIDES_MAX,
	type Guide,
	type GuideAxis,
	type GuideGrid,
	gridFits,
	gridPreset,
	guideSide,
	newId,
	sameGrid,
	type VideoDocument,
} from "../document/index.ts";
import { defined } from "../kernel/index.ts";
import { CommandHandler } from "./command.ts";
import { without } from "./edit.ts";
import type { Params } from "./params.ts";
import { badParam, conflict, notFound } from "./types.ts";

function withGuides(
	doc: VideoDocument,
	guides: readonly Guide[],
): VideoDocument {
	return guides.length > 0 ? { ...doc, guides } : without(doc, "guides");
}

function locate(doc: VideoDocument, id: string): Guide {
	return (
		(doc.guides ?? []).find((g) => g.id === id) ??
		notFound("guide_id", `guide "${id}" does not exist`)
	);
}

function place(doc: VideoDocument, axis: GuideAxis, at: number): number {
	const side = guideSide(axis, doc.canvas);
	if (at < 0 || at > side)
		badParam(
			"at",
			`at must be from 0 to ${side}, the canvas ${axis === "x" ? "width" : "height"} in px`,
		);
	return at;
}

function nameOf(name: string): string | undefined {
	const text = name.trim();
	if (text.length > GUIDE_NAME_MAX)
		badParam("name", `a name is at most ${GUIDE_NAME_MAX} characters`);
	return text || undefined;
}

export class AddGuideCommand extends CommandHandler {
	readonly type = "guide.add";
	readonly description =
		"Put a guide line on the preview (never drawn into the video)";
	readonly params = {
		axis: '"x": an upright line, "y": a level line',
		at: "Whole canvas px from the left edge (x) or the top edge (y)",
		name: 'Optional: what the line is for, e.g. "제목 위"',
		id: "Optional id for the new guide",
	};

	run(doc: VideoDocument, p: Params): VideoDocument {
		const axis = p.oneOf("axis", GUIDE_AXES);
		const at = place(doc, axis, p.int("at"));
		const name = p.has("name") ? nameOf(p.text("name")) : undefined;
		const id = p.optString("id") ?? newId("guide");
		p.done();
		const guides = doc.guides ?? [];
		if (guides.some((g) => g.id === id))
			conflict("id", `guide "${id}" already exists`);
		if (guides.length >= GUIDES_MAX)
			conflict("axis", `a video holds at most ${GUIDES_MAX} guides`);
		return withGuides(doc, [...guides, { id, axis, at, ...defined({ name }) }]);
	}
}

export class SetGuideCommand extends CommandHandler {
	readonly type = "guide.set";
	readonly description = "Move or name a guide line";
	readonly params = {
		guide_id: "Guide",
		at: "New place, whole canvas px from the left edge (x) or the top edge (y)",
		name: "New name; an empty text takes the name off",
	};

	run(doc: VideoDocument, p: Params): VideoDocument {
		const guide = locate(doc, p.string("guide_id"));
		const at = p.has("at") ? place(doc, guide.axis, p.int("at")) : guide.at;
		const name = p.has("name") ? nameOf(p.text("name")) : guide.name;
		p.done();
		if (at === guide.at && name === guide.name) return doc;
		const next: Guide = { ...without(guide, "name"), at, ...defined({ name }) };
		return withGuides(
			doc,
			(doc.guides ?? []).map((g) => (g === guide ? next : g)),
		);
	}
}

export class DeleteGuideCommand extends CommandHandler {
	readonly type = "guide.delete";
	readonly description = "Take one guide line away";
	readonly params = { guide_id: "Guide" };

	run(doc: VideoDocument, p: Params): VideoDocument {
		const guide = locate(doc, p.string("guide_id"));
		p.done();
		return withGuides(
			doc,
			(doc.guides ?? []).filter((g) => g !== guide),
		);
	}
}

export class ClearGuidesCommand extends CommandHandler {
	readonly type = "guide.clear";
	readonly description = "Take every guide line away (the grid stays)";
	readonly params = {};

	run(doc: VideoDocument, p: Params): VideoDocument {
		p.done();
		return doc.guides ? withGuides(doc, []) : doc;
	}
}

const SIDES = ["top", "right", "bottom", "left"] as const;

/** The grid of `kind`, each value the param's, else the one the document's grid of that kind has, else none. */
function readGrid(doc: VideoDocument, p: Params): GuideGrid {
	const kind = p.oneOf("kind", ["cells", "square"]);
	const int = (
		from: Params,
		key: string,
		was: number,
		lo: number,
		hi: number,
	) => {
		const v = from.optInt(key) ?? was;
		if (v < lo || v > hi) badParam(key, `${key} must be from ${lo} to ${hi}`);
		return v;
	};
	const { width, height } = doc.canvas;
	const longest = Math.max(width, height);
	if (kind === "square") {
		const was = doc.grid?.kind === "square" ? doc.grid : undefined;
		const start = was ?? gridPreset("square", doc.canvas);
		const size = start.kind === "square" ? start.size : GRID_SQUARE_MIN;
		return { kind, size: int(p, "size", size, GRID_SQUARE_MIN, longest) };
	}
	const was = doc.grid?.kind === "cells" ? doc.grid : undefined;
	const columns = int(p, "columns", was?.columns ?? 1, 1, GRID_COUNT_MAX);
	const rows = int(p, "rows", was?.rows ?? 1, 1, GRID_COUNT_MAX);
	const gap = int(p, "gap", was?.gap ?? 0, 0, longest);
	const given = p.optNested("margin");
	const margin = Object.fromEntries(
		SIDES.map((side) => [
			side,
			given
				? int(given, side, was?.margin[side] ?? 0, 0, longest)
				: (was?.margin[side] ?? 0),
		]),
	) as unknown as GridMargin;
	given?.done();
	const grid: GuideGrid = { kind, columns, rows, gap, margin };
	if (!gridFits(grid, doc.canvas))
		badParam(
			"columns",
			`the margin and the gaps leave no room for ${columns} columns and ${rows} rows on ${width}x${height}`,
		);
	return grid;
}

export class SetGridCommand extends CommandHandler {
	readonly type = "grid.set";
	readonly description =
		"Set the preview grid: a preset, columns and rows inside a margin, square cells, or none (never drawn into the video)";
	readonly params = {
		preset: `${GRID_PRESETS.join(", ")} or none (no other param then)`,
		kind: '"cells" (columns, rows, gap, margin) or "square" (size)',
		columns: `cells: 1..${GRID_COUNT_MAX}`,
		rows: `cells: 1..${GRID_COUNT_MAX}`,
		gap: "cells: px between columns and between rows",
		margin:
			"cells: {top, right, bottom, left} px; a side left out keeps its value",
		size: "square: px of one cell, laid from the middle out",
	};

	run(doc: VideoDocument, p: Params): VideoDocument {
		const preset = p.optOneOf("preset", [...GRID_PRESETS, "none"] as const);
		const grid =
			preset === undefined
				? readGrid(doc, p)
				: preset === "none"
					? undefined
					: gridPreset(preset, doc.canvas);
		p.done();
		if (!grid) return doc.grid ? without(doc, "grid") : doc;
		return doc.grid && sameGrid(doc.grid, grid) ? doc : { ...doc, grid };
	}
}
