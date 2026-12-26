// The projects the daemon has open, kept in the data folder (`<data>/open-projects.json`, mode 0600) so the next
// daemon opens them again (#1812): a restart (the CLI restarts an idle daemon of another build, #1014; a reboot; a plain
// `stop`) must not empty the home screen's 모든 영상. The projects folder is scanned at start anyway; this file is what
// brings back the projects a person opened by path from anywhere else, in their order and with the time each was last
// opened (마지막으로 연 시각).
//   - the file always names what the daemon has open: every open, and a repeated open (which is a newer opened_at), and
//     the explicit close (목록에서 빼기, `POST /api/projects/:id/close`) write it; a daemon that stops does not, so a
//     shutdown keeps the list for the next start;
//   - `app_opened_at` is apart from `opened_at`: only what a person opened in the app has it (#2656);
//   - a CapCut draft project (`Project.isDraft`) is not named: it is the daemon's working copy of a draft and the next
//     `./fishcut capcut` edit opens it again;
//   - a project under the projects folder is found by the start-up scan anyway, so its explicit close is also kept as
//     a `removed` path, which the scan leaves alone until the person opens that folder again;
//   - a project that cannot be opened at start (folder gone, drive not mounted, no document, locked by another
//     daemon) is skipped with a log line and so is not named by the next write: "기존 폴더 열기" brings it back.
import { readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { safeDiagnostic } from "./errors.ts";
import { atomicWriteFile } from "./storage.ts";

export const OPEN_PROJECTS_FILE = "open-projects.json";
export const OPEN_PROJECTS_SCHEMA = "fishcut.open-projects";

export interface OpenedProject {
	/** The project folder, canonical (`Project.dir`). */
	readonly path: string;
	/** `Project.openedAt` as an ISO time. */
	readonly opened_at: string;
	/** `Project.appOpenedAt` as an ISO time; absent when no person opened it in the app. */
	readonly app_opened_at?: string;
}

/** The kept list: what is open, and what the person removed that the projects folder scan would find again. */
export interface OpenList {
	/** The open projects, oldest open first. */
	readonly projects: readonly OpenedProject[];
	/** Project folders under the projects folder that were closed on purpose (목록에서 빼기). */
	readonly removed: readonly string[];
}

export class OpenProjectsStore {
	readonly file: string;

	constructor(dataDir: string) {
		this.file = join(dataDir, OPEN_PROJECTS_FILE);
	}

	/** The kept list; empty when there is none or it cannot be read (a log line says so). */
	read(): OpenList {
		const none: OpenList = { projects: [], removed: [] };
		let text: string;
		try {
			text = readFileSync(this.file, "utf8");
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT")
				console.error(`${OPEN_PROJECTS_FILE} cannot be read`, {
					error: safeDiagnostic(error),
				});
			return none;
		}
		try {
			const value = JSON.parse(text) as {
				projects?: unknown;
				removed?: unknown;
			};
			if (!Array.isArray(value.projects)) throw new Error("no projects list");
			const out: OpenedProject[] = [];
			for (const entry of value.projects as { [key: string]: unknown }[]) {
				if (typeof entry?.path !== "string" || !isAbsolute(entry.path))
					continue;
				out.push({
					path: entry.path,
					opened_at: typeof entry.opened_at === "string" ? entry.opened_at : "",
					...(typeof entry.app_opened_at === "string"
						? { app_opened_at: entry.app_opened_at }
						: {}),
				});
			}
			const removed = Array.isArray(value.removed)
				? (value.removed as unknown[]).filter(
						(p): p is string => typeof p === "string" && isAbsolute(p),
					)
				: [];
			return { projects: out, removed };
		} catch (error) {
			console.error(
				`${OPEN_PROJECTS_FILE} is not a list of open projects; the projects folder is scanned only`,
				{ error: safeDiagnostic(error) },
			);
			return none;
		}
	}

	/** Replace the list. A failure is logged and never fails the open or close that asked. */
	write(list: OpenList): void {
		try {
			atomicWriteFile(
				this.file,
				`${JSON.stringify({ schema: OPEN_PROJECTS_SCHEMA, projects: list.projects, removed: list.removed }, null, 2)}\n`,
				0o600,
			);
		} catch (error) {
			console.error(`${OPEN_PROJECTS_FILE} could not be written`, {
				error: safeDiagnostic(error),
			});
		}
	}
}
