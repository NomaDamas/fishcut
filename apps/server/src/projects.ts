// Open projects of this daemon, one Project (document + history) each. A project is opened by folder path; the
// same folder opened twice (CLI and a window) gets the same Project, so they share one history and one writer.
// Clients then address it by its document id.
import { existsSync, mkdirSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import type { CommandRunner } from "@fishcut/core/commands";
import { foldName } from "@fishcut/core/project";
import {
	isManagedProject,
	physicalPath,
	projectsRoot,
	WorkspaceOwnerError,
} from "@fishcut/core/protocol/project-folder";
import { apiError } from "./errors.ts";
import type { OpenList } from "./open-projects.ts";
import { newProjectFolder } from "./paths.ts";
import { type HolderLookup, Project } from "./project.ts";

export class ProjectRegistry {
	readonly #byPath = new Map<string, Project>();
	readonly #byId = new Map<string, Project>();
	/** Folders held only for the work of `lend` (#2778): the daemon has their lock, the person does not have them open. */
	readonly #lent = new Map<string, { project: Project; users: number }>();
	/** `restore` is replaying the saved list: the list is written once at its end, not after every project. */
	#restoring = false;
	/** Project folders under the projects folder closed on purpose: the start-up scan leaves them (#1812). */
	readonly #removed = new Set<string>();

	constructor(
		readonly runner: CommandRunner,
		/** How a draft project finds who has the draft open; default `draftHolders` (`lsof`). */
		readonly draftHolders?: HolderLookup,
		private readonly checkOwner?: (path: string) => void,
		private readonly managedRoot?: string,
		/** Told what is open after every open, repeated open and explicit close (the daemon keeps it, #1812). */
		private readonly onChange?: (list: OpenList) => void,
		/** Told after every committed state of any open project (rename, title, poster): the start window's list shows them. */
		private readonly onProjectCommitted?: () => void,
		/** The folders the data folder's records name (recorded-folders.ts): `newFolder` takes none of them (#2726). */
		private readonly recordedPaths?: () => readonly string[],
	) {}

	/** Resolve the destination and check workspace ownership before any directories or files are created. */
	writablePath(path: string): string {
		const dir = physicalPath(path);
		try {
			this.checkOwner?.(dir);
		} catch (error) {
			if (error instanceof WorkspaceOwnerError)
				throw apiError(409, "workspace_conflict", error.message);
			throw error;
		}
		return dir;
	}

	newFolder(
		name?: string,
		root = this.managedRoot ??
			projectsRoot(process.env, process.env.HOME || homedir()),
		now?: Date,
	): string {
		const under = this.writablePath(root);
		// compared as APFS takes names: another case or Unicode form is the same folder
		const recorded = new Set(this.recordedPaths?.().map(foldName));
		return newProjectFolder(name, process.env, now, under, (dir) =>
			recorded.has(foldName(dir)),
		);
	}

	/** The open projects, in the order they were first opened; `Project.openedAt` says which was opened last. */
	list(): Project[] {
		return [...this.#byId.values()];
	}

	/**
	 * What a daemon opens at start (#1812): the projects its predecessor had open, in their saved order and with the
	 * time each was last opened, then every project folder directly under `root` except the ones closed on purpose
	 * (`openAll`, no root: only the list). A project that cannot be opened goes to `onError` and the rest go on; the
	 * list is written once, at the end, so it names what is open now.
	 */
	restore(
		saved: OpenList,
		root: string | undefined,
		onError: (path: string, error: unknown) => void = () => {},
	): void {
		this.#restoring = true;
		try {
			// a removed folder that is gone needs no memory
			for (const path of saved.removed)
				if (existsSync(path)) this.#removed.add(path);
			for (const entry of saved.projects) {
				try {
					const { project } = this.open(entry.path);
					const at = new Date(entry.opened_at);
					if (!Number.isNaN(at.getTime())) project.markOpened(at);
					const byPerson = new Date(entry.app_opened_at ?? "");
					if (!Number.isNaN(byPerson.getTime()))
						project.markAppOpened(byPerson);
				} catch (error) {
					onError(entry.path, error);
				}
			}
			if (root !== undefined) this.openAll(root, onError, this.#removed);
		} finally {
			this.#restoring = false;
		}
		this.#changed();
	}

	/** Open every project directory in the workspace so the catalog survives daemon restarts, except `skip`. */
	openAll(
		root: string,
		onError: (path: string, error: unknown) => void = () => {},
		skip: ReadonlySet<string> = new Set(),
	): number {
		this.writablePath(root);
		mkdirSync(root, { recursive: true });
		let opened = 0;
		for (const entry of readdirSync(root, { withFileTypes: true }).sort(
			(a, b) => a.name.localeCompare(b.name),
		)) {
			if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
			const path = resolve(root, entry.name);
			if (!existsSync(resolve(path, "document.json"))) continue;
			try {
				// already open (from the saved list): opening it again would make it the newest
				const dir = physicalPath(path);
				if (this.#byPath.has(dir) || skip.has(dir)) continue;
				if (this.open(path).opened) opened++;
			} catch (error) {
				onError(path, error);
			}
		}
		return opened;
	}

	open(
		path: string,
		options: { create?: boolean; name?: string } = {},
	): {
		project: Project;
		opened: boolean;
	} {
		const dir = this.writablePath(path);
		// Create the folder first so its canonical path is the one it will keep.
		if (options.create) mkdirSync(dir, { recursive: true });
		const known = this.#byPath.get(dir);
		const lent = this.#lent.get(dir)?.project;
		if (options.create && (known || lent))
			throw apiError(409, "project_exists", `${dir} is already open`, {
				next: ["open", dir],
			});
		if (known) {
			// opening a project that is already open is still an open: it is the newest one now (#1733)
			known.markOpened();
			this.#removed.delete(dir);
			this.#changed();
			return { project: known, opened: false };
		}
		// a folder opened while it is lent is the same Project, and the person's from now on
		const project = lent ?? this.#load(dir, path, options);
		if (lent) {
			this.#lent.delete(dir);
			lent.markOpened();
		}
		project.onCommitted = this.onProjectCommitted;
		this.#byPath.set(dir, project);
		this.#byId.set(project.id, project);
		this.#removed.delete(dir);
		this.#changed();
		return { project, opened: true };
	}

	/**
	 * Runs `work` on the project of `path` without making it one the person has open (#2725). One that is open is used
	 * as it is. One that is not is held for the work: it is in no list, `get` does not find it and the kept list is not
	 * written (#2778), so whatever ends the daemon, a video taken off the list stays off it. Callers at the same time
	 * share it and the last one closes it, unless `open` took it in the meantime.
	 */
	async lend<T>(
		path: string,
		work: (project: Project) => Promise<T>,
	): Promise<T> {
		const dir = this.writablePath(path);
		const known = this.#byPath.get(dir);
		if (known) return work(known);
		// nothing is awaited between the look and the set: two callers cannot both load the folder
		let loan = this.#lent.get(dir);
		if (!loan) {
			loan = { project: this.#load(dir, path), users: 0 };
			this.#lent.set(dir, loan);
		}
		loan.users++;
		try {
			return await work(loan.project);
		} finally {
			loan.users--;
			if (loan.users === 0 && this.#lent.get(dir) === loan) {
				loan.project.savePending();
				this.#lent.delete(dir);
				loan.project.close();
			}
		}
	}

	/** The project of `dir`, holding its lock and not listed yet. A copy of a held project's document is refused. */
	#load(
		dir: string,
		requested: string,
		options: { create?: boolean; name?: string } = {},
	): Project {
		const project = Project.open(dir, this.runner, {
			...options,
			requestedPath: resolve(requested),
			managed:
				this.managedRoot !== undefined &&
				isManagedProject(dir, this.managedRoot),
			...(this.draftHolders ? { draftHolders: this.draftHolders } : {}),
		});
		const clash = [
			...this.#byId.values(),
			...[...this.#lent.values()].map((loan) => loan.project),
		].find((p) => p.id === project.id);
		if (clash) {
			project.close();
			throw apiError(
				409,
				"project_id_conflict",
				`${dir} has the same document id as the open project ${clash.dir} (a copied folder?)`,
			);
		}
		return project;
	}

	/** A person opened these in the app (#2656): one time for all of them, and the kept list keeps it. */
	openedInApp(...projects: readonly Project[]): void {
		const now = new Date();
		for (const project of projects) project.markAppOpened(now);
		this.#changed();
	}

	get(id: string): Project {
		const project = this.#byId.get(id);
		if (!project)
			throw apiError(404, "project_not_open", `project ${id} is not open`, {
				next: ["open", "<path>"],
			});
		return project;
	}

	/**
	 * An explicit close (목록에서 빼기): the project leaves the kept list too, and a project under the projects folder
	 * stays out of the next start's scan until the person opens that folder again.
	 */
	close(id: string): void {
		const project = this.get(id);
		project.savePending();
		this.#drop(project);
		if (
			this.managedRoot !== undefined &&
			isManagedProject(project.dir, this.managedRoot)
		)
			this.#removed.add(project.dir);
		this.#changed();
	}

	/**
	 * A daemon shutdown: every project is closed in memory and the kept list stays for the next start. The event is
	 * `stopping`, not `closed`: the next daemon has the project open again, so a page must keep trying to connect (#2509).
	 */
	closeAll(): void {
		for (const p of this.list()) this.#drop(p, "stopping");
		for (const { project } of this.#lent.values()) project.close();
		this.#lent.clear();
	}

	#drop(project: Project, event: "closed" | "stopping" = "closed"): void {
		project.emit(event, { id: project.id });
		project.close();
		this.#byId.delete(project.id);
		this.#byPath.delete(project.dir);
	}

	#changed(): void {
		if (this.#restoring) return;
		this.onChange?.({
			// a CapCut draft project is the daemon's working copy of a draft, opened again by the next `./fishcut capcut`
			// edit: it is not part of what a person opened and is not kept (`Project.isDraft`, the link.json)
			projects: this.list()
				.filter((p) => !p.isDraft)
				.map((p) => ({
					path: p.dir,
					opened_at: p.openedAt.toISOString(),
					...(p.appOpenedAt
						? { app_opened_at: p.appOpenedAt.toISOString() }
						: {}),
				})),
			removed: [...this.#removed],
		});
	}
}
