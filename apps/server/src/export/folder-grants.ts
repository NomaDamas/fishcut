// 저장 위치 grants (#1164): writing an export into a folder outside the project is a privileged placement. The Unix
// socket (the CLI, the desktop app's main process right after the person picked the folder in the native dialog)
// may name the folder; the 127.0.0.1 port may only present a one-time grant the socket handed out for one folder.
// A port request that names a folder without a grant is refused before the daemon looks at that path, so the port
// learns nothing about which paths exist (apps/server/README.md "내보내기", same idea as #1132's checked upload).
import { randomBytes } from "node:crypto";
import { accessSync, constants, realpathSync, statSync } from "node:fs";
import { apiError } from "../errors.ts";

/** How long a grant waits for its export (the person is still in the export dialog). */
export const FOLDER_GRANT_TTL_MS = 30 * 60_000;

const UNUSABLE =
	"params.folder is not a folder this export can write into (it must be an existing folder you can write)";

/** The folder's canonical path (realpath), or throws one answer for missing, not a folder and not writable alike. */
export function usableFolder(folder: string): string {
	try {
		const real = realpathSync(folder);
		if (!statSync(real).isDirectory()) throw new Error("not a folder");
		accessSync(real, constants.W_OK);
		return real;
	} catch {
		throw apiError(400, "folder_unusable", UNUSABLE);
	}
}

export class FolderGrants {
	readonly #grants = new Map<string, { folder: string; expires: number }>();

	constructor(private readonly now: () => number = Date.now) {}

	/** Socket only: canonicalize the picked folder and hand out a token that places one export there. */
	grant(folder: string): { token: string; folder: string } {
		const real = usableFolder(folder);
		this.#sweep();
		const token = randomBytes(32).toString("hex");
		this.#grants.set(token, {
			folder: real,
			expires: this.now() + FOLDER_GRANT_TTL_MS,
		});
		return { token, folder: real };
	}

	/** The granted folder, once: a token is gone after its first presentation, used or late. Null for anything else. */
	consume(token: unknown): string | null {
		if (typeof token !== "string") return null;
		const g = this.#grants.get(token);
		if (!g) return null;
		this.#grants.delete(token);
		return g.expires >= this.now() ? g.folder : null;
	}

	#sweep(): void {
		const t = this.now();
		for (const [k, g] of this.#grants)
			if (g.expires < t) this.#grants.delete(k);
	}
}
