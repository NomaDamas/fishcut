// `guides` (안내선 and 미리보기 격자, glossary, #2595). They are document data: every change here is a guide.* or grid.set
// command sent through the daemon's apply, one history entry each. Reading prints `guidesReport`, the one shape the
// CLI and the built-in Pi share. Lengths are whole canvas px (in other commands `--at` is seconds).
import type { Command } from "@fishcut/core/commands";
import {
	GRID_PRESETS,
	type GuidesReport,
	guidesReport,
	type VideoDocument,
} from "@fishcut/core/document";
import { type DaemonClient, failure } from "./client.ts";
import type { Output } from "./review.ts";

export interface GuideOptions {
	readonly x?: string;
	readonly y?: string;
	readonly at?: string;
	readonly name?: string;
	readonly preset?: string;
	readonly columns?: string;
	readonly rows?: string;
	readonly gap?: string;
	readonly margin?: string;
	readonly size?: string;
	readonly actor?: string;
	readonly group?: string;
}

const usage = (message: string) =>
	failure("usage", message, { next: ["guides", "--help"] });

/** A whole number of px (or a count) from an option; the command itself checks the range. */
function whole(value: string, option: string): number {
	const n = Number(value);
	if (value.trim() === "" || !Number.isSafeInteger(n))
		throw usage(`${option} takes a whole number, not "${value}"`);
	return n;
}

/** `--margin 80` (all four sides) or `--margin 120,60,240,60` (top, right, bottom, left). */
function margin(value: string) {
	const parts = value.split(",").map((v) => whole(v, "--margin"));
	if (parts.length !== 1 && parts.length !== 4)
		throw usage(
			`--margin takes one number for all four sides or top,right,bottom,left, not "${value}"`,
		);
	const top = parts[0] as number;
	const [, right = top, bottom = top, left = top] = parts;
	return { top, right, bottom, left };
}

const gridLine = ({ grid }: GuidesReport): string => {
	if (!grid) return "grid: none";
	const list = (lines: NonNullable<GuidesReport["grid"]>["x"]) =>
		lines
			.map((l) => (typeof l === "number" ? String(l) : `${l[0]}-${l[1]}`))
			.join(" ") || "none";
	if (grid.kind === "square")
		return `grid: square cells of ${grid.size}px; x lines ${list(grid.x)}; y lines ${list(grid.y)}`;
	const m = grid.margin;
	return `grid: ${grid.columns} columns x ${grid.rows} rows, gap ${grid.gap}px, margin ${m.top},${m.right},${m.bottom},${m.left}; columns x ${list(grid.x)}; rows y ${list(grid.y)}`;
};

const guideText = (g: GuidesReport["guides"][number]) =>
	`${g.id} ${g.axis}=${g.at}px (position ${g.position})${g.name ? ` ${g.name}` : ""}`;

export function guidesText(report: GuidesReport): string {
	return [
		`canvas ${report.canvas.width}x${report.canvas.height}px`,
		...(report.guides.length
			? report.guides.map(guideText)
			: ["no guide lines"]),
		gridLine(report),
	].join("\n");
}

const GRID_OPTIONS = ["columns", "rows", "gap", "margin", "size"] as const;

/** The `grid.set` params the options ask for, or undefined when they only ask to read. */
function gridParams(o: GuideOptions): Command["params"] | undefined {
	const given = GRID_OPTIONS.filter((k) => o[k] !== undefined);
	if (o.preset !== undefined) {
		if (given.length > 0)
			throw usage(`--preset takes no other grid option (--${given[0]})`);
		if (![...GRID_PRESETS, "none"].includes(o.preset))
			throw usage(
				`--preset is ${GRID_PRESETS.join(", ")} or none, not "${o.preset}"`,
			);
		return { preset: o.preset };
	}
	if (given.length === 0) return;
	if (o.size !== undefined) {
		if (given.length > 1)
			throw usage(
				"give --size for square cells, or --columns/--rows/--gap/--margin, not both",
			);
		return { kind: "square", size: whole(o.size, "--size") };
	}
	return {
		kind: "cells",
		...(o.columns !== undefined
			? { columns: whole(o.columns, "--columns") }
			: {}),
		...(o.rows !== undefined ? { rows: whole(o.rows, "--rows") } : {}),
		...(o.gap !== undefined ? { gap: whole(o.gap, "--gap") } : {}),
		...(o.margin !== undefined ? { margin: margin(o.margin) } : {}),
	};
}

