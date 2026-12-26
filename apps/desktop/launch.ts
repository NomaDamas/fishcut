// Starts the desktop app with the Electron binary installed at apps/desktop/electron (electron/locations.ts: `locateElectron`).
//   bun apps/desktop/launch.ts
import { join, resolve } from "node:path";
import { locateElectron } from "./electron/locations.ts";

const electron = locateElectron(resolve(import.meta.dir, "../.."));
if (!electron.ok) {
	console.error(`MISS electron: ${electron.reason}\n     fix: ${electron.fix}`);
	process.exit(2);
}
const child = Bun.spawn([electron.path, join(import.meta.dir, "main.cjs")], {
	stdio: ["inherit", "inherit", "inherit"],
});
process.exit(await child.exited);
