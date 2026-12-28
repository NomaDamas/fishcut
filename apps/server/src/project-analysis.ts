// 분석 프로젝트 (glossary, #2541): one link's analysis lives in a project of its own. The marker is the daemon's, in the
// data folder (`<data>/project-analysis.json`, mode 0600) like the 완료 / 진행 중 value, not in the document: a document
// field would be undone with an edit, and a document from a stranger's bundle could say anything about itself.
// An entry is found by the document id, so it holds for a renamed or moved folder and never passes to another project
// made later at the same path; `path` is only where a closed one is opened again. The marker also decides what the
// project's chat may do (`projectSession`, agent-routes.ts), so a write never drops an entry.
import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { referenceAssets, type VideoDocument } from "@fishcut/core/document";
import { referenceIdOfVideo, videoPage } from "@fishcut/core/project";
import type { ProjectAnalysis } from "@fishcut/core/protocol";
import { validName } from "@fishcut/core/skill-file";
import type { StyleSourceVideo } from "@fishcut/core/templates";
import { safeDiagnostic } from "./errors.ts";
import { DOCUMENT_FILE } from "./project.ts";
import { atomicWriteFile } from "./storage.ts";

export const PROJECT_ANALYSIS_FILE = "project-analysis.json";
export const PROJECT_ANALYSIS_SCHEMA = "fishcut.project-analysis";

export interface AnalysisEntry {
	/** The project's document id. */
	readonly id: string;
	/** The folder it was last seen in. */
	readonly path: string;
	readonly url: string;
	readonly video_id: string;
	readonly skill: string | null;
	/**
	 * A second copy of a video's analysis project, brought by a 프로젝트 묶음: restricted and hidden like any analysis
	 * project, but a link never opens it and an install never writes to it.
	 */
	readonly copy?: true;
}

/** The part of the marker a 프로젝트 묶음 carries. */
export interface AnalysisMarker {
	readonly url: string;
	readonly video_id: string;
	readonly skill: string | null;
}

/** A marker read from outside (a file, a bundle's manifest): the link is normalized again, the id comes from it. */
export function readAnalysisMarker(value: unknown): AnalysisMarker | undefined {
	if (typeof value !== "object" || value === null) return undefined;
	const { url, skill } = value as { url?: unknown; skill?: unknown };
	const page = videoPage(url);
	if (!page) return undefined;
	return {
		...page,
		skill: typeof skill === "string" && validName(skill) ? skill : null,
	};
}

/** The document id of the project folder at `path`, or undefined when there is no readable document there. */
function documentIdAt(path: string): string | undefined {
	const file = join(path, DOCUMENT_FILE);
	if (!existsSync(file)) return undefined;
	try {
		const { id } = JSON.parse(readFileSync(file, "utf8")) as { id?: unknown };
		return typeof id === "string" ? id : undefined;
	} catch {
		return undefined;
	}
}

type Stored = { [key: string]: unknown } | null;

/**
 * Whether the chat of project `projectId` gets none of Pi's built-in tools, user skills or context files, on this
 * computer too and whatever permission mode is chosen (#2541): an 분석 프로젝트 holds a stranger's video (words on
 * screen, speech, titles, pictures), and a built-in tool could run what a line of it asks for. The daemon's marker
 * decides, never anything a client sends.
 */
export const noBuiltinTools = (
	analysis: Pick<ProjectAnalysisStore, "mayBeAnalysis">,
	projectId: string,
): boolean => analysis.mayBeAnalysis(projectId);

export class ProjectAnalysisStore {
	readonly file: string;
	/** Whether the file being unreadable is already in the log: every project list and prompt reads it again. */
	#reported = false;

	constructor(
		dataDir: string,
		/** Told after a marker is written: the start window's list shows it. */
		private readonly onChange?: () => void,
	) {
		this.file = join(dataDir, PROJECT_ANALYSIS_FILE);
	}

