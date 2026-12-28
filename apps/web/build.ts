// Builds the web app into dist/ (or --out <dir>): bun's HTML bundler, content-hashed bundle files (Bun's `naming.asset`), linked source maps.
// index.html also gets the early theme script, built apart (below, #1682). The daemon serves the result at `/` (apps/server, FISHCUT_WEB_DIR overrides the folder).
// The bundle carries this checkout's build identity (git sha, daemon source stamp, build time) so the page can
// tell that the daemon serving it runs older code (#1014, the app's build banner). The same identity is written last
// as `web-build.json` (WEB_BUILD_FILE) so a checkout's daemon can read it without running the page: it starts this
// script itself, with its own identity in FISHCUT_BUILD_SHA and FISHCUT_BUILD_STAMP, when the bundle is not its own (#2152).
//   bun apps/web/build.ts [--out <dir>]
import { createHash } from "node:crypto";
import {
	cpSync,
	existsSync,
	mkdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { basename, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import windowChrome from "../../packages/core/window-chrome.json" with {
	type: "json",
};
import { buildIdentity, WEB_BUILD_FILE } from "../server/src/build.ts";

export const WEB_DIR = import.meta.dir;
export const DEFAULT_OUT = join(WEB_DIR, "dist");
/** The script styles' example posters (scripts/proof/lib/style-posters.ts), served at `/posters/<style>.jpg` (#774). */
const POSTERS = join(WEB_DIR, "../../packages/core/templates/posters");

/**
 * The page's early script (src/app/theme-early.ts, #1682): the saved theme on <html> before the first paint. Bun's
 * HTML bundler folds every <script> of index.html into the one deferred module, so this one is built apart as a
 * classic script (iife, content-hashed like the bundle) and its tag goes into the built index.html below. It is a
 * same-origin file, which the daemon's `script-src 'self'` allows; an inline script would not be.
 */
const EARLY_SCRIPT = join(WEB_DIR, "src/app/theme-early.ts");

async function buildEarlyScript(out: string): Promise<string> {
	const result = await Bun.build({
		entrypoints: [EARLY_SCRIPT],
		outdir: out,
		minify: true,
		sourcemap: "linked",
		target: "browser",
		format: "iife",
		naming: "[name]-[hash].[ext]",
	});
	const entry = result.outputs.find((o) => o.kind === "entry-point");
	if (!result.success || !entry) {
		const lines = result.logs.map((l) => String(l));
		throw new Error(`early script build failed:\n${lines.join("\n")}`);
	}
	return basename(entry.path);
}

/** The early script's tag right after <title>: before the stylesheet and the module, so it waits for neither. */
function addEarlyScript(out: string, file: string): void {
	const index = join(out, "index.html");
	const html = readFileSync(index, "utf8");
	const anchor = "</title>";
	if (html.split(anchor).length !== 2)
		throw new Error(
			`${index} needs exactly one ${anchor} for the early script`,
		);
	writeFileSync(
		index,
		html.replace(anchor, `${anchor}<script src="/${file}"></script>`),
	);
}

/**
 * The window head's size and where its content starts after the macOS window buttons (#2166): the CSS variables
 * --win-head-h and --win-lead, written from packages/core/window-chrome.json, the file apps/desktop/main.cjs reads for the
 * buttons' own place. One file, so the page and the buttons cannot drift. The stylesheet is a same-origin file, linked
 * right after <title>, and content-hashed like the early script.
 */
export function windowChromeCss(): string {
	// --win-zoom is the page's zoom factor, set by the desktop preload: the window buttons do not zoom with the page, so
	// the head keeps their numbers in window points whatever the zoom (a tab without it reads 1)
	const pt = (n: number) => `calc(${n}px / var(--win-zoom, 1))`;
	return `:root{--win-head-h:${pt(windowChrome.head_height)};--win-lead:${pt(windowChrome.lead)}}\n`;
}

function addWindowChrome(out: string): void {
	const css = windowChromeCss();
	const file = `window-chrome-${createHash("sha256").update(css).digest("hex").slice(0, 8)}.css`;
	writeFileSync(join(out, file), css);
	const index = join(out, "index.html");
	const html = readFileSync(index, "utf8");
	const anchor = "</title>";
	if (html.split(anchor).length !== 2)
		throw new Error(
			`${index} needs exactly one ${anchor} for the window chrome`,
		);
	writeFileSync(
		index,
		html.replace(anchor, `${anchor}<link rel="stylesheet" href="/${file}">`),
	);
}

function buildWorkspaceWebApps(out: string) {
	const assets = join(WEB_DIR, "pwa");
	for (const base of ["/", "/mobile/"]) {
		const dir = join(out, base);
		mkdirSync(dir, { recursive: true });
		for (const name of [
			"fishcut-worker.js",
			"fishcut-180.png",
			"fishcut-192.png",
			"fishcut-512.png",
		])
			cpSync(join(assets, name), join(dir, name));
		const manifest = {
			id: base,
			scope: base,
			start_url: base,
			name: "Fishcut",
			short_name: "Fishcut",
			lang: "ko",
			display: "standalone",
			background_color: "#ffffff",
			theme_color: "#171717",
			icons: [192, 512].map((size) => ({
				src: `${base}fishcut-${size}.png`,
				sizes: `${size}x${size}`,
				type: "image/png",
				purpose: "any",
			})),
		};
		writeFileSync(join(dir, "workspace.webmanifest"), JSON.stringify(manifest));
	}
}

export async function buildWeb(outdir = DEFAULT_OUT): Promise<string> {
	const out = resolve(outdir);
	rmSync(out, { recursive: true, force: true });
	// one identity for the bundle and for the file next to it
	const build = { ...buildIdentity(), built_at: new Date().toISOString() };
	const result = await Bun.build({
		entrypoints: [join(WEB_DIR, "src/app/index.html")],
		publicPath: "/",
		// The browser receives a minified copy of both bundled QR libraries.
		banner: `/*!\n${readFileSync(join(WEB_DIR, "licenses/phone-qr.txt"), "utf8")}*/`,
		outdir: out,
		minify: true,
		sourcemap: "linked",
		target: "browser",
		naming: {
			entry: "[name].[ext]",
			chunk: "[name]-[hash].[ext]",
			asset: "[name]-[hash].[ext]",
		},
		define: {
			"process.env.NODE_ENV": JSON.stringify("production"),
			"process.env.FISHCUT_WEB_BUILD": JSON.stringify(JSON.stringify(build)),
		},
	});
	if (!result.success) {
		const lines = result.logs.map((l) => String(l));
		throw new Error(`web build failed:\n${lines.join("\n")}`);
	}
	addEarlyScript(out, await buildEarlyScript(out));
	addWindowChrome(out);
	buildWorkspaceWebApps(out);
	if (existsSync(POSTERS))
		cpSync(POSTERS, join(out, "posters"), { recursive: true });
	// last: a folder that has this file is a finished build
	writeFileSync(join(out, WEB_BUILD_FILE), JSON.stringify(build));
	return out;
}

if (import.meta.main) {
	const { values } = parseArgs({
		args: Bun.argv.slice(2),
		options: { out: { type: "string" } },
	});
	const out = await buildWeb(values.out);
	console.log(`built ${out}`);
}
