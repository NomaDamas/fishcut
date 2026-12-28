// The value a person set for a project with 완료로 옮기기 or 진행 중으로 되돌리기 (#2083), in the data folder
// (`<data>/project-done.json`, mode 0600). The daemon writes it, and `workspace adopt`, which runs without a daemon,
// rewrites the folder of a project it moved (#2703). The rule that reads it is apps/server/src/project-done.ts.
// Node only, not part of the browser bundle.
import {
	mkdirSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join } from "node:path";

export const PROJECT_DONE_FILE = "project-done.json";
export const PROJECT_DONE_SCHEMA = "fishcut.project-done";

/** What a person set: `done` (완료로 옮기기) or `active` (진행 중으로 되돌리기). No value is the absence of an entry. */
export type DoneOverride = "done" | "active";

/** A person's value for one project folder and when it was set (ISO). */
export interface DoneEntry {
	readonly path: string;
	readonly state: DoneOverride;
	readonly at: string;
}

/** The kind of an error: its text can hold a path. */
const kind = (error: unknown): string =>
	(error as NodeJS.ErrnoException).code ??
	(error instanceof Error ? error.name : typeof error);

export class ProjectDoneStore {
	readonly file: string;

	constructor(dataDir: string) {
		this.file = join(dataDir, PROJECT_DONE_FILE);
	}

	/** The kept values; empty when there is none or the file cannot be read (a log line says so). */
	read(): DoneEntry[] {
		let text: string;
		try {
			text = readFileSync(this.file, "utf8");
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT")
				console.error(`${PROJECT_DONE_FILE} cannot be read`, {
					error: kind(error),
				});
			return [];
		}
		try {
			const value = JSON.parse(text) as { projects?: unknown };
			if (!Array.isArray(value.projects)) throw new Error("no projects list");
			const out: DoneEntry[] = [];
			for (const e of value.projects as { [key: string]: unknown }[]) {
				if (
					typeof e?.path === "string" &&
					isAbsolute(e.path) &&
					(e.state === "done" || e.state === "active") &&
					typeof e.at === "string"
				)
					out.push({ path: e.path, state: e.state, at: e.at });
			}
			return out;
		} catch (error) {
			console.error(`${PROJECT_DONE_FILE} is not a list of values`, {
				error: kind(error),
			});
			return [];
		}
	}

	/** The value for one project folder. */
	get(path: string): DoneEntry | undefined {
		return this.read().find((e) => e.path === path);
	}

	/**
	 * Sets (`done`, `active`) or clears (`undefined`) the person's value for a project folder and writes the file. A write
	 * that fails throws: the person asked for it and must hear that it did not happen.
	 */
	set(path: string, state: DoneOverride | undefined, now = new Date()): void {
		const rest = this.read().filter((e) => e.path !== path);
		this.#write(
			state === undefined
				? rest
				: [...rest, { path, state, at: now.toISOString() }],
		);
	}

	/**
	 * The project folder moved (`workspace adopt`, #2703): the person's value goes with it, in place of one an earlier
	 * folder left at the new path. A value at the new path set later than the one that comes stays, and that one is
	 * dropped: the person set it there while a stopped run was unfinished (#2770). Without a value at `from` nothing is
	 * written.
	 */
	move(from: string, to: string): void {
		const entries = this.read();
		const coming = entries.find((e) => e.path === from);
		if (!coming) return;
		const newer = entries.some(
			(e) => e.path === to && Date.parse(e.at) > Date.parse(coming.at),
		);
		this.#write(
			newer
				? entries.filter((e) => e.path !== from)
				: entries
						.filter((e) => e.path !== to)
						.map((e) => (e.path === from ? { ...e, path: to } : e)),
		);
	}

	#write(projects: readonly DoneEntry[]): void {
		mkdirSync(dirname(this.file), { recursive: true });
		const tmp = `${this.file}.${crypto.randomUUID()}.tmp`;
		writeFileSync(
			tmp,
			`${JSON.stringify({ schema: PROJECT_DONE_SCHEMA, projects }, null, 2)}\n`,
			{ flag: "wx", mode: 0o600, flush: true },
		);
		try {
			renameSync(tmp, this.file);
		} finally {
			rmSync(tmp, { force: true });
		}
	}
}
