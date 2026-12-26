// The one answer to "where Fishcut looks for the Electron binary, and what installs it". This folder is an install
// folder, not an app (apps/desktop/README.md): apps/server (export worker), apps/desktop/launch.ts and
// scripts/proof/e2e/tools.ts all import this file; never copy the list.
// The install dir has its own package.json and bun.lock and is not a workspace member, so Electron's types
// (electron.d.ts replaces Node's EventEmitter types) never reach the root node_modules.
import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";

/** The one env var that points at another Electron binary (export worker and e2e tools). */
export const ELECTRON_ENV = "FISHCUT_ELECTRON";

/** Install dir, relative to the repo root. */
export const ELECTRON_INSTALL_DIR = "apps/desktop/electron";

/** `electron` package dirs searched for a binary, relative to the repo root, first match wins. */
export const ELECTRON_PACKAGES = [
	`${ELECTRON_INSTALL_DIR}/node_modules/electron`,
];

/**
 * The one command that installs the pinned Electron (the version is pinned in package.json here; the 7-day supply-chain limit of ~/.bunfig.toml
 * applies). `install.js` downloads the binary: bun does not run Electron's postinstall.
 */
export const ELECTRON_INSTALL_HINT = `(cd ${ELECTRON_INSTALL_DIR} && bun install --frozen-lockfile && node node_modules/electron/install.js)`;

/**
 * fishcut.app (apps/desktop/README.md "앱으로 묶기"): the program folder is Contents/Resources/fishcut and the export
 * runs in the app's own Electron, Contents/MacOS/fishcut (apps/desktop/main.cjs runs the export page when it is
 * started with it). Relative to the program folder; the file name is the app's productName (apps/desktop/package.json).
 */
export const PACKED_APP_EXECUTABLE = "../../MacOS/fishcut";

export type ElectronLocation =
	| { ok: true; path: string; detail: string }
	| { ok: false; reason: string; fix: string };

/**
 * The one lookup of the Electron binary: `FISHCUT_ELECTRON` first, then fishcut.app's own Electron when `root` is a
 * packed program folder (PACKED_APP_EXECUTABLE), then each of ELECTRON_PACKAGES under `root`.
 * Node-only (fs, path); the export worker (throws on `ok: false`), apps/desktop/launch.ts and the e2e tools
 * (scripts/proof/e2e/tools.ts, status as is) all call this. `require("electron")` is not used: it starts a
 * download when the binary is missing, and a lookup must not do that.
 */
export function locateElectron(
	root: string,
	env: NodeJS.ProcessEnv = process.env,
): ElectronLocation {
	const override = env[ELECTRON_ENV];
	if (override) {
		return existsSync(override)
			? { ok: true, path: override, detail: ELECTRON_ENV }
			: {
					ok: false,
					reason: `${ELECTRON_ENV} points at ${override}, which does not exist`,
					fix: ELECTRON_INSTALL_HINT,
				};
	}
	if (basename(dirname(root)) === "Resources") {
		const app = join(root, PACKED_APP_EXECUTABLE);
		if (existsSync(app))
			return { ok: true, path: app, detail: "the Electron of fishcut.app" };
	}
	for (const rel of ELECTRON_PACKAGES) {
		const dir = join(root, rel);
		const pathFile = join(dir, "path.txt");
		if (!existsSync(pathFile)) continue;
		const bin = join(dir, "dist", readFileSync(pathFile, "utf8").trim());
		if (!existsSync(bin)) continue;
		const versionFile = join(dir, "dist/version");
		const version = existsSync(versionFile)
			? readFileSync(versionFile, "utf8").trim()
			: "unknown version";
		return { ok: true, path: bin, detail: `electron ${version} from ${rel}` };
	}
	return {
		ok: false,
		reason: `no Electron binary under ${ELECTRON_PACKAGES.join(", ")}`,
		fix: ELECTRON_INSTALL_HINT,
	};
}
