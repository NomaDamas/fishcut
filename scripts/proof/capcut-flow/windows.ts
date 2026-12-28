// Window capture for the flow comparison (macOS). A program can own several windows (a small helper window, menus,
// tooltips, the main editor window); the capture takes the program's main window, which is the largest normal
// (layer 0) window of the pid with a visible size. Window ids and bounds come from CoreGraphics through osascript
// (JavaScript for Automation); the picture is `screencapture -l <window id>` at the screen's full pixel size.
//
//   bun scripts/proof/capcut-flow/windows.ts list [--pid <pid> | --owner <name>]
//   bun scripts/proof/capcut-flow/windows.ts capture (--pid <pid> | --owner <name>) --out <file.png>
//       [--min-width 600] [--min-height 400]
//
// `capture` only reads the screen: no clicks, keys or menus. It prints one JSON line (window id, bounds in points,
// PNG size in pixels) and exits 0; 1 when no window of the pid is large enough (the windows it saw are listed),
// 2 on a usage or tool error. Needs the Screen Recording permission of the program that runs it.
import { existsSync, mkdirSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";
import { pngSize } from "./png.ts";

export interface WindowInfo {
	id: number;
	pid: number;
	owner: string;
	name: string;
	layer: number;
	onscreen: boolean;
	alpha: number;
	bounds: { x: number; y: number; width: number; height: number };
}

/** Smallest window (points) that counts as a program's main window; smaller ones are helpers or popups. */
export const MIN_MAIN_WINDOW = { width: 600, height: 400 };

const LIST_SCRIPT = `
ObjC.import('CoreGraphics');
function run() {
  const opts = $.kCGWindowListOptionAll | $.kCGWindowListExcludeDesktopElements;
  const list = ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo(opts, $.kCGNullWindowID))) || [];
  return JSON.stringify(list.map(w => ({
    id: w.kCGWindowNumber, pid: w.kCGWindowOwnerPID, owner: w.kCGWindowOwnerName || '', name: w.kCGWindowName || '',
    layer: w.kCGWindowLayer, onscreen: !!w.kCGWindowIsOnscreen, alpha: w.kCGWindowAlpha,
    bounds: { x: w.kCGWindowBounds.X, y: w.kCGWindowBounds.Y, width: w.kCGWindowBounds.Width, height: w.kCGWindowBounds.Height }
  })));
}`;

/** Every window the window server knows (all spaces, desktop elements left out). */
export async function listWindows(): Promise<WindowInfo[]> {
	const proc = Bun.spawn(["osascript", "-l", "JavaScript", "-e", LIST_SCRIPT], {
		stdout: "pipe",
		stderr: "pipe",
		stdin: "ignore",
	});
	const [out, err, code] = await Promise.all([
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
		proc.exited,
	]);
	if (code !== 0)
		throw new Error(`osascript window list failed: ${err.trim()}`);
	return JSON.parse(out) as WindowInfo[];
}

export interface Pick {
	window: WindowInfo | null;
	/** The pid's windows, largest first, for the error message. */
	seen: WindowInfo[];
	reason: string;
}

const area = (w: WindowInfo) => w.bounds.width * w.bounds.height;

/**
 * The main window of `pid`: among its layer-0 windows with alpha > 0, the on-screen ones first, then the largest.
 * Null when that window is smaller than `min` (the program has only helper windows, or its main window is not open).
 */
export function pickMainWindow(
	windows: WindowInfo[],
	pid: number,
	min = MIN_MAIN_WINDOW,
): Pick {
	const seen = windows
		.filter((w) => w.pid === pid)
		.sort(
			(a, b) =>
				Number(b.onscreen) - Number(a.onscreen) ||
				Number(b.layer === 0) - Number(a.layer === 0) ||
				area(b) - area(a),
		);
	const normal = seen.filter((w) => w.layer === 0 && w.alpha > 0);
	const window = normal[0] ?? null;
	if (window === null)
		return {
			window: null,
			seen,
			reason: `pid ${pid} has no normal window (${seen.length} windows in all)`,
		};
	if (window.bounds.width < min.width || window.bounds.height < min.height)
		return {
			window: null,
			seen,
			reason: `pid ${pid}'s largest window ${window.id} is ${window.bounds.width}x${window.bounds.height} pt, smaller than ${min.width}x${min.height}`,
		};
	return {
		window,
		seen,
		reason: `window ${window.id} ${window.bounds.width}x${window.bounds.height} pt`,
	};
}

/** The pid that owns windows under `owner` (exact owner name); the one with the largest window wins. */
export function pidOfOwner(
	windows: WindowInfo[],
	owner: string,
): number | null {
	const mine = windows
		.filter((w) => w.owner === owner && w.layer === 0)
		.sort((a, b) => area(b) - area(a));
	return mine[0]?.pid ?? null;
}

export interface Capture {
	path: string;
	pid: number;
	owner: string;
	window_id: number;
	bounds: WindowInfo["bounds"];
	png: { width: number; height: number };
	bytes: number;
	at: string;
}

/** Writes the window's picture with `screencapture` (no shadow, no sound) and reads back its size. */
export async function captureWindow(
	window: WindowInfo,
	out: string,
): Promise<Capture> {
	const path = resolve(out);
	mkdirSync(dirname(path), { recursive: true });
	const proc = Bun.spawn(
		["screencapture", "-x", "-o", `-l${window.id}`, "-t", "png", path],
		{ stdout: "pipe", stderr: "pipe", stdin: "ignore" },
	);
	const [err, code] = await Promise.all([
		new Response(proc.stderr).text(),
		proc.exited,
	]);
	if (code !== 0 || !existsSync(path))
		throw new Error(
			`screencapture of window ${window.id} failed (exit ${code}): ${err.trim() || "no file written"}`,
		);
	const png = pngSize(path);
	if (png === null) throw new Error(`screencapture wrote ${path}, not a PNG`);
	return {
		path,
		pid: window.pid,
		owner: window.owner,
		window_id: window.id,
		bounds: window.bounds,
		png,
		bytes: statSync(path).size,
		at: new Date().toISOString(),
	};
}

/** Finds the pid's main window and captures it; throws with the windows it saw when none is large enough. */
export async function captureMainWindow(
	pid: number,
	out: string,
	min = MIN_MAIN_WINDOW,
): Promise<Capture> {
	const pick = pickMainWindow(await listWindows(), pid, min);
	if (pick.window === null) throw new NoMainWindow(pick);
	return captureWindow(pick.window, out);
}

export class NoMainWindow extends Error {
	constructor(readonly pick: Pick) {
		super(pick.reason);
	}
}

const describe = (w: WindowInfo) =>
	`${w.id} ${w.owner} "${w.name}" layer ${w.layer} ${w.onscreen ? "on" : "off"}screen ${w.bounds.width}x${w.bounds.height}`;

if (import.meta.main) {
	const usage = () => {
		console.error(
			"usage: windows.ts list [--pid N | --owner NAME] | capture (--pid N | --owner NAME) --out FILE.png [--min-width 600] [--min-height 400]",
		);
		process.exit(2);
	};
	const [cmd, ...rest] = Bun.argv.slice(2);
	const { values } = parseArgs({
		args: rest,
		options: {
			pid: { type: "string" },
			owner: { type: "string" },
			out: { type: "string" },
			"min-width": { type: "string" },
			"min-height": { type: "string" },
		},
	});
	try {
		const windows = await listWindows();
		let pid = values.pid ? Number(values.pid) : null;
		if (pid === null && values.owner) pid = pidOfOwner(windows, values.owner);
		if (cmd === "list") {
			const mine =
				pid === null ? windows : windows.filter((w) => w.pid === pid);
			for (const w of mine) console.log(describe(w));
			process.exit(0);
		}
		if (cmd !== "capture" || !values.out) usage();
		if (pid === null || !Number.isInteger(pid)) {
			console.error(
				values.owner
					? `no window owned by "${values.owner}"`
					: "capture needs --pid or --owner",
			);
			process.exit(values.owner ? 1 : 2);
		}
		const min = {
			width: Number(values["min-width"] ?? MIN_MAIN_WINDOW.width),
			height: Number(values["min-height"] ?? MIN_MAIN_WINDOW.height),
		};
		const pick = pickMainWindow(windows, pid, min);
		if (pick.window === null) {
			console.error(pick.reason);
			for (const w of pick.seen) console.error(`  ${describe(w)}`);
			process.exit(1);
		}
		console.log(
			JSON.stringify(await captureWindow(pick.window, values.out as string)),
		);
	} catch (e) {
		console.error(e instanceof Error ? e.message : String(e));
		process.exit(2);
	}
}