	/** The entries as the file holds them: none without a file, undefined when the file is there and cannot be read. */
	#stored(): Stored[] | undefined {
		try {
			const value = JSON.parse(readFileSync(this.file, "utf8")) as {
				projects?: unknown;
			};
			if (!Array.isArray(value.projects)) throw new Error("no projects list");
			this.#reported = false;
			return value.projects;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") {
				this.#reported = false;
				return [];
			}
			// once until it reads again, so the person can find out why chats are restricted
			if (!this.#reported)
				console.error(
					`${PROJECT_ANALYSIS_FILE} in the data folder cannot be read: every project chat is restricted and no analysis project is made until it reads`,
					{ error: safeDiagnostic(error) },
				);
			this.#reported = true;
			return undefined;
		}
	}

	/** The kept markers, oldest first; empty when there is none or the file cannot be read (a log line says so). */
	read(): AnalysisEntry[] {
		return (this.#stored() ?? []).flatMap((e) => {
			const marker = readAnalysisMarker(e);
			return marker &&
				typeof e?.id === "string" &&
				typeof e.path === "string" &&
				isAbsolute(e.path)
				? [
						{
							id: e.id,
							path: e.path,
							...marker,
							...(e.copy === true ? { copy: true as const } : {}),
						},
					]
				: [];
		});
	}

	/**
	 * Whether the conversation of project `id` must be held as an 분석 프로젝트's: the file lists the id (whether or
	 * not the rest of the entry still reads), or the file cannot be read, so no project can be said not to be listed.
	 */
	mayBeAnalysis(id: string): boolean {
		const stored = this.#stored();
		return stored === undefined || stored.some((e) => e?.id === id);
	}

	/**
	 * Writes the file again with `change` made to the entries as it holds them. An entry this version cannot read
	 * stays, and so does a field it does not know: a dropped entry would also lift that project's restriction. A file
	 * that cannot be read is not written over.
	 */
	#rewrite(change: (stored: Stored[]) => void): void {
		const stored = this.#stored();
		if (stored === undefined)
			throw new Error(`${PROJECT_ANALYSIS_FILE} cannot be read`);
		change(stored);
		atomicWriteFile(
			this.file,
			`${JSON.stringify({ schema: PROJECT_ANALYSIS_SCHEMA, projects: stored }, null, 2)}\n`,
			0o600,
		);
		this.onChange?.();
	}

	/** Keeps one project's marker, in place when it has one. A write that fails throws. */
	set(entry: AnalysisEntry): void {
		this.#rewrite((stored) => {
			const at = stored.findIndex((e) => e?.id === entry.id);
			if (at < 0) stored.push({ ...entry });
			else stored[at] = { ...stored[at], ...entry };
		});
	}

	/**
	 * The project `id` is open at `path`: a marked folder that was moved is found there again once it is closed. A
	 * write that fails only logs, since closing the project must not depend on it.
	 */
	seenAt(id: string, path: string): void {
		const entry = this.read().find((e) => e.id === id);
		if (!entry || entry.path === path) return;
		try {
			this.set({ ...entry, path });
		} catch (error) {
			console.error("the analysis project's folder could not be saved", {
				error: safeDiagnostic(error),
			});
		}
	}

	of(id: string): AnalysisEntry | undefined {
		return this.read().find((e) => e.id === id);
	}

	/**
	 * The oldest analysis project of a video that is still there: open (`openIds`), or closed with its document at the
	 * kept path. An entry whose folder is gone stays, since the folder may come back.
	 */
	find(
		videoId: string,
		openIds: ReadonlySet<string>,
	): AnalysisEntry | undefined {
		return this.read().find(
			(e) =>
				!e.copy &&
				e.video_id === videoId &&
				(openIds.has(e.id) || documentIdAt(e.path) === e.id),
		);
	}

	/**
	 * A template skill made from these videos was installed. An analysis project records the skill's name when the
	 * video is its own: by the video id when the skill has a link, and when it has none (a video added from a file) by
	 * holding that very file as a reference (sha256; another download of the same video has other bytes). The link is
	 * what the skill says about itself. A second copy records nothing. `documentOf` gives an open project's document; a
	 * closed one is read from its folder.
	 */
	recordSkill(
		videos: readonly StyleSourceVideo[],
		skill: string,
		documentOf: (id: string) => VideoDocument | undefined,
	): void {
		if (videos.length === 0) return;
		const linked = new Set<string>();
		const unlinked = new Set<string>();
		for (const video of videos) {
			const page = videoPage(video.url);
			if (page) linked.add(page.video_id);
			else unlinked.add(video.sha256);
		}
		const holds = (entry: AnalysisEntry) => {
			if (unlinked.size === 0) return false;
			const doc = documentOf(entry.id) ?? readDocumentAt(entry);
			return (
				doc !== undefined &&
				referenceAssets(doc).some(
					(a) => a.source && unlinked.has(a.source.sha256),
				)
			);
		};
		const made = new Set<unknown>(
			this.read()
				.filter((e) => !e.copy && e.skill !== skill)
				.filter((e) => linked.has(e.video_id) || holds(e))
				.map((e) => e.id),
		);
		if (made.size === 0) return;
		this.#rewrite((stored) => {
			for (const [i, e] of stored.entries())
				if (e && made.has(e.id)) stored[i] = { ...e, skill };
		});
	}

	/** One read of the file for any number of projects: the `analysis` field of a project's summary. */
	snapshot(): (doc: VideoDocument) => ProjectAnalysis | undefined {
		const entries = new Map(this.read().map((e) => [e.id, e]));
		return (doc) => {
			const e = entries.get(doc.id);
			return (
				e && {
					url: e.url,
					video_id: e.video_id,
					reference_id: referenceIdOfVideo(doc, e.video_id),
					skill: e.skill,
					...(e.copy ? { copy: true as const } : {}),
				}
			);
		};
	}
}

/** A closed analysis project's document, only for its reference assets; undefined when it cannot be read. */
function readDocumentAt(entry: AnalysisEntry): VideoDocument | undefined {
	try {
		const doc = JSON.parse(
			readFileSync(join(entry.path, DOCUMENT_FILE), "utf8"),
		) as VideoDocument;
		return doc.id === entry.id && Array.isArray(doc.assets) ? doc : undefined;
	} catch {
		return undefined;
	}
}