async function report(
	client: DaemonClient,
	base: string,
): Promise<GuidesReport> {
	const a = await client.requestOk("GET", base);
	return guidesReport(a.doc as VideoDocument);
}

/** `guides [list]`, `guides add`, `guides set <id>`, `guides delete <id>`, `guides clear`, `guides grid`. */
export async function runGuides(
	args: readonly string[],
	o: GuideOptions,
	client: DaemonClient,
	base: string,
): Promise<Output> {
	const [sub = "list", id, ...more] = args;
	const takesId = sub === "set" || sub === "delete";
	if (!["list", "add", "set", "delete", "clear", "grid"].includes(sub))
		throw usage(
			`guides takes list, add, set, delete, clear or grid, not ${sub}`,
		);
	if (takesId && !id)
		throw usage(`guides ${sub} needs a guide id (guides lists them)`);
	const extra = takesId ? more[0] : id;
	if (extra !== undefined)
		throw usage(`guides ${sub} does not take "${extra}"`);
	const read = async (only?: "grid"): Promise<Output> => {
		const r = await report(client, base);
		return {
			value: { ok: true, ...r },
			human: only ? gridLine(r) : guidesText(r),
		};
	};
	if (sub === "list") return read();
	let command: Command;
	let label: string;
	if (sub === "add") {
		if ((o.x === undefined) === (o.y === undefined))
			throw usage(
				"guides add needs one of --x <px> (an upright line, px from the left) or --y <px> (a level line, px from the top)",
			);
		const axis = o.x !== undefined ? "x" : "y";
		command = {
			type: "guide.add",
			params: {
				axis,
				at: whole((o.x ?? o.y) as string, `--${axis}`),
				...(o.name !== undefined ? { name: o.name } : {}),
			},
		};
		label = "안내선 놓기";
	} else if (sub === "set") {
		if (o.x !== undefined || o.y !== undefined)
			throw usage(
				"guides set moves a line with --at <px>; a line keeps its direction",
			);
		if (o.at === undefined && o.name === undefined)
			throw usage("guides set needs --at <px> or --name <text>");
		command = {
			type: "guide.set",
			params: {
				guide_id: id as string,
				...(o.at !== undefined ? { at: whole(o.at, "--at") } : {}),
				...(o.name !== undefined ? { name: o.name } : {}),
			},
		};
		label = "안내선 고치기";
	} else if (sub === "delete") {
		command = { type: "guide.delete", params: { guide_id: id as string } };
		label = "안내선 지우기";
	} else if (sub === "clear") {
		command = { type: "guide.clear", params: {} };
		label = "안내선 모두 지우기";
	} else {
		const params = gridParams(o);
		if (!params) return read("grid");
		command = { type: "grid.set", params };
		label = "격자 바꾸기";
	}
	const a = await client.requestOk("POST", `${base}/apply`, {
		commands: [command],
		actor: o.actor ?? "ai",
		label,
		...(o.group ? { group: o.group } : {}),
	});
	const r = await report(client, base);
	const added = (a.changed_ids as string[]).find((c) =>
		r.guides.some((g) => g.id === c),
	);
	const guide = r.guides.find((g) => g.id === (added ?? id));
	return {
		value: { ...a, ...r, ...(guide ? { guide } : {}) },
		human: `${
			sub === "grid"
				? gridLine(r)
				: guide
					? `${sub === "add" ? "added" : "changed"} ${guideText(guide)}`
					: sub === "clear"
						? "no guide lines"
						: `deleted guide ${id}`
		} (revision ${String(a.revision)})`,
	};
}
