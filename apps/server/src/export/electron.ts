// The Electron binary the renderer runs in (F1 picked Chromium: WebCodecs + Canvas2D, RESULTS.md). The daemon does
// not depend on the `electron` package itself: it uses the one installed at the shared install folder
// (apps/desktop/electron, an install folder and not an app; locations.ts owns the lookup), or in fishcut.app the app's
// own Electron.
import { PROGRAM_ROOT } from "@fishcut/core/program-root";
import {
	ELECTRON_INSTALL_HINT,
	ELECTRON_PACKAGES,
	locateElectron,
} from "../../../desktop/electron/locations.ts";

export { ELECTRON_INSTALL_HINT, ELECTRON_PACKAGES };

/** Path of the Electron executable, or an error that says how to install it. `FISHCUT_ELECTRON` overrides. */
export function findElectron(env = process.env): string {
	const found = locateElectron(PROGRAM_ROOT, env);
	if (found.ok) return found.path;
	throw new Error(
		`export needs an Electron binary: ${found.reason}; install it: ${found.fix}`,
	);
}
