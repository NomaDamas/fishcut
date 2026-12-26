// The program folder (docs/glossary.md): the folder that holds the current code and the files it reads next to its code
// (templates, library index, fonts, provider scripts, the built web app). Node only, not part of the browser bundle.
// In a checkout it is the checkout; in fishcut.app it is Contents/Resources/fishcut, which apps/desktop/stage.ts fills
// with the same layout (apps/desktop/README.md "앱으로 묶기"). Every path the daemon, the CLI and the providers derive
// from "the root" goes through PROGRAM_ROOT; paths to a module's own neighbours (python/ next to a provider) stay
// relative to that module.
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

/** This file sits at <program folder>/packages/core/program-root.ts. */
export const PROGRAM_ROOT = resolve(import.meta.dir, "../..");

/** Written only into a packed program folder (apps/desktop/stage.ts): what a checkout asks git and bun for. */
export const PROGRAM_BUILD_FILE = "build.json";

export interface ProgramBuild {
	/** git HEAD of the checkout the program folder was staged from. */
	readonly git_sha: string;
	/** Version of the bun binary staged at bin/bun. */
	readonly bun: string;
}

/** The packed program folder's build file, or undefined in a checkout (no file, or not readable). */
export function programBuild(
	root: string = PROGRAM_ROOT,
): ProgramBuild | undefined {
	try {
		const body = JSON.parse(
			readFileSync(join(root, PROGRAM_BUILD_FILE), "utf8"),
		) as Partial<ProgramBuild>;
		if (typeof body.git_sha !== "string" || typeof body.bun !== "string")
			return undefined;
		return { git_sha: body.git_sha, bun: body.bun };
	} catch {
		return undefined;
	}
}
