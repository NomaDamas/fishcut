// Writes the files of a made template skill (`buildReferenceTemplate`) into a folder of their own, for the CLI
// (`reference template-skill`) and the daemon (「템플릿 만들기」, #2542) alike. Not for the browser: it uses `node:fs`.
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export class FolderExistsError extends Error {
	constructor(folder: string) {
		super(
			`${folder} is already there; a skill is written only to a new folder`,
		);
		this.name = "FolderExistsError";
	}
}

/** Write the files into `folder`, which must not exist; a failed write removes the folder this call made. */
export function writeNewFolder(
	folder: string,
	files: Readonly<Record<string, string>>,
): void {
	mkdirSync(dirname(folder), { recursive: true });
	try {
		mkdirSync(folder);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
		throw new FolderExistsError(folder);
	}
	try {
		for (const [path, body] of Object.entries(files)) {
			const file = join(folder, path);
			mkdirSync(dirname(file), { recursive: true });
			writeFileSync(file, body, { flag: "wx" });
		}
	} catch (error) {
		rmSync(folder, { recursive: true, force: true });
		throw error;
	}
}
