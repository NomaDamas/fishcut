// Fixed places in the program folder the daemon reads from (PROGRAM_ROOT, packages/core/program-root.ts).
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { PROGRAM_ROOT } from "@fishcut/core/program-root";
import {
	ClientPathError,
	resolveClientPath,
} from "@fishcut/core/protocol/client-path";
import {
	createProjectFolder,
	PROJECTS_DIR_ENV,
	projectsRoot,
} from "@fishcut/core/protocol/project-folder";
import { apiError } from "./errors.ts";

/** The built web app the port serves at `/`. `FISHCUT_WEB_DIR` overrides it (tests build elsewhere). */
export function webDir(env: NodeJS.ProcessEnv = process.env): string {
	return resolve(env.FISHCUT_WEB_DIR ?? join(PROGRAM_ROOT, "apps/web/dist"));
}

/**
 * A folder path as people read it (#1012, QA2 L4): the home folder (`$HOME`, as `clientPath` reads it) becomes
 * `~`, so the part that tells two projects apart is not lost behind a long common start. Other paths stay as
 * they are. The daemon keeps answering the absolute `path` too; this is only for showing.
 */
export function displayPath(
	path: string,
	env: NodeJS.ProcessEnv = process.env,
): string {
	const home = (env.HOME || homedir()).replace(/\/+$/, "");
	if (!home) return path;
	if (path === home) return "~";
	return path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;
}

/**
 * Every folder path a client sends (project path, imported source, `into`) goes through here (#1008): `~` and `~/x`
 * become the home folder (`$HOME`, so tests use a temporary one), `..` is resolved, and anything else that is not
 * absolute is rejected with `path_not_absolute` instead of landing under the daemon's own working folder.
 */
export function clientPath(
	input: string,
	env: NodeJS.ProcessEnv = process.env,
): string {
	try {
		return resolveClientPath(input, { home: env.HOME || homedir() });
	} catch (error) {
		if (error instanceof ClientPathError)
			throw apiError(400, "path_not_absolute", error.message);
		throw error;
	}
}

/**
 * A new, empty folder for a project made without a path (#1017): `<root>/<yymmdd>-<slug of name>` (`<yymmdd>-<hhmm>`
 * without a name, #1733) with `-2`, `-3`... when taken, root `$FISHCUT_PROJECTS_DIR` or `~/.fishcut/projects`
 * (packages/core/protocol/project-folder.ts). The daemon's own environment decides, so the home screen and `create`
 * without a folder land in one place. `now` is the moment the project is made: the caller names the document from
 * the same one, so folder and name always agree. A path `taken` names is passed over.
 */
export function newProjectFolder(
	name: string | undefined,
	env: NodeJS.ProcessEnv = process.env,
	now: Date = new Date(),
	rootOverride?: string,
	taken?: (dir: string) => boolean,
): string {
	let root: string;
	try {
		root = rootOverride ?? projectsRoot(env, env.HOME || homedir());
	} catch (error) {
		if (error instanceof ClientPathError)
			throw apiError(
				500,
				"projects_dir_invalid",
				`${PROJECTS_DIR_ENV} must be absolute or start with ~/: ${error.message}`,
			);
		throw error;
	}
	return createProjectFolder({
		root,
		now,
		...(name !== undefined ? { name } : {}),
		...(taken ? { taken } : {}),
	});
}
