// 안내선 and 미리보기 격자 (#2595): the commands, where the lines fall, and what they must not touch.
import { describe, expect, test } from "bun:test";
import {
	createDocument,
	gridBands,
	gridFits,
	gridLines,
	gridPreset,
	gridPresetOf,
	guidePosition,
	guideStops,
	guidesReport,
	parseDocument,
	serializeDocument,
	type VideoDocument,
} from "../document/index.ts";
import { createDefaultKinds } from "../kinds/index.ts";
import { draftSha256 } from "../project/stages.ts";
import { createDefaultCommands } from "./builtin.ts";
import { CommandRunner } from "./runner.ts";
import type { Command } from "./types.ts";

const kinds = createDefaultKinds();
const runner = new CommandRunner(kinds, createDefaultCommands());
const blank = createDocument({ name: "guides" });

function apply(doc: VideoDocument, ...commands: Command[]) {
	const r = runner.apply(doc, commands, { actor: "human" });
	if (!r.ok) throw new Error(JSON.stringify(r.errors));
	return r;
}
const refused = (doc: VideoDocument, command: Command) => {
	const r = runner.apply(doc, [command], { actor: "human" });
	expect(r.ok).toBe(false);
	return r.errors.map((e) => `${e.path} ${e.code}`);
};
const add = (axis: "x" | "y", at: number, more = {}): Command => ({
	type: "guide.add",
	params: { axis, at, ...more },
});

describe("guides", () => {
	test("a line is added, moved, named, unnamed and deleted, and an empty list is no field", () => {
		const one = apply(blank, add("y", 288, { id: "g1", name: " 제목 위 " }));
		expect(one.doc.guides).toEqual([
			{ id: "g1", axis: "y", at: 288, name: "제목 위" },
		]);
		expect(one.changes).toEqual({ g1: "add" });
		const moved = apply(one.doc, {
			type: "guide.set",
			params: { guide_id: "g1", at: 300, name: "" },
		});
		expect(moved.doc.guides).toEqual([{ id: "g1", axis: "y", at: 300 }]);
		expect(moved.changes).toEqual({ g1: "update" });
		const gone = apply(moved.doc, {
			type: "guide.delete",
			params: { guide_id: "g1" },
		});
		expect("guides" in gone.doc).toBe(false);
		expect(gone.changes).toEqual({ g1: "remove" });
	});

	test("clear takes the lines and leaves the grid", () => {
		const { doc } = apply(
			blank,
			add("x", 10),
			add("y", 20),
			{ type: "grid.set", params: { preset: "thirds" } },
			{ type: "guide.clear", params: {} },
		);
		expect("guides" in doc).toBe(false);
		expect(doc.grid).toEqual(gridPreset("thirds", doc.canvas));
	});

	test("a place off the canvas, a long name, a used id and an unknown line are refused", () => {
		const { doc } = apply(blank, add("x", 1080, { id: "g1" }));
		expect(refused(doc, add("x", 1081))).toEqual(["params.at bad_params"]);
		expect(refused(doc, add("y", -1))).toEqual(["params.at bad_params"]);
		expect(refused(doc, add("y", 1.5))).toEqual(["params.at bad_params"]);
		expect(refused(doc, add("y", 1, { name: "가".repeat(41) }))).toEqual([
			"params.name bad_params",
		]);
		expect(refused(doc, add("y", 1, { id: "g1" }))).toEqual([
			"params.id conflict",
		]);
		expect(
			refused(doc, { type: "guide.delete", params: { guide_id: "no" } }),
		).toEqual(["params.guide_id not_found"]);
	});

	test("at most 100 lines", () => {
		const { doc } = apply(
			blank,
			...Array.from({ length: 100 }, (_, i) => add("x", i)),
		);
		expect(refused(doc, add("x", 200))).toEqual(["params.axis conflict"]);
	});
});

