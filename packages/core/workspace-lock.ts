// Both workspace adoption and the daemon hold this transaction for the whole operation.
// SQLite's OS lock is released even if the process exits before its cleanup runs.
import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

export class WorkspaceRunningError extends Error {
	constructor(root: string) {
		super(`workspace ${root} is locked by daemon or adoption`);
	}
}

export class WorkspaceLock {
	#db?: Database;
	constructor(readonly root: string) {}
	acquire(): void {
		if (this.#db) throw new WorkspaceRunningError(this.root);
		mkdirSync(this.root, { recursive: true, mode: 0o700 });
		const db = new Database(join(this.root, "workspace.lock"), {
			create: true,
		});
		try {
			db.exec("PRAGMA busy_timeout=0");
			db.exec("BEGIN IMMEDIATE");
			this.#db = db;
		} catch (error) {
			db.close();
			if ((error as { code?: string }).code === "SQLITE_BUSY")
				throw new WorkspaceRunningError(this.root);
			throw error;
		}
	}
	release(): void {
		this.#db?.close();
		this.#db = undefined;
	}
}
