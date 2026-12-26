// What the 안내선 and 격자 controls send (core commands/guides.ts).
import {
	type GridMargin,
	type GridPreset,
	type GuideAxis,
	type GuideGrid,
	newId,
} from "@fishcut/core/document";
import type { CommandJson } from "@/shared/api";

export const newGuideId = () => newId("guide");

export const addGuide = (
	id: string,
	axis: GuideAxis,
	at: number,
): CommandJson => ({ type: "guide.add", params: { id, axis, at } });

export const setGuide = (
	id: string,
	next: { at?: number; name?: string },
): CommandJson => ({ type: "guide.set", params: { guide_id: id, ...next } });

export const deleteGuide = (id: string): CommandJson => ({
	type: "guide.delete",
	params: { guide_id: id },
});

export const clearGuides = (): CommandJson => ({
	type: "guide.clear",
	params: {},
});

export const presetGrid = (preset: GridPreset | "none"): CommandJson => ({
	type: "grid.set",
	params: { preset },
});

/** The whole grid, so what it was before does not matter. */
export const setGrid = (grid: GuideGrid): CommandJson => ({
	type: "grid.set",
	params:
		grid.kind === "square"
			? { kind: grid.kind, size: grid.size }
			: {
					kind: grid.kind,
					columns: grid.columns,
					rows: grid.rows,
					gap: grid.gap,
					margin: { ...grid.margin },
				},
});

/** 직접: four columns and six rows inside a margin that keeps clear of the edges, to start changing from. */
export function ownGrid(canvas: { width: number; height: number }): GuideGrid {
	const { width, height } = canvas;
	const short = Math.min(width, height);
	const side = (share: number) => Math.round((short * share) / 10) * 10;
	const margin: GridMargin = {
		top: side(0.15),
		right: side(0.06),
		bottom: side(0.15),
		left: side(0.06),
	};
	const upright = height >= width;
	return {
		kind: "cells",
		columns: upright ? 4 : 6,
		rows: upright ? 6 : 4,
		gap: side(0.02),
		margin,
	};
}