describe("grid", () => {
	test("presets, own cells that keep what is not given, square cells, and none", () => {
		const own = apply(
			blank,
			{ type: "grid.set", params: { preset: "center" } },
			{
				type: "grid.set",
				params: {
					kind: "cells",
					columns: 4,
					rows: 6,
					gap: 24,
					margin: { top: 160, left: 60, right: 60 },
				},
			},
			{ type: "grid.set", params: { kind: "cells", margin: { bottom: 240 } } },
		);
		expect(own.doc.grid).toEqual({
			kind: "cells",
			columns: 4,
			rows: 6,
			gap: 24,
			margin: { top: 160, right: 60, bottom: 240, left: 60 },
		});
		expect(own.changes).toEqual({ [blank.id]: "update" });
		const square = apply(own.doc, {
			type: "grid.set",
			params: { kind: "square" },
		});
		expect(square.doc.grid).toEqual({ kind: "square", size: 90 });
		const none = apply(square.doc, {
			type: "grid.set",
			params: { preset: "none" },
		});
		expect("grid" in none.doc).toBe(false);
	});

	test("columns with no room, too many of them, and a mixed request are refused", () => {
		const set = (params: Command["params"]): Command => ({
			type: "grid.set",
			params,
		});
		expect(
			refused(blank, set({ kind: "cells", columns: 24, gap: 60 })),
		).toEqual(["params.columns bad_params"]);
		expect(refused(blank, set({ kind: "cells", rows: 25 }))).toEqual([
			"params.rows bad_params",
		]);
		expect(refused(blank, set({ preset: "thirds", columns: 4 }))).toEqual([
			"params.columns bad_params",
		]);
		expect(refused(blank, set({ kind: "square", rows: 3 }))).toEqual([
			"params.rows bad_params",
		]);
	});

	test("where the lines fall", () => {
		const canvas = { width: 1080, height: 1920 };
		expect(gridLines(gridPreset("thirds", canvas), "x", canvas)).toEqual([
			360, 720,
		]);
		expect(gridLines(gridPreset("center", canvas), "y", canvas)).toEqual([960]);
		const square = gridLines(gridPreset("square", canvas), "y", canvas);
		expect(square).toHaveLength(21);
		expect(square[10]).toBe(960);
		const own = {
			kind: "cells",
			columns: 4,
			rows: 1,
			gap: 24,
			margin: { top: 0, right: 60, bottom: 0, left: 60 },
		} as const;
		expect(gridBands(own, "x", canvas)).toEqual([
			[60, 282],
			[306, 528],
			[552, 774],
			[798, 1020],
		]);
		expect(gridPresetOf(gridPreset("center", canvas), canvas)).toBe("center");
		expect(gridPresetOf(own, canvas)).toBeUndefined();
	});
});

describe("what guides leave alone and what they follow", () => {
	const { doc } = apply(
		blank,
		add("x", 540, { id: "g1" }),
		add("y", 480, { id: "g2", name: "제목 위" }),
		{
			type: "grid.set",
			params: {
				kind: "cells",
				columns: 2,
				rows: 24,
				gap: 60,
				margin: { left: 108 },
			},
		},
	);

	test("a draft approval holds while lines change", () => {
		expect(draftSha256(doc)).toBe(draftSha256(blank));
		expect(draftSha256({ ...doc, name: "other" })).not.toBe(draftSha256(doc));
	});

	test("the document saves and opens with them, and a wrong value is refused", () => {
		const read = parseDocument(serializeDocument(doc), { kinds });
		expect(read.ok && read.doc).toEqual(doc);
		const bad = parseDocument(
			JSON.stringify({
				...doc,
				guides: [{ id: "g1", axis: "z", at: 0.5, name: "" }],
				grid: { kind: "cells", columns: 0, rows: 1, gap: 0, margin: {} },
			}),
			{ kinds },
		);
		expect(!bad.ok && bad.errors.map((e) => e.path).sort()).toEqual([
			"grid.columns",
			"grid.margin.bottom",
			"grid.margin.left",
			"grid.margin.right",
			"grid.margin.top",
			"guides[0].at",
			"guides[0].axis",
			"guides[0].name",
		]);
	});

	test("another canvas size keeps every line at its share of the picture", () => {
		const wide = apply(doc, {
			type: "canvas.set",
			params: { width: 1920, height: 1080 },
		}).doc;
		expect(wide.guides?.map((g) => g.at)).toEqual([960, 270]);
		expect(wide.grid).toMatchObject({ margin: { left: 192 }, gap: 0 });
		expect(wide.grid && gridFits(wide.grid, wide.canvas)).toBe(true);
	});

	test("the report gives px and the place segment.set_transform takes", () => {
		const report = guidesReport(doc);
		expect(report.guides).toEqual([
			{ id: "g1", axis: "x", at: 540, position: 0 },
			{ id: "g2", axis: "y", at: 480, name: "제목 위", position: -0.5 },
		]);
		expect(report.grid?.x).toEqual([
			[108, 564],
			[624, 1080],
		]);
		expect(guidesReport(blank)).toEqual({
			canvas: { width: 1080, height: 1920 },
			guides: [],
			grid: null,
		});
		expect(guidePosition("y", 1920, blank.canvas)).toBe(1);
	});

	test("the lines to stand on: placed ones first, then the middle, then the grid", () => {
		const stops = guideStops(doc, "x");
		expect(stops.slice(0, 2)).toEqual([
			{ at: 540, kind: "guide", guide: "g1" },
			{ at: 540, kind: "center" },
		]);
		expect(stops.slice(2).map((s) => s.at)).toEqual([108, 564, 624]);
	});
});
