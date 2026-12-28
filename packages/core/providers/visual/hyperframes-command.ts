// What `fishcut hf <args...>` (apps/cli/src/hf.ts, #2280) adds to the person's HyperFrames arguments, the same in
// fishcut.app and a checkout (bun only, no Python). The binary (hyperframesInstall), its environment (runtimeEnv) and
// the snapshot arguments come from hyperframes/runtime.json through hyperframes.ts, as the provider runs it.
//
// `hf check` on a 9:16 page warns about text below the common safe zone of the platforms. The numbers are
// packages/core/templates/safe-zones.json, read here by path as hyperframes/python/safe_area.py reads them: a provider
// file does not import the templates module (core-capability-no-editor in scripts/proof/lib/check-deps.ts).
import { readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import type { HyperFramesRuntime } from "./hyperframes.ts";

/** The default of `hyperframes check --samples` in the pinned version. */
export const HF_CHECK_SAMPLES = 9;

/** The platform safe zones of a 1080x1920 frame: the only place their numbers are written. */
export const SAFE_ZONES_FILE = resolve(
	import.meta.dir,
	"../../templates/safe-zones.json",
);

interface Margins {
	readonly top: number;
	readonly bottom: number;
	readonly left: number;
	readonly right: number;
}

/** The parts of safe-zones.json the caption band reads. */
export interface SafeZones {
	readonly canvas: {
		readonly width: number;
		readonly height: number;
		/** Relative: 720x1280 and 1080x1920 are exact, 1080x1918 still counts. */
		readonly aspectTolerance: number;
	};
	readonly community: {
		readonly platforms: {
			readonly [id: string]: { readonly margins: Margins };
		};
	};
}

export function readSafeZones(file: string = SAFE_ZONES_FILE): SafeZones {
	return JSON.parse(readFileSync(file, "utf8")) as SafeZones;
}

/** A frame of the canvas's 9:16 shape; any other shape gets no safe zone (a phone UI does not cover it). */
export function isPortrait(
	width: number,
	height: number,
	zones: SafeZones,
): boolean {
	if (width <= 0 || height <= 0) return false;
	const expected = zones.canvas.height / zones.canvas.width;
	return (
		Math.abs(height / width - expected) <=
		expected * zones.canvas.aspectTolerance
	);
}

/** The area inside every platform's safe zone on the canvas, [left, top, right, bottom] (safe_area.common_rect). */
export function commonRect(zones: SafeZones): [number, number, number, number] {
	const rects = Object.values(zones.community.platforms).map(
		({ margins: m }) => [
			m.left,
			m.top,
			zones.canvas.width - m.right,
			zones.canvas.height - m.bottom,
		],
	);
	const left = Math.max(...rects.map((r) => r[0] as number));
	const top = Math.max(...rects.map((r) => r[1] as number));
	return [
		left,
		top,
		Math.max(left, Math.min(...rects.map((r) => r[2] as number))),
		Math.max(top, Math.min(...rects.map((r) => r[3] as number))),
	];
}

/**
 * The HyperFrames `--caption-zone` value for the area below the common rectangle, as a warning.
 *
 * HyperFrames tests a band only at its `seek` fractions, by default the last frame alone, and adds any fraction that
 * is not already a sample. These are the midpoints `hyperframes check --samples <samples>` samples anyway, written at
 * full precision so that they land on the same times: the band costs no extra samples.
 */
export function captionZone(
	samples: number,
	zones: SafeZones = readSafeZones(),
): string {
	const seek = Array.from({ length: samples }, (_, i) =>
		String((i + 0.5) / samples),
	).join(",");
	const y0 = Number(
		(commonRect(zones)[3] / zones.canvas.height).toPrecision(6),
	);
	return `x0=0;y0=${y0};x1=1;y1=1;severity=warning;seek=${seek}`;
}

/** The value of `--name value` or `--name=value`: undefined when absent, "" when `--name` is the last argument. */
function option(args: readonly string[], name: string): string | undefined {
	for (const [i, arg] of args.entries()) {
		if (arg.startsWith(`${name}=`)) return arg.slice(name.length + 1);
		if (arg === name) return args[i + 1] ?? "";
	}
	return undefined;
}

export interface HfArguments {
	/** What HyperFrames gets. */
	readonly args: string[];
	/** A line for stderr (so that `--json` stays parseable) about the band, when one was added or left out. */
	readonly note?: string;
}

function isDir(path: string): boolean {
	return statSync(path, { throwIfNoEntry: false })?.isDirectory() ?? false;
}

/**
 * `hf check` warns about text below the common safe zone of a 9:16 page, unless the caller set a band.
 *
 * HyperFrames takes one band, so this covers the bottom edge only. The top and the sides are for a person to look at,
 * with the 여백 of the editor's preview. Warnings do not fail the check; `--strict` makes them fail. The band samples no extra frames: it uses
 * the check's own sample grid. A band can only name fractions of the video, so it cannot use the exact times of `--at`,
 * and `--at` then stays exactly what the caller asked for. The page is the first argument that is a folder, else `cwd`.
 */
export function checkBand(
	args: readonly string[],
	cwd: string,
	zones?: SafeZones,
): HfArguments {
	if (args[0] !== "check" || option(args, "--caption-zone") !== undefined)
		return { args: [...args] };
	if (option(args, "--at") !== undefined)
		return {
			args: [...args],
			note: "hf check: --at given, so the safe-zone band is not added. Pass --caption-zone to add a band.",
		};
	const folder =
		args
			.slice(1)
			.map((arg) => (arg.startsWith("-") ? undefined : resolve(cwd, arg)))
			.find((path) => path !== undefined && isDir(path)) ?? cwd;
	let page: string;
	try {
		page = readFileSync(resolve(folder, "index.html"), "utf8");
	} catch {
		return { args: [...args] };
	}
	const root = /<[^<>]*data-composition-id="main"[^<>]*>/.exec(page)?.[0];
	const width = root && /(?<![\w-])data-width="(\d+)"/.exec(root)?.[1];
	const height = root && /(?<![\w-])data-height="(\d+)"/.exec(root)?.[1];
	const safe = zones ?? readSafeZones();
	if (!(width && height && isPortrait(Number(width), Number(height), safe)))
		return { args: [...args] };
	// Read the way HyperFrames reads it: parseInt, and its default when that is not a positive number.
	const samples = Number(
		/^\s*(\d+)/.exec(option(args, "--samples") ?? "")?.[1] ?? 0,
	);
	return {
		args: [
			...args,
			`--caption-zone=${captionZone(samples > 0 ? samples : HF_CHECK_SAMPLES, safe)}`,
		],
		note: "hf check: warns about text below the common safe zone of packages/core/templates/safe-zones.json. Pass --caption-zone to choose another band.",
	};
}

/**
 * The arguments `fishcut hf` gives the pinned HyperFrames for the person's `args`: the caption band of `hf check`
 * (checkBand), and `snapshot` without a `--describe` of its own gets the runtime file's snapshot_args, because without
 * them snapshot sends frames to Gemini whenever GEMINI_API_KEY is set.
 */
export function hfArguments(
	args: readonly string[],
	runtime: HyperFramesRuntime,
	cwd: string,
	zones?: SafeZones,
): HfArguments {
	const band = checkBand(args, cwd, zones);
	return args[0] === "snapshot" && !args.includes("--describe")
		? { ...band, args: [...band.args, ...runtime.snapshot_args] }
		: band;
}
